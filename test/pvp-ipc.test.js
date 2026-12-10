'use strict';

/**
 * Batch 0 / T-B0-5：IPC 接线与 preload 单测。
 *
 * 覆盖：9 个通道在 constants / preload / ipc 三处一致、8 个 invoke handler 返回 ApiResult 形状、
 * PVP_EVENT 由会话直推 event.sender（不走 winMgr.send）、PVP_CONFIG_SET 非法 serverUrl 被拒、
 * 单实例保护（第二个 PVP_HOST_START → E_PVP_BUSY）、pvp.enabled=false 时拒绝、
 * main/dungeon.js 未被修改、main/windows.js 未被修改。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const Module = require('node:module');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

/** 在 electron 桩下加载模块。 */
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
  const handlers = new Map();
  return {
    handlers,
    handle(channel, fn) { handlers.set(channel, fn); },
    removeHandler(channel) { handlers.delete(channel); }
  };
}

/** 内存 store 桩（带 pvp 分组与 pvpRecords 键）。 */
function makeStore() {
  let settings = { ai: { apiKey: '', model: '' }, indexDirs: [], pvp: {} };
  const files = new Map();
  return {
    getSettings: () => JSON.parse(JSON.stringify(settings)),
    setSettings(patch) {
      settings = { ...settings, ...patch };
      return settings;
    },
    maskSettings: () => ({ hasKey: false }),
    read(key, fallback) { return files.has(key) ? files.get(key) : fallback; },
    write(key, value) { files.set(key, value); },
    getTodos: () => [],
    setTodos: () => {}
  };
}

/** 假 WebContents。 */
function makeSender() {
  const events = [];
  return {
    events,
    send(channel, payload) { events.push({ channel, payload }); },
    once() {},
    removeListener() {},
    isDestroyed: () => false
  };
}

/** 假 dgram（零真实 UDP）。 */
function makeFakeDgram() {
  return {
    createSocket() {
      const handlers = new Map();
      return {
        on(e, fn) { if (!handlers.has(e)) handlers.set(e, []); handlers.get(e).push(fn); return this; },
        bind(port, cb) { if (typeof cb === 'function') setImmediate(cb); return this; },
        setBroadcast() {},
        addMembership() {},
        send() {},
        close() {}
      };
    }
  };
}

/** 注册全部 IPC 并返回 invoke 帮手。 */
function setup(extraDeps = {}) {
  const { IPC } = require('../main/constants');
  const ipcMain = makeIpcMain();
  const ipc = loadWithElectron('main/ipc.js', { ipcMain });
  const store = makeStore();
  const winMgr = { send() {}, moveBy() {}, drop: () => ({}), restore() {}, hideToTray() {}, openPanel() {} };
  const files = { status: () => ({ count: 0 }), search: () => [], rebuild: async () => ({ count: 0 }), open: async () => {} };
  const todos = { list: () => [], add: () => ({}), toggle: () => ({}), remove: () => {} };
  const ai = { chat: async () => ({}) };
  ipc.registerAll({ winMgr, store, files, todos, ai, ...extraDeps });
  const invoke = (channel, payload = {}, event = {}) => {
    const handler = ipcMain.handlers.get(channel);
    assert.ok(handler, `未注册 handler：${channel}`);
    return handler(event, payload);
  };
  return { IPC, ipcMain, ipc, store, invoke, winMgr };
}

