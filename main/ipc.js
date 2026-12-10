'use strict';

/**
 * IPC 集中注册处：所有 invoke 通道统一 wrap 为 ApiResult<T>。
 * 关键职责：参数校验、错误码映射、密钥脱敏、对话意图路由（隐私边界）。
 */

const electron = require('electron');
const { ipcMain, screen } = electron;
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {
  IPC,
  ERROR_CODES,
  VIEWS,
  MAX_CHAT_LENGTH,
  SKINS,
  APPEARANCE_TYPES,
  petNameFor,
  USER_SKIN_PREFIX,
  USER_SKIN_RE,
  UUID_RE,
  ROLE_DIR,
  DATA_URL_RE,
  DEFAULT_SKIN,
  STYLE3D_IDS,
  DEFAULT_STYLE3D,
  TODO_CATEGORIES,
  COMPANION_TABS
} = require('./constants');
const nlp = require('./nlp');
const rules = require('./rules');
const search = require('./search');
const documents = require('./documents');
// 网络能力增量：连通性 / 定位 / 天气 / 新闻（纯 Node 模块，可注入 fetch）。
const { createNetService, OFFLINE_REPLY } = require('./net-status');
const weather = require('./weather');
const newsSvc = require('./news');
// 定制增量服务：均为纯 Node 模块，可注入目录做单测；此处按需惰性实例化。
const { createUserRolesService } = require('./user-roles');
const { createThemeService } = require('./theme-service');
// 抠图工作台增量：面板 ↔ 编辑器窗口的会话（纯 Node 模块，可注入 winMgr / emit）。
const { createRoleEditorService } = require('./role-editor');
// 角色养成增量：本地档案 / 加点 / 签到 / 每日任务（为后续闯关游戏预留）。
const { createRoleProgressService } = require('./role-progress');
// 雷霆战机增量：存档 / 关卡结算 / 宝箱合成商店（纯 Node 模块，目录可注入）。
const { createGameProgressService } = require('./game-progress');
// 工作便携方式增量：本机创作软件检测 + 内置工具窗口。
const appsModule = require('./apps');
const { createToolService, TOOL_IDS } = require('./tools');
// 游戏识别增强增量：官方下载渠道注册表 + 一键下载安装器（URL 白名单在主进程）。
const { createGameDownloadService, downloadPlans } = require('./game-downloads');
// 壁纸增量：Wallpaper Engine 风格桌面壁纸。
const { createWallpaperService, BUNDLED_WALLPAPER } = require('./wallpaper');
// 音乐增量：本地音乐库（ID3/歌词解析，音频经 buddy://music 协议供给）。
const { createMusicService, parseLrc } = require('./music');
// 音乐在线音源增量：MusicFree 插件协议兼容宿主（播放器本体零内置音源）。
const { createPluginHost } = require('./music-plugin');
const { createPlaylistService } = require('./playlist');
// v3.0.0 磁盘清理助手：只读扫描 + 受控回收站（纯 Node，fs/run 可注入）。
const { createDiskCleanerService } = require('./disk-cleaner');
// v3.1.0 星漫剧场：WebDAV 同步 + 更新清单（受控网络边界，可注入 fetch）。
const { createDramaSyncService } = require('./drama-sync');
// v3.5.0 DLL 医生：只读体检 + Windows 官方修复（纯 Node，fs/execFile/shell 可注入）。
const { createDllDoctorService } = require('./dll-doctor');
// v3.5.0 硬件概览：本机只读检测 + 离线跑分（os/execFile/dialog 可注入）。
const { createPcBenchmarkService } = require('./pc-benchmark');
// v4.0.0 网络检测工作台：公网 IP / 测速 / WiFi / DNS / 路由 / 端口（fetch/dns/execFile 可注入）。
const { createNetworkToolService } = require('./network-tool');
const { createApiStudioService } = require('./api-studio');
// v4.0.0 Wallpaper Engine 创意工坊壁纸发现（只读扫描，不启动 WE，依赖可注入）。
const weWallpaper = require('./we-wallpaper');
// v3.4.0 桌宠文件互动：举起 / 放下 / 摧毁（fs/attrib/winMgr 可注入）。
const { createFileInteractionService } = require('./file-interaction');
// 陪伴系统：每日签到纪念物品 / 好感度 / 赠送 / 手机桌面（纯 Node，目录可注入）。
const { createCompanionService } = require('./companion');
// v2.3.0 地牢探险：职业 / 武器 / 地图 / Boss 数值与存档（纯 Node，目录可注入）。
const { createDungeonService } = require('./dungeon');
// v3.8.1 应用商城漫剧：GitHub Releases 最新 Windows 版一键下载（受控网络边界，依赖可注入）。
const { createStoreDownloadService } = require('./store-download');
// v3.8.2 快捷方式中文名：读取 exe 版本资源里的中文描述（Base64 防乱码，依赖可注入）。
const { createExeInfoService } = require('./exe-info');
// v3.8.4 加速球遥测：CPU 温度只读采集（多源探测 + 失败降级，依赖可注入）。
const { createTelemetryService } = require('./telemetry');
const { createMoveThrottler } = require('./move-throttle');
// v3.6.0 联机对战：协议 / 传输 / 会话 / 战绩 / 配置（纯 Node，ws 惰性 require，全部依赖可注入）。
const { createPvpIpc } = require('./pvp-ipc');
// v3.8.0 加速悬浮球：安全的后台进程清理（PowerShell 只读快照 + taskkill，依赖可注入）。
const { createBoostService } = require('./boost');

/**
 * 懒取 electron 的 dialog / app。
 * 单元测试会注入只有 ipcMain 的 electron 桩，这里不能因为缺 dialog 就整个模块加载失败。
 * @returns {{dialog: object, app: object}} electron 能力
 */
function electronShell() {
  const electron = require('electron');
  return { dialog: electron.dialog, app: electron.app };
}

/**
 * 把 AI 侧的结构化失败转成带错误码的异常。
 * @param {{reason: string, message: string}} result 失败结果
 * @returns {Error} 带 code 的异常
 */
function aiFailure(result) {
  const map = {
    no_key: ERROR_CODES.E_NO_KEY,
    timeout: ERROR_CODES.E_AI_TIMEOUT,
    network: ERROR_CODES.E_AI_NETWORK
  };
  return makeError(map[result.reason] || ERROR_CODES.E_AI_HTTP, result.message || '操作失败');
}

/**
 * 构造带业务错误码的异常。
 * @param {string} code 错误码
 * @param {string} message 说明
 * @returns {Error} 异常对象
 */
function makeError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

/**
 * 成功返回。
 * @param {unknown} data 数据
 * @returns {{ok: true, data: unknown}} ApiResult
 */
function ok(data) {
  return { ok: true, data: data === undefined ? null : data };
}

/**
 * 失败返回。
 * @param {string} code 错误码
 * @param {string} message 说明
 * @returns {{ok: false, error: {code: string, message: string}}} ApiResult
 */
function fail(code, message) {
  return { ok: false, error: { code, message: message || code } };
}

/**
 * 惰性获取联机服务：单实例，测试可整体注入 deps.pvp。
 * ws / dgram / crypto / now / randomBytes / timers 均可注入，便于无显示器双实例测试。
 * @param {object} deps registerAll 依赖
 * @param {object} store 存储实例
 * @returns {object} PvpIpc 服务
 */
function pvpService(deps, store) {
  if (deps.pvp) return deps.pvp;
  if (!deps._pvp) {
    let appVersion = '3.6.0';
    try {
      appVersion = require('../package.json').version || appVersion;
    } catch {
      // package.json 不可读时回落默认版本号（仅影响版本握手文案）。
    }
    deps._pvp = createPvpIpc({
      store,
      appVersion,
      eventChannel: IPC.PVP_EVENT,
      ws: deps.pvpWs,
      dgram: deps.pvpDgram,
      crypto: deps.pvpCrypto,
      now: deps.pvpNow,
      randomBytes: deps.pvpRandomBytes,
      timers: deps.pvpTimers,
      mapIds: deps.pvpMapIds
    });
  }
  return deps._pvp;
}

/**
 * 统一包装 IPC handler。
 * @param {function} handler 业务处理函数 (payload, event) => data
 * @returns {function} ipcMain.handle 回调
 */
function wrap(handler) {
  return async (event, payload = {}) => {
    try {
      const data = await handler(payload || {}, event);
      return ok(data);
    } catch (error) {
      const code = (error && error.code) || ERROR_CODES.E_INTERNAL;
      const message = error && error.message ? error.message : String(code);
      return fail(code, message);
    }
  };
}

let activeWinMgr = null;

/**
 * 绑定事件推送目标（窗口创建后调用）。
 * @param {object} winMgr 窗口管理器
 */
function bindEvents(winMgr) {
  activeWinMgr = winMgr;
}

/**
 * 主进程向渲染进程推送事件。
 * @param {string} channel 事件通道
 * @param {object} payload 事件负载
 */
function emit(channel, payload) {
  if (!activeWinMgr || typeof activeWinMgr.send !== 'function') return;
  activeWinMgr.send(channel, payload);
}

/**
 * 惰性获取用户角色服务：测试精简 stub 未注入时也能工作（落到临时目录）。
 * @param {object} deps registerAll 依赖
 * @param {object} store 存储实例
 * @returns {object} UserRolesService
 */
function rolesService(deps, store) {
  if (deps.userRoles) return deps.userRoles;
  if (!deps._userRoles) {
    const root = store && typeof store.getUserDataDir === 'function'
      ? store.getUserDataDir()
      : path.join(os.tmpdir(), 'buddy-desktop-pet-ipc');
    deps._userRoles = createUserRolesService({ dir: path.join(root, ROLE_DIR) });
  }
  return deps._userRoles;
}

/**
 * 惰性获取角色养成服务（本地 JSON 档案，零网络）。
 * @param {object} deps registerAll 依赖
 * @param {object} store 存储实例
 * @returns {object} RoleProgressService
 */
function progressService(deps, store) {
  if (deps.roleProgress) return deps.roleProgress;
  if (!deps._roleProgress) {
    const root = store && typeof store.getUserDataDir === 'function'
      ? store.getUserDataDir()
      : path.join(os.tmpdir(), 'buddy-desktop-pet-ipc');
    deps._roleProgress = createRoleProgressService({ dir: path.join(root, 'role-progress') });
  }
  return deps._roleProgress;
}

/**
 * 惰性获取雷霆战机存档服务（本地 JSON，零网络）。
 * @param {object} deps registerAll 依赖
 * @param {object} store 存储实例
 * @returns {object} GameProgressService
 */
function gameService(deps, store) {
  if (deps.gameProgress) return deps.gameProgress;
  if (!deps._gameProgress) {
    const root = store && typeof store.getUserDataDir === 'function'
      ? store.getUserDataDir()
      : path.join(os.tmpdir(), 'buddy-desktop-pet-ipc');
    deps._gameProgress = createGameProgressService({ dir: path.join(root, 'game') });
  }
  return deps._gameProgress;
}

/**
 * 惰性获取主题服务。
 * @param {object} deps registerAll 依赖
 * @param {object} store 存储实例
 * @returns {object} ThemeService
 */
function themeService(deps, store) {
  if (deps.themeSvc) return deps.themeSvc;
  if (!deps._themeSvc) deps._themeSvc = createThemeService({ store });
  return deps._themeSvc;
}

/**
 * 惰性获取抠图工作台会话服务：测试可注入 deps.roleEditor（含 winMgr 桩）。
 * @param {object} deps registerAll 依赖
 * @param {object} winMgr 窗口管理器
 * @returns {object} RoleEditorService
 */
function roleEditorService(deps, winMgr) {
  if (deps.roleEditor) return deps.roleEditor;
  if (!deps._roleEditor) deps._roleEditor = createRoleEditorService({ winMgr, emit });
  return deps._roleEditor;
}

/**
 * 惰性获取网络服务：测试可注入 deps.net 桩；生产用默认实例（globalThis.fetch）。
 * @param {object} deps registerAll 依赖
 * @returns {object} NetService
 */
function netService(deps) {
  if (deps.net) return deps.net;
  if (!deps._net) deps._net = createNetService({});
  return deps._net;
}

/**
 * 惰性获取本机软件检测服务：测试可注入 deps.apps。
 * @param {object} deps registerAll 依赖
 * @returns {object} apps 模块
 */
function appsService(deps) {
  return deps.apps || appsModule;
}

/**
 * 惰性获取内置工具服务：测试可注入 deps.tools（并按需注入 BrowserWindow/dialog）。
 * @param {object} deps registerAll 依赖
 * @returns {object} ToolService
 */
function toolsService(deps) {
  if (deps.tools) return deps.tools;
  if (!deps._tools) deps._tools = createToolService({});
  return deps._tools;
}

/**
 * v3.0.0：惰性获取磁盘清理服务：测试可注入 deps.diskCleaner。
 * @param {object} deps registerAll 依赖
 * @returns {object} DiskCleanerService
 */
function diskCleanerService(deps) {
  if (deps.diskCleaner) return deps.diskCleaner;
  if (!deps._diskCleaner) deps._diskCleaner = createDiskCleanerService({});
  return deps._diskCleaner;
}

/** DLL 医生服务（依赖可注入，便于单测）。 */
function dllDoctorService(deps) {
  if (deps.dllDoctor) return deps.dllDoctor;
  if (!deps._dllDoctor) {
    const logDir = deps.userDataDir ? path.join(deps.userDataDir, 'dll-doctor-logs') : path.join(os.tmpdir(), 'buddy-dll-doctor');
    deps._dllDoctor = createDllDoctorService({ logDir });
  }
  return deps._dllDoctor;
}

/** 硬件概览服务（依赖可注入，便于单测）。 */
function pcBenchmarkService(deps) {
  if (deps.pcBenchmark) return deps.pcBenchmark;
  if (!deps._pcBenchmark) deps._pcBenchmark = createPcBenchmarkService({});
  return deps._pcBenchmark;
}

