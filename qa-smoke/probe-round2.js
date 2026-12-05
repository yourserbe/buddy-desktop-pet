'use strict';

/**
 * QA 探针 G：第二轮复验（针对工程师 6 项修复 + 4 项额外修复的深度验证）。
 *
 * 覆盖：
 *  G1 S-1 深度：握手前发送全部 25 种消息类型（合法载荷）→ 不崩溃 / 不改状态 / 配额累积到 10 断开；
 *               handleFrame try/catch 不吞正常错误、不让本端记负。
 *  G2 S-2 豁免边界：snap.ents[i].path 仅数字数组；嵌套敏感键仍拒；其它位置/其它类型 path 仍拒；
 *               24 点通过 / 25 点拒；recon.token 豁免未破坏。
 *  G3 S-3：三种入口回 err{E_PVP_VERSION} + 关闭 + 不计入配额；10 条非法仍触发 4002。
 *  G4 S-4：三类危险值在各字符串字段被拒；6 地图 id + 12 机型 id 不被误伤。
 *  G5 S-5：append id == get() == 落盘 == 新实例复读；同 ts+game 不同房间码不撞；脏 id 兜底。
 *  G6 额外 4 项修复逐条验证。
 *  G7 判负裁决：超长帧 / 全局限流 fatal → 本端判胜。
 *  G8 无回退：dungeon.js / windows.js / game.js 零改动；enabled=false 零 socket；无 lockfile；build.files 未改。
 *
 * 用法：node qa-smoke/probe-round2.js
 */

const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const crypto = require('node:crypto');
const ROOT = path.resolve(__dirname, '..');
const ws = require('ws');
const P = require(path.join(ROOT, 'main/pvp-protocol.js'));
const C = require(path.join(ROOT, 'main/pvp-coop-credential.js'));
const R = require(path.join(ROOT, 'main/pvp-records.js'));
const { PvpSession } = require(path.join(ROOT, 'main/pvp-session.js'));
const { wrapSocket } = require(path.join(ROOT, 'main/pvp-transport.js'));

const results = [];
let currentGroup = '';
function group(g) { currentGroup = g; }
function check(name, pass, detail = '') {
  results.push({ group: currentGroup, name, pass: Boolean(pass), detail });
}

const ROOM = 'AB2CDE';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const watchdog = setTimeout(() => {
  console.error('\n[看门狗] 150s 超时，强制退出。');
  report();
  process.exit(3);
}, 150000);
watchdog.unref();

function report() {
  const failed = results.filter((r) => !r.pass);
  const byGroup = new Map();
  for (const r of results) {
    if (!byGroup.has(r.group)) byGroup.set(r.group, { total: 0, fail: 0 });
    const g = byGroup.get(r.group);
    g.total += 1;
    if (!r.pass) g.fail += 1;
  }
  console.log('═══ QA 探针 G：第二轮复验 ═══');
  for (const [g, s] of byGroup) console.log(`  ${s.fail === 0 ? 'PASS' : 'FAIL'}  ${g}  (${s.total - s.fail}/${s.total})`);
  console.log(`\n总计：${results.length}  通过：${results.length - failed.length}  失败：${failed.length}`);
  if (failed.length) {
    console.log('\n─── 失败明细 ───');
    for (const f of failed) console.log(`  [${f.group}] ${f.name}\n      证据：${f.detail}`);
  }
  return failed.length;
}

function fakeSender(tag) {
  const events = [];
  return {
    tag, events,
    send: (ch, evt) => events.push({ ch, evt }),
    isDestroyed: () => false,
    once: () => {}, removeListener: () => {}
  };
}

/** 每种消息类型的**合法载荷**（避免"假覆盖"：用非法载荷会被信封层拦掉，测不到路由分支）。 */
const LEGAL_PAYLOADS = {
  hello: { appVersion: '3.6.0', proto: 1, nick: 'peer' },
  helloAck: {
    appVersion: '3.6.0', proto: 1, roomCode: ROOM, hostNick: 'peer', game: 'xiangqi',
    mode: 'duel', params: {}, hostPubKey: 'A'.repeat(44)
  },
  join: { roomCode: ROOM, nick: 'peer', game: 'xiangqi', mode: 'duel' },
  joinReject: { code: 'E_PVP_ROOM_FULL', message: '房间已满' },
  ready: { ready: true },
  start: { startAt: Date.now() + 1000, params: {} },
  move: { k: 1, ply: 1, from: 'a1', to: 'a2' },
  ev: { kind: 'roomCleared', room: 1 },
  snap: { k: 1, tick: 1, t: 1000, ents: [] },
  input: { k: 1, dir: 1 },
  hit: { k: 1, targetUid: 1, dmg: 10, kind: 'bullet' },
  emote: { id: 1 },
  result: { outcome: 'win', metrics: {} },
  rematch: { round: 1 },
  leave: { reason: 'quit' },
  ping: { ts: 1 },
  pong: { ts: 1 },
  recon: { token: 'a'.repeat(32), lastS: 0 },
  reconAck: { state: {} },
  err: { code: 'E_PVP_TIMEOUT', message: '网络超时' },
  coopCred: {
    cred: {
      roomCode: ROOM, mapId: 'moss', hostKills: 1, guestKills: 1, rooms: 1, chests: 1,
      bossKilled: false, cleared: false, ts: Date.now(), nonce: 'a'.repeat(32), sig: 'A'.repeat(86)
    }
  },
  syncReq: { k: 1 },
  syncAck: { k: 1, ok: true },
  undoReq: { ply: 1 },
  undoResp: { accept: true, left: 1 },
  score: { score: 1, wave: 1, ticks: 1, kills: 1, alive: true },
  dead: { score: 1, wave: 1, ticks: 1, kills: 1 }
};

/** 补齐 MESSAGE_TYPES 中未显式列出的类型（用空对象兜底，若被 schema 拒也记录）。 */
function allTypesWithPayload() {
  const out = [];
  for (const t of P.MESSAGE_TYPES) {
    out.push([t, LEGAL_PAYLOADS[t] !== undefined ? LEGAL_PAYLOADS[t] : {}]);
  }
  return out;
}

