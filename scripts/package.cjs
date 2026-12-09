#!/usr/bin/env node
'use strict';

/**
 * Cross-platform electron-builder wrapper.
 * Sets download mirrors so packaging works behind GitHub restrictions, and
 * disables auto code-signing discovery (GitHub Actions can opt back in).
 *
 * Usage: node scripts/package.cjs --mac | --win | --linux | --dir
 */

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const args = process.argv.slice(2);

let mode = 'dir';
if (args.includes('--mac')) mode = 'mac';
if (args.includes('--win')) mode = 'win';
if (args.includes('--linux')) mode = 'linux';
if (args.includes('--dir')) mode = 'dir';

const cli = require.resolve('electron-builder/out/cli/cli.js');
if (!fs.existsSync(cli)) {
  console.error('未找到 electron-builder，请先 npm install');
  process.exit(1);
}

const builderArgs = [];
if (mode === 'mac') {
  builderArgs.push('--mac', 'dmg', 'zip');
  // Build both Apple Silicon and Intel unless the caller asked for one arch.
  if (!args.some((a) => a === '--x64' || a === '--arm64' || a === '--universal')) {
    builderArgs.push('--arm64', '--x64');
  }
} else if (mode === 'win') builderArgs.push('--win', 'nsis', 'portable');
else if (mode === 'linux') builderArgs.push('--linux', 'AppImage', 'deb');
else builderArgs.push('--dir');

const env = {
  ...process.env,
  ELECTRON_MIRROR: process.env.ELECTRON_MIRROR || 'https://npmmirror.com/mirrors/electron/',
  ELECTRON_BUILDER_BINARIES_MIRROR:
    process.env.ELECTRON_BUILDER_BINARIES_MIRROR || 'https://npmmirror.com/mirrors/electron-builder-binaries/',
  CSC_IDENTITY_AUTO_DISCOVERY: process.env.CSC_IDENTITY_AUTO_DISCOVERY || 'false',
};

// Never let an inherited ELECTRON_RUN_AS_NODE leak into tooling.
delete env.ELECTRON_RUN_AS_NODE;

console.log(`\n▶ electron-builder ${builderArgs.join(' ')}`);
const passThrough = args.filter(
  (a) =>
    a.startsWith('--publish') ||
    a.startsWith('--config') ||
    a === '--x64' ||
    a === '--arm64' ||
    a === '--universal' ||
    a === '--ia32',
);
const result = spawnSync(process.execPath, [cli, ...builderArgs, ...passThrough], {
  cwd: ROOT,
  stdio: 'inherit',
  env,
});
if (result.error) {
  console.error(result.error.message);
  process.exit(1);
}
process.exit(result.status ?? 1);
