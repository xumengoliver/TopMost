'use strict';

const { EventEmitter } = require('node:events');
const { matchRule, windowKey } = require('./rules');
const { WindowIconCache } = require('./icon-cache');

const RETRY_INIT_MS = 10000;

/**
 * Owns the window list cache and the auto-pin reconciliation loop.
 *
 * Reconciliation:
 *  1. list windows from the platform adapter
 *  2. pin every unpinned window matched by an enabled rule
 *  3. unpin auto-pinned windows that no longer match any rule
 *  4. tell the adapter to sync platform-specific state (macOS overlays)
 *  5. broadcast a snapshot to the UI
 */
class WindowService extends EventEmitter {
  constructor({ adapter, store, logger = console, notify = null }) {
    super();
    this.adapter = adapter;
    this.store = store;
    this.logger = logger;
    this.notify = notify;
    this.windows = [];
    this.lastUpdatedAt = null;
    this.lastError = null;
    this.starting = false;
    this.started = false;
    this.timer = null;
    this.refreshChain = Promise.resolve();
    this.autoPinned = new Map(); // windowKey -> { ruleId, ruleName }
    this.manualPinned = new Set();
    this.suppressed = new Set();
    this.pinInFlight = new Set();
    this._lastInitAttempt = 0;
    this._initError = null;
    this.iconCache = new WindowIconCache({
      fetchIcon: (win) => (typeof adapter.getWindowIcon === 'function' ? adapter.getWindowIcon(win) : null),
      logger,
      onUpdate: () => this._emitIconUpdate(),
    });
  }

  _emitIconUpdate() {
    if (!this.started) return;
    this.emit('snapshot', this.snapshot());
  }

  get intervalMs() {
    return this.store.settings.pollIntervalMs;
  }

  async start() {
    if (this.started) return;
    this.started = true;
    await this._ensureAdapter();
    await this.refresh('startup');
    this._armTimer();
    this._rulesSignature = JSON.stringify(this.store.rules);
    this._unsubscribeStore = this.store.onChange((data) => {
      this._armTimer();
      const signature = JSON.stringify(this.store.rules);
      if (signature !== this._rulesSignature) {
        // Rules changed (added/edited/removed/reordered): re-evaluate every
        // window, including windows the user explicitly unpinned earlier.
        this._rulesSignature = signature;
        this.suppressed.clear();
      }
      this.refresh('rules-changed').catch((error) => this.logger.warn?.('[service]', error.message));
    });
    if (typeof this.adapter.on === 'function') {
      this.adapter.on('changed', () => {
        this.refresh('adapter-changed').catch((error) => this.logger.warn?.('[service]', error.message));
      });
      this.adapter.on('overlay-closed-by-user', ({ targetId } = {}) => {
        const win = this.windows.find((item) => String(item.id) === String(targetId));
        if (win) {
          // The user closed the mirror window on purpose: do not immediately
          // recreate it from the matching auto-pin rule.
          this.suppressed.add(win.key);
          this.manualPinned.delete(win.key);
          this.autoPinned.delete(win.key);
        }
        this.refresh('overlay-user-closed').catch((error) => this.logger.warn?.('[service]', error.message));
      });
    }
  }

  _armTimer() {
    if (this.timer) clearInterval(this.timer);
    const interval = Math.max(1000, Number(this.intervalMs) || 2000);
    this.timer = setInterval(() => {
      this.refresh('poll').catch((error) => this.logger.warn?.('[service] poll:', error.message));
    }, interval);
    this.timer.unref?.();
  }

  async _ensureAdapter() {
    try {
      await this.adapter.init?.();
      this._initError = null;
      return true;
    } catch (error) {
      this._initError = error;
      this._lastInitAttempt = Date.now();
      this.logger.warn?.('[service] adapter init failed:', error.message);
      this.emit('snapshot', this.snapshot());
      return false;
    }
  }

  snapshot() {
    const pinnedWindows = this.windows.filter((win) => win.pinned);
    const autoPinnedCount = [...this.autoPinned.keys()].filter((key) =>
      this.windows.some((win) => win.key === key),
    ).length;
    const windows = this.windows.map((win) => ({ ...win, icon: this.iconCache.get(win) }));
    return {
      platform: this.adapter.platform,
      windows,
      stats: {
        total: this.windows.length,
        pinned: pinnedWindows.length,
        autoPinned: autoPinnedCount,
        rules: this.store.rules.filter((rule) => rule.enabled).length,
      },
      capabilities: this.adapter.capabilities,
      lastUpdatedAt: this.lastUpdatedAt,
      error: this.lastError
        ? { code: this.lastError.code || 'error', message: this.lastError.message || String(this.lastError) }
        : null,
    };
  }

  async refresh(reason = 'manual') {
    if (!this.started) return this.snapshot();
    this.refreshChain = this.refreshChain
      .catch(() => {})
      .then(() => this._refreshNow(reason));
    return this.refreshChain;
  }

