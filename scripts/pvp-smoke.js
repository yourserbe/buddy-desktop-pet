#!/usr/bin/env node
'use strict';

/**
 * 联机对战双实例冒烟脚本（Batch 0 / T-B0-7，设计 §10.2）。
 *
 * **无显示器、无 Electron、真实网络栈**：在同一个 Node 进程里起两个 `PvpSession`，
 * 主机用真实 `ws.WebSocketServer` 监听 127.0.0.1，客机用真实 `ws.WebSocket` 直连，
 * UDP 宣告用真实 `node:dgram`；`now` / `randomBytes` / `records` / `sender` 全部注入，
 * **不写任何磁盘文件**（战绩走内存 store）。
 *
 * 三个阶段：
 *  A. 正常对局：hello → helloAck → join → ready（双向）→ start → playing，并验证 1Hz 心跳不丢包；
 *  B. 版本不一致：客机 appVersion=3.5.0、hello.d.proto 与信封 v 三种入口 → 主机在 hello 阶段
 *     即 `E_PVP_VERSION` 拒绝并关闭连接（不进入房间状态机、不计入非法配额）；
 *  C. 协议违规：裸 ws 客户端连发 10 条非法帧 → 主机断开并判对端负（`E_PVP_PROTOCOL`）；
 *  D. 判负漏洞回归：对端发一条 5KB 超长帧 → 本端必须判**胜**（绝不得记负）。
 *
 * 运行：`node scripts/pvp-smoke.js`；全部断言通过时退出码 0，否则 1。
 */

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const { PvpSession } = require(path.join(ROOT, 'main/pvp-session'));
const { createPvpRecords, PRIVACY_FORBIDDEN_KEYS } = require(path.join(ROOT, 'main/pvp-records'));
const { PROTO_VERSION, isValidRoomCode } = require(path.join(ROOT, 'main/pvp-protocol'));

const APP_VERSION = require(path.join(ROOT, 'package.json')).version;

/** 内存 store：不落盘。 */
function makeMemoryStore() {
  const files = new Map();
  return {
    read(key, fallback) { return files.has(key) ? files.get(key) : fallback; },
    write(key, value) { files.set(key, value); },
    getSettings: () => ({ pvp: {} }),
    setSettings: () => ({})
  };
}

/** 假 WebContents：记录 PVP_EVENT 推送。 */
function makeSender(label) {
  const events = [];
  return {
    label,
    events,
    send(channel, payload) { events.push({ channel, payload }); },
    once() {},
    removeListener() {},
    isDestroyed: () => false
  };
}

/** 单调时钟（避免墙钟回拨影响心跳判定）。 */
function makeClock() {
  let last = Date.now();
  return () => {
    const now = Date.now();
    last = now > last ? now : last + 1;
    return last;
  };
}

/** 轮询等待条件成立。 */
function waitFor(predicate, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const tick = () => {
      let ok = false;
      try { ok = Boolean(predicate()); } catch { ok = false; }
      if (ok) { resolve(); return; }
      if (Date.now() > deadline) { reject(new Error(`等待超时：${label}`)); return; }
      setTimeout(tick, 20);
    };
    tick();
  });
}

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** 结果清单。 */
const results = [];
function pass(name) {
  results.push({ name, ok: true });
  process.stdout.write(`  ✅ ${name}\n`);
}

