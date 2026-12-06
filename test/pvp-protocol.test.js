'use strict';

/**
 * Batch 0 / T-B0-2：协议校验纯函数层单测。
 *
 * 覆盖：信封 8 类拒绝、载荷 25 类校验、房间码 1000 次、地址护栏、wss 白名单、
 * 昵称规范化、敏感键剥离、4KB / 16KB 上限、seq 严格递增、连续 10 条非法断开、
 * 速率限制、FNV-1a 已知向量。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const P = require('../main/pvp-protocol');

const ROOM = 'K7M2Q9';

/** 构造合法信封文本。 */
function frame(overrides = {}) {
  const env = {
    v: 1,
    t: 'ping',
    s: 1,
    r: ROOM,
    f: 'g',
    d: { ts: 1 },
    ...overrides
  };
  return JSON.stringify(env);
}

test('常量：25 个线上类型 + 1 个仅本机伪类型 + 18 个错误码', () => {
  assert.equal(P.MESSAGE_TYPES.length, 25);
  assert.deepEqual([...P.LOCAL_MESSAGE_TYPES], ['coopSettle']);
  assert.equal(P.ERR_CODES.length, 18);
  assert.equal(new Set(P.MESSAGE_TYPES).size, 25, '类型不得重复');
  assert.equal(new Set(P.ERR_CODES).size, 18, '错误码不得重复');
  const { ERROR_CODES } = require('../main/constants');
  for (const code of P.ERR_CODES) assert.equal(ERROR_CODES[code], code, `constants 缺少 ${code}`);
});

test('信封：合法帧通过并剥离未声明字段', () => {
  const raw = JSON.stringify({ v: 1, t: 'ping', s: 5, r: ROOM, f: 'g', d: { ts: 7 }, extra: 'x', n: 3 });
  const result = P.validateEnvelope(raw, { role: 'h', seqInMax: 4 });
  assert.equal(result.ok, true);
  assert.deepEqual(Object.keys(result.env).sort(), ['d', 'f', 'n', 'r', 's', 't', 'v']);
  assert.equal(result.env.n, 3);
});

test('信封：8 类拒绝各自返回正确 reason', () => {
  const cases = [
    ['json', 'not-json{{{'],
    ['not-object', '"just-a-string"'],
    ['version', frame({ v: 2 })],
    ['type', frame({ t: 'hack' })],
    ['seq', frame({ s: -1 })],
    ['room', frame({ r: 'ABC' })],
    ['role', frame({ f: 'x' })],
    ['data', frame({ d: [1, 2] })]
  ];
  for (const [reason, raw] of cases) {
    const result = P.validateEnvelope(raw, { role: 'h', seqInMax: -1 });
    assert.equal(result.ok, false, `${reason} 应被拒绝`);
    assert.equal(result.reason, reason);
    assert.equal(result.fatal, undefined, `${reason} 不应致命`);
  }
});

test('信封：角色必须与本端相反', () => {
  assert.equal(P.validateEnvelope(frame({ f: 'h' }), { role: 'h' }).reason, 'role');
  assert.equal(P.validateEnvelope(frame({ f: 'g' }), { role: 'h' }).ok, true);
});

test('信封：seq 必须严格递增（乱序 / 重复 / 倒退都拒）', () => {
  const ctx = { role: 'h', seqInMax: 10 };
  assert.equal(P.validateEnvelope(frame({ s: 10 }), ctx).reason, 'seq', '重复序号应拒');
  assert.equal(P.validateEnvelope(frame({ s: 9 }), ctx).reason, 'seq', '倒退应拒');
  assert.equal(P.validateEnvelope(frame({ s: 11 }), ctx).ok, true);
  assert.equal(P.validateEnvelope(frame({ s: 2147483648 }), ctx).reason, 'seq', '超上限应拒');
});

test('信封：4KB / 16KB 上限（超限立即断开，fatal）', () => {
  const big = 'x'.repeat(5000);
  const over = P.validateEnvelope(frame({ d: { ts: 1, pad: big } }), { role: 'h' });
  assert.equal(over.ok, false);
  assert.equal(over.reason, 'oversize');
  assert.equal(over.fatal, true, '超 4KB 必须立即断开');

  const snapOk = P.validateEnvelope(
    frame({ t: 'snap', f: 'h', d: { k: 1, tick: 1, t: 0, ents: [], pad: 'y'.repeat(9000) } }),
    { role: 'g' }
  );
  assert.equal(snapOk.ok, true, 'snap 允许到 16KB');

  const snapOver = P.validateEnvelope(
    frame({ t: 'snap', f: 'h', d: { k: 1, tick: 1, t: 0, ents: [], pad: 'y'.repeat(17000) } }),
    { role: 'g' }
  );
  assert.equal(snapOver.ok, false);
  assert.equal(snapOver.fatal, true, '超 16KB 必须立即断开');
});

test('信封：敏感键整条丢弃（含嵌套）', () => {
  for (const key of P.SENSITIVE_KEYS) {
    const result = P.validateEnvelope(frame({ d: { ts: 1, [key]: 'x' } }), { role: 'h' });
    assert.equal(result.ok, false, `敏感键 ${key} 应被丢弃`);
    assert.equal(result.reason, 'sensitive');
  }
  const nested = P.validateEnvelope(frame({ d: { ts: 1, inner: { token: 'x' } } }), { role: 'h' });
  assert.equal(nested.reason, 'sensitive', '嵌套敏感键同样丢弃');
  assert.equal(P.stripSensitive({ path: 'x' }), null, '命中敏感键返回 null');
  assert.deepEqual(P.stripSensitive({ a: 1 }), { a: 1 }, '未命中原样返回');
});

