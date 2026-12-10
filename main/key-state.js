'use strict';

/**
 * 全局键盘/鼠标状态轮询（仅 Windows，v5.2.0 引入，v5.3.0 扩展）。
 *
 * 按键 HUD 全程鼠标穿透且不抢焦点，页面自身既收不到游戏键盘事件，也收不到鼠标点击。
 * 这里用单个常驻 PowerShell 进程调用 user32.GetAsyncKeyState 读取物理输入状态，
 * 只读、不拦截、不修改，也不会把输入从游戏里吃掉。
 * 只有 HUD 开启时才会启动该进程；关闭或退出时立即回收。
 *
 * v5.3.0：
 * - 覆盖紧凑模式（WASD + 左右键）与全键模式的全部按键。
 * - 鼠标左右键在按下瞬间做边沿检测，作为点击计数推送，修复穿透窗口收不到 mousedown 的问题。
 * - R 键按下瞬间推送 reset 信号，让 HUD 统计可以全局重置（不再依赖页面焦点）。
 */

const { spawn } = require('node:child_process');

/**
 * 键位表：token 用于 PowerShell 变量名与管道字段（必须标量安全），label 是 HUD 使用的键名。
 * 特殊符号键（, . / ' ; [ ] - =）用 token 避免 CSV 分隔符歧义。
 */
const KEY_DEFS = Object.freeze([
  // 鼠标
  { token: 'LMB', code: 0x01, label: 'LMB' },
  { token: 'RMB', code: 0x02, label: 'RMB' },
  // 数字行
  { token: 'D1', code: 0x31, label: '1' },
  { token: 'D2', code: 0x32, label: '2' },
  { token: 'D3', code: 0x33, label: '3' },
  { token: 'D4', code: 0x34, label: '4' },
  { token: 'D5', code: 0x35, label: '5' },
  { token: 'D6', code: 0x36, label: '6' },
  { token: 'D7', code: 0x37, label: '7' },
  { token: 'D8', code: 0x38, label: '8' },
  { token: 'D9', code: 0x39, label: '9' },
  { token: 'D0', code: 0x30, label: '0' },
  { token: 'Minus', code: 0xBD, label: '-' },
  { token: 'Equal', code: 0xBB, label: '=' },
  // Q 行
  { token: 'Q', code: 0x51, label: 'Q' },
  { token: 'W', code: 0x57, label: 'W' },
  { token: 'E', code: 0x45, label: 'E' },
  { token: 'R', code: 0x52, label: 'R' },
  { token: 'T', code: 0x54, label: 'T' },
  { token: 'Y', code: 0x59, label: 'Y' },
  { token: 'U', code: 0x55, label: 'U' },
  { token: 'I', code: 0x49, label: 'I' },
  { token: 'O', code: 0x4F, label: 'O' },
  { token: 'P', code: 0x50, label: 'P' },
  { token: 'LBracket', code: 0xDB, label: '[' },
  { token: 'RBracket', code: 0xDD, label: ']' },
  // A 行
  { token: 'A', code: 0x41, label: 'A' },
  { token: 'S', code: 0x53, label: 'S' },
  { token: 'D', code: 0x44, label: 'D' },
  { token: 'F', code: 0x46, label: 'F' },
  { token: 'G', code: 0x47, label: 'G' },
  { token: 'H', code: 0x48, label: 'H' },
  { token: 'J', code: 0x4A, label: 'J' },
  { token: 'K', code: 0x4B, label: 'K' },
  { token: 'L', code: 0x4C, label: 'L' },
  { token: 'Semi', code: 0xBA, label: ';' },
  { token: 'Quote', code: 0xDE, label: "'" },
  // Z 行
  { token: 'Z', code: 0x5A, label: 'Z' },
  { token: 'X', code: 0x58, label: 'X' },
  { token: 'C', code: 0x43, label: 'C' },
  { token: 'V', code: 0x56, label: 'V' },
  { token: 'B', code: 0x42, label: 'B' },
  { token: 'N', code: 0x4E, label: 'N' },
  { token: 'M', code: 0x4D, label: 'M' },
  { token: 'Comma', code: 0xBC, label: ',' },
  { token: 'Period', code: 0xBE, label: '.' },
  { token: 'Slash', code: 0xBF, label: '/' },
  // 修饰键与常用功能键
  { token: 'Ctrl', code: 0x11, label: 'Ctrl' },
  { token: 'Shift', code: 0x10, label: 'Shift' },
  { token: 'Alt', code: 0x12, label: 'Alt' },
  { token: 'Space', code: 0x20, label: 'Space' },
  { token: 'Enter', code: 0x0D, label: 'Enter' },
  { token: 'Esc', code: 0x1B, label: 'Esc' },
  { token: 'Tab', code: 0x09, label: 'Tab' },
  { token: 'Backspace', code: 0x08, label: 'Bksp' },
  // 方向键
  { token: 'Up', code: 0x26, label: '↑' },
  { token: 'Down', code: 0x28, label: '↓' },
  { token: 'Left', code: 0x25, label: '←' },
  { token: 'Right', code: 0x27, label: '→' }
]);