async function phaseA(ws, dgram) {
  process.stdout.write('\n[A] 正常对局：hello → helloAck → join → ready → start\n');
  const now = makeClock();
  const store = makeMemoryStore();
  const records = createPvpRecords({ store, now, randomBytes: crypto.randomBytes });
  const hostSender = makeSender('host');
  const guestSender = makeSender('guest');

  const deps = {
    ws,
    dgram,
    crypto,
    now,
    randomBytes: crypto.randomBytes,
    appVersion: APP_VERSION,
    eventChannel: 'pvp:event',
    records,
    mapIds: null,
    lanPort: 0,
    announceIntervalMs: 200
  };

  const host = new PvpSession({
    role: 'host', game: 'xiangqi', mode: 'duel', params: {}, nick: '冒烟房主',
    sender: hostSender, deps
  });
  const info = await host.start();
  assert.ok(isValidRoomCode(info.roomCode), `房间码非法：${info.roomCode}`);
  assert.ok(info.port >= 1024 && info.port <= 65535, `端口非法：${info.port}`);
  pass(`主机建房：房间码 ${info.roomCode}，端口 ${info.port}`);

  const guest = new PvpSession({
    role: 'guest', game: 'xiangqi', mode: 'duel', params: {}, nick: '冒烟客机',
    sender: guestSender, target: { host: '127.0.0.1', port: info.port, roomCode: info.roomCode },
    deps
  });
  const joined = await guest.start();
  assert.equal(joined.roomCode, info.roomCode);
  assert.equal(joined.hostNick, '冒烟房主');
  assert.equal(guest.state, 'waiting');
  assert.equal(host.state, 'waiting');
  assert.equal(host.room.guestNick, '冒烟客机');
  assert.ok(host.sentLog.some((m) => m.t === 'helloAck'), '主机必须回 helloAck');
  pass('hello / helloAck 握手完成，主机记录客机昵称');

  // 客机 pin 主机公钥（地牢合作凭证验签用；象棋也随握手下发）。
  assert.ok(guest.pinnedHostPubKey, '客机必须 pin 主机公钥');
  pass('客机已 pin 主机 Ed25519 公钥');

  guest.sendToPeer('join', { roomCode: info.roomCode, nick: '冒烟客机', game: 'xiangqi', mode: 'duel' });
  guest.sendToPeer('ready', { ready: true });
  await waitFor(() => host.room.guestReady === true, 2000, '主机收到客机 ready');
  pass('join + 客机 ready 送达主机');

  host.sendToPeer('ready', { ready: true });
  await waitFor(() => guest.room.hostReady === true, 2000, '客机收到主机 ready');
  pass('主机 ready 送达客机');

  const startAt = now() + 500;
  host.sendToPeer('start', { startAt, params: {}, side: 'first' });
  await waitFor(() => guest.state === 'playing', 2000, '客机进入 playing');
  const startMsg = guestSender.events.find((e) => e.payload && e.payload.type === 'msg' && e.payload.env.t === 'start');
  assert.ok(startMsg, '客机必须收到 start 消息');
  assert.equal(startMsg.payload.env.d.side, 'first');
  assert.equal(host.room.phase, 'playing');
  pass('start 下发，客机进入 playing');

  // 心跳：1Hz 互发 ping/pong，2 个周期内不得出现丢包或 peerLost。
  await sleep(2300);
  assert.equal(host.missCount, 0, `主机心跳丢包：${host.missCount}`);
  assert.equal(guest.missCount, 0, `客机心跳丢包：${guest.missCount}`);
  assert.notEqual(host.state, 'peerLost');
  assert.notEqual(guest.state, 'peerLost');
  pass('1Hz 心跳往返正常（0 次丢失）');

  // 战绩：双方 leave 后各写一条，且不含任何隐私红线键。
  host.leave('quit');
  guest.leave('quit');
  const data = records.get();
  assert.ok(data.matches.length >= 2, `战绩条数异常：${data.matches.length}`);
  const serialized = JSON.stringify(data.matches);
  for (const key of PRIVACY_FORBIDDEN_KEYS) {
    assert.ok(!serialized.includes(`"${key}"`), `战绩不得含 ${key}`);
  }
  assert.ok(!serialized.includes(info.roomCode), '战绩不得含房间码');
  pass(`战绩写入 ${data.matches.length} 条，且不含 IP/端口/路径/房间码`);

  host.dispose();
  guest.dispose();
}

