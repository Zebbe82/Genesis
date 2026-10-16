const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const desktop = __dirname;
const root = path.resolve(desktop, "..");
const bundle = path.join(desktop, "server-bundle");

const build = spawnSync("npx", ["next", "build"], {
  cwd: root,
  stdio: "inherit",
  shell: process.platform === "win32",
});
if (build.status !== 0) process.exit(build.status ?? 1);

const standalone = path.join(root, ".next", "standalone");
fs.rmSync(bundle, { recursive: true, force: true });
fs.cpSync(standalone, bundle, { recursive: true });
fs.cpSync(path.join(root, ".next", "static"), path.join(bundle, ".next", "static"), {
  recursive: true,
});
const publicDir = path.join(root, "public");
if (fs.existsSync(publicDir)) {
  fs.cpSync(publicDir, path.join(bundle, "public"), { recursive: true });
}
console.log("Local server bundled in desktop/server-bundle");
