#!/usr/bin/env node
'use strict';

/**
 * Builds native helpers for the requested platform(s).
 *
 * Usage:
 *   node scripts/build-native.mjs                  # current platform
 *   node scripts/build-native.mjs --for all        # win + linux + mac (mac helper only on macOS)
 *   node scripts/build-native.mjs --for win32
 *   node scripts/build-native.mjs --for linux
 *   node scripts/build-native.mjs --for darwin
 */

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const BIN = path.join(ROOT, 'native', 'bin');
const GO_PLATFORM = { win32: 'windows', linux: 'linux', darwin: 'darwin' };

function parseArgs(argv) {
  const args = { for: process.platform };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--for' && argv[i + 1]) {
      args.for = argv[++i];
    } else if (argv[i].startsWith('--for=')) {
      args.for = argv[i].slice('--for='.length);
    }
  }
  return args;
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    stdio: 'inherit',
    cwd: ROOT,
    env: { ...process.env, ...options.env },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} 失败，退出码 ${result.status}`);
  }
}

function ensureGo() {
  const check = spawnSync('go', ['version'], { stdio: 'ignore' });
  if (check.status !== 0) {
    throw new Error(
      '未找到 Go 工具链。构建 Windows/Linux 原生组件需要 Go 1.22+（macOS: brew install go；Windows/Linux: https://go.dev/dl/）。',
    );
  }
}

function buildGo(platforms) {
  const script = path.join(ROOT, 'native', 'helper', 'build.sh');
  if (!fs.existsSync(script)) {
    throw new Error(`缺少 native/helper/build.sh，无法构建 ${platforms.join(', ')} 原生组件`);
  }
  ensureGo();
  for (const platform of platforms) {
    const goos = GO_PLATFORM[platform];
    for (const arch of ['amd64', 'arm64']) {
      const outDir = path.join(BIN, `${goos}-${arch}`);
      fs.mkdirSync(outDir, { recursive: true });
      console.log(`\n▶ 构建 Go helper: ${goos}/${arch}`);
      run('bash', [script, goos, arch, outDir]);
    }
  }
}

function buildMac() {
  if (process.platform !== 'darwin') {
    throw new Error('macOS 原生组件只能在 macOS 上构建');
  }
  const script = path.join(ROOT, 'native', 'macos', 'build.sh');
  if (!fs.existsSync(script)) {
    throw new Error('缺少 native/macos/build.sh，无法构建 macOS 原生组件');
  }
  console.log('\n▶ 构建 Swift helper: universal (arm64 + x86_64)');
  run('bash', [script]);
  const binary = path.join(BIN, 'macos', 'topmost-mac');
  if (!fs.existsSync(binary)) throw new Error('Swift helper 构建完成但未找到产物');
  fs.chmodSync(binary, 0o755);
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  fs.mkdirSync(BIN, { recursive: true });
  const requested = args.for === 'all' ? ['win32', 'linux', 'darwin'] : [args.for];
  const valid = new Set(['win32', 'linux', 'darwin', 'all']);
  if (!valid.has(args.for)) throw new Error(`未知平台: ${args.for}`);

  const goPlatforms = requested.filter((platform) => platform === 'win32' || platform === 'linux');
  if (goPlatforms.length) buildGo(goPlatforms.filter((platform) => platform !== process.platform || true));
  if (requested.includes('darwin')) {
    if (process.platform === 'darwin') buildMac();
    else if (args.for === 'all' || args.for === 'darwin') {
      console.warn('⚠ 跳过 macOS helper：当前不是 macOS');
    }
  }

  console.log('\n✅ 原生组件构建完成：');
  for (const platform of requested) {
    const goos = GO_PLATFORM[platform];
    if (platform === 'darwin') {
      const binary = path.join(BIN, 'macos', 'topmost-mac');
      console.log(`  - ${binary}${fs.existsSync(binary) ? '' : ' (未构建)'}`);
    } else {
      for (const arch of ['amd64', 'arm64']) {
        const binary = path.join(BIN, `${goos}-${arch}`, `topmost-helper${platform === 'win32' ? '.exe' : ''}`);
        console.log(`  - ${binary}${fs.existsSync(binary) ? '' : ' (未构建)'}`);
      }
    }
  }
}

try {
  main();
} catch (error) {
  console.error(`\n✖ ${error.message}`);
  process.exit(1);
}