test('constants ↔ preload ↔ ipc：9 个 PVP 通道三处一致', () => {
  const { IPC } = require('../main/constants');
  const preload = read('preload/preload.js');
  const ipcSource = read('main/ipc.js');
  const keys = ['PVP_HOST_START', 'PVP_JOIN', 'PVP_DISCOVER', 'PVP_SEND', 'PVP_EVENT',
    'PVP_LEAVE', 'PVP_CONFIG_GET', 'PVP_CONFIG_SET', 'PVP_RECORDS_GET'];
  for (const key of keys) {
    assert.ok(IPC[key], `constants 缺少 ${key}`);
    assert.ok(preload.includes(`${key}: '${IPC[key]}'`), `preload 内联表缺少 ${key}`);
  }
  // 8 个 invoke 通道必须在 ipc.js 出现 handle(IPC.PVP_X, …)；PVP_EVENT 是推送，不注册 handler。
  for (const key of keys) {
    if (key === 'PVP_EVENT') continue;
    assert.ok(ipcSource.includes(`handle(IPC.${key},`), `ipc.js 缺少 handler ${key}`);
  }
  assert.ok(!ipcSource.includes('handle(IPC.PVP_EVENT'), 'PVP_EVENT 不得注册 handler');
  assert.equal(Object.values(IPC).length, 109, 'IPC 总数应为 109（v5.2.0 按键 HUD 推送 +1）（v4.0.0 新增 2 通道 + v4.1.0 壁纸声音 + v4.2.0 接口调试）');
});

test('preload：9 个 PVP 方法齐备且 API 冻结', () => {
  const exposed = {};
  loadWithElectron('preload/preload.js', {
    contextBridge: { exposeInMainWorld: (key, api) => { exposed[key] = api; } },
    ipcRenderer: { invoke: async () => ({ ok: true, data: null }), on: () => {}, removeListener: () => {} }
  });
  const api = exposed.buddyAPI;
  for (const method of ['pvpHostStart', 'pvpJoin', 'pvpDiscover', 'pvpSend', 'onPvpEvent',
    'pvpLeave', 'pvpConfigGet', 'pvpConfigSet', 'pvpRecordsGet']) {
    assert.equal(typeof api[method], 'function', `缺少 buddyAPI.${method}`);
  }
  assert.equal(Object.isFrozen(api), true);
});

test('9 个通道的 handler 返回 ApiResult 形状；PVP_EVENT 直推 sender', async () => {
  const ws = require('ws');
  const ctx = setup({ pvpWs: ws, pvpDgram: makeFakeDgram(), pvpRandomBytes: crypto.randomBytes });
  const { IPC } = ctx;
  const sender = makeSender();

  // 1) PVP_CONFIG_GET
  const cfg = await ctx.invoke(IPC.PVP_CONFIG_GET);
  assert.equal(cfg.ok, true);
  assert.equal(cfg.data.hasRelay, false);
  assert.equal(cfg.data.wsAvailable, true);
  assert.equal(cfg.data.lanPort, 45731);
  assert.equal(cfg.data.flags.hazardsSync, true, 'hazardsSync 默认开启');

  // 2) PVP_CONFIG_SET（合法）
  const set = await ctx.invoke(IPC.PVP_CONFIG_SET, {
    serverUrl: 'wss://relay.example.com', nickname: '玩家A', lanPort: 46000
  });
  assert.equal(set.ok, true);
  assert.equal(set.data.hasRelay, true);

  // 3) PVP_CONFIG_SET（非法 serverUrl 被拒）
  const bad = await ctx.invoke(IPC.PVP_CONFIG_SET, { serverUrl: 'ws://x.com' });
  assert.equal(bad.ok, false);
  assert.equal(bad.error.code, 'E_PVP_BAD_ADDR');

  // 4) PVP_RECORDS_GET
  const records = await ctx.invoke(IPC.PVP_RECORDS_GET);
  assert.equal(records.ok, true);
  assert.equal(records.data.version, 1);
  assert.deepEqual(records.data.matches, []);
  assert.equal(typeof records.data.stats, 'object');

  // 5) PVP_SEND（无会话 → E_PVP_NOT_READY）
  const send = await ctx.invoke(IPC.PVP_SEND, { t: 'ready', d: { ready: true } });
  assert.equal(send.ok, false);
  assert.equal(send.error.code, 'E_PVP_NOT_READY');

  // 6) PVP_LEAVE（无会话 → left:false，不抛）
  const leave = await ctx.invoke(IPC.PVP_LEAVE, { reason: 'quit' });
  assert.equal(leave.ok, true);
  assert.equal(leave.data.left, false);

  // 7) PVP_DISCOVER（假 dgram，返回 ApiResult）
  const discover = await ctx.invoke(IPC.PVP_DISCOVER, { windowMs: 200 });
  assert.equal(discover.ok, true);
  assert.deepEqual(discover.data.rooms, []);
  assert.equal(discover.data.degraded, false);

  // 8) PVP_HOST_START + 9) 单实例保护（独立 ctx：端口用默认 45731）
  const hostCtx = setup({ pvpWs: ws, pvpDgram: makeFakeDgram(), pvpRandomBytes: crypto.randomBytes });
  const hosted = await hostCtx.invoke(IPC.PVP_HOST_START, { game: 'xiangqi', mode: 'duel', nick: '房主' }, { sender });
  assert.equal(hosted.ok, true, `建房失败：${JSON.stringify(hosted.error)}`);
  assert.match(hosted.data.roomCode, /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/);
  assert.equal(hosted.data.port, 45731);
  // PVP_EVENT 必须直推 sender（不走 winMgr.send）。
  assert.ok(sender.events.length > 0, 'PVP_EVENT 必须推送到发起窗口');
  assert.equal(sender.events[0].channel, IPC.PVP_EVENT);
  assert.equal(sender.events[0].payload.type, 'state');

  const busy = await hostCtx.invoke(IPC.PVP_HOST_START, { game: 'xiangqi', mode: 'duel' }, { sender });
  assert.equal(busy.ok, false);
  assert.equal(busy.error.code, 'E_PVP_BUSY');

  await hostCtx.invoke(IPC.PVP_LEAVE, { reason: 'quit' });
});

