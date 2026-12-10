'use strict';

/**
 * v4.0.0 实时延迟悬浮条回归测试：固定尺寸窗口、鼠标穿透、拖动跟随与设置持久化。
 * BrowserWindow / screen / ipcMain 全部用桩，不开真实窗口。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function loadWithElectron(relativePath, electronMock) {
  const originalLoad = Module._load;
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === 'electron') return electronMock;
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    const resolved = require.resolve(path.join(ROOT, relativePath));
    delete require.cache[resolved];
    return require(resolved);
  } finally {
    Module._load = originalLoad;
  }
}

function makeWindowStub() {
  const instances = [];
  class FakeWindow {
    constructor(options) {
      this.options = options;
      this.bounds = { x: options.x, y: options.y, width: options.width, height: options.height };
      this.visible = false;
      this.ignored = false;
      this.urls = [];
      this.setBoundsCalls = [];
      instances.push(this);
    }
    setMinimumSize(w, h) { this.min = [w, h]; }
    setMaximumSize(w, h) { this.max = [w, h]; }
    loadURL(url) { this.urls.push(url); }
    once() {}
    on() {}
    isDestroyed() { return false; }
    isVisible() { return this.visible; }
    show() { this.visible = true; }
    hide() { this.visible = false; }
    focus() {}
    setIgnoreMouseEvents(value) { this.ignored = Boolean(value); }
    getBounds() { return { ...this.bounds }; }
    getPosition() { return [this.bounds.x, this.bounds.y]; }
    setPosition(x, y) { this.bounds.x = x; this.bounds.y = y; }
    setBounds(next) {
      this.bounds = { ...next };
      this.setBoundsCalls.push({ ...next });
    }
  }
  return { FakeWindow, instances };
}

function makeIpcMain() {
  const registry = new Map();
  return {
    registry,
    handlers: registry,
    handle(channel, fn) { registry.set(channel, fn); },
    removeHandler(channel) { registry.delete(channel); }
  };
}

test('applyLatencyBar：132×34 固定尺寸置顶窗、默认穿透、单例与隐藏', () => {
  const { FakeWindow, instances } = makeWindowStub();
  const { createWindowManager } = loadWithElectron('main/windows.js', {
    BrowserWindow: FakeWindow,
    screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }) }
  });
  const wm = createWindowManager();
  assert.deepEqual(wm.applyLatencyBar(true, { locked: true, position: { x: 10, y: 20 } }), { visible: true });
  const bar = instances[0];
  assert.equal(bar.options.width, 132);
  assert.equal(bar.options.height, 34);
  assert.deepEqual(bar.min, [132, 34]);
  assert.deepEqual(bar.max, [132, 34]);
  assert.equal(bar.options.alwaysOnTop, true);
  assert.equal(bar.options.skipTaskbar, true);
  assert.equal(bar.options.webPreferences.sandbox, true);
  assert.equal(bar.options.webPreferences.contextIsolation, true);
  assert.match(bar.urls[0], /latency-bar\.html$/);
  assert.equal(bar.visible, true);
  assert.equal(bar.ignored, true, '锁定态必须完全穿透，不挡游戏');

  wm.applyLatencyBar(true, { locked: true, position: { x: 200, y: 200 } });
  assert.equal(instances.length, 1, '重复开启必须复用单例');
  assert.equal(wm.applyLatencyBar(false).visible, false);
  assert.equal(bar.visible, false);
});

test('latencyDragStart/End：光标跟随、右边界钳制、宽高保持 132×34，结束后恢复穿透', async () => {
  const { FakeWindow, instances } = makeWindowStub();
  const cursor = { x: 76, y: 37 };
  const workArea = { x: 0, y: 0, width: 1920, height: 1080 };
  const { createWindowManager } = loadWithElectron('main/windows.js', {
    BrowserWindow: FakeWindow,
    screen: {
      getPrimaryDisplay: () => ({ workArea }),
      getDisplayNearestPoint: () => ({ workArea }),
      getCursorScreenPoint: () => ({ x: cursor.x, y: cursor.y })
    }
  });
  const wm = createWindowManager();
  wm.applyLatencyBar(true, { locked: true, position: { x: 10, y: 20 } });
  const bar = instances[0];

  assert.equal(wm.latencyDragStart().started, true);
  assert.equal(bar.ignored, false, '拖动时必须临时解除穿透');
  cursor.x = 2500; // 故意越过右边界
  cursor.y = 400;
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(bar.bounds.x, 1920 - 132, '右边界必须用固定宽度钳制');
  assert.equal(bar.bounds.y, 400 - 17);
  assert.equal(bar.bounds.width, 132);
  assert.equal(bar.bounds.height, 34, '拖拽时不得把小条设成正方形');
  assert.ok(bar.setBoundsCalls.length > 0, '拖拽必须走 setBounds 同帧锁尺寸');

  const end = wm.latencyDragEnd(true);
  assert.deepEqual(end.position, { x: 1788, y: 383 });
  assert.equal(bar.ignored, true, '松手后恢复穿透');
  wm.latencyDragStop();
});

test('store：悬浮条设置与 WE 壁纸属性 / 根目录跨重启保留', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bpet-v400-store-'));
  try {
    const { createStore } = require(path.join(ROOT, 'main/store'));
    const store = createStore(dir);
    store.setSettings({
      general: { latencyBarEnabled: true, latencyBarLocked: false, latencyBarPosition: { x: 120, y: 30 } },
      wallpaper: {
        mode: 'video',
        path: 'D:\\wallpaper.mp4',
        properties: { brightness: 1.2, color: '0.1 0.2 0.3', note: 'x'.repeat(300), 'bad.dot': 7 },
        weRoots: ['D:\\Steam', 'D:\\Steam', 42, 'E:\\Games']
      }
    });
    const settings = store.getSettings();
    assert.equal(settings.general.latencyBarEnabled, true);
    assert.equal(settings.general.latencyBarLocked, false);
    assert.deepEqual(settings.general.latencyBarPosition, { x: 120, y: 30 });
    assert.equal(settings.wallpaper.properties.brightness, 1.2);
    assert.equal(settings.wallpaper.properties.color, '0.1 0.2 0.3');
    assert.equal(settings.wallpaper.properties.note.length, 200, '字符串值必须截断');
    assert.ok(!('bad.dot' in settings.wallpaper.properties), '非法属性名必须丢弃');
    assert.deepEqual(settings.wallpaper.weRoots, ['D:\\Steam', 'E:\\Games']);

    const reopened = createStore(dir).getSettings();
    assert.deepEqual(reopened.general.latencyBarPosition, { x: 120, y: 30 });
    assert.deepEqual(reopened.wallpaper.weRoots, ['D:\\Steam', 'E:\\Games']);
    assert.equal(reopened.wallpaper.properties.brightness, 1.2, '属性必须在重启后仍生效');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('IPC bar:* 动作只操作窗口与本地设置，未知动作走白名单拒绝', async () => {
  const ipcMain = makeIpcMain();
  const { IPC } = require('../main/constants');
  const applied = [];
  const ignored = [];
  const saved = [];
  let general = { latencyBarEnabled: true, latencyBarLocked: true, latencyBarPosition: { x: 10, y: 20 } };
  loadWithElectron('main/ipc.js', { ipcMain }).registerAll({
    networkTool: { run: async (action) => ({ ok: true, action }) },
    winMgr: {
      send: () => {}, moveBy: () => {}, drop: () => ({}), restore: () => {}, hideToTray: () => {}, openPanel: () => {},
      applyLatencyBar: (visible, opts) => applied.push([visible, opts]),
      setLatencyBarMouseIgnored: (value) => ignored.push(value),
      latencyDragStart: () => ({ started: true }),
      latencyDragEnd: () => ({ position: { x: 99, y: 88 } })
    },
    store: {
      getSettings: () => ({ general }),
      setSettings: (patch) => {
        saved.push(patch);
        if (patch.general) general = { ...general, ...patch.general };
        return patch;
      },
      maskSettings: () => ({ hasKey: false })
    },
    files: { status: () => ({ count: 0 }), search: () => [], rebuild: async () => ({ count: 0 }), open: async () => {} },
    todos: { list: () => [], add: () => ({}), toggle: () => ({}), remove: () => {} },
    ai: { chat: async () => ({}) }
  });
  const invoke = (action, payload = {}) =>
    ipcMain.handlers.get(IPC.NETWORK_TOOL_ACTION)({}, { action, ...payload });

  const state = await invoke('bar:state');
  assert.equal(state.ok, true);
  assert.equal(state.data.enabled, true);
  assert.equal(state.data.locked, true);

  await invoke('bar:hide');
  assert.deepEqual(applied[0], [false, { locked: true, position: { x: 10, y: 20 } }]);
  await invoke('bar:setLocked', { locked: false });
  assert.deepEqual(ignored, [false]);
  assert.equal(general.latencyBarLocked, false);
  await invoke('bar:dragEnd');
  assert.deepEqual(saved[saved.length - 1], { general: { latencyBarPosition: { x: 99, y: 88 } } });

  const bad = await invoke('bar:unknown');
  assert.equal(bad.data.ok, false);
  assert.equal(bad.data.error.code, 'E_INVALID_ARG');
  const delegated = await invoke('publicIp');
  assert.deepEqual(delegated.data, { ok: true, action: 'publicIp' });
});

test('v4.0.0 静态契约：渲染层零 ipcRenderer / 零 fetch，两页面 CSP 关闭外连', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.version, '5.3.0');
  assert.equal(pkg.author, '胡航 (Hu Hang)');
  assert.ok(read('renderer/companion/companion.js').includes("APP_VERSION = '5.3.0'"));
  const bar = read('renderer/latency-bar/latency-bar.js');
  const tool = read('renderer/network-tool/network-tool.js');
  for (const [name, source] of [['latency-bar.js', bar], ['network-tool.js', tool]]) {
    assert.ok(!/ipcRenderer|require\(|process\./.test(source), `${name} 不得绕过 preload`);
    assert.ok(!/\bfetch\s*\(|XMLHttpRequest|WebSocket\s*\(/.test(source), `${name} 不得直接联网`);
  }
  for (const htmlPath of ['renderer/latency-bar/latency-bar.html', 'renderer/network-tool/network-tool.html']) {
    const html = read(htmlPath);
    assert.match(html, /connect-src 'none'/, `${htmlPath} 必须禁止页面直接外连`);
    assert.match(html, /script-src 'self'/, `${htmlPath} 不得允许内联脚本`);
  }
  const indexSrc = read('main/index.js');
  assert.ok(indexSrc.includes("deferStartup('latency-bar'"), '启动必须错峰创建悬浮条');
  assert.ok(indexSrc.includes("globalShortcut.register('Alt+L'"), '缺少穿透态解锁热键');
  const hotkeyBody = indexSrc.match(/globalShortcut\.register\('Alt\+L', \(\) => \{([\s\S]*?)\n    \}\);/);
  assert.ok(hotkeyBody, '必须能定位 Alt+L 回调');
  assert.doesNotMatch(hotkeyBody[1], /store\.setSettings/,
    'Alt+L 回调不得调用会重注册全部快捷键的 store.setSettings（否则按住键时递归触发直至卡死）');
  assert.match(hotkeyBody[1], /setLatencyBarLocked\(/, 'Alt+L 必须走不重注册快捷键的专用写入路径');
  assert.match(indexSrc, /function setLatencyBarLocked\(next\)/, '缺少 Alt+L 专用锁定写入函数');
});
