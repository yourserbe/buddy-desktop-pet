'use strict';

/**
 * 全局 WASD 状态轮询（仅 Windows，v5.2.0）。
 *
 * 按键 HUD 全程鼠标穿透且不抢焦点，因此页面自身收不到游戏的键盘事件。
 * 这里用单个常驻 PowerShell 进程调用 user32.GetAsyncKeyState 读取物理按键状态，
 * 只读、不拦截、不修改按键，也不会把输入从游戏里吃掉。
 * 只有 HUD 开启时才会启动该进程；关闭或退出时立即回收。
 */

const { spawn } = require('node:child_process');

const KEY_CODES = Object.freeze({ W: 0x57, A: 0x41, S: 0x53, D: 0x44 });
const KEYS = Object.keys(KEY_CODES);

const POWER_SHELL_SCRIPT = [
  'Add-Type -TypeDefinition @\'',
  'using System;',
  'using System.Runtime.InteropServices;',
  'public static class BuddyKeyState {',
  '  [DllImport("user32.dll")]',
  '  public static extern short GetAsyncKeyState(int vKey);',
  '}',
  '\'@',
  '$codes = @{ W = 0x57; A = 0x41; S = 0x53; D = 0x44 }',
  'while ($true) {',
  '  $parts = @()',
  "  foreach ($k in @('W','A','S','D')) {",
  '    $v = [BuddyKeyState]::GetAsyncKeyState([int]$codes[$k])',
  '    $parts += ($k + \'=\' + [int](($v -band 0x8000) -ne 0))',
  '  }',
  '  [Console]::Out.WriteLine(($parts -join \',\'))',
  '  [Console]::Out.Flush()',
  '  Start-Sleep -Milliseconds 40',
  '}'
].join('\n');

/**
 * 创建全局按键状态轮询器。
 * @param {{onState?: function, logger?: object}} [deps]
 * @returns {{start: function, stop: function, isRunning: function}}
 */
function createGlobalKeyState(deps = {}) {
  const onState = typeof deps.onState === 'function' ? deps.onState : () => {};
  const logger = deps.logger || console;
  let child = null;
  let buffer = '';
  let lastSignature = '';
  let stderrLogged = false;

  function parseLine(line) {
    const state = {};
    for (const part of String(line).split(',')) {
      const [key, value] = part.split('=');
      if (KEYS.includes(key)) state[key] = value === '1';
    }
    if (KEYS.every((key) => typeof state[key] === 'boolean')) {
      const signature = KEYS.map((key) => (state[key] ? '1' : '0')).join('');
      if (signature !== lastSignature) {
        lastSignature = signature;
        onState(state);
      }
    }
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
    lastSignature = '';
    stderrLogged = false;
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
    lastSignature = '';
  }

  return { start, stop, isRunning: () => Boolean(child) };
}

module.exports = { createGlobalKeyState, KEY_CODES, POWER_SHELL_SCRIPT };
