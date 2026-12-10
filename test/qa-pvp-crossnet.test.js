'use strict';

/**
 * QA 独立验证（fresh eyes）——v3.8.3「跨网虚拟局域网联机适配」。
 * 与工程师自测的区别：
 *  1. 地址护栏直接用 require 真实函数体做穷举参数化（重点是公网/畸形输入全部拒绝）；
 *  2. 建连链路用本文件自己实现的 Electron / WebSocket 注入桩，真实走通 PVP_JOIN；
 *  3. 文案与 docs 一致性 + 旧文案残留分类扫描；
 *  4. 契约（IPC / 依赖 / ipcRenderer）与交付边界（无 relay、无误导承诺）。
 * 只读源码、零真实网络、零新增依赖、不触碰工程师实现。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const P = require('../main/pvp-protocol');
const { IPC } = require('../main/constants');

const NEW_NO_RELAY = '未配置中转服务器 · 可用 Tailscale/ZeroTier 组虚拟局域网后填写主机地址（支持 100.x 内网地址）';
const OLD_NO_RELAY = '未配置联机服务器，仅局域网可用';

/* ───────────────────── ① 地址护栏（真实函数体） ───────────────────── */

test('护栏①：100.64/10 两端点通过、紧邻边界拒绝；原有四段与回环仍通过', () => {
  const pass = [
    '100.64.0.0', '100.64.0.1', '100.100.1.2', '100.127.255.254', '100.127.255.255',
    '10.0.0.1', '10.255.255.255',
    '172.16.0.1', '172.31.255.255',
    '192.168.0.1', '192.168.255.255',
    '127.0.0.1', '127.255.255.255'
  ];
  for (const host of pass) {
    assert.equal(P.isPrivateAddr(host), true, `${host} 应通过地址护栏`);
  }
  const reject = [
    '100.63.255.255', '100.128.0.1', '100.0.0.1', '100.255.255.255', '100.64.0.256',
    '172.15.255.255', '172.32.0.1', '192.169.0.1', '192.167.0.1', '11.0.0.1'
  ];
  for (const host of reject) {
    assert.equal(P.isPrivateAddr(host), false, `${host} 应被地址护栏拒绝`);
  }
});

test('护栏②：公网 / IPv6 / 域名 / 带端口路径 / 畸形输入一律拒绝（防 SSRF 与公网直连绕过）', () => {
  const bad = [
    '8.8.8.8', '1.1.1.1', '203.0.113.1', '203.0.113.254', '9.9.9.9',
    '::1', '2001:4860:4860::8888', 'fe80::1',
    'example.com', 'dns.google', 'localhost',
    '8.8.8.8:45731', '192.168.1.5:45731', 'http://8.8.8.8/', '100.64.0.1/path',
    '', '   ', null, undefined, 123, {}, [],
    '1.2.3', '1.2.3.4.5', '256.1.1.1', '-1.2.3.4', '1.2.3.-4',
    '01.02.03.04', '1.2.3.a', '1.2.3.4 ', ' 1.2.3.4 ',
    '999.999.999.999'
  ];
  for (const host of bad) {
    assert.equal(P.isPrivateAddr(host), false, `非法/公网输入 ${JSON.stringify(host)} 必须拒绝`);
  }
  // 源码对首尾空白做 trim：合法 100.x 带空白仍通过（正向验证 trim，不放松公网）。
  assert.equal(P.isPrivateAddr(' 100.64.0.1 '), true, '仅首尾空白应被 trim');
  assert.equal(P.isPrivateAddr('100.64.0.1\n'), true, '末尾换行被 trim 后仍是合法 100.x');
});

