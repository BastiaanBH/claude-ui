const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('claudeUi', {
  platform: process.platform,
  readClipboardFiles: async () => {
    const files = await ipcRenderer.invoke('read-paths', await ipcRenderer.invoke('clipboard-paths'));
    return files.length ? files : ipcRenderer.invoke('clipboard-image');
  },
  pickFolder: (title) => ipcRenderer.invoke('pick-folder', title),
  openPath: (filePath) => ipcRenderer.invoke('open-path', filePath),
  showInFolder: (filePath) => ipcRenderer.send('show-in-folder', filePath),
  notify: (title, body, tabId) => ipcRenderer.send('notify', { title, body, tabId }),
  onFocusTab: (callback) => ipcRenderer.on('focus-tab', (_event, tabId) => callback(tabId)),
  updates: {
    version: () => ipcRenderer.invoke('app-version'),
    state: () => ipcRenderer.invoke('update-state'),
    check: () => ipcRenderer.invoke('update-check'),
    install: () => ipcRenderer.invoke('update-install'),
    restart: () => ipcRenderer.invoke('update-restart'),
    onState: (callback) => ipcRenderer.on('update-state', (_event, state) => callback(state)),
  },
  inbox: {
    state: () => ipcRenderer.invoke('inbox-state'),
    setEnabled: (on, link) => ipcRenderer.invoke('inbox-set-enabled', on, link),
    login: () => ipcRenderer.invoke('inbox-login'),
    retry: () => ipcRenderer.invoke('inbox-retry'),
    mark: (ids, read) => ipcRenderer.invoke('inbox-mark', ids, read),
    remove: (ids) => ipcRenderer.invoke('inbox-delete', ids),
    safetyCode: (peerId) => ipcRenderer.invoke('inbox-safety-code', peerId),
    trust: (peerId, verified) => ipcRenderer.invoke('inbox-trust', peerId, verified),
    send: (to, message) => ipcRenderer.invoke('inbox-send', to, message),
    onChange: (callback) => ipcRenderer.on('inbox-changed', (_event, state) => callback(state)),
    onOpen: (callback) => ipcRenderer.on('inbox-open', (_event, itemId) => callback(itemId)),
  },
  readDroppedFiles: (files) => ipcRenderer.invoke('read-paths', files.map((file) => webUtils.getPathForFile(file))),
});
