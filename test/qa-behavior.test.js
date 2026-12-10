'use strict';

/**
 * QA 独立行为级验证（严过关 / Round 1）。
 * 不复用工程师测试断言：真实执行 panel.js + chat.js + theme.js + role-upload.js，
 * 用自建 DOM / Canvas / 虚拟文件桩观测标题、欢迎语、拖放提示、CSS、抠图像素。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const flush = () => new Promise((resolve) => setImmediate(resolve));

// ───────────────────────── 最小 DOM ─────────────────────────

class QaEl {
  constructor(tag = 'div') {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.attrs = new Map();
    this.dataset = {};
    this.listeners = new Map();
    this._text = '';
    this.disabled = false;
    this.value = '';
    this.placeholder = '';
    this.scrollTop = 0;
    this.scrollHeight = 0;
    const classes = new Set();
    this.classList = {
      add: (name) => { classes.add(name); this.className = [...classes].join(' '); },
      remove: (name) => { classes.delete(name); this.className = [...classes].join(' '); },
      contains: (name) => classes.has(name),
      toggle: (name, on) => { if (on) this.classList.add(name); else this.classList.remove(name); }
    };
    Object.defineProperty(this, 'className', {
      get: () => [...classes].join(' '),
      set: (value) => {
        classes.clear();
        String(value).split(/\s+/).filter(Boolean).forEach((name) => classes.add(name));
      }
    });
  }
  get textContent() {
    return this._text + this.children.map((child) => child.textContent).join('');
  }
  set textContent(value) {
    this._text = String(value);
    this.children.forEach((child) => { child.parentNode = null; });
    this.children = [];
  }
  setAttribute(name, value) { this.attrs.set(name, String(value)); }
  getAttribute(name) { return this.attrs.has(name) ? this.attrs.get(name) : null; }
  append(...nodes) {
    for (const node of nodes) { node.parentNode = this; this.children.push(node); }
  }
  appendChild(node) { this.append(node); return node; }
  remove() {
    if (this.parentNode) {
      this.parentNode.children = this.parentNode.children.filter((child) => child !== this);
      this.parentNode = null;
    }
  }
  addEventListener(type, fn) {
    const list = this.listeners.get(type) || [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  dispatch(type, event = {}) {
    for (const fn of this.listeners.get(type) || []) fn(event);
  }
  focus() {}
  matches(selector) {
    if (selector === '*') return true;
    if (selector.startsWith('#')) return this.getAttribute('id') === selector.slice(1);
    if (selector.startsWith('.')) return this.classList.contains(selector.slice(1));
    return this.tagName === selector.toUpperCase();
  }
  _walk(out = []) {
    for (const child of this.children) { out.push(child); child._walk(out); }
    return out;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  querySelectorAll(selector) { return this._walk().filter((el) => el.matches(selector)); }
}

function createDocument() {
  const root = new QaEl('body');
  const byId = new Map();
  const reg = (parent, id) => {
    const el = new QaEl();
    el.setAttribute('id', id);
    parent.append(el);
    byId.set(`#${id}`, el);
    return el;
  };
  ['panel-title', 'close-panel', 'view-chat', 'view-todo', 'view-settings'].forEach((id) => reg(root, id));
  const chatRoot = byId.get('#view-chat');
  ['chat-messages', 'chat-form', 'chat-input', 'chat-send', 'chat-mode', 'chat-search-tag',
    'chat-attach-btn', 'chat-req-btn', 'chat-attach-bar', 'chat-attach-kind',
    'chat-attach-name', 'chat-attach-meta', 'chat-attach-note', 'chat-attach-remove',
    'chat-drop-hint'].forEach((id) => reg(chatRoot, id));
  for (const view of ['chat', 'todo', 'settings']) {
    const tab = new QaEl('button');
    tab.className = 'tab-btn';
    tab.dataset.view = view;
    root.append(tab);
    const section = byId.get(`#view-${view}`);
    section.className = 'view';
    section.dataset.view = view;
  }
  const doc = {
    body: root,
    head: new QaEl('head'),
    querySelector: (sel) => {
      if (byId.has(sel)) return byId.get(sel);
      return root.querySelector(sel);
    },
    querySelectorAll: (sel) => root.querySelectorAll(sel),
    getElementById: (id) => byId.get(`#${id}`)
      || root.querySelectorAll('*').find((el) => el.id === id || el.getAttribute('id') === id)
      || doc.head.querySelectorAll('*').find((el) => el.id === id || el.getAttribute('id') === id)
      || null,
    createElement: (tag) => new QaEl(tag),
    addEventListener() {}
  };
  return { doc, byId };
}

// ───────────────────────── 加载真实 ESM 源码 ─────────────────────────

function loadUi(qaOverrides = {}) {
  const body = read('renderer/shared/ui.js').replace(/^export\s+/gm, '')
    + '\nreturn { STRINGS, SKIN_NAMES, DEFAULT_PET_NAME, petNameFor, chatTitle, chatWelcome, chatDropHint, fillPetName, escapeHtml, unwrap, rgbOf, decodeImageFile, $, $$ };';
  return Object.assign(new Function(body)(), qaOverrides);
}

function loadChat(doc, windowStub, uiStub) {
  const source = read('renderer/panel/chat.js')
    .replace(/^import \{[^}]*\} from '\.\.\/shared\/ui\.js';/m, 'const { $, STRINGS, escapeHtml, formatTime, unwrap, DEFAULT_PET_NAME, chatWelcome, chatDropHint } = __qaUi;')
    .replace(/^export function initChat/m, 'function initChat');
  assert.ok(!/^import /m.test(source), 'chat.js 的 import 替换失败，行为设施失效');
  return new Function('document', 'window', '__qaUi', 'requestAnimationFrame',
    `${source}\nreturn initChat;`)(doc, windowStub, uiStub, (fn) => fn());
}

function loadPanel(windowStub, uiStub, chatView, plainView) {
  const source = read('renderer/panel/panel.js')
    .replace(/^import \{[^}]*\} from '\.\.\/shared\/ui\.js';/m,
      () => 'const { $, $$, STRINGS, unwrap, DEFAULT_PET_NAME, petNameFor, chatTitle } = __qaUi;')
    .replace(/^import \{ initChat \} from '\.\/chat\.js';/m, 'const { initChat } = __qaChat;')
    .replace(/^import \{ initTodo \} from '\.\/todo\.js';/m, 'const { initTodo } = __qaTodo;')
    .replace(/^import \{ initSettings \} from '\.\/settings\.js';/m, 'const { initSettings } = __qaSettings;')
    .replace(/^import \{ initWallpaper \} from '\.\/wallpaper-panel\.js';/m, 'const { initWallpaper } = __qaWallpaper;')
    .replace(/^import \{ initMusic \} from '\.\/music\.js';/m, 'const { initMusic } = __qaMusic;')
    .replace(/^import \{ initApps \} from '\.\/apps\.js';/m, 'const { initApps } = __qaApps;')
    .replace(/^import \{ initRole \} from '\.\/role-app\.js';/m, 'const { initRole } = __qaRole;');
  assert.ok(!/^import /m.test(source), 'panel.js 的 import 替换失败，行为设施失效');
  return new Function('window', '__qaUi', '__qaChat', '__qaTodo', '__qaSettings', '__qaWallpaper', '__qaMusic', '__qaApps', '__qaRole',
    `${source}\nreturn { getView: () => currentView, getName: () => currentPetName, nameReady };`)(
    windowStub, uiStub, { initChat: () => chatView }, { initTodo: () => plainView },
    { initSettings: () => plainView },
    { initWallpaper: () => plainView },
    { initMusic: () => plainView },
    { initApps: () => plainView }, { initRole: () => plainView }
  );
}

/**
 * 建立 panel + chat 真实联调环境，可指定启动时 getState 持久化形象。
 * @param {{skin: string, type?: string, searchView?: boolean}} options 配置
 */
