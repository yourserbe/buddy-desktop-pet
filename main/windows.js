'use strict';

/**
 * 窗口管理：宠物窗（透明/无边框/置顶）与单一复用的面板窗。
 * 贴边吸附判定、面板锚定均在 main 进程以主屏 workArea 为准。
 */

const path = require('node:path');
const { BrowserWindow, screen } = require('electron');
const {
  IPC,
  VIEWS,
  EDGE_SNAP,
  DRAG_TICK_MS,
  DRAG_TICK_MIN_MS,
  DRAG_TICK_MAX_MS,
  HALF_VISIBLE_PX,
  HIDDEN_OPACITY
} = require('./constants');

/**
 * 拖拽跟随节拍（毫秒）。
 *
 * 历史缺陷：DRAG_TICK_MS 曾忘记从 constants.js 导出，这里解构得到 undefined，
 * `setInterval(fn, undefined)` 被 Node 视为 1ms，实测 ~99Hz 驱动 setPosition，
 * 与系统光标渲染争抢 → 拖拽时光标发飘、桌宠卡顿。
 * 这里做二次钳制：即使常量再次缺失/被改坏，也绝不会退回 1ms 的失控高频。
 * @type {number}
 */
const DRAG_TICK_SAFE_MS = (() => {
  const DEFAULT_MS = 16;
  // 绝对下限：无论常量被改成什么，都不允许低于 8ms（≈125Hz），
  // 否则会重新退回与系统光标渲染争抢的高频 setPosition。
  const ABSOLUTE_FLOOR_MS = 8;
  const raw = Number(DRAG_TICK_MS);
  const low = Number.isFinite(Number(DRAG_TICK_MIN_MS)) ? Number(DRAG_TICK_MIN_MS) : DEFAULT_MS;
  const high = Number.isFinite(Number(DRAG_TICK_MAX_MS)) ? Number(DRAG_TICK_MAX_MS) : DEFAULT_MS;
  // 上下界自身也必须是有限值，否则 Math.min/Math.max 会产出 NaN → setInterval 退回 1ms。
  if (!Number.isFinite(raw)) return DEFAULT_MS;
  const clamped = Math.min(Math.max(low, high), Math.max(Math.min(low, high), Math.round(raw)));
  if (!Number.isFinite(clamped)) return DEFAULT_MS;
  return Math.max(ABSOLUTE_FLOOR_MS, clamped);
})();

const PRELOAD_PATH = path.join(__dirname, '..', 'preload', 'preload.js');
const PET_URL = 'buddy://app/pet/pet.html';
const PANEL_URL = 'buddy://app/panel/panel.html';
/** 加速悬浮球页面（v3.8.0）。 */
const BOOST_BALL_URL = 'buddy://app/boost-ball/boost-ball.html';
/** 实时延迟悬浮条页面（v4.0.0）。 */
const LATENCY_BAR_URL = 'buddy://app/latency-bar/latency-bar.html';
/**
 * 延迟悬浮条固定逻辑尺寸（DIP，与创建窗口和页面 CSS 一致）。
 * 与悬浮球同理：贴边/位置计算必须用它，不能读漂移中的 getBounds()。
 */
const LATENCY_BAR_WIDTH = 132;
const LATENCY_BAR_HEIGHT = 34;
/** 按键显示 HUD 页面（v5.2.0）。 */
const KEY_HUD_URL = 'buddy://app/key-display/key-display.html';
/**
 * 按键 HUD 逻辑尺寸：紧凑窗 / 全键窗，默认贴屏幕右上角，全程鼠标穿透，
 * 不遮挡游戏画面与点击。渲染层 CSS 按同尺寸排版。
 */
const KEY_HUD_WIDTH = 384;
const KEY_HUD_HEIGHT = 250;
const KEY_HUD_SIZES = Object.freeze({
  compact: { width: KEY_HUD_WIDTH, height: KEY_HUD_HEIGHT },
  full: { width: 720, height: 430 }
});
/**
 * 悬浮球逻辑尺寸（DIP，与创建窗口和页面 CSS 一致）。
 *
 * v3.9.0：实测 150% 缩放下每次 setPosition 都会让 getBounds().width 因 DPI
 * 取整漂移 +1 DIP，拖动几十帧后窗口宽度从 72 膨胀到 140+，贴边判定误以为
 * 窗口很宽，于是向右拖时球体提前停在离屏幕右边一百多像素的位置。
 * 贴边计算必须用这个固定尺寸，不能读漂移中的 getBounds()。
 */
const BOOST_BALL_SIZE = 72;
/** 进程管理小窗（v3.8.1）。 */
const TASK_MANAGER_URL = 'buddy://app/task-manager/task-manager.html';
/** 漫剧下载进度独立小窗（v3.8.2）。 */
const DOWNLOAD_PROGRESS_URL = 'buddy://app/download-progress/download-progress.html';
/** 抠图工作台（编辑器）页面。 */
const EDITOR_URL = 'buddy://app/cutout-editor/editor.html';

/**
 * 数值区间限制。
 * @param {number} value 输入值
 * @param {number} min 最小值
 * @param {number} max 最大值
 * @returns {number} 限制后的值
 */
function clamp(value, min, max) {
  const low = Math.min(min, max);
  const high = Math.max(min, max);
  return Math.min(Math.max(value, low), high);
}

/**
 * BrowserWindow.setPosition 的安全封装（v3.7.3）。
 *
 * 实测：Electron 的 setPosition 对入参做 **32 位整数**转换，以下情况会抛
 * `TypeError: Error processing argument at index N, conversion failure from …`：
 *   - 非整数（100.5 → index 1）
 *   - NaN / Infinity
 *   - 超出 int32 范围（3000000000）
 * 旧代码只校验 `Number.isFinite`，**整数性与范围都没校验**，因此仍可能抛错。
 * 抛错发生在 setInterval 回调里 → 变成 uncaughtException，且窗口**停在原地不移动**
 * （用户看到的「桌宠没有走过来」）。
 *
 * 这里统一：取整 → 校验有限性与 int32 范围 → try/catch 兜底。
 * 失败时**记录一次**现场（便于事后定位），绝不向上抛。
 *
 * @param {object} win BrowserWindow
 * @param {number} x 目标 X（DIP）
 * @param {number} y 目标 Y（DIP）
 * @param {string} [label] 调用点标签，仅用于日志
 * @returns {boolean} 是否成功下发
 */
const INT32_MIN = -2147483648;
const INT32_MAX = 2147483647;
let lastSetPositionWarnAt = 0;

function safeSetPosition(win, x, y, label = '', fixedSize = null) {
  if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) return false;
  const nx = Math.round(Number(x));
  const ny = Math.round(Number(y));
  const ok = Number.isFinite(nx) && Number.isFinite(ny)
    && nx >= INT32_MIN && nx <= INT32_MAX && ny >= INT32_MIN && ny <= INT32_MAX;
  if (!ok) {
    const now = Date.now();
    if (now - lastSetPositionWarnAt > 5000) {
      lastSetPositionWarnAt = now;
      console.warn(`[Buddy] setPosition 入参非法，已忽略（${label}）: x=${String(x)} y=${String(y)}`);
    }
    return false;
  }
  try {
    // 悬浮球专用：分数缩放下 setPosition 会让透明无边框窗宽度每次漂移，
    // 用 setBounds 同帧锁死 72×72，避免「看不见的透明矩形吞点击」。
    if (fixedSize && typeof win.setBounds === 'function') {
      // 数字 = 正方形（悬浮球 72×72）；对象 = 宽高独立（延迟悬浮条 132×34）。
      const size = typeof fixedSize === 'object' ? fixedSize : { width: fixedSize, height: fixedSize };
      win.setBounds({ x: nx, y: ny, width: size.width, height: size.height });
    } else {
      win.setPosition(nx, ny);
    }
    return true;
  } catch (error) {
    const now = Date.now();
    if (now - lastSetPositionWarnAt > 5000) {
      lastSetPositionWarnAt = now;
      console.warn(`[Buddy] setPosition 抛错已吞掉（${label}）: x=${nx} y=${ny} -> ${error && error.message}`);
    }
    return false;
  }
}

