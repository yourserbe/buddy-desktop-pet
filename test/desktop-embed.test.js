'use strict';

/**
 * 桌面嵌入桥测试（第十二轮增量）：
 * - 脚本构建（HWND 注入 / 非法句柄拒绝 / WorkerW 方案关键字齐全）；
 * - EncodedCommand 编码（UTF-16LE Base64）；
 * - attachWindow 行为（非 Windows / 非法窗口 / spawn 失败 / 超时 / EMBED_OK 判定）；
 * - wallpaper 接线（ready-to-show 后注入桩被调用，成功与否都不影响主流程）。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const ROOT = path.resolve(__dirname, '..');
const { createDesktopEmbed } = require('../main/desktop-embed');

test('desktop-embed.buildScript：HWND 注入且 WorkerW 方案关键字齐全', () => {
  const { buildScript } = createDesktopEmbed({ isWin: true });
  const script = buildScript(65537);
  assert.ok(script.includes('[IntPtr]65537'), '句柄必须被注入脚本');
  for (const key of ['Progman', '0x052C', 'WorkerW', 'SHELLDLL_DefView', 'SetParent', 'EnumWindows',
    'ShowWindow', 'MoveWindow', 'SetWindowPos', 'IsWindowVisible', 'EMBED_OK', 'EMBED_FAIL']) {
    assert.ok(script.includes(key), `脚本必须包含 ${key}`);
  }
  // 关键修复必须存在：
  assert.ok(/for \(int i = 0; i < 20/.test(script), 'WorkerW 生成是异步的，必须重试枚举');
  assert.ok(script.indexOf('SetParent') < script.indexOf('ShowWindow'), 'SetParent 后必须重新 ShowWindow');
  assert.ok(script.includes('IsUsable(target)'), '挂载点必须通过可见/全屏校验（隐形 WorkerW 是壁纸不可见元凶）');
  assert.ok(script.includes('"Progman"') && script.includes('FindWindowEx(progman'), '必须自适应 Progman 托管图标层的非标准结构');
  assert.ok(script.includes('new IntPtr(1)'), '必须 HWND_BOTTOM 压底保证图标层在其上');
  assert.throws(() => buildScript(0), /句柄/);
  assert.throws(() => buildScript(NaN), /句柄/);
});

test('desktop-embed.buildScript：Win10 不得挂进图标宿主，只挂 z 序更下的 WorkerW', () => {
  const { buildScript } = createDesktopEmbed({ isWin: true });
  const script = buildScript(65537);
  // 不能再出现旧逻辑：把图标宿主直接当挂载点（Win10 上会盖住图标/吞掉右键）。
  assert.ok(!script.includes('SetParent(hwnd, host)'), '禁止把图标宿主当壁纸父窗口');
  assert.ok(script.includes('target == iconHost'), '必须显式拒绝图标宿主');
  assert.ok(script.includes('FindWallpaperHost('), '必须先选独立的壁纸宿主');
  assert.ok(script.indexOf('FindWallpaperHost(') < script.indexOf('SetParent(hwnd, target)'),
    '必须先选出安全挂载点再改父窗口');
  // 顶层候选按 z 序取宿主之后的 WorkerW；Win11 备选走 Progman 中 DefView 之后的子窗口。
  assert.ok(script.includes('TopLevelHostBelow('), '必须支持 Win10 的顶层 WorkerW 结构');
  assert.ok(script.includes('FindWindowEx(progman, defView'), '必须支持 Win11 的 Progman 子窗口结构');
  assert.ok(!script.includes('PARENT_MISMATCH'),
    '不得用 GetParent(hwnd) == target 判定成功：跨进程 SetParent 在 Win11 可能只改 owner/z 序');
  assert.ok(script.includes('FindProgman()') && !script.includes('IntPtr progman = FindWindow('),
    'Progman 必须用 EnumWindows 定位（实测 FindWindow 在部分 Win11 返回 0）');
  assert.ok(script.includes('NO_SAFE_TARGET'), '找不到安全挂载点必须明确失败');
  // 0x052C 只在没有安全目标时才发，避免无谓扰动正常桌面。
  assert.ok(script.indexOf('target == IntPtr.Zero && progman != IntPtr.Zero') < script.indexOf('SendMessageTimeout(progman'),
    '只有找不到挂载点时才请求 Explorer 生成 WorkerW');
});

test('desktop-embed.encodeCommand：UTF-16LE Base64 可逆', () => {
  const { encodeCommand, buildScript } = createDesktopEmbed({ isWin: true });
  const script = buildScript(12345);
  const encoded = encodeCommand(script);
  assert.match(encoded, /^[A-Za-z0-9+/=]+$/, '必须是合法 Base64');
  assert.equal(Buffer.from(encoded, 'base64').toString('utf16le'), script, '解码后必须逐字节一致');
});

/** 构造可注入的 spawn 桩（捕获调用并模拟 close/error）。 */
function makeSpawnStub({ stdout = 'EMBED_OK\r\n', emitError = false, neverClose = false } = {}) {
  const calls = [];
  const children = [];
  function spawnStub(cmd, args, options) {
    calls.push({ cmd, args, options });
    const handlers = { data: [], close: [], error: [] };
    const child = {
      stdout: { on(ev, fn) { if (ev === 'data') handlers.data.push(fn); } },
      stderr: { on() {} },
      kill() { child.killed = true; },
      on(ev, fn) { if (handlers[ev]) handlers[ev].push(fn); }
    };
    children.push(child);
    if (!neverClose) {
      setImmediate(() => {
        if (emitError) {
          handlers.error.forEach((fn) => fn(new Error('spawn failed')));
          return;
        }
        handlers.data.forEach((fn) => fn(Buffer.from(stdout)));
        handlers.close.forEach((fn) => fn(0));
      });
    }
    return child;
  }
  return { spawnStub, calls, children };
}

