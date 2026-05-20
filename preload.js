const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('duduPet', {
  getState: () => ipcRenderer.invoke('state:get'),
  addAsset: () => ipcRenderer.invoke('assets:add'),
  deleteAsset: (assetId) => ipcRenderer.invoke('assets:delete', assetId),
  updateSettings: (patch) => ipcRenderer.invoke('settings:update', patch),
  openPanel: () => ipcRenderer.invoke('panel:open'),
  resetPosition: () => ipcRenderer.invoke('pet:reset-position'),
  startDrag: () => ipcRenderer.send('pet:drag-start'),
  stopDrag: () => ipcRenderer.send('pet:drag-end'),
  openContextMenu: () => ipcRenderer.send('pet:context-menu'),
  onStateUpdated: (callback) => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('state:updated', listener);
    return () => ipcRenderer.removeListener('state:updated', listener);
  }
});
