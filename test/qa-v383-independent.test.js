'use strict';

/**
 * QA 独立验证（fresh eyes）——v3.8.3 三项 UI 改进。
 * 与工程师自测不同：本文件把渲染层真实函数体从源码抽取到 vm 沙箱中执行，
 * 用最小 DOM 桩驱动分页 / 图标 / 搜索 / 移动的真实行为，而非仅做静态正则核对。
 * 只读源码、零真实进程、零新增依赖、不触碰工程师实现。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const JS = read('renderer/companion/companion.js');
const CSS = read('renderer/companion/companion.css');
const MAIN_JS = read('main/companion.js');
const IPC_JS = read('main/ipc.js');

const { createExeInfoService, cleanIcon, iconScript } = require('../main/exe-info');
const { createCompanionService } = require('../main/companion');

/** 从源码抽取一个顶层具名函数的完整定义（到行首无缩进的 } 为止）。 */
function extractFn(src, name) {
  const re = new RegExp(`function ${name}\\s*\\([^)]*\\)\\s*\\{[\\s\\S]*?\\n\\}`);
  const m = src.match(re);
  assert.ok(m, `无法从源码抽取函数 ${name}`);
  return m[0];
}

/** 抽取 bindEvents 内 v3.8.3 新增的事件绑定片段（不含后续「点菜单之外收起」）。 */
function extractPagerBindings(src) {
  const s = src.indexOf("$('#page-dots')?.addEventListener('click'");
  const e = src.indexOf('// 点菜单之外的任意位置收起', s);
  assert.ok(s > 0 && e > s, '无法抽取分页事件绑定片段');
  return src.slice(s, e);
}

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const ICON_DATA = `data:image/png;base64,${PNG_BYTES.toString('base64')}`;

/** 构造一个 classList 桩。 */
function makeClassList() {
  const set = new Set();
  return {
    set,
    add: (...c) => c.forEach((x) => set.add(x)),
    remove: (...c) => c.forEach((x) => set.delete(x)),
    toggle: (c, force) => {
      const on = force === undefined ? !set.has(c) : Boolean(force);
      if (on) set.add(c); else set.delete(c);
    },
    contains: (c) => set.has(c)
  };
}

/**
 * 构建渲染层沙箱：注入 48 槽位 state + 最小 DOM 桩，执行真实分页函数体。
 */
function buildPhoneSandbox(overrides = {}) {
  const apps = [];
  const slots = {};
  for (let i = 0; i < 48; i += 1) {
    apps.push({ id: `app${i}`, name: `应用${i}`, color: '#7c9bff', glyph: '▣', kind: 'system' });
    slots[`app${i}`] = i;
  }
  const ctx = {
    PHONE_PAGE_COUNT: 6,
    PHONE_SLOTS_PER_PAGE: 8,
    currentState: { phone: { slotCount: 48, slots, apps, folders: [] } },
    phonePage: 0,
    moveAppId: '',
    searchText: '',
    currentTab: 'phone',
    storeOpen: false,
    activeApp: '',
    escapeHtml: (value) => String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;'),
    hideCtx: () => { ctx.ctxHidden = (ctx.ctxHidden || 0) + 1; },
    renderAll: () => {},
    console
  };
  Object.assign(ctx, overrides);

  const handlers = {};
  const nodes = {};
  const dots = [];
  for (let p = 0; p < 6; p += 1) {
    const inner = { classList: makeClassList() };
    const dot = {
      dataset: { page: String(p) },
      classList: makeClassList(),
      tabIndex: p === 0 ? 0 : -1,
      attrs: {},
      setAttribute(k, v) { this.attrs[k] = v; },
      querySelector(sel) { return sel === 'i' ? inner : null; },
      _inner: inner
    };
    if (p === 0) dot.classList.add('is-active');
    dots.push(dot);
  }
  function makeNode(sel) {
    return {
      _sel: sel,
      classList: makeClassList(),
      innerHTML: '',
      addEventListener(type, h) { handlers[`${sel}|${type}`] = h; },
      querySelectorAll(q) { return sel === '#page-dots' && q === '[data-page]' ? dots : []; },
      querySelector() { return null; },
      setAttribute() {},
      tabIndex: 0
    };
  }
  ctx.$ = (sel) => (nodes[sel] || (nodes[sel] = makeNode(sel)));
  ctx.document = { addEventListener: (type, h) => { handlers[`document|${type}`] = h; } };

  vm.createContext(ctx);
  for (const fn of [
    'phonePageCount', 'phoneSlotsPerPage', 'setPhonePage', 'focusPhoneSlot',
    'renderPageDots', 'safeIconData', 'renderPhone'
  ]) {
    vm.runInContext(extractFn(JS, fn), ctx, { filename: `extracted:${fn}` });
  }
  return { ctx, nodes, handlers, dots };
}

