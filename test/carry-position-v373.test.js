'use strict';

/**
 * v3.7.3：桌宠「举起文件」跑飞 / 文件图标被裁掉的回归测试。
 *
 * 背景（真实事故）：用户右键文件 →「Buddy 举起文件」，桌宠没有走到文件旁边，
 * 而是停在屏幕最左边缘，举着的文件图标被屏幕裁掉，点不到、无法放下。
 * 主进程日志有 3 条 `setPosition … conversion failure from` 抛错。
 *
 * 三处修复：
 *  1. setPosition 统一走 safeSetPosition：取整 + 有限性 + int32 范围 + try/catch。
 *  2. moveBy 增加工作区夹取（旧实现只做增量累加，窗口运行中会变大，必然溢出）。
 *  3. moveToScreen 每 tick 按**当前**窗口尺寸重新夹取目标点。
 *  4. `.carried-file` 的 left 由 -6px 改为 0，不再溢出窗口左边缘。
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const WINDOWS_SOURCE = fs.readFileSync(path.join(__dirname, '..', 'main', 'windows.js'), 'utf8');
const PET_CSS = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'pet', 'pet.css'), 'utf8');

test('v373-1 所有 setPosition 都必须走 safeSetPosition 封装', () => {
  // 裸调用会绕过整数与范围校验，一旦抛错就变成 setInterval 里的 uncaughtException，
  // 且窗口停在原地不移动。
  const bare = WINDOWS_SOURCE.match(/(?<!safeSetPosition\()\b(petWindow|panelWindow)\.setPosition\(/g) || [];
  assert.deepEqual(bare, [], `不得存在裸 setPosition 调用，发现: ${bare.join(', ')}`);
});

test('v373-2 safeSetPosition 必须校验整数性与 int32 范围，并兜住抛错', () => {
  assert.ok(/function safeSetPosition\(/.test(WINDOWS_SOURCE), '必须存在 safeSetPosition');
  assert.ok(/INT32_MIN\s*=\s*-2147483648/.test(WINDOWS_SOURCE), '必须定义 int32 下界');
  assert.ok(/INT32_MAX\s*=\s*2147483647/.test(WINDOWS_SOURCE), '必须定义 int32 上界');
  assert.ok(/Math\.round\(Number\(x\)\)/.test(WINDOWS_SOURCE), '必须先取整（非整数会让 setPosition 抛错）');
  assert.ok(/nx >= INT32_MIN && nx <= INT32_MAX/.test(WINDOWS_SOURCE), '必须校验 int32 范围');
  // try/catch 兜底：抛错绝不能冒到 setInterval 回调外
  const fn = WINDOWS_SOURCE.match(/function safeSetPosition\([\s\S]*?\n\}/);
  assert.ok(fn, '必须能取到 safeSetPosition 函数体');
  assert.ok(/try\s*\{[\s\S]*?win\.setPosition\(nx, ny\);[\s\S]*?\}\s*catch/.test(fn[0]),
    'setPosition 必须包在 try/catch 里');
});

test('v373-3 moveBy 必须夹取到工作区（防止漫游把窗口走出屏幕）', () => {
  const fn = WINDOWS_SOURCE.match(/function moveBy\([\s\S]*?\n  \}/);
  assert.ok(fn, '必须存在 moveBy');
  assert.ok(/getWorkAreaForPoint\(x, y\)/.test(fn[0]), 'moveBy 必须按窗口所在显示器取工作区');
  assert.ok(/clamp\(nextX, workArea\.x,/.test(fn[0]), 'moveBy 必须夹取 X');
  assert.ok(/clamp\(nextY, workArea\.y,/.test(fn[0]), 'moveBy 必须夹取 Y');
  // 「位置没变不下发」的去重铁律不能被夹取破坏
  assert.ok(/if \(nextX === x && nextY === y\) return;/.test(fn[0]), '位置未变仍不得下发');
});

test('v373-4 moveToScreen 每 tick 必须按当前窗口尺寸重新夹取', () => {
  // 窗口会在动画期间变大（气泡/快捷栏出现，实测 223x263 → 432x410 DIP），
  // 只用起始尺寸算一次目标会让大窗口溢出屏幕。
  assert.ok(/const live = petWindow\.getBounds\(\);/.test(WINDOWS_SOURCE), '每 tick 必须重新读取窗口尺寸');
  assert.ok(/const liveX = clamp\(targetScreenX - live\.width \/ 2/.test(WINDOWS_SOURCE), '必须按当前宽度夹取 X');
  assert.ok(/const liveY = clamp\(targetScreenY - live\.height \+ 24/.test(WINDOWS_SOURCE), '必须按当前高度夹取 Y');
  assert.ok(/safeSetPosition\(petWindow, nextX, nextY, 'moveToScreen:tick'\)/.test(WINDOWS_SOURCE),
    '动画帧必须走安全封装');
});

test('v373-5 举着的文件图标不得溢出窗口左边缘', () => {
  const block = PET_CSS.match(/\.carried-file \{[\s\S]*?\n\}/);
  assert.ok(block, '必须存在 .carried-file 规则');
  const left = block[0].match(/left:\s*(-?\d+)(?:px)?\s*;/);
  assert.ok(left, '.carried-file 必须显式声明 left');
  assert.ok(Number(left[1]) >= 0,
    `left 不得为负（负值会在窗口贴屏幕左边缘时被裁掉，导致点不到、无法放下），当前 ${left[1]}px`);
});

test('v373-6 贴边半隐藏仍允许负坐标（不能被上面的夹取误伤）', () => {
  // snapToEdge 故意把窗口推到屏幕外，只露一条边；它不经过 moveBy，
  // 因此不受 moveBy 的夹取影响 —— 这条断言防止有人把夹取加到 snapToEdge 上。
  const fn = WINDOWS_SOURCE.match(/function snapToEdge\([\s\S]*?\n  \}/);
  assert.ok(fn, '必须存在 snapToEdge');
  assert.ok(/workArea\.x - \(current\.width - HALF_VISIBLE_PX\)/.test(fn[0]),
    'snapToEdge 的左贴边必须保留负坐标');
});
