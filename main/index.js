'use strict';

/**
 * 应用入口：Electron 生命周期、内部协议注册、服务装配、窗口/托盘创建，
 * 以及首次索引与待办提醒调度。
 */

const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { app, protocol, session, dialog, globalShortcut, screen } = require('electron');
const { normalizeHotkey } = require('./hotkeys');
const { PHONE_HOTKEY, registerShortcuts } = require('./shortcuts');

const { createStore } = require('./store');
const { createNotifier } = require('./notify');
const { createFileIndexer } = require('./files');
const { createTodoService } = require('./todo');
const { createWindowManager } = require('./windows');
const { createTray } = require('./tray');
const { createToolService } = require('./tools');
const ai = require('./ai');
const search = require('./search');
const ipc = require('./ipc');
const { createUserRolesService } = require('./user-roles');
const { createThemeService } = require('./theme-service');
const { createNetService } = require('./net-status');
const { createMusicService, AUDIO_EXTS } = require('./music');
const { createPluginHost } = require('./music-plugin');
const { createWallpaperService } = require('./wallpaper');

// 生产环境不因非致命未捕获异常弹出 Electron 错误对话框；记录到用户目录便于排查。
process.on('uncaughtException', (error) => {
  try {
    const logPath = path.join(app.getPath('userData'), 'main-errors.log');
    fs.appendFileSync(logPath, `[${new Date().toISOString()}] ${error && error.stack ? error.stack : String(error)}\n`, 'utf8');
  } catch { /* 日志写入失败不递归抛错 */ }
  console.error('[Buddy] 未捕获异常已记录：', error);
});
const { ROLE_DIR, PLUGIN_DIR_NAME, IPC, petNameFor } = require('./constants');
const { createShellBridge } = require('./shell-bridge');
const { createGlobalKeyState } = require('./key-state');
const { createFileInteractionService } = require('./file-interaction');

const RENDERER_ROOT = path.resolve(__dirname, '..', 'renderer');
// Three.js 协议别名根：不复制文件，直接从生产依赖读取（r160 的 module 为单文件自包含）。
const THREE_BUILD_ROOT = path.resolve(__dirname, '..', 'node_modules', 'three', 'build');
const THREE_ADDONS_ROOT = path.resolve(__dirname, '..', 'node_modules', 'three', 'examples', 'jsm');
// 定制增量：userData 只读映射根（自定义角色图片 / 面板背景图）。
const USER_DATA_ROOT = path.resolve(app.getPath('userData'));
const USER_DATA_EXTS = Object.freeze(new Set(['.png', '.jpg', '.jpeg', '.webp']));

// 文件互动 / Shell 桥接必须先于设置包装器声明，避免早期 setSettings 触发 TDZ。
let fileInteraction = null;
let shellBridge = null;
let pendingShellArgv = [];

// 必须在 app.ready 之前声明：内部协议提供正常 origin，使渲染进程 ESM 可从 file 资源加载。
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'buddy',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      bypassCSP: true
    }
  }
]);

// 单实例保护（BugFix：安装版与开发版自启动项并存时可能同时启动两个实例）。
// 未取得锁 → 立即退出；whenReady 回调内有锁守卫，不再初始化窗口/服务。
const gotSingleInstanceLock = Boolean(app.requestSingleInstanceLock());
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  // 已有实例再次启动（如用户重复点击图标）：唤醒宠物窗（从托盘恢复显示）。
  app.on('second-instance', (_event, argv) => {
    if (winMgr) winMgr.show();
    handleShellCommandLine(argv);
  });
}

/**
 * 把 buddy://app/<relative> 解析为本地只读文件路径。
 * 额外白名单：/vendor/three.module.js 与 /vendor/three/addons/* 映射到
 * node_modules/three 的 build / examples/jsm 目录；其余仍限定在 renderer 内。
 * @param {string} relative 去掉前导斜杠并解码后的路径
 * @returns {{target: string, root: string}|null} 目标路径与其允许根目录
 */