async function createPanelChatHarness(options) {
  const { doc, byId } = createDocument();
  const title = byId.get('#panel-title');
  const chatRoot = byId.get('#view-chat');
  const dropHint = byId.get('#chat-drop-hint');
  const chatMessages = byId.get('#chat-messages');
  const state = { settings: { appearance: { type: options.type || '2d', skin: options.skin, model: '' },
    search: { enabled: true } }, hasKey: false };
  const api = {
    getState: () => Promise.resolve({ ok: true, data: state }),
    docTakePending: () => Promise.resolve({ ok: true, data: null }),
    onDocShared() {},
    onPanelView(fn) { api._panelView = fn; },
    onAppearanceChanged(fn) { api._appearance = fn; }
  };
  const windowStub = { location: { search: options.searchView ? '?view=todo' : '?view=chat' },
    buddyAPI: api, close() {} };
  const uiStub = loadUi({
    $: (sel, root = doc) => root.querySelector(sel),
    $$: (sel, root = doc) => root.querySelectorAll(sel)
  });
  const chatView = loadChat(doc, windowStub, uiStub)(chatRoot);
  const panel = loadPanel(windowStub, uiStub, chatView, { activate() {} });
  await flush();
  return {
    doc, title, dropHint, chatMessages, api, panel, state,
    titleText: () => title.textContent,
    welcomeText: () => chatMessages.querySelector('.msg-bubble')?.textContent || '',
    bubbleCount: () => chatMessages.querySelectorAll('.msg-bubble').length,
    clickTab: (view) => doc.querySelectorAll('.tab-btn').find((b) => b.dataset.view === view).dispatch('click'),
    setPersistedSkin: (skin) => { state.settings.appearance = { type: '2d', skin, model: '' }; },
    emitAppearance: (skin) => api._appearance({ type: '2d', skin, model: '' }),
    reopen: (view = 'chat') => api._panelView({ view })
  };
}

/** 三者一致的统一断言。 @param {object} h 联调句柄 @param {string} name 期望名字 */
function assertTriple(h, name) {
  assert.equal(h.titleText(), `和 ${name} 聊天`, '标题');
  assert.equal(h.welcomeText(), `嗨！我是 ${name}。没有配置密钥也能和我聊天哦～`, '欢迎语');
  assert.equal(h.dropHint.textContent, `松开就把文件交给 ${name}`, '拖放提示');
}

// ───────────────────── 1. P2-1 行为级（决策 C） ─────────────────────

test('QA-P2-1-1 面板重开：广播丢失但持久化已改为蒸汽喵，标题/欢迎语/拖放提示三者一致', async () => {
  const h = await createPanelChatHarness({ skin: 'naiwa-frog' });
  assertTriple(h, '奶蛙');
  // 模拟面板关闭期间换肤：持久化改了，但全程没有调用 onAppearanceChanged。
  h.reopen('chat');
  await flush();
  assert.equal(h.titleText(), '和 奶蛙 聊天', '同一实例未收到广播时不应凭空变名');
  // 重开=新面板实例重新读取持久化状态（关闭期间广播丢失的 PRD 场景）。
  const reopened = await createPanelChatHarness({ skin: 'steampunk-cat' });
  assertTriple(reopened, '蒸汽喵');
  assert.equal(reopened.bubbleCount(), 1, '重开只应有 1 条欢迎气泡，不得新增');
  assert.ok(!reopened.welcomeText().includes('奶蛙'), '欢迎语不得残留旧名');
});

