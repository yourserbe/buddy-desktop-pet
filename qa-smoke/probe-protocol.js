'use strict';

/**
 * QA 独立探针 A：协议校验边界（不依赖工程师的 test/pvp-protocol.test.js 断言）。
 *
 * 只 require 项目源码，不修改任何项目文件。
 * 用法：node qa-smoke/probe-protocol.js
 */

const path = require('node:path');
const ROOT = path.resolve(__dirname, '..');
const P = require(path.join(ROOT, 'main/pvp-protocol.js'));

const results = [];
let currentGroup = '';

/**
 * 记录一条断言结果。
 * @param {string} name 用例名
 * @param {boolean} pass 是否通过
 * @param {string} [detail] 证据
 */
function check(name, pass, detail = '') {
  results.push({ group: currentGroup, name, pass: Boolean(pass), detail });
}

/**
 * @param {string} g 分组名
 */
function group(g) {
  currentGroup = g;
}

/** 固定时钟（可控速率窗口）。 */
function makeClock(start = 1_000_000) {
  let t = start;
  const fn = () => t;
  fn.advance = (ms) => { t += ms; return t; };
  fn.set = (v) => { t = v; return t; };
  return fn;
}

const ROOM = 'AB2CDE';

/**
 * 构造一条原始帧文本。
 * @param {object} o 覆盖字段
 * @returns {string} JSON 文本
 */
function frame(o = {}) {
  const env = {
    v: 1,
    t: 'ping',
    s: 1,
    r: ROOM,
    f: 'g',
    d: { ts: 1 },
    ...o
  };
  return JSON.stringify(env);
}

/**
 * 跑一条帧并返回 consumeFrame 结果。
 * @param {string} raw 帧
 * @param {object} ctx 连接上下文
 * @param {object} [extra] 额外上下文
 * @returns {object} 结果
 */
function run(raw, ctx, extra = {}) {
  return P.consumeFrame(raw, ctx, extra);
}

/**
 * 新建上下文（客机视角：期望对端 f='h'）。
 * @param {Function} [now] 时钟
 * @returns {object} ctx
 */
function newCtx(now = makeClock()) {
  return { ctx: P.createConnCtx('g', now), now };
}

// ───────────────────────── 1. 体积上限 ─────────────────────────
group('1 体积上限');
{
  // 非 snap：4096 以内通过，超过即 fatal（立即断开，不计入 10 条配额）
  const filler = (bytes) => {
    const base = { v: 1, t: 'ping', s: 1, r: ROOM, f: 'h', d: { ts: 1 } };
    const skeleton = JSON.stringify(base).length;
    const pad = Math.max(0, bytes - skeleton);
    base.d.pad = 'x'.repeat(pad);
    return JSON.stringify(base);
  };

  const under = filler(4000);
  const over = filler(5000);
  const c1 = newCtx();
  const rUnder = run(under, c1.ctx, { now: c1.now });
  check('非 snap 4000 字节：放行', rUnder.ok === true, `bytes=${Buffer.byteLength(under, 'utf8')} ok=${rUnder.ok}`);

  const c2 = newCtx();
  const rOver = run(over, c2.ctx, { now: c2.now });
  check('非 snap 5000 字节（>4KB）：fatal 立即断开', rOver.ok === false && rOver.fatal === true && rOver.reason === 'oversize',
    `code=${rOver.code} reason=${rOver.reason} fatal=${rOver.fatal}`);
  check('超长帧不计入非法配额（badCount 保持 0）', c2.ctx.badCount === 0, `badCount=${c2.ctx.badCount}`);

  // snap：16KB 以内通过，超过即 fatal
  const snapFrame = (bytes) => {
    const base = { v: 1, t: 'snap', s: 1, r: ROOM, f: 'h', d: { k: 1, tick: 1, t: 1, ents: [] } };
    const skeleton = JSON.stringify(base).length;
    const pad = Math.max(0, bytes - skeleton);
    base.d.ents = [{ uid: 1, x: 1, y: 1 }];
    base.d.pad = 'x'.repeat(pad);
    return JSON.stringify(base);
  };
  const snapUnder = snapFrame(15000);
  const snapOver = snapFrame(17000);
  const c3 = newCtx();
  const rSnapUnder = run(snapUnder, c3.ctx, { now: c3.now });
  check('snap 15000 字节（≤16KB）：放行', rSnapUnder.ok === true, `bytes=${Buffer.byteLength(snapUnder, 'utf8')} ok=${rSnapUnder.ok} reason=${rSnapUnder.reason || ''}`);
  const c4 = newCtx();
  const rSnapOver = run(snapOver, c4.ctx, { now: c4.now });
  check('snap 17000 字节（>16KB）：fatal 立即断开', rSnapOver.ok === false && rSnapOver.fatal === true,
    `code=${rSnapOver.code} reason=${rSnapOver.reason} fatal=${rSnapOver.fatal}`);

  // 非字符串帧（ws 二进制转空串）
  const c5 = newCtx();
  const rBin = run('', c5.ctx, { now: c5.now });
  check('二进制帧（转空串）：计 1 条非法、不致命', rBin.ok === false && !rBin.fatal && c5.ctx.badCount === 1,
    `reason=${rBin.reason} fatal=${rBin.fatal} badCount=${c5.ctx.badCount}`);
}

