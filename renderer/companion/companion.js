/**
 * 陪伴中心渲染层：手机桌面 / 应用商城 / 手机内聊天·待办·设置 / 我的世界式物品栏 /
 * 赠送 / 好感度 / 外观调色。
 *
 * v2.1.0：四个系统软件（chat / todo / settings / store）共用 openPhoneApp() 路由与返回栈，
 * 系统三件套一律在手机窗口内全屏运行，绝不调用 openPanel() 打开右侧独立面板窗。
 *
 * 纪律：
 *  - 只通过 buddyAPI 与主进程通信，渲染层不出现任何 IPC 通道字符串；
 *  - 所有静态目录（物品、应用、等级、配色）由主进程随 state 下发，本层不硬编码业务数据；
 *  - 所有插入 DOM 的文本经 escapeHtml，杜绝坏档 / 未来扩展带来的注入；
 *  - 单一 action 通道 + 每次动作回带完整 state，渲染层只做「拿 state → 重绘」。
 */

import {
  $, $$, unwrap, rgbOf, formatTime, formatDuration, chatWelcome, SKIN_NAMES, STYLE3D_IDS, DEFAULT_STYLE3D
} from '../shared/ui.js';
import THIRD_PARTY_NOTICES from '../shared/notices.js';
// v3.6.0：联机对战入口（外部 CSS + textContent，零网络调用；pvp.enabled=false 时不创建任何节点）
import { mountPvpEntry } from '../pvp/pvp-lobby.js';

/**
 * 顶部导航页签。v3.6.0：物品栏与赠送融合为统一「背包」页，顶部只剩「手机 / 背包」两个入口。
 */
const TABS = Object.freeze(['phone', 'bag']);
/**
 * 向后兼容的旧页签名。桌宠快捷栏 / 系统托盘 / IPC 切页通道 / 深链 ?tab=
 * 仍可能传 'gift'，必须继续可用：等价路由到背包页并进入「可赠送」态，绝不报错。
 */
const LEGACY_TABS = Object.freeze(['gift']);
const ROUTED_PAGES = Object.freeze([...TABS, ...LEGACY_TABS, 'achievement']);
/** @type {string} 成就页当前子页签（地牢 / 雷霆战机） */
let achievementTab = 'dungeon';
/**
 * 手机内全屏应用白名单：与 main/companion.js 的 kind='app' / 'store' 对应。
 * v3.6.0：`pvp` 是渲染层动态应用视图（`#app-pvp`），仅在 `mountPvpCard()` 判定
 * `pvp.enabled !== false` 后才创建；未挂载时 openPhoneApp 会因缺少视图直接返回。
 */
const PHONE_APPS = Object.freeze(['store', 'chat', 'todo', 'settings', 'music', 'wallpaper', 'role', 'buddy', 'pvp', 'guide', 'achievement']);
const WEEK = Object.freeze(['日', '一', '二', '三', '四', '五', '六']);
/** 与 package.json 保持一致，静态契约会逐字校验。 */
const APP_VERSION = '4.9.0';
/**
 * v3.8.4 UI：手机桌面「视图分页」。数据模型扩至 48 个槽位，
 * 一次渲染一页：48 ÷ 6 = 每页 8 个（4 列 × 2 行）。
 * 文件夹同样占一个槽位，内部可收纳多个应用；槽位索引与移动 / 右键逻辑保持兼容。
 */
const PHONE_PAGE_COUNT = 6;
const PHONE_SLOTS_PER_PAGE = 8;
/** 聊天快捷短语与表情（纯展示数据，零外部素材）。 */
const CHAT_QUICK = Object.freeze(['在吗？', '讲个笑话', '今天天气怎么样', '帮我找文件']);
const CHAT_EMOJIS = Object.freeze(['😀', '🥰', '😎', '🤖', '✨', '🔥', '🎮', '🌙', '☕', '🐣', '💎', '🚀', '🎁', '🪶', '❄', '⚡']);
/** 内置立绘皮肤（与 renderer/pet/pet.js 的 IMAGE_SKINS 一致）。 */
const IMAGE_SKINS = Object.freeze(['rich-cat', 'scientist-cat', 'steampunk-cat', 'naiwa-frog', 'xiaofeiyu']);

/** 外观预设：与 panel/theme.js 的 THEME_PRESETS、constants 的默认值逐字一致。 */
const THEME_PRESETS = Object.freeze({
  'deep-space': Object.freeze({
    bg: '#10132b', bgSoft: '#191d3c', card: '#262b58', line: '#969fff',
    primary: '#7c8cff', primaryDeep: '#6a5cff', accent: '#b18cff',
    ink: '#eef1ff', muted: '#a4abd8', danger: '#ff8ba7'
  }),
  'warm-sun': Object.freeze({
    bg: '#2b1a12', bgSoft: '#3a2418', card: '#4a2c1c', line: '#ffb27a',
    primary: '#ff9f4d', primaryDeep: '#e8842f', accent: '#ffd166',
    ink: '#fff3e4', muted: '#d8b394', danger: '#ff7a66'
  }),
  forest: Object.freeze({
    bg: '#0f2419', bgSoft: '#163024', card: '#1e3d2c', line: '#8fd6a8',
    primary: '#5cbf8a', primaryDeep: '#3f9e6d', accent: '#a3e635',
    ink: '#eaf7ef', muted: '#9dbfa8', danger: '#ff8ba7'
  }),
  sakura: Object.freeze({
    bg: '#2a1a26', bgSoft: '#38222f', card: '#472c3b', line: '#f0a8c8',
    primary: '#ff9ec4', primaryDeep: '#e87fa8', accent: '#c9a6ff',
    ink: '#fff0f6', muted: '#d0a8bc', danger: '#ff7a8f'
  })
});
const PRESET_LABELS = Object.freeze([
  ['deep-space', '深空蓝', '#7c8cff', '#b18cff'],
  ['warm-sun', '暖阳橙', '#ff9f4d', '#ffd166'],
  ['forest', '森林绿', '#5cbf8a', '#a3e635'],
  ['sakura', '樱花粉', '#ff9ec4', '#c9a6ff']
]);
const THEME_COLOR_ROWS = Object.freeze([
  ['primary', '主色'], ['accent', '强调色'], ['primaryDeep', '深主色'],
  ['bg', '背景'], ['card', '卡片'], ['ink', '文字']
]);

/**
 * 界面画风（v3.6.9）：与「预设配色」正交的两个维度。
 * 配色只换 10 个颜色变量；画风换的是整套界面语言（底纹 / 卡片材质 / 图标形状 / 字体 / 圆角 / 描边）。
 * id 必须与 main/constants.js 的 UI_STYLES 逐字一致；CSS 按 html[data-style="id"] 挂载。
 */
const UI_STYLES = Object.freeze([
  ['cyber', '科技炫彩', '霓虹描边 · 深空网格', '#2ee6ff', '#8b5cff'],
  ['guofeng', '古风水墨', '宣纸底纹 · 朱砂方印', '#b23a2e', '#4f7a6a'],
  ['anime', '动漫二次元', '蓝天云朵 · 粗描硬阴影', '#7ec8ff', '#ff8fc7'],
  ['pixel', '像素复古', '8-bit 色块 · 扫描线', '#38b764', '#ffcd75'],
  ['minimal', '极简留白', '纯白卡片 · 细线淡影', '#2f6df6', '#d8dae0'],
  ['vapor', '蒸汽波', '霓虹落日 · 透视网格', '#ff6ad5', '#5ce1e6']
]);
/** 默认画风：与 main/constants.js 的 DEFAULT_UI_STYLE 一致。 */
const DEFAULT_UI_STYLE = 'cyber';

let currentState = null;
/** v3.7.5：陪伴中心窗口置顶状态（只反映窗口层级，不参与任何页面路由）。 */
let companionPinned = false;
/** @type {object|null} 主进程只读聚合的成就数据（game + dungeon） */
let currentAchievements = null;
let currentTab = 'phone';
let bagMode = 'bag';
let selectedUid = '';
let storeOpen = false;
let petName = 'Buddy';
let petAppearance = null;
let weather = null;
let moveAppId = '';
let ctxAppId = '';
/** v3.8.4：当前右键的文件夹 id（与应用右键互斥）。 */
let ctxFolderId = '';
/** v3.8.2：正在重命名的快捷方式 / 文件夹 id（空串表示输入层未打开）。 */
let renameTargetId = '';
let searchText = '';
/** v3.8.4 UI：当前手机桌面视图页（0-based，6 页 × 8 个 = 48 槽位）。 */
let phonePage = 0;
/** v3.8.4：当前展开的文件夹 id（空串表示未展开）。 */
let openFolderId = '';
let toastTimer = null;
let themeReady = false;
let currentThemeColors = { ...THEME_PRESETS['deep-space'] };
let currentPreset = 'deep-space';
/** @type {string} 当前界面画风（v3.6.9） */
let currentUiStyle = DEFAULT_UI_STYLE;

/* ── v2.1.0：手机内应用状态 ──
 * 聊天 / 待办 / 设置与商城共用一套 app-view 显隐与返回栈，
 * 三者一律在手机窗口内运行，不再调用 openPanel() 打开右侧独立面板窗。 */
let activeApp = '';
let appStack = [];
let pendingNavigateApp = '';
let chatMessages = [];
let chatBusy = false;
let chatReady = false;
let todoCategories = [];
let todosCache = [];
let todoFilter = 'all';
let currentSettings = null;
let indexInfo = null;
let netInfo = null;
let setDetailKey = '';
/** v3.7.1：自动更新状态（由主进程推送；未收到时为 null）。 */
let updaterState = null;

/** @param {unknown} value 任意值 @returns {string} HTML 安全文本 */
function escapeHtml(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
}

/**
 * 调一次陪伴动作；失败弹 toast，成功顺手把回带的 state 存下来。
 * @param {string} action 动作名
 * @param {object} [payload] 参数
 * @returns {Promise<object|null>} 动作结果
 */
async function act(action, payload = {}) {
  const result = await unwrap(window.buddyAPI.companionAction(action, payload));
  if (!result.ok) {
    toast(`操作失败：${result.error && result.error.message ? result.error.message : '请重试'}`);
    return null;
  }
  const data = result.data || {};
  if (data.state) currentState = data.state;
  if (data.achievements) currentAchievements = data.achievements;
  return data;
}

/**
 * 同步标题栏置顶按钮外观。
 * 只改按钮自身：不动 currentTab / 不动 app 返回栈 / 不触发 setTab，
 * 确保开关不会「顶掉」用户正在看的手机或背包页面。
 * @param {boolean} pinned 是否已置顶
 */
function setPinState(pinned) {
  companionPinned = Boolean(pinned);
  const btn = $('#win-pin');
  if (!btn) return;
  btn.classList.toggle('is-active', companionPinned);
  btn.setAttribute('aria-pressed', companionPinned ? 'true' : 'false');
  btn.title = companionPinned ? '取消置顶（不影响当前页面）' : '置顶窗口（不影响当前页面）';
  btn.setAttribute('aria-label', companionPinned ? '取消置顶窗口' : '置顶窗口');
}

/** @param {string} text 提示文案 @param {number} [duration] 毫秒 */
function toast(text, duration = 2600) {
  const node = $('#toast');
  if (!node) return;
  clearTimeout(toastTimer);
  node.textContent = String(text || '');
  node.classList.remove('is-hidden');
  toastTimer = setTimeout(() => node.classList.add('is-hidden'), duration);
}

/**
 * 当前桌宠头像地址：内置立绘走 app 协议，自定义角色走 userdata 只读协议。
 * @returns {string} 头像 URL
 */
function petAvatarSrc() {
  const skin = petAppearance && typeof petAppearance.skin === 'string' ? petAppearance.skin : 'rich-cat';
  return skin.startsWith('user:')
    ? `buddy://userdata/user-roles/${skin.slice(5)}.png`
    : `buddy://app/pet/skins/${skin}.png`;
}

/**
 * 把本机时间同步到所有手机内应用的状态栏（每秒一次）。
 * @param {string} time HH:MM
 */
function syncAppClock(time) {
  $$('[data-app-time]').forEach((node) => { node.textContent = time; });
}

/**
 * 重新拉取当前自称 / 形象 / 待办分类（换形象后三处展示要同步）。
 * @returns {Promise<void>}
 */
async function refreshPetIdentity() {
  const result = await unwrap(window.buddyAPI.getState());
  if (!result.ok || !result.data) return;
  const data = result.data;
  petName = typeof data.currentPetName === 'string' && data.currentPetName.trim()
    ? data.currentPetName.trim() : 'Buddy';
  petAppearance = data.settings && data.settings.appearance ? data.settings.appearance : null;
  if (Array.isArray(data.todoCategories)) todoCategories = data.todoCategories;
}

/* ───────────────────── 主题调色 ───────────────────── */

/**
 * 应用主题变量。
 *
 * v3.6.0：在既有主题体系上扩展科技炫彩（cyber / neon）所需的派生变量，
 * 不硬编码覆盖用户可选的其他主题——主色 / 强调色 / 文字色仍由用户在设置里选，
 * 炫彩层只追加霓虹辅色与发光强度，用户换主题时整体跟着变。
 *
 * @param {object} [payload] themeSet / theme:changed 负载
 */
function applyThemeVars(payload) {
  const raw = payload && payload.colors && typeof payload.colors === 'object' ? payload.colors : {};
  const colors = { ...THEME_PRESETS['deep-space'] };
  for (const key of Object.keys(colors)) {
    if (typeof raw[key] === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(raw[key])) colors[key] = raw[key];
  }
  currentThemeColors = colors;
  if (payload && typeof payload.preset === 'string') currentPreset = payload.preset;
  // v3.6.9：画风走 data-style，CSS 层按它挂载；非法值回落默认，绝不写进 DOM。
  if (payload && typeof payload.style === 'string'
      && UI_STYLES.some(([id]) => id === payload.style)) {
    currentUiStyle = payload.style;
  }
  document.documentElement.setAttribute('data-style', currentUiStyle);
  const root = document.documentElement.style;
  root.setProperty('--pet-primary', colors.primary);
  root.setProperty('--pet-primary-rgb', rgbOf(colors.primary) || '124, 140, 255');
  root.setProperty('--pet-accent', colors.accent);
  root.setProperty('--pet-accent-rgb', rgbOf(colors.accent) || '177, 140, 255');
  root.setProperty('--ink', colors.ink);
  root.setProperty('--muted', colors.muted);
}

/** 同步取色器与预设高亮（不重建 DOM，避免输入时丢焦点）。 */
function syncThemeInputs() {
  if (!themeReady) return;
  for (const [key] of THEME_COLOR_ROWS) {
    const input = document.querySelector(`#theme-colors [data-color-key="${key}"]`);
    const code = document.querySelector(`#theme-colors [data-color-code="${key}"]`);
    if (input) input.value = currentThemeColors[key];
    if (code) code.textContent = currentThemeColors[key];
  }
  $$('#theme-presets .preset-btn').forEach((node) => {
    node.classList.toggle('is-active', node.dataset.preset === currentPreset);
  });
}

/** 初始化调色面板（只绑一次事件）。 */
function renderThemeControls() {
  if (!themeReady) {
    $('#theme-presets').innerHTML = PRESET_LABELS.map(([id, label, a, b]) => `
      <button class="preset-btn" type="button" data-preset="${id}">
        <span class="preset-dots"><i style="background:${a}"></i><i style="background:${b}"></i></span>${label}
      </button>`).join('');
    $('#theme-colors').innerHTML = THEME_COLOR_ROWS.map(([key, label]) => `
      <label class="color-row"><input type="color" data-color-key="${key}" value="${currentThemeColors[key]}" />
        <span>${label}</span><code data-color-code="${key}">${currentThemeColors[key]}</code></label>`).join('');

    $('#theme-presets').addEventListener('click', async (event) => {
      const btn = event.target.closest('.preset-btn');
      if (!btn) return;
      const preset = btn.dataset.preset;
      const colors = THEME_PRESETS[preset];
      if (!colors) return;
      currentPreset = preset;
      applyThemeVars({ colors, preset });
      syncThemeInputs();
      await unwrap(window.buddyAPI.themeSet({ preset, colors: { ...colors } }));
      toast(`已切换到「${PRESET_LABELS.find((row) => row[0] === preset)[1]}」配色`);
    });
    // input 只做本地即时预览，change 才落盘，避免拖动取色器时刷屏写文件。
    $('#theme-colors').addEventListener('input', (event) => {
      const input = event.target.closest('input[data-color-key]');
      if (!input) return;
      currentPreset = 'custom';
      applyThemeVars({ colors: gatherThemeColors(), preset: 'custom' });
      syncThemeInputs();
    });
    $('#theme-colors').addEventListener('change', async () => {
      const colors = gatherThemeColors();
      currentPreset = 'custom';
      applyThemeVars({ colors, preset: 'custom' });
      await unwrap(window.buddyAPI.themeSet({ preset: 'custom', colors }));
    });
    themeReady = true;
  }
  syncThemeInputs();
}

