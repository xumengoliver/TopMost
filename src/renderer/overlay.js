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
  const targetApp = document.getElementById('target-app');
  const targetTitle = document.getElementById('target-title');

  let initData = null;
  let stream = null;
  let starting = false;
  let following = true;
  let opacityTimer = null;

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

  function setTitle(app, title) {
    targetApp.textContent = app || '窗口';
    targetTitle.textContent = title || '';
    document.title = `TopMost · ${app || '悬浮窗'}`;
  }

  function setFollowing(value) {
    following = Boolean(value);
    followLabel.textContent = following ? '跟随中' : '自由移动';
    followButton.classList.toggle('is-off', !following);
    followButton.title = following ? '点击后可自由拖动/缩放悬浮窗' : '点击恢复跟随原窗口';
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
      if (state.target) setTitle(state.target.app, state.target.title);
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
    setTitle(initData.target?.app, initData.target?.title);
    setFollowing(initData.following !== false);
    opacityInput.value = String(Math.round((initData.opacity ?? 1) * 100));
    await startCapture();
  }

  boot();
})();
