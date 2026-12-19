/**
 * Desktop shell: the same app as the web link, in its own window.
 *
 * The built site (dist/) is served from inside the program under app://autonest/,
 * so it works with no internet connection and nothing is uploaded. Installed
 * copies look for a newer version when they start and offer to restart into it.
 */
const { app, BrowserWindow, dialog, net, protocol, shell, Menu } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const SCHEME = 'app';
const HOST = 'autonest';
const DIST = path.join(__dirname, '..', 'dist');
const RELEASES = 'https://github.com/SagarJParekh/TheAutoNestProject/releases/latest';

// a "standard", secure scheme: the page gets what an https page gets (workers,
// WebAssembly, save-as and folder windows, storage for settings and shortcuts)
protocol.registerSchemesAsPrivileged([
  { scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true, codeCache: true } },
]);

/** The file of dist/ a request is for; null when it points outside the folder. */
function fileFor(requestUrl) {
  const u = new URL(requestUrl);
  if (u.host !== HOST) return null;
  const rel = decodeURIComponent(u.pathname).replace(/^\/+/, '') || 'index.html';
  const file = path.normalize(path.join(DIST, rel));
  return file === DIST || file.startsWith(DIST + path.sep) ? file : null;
}

let win = null;

function createWindow() {
  win = new BrowserWindow({
    width: 1600,
    height: 1000,
    minWidth: 1100,
    minHeight: 700,
    show: false,
    backgroundColor: '#f3efe6',
    title: 'Athena AutoNest',
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.once('ready-to-show', () => win.show());
  win.on('closed', () => (win = null));
  // links to other sites open in the normal browser, never inside the app window
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(`${SCHEME}://${HOST}/`)) {
      e.preventDefault();
      if (/^https?:/i.test(url)) shell.openExternal(url);
    }
  });
  win.loadURL(`${SCHEME}://${HOST}/index.html`);
}

/** Ask to restart into a version that is ready. Returns true for "Restart now". */
async function askRestart(version) {
  if (!win) return false;
  const { response } = await dialog.showMessageBox(win, {
    type: 'info',
    buttons: ['Restart now', 'Later'],
    defaultId: 0,
    cancelId: 1,
    title: 'Update ready',
    message: `Version ${version} of Athena AutoNest is ready.`,
    detail: 'Restart to use it. Parts that are open now are not kept, so save or export your work first. With "Later" it is installed when you close the app.',
  });
  return response === 0;
}

/**
 * Look for a newer version when the app starts and every four hours (installed
 * copies only, and only with an internet connection), download it in the
 * background and offer to restart into it; otherwise it goes in when the app closes.
 */
function watchForUpdates() {
  if (!app.isPackaged) return;
  if (process.platform === 'darwin') return watchForUpdatesMac();
  let autoUpdater;
  try {
    ({ autoUpdater } = require('electron-updater'));
  } catch {
    return;
  }
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  // no connection, or no release published yet: carry on with the version installed
  autoUpdater.on('error', () => {});
  autoUpdater.on('update-downloaded', async (info) => {
    if (await askRestart(info.version)) autoUpdater.quitAndInstall();
  });
  const check = () => autoUpdater.checkForUpdates().catch(() => {});
  check();
  setInterval(check, 4 * 60 * 60 * 1000);
}

/** macOS: the same, with the app's own updater (the usual one needs a signed app). */
function watchForUpdatesMac() {
  const { prepareUpdate } = require('./macUpdate.cjs');
  let ready = null, busy = false, toldMove = false;
  const check = async () => {
    if (ready || busy) return;
    busy = true;
    try {
      const u = await prepareUpdate({ fetchFn: net.fetch, currentVersion: app.getVersion(), arch: process.arch, execPath: process.execPath, workDir: app.getPath('userData') });
      if (!u) return;
      if (!u.install) {
        // run from the disk image or the Downloads folder: nothing to replace
        if (toldMove || !win) return;
        toldMove = true;
        const { response } = await dialog.showMessageBox(win, {
          type: 'info',
          buttons: ['Open the download page', 'Later'],
          defaultId: 0,
          cancelId: 1,
          title: 'New version available',
          message: `Version ${u.version} of Athena AutoNest is available.`,
          detail: 'This copy cannot update itself from where it is. Drag Athena AutoNest into the Applications folder and open it from there: after that it updates by itself.',
        });
        if (response === 0) shell.openExternal(RELEASES);
        return;
      }
      ready = u;
      if (await askRestart(u.version)) {
        ready = null;
        u.install(true);
        app.quit();
      }
    } catch {
      // no connection or a failed download: try again at the next check
    } finally {
      busy = false;
    }
  };
  // "Later": the new version goes in when the app closes
  app.on('will-quit', () => {
    if (ready) ready.install(false);
    ready = null;
  });
  check();
  setInterval(check, 4 * 60 * 60 * 1000);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });
  app.whenReady().then(() => {
    protocol.handle(SCHEME, (request) => {
      const file = fileFor(request.url);
      if (!file) return new Response('Not found', { status: 404 });
      return net.fetch(pathToFileURL(file).toString()).catch(() => new Response('Not found', { status: 404 }));
    });
    if (process.platform !== 'darwin') Menu.setApplicationMenu(null);
    createWindow();
    watchForUpdates();
    app.on('activate', () => {
      if (!BrowserWindow.getAllWindows().length) createWindow();
    });
  });
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