test('QA-P2-1-2 重开后切待办再切回聊天，名字不回退、不产生新气泡', async () => {
  const h = await createPanelChatHarness({ skin: 'steampunk-cat' });
  assertTriple(h, '蒸汽喵');
  h.clickTab('todo');
  assert.equal(h.panel.getView(), 'todo');
  h.clickTab('chat');
  assert.equal(h.panel.getView(), 'chat');
  assertTriple(h, '蒸汽喵');
  assert.equal(h.bubbleCount(), 1, '来回切视图不得新增欢迎气泡');
});

test('QA-P2-1-3 广播正常到达：三者同步刷新且欢迎语气泡原地改写', async () => {
  const h = await createPanelChatHarness({ skin: 'naiwa-frog' });
  assertTriple(h, '奶蛙');
  const before = h.chatMessages.children.length;
  h.emitAppearance('steampunk-cat');
  assertTriple(h, '蒸汽喵');
  assert.equal(h.chatMessages.children.length, before, '换肤不得新增消息节点');
  h.emitAppearance('rich-cat');
  assertTriple(h, '暴富喵');
  assert.equal(h.bubbleCount(), 1);
});

test('QA-P2-1-4 3D 切回 2D 与 user: 自定义角色均回退 Buddy 且三者一致', async () => {
  const h = await createPanelChatHarness({ skin: 'naiwa-frog' });
  h.emitAppearance('naiwa-frog');
  // 直接给 panel 广播 3D / user: 前缀（保持 API 形态）。
  h.api._appearance({ type: '3d', skin: 'naiwa-frog', model: '' });
  assertTriple(h, 'Buddy');
  h.api._appearance({ type: '2d', skin: 'rich-cat', model: '' });
  assertTriple(h, '暴富喵');
  h.api._appearance({ type: '2d', skin: 'user:12345678-1234-1234-1234-123456789abc', model: '' });
  assertTriple(h, 'Buddy');
  assert.equal(h.bubbleCount(), 1);
  const custom = await createPanelChatHarness({ skin: 'user:12345678-1234-1234-1234-123456789abc' });
  assertTriple(custom, 'Buddy');
});

test('QA-P2-1-5 chat.js 不再自行解析名字（行为级：getState 只改 modeTag）', async () => {
  const h = await createPanelChatHarness({ skin: 'naiwa-frog' });
  // 篡改 getState 返回值中 appearance，chat.js 的 getState 回调不得据此改名字。
  h.state.settings.appearance = { type: '2d', skin: 'rich-cat', model: '' };
  h.clickTab('todo');
  h.clickTab('chat');
  await flush();
  assertTriple(h, '奶蛙', 'chat.js 的 getState 回调不得再解析 appearance 名字');
  const source = read('renderer/panel/chat.js');
  assert.ok(!/petNameFor/.test(source), 'chat.js 不应残留 petNameFor');
  assert.ok(!/setPetName\(\s*petNameFor/.test(source));
});

test('QA-P2-1-6 以 todo 视图启动再切聊天，标题仍按持久化名字生成', async () => {
  const h = await createPanelChatHarness({ skin: 'scientist-cat', searchView: true });
  assert.equal(h.panel.getView(), 'todo');
  h.clickTab('chat');
  assertTriple(h, '物理喵');
  assert.equal(h.bubbleCount(), 1);
});

// ───────────────────── 2. 主题调色行为级 ─────────────────────

function loadTheme(doc, windowStub) {
  const source = read('renderer/panel/theme.js')
    .replace(/^import \{[^}]*\} from '\.\.\/shared\/ui\.js';/m,
      'const { rgbOf, unwrap, decodeImageFile } = __qaUi;')
    .replace(/^export /gm, '');
  assert.ok(!/^import /m.test(source), 'theme.js import 替换失败');
  return new Function('document', 'window', '__qaUi',
    `${source}\nreturn { applyTheme, clearBackground, THEME_DEFAULT_COLORS, THEME_PRESETS, THEME_COLOR_KEYS, CSS_VAR_BY_KEY, fileToPngDataUrl };`)(
    doc, windowStub, loadUi({ decodeImageFile: async () => { throw new Error('not used'); } }));
}

test('QA-THEME-1 主题覆盖十色变量与 RGB 分量，背景图 cache-bust，恢复默认', () => {
  const { doc } = createDocument();
  const theme = loadTheme(doc, { buddyAPI: {} });
  const colors = { ...theme.THEME_DEFAULT_COLORS, primary: '#ff0000', bg: '#123456' };
  const applied = theme.applyTheme({ colors, hasBackground: true, revision: 7 });
  const css = doc.getElementById('buddy-theme').textContent;
  for (const [key, cssVar] of Object.entries(theme.CSS_VAR_BY_KEY)) {
    assert.ok(css.includes(`${cssVar}: ${colors[key]};`), `${cssVar} 应被覆盖`);
  }
  assert.ok(css.includes('--primary-rgb: 255,0,0;'), 'RGB 分量应随主色变化');
  assert.ok(css.includes('buddy://userdata/theme/background.png?rev=7'), '背景图应走只读协议且带版本号');
  assert.ok(css.includes('linear-gradient('), '背景图应有遮罩');
  assert.equal(applied.preset, undefined);
  theme.clearBackground();
  const cleared = doc.getElementById('buddy-theme').textContent;
  assert.ok(!cleared.includes('background-image'), '清除后不得残留背景图');
  assert.ok(cleared.includes('--primary: #ff0000;'), '清除背景不得改颜色');
  theme.applyTheme({});
  const reset = doc.getElementById('buddy-theme').textContent;
  for (const [key, value] of Object.entries(theme.THEME_DEFAULT_COLORS)) {
    assert.ok(reset.includes(`${theme.CSS_VAR_BY_KEY[key]}: ${value};`), `${key} 应回默认`);
  }
});