/** @returns {object} 取色器当前六色 */
function gatherThemeColors() {
  const colors = { ...currentThemeColors };
  for (const [key] of THEME_COLOR_ROWS) {
    const input = document.querySelector(`#theme-colors [data-color-key="${key}"]`);
    if (input && /^#[0-9a-fA-F]{6}$/.test(input.value)) colors[key] = input.value;
  }
  return colors;
}

/* ───────────────────── 时间 / 天气 ───────────────────── */

/** 刷新状态栏与大时钟（本机时间，每秒一次）。 */
function tickClock() {
  const d = new Date();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const time = `${hh}:${mm}`;
  $('#status-time').textContent = time;
  $('#clock-time').textContent = time;
  $('#clock-date').textContent = `${d.getMonth() + 1}/${d.getDate()} 周${WEEK[d.getDay()]}`;
  syncAppClock(time);
}

/** @param {number} code WMO 天气码 @returns {string} 中文描述 */
function describeCode(code) {
  const n = Number(code);
  if (!Number.isFinite(n)) return '多云';
  if (n === 0) return '晴';
  if (n <= 2) return '多云';
  if (n === 3) return '阴';
  if (n === 45 || n === 48) return '有雾';
  if (n >= 51 && n <= 57) return '毛毛雨';
  if (n >= 61 && n <= 67) return '有雨';
  if (n >= 71 && n <= 77) return '有雪';
  if (n >= 80 && n <= 82) return '阵雨';
  if (n === 85 || n === 86) return '阵雪';
  if (n >= 95) return '雷雨';
  return '多云';
}

/** @param {number} code WMO 天气码 @returns {string} 天气图标 */
function weatherIcon(code) {
  const text = describeCode(code);
  if (text === '晴') return '☀';
  if (text === '多云' || text === '阴') return '⛅';
  if (text.includes('雨')) return '🌧';
  if (text.includes('雪')) return '❄';
  if (text === '有雾') return '🌫';
  if (text === '雷雨') return '⛈';
  return '☀';
}

/** 刷新天气小组件与右侧「今日陪伴数据」。 */
function renderWidgets() {
  const s = currentState;
  if (!s) return;
  $('#wx-aff').textContent = String(s.affection);
  $('#wx-days').textContent = String(s.checkinDays);
  $('#wx-gifts').textContent = String(s.giftsGiven);
  $('#wx-level').textContent = s.level.name;
  const pct = Math.round((s.level.progress || 0) * 100);
  const deg = pct * 3.6;
  $('#wx-ring').style.setProperty('--ring-deg', `${deg}deg`);
  $('#wx-ring-label').textContent = `${pct}%`;
  if (weather) {
    $('#wx-icon').textContent = weatherIcon(weather.weatherCode);
    $('#wx-temp').textContent = `${Math.round(weather.temperature)}°`;
    $('#wx-desc').textContent = describeCode(weather.weatherCode);
    $('#wx-badge').textContent = weather.city || '实时';
    $('#clock-city').textContent = weather.city ? `${weather.city} · 实时` : '本机时间';
  } else {
    $('#wx-icon').textContent = '☀';
    $('#wx-temp').textContent = '--°';
    $('#wx-desc').textContent = '未授权天气';
    $('#wx-badge').textContent = '本地';
    $('#clock-city').textContent = '本机时间';
  }
}

/** 异步拉取每日天气；离线 / 未授权时保持「未授权天气」占位。 */
async function loadWeather() {
  const data = await act('weather');
  weather = data && data.weather ? data.weather : null;
  renderWidgets();
}

/* ───────────────────── 手机桌面 ───────────────────── */

/** 桌面视图页数：24 槽位均分 3 页；异常 slotCount 退化为 1 页。 */
function phonePageCount() {
  const total = currentState && Number(currentState.phone && currentState.phone.slotCount);
  if (!Number.isFinite(total) || total <= 0) return 1;
  return Math.max(1, Math.min(PHONE_PAGE_COUNT, Math.ceil(total / PHONE_SLOTS_PER_PAGE)));
}

/** 每页槽位数：24 ÷ 3 = 8（4 列 × 2 行），数据模型的 slot 索引不变。 */
function phoneSlotsPerPage() {
  const total = currentState && Number(currentState.phone && currentState.phone.slotCount);
  if (!Number.isFinite(total) || total <= 0) return PHONE_SLOTS_PER_PAGE;
  return Math.ceil(total / phonePageCount());
}

/** 切换视图页（越界夹取）；翻页只重绘网格与分页点，不影响移动模式。 */
function setPhonePage(page) {
  const count = phonePageCount();
  const next = Math.max(0, Math.min(count - 1, Number(page) || 0));
  if (next === phonePage) return;
  phonePage = next;
  hideCtx();
  renderPhone();
}

/** 新增应用后跳到它所在页，避免「添加了却看不见」。 */
function focusPhoneSlot(slot) {
  if (!Number.isInteger(slot) || slot < 0) return;
  const per = phoneSlotsPerPage();
  const next = Math.floor(slot / per);
  if (next >= 0 && next < phonePageCount()) phonePage = next;
}

/** 同步分页圆点的可访问性状态（role=tab / aria-selected / tabindex）。 */
function renderPageDots() {
  const wrap = $('#page-dots');
  if (!wrap) return;
  const dots = Array.from(wrap.querySelectorAll('[data-page]'));
  const count = phonePageCount();
  for (let index = 0; index < dots.length; index += 1) {
    const dot = dots[index];
    const active = index === phonePage;
    dot.classList.toggle('is-hidden', index >= count);
    dot.classList.toggle('is-active', active);
    dot.setAttribute('aria-selected', active ? 'true' : 'false');
    dot.tabIndex = active ? 0 : -1;
    const inner = dot.querySelector('i');
    if (inner) inner.classList.toggle('is-active', active);
  }
}

/** 渲染层二次校验图标 data URL，杜绝坏档注入（主进程已 sanitize）。 */
function safeIconData(value) {
  if (typeof value !== 'string' || !value || value.length > 46000) return '';
  if (!/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(value)) return '';
  return value;
}

/**
 * v4.2.0 应用商店美术升级：每个内置应用一枚专属线性图标（24×24）。
 * 只消费静态白名单 id，SVG 全为字面量，绝不拼接外部内容；
 * 用户添加的 exe 仍走 iconData 真实图标，字符字形作为最终兜底。
 */
const APP_ART = Object.freeze({
  chat: '<path d="M4 5h16v11H9l-5 4V5z"/><path d="M8 10h8M8 13h5"/>',
  todo: '<path d="M5 7l2 2 4-4"/><path d="M6 15h13M6 19h9"/>',
  store: '<rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1"/>',
  music: '<path d="M9 18V6l11-2v12"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="16" r="3"/>',
  wallpaper: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="M4 18l5-5 4 4 3-3 4 4"/>',
  role: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 4-6 8-6s8 2 8 6"/>',
  cutout: '<circle cx="6" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><path d="M8 7.5L20 18M8 16.5L20 6"/>',
  paint: '<path d="M4 20l4-1 11-11-3-3L5 16l-1 4z"/><path d="M14 6l3 3"/>',
  video: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 9h18M8 5v4M8 15v4M16 5v4M16 15v4"/>',
  game: '<path d="M12 2l3 8 7 3-7 2-3 7-3-7-7-2 7-3 3-8z"/>',
  buddy: '<rect x="5" y="7" width="14" height="12" rx="3"/><circle cx="9" cy="13" r="1.4"/><circle cx="15" cy="13" r="1.4"/><path d="M12 4v3"/>',
  guide: '<path d="M4 5c4-2 8-2 8 0 0-2 4-2 8 0v14c-4-2-8-2-8 0 0-2-4-2-8 0V5z"/><path d="M12 5v14"/>',
  dungeon: '<path d="M4 21V8h3V5h3v3h4V5h3v3h3v13z"/><path d="M10 21v-6h4v6"/>',
  'disk-cleaner': '<path d="M4 4h16v16H4z"/><rect x="8" y="4" width="8" height="6"/><circle cx="12" cy="15" r="2"/>',
  drama: '<rect x="3" y="6" width="18" height="14" rx="2"/><path d="M3 10h18M7 6l3 4M13 6l3 4"/>',
  xiangqi: '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M7 7h10M7 12h10M7 17h10M12 3v18"/>',
  gomoku: '<circle cx="7" cy="7" r="2"/><circle cx="14" cy="7" r="2"/><circle cx="7" cy="14" r="2"/><circle cx="14" cy="14" r="2"/><circle cx="10.5" cy="10.5" r="2"/>',
  achievement: '<path d="M7 4h10v6a5 5 0 01-10 0V4z"/><path d="M7 6H4v2a4 4 0 004 4M17 6h3v2a4 4 0 01-4 4M12 15v4M8 21h8"/>',
  'dll-doctor': '<rect x="3" y="3" width="18" height="18" rx="4"/><path d="M12 7v10M7 12h10"/>',
  'snake-battle': '<path d="M4 18c4 0 4-5 8-5s4-5 8-5"/><circle cx="20" cy="8" r="1"/><path d="M4 18v3"/>',
  'jump-jump': '<rect x="5" y="12" width="14" height="8" rx="1"/><circle cx="12" cy="6" r="3"/><path d="M12 9v3"/>',
  'dash-runner': '<circle cx="15" cy="4" r="2"/><path d="M13 9l-4 3 3 3-2 5M13 9l4 2 3-1M9 12l-4 1"/>',
  'pc-benchmark': '<rect x="5" y="5" width="14" height="14" rx="2"/><rect x="9" y="9" width="6" height="6"/><path d="M9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3"/>',
  'network-tool': '<path d="M4 18l4-4 4 4 8-8"/><circle cx="20" cy="10" r="1.5"/><path d="M4 21h16"/>',
  'api-studio': '<path d="M4 8h14l-3-3M20 16H6l3 3"/>',
  legend: '<path d="M12 3c1 4 5 5 5 10a5 5 0 01-10 0c0-2 1-3 2-4 0 2 1 3 2 3 0-3-1-5 1-9z"/><path d="M12 18v3"/>'
});

/** 返回内置应用的 SVG 图标；无对应美术时返回空串由字形兜底。 */
function appArtHtml(app) {
  const id = app && typeof app.id === 'string' ? app.id : '';
  if (!Object.prototype.hasOwnProperty.call(APP_ART, id)) return '';
  return `<svg class="app-art" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${APP_ART[id]}</svg>`;
}

/** v3.8.4：文件夹图标的 2×2 预览（只读主进程下发的应用目录）。 */
function folderMiniHtml(folder, apps) {
  const ids = Array.isArray(folder.appIds) ? folder.appIds.slice(0, 4) : [];
  const parts = ids.map((id) => {
    const app = apps.get(id);
    if (!app) return '<span class="folder-mini is-placeholder"></span>';
    const icon = safeIconData(app.iconData);
    const inner = icon
      ? `<img src="${escapeHtml(icon)}" alt="" draggable="false" />`
      : escapeHtml(app.glyph);
    return `<span class="folder-mini" style="--app-color:${escapeHtml(app.color)}">${inner}</span>`;
  });
  while (parts.length < 4) parts.push('<span class="folder-mini is-placeholder"></span>');
  return parts.join('');
}

/** v3.8.4：渲染一个占 1 个槽位的分类文件夹。 */
function folderTileHtml(folder, apps, target) {
  const count = Array.isArray(folder.appIds) ? folder.appIds.length : 0;
  const badge = count ? `<span class="folder-count">${count}</span>` : '';
  return `<div class="phone-slot${target}" data-slot="${folder.slot}">
    <button class="phone-folder" type="button" data-folder-id="${escapeHtml(folder.id)}" draggable="false"
            title="${escapeHtml(folder.name)}（点击打开 · 右键编辑 · 拖入应用归类）">
      ${folderMiniHtml(folder, apps)}
      <span class="app-label">${escapeHtml(folder.name)}</span>
      ${badge}
    </button>
  </div>`;
}

/**
 * 重绘当前视图页的桌面槽位（4 列 × 2 行），含编辑高亮、搜索过滤、真实 exe 图标与分类文件夹。
 * 注意：只重绘 #phone-grid，绝不动 .phone-grid-wrap 里的 launcher。
 */
function renderPhone() {
  const s = currentState;
  const grid = $('#phone-grid');
  if (!s || !grid) return;
  const count = phonePageCount();
  if (phonePage >= count) phonePage = count - 1;
  const per = phoneSlotsPerPage();
  const start = phonePage * per;
  const end = Math.min(start + per, s.phone.slotCount);
  grid.classList.add('is-paged');
  const slots = s.phone.slots || {};
  const apps = new Map(s.phone.apps.map((app) => [app.id, app]));
  const bySlot = new Map();
  for (const [id, slot] of Object.entries(slots)) {
    if (apps.has(id) && Number.isInteger(slot)) bySlot.set(slot, { id, app: apps.get(id) });
  }
  const folderBySlot = new Map();
  for (const folder of (Array.isArray(s.phone.folders) ? s.phone.folders : [])) {
    if (Number.isInteger(folder.slot)) folderBySlot.set(folder.slot, folder);
  }
  const parts = [];
  for (let i = start; i < end; i += 1) {
    const entry = bySlot.get(i);
    const folder = folderBySlot.get(i);
    const target = moveAppId ? ' is-target' : '';
    if (folder) {
      parts.push(folderTileHtml(folder, apps, target));
      continue;
    }
    if (!entry) {
      parts.push(`<div class="phone-slot is-empty${target}" data-slot="${i}"></div>`);
      continue;
    }
    const app = entry.app;
    const dim = searchText && !app.name.includes(searchText) ? ' is-dim' : '';
    const moving = moveAppId === entry.id ? ' is-moving' : '';
    const iconData = safeIconData(app.iconData);
    const icon = iconData
      ? `<img class="app-icon-img" src="${escapeHtml(iconData)}" alt="" draggable="false" />`
      : '';
    const art = icon ? '' : (typeof appArtHtml === 'function' ? appArtHtml(app) : '');
    parts.push(`<div class="phone-slot${target}" data-slot="${i}">
      <button class="phone-app${dim}${moving}" type="button" data-app-id="${escapeHtml(entry.id)}" draggable="true"
              title="${escapeHtml(app.name)}（左键打开 · 右键编辑 · 拖到文件夹归类）">
        <span class="app-icon${icon ? ' has-icon-img' : ''}${art ? ' has-art' : ''}" style="--app-color:${escapeHtml(app.color)};--app-color-soft:${escapeHtml(app.color)}99">${icon}${art}<span class="app-glyph">${escapeHtml(app.glyph)}</span></span>
        <span class="app-label">${escapeHtml(app.name)}</span>
      </button>
    </div>`);
  }
  grid.innerHTML = parts.join('');
  renderPageDots();
}

/** @param {string} appId 应用 id */
// deprecated: kind==='panel' 分支已无调用者（v2.2.0 三项下载应用改走 app），保留供静态契约断言。
function openAppById(appId) {
  const app = currentState && currentState.phone.apps.find((item) => item.id === appId);
  if (!app) return;
  // 系统三件套（chat / todo / settings）在手机内全屏运行，绝不打开独立面板窗。
  if (app.kind === 'app') { openPhoneApp(appId); return; }
  if (app.kind === 'store') { openStore(); return; }
  // v3.8.1：用户自建快捷方式——主进程按持久化路径打开外部 exe。
  if (app.kind === 'shortcut') {
    act('shortcutOpen', { id: appId }).then((data) => {
      if (data && data.opened === false) toast(`打开失败：${data.error || '程序已不存在'}`);
    });
    return;
  }
  if (app.kind === 'panel') window.buddyAPI.openPanel(app.view);
  else if (app.kind === 'tool') window.buddyAPI.toolOpen(app.tool);
  else if (app.kind === 'editor') {
    const result = window.buddyAPI.roleEditorOpen('');
    if (result && typeof result.catch === 'function') result.catch(() => {});
  }
}

/** @param {string} appId 应用 id @param {number} x @param {number} y 屏幕坐标 */
function showCtx(appId, x, y) {
  const app = currentState && currentState.phone.apps.find((item) => item.id === appId);
  if (!app) return;
  ctxAppId = appId;
  const menu = $('#ctx-menu');
  const shell = $('.phone-shell');
  ctxFolderId = '';
  $('#ctx-title').textContent = app.name;
  const removeBtn = menu.querySelector('#ctx-remove');
  removeBtn.disabled = Boolean(app.system);
  removeBtn.textContent = app.system ? '✕ 自带软件不可移除' : '✕ 移除应用';
  removeBtn.classList.remove('is-hidden');
  menu.querySelector('[data-ctx="move"]').classList.remove('is-hidden');
  menu.querySelector('#ctx-folder-delete').classList.add('is-hidden');
  // v3.8.2：只有用户自建快捷方式才能改名 / 重新识别中文名（内置应用名称固定）。
  for (const id of ['#ctx-rename', '#ctx-autoname']) {
    const btn = menu.querySelector(id);
    if (btn) btn.classList.toggle('is-hidden', app.kind !== 'shortcut');
  }
  menu.classList.remove('is-hidden');
  const rect = shell.getBoundingClientRect();
  const mw = menu.offsetWidth || 146;
  const mh = menu.offsetHeight || 120;
  menu.style.left = `${Math.max(6, Math.min(x - rect.left, rect.width - mw - 6))}px`;
  menu.style.top = `${Math.max(6, Math.min(y - rect.top, rect.height - mh - 6))}px`;
}

/** v3.8.4：文件夹右键菜单（只给重命名 / 删除，不给「编辑位置」）。 */
function showFolderCtx(folderId, x, y) {
  const folder = currentState && currentState.phone.folders.find((entry) => entry.id === folderId);
  if (!folder) return;
  hideCtx();
  ctxFolderId = folderId;
  const menu = $('#ctx-menu');
  const shell = $('.phone-shell');
  if (!menu || !shell) return;
  $('#ctx-title').textContent = folder.name;
  menu.querySelector('[data-ctx="move"]').classList.add('is-hidden');
  menu.querySelector('#ctx-autoname').classList.add('is-hidden');
  menu.querySelector('#ctx-rename').classList.remove('is-hidden');
  menu.querySelector('#ctx-folder-delete').classList.remove('is-hidden');
  menu.querySelector('#ctx-remove').classList.add('is-hidden');
  menu.classList.remove('is-hidden');
  const rect = shell.getBoundingClientRect();
  const mw = menu.offsetWidth || 146;
  const mh = menu.offsetHeight || 120;
  menu.style.left = `${Math.max(6, Math.min(x - rect.left, rect.width - mw - 6))}px`;
  menu.style.top = `${Math.max(6, Math.min(y - rect.top, rect.height - mh - 6))}px`;
}

/** v3.8.4：关闭文件夹展开面板（幂等）。 */
function closeFolderSheet() {
  openFolderId = '';
  $('#folder-sheet')?.classList.add('is-hidden');
}

/** v3.8.4：重绘文件夹展开面板（只读主进程下发的状态）。 */
function renderFolderSheet() {
  if (!openFolderId || !currentState) return;
  const folder = currentState.phone.folders.find((entry) => entry.id === openFolderId);
  if (!folder) { closeFolderSheet(); return; }
  const title = $('#folder-title');
  if (title) title.textContent = folder.name;
  const grid = $('#folder-grid');
  if (!grid) return;
  const apps = new Map(currentState.phone.apps.map((app) => [app.id, app]));
  const items = (folder.appIds || []).map((id) => {
    const app = apps.get(id);
    if (!app) return '';
    const icon = safeIconData(app.iconData);
    const art = icon ? '' : (typeof appArtHtml === 'function' ? appArtHtml(app) : '');
    const iconHtml = icon
      ? `<img class="app-icon-img" src="${escapeHtml(icon)}" alt="" draggable="false" /><span class="app-glyph">${escapeHtml(app.glyph)}</span>`
      : `${art}<span class="app-glyph">${escapeHtml(app.glyph)}</span>`;
    return `<div class="folder-item">
      <button class="phone-app" type="button" data-open-folder-app="${escapeHtml(id)}" title="打开 ${escapeHtml(app.name)}">
        <span class="app-icon${icon ? ' has-icon-img' : ''}${art ? ' has-art' : ''}" style="--app-color:${escapeHtml(app.color)};--app-color-soft:${escapeHtml(app.color)}99">${iconHtml}</span>
        <span class="app-label">${escapeHtml(app.name)}</span>
      </button>
      <button class="folder-remove" type="button" data-remove-folder-app="${escapeHtml(id)}">移出</button>
    </div>`;
  }).filter(Boolean);
  grid.innerHTML = items.length ? items.join('')
    : '<div class="folder-empty">文件夹还是空的，把桌面应用拖进来吧。</div>';
}

/** v3.8.4：展开文件夹。 */
function openFolderSheet(folderId) {
  const folder = currentState && currentState.phone.folders.find((entry) => entry.id === folderId);
  if (!folder) return;
  openFolderId = folderId;
  renderFolderSheet();
  $('#folder-sheet')?.classList.remove('is-hidden');
}

/**
 * v3.8.1：从本机选择一个 .exe，添加到手机桌面。
 * 选择框在主进程弹出，渲染层只拿到「名称 + 绝对路径」，不接触本地文件系统。
 */
async function addLocalShortcut() {
  const picked = await act('shortcutPick');
  if (!picked || picked.canceled) return;
  const data = await act('shortcutAdd', {
    name: picked.name, target: picked.target, iconData: picked.iconData || ''
  });
  if (!data) return;
  focusPhoneSlot(Number(data.slot));
  renderAll();
  toast(`「${picked.name}」已添加到手机桌面`);
}

/**
 * v3.8.2：打开应用内重命名输入层。
 * Electron 对 window.prompt 支持不稳定（无框窗可能不弹或弹在后台），
 * 因此沿用手机桌面的弹层惯例：页面内输入 + 保存 / 取消，零新增依赖。
 * @param {string} targetId 快捷方式 id，或 `role:<角色 id>`
 * @param {string} name 当前显示名
 * @param {string} [title] 弹层标题
 * @param {number} [maxLength] 名称最大长度
 */
function openRenameInput(targetId, name, title = '输入桌面显示名称（支持中文）', maxLength = 40) {
  const sheet = $('#rename-sheet');
  const input = $('#rename-input');
  const titleNode = $('#rename-title');
  if (!sheet || !input) return;
  renameTargetId = targetId;
  if (titleNode) titleNode.textContent = title;
  input.maxLength = maxLength;
  input.value = String(name || '');
  sheet.classList.remove('is-hidden');
  input.focus();
  input.select();
}

/** 关闭重命名输入层（幂等）。 */
function closeRenameInput() {
  renameTargetId = '';
  const sheet = $('#rename-sheet');
  if (sheet) sheet.classList.add('is-hidden');
}

/** 提交重命名：快捷方式走白名单动作，自定义角色复用已有 roleRename（全程页面内输入）。 */
async function submitRename() {
  const input = $('#rename-input');
  const target = renameTargetId;
  const limit = Number(input && input.maxLength) || 40;
  const name = String((input && input.value) || '').trim().slice(0, limit);
  if (!target || !name) { closeRenameInput(); return; }
  const isRole = target.startsWith('role:');
  const isFolder = target.startsWith('folder:');
  const id = isRole ? target.slice('role:'.length)
    : isFolder ? target.slice('folder:'.length) : target;
  closeRenameInput();
  if (isFolder) {
    if (id === '__new__') {
      const data = await act('folderCreate', { name });
      if (data) {
        renderAll();
        focusPhoneSlot(Number(data.slot));
        renderAll();
        toast(`已创建文件夹「${name}」`);
      }
      return;
    }
    const data = await act('folderRename', { folderId: id, name });
    if (data) {
      renderAll();
      if (openFolderId === id) renderFolderSheet();
      toast(`已改名为「${name}」`);
    }
    return;
  }
  if (isRole) {
    const result = await unwrap(window.buddyAPI.roleRename(id, name));
    const data = result.data || {};
    if (!result.ok || data.ok === false) {
      setAppHint('role-hint', data.message || (result.error && result.error.message) || '改名失败');
      return;
    }
    await refreshPetIdentity();
    await refreshRoleList();
    const label = $('#role-dossier-name');
    if (label) label.textContent = petName;
    setAppHint('role-hint', '已改名');
    return;
  }
  if (!currentState) return;
  const app = currentState.phone.apps.find((item) => item.id === id);
  if (!app || app.kind !== 'shortcut' || name === app.name) return;
  const data = await act('shortcutRename', { id, name });
  if (data) { renderAll(); toast(`已改名为「${name}」`); }
}

/** v3.8.1：商城漫剧一键下载，完成后主进程自动建桌面快捷方式。 */
async function downloadDrama(btn) {
  if (!btn || btn.disabled) return;
  const previous = btn.textContent;
  btn.disabled = true;
  btn.textContent = '下载中…';
  toast('已打开下载进度窗口，可在那里查看实时进度');
  try {
    const data = await act('appDownload', { appId: 'drama' });
    if (!data) return;
    focusPhoneSlot(Number(data.slot));
    renderAll();
    toast(`漫剧 v${data.version || ''} 已下载并放到桌面`);
  } finally {
    // renderAll 会重建商城 DOM；只有按钮还在页面上时才恢复文本。
    if (btn.isConnected) {
      btn.disabled = false;
      btn.textContent = previous;
    }
  }
}

/** 隐藏右键菜单。 */
function hideCtx() {
  ctxAppId = '';
  ctxFolderId = '';
  $('#ctx-menu').classList.add('is-hidden');
  $('#ctx-empty')?.classList.add('is-hidden');
}

/** 桌面空白处右键：显示「添加快捷方式」菜单（v3.8.1）。 */
function showEmptyCtx(x, y) {
  hideCtx();
  const menu = $('#ctx-empty');
  const shell = $('.phone-shell');
  if (!menu || !shell) return;
  menu.classList.remove('is-hidden');
  const rect = shell.getBoundingClientRect();
  const mw = menu.offsetWidth || 146;
  const mh = menu.offsetHeight || 80;
  menu.style.left = `${Math.max(6, Math.min(x - rect.left, rect.width - mw - 6))}px`;
  menu.style.top = `${Math.max(6, Math.min(y - rect.top, rect.height - mh - 6))}px`;
}

/**
 * @param {boolean} on 是否进入移动模式
 * @param {string} [appId] 要移动的应用 id（右键菜单关闭后 ctxAppId 会被清空，故显式传入）
 */
function setMoveMode(on, appId = ctxAppId) {
  moveAppId = on ? appId : '';
  $('#edit-banner').classList.toggle('is-hidden', !on);
  renderPhone();
}

/** @param {number} slot 目标槽位 */
async function moveToSlot(slot) {
  if (!moveAppId) return;
  const data = await act('appMove', { appId: moveAppId, slot });
  if (!data) return;
  moveAppId = '';
  $('#edit-banner').classList.add('is-hidden');
  renderAll();
  toast('位置已保存');
}

/* ───────────────────── 应用商城 / 角色好感度 ───────────────────── */

/* ───────────────────── 手机内应用：统一路由 / 返回栈 ───────────────────── */

/**
 * 打开一个手机内全屏应用。四个 app-view 共用这套显隐与返回栈：
 * 聊天 / 待办 / 设置 / 应用商城都在陪伴窗里跑，不另开面板窗。
 * @param {string} appId store | chat | todo | settings
 * @param {{push?: boolean}} [options] push=false 表示由返回栈回退，不再压栈
 */
function openPhoneApp(appId, options = {}) {
  if (!PHONE_APPS.includes(appId)) return;
  clearToast();
  // v2.6.0 引入、v2.7.0 收敛：成就页是 win-tab 级页面（#page-achievement），
  // 不是 #app-* 应用视图。顶部已无「成就」页签，商城 / 桌面图标走同一条 setTab 路由，
  // 返回栈不会指向隐藏的成就应用视图。
  if (appId === 'achievement') { setTab('achievement'); return; }
  const push = options.push !== false;
  // v3.6.0：动态应用（pvp）未挂载时零 DOM —— 视图不存在就绝不进路由，
  // 避免 activeApp 指向一个看不见的 #app-*，让返回栈与底部手势栏失效。
  const view = $(`#app-${appId}`);
  if (!view) return;
  if (activeApp === 'achievement') appStack = [];
  if (activeApp && push && activeApp !== appId && activeApp !== 'achievement') appStack.push(activeApp);
  for (const id of PHONE_APPS) {
    const other = $(`#app-${id}`);
    if (other) other.classList.add('is-hidden');
  }
  view.classList.remove('is-hidden');
  activeApp = appId;
  storeOpen = appId === 'store';
  document.documentElement.dataset.store = storeOpen ? 'open' : 'closed';
  document.documentElement.dataset.app = appId;
  hideCtx();
  if (appId === 'store') renderStore();
  else if (appId === 'chat') activateChat();
  else if (appId === 'todo') activateTodo();
  else if (appId === 'settings') activateSettings();
  else if (appId === 'music') activateMusic();
  else if (appId === 'wallpaper') activateWallpaper();
  else if (appId === 'role') activateRole();
  else if (appId === 'buddy') activateConsole();
  else if (appId === 'guide') renderGuide();
  const now = new Date();
  syncAppClock(`${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`);
}

/** 关闭全部手机内应用，回到桌面。 */
function closePhoneApp() {
  clearToast();
  const wasAchievement = activeApp === 'achievement';
  for (const id of PHONE_APPS) {
    const view = $(`#app-${id}`);
    if (view) view.classList.add('is-hidden');
  }
  activeApp = '';
  appStack = [];
  storeOpen = false;
  document.documentElement.dataset.store = 'closed';
  document.documentElement.dataset.app = '';
  setMoveMode(false);
  closeSetDetail();
  // 成就页占的是 win-tab 级 section；从它「回桌面」必须切回手机 tab。
  if (wasAchievement) setTab('phone');
}

/** 返回键：设置二级页优先，其次成就回手机，然后回退应用栈，最后回桌面。 */
function navigateBack() {
  clearToast();
  if (activeApp === 'settings' && setDetailKey) { closeSetDetail(); return; }
  if (activeApp === 'achievement') { setTab('phone'); return; }
  if (appStack.length > 0) {
    const prev = appStack.pop();
    openPhoneApp(prev, { push: false });
    return;
  }
  if (activeApp) { closePhoneApp(); return; }
  toast('已经在桌面啦');
}

/** 打开手机内应用商城（保留给 dock / QA 钩子的语义化入口）。 */
function openStore() { openPhoneApp('store'); }

/** 关闭应用商城回桌面。 */
function closeStore() { closePhoneApp(); }

/**
 * 绑定一条手机内应用的底部手势栏：菜单 / 回桌面 / 返回栈。
 * 静态 app-view 在 bindEvents() 里统一绑定；动态创建的 #app-pvp 必须在创建时直接绑定，
 * 否则初始化时查询不到节点，手势栏会彻底失效。
 * @param {HTMLElement} bar `.app-gesture` 容器
 */
function bindAppGestureBar(bar) {
  if (!bar) return;
  bar.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-app-nav]');
    if (!btn) return;
    const action = btn.dataset.appNav;
    if (action === 'home') { closePhoneApp(); setTab('phone'); }
    else if (action === 'back') navigateBack();
    else {
      const s = currentState;
      toast(s ? `最近：${s.level.name} · 好感 ${s.affection}` : '还没有陪伴数据');
    }
  });
}

/** 重绘商城：角色好感度、可获取应用、外观调色。 */
function renderStore() {
  const s = currentState;
  if (!s) return;
  $('#role-name').textContent = petName;
  $('#role-level').textContent = `${s.level.name} · ${s.level.title}`;
  $('#role-bar-fill').style.width = `${Math.round((s.level.progress || 0) * 100)}%`;
  $('#role-bar-fill').style.background = `linear-gradient(90deg, ${s.level.color}, var(--pet-accent))`;
  $('#role-exp').textContent = s.level.next === null
    ? `好感度 ${s.affection} · 已达最高等级`
    : `好感度 ${s.affection} / ${s.level.next}`;
  $('#role-quote').textContent = `「${s.level.quote}」`;
  const interactBtn = $('#btn-interact');
  interactBtn.disabled = s.interactionsLeft <= 0;
  interactBtn.innerHTML = s.interactionsLeft > 0
    ? `戳一戳 <small>今日还可 ${s.interactionsLeft} 次</small>`
    : '<small>明天再来</small>';

  $('#level-track').innerHTML = s.levels.map((level, index) => `
    <div class="level-chip${index <= s.level.index ? ' is-reached' : ''}${index === s.level.index ? ' is-current' : ''}"
         title="${escapeHtml(level.title)}"><b>${escapeHtml(level.name)}</b>${level.min}</div>`).join('');
  $('#role-meta').innerHTML = [
    `连续签到 ${s.streak} 天`, `累计签到 ${s.checkinDays} 天`, `已赠 ${s.giftsGiven} 件`,
    `背包 ${s.items.length} 件`, `今日互动剩余 ${s.interactionsLeft}`
  ].map((text) => `<span>${escapeHtml(text)}</span>`).join('');
  $('#role-history').innerHTML = s.history.length
    ? s.history.slice(0, 5).map((entry) => `<div>${escapeHtml(entry.text)}</div>`).join('')
    : '<div>还没有互动记录，送件礼物试试～</div>';

  const installed = new Set(s.phone.installed);
  const list = s.phone.downloadable;
  $('#store-count').textContent = `${installed.size} / ${list.length} 已安装`;
  const shortcuts = Array.isArray(s.phone.shortcuts) ? s.phone.shortcuts : [];
  $('#store-list').innerHTML = list.map((app) => {
    const has = installed.has(app.id);
    const downloadable = app.kind === 'download';
    const got = downloadable && shortcuts.some((item) => item.id === `shortcut-${app.id}`);
    const button = downloadable
      ? `<button class="store-get is-download" type="button" data-download="${escapeHtml(app.id)}">${got ? '重新下载' : '一键下载'}</button>`
      : `<button class="store-get" type="button" data-install="${escapeHtml(app.id)}" ${has ? 'disabled' : ''}>${has ? '已安装' : '获取'}</button>`;
    const art = typeof appArtHtml === 'function' ? appArtHtml(app) : '';
    return `<article class="store-card${art ? ' has-art' : ''}">
      <span class="app-icon${art ? ' has-art' : ''}" style="--app-color:${escapeHtml(app.color)};--app-color-soft:${escapeHtml(app.color)}99">${art}<span class="app-glyph">${escapeHtml(app.glyph)}</span></span>
      <div class="store-card-info"><b>${escapeHtml(app.name)}</b><small>${escapeHtml(app.desc)}</small></div>
      ${button}
    </article>`;
  }).join('');
  renderThemeControls();

  // 角色头像：内置皮肤走 app 协议，自定义角色走 userdata 只读协议。
  const img = $('#role-avatar');
  const skin = petAppearance && typeof petAppearance.skin === 'string' ? petAppearance.skin : 'rich-cat';
  const src = skin.startsWith('user:')
    ? `buddy://userdata/user-roles/${skin.slice(5)}.png`
    : `buddy://app/pet/skins/${skin}.png`;
  img.onerror = () => { img.classList.add('is-hidden'); $('#role-avatar-fallback').classList.remove('is-hidden'); };
  img.onload = () => { img.classList.remove('is-hidden'); $('#role-avatar-fallback').classList.add('is-hidden'); };
  if (img.getAttribute('src') !== src) img.setAttribute('src', src);
}

/* ───────────────────── 手机内聊天：科技 HUD 会话 ───────────────────── */

/**
 * 由主进程一轮对话推导气泡角标（只消费已下发的字段，渲染层不猜策略）。
 * @param {object} turn handleChat 返回值
 * @returns {string} 角标文案
 */
function chatTagFor(turn) {
  if (turn.offline) return 'OFFLINE · 本地规则';
  if (turn.kind === 'weather') return 'WEATHER · 本地直答';
  if (turn.kind === 'news') return 'NEWS · 联网摘要';
  if (turn.kind === 'calendar') return 'LOCAL · 确定性数据';
  if (turn.kind === 'files') return 'FILES · 本地索引';
  if (turn.usedAI) return 'AI · 已配置密钥';
  if (turn.digest) return 'WEB · 联网增强';
  return 'LOCAL · 规则引擎';
}

/** 只接受 http/https 来源链接，避免搜索结果注入伪协议。 */
function safeHttpUrl(value) {
  const url = String(value === null || value === undefined ? '' : value).trim();
  return /^https?:\/\//i.test(url) ? url : '';
}

/**
 * 头像 HTML：Buddy 用内置立绘（加载失败回落 emoji），用户用科技字样。
 * @param {'buddy'|'user'} role 角色
 * @returns {string} HTML
 */
function chatAvatarHtml(role) {
  if (role === 'user') return '<div class="chat-avatar">YOU</div>';
  return `<div class="chat-avatar"><img data-chat-avatar alt="" draggable="false" src="${escapeHtml(petAvatarSrc())}" /></div>`;
}

/** 依据输入框内容显示 / 隐藏发送按钮。 */
function syncChatSend() {
  const input = $('#chat-input');
  const send = $('#chat-send');
  if (input && send) send.classList.toggle('is-hidden', input.value.trim().length === 0);
}

/** 收起聊天的快捷短语 / 表情 / 更多三个浮层。 */
function hideChatPanels() {
  const quick = $('#chat-quick');
  const emoji = $('#chat-emoji-panel');
  const menu = $('#chat-menu');
  if (quick) quick.classList.add('is-hidden');
  if (emoji) emoji.classList.add('is-hidden');
  if (menu) menu.classList.add('is-hidden');
}

/** 重绘整个会话（纯内存会话，重载后重新欢迎，与面板聊天保持一致）。 */
function renderChat() {
  const box = $('#chat-messages');
  if (!box) return;
  const parts = [];
  parts.push(`<div class="chat-time"><span>${escapeHtml(formatTime(Date.now()))} · CH-01 ESTABLISHED</span></div>`);
  // 科技扫描卡：对应参考图里的图片 / 贴图消息，用纯 CSS HUD 表达，零外部素材。
  parts.push(`<div class="chat-row is-buddy">
    ${chatAvatarHtml('buddy')}
    <div class="chat-scan-card">
      <div class="scan-bars">${'<i></i>'.repeat(9)}</div>
      <div class="scan-meta"><span>LINK 98%</span><span>AES · LOCAL</span></div>
    </div>
  </div>`);
  parts.push(`<div class="chat-row is-buddy">
    ${chatAvatarHtml('buddy')}
    <div class="chat-bubble">${escapeHtml(chatWelcome(petName))}<span class="bubble-tag">CH-01 · LOCAL RULE ENGINE</span></div>
  </div>`);
  for (const msg of chatMessages) {
    const role = msg.role === 'user' ? 'user' : 'buddy';
    parts.push(`<div class="chat-row is-${role}">
      ${chatAvatarHtml(role)}
      <div class="chat-bubble">${escapeHtml(msg.text)}<span class="bubble-tag">${escapeHtml(msg.tag || 'LOCAL')}</span></div>
    </div>`);
    if (Array.isArray(msg.files) && msg.files.length > 0) {
      const files = msg.files.slice(0, 4).map((file) => `
        <div class="chat-file"><b>${escapeHtml(file.name)}</b><small>${escapeHtml(file.path)}</small>
          <button type="button" data-chat-file="${escapeHtml(file.path)}">打开</button></div>`).join('');
      parts.push(`<div class="chat-row is-${msg.attachment ? role : 'buddy'}"><div class="chat-avatar">${msg.attachment ? 'YOU' : '◈'}</div><div class="chat-files">${files}</div></div>`);
    }
    if (Array.isArray(msg.sources) && msg.sources.length > 0) {
      const links = msg.sources.slice(0, 3).map((source) => {
        const url = safeHttpUrl(source && source.url);
        return url
          ? `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(source.title || url)}</a>`
          : '';
      }).filter(Boolean).join('');
      if (links) {
        parts.push(`<div class="chat-row is-buddy"><div class="chat-avatar">◎</div><div class="chat-sources">${links}</div></div>`);
      }
    }
    if (msg.hint) parts.push(`<div class="chat-hint">${escapeHtml(msg.hint)}</div>`);
  }
  if (chatBusy) {
    parts.push(`<div class="chat-row is-buddy">${chatAvatarHtml('buddy')}
      <div class="chat-bubble"><span class="chat-typing"><i></i><i></i><i></i></span>
        <span class="bubble-tag">DECRYPTING RESPONSE…</span></div></div>`);
  }
  parts.push('<div class="chat-hint">端到端本地加密 · 会话仅驻留内存，不写盘、不外发</div>');
  box.innerHTML = parts.join('');
  // 头像加载失败时回落到 emoji，避免出现破图。
  $$('#chat-messages img[data-chat-avatar]').forEach((img) => {
    const fallback = () => {
      const holder = img.parentElement;
      if (holder && holder.contains(img)) holder.textContent = '🐣';
    };
    img.addEventListener('error', fallback, { once: true });
    if (img.complete && img.naturalWidth === 0) fallback();
  });
  requestAnimationFrame(() => { box.scrollTop = box.scrollHeight; });
}

/**
 * 发送一条消息并接真实的 chatSend 对话链路（本地规则 / 天气 / 文件 / AI / 联网）。
 * @param {string} raw 原始输入
 * @returns {Promise<void>}
 */
async function sendChat(raw) {
  const text = String(raw === null || raw === undefined ? '' : raw).trim();
  if (!text || chatBusy) return;
  chatMessages.push({ role: 'user', text, tag: 'YOU · ENCRYPTED', time: Date.now() });
  chatBusy = true;
  const input = $('#chat-input');
  if (input) input.value = '';
  hideChatPanels();
  syncChatSend();
  renderChat();
  const result = await unwrap(window.buddyAPI.chatSend(text));
  chatBusy = false;
  if (!result.ok) {
    chatMessages.push({ role: 'buddy', text: `链路异常：${result.error.message}`, tag: 'ERROR · LOCAL', time: Date.now() });
  } else {
    const turn = result.data || {};
    const msg = {
      role: 'buddy', text: String(turn.reply || '…'), tag: chatTagFor(turn), time: Date.now()
    };
    if (turn.kind === 'files' && Array.isArray(turn.files)) msg.files = turn.files;
    if (turn.digest && Array.isArray(turn.digest.sources)) msg.sources = turn.digest.sources;
    if (turn.offline) msg.hint = '无法访问互联网：请检查 Wi-Fi 或网线后再试～';
    else if (turn.notice) msg.hint = String(turn.notice);
    else if (turn.fallbackReason && turn.fallbackReason !== 'offline' && !turn.digest) {
      msg.hint = 'AI 暂不可用，已自动切换到本地回复';
    }
    chatMessages.push(msg);
  }
  renderChat();
}

/** 首次 / 每次进入聊天页：同步自称、初始化快捷数据、重绘会话。 */
function activateChat() {
  const name = $('#chat-peer-name');
  if (name) name.textContent = petName;
  if (!chatReady) {
    chatReady = true;
    const quick = $('#chat-quick');
    if (quick) {
      quick.innerHTML = CHAT_QUICK.map((text) =>
        `<button type="button" data-chat-quick="${escapeHtml(text)}">${escapeHtml(text)}</button>`).join('');
    }
    const emoji = $('#chat-emoji-panel');
    if (emoji) {
      emoji.innerHTML = CHAT_EMOJIS.map((glyph) =>
        `<button type="button" data-chat-emoji="${escapeHtml(glyph)}">${escapeHtml(glyph)}</button>`).join('');
    }
  }
  hideChatPanels();
  syncChatSend();
  renderChat();
}

/* ───────────────────── 手机内待办：深绿玻璃拟态 ───────────────────── */

/**
 * datetime-local 输入框所需的本地时间值。
 * @param {number} ts 毫秒时间戳
 * @returns {string} YYYY-MM-DDTHH:mm
 */
