'use strict';

/** 打开手机的固定全局快捷键；显隐快捷键不可占用它。 */
const PHONE_HOTKEY = 'Alt+C';

/**
 * 生成当前生效的全局快捷键计划。显隐快捷键优先，避免与固定手机快捷键重复。
 * @param {string} toggleHotkey 已归一化的显隐快捷键
 * @returns {Array<{id: 'toggle'|'phone', accelerator: string}>}
 */
function shortcutPlan(toggleHotkey) {
  const plan = [{ id: 'toggle', accelerator: toggleHotkey }];
  if (String(toggleHotkey).toLowerCase() !== PHONE_HOTKEY.toLowerCase()) {
    plan.push({ id: 'phone', accelerator: PHONE_HOTKEY });
  }
  return plan;
}

/**
 * 注册全局快捷键。任何一项失败都不影响其它项，返回逐项状态。
 * @param {object} globalShortcut Electron globalShortcut
 * @param {{toggleHotkey: string, onToggle: function, onOpenPhone: function}} options
 * @returns {{toggle: boolean, phone: boolean, plan: Array<{id: string, accelerator: string, registered: boolean}>}}
 */
function registerShortcuts(globalShortcut, options) {
  const plan = shortcutPlan(options.toggleHotkey);
  const result = { toggle: false, phone: false, plan: [] };
  try { globalShortcut.unregisterAll(); } catch { /* 桩环境 */ }
  for (const entry of plan) {
    let registered = false;
    try {
      const callback = entry.id === 'toggle' ? options.onToggle : options.onOpenPhone;
      registered = Boolean(globalShortcut.register(entry.accelerator, callback));
    } catch { /* 平台不支持或快捷键被占用 */ }
    result[entry.id] = registered;
    result.plan.push({ ...entry, registered });
  }
  return result;
}

module.exports = Object.freeze({ PHONE_HOTKEY, shortcutPlan, registerShortcuts });
