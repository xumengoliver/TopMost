'use strict';

const path = require('node:path');
const { ipcMain, shell } = require('electron');
const { getPermissionState, requestScreenRecordingAccess, openScreenRecordingSettings, openAccessibilitySettings } = require('./permissions');
const { getLaunchAtLogin, setLaunchAtLogin } = require('./autostart');

function ok(data = null) {
  return { ok: true, data };
}

function fail(error) {
  const message = String(error?.message || error || '未知错误');
  return { ok: false, error: { message, code: error?.code || 'error' } };
}

function wrap(logger, fn) {
  return async (event, ...args) => {
    try {
      return ok(await fn(event, ...args));
    } catch (error) {
      logger.warn?.('[ipc] handler error:', error?.message || error);
      return fail(error);
    }
  };
}

function listen(logger, channel, fn) {
  ipcMain.on(channel, (event, ...args) => {
    try {
      fn(event, ...args);
    } catch (error) {
      logger.warn?.(`[ipc] ${channel} error:`, error?.message || error);
    }
  });
}

function registerIpc({
  app,
  store,
  service,
  adapter,
  getMainWindow,
  broadcast,
  logger = console,
  configPath,
}) {
  const overlayManager = adapter?.overlayManager || null;

  const permissionsSnapshot = async () => {
    const swift = adapter?.platform === 'darwin' ? adapter.swift : null;
    const inputBridge = adapter?.platform === 'darwin' ? adapter.inputBridge : null;
    const permissions = await getPermissionState({ swift, inputBridge });
    return {
      ...permissions,
      overlay: Boolean(adapter?.capabilities?.overlay),
      nativePin: Boolean(adapter?.capabilities?.nativePin),
      interaction: Boolean(adapter?.capabilities?.overlay && inputBridge?.available),
    };
  };

  overlayManager?.on('interaction-permission-required', () => {
    broadcast('topmost:toast', {
      type: 'error',
      message: '操作悬浮窗需要 macOS 辅助功能权限，请在权限设置中授权后重试。',
      title: '需要辅助功能权限',
    });
    broadcastPermissions().catch(() => {});
  });

  overlayManager?.on('target-move-failed', (info) => {
    broadcast('topmost:toast', {
      type: 'info',
      message: info?.message || '无法同步移动原窗口，已切换为自由镜像模式。',
      title: '置顶窗口移动',
    });
  });

  const broadcastPermissions = async () => {
    try {
      broadcast('topmost:permissions', await permissionsSnapshot());
    } catch (error) {
      logger.warn?.('[ipc] broadcast permissions failed:', error.message);
    }
  };

  ipcMain.handle('app:get-bootstrap', wrap(logger, async () => {
    const launchAtLogin = await getLaunchAtLogin(app);
    return {
      app: {
        name: 'TopMost',
        version: app.getVersion(),
        electron: process.versions.electron,
        chrome: process.versions.chrome,
        node: process.versions.node,
        platform: process.platform,
        arch: process.arch,
        isPackaged: app.isPackaged,
        configPath,
        resourcesPath: process.resourcesPath,
      },
      capabilities: adapter?.capabilities || { nativePin: false, overlay: false, notes: [] },
      settings: store.settings,
      rules: store.rules,
      snapshot: service.snapshot(),
      permissions: await permissionsSnapshot(),
      launchAtLogin: {
        enabled: launchAtLogin,
        supported: app.isPackaged && process.platform !== 'linux' ? true : app.isPackaged,
      },
    };
  }));

  ipcMain.handle('app:quit', wrap(logger, async () => {
    setTimeout(() => app.quit(), 0);
    return true;
  }));

  ipcMain.handle('app:open-config-dir', wrap(logger, async () => {
    await shell.openPath(path.dirname(configPath));
    return true;
  }));

  ipcMain.handle('app:open-external', wrap(logger, async (_event, url) => {
    const parsed = new URL(String(url));
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw Object.assign(new Error('不支持的外部链接'), { code: 'invalid_url' });
    }
    await shell.openExternal(parsed.toString());
    return true;
  }));

  ipcMain.handle('app:reset-data', wrap(logger, async () => {
    await store.reset();
    service.clearSuppressed();
    await service.refresh('reset');
    broadcast('topmost:rules', store.rules);
    broadcast('topmost:settings', store.settings);
    return { rules: store.rules, settings: store.settings };
  }));

  ipcMain.handle('app:get-launch-at-login', wrap(logger, async () => {
    const enabled = await getLaunchAtLogin(app);
    return { enabled, supported: app.isPackaged };
  }));

  ipcMain.handle('app:set-launch-at-login', wrap(logger, async (_event, enabled) => {
    const result = await setLaunchAtLogin(app, Boolean(enabled));
    if (!result.supported) throw Object.assign(new Error(result.error), { code: 'unsupported' });
    await store.updateSettings({ launchAtLogin: Boolean(enabled) });
    return { enabled: Boolean(enabled) };
  }));

  ipcMain.handle('windows:refresh', wrap(logger, async () => service.refresh('manual')));

  ipcMain.handle('windows:pin', wrap(logger, async (_event, id) => service.pinWindow(String(id))));

  ipcMain.handle('windows:unpin', wrap(logger, async (_event, id) => service.unpinWindow(String(id))));

  ipcMain.handle('windows:pin-all', wrap(logger, async () => service.pinAll()));

  ipcMain.handle('windows:unpin-all', wrap(logger, async () => service.unpinAll()));

  ipcMain.handle('windows:pin-foreground', wrap(logger, async () => {
    const win = await service.pinForegroundWindow();
    return { window: { app: win.app, title: win.title, id: win.id }, snapshot: service.snapshot() };
  }));

  ipcMain.handle('rules:list', wrap(logger, async () => store.rules));

  ipcMain.handle('rules:add', wrap(logger, async (_event, input) => {
    const rule = await store.addRule(input);
    return rule;
  }));

  ipcMain.handle('rules:update', wrap(logger, async (_event, id, patch) => store.updateRule(String(id), patch)));

  ipcMain.handle('rules:remove', wrap(logger, async (_event, id) => store.removeRule(String(id))));

  ipcMain.handle('rules:set-enabled', wrap(logger, async (_event, id, enabled) => store.setRuleEnabled(String(id), Boolean(enabled))));

  ipcMain.handle('rules:reorder', wrap(logger, async (_event, ids) => store.reorderRules(ids)));

  ipcMain.handle('settings:get', wrap(logger, async () => store.settings));

  ipcMain.handle('settings:update', wrap(logger, async (_event, patch) => {
    if (patch && typeof patch === 'object' && 'launchAtLogin' in patch) {
      const result = await setLaunchAtLogin(app, Boolean(patch.launchAtLogin));
      if (!result.supported) throw Object.assign(new Error(result.error), { code: 'unsupported' });
    }
    const settings = await store.updateSettings(patch);
    return settings;
  }));

  ipcMain.handle('permissions:get', wrap(logger, async () => permissionsSnapshot()));

  ipcMain.handle('permissions:request-screen', wrap(logger, async () => {
    const result = await requestScreenRecordingAccess();
    const snapshot = await permissionsSnapshot();
    broadcast('topmost:permissions', snapshot);
    if (snapshot.screenRecording !== 'granted' && result.prompted) {
      throw Object.assign(
        new Error('请在系统设置中允许 TopMost 录制屏幕，然后重启应用以生效。'),
        { code: 'screen_permission_required' },
      );
    }
    return snapshot;
  }));

  ipcMain.handle('permissions:open-screen-settings', wrap(logger, async () => {
    await openScreenRecordingSettings();
    return true;
  }));

  ipcMain.handle('permissions:open-accessibility-settings', wrap(logger, async () => {
    await openAccessibilitySettings();
    return true;
  }));

  ipcMain.handle('permissions:request-accessibility', wrap(logger, async () => {
    const bridge = adapter?.platform === 'darwin' ? adapter.inputBridge : null;
    if (!bridge?.available) {
      throw Object.assign(new Error('当前平台不需要此权限'), { code: 'unsupported' });
    }
    await bridge.requestAccessibility();
    const snapshot = await permissionsSnapshot();
    broadcast('topmost:permissions', snapshot);
    return snapshot;
  }));

  ipcMain.handle('window:minimize', wrap(logger, async () => {
    getMainWindow()?.minimize();
    return true;
  }));

  ipcMain.handle('window:toggle-maximize', wrap(logger, async () => {
    const win = getMainWindow();
    if (!win) return { maximized: false };
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
    return { maximized: win.isMaximized() };
  }));

  ipcMain.handle('window:close', wrap(logger, async () => {
    getMainWindow()?.close();
    return true;
  }));

  ipcMain.handle('window:state', wrap(logger, async () => {
    const win = getMainWindow();
    return { maximized: Boolean(win?.isMaximized()) };
  }));

  // ---------- overlay renderer (macOS only) ----------

  ipcMain.handle('overlay:init', wrap(logger, async (event) => {
    if (!overlayManager) throw Object.assign(new Error('当前平台不支持悬浮窗'), { code: 'unsupported' });
    return overlayManager.initPayloadFor(event.sender.id);
  }));

  listen(logger, 'overlay:pointer', (event, payload) => {
    overlayManager?.forwardPointer(event.sender.id, payload);
  });

  listen(logger, 'overlay:set-interactive', (event, enabled) => {
    overlayManager?.setInteractive(event.sender.id, Boolean(enabled));
  });

  ipcMain.handle('overlay:set-pass-through', wrap(logger, async (event, enabled) => {
    if (!overlayManager) throw Object.assign(new Error('当前平台不支持悬浮窗'), { code: 'unsupported' });
    return overlayManager.setPassThrough(event.sender.id, Boolean(enabled));
  }));

  overlayManager?.on('pass-through', ({ enabled, target }) => {
    broadcast('topmost:toast', {
      type: enabled ? 'info' : 'success',
      title: enabled ? '操作模式已开启' : '已退出操作模式',
      message: enabled
        ? `现在可以直接用鼠标和键盘操作「${target?.app || '原窗口'}」；按快捷键退出操作模式。`
        : '悬浮窗恢复为普通镜像模式。',
    });
  });

  listen(logger, 'overlay:open-accessibility-settings', () => {
    openAccessibilitySettings();
  });

  ipcMain.handle('overlay:request-accessibility', wrap(logger, async (event) => {
    if (!overlayManager) throw Object.assign(new Error('当前平台不支持悬浮窗'), { code: 'unsupported' });
    const state = await overlayManager.requestAccessibility(event.sender.id);
    broadcast('topmost:permissions', await permissionsSnapshot());
    return state;
  }));

  listen(logger, 'overlay:ready', (event) => {
    overlayManager?.markReady(event.sender.id);
  });

  listen(logger, 'overlay:set-following', (event, following) => {
    overlayManager?.setFollowing(event.sender.id, Boolean(following));
  });

  ipcMain.handle('overlay:set-opacity', wrap(logger, async (event, opacity) => {
    if (!overlayManager) throw Object.assign(new Error('当前平台不支持悬浮窗'), { code: 'unsupported' });
    return { opacity: overlayManager.setOpacity(event.sender.id, opacity) };
  }));

  listen(logger, 'overlay:close', (event) => {
    overlayManager?.closeByWebContents(event.sender.id);
  });

  listen(logger, 'overlay:open-screen-settings', () => {
    openScreenRecordingSettings();
  });

  listen(logger, 'overlay:error', (event, payload) => {
    logger.warn?.('[overlay] capture error:', payload?.message);
    broadcast('topmost:toast', {
      type: 'error',
      message: payload?.message || '悬浮窗渲染失败',
      title: '悬浮窗',
    });
  });

  return { permissionsSnapshot, broadcastPermissions };
}

module.exports = { registerIpc };