function toLocalInputValue(ts) {
  const d = new Date(ts);
  const pad = (value) => String(value).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
    + `T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * 归一化待办分类（旧数据无 category 时回落 other）。
 * @param {object} todo 待办
 * @returns {{id: string, label: string, emoji: string, sub: string}} 展示信息
 */
function todoCategoryOf(todo) {
  const raw = todo && typeof todo.category === 'string' ? todo.category : 'other';
  const def = todoCategories.find((cat) => cat.id === raw)
    || todoCategories.find((cat) => cat.id === 'other')
    || { id: 'other', label: '其他', emoji: '📌', subs: [] };
  return {
    id: def.id,
    label: def.label,
    emoji: def.emoji || '',
    sub: todo && typeof todo.sub === 'string' ? todo.sub : ''
  };
}

/* ───────────────────── v3.6.9：待办「🚀 快捷启动」 ─────────────────────
 * 与 renderer/panel/todo.js 的实现同源（面板版仍在用），手机版此前遗漏。
 * 分类+子分类 → 便携方式：内置工具 + 本机检测到的软件 + 游戏官方下载渠道。 */

/** 分类+子分类 → 便携方式映射（key 形如 'work:画图' / 'game:我的世界'）。 */
const TODO_LAUNCH_MAP = Object.freeze({
  'work:画图': { apps: 'draw', tool: 'paint', toolLabel: '🖌️ 内置画板' },
  'work:视频': { apps: 'video', tool: 'video', toolLabel: '🎬 内置剪辑' },
  'work:表格': { apps: 'sheet', tool: null, toolLabel: '' },
  'game:我的世界': { apps: 'game' },
  'game:三角洲行动': { apps: 'game' },
  'game:英雄联盟': { apps: 'game' },
  'game:无畏契约': { apps: 'game' },
  'game:CS2': { apps: 'game' },
  'game:永劫无间': { apps: 'game' },
  'game:蛋仔派对': { apps: 'game' },
  'game:原神': { apps: 'game' },
  'game:金铲铲之战': { apps: 'game' }
});

/** @type {object|null} 本机软件检测结果缓存（重进待办页不重复探测） */
let todoAppsCache = null;
/** @type {{subs: Object, platforms: object[]}|null} 官方下载渠道计划缓存 */
let todoDownloadsCache = null;
/** @type {{name: string, paint: function}|null} 当前下载进度落点（弹层里的进度文本） */
let todoProgressSink = null;

/**
 * 按子分类过滤游戏启动器：命中当前子分类的优先；
 * 一个都没有时退回通用平台（sub === null，Steam / WeGame / Epic / 战网）。
 * @param {Array<object>} list 本机检测到的游戏项
 * @param {string} sub 当前游戏子分类
 * @returns {Array<object>} 可展示的启动器
 */
function pickTodoGameApps(list, sub) {
  const matched = list.filter((app) => app && app.sub === sub);
  if (matched.length > 0) return matched;
  return list.filter((app) => app && (app.sub === null || app.sub === undefined));
}

/**
 * 把下载进度渲染成短文案。
 * @param {object} payload 进度负载
 * @returns {string} 进度文案
 */
function formatTodoProgress(payload) {
  const percent = Number(payload && payload.percent);
  if (Number.isFinite(percent) && percent >= 0) {
    return `下载中 ${Math.min(100, Math.round(percent))}% · 完成后自动启动安装器`;
  }
  const received = Number(payload && payload.received) || 0;
  return `下载中，已获取 ${(received / (1024 * 1024)).toFixed(1)}MB…`;
}

/** 渲染弹层里的单个操作按钮。 @returns {string} 按钮 HTML */
function renderTodoLaunchOption(option) {
  const attrs = [`data-todo-launch="${escapeHtml(option.kind)}"`];
  if (option.tool) attrs.push(`data-tool="${escapeHtml(option.tool)}"`);
  if (option.exe) attrs.push(`data-exe="${escapeHtml(option.exe)}"`);
  if (option.url) attrs.push(`data-url="${escapeHtml(option.url)}"`);
  if (option.name) attrs.push(`data-name="${escapeHtml(option.name)}"`);
  return `<button type="button" ${attrs.join(' ')}>${escapeHtml(option.label)}</button>`;
}

/** 检测本机画图/剪辑/表格/游戏软件（结果缓存）。 */
async function detectTodoApps() {
  if (todoAppsCache) return todoAppsCache;
  const result = await unwrap(window.buddyAPI.appsDetect());
  todoAppsCache = result.ok && result.data
    ? result.data
    : { draw: [], video: [], sheet: [], game: [] };
  return todoAppsCache;
}

/** 拉取主进程下发的官方下载计划（渲染层零硬编码 URL），只请求一次。 */
async function loadTodoDownloads() {
  if (todoDownloadsCache) return todoDownloadsCache;
  const result = await unwrap(window.buddyAPI.getState());
  const data = result.ok && result.data ? result.data : null;
  const plan = data && data.gameDownloads ? data.gameDownloads : null;
  todoDownloadsCache = {
    subs: plan && plan.subs && typeof plan.subs === 'object' ? plan.subs : {},
    platforms: plan && Array.isArray(plan.platforms) ? plan.platforms : []
  };
  return todoDownloadsCache;
}

/**
 * 组装当前游戏子分类的「官方下载」按钮。
 * @param {string} sub 游戏子分类
 * @param {boolean} withPlatformFallback 本机无启动器时是否退回通用平台
 * @returns {Promise<Array<object>>} 下载按钮描述
 */
async function todoGameDownloadOptions(sub, withPlatformFallback) {
  const plan = await loadTodoDownloads();
  const config = plan.subs && plan.subs[sub] ? plan.subs[sub] : null;
  const options = [];
  if (config) {
    for (const site of Array.isArray(config.sites) ? config.sites : []) {
      options.push({ kind: 'site', url: site.url, label: `⬇️ ${site.label}` });
    }
    for (const installer of Array.isArray(config.installers) ? config.installers : []) {
      options.push({
        kind: 'installer',
        name: installer.name,
        url: installer.url,
        label: `⬇️ ${installer.label}`
      });
    }
    if (options.length > 0) return options;
  }
  if (!withPlatformFallback) return options;
  for (const platform of plan.platforms) {
    if (!platform) continue;
    if (platform.installer) {
      options.push({
        kind: 'installer',
        name: platform.installer.name,
        url: platform.installer.url,
        label: `⬇️ 一键安装 ${platform.label}`
      });
    } else if (platform.site) {
      options.push({ kind: 'site', url: platform.site, label: `⬇️ ${platform.label} 官网` });
    }
  }
  return options;
}

/**
 * 执行「官方下载」按钮：打开官网或一键下载安装器。
 * @param {Element} button 触发的按钮
 * @param {Element|null} pop 弹层节点
 */
async function runTodoDownloadAction(button, pop) {
  const kind = button.dataset.todoLaunch;
  const progress = pop ? pop.querySelector('.todo-launch-progress') : null;
  const payload = { type: kind, url: button.dataset.url || '' };
  if (kind === 'installer') payload.name = button.dataset.name || '';
  if (progress) progress.textContent = kind === 'installer' ? '准备下载…' : '正在打开官网…';
  if (kind === 'installer') {
    todoProgressSink = {
      name: payload.name,
      paint: (text) => {
        if (progress && progress.isConnected) progress.textContent = text;
      }
    };
  }
  const result = await unwrap(window.buddyAPI.gameDownload(payload));
  todoProgressSink = null;
  if (!progress || !progress.isConnected) return;
  if (result.ok) {
    const saved = result.data && result.data.path ? String(result.data.path) : '';
    progress.textContent = kind === 'installer'
      ? `已保存到下载目录${saved ? `（${saved}）` : ''}，安装器已启动`
      : '已在浏览器打开官网';
    return;
  }
  progress.textContent = (result.error && result.error.message) || '操作失败，请稍后再试';
}

/**
 * 展开 / 收起「快捷启动」弹层：内置工具 + 本机检测到的软件 + 官方下载渠道。
 * @param {Element} item 待办条目节点
 */
async function toggleTodoLaunch(item) {
  const existing = item.querySelector('.todo-launch-pop');
  if (existing) {
    existing.remove();
    todoProgressSink = null;
    return;
  }
  document.querySelectorAll('.todo-launch-pop').forEach((el) => el.remove());
  todoProgressSink = null;
  const catId = item.dataset.cat || '';
  const sub = item.dataset.sub || '';
  const plan = TODO_LAUNCH_MAP[`${catId}:${sub}`];
  if (!plan) return;
  const body = item.querySelector('.todo-body');
  const pop = document.createElement('div');
  pop.className = 'todo-launch-pop';
  pop.innerHTML = `
    <div class="todo-launch-title">快捷启动 · ${escapeHtml(sub)}</div>
    <div class="todo-launch-opts"><span class="todo-launch-hint">正在检测本机软件…</span></div>
  `;
  body.appendChild(pop);
  const opts = pop.querySelector('.todo-launch-opts');
  const apps = await detectTodoApps();
  const detected = Array.isArray(apps[plan.apps]) ? apps[plan.apps] : [];
  const isGame = plan.apps === 'game';
  const appList = isGame ? pickTodoGameApps(detected, sub) : detected;
  const options = [];
  if (plan.tool) options.push({ kind: 'tool', tool: plan.tool, label: plan.toolLabel });
  for (const app of appList) options.push({ kind: 'app', exe: app.exe, label: app.label });
  if (isGame) {
    const downloads = await todoGameDownloadOptions(sub, appList.length === 0);
    for (const option of downloads) options.push(option);
  }
  const hint = isGame && appList.length === 0 && options.length > 0
    ? '<span class="todo-launch-hint">未检测到本机启动器，可从官方渠道获取：</span>'
    : '';
  opts.innerHTML = options.length > 0
    ? hint
      + '<div class="todo-launch-actions">'
      + options.map(renderTodoLaunchOption).join('')
      + '</div>'
      + '<div class="todo-launch-progress"></div>'
    : '<span class="todo-launch-hint">未检测到本机相关软件，可把文件直接拖给 Buddy 处理</span>';
}

/** 渲染分类筛选 chip（含各分类计数）。 */
function renderTodoFilters() {
  const cats = todoCategories.length > 0
    ? todoCategories
    : [{ id: 'other', label: '其他', emoji: '📌', subs: [] }];
  const chips = [{ id: 'all', label: '全部', emoji: '' }]
    .concat(cats.map((cat) => ({ id: cat.id, label: cat.label, emoji: cat.emoji || '' })));
  $('#todo-filters').innerHTML = chips.map((chip) => {
    const count = chip.id === 'all'
      ? todosCache.length
      : todosCache.filter((todo) => todoCategoryOf(todo).id === chip.id).length;
    return `<button type="button" class="todo-chip${chip.id === todoFilter ? ' is-active' : ''}"
      data-todo-filter="${escapeHtml(chip.id)}">${escapeHtml(chip.emoji)} ${escapeHtml(chip.label)}（${count}）</button>`;
  }).join('');
}

/** 分类变化时联动子分类下拉（有 subs 的分类才显示）。 */
function syncTodoSub() {
  const catSelect = $('#todo-category');
  const subSelect = $('#todo-sub');
  if (!catSelect || !subSelect) return;
  const def = todoCategories.find((cat) => cat.id === catSelect.value)
    || todoCategories.find((cat) => cat.id === 'other');
  const subs = def && Array.isArray(def.subs) ? def.subs : [];
  // 整个字段一起隐藏：只藏 select 会留下一个空标签，网格里就多出一块空白。
  const field = subSelect.closest('.todo-field');
  const opts = subSelect.closest('.todo-opts');
  if (subs.length === 0) {
    subSelect.classList.add('is-hidden');
    subSelect.innerHTML = '';
    if (field) field.classList.add('is-hidden');
    if (opts) opts.classList.add('is-single');
    return;
  }
  subSelect.classList.remove('is-hidden');
  if (field) field.classList.remove('is-hidden');
  if (opts) opts.classList.remove('is-single');
  subSelect.innerHTML = '<option value="">不细分</option>'
    + subs.map((sub) => `<option value="${escapeHtml(sub)}">${escapeHtml(sub)}</option>`).join('');
  subSelect.value = '';
}

/** 填充分类 / 子分类下拉（只在进入页面时重建，避免刷新列表时丢失选择）。 */
function renderTodoControls() {
  const cats = todoCategories.length > 0
    ? todoCategories
    : [{ id: 'other', label: '其他', emoji: '📌', subs: [] }];
  $('#todo-category').innerHTML = cats.map((cat) =>
    `<option value="${escapeHtml(cat.id)}">${escapeHtml(cat.emoji)} ${escapeHtml(cat.label)}</option>`).join('');
  syncTodoSub();
  renderTodoFilters();
}

/** 重绘待办列表与计数。 */
function renderTodoList() {
  const visible = todoFilter === 'all'
    ? todosCache
    : todosCache.filter((todo) => todoCategoryOf(todo).id === todoFilter);
  const label = todoFilter === 'all'
    ? '全部'
    : (todoCategories.find((cat) => cat.id === todoFilter) || { label: todoFilter }).label;
  // 计数跟随当前筛选：原来无论筛什么都显示总数，看起来像筛选没生效。
  $('#todo-count').textContent = `${label} (${visible.length})`;
  const list = $('#todo-list');
  if (visible.length === 0) {
    list.innerHTML = '<div class="todo-empty">这里还没有待办，写一条吧～</div>';
    return;
  }
  const now = Date.now();
  list.innerHTML = visible.map((todo) => {
    const cat = todoCategoryOf(todo);
    const overdue = !todo.done && todo.dueAt && Number(todo.dueAt) < now;
    const due = todo.dueAt
      ? `<div class="todo-due${overdue ? ' is-overdue' : ''}">截止 ${escapeHtml(formatTime(todo.dueAt))}${overdue ? ' · 已过期' : ''}</div>`
      : '';
    // v3.6.9：带「🚀 快捷启动」的分类+子分类（工作：画图/视频/表格；游戏：热门游戏细分）。
    const canLaunch = Boolean(TODO_LAUNCH_MAP[`${cat.id}:${cat.sub}`]);
    const launchBtn = canLaunch
      ? '<button class="todo-launch" type="button" data-todo-action="launch" title="快捷启动" aria-label="快捷启动">🚀</button>'
      : '';
    return `<div class="todo-item${todo.done ? ' is-done' : ''}" data-id="${escapeHtml(todo.id)}"
             data-cat="${escapeHtml(cat.id)}" data-sub="${escapeHtml(cat.sub)}">
      <input class="todo-checkbox" type="checkbox" data-todo-action="toggle" ${todo.done ? 'checked' : ''}
             aria-label="完成 ${escapeHtml(todo.title)}" />
      <div class="todo-body">
        <div class="todo-title"><span class="todo-cat">${escapeHtml(cat.emoji)} ${escapeHtml(cat.label)}</span>${escapeHtml(todo.title)}${cat.sub ? `<span class="todo-sub">· ${escapeHtml(cat.sub)}</span>` : ''}</div>
        ${due}
      </div>
      <div class="todo-actions">${launchBtn}<button type="button" data-todo-action="remove" title="删除">✕</button></div>
    </div>`;
  }).join('');
}

/** 拉取主进程待办列表并重绘（分类下拉保持不变，不打断用户输入）。 */
async function refreshTodos() {
  const result = await unwrap(window.buddyAPI.todoList());
  todosCache = result.ok && Array.isArray(result.data) ? result.data : [];
  renderTodoList();
  renderTodoFilters();
}

/** 进入待办页：同步分类定义与最新列表。 */
async function activateTodo() {
  if (todoCategories.length === 0) await refreshPetIdentity();
  renderTodoControls();
  await refreshTodos();
}

/* ───────────────────── 手机内设置：vivo / OriginOS 亮色 ───────────────────── */

/** 二级页面标题白名单（与 companion.html 的 data-set-detail 一一对应）。 */
const SET_DETAIL_TITLES = Object.freeze({
  account: '账号与陪伴档案',
  privacy: '数据与隐私',
  ai: 'AI 模型服务',
  theme: '显示、亮度与护眼',
  appearance: '桌宠形象',
  index: '文件索引',
  net: '网络与位置',
  update: '自动更新',
  about: '关于本机与署名许可'
});

/**
 * 设置详情里的键值行。
 * @param {string} label 键
 * @param {string} value 值
 * @returns {string} HTML
 */
function setKv(label, value) {
  return `<div class="set-kv"><b>${escapeHtml(label)}</b><span>${escapeHtml(value)}</span></div>`;
}

/** 把一条短提示写到当前二级页（无提示区时退回全局 toast）。 */
function setHint(text) {
  const node = $('#set-ai-hint');
  if (node) node.textContent = text;
  else toast(text);
}

/** 打开设置二级页。 @param {string} key 页面 key */
function openSetDetail(key) {
  if (!SET_DETAIL_TITLES[key]) return;
  setDetailKey = key;
  $('#set-detail-title').textContent = SET_DETAIL_TITLES[key];
  renderSetDetail();
  $('#set-detail').classList.remove('is-hidden');
}

/** 关闭设置二级页。 */
function closeSetDetail() {
  setDetailKey = '';
  const node = $('#set-detail');
  if (node) node.classList.add('is-hidden');
}

/**
 * 把主题色值收敛成 input[type=color] 可识别的 #RRGGBB。
 * @param {string} value 原始色值
 * @returns {string} 六位十六进制色值
 */
function toColorInput(value) {
  const raw = String(value || '');
  if (/^#[0-9a-fA-F]{3}$/.test(raw)) {
    return `#${raw[1]}${raw[1]}${raw[2]}${raw[2]}${raw[3]}${raw[3]}`;
  }
  if (/^#[0-9a-fA-F]{8}$/.test(raw)) return raw.slice(0, 7);
  if (/^#[0-9a-fA-F]{6}$/.test(raw)) return raw;
  return '#7c8cff';
}

/** 依据当前缓存数据重绘二级页内容。 */
function renderSetDetail() {
  const body = $('#set-detail-body');
  if (!body || !setDetailKey) return;
  const cfg = currentSettings || {};
  const s = currentState;
  const ai = cfg.ai || {};
  const theme = cfg.theme || {};
  const appearance = cfg.appearance || {};
  const idx = indexInfo || {};
  const net = netInfo || {};
  let html = '';

  if (setDetailKey === 'account') {
    html = `<div class="set-panel">
      <div class="set-role-card">
        <img src="${escapeHtml(petAvatarSrc())}" alt="" draggable="false" />
        <div><b>${escapeHtml(petName)}</b><small>你的桌面伙伴 · 全程本地陪伴</small></div>
      </div>
    </div>
    <div class="set-panel"><h3>陪伴档案</h3>
      ${s ? setKv('关系等级', `${s.level.name} · ${s.level.title}`) : ''}
      ${s ? setKv('好感度', String(s.affection)) : ''}
      ${s ? setKv('累计签到', `${s.checkinDays} 天（连签 ${s.streak} 天）`) : ''}
      ${s ? setKv('已赠纪念物', `${s.giftsGiven} 件`) : ''}
      ${s ? setKv('背包物品', `${s.items.length} / ${s.bagSlots}`) : ''}
      <p>档案保存在本机，重启后自动恢复。到「应用商城 → 角色」可以戳一戳、看互动记录。</p>
    </div>`;
  } else if (setDetailKey === 'privacy') {
    html = `<div class="set-panel"><h3>数据只留在本机</h3>
      ${setKv('联网上传', '无')}
      ${setKv('AI 请求', '仅在配置密钥且主动提问时发送文本')}
      ${setKv('存档位置', 'userData/ 本机目录')}
      <p>陪伴系统的签到、纪念物、好感度；主题配色；角色图片与养成档案；雷霆战机存档全部仅在本地处理与保存。天气查询只复用主进程已有的城市级定位，离线时显示占位、不缓存不外发。</p>
    </div>
    <div class="set-panel"><h3>用户上传内容</h3>
      <p>你上传的图片版权与合规性由上传者自行负责；本项目不主张对用户图片拥有任何权利。</p></div>`;
  } else if (setDetailKey === 'ai') {
    const style = ai.replyStyle === 'detailed' ? 'detailed' : 'concise';
    html = `<div class="set-panel"><h3>AI 模型服务</h3>
      <div class="set-field"><label>API Base URL</label><input id="set-ai-base" type="text" value="${escapeHtml(ai.baseUrl || '')}" placeholder="https://…" /></div>
      <div class="set-field"><label>模型名称</label><input id="set-ai-model" type="text" value="${escapeHtml(ai.model || '')}" placeholder="gpt-4o-mini" /></div>
      <div class="set-field"><label>API Key${ai.hasKey ? `（已配置 ${escapeHtml(ai.apiKeyMask || '')}，留空保持不变）` : '（未配置，留空则使用本地规则）'}</label>
        <input id="set-ai-key" type="password" value="" placeholder="${ai.hasKey ? '留空保持不变' : '未配置'}" /></div>
      <div class="set-field"><label>超时（毫秒）</label><input id="set-ai-timeout" type="number" min="1000" value="${escapeHtml(String(ai.timeoutMs || 15000))}" /></div>
      <div class="set-field"><label>回答风格</label><select id="set-ai-style">
        <option value="concise"${style === 'concise' ? ' selected' : ''}>简洁（≤80 字）</option>
        <option value="detailed"${style === 'detailed' ? ' selected' : ''}>详细（≤200 字）</option>
      </select></div>
      <div class="set-btn-row">
        <button class="set-btn" type="button" data-set-action="ai-save">保存</button>
        <button class="set-btn is-ghost" type="button" data-set-action="ai-test">测试连接</button>
      </div>
      <p class="set-hint" id="set-ai-hint">密钥仅在本机内存明文存在，对外读取一律脱敏；留空即继续用本地规则回复。</p>
    </div>`;
  } else if (setDetailKey === 'theme') {
    const activeStyle = UI_STYLES.some(([id]) => id === theme.style) ? theme.style : DEFAULT_UI_STYLE;
    html = `<div class="set-panel"><h3>界面画风</h3><div class="set-styles">
      ${UI_STYLES.map(([id, label, desc, a, b]) => `<button class="set-style${activeStyle === id ? ' is-active' : ''}" type="button" data-set-style="${escapeHtml(id)}">
        <span class="set-style-swatch" style="background:linear-gradient(135deg,${a},${b})"></span>
        <span class="set-style-text"><b>${escapeHtml(label)}</b><small>${escapeHtml(desc)}</small></span>
      </button>`).join('')}
    </div><p class="set-hint">画风改变的是整套界面语言（底纹、卡片、图标、字体、圆角），与下方配色互不影响，可自由叠加。设置保存在本机，重启后自动恢复。</p></div>
    <div class="set-panel"><h3>预设配色</h3><div class="set-skins">
      ${PRESET_LABELS.map(([id, label, a, b]) => `<button class="set-skin${theme.preset === id ? ' is-active' : ''}" type="button" data-set-preset="${escapeHtml(id)}">
        <span style="display:block;width:26px;height:26px;margin:0 auto 4px;border-radius:50%;background:linear-gradient(135deg,${a},${b})"></span>${escapeHtml(label)}</button>`).join('')}
    </div><p class="set-hint">切换后桌宠窗、面板窗与陪伴窗三窗即时同步；调色只作用于界面容器，不改变桌宠形象。</p></div>
    <div class="set-panel"><h3>自定义颜色</h3>
      ${THEME_COLOR_ROWS.map(([key, label]) => {
        const value = toColorInput((theme.colors && theme.colors[key]) || currentThemeColors[key]);
        return `<div class="set-field"><label>${escapeHtml(label)}</label>
          <input type="color" data-set-color="${escapeHtml(key)}" value="${escapeHtml(value)}" style="height:34px;padding:2px" /></div>`;
      }).join('')}
      <div class="set-btn-row">
        <button class="set-btn" type="button" data-set-action="theme-apply">应用配色</button>
        <button class="set-btn is-ghost" type="button" data-set-action="theme-reset">恢复默认</button>
      </div>
    </div>`;
  } else if (setDetailKey === 'appearance') {
    const skin = typeof appearance.skin === 'string' ? appearance.skin : 'rich-cat';
    const style3d = STYLE3D_IDS.includes(appearance.style3d) ? appearance.style3d : DEFAULT_STYLE3D;
    html = `<div class="set-panel"><h3>内置立绘</h3><div class="set-skins">
      ${IMAGE_SKINS.map((id) => `<button class="set-skin${skin === id ? ' is-active' : ''}" type="button" data-set-skin="${escapeHtml(id)}">
        <img src="buddy://app/pet/skins/${escapeHtml(id)}.png" alt="" draggable="false" />${escapeHtml(SKIN_NAMES[id] || id)}</button>`).join('')}
    </div><p class="set-hint">切换即时生效并持久化；自定义角色可在面板「设置 → 我的角色」里上传与抠图。</p></div>
    <div class="set-panel"><h3>3D 款式</h3><div class="set-skins">
      ${STYLE3D_IDS.map((id) => `<button class="set-skin${style3d === id ? ' is-active' : ''}" type="button" data-set-style3d="${escapeHtml(id)}"><span style="display:block;padding:14px 0;font-size:10px">${escapeHtml(id)}</span></button>`).join('')}
    </div></div>`;
  } else if (setDetailKey === 'index') {
    const dirs = Array.isArray(cfg.indexDirs) ? cfg.indexDirs : [];
    html = `<div class="set-panel"><h3>索引状态</h3>
      ${setKv('已索引文件', `${idx.count || 0} 个`)}
      ${setKv('最近建立', idx.builtAt ? formatTime(idx.builtAt) : '尚未建立')}
      ${setKv('状态', idx.building ? '正在重建' : '就绪')}
      <div class="set-btn-row"><button class="set-btn" type="button" data-set-action="index-rebuild">重新索引</button></div>
    </div>
    <div class="set-panel"><h3>索引目录</h3><div class="set-dirs">
      ${dirs.length === 0
        ? '<div class="set-hint">尚未配置索引目录</div>'
        : dirs.map((dir, i) => `<div class="set-dir"><span>${escapeHtml(dir)}</span><button type="button" data-set-dir="${i}" title="移除">✕</button></div>`).join('')}
    </div>
      <div class="set-field" style="margin-top:10px"><label>添加目录（绝对路径）</label>
        <input id="set-dir-input" type="text" placeholder="C:\\Users\\…" /></div>
      <div class="set-btn-row"><button class="set-btn is-ghost" type="button" data-set-action="dir-add">添加目录</button></div>
    </div>`;
  } else if (setDetailKey === 'net') {
    html = `<div class="set-panel"><h3>网络与位置</h3>
      ${setKv('连接状态', net.online === true ? '已联网' : net.online === false ? '无法访问互联网' : '未检测')}
      ${setKv('检测时间', net.checkedAt ? formatTime(net.checkedAt) : '—')}
      ${setKv('定位城市', net.location && net.location.city ? net.location.city : '未获取')}
      <div class="set-btn-row"><button class="set-btn" type="button" data-set-action="net-check">重新检测</button></div>
      <p>离线时天气显示占位、聊天自动切本地规则回复，全部本地功能照常可用。</p>
    </div>`;
  } else if (setDetailKey === 'update') {
    const general = (currentSettings && currentSettings.general) || {};
    const st = updaterState || {};
    const statusText = {
      idle: '已是最新 / 未发现新版',
      checking: '正在检查…',
      available: `发现新版 v${st.manifest ? st.manifest.version : '?'}`,
      downloading: '正在后台下载…',
      ready: `新版 v${st.manifest ? st.manifest.version : '?'} 已下载完成，可重启安装`,
      installing: '正在安装…',
      error: `检查失败：${st.error || '未知错误'}`
    }[st.status] || '未检查';
    html = `<div class="set-panel"><h3>更新源</h3>
      <div class="set-field"><label>更新清单网址（推荐 · 任何人都能收到更新）</label>
        <input id="set-update-url" type="text" placeholder="https://github.com/你的用户名/仓库/releases/latest/download/latest.yml" value="${escapeHtml(general.updateUrl || '')}" /></div>
      <div class="set-field" style="margin-top:10px"><label>或：本地 / 局域网目录（只有能访问该目录的电脑能更新）</label>
        <input id="set-update-dir" type="text" placeholder="D:\\updates 或 \\\\NAS\\updates" value="${escapeHtml(general.updateDir || '')}" /></div>
      <div class="set-btn-row"><button class="set-btn" type="button" data-set-action="update-save">保存</button></div>
      <p>网址优先于目录。目录方式只覆盖能访问该路径的电脑；想让别人也收到更新，请用网址（GitHub Releases 免费）。</p>
    </div>
    <div class="set-panel"><h3>当前状态</h3>
      ${setKv('本机版本', APP_VERSION)}
      ${setKv('更新状态', statusText)}
      ${setKv('上次检查', st.checkedAt ? formatTime(st.checkedAt) : '—')}
      <div class="set-btn-row">
        <button class="set-btn" type="button" data-set-action="update-check">立即检查更新</button>
        <button class="set-btn is-ghost${st.status === 'ready' ? '' : ' is-hidden'}" type="button" data-set-action="update-install">重启并安装</button>
      </div>
      <p id="set-update-hint">发现新版会弹窗提醒并自动下载；下载校验完成后倒计时 5 秒自动重启安装，也可点「稍后安装」取消本次。</p>
    </div>`;
  } else if (setDetailKey === 'about') {
    html = `<div class="set-panel"><h3>关于本机</h3>
      ${setKv('产品', 'WorkBuddy Desktop Pet')}
      ${setKv('版本', APP_VERSION)}
      ${setKv('制作', '胡航（Hu Hang）')}
      ${setKv('许可', '自研代码 MIT · 含奶蛙 NC 素材，限个人非商业使用')}
    </div>
    <div class="set-panel"><h3>反馈与联系</h3>
      ${setKv('微信', 'mqsy1228')}
      ${setKv('QQ 邮箱', '304739448@qq.com')}
      <p>遇到问题或有改进建议，欢迎通过以上方式联系制作人。反馈时请附上系统版本、问题截图与复现步骤。</p>
    </div>
    <div class="set-panel"><h3>第三方署名许可</h3><pre class="set-notices">${escapeHtml(THIRD_PARTY_NOTICES)}</pre></div>`;
  }
  body.innerHTML = html;
}

/** 搜索设置项：按 data-set-search + 行文本过滤，分组标题与分隔线联动隐藏。 */
function applySetSearch() {
  const input = $('#set-search-input');
  const value = input && input.value ? input.value.trim().toLowerCase() : '';
  const filterRows = (container) => {
    let any = false;
    $$('.set-row', container).forEach((row) => {
      const hay = `${row.dataset.setSearch || ''} ${row.textContent || ''}`.toLowerCase();
      const hit = !value || hay.includes(value);
      row.classList.toggle('is-hidden', !hit);
      if (hit) any = true;
    });
    $$('.set-divider', container).forEach((div) => div.classList.toggle('is-hidden', Boolean(value)));
    return any;
  };
  let total = 0;
  const topCard = $('#set-scroll > .set-card');
  if (topCard) {
    const any = filterRows(topCard);
    topCard.classList.toggle('is-hidden', !any);
    if (any) total += 1;
  }
  const labels = $$('.set-group-label');
  $$('[data-set-block]').forEach((block, index) => {
    const any = filterRows(block);
    block.classList.toggle('is-hidden', !any);
    if (labels[index]) labels[index].classList.toggle('is-hidden', !any);
    if (any) total += 1;
  });
  const tip = $('#set-tip');
  const title = $('.set-title');
  if (tip) tip.classList.toggle('is-hidden', Boolean(value));
  if (title) title.classList.toggle('is-hidden', Boolean(value));
  $('#set-empty').classList.toggle('is-hidden', total > 0);
}

/** 用真实设置数据刷新主列表：账号卡、四个开关、各副标题。 */
function renderSettings() {
  const s = currentState;
  const cfg = currentSettings || {};
  const general = cfg.general || {};
  const search = cfg.search || {};
  const ai = cfg.ai || {};
  const theme = cfg.theme || {};

  $('#set-account-name').textContent = `${petName} 的机主`;
  $('#set-account-sub').textContent = s
    ? `好感度 ${s.affection} · ${s.level.name} · 已陪伴 ${s.checkinDays} 天`
    : '桌宠形象、角色档案与陪伴数据';
  const avatar = $('#set-account-avatar');
  if (avatar) {
    avatar.onerror = () => { avatar.style.display = 'none'; };
    avatar.onload = () => { avatar.style.display = ''; };
    const src = petAvatarSrc();
    if (avatar.getAttribute('src') !== src) avatar.setAttribute('src', src);
  }

  const toggleValues = {
    reminderEnabled: general.reminderEnabled !== false,
    searchEnabled: search.enabled !== false,
    autoLaunch: Boolean(general.autoLaunch),
    showIntentTag: general.showIntentTag !== false,
    boostBallEnabled: Boolean(general.boostBallEnabled),
    latencyBarEnabled: Boolean(general.latencyBarEnabled)
  };
  $$('[data-set-toggle]').forEach((btn) => {
    const key = btn.dataset.setToggle;
    btn.setAttribute('aria-checked', String(Boolean(toggleValues[key])));
  });
  $('#set-sub-reminder').textContent = toggleValues.reminderEnabled
    ? '待办到期时弹气泡与系统通知' : '已关闭 · 不再弹提醒';
  $('#set-sub-search').textContent = toggleValues.searchEnabled
    ? '已开启 · 可查天气与资料' : '已关闭 · 全程本地';
  const boostSub = $('#set-sub-boost');
  if (boostSub) {
    boostSub.textContent = toggleValues.boostBallEnabled
      ? '已开启 · 桌面可见，点击一键清理' : '已关闭 · 开启后在桌面显示加速球';
  }
  const latencySub = $('#set-sub-latency');
  if (latencySub) {
    latencySub.textContent = toggleValues.latencyBarEnabled
      ? '已开启 · 锁定穿透不挡游戏，Alt+L 解锁拖动' : '已关闭 · 开启后桌面实时显示延迟';
  }
  $('#set-sub-ai').textContent = cfg.hasKey || ai.hasKey
    ? `已配置 ${ai.apiKeyMask || ''} · ${ai.model || '默认模型'}`
    : '未配置 · 使用本地规则回复';
  const presetLabel = (PRESET_LABELS.find((row) => row[0] === (theme.preset || 'deep-space')) || ['', '深空蓝'])[1];
  const styleLabel = (UI_STYLES.find((row) => row[0] === theme.style) || UI_STYLES[0])[1];
  $('#set-sub-theme').textContent = `${styleLabel} · ${presetLabel}`;
  const idx = indexInfo || {};
  $('#set-sub-index').textContent = idx.count
    ? `${idx.count} 个文件 · ${formatTime(idx.builtAt)}` : '尚未建立索引';
  const net = netInfo || {};
  $('#set-sub-net').textContent = net.online === true
    ? `已联网${net.location && net.location.city ? ` · ${net.location.city}` : ''}`
    : (net.online === false ? '离线 · 本地功能可用' : '本机状态 · 未检测');
  // v3.7.1：自动更新副标题——优先显示状态，其次显示是否配置了更新源。
  const updateSub = $('#set-sub-update');
  if (updateSub) {
    const up = (general.updateUrl || '').trim();
    const dir = (general.updateDir || '').trim();
    const st = updaterState || {};
    if (st.status === 'ready') updateSub.textContent = `新版 v${st.manifest ? st.manifest.version : '?'} 已就绪 · 点此重启安装`;
    else if (st.status === 'downloading') updateSub.textContent = '正在后台下载新版…';
    else if (st.status === 'available') updateSub.textContent = `发现新版 v${st.manifest ? st.manifest.version : '?'}`;
    else if (st.status === 'error') updateSub.textContent = `检查失败 · ${st.error || ''}`.slice(0, 40);
    else if (up) updateSub.textContent = '已配置网址 · 自动检查';
    else if (dir) updateSub.textContent = '已配置目录 · 自动检查';
    else updateSub.textContent = '未配置更新源';
  }
}

/**
 * 切换一个设置开关（乐观更新 + 失败回滚），写回主进程后刷新。
 * @param {Element} btn 开关按钮
 * @returns {Promise<void>}
 */
async function toggleSetting(btn) {
  const key = btn.dataset.setToggle;
  if (!key) return;
  const current = btn.getAttribute('aria-checked') === 'true';
  const next = !current;
  btn.setAttribute('aria-checked', String(next));
  const patch = key === 'searchEnabled'
    ? { search: { enabled: next } }
    : { general: { [key]: next } };
  const result = await unwrap(window.buddyAPI.settingsSet(patch));
  if (!result.ok) {
    btn.setAttribute('aria-checked', String(current));
    toast(`保存失败：${result.error.message}`);
    return;
  }
  toast(next ? '已开启' : '已关闭');
  await activateSettings();
}

/**
 * 处理二级页里的动作按钮（AI 保存/测试、主题、索引、目录、网络）。
 * @param {string} action data-set-action
 * @returns {Promise<void>}
 */
async function handleSetAction(action) {
  const cfg = currentSettings || {};
  if (action === 'ai-save') {
    const patch = {
      ai: {
        baseUrl: $('#set-ai-base').value.trim(),
        model: $('#set-ai-model').value.trim(),
        timeoutMs: Number($('#set-ai-timeout').value) || 15000,
        replyStyle: $('#set-ai-style').value === 'detailed' ? 'detailed' : 'concise'
      }
    };
    const key = $('#set-ai-key').value.trim();
    if (key) patch.ai.apiKey = key;
    const result = await unwrap(window.buddyAPI.settingsSet(patch));
    setHint(result.ok ? '已保存 AI 设置' : `保存失败：${result.error.message}`);
    if (result.ok) await activateSettings();
    return;
  }
  if (action === 'ai-test') {
    setHint('正在请求模型…');
    const result = await unwrap(window.buddyAPI.aiTest({
      baseUrl: $('#set-ai-base').value.trim(),
      apiKey: $('#set-ai-key').value.trim(),
      model: $('#set-ai-model').value.trim(),
      timeoutMs: Number($('#set-ai-timeout').value) || 15000
    }));
    const data = result.data || {};
    setHint(result.ok
      ? `连接成功 · ${data.model || ''} · ${data.latencyMs || 0}ms`
      : `连接失败：${result.error.message}`);
    return;
  }
  if (action === 'theme-apply' || action === 'theme-reset') {
    const colors = action === 'theme-reset'
      ? { ...THEME_PRESETS['deep-space'] }
      : {};
    if (action === 'theme-apply') {
      $$('#set-detail-body [data-set-color]').forEach((input) => {
        if (/^#[0-9a-fA-F]{6}$/.test(input.value)) colors[input.dataset.setColor] = input.value;
      });
    }
    const preset = action === 'theme-reset' ? 'deep-space' : 'custom';
    const result = await unwrap(window.buddyAPI.themeSet({ preset, colors }));
    if (result.ok) {
      applyThemeVars(result.data);
      syncThemeInputs();
      toast(action === 'theme-reset' ? '已恢复默认配色' : '配色已应用');
      await activateSettings();
      renderSetDetail();
    } else toast(`保存失败：${result.error.message}`);
    return;
  }
  if (action === 'index-rebuild') {
    setHint('正在重建索引…');
    const result = await unwrap(window.buddyAPI.indexRebuild());
    setHint(result.ok ? `已索引 ${result.data.count} 个文件` : `重建失败：${result.error.message}`);
    const status = await unwrap(window.buddyAPI.indexStatus());
    if (status.ok) indexInfo = status.data || null;
    renderSettings();
    renderSetDetail();
    return;
  }
  if (action === 'dir-add') {
    const dirs = Array.isArray(cfg.indexDirs) ? cfg.indexDirs.slice() : [];
    const value = $('#set-dir-input').value.trim();
    if (!value || dirs.includes(value)) { toast('请输入一个未添加过的绝对路径'); return; }
    dirs.push(value);
    const result = await unwrap(window.buddyAPI.settingsSet({ indexDirs: dirs }));
    if (!result.ok) { toast(`保存失败：${result.error.message}`); return; }
    await activateSettings();
    renderSetDetail();
    return;
  }
  if (action === 'net-check') {
    setHint('正在检测网络…');
    const result = await unwrap(window.buddyAPI.netStatus());
    if (result.ok) netInfo = result.data || null;
    renderSettings();
    renderSetDetail();
    return;
  }
  if (action === 'update-save') {
    const url = ($('#set-update-url')?.value || '').trim();
    const dir = ($('#set-update-dir')?.value || '').trim();
    const result = await unwrap(window.buddyAPI.settingsSet({ general: { updateUrl: url, updateDir: dir } }));
    if (!result.ok) { toast(`保存失败：${result.error.message}`); return; }
    await activateSettings();
    renderSetDetail();
    toast(url || dir ? '更新源已保存' : '已清空更新源');
    return;
  }
  if (action === 'update-check') {
    if (typeof window.buddyAPI?.updaterAction !== 'function') { toast('当前版本不支持自动更新'); return; }
    setHint('正在检查更新…');
    // check 之后若发现新版会自动后台下载；下载完成会通过 onUpdaterEvent 推送状态。
    const result = await unwrap(window.buddyAPI.updaterAction('download'));
    if (result.ok && result.data) updaterState = result.data;
    renderSettings();
    renderSetDetail();
    if (updaterState && updaterState.status === 'ready') toast('新版已下载完成，即将自动重启安装');
    else if (updaterState && updaterState.status === 'error') toast(`检查失败：${updaterState.error}`);
    else if (updaterState && updaterState.status === 'idle') toast('已是最新版本');
    return;
  }
  if (action === 'update-install') {
    if (typeof window.buddyAPI?.updaterAction !== 'function') return;
    // 手动按钮可立即安装；自动更新流程也会在倒计时结束后调用同一安装动作。
    const result = await unwrap(window.buddyAPI.updaterAction('install'));
    if (result.ok && result.data && result.data.ok) toast('正在安装新版本，桌宠即将重启…');
    else toast(`安装失败：${(result.data && result.data.error) || (result.error && result.error.message) || '未知错误'}`);
    return;
  }
}

/**
 * 移除一个索引目录并刷新详情。
 * @param {number} index 目录下标
 * @returns {Promise<void>}
 */
async function removeIndexDir(index) {
  const cfg = currentSettings || {};
  const dirs = Array.isArray(cfg.indexDirs) ? cfg.indexDirs.slice() : [];
  if (!Number.isInteger(index) || index < 0 || index >= dirs.length) return;
  dirs.splice(index, 1);
  const result = await unwrap(window.buddyAPI.settingsSet({ indexDirs: dirs }));
  if (!result.ok) { toast(`保存失败：${result.error.message}`); return; }
  await activateSettings();
  renderSetDetail();
}

/** 进入设置页：拉取设置 / 索引状态并点亮，网络检测异步补一次。 */
async function activateSettings() {
  const [settingsResult, indexResult] = await Promise.all([
    unwrap(window.buddyAPI.settingsGet()),
    unwrap(window.buddyAPI.indexStatus())
  ]);
  if (settingsResult.ok) currentSettings = settingsResult.data || {};
  if (indexResult.ok) indexInfo = indexResult.data || null;
  renderSettings();
  applySetSearch();
  unwrap(window.buddyAPI.netStatus()).then((result) => {
    if (result.ok) { netInfo = result.data || null; renderSettings(); }
  }).catch(() => {});
}

/* ───────────────────── 背包（物品栏 + 赠送 融合） ───────────────────── */

/** 物品颜色只接受 #RGB / #RRGGBB / #RRGGBBAA，其余回落中性色，绝不把任意字符串写进 CSS。 */
const ITEM_COLOR_RE = /^#[0-9a-fA-F]{3,8}$/;

/**
 * 给元素写物品主题色 CSS 变量（走 CSSOM，不产生内联 style 属性）。
 * @param {HTMLElement} el 目标元素
 * @param {unknown} color 主进程下发的稀有度颜色
 * @returns {void}
 */
function applyItemColor(el, color) {
  const safe = typeof color === 'string' && ITEM_COLOR_RE.test(color) ? color : '#9fe8ff';
  el.style.setProperty('--item-color', safe);
  el.style.setProperty('--item-glow', `${safe}66`);
}

/**
 * 重绘背包网格、详情卡与统计。
 *
 * v3.6.0：物品栏与赠送融合为统一「背包」页——同一界面内完成「浏览 → 选中 → 赠送」，
 * 比旧流程少一次切页点击。`bagMode` 只保留给旧入口（'gift'）做提示文案，
 * 不再对用户呈现为两个页面，赠送按钮只按「是否选中物品」判定。
 */
function renderBag() {
  const s = currentState;
  if (!s) return;
  const gift = bagMode === 'gift';
  $('#bag-title').textContent = '背包 · 赠送';
  $('#bag-sub').textContent = gift
    ? '已从「赠送」入口进入：选中一件纪念物就能直接送给 Buddy'
    : '每日签到领纪念物 · 选中一件就能直接送给 Buddy';
  $('#bag-tip').textContent = gift
    ? '悬停查看物品信息 · 左键选中 · 点「送给 Buddy」完成赠送 · 右键取消选择'
    : '悬停查看物品信息 · 左键选中 · 选中后点「送给 Buddy」即可赠送 · 右键取消选择';
  const checkinBtn = $('#btn-checkin');
  checkinBtn.disabled = s.checkedToday;
  checkinBtn.textContent = s.checkedToday ? '✓ 今日已签到' : '📅 每日签到';

  const statsBox = $('#bag-stats');
  statsBox.textContent = '';
  for (const [value, label] of [
    [s.items.length, '背包物品'], [s.affection, '好感度'],
    [s.checkinDays, '签到天数'], [s.level.name, `关系 · Lv.${s.level.index + 1}`]
  ]) {
    const cell = document.createElement('div');
    cell.className = 'stat-cell';
    const valueNode = document.createElement('b');
    valueNode.textContent = String(value);
    const labelNode = document.createElement('span');
    labelNode.textContent = String(label);
    cell.append(valueNode, labelNode);
    statsBox.appendChild(cell);
  }

  $('#bag-count').textContent = `${s.items.length} / ${s.bagSlots}`;
  const grid = $('#bag-grid');
  grid.textContent = '';
  for (let i = 0; i < s.bagSlots; i += 1) {
    const item = s.items[i];
    const slot = document.createElement('div');
    if (!item) {
      slot.className = 'bag-slot';
      grid.appendChild(slot);
      continue;
    }
    slot.className = item.uid === selectedUid ? 'bag-slot has-item is-selected' : 'bag-slot has-item';
    slot.dataset.uid = String(item.uid);
    applyItemColor(slot, item.color);
    const glyph = document.createElement('span');
    glyph.className = 'bag-item';
    glyph.textContent = String(item.glyph === null || item.glyph === undefined ? '' : item.glyph);
    const rarity = document.createElement('span');
    rarity.className = 'bag-rarity';
    slot.append(glyph, rarity);
    grid.appendChild(slot);
  }
  $('#bag-empty').classList.toggle('is-hidden', s.items.length > 0);

  const item = s.items.find((entry) => entry.uid === selectedUid);
  $('#detail-card').classList.toggle('is-hidden', !item);
  $('#detail-empty').classList.toggle('is-hidden', Boolean(item));
  if (item) {
    const glyphNode = $('#detail-glyph');
    glyphNode.textContent = String(item.glyph === null || item.glyph === undefined ? '' : item.glyph);
    applyItemColor(glyphNode, item.color);
    const nameNode = $('#detail-name');
    nameNode.textContent = String(item.name === null || item.name === undefined ? '' : item.name);
    applyItemColor(nameNode, item.color);
    $('#detail-rarity').textContent = `${item.rarityLabel} · 赠送 +${item.affection} 好感`;
    $('#detail-lore').textContent = String(item.lore === null || item.lore === undefined ? '' : item.lore);
    $('#detail-note').textContent = String(item.note || item.date || '');
  }
  // 融合后赠送按钮只看「有没有选中物品」：详情卡隐藏时按钮仍需反映真实状态，
  // 避免切页 / 取消选择后残留旧文案与可点状态。
  const btn = $('#btn-gift');
  btn.disabled = !item;
  btn.textContent = item ? `🎁 送给 Buddy（+${item.affection}）` : '先点一件纪念物选中它～';
}

/** @param {object} item 物品 @param {number} x @param {number} y 屏幕坐标 */
function showTooltip(item, x, y) {
  const tip = $('#bag-tooltip');
  tip.textContent = '';
  const head = document.createElement('div');
  const name = document.createElement('span');
  name.className = 'tt-name';
  name.textContent = String(item.name === null || item.name === undefined ? '' : item.name);
  applyItemColor(name, item.color);
  name.style.color = typeof item.color === 'string' && ITEM_COLOR_RE.test(item.color) ? item.color : '';
  const rarity = document.createElement('span');
  rarity.className = 'tt-rarity';
  rarity.textContent = String(item.rarityLabel === null || item.rarityLabel === undefined ? '' : item.rarityLabel);
  applyItemColor(rarity, item.color);
  rarity.style.color = typeof item.color === 'string' && ITEM_COLOR_RE.test(item.color) ? item.color : '';
  head.append(name, rarity);
  const lore = document.createElement('div');
  lore.className = 'tt-lore';
  lore.textContent = String(item.lore === null || item.lore === undefined ? '' : item.lore);
  const note = document.createElement('div');
  note.className = 'tt-note';
  note.textContent = String(item.note || item.date || '');
  const gain = document.createElement('div');
  gain.className = 'tt-gain';
  gain.textContent = `赠给 Buddy 可 +${item.affection} 好感`;
  tip.append(head, lore, note, gain);
  tip.classList.remove('is-hidden');
  const w = tip.offsetWidth || 220;
  const h = tip.offsetHeight || 90;
  tip.style.left = `${Math.max(6, Math.min(x + 14, window.innerWidth - w - 6))}px`;
  tip.style.top = `${Math.max(6, Math.min(y + 14, window.innerHeight - h - 6))}px`;
}

/** 隐藏物品 tooltip。 */
function hideTooltip() {
  $('#bag-tooltip').classList.add('is-hidden');
}

/** 每日签到：成功后展示本次获得的纪念物。 */
async function doCheckin() {
  const data = await act('checkin', {});
  if (!data) return;
  hideTooltip();
  selectedUid = '';
  renderAll();
  if (data.checkin && data.checkin.already) {
    toast('今天已经签到过啦，明天再来找我～');
  } else if (data.item) {
    toast(`📅 签到成功！获得「${data.item.name}」 · ${data.item.rarityLabel}`, 3400);
  } else {
    toast('📅 签到成功！纪念物已放进背包', 3000);
  }
}

/** 把选中的物品送给桌宠。 */
async function doGift() {
  if (!selectedUid) { toast('先点一件物品选中它～'); return; }
  const data = await act('gift', { uid: selectedUid });
  if (!data) return;
  hideTooltip();
  selectedUid = '';
  renderAll();
  toast(`🎁 送出「${data.item.name}」 +${data.gain} 好感${data.leveled ? ` · 关系升级为「${data.level.name}」！` : ''}`, 3600);
}

/** 戳一戳互动。 */
async function doInteract() {
  const data = await act('interact', {});
  if (!data) return;
  renderAll();
  toast(`${data.line} 好感 +${data.gain}`, 2200);
}

/* ───────────────────── 页面切换与统一重绘 ───────────────────── */

/**
 * 页面切换。v3.6.0：物品栏与赠送融合为统一「背包」页。
 *
 * 向后兼容：旧快捷键 / 托盘 / IPC 切页通道 / 深链仍可能传 'gift'，
 * 必须继续可用——等价路由到背包页并自动进入「可赠送」态（bagMode='gift'），绝不报错。
 *
 * @param {string} tab phone / bag / gift（旧入口）/ achievement
 */
function setTab(tab) {
  const target = ROUTED_PAGES.includes(tab) ? tab : 'phone';
  // 统一入口：'gift' 只是背包页的「可赠送」态，不再是独立页面。
  const page = target === 'gift' ? 'bag' : target;
  currentTab = page;
  // 成就仅作为商城 / 桌面应用路由，不再占用顶部导航；两个入口共用此渲染路径。
  // 收起所有 #app-* 视图并清空返回栈，避免 navigateBack 指向看不见的应用。
  if (page === 'achievement') {
    for (const id of PHONE_APPS) {
      const view = $(`#app-${id}`);
      if (view) view.classList.add('is-hidden');
    }
    appStack = [];
    activeApp = 'achievement';
    storeOpen = false;
    document.documentElement.dataset.store = 'closed';
    document.documentElement.dataset.app = 'achievement';
  } else if (activeApp === 'achievement') {
    activeApp = '';
    appStack = [];
    document.documentElement.dataset.app = '';
  }
  bagMode = target === 'gift' ? 'gift' : 'bag';
  document.documentElement.dataset.tab = page;
  document.documentElement.dataset.mode = bagMode;
  $$('.win-tab').forEach((node) => node.classList.toggle('is-active', node.dataset.tab === page));
  $('#page-phone').classList.toggle('is-hidden', page !== 'phone');
  $('#page-bag').classList.toggle('is-hidden', page === 'phone' || page === 'achievement');
  $('#page-achievement').classList.toggle('is-hidden', page !== 'achievement');
  hideTooltip();
  hideCtx();
  if (page === 'phone') tickClock();
  if (page === 'achievement') renderAchievements();
  // 切页后 bagMode 可能变了，但 DOM 不会自愈：必须重绘背包，
  // 否则副标题 / 提示文案与赠送按钮状态会残留旧值。
  // currentState 在启动早期（bootstrap 之前）为空，故加保护。
  if (currentState) renderBag();
}

/* ════════════════════════════════════════════════════════════════════════════
 * v2.2.0：三个下载应用搬进手机（music / wallpaper / role）
 * 只经 window.buddyAPI.* 取数；返回值统一 unwrap()，service 自带 ok 处二次判 data.ok；
 * 所有插入 innerHTML 的动态文本经 escapeHtml()；应用内反馈写各自 hint 区，不复用全局 toast。
 * ════════════════════════════════════════════════════════════════════════════ */

/** 壁纸资源库 localStorage 键（带版本，坏数据回落默认，零 IPC）。 */
const WALLPAPER_LIBRARY_KEY = 'buddy.wallpaper.library.v1';
/** 资源库条目上限（对齐坏数据回落纪律）。 */
const WALLPAPER_MAX_ITEMS = 200;
/** 四维属性顺序，与 main/role-progress.js 的 ATTRS 逐字一致。 */
const ROLE_ATTRS = Object.freeze([
  ['power', '力量'], ['agility', '敏捷'], ['wisdom', '智慧'], ['charm', '魅力']
]);
/** 每日任务中文标签（固定 3 项）。 */
const ROLE_TASK_LABELS = Object.freeze({ chat: '聊天一次', todo: '完成待办', interact: '互动一次' });
/** 内置立绘展示名，与 IMAGE_SKINS 对齐。 */
const ROLE_BUILTIN_NAMES = Object.freeze({
  'rich-cat': '暴富喵', 'scientist-cat': '物理喵',
  'steampunk-cat': '蒸汽喵', 'naiwa-frog': '奶蛙', 'xiaofeiyu': '小肥鱼'
});
/** 壁纸分类 chip 文案（计数随资源库变化）。 */
const WALLPAPER_CAT_LABELS = Object.freeze({
  all: '全部', html: '动态网页', video: '视频', we: 'WE 工坊', favorite: '我的收藏', builtin: '内置'
});
/** 自定义角色 id 必须是 UUID，内置立绘禁用改名 / 删除 / 样式。 */
const ROLE_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/* ── 音乐状态（渲染层内存，不落盘） ── */
let musicTab = 'local';
let musicLocal = { dirs: [], tracks: [] };
let musicPlugins = [];
let musicPlatform = '';
let musicKeyword = '';
let musicSearchPage = 0;
let musicSearchIsEnd = true;
let musicSearchResults = [];
let musicPlaylists = [];
let musicLrcLines = [];
let musicLrcActiveIndex = -1;
let musicQueue = [];
let musicQueueIndex = -1;
let musicPlaying = false;
let musicMode = 'loop';
let musicVolume = 0.8;
let musicLyricsOpen = false;

/* ── 壁纸状态 ── */
let wallpaperLibrary = [];
let wallpaperMemoryFallback = null;
let wallpaperCategory = 'all';
let wallpaperQuery = '';
let wallpaperActiveMode = 'off';
let wallpaperActivePath = '';
let wallpaperActive = false;
let wallpaperPreviewOpen = false;
let wallpaperPreviewId = '';
let wallpaperPreviewBrightness = 1;
let wallpaperPreviewSpeed = 1;
/* v4.1.0：壁纸声音状态（默认静音，音量 60），随设置持久化并实时下发到壁纸窗 */
let wallpaperMuted = true;
let wallpaperVolume = 60;
let wallpaperBundledPath = '';
/* v4.0.0：WE 创意工坊扫描结果（内存态，不写入资源库 localStorage） */
let weWallpapers = [];
let weScanned = false;
let wePropsValues = {};

/* ── 角色状态 ── */
let roleProfile = null;
let roleListCache = [];
let roleTab = 'skin';
let roleSelectedId = '';
let roleSkin = 'rich-cat';
let roleFileIntent = 'upload';

/* ── v2.3.0：Buddy 控制台 / 使用说明状态 ── */
let consoleHotkey = 'Alt+B';
let petVisible = true;
let guideQuery = '';
let guideItems = [];

/** 应用内局部提示（不复用会跨 app 残留的全局 toast）。 */
function setAppHint(nodeId, text) {
  const node = $(`#${nodeId}`);
  if (node) node.textContent = String(text === null || text === undefined ? '' : text);
}

/**
 * 切应用 / 回桌面时清理全局 toast，避免默认 2600ms 的提示跨 app 残留。
 * 不替换 toast()，只作为新增辅助函数供路由调用。
 */
function clearToast() {
  clearTimeout(toastTimer);
  const node = $('#toast');
  if (node) node.classList.add('is-hidden');
}

/** @param {string} value 路径 @returns {string} 末段文件名 */
function pathBasename(value) {
  const parts = String(value || '').split(/[\\/]/);
  return parts[parts.length - 1] || '';
}

/** @param {string} value 任意字符串 @returns {string} 稳定短哈希（用于资源库 id） */
function shortHash(value) {
  let hash = 5381;
  const text = String(value);
  for (let i = 0; i < text.length; i += 1) hash = ((hash << 5) + hash + text.charCodeAt(i)) >>> 0;
  return hash.toString(36);
}

/* ───────────────────── 音乐 · 琥珀点唱机 ───────────────────── */

/** 当前播放项的只读视图（供播放条与 QA 快照使用，不含音频 src）。 */
function musicCurrentSnapshot() {
  const item = musicQueueIndex >= 0 ? musicQueue[musicQueueIndex] : null;
  return item ? {
    key: item.key, kind: item.kind, id: item.id,
    title: item.title, artist: item.artist, platform: item.platform
  } : null;
}

/**
 * 拉取四分段所需的全部数据（进入应用时激活一次）。
 * @returns {Promise<void>}
 */
async function activateMusic() {
  const [pluginResult, listResult, playlistResult] = await Promise.all([
    unwrap(window.buddyAPI.musicPluginList()),
    unwrap(window.buddyAPI.musicList()),
    unwrap(window.buddyAPI.playlistList())
  ]);
  musicPlugins = pluginResult.ok && Array.isArray(pluginResult.data) ? pluginResult.data : [];
  if (listResult.ok && listResult.data) {
    musicLocal = {
      dirs: Array.isArray(listResult.data.dirs) ? listResult.data.dirs : [],
      tracks: Array.isArray(listResult.data.tracks) ? listResult.data.tracks : []
    };
  }
  musicPlaylists = playlistResult.ok && Array.isArray(playlistResult.data) ? playlistResult.data : [];

  const usable = musicPlugins.filter((plugin) => plugin && !plugin.error);
  const bundled = usable.find((plugin) => String(plugin.platform).indexOf('ccMixter') >= 0);
  musicPlatform = bundled ? bundled.platform : (usable.length ? usable[0].platform : '');

  const select = $('#music-platform');
  if (select) {
    select.innerHTML = musicPlugins.length
      ? musicPlugins.map((plugin) => `<option value="${escapeHtml(plugin.platform)}">${escapeHtml(plugin.platform)}${plugin.error ? '（加载失败）' : ''}</option>`).join('')
      : '<option value="">（未安装音源插件）</option>';
    if (musicPlatform) select.value = musicPlatform;
  }
  const light = $('#music-source-light');
  if (light) {
    light.dataset.state = usable.length ? 'on' : 'off';
    light.textContent = usable.length ? '音源 ●' : '音源 ○（到插件页安装）';
  }
  renderMusicTabs();
  renderMusicLocal();
  renderMusicOnline();
  renderMusicPlaylists();
  renderMusicPlugins();
  renderMusicPlayer();
  renderMusicLyrics();
  const audio = $('#music-audio');
  if (audio) audio.volume = musicVolume;
}

/** 切换四个分段（仅改 is-hidden，不重建列表，避免打断播放）。 */
function renderMusicTabs() {
  $$('#music-tabs [data-music-tab]').forEach((button) => {
    button.classList.toggle('is-active', button.dataset.musicTab === musicTab);
  });
  for (const tab of ['local', 'online', 'playlist', 'plugin']) {
    const pane = $(`#music-pane-${tab}`);
    if (pane) pane.classList.toggle('is-hidden', tab !== musicTab);
  }
}

/** 重绘本地曲库：目录 chip + 曲目列表。 */
function renderMusicLocal() {
  const dirs = musicLocal.dirs || [];
  const dirsBox = $('#music-dirs');
  if (dirsBox) {
    dirsBox.innerHTML = dirs.length
      ? dirs.map((dir) => `<span class="music-dir-chip"><span title="${escapeHtml(dir)}">${escapeHtml(dir)}</span><button type="button" data-dir="${escapeHtml(dir)}" title="移除目录">✕</button></span>`).join('')
      : '<span class="music-dir-chip">还没有添加音乐文件夹</span>';
  }
  const list = $('#music-local-list');
  if (!list) return;
  const tracks = musicLocal.tracks || [];
  if (!tracks.length) {
    list.innerHTML = '<p class="music-empty">曲库还是空的。点「＋ 添加音乐文件夹」导入本地音频，或到「在线音源」搜索。</p>';
    return;
  }
  list.innerHTML = tracks.map((track) => `
    <div class="music-item">
      <span class="music-thumb">♫</span>
      <div class="music-meta"><b title="${escapeHtml(track.title)}">${escapeHtml(track.title)}</b>
        <small>${escapeHtml(track.artist || '未知歌手')} · ${escapeHtml(track.album || '本地曲库')}</small></div>
      ${track.hasLrc ? '<span class="music-badge">词</span>' : ''}
      <button class="music-act" type="button" data-music-play="${escapeHtml(track.id)}">播放</button>
      <button class="music-act" type="button" data-music-queue="${escapeHtml(track.id)}">＋队列</button>
      <button class="music-act" type="button" data-music-fav="${escapeHtml(track.id)}">收藏</button>
    </div>`).join('');
}

/** 重绘在线搜索结果与「加载更多」状态。 */
function renderMusicOnline() {
  const list = $('#music-online-list');
  if (list) {
    list.innerHTML = musicSearchResults.length
      ? musicSearchResults.map((item, index) => {
        const artwork = safeHttpUrl(item.artwork);
        const duration = item.duration > 0 ? formatDuration(item.duration) : '--:--';
        return `<div class="music-item">
          <span class="music-thumb">${artwork ? `<img alt="" draggable="false" src="${escapeHtml(artwork)}" />` : '◎'}</span>
          <div class="music-meta"><b title="${escapeHtml(item.title)}">${escapeHtml(item.title)}</b>
            <small>${escapeHtml(item.artist || '未知歌手')} · ${escapeHtml(duration)} · ${escapeHtml(item.platform || musicPlatform)}</small></div>
          <button class="music-act" type="button" data-music-online-play="${index}">播放</button>
          <button class="music-act" type="button" data-music-online-fav="${index}">收藏</button>
        </div>`;
      }).join('')
      : '<p class="music-empty">还没有搜索到曲目，试试别的关键词或先安装音源插件。</p>';
  }
  const more = $('#music-search-more');
  if (more) {
    more.disabled = musicSearchIsEnd || !musicSearchResults.length;
    more.textContent = musicSearchIsEnd ? '没有更多了' : '加载更多';
  }
}

/** 重绘歌单（本地与在线混合，key 去重）。 */
function renderMusicPlaylists() {
  const list = $('#music-playlist-list');
  if (!list) return;
  if (!musicPlaylists.length) {
    list.innerHTML = '<p class="music-empty">还没有歌单。新建一个，把本地曲库和在线搜索的曲目收藏进来。</p>';
    return;
  }
  list.innerHTML = musicPlaylists.map((playlist) => {
    const tracks = Array.isArray(playlist.tracks) ? playlist.tracks : [];
    return `<div class="music-item music-playlist">
      <span class="music-thumb">▤</span>
      <div class="music-meta"><b>${escapeHtml(playlist.name)}</b><small>${tracks.length} 首 · 本地与在线混合</small></div>
      <button class="music-act" type="button" data-playlist-id="${escapeHtml(playlist.id)}">播放全部</button>
      <button class="music-act" type="button" data-playlist-remove="${escapeHtml(playlist.id)}">删除</button>
    </div>
    <div class="music-playlist-tracks">
      ${tracks.map((track) => `<div class="music-item">
        <span class="music-badge">${track.kind === 'online' ? '在线' : '本地'}</span>
        <div class="music-meta"><b>${escapeHtml(track.title)}</b><small>${escapeHtml(track.artist || '')}</small></div>
        <button class="music-act" type="button" data-playlist-track="${escapeHtml(track.key)}" data-playlist-track-pl="${escapeHtml(playlist.id)}">播放</button>
        <button class="music-act" type="button" data-playlist-track-remove="${escapeHtml(track.key)}" data-playlist-track-pl="${escapeHtml(playlist.id)}">移除</button>
      </div>`).join('') || '<p class="music-empty">这个歌单还没有曲目</p>'}
    </div>`;
  }).join('');
}

/** 重绘音源插件卡（platform / version / error）。 */
function renderMusicPlugins() {
  const list = $('#music-plugin-list');
  if (!list) return;
  list.innerHTML = musicPlugins.length
    ? musicPlugins.map((plugin) => `<div class="music-item music-plugin-card">
        <span class="music-thumb">◈</span>
        <div class="music-meta"><b>${escapeHtml(plugin.platform)}</b>
          <small>${plugin.error ? `<span class="music-error">${escapeHtml(plugin.error)}</span>` : `版本 ${escapeHtml(plugin.version || '0.0.0')} · 可用`}</small></div>
        <button class="music-act" type="button" data-plugin-remove="${escapeHtml(plugin.platform)}">卸载</button>
      </div>`).join('')
    : '<p class="music-empty">还没有安装音源插件。随包内置的「开放音乐·ccMixter」会在首次启动时自动安装。</p>';
}

/** 重绘常驻播放条（曲名 / 播放态 / 进度 / 时长一律 formatDuration）。 */
function renderMusicPlayer() {
  const item = musicQueueIndex >= 0 ? musicQueue[musicQueueIndex] : null;
  const title = $('#music-now-title');
  const artist = $('#music-now-artist');
  const toggle = $('#music-toggle');
  const disc = $('#music-disc');
  const spectrum = $('#app-music .music-spectrum');
  if (title) title.textContent = item ? item.title : '还没有播放';
  if (artist) {
    artist.textContent = item
      ? `${item.artist || '未知歌手'} · ${item.kind === 'local' ? '本地曲库' : item.platform}`
      : '选一首本地曲目或搜索在线音源';
  }
  if (toggle) toggle.textContent = musicPlaying ? '❚❚' : '▶';
  if (disc) disc.classList.toggle('is-spinning', musicPlaying);
  if (spectrum) spectrum.classList.toggle('is-playing', musicPlaying);
  const time = $('#music-time');
  const progress = $('#music-progress');
  const audio = $('#music-audio');
  if (audio && time) {
    const current = audio.currentTime || 0;
    const duration = audio.duration || 0;
    time.textContent = `${formatDuration(current)} / ${formatDuration(duration)}`;
    if (progress && document.activeElement !== progress) {
      progress.value = duration > 0 ? String(Math.round((current / duration) * 100)) : '0';
    }
  }
}

/** 重绘歌词抽屉（无歌词显示中文占位）。 */
function renderMusicLyrics() {
  const box = $('#music-lyrics-list');
  if (!box) return;
  box.innerHTML = musicLrcLines.length
    ? musicLrcLines.map((line) => `<div>${escapeHtml(line && line.text ? line.text : '')}</div>`).join('')
    : '<div>这首还没有歌词</div>';
  musicLrcActiveIndex = -1;
}

/** 按 <audio>.currentTime 高亮当前歌词行。 */
function highlightLyrics() {
  if (!musicLyricsOpen) return;
  const audio = $('#music-audio');
  if (!audio) return;
  const current = audio.currentTime || 0;
  let index = -1;
  for (let i = 0; i < musicLrcLines.length; i += 1) {
    const line = musicLrcLines[i];
    if (line && Number(line.time) <= current) index = i;
    else break;
  }
  if (index === musicLrcActiveIndex) return;
  musicLrcActiveIndex = index;
  $$('#music-lyrics-list div').forEach((node, i) => node.classList.toggle('is-active', i === index));
  const active = $('#music-lyrics-list div.is-active');
  if (active && active.scrollIntoView) active.scrollIntoView({ block: 'center' });
}

/** 打开 / 收起歌词抽屉。 */
function toggleMusicLyrics() {
  musicLyricsOpen = !musicLyricsOpen;
  const box = $('#music-lyrics');
  if (box) box.classList.toggle('is-hidden', !musicLyricsOpen);
  if (musicLyricsOpen) { renderMusicLyrics(); highlightLyrics(); }
}

/** 关闭歌词抽屉（返回键浮层优先分支调用）。 */
function closeMusicLyrics() {
  musicLyricsOpen = false;
  const box = $('#music-lyrics');
  if (box) box.classList.add('is-hidden');
}

/**
 * 把本地曲目 / 在线搜索项 / 歌单条目归一化为统一队列项 MusicQueueItem。
 * 不缓存在线直链：音频地址播放时按 kind 重新解析。
 * @param {object} raw 原始曲目
 * @param {'local'|'plugin'} kind 来源
 * @returns {object|null} 队列项
 */
function normalizeMusicItem(raw, kind) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const id = String(raw.id === null || raw.id === undefined ? '' : raw.id);
  if (!id) return null;
  const title = typeof raw.title === 'string' && raw.title ? raw.title : '未知曲目';
  const artist = typeof raw.artist === 'string' ? raw.artist : '';
  const album = typeof raw.album === 'string' ? raw.album : '';
  if (kind === 'local') {
    return {
      key: `local:${id}`, kind, id, title, artist, album,
      platform: '', duration: 0, artwork: '', hasLrc: raw.hasLrc === true
    };
  }
  const platform = typeof raw.platform === 'string' && raw.platform ? raw.platform : musicPlatform;
  return {
    key: `online:${platform}:${id}`, kind, id, title, artist, album, platform,
    duration: Number(raw.duration) > 0 ? Number(raw.duration) : 0,
    artwork: safeHttpUrl(raw.artwork), hasLrc: false
  };
}

/**
 * 本地歌词：musicLrc(id) → { lines: [{time,text}] | null }。
 * @param {string} id 曲目 id
 * @returns {Promise<Array<object>>} 时间轴歌词
 */
async function loadLocalLyrics(id) {
  const result = await unwrap(window.buddyAPI.musicLrc(id));
  if (!result.ok || !result.data) return [];
  return Array.isArray(result.data.lines) ? result.data.lines : [];
}

/**
 * 按 kind 分流取源（硬约束）：
 * 本地 → buddy://music/<id>；在线 → 只用 musicPluginMedia 返回的 data.url 与 data.lines。
 * 绝不回退搜索结果自带的 url、绝不拼接任何硬编码直链。
 * @param {object} item 队列项
 * @returns {Promise<{url: string, lines: Array<object>}|null>} 播放源
 */
async function resolveMusicSrc(item) {
  if (!item) return null;
  if (item.kind === 'local') {
    return { url: `buddy://music/${item.id}`, lines: await loadLocalLyrics(item.id) };
  }
  const result = await unwrap(window.buddyAPI.musicPluginMedia(item.platform, {
    id: item.id, title: item.title, artist: item.artist, album: item.album,
    platform: item.platform, duration: item.duration, artwork: item.artwork
  }));
  if (!result.ok || !result.data || !result.data.url) {
    setAppHint('music-hint', '该音源暂时取不到播放地址，可换平台重试');
    return null;
  }
  return {
    url: String(result.data.url),
    lines: Array.isArray(result.data.lines) ? result.data.lines : []
  };
}

/** @param {object} item 队列项 @returns {void} 追加到统一队列（key 去重） */
function enqueueMusicItem(item) {
  if (!item) return;
  const found = musicQueue.findIndex((entry) => entry.key === item.key);
  if (found >= 0) { setAppHint('music-hint', `已在播放队列中：${item.title}`); return; }
  musicQueue.push(item);
  setAppHint('music-hint', `已加入播放队列：${item.title}`);
  renderMusicPlayer();
}

/** @param {object} item 队列项 @returns {Promise<void>} 立即播放 */
async function playItemNow(item) {
  if (!item) return;
  let index = musicQueue.findIndex((entry) => entry.key === item.key);
  if (index < 0) { musicQueue.push(item); index = musicQueue.length - 1; }
  await playMusicAt(index);
}

/**
 * 播放指定下标的队列项：取源 → 设置 audio.src → 播放 → 刷新播放条与歌词。
 * @param {number} index 队列下标
 * @returns {Promise<void>}
 */
async function playMusicAt(index) {
  if (index < 0 || index >= musicQueue.length) return;
  musicQueueIndex = index;
  const item = musicQueue[index];
  const audio = $('#music-audio');
  if (!audio) return;
  audio.pause();
  const source = await resolveMusicSrc(item);
  if (!source) { musicPlaying = false; renderMusicPlayer(); return; }
  musicLrcLines = Array.isArray(source.lines) ? source.lines : [];
  musicLrcActiveIndex = -1;
  audio.src = source.url;
  audio.volume = musicVolume;
  try { await audio.play(); musicPlaying = true; }
  catch {
    musicPlaying = false;
    setAppHint('music-hint', item.kind === 'local'
      ? '这首本地音频无法播放，可能已被移动'
      : '该音源暂时取不到播放地址，可换平台重试');
  }
  renderMusicPlayer();
  renderMusicLyrics();
}

/** @param {number} step -1 上一首 / +1 下一首 @returns {Promise<void>} */
async function playMusicDelta(step) {
  if (!musicQueue.length) { setAppHint('music-hint', '播放队列还是空的'); return; }
  let next = musicQueueIndex + step;
  if (next < 0) next = musicQueue.length - 1;
  if (next >= musicQueue.length) next = 0;
  await playMusicAt(next);
}

/** 播放 / 暂停切换。 @returns {Promise<void>} */
async function toggleMusicPlayback() {
  const audio = $('#music-audio');
  if (!audio) return;
  if (!musicQueue.length) { setAppHint('music-hint', '先选一首曲目再播放'); return; }
  if (audio.paused) {
    if (!audio.getAttribute('src')) { await playMusicAt(musicQueueIndex >= 0 ? musicQueueIndex : 0); return; }
    try { await audio.play(); musicPlaying = true; }
    catch { setAppHint('music-hint', '播放被阻止，请再点一次'); }
  } else { audio.pause(); musicPlaying = false; }
  renderMusicPlayer();
}

/** 循环 / 单曲 / 随机三种播放模式轮换。 */
function cycleMusicMode() {
  const modes = ['loop', 'single', 'shuffle'];
  const labels = { loop: '列表循环', single: '单曲循环', shuffle: '随机播放' };
  const short = { loop: '循环', single: '单曲', shuffle: '随机' };
  musicMode = modes[(modes.indexOf(musicMode) + 1) % modes.length];
  const button = $('#music-mode');
  // 控制栏按钮仅 30px 宽，显示用短标签；title 与应用内 hint 保留完整名称。
  if (button) { button.textContent = short[musicMode]; button.title = labels[musicMode]; }
  setAppHint('music-hint', `播放模式：${labels[musicMode]}`);
}

/** 一曲结束后按播放模式决定下一首。 @returns {Promise<void>} */
async function onMusicEnded() {
  if (!musicQueue.length) { musicPlaying = false; renderMusicPlayer(); return; }
  if (musicMode === 'single') { await playMusicAt(musicQueueIndex); return; }
  if (musicMode === 'shuffle' && musicQueue.length > 1) {
    let next = musicQueueIndex;
    while (next === musicQueueIndex) next = Math.floor(Math.random() * musicQueue.length);
    await playMusicAt(next);
    return;
  }
  await playMusicAt(musicQueueIndex + 1 < musicQueue.length ? musicQueueIndex + 1 : 0);
}

/** 刷新本地曲库（目录增删后）。 @returns {Promise<void>} */
async function refreshMusicLocal() {
  const result = await unwrap(window.buddyAPI.musicList());
  if (result.ok && result.data) {
    musicLocal = {
      dirs: Array.isArray(result.data.dirs) ? result.data.dirs : [],
      tracks: Array.isArray(result.data.tracks) ? result.data.tracks : []
    };
  }
  renderMusicLocal();
}

/** 刷新歌单缓存（收藏 / 新建 / 删除后）。 @returns {Promise<void>} */
async function refreshMusicPlaylists() {
  const result = await unwrap(window.buddyAPI.playlistList());
  if (result.ok && Array.isArray(result.data)) musicPlaylists = result.data;
  renderMusicPlaylists();
}

/** 刷新插件列表与平台下拉 / 状态灯。 @returns {Promise<void>} */
async function refreshMusicPlugins() {
  const result = await unwrap(window.buddyAPI.musicPluginList());
  if (result.ok && Array.isArray(result.data)) musicPlugins = result.data;
  const usable = musicPlugins.filter((plugin) => plugin && !plugin.error);
  const light = $('#music-source-light');
  if (light) {
    light.dataset.state = usable.length ? 'on' : 'off';
    light.textContent = usable.length ? '音源 ●' : '音源 ○（到插件页安装）';
  }
  const select = $('#music-platform');
  if (select) {
    select.innerHTML = musicPlugins.length
      ? musicPlugins.map((plugin) => `<option value="${escapeHtml(plugin.platform)}">${escapeHtml(plugin.platform)}${plugin.error ? '（加载失败）' : ''}</option>`).join('')
      : '<option value="">（未安装音源插件）</option>';
    if (musicPlugins.some((plugin) => plugin.platform === musicPlatform)) select.value = musicPlatform;
    else musicPlatform = select.value || '';
  }
  renderMusicPlugins();
}

/**
 * 在线搜索（page 从 0 起，isEnd 控制加载更多）。
 * @param {number} page 页码
 * @returns {Promise<void>}
 */
async function searchOnline(page = 0) {
  const input = $('#music-search-input');
  const keyword = String(input && input.value ? input.value : musicKeyword).trim();
  if (!keyword) { setAppHint('music-hint', '先输入搜索关键词'); return; }
  if (!musicPlatform) { setAppHint('music-hint', '请先到「音源插件」页安装一个可用音源'); return; }
  musicKeyword = keyword;
  musicSearchPage = page;
  const result = await unwrap(window.buddyAPI.musicSearch(musicPlatform, keyword, page));
  if (!result.ok || !result.data) {
    setAppHint('music-hint', `搜索失败：${result.error && result.error.message ? result.error.message : '请重试'}`);
    return;
  }
  const batch = Array.isArray(result.data.data) ? result.data.data : [];
  musicSearchResults = page === 0 ? batch.slice() : musicSearchResults.concat(batch);
  musicSearchIsEnd = result.data.isEnd !== false;
  renderMusicOnline();
  setAppHint('music-hint', musicSearchResults.length
    ? `搜到 ${musicSearchResults.length} 首曲目`
    : '这个关键词没有搜到曲目，换个词或换平台试试');
}

/**
 * 收藏进歌单：无歌单时自动建「我喜欢的音乐」；重复收藏由主进程 key 去重拒绝。
 * @param {object} item 队列项（本地 / 在线）
 * @returns {Promise<void>}
 */
async function favoriteTrack(item) {
  if (!item) return;
  if (!musicPlaylists.length) {
    const created = await unwrap(window.buddyAPI.playlistCreate('我喜欢的音乐'));
    const createdData = created.data || {};
    if (!created.ok || createdData.ok === false) {
      setAppHint('music-hint', createdData.message || (created.error && created.error.message) || '收藏失败');
      return;
    }
    await refreshMusicPlaylists();
  }
  const playlist = musicPlaylists[0];
  if (!playlist) { setAppHint('music-hint', '还没有可用歌单'); return; }
  const track = item.kind === 'local'
    ? { kind: 'local', id: item.id, title: item.title, artist: item.artist, album: item.album, hasLrc: item.hasLrc }
    : {
      kind: 'online', id: item.id, title: item.title, artist: item.artist, album: item.album,
      platform: item.platform, duration: item.duration, artwork: item.artwork, url: ''
    };
  const result = await unwrap(window.buddyAPI.playlistAddTrack(playlist.id, track));
  const data = result.data || {};
  if (!result.ok || data.ok === false) {
    setAppHint('music-hint', data.message || (result.error && result.error.message) || '收藏失败');
  } else {
    setAppHint('music-hint', `已收藏到「${playlist.name}」`);
  }
  await refreshMusicPlaylists();
}

/** 音乐应用的一次性事件委托（容器级，动态列表项不逐个绑定）。 */
function bindMusicEvents() {
  const root = $('#app-music');
  if (!root) return;

  root.addEventListener('click', async (event) => {
    const target = event.target;
    const tabButton = target.closest('[data-music-tab]');
    if (tabButton) {
      musicTab = tabButton.dataset.musicTab;
      setAppHint('music-hint', '');
      renderMusicTabs();
      return;
    }
    if (target.closest('#music-back')) { navigateBack(); return; }

    if (target.closest('#music-add-dir')) {
      const result = await unwrap(window.buddyAPI.musicAddDir());
      const data = result.data || {};
      if (!result.ok) {
        setAppHint('music-hint', result.error && result.error.message ? result.error.message : '添加文件夹失败');
        return;
      }
      if (data.canceled) { setAppHint('music-hint', '已取消选择'); return; }
      if (data.ok === false) { setAppHint('music-hint', data.message || '添加文件夹失败'); return; }
      await refreshMusicLocal();
      setAppHint('music-hint', '已添加音乐文件夹');
      return;
    }
    const dirButton = target.closest('[data-dir]');
    if (dirButton) {
      const result = await unwrap(window.buddyAPI.musicRemoveDir(dirButton.dataset.dir));
      const data = result.data || {};
      if (!result.ok || data.ok === false) {
        setAppHint('music-hint', data.message || (result.error && result.error.message) || '移除目录失败');
        return;
      }
      await refreshMusicLocal();
      setAppHint('music-hint', '已移除音乐文件夹');
      return;
    }
    const playButton = target.closest('[data-music-play]');
    if (playButton) {
      const track = (musicLocal.tracks || []).find((item) => String(item.id) === playButton.dataset.musicPlay);
      await playItemNow(normalizeMusicItem(track, 'local'));
      return;
    }
    const queueButton = target.closest('[data-music-queue]');
    if (queueButton) {
      const track = (musicLocal.tracks || []).find((item) => String(item.id) === queueButton.dataset.musicQueue);
      enqueueMusicItem(normalizeMusicItem(track, 'local'));
      return;
    }
    const favButton = target.closest('[data-music-fav]');
    if (favButton) {
      const track = (musicLocal.tracks || []).find((item) => String(item.id) === favButton.dataset.musicFav);
      await favoriteTrack(normalizeMusicItem(track, 'local'));
      return;
    }

    if (target.closest('#music-search-btn')) { await searchOnline(0); return; }
    if (target.closest('#music-search-more')) {
      if (!musicSearchIsEnd) await searchOnline(musicSearchPage + 1);
      return;
    }
    const onlinePlay = target.closest('[data-music-online-play]');
    if (onlinePlay) {
      await playItemNow(normalizeMusicItem(musicSearchResults[Number(onlinePlay.dataset.musicOnlinePlay)], 'plugin'));
      return;
    }
    const onlineFav = target.closest('[data-music-online-fav]');
    if (onlineFav) {
      await favoriteTrack(normalizeMusicItem(musicSearchResults[Number(onlineFav.dataset.musicOnlineFav)], 'plugin'));
      return;
    }

    if (target.closest('#music-playlist-create')) {
      const input = $('#music-playlist-name');
      const name = input && input.value ? input.value.trim().slice(0, 30) : '';
      if (!name) { setAppHint('music-hint', '先给新歌单起个名字'); return; }
      const result = await unwrap(window.buddyAPI.playlistCreate(name));
      const data = result.data || {};
      if (!result.ok || data.ok === false) {
        setAppHint('music-hint', data.message || (result.error && result.error.message) || '新建失败');
        return;
      }
      if (input) input.value = '';
      await refreshMusicPlaylists();
      setAppHint('music-hint', `已新建歌单「${name}」`);
      return;
    }
    const removePlaylist = target.closest('[data-playlist-remove]');
    if (removePlaylist) {
      const result = await unwrap(window.buddyAPI.playlistRemove(removePlaylist.dataset.playlistRemove));
      const data = result.data || {};
      if (!result.ok || data.ok === false) {
        setAppHint('music-hint', data.message || '删除歌单失败');
        return;
      }
      await refreshMusicPlaylists();
      setAppHint('music-hint', '已删除歌单');
      return;
    }
    const playlistAll = target.closest('[data-playlist-id]');
    if (playlistAll) {
      const playlist = musicPlaylists.find((item) => item.id === playlistAll.dataset.playlistId);
      const tracks = playlist && Array.isArray(playlist.tracks) ? playlist.tracks : [];
      if (!tracks.length) { setAppHint('music-hint', '这个歌单还没有曲目'); return; }
      musicQueue = [];
      musicQueueIndex = -1;
      for (const track of tracks) {
        const item = normalizeMusicItem(track, track.kind === 'online' ? 'plugin' : 'local');
        if (item && !musicQueue.some((entry) => entry.key === item.key)) musicQueue.push(item);
      }
      if (musicQueue.length) await playMusicAt(0);
      setAppHint('music-hint', `已播放歌单「${playlist.name}」`);
      return;
    }
    const playlistTrack = target.closest('[data-playlist-track]');
    if (playlistTrack) {
      const playlist = musicPlaylists.find((item) => item.id === playlistTrack.dataset.playlistTrackPl);
      const track = playlist && Array.isArray(playlist.tracks)
        ? playlist.tracks.find((entry) => entry.key === playlistTrack.dataset.playlistTrack) : null;
      if (track) await playItemNow(normalizeMusicItem(track, track.kind === 'online' ? 'plugin' : 'local'));
      return;
    }
    const playlistTrackRemove = target.closest('[data-playlist-track-remove]');
    if (playlistTrackRemove) {
      const result = await unwrap(window.buddyAPI.playlistRemoveTrack(
        playlistTrackRemove.dataset.playlistTrackPl, playlistTrackRemove.dataset.playlistTrackRemove
      ));
      const data = result.data || {};
      if (!result.ok || data.ok === false) {
        setAppHint('music-hint', data.message || '移除曲目失败');
        return;
      }
      await refreshMusicPlaylists();
      setAppHint('music-hint', '已从歌单移除');
      return;
    }

    if (target.closest('#music-plugin-add')) {
      const result = await unwrap(window.buddyAPI.musicPluginAdd());
      const data = result.data || {};
      if (!result.ok) {
        setAppHint('music-hint', result.error && result.error.message ? result.error.message : '安装插件失败');
        return;
      }
      if (data.ok === false) { setAppHint('music-hint', data.message || '插件校验失败'); return; }
      if (!data.platform) { setAppHint('music-hint', '已取消选择'); return; }
      await refreshMusicPlugins();
      setAppHint('music-hint', `已安装音源「${data.platform}」`);
      return;
    }
    const pluginRemove = target.closest('[data-plugin-remove]');
    if (pluginRemove) {
      const result = await unwrap(window.buddyAPI.musicPluginRemove(pluginRemove.dataset.pluginRemove));
      const data = result.data || {};
      if (!result.ok || data.ok === false) {
        setAppHint('music-hint', data.message || '卸载插件失败');
        return;
      }
      await refreshMusicPlugins();
      setAppHint('music-hint', '已卸载音源插件');
      return;
    }

    if (target.closest('#music-prev')) { await playMusicDelta(-1); return; }
    if (target.closest('#music-next')) { await playMusicDelta(1); return; }
    if (target.closest('#music-toggle')) { await toggleMusicPlayback(); return; }
    if (target.closest('#music-mode')) { cycleMusicMode(); return; }
    if (target.closest('#music-lyrics-toggle')) { toggleMusicLyrics(); return; }
    if (target.closest('#music-lyrics-close')) { closeMusicLyrics(); return; }
  });

  const platformSelect = $('#music-platform');
  if (platformSelect) {
    platformSelect.addEventListener('change', (event) => {
      musicPlatform = event.target.value || '';
      musicSearchPage = 0;
      musicSearchIsEnd = true;
      musicSearchResults = [];
      renderMusicOnline();
      setAppHint('music-hint', musicPlatform ? `已切换音源：${musicPlatform}` : '未选择音源');
    });
  }
  const searchInput = $('#music-search-input');
  if (searchInput) {
    searchInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') { event.preventDefault(); searchOnline(0); }
    });
  }
  const playlistInput = $('#music-playlist-name');
  if (playlistInput) {
    playlistInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        const button = $('#music-playlist-create');
        if (button) button.click();
      }
    });
  }
  const progress = $('#music-progress');
  if (progress) {
    progress.addEventListener('input', (event) => {
      const audio = $('#music-audio');
      if (audio && Number.isFinite(audio.duration) && audio.duration > 0) {
        audio.currentTime = (Number(event.target.value) / 100) * audio.duration;
      }
    });
  }
  const volume = $('#music-volume');
  if (volume) {
    volume.addEventListener('input', (event) => {
      musicVolume = Math.max(0, Math.min(1, Number(event.target.value) || 0));
      const audio = $('#music-audio');
      if (audio) audio.volume = musicVolume;
    });
  }
  const audio = $('#music-audio');
  if (audio) {
    audio.addEventListener('timeupdate', () => { renderMusicPlayer(); highlightLyrics(); });
    audio.addEventListener('play', () => { musicPlaying = true; renderMusicPlayer(); });
    audio.addEventListener('pause', () => { musicPlaying = false; renderMusicPlayer(); });
    audio.addEventListener('ended', () => { onMusicEnded(); });
    audio.addEventListener('error', () => {
      musicPlaying = false;
      renderMusicPlayer();
      setAppHint('music-hint', '这首音频无法播放，可换一首或换平台重试');
    });
  }
}

