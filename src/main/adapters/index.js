'use strict';

const { HelperAdapter } = require('./helper-adapter');
const { DarwinAdapter } = require('./darwin');
const { createSwiftHelper } = require('../native/swift');
const { OverlayManager } = require('../overlay-manager');

/**
 * Build the platform adapter. On macOS this includes the overlay manager.
 */
async function createAdapter({ platform, nativePaths, logger = console }) {
  if (platform === 'darwin') {
    const swift = createSwiftHelper(nativePaths.macHelper, { logger });
    const overlayManager = new OverlayManager({ logger });
    const adapter = new DarwinAdapter({ swift, logger, overlayManager });
    adapter.swift = swift;
    return adapter;
  }
  if (platform === 'win32' || platform === 'linux') {
    return new HelperAdapter({ platform, binaryPath: nativePaths.goHelper, logger });
  }
  throw new Error(`不支持的平台：${platform}`);
}

module.exports = { createAdapter };
