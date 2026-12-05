'use strict';

/**
 * 模块语法契约：把渲染层 / 主进程 / preload 的每个 .js 真正交给 Node 解析一遍。
 *
 * 为什么需要这个测试（v3.6.4 事故）：
 *   v3.6.3 的 pet.js 里不小心留下了两个同名 `function setWalking`。
 *   在普通脚本里这是合法的（后者覆盖前者），但在 ES module 里是 SyntaxError ——
 *   整个 pet.js 编译失败、一行都不执行：立绘不加载（退回 SVG 圆球）、拖拽 / 点击 /
 *   快捷栏 / 鼠标穿透全部失效，桌宠外面还会多出一圈 focus 轮廓。
 *   当时 `npm test` 全绿（783 项）却完全没发现：所有测试都只对源码做正则匹配，
 *   从不真正解析或加载模块。本文件用 `node --check` 逐文件解析来堵住这个缺口。
 *
 * 渲染层按 ES module 解析（复制成 .mjs 再 check），主进程 / preload 按 CommonJS 解析。
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');

/** 递归收集目录下的 .js 文件（跳过 node_modules / 产物目录）。 */
function collectJs(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('dist')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectJs(full, out);
    else if (entry.isFile() && entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

/**
 * 用 `node --check` 解析一个文件。
 * @param {string} file 源文件绝对路径
 * @param {'module'|'commonjs'} kind 解析模式
 * @returns {{ok:boolean, output:string}} ok=false 时 output 是 Node 的报错原文
 */
function syntaxCheck(file, kind) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-syntax-'));
  // ES module 必须靠扩展名识别：复制成 .mjs；CommonJS 保持 .js。
  const tmpFile = path.join(tmpDir, path.basename(file, '.js') + (kind === 'module' ? '.mjs' : '.js'));
  fs.copyFileSync(file, tmpFile);
  const result = spawnSync(process.execPath, ['--check', tmpFile], { encoding: 'utf8' });
  fs.rmSync(tmpDir, { recursive: true, force: true });
  return { ok: result.status === 0, output: `${result.stdout || ''}${result.stderr || ''}`.trim() };
}

test('渲染层全部模块可按 ES module 解析（重复声明等 SyntaxError 会让整个窗口失效）', () => {
  const files = collectJs(path.join(ROOT, 'renderer'));
  assert.ok(files.length > 10, `渲染层文件数异常（${files.length}）`);
  const failures = [];
  for (const file of files) {
    const { ok, output } = syntaxCheck(file, 'module');
    if (!ok) failures.push(`${path.relative(ROOT, file)}\n${output}`);
  }
  assert.deepEqual(failures, [], `以下渲染层模块无法解析：\n${failures.join('\n\n')}`);
});

test('主进程与 preload 可按 CommonJS 解析', () => {
  const files = [
    ...collectJs(path.join(ROOT, 'main')),
    ...collectJs(path.join(ROOT, 'preload'))
  ];
  assert.ok(files.length > 5, `主进程 / preload 文件数异常（${files.length}）`);
  const failures = [];
  for (const file of files) {
    const { ok, output } = syntaxCheck(file, 'commonjs');
    if (!ok) failures.push(`${path.relative(ROOT, file)}\n${output}`);
  }
  assert.deepEqual(failures, [], `以下模块无法解析：\n${failures.join('\n\n')}`);
});

test('pet.js 顶层不得有重复声明（ES module 下同名函数 / 变量是 SyntaxError）', () => {
  const src = fs.readFileSync(path.join(ROOT, 'renderer', 'pet', 'pet.js'), 'utf8');
  const seen = new Map();
  const duplicates = [];
  src.split('\n').forEach((line, index) => {
    const fn = line.match(/^(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/);
    const decl = line.match(/^(?:const|let|var)\s+([A-Za-z_$][\w$]*)/);
    const name = (fn && fn[1]) || (decl && decl[1]);
    if (!name) return;
    if (seen.has(name)) duplicates.push(`${name}（第 ${seen.get(name)} 行与第 ${index + 1} 行）`);
    else seen.set(name, index + 1);
  });
  assert.deepEqual(duplicates, [], `pet.js 顶层重复声明：${duplicates.join('；')}`);
});

test('语法检查器本身有效：故意写入重复声明必须被判为失败', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-syntax-selftest-'));
  const bad = path.join(tmpDir, 'bad.mjs');
  fs.writeFileSync(bad, 'function f() {}\nfunction f() {}\n', 'utf8');
  const { ok } = syntaxCheck(bad, 'module');
  fs.rmSync(tmpDir, { recursive: true, force: true });
  assert.equal(ok, false, '检查器必须能识别 ES module 的重复声明');
});