// ───────────────────────── 2. 未知类型 / 非法字段类型 ─────────────────────────
group('2 未知类型与字段类型');
{
  const cases = [
    ['未知类型 t=evil', frame({ t: 'evil', f: 'h' }), 'type', 1],
    ['仅本机伪类型 coopSettle 出现在线上', frame({ t: 'coopSettle', f: 'h' }), 'type', 1],
    ['非法 JSON', '{not json', 'json', 1],
    ['顶层是数组', '[1,2,3]', 'not-object', 1],
    ['d 不是对象（字符串）', frame({ f: 'h', d: 'x' }), 'data', 1],
    ['d 是数组', frame({ f: 'h', d: [1] }), 'data', 1],
    ['s 是字符串', frame({ f: 'h', s: '1' }), 'seq', 1],
    ['s 为负数', frame({ f: 'h', s: -1 }), 'seq', 1],
    ['s 超上限 2^31', frame({ f: 'h', s: 2147483648 }), 'seq', 1],
    ['s 为小数', frame({ f: 'h', s: 1.5 }), 'seq', 1],
    ['房间码含易混淆字符 0', frame({ f: 'h', r: 'AB0CDE' }), 'room', 1],
    ['房间码长度 5', frame({ f: 'h', r: 'ABCDE' }), 'room', 1],
    ['角色 f=x', frame({ f: 'x' }), 'role', 1],
    ['角色与本端相同（自己发给自己）', frame({ f: 'g' }), 'role', 1]
  ];
  for (const [name, raw, expectReason, expectBad] of cases) {
    const c = newCtx();
    const r = run(raw, c.ctx, { now: c.now });
    check(`${name} → 丢弃且 reason=${expectReason}`,
      r.ok === false && r.reason === expectReason && !r.fatal && c.ctx.badCount === expectBad,
      `ok=${r.ok} reason=${r.reason} fatal=${r.fatal} badCount=${c.ctx.badCount}`);
  }

  // ★ 协议版本不一致（信封 v）：§2.5 修订后 → E_PVP_VERSION，**不计入** 10 条非法配额
  {
    const c = newCtx();
    const r = run(frame({ v: 2, f: 'h' }), c.ctx, { now: c.now });
    check('★ 信封 v=2 → E_PVP_VERSION 且不计入非法配额（badCount=0）',
      r.ok === false && r.code === 'E_PVP_VERSION' && r.reason === 'version' && r.version === true
      && !r.fatal && c.ctx.badCount === 0,
      `code=${r.code} reason=${r.reason} version=${r.version} fatal=${r.fatal} badCount=${c.ctx.badCount}`);
    // 连续 20 条 v=2 也不应达阈值（不计入配额）
    for (let i = 0; i < 20; i += 1) run(frame({ v: 2, f: 'h', s: i + 1 }), c.ctx, { now: c.now });
    check('★ 连续 20 条 v=2 → 仍不断开（版本分支不计入配额）',
      !P.shouldDisconnect(c.ctx) && c.ctx.badCount === 0,
      `badCount=${c.ctx.badCount} shouldDisconnect=${P.shouldDisconnect(c.ctx)}`);
  }
  // 握手 proto 不一致
  {
    const c = newCtx();
    const r = run(frame({ f: 'h', t: 'hello', d: { appVersion: '3.6.0', proto: 2, nick: 'abc' } }), c.ctx, { now: c.now });
    check('★ hello.d.proto=2 → E_PVP_VERSION 且不计入非法配额',
      r.ok === false && r.code === 'E_PVP_VERSION' && r.version === true && c.ctx.badCount === 0,
      `code=${r.code} reason=${r.reason} version=${r.version} badCount=${c.ctx.badCount}`);
  }
  // 对照：普通非法帧仍计入配额（版本分支未破坏 10 条规则）
  {
    const c = newCtx();
    for (let i = 1; i <= 10; i += 1) run(frame({ t: 'evil', f: 'h', s: i }), c.ctx, { now: c.now });
    check('对照：10 条普通非法帧仍达断开阈值（版本分支未破坏配额规则）',
      P.shouldDisconnect(c.ctx) && c.ctx.badCount === 10,
      `badCount=${c.ctx.badCount} shouldDisconnect=${P.shouldDisconnect(c.ctx)}`);
  }
}

