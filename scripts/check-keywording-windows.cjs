/* eslint-disable @typescript-eslint/no-require-imports -- Exercises the actual Electron bridge and Next server on Windows. */
const { app, BrowserWindow, nativeImage, shell } = require("electron");
const assert = require("node:assert/strict");
const children = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");

const profile = fs.mkdtempSync(path.join(os.tmpdir(), "genesis-pk-ui-"));
app.setPath("userData", profile);
fs.writeFileSync(path.join(profile, "secrets.json"), JSON.stringify({ photokeyworder: "pk-test-before", openrouter: "or-test" }));
const repo = path.resolve(__dirname, "..");
const fixture = path.join(profile, "shell.jpg");
fs.writeFileSync(fixture, nativeImage.createFromBitmap(Buffer.alloc(32 * 32 * 4, 150), { width: 32, height: 32 }).toJPEG(90));
// Seed through the production schema with one delivered JPEG and two waiting images.
const seed = children.spawnSync("node", ["--require", "tsx/cjs", "-e", `
  const fs = require("node:fs"), path = require("node:path");
  const db = require("./src/lib/db");
  const [source, folder] = process.argv.slice(1);
  fs.mkdirSync(folder);
  db.createJob({id:"shells", orderText:"Seashells", targetCount:3, modelId:"test", autoKeyword:true, safetyCap:3,
    simulation:false, plan:[], longSide:0, outputFolder:folder, upscaleEnabled:false, cullingMode:"manual",
    brief:{themeIt:"Seashells",themeEn:"Seashells",photoCount:3,illustrationCount:0,ratios:[{ratio:"1:1",count:3}],
      notes:[],frames:false,centralCopyspace:false,noText:true}});
  for (const id of ["old","one","two"]) {
    const file = id + ".jpg";
    fs.copyFileSync(source, db.absoluteImagePath(file));
    db.insertImage({id,jobId:"shells",slotIndex:["old","one","two"].indexOf(id),fileRel:file,prompt:"Shell",style:"photo",
      requestedRatio:"1:1",generateRatio:"1:1",cropped:false,verdict:"keep",verdictSource:"qa",reason:"No problem found."});
  }
  const done = path.join(folder, "old.jpg");
  fs.copyFileSync(source, done);
  db.saveImageKeywords("old",{title:"Original shell",description:"Shell",keywords:["shell"]});
  db.saveImageExportPath("old",done);
  db.saveImageAgency("old","old.jpg");
  db.updateJob("shells",{status:"done",pipelineStage:"done"});
`, fixture, path.join(profile, "exports")], { cwd: repo, windowsHide: true, encoding: "utf8",
  env: { ...process.env, LOTTO_DATA_DIR: path.join(profile, "data") } });
assert.equal(seed.status, 0, seed.stderr);

