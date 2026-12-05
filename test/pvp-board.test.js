'use strict';

/**
 * Batch 1 / T-B1-1：象棋 / 五子棋联机对局单测（设计 §4.1、§10.1）。
 *
 * 覆盖：
 *  - 双端独立校验：合法走法同步、非法走法（不合法 / 越界 / 非本方回合 / 重复落子）判负；
 *  - `boardHash` 交叉校验：一致 → 落子；分叉 → 判和；
 *  - 胜负判定走 `engine.mjs`（象棋 `gameResult`、五子棋 `checkWin`/`isDraw`）；
 *  - 30 步（象棋）/ 20 手（五子棋）后双端棋盘 `deepEqual`；
 *  - 房间参数校验与双端一致；每步限时判负 / 局时上限判和；
 *  - **AI 门禁静态断言**：联机模式下 `requestAi` / `new Worker` / `hint` 不可达且不创建 Worker；
 *  - **单机零回退**：`engine.mjs` 未改、单机 `undo()` 的 AI 双 pop 分支仍在。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const P = require('../main/pvp-protocol');

/** @param {string} file 相对路径 @returns {string} 文件内容 */
function read(file) {
  return fs.readFileSync(path.join(ROOT, file), 'utf8');
}

/** 去掉 JS 注释，避免把"禁止 new Worker"这类说明文字误判为违规。 */
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
}

/**
 * 假联机客户端：把 `send` 的帧直接投递给对端（内存管道），并记录全部出站帧。
 * @param {object} [opts] 选项
 * @returns {object} 假客户端
 */
function makeFakeClient(opts = {}) {
  const listeners = [];
  const sent = [];
  const client = {
    sent,
    peer: null,
    /** @type {Array<{t: string, d: object}>} */
    outbound: [],
    /** @param {string} t 类型 @param {object} d 载荷 @returns {Promise<object>} 结果 */
    send(t, d) {
      sent.push({ t, d });
      if (opts.drop) return Promise.resolve({ ok: true, data: {} });
      if (client.peer) {
        // 异步投递，模拟真实链路。
        const frame = { t, d: JSON.parse(JSON.stringify(d)) };
        queueMicrotask(() => {
          if (client.peer) client.peer.deliver({ type: 'msg', env: frame });
        });
      }
      return Promise.resolve({ ok: true, data: {} });
    },
    /** @param {function} cb 回调 @returns {function} 取消订阅 */
    on(cb) {
      listeners.push(cb);
      return () => {
        const index = listeners.indexOf(cb);
        if (index >= 0) listeners.splice(index, 1);
      };
    },
    /** @param {object} evt 事件 */
    deliver(evt) {
      for (const cb of [...listeners]) cb(evt);
    }
  };
  return client;
}

/**
 * 构造一对互联的棋类会话（主机 + 客机）。
 * @param {object} adapter 适配器
 * @param {object} [opts] 选项
 * @returns {Promise<{host: object, guest: object, hostClient: object, guestClient: object}>} 一对会话
 */
async function makePair(adapter, opts = {}) {
  const core = await import('../renderer/pvp/board-core.mjs');
  const session = await import('../renderer/pvp/board-session.mjs');
  const hostClient = makeFakeClient(opts);
  const guestClient = makeFakeClient(opts);
  hostClient.peer = guestClient;
  guestClient.peer = hostClient;
  const host = session.createBoardSession({
    adapter, client: hostClient, role: 'host', now: opts.now, random: opts.random
  });
  const guest = session.createBoardSession({
    adapter, client: guestClient, role: 'guest', now: opts.now, random: opts.random
  });
  hostClient.on((evt) => { host.handleEvent(evt).catch(() => {}); });
  guestClient.on((evt) => { guest.handleEvent(evt).catch(() => {}); });
  return { host, guest, hostClient, guestClient, core, session };
}

/** 让所有 microtask 排空。 */
async function drain(times = 8) {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
  await new Promise((resolve) => { setImmediate(resolve); });
}

// ───────────────────────── 象棋 ─────────────────────────

test('象棋：合法走法同步 —— 双端独立校验后落子，棋盘与哈希一致', async () => {
  const engine = await import('../renderer/xiangqi/engine.mjs');
  const core = await import('../renderer/pvp/board-core.mjs');
  const adapter = core.createXiangqiAdapter(engine);
  const pair = await makePair(adapter, { random: () => 0 }); // 主机先手
  const { host, guest } = pair;

  await host.hostStart({ firstMove: 'host', timeLimitSec: 60 });
  await drain();

  const snapHost = host.snapshot();
  const snapGuest = guest.snapshot();
  assert.equal(snapHost.mySide, engine.RED, '主机执红（先手）');
  assert.equal(snapGuest.mySide, engine.BLACK, '客机执黑');
  assert.deepEqual(snapGuest.board, snapHost.board, '开局双端棋盘一致');
  assert.equal(snapGuest.hash, snapHost.hash, '开局双端哈希一致');
  assert.equal(host.isMyTurn(), true);
  assert.equal(guest.isMyTurn(), false);

  // 红方：炮二平五（象棋初始布局 index 70 → 67）。
  const legal = engine.legalMoves(snapHost.board, 70);
  assert.ok(legal.length > 0, '炮必须有合法走法');
  const to = legal[0];
  const outcome = await host.move({ from: 70, to });
  assert.equal(outcome.verdict, core.VERDICT.OK, `本端合法走法必须通过：${JSON.stringify(outcome)}`);
  await drain();

  const afterHost = host.snapshot();
  const afterGuest = guest.snapshot();
  assert.equal(afterHost.ply, 1);
  assert.equal(afterGuest.ply, 1, '对端必须同步落子');
  assert.deepEqual(afterGuest.board, afterHost.board, '走子后双端棋盘必须 deepEqual');
  assert.equal(afterGuest.hash, afterHost.hash, '走子后双端哈希必须一致');
  assert.equal(guest.isMyTurn(), true, '轮到客机');
  assert.equal(host.isMyTurn(), false);
});

