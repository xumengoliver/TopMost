'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');

const LINUX_AUTOSTART_FILE = path.join(os.homedir(), '.config', 'autostart', 'topmost.desktop');

function linuxAutostartEntry() {
  const exec = process.execPath.replace(/(["\\`$])/g, '\\$1');
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Name=TopMost',
    'Comment=跨平台窗口置顶助手',
    `Exec="${exec}"`,
    'Terminal=false',
    'X-GNOME-Autostart-enabled=true',
    'StartupNotify=false',
    '',
  ].join('\n');
}

async function getLaunchAtLogin(app) {
  if (process.platform === 'linux') {
    try {
      await fs.access(LINUX_AUTOSTART_FILE);
      return true;
    } catch {
      return false;
    }
  }
  try {
    return Boolean(app.getLoginItemSettings().openAtLogin);
  } catch {
    return false;
  }
}

async function setLaunchAtLogin(app, enabled) {
  if (process.platform === 'linux') {
    if (!app.isPackaged) {
      return { supported: false, error: '开发模式下不支持设置开机自启，请使用打包后的应用' };
    }
    try {
      if (enabled) {
        await fs.mkdir(path.dirname(LINUX_AUTOSTART_FILE), { recursive: true });
        await fs.writeFile(LINUX_AUTOSTART_FILE, linuxAutostartEntry(), 'utf8');
      } else {
        await fs.rm(LINUX_AUTOSTART_FILE, { force: true });
      }
      return { supported: true, enabled };
    } catch (error) {
      return { supported: false, error: `设置开机自启失败：${error.message}` };
    }
  }

  if (process.platform !== 'darwin' && process.platform !== 'win32') {
    return { supported: false, error: '当前平台不支持开机自启' };
  }
  try {
    if (!app.isPackaged) {
      return { supported: false, error: '开发模式下不支持设置开机自启，请使用打包后的应用' };
    }
    app.setLoginItemSettings({
      openAtLogin: Boolean(enabled),
      openAsHidden: true,
      args: ['--hidden'],
    });
    return { supported: true, enabled };
  } catch (error) {
    return { supported: false, error: `设置开机自启失败：${error.message}` };
  }
}

module.exports = { getLaunchAtLogin, setLaunchAtLogin };