async function phaseB(ws, dgram) {
  process.stdout.write('\n[B] 版本不一致：主机在 hello 阶段即拒绝（appVersion / proto / 信封 v）\n');
  const now = makeClock();
  const host = new PvpSession({
    role: 'host', game: 'xiangqi', mode: 'duel', params: {}, nick: '版本房主',
    sender: makeSender('host'),
    deps: { ws, dgram, crypto, now, randomBytes: crypto.randomBytes, appVersion: APP_VERSION, lanPort: 0, announceIntervalMs: 200 }
  });
  const info = await host.start();

  const guest = new PvpSession({
    role: 'guest', game: 'xiangqi', mode: 'duel', params: {}, nick: '旧版客机',
    sender: makeSender('guest'),
    target: { host: '127.0.0.1', port: info.port, roomCode: info.roomCode },
    deps: { ws, dgram, crypto, now, randomBytes: crypto.randomBytes, appVersion: '3.5.0', lanPort: 0 }
  });

  let code = '';
  try {
    await guest.start();
  } catch (error) {
    code = error.code || '';
  }
  assert.equal(code, 'E_PVP_VERSION', `应被 E_PVP_VERSION 拒绝，实际：${code || '未被拒绝'}`);
  assert.equal(host.room.guestNick, null, '被拒客机不得进入房间');
  pass('appVersion 不一致 → E_PVP_VERSION，且不进入房间状态机');

  host.dispose();
  guest.dispose();

  // ── S-3：proto 不一致（hello.d.proto / 信封 v）也必须回 err{E_PVP_VERSION} 并关闭 ──
  for (const variant of ['proto', 'envelope']) {
    const now2 = makeClock();
    const hostSender = makeSender('host');
    const host2 = new PvpSession({
      role: 'host', game: 'xiangqi', mode: 'duel', params: {}, nick: 'proto 房主',
      sender: hostSender,
      deps: { ws, dgram, crypto, now: now2, randomBytes: crypto.randomBytes, appVersion: APP_VERSION, lanPort: 0, announceIntervalMs: 200 }
    });
    const info2 = await host2.start();

    const raw = new ws.WebSocket(`ws://127.0.0.1:${info2.port}`);
    const inbound = [];
    let closedCode = 0;
    await new Promise((resolve, reject) => {
      raw.on('open', resolve);
      raw.on('error', reject);
    });
    raw.on('message', (data) => inbound.push(String(data)));
    raw.on('close', (c) => { closedCode = c; });

    const frame = variant === 'proto'
      ? { v: PROTO_VERSION, t: 'hello', s: 1, r: info2.roomCode, f: 'g', d: { appVersion: APP_VERSION, proto: PROTO_VERSION + 1, nick: '新版客机' } }
      : { v: PROTO_VERSION + 1, t: 'hello', s: 1, r: info2.roomCode, f: 'g', d: { appVersion: APP_VERSION, proto: PROTO_VERSION, nick: '新版客机' } };
    raw.send(JSON.stringify(frame));

    await waitFor(() => closedCode !== 0, 3000, `主机因 ${variant} 不一致关闭连接`);
    const errFrame = inbound
      .map((text) => { try { return JSON.parse(text); } catch { return null; } })
      .find((env) => env && env.t === 'err' && env.d && env.d.code === 'E_PVP_VERSION');
    assert.ok(errFrame, `${variant} 不一致必须回 err{E_PVP_VERSION}，实收：${JSON.stringify(inbound)}`);
    assert.equal(host2.ctx.badCount, 0, `${variant} 不一致不得计入 10 条非法配额`);
    assert.equal(host2.room.guestNick, null, `${variant} 不一致不得登记客机`);
    assert.notEqual(host2.state, 'waiting', `${variant} 不一致不得进入房间状态机`);
    pass(`${variant === 'proto' ? 'hello.d.proto' : '信封 v'} 不一致 → err{E_PVP_VERSION} + 关闭码 ${closedCode}，不计入配额`);

    try { raw.close(); } catch { /* 忽略 */ }
    host2.dispose();
  }
}

