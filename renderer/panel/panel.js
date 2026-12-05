/**
 * 面板路由：监听主进程视图切换事件，初始化并激活 chat / todo / settings 子模块。
 * 聊天页标题与欢迎语随当前形象自称变化：启动时取 getState，换肤时接 appearance:changed。
 */

import { $, $$, STRINGS, unwrap, DEFAULT_PET_NAME, petNameFor, chatTitle } from '../shared/ui.js';
import { initChat } from './chat.js';
import { initTodo } from './todo.js';
import { initSettings } from './settings.js';
import { initWallpaper } from './wallpaper-panel.js';
import { initMusic } from './music.js';
import { initApps } from './apps.js';
import { initRole } from './role-app.js';

const TITLES = Object.freeze({
  todo: STRINGS.TODO_TITLE,
  apps: '应用',
  role: '我的角色',
  music: '音乐',
  wallpaper: '桌面壁纸',
  settings: STRINGS.SETTINGS_TITLE
});

/** 应用商店打开动作的唯一路由：面板子页 / 独立工具窗 / 设置页角色分区。 */
function openApp(app) {
  if (!app) return;
  if (app.action === 'view' && app.view) {
    setView(app.view);
    return;
  }
  if (app.action === 'tool' && app.tool) {
    window.buddyAPI.toolOpen?.(app.tool);
    return;
  }
  if (app.action === 'cutout') {
    // 独立抠图工作台：直接打开编辑器窗口，由编辑器自主选图 + 保存到本地 PNG。
    window.buddyAPI.roleEditorOpen?.('').catch(() => {});
  }
}

const views = {
  chat: initChat($('#view-chat')),
  todo: initTodo($('#view-todo')),
  apps: initApps($('#view-apps'), { openApp }),
  role: initRole($('#view-role')),
  music: initMusic($('#view-music')),
  wallpaper: initWallpaper($('#view-wallpaper')),
  settings: initSettings($('#view-settings'))
};

let currentView = '';
/** 当前形象自称：3D / 未知皮肤 / user: 自定义角色回落 Buddy。 */
let currentPetName = DEFAULT_PET_NAME;

/**
 * ★决策 C：名字解析的唯一事实源。
 * 面板关闭期间换肤会错过 onAppearanceChanged 广播；重开时必须先读主进程持久化
 * 状态，再切视图。nameReady 保证「标题 / 欢迎语 / 拖放提示」三者取同一个值。
 */
const nameReady = unwrap(window.buddyAPI.getState()).then((result) => {
  if (result.ok && result.data) {
    // 主进程已解析好 user:<uuid> 的真名时优先消费；旧版主进程无该字段时走 1 参兼容。
    const resolved = typeof result.data.currentPetName === 'string' && result.data.currentPetName.trim()
      ? result.data.currentPetName
      : undefined;
    applyPetName(result.data.settings && result.data.settings.appearance, resolved);
  }
  return currentPetName;
});

/**
 * 计算视图标题；聊天标题按当前形象生成。
 * @param {string} view 视图名
 * @returns {string} 标题
 */
function titleFor(view) {
  return view === 'chat' ? chatTitle(currentPetName) : TITLES[view];
}

/**
 * 更新当前自称：标题与聊天欢迎语同步刷新，换肤后不残留旧名字。
 * @param {object|null} appearance 形象配置 { type, skin, model, style3d }
 * @param {string} [resolvedName] 可选：主进程已解析好的名字（改名广播 / getState）
 */
function applyPetName(appearance, resolvedName) {
  currentPetName = typeof resolvedName === 'string' && resolvedName.trim()
    ? resolvedName.trim().slice(0, 40)
    : petNameFor(appearance);
  if (currentView === 'chat') {
    const titleNode = $('#panel-title');
    if (titleNode) titleNode.textContent = chatTitle(currentPetName);
  }
  // 常驻面板同样刷新：聊天视图会就地改写已显示的欢迎语气泡与拖放提示。
  if (typeof views.chat.setPetName === 'function') views.chat.setPetName(currentPetName);
}

/**
 * 切换视图并激活对应模块。
 * @param {string} view 视图名
 */
function setView(view) {
  const target = Object.prototype.hasOwnProperty.call(views, view) ? view : 'chat';
  if (target === currentView) return;
  currentView = target;

  $$('.view').forEach((section) => {
    section.classList.toggle('is-active', section.dataset.view === target);
  });
  $$('.tab-btn').forEach((button) => {
    button.classList.toggle('is-active', button.dataset.view === target);
  });
  const titleNode = $('#panel-title');
  if (titleNode) titleNode.textContent = titleFor(target);
  // 角色 / 音乐 / 壁纸是从「应用」进入的子页，显示返回按钮；主标签页一律隐藏。
  const isSubApp = target === 'role' || target === 'music' || target === 'wallpaper';
  $('#app-back')?.classList.toggle('is-hidden', !isSubApp);
  views[target].activate();
  // 标题在 activate 之前已按 currentPetName 写入；这里再把同一份名字交给聊天层，
  // 保证欢迎语 / 拖放提示与标题恒等（activate 内部不再自行解析名字）。
  if (target === 'chat' && typeof views.chat.setPetName === 'function') {
    views.chat.setPetName(currentPetName);
  }
}

$$('.tab-btn').forEach((button) => {
  button.addEventListener('click', () => setView(button.dataset.view));
});

$('#app-back')?.addEventListener('click', () => setView('apps'));

// 设置页形象分区保留快捷入口，完整形象管理已迁移到「应用 → 角色」。
$('#settings-goto-role')?.addEventListener('click', () => setView('role'));

$('#close-panel')?.addEventListener('click', () => {
  window.close();
});

const params = new URLSearchParams(window.location.search);
// ★时序：名字从持久化状态就绪后才切视图，绝不先用初值 Buddy 写入标题。
nameReady.then(() => setView(params.get('view') || 'chat'));

window.buddyAPI.onPanelView((payload) => {
  const target = payload && payload.view ? payload.view : 'chat';
  nameReady.then(() => setView(target));
});

// 设置页换肤会双窗广播；面板常驻时也必须立刻改掉标题与欢迎语。
// 关闭面板期间错过的广播，由重开时 nameReady 读持久化状态补齐。
window.buddyAPI.onAppearanceChanged?.((payload) => applyPetName(payload, payload && payload.petName));
