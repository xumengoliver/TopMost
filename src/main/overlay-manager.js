'use strict';

const path = require('node:path');
const { EventEmitter } = require('node:events');
const { BrowserWindow, desktopCapturer, screen, systemPreferences } = require('electron');

const OVERLAY_HTML = path.join(__dirname, '..', 'renderer', 'overlay.html');
const OVERLAY_PRELOAD = path.join(__dirname, '..', 'preload', 'overlay.js');
const MIN_WIDTH = 180;
const MIN_HEIGHT = 120;
const GEOMETRY_GUARD_MS = 350;
const PATTERN_SCREEN_SETTINGS = 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture';

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function rectsEqual(a, b, tolerance = 1) {
  return (
    Math.abs(a.x - b.x) <= tolerance &&
    Math.abs(a.y - b.y) <= tolerance &&
    Math.abs(a.width - b.width) <= tolerance &&
    Math.abs(a.height - b.height) <= tolerance
  );
}

function normalizeBounds(rect) {
  const width = Math.max(MIN_WIDTH, Math.round(rect?.width || MIN_WIDTH));
  const height = Math.max(MIN_HEIGHT, Math.round(rect?.height || MIN_HEIGHT));
  return {
    x: Math.round(rect?.x || 0),
    y: Math.round(rect?.y || 0),
    width,
    height,
  };
}

/**
 * macOS only: the OS does not let a third-party app change another app's
 * window level, so we render a live mirror of the target window inside our
 * own always-on-top BrowserWindow. The mirror follows the target geometry
 * until the user drags it away.
 */
class OverlayManager extends EventEmitter {
  constructor({ logger = console } = {}) {
    super();
    this.logger = logger;
    this.overlays = new Map(); // target window id -> record
    this.disposed = false;
  }

  has(targetId) {
    return this.overlays.has(String(targetId));
  }

  targetIds() {
    return [...this.overlays.keys()];
  }

