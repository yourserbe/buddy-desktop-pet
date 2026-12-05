'use strict';

/**
 * 应用商店行为测试：真实执行 renderer/panel/apps.js 的渲染与点击委托，
 * 并真实执行 panel.js 的 openApp 路由，断言「获取→我的应用→打开/移除」全链路。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const APPS_SRC = fs.readFileSync(path.join(ROOT, 'renderer', 'panel', 'apps.js'), 'utf8')
  .replace(/^export /gm, '');
const PANEL_HTML = fs.readFileSync(path.join(ROOT, 'renderer', 'panel', 'panel.html'), 'utf8');
const PANEL_SRC = fs.readFileSync(path.join(ROOT, 'renderer', 'panel', 'panel.js'), 'utf8');

/**
 * 造一个只记录 innerHTML / textContent 的最小节点。
 * @returns {object} 节点桩
 */
function makeNode() {
  return { innerHTML: '', textContent: '' };
}

/**
 * 造 localStorage 桩。
 * @param {string|null} seed 初始原始值
 * @returns {object} 存储桩
 */
function makeStorage(seed = null) {
  const data = new Map();
  if (seed !== null) data.set('buddy.apps.installed.v1', seed);
  return {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, value),
    raw: (key) => data.get(key)
  };
}

/**
 * 加载 apps.js 并构造 DOM 桩。
 * @param {object} options 选项
 * @returns {object} 环境句柄
 */
function loadApps(options = {}) {
  const storage = makeStorage(options.seed);
  const nodes = { store: makeNode(), mine: makeNode(), count: makeNode() };
  const root = {
    addEventListener(type, fn) { if (type === 'click') root._click = fn; },
    querySelector(selector) {
      if (selector === '#app-store') return nodes.store;
      if (selector === '#my-apps') return nodes.mine;
      if (selector === '#my-apps-count') return nodes.count;
      return null;
    },
    contains: () => true
  };
  const factory = new Function('localStorage',
    `${APPS_SRC}\nreturn { APP_CATALOG, loadInstalled, initApps };`);
  const mod = factory(storage);
  const opened = [];
  const controller = mod.initApps(root, { openApp: (app) => opened.push(app.id) });
  return {
    mod, nodes, root, storage, opened, controller,
    click(action, id) {
      const button = {
        dataset: { appAction: action },
        closest(selector) {
          if (selector === '[data-app-action]') return this;
          if (selector === '[data-app-id]') return { dataset: { appId: id } };
          return null;
        }
      };
      root._click({ target: button });
    }
  };
}

/**
 * 加载 panel.js 并暴露 openApp（视图模块全部桩化，buddyAPI 可观测）。
 * @param {object} calls 调用记录
 * @returns {object} 面板句柄
 */
function loadPanelRouting(calls) {
  const elements = new Map();
  const makeEl = () => ({
    classList: { toggle() {}, add() {}, remove() {} },
    dataset: {}, textContent: '', addEventListener() {}, querySelector: () => null
  });
  const $ = (selector) => {
    if (!elements.has(selector)) elements.set(selector, makeEl());
    return elements.get(selector);
  };
  const $$ = () => [];
  const ui = {
    $, $$,
    STRINGS: { TODO_TITLE: '待办', SETTINGS_TITLE: '设置' },
    unwrap: (value) => value,
    DEFAULT_PET_NAME: 'Buddy',
    petNameFor: () => 'Buddy',
    chatTitle: (name) => `和 ${name} 聊天`
  };
  const source = PANEL_SRC
    .replace(/^import \{[^}]*\} from '\.\.\/shared\/ui\.js';/m,
      () => 'const { $, $$, STRINGS, unwrap, DEFAULT_PET_NAME, petNameFor, chatTitle } = __ui;')
    .replace(/^import \{ initChat \} from '\.\/chat\.js';/m, 'const { initChat } = __chat;')
    .replace(/^import \{ initTodo \} from '\.\/todo\.js';/m, 'const { initTodo } = __todo;')
    .replace(/^import \{ initSettings \} from '\.\/settings\.js';/m, 'const { initSettings } = __settings;')
    .replace(/^import \{ initWallpaper \} from '\.\/wallpaper-panel\.js';/m, 'const { initWallpaper } = __wallpaper;')
    .replace(/^import \{ initMusic \} from '\.\/music\.js';/m, 'const { initMusic } = __music;')
    .replace(/^import \{ initApps \} from '\.\/apps\.js';/m, 'const { initApps } = __apps;')
    .replace(/^import \{ initRole \} from '\.\/role-app\.js';/m, 'const { initRole } = __role;');
  assert.ok(!/^import /m.test(source), 'panel.js import 必须全部替换');
  const plainView = { activate() {} };
  const settingsView = { activate() {}, focusRole: () => calls.focus.push(1) };
  const windowStub = {
    location: { search: '?view=chat' },
    buddyAPI: {
      getState: () => Promise.resolve({
        ok: true, data: { settings: { appearance: { type: '2d', skin: 'rich-cat' } } }
      }),
      onPanelView() {},
      onAppearanceChanged() {},
      toolOpen: (tool) => calls.tools.push(tool),
      roleEditorOpen: (dataUrl) => { calls.cutoutOpened = dataUrl; return Promise.resolve({ ok: true }); }
    }
  };
  const run = new Function('window', '__ui', '__chat', '__todo', '__settings', '__wallpaper', '__music', '__apps', '__role',
    `${source}\nreturn { openApp, setView, getView: () => currentView };`);
  return run(
    windowStub, ui,
    { initChat: () => plainView }, { initTodo: () => plainView },
    { initSettings: () => settingsView }, { initWallpaper: () => plainView },
    { initMusic: () => plainView }, { initApps: () => plainView },
    { initRole: () => plainView }
  );
}

