import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import { EventEmitter } from "node:events";
import sharp from "sharp";
type State = { origin?: string; loaded?: boolean; gate?: boolean; closed?: boolean };
type Verifier = { blocked: boolean; pending: boolean; actionRequired: boolean; show: () => Promise<object>; requireVerification: (url: string) => void; wait: (refresh?: boolean) => Promise<object> };
type Adapter = { open: (url: string, refresh: boolean) => Promise<object>; probe: (win: object) => Promise<State>; prompt: (win: object) => Promise<void>; ready: (win: object) => Promise<void>; pause: (ms: number) => Promise<void>; now?: () => number; timeoutMs?: number };
const requireLocal = createRequire(import.meta.url);
const cdn = requireLocal("../desktop/midjourney-cdn.js") as { createCdnVerifier: (adapter: Adapter) => Verifier; validImageUrl: (url: string) => boolean; VERIFICATION_GRACE_MS: number };
const logic = requireLocal("../desktop/midjourney-logic.js");
const jobId = "4640b3f9-744c-496e-81b2-0c21b7a75aee";
const url = `https://cdn.midjourney.com/${jobId}/0_0.png`;
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function main() {
  assert.equal(cdn.validImageUrl(url), true);
  for (const bad of ["http:" + url.slice(6), url.replace("cdn.midjourney.com", "cdn.midjourney.com.evil.test"), url.replace("0_0.png", "0_9.png"), url.replace(jobId, "../private"), "https://user:pass@cdn.midjourney.com/" + jobId + "/0_0.png"]) assert.equal(cdn.validImageUrl(bad), false);
  for (const page of [{ url: "https://www.midjourney.com/imagine", title: "Just a moment..." }, { url: "https://www.midjourney.com/imagine", title: "Midjourney", gate: true }]) {
    const status = logic.classifySession({ cookies: ["__session", "cf_clearance"], page });
    assert.equal(status.ready, false); assert.equal(status.connected, false); assert.equal(status.gate, true);
  }
  let time = 0; let probes = 0; let opens = 0; let prompts = 0;
  const adapter: Adapter = { now: () => time, timeoutMs: 30,
    open: async () => { opens++; return {}; },
    probe: async () => ({ origin: "https://cdn.midjourney.com", loaded: true, gate: ++probes < 3 }),
    prompt: async () => { prompts++; }, ready: async () => {}, pause: async () => { time += 10; } };
  const verifier = cdn.createCdnVerifier(adapter); verifier.requireVerification(url);
  assert.equal(verifier.actionRequired, false);
  const a = verifier.wait(true); const b = verifier.wait(true); assert.equal(a, b);
  await a; assert.equal(opens, 1); assert.equal(prompts, 0, "Background verification must never show a window"); assert.equal(verifier.blocked, false);
  assert.equal(verifier.actionRequired, false);
  time = 0; probes = 0; verifier.requireVerification(url); await verifier.show(); assert.equal(prompts, 1, "Only a user action may show verification");
  time = 0;
  const stuck = cdn.createCdnVerifier({ ...adapter, probe: async () => ({ origin: "https://cdn.midjourney.com", loaded: true, gate: true }) });
  stuck.requireVerification(url); await assert.rejects(stuck.wait(), /Complete the Cloudflare verification/);
  assert.equal(stuck.blocked, true); assert.equal(stuck.pending, false); assert.equal(stuck.actionRequired, true);
  const closed = cdn.createCdnVerifier({ ...adapter, probe: async () => ({ closed: true }) });
  closed.requireVerification(url); await assert.rejects(closed.wait(), /window was closed/); assert.equal(closed.blocked, true);

  // Run the actual Electron bridge with an in-memory browser/session adapter.
  // Requests never leave this process; the challenge is completed only by the test's simulated user event.
  const jpeg = await sharp({ create: { width: 64, height: 64, channels: 3, background: "red" } }).jpeg().toBuffer();
  let userVerified = false; let submits = 0; let imageRequests = 0; let shows = 0; let focuses = 0; let siteGate = false;
  let signedIn = true;
  let clockOffset = 0;
  const windows: FakeWindow[] = [];
  async function responseFor(address: string, rendererOrigin?: string) {
    const target = new URL(address);
    if (target.hostname === "cdn.midjourney.com") {
      imageRequests++; assert.ok(target.pathname.includes(jobId));
      if (rendererOrigin && rendererOrigin !== target.origin) throw new TypeError("Failed to fetch (CORS)");
      return userVerified ? new Response(jpeg, { headers: { "content-type": "image/jpeg" } }) : new Response("Cloudflare challenge", { status: 403, headers: { "cf-mitigated": "challenge", "content-type": "text/html" } });
    }
    if (target.pathname === "/api/user-account") return signedIn
      ? Response.json({ user: { mjId: "11111111-2222-3333-4444-555555555555" } })
      : Response.json({}, { status: 401 });
    if (target.pathname === "/api/submit-jobs") { assert.equal(userVerified, true); submits++; return Response.json({ success: [{ job_id: jobId }] }); }
    throw new Error("Unexpected test request: " + address);
  }
  class FakeWindow extends EventEmitter {
    address = "about:blank"; visible = false; destroyed = false;
    webContents: EventEmitter & {
      getURL: () => string; getTitle: () => string; setUserAgent: () => void; setBackgroundThrottling: () => void;
      setWindowOpenHandler: () => void; isLoadingMainFrame: () => boolean; executeJavaScript: (source: string) => Promise<unknown>;
    };
    constructor(options: { show?: boolean; webPreferences: Record<string, unknown> }) {
      super(); assert.equal(options.webPreferences.partition, "persist:midjourney"); assert.equal(options.webPreferences.sandbox, true);
      assert.equal(options.webPreferences.contextIsolation, true); assert.notEqual(options.webPreferences.webSecurity, false);
      windows.push(this);
      this.visible = options.show === true;
      this.webContents = Object.assign(new EventEmitter(), {
        getURL: () => this.address,
        getTitle: () => (siteGate || this.address.startsWith("https://cdn.midjourney.com") && !userVerified) ? "Just a moment..." : "Midjourney",
        setUserAgent: () => {}, setBackgroundThrottling: () => {}, setWindowOpenHandler: () => {}, isLoadingMainFrame: () => false,
        executeJavaScript: async (source: string): Promise<unknown> => {
          if (source === logic.PAGE_PROBE) return { url: this.address, title: this.webContents.getTitle(), prompt: this.address.includes("/imagine"), gate: siteGate || this.address.includes("cdn.midjourney.com") && !userVerified };
          if (source.includes("genesis-mj-banner")) return true;
          return vm.runInNewContext(source, { fetch: (input: string) => responseFor(new URL(input, this.address).href, new URL(this.address).origin),
            AbortController, Uint8Array, setTimeout, clearTimeout, btoa });
        },
      });
    }
    async loadURL(address: string) { this.address = address; }
    isDestroyed() { return this.destroyed; } isVisible() { return this.visible; }
    show() { shows++; this.visible = true; } hide() { this.visible = false; } focus() { focuses++; }
    close() { this.destroy(); }
    destroy() { this.destroyed = true; this.emit("closed"); }
  }
  const session = { cookies: { get: async () => [{ name: "__session", domain: ".midjourney.com" }] }, fetch: (address: string) => responseFor(address) };
  const bridgeModule = { exports: {} as Record<string, unknown> };
  const nativeRequire = createRequire(path.resolve("desktop/midjourney.js"));
  vm.runInNewContext(fs.readFileSync("desktop/midjourney.js", "utf8") + "\nmodule.exports.testBridge={jobFiles,submitJob,currentLink,showWorkWindow,connectMidjourney};", {
    require: (name: string) => name === "electron" ? { BrowserWindow: FakeWindow, session: { fromPartition: () => session }, app: {} } : nativeRequire(name),
    module: bridgeModule, Buffer, process, AbortController, URL, console, setTimeout, clearTimeout, setInterval, clearInterval,
    Date: { now: () => Date.now() + clockOffset },
  });
  const bridge = bridgeModule.exports.testBridge as { showWorkWindow: () => void; connectMidjourney: () => Promise<string>; currentLink: () => Promise<{ verificationRequired: boolean; verificationPending: boolean; connected: boolean; needsSignIn: boolean; signingIn: boolean }>; jobFiles: (id: string) => Promise<{ error?: string; images: string[]; diagnostics: string[] }>; submitJob: (prompt: string, mode: string, signal?: AbortSignal) => Promise<{ error?: string; jobId?: string }> };
  const transfer = bridge.jobFiles(jobId);
  const deadline = Date.now() + 3000;
  while (!windows.some((win) => win.address.startsWith("https://cdn.midjourney.com")) && Date.now() < deadline) await pause(5);
  const verificationWindow = windows.find((win) => win.address.startsWith("https://cdn.midjourney.com")); assert.ok(verificationWindow);
  verificationWindow.webContents.emit("dom-ready"); verificationWindow.webContents.emit("did-finish-load");
  await pause(20); assert.equal(verificationWindow.visible, false); assert.equal(shows, 0); assert.equal(focuses, 0);
  const provisional = await bridge.currentLink();
  assert.equal(provisional.verificationPending, true);
  assert.equal(provisional.verificationRequired, false);
  bridge.showWorkWindow();
  const showDeadline=Date.now()+1500; while(!verificationWindow.visible && Date.now()<showDeadline)await pause(5);
  assert.equal(verificationWindow.visible, true);
  const abort = new AbortController();
  const cancelledSubmit = bridge.submitJob("A red mug", "fast", abort.signal);
  await pause(20); assert.equal(submits, 0, "A pending human verification must block new paid submissions");
  abort.abort(); userVerified = true; // Simulate the user completing the real browser challenge.
  const files = await transfer;
  assert.equal(files.error, undefined); assert.equal(files.images.length, 4);
  for (const encoded of files.images) assert.deepEqual(Buffer.from(encoded, "base64"), jpeg);
  assert.ok(files.diagnostics.some((line) => line.includes("Cloudflare verification required")));
  assert.ok(files.diagnostics.some((line) => line.includes("CDN page: OK")));
  assert.equal((await cancelledSubmit).error, "aborted"); assert.equal(submits, 0, "A cancelled request must not submit after verification clears");
  assert.ok(imageRequests >= 8); assert.equal(verificationWindow.visible, false);
  assert.equal((await bridge.submitJob("A red mug", "fast")).jobId, jobId); assert.equal(submits, 1);
  assert.equal(shows, 1); assert.equal(focuses, 1);
  const more = await bridge.jobFiles(jobId); assert.equal(more.images.length, 4);
  assert.equal(shows, 1, "Subsequent downloads must stay in the background");
  siteGate = true;
  for (const win of windows) { win.webContents.emit("dom-ready"); win.webContents.emit("did-finish-load"); }
  assert.equal((await bridge.currentLink()).verificationRequired, false);
  setTimeout(() => { siteGate = false; }, 20);
  assert.equal((await bridge.jobFiles(jobId)).images.length, 4, "An ordinary transient site check can clear without declaring the session expired");
  siteGate = true;
  assert.equal((await bridge.currentLink()).verificationPending, true);
  clockOffset = cdn.VERIFICATION_GRACE_MS + 1;
  assert.equal((await bridge.currentLink()).verificationRequired, true);
  assert.equal((await bridge.jobFiles(jobId)).error, "verification");
  assert.equal(shows, 1, "Site Cloudflare gate must not open unsolicited windows"); assert.equal(focuses, 1);
  siteGate = false;
  const priorWindows = windows.length;
  assert.equal(await bridge.connectMidjourney(), "connected");
  assert.equal(windows.length, priorWindows, "An already confirmed login does not flash a visible window");
  signedIn = false;
  assert.equal(await bridge.connectMidjourney(), "opened");
  const login = windows.at(-1)!;
  await pause(1600);
  assert.equal(login.isDestroyed(), false, "A stale cookie must not close the sign-in window");
  const duringLogin = await bridge.currentLink();
  assert.equal(duringLogin.signingIn, true);
  assert.equal(duringLogin.needsSignIn, true);
  assert.equal(duringLogin.connected, false);
  signedIn = true;
  const loginDeadline = Date.now() + 3000;
  while (!login.isDestroyed() && Date.now() < loginDeadline) await pause(20);
  assert.equal(login.isDestroyed(), true, "The sign-in window closes only after the account endpoint confirms access");
  assert.equal((await bridge.currentLink()).connected, true);
  for (const win of [...windows]) win.destroy();
  console.log("Midjourney CDN check ok: explicit Cloudflare challenge, user verification in shared session, same-job recovery, no CORS fallback failure, blocked/cancelled submissions and gate-aware login (no external requests)");
}
void main().catch((error) => { console.error(error); process.exitCode = 1; });
