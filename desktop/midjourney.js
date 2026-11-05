const { BrowserWindow, session } = require("electron");
const http = require("node:http");
const crypto = require("node:crypto");
const {
  CHROME_UA,
  LOGIN_BANNER,
  PAGE_PROBE,
  SUBMIT_GAP_MS,
  classifySession,
  createSubmitLock,
  claimNewJob,
  imageCandidates,
  ingest,
  isJobDone,
  isJobFailed,
  looksLikeGate,
} = require("./midjourney-logic");

const PARTITION = "persist:midjourney";
const HOME = "https://www.midjourney.com/imagine";
const SITE = "https://www.midjourney.com";

let bridgeUrl = "";
let bridgeToken = "";
let loginWindow = null;
let workWindow = null;
let opening = null;
let trusted = false;
let workPinned = false;
let userAgentInstalled = false;
const submitLock = createSubmitLock(SUBMIT_GAP_MS);
const fileCache = new Map();
const claimedJobIds = new Set();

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

const WATCHER_SOURCE = `(() => {
  const ingest = ${ingest.toString()};
  const root = window.__genesisMj || { ids: [], jobs: {}, installed: false };
  root.ingest = ingest;
  window.__genesisMj = root;
  if (root.installed) return true;
  root.installed = true;
  function take(payload) {
    try { ingest(root, payload); } catch (error) {}
  }
  const nativeFetch = window.fetch.bind(window);
  window.fetch = function (...args) {
    return nativeFetch(...args).then((response) => {
      try {
        response.clone().text().then(take).catch(() => undefined);
      } catch (error) {}
      return response;
    });
  };
  const nativeSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function (...args) {
    this.addEventListener("load", () => take(this.responseText));
    return nativeSend.apply(this, args);
  };
  const NativeWS = window.WebSocket;
  function WrappedWS(...args) {
    const socket = new NativeWS(...args);
    socket.addEventListener("message", (event) => take(event.data));
    return socket;
  }
  WrappedWS.prototype = NativeWS.prototype;
  window.WebSocket = WrappedWS;
  const observe = new MutationObserver(() => scan());
  function scan() {
    const bits = [];
    try {
      const entries = performance.getEntriesByType("resource");
      for (const entry of entries) if (entry && entry.name) bits.push(entry.name);
    } catch (error) {}
    const nodes = document.querySelectorAll("img,source,a,[data-job-id],[style*='cdn.midjourney.com']");
    for (const node of nodes) {
      bits.push(node.currentSrc || node.src || node.href || "");
      bits.push(node.srcset || "");
      const style = node.getAttribute ? node.getAttribute("style") || "" : "";
      if (style) bits.push(style);
      const dataId = node.getAttribute ? node.getAttribute("data-job-id") || "" : "";
      if (dataId) bits.push("/jobs/" + dataId);
    }
    take(bits.join("\\n"));
    const cards = [];
    const seen = {};
    for (const img of document.querySelectorAll("img")) {
      const src = (img.currentSrc || img.src || "") + " " + (img.srcset || "");
      const match = /cdn\\.midjourney\\.com\\/([0-9a-f-]{36})\\//i.exec(src);
      if (!match) continue;
      const id = match[1].toLowerCase();
      if (seen[id]) continue;
      seen[id] = true;
      const card = img.closest("article, li, a, div") || img.parentElement;
      const text = card && card.innerText ? card.innerText.slice(0, 400) : "";
      const html = card && card.innerHTML ? card.innerHTML.slice(0, 600) : "";
      const inProgress = /<video/i.test(html) || /\\b\\d{1,2}%\\b|\\b(?:waiting|starting|queued|running)\\b/i.test(text);
      cards.push({ id: id, inProgress: inProgress });
    }
    if (cards.length) take(JSON.stringify({ cards: cards }));
  }
  root.scan = scan;
  if (document.documentElement) observe.observe(document.documentElement, { subtree: true, childList: true, attributes: true });
  scan();
  return true;
})()`;

async function installWatcher(win) {
  await win.webContents.executeJavaScript(WATCHER_SOURCE, true);
  await win.webContents.executeJavaScript(
    "window.__genesisMj && window.__genesisMj.scan && window.__genesisMj.scan()",
    true,
  );
}

