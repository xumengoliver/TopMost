'use strict';

const { OverlayManager } = require('../overlay-manager');
const { normalizeWindow } = require('../window-info');

/**
 * macOS adapter: window enumeration through the Swift helper, pinning through
 * mirrored always-on-top overlay windows.
 */
class DarwinAdapter extends require('node:events').EventEmitter {
  constructor({ swift, logger = console, overlayManager = null, inputBridge = null }) {
    super();
    this.platform = 'darwin';
    this.swift = swift;
    this.logger = logger;
    this.inputBridge = inputBridge;
    this.overlayManager = overlayManager || new OverlayManager({ logger, inputBridge });
    this.available = false;
    this.lastError = null;
    this.helperVersion = null;
    this.overlayManager.on('changed', () => this.emit('changed'));
    this.overlayManager.on('user-closed', (payload) => this.emit('overlay-closed-by-user', payload));
  }

  get capabilities() {
    return {
      nativePin: false,
      overlay: true,
      screenPermissionRequired: true,
      session: 'aqua',
      notes: [
        'macOS 不允许第三方应用修改其他进程窗口的置顶层级，因此置顶以「实时镜像悬浮窗」实现；原窗口仍可正常使用。',
        '首次使用需要在 系统设置 → 隐私与安全性 → 屏幕录制 中允许 TopMost，并重启应用。',
      ],
    };
  }

  async init() {
    const payload = await this.swift.version();
    this.helperVersion = payload.version || 'unknown';
    this.available = true;
  }

  async listWindows() {
    const raw = await this.swift.listWindows({ excludePid: process.pid });
    const pinnedIds = new Set(this.overlayManager.targetIds());
    this.available = true;
    this.lastError = null;
    return raw.map((win) =>
      normalizeWindow(
        {
          ...win,
          pinned: pinnedIds.has(String(win.id)),
          pinMode: 'overlay',
        },
        'darwin',
      ),
    );
  }

  async getWindowIcon(win) {
    const payload = await this.swift.icon({ pid: win.pid, size: 64 });
    return typeof payload?.png === 'string' && payload.png
      ? `data:image/png;base64,${payload.png}`
      : null;
  }

  async pin(win) {
    await this.overlayManager.pin(win);
  }

  async unpin(win) {
    this.overlayManager.closeByTargetId(win.id, { silent: true });
  }

  async sync(windows) {
    this.overlayManager.sync(windows);
  }

  getOverlayStates() {
    return this.overlayManager.targetIds();
  }

  async dispose() {
    this.overlayManager.disposeAll();
    this.inputBridge?.dispose();
    this.available = false;
  }
}

module.exports = { DarwinAdapter };
