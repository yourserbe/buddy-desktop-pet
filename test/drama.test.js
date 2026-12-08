'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

/** 将项目 ESM 源码桥接为 CJS 纯函数模块（沿用 dungeon-art 测试思路）。 */
function loadEsm(rel, names, deps = {}) {
  let src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
  src = src.replace(/^import[\s\S]*?from\s+['"][^'"]+['"];\s*/gm, '');
  src = src.replace(/\bexport\s+(?=(function|const|let|class)\b)/g, '');
  const keys = Object.keys(deps);
  const fn = new Function(...keys, `${src}\nreturn {${names.join(',')}};`);
  return fn(...keys.map((k) => deps[k]));
}

const data = loadEsm('renderer/drama/data.js', [
  'SCENES', 'GENRES', 'CATALOG', 'hashString', 'seeded', 'mixHex', 'buildCatalog',
  'listCatalog', 'searchDramas', 'rankDramas', 'byGenre', 'getDrama', 'getEpisode',
  'nextEpisode', 'frameAt', 'episodeProgress'
]);
const engine = loadEsm('renderer/drama/engine.js', [
  'frameTimeline', 'locateFrame', 'effectiveMs', 'formatTime', 'danmuLayout', 'drawFrame'
], { seeded: data.seeded, mixHex: data.mixHex, clamp: (v, lo, hi) => v < lo ? lo : (v > hi ? hi : v) });

function stubCtx() {
  const calls = [];
  const grad = { addColorStop() { calls.push('gradient'); } };
  const ctx = {
    save() { calls.push('save'); }, restore() { calls.push('restore'); },
    beginPath() { calls.push('begin'); }, moveTo() { calls.push('move'); }, lineTo() { calls.push('line'); }, closePath() { calls.push('close'); },
    fill() { calls.push('fill'); }, stroke() { calls.push('stroke'); },
    fillRect() { calls.push('fillRect'); }, strokeRect() { calls.push('strokeRect'); },
    arc() { calls.push('arc'); }, ellipse() { calls.push('ellipse'); },
    quadraticCurveTo() { calls.push('quad'); }, bezierCurveTo() { calls.push('bezier'); },
    fillText() { calls.push('text'); }, strokeText() { calls.push('strokeText'); },
    measureText(s) { return { width: String(s).length * 10 }; },
    createLinearGradient() { return grad; }, createRadialGradient() { return grad; },
    clip() { calls.push('clip'); }, translate() {}, scale() {}, rotate() {}, setLineDash() {}, clearRect() {},
    fillStyle: '', strokeStyle: '', lineWidth: 1, font: '', textAlign: '', textBaseline: '',
    shadowBlur: 0, shadowColor: '', lineCap: '', lineJoin: '', globalAlpha: 1, globalCompositeOperation: ''
  };
  return { ctx, calls };
}