async function attachNetwork(win) {
  if (win.isDestroyed() || win.__genesisNet) return;
  try {
    win.webContents.debugger.attach("1.3");
  } catch (error) {
    if (!String(error && error.message).includes("Already attached")) return;
  }
  win.__genesisNet = true;
  try {
    await win.webContents.debugger.sendCommand("Network.enable");
  } catch {
    return;
  }
  win.webContents.debugger.on("message", (_event, method, params) => {
    if (method !== "Network.responseReceived" || win.isDestroyed()) return;
    const url = params && params.response ? params.response.url : "";
    if (!/midjourney\.com/i.test(url || "")) return;
    void win.webContents.debugger
      .sendCommand("Network.getResponseBody", { requestId: params.requestId })
      .then((body) => {
        if (!body || win.isDestroyed()) return;
        const payload = JSON.stringify(body.body || "");
        return win.webContents.executeJavaScript(
          `window.__genesisMj && window.__genesisMj.ingest && window.__genesisMj.ingest(window.__genesisMj, ${payload})`,
          true,
        );
      })
      .catch(() => undefined);
  });
}

async function readBook(win) {
  try {
    await win.webContents.executeJavaScript(
      "window.__genesisMj && window.__genesisMj.scan && window.__genesisMj.scan()",
      true,
    );
  } catch {
    // The watcher may still be installing. The book below is whatever was captured.
  }
  const book = await win.webContents.executeJavaScript(
    "window.__genesisMj ? { ids: window.__genesisMj.ids.slice(), jobs: window.__genesisMj.jobs } : { ids: [], jobs: {} }",
    true,
  );
  return book && typeof book === "object" ? book : { ids: [], jobs: {} };
}

async function jobSnapshot(win, jobId) {
  const payload = JSON.stringify(jobId);
  const job = await win.webContents.executeJavaScript(
    `window.__genesisMj && window.__genesisMj.jobs ? window.__genesisMj.jobs[${payload}] : null`,
    true,
  );
  return job && typeof job === "object" ? job : null;
}

function fillScript(prompt) {
  return `(() => {
    const prompt = ${JSON.stringify(prompt)};
    function visible(node) {
      if (!node || !node.getBoundingClientRect) return false;
      const box = node.getBoundingClientRect();
      return box.width > 40 && box.height > 8;
    }
    const nodes = Array.from(document.querySelectorAll("textarea, [contenteditable='true'], input[type='text'], input:not([type])"));
    const field = nodes.find(visible) || nodes[0];
    if (!field) return { ok: false, reason: "no prompt box" };
    field.focus();
    if (field.isContentEditable) {
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(field);
      selection.removeAllRanges();
      selection.addRange(range);
      document.execCommand("insertText", false, prompt);
      field.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: prompt }));
    } else {
      const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value") && Object.getOwnPropertyDescriptor(proto, "value").set;
      if (setter) setter.call(field, prompt);
      else field.value = prompt;
      field.dispatchEvent(new Event("input", { bubbles: true }));
      field.dispatchEvent(new Event("change", { bubbles: true }));
    }
    const enter = { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true };
    field.dispatchEvent(new KeyboardEvent("keydown", enter));
    field.dispatchEvent(new KeyboardEvent("keypress", enter));
    field.dispatchEvent(new KeyboardEvent("keyup", enter));
    const form = field.closest ? field.closest("form") : null;
    const button = (form && form.querySelector("button")) ||
      document.querySelector("button[type='submit'], button[aria-label*='submit' i], button[aria-label*='imagine' i], button[aria-label*='send' i]");
    if (button) button.click();
    return { ok: true };
  })()`;
}

