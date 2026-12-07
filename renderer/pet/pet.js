/**
 * 宠物窗交互：点击反馈、指针拖拽、贴边半隐藏恢复、快捷入口、提醒气泡，
 * 以及增量的形象切换 / 3D 按需加载 / 面板联动表情状态机。
 * 拖拽阈值与 main/constants.js 的 DRAG_THRESHOLD 保持一致（5px）。
 *
 * 加载纪律：buddy3d.js 只在 ensure3D() 中动态 import；2D 启动路径零 3D 请求。
 */

import { $, $$, STRINGS, randomPick, unwrap, rgbOf, DEFAULT_PET_NAME, petNameFor, petWelcome } from '../shared/ui.js';

const DRAG_THRESHOLD = 5;
const REACT_DURATION_MS = 950;
const EMOTE_MAX_AGE_MS = 2000;
const IDLE_BUBBLE_INTERVAL_MS = 12000;
const DEFAULT_SKIN = 'rich-cat';
/** 立绘皮肤：渲染走 <img>（APNG 自动逐帧播放），素材在 renderer/pet/skins/。 */
const IMAGE_SKINS = Object.freeze(['rich-cat', 'scientist-cat', 'steampunk-cat', 'naiwa-frog', 'xiaofeiyu']);
const SKINS = IMAGE_SKINS;
// 定制增量：user:<uuid> 自定义角色（与 main/constants.js 的 USER_SKIN_RE 语义一致）。
const USER_SKIN_PREFIX = 'user:';
const USER_SKIN_RE = /^user:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROLE_DIR = 'user-roles';

/** 奶蛙彩蛋：420ms 内连续两次按下且未拖动，触发「捧腹大笑」专属动画。
 *  素材来源与许可见 renderer/pet/skins/naiwa-frog/NOTICE.md（仅限个人非商业使用）。 */
const FROG_SKIN = 'naiwa-frog';
const FROG_LAUGH_SRC = './skins/naiwa-frog/laugh.png';
const FROG_LAUGH_MS = 1600;
const DOUBLE_TAP_WINDOW_MS = 420;
let lastTapAt = 0;
let laughTimer = null;
/** 本次大笑自己那条 setReaction timer 的 id；setReaction 共用 reactTimer，
 *  记录 id 才能在结束大笑时只清自己的 timer，不误伤期间插入的其它表情。 */
let laughReactTimer = null;
let laughing = false;

const EXPRESSIONS = Object.freeze(['happy', 'wink', 'surprised']);
const ACTIONS = Object.freeze(['bounce', 'tilt', 'wave']);
const EMOTE_EXPRESSIONS = Object.freeze({
  thinking: 'surprised',
  happy: 'happy',
  surprised: 'surprised',
  idle: 'idle'
});
const EMOTE_ACTIONS = Object.freeze({
  thinking: 'tilt',
  happy: 'bounce',
  surprised: 'bounce',
  idle: ''
});

const bubble = $('#bubble');
const buddy = $('#buddy');
const buddyShell = $('.buddy-shell');
const buddyImg = $('#buddy-img');
const canvas3d = $('#buddy-3d');
const loading3d = $('#buddy-loading');

/**
 * 桌宠窗调色：与面板共用设置页里持久化的主题色。
 * 只改气泡 / 快捷栏这些界面容器，绝不碰角色立绘与 3D 形象（裁决：主题不作用于角色）。
 * CSS 变量与 pet.css :root 一一对应，rgb 分量供 rgba() 派生玻璃底色与发光。
 */
const PET_THEME_DEFAULTS = Object.freeze({
  bg: '#10132b', bgSoft: '#191d3c', card: '#262b58', line: '#969fff',
  primary: '#7c8cff', primaryDeep: '#6a5cff', accent: '#b18cff',
  ink: '#eef1ff', muted: '#a4abd8', danger: '#ff8ba7'
});
const PET_THEME_CSS_VARS = Object.freeze({
  bg: '--bg', bgSoft: '--bg-soft', card: '--card', line: '--line',
  primary: '--primary', primaryDeep: '--primary-deep', accent: '--accent',
  ink: '--ink', muted: '--muted', danger: '--danger'
});
const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

/** @param {object} [payload] theme:changed 负载 @returns {void} */
function applyPetTheme(payload) {
  const raw = payload && payload.colors && typeof payload.colors === 'object' ? payload.colors : {};
  const colors = {};
  for (const [key, fallback] of Object.entries(PET_THEME_DEFAULTS)) {
    colors[key] = typeof raw[key] === 'string' && HEX_COLOR_RE.test(raw[key]) ? raw[key] : fallback;
  }
  const root = document.documentElement.style;
  for (const [key, cssVar] of Object.entries(PET_THEME_CSS_VARS)) root.setProperty(cssVar, colors[key]);
  const rgb = (key) => rgbOf(colors[key]) || '0, 0, 0';
  root.setProperty('--bg-soft-rgb', rgb('bgSoft'));
  root.setProperty('--card-rgb', rgb('card'));
  root.setProperty('--line-rgb', rgb('line'));
  root.setProperty('--primary-rgb', rgb('primary'));
  root.setProperty('--accent-rgb', rgb('accent'));
  root.setProperty('--glass', `rgba(${rgb('bgSoft')}, 0.82)`);
  // 高不透明度玻璃底（alpha 0.93，v3.6.1）：气泡 / 快捷栏不再用 backdrop-filter，改用本变量。
  // 并非完全不透明 —— 仍有约 7% 未模糊的桌面内容透出，省掉的是模糊采样而非透出本身。
  root.setProperty('--glass-solid', `rgba(${rgb('bgSoft')}, 0.93)`);
  root.setProperty('--glass-border', `rgba(${rgb('line')}, 0.42)`);
  root.setProperty('--glow', `0 0 18px rgba(${rgb('primary')}, 0.30)`);
}

// 宠物窗创建晚于主进程，可能错过早期广播：模块加载时主动拉一次持久化主题。
// 测试 harness 与旧版主进程可能没有该 API，缺方法时静默跳过，绝不让宠物窗启动崩掉。
window.buddyAPI?.onThemeChanged?.((payload) => applyPetTheme(payload));
if (window.buddyAPI && typeof window.buddyAPI.themeSet === 'function') {
  unwrap(window.buddyAPI.themeSet({})).then((result) => {
    if (result.ok && result.data) applyPetTheme(result.data);
  });
}

/** 快捷按钮点击后的短暂高亮定时器。 */
let quickActiveTimer = null;

/* ───────── v3.6.3：自由 / 停留 活动模式（性能重写） ───────── */
/**
 * v3.6.2 的初版用 setInterval(40ms) 驱动，每 tick 都做三件事：
 *   ① moveBy（IPC + 主进程 setPosition）② scheduleMousePassThrough（elementFromPoint + 穿透 IPC）
 *   ③ 无脑排队，不等上一帧返回。
 * 窗口一旦移动，② 用的还是上一次 pointermove 的过期坐标，命中结果会随窗口位置变化而翻转，
 * 于是 setIgnoreMouseEvents 被反复真实下发 —— 这是 Windows 上「桌面 / 任务栏一直在刷新」
 * 与「走动一卡一卡」的根因；③ 的 IPC 堆积则让窗口位置滞后于目标、然后突然跳一段。
 * v3.6.3：rAF 驱动 + 按真实帧间隔归一化速度 + in-flight 门闩 + 穿透低频复查（500ms）。
 */
/** 当前活动模式：'stay' 停留（默认）| 'free' 自由活动。 */
let petMode = 'stay';
/** 自由活动循环是否在跑。 */
let roamRunning = false;
/** rAF 句柄（0 = 未排队）。 */
let roamFrame = 0;
/** rAF 停摆（窗口被遮挡等）时的兜底定时器。 */
let roamFallback = null;
/** 上一帧 moveBy 是否还没返回：门闩，防止 IPC 堆积。 */
let roamPending = false;
/** 上一帧时间戳：用于按真实帧间隔换算位移，速度与帧率无关。 */
let roamLastTs = 0;
/** 当前行走目标（窗口左上角的屏幕坐标）；null 表示原地歇脚。 */
let roamTarget = null;
/** 自己累加的窗口位置（避免每帧同步读 window.screenX）。 */
let roamPos = null;
/** 上一次用 window.screenX/Y 校准 roamPos 的时间戳。 */
let roamPosSyncAt = 0;
/** 位移累加器（像素）：攒够 1px 才下发，兼容高刷新率屏。 */
let roamCarry = 0;
/** 歇脚结束时间戳：到点才挑下一个目标。 */
let roamPauseUntil = 0;
/**
 * 行走速度（像素/秒）：慢速散步，约 48px/s（v3.8.5 从 66 下调）。
 * 配合 ROAM_MIN_STEP_PX，60Hz 下 IPC 频率从 60 次/秒降到约 12 次/秒。
 */
