'use strict';

/**
 * Batch 0 / T-B0-4：会话 / 房间状态机单测（注入假 socket，无真实网络、无显示器）。
 *
 * 覆盖：建房 → 加入 → 握手 → 准备 → 开局全路径、版本不一致拒绝、
 * 连续 10 条非法断开并判负、9 条非法 + 1 条合法清零、seq 乱序丢弃、
 * 心跳 3 次丢包判断线、120s / 30s 重连窗口边界、房间已满、开局后拒绝加入、
 * 合作凭证签发 → 验签 → coopSettleReady、PVP_EVENT 直推 event.sender。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const ws = require('ws');
const { PvpSession, RECONNECT_WINDOW_TURN_MS, RECONNECT_WINDOW_REALTIME_MS } = require('../main/pvp-session');
const { createWsClient } = require('../main/pvp-transport');
const { encode, PROTO_VERSION } = require('../main/pvp-protocol');

// ───────────────────────── 假 ws / 假 dgram / 手动时钟 ─────────────────────────

/**
 * 内存版 ws 模块：WebSocketServer + WebSocket 走内存管道，无真实端口。
 * @param {{takenPorts?: number[]}} [opts] 配置
 * @returns {object} 假 ws 模块
 */
function makeFakeWs(opts = {}) {
  const takenPorts = new Set(opts.takenPorts || []);
  /** @type {Array<object>} */
  const servers = [];
  let nextPort = 50000;

  class FakeSocket {
    constructor() {
      this.readyState = 0;
      this.handlers = new Map();
      this.peer = null;
    }

    on(event, fn) {
      if (!this.handlers.has(event)) this.handlers.set(event, []);
      this.handlers.get(event).push(fn);
      return this;
    }

    once(event, fn) {
      const wrap = (...args) => {
        this.removeListener(event, wrap);
        fn(...args);
      };
      return this.on(event, wrap);
    }

    removeListener(event, fn) {
      const list = this.handlers.get(event);
      if (!list) return;
      const index = list.indexOf(fn);
      if (index >= 0) list.splice(index, 1);
    }

    send(data) {
      if (this.readyState !== 1 || !this.peer) return;
      this.peer._recv(String(data));
    }

    close(code = 1000) {
      if (this.readyState === 3) return;
      this.readyState = 3;
      this._emit('close', code);
      const peer = this.peer;
      if (peer && peer.readyState !== 3) {
        peer.readyState = 3;
        peer._emit('close', code);
      }
    }

    terminate() {
      this.close(1006);
    }

    _emit(event, ...args) {
      for (const fn of [...(this.handlers.get(event) || [])]) fn(...args);
    }

    _recv(data) {
      this._emit('message', data, false);
    }
  }

  class FakeServer {
    constructor(options = {}) {
      this.options = options;
      this.handlers = new Map();
      this.closed = false;
      this.port = options.port === 0 ? (nextPort += 1) : options.port;
      servers.push(this);
      setImmediate(() => {
        if (this.closed) return;
        if (takenPorts.has(this.port)) {
          const error = new Error('EADDRINUSE');
          error.code = 'EADDRINUSE';
          this._emit('error', error);
          return;
        }
        this._emit('listening');
      });
    }

    on(event, fn) {
      if (!this.handlers.has(event)) this.handlers.set(event, []);
      this.handlers.get(event).push(fn);
      return this;
    }

    once(event, fn) {
      const wrap = (...args) => {
        this.removeListener(event, wrap);
        fn(...args);
      };
      return this.on(event, wrap);
    }

    removeListener(event, fn) {
      const list = this.handlers.get(event);
      if (!list) return;
      const index = list.indexOf(fn);
      if (index >= 0) list.splice(index, 1);
    }

    address() {
      return { port: this.port };
    }

    close() {
      this.closed = true;
    }

    _emit(event, ...args) {
      for (const fn of [...(this.handlers.get(event) || [])]) fn(...args);
    }
  }

  class FakeWebSocket extends FakeSocket {
    constructor(url) {
      super();
      this.url = url;
      setImmediate(() => {
        const server = [...servers].reverse().find((item) => !item.closed);
        if (!server) {
          const error = new Error('ECONNREFUSED');
          error.code = 'ECONNREFUSED';
          this._emit('error', error);
          return;
        }
        const serverSide = new FakeSocket();
        serverSide.readyState = 1;
        this.peer = serverSide;
        serverSide.peer = this;
        this.readyState = 1;
        server._emit('connection', serverSide);
        this._emit('open');
      });
    }
  }

  return { WebSocketServer: FakeServer, WebSocket: FakeWebSocket, servers };
}

/** 假 dgram：零真实 UDP。 */
function makeFakeDgram() {
  return {
    createSocket() {
      const handlers = new Map();
      return {
        on(event, fn) {
          if (!handlers.has(event)) handlers.set(event, []);
          handlers.get(event).push(fn);
          return this;
        },
        bind(port, cb) {
          if (typeof cb === 'function') setImmediate(cb);
          return this;
        },
        setBroadcast() {},
        addMembership() {},
        send() {},
        close() {},
        _emit(event, ...args) {
          for (const fn of [...(handlers.get(event) || [])]) fn(...args);
        }
      };
    }
  };
}