test('房间码：1000 次生成全部 6 位、在字符集内、不含 0 O 1 I', () => {
  assert.equal(P.ROOM_CODE_ALPHABET.length, 32);
  for (const banned of ['0', 'O', '1', 'I']) {
    assert.ok(!P.ROOM_CODE_ALPHABET.includes(banned), `字符集不得含 ${banned}`);
  }
  const seen = new Set();
  for (let i = 0; i < 1000; i += 1) {
    const code = P.makeRoomCode(crypto.randomBytes);
    assert.match(code, P.ROOM_CODE_RE);
    assert.equal(code.length, 6);
    seen.add(code);
  }
  assert.ok(seen.size > 990, `1000 次生成应几乎全不同（实际 ${seen.size}）`);
  // 固定字节序列 → 确定性映射（byte & 31）。
  assert.equal(P.makeRoomCode(() => Buffer.from([0, 31, 32, 33, 255, 128])), 'A9AB9A');
});

test('地址护栏：仅私有 / 虚拟局域网网段通过', () => {
  for (const ok of [
    '192.168.1.5', '10.0.0.2', '172.16.0.1', '172.31.255.255', '127.0.0.1',
    '100.64.0.1', '100.127.255.254'
  ]) {
    assert.equal(P.isPrivateAddr(ok), true, `${ok} 应通过`);
  }
  for (const bad of [
    '8.8.8.8', '1.1.1.1', '172.32.0.1', '999.1.1.1', 'abc', '', '192.168.1', '::1',
    '100.63.255.255', '100.128.0.1'
  ]) {
    assert.equal(P.isPrivateAddr(bad), false, `${bad} 应拒绝`);
  }
  assert.deepEqual(P.parseLanTarget('192.168.1.5'), { host: '192.168.1.5', port: 45731 });
  assert.deepEqual(P.parseLanTarget('192.168.1.5:50000'), { host: '192.168.1.5', port: 50000 });
  // Tailscale 100.64/10：虚拟局域网直连地址可与普通内网地址一样手动加入。
  assert.deepEqual(P.parseLanTarget('100.64.0.1:45731'), { host: '100.64.0.1', port: 45731 });
  assert.deepEqual(P.parseLanTarget('100.127.255.254'), { host: '100.127.255.254', port: 45731 });
  assert.equal(P.parseLanTarget('100.128.0.1'), null);
  assert.equal(P.parseLanTarget('8.8.8.8'), null);
  assert.equal(P.parseLanTarget('192.168.1.5:99999'), null);
  assert.equal(P.parseLanTarget('192.168.1.5:80'), null, '端口必须 ≥1024');
  assert.equal(P.parseLanTarget(''), null);
});

test('wss 白名单：6 类非法全部 false，只接受 wss://', () => {
  for (const bad of ['http://x.com', 'ws://x.com', 'file:///tmp', 'javascript:alert(1)', '', '/relative/path']) {
    assert.equal(P.isValidRelayUrl(bad), false, `${bad} 应为 false`);
  }
  assert.equal(P.isValidRelayUrl('wss://example.com'), true);
  assert.equal(P.isValidRelayUrl('wss://example.com:8443/relay'), true);
  assert.equal(P.isValidRelayUrl('wss://user:pass@example.com'), false, '不得带凭据');
});

test('昵称：5 类非法输入被规范化或回落', () => {
  const rb = crypto.randomBytes;
  assert.equal(P.normalizeNick('玩家A', rb), '玩家A');
  assert.equal(P.normalizeNick('<script>', rb).startsWith('玩家'), true, '<script> 回落默认');
  assert.equal(P.normalizeNick('a\nb', rb), 'ab', '换行被剥离');
  assert.equal(P.normalizeNick('x'.repeat(40), rb).length, 12, '超长截断 12');
  assert.equal(P.normalizeNick('😀', rb).startsWith('玩家'), true, 'emoji 回落默认');
  assert.equal(P.normalizeNick('a\u0000b', rb), 'ab', '控制字符被剥离');
  assert.equal(P.normalizeNick(null, rb).startsWith('玩家'), true);
  assert.equal(P.isValidNick('玩家A'), true);
  assert.equal(P.isValidNick('a b'), false);
});

test('FNV-1a：已知向量', () => {
  assert.equal(P.fnv1a32(''), '811c9dc5');
  assert.equal(P.fnv1a32('a'), 'e40c292c');
  assert.equal(P.fnv1a32('foobar'), 'bf9cf968');
  assert.match(P.fnv1a32('任意中文'), /^[0-9a-f]{8}$/);
});