const ROAM_SPEED_PX_PER_SEC = 48;
/**
 * 单次 moveBy 的最小累计位移（像素）。
 * 原来攒够 1px 就发：60Hz × 66px/s ≈ 1.1px/帧，等于每帧都发一次 IPC，
 * 透明置顶窗每帧 setPosition 会让 Windows 反复重合成桌面图层（桌面图标刷新 + 卡顿）。
 * 攒到 4px 再发，视觉上仍是连续散步，系统开销降到约 1/5。
 */
const ROAM_MIN_STEP_PX = 4;
/**
 * 位置校准容差（像素）：小于该偏差视为节流带来的正常滞后，不用 screenX 拉回，
 * 否则每 500ms 都会把窗口往回拽几像素，出现轻微抖动。
 */
const ROAM_SYNC_TOLERANCE_PX = 8;
/** 兜底节拍：rAF 正常时它不产生位移，只在 rAF 停摆时接管。 */
const ROAM_FALLBACK_MS = 120;
// 歇脚时长：走一段歇一段。歇得久一点，桌面才不会被连续重新合成。
const ROAM_PAUSE_MIN_MS = 2500;
const ROAM_PAUSE_MAX_MS = 7000;

let bubbleTimer = null;
let idleTimer = null;
/** 单一表情定时器：任何新表情先 clearTimeout，杜绝动画堆叠。 */
let reactTimer = null;
let dragging = false;
let rotating = false;
let moved = false;
let halfHidden = false;
let lastLine = '';

/**
 * 拖拽状态。
 *
 * 坐标一律不由渲染层计算。原因：本版 Electron 里
 *  - PointerEvent.screenX/screenY 实测恒等于 clientX/clientY（假值）；
 *  - window.screenX 相对指针事件存在不确定滞后，与 clientX 相加会错帧放大位移
 *    （实测出现过拖 120px 过冲成 376px）。
 * 可靠的做法是让主进程用 screen.getCursorScreenPoint() 跟着系统光标走，渲染层只
 * 负责「什么时候开始 / 结束拖拽」以及拖拽中的表情反馈。
 */
/** 抓取点（仅用于 5px 阈值判定，窗口未移动前 clientX 是可信的）。 */
let grabClientX = 0;
let grabClientY = 0;
/** 上一次 pointermove 的相对坐标（3D 旋转用）。 */
let lastClientX = 0;
let lastClientY = 0;
/** 是否已经通知主进程开始跟随。 */
let dragActive = false;


let appearance = { type: '2d', skin: DEFAULT_SKIN, model: '', style3d: 'vanguard-blue' };
/** 当前自定义角色的样式（缩放/位置/旋转/透明度/翻转/滤镜），来自主进程归一化数值。 */
let currentStyle = null;
/** 当前形象自称；由 applyAppearance 统一维护，所有含名字的气泡都从这里取。 */
let currentPetName = DEFAULT_PET_NAME;
/** 当前正在显示的欢迎气泡文案，换肤时用于原地改写而不新建定时器。 */
let welcomeBubbleText = '';
let buddy3d = null;
let ensurePromise = null;
/** 当前 3D 款式；仅款式变化才 dispose + 重建，同款重复设置不闪烁。 */
let currentStyle3d = null;
/** 款式重建代次：并发加载完成时若代次已变，丢弃旧实例，避免快速切换泄漏/黑屏。 */
let styleGeneration = 0;

/**
 * 显示气泡并在指定时间后自动隐藏。
 * @param {string} text 台词
 * @param {number} [duration] 显示时长（毫秒）
 */
function showBubble(text, duration = 2500) {
  if (!bubble) return;
  clearTimeout(bubbleTimer);
  bubble.textContent = String(text || '');
  bubble.classList.remove('is-hidden');
  bubbleTimer = setTimeout(() => {
    bubble.classList.add('is-hidden');
  }, duration);
}

/**
 * 显示启动欢迎气泡：名字取当前实际加载的形象。
 * @param {number} [duration] 显示时长（毫秒）
 */
function showWelcomeBubble(duration = 3200) {
  welcomeBubbleText = petWelcome(currentPetName);
  showBubble(welcomeBubbleText, duration);
}

/**
 * 统一表情/动作状态机：先清掉旧 timer，再设置新 class，结束统一回 idle。
 * @param {string} expression 表情名（happy/wink/surprised/idle）
 * @param {string} action 动作名（bounce/tilt/wave 或空）
 * @param {string} [line] 可选气泡台词
 * @param {number} [duration] 持续时间
 */
function setReaction(expression, action, line = '', duration = REACT_DURATION_MS) {
  if (!buddy) return;
  clearTimeout(reactTimer);
  const safeExpression = EXPRESSIONS.includes(expression) || expression === 'idle' ? expression : 'idle';
  const safeAction = ACTIONS.includes(action) ? action : '';
  // 保留拖拽/旋转状态类，避免动画事件把 is-dragging 冲掉造成视觉跳变。
  const dragClass = dragging || rotating ? ' is-dragging' : '';
  buddy.className = `buddy expr-${safeExpression}${safeAction ? ` anim-${safeAction}` : ''}${dragClass}`;
  if (line) showBubble(line);
  reactTimer = setTimeout(() => {
    if (!dragging && !rotating) buddy.className = 'buddy expr-idle';
  }, duration);
}

/* ───────────────── v3.4.0：桌面文件互动 ───────────────── */
let activeFileTask = null;
let carriedFile = null;
let fileAnimTimer = null;
let lastFileEvent = null;
/** 动态鼠标穿透当前状态；提前声明供举起文件按钮使用。 */
let mouseIgnored = false;

function fileAction(payload) {
  return unwrap(window.buddyAPI.fileInteractionAction(payload)).then((result) => {
    if (!result.ok) showBubble(`文件操作失败：${result.error.message}`, 3200);
    return result;
  }).catch((error) => {
    showBubble(`文件操作失败：${error.message}`, 3200);
    return { ok: false, error };
  });
}

function showCarriedFile(file) {
  carriedFile = file;
  const box = $('#carried-file');
  const icon = $('#carried-file-icon');
  const name = $('#carried-file-name');
  if (!box || !icon || !name) return;
  const ext = String(file && file.ext || '').toLowerCase();
  icon.textContent = file && file.isDir ? '▣' : (['.png','.jpg','.jpeg','.webp','.gif'].includes(ext) ? '▧' : '▤');
  name.textContent = file ? file.name : '文件';
  box.classList.remove('is-hidden');
  box.setAttribute('aria-hidden', 'false');
  buddy?.classList.add('is-carrying');
}

function hideCarriedFile() {
  carriedFile = null;
  $('#carried-file')?.classList.add('is-hidden');
  $('#carried-file')?.setAttribute('aria-hidden', 'true');
  buddy?.classList.remove('is-carrying');
}

// v3.4.5：点击举着的文件图标直接放下，不依赖右键菜单或托盘。
// activeFileTask 只表示「上一次动画回执」；carryDone 到达后必须清空，
// 否则举起动画留下的 id 会让这里永远静默 return（实测点击无效的根因）。
const carriedButton = $('#carried-file');
carriedButton?.addEventListener('pointerenter', () => {
  // 动态穿透时先把窗口摘成可接收事件，避免按下瞬间 IPC 还没切回来。
  // 走统一的 applyMouseIgnore：状态已是非穿透时不再重复发 IPC。
  applyMouseIgnore(false);
});
carriedButton?.addEventListener('click', (event) => {
  event.preventDefault();
  event.stopPropagation();
  if (!carriedFile) return;
  applyMouseIgnore(false);
  activeFileTask = carriedFile.id || null;
  setReaction('happy', 'bounce', '好嘞，放下来～', 900);
  fileAction({ action: 'place' });
});

function closeChompFx() {
  const fx = $('#chomp-fx');
  fx?.classList.remove('is-active');
  fx?.classList.add('is-hidden');
  buddy?.classList.remove('is-chomping');
}

