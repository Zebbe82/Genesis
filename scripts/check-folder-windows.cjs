/* eslint-disable @typescript-eslint/no-require-imports -- Native Electron integration test. */
const { app, BrowserWindow, dialog, nativeImage } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const assert = require("node:assert/strict");
const children = require("node:child_process");

const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "genesis-windows-ui-"));
const source = path.join(fixture, "stock");
fs.mkdirSync(source);
app.setPath("userData", fixture);
fs.writeFileSync(path.join(fixture, "secrets.json"), JSON.stringify({ openrouter: "fixture-key", photokeyworder: "fixture-key" }));
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [source] });
const providerMock = path.join(fixture, "provider.cjs");
fs.writeFileSync(providerMock, `
const local = global.fetch;
global.fetch = (url, init) => {
  if (new URL(url).hostname === "127.0.0.1") return local(url, init);
  if (String(url).endsWith("/chat/completions")) return Promise.resolve(Response.json({id:"native-recycle-test",usage:{cost:0.001},
    choices:[{message:{content:JSON.stringify({decision:"reject",defect:"geometry",reason:"Two handles merge through the cup."})}}]}));
  return Promise.resolve(Response.json({data:[]}));
};`);
const spawn = children.spawn;
children.spawn = (cmd, args, opts) => {
  if (cmd === "node" && args.includes("dev")) {
    if (!process.argv.includes("--dev-server")) args = args.map(arg => arg === "dev" ? "start" : arg);
    opts = { ...opts, env: { ...opts.env, NODE_OPTIONS: '--require "' + providerMock.split(path.sep).join("/") + '"' } };
  }
  return spawn(cmd, args, opts);
};

async function waitFor(read, description) {
  const end = Date.now() + 65000;
  while (Date.now() < end) {
    const value = await read();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new Error("Timed out waiting for " + description);
}
async function run() {
  await app.whenReady();
  const name = "genesis-test-" + require("node:crypto").randomUUID() + ".jpg";
  const original = path.join(source, name);
  const bytes = nativeImage.createFromBitmap(Buffer.alloc(64*64*4, 150), { width:64, height:64 }).toJPEG(90);
  fs.writeFileSync(original, bytes);
  const win = await waitFor(() => BrowserWindow.getAllWindows().find(w => /^http:\/\/127\.0\.0\.1:/.test(w.webContents.getURL())), "Genesis");
  const js = expression => win.webContents.executeJavaScript(expression);
  const click = label => waitFor(() => js(`(() => {const b = [...document.querySelectorAll("button,a")].find(b => b.textContent.trim() === ${JSON.stringify(label)} && !b.disabled); if (!b) return false; b.click(); return true;})()`), label);
  await click("Review images in a folder");
  await click("Choose folder");
  await waitFor(() => js('document.body.innerText.includes("1 image")'), "scanned folder");
  await click("Start culling");
  await waitFor(() => js('document.body.innerText.includes("DONE") && document.body.innerText.includes("1 moved")'), "native Recycle Bin move");
  assert.equal(fs.existsSync(original), false);
  assert.equal(await js('document.body.innerText.includes("1 rejected")'), true);
  const listing = await js('window.genesis.folderCulling({ action:"list" })');
  const result = await js('window.genesis.folderCulling({ action:"view",id:' + JSON.stringify(listing[0].id) + '})');
  assert.equal(result.items[0].disposition, "recycled");
  assert.equal(result.cost.confirmedUsd, 0.001);
  const copy = path.join(source, "restored.jpg");
  fs.writeFileSync(copy, bytes);
  await click("Choose folder");
  await waitFor(() => js('document.body.innerText.includes("1 already judged") && document.body.innerText.includes("DONE")'), "known image skipped");
  const repeated = await js('window.genesis.folderCulling({ action:"list" })');
  const skipped = await js('window.genesis.folderCulling({ action:"view",id:' + JSON.stringify(repeated[0].id) + '})');
  assert.equal(skipped.cost.requestCount, 0);
  assert.deepEqual(fs.readFileSync(copy), bytes);
  console.log("Windows desktop UI passed on " + os.release() + ": Recycle Bin, persisted verdict, restored copy skipped without a new call.");
}
app.on("browser-window-created", (_event, win) => win.hide());
require("../desktop/main.js");
void run().then(() => app.quit(), error => {
  console.error(error);
  app.once("will-quit", event => { event.preventDefault(); app.exit(1); });
  app.quit();
});
