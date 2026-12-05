'use strict';

/**
 * 桌面壁纸测试：模式校验 / 窗口创建与销毁 / 内置视频页参数 / 持久化 / 启动恢复。
 * 全部依赖注入（BrowserWindow/screen/existsSync 桩），零真实窗口。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const ROOT = path.resolve(__dirname, '..');

/** 在 electron 桩下加载模块（与其他测试同款，避免 require.cache 串扰）。 */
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

/** 最小 ipcMain 桩。 */
function makeIpcMain() {
  const registry = new Map();
  return {
    registry,
    handle(channel, fn) { registry.set(channel, fn); },
    removeHandler(channel) { registry.delete(channel); }
  };
}

/** BrowserWindow 桩：记录构造参数与 loadFile 调用。 */
function makeFakeWindow() {
  const instances = [];
  class FakeWindow {
    constructor(options) {
      this.options = options;
      this.loadCalls = [];
      this.shownInactive = false;
      this.closed = false;
      this.navigateGuards = [];
      this.webContents = {
        on: (event, fn) => this.navigateGuards.push({ event, fn }),
        setWindowOpenHandler: (fn) => { this.openHandler = fn; }
      };
      instances.push(this);
    }
    loadFile(file, options) { this.loadCalls.push({ file, options }); return Promise.resolve(); }
    once(event, fn) { if (event === 'ready-to-show') this.readyFn = fn; }
    on(event, fn) { this.closedHandlers = (this.closedHandlers || []).concat(fn); }
    isDestroyed() { return this.closed; }
    showInactive() { this.shownInactive = true; }
    close() { this.closed = true; }
    /** 模拟就绪后展示。 */
    markReady() { if (this.readyFn) this.readyFn(); }
    /** 模拟用户关闭。 */
    emitClosed() { (this.closedHandlers || []).forEach((fn) => fn()); }
  }
  return { FakeWindow, instances };
}

const SCREEN = {
  getPrimaryDisplay: () => ({ bounds: { x: 0, y: 0, width: 1920, height: 1080 } })
};

function makeStore() {
  const dir = fs.mkdtempSync(path.join(__dirname, 'wallpaper-store-'));
  const { createStore } = require(path.join(ROOT, 'main/store'));
  return createStore(dir);
}

test('wallpaper.setWallpaper：html 模式创建窗口加载用户页面并持久化', () => {
  const { createWallpaperService, WALLPAPER_PAGE } = loadWithElectron('main/wallpaper.js', {});
  const store = makeStore();
  const events = [];
  const { FakeWindow, instances } = makeFakeWindow();
  const htmlFile = path.join(__dirname, 'fixture-wallpaper.html');
  fs.writeFileSync(htmlFile, '<html><body>x</body></html>');

  const svc = createWallpaperService({
    store,
    emit: (channel, payload) => events.push({ channel, payload }),
    BrowserWindow: FakeWindow,
    screen: SCREEN
  });
  const result = svc.setWallpaper({ mode: 'html', path: htmlFile });
  assert.equal(result.mode, 'html');
  assert.equal(instances.length, 1, '应创建一个壁纸窗');
  const win = instances[0];
  assert.equal(win.loadCalls[0].file, htmlFile, 'html 模式应直接加载用户文件');
  assert.equal(win.options.frame, false, '壁纸窗必须无边框');
  assert.equal(win.options.skipTaskbar, true, '壁纸窗不进任务栏');
  assert.equal(win.options.focusable, false, '壁纸窗不抢焦点');
  assert.equal(win.options.width, 1920, '铺满主屏');
  assert.ok(win.navigateGuards.some((g) => g.event === 'will-navigate'), '必须阻止页面内导航');
  assert.equal(typeof win.openHandler, 'function', '必须拦截 window.open');

  win.markReady();
  assert.equal(win.shownInactive, true, '就绪后以非激活方式显示（不抢焦点）');

  const saved = store.getSettings().wallpaper;
  assert.equal(saved.mode, 'html');
  assert.equal(saved.path, htmlFile, '壁纸配置必须落盘（重启恢复用）');
  assert.equal(events.length, 1);
  assert.equal(events[0].channel, 'wallpaper:changed');

  fs.rmSync(htmlFile, { force: true });
});