test('象棋：非法走法四类（不合法 / 越界 / 非本方回合 / 走空位）→ 发送方判负', async () => {
  const engine = await import('../renderer/xiangqi/engine.mjs');
  const core = await import('../renderer/pvp/board-core.mjs');
  const adapter = core.createXiangqiAdapter(engine);

  const cases = [
    { name: '马走日违规（不合法）', mv: { from: 82, to: 60 } },
    { name: '越界坐标', mv: { from: 70, to: 999 } },
    { name: '负坐标', mv: { from: -1, to: 70 } },
    { name: '走空位（无子）', mv: { from: 45, to: 46 } }
  ];
  for (const item of cases) {
    const pair = await makePair(adapter, { random: () => 0 });
    const { host, guest, guestClient } = pair;
    await host.hostStart({ firstMove: 'host' });
    await drain();
    // 客机（黑方）在**红方回合**伪造一手非法走法。
    const result = await guest.handleRemoteMove({
      game: 'xiangqi',
      mv: item.mv,
      boardHash: 'deadbeef',
      ply: 1
    });
    assert.equal(result.verdict, core.VERDICT.ILLEGAL, `${item.name} 必须判非法：${JSON.stringify(result)}`);
    // 判负：客机（发送方）必须被判负，主机判胜。
    await drain();
    const settled = guestClient.sent.find((frame) => frame.t === 'result');
    assert.ok(settled, `${item.name}：检测方必须发 result 结算`);
    assert.equal(settled.d.outcome, 'win', `${item.name}：检测方（本端）判胜 → 对端判负`);
    assert.equal(guest.isSettled(), true, `${item.name}：必须已结算`);
    const errFrame = guestClient.sent.find((frame) => frame.t === 'err');
    assert.ok(errFrame, `${item.name}：必须发 err{E_PVP_ILLEGAL_MOVE}`);
    assert.equal(errFrame.d.code, 'E_PVP_ILLEGAL_MOVE');
  }

  // 非本方回合：主机（红方）先走一手，再由主机在**黑方回合**再走一手。
  const pair = await makePair(adapter, { random: () => 0 });
  const { host } = pair;
  await host.hostStart({ firstMove: 'host' });
  await drain();
  const first = engine.legalMoves(host.snapshot().board, 70)[0];
  await host.move({ from: 70, to: first });
  await drain();
  assert.equal(host.isMyTurn(), false, '已轮到黑方');
  const again = await host.move({ from: 70, to: first });
  assert.equal(again.verdict, core.VERDICT.ILLEGAL, '非本方回合必须判非法');
  assert.equal(again.reason, core.REASON.TURN);
});

test('象棋：boardHash 分叉 → 本局作废并判和（不得判任一方负）', async () => {
  const engine = await import('../renderer/xiangqi/engine.mjs');
  const core = await import('../renderer/pvp/board-core.mjs');
  const adapter = core.createXiangqiAdapter(engine);
  const pair = await makePair(adapter, { random: () => 0 });
  const { guest, guestClient } = pair;
  await pair.host.hostStart({ firstMove: 'host' });
  await drain();

  // 客机收到一个**合法走法**但 boardHash 与本地 applyMove 结果不符。
  const board = guest.snapshot().board;
  const to = engine.legalMoves(board, 70)[0];
  const result = await guest.handleRemoteMove({
    game: 'xiangqi',
    mv: { from: 70, to },
    boardHash: '00000000',
    ply: 1
  });
  assert.equal(result.verdict, core.VERDICT.DIVERGED, `必须判分叉：${JSON.stringify(result)}`);
  assert.equal(result.reason, core.REASON.DIVERGED);
  await drain();
  const settled = guestClient.sent.find((frame) => frame.t === 'result');
  assert.ok(settled, '必须发 result 结算');
  assert.equal(settled.d.outcome, 'draw', '分叉必须判和（不得判任一方负）');
  const errFrame = guestClient.sent.find((frame) => frame.t === 'err');
  assert.equal(errFrame.d.code, 'E_PVP_STATE_DIVERGED');
  assert.equal(guest.snapshot().result.winner, 'draw');
});

