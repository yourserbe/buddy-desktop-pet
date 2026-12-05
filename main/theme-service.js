'use strict';

/**
 * 主题服务：界面容器配色的白名单合并 + 背景图本地落盘。
 *
 * 设计约束（决策：主题只改界面容器）：
 *  - 只接受 THEME_COLOR_KEYS 中已知键，值必须 #RGB / #RRGGBB / #RRGGBBAA；
 *    非法值回落默认色，绝不把任意字符串写进 CSS。
 *  - 背景图写 userData/theme/background.png，经只读协议 buddy://userdata/ 引用；
 *    清除即删文件并递增 revision（供渲染侧 cache-bust）。
 *  - 全程本地：base64 解码 + fs 写盘，零网络请求（不发任何请求、不装任何联网代码）。
 *  - 可注入 store / dir 做单测；不 require electron。
 */

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {
  ERROR_CODES,
  THEME_COLOR_KEYS,
  THEME_DEFAULT_COLORS,
  THEME_COLOR_RE,
  UI_STYLES,
  DEFAULT_UI_STYLE
} = require('./constants');

/** 背景图最大字节数（5MB，架构假设 12）。 */
const MAX_BACKGROUND_BYTES = 5 * 1024 * 1024;
/** 允许的预设名；'custom' 表示取色器自定义。 */
const PRESETS = Object.freeze(['deep-space', 'warm-sun', 'forest', 'sakura', 'custom']);

/**
 * 构造带业务错误码的异常。
 * @param {string} code 错误码
 * @param {string} message 中文提示
 * @returns {Error} 异常
 */
function themeError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

/**
 * 创建主题服务实例。
 * @param {{store?: object, dir?: string}} [options] 依赖
 * @returns {object} ThemeService
 */