function resolveRendererFile(relative) {
  if (relative.startsWith('vendor/three/addons/')) {
    const root = THREE_ADDONS_ROOT;
    return { target: path.resolve(root, relative.slice('vendor/three/addons/'.length)), root };
  }
  if (relative.startsWith('vendor/three/')) {
    const root = THREE_BUILD_ROOT;
    return { target: path.resolve(root, relative.slice('vendor/three/'.length)), root };
  }
  if (/^vendor\/three(?:[.\w-]*)?\.js$/.test(relative)) {
    const root = THREE_BUILD_ROOT;
    return { target: path.resolve(root, relative.slice('vendor/'.length)), root };
  }
  // 定制增量：buddy://userdata/user-roles/<uuid>.png 与 buddy://userdata/theme/background.png。
  // 只做只读映射，路径穿越守卫在 registerRendererProtocol 中统一执行。
  if (relative.startsWith('userdata/')) {
    const root = USER_DATA_ROOT;
    return { target: path.resolve(root, relative.slice('userdata/'.length)), root };
  }
  return { target: path.resolve(RENDERER_ROOT, relative), root: RENDERER_ROOT };
}

/** 注册 buddy://app/ 只读文件协议（含 Three.js 别名），并阻止路径穿越。 */
function registerRendererProtocol() {
  protocol.registerFileProtocol('buddy', (request, callback) => {
    let pathname = '';
    let host = '';
    try {
      const parsed = new URL(request.url);
      pathname = decodeURIComponent(parsed.pathname);
      host = String(parsed.hostname || '').toLowerCase();
    } catch {
      callback({ error: -400 });
      return;
    }
    // buddy://userdata/<path> 的 host 是 "userdata"，pathname 不含该前缀；
    // 这里显式补回，让 resolveRendererFile 用同一套白名单/穿越守卫处理。
    // buddy://music/<id> 走音乐注册表：id → 注册表内真实音频文件（守卫在 service 内）。
    if (host === 'music') {
      const audioPath = musicSvc.resolve(pathname.replace(/^\/+/, ''));
      if (!audioPath || !AUDIO_EXTS.includes(path.extname(audioPath).toLowerCase())) {
        callback({ error: -403 });
        return;
      }
      callback({ path: audioPath });
      return;
    }
    const relative = host === 'userdata'
      ? `userdata/${pathname.replace(/^\/+/, '')}`
      : pathname.replace(/^\/+/, '');
    const resolved = resolveRendererFile(relative);
    if (!resolved) {
      callback({ error: -403 });
      return;
    }
    const { target, root } = resolved;
    if (target !== root && !target.startsWith(root + path.sep)) {
      callback({ error: -403 });
      return;
    }
    const ext = path.extname(target).toLowerCase();
    // userdata/ 只读协议仅放行图片扩展名；其余（含 .json / .js）一律拒绝。
    if (root === USER_DATA_ROOT && !USER_DATA_EXTS.has(ext)) {
      callback({ error: -403 });
      return;
    }
    callback(ext === '.js' || ext === '.mjs'
      ? { path: target, mimeType: 'text/javascript' }
      : { path: target });
  });
}

// 服务装配：store 在 app.getPath 可用后立即创建（所有数据仅落本机）。
const store = createStore(app.getPath('userData'));
// v2.3.0：工具窗口服务由主进程与托盘共享同一实例，保证陪伴窗 / 地牢窗单例复用。
// v3.7.5：工具服务只读设置里的陪伴窗置顶偏好（新建陪伴窗时生效）。
const toolsSvc = createToolService({ getSettings: store.getSettings });

// v3.8.0：加速悬浮球跟随 general.boostBallEnabled 即时显隐；winMgr 尚未就绪时静默跳过。
function applyBoostBall() {
  try {
    if (!winMgr || typeof winMgr.applyBoostBall !== 'function') return;
    const enabled = Boolean(store.getSettings().general.boostBallEnabled);
    winMgr.applyBoostBall(enabled);
  } catch {
    /* 设置损坏或窗口不可用时只保留配置，不阻断启动 */
  }
}