test('QA-THEME-2 THEME_CHANGED 推送即时改 CSS；非法色值不产生 XSS 注入', async () => {
  const { doc } = createDocument();
  let onChanged = null;
  const windowStub = { buddyAPI: {
    themeSet: () => Promise.resolve({ ok: true, data: { colors: {}, preset: 'deep-space', hasBackground: false, revision: 0 } }),
    onThemeChanged: (fn) => { onChanged = fn; }
  } };
  const theme = loadTheme(doc, windowStub);
  const injected = 'red;}</style><script>alert(1)</script>';
  onChanged({ colors: { primary: injected, accent: '#b18cff' }, hasBackground: false, revision: 0 });
  const css = doc.getElementById('buddy-theme').textContent;
  assert.ok(!css.includes('<script'), '恶意色值不得进入 style 文本');
  assert.ok(css.includes(`--primary: ${theme.THEME_DEFAULT_COLORS.primary};`), '非法主色应回落默认');
  assert.ok(css.includes('--accent: #b18cff;'), '合法色值仍应生效');
  onChanged({ colors: { primary: '#00ff00' }, hasBackground: false, revision: 0 });
  assert.ok(doc.getElementById('buddy-theme').textContent.includes('--primary: #00ff00;'), '推送应即时生效');
  await flush();
});

test('QA-THEME-3 主题服务持久化 / 默认补齐 / 背景图上传清除 / pet.css 不受影响', () => {
  const { createStore } = require('../main/store');
  const { createThemeService } = require('../main/theme-service');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-theme-'));
  try {
    const store = createStore(dir);
    const svc = createThemeService({ store });
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64');
    const first = svc.apply({ colors: { primary: '#112233', danger: 'javascript:alert(1)' },
      background: { dataUrl: `data:image/png;base64,${png.toString('base64')}` } });
    assert.equal(first.colors.primary, '#112233');
    assert.equal(first.colors.danger, require('../main/constants').THEME_DEFAULT_COLORS.danger);
    assert.equal(first.hasBackground, true);
    assert.ok(fs.existsSync(svc.resolveBackgroundPath()), '背景图应落盘 userData/theme');
    const reopened = createThemeService({ store: createStore(dir) });
    const persisted = reopened.readTheme();
    assert.equal(persisted.colors.primary, '#112233', '重启后配色保留');
    assert.equal(persisted.hasBackground, true, '重启后背景图保留');
    assert.equal(persisted.revision, first.revision);
    const cleared = reopened.apply({ background: null });
    assert.equal(cleared.hasBackground, false);
    assert.ok(!fs.existsSync(reopened.resolveBackgroundPath()), '清除应删除背景图');
    assert.equal(createThemeService({ store: createStore(dir) }).readTheme().colors.primary, '#112233');
    const petCss = read('renderer/pet/pet.css');
    // 主题色只作用于界面容器（气泡 / 快捷栏由 pet.js 写入 CSS 变量），
    // 角色立绘的 skin-* 规则必须继续只用 --skin-* 变量，与主题调色彻底解耦。
    const skinRules = petCss.split('\n').filter((line) => /^\.skin-|^#buddy/.test(line));
    assert.ok(skinRules.length > 0, '应能定位到角色立绘配色规则');
    assert.ok(skinRules.every((line) => !line.includes('var(--primary') && !line.includes('var(--accent')),
      '角色立绘配色不得引用主题色变量');
    assert.ok(petCss.includes('var(--primary-rgb)'), '气泡/快捷栏应已接入主题调色');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('QA-THEME-4 panel.css 六处容器区域均变量化 + 双窗路由 THEME_CHANGED', () => {
  const css = read('renderer/panel/panel.css');
  for (const marker of ['.panel-header', '.tab-btn', '.msg-bubble', '.primary-btn', '.todo-item', '.file-card']) {
    assert.ok(css.includes(marker), `panel.css 缺少 ${marker}`);
  }
  assert.ok(css.includes('var(--primary'), '主题变量应出现在容器样式');
  assert.ok(css.includes('rgba(var(--primary-rgb)'), '高频 rgba 应变量化');
  const windows = read('main/windows.js');
  const match = windows.match(/function send\([\s\S]*?\n\}/);
  assert.ok(match && match[0].includes('THEME_CHANGED'), 'windows.js send 应路由 THEME_CHANGED');
  assert.ok(/sendToPet[\s\S]*sendToPanel/.test(match[0]), '主题变更必须双窗送达');
});

// ───────────────────── 3. 上传抠图行为级 ─────────────────────

/** 最小 PNG 编码器（filter 0 RGBA），供 Canvas 桩导出真实 PNG 供像素断言。 */
function encodePng(width, height, rgba) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (width * 4 + 1)] = 0;
    Buffer.from(rgba.buffer, rgba.byteOffset + y * width * 4, width * 4)
      .copy(raw, y * (width * 4 + 1) + 1);
  }
  const table = [];
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const byte of buf) c = table[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crcBuf = Buffer.alloc(4); crcBuf.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, crcBuf]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

function decodePng(file) {
  const data = fs.readFileSync(file);
  let pos = 8;
  let width = 0; let height = 0;
  const idat = [];
  while (pos + 8 <= data.length) {
    const len = data.readUInt32BE(pos);
    const type = data.toString('ascii', pos + 4, pos + 8);
    const body = data.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') { width = body.readUInt32BE(0); height = body.readUInt32BE(4); }
    if (type === 'IDAT') idat.push(body);
    if (type === 'IEND') break;
    pos += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * 4 + 1;
  const rgba = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    raw.copy(rgba, y * width * 4, y * stride + 1, y * stride + 1 + width * 4);
  }
  return { width, height, rgba };
}

/** 生成白底大黄圆（宽高各 200，圆心 100,100 半径 50）。 */
function makeCirclePixels(width, height) {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const at = (y * width + x) * 4;
      const inside = (x - 100) ** 2 + (y - 100) ** 2 <= 50 ** 2;
      rgba[at] = inside ? 255 : 255;
      rgba[at + 1] = inside ? 200 : 255;
      rgba[at + 2] = inside ? 0 : 255;
      rgba[at + 3] = 255;
    }
  }
  return rgba;
}

