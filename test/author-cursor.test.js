'use strict';

/**
 * 光标与署名回归测试（第七轮增量）：
 * - 交互按钮光标：可点按钮必须手型，not-allowed 只允许出现在禁用态；
 * - 软件署名：由胡航制作（关于弹层 / 许可文本 / package.json / README）。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

test('光标回归：ghost-btn 基础态为手型，not-allowed 仅限禁用态', () => {
  const css = fs.readFileSync(path.join(ROOT, 'renderer/panel/panel.css'), 'utf8');
  // 提取 .ghost-btn { ... } 基础块。
  const base = css.match(/\.ghost-btn \{[^}]*\}/);
  assert.ok(base, 'panel.css 必须定义 .ghost-btn 基础规则');
  assert.match(base[0], /cursor:\s*pointer/, 'ghost-btn 可点态必须显示手型光标');
  assert.doesNotMatch(base[0], /not-allowed/, 'ghost-btn 基础规则不得写死禁止光标');

  const disabled = css.match(/\.ghost-btn:disabled \{[^}]*\}/);
  assert.ok(disabled, '必须存在 ghost-btn 禁用态规则');
  assert.match(disabled[0], /not-allowed/, '禁用态显示禁止光标');

  // 全局兜底：panel-root 与关于弹层内所有按钮可点态手型。
  assert.match(css, /\.panel-root button[^{]*\{[^}]*cursor:\s*pointer/, '面板按钮须有全局手型兜底');
  assert.match(css, /\.about-modal button[^{]*\{[^}]*cursor:\s*pointer/, '弹层按钮须有全局手型兜底');
});

test('光标回归：画板/剪辑工具页按钮均有手型，禁用态统一禁止光标', () => {
  const paintCss = fs.readFileSync(path.join(ROOT, 'renderer/paint/paint.css'), 'utf8');
  const videoCss = fs.readFileSync(path.join(ROOT, 'renderer/video/video.css'), 'utf8');
  assert.match(paintCss, /\.tool-btn \{[^}]*cursor:\s*pointer/);
  assert.match(videoCss, /\.tool-btn \{[^}]*cursor:\s*pointer/);
  assert.match(videoCss, /\.tool-btn:disabled \{[^}]*cursor:\s*not-allowed/,
    '剪辑工具禁用按钮不得使用 default 光标');
});

test('署名：软件由胡航制作（关于弹层 / 许可文本 / package.json / README）', () => {
  const html = fs.readFileSync(path.join(ROOT, 'renderer/panel/panel.html'), 'utf8');
  assert.match(html, /about-author[^>]*>[\s\S]*?胡航/, '关于弹层必须显示「由胡航制作」');

  const notices = fs.readFileSync(path.join(ROOT, 'renderer/shared/notices.js'), 'utf8');
  assert.match(notices, /制作：胡航/, '许可文本（渲染层常量）必须包含制作署名');

  const txt = fs.readFileSync(path.join(ROOT, 'THIRD_PARTY_NOTICES.txt'), 'utf8');
  assert.match(txt, /制作：胡航/, '许可文本（随包分发文件）必须包含制作署名');
  assert.doesNotMatch(txt, /WorkBuddy Team/, '旧署名 WorkBuddy Team 不得残留');

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(String(pkg.author), /胡航/, 'package.json author 必须是胡航');

  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  assert.match(readme, /胡航.*制作|由.*胡航/, 'README 必须标注制作者');
});