/** 读句柄缓冲（低 32 位放 hwnd）。 */
function handleBuffer(hwnd) {
  const buf = Buffer.alloc(8);
  buf.writeUInt32LE(hwnd, 0);
  return buf;
}

test('desktop-embed.attachWindow：非 Windows / 非法窗口安全返回 false', async () => {
  const notWin = createDesktopEmbed({ isWin: false });
  assert.equal(await notWin.attachWindow({ getNativeWindowHandle: () => handleBuffer(1) }), false);
  const winEmbed = createDesktopEmbed({ isWin: true });
  assert.equal(await winEmbed.attachWindow(null), false);
  assert.equal(await winEmbed.attachWindow({}), false, '缺少 getNativeWindowHandle 必须 false');
  assert.equal(await winEmbed.attachWindow({
    getNativeWindowHandle: () => { throw new Error('boom'); }
  }), false, '取句柄异常必须 false');
});

test('desktop-embed.attachWindow：句柄为 0 / spawn 失败回落 false', async () => {
  const { spawnStub } = makeSpawnStub({ emitError: true });
  const embed = createDesktopEmbed({ isWin: true, spawn: spawnStub });
  assert.equal(await embed.attachWindow({ getNativeWindowHandle: () => handleBuffer(0) }), false, '句柄 0 必须 false');
  assert.equal(await embed.attachWindow({ getNativeWindowHandle: () => handleBuffer(65537) }), false, 'spawn error 必须 false');
});

test('desktop-embed.attachWindow：EMBED_OK 判定 true 且 spawn 参数正确', async () => {
  const { spawnStub, calls } = makeSpawnStub({ stdout: 'some-log\r\nEMBED_OK\r\n' });
  const embed = createDesktopEmbed({ isWin: true, spawn: spawnStub });
  assert.equal(await embed.attachWindow({ getNativeWindowHandle: () => handleBuffer(4242) }), true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cmd, 'powershell.exe');
  assert.ok(calls[0].args.includes('-EncodedCommand'));
  assert.ok(calls[0].args.includes('-NoProfile'));
  assert.equal(calls[0].options.windowsHide, true, '必须 windowsHide 防止控制台闪窗');
  const encodedIdx = calls[0].args.indexOf('-EncodedCommand');
  const decoded = Buffer.from(calls[0].args[encodedIdx + 1], 'base64').toString('utf16le');
  assert.ok(decoded.includes('[IntPtr]4242'), 'EncodedCommand 内必须含注入句柄');
});

test('desktop-embed.attachWindow：非 EMBED_OK 输出判定 false', async () => {
  const { spawnStub } = makeSpawnStub({ stdout: 'EMBED_FAIL\r\n' });
  const embed = createDesktopEmbed({ isWin: true, spawn: spawnStub });
  assert.equal(await embed.attachWindow({ getNativeWindowHandle: () => handleBuffer(100) }), false);
});

test('desktop-embed.attachWindow：超时杀进程回落 false', async () => {
  const { spawnStub, children } = makeSpawnStub({ neverClose: true });
  const embed = createDesktopEmbed({ isWin: true, spawn: spawnStub });
  assert.equal(await embed.attachWindow({ getNativeWindowHandle: () => handleBuffer(1000) }, { timeoutMs: 50 }), false);
  assert.equal(children[0].killed, true, '超时后必须 kill 子进程');
});

