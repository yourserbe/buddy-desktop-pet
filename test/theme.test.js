'use strict';

/**
 * 主题调色回归：
 *  - main/theme-service.js：颜色白名单 / 非法值回落 / 背景图写清 / revision 持久化。
 *  - renderer/panel/theme.js：动态 <style> 覆盖 :root 与 --*-rgb、背景图 cache-bust、预设。
 *  - panel.css：十个 :root 变量与配套分量齐全，高频 rgba 已变量化。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const constants = require('../main/constants');
const { createThemeService, PRESETS } = require('../main/theme-service');
const { createStore } = require('../main/store');

const THEME_SOURCE = fs.readFileSync(path.join(ROOT, 'renderer', 'panel', 'theme.js'), 'utf8');
const CSS_SOURCE = fs.readFileSync(path.join(ROOT, 'renderer', 'panel', 'panel.css'), 'utf8');
const UI_SOURCE = fs.readFileSync(path.join(ROOT, 'renderer', 'shared', 'ui.js'), 'utf8');

/** @returns {object} 在 Node 中加载 theme.js 渲染模块（不触发自动订阅） */
function loadThemeView() {
  const body = THEME_SOURCE
    .replace(/^import \{[^}]*\} from '\.\.\/shared\/ui\.js';/m, 'const { rgbOf, unwrap, decodeImageFile } = __qaUi;')
    .replace(/^export\s+/gm, '')
    + '\nreturn { THEME_COLOR_KEYS, THEME_DEFAULT_COLORS, THEME_PRESETS, CSS_VAR_BY_KEY,'
    + ' applyTheme, clearBackground, fileToPngDataUrl };';
  const { rgbOf, unwrap, decodeImageFile } = new Function(
    UI_SOURCE.replace(/^export\s+/gm, '')
    + '\nreturn { rgbOf, unwrap, decodeImageFile };'
  )();
  let styleEl = { id: '', textContent: '' };
  const documentStub = {
    getElementById: (id) => (id === 'buddy-theme' ? styleEl : null),
    createElement: () => ({ id: '', textContent: '' }),
    head: { appendChild: (el) => { styleEl = el; } }
  };
  const run = new Function('document', 'window', '__qaUi', body);
  // 不传 themeSet：模块级自动订阅被跳过，仅测试纯渲染逻辑。
  const api = run(documentStub, {}, { rgbOf, unwrap });
  return { api, getStyle: () => styleEl };
}

// ── 1. 主进程主题服务 ──

