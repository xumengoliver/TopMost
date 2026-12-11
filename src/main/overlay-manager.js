'use strict';

const path = require('node:path');
const { EventEmitter } = require('node:events');
const { BrowserWindow, desktopCapturer, systemPreferences } = require('electron');

const OVERLAY_HTML = path.join(__dirname, '..', 'renderer', 'overlay.html');
const OVERLAY_PRELOAD = path.join(__dirname, '..', 'preload', 'overlay.js');
const MIN_WIDTH = 180;
const MIN_HEIGHT = 120;
const GEOMETRY_GUARD_MS = 350;
const DRAG_MOVE_DEBOUNCE_MS = 55;
const DRAG_SETTLE_MS = 320;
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
  constructor({ logger = console, inputBridge = null, resolveIcon = null } = {}) {
    super();
    this.logger = logger;
    this.inputBridge = inputBridge;
    this.resolveIcon = typeof resolveIcon === 'function' ? resolveIcon : null;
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

    let icon = null;
    if (this.resolveIcon) {
      try {
        icon = await this.resolveIcon(targetWin);
      } catch {
        icon = null;
      }
    }

    let permission = null;
    if (this.inputBridge?.available) {
      try {
        permission = await this.inputBridge.permissions();
      } catch {
        permission = null;
      }
    }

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
      title: targetWin.title || targetWin.app || '窗口',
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
      programmaticUntil: Date.now() + 1200,
      pendingBounds: null,
      targetMoveTimer: null,
      settleTimer: null,
      targetMoveInFlight: false,
      userMoving: false,
      ignoreTargetBoundsUntil: 0,
      createdAt: Date.now(),
      interactive: true,
      passThrough: false,
      icon,
      permission,
      permitted: Boolean(permission?.eventPosting ?? permission?.accessibility),
      lastActivateAt: 0,
      activationInFlight: null,
      inputErrorNotified: false,
    };
    this.overlays.set(id, record);

    win.on('move', () => this._onOverlayGeometry(record));
    win.on('resize', () => this._onOverlayGeometry(record));
    win.on('moved', () => this._onOverlayGeometry(record, true));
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
    win.webContents.on('before-input-event', (event, input) => this._onOverlayKey(record, event, input));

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
    // The mirror must cover the real window exactly. Never clamp its size to
    // the work area: a clamped mirror would leave the original window visible
    // around the edges (the reported "two windows" symptom).
    return normalizeBounds(targetWin.rect);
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

  /**
   * The overlay mirrors a real target window. If the user drags/resizes the
   * overlay while "following" is on, move the real target window to the same
   * frame through Accessibility. Otherwise the original window would stay
   * behind and the next sync would snap the mirror back: two visible windows.
   */
  _onOverlayGeometry(record, force = false) {
    if (!record || record.win.isDestroyed()) return;
    const current = record.win.getBounds();
    if (Date.now() < record.programmaticUntil) {
      record.expectedBounds = current;
      return;
    }
    if (rectsEqual(current, record.expectedBounds, 2)) return;

    // Free/independent mirror mode: user can drag it anywhere; the original
    // window stays where it is by design.
    if (!record.following) {
      record.expectedBounds = current;
      return;
    }

    record.userMoving = true;
    record.expectedBounds = current;
    record.pendingBounds = current;
    clearTimeout(record.targetMoveTimer);
    record.targetMoveTimer = setTimeout(
      () => this._flushTargetMove(record),
      force ? 10 : DRAG_MOVE_DEBOUNCE_MS,
    );
    clearTimeout(record.settleTimer);
    record.settleTimer = setTimeout(() => {
      record.userMoving = false;
    }, DRAG_SETTLE_MS);
  }

  _scheduleTargetMove(record) {
    if (!record || record.win.isDestroyed() || !record.following) return;
    record.pendingBounds = record.win.getBounds();
    clearTimeout(record.targetMoveTimer);
    record.targetMoveTimer = setTimeout(
      () => this._flushTargetMove(record),
      DRAG_MOVE_DEBOUNCE_MS,
    );
  }

  async _flushTargetMove(record) {
    if (!record || record.win.isDestroyed() || !record.following) return;
    if (!this.inputBridge?.available) {
      this._fallbackFreeMove(record, 'interaction_unavailable');
      return;
    }
    if (record.targetMoveInFlight) {
      // A newer geometry is already pending; the in-flight completion handler
      // will pick it up.
      return;
    }
    const bounds = record.pendingBounds || record.win.getBounds();
    const target = record.target;
    const currentRect = target.rect || { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
    if (rectsEqual(bounds, currentRect, 2)) {
      record.pendingBounds = null;
      return;
    }

    record.targetMoveInFlight = true;
    try {
      const result = await this.inputBridge.setWindowFrame({
        pid: target.pid,
        match: { ...currentRect },
        frame: { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height },
      });
      const moved = result?.frame ? normalizeBounds(result.frame) : normalizeBounds(bounds);
      record.target = { ...target, rect: moved };
      record.expectedBounds = record.win.getBounds();
      record.pendingBounds = null;
      // A window-service snapshot that was already in flight may still contain
      // the pre-move rect. Ignore stale target geometry briefly so it cannot
      // snap the mirror back after the user's drag ends.
      record.ignoreTargetBoundsUntil = Date.now() + 1200;
    } catch (error) {
      this.logger.warn?.('[overlay] move target window failed:', error.message);
      this._fallbackFreeMove(record, error.code || 'target_move_failed');
    } finally {
      record.targetMoveInFlight = false;
      if (
        record.following &&
        record.pendingBounds &&
        !record.win.isDestroyed() &&
        !rectsEqual(record.pendingBounds, record.expectedBounds, 2)
      ) {
        clearTimeout(record.targetMoveTimer);
        record.targetMoveTimer = setTimeout(
          () => this._flushTargetMove(record),
          DRAG_MOVE_DEBOUNCE_MS,
        );
      }
    }
  }

  _fallbackFreeMove(record, code) {
    if (!record) return;
    record.following = false;
    record.pendingBounds = null;
    clearTimeout(record.targetMoveTimer);
    clearTimeout(record.settleTimer);
    record.userMoving = false;
    if (!record.win.isDestroyed()) {
      record.win.setIgnoreMouseEvents(false);
      this._sendState(record);
      this._sendInteractionState(record);
    }
    const permissionRequired = code === 'accessibility_required' || code === 'accessibility_permission_required';
    this.emit('target-move-failed', {
      targetId: record.id,
      code,
      message: permissionRequired
        ? '拖动置顶窗口需要辅助功能授权，已切换为自由镜像模式'
        : '无法移动原窗口，已切换为自由镜像模式',
    });
    if (permissionRequired) this.emit('interaction-permission-required', { targetId: record.id });
  }

  _sendState(record) {
    if (!record.win.isDestroyed()) {
      record.win.webContents.send('overlay:state', {
        following: record.following,
        opacity: record.opacity,
        target: this._targetSummary(record.target, record.icon),
      });
    }
  }

  _targetSummary(target, icon = null) {
    return {
      id: String(target.id),
      title: target.title || '',
      app: target.app || '',
      icon: icon || null,
      rect: target.rect || { x: 0, y: 0, width: 0, height: 0 },
    };
  }

  initPayloadFor(webContentsId) {
    const record = this._findByWebContents(webContentsId);
    if (!record) throw Object.assign(new Error('悬浮窗不存在'), { code: 'overlay_not_found' });
    return {
      target: this._targetSummary(record.target, record.icon),
      sourceId: record.sourceId,
      following: record.following,
      opacity: record.opacity,
      platform: process.platform,
      screenPermission: this._screenPermission(),
      interaction: this._interactionState(record),
      appVersion: require('../../package.json').version,
    };
  }

  _interactionState(record) {
    return {
      available: Boolean(this.inputBridge?.available),
      permitted: Boolean(record?.permitted),
      enabled: record?.interactive !== false,
      passThrough: Boolean(record?.passThrough),
    };
  }

  _sendInteractionState(record) {
    if (!record || record.win.isDestroyed()) return;
    record.win.webContents.send('overlay:interaction', this._interactionState(record));
  }

  setInteractive(webContentsId, enabled) {
    const record = this._findByWebContents(webContentsId);
    if (!record) return;
    record.interactive = Boolean(enabled);
    this._sendInteractionState(record);
  }

  /**
   * Operation mode: the overlay stays visible but becomes click-through, the
   * target app is activated/raised so macOS delivers real mouse + keyboard
   * input natively (IME and all shortcuts work). Exit via global shortcut.
   */
  async setPassThrough(webContentsId, enabled) {
    const record = this._findByWebContents(webContentsId);
    if (!record) throw Object.assign(new Error('悬浮窗不存在'), { code: 'overlay_not_found' });
    record.passThrough = Boolean(enabled);
    if (record.passThrough) {
      record.following = true;
      this._applyTargetBounds(record, record.target.rect);
      record.win.setIgnoreMouseEvents(true);
      this._sendState(record);
      await this._ensureTargetFront(record);
      if (!record.permitted && this.inputBridge?.available) {
        try {
          const permissions = await this.inputBridge.permissions();
          record.permission = permissions;
          record.permitted = Boolean(permissions?.eventPosting ?? permissions?.accessibility);
        } catch {
          // keep previous permission state
        }
      }
      this.emit('pass-through', { enabled: true, targetId: record.id, target: record.target });
    } else {
      record.win.setIgnoreMouseEvents(false);
      this.emit('pass-through', { enabled: false, targetId: record.id, target: record.target });
    }
    this._sendInteractionState(record);
    return this._interactionState(record);
  }

  turnOffPassThroughAll() {
    let changed = 0;
    for (const record of this.overlays.values()) {
      if (!record.passThrough) continue;
      record.passThrough = false;
      record.win.setIgnoreMouseEvents(false);
      this._sendInteractionState(record);
      this.emit('pass-through', { enabled: false, targetId: record.id, target: record.target });
      changed++;
    }
    return changed;
  }

  hasPassThrough() {
    for (const record of this.overlays.values()) if (record.passThrough) return true;
    return false;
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
    if (record.following) {
      this._applyTargetBounds(record, record.target.rect);
    } else {
      clearTimeout(record.targetMoveTimer);
      clearTimeout(record.settleTimer);
      record.pendingBounds = null;
      record.userMoving = false;
    }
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
    clearTimeout(record.targetMoveTimer);
    clearTimeout(record.settleTimer);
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
      const movedRect = record.target.rect;
      record.target = target;
      if (Date.now() < record.ignoreTargetBoundsUntil && movedRect) {
        record.target = { ...record.target, rect: movedRect };
      }
      if (titleChanged && !record.win.isDestroyed()) {
        record.win.setTitle(target.title || target.app || '窗口');
      }
      if (record.following && !record.userMoving && Date.now() >= record.ignoreTargetBoundsUntil) {
        this._applyTargetBounds(record, record.target.rect);
      }
      if (titleChanged) this._sendState(record);
    }
  }

  _applyTargetBounds(record, rect) {
    if (!record || record.win.isDestroyed()) return;
    // Match the source window one-to-one, including windows larger than the
    // visible work area, so the real window stays fully covered.
    const target = normalizeBounds(rect);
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

  async requestAccessibility(webContentsId) {
    const record = this._findByWebContents(webContentsId);
    if (!record) throw Object.assign(new Error('悬浮窗不存在'), { code: 'overlay_not_found' });
    if (!this.inputBridge?.available) {
      throw Object.assign(new Error('当前安装缺少输入组件'), { code: 'interaction_unavailable' });
    }
    const requested = await this.inputBridge.requestAccessibility();
    let permissions = requested;
    try {
      permissions = await this.inputBridge.permissions();
    } catch {
      // keep the request result
    }
    record.permission = permissions;
    record.permitted = Boolean(permissions?.eventPosting ?? permissions?.accessibility ?? requested?.eventPosting);
    this._sendInteractionState(record);
    return { ...this._interactionState(record), permission: permissions };
  }

  _handleInputError(record, error) {
    if (!record || !error) return;
    if (error.code === 'accessibility_required') {
      record.permitted = false;
      this._sendInteractionState(record);
      if (!record.inputErrorNotified) {
        record.inputErrorNotified = true;
        this.emit('interaction-permission-required', { targetId: record.id });
      }
      return;
    }
    this.logger.warn?.('[overlay] input forwarding failed:', error.message);
  }

  async _ensureTargetFront(record) {
    if (!record || !this.inputBridge?.available) return;
    if (record.activationInFlight) return record.activationInFlight;
    const now = Date.now();
    if (now - record.lastActivateAt < 500) return;
    record.lastActivateAt = now;
    const rect = record.target?.rect || { x: 0, y: 0, width: 0, height: 0 };
    record.activationInFlight = (async () => {
      try {
        // Activation is what moves keyboard focus to the target app; the AX
        // raise additionally brings the matching window to the front.
        await this.inputBridge.activate(record.target.pid).catch((error) => {
          if (error.code !== 'accessibility_required') this._handleInputError(record, error);
        });
        if (typeof this.inputBridge.raiseWindow === 'function') {
          await this.inputBridge.raiseWindow({
            pid: record.target.pid,
            x: rect.x,
            y: rect.y,
            width: rect.width,
            height: rect.height,
          }).catch((error) => {
            if (error.code !== 'accessibility_required') this._handleInputError(record, error);
          });
        }
      } finally {
        record.activationInFlight = null;
      }
    })();
    return record.activationInFlight;
  }

  _onOverlayKey(record, event, input) {
    if (!record || record.passThrough || !record.interactive || !this.inputBridge?.available) return;
    if (input.type !== 'keyDown' && input.type !== 'keyUp') return;
    const code = input.code;
    if (!code) return;
    if (/^(Shift|Control|Alt|Meta)(Left|Right)$/.test(code)) return;
    event.preventDefault();
    if (input.type === 'keyDown') this._ensureTargetFront(record).catch(() => {});
    this.inputBridge
      .key({
        pid: record.target.pid,
        code,
        key: typeof input.key === 'string' ? input.key : '',
        down: input.type === 'keyDown',
        shift: Boolean(input.shift),
        control: Boolean(input.control),
        alt: Boolean(input.alt),
        meta: Boolean(input.meta),
        repeat: Boolean(input.isAutoRepeat),
      })
      .catch((error) => this._handleInputError(record, error));
  }

  forwardPointer(webContentsId, payload) {
    const record = this._findByWebContents(webContentsId);
    if (!record || record.win.isDestroyed() || record.interactive === false) return;
    // Pass-through mode receives no overlay pointer events; and direct mouse
    // injection is unreliable on macOS, so coordinate forwarding is disabled.
    return;
    if (!this.inputBridge?.available) return;
    const rect = record.target?.rect || {};
    if (!(rect.width > 0 && rect.height > 0)) return;
    const pid = record.target.pid;
    const type = String(payload?.type || '');
    const send = (params) => {
      this.inputBridge.mouse(params).catch((error) => this._handleInputError(record, error));
    };

    if (type === 'scroll') {
      const deltaY = clamp(Number(payload.deltaY) || 0, -2000, 2000);
      const deltaX = clamp(Number(payload.deltaX) || 0, -2000, 2000);
      if (!deltaY && !deltaX) return;
      send({ pid, type: 'scroll', deltaY, deltaX });
      return;
    }

    const u = clamp(Number(payload?.u), 0, 1);
    const v = clamp(Number(payload?.v), 0, 1);
    if (!Number.isFinite(u) || !Number.isFinite(v)) return;
    const x = rect.x + u * rect.width;
    const y = rect.y + v * rect.height;
    const event = {
      pid,
      x,
      y,
      type,
      clickCount: clamp(Number(payload?.clickCount) || 1, 1, 3),
    };
    if (type === 'down' || type === 'rightDown' || type === 'middleDown') {
      this._ensureTargetFront(record)
        .catch(() => {})
        .finally(() => send(event));
      return;
    }
    send(event);
  }

  disposeAll() {
    this.disposed = true;
    for (const record of [...this.overlays.values()]) {
      this._destroy(record);
    }
    this.overlays.clear();
  }
}

module.exports = { OverlayManager };
