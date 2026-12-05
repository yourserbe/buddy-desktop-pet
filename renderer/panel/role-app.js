/**
 * 角色应用（面板子页 view-role）：把原本散落在「设置 → 我的角色」的能力独立成应用。
 *
 * 四块能力：
 *  1. 头像墙：自定义角色卡片（缩略图走 buddy://userdata 只读协议），应用 / 改名 / 删除；
 *  2. 上传：本地图片 → 自动抠图预览 / 使用原图 → 应用为桌宠角色（复用 role-upload.js 纯函数）；
 *  3. 样式：选中角色的缩放/位置/旋转/透明度/翻转 + 配色滤镜 + 显示模式（2D/3D）；
 *  4. 养成：等级 / 经验 / 属性点 / 四维加点 / 每日签到 / 每日任务（为闯关游戏预留）。
 *
 * 纪律：全部本地，零网络；样式与养成数值全部由主进程白名单校验后落盘，渲染层只消费。
 */

import { STRINGS, unwrap, DEFAULT_PET_NAME } from '../shared/ui.js';
import { cutoutImage, encodeOriginal, validateRoleFile, DEFAULT_TOLERANCE } from './role-upload.js';

/** 样式字段定义：[key, 标签, min, max, step, 单位]。 */
const STYLE_FIELDS = Object.freeze([
  ['scale', '缩放', 0.3, 3, 0.05, '×'],
  ['offsetX', '水平位置', -200, 200, 1, 'px'],
  ['offsetY', '垂直位置', -200, 200, 1, 'px'],
  ['rotate', '旋转', -180, 180, 1, '°'],
  ['opacity', '不透明度', 0.2, 1, 0.05, ''],
  ['brightness', '亮度', 0.3, 2, 0.05, ''],
  ['contrast', '对比度', 0.3, 2, 0.05, ''],
  ['saturate', '饱和度', 0, 3, 0.05, ''],
  ['hue', '色相', -180, 180, 1, '°']
]);
/** 默认样式（与主进程 STYLE_SCHEMA 默认值一致）。 */
const DEFAULT_STYLE = Object.freeze({
  scale: 1, offsetX: 0, offsetY: 0, rotate: 0, opacity: 1,
  flipX: 0, brightness: 1, contrast: 1, saturate: 1, hue: 0
});
/** 四维属性的中文名与图标。 */
const ATTR_LABELS = Object.freeze({
  power: '力量', agility: '敏捷', wisdom: '智慧', charm: '魅力'
});
/** 内置 2D 立绘（与 main/constants.js、renderer/pet/pet.js 保持一致）。 */
const IMAGE_SKINS = Object.freeze(['rich-cat', 'scientist-cat', 'steampunk-cat', 'naiwa-frog']);
/** 内置 3D 机甲款式。 */
const STYLE3D_IDS = Object.freeze(['vanguard-blue', 'strike-red', 'phantom-black', 'classic-purple']);
/** 内置形象中文名。 */
const SKIN_LABELS = Object.freeze({
  'rich-cat': '暴富喵', 'scientist-cat': '物理喵', 'steampunk-cat': '蒸汽喵', 'naiwa-frog': '奶蛙'
});
/** 3D 机甲中文名。 */
const STYLE3D_LABELS = Object.freeze({
  'vanguard-blue': '机甲蓝 · 先锋', 'strike-red': '烈焰红 · 突击',
  'phantom-black': '潜行黑 · 幻影', 'classic-purple': '经典 · 原型机'
});

/**
 * 初始化角色应用。
 * @param {HTMLElement} root #view-role 根节点
 * @returns {{activate: function}} 视图控制器
 */
