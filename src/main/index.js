'use strict';

const path = require('node:path');
const fs = require('node:fs');
const {
  app,
  BrowserWindow,
  Menu,
  Notification,
  Tray,
  globalShortcut,
  nativeImage,
  nativeTheme,
  shell,
} = require('electron');

const { ConfigStore } = require('./store');
const { WindowService } = require('./window-service');
const { createAdapter } = require('./adapters');
const { nativePaths } = require('./native/paths');
const { registerIpc } = require('./ipc');
const { getPermissionState, screenRecordingStatus } = require('./permissions');
const { getLaunchAtLogin, setLaunchAtLogin } = require('./autostart');

const PROJECT_ROOT = path.join(__dirname, '..', '..');
const isMac = process.platform === 'darwin';
const ASSET_ROOT = app.isPackaged ? process.resourcesPath : path.join(PROJECT_ROOT, 'build');

const debugPort = process.env.TOPMOST_DEBUG_PORT;
if (debugPort) app.commandLine.appendSwitch('remote-debugging-port', String(debugPort));

app.setName('TopMost');
if (process.env.TOPMOST_USER_DATA_DIR) {
  app.setPath('userData', path.resolve(process.env.TOPMOST_USER_DATA_DIR));
}
if (process.platform === 'win32') app.setAppUserModelId('com.topmost.app');

let mainWindow = null;
let tray = null;
let store = null;
let service = null;
let adapter = null;
let overlayManager = null;
let isQuitting = false;
let trayHintShown = false;
let lastScreenStatus = null;
let bootstrapReady = false;
const PIN_FOREGROUND_ACCELERATOR = 'CommandOrControl+Alt+P';
const EXIT_OPERATION_ACCELERATOR = 'CommandOrControl+Alt+O';

const logger = {
  log: (...args) => console.log('[topmost]', ...args),
  warn: (...args) => console.warn('[topmost]', ...args),
  error: (...args) => console.error('[topmost]', ...args),
  debug: (...args) => {
    if (process.env.TOPMOST_DEBUG) console.debug('[topmost]', ...args);
  },
};

process.on('uncaughtException', (error) => logger.error('Uncaught exception:', error));
process.on('unhandledRejection', (reason) => logger.error('Unhandled rejection:', reason));