async function phaseC(ws, dgram) {
  process.stdout.write('\n[C] 协议违规：连续 10 条非法帧 → 断开并判对端负\n');
  const now = makeClock();
  const hostSender = makeSender('host');
  const host = new PvpSession({
    role: 'host', game: 'xiangqi', mode: 'duel', params: {}, nick: '校验房主',
    sender: hostSender,
    deps: { ws, dgram, crypto, now, randomBytes: crypto.randomBytes, appVersion: APP_VERSION, lanPort: 0, announceIntervalMs: 200 }
  });
  const info = await host.start();

  const raw = new ws.WebSocket(`ws://127.0.0.1:${info.port}`);
  let closedCode = 0;
  await new Promise((resolve, reject) => {
    raw.on('open', resolve);
    raw.on('error', reject);
  });
  raw.on('close', (code) => { closedCode = code; });

  // 10 条非法帧（非 JSON），期间不发送任何合法消息 → 计数不清零。
  for (let i = 0; i < 10; i += 1) {
    raw.send(`not-json-${i}`);
    await sleep(15);
  }
  await waitFor(() => closedCode !== 0, 3000, '主机断开违规连接');
  const errEvt = hostSender.events.find((e) => e.payload && e.payload.type === 'error' && e.payload.reason === 'E_PVP_PROTOCOL');
  assert.ok(errEvt, '主机必须推送 E_PVP_PROTOCOL 错误事件');
  assert.equal(host.state, 'finished');
  const finished = hostSender.events.find((e) => e.payload && e.payload.state === 'finished');
  assert.equal(finished.payload.outcome, 'win', '对端违规 → 本端判胜');
  pass(`10 条非法帧 → 主机以关闭码 ${closedCode} 断开并判对端负`);

  try { raw.close(); } catch { /* 忽略 */ }
  host.dispose();
}

async function phaseD(ws, dgram) {
  process.stdout.write('\n[D] 判负漏洞回归：对端 5KB 超长帧 → 本端必须判胜\n');
  const now = makeClock();
  const store = makeMemoryStore();
  const records = createPvpRecords({ store, now, randomBytes: crypto.randomBytes });
  const hostSender = makeSender('host');
  const host = new PvpSession({
    role: 'host', game: 'xiangqi', mode: 'duel', params: {}, nick: '超长房主',
    sender: hostSender,
    deps: { ws, dgram, crypto, now, randomBytes: crypto.randomBytes, appVersion: APP_VERSION, records, lanPort: 0, announceIntervalMs: 200 }
  });
  const info = await host.start();

  const raw = new ws.WebSocket(`ws://127.0.0.1:${info.port}`);
  let closedCode = 0;
  await new Promise((resolve, reject) => {
    raw.on('open', resolve);
    raw.on('error', reject);
  });
  raw.on('close', (code) => { closedCode = code; });

  // 先完成握手，让房间里有对手（否则不会写战绩）。
  raw.send(JSON.stringify({
    v: PROTO_VERSION, t: 'hello', s: 1, r: info.roomCode, f: 'g',
    d: { appVersion: APP_VERSION, proto: PROTO_VERSION, nick: '超长客机' }
  }));
  await waitFor(() => host.state === 'waiting', 3000, '主机进入 waiting');

  // 一条 5KB 帧：超长帧必须立即断开，且本端不得记负。
  raw.send(JSON.stringify({
    v: PROTO_VERSION, t: 'ping', s: 2, r: info.roomCode, f: 'g',
    d: { ts: 1, pad: 'x'.repeat(5000) }
  }));
  await waitFor(() => closedCode !== 0, 3000, '主机因超长帧断开');

  const finished = hostSender.events.find((e) => e.payload && e.payload.state === 'finished');
  assert.ok(finished, '必须结束对局');
  assert.equal(finished.payload.outcome, 'win', '对端超长帧 → 本端判胜（绝不得判负）');
  const saved = records.get().matches[0];
  assert.ok(saved, '必须写一条战绩');
  assert.notEqual(saved.outcome, 'lose', '战绩绝不得为 lose');
  pass(`5KB 超长帧 → 主机以关闭码 ${closedCode} 断开，本端判胜（战绩 ${saved.outcome}）`);

  try { raw.close(); } catch { /* 忽略 */ }
  host.dispose();
}

