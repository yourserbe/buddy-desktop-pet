'use strict';

/**
 * v3.6.4 回归：设置页可读性 + pet.js 模块语法。
 *
 * 事故背景：v3.6.0 的炫彩覆盖层用裸 `.app-view` 覆盖底色，盖掉了 .app-settings 等
 * 8 个应用的自带主题；设置页是亮色设计（深字 + 白卡片），底色被换成深空蓝后，
 * 「设置」标题、状态栏时间、分组标签这些直接落在底色上的深色文字就看不见了。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

// ───────────────────────── v3.6.4：设置页可读性回归 ─────────────────────────

test('v3.6.4：炫彩覆盖层不得无差别覆盖 .app-view（否则设置页等亮色应用底色被换、深字看不见）', () => {
  const css = fs.readFileSync(path.join(ROOT, 'renderer', 'companion', 'companion.css'), 'utf8');
  // 只检查 v3.6.0 炫彩覆盖层区块（基础层的 .app-view 定义在文件前部、位置早于各应用主题，
  // 不会被它覆盖，属于合法定义）。
  const layerStart = css.indexOf('v3.6.0：科技炫彩');
  assert.ok(layerStart > 0, '炫彩覆盖层区块应存在');
  // v3.6.9 起整层挂 html[data-style="cyber"] 作用域，这里把前缀剥掉再校验原有纪律。
  const layer = css.slice(layerStart).replace(/html\[data-style="cyber"\]\s*/g, '');
  assert.doesNotMatch(layer, /^\.app-view\s*\{[^}]*background:/m,
    '炫彩层不得用裸 .app-view 覆盖底色：会盖掉 .app-settings / .app-todo / .app-music 等自带主题');
  // 同一区块的头部 / 返回按钮 / 提示文字也必须限定到外壳。
  assert.doesNotMatch(layer, /^\.app-back\s*\{/m, '.app-back 覆盖必须限定到 #app-store / #app-pvp');
  assert.doesNotMatch(layer, /^\.app-head\s*\{[^}]*border-bottom-color/m, '.app-head 覆盖必须限定到 #app-store / #app-pvp');
  assert.doesNotMatch(layer, /^\.app-hint\s*\{/m, '.app-hint 覆盖必须限定到 #app-store / #app-pvp');
  // 外壳本身仍要拿到深空基底。
  assert.match(layer, /#app-store,\s*\n#app-pvp\s*\{[^}]*background:/,
    '#app-store / #app-pvp 必须仍使用炫彩深空基底');
});

test('v3.6.4：设置页仍是亮色主题，且次要文字对比度达标（≥4.5:1）', () => {
  const css = fs.readFileSync(path.join(ROOT, 'renderer', 'companion', 'companion.css'), 'utf8');
  const start = css.indexOf('.app-settings {');
  const end = css.indexOf('/* ── 手机观感：隐藏桌面式原生滚动条');
  assert.ok(start > 0 && end > start, '设置页样式区块应存在');
  const block = css.slice(start, end);

  // 亮色设计：页面底色浅灰、卡片纯白、正文近黑。
  assert.match(block, /\.app-settings\s*\{[^}]*background:\s*#f1f2f6/);
  assert.match(block, /\.set-card\s*\{[^}]*background:\s*#fff/);
  assert.match(block, /color:\s*#1b1c20/);

  // 旧的低对比度灰（3.31:1 / 2.54:1）不得残留。
  assert.doesNotMatch(block, /#8b8d96/i, '次要文字旧灰 #8b8d96 仅 3.31:1，必须已替换');
  assert.doesNotMatch(block, /#a0a2ac/i, 'placeholder 旧灰 #a0a2ac 仅 2.54:1，必须已替换');

  // 新值必须真的达标：#5f626c 在白底 6.09:1、在页面底 5.44:1。
  assert.match(block, /#5f626c/i, '次要文字应使用 #5f626c（白底 6.09:1 / 页面底 5.44:1）');
});

test('v3.6.4：pet.js 不得残留重复的 setWalking 声明（ES module 下是 SyntaxError）', () => {
  const src = fs.readFileSync(path.join(ROOT, 'renderer', 'pet', 'pet.js'), 'utf8');
  const count = (src.match(/^function setWalking\(/gm) || []).length;
  assert.equal(count, 1, `setWalking 只能声明一次（当前 ${count} 次）`);
});