/** 统计 innerHTML 里出现的所有 data-slot 数值。 */
function slotsIn(html) {
  return Array.from(html.matchAll(/data-slot="(\d+)"/g)).map((m) => Number(m[1]));
}

/* ───────────────────── ① 分页真实行为 ───────────────────── */

test('分页①：48 槽位真实渲染为 6 页 × 8 槽，data-slot 是原始 0..47 索引', () => {
  const { ctx, nodes } = buildPhoneSandbox();
  const seen = [];
  for (let page = 0; page < 6; page += 1) {
    ctx.phonePage = page;
    vm.runInContext('renderPhone()', ctx);
    const slots = slotsIn(nodes['#phone-grid'].innerHTML);
    assert.equal(slots.length, 8, `第 ${page + 1} 页应恰有 8 个槽位`);
    assert.deepEqual(slots, Array.from({ length: 8 }, (_, i) => page * 8 + i),
      `第 ${page + 1} 页槽位索引应为 ${page * 8}..${page * 8 + 7}`);
    seen.push(...slots);
  }
  assert.deepEqual(seen, Array.from({ length: 48 }, (_, i) => i), '六页合起来恰好覆盖 0..47 且无重复');
  assert.ok(nodes['#phone-grid'].classList.contains('is-paged'), '网格应带 is-paged 标记');
  assert.equal(vm.runInContext('phonePageCount()', ctx), 6);
  assert.equal(vm.runInContext('phoneSlotsPerPage()', ctx), 8);
});

test('分页②：setPhonePage 越界夹取到 [0,5]，同页不重复渲染且只收起右键菜单', () => {
  const { ctx } = buildPhoneSandbox();
  vm.runInContext('setPhonePage(1)', ctx);
  assert.equal(ctx.phonePage, 1, '正常换页到 1');
  assert.equal(ctx.ctxHidden, 1, '真正换页应收起右键菜单');
  vm.runInContext('setPhonePage(1)', ctx);
  assert.equal(ctx.ctxHidden, 1, '同页不应触发重绘 / 收起');
  vm.runInContext('setPhonePage(99)', ctx);
  assert.equal(ctx.phonePage, 5, '超大页应夹取到 5');
  vm.runInContext('setPhonePage(-5)', ctx);
  assert.equal(ctx.phonePage, 0, '负页应夹取到 0');
  vm.runInContext('setPhonePage("garbage")', ctx);
  assert.equal(ctx.phonePage, 0, '非数字应夹取到 0');
});

