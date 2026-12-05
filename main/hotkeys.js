'use strict';

/**
 * 全局显隐快捷键的校验与归一化。
 *
 * 纯数据模块，不依赖 Electron，单元测试可直接 require。
 * 只接受 Electron accelerator 的一个安全子集：**至少一个修饰键 + 一个主键**。
 * 禁止纯字母 / 纯功能键，避免全局快捷键在用户打字时拦截正常输入。
 */

/** 出厂默认快捷键（用户举例的 Alt+B）。 */
const DEFAULT_TOGGLE_HOTKEY = 'Alt+B';
/** 固定保留给「打开手机」，自定义显隐快捷键不能占用。 */
const RESERVED_PHONE_HOTKEY = 'Alt+C';

/** 允许的修饰键，CommandOrControl 排在 Command 之前避免前缀误匹配。 */
const MODIFIERS = Object.freeze([
  'Alt', 'Ctrl', 'Control', 'Shift', 'Super', 'Cmd', 'CommandOrControl', 'Command'
]);

/** 允许的主键：单字母 / 数字 / F1-F12 / 少量具名键。 */
const KEY_PATTERN = '[A-Za-z0-9]|F(?:1[0-2]|[1-9])|Space|Tab|Enter|Esc|Up|Down|Left|Right';

/** 完整 accelerator 正则（大小写不敏感）。 */
const HOTKEY_RE = new RegExp(
  `^(?:(?:${MODIFIERS.join('|')})\\+)+(?:${KEY_PATTERN})$`,
  'i'
);

/**
 * 严格校验快捷键字符串是否合法。
 * @param {unknown} value 待校验值
 * @returns {boolean} 合法返回 true
 */
function isValidHotkey(value) {
  return typeof value === 'string' && HOTKEY_RE.test(value.trim());
}

/**
 * 归一化快捷键：去空白、校验合法性，非法值回落出厂默认。
 * @param {unknown} value 待归一化值
 * @returns {string} 合法的 accelerator
 */
function normalizeHotkey(value) {
  if (!isValidHotkey(value)) return DEFAULT_TOGGLE_HOTKEY;
  const normalized = value.trim();
  if (normalized.toLowerCase() === RESERVED_PHONE_HOTKEY.toLowerCase()) return DEFAULT_TOGGLE_HOTKEY;
  return normalized;
}

module.exports = Object.freeze({
  DEFAULT_TOGGLE_HOTKEY,
  RESERVED_PHONE_HOTKEY,
  MODIFIERS,
  HOTKEY_RE,
  isValidHotkey,
  normalizeHotkey
});