export function initRole(root) {
  const $ = (sel) => root && root.querySelector ? root.querySelector(sel) : null;
  const $$ = (sel) => root && root.querySelectorAll ? Array.from(root.querySelectorAll(sel)) : [];

  const nodes = {
    hint: $('#role-app-hint'),
    // 头像墙
    wall: $('#role-wall'),
    wallEmpty: $('#role-wall-empty'),
    current: $('#role-app-current'),
    addBtn: $('#role-app-add-btn'),
    file: $('#role-app-file'),
    // 上传预览
    uploadPanel: $('#role-app-upload'),
    originalPreview: $('#role-app-original-preview'),
    cutoutPreview: $('#role-app-cutout-preview'),
    originalBtn: $('#role-app-original-btn'),
    tol: $('#role-app-tol'),
    tolValue: $('#role-app-tol-value'),
    applyBtn: $('#role-app-apply'),
    cancelUpload: $('#role-app-cancel-upload'),
    mode2d: $('#role-app-mode-2d'),
    mode3d: $('#role-app-mode-3d'),
    builtinCurrent: $('#role-builtin-current'),
    builtinGrid: $('#role-builtin-grid'),
    style3dGrid: $('#role-style3d-grid'),
    gotoGame: $('#role-goto-game'),
    // 样式
    styleTitle: $('#role-style-title'),
    styleFields: $('#role-style-fields'),
    flipX: $('#role-style-flipx'),
    styleReset: $('#role-style-reset'),
    stylePreview: $('#role-style-preview'),
    // 养成
    growName: $('#role-grow-name'),
    growLevel: $('#role-grow-level'),
    growExp: $('#role-grow-exp'),
    growExpNext: $('#role-grow-exp-next'),
    growBar: $('#role-grow-bar'),
    growPoints: $('#role-grow-points'),
    attrList: $('#role-attr-list'),
    checkinBtn: $('#role-checkin-btn'),
    checkinInfo: $('#role-checkin-info'),
    taskList: $('#role-task-list'),
    // 改名弹层
    renameModal: $('#role-app-rename-modal'),
    renameInput: $('#role-app-rename-input'),
    renameSave: $('#role-app-rename-save'),
    renameCancel: $('#role-app-rename-cancel'),
    renameCloseX: $('#role-app-rename-cancel-x')
  };

  /** @type {object[]} 角色列表（主进程下发） */
  let roles = [];
  /** @type {string} 当前选中的角色 id（用于样式编辑） */
  let selectedId = '';
  /** @type {object|null} 待应用上传 {file, objectUrl, dataUrl, source, manual} */
  let pending = null;
  /** @type {string} 改名目标 id */
  let renameTarget = '';
  /** @type {object|null} 当前 appearance */
  let appearance = null;
  /** @type {number|null} 容差 debounce */
  let tolTimer = null;

  /**
   * 显示一条提示（自动淡出）。
   * @param {string} text 提示
   * @returns {void}
   */
  function showHint(text) {
    if (!nodes.hint) return;
    nodes.hint.textContent = text;
    clearTimeout(showHint._timer);
    showHint._timer = setTimeout(() => {
      if (nodes.hint && nodes.hint.textContent === text) nodes.hint.textContent = '';
    }, 5000);
  }

  /**
   * HTML 转义（角色名来自本地但仍是用户输入）。
   * @param {string} value 原文
   * @returns {string} 转义后
   */
  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  /**
   * 读取当前 appearance 与角色列表。
   * @returns {Promise<void>} 完成即刷新
   */
  async function loadRoles() {
    const [stateResult, rolesResult] = await Promise.all([
      unwrap(window.buddyAPI.getState()),
      unwrap(window.buddyAPI.roleList())
    ]);
    if (stateResult.ok && stateResult.data) appearance = stateResult.data.settings && stateResult.data.settings.appearance;
    roles = rolesResult.ok && Array.isArray(rolesResult.data) ? rolesResult.data : [];
    if (!roles.some((r) => r && r.id === selectedId)) {
      // 默认选中当前使用的自定义角色，否则选中第一个。
      const skin = appearance && appearance.skin;
      const currentId = typeof skin === 'string' && skin.startsWith('user:') ? skin.slice(5) : '';
      selectedId = (roles.some((r) => r.id === currentId) ? currentId : (roles[0] && roles[0].id)) || '';
    }
    renderWall();
    renderBuiltin();
    renderStyleFields();
    await loadProgress();
  }

  /**
   * 渲染内置形象选中态（从设置页迁移来的形象入口）。
   * @returns {void}
   */
  function renderBuiltin() {
    const is3d = Boolean(appearance && appearance.type === '3d');
    const skin = appearance && appearance.skin;
    const customId = typeof skin === 'string' && skin.startsWith('user:') ? skin.slice(5) : '';
    const modelName = is3d
      ? STYLE3D_LABELS[appearance && appearance.style3d] || STYLE3D_LABELS['vanguard-blue']
      : (customId && roles.find((r) => r.id === customId)
        ? roles.find((r) => r.id === customId).name
        : SKIN_LABELS[skin] || '内置形象');
    if (nodes.builtinCurrent) nodes.builtinCurrent.textContent = `当前：${modelName}`;
    nodes.mode2d?.classList.toggle('is-active', !is3d);
    nodes.mode3d?.classList.toggle('is-active', is3d);
    nodes.builtinGrid?.classList.toggle('is-hidden', is3d);
    nodes.style3dGrid?.classList.toggle('is-hidden', !is3d);
    if (nodes.builtinGrid) {
      for (const card of nodes.builtinGrid.querySelectorAll('[data-role-skin]')) {
        card.classList.toggle('is-active', !is3d && card.dataset.roleSkin === skin);
      }
    }
    if (nodes.style3dGrid) {
      for (const card of nodes.style3dGrid.querySelectorAll('[data-role-style3d]')) {
        card.classList.toggle('is-active', is3d && card.dataset.roleStyle3d === appearance.style3d);
      }
    }
  }

  /**
   * 渲染头像墙。
   * @returns {void}
   */
  function renderWall() {
    if (!nodes.wall) return;
    const skin = appearance && appearance.skin;
    const is3d = appearance && appearance.type === '3d';
    const currentId = typeof skin === 'string' && skin.startsWith('user:') ? skin.slice(5) : '';
    if (nodes.current) {
      nodes.current.textContent = is3d
        ? '当前：3D 机甲形象'
        : (currentId ? '当前：自定义角色' : '当前：内置形象');
    }
    if (nodes.wallEmpty) nodes.wallEmpty.classList.toggle('is-hidden', roles.length > 0);
    nodes.wall.innerHTML = roles.map((role) => {
      const id = typeof role.id === 'string' ? role.id : '';
      const name = typeof role.name === 'string' && role.name.trim() ? role.name.trim().slice(0, 40) : '我的角色';
      const used = id === currentId && !is3d;
      const selected = id === selectedId;
      const thumb = `buddy://userdata/user-roles/${encodeURIComponent(id)}.png`;
      return `<div class="role-wall-card${selected ? ' is-selected' : ''}${used ? ' is-used' : ''}" data-role-id="${escapeHtml(id)}">
        <button class="role-wall-face" type="button" data-action="select" title="选中编辑样式">
          <img src="${escapeHtml(thumb)}" alt="" draggable="false" />
          ${used ? '<span class="role-wall-badge">使用中</span>' : ''}
        </button>
        <span class="role-wall-name">${escapeHtml(name)}</span>
        <div class="role-wall-actions">
          <button type="button" data-action="apply" title="设为桌宠">应用</button>
          <button type="button" data-action="rename" title="改名">改名</button>
          <button type="button" data-action="remove" title="删除">删除</button>
        </div>
      </div>`;
    }).join('');
  }

  /** @returns {object|null} 当前选中的角色 */
  function selectedRole() {
    return roles.find((r) => r && r.id === selectedId) || null;
  }

  /**
   * 渲染样式编辑区（滑块 + 翻转开关）。
   * @returns {void}
   */
  function renderStyleFields() {
    const role = selectedRole();
    const style = role && role.style ? { ...DEFAULT_STYLE, ...role.style } : { ...DEFAULT_STYLE };
    const disabled = !role;
    if (nodes.styleTitle) {
      nodes.styleTitle.textContent = role ? `样式编辑：${role.name}` : '样式编辑（先选中一个角色）';
    }
    if (nodes.styleFields) {
      nodes.styleFields.innerHTML = STYLE_FIELDS.map(([key, label, min, max, step, unit]) => {
        const value = style[key];
        return `<label class="style-field">
          <span>${label} <b data-style-value="${key}">${value}${unit}</b></span>
          <input type="range" data-style-key="${key}" min="${min}" max="${max}" step="${step}"
                 value="${value}" ${disabled ? 'disabled' : ''} />
        </label>`;
      }).join('');
    }
    if (nodes.flipX) {
      nodes.flipX.checked = style.flipX >= 0.5;
      nodes.flipX.disabled = disabled;
    }
    for (const btn of [nodes.styleReset]) if (btn) btn.disabled = disabled;
    updateStylePreview(style);
  }

  /**
   * 更新样式预览（CSS 变换 + 滤镜，模拟桌宠效果）。
   * @param {object} style 样式
   * @returns {void}
   */
  function updateStylePreview(style) {
    if (!nodes.stylePreview) return;
    const role = selectedRole();
    if (!role) {
      nodes.stylePreview.removeAttribute('src');
      nodes.stylePreview.classList.add('is-hidden');
      return;
    }
    nodes.stylePreview.src = `buddy://userdata/user-roles/${encodeURIComponent(role.id)}.png`;
    nodes.stylePreview.classList.remove('is-hidden');
    const scale = Number(style.scale) || 1;
    const flip = Number(style.flipX) >= 0.5 ? -1 : 1;
    nodes.stylePreview.style.scale = String(scale * flip);
    nodes.stylePreview.style.rotate = `${Number(style.rotate) || 0}deg`;
    nodes.stylePreview.style.opacity = String(Number(style.opacity) || 1);
    nodes.stylePreview.style.filter = `brightness(${Number(style.brightness) || 1}) contrast(${Number(style.contrast) || 1}) saturate(${style.saturate == null ? 1 : Number(style.saturate)}) hue-rotate(${Number(style.hue) || 0}deg)`;
  }

  /**
   * 收集当前滑块样式并保存（防抖）。
   * @returns {void}
   */
  function scheduleStyleSave() {
    const role = selectedRole();
    if (!role) return;
    clearTimeout(scheduleStyleSave._timer);
    scheduleStyleSave._timer = setTimeout(() => saveStyle(), 250);
  }

  /**
   * 把当前滑块值保存到主进程。
   * @returns {Promise<void>} 完成即刷新预览
   */
  async function saveStyle() {
    const role = selectedRole();
    if (!role || !nodes.styleFields) return;
    const style = {};
    for (const input of nodes.styleFields.querySelectorAll('[data-style-key]')) {
      const key = input.dataset.styleKey;
      style[key] = Number(input.value);
    }
    style.flipX = nodes.flipX && nodes.flipX.checked ? 1 : 0;
    const result = await unwrap(window.buddyAPI.roleStyleSet(role.id, style));
    if (!result.ok) {
      showHint(result.error.message || '样式保存失败');
      return;
    }
    // 更新本地缓存并即时刷新预览，避免重拉整页打断滑块拖动。
    const idx = roles.findIndex((r) => r.id === role.id);
    if (idx >= 0) roles[idx] = result.data;
    updateStylePreview(result.data.style || style);
  }

  /* ───────── 养成 ───────── */

  /**
   * 加载并渲染养成档案。
   * @returns {Promise<void>} 完成即渲染
   */
  async function loadProgress() {
    const id = selectedId || (appearance && appearance.skin && appearance.skin.startsWith('user:')
      ? appearance.skin.slice(5) : undefined);
    const result = await unwrap(window.buddyAPI.roleProgress(id));
    if (!result.ok) return;
    const p = result.data;
    if (nodes.growName) nodes.growName.textContent = selectedRole() ? selectedRole().name : (p.id || DEFAULT_PET_NAME);
    if (nodes.growLevel) nodes.growLevel.textContent = `Lv.${p.level}`;
    if (nodes.growExp) nodes.growExp.textContent = String(p.exp);
    if (nodes.growExpNext) nodes.growExpNext.textContent = String(p.expToNext);
    if (nodes.growBar) nodes.growBar.style.width = `${Math.min(100, Math.round((p.exp / p.expToNext) * 100))}%`;
    if (nodes.growPoints) nodes.growPoints.textContent = String(p.points);
    if (nodes.checkinInfo) {
      nodes.checkinInfo.textContent = p.checkin.checkedToday
        ? `今日已签到 · 连续 ${p.checkin.streak} 天 · 累计 ${p.checkin.total} 天`
        : `连续 ${p.checkin.streak} 天 · 累计 ${p.checkin.total} 天`;
    }
    if (nodes.checkinBtn) {
      nodes.checkinBtn.disabled = Boolean(p.checkin.checkedToday);
      nodes.checkinBtn.textContent = p.checkin.checkedToday ? '✓ 今日已签到' : '📅 每日签到 +20 经验';
    }
    if (nodes.attrList) {
      nodes.attrList.innerHTML = Object.keys(ATTR_LABELS).map((key) => {
        const label = ATTR_LABELS[key];
        const value = p.attrs[key] || 0;
        return `<div class="grow-attr">
          <span class="grow-attr-name">${label}</span>
          <b class="grow-attr-value">${value}</b>
          <button type="button" data-attr="${key}" ${p.points <= 0 ? 'disabled' : ''} title="消耗 1 属性点">＋</button>
        </div>`;
      }).join('');
    }
    if (nodes.taskList) {
      nodes.taskList.innerHTML = p.tasks.map((task) => {
        return `<div class="grow-task${task.done ? ' is-done' : ''}">
          <span>${task.done ? '✓' : '○'} ${TASK_LABELS[task.id] || task.id}</span>
          <button type="button" data-task="${task.id}" ${task.done ? 'disabled' : ''}>${task.done ? '已完成' : `完成 +${task.reward}`}</button>
        </div>`;
      }).join('');
    }
  }

  /* ───────── 上传 ───────── */

  /**
   * 显示 / 清空上传预览。
   * @param {'original'|'cutout'} which 预览区
   * @param {string} url 图片 URL
   * @returns {void}
   */
  function showPreview(which, url) {
    const img = which === 'original' ? nodes.originalPreview : nodes.cutoutPreview;
    if (!img) return;
    if (url) {
      img.src = url;
      img.classList.remove('is-hidden');
    } else {
      img.removeAttribute('src');
      img.classList.add('is-hidden');
    }
  }

  /**
   * 按当前容差重跑自动抠图。
   * @returns {Promise<void>} 完成即刷新预览
   */
  async function rerunCutout() {
    if (!pending) return;
    const tol = Number(nodes.tol ? nodes.tol.value : DEFAULT_TOLERANCE);
    if (nodes.tolValue) nodes.tolValue.textContent = String(tol);
    showPreview('cutout', '');
    try {
      const result = await cutoutImage(pending.file, tol);
      pending.dataUrl = result.dataUrl;
      pending.source = 'cutout';
      pending.manual = false;
      showPreview('cutout', result.dataUrl);
    } catch (error) {
      pending.dataUrl = '';
      showHint((error && error.message) || '抠图失败，可点「使用原图」');
    }
  }

  /**
   * 清空上传态。
   * @returns {void}
   */
  function clearPending() {
    if (pending && pending.objectUrl) URL.revokeObjectURL(pending.objectUrl);
    pending = null;
    showPreview('original', '');
    showPreview('cutout', '');
    nodes.uploadPanel?.classList.add('is-hidden');
  }

  /** @returns {void} 打开上传区 */
  function openUpload() {
    nodes.uploadPanel?.classList.remove('is-hidden');
    nodes.file?.click();
  }

  /* ───────── 事件绑定 ───────── */

  nodes.addBtn?.addEventListener('click', openUpload);
  nodes.file?.addEventListener('change', async () => {
    const file = nodes.file.files && nodes.file.files[0];
    nodes.file.value = '';
    if (!file) return;
    try {
      validateRoleFile(file);
      clearPending();
      const objectUrl = URL.createObjectURL(file);
      pending = { file, objectUrl, dataUrl: '', source: 'cutout', manual: false };
      showPreview('original', objectUrl);
      nodes.uploadPanel?.classList.remove('is-hidden');
      await rerunCutout();
    } catch (error) {
      showHint((error && error.message) || '图片格式不正确');
    }
  });
  nodes.originalBtn?.addEventListener('click', async () => {
    if (!pending) return showHint('请先选择一张图片');
    try {
      pending.dataUrl = await encodeOriginal(pending.file);
      pending.source = 'original';
      showPreview('cutout', pending.dataUrl);
      showHint('已使用原图，不抠图');
    } catch (error) {
      showHint((error && error.message) || '读取原图失败');
    }
  });
  nodes.tol?.addEventListener('input', () => {
    if (nodes.tolValue) nodes.tolValue.textContent = nodes.tol.value;
    if (!pending || pending.source === 'original' || pending.manual) return;
    clearTimeout(tolTimer);
    tolTimer = setTimeout(() => rerunCutout(), 150);
  });
  nodes.cancelUpload?.addEventListener('click', clearPending);

  nodes.applyBtn?.addEventListener('click', async () => {
    if (!pending || !pending.dataUrl) return showHint('请先选择图片并完成抠图');
    if (roles.length >= 20) return showHint('角色上限 20 个，请先删除不用的角色');
    if (nodes.applyBtn) nodes.applyBtn.disabled = true;
    try {
      const builtinSkin = appearance && appearance.skin && !appearance.skin.startsWith('user:')
        ? appearance.skin : 'rich-cat';
      const added = await unwrap(window.buddyAPI.roleAdd({
        dataUrl: pending.dataUrl,
        name: (pending.file.name || '我的角色').replace(/\.[^.]+$/, '').slice(0, 40) || '我的角色',
        source: pending.source,
        previousSkin: builtinSkin,
        style: { ...DEFAULT_STYLE }
      }));
      if (!added.ok) throw new Error(added.error.message || '添加角色失败');
      const applied = await unwrap(window.buddyAPI.setAppearance({
        type: '2d', skin: `user:${added.data.id}`, model: '',
        style3d: (appearance && appearance.style3d) || 'vanguard-blue'
      }));
      if (!applied.ok) throw new Error(applied.error.message || '应用角色失败');
      selectedId = added.data.id;
      clearPending();
      await loadRoles();
      showHint('角色已添加并应用为桌宠形象');
    } catch (error) {
      showHint((error && error.message) || '应用失败');
    } finally {
      if (nodes.applyBtn) nodes.applyBtn.disabled = false;
    }
  });

  // 显示模式切换（3D 机甲 / 回到当前自定义角色）。
  nodes.mode3d?.addEventListener('click', async () => {
    const result = await unwrap(window.buddyAPI.setAppearance({
      type: '3d', skin: appearance && appearance.skin ? appearance.skin : 'rich-cat',
      model: '', style3d: (appearance && appearance.style3d) || 'vanguard-blue'
    }));
    if (!result.ok) return showHint(result.error.message || '切换失败');
    showHint('已切换到 3D 机甲形象');
    await loadRoles();
  });
  nodes.mode2d?.addEventListener('click', async () => {
    const role = selectedRole();
    if (!role) return showHint('请先选中一个自定义角色，或在下方选内置 2D 形象');
    const result = await unwrap(window.buddyAPI.setAppearance({
      type: '2d', skin: `user:${role.id}`, model: '',
      style3d: (appearance && appearance.style3d) || 'vanguard-blue'
    }));
    if (!result.ok) return showHint(result.error.message || '切换失败');
    showHint('已回到自定义角色');
    await loadRoles();
  });

  // 内置 2D 立绘卡片（形象分区已迁移到角色应用）。
  nodes.builtinGrid?.addEventListener('click', async (event) => {
    const card = event.target && event.target.closest ? event.target.closest('[data-role-skin]') : null;
    if (!card || !IMAGE_SKINS.includes(card.dataset.roleSkin)) return;
    const result = await unwrap(window.buddyAPI.setAppearance({
      type: '2d', skin: card.dataset.roleSkin, model: '',
      style3d: (appearance && appearance.style3d) || 'vanguard-blue'
    }));
    if (!result.ok) return showHint(result.error.message || '切换失败');
    showHint(`已切换到${SKIN_LABELS[card.dataset.roleSkin] || '内置形象'}`);
    await loadRoles();
  });

  // 3D 机甲款式卡片。
  nodes.style3dGrid?.addEventListener('click', async (event) => {
    const card = event.target && event.target.closest ? event.target.closest('[data-role-style3d]') : null;
    if (!card || !STYLE3D_IDS.includes(card.dataset.roleStyle3d)) return;
    const result = await unwrap(window.buddyAPI.setAppearance({
      type: '3d',
      skin: (appearance && appearance.skin) || 'rich-cat',
      model: '',
      style3d: card.dataset.roleStyle3d
    }));
    if (!result.ok) return showHint(result.error.message || '切换失败');
    showHint(`已换装：${STYLE3D_LABELS[card.dataset.roleStyle3d] || '机甲'}`);
    await loadRoles();
  });

  // 快捷入口：打开雷霆战机。
  nodes.gotoGame?.addEventListener('click', () => {
    window.buddyAPI.toolOpen?.('game');
  });

  // 头像墙点击：选中 / 应用 / 改名 / 删除。
  nodes.wall?.addEventListener('click', async (event) => {
    const button = event.target && event.target.closest ? event.target.closest('[data-action]') : null;
    if (!button) return;
    const card = button.closest('[data-role-id]');
    const id = card && card.dataset ? card.dataset.roleId : '';
    if (!id) return;
    const action = button.dataset.action;

    if (action === 'select') {
      selectedId = id;
      renderWall();
      renderStyleFields();
      await loadProgress();
      return;
    }
    if (action === 'apply') {
      const result = await unwrap(window.buddyAPI.setAppearance({
        type: '2d', skin: `user:${id}`, model: '',
        style3d: (appearance && appearance.style3d) || 'vanguard-blue'
      }));
      if (!result.ok) return showHint(result.error.message || '应用失败');
      showHint('已应用为桌宠形象');
      await loadRoles();
      return;
    }
    if (action === 'rename') {
      const role = roles.find((r) => r.id === id);
      renameTarget = id;
      if (nodes.renameInput) nodes.renameInput.value = role && role.name ? role.name : '';
      nodes.renameModal?.classList.remove('is-hidden');
      return;
    }
    if (action === 'remove') {
      const result = await unwrap(window.buddyAPI.roleRemove(id));
      if (!result.ok) return showHint(result.error.message || '删除失败');
      if (selectedId === id) selectedId = '';
      showHint('角色已删除');
      await loadRoles();
    }
  });

  // 样式滑块 / 翻转 / 重置。
  nodes.styleFields?.addEventListener('input', (event) => {
    const input = event.target;
    if (!input || !input.dataset || !input.dataset.styleKey) return;
    const key = input.dataset.styleKey;
    const unit = STYLE_FIELDS.find((f) => f[0] === key) ? STYLE_FIELDS.find((f) => f[0] === key)[5] : '';
    const label = nodes.styleFields.querySelector(`[data-style-value="${key}"]`);
    if (label) label.textContent = `${input.value}${unit}`;
    const role = selectedRole();
    if (role) {
      updateStylePreview({ ...DEFAULT_STYLE, ...(role.style || {}), [key]: Number(input.value) });
    }
    scheduleStyleSave();
  });
  nodes.flipX?.addEventListener('change', () => {
    const role = selectedRole();
    if (role) updateStylePreview({ ...DEFAULT_STYLE, ...(role.style || {}), flipX: nodes.flipX.checked ? 1 : 0 });
    saveStyle();
  });
  nodes.styleReset?.addEventListener('click', async () => {
    const role = selectedRole();
    if (!role) return;
    const result = await unwrap(window.buddyAPI.roleStyleSet(role.id, { ...DEFAULT_STYLE }));
    if (!result.ok) return showHint(result.error.message || '重置失败');
    renderStyleFields();
    showHint('样式已恢复默认');
  });

  // 养成：加点 / 签到 / 任务。
  nodes.attrList?.addEventListener('click', async (event) => {
    const btn = event.target && event.target.closest ? event.target.closest('[data-attr]') : null;
    if (!btn || btn.disabled) return;
    const result = await unwrap(window.buddyAPI.roleAllocate(btn.dataset.attr, selectedId || undefined));
    if (!result.ok) return showHint(result.error.message || '加点失败');
    await loadProgress();
    showHint(`已加 1 点${ATTR_LABELS[btn.dataset.attr] || ''}`);
  });
  nodes.checkinBtn?.addEventListener('click', async () => {
    const result = await unwrap(window.buddyAPI.roleCheckin(selectedId || undefined));
    if (!result.ok) return showHint(result.error.message || '签到失败');
    await loadProgress();
    showHint(result.data.already ? '今天已经签到过啦' : '签到成功，+20 经验！');
  });
  nodes.taskList?.addEventListener('click', async (event) => {
    const btn = event.target && event.target.closest ? event.target.closest('[data-task]') : null;
    if (!btn || btn.disabled) return;
    const result = await unwrap(window.buddyAPI.roleTaskDone(btn.dataset.task, selectedId || undefined));
    if (!result.ok) return showHint(result.error.message || '任务失败');
    await loadProgress();
    showHint(result.data.already ? '这个任务今天已完成' : '任务完成，经验已到账！');
  });

  // 改名弹层。
  nodes.renameSave?.addEventListener('click', async () => {
    if (!renameTarget) return;
    const name = (nodes.renameInput && nodes.renameInput.value ? nodes.renameInput.value : '').trim().slice(0, 40);
    const result = await unwrap(window.buddyAPI.roleRename(renameTarget, name));
    if (!result.ok) return showHint(result.error.message || '改名失败');
    nodes.renameModal?.classList.add('is-hidden');
    renameTarget = '';
    await loadRoles();
    showHint('已改名');
  });
  nodes.renameCancel?.addEventListener('click', () => {
    nodes.renameModal?.classList.add('is-hidden');
    renameTarget = '';
  });
  nodes.renameCloseX?.addEventListener('click', () => {
    nodes.renameModal?.classList.add('is-hidden');
    renameTarget = '';
  });
  nodes.renameModal?.addEventListener('click', (event) => {
    if (event.target === nodes.renameModal) {
      nodes.renameModal.classList.add('is-hidden');
      renameTarget = '';
    }
  });

  /** 激活视图：每次进入都同步最新数据。 */
  function activate() {
    clearPending();
    loadRoles();
  }

  return { activate };
}

/** 每日任务中文名（与 main/role-progress.js 的 DAILY_TASKS 对应）。 */
const TASK_LABELS = Object.freeze({
  chat: '和 Buddy 聊一句',
  todo: '完成一项待办',
  interact: '摸摸 Buddy 互动一次'
});
