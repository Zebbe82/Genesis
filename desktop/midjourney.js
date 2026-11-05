const { BrowserWindow, session } = require("electron");
const http = require("node:http");
const crypto = require("node:crypto");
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
  readJobStatus,
  readSubmitResult,
  submitBody,
} = require("./midjourney-logic");

const PARTITION = "persist:midjourney";
const HOME = "https://www.midjourney.com/imagine";
const SITE = "https://www.midjourney.com";
const MIN_IMAGE_BYTES = 8000;

let bridgeUrl = "";
let bridgeToken = "";
let bridgeServer = null;
let loginWindow = null;
let workWindow = null;
let opening = null;
let trusted = false;
let workPinned = false;
let userAgentInstalled = false;
let cachedUserId = "";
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

async function currentLink() {
  const cookies = await allCookies();
  const visible = loginWindow && !loginWindow.isDestroyed() ? loginWindow : null;
  const worker = workWindow && !workWindow.isDestroyed() ? workWindow : null;
  const page = await readPage(visible || worker);
  const link = classifySession({ cookies, page });
  if (!link.hasCookies) trusted = false;
  if (link.connected) trusted = true;
  return {
    connected: link.connected || trusted,
    ready: link.ready || trusted,
    gate: Boolean(page && looksLikeGate(page.url, page.title)),
  };
}

