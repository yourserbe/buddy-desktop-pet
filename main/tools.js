'use strict';

/**
 * 内置创作工具：专业绘图工作台（paint）与多轨剪辑工作台（video）。
 * 各自独占一个 BrowserWindow（与宠物窗/面板窗同一套安全基线：
 * contextIsolation + sandbox + 白名单 preload），同类型窗口单例复用。
 * 保存走系统对话框，只写到用户显式选择的位置。
 */

const path = require('node:path');

const PRELOAD_PATH = path.join(__dirname, '..', 'preload', 'preload.js');

/** 工具窗口定义：buddy:// 路径、标题、默认尺寸。 */
const TOOLS = Object.freeze({
  // v3.2.0：创作工具升级为专业工作台，扩大默认窗口以容纳图层/素材/检查器/多轨时间线。
  paint: { url: 'buddy://app/paint/paint.html', title: 'Buddy Studio · 画板', width: 1280, height: 820, min: [1024, 680] },
  video: { url: 'buddy://app/video/video.html', title: 'Buddy Studio · 剪辑', width: 1360, height: 880, min: [1100, 720] },
  game: { url: 'buddy://app/game/game.html', title: '雷霆战机', width: 900, height: 880, min: [760, 700] },
  // v2.4.1：地牢探险窗口放大——默认 1440×900，显示时直接最大化（保留标题栏可拖动/关闭）。
  dungeon: { url: 'buddy://app/dungeon/dungeon.html', title: '地牢探险 · 星核之渊', width: 1440, height: 900, min: [1200, 760] },
  // v3.0.0：磁盘清理助手（只读扫描 + 受控回收站）。
  'disk-cleaner': { url: 'buddy://app/disk-cleaner/disk-cleaner.html', title: '磁盘清理助手', width: 1080, height: 760, min: [900, 640] },
  // v3.1.0：星漫剧场（本地分镜漫剧 + 本地视频，独立播放器窗口）。
  drama: { url: 'buddy://app/drama/drama.html', title: '星漫剧场', width: 1180, height: 760, min: [960, 640] },
  // v3.3.0：专业棋类独立窗口。
  xiangqi: { url: 'buddy://app/xiangqi/xiangqi.html', title: '中国象棋 · 楚河汉界', width: 1120, height: 820, min: [960, 700] },
  gomoku: { url: 'buddy://app/gomoku/gomoku.html', title: '五子棋 · 连珠对局', width: 1120, height: 820, min: [960, 700] },
  // v3.5.0：DLL 医生，只读体检 + Windows 官方修复通道。
  'dll-doctor': { url: 'buddy://app/dll-doctor/dll-doctor.html', title: 'Buddy DLL 医生 · 系统运行库诊断', width: 1180, height: 800, min: [960, 680] },
  // v3.5.0：贪吃蛇大作战，大地图 + 指针锁定 + 可全屏的对局窗口。
  'snake-battle': { url: 'buddy://app/snake-battle/snake-battle.html', title: '贪吃蛇大作战', width: 1280, height: 820, min: [1000, 680] },
  // v3.5.0：硬件概览，本机只读检测 + 离线跑分工作台。
  'pc-benchmark': { url: 'buddy://app/pc-benchmark/pc-benchmark.html', title: 'Buddy 硬件概览 · 配置与跑分', width: 1180, height: 820, min: [960, 680] },
  // v3.8.6：两款经典休闲游戏，独立窗口运行。
  'jump-jump': { url: 'buddy://app/jump-jump/jump-jump.html', title: '跳一跳 · 方块跳跃', width: 560, height: 880, min: [480, 720] },
  'dash-runner': { url: 'buddy://app/dash-runner/dash-runner.html', title: '天天酷跑 · 横版无尽跑酷', width: 1120, height: 700, min: [960, 620] },
  // v4.0.0：网络检测工作台，真实测量（公网 IP / 测速 / WiFi / DNS / 路由 / 端口）。
  'network-tool': { url: 'buddy://app/network-tool/network-tool.html', title: 'Buddy 网络检测 · 全维度实时诊断', width: 1180, height: 840, min: [960, 680] },
  // v4.3.0：接口调试工作台（集合树 / 变量 / 历史 / Cookie / 脚本 / 代码生成 / 导入导出 / 运行器 / WebSocket）。
  'api-studio': { url: 'buddy://app/api-studio/api-studio.html', title: 'Buddy API Studio · 接口调试工作台', width: 1280, height: 860, min: [1024, 700] },
  // 本地单机传奇类 RPG：三职业 / 挂机刷怪 / 装备强化 / 转生 / 王城攻城。
  legend: { url: 'buddy://app/legend/legend.html', title: '烬火纪元 · 本地单机传奇', width: 1360, height: 880, min: [1100, 720] }
});