function createThemeService(options = {}) {
  const store = options.store || null;
  const userDataRoot = store && typeof store.getUserDataDir === 'function'
    ? store.getUserDataDir()
    : path.join(os.tmpdir(), 'buddy-desktop-pet');
  const dir = typeof options.dir === 'string' && options.dir.trim()
    ? path.resolve(options.dir)
    : path.join(userDataRoot, 'theme');
  const backgroundPath = path.join(dir, 'background.png');

  /** @returns {void} 确保目录存在 */
  function ensureDir() {
    fs.mkdirSync(dir, { recursive: true });
  }

  /**
   * 读取已持久化的主题配置（缺省补齐）。
   * @returns {{preset: string, colors: object, background: object}} 主题配置
   */
  function readConfig() {
    let theme = {};
    if (store && typeof store.getSettings === 'function') {
      const settings = store.getSettings() || {};
      theme = settings.theme && typeof settings.theme === 'object' ? settings.theme : {};
    }
    const rawColors = theme.colors && typeof theme.colors === 'object' ? theme.colors : {};
    const colors = {};
    for (const key of THEME_COLOR_KEYS) {
      const value = rawColors[key];
      colors[key] = typeof value === 'string' && THEME_COLOR_RE.test(value)
        ? value
        : THEME_DEFAULT_COLORS[key];
    }
    const rawBackground = theme.background && typeof theme.background === 'object' ? theme.background : {};
    const revision = Number.isFinite(Number(rawBackground.revision)) ? Number(rawBackground.revision) : 0;
    return {
      preset: PRESETS.includes(theme.preset) ? theme.preset : 'deep-space',
      colors,
      background: { enabled: rawBackground.enabled !== false, revision },
      // v3.6.9：界面画风（白名单外一律回落默认，绝不把任意字符串写进 data-style）。
      style: UI_STYLES.includes(theme.style) ? theme.style : DEFAULT_UI_STYLE
    };
  }

  /**
   * 合并颜色补丁：只接受已知键；非法值回落到该键默认值。
   * @param {object} [patch] 颜色补丁
   * @returns {object} 完整 ThemeColors
   */
  function mergeColors(patch) {
    const base = readConfig().colors;
    const merged = { ...base };
    const source = patch && typeof patch === 'object' && !Array.isArray(patch) ? patch : {};
    for (const key of THEME_COLOR_KEYS) {
      if (!Object.prototype.hasOwnProperty.call(source, key)) continue;
      const value = source[key];
      merged[key] = typeof value === 'string' && THEME_COLOR_RE.test(value)
        ? value
        : THEME_DEFAULT_COLORS[key];
    }
    return merged;
  }

  /** @returns {number} 当前背景图修订号 */
  function currentRevision() {
    return readConfig().background.revision || 0;
  }

  /**
   * 校验并写入背景图（仅 PNG；渲染侧负责把上传图片统一转成透明无关的 PNG dataURL）。
   * @param {string} dataUrl data:image/png;base64,...
   * @returns {number} 递增后的 revision
   */
  function writeBackground(dataUrl) {
    if (typeof dataUrl !== 'string' || !/^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/i.test(dataUrl)) {
      throw themeError(ERROR_CODES.E_ROLE_INVALID, '背景图仅支持 PNG，已为你自动转换');
    }
    const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
    const buffer = Buffer.from(base64, 'base64');
    if (buffer.length === 0) {
      throw themeError(ERROR_CODES.E_IMAGE_DECODE, '背景图解码失败，请换一张图片重试');
    }
    if (buffer.length > MAX_BACKGROUND_BYTES) {
      throw themeError(ERROR_CODES.E_FILE_TOO_LARGE, '背景图过大，请选择 5MB 以内的图片');
    }
    ensureDir();
    const temp = `${backgroundPath}.tmp`;
    fs.writeFileSync(temp, buffer, { flag: 'w' });
    try {
      fs.renameSync(temp, backgroundPath);
    } catch (error) {
      if (error && (error.code === 'EPERM' || error.code === 'EEXIST')) {
        fs.rmSync(backgroundPath, { force: true });
        fs.renameSync(temp, backgroundPath);
      } else {
        throw error;
      }
    }
    return currentRevision() + 1;
  }

  /** @returns {number} 递增后的 revision */
  function clearBackground() {
    fs.rmSync(backgroundPath, { force: true });
    return currentRevision() + 1;
  }

  /**
   * 应用主题补丁并持久化，返回推送负载。
   * @param {{colors?: object, background?: {dataUrl: string}|null, preset?: string, style?: string}} [patch] 补丁
   * @returns {{colors: object, preset: string, style: string, hasBackground: boolean, revision: number}} 推送负载
   */
  function apply(patch = {}) {
    const input = patch && typeof patch === 'object' && !Array.isArray(patch) ? patch : {};
    const current = readConfig();
    const colors = Object.prototype.hasOwnProperty.call(input, 'colors')
      ? mergeColors(input.colors)
      : current.colors;
    const preset = typeof input.preset === 'string' && PRESETS.includes(input.preset)
      ? input.preset
      : (Object.prototype.hasOwnProperty.call(input, 'colors') ? 'custom' : current.preset);
    // 画风与配色正交：只传 style 时不得把 preset 打成 custom。
    const style = typeof input.style === 'string' && UI_STYLES.includes(input.style)
      ? input.style
      : current.style;

    let revision = current.background.revision;
    let enabled = fs.existsSync(backgroundPath);
    if (Object.prototype.hasOwnProperty.call(input, 'background')) {
      const background = input.background;
      if (background === null || background === false) {
        revision = clearBackground();
        enabled = false;
      } else if (background && typeof background === 'object' && typeof background.dataUrl === 'string') {
        revision = writeBackground(background.dataUrl);
        enabled = true;
      } else {
        throw themeError(ERROR_CODES.E_ROLE_INVALID, '背景图参数不合法');
      }
    }

    if (store && typeof store.setSettings === 'function') {
      store.setSettings({
        theme: {
          preset,
          colors,
          background: { enabled, revision },
          style
        }
      });
    }

    return { colors, preset, style, hasBackground: enabled, revision };
  }

  /**
   * 读取当前推送负载。
   * @returns {{colors: object, preset: string, style: string, hasBackground: boolean, revision: number}} 负载
   */
  function readTheme() {
    const config = readConfig();
    return {
      colors: config.colors,
      preset: config.preset,
      style: config.style,
      hasBackground: fs.existsSync(backgroundPath),
      revision: config.background.revision || 0
    };
  }

  return {
    resolveDir: () => dir,
    resolveBackgroundPath: () => backgroundPath,
    readConfig,
    mergeColors,
    writeBackground,
    clearBackground,
    apply,
    readTheme
  };
}

module.exports = {
  PRESETS,
  MAX_BACKGROUND_BYTES,
  createThemeService,
  themeError
};