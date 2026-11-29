/* eslint-disable @typescript-eslint/no-require-imports -- Native Electron integration test. */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const site = "https://www.midjourney.com";
const accountProvider = "https://login.example.test";

function assertTestProfile(profile) {
  assert.equal(path.relative(fs.realpathSync(os.tmpdir()), path.dirname(fs.realpathSync(profile))), "");
  assert.match(path.basename(profile), /^genesis-test-mj-logout-[a-zA-Z0-9]{6}$/);
}

async function checkProfile() {
  const { app, BrowserWindow, session } = require("electron");
  const { logoutMidjourney } = require("../desktop/midjourney");
  const directory = app.getPath("userData");
  assertTestProfile(directory);
  await app.whenReady();
  const profile = session.fromPartition("persist:midjourney");
  const studio = session.defaultSession;
  const saved = (ses, url) => ses.cookies.get({ url, name: "fixture" });
  const setCookie = (ses, url) => ses.cookies.set({
    url, name: "fixture", value: "sample", expirationDate: Date.now() / 1000 + 3600,
  });
  profile.protocol.handle("https", () => new Response("<html></html>", { headers: { "Content-Type": "text/html" } }));
  const windowFor = (ses) => new BrowserWindow({ show: false, webPreferences: { session: ses, sandbox: true } });
  if (process.argv.includes("--seed")) {
    const studioWindow = windowFor(studio);
    const worker = windowFor(profile);
    const login = windowFor(profile);
    await worker.loadURL(site);
    await login.loadURL(accountProvider);
    await worker.webContents.executeJavaScript("localStorage.setItem('account', 'first')");
    await setCookie(profile, site);
    await setCookie(profile, accountProvider);
    await setCookie(studio, site);
    await studio.cookies.flushStore();
    assert.equal((await saved(profile, site)).length, 1);
    assert.equal(await logoutMidjourney(), "logged-out");
    assert.ok(worker.isDestroyed() && login.isDestroyed());
    assert.equal(studioWindow.isDestroyed(), false);
  }
  assert.equal((await saved(profile, site)).length, 0);
  assert.equal((await saved(profile, accountProvider)).length, 0);
  assert.equal((await saved(studio, site)).length, 1);
  const next = windowFor(profile);
  await next.loadURL(site);
  assert.equal(await next.webContents.executeJavaScript("localStorage.getItem('account')"), null);
  if (!process.argv.includes("--seed")) {
    await setCookie(profile, site);
    assert.equal((await saved(profile, site)).length, 1);
  }
  fs.writeFileSync(path.join(directory, process.argv.includes("--seed") ? "seed.ok" : "restart.ok"), "");
}

if (process.versions.electron) {
  const { app } = require("electron");
  checkProfile().then(() => app.quit(), error => { console.error(error); app.exit(1); });
} else {
  const { spawnSync } = require("node:child_process");
  const electron = require("../desktop/node_modules/electron");
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "genesis-test-mj-logout-"));
  for (const phase of ["--seed", "--restart"]) {
    const result = spawnSync(electron, ["--user-data-dir=" + profile, __filename, phase], { stdio: "inherit", timeout: 60000, windowsHide: true });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, phase);
    assert.ok(fs.existsSync(path.join(profile, phase.slice(2) + ".ok")), phase);
  }
  assertTestProfile(profile);
  fs.rmSync(profile, { recursive: true, maxRetries: 3 });
  console.log("Midjourney logout passed in Electron, including restart, session isolation and reconnect.");
}
