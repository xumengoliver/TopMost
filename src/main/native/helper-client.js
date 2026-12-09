'use strict';

const { spawn } = require('node:child_process');
const { EventEmitter } = require('node:events');

const DEFAULT_TIMEOUT_MS = 5000;

/**
 * Long-running NDJSON client for the Go helper (Windows / Linux).
 * One request is handled at a time by the helper; the client may issue
 * concurrent calls and matches them by request id.
 */
class HelperClient extends EventEmitter {
  constructor({ binaryPath, args = [], logger = console, defaultTimeoutMs = DEFAULT_TIMEOUT_MS }) {
    super();
    this.binaryPath = binaryPath;
    this.args = args;
    this.logger = logger;
    this.defaultTimeoutMs = defaultTimeoutMs;
    this.proc = null;
    this.running = false;
    this._buffer = '';
    this._nextId = 1;
    this._pending = new Map();
    this._starting = null;
  }

  async start() {
    if (this.running) return;
    if (this._starting) return this._starting;

    this._starting = new Promise((resolve, reject) => {
      const proc = spawn(this.binaryPath, this.args, {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        env: { ...process.env, TOPMOST_APP_PID: String(process.pid) },
      });
      this.proc = proc;
      this.running = true;
      this._buffer = '';

      let settled = false;
      const failStart = (error) => {
        if (settled) return;
        settled = true;
        this.running = false;
        this.proc = null;
        this._starting = null;
        reject(error);
      };

      proc.once('spawn', () => {
        if (settled) return;
        settled = true;
        this._starting = null;
        resolve();
      });
      proc.once('error', (error) => {
        this.logger.warn?.('[helper] 启动失败:', error.message);
        failStart(error);
        this._failAll(error);
      });
      proc.once('exit', (code, signal) => {
        this.running = false;
        this.proc = null;
        this._starting = null;
        const error = new Error(`原生组件已退出 (code=${code}, signal=${signal || 'none'})`);
        error.code = 'helper_exited';
        this._failAll(error);
        this.emit('exit', { code, signal });
      });

      proc.stdout.setEncoding('utf8');
      proc.stdout.on('data', (chunk) => this._onData(chunk));
      proc.stderr.setEncoding('utf8');
      proc.stderr.on('data', (chunk) => {
        const text = String(chunk).trim();
        if (text) this.logger.warn?.('[helper]', text.slice(0, 2000));
      });
      proc.stdin.on('error', () => {});
    });

    return this._starting;
  }

  _onData(chunk) {
    this._buffer += chunk;
    let newlineIndex = this._buffer.indexOf('\n');
    while (newlineIndex !== -1) {
      const line = this._buffer.slice(0, newlineIndex).trim();
      this._buffer = this._buffer.slice(newlineIndex + 1);
      if (line) this._onLine(line);
      newlineIndex = this._buffer.indexOf('\n');
    }
    if (this._buffer.length > 8 * 1024 * 1024) {
      this.logger.warn?.('[helper] 输出缓冲过大，已重置');
      this._buffer = '';
    }
  }

  _onLine(line) {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      this.logger.warn?.('[helper] 无法解析输出:', line.slice(0, 500));
      return;
    }
    const id = message?.id;
    if (id == null || !this._pending.has(id)) return;
    const entry = this._pending.get(id);
    this._pending.delete(id);
    clearTimeout(entry.timer);
    if (message.ok) {
      entry.resolve(message.result ?? {});
    } else {
      const error = new Error(message?.error?.message || '原生组件返回错误');
      error.code = message?.error?.code || 'helper_error';
      entry.reject(error);
    }
  }

  _failAll(error) {
    for (const [id, entry] of this._pending) {
      this._pending.delete(id);
      clearTimeout(entry.timer);
      entry.reject(error);
    }
  }

  call(cmd, params = {}, { timeoutMs } = {}) {
    if (!this.running || !this.proc) {
      return Promise.reject(Object.assign(new Error('原生组件未运行'), { code: 'helper_not_running' }));
    }
    const id = this._nextId++;
    const timeout = timeoutMs || this.defaultTimeoutMs;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this._pending.delete(id);
        const error = new Error(`原生组件响应超时 (${cmd})`);
        error.code = 'helper_timeout';
        reject(error);
      }, timeout);
      this._pending.set(id, { resolve, reject, timer, cmd });
      try {
        this.proc.stdin.write(`${JSON.stringify({ id, cmd, params })}\n`);
      } catch (error) {
        clearTimeout(timer);
        this._pending.delete(id);
        reject(error);
      }
    });
  }

  stop() {
    if (!this.proc) return;
    try {
      if (this.running) this.proc.stdin.write(`${JSON.stringify({ id: this._nextId++, cmd: 'quit' })}\n`);
    } catch {
      // ignore
    }
    const proc = this.proc;
    setTimeout(() => {
      if (proc && !proc.killed) proc.kill();
    }, 500).unref?.();
    this.running = false;
  }
}

module.exports = { HelperClient };