test('目录完整性：12 部上游演示剧、id 唯一、集数与分镜合法', () => {
  assert.equal(data.CATALOG.length, 12);
  assert.equal(new Set(data.CATALOG.map((d) => d.id)).size, 12);
  assert.deepEqual([...data.SCENES], ['starfield', 'rain', 'hangar', 'mountain', 'deepsea', 'train', 'city', 'room']);
  for (const d of data.CATALOG) {
    assert.ok(d.title.length >= 2);
    assert.ok(d.episodeCount >= 70 && d.episodeCount <= 110);
    assert.ok(d.totalFrames >= 18);
    assert.ok(d.totalMs > 0);
    assert.equal(d.episodes.reduce((a, e) => a + e.frameCount, 0), d.totalFrames);
    assert.equal(d.episodes.reduce((a, e) => a + e.durationMs, 0), d.totalMs);
    for (const e of d.episodes) {
      assert.ok(e.frames.length >= 6);
      e.frames.forEach((f, i) => {
        assert.equal(f.index, i);
        assert.ok(f.durationMs >= 2200 && f.durationMs <= 5200);
        assert.ok(data.SCENES.includes(f.scene));
        assert.ok(typeof f.text === 'string' && f.text.length > 0);
        assert.match(f.palette.from, /^#[0-9a-f]{6}$/i);
      });
    }
  }
});

test('内容边界：无第三方外链、无 http(s) 资源地址', () => {
  const s = JSON.stringify(data.CATALOG);
  assert.equal(/https?:\/\//i.test(s), false);
  assert.equal(/红果|水果平台|ApexDrama/.test(s), false);
});

test('buildCatalog 确定性：同一输入两次展开完全一致', () => {
  assert.deepEqual(data.buildCatalog(), data.CATALOG);
  assert.deepEqual(data.buildCatalog(), data.buildCatalog());
  assert.equal(data.hashString('abc'), data.hashString('abc'));
  const r1 = data.seeded(42), r2 = data.seeded(42);
  for (let i = 0; i < 10; i += 1) assert.equal(r1(), r2());
});

test('查询：搜索 / 空查询 / 无结果 / 榜单降序 / 题材筛选', () => {
  assert.equal(data.listCatalog().length, 12);
  assert.ok(data.searchDramas('闪婚').some((d) => d.id === 'flash-marriage'));
  assert.ok(data.searchDramas('古装').length >= 2);
  assert.equal(data.searchDramas('不存在的剧名xyz').length, 0);
  assert.equal(data.searchDramas('').length, 12);
  const rank = data.rankDramas();
  for (let i = 1; i < rank.length; i += 1) assert.ok(rank[i - 1].heat >= rank[i].heat);
  assert.equal(data.rankDramas(3).length, 3);
  assert.ok(data.byGenre('古装').every((d) => d.genre === '古装'));
  assert.equal(data.byGenre('全部').length, 12);
  assert.ok(data.GENRES.includes('全部') && data.GENRES.includes('古装'));
});

test('取集与连播：默认首集、越界 null、末集无下一集', () => {
  const first = data.CATALOG[0];
  assert.equal(data.getDrama(first.id).id, first.id);
  assert.equal(data.getDrama('missing'), null);
  assert.equal(data.getEpisode(first.id).id, first.episodes[0].id);
  assert.equal(data.getEpisode(first.id, first.episodes[1].id).id, first.episodes[1].id);
  assert.equal(data.getEpisode(first.id, 'missing'), null);
  assert.equal(data.getEpisode('missing'), null);
  assert.equal(data.nextEpisode(first.id, first.episodes[0].id).id, first.episodes[1].id);
  assert.equal(data.nextEpisode(first.id, first.episodes.at(-1).id), null);
});

test('时间轴：首中尾定位、边界衔接、倍速与格式化', () => {
  const ep = data.CATALOG[0].episodes[0];
  const tl = engine.frameTimeline(ep);
  assert.equal(tl.length, ep.frames.length);
  for (let i = 1; i < tl.length; i += 1) assert.equal(tl[i - 1].endMs, tl[i].startMs);
  assert.equal(engine.locateFrame(tl, -100).frameIndex, 0);
  assert.equal(engine.locateFrame(tl, tl[2].startMs + 100).frameIndex, 2);
  assert.equal(engine.locateFrame(tl, ep.durationMs + 9999).frameIndex, ep.frames.length - 1);
  assert.equal(data.frameAt(ep, 0).frameIndex, 0);
  assert.equal(data.frameAt(ep, ep.durationMs).frameIndex, ep.frames.length - 1);
  assert.equal(data.frameAt(null, 0), null);
  assert.equal(engine.effectiveMs(1000, 2), 2000);
  assert.equal(engine.effectiveMs(1000, 0), 1000);
  assert.equal(engine.formatTime(0), '00:00');
  assert.equal(engine.formatTime(65000), '01:05');
  assert.equal(data.episodeProgress(ep, -1), 0);
  assert.equal(data.episodeProgress(ep, ep.durationMs * 2), 100);
});

test('弹幕布局：滚动 / 顶部 / 底部 / 过期与边界', () => {
  const list = [
    { id: 'a', text: '滚动', atMs: 0, mode: 'scroll', size: 16 },
    { id: 'b', text: '顶部', atMs: 0, mode: 'top', size: 16 },
    { id: 'c', text: '底部', atMs: 0, mode: 'bottom', size: 16 },
    { id: 'd', text: '未来', atMs: 9000, mode: 'scroll', size: 16 }
  ];
  const out = engine.danmuLayout(list, 800, 1000, { height: 300, lanes: 4 });
  assert.equal(out.length, 3);
  assert.ok(out.every((d) => d.x <= 800 && d.y >= 0 && d.y < 300 && d.alpha > 0));
  assert.equal(engine.danmuLayout([{ text: 'old', atMs: 0 }], 800, 999999).length, 0);
});

test('Canvas 绘制：8 场景 × 深浅主题 × 字幕开关均安全且有绘制', () => {
  const base = data.CATALOG[0].episodes[0].frames[0];
  for (const scene of data.SCENES) {
    const frame = { ...base, scene };
    for (const theme of ['dark', 'light']) for (const showSubtitle of [true, false]) {
      const { ctx, calls } = stubCtx();
      assert.equal(engine.drawFrame(ctx, frame, 1280, 720, { theme, showSubtitle }), true);
      assert.ok(calls.length > 25, `${scene}/${theme}/${showSubtitle} calls=${calls.length}`);
    }
  }
  assert.equal(engine.drawFrame(null, {}, 100, 100), false);
  assert.equal(engine.drawFrame(stubCtx().ctx, null, 100, 100), false);
});

test('集成契约：商城 / 工具窗 / IPC / CSP / QA 钩子', () => {
  const companion = fs.readFileSync(path.join(ROOT, 'main/companion.js'), 'utf8');
  const tools = fs.readFileSync(path.join(ROOT, 'main/tools.js'), 'utf8');
  const constants = fs.readFileSync(path.join(ROOT, 'main/constants.js'), 'utf8');
  const preload = fs.readFileSync(path.join(ROOT, 'preload/preload.js'), 'utf8');
  const html = fs.readFileSync(path.join(ROOT, 'renderer/drama/drama.html'), 'utf8');
  const js = fs.readFileSync(path.join(ROOT, 'renderer/drama/drama.js'), 'utf8');
  // v3.8.1：商城入口改为一键下载外部最新版；内置播放器工具窗仍然保留。
  assert.match(companion, /id: 'drama'[\s\S]*?kind: 'download'/);
  assert.match(tools, /drama: \{ url: 'buddy:\/\/app\/drama\/drama\.html'/);
  assert.match(constants, /DRAMA_SYNC: 'drama:sync'/);
  assert.match(preload, /DRAMA_SYNC: 'drama:sync'/);
  assert.match(preload, /dramaSync: \(payload\)/);
  assert.equal(Object.values(require('../main/constants').IPC).length, 106);
  assert.match(html, /media-src 'self' blob: data:/);
  assert.match(html, /connect-src 'none'/);
  assert.match(js, /window\.__buddyDrama/);
  assert.match(js, /setLocked/);
  assert.match(js, /setMini/);
  assert.match(js, /WebDAV/);
});

/**
 * 回归：页面 CSP 为 `style-src 'self'`，innerHTML 模板里的 `style="…"` 属性会被浏览器整条丢弃。
 * 曾因此出现「海报渐变全灭 + 控制台刷 64 条 CSP 违规」。模板必须写 `data-style` 并由 hydrate() 走 CSSOM。
 */
test('CSP：drama.js 模板不得出现内联 style 属性，海报渐变必须走 CSSOM', () => {
  const js = fs.readFileSync(path.join(ROOT, 'renderer/drama/drama.js'), 'utf8');
  const html = fs.readFileSync(path.join(ROOT, 'renderer/drama/drama.html'), 'utf8');
  // 注释里提到 style=" 是允许的，只拦真正的属性写法
  const offenders = js.split('\n')
    .map((line, i) => ({ no: i + 1, line }))
    .filter(({ line }) => !/^\s*(\*|\/\/|\/\*)/.test(line) && /\sstyle="/.test(line));
  assert.deepEqual(offenders, [], `模板内联 style 会被 CSP 丢弃：${offenders.map((o) => o.no).join(', ')}`);
  assert.match(html, /style-src 'self'/, 'drama.html 必须保持 style-src self');
  assert.match(js, /function styleAttr\(decls\)/);
  assert.match(js, /function hydrate\(root\)/);
  assert.match(js, /el\.style\.setProperty\(name, value\)/);
  assert.match(js, /function setHtml\(el, html\)/);
});

test('CSP：hydrate 能把 data-style 正确转成 CSSOM（含自定义属性与连字符属性）', () => {
  const js = fs.readFileSync(path.join(ROOT, 'renderer/drama/drama.js'), 'utf8');
  // 只摘出 hydrate 函数体，避免整份 drama.js 在 Node 里触碰 document / window
  const m = js.match(/function hydrate\(root\) \{[\s\S]*?\n\}/);
  assert.ok(m, '必须能找到 hydrate 函数定义');
  const hydrate = new Function(`${m[0]}\nreturn hydrate;`)();
  const mk = () => ({
    attrs: { 'data-style': '--c1:#111;--c2:#222;grid-column:1/-1;width:42%' },
    style: { setProperty(k, v) { this[`prop:${k}`] = v; } },
    getAttribute(k) { return this.attrs[k]; },
    removeAttribute(k) { delete this.attrs[k]; }
  });
  const el = mk();
  const root = { querySelectorAll: (sel) => (sel === '[data-style]' ? [el] : []) };
  hydrate(root);
  assert.equal(el.style['prop:--c1'], '#111');
  assert.equal(el.style['prop:--c2'], '#222');
  assert.equal(el.style.gridColumn, '1/-1');
  assert.equal(el.style.width, '42%');
  assert.equal(el.attrs['data-style'], undefined, '补写后应移除 data-style');
});
