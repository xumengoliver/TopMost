'use strict';

const path = require('node:path');

const GO_PLATFORM = { win32: 'windows', linux: 'linux', darwin: 'darwin' };
const GO_ARCH = { x64: 'amd64', arm64: 'arm64' };
const EXE = process.platform === 'win32' ? '.exe' : '';

/**
 * Native binary locations:
 *  - development: <repo>/native/bin/...
 *  - packaged:    <resources>/native/...
 */
function nativePaths({ isPackaged, resourcesPath, projectRoot, platform = process.platform, arch = process.arch }) {
  const base = isPackaged
    ? path.join(resourcesPath, 'native')
    : path.join(projectRoot, 'native', 'bin');
  const goPlatform = GO_PLATFORM[platform] || platform;
  const goArch = GO_ARCH[arch] || arch;

  return {
    base,
    goHelper: path.join(base, `${goPlatform}-${goArch}`, `topmost-helper${EXE}`),
    macHelper: path.join(base, 'macos', 'topmost-mac'),
  };
}

module.exports = { nativePaths, GO_PLATFORM, GO_ARCH };