const provider = path.join(profile, "provider.cjs");
const calls = path.join(profile, "calls.jsonl");
const generationLog = path.join(profile, "generation.log");
fs.writeFileSync(provider, `
  const original = global.fetch;
  let generationCalls = 0;
  const record = line => require("node:fs").appendFileSync(${JSON.stringify(generationLog)}, line + "\\n");
  global.fetch = async (input, init) => {
    const url = new URL(input.url ?? input);
    if (url.hostname === "127.0.0.1" || url.hostname === "localhost") return original(input, init);
    if (url.href === "https://openrouter.ai/api/v1/key") return Response.json({data:{limit_remaining:100}});
    if (url.href === "https://openrouter.ai/api/v1/chat/completions") {
      record("plan");
      return new Promise((_, reject) => init.signal.addEventListener("abort", () => {
        record("stopped-plan");
        reject(init.signal.reason);
      }, {once:true}));
    }
    if (url.href === "https://openrouter.ai/api/v1/images") {
      generationCalls++;
      record("generate");
      return Response.json({data:[{url:"https://example.invalid/result.jpg"}]});
    }
    if (url.href === "https://example.invalid/result.jpg") {
      record("download");
      if (generationCalls > 1) return new Response(null, {status:403});
      return new Promise((_, reject) => init.signal.addEventListener("abort", () => {
        record("stopped-download");
        reject(init.signal.reason);
      }, {once:true}));
    }
    if (url.hostname === "api.photokeyworder.ai" && url.pathname.endsWith("/credits.php"))
      return Response.json({success:true,credits_left:45});
    if (url.hostname === "api.photokeyworder.ai" && url.pathname === "/v1/images/") {
      const key = new Headers(init.headers).get("authorization");
      const name = init.body.get("filename");
      const accepted = key === "Bearer pk-test-after";
      require("node:fs").appendFileSync(${JSON.stringify(calls)}, JSON.stringify({name,accepted}) + "\\n");
      return accepted ? Response.json({success:true,title:name,description:"Shell",keywords:["shell"]}) : new Response(null,{status:401});
    }
    return Response.json({data:[]});
  };
`);
const spawn = children.spawn;
const standalone = path.join(repo, ".next", "standalone");
fs.cpSync(path.join(repo, ".next", "static"), path.join(standalone, ".next", "static"), { recursive: true });
fs.cpSync(path.join(repo, "public"), path.join(standalone, "public"), { recursive: true });
// Next traces the Sharp binding without its DLLs. Use the same Windows packages as the desktop bundler.
for (const name of ["@img/sharp-win32-x64", "exiftool-vendored.exe"]) {
  fs.cpSync(path.join(repo, "node_modules", name), path.join(standalone, "node_modules", name), { recursive: true });
}
children.spawn = (cmd, args, opts) => {
  if (cmd === "node" && args.includes("dev")) {
    args = [path.join(standalone, "server.js")];
    opts = { ...opts, env: { ...opts.env, NODE_OPTIONS: '--require "' + provider.split(path.sep).join("/") + '"' } };
  }
  return spawn(cmd, args, opts);
};
const realFetch = global.fetch;
let browserOpened = 0;
shell.openExternal = async (url) => {
  assert.equal(new URL(url).pathname, "/desktop/pk-genesis/pair/");
  browserOpened++;
};
global.fetch = async (input, init) => {
  const url = new URL(input.url ?? input);
  if (url.hostname === "127.0.0.1") return realFetch(input, init);
  if (url.pathname.endsWith("/poll.php")) return Response.json({ status: "completed", user_id: 123, api_key: "pk-test-after" });
  if (url.pathname.endsWith("/credits.php")) return Response.json({ success: true, credits_left: 45 });
  throw new Error("Unexpected external request in Windows test");
};
async function waitFor(read, description) {
  const end = Date.now() + 40_000;
  while (Date.now() < end) {
    const result = await read();
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Timed out waiting for " + description);
}

async function checkBrowserMode() {
  const port = await new Promise((resolve, reject) => {
    const probe = net.createServer().once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const addr = probe.address();
      probe.close(() => resolve(addr.port));
    });
  });
  const base = "http://127.0.0.1:" + port;
  const data = path.join(profile, "browser-data");
  const env = { ...process.env, HOSTNAME: "127.0.0.1", PORT: String(port),
    LOTTO_DATA_DIR: data, LOTTO_SECRETS_PATH: path.join(data, "secrets.json") };
  for (const key of ["GENESIS_DESKTOP_ORIGIN", "GENESIS_DESKTOP_SESSION", "GENESIS_PK_SOCKET",
    "GENESIS_PK_BROKER_SECRET", "PHOTOKEYWORDER_API_TOKEN", "OPENROUTER_API_KEY"]) delete env[key];
  const child = spawn("node", [path.join(standalone, "server.js")], { env, windowsHide: true, stdio: "ignore" });
  try {
    const ready = await waitFor(async () => {
      const response = await realFetch(base + "/api/settings").catch(() => null);
      return response?.status;
    }, "standalone browser server");
    assert.equal(ready, 403);
    const navigate = site => new Promise((resolve, reject) => {
      const headers = { "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document", "Sec-Fetch-Site": site };
      http.get(base, { headers }, response => {
        response.resume();
        resolve(response.headers["set-cookie"]?.[0]);
      }).on("error", reject);
    });
    assert.equal(await navigate("cross-site"), undefined);
    const cookie = await navigate("none");
    assert.match(cookie ?? "", /HttpOnly/i);
    assert.match(cookie ?? "", /SameSite=strict/i);
    const session = cookie.split(";")[0];
    const response = await realFetch(base + "/api/settings", { method: "POST", headers: {
      Cookie: session, Origin: base, "Content-Type": "application/json",
    }, body: JSON.stringify({ cullingMode: "manual" }) });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).cullingMode, "manual");
    console.log("Windows browser mode passed: session issued on a local navigation, authenticated settings and APIs denied before login.");
  } finally {
    child.kill();
  }
}
app.on("browser-window-created", (_event, win) => win.hide());
require("../desktop/main.js");
async function run() {
  await app.whenReady();
  const win = await waitFor(() => BrowserWindow.getAllWindows().find(w => /^http:\/\/127\.0\.0\.1:/.test(w.webContents.getURL())), "Genesis");
  const js = (code) => win.webContents.executeJavaScript(code);
  await waitFor(() => !win.webContents.isLoadingMainFrame() && js('document.readyState === "complete" && document.body.innerText.includes("Manage account")'), "signed-in home");
  const origin = new URL(win.webContents.getURL()).origin;
  const cookie = (await win.webContents.session.cookies.get({ url: origin + "/api/status" }))
    .find(entry => entry.name.startsWith("genesis-session-"));
  assert.ok(cookie?.httpOnly && cookie.sameSite === "strict");
  for (const route of ["/api/status", "/api/jobs", "/api/images/old", "/api/jobs/shells/csv"]) {
    assert.equal((await realFetch(origin + route)).status, 403, route);
  }
  assert.equal((await realFetch(origin + "/api/jobs", {
    method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: "{}",
  })).status, 403, "An origin alone cannot authorize an Electron API call");
  assert.equal((await realFetch(origin + "/api/settings", {
    method: "POST", headers: { Origin: "http://localhost:9000", Cookie: cookie.name + "=" + cookie.value,
      "Content-Type": "application/json" }, body: "{}",
  })).status, 403, "The API rejects the wrong origin with a valid session");
  await win.loadURL(new URL("/jobs/shells", win.webContents.getURL()).href);
  const click = (match) => waitFor(() => js(`(() => {const button = [...document.querySelectorAll("button")].find(b => !b.disabled && (${match}));
    if (!button) return false; button.click(); return true;})()`), match);
  await click('b.id === "keyword-button"');
  await click('b.textContent.trim() === "Reconnect PhotoKeyworder"');
  await click('b.type === "submit" && b.textContent.trim() === "Connect PhotoKeyworder"');
  await waitFor(() => js('document.body.innerText.includes("DONE")'), "automatic delivery after sign-in");
  assert.equal(browserOpened, 1);
  const uploads = fs.readFileSync(calls, "utf8").trim().split(/\r?\n/).map(line => JSON.parse(line));
  assert.ok(uploads.some(call => !call.accepted));
  assert.deepEqual(uploads.filter(call => call.accepted).map(call => call.name).sort(), ["one.jpg", "two.jpg"]);
  assert.ok(uploads.every(call => call.name !== "old.jpg"));
  assert.equal(fs.readdirSync(path.join(profile, "exports")).filter(f => f.endsWith(".jpg")).length, 3);
  assert.equal(await js("fetch('/api/images/old').then(r => r.status)"), 200);
  assert.equal(await js("fetch('/api/jobs/shells/csv').then(r => r.status)"), 200);
  const post = (route, body) => js(`fetch(${JSON.stringify(route)}, ${JSON.stringify({
    method: "POST", ...(body && { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  })}).then(async r => ({status:r.status, payload:await r.json()}))`);
  assert.equal((await post("/api/settings", { outputFolder: path.join(profile, "exports") })).status, 200);
  const theme = "A red ceramic mug";
  const batch = {
    orderText: theme, targetCount: 1, modelId: "qwen/qwen-image-2.1-turbo", lanes: 1, customTheme: true,
    variety: 0, cullingMode: "manual", upscaleEnabled: false,
    brief: { themeIt: theme, themeEn: theme, photoCount: 1, illustrationCount: 0, ratios: [{ ratio: "1:1", count: 1 }],
      notes: [theme], frames: false, centralCopyspace: false, noText: true },
  };
  const log = () => fs.existsSync(generationLog) ? fs.readFileSync(generationLog, "utf8").trim().split(/\r?\n/) : [];
  const first = await post("/api/jobs", batch);
  assert.equal(first.status, 201, JSON.stringify(first.payload));
  await waitFor(() => log().includes("download"), "active OpenRouter download");
  const stop = await post("/api/jobs/" + first.payload.id + "/stop");
  assert.equal(stop.status, 200);
  await waitFor(() => log().includes("stopped-download"), "Stop abort from another HTTP route");
  assert.deepEqual(log(), ["generate", "download", "stopped-download"]);
  const second = await post("/api/jobs", batch);
  assert.equal(second.status, 201, JSON.stringify(second.payload));
  const view = await waitFor(async () => {
    const job = await js(`fetch('/api/jobs/${second.payload.id}').then(r => r.json())`);
    return job.status === "stopped" && job;
  }, "a stopped batch after an unrecoverable download");
  assert.equal(view.canResume, true);
  assert.match(view.error, /could not download/);
  assert.deepEqual(log(), ["generate", "download", "stopped-download", "generate", "download"]);
  const planningBatch = await post("/api/jobs", { ...batch, customTheme: false, variety: 0.7,
    brief: { ...batch.brief, notes: [] } });
  assert.equal(planningBatch.status, 201, JSON.stringify(planningBatch.payload));
  await waitFor(() => log().includes("plan"), "active scene planning");
  assert.equal((await post("/api/jobs/" + planningBatch.payload.id + "/stop")).status, 200);
  await waitFor(() => {
    const calls = log().slice(5);
    const started = calls.filter(call => call === "plan").length;
    return started > 0 && calls.filter(call => call === "stopped-plan").length === started;
  }, "Stop aborts the active scene writers");
  assert.equal(log().filter(call => call === "generate").length, 2);
  console.log("Windows UI passed: reconnect button, browser confirmation, native IPC, original export retained and only two pending JPEGs submitted.");
  console.log("Windows API passed: desktop session, origin check, previews, CSV, Stop across HTTP routes and no new generation after a failed download.");
  await checkBrowserMode();
}
void run().then(() => app.quit(), error => {
  console.error(error);
  app.once("will-quit", event => { event.preventDefault(); app.exit(1); });
  app.quit();
});
