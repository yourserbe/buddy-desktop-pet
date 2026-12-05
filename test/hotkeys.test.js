'use strict';

/**
 * 全局显隐快捷键单测（main/hotkeys.js）。
 * 纯 Node 数据模块，直接 require，不依赖 Electron。
 * 覆盖合法 accelerator 子集、非法回落与注入字符防护。
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  DEFAULT_TOGGLE_HOTKEY,
  MODIFIERS,
  isValidHotkey,
  normalizeHotkey
} = require('../main/hotkeys');

test('出厂默认 Alt+B 合法，修饰键白名单顺序可防前缀误匹配', () => {
  assert.equal(DEFAULT_TOGGLE_HOTKEY, 'Alt+B');
  assert.equal(isValidHotkey(DEFAULT_TOGGLE_HOTKEY), true);
  assert.equal(normalizeHotkey(DEFAULT_TOGGLE_HOTKEY), 'Alt+B');
  for (const key of ['Alt', 'Ctrl', 'Control', 'Shift', 'Super', 'Cmd', 'CommandOrControl', 'Command']) {
    assert.ok(MODIFIERS.includes(key), `修饰键白名单缺少 ${key}`);
  }
  assert.ok(MODIFIERS.indexOf('CommandOrControl') < MODIFIERS.indexOf('Command'),
    'CommandOrControl 必须排在 Command 之前，避免前缀误匹配');
});

test('合法组合：至少一个修饰键 + 一个主键（字母 / 数字 / F1-F12 / 具名键），大小写与首尾空白无关', () => {
  const legal = [
    'Alt+B', 'Ctrl+Shift+B', 'Alt+Space', 'Ctrl+Alt+D',
    'Alt+F5', 'Ctrl+F12', 'Shift+Tab', 'CommandOrControl+B', 'Super+Esc',
    'alt+b', 'CTRL+SHIFT+B', '  Alt+B  ', 'Ctrl+9'
  ];
  for (const hotkey of legal) {
    assert.equal(isValidHotkey(hotkey), true, `${JSON.stringify(hotkey)} 应判为合法`);
  }
  // normalizeHotkey 只做 trim + 校验，不强制改写大小写 / 修饰键拼写。
  assert.equal(normalizeHotkey('  Ctrl+Shift+B  '), 'Ctrl+Shift+B');
  assert.equal(normalizeHotkey('alt+b'), 'alt+b');
  assert.equal(normalizeHotkey('Alt+F5'), 'Alt+F5');
});

test('设计约束：无修饰键的纯字母 / 纯功能键一律非法，回落 Alt+B', () => {
  // main/hotkeys.js 明确要求「至少一个修饰键 + 一个主键」，
  // 禁止纯字母 / 纯功能键，避免全局快捷键在用户打字时拦截正常输入。
  // 因此裸 F5 也非法；F 系列键须带修饰键（如 Alt+F5）才合法。
  for (const bare of ['B', 'b', 'F5', 'F12', 'Space', 'Tab', '5', 'Del']) {
    assert.equal(isValidHotkey(bare), false, `裸键 ${JSON.stringify(bare)} 不得合法`);
    assert.equal(normalizeHotkey(bare), DEFAULT_TOGGLE_HOTKEY);
  }
  assert.equal(isValidHotkey('Alt+F5'), true, 'F 系列键带上修饰键后应合法');
});

test('非法输入：空串 / 非字符串 / 缺主键 / 非法主键 / 注入字符一律回落 Alt+B', () => {
  const illegal = [
    '', '   ', null, undefined, 123, 0, true, {}, [], () => {},
    'Alt+', 'Ctrl+Alt+', '+B', 'B+Alt', 'Alt+Alt', 'Shift+Ctrl',
    'Ctrl+Alt+XYZ', 'Alt+Delete', 'Alt+F13', 'Ctrl+Alt+BB',
    'Alt+B; process.exit(1)', 'Alt+B<script>alert(1)</script>',
    'Alt+B\nmalicious', 'Alt+B`whoami`', 'Alt+B|calc.exe'
  ];
  for (const value of illegal) {
    assert.equal(isValidHotkey(value), false, `${JSON.stringify(value)} 应判为非法`);
    assert.equal(normalizeHotkey(value), DEFAULT_TOGGLE_HOTKEY,
      `${JSON.stringify(value)} 必须回落出厂默认`);
  }
  // 回落值本身必须恒为合法值，避免「非法 → 非法」的死循环。
  assert.equal(isValidHotkey(normalizeHotkey('Alt+B; DROP TABLE')), true);
});

test('每次调用独立、无状态泄漏：合法值不被上一次非法输入污染', () => {
  assert.equal(normalizeHotkey('__proto__'), DEFAULT_TOGGLE_HOTKEY);
  assert.equal(normalizeHotkey('Ctrl+Shift+B'), 'Ctrl+Shift+B');
  assert.equal(normalizeHotkey(42), DEFAULT_TOGGLE_HOTKEY);
  assert.equal(normalizeHotkey('Alt+F5'), 'Alt+F5');
  assert.equal(DEFAULT_TOGGLE_HOTKEY, 'Alt+B', '出厂常量不得被归一化过程改写');
});
