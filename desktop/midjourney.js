const { BrowserWindow, session } = require("electron");
const http = require("node:http");
const crypto = require("node:crypto");

const PARTITION = "persist:midjourney";
const HOME = "https://www.midjourney.com/imagine";
const SITE = "https://www.midjourney.com";

let bridgeUrl = "";
let bridgeToken = "";
let loginWindow = null;
let workWindow = null;
let opening = null;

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
  const body = JSON.stringify(payload);
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
  res.end(body);
}

const PROBE_SCRIPT = `(() => {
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
  if (id) return Promise.resolve({ connected: true });
  return fetch("/api/auth/session", { headers: { "x-csrf-protection": "1" }, credentials: "include" })
    .then((response) => (response.ok ? response.json() : null))
    .then((body) => {
      const user = body && (body.user || body.initialAuthUser);
      return { connected: Boolean(user && (user.id || user.email)) };
    })
    .catch(() => ({ connected: false }));
})()`;

function jobScript(prompt, mode, timeoutMs) {
  return `(() => {
    const prompt = ${JSON.stringify(prompt)};
    const mode = ${JSON.stringify(mode)};
    const timeoutMs = ${Number(timeoutMs) || 0};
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
    function stateOf(entry) {
      if (!entry || typeof entry !== "object") return "";
      return String(entry.current_status || entry.status || entry.event_type || "").toLowerCase();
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
        metadata: {
          isMobile: null,
          imagePrompts: 0,
          imageReferences: 0,
          characterReferences: 0,
          depthReferences: 0,
          lightboxOpen: null
        },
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
      const jobId = String(success.job_id);
      const deadline = Date.now() + timeoutMs;
      let latest = success;
      while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 4000));
        const statusResponse = await fetch("/api/job-status", {
          method: "POST",
          headers: { "content-type": "application/json", "x-csrf-protection": "1" },
          credentials: "include",
          body: JSON.stringify({ jobIds: [jobId] })
        });
        if (statusResponse.status === 401 || statusResponse.status === 403) return { error: "session" };
        if (!statusResponse.ok) continue;
        const entries = await statusResponse.json();
        const entry = Array.isArray(entries) ? entries[0] : entries;
        if (entry) latest = entry;
        const state = stateOf(entry);
        if (state === "completed" || state === "complete" || state === "done" || state === "success") {
          return { jobId: jobId, status: entry };
        }
        if (state === "failed" || state === "cancelled" || state === "canceled" || state === "error" || state === "banned" || state === "moderated") {
          return { error: "failed", detail: state };
        }
      }
      return { error: "timeout", detail: stateOf(latest) || "timeout" };
    }).catch(() => ({ error: "failed", detail: "network" }));
  })()`;
}

function filesScript(urls) {
  return `(() => {
    const urls = ${JSON.stringify(urls)};
    function encode(bytes) {
      let binary = "";
      const step = 0x8000;
      for (let index = 0; index < bytes.length; index += step) {
        binary += String.fromCharCode.apply(null, bytes.subarray(index, index + step));
      }
      return btoa(binary);
    }
    return Promise.all(urls.map((url) => fetch(url, { credentials: "include" }).then(async (response) => {
      if (response.status === 401 || response.status === 403) return { error: "session" };
      if (!response.ok) return { error: "download", detail: String(response.status) };
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.length < 32) return { error: "download", detail: "empty" };
      return { image: encode(bytes) };
    }))).then((rows) => {
      if (rows.some((row) => row && row.error === "session")) return { error: "session" };
      if (rows.some((row) => !row || !row.image)) return { error: "download", detail: "incomplete" };
      return { images: rows.map((row) => row.image) };
    }).catch(() => ({ error: "download", detail: "network" }));
  })()`;
}

async function ensureWorkWindow() {
  if (workWindow && !workWindow.isDestroyed() && onSite(workWindow.webContents.getURL())) {
    return workWindow;
  }
  if (!opening) {
    opening = (async () => {
      if (!workWindow || workWindow.isDestroyed()) {
        workWindow = new BrowserWindow({
          show: false,
          webPreferences: {
            partition: PARTITION,
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true,
            backgroundThrottling: false,
          },
        });
        workWindow.on("closed", () => {
          workWindow = null;
        });
      }
      await workWindow.loadURL(HOME);
      return workWindow;
    })().finally(() => {
      opening = null;
    });
  }
  return opening;
}

async function probeConnected() {
  const cookies = await mjSession().cookies.get({ url: SITE });
  if (!cookies.length) return false;
  try {
    let win = await withTimeout(ensureWorkWindow(), 20000, "offline");
    let result = await withTimeout(win.webContents.executeJavaScript(PROBE_SCRIPT, true), 8000, "offline");
    if (result && result.connected) return true;
    await withTimeout(win.webContents.loadURL(HOME), 20000, "offline");
    result = await withTimeout(win.webContents.executeJavaScript(PROBE_SCRIPT, true), 8000, "offline");
    return Boolean(result && result.connected);
  } catch {
    return false;
  }
}

function openLoginWindow() {
  if (loginWindow && !loginWindow.isDestroyed()) {
    loginWindow.show();
    loginWindow.focus();
    return;
  }
  loginWindow = new BrowserWindow({
    width: 1100,
    height: 800,
    title: "Collega Midjourney",
    autoHideMenuBar: true,
    backgroundColor: "#161616",
    webPreferences: {
      partition: PARTITION,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });
  loginWindow.webContents.setWindowOpenHandler(() => ({
    action: "allow",
    overrideBrowserWindowOptions: {
      autoHideMenuBar: true,
      webPreferences: {
        partition: PARTITION,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
      },
    },
  }));
  loginWindow.on("closed", () => {
    loginWindow = null;
    if (workWindow && !workWindow.isDestroyed()) {
      void workWindow.loadURL(HOME).catch(() => undefined);
    }
  });
  void loginWindow.loadURL(HOME);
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
        const connected = await probeConnected();
        send(res, 200, { connected });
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
        const connected = await probeConnected();
        if (!connected) {
          send(res, 200, { error: "session" });
          return;
        }
        const win = await ensureWorkWindow();
        const result = await withTimeout(
          win.webContents.executeJavaScript(jobScript(prompt, mode, timeoutMs), true),
          timeoutMs + 15_000,
          "timeout",
        );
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
        const win = await ensureWorkWindow();
        const result = await withTimeout(win.webContents.executeJavaScript(filesScript(urls), true), 120_000, "timeout");
        send(res, 200, result && typeof result === "object" ? result : { error: "download" });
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
  await startBridge();
  ipcMain.handle("connect-midjourney", () => {
    openLoginWindow();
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