/** 网络检测工作台服务（依赖可注入，便于单测）。 */
function networkToolService(deps) {
  if (deps.networkTool) return deps.networkTool;
  if (!deps._networkTool) deps._networkTool = createNetworkToolService({});
  return deps._networkTool;
}

/** 接口调试工作台服务（依赖可注入，便于单测）。 */
function apiStudioService(deps) {
  if (deps.apiStudio) return deps.apiStudio;
  if (!deps._apiStudio) {
    let userDataDir = '';
    try { userDataDir = require('node:electron').app.getPath('userData'); } catch { /* 测试环境无 electron */ }
    deps._apiStudio = createApiStudioService({ userDataDir });
  }
  return deps._apiStudio;
}

/** 星漫剧场同步服务（依赖可注入，便于单测）。 */
function dramaSyncService(deps) {
  if (deps.dramaSync) return deps.dramaSync;
  if (!deps._dramaSync) deps._dramaSync = createDramaSyncService({});
  return deps._dramaSync;
}

/** 桌宠文件互动服务（依赖可注入，便于单测）。 */
function fileInteractionService(deps) {
  if (deps.fileInteraction) return deps.fileInteraction;
  if (!deps._fileInteraction) deps._fileInteraction = createFileInteractionService({});
  return deps._fileInteraction;
}

/**
 * 惰性获取自动更新服务（v3.7.1）。
 * 测试可注入 deps.updater；未注入时按当前设置（网址优先、其次目录）创建。
 *
 * 用模块级单例而不是挂在 deps 上：registerAll 的 deps 与 index.js 启动自检传的
 * deps 是两个不同对象，挂在 deps 上会各建一份实例，状态（下载进度/就绪）互不相通。
 *
 * @param {object} deps 依赖
 * @returns {object} 更新服务
 */
let sharedUpdater = null;
let updateNoticeWindow = null;

/** 把更新状态转发给独立提醒窗口（它不在 winMgr / 陪伴窗的广播范围内）。 */
function sendToUpdateNotice(channel, payload) {
  if (channel !== IPC.UPDATER_EVENT) return;
  if (!updateNoticeWindow || updateNoticeWindow.isDestroyed()) return;
  try {
    updateNoticeWindow.webContents.send(channel, payload);
  } catch { /* 推送失败不影响更新流程 */ }
}

function showUpdateNotice(payload) {
  if (!electron.BrowserWindow) return;
  if (updateNoticeWindow && !updateNoticeWindow.isDestroyed()) {
    updateNoticeWindow.show();
    // 窗口是复用的：重新检查更新时补发当前状态，避免界面停在上一轮的旧文案。
    sendToUpdateNotice(IPC.UPDATER_EVENT, sharedUpdater ? sharedUpdater.getState() : payload);
    return;
  }
  // 贴右下角（与桌宠同一侧），不遮挡屏幕中央的工作区。
  let workArea = { x: 0, y: 0, width: 1280, height: 720 };
  try {
    const display = screen.getPrimaryDisplay();
    if (display && display.workArea) workArea = display.workArea;
  } catch { /* 取不到显示器时用默认工作区 */ }
  const win = new electron.BrowserWindow({
    width: 430,
    height: 250,
    useContentSize: true,
    x: Math.round(workArea.x + workArea.width - 430 - 24),
    y: Math.round(workArea.y + workArea.height - 250 - 24),
    frame: false,
    transparent: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      devTools: false
    }
  });
  updateNoticeWindow = win;
  win.once('closed', () => { updateNoticeWindow = null; });
  // 窗口加载完成后再显示并补发一次状态：加载期间的 downloading / ready 事件
  // 可能在渲染层注册监听之前就发出去了，漏接会让界面永远停在「正在准备更新」。
  win.once('ready-to-show', () => {
    if (win.isDestroyed()) return;
    win.show();
    sendToUpdateNotice(IPC.UPDATER_EVENT, sharedUpdater ? sharedUpdater.getState() : payload);
  });
  win.loadFile(path.join(__dirname, '..', 'renderer', 'update-notice', 'update-notice.html'), {
    query: { version: String(payload && payload.manifest ? payload.manifest.version : '') }
  }).catch(() => {});
}
function updaterService(deps) {
  if (deps.updater) return deps.updater;
  if (!sharedUpdater) {
    const { createUpdaterService } = require('./updater');
    const readGeneral = () => {
      const s = deps.store && typeof deps.store.getSettings === 'function' ? deps.store.getSettings() : {};
      return (s && s.general) || {};
    };
    const userDataDir = deps.store && typeof deps.store.getUserDataDir === 'function'
      ? deps.store.getUserDataDir()
      : path.join(os.tmpdir(), 'buddy-desktop-pet-updater');
    let appVersion = '0.0.0';
    try {
      // electron 的 app 只在主进程可用；测试环境读不到时回落 0.0.0。
      const electron = require('electron');
      if (electron && electron.app && typeof electron.app.getVersion === 'function') {
        appVersion = electron.app.getVersion();
      }
    } catch { /* 读不到版本时按 0.0.0，任何新版都会被判为更新 */ }
    const baseEmit = typeof deps.emit === 'function' ? deps.emit : () => {};
    sharedUpdater = createUpdaterService({
      userDataDir,
      currentVersion: appVersion,
      getUpdateDir: () => String(readGeneral().updateDir || ''),
      getUpdateUrl: () => String(readGeneral().updateUrl || ''),
      // 状态既要送到桌宠窗 / 陪伴窗（走宿主 emit），也要送到独立提醒窗口。
      emit: (channel, payload) => {
        baseEmit(channel, payload);
        sendToUpdateNotice(channel, payload);
      },
      onNotice: showUpdateNotice,
      onInstalled: () => {
        // 安装器已脱离启动；给系统几百毫秒完成交接，再退出旧进程。
        // NSIS oneClick 默认在安装结束后重新启动应用。
        if (electron.app && typeof electron.app.quit === 'function') {
          setTimeout(() => electron.app.quit(), 300).unref?.();
        }
      }
    });
  }
  return sharedUpdater;
}

/** 仅供测试：重置模块级单例，避免用例间互相污染。 */
function resetUpdaterService() { sharedUpdater = null; }

/** 惰性获取加速清理服务（依赖可注入，便于单测）。 */
function boostService(deps) {
  if (deps.boost) return deps.boost;
  if (!deps._boost) deps._boost = createBoostService({});
  return deps._boost;
}

/** 惰性获取遥测服务（CPU 温度，依赖可注入，便于单测）。 */
function telemetryService(deps) {
  if (deps.telemetry) return deps.telemetry;
  if (!deps._telemetry) deps._telemetry = createTelemetryService({});
  return deps._telemetry;
}

/**
 * 惰性获取增量移动节流器（v3.8.5）。
 *
 * 自由活动每帧都会打到 WINDOW_MOVE_BY，直接转发会让透明置顶窗以 60Hz 频率
 * setPosition，Windows 反复重合成桌面图层 → 桌面图标刷新 + 系统卡顿。
 * 这里把位移累加后按固定节拍下发，**总位移不变**，只是位置更新变粗。
 * winMgr.moveBy 本身保持同步语义不变（其它调用方与既有测试不受影响）。
 * @param {object} deps registerAll 依赖
 * @param {object} mgr 窗口管理器
 * @returns {object} MoveThrottler
 */
function moveThrottler(deps, mgr) {
  if (deps.moveThrottler) return deps.moveThrottler;
  if (!deps._moveThrottler) {
    deps._moveThrottler = createMoveThrottler({
      sink: (dx, dy) => mgr.moveBy(dx, dy)
    });
  }
  return deps._moveThrottler;
}

/** 最近一次清理结果（只在内存中，用于悬浮球回显，不落盘）。 */
let lastBoostResult = null;

/**
 * v2.8.0：把窗口控制的目标名解析为存活的 BrowserWindow。
 * 白名单：companion + 五个工具窗 + editor；非法 target 一律回落 companion（向后兼容）。
 * @param {object} deps registerAll 依赖
 * @param {object} winMgr 窗口管理器（提供 getEditorWindow）
 * @param {string} target 目标窗口名
 * @returns {object|null}
 */
function resolveControlWindow(deps, winMgr, target) {
  const tools = toolsService(deps);
  const ids = Array.isArray(tools.TOOL_IDS) ? tools.TOOL_IDS : [];
  const name = typeof target === 'string' ? target : 'companion';
  let win = null;
  if (name === 'editor') {
    win = winMgr && typeof winMgr.getEditorWindow === 'function' ? winMgr.getEditorWindow() : null;
  } else if (ids.includes(name)) {
    win = typeof tools.getToolWindow === 'function' ? tools.getToolWindow(name) : null;
  } else {
    // companion 及任何非法 target 均回落陪伴窗（向后兼容 v2.6.0 老调用）。
    win = typeof tools.getCompanionWindow === 'function' ? tools.getCompanionWindow() : null;
  }
  return win && (typeof win.isDestroyed !== 'function' || !win.isDestroyed()) ? win : null;
}

/**
 * 惰性获取游戏下载服务：测试可注入 deps.gameDownloads。
 * @param {object} deps registerAll 依赖
 * @returns {object} GameDownloadService
 */
function gameDownloadService(deps) {
  if (deps.gameDownloads) return deps.gameDownloads;
  if (!deps._gameDownloads) deps._gameDownloads = createGameDownloadService({});
  return deps._gameDownloads;
}

/**
 * 惰性获取壁纸服务：测试可注入 deps.wallpaper。
 * @param {object} deps registerAll 依赖
 * @returns {object} WallpaperService
 */
function wallpaperService(deps) {
  if (deps.wallpaper) return deps.wallpaper;
  if (!deps._wallpaper) deps._wallpaper = createWallpaperService({ store: deps.store, emit });
  return deps._wallpaper;
}

/**
 * 惰性获取陪伴系统服务：测试可注入 deps.companion 桩。
 * @param {object} deps registerAll 依赖
 * @param {object} store 存储实例
 * @returns {object} CompanionService
 */
function companionService(deps, store) {
  if (deps.companion) return deps.companion;
  if (!deps._companion) {
    const root = store && typeof store.getUserDataDir === 'function'
      ? store.getUserDataDir()
      : path.join(os.tmpdir(), 'buddy-desktop-pet-ipc');
    deps._companion = createCompanionService({
      dir: path.join(root, 'companion'),
      // v2.3.0：签到镜像由 registerAll 注入，陪伴 state() 与养成档案取较大值。
      checkinSource: typeof deps.checkinSource === 'function' ? deps.checkinSource : null
    });
  }
  return deps._companion;
}

/**
 * 惰性获取漫剧下载服务：测试可注入 deps.storeDownload。
 * @param {object} deps registerAll 依赖
 * @returns {object} StoreDownloadService
 */
function storeDownloadService(deps, store) {
  if (deps.storeDownload) return deps.storeDownload;
  if (!deps._storeDownload) {
    const root = store && typeof store.getUserDataDir === 'function'
      ? store.getUserDataDir()
      : path.join(os.tmpdir(), 'buddy-desktop-pet-store');
    deps._storeDownload = createStoreDownloadService({ baseDir: path.join(root, 'store-apps') });
  }
  return deps._storeDownload;
}

/**
 * v3.8.2 惰性获取 exe 显示名服务：测试可注入 deps.exeInfo。
 * @param {object} deps registerAll 依赖
 */
function exeInfoService(deps) {
  if (deps.exeInfo) return deps.exeInfo;
  if (!deps._exeInfo) deps._exeInfo = createExeInfoService({});
  return deps._exeInfo;
}

/** @type {object|null} 最近一次漫剧下载进度，供进度窗加载完成后补发。 */
let lastStoreProgress = null;

/**
 * 推送一次下载进度；缓存最新值，窗口刚创建还没加载完时也不会丢状态。
 * @param {object} progress 进度对象
 */
function pushStoreProgress(progress) {
  lastStoreProgress = { ...progress, ts: Date.now() };
  // 进度展示是旁路能力：窗口已关闭 / webContents 异常时绝不能中断下载主流程。
  try { emit(IPC.STORE_DOWNLOAD_PROGRESS, lastStoreProgress); } catch { /* 推送失败不影响下载 */ }
}

/**
 * 打开独立进度窗并补发当前最新状态。
 * 窗口首次 loadURL 时页面尚未就绪，直接 emit 会丢事件，故等 did-finish-load 再送一份。
 * @param {object} deps registerAll 依赖
 */
function openStoreProgressWindow(deps) {
  const wm = deps && deps.winMgr;
  if (!wm || typeof wm.openDownloadWindow !== 'function') return;
  let win;
  try { win = wm.openDownloadWindow(); } catch { return; }
  if (!win || !win.webContents || typeof win.webContents.send !== 'function') return;
  const deliver = () => {
    if (!lastStoreProgress) return;
    try {
      if (typeof win.isDestroyed === 'function' && win.isDestroyed()) return;
      if (typeof win.webContents.isDestroyed === 'function' && win.webContents.isDestroyed()) return;
      win.webContents.send(IPC.STORE_DOWNLOAD_PROGRESS, lastStoreProgress);
    } catch { /* 窗口已在下载期间被用户关闭 */ }
  };
  if (typeof win.webContents.isLoading === 'function' && win.webContents.isLoading()) {
    // Electron 的真实事件名是 did-finish-load；旧拼写的事件名永不触发，
    // 会让进度窗首次打开时停在「正在准备」，直到下一次进度推送才有内容。
    win.webContents.once('did-finish-load', deliver);
  } else {
    deliver();
  }
}

/**
 * 惰性获取音乐服务：测试可注入 deps.music。
 * @param {object} deps registerAll 依赖
 * @returns {object} MusicService
 */
function musicService(deps) {
  if (deps.music) return deps.music;
  if (!deps._music) deps._music = createMusicService({ store: deps.store });
  return deps._music;
}

/**
 * 惰性获取 MusicFree 兼容插件宿主：测试可注入 deps.musicPlugins。
 * 插件文件落 userData/musicfree-plugins（同 MusicFree 桌面版目录约定）。
 * @param {object} deps registerAll 依赖
 * @returns {object} PluginHost
 */