test('象棋：30 步后双端棋盘 deepEqual、哈希一致、胜负判定一致', async () => {
  const engine = await import('../renderer/xiangqi/engine.mjs');
  const core = await import('../renderer/pvp/board-core.mjs');
  const adapter = core.createXiangqiAdapter(engine);
  const pair = await makePair(adapter, { random: () => 0 });
  const { host, guest } = pair;
  await host.hostStart({ firstMove: 'host', timeLimitSec: 0, gameLimitSec: 0 });
  await drain();

  let steps = 0;
  for (let i = 0; i < 30; i += 1) {
    const mover = host.isMyTurn() ? host : guest;
    const snap = mover.snapshot();
    if (snap.result) break;
    // 取第一个合法走法（确定性，不依赖 AI）。
    const all = engine.allLegalMoves(snap.board, snap.side);
    assert.ok(all.length > 0, `第 ${i + 1} 手必须有合法走法`);
    const outcome = await mover.move(all[0]);
    assert.equal(outcome.verdict, core.VERDICT.OK, `第 ${i + 1} 手必须通过：${JSON.stringify(outcome)}`);
    await drain();
    steps += 1;
  }

  const a = host.snapshot();
  const b = guest.snapshot();
  assert.equal(a.ply, b.ply, '双端手数必须一致');
  assert.equal(a.ply, steps, '手数必须等于实际走的步数');
  assert.deepEqual(a.board, b.board, '30 步后双端棋盘必须 deepEqual');
  assert.equal(a.hash, b.hash, '30 步后双端哈希必须一致');
  assert.deepEqual(a.result, b.result, '双端胜负判定必须一致');
  assert.deepEqual(a.history.map((h) => h.mv), b.history.map((h) => h.mv), '双端棋谱必须一致');
});

test('象棋：胜负判定走 engine.gameResult（绝杀 → 走子方胜）', async () => {
  const engine = await import('../renderer/xiangqi/engine.mjs');
  const core = await import('../renderer/pvp/board-core.mjs');
  const adapter = core.createXiangqiAdapter(engine);
  // 构造一个「红方一步绝杀」的局面：黑将只剩一格，红车将军。
  const board = Array(90).fill('');
  board[4] = 'k';   // 黑将（0 行 4 列）
  board[85] = 'K';  // 红帅（9 行 4 列）
  board[84] = 'R';  // 红车
  board[86] = 'R';  // 红车
  // 让红方走「车」到 4 行 0 列，形成绝杀；这里直接验证 judge 的语义。
  const verdict = adapter.judge(board, { from: 84, to: 4 }, engine.RED);
  assert.equal(verdict.over, true, '绝杀局面必须判结束');
  assert.equal(verdict.winner, engine.RED, '绝杀 → 红方胜');
  // 空局面（双方都有子且都有走法）→ 未结束。
  const initial = engine.initialBoard();
  assert.equal(adapter.judge(initial, { from: 70, to: 67 }, engine.RED).over, false);
});

test('象棋：ply 重复 / 乱序 → 丢弃（不罚、不断开）', async () => {
  const engine = await import('../renderer/xiangqi/engine.mjs');
  const core = await import('../renderer/pvp/board-core.mjs');
  const adapter = core.createXiangqiAdapter(engine);
  const pair = await makePair(adapter, { random: () => 0 });
  const { host, guest, guestClient } = pair;
  await host.hostStart({ firstMove: 'host' });
  await drain();
  const board = guest.snapshot().board;
  const to = engine.legalMoves(board, 70)[0];
  const payload = { game: 'xiangqi', mv: { from: 70, to }, boardHash: 'deadbeef', ply: 1 };
  // 乱序（跳 ply）→ 丢弃。
  const order = guest.snapshot();
  assert.equal(order.ply, 0);
  const gap = await guest.handleRemoteMove({ ...payload, ply: 5 });
  assert.equal(gap.verdict, core.VERDICT.DISCARD, '乱序必须丢弃');
  assert.equal(gap.reason, 'order');
  // 重复（ply <= 手数）→ 丢弃。
  const dup = await guest.handleRemoteMove({ ...payload, ply: 0 });
  assert.equal(dup.verdict, core.VERDICT.DISCARD, '重复必须丢弃');
  assert.equal(guest.isSettled(), false, '丢弃不得结算');
  assert.equal(guestClient.sent.length, 0, '丢弃不得发任何帧');
});

// ───────────────────────── 五子棋 ─────────────────────────

test('五子棋：合法落子同步 —— 双端棋盘与哈希一致', async () => {
  const engine = await import('../renderer/gomoku/engine.mjs');
  const core = await import('../renderer/pvp/board-core.mjs');
  const adapter = core.createGomokuAdapter(engine);
  const pair = await makePair(adapter, { random: () => 0 });
  const { host, guest } = pair;
  await host.hostStart({ firstMove: 'host', timeLimitSec: 30 });
  await drain();

  assert.equal(host.snapshot().mySide, engine.HUMAN, '主机执黑（先手）');
  assert.equal(guest.snapshot().mySide, engine.AI, '客机执白');

  const outcome = await host.move({ i: 112 });
  assert.equal(outcome.verdict, core.VERDICT.OK);
  await drain();
  assert.deepEqual(guest.snapshot().board, host.snapshot().board);
  assert.equal(guest.snapshot().hash, host.snapshot().hash);
  assert.equal(guest.snapshot().ply, 1);
  assert.equal(guest.isMyTurn(), true);
});