// ───────────────────────── 3. seq 乱序 / 重复 ─────────────────────────
group('3 seq 乱序与重复');
{
  const c = newCtx();
  const r1 = run(frame({ f: 'h', s: 5 }), c.ctx, { now: c.now });
  check('首帧 s=5 放行并推进水位', r1.ok === true && c.ctx.seqInMax === 5, `seqInMax=${c.ctx.seqInMax}`);
  const r2 = run(frame({ f: 'h', s: 5 }), c.ctx, { now: c.now });
  check('重复 s=5 → 丢弃', r2.ok === false && r2.reason === 'seq' && c.ctx.badCount === 1,
    `reason=${r2.reason} badCount=${c.ctx.badCount}`);
  const r3 = run(frame({ f: 'h', s: 3 }), c.ctx, { now: c.now });
  check('乱序 s=3（小于水位）→ 丢弃', r3.ok === false && r3.reason === 'seq' && c.ctx.badCount === 2,
    `reason=${r3.reason} badCount=${c.ctx.badCount}`);
  const r4 = run(frame({ f: 'h', s: 6 }), c.ctx, { now: c.now });
  check('递增 s=6 放行并清零非法计数', r4.ok === true && c.ctx.badCount === 0 && c.ctx.seqInMax === 6,
    `badCount=${c.ctx.badCount} seqInMax=${c.ctx.seqInMax}`);
}

// ───────────────────────── 4. 敏感键 ─────────────────────────
group('4 敏感键护栏');
{
  const keys = ['path', 'file', 'apiKey', 'token', 'secret', 'home', 'cwd', 'settings', 'chat', 'history'];
  for (const key of keys) {
    const c = newCtx();
    const raw = frame({ f: 'h', t: 'ev', d: { kind: 'roomCleared', room: 1, [key]: 'x' } });
    const r = run(raw, c.ctx, { now: c.now });
    check(`顶层敏感键 ${key} → 整条丢弃`, r.ok === false && r.reason === 'sensitive' && c.ctx.badCount === 1,
      `ok=${r.ok} reason=${r.reason}`);
  }
  // 嵌套（深度 1 / 2 / 3）
  const depths = [
    ['嵌套深度 1（d.a.token）', { kind: 'roomCleared', room: 1, a: { token: 'x' } }],
    ['嵌套深度 2（d.a.b.apiKey）', { kind: 'roomCleared', room: 1, a: { b: { apiKey: 'x' } } }],
    ['嵌套深度 3（d.a.b.c.home）', { kind: 'roomCleared', room: 1, a: { b: { c: { home: 'x' } } } }],
    ['数组内（d.a[0].chat）', { kind: 'roomCleared', room: 1, a: [{ chat: 'x' }] }]
  ];
  for (const [name, d] of depths) {
    const c = newCtx();
    const r = run(frame({ f: 'h', t: 'ev', d }), c.ctx, { now: c.now });
    check(`${name} → 整条丢弃`, r.ok === false && r.reason === 'sensitive', `ok=${r.ok} reason=${r.reason}`);
  }
  // 深度 > 4 的逃逸（设计声明深度上限 4）
  const deep = { kind: 'roomCleared', room: 1, a: { b: { c: { d: { e: { token: 'x' } } } } } };
  const c = newCtx();
  const r = run(frame({ f: 'h', t: 'ev', d: deep }), c.ctx, { now: c.now });
  check('深度 5 的敏感键（超深度上限）：记录实际行为', true,
    `ok=${r.ok} reason=${r.reason || '(无)'} —— 设计声明深度上限 4，超深不检测`);

  // ★ 关键矛盾：ENT_KEYS 允许实体带 path，但敏感键护栏会拦掉
  const c2 = newCtx();
  const snapWithPath = frame({
    f: 'h',
    t: 'snap',
    d: { k: 1, tick: 1, t: 1, ents: [{ uid: 1, id: 1, x: 1, y: 1, path: [1, 2, 3, 4] }] }
  });
  const r2 = run(snapWithPath, c2.ctx, { now: c2.now });
  check('★ snap 实体含合法 path 字段（ENT_KEYS 白名单内）→ 应放行', r2.ok === true,
    `实际 ok=${r2.ok} reason=${r2.reason || '(无)'} —— 若为 sensitive 则与 validateEntity 的 path 支持自相矛盾`);
  // 对照：validateEntity 确实接受 path
  const entOk = P.validateEntity({ uid: 1, id: 1, x: 1, y: 1, path: [1, 2, 3] });
  check('对照：validateEntity 接受 path 数组', entOk && Array.isArray(entOk.path), JSON.stringify(entOk));
}