test('颜色白名单合并：未知键忽略、非法值回落默认、合法值按原样保留', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-theme-svc-'));
  try {
    const store = createStore(dir);
    const svc = createThemeService({ store, dir: path.join(dir, 'theme') });
    const defaults = constants.THEME_DEFAULT_COLORS;

    assert.deepEqual(svc.mergeColors({}), defaults);
    const merged = svc.mergeColors({
      primary: '#ff0000',
      card: '#12345678',
      bg: 'javascript:alert(1)',
      evil: '#000000'
    });
    assert.equal(merged.primary, '#ff0000');
    assert.equal(merged.card, '#12345678', '允许 #RRGGBBAA');
    assert.equal(merged.bg, defaults.bg, '非法色值回落默认');
    assert.equal(merged.danger, defaults.danger, '未知键不得写入');
    assert.deepEqual(Object.keys(merged).sort(), Object.keys(defaults).sort(), '未知键不得进入结果');

    // 用户角色前缀与主题完全隔离：主题服务不读 appearance。
    assert.equal(store.getSettings().theme.colors.primary, defaults.primary);
    store.setSettings({ appearance: { type: '2d', skin: 'user:12345678-1234-1234-1234-123456789abc' } });
    assert.deepEqual(svc.readConfig().colors, defaults);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('背景图写入 / 清除 / 重启保留，revision 递增且随配置持久化', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-theme-bg-'));
  try {
    const store = createStore(dir);
    const svc = createThemeService({ store, dir: path.join(dir, 'theme') });
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';

    const first = svc.apply({ background: { dataUrl: png }, preset: 'forest' });
    assert.equal(first.hasBackground, true);
    assert.equal(first.revision, 1);
    assert.ok(fs.existsSync(svc.resolveBackgroundPath()));
    assert.equal(store.getSettings().theme.preset, 'forest');
    assert.equal(store.getSettings().theme.background.revision, 1);

    const second = svc.apply({ background: { dataUrl: png } });
    assert.equal(second.revision, 2, '每次写入都应递增 revision（cache-bust）');

    // 模拟重启：新服务实例读同一份配置与文件。
    const restarted = createThemeService({ store, dir: path.join(dir, 'theme') });
    const reloaded = restarted.readTheme();
    assert.equal(reloaded.hasBackground, true);
    assert.equal(reloaded.revision, 2);
    assert.equal(reloaded.preset, 'forest');

    const cleared = restarted.apply({ background: null });
    assert.equal(cleared.hasBackground, false);
    assert.equal(cleared.revision, 3);
    assert.equal(fs.existsSync(svc.resolveBackgroundPath()), false);
    assert.equal(store.getSettings().theme.background.enabled, false);

    assert.throws(() => svc.writeBackground('data:text/html;base64,AAAA'), /PNG/);
    assert.deepEqual(PRESETS, ['deep-space', 'warm-sun', 'forest', 'sakura', 'custom']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── 2. 渲染层主题应用 ──

test('theme.js：动态样式覆盖十个 :root 变量与 --*-rgb，背景图带 revision', () => {
  const { api, getStyle } = loadThemeView();
  assert.deepEqual([...api.THEME_COLOR_KEYS], [...constants.THEME_COLOR_KEYS]);
  assert.deepEqual({ ...api.THEME_DEFAULT_COLORS }, { ...constants.THEME_DEFAULT_COLORS });
  assert.ok(Object.keys(api.THEME_PRESETS).length >= 4, '至少四套预设');

  const applied = api.applyTheme({
    colors: { ...api.THEME_DEFAULT_COLORS, primary: '#ff0000' },
    hasBackground: true,
    revision: 7
  });
  assert.equal(applied.colors.primary, '#ff0000');
  const css = getStyle().textContent;
  assert.match(css, /--primary: #ff0000;/);
  assert.match(css, /--primary-rgb: 255,0,0;/);
  assert.match(css, /--bg: #10132b;/);
  assert.match(css, /--bg-rgb: 16,19,43;/);
  assert.match(css, /buddy:\/\/userdata\/theme\/background\.png\?rev=7/);
  assert.match(css, /linear-gradient\(rgba\(6, 8, 20, 0\.45\)/, '背景图必须叠加遮罩');

  api.clearBackground();
  assert.ok(!getStyle().textContent.includes('background.png'), '清除后样式不得再引用背景图');
  assert.match(getStyle().textContent, /--primary: #ff0000;/, '清背景不得影响颜色');

  // 缺字段补齐默认值（向后兼容旧配置）。
  const partial = api.applyTheme({ colors: { primary: '#00ff00' } });
  assert.equal(partial.colors.bg, constants.THEME_DEFAULT_COLORS.bg);
  assert.equal(partial.hasBackground, false);
});

test('panel.css：十个变量与分量齐全，高频 rgba 已变量化', () => {
  for (const key of constants.THEME_COLOR_KEYS) {
    const cssVar = key.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`);
    assert.ok(CSS_SOURCE.includes(`--${cssVar}:`), `${key} 缺少 :root 变量`);
    assert.ok(CSS_SOURCE.includes(`--${cssVar}-rgb:`), `${key} 缺少 -rgb 分量`);
  }
  assert.ok(CSS_SOURCE.includes('rgba(var(--primary-rgb)'), '主色 rgba 未变量化');
  assert.ok(CSS_SOURCE.includes('rgba(var(--line-rgb)'), '边框 rgba 未变量化');
  assert.ok(CSS_SOURCE.includes('rgba(var(--danger-rgb)'), '危险色 rgba 未变量化');
  assert.ok(CSS_SOURCE.includes('.about-modal'), '缺少关于弹层样式');
});

test('隐私红线：主题与抠图模块源码不含任何网络请求', () => {
  const uploadSource = fs.readFileSync(path.join(ROOT, 'renderer', 'panel', 'role-upload.js'), 'utf8');
  for (const [name, source] of [['theme.js', THEME_SOURCE], ['role-upload.js', uploadSource]]) {
    assert.ok(!/\bfetch\s*\(/.test(source), `${name} 不得调用 fetch`);
    assert.ok(!source.includes('XMLHttpRequest'), `${name} 不得使用 XHR`);
    assert.ok(!/https?:\/\//.test(source), `${name} 不得包含网络地址`);
  }
  for (const file of ['main/theme-service.js', 'main/user-roles.js']) {
    const source = fs.readFileSync(path.join(ROOT, file), 'utf8');
    assert.ok(!/\bfetch\s*\(/.test(source), `${file} 不得调用 fetch`);
    assert.ok(!source.includes('XMLHttpRequest'), `${file} 不得使用 XHR`);
  }
});