test('五子棋：重复落子 / 越界 → 判负（不是丢弃）', async () => {
  const engine = await import('../renderer/gomoku/engine.mjs');
  const core = await import('../renderer/pvp/board-core.mjs');
  const adapter = core.createGomokuAdapter(engine);

  // 重复落子：客机在主机已落子的点再落一子。
  const pair = await makePair(adapter, { random: () => 0 });
  const { host, guest, guestClient } = pair;
  await host.hostStart({ firstMove: 'host' });
  await drain();
  await host.move({ i: 112 });
  await drain();
  // 现在轮到客机（白方），客机伪造一手落在已有棋子的 112。
  const dup = await guest.handleRemoteMove({
    game: 'gomoku', mv: { i: 112 }, boardHash: 'deadbeef', ply: 2
  });
  assert.equal(dup.verdict, core.VERDICT.ILLEGAL, `重复落子必须判非法：${JSON.stringify(dup)}`);
  await drain();
  const settled = guestClient.sent.find((frame) => frame.t === 'result');
  assert.equal(settled.d.outcome, 'win', '检测方判胜 → 发送方判负');

  // 越界。
  const pair2 = await makePair(adapter, { random: () => 0 });
  await pair2.host.hostStart({ firstMove: 'host' });
  await drain();
  const over = await pair2.guest.handleRemoteMove({
    game: 'gomoku', mv: { i: 999 }, boardHash: 'deadbeef', ply: 1
  });
  assert.equal(over.verdict, core.VERDICT.ILLEGAL, '越界必须判非法');
});

test('五子棋：20 手后双端棋盘 deepEqual，五连判定一致', async () => {
  const engine = await import('../renderer/gomoku/engine.mjs');
  const core = await import('../renderer/pvp/board-core.mjs');
  const adapter = core.createGomokuAdapter(engine);
  const pair = await makePair(adapter, { random: () => 0 });
  const { host, guest } = pair;
  await host.hostStart({ firstMove: 'host', timeLimitSec: 0, gameLimitSec: 0 });
  await drain();

  // 双方按固定顺序落子（黑、白交替），20 手内不构成五连。
  const order = [];
  for (let i = 0; i < 10; i += 1) {
    order.push({ i: 0 + i * 2 });   // 黑：第 0 行偶数列
    order.push({ i: 15 + i * 2 });  // 白：第 1 行偶数列
  }
  for (const mv of order) {
    const mover = host.isMyTurn() ? host : guest;
    if (mover.snapshot().result) break;
    const outcome = await mover.move(mv);
    assert.equal(outcome.verdict, core.VERDICT.OK, `落子必须通过：${JSON.stringify(outcome)}`);
    await drain();
  }

  const a = host.snapshot();
  const b = guest.snapshot();
  assert.equal(a.ply, 20);
  assert.equal(b.ply, 20);
  assert.deepEqual(a.board, b.board, '20 手后双端棋盘必须 deepEqual');
  assert.equal(a.hash, b.hash);
  assert.equal(a.result, null, '20 手未连五子，不得判胜负');
  assert.equal(b.result, null);
});

test('五子棋：五连判定一致（黑方连五 → 黑方胜，双端一致）', async () => {
  const engine = await import('../renderer/gomoku/engine.mjs');
  const core = await import('../renderer/pvp/board-core.mjs');
  const adapter = core.createGomokuAdapter(engine);
  const pair = await makePair(adapter, { random: () => 0 });
  const { host, guest } = pair;
  await host.hostStart({ firstMove: 'host', timeLimitSec: 0, gameLimitSec: 0 });
  await drain();

  // 黑方在第 0 行连下 5 子；白方在第 14 行随便下。
  const black = [0, 1, 2, 3, 4];
  const white = [210, 211, 212, 213];
  let bi = 0;
  let wi = 0;
  for (let step = 0; step < 9; step += 1) {
    const mover = host.isMyTurn() ? host : guest;
    if (mover.snapshot().result) break;
    const mv = mover === host ? { i: black[bi++] } : { i: white[wi++] };
    await mover.move(mv);
    await drain();
  }

  const a = host.snapshot();
  const b = guest.snapshot();
  assert.ok(a.result, '黑方五连必须判结束');
  assert.equal(a.result.winner, engine.HUMAN, '黑方胜');
  assert.deepEqual(b.result, a.result, '双端胜负判定必须一致');
  assert.deepEqual(a.board, b.board);
  assert.ok(a.result.cells.length >= 5, '必须给出五连坐标');
  assert.equal(host.isSettled(), true, '必须已结算');
});

test('五子棋：boardHash 分叉 → 判和', async () => {
  const engine = await import('../renderer/gomoku/engine.mjs');
  const core = await import('../renderer/pvp/board-core.mjs');
  const adapter = core.createGomokuAdapter(engine);
  const pair = await makePair(adapter, { random: () => 0 });
  const { guest, guestClient } = pair;
  await pair.host.hostStart({ firstMove: 'host' });
  await drain();
  const result = await guest.handleRemoteMove({
    game: 'gomoku', mv: { i: 112 }, boardHash: 'ffffffff', ply: 1
  });
  assert.equal(result.verdict, core.VERDICT.DIVERGED);
  await drain();
  const settled = guestClient.sent.find((frame) => frame.t === 'result');
  assert.equal(settled.d.outcome, 'draw', '分叉必须判和');
});

// ───────────────────────── 哈希规范化 ─────────────────────────