// v4.0.0：实时延迟悬浮条跟随 general.latencyBarEnabled / locked / position 即时显隐。
function applyLatencyBar() {
  try {
    if (!winMgr || typeof winMgr.applyLatencyBar !== 'function') return;
    const general = store.getSettings().general || {};
    winMgr.applyLatencyBar(Boolean(general.latencyBarEnabled), {
      locked: general.latencyBarLocked !== false,
      position: general.latencyBarPosition
    });
  } catch {
    /* 设置损坏或窗口不可用时只保留配置，不阻断启动 */
  }
}

// v5.2.0：全局按键/鼠标状态轮询。只读系统输入，不拦截/不改写游戏输入。
const globalKeyState = createGlobalKeyState({
  onState: (state) => {
    try {
      const win = winMgr && typeof winMgr.getKeyHudWindow === 'function' ? winMgr.getKeyHudWindow() : null;
      if (win && !win.isDestroyed() && win.webContents) {
        const general = store.getSettings().general || {};
        const locked = typeof winMgr.getKeyHudLocked === 'function' ? winMgr.getKeyHudLocked() : true;
        win.webContents.send(IPC.KEY_HUD_STATE, { ...state, mode: keyHudMode(general), locked });
      }
    } catch { /* HUD 窗口已销毁时静默 */ }
  }
});

/** v5.3.0：紧凑模式 / 全键模式。 */
function keyHudMode(general) {
  return general && general.keyHudFullMode ? 'full' : 'compact';
}

/** v5.2.0：按键显示 HUD 跟随 general.keyHudEnabled / position / mode 即时显隐与换肤。 */
function applyKeyHud() {
  try {
    if (!winMgr || typeof winMgr.applyKeyHud !== 'function') return;
    const general = store.getSettings().general || {};
    const enabled = Boolean(general.keyHudEnabled);
    const mode = keyHudMode(general);
    winMgr.applyKeyHud(enabled, { position: general.keyHudPosition, mode });
    // 模式变化后立刻同步给页面，不必等待下一次按键状态变化。
    const win = typeof winMgr.getKeyHudWindow === 'function' ? winMgr.getKeyHudWindow() : null;
    if (enabled && win && !win.isDestroyed() && win.webContents) {
      const locked = typeof winMgr.getKeyHudLocked === 'function' ? winMgr.getKeyHudLocked() : true;
      win.webContents.send(IPC.KEY_HUD_STATE, { mode, locked });
    }
    if (enabled) globalKeyState.start();
    else globalKeyState.stop();
  } catch {
    /* 设置损坏或窗口不可用时只保留配置，不阻断启动 */
  }
}

// 开机自启增量：general.autoLaunch 开关同步系统登录项（settings.json 持久化）。
// 包装 setSettings：任何设置保存后立即应用，无需新增 IPC 通道。
function applyAutoLaunch() {
  try {
    const enable = Boolean(store.getSettings().general.autoLaunch);
    if (app.getLoginItemSettings().openAtLogin === enable) return;
    app.setLoginItemSettings({
      openAtLogin: enable,
      path: process.execPath,
      // 开发模式必须用绝对路径：Windows 开机启动项工作目录是 system32，
      // 相对 '.' 会解析到系统目录导致 Electron 找不到应用（BugFix）。
      args: app.isPackaged ? [] : [app.getAppPath()]
    });
  } catch {
    /* 平台不支持（如部分 Linux）时静默：开关仅保存在本地设置。 */
  }
}
// v2.3.0 全局显隐快捷键：默认 Alt+B，用户可在手机「Buddy 控制台」自定义。
// 任何设置保存后热重注册；被其它程序占用时静默降级（托盘与手机按钮仍可用）。
let activeHotkey = null;
let activePhoneHotkey = null;
let trayRef = null;

/** 显隐切换：全局快捷键 / 托盘 / 手机控制台共用同一语义。 @returns {boolean} 切换后是否可见 */
function toggleBuddy() {
  if (!winMgr) return false;
  const visible = typeof winMgr.isVisible === 'function' ? winMgr.isVisible() : false;
  if (visible) winMgr.hideToTray();
  else winMgr.show();
  return !visible;
}