  async pin(targetWin) {
    if (this.disposed) throw Object.assign(new Error('应用正在退出'), { code: 'disposed' });
    const id = String(targetWin.id);
    const existing = this.overlays.get(id);
    if (existing && !existing.win.isDestroyed()) {
      existing.win.showInactive();
      existing.win.moveTop();
      return existing;
    }

    const source = await this._resolveSource(targetWin);
    const bounds = this._initialBounds(targetWin);

    const win = new BrowserWindow({
      ...bounds,
      minWidth: MIN_WIDTH,
      minHeight: MIN_HEIGHT,
      show: false,
      frame: false,
      transparent: false,
      backgroundColor: '#05070a',
      resizable: true,
      movable: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      hasShadow: true,
      roundedCorners: true,
      title: `TopMost · ${targetWin.app || '窗口'}`,
      webPreferences: {
        preload: OVERLAY_PRELOAD,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        backgroundThrottling: false,
        spellcheck: false,
      },
    });

    win.setMenuBarVisibility(false);
    win.setAlwaysOnTop(true, 'screen-saver', 1);
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    try {
      win.setAspectRatio(bounds.width / bounds.height);
    } catch {
      // ignore
    }
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event) => event.preventDefault());

    const record = {
      id,
      win,
      target: targetWin,
      sourceId: source.id,
      following: true,
      opacity: 1,
      ready: false,
      expectedBounds: bounds,
      programmaticUntil: 0,
      createdAt: Date.now(),
    };
    this.overlays.set(id, record);

    win.on('move', () => this._onUserGeometry(record));
    win.on('resize', () => this._onUserGeometry(record));
    win.once('ready-to-show', () => {
      record.expectedBounds = win.getBounds();
    });
    win.on('closed', () => {
      if (this.overlays.get(id) === record) this.overlays.delete(id);
      if (!this.disposed) this.emitChanged('overlay-closed');
    });
    win.webContents.on('render-process-gone', (_event, details) => {
      this.logger.warn?.('[overlay] renderer gone:', details?.reason);
    });

    const query = new URLSearchParams({
      targetId: id,
      app: targetWin.app || '',
      title: targetWin.title || '',
    });
    await win.loadFile(OVERLAY_HTML, { search: `?${query.toString()}` });
    win.once('ready-to-show', () => {
      if (!win.isDestroyed()) win.showInactive();
    });
    this.logger.log?.(`[overlay] created for ${targetWin.app} (${id}) via ${source.id}`);
    return record;
  }

  _initialBounds(targetWin) {
    const bounds = normalizeBounds(targetWin.rect);
    try {
      const display = screen.getDisplayMatching(bounds);
      const area = display.workArea;
      bounds.width = Math.min(bounds.width, area.width);
      bounds.height = Math.min(bounds.height, area.height);
      bounds.x = clamp(bounds.x, area.x - Math.round(bounds.width * 0.6), area.x + area.width - 40);
      bounds.y = clamp(bounds.y, area.y - Math.round(bounds.height * 0.6), area.y + area.height - 40);
    } catch {
      // ignore display errors
    }
    return bounds;
  }

  async _resolveSource(targetWin) {
    let sources = [];
    try {
      sources = await desktopCapturer.getSources({
        types: ['window'],
        thumbnailSize: { width: 0, height: 0 },
        fetchWindowIcons: false,
      });
    } catch (error) {
      this.logger.warn?.('[overlay] desktopCapturer failed:', error.message);
      throw Object.assign(
        new Error('无法读取窗口画面，请检查系统的「屏幕录制」权限'),
        { code: 'screen_permission_required', cause: error },
      );
    }

    const wanted = String(targetWin.id);
    const source = sources.find((candidate) => {
      const parts = String(candidate.id || '').split(':');
      if (parts.length >= 2 && parts[1] === wanted) return true;
      return false;
    });

    if (!source) {
      const status = this._screenPermission();
      if (status !== 'granted') {
        throw Object.assign(
          new Error('需要「屏幕录制」权限才能镜像置顶该窗口。请在系统设置 → 隐私与安全性 → 屏幕录制中勾选 TopMost，然后重启应用。'),
          { code: 'screen_permission_required' },
        );
      }
      throw Object.assign(
        new Error('无法捕获该窗口画面（窗口可能已最小化，或应用使用了受保护的内容）'),
        { code: 'capture_source_not_found' },
      );
    }
    return source;
  }

  _screenPermission() {
    try {
      return systemPreferences.getMediaAccessStatus('screen');
    } catch {
      return 'unknown';
    }
  }

  _onUserGeometry(record) {
    if (!record || record.win.isDestroyed()) return;
    const current = record.win.getBounds();
    if (rectsEqual(current, record.expectedBounds, 2)) return;
    // Keep the latest geometry as the new baseline. Following mode is toggled
    // explicitly from the overlay toolbar ("跟随中" chip) instead of by drag
    // detection, which is unreliable across displays and window animations.
    record.expectedBounds = current;
  }

  _sendState(record) {
    if (!record.win.isDestroyed()) {
      record.win.webContents.send('overlay:state', {
        following: record.following,
        opacity: record.opacity,
        target: this._targetSummary(record.target),
      });
    }
  }

  _targetSummary(target) {
    return {
      id: String(target.id),
      title: target.title || '',
      app: target.app || '',
      rect: target.rect || { x: 0, y: 0, width: 0, height: 0 },
    };
  }

  initPayloadFor(webContentsId) {
    const record = this._findByWebContents(webContentsId);
    if (!record) throw Object.assign(new Error('悬浮窗不存在'), { code: 'overlay_not_found' });
    return {
      target: this._targetSummary(record.target),
      sourceId: record.sourceId,
      following: record.following,
      opacity: record.opacity,
      platform: process.platform,
      screenPermission: this._screenPermission(),
      appVersion: require('../../package.json').version,
    };
  }

  _findByWebContents(webContentsId) {
    for (const record of this.overlays.values()) {
      if (!record.win.isDestroyed() && record.win.webContents.id === webContentsId) return record;
    }
    return null;
  }

  markReady(webContentsId) {
    const record = this._findByWebContents(webContentsId);
    if (!record) return;
    record.ready = true;
    if (!record.win.isDestroyed()) {
      if (!record.win.isVisible()) record.win.showInactive();
      record.win.moveTop();
    }
  }

  setFollowing(webContentsId, following) {
    const record = this._findByWebContents(webContentsId);
    if (!record) return;
    record.following = Boolean(following);
    if (record.following) this._applyTargetBounds(record, record.target.rect);
    this._sendState(record);
    this.emit('state', this.getState(record));
  }

  setOpacity(webContentsId, opacity) {
    const record = this._findByWebContents(webContentsId);
    if (!record) return null;
    const value = clamp(Number(opacity) || 1, 0.3, 1);
    record.opacity = value;
    if (!record.win.isDestroyed()) record.win.setOpacity(value);
    this._sendState(record);
    return value;
  }

  closeByWebContents(webContentsId) {
    const record = this._findByWebContents(webContentsId);
    if (!record) return false;
    const targetId = String(record.id);
    this._destroy(record);
    this.emit('user-closed', { targetId });
    this.emitChanged('overlay-user-closed');
    return true;
  }

  closeByTargetId(targetId, { silent = false } = {}) {
    const record = this.overlays.get(String(targetId));
    if (!record) return false;
    this._destroy(record);
    if (!silent) this.emitChanged('overlay-closed');
    return true;
  }

  _destroy(record) {
    this.overlays.delete(String(record.id));
    if (record.win && !record.win.isDestroyed()) record.win.destroy();
  }

  emitChanged(reason) {
    if (!this.disposed) this.emit('changed', { reason });
  }

  getState(record) {
    return {
      targetId: String(record.id),
      app: record.target?.app || '',
      title: record.target?.title || '',
      following: record.following,
      opacity: record.opacity,
    };
  }

  /**
   * Called after each WindowService refresh: close mirrors whose target
   * disappeared and keep following mirrors glued to their target.
   */
  sync(windows) {
    if (this.disposed) return;
    const byId = new Map(windows.map((win) => [String(win.id), win]));
    for (const [id, record] of [...this.overlays]) {
      const target = byId.get(id);
      if (!target) {
        this.logger.log?.(`[overlay] target ${id} gone, closing mirror`);
        this._destroy(record);
        this.emitChanged('target-gone');
        continue;
      }
      const titleChanged = record.target.title !== target.title || record.target.app !== target.app;
      record.target = target;
      if (record.following) {
        this._applyTargetBounds(record, target.rect);
      }
      if (titleChanged) this._sendState(record);
    }
  }

  _applyTargetBounds(record, rect) {
    if (!record || record.win.isDestroyed()) return;
    const normalized = normalizeBounds(rect);
    const displayArea = screen.getDisplayMatching(normalized).workArea;
    const target = {
      ...normalized,
      width: Math.min(normalized.width, displayArea.width),
      height: Math.min(normalized.height, displayArea.height),
    };
    const current = record.win.getBounds();
    if (rectsEqual(current, target)) {
      record.expectedBounds = current;
      return;
    }
    record.programmaticUntil = Date.now() + GEOMETRY_GUARD_MS;
    record.expectedBounds = { ...target };
    try {
      const aspect = target.width / target.height;
      record.win.setAspectRatio(aspect);
      record.win.setBounds(target);
    } catch (error) {
      this.logger.warn?.('[overlay] setBounds failed:', error.message);
    }
  }

  static screenSettingsUrl = PATTERN_SCREEN_SETTINGS;

  disposeAll() {
    this.disposed = true;
    for (const record of [...this.overlays.values()]) {
      this._destroy(record);
    }
    this.overlays.clear();
  }
}

module.exports = { OverlayManager };