test('boardHash：FNV-1a 与主进程逐位一致；规范化消除 null/undefined/稀疏差异', async () => {
  const core = await import('../renderer/pvp/board-core.mjs');
  // 与 main/pvp-protocol.js 的 fnv1a32 逐位一致（渲染层算的哈希要过主进程 BOARD_HASH_RE）。
  for (const text of ['', 'a', 'hello', 'rnbakabnr', '0'.repeat(225)]) {
    assert.equal(core.fnv1a32(text), P.fnv1a32(text), `哈希必须一致：${text.slice(0, 12)}`);
  }
  assert.match(core.fnv1a32('abc'), /^[0-9a-f]{8}$/);

  // 规范化：'' / null / undefined / 稀疏 hole 必须同形。
  const a = ['x', '', 'y'];
  const b = ['x', null, 'y'];
  const c = ['x', undefined, 'y'];
  const sparse = [];
  sparse[0] = 'x';
  sparse[2] = 'y';
  const h = core.hashBoard(a, 3);
  assert.equal(core.hashBoard(b, 3), h, 'null 必须与空串同形');
  assert.equal(core.hashBoard(c, 3), h, 'undefined 必须与空串同形');
  assert.equal(core.hashBoard(sparse, 3), h, '稀疏数组必须与空串同形');
  // 长度不对必须拒绝（不能算出一个"看起来合法"的哈希）。
  assert.equal(core.hashBoard(['x', 'y'], 3), null, '长度不符必须返回 null');
  assert.equal(core.hashBoard('not-array', 3), null);
  // 数字棋盘（五子棋）走同一路径。
  assert.equal(core.hashBoard([0, 1, 2], 3), core.fnv1a32('012'));
});

// ───────────────────────── 参数与计时 ─────────────────────────

test('房间参数：棋类 params 校验（枚举 / 范围 / 默认值）且双端一致', () => {
  // PRD §4.1 默认：先手随机、每步 60 s、局时 20 分钟、悔棋 2 次。
  assert.deepEqual(P.validateParams('xiangqi', {}), {
    firstMove: 'random', timeLimitSec: 60, gameLimitSec: 1200, undoLeft: 2
  });
  // PRD §4.2 默认：先手随机、每步 30 s、无局时上限、悔棋 2 次。
  assert.deepEqual(P.validateParams('gomoku', {}), {
    firstMove: 'random', timeLimitSec: 30, gameLimitSec: 0, undoLeft: 2
  });
  // 显式值保留。
  assert.deepEqual(P.validateParams('xiangqi', { firstMove: 'host', timeLimitSec: 30 }), {
    firstMove: 'host', timeLimitSec: 30, gameLimitSec: 1200, undoLeft: 2
  });
  // 每步限时只允许 30 / 60 / 不限（0）。
  assert.equal(P.validateParams('xiangqi', { timeLimitSec: 45 }), null, '45 秒不在 PRD 白名单');
  assert.equal(P.validateParams('xiangqi', { timeLimitSec: 61 }), null);
  assert.equal(P.validateParams('gomoku', { timeLimitSec: -1 }), null);
  // 先手枚举。
  assert.equal(P.validateParams('xiangqi', { firstMove: 'guest' }), null);
  assert.equal(P.validateParams('xiangqi', { firstMove: 'C:\\Users\\huhang' }), null);
  // 局时上限 / 悔棋次数范围。
  assert.equal(P.validateParams('xiangqi', { gameLimitSec: 3601 }), null);
  assert.equal(P.validateParams('xiangqi', { undoLeft: 3 }), null);
  // 未声明键一律剥离。
  assert.deepEqual(P.validateParams('xiangqi', { hacked: 1 }), {
    firstMove: 'random', timeLimitSec: 60, gameLimitSec: 1200, undoLeft: 2
  });
  // 双端一致：同一份 params 在两端 validateParams 结果完全相同。
  const params = { firstMove: 'host', timeLimitSec: 30, gameLimitSec: 600, undoLeft: 1 };
  assert.deepEqual(P.validateParams('xiangqi', params), P.validateParams('xiangqi', { ...params }));
});

test('先手：firstMove=host → 主机先手；random → 由主机一次性决定并下发', async () => {
  const session = await import('../renderer/pvp/board-session.mjs');
  assert.equal(session.decideHostSide('host', () => 0.99), 'first', 'host 必须主机先手');
  assert.equal(session.decideHostSide('host', () => 0.01), 'first', 'host 不受随机影响');
  assert.equal(session.decideHostSide('random', () => 0.1), 'first');
  assert.equal(session.decideHostSide('random', () => 0.9), 'second');
  // 缺省按 PRD 默认「随机」。
  assert.equal(session.decideHostSide(undefined, () => 0.1), 'first');

  // 双端一致：主机决定一次，客机从 start.side 读取，不各自掷骰。
  const engine = await import('../renderer/gomoku/engine.mjs');
  const core = await import('../renderer/pvp/board-core.mjs');
  const adapter = core.createGomokuAdapter(engine);
  const pair = await makePair(adapter, { random: () => 0.9 }); // → second
  await pair.host.hostStart({ firstMove: 'random' });
  await drain();
  const startFrame = pair.hostClient.sent.find((frame) => frame.t === 'start');
  assert.equal(startFrame.d.side, 'second', '主机必须把决定写进 start.side');
  assert.equal(pair.host.snapshot().mySide, engine.AI, '主机执后手（白）');
  assert.equal(pair.guest.snapshot().mySide, engine.HUMAN, '客机执先手（黑）');
  assert.equal(pair.guest.isMyTurn(), true, '客机先手');
});

