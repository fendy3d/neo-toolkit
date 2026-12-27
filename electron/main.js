import { app, BrowserWindow, dialog, ipcMain, Menu, shell } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import * as pdf from '../core/pdf.js';
import * as image from '../core/image.js';
import * as media from '../core/media.js';
import { each } from '../core/util.js';
import { setupUpdates } from './update.js';
import { setupScan } from './scan.js';

const root = path.join(import.meta.dirname, '..');
let win;

// Tests keep their drafts and settings away from the real ones.
if (process.env.NEO_USER_DATA) app.setPath('userData', process.env.NEO_USER_DATA);
// Two copies would write the same drafts: opening the app again brings the first one forward.
const first = app.requestSingleInstanceLock();
if (!first) app.quit();
app.on('second-instance', () => {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.focus();
});

function createWindow() {
  win = new BrowserWindow({
    width: 1240, height: 820, minWidth: 900, minHeight: 600,
    title: 'Neo Toolkit',
    backgroundColor: '#F6F6F4',
    webPreferences: { preload: path.join(import.meta.dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false },
  });
  win.setAutoHideMenuBar(true); // Windows: the menu stays hidden until Alt is pressed
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(root, 'dist', 'index.html'));
  // links never open inside the app
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
}

const FILTERS = {
  pdf: [{ name: 'PDF', extensions: ['pdf'] }],
  image: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'webp'] }],
  jpg: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png'] }],
  video: [{ name: 'Video', extensions: ['mp4', 'mkv', 'mov', 'm4v', 'webm', 'avi'] }],
  convert: [{ name: 'Video or audio', extensions: ['mp4', 'mkv', 'mov', 'm4v', 'webm', 'avi', 'm4a'] }],
  audio: [{ name: 'Audio', extensions: ['m4a', 'mp3', 'wav', 'aac', 'flac', 'ogg'] }],
};

ipcMain.handle('pick', async (_e, { kind, multi }) => {
  const r = await dialog.showOpenDialog(win, { properties: multi ? ['openFile', 'multiSelections'] : ['openFile'], filters: FILTERS[kind] });
  return r.canceled ? [] : r.filePaths;
});
ipcMain.handle('exts', (_e, kind) => FILTERS[kind][0].extensions);
ipcMain.handle('stat', (_e, file) => ({ path: file, name: path.basename(file), size: fs.statSync(file).size, ext: path.extname(file).slice(1).toLowerCase() }));
ipcMain.handle('reveal', (_e, file) => shell.showItemInFolder(file));
ipcMain.handle('pdf:info', (_e, file, password) => pdf.info(file, password));
ipcMain.handle('pdf:thumbs', (_e, file, pages, width) => pdf.thumbs(file, pages, width));
ipcMain.handle('media:probe', async (_e, file) => ({ ...(await media.probe(file)), url: pathToFileURL(file).href }));
ipcMain.handle('media:waveform', (_e, file) => media.waveform(file));

const JOBS = {
  'pdf-compress': (a, send) => each(a.files, (file) => pdf.compress({ file, level: a.level, targetKB: a.target }), send),
  'pdf-combine': (a) => pdf.combine({ files: a.files }),
  'pdf-split': (a) => pdf.split({ file: a.file, ends: a.ends }),
  'pdf-unlock': (a, send) => each(a.files, (file) => pdf.unlock({ file, password: a.password }), send),
  'pdf-jpg': (a, send) => (a.dir === 'jpg2pdf' ? pdf.fromImages({ files: a.files }) : each(a.files, (file) => pdf.toJpg({ file }), send)),
  'pdf-pages': (a) => pdf.rearrange({ file: a.file, pages: a.pages }),
  'img-compress': (a, send) => each(a.files, (file) => image.compress({ file, level: a.level, targetKB: a.target }), send),
  'vid-compress': (a, send) => each(a.files, (file, p) => media.compressVideo({ file, level: a.level, targetMB: a.target }, p), send),
  'vid-convert': (a, send) => each(a.files, (file, p) => media.convert({ file, to: a.to }, p), send, { keepGoing: true }),
  trim: (a, send) => media.trim({ file: a.file, parts: a.parts }, send),
};

ipcMain.handle('job', async (e, tool, args) => {
  const send = (p) => { if (!e.sender.isDestroyed()) e.sender.send('progress', p); };
  try {
    const r = await JOBS[tool](args, send);
    return { ok: true, outputs: r.outputs, warnings: r.warnings ?? (r.warning ? [r.warning] : []), rows: r.rows ?? [], folder: r.folder };
  } catch (err) {
    return { ok: false, error: err.message, code: err.code };
  }
});

function buildMenu(checkForUpdates, finishScan) {
  const mac = process.platform === 'darwin';
  const update = { label: 'Check for Updates…', click: checkForUpdates };
  const about = { label: `About ${app.name}`, click: () => dialog.showMessageBox(win, { type: 'info', message: app.name, detail: `Version ${app.getVersion()}\nScanning, PDF, video, image and audio tools for Neo Academy staff.`, buttons: ['OK'] }) };
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(mac ? [{ label: app.name, submenu: [about, update, { type: 'separator' }, { role: 'services' }, { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' }] }] : [{ label: 'File', submenu: [{ role: 'quit' }] }]),
    { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
    { label: 'View', submenu: [{ label: 'Reload', accelerator: 'CmdOrCtrl+R', click: async () => { await finishScan(); win?.reload(); } }, { role: 'togglefullscreen' }] },
    { role: 'windowMenu' },
    // on Windows there is no app menu, so About and updates live under Help
    ...(mac ? [] : [{ label: 'Help', submenu: [update, about] }]),
  ]));
}

if (first) app.whenReady().then(() => {
  const scan = setupScan(() => win);
  createWindow();
  scan.guard(win);
  const { checkFromMenu } = setupUpdates(() => win, scan.finish);
  buildMenu(checkFromMenu, scan.finish);
});
app.on('window-all-closed', () => app.quit());
