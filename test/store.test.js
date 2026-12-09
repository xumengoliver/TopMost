'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const { ConfigStore, clampPollInterval } = require('../src/main/store');

async function makeStore() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'topmost-store-'));
  const store = new ConfigStore(path.join(dir, 'config.json'), { logger: { warn() {} } });
  await store.load();
  return { store, dir };
}

test('creates defaults when config is missing', async () => {
  const { store } = await makeStore();
  assert.deepEqual(store.rules, []);
  assert.equal(store.settings.pollIntervalMs, 2000);
  assert.equal(store.settings.theme, 'system');
});

test('adds, updates, reorders and removes rules', async () => {
  const { store } = await makeStore();
  const a = await store.addRule({ name: 'A', match: { app: 'WeChat' } });
  const b = await store.addRule({ name: 'B', match: { title: 'YouTube' } });
  assert.match(a.id, /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-/);

  const updated = await store.updateRule(a.id, { name: 'A2', match: { title: '微信' } });
  assert.equal(updated.name, 'A2');
  assert.equal(updated.match.app, 'WeChat');
  assert.equal(updated.match.title, '微信');

  const reordered = await store.reorderRules([b.id, a.id]);
  assert.deepEqual(reordered.map((rule) => rule.id), [b.id, a.id]);

  await store.removeRule(a.id);
  assert.deepEqual(store.rules.map((rule) => rule.id), [b.id]);
});

test('invalid rule is rejected', async () => {
  const { store } = await makeStore();
  await assert.rejects(() => store.addRule({ name: 'x', match: {} }), /匹配条件/);
});

test('persists rules across reloads and keeps createdAt in UTC ISO', async () => {
  const { store, dir } = await makeStore();
  const rule = await store.addRule({ name: '持久化', match: { app: 'Chrome' } });
  assert.equal(new Date(rule.createdAt).toISOString(), rule.createdAt);

  const reloaded = new ConfigStore(path.join(dir, 'config.json'), { logger: { warn() {} } });
  await reloaded.load();
  assert.equal(reloaded.rules.length, 1);
  assert.equal(reloaded.rules[0].name, '持久化');
});

test('settings are sanitized and clamped', async () => {
  const { store } = await makeStore();
  assert.equal(clampPollInterval(10), 1000);
  assert.equal(clampPollInterval(99999), 10000);
  const settings = await store.updateSettings({
    pollIntervalMs: 50,
    theme: 'neon',
    closeToTray: 0,
    unknown: 'ignored',
  });
  assert.equal(settings.pollIntervalMs, 1000);
  assert.equal(settings.theme, 'system');
  assert.equal(settings.closeToTray, false);
  assert.equal('unknown' in settings, false);
});

test('sanitizes corrupt rules loaded from disk', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'topmost-store-'));
  const file = path.join(dir, 'config.json');
  await fs.writeFile(file, JSON.stringify({
    version: 1,
    rules: [
      { id: 'x', match: {} },
      { id: 'y', match: { app: 'Slack' } },
      { nope: true },
    ],
    settings: { pollIntervalMs: 4000 },
  }));
  const store = new ConfigStore(file, { logger: { warn() {} } });
  await store.load();
  assert.equal(store.rules.length, 1);
  assert.equal(store.rules[0].match.app, 'Slack');
  assert.equal(store.settings.pollIntervalMs, 4000);
});