/** 手动时钟 + 手动定时器。 */
function makeManualTimers() {
  let now = 1_000_000;
  let seq = 0;
  /** @type {Map<number, {fn: function, at: number, interval: number|null}>} */
  const tasks = new Map();
  return {
    now: () => now,
    setTimeout(fn, ms) {
      seq += 1;
      tasks.set(seq, { fn, at: now + ms, interval: null });
      return seq;
    },
    clearTimeout(id) { tasks.delete(id); },
    setInterval(fn, ms) {
      seq += 1;
      tasks.set(seq, { fn, at: now + ms, interval: ms });
      return seq;
    },
    clearInterval(id) { tasks.delete(id); },
    advance(ms) {
      const target = now + ms;
      for (let guard = 0; guard < 100000; guard += 1) {
        let next = null;
        let nextId = null;
        for (const [id, task] of tasks) {
          if (task.at <= target && (!next || task.at < next.at)) {
            next = task;
            nextId = id;
          }
        }
        if (!next) break;
        now = next.at;
        if (next.interval) next.at = now + next.interval;
        else tasks.delete(nextId);
        next.fn();
      }
      now = target;
    },
    pending: () => tasks.size
  };
}

/** 假 WebContents：记录 PVP_EVENT 推送。 */
function makeSender() {
  const events = [];
  const destroyedHandlers = [];
  return {
    events,
    send(channel, payload) { events.push({ channel, payload }); },
    once(event, fn) { if (event === 'destroyed') destroyedHandlers.push(fn); },
    removeListener() {},
    isDestroyed: () => false,
    fireDestroyed() { for (const fn of destroyedHandlers) fn(); }
  };
}

/** 假战绩服务。 */
function makeRecords() {
  const saved = [];
  return {
    saved,
    append(rec) { saved.push(rec); return rec; },
    get() { return { version: 1, matches: saved }; },
    clear() { saved.length = 0; },
    stats() { return { win: 0, lose: 0, draw: 0, rate: 0, bestStreak: 0, curStreak: 0 }; },
    statsAll() { return {}; }
  };
}

/**
 * 构造会话依赖。
 * @param {object} [extra] 额外注入
 * @returns {object} deps
 */
function makeDeps(extra = {}) {
  const timers = extra.timers || makeManualTimers();
  return {
    ws: extra.ws || makeFakeWs(),
    dgram: makeFakeDgram(),
    crypto,
    now: timers.now,
    randomBytes: crypto.randomBytes,
    timers,
    appVersion: extra.appVersion || '3.6.0',
    eventChannel: 'pvp:event',
    records: extra.records || makeRecords(),
    mapIds: ['m1', 'm2'],
    ...extra
  };
}

/** 等待所有 setImmediate 排空。 */
function flush(times = 6) {
  let chain = Promise.resolve();
  for (let i = 0; i < times; i += 1) chain = chain.then(() => new Promise((r) => setImmediate(r)));
  return chain;
}

/** 建一个主机会话并启动。 */
async function startHost(extra = {}) {
  const deps = makeDeps(extra);
  const sender = makeSender();
  const session = new PvpSession({
    role: 'host',
    game: extra.game || 'xiangqi',
    mode: extra.mode || 'duel',
    params: extra.params || {},
    nick: '房主',
    sender,
    deps
  });
  const info = await session.start();
  return { session, sender, deps, info };
}

/** 建一个客机会话并加入。 */
async function startGuest(hostInfo, extra = {}) {
  const deps = makeDeps({ ws: extra.ws, timers: extra.timers, appVersion: extra.appVersion, records: extra.records });
  const sender = makeSender();
  const session = new PvpSession({
    role: 'guest',
    game: 'xiangqi',
    mode: 'duel',
    params: {},
    nick: '客机',
    sender,
    target: { host: '127.0.0.1', port: hostInfo.port, roomCode: hostInfo.roomCode },
    deps
  });
  return { session, sender, deps };
}

// ───────────────────────── 测试 ─────────────────────────

test('建房：生成房间码、监听、UDP 宣告、PVP_EVENT 直推 event.sender', async () => {
  const { session, sender, info } = await startHost();
  try {
    assert.match(info.roomCode, /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/);
    assert.equal(info.game, 'xiangqi');
    assert.equal(session.state, 'listening');
    assert.equal(sender.events[0].channel, 'pvp:event', 'PVP_EVENT 必须直推 sender');
    assert.equal(sender.events[0].payload.type, 'state');
    assert.equal(sender.events[0].payload.state, 'listening');
  } finally {
    session.dispose();
  }
});

test('端口冲突：EADDRINUSE 自动降级 listen(0) 并提示', async () => {
  const fakeWs = makeFakeWs({ takenPorts: [45731] });
  const { session, sender, info } = await startHost({ ws: fakeWs });
  try {
    assert.notEqual(info.port, 45731, '应改用 OS 分配端口');
    assert.equal(info.portFallback, true);
    const notice = sender.events.find((e) => e.payload && e.payload.message && e.payload.message.includes('默认端口被占用'));
    assert.ok(notice, 'UI 必须提示端口被占用');
  } finally {
    session.dispose();
  }
});

test('全路径：建房 → 加入 → 握手 → 准备 → 开局', async () => {
  const host = await startHost();
  const guest = await startGuest(host.info, { ws: host.deps.ws, timers: host.deps.timers });
  try {
    const joined = await guest.session.start();
    assert.equal(joined.roomCode, host.info.roomCode);
    assert.equal(joined.hostNick, '房主');
    assert.equal(guest.session.state, 'waiting');
    assert.equal(host.session.state, 'waiting');
    assert.equal(host.session.room.guestNick, '客机');

    // 客机 pin 了主机公钥（仅内存）。
    assert.ok(guest.session.pinnedHostPubKey, '客机必须 pin 主机公钥');
    assert.ok(guest.session.token, '客机必须拿到会话令牌');

    // 双方准备。
    guest.session.sendToPeer('ready', { ready: true });
    assert.equal(host.session.room.guestReady, true);
    host.session.sendToPeer('ready', { ready: true });
    assert.equal(guest.session.room.hostReady, true);

    // 房主开局。
    host.session.sendToPeer('start', { startAt: host.deps.now() + 1000, params: {}, side: 'first' });
    await flush();
    assert.equal(host.session.room.phase, 'playing');
    const startEvt = guest.sender.events.find((e) => e.payload.type === 'msg' && e.payload.env.t === 'start');
    assert.ok(startEvt, '客机必须收到 start');
    assert.equal(guest.session.state, 'playing');
  } finally {
    guest.session.dispose();
    host.session.dispose();
  }
});