/**
 * 把 `PvpSession` 桥接成 `board-session.mjs` 需要的客户端（`send` / `on`）。
 * 出站走 `session.sendToPeer`（走完整协议校验 + 真实 ws），入站由 sender 转发。
 * @param {function(): object|null} getSession 取会话
 * @returns {object} 桥接客户端
 */
function makeBoardClient(getSession) {
  const listeners = [];
  /** @type {Array<{t: string, d: object}>} 出站帧记录（断言用） */
  const sent = [];
  return {
    sent,
    send(t, d) {
      const session = getSession();
      if (!session) return Promise.resolve({ ok: false, error: { code: 'E_PVP_NOT_READY', message: '会话未就绪' } });
      try {
        session.sendToPeer(t, d);
        sent.push({ t, d });
        return Promise.resolve({ ok: true, data: {} });
      } catch (error) {
        return Promise.resolve({ ok: false, error: { code: error.code || 'E_PVP_PROTOCOL', message: error.message } });
      }
    },
    on(cb) {
      listeners.push(cb);
      return () => {
        const index = listeners.indexOf(cb);
        if (index >= 0) listeners.splice(index, 1);
      };
    },
    emit(evt) {
      for (const cb of [...listeners]) cb(evt);
    }
  };
}

/** 假 WebContents + 把 PVP_EVENT 转发给桥接客户端。 */
function makeForwardingSender(label, client) {
  const sender = makeSender(label);
  const base = sender.send.bind(sender);
  sender.send = (channel, payload) => {
    base(channel, payload);
    if (client) client.emit(payload);
  };
  return sender;
}

/**
 * 起一对真实 ws 的棋类会话（主机 + 客机），并各自挂上 `board-session`。
 * @param {object} opts 选项
 * @returns {Promise<object>} 一对会话
 */
async function startBoardPair(ws, dgram, opts) {
  const { game, params, core, session: sessionMod, adapter, hostNick, guestNick } = opts;
  const now = makeClock();
  const hostStore = makeMemoryStore();
  const guestStore = makeMemoryStore();
  const hostRecords = createPvpRecords({ store: hostStore, now, randomBytes: crypto.randomBytes });
  const guestRecords = createPvpRecords({ store: guestStore, now, randomBytes: crypto.randomBytes });

  let hostSession = null;
  let guestSession = null;
  const hostClient = makeBoardClient(() => hostSession);
  const guestClient = makeBoardClient(() => guestSession);

  hostSession = new PvpSession({
    role: 'host', game, mode: 'duel', params, nick: hostNick,
    sender: makeForwardingSender('host', hostClient),
    deps: { ws, dgram, crypto, now, randomBytes: crypto.randomBytes, appVersion: APP_VERSION, records: hostRecords, lanPort: 0, announceIntervalMs: 200 }
  });
  const info = await hostSession.start();

  guestSession = new PvpSession({
    role: 'guest', game, mode: 'duel', params: {}, nick: guestNick,
    sender: makeForwardingSender('guest', guestClient),
    target: { host: '127.0.0.1', port: info.port, roomCode: info.roomCode },
    deps: { ws, dgram, crypto, now, randomBytes: crypto.randomBytes, appVersion: APP_VERSION, records: guestRecords, lanPort: 0 }
  });
  await guestSession.start();
  await waitFor(() => hostSession.state === 'waiting' && guestSession.state === 'waiting', 5000, '双端握手完成');

  // 双方准备。
  hostSession.sendToPeer('ready', { ready: true });
  guestSession.sendToPeer('ready', { ready: true });
  await sleep(60);

  const hostBoard = sessionMod.createBoardSession({ adapter, client: hostClient, role: 'host', now, random: opts.random });
  const guestBoard = sessionMod.createBoardSession({ adapter, client: guestClient, role: 'guest', now, random: opts.random });
  hostClient.on((evt) => { hostBoard.handleEvent(evt).catch(() => {}); });
  guestClient.on((evt) => { guestBoard.handleEvent(evt).catch(() => {}); });

  return {
    info, now, hostSession, guestSession, hostBoard, guestBoard,
    hostRecords, guestRecords, hostClient, guestClient,
    dispose() {
      guestSession.dispose();
      hostSession.dispose();
    }
  };
}

