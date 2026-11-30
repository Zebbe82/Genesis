const { app, BrowserWindow, dialog, ipcMain, Menu, safeStorage, shell } = require("electron");
const { installMidjourney, logoutMidjourney, midjourneyEnv, shutdownMidjourney } = require("./midjourney");
const { createPhotoKeyworderAuth, startPhotoKeyworderBroker } = require("./photokeyworder-auth");
const { spawn, spawnSync } = require("node:child_process");
const { randomBytes, randomUUID } = require("node:crypto");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");

// Only the dev builder writes this edition to the packaged app's metadata.
const devEdition = app.isPackaged && require("./package.json").genesisEdition === "dev";
const repoRoot = path.resolve(__dirname, "..");
/** The page origin keeps the same port across launches, so the studio's localStorage survives a restart. */
const PREFERRED_PORT = devEdition ? 43174 : 43173;
const folderToken = randomUUID();
let studioOrigin = "";

function listenOn(port) {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(port, "127.0.0.1", () => {
      const address = probe.address();
      const bound = address && typeof address === "object" ? address.port : 0;
      probe.close(() => resolve(bound));
    });
  });
}

async function freePort() {
  try {
    return await listenOn(PREFERRED_PORT);
  } catch {
    return listenOn(0);
  }
}

function scrub(chunk) {
  const text = String(chunk);
  if (/sk-or-|OPENROUTER_API_KEY|PHOTOKEYWORDER_API_TOKEN|Bearer /i.test(text)) return;
  process.stdout.write(text);
}

function localEnv(port, sessionToken) {
  const userData = app.getPath("userData");
  const dataDir = path.join(userData, "data");
  fs.mkdirSync(dataDir, { recursive: true });
  const env = { ...process.env };
  if (devEdition) {
    env.GENESIS_ADMIN_LAB = "1";
    env.GENESIS_STUDIO_ORIGIN = `http://127.0.0.1:${port}`;
  } else {
    delete env.GENESIS_ADMIN_LAB;
    delete env.GENESIS_STUDIO_ORIGIN;
  }
  delete env.OPENROUTER_API_KEY;
  delete env.PHOTOKEYWORDER_API_TOKEN;
  delete env.LOTTO_SERVER_URL;
  env.LOTTO_SECRETS_PATH = path.join(userData, "secrets.json");
  env.LOTTO_DATA_DIR = dataDir;
  env.GENESIS_FOLDER_TOKEN = folderToken;
  env.GENESIS_DESKTOP_ORIGIN = `http://127.0.0.1:${port}`;
  env.GENESIS_DESKTOP_SESSION = sessionToken;
  env.GENESIS_PK_SOCKET = photoKeyworderBroker.socket;
  env.GENESIS_PK_BROKER_SECRET = photoKeyworderBroker.secret;
  env.HOSTNAME = "127.0.0.1";
  env.PORT = String(port);
  midjourneyEnv(env);
  if (app.isPackaged) {
    env.LOTTO_UPSCALER_DIR = path.join(process.resourcesPath, "upscaler");
  } else {
    const devUpscaler = path.join(__dirname, "upscaler");
    if (fs.existsSync(devUpscaler)) env.LOTTO_UPSCALER_DIR = devUpscaler;
  }
  return env;
}