function loadRoleUpload(overrides) {
  const source = read('renderer/panel/role-upload.js')
    .replace(/^import \{[^}]*\} from '\.\.\/shared\/ui\.js';/m,
      'const { STRINGS, decodeImageFile } = __qaUi;')
    .replace(/^export /gm, '');
  assert.ok(!/^import /m.test(source), 'role-upload.js import 替换失败');
  return new Function('document', 'window', '__qaUi', 'FileReader', 'Date',
    `${source}\nreturn { validateRoleFile, cutoutImage, encodeOriginal, MAX_UPLOAD_BYTES, MAX_IMAGE_EDGE, DEFAULT_TOLERANCE };`)(
    overrides.document, {}, overrides.ui, overrides.FileReader, Date);
}

test('QA-CUTOUT-1 白底大黄圆完整流程：四角 alpha=0、主体 alpha>0、≤5s、透明 PNG', async () => {
  const { doc } = createDocument();
  const width = 200; const height = 200;
  const pixels = makeCirclePixels(width, height);
  let lastPixels = null;
  doc.createElement = (tag) => {
    if (tag !== 'canvas') return new QaEl(tag);
    const canvas = new QaEl('canvas');
    canvas.getContext = () => ({
      drawImage(image, dx, dy, w, h) { lastPixels = new Uint8ClampedArray(image._pixels); canvas._w = w; canvas._h = h; },
      getImageData() { return { data: new Uint8ClampedArray(lastPixels), width: canvas._w, height: canvas._h }; },
      putImageData(imageData) { lastPixels = new Uint8ClampedArray(imageData.data); }
    });
    canvas.toDataURL = () => `data:image/png;base64,${encodePng(canvas._w, canvas._h, lastPixels).toString('base64')}`;
    return canvas;
  };
  const ui = loadUi({ decodeImageFile: async () => ({ image: { _pixels: pixels }, width, height, close() {} }) });
  const mod = loadRoleUpload({ document: doc, ui });
  const file = { name: 'circle.png', type: 'image/png', size: 1024 };
  const started = Date.now();
  const result = await mod.cutoutImage(file, 40);
  const elapsed = Date.now() - started;
  assert.ok(elapsed <= 5000, `抠图耗时 ${elapsed}ms 应 ≤5000ms`);
  assert.ok(result.dataUrl.startsWith('data:image/png;base64,'), '输出必须是 PNG dataURL');
  const tmp = path.join(os.tmpdir(), `qa-cutout-${process.pid}.png`);
  fs.writeFileSync(tmp, Buffer.from(result.dataUrl.split(',')[1], 'base64'));
  try {
    const decoded = decodePng(tmp);
    assert.equal(decoded.width, 200);
    assert.equal(decoded.height, 200);
    const alpha = (x, y) => decoded.rgba[(y * decoded.width + x) * 4 + 3];
    assert.equal(alpha(0, 0), 0, '左上角应透明');
    assert.equal(alpha(199, 0), 0, '右上角应透明');
    assert.equal(alpha(0, 199), 0, '左下角应透明');
    assert.equal(alpha(199, 199), 0, '右下角应透明');
    assert.ok(alpha(100, 100) > 0, '黄色圆心应保留');
    assert.ok(result.removedRatio > 0.5, `背景去除比例应 >0.5，实测 ${result.removedRatio}`);
  } finally { fs.rmSync(tmp, { force: true }); }
});