async function phaseE(ws, dgram) {
  process.stdout.write('\n[E] 象棋双实例对局：建房 → 握手 → 准备 → 开局 → 走子同步 → 结算 → 战绩\n');
  const core = await import(pathToFileURL(path.join(ROOT, 'renderer/pvp/board-core.mjs')).href);
  const sessionMod = await import(pathToFileURL(path.join(ROOT, 'renderer/pvp/board-session.mjs')).href);
  const engine = await import(pathToFileURL(path.join(ROOT, 'renderer/xiangqi/engine.mjs')).href);
  const adapter = core.createXiangqiAdapter(engine);

  const pair = await startBoardPair(ws, dgram, {
    game: 'xiangqi',
    params: { firstMove: 'host', timeLimitSec: 60, gameLimitSec: 1200, undoLeft: 2 },
    core, session: sessionMod, adapter,
    hostNick: '象棋房主', guestNick: '象棋客机',
    random: () => 0
  });
  const { hostBoard, guestBoard, hostSession, guestSession, hostRecords, guestRecords } = pair;

  // 主机开局（发 start{params, side}）。
  const hostSide = await hostBoard.hostStart({ firstMove: 'host', timeLimitSec: 60, gameLimitSec: 1200, undoLeft: 2 });
  assert.equal(hostSide, 'first', 'firstMove=host → 主机必须先手');
  await waitFor(() => guestBoard.isStarted(), 3000, '客机收到 start 并开局');
  pass(`开局：主机执${hostSide === 'first' ? '红（先手）' : '黑'}，客机已同步 params 与 side`);

  const first = hostBoard.snapshot();
  const firstGuest = guestBoard.snapshot();
  assert.deepEqual(firstGuest.board, first.board, '开局双端棋盘必须一致');
  assert.equal(firstGuest.hash, first.hash, '开局双端 boardHash 必须一致');
  assert.equal(first.mySide, engine.RED);
  assert.equal(firstGuest.mySide, engine.BLACK);

  // 走 12 手（真实 engine + 真实 boardHash + 真实协议 + 真实 ws）。
  let steps = 0;
  for (let i = 0; i < 12; i += 1) {
    const mover = hostBoard.isMyTurn() ? hostBoard : guestBoard;
    const snap = mover.snapshot();
    if (snap.result) break;
    const all = engine.allLegalMoves(snap.board, snap.side);
    assert.ok(all.length > 0, `第 ${i + 1} 手必须有合法走法`);
    const outcome = await mover.move(all[0]);
    assert.equal(outcome.verdict, core.VERDICT.OK, `第 ${i + 1} 手必须通过：${JSON.stringify(outcome)}`);
    await sleep(40);
    steps += 1;
  }
  await waitFor(() => hostBoard.snapshot().ply === steps && guestBoard.snapshot().ply === steps, 3000, '双端手数同步');

  const a = hostBoard.snapshot();
  const b = guestBoard.snapshot();
  assert.equal(a.ply, steps, `主机手数应为 ${steps}`);
  assert.equal(b.ply, steps, `客机手数应为 ${steps}`);
  assert.deepEqual(a.board, b.board, `${steps} 手后双端棋盘必须 deepEqual`);
  assert.equal(a.hash, b.hash, `${steps} 手后双端 boardHash 必须一致`);
  assert.deepEqual(a.history.map((h) => h.mv), b.history.map((h) => h.mv), '双端棋谱必须一致');
  pass(`${steps} 手走子同步：双端棋盘 deepEqual、boardHash 一致、棋谱一致`);

  // 结算：客机认输 → 主机判胜、客机判负，各写一条战绩。
  await guestBoard.surrender();
  await waitFor(() => hostSession.state === 'finished' && guestSession.state === 'finished', 3000, '双端结算');

  const hostSaved = hostRecords.get().matches[0];
  const guestSaved = guestRecords.get().matches[0];
  assert.ok(hostSaved, '主机必须写一条战绩');
  assert.ok(guestSaved, '客机必须写一条战绩');
  assert.equal(hostSaved.game, 'xiangqi');
  assert.equal(hostSaved.outcome, 'win', '客机认输 → 主机判胜');
  assert.equal(guestSaved.outcome, 'lose', '客机认输 → 客机判负（result 语义必须取反）');
  for (const saved of [hostSaved, guestSaved]) {
    const text = JSON.stringify(saved);
    for (const key of PRIVACY_FORBIDDEN_KEYS) {
      assert.ok(!text.includes(`"${key}"`), `战绩不得含隐私键 ${key}`);
    }
  }
  pass(`结算：主机战绩 ${hostSaved.outcome} / 客机战绩 ${guestSaved.outcome}，均不含隐私键`);

  pair.dispose();
}