  async _refreshNow(reason) {
    // Retry adapter init periodically if the first attempt failed (helper missing etc).
    if (!this.adapter.available && Date.now() - this._lastInitAttempt > RETRY_INIT_MS) {
      await this._ensureAdapter();
    }

    let windows;
    try {
      windows = await this.adapter.listWindows();
      this.lastError = null;
    } catch (error) {
      this.lastError = error;
      this.logger.warn?.(`[service] listWindows (${reason}) failed:`, error.message);
      this.emit('snapshot', this.snapshot());
      return this.snapshot();
    }

    this.windows = windows;
    this.lastUpdatedAt = new Date().toISOString();
    try {
      this.iconCache.ensure(windows);
    } catch (error) {
      this.logger.warn?.('[service] icon ensure failed:', error.message);
    }

    const byKey = new Map(windows.map((win) => [win.key, win]));
    for (const key of this.autoPinned.keys()) if (!byKey.has(key)) this.autoPinned.delete(key);
    for (const key of this.manualPinned) if (!byKey.has(key)) this.manualPinned.delete(key);
    for (const key of this.suppressed) if (!byKey.has(key)) this.suppressed.delete(key);

    const matched = new Map();
    const enabledRules = this.store.rules.filter((rule) => rule.enabled);
    for (const rule of enabledRules) {
      for (const win of windows) {
        if (matched.has(win.key) || this.suppressed.has(win.key)) continue;
        if (matchRule(rule, win)) matched.set(win.key, { rule, win });
      }
    }

    // 1) pin new matches
    for (const [key, { rule, win }] of matched) {
      if (win.pinned || this.pinInFlight.has(key)) {
        if (!this.autoPinned.has(key) && !this.manualPinned.has(key)) {
          this.autoPinned.set(key, { ruleId: rule.id, ruleName: rule.name });
        }
        continue;
      }
      this.pinInFlight.add(key);
      try {
        await this.adapter.pin(win);
        win.pinned = true;
        this.autoPinned.set(key, { ruleId: rule.id, ruleName: rule.name });
        if (this.store.settings.notifyOnAutoPin) {
          this.notify?.('auto-pin', {
            title: '已自动置顶',
            body: `${win.app} — ${win.title || `窗口 #${win.id}`}`,
          });
        }
      } catch (error) {
        this.logger.warn?.('[service] auto pin failed:', error.message);
        this.lastError = error;
      } finally {
        this.pinInFlight.delete(key);
      }
    }

    // 2) unpin auto-pinned windows that no longer match a rule
    for (const [key, meta] of [...this.autoPinned]) {
      if (matched.has(key) || this.manualPinned.has(key)) continue;
      const win = byKey.get(key);
      if (!win) {
        this.autoPinned.delete(key);
        continue;
      }
      if (win.pinned) {
        try {
          await this.adapter.unpin(win);
          win.pinned = false;
        } catch (error) {
          this.logger.warn?.('[service] auto unpin failed:', error.message);
          this.lastError = error;
          continue;
        }
      }
      this.autoPinned.delete(key);
      this.logger.debug?.(`[service] auto unpinned ${key} (${meta.ruleName || meta.ruleId})`);
    }

    try {
      await this.adapter.sync?.(windows);
    } catch (error) {
      this.logger.warn?.('[service] sync failed:', error.message);
    }

    this.emit('snapshot', this.snapshot());
    return this.snapshot();
  }

  _keyForWindowId(id) {
    return this.windows.find((win) => win.id === id)?.key || null;
  }

  async pinWindow(id) {
    const win = this.windows.find((item) => item.id === id);
    if (!win) throw Object.assign(new Error('窗口已不存在，请刷新列表'), { code: 'window_not_found' });
    this.suppressed.delete(win.key);
    await this.adapter.pin(win);
    this.manualPinned.add(win.key);
    this.autoPinned.delete(win.key);
    win.pinned = true;
    await this.refresh('manual-pin');
    return this.snapshot();
  }

  async unpinWindow(id) {
    const win = this.windows.find((item) => item.id === id);
    if (!win) throw Object.assign(new Error('窗口已不存在，请刷新列表'), { code: 'window_not_found' });
    await this.adapter.unpin(win);
    this.manualPinned.delete(win.key);
    this.autoPinned.delete(win.key);
    this.suppressed.add(win.key);
    win.pinned = false;
    await this.refresh('manual-unpin');
    return this.snapshot();
  }

  async unpinAll() {
    const targets = this.windows.filter((win) => win.pinned);
    for (const win of targets) {
      try {
        await this.adapter.unpin(win);
        win.pinned = false;
        this.manualPinned.delete(win.key);
        this.autoPinned.delete(win.key);
        this.suppressed.add(win.key);
      } catch (error) {
        this.logger.warn?.('[service] unpin all failed:', error.message);
      }
    }
    await this.refresh('unpin-all');
    return this.snapshot();
  }

  /** Pin every currently unpinned window (used by "全部置顶" in the UI). */
  /** Pin the topmost non-pinned ordinary window (list order is front-to-back). */
  async pinForegroundWindow() {
    const win = this.windows.find((item) => !item.pinned) || null;
    if (!win) throw Object.assign(new Error('没有可置顶的窗口'), { code: 'window_not_found' });
    await this.pinWindow(win.id);
    return win;
  }

  async pinAll() {
    for (const win of this.windows) {
      if (win.pinned) continue;
      try {
        await this.adapter.pin(win);
        this.manualPinned.add(win.key);
        win.pinned = true;
      } catch (error) {
        this.logger.warn?.('[service] pin all failed:', error.message);
      }
    }
    await this.refresh('pin-all');
    return this.snapshot();
  }

  clearSuppressed() {
    this.suppressed.clear();
  }

  async stop() {
    this.started = false;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this._unsubscribeStore?.();
    this.iconCache.dispose();
    await this.adapter.dispose?.();
  }
}

module.exports = { WindowService };