function apiScript(prompt, mode) {
  return `(() => {
    const prompt = ${JSON.stringify(prompt)};
    const mode = ${JSON.stringify(mode)};
    function userId() {
      for (const node of document.querySelectorAll("script")) {
        const text = node.textContent || "";
        if (!text.includes("initialAuthUser")) continue;
        try {
          const data = JSON.parse(text);
          if (data && data.initialAuthUser && data.initialAuthUser.id) return String(data.initialAuthUser.id);
        } catch (error) {}
      }
      return "";
    }
    const id = userId();
    if (!id) return Promise.resolve({ error: "session" });
    return fetch("/api/submit-jobs", {
      method: "POST",
      headers: { "content-type": "application/json", "x-csrf-protection": "1" },
      credentials: "include",
      body: JSON.stringify({
        f: { mode: mode, private: false },
        channelId: "singleplayer_" + id,
        metadata: { imagePrompts: 0, imageReferences: 0, characterReferences: 0, depthReferences: 0 },
        t: "imagine",
        prompt: prompt
      })
    }).then(async (response) => {
      if (response.status === 401 || response.status === 403) return { error: "session" };
      if (!response.ok) return { error: "failed", detail: "submit " + response.status };
      const body = await response.json();
      const success = body && Array.isArray(body.success) ? body.success[0] : null;
      if (body && Array.isArray(body.failure) && body.failure.length > 0 && !success) {
        const reason = body.failure[0] && (body.failure[0].error || body.failure[0].message);
        return { error: "failed", detail: reason ? String(reason) : "rejected" };
      }
      if (!success || !success.job_id) return { error: "failed", detail: "no job" };
      return { jobId: String(success.job_id) };
    }).catch(() => ({ error: "failed", detail: "network" }));
  })()`;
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
      if (!win.isDestroyed() && onSite(url)) {
        await installWatcher(win).catch(() => undefined);
        await attachNetwork(win).catch(() => undefined);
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

async function pageIsGate(win) {
  if (!win || win.isDestroyed()) return false;
  const url = win.webContents.getURL();
  const title = win.webContents.getTitle();
  if (looksLikeGate(url, title)) return true;
  const page = await readPage(win);
  return Boolean(page && looksLikeGate(page.url, page.title));
}

async function pressEnter(win) {
  try {
    win.webContents.focus();
    win.webContents.sendInputEvent({ type: "keyDown", keyCode: "Enter" });
    win.webContents.sendInputEvent({ type: "keyUp", keyCode: "Enter" });
  } catch {
    // The page also receives a DOM Enter event from the fill script.
  }
}

async function submitOne(win, prompt, mode, timeoutMs) {
  if (await pageIsGate(win)) {
    await revealGate(win);
    return { error: "session" };
  }
  if (!onSite(win.webContents.getURL())) await win.loadURL(HOME);
  if (!workPinned && win.isVisible()) win.hide();
  await installWatcher(win);
  await attachNetwork(win);
  const before = await readBook(win);
  const known = before.ids || [];
  const filled = await win.webContents.executeJavaScript(fillScript(prompt), true);
  await pressEnter(win);
  let jobId = "";
  if (!filled || filled.ok === false) {
    const api = await win.webContents.executeJavaScript(apiScript(prompt, mode), true);
    if (api && api.error === "session") return { error: "session" };
    if (api && api.jobId) jobId = String(api.jobId).toLowerCase();
    if (!jobId && api && api.error) return api;
  }
  const claimDeadline = Date.now() + Math.max(20_000, Math.min(Number(timeoutMs) || 90_000, 90_000));
  while (!jobId && Date.now() < claimDeadline) {
    const book = await readBook(win);
    jobId = claimNewJob({ known, claimed: [...claimedJobIds], book, prompt });
    if (jobId) break;
    await delay(1500);
  }
  if (!jobId) return { error: "failed", detail: filled && filled.reason ? filled.reason : "no job" };
  jobId = String(jobId).toLowerCase();
  claimedJobIds.add(jobId);
  return { jobId };
}

async function waitForJob(win, jobId, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let latest = null;
  const probes = [
    `https://cdn.midjourney.com/${jobId}/0_0.jpeg`,
    `https://cdn.midjourney.com/${jobId}/0_0_2048_N.webp`,
    `https://cdn.midjourney.com/${jobId}/0_0_1024_N.webp`,
    `https://cdn.midjourney.com/${jobId}/0_0.png`,
    `https://cdn.midjourney.com/${jobId}/0_0.webp`,
  ];
  while (Date.now() < deadline) {
    if (win.isDestroyed()) return { error: "failed", detail: "window" };
    if (await pageIsGate(win)) {
      await revealGate(win);
      return { error: "session" };
    }
    const book = await readBook(win);
    latest = book.jobs && book.jobs[jobId] ? book.jobs[jobId] : await jobSnapshot(win, jobId);
    if (isJobFailed(latest)) return { error: "failed", detail: latest && latest.state ? latest.state : "failed" };
    const ready = latest && ["0", "1", "2", "3"].every((index) => latest.urls && latest.urls[index]);
    if (ready) {
      for (const url of probes) {
        const probed = await downloadOne(url, win);
        if (probed) return { job: { ...latest, probed: true, state: latest.state || "completed" } };
      }
    }
    if (isJobDone(latest)) return { job: latest };
    await delay(1500);
  }
  return { error: "timeout", detail: latest && latest.state ? latest.state : "timeout" };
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
      const type = response.headers.get("content-type") || "";
      if (!type || type.startsWith("image/") || type.includes("octet-stream")) {
        const bytes = Buffer.from(await response.arrayBuffer());
        if (bytes.length >= 8000) return bytes;
      }
    }
  } catch {
    // The page fetch below uses the logged-in cookies when session.fetch is blocked.
  }
  if (!win || win.isDestroyed()) return null;
  try {
    const encoded = JSON.stringify(url);
    const result = await win.webContents.executeJavaScript(
      `fetch(${encoded}, { credentials: "include" }).then(async (response) => {
        if (!response.ok) return null;
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (bytes.length < 8000) return null;
        let binary = "";
        const step = 32768;
        for (let index = 0; index < bytes.length; index += step) binary += String.fromCharCode.apply(null, bytes.subarray(index, index + step));
        return btoa(binary);
      }).catch(() => null)`,
      true,
    );
    if (typeof result === "string" && result.length > 32) {
      const bytes = Buffer.from(result, "base64");
      if (bytes.length >= 8000) return bytes;
    }
  } catch {
    return null;
  }
  return null;
}

