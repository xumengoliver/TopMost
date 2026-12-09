#!/usr/bin/env node
'use strict';

/** Launch Electron with ELECTRON_RUN_AS_NODE stripped (some IDEs export it). */

const { spawn } = require('node:child_process');
const electron = require('electron');

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const child = spawn(electron, ['.', ...process.argv.slice(2)], {
  stdio: 'inherit',
  env,
  cwd: require('node:path').join(__dirname, '..'),
});

child.on('close', (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 0);
});