test('wallpaper.setWallpaper：video 模式加载内置播放页并携带 file:// 地址', () => {
  const { createWallpaperService, WALLPAPER_PAGE } = loadWithElectron('main/wallpaper.js', {});
  const store = makeStore();
  const { FakeWindow, instances } = makeFakeWindow();
  const svc = createWallpaperService({
    store,
    BrowserWindow: FakeWindow,
    screen: SCREEN,
    existsSync: (p) => p === 'C:\\videos\\bg.mp4'
  });
  svc.setWallpaper({ mode: 'video', path: 'C:\\videos\\bg.mp4' });
  const call = instances[0].loadCalls[0];
  assert.equal(call.file, WALLPAPER_PAGE, 'video 模式应加载内置播放页');
  assert.match(call.options.query.src, /^file:\/\/\/C:\/videos\/bg\.mp4$/, 'query.src 必须是 file:// URL');
  assert.equal(store.getSettings().wallpaper.mode, 'video');
});

test('wallpaper.setWallpaper：非法模式/扩展名/缺失文件必须拒绝且不建窗', () => {
  const { createWallpaperService } = loadWithElectron('main/wallpaper.js', {});
  const store = makeStore();
  const { FakeWindow, instances } = makeFakeWindow();
  const svc = createWallpaperService({
    store,
    BrowserWindow: FakeWindow,
    screen: SCREEN,
    existsSync: () => false
  });
  assert.throws(() => svc.setWallpaper({ mode: 'gif', path: 'x' }), /壁纸模式/, '非法模式必须拒绝');
  assert.throws(() => svc.setWallpaper({ mode: 'html', path: 'C:\\x\\a.png' }), /\.html/, '扩展名不符必须拒绝');
  assert.throws(() => svc.setWallpaper({ mode: 'video', path: 'C:\\x\\gone.mp4' }), /文件不存在/, '文件缺失必须拒绝');
  assert.equal(instances.length, 0, '校验失败不得创建窗口');
  assert.equal(store.getSettings().wallpaper.mode, 'off', '配置保持关闭');
});

test('wallpaper：off 关窗清配置；重复应用单例复用；restore 启动恢复与文件缺失回落', () => {
  const { createWallpaperService } = loadWithElectron('main/wallpaper.js', {});
  const store = makeStore();
  const { FakeWindow, instances } = makeFakeWindow();
  const svc = createWallpaperService({
    store,
    BrowserWindow: FakeWindow,
    screen: SCREEN,
    existsSync: (p) => p === 'C:\\walls\\live.html'
  });

  svc.setWallpaper({ mode: 'html', path: 'C:\\walls\\live.html' });
  svc.setWallpaper({ mode: 'html', path: 'C:\\walls\\live.html' });
  assert.equal(instances.length, 2, '重复应用先关旧窗再建新窗');
  assert.equal(instances[0].closed, true, '旧窗必须已关闭，任一时刻至多一个壁纸窗');
  assert.ok(svc.isActive());

  svc.setWallpaper({ mode: 'off' });
  assert.equal(svc.isActive(), false, '关闭后窗口应销毁');
  assert.equal(store.getSettings().wallpaper.mode, 'off');
  assert.equal(store.getSettings().wallpaper.path, '');

  // 启动恢复：配置有效则恢复。
  store.setSettings({ wallpaper: { mode: 'html', path: 'C:\\walls\\live.html' } });
  const restored = svc.restore();
  assert.equal(restored.restored, true);
  assert.ok(svc.isActive());

  // 文件已被删除 → 自动回落关闭。
  svc.dispose();
  store.setSettings({ wallpaper: { mode: 'html', path: 'C:\\walls\\deleted.html' } });
  const missing = svc.restore();
  assert.equal(missing.restored, false);
  assert.equal(store.getSettings().wallpaper.mode, 'off', '文件缺失必须回落关闭');
});

