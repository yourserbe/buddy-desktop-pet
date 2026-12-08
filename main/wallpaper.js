'use strict';

/**
 * 桌面壁纸服务（Wallpaper Engine 风格）：
 * - off：无壁纸；html：加载用户选择的本地 HTML（完全交互，如天气壁纸）；
 *   video：加载内置播放器页循环播放本地视频（默认静音，可开关声音/调音量，object-fit: cover）。
 * - 壁纸窗：无边框、跳过任务栏、不抢焦点（showInactive + blur）、铺满主屏；
 *   就绪后通过 desktop-embed 嵌入桌面层（WorkerW，Wallpaper Engine 同款方案），
 *   位于背景之上、图标之下——图标照常显示与点击，空白区域交给壁纸交互；
 *   嵌入失败（非 Windows / PowerShell 缺失 / Win10 桌面结构异常）时自动给壁纸窗
 *   开启鼠标穿透，避免普通全屏窗口盖住图标、吞掉桌面右键。
 * - 安全：阻止窗口内导航与新开窗口；文件仅来自用户显式选择的路径。
 * - 配置持久化到 settings.wallpaper，应用启动时自动恢复。
 */

const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { IPC, WALLPAPER_MODES } = require('./constants');

const WALLPAPER_PAGE = path.join(__dirname, '..', 'renderer', 'wallpaper', 'wallpaper.html');
/** 内置默认网页壁纸（天气壁纸，随应用分发；存在性由使用方校验）。 */
const BUNDLED_WALLPAPER = path.join(__dirname, '..', 'renderer', 'wallpaper', 'bundled', 'weather-wallpaper.html');
/** HTML 壁纸扩展名白名单。 */
const HTML_EXTS = Object.freeze(['.html', '.htm']);
/** 视频壁纸扩展名白名单（Chromium 98 支持的容器）。 */
const VIDEO_EXTS = Object.freeze(['.mp4', '.webm', '.m4v', '.mov']);

/**
 * 检查文件是否可访问（EACCES 等异常一律视为不可用）。
 * @param {function} existsSync 注入的存在性检查
 * @param {string} filePath 绝对路径
 * @returns {boolean} 是否存在
 */
function fileExists(existsSync, filePath) {
  try {
    return Boolean(filePath) && existsSync(filePath);
  } catch {
    return false;
  }
}

/**
 * v4.0.0：归一化 WE 壁纸自定义属性的当前值。
 * 只接受简单值、限制键名与数量，避免把任意对象写进设置或拼进 URL / JS。
 * @param {unknown} raw 属性键值对象
 * @returns {object} 安全的纯值对象
 */
function normalizeProperties(raw) {
  const output = {};
  const source = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
  for (const key of Object.keys(source).slice(0, 40)) {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(key)) continue;
    const value = source[key];
    if (typeof value === 'string') output[key] = value.slice(0, 200);
    else if (typeof value === 'number' && Number.isFinite(value)) output[key] = value;
    else if (typeof value === 'boolean') output[key] = value;
    else if (value === null) output[key] = '';
  }
  return output;
}

/**
 * v4.1.0：归一化壁纸声音。muted 只接受布尔，volume 截断为 0-100 整数。
 * @param {unknown} mutedRaw 静音标志
 * @param {unknown} volumeRaw 音量
 * @param {object} fallback 默认值
 * @returns {{muted: boolean, volume: number}}
 */
function normalizeAudio(mutedRaw, volumeRaw, fallback) {
  const base = fallback && typeof fallback === 'object' ? fallback : { muted: true, volume: 60 };
  const muted = typeof mutedRaw === 'boolean' ? mutedRaw : Boolean(base.muted);
  const num = Number(volumeRaw);
  const volume = Number.isFinite(num) ? Math.round(Math.min(100, Math.max(0, num)))
    : (Number.isFinite(Number(base.volume)) ? Number(base.volume) : 60);
  return { muted, volume };
}

