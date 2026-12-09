'use strict';

const { execFile } = require('node:child_process');

/**
 * Thin wrapper around the macOS Swift helper (one-shot CLI, JSON on stdout).
 */
function createSwiftHelper(binaryPath, { logger = console, timeoutMs = 5000 } = {}) {
  const cache = { permissions: null, permissionsAt: 0 };

  function run(args, { timeout = timeoutMs } = {}) {
    return new Promise((resolve, reject) => {
      execFile(binaryPath, args, { timeout, maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
        const text = String(stdout || '').trim();
        if (stderr) logger.warn?.('[mac-helper]', String(stderr).trim().slice(0, 1000));
        let payload = null;
        if (text) {
          try {
            payload = JSON.parse(text.split('\n').filter(Boolean).pop());
          } catch {
            payload = null;
          }
        }
        if (payload && payload.ok === false) {
          const err = new Error(payload?.error?.message || 'macOS 原生组件返回错误');
          err.code = payload?.error?.code || 'mac_helper_error';
          return reject(err);
        }
        if (error) {
          if (error.code === 'ENOENT') {
            const err = new Error('macOS 原生组件缺失，请先运行 npm run build:native');
            err.code = 'helper_missing';
            return reject(err);
          }
          if (error.killed) {
            const err = new Error('macOS 原生组件响应超时');
            err.code = 'helper_timeout';
            return reject(err);
          }
          const err = new Error(`macOS 原生组件执行失败：${error.message}`);
          err.code = 'helper_failed';
          return reject(err);
        }
        if (!payload) {
          const err = new Error('macOS 原生组件输出无法解析');
          err.code = 'helper_bad_output';
          return reject(err);
        }
        resolve(payload);
      });
    });
  }

  return {
    binaryPath,
    run,
    async listWindows({ excludePid = process.pid } = {}) {
      const payload = await run(['list', `--exclude-pid=${excludePid}`]);
      return Array.isArray(payload.windows) ? payload.windows : [];
    },
    async permissions({ fresh = false } = {}) {
      const now = Date.now();
      if (!fresh && cache.permissions && now - cache.permissionsAt < 5000) {
        return cache.permissions;
      }
      const payload = await run(['permissions']);
      cache.permissions = {
        screenRecording: payload.screenRecording === true,
        accessibility: payload.accessibility === true,
      };
      cache.permissionsAt = now;
      return cache.permissions;
    },
    async requestScreenCapture() {
      const payload = await run(['request-screen-capture'], { timeout: 15000 });
      cache.permissions = null;
      return payload;
    },
    async requestAccessibility() {
      const payload = await run(['request-accessibility'], { timeout: 15000 });
      cache.permissions = null;
      return payload;
    },
    async icon({ pid, size = 64 } = {}) {
      return run(['icon', `--pid=${pid}`, `--size=${size}`], { timeout: 3000 });
    },
    async version() {
      return run(['version']);
    },
  };
}

module.exports = { createSwiftHelper };