test('分页③：三种入口（点击 / 滚轮 / 方向键）都真实调用 setPhonePage，含节流与守卫', () => {
  const { ctx, handlers } = buildPhoneSandbox();
  // 把 bindEvents 里新增的真实绑定片段放进沙箱执行，捕获注册的事件处理器。
  vm.runInContext(extractPagerBindings(JS), ctx, { filename: 'extracted:pager-bindings' });
  assert.ok(handlers['#page-dots|click'], '缺少分页点 click 监听');
  assert.ok(handlers['.phone-grid-wrap|wheel'], '缺少滚轮监听');
  assert.ok(handlers['document|keydown'], '缺少方向键监听');
  assert.ok(handlers['#phone-grid|error'], '缺少图标解码失败兜底监听');

  const ev = (extra) => ({ preventDefault() {}, ...extra });

  // 点击第 3 个分页点
  handlers['#page-dots|click'](ev({ target: { closest: () => ({ dataset: { page: '2' } }) } }));
  assert.equal(ctx.phonePage, 2, '点击 data-page=2 应跳到第 3 页');

  // 滚轮向下 / 向上
  handlers['.phone-grid-wrap|wheel'](ev({ ctrlKey: false, shiftKey: false, deltaY: 120, currentTarget: { scrollHeight: 100, clientHeight: 100 } }));
  assert.equal(ctx.phonePage, 3, '第 3 页继续向下应前进到第 4 页');
  handlers['.phone-grid-wrap|wheel'](ev({ ctrlKey: false, shiftKey: false, deltaY: -120, currentTarget: { scrollHeight: 100, clientHeight: 100 } }));
  assert.equal(ctx.phonePage, 2, '向上应回退一页');

  // 网格可滚动时保留原生滚动，不翻页
  const before = ctx.phonePage;
  handlers['.phone-grid-wrap|wheel'](ev({ ctrlKey: false, shiftKey: false, deltaY: 200, currentTarget: { scrollHeight: 300, clientHeight: 100 } }));
  assert.equal(ctx.phonePage, before, '网格可滚动时不应劫持滚轮');
  handlers['.phone-grid-wrap|wheel'](ev({ ctrlKey: true, shiftKey: false, deltaY: 200, currentTarget: { scrollHeight: 100, clientHeight: 100 } }));
  assert.equal(ctx.phonePage, before, 'Ctrl+滚轮（缩放）不应翻页');

  // ← → 方向键
  handlers['document|keydown'](ev({ key: 'ArrowRight', target: { tagName: 'BODY' } }));
  assert.equal(ctx.phonePage, 3, '→ 应前进一页');
  handlers['document|keydown'](ev({ key: 'ArrowLeft', target: { tagName: 'BODY' } }));
  assert.equal(ctx.phonePage, 2, '← 应后退一页');

  // 输入框 / 移动模式 / 非手机 tab 下方向键不应翻页
  const guard = ctx.phonePage;
  handlers['document|keydown'](ev({ key: 'ArrowRight', target: { tagName: 'INPUT' } }));
  assert.equal(ctx.phonePage, guard, '输入框内方向键不应翻页');
  ctx.moveAppId = 'app5';
  handlers['document|keydown'](ev({ key: 'ArrowRight', target: { tagName: 'BODY' } }));
  assert.equal(ctx.phonePage, guard, '移动模式下方向键不应翻页');
  ctx.moveAppId = '';
  ctx.currentTab = 'bag';
  handlers['document|keydown'](ev({ key: 'ArrowRight', target: { tagName: 'BODY' } }));
  assert.equal(ctx.phonePage, guard, '非手机页签下方向键不应翻页');
});

test('分页④：移动模式下点击翻页不破坏 moveAppId，高亮正确；搜索 is-dim 跨页正确', () => {
  const { ctx, nodes, handlers } = buildPhoneSandbox();
  vm.runInContext(extractPagerBindings(JS), ctx, { filename: 'extracted:pager-bindings' });
  ctx.moveAppId = 'app20'; // 位于第 3 页
  handlers['#page-dots|click']({ target: { closest: () => ({ dataset: { page: '2' } }) } });
  assert.equal(ctx.moveAppId, 'app20', '翻页不得清除移动模式');
  const html = nodes['#phone-grid'].innerHTML;
  assert.match(html, /data-slot="20"[\s\S]*?is-moving/, '第 3 页应渲染被移动应用的高亮');
  assert.match(html, /data-slot="16"[\s\S]*?data-app-id="app16"/, '第 3 页从第 16 号槽位开始');

  // 搜索：换到第 1 页，全部 dim；名字包含关键字的那一个不 dim。
  ctx.moveAppId = '';
  ctx.searchText = '应用0';
  ctx.phonePage = 0;
  vm.runInContext('renderPhone()', ctx);
  const page0 = nodes['#phone-grid'].innerHTML;
  const app0 = page0.match(/<button class="phone-app([^"]*)"[^>]*data-app-id="app0"/);
  assert.ok(app0 && !app0[1].includes('is-dim'), '匹配的应用0 不应被 dim');
  const app1 = page0.match(/<button class="phone-app([^"]*)"[^>]*data-app-id="app1"/);
  assert.ok(app1 && app1[1].includes('is-dim'), '不匹配的应用1 应被 dim');
  // 翻到第 3 页，搜索过滤依然基于全局 searchText 生效（应用16..23 全部不匹配）。
  ctx.phonePage = 2;
  vm.runInContext('renderPhone()', ctx);
  const page2 = nodes['#phone-grid'].innerHTML;
  const dimCount = (page2.match(/phone-app is-dim/g) || []).length;
  assert.equal(dimCount, 8, '第 3 页 8 个不匹配应用应全部 dim');
});

