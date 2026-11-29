const { execFileSync, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const desktop = __dirname;
const root = path.resolve(desktop, "..");
// Nest the server so electron-builder does not drop a top-level node_modules.
const bundle = path.join(desktop, "server-bundle", "app");
const nodeRuntime = path.join(desktop, "node-runtime");
const nodeVersion = process.version; // win node.exe must match the ABI we develop with
// npm and npx are .cmd shims on Windows, which only start through a shell.
const viaShell = process.platform === "win32";
const python = process.env.LOTTO_PYTHON || "python3";

function buildEnv() {
  const env = { ...process.env };
  delete env.GENESIS_ADMIN_LAB;
  delete env.OPENROUTER_API_KEY;
  delete env.PHOTOKEYWORDER_API_TOKEN;
  delete env.LOTTO_SERVER_URL;
  return env;
}

function findNodeModules(dir, hits = [], depth = 0) {
  if (depth > 5) return hits;
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return hits;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (entry.name === "node_modules") {
      const modules = path.join(dir, "node_modules");
      const sharpPkg = path.join(modules, "sharp", "package.json");
      if (fs.existsSync(sharpPkg)) hits.push(modules);
      continue;
    }
    if (entry.name === ".next" || entry.name === "cache") continue;
    findNodeModules(path.join(dir, entry.name), hits, depth + 1);
  }
  return hits;
}

function installPacked(spec, destination) {
  const tmp = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "lotto-pack-"));
  const output = execFileSync("npm", ["pack", spec, "--pack-destination", viaShell ? `"${tmp}"` : tmp], {
    encoding: "utf8",
    shell: viaShell,
  }).trim();
  const tarball = path.join(tmp, output.split("\n").pop());
  const extract = path.join(tmp, "extract");
  fs.mkdirSync(extract);
  execFileSync("tar", ["-xzf", tarball, "-C", extract]);
  fs.rmSync(destination, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.renameSync(path.join(extract, "package"), destination);
  fs.rmSync(tmp, { recursive: true, force: true });
}

function addWindowsNatives() {
  const modulesDirs = findNodeModules(bundle);
  if (modulesDirs.length === 0) {
    console.error("Standalone bundle has no sharp install. Refusing to pack a server that cannot crop.");
    process.exit(1);
  }
  for (const modules of modulesDirs) {
    installPacked("@img/sharp-win32-x64@0.35.5", path.join(modules, "@img", "sharp-win32-x64"));
    installPacked("exiftool-vendored.exe@13.59.3", path.join(modules, "exiftool-vendored.exe"));
    if (!fs.existsSync(path.join(modules, "exiftool-vendored", "package.json"))) {
      console.error("Standalone bundle is missing exiftool-vendored.");
      process.exit(1);
    }
    const img = path.join(modules, "@img");
    if (!fs.existsSync(img)) continue;
    for (const name of fs.readdirSync(img)) {
      if (name.startsWith("sharp-linux") || name.startsWith("sharp-libvips-linux")) {
        fs.rmSync(path.join(img, name), { recursive: true, force: true });
      }
    }
  }
}

function downloadWindowsNode() {
  fs.mkdirSync(nodeRuntime, { recursive: true });
  const dest = path.join(nodeRuntime, "node.exe");
  const url = `https://nodejs.org/dist/${nodeVersion}/win-x64/node.exe`;
  console.log("Downloading", url);
  execFileSync("curl", ["-fL", "--retry", "3", "-o", dest, url], { stdio: "inherit" });
  const size = fs.statSync(dest).size;
  if (size < 1_000_000) {
    console.error("Windows node.exe download looks truncated.");
    process.exit(1);
  }
}

function materializeBundleLinks(dir = bundle) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (fs.lstatSync(full).isSymbolicLink()) {
      const target = fs.realpathSync(full);
      const relative = path.relative(standalone, target);
      if (relative.startsWith("..") || path.isAbsolute(relative)) {
        throw new Error(`Dependency link escapes standalone: ${full}`);
      }
      // Use the staged dependency, including its complete Windows native files.
      const staged = path.join(bundle, relative);
      fs.unlinkSync(full);
      fs.cpSync(staged, full, { recursive: true, dereference: true });
    }
    if (fs.statSync(full).isDirectory()) materializeBundleLinks(full);
  }
}

function assertNoSecrets() {
  const needles = ["sk-or-v1-", "LOTTO_SERVER_URL=http", "http://127.0.0.1:4317"];
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!/\.(js|json|html)$/.test(entry.name)) continue;
      const stat = fs.statSync(full);
      if (stat.size > 2_000_000) continue;
      const text = fs.readFileSync(full, "utf8");
      for (const needle of needles) {
        if (text.includes(needle)) {
          console.error(
            "Refusing to pack a server bundle that contains",
            needle,
            "in",
            path.relative(bundle, full),
          );
          process.exit(1);
        }
      }
    }
  }
  walk(bundle);
}