async function downloadQuad(win, jobId, job) {
  const hinted = job && job.urls ? Object.values(job.urls) : [];
  const groups = imageCandidates(jobId, hinted);
  const buffers = [];
  for (const candidates of groups) {
    let got = null;
    for (const url of candidates) {
      try {
        got = await downloadOne(url, win);
      } catch {
        got = null;
      }
      if (got) break;
    }
    if (!got) return null;
    buffers.push(got);
  }
  return buffers;
}

async function runJob(prompt, mode, timeoutMs) {
  const submitted = await submitLock.run(async () => {
    const link = await currentLink();
    if (!link.ready && !link.connected) return { error: "session" };
    const win = await ensureWorkWindow();
    return submitOne(win, prompt, mode, timeoutMs);
  });
  if (!submitted || submitted.error || !submitted.jobId) return submitted || { error: "failed", detail: "empty" };
  const win = await ensureWorkWindow();
  const waited = await waitForJob(win, submitted.jobId, timeoutMs);
  if (waited.error) return { jobId: submitted.jobId, ...waited };
  const buffers = await downloadQuad(win, submitted.jobId, waited.job);
  if (!buffers) return { error: "download", detail: "incomplete", jobId: submitted.jobId };
  const images = buffers.map((buffer) => buffer.toString("base64"));
  fileCache.set(submitted.jobId, images);
  const urls = imageCandidates(submitted.jobId, waited.job && waited.job.urls ? Object.values(waited.job.urls) : []).map(
    (group) => group[0],
  );
  return { jobId: submitted.jobId, status: { urls, state: waited.job && waited.job.state ? waited.job.state : "completed" }, images };
}

function allowedFileUrl(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && /(^|\.)midjourney\.com$/i.test(parsed.hostname);
  } catch {
    return false;
  }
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
      if (req.method === "POST" && req.url === "/job") {
        const payload = JSON.parse(await readBody(req, 64 * 1024));
        const prompt = typeof payload.prompt === "string" ? payload.prompt : "";
        const mode = payload.mode === "relaxed" ? "relaxed" : "fast";
        const timeoutMs = Math.min(50 * 60 * 1000, Math.max(60_000, Number(payload.timeoutMs) || 0));
        if (!prompt.trim()) {
          send(res, 400, { error: "failed", detail: "empty prompt" });
          return;
        }
        const result = await runJob(prompt, mode, timeoutMs);
        send(res, 200, result && typeof result === "object" ? result : { error: "failed", detail: "empty" });
        return;
      }
      if (req.method === "POST" && req.url === "/files") {
        const payload = JSON.parse(await readBody(req, 64 * 1024));
        const urls = Array.isArray(payload.urls) ? payload.urls.filter(allowedFileUrl).slice(0, 4) : [];
        if (urls.length !== 4) {
          send(res, 200, { error: "download", detail: "urls" });
          return;
        }
        const cachedKey = typeof payload.jobId === "string" ? payload.jobId.toLowerCase() : "";
        if (cachedKey && fileCache.has(cachedKey)) {
          send(res, 200, { images: fileCache.get(cachedKey) });
          return;
        }
        const buffers = [];
        for (const url of urls) {
          const bytes = await downloadOne(url);
          if (!bytes) {
            send(res, 200, { error: "download", detail: "incomplete" });
            return;
          }
          buffers.push(bytes.toString("base64"));
        }
        send(res, 200, { images: buffers });
        return;
      }
      send(res, 404, { error: "missing" });
    } catch (error) {
      const message = error instanceof Error ? error.message : "failed";
      send(res, 200, { error: message === "timeout" ? "timeout" : "failed", detail: message === "timeout" ? "timeout" : "bridge" });
    }
  });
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

function midjourneyEnv(env) {
  if (!bridgeUrl || !bridgeToken) return env;
  env.LOTTO_MJ_BRIDGE = bridgeUrl;
  env.LOTTO_MJ_BRIDGE_TOKEN = bridgeToken;
  return env;
}

module.exports = { installMidjourney, midjourneyEnv };