/* ───────────────────── 壁纸 · 光栅画廊 ───────────────────── */

/* v4.0.0：Wallpaper Engine 创意工坊 —— 只读扫描 / 条目转换 / 属性适配面板 */
/** @param {object} entry 扫描服务返回的壁纸条目 @returns {object} 资源库展示形状 */
function weToLibraryItem(entry) {
  const usable = Boolean(entry && entry.usable && entry.filePath);
  return {
    id: `we-${(entry && entry.id) || 'unknown'}`,
    title: String((entry && entry.title) || 'WE 壁纸').slice(0, 60),
    category: entry && entry.mode === 'video' ? 'video' : 'html',
    tags: (Array.isArray(entry && entry.tags) ? entry.tags : []).concat(['WE 工坊']).slice(0, 8),
    mode: (entry && entry.mode) || 'video',
    path: usable ? entry.filePath : '',
    builtin: false, favorite: false, addedAt: 0,
    source: 'we', weUsable: usable, weType: (entry && entry.type) || '',
    weReason: String((entry && entry.reason) || ''),
    weProps: Array.isArray(entry && entry.properties) ? entry.properties : [],
    wePreview: String((entry && entry.previewPath) || '')
  };
}
/** 资源库 + 本次扫描到的 WE 壁纸（WE 条目只在内存，不写 localStorage）。 @returns {Array<object>} */
function allWallpaperItems() {
  return wallpaperLibrary.concat(weWallpapers.map(weToLibraryItem));
}
/** @param {string} id @returns {object|null} */
function findWallpaperItem(id) {
  return allWallpaperItems().find((entry) => entry.id === id) || null;
}
/** 扫描本机 WE 创意工坊壁纸；失败不打断界面。 @returns {Promise<void>} */
async function scanWeWallpapers(showHint = true) {
  const api = window.buddyAPI;
  if (!api || typeof api.weWallpaperScan !== 'function') return;
  const result = await unwrap(api.weWallpaperScan());
  if (!result.ok) {
    if (showHint) setAppHint('wallpaper-hint', (result.error && result.error.message) || '扫描失败');
    return;
  }
  const data = result.data || {};
  weWallpapers = Array.isArray(data.items) ? data.items : [];
  weScanned = true;
  renderWallpaperFilters();
  renderWallpaperGrid();
  if (showHint) {
    const c = data.counts || {};
    setAppHint('wallpaper-hint', `已找到 ${c.total || 0} 张 WE 壁纸：可直接用 ${c.usable || 0} 张（视频/网页），场景类 ${c.scene || 0} 张需 WE 渲染器`);
  }
}
/** 在预览浮层里渲染 WE 属性控件（color / bool / slider / combo）。 @param {object} item */
function renderWeProps(item) {
  const box = $('#wallpaper-we-props');
  if (!box) return;
  const props = (item && Array.isArray(item.weProps)) ? item.weProps : [];
  wePropsValues = {};
  if (!props.length) { box.innerHTML = ''; box.classList.add('is-hidden'); return; }
  box.classList.remove('is-hidden');
  box.innerHTML = '<b>壁纸属性 · WE 适配</b>' + props.map((p) => {
    const key = escapeHtml(p.id);
    const label = escapeHtml(p.text || p.id);
    const value = p.value == null ? '' : String(p.value);
    if (p.type === 'bool') {
      const checked = p.value === true || p.value === 1 || value === 'true' || value === '1';
      return `<label class="wp-prop"><span title="${label}">${label}</span><input type="checkbox" data-we-prop="${key}"${checked ? ' checked' : ''}></label>`;
    }
    if (p.type === 'combo') {
      const opts = (Array.isArray(p.options) ? p.options : []).map((o) =>
        `<option value="${escapeHtml(o.value)}"${String(p.value) === String(o.value) ? ' selected' : ''}>${escapeHtml(o.label)}</option>`).join('');
      return `<label class="wp-prop"><span title="${label}">${label}</span><select data-we-prop="${key}">${opts}</select></label>`;
    }
    if (p.type === 'color') {
      return `<label class="wp-prop"><span title="${label}">${label}</span><input type="text" data-we-prop="${key}" value="${escapeHtml(value)}" maxlength="64"></label>`;
    }
    const min = Number.isFinite(Number(p.min)) ? Number(p.min) : 0;
    const max = Number.isFinite(Number(p.max)) ? Number(p.max) : 100;
    const step = Number(p.step) > 0 ? Number(p.step) : 1;
    return `<label class="wp-prop"><span title="${label}">${label}</span><input type="range" data-we-prop="${key}" min="${min}" max="${max}" step="${step}" value="${escapeHtml(value || String(min))}"><i>${escapeHtml(value)}</i></label>`;
  }).join('');
  for (const p of props) wePropsValues[p.id] = p.value == null ? '' : p.value;
}

