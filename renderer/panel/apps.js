/**
 * 应用商店：把内置能力（音乐 / 壁纸 / 抠图 / 画板 / 剪辑）集中成手机应用商店式卡片墙。
 *
 * 纪律：
 *  - 全部能力已随应用内置，「获取」只是把 id 加入本机「我的应用」，不联网、不下载安装包；
 *  - 安装状态存 localStorage（渲染进程本地），读写全部白名单过滤，坏数据回落默认；
 *  - 本模块只负责卡片渲染与状态，打开动作由 panel.js 的 openApp 统一路由（单一事实源）。
 */

/** 安装状态键（带版本，便于将来结构升级）。 */
export const STORAGE_KEY = 'buddy.apps.installed.v1';
/** 默认已安装：原先就是顶部入口的音乐与壁纸，避免老用户找不到。 */
const DEFAULT_INSTALLED = Object.freeze(['music', 'wallpaper']);

/** 应用目录：id / 名称 / 图标 / 简介 / 打开方式。全静态，无用户输入。 */
export const APP_CATALOG = Object.freeze([
  Object.freeze({
    id: 'music', name: '音乐', icon: '♪',
    desc: '本地曲库与在线音源插件，ID3 标签与滚动歌词，播放全程本地。',
    action: 'view', view: 'music'
  }),
  Object.freeze({
    id: 'wallpaper', name: '壁纸', icon: '▣',
    desc: '网页 / 视频壁纸，嵌入桌面层，图标照常显示，重启自动恢复。',
    action: 'view', view: 'wallpaper'
  }),
  Object.freeze({
    id: 'cutout', name: '抠图', icon: '✂',
    desc: '独立工作台，自选图片吸色全选、橡皮与恢复笔刷精修，保存 PNG 后到角色应用上传。',
    action: 'cutout'
  }),
  Object.freeze({
    id: 'role', name: '角色', icon: '◈',
    desc: '头像墙管理、外观与滤镜自定义、等级加点与每日签到，为闯关游戏养成属性。',
    action: 'view', view: 'role'
  }),
  Object.freeze({
    id: 'paint', name: '画板', icon: '✎',
    desc: '纯 Canvas 画笔 / 橡皮 / 撤销，一键保存 PNG 到图片目录。',
    action: 'tool', tool: 'paint'
  }),
  Object.freeze({
    id: 'video', name: '剪辑', icon: '▶',
    desc: '视频剪切、0.25×–4× 变速与倒放，导出 WebM。',
    action: 'tool', tool: 'video'
  }),
  Object.freeze({
    id: 'game', name: '雷霆战机', icon: '✈',
    desc: '竖版射击闯关：第一章五关，宝箱抽战机与配件，同款合成满级、双满级合体机甲。',
    action: 'tool', tool: 'game'
  })
]);

const APP_IDS = new Set(APP_CATALOG.map((app) => app.id));
const APP_BY_ID = new Map(APP_CATALOG.map((app) => [app.id, app]));

/** 无 localStorage 的环境（如单元测试）使用内存兜底。 */
let memoryFallback = null;

/**
 * 读取已安装应用 id（白名单过滤 + 去重）。
 * @returns {string[]} 已安装 id 列表
 */
export function loadInstalled() {
  let raw = null;
  try {
    if (typeof localStorage !== 'undefined') raw = localStorage.getItem(STORAGE_KEY);
  } catch {
    raw = null;
  }
  if (raw === null || raw === undefined) raw = memoryFallback;
  if (raw === null || raw === undefined) return DEFAULT_INSTALLED.slice();
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return DEFAULT_INSTALLED.slice();
    const seen = new Set();
    const installed = [];
    for (const id of parsed) {
      if (typeof id === 'string' && APP_IDS.has(id) && !seen.has(id)) {
        seen.add(id);
        installed.push(id);
      }
    }
    return installed;
  } catch {
    return DEFAULT_INSTALLED.slice();
  }
}

/**
 * 保存已安装应用 id；异常时退到内存兜底，绝不让设置失败打断 UI。
 * @param {string[]} ids 已安装 id
 * @returns {void}
 */
function saveInstalled(ids) {
  const raw = JSON.stringify(ids);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(STORAGE_KEY, raw);
      return;
    }
  } catch {
    /* 落盘失败时仍保留本次会话状态 */
  }
  memoryFallback = raw;
}

/**
 * 初始化应用商店视图。
 * @param {HTMLElement} root #view-apps 根节点
 * @param {{openApp: function}} navigation 打开应用回调（由 panel.js 统一路由）
 * @returns {{activate: function}} 视图控制器
 */
export function initApps(root, navigation) {
  const storeNode = root && root.querySelector ? root.querySelector('#app-store') : null;
  const mineNode = root && root.querySelector ? root.querySelector('#my-apps') : null;
  const mineCountNode = root && root.querySelector ? root.querySelector('#my-apps-count') : null;
  const openApp = navigation && typeof navigation.openApp === 'function' ? navigation.openApp : () => {};
  let installed = loadInstalled();

  /** 渲染「我的应用」与「应用库」两块卡片。 */
  function render() {
    if (mineNode) {
      mineNode.innerHTML = installed.length
        ? installed.map((id) => {
          const app = APP_BY_ID.get(id);
          if (!app) return '';
          return `<div class="my-app" data-app-id="${app.id}">
            <button class="my-app-open" type="button" data-app-action="open"
                    title="打开${app.name}"><span class="my-app-icon">${app.icon}</span>${app.name}</button>
            <button class="my-app-remove" type="button" data-app-action="remove"
                    title="从我的应用移除${app.name}" aria-label="移除${app.name}">✕</button>
          </div>`;
        }).join('')
        : '<p class="apps-empty">还没有添加应用，从下方应用库点「获取」吧。</p>';
    }
    if (mineCountNode) mineCountNode.textContent = String(installed.length);
    if (storeNode) {
      storeNode.innerHTML = APP_CATALOG.map((app) => {
        const has = installed.includes(app.id);
        return `<article class="app-card${has ? ' is-installed' : ''}" data-app-id="${app.id}">
          <div class="app-card-head">
            <span class="app-icon" aria-hidden="true">${app.icon}</span>
            <div class="app-card-titles">
              <h4>${app.name}</h4>
              <span class="app-badge">已内置</span>
            </div>
          </div>
          <p class="app-desc">${app.desc}</p>
          <div class="app-card-actions">
            ${has
              ? '<button class="app-open" type="button" data-app-action="open">打开</button>'
              : '<button class="app-get" type="button" data-app-action="get">获取</button>'}
          </div>
        </article>`;
      }).join('');
    }
  }

  root?.addEventListener('click', (event) => {
    const target = event && event.target;
    if (!target || typeof target.closest !== 'function') return;
    const button = target.closest('[data-app-action]');
    if (!button || (root.contains && !root.contains(button))) return;
    const owner = typeof button.closest === 'function' ? button.closest('[data-app-id]') : null;
    const id = owner && owner.dataset ? owner.dataset.appId : '';
    const app = APP_BY_ID.get(id);
    if (!app) return;
    const action = button.dataset ? button.dataset.appAction : '';
    if (action === 'get') {
      if (!installed.includes(id)) {
        installed = installed.concat(id);
        saveInstalled(installed);
        render();
      }
    } else if (action === 'remove') {
      installed = installed.filter((item) => item !== id);
      saveInstalled(installed);
      render();
    } else if (action === 'open') {
      openApp(app);
    }
  });

  render();
  return { activate: render };
}