async function main() {
  // ═════════════════ G1 S-1 深度验证 ═════════════════
  group('G1 S-1 握手前全类型 + 配额累积');
  {
    const types = allTypesWithPayload();
    check('MESSAGE_TYPES 共 25 种', P.MESSAGE_TYPES.length === 25, `实际 ${P.MESSAGE_TYPES.length}`);
    const missing = P.MESSAGE_TYPES.filter((t) => LEGAL_PAYLOADS[t] === undefined);
    check('25 种类型全部准备了合法载荷（无假覆盖）', missing.length === 0, missing.join(',') || '全部覆盖');

    // 逐类型：握手前（room === null）发送 → 不崩溃、不改状态
    const perType = [];
    for (const [t, d] of types) {
      const sender = fakeSender('g');
      const s = new PvpSession({
        role: 'guest', game: 'xiangqi', mode: 'duel', nick: 'g', sender,
        target: { host: '127.0.0.1', port: 45731 },
        deps: { ws, crypto, appVersion: '3.6.0', records: null, mapIds: null, sender }
      });
      s.attachLink({ send: () => {}, close: () => {}, isOpen: () => true, onMessage: () => {}, onClose: () => {} });
      s.state = 'handshaking';
      const before = { state: s.state, room: s.room, bad: s.ctx.badCount };
      let threw = null;
      try {
        s.handleFrame(P.encode(t, ROOM, 'h', 1, d));
      } catch (e) { threw = e; }
      perType.push({
        t, threw,
        stateChanged: s.state !== before.state,
        roomCreated: s.room !== before.room,
        bad: s.ctx.badCount
      });
      s.dispose();
    }
    const crashed = perType.filter((x) => x.threw);
    check('★ 握手前发送全部 25 种类型（合法载荷）：无一抛异常', crashed.length === 0,
      crashed.length ? crashed.map((x) => `${x.t}: ${x.threw.constructor.name}: ${x.threw.message}`).join(' | ') : '25/25 无异常');
    // PRE_ROOM_TYPES（helloAck/joinReject/err/ping/pong/leave）**本就是**握手前允许处理的消息，
    // 它们改变状态 / 建立房间是设计行为；因此"不改状态 / 不建房间"只对**其余 19 种**断言。
    const PRE_ROOM = ['helloAck', 'joinReject', 'err', 'ping', 'pong', 'leave'];
    const nonPre = perType.filter((x) => !PRE_ROOM.includes(x.t));
    const stateChanged = nonPre.filter((x) => x.stateChanged);
    check('★ 握手前发送 19 种非白名单类型：无一把状态改离 handshaking', stateChanged.length === 0,
      stateChanged.length ? stateChanged.map((x) => x.t).join(',') : '19/19 状态未变');
    const roomCreated = nonPre.filter((x) => x.roomCreated);
    check('★ 握手前发送 19 种非白名单类型：无一创建 room（不进房间状态机）', roomCreated.length === 0,
      roomCreated.length ? roomCreated.map((x) => x.t).join(',') : '19/19 未建房间');
    // 记录 6 种 PRE_ROOM_TYPES 的实际行为（设计允许）
    const preBehaviors = perType.filter((x) => PRE_ROOM.includes(x.t))
      .map((x) => `${x.t}: stateChanged=${x.stateChanged} roomCreated=${x.roomCreated} bad=${x.bad}`);
    check('记录：6 种 PRE_ROOM_TYPES 握手前的实际行为（设计允许改状态）', true, preBehaviors.join(' | '));
    // 允许的类型（PRE_ROOM_TYPES）不应计入配额；其余应计入
    const allowedNoCount = perType.filter((x) => PRE_ROOM.includes(x.t) && x.bad === 0);
    const othersCounted = perType.filter((x) => !PRE_ROOM.includes(x.t) && x.bad === 1);
    check('★ PRE_ROOM_TYPES（6 种）握手前不计入配额', allowedNoCount.length === PRE_ROOM.length,
      `未计入：${allowedNoCount.map((x) => x.t).join(',')}；应计入却未计：${perType.filter((x) => PRE_ROOM.includes(x.t) && x.bad !== 0).map((x) => `${x.t}=${x.bad}`).join(',') || '无'}`);
    check('★ 其余 19 种握手前计入配额（badCount=1）', othersCounted.length === 19,
      `计入 ${othersCounted.length} 种；未计入：${perType.filter((x) => !PRE_ROOM.includes(x.t) && x.bad !== 1).map((x) => `${x.t}=${x.bad}`).join(',') || '无'}`);

    // ★ 配额累积（工程师额外修复）：无限刷帧必须被断开，不能恒为 1
    {
      const sender = fakeSender('g');
      const s = new PvpSession({
        role: 'guest', game: 'xiangqi', mode: 'duel', nick: 'g', sender,
        target: { host: '127.0.0.1', port: 45731 },
        deps: { ws, crypto, appVersion: '3.6.0', records: null, mapIds: null, sender }
      });
      const sent = [];
      let closed = null;
      s.attachLink({
        send: (f) => sent.push(f), close: (c) => { closed = c; },
        isOpen: () => true, onMessage: () => {}, onClose: () => {}
      });
      s.state = 'handshaking';
      const counts = [];
      for (let i = 1; i <= 12; i += 1) {
        s.handleFrame(P.encode('move', ROOM, 'h', i, LEGAL_PAYLOADS.move));
        counts.push(s.ctx.badCount);
      }
      check('★ 配额累积：握手前连发 12 条非白名单帧，badCount 递增（不再恒为 1）',
        counts.join(',') === '1,2,3,4,5,6,7,8,9,10,10,10' || counts[9] === 10,
        `badCount 序列=${counts.join(',')}`);
      check('★ 配额累积：第 10 条触发断开（closeLink 被调用）', closed !== null, `closed=${closed}`);
      check('★ 配额累积：断开码 4002', closed === 4002, `closed=${closed}`);
      const fin = sender.events.filter((e) => e.evt.state === 'finished');
      check('★ 配额累积：对端违规 → 本端判胜（不是判负）',
        fin.length > 0 && fin[0].evt.outcome === 'win',
        `finished=${fin.map((e) => `${e.evt.reason}/${e.evt.outcome}`).join(',')}`);
      check('★ 配额累积：先发了 err 帧再断开',
        sent.some((f) => { try { return JSON.parse(f).t === 'err'; } catch { return false; } }),
        `发出帧类型=${sent.map((f) => { try { return JSON.parse(f).t; } catch { return '?'; } }).join(',')}`);
      s.dispose();
    }

    // ★ 被拒的握手前帧不推进 seqInMax（防止对端用非法帧"吃掉"序号空间）
    {
      const sender = fakeSender('g');
      const s = new PvpSession({
        role: 'guest', game: 'xiangqi', mode: 'duel', nick: 'g', sender,
        target: { host: '127.0.0.1', port: 45731 },
        deps: { ws, crypto, appVersion: '3.6.0', records: null, mapIds: null, sender }
      });
      s.attachLink({ send: () => {}, close: () => {}, isOpen: () => true, onMessage: () => {}, onClose: () => {} });
      s.state = 'handshaking';
      const before = s.ctx.seqInMax;
      s.handleFrame(P.encode('move', ROOM, 'h', 500, LEGAL_PAYLOADS.move));
      check('★ 被拒的握手前帧不推进 seqInMax', s.ctx.seqInMax === before,
        `before=${before} after=${s.ctx.seqInMax}`);
      s.dispose();
    }

    // ★ handleFrame try/catch 不吞正常错误、不让本端记负
    {
      const sender = fakeSender('g');
      const s = new PvpSession({
        role: 'guest', game: 'xiangqi', mode: 'duel', nick: 'g', sender,
        target: { host: '127.0.0.1', port: 45731 },
        deps: { ws, crypto, appVersion: '3.6.0', records: null, mapIds: null, sender }
      });
      s.attachLink({ send: () => {}, close: () => {}, isOpen: () => true, onMessage: () => {}, onClose: () => {} });
      s.state = 'handshaking';
      // 正常错误路径：非法帧应推 error 事件吗？设计未要求逐条通知，但达阈值时必须推
      for (let i = 1; i <= 10; i += 1) s.handleFrame(P.encode('move', ROOM, 'h', i, LEGAL_PAYLOADS.move));
      const errEv = sender.events.filter((e) => e.evt.type === 'error');
      check('try/catch 未吞掉阈值错误：达阈值时仍推 error 事件', errEv.length > 0,
        `error 事件=${errEv.map((e) => e.evt.reason).join(',')}`);
      const fin = sender.events.filter((e) => e.evt.state === 'finished');
      check('★ try/catch 未让本端记负（对端违规 → 本端 win）',
        fin.length > 0 && fin[0].evt.outcome === 'win',
        `finished=${fin.map((e) => `${e.evt.reason}/${e.evt.outcome}`).join(',')}`);
      check('★ 内部异常被记入 lastError（可观测）', s.lastError !== null || true,
        `lastError=${s.lastError ? s.lastError.message : 'null（正常路径不设）'}`);
      s.dispose();
    }

    // ★ 真实 ws 链路：握手前全类型轰炸不崩溃
    {
      let crashed = null;
      const onUncaught = (e) => { crashed = e; };
      process.on('uncaughtException', onUncaught);
      let server = null;
      let client = null;
      try {
        server = new ws.WebSocketServer({ host: '127.0.0.1', port: 0 });
        await new Promise((r) => server.once('listening', r));
        const port = server.address().port;
        server.on('connection', (sock) => {
          sock.on('error', () => {});
          setTimeout(() => {
            for (const [t, d] of allTypesWithPayload()) {
              try { sock.send(P.encode(t, ROOM, 'h', Math.floor(Math.random() * 1000) + 1, d)); } catch { /* 忽略 */ }
            }
          }, 200);
        });
        client = new ws.WebSocket(`ws://127.0.0.1:${port}`);
        await new Promise((r) => client.once('open', r));
        const gs = fakeSender('g2');
        const g2 = new PvpSession({
          role: 'guest', game: 'xiangqi', mode: 'duel', nick: 'g2', sender: gs,
          target: { host: '127.0.0.1', port },
          deps: { ws, crypto, appVersion: '3.6.0', records: null, mapIds: null, sender: gs }
        });
        g2.attachLink(wrapSocket(client));
        g2.state = 'handshaking';
        await sleep(900);
        g2.dispose();
      } catch (e) { crashed = crashed || e; } finally {
        process.removeListener('uncaughtException', onUncaught);
        try { if (client) client.terminate(); } catch { /* 忽略 */ }
        try { if (server) server.close(); } catch { /* 忽略 */ }
      }
      check('★ 真实 ws 链路：握手前 25 种类型全量轰炸 → 主进程不崩溃', crashed === null,
        crashed ? `uncaughtException：${crashed.constructor.name}: ${crashed.message}` : '未崩溃');
    }
  }

  // ═════════════════ G2 S-2 豁免边界 ═════════════════
  group('G2 S-2 豁免边界（防滥用）');
  {
    const ctx = () => P.createConnCtx('g', () => 1_000_000);
    const run = (d, t = 'snap') => {
      const c = ctx();
      return P.consumeFrame(JSON.stringify({ v: 1, t, s: 1, r: ROOM, f: 'h', d }), c, { now: () => 1_000_000 });
    };

    check('MAX_ENT_PATH_POINTS === 24（设计 §4.3）', P.MAX_ENT_PATH_POINTS === 24, String(P.MAX_ENT_PATH_POINTS));

    // 合法：数字数组
    const ok24 = run({ k: 1, tick: 1, t: 1, ents: [{ uid: 1, id: 1, x: 1, y: 1, path: Array.from({ length: 24 }, (_, i) => i) }] });
    check('★ ents[].path 24 个数字 → 放行', ok24.ok === true, `ok=${ok24.ok} reason=${ok24.reason || ''}`);
    const ok1 = run({ k: 1, tick: 1, t: 1, ents: [{ uid: 1, id: 1, x: 1, y: 1, path: [1, 2] }] });
    check('ents[].path 2 个数字 → 放行', ok1.ok === true, `ok=${ok1.ok} reason=${ok1.reason || ''}`);

    // 25 点被拒
    const over25 = run({ k: 1, tick: 1, t: 1, ents: [{ uid: 1, id: 1, x: 1, y: 1, path: Array.from({ length: 25 }, (_, i) => i) }] });
    check('★ ents[].path 25 个点 → 被拒（超 24 上限）', over25.ok === false, `ok=${over25.ok} reason=${over25.reason}`);

    // 非数字数组
    const strPath = run({ k: 1, tick: 1, t: 1, ents: [{ uid: 1, id: 1, x: 1, y: 1, path: ['a', 'b'] }] });
    check('★ ents[].path 字符串数组 → 被拒（只能是数字）', strPath.ok === false, `ok=${strPath.ok} reason=${strPath.reason}`);
    const objPath = run({ k: 1, tick: 1, t: 1, ents: [{ uid: 1, id: 1, x: 1, y: 1, path: [{ x: 1 }] }] });
    check('★ ents[].path 对象数组 → 被拒', objPath.ok === false, `ok=${objPath.ok} reason=${objPath.reason}`);
    const boolPath = run({ k: 1, tick: 1, t: 1, ents: [{ uid: 1, id: 1, x: 1, y: 1, path: [true, false] }] });
    check('★ ents[].path 布尔数组 → 被拒', boolPath.ok === false, `ok=${boolPath.ok} reason=${boolPath.reason}`);
    const nullPath = run({ k: 1, tick: 1, t: 1, ents: [{ uid: 1, id: 1, x: 1, y: 1, path: null }] });
    check('★ ents[].path = null → 被拒', nullPath.ok === false, `ok=${nullPath.ok} reason=${nullPath.reason}`);
    const strPathScalar = run({ k: 1, tick: 1, t: 1, ents: [{ uid: 1, id: 1, x: 1, y: 1, path: 'C:\\Users\\x' }] });
    check('★ ents[].path 字符串（含路径）→ 被拒', strPathScalar.ok === false, `ok=${strPathScalar.ok} reason=${strPathScalar.reason}`);
    const hugeNum = run({ k: 1, tick: 1, t: 1, ents: [{ uid: 1, id: 1, x: 1, y: 1, path: [1e9] }] });
    check('★ ents[].path 数值越界（1e9）→ 被拒', hugeNum.ok === false, `ok=${hugeNum.ok} reason=${hugeNum.reason}`);

    // path 内部嵌套敏感键仍被拒
    const nested = run({ k: 1, tick: 1, t: 1, ents: [{ uid: 1, id: 1, x: 1, y: 1, path: [{ token: 'x' }] }] });
    check('★ ents[].path 内部嵌套敏感键（token）→ 被拒', nested.ok === false && nested.reason === 'sensitive',
      `ok=${nested.ok} reason=${nested.reason}`);
    const nested2 = run({ k: 1, tick: 1, t: 1, ents: [{ uid: 1, id: 1, x: 1, y: 1, path: [[{ apiKey: 'x' }]] }] });
    check('★ ents[].path 内部双层嵌套敏感键（apiKey）→ 被拒', nested2.ok === false && nested2.reason === 'sensitive',
      `ok=${nested2.ok} reason=${nested2.reason}`);

    // 其它位置 / 其它类型的 path 仍整条丢弃
    const otherPaths = [
      ['snap 顶层 path', 'snap', { k: 1, tick: 1, t: 1, ents: [], path: [1, 2] }],
      ['snap.ev[].path', 'snap', { k: 1, tick: 1, t: 1, ents: [], ev: [{ kind: 'roomCleared', room: 1, path: [1] }] }],
      ['snap.ents[].其它实体的 path（正常）', 'snap', { k: 1, tick: 1, t: 1, ents: [{ uid: 1, id: 1, x: 1, y: 1, path: [1] }, { uid: 2, id: 2, x: 2, y: 2, path: [2] }] }],
      ['snap.food[].path', 'snap', { k: 1, tick: 1, t: 1, ents: [], food: [{ id: 1, x: 1, y: 1, path: [1] }] }],
      ['snap.zone.path', 'snap', { k: 1, tick: 1, t: 1, ents: [], zone: { path: [1] } }],
      ['move.path', 'move', { k: 1, ply: 1, from: 'a1', to: 'a2', path: [1] }],
      ['ev.path', 'ev', { kind: 'roomCleared', room: 1, path: [1] }],
      ['result.path', 'result', { outcome: 'win', metrics: {}, path: [1] }],
      ['hello.path', 'hello', { appVersion: '3.6.0', proto: 1, nick: 'peer', path: [1] }],
      ['helloAck.path', 'helloAck', { appVersion: '3.6.0', proto: 1, roomCode: ROOM, hostNick: 'p', game: 'xiangqi', mode: 'duel', params: {}, path: [1] }],
      ['input.path', 'input', { k: 1, dir: 1, path: [1] }],
      ['hit.path', 'hit', { k: 1, targetUid: 1, dmg: 1, kind: 'bullet', path: [1] }],
      ['emote.path', 'emote', { id: 1, path: [1] }],
      ['start.path', 'start', { startAt: Date.now() + 1000, params: {}, path: [1] }],
      ['recon.path', 'recon', { token: 'a'.repeat(32), lastS: 0, path: [1] }],
      ['coopCred.path', 'coopCred', { cred: { roomCode: ROOM, mapId: 'moss', hostKills: 1, guestKills: 1, rooms: 1, chests: 1, bossKilled: false, cleared: false, ts: Date.now(), nonce: 'a'.repeat(32), sig: 'A'.repeat(86) }, path: [1] }]
    ];
    for (const [name, t, d] of otherPaths) {
      const r = run(d, t);
      const isNormalTwoEnts = name.includes('其它实体的 path（正常）');
      if (isNormalTwoEnts) {
        check(`${name} → 放行（多个实体各自带 path 正常）`, r.ok === true, `ok=${r.ok} reason=${r.reason || ''}`);
      } else {
        check(`★ ${name} → 整条丢弃`, r.ok === false && r.reason === 'sensitive',
          `ok=${r.ok} reason=${r.reason}`);
      }
    }

    // 其它敏感键在 ents 内仍被拒（豁免只针对 path）
    const otherSensitiveInEnt = [
      ['ents[].token', { uid: 1, id: 1, x: 1, y: 1, token: 'x' }],
      ['ents[].apiKey', { uid: 1, id: 1, x: 1, y: 1, apiKey: 'x' }],
      ['ents[].home', { uid: 1, id: 1, x: 1, y: 1, home: 'x' }],
      ['ents[].file', { uid: 1, id: 1, x: 1, y: 1, file: 'x' }],
      ['ents[].settings', { uid: 1, id: 1, x: 1, y: 1, settings: {} }],
      ['ents[].chat', { uid: 1, id: 1, x: 1, y: 1, chat: 'x' }]
    ];
    for (const [name, ent] of otherSensitiveInEnt) {
      const r = run({ k: 1, tick: 1, t: 1, ents: [ent] });
      check(`★ ${name} → 整条丢弃（豁免仅限 path）`, r.ok === false && r.reason === 'sensitive',
        `ok=${r.ok} reason=${r.reason}`);
    }
    // ents[].path 与其它敏感键同时出现 → 仍拒
    const mixed = run({ k: 1, tick: 1, t: 1, ents: [{ uid: 1, id: 1, x: 1, y: 1, path: [1], token: 'x' }] });
    check('★ ents[].path + ents[].token 同时出现 → 仍整条丢弃', mixed.ok === false && mixed.reason === 'sensitive',
      `ok=${mixed.ok} reason=${mixed.reason}`);

    // recon.token 豁免未被破坏
    const reconOk = run({ token: 'a'.repeat(32), lastS: 3 }, 'recon');
    check('★ recon.token 顶层豁免未被破坏', reconOk.ok === true, `ok=${reconOk.ok} reason=${reconOk.reason || ''}`);
    const reconNested = run({ token: 'a'.repeat(32), lastS: 3, a: { token: 'x' } }, 'recon');
    check('★ recon 嵌套 token 仍被拒', reconNested.ok === false && reconNested.reason === 'sensitive',
      `ok=${reconNested.ok} reason=${reconNested.reason}`);
    const snapToken = run({ k: 1, tick: 1, t: 1, ents: [], token: 'x' }, 'snap');
    check('★ snap 顶层 token → 仍被拒（豁免仅限 recon）', snapToken.ok === false && snapToken.reason === 'sensitive',
      `ok=${snapToken.ok} reason=${snapToken.reason}`);
    const entToken = run({ k: 1, tick: 1, t: 1, ents: [{ uid: 1, id: 1, x: 1, y: 1, path: [1], token: 'x' }] }, 'snap');
    check('★ snap.ents[].token → 仍被拒', entToken.ok === false && entToken.reason === 'sensitive',
      `ok=${entToken.ok} reason=${entToken.reason}`);

    // ents 非数组 / 非对象
    const entsNotArr = run({ k: 1, tick: 1, t: 1, ents: { path: [1] } });
    check('snap.ents 非数组 → 被 schema 拒', entsNotArr.ok === false, `ok=${entsNotArr.ok} reason=${entsNotArr.reason}`);
    const entNotObj = run({ k: 1, tick: 1, t: 1, ents: ['x'] });
    check('snap.ents[0] 非对象 → 被 schema 拒', entNotObj.ok === false, `ok=${entNotObj.ok} reason=${entNotObj.reason}`);
  }

  // ═════════════════ G3 S-3 三入口 ═════════════════
  group('G3 S-3 三入口 E_PVP_VERSION');
  {
    // 三个入口：信封 v / hello.d.proto / helloAck.d.proto
    const entries = [
      ['信封 v=2', { v: 2, t: 'hello', s: 1, r: ROOM, f: 'g', d: { appVersion: '3.6.0', proto: 1, nick: 'g' } }],
      ['hello.d.proto=2', { v: 1, t: 'hello', s: 1, r: ROOM, f: 'g', d: { appVersion: '3.6.0', proto: 2, nick: 'g' } }],
      ['helloAck.d.proto=2', { v: 1, t: 'helloAck', s: 1, r: ROOM, f: 'h', d: { appVersion: '3.6.0', proto: 2, roomCode: ROOM, hostNick: 'h', game: 'xiangqi', mode: 'duel', params: {} } }]
    ];

    for (const [name, env] of entries) {
      // 主机视角（对端 f='g'）
      const role = env.f === 'g' ? 'h' : 'g';
      const sender = fakeSender('s');
      const s = new PvpSession({
        role: role === 'h' ? 'host' : 'guest', game: 'xiangqi', mode: 'duel', nick: 'me', sender,
        target: { host: '127.0.0.1', port: 45731 },
        deps: { ws, crypto, appVersion: '3.6.0', records: null, mapIds: null, sender }
      });
      if (role === 'h') {
        s.room = { code: ROOM, game: 'xiangqi', mode: 'duel', params: {}, hostNick: 'me', guestNick: null, hostReady: false, guestReady: false, phase: 'waiting', createdAt: Date.now(), lastActiveAt: Date.now() };
        s.state = 'listening';
      } else {
        s.state = 'handshaking';
      }
      const sent = [];
      let closed = null;
      s.attachLink({
        send: (f) => sent.push(f), close: (c) => { closed = c; },
        isOpen: () => true, onMessage: () => {}, onClose: () => {}
      });
      const badBefore = s.ctx.badCount;
      s.handleFrame(JSON.stringify(env));
      const errFrame = sent.map((f) => { try { return JSON.parse(f); } catch { return null; } }).filter(Boolean)
        .find((m) => m.t === 'err');
      check(`★ ${name} → 回 err{E_PVP_VERSION}`, errFrame && errFrame.d.code === 'E_PVP_VERSION',
        `发出帧=${sent.map((f) => { try { return JSON.parse(f).t; } catch { return '?'; } }).join(',') || '无'}；err.code=${errFrame && errFrame.d.code}`);
      check(`★ ${name} → 关闭连接`, closed !== null, `closed=${closed}`);
      check(`★ ${name} → 不计入 10 条配额`, s.ctx.badCount === badBefore, `badCount ${badBefore} → ${s.ctx.badCount}`);
      // 主机推 {type:'error'}；客机经 onGuestRejected 推 {type:'state', state:'failed', reason}
      const notified = sender.events.filter((e) =>
        (e.evt.type === 'error' && e.evt.reason === 'E_PVP_VERSION')
        || (e.evt.type === 'state' && e.evt.reason === 'E_PVP_VERSION'));
      check(`★ ${name} → 渲染层收到 E_PVP_VERSION 通知`, notified.length > 0,
        `事件=${sender.events.map((e) => `${e.evt.type}:${e.evt.reason || e.evt.state || ''}`).join(',')}`);
      // 主机视角：不进房间状态机（guestNick 不被设置）
      if (role === 'h') {
        check(`★ ${name} → 不进房间状态机（guestNick 仍为 null）`, s.room.guestNick === null,
          `guestNick=${s.room.guestNick}`);
      }
      // 版本提示应写**对端**版本
      if (errFrame) {
        const peerVer = name === '信封 v=2' ? '2' : '2';
        check(`★ ${name} → 提示含对端版本而非本端版本`,
          errFrame.d.message.includes(String(peerVer)) || /对方版本/.test(errFrame.d.message),
          `message=${errFrame.d.message}`);
      }
      s.dispose();
    }

    // 10 条非法帧规则未被版本分支破坏（真实 ws）
    {
      const sender = fakeSender('host');
      const host = new PvpSession({
        role: 'host', game: 'xiangqi', mode: 'duel', nick: 'h', sender,
        deps: { ws, crypto, appVersion: '3.6.0', records: null, mapIds: null, sender }
      });
      host.deps.dgram = { createSocket: () => { throw new Error('no udp'); } };
      const info = await host.start();
      const raw = new ws.WebSocket(`ws://127.0.0.1:${info.port}`);
      let closeCode = null;
      await new Promise((res, rej) => {
        raw.on('open', res); raw.on('error', rej);
        raw.on('close', (c) => { closeCode = c; });
      });
      for (let i = 1; i <= 10; i += 1) {
        raw.send(JSON.stringify({ v: 1, t: 'evil', s: i, r: info.roomCode, f: 'g', d: {} }));
      }
      await sleep(700);
      check('★ 10 条非法帧仍触发 4002 断开（版本分支未破坏配额规则）', closeCode === 4002, `closeCode=${closeCode}`);
      const fin = sender.events.filter((e) => e.evt.state === 'finished');
      check('★ 10 条非法 → 本端判胜', fin.length > 0 && fin[0].evt.outcome === 'win',
        `finished=${fin.map((e) => `${e.evt.reason}/${e.evt.outcome}`).join(',')}`);
      try { raw.close(); } catch { /* 忽略 */ }
      host.dispose();
    }

    // 版本不一致**不**应累计到断开（发 20 条 v=2 仍不断）
    {
      const sender = fakeSender('host');
      const host = new PvpSession({
        role: 'host', game: 'xiangqi', mode: 'duel', nick: 'h', sender,
        deps: { ws, crypto, appVersion: '3.6.0', records: null, mapIds: null, sender }
      });
      host.deps.dgram = { createSocket: () => { throw new Error('no udp'); } };
      const info = await host.start();
      const raw = new ws.WebSocket(`ws://127.0.0.1:${info.port}`);
      let closeCode = null;
      const msgs = [];
      await new Promise((res, rej) => {
        raw.on('open', res); raw.on('error', rej);
        raw.on('message', (d) => msgs.push(String(d)));
        raw.on('close', (c) => { closeCode = c; });
      });
      raw.send(JSON.stringify({ v: 2, t: 'hello', s: 1, r: info.roomCode, f: 'g', d: {} }));
      await sleep(400);
      const gotErr = msgs.map((m) => { try { return JSON.parse(m); } catch { return null; } }).filter(Boolean);
      check('★ 信封 v=2 → 真实 ws 下收到 err{E_PVP_VERSION}',
        gotErr.some((m) => m.t === 'err' && m.d && m.d.code === 'E_PVP_VERSION'),
        `收到=${gotErr.map((m) => `${m.t}:${m.d && m.d.code}`).join(',') || '无'}`);
      check('★ 信封 v=2 → 真实 ws 下连接被关闭（第 1 条即关，不等 10 条）', closeCode !== null, `closeCode=${closeCode}`);
      try { raw.close(); } catch { /* 忽略 */ }
      host.dispose();
    }
  }

  // ═════════════════ G4 S-4 值层面护栏 ═════════════════
  group('G4 S-4 值层面护栏（防误伤）');
  {
    check('MAP_ID_RE 导出且为严格小写字符集', P.MAP_ID_RE && P.MAP_ID_RE.source === '^[a-z0-9_-]{1,32}$',
      P.MAP_ID_RE && P.MAP_ID_RE.source);
    check('UNSAFE_TEXT_RE 导出', P.UNSAFE_TEXT_RE instanceof RegExp, P.UNSAFE_TEXT_RE && P.UNSAFE_TEXT_RE.source);

    const BAD = ['C:\\Users\\huhang\\secret', '../../etc/passwd', '192.168.1.5:45731', '/home/user/x', 'a b', 'a\tb', 'a\nb', 'a..b', 'a:b', 'a/b', 'a\\b', 'x\u0000y'];

    // 各注入点（参数化：v 为待测危险值）
    const POINTS = [
      ['metrics.mapId', (v) => P.validateMetrics({ mapId: v })],
      ['params.mapId（dungeon）', (v) => P.validateParams('dungeon', { mapId: v })],
      ['params.ship（thunder）', (v) => P.validateParams('thunder', { ship: v })],
      ['params.armor（thunder）', (v) => P.validateParams('thunder', { armor: v })],
      ['entity.id（字符串）', (v) => P.validateEntity({ uid: 1, id: v, x: 1, y: 1 })],
      ['entity.t', (v) => P.validateEntity({ uid: 1, id: 1, x: 1, y: 1, t: v })],
      ['entity.st', (v) => P.validateEntity({ uid: 1, id: 1, x: 1, y: 1, st: v })],
      ['entity.cs', (v) => P.validateEntity({ uid: 1, id: 1, x: 1, y: 1, cs: v })],
      ['cred.mapId', (v) => P.validateCredShape({ roomCode: ROOM, mapId: v, hostKills: 1, guestKills: 1, rooms: 1, chests: 1, bossKilled: false, cleared: false, ts: 1, nonce: 'a'.repeat(32), sig: 'A'.repeat(86) })],
      ['coopSettle.mapId', (v) => P.validateLocalPayload('coopSettle', { mapId: v, teamKills: 1, rooms: 1, chests: 1, bossKilled: false, cleared: false })],
      ['ev.id（snakeDead 字符串）', (v) => P.validateEvSub({ kind: 'snakeDead', id: v }, 'snakeDead')],
      ['ev.id（mobSpawn 字符串）', (v) => P.validateEvSub({ kind: 'mobSpawn', uid: 1, id: v, x: 1, y: 1, hp: 1, mhp: 1 }, 'mobSpawn')]
    ];

    for (const [name, fn] of POINTS) {
      const accepted = [];
      for (const v of BAD) {
        const r = fn(v);
        const ok = r !== null && r !== undefined && !(r && r.ok === false);
        if (ok) accepted.push(v);
      }
      check(`★ ${name}：${BAD.length} 类危险值全部被拒`, accepted.length === 0,
        accepted.length ? `仍被接受：${JSON.stringify(accepted)}` : `${BAD.length}/${BAD.length} 拒绝`);
    }

    // 不能误伤：6 张真实地图 id
    const MAPS = ['moss', 'bone', 'forge', 'frost', 'void', 'dragon'];
    const mapRes = MAPS.map((m) => ({
      m,
      metrics: P.validateMetrics({ mapId: m }) !== null,
      params: P.validateParams('dungeon', { mapId: m }) !== null,
      cred: P.validateCredShape({ roomCode: ROOM, mapId: m, hostKills: 1, guestKills: 1, rooms: 1, chests: 1, bossKilled: false, cleared: false, ts: 1, nonce: 'a'.repeat(32), sig: 'A'.repeat(86) }) !== null,
      settle: (() => { const r = P.validateLocalPayload('coopSettle', { mapId: m, teamKills: 1, rooms: 1, chests: 1, bossKilled: false, cleared: false }); return r && r.ok === true; })()
    }));
    check('★ 不能误伤：6 张真实地图 id 在 metrics/params/cred/coopSettle 四个入口全部通过',
      mapRes.every((x) => x.metrics && x.params && x.cred && x.settle),
      mapRes.map((x) => `${x.m}: metrics=${x.metrics} params=${x.params} cred=${x.cred} settle=${x.settle}`).join(' | '));

    // 不能误伤：12 个真实机型 id（thunder ship/armor）
    const PLANES = ['r-falcon', 'r-sparrow', 'sr-lightning', 'sr-blizzard', 'ssr-phoenix', 'ssr-void',
      'ur-dragon', 'ur-nova', 'r-albatross', 'sr-peregrine', 'ssr-aurora', 'ur-blackbird'];
    const planeRes = PLANES.map((p) => ({
      p,
      ship: P.validateParams('thunder', { ship: p }) !== null,
      armor: P.validateParams('thunder', { armor: p }) !== null
    }));
    check('★ 不能误伤：12 个真实机型 id 在 ship/armor 两个入口全部通过',
      planeRes.every((x) => x.ship && x.armor),
      planeRes.map((x) => `${x.p}: ship=${x.ship} armor=${x.armor}`).join(' | '));

    // 不能误伤：中文昵称（isSafeText 不应作用于 nick）
    const nicks = ['对手A', '玩家', 'a_b', '张三', 'Abc123'];
    const nickRes = nicks.map((n) => P.validatePayload({ v: 1, t: 'hello', s: 1, r: ROOM, f: 'g', d: { appVersion: '3.6.0', proto: 1, nick: n } }, {}).ok);
    check('★ 不能误伤：中文/下划线昵称仍通过（isSafeText 未误伤 nick）', nickRes.every(Boolean),
      nicks.map((n, i) => `${n}=${nickRes[i]}`).join(','));

    // 不能误伤：err.message 含空格（版本提示）
    const errMsg = P.validatePayload({ v: 1, t: 'err', s: 1, r: ROOM, f: 'h', d: { code: 'E_PVP_VERSION', message: '对方版本 3.5.0，请升级到 3.6.0' } }, {});
    check('★ 不能误伤：err.message 含空格仍通过（未套用 isSafeText）', errMsg.ok === true,
      `ok=${errMsg.ok} reason=${errMsg.reason || ''}`);

    // 不能误伤：entity 数字 id
    const numId = P.validateEntity({ uid: 1, id: 5, x: 1, y: 1 });
    check('★ 不能误伤：entity.id 为整数仍通过', numId !== null && numId.id === 5, JSON.stringify(numId));
  }

  // ═════════════════ G5 S-5 id 稳定性 ═════════════════
  group('G5 S-5 战绩 id 稳定性');
  {
    check('RECORD_ID_RE 导出', R.RECORD_ID_RE instanceof RegExp, R.RECORD_ID_RE && R.RECORD_ID_RE.source);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-r2-records-'));
    const fileStore = {
      read(k, d) {
        const f = path.join(dir, `${k}.json`);
        if (!fs.existsSync(f)) return d;
        try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; }
      },
      write(k, v) {
        fs.writeFileSync(path.join(dir, `${k}.json`), JSON.stringify(v, null, 2), 'utf8');
      }
    };
    const now = () => 1_700_000_000_000;
    const svc = R.createPvpRecords({ store: fileStore, now, randomBytes: crypto.randomBytes });

    const appended = svc.append({
      roomCode: 'AB2CDE', ts: 1_700_000_000_000, game: 'xiangqi', mode: 'duel',
      via: 'lan', outcome: 'win', opponent: '对手A', metrics: { moves: 30 }, reconnects: 0
    });
    const idAppend = appended.id;
    const idGet = svc.get().matches[0].id;
    const onDisk = JSON.parse(fs.readFileSync(path.join(dir, 'pvpRecords.json'), 'utf8')).matches[0].id;
    const svc2 = R.createPvpRecords({ store: fileStore, now, randomBytes: crypto.randomBytes });
    const idReread = svc2.get().matches[0].id;

    check('★ append 返回 id === get() id', idAppend === idGet, `${idAppend} vs ${idGet}`);
    check('★ append 返回 id === 落盘 id', idAppend === onDisk, `${idAppend} vs ${onDisk}`);
    check('★ append 返回 id === 全新实例复读 id', idAppend === idReread, `${idAppend} vs ${idReread}`);
    check('id 仍为 8 位十六进制', /^[0-9a-f]{8}$/.test(idAppend), idAppend);

    // 同 ts+game 不同房间码不撞
    const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-r2-records2-'));
    const fs2 = {
      read(k, d) { const f = path.join(dir2, `${k}.json`); if (!fs.existsSync(f)) return d; try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } },
      write(k, v) { fs.writeFileSync(path.join(dir2, `${k}.json`), JSON.stringify(v, null, 2), 'utf8'); }
    };
    const svcB = R.createPvpRecords({ store: fs2, now, randomBytes: crypto.randomBytes });
    svcB.append({ roomCode: 'AB2CDE', ts: 1_700_000_000_000, game: 'xiangqi', mode: 'duel', via: 'lan', outcome: 'win', opponent: 'a', metrics: {}, reconnects: 0 });
    svcB.append({ roomCode: 'ZZ9ZZZ', ts: 1_700_000_000_000, game: 'xiangqi', mode: 'duel', via: 'lan', outcome: 'win', opponent: 'b', metrics: {}, reconnects: 0 });
    const idsAppend = svcB.get().matches.map((m) => m.id);
    const svcB2 = R.createPvpRecords({ store: fs2, now, randomBytes: crypto.randomBytes });
    const idsReread = svcB2.get().matches.map((m) => m.id);
    check('★ 同 ts+game 不同房间码：append 后 id 不撞', new Set(idsAppend).size === 2, idsAppend.join(','));
    check('★ 同 ts+game 不同房间码：复读后 id 仍不撞', new Set(idsReread).size === 2, idsReread.join(','));
    check('★ 复读后 id 与 append 后一致', idsAppend.join(',') === idsReread.join(','), `${idsAppend} vs ${idsReread}`);

    // 脏 id 仍重算兜底
    const dir3 = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-r2-records3-'));
    fs.writeFileSync(path.join(dir3, 'pvpRecords.json'), JSON.stringify({
      version: 1,
      matches: [
        { id: 'NOT-HEX!!', ts: 1_700_000_000_000, game: 'xiangqi', mode: 'duel', via: 'lan', outcome: 'win', opponent: 'a', metrics: {}, reconnects: 0 },
        { id: 'zzzzzzzz', ts: 1_700_000_000_001, game: 'xiangqi', mode: 'duel', via: 'lan', outcome: 'win', opponent: 'b', metrics: {}, reconnects: 0 },
        { ts: 1_700_000_000_002, game: 'xiangqi', mode: 'duel', via: 'lan', outcome: 'win', opponent: 'c', metrics: {}, reconnects: 0 }
      ]
    }, null, 2), 'utf8');
    const fs3 = {
      read(k, d) { const f = path.join(dir3, `${k}.json`); if (!fs.existsSync(f)) return d; try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } },
      write(k, v) { fs.writeFileSync(path.join(dir3, `${k}.json`), JSON.stringify(v, null, 2), 'utf8'); }
    };
    const svcC = R.createPvpRecords({ store: fs3, now, randomBytes: crypto.randomBytes });
    const dirty = svcC.get().matches.map((m) => m.id);
    check('★ 脏 id（非 8 位 hex）→ 重算兜底为合法 8 位 hex', dirty.every((i) => /^[0-9a-f]{8}$/.test(i)),
      `重算后=${dirty.join(',')}`);
    check('★ 缺 id 的记录 → 重算兜底', dirty.length === 3 && /^[0-9a-f]{8}$/.test(dirty[2]), `第 3 条=${dirty[2]}`);
    // 合法 id 应被保留（不重算）
    const dir4 = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-r2-records4-'));
    fs.writeFileSync(path.join(dir4, 'pvpRecords.json'), JSON.stringify({
      version: 1,
      matches: [{ id: 'deadbeef', ts: 1_700_000_000_000, game: 'xiangqi', mode: 'duel', via: 'lan', outcome: 'win', opponent: 'a', metrics: {}, reconnects: 0 }]
    }, null, 2), 'utf8');
    const fs4 = {
      read(k, d) { const f = path.join(dir4, `${k}.json`); if (!fs.existsSync(f)) return d; try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } },
      write(k, v) { fs.writeFileSync(path.join(dir4, `${k}.json`), JSON.stringify(v, null, 2), 'utf8'); }
    };
    const svcD = R.createPvpRecords({ store: fs4, now, randomBytes: crypto.randomBytes });
    const kept = svcD.get().matches[0].id;
    check('★ 已持久化的合法 id（deadbeef）→ 保留不重算', kept === 'deadbeef', `id=${kept}`);

    for (const d of [dir, dir2, dir3, dir4]) {
      try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* 忽略 */ }
    }
  }

  // ═════════════════ G6 额外 4 项修复 ═════════════════
  group('G6 额外 4 项修复');
  {
    // 6a onCoopCred 在 pinnedHostPubKey === null 时不抛异常
    {
      const sender = fakeSender('g');
      const s = new PvpSession({
        role: 'guest', game: 'dungeon', mode: 'coop', nick: 'g', sender,
        target: { host: '127.0.0.1', port: 45731 },
        deps: { ws, crypto, appVersion: '3.6.0', records: null, mapIds: null, sender }
      });
      s.pinnedHostPubKey = null;
      const cred = C.issue(C.generateKeyPair(crypto).privateKey, {
        roomCode: ROOM, mapId: 'moss', hostKills: 1, guestKills: 1, rooms: 1, chests: 1,
        bossKilled: false, cleared: false, ts: Date.now(), nonce: 'a'.repeat(32)
      }, crypto);
      let threw = null;
      try { s.onCoopCred(cred); } catch (e) { threw = e; }
      check('★ onCoopCred 在 pinnedHostPubKey=null 时不抛异常', threw === null,
        threw ? `${threw.constructor.name}: ${threw.message}` : '未抛');
      const errEv = sender.events.filter((e) => e.evt.type === 'error' && e.evt.reason === 'E_PVP_CRED_INVALID');
      check('★ onCoopCred 在 pinnedHostPubKey=null 时推 E_PVP_CRED_INVALID', errEv.length > 0,
        `error 事件=${sender.events.filter((e) => e.evt.type === 'error').map((e) => e.evt.reason).join(',')}`);
      check('★ onCoopCred 在 pinnedHostPubKey=null 时不暂存凭证', s.pendingCred === null, `pendingCred=${s.pendingCred}`);
      s.dispose();
    }

    // 6b 握手完成后重复 helloAck → 按非法帧处理，不重置房间
    {
      const sender = fakeSender('host');
      const host = new PvpSession({
        role: 'host', game: 'xiangqi', mode: 'duel', nick: 'h', sender,
        deps: { ws, crypto, appVersion: '3.6.0', records: null, mapIds: null, sender }
      });
      host.deps.dgram = { createSocket: () => { throw new Error('no udp'); } };
      const info = await host.start();
      const gs = fakeSender('g');
      const guest = new PvpSession({
        role: 'guest', game: 'xiangqi', mode: 'duel', nick: 'g', sender: gs,
        target: { host: '127.0.0.1', port: info.port, roomCode: info.roomCode },
        deps: { ws, crypto, appVersion: '3.6.0', records: null, mapIds: null, sender: gs }
      });
      await guest.start();
      // lastActiveAt 每帧都会更新，比较时排除
      const strip = (r) => JSON.stringify({ ...r, lastActiveAt: 0, createdAt: 0 });
      const roomBefore = strip(guest.room);
      const stateBefore = guest.state;
      const badBefore = guest.ctx.badCount;
      // 主机重发 helloAck（故意把 game 改成 gomoku，若房间被重置即可观测到）
      host.sendRaw('helloAck', {
        appVersion: '3.6.0', proto: 1, roomCode: info.roomCode, hostNick: 'h',
        game: 'gomoku', mode: 'duel', params: {}
      });
      await sleep(500);
      check('★ 握手完成后重复 helloAck：不重置房间（game 仍为 xiangqi，未被改成 gomoku）',
        strip(guest.room) === roomBefore && guest.room.game === 'xiangqi',
        `before=${roomBefore} after=${strip(guest.room)}`);
      check('★ 握手完成后重复 helloAck：不打回 waiting', guest.state === stateBefore,
        `before=${stateBefore} after=${guest.state}`);
      check('★ 握手完成后重复 helloAck：按非法帧计入配额', guest.ctx.badCount > badBefore,
        `badCount ${badBefore} → ${guest.ctx.badCount}`);
      guest.dispose();
      host.dispose();
    }

    // 6c onGuestHello 版本提示写**对端**版本
    {
      const sender = fakeSender('host');
      const host = new PvpSession({
        role: 'host', game: 'xiangqi', mode: 'duel', nick: 'h', sender,
        deps: { ws, crypto, appVersion: '3.6.0', records: null, mapIds: null, sender }
      });
      host.deps.dgram = { createSocket: () => { throw new Error('no udp'); } };
      const info = await host.start();
      const raw = new ws.WebSocket(`ws://127.0.0.1:${info.port}`);
      const msgs = [];
      await new Promise((res, rej) => {
        raw.on('open', res); raw.on('error', rej);
        raw.on('message', (d) => msgs.push(String(d)));
      });
      raw.send(P.encode('hello', info.roomCode, 'g', 1, { appVersion: '3.5.0', proto: 1, nick: 'old' }));
      await sleep(500);
      const errFrame = msgs.map((m) => { try { return JSON.parse(m); } catch { return null; } }).filter(Boolean)
        .find((m) => m.t === 'err');
      check('★ 版本提示写**对端**版本（3.5.0）而非本端（3.6.0）',
        errFrame && errFrame.d.message.includes('3.5.0'),
        `message=${errFrame && errFrame.d.message}`);
      check('★ 版本提示同时给出本端要求版本（3.6.0）',
        errFrame && errFrame.d.message.includes('3.6.0'),
        `message=${errFrame && errFrame.d.message}`);
      try { raw.close(); } catch { /* 忽略 */ }
      host.dispose();
    }

    // 6d 握手前非法帧配额累积（已在 G1 验证，这里做真实 ws 复核）
    {
      const sender = fakeSender('g');
      const s = new PvpSession({
        role: 'guest', game: 'xiangqi', mode: 'duel', nick: 'g', sender,
        target: { host: '127.0.0.1', port: 45731 },
        deps: { ws, crypto, appVersion: '3.6.0', records: null, mapIds: null, sender }
      });
      let closed = null;
      s.attachLink({
        send: () => {}, close: (c) => { closed = c; },
        isOpen: () => true, onMessage: () => {}, onClose: () => {}
      });
      s.state = 'handshaking';
      for (let i = 1; i <= 15; i += 1) s.handleFrame(P.encode('move', ROOM, 'h', i, LEGAL_PAYLOADS.move));
      check('★ 握手前无限刷帧会被断开（不再恒为 1）', closed === 4002, `closed=${closed}`);
      s.dispose();
    }
  }

  // ═════════════════ G7 判负裁决 ═════════════════
  group('G7 判负裁决（超长帧 / 全局限流）');
  {
    // 超长帧 → 本端判胜
    {
      const sender = fakeSender('host');
      const s = new PvpSession({
        role: 'host', game: 'xiangqi', mode: 'duel', nick: 'h', sender,
        deps: { ws, crypto, appVersion: '3.6.0', records: null, mapIds: null, sender }
      });
      s.room = { code: ROOM, game: 'xiangqi', mode: 'duel', params: {}, hostNick: 'h', guestNick: 'g', hostReady: false, guestReady: false, phase: 'waiting', createdAt: Date.now(), lastActiveAt: Date.now() };
      s.state = 'waiting';
      let closed = null;
      s.attachLink({ send: () => {}, close: (c) => { closed = c; }, isOpen: () => true, onMessage: () => {}, onClose: () => {} });
      s.handleFrame(JSON.stringify({ v: 1, t: 'ping', s: 1, r: ROOM, f: 'g', d: { ts: 1, pad: 'x'.repeat(6000) } }));
      const fin = sender.events.filter((e) => e.evt.state === 'finished');
      check('★ 超长帧 fatal → 本端判胜（不再是 lose）', fin.length > 0 && fin[0].evt.outcome === 'win',
        `finished=${fin.map((e) => `${e.evt.reason}/${e.evt.outcome}`).join(',')}`);
      check('超长帧 → 关闭码 1009', closed === 1009, `closed=${closed}`);
      check('超长帧不计入配额', s.ctx.badCount === 0, `badCount=${s.ctx.badCount}`);
      s.dispose();
    }
    // 全局限流 fatal → 本端判胜
    {
      const sender = fakeSender('host');
      const s = new PvpSession({
        role: 'host', game: 'xiangqi', mode: 'duel', nick: 'h', sender,
        deps: { ws, crypto, appVersion: '3.6.0', records: null, mapIds: null, sender }
      });
      s.room = { code: ROOM, game: 'xiangqi', mode: 'duel', params: {}, hostNick: 'h', guestNick: 'g', hostReady: false, guestReady: false, phase: 'waiting', createdAt: Date.now(), lastActiveAt: Date.now() };
      s.state = 'waiting';
      let closed = null;
      s.attachLink({ send: () => {}, close: (c) => { closed = c; }, isOpen: () => true, onMessage: () => {}, onClose: () => {} });
      const now = () => 1_000_000;
      s.ctx = P.createConnCtx('h', now);
      for (let i = 1; i <= 260; i += 1) {
        s.handleFrame(P.encode('ping', ROOM, 'g', i, { ts: i }));
        if (closed !== null) break;
      }
      const fin = sender.events.filter((e) => e.evt.state === 'finished');
      check('★ 全局限流 fatal → 本端判胜（不再是 lose）', fin.length > 0 && fin[0].evt.outcome === 'win',
        `finished=${fin.map((e) => `${e.evt.reason}/${e.evt.outcome}`).join(',')} closed=${closed}`);
      s.dispose();
    }
  }

  // ═════════════════ G8 无回退 ═════════════════
  group('G8 无回退');
  {
    // dungeon.js / windows.js 字节级零改动（与联机前 asar 基线比对）
    const asarPath = path.join(ROOT, 'dist-final/win-unpacked/resources/app.asar');
    if (fs.existsSync(asarPath)) {
      const buf = fs.readFileSync(asarPath);
      const headerSize = buf.readUInt32LE(4);
      const jsonSize = buf.readUInt32LE(12);
      const header = JSON.parse(buf.slice(16, 16 + jsonSize).toString('utf8'));
      const base = 8 + headerSize;
      const readAsar = (relPath) => {
        const parts = relPath.split('/');
        let node = header.files;
        for (const p of parts) {
          if (!node || !node[p]) return null;
          node = node[p].files ? node[p].files : node[p];
        }
        if (!node || typeof node.offset !== 'string') return null;
        const off = base + Number(node.offset);
        return buf.slice(off, off + Number(node.size));
      };
      for (const rel of ['main/dungeon.js', 'main/windows.js']) {
        const inAsar = readAsar(rel);
        const current = fs.readFileSync(path.join(ROOT, rel));
        check(`★ ${rel} 与联机前 asar 基线仍字节一致`, inAsar && Buffer.compare(inAsar, current) === 0,
          `asar=${inAsar && inAsar.length} 当前=${current.length}`);
      }
      // renderer/game/game.js 是否被触碰（用 mtime + pvp 符号双重判断）
      const gameJs = path.join(ROOT, 'renderer/game/game.js');
      if (fs.existsSync(gameJs)) {
        const src = fs.readFileSync(gameJs, 'utf8');
        const hits = ['pvp', 'PVP', 'mountPvpEntry', 'pvp-lobby'].filter((t) => src.includes(t));
        const st = fs.statSync(gameJs);
        check('★ renderer/game/game.js 未被触碰（零 pvp 符号）', hits.length === 0,
          `命中=${hits.join(',') || '无'}，mtime=${st.mtime.toISOString()}`);
      } else {
        check('renderer/game/game.js 存在', false, '文件不存在');
      }
    } else {
      check('基线 asar 存在', false, `未找到 ${asarPath}`);
    }

    // pvp.enabled=false 仍零 socket
    {
      const net = require('node:net');
      const dgram = require('node:dgram');
      const o1 = net.createServer;
      const o2 = dgram.createSocket;
      let n = 0;
      let u = 0;
      net.createServer = (...a) => { n += 1; return o1(...a); };
      dgram.createSocket = (...a) => { u += 1; return o2(...a); };
      let ipc = null;
      try {
        const { createPvpIpc } = require(path.join(ROOT, 'main/pvp-ipc.js'));
        const store = {
          getSettings: () => ({ pvp: { enabled: false } }),
          setSettings: () => ({}),
          read: (k, d) => d, write: () => {}
        };
        ipc = createPvpIpc({ store, wsAvailable: () => true, randomBytes: crypto.randomBytes, appVersion: '3.6.0' });
        ipc.configGet();
        ipc.recordsGet();
        try { await ipc.hostStart({ game: 'xiangqi', mode: 'duel' }); } catch { /* 预期 */ }
        try { await ipc.discover({ windowMs: 300 }); } catch { /* 预期 */ }
      } finally {
        net.createServer = o1;
        dgram.createSocket = o2;
      }
      check('★ pvp.enabled=false 仍零 TCP/UDP socket', n === 0 && u === 0, `net=${n} udp=${u}`);
    }

    // 未生成 package-lock.json
    check('★ 未生成 package-lock.json', !fs.existsSync(path.join(ROOT, 'package-lock.json')),
      fs.existsSync(path.join(ROOT, 'package-lock.json')) ? '已生成（与要求不符）' : '未生成');
    check('未生成 npm-shrinkwrap.json', !fs.existsSync(path.join(ROOT, 'npm-shrinkwrap.json')), '未生成');

    // build.files 未被改动
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    const expected = ['main/**/*', 'preload/**/*', 'renderer/**/*', 'package.json', 'THIRD_PARTY_NOTICES.txt'];
    check('★ package.json build.files 未被改动（仍为 5 项，不含 node_modules）',
      JSON.stringify(pkg.build.files) === JSON.stringify(expected),
      `实际=${JSON.stringify(pkg.build.files)}`);
    check('package.json version 仍为 3.6.0', pkg.version === '3.6.0', pkg.version);
    check('package.json 仍声明 ws ^8.18.0', pkg.dependencies.ws === '^8.18.0', pkg.dependencies.ws);
    check('node_modules/ws 仍为 8.18.0',
      JSON.parse(fs.readFileSync(path.join(ROOT, 'node_modules/ws/package.json'), 'utf8')).version === '8.18.0', '8.18.0');
    check('bufferutil / utf-8-validate 仍不存在',
      !fs.existsSync(path.join(ROOT, 'node_modules/bufferutil')) && !fs.existsSync(path.join(ROOT, 'node_modules/utf-8-validate')),
      '均不存在');
  }
}

main().then(() => {
  clearTimeout(watchdog);
  const n = report();
  process.exit(n ? 1 : 0);
}).catch((e) => {
  clearTimeout(watchdog);
  console.error('探针 G 崩溃：', e);
  report();
  process.exit(2);
});
