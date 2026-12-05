import { app, ipcMain } from 'electron';
import updater from 'electron-updater';

const { autoUpdater } = updater;

/**
 * Keeps the app up to date from the GitHub releases of this repo. A new version is downloaded in
 * the background and installed when the app is next quit, or at once if the user clicks "Restart to update".
 * States sent to the window: idle, checking, downloading, ready, current, error, off (not an installed build).
 */
export function setupUpdates(getWindow) {
  let state = { state: app.isPackaged ? 'idle' : 'off', version: app.getVersion() };
  let manual = false;
  const set = (s) => {
    state = { version: app.getVersion(), ...s };
    const w = getWindow();
    if (w && !w.isDestroyed()) w.webContents.send('update', state);
  };

  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('checking-for-update', () => set({ state: 'checking' }));
  autoUpdater.on('update-available', (i) => set({ state: 'downloading', next: i.version, percent: 0 }));
  autoUpdater.on('download-progress', (p) => set({ state: 'downloading', next: state.next, percent: Math.round(p.percent) }));
  autoUpdater.on('update-downloaded', (i) => set({ state: 'ready', next: i.version }));
  autoUpdater.on('update-not-available', () => set({ state: manual ? 'current' : 'idle' }));
  // a failed background check stays quiet; only a check the user asked for reports the problem
  autoUpdater.on('error', (e) => set(manual ? { state: 'error', message: friendly(e) } : { state: 'idle' }));

  const check = async (byUser) => {
    if (!app.isPackaged || state.state === 'checking' || state.state === 'downloading' || state.state === 'ready') return state;
    manual = byUser;
    try { await autoUpdater.checkForUpdates(); } catch { /* reported through the error event */ }
    return state;
  };

  ipcMain.handle('update:state', () => state);
  ipcMain.handle('update:check', () => check(true));
  ipcMain.handle('update:install', () => { if (state.state === 'ready') autoUpdater.quitAndInstall(); });

  if (app.isPackaged) {
    setTimeout(() => check(false), 5000);
    setInterval(() => check(false), 4 * 60 * 60 * 1000);
  }
}

function friendly(e) {
  const m = String(e?.message || e);
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|ENETUNREACH|ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED|net::/i.test(m)) return 'Could not reach the update server. Check the internet connection and try again.';
  return 'The update could not be checked. Try again later.';
}