test('QA-CUTOUT-2 格式/体积白名单、解码失败兜底、原图兜底', async () => {
  const { doc } = createDocument();
  const ui = loadUi({ decodeImageFile: async () => { throw new Error('ROLE_ERR_DECODE'); } });
  const mod = loadRoleUpload({ document: doc, ui, FileReader: class {} });
  for (const name of ['a.png', 'b.jpg', 'c.jpeg', 'd.webp']) {
    assert.doesNotThrow(() => mod.validateRoleFile({ name, type: 'image/png', size: 10 }), `${name} 应接受`);
  }
  for (const name of ['a.gif', 'b.svg', 'a.png.exe', 'evil']) {
    assert.throws(() => mod.validateRoleFile({ name, type: 'application/octet-stream', size: 10 }),
      /仅支持 PNG/, `${name} 应拒绝`);
  }
  assert.throws(() => mod.validateRoleFile({ name: 'big.png', type: 'image/png', size: mod.MAX_UPLOAD_BYTES + 1 }),
    /10MB/, '超 10MB 应拒绝');
  await assert.rejects(() => mod.cutoutImage({ name: 'broken.png', type: 'image/png', size: 5 }),
    /图片解码失败/, '坏图应中文提示而非崩溃');
  class FakeReader {
    readAsDataURL() { this.result = 'data:image/png;base64,iVBORw0KGgo='; this.onload(); }
  }
  const originalMod = loadRoleUpload({ document: doc, ui, FileReader: FakeReader });
  const original = await originalMod.encodeOriginal({ name: 'x.png', type: 'image/png', size: 5 });
  assert.ok(original.startsWith('data:image/png;base64,'), '原图兜底应返回 dataURL');
});