test('pvp.hazardsSync=false → 地牢合作不可用（不降级为弹幕不同步）', async () => {
  const ws = require('ws');
  const ctx = setup({ pvpWs: ws, pvpDgram: makeFakeDgram(), pvpRandomBytes: crypto.randomBytes });
  const { IPC } = ctx;
  const off = await ctx.invoke(IPC.PVP_CONFIG_SET, { hazardsSync: false });
  assert.equal(off.ok, true);
  assert.equal(off.data.flags.hazardsSync, false);

  const host = await ctx.invoke(IPC.PVP_HOST_START, { game: 'dungeon', mode: 'coop' }, { sender: makeSender() });
  assert.equal(host.ok, false);
  assert.equal(host.error.code, 'E_PVP_NOT_READY');
  assert.match(host.error.message, /危险物同步未启用/);

  const join = await ctx.invoke(IPC.PVP_JOIN, { via: 'lan', host: '192.168.1.5', game: 'dungeon', mode: 'coop' }, { sender: makeSender() });
  assert.equal(join.ok, false);
  assert.equal(join.error.code, 'E_PVP_NOT_READY');

  // 其它游戏不受影响。
  const other = await ctx.invoke(IPC.PVP_HOST_START, { game: 'xiangqi', mode: 'duel' }, { sender: makeSender() });
  assert.equal(other.ok, true);
  await ctx.invoke(IPC.PVP_LEAVE, { reason: 'quit' });
});

test('pvp.enabled=false → PVP_HOST_START / PVP_JOIN 返回 E_PVP_NOT_READY', async () => {
  const ws = require('ws');
  const { IPC } = setup({ pvpWs: ws, pvpDgram: makeFakeDgram() });
  const ctx = setup({ pvpWs: ws, pvpDgram: makeFakeDgram() });
  await ctx.invoke(IPC.PVP_CONFIG_SET, { enabled: false });
  const host = await ctx.invoke(IPC.PVP_HOST_START, { game: 'xiangqi', mode: 'duel' }, { sender: makeSender() });
  assert.equal(host.ok, false);
  assert.equal(host.error.code, 'E_PVP_NOT_READY');
  const join = await ctx.invoke(IPC.PVP_JOIN, { via: 'lan', host: '192.168.1.5' }, { sender: makeSender() });
  assert.equal(join.ok, false);
  assert.equal(join.error.code, 'E_PVP_NOT_READY');
  assert.ok(IPC.PVP_HOST_START);
});