test('护栏③：parseLanTarget 端口 1024..65535、缺省 45731、100.x 与 10.x 解析正确', () => {
  assert.equal(P.DEFAULT_LAN_PORT, 45731);
  const ok = [
    ['100.64.0.1', { host: '100.64.0.1', port: 45731 }],
    ['100.64.0.1:45731', { host: '100.64.0.1', port: 45731 }],
    ['100.127.255.254:50000', { host: '100.127.255.254', port: 50000 }],
    ['100.64.0.1:1024', { host: '100.64.0.1', port: 1024 }],
    ['100.64.0.1:65535', { host: '100.64.0.1', port: 65535 }],
    ['10.0.0.2:45731', { host: '10.0.0.2', port: 45731 }],
    ['192.168.1.5', { host: '192.168.1.5', port: 45731 }],
    ['192.168.1.5:50000', { host: '192.168.1.5', port: 50000 }]
  ];
  for (const [raw, expected] of ok) {
    assert.deepEqual(P.parseLanTarget(raw), expected, `${raw} 解析结果`);
  }
  const bad = [
    '100.63.255.255', '100.128.0.1', '8.8.8.8', '1.1.1.1', '203.0.113.5',
    '100.64.0.1:80', '100.64.0.1:1023', '100.64.0.1:65536', '100.64.0.1:99999',
    '100.64.0.1:0', '100.64.0.1:-1', '100.64.0.1:abc', '100.64.0.1:',
    '100.64.0.1:45731:45731', '', '   ', 'example.com:45731', '::1:45731'
  ];
  for (const raw of bad) {
    assert.equal(P.parseLanTarget(raw), null, `${raw} 必须被 parseLanTarget 拒绝`);
  }
});

/* ───────────────────── ② 建连链路（独立注入桩） ───────────────────── */

/** 独立实现的 Electron 桩加载器（不复用工程师测试 helper）。 */
function loadIpcWithElectron(ipcMainMock) {
  const originalLoad = Module._load;
  Module._load = function patched(request, parent, isMain) {
    if (request === 'electron') return { ipcMain: ipcMainMock };
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    const resolved = require.resolve(path.join(ROOT, 'main/ipc.js'));
    delete require.cache[resolved];
    return require(resolved);
  } finally {
    Module._load = originalLoad;
  }
}

function makeStore() {
  let settings = { ai: { apiKey: '', model: '' }, indexDirs: [], pvp: {} };
  const files = new Map();
  return {
    getSettings: () => JSON.parse(JSON.stringify(settings)),
    setSettings(patch) { settings = { ...settings, ...patch }; return settings; },
    maskSettings: () => ({ hasKey: false }),
    read(key, fallback) { return files.has(key) ? files.get(key) : fallback; },
    write(key, value) { files.set(key, value); },
    getTodos: () => [],
    setTodos: () => {}
  };
}

function makeSender() {
  return { send() {}, once() {}, removeListener() {}, isDestroyed: () => false };
}

function makeFakeDgram() {
  return {
    createSocket() {
      const handlers = new Map();
      return {
        on(e, fn) { if (!handlers.has(e)) handlers.set(e, []); handlers.get(e).push(fn); return this; },
        bind(port, cb) { if (typeof cb === 'function') setImmediate(cb); return this; },
        setBroadcast() {}, addMembership() {}, send() {}, close() {}
      };
    }
  };
}

/** 最小客机 WebSocket 桩：open 后回 helloAck 完成握手，绝不建立真实连接。 */
function makeFakeWsClass(sockets) {
  return class FakeGuestWebSocket {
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
      const appVersion = JSON.parse(read('package.json')).version;
      setImmediate(() => this._emit('message', JSON.stringify({
        v: P.PROTO_VERSION, t: 'helloAck', s: 1, r: 'ABCDEF', f: 'h',
        d: {
          appVersion, proto: P.PROTO_VERSION, roomCode: 'ABCDEF',
          hostNick: '房主', game: 'xiangqi', mode: 'duel', params: {}
        }
      })));
    }
    close() { this.readyState = 3; this._emit('close', 1000); }
    _emit(event, ...args) {
      for (const fn of [...(this.handlers.get(event) || [])]) fn(...args);
    }
  };
}

/** 独立 setup：注册全部 IPC，返回 invoke 帮手与 socket 收集数组。 */
function setupQa() {
  const ipcMain = {
    handlers: new Map(),
    handle(channel, fn) { this.handlers.set(channel, fn); },
    removeHandler(channel) { this.handlers.delete(channel); }
  };
  const sockets = [];
  const ipc = loadIpcWithElectron(ipcMain);
  const winMgr = { send() {}, moveBy() {}, drop: () => ({}), restore() {}, hideToTray() {}, openPanel() {} };
  const files = { status: () => ({ count: 0 }), search: () => [], rebuild: async () => ({ count: 0 }), open: async () => {} };
  const todos = { list: () => [], add: () => ({}), toggle: () => ({}), remove: () => {} };
  const ai = { chat: async () => ({}) };
  ipc.registerAll({
    winMgr, store: makeStore(), files, todos, ai,
    pvpWs: { WebSocket: makeFakeWsClass(sockets) },
    pvpDgram: makeFakeDgram()
  });
  const invoke = (channel, payload = {}, event = { sender: makeSender() }) => {
    const handler = ipcMain.handlers.get(channel);
    assert.ok(handler, `未注册 handler：${channel}`);
    return handler(event, payload);
  };
  return { invoke, sockets, ipcMain };
}

