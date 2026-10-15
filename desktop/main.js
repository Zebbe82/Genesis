const { app, BrowserWindow, shell } = require("electron");
const fs = require("node:fs");
const path = require("node:path");

function parseServerUrl(value) {
  if (!value) return "";
  try {
    const parsed = new URL(value.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
    if (parsed.username || parsed.password) return "";
    return parsed.href;
  } catch {
    return "";
  }
}

function readPackagedUrl() {
  try {
    const file = path.join(__dirname, "server-url.json");
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return parseServerUrl(typeof parsed.url === "string" ? parsed.url : "");
  } catch {
    return "";
  }
}

function serverUrl() {
  if (app.isPackaged) return readPackagedUrl();
  return parseServerUrl(process.env.LOTTO_SERVER_URL) || "http://127.0.0.1:4317/";
}

function missingHtml() {
  const html = `<!doctype html>
<html lang="it">
<head>
  <meta charset="utf-8" />
  <title>Lotto</title>
  <style>
    body { font-family: "Segoe UI", sans-serif; margin: 48px; color: #2b241c; background: #f6f1e8; }
    h1 { font-weight: 500; }
  </style>
</head>
<body>
  <h1>Manca l'indirizzo del server</h1>
  <p>Questa finestra apre il server di Lotto. La build non ha un indirizzo http o https.</p>
</body>
</html>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

function createWindow() {
  const target = serverUrl();
  const win = new BrowserWindow({
    width: 1100,
    height: 800,
    minWidth: 390,
    minHeight: 640,
    title: "Lotto",
    autoHideMenuBar: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });

  if (!target) {
    void win.loadURL(missingHtml());
    return;
  }

  const origin = new URL(target).origin;
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(origin)) return { action: "allow" };
    if (/^https?:/i.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (event, url) => {
    if (url.startsWith(origin)) return;
    event.preventDefault();
  });
  void win.loadURL(target);
}

app.whenReady().then(() => {
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