/** HTML 壁纸的声音适配脚本：统一接管页面内现有/后续创建的 video/audio 元素。 */
function htmlAudioScript(muted, volume) {
  const level = clampAudioVolume(volume) / 100;
  return `(function(){try{
var muted=${muted ? 'true' : 'false'}, volume=${level};
function apply(el){try{el.muted=muted;el.volume=volume;}catch(e){}}
function all(){var list=document.querySelectorAll('video,audio');for(var i=0;i<list.length;i++)apply(list[i]);}
all();
if(!window.__buddyWallpaperAudioObserver){
window.__buddyWallpaperAudioObserver=new MutationObserver(function(){all();});
try{window.__buddyWallpaperAudioObserver.observe(document.documentElement||document,{childList:true,subtree:true});}catch(e){}
}
window.__buddyWallpaperAudio=function(nextMuted,nextVolume){
if(typeof nextMuted==='boolean')muted=nextMuted;
if(Number.isFinite(Number(nextVolume)))volume=Math.min(1,Math.max(0,Number(nextVolume)/100));
all();
};
}catch(e){}})();`;
}

function clampAudioVolume(value) {
  const num = Number(value);
  return Number.isFinite(num) ? Math.round(Math.min(100, Math.max(0, num))) : 60;
}

/** 把属性编码成 URL 安全的 base64（供视频播放器 query 传递）。 */
function encodeProperties(properties) {
  if (!Object.keys(properties).length) return '';
  try {
    return Buffer.from(JSON.stringify(properties), 'utf8').toString('base64')
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
  } catch {
    return '';
  }
}

/**
 * 创建壁纸服务。
 * @param {{store: object, emit?: function, BrowserWindow?: object, screen?: object, existsSync?: function}} deps 依赖
 */