/** 工具白名单 id。 */
const TOOL_IDS = Object.freeze(Object.keys(TOOLS));

/**
 * 陪伴窗（手机 / 物品栏 / 赠送）独立于 TOOLS：
 *  - 它带 ?tab= 初始页参数，且窗口已存在时需要切页而不是重建；
 *  - 不进 TOOL_IDS，避免 tool:open 误开、也不影响既有工具白名单契约。
 */
const COMPANION_WINDOW = Object.freeze({
  url: 'buddy://app/companion/companion.html',
  title: 'Buddy 手机',
  width: 420,
  height: 780,
  min: [380, 640]
});
/** 陪伴窗页面白名单（与主进程 constants.COMPANION_TABS 镜像，纯字面量便于沙箱外复用）。 */
const COMPANION_TABS = Object.freeze(['phone', 'bag', 'gift', 'achievement']);

/**
 * 仅保存（无独立窗口）的工具类型：抠图工作台的产物保存。
 * cutout 编辑器是独立窗口（由 roleEditorService 管理），但它导出的 PNG 复用本服务的
 * saveFile 系统对话框能力；把它放进 SAVE_ONLY_TOOLS 而不是 TOOLS，避免被 openTool 打开。
 */
const SAVE_ONLY_TOOLS = Object.freeze(['cutout']);
/** 所有允许 saveFile 的工具 id。 */
const SAVE_TOOL_IDS = Object.freeze(TOOL_IDS.concat(SAVE_ONLY_TOOLS));

/** data URL 白名单：PNG 画作与 WebM 剪辑产物。 */
const DATA_URL_RE = /^data:(image\/png|video\/webm);base64,[A-Za-z0-9+/=]+$/;
/** 导出文件大小上限（64MB，base64 解码前约 48MB 原始数据）。 */
const MAX_EXPORT_BYTES = 64 * 1024 * 1024;

/**
 * 创建工具服务。
 * @param {{BrowserWindow?: object, dialog?: object, app?: object, getSettings?: function}} [deps] 注入项（缺省惰性取 electron）
 * @returns {object} 工具服务
 */
