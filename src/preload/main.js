'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function call(channel, ...args) {
  return ipcRenderer.invoke(channel, ...args).then(
    (result) => result ?? { ok: true, data: null },
    (error) => ({
      ok: false,
      error: { message: String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '') },
    }),
  );
}

function subscribe(channel) {
  return (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  };
}

contextBridge.exposeInMainWorld('topmost', {
  bootstrap: () => call('app:get-bootstrap'),
  quit: () => call('app:quit'),
  openConfigDir: () => call('app:open-config-dir'),
  openExternal: (url) => call('app:open-external', url),
  resetData: () => call('app:reset-data'),

  windows: {
    refresh: () => call('windows:refresh'),
    pin: (id) => call('windows:pin', id),
    unpin: (id) => call('windows:unpin', id),
    pinAll: () => call('windows:pin-all'),
    unpinAll: () => call('windows:unpin-all'),
    pinForeground: () => call('windows:pin-foreground'),
  },

  rules: {
    list: () => call('rules:list'),
    add: (rule) => call('rules:add', rule),
    update: (id, patch) => call('rules:update', id, patch),
    remove: (id) => call('rules:remove', id),
    setEnabled: (id, enabled) => call('rules:set-enabled', id, enabled),
    reorder: (ids) => call('rules:reorder', ids),
  },

  settings: {
    get: () => call('settings:get'),
    update: (patch) => call('settings:update', patch),
  },

  permissions: {
    get: () => call('permissions:get'),
    requestScreen: () => call('permissions:request-screen'),
    openScreenSettings: () => call('permissions:open-screen-settings'),
    openAccessibilitySettings: () => call('permissions:open-accessibility-settings'),
    requestAccessibility: () => call('permissions:request-accessibility'),
  },

  launchAtLogin: {
    get: () => call('app:get-launch-at-login'),
    set: (enabled) => call('app:set-launch-at-login', enabled),
  },

  window: {
    minimize: () => call('window:minimize'),
    toggleMaximize: () => call('window:toggle-maximize'),
    close: () => call('window:close'),
    state: () => call('window:state'),
  },

  onSnapshot: subscribe('topmost:snapshot'),
  onRules: subscribe('topmost:rules'),
  onSettings: subscribe('topmost:settings'),
  onToast: subscribe('topmost:toast'),
  onPermissions: subscribe('topmost:permissions'),
  onWindowState: subscribe('topmost:window-state'),
});
