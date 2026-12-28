import { app, dialog, ipcMain, session, shell, systemPreferences } from 'electron';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { openScans } from '../core/scans.js';
import { startPedal } from '../core/pedal.js';
import { freshDir, safeName, startJpeg, startJpegFolder, startPdf } from '../core/scan-export.js';

const FINISH_MS = 10_000;

/**
 * The scanner's side of the main process: drafts on disk, exports, the camera permission, and
 * finishing an open draft before the app closes.
 * `finish()` resolves once the open draft is saved (at once when none is open).
 */
export function setupScan(getWindow) {
  const scans = openScans(path.join(app.getPath('userData'), 'scans'));
  const exports = new Map();
  let exportFolder = null;
  let open = false;
  let finishing = null;
  let quitting = false;
  app.on('before-quit', () => { quitting = true; });

  // Answers are values, not thrown errors: Electron would drop an error's `code` on the way to the window.
  const handle = (name, fn) => ipcMain.handle(`scan:${name}`, async (_e, ...args) => {
    try { return { ok: true, value: await fn(...args) }; } catch (e) { return { ok: false, error: e.message, code: e.code }; }
  });

  handle('list', () => scans.list());
  handle('get', (id) => scans.get(id));
  handle('put', (draft) => {
    // the end-to-end test pretends another program holds the file
    if (process.env.NEO_USER_DATA && globalThis.neoScanDraftLocked) throw Object.assign(new Error('EPERM: locked'), { code: 'EPERM' });
    return scans.put(draft);
  });
  handle('remove', (id) => scans.remove(id));
  handle('get-image', (draftId, kind, id) => scans.getImage(draftId, kind, id));
  handle('put-image', (draftId, kind, id, bytes) => {
    // the end-to-end test pretends the disk is full
    if (process.env.NEO_USER_DATA && globalThis.neoScanDiskFull) throw Object.assign(new Error('no space left'), { code: 'ENOSPC' });
    return scans.putImage(draftId, kind, id, bytes);
  });
  handle('remove-image', (draftId, kind, id) => scans.removeImage(draftId, kind, id));
  handle('open-folder', async (id) => { await shell.openPath(scans.folder(id)); });

  // ---------- export ----------

  handle('export-begin', async ({ format, base, pages }) => {
    const name = safeName(base);
    const start = exportFolder ?? app.getPath('documents');
    let job;
    if (format === 'jpeg' && pages > 1) {
      const r = await dialog.showOpenDialog(getWindow(), { title: 'Choose where to save the pictures', buttonLabel: 'Save here', defaultPath: start, properties: ['openDirectory', 'createDirectory'] });
      if (r.canceled || !r.filePaths[0]) return null;
      exportFolder = r.filePaths[0];
      job = startJpegFolder(freshDir(exportFolder, name), name);
    } else {
      const ext = format === 'pdf' ? 'pdf' : 'jpg';
      const r = await dialog.showSaveDialog(getWindow(), { defaultPath: path.join(start, `${name}.${ext}`), filters: [{ name: format === 'pdf' ? 'PDF' : 'JPEG picture', extensions: [ext] }] });
      if (r.canceled || !r.filePath) return null;
      exportFolder = path.dirname(r.filePath);
      job = format === 'pdf' ? startPdf(r.filePath, base) : startJpeg(r.filePath);
    }
    const id = randomUUID();
    exports.set(id, job);
    return { id };
  });
  const running = (id) => {
    const job = exports.get(id);
    if (!job) throw new Error('This export was stopped. Try again.');
    return job;
  };
  handle('export-page', (id, bytes, spec) => running(id).addPage(bytes, spec));
  handle('export-finish', async (id) => {
    const r = await running(id).finish();
    exports.delete(id);
    return r;
  });
  const cancelExport = async (id) => {
    const job = exports.get(id);
    exports.delete(id);
    await job?.cancel();
  };
  handle('export-cancel', cancelExport);

  // ---------- camera ----------

  handle('camera', async () => {
    if (app.commandLine.hasSwitch('use-fake-device-for-media-stream')) return 'granted';
    if (process.platform === 'linux') return 'granted';
    let status = systemPreferences.getMediaAccessStatus('camera');
    if (status === 'not-determined' && process.platform === 'darwin') status = (await systemPreferences.askForMediaAccess('camera')) ? 'granted' : 'denied';
    return status === 'denied' || status === 'restricted' ? 'denied' : 'granted';
  });
  handle('camera-settings', () => shell.openExternal(process.platform === 'darwin'
    ? 'x-apple.systempreferences:com.apple.preference.security?Privacy_Camera'
    : 'ms-settings:privacy-webcam'));

  // The window may use the camera (never the microphone) and go full screen; nothing else is granted.
  const allowed = (permission, types) => permission === 'fullscreen' || (permission === 'media' && !types.includes('audio'));
  session.defaultSession.setPermissionRequestHandler((_wc, permission, done, d) => done(allowed(permission, d.mediaTypes ?? [])));
  session.defaultSession.setPermissionCheckHandler((_wc, permission, _origin, d) => allowed(permission, [d.mediaType]));

  // ---------- foot pedal ----------

  // The pedal is listened to only while a draft is open.
  const pedalExe = path.join(app.isPackaged ? path.join(process.resourcesPath, 'pedal') : path.join(app.getAppPath(), 'native', 'out'),
    process.platform === 'win32' ? 'neo-pedal.exe' : 'neo-pedal');
  let stopPedal = null;

  function setOpen(isOpen) {
    open = isOpen;
    if (!open) { stopPedal?.(); stopPedal = null; return; }
    stopPedal ??= startPedal(pedalExe, (what) => {
      const win = getWindow();
      if (win && !win.isDestroyed()) win.webContents.send('scan:pedal', what);
    });
  }

  // ---------- finishing before the app closes ----------

  ipcMain.on('scan:open', (_e, isOpen) => setOpen(Boolean(isOpen)));

  function finish() {
    if (!open) return Promise.resolve();
    finishing ??= (async () => {
      const win = getWindow();
      if (win && !win.isDestroyed() && !win.webContents.isCrashed()) {
        await new Promise((resolve) => {
          const stop = () => { clearTimeout(timer); ipcMain.removeListener('scan:closed', stop); resolve(); };
          const timer = setTimeout(stop, FINISH_MS);
          ipcMain.on('scan:closed', stop);
          win.webContents.send('scan:closing');
        });
      }
      for (const id of [...exports.keys()]) await cancelExport(id).catch(() => {});
      setOpen(false);
    })().finally(() => { finishing = null; });
    return finishing;
  }

  function guard(win) {
    win.on('close', (e) => {
      if (!open) return;
      e.preventDefault();
      finish().then(() => {
        if (quitting) app.quit();
        else if (!win.isDestroyed()) win.close();
      });
    });
  }

  return { finish, guard };
}