test('版本不一致：主机在 hello 阶段拒绝，不进入房间状态机', async () => {
  const host = await startHost();
  const guest = await startGuest(host.info, { ws: host.deps.ws, timers: host.deps.timers, appVersion: '3.5.0' });
  try {
    await assert.rejects(() => guest.session.start(), (error) => {
      assert.equal(error.code, 'E_PVP_VERSION');
      return true;
    });
    assert.notEqual(host.session.state, 'waiting', '主机不得进入 waiting');
    assert.equal(host.session.room.guestNick, null, '不得登记客机昵称');
    const rejected = host.sender.events.find((e) => e.payload.type === 'error' && e.payload.reason === 'E_PVP_VERSION');
    assert.ok(rejected, '主机必须推送 E_PVP_VERSION');
  } finally {
    guest.session.dispose();
    host.session.dispose();
  }
});

test('非法消息：连续 10 条 → 断开 + 判对端负；9 条 + 1 条合法 → 计数清零', async () => {
  const host = await startHost();
  try {
    // 直接用底层链路发畸形帧。
    const socket = await createWsClient({ ws: host.deps.ws }, { url: 'ws://127.0.0.1:1' });
    for (let i = 1; i <= 9; i += 1) socket.send('not-json-' + i);
    await flush();
    assert.equal(host.session.ctx.badCount, 9);
    assert.equal(host.session.state, 'listening', '9 条非法不得断开');

    // 第 10 条 → 断开。
    socket.send('not-json-10');
    await flush();
    const err = host.sender.events.find((e) => e.payload.type === 'error' && e.payload.reason === 'E_PVP_PROTOCOL');
    assert.ok(err, '必须推送 E_PVP_PROTOCOL');
    assert.equal(host.session.state, 'finished', '必须结束对局');
    assert.equal(host.session.lastOutcome === null || host.session.lastOutcome === undefined, true);
    const finished = host.sender.events.find((e) => e.payload.type === 'state' && e.payload.state === 'finished');
    assert.equal(finished.payload.outcome, 'win', '对端违规 → 本端判胜');
  } finally {
    host.session.dispose();
  }
});

test('非法消息：9 条非法 + 1 条合法 → 计数清零，对局继续', async () => {
  const host = await startHost();
  try {
    const link = await createWsClient({ ws: host.deps.ws }, { url: 'ws://127.0.0.1:1' });
    for (let i = 1; i <= 9; i += 1) link.send('bad-' + i);
    await flush();
    assert.equal(host.session.ctx.badCount, 9);
    link.send(encode('hello', host.info.roomCode, 'g', 1, { appVersion: '3.6.0', proto: PROTO_VERSION, nick: '客机' }));
    await flush();
    assert.equal(host.session.ctx.badCount, 0, '合法消息必须清零非法计数');
    assert.equal(host.session.state, 'waiting');
  } finally {
    host.session.dispose();
  }
});

test('seq 乱序 / 重复 → 丢弃并计入非法', async () => {
  const host = await startHost();
  try {
    const link = await createWsClient({ ws: host.deps.ws }, { url: 'ws://127.0.0.1:1' });
    link.send(encode('hello', host.info.roomCode, 'g', 5, { appVersion: '3.6.0', proto: PROTO_VERSION, nick: '客机' }));
    await flush();
    assert.equal(host.session.ctx.seqInMax, 5);
    link.send(encode('ping', host.info.roomCode, 'g', 5, { ts: 1 }));
    await flush();
    assert.equal(host.session.ctx.badCount, 1, '重复序号应计入非法');
    assert.equal(host.session.ctx.seqInMax, 5);
  } finally {
    host.session.dispose();
  }
});

test('房间已满：第 3 个连接 → E_PVP_ROOM_FULL', async () => {
  const host = await startHost();
  const guest = await startGuest(host.info, { ws: host.deps.ws, timers: host.deps.timers });
  try {
    await guest.session.start();
    const frames = [];
    let closed = false;
    const fakeLink = {
      send: (frame) => frames.push(JSON.parse(frame)),
      close: () => { closed = true; },
      onMessage: () => {},
      onClose: () => {},
      isOpen: () => !closed
    };
    host.session.onHostConnection(fakeLink);
    assert.equal(closed, true, '第 3 个连接必须被关闭');
    assert.equal(frames.length, 1);
    assert.equal(frames[0].t, 'joinReject');
    assert.equal(frames[0].d.code, 'E_PVP_ROOM_FULL');
  } finally {
    guest.session.dispose();
    host.session.dispose();
  }
});

test('开局后加入 → E_PVP_NOT_READY（不支持中途加入）', async () => {
  const host = await startHost();
  const guest = await startGuest(host.info, { ws: host.deps.ws, timers: host.deps.timers });
  try {
    await guest.session.start();
    host.session.sendToPeer('start', { startAt: host.deps.now() + 1000, params: {}, side: 'first' });
    await flush();
    assert.equal(host.session.room.phase, 'playing');

    // 直接向主机发 join。
    host.session.handleFrame(encode('join', host.info.roomCode, 'g', 99, {
      roomCode: host.info.roomCode, nick: '第三人', game: 'xiangqi', mode: 'duel'
    }));
    await flush();
    const reject = host.session.sentLog.find((item) => item.t === 'joinReject');
    assert.ok(reject, '必须回 joinReject');
    assert.equal(reject.d.code, 'E_PVP_NOT_READY');
  } finally {
    guest.session.dispose();
    host.session.dispose();
  }
});

