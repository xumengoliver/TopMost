'use strict';

/**
 * Uniform window object consumed by the UI, the rule engine and pinning.
 */
function toFiniteNumber(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function normalizeRect(rect) {
  return {
    x: Math.round(toFiniteNumber(rect?.x)),
    y: Math.round(toFiniteNumber(rect?.y)),
    width: Math.max(0, Math.round(toFiniteNumber(rect?.width))),
    height: Math.max(0, Math.round(toFiniteNumber(rect?.height))),
  };
}

function cleanText(value, max = 400) {
  return typeof value === 'string' ? value.replace(/\u0000/g, '').trim().slice(0, max) : '';
}

function normalizeWindow(raw, platform = process.platform) {
  const id = raw?.id == null ? '' : String(raw.id);
  const pid = Math.trunc(toFiniteNumber(raw?.pid));
  const title = cleanText(raw?.title);
  const processName = cleanText(raw?.process, 260);
  const app = cleanText(raw?.app, 260) || cleanText(processName, 260) || '未知应用';
  const pinMode = raw?.pinMode === 'overlay' ? 'overlay' : 'native';

  return {
    id,
    key: `${pid}:${id}`,
    title,
    app,
    process: processName,
    path: cleanText(raw?.path, 1024),
    bundleId: cleanText(raw?.bundleId, 260),
    pid,
    rect: normalizeRect(raw?.rect),
    pinned: Boolean(raw?.pinned),
    pinMode,
    platform,
  };
}

function displayTitle(win) {
  return win?.title || `窗口 #${win?.id ?? '?'}`;
}

module.exports = { normalizeWindow, normalizeRect, displayTitle };
