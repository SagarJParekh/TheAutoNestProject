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

/** Look for a newer version (installed copies only) and offer to restart into it. */
function watchForUpdates() {
  if (!app.isPackaged) return;
  let autoUpdater;
  try {
    ({ autoUpdater } = require('electron-updater'));
  } catch {
    return;
  }
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  // no connection, or no release published yet: carry on with the version installed.
  // A newer version that cannot install itself (macOS only installs updates of a
  // signed app): say so once and offer the download page instead.
  let found = null, told = false;
  autoUpdater.on('update-available', (info) => (found = info.version));
  autoUpdater.on('error', async () => {
    if (!found || told || !win) return;
    told = true;
    const { response } = await dialog.showMessageBox(win, {
      type: 'info',
      buttons: ['Open the download page', 'Later'],
      defaultId: 0,
      cancelId: 1,
      title: 'New version available',
      message: `Version ${found} of Athena AutoNest is available.`,
      detail: 'This copy cannot install it by itself. Download the new installer and install it over this one.',
    });
    if (response === 0) shell.openExternal(RELEASES);
  });
  autoUpdater.on('update-downloaded', async (info) => {
    if (!win) return;
    const { response } = await dialog.showMessageBox(win, {
      type: 'info',
      buttons: ['Restart now', 'Later'],
      defaultId: 0,
      cancelId: 1,
      title: 'Update ready',
      message: `Version ${info.version} of Athena AutoNest is ready.`,
      detail: 'Restart to use it. Parts that are open now are not kept, so save or export your work first. With "Later" it is installed the next time you close the app.',
    });
    if (response === 0) autoUpdater.quitAndInstall();
  });
  const check = () => autoUpdater.checkForUpdates().catch(() => {});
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