/** @returns {Array<object>} 默认资源库（仅内置天气动态壁纸，固定首位） */
function defaultWallpaperLibrary() {
  return [{
    id: 'builtin-weather', title: '内置天气动态壁纸', category: 'builtin',
    tags: ['动态', '天气', '内置'], mode: 'html', path: wallpaperBundledPath,
    builtin: true, favorite: false, addedAt: 0
  }];
}

/**
 * 单条资源库白名单归一化（脏数据丢弃，字段截断）。
 * @param {unknown} raw 原始条目
 * @returns {object|null} 合法条目
 */
function normalizeWallpaperItem(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const id = typeof raw.id === 'string' && /^[\w-]{1,64}$/.test(raw.id) ? raw.id : '';
  if (!id || typeof raw.path !== 'string') return null;
  const mode = ['off', 'html', 'video'].includes(raw.mode) ? raw.mode : 'html';
  const category = ['builtin', 'html', 'video'].includes(raw.category) ? raw.category : 'html';
  const tags = Array.isArray(raw.tags)
    ? raw.tags.filter((tag) => typeof tag === 'string' && tag.length <= 16).slice(0, 8)
    : [];
  return {
    id,
    title: typeof raw.title === 'string' && raw.title ? raw.title.slice(0, 60) : '未命名壁纸',
    category, tags, mode, path: raw.path.slice(0, 1000),
    builtin: raw.builtin === true, favorite: raw.favorite === true,
    addedAt: Number.isFinite(raw.addedAt) ? raw.addedAt : 0
  };
}

/** 读取资源库：try/catch + 白名单过滤 + 去重 + 上限 + 坏数据回落 + 内存兜底，零 IPC。 */
function loadWallpaperLibrary() {
  let raw = null;
  try {
    if (typeof localStorage !== 'undefined') raw = localStorage.getItem(WALLPAPER_LIBRARY_KEY);
  } catch { raw = null; }
  if (raw === null || raw === undefined) raw = wallpaperMemoryFallback;
  const base = defaultWallpaperLibrary();
  if (raw === null || raw === undefined) { wallpaperLibrary = base; return; }
  try {
    const parsed = JSON.parse(raw);
    const items = parsed && Array.isArray(parsed.items) ? parsed.items : null;
    if (!items) { wallpaperLibrary = base; return; }
    const seen = new Set();
    const output = [];
    for (const entry of items) {
      if (output.length >= WALLPAPER_MAX_ITEMS) break;
      const item = normalizeWallpaperItem(entry);
      if (!item || seen.has(item.id)) continue;
      seen.add(item.id);
      output.push(item);
    }
    // 内置天气条目固定首位，且路径始终取当前下发的 bundledWallpaper。
    wallpaperLibrary = [base[0]].concat(output.filter((item) => item.id !== 'builtin-weather' && !item.builtin));
  } catch {
    wallpaperLibrary = base;
  }
}