test('载荷：25 个类型逐个校验（合法通过 + 典型非法被拒）', () => {
  const now = () => 1000;
  const ok = (t, d, extra = {}) => {
    const r = P.validatePayload({ t, d }, { now, game: 'xiangqi', ...extra });
    assert.equal(r.ok, true, `${t} 合法载荷应通过：${JSON.stringify(d)}`);
    return r.d;
  };
  const bad = (t, d, extra = {}) => {
    const r = P.validatePayload({ t, d }, { now, game: 'xiangqi', ...extra });
    assert.equal(r.ok, false, `${t} 非法载荷应被拒：${JSON.stringify(d)}`);
  };

  ok('hello', { appVersion: '3.6.0', proto: 1, nick: '玩家A' });
  bad('hello', { appVersion: '3.6', proto: 1, nick: '玩家A' });
  bad('hello', { appVersion: '3.6.0', proto: 2, nick: '玩家A' });
  bad('hello', { appVersion: '3.6.0', proto: 1, nick: 'a b' });

  ok('helloAck', { appVersion: '3.6.0', proto: 1, roomCode: ROOM, hostNick: '房主', game: 'xiangqi', mode: 'duel', params: {} });
  bad('helloAck', { appVersion: '3.6.0', proto: 1, roomCode: ROOM, hostNick: '房主', game: 'xiangqi', mode: 'nope', params: {} });
  bad('helloAck', { appVersion: '3.6.0', proto: 1, roomCode: ROOM, hostNick: '房主', game: 'dungeon', mode: 'coop', params: {} }, { game: 'dungeon' });

  ok('join', { roomCode: ROOM, nick: '客机', game: 'xiangqi', mode: 'duel' });
  bad('join', { roomCode: 'BAD', nick: '客机', game: 'xiangqi', mode: 'duel' });

  ok('joinReject', { code: 'E_PVP_ROOM_FULL', message: '房间已满' });
  bad('joinReject', { code: 'E_UNKNOWN', message: 'x' });

  ok('ready', { ready: true });
  bad('ready', { ready: 'yes' });

  ok('start', { startAt: 500, params: {}, side: 'first' });
  bad('start', { startAt: 99999, params: {}, side: 'first' });
  ok('start', { startAt: 500, seed: 'ABCD1234', params: {} }, { game: 'thunder' });
  bad('start', { startAt: 500, params: {} }, { game: 'thunder' });

  ok('move', { game: 'xiangqi', mv: { from: 0, to: 89 }, boardHash: 'deadbeef', ply: 1 });
  bad('move', { game: 'xiangqi', mv: { from: 0, to: 90 }, boardHash: 'deadbeef', ply: 1 });
  ok('move', { game: 'gomoku', mv: { i: 224 }, boardHash: 'deadbeef', ply: 1 });
  bad('move', { game: 'gomoku', mv: { i: 225 }, boardHash: 'deadbeef', ply: 1 });
  bad('move', { game: 'xiangqi', mv: { from: 0, to: 1 }, boardHash: 'DEADBEEF', ply: 1 });
  bad('move', { game: 'xiangqi', mv: { from: 0, to: 1 }, boardHash: 'deadbeef', ply: 5 }, { historyLen: 2 });

  ok('undoReq', { ply: 0 });
  bad('undoReq', { ply: -1 });
  ok('undoResp', { accept: true, left: 2 });
  bad('undoResp', { accept: true, left: 3 });

  ok('snap', { k: 1, tick: 0, t: 1000, ents: [{ id: 1, x: 0, y: 0, hp: 10 }] });
  bad('snap', { k: 1, tick: 0, t: 1000, ents: new Array(65).fill({ id: 1 }) });
  bad('snap', { k: 1, tick: 0, t: 700000, ents: [] });
  bad('snap', { k: 1, tick: 0, t: 0, ents: [] }, { lastK: { snap: 5 } });

  ok('input', { k: 1, dir: 3 });
  ok('input', { k: 1, ang: 3.14 });
  bad('input', { k: 1 });
  bad('input', { k: 1, dir: 4 });

  ok('hit', { k: 1, targetUid: 7, dmg: 23, kind: 'bullet' });
  bad('hit', { k: 1, targetUid: 7, dmg: 10000, kind: 'bullet' });
  bad('hit', { k: 1, targetUid: 7, dmg: 23, kind: 'nuke' });
  // 协议增量：targetId（类型 id）已废弃，缺失 targetUid 一律丢弃。
  bad('hit', { k: 1, targetId: 7, dmg: 23, kind: 'bullet' });
  bad('hit', { k: 1, targetUid: 100000, dmg: 23, kind: 'bullet' });

  ok('ev', { kind: 'mobDead', uid: 3, killerRole: 'g' });
  bad('ev', { kind: 'unknownKind' });
  bad('ev', { kind: 'mobDead' });
  ok('ev', { kind: 'mobSpawn', uid: 1, id: 'slime', x: 10, y: 20, hp: 30, mhp: 30, isBoss: false });
  bad('ev', { kind: 'mobSpawn', uid: 1, id: 'slime', x: 10, y: 20, hp: 30 });
  ok('ev', { kind: 'chestOpen', byRole: 'h' });
  bad('ev', { kind: 'chestOpen', byRole: 'x' });
  ok('ev', { kind: 'playerHit', role: 'g', dmg: 12.5 });
  bad('ev', { kind: 'playerHit', role: 'g' });

  ok('score', { score: 1, wave: 2, alive: true, ticks: 3, kills: 4 });
  bad('score', { score: 1, wave: 2, ticks: 3, kills: 4 });
  ok('dead', { score: 1, wave: 2, ticks: 3, kills: 4 });

  ok('emote', { id: 23 });
  bad('emote', { id: 24 });

  ok('leave', { reason: 'surrender' });
  bad('leave', { reason: 'bye' });

  ok('ping', { ts: 1 });
  ok('pong', { ts: 1 });
  bad('ping', { ts: 1.5 });

  ok('recon', { token: 'a'.repeat(32), lastS: 0 });
  bad('recon', { token: 'short', lastS: 0 });

  ok('reconAck', { state: { board: [1, 2, 3] } });
  bad('reconAck', { state: { pad: 'x'.repeat(9000) } });

  ok('coopCred', {
    cred: {
      roomCode: ROOM, mapId: 'm1', hostKills: 10, guestKills: 10, rooms: 2, chests: 1,
      bossKilled: true, cleared: true, ts: 1, nonce: 'b'.repeat(32), sig: 'c'.repeat(86)
    }
  });
  bad('coopCred', { cred: { roomCode: ROOM } });

  ok('result', { outcome: 'win', metrics: { moves: 10 } });
  bad('result', { outcome: 'nope', metrics: {} });
  // metrics 的未知键（含 ip）被剥离，绝不外传。
  assert.deepEqual(ok('result', { outcome: 'win', metrics: { ip: '1.2.3.4', moves: 3 } }).metrics, { moves: 3 });

  ok('rematch', {});
  ok('err', { code: 'E_PVP_TIMEOUT', message: '网络超时' });

  // 未声明字段被剥离。
  const stripped = ok('ready', { ready: true, sneaky: 1 });
  assert.deepEqual(stripped, { ready: true });
});