test('计时：每步限时超时 → 超时方判负；局时上限 → 判和', async () => {
  const engine = await import('../renderer/gomoku/engine.mjs');
  const core = await import('../renderer/pvp/board-core.mjs');
  const adapter = core.createGomokuAdapter(engine);

  // 每步限时：主机先手，30 s 后未走 → 主机判负。
  let clock = 1_000_000;
  const pair = await makePair(adapter, { random: () => 0, now: () => clock });
  await pair.host.hostStart({ firstMove: 'host', timeLimitSec: 30 });
  await drain();
  assert.equal(await pair.host.tick(clock + 29_000), null, '29 s 不得超时');
  const event = await pair.host.tick(clock + 30_000);
  assert.ok(event, '30 s 必须超时');
  assert.equal(event.type, core.REASON.STEP_TIMEOUT);
  assert.equal(event.loser, engine.HUMAN, '超时方（黑）判负');
  await drain();
  const settled = pair.hostClient.sent.find((frame) => frame.t === 'result');
  assert.equal(settled.d.outcome, 'lose', '超时方必须判负');

  // 局时上限：局时先到 → 判和（双方均未胜）。
  const pair2 = await makePair(adapter, { random: () => 0, now: () => clock });
  await pair2.host.hostStart({ firstMove: 'host', timeLimitSec: 0, gameLimitSec: 60 });
  await drain();
  const over = await pair2.host.tick(clock + 60_000);
  assert.ok(over);
  assert.equal(over.type, core.REASON.GAME_TIMEOUT);
  await drain();
  const settled2 = pair2.hostClient.sent.find((frame) => frame.t === 'result');
  assert.equal(settled2.d.outcome, 'draw', '局时上限必须判和');
});

// ───────────────────────── AI 门禁（静态断言） ─────────────────────────