test('desktop-embed.attachWindow：诊断日志记录成功与失败', async () => {
  const logFile = path.join(__dirname, 'embed-log-test.log');
  fs.rmSync(logFile, { force: true });
  const okSpawn = makeSpawnStub({ stdout: 'EMBED_OK\r\n' });
  const okEmbed = createDesktopEmbed({ isWin: true, spawn: okSpawn.spawnStub, logFile });
  assert.equal(await okEmbed.attachWindow({ getNativeWindowHandle: () => handleBuffer(7) }), true);
  const failEmbed = createDesktopEmbed({ isWin: true, spawn: makeSpawnStub({ stdout: 'EMBED_FAIL' }).spawnStub, logFile });
  assert.equal(await failEmbed.attachWindow({ getNativeWindowHandle: () => handleBuffer(8) }), false);
  const content = fs.readFileSync(logFile, 'utf8');
  assert.ok(content.includes('result=OK'), '成功必须写日志');
  assert.ok(content.includes('result=FAIL'), '失败必须写日志');
  assert.ok(content.includes('hwnd=7'), '日志必须含句柄');
  fs.rmSync(logFile, { force: true });
});

test('desktop-embed.buildMonitorScript：HWND 注入且轮询 IsWindow', () => {
  const { buildMonitorScript } = createDesktopEmbed({ isWin: true });
  const script = buildMonitorScript(918273);
  assert.ok(script.includes('[IntPtr]918273'), '句柄必须被注入监控脚本');
  assert.ok(script.includes('IsWindow'), '必须轮询 IsWindow');
  assert.ok(script.includes('EMBED_DIED'), '死亡必须报告 EMBED_DIED');
  assert.throws(() => buildMonitorScript(0), /句柄/);
});

test('desktop-embed.monitorWindow：检测到 EMBED_DIED 触发 onDead', async () => {
  const { spawnStub } = makeSpawnStub({ stdout: 'EMBED_DIED\r\n' });
  const embed = createDesktopEmbed({ isWin: true, spawn: spawnStub, logFile: '' });
  const dead = [];
  embed.monitorWindow(555, { onDead: (hwnd) => dead.push(hwnd) });
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(dead, [555], '死亡必须携带句柄回调');
});

test('desktop-embed.monitorWindow：stop 后不再触发 onDead', async () => {
  const { spawnStub } = makeSpawnStub({ stdout: 'EMBED_DIED\r\n' });
  const embed = createDesktopEmbed({ isWin: true, spawn: spawnStub, logFile: '' });
  const dead = [];
  const ctrl = embed.monitorWindow(556, { onDead: (hwnd) => dead.push(hwnd) });
  ctrl.stop();
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(dead, [], '主动停止后不得回调');
});

test('desktop-embed.monitorWindow：非法句柄安全返回空控制器', () => {
  const embed = createDesktopEmbed({ isWin: true });
  const ctrl = embed.monitorWindow(0, { onDead: () => {} });
  assert.equal(typeof ctrl.stop, 'function');
  assert.doesNotThrow(() => ctrl.stop());
});

// ───────── wallpaper 接线 ─────────

/** BrowserWindow 桩（与 wallpaper.test.js 同款最小版）。 */
function makeFakeWindow() {
  const instances = [];
  class FakeWindow {
    constructor(options) {
      this.options = options;
      this.loadCalls = [];
      this.shownInactive = false;
      this.closed = false;
      this.mouseIgnores = [];
      this.webContents = { on() {}, setWindowOpenHandler() {} };
      instances.push(this);
    }
    loadFile(file, options) { this.loadCalls.push({ file, options }); return Promise.resolve(); }
    once(event, fn) { if (event === 'ready-to-show') this.readyFn = fn; }
    on() {}
    isDestroyed() { return this.closed; }
    showInactive() { this.shownInactive = true; }
    close() { this.closed = true; }
    setIgnoreMouseEvents(ignore) { this.mouseIgnores.push(ignore); }
    getNativeWindowHandle() { const buf = Buffer.alloc(8); buf.writeUInt32LE(4242, 0); return buf; }
    markReady() { if (this.readyFn) this.readyFn(); }
  }
  return { FakeWindow, instances };
}

const SCREEN = { getPrimaryDisplay: () => ({ bounds: { x: 0, y: 0, width: 1280, height: 720 } }) };

function makeStore() {
  const dir = fs.mkdtempSync(path.join(__dirname, 'embed-store-'));
  const { createStore } = require(path.join(ROOT, 'main/store'));
  return createStore(dir);
}