test('仅本机伪类型 coopSettle 校验', () => {
  const good = P.validateLocalPayload('coopSettle', {
    mapId: 'm1', teamKills: 40, rooms: 3, chests: 2, bossKilled: true, cleared: true
  });
  assert.equal(good.ok, true);
  assert.equal(P.validateLocalPayload('coopSettle', { mapId: 'm1', teamKills: 201, rooms: 0, chests: 0, bossKilled: false, cleared: false }).ok, false);
  assert.equal(P.validateLocalPayload('ping', {}).ok, false);
});

test('consumeFrame：连续 10 条非法 → 断开线；9 条非法 + 1 条合法 → 计数清零', () => {
  const ctx = P.createConnCtx('h', () => 1000);
  for (let i = 1; i <= 9; i += 1) {
    const r = P.consumeFrame('not-json', ctx, { now: () => 1000 });
    assert.equal(r.ok, false);
    assert.equal(ctx.badCount, i);
    assert.equal(P.shouldDisconnect(ctx), false);
  }
  // 第 10 条触发断开线。
  P.consumeFrame('not-json', ctx, { now: () => 1000 });
  assert.equal(ctx.badCount, 10);
  assert.equal(P.shouldDisconnect(ctx), true);

  // 9 条非法 + 1 条合法 → 清零。
  const ctx2 = P.createConnCtx('h', () => 1000);
  for (let i = 0; i < 9; i += 1) P.consumeFrame('not-json', ctx2, { now: () => 1000 });
  assert.equal(ctx2.badCount, 9);
  const good = P.consumeFrame(frame({ s: 1, d: { ts: 1 } }), ctx2, { now: () => 1000 });
  assert.equal(good.ok, true);
  assert.equal(ctx2.badCount, 0, '任一合法消息将计数清零');
});

test('consumeFrame：超长帧致命（不计入配额）', () => {
  const ctx = P.createConnCtx('h', () => 1000);
  const r = P.consumeFrame(frame({ d: { ts: 1, pad: 'x'.repeat(20000) } }), ctx, { now: () => 1000 });
  assert.equal(r.ok, false);
  assert.equal(r.fatal, true);
  assert.equal(ctx.badCount, 0, '超长帧不计入 10 条配额');
});

test('consumeFrame：速率限制超限丢弃且不计入非法配额', () => {
  let clock = 0;
  const ctx = P.createConnCtx('h', () => clock);
  // emote 每人每 3 秒 ≤ 1 条。
  const first = P.consumeFrame(frame({ t: 'emote', s: 1, d: { id: 1 } }), ctx, { now: () => clock });
  assert.equal(first.ok, true);
  clock = 100;
  const second = P.consumeFrame(frame({ t: 'emote', s: 2, d: { id: 2 } }), ctx, { now: () => clock });
  assert.equal(second.ok, false);
  assert.equal(second.drop, true);
  assert.equal(ctx.badCount, 0, '速率超限不计入非法配额');
  clock = 3100;
  const third = P.consumeFrame(frame({ t: 'emote', s: 3, d: { id: 3 } }), ctx, { now: () => clock });
  assert.equal(third.ok, true, '窗口过后恢复放行');
});

test('consumeFrame：seq 乱序被拒并计入非法', () => {
  const ctx = P.createConnCtx('h', () => 1000);
  assert.equal(P.consumeFrame(frame({ s: 5, d: { ts: 1 } }), ctx, { now: () => 1000 }).ok, true);
  const back = P.consumeFrame(frame({ s: 4, d: { ts: 1 } }), ctx, { now: () => 1000 });
  assert.equal(back.ok, false);
  assert.equal(back.reason, 'seq');
  assert.equal(ctx.badCount, 1);
});