/** 打开并聚焦 Buddy 手机；全局快捷键与托盘共用。 */
function openPhone() {
  try {
    const result = toolsSvc.openCompanion('phone');
    const existing = toolsSvc.getCompanionWindow();
    if (result && result.existing && existing && existing.webContents) {
      existing.webContents.send(IPC.COMPANION_NAVIGATE, { tab: 'phone' });
    }
  } catch { /* 窗口能力不可用时静默 */ }
}

/**
 * 注册全局快捷键：自定义显隐键 + 固定 Alt+C 打开手机。
 * @returns {{hotkey: string, registered: boolean, phoneHotkey: string, phoneRegistered: boolean}}
 */
function applyToggleHotkey() {
  const hotkey = normalizeHotkey(store.getSettings().general.toggleHotkey);
  const status = registerShortcuts(globalShortcut, {
    toggleHotkey: hotkey,
    onToggle: () => { toggleBuddy(); },
    onOpenPhone: openPhone
  });
  activeHotkey = status.toggle ? hotkey : null;
  activePhoneHotkey = status.phone ? PHONE_HOTKEY : null;
  // v4.0.0：Alt+L 切换延迟悬浮条「锁定穿透 / 可拖动」。穿透态页面收不到鼠标，
  // 必须有全局热键才能解锁；必须在 registerShortcuts(unregisterAll) 之后注册。
  // 注意：回调里只能走 setLatencyBarLocked()，绝不能再调用被包装的 store.setSettings ——
  // 后者会重新注册 Alt+L，而 Windows 在按键仍按住时会立刻再次触发回调，形成死循环。
  try {
    globalShortcut.register('Alt+L', () => {
      try {
        const g = store.getSettings().general || {};
        setLatencyBarLocked(g.latencyBarLocked === false);
      } catch { /* 设置异常时静默 */ }
    });
  } catch { /* 快捷键被占用时静默，仍可在手机设置里切换 */ }
  // v5.6.0：Alt+K 切换按键 HUD「锁定穿透 / 可拖动调位置」。
  // 解锁后窗口取消虚化并接收鼠标，按住标题栏即可拖动；再按 Alt+K 锁定并保存位置。
  // 与 Alt+L 同理：回调只调用 setKeyHudLocked()，不触发快捷键重注册，避免按住时重复触发。
  try {
    globalShortcut.register('Alt+K', () => {
      try {
        const locked = typeof winMgr.getKeyHudLocked === 'function' ? winMgr.getKeyHudLocked() : true;
        setKeyHudLocked(!locked);
      } catch { /* 设置异常或窗口不可用时静默 */ }
    });
  } catch { /* 快捷键被占用时静默，仍可在 HUD 标题栏拖动（穿透态） */ }
  if (trayRef && typeof trayRef.refresh === 'function') {
    trayRef.refresh({ hotkey, registered: status.toggle, phoneHotkey: PHONE_HOTKEY, phoneRegistered: status.phone });
  }
  return { hotkey, registered: status.toggle, phoneHotkey: PHONE_HOTKEY, phoneRegistered: status.phone };
}

const baseSetSettings = store.setSettings;
store.setSettings = function setSettingsWithEffects(patch) {
  const result = baseSetSettings(patch);
  applyAutoLaunch();
  applyToggleHotkey();
  refreshShellBridge();
  applyBoostBall();
  applyLatencyBar();
  applyKeyHud();
  return result;
};

/**
 * Alt+L 专用：只改锁定设置与窗口穿透，不触发「重新注册全部快捷键」等副作用。
 * 由全局热键回调直接调用，避免回调内重注册 Alt+L 造成递归触发。
 * @param {boolean} next 下一态是否锁定穿透
 */
function setLatencyBarLocked(next) {
  const value = Boolean(next);
  baseSetSettings({ general: { latencyBarLocked: value } });
  applyLatencyBar();
  return value;
}