function broadcast(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function assetCandidates(name) {
  return [
    path.join(ASSET_ROOT, name),
    path.join(PROJECT_ROOT, 'build', name),
  ];
}

function appIconPath() {
  return assetCandidates('icon.png')[0];
}

function firstExistingAsset(name) {
  for (const candidate of assetCandidates(name)) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function trayIcon() {
  // Use a dedicated pushpin glyph instead of the full app logo: at menu-bar
  // size the logo's pale rounded square collapses into an ugly white block.
  // macOS gets a black template image (auto-adapts to light/dark menu bar);
  // Windows/Linux get the warm orange pin with a thin rim.
  const baseName = isMac ? 'trayTemplate.png' : 'tray.png';
  const hidpiName = isMac ? 'trayTemplate@2x.png' : 'tray@2x.png';
  const basePath = firstExistingAsset(baseName) || firstExistingAsset(hidpiName);
  if (!basePath) return nativeImage.createEmpty();
  const image = nativeImage.createFromPath(basePath);
  if (image.isEmpty()) return image;
  const hidpiPath = firstExistingAsset(hidpiName);
  if (hidpiPath) {
    try {
      image.addRepresentation({ scaleFactor: 2, buffer: fs.readFileSync(hidpiPath) });
    } catch {
      // high-DPI representation is optional
    }
  }
  if (isMac) image.setTemplateImage(true);
  return image;
}

function rebuildTrayMenu() {
  if (!tray) return;
  const snapshot = service?.snapshot?.() || { windows: [], stats: { pinned: 0, rules: 0 } };
  const pinned = snapshot.stats?.pinned || 0;
  const menu = Menu.buildFromTemplate([
    { label: '显示 TopMost', click: () => showMainWindow() },
    { type: 'separator' },
    { label: `已置顶 ${pinned} 个窗口`, enabled: false },
    { label: `启用规则 ${snapshot.stats?.rules || 0} 条`, enabled: false },
    { type: 'separator' },
    {
      label: `置顶当前窗口 (${isMac ? '⌘⌥P' : 'Ctrl+Alt+P'})`,
      click: () => {
        pinForegroundWindow().catch((error) => logger.warn('pin foreground failed:', error.message));
      },
    },
    {
      label: `退出操作模式 (${isMac ? '⌘⌥O' : 'Ctrl+Alt+O'})`,
      click: () => {
        exitOperationMode();
      },
    },
    {
      label: '全部取消置顶',
      enabled: pinned > 0,
      click: async () => {
        try {
          await service.unpinAll();
        } catch (error) {
          logger.warn('tray unpin all failed:', error.message);
        }
      },
    },
    { type: 'separator' },
    {
      label: '退出 TopMost',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);
  tray.setContextMenu(menu);
  tray.setToolTip(`TopMost · 已置顶 ${pinned} 个窗口`);
}

function createTray() {
  try {
    tray = new Tray(trayIcon());
    tray.setToolTip('TopMost');
    rebuildTrayMenu();
    tray.on('click', () => showMainWindow());
  } catch (error) {
    logger.warn('创建托盘失败:', error.message);
  }
}

function effectiveTheme() {
  const theme = store?.settings?.theme || 'system';
  if (theme === 'system') return nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
  return theme;
}

function applyTitleBarOverlay() {
  if (process.platform !== 'win32' || !mainWindow || mainWindow.isDestroyed()) return;
  const dark = effectiveTheme() === 'dark';
  try {
    mainWindow.setTitleBarOverlay({
      color: dark ? '#0A0B0C' : '#F3F3EF',
      symbolColor: dark ? '#ECEDEA' : '#15171A',
      height: 42,
    });
  } catch (error) {
    logger.warn('setTitleBarOverlay failed:', error.message);
  }
}

function sendWindowState() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  broadcast('topmost:window-state', {
    maximized: mainWindow.isMaximized(),
    fullScreen: mainWindow.isFullScreen(),
  });
}

function createMainWindow({ hidden = false } = {}) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (!hidden) showMainWindow();
    return mainWindow;
  }

  const options = {
    width: 1120,
    height: 760,
    minWidth: 900,
    minHeight: 620,
    show: false,
    backgroundColor: '#0A0B0C',
    title: 'TopMost',
    icon: appIconPath(),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'main.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
      devTools: true,
    },
  };

  if (isMac) {
    options.titleBarStyle = 'hiddenInset';
    options.trafficLightPosition = { x: 18, y: 19 };
    options.roundedCorners = true;
  } else if (process.platform === 'win32') {
    options.titleBarStyle = 'hidden';
    options.titleBarOverlay = { color: '#0b0d12', symbolColor: '#dbe4ff', height: 42 };
    options.roundedCorners = true;
  }

  mainWindow = new BrowserWindow(options);
  mainWindow.setMenuBarVisibility(false);

  mainWindow.once('ready-to-show', () => {
    if (!hidden) mainWindow.show();
    sendWindowState();
  });

  mainWindow.on('close', (event) => {
    if (isQuitting) return;
    if (store?.settings?.closeToTray) {
      event.preventDefault();
      mainWindow.hide();
      if (!trayHintShown && Notification.isSupported()) {
        trayHintShown = true;
        const notification = new Notification({
          title: 'TopMost 仍在后台运行',
          body: '窗口已最小化到托盘，点击托盘图标可重新打开。',
          silent: true,
        });
        notification.on('click', () => showMainWindow());
        notification.show();
      }
    } else {
      isQuitting = true;
      app.quit();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
  mainWindow.on('maximize', sendWindowState);
  mainWindow.on('unmaximize', sendWindowState);
  mainWindow.on('enter-full-screen', sendWindowState);
  mainWindow.on('leave-full-screen', sendWindowState);

  mainWindow.on('focus', () => {
    checkScreenPermissionChanged();
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event) => event.preventDefault());

  mainWindow.webContents.on('did-finish-load', () => {
    bootstrapReady = true;
    if (service) broadcast('topmost:snapshot', service.snapshot());
  });

  if (process.env.TOPMOST_DEVTOOLS === '1') {
    mainWindow.webContents.openDevTools({ mode: 'detach' });
  }

  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  applyTitleBarOverlay();
  return mainWindow;
}

async function checkScreenPermissionChanged() {
  if (!isMac) return;
  const status = screenRecordingStatus();
  if (status === lastScreenStatus) return;
  lastScreenStatus = status;
  try {
    const swift = adapter?.platform === 'darwin' ? adapter.swift : null;
    const inputBridge = adapter?.platform === 'darwin' ? adapter.inputBridge : null;
    const permissions = await getPermissionState({ swift, inputBridge });
    broadcast('topmost:permissions', permissions);
  } catch (error) {
    logger.warn('permissions refresh failed:', error.message);
  }
}

function buildApplicationMenu() {
  if (!isMac) {
    Menu.setApplicationMenu(null);
    return;
  }
  const template = [
    {
      label: 'TopMost',
      submenu: [
        { role: 'about', label: '关于 TopMost' },
        { type: 'separator' },
        {
          label: '设置',
          accelerator: 'Cmd+,',
          click: () => showMainWindow(),
        },
        { type: 'separator' },
        { role: 'hide', label: '隐藏 TopMost' },
        { role: 'hideOthers', label: '隐藏其他' },
        { role: 'unhide', label: '显示全部' },
        { type: 'separator' },
        { role: 'quit', label: '退出 TopMost' },
      ],
    },
    { role: 'editMenu', label: '编辑' },
    {
      label: '显示',
      submenu: [
        { label: '显示主窗口', accelerator: 'Cmd+Shift+T', click: () => showMainWindow() },
        ...(process.env.TOPMOST_DEVTOOLS === '1'
          ? [{ role: 'toggleDevTools' }, { role: 'reload' }]
          : []),
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
      ],
    },
    { role: 'windowMenu', label: '窗口' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function pinForegroundWindow() {
  try {
    const win = await service.pinForegroundWindow();
    const title = win.title ? `${win.app} — ${win.title}` : win.app;
    broadcast('topmost:toast', { type: 'success', message: `已置顶：${title}` });
    if ((!mainWindow || !mainWindow.isVisible() || !mainWindow.isFocused()) && Notification.isSupported()) {
      const notification = new Notification({ title: 'TopMost', body: `已置顶：${title}`, silent: true });
      notification.on('click', () => showMainWindow());
      notification.show();
    }
    return win;
  } catch (error) {
    broadcast('topmost:toast', { type: 'error', message: error.message || '置顶当前窗口失败' });
    throw error;
  }
}

function exitOperationMode() {
  const changed = overlayManager?.turnOffPassThroughAll?.() || 0;
  if (changed > 0) {
    broadcast('topmost:toast', { type: 'success', message: '已退出操作模式，悬浮窗恢复镜像交互。' });
  } else {
    broadcast('topmost:toast', { type: 'info', message: '当前没有处于操作模式的悬浮窗。' });
  }
  rebuildTrayMenu();
}

function registerGlobalShortcuts() {
  try {
    const registered = globalShortcut.register(PIN_FOREGROUND_ACCELERATOR, () => {
      pinForegroundWindow().catch((error) => logger.warn('shortcut pin failed:', error.message));
    });
    if (!registered) logger.warn(`全局快捷键注册失败（可能被其他应用占用）：${PIN_FOREGROUND_ACCELERATOR}`);
    else logger.log(`全局快捷键已注册：${PIN_FOREGROUND_ACCELERATOR}`);

    const exitRegistered = globalShortcut.register(EXIT_OPERATION_ACCELERATOR, () => exitOperationMode());
    if (!exitRegistered) logger.warn(`全局快捷键注册失败（可能被其他应用占用）：${EXIT_OPERATION_ACCELERATOR}`);
    else logger.log(`全局快捷键已注册：${EXIT_OPERATION_ACCELERATOR}`);
  } catch (error) {
    logger.warn('register global shortcut failed:', error.message);
  }
}

async function boot() {
  if (isMac && app.dock) {
    try {
      const dockIcon = nativeImage.createFromPath(appIconPath());
      if (!dockIcon.isEmpty()) app.dock.setIcon(dockIcon);
    } catch (error) {
      logger.warn('set dock icon failed:', error.message);
    }
    try {
      app.setAboutPanelOptions({
        applicationName: 'TopMost',
        applicationVersion: app.getVersion(),
        version: app.getVersion(),
        applicationIcon: appIconPath(),
        copyright: 'Copyright © 2026 TopMost',
      });
    } catch (error) {
      logger.warn('set about panel failed:', error.message);
    }
  }

  const configPath = path.join(app.getPath('userData'), 'config.json');
  store = new ConfigStore(configPath, { logger });
  await store.load();

  const paths = nativePaths({
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    projectRoot: PROJECT_ROOT,
  });

  adapter = await createAdapter({ platform: process.platform, nativePaths: paths, logger });
  overlayManager = adapter.overlayManager || null;

  // macOS may not have a screen-recording grant yet; keep the app usable for
  // enumerating windows and show onboarding instead of failing to start.
  lastScreenStatus = screenRecordingStatus();

  service = new WindowService({
    adapter,
    store,
    logger,
    notify: (kind, payload) => {
      if (!Notification.isSupported()) return;
      const notification = new Notification({ title: payload.title, body: payload.body, silent: true });
      notification.on('click', () => showMainWindow());
      notification.show();
    },
  });
  service.on('snapshot', (snapshot) => {
    broadcast('topmost:snapshot', snapshot);
    rebuildTrayMenu();
  });

  store.onChange((data) => {
    broadcast('topmost:rules', data.rules);
    broadcast('topmost:settings', data.settings);
    applyTitleBarOverlay();
  });

  nativeTheme.on('updated', () => {
    applyTitleBarOverlay();
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('topmost:theme', { theme: effectiveTheme() });
    }
  });

  const { broadcastPermissions } = registerIpc({
    app,
    store,
    service,
    adapter,
    getMainWindow: () => mainWindow,
    broadcast,
    logger,
    configPath,
  });

  buildApplicationMenu();
  const startHidden = process.argv.includes('--hidden');

  // Start the poller before opening the window so the first bootstrap already
  // contains a populated window list (and startup auto-pin has begun).
  await service.start();

  createMainWindow({ hidden: startHidden });
  createTray();

  // Keep the OS login item in sync with the persisted setting on packaged builds.
  if (app.isPackaged && store.settings.launchAtLogin) {
    try {
      const enabled = await getLaunchAtLogin(app);
      if (!enabled) await setLaunchAtLogin(app, true);
    } catch (error) {
      logger.warn('sync launch at login failed:', error.message);
    }
  }

  await broadcastPermissions();
  registerGlobalShortcuts();
  rebuildTrayMenu();

  app.on('activate', () => showMainWindow());
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => showMainWindow());

  app.whenReady().then(boot).catch((error) => {
    logger.error('启动失败:', error);
    createMainWindow();
    createTray();
  });

  app.on('window-all-closed', () => {
    // Keep running in the tray: window pinning continues in the background.
    if (isQuitting) app.quit();
  });

  app.on('before-quit', () => {
    isQuitting = true;
    try {
      globalShortcut.unregisterAll();
    } catch {
      // ignore
    }
    if (overlayManager) overlayManager.disposeAll();
    service?.stop().catch((error) => logger.warn('stop service failed:', error.message));
  });
}

module.exports = { broadcast };
