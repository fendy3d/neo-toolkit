const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('neo', {
  pick: (kind, multi) => ipcRenderer.invoke('pick', { kind, multi }),
  exts: (kind) => ipcRenderer.invoke('exts', kind),
  stat: (file) => ipcRenderer.invoke('stat', file),
  reveal: (file) => ipcRenderer.invoke('reveal', file),
  pathOf: (file) => webUtils.getPathForFile(file),
  pdfInfo: (file, password) => ipcRenderer.invoke('pdf:info', file, password),
  pdfThumbs: (file, pages, width) => ipcRenderer.invoke('pdf:thumbs', file, pages, width),
  probe: (file) => ipcRenderer.invoke('media:probe', file),
  waveform: (file) => ipcRenderer.invoke('media:waveform', file),
  job: (tool, args) => ipcRenderer.invoke('job', tool, args),
  onProgress: (cb) => {
    const h = (_e, p) => cb(p);
    ipcRenderer.on('progress', h);
    return () => ipcRenderer.removeListener('progress', h);
  },
});