/** 持久化资源库；写入失败退内存兜底，绝不让坏数据打断 UI。 */
function saveWallpaperLibrary() {
  const raw = JSON.stringify({ version: 1, items: wallpaperLibrary });
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(WALLPAPER_LIBRARY_KEY, raw);
      return;
    }
  } catch { /* 落盘失败仍保留本次会话状态 */ }
  wallpaperMemoryFallback = raw;
}

/**
 * 进入壁纸页激活：初次生效态取 getState().settings.wallpaper（不是仅靠事件回刷），
 * 再加载渲染层资源库。
 * @returns {Promise<void>}
 */
async function activateWallpaper() {
  const result = await unwrap(window.buddyAPI.getState());
  const data = result.ok && result.data ? result.data : {};
  wallpaperBundledPath = typeof data.bundledWallpaper === 'string' ? data.bundledWallpaper : '';
  const current = data.settings && data.settings.wallpaper ? data.settings.wallpaper : { mode: 'off', path: '' };
  wallpaperActiveMode = ['off', 'html', 'video'].includes(current.mode) ? current.mode : 'off';
  wallpaperActivePath = typeof current.path === 'string' ? current.path : '';
  wallpaperActive = wallpaperActiveMode !== 'off';
  wallpaperMuted = current.muted !== false;
  wallpaperVolume = clampWallpaperVolume(current.volume, 60);
  renderWallpaperSound();
  loadWallpaperLibrary();
  renderWallpaperActive();
  renderWallpaperFilters();
  renderWallpaperGrid();
  // v4.0.0：进入壁纸页自动扫描一次本机 WE 创意工坊（只读，不阻塞界面）。
  scanWeWallpapers(false).catch(() => {});
  const search = $('#wallpaper-search');
  if (search) search.value = wallpaperQuery;
  const close = $('#wallpaper-preview');
  if (close) close.classList.add('is-hidden');
  wallpaperPreviewOpen = false;
  wallpaperPreviewId = '';
}

/** 回刷「当前生效」标签与卡片描边 / 角标（局部重绘，不调 renderAll）。 */
/** v4.1.0：音量归一化为 0-100 整数。 */
function clampWallpaperVolume(raw, fallback) {
  const num = Number(raw);
  return Number.isFinite(num) ? Math.max(0, Math.min(100, Math.round(num)))
    : (Number.isFinite(Number(fallback)) ? Number(fallback) : 60);
}

/** v4.1.0：把当前声音状态同步到壁纸页控件。 */
function renderWallpaperSound() {
  const toggle = $('#wallpaper-sound-toggle');
  if (toggle) {
    toggle.textContent = wallpaperMuted ? '取消静音' : '静音';
    toggle.disabled = wallpaperActiveMode === 'off';
  }
  const bar = $('#wallpaper-sound-bar');
  if (bar) bar.classList.toggle('is-disabled', wallpaperActiveMode === 'off');
  const slider = $('#wallpaper-sound-volume');
  if (slider) { slider.value = String(wallpaperVolume); slider.disabled = wallpaperActiveMode === 'off'; }
  const label = $('#wallpaper-sound-value');
  if (label) label.textContent = `${wallpaperVolume}%`;
}

/** v4.1.0：实时下发声音设置（不重建壁纸窗），成功后回写本地状态。 @returns {Promise<void>} */
async function setWallpaperAudio(patch) {
  const api = window.buddyAPI;
  if (!api || typeof api.wallpaperAudio !== 'function') return;
  const result = await unwrap(api.wallpaperAudio(patch));
  if (!result.ok || (result.data && result.data.ok === false)) {
    setAppHint('wallpaper-hint', '声音设置失败，请重试');
    return;
  }
  const audio = result.data || {};
  if (typeof audio.muted === 'boolean') wallpaperMuted = audio.muted;
  if (audio.volume != null) wallpaperVolume = clampWallpaperVolume(audio.volume, wallpaperVolume);
  renderWallpaperSound();
}

function renderWallpaperActive() {
  const label = $('#wallpaper-active-label');
  if (label) {
    label.dataset.mode = wallpaperActiveMode;
    const activeItem = allWallpaperItems().find((item) => wallpaperActiveMode !== 'off' && item.path === wallpaperActivePath);
    label.textContent = wallpaperActiveMode === 'off'
      ? '当前：未启用'
      : `当前：${activeItem ? activeItem.title : (pathBasename(wallpaperActivePath) || '已启用')}`;
  }
  $$('#wallpaper-grid .wallpaper-card').forEach((card) => {
    const item = findWallpaperItem(card.dataset.wallpaperId);
    const isActive = Boolean(item && wallpaperActiveMode !== 'off'
      && item.mode === wallpaperActiveMode && item.path === wallpaperActivePath);
    card.classList.toggle('is-active', isActive);
    const badge = card.querySelector('.wallpaper-badge-active');
    if (badge) badge.classList.toggle('is-hidden', !isActive);
  });
}

/** 分类 chip 高亮与计数（计数随资源库变化）。 */
function renderWallpaperFilters() {
  const all = allWallpaperItems();
  const counts = {
    all: all.length,
    html: all.filter((item) => item.category === 'html' || (item.builtin && item.mode === 'html')).length,
    video: all.filter((item) => item.category === 'video').length,
    we: all.filter((item) => item.source === 'we').length,
    favorite: wallpaperLibrary.filter((item) => item.favorite).length,
    builtin: all.filter((item) => item.builtin).length
  };
  $$('#wallpaper-filters [data-wallpaper-cat]').forEach((button) => {
    const key = button.dataset.wallpaperCat;
    button.classList.toggle('is-active', key === wallpaperCategory);
    button.textContent = `${WALLPAPER_CAT_LABELS[key] || key} ${counts[key] || 0}`;
  });
}

/** 重绘 2 列资源库网格（分类 / 收藏 / 搜索过滤，程序化占位预览，零外部素材）。 */
function renderWallpaperGrid() {
  const grid = $('#wallpaper-grid');
  const empty = $('#wallpaper-empty');
  if (!grid) return;
  const query = wallpaperQuery.trim().toLowerCase();
  const items = allWallpaperItems().filter((item) => {
    if (wallpaperCategory === 'favorite' && !item.favorite) return false;
    if (wallpaperCategory === 'builtin' && !item.builtin) return false;
    if (wallpaperCategory === 'html' && item.category !== 'html' && !(item.builtin && item.mode === 'html')) return false;
    if (wallpaperCategory === 'video' && item.category !== 'video') return false;
    if (wallpaperCategory === 'we' && item.source !== 'we') return false;
    if (query) {
      const tags = Array.isArray(item.tags) ? item.tags : [];
      const hay = `${item.title} ${tags.join(' ')}`.toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });
  if (empty) empty.classList.toggle('is-hidden', items.length > 0);
  grid.innerHTML = items.map((item) => {
    const tags = Array.isArray(item.tags) ? item.tags : [];
    const isActive = wallpaperActiveMode !== 'off' && item.mode === wallpaperActiveMode && item.path === wallpaperActivePath;
    const thumb = item.builtin
      ? '<div class="wg-sun"></div>'
      : `<span class="wg-glyph">${item.category === 'video' ? '▶' : '▤'}</span>`;
    const thumbClass = item.builtin ? 'wg-thumb-builtin' : (item.category === 'video' ? 'wg-thumb-video' : '');
    const isWe = item.source === 'we';
    const blocked = isWe && !item.weUsable;
    const weBadge = isWe
      ? `<span class="${blocked ? 'wallpaper-badge-blocked' : 'wallpaper-badge-we'}">${blocked ? '需 WE 渲染' : 'WE 工坊'}</span>`
      : '';
    const favButton = isWe ? '' : `<button class="wallpaper-fav${item.favorite ? ' is-fav' : ''}" type="button" data-wallpaper-fav="${escapeHtml(item.id)}" title="收藏">${item.favorite ? '★' : '☆'}</button>`;
    const useButton = blocked
      ? `<button class="wallpaper-use" type="button" data-wallpaper-apply="${escapeHtml(item.id)}" title="${escapeHtml(item.weReason)}">不可用</button>`
      : `<button class="wallpaper-use" type="button" data-wallpaper-apply="${escapeHtml(item.id)}">应用</button>`;
    return `<article class="wallpaper-card${isActive ? ' is-active' : ''}${blocked ? ' is-unusable' : ''}" data-wallpaper-id="${escapeHtml(item.id)}">
      <span class="wallpaper-badge-active${isActive ? '' : ' is-hidden'}">使用中</span>
      ${weBadge}
      ${favButton}
      <div class="wallpaper-thumb ${thumbClass}">${thumb}</div>
      <div class="wallpaper-card-info">
        <b title="${escapeHtml(item.title)}">${escapeHtml(item.title)}</b>
        <small>${escapeHtml(item.builtin ? '系统内置' : (isWe ? `WE · ${item.weType}` : (pathBasename(item.path) || '本地资源')))}</small>
        <div class="wallpaper-tags">${tags.map((tag) => `<span>${escapeHtml(tag)}</span>`).join('')}</div>
        ${useButton}
      </div>
    </article>`;
  }).join('');
}

/**
 * 打开详情预览浮层（P0 用程序化占位卡兜底，避免 file:// 加载导致破图）。
 * @param {string} id 资源 id
 */
function openWallpaperPreview(id) {
  const item = findWallpaperItem(id);
  const box = $('#wallpaper-preview');
  if (!item || !box) return;
  wallpaperPreviewId = id;
  wallpaperPreviewOpen = true;
  wallpaperPreviewBrightness = 1;
  wallpaperPreviewSpeed = 1;
  const previewMute = $('#wallpaper-preview-mute');
  const previewVolume = $('#wallpaper-preview-volume');
  const previewVolumeValue = $('#wallpaper-preview-volume-value');
  if (previewMute) previewMute.checked = wallpaperMuted;
  if (previewVolume) previewVolume.value = String(wallpaperVolume);
  if (previewVolumeValue) previewVolumeValue.textContent = `${wallpaperVolume}%`;
  const title = $('#wallpaper-preview-title');
  if (title) title.textContent = item.title;
  const meta = $('#wallpaper-preview-meta');
  if (meta) {
    const tagText = Array.isArray(item.tags) && item.tags.length ? item.tags.join(' / ') : '无';
    const typeText = item.source === 'we'
      ? `WE 工坊 · ${escapeHtml(item.weType)}${item.weUsable ? '（桌宠可直接播放）' : '（需 WE 渲染器，不可用）'}`
      : (item.builtin ? '内置动态壁纸' : (item.category === 'video' ? '视频壁纸' : '网页壁纸'));
    meta.innerHTML = `类型：${typeText}`
      + `<br />路径：${escapeHtml(pathBasename(item.path) || '内置资源')}`
      + `<br />标签：${escapeHtml(tagText)}`
      + '<br />预览倍率：×1.00（预览调节，不作用于桌面）';
  }
  const frame = $('#wallpaper-preview-frame');
  if (frame) {
    frame.innerHTML = item.builtin ? '<div class="wg-sun"></div>' : `<span class="wg-glyph">${item.category === 'video' ? '▶' : '▤'}</span>`;
    frame.style.filter = 'brightness(1)';
    frame.dataset.previewMode = item.category;
  }
  renderWeProps(item);
  const brightness = $('#wallpaper-brightness');
  const speed = $('#wallpaper-speed');
  if (brightness) brightness.value = '1';
  if (speed) speed.value = '1';
  box.classList.remove('is-hidden');
}

/** 关闭预览浮层（返回键浮层优先分支调用）。 */
function closeWallpaperPreview() {
  wallpaperPreviewOpen = false;
  wallpaperPreviewId = '';
  const box = $('#wallpaper-preview');
  if (box) box.classList.add('is-hidden');
}

/**
 * 应用到桌面：payload 只带 mode / path / 声音字段（v4.1.0），WE 属性另放 properties。
 * 绝不把路径拼进 query；声音优先取预览控件当前值，让"边预览边调"所见即所得。
 * @param {string} id 资源 id
 * @returns {Promise<void>}
 */
async function applyWallpaper(id, useProps = false) {
  const item = findWallpaperItem(id);
  if (!item) return;
  if (item.source === 'we' && !item.weUsable) {
    setAppHint('wallpaper-hint', item.weReason || '该壁纸需要 Wallpaper Engine 渲染器，桌宠无法直接显示');
    return;
  }
  if (item.mode !== 'off' && !item.path) {
    setAppHint('wallpaper-hint', '壁纸路径尚未就绪，请稍后重试');
    return;
  }
  const payload = { mode: item.mode, path: item.path, muted: wallpaperMuted, volume: wallpaperVolume };
  // 仅从预览浮层应用时带上当前调好的 WE 属性；普通资源库条目不带 properties。
  if (useProps && item.source === 'we' && wallpaperPreviewId === id && Object.keys(wePropsValues).length) {
    payload.properties = wePropsValues;
  }
  const result = await unwrap(window.buddyAPI.wallpaperSet(payload));
  const data = result.data || {};
  if (!result.ok || data.ok === false) {
    setAppHint('wallpaper-hint', data.message || (result.error && result.error.message) || '应用失败');
    return;
  }
  setAppHint('wallpaper-hint', `已应用「${item.title}」`);
  closeWallpaperPreview();
  // 生效态由 onWallpaperChanged 回刷，此处不重复全量重绘。
}

/** 关闭桌面壁纸（off 时 path 严格为空串，且不产生资源库条目）。 @returns {Promise<void>} */
async function turnOffWallpaper() {
  const result = await unwrap(window.buddyAPI.wallpaperSet({ mode: 'off', path: '' }));
  const data = result.data || {};
  if (!result.ok || data.ok === false) {
    setAppHint('wallpaper-hint', data.message || (result.error && result.error.message) || '关闭失败');
    return;
  }
  setAppHint('wallpaper-hint', '已关闭桌面壁纸');
}

/**
 * 经 wallpaperPick('html'|'video') 取绝对路径后入网格并持久化；取消（null）不报错。
 * @param {'html'|'video'} kind 资源类型
 * @returns {Promise<void>}
 */
async function addWallpaper(kind) {
  const result = await unwrap(window.buddyAPI.wallpaperPick(kind));
  if (!result.ok) {
    setAppHint('wallpaper-hint', result.error && result.error.message ? result.error.message : '选择文件失败');
    return;
  }
  const filePath = typeof result.data === 'string' ? result.data : '';
  if (!filePath) { setAppHint('wallpaper-hint', '已取消选择'); return; }
  const item = {
    id: `usr-${shortHash(filePath)}`, title: pathBasename(filePath) || '本地壁纸',
    category: kind, tags: [kind === 'video' ? '视频' : '动态', '我的'], mode: kind,
    path: filePath, builtin: false, favorite: false, addedAt: Date.now()
  };
  if (!wallpaperLibrary.some((entry) => entry.id === item.id)) wallpaperLibrary.push(item);
  saveWallpaperLibrary();
  renderWallpaperFilters();
  renderWallpaperGrid();
  setAppHint('wallpaper-hint', `已添加「${item.title}」`);
}

/** @param {string} id 资源 id 切换收藏态并持久化 */
function toggleWallpaperFavorite(id) {
  if (String(id).startsWith('we-')) return; // WE 扫描条目只在内存，不参与收藏与落盘
  const item = wallpaperLibrary.find((entry) => entry.id === id);
  if (!item) return;
  item.favorite = !item.favorite;
  saveWallpaperLibrary();
  renderWallpaperFilters();
  renderWallpaperGrid();
  setAppHint('wallpaper-hint', item.favorite ? '已加入我的收藏' : '已取消收藏');
}

/** onWallpaperChanged 回调：只做局部重绘，不调 renderAll()。 */
function handleWallpaperChanged(payload) {
  if (!payload || typeof payload !== 'object') return;
  wallpaperActiveMode = ['off', 'html', 'video'].includes(payload.mode) ? payload.mode : 'off';
  wallpaperActivePath = typeof payload.path === 'string' ? payload.path : '';
  wallpaperActive = payload.active !== false && wallpaperActiveMode !== 'off';
  if (payload.audio && typeof payload.audio === 'object') {
    if (typeof payload.audio.muted === 'boolean') wallpaperMuted = payload.audio.muted;
    if (payload.audio.volume != null) {
      wallpaperVolume = clampWallpaperVolume(payload.audio.volume, wallpaperVolume);
    }
  }
  renderWallpaperActive();
  renderWallpaperSound();
  renderWallpaperGrid();
}

/** 壁纸应用的一次性事件委托。 */
function bindWallpaperEvents() {
  const root = $('#app-wallpaper');
  if (!root) return;

  root.addEventListener('click', async (event) => {
    const target = event.target;
    if (target.closest('#wallpaper-back')) { navigateBack(); return; }
    const catButton = target.closest('[data-wallpaper-cat]');
    if (catButton) {
      wallpaperCategory = catButton.dataset.wallpaperCat;
      setAppHint('wallpaper-hint', '');
      renderWallpaperFilters();
      renderWallpaperGrid();
      return;
    }
    const favButton = target.closest('[data-wallpaper-fav]');
    if (favButton) { toggleWallpaperFavorite(favButton.dataset.wallpaperFav); return; }
    const applyButton = target.closest('[data-wallpaper-apply]');
    if (applyButton) { await applyWallpaper(applyButton.dataset.wallpaperApply); return; }
    const card = target.closest('.wallpaper-card');
    if (card) { openWallpaperPreview(card.dataset.wallpaperId); return; }
    if (target.closest('#wallpaper-preview-close')) { closeWallpaperPreview(); return; }
    if (target.closest('#wallpaper-apply')) {
      if (wallpaperPreviewId) await applyWallpaper(wallpaperPreviewId, true);
      return;
    }
    if (target.closest('#wallpaper-scan-we')) { await scanWeWallpapers(true); return; }
    if (target.closest('#wallpaper-add-html')) { await addWallpaper('html'); return; }
    if (target.closest('#wallpaper-add-video')) { await addWallpaper('video'); return; }
    if (target.closest('#wallpaper-off')) { await turnOffWallpaper(); return; }
  });

  // v4.0.0：WE 属性控件（范围 / 复选 / 下拉 / 颜色）统一委托，实时记录当前值。
  const syncWeProp = (event) => {
    const el = event.target;
    const key = el && el.dataset ? el.dataset.weProp : '';
    if (!key) return;
    let value;
    if (el.type === 'checkbox') value = el.checked;
    else if (el.type === 'range') value = Number(el.value);
    else value = String(el.value || '');
    wePropsValues[key] = value;
    if (el.type === 'range') {
      const out = el.parentElement ? el.parentElement.querySelector('i') : null;
      if (out) out.textContent = String(value);
    }
  };
  root.addEventListener('input', syncWeProp);
  root.addEventListener('change', syncWeProp);

  const search = $('#wallpaper-search');
  if (search) {
    search.addEventListener('input', (event) => {
      wallpaperQuery = String(event.target.value || '').slice(0, 40);
      renderWallpaperGrid();
    });
  }
  const brightness = $('#wallpaper-brightness');
  if (brightness) {
    brightness.addEventListener('input', (event) => {
      wallpaperPreviewBrightness = Math.max(0.3, Math.min(2, Number(event.target.value) || 1));
      const frame = $('#wallpaper-preview-frame');
      if (frame) frame.style.filter = `brightness(${wallpaperPreviewBrightness})`;
      setAppHint('wallpaper-hint', '预览调节，不作用于桌面');
    });
  }
  const speed = $('#wallpaper-speed');
  if (speed) {
    speed.addEventListener('input', (event) => {
      wallpaperPreviewSpeed = Math.max(0.25, Math.min(4, Number(event.target.value) || 1));
      const frame = $('#wallpaper-preview-frame');
      const video = frame ? frame.querySelector('video') : null;
      if (video) video.playbackRate = wallpaperPreviewSpeed;
      const meta = $('#wallpaper-preview-meta');
      if (meta) {
        meta.innerHTML = meta.innerHTML.replace(/预览倍率：×[\d.]+/, `预览倍率：×${wallpaperPreviewSpeed.toFixed(2)}`);
      }
      setAppHint('wallpaper-hint', '预览调节，不作用于桌面');
    });
  }

  // v4.1.0：预览浮层声音控件（应用于桌面时随 payload 一起下发）
  const previewMute = $('#wallpaper-preview-mute');
  if (previewMute) {
    previewMute.addEventListener('change', (event) => {
      wallpaperMuted = Boolean(event.target.checked);
      setAppHint('wallpaper-hint', '声音设置将在应用到桌面后生效');
    });
  }
  const previewVolume = $('#wallpaper-preview-volume');
  if (previewVolume) {
    previewVolume.addEventListener('input', (event) => {
      wallpaperVolume = clampWallpaperVolume(event.target.value, 60);
      const value = $('#wallpaper-preview-volume-value');
      if (value) value.textContent = `${wallpaperVolume}%`;
      setAppHint('wallpaper-hint', '声音设置将在应用到桌面后生效');
    });
  }

  // v4.1.0：资源库页快捷声音控制（实时下发到当前壁纸窗，不重建）
  const soundToggle = $('#wallpaper-sound-toggle');
  if (soundToggle) {
    soundToggle.addEventListener('click', () => { setWallpaperAudio({ muted: !wallpaperMuted }); });
  }
  const soundVolume = $('#wallpaper-sound-volume');
  if (soundVolume) {
    soundVolume.addEventListener('input', (event) => {
      wallpaperVolume = clampWallpaperVolume(event.target.value, 60);
      const value = $('#wallpaper-sound-value');
      if (value) value.textContent = `${wallpaperVolume}%`;
    });
    soundVolume.addEventListener('change', () => { setWallpaperAudio({ volume: wallpaperVolume }); });
  }
}

/* ── v2.2.0 音乐应用结束 ── */
/* ───────────────────── 角色 · 全息档案 ───────────────────── */

/** 自定义角色样式预设（循环切换，零外部素材）。 */
const ROLE_STYLE_PRESETS = Object.freeze([
  Object.freeze({ label: '标准', style: Object.freeze({ scale: 1, rotate: 0, opacity: 1, flipX: false }) }),
  Object.freeze({ label: '放大', style: Object.freeze({ scale: 1.15, rotate: 0, opacity: 1, flipX: false }) }),
  Object.freeze({ label: '缩小', style: Object.freeze({ scale: 0.9, rotate: 0, opacity: 1, flipX: false }) })
]);
let roleStyleIndex = 0;

/** @returns {string} 当前选中的自定义角色 UUID（内置立绘返回空串） */
function selectedCustomRoleId() {
  return ROLE_UUID_RE.test(roleSelectedId) ? roleSelectedId : '';
}

/**
 * 进入角色页激活：Promise.all 拉 roleProgress() / roleList() / getState()。
 * 陪伴区只读 currentState，不在此处重复请求。
 * @returns {Promise<void>}
 */
async function activateRole() {
  const [progressResult, listResult, stateResult] = await Promise.all([
    unwrap(window.buddyAPI.roleProgress()),
    unwrap(window.buddyAPI.roleList()),
    unwrap(window.buddyAPI.getState())
  ]);
  roleProfile = progressResult.ok && progressResult.data ? progressResult.data : null;
  roleListCache = listResult.ok && Array.isArray(listResult.data) ? listResult.data : [];
  const data = stateResult.ok && stateResult.data ? stateResult.data : {};
  const appearance = data.settings && data.settings.appearance ? data.settings.appearance : {};
  roleSkin = typeof appearance.skin === 'string' && appearance.skin ? appearance.skin : 'rich-cat';
  roleSelectedId = roleSkin.startsWith('user:') ? roleSkin.slice(5) : '';
  renderRoleHolo();
  renderRoleHud();
  drawRoleRadar();
  renderRoleSkins();
  renderRoleGrowth();
  renderRoleCompanion();
  renderRoleTabs();
  const dossier = $('#role-dossier-id');
  if (dossier) dossier.textContent = `DOSSIER / ${roleProfile && roleProfile.id ? roleProfile.id : roleSkin}`;
  const name = $('#role-dossier-name');
  if (name) name.textContent = typeof data.currentPetName === 'string' && data.currentPetName
    ? data.currentPetName : 'Buddy';
}

/** 全息立绘舱：内置 / 自定义按各自只读协议拼 URL，加载失败回落 🐣。 */
function renderRoleHolo() {
  const img = $('#role-holo-img');
  const fallback = $('#role-holo-fallback');
  if (!img) return;
  const src = roleSkin.startsWith('user:')
    ? `buddy://userdata/user-roles/${roleSkin.slice(5)}.png`
    : `buddy://app/pet/skins/${roleSkin}.png`;
  img.onerror = () => { img.classList.add('is-hidden'); if (fallback) fallback.classList.remove('is-hidden'); };
  img.onload = () => { img.classList.remove('is-hidden'); if (fallback) fallback.classList.add('is-hidden'); };
  if (img.getAttribute('src') !== src) img.setAttribute('src', src);
}

/** 身份与属性 HUD：一律按 roleProgress() 的 get() 嵌套视图取数。 */
function renderRoleHud() {
  const profile = roleProfile;
  const level = profile ? Number(profile.level) || 1 : 1;
  const exp = profile ? Number(profile.exp) || 0 : 0;
  const expToNext = profile && Number(profile.expToNext) > 0 ? Number(profile.expToNext) : level * 100;
  const points = profile ? Number(profile.points) || 0 : 0;
  const levelNode = $('#role-dossier-level');
  const pointsNode = $('#role-dossier-points');
  const expText = $('#role-dossier-exp-text');
  const expBar = $('#role-dossier-exp-bar');
  if (levelNode) levelNode.textContent = `Lv.${level}`;
  if (pointsNode) pointsNode.textContent = `属性点 ${points}`;
  if (expText) expText.textContent = `EXP ${exp} / ${expToNext}`;
  if (expBar) expBar.style.width = `${Math.max(0, Math.min(100, Math.round((exp / expToNext) * 100)))}%`;
  const dossier = $('#role-dossier-id');
  if (dossier) dossier.textContent = `DOSSIER / ${profile && profile.id ? profile.id : roleSkin}`;
}

/**
 * 纯 SVG 四维雷达：θ_i = -90° + i*90°（上 / 右 / 下 / 左），
 * norm = max(10, 四维)，r_i = R_MIN + (R - R_MIN) * clamp(attr/norm, 0, 1)。
 * 只更新 <polygon points>，不重建整个 SVG。
 */
function drawRoleRadar() {
  const poly = $('#role-radar-poly');
  if (!poly) return;
  const attrs = roleProfile && roleProfile.attrs ? roleProfile.attrs : {};
  const values = ROLE_ATTRS.map(([key]) => Number(attrs[key]) || 0);
  const norm = Math.max(10, ...values);
  const cx = 100;
  const cy = 100;
  const radius = 80;
  const minRadius = 8;
  const points = values.map((value, index) => {
    const angle = (-90 + index * 90) * Math.PI / 180;
    const r = minRadius + (radius - minRadius) * Math.max(0, Math.min(1, value / norm));
    return `${(cx + r * Math.cos(angle)).toFixed(1)},${(cy + r * Math.sin(angle)).toFixed(1)}`;
  });
  poly.setAttribute('points', points.join(' '));
}

/** 形象墙：内置立绘 + 自定义角色（roleList 不含图片 URL，按只读协议拼）。 */
function renderRoleSkins() {
  const builtin = $('#role-skin-builtin');
  if (builtin) {
    builtin.innerHTML = IMAGE_SKINS.map((skin) => `
      <div class="role-skin-tile${roleSkin === skin ? ' is-current' : ''}" data-role-id="${escapeHtml(skin)}" title="${escapeHtml(ROLE_BUILTIN_NAMES[skin] || skin)}">
        <img alt="" draggable="false" src="buddy://app/pet/skins/${escapeHtml(skin)}.png" />
        <small>${escapeHtml(ROLE_BUILTIN_NAMES[skin] || skin)}</small>
      </div>`).join('');
  }
  const custom = $('#role-skin-custom');
  if (custom) {
    custom.innerHTML = roleListCache.length
      ? roleListCache.map((role) => `<div class="role-skin-tile${roleSkin === `user:${role.id}` ? ' is-current' : ''}" data-role-id="${escapeHtml(role.id)}" title="${escapeHtml(role.name || '自定义角色')}">
          <img alt="" draggable="false" src="buddy://userdata/user-roles/${escapeHtml(role.id)}.png" />
          <small>${escapeHtml(role.name || '自定义')}</small>
        </div>`).join('')
      : '<p class="role-pane-title">还没有自定义角色，点「＋ 上传」导入 PNG / JPG / WEBP。</p>';
  }
  syncRoleSkinActions();
}

/** 内置立绘禁用改名 / 删除 / 样式（主进程要求 id 必须是 UUID）。 */
function syncRoleSkinActions() {
  const enabled = Boolean(selectedCustomRoleId());
  for (const id of ['role-rename', 'role-remove', 'role-style']) {
    const button = $(`#${id}`);
    if (button) button.disabled = !enabled;
  }
}

/** 养成页：签到（当日幂等）+ 三项每日任务状态。 */
function renderRoleGrowth() {
  const profile = roleProfile;
  const checkin = profile && profile.checkin
    ? profile.checkin : { lastCheckin: '', streak: 0, total: 0, checkedToday: false };
  const button = $('#role-growth-checkin');
  if (button) {
    button.disabled = Boolean(checkin.checkedToday);
    button.textContent = checkin.checkedToday ? '今日已签到' : '每日签到';
  }
  const streak = $('#role-growth-streak');
  if (streak) streak.textContent = `连签 ${Number(checkin.streak) || 0} 天 · 累计 ${Number(checkin.total) || 0} 次`;
  const tasks = profile && Array.isArray(profile.tasks) ? profile.tasks : [];
  const box = $('#role-tasks');
  if (box) {
    box.innerHTML = tasks.map((task) => `
      <div class="role-task${task.done ? ' is-done' : ''}">
        <b>${escapeHtml(ROLE_TASK_LABELS[task.id] || task.id)}</b>
        <small>+${Number(task.reward) || 0} EXP</small>
        <button type="button" data-role-task="${escapeHtml(task.id)}" ${task.done ? 'disabled' : ''}>${task.done ? '已完成' : '完成'}</button>
      </div>`).join('');
  }
}

/**
 * 陪伴区：复用 companionAction('state') 缓存的同一份 currentState
 * （与应用商城角色卡完全同源），不另拉数据；state 为空时兜底 act('state')。
 */
function renderRoleCompanion() {
  const state = currentState;
  const levelName = state && state.level ? state.level.name : '初识';
  const progress = state && state.level && Number.isFinite(state.level.progress) ? state.level.progress : 0;
  const affection = state && Number.isFinite(state.affection) ? state.affection : 0;
  const percent = Math.max(0, Math.min(100, Math.round(progress * 100)));
  const level = $('#role-companion-level');
  if (level) level.textContent = `${levelName} · 好感 ${affection}`;
  const ring = $('#role-companion-ring');
  if (ring) {
    ring.style.background = `linear-gradient(90deg, #4de2ff ${percent}%, rgba(77,226,255,.12) ${percent}%)`;
    const label = ring.querySelector('span');
    if (label) label.textContent = `${percent}%`;
  }
  const items = state && Array.isArray(state.items) ? state.items : [];
  const itemsNode = $('#role-companion-items');
  if (itemsNode) {
    itemsNode.textContent = items.length
      ? `纪念物 ${items.length} 件：${items.slice(0, 4).map((item) => item.name).join(' / ')}`
      : '还没有纪念物，签到或赠送可以获得';
  }
  const history = state && Array.isArray(state.history) ? state.history : [];
  const historyNode = $('#role-companion-history');
  if (historyNode) {
    historyNode.textContent = history.length
      ? `最近：${history.slice(0, 3).map((entry) => entry.text).join(' · ')}`
      : '暂无互动记录';
  }
}

/** 三分页切换（形象 / 养成 / 陪伴）。 */
function renderRoleTabs() {
  $$('#role-tabs [data-role-tab]').forEach((button) => {
    button.classList.toggle('is-active', button.dataset.roleTab === roleTab);
  });
  for (const tab of ['skin', 'growth', 'companion']) {
    const pane = $(`#role-pane-${tab}`);
    if (pane) pane.classList.toggle('is-hidden', tab !== roleTab);
  }
}

/**
 * 加点：roleAllocate(attr) 返回 get() 视图（无 ok 字段），只看外层 unwrap().ok。
 * @param {string} attr 属性键
 * @returns {Promise<void>}
 */
async function allocateRoleAttr(attr) {
  if (!ROLE_ATTRS.some(([key]) => key === attr)) return;
  const result = await unwrap(window.buddyAPI.roleAllocate(attr));
  if (!result.ok || !result.data) {
    setAppHint('role-hint', `加点失败：${result.error && result.error.message ? result.error.message : '请重试'}`);
    return;
  }
  roleProfile = result.data;
  drawRoleRadar();
  renderRoleHud();
  const row = ROLE_ATTRS.find(([key]) => key === attr);
  setAppHint('role-hint', `${row ? row[1] : attr} +1`);
}

/** 签到：service 自带 ok，二次判 data.ok，用 data.profile 刷新。 @returns {Promise<void>} */
async function checkinRole() {
  const result = await unwrap(window.buddyAPI.roleCheckin());
  const data = result.data || {};
  if (!result.ok || data.ok === false) {
    setAppHint('role-hint', data.message || (result.error && result.error.message) || '签到失败');
    return;
  }
  if (data.profile) roleProfile = data.profile;
  renderRoleHud();
  drawRoleRadar();
  renderRoleGrowth();
  setAppHint('role-hint', data.already ? '今天已经签到过啦' : '签到成功，经验 +20');
  if (!data.already) {
    await act('state');
    renderRoleCompanion();
  }
}

/** 每日任务：二次判 data.ok，用 data.profile 刷新。 @returns {Promise<void>} */
async function completeRoleTask(taskId) {
  const result = await unwrap(window.buddyAPI.roleTaskDone(taskId));
  const data = result.data || {};
  if (!result.ok || data.ok === false) {
    setAppHint('role-hint', data.message || (result.error && result.error.message) || '任务失败');
    return;
  }
  if (data.profile) roleProfile = data.profile;
  renderRoleHud();
  drawRoleRadar();
  renderRoleGrowth();
  setAppHint('role-hint', data.already ? '这个任务今天已完成' : '任务完成，经验已到账');
  if (!data.already) {
    await act('state');
    renderRoleCompanion();
  }
}

/**
 * 应用形象：setAppearance 的 type 必填；自定义角色传 skin:'user:<uuid>'。
 * @param {string} id 形象 id（内置皮肤名或 UUID）
 * @returns {Promise<void>}
 */
async function applyRoleSkin(id) {
  const skin = IMAGE_SKINS.includes(id) ? id : `user:${id}`;
  const result = await unwrap(window.buddyAPI.setAppearance({
    type: '2d', skin, model: '', style3d: DEFAULT_STYLE3D
  }));
  if (!result.ok) {
    setAppHint('role-hint', `切换失败：${result.error && result.error.message ? result.error.message : '请重试'}`);
    return;
  }
  roleSkin = skin;
  roleSelectedId = id;
  await refreshPetIdentity();
  renderRoleHolo();
  renderRoleSkins();
  setAppHint('role-hint', '形象已切换');
}

/** 刷新自定义角色列表。 @returns {Promise<void>} */
async function refreshRoleList() {
  const result = await unwrap(window.buddyAPI.roleList());
  if (result.ok && Array.isArray(result.data)) roleListCache = result.data;
  renderRoleSkins();
}

/**
 * 上传 / 抠图回传的落库入口：roleAdd({ dataUrl, name, source, previousSkin })。
 * @param {string} dataUrl PNG/JPG/WEBP base64
 * @param {string} name 展示名
 * @returns {Promise<void>}
 */
async function addRoleFromDataUrl(dataUrl, name) {
  const previousSkin = IMAGE_SKINS.includes(roleSkin) ? roleSkin : 'rich-cat';
  const result = await unwrap(window.buddyAPI.roleAdd({
    dataUrl, name: String(name || '自定义角色').slice(0, 30), source: 'original', previousSkin
  }));
  const data = result.data || {};
  if (!result.ok || data.ok === false) {
    setAppHint('role-hint', data.message || (result.error && result.error.message) || '上传失败');
    return;
  }
  await refreshRoleList();
  setAppHint('role-hint', '已添加自定义角色，点形象墙即可应用');
}

/** FileReader 读原图：按 roleFileIntent 分流「上传」与「抠图工作台」。 */
function handleRoleFile(file) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    const dataUrl = typeof reader.result === 'string' ? reader.result : '';
    if (!dataUrl) { setAppHint('role-hint', '读取图片失败'); return; }
    if (roleFileIntent === 'editor') {
      unwrap(window.buddyAPI.roleEditorOpen(dataUrl)).then((result) => {
        setAppHint('role-hint', result.ok ? '抠图工作台已打开，保存后自动回传' : '打开抠图工作台失败');
      });
    } else {
      addRoleFromDataUrl(dataUrl, file.name.replace(/\.[^.]+$/, '') || '自定义角色');
    }
  };
  reader.onerror = () => setAppHint('role-hint', '读取图片失败');
  reader.readAsDataURL(file);
}