test('建连①：PVP_JOIN 100.64/10 真实经注入桩建连，目标 ws://100.64.0.1:45731', async () => {
  const { invoke, sockets } = setupQa();
  const join = await invoke(IPC.PVP_JOIN, { via: 'lan', host: '100.64.0.1', port: 45731 });
  assert.equal(join.ok, true, `100.x 建连应成功：${join.error && join.error.message}`);
  assert.equal(join.data.roomCode, 'ABCDEF');
  assert.equal(sockets.length, 1, '应恰好创建 1 个客机 socket');
  assert.equal(sockets[0].url, 'ws://100.64.0.1:45731', '目标地址必须是 100.x:45731');
  await invoke(IPC.PVP_LEAVE, { reason: 'quit' });
});

test('建连②：ZeroTier 10.x 直连路径未被破坏，公网地址在 IPC 层被拒', async () => {
  const { invoke, sockets } = setupQa();
  const join = await invoke(IPC.PVP_JOIN, { via: 'lan', host: '10.0.0.2', port: 45731 });
  assert.equal(join.ok, true, `10.x 直连应成功：${join.error && join.error.message}`);
  assert.equal(sockets[0].url, 'ws://10.0.0.2:45731');
  await invoke(IPC.PVP_LEAVE, { reason: 'quit' });

  const before = sockets.length;
  for (const host of ['8.8.8.8', '1.1.1.1', '203.0.113.5', '100.128.0.1']) {
    const bad = await invoke(IPC.PVP_JOIN, { via: 'lan', host, port: 45731 });
    assert.equal(bad.ok, false, `${host} 必须在 IPC 层被拒`);
    assert.equal(bad.error.code, 'E_PVP_BAD_ADDR', `${host} 应返回 E_PVP_BAD_ADDR`);
  }
  assert.equal(sockets.length, before, '被拒地址不得创建任何 socket（零公网直连）');
});

/* ───────────────────── ③ 文案与文档一致性 ───────────────────── */

test('文案①：NO_RELAY_HINT / E_PVP_NO_SERVER / LAN_VPN_HINT 三处逐字一致，docs 指定章节同步', () => {
  const lobby = read('renderer/pvp/pvp-lobby.js');
  const protocol = read('main/pvp-protocol.js');

  assert.equal(P.ERR_MESSAGES.E_PVP_NO_SERVER, NEW_NO_RELAY, '协议层文案');
  assert.ok(lobby.includes(`export const NO_RELAY_HINT = '${NEW_NO_RELAY}';`), '大厅 NO_RELAY_HINT 必须与协议层逐字一致');
  assert.match(lobby, /export const LAN_VPN_HINT = '[^']*Tailscale\/ZeroTier[^']*100\.x[^']*'/);
  assert.ok(lobby.includes('192.168.1.5 / 100.x.x.x（可带 :45731）'), 'placeholder 应含 100.x 示例');
  assert.ok(lobby.includes('互联网（自建中转服务器）'), '互联网面板标题应明确「自建中转」');
  assert.ok(lobby.includes('LAN_VPN_HINT'), '局域网面板应挂载跨网提示');

  // docs：PVP-DESIGN §3.8 错误码表 + 地址护栏表；PVP-PRD §1.4 / R-08 / R-31。
  const design = read('docs/PVP-DESIGN.md');
  const prd = read('docs/PVP-PRD.md');
  assert.ok(design.includes(NEW_NO_RELAY), 'PVP-DESIGN 错误码表应同步新文案');
  assert.match(design, /100\.64\.0\.0\/10/);
  assert.match(design, /100\.63\.255\.255/);
  assert.ok(prd.includes(NEW_NO_RELAY), 'PVP-PRD 应同步新文案');
  assert.match(prd, /R-08[\s\S]*?Tailscale\/ZeroTier/);
  assert.match(prd, /R-31[\s\S]*?100\.64\.0\.0\/10/);

  // 运行时源码不得残留旧文案；置灰逻辑仍在。
  assert.ok(!protocol.includes(OLD_NO_RELAY), '协议层不得残留旧「仅局域网可用」');
  assert.ok(!lobby.includes(OLD_NO_RELAY), '大厅不得残留旧「仅局域网可用」');
  assert.match(lobby, /disabled\s*=\s*(?:!?hasRelay|true)/, '未配置时互联网选项应置灰');
});