/**
 * Alt+K 专用：切换按键 HUD 锁定状态并把最终位置落盘。
 * 只调用 baseSetSettings（不触发 applyToggleHotkey 重注册），避免全局热键按住时重复触发。
 * @param {boolean} next true=恢复虚化穿透；false=取消虚化并允许拖动
 * @returns {{locked:boolean, position:{x:number,y:number}}}
 */
function setKeyHudLocked(next) {
  if (!winMgr || typeof winMgr.setKeyHudLocked !== 'function') return { locked: true, position: { x: -1, y: -1 } };
  const result = winMgr.setKeyHudLocked(next);
  const win = typeof winMgr.getKeyHudWindow === 'function' ? winMgr.getKeyHudWindow() : null;
  if (win && !win.isDestroyed() && win.webContents) {
    win.webContents.send(IPC.KEY_HUD_STATE, { locked: result.locked });
  }
  if (result.locked && result.position && result.position.x >= 0 && result.position.y >= 0) {
    baseSetSettings({ general: { keyHudPosition: result.position } });
  }
  return result;
}

// 定制增量服务：自定义角色 / 主题（均纯本地，无网络请求）。
const userRoles = createUserRolesService({ dir: path.join(USER_DATA_ROOT, ROLE_DIR) });
const themeSvc = createThemeService({ store });
shellBridge = createShellBridge({ logger: console });

/** Windows 11（Build 22000+）新式菜单会隐藏传统扩展，需要经典菜单开关。 */
function isWindows11() {
  const build = Number(String(os.release()).split('.')[2]);
  return Number.isFinite(build) && build >= 22000;
}

/** 同步每用户右键菜单：DLL 存在时用动态菜单，否则用静态命令回退。 */
function refreshShellBridge() {
  if (!shellBridge || process.platform !== 'win32' || process.env.BUDDY_QA_NO_SHELL_REGISTER === '1') return;
  const settings = store.getSettings();
  const dllCandidates = app.isPackaged
    ? [
      path.join(process.resourcesPath, 'shell-extension', 'BuddyShellExtension.dll'),
      path.join(process.resourcesPath, 'shell-extension', 'bin', 'Release', 'BuddyShellExtension.dll')
    ]
    : [path.join(__dirname, '..', 'shell-extension', 'bin', 'Release', 'BuddyShellExtension.dll')];
  const dllPath = dllCandidates.find((candidate) => fs.existsSync(candidate)) || dllCandidates[0];
  shellBridge.register({
    exePath: process.execPath,
    userDataDir: USER_DATA_ROOT,
    dllPath,
    dllExists: fs.existsSync(dllPath),
    petName: petNameFor(settings.appearance, userRoles.list()),
    enabled: settings.general.fileInteractionEnabled !== false,
    classicMenu: isWindows11() && settings.general.classicMenuEnabled !== false
  }).catch(() => {});
}