/** 改名（仅自定义角色，系统输入框由用户主动触发）。 @returns {Promise<void>} */
async function renameSelectedRole() {
  const id = selectedCustomRoleId();
  if (!id) { setAppHint('role-hint', '内置立绘不支持改名'); return; }
  const role = roleListCache.find((entry) => entry.id === id);
  // v3.8.2：与快捷方式重命名共用页面内输入层，不再依赖 window.prompt。
  openRenameInput(`role:${id}`, role && role.name ? role.name : '', '输入新的角色名称（最多 30 字）', 30);
}

/** 删除（仅自定义角色；删除当前形象时主进程自动回落内置立绘）。 @returns {Promise<void>} */
async function removeSelectedRole() {
  const id = selectedCustomRoleId();
  if (!id) { setAppHint('role-hint', '内置立绘不支持删除'); return; }
  const result = await unwrap(window.buddyAPI.roleRemove(id));
  const data = result.data || {};
  if (!result.ok || data.ok === false) {
    setAppHint('role-hint', data.message || (result.error && result.error.message) || '删除失败');
    return;
  }
  await refreshPetIdentity();
  roleSkin = petAppearance && typeof petAppearance.skin === 'string' ? petAppearance.skin : 'rich-cat';
  roleSelectedId = '';
  renderRoleHolo();
  await refreshRoleList();
  setAppHint('role-hint', '已删除自定义角色');
}

/** 样式（仅自定义角色，循环切换预设，主进程白名单归一化）。 @returns {Promise<void>} */
async function styleSelectedRole() {
  const id = selectedCustomRoleId();
  if (!id) { setAppHint('role-hint', '内置立绘不支持样式编辑'); return; }
  roleStyleIndex = (roleStyleIndex + 1) % ROLE_STYLE_PRESETS.length;
  const preset = ROLE_STYLE_PRESETS[roleStyleIndex];
  const result = await unwrap(window.buddyAPI.roleStyleSet(id, { ...preset.style }));
  const data = result.data || {};
  if (!result.ok || data.ok === false) {
    setAppHint('role-hint', data.message || (result.error && result.error.message) || '样式设置失败');
    return;
  }
  await refreshRoleList();
  setAppHint('role-hint', `样式已切换为「${preset.label}」`);
}

/** onAppearanceChanged 回调：换形象后即时刷新立绘舱与形象墙。 */
async function handleAppearanceChanged() {
  await refreshPetIdentity();
  roleSkin = petAppearance && typeof petAppearance.skin === 'string' ? petAppearance.skin : 'rich-cat';
  renderRoleHolo();
  renderRoleSkins();
  const name = $('#role-dossier-name');
  if (name) name.textContent = petName;
}

/** onRoleEditorResult 回调：抠图产物 PNG dataURL 回传后落库（兼容多种 payload 形状）。 */
function handleRoleEditorResult(payload) {
  const dataUrl = payload && typeof payload === 'object'
    ? String(payload.dataUrl || payload.result || payload.png || '')
    : (typeof payload === 'string' ? payload : '');
  if (!/^data:image\/(png|jpeg|webp);base64,/.test(dataUrl)) return;
  addRoleFromDataUrl(dataUrl, '抠图角色');
}

/** 角色应用的一次性事件委托。 */
function bindRoleEvents() {
  const root = $('#app-role');
  if (!root) return;

  root.addEventListener('click', async (event) => {
    const target = event.target;
    if (target.closest('#role-dossier-back')) { navigateBack(); return; }
    const tabButton = target.closest('[data-role-tab]');
    if (tabButton) {
      roleTab = tabButton.dataset.roleTab;
      setAppHint('role-hint', '');
      renderRoleTabs();
      return;
    }
    const attrButton = target.closest('[data-role-attr]');
    if (attrButton) { await allocateRoleAttr(attrButton.dataset.roleAttr); return; }
    const tile = target.closest('[data-role-id]');
    if (tile) { roleSelectedId = tile.dataset.roleId; await applyRoleSkin(roleSelectedId); return; }
    const taskButton = target.closest('[data-role-task]');
    if (taskButton) { await completeRoleTask(taskButton.dataset.roleTask); return; }
    if (target.closest('#role-growth-checkin')) { await checkinRole(); return; }
    if (target.closest('#role-add')) {
      roleFileIntent = 'upload';
      const file = $('#role-file');
      if (file) { file.value = ''; file.click(); }
      return;
    }
    if (target.closest('#role-editor')) {
      roleFileIntent = 'editor';
      const file = $('#role-file');
      if (file) { file.value = ''; file.click(); }
      return;
    }
    if (target.closest('#role-rename')) { await renameSelectedRole(); return; }
    if (target.closest('#role-remove')) { await removeSelectedRole(); return; }
    if (target.closest('#role-style')) { await styleSelectedRole(); return; }
  });

  const file = $('#role-file');
  if (file) {
    file.addEventListener('change', (event) => {
      const picked = event.target.files && event.target.files[0];
      if (picked) handleRoleFile(picked);
      event.target.value = '';
    });
  }
}

/* ── v2.2.0 壁纸应用结束 ── */
/* ── v2.2.0 角色应用结束 ── */

/* ───────────────────── v2.3.0：Buddy 控制台 ───────────────────── */

/** 同步显隐按钮、状态徽标与安全提示；快捷键占用状态由主进程托盘菜单如实展示。 */
function renderConsoleToggle() {
  const glyph = $('#console-toggle-glyph');
  if (glyph) glyph.textContent = petVisible ? '◉' : '◌';
  const label = $('#console-toggle-label');
  if (label) label.textContent = petVisible ? '隐藏 Buddy' : '显示 Buddy';
  const button = $('.console-toggle');
  if (button) {
    button.setAttribute('aria-pressed', petVisible ? 'true' : 'false');
    button.setAttribute('aria-label', petVisible ? '隐藏 Buddy 到系统托盘' : '从系统托盘显示 Buddy');
  }
  const badge = $('#console-state-badge');
  if (badge) badge.textContent = petVisible ? '已显示' : '已隐藏';
  const tip = $('#console-visibility-tip');
  if (tip) {
    tip.textContent = petVisible
      ? '点一下把桌宠收进托盘；不会退出软件，也不会中断音乐、下载或提醒。'
      : 'Buddy 已安全收进托盘。点上方按钮、双击托盘图标或按显隐快捷键即可恢复。';
  }
}

/**
 * 进入 Buddy 控制台：读取当前生效的全局快捷键并点亮显隐按钮。
 * @returns {Promise<void>}
 */
async function activateConsole() {
  renderConsoleToggle();
  const result = await unwrap(window.buddyAPI.settingsGet());
  const settings = result.ok && result.data ? result.data : {};
  const raw = settings.general && settings.general.toggleHotkey;
  consoleHotkey = typeof raw === 'string' && raw.trim() ? raw.trim() : 'Alt+B';
  const active = $('#console-active-key');
  if (active) active.textContent = consoleHotkey;
  const input = $('#console-hotkey-input');
  if (input) input.value = consoleHotkey;
  const quickbar = $('#console-hide-quickbar');
  if (quickbar) quickbar.checked = Boolean(settings.general && settings.general.hideQuickBar);
  const quickbarState = $('#console-quickbar-state');
  if (quickbarState) quickbarState.textContent = quickbar && quickbar.checked ? '已隐藏' : '显示中';
  const fileInteraction = $('#console-file-interaction');
  if (fileInteraction) fileInteraction.checked = settings.general && settings.general.fileInteractionEnabled !== false;
  const fileInteractionState = $('#console-file-interaction-state');
  if (fileInteractionState) fileInteractionState.textContent = fileInteraction && fileInteraction.checked ? '已启用' : '已停用';
  const classicMenu = $('#console-classic-menu');
  if (classicMenu) classicMenu.checked = !settings.general || settings.general.classicMenuEnabled !== false;
  renderConsoleToggle();
}

/** 保存桌宠三快捷入口显隐，主进程通过既有外观广播即时同步桌宠窗。 */
async function saveConsoleQuickBar() {
  const checkbox = $('#console-hide-quickbar');
  if (!checkbox) return;
  const hidden = checkbox.checked;
  const result = await unwrap(window.buddyAPI.settingsSet({ general: { hideQuickBar: hidden } }));
  if (!result.ok) { toast(`保存失败：${result.error.message}`); return; }
  const label = $('#console-quickbar-state');
  if (label) label.textContent = hidden ? '已隐藏' : '显示中';
  toast(hidden ? '已隐藏桌宠底部三个快捷入口' : '已恢复桌宠底部三个快捷入口');
}

/** 保存桌面文件互动开关，主进程同步更新每用户右键菜单。 */
async function saveConsoleFileInteraction() {
  const checkbox = $('#console-file-interaction');
  if (!checkbox) return;
  const enabled = checkbox.checked;
  const result = await unwrap(window.buddyAPI.settingsSet({ general: { fileInteractionEnabled: enabled } }));
  if (!result.ok) { toast(`保存失败：${result.error.message}`); return; }
  const label = $('#console-file-interaction-state');
  if (label) label.textContent = enabled ? '已启用' : '已停用';
  toast(enabled ? '已启用桌面文件互动' : '已停用桌面文件互动');
}

/** 保存 Windows 11 经典右键菜单开关；重启资源管理器后生效。 */
async function saveConsoleClassicMenu() {
  const checkbox = $('#console-classic-menu');
  if (!checkbox) return;
  const enabled = checkbox.checked;
  const result = await unwrap(window.buddyAPI.settingsSet({ general: { classicMenuEnabled: enabled } }));
  if (!result.ok) { toast(`保存失败：${result.error.message}`); return; }
  toast(enabled ? '已开启经典右键菜单，重启资源管理器后生效' : '已恢复 Windows 11 新式右键菜单');
}

/**
 * 切换桌宠窗显隐（陪伴窗本身不受影响），按主进程回带的 visible 回显。
 * @returns {Promise<void>}
 */
async function toggleConsolePet() {
  const result = await unwrap(window.buddyAPI.petToggle());
  if (!result.ok) { toast(`切换失败：${result.error.message}`); return; }
  petVisible = Boolean(result.data && result.data.visible);
  renderConsoleToggle();
  toast(petVisible ? 'Buddy 已显示' : 'Buddy 已隐藏，点托盘图标或快捷键叫回来');
}

/**
 * 保存自定义全局快捷键。主进程会校验合法性（非法值回落 Alt+B）并热重注册，
 * 因此保存成功后重新 settingsGet() 读取真实生效值，绝不直接显示用户输入。
 * @returns {Promise<void>}
 */
async function saveConsoleHotkey() {
  const input = $('#console-hotkey-input');
  if (!input) return;
  const value = String(input.value || '').trim();
  if (!value) { toast('请先填写快捷键，例如 Alt+B'); input.focus(); return; }
  const result = await unwrap(window.buddyAPI.settingsSet({ general: { toggleHotkey: value } }));
  if (!result.ok) { toast(`保存失败：${result.error.message}`); return; }
  const fresh = await unwrap(window.buddyAPI.settingsGet());
  const settings = fresh.ok && fresh.data ? fresh.data : {};
  const raw = settings.general && settings.general.toggleHotkey;
  consoleHotkey = typeof raw === 'string' && raw.trim() ? raw.trim() : 'Alt+B';
  const active = $('#console-active-key');
  if (active) active.textContent = consoleHotkey;
  input.value = consoleHotkey;
  renderConsoleToggle();
  toast('快捷键已保存：' + consoleHotkey);
}

/* ───────────────────── v2.3.0：使用说明 ───────────────────── */

/** 四个系统应用没有 desc，使用说明为其补一份本地中文说明（其余 10 项直接用 app.desc）。 */
const GUIDE_SYSTEM_DESC = Object.freeze({
  chat: '与 Buddy 在手机窗口内直接聊天，支持快捷短语、表情与文件，会话只驻留内存、不落盘。',
  todo: '在手机内记录待办、设置提醒时间与分类，勾选完成；数据只保存在本机。',
  store: '应用商城：查看等级好感度、获取或重新下载软件、切换外观配色。',
  settings: '手机内设置：主题调色、桌宠形象、索引目录、AI 与网络等本机选项。'
});

/** @param {object} app 应用目录项 @returns {string} 打开方式文案 */
function guideOpenMode(app) {
  if (app.kind === 'app') return '手机内全屏';
  if (app.kind === 'store') return '应用商城';
  return '独立窗口';
}

/**
 * 渲染 14 张使用说明卡（可按名称 / 说明过滤），所有动态文本经 escapeHtml。
 * @param {string} [query] 搜索词
 */
function renderGuide(query = '') {
  guideQuery = String(query || '');
  const list = $('#guide-list');
  if (!list) return;
  const apps = currentState && currentState.phone && Array.isArray(currentState.phone.apps)
    ? currentState.phone.apps : [];
  const needle = guideQuery.trim().toLowerCase();
  const shown = apps.filter((app) => {
    if (!needle) return true;
    const desc = typeof app.desc === 'string' && app.desc ? app.desc : (GUIDE_SYSTEM_DESC[app.id] || '');
    return `${app.name} ${desc}`.toLowerCase().includes(needle);
  });
  guideItems = shown.map((app) => String(app.name));
  if (!shown.length) {
    list.innerHTML = '<p class="guide-empty">没有匹配的软件</p>';
    return;
  }
  list.innerHTML = shown.map((app, index) => {
    const desc = typeof app.desc === 'string' && app.desc ? app.desc : (GUIDE_SYSTEM_DESC[app.id] || '');
    const mode = guideOpenMode(app);
    const system = app.system ? ' · 系统自带' : '';
    return `<div class="guide-item">
      <span class="guide-item-icon" style="background:${escapeHtml(app.color)}">${escapeHtml(app.glyph)}</span>
      <div class="guide-item-body">
        <b>${escapeHtml(app.name)}</b>
        <p>${escapeHtml(desc)}</p>
        <small>打开方式：${escapeHtml(mode)}${escapeHtml(system)}</small>
      </div>
      <span class="guide-item-index">${String(index + 1).padStart(2, '0')}</span>
    </div>`;
  }).join('');
}

/**
 * 成就页只读渲染：地牢 17 项 + 雷霆战机 9 项，数据源全部来自主进程聚合。
 * 这里不做任何解锁判定、不写任何存档（三条红线）。
 * @returns {void}
 */
function renderAchievements() {
  const list = $('#achv-list');
  if (!list) return;
  for (const tab of $$('.achv-tab')) {
    const active = tab.dataset.achvTab === achievementTab;
    tab.classList.toggle('is-active', active);
    tab.setAttribute('aria-selected', active ? 'true' : 'false');
  }
  const data = currentAchievements || {};
  const isGame = achievementTab === 'game';
  const group = isGame ? (data.game || null) : (data.dungeon || null);
  const definitions = Array.isArray(group && group.definitions) ? group.definitions : [];
  const flags = (group && group.flags) || {};
  const unlocked = definitions.filter((def) => flags[def.id]).length;
  const stats = (group && group.stats) || {};
  const progress = (group && group.progress) || null;
  const copy = (group && group.copy) || {};
  const cards = definitions.map((def) => {
    const got = Boolean(flags[def.id]);
    const rare = Boolean(def.rare);
    let extra = '';
    if (rare && isGame && copy.rareBadge) {
      extra = `<span class="achv-rare">${escapeHtml(copy.rareBadge)}</span>`;
    } else if (!got && isGame && def.id === 'g-first-player' && progress) {
      extra = `<span class="achv-progress-text">已通关 ${Number(progress.cleared) || 0} / ${Number(progress.total) || 180} 关</span>`;
    } else if (!got && def.goal && Number(def.goal.n) > 0 && Number.isFinite(Number(stats[def.goal.type]))) {
      const now = Math.min(Number(def.goal.n), Number(stats[def.goal.type]) || 0);
      extra = `<span class="achv-progress-text">${now} / ${def.goal.n}</span>`;
    }
    return `<div class="achv-card${got ? ' is-unlocked' : ''}${rare ? ' is-rare' : ''}">
      <span class="achv-glyph">${got ? '🏅' : '🔒'}</span>
      <div class="achv-text"><b>${escapeHtml(def.name)}</b><p>${escapeHtml(def.desc)}</p>${extra}</div>
      <span class="achv-state">${got ? '已解锁' : '未解锁'}</span>
    </div>`;
  }).join('');
  const footer = $('#achv-footer');
  if (footer) {
    footer.textContent = isGame && copy.footer
      ? copy.footer : '成就数据取自本机存档';
  }
  list.innerHTML = `<div class="achv-summary">${isGame ? '雷霆战机' : '地牢探险'} · 已解锁 <b>${unlocked}</b> / ${definitions.length}</div>
    ${cards || '<p class="achv-empty">暂无成就数据，请稍后重试。</p>'}`;
}

/** 全量重绘（state 变化后统一调用）。 */
function renderAll() {
  renderWidgets();
  renderPhone();
  if (openFolderId) renderFolderSheet();
  renderStore();
  renderBag();
  renderAchievements();
}

/* ───────────────────── 事件绑定 ───────────────────── */