// Release builds must not reuse stale loader output from the custom CSS pipeline.
const nextDirectory = path.join(root, ".next");
for (const name of ["cache", "build"]) {
  const cacheDirectory = path.resolve(nextDirectory, name);
  if (!cacheDirectory.startsWith(nextDirectory + path.sep)) throw new Error("Invalid build cache path");
  fs.rmSync(cacheDirectory, { recursive: true, force: true });
}
const build = spawnSync("npx", ["next", "build"], {
  cwd: root,
  stdio: "inherit",
  env: buildEnv(),
  shell: viaShell,
});
if (build.status !== 0) process.exit(build.status ?? 1);

// A stale Turbopack CSS cache can compile successfully while omitting new UI rules.
const cssDirectory = path.join(root, ".next", "static", "chunks");
const builtCss = fs.readdirSync(cssDirectory).filter((name) => name.endsWith(".css"))
  .map((name) => fs.readFileSync(path.join(cssDirectory, name), "utf8")).join("\n");
for (const selector of [".studio-shell", ".studio-columns", ".studio-gallery"]) {
  if (!builtCss.includes(selector)) throw new Error(`Refusing to package missing layout CSS: ${selector}. Clear .next/cache and .next/build, then rebuild.`);
}

const standalone = path.join(root, ".next", "standalone");
if (!fs.existsSync(path.join(standalone, "server.js"))) {
  console.error("next build did not produce .next/standalone/server.js");
  process.exit(1);
}

fs.rmSync(bundle, { recursive: true, force: true });
fs.mkdirSync(bundle, { recursive: true });
// Copy the compiled application and traced dependencies. Next can also trace
// local batches and workspace files when the app reads its data directory.
for (const name of ["server.js", "package.json", ".next", "node_modules"]) {
  fs.cpSync(path.join(standalone, name), path.join(bundle, name), { recursive: true, dereference: true });
}
fs.cpSync(path.join(root, ".next", "static"), path.join(bundle, ".next", "static"), {
  recursive: true,
});
const publicDir = path.join(root, "public");
if (fs.existsSync(publicDir)) {
  fs.cpSync(publicDir, path.join(bundle, "public"), { recursive: true });
}

addWindowsNatives();
materializeBundleLinks();
downloadWindowsNode();
assertNoSecrets();
stageUpscaler();
console.log("Local server bundled in desktop/server-bundle");
console.log("Windows node.exe in desktop/node-runtime/node.exe");

function stageUpscaler() {
  const dest = path.join(desktop, "upscaler");
  const models = path.join(dest, "models");
  const binDir = process.env.LOTTO_UPSCALER_SRC || "/cursor/stores/self/media/upscaler-bin";
  const zip = process.env.LOTTO_UPSCALER_ZIP || "/cursor/stores/self/media/upscaler.zip";
  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(models, { recursive: true });
  for (const name of ["upscayl-bin.exe", "vcomp140.dll"]) {
    const from = path.join(binDir, name);
    if (!fs.existsSync(from)) {
      console.error("Missing upscaler file", from);
      process.exit(1);
    }
    fs.copyFileSync(from, path.join(dest, name));
  }
  execFileSync(python, [
    "-c",
    "import sys, zipfile\n" +
      "z=zipfile.ZipFile(sys.argv[1])\n" +
      "wanted={'4xNomos8kSC.bin','4xNomos8kSC.param'}\n" +
      "found=set()\n" +
      "for info in z.infolist():\n" +
      "    name=info.filename.replace('\\\\','/').split('/')[-1]\n" +
      "    if name in wanted:\n" +
      "        data=z.read(info)\n" +
      "        open(sys.argv[2]+'/'+name,'wb').write(data)\n" +
      "        found.add(name)\n" +
      "missing=wanted-found\n" +
      "assert not missing, missing\n",
    zip,
    models,
  ]);
  const minimums = {
    "upscayl-bin.exe": 1_000_000,
    "vcomp140.dll": 100_000,
    [path.join("models", "4xNomos8kSC.bin")]: 30_000_000,
    [path.join("models", "4xNomos8kSC.param")]: 50_000,
  };
  for (const [name, minimum] of Object.entries(minimums)) {
    const file = path.join(dest, name);
    const size = fs.existsSync(file) ? fs.statSync(file).size : 0;
    if (size < minimum) {
      console.error("Upscaler payload looks truncated", file, size);
      process.exit(1);
    }
  }
  if (fs.existsSync(path.join(dest, "vulkan-1.dll"))) {
    console.error("Refusing to bundle vulkan-1.dll. It comes from the GPU driver.");
    process.exit(1);
  }
  console.log("Upscaler staged in desktop/upscaler");
}