/** 播放「大嘴巴吞入 → 吐出」动画，结束后通知主进程恢复文件。 */
function playChomp(id, file) {
  const fx = $('#chomp-fx');
  const icon = $('#chomp-file');
  if (!fx || !icon) {
    fileAction({ id, action: 'chompDone' });
    return;
  }
  closeChompFx();
  activeFileTask = id;
  const ext = String(file && file.ext || '').toLowerCase();
  icon.textContent = file && file.isDir ? '▣' : (['.png','.jpg','.jpeg','.webp','.gif'].includes(ext) ? '▧' : '▤');
  fx.setAttribute('aria-hidden', 'false');
  fx.classList.remove('is-hidden');
  buddy?.classList.add('is-chomping');
  // 强制重排，确保连续两次吞吐时动画从头播放。
  void fx.offsetWidth;
  fx.classList.add('is-active');
  showBubble(`啊呜！把「${file.name}」吞进去啦，等下还给你～`, 1900);
  clearTimeout(fileAnimTimer);
  fileAnimTimer = setTimeout(() => {
    fileAction({ id, action: 'chompDone' });
    closeChompFx();
    fx.setAttribute('aria-hidden', 'true');
    activeFileTask = null;
    setReaction('happy', 'bounce', `呸！「${file.name}」原样吐出来啦`, 1800);
  }, 2450);
}

function syncFileConfirm() {
  const input = $('#file-confirm-phrase');
  const ok = $('#file-confirm-ok');
  if (ok) ok.disabled = !input || input.value.trim() !== '永久删除';
}

function closeFileConfirm() {
  $('#file-confirm')?.classList.add('is-hidden');
  activeFileTask = null;
}

function handleFileInteraction(payload = {}) {
  lastFileEvent = { ...payload };
  const { type, id, file, message } = payload;
  if (type === 'carryLift') {
    activeFileTask = id;
    setReaction('happy', 'bounce', `我来举起「${file.name}」～`, 1100);
    showCarriedFile(file);
    clearTimeout(fileAnimTimer);
    fileAnimTimer = setTimeout(() => fileAction({ id, action: 'carryLifted' }), 700);
    return;
  }
  if (type === 'carryDone') {
    // 举起动画已收尾：必须释放 activeFileTask，否则点击文件图标会被误判为忙。
    activeFileTask = null;
    showBubble(`举好啦！点我左边举着的文件图标就能放下，或点托盘图标 →「放下「${file.name}」到桌面」`, 4600);
    return;
  }
  if (type === 'placeDrop') {
    activeFileTask = id;
    setReaction('happy', 'bounce', `放在这里～`, 900);
    clearTimeout(fileAnimTimer);
    fileAnimTimer = setTimeout(() => fileAction({ id, action: 'placeDropped' }), 650);
    return;
  }
  if (type === 'placeDone') {
    hideCarriedFile();
    activeFileTask = null;
    setReaction('happy', 'bounce', '放下啦！文件已经回到桌面', 1500);
    return;
  }
  if (type === 'chompStart') {
    playChomp(id, file);
    return;
  }
  if (type === 'chompDone') {
    closeChompFx();
    activeFileTask = null;
    return;
  }
  if (type === 'destroyConfirm') {
    activeFileTask = id;
    const modal = $('#file-confirm');
    const fileLabel = $('#file-confirm-file');
    const phrase = $('#file-confirm-phrase');
    if (fileLabel) fileLabel.textContent = `${file.name}${file.isDir ? '（文件夹）' : ''}`;
    if (phrase) phrase.value = '';
    syncFileConfirm();
    modal?.classList.remove('is-hidden');
    setTimeout(() => phrase?.focus(), 30);
    return;
  }
  if (type === 'destroyImpact') {
    closeFileConfirm();
    buddy?.classList.add('is-destroying');
    showBubble(`摧毁「${file.name}」！`, 1200);
    clearTimeout(fileAnimTimer);
    fileAnimTimer = setTimeout(() => {
      buddy?.classList.remove('is-destroying');
      buddy?.classList.add('is-smashing');
      $('#smash-fx')?.classList.remove('is-hidden');
      fileAnimTimer = setTimeout(() => {
        fileAction({ id, action: 'destroyImpactDone' });
        $('#smash-fx')?.classList.add('is-hidden');
        buddy?.classList.remove('is-smashing');
      }, 380);
    }, 620);
    return;
  }
  if (type === 'destroyDone') {
    hideCarriedFile();
    activeFileTask = null;
    setReaction('surprised', 'bounce', '已经粉碎并永久删除。', 1800);
    return;
  }
  if (type === 'error') {
    closeFileConfirm();
    hideCarriedFile();
    closeChompFx();
    buddy?.classList.remove('is-destroying', 'is-smashing');
    showBubble(message || '文件互动失败', 3600);
  }
}

window.buddyAPI?.onFileInteraction?.(handleFileInteraction);
$('#file-confirm-phrase')?.addEventListener('input', syncFileConfirm);
$('#file-confirm-phrase')?.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !$('#file-confirm-ok')?.disabled) $('#file-confirm-ok')?.click();
});
$('#file-confirm-cancel')?.addEventListener('click', () => {
  const id = activeFileTask;
  closeFileConfirm();
  if (id) fileAction({ id, action: 'destroyCancelled' });
});
$('#file-confirm-ok')?.addEventListener('click', () => {
  const id = activeFileTask;
  const phrase = $('#file-confirm-phrase')?.value.trim();
  if (!id || phrase !== '永久删除') return;
  fileAction({ id, action: 'destroyConfirmed', phrase });
  closeFileConfirm();
});

/** 执行一次随机点击反馈：表情 + 动作 + 台词，结束后回 idle。 */
function react() {
  const line = randomPick([...STRINGS.PET_LINES], lastLine);
  lastLine = line;
  const expression = randomPick([...EXPRESSIONS]);
  const action = randomPick([...ACTIONS]);
  setReaction(expression, action, line);
}

/**
 * 若处于停靠状态则恢复完整显示。
 * @param {boolean} [celebrate] 是否为主动戳醒（播放弹跳+台词）
 */
function restoreFromEdge(celebrate = false) {
  if (!halfHidden) return;
  halfHidden = false;
  document.body.classList.remove('is-half-hidden');
  syncRenderActivity();
  unwrap(window.buddyAPI.restore());
  if (celebrate) {
    setReaction('happy', 'bounce', randomPick(['嘿！又被你抓到啦～', '我就在这儿等你呢！', '嘿哈，出来啦～']), 900);
    buddy3d?.playEmote?.('happy', 900);
  }
}

/**
 * 动态加载 3D 模块并显示加载占位；失败时回退 2D。
 * @returns {Promise<boolean>} 是否成功进入 3D
 */
async function ensure3D() {
  if (buddy3d && canvas3d) return true;
  if (ensurePromise) return ensurePromise;
  if (!canvas3d) return false;
  loading3d?.classList.remove('is-hidden');
  ensurePromise = (async () => {
    try {
      // 唯一动态 import：默认 2D 路径不会执行这一行。
      const generation = styleGeneration;
      const { createBuddy3D, attachRenderControl } = await import('./buddy3d.js');
      const instance = await createBuddy3D(canvas3d, { style3d: currentStyle3d });
      // 挂载 pause/resume/setPaused；桩实例未提供该导出时静默跳过（向后兼容）。
      attachRenderControl?.(instance, canvas3d);
      // 快速切换款式时旧代次的加载结果必须丢弃，否则会把已 dispose 的场景挂回来。
      if (generation !== styleGeneration) {
        instance?.dispose?.();
        return false;
      }
      buddy3d = instance;
      buddy3d.setSize(canvas3d.clientWidth || 172, canvas3d.clientHeight || 152);
      // 若创建期间窗口已隐藏 / 贴边，立即按当前状态暂停，不引入额外循环。
      syncRenderActivity();
      canvas3d.classList.remove('is-hidden');
      buddyShell?.classList.add('is-hidden');
      buddyImg?.classList.add('is-hidden');
      // N12 P1：用户模型存在时尝试加载，失败保留程序化形象。
      if (appearance.model && typeof buddy3d.loadGLB === 'function') {
        const loaded = await buddy3d.loadGLB(appearance.model);
        if (!loaded) showBubble('自定义 3D 模型加载失败，已使用程序化形象。', 2600);
      }
      return true;
    } catch {
      buddy3d?.dispose?.();
      buddy3d = null;
      canvas3d.classList.add('is-hidden');
      // 先落回 2D 状态再恢复渲染位：applyImageSkin 依赖 appearance.type === '2d'，
      // 顺序颠倒会把立绘隐藏并清掉 src（旧实现正是如此）。
      appearance.type = '2d';
      buddy?.setAttribute('data-mode', '2d');
      // 3D 部分成功时（第 162/163 行）已隐藏 SVG 壳与立绘，失败回退必须还原，
      // 否则 canvas / 立绘 / SVG 三者全隐藏，窗口一片空白。
      buddyShell?.classList.remove('is-hidden');
      // 按当前皮肤恢复 2D 立绘；立绘若也加载失败，applyImageSkin 的 onerror 再回退 SVG。
      applyImageSkin(appearance.skin);
      showBubble('3D 形象加载失败，已切回 2D。', 2600);
      return false;
    } finally {
      loading3d?.classList.add('is-hidden');
      ensurePromise = null;
    }
  })();
  return ensurePromise;
}