/** 绑定所有 DOM 事件（只执行一次）。 */
function bindEvents() {
  $$('.win-tab').forEach((node) => node.addEventListener('click', () => setTab(node.dataset.tab)));
  // v2.8.0：成就页返回键——回到手机桌面，沿用 setTab 的既有清栈逻辑。
  $('#achv-back')?.addEventListener('click', () => setTab('phone'));
  // 成就页子 Tab：只切换只读视图，不触发任何 IPC 写动作。
  for (const tab of $$('.achv-tab')) {
    tab.addEventListener('click', () => {
      achievementTab = tab.dataset.achvTab === 'game' ? 'game' : 'dungeon';
      renderAchievements();
    });
  }
  // 无框窗窗口控制：复用陪伴动作白名单，不新增 IPC 通道。
  const windowControl = (action) => {
    const result = window.buddyAPI.companionAction(action, {});
    if (result && typeof result.catch === 'function') result.catch(() => {});
  };
  $('#win-min')?.addEventListener('click', () => windowControl('windowMin'));
  // v3.7.5：置顶开关——只切换窗口层级，页面原样保留；失败时按钮状态不动。
  $('#win-pin')?.addEventListener('click', async () => {
    const result = await act('windowPin', {});
    if (result) setPinState(result.pinned);
  });
  // v2.8.0：手机为固定尺寸窗口，最大化 / 还原按钮已移除。
  $('#win-close').addEventListener('click', () => window.close());
  window.buddyAPI.onDocShared?.((doc) => {
    if (!doc || !doc.path) return;
    chatMessages.push({
      role: 'user',
      text: '发送了一份文件',
      tag: 'FILE · LOCAL',
      time: Date.now(),
      attachment: true,
      files: [{ name: doc.name || '文件', path: doc.path }]
    });
    pendingNavigateApp = 'chat';
    setTab('phone');
    if (currentState) {
      const appId = pendingNavigateApp;
      pendingNavigateApp = '';
      openAppById(appId);
    }
    renderChat();
    const input = $('#chat-input');
    input?.focus();
  });
  window.buddyAPI.onCompanionNavigate?.((payload) => {
    if (payload && ROUTED_PAGES.includes(payload.tab)) setTab(payload.tab);
    // 托盘「文件互动说明」直接落到手机设置页；窗口刚创建时状态还没拉到，先排队。
    if (payload && typeof payload.app === 'string' && payload.app) {
      pendingNavigateApp = payload.app;
      setTab('phone');
      if (currentState) {
        const appId = pendingNavigateApp;
        pendingNavigateApp = '';
        openAppById(appId);
      }
    }
  });
  window.buddyAPI.onThemeChanged?.((payload) => {
    applyThemeVars(payload);
    syncThemeInputs();
  });

  // v3.8.8：自动更新状态推送；独立提醒窗口负责下载完成后的自动安装倒计时。
  window.buddyAPI.onUpdaterEvent?.((payload) => {
    const prev = updaterState ? updaterState.status : '';
    updaterState = payload || null;
    if (activeApp === 'settings') { renderSettings(); if (setDetailKey === 'update') renderSetDetail(); }
    if (updaterState && updaterState.status === 'ready' && prev !== 'ready') {
      toast(`新版 v${updaterState.manifest ? updaterState.manifest.version : ''} 已下载完成 · 即将自动重启安装`);
    }
  });

  // 桌面：左键打开 / 移动模式落位；右键编辑菜单。
  $('#phone-grid').addEventListener('click', (event) => {
    const slot = event.target.closest('.phone-slot');
    if (!slot) return;
    if (moveAppId) { moveToSlot(Number(slot.dataset.slot)); return; }
    const folderBtn = event.target.closest('.phone-folder');
    if (folderBtn) { openFolderSheet(folderBtn.dataset.folderId); return; }
    const appBtn = event.target.closest('.phone-app');
    if (appBtn) openAppById(appBtn.dataset.appId);
  });
  $('#phone-grid').addEventListener('contextmenu', (event) => {
    event.preventDefault();
    const folderBtn = event.target.closest('.phone-folder');
    if (folderBtn) { showFolderCtx(folderBtn.dataset.folderId, event.clientX, event.clientY); return; }
    const appBtn = event.target.closest('.phone-app');
    if (!appBtn) { showEmptyCtx(event.clientX, event.clientY); return; }
    showCtx(appBtn.dataset.appId, event.clientX, event.clientY);
  });
  // v3.8.4：把桌面应用拖到文件夹图标上即可归类（原生拖拽，不影响点击 / 右键）。
  $('#phone-grid').addEventListener('dragstart', (event) => {
    const appBtn = event.target.closest('.phone-app');
    if (!appBtn || !event.dataTransfer) return;
    event.dataTransfer.setData('text/plain', appBtn.dataset.appId || '');
    event.dataTransfer.effectAllowed = 'move';
  });
  $('#phone-grid').addEventListener('dragover', (event) => {
    const folderBtn = event.target.closest('.phone-folder');
    if (!folderBtn || !event.dataTransfer) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    folderBtn.classList.add('is-drop-target');
  });
  $('#phone-grid').addEventListener('dragleave', (event) => {
    const folderBtn = event.target.closest('.phone-folder');
    if (folderBtn) folderBtn.classList.remove('is-drop-target');
  });
  $('#phone-grid').addEventListener('drop', async (event) => {
    const folderBtn = event.target.closest('.phone-folder');
    if (!folderBtn) return;
    event.preventDefault();
    folderBtn.classList.remove('is-drop-target');
    const appId = event.dataTransfer && event.dataTransfer.getData('text/plain');
    if (!appId) return;
    const data = await act('folderAddApp', { appId, folderId: folderBtn.dataset.folderId });
    if (data) { renderAll(); toast('已收进文件夹'); }
  });
  // v3.8.3 UI：真实翻页——分页点点击 / 滚轮 / ← → 三种入口共用 setPhonePage。
  $('#page-dots')?.addEventListener('click', (event) => {
    const dot = event.target.closest('[data-page]');
    if (dot) setPhonePage(Number(dot.dataset.page));
  });
  $('.phone-grid-wrap')?.addEventListener('wheel', (event) => {
    if (event.ctrlKey || event.shiftKey || Math.abs(event.deltaY) < 8) return;
    const wrap = event.currentTarget;
    // 网格自身可滚动时优先保留原生滚动（例如联机 launcher 插入后的长内容）。
    if (wrap.scrollHeight > wrap.clientHeight + 2) return;
    event.preventDefault();
    setPhonePage(phonePage + (event.deltaY > 0 ? 1 : -1));
  }, { passive: false });
  document.addEventListener('keydown', (event) => {
    if (currentTab !== 'phone' || storeOpen || activeApp || moveAppId) return;
    const target = event.target;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
    if (event.key === 'ArrowRight') { event.preventDefault(); setPhonePage(phonePage + 1); }
    else if (event.key === 'ArrowLeft') { event.preventDefault(); setPhonePage(phonePage - 1); }
  });
  // 坏档图标解码失败时移除 <img>，自动露出通用字形，不影响点击 / 右键。
  $('#phone-grid').addEventListener('error', (event) => {
    const img = event.target;
    if (!img || !img.classList || !img.classList.contains('app-icon-img')) return;
    const icon = img.parentElement;
    img.remove();
    if (icon) icon.classList.remove('has-icon-img');
  }, true);
  // 点菜单之外的任意位置收起；不用 grid 的 mouseleave（菜单常落在网格外，会误关）。
  document.addEventListener('click', (event) => {
    if (!event.target.closest('#ctx-menu') && !event.target.closest('#ctx-empty')
        && !event.target.closest('.phone-app')) hideCtx();
  });
  $('#ctx-empty')?.addEventListener('click', (event) => {
    if (event.target.closest('#ctx-empty-cancel')) { hideCtx(); return; }
    if (event.target.closest('#ctx-add-shortcut')) { hideCtx(); addLocalShortcut(); return; }
    if (event.target.closest('#ctx-new-folder')) {
      hideCtx();
      openRenameInput('folder:__new__', '', '输入文件夹名称（最多 20 字）', 20);
    }
  });
  $('#store-local-add')?.addEventListener('click', () => { hideCtx(); addLocalShortcut(); });
  $('#ctx-menu').addEventListener('click', async (event) => {
    const btn = event.target.closest('[data-ctx]');
    if (!btn) return;
    const action = btn.dataset.ctx;
    // hideCtx 会清空 ctxAppId / ctxFolderId，先留一份再关菜单。
    const appId = ctxAppId;
    const folderId = ctxFolderId;
    hideCtx();
    if (action === 'move') { setMoveMode(true, appId); return; }
    if (action === 'folderDelete' && folderId) {
      const folder = currentState && currentState.phone.folders.find((entry) => entry.id === folderId);
      const data = await act('folderDelete', { folderId });
      if (data) {
        if (openFolderId === folderId) closeFolderSheet();
        renderAll();
        toast(`已删除「${folder ? folder.name : '文件夹'}」，应用已回到桌面`);
      }
      return;
    }
    if (action === 'autoname') {
      const app = currentState && currentState.phone.apps.find((item) => item.id === appId);
      if (!app || app.kind !== 'shortcut') return;
      const data = await act('shortcutAutoName', { id: appId });
      if (data && data.changed) { renderAll(); toast(`已识别为「${data.name}」`); }
      else toast('没读到中文名，可以在「重命名」里手动输入');
      return;
    }
    if (action === 'rename') {
      if (folderId) {
        const folder = currentState && currentState.phone.folders.find((entry) => entry.id === folderId);
        if (folder) openRenameInput(`folder:${folderId}`, folder.name, '输入文件夹名称（最多 20 字）', 20);
        return;
      }
      const app = currentState && currentState.phone.apps.find((item) => item.id === appId);
      if (!app || app.kind !== 'shortcut') return;
      openRenameInput(appId, app.name);
      return;
    }
    if (action === 'remove') {
      const app = currentState && currentState.phone.apps.find((item) => item.id === appId);
      if (!app || app.system) { toast('手机自带软件不能移除，但可以调整位置'); return; }
      const data = await act('appRemove', { appId });
      if (data) { renderAll(); toast(`已移除「${app.name}」，可在商城重新获取`); }
    }
  });
  // v3.8.2：页面内重命名输入层（保存 / 取消 / 回车 / Esc）。
  $('#rename-cancel')?.addEventListener('click', closeRenameInput);
  $('#rename-save')?.addEventListener('click', () => { submitRename(); });
  $('#rename-input')?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { event.preventDefault(); submitRename(); }
    else if (event.key === 'Escape') { event.preventDefault(); closeRenameInput(); }
  });
  // v3.8.4：文件夹展开面板交互（打开 / 移出 / 重命名 / 删除）。
  $('#folder-close')?.addEventListener('click', closeFolderSheet);
  $('#folder-sheet')?.addEventListener('click', (event) => {
    if (event.target === event.currentTarget) closeFolderSheet();
  });
  $('#folder-grid')?.addEventListener('click', async (event) => {
    const removeBtn = event.target.closest('[data-remove-folder-app]');
    if (removeBtn) {
      const appId = removeBtn.dataset.removeFolderApp;
      const data = await act('folderRemoveApp', { appId });
      if (data) { renderAll(); renderFolderSheet(); toast('已移回桌面'); }
      return;
    }
    const appBtn = event.target.closest('[data-open-folder-app]');
    if (appBtn) openAppById(appBtn.dataset.openFolderApp);
  });
  $('#folder-rename')?.addEventListener('click', () => {
    if (!openFolderId || !currentState) return;
    const folder = currentState.phone.folders.find((entry) => entry.id === openFolderId);
    if (folder) openRenameInput(`folder:${folder.id}`, folder.name, '输入文件夹名称（最多 20 字）', 20);
  });
  $('#folder-delete')?.addEventListener('click', async () => {
    if (!openFolderId) return;
    const folderId = openFolderId;
    const data = await act('folderDelete', { folderId });
    if (data) { closeFolderSheet(); renderAll(); toast('文件夹已删除，应用已回到桌面'); }
  });
  $('#edit-cancel').addEventListener('click', () => setMoveMode(false));

  // 搜索 / dock / 导航键 / 商城返回
  $('#phone-search').addEventListener('submit', (event) => event.preventDefault());
  $('#phone-search-input').addEventListener('input', (event) => {
    searchText = event.target.value.trim();
    renderPhone();
  });
  $('#phone-search-clear').addEventListener('click', () => {
    $('#phone-search-input').value = '';
    searchText = '';
    renderPhone();
  });
  $('.phone-dock').addEventListener('click', (event) => {
    const btn = event.target.closest('[data-dock]');
    if (!btn) return;
    const action = btn.dataset.dock;
    // v3.6.0：界面只保留一个「背包」入口；data-dock="gift" 仍兼容（旧 DOM / 旧脚本），
    // 两个值都路由到融合后的背包页。
    if (action === 'bag' || action === 'gift') setTab(action);
    else if (action === 'home') { closePhoneApp(); setTab('phone'); }
    else if (action === 'settings') openPhoneApp('settings');
  });
  $('.phone-nav').addEventListener('click', (event) => {
    const btn = event.target.closest('[data-nav]');
    if (!btn) return;
    if (btn.dataset.nav === 'home') { closePhoneApp(); setTab('phone'); }
    else if (btn.dataset.nav === 'back') navigateBack();
    else toast(`最近：${currentState ? currentState.level.name : '初识'} · 好感 ${currentState ? currentState.affection : 0}`);
  });
  $('#store-back').addEventListener('click', closeStore);

  // 四个手机内应用共用一套底部手势导航：菜单 / 回桌面 / 返回栈。
  // 动态创建的 #app-pvp 在 bindEvents() 之后才出现，故手势栏绑定抽成可复用函数。
  $$('.app-gesture').forEach((bar) => bindAppGestureBar(bar));

  // 商城：获取应用 / 戳一戳
  $('#store-list').addEventListener('click', async (event) => {
    const downloadBtn = event.target.closest('[data-download]');
    if (downloadBtn) { downloadDrama(downloadBtn); return; }
    const btn = event.target.closest('[data-install]');
    if (!btn || btn.disabled) return;
    const appId = btn.dataset.install;
    const data = await act('appInstall', { appId });
    if (!data) return;
    renderAll();
    const app = currentState.phone.apps.find((item) => item.id === appId);
    toast(`「${app ? app.name : '应用'}」已装到手机桌面`);
  });
  $('#btn-interact').addEventListener('click', doInteract);

  // 背包：悬停 tooltip / 左键选中 / 右键取消 / 签到 / 赠送
  const grid = $('#bag-grid');
  grid.addEventListener('mousemove', (event) => {
    const slot = event.target.closest('.bag-slot.has-item');
    if (!slot || !currentState) { hideTooltip(); return; }
    const item = currentState.items.find((entry) => entry.uid === slot.dataset.uid);
    if (item) showTooltip(item, event.clientX, event.clientY);
    else hideTooltip();
  });
  grid.addEventListener('mouseleave', hideTooltip);
  grid.addEventListener('click', (event) => {
    const slot = event.target.closest('.bag-slot.has-item');
    if (!slot) return;
    selectedUid = slot.dataset.uid === selectedUid ? '' : slot.dataset.uid;
    renderBag();
  });
  grid.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    selectedUid = '';
    hideTooltip();
    renderBag();
  });
  $('#btn-checkin').addEventListener('click', doCheckin);
  $('#btn-gift').addEventListener('click', doGift);

  /* ── 手机内聊天 ── */
  $('#chat-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const input = $('#chat-input');
    if (input) sendChat(input.value);
  });
  $('#chat-input').addEventListener('input', syncChatSend);
  $('#chat-back').addEventListener('click', navigateBack);
  $('#chat-more').addEventListener('click', (event) => {
    event.stopPropagation();
    hideChatPanels();
    $('#chat-menu').classList.toggle('is-hidden');
  });
  $('#chat-plus').addEventListener('click', (event) => {
    event.stopPropagation();
    hideChatPanels();
    $('#chat-quick').classList.toggle('is-hidden');
  });
  $('#chat-emoji-btn').addEventListener('click', (event) => {
    event.stopPropagation();
    hideChatPanels();
    $('#chat-emoji-panel').classList.toggle('is-hidden');
  });
  $('#chat-voice').addEventListener('click', () => toast('桌面端直接打字就好～'));
  $('#chat-quick').addEventListener('click', (event) => {
    const btn = event.target.closest('[data-chat-quick]');
    if (!btn) return;
    const input = $('#chat-input');
    if (input) { input.value = btn.dataset.chatQuick; syncChatSend(); input.focus(); }
    hideChatPanels();
  });
  $('#chat-emoji-panel').addEventListener('click', (event) => {
    const btn = event.target.closest('[data-chat-emoji]');
    if (!btn) return;
    const input = $('#chat-input');
    if (input) { input.value += btn.dataset.chatEmoji; syncChatSend(); input.focus(); }
  });
  $('#chat-menu').addEventListener('click', (event) => {
    const btn = event.target.closest('[data-chat-menu]');
    if (!btn) return;
    const action = btn.dataset.chatMenu;
    hideChatPanels();
    if (action === 'quick') $('#chat-quick').classList.remove('is-hidden');
    else if (action === 'clear') { chatMessages = []; renderChat(); toast('会话已清空'); }
    else if (action === 'role') {
      const s = currentState;
      toast(s ? `好感度 ${s.affection} · ${s.level.name} · ${s.level.title}` : '还没有陪伴数据');
    }
  });
  $('#chat-messages').addEventListener('click', (event) => {
    const btn = event.target.closest('[data-chat-file]');
    if (!btn) return;
    window.buddyAPI.fileOpen(btn.dataset.chatFile, false).catch(() => {});
  });
  document.addEventListener('click', (event) => {
    if (!event.target.closest('#app-chat')) return;
    if (!event.target.closest('#chat-more, #chat-plus, #chat-emoji-btn, #chat-menu, #chat-quick, #chat-emoji-panel')) {
      hideChatPanels();
    }
  });

  /* ── 手机内待办 ── */
  $('#todo-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const titleInput = $('#todo-title');
    const title = titleInput.value.trim();
    if (!title) { titleInput.focus(); return; }
    const dueValue = $('#todo-due').value;
    const dueAt = dueValue ? new Date(dueValue).getTime() : null;
    const subSelect = $('#todo-sub');
    const result = await unwrap(window.buddyAPI.todoAdd(
      title,
      Number.isFinite(dueAt) ? dueAt : null,
      $('#todo-category').value,
      subSelect.classList.contains('is-hidden') ? '' : subSelect.value
    ));
    if (!result.ok) { toast(`添加失败：${result.error.message}`); return; }
    titleInput.value = '';
    $('#todo-due').value = '';
    await refreshTodos();
    toast('已加入待办');
  });
  $('#todo-category').addEventListener('change', syncTodoSub);
  $('#todo-due-clear').addEventListener('click', () => { $('#todo-due').value = ''; });
  $('#todo-quick').addEventListener('click', (event) => {
    const btn = event.target.closest('button');
    if (!btn) return;
    const due = $('#todo-due');
    const mins = Number(btn.dataset.todoMins);
    if (Number.isFinite(mins) && mins > 0) {
      due.value = toLocalInputValue(Date.now() + mins * 60 * 1000);
      return;
    }
    const preset = btn.dataset.todoPreset;
    if (preset === 'tonight') {
      const d = new Date();
      d.setHours(20, 0, 0, 0);
      if (d.getTime() < Date.now()) d.setDate(d.getDate() + 1);
      due.value = toLocalInputValue(d.getTime());
      return;
    }
    if (preset === 'tomorrow') {
      const d = new Date(Date.now() + 24 * 60 * 60 * 1000);
      d.setHours(9, 0, 0, 0);
      due.value = toLocalInputValue(d.getTime());
      return;
    }
    if (preset === 'clear') due.value = '';
  });
  $('#todo-filters').addEventListener('click', (event) => {
    const chip = event.target.closest('[data-todo-filter]');
    if (!chip) return;
    todoFilter = chip.dataset.todoFilter || 'all';
    renderTodoList();
    renderTodoFilters();
  });
  $('#todo-list').addEventListener('click', async (event) => {
    // v3.6.9：弹层内的按钮——内置工具 / 本机软件 / 官方下载渠道。
    const launchOpt = event.target.closest('[data-todo-launch]');
    if (launchOpt) {
      const pop = launchOpt.closest('.todo-launch-pop');
      const kind = launchOpt.dataset.todoLaunch;
      if (kind === 'tool') {
        await unwrap(window.buddyAPI.toolOpen(launchOpt.dataset.tool));
        if (pop) pop.remove();
        return;
      }
      if (kind === 'app') {
        await unwrap(window.buddyAPI.appsOpen(launchOpt.dataset.exe));
        if (pop) pop.remove();
        return;
      }
      if (kind === 'site' || kind === 'installer') {
        await runTodoDownloadAction(launchOpt, pop);
        return;
      }
      return;
    }
    const btn = event.target.closest('button[data-todo-action]');
    if (!btn) return;
    const item = btn.closest('.todo-item');
    if (!item) return;
    if (btn.dataset.todoAction === 'launch') {
      await toggleTodoLaunch(item);
      return;
    }
    if (btn.dataset.todoAction !== 'remove') return;
    await unwrap(window.buddyAPI.todoRemove(item.dataset.id));
    await refreshTodos();
  });
  $('#todo-list').addEventListener('change', async (event) => {
    const box = event.target.closest('[data-todo-action="toggle"]');
    if (!box) return;
    const item = box.closest('.todo-item');
    if (!item) return;
    await unwrap(window.buddyAPI.todoToggle(item.dataset.id));
    await refreshTodos();
  });
  $('#todo-back').addEventListener('click', navigateBack);

  // v3.6.9：下载进度推送——只在弹层里正等待同一个安装器时更新文本（主进程已节流至 1s 一次）。
  if (window.buddyAPI && typeof window.buddyAPI.onGameDownloadProgress === 'function') {
    window.buddyAPI.onGameDownloadProgress((payload) => {
      if (!todoProgressSink || !payload || typeof payload !== 'object') return;
      if (payload.name && todoProgressSink.name && payload.name !== todoProgressSink.name) return;
      todoProgressSink.paint(formatTodoProgress(payload));
    });
  }

  /* ── 手机内设置 ── */
  $('#set-search').addEventListener('submit', (event) => event.preventDefault());
  $('#set-search-input').addEventListener('input', applySetSearch);
  $('#set-search-mic').addEventListener('click', () => {
    $('#set-search-input').value = '';
    applySetSearch();
  });
  $('#set-tip-open').addEventListener('click', () => openSetDetail('theme'));
  $('#set-tip-close').addEventListener('click', () => $('#set-tip').classList.add('is-hidden'));
  $('#set-scroll').addEventListener('click', (event) => {
    const detail = event.target.closest('[data-set-detail]');
    if (detail) { openSetDetail(detail.dataset.setDetail); return; }
    const toggle = event.target.closest('[data-set-toggle]');
    if (toggle) toggleSetting(toggle);
  });
  $('#set-detail-back').addEventListener('click', closeSetDetail);
  $('#set-detail-body').addEventListener('click', async (event) => {
    // v3.6.9：界面画风切换——只传 style，不得把 preset 打成 custom。
    const uiStyleBtn = event.target.closest('[data-set-style]');
    if (uiStyleBtn) {
      const style = uiStyleBtn.dataset.setStyle;
      if (!UI_STYLES.some(([id]) => id === style)) return;
      const result = await unwrap(window.buddyAPI.themeSet({ style }));
      if (result.ok) {
        applyThemeVars(result.data);
        syncThemeInputs();
        await activateSettings();
        renderSetDetail();
        toast(`画风已切换为「${(UI_STYLES.find(([id]) => id === style) || [, style])[1]}」`);
      } else toast(`切换失败：${result.error.message}`);
      return;
    }
    const presetBtn = event.target.closest('[data-set-preset]');
    if (presetBtn) {
      const preset = presetBtn.dataset.setPreset;
      const colors = THEME_PRESETS[preset];
      if (!colors) return;
      const result = await unwrap(window.buddyAPI.themeSet({ preset, colors: { ...colors } }));
      if (result.ok) {
        applyThemeVars(result.data);
        syncThemeInputs();
        await activateSettings();
        renderSetDetail();
        toast('配色已切换');
      }
      return;
    }
    const skinBtn = event.target.closest('[data-set-skin]');
    if (skinBtn) {
      const result = await unwrap(window.buddyAPI.setAppearance({
        type: '2d', skin: skinBtn.dataset.setSkin, model: '', style3d: DEFAULT_STYLE3D
      }));
      if (result.ok) {
        await refreshPetIdentity();
        await activateSettings();
        renderSetDetail();
        toast('形象已切换');
      } else toast(`切换失败：${result.error.message}`);
      return;
    }
    const styleBtn = event.target.closest('[data-set-style3d]');
    if (styleBtn) {
      const skin = (currentSettings && currentSettings.appearance && currentSettings.appearance.skin) || 'rich-cat';
      const result = await unwrap(window.buddyAPI.setAppearance({
        type: '3d', skin, model: '', style3d: styleBtn.dataset.setStyle3d
      }));
      if (result.ok) {
        await refreshPetIdentity();
        await activateSettings();
        renderSetDetail();
        toast('3D 款式已切换');
      } else toast(`切换失败：${result.error.message}`);
      return;
    }
    const dirBtn = event.target.closest('[data-set-dir]');
    if (dirBtn) { await removeIndexDir(Number(dirBtn.dataset.setDir)); return; }
    const actionBtn = event.target.closest('[data-set-action]');
    if (actionBtn) await handleSetAction(actionBtn.dataset.setAction);
  });

  /* ── v2.2.0 三应用的一次性事件委托：bindEvents 只执行一次，天然幂等；
   * 放在这里而不是 activate*（后者每次打开应用都会重复 addEventListener）。 ── */
  bindMusicEvents();
  bindWallpaperEvents();
  bindRoleEvents();

  /* ── v2.3.0：Buddy 控制台 ── */
  const consoleRoot = $('#app-buddy');
  if (consoleRoot) {
    consoleRoot.addEventListener('click', (event) => {
      const btn = event.target.closest('[data-console-action]');
      if (!btn) return;
      const action = btn.dataset.consoleAction;
      if (action === 'back') navigateBack();
      else if (action === 'toggle') toggleConsolePet();
      else if (action === 'save') saveConsoleHotkey();
    });
  }
  const consolePresets = $('#console-presets');
  if (consolePresets) {
    consolePresets.addEventListener('click', (event) => {
      const btn = event.target.closest('[data-console-key]');
      if (!btn) return;
      const input = $('#console-hotkey-input');
      if (input) input.value = btn.dataset.consoleKey;
      saveConsoleHotkey();
    });
  }
  const consoleQuickBar = $('#console-hide-quickbar');
  if (consoleQuickBar) consoleQuickBar.addEventListener('change', saveConsoleQuickBar);
  const consoleFileInteraction = $('#console-file-interaction');
  if (consoleFileInteraction) consoleFileInteraction.addEventListener('change', saveConsoleFileInteraction);
  const consoleClassicMenu = $('#console-classic-menu');
  if (consoleClassicMenu) consoleClassicMenu.addEventListener('change', saveConsoleClassicMenu);
  const consoleInput = $('#console-hotkey-input');
  if (consoleInput) {
    consoleInput.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      saveConsoleHotkey();
    });
  }

  /* ── v2.3.0：使用说明 ── */
  const guideRoot = $('#app-guide');
  if (guideRoot) {
    guideRoot.addEventListener('click', (event) => {
      const btn = event.target.closest('[data-guide-action="back"]');
      if (btn) navigateBack();
    });
  }
  const guideSearch = $('#guide-search');
  if (guideSearch) {
    guideSearch.addEventListener('input', (event) => renderGuide(event.target.value));
  }
}

/* ───────────────────── 启动 ───────────────────── */

/**
 * 联机 7 态 → 桌面入口 / 全屏应用徽标的短文案。
 * 大厅里的完整文案由 pvp-lobby.js 负责，这里只给手机桌面一行字的位置。
 */
const PVP_SHORT_STATES = Object.freeze({
  idle: '未连接',
  connecting: '连接中',
  handshaking: '握手中',
  waiting: '等待加入',
  playing: '对局中',
  peerLost: '等待重连',
  failed: '连接失败'
});

/**
 * 创建桌面上的紧凑联机入口（全宽、高度固定，插在 #phone-grid 之前）。
 * 只用 createElement + textContent，样式全部在 renderer/pvp/pvp-ui.css。
 * @returns {HTMLButtonElement} launcher 按钮
 */
function createPvpLauncher() {
  const launcher = document.createElement('button');
  launcher.type = 'button';
  launcher.id = 'pvp-launcher';
  launcher.className = 'pvp-launcher';
  launcher.dataset.state = 'idle';
  launcher.setAttribute('aria-label', '打开联机对战');

  const icon = document.createElement('span');
  icon.className = 'pvp-launcher-icon';
  icon.setAttribute('aria-hidden', 'true');
  icon.textContent = '⚔';
  launcher.appendChild(icon);

  const main = document.createElement('span');
  main.className = 'pvp-launcher-main';
  const title = document.createElement('span');
  title.className = 'pvp-launcher-title';
  title.textContent = '联机对战';
  const desc = document.createElement('span');
  desc.className = 'pvp-launcher-desc';
  desc.textContent = '局域网 / 互联网 · 与好友同屏对战';
  main.appendChild(title);
  main.appendChild(desc);
  launcher.appendChild(main);

  const state = document.createElement('span');
  state.className = 'pvp-launcher-state';
  state.id = 'pvp-launcher-state';
  state.textContent = PVP_SHORT_STATES.idle;
  launcher.appendChild(state);

  const arrow = document.createElement('span');
  arrow.className = 'pvp-launcher-arrow';
  arrow.setAttribute('aria-hidden', 'true');
  arrow.textContent = '›';
  launcher.appendChild(arrow);

  return launcher;
}

/**
 * 创建手机内全屏联机应用骨架（沿用 .app-view / .app-head / .app-scroll / .app-gesture 体系）。
 * 返回的节点**尚未挂载**：只有 mountPvpEntry 返回 mounted:true 才会 appendChild，
 * 保证 pvp.enabled=false 时文档里零联机 DOM。
 * @returns {{root: HTMLElement, lobbyRoot: HTMLElement, badge: HTMLElement, back: HTMLElement, gesture: HTMLElement}} 骨架
 */
function createPvpAppView() {
  const root = document.createElement('div');
  root.id = 'app-pvp';
  root.className = 'app-view app-pvp is-hidden';

  const status = document.createElement('div');
  status.className = 'app-status';
  const time = document.createElement('span');
  time.setAttribute('data-app-time', '');
  time.textContent = '--:--';
  const statusRight = document.createElement('span');
  statusRight.className = 'app-status-right';
  statusRight.textContent = 'PVP · v3.6';
  status.appendChild(time);
  status.appendChild(statusRight);
  root.appendChild(status);

  const head = document.createElement('div');
  head.className = 'app-head pvp-app-head';
  const back = document.createElement('button');
  back.type = 'button';
  back.className = 'app-back';
  back.id = 'pvp-back';
  back.setAttribute('aria-label', '返回桌面');
  back.textContent = '‹';
  head.appendChild(back);

  const headText = document.createElement('div');
  headText.className = 'app-head-text pvp-app-head-text';
  const headTitle = document.createElement('b');
  headTitle.textContent = '联机对战';
  const headSub = document.createElement('small');
  headSub.textContent = '创建或加入房间';
  headText.appendChild(headTitle);
  headText.appendChild(headSub);
  head.appendChild(headText);

  const badge = document.createElement('span');
  badge.className = 'app-head-badge pvp-app-badge';
  badge.id = 'pvp-app-state';
  badge.textContent = PVP_SHORT_STATES.idle;
  head.appendChild(badge);
  root.appendChild(head);

  const scroll = document.createElement('div');
  scroll.className = 'app-scroll pvp-app-scroll';
  const lobbyRoot = document.createElement('div');
  lobbyRoot.id = 'pvp-lobby-root';
  lobbyRoot.className = 'pvp-app-lobby';
  scroll.appendChild(lobbyRoot);
  root.appendChild(scroll);

  const gesture = document.createElement('div');
  gesture.className = 'app-gesture';
  for (const [action, glyph] of [['menu', '≡'], ['home', '○'], ['back', '◁']]) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.dataset.appNav = action;
    btn.textContent = glyph;
    gesture.appendChild(btn);
  }
  root.appendChild(gesture);

  return { root, lobbyRoot, badge, back, gesture };
}

/**
 * 把联机状态写进桌面入口与全屏应用徽标（纯文本 + data-state，样式全在外部 CSS）。
 * @param {HTMLElement} launcher 桌面入口
 * @param {HTMLElement} badge 全屏应用顶部徽标
 * @param {string} state 联机 7 态之一
 */
function applyPvpState(launcher, badge, state) {
  const key = Object.prototype.hasOwnProperty.call(PVP_SHORT_STATES, state) ? state : 'idle';
  const text = PVP_SHORT_STATES[key];
  launcher.dataset.state = key;
  const node = launcher.querySelector('.pvp-launcher-state');
  if (node) node.textContent = text;
  if (badge) {
    badge.dataset.state = key;
    badge.textContent = text;
  }
}

/**
 * 订阅联机客户端状态事件，实时刷新桌面入口文案。
 * 只读订阅，**不新增任何网络调用或 IPC 通道**。
 * @param {HTMLElement} launcher 桌面入口
 * @param {HTMLElement} badge 全屏应用顶部徽标
 * @param {object} handle mountPvpEntry 返回的句柄
 */
function subscribePvpState(launcher, badge, handle) {
  const client = handle && handle.client;
  if (!client || typeof client.on !== 'function') return;
  let current = 'idle';
  const apply = (next) => {
    current = next;
    applyPvpState(launcher, badge, next);
  };
  client.on((evt) => {
    if (!evt || typeof evt !== 'object') return;
    if (evt.type === 'closed') { apply('idle'); return; }
    // 对局中的协议错误不改变桌面入口文案（大厅内部已有完整错误区）。
    if (evt.type === 'error') { apply(current === 'playing' ? 'playing' : 'failed'); return; }
    if (evt.type === 'state') apply(evt.state || 'idle');
  });
}

/**
 * v3.6.0：挂载联机对战入口。
 *
 * 桌面只放一个紧凑 launcher（插在 `.phone-grid-wrap` 内、`#phone-grid` 之前），
 * 完整大厅放进手机内全屏应用 `#app-pvp` 的 `#pvp-lobby-root`。
 * `pvp.enabled === false`、ws 依赖缺失或配置读取失败时**不创建任何节点**，单机零感知。
 */
async function mountPvpCard() {
  const shell = document.querySelector('#page-phone .phone-shell');
  if (!shell) return;
  const gridWrap = shell.querySelector('.phone-grid-wrap');
  const grid = shell.querySelector('#phone-grid');
  if (!gridWrap || !grid) return;
  // 幂等：重入时不再重复挂载。
  if (document.getElementById('app-pvp') || document.getElementById('pvp-launcher')) return;

  const view = createPvpAppView();
  let result = null;
  try {
    result = await mountPvpEntry(view.lobbyRoot);
  } catch {
    // 配置读取异常 / buddyAPI 缺方法：按「联机不可用」处理，零节点、零 socket。
    return;
  }
  if (!result || !result.mounted) return;

  shell.appendChild(view.root);
  view.back.addEventListener('click', () => navigateBack());
  bindAppGestureBar(view.gesture);

  const launcher = createPvpLauncher();
  launcher.addEventListener('click', () => openPhoneApp('pvp'));
  // launcher 必须在 #phone-grid 之前，且只占 grid-wrap 内的普通流，不改 4×6 槽位。
  gridWrap.insertBefore(launcher, grid);

  applyPvpState(launcher, view.badge, 'idle');
  subscribePvpState(launcher, view.badge, result.handle);
}

/** 拉取持久化状态、桌宠形象与主题，然后点亮界面。 */
async function bootstrap() {
  const [companionResult, appResult] = await Promise.all([
    unwrap(window.buddyAPI.companionAction('state', {})),
    unwrap(window.buddyAPI.getState())
  ]);
  if (companionResult.ok && companionResult.data && companionResult.data.state) {
    currentState = companionResult.data.state;
    if (companionResult.data.achievements) currentAchievements = companionResult.data.achievements;
  }
  if (appResult.ok && appResult.data) {
    const data = appResult.data;
    petName = typeof data.currentPetName === 'string' && data.currentPetName.trim()
      ? data.currentPetName.trim() : 'Buddy';
    petAppearance = data.settings && data.settings.appearance ? data.settings.appearance : null;
    // v3.7.5：置顶偏好只同步按钮外观；窗口层级已在 tools.openCompanion 时按同一设置应用。
    const general = data.settings && data.settings.general ? data.settings.general : null;
    setPinState(Boolean(general && general.companionAlwaysOnTop));
    if (Array.isArray(data.todoCategories)) todoCategories = data.todoCategories;
  }
  renderAll();
  mountPvpCard();
  if (pendingNavigateApp) {
    const appId = pendingNavigateApp;
    pendingNavigateApp = '';
    openAppById(appId);
  }
  const themeResult = await unwrap(window.buddyAPI.themeSet({}));
  if (themeResult.ok && themeResult.data) {
    applyThemeVars(themeResult.data);
    syncThemeInputs();
  }
  loadWeather();
}

const params = new URLSearchParams(window.location.search);
setTab(ROUTED_PAGES.includes(params.get('tab')) ? params.get('tab') : 'phone');
document.documentElement.dataset.store = 'closed';
document.documentElement.dataset.app = '';
bindEvents();
tickClock();
setInterval(tickClock, 1000);
bootstrap();

/** QA 观测钩子：真机冒烟用只读 state / 切页 / 开关应用，不参与正式玩法。 */
window.__buddyCompanion = Object.freeze({
  state: () => currentState,
  achievements: () => currentAchievements,
  achievementTab: () => achievementTab,
  tab: () => currentTab,
  mode: () => bagMode,
  storeOpen: () => storeOpen,
  app: () => activeApp,
  appStack: () => appStack.slice(),
  setTab,
  openStore,
  closeStore,
  openApp: (id) => openPhoneApp(id),
  closeApp: () => closePhoneApp(),
  back: () => navigateBack(),
  chat: () => chatMessages.map((msg) => ({ role: msg.role, text: msg.text, tag: msg.tag })),
  sendChat,
  todos: () => todosCache.slice(),
  refreshTodos,
  settings: () => currentSettings,
  setDetail: () => setDetailKey,
  openSetDetail,
  music: () => ({
    activeTab: musicTab,
    queueLength: musicQueue.length,
    queueIndex: musicQueueIndex,
    current: musicCurrentSnapshot(),
    playing: musicPlaying,
    lrcLineCount: musicLrcLines.length,
    pluginCount: musicPlugins.length,
    localDirCount: (musicLocal.dirs || []).length,
    localTrackCount: (musicLocal.tracks || []).length,
    searchPage: musicSearchPage,
    volume: musicVolume,
    mode: musicMode,
    lyricsOpen: musicLyricsOpen
  }),
  wallpaper: () => ({
    category: wallpaperCategory,
    query: wallpaperQuery,
    active: wallpaperActive,
    activeMode: wallpaperActiveMode,
    activePath: wallpaperActivePath,
    count: wallpaperLibrary.length,
    builtinCount: wallpaperLibrary.filter((item) => item.builtin).length,
    storageKey: WALLPAPER_LIBRARY_KEY,
    previewOpen: wallpaperPreviewOpen,
    previewId: wallpaperPreviewId,
    previewBrightness: wallpaperPreviewBrightness,
    previewSpeed: wallpaperPreviewSpeed,
    muted: wallpaperMuted,
    volume: wallpaperVolume,
    bundledPath: wallpaperBundledPath
  }),
  role: () => {
    const profile = roleProfile || {};
    const attrs = profile.attrs || {};
    const tasks = Array.isArray(profile.tasks) ? profile.tasks : [];
    return {
      tab: roleTab,
      skin: roleSkin,
      selectedId: roleSelectedId,
      level: Number(profile.level) || 1,
      exp: Number(profile.exp) || 0,
      points: Number(profile.points) || 0,
      attrs: {
        power: Number(attrs.power) || 0,
        agility: Number(attrs.agility) || 0,
        wisdom: Number(attrs.wisdom) || 0,
        charm: Number(attrs.charm) || 0
      },
      radarVertices: ROLE_ATTRS.length,
      tasks: tasks.map((task) => ({ id: task.id, done: Boolean(task.done), reward: Number(task.reward) || 0 })),
      companionAffection: currentState ? currentState.affection : 0,
      companionLevel: currentState && currentState.level ? currentState.level.name : '初识',
      listCount: roleListCache.length,
      styleIndex: roleStyleIndex
    };
  },
  console: () => ({ hotkey: consoleHotkey, visible: petVisible, badge: consoleBadge }),
  guide: () => ({ query: guideQuery, count: guideItems.length, items: guideItems.slice() })
});
