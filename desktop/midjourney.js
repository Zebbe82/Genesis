const { app, BrowserWindow, session } = require("electron");
const http = require("node:http");
const crypto = require("node:crypto");
const { downloadImageCandidates, MAX_IMAGE_BYTES } = require("./midjourney-download");
const { CDN_ORIGIN, VERIFICATION_GRACE_MS, createCdnVerifier } = require("./midjourney-cdn");
const {
  CHROME_UA,
  JOB_STATUS_SOURCE,
  LOGIN_BANNER,
  PAGE_PROBE,
  SUBMIT_GAP_MS,
  capturedJobId,
  classifySession,
  createSubmitLock,
  fullImageCandidates,
  isJobId,
  looksLikeGate,
  looksLikeVerification,
  readJobStatus,
  readSubmitResult,
  submitBody,
} = require("./midjourney-logic");

const PARTITION = "persist:midjourney";
const HOME = "https://www.midjourney.com/imagine";
const SITE = "https://www.midjourney.com";

let bridgeUrl = "";
let bridgeToken = "";
let bridgeServer = null;
let loginWindow = null;
let workWindow = null;
let opening = null;
let trusted = false;
let workPinned = false;
let signingOut = false;
let sessionRevision = 0;
let sessionRejected = false;
let siteVerificationSince = null;
let activeJobRequests = 0;
let userAgentInstalled = false;
let cachedUserId = "";
let cdnWindow = null;
const CDN_BANNER = "Complete the Cloudflare check to continue. Genesis can recover the same Midjourney job.";
const VERIFICATION_MESSAGE = "Complete the Cloudflare check in Genesis to continue.";
const cdnAdapter = {
  async open(url, refresh) {
    const fresh = !cdnWindow || cdnWindow.isDestroyed();
    if (fresh) {
      cdnWindow = createWindow({ show: false, title: "Midjourney — verifica download", bannerText: CDN_BANNER });
      cdnWindow.on("closed", () => { cdnWindow = null; });
      cdnWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    }
    const win = cdnWindow;
    if (fresh || refresh) {
      await withTimeout(win.loadURL(url, { httpReferrer: `${SITE}/` }).catch((error) => {
        if (!win.isDestroyed() && win.webContents.getURL().startsWith(CDN_ORIGIN + "/")) return;
        throw error;
      }), 15000, "Midjourney download page timed out");
    }
    return win;
  },
  async probe(win) {
    if (!win || win.isDestroyed()) return { closed: true };
    let origin = ""; try { origin = new URL(win.webContents.getURL()).origin; } catch { /* Still loading. */ }
    return { origin, loaded: !win.webContents.isLoadingMainFrame(), gate: await pageIsGate(win) };
  },
  async prompt(win) { win.show(); win.focus(); await injectBanner(win, CDN_BANNER); },
  async ready(win) { if (!win.isDestroyed()) win.hide(); },
  pause: delay,
};
let cdnAccess = createCdnVerifier(cdnAdapter);
const submitLock = createSubmitLock(SUBMIT_GAP_MS);

function mjSession() {
  return session.fromPartition(PARTITION);
}

function onSite(url) {
  return url.startsWith("https://www.midjourney.com") || url.startsWith("https://midjourney.com");
}

function withTimeout(promise, ms, label) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(label)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error("too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function send(res, status, payload) {
  if (res.destroyed || res.writableEnded) return;
  if (res.writableEnded || res.destroyed) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
  res.end(body);
}

function installUserAgent() {
  if (userAgentInstalled) return;
  userAgentInstalled = true;
  const ses = mjSession();
  ses.setUserAgent(CHROME_UA);
  ses.webRequest.onBeforeSendHeaders(
    { urls: ["*://*.midjourney.com/*", "*://midjourney.com/*"] },
    (details, callback) => {
      details.requestHeaders["User-Agent"] = CHROME_UA;
      callback({ requestHeaders: details.requestHeaders });
    },
  );
}

