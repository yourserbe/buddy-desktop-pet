'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('中国象棋：初始布局、车/马/炮合法走法与将帅照面护栏', async () => {
  const x = await import('../renderer/xiangqi/engine.mjs');
  const b = x.initialBoard();
  assert.equal(b.length, 90);
  assert.equal(b[0], 'r');
  assert.equal(b[4], 'k');
  assert.equal(b[85], 'K');
  assert.ok(x.legalMoves(b, 64).length > 0, '红方炮可走');
  assert.ok(x.legalMoves(b, 82).includes(63), '红方马可走日');
  assert.ok(!x.legalMoves(b, 85).includes(75), '帅不能一次越过九宫向前移动两格');
  assert.ok(x.allLegalMoves(b, x.RED).length > 0);
});

test('中国象棋：不能走出九宫、不能自照，胜负判定正确', async () => {
  const x = await import('../renderer/xiangqi/engine.mjs');
  const b = Array(90).fill('');
  b[4] = 'k'; b[85] = 'K'; b[82] = 'R';
  assert.ok(!x.legalMoves(b, 85).includes(75), '帅不能走出九宫');
  const checked = b.slice(); checked[76] = 'r';
  assert.equal(x.isInCheck(checked, x.RED), true);
  const mate = Array(90).fill(''); mate[4] = 'k'; mate[85] = 'K'; mate[84] = 'R'; mate[86] = 'R';
  assert.equal(x.gameResult(mate, x.BLACK), x.RED);
});

test('中国象棋：AI 四档均能返回合法走法，无法击败档耗时受控', async () => {
  const x = await import('../renderer/xiangqi/engine.mjs');
  const b = x.initialBoard();
  for (const level of ['easy', 'normal', 'hard', 'unbeatable']) {
    const move = x.chooseMove(b, x.BLACK, level, { timeMs: level === 'unbeatable' ? 180 : 80 });
    assert.ok(move, `${level} 应返回走法`);
    assert.ok(x.legalMoves(b, move.from).includes(move.to), `${level} 走法必须合法`);
  }
});

test('五子棋：横竖斜胜负、和棋与候选点生成', async () => {
  const g = await import('../renderer/gomoku/engine.mjs');
  const b = g.initialBoard();
  for (let c = 0; c < 4; c += 1) b[7 * 15 + c] = g.HUMAN;
  b[7 * 15 + 4] = g.HUMAN;
  assert.equal(g.checkWin(b, 7, 4, g.HUMAN).player, g.HUMAN);
  assert.equal(g.isDraw(b), false);
  const diag = g.initialBoard();
  for (let k = 0; k < 5; k += 1) diag[k * 15 + k] = g.AI;
  assert.equal(g.checkWin(diag, 2, 2, g.AI).player, g.AI);
  assert.ok(g.candidateMoves(diag).length > 0);
});

test('五子棋：AI 优先取胜、封堵与四档合法落子', async () => {
  const g = await import('../renderer/gomoku/engine.mjs');
  const winBoard = g.initialBoard();
  for (let c = 0; c < 4; c += 1) winBoard[7 * 15 + c] = g.AI;
  const win = g.chooseMove(winBoard, g.AI, 'easy', { timeMs: 100 });
  assert.equal(win.index, 7 * 15 + 4, 'AI 必须优先连五取胜');
  const blockBoard = g.initialBoard();
  for (let c = 0; c < 4; c += 1) blockBoard[7 * 15 + c] = g.HUMAN;
  const block = g.chooseMove(blockBoard, g.AI, 'normal', { timeMs: 150 });
  assert.equal(block.index, 7 * 15 + 4, 'AI 必须封堵对手必胜点');
  const empty = g.initialBoard();
  for (const level of ['easy', 'normal', 'hard', 'unbeatable']) {
    const move = g.chooseMove(empty, g.AI, level, { timeMs: level === 'unbeatable' ? 180 : 80 });
    assert.ok(move && empty[move.index] === g.EMPTY, `${level} 应返回空点`);
  }
});

