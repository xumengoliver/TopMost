'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { WindowIconCache, isUsableIcon } = require('../src/main/icon-cache');

const ICON = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lK3fWQAAAABJRU5ErkJggg==';

function win(id = '1', pid = 10) {
  return { id, pid, key: `${pid}:${id}`, platform: 'linux' };
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test('isUsableIcon only accepts png data URLs', () => {
  assert.equal(isUsableIcon(ICON), true);
  assert.equal(isUsableIcon(''), false);
  assert.equal(isUsableIcon(null), false);
  assert.equal(isUsableIcon('https://example.com/a.png'), false);
});

test('fetches each window icon once and caches it', async () => {
  let calls = 0;
  let updates = 0;
  const cache = new WindowIconCache({
    fetchIcon: async () => {
      calls++;
      return ICON;
    },
    onUpdate: () => updates++,
  });
  const windows = [win('1'), win('1')];
  cache.ensure(windows);
  cache.ensure(windows);
  assert.equal(calls, 1);
  await wait(20);
  assert.equal(cache.get(win('1')), ICON);
  cache.ensure(windows);
  assert.equal(calls, 1);
  await wait(160);
  assert.equal(updates, 1);
  cache.dispose();
});

test('macOS caches icons per process instead of per window', async () => {
  let calls = 0;
  const cache = new WindowIconCache({
    fetchIcon: async () => {
      calls++;
      return ICON;
    },
  });
  const macA = { ...win('1', 42), platform: 'darwin' };
  const macB = { ...win('2', 42), platform: 'darwin' };
  cache.ensure([macA, macB]);
  await wait(20);
  assert.equal(calls, 1);
  assert.equal(cache.get(macA), ICON);
  assert.equal(cache.get(macB), ICON);
});

test('failed icon fetch falls back to null without throwing', async () => {
  const cache = new WindowIconCache({
    fetchIcon: async () => {
      throw new Error('no icon');
    },
    logger: { debug() {}, warn() {} },
  });
  cache.ensure([win()]);
  await wait(20);
  assert.equal(cache.get(win()), null);
  cache.dispose();
});

test('invalid icon payload is treated as unavailable', async () => {
  const cache = new WindowIconCache({ fetchIcon: async () => 'not-an-icon' });
  cache.ensure([win()]);
  await wait(20);
  assert.equal(cache.get(win()), null);
  cache.dispose();
});

test('prunes oldest entries when over capacity', async () => {
  let index = 0;
  const cache = new WindowIconCache({
    fetchIcon: async () => ICON,
    maxEntries: 2,
  });
  for (let i = 0; i < 4; i++) cache.ensure([win(String(++index))]);
  await wait(30);
  assert.ok(cache.cache.size <= 2);
  cache.dispose();
});
