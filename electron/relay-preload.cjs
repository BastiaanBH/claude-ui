// Het postvak-artifact roept de app aan via window.webkit.messageHandlers.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('webkit', {
  messageHandlers: {
    claudehiveRelay: {
      postMessage: (message) => ipcRenderer.invoke('postvak-relay', String(message)),
    },
  },
});