test('encode：输出符合信封形状', () => {
  const text = P.encode('ping', ROOM, 'h', 3, { ts: 9 }, 2);
  const parsed = JSON.parse(text);
  assert.deepEqual(parsed, { v: 1, t: 'ping', s: 3, r: ROOM, f: 'h', d: { ts: 9 }, n: 2 });
});

// ───────────── 协议增量（team-lead 同步：uid / hazards 事件化 / 180s） ─────────────

test('协议增量：EV_KINDS 19 个，含 hazardSpawn / playerHit / chestOpen', () => {
  assert.equal(P.EV_KINDS.length, 19);
  assert.equal(new Set(P.EV_KINDS).size, 19, 'kind 不得重复');
  for (const kind of ['hazardSpawn', 'playerHit', 'chestOpen']) {
    assert.ok(P.EV_KINDS.includes(kind), `缺少 ${kind}`);
    assert.ok(P.EV_SCHEMAS[kind], `缺少 ${kind} 的子 schema`);
  }
  // 线上类型白名单仍为 25（新增的是 ev kind，不是新消息类型）。
  assert.equal(P.MESSAGE_TYPES.length, 25);
});

test('协议增量：危险物只有 4 种类型（bullet/fan/zone/beam），不得出现第 5 种', () => {
  assert.deepEqual([...P.HAZARD_TYPES], ['bullet', 'fan', 'zone', 'beam']);
  assert.deepEqual(Object.keys(P.HAZARD_REQUIRED).sort(), [...P.HAZARD_TYPES].sort());
  const bad = P.validatePayload({
    t: 'ev',
    d: { kind: 'hazardSpawn', type: 'laser', x: 1, y: 2, angle: 0, rot: 0.001, length: 900, life: 2400, dmg: 5 }
  });
  assert.equal(bad.ok, false, '第 5 种危险物类型必须被拒');
});

test('协议增量：hazardSpawn 必须带齐确定性推进所需初始参数', () => {
  const ok = (d) => P.validatePayload({ t: 'ev', d: { kind: 'hazardSpawn', ...d } });
  // bullet：angle + speed + radius + dmg + life（客机按 angle/speed 本地匀速推进）
  assert.equal(ok({ type: 'bullet', x: 10, y: 20, angle: 0.5, speed: 5.2, radius: 7, dmg: 4, life: 3600 }).ok, true);
  // 缺 speed → 客机无法复现轨迹 → 整条丢弃（等于"弹幕不同步"，必须拒绝）
  assert.equal(ok({ type: 'bullet', x: 10, y: 20, angle: 0.5, radius: 7, dmg: 4, life: 3600 }).ok, false);
  // fan：静止 + 预警
  assert.equal(ok({ type: 'fan', x: 1, y: 2, angle: 0.2, radius: 300, spread: 1.05, warn: 620, life: 1250, dmg: 13 }).ok, true);
  assert.equal(ok({ type: 'fan', x: 1, y: 2, angle: 0.2, radius: 300, warn: 620, life: 1250, dmg: 13 }).ok, false);
  // zone：无需 angle
  assert.equal(ok({ type: 'zone', x: 1, y: 2, radius: 58, warn: 760, life: 1750, dmg: 11 }).ok, true);
  // beam：按 rot 本地旋转
  assert.equal(ok({ type: 'beam', x: 1, y: 2, angle: 0, rot: 0.0018, length: 900, life: 2400, dmg: 10 }).ok, true);
  assert.equal(ok({ type: 'beam', x: 1, y: 2, angle: 0, length: 900, life: 2400, dmg: 10 }).ok, false);
  // 未声明字段剥离。
  const stripped = ok({
    type: 'bullet', x: 1, y: 2, angle: 0, speed: 1, radius: 7, dmg: 1, life: 100, color: '#fff', name: 'x'
  });
  assert.equal(stripped.ok, true);
  assert.equal(stripped.d.color, undefined);
  assert.equal(stripped.d.name, undefined);
});

test('协议增量：hit 只认 targetUid（主机分配的实例 uid）', () => {
  const good = P.validatePayload({ t: 'hit', d: { k: 1, targetUid: 12, dmg: 23, kind: 'bullet' } });
  assert.equal(good.ok, true);
  assert.equal(good.d.targetUid, 12);
  assert.equal(good.d.targetId, undefined, 'targetId 不得出现在收敛结果里');
  // 只带旧字段 targetId → 缺 targetUid → 整条丢弃。
  assert.equal(P.validatePayload({ t: 'hit', d: { k: 1, targetId: 12, dmg: 23, kind: 'bullet' } }).ok, false);
  // dmg 超上限整条丢弃（不 clamp、不计数）——设计 §4.5。
  assert.equal(P.validatePayload({ t: 'hit', d: { k: 1, targetUid: 12, dmg: 10000, kind: 'bullet' } }).ok, false);
});