function startServer(port, sessionToken) {
  const env = localEnv(port, sessionToken);
  if (app.isPackaged) {
    const serverDir = path.join(process.resourcesPath, "server", "app");
    const entry = path.join(serverDir, "server.js");
    if (!fs.existsSync(entry)) return null;
    const nodeName = process.platform === "win32" ? "node.exe" : "node";
    const bundled = path.join(process.resourcesPath, "node", nodeName);
    const nodeBin = fs.existsSync(bundled) ? bundled : "node";
    return spawn(nodeBin, [entry], {
      cwd: serverDir,
      env,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
  }
  return spawn(
    "node",
    ["node_modules/next/dist/bin/next", "dev", "-H", "127.0.0.1", "-p", String(port)],
    {
      cwd: repoRoot,
      env,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
}

function waitForServer(port, child) {
  const deadline = Date.now() + 90_000;
  return new Promise((resolve, reject) => {
    const tick = () => {
      if (child.exitCode != null) {
        reject(new Error("Il server locale si è chiuso."));
        return;
      }
      const request = require("node:http").get(`http://127.0.0.1:${port}/`, (response) => {
        response.resume();
        resolve();
      });
      request.on("error", () => {
        if (Date.now() > deadline) reject(new Error("Il server locale non risponde."));
        else setTimeout(tick, 400);
      });
    };
    tick();
  });
}

function failureHtml(message) {
  const html = `<!doctype html>
<html lang="it">
<head><meta charset="utf-8" /><title>Genesis</title>
<style>
  body { font-family: "Segoe UI", sans-serif; margin: 48px; color: #e8e8e8; background: #161616; }
  h1 { font-weight: 500; }
</style></head>
<body>
  <h1>Genesis non è partito</h1>
  <p>${message}</p>
</body></html>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

let serverProcess = null;
let mainWindow = null;
let quitting = false;
let photoKeyworderAuth;
let photoKeyworderBroker;
let studioSessionToken;

function studioFetch(route, options = {}) {
  const headers = new Headers(options.headers);
  headers.set("x-genesis-session", studioSessionToken);
  return fetch(studioOrigin + route, { ...options, headers, redirect: "error" });
}

function killServerTree() {
  const child = serverProcess;
  serverProcess = null;
  if (!child || child.exitCode != null || child.pid == null) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    return;
  }
  try {
    child.kill("SIGTERM");
  } catch {
    // Already gone.
  }
}

function shutdown() {
  if (quitting) return;
  quitting = true;
  photoKeyworderAuth?.cancel();
  photoKeyworderBroker?.close();
  shutdownMidjourney();
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.destroy();
  }
  killServerTree();
}

async function createWindow() {
  const win = new BrowserWindow({
    width: 1100,
    height: 800,
    minWidth: 390,
    minHeight: 640,
    title: devEdition ? "Genesis Dev" : "Genesis",
    autoHideMenuBar: true,
    backgroundColor: "#161616",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });
  if (devEdition) {
    // The shared renderer supplies the customer page title on navigation.
    win.on("page-title-updated", (event) => event.preventDefault());
  }
  mainWindow = win;
  win.on("closed", () => {
    photoKeyworderAuth?.cancel();
    if (mainWindow === win) mainWindow = null;
    if (process.platform !== "darwin") app.quit();
  });

  let port;
  try {
    if (!photoKeyworderBroker) {
      const userData = app.getPath("userData");
      fs.mkdirSync(userData, { recursive: true });
      photoKeyworderAuth = createPhotoKeyworderAuth({
        userData, safeStorage, openExternal: shell.openExternal,
        async removeLegacy() {
          const response = await studioFetch("/api/photokeyworder/session", {
            method: "DELETE",
            headers: { Authorization: `Bearer ${photoKeyworderBroker.secret}` },
            signal: AbortSignal.timeout(2000),
          });
          if (!response.ok) throw new Error("The previous PhotoKeyworder key could not be removed.");
        },
      });
      photoKeyworderAuth.migrate();
      photoKeyworderBroker = await startPhotoKeyworderBroker(photoKeyworderAuth.getSession, app.getPath("temp"));
    }
    port = await freePort();
  } catch {
    void win.loadURL(failureHtml("Non trovo una porta libera su questo computer."));
    return;
  }

  studioSessionToken = randomBytes(32).toString("hex");
  serverProcess = startServer(port, studioSessionToken);
  if (!serverProcess) {
    void win.loadURL(
      failureHtml("Manca il server locale dentro l'app. Ricostruisci Genesis su questo computer."),
    );
    return;
  }
  serverProcess.stdout?.on("data", scrub);
  serverProcess.stderr?.on("data", scrub);
  const origin = `http://127.0.0.1:${port}`;
  studioOrigin = origin;
  win.webContents.on("context-menu", (event, params) => {
    if (!params.isEditable || params.formControlType !== "input-password" || params.frame?.origin !== origin) return;
    event.preventDefault();
    Menu.buildFromTemplate([
      { label: "Paste", role: "paste", enabled: params.editFlags.canPaste },
    ]).popup({ window: win, sourceType: params.menuSourceType });
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (new URL(url).origin === origin) return { action: "allow" };
    if (/^https?:/i.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (event, url) => {
    if (new URL(url).origin === origin) return;
    event.preventDefault();
  });
  try {
    await waitForServer(port, serverProcess);
    await win.webContents.session.cookies.set({
      url: `${origin}/api`, name: `genesis-session-${port}`, value: studioSessionToken,
      path: "/api", httpOnly: true, sameSite: "strict",
    });
    void win.loadURL(`${origin}/`);
  } catch {
    void win.loadURL(failureHtml("Il lavoro su questo computer non è partito. Riavvia Genesis."));
  }
}

ipcMain.handle("photokeyworder-account", async (event, action) => {
  if (!mainWindow || !photoKeyworderAuth || event.sender !== mainWindow.webContents ||
      event.senderFrame !== event.sender.mainFrame || new URL(event.senderFrame.url).origin !== studioOrigin) {
    throw new Error("Open the PhotoKeyworder account in Genesis.");
  }
  if (action === "connect") {
    const result = await photoKeyworderAuth.login();
    if (result.connected) {
      const response = await studioFetch("/api/photokeyworder/session", {
        method: "POST",
        headers: { Authorization: `Bearer ${photoKeyworderBroker.secret}` },
        signal: AbortSignal.timeout(10_000),
      }).catch(() => null);
      if (!response?.ok) return { connected: true, error: "Your account is connected. Reopen Genesis to resume keywording." };
    }
    return result;
  }
  if (action === "disconnect") return photoKeyworderAuth.disconnect();
  if (action === "cancel") return photoKeyworderAuth.cancel();
  throw new Error("Invalid PhotoKeyworder account action.");
});

ipcMain.handle("logout-midjourney", async (event) => {
  if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== event.sender.mainFrame ||
      new URL(event.senderFrame.url).origin !== studioOrigin) throw new Error("Open Connections in Genesis.");
  const response = await studioFetch("/api/status", { signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error("Batch status unavailable.");
  if ((await response.json()).midjourneyInUse !== false) return "busy";
  return logoutMidjourney();
});

ipcMain.handle("folder-culling", async (event, input = {}) => {
  if (process.platform !== "win32" || !mainWindow || event.sender !== mainWindow.webContents ||
      event.senderFrame !== event.sender.mainFrame || new URL(event.senderFrame.url).origin !== studioOrigin) {
    throw new Error("Available in Genesis for Windows.");
  }
  const { action, id, mode, page, itemId } = input;
  if (!["scan","list","view","start","pause","resume","retry","keep","reject"].includes(action)) throw new Error("Invalid action.");
  const payload = { action, id, mode, page, itemId };
  if (action === "scan") {
    const choice = await dialog.showOpenDialog(mainWindow, { title: "Choose a folder to cull", properties: ["openDirectory"] });
    if (choice.canceled || !choice.filePaths.length) return null;
    payload.root = choice.filePaths[0];
  }
  const response = await studioFetch("/api/folder-culling", { method: "POST",
    headers: { "Content-Type": "application/json", "x-genesis-folder": folderToken }, body: JSON.stringify(payload) });
  return response.json();
});

ipcMain.handle("pick-folder", async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const result = await dialog.showOpenDialog(win ?? undefined, {
    title: "Cartella dei JPEG",
    properties: ["openDirectory", "createDirectory"],
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  return result.filePaths[0];
});

ipcMain.handle("open-folder", async (_event, folder) => {
  if (typeof folder !== "string" || !folder.trim()) return false;
  const error = await shell.openPath(folder);
  return error === "";
});

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  app.whenReady().then(() => {
    void installMidjourney(ipcMain).then(() => createWindow());
    app.on("activate", () => {
      if (!mainWindow || mainWindow.isDestroyed()) void createWindow();
    });
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });

  app.on("before-quit", shutdown);
  app.on("will-quit", shutdown);
  process.on("exit", killServerTree);
}
