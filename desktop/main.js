const { app, BrowserWindow, dialog, ipcMain, shell } = require("electron");
const { installMidjourney, midjourneyEnv } = require("./midjourney");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");

const repoRoot = path.resolve(__dirname, "..");

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = address && typeof address === "object" ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

function scrub(chunk) {
  const text = String(chunk);
  if (/sk-or-|OPENROUTER_API_KEY|PHOTOKEYWORDER_API_TOKEN|Bearer /i.test(text)) return;
  process.stdout.write(text);
}

function localEnv(port) {
  const userData = app.getPath("userData");
  const dataDir = path.join(userData, "data");
  fs.mkdirSync(dataDir, { recursive: true });
  const env = { ...process.env };
  delete env.OPENROUTER_API_KEY;
  delete env.PHOTOKEYWORDER_API_TOKEN;
  delete env.LOTTO_SERVER_URL;
  env.LOTTO_SECRETS_PATH = path.join(userData, "secrets.json");
  env.LOTTO_DATA_DIR = dataDir;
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

function startServer(port) {
  const env = localEnv(port);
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

async function createWindow() {
  const win = new BrowserWindow({
    width: 1100,
    height: 800,
    minWidth: 390,
    minHeight: 640,
    title: "Genesis",
    autoHideMenuBar: true,
    backgroundColor: "#161616",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });

  let port;
  try {
    port = await freePort();
  } catch {
    void win.loadURL(failureHtml("Non trovo una porta libera su questo computer."));
    return;
  }

  serverProcess = startServer(port);
  if (!serverProcess) {
    void win.loadURL(
      failureHtml("Manca il server locale dentro l'app. Ricostruisci Genesis su questo computer."),
    );
    return;
  }
  serverProcess.stdout?.on("data", scrub);
  serverProcess.stderr?.on("data", scrub);
  const origin = `http://127.0.0.1:${port}`;
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(origin)) return { action: "allow" };
    if (/^https?:/i.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (event, url) => {
    if (url.startsWith(origin)) return;
    event.preventDefault();
  });
  try {
    await waitForServer(port, serverProcess);
    void win.loadURL(`${origin}/`);
  } catch {
    void win.loadURL(failureHtml("Il lavoro su questo computer non è partito. Riavvia Genesis."));
  }
}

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
  app.whenReady().then(() => {
    void installMidjourney(ipcMain).then(() => createWindow());
    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) void createWindow();
    });
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });

  app.on("before-quit", () => {
    if (serverProcess && !serverProcess.killed) serverProcess.kill();
  });
}
