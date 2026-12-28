const { contextBridge, ipcRenderer, webUtils } = require('electron');

const scan = (name) => (...args) => ipcRenderer.invoke(`scan:${name}`, ...args);

contextBridge.exposeInMainWorld('neo', {
  platform: process.platform,
  // the scanner; every call answers { ok, value } or { ok, error, code } (types in src/scan/neo.d.ts)
  scan: {
    list: scan('list'),
    get: scan('get'),
    put: scan('put'),
    remove: scan('remove'),
    getImage: scan('get-image'),
    putImage: scan('put-image'),
    removeImage: scan('remove-image'),
    openFolder: scan('open-folder'),
    exportBegin: scan('export-begin'),
    exportPage: scan('export-page'),
    exportFinish: scan('export-finish'),
    exportCancel: scan('export-cancel'),
    camera: scan('camera'),
    cameraSettings: scan('camera-settings'),
    setOpen: (open) => ipcRenderer.send('scan:open', open),
    onPedal: (cb) => {
      const h = (_e, what) => cb(what);
      ipcRenderer.on('scan:pedal', h);
      return () => ipcRenderer.removeListener('scan:pedal', h);
    },
    onClosing: (cb) => {
      const h = async () => { try { await cb(); } finally { ipcRenderer.send('scan:closed'); } };
      ipcRenderer.on('scan:closing', h);
      return () => ipcRenderer.removeListener('scan:closing', h);
    },
  },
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
  updateState: () => ipcRenderer.invoke('update:state'),
  checkUpdate: () => ipcRenderer.invoke('update:check'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  onUpdate: (cb) => {
    const h = (_e, s) => cb(s);
    ipcRenderer.on('update', h);
    return () => ipcRenderer.removeListener('update', h);
  },
  onProgress: (cb) => {
    const h = (_e, p) => cb(p);
    ipcRenderer.on('progress', h);
    return () => ipcRenderer.removeListener('progress', h);
  },
});