/**
 * 创建窗口管理器。
 * @returns {object} WindowManager
 */
function createWindowManager() {
  /** @type {BrowserWindow|null} */
  let petWindow = null;
  /** @type {BrowserWindow|null} */
  let panelWindow = null;
  /** @type {BrowserWindow|null} 抠图工作台（编辑器）单例窗。 */
  let editorWindow = null;
  /** @type {BrowserWindow|null} 加速悬浮球单例窗（v3.8.0）。 */
  let boostBallWindow = null;
  /** @type {BrowserWindow|null} 实时延迟悬浮条单例窗（v4.0.0）。 */
  let latencyBarWindow = null;
  /** @type {ReturnType<typeof setInterval>|null} 悬浮条拖拽跟随定时器。 */
  let latencyDragTimer = null;
  /** @type {{offsetX:number,offsetY:number}|null} 悬浮条拖拽起点。 */
  let latencyDragOrigin = null;
  /** @type {BrowserWindow|null} 按键显示 HUD 单例窗（v5.2.0）。 */
  let keyHudWindow = null;
  /** @type {'compact'|'full'} 当前 HUD 布局模式（v5.3.0）。 */
  let keyHudMode = 'compact';
  /** @type {ReturnType<typeof setInterval>|null} 按键 HUD 拖拽跟随定时器。 */
  let keyHudDragTimer = null;
  /** @type {{offsetX:number,offsetY:number}|null} 按键 HUD 拖拽起点。 */
  let keyHudDragOrigin = null;
  /** @type {boolean} 按键 HUD 是否锁定穿透（true=半透明且不可交互；false=可拖动调位置）。 */
  let keyHudLocked = true;
  /** @type {BrowserWindow|null} 进程管理小窗单例（v3.8.1）。 */
  let taskManagerWindow = null;
  /** @type {BrowserWindow|null} 漫剧下载进度小窗单例（v3.8.2）。 */
  let downloadWindow = null;
  /** @type {ReturnType<typeof setInterval>|null} 悬浮球拖拽跟随定时器。 */
  let boostDragTimer = null;
  /** @type {{x:number,y:number,startX:number,startY:number}|null} 悬浮球拖拽起点。 */
  let boostDragOrigin = null;
  /** @type {string|null} */
  let hiddenEdge = null;
  /** @type {object|null} */
  let preHideBounds = null;
  /**
   * 上一次真正下发给系统的鼠标穿透状态（含 forward 标志）。
   * 用于去重：setIgnoreMouseEvents 是系统级窗口属性变更，重复下发同一状态
   * 既浪费 IPC/系统调用，又会在 Windows 上造成无谓的命中测试翻转。
   * @type {{ignore: boolean, forward: boolean}|null}
   */
  let appliedMouseIgnore = null;

  /**
   * 下发鼠标穿透状态（带去重）。
   *
   * ⚠️ forward 必须恒为 true（v3.7.1 修复）。
   *
   * 旧实现允许调用方传 forward=false（moveToScreen / snapToEdge / restore /
   * setMouseIgnored 的半隐藏分支都这么传），一旦下发 `setIgnoreMouseEvents(false)`
   * （不带 options），窗口就变成「不穿透 **且不转发鼠标移动**」：
   *   - 渲染层再也收不到 pointermove，`commitMousePassThrough` 只能停在最后一次的
   *     旧坐标上，而 `mouseIgnored` 缓存仍是 true，于是永远不会再发「变穿透」；
   *   - 结果是 220x260 的整块透明矩形**永久**吃掉桌面点击，用户只能退出软件恢复。
   *   这正是「举起文件后屏幕一大片点不了」的根因。
   *
   * 因此这里不再接受 forward 参数：无论「变可交互」还是「变穿透」，都带
   * { forward: true }。forward 只影响「穿透时是否仍把鼠标移动转发给窗口」，
   * 保持 true 不会让窗口吞点击，只保证渲染层永远能自己切回穿透。
   *
   * @param {boolean} ignore 是否穿透
   * @returns {void}
   */
  function applyIgnoreMouseEvents(ignore) {
    if (!petWindow || petWindow.isDestroyed()) return;
    const nextIgnore = Boolean(ignore);
    if (appliedMouseIgnore && appliedMouseIgnore.ignore === nextIgnore) return;
    petWindow.setIgnoreMouseEvents(nextIgnore, { forward: true });
    appliedMouseIgnore = { ignore: nextIgnore, forward: true };
  }

  /** @returns {object} 主屏工作区 */
  function getWorkArea() {
    try {
      return screen.getPrimaryDisplay().workArea;
    } catch {
      return { x: 0, y: 0, width: 1280, height: 720 };
    }
  }

  /**
   * 取「指定屏幕坐标所在显示器」的工作区（v3.7.1）。
   *
   * 旧实现无论目标在哪都用主屏 workArea 做 clamp，多屏环境下文件在副屏时
   * Buddy 会被强行拉回主屏（用户看到的「乱定位」）。这里按点定位显示器，
   * 点不落在任何显示器上（异常坐标）时回退主屏，绝不抛错。
   *
   * @param {number} x 屏幕逻辑坐标 X
   * @param {number} y 屏幕逻辑坐标 Y
   * @returns {object} 该显示器的工作区
   */
  function getWorkAreaForPoint(x, y) {
    try {
      if (Number.isFinite(x) && Number.isFinite(y)
          && typeof screen.getDisplayNearestPoint === 'function') {
        const display = screen.getDisplayNearestPoint({ x: Math.round(x), y: Math.round(y) });
        if (display && display.workArea && display.workArea.width > 0 && display.workArea.height > 0) {
          return display.workArea;
        }
      }
    } catch { /* 读不到显示器信息时回退主屏 */ }
    return getWorkArea();
  }

  /** @returns {object} Electron webPreferences 安全基线 */
  function webPreferences() {
    return {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      devTools: false
    };
  }

  /** @returns {BrowserWindow} 宠物窗（复用） */
  function createPetWindow() {
    if (petWindow && !petWindow.isDestroyed()) return petWindow;
    const workArea = getWorkArea();
    // 新窗口的穿透状态必须从「未知」重新起步，否则去重缓存会让首次下发被跳过。
    appliedMouseIgnore = null;
    petWindow = new BrowserWindow({
      width: 220,
      height: 260,
      x: Math.round(workArea.x + workArea.width - 250),
      y: Math.round(workArea.y + workArea.height - 290),
      transparent: true,
      frame: false,
      resizable: false,
      movable: true,
      alwaysOnTop: true,
      skipTaskbar: true,
      hasShadow: false,
      fullscreenable: false,
      show: true,
      webPreferences: webPreferences()
    });
    petWindow.loadURL(PET_URL);
    return petWindow;
  }

  /** @returns {BrowserWindow} 面板窗（复用） */
  function createPanelWindow() {
    if (panelWindow && !panelWindow.isDestroyed()) return panelWindow;
    panelWindow = new BrowserWindow({
      width: 480,
      height: 640,
      minWidth: 400,
      minHeight: 480,
      frame: false,
      backgroundColor: '#10132b',
      resizable: true,
      alwaysOnTop: false,
      skipTaskbar: false,
      show: false,
      webPreferences: webPreferences()
    });
    panelWindow.loadURL(`${PANEL_URL}?view=chat`);
    return panelWindow;
  }

  /**
   * 加速悬浮球（v3.8.0）：72×72 透明置顶小球，独立单例窗。
   * 安全基线与宠物窗一致；不进系统任务栏，不影响任何页面路由。
   * @returns {BrowserWindow} 悬浮球窗口
   */
  function createBoostBallWindow() {
    if (boostBallWindow && !boostBallWindow.isDestroyed()) return boostBallWindow;
    const workArea = getWorkArea();
    boostBallWindow = new BrowserWindow({
      width: 72,
      height: 72,
      x: Math.round(workArea.x + workArea.width - 92),
      y: Math.round(workArea.y + workArea.height * 0.42),
      transparent: true,
      frame: false,
      resizable: false,
      movable: true,
      alwaysOnTop: true,
      skipTaskbar: true,
      hasShadow: false,
      fullscreenable: false,
      show: false,
      webPreferences: webPreferences()
    });
    // 锁死尺寸：阻止 setPosition 在分数缩放下把透明无边框窗越撑越宽。
    boostBallWindow.setMinimumSize(BOOST_BALL_SIZE, BOOST_BALL_SIZE);
    boostBallWindow.setMaximumSize(BOOST_BALL_SIZE, BOOST_BALL_SIZE);
    boostBallWindow.loadURL(BOOST_BALL_URL);
    boostBallWindow.on('closed', () => {
      boostDragStop();
      boostBallWindow = null;
    });
    return boostBallWindow;
  }

  /**
   * 实时延迟悬浮条（v4.0.0）：132×34 透明置顶小条，独立单例窗。
   * 默认 setIgnoreMouseEvents(true) 完全穿透，不挡游戏点击；需要拖动时由渲染层
   * 请求主进程临时解除穿透并用系统光标跟随（与悬浮球同款，避免 clientX 失效）。
   * @param {{x?:number,y?:number}|null} savedPos 持久化位置
   * @returns {BrowserWindow}
   */
  function createLatencyBarWindow(savedPos) {
    if (latencyBarWindow && !latencyBarWindow.isDestroyed()) return latencyBarWindow;
    const workArea = getWorkArea();
    const pos = savedPos && Number.isFinite(savedPos.x) && Number.isFinite(savedPos.y)
      && savedPos.x >= -8192 && savedPos.x <= 16384 && savedPos.y >= -8192 && savedPos.y <= 16384
      ? savedPos
      : { x: Math.round(workArea.x + workArea.width - LATENCY_BAR_WIDTH - 24), y: Math.round(workArea.y + 24) };
    latencyBarWindow = new BrowserWindow({
      width: LATENCY_BAR_WIDTH,
      height: LATENCY_BAR_HEIGHT,
      x: clamp(Math.round(pos.x), workArea.x, workArea.x + workArea.width - LATENCY_BAR_WIDTH),
      y: clamp(Math.round(pos.y), workArea.y, workArea.y + workArea.height - LATENCY_BAR_HEIGHT),
      transparent: true,
      frame: false,
      resizable: false,
      movable: true,
      alwaysOnTop: true,
      skipTaskbar: true,
      hasShadow: false,
      fullscreenable: false,
      show: false,
      webPreferences: webPreferences()
    });
    latencyBarWindow.setMinimumSize(LATENCY_BAR_WIDTH, LATENCY_BAR_HEIGHT);
    latencyBarWindow.setMaximumSize(LATENCY_BAR_WIDTH, LATENCY_BAR_HEIGHT);
    latencyBarWindow.loadURL(LATENCY_BAR_URL);
    latencyBarWindow.on('closed', () => {
      latencyDragStop();
      latencyBarWindow = null;
    });
    return latencyBarWindow;
  }

  /** @returns {BrowserWindow|null} 悬浮条窗口（可能尚未创建） */
  function getLatencyBarWindow() {
    return latencyBarWindow && !latencyBarWindow.isDestroyed() ? latencyBarWindow : null;
  }

  /**
   * 按设置显示 / 隐藏延迟悬浮条，并同步鼠标穿透状态。
   * @param {boolean} enabled 是否开启
   * @param {{locked?:boolean, position?:object}} [opts] 锁定（穿透）与位置
   */
  function applyLatencyBar(enabled, opts = {}) {
    if (!enabled) {
      latencyDragStop();
      if (getLatencyBarWindow()) latencyBarWindow.hide();
      return { visible: false };
    }
    const win = createLatencyBarWindow(opts.position);
    setLatencyBarMouseIgnored(opts.locked !== false);
    if (!win.isVisible()) win.show();
    return { visible: true };
  }

  /**
   * 设置悬浮条鼠标穿透：true = 完全不接收鼠标（不挡游戏）；false = 可拖动。
   * @param {boolean} ignored 是否穿透
   */
  function setLatencyBarMouseIgnored(ignored) {
    const win = getLatencyBarWindow();
    if (!win || typeof win.setIgnoreMouseEvents !== 'function') return { ignored: Boolean(ignored) };
    try { win.setIgnoreMouseEvents(Boolean(ignored)); } catch { /* 已销毁窗口忽略 */ }
    return { ignored: Boolean(ignored) };
  }

  /** 停止悬浮条拖拽跟随（幂等）。 */
  function latencyDragStop() {
    if (!latencyDragTimer) return;
    clearInterval(latencyDragTimer);
    latencyDragTimer = null;
  }

  /**
   * 悬浮条拖拽开始：临时解除穿透（如果锁定），并由主进程跟随系统光标。
   * @returns {{started:boolean, position:{x:number,y:number}}} 起点与状态
   */
  function latencyDragStart() {
    const win = getLatencyBarWindow();
    if (!win) return { started: false };
    latencyDragStop();
    setLatencyBarMouseIgnored(false);
    const cursor = screen.getCursorScreenPoint();
    const bounds = win.getBounds();
    if (!Number.isFinite(cursor.x) || !Number.isFinite(cursor.y)) return { started: false };
    let offsetX = cursor.x - bounds.x;
    let offsetY = cursor.y - bounds.y;
    if (offsetX < -20 || offsetX > bounds.width + 20 || offsetY < -20 || offsetY > bounds.height + 20) {
      offsetX = Math.round(bounds.width / 2);
      offsetY = Math.round(bounds.height / 2);
    }
    latencyDragOrigin = { offsetX, offsetY };
    latencyDragTimer = setInterval(() => {
      const bar = getLatencyBarWindow();
      if (!bar || !latencyDragOrigin) { latencyDragStop(); return; }
      const point = screen.getCursorScreenPoint();
      const [x, y] = bar.getPosition();
      if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return;
      const workArea = getWorkAreaForPoint(x, y);
      const nextX = clamp(Math.round(point.x - latencyDragOrigin.offsetX),
        workArea.x, workArea.x + workArea.width - LATENCY_BAR_WIDTH);
      const nextY = clamp(Math.round(point.y - latencyDragOrigin.offsetY),
        workArea.y, workArea.y + workArea.height - LATENCY_BAR_HEIGHT);
      if (nextX !== x || nextY !== y) {
        safeSetPosition(bar, nextX, nextY, 'latencyDrag', { width: LATENCY_BAR_WIDTH, height: LATENCY_BAR_HEIGHT });
      }
    }, DRAG_TICK_SAFE_MS);
    if (typeof latencyDragTimer.unref === 'function') latencyDragTimer.unref();
    return { started: true, position: { x: bounds.x, y: bounds.y } };
  }

  /**
   * 悬浮条拖拽结束：停跟随、恢复锁定穿透，回传最终位置供持久化。
   * @param {boolean} locked 结束后是否恢复穿透
   * @returns {{position:{x:number,y:number}}} 最终位置
   */
  function latencyDragEnd(locked = true) {
    latencyDragStop();
    latencyDragOrigin = null;
    setLatencyBarMouseIgnored(Boolean(locked));
    const win = getLatencyBarWindow();
    const [x, y] = win ? win.getPosition() : [-1, -1];
    return { position: { x: Math.round(x), y: Math.round(y) } };
  }

  /** @returns {BrowserWindow|null} 按键 HUD 窗口（可能尚未创建） */
  function getKeyHudWindow() {
    return keyHudWindow && !keyHudWindow.isDestroyed() ? keyHudWindow : null;
  }

  /**
   * 创建按键显示 HUD 单例窗（v5.2.0）。
   * 默认贴主屏右上角；永不抢焦点；鼠标穿透但转发事件，
   * 所以游戏点击照常落到游戏，同时页面仍能统计左右键 CPS。
   * @param {{x?:number,y?:number}|null} savedPos 持久化位置
   * @returns {BrowserWindow}
   */
  function createKeyHudWindow(savedPos, mode) {
    const existing = getKeyHudWindow();
    if (existing) return existing;
    const activeMode = KEY_HUD_SIZES[mode] ? mode : 'compact';
    const size = KEY_HUD_SIZES[activeMode];
    keyHudMode = activeMode;
    const workArea = getWorkArea();
    const hasSaved = savedPos && Number.isFinite(savedPos.x) && Number.isFinite(savedPos.y)
      && savedPos.x !== -1 && savedPos.y !== -1 // -1 是「自动定位」哨兵值
      && savedPos.x >= -8192 && savedPos.x <= 16384 && savedPos.y >= -8192 && savedPos.y <= 16384;
    const x = clamp(Math.round(hasSaved ? savedPos.x : workArea.x + workArea.width - size.width - 18),
      workArea.x, workArea.x + workArea.width - size.width);
    const y = clamp(Math.round(hasSaved ? savedPos.y : workArea.y + 18),
      workArea.y, workArea.y + workArea.height - size.height);
    keyHudWindow = new BrowserWindow({
      width: size.width,
      height: size.height,
      x,
      y,
      transparent: true,
      frame: false,
      resizable: false,
      movable: false,
      focusable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      hasShadow: false,
      fullscreenable: false,
      show: false,
      webPreferences: webPreferences()
    });
    keyHudWindow.setMinimumSize(size.width, size.height);
    keyHudWindow.setMaximumSize(size.width, size.height);
    keyHudWindow.loadURL(KEY_HUD_URL);
    keyHudWindow.setIgnoreMouseEvents(keyHudLocked, { forward: true });
    keyHudWindow.on('closed', () => {
      keyHudDragStop();
      keyHudLocked = true;
      keyHudWindow = null;
    });
    return keyHudWindow;
  }

  /** 按设置显示 / 隐藏按键 HUD，并在模式变化时切换窗口尺寸。 @returns {{visible:boolean}} */
  function applyKeyHud(enabled, opts = {}) {
    if (!enabled) {
      keyHudDragStop();
      keyHudLocked = true;
      if (getKeyHudWindow()) keyHudWindow.hide();
      return { visible: false };
    }
    const mode = KEY_HUD_SIZES[opts.mode] ? opts.mode : 'compact';
    const win = createKeyHudWindow(opts.position, mode);
    const size = KEY_HUD_SIZES[mode];
    if (keyHudMode !== mode) {
      keyHudDragStop();
      keyHudMode = mode;
      win.setMinimumSize(size.width, size.height);
      win.setMaximumSize(size.width, size.height);
      const bounds = win.getBounds();
      const area = getWorkArea();
      const nextX = clamp(bounds.x, area.x, area.x + area.width - size.width);
      const nextY = clamp(bounds.y, area.y, area.y + area.height - size.height);
      win.setBounds({ x: nextX, y: nextY, width: size.width, height: size.height });
    }
    if (!win.isVisible()) win.show();
    return { visible: true };
  }

  /** 停止按键 HUD 拖拽跟随（幂等）。 */
  function keyHudDragStop() {
    if (!keyHudDragTimer) return;
    clearInterval(keyHudDragTimer);
    keyHudDragTimer = null;
    keyHudDragOrigin = null;
  }

  /** 标题栏按下：主进程跟随系统光标移动 HUD。 */
  function keyHudDragStart() {
    const win = getKeyHudWindow();
    if (!win) return { started: false };
    keyHudDragStop();
    const cursor = screen.getCursorScreenPoint();
    const bounds = win.getBounds();
    if (!Number.isFinite(cursor.x) || !Number.isFinite(cursor.y)) return { started: false };
    const offsetX = cursor.x - bounds.x;
    const offsetY = cursor.y - bounds.y;
    const width = KEY_HUD_SIZES[keyHudMode]?.width || bounds.width;
    const height = KEY_HUD_SIZES[keyHudMode]?.height || bounds.height;
    const safeX = offsetX >= -20 && offsetX <= bounds.width + 20 ? offsetX : Math.round(width / 2);
    const safeY = offsetY >= -20 && offsetY <= bounds.height + 20 ? offsetY : 12;
    keyHudDragOrigin = { offsetX: safeX, offsetY: safeY };
    keyHudDragTimer = setInterval(() => {
      const target = getKeyHudWindow();
      const point = screen.getCursorScreenPoint();
      if (!target || !keyHudDragOrigin) { keyHudDragStop(); return; }
      const area = getWorkAreaForPoint(point.x, point.y);
      const nextX = clamp(point.x - keyHudDragOrigin.offsetX, area.x, area.x + area.width - width);
      const nextY = clamp(point.y - keyHudDragOrigin.offsetY, area.y, area.y + area.height - height);
      safeSetPosition(target, nextX, nextY, 'keyHudDrag', { width, height });
    }, DRAG_TICK_SAFE_MS);
    if (typeof keyHudDragTimer.unref === 'function') keyHudDragTimer.unref();
    return { started: true, position: { x: bounds.x, y: bounds.y } };
  }

  /** 松开标题栏：停跟随并回传最终位置供持久化。 */
  function keyHudDragEnd() {
    keyHudDragStop();
    const win = getKeyHudWindow();
    const [x, y] = win ? win.getPosition() : [-1, -1];
    return { position: { x: Math.round(x), y: Math.round(y) } };
  }

  /** @returns {boolean} HUD 当前是否锁定穿透。 */
  function getKeyHudLocked() {
    return keyHudLocked;
  }

  /**
   * 切换按键 HUD 的「锁定穿透 / 可拖动调位置」状态（Alt+K）。
   * 解锁时取消鼠标穿透并让页面显示实心高亮，标题栏 pointerdown 才能被渲染层接到；
   * 锁定时恢复穿透并停止拖拽跟随，位置由 keyHudDragEnd() 回传后持久化。
   * @param {boolean} locked true=恢复半透明穿透；false=可拖动
   * @returns {{locked:boolean, position:{x:number,y:number}}}
   */
  function setKeyHudLocked(locked) {
    const next = locked !== false;
    const win = getKeyHudWindow();
    keyHudLocked = next;
    if (next) keyHudDragStop();
    if (win && !win.isDestroyed()) win.setIgnoreMouseEvents(next, { forward: true });
    const [x, y] = win && !win.isDestroyed() ? win.getPosition() : [-1, -1];
    return { locked: next, position: { x: Math.round(x), y: Math.round(y) } };
  }

  /**
   * 进程管理小窗（v3.8.1）：400×580 的可缩放普通窗，独立单例。
   * 从悬浮球「列表」按钮打开；关闭时只隐藏，保留窗口与滚动位置。
   * @returns {BrowserWindow}
   */
  function createTaskManagerWindow() {
    if (taskManagerWindow && !taskManagerWindow.isDestroyed()) return taskManagerWindow;
    const workArea = getWorkArea();
    taskManagerWindow = new BrowserWindow({
      width: 400,
      height: 580,
      minWidth: 340,
      minHeight: 400,
      x: Math.round(workArea.x + workArea.width - 432),
      y: Math.round(workArea.y + Math.max(24, (workArea.height - 580) / 2)),
      backgroundColor: '#ffffff',
      frame: false,
      resizable: true,
      movable: true,
      alwaysOnTop: false,
      skipTaskbar: false,
      fullscreenable: false,
      show: false,
      webPreferences: webPreferences()
    });
    taskManagerWindow.loadURL(TASK_MANAGER_URL);
    taskManagerWindow.on('closed', () => { taskManagerWindow = null; });
    return taskManagerWindow;
  }

  /** @returns {BrowserWindow|null} 进程管理窗（可能尚未创建） */
  function getTaskManagerWindow() {
    return taskManagerWindow && !taskManagerWindow.isDestroyed() ? taskManagerWindow : null;
  }

  /** 显示（或聚焦）进程管理小窗。 */
  function openTaskManager() {
    const win = createTaskManagerWindow();
    if (!win.isVisible()) win.show();
    else win.focus();
    return { visible: true };
  }

  /** 隐藏进程管理小窗（不销毁，保留滚动位置）。 */
  function closeTaskManager() {
    const win = getTaskManagerWindow();
    if (win && win.isVisible()) win.hide();
    return { visible: false };
  }

  /** v3.8.2：创建漫剧下载进度小窗（单例，置顶、无边框、固定尺寸）。 */
  function createDownloadWindow() {
    if (downloadWindow && !downloadWindow.isDestroyed()) return downloadWindow;
    const workArea = getWorkArea();
    const width = 420;
    const height = 250;
    downloadWindow = new BrowserWindow({
      width,
      height,
      x: Math.round(workArea.x + Math.max(0, (workArea.width - width) / 2)),
      y: Math.round(workArea.y + Math.max(0, (workArea.height - height) / 2)),
      backgroundColor: '#ffffff',
      frame: false,
      resizable: false,
      movable: true,
      alwaysOnTop: true,
      skipTaskbar: false,
      fullscreenable: false,
      show: false,
      webPreferences: webPreferences()
    });
    downloadWindow.loadURL(DOWNLOAD_PROGRESS_URL);
    downloadWindow.on('closed', () => { downloadWindow = null; });
    return downloadWindow;
  }

  /** @returns {BrowserWindow|null} 下载进度窗（可能尚未创建） */
  function getDownloadWindow() {
    return downloadWindow && !downloadWindow.isDestroyed() ? downloadWindow : null;
  }

  /** 显示（或聚焦）下载进度窗，返回窗口对象供主进程补发最新进度。 */
  function openDownloadWindow() {
    const win = createDownloadWindow();
    if (!win.isVisible()) win.show();
    else win.focus();
    return win;
  }

  /** 隐藏下载进度窗（不销毁，下次下载复用）。 */
  function closeDownloadWindow() {
    const win = getDownloadWindow();
    if (win && win.isVisible()) win.hide();
    return { visible: false };
  }

  /** 定向推送到下载进度窗；窗口不存在时静默返回，不落到面板。 */
  function sendToDownloadWindow(channel, payload) {
    const win = getDownloadWindow();
    if (!win) return;
    const contents = win.webContents;
    if (!contents || contents.isDestroyed()) return;
    // 窗口可能在两次 isDestroyed 检查之间被用户关闭；推送失败只影响展示。
    try { contents.send(channel, payload); } catch { /* 忽略已销毁窗口的推送异常 */ }
  }

  /** @returns {BrowserWindow|null} 悬浮球窗口（可能尚未创建） */
  function getBoostBallWindow() {
    return boostBallWindow && !boostBallWindow.isDestroyed() ? boostBallWindow : null;
  }

  /** 按设置显示 / 隐藏悬浮球。 @param {boolean} enabled 是否开启 */
  function applyBoostBall(enabled) {
    if (!enabled) {
      if (getBoostBallWindow()) boostBallWindow.hide();
      return { visible: false };
    }
    const win = createBoostBallWindow();
    if (!win.isVisible()) win.show();
    return { visible: true };
  }

  /** @returns {boolean} 悬浮球当前是否可见 */
  function isBoostBallVisible() {
    const win = getBoostBallWindow();
    return Boolean(win && win.isVisible());
  }

  /**
   * 相对移动悬浮球（独立处理，绝不复用 moveBy 的宠物窗句柄）。
   * @param {number} dx X 增量
   * @param {number} dy Y 增量
   */
  function moveBoostBall(dx, dy) {
    const win = getBoostBallWindow();
    if (!win) return;
    const [x, y] = win.getPosition();
    const workArea = getWorkAreaForPoint(x, y);
    // 固定逻辑尺寸：不读 getBounds()，避免缩放取整漂移把可移动范围越缩越小。
    const nextX = clamp(Math.round(x + (Number(dx) || 0)), workArea.x, workArea.x + workArea.width - BOOST_BALL_SIZE);
    const nextY = clamp(Math.round(y + (Number(dy) || 0)), workArea.y, workArea.y + workArea.height - BOOST_BALL_SIZE);
    if (nextX !== x || nextY !== y) safeSetPosition(win, nextX, nextY, 'moveBoostBall', BOOST_BALL_SIZE);
  }

  /** 停止悬浮球拖拽跟随（幂等）。 */
  function boostDragStop() {
    if (!boostDragTimer) return;
    clearInterval(boostDragTimer);
    boostDragTimer = null;
  }

  /**
   * 悬浮球拖拽开始：与桌宠同款「主进程跟随系统光标」方案。
   *
   * 旧方案用渲染层 pointermove 的 clientX 差值逐帧 moveBy：窗口一旦跟随光标移动，
   * clientX 是窗口内相对坐标，几乎不再变化，于是球跟不上手、松手还误判成点击。
   * 现在主进程直接读屏幕光标，渲染层只负责起止信号，拖动与点击彻底分开。
   */
  function boostDragStart() {
    const win = getBoostBallWindow();
    if (!win) return { started: false };
    boostDragStop();
    const cursor = screen.getCursorScreenPoint();
    const bounds = win.getBounds();
    if (!Number.isFinite(cursor.x) || !Number.isFinite(cursor.y) ||
        !Number.isFinite(bounds.x) || !Number.isFinite(bounds.y)) return { started: false };
    let offsetX = cursor.x - bounds.x;
    let offsetY = cursor.y - bounds.y;
    // 抓取点异常时退回窗口中心，避免第一帧把球甩出屏幕。
    const insideX = offsetX >= -40 && offsetX <= bounds.width + 40;
    const insideY = offsetY >= -40 && offsetY <= bounds.height + 40;
    if (!insideX || !insideY) {
      offsetX = Math.round(bounds.width / 2);
      offsetY = Math.round(bounds.height / 2);
    }
    boostDragOrigin = { offsetX, offsetY, startX: cursor.x, startY: cursor.y };
    boostDragTimer = setInterval(() => {
      const ball = getBoostBallWindow();
      if (!ball || !boostDragOrigin) { boostDragStop(); return; }
      const point = screen.getCursorScreenPoint();
      const [x, y] = ball.getPosition();
      if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return;
      const workArea = getWorkAreaForPoint(x, y);
      const nextX = clamp(Math.round(point.x - boostDragOrigin.offsetX),
        workArea.x, workArea.x + workArea.width - BOOST_BALL_SIZE);
      const nextY = clamp(Math.round(point.y - boostDragOrigin.offsetY),
        workArea.y, workArea.y + workArea.height - BOOST_BALL_SIZE);
      if (nextX !== x || nextY !== y) safeSetPosition(ball, nextX, nextY, 'boostDrag', BOOST_BALL_SIZE);
    }, DRAG_TICK_SAFE_MS);
    if (typeof boostDragTimer.unref === 'function') boostDragTimer.unref();
    return { started: true };
  }

  /**
   * 结束悬浮球拖拽，并回传是否真的移动过（渲染层据此区分「点击清理」）。
   * @param {{cancel?: boolean}} [options] cancel=true 表示取消（如 pointercancel），不当作点击
   */
  function boostDragEnd(options = {}) {
    const cancelled = Boolean(options && options.cancel);
    const origin = boostDragOrigin;
    boostDragStop();
    boostDragOrigin = null;
    if (!origin) return { moved: true, cancelled, snapped: false };
    const point = screen.getCursorScreenPoint();
    const distance = Math.abs(point.x - origin.startX) + Math.abs(point.y - origin.startY);
    return { moved: distance >= 4 || cancelled, cancelled, snapped: false };
  }

  /**
   * 打开或聚焦「抠图工作台」窗口（单例）。
   *
   * 编辑器是独立页面（renderer/cutout-editor/），与画板 / 剪辑工具窗同一套安全基线：
   * contextIsolation + sandbox + 白名单 preload；普通系统边框便于用户拖拽与最小化。
   * 图片数据不经过窗口创建参数，只存在主进程会话里，由编辑器用白名单 IPC 主动取回，
   * 避免把十几 MB 的 dataURL 塞进 URL。
   *
   * @param {{onClosed?: function}} [options] onClosed 仅在新建窗口时绑定一次
   * @returns {{window: BrowserWindow|null, created: boolean}} 窗口句柄与是否新建
   */
  function createEditorWindow(options = {}) {
    if (editorWindow && !editorWindow.isDestroyed()) {
      return { window: editorWindow, created: false };
    }
    editorWindow = new BrowserWindow({
      width: 960,
      height: 680,
      minWidth: 820,
      minHeight: 560,
      title: '抠图工作台',
      backgroundColor: '#10132b',
      // v2.8.0：无框 + 自绘科技风标题栏（File/Edit 菜单随之消失）。
      frame: false,
      autoHideMenuBar: true,
      resizable: true,
      alwaysOnTop: false,
      skipTaskbar: false,
      show: false,
      webPreferences: webPreferences()
    });
    editorWindow.loadURL(EDITOR_URL);
    editorWindow.once('ready-to-show', () => {
      if (editorWindow && !editorWindow.isDestroyed()) editorWindow.show();
    });
    editorWindow.on('closed', () => {
      editorWindow = null;
      if (typeof options.onClosed === 'function') options.onClosed();
    });
    return { window: editorWindow, created: true };
  }

  /**
   * 让已打开的编辑器窗口重新加载（用于面板换了另一张图再点「手动抠图」）。
   * 未打开或已销毁时静默返回。
   */
  function reloadEditorWindow() {
    if (!editorWindow || editorWindow.isDestroyed()) return;
    const contents = editorWindow.webContents;
    if (!contents || contents.isDestroyed()) return;
    contents.reload();
    editorWindow.focus();
  }

  /** 关闭抠图工作台（未打开时静默返回）。 */
  function closeEditorWindow() {
    if (!editorWindow || editorWindow.isDestroyed()) {
      editorWindow = null;
      return;
    }
    const win = editorWindow;
    editorWindow = null;
    win.close();
  }

  /** @type {NodeJS.Timeout|null} */
  let dragTimer = null;
  /** 抓取点相对窗口左上角的偏移（DIP），拖拽全程保持不变。 */
  let dragOffset = { x: 0, y: 0 };

  /**
   * 开始拖拽跟随。
   *
   * 为什么放在主进程：渲染进程拿不到可靠的屏幕坐标。
   *  - PointerEvent.screenX/screenY 在本版 Electron 实测恒等于 clientX/clientY（假值）；
   *  - window.screenX 与 clientX 相加虽能凑出屏幕坐标，但窗口位置回报相对事件存在
   *    不确定的滞后，二者一旦错帧就会把位移放大（实测出现过 120px 拖出 376px 的过冲）。
   * 主进程的 screen.getCursorScreenPoint() 直接读操作系统光标，与 setPosition 同一套
   * DIP 坐标，不存在换算与错帧，是唯一可靠的事实源。
   *
   * 每 tick 都用「光标 − 偏移」算绝对位置，不做增量累加，因此不会漂移、不会震荡。
   */
  function dragStart() {
    if (!petWindow || petWindow.isDestroyed()) return;
    dragStop();
    const cursor = screen.getCursorScreenPoint();
    const bounds = petWindow.getBounds();
    if (!Number.isFinite(cursor.x) || !Number.isFinite(cursor.y) ||
        !Number.isFinite(bounds.x) || !Number.isFinite(bounds.y)) return;
    dragOffset = { x: cursor.x - bounds.x, y: cursor.y - bounds.y };
    // 兜底：抓取点必须落在窗口内（含少量容差）。若系统光标读数异常（远程会话、无显示
    // 器等环境会返回漂移值），按窗口中心起拖，避免第一帧把窗口甩到天边。
    const insideX = dragOffset.x >= -40 && dragOffset.x <= bounds.width + 40;
    const insideY = dragOffset.y >= -40 && dragOffset.y <= bounds.height + 40;
    if (!insideX || !insideY) {
      dragOffset = { x: Math.round(bounds.width / 2), y: Math.round(bounds.height / 2) };
    }
    dragTimer = setInterval(() => {
      if (!petWindow || petWindow.isDestroyed()) {
        dragStop();
        return;
      }
      const point = screen.getCursorScreenPoint();
      const [x, y] = petWindow.getPosition();
      if (!Number.isFinite(point.x) || !Number.isFinite(point.y) ||
          !Number.isFinite(dragOffset.x) || !Number.isFinite(dragOffset.y)) return;
      const nextX = Math.round(point.x - dragOffset.x);
      const nextY = Math.round(point.y - dragOffset.y);
      if (!Number.isFinite(nextX) || !Number.isFinite(nextY)) return;
      // 位置没变就不下发，省掉无意义的 setPosition 调用（点击、静止按住时）。
      if (nextX !== x || nextY !== y) safeSetPosition(petWindow, nextX, nextY, 'drag');
    }, DRAG_TICK_SAFE_MS);
    // 拖拽期间不参与 unref 计时，避免应用因没有活跃句柄而提前退出。
    if (typeof dragTimer.unref === 'function') dragTimer.unref();
  }

  /** 停止拖拽跟随（幂等）。 */
  function dragStop() {
    if (!dragTimer) return;
    clearInterval(dragTimer);
    dragTimer = null;
  }

  /**
   * 结束拖拽：立即停止跟随，并按真实光标位置做贴边判定。
   * @param {{snap?: boolean}} [options] snap=false 时只停止跟随（拖拽被取消）
   * @returns {{snapped: boolean, edge?: string}} 判定结果
   */
  function dragEnd(options = {}) {
    dragStop();
    if (options && options.snap === false) return { snapped: false };
    const point = screen.getCursorScreenPoint();
    return drop({ screenX: point.x, screenY: point.y });
  }

  /**
   * 增量移动宠物窗（逻辑坐标）。
   * @param {number} dx 水平增量
   * @param {number} dy 垂直增量
   */
  function moveBy(dx, dy) {
    if (!petWindow || petWindow.isDestroyed()) return;
    const [x, y] = petWindow.getPosition();
    let nextX = Math.round(x + (Number(dx) || 0));
    let nextY = Math.round(y + (Number(dy) || 0));
    // v3.7.3：**必须夹取到工作区**。旧实现只做增量累加、完全没有边界，
    // 而窗口会在运行中变大（气泡 / 快捷栏出现时实测 223x263 → 432x410 DIP），
    // 漫游目标却是按旧尺寸算的，于是窗口右/下边缘会溢出屏幕；一旦漂到屏幕外，
    // 举着的文件图标（位于窗口左侧）就可能被屏幕边缘裁掉，用户点不到、无法放下。
    const bounds = petWindow.getBounds();
    const workArea = getWorkAreaForPoint(x, y);
    nextX = clamp(nextX, workArea.x, workArea.x + workArea.width - bounds.width);
    nextY = clamp(nextY, workArea.y, workArea.y + workArea.height - bounds.height);
    // v3.6.3：自由活动每帧位移不足 1px 时取整后原地不动。
    // 位置没变就不下发 —— 多余的 setPosition 会让 Windows 重新合成桌面图层，
    // 表现为桌面 / 任务栏无谓刷新。
    if (nextX === x && nextY === y) return;
    safeSetPosition(petWindow, nextX, nextY, 'moveBy');
  }

  /**
   * 让桌宠平滑走到指定屏幕坐标（文件互动动画由主进程驱动，避免渲染层坐标不可信）。
   *
   * v3.7.1 两处修复：
   *  1. **不再下发 forward:false**。旧实现在这里强制「不穿透且不转发」，举起动画
   *     一结束窗口就再也收不到 pointermove，渲染层穿透判定死锁，整块矩形永久
   *     吞掉桌面点击（必须退出软件才恢复）。
   *  2. **按目标点所在显示器取工作区**。旧实现恒用主屏 workArea 做 clamp，
   *     文件在副屏 / 壁纸跨屏时会把 Buddy 强行拉回主屏，表现为「乱定位」。
   *
   * @param {number} screenX 目标点 X（屏幕逻辑坐标）
   * @param {number} screenY 目标点 Y（屏幕逻辑坐标）
   * @param {number} duration 时长（毫秒）
   * @returns {Promise<void>} 移动完成
   */
  function moveToScreen(screenX, screenY, duration = 800) {
    if (!petWindow || petWindow.isDestroyed()) return Promise.resolve();
    const targetScreenX = Number(screenX);
    const targetScreenY = Number(screenY);
    // 文件互动请求偶尔会缺坐标；NaN 传给 BrowserWindow.setPosition 会触发
    // Electron 主进程未捕获异常弹窗。缺坐标时保持原地，绝不执行非法移动。
    if (!Number.isFinite(targetScreenX) || !Number.isFinite(targetScreenY)) return Promise.resolve();
    dragStop();
    restore();
    petWindow.setOpacity(1);
    // 移动期间保持可接收（Buddy 要能被点到），但**必须带 forward**，
    // 否则移动结束后渲染层再也收不到指针事件，穿透无法恢复。
    applyIgnoreMouseEvents(false);
    const workArea = getWorkAreaForPoint(targetScreenX, targetScreenY);
    const bounds = petWindow.getBounds();
    const targetX = clamp(targetScreenX - bounds.width / 2, workArea.x, workArea.x + workArea.width - bounds.width);
    const targetY = clamp(targetScreenY - bounds.height + 24, workArea.y, workArea.y + workArea.height - bounds.height);
    const startX = bounds.x;
    const startY = bounds.y;
    const ms = Math.max(0, Math.min(5000, Number(duration) || 0));
    if (!ms) {
      safeSetPosition(petWindow, targetX, targetY, 'moveToScreen:instant');
      notifyPassthroughRefresh();
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const startedAt = Date.now();
      const timer = setInterval(() => {
        if (!petWindow || petWindow.isDestroyed()) {
          clearInterval(timer);
          resolve();
          return;
        }
        const t = Math.min(1, (Date.now() - startedAt) / ms);
        const eased = 1 - Math.pow(1 - t, 3);
        // v3.7.3：窗口会在动画期间变大（气泡 / 快捷栏出现），目标点必须按**当前**尺寸
        // 重新夹取，否则大窗口的右/下边缘会溢出屏幕，左侧举着的文件图标也可能被裁掉。
        const live = petWindow.getBounds();
        const liveX = clamp(targetScreenX - live.width / 2, workArea.x, workArea.x + workArea.width - live.width);
        const liveY = clamp(targetScreenY - live.height + 24, workArea.y, workArea.y + workArea.height - live.height);
        const nextX = Math.round(startX + (liveX - startX) * eased);
        const nextY = Math.round(startY + (liveY - startY) * eased);
        if (!Number.isFinite(nextX) || !Number.isFinite(nextY)) {
          clearInterval(timer);
          notifyPassthroughRefresh();
          resolve();
          return;
        }
        safeSetPosition(petWindow, nextX, nextY, 'moveToScreen:tick');
        if (t >= 1) {
          clearInterval(timer);
          // 走完了：必须让渲染层按新位置重判穿透，否则它仍按旧坐标认为
          // 「指针在可交互元素上」，留下一块永久吞点击的透明矩形。
          notifyPassthroughRefresh();
          resolve();
        }
      }, 16);
    });
  }

  /**
   * 通知渲染层「窗口位置已变，立即重判穿透」（v3.7.1）。
   *
   * 渲染层的命中判定基于窗口内坐标（clientX/clientY），窗口被主进程移动后
   * 这些坐标全部失效；不重判就会留下吞点击的死区。发送失败不影响主流程。
   * @returns {void}
   */
  function notifyPassthroughRefresh() {
    try {
      sendToPet(IPC.PET_PASSTHROUGH_REFRESH, { at: Date.now() });
    } catch { /* 通知失败不改变窗口状态 */ }
  }

  /**
   * 贴边半隐藏。
   * @param {'left'|'right'|'top'|'bottom'} edge 吸附边
   * @param {object} [bounds] 原始窗口位置
   */
  function snapToEdge(edge, bounds) {
    if (!petWindow || petWindow.isDestroyed()) return;
    dragStop();
    const workArea = getWorkArea();
    const current = bounds || petWindow.getBounds();
    if (!hiddenEdge) preHideBounds = { ...current };

    let x = current.x;
    let y = current.y;
    if (edge === 'left') {
      x = workArea.x - (current.width - HALF_VISIBLE_PX);
      y = clamp(y, workArea.y, workArea.y + workArea.height - current.height);
    } else if (edge === 'right') {
      x = workArea.x + workArea.width - HALF_VISIBLE_PX;
      y = clamp(y, workArea.y, workArea.y + workArea.height - current.height);
    } else if (edge === 'top') {
      y = workArea.y - (current.height - HALF_VISIBLE_PX);
      x = clamp(x, workArea.x, workArea.x + workArea.width - current.width);
    } else if (edge === 'bottom') {
      y = workArea.y + workArea.height - HALF_VISIBLE_PX;
      x = clamp(x, workArea.x, workArea.x + workArea.width - current.width);
    } else {
      return;
    }

    safeSetPosition(petWindow, x, y, 'snapOrRestore');
    petWindow.setOpacity(HIDDEN_OPACITY);
    // 保持接收鼠标事件，露出的小块才能触发 pointerenter 恢复。
    applyIgnoreMouseEvents(false);
    hiddenEdge = edge;
  }

  /** 从半隐藏恢复完整显示并回到吸附前位置。 */
  function restore() {
    if (!petWindow || petWindow.isDestroyed() || !hiddenEdge) return;
    dragStop();
    petWindow.setOpacity(1);
    if (preHideBounds) {
      const workArea = getWorkArea();
      const bounds = petWindow.getBounds();
      const x = clamp(preHideBounds.x, workArea.x, workArea.x + workArea.width - bounds.width);
      const y = clamp(preHideBounds.y, workArea.y, workArea.y + workArea.height - bounds.height);
      safeSetPosition(petWindow, x, y, 'snapOrRestore');
    }
    hiddenEdge = null;
    preHideBounds = null;
  }

  /**
   * 拖拽松手判定：鼠标或窗口边缘进入 40px 范围内即吸附。
   * @param {{screenX: number, screenY: number, width?: number, height?: number}} payload 松手信息
   * @returns {{snapped: boolean, edge?: string}} 判定结果
   */
  function drop(payload = {}) {
    if (!petWindow || petWindow.isDestroyed()) return { snapped: false };
    const workArea = getWorkArea();
    const bounds = petWindow.getBounds();
    const cursorX = Number.isFinite(payload.screenX) ? payload.screenX : bounds.x + bounds.width / 2;
    const cursorY = Number.isFinite(payload.screenY) ? payload.screenY : bounds.y + bounds.height / 2;

    const distances = {
      left: Math.min(Math.abs(cursorX - workArea.x), Math.abs(bounds.x - workArea.x)),
      right: Math.min(
        Math.abs(workArea.x + workArea.width - cursorX),
        Math.abs(workArea.x + workArea.width - (bounds.x + bounds.width))
      ),
      top: Math.min(Math.abs(cursorY - workArea.y), Math.abs(bounds.y - workArea.y)),
      bottom: Math.min(
        Math.abs(workArea.y + workArea.height - cursorY),
        Math.abs(workArea.y + workArea.height - (bounds.y + bounds.height))
      )
    };

    let edge = null;
    let best = EDGE_SNAP;
    for (const key of Object.keys(distances)) {
      if (distances[key] < best) {
        best = distances[key];
        edge = key;
      }
    }
    if (!edge) return { snapped: false };
    snapToEdge(edge, bounds);
    return { snapped: true, edge };
  }

  /** 隐藏到托盘（面板一并隐藏）。 */
  function hideToTray() {
    if (petWindow && !petWindow.isDestroyed()) petWindow.hide();
    if (panelWindow && !panelWindow.isDestroyed()) panelWindow.hide();
  }

  /** 从托盘显示宠物窗。 */
  function show() {
    if (!petWindow || petWindow.isDestroyed()) createPetWindow();
    restore();
    petWindow.show();
  }

  /** @returns {boolean} 宠物窗是否可见 */
  function isVisible() {
    return Boolean(petWindow && !petWindow.isDestroyed() && petWindow.isVisible());
  }

  /** @returns {boolean} 是否处于贴边半隐藏状态 */
  function isHidden() {
    return Boolean(hiddenEdge);
  }

  /** 将面板锚定到宠物窗右侧（空间不足放左侧），并 clamp 到 workArea。 */
  function anchorPanel() {
    if (!panelWindow || panelWindow.isDestroyed()) return;
    const workArea = getWorkArea();
    const petBounds = petWindow && !petWindow.isDestroyed()
      ? petWindow.getBounds()
      : { x: workArea.x + 40, y: workArea.y + 40, width: 220, height: 260 };
    const panelBounds = panelWindow.getBounds();

    let x = petBounds.x + petBounds.width + 12;
    if (x + panelBounds.width > workArea.x + workArea.width) {
      x = petBounds.x - panelBounds.width - 12;
    }
    x = clamp(x, workArea.x, workArea.x + workArea.width - panelBounds.width);
    const y = clamp(petBounds.y, workArea.y, workArea.y + workArea.height - panelBounds.height);
    safeSetPosition(panelWindow, x, y, 'panel');
  }

  /**
   * 打开或复用面板并切换视图。
   * @param {string} view chat / todo / settings
   */
  function openPanel(view) {
    const targetView = VIEWS.includes(view) ? view : 'chat';
    if (!panelWindow || panelWindow.isDestroyed()) createPanelWindow();
    anchorPanel();
    if (!panelWindow.isVisible()) panelWindow.show();
    panelWindow.focus();
    const sendView = () => sendToPanel(IPC.PANEL_SET_VIEW, { view: targetView });
    if (panelWindow.webContents.isLoading()) {
      panelWindow.webContents.once('did-finish-load', sendView);
    } else {
      sendView();
    }
  }

  /**
   * 向宠物窗推送事件。
   * @param {string} channel IPC 事件通道
   * @param {object} payload 事件负载
   */
  function sendToPet(channel, payload) {
    if (!petWindow || petWindow.isDestroyed()) return;
    const contents = petWindow.webContents;
    if (!contents || contents.isDestroyed()) return;
    contents.send(channel, payload);
  }

  /**
   * v3.4.4：切换宠物窗鼠标穿透。
   * ignore=true 时鼠标事件落到桌面，仅用 forward 保留移动监听，
   * 让渲染层能判定何时重新进入角色 / 按钮的可交互区域。
   *
   * forward:true 不可关闭：一旦窗口真正穿透，渲染层就再也收不到任何指针事件，
   * 也就永远无法把窗口切回「可交互」，动态穿透会变成单向死锁。
   * 真正造成光标异常的是「高频反复翻转」，而不是 forward 本身，
   * 因此这里做状态去重：与上次下发完全相同就不再触碰系统级窗口属性。
   */
  function setMouseIgnored(ignore) {
    if (!petWindow || petWindow.isDestroyed()) return;
    // 半隐藏态露出的一小块必须始终可接收事件以触发 pointerenter 恢复。
    // 注意：这里也必须走 forward:true，否则窗口会变成「不转发」，渲染层再也
    // 收不到 pointermove，动态穿透就此死锁（v3.7.1）。
    if (hiddenEdge) {
      applyIgnoreMouseEvents(false);
      return;
    }
    applyIgnoreMouseEvents(Boolean(ignore));
  }

  /**
   * 向面板窗推送事件。
   * @param {string} channel IPC 事件通道
   * @param {object} payload 事件负载
   */
  function sendToPanel(channel, payload) {
    if (!panelWindow || panelWindow.isDestroyed()) return;
    const contents = panelWindow.webContents;
    if (!contents || contents.isDestroyed()) return;
    contents.send(channel, payload);
  }

  /**
   * 统一事件分发（主进程 → 渲染进程）。
   * @param {string} channel 事件通道
   * @param {object} payload 事件负载
   */
  function send(channel, payload) {
    if (channel === IPC.PET_REMIND || channel === IPC.PET_EMOTE || channel === IPC.FILE_INTERACTION_EVENT) {
      sendToPet(channel, payload);
    } else if (channel === IPC.APPEARANCE_CHANGED) {
      // 换肤需要宠物窗即时生效，同时让面板预览保持一致；窗口已销毁时静默返回。
      sendToPet(channel, payload);
      sendToPanel(channel, payload);
    } else if (channel === IPC.THEME_CHANGED) {
      // 主题只作用于界面容器：双窗即时应用；宠物窗的角色立绘不受影响。
      sendToPet(channel, payload);
      sendToPanel(channel, payload);
    } else if (channel === IPC.ROLE_EDITOR_RESULT) {
      // 抠图工作台产物只回面板：编辑器窗口自己不需要收到，宠物窗也不参与。
      sendToPanel(channel, payload);
    } else if (channel === IPC.STORE_DOWNLOAD_PROGRESS) {
      // v3.8.2：下载进度只推给独立进度窗，不打扰陪伴中心 / 面板。
      sendToDownloadWindow(channel, payload);
    } else {
      sendToPanel(channel, payload);
    }
  }

  return {
    createPetWindow,
    createPanelWindow,
    createEditorWindow,
    reloadEditorWindow,
    closeEditorWindow,
    moveBy,
    moveToScreen,
    dragStart,
    dragEnd,
    dragStop,
    drop,
    restore,
    snapToEdge,
    hideToTray,
    show,
    isVisible,
    isHidden,
    setMouseIgnored,
    openPanel,
    anchorPanel,
    send,
    sendToPet,
    sendToPanel,
    getPetWindow: () => petWindow,
    getPanelWindow: () => panelWindow,
    getEditorWindow: () => editorWindow,
    createBoostBallWindow,
    getBoostBallWindow,
    applyBoostBall,
    isBoostBallVisible,
    moveBoostBall,
    boostDragStart,
    boostDragEnd,
    boostDragStop,
    createLatencyBarWindow,
    getLatencyBarWindow,
    applyLatencyBar,
    setLatencyBarMouseIgnored,
    latencyDragStart,
    latencyDragEnd,
    latencyDragStop,
    createKeyHudWindow,
    getKeyHudWindow,
    applyKeyHud,
    keyHudDragStart,
    keyHudDragEnd,
    keyHudDragStop,
    getKeyHudLocked,
    setKeyHudLocked,
    createTaskManagerWindow,
    getTaskManagerWindow,
    openTaskManager,
    closeTaskManager,
    createDownloadWindow,
    getDownloadWindow,
    openDownloadWindow,
    closeDownloadWindow,
    sendToDownloadWindow
  };
}

module.exports = { createWindowManager, clamp };