test('分页⑤：focusPhoneSlot 按 slot 自动跳到所在页（0..7→0，8..15→1，16..23→2）', () => {
  const { ctx } = buildPhoneSandbox();
  for (const [slot, expected] of [[0, 0], [7, 0], [8, 1], [15, 1], [16, 2], [23, 2]]) {
    ctx.phonePage = 0;
    vm.runInContext(`focusPhoneSlot(${slot})`, ctx);
    assert.equal(ctx.phonePage, expected, `slot ${slot} 应跳到第 ${expected + 1} 页`);
  }
  ctx.phonePage = 0;
  vm.runInContext('focusPhoneSlot(999)', ctx);
  assert.equal(ctx.phonePage, 0, '越界 slot 不应改变当前页');
});

/* ───────────────────── ② 按钮视觉 ───────────────────── */

test('按钮①：基础样式明显强于旧版（实底渐变 / 描边 / 12.5px / 700 / hover 抬升 / focus-visible），文案与 id 未变', () => {
  const html = read('renderer/companion/companion.html');
  const rule = CSS.match(/\.store-local-add \{[\s\S]*?\n\}/);
  assert.ok(rule, '缺少 .store-local-add 基础规则');
  assert.doesNotMatch(rule[0], /border: 1px dashed/, '不得保留旧的淡虚线边框');
  assert.match(rule[0], /border: 1px solid var\(--pet-primary\)/, '应为主色描边');
  assert.match(rule[0], /background: linear-gradient\(/, '应为主色实底渐变');
  assert.match(rule[0], /font-size: 12\.5px/);
  assert.match(rule[0], /font-weight: 700/);
  assert.match(rule[0], /box-shadow:/, '应有投影强调');
  assert.match(CSS, /\.store-local-add:hover \{[\s\S]*?transform: translateY\(-1px\)/, 'hover 应抬升');
  assert.match(CSS, /\.store-local-add:focus-visible \{[\s\S]*?outline: 2px solid var\(--pet-primary\)/, 'focus-visible 应可见');
  assert.match(html, /id="store-local-add"/, 'id 不得变化（测试依赖）');
  assert.match(html, /从电脑添加软件到桌面（选择 \.exe）/);
});

test('按钮②：六套画风各有覆盖规则，且都给出了可读的前景色（color）', () => {
  const styles = ['cyber', 'guofeng', 'anime', 'pixel', 'minimal', 'vapor'];
  const colorVars = {
    cyber: 'var(--cyber-ink)', guofeng: 'var(--gf-cinnabar)', anime: 'var(--an-ink)',
    pixel: '#0f1a14', minimal: '#fff', vapor: 'var(--vp-ink)'
  };
  for (const s of styles) {
    const sel = `html[data-style="${s}"] .store-local-add`;
    const escaped = sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const m = CSS.match(new RegExp(`${escaped} \\{[\\s\\S]*?\\n\\}`));
    assert.ok(m, `${s} 画风缺少覆盖规则`);
    assert.match(m[0], /background:/, `${s} 画风应覆盖背景`);
    assert.match(m[0], /border/, `${s} 画风应覆盖边框`);
    assert.ok(m[0].includes(`color: ${colorVars[s]}`), `${s} 画风前景色应为 ${colorVars[s]}（可读对比）`);
    assert.ok(CSS.includes(`${sel}:hover {`), `${s} 画风缺少 hover 规则`);
  }
});

/* ───────────────────── ③ 图标链路 ───────────────────── */

test('图标①：icon() 路径单引号转义、只读脚本、Base64/PNG/大小/超时/非 Windows 回落', async () => {
  assert.equal(iconScript("C:\\Apps\\O'Brien\\a.exe").includes("'C:\\Apps\\O''Brien\\a.exe'"), true, '单引号必须翻倍转义');
  const script = iconScript('C:\\Apps\\a.exe');
  assert.match(script, /ExtractAssociatedIcon/, '必须只读关联图标');
  assert.match(script, /-LiteralPath/, '必须用 LiteralPath');
  assert.match(script, /ImageFormat\]::Png/, '必须输出 PNG');
  assert.doesNotMatch(script, /Start-Process|Invoke-Expression|\biex\b|Invoke-Item/, '不得执行 exe 内容');

  const calls = [];
  const svc = createExeInfoService({
    platform: 'win32',
    path: { basename: path.basename, isAbsolute: () => true },
    run: async (cmd, args, timeout) => { calls.push({ cmd, args, timeout }); return { code: 0, stdout: PNG_BYTES.toString('base64') }; }
  });
  assert.equal(await svc.icon('C:\\Apps\\a.exe'), ICON_DATA);
  assert.equal(calls[0].cmd, 'powershell.exe');
  assert.equal(calls[0].timeout, 5000, '超时必须 5s');
  assert.equal(calls[0].args[0], '-NoProfile');

  // 大小上限：真实 PNG 签名但超过 32KB 原始字节 → 回落
  const oversize = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32 * 1024, 0x41)]);
  assert.equal(cleanIcon(oversize.toString('base64')), '', '超 32KB 的 PNG 必须回落');
  assert.equal(cleanIcon(PNG_BYTES.toString('base64')), ICON_DATA, '合法 PNG 应通过');

  // run 抛错 / 非零退出 / 相对路径 / 非 Windows → 一律回落空串
  assert.equal(await createExeInfoService({ platform: 'win32', run: async () => { throw new Error('boom'); } }).icon('C:\\a.exe'), '');
  assert.equal(await createExeInfoService({ platform: 'win32', run: async () => ({ code: 1, stdout: '' }) }).icon('C:\\a.exe'), '');
  assert.equal(await createExeInfoService({ platform: 'win32', path: { basename: path.basename, isAbsolute: () => false }, run: async () => ({ code: 0, stdout: PNG_BYTES.toString('base64') }) }).icon('a.exe'), '', '相对路径必须拒绝');
  assert.equal(await createExeInfoService({ platform: 'linux', run: async () => ({ code: 0, stdout: PNG_BYTES.toString('base64') }) }).icon('C:\\a.exe'), '', '非 Windows 必须回落');
});