function musicPluginHost(deps) {
  if (deps.musicPlugins) return deps.musicPlugins;
  if (!deps._musicPlugins) {
    const root = deps.store && typeof deps.store.getUserDataDir === 'function'
      ? deps.store.getUserDataDir()
      : path.join(os.tmpdir(), 'buddy-desktop-pet-ipc');
    deps._musicPlugins = createPluginHost({ dir: path.join(root, 'musicfree-plugins') });
  }
  return deps._musicPlugins;
}

/**
 * 惰性获取歌单服务：测试可注入 deps.playlist。
 * @param {object} deps registerAll 依赖
 * @returns {object} PlaylistService
 */
function playlistService(deps) {
  if (deps.playlist) return deps.playlist;
  if (!deps._playlist) deps._playlist = createPlaylistService({ store: deps.store });
  return deps._playlist;
}

/**
 * 皮肤白名单校验：内置四套 ∪ 已存在的 user:<uuid>。
 * @param {unknown} skin 皮肤值
 * @param {object} roles 用户角色服务
 * @returns {boolean} 是否合法
 */
function validSkin(skin, roles) {
  if (SKINS.includes(skin)) return true;
  if (typeof skin !== 'string' || !USER_SKIN_RE.test(skin)) return false;
  const id = skin.slice(USER_SKIN_PREFIX.length);
  return UUID_RE.test(id) && roles.has(id);
}

/**
 * 处理对话请求。
 * 隐私铁律：文件意图在本函数开头短路，只走本地检索，绝不联网、绝不进入 AI。
 * 普通问答按 needsWebSearch + settings.search.enabled 分流，任一步失败逐层降级。
 * @param {string} text 用户输入
 * @param {object} deps 依赖（所有新增依赖均可选访问，兼容精简测试 stub）
 * @returns {Promise<object>} ChatTurn（旧字段语义完全不变）
 */
async function handleChat(text, deps) {
  const emitEvent = typeof deps.emit === 'function' ? deps.emit : () => {};
  const searchSvc = deps.search || search;
  emitEvent(IPC.PET_EMOTE, {
    emote: 'thinking',
    action: 'tilt',
    source: 'chat-send',
    ts: Date.now()
  });

  let turn = null;
  // 回答策略意图（U12 标签用）；文件意图短路分支保持 null，绝不联网。
  let responseIntent = null;

  // ── 隐私边界：文件意图原样保留，直接走本地检索 ──
  const parsed = nlp.parse(text, Date.now());
  if (parsed.intent === 'find' || parsed.intent === 'open') {
    const files = deps.files.search(parsed);
    const reply = files.length > 0
      ? `帮你找到 ${files.length} 个相关文件，点开就能看～`
      : '没找到相关文件哦～可以在设置里检查索引目录，或换个关键词试试。';
    turn = { reply, usedAI: false, kind: 'files', files };
  } else {
    const settings = deps.store.getSettings();
    // 本地规则台词与 AI 降级回复都按当前形象自称生成；store 是唯一事实源。
    // 2 参解析 user:<uuid> 真名；1 参行为（user: → Buddy）保持不变。
    const petName = petNameFor(
      settings && settings.appearance,
      rolesService(deps, deps.store).list()
    );
    const searchCfg = settings && settings.search && typeof settings.search === 'object'
      ? settings.search
      : { enabled: true, provider: 'public', baseUrl: '', apiKey: '', engine: 'generic' };
    const needsWeb = typeof searchSvc.needsWebSearch === 'function'
      ? searchSvc.needsWebSearch(text)
      : false;
    const searchEnabled = searchCfg.enabled !== false;
    // 网络能力意图：天气 / 新闻直答（纯函数判定，零网络）。
    const wantWeather = typeof nlp.isWeatherQuery === 'function' && nlp.isWeatherQuery(text);
    const wantNews = typeof nlp.isNewsQuery === 'function' && nlp.isNewsQuery(text);
    // 意图分类是纯函数：天气/新闻也计入联网策略，复用一次判定不发起请求。
    responseIntent = typeof nlp.classifyResponseIntent === 'function'
      ? nlp.classifyResponseIntent(text, { needsWeb: needsWeb || wantWeather || wantNews })
      : 'knowledge';
    const replyStyle = settings.ai && settings.ai.replyStyle === 'detailed' ? 'detailed' : 'concise';

    // ── 网络能力增量：离线检测 + 天气/热搜/新闻直答 ──
    // 离线时按用户要求明确告知「无法访问互联网」，不再生成模糊回复。
    if ((wantWeather || wantNews || needsWeb) && searchEnabled) {
      const status = await netService(deps).checkOnline();
      if (!status.online) {
        turn = {
          reply: OFFLINE_REPLY,
          usedAI: false,
          fallbackReason: 'offline',
          kind: 'text',
          offline: true
        };
      }
    }
    // 天气：IP 定位 + Open-Meteo 直答（无需 AI Key，确定性数据不打模型）。
    if (!turn && wantWeather && searchEnabled) {
      const wx = await netService(deps).getWeather().catch(() => null);
      if (wx && Number.isFinite(wx.temperature)) {
        turn = {
          reply: weather.formatWeatherReply(wx),
          usedAI: false,
          fallbackReason: '',
          kind: 'weather',
          offline: false
        };
      }
    }
    // 新闻：有关键词走 Bing 新闻检索，纯「看看新闻」走百度热搜榜。
    if (!turn && wantNews && searchEnabled) {
      const svc = netService(deps);
      const query = newsSvc.extractNewsQuery(text);
      const newsDigest = query ? await svc.searchNews(query).catch(() => null) : null;
      if (newsDigest) {
        turn = {
          reply: typeof searchSvc.buildDigestReply === 'function'
            ? searchSvc.buildDigestReply(text, newsDigest)
            : rules.reply(text, Date.now(), petName),
          usedAI: false,
          fallbackReason: '',
          kind: 'news',
          digest: newsDigest,
          offline: false
        };
      } else {
        const hot = await svc.getHotNews().catch(() => null);
        if (hot && Array.isArray(hot.items) && hot.items.length > 0) {
          turn = {
            reply: newsSvc.formatHotReply(hot.items),
            usedAI: false,
            fallbackReason: '',
            kind: 'news',
            digest: hot.digest,
            offline: false
          };
        }
      }
    }

    // 日历/时钟：日期、星期、当前时间是确定性本地数据，直接直答（不打 AI 也不联网）。
    const wantCalendar = typeof nlp.isCalendarQuery === 'function' && nlp.isCalendarQuery(text);
    const wantClock = typeof nlp.isClockQuery === 'function' && nlp.isClockQuery(text);
    if (!turn && (wantCalendar || wantClock)) {
      turn = {
        reply: rules.reply(text, Date.now(), petName),
        usedAI: false,
        fallbackReason: '',
        kind: 'calendar'
      };
    }

    if (!turn) {
      let digest = null;
      let notice = '';
      if (needsWeb && searchEnabled) {
        try {
          // 唯一入参是用户对话文本；工具性控制项不含任何文件信息或密钥。
          digest = await searchSvc.searchWeb(text, { timeoutMs: searchCfg.timeoutMs });
        } catch {
          digest = null;
        }
        if (!digest) notice = search.SEARCH_UNAVAILABLE_NOTICE;
      }

      const hasKey = Boolean(String(settings.ai && settings.ai.apiKey || '').trim());

      const aiCfg = { ...settings.ai, petName, intent: responseIntent, replyStyle };
      if (digest && hasKey) {
        const aiTurn = await deps.ai.chat(text, aiCfg, digest);
        if (aiTurn && aiTurn.usedAI) {
          turn = { ...aiTurn, digest: digest };
        } else {
          // 模型失败：仍把摘要要点交给用户，不丢掉已获取的实质内容。
          const fallbackReply = typeof searchSvc.buildDigestReply === 'function'
            ? searchSvc.buildDigestReply(text, digest)
            : rules.reply(text, Date.now(), petName);
          turn = {
            ...(aiTurn || {}),
            reply: fallbackReply,
            usedAI: false,
            fallbackReason: (aiTurn && aiTurn.fallbackReason) || 'network',
            kind: 'text',
            digest: digest
          };
          if (notice) turn.notice = notice;
        }
      } else if (digest && !hasKey) {
        turn = {
          reply: typeof searchSvc.buildDigestReply === 'function'
            ? searchSvc.buildDigestReply(text, digest)
            : rules.reply(text, Date.now(), petName),
          usedAI: false,
          fallbackReason: 'no_key',
          kind: 'text',
          digest: digest
        };
      } else if (!hasKey) {
        turn = {
          reply: rules.reply(text, Date.now(), petName),
          usedAI: false,
          fallbackReason: 'no_key',
          kind: 'text'
        };
        if (notice) turn.notice = notice;
      } else {
        turn = await deps.ai.chat(text, aiCfg);
        if (notice) turn = { ...turn, notice: notice };
      }
    }
  }

  if (responseIntent && turn && typeof turn === 'object') turn.intent = responseIntent;
  emitEvent(IPC.PET_EMOTE, {
    emote: 'happy',
    action: 'bounce',
    bubble: String(turn && turn.reply || '').slice(0, 60),
    source: 'chat-reply',
    ts: Date.now()
  });
  return turn;
}

/**
 * 注册全部 IPC 通道。
 * @param {{winMgr: object, store: object, files: object, todos: object, ai: object}} deps 依赖
 */
