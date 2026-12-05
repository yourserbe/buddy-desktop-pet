/**
 * 壁纸分区：网页壁纸 / 视频壁纸双类别（分段控件与形象 2D/3D 同款交互）。
 * - 网页壁纸内置「默认天气壁纸」（随应用分发，主进程下发绝对路径）；
 * - 两类均支持选择本地文件；应用/关闭共用底部操作区。
 * - 主进程 wallpaper 配置是唯一事实源：activate 时拉取，广播时同步。
 */

import { $, unwrap } from '../shared/ui.js';

/** @type {string} 内置默认天气壁纸绝对路径（getState 下发，apply 时直接使用）。 */
let builtinPath = '';

/** @type {{mode: string, path: string}} 主进程已保存的壁纸配置镜像。 */
let saved = { mode: 'off', path: '' };

/** @type {{html: string, video: string}} 本次会话各类别新选择的文件（应用前暂存）。 */
const selected = { html: '', video: '' };

/** @type {string} 当前分段选中的类别。 */
let activeKind = 'html';

/**
 * 初始化壁纸分区。
 * @param {HTMLElement} root #view-wallpaper 根节点
 * @returns {{activate: function}} 视图控制器
 */
export function initWallpaper(root) {
  const kindBtns = $$switch(root);
  const paneHtml = $('#wp-pane-html', root);
  const paneVideo = $('#wp-pane-video', root);
  const pathHtml = $('#wp-path-html', root);
  const pathVideo = $('#wp-path-video', root);
  const applyBtn = $('#wp-apply', root);
  const offBtn = $('#wp-off', root);
  const statusNode = $('#wp-status', root);

  function $$switch(scope) {
    return Array.from(scope.querySelectorAll('.type-btn[data-kind]'));
  }

  /** 切换网页 / 视频分段（纯 UI，不影响主进程配置）。 */
  function switchKind(kind) {
    activeKind = kind === 'video' ? 'video' : 'html';
    kindBtns.forEach((btn) => btn.classList.toggle('is-active', btn.dataset.kind === activeKind));
    paneHtml.classList.toggle('is-hidden', activeKind !== 'html');
    paneVideo.classList.toggle('is-hidden', activeKind !== 'video');
    statusNode.textContent = '';
  }

  /**
   * 按类别渲染路径行：优先本次新选择，其次已保存配置。
   * @param {string} kind 'html' | 'video'
   */
  function renderPath(kind) {
    const node = kind === 'video' ? pathVideo : pathHtml;
    if (selected[kind]) {
      node.textContent = `已选择：${selected[kind]}`;
    } else if (saved.mode === kind && saved.path) {
      node.textContent = `当前：${saved.path}`;
    } else {
      node.textContent = kind === 'video' ? '未选择视频文件' : '未选择网页文件';
    }
  }

  /** 同步到底部状态行。 */
  function renderStatus(text) {
    statusNode.textContent = text || '';
  }

  /**
   * 消费主进程壁纸配置（getState / wallpaper:changed 共用）。
   * @param {{mode?: string, path?: string}} cfg 壁纸配置
   */
  function syncWpUi(cfg) {
    saved = { mode: (cfg && cfg.mode) || 'off', path: (cfg && cfg.path) || '' };
    selected.html = '';
    selected.video = '';
    renderPath('html');
    renderPath('video');
    renderStatus(saved.mode === 'off' ? '当前未启用壁纸' : `当前已启用${saved.mode === 'video' ? '视频' : '网页'}壁纸`);
  }

  kindBtns.forEach((btn) => {
    btn.addEventListener('click', () => switchKind(btn.dataset.kind));
  });

  // 内置默认天气壁纸：一步应用，无需选文件。
  $('#wp-builtin', root).addEventListener('click', async () => {
    if (!builtinPath) {
      renderStatus('内置壁纸不可用');
      return;
    }
    const result = await unwrap(window.buddyAPI.wallpaperSet({ mode: 'html', path: builtinPath }));
    if (result.ok) {
      syncWpUi({ mode: 'html', path: builtinPath });
      renderStatus('默认天气壁纸已应用');
    } else {
      renderStatus((result.error && result.error.message) || '应用失败');
    }
  });

  // 本地文件选择（网页 / 视频两入口共用逻辑）。
  $('#wp-pick-html', root).addEventListener('click', async () => {
    const result = await unwrap(window.buddyAPI.wallpaperPick('html'));
    if (result.ok && result.data) {
      selected.html = result.data;
      renderPath('html');
      renderStatus('');
    }
  });

  $('#wp-pick-video', root).addEventListener('click', async () => {
    const result = await unwrap(window.buddyAPI.wallpaperPick('video'));
    if (result.ok && result.data) {
      selected.video = result.data;
      renderPath('video');
      renderStatus('');
    }
  });

  applyBtn.addEventListener('click', async () => {
    const path = selected[activeKind] || (saved.mode === activeKind ? saved.path : '');
    if (!path) {
      renderStatus(activeKind === 'video' ? '请先选择视频文件' : '请先选择网页文件');
      return;
    }
    const result = await unwrap(window.buddyAPI.wallpaperSet({ mode: activeKind, path }));
    if (result.ok) {
      syncWpUi({ mode: activeKind, path });
      renderStatus(`${activeKind === 'video' ? '视频' : '网页'}壁纸已应用`);
    } else {
      renderStatus((result.error && result.error.message) || '应用失败');
    }
  });

  offBtn.addEventListener('click', async () => {
    const result = await unwrap(window.buddyAPI.wallpaperSet({ mode: 'off' }));
    if (result.ok) {
      syncWpUi({ mode: 'off', path: '' });
    } else {
      renderStatus((result.error && result.error.message) || '操作失败');
    }
  });

  window.buddyAPI.onWallpaperChanged?.((payload) => {
    if (payload && typeof payload === 'object') syncWpUi(payload);
  });

  return {
    /** 首次进入 / 再次切回时刷新：一次 getState 同时取内置壁纸路径与已保存配置。 */
    activate: async () => {
      const state = await unwrap(window.buddyAPI.getState());
      if (!state.ok || !state.data) return;
      if (typeof state.data.bundledWallpaper === 'string' && state.data.bundledWallpaper) {
        builtinPath = state.data.bundledWallpaper;
      }
      if (state.data.settings) {
        syncWpUi(state.data.settings.wallpaper || { mode: 'off', path: '' });
      }
    }
  };
}