test('协议增量：快照实体支持 uid / 地牢怪字段，id 可为类型字符串', () => {
  const mob = P.validateEntity({
    uid: 7, id: 'slime', x: 100, y: 200, hp: 30, mhp: 30, dead: false, flash: 120,
    cs: 'dash', ct: 620, ca: 0.4, dt: 0, da: 0, ps: false
  });
  assert.equal(mob.uid, 7);
  assert.equal(mob.id, 'slime');
  assert.equal(mob.cs, 'dash');
  // 同屏同类怪 uid 不同、id 相同 → 快照可区分实例。
  const other = P.validateEntity({ uid: 8, id: 'slime', x: 1, y: 2, hp: 30, mhp: 30 });
  assert.notEqual(mob.uid, other.uid);
  assert.equal(mob.id, other.id);
  // 贪吃蛇：id 为整数序号。
  assert.equal(P.validateEntity({ id: 3, x: 0, y: 0, a: 1.57, len: 5, alive: true, score: 10 }).id, 3);
  // 非法：uid 非整数。
  assert.equal(P.validateEntity({ uid: 'x' }), null);
  // 快照不得携带 catalog 字段（双端按类型 id 查主进程 catalog，§0.4 ⑤）。
  const noCatalog = P.validateEntity({ uid: 1, id: 'slime', x: 0, y: 0, glyph: '●', color: '#fff', atk: 3, speed: 1, ai: 'chase', radius: 14 });
  assert.deepEqual(Object.keys(noCatalog).sort(), ['id', 'uid', 'x', 'y']);
});

test('协议增量：snap 支持 food / zone / room 可选块', () => {
  const snake = P.validatePayload({
    t: 'snap',
    d: { k: 1, tick: 2, t: 1000, ents: [{ id: 1, x: 0, y: 0 }], food: [{ id: 5, x: 1, y: 2 }], zone: { stage: 2, radius: 120 } }
  });
  assert.equal(snake.ok, true);
  assert.deepEqual(snake.d.food, [{ id: 5, x: 1, y: 2 }]);
  assert.deepEqual(snake.d.zone, { stage: 2, radius: 120 });

  const dungeon = P.validatePayload({
    t: 'snap',
    d: {
      k: 1, tick: 2, t: 1000,
      ents: [{ uid: 1, id: 'slime', x: 0, y: 0, hp: 5, mhp: 5 }],
      room: { room: 3, doorOpen: true, bossHp: 100, bossMaxHp: 200, bossPhase2: false, bossEnraged: false },
      ev: [{ kind: 'hazardSpawn', type: 'zone', x: 1, y: 2, radius: 58, warn: 760, life: 1750, dmg: 11 }]
    }
  });
  assert.equal(dungeon.ok, true);
  assert.equal(dungeon.d.room.room, 3);
  assert.equal(dungeon.d.ev[0].kind, 'hazardSpawn');

  assert.equal(P.validatePayload({ t: 'snap', d: { k: 1, tick: 0, t: 0, ents: [], food: new Array(33).fill({ id: 1 }) } }).ok, false);
  assert.equal(P.validatePayload({ t: 'snap', d: { k: 1, tick: 0, t: 0, ents: [], zone: { stage: 1 } } }).ok, false);
  assert.equal(P.validatePayload({ t: 'snap', d: { k: 1, tick: 0, t: 0, ents: [], room: { doorOpen: 'yes' } } }).ok, false);
});

test('协议增量：雷霆 durationSec 默认 180、范围 60..600（Q-J）', () => {
  assert.equal(P.DEFAULT_THUNDER_DURATION_SEC, 180);
  assert.deepEqual(P.PARAM_RANGES.thunder.durationSec, [60, 600]);
  // 缺省补齐 180。
  const auto = P.validateParams('thunder', {});
  assert.deepEqual(auto, { durationSec: 180 });
  // 显式值保留。
  assert.deepEqual(P.validateParams('thunder', { durationSec: 300, ship: 'falcon' }), { durationSec: 300, ship: 'falcon' });
  // 越界拒绝（不 clamp）。
  assert.equal(P.validateParams('thunder', { durationSec: 59 }), null);
  assert.equal(P.validateParams('thunder', { durationSec: 601 }), null);
  // 棋类（Batch 1）现在补 PRD §4.1 / §4.2 默认值；贪吃蛇 / 地牢仍无默认值。
  assert.deepEqual(P.validateParams('xiangqi', {}), {
    firstMove: 'random', timeLimitSec: 60, gameLimitSec: 1200, undoLeft: 2
  });
  assert.deepEqual(P.validateParams('gomoku', {}), {
    firstMove: 'random', timeLimitSec: 30, gameLimitSec: 0, undoLeft: 2
  });
  assert.deepEqual(P.validateParams('snake', {}), {});
  assert.deepEqual(P.validateParams('dungeon', {}), {});
});

// ───────────── QA 缺陷修复回归（S-2 / S-3 / S-4） ─────────────

