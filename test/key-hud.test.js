'use strict';

/**
 * v5.2.0 按键显示 HUD 回归：紧凑窗口、鼠标穿透、拖动持久化、设置页接线。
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
      this.mouseIgnore = null;
      this.setBoundsCalls = [];
      instances.push(this);
    }
    setMinimumSize(w, h) { this.min = [w, h]; }
    setMaximumSize(w, h) { this.max = [w, h]; }
    loadURL(url) { this.url = url; }
    once() {}
    on() {}
    isDestroyed() { return false; }
    isVisible() { return this.visible; }
    show() { this.visible = true; }
    hide() { this.visible = false; }
    setIgnoreMouseEvents(value, options) { this.mouseIgnore = { value: Boolean(value), options }; }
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
    handlers: registry,
    handle(channel, fn) { registry.set(channel, fn); },
    removeHandler(channel) { registry.delete(channel); }
  };
}

test('默认设置：按键 HUD 关闭，位置为自动定位哨兵值', () => {
  const { createDefaultSettings } = require(path.join(ROOT, 'main/constants'));
  const defaults = createDefaultSettings();
  assert.equal(defaults.general.keyHudEnabled, false);
  assert.deepEqual(defaults.general.keyHudPosition, { x: -1, y: -1 });
});

test('applyKeyHud：384×250 右上角单例窗，不抢焦点且鼠标穿透转发', () => {
  const { FakeWindow, instances } = makeWindowStub();
  const workArea = { x: 0, y: 0, width: 1920, height: 1080 };
  const { createWindowManager } = loadWithElectron('main/windows.js', {
    BrowserWindow: FakeWindow,
    screen: {
      getPrimaryDisplay: () => ({ workArea }),
      getDisplayNearestPoint: () => ({ workArea }),
      getCursorScreenPoint: () => ({ x: 100, y: 100 })
    }
  });
  const wm = createWindowManager();
  assert.deepEqual(wm.applyKeyHud(true, { position: { x: -1, y: -1 } }), { visible: true });
  const win = instances[0];
  assert.equal(win.options.width, 384);
  assert.equal(win.options.height, 250);
  assert.equal(win.options.focusable, false, '不得抢走游戏键盘焦点');
  assert.equal(win.options.alwaysOnTop, true);
  assert.equal(win.options.skipTaskbar, true);
  assert.equal(win.options.webPreferences.sandbox, true);
  assert.match(win.url, /key-display\.html$/);
  assert.equal(win.bounds.x, 1920 - 384 - 18, '默认贴右上角');
  assert.equal(win.bounds.y, 18);
  assert.deepEqual(win.mouseIgnore, { value: true, options: { forward: true } }, '必须穿透但转发事件以统计 CPS');
  assert.equal(win.visible, true);

  wm.applyKeyHud(true, { position: { x: 200, y: 200 } });
  assert.equal(instances.length, 1, '重复开启必须复用单例');
  assert.equal(wm.applyKeyHud(false).visible, false);
  assert.equal(win.visible, false);
});

test('keyHudDragStart/End：跟随光标、右边界钳制、固定尺寸并回传位置', async () => {
  const { FakeWindow, instances } = makeWindowStub();
  const cursor = { x: 100, y: 100 };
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
  wm.applyKeyHud(true, { position: { x: 10, y: 20 } });
  const win = instances[0];
  assert.equal(wm.keyHudDragStart().started, true);
  cursor.x = 2500;
  cursor.y = 400;
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(win.bounds.x, 1920 - 384, '右边界必须用固定宽度钳制');
  assert.equal(win.bounds.height, 250, '拖动不得改变 HUD 尺寸');
  assert.ok(win.setBoundsCalls.length > 0, '拖动必须走 setBounds 同帧锁尺寸');
  assert.deepEqual(wm.keyHudDragEnd(), { position: { x: 1536, y: 320 } });
  wm.keyHudDragStop();
});

test('Alt+K 调位置：解锁后接收鼠标，锁定后恢复穿透并回传位置', () => {
  const { FakeWindow, instances } = makeWindowStub();
  const workArea = { x: 0, y: 0, width: 1920, height: 1080 };
  const { createWindowManager } = loadWithElectron('main/windows.js', {
    BrowserWindow: FakeWindow,
    screen: {
      getPrimaryDisplay: () => ({ workArea }),
      getDisplayNearestPoint: () => ({ workArea }),
      getCursorScreenPoint: () => ({ x: 100, y: 100 })
    }
  });
  const wm = createWindowManager();
  wm.applyKeyHud(true, { position: { x: 10, y: 20 } });
  const win = instances[0];
  assert.equal(wm.getKeyHudLocked(), true);
  assert.deepEqual(win.mouseIgnore, { value: true, options: { forward: true } });

  assert.deepEqual(wm.setKeyHudLocked(false), { locked: false, position: { x: 10, y: 20 } });
  assert.equal(wm.getKeyHudLocked(), false);
  assert.deepEqual(win.mouseIgnore, { value: false, options: { forward: true } }, '解锁时必须接收鼠标以便拖动标题栏');

  win.setPosition(300, 400);
  assert.deepEqual(wm.setKeyHudLocked(true), { locked: true, position: { x: 300, y: 400 } });
  assert.deepEqual(win.mouseIgnore, { value: true, options: { forward: true } }, '锁定后必须恢复穿透');
  wm.applyKeyHud(false);
  assert.equal(wm.getKeyHudLocked(), true, '关闭 HUD 后应回到默认锁定态');
});

test('store：按键 HUD 开关与位置跨重启保留', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bpet-keyhud-store-'));
  try {
    const { createStore } = require(path.join(ROOT, 'main/store'));
    const store = createStore(dir);
    store.setSettings({ general: { keyHudEnabled: true, keyHudPosition: { x: 123, y: 77 } } });
    assert.equal(store.getSettings().general.keyHudEnabled, true);
    assert.deepEqual(store.getSettings().general.keyHudPosition, { x: 123, y: 77 });
    const reopened = createStore(dir).getSettings();
    assert.equal(reopened.general.keyHudEnabled, true);
    assert.deepEqual(reopened.general.keyHudPosition, { x: 123, y: 77 });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('IPC keyHud:* 只操作窗口与本地设置，未知动作被拒绝', async () => {
  const ipcMain = makeIpcMain();
  const { IPC } = require(path.join(ROOT, 'main/constants'));
  const saved = [];
  let general = { keyHudEnabled: true, keyHudPosition: { x: 10, y: 20 } };
  loadWithElectron('main/ipc.js', { ipcMain }).registerAll({
    networkTool: { run: async (action) => ({ ok: true, action }) },
    winMgr: {
      send: () => {}, moveBy: () => {}, drop: () => ({}), restore: () => {}, hideToTray: () => {}, openPanel: () => {},
      keyHudDragStart: () => ({ started: true }),
      keyHudDragEnd: () => ({ position: { x: 88, y: 99 } })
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

  const state = await invoke('keyHud:state');
  assert.equal(state.data.enabled, true);
  assert.deepEqual(state.data.position, { x: 10, y: 20 });
  assert.equal((await invoke('keyHud:dragStart')).data.started, true);
  await invoke('keyHud:dragEnd');
  assert.deepEqual(saved[saved.length - 1], { general: { keyHudPosition: { x: 88, y: 99 } } });
  const bad = await invoke('keyHud:unknown');
  assert.equal(bad.data.ok, false);
  assert.equal(bad.data.error.code, 'E_INVALID_ARG');
});

test('静态契约：设置页开关、主进程接线、HUD 页面 CSP 与零外连均已就位', () => {
  assert.match(read('renderer/companion/companion.html'), /data-set-toggle="keyHudEnabled"/);
  assert.match(read('renderer/companion/companion.js'), /keyHudEnabled: Boolean\(general\.keyHudEnabled\)/);
  assert.match(read('main/index.js'), /deferStartup\('key-hud'/);
  assert.match(read('main/index.js'), /KEY_HUD_STATE/);
  assert.match(read('preload/preload.js'), /onKeyHudState: \(callback\) => on\(IPC\.KEY_HUD_STATE, callback\)/);
  for (const name of ['key-display.html', 'key-display.css', 'key-display.js']) {
    assert.ok(fs.existsSync(path.join(ROOT, 'renderer', 'key-display', name)), `缺少 ${name}`);
  }
  const html = read('renderer/key-display/key-display.html');
  assert.match(html, /connect-src 'none'/);
  assert.match(html, /script-src 'self'/);
  const js = read('renderer/key-display/key-display.js');
  assert.ok(!/ipcRenderer|require\(|process\./.test(js), 'HUD 不得绕过 preload');
  assert.ok(!/\bfetch\s*\(|XMLHttpRequest|WebSocket\s*\(/.test(js), 'HUD 不得直接联网');
});

test('默认设置：全键模式默认关闭', () => {
  const { createDefaultSettings } = require(path.join(ROOT, 'main/constants'));
  assert.equal(createDefaultSettings().general.keyHudFullMode, false);
});

test('store：全键模式开关写入后必须持久化，跨重启保留（开关弹回回归）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bpet-keyhud-fullmode-'));
  try {
    const { createStore } = require(path.join(ROOT, 'main/store'));
    const store = createStore(dir);
    store.setSettings({ general: { keyHudFullMode: true } });
    assert.equal(store.getSettings().general.keyHudFullMode, true);
    const reopened = createStore(dir).getSettings();
    assert.equal(reopened.general.keyHudFullMode, true, '全键模式开关必须写入磁盘');
    store.setSettings({ general: { keyHudFullMode: false } });
    assert.equal(store.getSettings().general.keyHudFullMode, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('key-state：全键状态解析 + 鼠标左右键按下边沿计数 + R 全局重置', () => {
  const { createGlobalKeyState, KEY_DEFS, POWER_SHELL_SCRIPT } = require(path.join(ROOT, 'main/key-state'));
  const line = (pressed = {}) => KEY_DEFS.map((k) => `${k.token}=${pressed[k.label] ? 1 : 0}`).join(',');
  const states = [];
  const tracker = createGlobalKeyState({ onState: (s) => states.push(s), logger: { warn() {} } });

  assert.match(POWER_SHELL_SCRIPT, /LMB = 0x1/, '轮询脚本必须包含鼠标左键');
  assert.match(POWER_SHELL_SCRIPT, /RMB = 0x2/, '轮询脚本必须包含鼠标右键');
  assert.match(POWER_SHELL_SCRIPT, /Start-Sleep -Milliseconds 25/, '高频率轮询保证 CPS 精度');

  tracker.parseLine(line());
  assert.equal(states.length, 0, '全 0 初始状态不推送');

  tracker.parseLine(line({ LMB: true, W: true }));
  assert.equal(states.length, 1);
  assert.equal(states[0].W, true);
  assert.deepEqual(states[0].clicks, { left: 1, right: 0 }, '左键按下算一次点击');

  tracker.parseLine(line({ LMB: true, W: true }));
  assert.equal(states.length, 1, '按住不放不重复计数，也不推送');

  tracker.parseLine(line({ W: true }));
  assert.equal(states.length, 2, '左键松开推送一次状态');
  tracker.parseLine(line({ LMB: true, RMB: true, W: true }));
  assert.equal(states.length, 3);
  assert.deepEqual(states[2].clicks, { left: 1, right: 1 }, '左右键同时点击各计一次');

  tracker.parseLine(line({ R: true }));
  assert.equal(states[3].reset, true, 'R 键按下触发全局重置');
  tracker.parseLine(line({ R: true }));
  assert.equal(states.length, 4, 'R 按住不重复推送');

  tracker.parseLine(line({ '1': true, '[': true, ',': true, '.': true, '↑': true }));
  assert.equal(states[4]['1'], true);
  assert.equal(states[4]['['], true);
  assert.equal(states[4][','], true, '逗号键名不破坏 CSV 解析');
  assert.equal(states[4]['↑'], true);
});

test('全键模式：720×430 单例窗、模式切换不重建窗口', () => {
  const { FakeWindow, instances } = makeWindowStub();
  const workArea = { x: 0, y: 0, width: 1920, height: 1080 };
  const { createWindowManager } = loadWithElectron('main/windows.js', {
    BrowserWindow: FakeWindow,
    screen: {
      getPrimaryDisplay: () => ({ workArea }),
      getDisplayNearestPoint: () => ({ workArea }),
      getCursorScreenPoint: () => ({ x: 100, y: 100 })
    }
  });
  const wm = createWindowManager();
  wm.applyKeyHud(true, { position: { x: -1, y: -1 }, mode: 'compact' });
  const win = instances[0];
  assert.equal(win.options.width, 384);
  assert.equal(win.options.height, 250);

  wm.applyKeyHud(true, { mode: 'full' });
  assert.equal(instances.length, 1, '切换模式必须复用同一窗口');
  assert.equal(win.bounds.width, 720, '模式切换后逻辑尺寸同步');
  assert.equal(win.bounds.x, 1920 - 720, '全键窗自动贴右上角');
  assert.equal(win.bounds.height, 430);
  assert.equal(win.min[0], 720);
  assert.equal(win.max[1], 430);

  wm.applyKeyHud(true, { mode: 'compact' });
  assert.equal(win.bounds.width, 384, '切回紧凑模式恢复小窗');
  assert.equal(win.bounds.height, 250);
  wm.applyKeyHud(false);
});

test('IPC keyHud:state：返回当前布局模式', async () => {
  const ipcMain = makeIpcMain();
  const { IPC } = require(path.join(ROOT, 'main/constants'));
  let general = { keyHudEnabled: true, keyHudPosition: { x: 10, y: 20 } };
  loadWithElectron('main/ipc.js', { ipcMain }).registerAll({
    networkTool: { run: async (action) => ({ ok: true, action }) },
    winMgr: { send: () => {}, moveBy: () => {}, drop: () => ({}), restore: () => {}, hideToTray: () => {}, openPanel: () => {} },
    store: { getSettings: () => ({ general }), setSettings: () => ({}), maskSettings: () => ({ hasKey: false }) },
    files: { status: () => ({ count: 0 }), search: () => [], rebuild: async () => ({ count: 0 }), open: async () => {} },
    todos: { list: () => [], add: () => ({}), toggle: () => ({}), remove: () => {} },
    ai: { chat: async () => ({}) }
  });
  const invoke = (action) => ipcMain.handlers.get(IPC.NETWORK_TOOL_ACTION)({}, { action });
  assert.equal((await invoke('keyHud:state')).data.mode, 'compact');
  general = { ...general, keyHudFullMode: true };
  assert.equal((await invoke('keyHud:state')).data.mode, 'full');
});

test('静态契约 v5.3.0：全键布局、全局鼠标计数、设置页开关均已接线', () => {
  const html = read('renderer/key-display/key-display.html');
  assert.match(html, /id="fullkey"/, 'HUD 页面必须包含全键盘容器');
  assert.match(html, /data-mode="compact"/);
  const js = read('renderer/key-display/key-display.js');
  assert.match(js, /FULL_ROWS/, '必须声明全键布局');
  assert.match(js, /payload\.clicks/, 'CPS 必须来自主进程全局推送');
  assert.ok(!/addEventListener\('mousedown'/.test(js), '穿透窗口不得依赖本地 mousedown');
  const mainIndex = read('main/index.js');
  assert.match(mainIndex, /keyHudFullMode/, '主进程必须读取全键模式设置');
  assert.match(mainIndex, /\{ \.\.\.state, mode: keyHudMode\(general\), locked \}/, '状态推送必须带模式与锁定态');
  assert.match(read('renderer/companion/companion.html'), /data-set-toggle="keyHudFullMode"/);
  assert.match(read('renderer/companion/companion.js'), /keyHudFullMode: Boolean\(general\.keyHudFullMode\)/);
});

test('静态契约 v5.7.2：Alt+K 解锁调位置链路已接线', () => {
  const index = read('main/index.js');
  assert.match(index, /globalShortcut\.register\('Alt\+K'/, '必须注册全局解锁热键');
  assert.match(index, /function setKeyHudLocked\(/, '主进程必须提供锁定切换入口');
  assert.match(read('main/windows.js'), /function setKeyHudLocked\(/, '窗口层必须切换鼠标穿透');
  const html = read('renderer/key-display/key-display.html');
  assert.match(html, /data-locked="true"/);
  const js = read('renderer/key-display/key-display.js');
  assert.match(js, /setLocked\(payload\.locked\)/);
  assert.match(read('renderer/key-display/key-display.css'), /\.hud\[data-locked="false"\]/);
});

test('全键模式：隐藏鼠标 CPS 面板，整窗只显示全键盘', () => {
  const css = read('renderer/key-display/key-display.css');
  assert.match(css, /\.hud\[data-mode="full"\]\s+\.rates\s*\{\s*display:\s*none/, '全键模式必须隐藏鼠标 CPS 区');
  assert.match(css, /\.hud\[data-mode="full"\]\s+\.wasd\s*\{\s*display:\s*none/, '全键模式不得再显示紧凑 WASD');
  const store = read('main/store.js');
  assert.ok(/'keyHudFullMode'/.test(store), 'store 写入白名单必须包含 keyHudFullMode');
  assert.ok(/keyHudFullMode: typeof general\.keyHudFullMode === 'boolean'/.test(store), 'store 读取归一化必须包含 keyHudFullMode');
});
