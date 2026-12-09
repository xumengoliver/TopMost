'use strict';

const { desktopCapturer, shell, systemPreferences } = require('electron');

const SCREEN_SETTINGS_URL = 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture';
const ACCESSIBILITY_SETTINGS_URL = 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility';

function screenRecordingStatus() {
  if (process.platform !== 'darwin') return 'granted';
  try {
    return systemPreferences.getMediaAccessStatus('screen');
  } catch {
    return 'unknown';
  }
}

function screenRecordingGranted() {
  return screenRecordingStatus() === 'granted';
}

function openScreenRecordingSettings() {
  if (process.platform !== 'darwin') return;
  return shell.openExternal(SCREEN_SETTINGS_URL).catch(() => {});
}

function openAccessibilitySettings() {
  if (process.platform !== 'darwin') return;
  return shell.openExternal(ACCESSIBILITY_SETTINGS_URL).catch(() => {});
}

/**
 * Trigger the macOS "Screen Recording" prompt by asking desktopCapturer for
 * sources. macOS only lists an app in the privacy pane after it requested
 * capture at least once.
 */
async function requestScreenRecordingAccess() {
  if (process.platform !== 'darwin') return { status: 'granted', prompted: false };
  const before = screenRecordingStatus();
  try {
    await Promise.race([
      desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 0, height: 0 } }),
      new Promise((resolve) => setTimeout(resolve, 12000)),
    ]);
  } catch {
    // ignore: status below is authoritative
  }
  return { status: screenRecordingStatus(), prompted: before !== screenRecordingStatus() };
}

async function getPermissionState({ swift = null, inputBridge = null } = {}) {
  const state = {
    screenRecording: screenRecordingStatus(),
    accessibility: null,
    eventPosting: null,
    windowControl: null,
    platform: process.platform,
  };
  if (process.platform === 'darwin' && swift) {
    try {
      const permissions = await swift.permissions();
      state.accessibility = permissions.accessibility;
    } catch {
      state.accessibility = null;
    }
  }
  if (process.platform === 'darwin' && inputBridge?.available) {
    try {
      const permissions = await inputBridge.permissions();
      state.eventPosting = Boolean(permissions.eventPosting ?? permissions.accessibility);
      state.windowControl = Boolean(permissions.accessibility ?? state.eventPosting);
      state.accessibility = state.eventPosting;
    } catch {
      state.eventPosting = null;
      state.windowControl = null;
    }
  }
  return state;
}

module.exports = {
  SCREEN_SETTINGS_URL,
  ACCESSIBILITY_SETTINGS_URL,
  screenRecordingStatus,
  screenRecordingGranted,
  openScreenRecordingSettings,
  openAccessibilitySettings,
  requestScreenRecordingAccess,
  getPermissionState,
};
