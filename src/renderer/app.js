'use strict';

/* =========================================================================
   TopMost — main window renderer
   Plain ES2020, no bundler, no framework, no network access.
   All user-controlled strings are inserted with textContent / DOM APIs.
   ========================================================================= */

(function () {
  /* ---------------------------------------------------------------------
   * Constants & tiny helpers
   * ------------------------------------------------------------------- */
  const THEME_CACHE_KEY = 'topmost.theme';
  const SVG_NS = 'http://www.w3.org/2000/svg';

  const MATCH_LABELS = {
    app: '应用',
    title: '标题',
    path: '路径',
    bundleId: 'Bundle ID',
  };
  const MATCH_KEYS = ['app', 'title', 'path', 'bundleId'];
  const MATCH_PLACEHOLDERS = {
    app: '如 WeChat / 微信',
    title: '如 微信',
    path: '如 /Applications/WeChat.app',
    bundleId: '如 com.tencent.xinWeChat',
  };
  const DEFAULT_SETTINGS = Object.freeze({
    pollIntervalMs: 2000,
    closeToTray: true,
    launchAtLogin: false,
    theme: 'system',
    notifyOnAutoPin: false,
  });

  const PAGES = {
    windows: {
      title: '窗口',
      subtitle: '管理当前桌面上的窗口，置顶状态会随系统自动同步。',
    },
    rules: {
      title: '自动置顶',
      subtitle: '用规则让常用窗口在出现时自动置顶，无需逐个手动操作。',
    },
    settings: {
      title: '设置',
      subtitle: '应用偏好、系统权限与本地数据。',
    },
  };

  const PLATFORM_LABELS = {
    darwin: 'macOS',
    win32: 'Windows',
    linux: 'Linux',
  };

  const MIT_LICENSE_TEXT = [
    'MIT License',
    '',
    'Copyright (c) 2026 TopMost',
    '',
    'Permission is hereby granted, free of charge, to any person obtaining a copy',
    'of this software and associated documentation files (the "Software"), to deal',
    'in the Software without restriction, including without limitation the rights',
    'to use, copy, modify, merge, publish, distribute, sublicense, and/or sell',
    'copies of the Software, and to permit persons to whom the Software is',
    'furnished to do so, subject to the following conditions:',
    '',
    'The above copyright notice and this permission notice shall be included in all',
    'copies or substantial portions of the Software.',
    '',
    'THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR',
    'IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,',
    'FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE',
    'AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER',
    'LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,',
    'OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE',
    'SOFTWARE.',
  ].join('\n');

  /* ---------------------------------------------------------------------
   * DOM helpers
   * ------------------------------------------------------------------- */
  function $(selector, scope) {
    return (scope || document).querySelector(selector);
  }

  function $$(selector, scope) {
    return Array.prototype.slice.call((scope || document).querySelectorAll(selector));
  }

  function el(tag, props, children) {
    const node = document.createElement(tag);
    if (props) {
      for (const key of Object.keys(props)) {
        const value = props[key];
        if (value === undefined || value === null || value === false) continue;
        if (key === 'class') node.className = value;
        else if (key === 'text') node.textContent = String(value);
        else if (key === 'dataset') Object.assign(node.dataset, value);
        else if (key === 'style') Object.assign(node.style, value);
        else if (key === 'on') {
          for (const event of Object.keys(value)) node.addEventListener(event, value[event]);
        } else if (key === 'ref') value(node);
        else if (value === true) node.setAttribute(key, '');
        else node.setAttribute(key, String(value));
      }
    }
    appendChildren(node, children);
    return node;
  }

  function appendChildren(node, children) {
    if (children === undefined || children === null) return node;
    if (Array.isArray(children)) {
      for (const child of children) appendChildren(node, child);
      return node;
    }
    if (children instanceof Node) {
      node.appendChild(children);
      return node;
    }
    node.appendChild(document.createTextNode(String(children)));
    return node;
  }

  function clear(node) {
    if (!node) return;
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function setText(node, value) {
    if (!node) return;
    const next = value === undefined || value === null ? '' : String(value);
    if (node.textContent !== next) node.textContent = next;
  }

  function setHidden(node, hidden) {
    if (!node) return;
    const next = Boolean(hidden);
    if (node.hidden !== next) node.hidden = next;
  }

  function toggleClass(node, className, on) {
    if (!node) return;
    node.classList.toggle(className, Boolean(on));
  }

  function svgIcon(name, size) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', 'ico');
    svg.setAttribute('width', String(size || 16));
    svg.setAttribute('height', String(size || 16));
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    const use = document.createElementNS(SVG_NS, 'use');
    use.setAttribute('href', '#i-' + name);
    svg.appendChild(use);
    return svg;
  }

  function iconButton(name, label, extraClass) {
    const button = el('button', {
      class: 'icon-btn ' + (extraClass || ''),
      type: 'button',
      'aria-label': label,
    });
    button.appendChild(svgIcon(name, 16));
    return button;
  }

  function makeButton(options) {
    const opts = options || {};
    const classes = ['btn', 'btn-' + (opts.variant || 'secondary')];
    if (opts.size === 'sm') classes.push('btn-sm');
    if (opts.className) classes.push(opts.className);
    const button = el('button', {
      class: classes.join(' '),
      type: 'button',
      title: opts.title,
      'aria-label': opts.ariaLabel,
      'data-tip': opts.tip,
    });
    if (opts.icon) button.appendChild(svgIcon(opts.icon, opts.size === 'sm' ? 14 : 15));
    const label = el('span', { class: 'btn-label', text: opts.label || '' });
    button.appendChild(label);
    button.__label = label;
    if (opts.onClick) button.addEventListener('click', opts.onClick);
    return button;
  }

  function markBusy(button, labelText) {
    if (!button) return;
    button.classList.add('is-busy');
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    if (!button.querySelector('.spinner')) {
      button.insertBefore(el('span', { class: 'spinner' }), button.firstChild);
    }
    const label = button.__label || button.querySelector('.btn-label');
    if (label && labelText) {
      if (button.dataset.originalLabel === undefined) {
        button.dataset.originalLabel = label.textContent;
      }
      label.textContent = labelText;
    }
  }

  function clearBusy(button) {
    if (!button) return;
    button.classList.remove('is-busy');
    button.removeAttribute('aria-busy');
    const spinner = button.querySelector('.spinner');
    if (spinner) spinner.remove();
    const label = button.__label || button.querySelector('.btn-label');
    if (label && button.dataset.originalLabel !== undefined) {
      label.textContent = button.dataset.originalLabel;
      delete button.dataset.originalLabel;
    }
  }

  function hashTone(value) {
    const text = String(value || '');
    let hash = 0;
    for (let i = 0; i < text.length; i += 1) {
      hash = (hash * 31 + text.charCodeAt(i)) >>> 0;
    }
    return hash % 8;
  }

  function avatarLetter(name) {
    const text = String(name || '').trim();
    if (!text) return '窗';
    const chars = Array.from(text);
    return chars[0].toLocaleUpperCase();
  }

  function uniqueStrings(list) {
    const seen = new Set();
    const result = [];
    for (const value of list) {
      const text = typeof value === 'string' ? value.trim() : '';
      if (!text || seen.has(text)) continue;
      seen.add(text);
      result.push(text);
    }
    return result;
  }

  function windowKey(win) {
    if (!win) return '';
    if (typeof win.key === 'string' && win.key) return win.key;
    return String(win.pid || 0) + ':' + String(win.id || '');
  }

  function displayWindowTitle(win) {
    if (!win) return '未知窗口';
    const title = typeof win.title === 'string' ? win.title.trim() : '';
    return title || '窗口 #' + String(win.id || '?');
  }

  function ruleDisplayName(rule) {
    if (!rule) return '未命名规则';
    const name = typeof rule.name === 'string' ? rule.name.trim() : '';
    if (name) return name;
    return describeMatch(rule.match);
  }

  function describeMatch(match) {
    const source = match || {};
    const parts = [];
    for (const key of MATCH_KEYS) {
      const value = typeof source[key] === 'string' ? source[key].trim() : '';
      if (value) parts.push(MATCH_LABELS[key] + '「' + value + '」');
    }
    return parts.join(' · ') || '未命名规则';
  }

  function pad2(value) {
    return String(value).padStart(2, '0');
  }

  function formatDateShort(iso) {
    const date = iso ? new Date(iso) : null;
    if (!date || Number.isNaN(date.getTime())) return '—';
    return date.getFullYear() + '/' + pad2(date.getMonth() + 1) + '/' + pad2(date.getDate());
  }

  function formatDateTime(iso) {
    const date = iso ? new Date(iso) : null;
    if (!date || Number.isNaN(date.getTime())) return '—';
    return (
      formatDateShort(iso) + ' ' + pad2(date.getHours()) + ':' + pad2(date.getMinutes())
    );
  }

  function relativeTime(iso) {
    const date = iso ? new Date(iso) : null;
    if (!date || Number.isNaN(date.getTime())) return '尚未同步';
    const diff = Math.max(0, Date.now() - date.getTime());
    if (diff < 3000) return '刚刚';
    if (diff < 60000) return Math.floor(diff / 1000) + ' 秒前';
    if (diff < 3600000) return Math.floor(diff / 60000) + ' 分钟前';
    if (diff < 86400000) return Math.floor(diff / 3600000) + ' 小时前';
    return Math.floor(diff / 86400000) + ' 天前';
  }

  function formatSeconds(value) {
    const number = Number(value);
    if (!Number.isFinite(number)) return '2';
    const seconds = number / 1000;
    return Number.isInteger(seconds) ? String(seconds) : seconds.toFixed(1);
  }

  function formatSecondsLabel(value) {
    return formatSeconds(value) + ' 秒';
  }

  function errorMessage(error) {
    if (!error) return '未知错误';
    if (typeof error === 'string') return error;
    if (typeof error.message === 'string' && error.message.trim()) return error.message;
    return String(error) || '未知错误';
  }

  function normalizeText(value, fallback) {
    return typeof value === 'string' ? value : fallback || '';
  }

  /* ---------------------------------------------------------------------
   * DOM references & state
   * ------------------------------------------------------------------- */
  function collectDom() {
    const ids = [
      'app',
      'sidebar',
      'navWindowsBadge',
      'navRulesBadge',
      'runtimeCard',
      'runtimeDot',
      'runtimeLabel',
      'runtimeMode',
      'runtimeStats',
      'runtimeUpdated',
      'btnOpenConfigSide',
      'btnQuitSide',
      'sidebarVersion',
      'contentHeader',
      'pageTitle',
      'pageCount',
      'pageSubtitle',
      'headerMeta',
      'headerMetaDot',
      'headerUpdated',
      'btnThemeToggle',
      'windowsPage',
      'searchInput',
      'searchClear',
      'searchKbd',
      'chipCountAll',
      'chipCountPinned',
      'chipCountUnpinned',
      'btnRefresh',
      'btnUnpinAll',
      'btnPinForeground',
      'windowsBanners',
      'permissionSlot',
      'statusDot',
      'statusState',
      'statusCounts',
      'statusSync',
      'statusPlatform',
      'statusShortcut',
      'windowsSkeleton',
      'windowsScroll',
      'pinnedGroup',
      'pinnedGroupCount',
      'pinnedList',
      'unpinnedGroup',
      'unpinnedGroupCount',
      'unpinnedList',
      'windowsEmpty',
      'windowsEmptyTitle',
      'windowsEmptyDesc',
      'windowsEmptyPrimary',
      'windowsEmptySecondary',
      'rulesPage',
      'rulesSummary',
      'btnNewRule',
      'rulesScroll',
      'rulesList',
      'rulesEmpty',
      'btnNewRuleEmpty',
      'settingsPage',
      'settingsScroll',
      'settingsSaveState',
      'settingsSaveText',
      'pollSelect',
      'pollHint',
      'toggleNotify',
      'toggleCloseToTray',
      'toggleLaunchAtLogin',
      'launchAtLoginRow',
      'launchAtLoginHint',
      'permissionsSection',
      'permScreenStatus',
      'btnRequestScreen',
      'btnOpenScreenSettings',
      'permAccessibilityStatus',
      'btnOpenAccessibilitySettings',
      'btnRequestAccessibility',
      'btnRefreshPermissions',
      'permissionsNote',
      'configPath',
      'btnOpenConfig',
      'btnResetData',
      'aboutVersion',
      'aboutPlatform',
      'aboutArch',
      'aboutElectron',
      'aboutChrome',
      'aboutNode',
      'btnLicense',
      'btnOpenConfigAbout',
      'btnQuitAbout',
      'toastStack',
      'modalRoot',
      'liveRegion',
      'fatalScreen',
      'fatalTitle',
      'fatalMessage',
      'fatalHint',
      'btnFatalRetry',
    ];
    const refs = {};
    for (const id of ids) refs[id] = document.getElementById(id);
    refs.navItems = $$('.nav-item');
    refs.pages = $$('.page');
    refs.chips = $$('.chip');
    refs.themeOptions = $$('.theme-option');
    refs.windowEmptyPrimaryUse = refs.windowsEmptyPrimary
      ? refs.windowsEmptyPrimary.querySelector('use')
      : null;
    return refs;
  }

  const dom = collectDom();
  const themeMedia = window.matchMedia('(prefers-color-scheme: dark)');

  const state = {
    ready: false,
    booted: false,
    wired: false,
    eventsWired: false,
    booting: false,
    platform: 'unknown',
    page: 'windows',
    filter: 'all',
    search: '',
    app: null,
    capabilities: {},
    settings: Object.assign({}, DEFAULT_SETTINGS),
    rules: [],
    snapshot: normalizeSnapshot(null),
    permissions: normalizePermissions(null, 'unknown'),
    launchAtLogin: { enabled: false, supported: true },
    refreshing: false,
    unpinningAll: false,
    permissionsBusy: false,
    resetting: false,
    settingBusy: new Set(),
    windowActions: new Map(),
    ruleBusy: new Set(),
    reordering: false,
    windowState: { maximized: false, fullScreen: false },
    emptyVariant: 'none',
    everSaved: false,
  };

  const rowCache = new Map();
  const summaryCache = { rules: '', banners: '', permission: '' };

  let activeModal = null;
  let saveStateTimer = null;
  let selectedWindowKey = null;
  let anonymousId = 0;

  /* ---------------------------------------------------------------------
   * Early boot: platform hint + cached theme (avoid first-paint flicker)
   * ------------------------------------------------------------------- */
  (function initEarly() {
    let platform = detectPlatform();
    if (platform === 'unknown') platform = 'darwin';
    setPlatformEarly(platform);

    let cachedTheme = 'system';
    try {
      const stored = window.localStorage.getItem(THEME_CACHE_KEY);
      if (stored === 'dark' || stored === 'light' || stored === 'system') cachedTheme = stored;
    } catch (_error) {
      cachedTheme = 'system';
    }
    state.settings.theme = cachedTheme;
    applyTheme(cachedTheme);
  })();

  function detectPlatform() {
    const userAgent = String(navigator.userAgent || '');
    if (/Macintosh|Mac OS X/i.test(userAgent)) return 'darwin';
    if (/Windows/i.test(userAgent)) return 'win32';
    if (/Linux/i.test(userAgent)) return 'linux';
    return 'unknown';
  }

  function setPlatformEarly(platform) {
    state.platform = platform;
    document.documentElement.dataset.platform = platform;
    if (dom.searchKbd) setText(dom.searchKbd, platform === 'darwin' ? '⌘F' : 'Ctrl F');
  }

  /* ---------------------------------------------------------------------
   * API bridge
   * ------------------------------------------------------------------- */
  class ApiFailure extends Error {
    constructor(message, code) {
      super(message);
      this.name = 'ApiFailure';
      this.code = code || 'error';
    }
  }

  function bridge() {
    return window.topmost || null;
  }

  async function invoke(fn) {
    const api = bridge();
    if (!api) {
      throw new ApiFailure('无法连接 TopMost 主进程，请通过桌面应用启动。', 'no_bridge');
    }
    let result;
    try {
      result = await fn(api);
    } catch (error) {
      throw new ApiFailure(errorMessage(error), (error && error.code) || 'bridge_error');
    }
    if (result && typeof result === 'object' && Object.prototype.hasOwnProperty.call(result, 'ok')) {
      if (result.ok) return result.data;
      const payload = result.error || {};
      throw new ApiFailure(
        typeof payload.message === 'string' && payload.message ? payload.message : '操作失败',
        payload.code || 'error',
      );
    }
    return result;
  }

  /* ---------------------------------------------------------------------
   * Normalizers
   * ------------------------------------------------------------------- */
  const MAX_ICON_DATA_URL_LENGTH = 2 * 1024 * 1024;
  const ICON_DATA_URL_PATTERN = /^data:image\/(?:png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/i;

  /**
   * App icons arrive from the main process as base64 PNG data URLs.
   * Anything else (null, external URLs, malformed payloads) is ignored so the
   * row can gracefully fall back to the generated letter avatar.
   */
  function normalizeWindowIcon(value) {
    if (typeof value !== 'string') return '';
    const icon = value.trim();
    if (!icon || icon.length > MAX_ICON_DATA_URL_LENGTH) return '';
    return ICON_DATA_URL_PATTERN.test(icon) ? icon : '';
  }

  function normalizeWindow(raw) {
    const rect = raw && typeof raw.rect === 'object' && raw.rect ? raw.rect : {};
    const width = Number(rect.width);
    const height = Number(rect.height);
    return {
      id: raw && raw.id !== undefined && raw.id !== null ? String(raw.id) : '',
      key: windowKey(raw),
      title: normalizeText(raw && raw.title, ''),
      app: normalizeText((raw && raw.app) || (raw && raw.process), '未知应用'),
      process: normalizeText(raw && raw.process, ''),
      path: normalizeText(raw && raw.path, ''),
      bundleId: normalizeText(raw && raw.bundleId, ''),
      pid: Number.isFinite(Number(raw && raw.pid)) ? Number(raw.pid) : 0,
      rect: {
        x: Number.isFinite(Number(rect.x)) ? Number(rect.x) : 0,
        y: Number.isFinite(Number(rect.y)) ? Number(rect.y) : 0,
        width: Number.isFinite(width) ? Math.max(0, Math.round(width)) : 0,
        height: Number.isFinite(height) ? Math.max(0, Math.round(height)) : 0,
      },
      pinned: Boolean(raw && raw.pinned),
      pinMode: raw && raw.pinMode === 'overlay' ? 'overlay' : 'native',
      platform: normalizeText(raw && raw.platform, ''),
      icon: normalizeWindowIcon(raw && raw.icon),
    };
  }

  function normalizeSnapshot(raw) {
    const source = raw && typeof raw === 'object' ? raw : {};
    const windows = Array.isArray(source.windows)
      ? source.windows.filter((item) => item && typeof item === 'object').map(normalizeWindow)
      : [];
    const statsSource = source.stats && typeof source.stats === 'object' ? source.stats : {};
    const pinned = windows.filter((item) => item.pinned).length;
    const capabilities =
      source.capabilities && typeof source.capabilities === 'object' ? source.capabilities : {};
    const errorSource = source.error && typeof source.error === 'object' ? source.error : null;
    return {
      platform: normalizeText(source.platform, 'unknown'),
      windows: windows,
      stats: {
        total: Number.isFinite(Number(statsSource.total)) ? Number(statsSource.total) : windows.length,
        pinned: Number.isFinite(Number(statsSource.pinned)) ? Number(statsSource.pinned) : pinned,
        autoPinned: Number.isFinite(Number(statsSource.autoPinned))
          ? Number(statsSource.autoPinned)
          : 0,
        rules: Number.isFinite(Number(statsSource.rules)) ? Number(statsSource.rules) : 0,
      },
      capabilities: capabilities,
      lastUpdatedAt:
        typeof source.lastUpdatedAt === 'string' && source.lastUpdatedAt
          ? source.lastUpdatedAt
          : null,
      error:
        errorSource && errorSource.message
          ? {
              code: normalizeText(errorSource.code, 'error'),
              message: String(errorSource.message),
            }
          : null,
    };
  }

  function normalizeSettings(raw) {
    const source = raw && typeof raw === 'object' ? raw : {};
    const settings = Object.assign({}, DEFAULT_SETTINGS);
    if ('pollIntervalMs' in source) {
      const number = Number(source.pollIntervalMs);
      if (Number.isFinite(number)) {
        settings.pollIntervalMs = Math.min(10000, Math.max(1000, Math.round(number)));
      }
    }
    if ('closeToTray' in source) settings.closeToTray = Boolean(source.closeToTray);
    if ('launchAtLogin' in source) settings.launchAtLogin = Boolean(source.launchAtLogin);
    if ('notifyOnAutoPin' in source) settings.notifyOnAutoPin = Boolean(source.notifyOnAutoPin);
    if (source.theme === 'light' || source.theme === 'dark' || source.theme === 'system') {
      settings.theme = source.theme;
    }
    return settings;
  }

  function normalizePermission(raw) {
    const value = typeof raw === 'string' ? raw : 'unknown';
    if (
      value === 'granted' ||
      value === 'denied' ||
      value === 'not-determined' ||
      value === 'restricted'
    ) {
      return value;
    }
    return 'unknown';
  }

  function normalizePermissions(raw, platform) {
    const source = raw && typeof raw === 'object' ? raw : {};
    let accessibility = null;
    if (typeof source.accessibility === 'boolean') accessibility = source.accessibility;
    let eventPosting = null;
    if (typeof source.eventPosting === 'boolean') eventPosting = source.eventPosting;
    return {
      screenRecording: normalizePermission(source.screenRecording),
      accessibility: accessibility,
      eventPosting: eventPosting,
      platform: normalizeText(source.platform, platform || 'unknown'),
      overlay: Boolean(source.overlay),
      nativePin: Boolean(source.nativePin),
      interaction: Boolean(source.interaction),
    };
  }

  function normalizeRules(raw) {
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((item) => item && typeof item === 'object')
      .map((item) => {
        const match = item.match && typeof item.match === 'object' ? item.match : {};
        return {
          id: item.id === undefined || item.id === null ? '' : String(item.id),
          enabled: item.enabled !== false,
          name: normalizeText(item.name, ''),
          note: normalizeText(item.note, ''),
          match: {
            app: normalizeText(match.app, ''),
            title: normalizeText(match.title, ''),
            path: normalizeText(match.path, ''),
            bundleId: normalizeText(match.bundleId, ''),
          },
          createdAt: normalizeText(item.createdAt, ''),
        };
      })
      .filter((rule) => rule.id);
  }

  function normalizeLaunchAtLogin(raw) {
    const source = raw && typeof raw === 'object' ? raw : {};
    return {
      enabled: Boolean(source.enabled),
      supported: source.supported !== false,
    };
  }

  function normalizeApp(raw) {
    const source = raw && typeof raw === 'object' ? raw : {};
    return {
      name: normalizeText(source.name, 'TopMost'),
      version: normalizeText(source.version, ''),
      electron: normalizeText(source.electron, ''),
      chrome: normalizeText(source.chrome, ''),
      node: normalizeText(source.node, ''),
      platform: normalizeText(source.platform, ''),
      arch: normalizeText(source.arch, ''),
      isPackaged: Boolean(source.isPackaged),
      configPath: normalizeText(source.configPath, ''),
      resourcesPath: normalizeText(source.resourcesPath, ''),
    };
  }

  /* ---------------------------------------------------------------------
   * Toast / announcements
   * ------------------------------------------------------------------- */
  const TOAST_ICONS = { success: 'check', error: 'alert', info: 'info' };
  const TOAST_TITLES = { success: '操作成功', error: '操作失败', info: '提示' };

  function showToast(options) {
    const config = options || {};
    const type = config.type === 'success' || config.type === 'error' ? config.type : 'info';
    const message = config.message === undefined || config.message === null ? '' : String(config.message);
    const title = config.title ? String(config.title) : TOAST_TITLES[type];
    const duration = Number(config.duration) > 0 ? Number(config.duration) : type === 'error' ? 6000 : 4000;

    const toast = el('div', {
      class: 'toast toast--' + type,
      role: type === 'error' ? 'alert' : 'status',
    });
    toast.appendChild(el('span', { class: 'toast-icon' }, svgIcon(TOAST_ICONS[type], 14)));
    const body = el('div', { class: 'toast-body' });
    body.appendChild(el('div', { class: 'toast-title', text: title }));
    if (message) body.appendChild(el('div', { class: 'toast-msg', text: message }));
    toast.appendChild(body);

    const close = el('button', {
      class: 'toast-close',
      type: 'button',
      'aria-label': '关闭提示',
    });
    close.appendChild(svgIcon('x', 11));
    toast.appendChild(close);

    const progress = el('span', { class: 'toast-progress' });
    progress.style.setProperty('--toast-duration', duration + 'ms');
    toast.appendChild(progress);

    let removed = false;
    let timer = null;
    function removeToast() {
      if (removed) return;
      removed = true;
      if (timer) window.clearTimeout(timer);
      toast.classList.add('is-leaving');
      window.setTimeout(() => {
        if (toast.parentNode) toast.parentNode.removeChild(toast);
      }, 190);
    }
    close.addEventListener('click', removeToast);
    timer = window.setTimeout(removeToast, duration);

    dom.toastStack.appendChild(toast);
    while (dom.toastStack.children.length > 4) {
      const oldest = dom.toastStack.firstElementChild;
      if (!oldest) break;
      dom.toastStack.removeChild(oldest);
    }
  }

  function showErrorToast(error, contextTitle) {
    showToast({
      type: 'error',
      title: contextTitle || '操作失败',
      message: errorMessage(error),
    });
  }

  function announce(message) {
    if (!dom.liveRegion) return;
    dom.liveRegion.textContent = '';
    window.setTimeout(() => {
      dom.liveRegion.textContent = String(message || '');
    }, 40);
  }

  /* ---------------------------------------------------------------------
   * Tooltip manager (single fixed element, no clipping inside scrollers)
   * ------------------------------------------------------------------- */
  function initTooltips() {
    if (document.querySelector('.ui-tooltip')) return;
    const tip = el('div', { class: 'ui-tooltip', role: 'tooltip' });
    document.body.appendChild(tip);
    let hoverTimer = null;
    let current = null;

    function position(target) {
      const rect = target.getBoundingClientRect();
      const tipRect = tip.getBoundingClientRect();
      let left = rect.left + rect.width / 2 - tipRect.width / 2;
      left = Math.max(8, Math.min(left, window.innerWidth - tipRect.width - 8));
      let top = rect.top - tipRect.height - 8;
      if (top < 8) top = rect.bottom + 8;
      top = Math.max(8, Math.min(top, window.innerHeight - tipRect.height - 8));
      tip.style.left = Math.round(left) + 'px';
      tip.style.top = Math.round(top) + 'px';
    }

    function show(target) {
      if (!target || !target.isConnected || !target.dataset.tip) return;
      current = target;
      tip.textContent = target.dataset.tip;
      tip.classList.remove('is-visible');
      tip.style.left = '0px';
      tip.style.top = '0px';
      position(target);
      tip.classList.add('is-visible');
    }

    function hide() {
      if (hoverTimer) {
        window.clearTimeout(hoverTimer);
        hoverTimer = null;
      }
      current = null;
      tip.classList.remove('is-visible');
    }

    document.addEventListener('pointerover', (event) => {
      const target = event.target && event.target.closest ? event.target.closest('[data-tip]') : null;
      if (!target) return;
      if (current === target) return;
      hide();
      current = target;
      hoverTimer = window.setTimeout(() => show(target), 380);
    });

    document.addEventListener('pointerout', (event) => {
      const target = event.target && event.target.closest ? event.target.closest('[data-tip]') : null;
      if (!target) return;
      if (event.relatedTarget && target.contains(event.relatedTarget)) return;
      if (current === target || !event.relatedTarget) hide();
    });

    document.addEventListener('focusin', (event) => {
      const target = event.target && event.target.closest ? event.target.closest('[data-tip]') : null;
      if (!target) return;
      show(target);
    });

    document.addEventListener('focusout', () => {
      window.setTimeout(() => {
        const active = document.activeElement;
        if (!active || !active.closest || !active.closest('[data-tip]')) hide();
      }, 20);
    });

    document.addEventListener('pointerdown', hide, true);
    window.addEventListener('scroll', hide, true);
    window.addEventListener('blur', hide);
    window.addEventListener('resize', hide);
  }

  /* ---------------------------------------------------------------------
   * Modal / confirm / license
   * ------------------------------------------------------------------- */
  function openModal(options) {
    const config = options || {};
    if (activeModal) closeActiveModal();
    const overlay = el('div', { class: 'modal-overlay' });
    const dialog = el('section', {
      class:
        'modal' +
        (config.size === 'sm' ? ' modal--sm' : config.size === 'lg' ? ' modal--lg' : ''),
      role: config.role || 'dialog',
      'aria-modal': 'true',
      tabindex: '-1',
    });
    anonymousId += 1;
    const titleId = 'modal-title-' + anonymousId;
    dialog.setAttribute('aria-labelledby', titleId);

    const closeButton = iconButton('x', '关闭', 'modal-close');
    const heading = el('div', { class: 'modal-heading' });
    const titleNode = el('h2', { class: 'modal-title', id: titleId, text: config.title || '' });
    heading.appendChild(titleNode);
    if (config.subtitle) {
      heading.appendChild(el('p', { class: 'modal-sub', text: config.subtitle }));
    }
    const head = el('header', { class: 'modal-head' }, [heading, closeButton]);

    const body = el('div', { class: 'modal-body' });
    appendChildren(body, config.body);

    const footer = config.footer ? el('footer', { class: 'modal-foot' }, config.footer) : null;
    dialog.appendChild(head);
    dialog.appendChild(body);
    if (footer) dialog.appendChild(footer);
    overlay.appendChild(dialog);
    dom.modalRoot.appendChild(overlay);

    const previousFocus = document.activeElement;
    const modal = {
      overlay: overlay,
      dialog: dialog,
      body: body,
      footer: footer,
      busy: false,
      dismissible: config.dismissible !== false,
      onClose: config.onClose || null,
      close: closeModal,
      setBusy: setModalBusy,
    };

    function setModalBusy(busy) {
      modal.busy = Boolean(busy);
      closeButton.disabled = modal.busy;
      dialog.setAttribute('aria-busy', modal.busy ? 'true' : 'false');
    }

    function closeModal() {
      if (activeModal !== modal) return;
      activeModal = null;
      document.removeEventListener('keydown', onKeydown, true);
      overlay.remove();
      if (previousFocus && previousFocus.isConnected && typeof previousFocus.focus === 'function') {
        try {
          previousFocus.focus({ preventScroll: true });
        } catch (_error) {
          /* ignore */
        }
      }
      if (modal.onClose) modal.onClose();
    }

    function focusables() {
      return $$(
        'button:not([disabled]):not([hidden]), [href], input:not([disabled]):not([hidden]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        dialog,
      ).filter((node) => node.offsetParent !== null || node === document.activeElement);
    }

    function onKeydown(event) {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (!modal.busy && modal.dismissible) closeModal();
        return;
      }
      if (event.key !== 'Tab') return;
      const list = focusables();
      if (!list.length) {
        event.preventDefault();
        dialog.focus();
        return;
      }
      const first = list[0];
      const last = list[list.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }

    closeButton.addEventListener('click', () => {
      if (!modal.busy) closeModal();
    });
    overlay.addEventListener('pointerdown', (event) => {
      if (event.target === overlay && !modal.busy && modal.dismissible) closeModal();
    });
    document.addEventListener('keydown', onKeydown, true);

    activeModal = modal;
    window.requestAnimationFrame(() => {
      if (config.initialFocus && typeof config.initialFocus.focus === 'function') {
        config.initialFocus.focus({ preventScroll: true });
      } else {
        const first = focusables()[0];
        if (first) first.focus({ preventScroll: true });
        else dialog.focus({ preventScroll: true });
      }
    });
    return modal;
  }

  function closeActiveModal() {
    if (activeModal) activeModal.close();
  }

  function confirmAction(options) {
    const config = options || {};
    return new Promise((resolve) => {
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      const cancelButton = el('button', { class: 'btn btn-secondary', type: 'button' }, [
        el('span', { class: 'btn-label', text: config.cancelLabel || '取消' }),
      ]);
      const confirmButton = el(
        'button',
        {
          class: 'btn ' + (config.danger ? 'btn-danger' : 'btn-primary'),
          type: 'button',
        },
        [el('span', { class: 'btn-label', text: config.confirmLabel || '确认' })],
      );

      const content = el('div', { class: 'confirm-body' });
      content.appendChild(
        el('span', { class: 'confirm-icon' }, svgIcon(config.icon || 'alert', 20)),
      );
      content.appendChild(el('p', { class: 'confirm-message', text: config.message || '' }));
      if (config.note) {
        const note = el('div', { class: 'confirm-note' });
        note.appendChild(svgIcon('info', 13));
        note.appendChild(el('span', { text: config.note }));
        content.appendChild(note);
      }
      if (Array.isArray(config.items) && config.items.length) {
        const list = el('ul', { class: 'confirm-list' });
        for (const item of config.items) list.appendChild(el('li', { text: item }));
        content.appendChild(list);
      }

      const modal = openModal({
        title: config.title || '确认操作',
        subtitle: config.subtitle,
        size: 'sm',
        role: 'alertdialog',
        body: content,
        footer: [cancelButton, confirmButton],
        initialFocus: cancelButton,
        onClose: () => finish(false),
      });

      cancelButton.addEventListener('click', () => {
        finish(false);
        modal.close();
      });
      confirmButton.addEventListener('click', () => {
        finish(true);
        modal.close();
      });
    });
  }

  function openLicenseModal() {
    const body = el('div');
    const license = el('div', { class: 'license-body' });
    license.appendChild(el('pre', { text: MIT_LICENSE_TEXT }));
    body.appendChild(license);
    body.appendChild(
      el('p', {
        class: 'license-meta',
        text: 'TopMost 以 MIT 许可证开源发布。以上为完整许可文本。',
      }),
    );
    const close = el('button', { class: 'btn btn-secondary', type: 'button' }, [
      el('span', { class: 'btn-label', text: '关闭' }),
    ]);
    const modal = openModal({
      title: 'MIT License',
      subtitle: '开源许可协议',
      size: 'lg',
      body: body,
      footer: [close],
      initialFocus: close,
    });
    close.addEventListener('click', () => modal.close());
  }

  /* ---------------------------------------------------------------------
   * Theme
   * ------------------------------------------------------------------- */
  function resolveTheme(theme) {
    if (theme === 'light' || theme === 'dark') return theme;
    return themeMedia.matches ? 'dark' : 'light';
  }

  function applyTheme(theme) {
    const normalized = theme === 'light' || theme === 'dark' ? theme : 'system';
    const root = document.documentElement;
    if (normalized === 'system') delete root.dataset.theme;
    else root.dataset.theme = normalized;
    const effective = resolveTheme(normalized);
    root.dataset.effectiveTheme = effective;
    root.style.colorScheme = effective;
    try {
      window.localStorage.setItem(THEME_CACHE_KEY, normalized);
    } catch (_error) {
      /* localStorage can be unavailable; ignore */
    }
    updateThemeToggleIcon(effective);
  }

  function updateThemeToggleIcon(effectiveOverride) {
    const effective = effectiveOverride || resolveTheme(state.settings.theme);
    const button = dom.btnThemeToggle;
    if (!button) return;
    const use = button.querySelector('use');
    if (use) use.setAttribute('href', effective === 'dark' ? '#i-sun' : '#i-moon');
    const label = effective === 'dark' ? '切换到浅色主题' : '切换到深色主题';
    button.setAttribute('aria-label', label);
    button.dataset.tip = label;
  }

  function cycleTheme() {
    if (!state.ready || state.settingBusy.has('theme')) return;
    const next = resolveTheme(state.settings.theme) === 'dark' ? 'light' : 'dark';
    saveSetting('theme', next);
  }

  /* ---------------------------------------------------------------------
   * Data setters
   * ------------------------------------------------------------------- */
  function setPlatform(platform) {
    let next = platform;
    if (next !== 'darwin' && next !== 'win32' && next !== 'linux') next = state.platform;
    state.platform = next;
    document.documentElement.dataset.platform = next;
    if (dom.searchKbd) setText(dom.searchKbd, next === 'darwin' ? '⌘F' : 'Ctrl F');
  }

  function setSettings(next) {
    const settings = normalizeSettings(next);
    const themeChanged = settings.theme !== state.settings.theme;
    state.settings = settings;
    if (themeChanged) applyTheme(settings.theme);
    if (state.ready) {
      syncSettingsUI();
      renderHeader();
    }
  }

  function setRules(next) {
    state.rules = normalizeRules(next);
    if (state.ready) {
      renderRules();
      renderNav();
      renderHeader();
    }
  }

  function setPermissions(next) {
    state.permissions = normalizePermissions(next, state.platform);
    if (state.ready) {
      renderPermissionCard();
      syncSettingsUI();
    }
  }

  function setLaunchAtLogin(next) {
    state.launchAtLogin = normalizeLaunchAtLogin(next);
    if (state.ready) syncSettingsUI();
  }

  function applySnapshot(raw) {
    state.snapshot = normalizeSnapshot(raw);
    if (!state.ready) return;
    renderHeader();
    renderSidebarStatus();
    updateStatusBar();
    renderNav();
    renderWindows();
  }

  function findWindow(key) {
    return state.snapshot.windows.find((item) => windowKey(item) === key) || null;
  }

  function findRule(id) {
    return state.rules.find((item) => item.id === id) || null;
  }

  function upsertRule(rule) {
    if (!rule || !rule.id) return;
    const index = state.rules.findIndex((item) => item.id === rule.id);
    if (index === -1) state.rules = state.rules.concat([rule]);
    else {
      const copy = state.rules.slice();
      copy[index] = rule;
      state.rules = copy;
    }
    renderRules();
    renderNav();
    renderHeader();
  }

  /* ---------------------------------------------------------------------
   * Header / navigation / sidebar
   * ------------------------------------------------------------------- */
  function renderNav() {
    const total = state.snapshot.windows.length;
    const enabledRules = state.rules.filter((rule) => rule.enabled).length;
    setText(dom.navWindowsBadge, String(total));
    setText(dom.navRulesBadge, String(enabledRules));
    toggleClass(dom.navWindowsBadge, 'is-zero', total === 0);
    toggleClass(dom.navRulesBadge, 'is-zero', enabledRules === 0);
    for (const item of dom.navItems) {
      const active = item.dataset.page === state.page;
      item.classList.toggle('is-active', active);
      if (active) item.setAttribute('aria-current', 'page');
      else item.removeAttribute('aria-current');
    }
  }

  function renderHeader() {
    const page = PAGES[state.page] || PAGES.windows;
    setText(dom.pageTitle, page.title);
    setText(dom.pageSubtitle, page.subtitle);

    let countText = '';
    if (!state.ready) countText = '加载中';
    else if (state.page === 'windows') {
      const total = state.snapshot.windows.length;
      const pinned = state.snapshot.windows.filter((item) => item.pinned).length;
      if (total > 0) countText = total + ' 个窗口 · ' + pinned + ' 个已置顶';
    } else if (state.page === 'rules') {
      if (state.rules.length > 0) {
        const enabled = state.rules.filter((rule) => rule.enabled).length;
        countText = enabled + ' / ' + state.rules.length + ' 条启用';
      }
    }
    setText(dom.pageCount, countText);
    setHidden(dom.pageCount, !countText);
    updateHeaderMeta();
  }

  function updateHeaderMeta() {
    if (!dom.headerMeta || !dom.headerUpdated) return;
    const meta = dom.headerMeta;
    if (!state.ready) {
      meta.classList.add('is-syncing');
      meta.classList.remove('is-error');
      setText(dom.headerUpdated, '正在同步…');
      return;
    }
    if (state.page === 'settings') {
      meta.classList.remove('is-syncing', 'is-error');
      setText(dom.headerUpdated, '更改自动保存');
      return;
    }
    if (state.snapshot.error) {
      meta.classList.remove('is-syncing');
      meta.classList.add('is-error');
      setText(dom.headerUpdated, '同步异常');
      return;
    }
    if (state.refreshing) {
      meta.classList.add('is-syncing');
      meta.classList.remove('is-error');
      setText(dom.headerUpdated, '正在刷新…');
      return;
    }
    meta.classList.remove('is-syncing', 'is-error');
    setText(dom.headerUpdated, '已同步 · ' + relativeTime(state.snapshot.lastUpdatedAt));
  }

  function platformModeLabel() {
    if (!state.ready) return '连接中';
    if (state.platform === 'darwin') {
      return state.capabilities && state.capabilities.overlay ? 'macOS · 镜像置顶' : 'macOS';
    }
    if (state.platform === 'win32') return 'Windows · 原生置顶';
    if (state.platform === 'linux') {
      if (state.capabilities && state.capabilities.nativePin === false) return 'Linux · 受限';
      if (state.capabilities && state.capabilities.session === 'wayland') return 'Wayland · 受限';
      return 'Linux · 原生置顶';
    }
    return '未知平台';
  }

  function updateStatusBar() {
    if (!dom.statusState) return;
    const snapshot = state.snapshot || {};
    const stats = snapshot.stats || {};
    const platformLabel =
      state.platform === 'darwin' ? 'macOS' : state.platform === 'win32' ? 'Windows' : state.platform === 'linux' ? 'Linux' : '—';
    setText(dom.statusPlatform, platformLabel);
    setText(dom.statusShortcut, state.platform === 'darwin' ? '⌘⌥P 置顶当前' : 'Ctrl+Alt+P 置顶当前');
    const total = Number(stats.total) || 0;
    const pinned = Number(stats.pinned) || 0;
    const rules = Number(stats.rules) || 0;
    setText(dom.statusCounts, total + ' 窗口 · ' + pinned + ' 置顶 · ' + rules + ' 规则');
    if (snapshot.error) {
      setText(dom.statusState, '同步异常');
      if (dom.statusDot) dom.statusDot.classList.add('is-error');
      setText(dom.statusSync, '请检查权限或刷新');
      return;
    }
    setText(dom.statusState, '监听中');
    if (dom.statusDot) dom.statusDot.classList.remove('is-error');
    if (snapshot.lastUpdatedAt) {
      const date = new Date(snapshot.lastUpdatedAt);
      const time = Number.isNaN(date.getTime())
        ? '刚刚'
        : date.toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
      setText(dom.statusSync, '同步 ' + time);
    } else {
      setText(dom.statusSync, '尚未同步');
    }
  }

  function syncWindowSelection() {
    if (!dom.windowsScroll) return;
    const rows = Array.from(dom.windowsScroll.querySelectorAll('.window-row'));
    const target = rows.find((row) => row.dataset.windowKey === selectedWindowKey) || null;
    for (const row of rows) row.classList.toggle('is-selected', row === target);
    if (!target) selectedWindowKey = null;
  }

  function moveWindowSelection(delta) {
    if (!dom.windowsScroll) return;
    const rows = Array.from(dom.windowsScroll.querySelectorAll('.window-row'));
    if (!rows.length) return;
    let index = rows.findIndex((row) => row.dataset.windowKey === selectedWindowKey);
    if (index === -1) index = delta > 0 ? 0 : rows.length - 1;
    else index = Math.max(0, Math.min(rows.length - 1, index + delta));
    selectedWindowKey = rows[index].dataset.windowKey || null;
    syncWindowSelection();
    rows[index].scrollIntoView({ block: 'nearest' });
  }

  function clearWindowSelection() {
    selectedWindowKey = null;
    syncWindowSelection();
  }

  function isEditableElement(target) {
    if (!target || !(target instanceof Element)) return false;
    if (target.isContentEditable) return true;
    return Boolean(target.closest('input, textarea, select, [contenteditable="true"]'));
  }

  function renderSidebarStatus() {
    if (dom.runtimeDot) dom.runtimeDot.classList.toggle('is-pending', !state.ready);
    if (!state.ready) {
      dom.runtimeCard.classList.remove('is-warn', 'is-error');
      setText(dom.runtimeLabel, '正在连接…');
      setHidden(dom.runtimeMode, true);
      setText(dom.runtimeStats, '正在读取窗口列表…');
      setText(dom.runtimeUpdated, '尚未同步');
      return;
    }
    const snapshot = state.snapshot;
    const hasError = Boolean(snapshot.error);
    dom.runtimeCard.classList.toggle('is-warn', hasError);
    dom.runtimeCard.classList.toggle('is-error', hasError);
    setText(dom.runtimeLabel, hasError ? '同步异常' : '运行中');
    setText(dom.runtimeMode, platformModeLabel());
    setHidden(dom.runtimeMode, false);

    const pinned = snapshot.windows.filter((item) => item.pinned).length;
    const total = snapshot.windows.length;
    clear(dom.runtimeStats);
    dom.runtimeStats.appendChild(document.createTextNode('已置顶 '));
    dom.runtimeStats.appendChild(el('b', { text: String(pinned) }));
    dom.runtimeStats.appendChild(document.createTextNode(' 个窗口 · 共 '));
    dom.runtimeStats.appendChild(el('b', { text: String(total) }));
    dom.runtimeStats.appendChild(document.createTextNode(' 个'));
    setText(
      dom.runtimeUpdated,
      snapshot.lastUpdatedAt ? '上次同步 ' + relativeTime(snapshot.lastUpdatedAt) : '尚未同步',
    );
    setText(dom.sidebarVersion, state.app && state.app.version ? 'v' + state.app.version : 'v—');
  }

  function updateRelativeTimes() {
    if (!state.ready) return;
    updateHeaderMeta();
    renderSidebarStatus();
  }

  /* ---------------------------------------------------------------------
   * Page switching
   * ------------------------------------------------------------------- */
  function setPage(page) {
    if (!PAGES[page] || state.page === page) return;
    const changed = true;
    state.page = page;
    for (const panel of dom.pages) {
      const visible = panel.dataset.pagePanel === page;
      panel.hidden = !visible;
      if (visible && changed) {
        panel.classList.remove('is-entering');
        void panel.offsetWidth;
        panel.classList.add('is-entering');
      }
    }
    renderNav();
    renderHeader();
  }

  /* ---------------------------------------------------------------------
   * Window list
   * ------------------------------------------------------------------- */
  function getVisibleWindows() {
    const search = state.search.trim().toLocaleLowerCase();
    return state.snapshot.windows.filter((win) => {
      if (state.filter === 'pinned' && !win.pinned) return false;
      if (state.filter === 'unpinned' && win.pinned) return false;
      if (!search) return true;
      const haystack = (win.title + '\n' + win.app + '\n' + win.process).toLocaleLowerCase();
      return haystack.includes(search);
    });
  }

  function updateChips() {
    const windows = state.snapshot.windows;
    const pinned = windows.filter((item) => item.pinned).length;
    setText(dom.chipCountAll, String(windows.length));
    setText(dom.chipCountPinned, String(pinned));
    setText(dom.chipCountUnpinned, String(windows.length - pinned));
    for (const chip of dom.chips) {
      const active = chip.dataset.filter === state.filter;
      chip.classList.toggle('is-active', active);
      chip.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    if (dom.searchClear) setHidden(dom.searchClear, !state.search);
  }

  function updateToolbarState() {
    if (!state.ready) return;
    if (state.refreshing) markBusy(dom.btnRefresh, '刷新中…');
    else {
      clearBusy(dom.btnRefresh);
      dom.btnRefresh.disabled = false;
    }
    const pinned = state.snapshot.windows.filter((item) => item.pinned).length;
    if (state.unpinningAll) markBusy(dom.btnUnpinAll, '取消中…');
    else {
      clearBusy(dom.btnUnpinAll);
      dom.btnUnpinAll.disabled = pinned === 0 || state.refreshing;
    }
  }

  function ensureAvatarImage(entry) {
    if (entry.avatarImage) return entry.avatarImage;
    const image = document.createElement('img');
    image.className = 'win-avatar-img';
    image.alt = '';
    image.draggable = false;
    image.decoding = 'async';
    image.addEventListener('error', () => {
      const failedSrc = image.getAttribute('src') || '';
      if (!failedSrc || entry.iconSrc !== failedSrc) return;
      entry.iconFailedSrc = failedSrc;
      entry.iconSrc = '';
      applyLetterAvatar(entry);
    });
    entry.avatarImage = image;
    return image;
  }

  function applyLetterAvatar(entry) {
    const avatar = entry.refs.avatar;
    if (
      entry.avatarMode === 'letter' &&
      avatar.textContent === entry.letter &&
      !avatar.classList.contains('has-image')
    ) {
      return;
    }
    entry.avatarMode = 'letter';
    entry.iconSrc = '';
    if (entry.avatarImage && entry.avatarImage.parentNode) {
      entry.avatarImage.parentNode.removeChild(entry.avatarImage);
    }
    avatar.className = 'win-avatar avatar-tone-' + (entry.tone >= 0 ? entry.tone : 0);
    avatar.textContent = entry.letter;
  }

  function applyImageAvatar(entry, icon) {
    const avatar = entry.refs.avatar;
    const image = ensureAvatarImage(entry);
    if (entry.avatarMode === 'image' && entry.iconSrc === icon && image.parentNode === avatar) {
      return;
    }
    entry.avatarMode = 'image';
    if (entry.iconFailedSrc && entry.iconFailedSrc !== icon) entry.iconFailedSrc = '';
    if (entry.iconSrc !== icon) {
      entry.iconSrc = icon;
      image.src = icon;
    }
    avatar.className = 'win-avatar has-image';
    if (avatar.firstChild !== image || avatar.childNodes.length !== 1) {
      while (avatar.firstChild) avatar.removeChild(avatar.firstChild);
      avatar.appendChild(image);
    }
  }

  function createWindowRow(win) {
    const node = el('div', { class: 'window-row', role: 'listitem' });
    const avatar = el('div', { class: 'win-avatar', 'aria-hidden': 'true' });
    const title = el('span', { class: 'win-title' });
    const pinMark = el('span', { class: 'win-pin-mark', title: '已置顶', hidden: true }, [
      svgIcon('pin', 12),
    ]);
    const titleRow = el('div', { class: 'win-title-row' }, [title, pinMark]);
    const app = el('span', { class: 'win-app' });
    const dot1 = el('span', { class: 'dot', text: '·' });
    const size = el('span', { class: 'win-size' });
    const dot2 = el('span', { class: 'dot', text: '·' });
    const mode = el('span', { class: 'win-mode', hidden: true });
    const meta = el('div', { class: 'win-meta' }, [app, dot1, size, dot2, mode]);
    const info = el('div', { class: 'win-info' }, [titleRow, meta]);

    const pinButton = el('button', {
      class: 'btn btn-sm btn-primary btn-pin',
      type: 'button',
      'aria-label': '置顶窗口',
    });
    const pinIcon = svgIcon('pin', 14);
    const pinLabel = el('span', { class: 'btn-label', text: '置顶' });
    pinButton.appendChild(pinIcon);
    pinButton.appendChild(pinLabel);

    const autoButton = el('button', {
      class: 'btn btn-sm btn-ghost btn-auto',
      type: 'button',
      'data-tip': '启动时自动置顶（为该应用创建规则）',
      'aria-label': '启动时自动置顶',
    });
    autoButton.appendChild(svgIcon('clock', 14));
    autoButton.appendChild(el('span', { class: 'btn-label', text: '启动时置顶' }));

    const actions = el('div', { class: 'win-actions' }, [pinButton, autoButton]);
    node.appendChild(avatar);
    node.appendChild(info);
    node.appendChild(actions);

    const entry = {
      key: windowKey(win),
      node: node,
      refs: {
        avatar: avatar,
        title: title,
        pinMark: pinMark,
        app: app,
        dot1: dot1,
        size: size,
        dot2: dot2,
        mode: mode,
        meta: meta,
        pinButton: pinButton,
        pinIcon: pinIcon,
        pinLabel: pinLabel,
        autoButton: autoButton,
      },
      win: win,
      tone: -1,
      letter: '',
      avatarMode: '',
      avatarImage: null,
      iconSrc: '',
      iconFailedSrc: '',
    };

    pinButton.addEventListener('click', () => togglePin(entry.key));
    autoButton.addEventListener('click', () => {
      const current = findWindow(entry.key);
      if (!current) return;
      openRuleModal({
        prefill: {
          app: current.app || '',
          name: current.app ? current.app + ' 自动置顶' : '',
        },
      });
    });
    return entry;
  }

  function updateWindowRow(entry, win) {
    entry.win = win;
    const refs = entry.refs;

    const letter = avatarLetter(win.app);
    const tone = hashTone((win.app || '') + '|' + (win.process || ''));
    const letterChanged = entry.letter !== letter || entry.tone !== tone;
    entry.letter = letter;
    entry.tone = tone;
    const icon = win.icon || '';
    if (icon && icon !== entry.iconFailedSrc) {
      applyImageAvatar(entry, icon);
    } else {
      if (!icon) entry.iconFailedSrc = '';
      if (letterChanged || entry.avatarMode !== 'letter') applyLetterAvatar(entry);
    }

    entry.node.dataset.windowKey = entry.key;
    const title = displayWindowTitle(win);
    setText(refs.title, title);
    if (refs.title.title !== title) refs.title.title = title;
    setHidden(refs.pinMark, !win.pinned);
    setText(refs.app, win.app || '未知应用');

    const rect = win.rect || { width: 0, height: 0 };
    const hasSize = rect.width > 0 && rect.height > 0;
    setHidden(refs.size, !hasSize);
    setHidden(refs.dot1, !hasSize);
    if (hasSize) setText(refs.size, rect.width + ' × ' + rect.height);

    const overlayPinned = win.pinned && win.pinMode === 'overlay';
    setHidden(refs.mode, !overlayPinned);
    setHidden(refs.dot2, !overlayPinned);
    if (overlayPinned) setText(refs.mode, '镜像悬浮');

    const details = [win.app || '未知应用', win.process || '', win.pid ? 'PID ' + win.pid : '']
      .filter(Boolean)
      .join(' · ');
    refs.meta.title = details;

    entry.node.classList.toggle('is-pinned', win.pinned);
    syncWindowRowActions(entry);
  }

  function syncWindowRowActions(entry) {
    if (!entry || !entry.win) return;
    const refs = entry.refs;
    const busyKind = state.windowActions.get(entry.key) || '';
    const busy = Boolean(busyKind);
    entry.node.classList.toggle('is-busy', busy);

    if (busy) {
      refs.pinButton.classList.add('is-busy');
      refs.pinButton.disabled = true;
      refs.pinButton.setAttribute('aria-busy', 'true');
      if (!refs.pinButton.querySelector('.spinner')) {
        refs.pinButton.insertBefore(el('span', { class: 'spinner' }), refs.pinButton.firstChild);
      }
      setText(refs.pinLabel, busyKind === 'pin' ? '置顶中…' : '取消中…');
    } else {
      refs.pinButton.classList.remove('is-busy');
      refs.pinButton.disabled = false;
      refs.pinButton.removeAttribute('aria-busy');
      const spinner = refs.pinButton.querySelector('.spinner');
      if (spinner) spinner.remove();
      const pinned = Boolean(entry.win.pinned);
      refs.pinButton.className =
        'btn btn-sm ' + (pinned ? 'btn-secondary' : 'btn-primary') + ' btn-pin';
      setText(refs.pinLabel, pinned ? '取消置顶' : '置顶');
      setAttributeSafe(
        refs.pinIcon,
        'href',
        pinned ? '#i-unpin' : '#i-pin',
      );
      refs.pinButton.setAttribute(
        'aria-label',
        (pinned ? '取消置顶 ' : '置顶 ') + displayWindowTitle(entry.win),
      );
    }
    refs.autoButton.disabled = busy;
  }

  function setAttributeSafe(node, name, value) {
    if (!node) return;
    if (node.getAttribute(name) !== value) node.setAttribute(name, value);
  }

  function renderWindowList() {
    const visible = getVisibleWindows();
    const pinnedVisible = visible.filter((item) => item.pinned);
    const unpinnedVisible = visible.filter((item) => !item.pinned);
    const activeKeys = new Set(state.snapshot.windows.map((item) => windowKey(item)));

    for (const key of Array.from(rowCache.keys())) {
      if (!activeKeys.has(key)) {
        const entry = rowCache.get(key);
        if (entry && entry.node.parentNode) entry.node.parentNode.removeChild(entry.node);
        rowCache.delete(key);
      }
    }

    const used = new Set();
    for (const win of pinnedVisible) {
      const key = windowKey(win);
      let entry = rowCache.get(key);
      if (!entry) {
        entry = createWindowRow(win);
        rowCache.set(key, entry);
      }
      updateWindowRow(entry, win);
      dom.pinnedList.appendChild(entry.node);
      used.add(key);
    }
    for (const win of unpinnedVisible) {
      const key = windowKey(win);
      let entry = rowCache.get(key);
      if (!entry) {
        entry = createWindowRow(win);
        rowCache.set(key, entry);
      }
      updateWindowRow(entry, win);
      dom.unpinnedList.appendChild(entry.node);
      used.add(key);
    }
    for (const [key, entry] of rowCache) {
      if (!used.has(key) && entry.node.parentNode) entry.node.parentNode.removeChild(entry.node);
    }

    setHidden(dom.pinnedGroup, pinnedVisible.length === 0);
    setHidden(dom.unpinnedGroup, unpinnedVisible.length === 0);
    setText(dom.pinnedGroupCount, String(pinnedVisible.length));
    setText(dom.unpinnedGroupCount, String(unpinnedVisible.length));
    syncWindowSelection();
  }

  function updateWindowsEmpty() {
    const all = state.snapshot.windows;
    const visible = getVisibleWindows();
    const hasAny = all.length > 0;
    const showEmpty = state.ready && visible.length === 0;
    const variant = showEmpty ? (hasAny ? 'filter' : 'none') : state.emptyVariant;

    setHidden(dom.windowsSkeleton, state.ready);
    setHidden(dom.windowsScroll, !state.ready || showEmpty);
    setHidden(dom.windowsEmpty, !showEmpty);
    setHidden(dom.windowsEmptySecondary, true);

    if (!showEmpty) return;
    state.emptyVariant = variant;

    if (variant === 'filter') {
      setText(dom.windowsEmptyTitle, '没有匹配的窗口');
      const search = state.search.trim();
      setText(
        dom.windowsEmptyDesc,
        search
          ? '没有找到与「' + search + '」匹配的窗口。试试其他关键字，或清除筛选条件。'
          : '当前过滤条件下没有窗口，切换到「全部」即可查看所有窗口。',
      );
      setText(dom.windowsEmptyPrimary.querySelector('.btn-label'), '清除筛选');
      setAttributeSafe(dom.windowEmptyPrimaryUse, 'href', '#i-x');
    } else {
      setText(dom.windowsEmptyTitle, '没有可管理的窗口');
      setText(
        dom.windowsEmptyDesc,
        state.snapshot.error
          ? '窗口列表暂时无法读取，请查看上方的错误提示后重试。'
          : '当前桌面没有检测到可置顶的窗口，或窗口已最小化。点击刷新重新检测一次。',
      );
      setText(dom.windowsEmptyPrimary.querySelector('.btn-label'), '刷新列表');
      setAttributeSafe(dom.windowEmptyPrimaryUse, 'href', '#i-refresh');
    }
  }

  function renderWindows() {
    if (!state.ready) return;
    updateChips();
    updateToolbarState();
    renderBanners();
    renderPermissionCard();
    renderWindowList();
    updateWindowsEmpty();
  }

  function renderBanners() {
    const items = [];
    const snapshot = state.snapshot;
    const capabilities = state.capabilities || snapshot.capabilities || {};
    const notes = Array.isArray(capabilities.notes)
      ? capabilities.notes.filter((note) => typeof note === 'string' && note.trim())
      : [];

    if (snapshot.error) {
      items.push({
        tone: 'error',
        icon: 'alert',
        title: '窗口列表同步失败',
        message: snapshot.error.message,
        retry: true,
      });
    }
    if (state.platform !== 'darwin' && notes.length) {
      const notesFiltered = snapshot.error
        ? notes.filter((note) => note.trim() !== snapshot.error.message.trim())
        : notes;
      const limited =
        capabilities.nativePin === false || capabilities.session === 'wayland';
      if (notesFiltered.length) {
        items.push({
          tone: limited ? 'warning' : 'info',
          icon: limited ? 'alert' : 'info',
          title: limited ? '当前环境无法原生置顶' : '平台提示',
          notes: notesFiltered,
        });
      }
    }

    const signature = JSON.stringify(items);
    if (summaryCache.banners === signature) return;
    summaryCache.banners = signature;
    clear(dom.windowsBanners);
    for (const item of items) {
      const banner = el('div', {
        class: 'banner banner--' + item.tone,
        role: item.tone === 'error' ? 'alert' : 'status',
      });
      banner.appendChild(el('span', { class: 'banner-icon' }, svgIcon(item.icon, 15)));
      const body = el('div', { class: 'banner-body' });
      body.appendChild(el('div', { class: 'banner-title', text: item.title }));
      if (item.message) {
        body.appendChild(el('div', { class: 'banner-msg', text: item.message }));
      }
      if (item.notes) {
        const list = el('ul', { class: 'banner-list' });
        for (const note of item.notes) list.appendChild(el('li', { text: note }));
        body.appendChild(list);
      }
      banner.appendChild(body);
      if (item.retry) {
        const actions = el('div', { class: 'banner-actions' });
        actions.appendChild(
          makeButton({
            label: '重试',
            icon: 'refresh',
            variant: 'secondary',
            size: 'sm',
            onClick: refreshWindows,
          }),
        );
        banner.appendChild(actions);
      }
      dom.windowsBanners.appendChild(banner);
    }
  }

  function screenStatusInfo(status) {
    switch (status) {
      case 'granted':
        return { label: '已授权', tone: 'ok' };
      case 'denied':
        return { label: '已拒绝', tone: 'danger' };
      case 'restricted':
        return { label: '受系统限制', tone: 'danger' };
      case 'not-determined':
        return { label: '未授权', tone: 'warn' };
      default:
        return { label: '未知', tone: 'neutral' };
    }
  }

  function badgeToneClass(tone) {
    if (tone === 'ok') return 'badge badge--ok';
    if (tone === 'warn') return 'badge badge--warn';
    if (tone === 'danger') return 'badge badge--danger';
    return 'badge';
  }

  function renderPermissionCard() {
    const capabilities = state.capabilities || {};
    const permissions = state.permissions || {};
    const show =
      permissions.platform === 'darwin' ||
      capabilities.overlay === true ||
      capabilities.screenPermissionRequired === true;

    if (!show) {
      if (dom.permissionSlot.childElementCount) clear(dom.permissionSlot);
      summaryCache.permission = '';
      return;
    }

    const status = screenStatusInfo(permissions.screenRecording);
    const granted = permissions.screenRecording === 'granted';
    const busy = state.permissionsBusy;
    const signature = JSON.stringify({
      status: permissions.screenRecording,
      busy: busy,
      accessible: permissions.accessibility,
    });
    if (summaryCache.permission === signature) return;
    summaryCache.permission = signature;
    clear(dom.permissionSlot);

    const card = el('div', { class: 'permission-card' + (granted ? '' : ' is-warning') });
    card.appendChild(
      el('span', { class: 'permission-icon' }, svgIcon(granted ? 'layers' : 'monitor', 18)),
    );
    const body = el('div', { class: 'permission-body' });
    const head = el('div', { class: 'permission-head' });
    head.appendChild(el('h2', { text: 'macOS 实时镜像置顶' }));
    head.appendChild(el('span', { class: badgeToneClass(status.tone), text: status.label }));
    body.appendChild(head);
    body.appendChild(
      el('p', {
        class: 'permission-desc',
        text: granted
          ? '屏幕录制已授权。macOS 不允许第三方应用直接修改其他窗口的层级，TopMost 会以实时镜像悬浮窗实现置顶，原窗口仍可正常使用。'
          : 'macOS 不允许第三方应用直接修改其他窗口的层级，TopMost 需要「屏幕录制」权限来捕获目标窗口画面并显示在置顶的镜像悬浮窗中。授权后请重启应用生效。',
      }),
    );
    const actions = el('div', { class: 'permission-actions' });
    if (!granted) {
      const requestButton = makeButton({
        label: busy ? '请求中…' : '请求屏幕录制权限',
        variant: 'primary',
        size: 'sm',
        onClick: requestScreenPermission,
      });
      if (busy) {
        requestButton.prepend(el('span', { class: 'spinner' }));
        requestButton.classList.add('is-busy');
        requestButton.disabled = true;
      }
      actions.appendChild(requestButton);
    }
    const settingsButton = makeButton({
      label: '打开系统设置',
      icon: 'external',
      variant: granted ? 'ghost' : 'secondary',
      size: 'sm',
      onClick: openScreenSettings,
    });
    actions.appendChild(settingsButton);
    if (granted) {
      actions.appendChild(
        makeButton({
          label: '重新检测',
          icon: 'refresh',
          variant: 'ghost',
          size: 'sm',
          onClick: refreshPermissions,
        }),
      );
    }
    body.appendChild(actions);
    card.appendChild(body);
    dom.permissionSlot.appendChild(card);
  }

  /* ---------------------------------------------------------------------
   * Window actions
   * ------------------------------------------------------------------- */
  async function togglePin(key) {
    if (!state.ready || state.windowActions.has(key)) return;
    const win = findWindow(key);
    if (!win) return;
    const action = win.pinned ? 'unpin' : 'pin';
    state.windowActions.set(key, action);
    const entry = rowCache.get(key);
    if (entry) syncWindowRowActions(entry);

    try {
      const snapshot = await invoke((api) =>
        action === 'pin' ? api.windows.pin(win.id) : api.windows.unpin(win.id),
      );
      applySnapshot(snapshot);
      showToast({
        type: 'success',
        title: action === 'pin' ? '已置顶窗口' : '已取消置顶',
        message: displayWindowTitle(win),
      });
      announce(action === 'pin' ? '窗口已置顶' : '窗口已取消置顶');
    } catch (error) {
      showErrorToast(error, action === 'pin' ? '置顶失败' : '取消置顶失败');
    } finally {
      state.windowActions.delete(key);
      const current = rowCache.get(key);
      if (current) syncWindowRowActions(current);
    }
  }

  async function pinForegroundWindow() {
    if (!state.ready || state.refreshing) return;
    state.refreshing = true;
    updateToolbarState();
    try {
      const result = await invoke((api) => api.windows.pinForeground());
      if (result && result.snapshot) applySnapshot(result.snapshot);
      const win = result && result.window;
      showToast({
        type: 'success',
        title: '已置顶当前窗口',
        message: win ? (win.title ? win.app + ' — ' + win.title : win.app) : '',
      });
      announce('已置顶当前窗口');
    } catch (error) {
      showErrorToast(error, '置顶当前窗口失败');
    } finally {
      state.refreshing = false;
      updateToolbarState();
      updateHeaderMeta();
    }
  }

  async function refreshWindows() {
    if (!state.ready || state.refreshing) return;
    state.refreshing = true;
    updateToolbarState();
    updateHeaderMeta();
    try {
      const snapshot = await invoke((api) => api.windows.refresh());
      applySnapshot(snapshot);
      announce('窗口列表已刷新');
    } catch (error) {
      showErrorToast(error, '刷新窗口列表失败');
    } finally {
      state.refreshing = false;
      updateToolbarState();
      updateHeaderMeta();
    }
  }

  async function unpinAllWindows() {
    if (!state.ready || state.unpinningAll) return;
    const pinned = state.snapshot.windows.filter((item) => item.pinned).length;
    if (!pinned) return;
    state.unpinningAll = true;
    updateToolbarState();
    try {
      const snapshot = await invoke((api) => api.windows.unpinAll());
      applySnapshot(snapshot);
      showToast({
        type: 'success',
        title: '已取消全部置顶',
        message: pinned + ' 个窗口已恢复普通层级',
      });
      announce('已取消全部置顶');
    } catch (error) {
      showErrorToast(error, '批量取消置顶失败');
    } finally {
      state.unpinningAll = false;
      updateToolbarState();
    }
  }

  function clearFilters() {
    state.filter = 'all';
    state.search = '';
    if (dom.searchInput) dom.searchInput.value = '';
    updateChips();
    renderWindowList();
    updateWindowsEmpty();
  }

  function setFilter(filter) {
    if (filter !== 'all' && filter !== 'pinned' && filter !== 'unpinned') return;
    state.filter = filter;
    updateChips();
    renderWindowList();
    updateWindowsEmpty();
  }

  /* ---------------------------------------------------------------------
   * Rules
   * ------------------------------------------------------------------- */
  function renderRules() {
    if (!state.ready) return;
    const rules = state.rules;
    const enabled = rules.filter((rule) => rule.enabled).length;
    const summarySignature = enabled + '/' + rules.length;
    if (summaryCache.rules !== summarySignature) {
      summaryCache.rules = summarySignature;
      clear(dom.rulesSummary);
      if (rules.length === 0) {
        dom.rulesSummary.appendChild(document.createTextNode('还没有创建规则'));
      } else {
        dom.rulesSummary.appendChild(document.createTextNode('共 '));
        dom.rulesSummary.appendChild(el('b', { text: String(rules.length) }));
        dom.rulesSummary.appendChild(
          document.createTextNode(' 条规则 · 按列表顺序从上到下匹配'),
        );
      }
    }

    setHidden(dom.rulesEmpty, rules.length > 0);
    setHidden(dom.rulesScroll, rules.length === 0);
    setHidden(dom.rulesSummary, rules.length === 0);
    clear(dom.rulesList);
    rules.forEach((rule, index) => {
      dom.rulesList.appendChild(buildRuleCard(rule, index, rules.length));
    });
  }

  function buildRuleCard(rule, index, total) {
    const busy = state.ruleBusy.has(rule.id);
    const name = ruleDisplayName(rule);
    const card = el('article', {
      class:
        'rule-card' +
        (rule.enabled ? ' is-enabled' : ' is-disabled') +
        (busy ? ' is-busy' : ''),
      'data-rule-id': rule.id,
    });
    card.appendChild(el('span', { class: 'rule-index', text: String(index + 1), title: '优先级 ' + (index + 1) }));

    const main = el('div', { class: 'rule-main' });
    const head = el('div', { class: 'rule-head' });
    head.appendChild(el('h3', { class: 'rule-name', text: name }));
    if (!rule.enabled) head.appendChild(el('span', { class: 'badge', text: '已停用' }));
    main.appendChild(head);

    const conditions = el('div', { class: 'rule-conditions' });
    for (const key of MATCH_KEYS) {
      const value = rule.match[key];
      if (!value) continue;
      const chip = el('span', { class: 'cond-chip' });
      chip.appendChild(el('b', { text: MATCH_LABELS[key] }));
      chip.appendChild(el('span', { text: value }));
      chip.title = MATCH_LABELS[key] + ': ' + value;
      conditions.appendChild(chip);
    }
    main.appendChild(conditions);

    if (rule.note) {
      const note = el('p', { class: 'rule-note', text: rule.note });
      note.title = rule.note;
      main.appendChild(note);
    }
    main.appendChild(
      el('div', {
        class: 'rule-meta',
        text: '优先级 ' + (index + 1) + ' · 创建于 ' + formatDateShort(rule.createdAt),
      }),
    );
    card.appendChild(main);

    const side = el('div', { class: 'rule-side' });
    const toggle = el('button', {
      class: 'switch' + (busy ? ' is-busy' : ''),
      type: 'button',
      role: 'switch',
      'aria-checked': rule.enabled ? 'true' : 'false',
      'aria-label': (rule.enabled ? '停用规则 ' : '启用规则 ') + name,
      'data-tip': rule.enabled ? '停用规则' : '启用规则',
    });
    toggle.appendChild(el('span', { class: 'switch-knob' }));
    toggle.disabled = busy;
    toggle.addEventListener('click', () => toggleRule(rule.id));
    side.appendChild(toggle);

    const tools = el('div', { class: 'rule-tools' });
    const up = iconButton('chevron-up', '上移规则');
    up.dataset.tip = '上移（提高优先级）';
    up.disabled = index === 0 || state.reordering || busy;
    up.addEventListener('click', () => moveRule(rule.id, -1));
    const down = iconButton('chevron-down', '下移规则');
    down.dataset.tip = '下移（降低优先级）';
    down.disabled = index === total - 1 || state.reordering || busy;
    down.addEventListener('click', () => moveRule(rule.id, 1));
    const edit = iconButton('edit', '编辑规则');
    edit.dataset.tip = '编辑规则';
    edit.disabled = busy;
    edit.addEventListener('click', () => {
      const current = findRule(rule.id);
      if (current) openRuleModal({ rule: current });
    });
    const remove = iconButton('trash', '删除规则', 'is-danger');
    remove.dataset.tip = '删除规则';
    remove.disabled = busy;
    remove.addEventListener('click', () => handleDeleteRule(rule.id));
    tools.appendChild(up);
    tools.appendChild(down);
    tools.appendChild(edit);
    tools.appendChild(remove);
    side.appendChild(tools);
    card.appendChild(side);
    return card;
  }

  async function toggleRule(id) {
    if (!state.ready || state.ruleBusy.has(id)) return;
    const rule = findRule(id);
    if (!rule) return;
    const nextEnabled = !rule.enabled;
    state.ruleBusy.add(id);
    upsertRule(Object.assign({}, rule, { enabled: nextEnabled }));
    try {
      const updated = await invoke((api) => api.rules.setEnabled(id, nextEnabled));
      if (updated) upsertRule(normalizeRules([updated])[0] || rule);
      announce(nextEnabled ? '规则已启用' : '规则已停用');
    } catch (error) {
      upsertRule(rule);
      showErrorToast(error, '更新规则状态失败');
    } finally {
      state.ruleBusy.delete(id);
      renderRules();
    }
  }

  async function moveRule(id, direction) {
    if (!state.ready || state.reordering) return;
    const rules = state.rules.slice();
    const index = rules.findIndex((rule) => rule.id === id);
    if (index === -1) return;
    const target = index + direction;
    if (target < 0 || target >= rules.length) return;
    const previous = state.rules.slice();
    const moved = rules[index];
    rules[index] = rules[target];
    rules[target] = moved;
    state.rules = rules;
    state.reordering = true;
    renderRules();
    try {
      const latest = await invoke((api) =>
        api.rules.reorder(state.rules.map((rule) => rule.id)),
      );
      if (Array.isArray(latest)) state.rules = normalizeRules(latest);
      renderRules();
      renderNav();
      announce('规则顺序已更新');
    } catch (error) {
      state.rules = previous;
      showErrorToast(error, '调整规则顺序失败');
    } finally {
      state.reordering = false;
      renderRules();
    }
  }

  async function handleDeleteRule(id) {
    const rule = findRule(id);
    if (!rule || state.ruleBusy.has(id)) return;
    const confirmed = await confirmAction({
      title: '删除这条规则？',
      message: '「' + ruleDisplayName(rule) + '」将被永久删除，不再自动置顶匹配的窗口。',
      confirmLabel: '删除规则',
      danger: true,
      icon: 'trash',
    });
    if (!confirmed) return;
    state.ruleBusy.add(id);
    renderRules();
    try {
      await invoke((api) => api.rules.remove(id));
      state.rules = state.rules.filter((item) => item.id !== id);
      renderRules();
      renderNav();
      renderHeader();
      showToast({ type: 'success', title: '已删除规则', message: ruleDisplayName(rule) });
      announce('规则已删除');
    } catch (error) {
      showErrorToast(error, '删除规则失败');
    } finally {
      state.ruleBusy.delete(id);
      renderRules();
    }
  }

  function openRuleModal(options) {
    if (!state.ready) return;
    const config = options || {};
    const editing = Boolean(config.rule);
    const prefill = config.prefill || null;
    const current = editing
      ? normalizeRules([config.rule])[0]
      : {
          enabled: true,
          name: prefill && prefill.name ? prefill.name : '',
          note: '',
          match: {
            app: prefill && prefill.app ? prefill.app : '',
            title: prefill && prefill.title ? prefill.title : '',
            path: prefill && prefill.path ? prefill.path : '',
            bundleId: prefill && prefill.bundleId ? prefill.bundleId : '',
          },
        };
    if (!current) return;

    const windows = state.snapshot.windows;
    const apps = uniqueStrings(
      windows.reduce((list, win) => list.concat([win.app, win.process]), []),
    );
    const titles = uniqueStrings(windows.map((win) => win.title));
    const paths = uniqueStrings(windows.map((win) => win.path));
    const bundles = uniqueStrings(windows.map((win) => win.bundleId));

    const form = el('form', { class: 'form-grid', id: 'ruleForm', novalidate: true });
    const error = el('div', { class: 'form-error', hidden: true, role: 'alert' });
    error.appendChild(svgIcon('alert', 14));
    error.appendChild(el('span', { text: '' }));
    form.appendChild(error);

    const nameInput = el('input', {
      class: 'input',
      id: 'ruleName',
      type: 'text',
      maxlength: '120',
      autocomplete: 'off',
      spellcheck: 'false',
      placeholder: '例如：微信主窗口',
    });
    nameInput.value = current.name || '';
    const nameField = el('div', { class: 'form-field form-field--wide' });
    nameField.appendChild(
      el('label', { class: 'form-label', for: 'ruleName' }, [
        document.createTextNode('规则名称'),
        el('span', { class: 'form-optional', text: '可选' }),
      ]),
    );
    nameField.appendChild(nameInput);
    nameField.appendChild(el('p', { class: 'form-hint', text: '不填写时将根据匹配条件自动生成名称。' }));
    form.appendChild(nameField);

    form.appendChild(el('div', { class: 'form-section-title', text: '匹配条件（至少填写一项，均为包含匹配、忽略大小写）' }));

    const fields = [];
    const matchConfig = [
      { key: 'app', datalist: 'ruleAppSuggestions', values: apps, hint: '匹配应用展示名或进程名。' },
      { key: 'title', datalist: 'ruleTitleSuggestions', values: titles, hint: '匹配窗口标题，可留空。' },
      { key: 'path', datalist: 'rulePathSuggestions', values: paths, hint: '匹配可执行文件路径（Windows / Linux）。' },
      { key: 'bundleId', datalist: 'ruleBundleSuggestions', values: bundles, hint: '匹配 macOS Bundle ID。' },
    ];
    const matchInputs = {};
    for (const item of matchConfig) {
      const input = el('input', {
        class: 'input',
        id: 'ruleMatch_' + item.key,
        type: 'text',
        maxlength: '260',
        autocomplete: 'off',
        spellcheck: 'false',
        placeholder: MATCH_PLACEHOLDERS[item.key],
        list: item.datalist,
        'aria-label': MATCH_LABELS[item.key],
      });
      input.value = current.match[item.key] || '';
      input.addEventListener('input', () => {
        input.classList.remove('is-invalid');
        hideFormError();
      });
      matchInputs[item.key] = input;
      const datalist = el('datalist', { id: item.datalist });
      fillDatalist(datalist, item.values);
      const field = el('div', { class: 'form-field' });
      field.appendChild(
        el('label', { class: 'form-label', for: 'ruleMatch_' + item.key, text: MATCH_LABELS[item.key] }),
      );
      field.appendChild(input);
      field.appendChild(datalist);
      field.appendChild(el('p', { class: 'form-hint', text: item.hint }));
      form.appendChild(field);
      fields.push({ input: input, key: item.key });
    }

    const noteInput = el('textarea', {
      class: 'textarea',
      id: 'ruleNote',
      maxlength: '500',
      rows: '3',
      placeholder: '例如：工作时要一直看到聊天窗口',
      spellcheck: 'false',
    });
    noteInput.value = current.note || '';
    const noteField = el('div', { class: 'form-field form-field--wide' });
    noteField.appendChild(
      el('label', { class: 'form-label', for: 'ruleNote' }, [
        document.createTextNode('备注'),
        el('span', { class: 'form-optional', text: '可选' }),
      ]),
    );
    noteField.appendChild(noteInput);
    form.appendChild(noteField);

    const enabledSwitch = el('button', {
      class: 'switch',
      type: 'button',
      role: 'switch',
      'aria-checked': current.enabled ? 'true' : 'false',
      'aria-label': '启用规则',
    });
    enabledSwitch.appendChild(el('span', { class: 'switch-knob' }));
    let enabledValue = current.enabled;
    enabledSwitch.addEventListener('click', () => {
      enabledValue = !enabledValue;
      enabledSwitch.setAttribute('aria-checked', enabledValue ? 'true' : 'false');
    });
    const switchRow = el('div', { class: 'form-switch-row' });
    const switchText = el('div', { class: 'form-switch-text' });
    switchText.appendChild(el('span', { class: 'form-switch-title', text: '立即启用' }));
    switchText.appendChild(
      el('span', {
        class: 'form-switch-desc',
        text: '关闭后规则仍会保存，但暂时不参与自动置顶。',
      }),
    );
    switchRow.appendChild(switchText);
    switchRow.appendChild(enabledSwitch);
    form.appendChild(switchRow);

    const cancelButton = makeButton({ label: '取消', variant: 'secondary' });
    const submitButton = makeButton({
      label: editing ? '保存更改' : '创建规则',
      icon: editing ? 'check' : 'plus',
      variant: 'primary',
    });
    submitButton.setAttribute('type', 'submit');
    submitButton.setAttribute('form', 'ruleForm');

    const modal = openModal({
      title: editing ? '编辑规则' : '新建自动置顶规则',
      subtitle: editing ? '修改匹配条件后立即生效。' : '匹配条件的窗口出现时会自动置顶。',
      size: 'lg',
      body: form,
      footer: [cancelButton, submitButton],
      initialFocus: nameInput,
    });

    function hideFormError() {
      error.hidden = true;
      const label = error.querySelector('span');
      if (label) label.textContent = '';
    }

    function showFormError(message) {
      const label = error.querySelector('span');
      if (label) label.textContent = message;
      error.hidden = false;
    }

    cancelButton.addEventListener('click', () => {
      if (!modal.busy) modal.close();
    });

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (modal.busy) return;
      const match = {
        app: matchInputs.app.value.trim(),
        title: matchInputs.title.value.trim(),
        path: matchInputs.path.value.trim(),
        bundleId: matchInputs.bundleId.value.trim(),
      };
      let hasError = false;
      if (!MATCH_KEYS.some((key) => match[key])) {
        hasError = true;
        showFormError('至少需要填写一个匹配条件：应用名、窗口标题、可执行路径或 Bundle ID。');
        matchInputs.app.classList.add('is-invalid');
        matchInputs.app.focus();
      }
      if (hasError) return;

      const payload = {
        name: nameInput.value.trim(),
        note: noteInput.value.trim(),
        match: match,
        enabled: enabledValue,
      };

      modal.setBusy(true);
      markBusy(submitButton, editing ? '保存中…' : '创建中…');
      cancelButton.disabled = true;
      try {
        let savedRule;
        if (editing) {
          const updated = await invoke((api) => api.rules.update(current.id, payload));
          savedRule = normalizeRules([updated])[0] || null;
          if (savedRule) upsertRule(savedRule);
          showToast({ type: 'success', title: '已保存规则', message: ruleDisplayName(payload) });
        } else {
          const created = await invoke((api) => api.rules.add(payload));
          savedRule = normalizeRules([created])[0] || null;
          if (savedRule) upsertRule(savedRule);
          showToast({
            type: 'success',
            title: '规则已创建',
            message: '匹配的窗口会在出现时自动置顶。',
          });
        }
        renderRules();
        renderNav();
        renderHeader();
        modal.close();
        announce(editing ? '规则已保存' : '规则已创建');
      } catch (errorValue) {
        modal.setBusy(false);
        clearBusy(submitButton);
        cancelButton.disabled = false;
        showFormError(errorMessage(errorValue));
        announce('规则保存失败');
      }
    });
  }

  function fillDatalist(datalist, values) {
    if (!datalist) return;
    clear(datalist);
    const seen = new Set();
    for (const value of values) {
      const text = String(value || '').trim();
      if (!text || seen.has(text)) continue;
      seen.add(text);
      datalist.appendChild(el('option', { value: text }));
      if (seen.size >= 60) break;
    }
  }

  /* ---------------------------------------------------------------------
   * Settings
   * ------------------------------------------------------------------- */
  function isSettingBusy(key) {
    return state.settingBusy.has(key);
  }

  function applySwitch(button, checked, disabled) {
    if (!button) return;
    const nextChecked = checked ? 'true' : 'false';
    if (button.getAttribute('aria-checked') !== nextChecked) {
      button.setAttribute('aria-checked', nextChecked);
    }
    const nextDisabled = Boolean(disabled);
    if (button.disabled !== nextDisabled) button.disabled = nextDisabled;
  }

  function ensurePollOption(ms) {
    if (!dom.pollSelect) return;
    const value = String(ms);
    const found = Array.prototype.some.call(
      dom.pollSelect.options,
      (option) => option.value === value,
    );
    if (!found) {
      dom.pollSelect.appendChild(el('option', { value: value, text: formatSecondsLabel(ms) }));
    }
  }

  function syncSettingsUI() {
    const settings = state.settings;
    const ready = state.ready;

    if (dom.pollSelect) {
      ensurePollOption(settings.pollIntervalMs);
      const value = String(settings.pollIntervalMs);
      if (dom.pollSelect.value !== value) dom.pollSelect.value = value;
      dom.pollSelect.disabled = !ready || isSettingBusy('pollIntervalMs');
    }
    setText(dom.pollHint, '每 ' + formatSeconds(settings.pollIntervalMs) + ' 秒检测一次');

    applySwitch(
      dom.toggleNotify,
      settings.notifyOnAutoPin,
      !ready || isSettingBusy('notifyOnAutoPin'),
    );
    applySwitch(
      dom.toggleCloseToTray,
      settings.closeToTray,
      !ready || isSettingBusy('closeToTray'),
    );

    const launchSupported = state.launchAtLogin.supported !== false;
    applySwitch(
      dom.toggleLaunchAtLogin,
      state.launchAtLogin.enabled,
      !ready || !launchSupported || isSettingBusy('launchAtLogin'),
    );
    toggleClass(dom.launchAtLoginRow, 'is-disabled', !launchSupported);
    setText(
      dom.launchAtLoginHint,
      launchSupported
        ? '登录系统时自动启动 TopMost，并在后台静默运行。'
        : '仅安装后的应用支持开机自启，开发模式下不可用。',
    );

    for (const button of dom.themeOptions) {
      const active = button.dataset.themeValue === settings.theme;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
      button.disabled = !ready || isSettingBusy('theme');
    }

    const isMac = state.platform === 'darwin';
    setHidden(dom.permissionsSection, !isMac);
    if (isMac) syncPermissionRows();

    setText(dom.configPath, state.app && state.app.configPath ? state.app.configPath : '—');
    setText(dom.sidebarVersion, state.app && state.app.version ? 'v' + state.app.version : 'v—');

    setText(dom.aboutVersion, 'v' + ((state.app && state.app.version) || '—'));
    setText(
      dom.aboutPlatform,
      (PLATFORM_LABELS[(state.app && state.app.platform) || state.platform] || '—'),
    );
    setText(dom.aboutArch, (state.app && state.app.arch) || '—');
    setText(dom.aboutElectron, (state.app && state.app.electron) || '—');
    setText(dom.aboutChrome, (state.app && state.app.chrome) || '—');
    setText(dom.aboutNode, (state.app && state.app.node) || '—');

    updateThemeToggleIcon();
  }

  function setStatusPill(node, info) {
    if (!node) return;
    setText(node, info.label);
    node.className =
      'status-pill' +
      (info.tone === 'ok'
        ? ' is-ok'
        : info.tone === 'warn'
          ? ' is-warn'
          : info.tone === 'danger'
            ? ' is-danger'
            : '');
  }

  function syncPermissionRows() {
    const permissions = state.permissions || {};
    const busy = state.permissionsBusy;
    setStatusPill(dom.permScreenStatus, screenStatusInfo(permissions.screenRecording));

    const accessibilityGranted = permissions.eventPosting ?? permissions.accessibility;
    if (accessibilityGranted === true) {
      setStatusPill(dom.permAccessibilityStatus, { label: '已授权', tone: 'ok' });
    } else if (accessibilityGranted === false) {
      setStatusPill(dom.permAccessibilityStatus, { label: '未授权', tone: 'warn' });
    } else {
      setStatusPill(dom.permAccessibilityStatus, { label: '未检测', tone: 'neutral' });
    }

    const granted = permissions.screenRecording === 'granted';
    if (dom.btnRequestScreen) {
      setHidden(dom.btnRequestScreen, granted);
      dom.btnRequestScreen.disabled = busy;
      setText(dom.btnRequestScreen, busy ? '请求中…' : '请求权限');
    }
    if (dom.btnOpenScreenSettings) dom.btnOpenScreenSettings.disabled = busy;
    if (dom.btnOpenAccessibilitySettings) dom.btnOpenAccessibilitySettings.disabled = busy;
    if (dom.btnRequestAccessibility) {
      setHidden(dom.btnRequestAccessibility, accessibilityGranted === true);
      dom.btnRequestAccessibility.disabled = busy;
      setText(dom.btnRequestAccessibility, busy ? '请求中…' : '请求权限');
    }
    if (dom.btnRefreshPermissions) dom.btnRefreshPermissions.disabled = busy;

    setText(
      dom.permissionsNote,
      granted
        ? '屏幕录制已授权。若镜像置顶仍不可用，请尝试重启 TopMost。'
        : '权限变更后需要重启 TopMost 才能生效。',
    );
  }

  function setSaveState(mode) {
    const container = dom.settingsSaveState;
    const label = dom.settingsSaveText;
    if (!container || !label) return;
    window.clearTimeout(saveStateTimer);
    container.classList.remove('is-saving', 'is-saved');
    if (state.settingBusy.size > 0 || mode === 'saving') {
      container.classList.add('is-saving');
      setText(label, '正在保存…');
      return;
    }
    if (mode === 'saved') {
      state.everSaved = true;
      container.classList.add('is-saved');
      setText(label, '已保存');
      saveStateTimer = window.setTimeout(() => {
        container.classList.remove('is-saved');
        setText(label, '所有更改自动保存');
      }, 1700);
      return;
    }
    setText(label, '所有更改自动保存');
  }

  async function saveSetting(key, value) {
    if (!state.ready || isSettingBusy(key)) return false;
    const previous = Object.assign({}, state.settings);
    state.settingBusy.add(key);
    setSettings(Object.assign({}, state.settings, { [key]: value }));
    setSaveState('saving');
    let succeeded = false;
    try {
      const next = await invoke((api) => api.settings.update({ [key]: value }));
      state.settings = normalizeSettings(next);
      applyTheme(state.settings.theme);
      succeeded = true;
    } catch (error) {
      state.settings = previous;
      applyTheme(previous.theme);
      showErrorToast(error, '保存设置失败');
    } finally {
      state.settingBusy.delete(key);
      syncSettingsUI();
      setSaveState(succeeded ? 'saved' : '');
    }
    return succeeded;
  }

  async function saveLaunchAtLogin(enabled) {
    if (!state.ready || isSettingBusy('launchAtLogin')) return;
    if (!state.launchAtLogin.supported) {
      showToast({
        type: 'info',
        title: '当前不可用',
        message: '仅安装后的应用支持开机自启，开发模式下无法设置。',
      });
      return;
    }
    const previous = Object.assign({}, state.launchAtLogin);
    const previousSettings = Object.assign({}, state.settings);
    state.settingBusy.add('launchAtLogin');
    state.launchAtLogin = Object.assign({}, state.launchAtLogin, { enabled: Boolean(enabled) });
    state.settings = Object.assign({}, state.settings, { launchAtLogin: Boolean(enabled) });
    setSaveState('saving');
    syncSettingsUI();
    let succeeded = false;
    try {
      const data = await invoke((api) => api.launchAtLogin.set(Boolean(enabled)));
      state.launchAtLogin = normalizeLaunchAtLogin({
        enabled: data && data.enabled !== undefined ? data.enabled : enabled,
        supported: previous.supported,
      });
      succeeded = true;
    } catch (error) {
      state.launchAtLogin = previous;
      state.settings = previousSettings;
      showErrorToast(error, '设置开机自启失败');
    } finally {
      state.settingBusy.delete('launchAtLogin');
      syncSettingsUI();
      setSaveState(succeeded ? 'saved' : '');
    }
  }

  /* ---------------------------------------------------------------------
   * Permissions
   * ------------------------------------------------------------------- */
  async function requestScreenPermission() {
    if (!state.ready || state.permissionsBusy) return;
    state.permissionsBusy = true;
    renderPermissionCard();
    syncSettingsUI();
    try {
      const permissions = await invoke((api) => api.permissions.requestScreen());
      setPermissions(permissions);
      if (permissions.screenRecording === 'granted') {
        showToast({
          type: 'success',
          title: '屏幕录制权限已授权',
          message: '已可以开始使用实时镜像置顶。',
        });
      } else {
        showToast({
          type: 'info',
          title: '需要手动授权',
          message: '请在「系统设置 → 隐私与安全性 → 屏幕录制」中允许 TopMost，然后重启应用。',
        });
      }
    } catch (error) {
      showErrorToast(error, '请求屏幕录制权限失败');
      try {
        const permissions = await invoke((api) => api.permissions.get());
        setPermissions(permissions);
      } catch (_refreshError) {
        /* ignore refresh failure */
      }
    } finally {
      state.permissionsBusy = false;
      summaryCache.permission = '';
      renderPermissionCard();
      syncSettingsUI();
    }
  }

  async function requestAccessibilityPermission() {
    if (!state.ready || state.permissionsBusy) return;
    state.permissionsBusy = true;
    syncSettingsUI();
    try {
      const permissions = await invoke((api) => api.permissions.requestAccessibility());
      setPermissions(permissions);
      const granted = permissions.eventPosting ?? permissions.accessibility;
      if (granted === true) {
        showToast({
          type: 'success',
          title: '辅助功能已授权',
          message: '现在可以直接在置顶的镜像悬浮窗中操作原窗口。',
        });
      } else {
        showToast({
          type: 'info',
          title: '需要手动授权',
          message: '请在「系统设置 → 隐私与安全性 → 辅助功能」中勾选 TopMost / topmost-mac，然后回到 TopMost 重新点击「请求权限」。',
        });
        try {
          await invoke((api) => api.permissions.openAccessibilitySettings());
        } catch (_error) {
          /* ignore */
        }
      }
    } catch (error) {
      showErrorToast(error, '请求辅助功能权限失败');
    } finally {
      state.permissionsBusy = false;
      summaryCache.permission = '';
      renderPermissionCard();
      syncSettingsUI();
    }
  }

  async function refreshPermissions() {
    if (state.permissionsBusy) return;
    state.permissionsBusy = true;
    renderPermissionCard();
    syncSettingsUI();
    try {
      const permissions = await invoke((api) => api.permissions.get());
      setPermissions(permissions);
      announce('权限状态已刷新');
    } catch (error) {
      showErrorToast(error, '读取权限状态失败');
    } finally {
      state.permissionsBusy = false;
      summaryCache.permission = '';
      renderPermissionCard();
      syncSettingsUI();
    }
  }

  async function openScreenSettings() {
    try {
      await invoke((api) => api.permissions.openScreenSettings());
      announce('已打开系统设置');
    } catch (error) {
      showErrorToast(error, '打开系统设置失败');
    }
  }

  async function openAccessibilitySettings() {
    try {
      await invoke((api) => api.permissions.openAccessibilitySettings());
      announce('已打开系统设置');
    } catch (error) {
      showErrorToast(error, '打开系统设置失败');
    }
  }

  /* ---------------------------------------------------------------------
   * Data / app actions
   * ------------------------------------------------------------------- */
  async function openConfigDir() {
    try {
      await invoke((api) => api.openConfigDir());
      announce('已打开配置目录');
    } catch (error) {
      showErrorToast(error, '打开配置目录失败');
    }
  }

  async function resetAllData() {
    if (!state.ready || state.resetting) return;
    const confirmed = await confirmAction({
      title: '重置所有数据？',
      message: '所有自动置顶规则将被删除，设置将恢复默认值。已置顶的窗口不会被立即取消。',
      note: '已启用的系统「开机自启」项不会被自动移除，可在此处重新关闭。',
      confirmLabel: '重置数据',
      danger: true,
      icon: 'trash',
    });
    if (!confirmed) return;
    state.resetting = true;
    markBusy(dom.btnResetData, '重置中…');
    try {
      const result = await invoke((api) => api.resetData());
      state.rules = normalizeRules(result && result.rules);
      setSettings(result && result.settings);
      summaryCache.rules = '';
      renderRules();
      renderNav();
      renderHeader();
      try {
        const launch = await invoke((api) => api.launchAtLogin.get());
        state.launchAtLogin = normalizeLaunchAtLogin(launch);
      } catch (_error) {
        /* ignore */
      }
      try {
        const snapshot = await invoke((api) => api.windows.refresh());
        applySnapshot(snapshot);
      } catch (_error) {
        /* ignore */
      }
      showToast({ type: 'success', title: '已重置所有数据', message: '规则与设置已恢复默认值。' });
      announce('数据已重置');
    } catch (error) {
      showErrorToast(error, '重置数据失败');
    } finally {
      state.resetting = false;
      clearBusy(dom.btnResetData);
    }
  }

  async function quitApp() {
    const confirmed = await confirmAction({
      title: '退出 TopMost？',
      message: '退出后，自动置顶与镜像悬浮窗都会停止工作。',
      note: '关闭主窗口只会最小化到托盘；这里将完全退出应用。',
      confirmLabel: '退出应用',
      danger: true,
      icon: 'power',
    });
    if (!confirmed) return;
    try {
      await invoke((api) => api.quit());
    } catch (error) {
      showErrorToast(error, '退出应用失败');
    }
  }

  /* ---------------------------------------------------------------------
   * Bootstrap
   * ------------------------------------------------------------------- */
  function hydrate(data) {
    const payload = data && typeof data === 'object' ? data : {};
    state.app = normalizeApp(payload.app);
    setPlatform(state.app.platform || (payload.snapshot && payload.snapshot.platform) || state.platform);
    state.capabilities =
      payload.capabilities && typeof payload.capabilities === 'object'
        ? payload.capabilities
        : (payload.snapshot && payload.snapshot.capabilities) || {};
    state.settings = normalizeSettings(payload.settings);
    state.rules = normalizeRules(payload.rules);
    const incomingSnapshot = normalizeSnapshot(payload.snapshot);
    const existing = state.snapshot;
    if (
      existing &&
      existing.lastUpdatedAt &&
      incomingSnapshot.lastUpdatedAt &&
      Date.parse(existing.lastUpdatedAt) > Date.parse(incomingSnapshot.lastUpdatedAt)
    ) {
      state.snapshot = existing;
    } else {
      state.snapshot = incomingSnapshot;
    }
    state.permissions = normalizePermissions(payload.permissions, state.platform);
    state.launchAtLogin = normalizeLaunchAtLogin(payload.launchAtLogin);
    applyTheme(state.settings.theme);
    summaryCache.rules = '';
    summaryCache.banners = '';
    summaryCache.permission = '';
  }

  function renderAll() {
    setPlatform(state.platform);
    renderNav();
    renderHeader();
    renderSidebarStatus();
    renderWindows();
    renderRules();
    syncSettingsUI();
    renderPermissionCard();
    updateThemeToggleIcon();
  }

  function showFatal(config) {
    const options = config || {};
    setText(dom.fatalTitle, options.title || '无法加载 TopMost');
    setText(dom.fatalMessage, options.message || '初始化失败，请重试。');
    setText(dom.fatalHint, options.hint || '');
    setHidden(dom.fatalScreen, false);
    const retryable = options.retryable !== false;
    setHidden(dom.btnFatalRetry, !retryable);
    if (retryable) dom.btnFatalRetry.focus();
  }

  function hideFatal() {
    setHidden(dom.fatalScreen, true);
  }

  async function boot() {
    initTooltips();
    wireStaticEvents();
    subscribeEvents();
    if (!bridge()) {
      showFatal({
        title: '无法连接桌面主进程',
        message: '当前页面没有检测到 TopMost 的桌面接口，请通过 TopMost 桌面应用启动，而不是在浏览器中直接打开。',
        hint: '如果你是从源码运行，请使用 npm start 或 npm run dev。',
        retryable: false,
      });
      return;
    }
    if (state.booting) return;
    state.booting = true;
    try {
      const data = await invoke((api) => api.bootstrap());
      hydrate(data);
      state.ready = true;
      state.booted = true;
      hideFatal();
      renderAll();
      announce('TopMost 已就绪');
    } catch (error) {
      state.ready = false;
      showFatal({
        title: '初始化失败',
        message: errorMessage(error),
        hint: '请点击「重新尝试」。如果问题持续出现，请检查配置目录中的 config.json 是否可写。',
        retryable: true,
      });
    } finally {
      state.booting = false;
    }
  }

  /* ---------------------------------------------------------------------
   * Event subscriptions
   * ------------------------------------------------------------------- */
  function safeSubscribe(subscribe, handler) {
    try {
      if (typeof subscribe === 'function') {
        subscribe((payload) => {
          try {
            handler(payload);
          } catch (_error) {
            /* never let a renderer error break the IPC listener */
          }
        });
      }
    } catch (_error) {
      /* ignore subscription errors */
    }
  }

  function subscribeEvents() {
    if (state.eventsWired) return;
    const api = bridge();
    if (!api) return;
    state.eventsWired = true;

    safeSubscribe(api.onSnapshot, (payload) => applySnapshot(payload));
    safeSubscribe(api.onRules, (payload) => setRules(payload));
    safeSubscribe(api.onSettings, (payload) => setSettings(payload));
    safeSubscribe(api.onPermissions, (payload) => setPermissions(payload));
    safeSubscribe(api.onToast, (payload) => {
      if (!payload || typeof payload !== 'object') return;
      showToast({
        type: payload.type,
        title: payload.title,
        message: payload.message,
      });
    });
    safeSubscribe(api.onWindowState, (payload) => {
      state.windowState = {
        maximized: Boolean(payload && payload.maximized),
        fullScreen: Boolean(payload && payload.fullScreen),
      };
      document.documentElement.dataset.windowMaximized = state.windowState.maximized
        ? 'true'
        : 'false';
    });
  }

  /* ---------------------------------------------------------------------
   * Static event wiring
   * ------------------------------------------------------------------- */
  function wireStaticEvents() {
    if (state.wired) return;
    state.wired = true;

    for (const item of dom.navItems) {
      item.addEventListener('click', () => setPage(item.dataset.page));
    }

    for (const chip of dom.chips) {
      chip.addEventListener('click', () => setFilter(chip.dataset.filter));
    }

    if (dom.searchInput) {
      dom.searchInput.addEventListener('input', () => {
        state.search = dom.searchInput.value;
        updateChips();
        renderWindowList();
        updateWindowsEmpty();
      });
      dom.searchInput.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          clearFilters();
        }
      });
    }
    if (dom.searchClear) {
      dom.searchClear.addEventListener('click', () => {
        state.search = '';
        if (dom.searchInput) {
          dom.searchInput.value = '';
          dom.searchInput.focus();
        }
        updateChips();
        renderWindowList();
        updateWindowsEmpty();
      });
    }

    if (dom.btnRefresh) dom.btnRefresh.addEventListener('click', refreshWindows);
    if (dom.btnUnpinAll) dom.btnUnpinAll.addEventListener('click', unpinAllWindows);
    if (dom.btnPinForeground) dom.btnPinForeground.addEventListener('click', pinForegroundWindow);

    if (dom.windowsEmptyPrimary) {
      dom.windowsEmptyPrimary.addEventListener('click', () => {
        if (state.emptyVariant === 'filter') clearFilters();
        else refreshWindows();
      });
    }
    if (dom.windowsEmptySecondary) {
      dom.windowsEmptySecondary.addEventListener('click', clearFilters);
    }

    if (dom.btnNewRule) dom.btnNewRule.addEventListener('click', () => openRuleModal({}));
    if (dom.btnNewRuleEmpty) {
      dom.btnNewRuleEmpty.addEventListener('click', () => openRuleModal({}));
    }

    if (dom.btnThemeToggle) dom.btnThemeToggle.addEventListener('click', cycleTheme);

    if (dom.pollSelect) {
      dom.pollSelect.addEventListener('change', () => {
        const value = Number(dom.pollSelect.value);
        if (Number.isFinite(value)) saveSetting('pollIntervalMs', value);
      });
    }
    if (dom.toggleNotify) {
      dom.toggleNotify.addEventListener('click', () => {
        saveSetting('notifyOnAutoPin', !state.settings.notifyOnAutoPin);
      });
    }
    if (dom.toggleCloseToTray) {
      dom.toggleCloseToTray.addEventListener('click', () => {
        saveSetting('closeToTray', !state.settings.closeToTray);
      });
    }
    if (dom.toggleLaunchAtLogin) {
      dom.toggleLaunchAtLogin.addEventListener('click', () => {
        saveLaunchAtLogin(!state.launchAtLogin.enabled);
      });
    }
    for (const button of dom.themeOptions) {
      button.addEventListener('click', () => {
        const theme = button.dataset.themeValue;
        if (theme === state.settings.theme) return;
        saveSetting('theme', theme);
      });
    }

    if (dom.btnRequestScreen) {
      dom.btnRequestScreen.addEventListener('click', requestScreenPermission);
    }
    if (dom.btnOpenScreenSettings) {
      dom.btnOpenScreenSettings.addEventListener('click', openScreenSettings);
    }
    if (dom.btnOpenAccessibilitySettings) {
      dom.btnOpenAccessibilitySettings.addEventListener('click', openAccessibilitySettings);
    }
    if (dom.btnRequestAccessibility) {
      dom.btnRequestAccessibility.addEventListener('click', requestAccessibilityPermission);
    }
    if (dom.btnRefreshPermissions) {
      dom.btnRefreshPermissions.addEventListener('click', refreshPermissions);
    }

    if (dom.btnOpenConfig) dom.btnOpenConfig.addEventListener('click', openConfigDir);
    if (dom.btnOpenConfigSide) dom.btnOpenConfigSide.addEventListener('click', openConfigDir);
    if (dom.btnOpenConfigAbout) dom.btnOpenConfigAbout.addEventListener('click', openConfigDir);
    if (dom.btnResetData) dom.btnResetData.addEventListener('click', resetAllData);
    if (dom.btnLicense) dom.btnLicense.addEventListener('click', openLicenseModal);
    if (dom.btnQuitAbout) dom.btnQuitAbout.addEventListener('click', quitApp);
    if (dom.btnQuitSide) dom.btnQuitSide.addEventListener('click', quitApp);

    if (dom.btnFatalRetry) {
      dom.btnFatalRetry.addEventListener('click', () => {
        hideFatal();
        boot();
      });
    }

    if (typeof themeMedia.addEventListener === 'function') {
      themeMedia.addEventListener('change', () => {
        if (state.settings.theme === 'system') {
          applyTheme('system');
          renderHeader();
        }
      });
    } else if (typeof themeMedia.addListener === 'function') {
      themeMedia.addListener(() => {
        if (state.settings.theme === 'system') applyTheme('system');
      });
    }

    document.addEventListener('keydown', handleGlobalKeydown);
    window.setInterval(updateRelativeTimes, 5000);
  }

  function handleGlobalKeydown(event) {
    if (activeModal) return;
    const meta = event.metaKey || event.ctrlKey;
    const key = String(event.key || '');
    const target = event.target;
    const editing =
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable);

    if (meta && (key === 'r' || key === 'R') && !event.altKey) {
      if (state.page !== 'windows' || activeModal) return;
      event.preventDefault();
      refreshWindows();
      return;
    }
    if (meta && (key === 'f' || key === 'F')) {
      if (state.page !== 'windows') setPage('windows');
      if (dom.searchInput) {
        event.preventDefault();
        dom.searchInput.focus();
        dom.searchInput.select();
      }
      return;
    }
    if (meta && (key === '1' || key === '2' || key === '3')) {
      event.preventDefault();
      setPage(key === '1' ? 'windows' : key === '2' ? 'rules' : 'settings');
      return;
    }
    if (meta && (key === ',' || key === '，')) {
      event.preventDefault();
      setPage('settings');
      return;
    }
    if (key === 'Escape' && !activeModal) {
      if (state.search) {
        event.preventDefault();
        clearFilters();
        return;
      }
      if (dom.searchInput && document.activeElement === dom.searchInput) {
        dom.searchInput.blur();
        return;
      }
      clearWindowSelection();
      if (state.page !== 'windows') setPage('windows');
      return;
    }
    if (state.page === 'windows' && !editing && (key === 'ArrowDown' || key === 'ArrowUp')) {
      event.preventDefault();
      moveWindowSelection(key === 'ArrowDown' ? 1 : -1);
      return;
    }
    if (state.page === 'windows' && !editing && key === 'Enter' && selectedWindowKey) {
      event.preventDefault();
      togglePin(selectedWindowKey);
      return;
    }
    if (key === '/' && !editing && !meta) {
      if (state.page !== 'windows') setPage('windows');
      if (dom.searchInput) {
        event.preventDefault();
        dom.searchInput.focus();
      }
    }
  }

  /* ---------------------------------------------------------------------
   * Go
   * ------------------------------------------------------------------- */
  boot();
})();