const TOKEN_TO_LABEL = Object.freeze(
  KEY_DEFS.reduce((map, item) => { map[item.token] = item.label; return map; }, {})
);
const ALL_TOKENS = KEY_DEFS.map((item) => item.token);
const ALL_LABELS = KEY_DEFS.map((item) => item.label);
/** 全松开状态的签名：作为初值，避免刚启动就推送一条空状态。 */
const ZERO_SIGNATURE = ALL_LABELS.map(() => '0').join('');

/** 兼容旧调用：label → 虚拟键码。 */
const KEY_CODES = Object.freeze(
  KEY_DEFS.reduce((map, item) => { map[item.label] = item.code; return map; }, {})
);

const POLL_INTERVAL_MS = 25;

const POWER_SHELL_SCRIPT = [
  'Add-Type -TypeDefinition @\'',
  'using System;',
  'using System.Runtime.InteropServices;',
  'public static class BuddyKeyState {',
  '  [DllImport("user32.dll")]',
  '  public static extern short GetAsyncKeyState(int vKey);',
  '}',
  '\'@',
  '$codes = @{ ' + KEY_DEFS.map((item) => `${item.token} = 0x${item.code.toString(16).toUpperCase()}`).join('; ') + ' }',
  'while ($true) {',
  '  $parts = @()',
  `  foreach ($k in @(${ALL_TOKENS.map((t) => `'${t}'`).join(',')})) {`,
  '    $v = [BuddyKeyState]::GetAsyncKeyState([int]$codes[$k])',
  '    $parts += ($k + \'=\' + [int](($v -band 0x8000) -ne 0))',
  '  }',
  '  [Console]::Out.WriteLine(($parts -join \',\'))',
  '  [Console]::Out.Flush()',
  `  Start-Sleep -Milliseconds ${POLL_INTERVAL_MS}`,
  '}'
].join('\n');

/**
 * 创建全局按键状态轮询器。
 * @param {{onState?: function, logger?: object}} [deps]
 * @returns {{start: function, stop: function, isRunning: function, parseLine: function}}
 */
function createGlobalKeyState(deps = {}) {
  const onState = typeof deps.onState === 'function' ? deps.onState : () => {};
  const logger = deps.logger || console;
  let child = null;
  let buffer = '';
  let lastSignature = ZERO_SIGNATURE;
  let stderrLogged = false;
  let prevMouse = { LMB: false, RMB: false };
  let prevReset = false;
  let clicks = { left: 0, right: 0 };

  function parseLine(line) {
    const state = {};
    for (const part of String(line).split(',')) {
      const [token, value] = part.split('=');
      const label = TOKEN_TO_LABEL[token];
      if (label) state[label] = value === '1';
    }
    if (!ALL_LABELS.every((key) => typeof state[key] === 'boolean')) return;

    // 鼠标按下边沿：窗口穿透时页面收不到 mousedown，这里是点击计数的唯一来源。
    if (state.LMB && !prevMouse.LMB) clicks.left += 1;
    if (state.RMB && !prevMouse.RMB) clicks.right += 1;
    prevMouse = { LMB: state.LMB, RMB: state.RMB };

    // R 键按下边沿：全局重置信号，不依赖 HUD 是否获得焦点。
    let reset = false;
    if (state.R && !prevReset) reset = true;
    prevReset = state.R;

    const signature = ALL_LABELS.map((key) => (state[key] ? '1' : '0')).join('');
    const hasClicks = clicks.left > 0 || clicks.right > 0;
    if (signature === lastSignature && !hasClicks && !reset) return;
    lastSignature = signature;

    const payload = { ...state };
    if (hasClicks) {
      payload.clicks = { ...clicks };
      clicks = { left: 0, right: 0 };
    }
    if (reset) payload.reset = true;
    onState(payload);
  }

  function start() {
    if (child || process.platform !== 'win32') return;
    try {
      child = spawn('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-Command', POWER_SHELL_SCRIPT
      ], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      child = null;
      logger.warn?.('[Buddy] 按键状态轮询启动失败：' + String(error && error.message || error));
      return;
    }
    buffer = '';
    lastSignature = ZERO_SIGNATURE;
    stderrLogged = false;
    prevMouse = { LMB: false, RMB: false };
    prevReset = false;
    clicks = { left: 0, right: 0 };
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      if (stderrLogged) return;
      stderrLogged = true;
      logger.warn?.('[Buddy] 按键状态轮询脚本错误：' + String(chunk).trim().slice(0, 500));
    });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      let index = buffer.indexOf('\n');
      while (index >= 0) {
        parseLine(buffer.slice(0, index).trim());
        buffer = buffer.slice(index + 1);
        index = buffer.indexOf('\n');
      }
    });
    child.on('error', () => { child = null; });
    child.on('exit', () => { child = null; });
  }

  function stop() {
    if (!child) return;
    try { child.kill(); } catch { /* 已退出 */ }
    child = null;
    buffer = '';
    lastSignature = ZERO_SIGNATURE;
    prevMouse = { LMB: false, RMB: false };
    prevReset = false;
    clicks = { left: 0, right: 0 };
  }

  return { start, stop, isRunning: () => Boolean(child), parseLine };
}

module.exports = {
  createGlobalKeyState, KEY_CODES, KEY_DEFS, POWER_SHELL_SCRIPT, POLL_INTERVAL_MS
};
