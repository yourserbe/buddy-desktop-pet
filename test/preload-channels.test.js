'use strict';

/**
 * 防止沙箱 preload 的内联通道表与主进程常量枚举漂移。
 * 沙箱化 preload 无法 require 相对模块，故 preload.js 内联 IPC 表；本测试做静态一致性校验。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { IPC } = require('../main/constants');

const PRELOAD_SOURCE = fs.readFileSync(path.join(__dirname, '..', 'preload', 'preload.js'), 'utf8');

/**
 * 从 preload.js 源码中提取内联 IPC 表。
 * @returns {Object<string, string>} 键为常量名，值为通道字符串
 */
function extractInlineIPC() {
  const match = PRELOAD_SOURCE.match(/const IPC = Object\.freeze\(\{([\s\S]*?)\}\);/);
  assert.ok(match, 'preload.js 必须内联定义 IPC 常量表');
  const table = {};
  for (const line of match[1].split('\n')) {
    const item = line.match(/^\s*([A-Z][A-Z0-9_]*):\s*'([^']+)',?\s*$/);
    if (item) table[item[1]] = item[2];
  }
  return table;
}

test('沙箱 preload 不 require 项目内相对模块', () => {
  assert.ok(!/require\(['"]\.\.?\//.test(PRELOAD_SOURCE), 'preload 不得 require 相对模块（沙箱 polyfill 不支持）');
  assert.ok(PRELOAD_SOURCE.includes("require('electron')"), 'preload 只能 require electron 本体');
});

test('preload 内联通道表与 main/constants.js 的 IPC 完全一致', () => {
  assert.deepEqual(extractInlineIPC(), IPC);
});

test('preload 白名单方法覆盖全部请求与事件通道', () => {
  const used = new Set();
  for (const match of PRELOAD_SOURCE.matchAll(/(?:invoke|on)\(IPC\.([A-Z][A-Z0-9_]*)/g)) {
    used.add(match[1]);
  }
  assert.deepEqual([...used].sort(), Object.keys(IPC).sort());
});