function registerAll(deps = {}) {
  for (const name of ['winMgr', 'store', 'files', 'todos', 'ai']) {
    if (!deps[name]) throw new Error(`ipc.registerAll 缺少依赖: ${name}`);
  }
  const { winMgr, store, files, todos, ai } = deps;

  // v2.3.0 互通性：陪伴 state() 需要一份养成档案签到的只读镜像。
  // 放在 registerAll 内是为了复用 resolveProgressId（默认角色解析）与 progressService，
  // 且 companionService 是懒创建，首次调用时本函数已注入完毕。
  deps.checkinSource = typeof deps.checkinSource === 'function' ? deps.checkinSource : () => {
    try {
      const profile = progressService(deps, store).get(resolveProgressId({}));
      return profile && profile.checkin ? profile.checkin : null;
    } catch {
      return null;
    }
  };
  const searchSvc = deps.search || search;
  bindEvents(winMgr);
  const registered = new Set();

  /**
   * 注册单个 handler，重复注册时先移除旧 handler（避免热重载叠加）。
   * @param {string} channel 通道
   * @param {function} handler 业务处理函数
   */
  function handle(channel, handler) {
    if (registered.has(channel)) ipcMain.removeHandler(channel);
    ipcMain.handle(channel, wrap(handler));
    registered.add(channel);
  }

  handle(IPC.APP_GET_STATE, () => {
    const settings = store.getSettings();
    return {
      hasKey: Boolean(String(settings.ai.apiKey || '').trim()),
      model: settings.ai.model || '',
      settings: store.maskSettings(),
      indexStatus: files.status(),
      // 名字单一事实源：主进程解析 user:<uuid> 的真名，渲染层只消费字符串。
      currentPetName: petNameFor(settings.appearance, rolesService(deps, store).list()),
      // 角色样式单一事实源：当前自定义角色的 style（外观/滤镜），渲染层只消费归一化后的数值。
      currentRoleStyle: (() => {
        const skin = settings.appearance && settings.appearance.skin;
        if (typeof skin !== 'string' || !skin.startsWith(USER_SKIN_PREFIX)) return null;
        const id = skin.slice(USER_SKIN_PREFIX.length);
        const found = rolesService(deps, store).list().find((role) => role && role.id === id);
        return found && found.style ? found.style : null;
      })(),
      // 网络能力增量：只回缓存状态（不阻塞面板打开），轮询会持续刷新并推送。
      net: netService(deps).cachedStatus(),
      // 待办升级增量：分类定义唯一事实源下发渲染层。
      todoCategories: TODO_CATEGORIES,
      // 游戏识别增强增量：官方下载渠道计划（渲染层零硬编码 URL，只有按钮文案）。
      gameDownloads: downloadPlans(),
      // 壁纸分区增量：内置默认天气壁纸的绝对路径（渲染层直接 wallpaperSet 应用）。
      bundledWallpaper: BUNDLED_WALLPAPER
    };
  });

  /**
   * v3.8.0/3.8.1 加速悬浮球 + 进程管理：单一动作白名单。
   * state / preview / list / dragStart / dragEnd 只读；kill / clean 才真正结束进程
   * （kill 由服务重新快照校验）；disable 顺带关掉设置开关。
   */
  handle(IPC.BOOST_ACTION, async (payload) => {
    const p = payload || {};
    const action = p.action;
    const settings = store.getSettings();
    const enabled = Boolean(settings.general && settings.general.boostBallEnabled);
    const visible = typeof winMgr.isBoostBallVisible === 'function' ? winMgr.isBoostBallVisible() : false;

    if (action === 'state') return { enabled, visible, lastResult: lastBoostResult };
    if (action === 'moveBy') {
      const dx = Number(p.dx);
      const dy = Number(p.dy);
      if (!Number.isFinite(dx) || !Number.isFinite(dy)) throw makeError(ERROR_CODES.E_INVALID_ARG, '位移必须是数字');
      if (typeof winMgr.moveBoostBall === 'function') winMgr.moveBoostBall(dx, dy);
      return { moved: true };
    }
    if (action === 'preview') return await boostService(deps).preview({ excludePids: [process.pid] });
    // v3.8.4：CPU 温度只读遥测。无传感器时返回 available:false，绝不编造数字。
    if (action === 'telemetry') return await telemetryService(deps).read();
    if (action === 'clean') {
      lastBoostResult = await boostService(deps).clean({ excludePids: [process.pid] });
      return lastBoostResult;
    }
    // v3.8.1：悬浮球拖拽起止——主进程跟随系统光标，结束时回传 moved 区分点击。
    if (action === 'dragStart') {
      if (typeof winMgr.boostDragStart !== 'function') return { started: false };
      return winMgr.boostDragStart();
    }
    if (action === 'dragEnd') {
      if (typeof winMgr.boostDragEnd !== 'function') return { moved: true };
      return winMgr.boostDragEnd({ cancel: p.cancel === true });
    }
    // v3.8.1：进程管理小窗（只读列表 / 用户主动逐个结束 / 开关窗）。
    if (action === 'list') return await boostService(deps).list();
    if (action === 'kill') {
      const pid = Number(p.pid);
      if (!Number.isInteger(pid) || pid <= 0) throw makeError(ERROR_CODES.E_INVALID_ARG, '无效的进程号');
      return await boostService(deps).kill(pid);
    }
    if (action === 'openTaskManager') {
      if (typeof winMgr.openTaskManager !== 'function') return { visible: false };
      return winMgr.openTaskManager();
    }
    if (action === 'closeTaskManager') {
      if (typeof winMgr.closeTaskManager !== 'function') return { visible: false };
      return winMgr.closeTaskManager();
    }
    if (action === 'disable') {
      if (store && typeof store.setSettings === 'function') {
        store.setSettings({ general: { boostBallEnabled: false } });
      }
      if (typeof winMgr.applyBoostBall === 'function') winMgr.applyBoostBall(false);
      return { enabled: false, visible: false };
    }
    throw makeError(ERROR_CODES.E_INVALID_ARG, '未知加速操作');
  });

  // 网络能力增量：主动查询联网状态 + IP 定位（设置页/聊天徽标用）。
  handle(IPC.NET_STATUS, async () => {
    const svc = netService(deps);
    const status = await svc.checkOnline();
    let location = null;
    if (status.online) {
      try {
        location = await svc.locate();
      } catch {
        location = null;
      }
    }
    return {
      online: status.online,
      checkedAt: status.checkedAt,
      location: location
        ? { city: location.city, region: location.region, country: location.country }
        : null
    };
  });

  // v3.8.5：自由活动的高频小位移先经过节流器累加，再按节拍落到 winMgr.moveBy。
  // 总位移不丢失；透明置顶窗的 setPosition 频率从 60Hz 降到约 20Hz，桌面不再反复刷新。
  handle(IPC.WINDOW_MOVE_BY, (payload) => {
    moveThrottler(deps, winMgr).push(Number(payload.dx) || 0, Number(payload.dy) || 0);
  });

  // 拖拽：主进程直接跟随系统光标（渲染层坐标不可靠），松手时就地做贴边判定。
  handle(IPC.WINDOW_DRAG_START, () => {
    winMgr.dragStart();
  });

  handle(IPC.WINDOW_DRAG_END, (payload) => winMgr.dragEnd({ snap: payload.snap !== false }));

  handle(IPC.WINDOW_DROP, (payload) => winMgr.drop({
    screenX: Number(payload.screenX) || 0,
    screenY: Number(payload.screenY) || 0,
    width: Number(payload.width) || 0,
    height: Number(payload.height) || 0
  }));

  handle(IPC.WINDOW_RESTORE, () => {
    winMgr.restore();
  });

  handle(IPC.WINDOW_HIDE, () => {
    winMgr.hideToTray();
  });

  handle(IPC.PANEL_OPEN, (payload) => {
    const view = VIEWS.includes(payload.view) ? payload.view : 'chat';
    winMgr.openPanel(view);
  });

  // 形象切换：白名单校验 → 持久化 → 双窗推送，即时生效无需重启。
  handle(IPC.APPEARANCE_SET, (payload) => {
    if (!payload || !APPEARANCE_TYPES.includes(payload.type)
      || !validSkin(payload.skin, rolesService(deps, store))) {
      throw makeError(ERROR_CODES.E_APPEARANCE_INVALID, '形象类型或皮肤不合法');
    }
    if (Object.prototype.hasOwnProperty.call(payload, 'model')
      && typeof payload.model !== 'string') {
      throw makeError(ERROR_CODES.E_APPEARANCE_INVALID, '模型路径必须是字符串');
    }
    if (Object.prototype.hasOwnProperty.call(payload, 'style3d')
      && !STYLE3D_IDS.includes(payload.style3d)) {
      throw makeError(ERROR_CODES.E_APPEARANCE_INVALID, '3D 款式不合法');
    }
    const current = store.getSettings();
    const appearance = {
      type: payload.type,
      skin: payload.skin,
      model: typeof payload.model === 'string'
        ? payload.model
        : (current.appearance && current.appearance.model) || '',
      style3d: STYLE3D_IDS.includes(payload.style3d)
        ? payload.style3d
        : (current.appearance && current.appearance.style3d) || DEFAULT_STYLE3D
    };
    store.setSettings({ appearance });
    emit(IPC.APPEARANCE_CHANGED, appearance);
    return appearance;
  });

  // ───────── 定制增量：我的角色（本地图片，全程不联网）─────────

  handle(IPC.ROLE_ADD, (payload) => {
    const dataUrl = payload && payload.dataUrl;
    if (typeof dataUrl !== 'string' || !DATA_URL_RE.test(dataUrl)) {
      throw makeError(ERROR_CODES.E_ROLE_INVALID, '仅支持 PNG / JPG / JPEG / WEBP 图片');
    }
    const name = typeof payload.name === 'string' && payload.name.trim()
      ? payload.name.trim().slice(0, 40)
      : '我的角色';
    const source = payload.source === 'original' ? 'original' : 'cutout';
    const previousSkin = SKINS.includes(payload.previousSkin) ? payload.previousSkin : DEFAULT_SKIN;
    return rolesService(deps, store).add(dataUrl, { name, source, previousSkin });
  });

  handle(IPC.ROLE_LIST, () => rolesService(deps, store).list());

  // 角色样式自定义（角色应用）：外观 / 显示模式 / 配色滤镜，白名单校验后落盘。
  handle(IPC.ROLE_STYLE_SET, (payload) => {
    const id = payload && payload.id;
    if (typeof id !== 'string' || !UUID_RE.test(id)) {
      throw makeError(ERROR_CODES.E_ROLE_INVALID, '角色 id 不合法');
    }
    const updated = rolesService(deps, store).setStyle(id, payload && payload.style);
    if (!updated) throw makeError(ERROR_CODES.E_ROLE_NOT_FOUND, '没有找到这个角色');
    // 当前正用该角色 → 广播让桌宠窗即时应用新样式。
    const before = store.getSettings();
    const currentSkin = before && before.appearance ? before.appearance.skin : '';
    if (currentSkin === `${USER_SKIN_PREFIX}${id}`) {
      emit(IPC.APPEARANCE_CHANGED, { ...before.appearance, style: updated.style, petName: updated.name });
    }
    return updated;
  });

  handle(IPC.ROLE_REMOVE, (payload) => {
    const id = payload && payload.id;
    if (typeof id !== 'string' || !UUID_RE.test(id)) {
      throw makeError(ERROR_CODES.E_ROLE_INVALID, '角色 id 不合法');
    }
    const roles = rolesService(deps, store);
    // 必须在删除前读取当前皮肤：删除后 getSettings() 的归一化会立刻回落默认立绘。
    const before = store.getSettings();
    const currentSkin = before && before.appearance ? before.appearance.skin : '';
    const removed = roles.remove(id);
    if (!removed) throw makeError(ERROR_CODES.E_ROLE_NOT_FOUND, '没有找到这个角色');
    // 同步清理该角色的养成档案（失败不影响角色删除主流程）。
    try { progressService(deps, store).remove(id); } catch { /* ignore */ }
    // 删除的正是当前角色 → 回退到应用前的内置皮肤（C05「重置为内置形象」）。
    if (currentSkin === `${USER_SKIN_PREFIX}${id}`) {
      const appearance = {
        type: '2d',
        skin: SKINS.includes(removed.previousSkin) ? removed.previousSkin : DEFAULT_SKIN,
        model: (before.appearance && before.appearance.model) || ''
      };
      store.setSettings({ appearance });
      emit(IPC.APPEARANCE_CHANGED, appearance);
    }
    return { id };
  });

  // 智能化升级增量：角色改名（零网络）。改的是当前角色时复用 APPEARANCE_CHANGED 双窗广播。
  handle(IPC.ROLE_RENAME, (payload) => {
    const id = payload && payload.id;
    if (typeof id !== 'string' || !UUID_RE.test(id)) {
      throw makeError(ERROR_CODES.E_ROLE_INVALID, '角色 id 不合法');
    }
    const roles = rolesService(deps, store);
    const renamed = roles.rename(id, payload.name);
    if (!renamed) throw makeError(ERROR_CODES.E_ROLE_NOT_FOUND, '没有找到这个角色');
    const before = store.getSettings();
    const currentSkin = before && before.appearance ? before.appearance.skin : '';
    if (currentSkin === `${USER_SKIN_PREFIX}${id}`) {
      const appearance = {
        type: '2d',
        skin: currentSkin,
        model: (before.appearance && before.appearance.model) || '',
        style3d: STYLE3D_IDS.includes(before.appearance.style3d)
          ? before.appearance.style3d
          : DEFAULT_STYLE3D
      };
      emit(IPC.APPEARANCE_CHANGED, { ...appearance, petName: renamed.name });
    }
    return renamed;
  });

  // ───────── 抠图工作台增量：面板 ↔ 编辑器窗口（图片全程内存，零网络）─────────

  // 面板 → 主进程：把原图交给编辑器并打开（或聚焦）窗口。
  handle(IPC.ROLE_EDITOR_OPEN, (payload) => roleEditorService(deps, winMgr).open(payload && payload.dataUrl));

  // 编辑器 → 主进程：取回本次待编辑的原图（窗口加载完成后主动拉取）。
  handle(IPC.ROLE_EDITOR_PAYLOAD, () => roleEditorService(deps, winMgr).payload());

  // 编辑器 → 主进程：完成回传 PNG；主进程校验后关窗并把结果推给面板（同一通道）。
  handle(IPC.ROLE_EDITOR_RESULT, (payload) => roleEditorService(deps, winMgr).submit(payload && payload.dataUrl));

  // ───────── 角色养成增量：本地档案 / 加点 / 签到 / 每日任务（零网络）─────────

  // 角色 id：优先显式 id；缺省时从当前 appearance.skin 解析 user:<uuid>。
  const resolveProgressId = (payload) => {
    const explicit = payload && payload.id;
    if (typeof explicit === 'string' && explicit.trim()) return explicit.trim();
    const skin = store.getSettings().appearance && store.getSettings().appearance.skin;
    if (typeof skin === 'string' && skin.startsWith(USER_SKIN_PREFIX)) return skin.slice(USER_SKIN_PREFIX.length);
    // 未选自定义角色时用内置皮肤名作为档案 key，保证内置形象也能养成。
    return typeof skin === 'string' && skin ? skin : DEFAULT_SKIN;
  };

  handle(IPC.ROLE_PROGRESS_GET, (payload) => progressService(deps, store).get(resolveProgressId(payload)));

  handle(IPC.ROLE_PROGRESS_ALLOCATE, (payload) => progressService(deps, store).allocate(
    resolveProgressId(payload), payload && payload.attr
  ));

  /**
   * 每日签到的唯一入口：养成经验由 role-progress 结算，纪念物品由陪伴系统发放。
   * 两条路径（旧角色页签到 / 手机物品栏签到）都走这里，保证「签到必得纪念物」。
   * 两边各自按日期幂等，重复调用不会刷物品或经验。
   * @param {object} payload 携带可选角色 id
   * @returns {object} 养成签到结果
   */
  function performCheckin(payload) {
    const result = progressService(deps, store).checkin(resolveProgressId(payload));
    // v2.3.0 互通性修复：两侧各自按日期幂等，**互不门控**。
    // 旧实现用 if (!result.already) 把纪念物发放绑在养成侧幂等上：只要养成档案
    // 今天已签到（角色页 / 游戏内签到过），手机签到就被跳过，companion.checkinGrants
    // 永远写不进去 → 天气卡「签到 0 天」。现在无条件调用，由 companion.checkin()
    // 自身的 checkinGrants[today] 判定幂等，任何入口签到都会同时结算经验 + 纪念物。
    let companionCheckin = null;
    try {
      companionCheckin = companionService(deps, store).checkin();
    } catch {
      /* 纪念物品发放失败不影响经验结算 */
    }
    return { ...result, companion: companionCheckin };
  }

  handle(IPC.ROLE_PROGRESS_CHECKIN, (payload) => performCheckin(payload));

  handle(IPC.ROLE_PROGRESS_TASK_DONE, (payload) => progressService(deps, store).completeTask(
    resolveProgressId(payload), payload && payload.taskId
  ));

  // ───────── 雷霆战机：存档 / 结算 / 宝箱合成商店 ─────────

  handle(IPC.GAME_STATE, (payload) => {
    const save = gameService(deps, store).get();
    // 游戏属性 = 当前角色养成档案四维（供战斗加成），由主进程一次性下发。
    const roleId = resolveProgressId(payload);
    const profile = progressService(deps, store).get(roleId);
    const settings = store.getSettings();
    const appearance = (settings && settings.appearance) || {};
    return {
      ...save,
      role: { id: roleId, level: profile.level, attrs: profile.attrs, points: profile.points },
      // 完整养成档案：游戏内「角色形象」页直接消费（签到 / 每日任务 / 属性点 / 签到连续天数）。
      profile,
      // 账号形象：桌宠名字 + 当前外观，渲染层据此加载对应立绘。
      account: {
        id: roleId,
        name: petNameFor(appearance, rolesService(deps, store).list()),
        appearance: {
          type: appearance.type === '3d' ? '3d' : '2d',
          skin: typeof appearance.skin === 'string' ? appearance.skin : DEFAULT_SKIN,
          style3d: typeof appearance.style3d === 'string' ? appearance.style3d : ''
        }
      }
    };
  });

  handle(IPC.GAME_FINISH, (payload) => {
    const id = payload && payload.levelId;
    const result = payload && payload.result ? payload.result : {};
    const settled = gameService(deps, store).finishLevel(id, result);
    // 通关给当前角色加经验（闯关与养成打通），失败只给少量经验。
    if (result.win) {
      try {
        progressService(deps, store).addExp(resolveProgressId(payload), 20);
      } catch { /* 养成失败不影响战斗结算 */ }
    }
    return settled;
  });

  handle(IPC.GAME_ACTION, (payload) => {
    const svc = gameService(deps, store);
    const action = payload && payload.action;
    const p = payload || {};
    switch (action) {
      case 'boxOpen': return svc.openBox(p.boxId, p.currency);
      case 'boxOpen10': return svc.openBox10(p.boxId, p.currency);
      case 'smeltPlane': return svc.smeltPlane(p.uid);
      case 'refinePlane': return svc.refinePlane(p.uid);
      case 'chestOpen': return svc.openChest(p.chestId);
      case 'chestSpeedUp': return svc.speedUpChest(p.chestId);
      case 'synthPlane': return svc.synthPlane(p.uidA, p.uidB);
      case 'synthMech': return svc.synthMech(p.uidA, p.uidB);
      case 'synthWargod': return svc.synthWargod(p.uidA, p.uidB);
      case 'upgradeMech': return svc.upgradeMech(p.mechUid, p.materialUid);
      case 'equipPart': return svc.equipPart(p.planeUid, p.partId, p.mode);
      case 'selectPlane': return svc.selectPlane(p.uid);
      case 'upgradePlane': return svc.upgradePlane(p.uid);
      case 'upgradePart': return svc.upgradePart(p.partId);
      case 'claimQuest': return svc.claimQuest(p.scope, p.questId);
      case 'endlessFinish': return svc.endlessFinish({ wave: p.wave, score: p.score, kills: p.kills });
      case 'dungeonStart': return svc.dungeonStart(p.type);
      case 'dungeonFinish': return svc.dungeonFinish(p.type, { win: p.win, score: p.score, kills: p.kills });
      case 'buyDungeonAttempt': return svc.buyDungeonAttempt(p.type);
      case 'storySeen': return svc.markStory(p.kind, p.id);
      default: throw makeError(ERROR_CODES.E_INVALID_ARG, '未知游戏操作');
    }
  });

  // ───────── 陪伴系统：手机 / 物品栏 / 赠送 ─────────

  /**
   * 打开陪伴窗并切到指定页面。窗口已存在时不重建，改为推送 companion:navigate，
   * 避免重载页面丢失背包 hover / 商城滚动位置。
   */
  handle(IPC.COMPANION_OPEN, (payload) => {
    const tab = COMPANION_TABS.includes(payload && payload.tab) ? payload.tab : 'phone';
    const tools = toolsService(deps);
    const result = typeof tools.openCompanion === 'function'
      ? tools.openCompanion(tab)
      : { opened: false, tab, existing: false, message: '当前环境不支持陪伴窗' };
    const win = typeof tools.getCompanionWindow === 'function' ? tools.getCompanionWindow() : null;
    if (result.existing && win && win.webContents && typeof win.webContents.send === 'function') {
      win.webContents.send(IPC.COMPANION_NAVIGATE, { tab });
    }
    return result;
  });

  /**
   * 陪伴窗所有数据动作复用单一通道：action 白名单 + 参数在主进程校验。
   * 每次动作都附带完整 state 下发，渲染层无需自行拼装目录。
   */
  handle(IPC.COMPANION_ACTION, async (payload) => {
    const svc = companionService(deps, store);
    const p = payload || {};
    switch (p.action) {
      case 'state': {
        const state = svc.state();
        // v3.0：手机成就页只读聚合。判定仍留在主进程，渲染层只拿定义 / 旗标 / 进度。
        let game = null;
        try {
          const view = gameService(deps, store).get();
          const buckets = view.levelsByDifficulty || {};
          const cleared = ['normal', 'hard', 'hero'].reduce((sum, diff) => {
            const records = buckets[diff] || {};
            return sum + Object.values(records).filter((record) => record && record.cleared).length;
          }, 0);
          game = {
            definitions: view.catalog.achievements,
            flags: view.achievements,
            copy: view.catalog.achievementCopy,
            progress: { cleared, total: 180 }
          };
        } catch { game = null; }
        let dungeon = null;
        try {
          const dungeonState = dungeonService().state();
          dungeon = {
            definitions: dungeonState.catalog.achievements,
            flags: dungeonState.save.achievements || {},
            stats: dungeonState.save.stats || {}
          };
        } catch { dungeon = null; }
        return { state, achievements: { game, dungeon } };
      }
      case 'checkin': {
        const result = performCheckin(p);
        const state = svc.state();
        // 当天新发到背包第一格的纪念物，供渲染层直接弹「获得 XX」提示。
        const item = state.items.find((entry) => entry.date === state.today) || null;
        return { checkin: result, item, state };
      }
      case 'gift': {
        const got = svc.gift(p.uid);
        // 赠送后让桌宠本体说话 + 做表情，形成「送出 → 回应」的互动闭环。
        emit(IPC.PET_EMOTE, {
          emote: got.leveled ? 'surprised' : 'happy',
          action: 'bounce',
          bubble: got.line,
          ts: Date.now()
        });
        return got;
      }
      case 'interact': {
        const got = svc.interact();
        emit(IPC.PET_EMOTE, { emote: 'happy', action: 'bounce', bubble: got.line, ts: Date.now() });
        return got;
      }
      case 'appInstall': return svc.installApp(p.appId);
      case 'appMove': return svc.moveApp(p.appId, p.slot);
      case 'appRemove': return svc.removeApp(p.appId);
      // v3.8.1 漫剧一键下载：只接受固定 appId；下载校验 + 解压后自动建桌面快捷方式。
      // v3.8.2：各阶段进度推送到独立进度窗，失败时推送 error 状态。
      case 'appDownload': {
        if (p.appId !== 'drama') throw new Error('这个应用不支持一键下载');
        pushStoreProgress({
          phase: 'meta', percent: 0, received: 0, total: 0,
          message: '正在获取最新版本信息…', appId: 'drama'
        });
        openStoreProgressWindow(deps);
        try {
          const result = await storeDownloadService(deps, store).install(
            (progress) => pushStoreProgress({ ...progress, appId: 'drama' })
          );
          const shortcut = svc.addShortcut({
            id: 'shortcut-drama',
            name: '漫剧',
            target: result.exePath
          });
          return { ...result, ...shortcut };
        } catch (error) {
          const previous = lastStoreProgress || {};
          pushStoreProgress({
            phase: 'error',
            percent: Number(previous.percent) || 0,
            received: Number(previous.received) || 0,
            total: Number(previous.total) || 0,
            message: `下载失败：${String(error && error.message || error).slice(0, 120)}`,
            appId: 'drama'
          });
          throw error;
        }
      }
      // v3.8.1 用户自定义快捷方式：选择 exe / 添加 / 打开 / 移除。
      // v3.8.2：名字优先取 exe 版本资源里的中文描述（百度网盘 而非 BaiduNetdisk）。
      case 'shortcutPick': {
        const dialog = deps.dialog || electron.dialog;
        if (!dialog || typeof dialog.showOpenDialog !== 'function') {
          throw new Error('当前环境不支持选择本地文件');
        }
        const picked = await dialog.showOpenDialog({
          title: '选择要添加到手机桌面的软件',
          properties: ['openFile'],
          filters: [{ name: 'Windows 程序', extensions: ['exe'] }]
        });
        if (!picked || picked.canceled || !Array.isArray(picked.filePaths) || !picked.filePaths[0]) {
          return { canceled: true };
        }
        const target = path.resolve(picked.filePaths[0]);
        if (!/\.exe$/i.test(target)) throw new Error('只能添加 .exe 可执行程序');
        const fallback = (path.basename(target, '.exe') || '快捷方式').slice(0, 40);
        let name = fallback;
        let iconData = '';
        try {
          const service = exeInfoService(deps);
          const detected = await service.displayName(target);
          if (detected && String(detected).trim()) name = String(detected).trim().slice(0, 40);
          // v3.8.3 UI：真实 exe 图标随 picked 返回；提取失败仅回落通用字形。
          if (typeof service.icon === 'function') iconData = await service.icon(target) || '';
        } catch { /* 读取版本信息 / 图标失败时回落文件名与通用字形，不阻断添加 */ }
        return { canceled: false, name, target, iconData };
      }
      case 'shortcutAdd': return svc.addShortcut({ id: p.id, name: p.name, target: p.target, iconData: p.iconData });
      case 'shortcutRename': return svc.renameShortcut(p.id, p.name);
      // v3.8.2：对已存在（可能是旧版自动生成的英文名）的快捷方式重新识别中文名。
      case 'shortcutAutoName': {
        const target = svc.shortcutTarget(p.id);
        if (!target) throw new Error('这个快捷方式已经不存在');
        let detected = '';
        try { detected = await exeInfoService(deps).displayName(target); } catch { /* 回落为空 */ }
        const name = String(detected || '').trim().slice(0, 40);
        if (!name) return { name: '', changed: false };
        return { ...svc.renameShortcut(p.id, name), changed: true };
      }
      case 'shortcutOpen': {
        const target = svc.shortcutTarget(p.id);
        if (!target) throw new Error('这个快捷方式已经不存在');
        const shell = deps.shell || electron.shell;
        if (!shell || typeof shell.openPath !== 'function') throw new Error('当前环境不支持打开外部程序');
        const errorText = await shell.openPath(target);
        return { opened: !errorText, error: errorText || '' };
      }
      // v3.8.4：手机桌面分类文件夹（复用 companion:action 单一通道，不新增 IPC）。
      case 'folderCreate': return svc.createFolder({ name: p.name });
      case 'folderRename': return svc.renameFolder(p.folderId, p.name);
      case 'folderDelete': return svc.deleteFolder(p.folderId);
      case 'folderAddApp': return svc.addAppToFolder(p.appId, p.folderId);
      case 'folderRemoveApp': return svc.removeAppFromFolder(p.appId);
      // v2.6.0 引入、v2.8.0 扩展：无框窗的窗口控制复用本白名单，不新增 IPC 通道。
      // target 可选（缺省 companion），工具窗传各自 id；白名单校验见 resolveControlWindow。
      case 'windowMin': {
        const win = resolveControlWindow(deps, winMgr, p.target);
        if (win && typeof win.minimize === 'function') win.minimize();
        return { minimized: true, target: p.target || 'companion' };
      }
      case 'windowMax': {
        const win = resolveControlWindow(deps, winMgr, p.target);
        if (!win || typeof win.isMaximized !== 'function') return { maximized: false, target: p.target || 'companion' };
        const wasMaximized = win.isMaximized();
        if (wasMaximized && typeof win.unmaximize === 'function') win.unmaximize();
        else if (!wasMaximized && typeof win.maximize === 'function') win.maximize();
        return { maximized: !wasMaximized, target: p.target || 'companion' };
      }
      // v3.8.7：关闭与最小化/最大化同属无框窗口控制；目标不存在时静默成功，
      // 避免重复点击已关闭窗口产生未处理异常。
      case 'windowClose': {
        const win = resolveControlWindow(deps, winMgr, p.target);
        if (win && typeof win.close === 'function') win.close();
        return { closed: true, target: p.target || 'companion' };
      }
      // v3.7.5：陪伴中心置顶开关。只调 setAlwaysOnTop，不切页、不导航、不重建窗口，
      // 因此不会「顶掉」当前手机 / 背包页面；偏好落 settings，下次打开窗口仍生效。
      case 'windowPin': {
        const win = resolveControlWindow(deps, winMgr, p.target);
        const target = p.target || 'companion';
        const current = win && typeof win.isAlwaysOnTop === 'function' ? win.isAlwaysOnTop() : false;
        const pinned = typeof p.pinned === 'boolean' ? p.pinned : !current;
        if (win && typeof win.setAlwaysOnTop === 'function') {
          try { win.setAlwaysOnTop(pinned); } catch { /* 窗口已销毁时忽略 */ }
        }
        if (target === 'companion' && store && typeof store.setSettings === 'function') {
          try { store.setSettings({ general: { companionAlwaysOnTop: pinned } }); } catch { /* 持久化失败不影响本次切换 */ }
        }
        return { pinned, target };
      }
      case 'weather': {
        // 每日天气：联网能力与定位都在主进程，异常一律降级为 null（手机显示「未授权天气」）。
        const net = netService(deps);
        if (net.cachedStatus && net.cachedStatus().online === false) return { weather: null, state: svc.state() };
        const wx = typeof net.getWeather === 'function'
          ? await Promise.resolve(net.getWeather()).catch(() => null)
          : null;
        return { weather: wx || null, state: svc.state() };
      }
      default: throw makeError(ERROR_CODES.E_INVALID_ARG, '未知陪伴操作');
    }
  });

  // ───────── v2.3.0：桌宠显隐切换 / 地牢探险（3 通道） ─────────

  /** 托盘、全局快捷键、手机「Buddy 控制台」共用同一个显隐切换入口。 */
  handle(IPC.PET_TOGGLE, () => {
    const visible = typeof winMgr.isVisible === 'function' ? winMgr.isVisible() : false;
    if (visible) winMgr.hideToTray();
    else winMgr.show();
    return { visible: !visible };
  });

  // v3.4.4：桌宠透明区域鼠标穿透，避免互动后整块矩形挡住桌面点击。
  handle(IPC.PET_MOUSE_IGNORE, (payload = {}) => {
    if (typeof winMgr.setMouseIgnored === 'function') winMgr.setMouseIgnored(payload.ignore === true);
    return { ok: true, ignore: payload.ignore === true };
  });

  /** 惰性获取地牢存档服务：测试可注入 deps.dungeon。 @returns {object} */
  function dungeonService() {
    if (deps.dungeon) return deps.dungeon;
    if (!deps._dungeon) {
      const root = store && typeof store.getUserDataDir === 'function'
        ? store.getUserDataDir()
        : path.join(os.tmpdir(), 'buddy-desktop-pet-ipc');
      deps._dungeon = createDungeonService({ dir: path.join(root, 'dungeon') });
    }
    return deps._dungeon;
  }

  handle(IPC.DUNGEON_STATE, () => {
    const svc = dungeonService();
    const profile = progressService(deps, store).get(resolveProgressId({}));
    const settings = store.getSettings();
    return {
      ...svc.state(profile.level),
      // 玩家用的角色就是桌宠：名字、立绘与同一份养成档案一起下发。
      profile: {
        level: profile.level,
        exp: profile.exp,
        attrs: profile.attrs,
        points: profile.points,
        checkin: profile.checkin
      },
      petName: petNameFor(settings.appearance, rolesService(deps, store).list()),
      appearance: settings.appearance
    };
  });

  handle(IPC.DUNGEON_ACTION, (payload) => {
    const svc = dungeonService();
    const p = payload || {};
    const profile = progressService(deps, store).get(resolveProgressId({}));
    const result = svc.act(p.action, { ...p, level: profile.level });
    // 互通 1：通关经验回写同一份养成档案 → 手机角色页 / 天气卡 / 游戏三者同步升级。
    if (p.action === 'finishRun' && Number(result.exp) > 0) {
      try {
        result.profile = progressService(deps, store).addExp(
          resolveProgressId({}), Math.min(500, Math.floor(Number(result.exp)))
        );
      } catch { /* 经验上限保护失败不影响地牢结算 */ }
    }
    // 互通 2：地牢每日签到走统一入口，纪念物、养成经验、陪伴档案一次结算。
    if (p.action === 'daily' && !result.already) {
      try { result.checkin = performCheckin({}); } catch { /* ignore */ }
    }
    return result;
  });

  // ───────── v3.0.0：磁盘清理助手（只读扫描 + 受控回收站）─────────

  /**
   * 单一只读扫描通道：action 白名单 drives/browse/apps/large/describe。
   * 所有异常在通道内转成 ApiResult.error，不抛到渲染层。
   */
  handle(IPC.DISK_CLEANER_SCAN, async (payload) => {
    const svc = diskCleanerService(deps);
    const p = payload || {};
    try {
      switch (p.action) {
        case 'drives':
          return await svc.listDrives();
        case 'browse':
          return await svc.browse(p.path, { depth: p.depth });
        case 'apps':
          return await svc.detectInstalledApps(p.drive);
        case 'large':
          return await svc.findLargeItems(p.path, { limit: p.limit });
        case 'describe':
          return { ...svc.describeItem(p.name, p.path), ...svc.classifySafety(p.path) };
        default:
          return { error: { code: ERROR_CODES.E_INVALID_ARG, message: '未知的扫描动作' } };
      }
    } catch (err) {
      return { error: { code: ERROR_CODES.E_INTERNAL, message: String(err && err.message || err) } };
    }
  });

  /**
   * 清理动作：兼容旧 recycle；新增 permanent 永久删除与 emptyRecycle 清空回收站。
   * 高危动作必须在服务内再次校验 ack / 确认短语 / 路径护栏 / 批量上限。
   */
  handle(IPC.DISK_CLEANER_RECYCLE, async (payload) => {
    const svc = diskCleanerService(deps);
    try {
      const p = payload || {};
      if (p.mode === 'permanent') return await svc.deletePermanently(p);
      if (p.mode === 'emptyRecycle') return await svc.emptyRecycleBin(p);
      return await svc.recycleItems(p);
    } catch (err) {
      return { error: { code: err.code || ERROR_CODES.E_INTERNAL, message: String(err && err.message || err) } };
    }
  });

  // v3.5.0：硬件概览统一动作入口。只读采集与离线评分由服务层护栏，不联网、不写系统设置。
  handle(IPC.PC_BENCHMARK_ACTION, async (payload) => {
    const svc = pcBenchmarkService(deps);
    const p = payload || {};
    try {
      return await svc.run(p.action, p);
    } catch (err) {
      return { error: { code: err.code || ERROR_CODES.E_INTERNAL, message: String(err && err.message || err) } };
    }
  });

  // v4.0.0：网络检测统一动作入口。动作白名单、命令/域名/端口护栏均由服务层负责。
  // 悬浮条窗口控制（bar: 前缀）也走本通道：只操作窗口与本地设置，不发起任何网络请求。
  handle(IPC.NETWORK_TOOL_ACTION, async (payload) => {
    const p = payload || {};
    if (typeof p.action === 'string' && p.action.startsWith('bar:')) {
      const wm = deps && deps.winMgr;
      try {
        switch (p.action) {
          case 'bar:state': {
            const settings = store && store.getSettings ? store.getSettings() : {};
            const g = (settings && settings.general) || {};
            return {
              ok: true, action: p.action,
              enabled: Boolean(g.latencyBarEnabled), locked: g.latencyBarLocked !== false,
              position: g.latencyBarPosition || { x: -1, y: -1 }
            };
          }
          case 'bar:show':
          case 'bar:hide': {
            const settings = store && store.getSettings ? store.getSettings() : {};
            const g = (settings && settings.general) || {};
            const visible = p.action === 'bar:show';
            if (wm && typeof wm.applyLatencyBar === 'function') {
              wm.applyLatencyBar(visible, { locked: g.latencyBarLocked !== false, position: g.latencyBarPosition });
            }
            return { ok: true, action: p.action, visible };
          }
          case 'bar:setLocked': {
            if (store && typeof store.setSettings === 'function') {
              store.setSettings({ general: { latencyBarLocked: Boolean(p.locked) } });
            }
            if (wm && typeof wm.setLatencyBarMouseIgnored === 'function') {
              wm.setLatencyBarMouseIgnored(Boolean(p.locked));
            }
            return { ok: true, action: p.action, locked: Boolean(p.locked) };
          }
          case 'bar:dragStart': {
            return { ok: true, action: p.action, ...(wm && wm.latencyDragStart ? wm.latencyDragStart() : { started: false }) };
          }
          case 'bar:dragEnd': {
            const settings = store && store.getSettings ? store.getSettings() : {};
            const g = (settings && settings.general) || {};
            const locked = g.latencyBarLocked !== false;
            const result = wm && wm.latencyDragEnd ? wm.latencyDragEnd(locked) : { position: { x: -1, y: -1 } };
            if (store && typeof store.setSettings === 'function' && result.position) {
              store.setSettings({ general: { latencyBarPosition: result.position } });
            }
            return { ok: true, action: p.action, ...result };
          }
          default:
            return { ok: false, action: p.action, error: { code: ERROR_CODES.E_INVALID_ARG, message: '未知悬浮条动作' } };
        }
      } catch (err) {
        return { ok: false, action: p.action, error: { code: ERROR_CODES.E_INTERNAL, message: String(err && err.message || err) } };
      }
    }
    // v5.2.0：按键显示 HUD 窗口控制（只操作窗口与本地设置，不发起网络请求）。
    if (typeof p.action === 'string' && p.action.startsWith('keyHud:')) {
      const wm = deps && deps.winMgr;
      try {
        switch (p.action) {
          case 'keyHud:state': {
            const settings = store && store.getSettings ? store.getSettings() : {};
            const g = (settings && settings.general) || {};
            return {
              ok: true, action: p.action,
              enabled: Boolean(g.keyHudEnabled),
              position: g.keyHudPosition || { x: -1, y: -1 },
              mode: g.keyHudFullMode ? 'full' : 'compact',
              locked: wm && typeof wm.getKeyHudLocked === 'function' ? wm.getKeyHudLocked() : true
            };
          }
          case 'keyHud:dragStart':
            return { ok: true, action: p.action, ...(wm && wm.keyHudDragStart ? wm.keyHudDragStart() : { started: false }) };
          case 'keyHud:dragEnd': {
            const result = wm && wm.keyHudDragEnd ? wm.keyHudDragEnd() : { position: { x: -1, y: -1 } };
            if (store && typeof store.setSettings === 'function' && result.position) {
              store.setSettings({ general: { keyHudPosition: result.position } });
            }
            return { ok: true, action: p.action, ...result };
          }
          default:
            return { ok: false, action: p.action, error: { code: ERROR_CODES.E_INVALID_ARG, message: '未知按键显示动作' } };
        }
      } catch (err) {
        return { ok: false, action: p.action, error: { code: ERROR_CODES.E_INTERNAL, message: String(err && err.message || err) } };
      }
    }
    const svc = networkToolService(deps);
    try {
      return await svc.run(p.action, p);
    } catch (err) {
      return { ok: false, action: p.action, error: { code: ERROR_CODES.E_INTERNAL, message: String(err && err.message || err) } };
    }
  });

  // v4.3.0：接口调试工作台统一动作入口（URL / 方法 / 请求体 / 脚本 / 存储均由服务层护栏）。
  handle(IPC.API_STUDIO_ACTION, async (payload) => {
    const p = payload || {};
    const svc = apiStudioService(deps);
    try {
      return await svc.run(p.action, p);
    } catch (err) {
      return { ok: false, action: p.action, error: { code: ERROR_CODES.E_INTERNAL, message: String(err && err.message || err) } };
    }
  });

  // v3.5.0：DLL 医生统一动作入口。动作白名单、UAC 命令与官方 URL 均由服务层护栏。
  handle(IPC.DLL_DOCTOR_ACTION, async (payload) => {
    const svc = dllDoctorService(deps);
    const p = payload || {};
    try {
      return await svc.run(p.action, p);
    } catch (err) {
      return { error: { code: err.code || ERROR_CODES.E_INTERNAL, message: String(err && err.message || err) } };
    }
  });

  // v3.4.5：桌宠文件互动统一入口。
  // - carry/place/chomp/destroy 是「开始动作」，必须走 handleRequest；
  // - carryLifted/placeDropped 等是「动画回执」，仍走 rendererAction 校验任务 id。
  // 旧版把渲染层的 place 也当回执，导致点击举起文件图标永远报「未知文件互动回执」。
  handle(IPC.FILE_INTERACTION_ACTION, async (payload) => {
    const svc = fileInteractionService(deps);
    const request = payload || {};
    try {
      if (['carry', 'place', 'chomp', 'destroy'].includes(request.action)) {
        let x = Number(request.x);
        let y = Number(request.y);
        if (!Number.isFinite(x) || !Number.isFinite(y)) {
          const point = screen && typeof screen.getCursorScreenPoint === 'function'
            ? screen.getCursorScreenPoint()
            : null;
          x = point && Number.isFinite(point.x) ? point.x : 0;
          y = point && Number.isFinite(point.y) ? point.y : 0;
        }
        return await svc.handleRequest({
          ...request,
          source: request.source || 'renderer',
          paths: Array.isArray(request.paths) ? request.paths : [],
          x,
          y
        });
      }
      return await svc.rendererAction(request);
    } catch (err) {
      return { error: { code: err.code || ERROR_CODES.E_INTERNAL, message: String(err && err.message || err) } };
    }
  });

  // v3.1.0：星漫剧场同步 / 更新清单（服务内已做 URL / 超时 / 大小护栏）。
  handle(IPC.DRAMA_SYNC, async (payload) => {
    const p = payload || {};
    const svc = dramaSyncService(deps);
    if (p.action === 'webdav') return svc.webdav(p);
    if (p.action === 'update') return svc.updateCheck(p);
    throw makeError(ERROR_CODES.E_INVALID_ARG, '未知的漫剧同步动作');
  });

  // v3.8.8：本地目录 / 网址自动更新。check / download 均自动下载并安排安装。
  handle(IPC.UPDATER_ACTION, async (payload) => {
    const p = payload || {};
    const svc = updaterService(deps);
    if (p.action === 'check') return svc.checkAndDownload({ autoInstall: true });
    if (p.action === 'download') return svc.checkAndDownload({ autoInstall: true });
    if (p.action === 'cancel-auto') return svc.cancelAutoInstall();
    if (p.action === 'install') return svc.installAndRestart();
    if (p.action === 'state') return svc.getState();
    throw makeError(ERROR_CODES.E_INVALID_ARG, '未知的更新动作');
  });

  // ───────── 定制增量：主题调色 / 背景图 ─────────

  handle(IPC.THEME_SET, (payload) => {
    const changed = themeService(deps, store).apply(payload || {});
    emit(IPC.THEME_CHANGED, changed);
    // winMgr.send 只覆盖宠物窗 / 面板窗；陪伴窗由工具服务托管，单独补一次推送，
    // 让手机里的调色与设置页的调色双向即时同步。
    const tools = toolsService(deps);
    const companionWin = typeof tools.getCompanionWindow === 'function' ? tools.getCompanionWindow() : null;
    if (companionWin && companionWin.webContents && typeof companionWin.webContents.send === 'function') {
      companionWin.webContents.send(IPC.THEME_CHANGED, changed);
    }
    return changed;
  });

  handle(IPC.CHAT_SEND, async (payload) => {
    const text = typeof payload.text === 'string' ? payload.text.trim() : '';
    if (!text) throw makeError(ERROR_CODES.E_INVALID_ARG, '消息不能为空');
    if (text.length > MAX_CHAT_LENGTH) {
      throw makeError(ERROR_CODES.E_INVALID_ARG, '消息过长，请精简后再发送');
    }
    return handleChat(text, { store, files, ai, search: searchSvc, emit });
  });

  handle(IPC.TODO_LIST, () => todos.list());

  handle(IPC.TODO_ADD, (payload) => todos.add(payload.title, payload.dueAt, payload.category, payload.sub));

  handle(IPC.TODO_TOGGLE, (payload) => {
    if (typeof payload.id !== 'string' || !payload.id) {
      throw makeError(ERROR_CODES.E_INVALID_ARG, '待办 id 不能为空');
    }
    return todos.toggle(payload.id);
  });

  handle(IPC.TODO_REMOVE, (payload) => {
    if (typeof payload.id !== 'string' || !payload.id) {
      throw makeError(ERROR_CODES.E_INVALID_ARG, '待办 id 不能为空');
    }
    todos.remove(payload.id);
  });

  // ───────── 工作便携方式：本机软件检测/启动 + 内置工具窗口/保存 ─────────

  // 检测画图/剪辑/表格软件（只读探测，无网络）。
  handle(IPC.APPS_DETECT, () => appsService(deps).detectApps());

  // 启动外部软件：用户在待办「便携方式」里显式点击才触发。
  handle(IPC.APPS_OPEN, async (payload) => {
    const result = await appsService(deps).launchApp(payload && payload.exe);
    if (!result.ok) throw makeError(ERROR_CODES.E_INVALID_ARG, result.message || '启动失败');
    return { launched: true };
  });

  /**
   * 游戏官方渠道：type='site' 打开官网，type='installer' 下载安装器到「下载」目录并运行。
   * 安全：URL / 文件名全部在主进程按硬编码白名单校验，渲染层无法指定任意地址。
   * 下载过程通过 APPS_GAME_DOWNLOAD_PROGRESS 推送进度（主进程内已节流至 1s 一次）。
   */
  handle(IPC.APPS_GAME_DOWNLOAD, async (payload) => {
    const result = await gameDownloadService(deps).run(payload || {}, {
      onProgress: (progress) => emit(IPC.APPS_GAME_DOWNLOAD_PROGRESS, progress)
    });
    if (!result || result.ok !== true) {
      throw makeError(ERROR_CODES.E_INVALID_ARG, (result && result.message) || '下载失败');
    }
    return result;
  });

  // 打开内置工具窗口（paint / video，单例复用）。
  handle(IPC.TOOL_OPEN, (payload) => {
    const tool = payload && payload.tool;
    if (!TOOL_IDS.includes(tool)) {
      throw makeError(ERROR_CODES.E_INVALID_ARG, '未知工具类型');
    }
    // v3.6.0（K-16）：可选 query 深链（如 mode=pvp），仅接受白名单字符。
    const query = payload && typeof payload.query === 'string'
      ? payload.query.replace(/[^A-Za-z0-9_=&.-]/g, '').slice(0, 64)
      : '';
    return toolsService(deps).openTool(tool, query);
  });

  // 工具导出保存：PNG 画作 / WebM 剪辑，写入用户在对话框中显式选择的位置。
  handle(IPC.TOOL_SAVE, async (payload) => toolsService(deps).saveFile(payload || {}));

  // ───────── 壁纸增量：选择文件 / 应用壁纸 ─────────

  // 系统文件选择框：html 或视频，由 mode 决定过滤器。
  handle(IPC.WALLPAPER_PICK, async (payload) => {
    const kind = payload && payload.kind === 'video' ? 'video' : 'html';
    const { dialog } = electronShell();
    if (!dialog) throw makeError(ERROR_CODES.E_INTERNAL, '当前环境不支持文件选择');
    const win = winMgr.getPanelWindow && winMgr.getPanelWindow();
    const result = await dialog.showOpenDialog(win, {
      title: kind === 'video' ? '选择视频壁纸' : '选择网页壁纸（HTML）',
      properties: ['openFile'],
      filters: kind === 'video'
        ? [{ name: '视频文件', extensions: ['mp4', 'webm', 'm4v', 'mov'] }]
        : [{ name: '网页文件', extensions: ['html', 'htm'] }]
    });
    if (!result || result.canceled || !result.filePaths.length) return null;
    return result.filePaths[0];
  });

  // 应用壁纸：wallpaper 服务负责校验、建窗、持久化与广播。
  handle(IPC.WALLPAPER_SET, (payload) => wallpaperService(deps).setWallpaper(payload || {}));

  // v4.1.0：视频壁纸声音实时切换（只改当前壁纸窗，不重建、不切壁纸）。
  handle(IPC.WALLPAPER_AUDIO, (payload) => wallpaperService(deps).setAudio(payload || {}));

  // v4.0.0：扫描本机 Wallpaper Engine 创意工坊壁纸（纯只读，不启动 WE、不改动 WE 文件）。
  // Steam 安装路径优先从注册表补，盘符 / libraryfolders.vdf / 用户自定义目录由服务层兜底。
  handle(IPC.WE_WALLPAPER_SCAN, () => {
    const steamRoots = [];
    try {
      const { execFileSync } = require('node:child_process');
      const out = execFileSync('reg',
        ['query', 'HKLM\\SOFTWARE\\WOW6432Node\\Valve\\Steam', '/v', 'InstallPath'],
        { encoding: 'utf8', timeout: 2000, windowsHide: true });
      const match = /InstallPath\s+REG_SZ\s+(.+)/i.exec(String(out || ''));
      if (match && match[1]) steamRoots.push(match[1].trim());
    } catch { /* 非 Windows / 无该项时靠盘符与 VDF 扫描 */ }
    let extraRoots = [];
    try {
      const settings = store && store.getSettings ? store.getSettings() : {};
      const configured = settings && settings.wallpaper && settings.wallpaper.weRoots;
      if (Array.isArray(configured)) extraRoots = configured.slice(0, 8);
    } catch { /* 设置不可读不影响扫描 */ }
    try {
      return weWallpaper.scan({ steamRoots, extraRoots });
    } catch (err) {
      return {
        roots: [], items: [],
        counts: { total: 0, usable: 0, video: 0, web: 0, scene: 0, other: 0 },
        checkedAt: Date.now(), error: String((err && err.message) || err)
      };
    }
  });

  // —— 音乐功能增量：本地音乐库（零网络，只播用户本机文件）——
  handle(IPC.MUSIC_LIST, async () => {
    const tracks = await musicService(deps).scan();
    return { dirs: musicService(deps).dirs(), tracks };
  });
  handle(IPC.MUSIC_ADD_DIR, () => musicService(deps).addDir());
  handle(IPC.MUSIC_REMOVE_DIR, (payload) => musicService(deps).removeDir(String((payload && payload.dir) || '')));
  handle(IPC.MUSIC_LRC, async (payload) => {
    const lines = await musicService(deps).lyrics(String((payload && payload.id) || ''));
    return { lines };
  });

  // —— 音乐在线音源增量：MusicFree 兼容插件宿主（播放器本体零内置音源）——
  // 列出已安装插件（含加载失败项，供渲染层提示）。
  handle(IPC.MUSIC_PLUGIN_LIST, () => musicPluginHost(deps).list());

  // 安装插件：系统对话框选择 .js 文件，主进程校验后落盘。
  handle(IPC.MUSIC_PLUGIN_ADD, async () => {
    const { dialog } = electronShell();
    if (!dialog) throw makeError(ERROR_CODES.E_INTERNAL, '当前环境不支持文件选择');
    const win = winMgr.getPanelWindow && winMgr.getPanelWindow();
    const result = await dialog.showOpenDialog(win, {
      title: '选择音源插件（MusicFree 协议 .js 文件）',
      properties: ['openFile'],
      filters: [{ name: '插件文件', extensions: ['js'] }]
    });
    if (!result || result.canceled || !result.filePaths.length) return null;
    return musicPluginHost(deps).installFile(result.filePaths[0]);
  });

  // 卸载插件。
  handle(IPC.MUSIC_PLUGIN_REMOVE, (payload) => {
    const platform = String((payload && payload.platform) || '');
    if (!platform) throw makeError(ERROR_CODES.E_INVALID_ARG, '缺少插件名');
    return musicPluginHost(deps).remove(platform);
  });

  // 在线搜索（关键词走插件，绝不进入本地文件索引或 AI）。
  handle(IPC.MUSIC_SEARCH, (payload) => {
    const keyword = String((payload && payload.keyword) || '').trim();
    if (!keyword) throw makeError(ERROR_CODES.E_INVALID_ARG, '搜索关键词不能为空');
    return musicPluginHost(deps).search(
      String((payload && payload.platform) || ''),
      keyword,
      Number(payload && payload.page) || 0
    );
  });

  // 取播放地址与歌词：音频由 <audio> 直连插件返回的 http(s) 直链；
  // rawLrc 在主进程解析为时间轴（渲染层零解析负担）。
  handle(IPC.MUSIC_PLUGIN_MEDIA, async (payload) => {
    const item = payload && payload.musicItem;
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw makeError(ERROR_CODES.E_INVALID_ARG, '缺少音乐条目');
    }
    const host = musicPluginHost(deps);
    const platform = String((payload && payload.platform) || item.platform || '');
    const source = await host.media(platform, item);
    if (!source || !source.url) {
      throw makeError(ERROR_CODES.E_NOT_IMPLEMENTED, '插件未返回可用音源，无法播放该曲目');
    }
    let lines = null;
    try {
      const lyric = await host.lyric(platform, item);
      if (lyric && typeof lyric.rawLrc === 'string' && lyric.rawLrc.trim()) {
        const parsed = parseLrc(lyric.rawLrc);
        lines = parsed.length > 0 ? parsed : null;
      }
    } catch {
      /* 歌词失败不影响播放。 */
    }
    return { url: source.url, headers: source.headers, lines };
  });

  // —— 音乐歌单增量：本地/在线曲目收藏（持久化 settings.music.playlists）——
  handle(IPC.PLAYLIST_LIST, () => playlistService(deps).list());
  handle(IPC.PLAYLIST_CREATE, (payload) => playlistService(deps).create(payload && payload.name));
  handle(IPC.PLAYLIST_REMOVE, (payload) => playlistService(deps).remove(String((payload && payload.id) || '')));
  handle(IPC.PLAYLIST_ADD_TRACK, (payload) => playlistService(deps).addTrack(
    String((payload && payload.id) || ''),
    payload && payload.track
  ));
  handle(IPC.PLAYLIST_REMOVE_TRACK, (payload) => playlistService(deps).removeTrack(
    String((payload && payload.id) || ''),
    String((payload && payload.key) || '')
  ));

  handle(IPC.SETTINGS_GET, () => store.maskSettings());

  /**
   * 测试 AI 接口连通性。
   * 输入允许只带表单里的待保存值；Key 留空时回退到已保存的 Key（面板出于安全
   * 不回显真实 Key，用户直接点"测试"时表单里 Key 是空的）。
   * 隐私：只向外发一条固定短句，绝不带任何本地文件或索引信息。
   */
  handle(IPC.AI_TEST, async (payload) => {
    const patch = payload && typeof payload === 'object' ? payload : {};
    const saved = store.getSettings().ai || {};
    const pick = (value, fallback) => {
      const text = typeof value === 'string' ? value.trim() : '';
      return text || fallback;
    };
    const result = await deps.ai.testConnection({
      baseUrl: pick(patch.baseUrl, saved.baseUrl || ''),
      apiKey: pick(patch.apiKey, saved.apiKey || ''),
      model: pick(patch.model, saved.model || ''),
      timeoutMs: Number(patch.timeoutMs) > 0 ? Number(patch.timeoutMs) : saved.timeoutMs
    });
    if (result.ok) return result;
    throw makeError(
      result.reason === 'no_key'
        ? ERROR_CODES.E_NO_KEY
        : result.reason === 'timeout'
          ? ERROR_CODES.E_AI_TIMEOUT
          : result.reason === 'network'
            ? ERROR_CODES.E_AI_NETWORK
            : ERROR_CODES.E_AI_HTTP,
      result.message
    );
  });

  handle(IPC.SETTINGS_SET, (payload) => {
    const patch = payload.patch;
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw makeError(ERROR_CODES.E_INVALID_ARG, '设置补丁必须是对象');
    }
    if (patch.ai && typeof patch.ai === 'object'
      && Object.prototype.hasOwnProperty.call(patch.ai, 'replyStyle')
      && !['concise', 'detailed'].includes(patch.ai.replyStyle)) {
      throw makeError(ERROR_CODES.E_INVALID_ARG, '回答风格不合法');
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'indexDirs')
      && (!Array.isArray(patch.indexDirs)
        || !patch.indexDirs.every((item) => typeof item === 'string' && item.trim()))) {
      throw makeError(ERROR_CODES.E_INVALID_ARG, '索引目录必须是非空字符串数组');
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'appearance')) {
      const appearance = patch.appearance;
      if (!appearance || typeof appearance !== 'object' || Array.isArray(appearance)) {
        throw makeError(ERROR_CODES.E_APPEARANCE_INVALID, '形象配置必须是对象');
      }
      if (Object.prototype.hasOwnProperty.call(appearance, 'type')
        && !APPEARANCE_TYPES.includes(appearance.type)) {
        throw makeError(ERROR_CODES.E_APPEARANCE_INVALID, '形象类型只能是 2d 或 3d');
      }
      if (Object.prototype.hasOwnProperty.call(appearance, 'skin')
        && !validSkin(appearance.skin, rolesService(deps, store))) {
        throw makeError(ERROR_CODES.E_APPEARANCE_INVALID, '不支持的皮肤');
      }
      if (Object.prototype.hasOwnProperty.call(appearance, 'model')
        && typeof appearance.model !== 'string') {
        throw makeError(ERROR_CODES.E_INVALID_ARG, '模型路径必须是字符串');
      }
      if (Object.prototype.hasOwnProperty.call(appearance, 'style3d')
        && !STYLE3D_IDS.includes(appearance.style3d)) {
        throw makeError(ERROR_CODES.E_APPEARANCE_INVALID, '3D 款式不合法');
      }
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'search')) {
      const searchPatch = patch.search;
      if (!searchPatch || typeof searchPatch !== 'object' || Array.isArray(searchPatch)) {
        throw makeError(ERROR_CODES.E_INVALID_ARG, '搜索配置必须是对象');
      }
      if (Object.prototype.hasOwnProperty.call(searchPatch, 'enabled')
        && typeof searchPatch.enabled !== 'boolean') {
        throw makeError(ERROR_CODES.E_INVALID_ARG, '搜索开关必须是布尔值');
      }
      if (Object.prototype.hasOwnProperty.call(searchPatch, 'provider')
        && !['public', 'custom'].includes(searchPatch.provider)) {
        throw makeError(ERROR_CODES.E_INVALID_ARG, '搜索模式不合法');
      }
      for (const field of ['baseUrl', 'apiKey']) {
        if (Object.prototype.hasOwnProperty.call(searchPatch, field)
          && typeof searchPatch[field] !== 'string') {
          throw makeError(ERROR_CODES.E_INVALID_ARG, `${field} 必须是字符串`);
        }
      }
      if (Object.prototype.hasOwnProperty.call(searchPatch, 'engine')
        && !['tavily', 'serper', 'generic'].includes(searchPatch.engine)) {
        throw makeError(ERROR_CODES.E_INVALID_ARG, '搜索引擎类型不合法');
      }
    }
    const before = store.getSettings();
    const next = store.setSettings(patch);
    const oldDirs = Array.isArray(before.indexDirs) ? before.indexDirs : [];
    const dirsChanged = Object.prototype.hasOwnProperty.call(patch, 'indexDirs')
      && (oldDirs.length !== next.indexDirs.length
        || oldDirs.some((dir, at) => dir !== next.indexDirs[at]));
    if (dirsChanged) {
      // 目录变更触发后台重建；若首启索引仍在跑，等待其结束后再重建，避免变更丢失。
      files.rebuild(next.indexDirs, { wait: true }).catch(() => {});
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'appearance')) {
      emit(IPC.APPEARANCE_CHANGED, next.appearance);
    }
    if (patch.general && typeof patch.general === 'object'
      && Object.prototype.hasOwnProperty.call(patch.general, 'petMode')
      && !['stay', 'free'].includes(patch.general.petMode)) {
      throw makeError(ERROR_CODES.E_INVALID_ARG, '活动模式不合法');
    }
    if (patch.general && Object.prototype.hasOwnProperty.call(patch.general, 'hideQuickBar')) {
      // 复用既有外观广播，附加快捷栏状态，避免新增 IPC 通道。
      emit(IPC.APPEARANCE_CHANGED, { ...next.appearance, hideQuickBar: next.general.hideQuickBar });
    }
    // 到点提醒开关切换后重排：关闭时清掉旧定时器，重新开启时立刻补提醒过期待办。
    if (before.general && next.general
      && before.general.reminderEnabled !== next.general.reminderEnabled
      && typeof todos.scheduleReminders === 'function') {
      todos.scheduleReminders();
    }
  });

  handle(IPC.INDEX_STATUS, () => files.status());

  handle(IPC.INDEX_REBUILD, () => files.rebuild());

  handle(IPC.FILE_OPEN, async (payload) => {
    const target = typeof payload.path === 'string' ? payload.path : '';
    if (!target.trim()) throw makeError(ERROR_CODES.E_INVALID_ARG, '文件路径不能为空');
    await files.open(target, Boolean(payload.reveal));
  });

  // ─────────────── 文档交付：读取 / 选择 / 改稿 / 另存 ───────────────

  /**
   * 读取文档并只回传面板需要的字段（不把整张表格的原始网格塞进 IPC）。
   * @param {string} filePath 绝对路径
   * @returns {object} 文档元信息与正文
   */
  function readDocMeta(filePath) {
    let doc;
    try {
      doc = documents.readDocument(filePath, { maxRows: 400 });
    } catch (error) {
      throw makeError(ERROR_CODES.E_INVALID_ARG, error.message);
    }
    return {
      kind: doc.kind,
      name: doc.name,
      path: doc.path,
      size: doc.size,
      text: doc.text,
      truncated: Boolean(doc.truncated),
      editable: Boolean(doc.editable),
      hint: doc.hint || '',
      sheetName: doc.sheetName || '',
      rowCount: doc.rowCount || 0,
      colCount: doc.colCount || 0
    };
  }

  handle(IPC.DOC_OPEN, (payload) => {
    const target = typeof payload.path === 'string' ? payload.path : '';
    if (!target.trim()) throw makeError(ERROR_CODES.E_INVALID_ARG, '文件路径不能为空');
    return readDocMeta(target);
  });

  /**
   * 桌宠窗收到拖放的文件。
   * 两条路同时准备：面板已打开时靠事件推送即时生效；刚创建的面板可能还没挂监听，
   * 于是同时暂存一份，面板激活时用 doc:takePending 取走。任一到达即可用。
   */
  let pendingDoc = null;
  handle(IPC.DOC_SHARE, (payload) => {
    const target = typeof payload.path === 'string' ? payload.path : '';
    if (!target.trim()) throw makeError(ERROR_CODES.E_INVALID_ARG, '文件路径不能为空');
    const meta = readDocMeta(target);
    pendingDoc = meta;
    // 拖到桌宠后直接进入已有手机应用，由手机聊天接收文件。
    const tools = toolsService(deps);
    const result = typeof tools.openCompanion === 'function'
      ? tools.openCompanion('phone')
      : { opened: false, existing: false };
    const companionWin = typeof tools.getCompanionWindow === 'function' ? tools.getCompanionWindow() : null;
    if (result.existing && companionWin && companionWin.webContents) {
      companionWin.webContents.send(IPC.COMPANION_NAVIGATE, { tab: 'phone', app: 'chat' });
    }
    const deliverToPhone = () => {
      if (!companionWin || companionWin.isDestroyed()) return;
      companionWin.webContents.send(IPC.COMPANION_NAVIGATE, { tab: 'phone', app: 'chat' });
      companionWin.webContents.send(IPC.DOC_SHARED, meta);
    };
    if (companionWin && companionWin.webContents && typeof companionWin.webContents.isLoading === 'function'
      && companionWin.webContents.isLoading()) {
      companionWin.webContents.once('did-finish-load', deliverToPhone);
    } else {
      setTimeout(deliverToPhone, 50);
    }
    return meta;
  });

  handle(IPC.DOC_TAKE_PENDING, () => {
    const doc = pendingDoc;
    pendingDoc = null;
    return doc;
  });

  // 系统文件选择框：用户主动点「添加文件」时才会触发。
  handle(IPC.DOC_PICK, async () => {
    const { dialog } = electronShell();
    if (!dialog) throw makeError(ERROR_CODES.E_INTERNAL, '当前环境不支持文件选择');
    const win = (winMgr.getPanelWindow && winMgr.getPanelWindow())
      || (winMgr.getPetWindow && winMgr.getPetWindow());
    const result = await dialog.showOpenDialog(win, {
      title: `选择要交给 ${petNameFor(store.getSettings().appearance, rolesService(deps, store).list())} 的文件`,
      properties: ['openFile'],
      filters: [
        { name: '支持的全部文档', extensions: ['txt', 'md', 'json', 'csv', 'tsv', 'log', 'yml', 'yaml', 'docx', 'xlsx', 'pdf'] },
        { name: 'Word 文档', extensions: ['docx'] },
        { name: 'Excel 表格', extensions: ['xlsx'] },
        { name: '纯文本', extensions: ['txt', 'md', 'json', 'csv'] },
        { name: 'PDF（只读）', extensions: ['pdf'] }
      ]
    });
    if (!result || result.canceled || !result.filePaths.length) return null;
    return readDocMeta(result.filePaths[0]);
  });

  /**
   * 改稿 / 就文档提问。
   *
   * 意图先本地判定：带「改、润色、精简…」等动词走改稿（产出改动预览，不落盘），
   * 否则走只读问答。这样「这份文档讲了什么」绝不会顺手把文件改了。
   */
  handle(IPC.DOC_REVISE, async (payload) => {
    const target = typeof payload.path === 'string' ? payload.path : '';
    const instruction = typeof payload.text === 'string' ? payload.text.trim() : '';
    if (!target.trim()) throw makeError(ERROR_CODES.E_INVALID_ARG, '还没有选择文件');
    if (!instruction) throw makeError(ERROR_CODES.E_INVALID_ARG, '说说你想怎么改，或者想问什么');
    if (instruction.length > MAX_CHAT_LENGTH) {
      throw makeError(ERROR_CODES.E_INVALID_ARG, '指令过长，请精简后再发送');
    }

    const meta = readDocMeta(target);
    const aiCfg = store.getSettings().ai;
    emit(IPC.PET_EMOTE, { emote: 'thinking', action: 'tilt', bubble: '让我看看这份文件…' });

    const wantsEdit = documents.isEditInstruction(instruction);

    if (wantsEdit && !meta.editable) {
      return {
        mode: 'readonly',
        doc: meta,
        reply: `PDF 只能读不能改。你可以直接告诉我想怎么改，我把改好的内容写给你，或者把内容贴成 .txt/.md 再交给我。`
      };
    }

    if (wantsEdit) {
      const result = await ai.reviseDocument(
        { text: meta.text, instruction, fileName: meta.name, kind: meta.kind },
        aiCfg
      );
      if (!result.ok) throw aiFailure(result);
      const ops = documents.diffLines(meta.text, result.text);
      return {
        mode: 'revise',
        doc: meta,
        before: meta.text,
        after: result.text,
        changes: result.changes,
        stat: documents.diffStat(ops),
        blocks: documents.diffBlocks(ops, 30)
      };
    }

    const answer = await ai.answerAboutDocument(
      { text: meta.text, question: instruction, fileName: meta.name },
      aiCfg
    );
    if (!answer.ok) throw aiFailure(answer);
    return { mode: 'answer', doc: meta, reply: answer.reply };
  });

  // 另存修改版：只写副本，原文件字节级不变。
  handle(IPC.DOC_APPLY, (payload) => {
    const target = typeof payload.path === 'string' ? payload.path : '';
    const text = typeof payload.text === 'string' ? payload.text : '';
    if (!target.trim()) throw makeError(ERROR_CODES.E_INVALID_ARG, '缺少原文件路径');
    if (!text.trim()) throw makeError(ERROR_CODES.E_INVALID_ARG, '修改后的内容为空，已取消保存');
    try {
      return documents.saveRevisedCopy(target, text);
    } catch (error) {
      throw makeError(ERROR_CODES.E_INVALID_ARG, error.message);
    }
  });

  // ─────────────── 需求生成：拆条目 + 存文档 ───────────────

  handle(IPC.REQ_DRAFT, async (payload) => {
    const idea = typeof payload.idea === 'string' ? payload.idea.trim() : '';
    if (!idea) throw makeError(ERROR_CODES.E_INVALID_ARG, '先说说你想要什么');
    if (idea.length > MAX_CHAT_LENGTH) {
      throw makeError(ERROR_CODES.E_INVALID_ARG, '描述过长，请精简后再试');
    }
    emit(IPC.PET_EMOTE, { emote: 'thinking', action: 'tilt', bubble: '我来整理成需求…' });
    const result = await ai.draftRequirements({ idea }, store.getSettings().ai);
    if (!result.ok) throw aiFailure(result);
    return result;
  });

  // 需求文档存成 Markdown，落在「文档/Buddy需求」下，重名自动加序号。
  handle(IPC.REQ_EXPORT, (payload) => {
    const title = typeof payload.title === 'string' && payload.title.trim() ? payload.title.trim() : '需求草案';
    const markdown = typeof payload.markdown === 'string' ? payload.markdown : '';
    if (!markdown.trim()) throw makeError(ERROR_CODES.E_INVALID_ARG, '没有可保存的内容');
    const { app } = electronShell();
    if (!app) throw makeError(ERROR_CODES.E_INTERNAL, '当前环境无法定位文档目录');

    const dir = path.join(app.getPath('documents'), 'Buddy需求');
    fs.mkdirSync(dir, { recursive: true });
    const safe = title.replace(/[\\/:*?"<>|\r\n]/g, '_').slice(0, 60) || '需求草案';
    let target = path.join(dir, `${safe}.md`);
    let index = 2;
    while (fs.existsSync(target)) {
      target = path.join(dir, `${safe}-${index}.md`);
      index += 1;
    }
    fs.writeFileSync(target, markdown, 'utf8');
    return { path: target, name: path.basename(target) };
  });

  // ───────── v3.6.0：联机对战（8 个 invoke 通道 + PVP_EVENT 推送） ─────────
  //
  // PVP_EVENT 是推送通道，**不在此注册 handler**：由 PvpSession 直接持有
  // PVP_HOST_START / PVP_JOIN 的 event.sender 并 sender.send(IPC.PVP_EVENT, …)，
  // 绕过 winMgr.send()（它会一律落到面板窗）。main/windows.js 零改动。

  handle(IPC.PVP_HOST_START, (payload, event) => pvpService(deps, store).hostStart(payload, event));
  handle(IPC.PVP_JOIN, (payload, event) => pvpService(deps, store).join(payload, event));
  handle(IPC.PVP_DISCOVER, (payload) => pvpService(deps, store).discover(payload));
  handle(IPC.PVP_SEND, (payload) => pvpService(deps, store).send(payload));
  handle(IPC.PVP_LEAVE, (payload) => pvpService(deps, store).leave(payload));
  handle(IPC.PVP_CONFIG_GET, () => pvpService(deps, store).configGet());
  handle(IPC.PVP_CONFIG_SET, (payload) => pvpService(deps, store).configSet(payload));
  handle(IPC.PVP_RECORDS_GET, () => pvpService(deps, store).recordsGet());

  return registered;
}

/** 移除全部已注册 handler（测试或重载时使用）。 */
function unregisterAll() {
  for (const channel of Object.values(IPC)) {
    try {
      ipcMain.removeHandler(channel);
    } catch {
      // 未注册的通道直接忽略
    }
  }
}

module.exports = {
  IPC,
  ERROR_CODES,
  makeError,
  ok,
  fail,
  wrap,
  bindEvents,
  emit,
  handleChat,
  registerAll,
  unregisterAll,
  // v3.7.1：供 index.js 启动自检复用同一个更新服务实例（与 IPC handler 共享状态）。
  getUpdaterService: (deps) => updaterService(deps),
  // v4.3.0：退出前关闭 API Studio 的 WebSocket 连接与进行中的请求。
  disposeApiStudio: (deps) => {
    try { apiStudioService(deps).dispose(); } catch { /* ignore */ }
  },
  resetUpdaterService
};
