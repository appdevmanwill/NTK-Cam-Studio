const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { pathToFileURL } = require('node:url');
const { resolveStudioAsset, isStudioUrl } = require('./local-origin.cjs');
const { createDisplayHandler } = require('./display-picker.cjs');
const {
  app,
  BrowserWindow,
  Menu,
  desktopCapturer,
  ipcMain,
  nativeTheme,
  net,
  protocol,
  session,
  shell,
} = require('electron');

const APP_ID = 'com.ntk.camstudio';
const STUDIO_URL = 'ntkcam://studio/';
const smoke = process.argv.includes('--ntk-smoke');
if (smoke) app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'ntk-cam-smoke-')));

protocol.registerSchemesAsPrivileged([
  { scheme: 'ntkcam', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);
const ALLOWED_PERMISSIONS = new Set([
  'media',
  'display-capture',
  'audioCapture',
  'videoCapture',
  'mediaKeySystem',
  'clipboard-read',
  'clipboard-sanitized-write',
]);

let mainWindow = null;

function resolveIconPath() {
  const candidates = [
    path.join(__dirname, '..', 'build-assets', 'icon.ico'),
    path.join(process.resourcesPath || '', 'build-assets', 'icon.ico'),
    path.join(__dirname, '..', 'public', 'favicon.ico'),
  ];
  return candidates.find((p) => p && fs.existsSync(p));
}

function getBackgroundColor(resolved) {
  const isDark =
    resolved === 'dark' || (resolved !== 'light' && nativeTheme.shouldUseDarkColors);
  return isDark ? '#0B0C0F' : '#F3F5F9';
}

function configureMediaPermissions() {
  const defaultSession = session.defaultSession;
  if (!defaultSession) return;

  defaultSession.setPermissionCheckHandler((webContents, permission, requestingOrigin) => {
    return !smoke && webContents === mainWindow?.webContents &&
      isStudioUrl(requestingOrigin) && ALLOWED_PERMISSIONS.has(permission);
  });

  defaultSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    callback(!smoke && webContents === mainWindow?.webContents &&
      isStudioUrl(details.requestingUrl) && details.isMainFrame !== false &&
      ALLOWED_PERMISSIONS.has(permission));
  });

  defaultSession.setDisplayMediaRequestHandler(
    smoke ? (_request, callback) => callback(null) :
      createDisplayHandler({ getWindow: () => mainWindow, desktopCapturer, Menu, platform: process.platform }),
    { useSystemPicker: true }
  );
}

function createMainWindow() {
  const iconPath = resolveIconPath();
  const win = new BrowserWindow({
    show: !smoke,
    width: 1400,
    height: 880,
    minWidth: 960,
    minHeight: 640,
    title: 'NTK Cam Studio',
    autoHideMenuBar: true,
    backgroundColor: getBackgroundColor(),
    ...(iconPath ? { icon: iconPath } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (event, url) => {
    if (!isStudioUrl(url)) event.preventDefault();
  });
  if (smoke) {
    const deadline = setTimeout(() => app.exit(2), 20000);
    win.webContents.once('did-finish-load', () => {
      clearTimeout(deadline);
      const ok = isStudioUrl(win.webContents.getURL()) && /Cam Studio/i.test(win.getTitle());
      console.log(ok ? 'NTK desktop shell loaded the bundled studio.' : 'NTK desktop studio page did not load.');
      app.exit(ok ? 0 : 1);
    });
    win.webContents.once('render-process-gone', () => app.exit(3));
  }
  void win.loadURL(STUDIO_URL).catch(() => {
    if (smoke) app.exit(1);
  });

  win.on('closed', () => {
    if (mainWindow === win) {
      mainWindow = null;
    }
  });

  return win;
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.setAppUserModelId(APP_ID);

  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  ipcMain.on('ntk:set-theme', (event, payload) => {
    if (event.sender !== mainWindow?.webContents || !isStudioUrl(event.senderFrame?.url)) return;
    const preference = payload?.preference;
    if (preference === 'system' || preference === 'light' || preference === 'dark') {
      nativeTheme.themeSource = preference;
    }
    const bg = getBackgroundColor(payload?.resolved);
    for (const win of BrowserWindow.getAllWindows()) {
      win.setBackgroundColor(bg);
    }
  });

  app.whenReady().then(() => {
    const dist = path.join(__dirname, '..', 'dist');
    protocol.handle('ntkcam', (request) => {
      const requested = resolveStudioAsset(dist, request.url);
      if (!requested || !['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 404 });
      try {
        const realDist = fs.realpathSync(dist);
        const candidate = fs.realpathSync(requested);
        const relative = path.relative(realDist, candidate);
        if (!relative || relative === '..' || relative.startsWith('..' + path.sep) ||
            path.isAbsolute(relative) || !fs.statSync(candidate).isFile()) {
          return new Response(null, { status: 404 });
        }
        return net.fetch(pathToFileURL(candidate).href, { method: request.method, headers: request.headers, bypassCustomProtocolHandlers: true });
      } catch {
        return new Response(null, { status: 404 });
      }
    });
    Menu.setApplicationMenu(null);
    configureMediaPermissions();
    mainWindow = createMainWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        mainWindow = createMainWindow();
      }
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
