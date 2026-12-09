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

contextBridge.exposeInMainWorld('overlayApi', {
  init: () => call('overlay:init'),
  ready: () => ipcRenderer.send('overlay:ready'),
  close: () => ipcRenderer.send('overlay:close'),
  setFollowing: (following) => ipcRenderer.send('overlay:set-following', Boolean(following)),
  pointer: (payload) => ipcRenderer.send('overlay:pointer', payload),
  setInteractive: (enabled) => ipcRenderer.send('overlay:set-interactive', Boolean(enabled)),
  setPassThrough: (enabled) => call('overlay:set-pass-through', Boolean(enabled)),
  requestAccessibility: () => call('overlay:request-accessibility'),
  openAccessibilitySettings: () => ipcRenderer.send('overlay:open-accessibility-settings'),
  setOpacity: (opacity) => call('overlay:set-opacity', opacity),
  openScreenSettings: () => ipcRenderer.send('overlay:open-screen-settings'),
  reportError: (message, code = 'capture_failed') => ipcRenderer.send('overlay:error', { message: String(message), code }),
  onState: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('overlay:state', listener);
    return () => ipcRenderer.removeListener('overlay:state', listener);
  },
  onInteraction: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('overlay:interaction', listener);
    return () => ipcRenderer.removeListener('overlay:interaction', listener);
  },
});