test('心跳：连续 3 次丢包 → 判定断线；回合制 120s 窗口边界', async () => {
  const host = await startHost({ game: 'xiangqi' });
  try {
    // 静默对端：只连不发，永不回应 pong。
    const link = await createWsClient({ ws: host.deps.ws }, { url: 'ws://127.0.0.1:1' });
    link.send(encode('hello', host.info.roomCode, 'g', 1, { appVersion: '3.6.0', proto: PROTO_VERSION, nick: '客机' }));
    await flush();
    assert.equal(host.session.state, 'waiting');

    // 第 1 个 tick 只发出首个 ping；此后每个 tick 检查上一轮是否已应答。
    host.deps.timers.advance(1000);
    assert.equal(host.session.missCount, 0, '首个 tick 只发 ping');
    host.deps.timers.advance(1000);
    assert.equal(host.session.missCount, 1);
    host.deps.timers.advance(1000);
    assert.equal(host.session.missCount, 2);
    host.deps.timers.advance(1000);
    assert.equal(host.session.state, 'peerLost', '连续 3 次丢包必须判定断线');

    const lost = host.sender.events.find((e) => e.payload.type === 'peerLost');
    assert.equal(lost.payload.countdownSec, RECONNECT_WINDOW_TURN_MS / 1000);

    // 119s 内仍未超时。
    host.deps.timers.advance(RECONNECT_WINDOW_TURN_MS - 1000);
    assert.equal(host.session.state, 'peerLost', '119s 时仍在窗口内');
    // 越过 120s → 判对方负。
    host.deps.timers.advance(2000);
    assert.equal(host.session.state, 'finished', '121s 必须超时判负');
  } finally {
    host.session.dispose();
  }
});

test('重连窗口：实时游戏为 30s', async () => {
  const host = await startHost({ game: 'snake', mode: 'duel' });
  try {
    const link = await createWsClient({ ws: host.deps.ws }, { url: 'ws://127.0.0.1:1' });
    link.send(encode('hello', host.info.roomCode, 'g', 1, { appVersion: '3.6.0', proto: PROTO_VERSION, nick: '客机' }));
    await flush();
    host.deps.timers.advance(1000);
    host.deps.timers.advance(1000);
    host.deps.timers.advance(1000);
    host.deps.timers.advance(1000);
    assert.equal(host.session.state, 'peerLost');
    const lost = host.sender.events.find((e) => e.payload.type === 'peerLost');
    assert.equal(lost.payload.countdownSec, RECONNECT_WINDOW_REALTIME_MS / 1000);
  } finally {
    host.session.dispose();
  }
});

test('重连：令牌匹配且在窗口内 → peerBack；令牌错误 → 拒绝', async () => {
  const host = await startHost();
  const guest = await startGuest(host.info, { ws: host.deps.ws, timers: host.deps.timers });
  try {
    await guest.session.start();
    const token = guest.session.token;
    assert.match(token, /^[0-9a-f]{32}$/);

    // 模拟对端断线后重连：直接向主机发 recon。
    host.session.state = 'peerLost';
    host.session.reconDeadline = host.deps.now() + 60_000;
    host.session.handleFrame(encode('recon', host.info.roomCode, 'g', 50, { token, lastS: 1 }));
    await flush();
    const back = host.sender.events.find((e) => e.payload.type === 'state' && e.payload.state === 'peerBack');
    assert.ok(back, '令牌匹配应恢复');

    // 错误令牌 → 拒绝。
    host.session.state = 'peerLost';
    host.session.reconDeadline = host.deps.now() + 60_000;
    host.session.handleFrame(encode('recon', host.info.roomCode, 'g', 51, { token: 'f'.repeat(32), lastS: 1 }));
    await flush();
    const err = host.session.sentLog.filter((item) => item.t === 'err').pop();
    assert.equal(err.d.code, 'E_PVP_ROOM_INVALID');
  } finally {
    guest.session.dispose();
    host.session.dispose();
  }
});

test('合作凭证：主机签发 → 客机验签 → coopSettleReady；伪造凭证被拒', async () => {
  const host = await startHost({ game: 'dungeon', mode: 'coop' });
  const guest = await startGuest(host.info, { ws: host.deps.ws, timers: host.deps.timers });
  try {
    await guest.session.start();
    host.session.sendToPeer('coopSettle', {
      mapId: 'm1', teamKills: 40, rooms: 5, chests: 2, bossKilled: true, cleared: true
    });
    await flush();
    const ready = guest.sender.events.find((e) => e.payload.type === 'state' && e.payload.state === 'coopSettleReady');
    assert.ok(ready, '客机验签通过后必须通知渲染层');
    assert.ok(guest.session.pendingCred, '凭证暂存在客机主进程内存');
    assert.equal(guest.session.pendingCred.hostKills, 40);
    assert.equal(guest.session.usedNonces.size, 1);

    // 凭证单次消费。
    const cred = guest.session.consumePendingCred();
    assert.ok(cred);
    assert.equal(guest.session.consumePendingCred(), null);

    // 伪造凭证（用攻击者密钥签发）→ 拒绝。
    const attacker = require('../main/pvp-coop-credential').generateKeyPair(crypto);
    const forged = require('../main/pvp-coop-credential').issue(attacker.privateKey, {
      roomCode: host.info.roomCode, mapId: 'm1', hostKills: 200, guestKills: 200,
      rooms: 20, chests: 20, bossKilled: true, cleared: true,
      ts: host.deps.now(), nonce: 'c'.repeat(32)
    }, crypto);
    guest.session.onCoopCred(forged);
    const err = guest.sender.events.find((e) => e.payload.type === 'error' && e.payload.reason === 'E_PVP_CRED_INVALID');
    assert.ok(err, '伪造凭证必须被拒');
    assert.equal(guest.session.pendingCred, null, '拒绝后不得暂存');
  } finally {
    guest.session.dispose();
    host.session.dispose();
  }
});

