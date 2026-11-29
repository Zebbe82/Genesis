/* eslint-disable @typescript-eslint/no-require-imports -- Exercises the actual Electron bridge and Next server on Windows. */
const { app, BrowserWindow, nativeImage, shell } = require("electron");
const assert = require("node:assert/strict");
const children = require("node:child_process");
const fs = require("node:fs");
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
fs.writeFileSync(provider, `
  const original = global.fetch;
  global.fetch = async (input, init) => {
    const url = new URL(input.url ?? input);
    if (url.hostname === "127.0.0.1" || url.hostname === "localhost") return original(input, init);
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
app.on("browser-window-created", (_event, win) => win.hide());
require("../desktop/main.js");
async function run() {
  await app.whenReady();
  const win = await waitFor(() => BrowserWindow.getAllWindows().find(w => /^http:\/\/127\.0\.0\.1:/.test(w.webContents.getURL())), "Genesis");
  const js = (code) => win.webContents.executeJavaScript(code);
  await waitFor(() => !win.webContents.isLoadingMainFrame() && js('document.readyState === "complete" && document.body.innerText.includes("Manage account")'), "signed-in home");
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
  console.log("Windows UI passed: reconnect button, browser confirmation, native IPC, original export retained and only two pending JPEGs submitted.");
}
void run().then(() => app.quit(), error => {
  console.error(error);
  app.once("will-quit", event => { event.preventDefault(); app.exit(1); });
  app.quit();
});
