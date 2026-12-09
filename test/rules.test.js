'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  matchRule,
  normalizeMatch,
  validateRuleInput,
  describeRule,
  windowKey,
} = require('../src/main/rules');

const win = {
  id: '100',
  title: '微信 — 产品群',
  app: 'WeChat',
  process: 'WeChat.exe',
  path: 'C:\\Program Files\\Tencent\\WeChat\\WeChat.exe',
  bundleId: '',
  pid: 42,
};

test('empty matcher never matches', () => {
  assert.equal(matchRule({ enabled: true, match: {} }, win), false);
  assert.equal(matchRule({ enabled: true, match: { app: '  ' } }, win), false);
});

test('disabled rule never matches', () => {
  assert.equal(matchRule({ enabled: false, match: { app: 'WeChat' } }, win), false);
});

test('app matcher is case-insensitive and checks app/process/path', () => {
  assert.equal(matchRule({ enabled: true, match: { app: 'wechat' } }, win), true);
  assert.equal(matchRule({ enabled: true, match: { app: 'wechat.exe' } }, win), true);
  assert.equal(matchRule({ enabled: true, match: { app: 'tencent' } }, win), true);
  assert.equal(matchRule({ enabled: true, match: { app: 'slack' } }, win), false);
});

test('title matcher uses substring', () => {
  assert.equal(matchRule({ enabled: true, match: { title: '产品群' } }, win), true);
  assert.equal(matchRule({ enabled: true, match: { title: '项目群' } }, win), false);
});

test('path and bundleId matchers', () => {
  assert.equal(matchRule({ enabled: true, match: { path: 'Tencent' } }, win), true);
  assert.equal(matchRule({ enabled: true, match: { path: 'Slack' } }, win), false);
  assert.equal(matchRule({ enabled: true, match: { bundleId: 'com.apple' } }, win), false);
  const mac = { ...win, bundleId: 'com.tencent.xinWeChat', path: '' };
  assert.equal(matchRule({ enabled: true, match: { bundleId: 'tencent' } }, mac), true);
});

test('all non-empty matchers are ANDed', () => {
  const rule = { enabled: true, match: { app: 'wechat', title: '产品' } };
  assert.equal(matchRule(rule, win), true);
  assert.equal(matchRule({ ...rule, match: { app: 'wechat', title: '不存在的标题' } }, win), false);
});

test('normalizeMatch trims and fills missing keys', () => {
  assert.deepEqual(normalizeMatch({ app: '  WeChat  ' }), {
    app: 'WeChat',
    title: '',
    path: '',
    bundleId: '',
  });
  assert.deepEqual(normalizeMatch(null), { app: '', title: '', path: '', bundleId: '' });
});

test('validateRuleInput rejects empty match', () => {
  const result = validateRuleInput({ name: 'x', match: {} });
  assert.equal(result.errors.length, 1);
  assert.equal(result.value.match.app, '');
});

test('validateRuleInput accepts a valid rule', () => {
  const result = validateRuleInput({ name: ' 微信 ', match: { app: ' WeChat ' } });
  assert.deepEqual(result.errors, []);
  assert.equal(result.value.name, '微信');
  assert.equal(result.value.match.app, 'WeChat');
  assert.equal(result.value.enabled, true);
});

test('describeRule builds a readable label', () => {
  assert.equal(describeRule({ name: '我的规则', match: {} }), '我的规则');
  assert.equal(describeRule({ match: { app: 'WeChat', title: '微信' } }), '应用 WeChat · 标题 微信');
  assert.equal(describeRule(null), '');
});

test('windowKey combines pid and id', () => {
  assert.equal(windowKey({ pid: 42, id: '100' }), '42:100');
  assert.equal(windowKey(null), '');
});
