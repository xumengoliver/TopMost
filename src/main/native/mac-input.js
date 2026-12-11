'use strict';

const { spawn } = require('node:child_process');
const { EventEmitter } = require('node:events');

const DEFAULT_TIMEOUT_MS = 2500;

/**
 * Long-running input-injection bridge for the macOS helper
 * (`topmost-mac input`). Forwards mouse/keyboard events from an overlay window
 * to the target process through CGEventPostToPid.
 *
 * The helper needs the macOS Accessibility / event-posting permission; every
 * input call is rejected with `accessibility_required` until the user grants it.
 */
class MacInputBridge extends EventEmitter {
  constructor({ binaryPath, logger = console, defaultTimeoutMs = DEFAULT_TIMEOUT_MS }) {
    super();
    this.binaryPath = binaryPath;
    this.logger = logger;
    this.defaultTimeoutMs = defaultTimeoutMs;
    this.proc = null;
    this.running = false;
    this._buffer = '';
    this._nextId = 1;
    this._pending = new Map();
    this._starting = null;
  }

  get available() {
    return Boolean(this.binaryPath);
  }

  async start() {
    if (this.running) return;
    if (this._starting) return this._starting;
    if (!this.binaryPath) throw Object.assign(new Error('macOS 原生组件路径缺失'), { code: 'helper_missing' });

    this._starting = new Promise((resolve, reject) => {
      let proc;
      try {
        proc = spawn(this.binaryPath, ['input'], {
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
          env: { ...process.env, TOPMOST_APP_PID: String(process.pid) },
        });
      } catch (error) {
        this._starting = null;
        reject(error);
        return;
      }
      this.proc = proc;
      this.running = true;
      this._buffer = '';

      let settled = false;
      proc.once('spawn', () => {
        if (settled) return;
        settled = true;
        this._starting = null;
        resolve();
      });
      proc.once('error', (error) => {
        this.running = false;
        this.proc = null;
        this._starting = null;
        if (!settled) {
          settled = true;
          reject(error);
        }
        this._failAll(error);
        this.emit('error', error);
      });
      proc.once('exit', (code, signal) => {
        const wasRunning = this.running;
        this.running = false;
        this.proc = null;
        this._starting = null;
        const error = new Error(`输入服务已退出 (code=${code}, signal=${signal || 'none'})`);
        error.code = 'input_helper_exited';
        this._failAll(error);
        if (wasRunning) this.emit('exit', { code, signal });
      });

      proc.stdout.setEncoding('utf8');
      proc.stdout.on('data', (chunk) => this._onData(String(chunk)));
      proc.stderr.setEncoding('utf8');
      proc.stderr.on('data', (chunk) => {
        const text = String(chunk).trim();
        if (text) this.logger.warn?.('[mac-input]', text.slice(0, 1000));
      });
      proc.stdin.on('error', () => {});
    });
    return this._starting;
  }

  _onData(chunk) {
    this._buffer += chunk;
    let index = this._buffer.indexOf('\n');
    while (index !== -1) {
      const line = this._buffer.slice(0, index).trim();
      this._buffer = this._buffer.slice(index + 1);
      if (line) this._onLine(line);
      index = this._buffer.indexOf('\n');
    }
  }

  _onLine(line) {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      this.logger.warn?.('[mac-input] 无法解析输出:', line.slice(0, 300));
      return;
    }
    const pending = this._pending.get(message?.id);
    if (!pending) return;
    this._pending.delete(message.id);
    clearTimeout(pending.timer);
    if (message.ok) {
      pending.resolve(message.result ?? {});
    } else {
      const error = new Error(message?.error?.message || '输入服务返回错误');
      error.code = message?.error?.code || 'input_error';
      pending.reject(error);
    }
  }

  _failAll(error) {
    for (const [id, pending] of this._pending) {
      this._pending.delete(id);
      clearTimeout(pending.timer);
      pending.reject(error);
    }
  }

  async _ensure() {
    if (!this.running) await this.start();
  }

  async call(cmd, params = {}, { timeoutMs } = {}) {
    try {
      await this._ensure();
    } catch (error) {
      throw Object.assign(new Error('无法启动 macOS 输入服务'), { code: 'input_helper_unavailable', cause: error });
    }
    const id = this._nextId++;
    const timeout = timeoutMs || this.defaultTimeoutMs;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this._pending.delete(id);
        reject(Object.assign(new Error(`输入服务响应超时 (${cmd})`), { code: 'input_timeout' }));
      }, timeout);
      this._pending.set(id, { resolve, reject, timer });
      try {
        this.proc.stdin.write(`${JSON.stringify({ id, cmd, params })}\n`);
      } catch (error) {
        clearTimeout(timer);
        this._pending.delete(id);
        reject(error);
      }
    });
  }

  mouse(params) {
    return this.call('mouse', params, { timeoutMs: 1200 });
  }

  key(params) {
    return this.call('key', params, { timeoutMs: 1200 });
  }

  activate(pid) {
    return this.call('activate', { pid });
  }

  raiseWindow(params) {
    return this.call('raise', params);
  }

  setWindowFrame(params) {
    return this.call('set-frame', params);
  }

  permissions() {
    return this.call('permissions');
  }

  requestAccessibility() {
    return this.call('request-accessibility', {}, { timeoutMs: 15000 });
  }

  dispose() {
    if (!this.proc) return;
    this.running = false;
    try {
      this.proc.stdin.write(`${JSON.stringify({ id: this._nextId++, cmd: 'quit' })}\n`);
    } catch {
      // ignore
    }
    const proc = this.proc;
    this.proc = null;
    setTimeout(() => {
      try {
        if (proc && !proc.killed) proc.kill();
      } catch {
        // ignore
      }
    }, 300).unref?.();
  }
}

module.exports = { MacInputBridge };
