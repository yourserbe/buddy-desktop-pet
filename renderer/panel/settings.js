/**
 * 设置视图：AI 配置（密钥掩码）、索引目录管理、索引状态与通用开关。
 */

import {
  $, $$, STRINGS, escapeHtml, formatTime, unwrap, STYLE3D_IDS, DEFAULT_STYLE3D
} from '../shared/ui.js';
import {
  applyTheme,
  THEME_COLOR_KEYS,
  THEME_DEFAULT_COLORS,
  THEME_PRESETS,
  fileToPngDataUrl
} from './theme.js';
import { THIRD_PARTY_NOTICES } from '../shared/notices.js';
import {
  cutoutImage,
  encodeOriginal,
  validateRoleFile,
  DEFAULT_TOLERANCE
} from './role-upload.js';

/** 立绘皮肤：与 renderer/pet/pet.js 的 IMAGE_SKINS、main/constants.js 保持一致。 */
const IMAGE_SKINS = ['rich-cat', 'scientist-cat', 'steampunk-cat', 'naiwa-frog', 'xiaofeiyu'];

/**
 * 初始化设置视图。
 * @param {Element} root 视图根节点
 * @returns {{activate: function}} 视图控制器
 */
export function initSettings(root) {
  const aiForm = $('#ai-form', root);
  const presetSelect = $('#ai-preset', root);
  const testButton = $('#ai-test', root);
  const baseUrlInput = $('#ai-base-url', root);
  const keyInput = $('#ai-key', root);
  const modelInput = $('#ai-model', root);
  const timeoutInput = $('#ai-timeout', root);
  const hint = $('#settings-hint', root);
  const dirsBox = $('#index-dirs', root);
  const dirForm = $('#dir-form', root);
  const dirInput = $('#dir-input', root);
  const statusText = $('#index-status-text', root);
  const rebuildButton = $('#index-rebuild', root);
  const reminderToggle = $('#opt-reminder', root);
  const autoLaunchToggle = $('#opt-autolaunch', root);
  const intentTagToggle = $('#opt-intent-tag', root);
  const appearanceTypeButtons = $$('.type-btn[data-type]', root);
  const skinCards = $$('.skin-card', root);
  const searchToggle = $('#search-enabled', root);
  const providerButtons = $$('.type-btn[data-provider]', root);
  const searchBaseUrl = $('#search-base-url', root);
  const searchKey = $('#search-key', root);
  const searchEngine = $('#search-engine', root);

  // —— 主题调色（新增分区）——
  const presetButtons = $$('.preset-card[data-preset]', root);
  const colorInputs = $$('input[data-color-key]', root);
  const themeBgUpload = $('#theme-bg-upload', root);
  const themeBgFile = $('#theme-bg-file', root);
  const themeBgClear = $('#theme-bg-clear', root);
  const themeBgStatus = $('#theme-bg-status', root);
  const themeReset = $('#theme-reset', root);
  const themeExport = $('#theme-export', root);
  const themeImport = $('#theme-import', root);
  const themeImportFile = $('#theme-import-file', root);
  const aboutOpen = $('#about-open', root);
  // 「关于」弹层挂在 panel-root 之外，需从 document 查询。
  const aboutModal = $('#about-modal');
  const aboutClose = $('#about-close');
  const aboutBody = $('#about-body');

  // —— 我的角色（新增分区）——
  const roleCard = $('#role-card', root);
  const roleCurrent = $('#role-current', root);
  const roleUploadBtn = $('#role-upload-btn', root);
  const roleFile = $('#role-file', root);
  const roleEditorBtn = $('#role-editor', root);
  const roleOriginalBtn = $('#role-original', root);
  const roleOriginalPreview = $('#role-original-preview', root);
  const roleCutoutPreview = $('#role-cutout-preview', root);
  const roleOriginalEmpty = $('#role-original-empty', root);
  const roleCutoutEmpty = $('#role-cutout-empty', root);
  const roleTolerance = $('#role-tolerance', root);
  const roleToleranceValue = $('#role-tolerance-value', root);
  const roleApply = $('#role-apply', root);
  const roleReset = $('#role-reset', root);
  const roleList = $('#role-list', root);
  const roleListEmpty = $('#role-list-empty', root);
  const renameModal = $('#rename-modal');
  const renameForm = $('#rename-form');
  const renameInput = $('#rename-input');
  const renameClose = $('#rename-close');
  const renameCancel = $('#rename-cancel');

  // —— 3D 款式 / 回答风格（智能化升级增量）——
  const style3dGrid = $('#style3d-grid', root);
  const style3dNotice = $('#style3d-notice', root);
  const style3dCards = $$('.style3d-card[data-style3d]', root);
  const replyStyleSelect = $('#ai-reply-style', root);

  let currentDirs = [];
  let currentGeneral = { reminderEnabled: true, autoLaunch: false, showIntentTag: true };
  let currentAppearance = { type: '2d', skin: 'rich-cat', model: '', style3d: DEFAULT_STYLE3D };
  /** 本地角色列表元数据（名字来自 UserRole.name，由主进程下发）。 */
  let currentRoles = [];
  /** 改名弹层当前目标角色 id。 */
  let renameTargetId = '';
  let currentSearch = {
    enabled: true, provider: 'public', baseUrl: '', apiKey: '', engine: 'generic'
  };
  let currentTheme = {
    preset: 'deep-space',
    colors: { ...THEME_DEFAULT_COLORS },
    hasBackground: false,
    revision: 0
  };
  /** 待应用的上传图片：原始 File、抠图结果 dataURL、来源标记。 */
  let pendingRole = null;

  /**
   * 显示一条短暂提示。
   * @param {string} text 提示内容
   */
  function showHint(text) {
    if (!hint) return;
    hint.textContent = text;
    setTimeout(() => {
      if (hint.textContent === text) hint.textContent = '';
    }, 2600);
  }

  /**
   * 渲染索引目录列表。
   * @param {string[]} dirs 目录路径
   */
  function renderDirs(dirs) {
    currentDirs = Array.isArray(dirs) ? dirs.slice() : [];
    if (currentDirs.length === 0) {
      dirsBox.innerHTML = '<div class="empty-state">尚未配置索引目录</div>';
      return;
    }
    dirsBox.innerHTML = currentDirs.map((dir, index) => `
      <div class="dir-item">
        <span class="dir-path" title="${escapeHtml(dir)}">${escapeHtml(dir)}</span>
        <button class="dir-remove" type="button" data-index="${index}">${STRINGS.SET_DIR_REMOVE}</button>
      </div>
    `).join('');
  }

  /**
   * 渲染索引状态文本。
   * @param {object} status 索引状态
   */
  function renderStatus(status) {
    if (!statusText) return;
    if (!status || !status.count) {
      statusText.textContent = `${STRINGS.SET_INDEX_STATUS}：尚未建立索引`;
      return;
    }
    const built = status.building ? '正在重建…' : `更新于 ${formatTime(status.builtAt)}`;
    statusText.textContent = `${STRINGS.SET_INDEX_STATUS}：${status.count} 个文件 · ${built}`;
  }

  /**
   * 渲染形象分区的选中态。
   * @param {object} config AppearanceConfig
   */
  function renderAppearance(config) {
    currentAppearance = config || currentAppearance;
    for (const button of appearanceTypeButtons) {
      button.classList.toggle('is-active', button.dataset.type === currentAppearance.type);
    }
    for (const card of skinCards) {
      card.classList.toggle('is-active', card.dataset.skin === currentAppearance.skin);
    }
    // 3D 款式卡只在 type=3d 时展示（2D 模式下 style3d 被忽略）；绝不新增 data-skin 卡片。
    const is3d = currentAppearance.type === '3d';
    const activeStyle = STYLE3D_IDS.includes(currentAppearance.style3d)
      ? currentAppearance.style3d
      : DEFAULT_STYLE3D;
    style3dGrid?.classList.toggle('is-hidden', !is3d);
    style3dNotice?.classList.toggle('is-hidden', !is3d);
    for (const card of style3dCards) {
      card.classList.toggle('is-active', card.dataset.style3d === activeStyle);
    }
    const isCustom = typeof currentAppearance.skin === 'string'
      && currentAppearance.skin.startsWith('user:');
    if (roleCurrent) {
      roleCurrent.textContent = isCustom
        ? `${STRINGS.SET_ROLE_CURRENT}：${STRINGS.SET_ROLE_CUSTOM}`
        : `${STRINGS.SET_ROLE_CURRENT}：${STRINGS.SET_ROLE_BUILTIN}`;
      roleCurrent.classList.toggle('is-custom', isCustom);
    }
    if (roleCard) roleCard.classList.toggle('is-custom-active', isCustom);
    renderRoleList();
  }

  /**
   * 渲染「我的角色」列表：缩略图 + 名字 + 使用中标记 + 应用/改名/删除。
   * 名字来自 UserRole.name（主进程单一事实源）；缩略图走 buddy://userdata 只读协议。
   */
  function renderRoleList() {
    if (!roleList) return;
    if (roleListEmpty) roleListEmpty.classList.toggle('is-hidden', currentRoles.length > 0);
    if (currentRoles.length === 0) {
      roleList.innerHTML = '';
      return;
    }
    roleList.innerHTML = currentRoles.map((role) => {
      const id = typeof role.id === 'string' ? role.id : '';
      const name = typeof role.name === 'string' && role.name.trim()
        ? role.name.trim().slice(0, 40)
        : '我的角色';
      const used = currentAppearance.skin === `user:${id}`;
      const bytes = Number(role.bytes);
      const size = Number.isFinite(bytes) && bytes > 0 ? ` · ${Math.ceil(bytes / 1024)}KB` : '';
      const created = Number(role.createdAt);
      const time = Number.isFinite(created) && created > 0 ? ` · ${formatTime(created)}` : '';
      const thumb = `buddy://userdata/user-roles/${encodeURIComponent(id)}.png`;
      return `
        <div class="role-item${used ? ' is-used' : ''}">
          <img class="role-thumb" src="${escapeHtml(thumb)}" alt="" draggable="false" />
          <div class="role-meta">
            <span class="role-name">${escapeHtml(name)}${used ? ` <em>${STRINGS.SET_ROLE_USED}</em>` : ''}</span>
            <span class="role-sub">${escapeHtml(time + size)}</span>
          </div>
          <div class="role-item-actions">
            <button class="role-apply-item" type="button" data-role-apply="${escapeHtml(id)}">应用</button>
            <button class="role-rename" type="button" data-role-rename="${escapeHtml(id)}">${STRINGS.SET_ROLE_RENAME}</button>
            <button class="role-remove" type="button" data-role-remove="${escapeHtml(id)}">${STRINGS.TODO_DELETE}</button>
          </div>
        </div>
      `;
    }).join('');
  }

  /** 拉取角色列表（全程本地，零网络）。 */
  async function loadRoles() {
    const result = await unwrap(window.buddyAPI.roleList());
    currentRoles = result.ok && Array.isArray(result.data) ? result.data : [];
    renderRoleList();
  }

  /**
   * 渲染联网搜索分区（Key 只显示掩码，绝不明文回显）。
   * @param {object} config SearchConfig + 掩码字段
   */
  function renderSearch(config) {
    if (!config) return;
    currentSearch = {
      enabled: config.enabled !== false,
      provider: config.provider === 'custom' ? 'custom' : 'public',
      baseUrl: typeof config.baseUrl === 'string' ? config.baseUrl : '',
      apiKey: typeof config.apiKey === 'string' ? config.apiKey : '',
      engine: config.engine || 'generic'
    };
    searchToggle.checked = currentSearch.enabled;
    for (const button of providerButtons) {
      button.classList.toggle('is-active', button.dataset.provider === currentSearch.provider);
    }
    searchBaseUrl.value = currentSearch.baseUrl;
    searchEngine.value = currentSearch.engine;
    searchKey.value = '';
    searchKey.placeholder = config.hasKey
      ? `已配置 ${config.apiKeyMask || ''}（P1，暂不可用）`
      : '未配置（P1，暂不可用）';
  }

  /**
   * 依据当前 Base URL 反查匹配的预设项，让下拉框显示「已配置的服务商」而不是
   * 永远停在「手动填写」。仅做展示同步，不改动输入框内容。
   */
  function syncPreset() {
    if (!presetSelect) return;
    const current = baseUrlInput.value.trim().replace(/\/+$/, '');
    let matched = '';
    for (const option of presetSelect.options) {
      const base = (option.dataset.base || '').replace(/\/+$/, '');
      if (base && current && base === current) {
        matched = option.value;
        break;
      }
    }
    presetSelect.value = matched;
  }

  /** 拉取设置并填充表单。 */
  async function loadSettings() {
    const result = await unwrap(window.buddyAPI.settingsGet());
    if (!result.ok) return;
    const settings = result.data || {};
    const ai = settings.ai || {};
    baseUrlInput.value = ai.baseUrl || '';
    modelInput.value = ai.model || '';
    timeoutInput.value = String(ai.timeoutMs || 15000);
    if (replyStyleSelect) replyStyleSelect.value = ai.replyStyle === 'detailed' ? 'detailed' : 'concise';
    syncPreset();
    keyInput.value = '';
    keyInput.placeholder = settings.hasKey
      ? `已配置 ${ai.apiKeyMask || ''}（留空保持不变）`
      : '未配置，留空则使用本地规则';
    renderDirs(settings.indexDirs);
    currentGeneral = settings.general || currentGeneral;
    reminderToggle.checked = currentGeneral.reminderEnabled !== false;
    autoLaunchToggle.checked = Boolean(currentGeneral.autoLaunch);
    if (intentTagToggle) intentTagToggle.checked = currentGeneral.showIntentTag !== false;
    renderAppearance(settings.appearance);
    await loadRoles();
    renderSearch(settings.search);
    const themeCfg = settings.theme || {};
    syncThemeControls({
      preset: themeCfg.preset || 'deep-space',
      colors: themeCfg.colors || {},
      hasBackground: Boolean(themeCfg.background && themeCfg.background.enabled),
      revision: (themeCfg.background && themeCfg.background.revision) || 0
    });
  }

  /** 拉取索引状态。 */
  async function loadStatus() {
    const result = await unwrap(window.buddyAPI.indexStatus());
    if (result.ok) renderStatus(result.data);
  }

  aiForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const patch = {
      ai: {
        baseUrl: baseUrlInput.value.trim(),
        model: modelInput.value.trim(),
        timeoutMs: Number(timeoutInput.value) || 15000,
        replyStyle: replyStyleSelect && replyStyleSelect.value === 'detailed' ? 'detailed' : 'concise'
      }
    };
    if (keyInput.value.trim()) patch.ai.apiKey = keyInput.value.trim();
    const result = await unwrap(window.buddyAPI.settingsSet(patch));
    if (result.ok) {
      keyInput.value = '';
      showHint(STRINGS.SAVED);
      await loadSettings();
    } else {
      showHint(result.error.message || STRINGS.FAILED);
    }
  });

  // 选中服务商即补全 Base URL 与默认模型；仍可手改，改完再用 syncPreset 反查。
  presetSelect?.addEventListener('change', () => {
    const option = presetSelect.selectedOptions[0];
    if (!option || !option.dataset.base) return;
    baseUrlInput.value = option.dataset.base;
    if (option.dataset.model) modelInput.value = option.dataset.model;
    testButton.disabled = false;
    const label = option.textContent.replace(/[★\s]+$/, '');
    // 免费渠道把「去哪拿 Key」直接说出来，省得用户再去搜教程。
    showHint(option.dataset.tip ? `${label} · ${option.dataset.tip}` : `已填入 ${label}（还需粘上 Key）`);
  });

  // 测试连接：直接拿表单里当前的值去试，不必先保存；Key 留空则用已保存的 Key。
  testButton?.addEventListener('click', async () => {
    testButton.disabled = true;
    const original = testButton.textContent;
    testButton.textContent = '测试中…';
    showHint('正在请求模型…');
    const result = await unwrap(window.buddyAPI.aiTest({
      baseUrl: baseUrlInput.value.trim(),
      apiKey: keyInput.value.trim(),
      model: modelInput.value.trim(),
      timeoutMs: Number(timeoutInput.value) || 15000
    }));
    testButton.disabled = false;
    testButton.textContent = original;
    if (result.ok) {
      const { model, latencyMs, sample } = result.data || {};
      showHint(`连接成功 · ${model} · ${latencyMs}ms · 回显「${sample}」`);
    } else {
      showHint(`连接失败：${result.error.message || STRINGS.FAILED}`);
    }
  });

  dirForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const target = dirInput.value.trim();
    if (!target || currentDirs.includes(target)) {
      dirInput.value = '';
      return;
    }
    const result = await unwrap(window.buddyAPI.settingsSet({
      indexDirs: [...currentDirs, target]
    }));
    if (result.ok) {
      dirInput.value = '';
      await loadSettings();
      await loadStatus();
    } else {
      showHint(result.error.message || STRINGS.FAILED);
    }
  });

  dirsBox.addEventListener('click', async (event) => {
    const button = event.target.closest('button[data-index]');
    if (!button) return;
    const index = Number(button.dataset.index);
    const next = currentDirs.filter((_dir, at) => at !== index);
    const result = await unwrap(window.buddyAPI.settingsSet({ indexDirs: next }));
    if (result.ok) {
      await loadSettings();
      await loadStatus();
    }
  });

  rebuildButton.addEventListener('click', async () => {
    rebuildButton.disabled = true;
    statusText.textContent = `${STRINGS.SET_INDEX_STATUS}：正在重建…`;
    const result = await unwrap(window.buddyAPI.indexRebuild());
    rebuildButton.disabled = false;
    if (!result.ok) {
      showHint(result.error.message || STRINGS.FAILED);
      await loadStatus();
      return;
    }
    await loadStatus();
    showHint(`已索引 ${result.data.count} 个文件`);
  });

  reminderToggle.addEventListener('change', async () => {
    await unwrap(window.buddyAPI.settingsSet({
      general: { ...currentGeneral, reminderEnabled: reminderToggle.checked }
    }));
    await loadSettings();
  });

  autoLaunchToggle.addEventListener('change', async () => {
    await unwrap(window.buddyAPI.settingsSet({
      general: { ...currentGeneral, autoLaunch: autoLaunchToggle.checked }
    }));
    await loadSettings();
  });

  intentTagToggle?.addEventListener('change', async () => {
    await unwrap(window.buddyAPI.settingsSet({
      general: { ...currentGeneral, showIntentTag: intentTagToggle.checked }
    }));
    await loadSettings();
  });

  // —— 形象：一键切换即时生效，持久化由主进程负责 ——
  for (const button of appearanceTypeButtons) {
    button.addEventListener('click', async () => {
      const result = await unwrap(window.buddyAPI.setAppearance({
        type: button.dataset.type,
        skin: currentAppearance.skin,
        model: currentAppearance.model,
        style3d: currentAppearance.style3d || DEFAULT_STYLE3D
      }));
      if (result.ok) renderAppearance(result.data);
      else showHint(result.error.message || STRINGS.FAILED);
    });
  }
  for (const card of skinCards) {
    card.addEventListener('click', async () => {
      // 立绘形象只存在于 2D：从 3D 切到立绘时自动回 2D，避免"选了没反应"。
      const isImageSkin = IMAGE_SKINS.includes(card.dataset.skin);
      const nextType = isImageSkin ? '2d' : currentAppearance.type;
      const result = await unwrap(window.buddyAPI.setAppearance({
        type: nextType,
        skin: card.dataset.skin,
        model: currentAppearance.model,
        style3d: currentAppearance.style3d || DEFAULT_STYLE3D
      }));
      if (result.ok) renderAppearance(result.data);
      else showHint(result.error.message || STRINGS.FAILED);
    });
  }

  // —— 3D 款式：dispose + 重建由 pet.js 负责；这里只持久化 appearance.style3d ——
  for (const card of style3dCards) {
    card.addEventListener('click', async () => {
      const id = card.dataset.style3d;
      if (!STYLE3D_IDS.includes(id)) return;
      const result = await unwrap(window.buddyAPI.setAppearance({
        type: '3d',
        skin: currentAppearance.skin,
        model: currentAppearance.model,
        style3d: id
      }));
      if (result.ok) renderAppearance(result.data);
      else showHint(result.error.message || STRINGS.FAILED);
    });
  }

  // —— 联网搜索：开关与模式复用 settings:set，不新增通道 ——
  searchToggle.addEventListener('change', async () => {
    const result = await unwrap(window.buddyAPI.settingsSet({
      search: { enabled: searchToggle.checked }
    }));
    if (result.ok) showHint(STRINGS.SAVED);
    else showHint(result.error.message || STRINGS.FAILED);
  });
  for (const button of providerButtons) {
    button.addEventListener('click', async () => {
      const result = await unwrap(window.buddyAPI.settingsSet({
        search: { provider: button.dataset.provider }
      }));
      if (result.ok) showHint(STRINGS.SAVED);
      else showHint(result.error.message || STRINGS.FAILED);
    });
  }
  for (const field of [searchBaseUrl, searchEngine]) {
    field?.addEventListener('change', async () => {
      const result = await unwrap(window.buddyAPI.settingsSet({
        search: { baseUrl: searchBaseUrl.value.trim(), engine: searchEngine.value }
      }));
      if (!result.ok) showHint(result.error.message || STRINGS.FAILED);
    });
  }

  // —— 主题调色：取色器 / 预设 / 背景图 / 恢复默认 / 导入导出 ——
  let colorDebounce = null;

  /**
   * 同步主题控件与实时预览。
   * @param {object} payload ThemeChangedPayload（或部分字段）
   */
  function syncThemeControls(payload) {
    if (!payload) return;
    currentTheme = {
      ...currentTheme,
      ...payload,
      colors: { ...currentTheme.colors, ...(payload.colors || {}) }
    };
    applyTheme(currentTheme);
    for (const input of colorInputs) {
      const key = input.dataset.colorKey;
      const value = currentTheme.colors[key];
      if (typeof value !== 'string') continue;
      input.value = value.length === 4
        ? `#${value[1]}${value[1]}${value[2]}${value[2]}${value[3]}${value[3]}`
        : value.slice(0, 7);
      const label = input.parentElement ? input.parentElement.querySelector('.color-value') : null;
      if (label) label.textContent = value;
    }
    for (const button of presetButtons) {
      button.classList.toggle('is-active', button.dataset.preset === currentTheme.preset);
    }
    if (themeBgStatus) {
      themeBgStatus.textContent = currentTheme.hasBackground
        ? `当前：已设置（v${currentTheme.revision}）`
        : '当前：无';
    }
  }

  /**
   * 提交主题补丁并即时预览。
   * @param {object} patch ThemeSetPayload
   * @returns {Promise<boolean>} 是否成功
   */
  async function submitTheme(patch) {
    const result = await unwrap(window.buddyAPI.themeSet(patch));
    if (!result.ok) {
      showHint(result.error.message || STRINGS.FAILED);
      return false;
    }
    syncThemeControls(result.data);
    showHint(STRINGS.THEME_OK);
    return true;
  }

  for (const input of colorInputs) {
    input.addEventListener('input', () => {
      const key = input.dataset.colorKey;
      if (!THEME_COLOR_KEYS.includes(key)) return;
      const value = input.value;
      const label = input.parentElement ? input.parentElement.querySelector('.color-value') : null;
      if (label) label.textContent = value;
      clearTimeout(colorDebounce);
      colorDebounce = setTimeout(() => submitTheme({ colors: { [key]: value } }), 80);
    });
  }
  for (const button of presetButtons) {
    button.addEventListener('click', () => submitTheme({
      colors: { ...THEME_PRESETS[button.dataset.preset] },
      preset: button.dataset.preset
    }));
  }
  themeReset?.addEventListener('click', async () => {
    const applied = await submitTheme({
      colors: { ...THEME_DEFAULT_COLORS }, preset: 'deep-space', background: null
    });
    if (applied) showHint(STRINGS.THEME_RESET_OK);
  });

  themeBgUpload?.addEventListener('click', () => themeBgFile?.click());
  themeBgFile?.addEventListener('change', async () => {
    const file = themeBgFile.files && themeBgFile.files[0];
    themeBgFile.value = '';
    if (!file) return;
    try {
      const dataUrl = await fileToPngDataUrl(file);
      await submitTheme({ background: { dataUrl } });
    } catch (error) {
      showHint(error && error.message ? error.message : STRINGS.FAILED);
    }
  });
  themeBgClear?.addEventListener('click', () => submitTheme({ background: null }));

  // P2/C10：导出 / 导入主题 JSON（导入只取合法颜色键，非法值由主进程回落默认）。
  themeExport?.addEventListener('click', () => {
    const payload = JSON.stringify({ preset: currentTheme.preset, colors: currentTheme.colors }, null, 2);
    const url = URL.createObjectURL(new Blob([payload], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'buddy-theme.json';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  themeImport?.addEventListener('click', () => themeImportFile?.click());
  themeImportFile?.addEventListener('change', async () => {
    const file = themeImportFile.files && themeImportFile.files[0];
    themeImportFile.value = '';
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      const colors = {};
      for (const key of THEME_COLOR_KEYS) {
        const value = parsed && parsed.colors ? parsed.colors[key] : null;
        if (typeof value === 'string' && /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(value)) {
          colors[key] = value;
        }
      }
      if (Object.keys(colors).length === 0) {
        showHint('主题文件格式不正确，已忽略');
        return;
      }
      await submitTheme({ colors });
    } catch {
      showHint('主题文件格式不正确，已忽略');
    }
  });

  // 主题由 theme.js 自行 applyTheme；这里只同步控件显示。
  window.buddyAPI.onThemeChanged?.((payload) => syncThemeControls(payload));

  // —— 我的角色：上传 / 抠图 / 预览 / 容差 / 应用 / 重置 ——
  let toleranceDebounce = null;

  /**
   * 显示或清空一张预览图。
   * @param {'original'|'cutout'} which 预览区
   * @param {string} url 图片 URL；空串表示清空
   */
  function showRolePreview(which, url) {
    const img = which === 'original' ? roleOriginalPreview : roleCutoutPreview;
    const empty = which === 'original' ? roleOriginalEmpty : roleCutoutEmpty;
    if (!img) return;
    if (url) {
      img.src = url;
      img.classList.remove('is-hidden');
      if (empty) empty.classList.add('is-hidden');
    } else {
      img.removeAttribute('src');
      img.classList.add('is-hidden');
      if (empty) empty.classList.remove('is-hidden');
    }
  }

  /** 清空待应用状态（不改动当前桌宠角色）。 */
  function clearPendingRole() {
    if (pendingRole && pendingRole.objectUrl) URL.revokeObjectURL(pendingRole.objectUrl);
    pendingRole = null;
    showRolePreview('original', '');
    showRolePreview('cutout', '');
  }

  /** 按当前容差重跑抠图并刷新预览（纯本地，失败保留原图预览）。 */
  async function rerunCutout() {
    if (!pendingRole) return;
    const tolerance = Number(roleTolerance ? roleTolerance.value : DEFAULT_TOLERANCE);
    if (roleToleranceValue) roleToleranceValue.textContent = String(tolerance);
    showRolePreview('cutout', '');
    try {
      const result = await cutoutImage(pendingRole.file, tolerance);
      pendingRole.dataUrl = result.dataUrl;
      pendingRole.source = 'cutout';
      showRolePreview('cutout', result.dataUrl);
      if (result.removedRatio < 0.01) {
        showHint('未检测到可去除的背景，可调整容差，或点「使用原图不抠图」');
      }
    } catch (error) {
      pendingRole.dataUrl = '';
      showHint((error && error.message) || STRINGS.ROLE_ERR_CUTOUT);
    }
  }

  roleUploadBtn?.addEventListener('click', () => roleFile?.click());
  roleFile?.addEventListener('change', async () => {
    const file = roleFile.files && roleFile.files[0];
    roleFile.value = '';
    if (!file) return;
    try {
      validateRoleFile(file);
      clearPendingRole();
      const objectUrl = URL.createObjectURL(file);
      pendingRole = { file, objectUrl, dataUrl: '', source: 'cutout' };
      showRolePreview('original', objectUrl);
      await rerunCutout();
    } catch (error) {
      showHint((error && error.message) || STRINGS.ROLE_ERR_FORMAT);
    }
  });

  roleOriginalBtn?.addEventListener('click', async () => {
    if (!pendingRole) {
      showHint('请先选择一张角色图片');
      return;
    }
    try {
      const dataUrl = await encodeOriginal(pendingRole.file);
      pendingRole.dataUrl = dataUrl;
      pendingRole.source = 'original';
      showRolePreview('cutout', dataUrl);
      showHint('已使用原图，不抠图');
    } catch (error) {
      showHint((error && error.message) || STRINGS.ROLE_ERR_DECODE);
    }
  });

  // 抠图工作台：把当前待应用图片的**原图**交给编辑器窗口（图片全程内存，零网络）。
  // 编辑器只是「生成 dataURL 的前置工具」，产物回到 pendingRole，应用仍走 roleAdd。
  // editorSessionRole 记录「这次编辑针对的是哪一张待应用图片」：编辑器开着时用户若在
  // 面板重新选了图，旧结果就不能套到新图上（对象身份比对，杜绝张冠李戴）。
  let editorSessionRole = null;
  roleEditorBtn?.addEventListener('click', async () => {
    if (!pendingRole) {
      showHint(STRINGS.ROLE_EDITOR_NEED_IMAGE);
      return;
    }
    const target = pendingRole;
    if (roleEditorBtn) roleEditorBtn.disabled = true;
    try {
      const dataUrl = await encodeOriginal(target.file);
      editorSessionRole = target;
      const opened = await unwrap(window.buddyAPI.roleEditorOpen(dataUrl));
      if (!opened.ok) {
        editorSessionRole = null;
        showHint(opened.error.message || STRINGS.ROLE_EDITOR_OPEN_FAILED);
      }
    } catch (error) {
      editorSessionRole = null;
      showHint((error && error.message) || STRINGS.ROLE_EDITOR_OPEN_FAILED);
    } finally {
      if (roleEditorBtn) roleEditorBtn.disabled = false;
    }
  });

  // 编辑器「完成」后主进程回传 PNG：只刷新去背预览，不动当前桌宠角色。
  window.buddyAPI.onRoleEditorResult?.((payload) => {
    const dataUrl = payload && typeof payload.dataUrl === 'string' ? payload.dataUrl : '';
    if (!dataUrl.startsWith('data:image/png;base64,')) {
      showHint(STRINGS.ROLE_EDITOR_FAILED);
      return;
    }
    if (!pendingRole || editorSessionRole !== pendingRole) {
      // 待应用图片已换（或已清空）：结果无处安放，明确告知而不是静默套到别的图上。
      editorSessionRole = null;
      showHint('抠图结果已生成，但待应用的图片已经变了，请对着当前图片重新点「手动抠图」');
      return;
    }
    editorSessionRole = null;
    pendingRole.dataUrl = dataUrl;
    pendingRole.source = 'cutout';
    // 标记为人工产物：容差滑块只服务自动抠图，不能再悄悄覆盖手动精修的结果。
    pendingRole.manual = true;
    showRolePreview('cutout', dataUrl);
    showHint(STRINGS.ROLE_EDITOR_OK);
  });

  roleTolerance?.addEventListener('input', () => {
    if (roleToleranceValue) roleToleranceValue.textContent = roleTolerance.value;
    if (!pendingRole || pendingRole.source === 'original' || pendingRole.manual) return;
    clearTimeout(toleranceDebounce);
    toleranceDebounce = setTimeout(() => rerunCutout(), 120);
  });

  roleApply?.addEventListener('click', async () => {
    if (!pendingRole || !pendingRole.dataUrl) {
      showHint('请先上传图片并完成抠图预览');
      return;
    }
    if (currentRoles.length >= 20) {
      showHint(STRINGS.SET_ROLE_LIMIT);
      return;
    }
    const builtinSkin = IMAGE_SKINS.includes(currentAppearance.skin) ? currentAppearance.skin : 'rich-cat';
    if (roleApply) roleApply.disabled = true;
    const added = await unwrap(window.buddyAPI.roleAdd({
      dataUrl: pendingRole.dataUrl,
      name: (pendingRole.file.name || '我的角色').replace(/\.[^.]+$/, '').slice(0, 40) || '我的角色',
      source: pendingRole.source,
      previousSkin: builtinSkin
    }));
    if (!added.ok) {
      if (roleApply) roleApply.disabled = false;
      showHint(added.error.message || STRINGS.FAILED);
      return;
    }
    const applied = await unwrap(window.buddyAPI.setAppearance({
      type: '2d',
      skin: `user:${added.data.id}`,
      model: '',
      style3d: currentAppearance.style3d || DEFAULT_STYLE3D
    }));
    if (roleApply) roleApply.disabled = false;
    if (!applied.ok) {
      showHint(applied.error.message || STRINGS.FAILED);
      return;
    }
    renderAppearance(applied.data);
    showHint(STRINGS.ROLE_OK_APPLIED);
    clearPendingRole();
  });

  roleReset?.addEventListener('click', async () => {
    const skin = currentAppearance.skin;
    // 当前不是自定义角色时无需删除，直接提示即可（幂等）。
    if (typeof skin !== 'string' || !skin.startsWith('user:')) {
      showHint(STRINGS.ROLE_RESET_OK);
      return;
    }
    const removed = await unwrap(window.buddyAPI.roleRemove(skin.slice('user:'.length)));
    if (!removed.ok) {
      showHint(removed.error.message || STRINGS.FAILED);
      return;
    }
    await loadSettings();
    showHint(STRINGS.ROLE_RESET_OK);
  });

  // —— 角色列表：切换应用 / 改名 / 删除（全部本地，零网络）——
  roleList?.addEventListener('click', async (event) => {
    const button = event.target.closest('button[data-role-apply], button[data-role-rename], button[data-role-remove]');
    if (!button) return;
    const id = button.dataset.roleApply || button.dataset.roleRename || button.dataset.roleRemove;
    if (!id) return;

    if (button.dataset.roleApply) {
      const result = await unwrap(window.buddyAPI.setAppearance({
        type: '2d',
        skin: `user:${id}`,
        model: currentAppearance.model,
        style3d: currentAppearance.style3d || DEFAULT_STYLE3D
      }));
      if (!result.ok) showHint(result.error.message || STRINGS.FAILED);
      else await loadSettings();
      return;
    }

    if (button.dataset.roleRemove) {
      const result = await unwrap(window.buddyAPI.roleRemove(id));
      if (!result.ok) showHint(result.error.message || STRINGS.FAILED);
      else await loadSettings();
      return;
    }

    // 改名弹层：名字来自 UserRole.name，主进程负责校验与落盘。
    const role = currentRoles.find((item) => item && item.id === id);
    renameTargetId = id;
    if (renameInput) renameInput.value = role && typeof role.name === 'string' ? role.name.slice(0, 40) : '';
    renameModal?.classList.remove('is-hidden');
    renameInput?.focus();
  });

  /** 关闭改名弹层。 */
  function closeRename() {
    renameModal?.classList.add('is-hidden');
    renameTargetId = '';
  }

  renameClose?.addEventListener('click', closeRename);
  renameCancel?.addEventListener('click', closeRename);
  renameModal?.addEventListener('click', (event) => {
    if (event.target === renameModal) closeRename();
  });
  renameForm?.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!renameTargetId) return;
    const name = typeof renameInput.value === 'string' ? renameInput.value.trim().slice(0, 40) : '';
    const result = await unwrap(window.buddyAPI.roleRename(renameTargetId, name));
    if (!result.ok) {
      showHint(result.error.message || STRINGS.FAILED);
      return;
    }
    closeRename();
    // 改名广播会由主进程发往双窗；这里也主动刷新一次列表，保证即时可见。
    await loadSettings();
    showHint(STRINGS.SET_ROLE_RENAME_OK);
  });

  // —— 关于 / 署名许可弹层（C14）——
  if (aboutBody) aboutBody.textContent = THIRD_PARTY_NOTICES;
  aboutOpen?.addEventListener('click', () => aboutModal?.classList.remove('is-hidden'));
  aboutClose?.addEventListener('click', () => aboutModal?.classList.add('is-hidden'));
  aboutModal?.addEventListener('click', (event) => {
    if (event.target === aboutModal) aboutModal.classList.add('is-hidden');
  });

  // 桌宠窗或另一处面板改了形象时，保持设置视图同步。
  window.buddyAPI.onAppearanceChanged?.((payload) => renderAppearance(payload));

  window.buddyAPI.onIndexProgress((payload) => {
    if (!payload) return;
    if (payload.phase === 'start') {
      statusText.textContent = `${STRINGS.SET_INDEX_STATUS}：正在建立索引…`;
    } else if (payload.phase === 'done') {
      statusText.textContent = `${STRINGS.SET_INDEX_STATUS}：${payload.count} 个文件 · 更新于 ${formatTime(Date.now())}`;
    }
  });

  /** 激活设置视图：每次进入都同步最新配置与状态。 */
  function activate() {
    loadSettings();
    loadStatus();
  }

  /** 应用商店「抠图」入口：定位到角色分区并提示先上传图片。 */
  function focusRole() {
    showHint('先上传一张角色图片，再点「手动抠图」精修');
    if (roleCard && typeof roleCard.scrollIntoView === 'function') {
      roleCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  return { activate, focusRole };
}