// ───────────────────────── 5. recon.token 豁免范围 ─────────────────────────
group('5 recon.token 豁免');
{
  const token = 'a'.repeat(32);
  const c = newCtx();
  const rOk = run(frame({ f: 'h', t: 'recon', d: { token, lastS: 3 } }), c.ctx, { now: c.now });
  check('recon 顶层 token → 放行', rOk.ok === true, `ok=${rOk.ok} reason=${rOk.reason || '(无)'}`);

  const others = ['ping', 'hello', 'helloAck', 'join', 'ev', 'snap', 'input', 'hit', 'result', 'err'];
  for (const t of others) {
    const cc = newCtx();
    // 用一个必然通过载荷校验的最小 d，再额外塞 token
    const d = t === 'ping' ? { ts: 1, token }
      : t === 'hello' ? { appVersion: '3.6.0', proto: 1, nick: 'abc', token }
        : t === 'helloAck' ? { appVersion: '3.6.0', proto: 1, roomCode: ROOM, hostNick: 'abc', game: 'xiangqi', mode: 'duel', params: {}, hostPubKey: 'A'.repeat(44), token }
          : t === 'join' ? { roomCode: ROOM, nick: 'abc', game: 'xiangqi', mode: 'duel', token }
            : t === 'ev' ? { kind: 'roomCleared', room: 1, token }
              : t === 'snap' ? { k: 1, tick: 1, t: 1, ents: [], token }
                : t === 'input' ? { k: 1, dir: 1, token }
                  : t === 'hit' ? { k: 1, targetUid: 1, dmg: 1, kind: 'bullet', token }
                    : t === 'result' ? { outcome: 'win', metrics: {}, token }
                      : { code: 'E_PVP_TIMEOUT', message: 'm', token };
    const r = run(frame({ f: 'h', t, d }), cc.ctx, { now: cc.now });
    check(`非 recon 类型 ${t} 出现 token → 整条丢弃`, r.ok === false && r.reason === 'sensitive',
      `ok=${r.ok} reason=${r.reason || '(无)'}`);
  }

  // recon 嵌套 token 仍应被拦（豁免仅限顶层）
  const c2 = newCtx();
  const r2 = run(frame({ f: 'h', t: 'recon', d: { token, lastS: 3, a: { token } } }), c2.ctx, { now: c2.now });
  check('recon 嵌套 token（非顶层）→ 仍被拦', r2.ok === false && r2.reason === 'sensitive',
    `ok=${r2.ok} reason=${r2.reason || '(无)'}`);
  // recon 的 token 格式非法
  const c3 = newCtx();
  const r3 = run(frame({ f: 'h', t: 'recon', d: { token: 'short', lastS: 3 } }), c3.ctx, { now: c3.now });
  check('recon.token 格式非法（非 32 位 hex）→ 丢弃', r3.ok === false, `reason=${r3.reason}`);
}

// ───────────────────────── 6. hit 旧字段与 dmg 超限 ─────────────────────────
group('6 hit 字段');
{
  const c = newCtx();
  const rOld = run(frame({ f: 'h', t: 'hit', d: { k: 1, targetId: 5, dmg: 10, kind: 'bullet' } }), c.ctx, { now: c.now });
  check('hit 只带旧字段 targetId（无 targetUid）→ 整条丢弃', rOld.ok === false && rOld.reason === 'targetUid',
    `ok=${rOld.ok} reason=${rOld.reason}`);

  const c2 = newCtx();
  const rGood = run(frame({ f: 'h', t: 'hit', d: { k: 1, targetUid: 5, dmg: 10, kind: 'bullet' } }), c2.ctx, { now: c2.now });
  check('hit 带 targetUid → 放行', rGood.ok === true && rGood.env.d.targetUid === 5, `ok=${rGood.ok}`);

  const c3 = newCtx();
  const rOver = run(frame({ f: 'h', t: 'hit', d: { k: 1, targetUid: 5, dmg: 10000, kind: 'bullet' } }), c3.ctx, { now: c3.now });
  check('hit dmg=10000（超 9999）→ 丢弃而非 clamp', rOver.ok === false && rOver.reason === 'dmg',
    `ok=${rOver.ok} reason=${rOver.reason}`);
  const c4 = newCtx();
  const rMax = run(frame({ f: 'h', t: 'hit', d: { k: 1, targetUid: 5, dmg: 9999, kind: 'bullet' } }), c4.ctx, { now: c4.now });
  check('hit dmg=9999（边界）→ 放行且不 clamp', rMax.ok === true && rMax.env.d.dmg === 9999, `ok=${rMax.ok} dmg=${rMax.env && rMax.env.d.dmg}`);
  const c5 = newCtx();
  const rZero = run(frame({ f: 'h', t: 'hit', d: { k: 1, targetUid: 5, dmg: 0, kind: 'bullet' } }), c5.ctx, { now: c5.now });
  check('hit dmg=0（下界外）→ 丢弃', rZero.ok === false && rZero.reason === 'dmg', `reason=${rZero.reason}`);
  const c6 = newCtx();
  const rFloat = run(frame({ f: 'h', t: 'hit', d: { k: 1, targetUid: 5, dmg: 1.5, kind: 'bullet' } }), c6.ctx, { now: c6.now });
  check('hit dmg=1.5（非整数）→ 丢弃', rFloat.ok === false, `reason=${rFloat.reason}`);
  const c7 = newCtx();
  const rKind = run(frame({ f: 'h', t: 'hit', d: { k: 1, targetUid: 5, dmg: 1, kind: 'laser' } }), c7.ctx, { now: c7.now });
  check('hit kind=laser（非白名单）→ 丢弃', rKind.ok === false && rKind.reason === 'kind', `reason=${rKind.reason}`);
  // targetId 是否被剥离（不应残留）
  const c8 = newCtx();
  const rBoth = run(frame({ f: 'h', t: 'hit', d: { k: 1, targetUid: 5, targetId: 9, dmg: 1, kind: 'bullet' } }), c8.ctx, { now: c8.now });
  check('hit 同时带 targetUid+targetId → 放行且 targetId 被剥离',
    rBoth.ok === true && !Object.prototype.hasOwnProperty.call(rBoth.env.d, 'targetId'),
    `ok=${rBoth.ok} d=${JSON.stringify(rBoth.env && rBoth.env.d)}`);
}

