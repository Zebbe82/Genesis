const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("genesis", {
  photoKeyworderAccount(action) {
    return ipcRenderer.invoke("photokeyworder-account", action);
  },
  folderCulling: process.platform === "win32" ? (input) => ipcRenderer.invoke("folder-culling", input) : undefined,
  pickFolder() {
    return ipcRenderer.invoke("pick-folder");
  },
  openFolder(folder) {
    return ipcRenderer.invoke("open-folder", folder);
  },
  connectMidjourney() {
    return ipcRenderer.invoke("connect-midjourney");
  },
  logoutMidjourney() {
    return ipcRenderer.invoke("logout-midjourney");
  },
  showMidjourney() {
    return ipcRenderer.invoke("show-midjourney");
  },
});