test('出站：渲染层发非法载荷 → E_PVP_PROTOCOL（不外发）', async () => {
  const host = await startHost();
  const guest = await startGuest(host.info, { ws: host.deps.ws, timers: host.deps.timers });
  try {
    await guest.session.start();
    const before = host.session.seqOut;
    assert.throws(() => host.session.sendToPeer('ready', { ready: 'yes' }), (e) => e.code === 'E_PVP_PROTOCOL');
    assert.throws(() => host.session.sendToPeer('hackType', {}), (e) => e.code === 'E_PVP_PROTOCOL');
    assert.equal(host.session.seqOut, before, '非法消息不得消耗序号');
  } finally {
    guest.session.dispose();
    host.session.dispose();
  }
});

test('开局幂等：重复 start 只有第一次生效', async () => {
  const host = await startHost();
  const guest = await startGuest(host.info, { ws: host.deps.ws, timers: host.deps.timers });
  try {
    await guest.session.start();
    host.session.sendToPeer('start', { startAt: host.deps.now() + 500, params: {}, side: 'first' });
    await flush();
    assert.throws(
      () => host.session.sendToPeer('start', { startAt: host.deps.now() + 500, params: {}, side: 'first' }),
      (e) => e.code === 'E_PVP_NOT_READY'
    );
  } finally {
    guest.session.dispose();
    host.session.dispose();
  }
});

test('窗口销毁 → 视为主动认输并通知对端', async () => {
  const host = await startHost();
  const guest = await startGuest(host.info, { ws: host.deps.ws, timers: host.deps.timers });
  try {
    await guest.session.start();
    guest.session.bindSenderDestroyed();
    guest.sender.fireDestroyed();
    await flush();
    assert.equal(guest.session.isAlive(), false);
    const left = host.sender.events.find((e) => e.payload.type === 'state' && e.payload.reason === 'OPPONENT_LEFT');
    assert.ok(left, '对端必须收到 leave 并判定 OPPONENT_LEFT');
    const closed = guest.sender.events.find((e) => e.payload.type === 'closed');
    assert.equal(closed.payload.reason, 'window');
  } finally {
    guest.session.dispose();
    host.session.dispose();
  }
});

test('结算：result 写战绩且不含隐私键', async () => {
  const { createPvpRecords } = require('../main/pvp-records');
  const records = createPvpRecords({ randomBytes: crypto.randomBytes });
  const host = await startHost({ records });
  const guest = await startGuest(host.info, { ws: host.deps.ws, timers: host.deps.timers, records: makeRecords() });
  try {
    await guest.session.start();
    host.session.sendToPeer('result', { outcome: 'win', metrics: { moves: 30, durationSec: 120 } });
    await flush();
    const saved = records.get().matches[0];
    assert.ok(saved, '必须写一条战绩');
    assert.equal(saved.game, 'xiangqi');
    assert.equal(saved.via, 'lan');
    assert.equal(saved.opponent, '客机');
    const text = JSON.stringify(saved);
    for (const key of ['ip', 'port', 'path', 'code', 'home', 'roomCode']) {
      assert.ok(!text.includes(`"${key}"`), `战绩不得含 ${key}`);
    }
  } finally {
    guest.session.dispose();
    host.session.dispose();
  }
});

test('ws 惰性 require：真实模块可用且未安装可选原生依赖', () => {
  const { lazyWs } = require('../main/pvp-transport');
  const mod = lazyWs();
  assert.ok(mod, 'ws 必须可加载');
  assert.equal(typeof mod.WebSocketServer, 'function');
  assert.equal(typeof mod.WebSocket, 'function');
  assert.equal(typeof ws.WebSocket, 'function');
  const fs = require('node:fs');
  const path = require('node:path');
  const root = path.join(__dirname, '..', 'node_modules');
  assert.ok(!fs.existsSync(path.join(root, 'bufferutil')), 'bufferutil 不得安装（会破坏打包）');
  assert.ok(!fs.existsSync(path.join(root, 'utf-8-validate')), 'utf-8-validate 不得安装');
});

// ───────────────────────── QA 缺陷修复回归（S-1 / S-3 / 判负漏洞） ─────────────────────────

const P = require('../main/pvp-protocol');

/** 测试用合法房间码。 */
const TEST_ROOM = 'ABCDEF';

/**
 * 25 个线上消息类型各自的一组合法载荷（全部能通过 `validatePayload`）。
 * 用于「握手前收到全部 25 种类型」的全量盲区覆盖。
 */
