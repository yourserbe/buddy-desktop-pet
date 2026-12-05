'use strict';

/**
 * 定制增量基础设施回归：
 *  1. IPC 三处同步铁律 —— constants 枚举 ↔ preload 内联表/白名单方法 ↔ ipc handler。
 *  2. buddy://userdata/* 只读协议映射与路径穿越守卫（-403）。
 *
 * 本机无 Electron 二进制，全部通过 Module._load 注入最小桩完成。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

const ROOT = path.resolve(__dirname, '..');
const PRELOAD_SOURCE = fs.readFileSync(path.join(ROOT, 'preload', 'preload.js'), 'utf8');

/**
 * 在 electron 桩下加载模块。
 * @param {string} relativePath 相对根路径
 * @param {object} electronMock electron 桩
 * @returns {object} 模块导出
 */
function loadWithElectron(relativePath, electronMock) {
  const resolved = require.resolve(path.join(ROOT, relativePath));
  delete require.cache[resolved];
  const originalLoad = Module._load;
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === 'electron') return electronMock;
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    return require(resolved);
  } finally {
    Module._load = originalLoad;
  }
}

/** @returns {{handlers: Map, handle: Function, removeHandler: Function}} ipcMain 桩 */
function makeIpcMain() {
  const handlers = new Map();
  return {
    handlers,
    handle(channel, fn) { handlers.set(channel, fn); },
    removeHandler(channel) { handlers.delete(channel); }
  };
}

/** @returns {object} 精简依赖（registerAll 五项必需 + 新增两项可选） */
function makeDeps() {
  return {
    winMgr: { send() {}, moveBy() {}, drop: () => ({}), restore() {}, hideToTray() {}, openPanel() {} },
    store: {
      getSettings: () => ({ ai: { apiKey: '', model: '' }, indexDirs: [] }),
      maskSettings: () => ({ hasKey: false })
    },
    files: { status: () => ({ count: 0 }), search: () => [], rebuild: async () => ({ count: 0 }), open: async () => {} },
    todos: { list: () => [], add: () => ({}), toggle: () => ({}), remove: () => {} },
    ai: { chat: async () => ({}) }
  };
}

// ── 1. IPC 三处同步 ──

test('IPC 三处同步：constants 通道 ↔ preload 内联表 ↔ ipc handler 全覆盖', () => {
  const constants = require('../main/constants');
  const { IPC } = constants;

  // preload 内联表逐键逐值与常量一致。
  const match = PRELOAD_SOURCE.match(/const IPC = Object\.freeze\(\{([\s\S]*?)\}\);/);
  assert.ok(match, 'preload 必须内联 IPC 表');
  const inline = {};
  for (const line of match[1].split('\n')) {
    const item = line.match(/^\s*([A-Z][A-Z0-9_]*):\s*'([^']+)',?\s*$/);
    if (item) inline[item[1]] = item[2];
  }
  assert.deepEqual(inline, IPC);

  // 5 个新增请求通道必须有 handler；THEME_CHANGED 是推送，不得有 handler。
  const ipcMain = makeIpcMain();
  const ipc = loadWithElectron('main/ipc.js', { ipcMain });
  const registered = ipc.registerAll(makeDeps());
  for (const key of ['ROLE_ADD', 'ROLE_LIST', 'ROLE_REMOVE', 'THEME_SET']) {
    assert.ok(ipcMain.handlers.has(IPC[key]), `缺少 handler: ${IPC[key]}`);
    assert.ok(registered.has(IPC[key]));
  }
  assert.equal(ipcMain.handlers.has(IPC.THEME_CHANGED), false, '推送通道不得注册 handler');

  // 5 个新增白名单方法存在且 buddyAPI 冻结。
  const exposed = {};
  loadWithElectron('preload/preload.js', {
    contextBridge: { exposeInMainWorld: (key, api) => { exposed[key] = api; } },
    ipcRenderer: { invoke: async () => ({}), on() {}, removeListener() {} }
  });
  const api = exposed.buddyAPI;
  for (const method of ['roleAdd', 'roleList', 'roleRemove', 'themeSet', 'onThemeChanged']) {
    assert.equal(typeof api[method], 'function', `缺少 buddyAPI.${method}`);
  }
  assert.equal(Object.isFrozen(api), true);

  // 每个 IPC 键都被 preload 的 invoke/on 使用。
  const used = new Set();
  for (const item of PRELOAD_SOURCE.matchAll(/(?:invoke|on)\(IPC\.([A-Z][A-Z0-9_]*)/g)) used.add(item[1]);
  assert.deepEqual([...used].sort(), Object.keys(IPC).sort());
});

