'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');

const { WindowService } = require('../src/main/window-service');
const { normalizeWindow } = require('../src/main/window-info');

class FakeStore {
  constructor(rules = [], settings = { pollIntervalMs: 1000 }) {
    this._rules = rules;
    this._settings = settings;
    this._listeners = new Set();
  }
  get settings() {
    return { ...this._settings };
  }
  get rules() {
    return this._rules.map((rule) => ({ ...rule, match: { ...rule.match } }));
  }
  onChange(listener) {
    this._listeners.add(listener);
    return () => this._listeners.delete(listener);
  }
  emitChange() {
    for (const listener of this._listeners) listener({ rules: this._rules, settings: this._settings });
  }
  setRules(rules) {
    this._rules = rules;
    this.emitChange();
  }
}

class FakeAdapter extends EventEmitter {
  constructor(windows) {
    super();
    this.platform = 'win32';
    this.available = true;
    this.windows = windows.map((win) => normalizeWindow(win, 'win32'));
    this.pinCalls = [];
    this.unpinCalls = [];
    this.capabilities = { nativePin: true, overlay: false, notes: [] };
  }
  async init() {}
  async listWindows() {
    return this.windows.map((win) => ({ ...win, rect: { ...win.rect } }));
  }
  async pin(win) {
    this.pinCalls.push(win.id);
    const target = this.windows.find((item) => item.id === win.id);
    if (target) target.pinned = true;
  }
  async unpin(win) {
    this.unpinCalls.push(win.id);
    const target = this.windows.find((item) => item.id === win.id);
    if (target) target.pinned = false;
  }
  async sync() {}
  async dispose() {}
  addWindow(win) {
    this.windows.push(normalizeWindow(win, 'win32'));
  }
}

const baseWindow = {
  id: '1',
  title: '微信 — 产品群',
  app: 'WeChat',
  process: 'WeChat.exe',
  path: 'C:\\WeChat\\WeChat.exe',
  pid: 10,
  rect: { x: 70, y: 80, width: 900, height: 700 },
  pinned: false,
  pinMode: 'native',
};

const rule = (patch = {}) => ({
  id: 'rule-1',
  enabled: true,
  name: '微信',
  note: '',
  match: { app: 'WeChat', title: '', path: '', bundleId: '' },
  createdAt: '2026-01-01T00:00:00.000Z',
  ...patch,
});

async function makeService({ rules = [], windows = [baseWindow] } = {}) {
  const store = new FakeStore(rules);
  const adapter = new FakeAdapter(windows);
  const service = new WindowService({ adapter, store, logger: { warn() {}, debug() {}, log() {} } });
  const snapshots = [];
  service.on('snapshot', (snapshot) => snapshots.push(snapshot));
  await service.start();
  return { store, adapter, service, snapshots };
}

test('normalizeWindow produces stable keys and defaults', () => {
  const win = normalizeWindow({ id: 12, pid: 34, app: 'Chrome' }, 'linux');
  assert.equal(win.key, '34:12');
  assert.equal(win.app, 'Chrome');
  assert.equal(win.pinMode, 'native');
  assert.deepEqual(win.rect, { x: 0, y: 0, width: 0, height: 0 });
});

test('auto-pins windows matched by an enabled rule on startup', async () => {
  const { service, adapter } = await makeService({ rules: [rule()] });
  assert.deepEqual(adapter.pinCalls, ['1']);
  const snapshot = service.snapshot();
  assert.equal(snapshot.windows[0].pinned, true);
  assert.equal(snapshot.stats.autoPinned, 1);
  await service.stop();
});

test('does not pin when rule is disabled or does not match', async () => {
  const { service, adapter } = await makeService({
    rules: [rule({ enabled: false })],
  });
  assert.deepEqual(adapter.pinCalls, []);

  const second = await makeService({ rules: [rule({ match: { app: 'Slack', title: '', path: '', bundleId: '' } })] });
  assert.deepEqual(second.adapter.pinCalls, []);
  await service.stop();
  await second.service.stop();
});

test('pins newly appearing windows and unpins when rule is removed', async () => {
  const { store, adapter, service } = await makeService({ rules: [rule()] });
  adapter.windows[0].pinned = false;
  const newWindow = { ...baseWindow, id: '2', pid: 11, title: '微信 — 家人群' };
  adapter.addWindow(newWindow);
  await service.refresh('test');
  assert.ok(adapter.pinCalls.includes('2'));

  store.setRules([]);
  await service.refresh('rules-changed');
  assert.ok(adapter.unpinCalls.includes('1'));
  assert.ok(adapter.unpinCalls.includes('2'));
  assert.equal(service.snapshot().stats.pinned, 0);
  await service.stop();
});

test('manual unpin suppresses auto-pin until window disappears', async () => {
  const { adapter, service } = await makeService({ rules: [rule()] });
  assert.equal(service.snapshot().stats.pinned, 1);

  await service.unpinWindow('1');
  assert.equal(service.snapshot().stats.pinned, 0);

  await service.refresh('poll');
  assert.equal(service.snapshot().stats.pinned, 0, 'rule must not immediately re-pin');

  // window closes and reopens with a new id: rules may pin it again
  adapter.windows = [];
  await service.refresh('poll');
  adapter.addWindow({ ...baseWindow, id: '3' });
  await service.refresh('poll');
  const pinned = service.snapshot().windows.find((win) => win.id === '3');
  assert.equal(pinned.pinned, true);
  await service.stop();
});

test('manual pin overrides suppression', async () => {
  const { adapter, service } = await makeService({ rules: [rule()] });
  await service.unpinWindow('1');
  await service.refresh('poll');
  await service.pinWindow('1');
  assert.equal(service.snapshot().stats.pinned, 1);
  assert.ok(adapter.pinCalls.length >= 2);
  await service.stop();
});

test('reports adapter errors in snapshot error field', async () => {
  const store = new FakeStore([], { pollIntervalMs: 1000 });
  const adapter = new FakeAdapter([]);
  adapter.listWindows = async () => {
    const error = new Error('Wayland 不支持');
    error.code = 'wayland_unsupported';
    throw error;
  };
  const service = new WindowService({ adapter, store, logger: { warn() {}, debug() {}, log() {} } });
  await service.start();
  const snapshot = service.snapshot();
  assert.equal(snapshot.error.code, 'wayland_unsupported');
  await service.stop();
});