/** Runs a fetch inside the logged-in midjourney.com page, so cookies and Cloudflare clearance apply. */
async function pageJson(win, path, init, timeoutMs = 30_000) {
  const source = `(async () => {
    const init = ${JSON.stringify(init || {})};
    try {
      const response = await fetch(${JSON.stringify(path)}, {
        method: init.method || "GET",
        credentials: "include",
        headers: { "Content-Type": "application/json", "X-CSRF-Protection": "1" },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
      });
      let body = null;
      try { body = await response.json(); } catch (error) {}
      return { status: response.status, body };
    } catch (error) {
      return { status: 0, body: null, network: String(error && error.message || error) };
    }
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
async function typedSubmit(win, prompt) {
  const ready = await win.webContents.executeJavaScript(CAPTURE_SOURCE, true);
  if (!ready) return { error: "failed", detail: "no prompt box" };
  win.webContents.focus();
  await win.webContents.insertText(prompt);
  await delay(400);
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
  return Boolean(page && looksLikeGate(page.url, page.title));
}

async function readyWorkWindow() {
  const win = await ensureWorkWindow();
  if (!onSite(win.webContents.getURL())) await win.loadURL(HOME);
  if (await pageIsGate(win)) {
    await revealGate(win);
    return { error: "session" };
  }
  if (!workPinned && win.isVisible()) win.hide();
  return { win };
}

async function submitJob(prompt, mode) {
  return submitLock.run(async () => {
    const link = await currentLink();
    if (!link.ready && !link.connected) return { error: "session" };
    const opened = await readyWorkWindow();
    if (opened.error) return opened;
    const win = opened.win;
    const userId = await accountId(win);
    if (userId && typeof userId === "object") return userId;
    if (userId) {
      const sent = await pageJson(win, "/api/submit-jobs", { method: "POST", body: submitBody(prompt, mode, userId) });
      const result = readSubmitResult(sent.status, sent.body);
      if (result.jobId || result.error === "session") return result;
      if (sent.status >= 200 && sent.status < 300) return result;
    }
    return typedSubmit(win, prompt);
  });
}

async function jobStatus(jobId) {
  const opened = await readyWorkWindow();
  if (opened.error) return opened;
  const answer = await pageJson(opened.win, "/api/job-status", {
    method: "POST",
    body: { jobIds: [jobId], _frontend_source: JOB_STATUS_SOURCE },
  });
  return readJobStatus(jobId, answer.status, answer.body);
}

function imageBytes(type, bytes) {
  if (bytes.length < MIN_IMAGE_BYTES) return null;
  if (type && !type.startsWith("image/") && !type.includes("octet-stream")) return null;
  return bytes;
}

async function downloadOne(url, win) {
  try {
    const response = await mjSession().fetch(url, {
      headers: {
        "user-agent": CHROME_UA,
        accept: "image/avif,image/webp,image/png,image/jpeg,*/*",
        referer: "https://www.midjourney.com/",
      },
    });
    if (response.ok) {
      const got = imageBytes(response.headers.get("content-type") || "", Buffer.from(await response.arrayBuffer()));
      if (got) return got;
    } else if (response.status === 404) {
      return null;
    }
  } catch {
    // The page fetch below uses the logged-in cookies when session.fetch is blocked.
  }
  if (!win || win.isDestroyed()) return null;
  try {
    const result = await win.webContents.executeJavaScript(
      `fetch(${JSON.stringify(url)}, { credentials: "include" }).then(async (response) => {
        if (!response.ok) return null;
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (bytes.length < ${MIN_IMAGE_BYTES}) return null;
        let binary = "";
        const step = 32768;
        for (let index = 0; index < bytes.length; index += step) binary += String.fromCharCode.apply(null, bytes.subarray(index, index + step));
        return btoa(binary);
      }).catch(() => null)`,
      true,
    );
    if (typeof result === "string" && result.length > 32) {
      return imageBytes("", Buffer.from(result, "base64"));
    }
  } catch {
    return null;
  }
  return null;
}

/** Four separate full-size files, png first. Called only after job-status says completed. */
async function jobFiles(jobId) {
  const opened = await readyWorkWindow();
  const win = opened.win || null;
  const images = [];
  for (const candidates of fullImageCandidates(jobId)) {
    let got = null;
    for (const url of candidates) {
      got = await downloadOne(url, win);
      if (got) break;
    }
    if (!got) return { error: "download", detail: `slot ${images.length}` };
    images.push(got.toString("base64"));
  }
  return { images };
}

async function injectBanner(win) {
  if (!win || win.isDestroyed()) return;
  const source = `(() => {
    const text = ${JSON.stringify(LOGIN_BANNER)};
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

function wireWindow(win, { showOnGate, banner }) {
  applyWindowAgent(win);
  const onLoad = () => {
    void (async () => {
      if (win.isDestroyed()) return;
      const url = win.webContents.getURL();
      const title = win.webContents.getTitle();
      if (banner) await injectBanner(win);
      if (showOnGate && looksLikeGate(url, title)) {
        if (!win.isDestroyed()) win.show();
        await injectBanner(win);
      }
    })();
  };
  win.webContents.on("did-finish-load", onLoad);
  win.webContents.on("dom-ready", onLoad);
}

function createWindow({ show, title, banner = false }) {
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
  wireWindow(win, { showOnGate: !banner, banner });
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

async function revealGate(win) {
  if (!win || win.isDestroyed()) return;
  win.show();
  win.focus();
  await injectBanner(win);
}

function armLoginWatch(win) {
  const timer = setInterval(() => {
    void (async () => {
      if (!win || win.isDestroyed()) {
        clearInterval(timer);
        return;
      }
      const page = await readPage(win);
      const cookies = await allCookies();
      const link = classifySession({ cookies, page });
      if (link.connected) {
        trusted = true;
        clearInterval(timer);
        if (!win.isDestroyed()) win.close();
      }
    })();
  }, 1500);
  win.on("closed", () => clearInterval(timer));
}

function openLoginWindow() {
  if (loginWindow && !loginWindow.isDestroyed()) {
    loginWindow.show();
    loginWindow.focus();
    void injectBanner(loginWindow);
    return;
  }
  cachedUserId = "";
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
    if (workWindow && !workWindow.isDestroyed()) {
      const url = workWindow.webContents.getURL();
      if (!onSite(url) || looksLikeGate(url, workWindow.webContents.getTitle())) {
        void workWindow.loadURL(HOME).catch(() => undefined);
      }
    }
  });
  void loginWindow.loadURL(HOME).then(() => injectBanner(loginWindow));
}

function showWorkWindow() {
  workPinned = true;
  void ensureWorkWindow().then((win) => {
    if (!win || win.isDestroyed()) return;
    win.show();
    win.focus();
  });
}

function startBridge() {
  const token = crypto.randomBytes(24).toString("hex");
  const server = http.createServer(async (req, res) => {
    if (req.headers["x-genesis-mj"] !== token) {
      send(res, 401, { error: "unauthorized" });
      return;
    }
    try {
      if (req.method === "GET" && req.url === "/session") {
        const link = await currentLink();
        send(res, 200, { connected: link.connected, ready: link.ready });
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
        send(res, 200, await submitJob(prompt, mode));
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
  ipcMain.handle("connect-midjourney", () => {
    openLoginWindow();
    return true;
  });
  ipcMain.handle("show-midjourney", () => {
    showWorkWindow();
    return true;
  });
}

/** Hidden windows and the bridge socket would otherwise keep the process alive after the main window closes. */
function shutdownMidjourney() {
  for (const win of [loginWindow, workWindow]) {
    if (win && !win.isDestroyed()) win.destroy();
  }
  loginWindow = null;
  workWindow = null;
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

module.exports = { installMidjourney, midjourneyEnv, shutdownMidjourney };