test('中国象棋规则：将帅照面、走子记谱与非法胜利用护栏', async () => {
  const x = await import('../renderer/xiangqi/engine.mjs');
  const facing = Array(90).fill('');
  facing[4] = 'k'; facing[85] = 'K';
  assert.equal(x.isInCheck(facing, x.RED), true, '两将同列无子应为照面');
  facing[49] = 'P';
  assert.equal(x.isInCheck(facing, x.RED), false, '中间有子阻断照面');
  const b = Array(90).fill('');
  b[85] = 'K'; b[4] = 'k'; b[82] = 'R';
  assert.equal(x.moveName(b, { from: 82, to: 64 }), '车八进二');
  assert.equal(x.moveName(b, { from: 82, to: 81 }), '车八平九');
  const horse = Array(90).fill('');
  horse[85] = 'K'; horse[4] = 'k'; horse[82] = 'N';
  assert.equal(x.moveName(horse, { from: 82, to: 65 }), '马八进七');
});

test('五子棋规则：checkWin 校验实际落子、候选排序与合法返回', async () => {
  const g = await import('../renderer/gomoku/engine.mjs');
  const wrong = g.initialBoard();
  for (let c = 0; c < 5; c += 1) wrong[7 * 15 + c] = g.HUMAN;
  assert.equal(g.checkWin(wrong, 7, 4, g.AI), null, '不能把对手棋子记成自己的五连');
  const board = g.initialBoard();
  board[7 * 15 + 7] = g.HUMAN;
  const move = g.chooseMove(board, g.AI, 'normal', { timeMs: 120 });
  assert.ok(move && board[move.index] === g.EMPTY, 'AI 必须返回空点');
});