/**
 * 切换立绘 / SVG 渲染位：立绘用 <img> 展示（APNG 自动播放），加载失败回退 SVG。
 * user:<uuid> 自定义角色走 buddy://userdata 只读协议（文件名是随机 UUID，无穿越风险）。
 * @param {string} skin 皮肤名
 */
function applyImageSkin(skin) {
  if (!buddyImg) return;
  const isUserSkin = typeof skin === 'string' && USER_SKIN_RE.test(skin);
  const useImage = appearance.type === '2d' && (IMAGE_SKINS.includes(skin) || isUserSkin);
  buddy?.setAttribute('data-image', useImage ? '1' : '0');
  if (!useImage) {
    buddyImg.classList.add('is-hidden');
    buddyImg.removeAttribute('src');
    return;
  }
  const src = isUserSkin
    ? `buddy://userdata/${ROLE_DIR}/${skin.slice(USER_SKIN_PREFIX.length)}.png`
    : `./skins/${skin}.png`;
  if (buddyImg.getAttribute('src') !== src) {
    buddyImg.onerror = () => {
      // 素材缺失/被删除时不让桌宠消失：回退内置 SVG 形象。
      buddyImg.classList.add('is-hidden');
      buddy?.setAttribute('data-image', '0');
      buddyShell?.classList.remove('is-hidden');
      showBubble('立绘加载失败，已切回默认形象。', 2600);
    };
    buddyImg.setAttribute('src', src);
  }
  buddyImg.classList.remove('is-hidden');
  // 自定义角色的样式（缩放/位置/旋转/透明度/翻转/滤镜）只在图片立绘上生效。
  applyImageStyle(isUserSkin && appearance.type === '2d' ? currentStyle : null);
}

/**
 * 把角色样式应用到立绘图片。
 *
 * 用 CSS 独立变换属性 scale / rotate / translate（Chromium 104+，Electron 20 即支持），
 * 它们与现有 transform 动画（bounce/tilt/wave/drag）叠加而不互相覆盖；
 * filter 保留原有 drop-shadow 再拼接用户的亮度/对比度/饱和度/色相。
 * 传 null 时清空全部自定义样式（切回内置皮肤或 3D）。
 * @param {object|null} style 归一化样式
 * @returns {void}
 */
function applyImageStyle(style) {
  if (!buddyImg || !buddyImg.style || typeof buddyImg.style.setProperty !== 'function') return;
  if (!style || typeof style !== 'object') {
    buddyImg.style.removeProperty('scale');
    buddyImg.style.removeProperty('rotate');
    buddyImg.style.removeProperty('translate');
    buddyImg.style.removeProperty('opacity');
    buddyImg.style.removeProperty('filter');
    return;
  }
  const num = (key, def) => {
    const value = Number(style[key]);
    return Number.isFinite(value) ? value : def;
  };
  const scale = num('scale', 1);
  const flip = num('flipX', 0) >= 0.5 ? -1 : 1;
  buddyImg.style.setProperty('scale', `${(scale * flip).toFixed(3)}`);
  buddyImg.style.setProperty('rotate', `${num('rotate', 0).toFixed(1)}deg`);
  buddyImg.style.setProperty('translate', `${num('offsetX', 0).toFixed(1)}px ${num('offsetY', 0).toFixed(1)}px`);
  buddyImg.style.setProperty('opacity', num('opacity', 1).toFixed(2));
  const filter = 'drop-shadow(0 6px 8px rgba(8, 10, 34, 0.28)) '
    + `brightness(${num('brightness', 1).toFixed(2)}) `
    + `contrast(${num('contrast', 1).toFixed(2)}) `
    + `saturate(${num('saturate', 1).toFixed(2)}) `
    + `hue-rotate(${num('hue', 0).toFixed(1)}deg)`;
  buddyImg.style.setProperty('filter', filter);
}

/**
 * 播放奶蛙的「捧腹大笑」动画：临时把立绘替换为 laugh.png（APNG 循环），
 * 到时或被打断时恢复当前皮肤立绘。仅 2D 奶蛙皮肤下由双击触发。
 */
function triggerFrogLaugh() {
  if (!buddyImg) return;
  laughing = true;
  clearTimeout(laughTimer);
  if (buddyImg.getAttribute('src') !== FROG_LAUGH_SRC) {
    // 大笑素材缺失时不让桌宠消失：清掉大笑定时器与本次表情状态机定时器，
    // 复位状态后再退回当前皮肤立绘，避免回退后仍挂着悬挂 timer。
    buddyImg.onerror = () => {
      if (laughTimer) clearTimeout(laughTimer);
      laughTimer = null;
      if (laughReactTimer !== null && reactTimer === laughReactTimer) {
        clearTimeout(reactTimer);
        reactTimer = null;
      }
      laughReactTimer = null;
      laughing = false;
      applyImageSkin(appearance.skin);
    };
    buddyImg.setAttribute('src', FROG_LAUGH_SRC);
  }
  buddyImg.classList.remove('is-hidden');
  // 大笑素材自带全身动作，只配台词，不再叠加 bounce 等整图变换。
  setReaction('happy', '', randomPick(['哇哈哈——太逗啦！', '哈哈哈哈，笑到肚子疼！', '噗哈哈哈，别闹啦～']), FROG_LAUGH_MS);
  laughReactTimer = reactTimer;
  laughTimer = setTimeout(() => {
    laughTimer = null;
    laughReactTimer = null;
    laughing = false;
    applyImageSkin(appearance.skin);
  }, FROG_LAUGH_MS);
}

/** 结束大笑并恢复当前皮肤立绘（幂等）。同时清掉本次大笑的两个定时器。 */
function stopLaugh() {
  if (laughTimer) {
    clearTimeout(laughTimer);
    laughTimer = null;
  }
  // 仅当 reactTimer 仍是本次大笑那条时才清理，避免打断期间插入的其它表情。
  if (laughReactTimer !== null && reactTimer === laughReactTimer) {
    clearTimeout(reactTimer);
    reactTimer = null;
  }
  laughReactTimer = null;
  if (!laughing) return;
  laughing = false;
  applyImageSkin(appearance.skin);
}

/** 应用桌宠底部三快捷入口的隐藏设置。 */
function applyQuickBarVisibility(hidden) {
  const bar = document.querySelector('.quick-bar');
  if (bar) bar.classList.toggle('is-hidden-by-setting', hidden === true);
}

/**
 * 应用形象配置：换肤即时生效；2D/3D 切换按需加载且释放资源。
 * @param {object} config AppearanceConfig
 */
