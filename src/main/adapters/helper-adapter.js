'use strict';

const { EventEmitter } = require('node:events');
const { HelperClient } = require('../native/helper-client');
const { normalizeWindow } = require('../window-info');

/**
 * Adapter for Windows and Linux. The Go helper owns all native window
 * manipulation; this class gives the app a platform-neutral interface.
 */
class HelperAdapter extends EventEmitter {
  constructor({ platform, binaryPath, logger = console }) {
    super();
    this.platform = platform;
    this.binaryPath = binaryPath;
    this.logger = logger;
    this.client = null;
    this.initialized = false;
    this.available = false;
    this.lastError = null;
    this.helperInfo = null;
  }

  get capabilities() {
    return {
      nativePin: this.helperInfo?.capabilities?.nativePin !== false,
      overlay: false,
      nativePin2: true,
      screenPermissionRequired: false,
      session: this.helperInfo?.capabilities?.session || (this.platform === 'linux' ? 'x11' : 'windows'),
      notes: this._notes(),
    };
  }

  _notes() {
    const notes = [];
    if (this.platform === 'linux') {
      const session = this.helperInfo?.capabilities?.session;
      if (session === 'wayland') {
        notes.push('当前为 Wayland 会话，系统不允许第三方应用强制置顶其他窗口。');
      } else {
        notes.push('Linux 置顶依赖 EWMH 窗口管理器（GNOME/KDE/Xfce 的 X11 会话均支持）。');
      }
    }
    if (!this.available && this.lastError) notes.push(this.lastError.message);
    return notes;
  }

  async init() {
    if (this.initialized) return;
    this.initialized = true;
    await this._startClient();
    try {
      this.helperInfo = await this.client.call('ping');
      this.available = true;
      this.lastError = null;
    } catch (error) {
      this.available = false;
      this.lastError = error;
      throw error;
    }
  }

  async _startClient() {
    if (this.client?.running) return;
    if (this.client) this.client.stop();
    this.client = new HelperClient({
      binaryPath: this.binaryPath,
      args: [`--exclude-pid=${process.pid}`, '--log-level=error'],
      logger: this.logger,
    });
    this.client.on('exit', () => {
      this.available = false;
      this.emit('changed');
    });
    try {
      await this.client.start();
      // First call may hit helper startup race; ping verifies protocol readiness.
      await this.client.call('ping');
    } catch (error) {
      this.available = false;
      this.lastError = error;
      this._friendlyStartError(error);
      throw this.lastError;
    }
  }

  _friendlyStartError(error) {
    if (error?.code === 'ENOENT') {
      this.lastError = Object.assign(
        new Error('原生组件缺失，请先运行 npm run build:native（或重新安装应用）'),
        { code: 'helper_missing', cause: error },
      );
    } else {
      this.lastError = error;
    }
  }

  async _call(cmd, params) {
    try {
      if (!this.client?.running) {
        await this._startClient();
        this.helperInfo = await this.client.call('ping');
        this.available = true;
      }
      return await this.client.call(cmd, params);
    } catch (error) {
      if (error.code === 'helper_not_running' || error.code === 'helper_exited') {
        this.available = false;
        await this._startClient();
        this.helperInfo = await this.client.call('ping');
        this.available = true;
        return this.client.call(cmd, params);
      }
      if (error.code === 'ENOENT' || error.code === 'helper_missing') {
        this._friendlyStartError(error);
      }
      throw this.lastError && this.lastError.code === 'helper_missing' ? this.lastError : error;
    }
  }

  async listWindows() {
    const result = await this._call('list');
    const windows = Array.isArray(result.windows) ? result.windows : [];
    this.available = true;
    this.lastError = null;
    return windows.map((win) => normalizeWindow(win, this.platform));
  }

  async getWindowIcon(win) {
    const result = await this._call('icon', { id: win.id, size: 64 });
    return typeof result?.png === 'string' && result.png
      ? `data:image/png;base64,${result.png}`
      : null;
  }

  async pin(win) {
    await this._call('pin', { id: win.id });
  }

  async unpin(win) {
    await this._call('unpin', { id: win.id });
  }

  async sync() {}

  async dispose() {
    if (this.client) this.client.stop();
    this.client = null;
    this.initialized = false;
  }
}

module.exports = { HelperAdapter };