test('新增错误码与共享常量已登记，SKINS 白名单为五套（含 v3.6.3 小肥鱼）', () => {
  const c = require('../main/constants');
  for (const code of ['E_ROLE_INVALID', 'E_ROLE_NOT_FOUND', 'E_FILE_TOO_LARGE', 'E_IMAGE_DECODE']) {
    assert.equal(c.ERROR_CODES[code], code);
  }
  assert.deepEqual([...c.SKINS], ['rich-cat', 'scientist-cat', 'steampunk-cat', 'naiwa-frog', 'xiaofeiyu']);
  assert.equal(c.MAX_UPLOAD_BYTES, 10 * 1024 * 1024);
  assert.equal(c.MAX_IMAGE_EDGE, 1024);
  assert.equal(c.USER_SKIN_PREFIX, 'user:');
  assert.equal(c.petNameFor({ type: '2d', skin: 'user:11111111-1111-1111-1111-111111111111' }), 'Buddy');
});

// ── 2. userdata 只读协议 ──

test('buddy://userdata/* 只读映射：图片放行、穿越/非图片 -403', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-userdata-protocol-'));
  const userDataDir = path.join(dir, 'userData');
  const roleDir = path.join(userDataDir, 'user-roles');
  fs.mkdirSync(roleDir, { recursive: true });
  fs.writeFileSync(path.join(roleDir, 'avatar.png'), 'fake-png');
  // 避免启动阶段扫描真实桌面/文档目录。
  fs.writeFileSync(path.join(userDataDir, 'settings.json'), JSON.stringify({ indexDirs: [] }));

  /** @type {Function|null} */
  let protocolHandler = null;
  const ipcMain = makeIpcMain();
  class FakeWindow {
    constructor(options) {
      this.options = options;
      this.webContents = { isLoading: () => false, isDestroyed: () => false, send() {}, once() {} };
    }
    loadURL() {} show() {} hide() {} focus() {}
    isDestroyed() { return false; } isVisible() { return true; }
    getBounds() { return { x: 0, y: 0, width: 220, height: 260 }; }
    getPosition() { return [0, 0]; }
    setPosition() {} setOpacity() {} setIgnoreMouseEvents() {}
  }
  const electronMock = {
    app: {
      getPath: () => userDataDir,
      // 单实例保护：首个实例必须成功拿锁，否则 index.js 直接 quit。
      requestSingleInstanceLock: () => true,
      quit() {},
      whenReady: () => Promise.resolve(),
      on() {}
    },
    protocol: {
      registerSchemesAsPrivileged() {},
      registerFileProtocol(_scheme, handler) { protocolHandler = handler; }
    },
    ipcMain,
    BrowserWindow: FakeWindow,
    screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1280, height: 720 } }) },
    Notification: class { static isSupported() { return false; } },
    Tray: class { setToolTip() {} setContextMenu() {} on() {} },
    Menu: { buildFromTemplate: (t) => t },
    nativeImage: { createFromBuffer: () => ({}) }
  };

  loadWithElectron('main/index.js', electronMock);
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(typeof protocolHandler, 'function', '必须注册 buddy 协议处理器');

  /** @param {string} url 请求 URL @returns {object} 回调结果 */
  function request(url) {
    let result = null;
    protocolHandler({ url }, (value) => { result = value; });
    return result;
  }

  const base = 'buddy://userdata';
  // 合法图片放行。
  const ok = request(`${base}/user-roles/avatar.png`);
  assert.equal(ok.path, path.join(roleDir, 'avatar.png'));
  // 路径穿越：URL 会规范化裸 ..，故用百分号编码绕过规范化，验证 startsWith 守卫。
  assert.deepEqual(request(`${base}/%2e%2e%2fsecret.png`), { error: -403 });
  assert.deepEqual(request(`${base}/user-roles/%2e%2e%2f%2e%2e%2fsecret.png`), { error: -403 });
  // 非图片扩展名一律 -403（含 index.json / 脚本）。
  assert.deepEqual(request(`${base}/settings.json`), { error: -403 });
  assert.deepEqual(request(`${base}/user-roles/index.json`), { error: -403 });
  assert.deepEqual(request(`${base}/theme/evil.js`), { error: -403 });
  // 既有 buddy://app/* 行为保持：渲染资源仍可解析。
  const appResource = request('buddy://app/panel/panel.html');
  assert.equal(appResource.path, path.join(ROOT, 'renderer', 'panel', 'panel.html'));

  fs.rmSync(dir, { recursive: true, force: true });
});

// ── 3. 单实例保护（BugFix：双开桌宠） ──