test('ipc：wallpaper:pick 过滤器按类型路由，wallpaper:set 走服务', async () => {
  const ipcMain = makeIpcMain();
  const dialogCalls = [];
  const applied = [];
  const electron = {
    ipcMain,
    dialog: {
      showOpenDialog: async (win, options) => {
        dialogCalls.push(options);
        return { canceled: false, filePaths: ['C:\\walls\\bg.html'] };
      }
    }
  };
  const { IPC, registerAll } = loadWithElectron('main/ipc.js', electron);
  const deps = {
    winMgr: { send: () => {}, getPanelWindow: () => null },
    store: makeStore(),
    files: { search: () => [], status: () => ({}), rebuild: async () => ({}), open: async () => {} },
    todos: { list: () => [], add: () => ({}), toggle: () => ({}), remove: () => {} },
    ai: { chat: async () => ({}) },
    wallpaper: {
      setWallpaper: (payload) => {
        if (!['off', 'html', 'video'].includes(payload.mode)) {
          const error = new Error('壁纸模式只能是 off / html / video');
          error.code = 'E_INVALID_ARG';
          throw error;
        }
        applied.push(payload);
        return { mode: payload.mode, path: payload.path };
      }
    }
  };
  registerAll(deps);

  // electronShell() 在 handler 调用时才惰性 require('electron')，因此只在调用期间打桩。
  const originalLoad = Module._load;
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === 'electron') return electron;
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    await ipcMain.registry.get(IPC.WALLPAPER_PICK)({}, { kind: 'html' });
  } finally {
    Module._load = originalLoad;
  }
  assert.match(dialogCalls[0].title, /网页/);
  assert.ok(dialogCalls[0].filters.some((f) => f.extensions.includes('html')));

  const result = await ipcMain.registry.get(IPC.WALLPAPER_SET)({}, { mode: 'html', path: 'C:\\walls\\bg.html' });
  assert.equal(result.ok, true);
  assert.deepEqual(applied[0], { mode: 'html', path: 'C:\\walls\\bg.html' });

  const bad = await ipcMain.registry.get(IPC.WALLPAPER_SET)({}, { mode: 'weird', path: '' });
  assert.equal(bad.ok, false, '非法模式必须失败');
});

// ───────── 壁纸独立分区（第六轮增量）─────────

test('壁纸分区：VIEWS 含 wallpaper 子页，内置默认天气壁纸随包存在', () => {
  const { VIEWS } = loadWithElectron('main/constants.js', {});
  assert.ok(VIEWS.includes('apps'), '白名单必须包含顶部导航「应用」');
  assert.ok(VIEWS.includes('wallpaper'), '白名单必须保留壁纸子页（从应用进入）');
  assert.equal(VIEWS.length, 7, '白名单应为 聊天/待办/应用/角色/音乐/壁纸/设置 7 个（顶部仅显示 4 个，角色为应用子页）');

  const { BUNDLED_WALLPAPER } = loadWithElectron('main/wallpaper.js', {});
  assert.ok(/bundled[\\/]weather-wallpaper\.html$/.test(BUNDLED_WALLPAPER), '内置壁纸指向 bundled 目录');
  assert.ok(fs.existsSync(BUNDLED_WALLPAPER), '内置天气壁纸文件必须随包存在');
  const html = fs.readFileSync(BUNDLED_WALLPAPER, 'utf8');
  assert.ok(html.includes('<html') || html.includes('<!DOCTYPE'), '内置壁纸必须是合法 HTML');
});

test('壁纸分区：app:getState 下发 bundledWallpaper 绝对路径', async () => {
  const ipcMain = makeIpcMain();
  const { IPC, registerAll } = loadWithElectron('main/ipc.js', { ipcMain });
  const deps = {
    winMgr: { send: () => {} },
    store: makeStore(),
    files: { status: () => ({}), search: () => [], rebuild: async () => ({}), open: async () => {} },
    todos: { list: () => [], add: () => ({}), toggle: () => ({}), remove: () => {} },
    ai: { chat: async () => ({}) },
    net: { checkOnline: async () => ({ online: true }), cachedStatus: () => ({ online: true }) }
  };
  registerAll(deps);
  const state = await ipcMain.registry.get(IPC.APP_GET_STATE)({}, {});
  assert.equal(state.ok, true);
  assert.ok(typeof state.data.bundledWallpaper === 'string' && state.data.bundledWallpaper.length > 0,
    'getState 必须下发内置壁纸路径');
  assert.ok(fs.existsSync(state.data.bundledWallpaper), '下发的内置壁纸路径必须真实存在');
});