function applyAppearance(config) {
  if (!config || typeof config !== 'object') return;
  applyQuickBarVisibility(config.hideQuickBar);
  // 换肤 / 切 3D 会替换渲染位：先结束大笑并清掉 laughTimer，
  // 否则 1.6s 后的旧 timer 仍会按新 appearance 重新覆盖立绘，状态互相踩踏。
  // stopLaugh 幂等且不回调本函数，不会递归。
  stopLaugh();
  const isUserSkin = typeof config.skin === 'string' && USER_SKIN_RE.test(config.skin);
  const skin = isUserSkin
    ? config.skin
    : (SKINS.includes(config.skin) ? config.skin : DEFAULT_SKIN);
  const type = config.type === '3d' ? '3d' : '2d';
  const nextStyle3d = typeof config.style3d === 'string' && config.style3d
    ? config.style3d
    : 'vanguard-blue';
  appearance = {
    type,
    skin,
    model: typeof config.model === 'string' ? config.model : '',
    style3d: nextStyle3d
  };
  // 角色样式广播：只在携带 style 时更新，避免普通换肤/改名广播把样式清空。
  if (config.style && typeof config.style === 'object') currentStyle = config.style;
  // 改名广播携带的 petName 是主进程解析好的真名；历史气泡不回溯（裁决 4）。
  currentPetName = typeof config.petName === 'string' && config.petName.trim()
    ? config.petName.trim().slice(0, 40)
    : petNameFor(appearance);
  // 欢迎气泡仍在显示时同步改掉自称；不重建定时器，气泡仍按原定时间收起。
  if (welcomeBubbleText && bubble && !bubble.classList.contains('is-hidden')
      && bubble.textContent === welcomeBubbleText) {
    welcomeBubbleText = petWelcome(currentPetName);
    bubble.textContent = welcomeBubbleText;
  }
  buddy?.setAttribute('data-skin', skin);
  buddy?.setAttribute('data-mode', type);
  applyImageSkin(skin);

  if (type === '2d') {
    styleGeneration += 1;
    ensurePromise = null;
    if (buddy3d) {
      buddy3d.dispose();
      buddy3d = null;
    }
    currentStyle3d = null;
    canvas3d?.classList.add('is-hidden');
    // 2D 时统一还原 SVG 回退壳的类状态：立绘由 data-image="1" 的 CSS 隐藏，
    // 立绘加载失败时 onerror 才能真正显示回退壳。四套皮肤全在 IMAGE_SKINS 中，
    // 旧实现的 if (!IMAGE_SKINS.includes(skin)) 恒为假，属于死分支。
    buddyShell?.classList.remove('is-hidden');
    loading3d?.classList.add('is-hidden');
    return;
  }
  // 3D：仅款式变化才 dispose + 重建；同款重复 setAppearance 不重建，避免闪烁。
  if (buddy3d && currentStyle3d !== nextStyle3d) {
    styleGeneration += 1;
    ensurePromise = null;
    buddy3d.dispose();
    buddy3d = null;
  }
  currentStyle3d = nextStyle3d;
  ensure3D();
}

/**
 * 面板联动表情：携带 ts 的事件超过 2 秒直接丢弃；单 timer 防堆叠。
 * @param {object} payload PetEmotePayload
 */
function playEmote(payload) {
  if (!payload || typeof payload !== 'object') return;
  const ts = Number(payload.ts);
  if (Number.isFinite(ts) && ts > 0 && Date.now() - ts > EMOTE_MAX_AGE_MS) return;
  const emote = EMOTE_EXPRESSIONS[payload.emote] ? payload.emote : 'idle';
  const action = payload.action || EMOTE_ACTIONS[emote] || '';
  const bubbleText = typeof payload.bubble === 'string' ? payload.bubble : '';
  setReaction(EMOTE_EXPRESSIONS[emote], action, bubbleText, REACT_DURATION_MS);
  buddy3d?.playEmote?.(emote, REACT_DURATION_MS);
}

buddy?.addEventListener('pointerdown', (event) => {
  const isMouse = event.pointerType === 'mouse';
  const isLeft = !isMouse || event.button === 0;
  const isRight = isMouse && event.button === 2;
  if (isMouse && !isLeft && !isRight) return;
  if (!isLeft && !isRight) return;
  // N05/Q1：3D 下右键或 Shift+左键旋转；2D 下右键行为与旧版一致（忽略）。
  const wantsRotate = appearance.type === '3d' && (isRight || (isLeft && event.shiftKey));
  if (isRight && !wantsRotate) return;
  event.preventDefault();
  dragging = !wantsRotate;
  rotating = wantsRotate;
  moved = false;
  dragActive = false;
  grabClientX = lastClientX = event.clientX;
  grabClientY = lastClientY = event.clientY;
  buddy.classList.add('is-dragging');
  try {
    buddy.setPointerCapture(event.pointerId);
  } catch {
    // 某些浏览器在指针已释放时会抛错，忽略即可。
  }
  // 先归位再跟手：跟手的偏移由主进程在 dragStart 时按归位后的窗口计算。
  restoreFromEdge();

  // 奶蛙彩蛋：大笑态优先短路。任何一次按下都立即恢复主立绘，并清空连击窗口，
  // 避免 420ms 内的第三次按下被判成"又一次双击"而把大笑续期（而非结束）。
  if (laughing) {
    stopLaugh();
    lastTapAt = 0;
  } else {
    const now = Date.now();
    const isDoubleTap = now - lastTapAt <= DOUBLE_TAP_WINDOW_MS;
    lastTapAt = now;
    if (isDoubleTap && appearance.type === '2d' && appearance.skin === FROG_SKIN) {
      triggerFrogLaugh();
    } else {
      stopLaugh();
    }
  }
});

buddy?.addEventListener('pointermove', (event) => {
  if (!dragging && !rotating) return;

  const relDx = event.clientX - lastClientX;
  const relDy = event.clientY - lastClientY;
  lastClientX = event.clientX;
  lastClientY = event.clientY;

  if (!moved) {
    if (Math.hypot(event.clientX - grabClientX, event.clientY - grabClientY) <= DRAG_THRESHOLD) return;
    moved = true;
    // 拖拽不算双击：起手即重置连击窗口，避免"拖完立刻按下"误触发大笑。
    lastTapAt = 0;
    if (rotating) return;
    // 越过阈值才真正开始跟手，避免"点一下"也触发窗口跟随。
    dragActive = true;
    unwrap(window.buddyAPI.dragStart());
    // 起飞台词只在真正起拖的那一次出现，不随 pointermove 重复刷屏。
    showBubble(randomPick(['哇！飞起来啦～', '抓稳咯，起飞！', '咻——去哪儿呀？']), 1400);
    return;
  }

  if (rotating) {
    // 旋转模型：窗口不动，只吃光标相对位移，绝不触发跟手。
    buddy3d?.rotateBy?.(relDx, relDy);
  }
});

buddy?.addEventListener('pointerup', async (event) => {
  if (!dragging && !rotating) return;
  const wasRotating = rotating;
  const wasMoved = moved;
  const wasDragActive = dragActive;
  dragging = false;
  rotating = false;
  dragActive = false;
  buddy.classList.remove('is-dragging');
  try {
    buddy.releasePointerCapture(event.pointerId);
  } catch {
    // 忽略重复释放
  }
  if (wasRotating) return;

  if (!wasMoved) {
    // 大笑态由 triggerFrogLaugh 的 setReaction 独占：react() 会用随机 PET_LINES
    // 覆盖台词、把 duration 缩回 950ms，并叠加 anim-* 整图变换，必须整体跳过。
    if (laughing) return;
    react();
    return;
  }

  // 结束跟手：主进程停止跟随，并按系统光标的真实位置就地做贴边判定。
  const result = wasDragActive ? await unwrap(window.buddyAPI.dragEnd()) : { ok: false };
  const snapped = Boolean(result.ok && result.data && result.data.snapped);
  if (snapped) {
    halfHidden = true;
    document.body.classList.add('is-half-hidden');
    syncRenderActivity();
  }
  // 拖拽松手的反馈同样会覆盖 setReaction；大笑期间一律让位（dragEnd 仍照常执行）。
  if (laughing) return;
  if (snapped) {
    // 停靠后给个"探头挥手"的反馈，明确告诉用户 Buddy 还在、戳一下就回来。
    setReaction('wink', 'wave', randomPick(['我就在这儿～戳我一下！', '我先靠边歇会儿～', '没走远哦，戳我出来！']), 1400);
    buddy3d?.playEmote?.('happy', 1400);
  } else {
    // 普通松手（未停靠）：轻轻弹一下作为落地反馈。
    setReaction('happy', 'bounce', '', 700);
    buddy3d?.playEmote?.('happy', 700);
  }
});

buddy?.addEventListener('pointercancel', () => {
  const wasDragActive = dragActive;
  dragging = false;
  rotating = false;
  dragActive = false;
  buddy.classList.remove('is-dragging');
  // 拖拽被系统打断时必须通知主进程停止跟随，否则窗口会一直粘着光标跑。
  if (wasDragActive) unwrap(window.buddyAPI.dragEnd({ snap: false }));
});

buddy?.addEventListener('contextmenu', (event) => {
  // 3D 右键用于旋转，屏蔽系统菜单；2D 同样屏蔽以免误触。
  event.preventDefault();
});

// 停靠态露出的 Buddy 本体接收鼠标移入，弹跳着恢复完整显示。
document.body.addEventListener('pointermove', () => restoreFromEdge(true));
buddy?.addEventListener('pointerenter', () => restoreFromEdge(true));