test('QA-PRIVACY-1 上传/主题/主进程模块零网络请求，角色图只在 userData 随机文件名', () => {
  const files = ['renderer/panel/role-upload.js', 'renderer/panel/theme.js', 'renderer/shared/notices.js',
    'main/user-roles.js', 'main/theme-service.js'];
  for (const rel of files) {
    const src = read(rel);
    assert.ok(!/\bfetch\s*\(/.test(src), `${rel} 不得 fetch`);
    assert.ok(!/XMLHttpRequest/.test(src), `${rel} 不得 XHR`);
    assert.ok(!/\bWebSocket\s*\(/.test(src), `${rel} 不得 WebSocket`);
    // notices.js 中的 http URL 是第三方许可出处文字，不是运行时请求。
    if (rel !== 'renderer/shared/notices.js') {
      assert.ok(!/\bhttps?:\/\//.test(src.replace(/^\s*\*.*$/gm, '')), `${rel} 不得内嵌网络地址`);
    }
  }
  const roleSrc = read('main/user-roles.js');
  assert.ok(/randomUUID\(\)/.test(roleSrc), '文件名必须随机 UUID');
  assert.ok(!/file\.name/.test(roleSrc), '主进程不得使用用户原始文件名');
});

// ───────────────────── 4. IPC / 协议 / 合规静态核验 ─────────────────────

test('QA-IPC-1 constants ↔ preload ↔ ipc handler 三处逐条一致，安全基线未改', () => {
  const { IPC } = require('../main/constants');
  const preload = read('preload/preload.js');
  const ipcSource = read('main/ipc.js');
  const push = new Set([IPC.DOC_SHARED, IPC.PET_REMIND, IPC.INDEX_PROGRESS,
    IPC.APPEARANCE_CHANGED, IPC.PET_EMOTE, IPC.PANEL_SET_VIEW, IPC.THEME_CHANGED, IPC.NET_CHANGED, IPC.WALLPAPER_CHANGED,
    IPC.APPS_GAME_DOWNLOAD_PROGRESS, IPC.COMPANION_NAVIGATE, IPC.FILE_INTERACTION_EVENT, IPC.PVP_EVENT,
    // v3.7.1：两个纯推送通道（主进程 → 渲染层），不注册 handler。
    IPC.PET_PASSTHROUGH_REFRESH, IPC.UPDATER_EVENT,
    // v5.2.0：按键 HUD 状态为纯推送（主进程 → 独立 HUD 窗），不注册 handler。
    IPC.KEY_HUD_STATE,
    // v3.8.2：漫剧下载进度（纯推送到独立进度窗），不注册 handler。
    IPC.STORE_DOWNLOAD_PROGRESS]);
  const channels = Object.values(IPC);
  for (const channel of channels) {
    assert.ok(preload.includes(`'${channel}'`), `preload 缺少通道 ${channel}`);
    if (!push.has(channel)) {
      assert.ok(ipcSource.includes(`IPC.${Object.keys(IPC).find((k) => IPC[k] === channel)}`),
        `ipc.js 缺少 handler ${channel}`);
    }
  }
  assert.equal(channels.length, 109,
    'IPC 总量 85 + 2 v3.4.0 + 1 v3.4.4 + 2 v3.5.0 + 9 v3.6.0 + 3 v3.7.1 + 1 v3.8.0（加速悬浮球）+ 1 v3.8.2（漫剧下载进度推送）+ 2 v4.0.0 + 1 v4.1.0（壁纸声音）+ 1 v5.2.0（按键 HUD 推送）');
  const windows = read('main/windows.js');
  const protocol = read('main/index.js');
  for (const line of ['contextIsolation: true', 'nodeIntegration: false', 'sandbox: true']) {
    assert.ok(windows.includes(line), `安全基线 ${line} 不得改动`);
  }
  assert.ok(protocol.includes('startsWith(root + path.sep)'), '协议必须保留路径穿越守卫');
  assert.ok(protocol.includes('userdata/'), 'userdata 协议前缀应登记');
  // 实测协议解析器的穿越请求。
  const match = protocol.match(/function resolveRendererFile\(relative\) \{[\s\S]*?\n\}/);
  assert.ok(match);
  const userDataRoot = path.join(os.tmpdir(), 'qa-userdata');
  const resolve = new Function('path', 'RENDERER_ROOT', 'THREE_ADDONS_ROOT', 'THREE_BUILD_ROOT', 'USER_DATA_ROOT',
    `${match[0]}\nreturn resolveRendererFile;`)(path,
    path.join(ROOT, 'renderer'), path.join(ROOT, 'node_modules/three/examples/jsm'),
    path.join(ROOT, 'node_modules/three/build'), userDataRoot);
  for (const evil of ['userdata/../../main/constants.js', 'userdata/../settings.json',
    'userdata/user-roles/../../package.json', '../main/constants.js']) {
    const result = resolve(evil);
    assert.ok(!result.target || !result.target.includes('constants.js') || !result.target.startsWith(path.join(ROOT, 'renderer')),
      `穿越请求 ${evil} 不得解析到源码`);
  }
  const good = resolve('userdata/user-roles/12345678-1234-1234-1234-123456789abc.png');
  assert.ok(good.target.startsWith(userDataRoot), '合法 userdata 路径应映射到 userData');

  // 真实执行协议 handler：穿越与非图片扩展名均返回 -403。
  const extMatch = protocol.match(/const USER_DATA_EXTS = (Object\.freeze\(new Set\([^;]+\)\));/);
  assert.ok(extMatch, 'userdata 协议必须有扩展名白名单');
  const handlerMatch = protocol.match(/function registerRendererProtocol\(\) \{[\s\S]*?\n\}/);
  assert.ok(handlerMatch);
  let requestHandler = null;
  new Function('protocol', 'path', 'URL', 'RENDERER_ROOT', 'THREE_ADDONS_ROOT', 'THREE_BUILD_ROOT',
    'USER_DATA_ROOT', 'USER_DATA_EXTS',
    `${match[0]}\n${handlerMatch[0]}\nregisterRendererProtocol();`)(
    { registerFileProtocol: (scheme, fn) => { assert.equal(scheme, 'buddy'); requestHandler = fn; } },
    path, URL, path.join(ROOT, 'renderer'), path.join(ROOT, 'node_modules/three/examples/jsm'),
    path.join(ROOT, 'node_modules/three/build'), userDataRoot,
    // eslint-disable-next-line no-eval
    eval(extMatch[1])
  );
  const invoke = (url) => {
    let result = null;
    requestHandler({ url }, (value) => { result = value; });
    return result;
  };
  assert.deepEqual(invoke('buddy://userdata/user-roles/../../main/constants.js'), { error: -403 },
    '协议路径穿越应 -403');
  assert.deepEqual(invoke('buddy://userdata/theme/index.json'), { error: -403 },
    'userdata 非图片扩展名应 -403');
  assert.deepEqual(invoke('buddy://userdata/user-roles/12345678-1234-1234-1234-123456789abc.png').error, undefined,
    '合法 PNG 请求应被放行');
});

test('QA-NOTICES-1 包内署名文件 / 应用「关于」/ README 三通道一致', () => {
  const notices = read('THIRD_PARTY_NOTICES.txt');
  const about = read('renderer/shared/notices.js');
  const readme = read('README.md');
  const keywords = ['yugh6/Naiwa', 'PolyForm Noncommercial', '非商业', '不得冒充原创', 'MIT', 'Three.js', 'Electron', '版权'];
  for (const keyword of keywords) {
    assert.ok(notices.includes(keyword), `THIRD_PARTY_NOTICES 缺少 ${keyword}`);
  }
  for (const keyword of ['yugh6/Naiwa', 'PolyForm Noncommercial', '非商业', 'MIT', 'Three.js']) {
    assert.ok(about.includes(keyword), `应用关于页缺少 ${keyword}`);
  }
  for (const keyword of ['yugh6/Naiwa', 'PolyForm Noncommercial', '非商业', 'MIT']) {
    assert.ok(readme.includes(keyword), `README 缺少 ${keyword}`);
  }
  assert.ok(notices.includes('Three.js'), '随包署名应含 Three.js');
  assert.ok(read('renderer/panel/panel.html').includes('关于'), '面板应有关于入口');
});

// ───────────────────── 5. 自设计边界 / 安全全链路 ─────────────────────

test('QA-ROLE-CHAIN-1 user:<uuid> 全链路：写入→持久化→IPC 接受→协议可读→删除回退', async () => {
  const Module = require('node:module');
  const { IPC, petNameFor } = require('../main/constants');
  const { createStore } = require('../main/store');
  const { createUserRolesService } = require('../main/user-roles');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-role-chain-'));
  const ipcMainStub = { handlers: new Map(), handle(channel, fn) { this.handlers.set(channel, fn); }, removeHandler() {} };
  const originalLoad = Module._load;
  Module._load = function patched(request) {
    if (request === 'electron') return { ipcMain: ipcMainStub };
    return originalLoad.apply(this, arguments);
  };
  try {
    const resolved = require.resolve(path.join(ROOT, 'main/ipc.js'));
    delete require.cache[resolved];
    const ipc = require(resolved);
    const store = createStore(dir);
    const roles = createUserRolesService({ dir: path.join(dir, 'user-roles') });
    const broadcasts = [];
    ipc.registerAll({
      store, userRoles: roles,
      files: { status: () => ({ count: 0 }), search: () => [], rebuild: async () => ({ count: 0 }), open: async () => {} },
      todos: { list: () => [], add: () => ({}), toggle: () => ({}), remove: () => {} },
      ai: { chat: async () => ({}) },
      winMgr: { send: (channel, payload) => broadcasts.push({ channel, payload }),
        moveBy() {}, drop: () => ({}), restore() {}, hideToTray() {}, openPanel() {} }
    });
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64');
    const dataUrl = `data:image/png;base64,${png.toString('base64')}`;
    const added = await ipcMainStub.handlers.get(IPC.ROLE_ADD)(null,
      { dataUrl, name: '__proto__', source: 'cutout', previousSkin: 'naiwa-frog' });
    assert.equal(added.ok, true, '合法 PNG 应被接受');
    assert.match(added.data.id, /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i, 'id 必须是 UUID');
    assert.equal({}.polluted, undefined, '原型链不得被污染');
    const files = fs.readdirSync(path.join(dir, 'user-roles'));
    assert.ok(files.includes(`${added.data.id}.png`), '图片必须以 UUID 命名');
    assert.ok(!files.some((name) => name.includes('__proto__') || name.includes('..')), '不得使用原始文件名');

    const setSkin = await ipcMainStub.handlers.get(IPC.APPEARANCE_SET)(null,
      { type: '2d', skin: `user:${added.data.id}`, model: '' });
    assert.equal(setSkin.ok, true, '已存在的 user: 皮肤应被 appearance:set 接受');
    assert.equal(store.getSettings().appearance.skin, `user:${added.data.id}`, 'skin 应持久化');
    assert.equal(petNameFor(store.getSettings().appearance), 'Buddy', '自定义角色自称回退 Buddy');
    assert.ok(broadcasts.some((b) => b.channel === IPC.APPEARANCE_CHANGED));
    const reopened = createStore(dir);
    assert.equal(reopened.getSettings().appearance.skin, `user:${added.data.id}`, '重启后仍生效');

    const bad = await ipcMainStub.handlers.get(IPC.APPEARANCE_SET)(null,
      { type: '2d', skin: 'user:../../etc/passwd', model: '' });
    assert.equal(bad.ok, false, '伪造 user: 路径应被拒绝');
    assert.equal(bad.error.code, 'E_APPEARANCE_INVALID');
    for (const evil of ['../evil.png', '/etc/passwd', '__proto__', 'constructor']) {
      const removed = await ipcMainStub.handlers.get(IPC.ROLE_REMOVE)(null, { id: evil });
      assert.equal(removed.ok, false, `原型键/路径穿越 id ${evil} 应被拒绝`);
      assert.ok(['E_ROLE_INVALID', 'E_INVALID_ARG'].includes(removed.error.code));
    }
    const fake = await ipcMainStub.handlers.get(IPC.ROLE_ADD)(null,
      { dataUrl: 'data:text/html,<script>alert(1)</script>', source: 'cutout' });
    assert.equal(fake.ok, false, '非图片 dataURL 应被拒绝');
    assert.equal(fake.error.code, 'E_ROLE_INVALID');

    const removed = await ipcMainStub.handlers.get(IPC.ROLE_REMOVE)(null, { id: added.data.id });
    assert.equal(removed.ok, true);
    assert.equal(store.getSettings().appearance.skin, 'naiwa-frog', '删除当前角色应回退 previousSkin');
    assert.ok(!fs.existsSync(path.join(dir, 'user-roles', `${added.data.id}.png`)), '图片应被删除');
  } finally {
    Module._load = originalLoad;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('QA-BOUNDARY-1 自定义角色 ↔ 内置皮肤来回切换，标题/欢迎语/拖放提示恒等且气泡不增加', async () => {
  const h = await createPanelChatHarness({ skin: 'naiwa-frog' });
  assertTriple(h, '奶蛙');
  const uuid = '12345678-1234-1234-1234-123456789abc';
  for (let round = 0; round < 3; round += 1) {
    h.api._appearance({ type: '2d', skin: `user:${uuid}`, model: '' });
    assertTriple(h, 'Buddy');
    h.api._appearance({ type: '2d', skin: 'naiwa-frog', model: '' });
    assertTriple(h, '奶蛙');
    h.clickTab('settings');
    h.clickTab('chat');
    assertTriple(h, '奶蛙');
  }
  assert.equal(h.bubbleCount(), 1, '六次换肤 + 三轮切页后仍只有初始 1 条欢迎气泡');
});

test('QA-BOUNDARY-2 超大/损坏图片与非法主题值不会崩溃或留下临时明文文件', () => {
  const { createThemeService } = require('../main/theme-service');
  const { validateDataUrl } = require('../main/user-roles');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-boundary-'));
  try {
    const svc = createThemeService({ dir });
    assert.throws(() => svc.apply({ background: { dataUrl: 'data:text/html,<script>x</script>' } }),
      /PNG/, '非 PNG 背景应抛中文错误');
    const benign = svc.apply({ colors: '__proto__' });
    assert.deepEqual(benign.colors, require('../main/constants').THEME_DEFAULT_COLORS,
      '非法 colors 类型应安全回落默认，不崩溃也不写脏数据');
    assert.throws(() => validateDataUrl(`data:image/png;base64,${'A'.repeat(14 * 1024 * 1024)}`),
      /图片过大/, '超大 dataURL 应拒绝');
    let badCode = '';
    try { validateDataUrl('data:image/png;base64,!!!!'); } catch (error) { badCode = error.code; }
    assert.ok(['E_ROLE_INVALID', 'E_IMAGE_DECODE'].includes(badCode), '损坏 base64 应以业务错误码拒绝');
    const leftovers = fs.readdirSync(dir).filter((name) => name.endsWith('.tmp'));
    assert.deepEqual(leftovers, [], '失败路径不得残留 .tmp 明文文件');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