function createWallpaperService(deps = {}) {
  const store = deps.store;
  if (!store) throw new Error('WallpaperService 需要 store 依赖');
  const emit = typeof deps.emit === 'function' ? deps.emit : () => {};
  const existsSync = deps.existsSync || ((p) => { try { return fs.existsSync(p); } catch { return false; } });

  /** @type {object|null} */
  let win = null;
  /** @type {number} 当前壁纸窗的 Win32 句柄（attach 成功后记录）。 */
  let activeHwnd = 0;
  /** @type {{stop: function}|null} Win32 存活监控控制器。 */
  let monitor = null;
  /** 自动重建次数（防闪烁保险丝：连续 3 次后放弃，只记日志）。 */
  let rebuildCount = 0;
  /** @type {NodeJS.Timeout|null} 桌面重建看门狗定时器。 */
  let watchdogTimer = null;
  /** 看门狗轮询间隔（可注入便于测试；默认 5 秒内完成自动重挂）。 */
  const watchdogIntervalMs = Number(deps.watchdogIntervalMs) > 0
    ? Number(deps.watchdogIntervalMs)
    : 5000;

  function electron() {
    if (deps.BrowserWindow && deps.screen) {
      return { BrowserWindow: deps.BrowserWindow, screen: deps.screen };
    }
    const electron = require('electron');
    return { BrowserWindow: electron.BrowserWindow, screen: electron.screen };
  }

  /** 惰性获取桌面嵌入桥（仅在真实 Windows 环境首次使用时加载）。 */
  function embed() {
    if (deps.embed) return deps.embed;
    if (!deps._embed) {
      deps._embed = require('./desktop-embed').createDesktopEmbed({ logFile: deps.logFile || '' });
    }
    return deps._embed;
  }

  /** @returns {object} 主屏全屏 bounds（壁纸要盖住任务栏后面的区域） */
  function primaryBounds() {
    try {
      const { screen } = electron();
      return screen.getPrimaryDisplay().bounds;
    } catch {
      return { x: 0, y: 0, width: 1280, height: 720 };
    }
  }

  /** 关闭当前壁纸窗（幂等；同时停掉旧窗口的存活监控）。 */
  function closeWindow() {
    if (monitor) {
      monitor.stop();
      monitor = null;
    }
    activeHwnd = 0;
    if (win && !win.isDestroyed()) win.close();
    win = null;
  }

  /**
   * 壁纸窗鼠标穿透兜底。
   *
   * 嵌入桌面失败时壁纸只是普通全屏窗口：会盖住桌面图标并吞掉右键菜单。
   * 此时强制穿透，让所有鼠标事件落到桌面（牺牲壁纸交互，保住桌面可用性）。
   * 注入测试桩可能没有该方法，缺失时静默跳过。
   * @param {object} target 壁纸 BrowserWindow
   * @param {boolean} ignore 是否穿透
   */
  function applyMousePassThrough(target, ignore) {
    try {
      if (target && typeof target.setIgnoreMouseEvents === 'function') {
        target.setIgnoreMouseEvents(Boolean(ignore));
      }
    } catch { /* 兜底失败不改变壁纸状态 */ }
  }

  /** 创建壁纸窗（单例）。 */
  function createWindow() {
    closeWindow();
    const { BrowserWindow } = electron();
    if (!BrowserWindow) throw new Error('当前环境不支持创建窗口');
    const bounds = primaryBounds();
    win = new BrowserWindow({
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      frame: false,
      resizable: false,
      movable: false,
      skipTaskbar: true,
      alwaysOnTop: false,
      focusable: false,
      fullscreenable: false,
      hasShadow: false,
      show: false,
      backgroundColor: '#000000',
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        devTools: false,
        // v4.1.0：壁纸窗不接收用户手势（嵌入桌面层），必须允许带声音自动播放。
        autoplayPolicy: 'no-user-gesture-required'
      }
    });
    // 壁纸页不允许导航到别处、不允许弹窗。
    win.webContents.on('will-navigate', (event) => event.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.on('closed', () => { if (win && win.isDestroyed()) win = null; });
    return win;
  }

  /**
   * 应用壁纸。
   * @param {{mode?: string, path?: string}} payload {mode: off/html/video, path: 文件绝对路径}
   * @returns {{mode: string, path: string}} 应用后的壁纸配置
   */
  function setWallpaper(payload = {}) {
    const mode = payload && typeof payload.mode === 'string' ? payload.mode : 'off';
    if (!WALLPAPER_MODES.includes(mode)) {
      const error = new Error('壁纸模式只能是 off / html / video');
      error.code = 'E_INVALID_ARG';
      throw error;
    }
    if (mode === 'off') {
      closeWindow();
      store.setSettings({ wallpaper: { mode: 'off', path: '', properties: {} } });
      emit(IPC.WALLPAPER_CHANGED, { mode: 'off', path: '', active: false });
      return { mode: 'off', path: '' };
    }

    const filePath = typeof payload.path === 'string' ? payload.path.trim() : '';
    const ext = path.extname(filePath).toLowerCase();
    const allowed = mode === 'html' ? HTML_EXTS : VIDEO_EXTS;
    if (!allowed.includes(ext)) {
      const error = new Error(mode === 'html'
        ? '网页壁纸只支持 .html / .htm 文件'
        : '视频壁纸只支持 mp4 / webm / m4v / mov 文件');
      error.code = 'E_INVALID_ARG';
      throw error;
    }
    if (!fileExists(existsSync, filePath)) {
      const error = new Error('文件不存在，可能已被移动或删除');
      error.code = 'E_INVALID_ARG';
      throw error;
    }

    const properties = normalizeProperties(payload.properties);
    // v4.1.0：声音优先取本次调用显式传入，否则沿用已持久化配置；应用壁纸不改变用户音量习惯。
    const persisted = store.getSettings().wallpaper || {};
    const audio = normalizeAudio(
      Object.prototype.hasOwnProperty.call(payload, 'muted') ? payload.muted : persisted.muted,
      Object.prototype.hasOwnProperty.call(payload, 'volume') ? payload.volume : persisted.volume,
      persisted
    );
    const target = createWindow();
    if (mode === 'html') {
      // v4.0.0：WE 网页壁纸通过 window.wallpaperPropertyListener 接收自定义属性。
      // v4.1.0：同时接管页面内 video/audio 元素的声音（含后续动态创建的节点）。
      const keys = Object.keys(properties);
      const parts = [];
      if (keys.length) {
        const weProps = {};
        for (const key of keys) weProps[key] = { value: properties[key] };
        const payloadJs = JSON.stringify(weProps);
        parts.push(`(function(){try{var l=window.wallpaperPropertyListener;if(!l)return;`
          + `if(typeof l.applyUserProperties==='function')l.applyUserProperties(${payloadJs});`
          + `else if(typeof l.applyGeneralProperties==='function')l.applyGeneralProperties(${payloadJs});}catch(e){}})();`);
      }
      parts.push(htmlAudioScript(audio.muted, audio.volume));
      // 注入桩可能没有完整的 webContents 接口；缺失时跳过下发，不影响壁纸本体。
      try {
        if (target.webContents && typeof target.webContents.once === 'function') {
          target.webContents.once('did-finish-load', () => {
            try {
              const pending = target.webContents.executeJavaScript(parts.join('\n'));
              if (pending && typeof pending.catch === 'function') pending.catch(() => {});
            } catch { /* 属性/声音下发失败不影响壁纸本体 */ }
          });
        }
      } catch { /* 事件注册失败不影响壁纸本体 */ }
      // 用户 HTML 直接作为页面加载：完全保留其交互与联网能力（如天气壁纸）。
      target.loadFile(filePath);
    } else {
      // 视频走内置播放器页（同目录 file:// 权限），query 携带地址、声音与 WE 属性。
      const query = {
        src: pathToFileURL(filePath).href,
        muted: audio.muted ? '1' : '0',
        volume: String(audio.volume)
      };
      const encoded = encodeProperties(properties);
      if (encoded) query.props = encoded;
      target.loadFile(WALLPAPER_PAGE, { query });
    }
    // 不抢焦点：就绪后以非激活方式显示（壁纸不该打断用户正在做的事）。
    target.once('ready-to-show', () => {
      if (win && !win.isDestroyed()) win.showInactive();
      /** 诊断日志（注入桩可能没有 log 能力，缺省静默）。 */
      const log = (text) => {
        try { embed().log && embed().log(text); } catch { /* 忽略 */ }
      };
      // Wallpaper Engine 式桌面嵌入：自适应选择可见挂载点，SetParent 后
      // 由桥内重新定位 + 显示。失败（非 Windows / PowerShell 缺失）保持普通窗口。
      try {
        embed().attachWindow(target).then((attached) => {
          if (!win || win.isDestroyed()) return;
          // 未嵌入桌面层的普通窗口必须让出鼠标：否则 Win10 上会挡住图标与右键。
          if (!attached) {
            log('wallpaper attach failed -> mouse pass-through fallback');
            applyMousePassThrough(target, true);
            return;
          }
          applyMousePassThrough(target, false);
          const hwndBuffer = target.getNativeWindowHandle();
          activeHwnd = hwndBuffer.readUInt32LE(0);
          // Win32 存活监控：Explorer 重建桌面会静默销毁壁纸 HWND（Electron 收
          // 不到 closed），监控发现死亡 → 强制销毁 Electron 侧对象 → 看门狗重挂。
          if (monitor) monitor.stop();
          monitor = embed().monitorWindow(activeHwnd, {
            onDead: (deadHwnd) => {
              if (deadHwnd !== activeHwnd) return;
              log(`wallpaper hwnd=${deadHwnd} died → destroy + watchdog rebuild`);
              // 防闪烁保险丝：连续自动重建 3 次后放弃，避免壁纸反复重挂闪桌面。
              if (rebuildCount >= 3) {
                log('wallpaper rebuild cap reached, stop auto rebuild');
                return;
              }
              rebuildCount++;
              try {
                if (win && !win.isDestroyed()) win.destroy();
              } catch { /* 已销毁 */ }
            }
          });
          log(`wallpaper monitor started hwnd=${activeHwnd}`);
        }).catch((error) => {
          log(`wallpaper attach chain error: ${error && error.message}`);
          applyMousePassThrough(target, true);
        });
      } catch {
        // 嵌入桥本身不可用（非 Windows / PowerShell 缺失）同样让出鼠标。
        applyMousePassThrough(target, true);
      }
    });

    store.setSettings({ wallpaper: { mode, path: filePath, properties, muted: audio.muted, volume: audio.volume } });
    emit(IPC.WALLPAPER_CHANGED, { mode, path: filePath, active: true, audio });
    // 用户主动应用壁纸：重置自动重建计数。
    rebuildCount = 0;
    // 桌面重建看门狗：壁纸窗被系统连带销毁时自动重挂。
    startWatchdog();
    return { mode, path: filePath };
  }

  /**
   * 应用启动时恢复壁纸：文件已不存在则自动回落「关闭」。
   * @returns {{restored: boolean, mode: string, path: string}} 恢复结果
   */
  function restore() {
    const current = store.getSettings().wallpaper;
    if (!current || current.mode === 'off' || !current.path) return { restored: false, mode: 'off', path: '' };
    try {
      if (!fileExists(existsSync, current.path)) {
        store.setSettings({ wallpaper: { mode: 'off', path: '' } });
        return { restored: false, mode: 'off', path: '' };
      }
      setWallpaper({
        mode: current.mode, path: current.path, properties: current.properties,
        muted: current.muted, volume: current.volume
      });
      return { restored: true, mode: current.mode, path: current.path };
    } catch {
      return { restored: false, mode: 'off', path: '' };
    }
  }

  /**
   * 桌面重建看门狗：Explorer 重建桌面结构（刷新/换主题/重启）会连带销毁
   * 挂进去的壁纸窗（实测行为）——发现壁纸窗意外不在时，按当前配置自动重挂。
   * Wallpaper Engine 同样以守护重挂应对桌面重建。
   */
  function startWatchdog() {
    if (watchdogTimer) return;
    watchdogTimer = setInterval(() => {
      try {
        const current = store.getSettings().wallpaper;
        if (!current || current.mode === 'off' || !current.path) return;
        if (win && !win.isDestroyed()) return;
        setWallpaper({
        mode: current.mode, path: current.path, properties: current.properties,
        muted: current.muted, volume: current.volume
      });
      } catch {
        /* 本轮失败下一轮重试；日志由 attach 记录。 */
      }
    }, watchdogIntervalMs);
    // 不阻止进程退出。
    if (watchdogTimer.unref) watchdogTimer.unref();
  }

  /**
   * v4.1.0：实时切换壁纸声音（静音 / 音量），不重建壁纸窗、不切壁纸。
   * 视频壁纸走播放器全局函数，HTML 壁纸走注入脚本；两者都带兜底遍历媒体节点。
   * @param {{muted?: boolean, volume?: number}} payload 声音设置（可只传其中一个）
   * @returns {{muted: boolean, volume: number}} 生效后的设置
   */
  function setAudio(payload = {}) {
    const persisted = store.getSettings().wallpaper || {};
    const audio = normalizeAudio(
      Object.prototype.hasOwnProperty.call(payload, 'muted') ? payload.muted : persisted.muted,
      Object.prototype.hasOwnProperty.call(payload, 'volume') ? payload.volume : persisted.volume,
      persisted
    );
    store.setSettings({ wallpaper: { muted: audio.muted, volume: audio.volume } });

    if (win && !win.isDestroyed() && persisted.mode && persisted.mode !== 'off') {
      try {
        const level = audio.volume / 100;
        const flag = audio.muted ? 'true' : 'false';
        const script = `(function(){try{if(typeof window.__buddyWallpaperAudio==='function'){`
          + `window.__buddyWallpaperAudio(${flag},${level});}else{`
          + `var list=document.querySelectorAll('video,audio');for(var i=0;i<list.length;i++){`
          + `try{list[i].muted=${flag};list[i].volume=${level};}catch(e){}}}}catch(e){}})();`;
        const pending = win.webContents.executeJavaScript(script);
        if (pending && typeof pending.catch === 'function') pending.catch(() => {});
      } catch { /* 实时下发失败不影响持久化，下次重建自动生效 */ }
    }

    emit(IPC.WALLPAPER_CHANGED, {
      mode: persisted.mode || 'off',
      path: persisted.path || '',
      active: Boolean(win && !win.isDestroyed()),
      audio
    });
    return audio;
  }

  /** 应用退出前清理。 */
  function dispose() {
    if (watchdogTimer) {
      clearInterval(watchdogTimer);
      watchdogTimer = null;
    }
    closeWindow();
  }

  return {
    setWallpaper,
    setAudio,
    restore,
    dispose,
    /** @returns {boolean} 壁纸窗是否存活 */
    isActive: () => Boolean(win && !win.isDestroyed())
  };
}

module.exports = {
  createWallpaperService,
  WALLPAPER_PAGE,
  BUNDLED_WALLPAPER,
  HTML_EXTS,
  VIDEO_EXTS
};
