'use strict';

/**
 * Rule matching is pure so it can be unit-tested without Electron.
 *
 * A rule matches a window when every non-empty matcher is satisfied:
 *   - app:      substring of window app name or process name (case-insensitive)
 *   - title:    substring of window title
 *   - path:     substring of executable path (Windows / Linux)
 *   - bundleId: substring of macOS bundle identifier
 *
 * An empty matcher set never matches (prevents accidental "pin everything").
 */

const MATCH_KEYS = ['app', 'title', 'path', 'bundleId'];
const MAX_MATCHER_LENGTH = 260;
const MAX_NAME_LENGTH = 120;
const MAX_NOTE_LENGTH = 500;

function asString(value) {
  return typeof value === 'string' ? value : '';
}

function fold(value) {
  return asString(value).trim().toLocaleLowerCase();
}

function normalizeMatch(input) {
  const match = {};
  for (const key of MATCH_KEYS) {
    match[key] = asString(input?.[key]).trim().slice(0, MAX_MATCHER_LENGTH);
  }
  return match;
}

function matchRule(rule, win) {
  if (!rule || rule.enabled === false || !win) return false;
  const match = normalizeMatch(rule.match);
  if (!MATCH_KEYS.some((key) => match[key])) return false;

  if (match.app) {
    const appText = [win.app, win.process, win.path].map(fold).join('\n');
    if (!appText.includes(fold(match.app))) return false;
  }
  if (match.title) {
    if (!fold(win.title).includes(fold(match.title))) return false;
  }
  if (match.path) {
    if (!fold(win.path).includes(fold(match.path))) return false;
  }
  if (match.bundleId) {
    if (!fold(win.bundleId).includes(fold(match.bundleId))) return false;
  }
  return true;
}

function validateRuleInput(input) {
  const errors = [];
  if (!input || typeof input !== 'object') {
    return { errors: ['无效的规则数据'], value: null };
  }

  const name = asString(input.name).trim().slice(0, MAX_NAME_LENGTH);
  const note = asString(input.note).trim().slice(0, MAX_NOTE_LENGTH);
  const match = normalizeMatch(input.match);

  if (!MATCH_KEYS.some((key) => match[key])) {
    errors.push('至少需要填写一个匹配条件（应用、窗口标题、路径或 Bundle ID）');
  }
  if (match.app && match.app.length > 200) {
    errors.push('应用名过长');
  }

  return {
    errors,
    value: {
      name,
      note,
      match,
      enabled: input.enabled !== false,
    },
  };
}

/** Display label used by the UI and tray notifications. */
function describeRule(rule) {
  if (!rule) return '';
  if (rule.name) return rule.name;
  const match = normalizeMatch(rule.match);
  const parts = [];
  if (match.app) parts.push(`应用 ${match.app}`);
  if (match.title) parts.push(`标题 ${match.title}`);
  if (match.path) parts.push(`路径 ${match.path}`);
  if (match.bundleId) parts.push(`Bundle ${match.bundleId}`);
  return parts.join(' · ') || '未命名规则';
}

/** Stable session key for a window across refreshes. */
function windowKey(win) {
  if (!win) return '';
  return `${win.pid ?? '0'}:${win.id ?? ''}`;
}

module.exports = {
  MATCH_KEYS,
  MAX_MATCHER_LENGTH,
  normalizeMatch,
  matchRule,
  validateRuleInput,
  describeRule,
  windowKey,
};