const VALID_PAYLOADS = Object.freeze({
  hello: { appVersion: '3.6.0', proto: PROTO_VERSION, nick: '客机' },
  helloAck: {
    appVersion: '3.6.0',
    proto: PROTO_VERSION,
    roomCode: TEST_ROOM,
    hostNick: '房主',
    game: 'xiangqi',
    mode: 'duel',
    params: {}
  },
  join: { roomCode: TEST_ROOM, game: 'xiangqi', mode: 'duel', nick: '客机' },
  joinReject: { code: 'E_PVP_ROOM_FULL', message: '房间已满' },
  ready: { ready: true },
  start: { startAt: 1, params: {}, side: 'first' },
  move: { game: 'xiangqi', mv: { from: 0, to: 1 }, boardHash: 'deadbeef', ply: 1 },
  undoReq: { ply: 1 },
  undoResp: { accept: true, left: 1 },
  snap: { k: 1, tick: 1, t: 0, ents: [] },
  input: { k: 1, dir: 1 },
  hit: { k: 1, targetUid: 1, dmg: 5, kind: 'bullet' },
  ev: { kind: 'mobDead', uid: 1 },
  score: { score: 1, wave: 1, ticks: 1, kills: 1, alive: true },
  dead: { score: 1, wave: 1, ticks: 1, kills: 1 },
  emote: { id: 1 },
  leave: { reason: 'surrender' },
  ping: { ts: 1 },
  pong: { ts: 1 },
  recon: { token: 'a'.repeat(32), lastS: 0 },
  reconAck: { state: { ok: true } },
  coopCred: {
    cred: {
      roomCode: TEST_ROOM,
      mapId: 'moss',
      hostKills: 0,
      guestKills: 0,
      rooms: 0,
      chests: 0,
      bossKilled: false,
      cleared: false,
      ts: 1,
      nonce: 'b'.repeat(32),
      sig: 'c'.repeat(88)
    }
  },
  result: { outcome: 'win', metrics: {} },
  rematch: {},
  err: { code: 'E_PVP_PROTOCOL', message: 'x' }
});

/**
 * 构造一个**未握手**的客机会话（`room === null`、`link === null`），用于 S-1 盲区覆盖。
 * @returns {{session: object, sender: object, deps: object}} 会话
 */
function makeRawGuest() {
  const deps = makeDeps();
  const sender = makeSender();
  const session = new PvpSession({
    role: 'guest',
    game: 'xiangqi',
    mode: 'duel',
    params: {},
    nick: '客机',
    sender,
    target: { host: '127.0.0.1', port: 45731, roomCode: TEST_ROOM },
    deps
  });
  return { session, sender, deps };
}

test('S-1 前置：25 种类型的测试载荷全部合法（否则下面的盲区覆盖是假的）', () => {
  assert.equal(P.MESSAGE_TYPES.length, 25);
  assert.deepEqual(Object.keys(VALID_PAYLOADS).sort(), [...P.MESSAGE_TYPES].sort());
  for (const t of P.MESSAGE_TYPES) {
    const r = P.validatePayload({ t, d: VALID_PAYLOADS[t] }, { now: () => 1000 });
    assert.equal(r.ok, true, `${t} 的测试载荷必须合法：${JSON.stringify(r)}`);
  }
});

test('S-1：握手前收到全部 25 种消息类型 → 不崩溃、room 保持 null、非白名单不改状态', () => {
  const allowed = new Set(['helloAck', 'joinReject', 'err', 'ping', 'pong', 'leave']);
  const covered = [];
  for (const t of P.MESSAGE_TYPES) {
    const { session, sender } = makeRawGuest();
    try {
      assert.equal(session.room, null, '前置：未握手');
      assert.equal(session.state, 'idle', '前置：idle');
      // 不得抛异常（uncaughtException 会杀掉主进程）。
      session.handleFrame(encode(t, TEST_ROOM, 'h', 1, VALID_PAYLOADS[t]));
      assert.equal(session.lastError, null, `${t} 不得触发内部异常`);
      covered.push(t);
      if (allowed.has(t)) {
        // 白名单 6 类是设计定义行为：helloAck 建房间、leave 结束对局、err/joinReject 置 failed。
        continue;
      }
      assert.equal(session.room, null, `${t} 不得在握手前建立房间`);
      assert.equal(session.ctx.badCount, 1, `${t} 握手前必须按非法帧计入配额`);
      assert.equal(session.state, 'idle', `${t} 不得改变状态`);
      const finished = sender.events.find((e) => e.payload.type === 'state' && e.payload.state === 'finished');
      assert.equal(finished, undefined, `${t} 不得结束对局`);
      const waiting = sender.events.find((e) => e.payload.type === 'state' && e.payload.state === 'waiting');
      assert.equal(waiting, undefined, `${t} 不得进入 waiting`);
    } finally {
      session.dispose();
    }
  }
  assert.equal(covered.length, 25, '必须覆盖全部 25 种类型');
});

test('S-1：ready 早到（握手前）必须被拒，且房间为空时任何分支都不得解引用', () => {
  // 客机侧（room 天然为 null）。
  const guest = makeRawGuest();
  try {
    guest.session.handleFrame(encode('ready', TEST_ROOM, 'h', 1, { ready: true }));
    assert.equal(guest.session.room, null);
    assert.equal(guest.session.ctx.badCount, 1, 'ready 早到必须计入非法配额');
    assert.equal(guest.session.state, 'idle', '不得改变状态');
    assert.equal(guest.session.lastError, null);
  } finally {
    guest.session.dispose();
  }

  // 主机侧：人为把 room 置空，验证 routeHost / onGuestHello / onGuestJoin 的空值防护。
  for (const t of ['ready', 'hello', 'join', 'snap', 'result', 'move']) {
    const host = await0Host();
    try {
      host.room = null;
      host.handleFrame(encode(t, TEST_ROOM, 'g', 1, VALID_PAYLOADS[t]));
      assert.equal(host.lastError, null, `主机 ${t} 在 room===null 时不得抛异常`);
      assert.equal(host.room, null, `主机 ${t} 不得重建房间`);
      assert.equal(host.ctx.badCount, 1, `主机 ${t} 必须计入非法配额`);
    } finally {
      host.dispose();
    }
  }
});