test('中国象棋 UI：点击空白交叉点可落子，不再只能吃子', async () => {
  const previous = { document: global.document, window: global.window, Worker: global.Worker, setTimeout: global.setTimeout, clearTimeout: global.clearTimeout };
  const elements = new Map();
  const classes = () => {
    const set = new Set();
    return { add: (...xs) => xs.forEach((x) => set.add(x)), remove: (...xs) => xs.forEach((x) => set.delete(x)), contains: (x) => set.has(x), toggle: (x, force) => { const on = force === undefined ? !set.has(x) : Boolean(force); if (on) set.add(x); else set.delete(x); return on; } };
  };
  const makeEl = (id = '') => {
    const listeners = new Map();
    const el = {
      id, textContent: '', value: '', disabled: false, style: {}, dataset: {}, children: [],
      classList: classes(), width: 540, height: 600,
      addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, []); listeners.get(type).push(fn); },
      dispatch(type, event = {}) { for (const fn of listeners.get(type) || []) fn(event); },
      appendChild(child) { this.children.push(child); return child; },
      querySelector() { return makeEl(); }, setAttribute() {}, focus() {},
      getBoundingClientRect() { return { left: 0, top: 0, width: 540, height: 600 }; },
      getContext() { return new Proxy({}, { get: (_target, key) => key === 'createLinearGradient' ? () => ({ addColorStop() {} }) : () => {}, set: () => true }); }
    };
    let html = '';
    Object.defineProperty(el, 'innerHTML', { get: () => html, set: (value) => { html = value; if (value === '') this.children = []; } });
    return el;
  };
  global.document = {
    readyState: 'complete',
    querySelector(selector) { if (!elements.has(selector)) elements.set(selector, makeEl(selector)); return elements.get(selector); },
    createElement() { return makeEl(); },
    addEventListener() {}
  };
  global.window = { buddyAPI: { companionAction: async () => ({ ok: true }) } };
  global.Worker = class { postMessage() {} terminate() {} };
  global.setTimeout = () => 0;
  global.clearTimeout = () => {};
  try {
    await import('../renderer/xiangqi/xiangqi.js');
    const api = window.__buddyXiangqi;
    const canvas = document.querySelector('#xq-board');
    const layer = document.querySelector('#xq-pieces');

    // 路径一：点击穿透覆盖层落到画布。红炮 (7,1)=64 → (4,1)=37，目标为空格。
    canvas.dispatch('click', { clientX: 90, clientY: 450 });
    assert.equal(api.state().selected, 64, '点击棋子应选中');
    canvas.dispatch('click', { clientX: 90, clientY: 270 });
    let state = api.state();
    assert.equal(state.board[37], 'C', '点击合法空格应移动棋子');
    assert.equal(state.history.length, 1, '应记录一手棋');

    // 路径二：点击被 #xq-pieces 覆盖层接住（旧版本在这里把空白点击全部吞掉）。
    api.newGame();
    canvas.dispatch('click', { clientX: 90, clientY: 450 });
    assert.equal(api.state().selected, 64);
    layer.dispatch('click', { target: layer, clientX: 90, clientY: 270 });
    state = api.state();
    assert.equal(state.board[37], 'C', '覆盖层接住的点击也必须能落子');
    assert.equal(state.history.length, 1);

    // 命中棋子按钮时覆盖层兜底不能重复处理，否则会立刻取消选择。
    api.newGame();
    canvas.dispatch('click', { clientX: 90, clientY: 450 });
    assert.equal(api.state().selected, 64);
    layer.dispatch('click', { target: {}, clientX: 90, clientY: 450 });
    assert.equal(api.state().selected, 64, '命中棋子按钮时不应被覆盖层二次处理');

    // 路径三：翻转棋盘后，视觉坐标必须映射回棋盘数组的逻辑索引。
    api.newGame();
    api.flip();
    const visual = (index) => {
      const r = Math.floor(index / 9), c = index % 9;
      return { x: 30 + (8 - c) * 60, y: 30 + (9 - r) * 60 };
    };
    const from = visual(64), to = visual(37);
    canvas.dispatch('click', { clientX: from.x, clientY: from.y });
    assert.equal(api.state().selected, 64, '翻转后点击应选中正确的逻辑棋子');
    canvas.dispatch('click', { clientX: to.x, clientY: to.y });
    state = api.state();
    assert.equal(state.board[37], 'C', '翻转后空格落子应写到正确的逻辑位置');
  } finally {
    global.document = previous.document; global.window = previous.window; global.Worker = previous.Worker;
    global.setTimeout = previous.setTimeout; global.clearTimeout = previous.clearTimeout;
  }
});

test('中国象棋 UI：覆盖层不吞掉空白点击，棋子按钮仍可点击', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'xiangqi', 'xiangqi.css'), 'utf8');
  const pieces = css.match(/\.pieces\s*\{[^}]*\}/)?.[0] || '';
  const piece = css.match(/\.piece\s*\{[^}]*\}/)?.[0] || '';
  const dot = css.match(/\.legal-dot\s*\{[^}]*\}/)?.[0] || '';
  assert.match(pieces, /pointer-events:\s*none/, '覆盖层必须让空白点击穿透到画布');
  assert.match(piece, /pointer-events:\s*auto/, '棋子按钮必须重新接收点击');
  assert.match(dot, /pointer-events:\s*none/, '绿色亮点不能拦住落子点击');
});

test('商城与工具注册：象棋、五子棋均为独立窗口应用', () => {
  const root = path.resolve(__dirname, '..');
  const { TOOLS, TOOL_IDS } = require('../main/tools');
  const { PHONE_DOWNLOAD_APPS } = require('../main/companion');
  for (const id of ['xiangqi', 'gomoku']) {
    assert.ok(TOOL_IDS.includes(id));
    assert.ok(TOOLS[id].url.endsWith(`/${id}/${id}.html`));
    assert.ok(PHONE_DOWNLOAD_APPS.some((app) => app.id === id && app.kind === 'tool' && app.tool === id));
    assert.ok(fs.existsSync(path.join(root, 'renderer', id, `${id}.html`)));
  }
});