test('图标②：iconData 全链路 pick→add→落档→normalize→decorate 有效；坏档/旧档不新增字段', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-icon-chain-'));
  try {
    const svc = createCompanionService({ dir, now: () => 1000 });
    // 模拟 shortcutPick 返回 iconData → shortcutAdd 落档
    const picked = { name: '汽水音乐', target: 'D:\\Apps\\Soda.exe', iconData: ICON_DATA };
    const added = svc.addShortcut({ name: picked.name, target: picked.target, iconData: picked.iconData });
    const slot = added.state.phone.slots['shortcut-soda'] || added.state.phone.slots[Object.keys(added.state.phone.slots).find((k) => k.startsWith('shortcut-'))];
    assert.ok(Number.isInteger(slot) && slot >= 0 && slot < 48, '新增快捷方式槽位应在 0..47');

    // 落盘 + 重启（normalizeState）保留图标
    const disk = JSON.parse(fs.readFileSync(path.join(dir, 'companion.json'), 'utf8'));
    assert.equal(disk.phone.shortcuts[0].iconData, ICON_DATA, 'iconData 必须持久化');
    const reloaded = createCompanionService({ dir, now: () => 1000 });
    const app = reloaded.state().phone.apps.find((a) => a.kind === 'shortcut');
    assert.equal(app.iconData, ICON_DATA, 'normalize→decorate 后 app 应带图标');

    // 旧快捷方式无 iconData：不新增字段，decorate 为空串（渲染层显示字形）
    const legacy = svc.addShortcut({ name: '旧软件', target: 'D:\\Apps\\old.exe' });
    const entry = legacy.state.phone.shortcuts.find((e) => e.name === '旧软件');
    assert.equal(Object.prototype.hasOwnProperty.call(entry, 'iconData'), false, '旧档不得新增 iconData 字段');
    const legacyApp = legacy.state.phone.apps.find((a) => a.id === entry.id);
    assert.equal(legacyApp.iconData, '', '旧档 decorate 应为空串');

    // 渲染层二次校验：safeIconData 挡坏档
    const { ctx, nodes } = buildPhoneSandbox();
    assert.equal(vm.runInContext("safeIconData('data:image/png;base64,<script>')", ctx), '', '坏 data URL 必须被挡');
    assert.equal(vm.runInContext(`safeIconData('${ICON_DATA}')`, ctx), ICON_DATA);

    // 真实 renderPhone：有图标出 <img class=app-icon-img> + has-icon-img，无图标只出字形
    ctx.currentState.phone.apps = [
      { id: 'a', name: '带图标', color: '#fff', glyph: '▣', iconData: ICON_DATA, kind: 'shortcut' },
      { id: 'b', name: '无图标', color: '#fff', glyph: '▣', kind: 'shortcut' }
    ];
    ctx.currentState.phone.slots = { a: 0, b: 1 };
    vm.runInContext('renderPhone()', ctx);
    const html = nodes['#phone-grid'].innerHTML;
    assert.match(html, /<img class="app-icon-img" src="data:image\/png;base64,/, '带图标应用应渲染 <img>');
    assert.match(html, /data-slot="0"[\s\S]*?has-icon-img/, '带图标容器应有 has-icon-img');
    assert.match(html, /data-slot="1"[\s\S]*?app-glyph/, '无图标应用应显示字形');

    // 安全：恶意 iconData 不得进入持久化
    const bad = svc.addShortcut({ name: '坏图标', target: 'D:\\Apps\\bad.exe', iconData: 'javascript:alert(1)' });
    assert.equal(bad.state.phone.shortcuts.find((e) => e.name === '坏图标').iconData, undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('图标③：坏档 <img> 解码失败时真实 error 处理器移除图片并恢复通用字形', () => {
  const { ctx, handlers: h2 } = buildPhoneSandbox();
  vm.runInContext(extractPagerBindings(JS), ctx, { filename: 'extracted:pager-bindings' });
  const onError = h2['#phone-grid|error'];
  assert.ok(onError, '缺少图标 error 兜底处理器');

  const iconClasses = makeClassList();
  iconClasses.add('has-icon-img');
  let removed = false;
  const img = {
    classList: makeClassList(),
    parentElement: { classList: iconClasses },
    remove() { removed = true; }
  };
  img.classList.add('app-icon-img');
  onError({ target: img });
  assert.equal(removed, true, '坏图标 img 应被移除');
  assert.equal(iconClasses.contains('has-icon-img'), false, '容器应移除 has-icon-img 以露出字形');

  // 非图标元素的 error 不应被误处理。
  let otherRemoved = false;
  const other = { classList: makeClassList(), remove() { otherRemoved = true; } };
  other.classList.add('other-img');
  onError({ target: other });
  assert.equal(otherRemoved, false, '非 app-icon-img 的 error 不应被处理');
});

/* ───────────────────── ④ 回归与契约 ───────────────────── */

test('契约①：IPC 通道仍 104、渲染层零 ipcRenderer、零新增 npm 依赖', () => {
  const { IPC } = require('../main/constants');
  assert.equal(Object.values(IPC).length, 109, 'IPC 通道总数应为 109（v5.2.0 按键 HUD 推送 +1）（v4.0.0 新增 2 通道 + v4.1.0 壁纸声音 + v4.2.0 接口调试）');
  assert.doesNotMatch(JS, /ipcRenderer/, '渲染层不得出现 ipcRenderer');
  const pkg = JSON.parse(read('package.json'));
  assert.deepEqual(Object.keys(pkg.dependencies).sort(), ['axios', 'crypto-js', 'three', 'ws'], '不得新增运行时依赖');
  assert.deepEqual(Object.keys(pkg.devDependencies).sort(), ['electron', 'electron-builder'], '不得新增开发依赖');
  assert.match(IPC_JS, /case 'shortcutPick':/);
  assert.match(IPC_JS, /case 'shortcutAdd':/);
});

test('契约②：CSS 花括号平衡（忽略注释与字符串）', () => {
  // 先移除块注释与带转义的字符串字面量，再逐字符统计括号。
  const cleaned = CSS
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/"(?:\\.|[^"\\])*"/g, '""')
    .replace(/'(?:\\.|[^'\\])*'/g, "''");
  let depth = 0;
  let minDepth = 0;
  for (const ch of cleaned) {
    if (ch === '{') depth += 1;
    else if (ch === '}') { depth -= 1; if (depth < minDepth) minDepth = depth; }
  }
  assert.ok(minDepth >= 0, 'CSS 不应出现多余的右括号');
  assert.equal(depth, 0, 'CSS 花括号必须平衡');
});

test('契约③：settings.json 满额 16 个图标的体积估算在可接受范围（<1MB）', () => {
  const perIconBase64 = Math.ceil((32 * 1024) * 4 / 3); // 43691 字符
  const estimate = 16 * perIconBase64;
  assert.ok(estimate < 1024 * 1024, `16 个满额图标约 ${(estimate / 1024).toFixed(0)}KB，应小于 1MB`);
  assert.match(MAIN_JS, /32 \* 1024/);
  const { MAX_ICON_BYTES } = require('../main/exe-info');
  assert.equal(MAX_ICON_BYTES, 32 * 1024);
});