function applyWindowAgent(win) {
  win.webContents.setUserAgent(CHROME_UA);
  win.webContents.setBackgroundThrottling(false);
}

async function allCookies() {
  const ses = mjSession();
  const batches = await Promise.all([
    ses.cookies.get({ domain: "midjourney.com" }),
    ses.cookies.get({ domain: ".midjourney.com" }),
    ses.cookies.get({ url: SITE }),
    ses.cookies.get({ url: "https://midjourney.com" }),
  ]);
  const seen = new Set();
  const cookies = [];
  for (const batch of batches) {
    for (const cookie of batch) {
      const key = `${cookie.domain}|${cookie.name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      cookies.push({ name: cookie.name, domain: cookie.domain });
    }
  }
  return cookies;
}

async function readPage(win) {
  if (!win || win.isDestroyed()) return null;
  try {
    const facts = await withTimeout(win.webContents.executeJavaScript(PAGE_PROBE, true), 5000, "offline");
    return facts && typeof facts === "object" ? facts : null;
  } catch {
    try {
      return {
        url: win.webContents.getURL(),
        title: win.webContents.getTitle(),
        prompt: false,
        avatar: false,
        userId: "",
        signIn: false,
      };
    } catch {
      return null;
    }
  }
}

function isVerificationPage(page) {
  return Boolean(page && (page.gate || looksLikeVerification(page.url, page.title)));
}

function observeSiteVerification(active) {
  siteVerificationSince = active ? siteVerificationSince ?? Date.now() : null;
  return active && Date.now() - siteVerificationSince >= VERIFICATION_GRACE_MS;
}

function reportSessionResult(result) {
  if (result.error === "session") {
    sessionRejected = true;
    trusted = false;
    cachedUserId = "";
  }
  return result;
}

async function currentLink() {
  const revision = sessionRevision;
  const disconnected = { connected: false, ready: false, gate: false, verificationRequired: false };
  if (signingOut) return disconnected;
  const cookies = await allCookies();
  const visible = loginWindow && !loginWindow.isDestroyed() ? loginWindow : null;
  const worker = workWindow && !workWindow.isDestroyed() ? workWindow : null;
  const page = await readPage(visible || worker);
  if (revision !== sessionRevision) return disconnected;
  const link = classifySession({ cookies, page });
  const siteVerification = isVerificationPage(page);
  const verificationRequired = observeSiteVerification(siteVerification) || cdnAccess.actionRequired;
  if (!link.hasCookies || link.gate) { trusted = false; cachedUserId = ""; }
  const sessionAvailable = !link.gate && !sessionRejected && !visible;
  if (sessionAvailable && link.connected) trusted = true;
  return {
    connected: sessionAvailable && (link.connected || trusted),
    ready: sessionAvailable && (link.ready || trusted),
    gate: link.gate,
    verificationRequired,
    verificationPending: !verificationRequired && (siteVerification || cdnAccess.blocked),
    signingIn: Boolean(visible),
    needsSignIn: sessionRejected,
  };
}

/** Runs a fetch inside the logged-in midjourney.com page, so cookies and Cloudflare clearance apply. */
async function pageJson(win, path, init, timeoutMs = 30_000) {
  const source = `(async () => {
    const init = ${JSON.stringify(init || {})};
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ${timeoutMs});
    try {
      const response = await fetch(${JSON.stringify(path)}, {
        method: init.method || "GET",
        credentials: "include",
        signal: controller.signal,
        headers: { "Content-Type": "application/json", "X-CSRF-Protection": "1" },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
      });
      let body = null;
      try { body = await response.json(); } catch (error) {}
      return { status: response.status, body };
    } catch (error) {
      return { status: 0, body: null, network: String(error && error.message || error) };
    } finally { clearTimeout(timer); }
  })()`;
  return withTimeout(win.webContents.executeJavaScript(source, true), timeoutMs, "timeout");
}

async function accountId(win) {
  if (cachedUserId) return cachedUserId;
  const account = await pageJson(win, "/api/user-account");
  if (account.status === 401 || account.status === 403) return { error: "session" };
  const id = account.body && account.body.user ? String(account.body.user.mjId || "") : "";
  if (isJobId(id)) cachedUserId = id;
  return cachedUserId;
}

async function confirmAccount(win) {
  if (!win || win.isDestroyed() || win.webContents.isLoadingMainFrame() ||
      new URL(win.webContents.getURL()).origin !== SITE || await pageIsGate(win)) return false;
  const revision = sessionRevision;
  const account = await pageJson(win, "/api/user-account", undefined, 5000);
  const id = account.body?.user?.mjId;
  if (revision !== sessionRevision || signingOut || win.isDestroyed() ||
      account.status !== 200 || !isJobId(id)) return false;
  cachedUserId = id;
  sessionRejected = false;
  trusted = true;
  return true;
}

const CAPTURE_SOURCE = `(() => {
  const root = window.__genesisSubmit || (window.__genesisSubmit = { seen: [], installed: false });
  if (!root.installed) {
    root.installed = true;
    const nativeFetch = window.fetch;
    window.fetch = function (input, init) {
      const pending = nativeFetch.apply(this, arguments);
      try {
        const url = typeof input === "string" ? input : input && input.url;
        if (url && String(url).includes("/api/submit-jobs")) {
          pending
            .then((response) => response.clone().json().then((body) => root.seen.push({ status: response.status, body })))
            .catch(() => undefined);
        }
      } catch (error) {}
      return pending;
    };
  }
  root.seen = [];
  const field = document.querySelector("#desktop_input_bar") || document.querySelector("textarea");
  if (!field) return false;
  field.focus();
  if (typeof field.select === "function") field.select();
  return true;
})()`;

/** Types into the imagine box like a person and reads the job id from the captured submit response. */
async function typedSubmit(win, prompt, signal) {
  if (signal?.aborted) return { error: "aborted" };
  const ready = await win.webContents.executeJavaScript(CAPTURE_SOURCE, true);
  if (!ready) return { error: "failed", detail: "no prompt box" };
  // DOM focus above is sufficient; never activate a background MJ window.
  await win.webContents.insertText(prompt);
  await delay(400);
  if (signal?.aborted) return { error: "aborted" };
  win.webContents.sendInputEvent({ type: "keyDown", keyCode: "Return" });
  win.webContents.sendInputEvent({ type: "char", keyCode: "\r" });
  win.webContents.sendInputEvent({ type: "keyUp", keyCode: "Return" });
  const deadline = Date.now() + 25_000;
  while (Date.now() < deadline) {
    const seen = await win.webContents.executeJavaScript("window.__genesisSubmit ? window.__genesisSubmit.seen : []", true);
    const result = capturedJobId(seen);
    if (result) return result;
    await delay(500);
  }
  return { error: "failed", detail: "no job id" };
}

async function pageIsGate(win) {
  if (!win || win.isDestroyed()) return false;
  const url = win.webContents.getURL();
  const title = win.webContents.getTitle();
  if (looksLikeGate(url, title)) return true;
  const page = await readPage(win);
  return Boolean(page && (page.gate || looksLikeGate(page.url, page.title)));
}

async function readyWorkWindow(signal) {
  const win = await ensureWorkWindow();
  if (!onSite(win.webContents.getURL())) await win.loadURL(HOME);
  let page = await readPage(win);
  while (isVerificationPage(page) && !observeSiteVerification(true) && !signal?.aborted) {
    await delay(500);
    page = await readPage(win);
  }
  if (signal?.aborted) return { error: "aborted" };
  if (isVerificationPage(page)) return { error: "verification", detail: VERIFICATION_MESSAGE };
  observeSiteVerification(false);
  if (page && looksLikeGate(page.url, page.title)) return reportSessionResult({ error: "session" });
  if (!workPinned && win.isVisible()) win.hide();
  return { win };
}

async function submitJob(prompt, mode, signal) {
  return submitLock.run(async () => {
    if (signal?.aborted) return { error: "aborted" };
    if (cdnAccess.blocked) {
      try { await cdnAccess.wait(); }
      catch (error) { return { error: "verification", detail: error.message }; }
    }
    const link = await currentLink();
    if (!link.ready && !link.verificationPending && !link.verificationRequired) return reportSessionResult({ error: "session" });
    const opened = await readyWorkWindow(signal);
    if (opened.error) return opened;
    const win = opened.win;
    const userId = await accountId(win);
    if (signal?.aborted) return { error: "aborted" };
    if (userId && typeof userId === "object") return reportSessionResult(userId);
    if (userId) {
      const sent = await pageJson(win, "/api/submit-jobs", { method: "POST", body: submitBody(prompt, mode, userId) });
      const result = readSubmitResult(sent.status, sent.body);
      if (result.jobId || result.error === "session") return reportSessionResult(result);
      if (sent.status >= 200 && sent.status < 300) return result;
    }
    return reportSessionResult(await typedSubmit(win, prompt, signal));
  });
}

async function jobStatus(jobId) {
  const opened = await readyWorkWindow();
  if (opened.error) return opened;
  const answer = await pageJson(opened.win, "/api/job-status", {
    method: "POST",
    body: { jobIds: [jobId], _frontend_source: JOB_STATUS_SOURCE },
  });
  if (answer.network) return { error: "network", detail: `Job status request: ${answer.network}` };
  if (answer.status >= 200 && answer.status < 300 && !Array.isArray(answer.body)) {
    return { error: "status", detail: "Job status returned invalid JSON instead of a job list." };
  }
  return reportSessionResult(readJobStatus(jobId, answer.status, answer.body));
}

async function sessionImage(url, signal) {
  const response = await mjSession().fetch(url, {
    signal, cache: "no-store", credentials: "include",
    headers: { "user-agent": CHROME_UA, accept: "image/png,image/jpeg,image/webp,image/avif,*/*", referer: `${SITE}/` },
  });
  const type = response.headers.get("content-type") || "";
  const challenge = response.headers.get("cf-mitigated") === "challenge";
  if (!response.ok || challenge) return { status: response.status, type, bytes: null, challenge };
  if (Number(response.headers.get("content-length")) > MAX_IMAGE_BYTES) throw new Error("image exceeds download size limit");
  return { status: response.status, type, bytes: Buffer.from(await response.arrayBuffer()) };
}

async function pageImage(url, win, timeoutMs) {
  if (!win || win.isDestroyed()) throw new Error("Midjourney session window unavailable");
  const result = await win.webContents.executeJavaScript(`(async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ${timeoutMs});
    try {
      const response = await fetch(${JSON.stringify(url)}, { credentials: "include", cache: "no-store", signal: controller.signal });
      const type = response.headers.get("content-type") || "";
      const challenge = response.headers.get("cf-mitigated") === "challenge";
      if (!response.ok || challenge) return { status: response.status, type, challenge };
      if (Number(response.headers.get("content-length")) > ${MAX_IMAGE_BYTES}) throw new Error("image exceeds download size limit");
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.length > ${MAX_IMAGE_BYTES}) throw new Error("image exceeds download size limit");
      let binary = "";
      for (let index = 0; index < bytes.length; index += 32768) binary += String.fromCharCode.apply(null, bytes.subarray(index, index + 32768));
      return { status: response.status, type, base64: btoa(binary) };
    } catch (error) {
      return { status: 0, network: String(error && error.message || error) };
    } finally { clearTimeout(timer); }
  })()`, true);
  if (result?.network) throw new Error(result.network);
  return { status: result?.status || 0, type: result?.type || "", challenge: result?.challenge === true, bytes: typeof result?.base64 === "string" ? Buffer.from(result.base64, "base64") : null };
}

/** Download four files concurrently with bounded session/page fallbacks. Never submit a new job here. */
async function jobFiles(jobId) {
  const opened = await readyWorkWindow();
  if (opened.error) return opened;
  let verificationDiagnostics = [];
  let results = await Promise.all(fullImageCandidates(jobId).map((candidates) => downloadImageCandidates(candidates, {
    sessionFetch: sessionImage,
    pageFetch: (url, _signal, timeoutMs) => pageImage(url, opened.win, timeoutMs),
  })));
  const challenge = results.find((result) => result.challengeUrl);
  if (challenge) {
    cdnAccess.requireVerification(challenge.challengeUrl);
    const initialDiagnostics = results.flatMap((result, index) => result.diagnostics.map((line) => `slot ${index + 1}: ${line}`));
    verificationDiagnostics = initialDiagnostics;
    try {
      const win = await cdnAccess.wait(true);
      // The renderer now has the CDN's own origin and the same persistent session.
      results = await Promise.all(fullImageCandidates(jobId).map((candidates) => downloadImageCandidates(candidates, {
        sessionFetch: (url, _signal, timeout) => pageImage(url, win, timeout),
        sessionLabel: "CDN page",
        requestMs: 8000, totalMs: 20000,
      })));
      const unresolved = results.find((result) => result.challengeUrl);
      if (unresolved) cdnAccess.requireVerification(unresolved.challengeUrl);
    } catch (error) {
      return { error: "verification", detail: error.message, diagnostics: [...initialDiagnostics, "Download paused for user Cloudflare verification; no new job submitted."] };
    }
  }
  const diagnostics = [...verificationDiagnostics, ...results.flatMap((result, index) => result.diagnostics.map((line) => `slot ${index + 1}: ${line}`))];
  const missing = results.findIndex((result) => !result.bytes);
  if (missing >= 0) return { error: "download", detail: `image ${missing + 1}/4 unavailable: ${results[missing].diagnostics.slice(-2).join("; ")}`, diagnostics };
  return { images: results.map((result) => result.bytes.toString("base64")), diagnostics };
}

async function injectBanner(win, bannerText = LOGIN_BANNER) {
  if (!win || win.isDestroyed()) return;
  const source = `(() => {
    const text = ${JSON.stringify(bannerText)};
    let bar = document.getElementById("genesis-mj-banner");
    if (!bar) {
      bar = document.createElement("div");
      bar.id = "genesis-mj-banner";
      bar.setAttribute("role", "status");
      bar.style.cssText = "position:fixed;top:0;left:0;right:0;z-index:2147483647;background:#142016;color:#d5ead4;font:600 14px/1.45 Segoe UI,system-ui,sans-serif;padding:12px 16px;text-align:center;";
      (document.body || document.documentElement).appendChild(bar);
    }
    bar.textContent = text;
    return true;
  })()`;
  await win.webContents.executeJavaScript(source, true).catch(() => undefined);
}

function wireWindow(win, { banner, bannerText }) {
  applyWindowAgent(win);
  const onLoad = () => {
    void (async () => {
      if (win.isDestroyed()) return;
      if (banner) await injectBanner(win, bannerText);
    })();
  };
  win.webContents.on("did-finish-load", onLoad);
  win.webContents.on("dom-ready", onLoad);
}

function createWindow({ show, title, banner = false, bannerText = LOGIN_BANNER }) {
  const win = new BrowserWindow({
    show,
    width: 1200,
    height: 860,
    title: title || "Midjourney",
    autoHideMenuBar: true,
    backgroundColor: "#161616",
    webPreferences: {
      partition: PARTITION,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  wireWindow(win, { banner, bannerText });
  return win;
}

async function ensureWorkWindow() {
  if (workWindow && !workWindow.isDestroyed()) return workWindow;
  if (!opening) {
    opening = (async () => {
      workWindow = createWindow({ show: false, title: "Midjourney" });
      workWindow.on("closed", () => {
        workWindow = null;
      });
      await workWindow.loadURL(HOME);
      return workWindow;
    })().finally(() => {
      opening = null;
    });
  }
  return opening;
}

function armLoginWatch(win) {
  let checking = false;
  const timer = setInterval(() => {
    if (checking || win.isDestroyed()) return;
    checking = true;
    void confirmAccount(win).then((confirmed) => {
      if (confirmed && !win.isDestroyed()) win.close();
    }).catch(() => false).finally(() => { checking = false; });
  }, 1500);
  win.on("closed", () => clearInterval(timer));
}

function openLoginWindow() {
  if (signingOut) return;
  if (loginWindow && !loginWindow.isDestroyed()) {
    loginWindow.show();
    loginWindow.focus();
    void injectBanner(loginWindow);
    return;
  }
  reportSessionResult({ error: "session" });
  loginWindow = createWindow({ show: true, title: LOGIN_BANNER, banner: true });
  loginWindow.webContents.setWindowOpenHandler(() => ({
    action: "allow",
    overrideBrowserWindowOptions: {
      autoHideMenuBar: true,
      title: LOGIN_BANNER,
      webPreferences: {
        partition: PARTITION,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        backgroundThrottling: false,
      },
    },
  }));
  armLoginWatch(loginWindow);
  loginWindow.on("closed", () => {
    loginWindow = null;
    if (!signingOut && workWindow && !workWindow.isDestroyed()) {
      const url = workWindow.webContents.getURL();
      if (!onSite(url) || looksLikeGate(url, workWindow.webContents.getTitle())) {
        void workWindow.loadURL(HOME).catch(() => undefined);
      }
    }
  });
  const win = loginWindow;
  void win.loadURL(HOME).then(() => injectBanner(win)).catch(() => undefined);
}

async function connectMidjourney() {
  if (signingOut) return "busy";
  if (!loginWindow && await ensureWorkWindow().then(confirmAccount).catch(() => false)) return "connected";
  openLoginWindow();
  return "opened";
}

function showWorkWindow() {
  if (signingOut) return;
  if (cdnAccess.blocked) {
    void cdnAccess.show().catch(() => undefined);
    return;
  }
  if (loginWindow && !loginWindow.isDestroyed()) {
    loginWindow.show();
    loginWindow.focus();
    return;
  }
  workPinned = true;
  void ensureWorkWindow().then((win) => {
    if (!win || win.isDestroyed()) return;
    win.show();
    win.focus();
  }).catch(() => undefined);
}

async function logoutMidjourney() {
  if (activeJobRequests || signingOut) return "busy";
  signingOut = true;
  sessionRevision++;
  try {
    trusted = false;
    cachedUserId = "";
    sessionRejected = false;
    siteVerificationSince = null;
    workPinned = false;
    cdnAccess = createCdnVerifier(cdnAdapter);
    const profile = mjSession();
    // Includes account-provider popups opened from the Midjourney login window.
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed() && win.webContents.session === profile) win.destroy();
    }
    await profile.clearData();
    await profile.clearAuthCache();
    await profile.cookies.flushStore();
    return "logged-out";
  } finally {
    signingOut = false;
  }
}

function startBridge() {
  const token = crypto.randomBytes(24).toString("hex");
  const server = http.createServer(async (req, res) => {
    if (req.headers["x-genesis-mj"] !== token) {
      send(res, 401, { error: "unauthorized" });
      return;
    }
    const usesSession = req.method === "POST" && ["/submit", "/status", "/files"].includes(req.url);
    if (usesSession && signingOut) {
      send(res, 200, { error: "session" });
      return;
    }
    if (usesSession) activeJobRequests++;
    try {
      if (req.method === "POST" && req.url === "/recycle-cull-file" && process.platform === "win32") {
        const { file, digest } = JSON.parse(await readBody(req, 64 * 1024));
        const path = require("node:path");
        const fs = require("node:fs/promises");
        const dir = path.dirname(file);
        if (path.basename(path.dirname(dir)) !== "_Rejected" || !/^[a-f0-9-]{36}$/.test(path.basename(dir)) ||
            path.relative(await fs.realpath(file), file) !== "" || !(await fs.lstat(file)).isFile() ||
            crypto.createHash("sha256").update(await fs.readFile(file)).digest("hex") !== digest) {
          send(res, 409, { recycled: false }); return;
        }
        await require("electron").shell.trashItem(file);
        send(res, 200, { recycled: true });
        return;
      }
      if (req.method === "GET" && req.url === "/session") {
        const link = await currentLink();
        send(res, 200, { connected: link.connected, ready: link.ready, verificationRequired: link.verificationRequired,
          verificationPending: link.verificationPending, signingIn: link.signingIn, needsSignIn: link.needsSignIn,
          runtime: { version: app.getVersion(), electron: process.versions.electron, chrome: process.versions.chrome,
            platform: process.platform, arch: process.arch, gate: link.gate } });
        return;
      }
      if (req.method === "POST" && req.url === "/show") {
        showWorkWindow();
        send(res, 200, { shown: true });
        return;
      }
      if (req.method === "POST" && req.url === "/submit") {
        const payload = JSON.parse(await readBody(req, 64 * 1024));
        const prompt = typeof payload.prompt === "string" ? payload.prompt.trim() : "";
        const mode = payload.mode === "relaxed" ? "relaxed" : "fast";
        if (!prompt) {
          send(res, 400, { error: "failed", detail: "empty prompt" });
          return;
        }
        const submission = new AbortController();
        res.once("close", () => { if (!res.writableEnded) submission.abort(); });
        send(res, 200, await submitJob(prompt, mode, submission.signal));
        return;
      }
      if (req.method === "POST" && (req.url === "/status" || req.url === "/files")) {
        const payload = JSON.parse(await readBody(req, 64 * 1024));
        const jobId = typeof payload.jobId === "string" ? payload.jobId.toLowerCase() : "";
        if (!isJobId(jobId)) {
          send(res, 400, { error: "failed", detail: "job id" });
          return;
        }
        send(res, 200, req.url === "/status" ? await jobStatus(jobId) : await jobFiles(jobId));
        return;
      }
      send(res, 404, { error: "missing" });
    } catch (error) {
      const message = error instanceof Error ? error.message : "failed";
      send(res, 200, { error: message === "timeout" ? "timeout" : "failed", detail: message === "timeout" ? "timeout" : "bridge" });
    } finally {
      if (usesSession) activeJobRequests--;
    }
  });
  bridgeServer = server;
  server.listen(0, "127.0.0.1");
  return new Promise((resolve) => {
    server.on("listening", () => {
      const address = server.address();
      const port = address && typeof address === "object" ? address.port : 0;
      bridgeToken = token;
      bridgeUrl = `http://127.0.0.1:${port}`;
      resolve({ url: bridgeUrl, token: bridgeToken });
    });
  });
}

async function installMidjourney(ipcMain) {
  installUserAgent();
  await startBridge();
  ipcMain.handle("connect-midjourney", connectMidjourney);
  ipcMain.handle("show-midjourney", () => {
    showWorkWindow();
    return true;
  });
}

/** Hidden windows and the bridge socket would otherwise keep the process alive after the main window closes. */
function shutdownMidjourney() {
  for (const win of [loginWindow, workWindow, cdnWindow]) {
    if (win && !win.isDestroyed()) win.destroy();
  }
  loginWindow = null;
  workWindow = null;
  cdnWindow = null;
  if (bridgeServer) {
    bridgeServer.close();
    if (typeof bridgeServer.closeAllConnections === "function") bridgeServer.closeAllConnections();
    bridgeServer = null;
  }
}

function midjourneyEnv(env) {
  if (!bridgeUrl || !bridgeToken) return env;
  env.LOTTO_MJ_BRIDGE = bridgeUrl;
  env.LOTTO_MJ_BRIDGE_TOKEN = bridgeToken;
  return env;
}

module.exports = { installMidjourney, logoutMidjourney, midjourneyEnv, shutdownMidjourney };