test('应用目录：七项内置能力齐全，动作类型合法且无任何下载 URL', () => {
  const { mod } = loadApps();
  assert.deepEqual(mod.APP_CATALOG.map((app) => app.id),
    ['music', 'wallpaper', 'cutout', 'role', 'paint', 'video', 'game']);
  for (const app of mod.APP_CATALOG) {
    assert.ok(['view', 'tool', 'cutout'].includes(app.action), `${app.id} 动作非法`);
    assert.ok(app.name && app.desc && app.icon, `${app.id} 缺少展示信息`);
    assert.ok(!/https?:\/\//.test(JSON.stringify(app)), `${app.id} 不得含外部下载链接`);
  }
});

test('安装状态：默认含音乐/壁纸，坏数据回落默认值，未知 id 被过滤', () => {
  assert.deepEqual(loadApps().mod.loadInstalled(), ['music', 'wallpaper']);
  assert.deepEqual(loadApps({ seed: 'not-json' }).mod.loadInstalled(), ['music', 'wallpaper']);
  assert.deepEqual(
    loadApps({ seed: JSON.stringify(['paint', 'evil', 'paint', 'cutout']) }).mod.loadInstalled(),
    ['paint', 'cutout']
  );
});

test('应用商店：默认渲染我的应用与应用库，已安装显示打开、未安装显示获取', () => {
  const app = loadApps();
  assert.match(app.nodes.mine.innerHTML, /音乐/);
  assert.match(app.nodes.mine.innerHTML, /壁纸/);
  assert.equal(app.nodes.count.textContent, '2');
  assert.equal((app.nodes.store.innerHTML.match(/data-app-action="get"/g) || []).length, 5);
  assert.equal((app.nodes.store.innerHTML.match(/data-app-action="open"/g) || []).length, 2);
  assert.match(app.nodes.store.innerHTML, /已内置/);
});

test('获取与移除：写入本地状态、刷新卡片，重复获取不产生重复项', () => {
  const app = loadApps();
  app.click('get', 'cutout');
  assert.deepEqual(JSON.parse(app.storage.raw('buddy.apps.installed.v1')),
    ['music', 'wallpaper', 'cutout']);
  assert.match(app.nodes.mine.innerHTML, /抠图/);
  assert.equal(app.nodes.count.textContent, '3');

  app.click('get', 'cutout');
  assert.deepEqual(JSON.parse(app.storage.raw('buddy.apps.installed.v1')),
    ['music', 'wallpaper', 'cutout']);

  app.click('remove', 'music');
  assert.deepEqual(JSON.parse(app.storage.raw('buddy.apps.installed.v1')), ['wallpaper', 'cutout']);
  assert.doesNotMatch(app.nodes.mine.innerHTML, /data-app-id="music"/);
  app.controller.activate();
  assert.match(app.nodes.store.innerHTML, /data-app-action="get"/);
});

test('打开动作：应用卡片把对应 app 交给面板路由，不自行打开', () => {
  const app = loadApps();
  app.click('open', 'paint');
  assert.deepEqual(app.opened, ['paint']);
  app.click('open', 'music');
  assert.deepEqual(app.opened, ['paint', 'music']);
});

test('面板路由：子页直达、工具窗打开、抠图独立打开编辑器', async () => {
  const calls = { tools: [], focus: [] };
  const panel = loadPanelRouting(calls);
  await Promise.resolve();
  panel.openApp({ action: 'view', view: 'music' });
  assert.equal(panel.getView(), 'music');
  panel.openApp({ action: 'view', view: 'role' });
  assert.equal(panel.getView(), 'role');
  panel.openApp({ action: 'tool', tool: 'video' });
  assert.deepEqual(calls.tools, ['video']);
  panel.openApp({ action: 'cutout' });
  // 独立抠图工作台：直接打开编辑器（空载荷），不跳设置页。
  assert.equal(calls.cutoutOpened, '');
});

test('面板结构：顶部只有四个标签，音乐/壁纸为应用子页并带返回按钮', () => {
  assert.equal((PANEL_HTML.match(/class="tab-btn/g) || []).length, 4);
  assert.match(PANEL_HTML, /data-view="apps"/);
  assert.match(PANEL_HTML, /id="view-apps"/);
  assert.match(PANEL_HTML, /id="view-role"/);
  assert.match(PANEL_HTML, /id="role-wall"/);
  assert.match(PANEL_HTML, /id="role-grow-head"|id="role-grow-name"/);
  assert.match(PANEL_HTML, /id="app-back"/);
  assert.doesNotMatch(PANEL_HTML, /<button class="tab-btn"[^>]*data-view="music"/);
  assert.doesNotMatch(PANEL_HTML, /<button class="tab-btn"[^>]*data-view="wallpaper"/);
  assert.match(PANEL_SRC, /is-hidden'\s*,\s*!isSubApp/);
});