/**
 * v3.4.4：动态鼠标穿透。透明窗口默认让鼠标落到桌面，只有真正可交互的元素
 * （角色本体 / 快捷栏 / 气泡 / 文件标签 / 确认框 / 举起文件按钮）才接收点击。
 * 用 document.elementFromPoint 判断落点，避免互动后整块 220x260 矩形挡住桌面。
 *
 * ── 性能与光标稳定性（v3.6.1 增量）──
 * 旧实现把判定直接挂在 document 的 pointermove 上，于是**每次鼠标移动**都会：
 *   1. 调用 document.elementFromPoint（强制同步布局，全窗口命中测试）；
 *   2. 在可交互 / 不可交互边界上翻转时发一次同步 IPC → 主进程
 *      petWindow.setIgnoreMouseEvents(bool, { forward: true })。
 * setIgnoreMouseEvents 是系统级窗口属性变更，在 Windows 上与 alwaysOnTop + 透明窗口
 * 组合时，窗口在「接收 / 不接收」之间反复翻转会重复转发 / 吞掉系统光标事件，
 * 表现为**光标抖动、乱飘**；窗口刚创建、初始状态与真实命中不一致时翻转最密集，
 * 正好对应「刚开启桌宠时最明显」。
 *
 * 现在改为：
 *   - 命中判定合并到每帧一次（rAF），pointermove 只记录坐标，不再逐事件跑命中测试；
 *   - 只有状态真正变化才下发 IPC（保留 shouldIgnore !== mouseIgnored 语义）；
 *   - 「变可交互」立即生效（不吞点击），「变穿透」需稳定 SETTLE 毫秒后才下发，
 *     加上启动稳定期，pointermove / pointerleave 交替不再造成高频翻转。
 *
 * 注意：主进程的 forward:true **必须保留**。窗口一旦真正穿透，渲染层就收不到任何
 * 指针事件，关闭 forward 会让穿透变成单向死锁（永远切不回可交互）。
 */
/** 无事件到达时用于兜底提交判定的延时（rAF 在窗口被遮挡时可能停摆）。 */
const PASS_THROUGH_FALLBACK_MS = 80;
/** 「变穿透」前需要连续稳定的时间：去抖，防止在角色边缘来回抖动时高频翻转。 */
const PASS_THROUGH_SETTLE_MS = 70;
/** 启动稳定期：窗口刚创建时初始状态与真实命中不一致，期间一律不下发穿透。 */
const PASS_THROUGH_STARTUP_MS = 700;

/** 最近一次 pointermove 的窗口内坐标（NaN 表示当前无有效落点）。 */
let passThroughX = NaN;
let passThroughY = NaN;
/** 指针当前是否在窗口内（pointerleave 会置 false）。 */
let pointerInside = false;
/** 已排队的 rAF 句柄（0 表示没有排队）。 */
let passThroughFrame = 0;
/** 已排队的兜底定时器（null 表示没有排队）。 */
let passThroughFallback = null;
/** 排队代次：rAF 与兜底定时器可能迟到，过期回调靠它丢弃。 */
let passThroughToken = 0;
/** 「期望穿透」状态开始连续成立的时间戳；0 表示尚未成立或已失效。 */
let ignoreCandidateSince = 0;
/** 穿透模块初始化时刻，用于启动稳定期。 */
const passThroughStartedAt = Date.now();

/**
 * 下发穿透状态：只有状态真正翻转才发 IPC。
 * 「变可交互」立即生效；「变穿透」需稳定 PASS_THROUGH_SETTLE_MS 且过了启动稳定期。
 * @param {boolean} shouldIgnore 期望的穿透状态
 * @returns {void}
 */
function applyMouseIgnore(shouldIgnore) {
  if (typeof window.buddyAPI?.petMouseIgnore !== 'function') return;
  const next = shouldIgnore === true;
  if (next === mouseIgnored) {
    // 状态与期望一致：清掉候选计时，下次翻转重新计时。
    ignoreCandidateSince = 0;
    return;
  }
  const now = Date.now();
  if (!next) {
    // 变可交互：立即下发，绝不吞掉用户点击。
    ignoreCandidateSince = 0;
    mouseIgnored = false;
    unwrap(window.buddyAPI.petMouseIgnore(false));
    return;
  }
  // 变穿透：启动稳定期内一律不下发（初始状态就是「可接收」，保持不变即可）。
  if (now - passThroughStartedAt < PASS_THROUGH_STARTUP_MS) {
    // 稳定期结束后要能自己收敛：继续排队，稳定期一过就按真实命中下发。
    scheduleMousePassThrough();
    return;
  }
  if (!ignoreCandidateSince) {
    ignoreCandidateSince = now;
    // 稳定期未满：继续排队，等稳定时间够了再判定一次。
    scheduleMousePassThrough();
    return;
  }
  if (now - ignoreCandidateSince < PASS_THROUGH_SETTLE_MS) {
    scheduleMousePassThrough();
    return;
  }
  ignoreCandidateSince = 0;
  mouseIgnored = true;
  unwrap(window.buddyAPI.petMouseIgnore(true));
}

/**
 * 提交一次穿透判定（每帧最多执行一次）。
 * @returns {void}
 */
function commitMousePassThrough() {
  if (typeof window.buddyAPI?.petMouseIgnore !== 'function') return;
  // 拖拽中 / 半隐藏恢复中：必须接收事件，否则会把桌面点击误放行。
  if (dragging || dragActive || halfHidden) {
    applyMouseIgnore(false);
    return;
  }
  // 指针已离开窗口：请求穿透（同样走去抖，不直接下发）。
  if (!pointerInside || !Number.isFinite(passThroughX) || !Number.isFinite(passThroughY)) {
    applyMouseIgnore(true);
    return;
  }
  const hit = document.elementFromPoint(passThroughX, passThroughY);
  const interactive = hit && hit.closest(
    '#buddy, .quick-bar, .bubble:not(.is-hidden), #carried-file:not(.is-hidden), #file-confirm:not(.is-hidden), #chomp-fx:not(.is-hidden)'
  );
  applyMouseIgnore(!interactive);
}

/**
 * v3.7.1：窗口被主进程移动后强制重判穿透。
 *
 * 背景（必须退出软件才能恢复点击的根因）：命中判定用的是**窗口内坐标**，
 * 而举起 / 放下 / 贴边 / 恢复都会由主进程直接 setPosition 移动窗口。窗口一动，
 * 渲染层缓存的 passThroughX/Y 与 `mouseIgnored` 全部相对新位置失效；更糟的是
 * 若此时指针已不在窗口内，就再也不会有 pointermove 触发重判，窗口会一直停在
 * 旧的「可交互」状态——220x260 的透明矩形永久吞掉桌面点击。
 *
 * 这里做三件事：丢弃失效坐标、跳过启动稳定期与去抖立即下发、并在指针不在
 * 窗口内时直接判为穿透。
 * @returns {void}
 */
function refreshMousePassThrough() {
  // 窗口位置已变，旧坐标一律作废。
  pointerInside = false;
  passThroughX = NaN;
  passThroughY = NaN;
  ignoreCandidateSince = 0;
  if (typeof window.buddyAPI?.petMouseIgnore !== 'function') return;
  if (dragging || dragActive || halfHidden) {
    applyMouseIgnore(false);
    return;
  }
  // 指针不在窗口内 → 立即穿透，不走去抖（去抖会依赖后续 pointermove，
  // 而穿透后窗口恰恰收不到它，形成死锁）。
  mouseIgnored = true;
  unwrap(window.buddyAPI.petMouseIgnore(true));
}

if (typeof window.buddyAPI?.onPetPassthroughRefresh === 'function') {
  window.buddyAPI.onPetPassthroughRefresh(() => refreshMousePassThrough());
}

/**
 * 排队一次穿透判定：同一帧内多次 pointermove 只判定一次。
 *
 * rAF 之外再挂一个兜底定时器，保证窗口被遮挡 / rAF 停摆时状态仍能最终一致。
 * 两者都可能「迟到」：兜底定时器先跑完后会重新排队，而旧的 rAF 回调随后才到。
 * 若不区分代次，迟到的旧回调会把新排队的兜底定时器 clearTimeout 掉，
 * 造成状态迟迟不收敛。因此用 passThroughToken 做代次校验，过期回调直接丢弃。
 * @returns {void}
 */
function scheduleMousePassThrough() {
  if (passThroughFrame || passThroughFallback !== null) return;
  passThroughToken += 1;
  const token = passThroughToken;
  const run = () => {
    // 过期回调：已被更新的排队取代，直接丢弃，绝不碰新排队的句柄。
    if (token !== passThroughToken) return;
    passThroughFrame = 0;
    if (passThroughFallback !== null) {
      clearTimeout(passThroughFallback);
      passThroughFallback = null;
    }
    commitMousePassThrough();
  };
  if (typeof requestAnimationFrame === 'function') {
    passThroughFrame = requestAnimationFrame(run);
  }
  passThroughFallback = setTimeout(run, PASS_THROUGH_FALLBACK_MS);
}