test('wallpaper：ready-to-show 后调用 embed.attachWindow（注入桩）', async () => {
  const { createWallpaperService } = loadWithElectron('main/wallpaper.js', {});
  const store = makeStore();
  const { FakeWindow, instances } = makeFakeWindow();
  const embedCalls = [];
  const htmlFile = path.join(__dirname, 'fixture-embed-wall.html');
  fs.writeFileSync(htmlFile, '<html><body>y</body></html>');
  const svc = createWallpaperService({
    store,
    BrowserWindow: FakeWindow,
    screen: SCREEN,
    existsSync: (p) => p === htmlFile,
    embed: {
      attachWindow: (win) => {
        embedCalls.push(win);
        return Promise.resolve(true);
      },
      monitorWindow: () => ({ stop() {} })
    }
  });
  svc.setWallpaper({ mode: 'html', path: htmlFile });
  assert.equal(embedCalls.length, 0, 'ready 之前不得嵌入');
  instances[0].markReady();
  assert.equal(instances[0].shownInactive, true, '先以非激活方式显示');
  await new Promise((r) => setImmediate(r));
  assert.equal(embedCalls.length, 1, '就绪后必须调用嵌入桥');
  assert.equal(embedCalls[0], instances[0], '嵌入的必须是壁纸窗自身');
  assert.deepEqual(instances[0].mouseIgnores, [false], '嵌入成功时保持壁纸可交互');
  fs.rmSync(htmlFile, { force: true });
  fs.rmSync(path.join(__dirname, 'embed-store-'), { recursive: true, force: true });
});

test('wallpaper：嵌入桌面失败时强制鼠标穿透，桌面图标与右键不被吞掉', async () => {
  const { createWallpaperService } = loadWithElectron('main/wallpaper.js', {});
  const store = makeStore();
  const { FakeWindow, instances } = makeFakeWindow();
  const htmlFile = path.join(__dirname, 'fixture-embed-fallback.html');
  fs.writeFileSync(htmlFile, '<html><body>fallback</body></html>');
  const svc = createWallpaperService({
    store,
    BrowserWindow: FakeWindow,
    screen: SCREEN,
    existsSync: (p) => p === htmlFile,
    embed: { attachWindow: () => Promise.resolve(false) }
  });
  svc.setWallpaper({ mode: 'html', path: htmlFile });
  instances[0].markReady();
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(instances[0].mouseIgnores, [true],
    '嵌入失败必须让出鼠标，否则 Win10 上普通全屏窗会挡住图标和右键');
  fs.rmSync(htmlFile, { force: true });
  fs.rmSync(path.join(__dirname, 'embed-store-'), { recursive: true, force: true });
});

test('wallpaper：embed.attachWindow 抛异常不影响壁纸展示', () => {
  const { createWallpaperService } = loadWithElectron('main/wallpaper.js', {});
  const store = makeStore();
  const { FakeWindow, instances } = makeFakeWindow();
  const htmlFile = path.join(__dirname, 'fixture-embed-wall2.html');
  fs.writeFileSync(htmlFile, '<html><body>z</body></html>');
  const svc = createWallpaperService({
    store,
    BrowserWindow: FakeWindow,
    screen: SCREEN,
    existsSync: (p) => p === htmlFile,
    embed: {
      attachWindow: () => { throw new Error('sync boom'); }
    }
  });
  svc.setWallpaper({ mode: 'html', path: htmlFile });
  assert.doesNotThrow(() => instances[0].markReady(), '嵌入桥同步异常必须被吞掉');
  assert.equal(instances[0].shownInactive, true, '异常不影响正常显示');
  fs.rmSync(htmlFile, { force: true });
  fs.rmSync(path.join(__dirname, 'embed-store-'), { recursive: true, force: true });
});

test('wallpaper：看门狗在壁纸窗意外销毁后自动重挂（桌面重建守护）', async () => {
  const { createWallpaperService } = loadWithElectron('main/wallpaper.js', {});
  const store = makeStore();
  const { FakeWindow, instances } = makeFakeWindow();
  const htmlFile = path.join(__dirname, 'fixture-embed-watchdog.html');
  fs.writeFileSync(htmlFile, '<html><body>w</body></html>');
  const svc = createWallpaperService({
    store,
    BrowserWindow: FakeWindow,
    screen: SCREEN,
    existsSync: (p) => p === htmlFile,
    watchdogIntervalMs: 30,
    embed: { attachWindow: () => Promise.resolve(true), monitorWindow: () => ({ stop() {} }) }
  });
  svc.setWallpaper({ mode: 'html', path: htmlFile });
  assert.equal(instances.length, 1);
  // 模拟系统重建桌面连带销毁壁纸窗（不经 closeWindow，窗口直接标记销毁）。
  instances[0].closed = true;
  assert.equal(svc.isActive(), false, '壁纸窗已被销毁');
  // 看门狗 30ms 一轮：应按当前配置自动重建并重新应用。
  await new Promise((r) => setTimeout(r, 120));
  assert.ok(instances.length >= 2, '看门狗必须自动重建壁纸窗');
  assert.equal(instances[instances.length - 1].loadCalls[0].file, htmlFile, '重建的窗口加载同一壁纸');
  assert.equal(svc.isActive(), true, '重建后壁纸恢复存活');
  // dispose 必须清理定时器（进程可正常退出）。
  svc.dispose();
  fs.rmSync(htmlFile, { force: true });
  fs.rmSync(path.join(__dirname, 'embed-store-'), { recursive: true, force: true });
});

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
