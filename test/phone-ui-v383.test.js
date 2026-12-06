'use strict';

/**
 * v3.8.3 UI 改进回归：手机桌面真翻页 / 本地添加按钮醒目化 / exe 真实图标。
 * 零新增依赖、零真实进程、零新增 IPC 通道；所有状态写入独立临时目录。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const { createExeInfoService, iconScript, cleanIcon, MAX_ICON_BYTES, ICON_SIZE } = require('../main/exe-info');
const { createCompanionService, normalizeState, sanitizeIconData } = require('../main/companion');

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/** 最小合法 PNG（只需签名即可通过 cleanIcon 的受控校验）。 */
const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const ICON_DATA = `data:image/png;base64,${PNG_BYTES.toString('base64')}`;

test('v3.8.3 UI ①：分页圆点是 3 个可点击 / 可聚焦的 tab，槽位数据模型不变', () => {
  const html = read('renderer/companion/companion.html');
  const js = read('renderer/companion/companion.js');
  const css = read('renderer/companion/companion.css');
  const main = read('main/companion.js');

  const dots = html.match(/<div class="page-dots"[\s\S]*?<\/div>/);
  assert.ok(dots, '未找到分页容器');
  assert.doesNotMatch(dots[0], /aria-hidden/, '可点击分页不得再对辅助技术隐藏');
  assert.match(dots[0], /role="tablist"/);
  assert.match(dots[0], /aria-label="手机桌面分页"/);
  for (let page = 0; page < 3; page += 1) {
    const dot = dots[0].match(new RegExp(`<button[^>]*data-page="${page}"[^>]*>`));
    assert.ok(dot, `缺少第 ${page + 1} 页分页点`);
    assert.match(dot[0], /type="button"/);
    assert.match(dot[0], /role="tab"/);
    assert.match(dot[0], /aria-label="第 \d 页"/);
    assert.match(dot[0], /aria-selected="(?:true|false)"/);
    assert.match(dot[0], /tabindex="(?:0|-1)"/);
  }

  // 视图分页：24 槽位均分 3 页，每页 8 个；只重绘当前页，data-slot 仍是原索引。
  assert.match(js, /const PHONE_PAGE_COUNT = 3;/);
  assert.match(js, /const PHONE_SLOTS_PER_PAGE = 8;/);
  assert.match(js, /function phonePageCount\(\)/);
  assert.match(js, /function phoneSlotsPerPage\(\)/);
  assert.match(js, /function setPhonePage\(page\)/);
  assert.match(js, /function renderPageDots\(\)/);
  assert.match(js, /function focusPhoneSlot\(slot\)/);
  assert.match(js, /const start = phonePage \* per;/);
  assert.match(js, /const end = Math\.min\(start \+ per, s\.phone\.slotCount\);/);
  assert.match(js, /data-slot="\$\{i\}"/);
  assert.match(js, /dot\.setAttribute\('aria-selected', active \? 'true' : 'false'\)/);
  assert.match(js, /dot\.tabIndex = active \? 0 : -1;/);

  // 三种翻页入口：点分页点 / 滚轮 / 左右方向键，共用同一个受控函数。
  assert.match(js, /\$\('#page-dots'\)\?\.addEventListener\('click'/);
  assert.match(js, /setPhonePage\(Number\(dot\.dataset\.page\)\)/);
  assert.match(js, /\$\('\.phone-grid-wrap'\)\?\.addEventListener\('wheel'/);
  assert.match(js, /setPhonePage\(phonePage \+ \(event\.deltaY > 0 \? 1 : -1\)\)/);
  assert.match(js, /event\.key === 'ArrowRight'/);
  assert.match(js, /event\.key === 'ArrowLeft'/);

  // 既有 renderPhone 契约：仍只重绘 #phone-grid，不碰 launcher。
  const fn = js.match(/function renderPhone\(\)[\s\S]*?\n}/);
  assert.ok(fn, '未找到 renderPhone');
  assert.match(fn[0], /grid\.innerHTML = parts\.join\(''\)/);
  assert.doesNotMatch(fn[0], /pvp-launcher/);

  // 槽位数据模型不动：24 个槽位、slot 0..23、移动交换逻辑全部保留。
  assert.match(main, /const PHONE_SLOTS = 24;/);
  assert.match(main, /target < 0 \|\| target >= PHONE_SLOTS/);
  assert.match(css, /\.page-dots button \{[\s\S]*?cursor: pointer;/);
  assert.match(css, /\.phone-grid\.is-paged:only-child/);
});

test('v3.8.3 UI ②：添加本地软件按钮主色实底 + 六套画风覆盖，文案与 id 不变', () => {
  const html = read('renderer/companion/companion.html');
  const css = read('renderer/companion/companion.css');

  assert.match(html, /<button class="store-local-add" id="store-local-add" type="button">＋ 从电脑添加软件到桌面（选择 \.exe）<\/button>/);
  const rule = css.match(/\.store-local-add \{[\s\S]*?\n\}/);
  assert.ok(rule, '未找到 .store-local-add 基础规则');
  assert.doesNotMatch(rule[0], /border: 1px dashed/);
  assert.match(rule[0], /font-size: 12\.5px/);
  assert.match(rule[0], /font-weight: 700/);
  assert.match(rule[0], /border: 1px solid var\(--pet-primary\)/);
  assert.match(css, /\.store-local-add:hover \{[\s\S]*?transform: translateY\(-1px\)/);
  assert.match(css, /\.store-local-add:focus-visible/);

  for (const style of ['cyber', 'guofeng', 'anime', 'pixel', 'minimal', 'vapor']) {
    const selector = `html[data-style="${style}"] .store-local-add`;
    assert.ok(css.includes(`${selector} {`), `${style} 画风缺少按钮覆盖规则`);
    assert.ok(css.includes(`${selector}:hover {`), `${style} 画风缺少 hover 覆盖规则`);
  }
});

test('v3.8.3 UI ③：exe 图标提取只走只读 PowerShell，输出受控 PNG data URL', async () => {
  assert.equal(ICON_SIZE, 64);
  const calls = [];
  const svc = createExeInfoService({
    platform: 'win32',
    path: { basename: path.basename, isAbsolute: () => true },
    run: async (command, args, timeout) => {
      calls.push({ command, args, timeout });
      return { code: 0, stdout: PNG_BYTES.toString('base64') };
    }
  });
  assert.equal(await svc.icon('C:\\Apps\\Soda Music.exe'), ICON_DATA);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, 'powershell.exe');
  assert.equal(calls[0].timeout, 5000);
  assert.match(calls[0].args[3], /ExtractAssociatedIcon/);
  assert.match(calls[0].args[3], /-LiteralPath/);
  assert.match(calls[0].args[3], /Bitmap 64,64/);
  assert.match(calls[0].args[3], /ImageFormat\]::Png/);
  assert.doesNotMatch(calls[0].args[3], /Start-Process|Invoke-Item|& /);
  assert.match(iconScript("C:\\Apps\\O'Brien\\a.exe"), /'C:\\Apps\\O''Brien\\a\.exe'/);

  assert.equal(cleanIcon('not-base64!'), '');
  assert.equal(cleanIcon(Buffer.from('hello world').toString('base64')), '', '非 PNG 数据必须回落');
  assert.equal(cleanIcon(Buffer.alloc(MAX_ICON_BYTES + 1, 0x41).toString('base64')), '', '超限图标必须回落');
  const failed = createExeInfoService({ platform: 'win32', run: async () => ({ code: -1, stdout: '' }) });
  assert.equal(await failed.icon('C:\\Apps\\bad.exe'), '');
  const otherOs = createExeInfoService({ platform: 'linux', run: async () => ({ code: 0, stdout: PNG_BYTES.toString('base64') }) });
  assert.equal(await otherOs.icon('C:\\Apps\\bad.exe'), '', '非 Windows 直接回落通用字形');
});

test('v3.8.3 UI ③：图标随 shortcutPick → shortcutAdd 落档，重启保留，坏数据回落', () => {
  const dir = tmpDir('shortcut-icon-');
  try {
    const svc = createCompanionService({ dir, now: () => 123456 });
    const target = 'D:\\Apps\\Soda Music.exe';
    const added = svc.addShortcut({ id: 'shortcut-soda', name: '汽水音乐', target, iconData: ICON_DATA });
    const app = added.state.phone.apps.find((item) => item.id === 'shortcut-soda');
    assert.equal(app.kind, 'shortcut');
    assert.equal(app.iconData, ICON_DATA);
    assert.equal(added.state.phone.shortcuts[0].iconData, ICON_DATA);

    // 真实落盘 + 重启读取：图标仍在，槽位索引仍是 0..23 的整数。
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'companion.json'), 'utf8'));
    assert.equal(saved.phone.shortcuts[0].iconData, ICON_DATA);
    const reloaded = createCompanionService({ dir, now: () => 123456 });
    const reApp = reloaded.state().phone.apps.find((item) => item.id === 'shortcut-soda');
    assert.equal(reApp.iconData, ICON_DATA);
    assert.ok(Number.isInteger(reloaded.state().phone.slots['shortcut-soda']));

    // 旧快捷方式（无 iconData）继续显示通用字形，不新增字段。
    const legacy = svc.addShortcut({ id: 'shortcut-legacy', name: '旧快捷方式', target: 'D:\\Apps\\old.exe' });
    const legacyApp = legacy.state.phone.apps.find((item) => item.id === 'shortcut-legacy');
    assert.equal(legacyApp.iconData, '');
    const legacyEntry = legacy.state.phone.shortcuts.find((entry) => entry.id === 'shortcut-legacy');
    assert.equal(Object.prototype.hasOwnProperty.call(legacyEntry, 'iconData'), false);

    // 非法 iconData 被主进程拒绝（XSS / 超大 / 非 PNG），不影响添加流程。
    assert.equal(sanitizeIconData('javascript:alert(1)'), '');
    assert.equal(sanitizeIconData(`data:image/svg+xml;base64,${Buffer.from('<svg>').toString('base64')}`), '');
    const bad = svc.addShortcut({ id: 'shortcut-bad', name: '坏图标', target: 'D:\\Apps\\bad.exe', iconData: 'javascript:alert(1)' });
    assert.equal(bad.state.phone.shortcuts.find((entry) => entry.id === 'shortcut-bad').iconData, undefined);

    const normalized = normalizeState({
      phone: {
        shortcuts: [{ id: 'shortcut-x', name: 'X', target: 'D:\\Apps\\x.exe', iconData: 'data:image/png;base64,<script>' }],
        installed: [],
        slots: {}
      }
    });
    assert.equal(normalized.phone.shortcuts[0].iconData, undefined, '坏档图标不得进入 state');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('v3.8.3 UI ③：渲染层用真实图标 + 通用字形兜底，IPC 白名单仍复用旧通道', () => {
  const js = read('renderer/companion/companion.js');
  const css = read('renderer/companion/companion.css');
  const ipc = read('main/ipc.js');

  assert.match(js, /function safeIconData\(value\)/);
  assert.match(js, /class="app-icon-img"/);
  assert.match(js, /<span class="app-glyph">\$\{escapeHtml\(app\.glyph\)\}<\/span>/);
  assert.match(js, /iconData: picked\.iconData \|\| ''/);
  assert.match(js, /img\.classList\.contains\('app-icon-img'\)/);
  assert.match(css, /\.app-icon\.has-icon-img \.app-glyph \{ display: none; \}/);
  assert.match(css, /\.app-icon-img \{[\s\S]*?object-fit: contain; pointer-events: none;/);

  assert.match(ipc, /case 'shortcutPick':[\s\S]*?return \{ canceled: false, name, target, iconData \};/);
  assert.match(ipc, /case 'shortcutAdd': return svc\.addShortcut\(\{ id: p\.id, name: p\.name, target: p\.target, iconData: p\.iconData \}\);/);
  assert.doesNotMatch(js, /ipcRenderer/);
});