/**
 * pointermove 记录器：只存坐标并排队，不再逐事件做命中测试与 IPC。
 * @param {PointerEvent} [event] 指针事件
 * @returns {void}
 */
function syncMousePassThrough(event) {
  const x = Number(event && event.clientX);
  const y = Number(event && event.clientY);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return;
  passThroughX = x;
  passThroughY = y;
  pointerInside = true;
  scheduleMousePassThrough();
}
document.addEventListener('pointermove', syncMousePassThrough, { passive: true });
// 鼠标离开窗口：请求恢复穿透（走去抖路径，避免与 pointermove 交替抖动）。
document.addEventListener('pointerleave', () => {
  if (dragging || dragActive || halfHidden) return;
  pointerInside = false;
  passThroughX = NaN;
  passThroughY = NaN;
  scheduleMousePassThrough();
});

/**
 * v3.7.1：穿透死锁自检兜底。
 *
 * 即使主进程通知漏发（例如未来新增了别的窗口移动路径），也绝不允许窗口
 * 永久停在「不可交互」状态吞掉桌面点击。这里周期性核对：
 *   - 窗口自认「不可交互」（mouseIgnored === false）且不在拖拽 / 半隐藏；
 *   - 而最近一段时间内完全没有收到任何指针事件；
 * 就判定为「指针早已不在窗口内」，直接切回穿透。
 *
 * 之所以要这个兜底：穿透状态下渲染层收不到 pointermove，任何依赖指针事件的
 * 恢复逻辑都会死锁；只有不依赖事件的定时器能打破它。
 */
const PASS_THROUGH_WATCHDOG_MS = 1200;
/** 最近一次收到指针事件的时间戳。 */
let lastPointerEventAt = Date.now();
document.addEventListener('pointermove', () => { lastPointerEventAt = Date.now(); }, { passive: true });
document.addEventListener('pointerdown', () => { lastPointerEventAt = Date.now(); }, { passive: true });
setInterval(() => {
  if (typeof window.buddyAPI?.petMouseIgnore !== 'function') return;
  if (dragging || dragActive || halfHidden) return;
  // 已经穿透：正常状态，无需处理。
  if (mouseIgnored) return;
  // 不可交互但已经很久没有任何指针事件 → 指针必然不在窗口内。
  if (Date.now() - lastPointerEventAt < PASS_THROUGH_WATCHDOG_MS) return;
  refreshMousePassThrough();
}, PASS_THROUGH_WATCHDOG_MS);

$$('.quick-btn').forEach((button) => {
  button.addEventListener('click', () => {
    const tab = button.dataset.companion || 'phone';
    $$('.quick-btn').forEach((node) => node.classList.toggle('is-active', node === button));
    clearTimeout(quickActiveTimer);
    quickActiveTimer = setTimeout(() => button.classList.remove('is-active'), 1100);
    if (window.buddyAPI && typeof window.buddyAPI.companionOpen === 'function') {
      unwrap(window.buddyAPI.companionOpen(tab));
    }
  });
});

/* ───────── v3.6.2：自由 / 停留 模式实现 ───────── */

const modeButton = $('#pet-mode-toggle');
const modeLabel = $('#pet-mode-label');

/** 当前屏幕可用区域（窗口所在显示器）。 */
function roamBounds() {
  const s = window.screen || {};
  return {
    left: Number.isFinite(s.availLeft) ? s.availLeft : 0,
    top: Number.isFinite(s.availTop) ? s.availTop : 0,
    width: Number(s.availWidth) || 1280,
    height: Number(s.availHeight) || 720
  };
}

/** 随机挑一个「窗口完整落在可用区域内」的目标点；区域放不下时返回 null。 */
function pickRoamTarget() {
  const b = roamBounds();
  const w = Number(window.outerWidth) || 200;
  const h = Number(window.outerHeight) || 260;
  const maxX = b.left + b.width - w;
  const maxY = b.top + b.height - h;
  if (maxX <= b.left || maxY <= b.top) return null;
  return { x: b.left + Math.random() * (maxX - b.left), y: b.top + Math.random() * (maxY - b.top) };
}

/** 行走中的按钮微动效开关（只在状态变化时动 DOM，避免每帧写 class）。 */
let walkingShown = false;
function setWalking(on) {
  const next = on === true;
  if (next === walkingShown) return;
  walkingShown = next;
  if (modeButton) modeButton.classList.toggle('is-walking', next);
}

/**
 * 自由活动单帧：朝目标走一步，走到后歇脚再挑新目标。 @param {number} now 本帧时间戳
 *
 * 位置来源用「自己累加的 roamPos」为主、每 500ms 用 window.screenX/Y 校准一次：
 * window.screenX 是同步读取窗口位置，每帧读会打出大量同步 IPC，本身就是卡顿来源。
 */
function roamStep(now) {
  if (!roamRunning || petMode !== 'free') { stopRoam(); return; }
  // 注意：rAF 时间戳与 performance.now() 同源，绝不能和 Date.now() 混用，
  // 否则兜底节拍的「rAF 是否停摆」判断会永远为假。
  const ts = Number(now) || performance.now();
  const dt = roamLastTs ? Math.min(100, Math.max(0, ts - roamLastTs)) : 16;
  roamLastTs = ts;
  // 拖拽 / 旋转 / 搬运文件 / 停靠半隐藏 / 窗口不可见时一律让位，绝不和用户抢窗口。
  if (dragging || dragActive || rotating || activeFileTask || halfHidden
    || document.visibilityState === 'hidden') {
    roamTarget = null;
    roamPending = false;
    roamPos = null;
    setWalking(false);
    return;
  }
  const resync = !roamPos || ts - roamPosSyncAt > 500;
  if (resync) {
    const realX = Number(window.screenX);
    const realY = Number(window.screenY);
    if (Number.isFinite(realX) && Number.isFinite(realY)) {
      // v3.8.5：主进程节流会让真实位置比 roamPos 滞后几像素。偏差在容差内时
      // 不校准，否则每 500ms 把窗口往回拽一次，反而产生可见抖动。
      if (!roamPos || Math.abs(realX - roamPos.x) > ROAM_SYNC_TOLERANCE_PX
        || Math.abs(realY - roamPos.y) > ROAM_SYNC_TOLERANCE_PX) {
        roamPos = { x: realX, y: realY };
      }
    }
    roamPosSyncAt = ts;
  }
  if (!roamTarget) {
    if (ts < roamPauseUntil) return;
    roamTarget = pickRoamTarget();
    if (!roamTarget) { roamPauseUntil = ts + 2000; return; }
  }
  const dx = roamTarget.x - roamPos.x;
  const dy = roamTarget.y - roamPos.y;
  const distance = Math.hypot(dx, dy);
  if (!Number.isFinite(distance) || distance < 2) {
    roamTarget = null;
    roamCarry = 0;
    roamPauseUntil = ts + ROAM_PAUSE_MIN_MS + Math.random() * (ROAM_PAUSE_MAX_MS - ROAM_PAUSE_MIN_MS);
    setWalking(false);
    // v3.8.5：只在停下歇脚时复查一次穿透。行走期间用过期窗口内坐标做
    // elementFromPoint，命中结果会随窗口移动翻转，进而反复调用
    // setIgnoreMouseEvents（系统级属性变更）→ 桌面刷新。停下后坐标才可靠。
    scheduleMousePassThrough();
    return;
  }
  // 门闩：上一帧的移动还没被主进程消化，这一帧直接跳过 —— 堆积 IPC 正是卡顿的来源。
  if (roamPending) return;
  // 位移累加器：高刷新率屏（120/144/240Hz）每帧不足 1px，主进程取整后等于没动。
  // 累加到 ≥1px 再下发，速度与刷新率无关，也不会发出「取整后原地不动」的无效移动。
  roamCarry += (ROAM_SPEED_PX_PER_SEC * dt) / 1000;
  if (roamCarry < ROAM_MIN_STEP_PX) return;
  const step = Math.min(distance, roamCarry);
  roamCarry = 0;
  const moveX = (dx / distance) * step;
  const moveY = (dy / distance) * step;
  roamPending = true;
  setWalking(true);
  roamPos.x += moveX;
  roamPos.y += moveY;
  Promise.resolve(window.buddyAPI?.moveBy?.(moveX, moveY))
    .then(() => { roamPending = false; }, () => { roamPending = false; });
  // v3.8.5：不再在行走途中复查穿透。窗口移动时窗口内坐标已经失效，
  // 命中测试会随位置翻转并触发 setIgnoreMouseEvents（系统级窗口属性变更），
  // 与 setPosition 叠加就是「桌面全部刷新 + 卡顿」。复查只在停步时进行。
}

