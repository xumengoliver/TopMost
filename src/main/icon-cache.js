'use strict';

const DEFAULT_MAX_ENTRIES = 300;
const RETRY_AFTER_MS = 60_000;
const MAX_ICON_BYTES = 512 * 1024;
const ICON_PREFIX = 'data:image/png;base64,';

function isUsableIcon(icon) {
  return typeof icon === 'string' && icon.startsWith(ICON_PREFIX) && icon.length <= MAX_ICON_BYTES;
}

/**
 * Caches real application/window icons as data URLs.
 *
 * Icons are fetched asynchronously the first time a window (or app on macOS)
 * appears, so polling never blocks on icon extraction. The service re-emits a
 * snapshot when new icons become available.
 */
class WindowIconCache {
  constructor({ fetchIcon, logger = console, maxEntries = DEFAULT_MAX_ENTRIES, onUpdate = null } = {}) {
    this.fetchIcon = fetchIcon;
    this.logger = logger;
    this.maxEntries = maxEntries;
    this.onUpdate = onUpdate;
    this.cache = new Map(); // key -> { icon|null, at, failed }
    this.inflight = new Map(); // key -> Promise
    this._updateTimer = null;
  }

  keyFor(win) {
    if (win?.platform === 'darwin') return `pid:${win.pid}`;
    return `win:${win.pid}:${win.id}`;
  }

  get(win) {
    const entry = this.cache.get(this.keyFor(win));
    return entry?.icon || null;
  }

  _scheduleUpdate() {
    if (!this.onUpdate || this._updateTimer) return;
    this._updateTimer = setTimeout(() => {
      this._updateTimer = null;
      try {
        this.onUpdate();
      } catch (error) {
        this.logger.warn?.('[icons] update listener failed:', error.message);
      }
    }, 120);
    this._updateTimer.unref?.();
  }

  ensure(windows) {
    if (typeof this.fetchIcon !== 'function' || !Array.isArray(windows)) return;
    for (const win of windows) {
      if (!win || win.pid == null || win.id == null) continue;
      const key = this.keyFor(win);
      if (this.inflight.has(key)) continue;
      const cached = this.cache.get(key);
      if (cached) {
        // Keep successful icons forever (session lifetime); retry failures later.
        if (!cached.failed || Date.now() - cached.at < RETRY_AFTER_MS) continue;
      }

      let task;
      try {
        task = Promise.resolve(this.fetchIcon(win));
      } catch (error) {
        task = Promise.reject(error);
      }
      this.inflight.set(key, task);
      task
        .then((icon) => {
          if (isUsableIcon(icon)) {
            this.cache.set(key, { icon, at: Date.now(), failed: false });
          } else {
            this.cache.set(key, { icon: null, at: Date.now(), failed: true });
          }
          this._prune();
          this._scheduleUpdate();
        })
        .catch((error) => {
          this.cache.set(key, { icon: null, at: Date.now(), failed: true });
          this.logger.debug?.('[icons] fetch failed:', error?.message || error);
        })
        .finally(() => {
          this.inflight.delete(key);
        });
    }
  }

  _prune() {
    if (this.cache.size <= this.maxEntries) return;
    const overflow = this.cache.size - this.maxEntries;
    let removed = 0;
    for (const key of this.cache.keys()) {
      this.cache.delete(key);
      if (++removed >= overflow) break;
    }
  }

  dispose() {
    if (this._updateTimer) clearTimeout(this._updateTimer);
    this._updateTimer = null;
    this.cache.clear();
    this.inflight.clear();
  }
}

module.exports = { WindowIconCache, isUsableIcon, ICON_PREFIX };