test('单实例保护：未取得锁立即 quit 且不初始化；取得锁注册 second-instance 唤醒', async () => {
  /**
   * 构造 index.js 加载桩：whenReady 挂起以隔离模块顶层行为。
   * @param {boolean} lock requestSingleInstanceLock 返回值
   * @returns {{mock: object, state: object}} electron 桩与断言状态
   */
  function makeSingleInstanceMock(lock) {
    const state = {
      userDataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-single-')),
      quits: 0,
      events: [],
      protocolRegistered: false,
      ipcMain: makeIpcMain()
    };
    const mock = {
      app: {
        getPath: () => state.userDataDir,
        requestSingleInstanceLock: () => lock,
        quit: () => { state.quits += 1; },
        // 故意挂起：只验证模块顶层（锁 + second-instance 注册），不触发完整初始化。
        whenReady: () => new Promise(() => {}),
        on: (event) => { state.events.push(event); }
      },
      protocol: {
        registerSchemesAsPrivileged() {},
        registerFileProtocol() { state.protocolRegistered = true; }
      },
      ipcMain: state.ipcMain,
      BrowserWindow: class {},
      screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1280, height: 720 } }) },
      Notification: class { static isSupported() { return false; } },
      Tray: class { setToolTip() {} setContextMenu() {} on() {} },
      Menu: { buildFromTemplate: (t) => t },
      nativeImage: { createFromBuffer: () => ({}) }
    };
    return { mock, state };
  }

  await new Promise((resolve) => setImmediate(resolve));

  // 第二实例：未取得锁 → 立即 quit；不注册协议 / second-instance / IPC handler。
  const second = makeSingleInstanceMock(false);
  loadWithElectron('main/index.js', second.mock);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(second.state.quits, 1, '未取得锁必须调用 app.quit');
  assert.equal(second.state.protocolRegistered, false, '第二实例不得注册协议');
  assert.ok(!second.state.events.includes('second-instance'),
    '第二实例不得注册 second-instance 唤醒监听');
  assert.equal(second.state.ipcMain.handlers.size, 0, '第二实例不得注册任何 IPC handler');

  // 首个实例：取得锁 → 注册 second-instance 唤醒监听（宠物窗从托盘恢复）。
  const first = makeSingleInstanceMock(true);
  loadWithElectron('main/index.js', first.mock);
  assert.ok(first.state.events.includes('second-instance'),
    '首个实例必须监听 second-instance');
  assert.equal(first.state.quits, 0, '取得锁不得退出');

  fs.rmSync(second.state.userDataDir, { recursive: true, force: true });
  fs.rmSync(first.state.userDataDir, { recursive: true, force: true });
});

test('v3.4.4 鼠标穿透：PET_MOUSE_IGNORE handler 按负载转发给窗口服务', async () => {
  const { IPC } = require('../main/constants');
  const ipcMain = makeIpcMain();
  const calls = [];
  const deps = makeDeps();
  deps.winMgr.setMouseIgnored = (ignore) => calls.push(ignore);
  const ipc = loadWithElectron('main/ipc.js', { ipcMain });
  ipc.registerAll(deps);

  const handler = ipcMain.handlers.get(IPC.PET_MOUSE_IGNORE);
  assert.equal(typeof handler, 'function', '必须注册鼠标穿透 handler');
  const result = await handler(null, { ignore: true });
  assert.equal(result.ok, true);
  assert.deepEqual(result.data, { ok: true, ignore: true });
  assert.deepEqual(calls, [true]);

  await handler(null, { ignore: false });
  assert.deepEqual(calls, [true, false]);
});

test('v3.4.5 文件互动 IPC：place 开始动作走 handleRequest，动画回执仍走 rendererAction', async () => {
  const { IPC } = require('../main/constants');
  const ipcMain = makeIpcMain();
  const calls = [];
  const fileInteraction = {
    handleRequest: async (request) => {
      calls.push({ route: 'start', request });
      return { ok: true, action: request.action };
    },
    rendererAction: async (request) => {
      calls.push({ route: 'ack', request });
      return { ok: true, id: request.id };
    }
  };
  const ipc = loadWithElectron('main/ipc.js', {
    ipcMain,
    screen: { getCursorScreenPoint: () => ({ x: 321, y: 654 }) }
  });
  ipc.registerAll({ ...makeDeps(), fileInteraction });
  const handler = ipcMain.handlers.get(IPC.FILE_INTERACTION_ACTION);
  assert.equal(typeof handler, 'function');

  const placed = await handler(null, { action: 'place' });
  assert.equal(placed.ok, true);
  assert.equal(calls[0].route, 'start');
  assert.equal(calls[0].request.action, 'place');
  assert.equal(calls[0].request.x, 321);
  assert.equal(calls[0].request.y, 654);

  await handler(null, { id: 'carry-1', action: 'placeDropped' });
  assert.equal(calls[1].route, 'ack');
  assert.equal(calls[1].request.id, 'carry-1');
});