// ───────────────────────── 7. 危险物白名单 ─────────────────────────
group('7 危险物类型与必填参数');
{
  check('HAZARD_TYPES 恰好 4 种且为 bullet/fan/zone/beam',
    P.HAZARD_TYPES.length === 4 && ['bullet', 'fan', 'zone', 'beam'].every((t) => P.HAZARD_TYPES.includes(t)),
    JSON.stringify(P.HAZARD_TYPES));
  check('HAZARD_REQUIRED 无第 5 种类型', Object.keys(P.HAZARD_REQUIRED).length === 4,
    JSON.stringify(Object.keys(P.HAZARD_REQUIRED)));

  const FULL = {
    bullet: { type: 'bullet', x: 1, y: 1, angle: 0, speed: 100, radius: 5, dmg: 10, life: 1000 },
    fan: { type: 'fan', x: 1, y: 1, angle: 0, radius: 5, spread: 30, warn: 100, life: 1000, dmg: 10 },
    zone: { type: 'zone', x: 1, y: 1, radius: 5, warn: 100, life: 1000, dmg: 10 },
    beam: { type: 'beam', x: 1, y: 1, angle: 0, rot: 1, length: 100, life: 1000, dmg: 10 }
  };

  for (const type of Object.keys(FULL)) {
    // 完整参数 → 放行
    const c = newCtx();
    const r = run(frame({ f: 'h', t: 'ev', d: { kind: 'hazardSpawn', ...FULL[type] } }), c.ctx, { now: c.now });
    check(`hazardSpawn ${type} 参数齐全 → 放行`, r.ok === true, `ok=${r.ok} reason=${r.reason || '(无)'}`);

    // 逐个删必填字段 → 整条丢弃
    for (const key of P.HAZARD_REQUIRED[type]) {
      const d = { kind: 'hazardSpawn', ...FULL[type] };
      delete d[key];
      const cc = newCtx();
      const rr = run(frame({ f: 'h', t: 'ev', d }), cc.ctx, { now: cc.now });
      check(`hazardSpawn ${type} 缺 ${key} → 整条丢弃`, rr.ok === false && rr.reason === 'sub',
        `ok=${rr.ok} reason=${rr.reason}`);
    }
  }

  // 第 5 种类型被拒
  for (const bad of ['laser', 'missile', 'BULLET', '', null, 1]) {
    const d = { kind: 'hazardSpawn', ...FULL.bullet, type: bad };
    const c = newCtx();
    const r = run(frame({ f: 'h', t: 'ev', d }), c.ctx, { now: c.now });
    check(`hazardSpawn type=${JSON.stringify(bad)} → 被拒`, r.ok === false, `ok=${r.ok} reason=${r.reason}`);
  }

  // snap 内嵌 hazardSpawn 同样受控
  const c = newCtx();
  const r = run(frame({
    f: 'h', t: 'snap',
    d: { k: 1, tick: 1, t: 1, ents: [], ev: [{ kind: 'hazardSpawn', ...FULL.bullet, type: 'laser' }] }
  }), c.ctx, { now: c.now });
  check('snap.ev 内 hazardSpawn type=laser → 整条 snap 丢弃', r.ok === false && r.reason === 'ev',
    `ok=${r.ok} reason=${r.reason}`);
}