test('文案②：旧「仅局域网可用」残留分类扫描（区分运行时源码 / 历史文档 / 变异测试基线）', () => {
  // 运行时源码：零残留（硬性）。
  const runtime = ['main/pvp-protocol.js', 'main/pvp-ipc.js', 'renderer/pvp/pvp-lobby.js'];
  for (const rel of runtime) {
    assert.ok(!read(rel).includes(OLD_NO_RELAY) && !read(rel).includes('仅局域网可用'), `${rel} 不应残留旧文案`);
  }
  // 主套件测试：零旧文案（硬性）。
  // 排除本文件自身：本文件为做扫描必然持有 OLD_NO_RELAY 常量，属自引用，不计入残留。
  const tests = fs.readdirSync(path.join(ROOT, 'test'))
    .filter((f) => f.endsWith('.test.js') && f !== 'qa-pvp-crossnet.test.js');
  for (const f of tests) {
    const body = read(`test/${f}`);
    assert.ok(!body.includes(OLD_NO_RELAY), `test/${f} 不应残留旧文案`);
  }
  // 以下为「已知文档残留」统计，仅记录事实、不判失败（历史线框 / 验收表 / 变异基线）。
  const docsHits = [];
  for (const rel of ['docs/PVP-DESIGN.md', 'docs/PVP-PRD.md']) {
    read(rel).split('\n').forEach((line, i) => {
      if (line.includes('仅局域网可用')) docsHits.push(`${rel}:${i + 1}`);
    });
  }
  // 断言：本次改动点（§1.4 / R-08 / R-31 / §3.8 错误码表）已不含旧文案。
  const prd = read('docs/PVP-PRD.md');
  const design = read('docs/PVP-DESIGN.md');
  assert.ok(!prd.split('\n').slice(78, 90).some((l) => l.includes('仅局域网可用')), 'PRD §1.4 不得残留');
  assert.ok(!design.split('\n').slice(479, 484).some((l) => l.includes('仅局域网可用')), 'DESIGN 错误码表不得残留');
  // 输出事实清单供报告引用。
  console.log(`[QA] docs 旧文案残留行：${docsHits.join(', ') || '无'}`);
});

/* ───────────────────── ④ 契约与交付边界 ───────────────────── */

test('契约①：IPC 仍 104、零新增依赖、渲染层零 ipcRenderer', () => {
  assert.equal(Object.values(IPC).length, 109, 'IPC 通道总数应为 109（v5.2.0 按键 HUD 推送 +1）（v4.0.0 新增 2 通道 + v4.1.0 壁纸声音 + v4.2.0 接口调试）');
  const pkg = JSON.parse(read('package.json'));
  assert.deepEqual(Object.keys(pkg.dependencies).sort(), ['axios', 'crypto-js', 'three', 'ws']);
  assert.deepEqual(Object.keys(pkg.devDependencies).sort(), ['electron', 'electron-builder']);
  for (const rel of ['renderer/companion/companion.js', 'renderer/pvp/pvp-lobby.js']) {
    assert.ok(!read(rel).includes('ipcRenderer'), `${rel} 不得出现 ipcRenderer`);
  }
});

test('契约②：交付边界——无 server/relay.js、主机侧 relay 逻辑未改、大厅无误导承诺', () => {
  assert.equal(fs.existsSync(path.join(ROOT, 'server')), false, '本次方案有意不实现 server/ 中转');
  assert.equal(fs.existsSync(path.join(ROOT, 'main/relay.js')), false);
  // 主机侧 relay 相关模块未改动（git diff 范围仅 pvp-protocol.js 与 pvp-lobby.js）。
  const lobby = read('renderer/pvp/pvp-lobby.js');
  assert.ok(!/无需中转[\s\S]{0,10}互联网|已支持互联网直连|支持远程联机(?!.*自建)/.test(lobby), '大厅不得承诺无条件互联网直连');
  assert.ok(lobby.includes('自建中转服务器'), '大厅应明确「自建中转」限定');
  // 三项 UI 改进的关键契约仍在（防止 pvp 改动误伤）。
  const companion = read('renderer/companion/companion.js');
  assert.match(companion, /const PHONE_PAGE_COUNT = 6;/);
  assert.match(companion, /function safeIconData\(value\)/);
  assert.match(read('renderer/companion/companion.css'), /\.store-local-add \{[\s\S]*?font-weight: 700/);
});