/** rAF 主循环。 @param {number} ts rAF 时间戳 */
function roamLoop(ts) {
  if (!roamRunning) return;
  roamStep(ts);
  if (roamRunning) roamFrame = requestAnimationFrame(roamLoop);
}

function startRoam() {
  if (roamRunning) return;
  roamRunning = true;
  roamTarget = null;
  roamPos = null;
  roamPosSyncAt = 0;
  roamCarry = 0;
  roamLastTs = 0;
  roamPending = false;
  roamPauseUntil = performance.now() + 600;
  document.body.classList.add('is-roaming');
  if (typeof requestAnimationFrame === 'function') roamFrame = requestAnimationFrame(roamLoop);
  // rAF 停摆（窗口被遮挡 / 最小化）时由兜底节拍接管，保证最终仍能收敛。
  roamFallback = setInterval(() => {
    const now = performance.now();
    if (now - roamLastTs > 300) roamStep(now);
  }, ROAM_FALLBACK_MS);
}

function stopRoam() {
  roamRunning = false;
  if (roamFrame) { cancelAnimationFrame(roamFrame); roamFrame = 0; }
  if (roamFallback !== null) { clearInterval(roamFallback); roamFallback = null; }
  roamTarget = null;
  roamPos = null;
  roamPosSyncAt = 0;
  roamCarry = 0;
  roamPending = false;
  roamLastTs = 0;
  setWalking(false);
  document.body.classList.remove('is-roaming');
}

/**
 * 应用活动模式（并可选持久化 / 气泡提示）。
 * @param {'stay'|'free'} mode 目标模式，非法值一律按 'stay' 处理
 * @param {{persist?: boolean, announce?: boolean}} [options]
 */
function applyPetMode(mode, options = {}) {
  const next = mode === 'free' ? 'free' : 'stay';
  petMode = next;
  if (modeButton) {
    modeButton.dataset.mode = next;
    modeButton.setAttribute('aria-pressed', next === 'free' ? 'true' : 'false');
  }
  if (modeLabel) modeLabel.textContent = next === 'free' ? '自由' : '停留';
  if (next === 'free') {
    // 停靠半隐藏时先恢复完整显示，否则只有半个身子在屏幕里走动。
    restoreFromEdge(false);
    startRoam();
  } else {
    stopRoam();
  }
  if (options.announce) {
    showBubble(next === 'free' ? '自由活动开始啦，我会在屏幕里溜达～' : '好，我就在这儿待着不动～', 2400);
  }
  if (options.persist && window.buddyAPI && typeof window.buddyAPI.settingsSet === 'function') {
    unwrap(window.buddyAPI.settingsSet({ general: { petMode: next } }));
  }
}

if (modeButton) {
  modeButton.addEventListener('click', (event) => {
    event.stopPropagation();
    applyPetMode(petMode === 'free' ? 'stay' : 'free', { persist: true, announce: true });
  });
}

window.buddyAPI?.onRemind?.((payload) => {
  const title = payload && payload.title ? payload.title : '你有一个到点提醒';
  showBubble(`⏰ ${title}`, 6000);
  playEmote({ emote: 'surprised', action: 'bounce', source: 'remind', ts: Date.now() });
});

// 面板设置切换形象后即时生效，无需重启。
window.buddyAPI?.onAppearanceChanged?.((payload) => applyAppearance(payload));

// 对话 / 回复 / 提醒联动：统一走单 timer 状态机。
window.buddyAPI?.onPetEmote?.((payload) => playEmote(payload));

/** 启动闲聊气泡定时器（幂等，避免可见性切换时重复注册）。 */
function startIdleTimer() {
  if (idleTimer !== null) return;
  idleTimer = setInterval(() => {
    if (!dragging && !rotating && bubble && bubble.classList.contains('is-hidden')) {
      showBubble(randomPick([...STRINGS.PET_LINES], lastLine), 2200);
    }
  }, IDLE_BUBBLE_INTERVAL_MS);
}

/** 停止闲聊气泡定时器（幂等）。 */
function stopIdleTimer() {
  if (idleTimer === null) return;
  clearInterval(idleTimer);
  idleTimer = null;
}

/**
 * 页面隐藏 / 贴边半隐藏时暂停 3D 渲染与闲聊轮询；可见时恢复且只启动一次。
 * 托盘隐藏、最小化由 visibilitychange 覆盖；贴边半隐藏沿用已有的 halfHidden 状态，
 * 无需新增 IPC 通道即可覆盖窗口「仍可见但只需露出小块」的场景。
 */
function syncRenderActivity() {
  const active = document.visibilityState !== 'hidden' && !halfHidden;
  buddy3d?.setPaused?.(!active);
  if (active) startIdleTimer();
  else stopIdleTimer();
}

document.addEventListener('visibilitychange', syncRenderActivity);
startIdleTimer();

window.addEventListener('beforeunload', () => {
  clearTimeout(bubbleTimer);
  clearTimeout(reactTimer);
  if (laughTimer) clearTimeout(laughTimer);
  stopIdleTimer();
  if (dragActive) unwrap(window.buddyAPI.dragEnd({ snap: false }));
  buddy3d?.dispose?.();
  buddy3d = null;
});

/**
 * 把文件直接拖到 Buddy 身上：交给主进程暂存并打开面板。
 * 拖拽期间给整个宠物窗加一层高亮，明确「松手就会接收」，避免用户以为没反应。
 */
document.addEventListener('dragover', (event) => {
  event.preventDefault();
  document.body.classList.add('is-file-over');
});

document.addEventListener('dragleave', (event) => {
  // 光标移出窗口才取消高亮；掠过内部元素不重置。
  if (event.relatedTarget === null) document.body.classList.remove('is-file-over');
});

document.addEventListener('drop', async (event) => {
  event.preventDefault();
  document.body.classList.remove('is-file-over');
  const file = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
  if (!file) return;
  if (!file.path) {
    showBubble('没拿到文件路径，试试在面板里用「添加文件」～', 3000);
    return;
  }
  const result = await unwrap(window.buddyAPI.docShare(file.path));
  if (result.ok) {
    const name = result.data && result.data.name ? result.data.name : '文件';
    setReaction('happy', 'bounce', `收到「${name}」！`);
    showBubble(`收到「${name}」，手机聊天里告诉我怎么改～`, 3200);
  } else {
    showBubble(`这个文件打不开：${result.error.message}`, 3200);
  }
});

// 启动时读取持久化配置：旧配置缺字段由主进程补齐，首次默认蓝紫 2D。
// 欢迎气泡必须等 applyAppearance 之后才生成，名字才与实际立绘一致。
unwrap(window.buddyAPI.getState()).then((result) => {
  if (result.ok && result.data && result.data.settings && result.data.settings.general) {
    applyQuickBarVisibility(result.data.settings.general.hideQuickBar);
    // v3.6.2：恢复上次的活动模式（缺字段 / 非法值由主进程归一化为 'stay'）。
    applyPetMode(result.data.settings.general.petMode);
  }
  const config = result.ok && result.data && result.data.settings
    ? result.data.settings.appearance
    : null;
  // user:<uuid> 角色的真名由主进程解析后下发，宠物窗直接消费字符串。
  const resolved = result.ok && result.data && typeof result.data.currentPetName === 'string'
    && result.data.currentPetName.trim()
    ? { ...(config || appearance), petName: result.data.currentPetName }
    : (config || appearance);
  // 当前自定义角色的样式由主进程随状态下发（归一化数值），宠物窗只消费。
  if (result.ok && result.data && result.data.currentRoleStyle) {
    resolved.style = result.data.currentRoleStyle;
  }
  applyAppearance(resolved);
  showWelcomeBubble();
});

window.__buddyFileInteraction = {
  state: () => ({
    activeTask: activeFileTask,
    lastEvent: lastFileEvent ? { ...lastFileEvent } : null,
    carriedFile: carriedFile ? { ...carriedFile } : null,
    confirmOpen: !document.querySelector('#file-confirm')?.classList.contains('is-hidden'),
    destroying: Boolean(buddy?.classList.contains('is-destroying')),
    smashing: Boolean(buddy?.classList.contains('is-smashing'))
  }),
  handleEvent: handleFileInteraction
};