// ───────────────────────── 8. 10 条非法配额 ─────────────────────────
group('8 非法配额与断开');
{
  const c = newCtx();
  const bad = frame({ f: 'h', t: 'evil' });
  let reachedAt = -1;
  for (let i = 1; i <= 12; i += 1) {
    const r = run(bad, c.ctx, { now: c.now });
    if (r.ok === false && P.shouldDisconnect(c.ctx) && reachedAt < 0) reachedAt = i;
    if (i === 9) check('第 9 条非法：尚未达阈值', !P.shouldDisconnect(c.ctx), `badCount=${c.ctx.badCount}`);
  }
  check('第 10 条非法：达到断开阈值（判对端负）', reachedAt === 10 && P.shouldDisconnect(c.ctx),
    `达到阈值于第 ${reachedAt} 条，badCount=${c.ctx.badCount}`);
  check('MAX_BAD_MESSAGES === 10', P.MAX_BAD_MESSAGES === 10, String(P.MAX_BAD_MESSAGES));

  // 合法消息清零
  const c2 = newCtx();
  for (let i = 0; i < 9; i += 1) run(bad, c2.ctx, { now: c2.now });
  check('连续 9 条非法后 badCount=9', c2.ctx.badCount === 9, `badCount=${c2.ctx.badCount}`);
  const rGood = run(frame({ f: 'h', s: 100, t: 'ping', d: { ts: 1 } }), c2.ctx, { now: c2.now });
  check('第 10 条为合法消息 → 清零且不断开', rGood.ok === true && c2.ctx.badCount === 0 && !P.shouldDisconnect(c2.ctx),
    `ok=${rGood.ok} badCount=${c2.ctx.badCount}`);
}