/** 处理 Shell 扩展写入的请求文件或静态菜单命令。 */
async function handleShellCommandLine(argv = []) {
  if (!fileInteraction) {
    pendingShellArgv = argv;
    return;
  }
  // Electron 会把自有开关重排到前面，自定义参数可能落到 argv 末尾；
  // 因此不能假设 flag 的下一个元素就是值，而是取其后首个位置参数。
  const positionalAfter = (index) => argv.slice(index + 1).filter((item) => item !== '.' && !String(item).startsWith('--'));
  try {
    for (let i = 0; i < argv.length; i += 1) {
      const arg = argv[i];
      if (arg === '--shell-request') {
        const requestPath = positionalAfter(i)[0];
        if (requestPath) await fileInteraction.readShellRequest(requestPath);
      } else if (arg === '--shell-action') {
        const values = positionalAfter(i);
        const action = values[0];
        const target = values[1] || '';
        if (!action) continue;
        const point = screen.getCursorScreenPoint();
        await fileInteraction.handleRequest({
          id: `shell-${Date.now()}-${action}`,
          source: 'shell',
          action,
          paths: target ? [target] : [],
          x: point.x,
          y: point.y
        });
      }
    }
  } catch (error) {
    if (winMgr) winMgr.send(IPC.FILE_INTERACTION_EVENT, { type: 'error', message: error.message || String(error) });
  }
}
// 网络能力增量：连通性探测 / IP 定位 / 天气 / 新闻（仅拉取公开数据，不含本机信息）。
const netSvc = createNetService({});
// 壁纸增量：Wallpaper Engine 风格桌面壁纸（HTML 交互壁纸 / 视频壁纸，启动自动恢复）。
const wallpaperSvc = createWallpaperService({
  store,
  emit,
  logFile: path.join(USER_DATA_ROOT, 'wallpaper-embed.log')
});
// 音乐增量：本地音乐库（buddy://music 协议守卫数据源）。
const musicSvc = createMusicService({ store, dialog });
// 音乐在线音源增量：MusicFree 兼容插件宿主（内置默认音源见 plugins/ 目录）。
const musicPlugins = createPluginHost({ dir: path.join(USER_DATA_ROOT, PLUGIN_DIR_NAME) });
/** 内置默认音源插件（随包分发，首次启动安装）。 */
const BUNDLED_MUSIC_PLUGIN = path.resolve(__dirname, 'plugins', 'ccmixter-music.js');

/**
 * 音源直链防盗链适配：ccMixter 要求浏览器 Referer（缺一即 403），
 * 而渲染层 <audio> 不会带 Referer——主进程 webRequest 对该域统一补齐。
 */
function registerMediaReferer() {
  try {
    session.defaultSession.webRequest.onBeforeSendHeaders(
      { urls: ['https://ccmixter.org/*'] },
      (details, callback) => {
        const requestHeaders = Object.assign({}, details.requestHeaders, { Referer: 'https://ccmixter.org/' });
        callback({ requestHeaders });
      }
    );
  } catch {
    /* 会话不可用时静默：仅影响内置音源直链播放。 */
  }
}
let stopNetPolling = null;
let winMgr = null;

/**
 * 主进程事件统一出口（由 ipc.bindEvents 绑定目标窗口）。
 * @param {string} channel IPC 事件通道
 * @param {object} payload 事件负载
 */
function emit(channel, payload) {
  if (winMgr) winMgr.send(channel, payload);
  // 举起 / 放下 / 摧毁会改变托盘「放下」入口的可用状态，菜单需即时重建。
  if (channel === IPC.FILE_INTERACTION_EVENT && trayRef && typeof trayRef.refresh === 'function'
      && ['carryDone', 'placeDone', 'destroyDone'].includes(payload && payload.type)) {
    trayRef.refresh();
  }
  // v3.7.1：更新状态要同时送到手机（陪伴窗）——设置页在那里。
  // winMgr.send 只覆盖桌宠窗 / 面板窗，陪伴窗由工具服务托管，需单独补一次。
  if (channel === IPC.UPDATER_EVENT && toolsSvc) {
    try {
      const companionWin = typeof toolsSvc.getCompanionWindow === 'function' ? toolsSvc.getCompanionWindow() : null;
      if (companionWin && !companionWin.isDestroyed() && companionWin.webContents) {
        companionWin.webContents.send(channel, payload);
      }
    } catch { /* 推送失败不影响更新流程 */ }
  }
}

const notifier = createNotifier({ getSettings: store.getSettings });
const files = createFileIndexer({ store, emit });
const todos = createTodoService({
  store,
  notifier,
  emit,
  getSettings: store.getSettings
});