async function phaseF(ws, dgram) {
  process.stdout.write('\n[F] 非法走法分支：客机伪造非法 move → 主机判客机负\n');
  const core = await import(pathToFileURL(path.join(ROOT, 'renderer/pvp/board-core.mjs')).href);
  const sessionMod = await import(pathToFileURL(path.join(ROOT, 'renderer/pvp/board-session.mjs')).href);
  const engine = await import(pathToFileURL(path.join(ROOT, 'renderer/xiangqi/engine.mjs')).href);
  const adapter = core.createXiangqiAdapter(engine);

  const pair = await startBoardPair(ws, dgram, {
    game: 'xiangqi',
    params: { firstMove: 'host', timeLimitSec: 60, gameLimitSec: 1200, undoLeft: 2 },
    core, session: sessionMod, adapter,
    hostNick: '判负房主', guestNick: '违规客机',
    random: () => 0
  });
  const { hostBoard, guestSession, hostSession, hostRecords, guestRecords, hostClient } = pair;

  await hostBoard.hostStart({ firstMove: 'host', timeLimitSec: 60, gameLimitSec: 1200, undoLeft: 2 });
  await waitFor(() => hostBoard.isStarted(), 3000, '主机开局');

  // 客机**绕过 board-session** 直接用协议层发一手非法走法（走空位）。
  guestSession.sendToPeer('move', {
    game: 'xiangqi', mv: { from: 45, to: 46 }, boardHash: 'deadbeef', ply: 1
  });

  await waitFor(() => hostSession.state === 'finished' && guestSession.state === 'finished', 4000, '非法走法触发结算');
  const errFrame = hostClient.sent.find((f) => f.t === 'err');
  assert.ok(errFrame, '主机必须发 err 通知');
  assert.equal(errFrame.d.code, 'E_PVP_ILLEGAL_MOVE', '错误码必须是 E_PVP_ILLEGAL_MOVE');
  const resultFrame = hostClient.sent.find((f) => f.t === 'result');
  assert.ok(resultFrame, '主机必须发 result 结算');
  assert.equal(resultFrame.d.outcome, 'win', '检测方判胜 → 发送方判负');
  assert.equal(hostRecords.get().matches[0].outcome, 'win', '主机战绩必须为 win');
  assert.equal(guestRecords.get().matches[0].outcome, 'lose', '违规客机战绩必须为 lose');
  pass('非法走法 → err{E_PVP_ILLEGAL_MOVE} + 主机判胜 / 违规方判负（战绩 win / lose）');

  pair.dispose();
}

