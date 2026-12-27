import { app, dialog, ipcMain } from 'electron';
import updater from 'electron-updater';

const { autoUpdater } = updater;

/**
 * Keeps the app up to date from the GitHub releases of this repo. A new version is downloaded in
 * the background and installed when the app is next quit, or at once if the user clicks "Restart to update".
 * `beforeInstall` finishes an open scan first.
 * States sent to the window: idle, checking, downloading, ready, current, error, off (not an installed build).
 */
export function setupUpdates(getWindow, beforeInstall) {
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

  const install = async () => { await beforeInstall(); autoUpdater.quitAndInstall(); };

  const check = async (byUser) => {
    if (!app.isPackaged || state.state === 'checking' || state.state === 'downloading' || state.state === 'ready') return state;
    manual = byUser;
    try { await autoUpdater.checkForUpdates(); } catch { /* reported through the error event */ }
    return state;
  };

  // "Check for Updates…" in the app menu: same check, with the answer shown in a dialog.
  const checkFromMenu = async () => {
    const w = getWindow();
    const say = (message, detail, buttons = ['OK']) => dialog.showMessageBox(w, { type: 'info', message, detail, buttons, defaultId: 0, cancelId: buttons.length - 1 });
    if (!app.isPackaged) return say('Updates are off in this development copy.', 'Install Neo Toolkit from its installer to get updates.');
    if (state.state !== 'ready' && state.state !== 'downloading') {
      await check(true);
      // the check answers through events; wait for it to leave "checking"
      for (let i = 0; i < 120 && state.state === 'checking'; i++) await new Promise((r) => setTimeout(r, 250));
    }
    if (state.state === 'ready') {
      const r = await say(`Version ${state.next} is ready to install.`, 'Neo Toolkit will close and reopen. Finish or cancel any running job first.', ['Restart to update', 'Later']);
      if (r.response === 0) await install();
    } else if (state.state === 'downloading') await say(`Version ${state.next} is downloading.`, 'When it is ready, "Restart to update" appears at the bottom left of the window. It also installs by itself the next time you quit.');
    else if (state.state === 'error') await say('Could not check for updates.', state.message);
    else await say('Neo Toolkit is up to date.', `You have version ${app.getVersion()}, the latest.`);
  };

  ipcMain.handle('update:state', () => state);
  ipcMain.handle('update:check', () => check(true));
  ipcMain.handle('update:install', () => { if (state.state === 'ready') return install(); });

  if (app.isPackaged) {
    setTimeout(() => check(false), 5000);
    setInterval(() => check(false), 4 * 60 * 60 * 1000);
  }
  return { checkFromMenu };
}

function friendly(e) {
  const m = String(e?.message || e);
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|ENETUNREACH|ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED|net::/i.test(m)) return 'Could not reach the update server. Check the internet connection and try again.';
  return 'The update could not be checked. Try again later.';
}