/**
 * 启动错峰：把非关键路径的重活延后到桌宠窗显示之后，分批执行。
 *
 * 背景：v3.6.0 及之前 whenReady 回调里同步连续做了协议注册、IPC 注册、窗口创建、
 * Shell 桥接、托盘、网络探测、**全量文件索引扫描**、壁纸恢复、插件安装、自启同步。
 * 其中 files.ensureIndex 会立刻遍历桌面/文档/下载目录，磁盘与 CPU 峰值正好压在
 * 桌宠刚出现的那一刻，表现为「刚开启桌宠就卡」。
 *
 * 现在关键路径（协议 → IPC → 桌宠窗 → 托盘/快捷键/提醒）保持同步立即完成，
 * 其余按 delayMs 分批错峰；每个任务都保留原有的失败降级语义（同步异常与 Promise
 * rejection 一律静默吞掉，绝不影响已显示的桌宠窗）。
 *
 * 定时器统一 unref：不因延后任务而阻止进程退出（单测加载 index.js 后也能正常收尾）。
 * @param {string} label 任务名（仅用于排障）
 * @param {number} delayMs 延后毫秒数
 * @param {Function} task 任务体，可返回 Promise
 * @returns {void}
 */
function deferStartup(label, delayMs, task) {
  const timer = setTimeout(() => {
    try {
      const result = task();
      if (result && typeof result.catch === 'function') result.catch(() => {});
    } catch {
      /* 延后任务失败一律静默：绝不让已显示的桌宠窗受影响。 */
    }
  }, delayMs);
  if (timer && typeof timer.unref === 'function') timer.unref();
  void label;
}