function createToolService(deps = {}) {
  /** @type {Map<string, object>} */
  const windows = new Map();

  /**
   * 陪伴窗置顶偏好（v3.7.5）。只读设置，不在工具服务内写盘；
   * 注入 getSettings 的场合取用户值，单测/无设置场合一律默认 false。
   * @returns {boolean} 新建陪伴窗是否置顶
   */
  function companionPinned() {
    try {
      const settings = typeof deps.getSettings === 'function' ? deps.getSettings() : null;
      return Boolean(settings && settings.general && settings.general.companionAlwaysOnTop);
    } catch {
      return false;
    }
  }

  function electron() {
    if (deps.BrowserWindow && deps.dialog) {
      return { BrowserWindow: deps.BrowserWindow, dialog: deps.dialog, app: deps.app || null };
    }
    const electron = require('electron');
    return { BrowserWindow: electron.BrowserWindow, dialog: electron.dialog, app: electron.app };
  }

  /**
   * 打开内置工具窗口（同类型单例）。
   *
   * v3.6.0（K-16）：第二参 query（不含 ?）用于深链，例如 `mode=pvp`。
   * @param {string} tool 工具 id（paint / video / game / dungeon / …）
   * @returns {{opened: boolean, tool?: string, navigated?: boolean, message?: string}} 结果
   */
  function openTool(tool) {
    // v3.6.0（K-16）：第二参 query 经 arguments 读取，函数签名保持逐字不变以兼容既有静态契约。
    const rawQuery = arguments.length > 1 && arguments[1] ? String(arguments[1]) : '';
    const query = rawQuery.replace(/^[?&]+/, '');
    const def = TOOLS[tool];
    if (!def) return { opened: false, message: '未知工具类型' };
    const url = query ? `${def.url}?${query}` : def.url;
    const existing = windows.get(tool);
    if (existing && !existing.isDestroyed()) {
      existing.focus();
      // 已开窗口时带 query 重新导航，否则"游戏窗已开 → 点联机对战"不会切到联机。
      if (query) existing.loadURL(url);
      return { opened: true, tool, navigated: Boolean(query) };
    }
    const { BrowserWindow } = electron();
    if (!BrowserWindow) return { opened: false, message: '当前环境不支持打开窗口' };
    const win = new BrowserWindow({
      width: def.width,
      height: def.height,
      minWidth: def.min[0],
      minHeight: def.min[1],
      title: def.title,
      backgroundColor: '#141824',
      // v2.8.0：五个工具窗统一无框 + 自绘科技风标题栏（原生 File/Edit 菜单随之消失）。
      frame: false,
      resizable: true,
      show: false,
      webPreferences: {
        preload: PRELOAD_PATH,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        devTools: false
      }
    });
    win.loadURL(url);
    win.once('ready-to-show', () => {
      // 只用 maximize()（不是 fullscreen）：保留系统标题栏，用户仍能拖动 / 最小化 / 关闭。
      if (tool === 'dungeon' && typeof win.maximize === 'function') win.maximize();
      win.show();
    });
    // 关闭时解除引用，允许再次打开时重建。
    win.on('closed', () => {
      if (windows.get(tool) === win) windows.delete(tool);
    });
    windows.set(tool, win);
    return { opened: true, tool, navigated: Boolean(query) };
  }

  /**
   * v2.8.0：只读获取工具窗口句柄（供无框标题栏的窗口控制复用）。
   * @param {string} tool 工具 id（白名单校验）
   * @returns {object|null} 存活的窗口实例或 null
   */
  function getToolWindow(tool) {
    if (!TOOL_IDS.includes(tool)) return null;
    const win = windows.get(tool);
    return win && !win.isDestroyed() ? win : null;
  }

  /**
   * 把工具导出的 data URL 保存为本地文件（系统对话框选择位置）。
   * @param {{tool?: string, dataUrl?: string, suggestedName?: string}} payload 保存请求
   * @returns {Promise<{path: string, name: string}|{canceled: true}>} 保存结果
   */
  async function saveFile(payload = {}) {
    const tool = payload.tool;
    if (!SAVE_TOOL_IDS.includes(tool)) throw new Error('未知工具类型');
    const dataUrl = payload.dataUrl;
    if (typeof dataUrl !== 'string' || !DATA_URL_RE.test(dataUrl)) {
      throw new Error('导出数据不合法（仅支持 PNG / WebM）');
    }
    // base64 长度上限：防止超大导出把主进程内存打爆。
    if (dataUrl.length > MAX_EXPORT_BYTES) {
      throw new Error('导出内容过大，请缩短片段或降低分辨率');
    }
    const { dialog, app } = electron();
    if (!dialog) throw new Error('当前环境不支持保存对话框');

    const isImage = tool === 'paint' || tool === 'cutout';
    // 抠图产物必须是 PNG（透明通道的唯一载体），画板也只收 PNG，剪辑只收 WebM。
    if (isImage && !dataUrl.startsWith('data:image/png;base64,')) {
      throw new Error('导出数据不合法（仅支持 PNG）');
    }
    // 默认落到「图片 / 视频」目录，重名自动加序号。
    const baseDir = app && typeof app.getPath === 'function'
      ? (isImage ? app.getPath('pictures') : app.getPath('videos'))
      : '';
    const suggestedName = typeof payload.suggestedName === 'string' && payload.suggestedName.trim()
      ? payload.suggestedName.trim().replace(/[\\/:*?"<>|\r\n]/g, '_').slice(0, 80)
      : (tool === 'cutout' ? 'Buddy-抠图.png' : (tool === 'paint' ? 'buddy-画作.png' : 'buddy-剪辑.webm'));

    let target = baseDir ? path.join(baseDir, suggestedName) : suggestedName;
    let index = 2;
    const ext = path.extname(suggestedName) || (isImage ? '.png' : '.webm');
    const stem = suggestedName.slice(0, suggestedName.length - path.extname(suggestedName).length) || suggestedName;
    while (baseDir && require('node:fs').existsSync(target)) {
      target = path.join(baseDir, `${stem}-${index}${ext}`);
      index += 1;
    }

    const result = await dialog.showSaveDialog({
      title: tool === 'cutout' ? '保存抠图结果' : (tool === 'paint' ? '保存画作' : '保存剪辑视频'),
      defaultPath: target,
      filters: isImage
        ? [{ name: 'PNG 图片', extensions: ['png'] }]
        : [{ name: 'WebM 视频', extensions: ['webm'] }]
    });
    if (!result || result.canceled || !result.filePath) return { canceled: true };

    const fs = require('node:fs');
    const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
    fs.writeFileSync(result.filePath, Buffer.from(base64, 'base64'));
    return { path: result.filePath, name: path.basename(result.filePath) };
  }

  /**
   * 打开或复用陪伴窗：首次创建带 ?tab= 初始页；已存在则聚焦并标记 existing，
   * 由调用方（ipc 层）推送 companion:navigate 切页，避免重载丢状态。
   * @param {string} tab phone / bag / gift
   * @returns {{opened: boolean, tab: string, existing: boolean, message?: string}}
   */
  function openCompanion(tab) {
    const targetTab = COMPANION_TABS.includes(tab) ? tab : 'phone';
    const existingWin = windows.get('companion');
    if (existingWin && !existingWin.isDestroyed()) {
      existingWin.focus();
      return { opened: true, tab: targetTab, existing: true };
    }
    const { BrowserWindow } = electron();
    if (!BrowserWindow) return { opened: false, tab: targetTab, existing: false, message: '当前环境不支持打开窗口' };
    const win = new BrowserWindow({
      width: COMPANION_WINDOW.width,
      height: COMPANION_WINDOW.height,
      minWidth: COMPANION_WINDOW.min[0],
      minHeight: COMPANION_WINDOW.min[1],
      title: COMPANION_WINDOW.title,
      backgroundColor: '#120d14',
      // v2.6.0：无框窗 + 自绘 win-bar；最小化 / 最大化 / 关闭走 companion:action 白名单，
      // 安全基线（preload / contextIsolation / sandbox）与 ready-to-show 流程均不变。
      frame: false,
      // v2.8.0：手机是固定尺寸窗口，禁止拉伸；最大化 / 还原按钮也已从 UI 移除。
      resizable: false,
      // v3.7.5：置顶偏好只作用于窗口层级，窗口内页面 / 页签不受影响。
      alwaysOnTop: companionPinned(),
      show: false,
      webPreferences: {
        preload: PRELOAD_PATH,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        devTools: false
      }
    });
    win.loadURL(`${COMPANION_WINDOW.url}?tab=${encodeURIComponent(targetTab)}`);
    win.once('ready-to-show', () => win.show());
    win.on('closed', () => {
      if (windows.get('companion') === win) windows.delete('companion');
    });
    windows.set('companion', win);
    return { opened: true, tab: targetTab, existing: false };
  }

  /** @returns {object|null} 陪伴窗实例（供主进程推送切页事件） */
  function getCompanionWindow() {
    const win = windows.get('companion');
    return win && !win.isDestroyed() ? win : null;
  }

  /** 关闭全部工具窗口（应用退出前调用，可选）。 */
  function dispose() {
    for (const win of windows.values()) {
      if (win && !win.isDestroyed()) win.close();
    }
    windows.clear();
  }

  return {
    openTool, saveFile, dispose, openCompanion, getCompanionWindow, getToolWindow,
    TOOL_IDS, TOOLS, SAVE_TOOL_IDS, DATA_URL_RE, COMPANION_WINDOW, COMPANION_TABS
  };
}

module.exports = {
  createToolService, TOOL_IDS, TOOLS, SAVE_TOOL_IDS, DATA_URL_RE, COMPANION_WINDOW, COMPANION_TABS
};