/**
 * 构造一个不启动监听、但状态机字段齐全的主机会话（用于直接喂帧）。
 * @returns {object} 会话
 */
function await0Host() {
  const deps = makeDeps();
  const sender = makeSender();
  const session = new PvpSession({
    role: 'host',
    game: 'xiangqi',
    mode: 'duel',
    params: {},
    nick: '房主',
    sender,
    deps
  });
  session.room = {
    code: TEST_ROOM,
    game: 'xiangqi',
    mode: 'duel',
    params: {},
    hostNick: '房主',
    guestNick: null,
    hostReady: false,
    guestReady: false,
    phase: 'waiting',
    createdAt: session.now(),
    lastActiveAt: session.now()
  };
  session.state = 'listening';
  return session;
}

test('S-1：握手前连续 10 条非法帧 → 断开 + 本端判胜（不得判负）', () => {
  const { session, sender, deps } = makeRawGuest();
  try {
    for (let i = 1; i <= 9; i += 1) {
      session.handleFrame(encode('ready', TEST_ROOM, 'h', i, { ready: true }));
      deps.timers.advance(1000); // 跨过速率窗口，避免被限流丢弃（限流不计配额）。
    }
    assert.equal(session.ctx.badCount, 9);
    assert.equal(session.state, 'idle', '9 条不得断开');
    session.handleFrame(encode('ready', TEST_ROOM, 'h', 10, { ready: true }));
    assert.equal(session.state, 'finished', '第 10 条必须结束对局');
    const finished = sender.events.find((e) => e.payload.type === 'state' && e.payload.state === 'finished');
    assert.equal(finished.payload.outcome, 'win', '对端违规 → 本端判胜');
    const err = sender.events.find((e) => e.payload.type === 'error' && e.payload.reason === 'E_PVP_PROTOCOL');
    assert.ok(err, '必须推送 E_PVP_PROTOCOL');
  } finally {
    session.dispose();
  }
});

test('S-1：handleFrame 外层 try/catch 兜底 — 内部异常不得冒泡，且本端判胜', () => {
  const { session, sender } = makeRawGuest();
  try {
    session.room = {
      code: TEST_ROOM,
      game: 'xiangqi',
      mode: 'duel',
      params: {},
      hostNick: '房主',
      guestNick: '客机',
      hostReady: false,
      guestReady: false,
      phase: 'waiting',
      createdAt: session.now(),
      lastActiveAt: session.now()
    };
    session.state = 'waiting';
    session.routeGuest = () => {
      throw new Error('boom-from-peer');
    };
    assert.doesNotThrow(() => {
      session.handleFrame(encode('ping', TEST_ROOM, 'h', 1, { ts: 1 }));
    }, '异常不得冒泡到主进程');
    assert.ok(session.lastError instanceof Error, '必须记录 lastError');
    assert.equal(session.lastError.message, 'boom-from-peer');
    assert.equal(session.state, 'finished');
    const finished = sender.events.find((e) => e.payload.type === 'state' && e.payload.state === 'finished');
    assert.equal(finished.payload.outcome, 'win', '对端诱发的异常 → 本端判胜');
  } finally {
    session.dispose();
  }
});

test('S-1：coopCred 在未 pin 主机公钥时不得崩溃（不得把 null 交给 crypto.verify）', () => {
  const { session, sender } = makeRawGuest();
  try {
    // 房间已建立（握手后）但主机未下发公钥：onCoopCred 的空值防护必须生效。
    session.room = {
      code: TEST_ROOM,
      game: 'dungeon',
      mode: 'coop',
      params: {},
      hostNick: '房主',
      guestNick: '客机',
      hostReady: true,
      guestReady: true,
      phase: 'playing',
      createdAt: session.now(),
      lastActiveAt: session.now()
    };
    session.state = 'playing';
    assert.equal(session.pinnedHostPubKey, null);
    assert.doesNotThrow(() => {
      session.handleFrame(encode('coopCred', TEST_ROOM, 'h', 1, VALID_PAYLOADS.coopCred));
    });
    assert.equal(session.lastError, null);
    const err = sender.events.find((e) => e.payload.type === 'error' && e.payload.reason === 'E_PVP_CRED_INVALID');
    assert.ok(err, '必须推送 E_PVP_CRED_INVALID');
    assert.equal(session.pendingCred, null, '不得暂存凭证');
  } finally {
    session.dispose();
  }
});

test('S-1：握手完成后重复 helloAck 属协议违规（不得重置本端房间）', async () => {
  const host = await startHost();
  const guest = await startGuest(host.info, { ws: host.deps.ws, timers: host.deps.timers });
  try {
    await guest.session.start();
    assert.equal(guest.session.state, 'waiting');
    const before = guest.session.room;
    guest.session.handleFrame(encode('helloAck', TEST_ROOM, 'h', 999, VALID_PAYLOADS.helloAck));
    assert.equal(guest.session.room, before, '房间对象不得被替换');
    assert.equal(guest.session.ctx.badCount, 1, '必须计入非法配额');
    assert.equal(guest.session.lastError, null);
  } finally {
    guest.session.dispose();
    host.session.dispose();
  }
});