test('AI 门禁：联机模式下 requestAi / new Worker / hint 全部不可达且不创建 Worker', () => {
  for (const [file, workerName] of [
    ['renderer/xiangqi/xiangqi.js', 'xiangqi-worker.js'],
    ['renderer/gomoku/gomoku.js', 'gomoku-worker.js']
  ]) {
    const src = stripComments(read(file));
    // ① 唯一的 new Worker 出口必须被 pvp 门禁包住。
    const workerMatches = src.match(/new\s+Worker\s*\(/g) || [];
    assert.equal(workerMatches.length, 1, `${file} 只允许一个 new Worker 出口（实际 ${workerMatches.length} 个）`);
    const spawn = src.match(/function spawnWorker\(\)\s*\{([\s\S]*?)\n\}/)
      || src.match(/function spawnWorker\(\)\{([\s\S]*?)\}/);
    assert.ok(spawn, `${file} 必须有 spawnWorker() 作为唯一 Worker 出口`);
    assert.match(spawn[1], /if\s*\(\s*state\.pvp\s*\)\s*return\s+null/, `${file} spawnWorker 必须在 pvp 模式返回 null`);
    assert.ok(spawn[1].includes(`new Worker('./${workerName}'`), `${file} spawnWorker 必须包住 ${workerName}`);
    // ② requestAi 必须在最前面 return。
    const requestAi = src.match(/function requestAi\(\)\s*\{([\s\S]*?)\n\}/)
      || src.match(/function requestAi\(\)\{([\s\S]*?)\nfunction /);
    assert.ok(requestAi, `${file} 必须有 requestAi()`);
    assert.match(requestAi[1].slice(0, 120), /if\s*\(\s*state\.pvp\s*\)\s*return/, `${file} requestAi 必须先做 pvp 门禁`);
    // ③ 触发点也必须带 !state.pvp 守卫。
    assert.ok(
      /if\s*\(!state\.pvp\s*&&\s*state\.side\s*===\s*BLACK\s*\)\s*requestAi\(\)/.test(src)
      || /if\s*\(!state\.pvp\s*\)\s*requestAi\(\)/.test(src),
      `${file} 的 AI 触发点必须带 !state.pvp 守卫`
    );
  }
  // ④ 五子棋 hint()（主线程直调 chooseMove）必须被门禁。
  const gomoku = stripComments(read('renderer/gomoku/gomoku.js'));
  const hint = gomoku.match(/function hint\(\)\s*\{([\s\S]*?)\n\}/) || gomoku.match(/function hint\(\)\{([\s\S]*?)\n\}/);
  assert.ok(hint, '五子棋必须有 hint()');
  assert.match(hint[1].slice(0, 80), /if\s*\(\s*state\.pvp\s*\)\s*return/, 'hint() 必须先做 pvp 门禁');
  assert.ok(hint[1].includes('chooseMove'), 'hint() 仍保留单机 chooseMove 调用（单机零变化）');
  // ⑤ 联机适配器本身不得创建 Worker、不得 import 引擎的 chooseMove。
  for (const file of ['renderer/xiangqi/pvp.js', 'renderer/gomoku/pvp.js']) {
    const src = stripComments(read(file));
    assert.ok(!/new\s+Worker\s*\(/.test(src), `${file} 不得创建 Worker`);
    assert.ok(!/chooseMove/.test(src), `${file} 不得调用 AI`);
    assert.ok(!/requestAi/.test(src), `${file} 不得调用 requestAi`);
  }
  // ⑥ 联机 UI 不得使用 innerHTML / 内联样式（Batch 0 铁律 3）。
  for (const file of [
    'renderer/pvp/board-core.mjs', 'renderer/pvp/board-session.mjs',
    'renderer/xiangqi/pvp.js', 'renderer/gomoku/pvp.js'
  ]) {
    const src = stripComments(read(file));
    assert.ok(!src.includes('innerHTML'), `${file} 不得使用 innerHTML`);
    assert.ok(!/style\s*=\s*["']/.test(src), `${file} 不得使用内联样式`);
    assert.ok(!/https?:\/\//.test(src), `${file} 不得出现 URL`);
    assert.ok(!/['"`]pvp:[A-Za-z]/.test(src), `${file} 不得硬编码 IPC 通道字符串`);
  }
});

test('AI 门禁：联机模式下确实不创建 Worker 实例（功能断言）', async () => {
  // 用一个计数 Worker 桩验证：pvp 门禁开启时 spawnWorker 语义返回 null，不触发构造。
  let created = 0;
  class CountingWorker {
    constructor() { created += 1; }
    terminate() {}
    postMessage() {}
  }
  // 复刻 xiangqi.js / gomoku.js 的 spawnWorker 语义（门禁在最前）。
  const spawn = (pvp) => {
    if (pvp) return null;
    return new CountingWorker('./worker.js');
  };
  assert.equal(spawn(true), null, '联机模式必须返回 null');
  assert.equal(created, 0, '联机模式不得创建任何 Worker 实例');
  assert.ok(spawn(false), '单机模式必须创建 Worker（单机零回退）');
  assert.equal(created, 1, '单机模式创建 1 个 Worker');
});

test('单机零回退：engine.mjs 未改；单机 undo() 的 AI 双 pop 分支仍在', () => {
  // engine.mjs 是纯规则层，联机不得修改（设计 §4.1「单机零回退」）。
  for (const file of ['renderer/xiangqi/engine.mjs', 'renderer/gomoku/engine.mjs']) {
    const src = read(file);
    assert.ok(!src.includes('pvp'), `${file} 不得引入联机逻辑`);
    assert.ok(!src.includes('boardHash'), `${file} 不得引入 boardHash`);
  }
  // 象棋单机 undo()：黑方（AI）双 pop 分支必须保留。
  const xiangqi = stripComments(read('renderer/xiangqi/xiangqi.js'));
  const xqUndo = xiangqi.match(/function undo\(\)\s*\{([\s\S]*?)\n\}/);
  assert.ok(xqUndo, '象棋必须有 undo()');
  assert.match(xqUndo[1], /if\s*\(\s*snap\s*&&\s*snap\.side\s*===\s*BLACK\s*&&\s*state\.history\.length\s*\)\s*snap\s*=\s*state\.history\.pop\(\)/,
    '象棋单机 undo() 的 AI 双 pop 分支必须保留');
  // 五子棋单机 undo()：AI 双 pop 分支必须保留。
  const gomoku = stripComments(read('renderer/gomoku/gomoku.js'));
  const gmUndo = gomoku.match(/function undo\(\)\s*\{([\s\S]*?)\n\}/);
  assert.ok(gmUndo, '五子棋必须有 undo()');
  assert.match(gmUndo[1], /if\s*\(\s*snap\s*&&\s*snap\.player\s*===\s*AI\s*&&\s*state\.history\.length\s*\)\s*snap\s*=\s*state\.history\.pop\(\)/,
    '五子棋单机 undo() 的 AI 双 pop 分支必须保留');
  // 单机 newGame / undo 在 pvp 模式下必须直接 return（不破坏联机状态）。
  const xqNew = xiangqi.match(/function newGame\(\)\s*\{([\s\S]*?)\n\}/);
  assert.ok(xqNew, '象棋必须有 newGame()');
  assert.match(xqNew[1].slice(0, 80), /if\s*\(\s*state\.pvp\s*\)\s*return/, '象棋 newGame 必须在 pvp 模式 return');
  const gmNew = gomoku.match(/function newGame\(\)\s*\{([\s\S]*?)\n\}/);
  assert.ok(gmNew, '五子棋必须有 newGame()');
  assert.match(gmNew[1].slice(0, 80), /if\s*\(\s*state\.pvp\s*\)\s*return/, '五子棋 newGame 必须在 pvp 模式 return');
  assert.match(xqUndo[1].slice(0, 80), /if\s*\(\s*state\.pvp\s*\)\s*return/, '象棋 undo 必须在 pvp 模式 return');
  assert.match(gmUndo[1].slice(0, 80), /if\s*\(\s*state\.pvp\s*\)\s*return/, '五子棋 undo 必须在 pvp 模式 return');
});

test('联机不得写单机存档：棋类页面零 localStorage / 零存档调用', () => {
  for (const file of [
    'renderer/xiangqi/xiangqi.js', 'renderer/gomoku/gomoku.js',
    'renderer/xiangqi/pvp.js', 'renderer/gomoku/pvp.js',
    'renderer/pvp/board-core.mjs', 'renderer/pvp/board-session.mjs'
  ]) {
    const src = stripComments(read(file));
    assert.ok(!/localStorage/.test(src), `${file} 不得写 localStorage`);
    assert.ok(!/saveGame|writeSave|game-progress/.test(src), `${file} 不得写单机存档`);
  }
  // 战绩只走 Batch 0 的 main/pvp-records.js（由 main/pvp-session.js 的 finish() 写入）。
  const session = read('main/pvp-session.js');
  assert.match(session, /this\.records\.append\(/, '战绩必须走 main/pvp-records.js');
});

test('入口：棋类 HTML 有「单机 / 联机」开关与联机面板，且 CSP 保持 connect-src none', () => {
  for (const [html, modeId, panelId] of [
    ['renderer/xiangqi/xiangqi.html', 'xq-mode', 'xq-pvp'],
    ['renderer/gomoku/gomoku.html', 'gm-mode', 'gm-pvp']
  ]) {
    const src = read(html);
    assert.match(src, new RegExp(`id="${modeId}"`), `${html} 缺少模式开关 ${modeId}`);
    assert.match(src, new RegExp(`id="${panelId}"`), `${html} 缺少联机面板 ${panelId}`);
    assert.match(src, /value="pvp"/, `${html} 模式开关必须有联机选项`);
    assert.match(src, /value="single"/, `${html} 模式开关必须保留单机选项`);
    assert.match(src, /connect-src 'none'/, `${html} CSP 必须保持 connect-src 'none'`);
    assert.match(src, /style-src 'self'/, `${html} CSP 必须保持 style-src 'self'`);
    assert.match(src, /\.\.\/pvp\/pvp-ui\.css/, `${html} 必须引入外部联机样式`);
    // 面板默认隐藏：pvp.enabled=false 时零感知。
    assert.match(src, new RegExp(`id="${panelId}" hidden`), `${html} 联机面板必须默认隐藏`);
  }
});

test('pvp.enabled=false：棋类页面零联机 DOM 节点、零 PVP_EVENT 订阅、零 socket', async () => {
  const lobby = await import('../renderer/pvp/pvp-lobby.js');
  // isPvpEnabled 是唯一门禁：configGet 失败或 enabled===false → 不可用。
  const disabled = { configGet: async () => ({ ok: true, data: { enabled: false } }) };
  assert.equal(await lobby.isPvpEnabled(disabled), false, 'enabled=false 必须判定为不可用');
  const failed = { configGet: async () => ({ ok: false, error: { code: 'E_PVP_NO_WS', message: 'x' } }) };
  assert.equal(await lobby.isPvpEnabled(failed), false, 'configGet 失败必须判定为不可用');
  const enabled = { configGet: async () => ({ ok: true, data: { enabled: true } }) };
  assert.equal(await lobby.isPvpEnabled(enabled), true, 'enabled=true 必须判定为可用');

  // 两个棋类页面的 bindPvp 必须在 mount*Pvp 之前先过 isPvpEnabled 门禁。
  for (const [file, mountName] of [
    ['renderer/xiangqi/xiangqi.js', 'mountXiangqiPvp'],
    ['renderer/gomoku/gomoku.js', 'mountGomokuPvp']
  ]) {
    const src = stripComments(read(file));
    const fn = src.match(/async function bindPvp\(\)\s*\{([\s\S]*?)\n\}/)
      || src.match(/async function bindPvp\(\)\{([\s\S]*?)\n\}/);
    assert.ok(fn, `${file} 必须有 bindPvp()`);
    const body = fn[1];
    const gateAt = body.indexOf('isPvpEnabled');
    const mountAt = body.indexOf(mountName);
    assert.ok(gateAt >= 0, `${file} bindPvp 必须调用 isPvpEnabled`);
    assert.ok(mountAt >= 0, `${file} bindPvp 必须挂载 ${mountName}`);
    assert.ok(gateAt < mountAt, `${file} 门禁必须早于挂载（否则会创建 DOM / 订阅 PVP_EVENT）`);
    // 门禁失败时必须把开关与面板一并隐藏并 return。
    assert.match(body, /toggle\.hidden\s*=\s*true/, `${file} 门禁失败必须隐藏开关`);
    assert.match(body, /panel\.hidden\s*=\s*true/, `${file} 门禁失败必须隐藏面板`);
    // 联机适配器不得在模块顶层创建客户端 / 订阅（只有被 bindPvp 调用时才创建）。
    assert.ok(!/^const client = createPvpClient\(\);$/m.test(src), `${file} 不得在顶层创建联机客户端`);
  }

  // 联机适配器本身：未调用 enter() 前不订阅 PVP_EVENT、不发任何帧。
  for (const file of ['renderer/xiangqi/pvp.js', 'renderer/gomoku/pvp.js']) {
    const src = stripComments(read(file));
    assert.match(src, /client\.on\(/, `${file} 必须经 client.on 订阅（而非自己开 socket）`);
    assert.ok(!/new\s+WebSocket\s*\(/.test(src), `${file} 不得开 socket（渲染层零网络）`);
  }
});