async function phaseG(ws, dgram) {
  process.stdout.write('\n[G] boardHash 分叉分支：合法走法 + 错误哈希 → 双方判和\n');
  const core = await import(pathToFileURL(path.join(ROOT, 'renderer/pvp/board-core.mjs')).href);
  const sessionMod = await import(pathToFileURL(path.join(ROOT, 'renderer/pvp/board-session.mjs')).href);
  const engine = await import(pathToFileURL(path.join(ROOT, 'renderer/gomoku/engine.mjs')).href);
  const adapter = core.createGomokuAdapter(engine);

  const pair = await startBoardPair(ws, dgram, {
    game: 'gomoku',
    params: { firstMove: 'random', timeLimitSec: 30, gameLimitSec: 0, undoLeft: 2 },
    core, session: sessionMod, adapter,
    hostNick: '分叉房主', guestNick: '分叉客机',
    // random()>=0.5 → 主机执后手 → **客机先手**，这样客机发的 move 才轮到它自己。
    random: () => 0.9
  });
  const { hostBoard, guestSession, hostSession, hostRecords, guestRecords, hostClient } = pair;

  const side = await hostBoard.hostStart({ firstMove: 'random', timeLimitSec: 30, gameLimitSec: 0, undoLeft: 2 });
  assert.equal(side, 'second', '主机必须执后手（客机先手）');
  await waitFor(() => hostBoard.isStarted(), 3000, '主机开局');

  // 客机发一手**合法**落子，但 boardHash 与主机本地 applyMove 结果不符。
  guestSession.sendToPeer('move', {
    game: 'gomoku', mv: { i: 112 }, boardHash: 'ffffffff', ply: 1
  });

  await waitFor(() => hostSession.state === 'finished' && guestSession.state === 'finished', 4000, '分叉触发结算');
  const errFrame = hostClient.sent.find((f) => f.t === 'err');
  assert.equal(errFrame.d.code, 'E_PVP_STATE_DIVERGED', '错误码必须是 E_PVP_STATE_DIVERGED');
  const resultFrame = hostClient.sent.find((f) => f.t === 'result');
  assert.equal(resultFrame.d.outcome, 'draw', '分叉必须判和（不得判任一方负）');
  assert.equal(hostRecords.get().matches[0].outcome, 'draw', '主机战绩必须为 draw');
  assert.equal(guestRecords.get().matches[0].outcome, 'draw', '客机战绩必须为 draw');
  pass('boardHash 分叉 → err{E_PVP_STATE_DIVERGED} + 双方战绩 draw（本局作废）');

  pair.dispose();
}

async function main() {
  process.stdout.write(`联机对战冒烟（proto=${PROTO_VERSION}，appVersion=${APP_VERSION}）\n`);
  let ws;
  try {
    ws = require('ws');
  } catch {
    process.stderr.write('❌ 缺少 ws 依赖：请先执行 `npm i ws --omit=optional`\n');
    process.exitCode = 1;
    return;
  }
  const dgram = require('node:dgram');

  await phaseA(ws, dgram);
  await phaseB(ws, dgram);
  await phaseC(ws, dgram);
  await phaseD(ws, dgram);
  await phaseE(ws, dgram);
  await phaseF(ws, dgram);
  await phaseG(ws, dgram);

  process.stdout.write(`\n全部通过：${results.length} 项断言\n`);
  process.stdout.write('SMOKE: PASS\n');
}

main().catch((error) => {
  process.stderr.write(`\n❌ 冒烟失败：${error && error.stack ? error.stack : error}\n`);
  process.stdout.write('SMOKE: FAIL\n');
  process.exitCode = 1;
});