test('S-3：hello.d.proto=2 → 主机回 err{E_PVP_VERSION} + 关闭 + 不计入配额 + 不进房间', async () => {
  const host = await startHost();
  try {
    const link = await createWsClient({ ws: host.deps.ws }, { url: 'ws://127.0.0.1:1' });
    const inbound = [];
    let closed = false;
    link.onMessage((raw) => inbound.push(raw));
    link.onClose(() => { closed = true; });

    link.send(JSON.stringify({
      v: PROTO_VERSION, t: 'hello', s: 1, r: host.info.roomCode, f: 'g',
      d: { appVersion: '3.6.0', proto: 2, nick: '客机' }
    }));
    await flush();

    const errFrame = inbound.map((raw) => { try { return JSON.parse(raw); } catch { return null; } })
      .find((env) => env && env.t === 'err' && env.d && env.d.code === 'E_PVP_VERSION');
    assert.ok(errFrame, `主机必须回 err{E_PVP_VERSION}，实收：${JSON.stringify(inbound)}`);
    assert.equal(closed, true, '必须关闭连接');
    assert.equal(host.session.ctx.badCount, 0, '版本不一致不得计入非法配额');
    assert.equal(host.session.room.guestNick, null, '不得登记客机昵称');
    assert.notEqual(host.session.state, 'waiting', '不得进入房间状态机（waiting）');
    const pushed = host.sender.events.find((e) => e.payload.type === 'error' && e.payload.reason === 'E_PVP_VERSION');
    assert.ok(pushed, '必须推送 E_PVP_VERSION');
  } finally {
    host.session.dispose();
  }
});

test('S-3：信封 v=2 → 主机回 err{E_PVP_VERSION} + 关闭 + 不计入配额', async () => {
  const host = await startHost();
  try {
    const link = await createWsClient({ ws: host.deps.ws }, { url: 'ws://127.0.0.1:1' });
    const inbound = [];
    let closed = false;
    link.onMessage((raw) => inbound.push(raw));
    link.onClose(() => { closed = true; });

    link.send(JSON.stringify({
      v: 2, t: 'hello', s: 1, r: host.info.roomCode, f: 'g',
      d: { appVersion: '3.6.0', proto: PROTO_VERSION, nick: '客机' }
    }));
    await flush();

    const errFrame = inbound.map((raw) => { try { return JSON.parse(raw); } catch { return null; } })
      .find((env) => env && env.t === 'err' && env.d && env.d.code === 'E_PVP_VERSION');
    assert.ok(errFrame, `主机必须回 err{E_PVP_VERSION}，实收：${JSON.stringify(inbound)}`);
    assert.equal(closed, true, '必须关闭连接');
    assert.equal(host.session.ctx.badCount, 0, '版本不一致不得计入非法配额');
    assert.equal(host.session.room.guestNick, null);
  } finally {
    host.session.dispose();
  }
});

test('S-3：客机收到 helloAck.d.proto=2 → reject 握手（E_PVP_VERSION）', () => {
  const { session } = makeRawGuest();
  try {
    session.handleFrame(encode('helloAck', TEST_ROOM, 'h', 1, { ...VALID_PAYLOADS.helloAck, proto: 2 }));
    assert.equal(session.state, 'failed');
    assert.equal(session.room, null, '不得建立房间');
    assert.equal(session.ctx.badCount, 0, '版本不一致不得计入非法配额');
  } finally {
    session.dispose();
  }
});

test('裁决：对端发 5KB 超长帧 → 本端战绩不得为 lose（必须为 win）', async () => {
  const records = makeRecords();
  const host = await startHost({ records });
  try {
    const link = await createWsClient({ ws: host.deps.ws }, { url: 'ws://127.0.0.1:1' });
    // 先完成握手，让房间里有对手（否则不会写战绩）。
    link.send(encode('hello', host.info.roomCode, 'g', 1, { appVersion: '3.6.0', proto: PROTO_VERSION, nick: '客机' }));
    await flush();
    assert.equal(host.session.state, 'waiting');

    link.send(JSON.stringify({
      v: PROTO_VERSION, t: 'ping', s: 2, r: host.info.roomCode, f: 'g',
      d: { ts: 1, pad: 'x'.repeat(5000) }
    }));
    await flush();

    assert.equal(host.session.state, 'finished', '超长帧必须立即断开');
    const finished = host.sender.events.find((e) => e.payload.type === 'state' && e.payload.state === 'finished');
    assert.equal(finished.payload.outcome, 'win', '对端超长帧 → 本端判胜');
    const saved = records.saved[0];
    assert.ok(saved, '必须写一条战绩');
    assert.notEqual(saved.outcome, 'lose', '战绩绝不得为 lose');
    assert.equal(saved.outcome, 'win');
  } finally {
    host.session.dispose();
  }
});

test('裁决：全局限流 fatal → 本端判胜（不得判负）', async () => {
  const records = makeRecords();
  const host = await startHost({ records });
  try {
    const link = await createWsClient({ ws: host.deps.ws }, { url: 'ws://127.0.0.1:1' });
    link.send(encode('hello', host.info.roomCode, 'g', 1, { appVersion: '3.6.0', proto: PROTO_VERSION, nick: '客机' }));
    await flush();
    assert.equal(host.session.state, 'waiting');

    // 瞬间灌 200+ 条合法帧触发全局速率 fatal。
    for (let i = 2; i <= 260; i += 1) {
      link.send(encode('ping', host.info.roomCode, 'g', i, { ts: i }));
    }
    await flush();

    assert.equal(host.session.state, 'finished', '限流 fatal 必须立即断开');
    const finished = host.sender.events.find((e) => e.payload.type === 'state' && e.payload.state === 'finished');
    assert.equal(finished.payload.outcome, 'win', '对端限流违规 → 本端判胜');
    const saved = records.saved[0];
    assert.ok(saved, '必须写一条战绩');
    assert.notEqual(saved.outcome, 'lose', '战绩绝不得为 lose');
  } finally {
    host.session.dispose();
  }
});
