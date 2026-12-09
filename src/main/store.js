'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { uuidv7 } = require('./util/uuid');
const { validateRuleInput, normalizeMatch, describeRule } = require('./rules');

const CONFIG_VERSION = 1;
const POLL_MIN = 1000;
const POLL_MAX = 10000;

const DEFAULT_SETTINGS = Object.freeze({
  pollIntervalMs: 2000,
  closeToTray: true,
  launchAtLogin: false,
  theme: 'system',
  notifyOnAutoPin: false,
});

const THEMES = new Set(['system', 'light', 'dark']);

function defaults() {
  return { version: CONFIG_VERSION, rules: [], settings: { ...DEFAULT_SETTINGS } };
}

function clampPollInterval(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return DEFAULT_SETTINGS.pollIntervalMs;
  return Math.min(POLL_MAX, Math.max(POLL_MIN, Math.round(number)));
}

function sanitizeSettings(input, base = DEFAULT_SETTINGS) {
  const settings = { ...base };
  if (!input || typeof input !== 'object') return settings;
  if ('pollIntervalMs' in input) settings.pollIntervalMs = clampPollInterval(input.pollIntervalMs);
  if ('closeToTray' in input) settings.closeToTray = Boolean(input.closeToTray);
  if ('launchAtLogin' in input) settings.launchAtLogin = Boolean(input.launchAtLogin);
  if ('notifyOnAutoPin' in input) settings.notifyOnAutoPin = Boolean(input.notifyOnAutoPin);
  if ('theme' in input && THEMES.has(input.theme)) settings.theme = input.theme;
  return settings;
}

function sanitizeRule(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id) return null;
  const checked = validateRuleInput(raw);
  if (checked.errors.length) return null;
  const createdAt = typeof raw.createdAt === 'string' && !Number.isNaN(Date.parse(raw.createdAt))
    ? new Date(raw.createdAt).toISOString()
    : new Date().toISOString();
  return {
    id: raw.id,
    enabled: checked.value.enabled,
    name: checked.value.name,
    note: checked.value.note,
    match: checked.value.match,
    createdAt,
  };
}

/**
 * JSON configuration store with atomic writes.
 * Config lives in Electron's userData directory.
 */
class ConfigStore {
  constructor(filePath, { logger = console } = {}) {
    this.filePath = filePath;
    this.logger = logger;
    this.data = defaults();
    this._listeners = new Set();
    this._saving = Promise.resolve();
  }

  async load() {
    try {
      const text = await fs.readFile(this.filePath, 'utf8');
      const parsed = JSON.parse(text);
      this.data = this._sanitize(parsed);
    } catch (error) {
      if (error.code !== 'ENOENT') {
        this.logger.warn?.('[store] 读取配置失败，使用默认配置:', error.message);
      }
      this.data = defaults();
      await this.save();
    }
    return this.data;
  }

  _sanitize(parsed) {
    const result = defaults();
    if (!parsed || typeof parsed !== 'object') return result;
    if (Array.isArray(parsed.rules)) {
      result.rules = parsed.rules.map(sanitizeRule).filter(Boolean).slice(0, 200);
    }
    result.settings = sanitizeSettings(parsed.settings, DEFAULT_SETTINGS);
    return result;
  }

  onChange(listener) {
    this._listeners.add(listener);
    return () => this._listeners.delete(listener);
  }

  _emit() {
    for (const listener of this._listeners) {
      try {
        listener(this.data);
      } catch (error) {
        this.logger.warn?.('[store] listener error:', error.message);
      }
    }
  }

  get settings() {
    return { ...this.data.settings };
  }

  get rules() {
    return this.data.rules.map((rule) => ({ ...rule, match: { ...rule.match } }));
  }

  async save() {
    const payload = `${JSON.stringify(this.data, null, 2)}\n`;
    const dir = path.dirname(this.filePath);
    const temp = path.join(dir, `.${path.basename(this.filePath)}.${process.pid}.${Date.now()}.tmp`);
    this._saving = this._saving.then(async () => {
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(temp, payload, 'utf8');
      await fs.rename(temp, this.filePath);
    });
    try {
      await this._saving;
    } finally {
      this._saving = Promise.resolve();
    }
    this._emit();
    return this.data;
  }

  async updateSettings(patch) {
    this.data.settings = sanitizeSettings(patch, this.data.settings);
    await this.save();
    return this.settings;
  }

  async addRule(input) {
    const checked = validateRuleInput(input);
    if (checked.errors.length) {
      const error = new Error(checked.errors.join('；'));
      error.code = 'invalid_rule';
      throw error;
    }
    const rule = {
      id: uuidv7(),
      enabled: checked.value.enabled,
      name: checked.value.name || '',
      note: checked.value.note,
      match: checked.value.match,
      createdAt: new Date().toISOString(),
    };
    this.data.rules.push(rule);
    await this.save();
    return { ...rule, match: { ...rule.match } };
  }

  async updateRule(id, patch) {
    const index = this.data.rules.findIndex((rule) => rule.id === id);
    if (index === -1) throw new Error('规则不存在');
    const current = this.data.rules[index];
    const merged = {
      ...current,
      ...patch,
      match: normalizeMatch({ ...current.match, ...(patch?.match || {}) }),
    };
    const checked = validateRuleInput(merged);
    if (checked.errors.length) {
      const error = new Error(checked.errors.join('；'));
      error.code = 'invalid_rule';
      throw error;
    }
    const updated = {
      id: current.id,
      enabled: typeof patch?.enabled === 'boolean' ? patch.enabled : current.enabled,
      name: checked.value.name,
      note: checked.value.note,
      match: checked.value.match,
      createdAt: current.createdAt,
    };
    this.data.rules[index] = updated;
    await this.save();
    return { ...updated, match: { ...updated.match } };
  }

  async removeRule(id) {
    const before = this.data.rules.length;
    this.data.rules = this.data.rules.filter((rule) => rule.id !== id);
    if (this.data.rules.length === before) throw new Error('规则不存在');
    await this.save();
    return true;
  }

  async setRuleEnabled(id, enabled) {
    return this.updateRule(id, { enabled: Boolean(enabled) });
  }

  async reorderRules(ids) {
    if (!Array.isArray(ids)) throw new Error('无效的排序数据');
    const byId = new Map(this.data.rules.map((rule) => [rule.id, rule]));
    const ordered = [];
    for (const id of ids) {
      const rule = byId.get(id);
      if (rule) {
        ordered.push(rule);
        byId.delete(id);
      }
    }
    for (const rule of this.data.rules) {
      if (byId.has(rule.id)) ordered.push(rule);
    }
    this.data.rules = ordered;
    await this.save();
    return this.rules;
  }

  async reset() {
    this.data = defaults();
    await this.save();
    return this.data;
  }

  describeRule(rule) {
    return describeRule(rule);
  }
}

module.exports = {
  ConfigStore,
  DEFAULT_SETTINGS,
  CONFIG_VERSION,
  defaults,
  sanitizeSettings,
  clampPollInterval,
};