app.whenReady().then(() => {
  // 第二实例：锁被首个实例持有，直接退出，不创建窗口/服务。
  if (!gotSingleInstanceLock) return;
  registerRendererProtocol();
  registerMediaReferer();

  winMgr = createWindowManager();
  fileInteraction = createFileInteractionService({
    userDataDir: USER_DATA_ROOT,
    desktopDir: process.env.BUDDY_QA_DESKTOP || app.getPath('desktop'),
    winMgr,
    emit
  });
  // v3.7.1：传入 emit，让更新服务与 IPC handler 共享同一个实例（deps._updater 缓存），
  // 否则启动自检与界面操作会各建一份状态。
  ipc.registerAll({ winMgr, store, files, todos, ai, search, userRoles, themeSvc, net: netSvc, wallpaper: wallpaperSvc, music: musicSvc, musicPlugins, tools: toolsSvc, fileInteraction, emit });

  // —— 关键路径到此为止：桌宠窗优先出现并可交互 ——
  winMgr.createPetWindow();
  // v3.8.5：加速球是第二个透明置顶窗，与桌宠窗同帧创建会让 Windows 连续合成两次
  // 桌面图层（用户看到的「刚打开就卡一下」）。文件恢复同样会改窗口位置，
  // 一起挪到首帧之后错峰执行。
  handleShellCommandLine(process.argv);
  if (pendingShellArgv.length) {
    handleShellCommandLine(pendingShellArgv);
    pendingShellArgv = [];
  }
  const hotkeyStatus = applyToggleHotkey();
  trayRef = createTray(winMgr, {
    hotkey: hotkeyStatus.hotkey,
    registered: hotkeyStatus.registered,
    phoneHotkey: hotkeyStatus.phoneHotkey,
    phoneRegistered: hotkeyStatus.phoneRegistered,
    onToggle: toggleBuddy,
    onOpenPhone: openPhone,
    getFileState: () => (fileInteraction ? fileInteraction.getState() : {}),
    onPlace: () => {
      if (!fileInteraction) return;
      const point = screen.getCursorScreenPoint();
      fileInteraction.handleRequest({
        id: `tray-place-${Date.now()}`,
        source: 'tray',
        action: 'place',
        paths: [],
        x: point.x,
        y: point.y
      }).catch((error) => {
        emit(IPC.FILE_INTERACTION_EVENT, { type: 'error', message: error.message || String(error) });
      });
    },
    tools: toolsSvc
  });

  // —— 以下全部错峰：桌宠窗已显示并可交互，重活不得抢占启动瞬间 ——
  // v3.8.5：任务之间至少错开 120ms，避免多个 reg.exe / 磁盘 I/O 同时抢占
  // 启动后的前几百毫秒（用户感知的「打开软件就卡一下」）。
  // 加速球：第二个透明置顶窗，首帧之后再建。
  deferStartup('boost-ball', 80, () => applyBoostBall());
  // v4.0.0：实时延迟悬浮条，与加速球错开，避免多个透明窗首帧同时创建。
  deferStartup('latency-bar', 140, () => applyLatencyBar());
  // v5.2.0：按键显示 HUD，与延迟条错开，避免多个透明窗首帧同时创建。
  deferStartup('key-hud', 200, () => applyKeyHud());
  // Shell 桥接会读写注册表（reg.exe），放到首帧之后。
  deferStartup('shell-bridge', 180, () => refreshShellBridge());
  // 搬运文件恢复会移动窗口，晚于桌宠窗稳定下来。
  deferStartup('restore-carry', 300, () => fileInteraction.restoreCarryOnStartup());
  // 启动补提醒：过期未提醒项会立即触发，稍晚一点不影响语义。
  deferStartup('todo-reminders', 420, () => todos.scheduleReminders());
  // 音乐在线音源增量：首次启动安装内置默认音源（用户卸载后不复活）。
  deferStartup('music-plugins', 560, () => musicPlugins.ensureBundled(BUNDLED_MUSIC_PLUGIN));
  // 网络能力增量：启动连通性轮询，状态变化推送 NET_CHANGED（面板徽标实时刷新）。
  deferStartup('net-online', 700, () => netSvc.checkOnline());
  deferStartup('net-polling', 820, () => { stopNetPolling = netSvc.startPolling({ emit, intervalMs: 60000 }); });
  // 壁纸增量：恢复上次的桌面壁纸（文件已删除时自动回落关闭）。
  deferStartup('wallpaper', 940, () => wallpaperSvc.restore());
  // 开机自启增量：同样写注册表，与 shell-bridge 拉开到 1.1s，避免两个 reg.exe 并发。
  deferStartup('auto-launch', 1100, () => applyAutoLaunch());
  // v3.7.1：自动更新自检。**不进 deferStartup**（那是启动关键路径的错峰预算，
  // 契约限定总延时 ≤1500ms）；更新检查是低优先级长任务，单独延后 8 秒，
  // 等启动期重活全部跑完再开始，避免与文件索引抢磁盘。
  // 发现新版先弹提醒，后台下载并校验；完成后倒计时 5 秒自动静默安装。
  // 用户可在提醒窗口点「稍后安装」取消本次自动重启。
  const updateTimer = setTimeout(() => {
    try {
      const general = (store.getSettings() || {}).general || {};
      if (general.autoCheckUpdate === false) return;
      if (!String(general.updateUrl || '').trim() && !String(general.updateDir || '').trim()) return;
      // 必须传与 registerAll 相同的 deps（store + emit）：
      // 更新服务靠它读设置（更新源）与用户数据目录（暂存区），
      // 且模块级单例会缓存成同一实例，与界面操作共享状态。
      ipc.getUpdaterService({ store, emit }).checkAndDownload({ autoInstall: true }).catch(() => {});
    } catch { /* 自检失败不阻塞启动 */ }
  }, 8000);
  if (typeof updateTimer.unref === 'function') updateTimer.unref();
  // 首次索引：目录未变则跳过，避免重复全量扫描。放最后 —— 它是启动期最重的 I/O。
  // ensureIndex 内部仍按「目录未变则跳过」判定，延后执行不改变该语义。
  deferStartup('file-index', 1400, () => files.ensureIndex(store.getSettings().indexDirs));
}).catch(() => {
  // 避免日志打印用户路径或密钥，仅保留失败事实。
  console.error('[Buddy] 应用启动失败');
});

app.on('window-all-closed', (event) => {
  // 托盘常驻，关闭窗口不等于退出应用。
  event.preventDefault();
});

app.on('activate', () => {
  if (winMgr) winMgr.show();
});

app.on('before-quit', () => {
  if (fileInteraction) fileInteraction.restoreCarrySync();
  todos.dispose();
  wallpaperSvc.dispose();
  try { ipc.disposeApiStudio({ store }); } catch { /* ignore */ }
  if (stopNetPolling) stopNetPolling();
  globalKeyState.stop();
  try { globalShortcut.unregisterAll(); } catch { /* ignore */ }
});