// ───────────────────────── 9. 速率限制 ─────────────────────────
group('9 速率限制');
{
  check('RATE_LIMITS 数值符合设计',
    P.RATE_LIMITS.emote.max === 1 && P.RATE_LIMITS.emote.windowMs === 3000
    && P.RATE_LIMITS.input.max === 40 && P.RATE_LIMITS.input.windowMs === 1000
    && P.RATE_LIMITS.snap.max === 20 && P.RATE_LIMITS.snap.windowMs === 1000
    && P.RATE_LIMITS.hit.max === 60 && P.RATE_LIMITS.hit.windowMs === 1000
    && P.RATE_LIMITS.all.max === 200 && P.RATE_LIMITS.all.windowMs === 1000,
    JSON.stringify(P.RATE_LIMITS));

  /**
   * 连续发 n 条同类型合法帧，统计放行/限流丢弃数。
   * @param {string} t 类型
   * @param {function(number): object} mkD 载荷工厂
   * @param {number} n 条数
   * @returns {{pass: number, rate: number, bad: number, last: object}}
   */
  function burst(t, mkD, n) {
    const c = newCtx();
    let pass = 0;
    let rate = 0;
    let bad = 0;
    let last = null;
    for (let i = 1; i <= n; i += 1) {
      const r = run(frame({ f: 'h', t, s: i, d: mkD(i) }), c.ctx, { now: c.now });
      last = r;
      if (r.ok) pass += 1;
      else if (r.code === 'E_PVP_RATE_LIMIT') rate += 1;
      else bad += 1;
    }
    return { pass, rate, bad, last, ctx: c.ctx };
  }

  // emote 1/3s
  const em = burst('emote', () => ({ id: 1 }), 3);
  check('emote 3 条/同一窗口：放行 1、限流 2', em.pass === 1 && em.rate === 2,
    `pass=${em.pass} rate=${em.rate} bad=${em.bad}`);
  check('emote 限流丢弃不计入非法配额', em.ctx.badCount === 0, `badCount=${em.ctx.badCount}`);
  check('emote 限流结果带 drop 标记（非 fatal）', em.last.drop === true && !em.last.fatal,
    `drop=${em.last.drop} fatal=${em.last.fatal}`);
  // 推进 3s 后恢复
  em.ctx.limiter.reset();
  const c2 = newCtx();
  run(frame({ f: 'h', t: 'emote', s: 1, d: { id: 1 } }), c2.ctx, { now: c2.now });
  c2.now.advance(3001);
  const rAfter = run(frame({ f: 'h', t: 'emote', s: 2, d: { id: 2 } }), c2.ctx, { now: c2.now });
  check('emote 窗口滑过 3s 后再次放行', rAfter.ok === true, `ok=${rAfter.ok} reason=${rAfter.reason || ''}`);

  // input 40/s
  const inp = burst('input', (i) => ({ k: i, dir: 1 }), 45);
  check('input 45 条/1s：放行 40、限流 5', inp.pass === 40 && inp.rate === 5,
    `pass=${inp.pass} rate=${inp.rate} bad=${inp.bad}`);
  check('input 限流不计入非法配额', inp.ctx.badCount === 0, `badCount=${inp.ctx.badCount}`);

  // snap 20/s
  const sn = burst('snap', (i) => ({ k: i, tick: i, t: i, ents: [] }), 25);
  check('snap 25 条/1s：放行 20、限流 5', sn.pass === 20 && sn.rate === 5,
    `pass=${sn.pass} rate=${sn.rate} bad=${sn.bad}`);

  // hit 60/s
  const ht = burst('hit', (i) => ({ k: i, targetUid: 1, dmg: 1, kind: 'bullet' }), 65);
  check('hit 65 条/1s：放行 60、限流 5', ht.pass === 60 && ht.rate === 5,
    `pass=${ht.pass} rate=${ht.rate} bad=${ht.bad}`);

  // 全局 200/s：第 3 次超限即 fatal 断开
  const c3 = newCtx();
  let fatalAt = -1;
  let passCount = 0;
  let dropCount = 0;
  for (let i = 1; i <= 260; i += 1) {
    const r = run(frame({ f: 'h', t: 'ping', s: i, d: { ts: i } }), c3.ctx, { now: c3.now });
    if (r.ok) passCount += 1;
    else if (r.fatal) { fatalAt = i; break; }
    else if (r.drop) dropCount += 1;
  }
  check('全局 200/s：前 200 条放行', passCount === 200, `pass=${passCount}`);
  check('全局超限第 3 次 → fatal 断开', fatalAt === 203 && c3.ctx.limiter.overCount === 3,
    `fatalAt=${fatalAt} overCount=${c3.ctx.limiter.overCount} drop=${dropCount}`);
  check('全局限流丢弃期间 badCount 保持 0', c3.ctx.badCount === 0, `badCount=${c3.ctx.badCount}`);

  // 限流与非法配额互不干扰：先打满 emote 限流，再累计 5 条非法，最后再发一条被限流的 emote
  const c4 = newCtx();
  run(frame({ f: 'h', t: 'emote', s: 1, d: { id: 1 } }), c4.ctx, { now: c4.now }); // 合法，占掉配额
  const rLimited = run(frame({ f: 'h', t: 'emote', s: 2, d: { id: 1 } }), c4.ctx, { now: c4.now });
  check('emote 第 2 条被限流（drop）', rLimited.ok === false && rLimited.drop === true, `reason=${rLimited.reason} drop=${rLimited.drop}`);
  for (let i = 0; i < 5; i += 1) run(frame({ f: 'h', t: 'evil', s: i + 10 }), c4.ctx, { now: c4.now });
  const before = c4.ctx.badCount;
  const rLimited2 = run(frame({ f: 'h', t: 'emote', s: 50, d: { id: 1 } }), c4.ctx, { now: c4.now });
  check('限流丢弃不推进已有非法计数', rLimited2.ok === false && rLimited2.drop === true && c4.ctx.badCount === before,
    `before=${before} after=${c4.ctx.badCount} reason=${rLimited2.reason}`);
}

