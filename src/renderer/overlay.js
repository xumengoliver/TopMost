'use strict';

(() => {
  const video = document.getElementById('mirror');
  const loading = document.getElementById('loading');
  const errorLayer = document.getElementById('error');
  const errorMessage = document.getElementById('error-message');
  const retryButton = document.getElementById('retry');
  const openSettingsButton = document.getElementById('open-settings');
  const closeErrorButton = document.getElementById('close-error');
  const closeButton = document.getElementById('close');
  const followButton = document.getElementById('follow');
  const followLabel = document.getElementById('follow-label');
  const opacityInput = document.getElementById('opacity');
  const targetIcon = document.getElementById('target-icon');
  const targetTitle = document.getElementById('target-title');
  const interactionHint = document.getElementById('interaction-hint');
  const interactionText = document.getElementById('interaction-text');
  const interactionEnable = document.getElementById('interaction-enable');
  const operateButton = document.getElementById('operate');

  let initData = null;
  let stream = null;
  let starting = false;
  let following = true;
  let opacityTimer = null;
  let interaction = { available: false, permitted: false, enabled: true };
  let permissionRequesting = false;
  let pendingMove = null;
  let moveTimer = null;
  let clickState = { time: 0, x: 0, y: 0, count: 0 };

  function showLoading() {
    loading.classList.remove('is-hidden');
    errorLayer.classList.add('is-hidden');
  }

  function showError(message) {
    loading.classList.add('is-hidden');
    errorLayer.classList.remove('is-hidden');
    errorMessage.textContent = message || '未知错误';
  }

  function showVideo() {
    loading.classList.add('is-hidden');
    errorLayer.classList.add('is-hidden');
  }

  function setTitle(app, title, icon) {
    const displayTitle = String(title || '').trim() || String(app || '').trim() || '窗口';
    targetTitle.textContent = displayTitle;
    targetTitle.title = [app, title].filter(Boolean).join(' — ');
    document.title = displayTitle;
    if (targetIcon) {
      const value = typeof icon === 'string' && icon.startsWith('data:image/') ? icon : '';
      if (value) {
        targetIcon.src = value;
        targetIcon.hidden = false;
      } else {
        targetIcon.removeAttribute('src');
        targetIcon.hidden = true;
      }
    }
  }

  function setInteraction(state, errorMessage) {
    interaction = { ...interaction, ...(state || {}) };
    const isMac = /Mac/i.test(navigator.platform || navigator.userAgent);
    const exitShortcut = isMac ? '⌘⌥O' : 'Ctrl+Alt+O';
    document.body.classList.toggle('is-pass-through', Boolean(interaction.passThrough));
    if (operateButton) {
      operateButton.textContent = interaction.passThrough ? '退出操作' : '操作';
      operateButton.classList.toggle('is-active', Boolean(interaction.passThrough));
    }
    if (interaction.passThrough) {
      interactionHint.classList.remove('is-hidden');
      interactionText.textContent = '操作模式 · 鼠标/键盘直接作用于原窗口 · ' + exitShortcut + ' 退出';
      interactionEnable.hidden = true;
      return;
    }
    if (!interaction.available) {
      interactionText.textContent = errorMessage || '输入组件不可用，镜像为只读模式';
      interactionEnable.hidden = true;
      interactionHint.classList.remove('is-hidden');
      return;
    }
    if (interaction.permitted) {
      interactionHint.classList.add('is-hidden');
      return;
    }
    interactionText.textContent = errorMessage || '镜像只读 · 授权辅助功能后可直接操作窗口';
    interactionEnable.hidden = false;
    interactionEnable.textContent = permissionRequesting ? '请求中…' : '启用操作';
    interactionHint.classList.remove('is-hidden');
  }

  async function requestAccessibility() {
    if (permissionRequesting) return false;
    permissionRequesting = true;
    setInteraction(interaction, '正在请求辅助功能权限…');
    const result = await window.overlayApi.requestAccessibility();
    permissionRequesting = false;
    if (!result || !result.ok) {
      setInteraction(interaction, result?.error?.message || '请求权限失败');
      return false;
    }
    const data = result.data || {};
    if (data.permitted) {
      setInteraction(data);
      return true;
    }
    setInteraction(data, '请在 系统设置 → 隐私与安全性 → 辅助功能 中勾选 TopMost / topmost-mac，然后再次点击「启用操作」');
    window.overlayApi.openAccessibilitySettings();
    return false;
  }

  async function toggleOperationMode() {
    if (interaction.passThrough) {
      const result = await window.overlayApi.setPassThrough(false);
      if (result?.ok && result.data) setInteraction(result.data);
      return;
    }
    if (!interaction.permitted) {
      const granted = await requestAccessibility();
      if (!granted) return;
    }
    const result = await window.overlayApi.setPassThrough(true);
    if (!result || !result.ok) {
      setInteraction(interaction, result?.error?.message || '无法进入操作模式');
      return;
    }
    setInteraction(result.data || { passThrough: true });
  }

  function setFollowing(value) {
    following = Boolean(value);
    followLabel.textContent = following ? '跟随中' : '自由移动';
    followButton.classList.toggle('is-off', !following);
    followButton.title = following
      ? '跟随中：拖动悬浮窗会同步移动原窗口；点击切换为自由镜像'
      : '自由移动：悬浮窗独立于原窗口（会出现两个窗口）；点击恢复跟随';
  }

  function videoPoint(event) {
    const rect = video.getBoundingClientRect();
    const vw = video.videoWidth || 0;
    const vh = video.videoHeight || 0;
    if (!rect.width || !rect.height || !vw || !vh) return null;
    const elementAspect = rect.width / rect.height;
    const videoAspect = vw / vh;
    let width;
    let height;
    let left;
    let top;
    if (videoAspect > elementAspect) {
      width = rect.width;
      height = rect.width / videoAspect;
      left = rect.left;
      top = rect.top + (rect.height - height) / 2;
    } else {
      height = rect.height;
      width = rect.height * videoAspect;
      left = rect.left + (rect.width - width) / 2;
      top = rect.top;
    }
    const u = (event.clientX - left) / width;
    const v = (event.clientY - top) / height;
    if (!Number.isFinite(u) || !Number.isFinite(v) || u < 0 || u > 1 || v < 0 || v > 1) return null;
    return { u, v };
  }

  function pointerPayload(point, extra) {
    return { u: point.u, v: point.v, ...extra };
  }

  function nextClickCount(event) {
    const now = performance.now();
    const close = Math.hypot(event.clientX - clickState.x, event.clientY - clickState.y) < 6;
    if (now - clickState.time < 420 && close) clickState.count = Math.min(3, clickState.count + 1);
    else clickState.count = 1;
    clickState.time = now;
    clickState.x = event.clientX;
    clickState.y = event.clientY;
    return clickState.count;
  }

  function sendPointer(payload) {
    if (!interaction.permitted || !interaction.enabled) return;
    window.overlayApi.pointer(payload);
  }

  function flushMove() {
    moveTimer = null;
    if (!pendingMove) return;
    const point = pendingMove;
    pendingMove = null;
    sendPointer(pointerPayload(point, { type: 'move' }));
  }

  function bindInteraction() {
    video.addEventListener('pointermove', (event) => {
      if (event.pointerType === 'touch') return;
      const point = videoPoint(event);
      if (!point) return;
      pendingMove = point;
      if (!moveTimer) moveTimer = setTimeout(flushMove, 16);
    });
    video.addEventListener('pointerdown', (event) => {
      if (errorLayer.classList.contains('is-hidden') === false) return;
      const point = videoPoint(event);
      if (!point) return;
      event.preventDefault();
      const button = event.button;
      const type = button === 2 ? 'rightDown' : button === 1 ? 'middleDown' : 'down';
      const clickCount = button === 0 ? nextClickCount(event) : 1;
      try {
        video.setPointerCapture(event.pointerId);
      } catch {
        // ignore
      }
      sendPointer(pointerPayload(point, { type, button, clickCount }));
    });
    const finishPointer = (event) => {
      const point = videoPoint(event);
      if (!point && !video.hasPointerCapture?.(event.pointerId)) return;
      const button = event.button;
      const type = button === 2 ? 'rightUp' : button === 1 ? 'middleUp' : 'up';
      if (point) sendPointer(pointerPayload(point, { type, button, clickCount: 1 }));
      try {
        video.releasePointerCapture(event.pointerId);
      } catch {
        // ignore
      }
    };
    video.addEventListener('pointerup', finishPointer);
    video.addEventListener('pointercancel', finishPointer);
    video.addEventListener('wheel', (event) => {
      if (!interaction.permitted || !interaction.enabled) return;
      event.preventDefault();
      const point = videoPoint(event);
      if (!point) return;
      sendPointer(
        pointerPayload(point, {
          type: 'scroll',
          deltaX: event.deltaX,
          deltaY: event.deltaY,
        }),
      );
    }, { passive: false });
    video.addEventListener('contextmenu', (event) => event.preventDefault());
    video.addEventListener('dragstart', (event) => event.preventDefault());
    window.overlayApi.onInteraction((state) => {
      if (state && state.permitted) permissionRequesting = false;
      setInteraction(state);
    });
    interactionEnable.addEventListener('click', () => toggleOperationMode());
    if (operateButton) operateButton.addEventListener('click', () => toggleOperationMode());
  }

  async function startCapture() {
    if (starting || !initData) return;
    starting = true;
    showLoading();
    if (stream) {
      for (const track of stream.getTracks()) track.stop();
      stream = null;
    }
    video.srcObject = null;

    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          mandatory: {
            chromeMediaSource: 'desktop',
            chromeMediaSourceId: initData.sourceId,
            maxWidth: 8192,
            maxHeight: 8192,
            maxFrameRate: 30,
          },
        },
      });
      video.srcObject = stream;
      await video.play().catch(() => {});
      showVideo();
      window.overlayApi.ready();
    } catch (error) {
      const message = String(error?.message || error);
      let friendly = message;
      if (/permission|not allowed|denied/i.test(message)) {
        friendly = '需要屏幕录制权限才能显示该窗口。请在 系统设置 → 隐私与安全性 → 屏幕录制 中勾选 TopMost，然后重启应用。';
      } else if (/could not start|capture|NotFound/i.test(message)) {
        friendly = '无法获取窗口画面，目标窗口可能已最小化或关闭。';
      }
      window.overlayApi.reportError(friendly, 'capture_failed');
      showError(friendly);
    } finally {
      starting = false;
    }
  }

  function bindEvents() {
    closeButton.addEventListener('click', () => window.overlayApi.close());
    closeErrorButton.addEventListener('click', () => window.overlayApi.close());
    retryButton.addEventListener('click', () => startCapture());
    openSettingsButton.addEventListener('click', () => window.overlayApi.openScreenSettings());
    followButton.addEventListener('click', () => {
      const next = !following;
      setFollowing(next);
      window.overlayApi.setFollowing(next);
    });
    opacityInput.addEventListener('input', () => {
      const value = Number(opacityInput.value) / 100;
      clearTimeout(opacityTimer);
      opacityTimer = setTimeout(() => window.overlayApi.setOpacity(value), 80);
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !errorLayer.classList.contains('is-hidden')) {
        window.overlayApi.close();
      }
    });
    window.overlayApi.onState((state) => {
      if (!state) return;
      if (typeof state.following === 'boolean') setFollowing(state.following);
      if (state.target) setTitle(state.target.app, state.target.title, state.target.icon);
      if (typeof state.opacity === 'number') opacityInput.value = String(Math.round(state.opacity * 100));
    });
  }

  async function boot() {
    bindEvents();
    setFollowing(true);
    const result = await window.overlayApi.init();
    if (!result || !result.ok) {
      showError(result?.error?.message || '无法初始化悬浮窗');
      return;
    }
    initData = result.data;
    setTitle(initData.target?.app, initData.target?.title, initData.target?.icon);
    setFollowing(initData.following !== false);
    opacityInput.value = String(Math.round((initData.opacity ?? 1) * 100));
    setInteraction(initData.interaction || { available: false, permitted: false, enabled: true });
    bindInteraction();
    await startCapture();
  }

  boot();
})();