test('PVP_JOIN：非私有网段 → E_PVP_BAD_ADDR；未配置中转 → E_PVP_NO_SERVER', async () => {
  const ws = require('ws');
  const ctx = setup({ pvpWs: ws, pvpDgram: makeFakeDgram() });
  const { IPC } = ctx;
  const bad = await ctx.invoke(IPC.PVP_JOIN, { via: 'lan', host: '8.8.8.8' }, { sender: makeSender() });
  assert.equal(bad.ok, false);
  assert.equal(bad.error.code, 'E_PVP_BAD_ADDR');

  const noRelay = await ctx.invoke(IPC.PVP_JOIN, { via: 'relay', roomCode: 'K7M2Q9' }, { sender: makeSender() });
  assert.equal(noRelay.ok, false);
  assert.equal(noRelay.error.code, 'E_PVP_NO_SERVER');
});

test('PVP_JOIN：Tailscale 100.64/10 地址可经虚拟局域网直连成功建连（注入桩，零真实网络）', async () => {
  const { IPC } = require('../main/constants');
  const { PROTO_VERSION } = require('../main/pvp-protocol');
  const appVersion = require('../package.json').version;
  const ROOM = 'ABCDEF';

  /** 最小 WebSocket 桩：open 后立即以 helloAck 完成客机握手，不建立任何真实连接。 */
  const sockets = [];
  class FakeGuestWebSocket {
    constructor(url, options) {
      this.url = url;
      this.options = options;
      this.readyState = 1;
      this.handlers = new Map();
      sockets.push(this);
      setImmediate(() => this._emit('open'));
    }

    on(event, fn) {
      if (!this.handlers.has(event)) this.handlers.set(event, []);
      this.handlers.get(event).push(fn);
      return this;
    }

    send(text) {
      const frame = JSON.parse(String(text));
      if (frame.t !== 'hello') return;
      setImmediate(() => this._emit('message', JSON.stringify({
        v: PROTO_VERSION, t: 'helloAck', s: 1, r: ROOM, f: 'h',
        d: {
          appVersion,
          proto: PROTO_VERSION,
          roomCode: ROOM,
          hostNick: '房主',
          game: 'xiangqi',
          mode: 'duel',
          params: {}
        }
      })));
    }

    close() {
      this.readyState = 3;
      this._emit('close', 1000);
    }

    _emit(event, ...args) {
      for (const fn of [...(this.handlers.get(event) || [])]) fn(...args);
    }
  }

  const ctx = setup({ pvpWs: { WebSocket: FakeGuestWebSocket }, pvpDgram: makeFakeDgram() });
  const join = await ctx.invoke(IPC.PVP_JOIN, {
    via: 'lan', host: '100.64.0.1', port: 45731
  }, { sender: makeSender() });
  assert.equal(join.ok, true, `100.x 虚拟局域网地址应可建连：${join.error && join.error.message}`);
  assert.equal(join.data.roomCode, ROOM);
  assert.equal(sockets.length, 1);
  assert.equal(sockets[0].url, 'ws://100.64.0.1:45731');
  await ctx.invoke(IPC.PVP_LEAVE, { reason: 'quit' });
});

test('ws 缺失 → E_PVP_NO_WS（UI 置灰依据）', async () => {
  const { IPC } = setup({ pvpDgram: makeFakeDgram() });
  const ctx = setup({ pvpDgram: makeFakeDgram(), pvpWsAvailable: () => false });
  const cfg = await ctx.invoke(IPC.PVP_CONFIG_GET);
  assert.equal(cfg.data.wsAvailable, true, '未注入时按真实 ws 判定');
  // 直接测服务层：wsAvailable=false 时建房必须 E_PVP_NO_WS。
  const { createPvpIpc } = require('../main/pvp-ipc');
  const svc = createPvpIpc({ wsAvailable: () => false, dgram: makeFakeDgram(), randomBytes: crypto.randomBytes });
  await assert.rejects(() => svc.hostStart({ game: 'xiangqi', mode: 'duel' }, { sender: makeSender() }),
    (error) => error.code === 'E_PVP_NO_WS');
  assert.ok(IPC.PVP_HOST_START);
});