// ───────────────────────── 10. 其它边界 ─────────────────────────
group('10 其它边界');
{
  // 昵称规范化
  const rb = (n) => Buffer.alloc(n, 7);
  check('normalizeNick 剥离控制字符', P.normalizeNick('a\u0000b', rb) === 'ab', P.normalizeNick('a\u0000b', rb));
  check('normalizeNick 截断 12', P.normalizeNick('a'.repeat(30), rb).length === 12, P.normalizeNick('a'.repeat(30), rb).length);
  check('normalizeNick 非法回落「玩家XXXX」', /^玩家[0-9A-F]{4}$/.test(P.normalizeNick('!!!', rb)), P.normalizeNick('!!!', rb));

  // 中转地址只接受 wss
  for (const url of ['ws://x.com', 'http://x.com', 'https://x.com', 'wss://x.com', 'wss://u:p@x.com', 'wss://', 'notaurl']) {
    check(`isValidRelayUrl(${url})`, P.isValidRelayUrl(url) === (url === 'wss://x.com'), String(P.isValidRelayUrl(url)));
  }

  // 私有网段
  const priv = ['10.0.0.1', '172.16.0.1', '172.31.255.255', '192.168.1.1', '127.0.0.1'];
  const pub = ['8.8.8.8', '172.15.0.1', '172.32.0.1', '192.169.1.1', '1.1.1.1', 'example.com', '::1', '10.0.0.256'];
  for (const h of priv) check(`isPrivateAddr(${h}) === true`, P.isPrivateAddr(h) === true, String(P.isPrivateAddr(h)));
  for (const h of pub) check(`isPrivateAddr(${h}) === false`, P.isPrivateAddr(h) === false, String(P.isPrivateAddr(h)));

  // parseLanTarget 端口范围
  check('parseLanTarget 缺省端口 45731', JSON.stringify(P.parseLanTarget('192.168.1.5')) === JSON.stringify({ host: '192.168.1.5', port: 45731 }), JSON.stringify(P.parseLanTarget('192.168.1.5')));
  check('parseLanTarget 端口 1023 拒绝', P.parseLanTarget('192.168.1.5:1023') === null, JSON.stringify(P.parseLanTarget('192.168.1.5:1023')));
  check('parseLanTarget 端口 65536 拒绝', P.parseLanTarget('192.168.1.5:65536') === null, JSON.stringify(P.parseLanTarget('192.168.1.5:65536')));
  check('parseLanTarget 公网地址拒绝', P.parseLanTarget('8.8.8.8:45731') === null, JSON.stringify(P.parseLanTarget('8.8.8.8:45731')));

  // 雷霆时长越界拒绝而非 clamp
  check('thunder durationSec=30 越界 → 拒绝', P.validateParams('thunder', { durationSec: 30 }) === null, JSON.stringify(P.validateParams('thunder', { durationSec: 30 })));
  check('thunder durationSec=601 越界 → 拒绝', P.validateParams('thunder', { durationSec: 601 }) === null, JSON.stringify(P.validateParams('thunder', { durationSec: 601 })));
  const dflt = P.validateParams('thunder', {});
  check('thunder 缺省补 180s', dflt && dflt.durationSec === 180, JSON.stringify(dflt));

  // 信封剥离未声明字段
  const c = newCtx();
  const r = run(JSON.stringify({ v: 1, t: 'ping', s: 1, r: ROOM, f: 'h', d: { ts: 1 }, evil: 'x', n: 5 }), c.ctx, { now: c.now });
  check('信封剥离未声明顶层字段（不报错不计数）',
    r.ok === true && !Object.prototype.hasOwnProperty.call(r.env, 'evil') && c.ctx.badCount === 0,
    `ok=${r.ok} keys=${r.ok ? Object.keys(r.env).join(',') : ''} badCount=${c.ctx.badCount}`);

  // reconAck state 体积上限：注意 9000 字节会先撞信封 4096 上限（fatal），
  // 因此用 4000 字节以内的 state 无法触达 8192 护栏 —— 记录实际行为。
  const c2 = newCtx();
  const big = run(frame({ f: 'h', t: 'reconAck', d: { state: { pad: 'x'.repeat(9000) } } }), c2.ctx, { now: c2.now });
  check('reconAck state 9000 字节 → 被拒（先撞信封 4096 上限，fatal）',
    big.ok === false && big.fatal === true && big.reason === 'oversize',
    `ok=${big.ok} reason=${big.reason} fatal=${big.fatal} —— 8192 护栏在 Batch 0 实际不可达（信封 4096 更严）`);
  const c3 = newCtx();
  const mid = run(frame({ f: 'h', t: 'reconAck', d: { state: { pad: 'x'.repeat(3000) } } }), c3.ctx, { now: c3.now });
  check('reconAck state 3000 字节 → 放行', mid.ok === true, `ok=${mid.ok} reason=${mid.reason || ''}`);
  const c4 = newCtx();
  const nonObj = run(frame({ f: 'h', t: 'reconAck', d: { state: 'x' } }), c4.ctx, { now: c4.now });
  check('reconAck state 非对象 → 丢弃', nonObj.ok === false && nonObj.reason === 'state', `reason=${nonObj.reason}`);
}

// ───────────────────────── 输出 ─────────────────────────
const failed = results.filter((r) => !r.pass);
const byGroup = new Map();
for (const r of results) {
  if (!byGroup.has(r.group)) byGroup.set(r.group, { total: 0, fail: 0 });
  const g = byGroup.get(r.group);
  g.total += 1;
  if (!r.pass) g.fail += 1;
}

console.log('═══ QA 探针 A：协议校验边界 ═══');
for (const [g, s] of byGroup) {
  console.log(`  ${s.fail === 0 ? 'PASS' : 'FAIL'}  ${g}  (${s.total - s.fail}/${s.total})`);
}
console.log(`\n总计：${results.length}  通过：${results.length - failed.length}  失败：${failed.length}`);
if (failed.length) {
  console.log('\n─── 失败明细 ───');
  for (const f of failed) console.log(`  [${f.group}] ${f.name}\n      证据：${f.detail}`);
}
process.exitCode = failed.length ? 1 : 0;
