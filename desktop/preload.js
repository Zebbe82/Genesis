const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("genesis", {
  pickFolder() {
    return ipcRenderer.invoke("pick-folder");
  },
  openFolder(folder) {
    return ipcRenderer.invoke("open-folder", folder);
  },
  connectMidjourney() {
    return ipcRenderer.invoke("connect-midjourney");
  },
  showMidjourney() {
    return ipcRenderer.invoke("show-midjourney");
  },
});