test('S-2：snap.ents[].path 路径级豁免（≤24 点）；其它位置/其它消息的 path 仍整条丢弃', () => {
  const frame = (t, d, f = 'h') => JSON.stringify({ v: 1, t, s: 1, r: ROOM, f, d });
  const ok = (t, d, f = 'h') => P.validateEnvelope(frame(t, d, f), { role: f === 'h' ? 'g' : 'h' });

  // 合法：蛇身折线（设计 §4.3）。
  const good = ok('snap', { k: 1, tick: 1, t: 1000, ents: [{ id: 1, x: 0, y: 0, path: [1, 2, 3, 4] }] });
  assert.equal(good.ok, true, `snap.ents[].path 必须通过：${JSON.stringify(good)}`);
  assert.deepEqual(P.validatePayload(good.env, {}).d.ents[0].path, [1, 2, 3, 4]);

  // 24 点上限（设计 §4.3）。
  assert.equal(P.MAX_ENT_PATH_POINTS, 24);
  const p24 = new Array(24).fill(1);
  const ok24 = ok('snap', { k: 1, tick: 1, t: 0, ents: [{ id: 1, path: p24 }] });
  assert.equal(ok24.ok, true);
  assert.equal(P.validatePayload(ok24.env, {}).d.ents[0].path.length, 24);
  const p25 = new Array(25).fill(1);
  const over = ok('snap', { k: 1, tick: 1, t: 0, ents: [{ id: 1, path: p25 }] });
  assert.equal(over.ok, true, '信封层通过（path 已豁免）');
  assert.equal(P.validatePayload(over.env, {}).ok, false, '25 点必须在载荷层被拒');

  // snap 顶层 path 仍被拒。
  assert.equal(ok('snap', { k: 1, tick: 1, t: 0, ents: [], path: [1, 2] }).ok, false);
  // snap.ev[].path 仍被拒。
  assert.equal(ok('snap', { k: 1, tick: 1, t: 0, ents: [], ev: [{ kind: 'mobDead', uid: 1, path: [1] }] }).ok, false);
  // ents[].path 内部藏敏感键仍被拒。
  assert.equal(ok('snap', { k: 1, tick: 1, t: 0, ents: [{ id: 1, path: [{ token: 'x' }] }] }).ok, false);
  // ents[].path 之外的敏感键仍被拒。
  assert.equal(ok('snap', { k: 1, tick: 1, t: 0, ents: [{ id: 1, token: 'x' }] }).ok, false);

  // 其它消息出现 path 一律整条丢弃。
  for (const [t, d] of [
    ['move', { game: 'xiangqi', mv: { from: 0, to: 1 }, boardHash: 'deadbeef', ply: 1, path: [1] }],
    ['ev', { kind: 'mobDead', uid: 1, path: [1] }],
    ['result', { outcome: 'win', metrics: {}, path: [1] }],
    ['ping', { ts: 1, path: [1] }],
    ['input', { k: 1, dir: 1, path: [1] }]
  ]) {
    const r = ok(t, d);
    assert.equal(r.ok, false, `${t} 出现 path 必须被拒`);
    assert.equal(r.reason, 'sensitive');
  }
  // recon.token 豁免不受影响。
  assert.equal(ok('recon', { token: 'a'.repeat(32), lastS: 0 }).ok, true);
});

test('S-3：信封 v 与握手 proto 不一致 → E_PVP_VERSION，且不计入 10 条非法配额', () => {
  // 信封 v=2。
  const v2 = JSON.stringify({ v: 2, t: 'hello', s: 1, r: ROOM, f: 'g', d: { appVersion: '3.6.0', proto: 1, nick: '客机' } });
  const envResult = P.validateEnvelope(v2, { role: 'h' });
  assert.equal(envResult.ok, false);
  assert.equal(envResult.code, 'E_PVP_VERSION');
  assert.equal(envResult.version, true);

  const ctx = P.createConnCtx('h', () => 1000);
  const consumed = P.consumeFrame(v2, ctx, { now: () => 1000 });
  assert.equal(consumed.ok, false);
  assert.equal(consumed.code, 'E_PVP_VERSION');
  assert.equal(consumed.version, true);
  assert.equal(ctx.badCount, 0, '版本不一致不得计入非法配额');
  assert.equal(P.shouldDisconnect(ctx), false);

  // hello.d.proto=2。
  const protoHello = P.validatePayload({ t: 'hello', d: { appVersion: '3.6.0', proto: 2, nick: '客机' } });
  assert.equal(protoHello.ok, false);
  assert.equal(protoHello.code, 'E_PVP_VERSION');
  assert.equal(protoHello.version, true);

  // helloAck.d.proto=2。
  const protoAck = P.validatePayload({
    t: 'helloAck',
    d: { appVersion: '3.6.0', proto: 2, roomCode: ROOM, hostNick: '房主', game: 'xiangqi', mode: 'duel', params: {} }
  });
  assert.equal(protoAck.ok, false);
  assert.equal(protoAck.code, 'E_PVP_VERSION');
  assert.equal(protoAck.version, true);

  // 走 consumeFrame 同样不计数。
  const ctx2 = P.createConnCtx('h', () => 1000);
  const frame = JSON.stringify({ v: 1, t: 'hello', s: 1, r: ROOM, f: 'g', d: { appVersion: '3.6.0', proto: 2, nick: '客机' } });
  const r2 = P.consumeFrame(frame, ctx2, { now: () => 1000 });
  assert.equal(r2.code, 'E_PVP_VERSION');
  assert.equal(ctx2.badCount, 0);

  // appVersion 形态非法仍按普通非法帧计数（不是版本协商）。
  const ctx3 = P.createConnCtx('h', () => 1000);
  const bad = P.consumeFrame(
    JSON.stringify({ v: 1, t: 'hello', s: 1, r: ROOM, f: 'g', d: { appVersion: '3.6', proto: 1, nick: '客机' } }),
    ctx3,
    { now: () => 1000 }
  );
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'E_PVP_PROTOCOL');
  assert.equal(ctx3.badCount, 1);
});

