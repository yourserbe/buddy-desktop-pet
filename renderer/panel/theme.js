/**
 * 主题调色渲染层：动态 <style id="buddy-theme"> 覆盖 :root 变量 + 面板背景图。
 *
 * 约束（裁决 1）：只改界面容器配色，不碰角色立绘（pet.css / 立绘 / 3D 不受影响）。
 * 隐私：背景图经只读协议 buddy://userdata/theme/background.png 引用，全程本地。
 */

import { rgbOf, unwrap, decodeImageFile } from '../shared/ui.js';

/** 动态样式表 id：同一张面板内只允许一份覆盖表。 */
const STYLE_ID = 'buddy-theme';

/** 颜色键顺序与 main/constants.js 的 THEME_COLOR_KEYS 逐字一致（跨进程镜像）。 */
export const THEME_COLOR_KEYS = Object.freeze([
  'bg', 'bgSoft', 'card', 'line', 'primary', 'primaryDeep', 'accent', 'ink', 'muted', 'danger'
]);

/** 键 → CSS 变量名。 */
export const CSS_VAR_BY_KEY = Object.freeze({
  bg: '--bg',
  bgSoft: '--bg-soft',
  card: '--card',
  line: '--line',
  primary: '--primary',
  primaryDeep: '--primary-deep',
  accent: '--accent',
  ink: '--ink',
  muted: '--muted',
  danger: '--danger'
});

/** 默认主题（深空蓝）：与 main/constants.js 的 THEME_DEFAULT_COLORS、panel.css :root 一致。 */
export const THEME_DEFAULT_COLORS = Object.freeze({
  bg: '#10132b',
  bgSoft: '#191d3c',
  card: '#262b58',
  line: '#969fff',
  primary: '#7c8cff',
  primaryDeep: '#6a5cff',
  accent: '#b18cff',
  ink: '#eef1ff',
  muted: '#a4abd8',
  danger: '#ff8ba7'
});

/** 预设主题：深空蓝（默认）/ 暖阳橙 / 森林绿 / 樱花粉（C08）。 */
export const THEME_PRESETS = Object.freeze({
  'deep-space': Object.freeze({ ...THEME_DEFAULT_COLORS }),
  'warm-sun': Object.freeze({
    bg: '#2b1a12',
    bgSoft: '#3a2418',
    card: '#4a2c1c',
    line: '#ffb27a',
    primary: '#ff9f4d',
    primaryDeep: '#e8842f',
    accent: '#ffd166',
    ink: '#fff3e4',
    muted: '#d8b394',
    danger: '#ff7a66'
  }),
  forest: Object.freeze({
    bg: '#0f2419',
    bgSoft: '#163024',
    card: '#1e3d2c',
    line: '#8fd6a8',
    primary: '#5cbf8a',
    primaryDeep: '#3f9e6d',
    accent: '#a3e635',
    ink: '#eaf7ef',
    muted: '#9dbfa8',
    danger: '#ff8ba7'
  }),
  sakura: Object.freeze({
    bg: '#2a1a26',
    bgSoft: '#38222f',
    card: '#472c3b',
    line: '#f0a8c8',
    primary: '#ff9ec4',
    primaryDeep: '#e87fa8',
    accent: '#c9a6ff',
    ink: '#fff0f6',
    muted: '#d0a8bc',
    danger: '#ff7a8f'
  })
});

/** 背景图遮罩：压暗背景保证文字可读（PRD C09-⑤）。 */
const BG_OVERLAY = 'linear-gradient(rgba(6, 8, 20, 0.45), rgba(6, 8, 20, 0.45))';
/** 背景图引用（revision 供 cache-bust）。 */
const BACKGROUND_URL = (rev) => `url("buddy://userdata/theme/background.png?rev=${Number(rev) || 0}")`;

/** 最近一次应用的负载，供 clearBackground 原地重放。 */
let lastPayload = null;

/**
 * 补齐缺省颜色键：未知键丢弃、缺键补默认（C02-⑤ 向后兼容）。
 * @param {object} [colors] 原始颜色
 * @returns {object} 完整 ThemeColors
 */
function normalizeColors(colors) {
  const source = colors && typeof colors === 'object' ? colors : {};
  const merged = {};
  for (const key of THEME_COLOR_KEYS) {
    const value = source[key];
    merged[key] = typeof value === 'string' && /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(value)
      ? value
      : THEME_DEFAULT_COLORS[key];
  }
  return merged;
}

/**
 * 应用主题：覆盖 :root 十个颜色变量与配套 --*-rgb 分量；有背景图时追加面板规则。
 * @param {{colors?: object, hasBackground?: boolean, revision?: number}} [payload] 主题负载
 * @returns {object} 实际应用后的规范化负载
 */
export function applyTheme(payload = {}) {
  const input = payload && typeof payload === 'object' ? payload : {};
  const colors = normalizeColors(input.colors);

  const lines = [':root {'];
  for (const key of THEME_COLOR_KEYS) {
    const cssVar = CSS_VAR_BY_KEY[key];
    lines.push(`  ${cssVar}: ${colors[key]};`);
    const rgb = rgbOf(colors[key]);
    if (rgb) lines.push(`  ${cssVar}-rgb: ${rgb};`);
  }
  lines.push('}');

  if (input.hasBackground) {
    lines.push('.panel-root {');
    lines.push(`  background-image: ${BG_OVERLAY}, ${BACKGROUND_URL(input.revision)};`);
    lines.push('  background-size: cover;');
    lines.push('  background-position: center;');
    lines.push('}');
  }

  let style = document.getElementById(STYLE_ID);
  if (!style) {
    style = document.createElement('style');
    style.id = STYLE_ID;
    document.head.appendChild(style);
  }
  style.textContent = lines.join('\n');

  lastPayload = {
    colors,
    hasBackground: Boolean(input.hasBackground),
    revision: Number(input.revision) || 0
  };
  return lastPayload;
}

// 面板窗创建后会错过主进程早期广播：模块加载时主动拉一次持久化主题；
// 之后 theme:changed 推送即时更新。主题只作用于界面容器，角色立绘不受影响。
if (typeof window !== 'undefined' && window.buddyAPI
    && typeof window.buddyAPI.themeSet === 'function') {
  window.buddyAPI.onThemeChanged?.((payload) => applyTheme(payload));
  unwrap(window.buddyAPI.themeSet({})).then((result) => {
    if (result.ok && result.data) applyTheme(result.data);
  });
}

/**
 * 清除背景图（本地原地重放，不动颜色变量）。
 * @returns {void}
 */
export function clearBackground() {
  if (!lastPayload) return;
  applyTheme({
    colors: lastPayload.colors,
    hasBackground: false,
    revision: (lastPayload.revision || 0) + 1
  });
}

/**
 * 把上传的任意支持格式图片转成 PNG dataURL（主进程背景图只收 PNG）。
 * 最长边压到 1280，控制 PNG 体积并保证解码 5s 内完成。
 * @param {File} file 用户选择的图片
 * @param {number} [maxEdge] 最长边
 * @returns {Promise<string>} data:image/png;base64,...
 */
export async function fileToPngDataUrl(file, maxEdge = 1280) {
  const source = await decodeImageFile(file);
  const scale = Math.min(1, maxEdge / Math.max(source.width, source.height));
  const width = Math.max(1, Math.round(source.width * scale));
  const height = Math.max(1, Math.round(source.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  context.drawImage(source.image, 0, 0, width, height);
  if (typeof source.close === 'function') source.close();
  return canvas.toDataURL('image/png');
}