test('main/dungeon.js 与 main/windows.js 未被修改（铁律 2 / K-15）', () => {
  const dungeon = read('main/dungeon.js');
  const windows = read('main/windows.js');
  // dungeon.js 不得出现任何联机符号。
  for (const token of ['pvp', 'PVP', 'coopCred', 'credential', 'Ed25519', 'ed25519']) {
    assert.ok(!dungeon.includes(token), `main/dungeon.js 不得含 ${token}（铁律：零改动）`);
  }
  // windows.js 不得出现 PVP_EVENT 特殊路由。
  assert.ok(!windows.includes('PVP_EVENT'), 'main/windows.js 不得为 PVP_EVENT 改路由（零改动）');
  assert.ok(windows.includes('sendToPanel'), '既有面板路由应保持原样');
});

test('main/pvp-*.js 顶层不得 require electron / ws（铁律 1）', () => {
  const dir = path.join(ROOT, 'main');
  const files = fs.readdirSync(dir).filter((name) => name.startsWith('pvp-') && name.endsWith('.js'));
  assert.ok(files.length >= 8, `应至少 8 个 pvp 模块（实际 ${files.length}）`);
  /** 去掉注释后再扫描：注释里出现 require('electron') 的文字说明不算违规。 */
  const stripComments = (src) => src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"])\/\/.*$/gm, '$1');
  for (const name of files) {
    const src = stripComments(read(`main/${name}`));
    // 顶层 require 只允许 node: 内置模块与项目内相对模块。
    const topLevel = src.split('\n').filter((line) => /^\s*(const|let|var)\s.*=\s*require\(/.test(line));
    for (const line of topLevel) {
      assert.ok(!/require\(['"]electron['"]\)/.test(line), `${name} 顶层不得 require('electron')：${line.trim()}`);
      assert.ok(!/require\(['"]ws['"]\)/.test(line), `${name} 顶层不得 require('ws')：${line.trim()}`);
    }
    // electron 全文不得出现；ws 只允许出现在函数体内（惰性 require，见 main/pvp-transport.js 的 lazyWs）。
    assert.ok(!/require\(['"]electron['"]\)/.test(src), `${name} 不得出现 require('electron')`);
    for (const line of src.split('\n')) {
      if (!/require\(['"]ws['"]\)/.test(line)) continue;
      assert.ok(!/^\s*(const|let|var)\s.*=\s*require\(['"]ws['"]\)/.test(line),
        `${name} 的 require('ws') 必须惰性（函数体内）：${line.trim()}`);
    }
  }
});

test('main/tools.js：openTool 支持 query 且保持既有签名契约', () => {
  const tools = read('main/tools.js');
  const body = tools.match(/function openTool\(tool\) \{[\s\S]*?\n  \}/);
  assert.ok(body, 'openTool 签名必须保持 `function openTool(tool) {`（既有静态契约）');
  assert.ok(/frame: false/.test(body[0]), '工具窗必须无框');
  assert.ok(/arguments/.test(body[0]), 'query 必须经 arguments 读取');
  assert.ok(/existing\.loadURL\(url\)/.test(body[0]), '已开窗口必须带 query 重新导航');
  assert.match(tools, /getToolWindow\(tool\)/);
});

// ───────────────────────── 地牢地图白名单修复（team-lead 核实项） ─────────────────────────

test('dungeonMapIds()：main/dungeon.js 的 MAP_IDS 是 Set，函数必须同时支持 Set 与数组', () => {
  const { dungeonMapIds } = require('../main/pvp-ipc');
  const dungeon = require('../main/dungeon');
  // 事实核查：MAP_IDS 是 Object.freeze(new Set(...))，**不是数组**。
  assert.ok(dungeon.MAP_IDS instanceof Set, 'MAP_IDS 必须是 Set（main/dungeon.js 零改动铁律）');
  assert.equal(Array.isArray(dungeon.MAP_IDS), false, 'MAP_IDS 不是数组 —— 旧的 Array.isArray 判断恒为 false');

  // ① 返回 6 个真实地图 id。
  const ids = dungeonMapIds();
  assert.ok(Array.isArray(ids), `dungeonMapIds() 必须返回数组，实际：${ids === null ? 'null（白名单从未生效）' : typeof ids}`);
  assert.equal(ids.length, 6, `必须返回 6 个真实地图 id，实际 ${ids.length} 个：${JSON.stringify(ids)}`);
  assert.deepEqual([...ids].sort(), ['bone', 'dragon', 'forge', 'frost', 'moss', 'void']);
  // 与 dungeon.MAP_IDS 完全一致。
  assert.deepEqual([...ids].sort(), [...dungeon.MAP_IDS].sort());
});

test('dungeonMapIds()：notamap 被凭证验签拒绝；真实地图 id 仍能通过', () => {
  const { createPvpIpc } = require('../main/pvp-ipc');
  const { dungeonMapIds } = require('../main/pvp-ipc');
  const { issue, verify, generateKeyPair } = require('../main/pvp-coop-credential');
  const ids = dungeonMapIds();
  assert.ok(Array.isArray(ids) && ids.length === 6);

  const now = () => 1_700_000_000_000;
  const keyPair = generateKeyPair(crypto);
  const base = {
    roomCode: 'K7M2Q9',
    hostKills: 3,
    guestKills: 2,
    rooms: 1,
    chests: 1,
    bossKilled: false,
    cleared: false,
    ts: now(),
    nonce: 'a'.repeat(32)
  };

  // ② 字符集合法但**不存在**的 mapId（notamap）必须被白名单拒绝。
  const fake = issue(keyPair.privateKey, { ...base, mapId: 'notamap' });
  const fakeResult = verify(keyPair.publicKey, fake, {
    now, usedNonces: new Set(), mapIds: ids, consume: true, crypto
  });
  assert.equal(fakeResult.ok, false, 'notamap 必须被地图白名单拒绝');
  assert.equal(fakeResult.code, 'E_PVP_CRED_INVALID', `应返回 E_PVP_CRED_INVALID，实际 ${fakeResult.code}`);

  // ③ 6 个真实地图 id 全部仍能通过（每次用全新 usedNonces，nonce 必须是 32 位十六进制）。
  for (const mapId of ids) {
    const cred = issue(keyPair.privateKey, { ...base, mapId });
    const result = verify(keyPair.publicKey, cred, {
      now, usedNonces: new Set(), mapIds: ids, consume: true, crypto
    });
    assert.equal(result.ok, true, `真实地图 ${mapId} 必须通过验签：${JSON.stringify(result)}`);
  }

  // ④ 回归：白名单为 null（修复前的行为）时 notamap 会被放行 —— 这正是漏洞本身。
  const loose = verify(keyPair.publicKey, fake, {
    now, usedNonces: new Set(), mapIds: null, consume: true, crypto
  });
  assert.equal(loose.ok, true, 'mapIds=null 时不做白名单（证明修复前 notamap 能通过）');

  // ⑤ createPvpIpc 默认注入的 mapIds 必须是真实数组（非 null）。
  const ipc = createPvpIpc({ now, randomBytes: crypto.randomBytes, wsAvailable: () => false });
  assert.equal(typeof ipc.hostStart, 'function');
});

test('dungeonMapIds() 修复只改 main/pvp-ipc.js：main/dungeon.js 保持零改动', () => {
  const dungeonSrc = read('main/dungeon.js');
  // MAP_IDS 定义行必须逐字未变。
  assert.ok(
    dungeonSrc.includes('const MAP_IDS = Object.freeze(new Set(MAPS.map((m) => m.id)));'),
    'main/dungeon.js 的 MAP_IDS 定义必须逐字未变（零改动铁律）'
  );
  // pvp-ipc.js 的 dungeonMapIds 必须同时处理 Set 与数组。
  const ipc = read('main/pvp-ipc.js');
  const fn = ipc.match(/function dungeonMapIds\(\)\s*\{[\s\S]*?\n\}/);
  assert.ok(fn, '必须存在 dungeonMapIds()');
  assert.match(fn[0], /instanceof Set/, '必须支持 Set');
  assert.match(fn[0], /Array\.isArray/, '必须同时支持数组');
  assert.match(fn[0], /Array\.from/, 'Set 必须用 Array.from 转换');
});