test('S-4：metrics.mapId 值层面护栏（三种恶意值必须被拒）+ 全字段值审计', () => {
  const evil = ['C:\\Users\\huhang\\secret', '../../etc/passwd', '192.168.1.5:45731'];
  for (const value of evil) {
    assert.equal(P.validateMetrics({ mapId: value }), null, `mapId 必须拒绝：${value}`);
    assert.equal(P.validatePayload({ t: 'result', d: { outcome: 'win', metrics: { mapId: value } } }).ok, false);
    assert.equal(P.validateCredShape({
      roomCode: ROOM, mapId: value, hostKills: 1, guestKills: 1, rooms: 1, chests: 0,
      bossKilled: false, cleared: false, ts: 1, nonce: 'b'.repeat(32), sig: 'c'.repeat(86)
    }), null, `凭证 mapId 必须拒绝：${value}`);
    assert.equal(P.validateLocalPayload('coopSettle', {
      mapId: value, teamKills: 1, rooms: 1, chests: 0, bossKilled: false, cleared: false
    }).ok, false);
    assert.equal(P.validateParams('dungeon', { mapId: value }), null, `房间参数 mapId 必须拒绝：${value}`);
  }
  // 合法地图 id（实测 6 张地图）全部通过。
  for (const id of ['moss', 'bone', 'forge', 'frost', 'void', 'dragon']) {
    assert.deepEqual(P.validateMetrics({ mapId: id }), { mapId: id });
  }
  assert.equal(P.MAP_ID_RE.source, '^[a-z0-9_-]{1,32}$');
  // 大写 / 空格 / 超长一律拒绝。
  assert.equal(P.validateMetrics({ mapId: 'Moss' }), null);
  assert.equal(P.validateMetrics({ mapId: 'moss ' }), null);
  assert.equal(P.validateMetrics({ mapId: 'a'.repeat(33) }), null);

  // 值层面审计：其余 metrics 字段为整数/布尔，无法携带本机信息。
  for (const key of P.METRIC_KEYS) {
    if (key === 'mapId' || key === 'cleared') continue;
    assert.equal(P.validateMetrics({ [key]: 'C:\\Users\\huhang' }), null, `${key} 必须是整数`);
    assert.equal(P.validateMetrics({ [key]: -1 }), null);
  }
  // 字符串参数（ship/armor）同样做值层面护栏。
  assert.equal(P.validateParams('thunder', { ship: 'C:\\Users\\huhang\\secret' }), null);
  assert.equal(P.validateParams('thunder', { ship: '../../etc/passwd' }), null);
  assert.equal(P.validateParams('thunder', { ship: '192.168.1.5:45731' }), null);
  assert.deepEqual(P.validateParams('thunder', { ship: 'falcon' }), { ship: 'falcon', durationSec: 180 });
  // 快照实体 / ev 的字符串 id 同样拒绝路径形态。
  assert.equal(P.validateEntity({ uid: 1, id: 'C:\\Users\\huhang', x: 0, y: 0 }), null);
  assert.equal(P.validatePayload({ t: 'ev', d: { kind: 'mobSpawn', uid: 1, id: '../../etc', x: 0, y: 0, hp: 1, mhp: 1 } }).ok, false);
});

test('S-1：consumeFrame 的 allowedTypes 握手前白名单（配额必须累积，不推进水位）', () => {
  const allow = ['helloAck', 'joinReject', 'err', 'ping', 'pong', 'leave'];
  const ctx = P.createConnCtx('g', () => 1000);
  const frame = (t, s, d) => JSON.stringify({ v: 1, t, s, r: ROOM, f: 'h', d });

  // 不在白名单内的协议合法帧 → 计入配额。
  const r1 = P.consumeFrame(frame('ready', 1, { ready: true }), ctx, { now: () => 1000, allowedTypes: allow });
  assert.equal(r1.ok, false);
  assert.equal(r1.reason, 'pre-room');
  assert.equal(ctx.badCount, 1);
  const r2 = P.consumeFrame(frame('snap', 2, { k: 1, tick: 1, t: 0, ents: [] }), ctx, { now: () => 1000, allowedTypes: allow });
  assert.equal(r2.ok, false);
  assert.equal(ctx.badCount, 2, '配额必须累积（不能被合法帧清零）');
  assert.equal(ctx.seqInMax, -1, '被拒的握手前帧不得推进 seq 水位');
  assert.equal(ctx.lastK.snap, -1, '被拒的握手前帧不得推进帧号水位');

  // 白名单内正常放行并清零。
  const okFrame = P.consumeFrame(frame('ping', 1, { ts: 1 }), ctx, { now: () => 1000, allowedTypes: allow });
  assert.equal(okFrame.ok, true);
  assert.equal(ctx.badCount, 0);
  assert.equal(ctx.seqInMax, 1);

  // 不传 allowedTypes（房间已建立）时行为不变：ready 正常放行。
  const ctx2 = P.createConnCtx('g', () => 1000);
  const free = P.consumeFrame(frame('ready', 1, { ready: true }), ctx2, { now: () => 1000 });
  assert.equal(free.ok, true);

  // 连续 10 条握手前非法帧 → 达到断开阈值。
  const ctx3 = P.createConnCtx('g', () => 1000);
  for (let i = 1; i <= 10; i += 1) {
    P.consumeFrame(frame('ready', i, { ready: true }), ctx3, { now: () => 1000, allowedTypes: allow });
  }
  assert.equal(ctx3.badCount, 10);
  assert.equal(P.shouldDisconnect(ctx3), true);
});
