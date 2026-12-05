import {
  RED, BLACK, DIFFICULTIES, initialBoard, cloneBoard, pieceColor, legalMoves,
  applyMove, isInCheck, gameResult, moveName
} from './engine.mjs';
import { mountXiangqiPvp } from './pvp.js';
import { createPvpClient } from '../pvp/pvp-client.js';
import { isPvpEnabled } from '../pvp/pvp-lobby.js';

const $ = (s) => document.querySelector(s);
const canvas = $('#xq-board');
const ctx = canvas.getContext('2d');
const state = {
  board: initialBoard(), side: RED, selected: null, legal: [], history: [],
  flipped: false, thinking: false, result: null, worker: null, requestId: 0,
  lastMove: null, difficulty: 'normal',
  // 联机模式标记（Batch 1 / T-B1-1）：为 true 时 AI 全部门禁关闭，且不创建任何 Worker。
  pvp: false
};
const NAMES = { K: '帅', k: '将', R: '车', r: '车', C: '炮', c: '炮', N: '马', n: '马', B: '相', b: '象', A: '仕', a: '士', P: '兵', p: '卒' };
let toastTimer = null;
function toast(text) {
  const el = $('#xq-toast'); el.textContent = text; el.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
}
function displayRC(r, c) { return state.flipped ? [9 - r, 8 - c] : [r, c]; }
function point(r, c) {
  const [dr, dc] = displayRC(r, c);
  return { x: 30 + dc * 60, y: 30 + dr * 60 };
}

function drawBoard() {
  const W = canvas.width, H = canvas.height;
  const grad = ctx.createLinearGradient(0, 0, W, H);
  grad.addColorStop(0, '#c99c5d'); grad.addColorStop(.5, '#b8894c'); grad.addColorStop(1, '#a8783d');
  ctx.fillStyle = grad; ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = 'rgba(76,43,15,.18)'; ctx.lineWidth = 1;
  for (let y = 0; y < H; y += 17) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y + 6); ctx.stroke(); }
  const p = (r, c) => point(r, c);
  ctx.strokeStyle = '#5d3a18'; ctx.lineWidth = 2;
  for (let r = 0; r < 10; r += 1) { const a = p(r, 0), b = p(r, 8); ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); }
  for (let c = 0; c < 9; c += 1) {
    const a = p(0, c), b = p(4, c), d = p(5, c), e = p(9, c);
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.moveTo(d.x, d.y); ctx.lineTo(e.x, e.y); ctx.stroke();
  }
  // 九宫斜线
  for (const [r0, r1] of [[0, 2], [7, 9]]) {
    for (const [c0, c1] of [[3, 5], [5, 3]]) {
      const a = p(r0, c0), b = p(r1, c1); ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    }
  }
  // 炮位与兵位标记
  ctx.lineWidth = 1.6;
  const marker = (r, c) => {
    const { x, y } = p(r, c);
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
      if ((c === 0 && sx < 0) || (c === 8 && sx > 0)) continue;
      ctx.beginPath(); ctx.moveTo(x + sx * 7, y + sy * 18); ctx.lineTo(x + sx * 18, y + sy * 18); ctx.lineTo(x + sx * 18, y + sy * 7); ctx.stroke();
    }
  };
  for (const [r, c] of [[2,1],[2,7],[7,1],[7,7],[3,0],[3,2],[3,4],[3,6],[3,8],[6,0],[6,2],[6,4],[6,6],[6,8]]) marker(r, c);
  // 楚河汉界
  ctx.fillStyle = '#5d3a18'; ctx.font = '700 27px "STKaiti","KaiTi",serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  const left = p(4, 1.6), right = p(5, 6.4);
  ctx.fillText('楚 河', left.x, left.y); ctx.fillText('汉 界', right.x, right.y);
  // 外框
  ctx.strokeStyle = '#4b2c10'; ctx.lineWidth = 4; ctx.strokeRect(21, 21, 498, 558);
  ctx.strokeStyle = 'rgba(255,235,180,.35)'; ctx.lineWidth = 1; ctx.strokeRect(26, 26, 488, 548);
}

function renderPieces() {
  const box = $('#xq-pieces');
  box.innerHTML = '';
  for (let i = 0; i < 90; i += 1) {
    const piece = state.board[i]; if (!piece) continue;
    const r = Math.floor(i / 9), c = i % 9, { x, y } = point(r, c);
    const el = document.createElement('button');
    el.type = 'button'; el.className = `piece${pieceColor(piece) === BLACK ? ' black' : ''}`;
    if (state.selected === i) el.classList.add('selected');
    if (state.lastMove?.from === i) el.classList.add('last-from');
    if (state.lastMove?.to === i) el.classList.add('last-to');
    el.style.left = `${x / 540 * 100}%`; el.style.top = `${y / 600 * 100}%`;
    el.textContent = NAMES[piece]; el.dataset.index = String(i);
    el.setAttribute('aria-label', `${r + 1}行${c + 1}列 ${NAMES[piece]}`);
    el.addEventListener('click', () => onSquare(i));
    box.appendChild(el);
  }
  for (const to of state.legal) {
    const r = Math.floor(to / 9), c = to % 9, { x, y } = point(r, c);
    const dot = document.createElement('span');
    dot.className = `legal-dot${state.board[to] ? ' legal-capture' : ''}`;
    dot.style.left = `${x / 540 * 100}%`; dot.style.top = `${y / 600 * 100}%`;
    box.appendChild(dot);
  }
}

function renderStatus() {
  const turn = $('#xq-turn');
  turn.classList.toggle('black', state.side === BLACK);
  turn.querySelector('span').textContent = state.result
    ? '对局结束'
    : state.pvp
      ? (state.side === state.mySide ? '轮到你走棋' : '等待对方走棋')
      : state.side === RED ? '红方走棋' : '黑方思考中';
  const check = isInCheck(state.board, state.side);
  $('#xq-check').textContent = check ? '将军！请立即应将' : '将军提示会自动高亮';
  $('#xq-check').style.color = check ? 'var(--danger)' : '';
  $('#xq-status').textContent = state.result
    ? ({ red: '红方获胜', black: '黑方获胜', draw: '和棋' }[state.result])
    : state.pvp
      ? (state.side === state.mySide ? '轮到你走棋' : '等待对方走棋')
      : check ? `${state.side === RED ? '红方' : '黑方'}被将军` : state.thinking ? 'AI 正在计算…' : `等待${state.side === RED ? '红方' : '黑方'}走棋`;
  $('#xq-ply').textContent = String(state.history.length);
  // 联机模式禁用单机悔棋（联机悔棋属 Batch 5）与 AI 难度 / 提示。
  $('#xq-undo').disabled = state.history.length === 0 || state.pvp;
  const diff = $('#xq-difficulty');
  if (diff) diff.hidden = state.pvp;
  const diffDesc = $('#xq-difficulty-desc');
  if (diffDesc) diffDesc.hidden = state.pvp;
  const history = $('#xq-history');
  if (!state.history.length) history.innerHTML = '<li class="empty">新对局尚未开始</li>';
  else {
    history.innerHTML = state.history.map((h, i) => `<li><span>${i + 1}.</span><span>${h.name}</span><span>${h.side === RED ? '红' : '黑'}</span></li>`).join('');
    history.scrollTop = history.scrollHeight;
  }
  $('#xq-history-count').textContent = `${state.history.length} 手`;
}

function renderAll() { drawBoard(); renderPieces(); renderStatus(); }

function onSquare(index) {
  if (state.result || state.thinking) return;
  // 联机模式：只允许操作本方棋子，且由联机核心裁决（不走单机 makeMove / requestAi）。
  if (state.pvp) {
    if (!pvpHandle || !pvpHandle.isMyTurn()) return;
    const mine = state.board[index];
    if (state.selected !== null && state.legal.includes(index)) {
      const from = state.selected;
      state.selected = null; state.legal = [];
      pvpHandle.move({ from, to: index }).catch(() => {});
      return;
    }
    if (mine && pieceColor(mine) === state.mySide) {
      if (state.selected === index) { state.selected = null; state.legal = []; }
      else { state.selected = index; state.legal = legalMoves(state.board, index); }
      renderPieces();
    } else { state.selected = null; state.legal = []; renderPieces(); }
    return;
  }
  if (state.side !== RED) return;
  const piece = state.board[index];
  if (state.selected !== null && state.legal.includes(index)) { makeMove({ from: state.selected, to: index }); return; }
  if (piece && pieceColor(piece) === RED) {
    // 再次点击已选棋子应取消选择，避免误以为只能吃子。
    if (state.selected === index) { state.selected = null; state.legal = []; }
    else { state.selected = index; state.legal = legalMoves(state.board, index); }
    renderPieces();
  } else { state.selected = null; state.legal = []; renderPieces(); }
}

/** 把画布上的点击换算成最近的棋盘交叉点；空白格也必须能落子。 */
function squareFromCanvasPoint(clientX, clientY) {
  const rect = canvas.getBoundingClientRect();
  if (!rect || !rect.width || !rect.height) return null;
  const x = (clientX - rect.left) * canvas.width / rect.width;
  const y = (clientY - rect.top) * canvas.height / rect.height;
  // 棋盘外框之外不响应；框内一律吸附到最近的交叉点，避免点亮点稍偏就落不了子。
  if (x < 6 || x > 534 || y < 6 || y > 594) return null;
  const c = Math.round((x - 30) / 60);
  const r = Math.round((y - 30) / 60);
  if (r < 0 || r > 9 || c < 0 || c > 8) return null;
  // 画布坐标是「视觉行列」；翻转棋盘后必须映射回棋盘数组的逻辑索引。
  return state.flipped ? (9 - r) * 9 + (8 - c) : r * 9 + c;
}

canvas.addEventListener('click', (event) => {
  const index = squareFromCanvasPoint(event.clientX, event.clientY);
  if (index !== null) onSquare(index);
});

// #xq-pieces 是盖在画布上的透明层。以前它拦截了所有空白点击，只有棋子按钮自带监听，
// 于是「点绿色亮点」永远无效、只有吃到对方棋子才走得了。这里再兜一层：若点击落在该层本身，
// 同样按坐标换算落子；命中棋子按钮时 target 不是该层，不会重复触发。
const piecesLayer = $('#xq-pieces');
piecesLayer.addEventListener('click', (event) => {
  if (event.target !== piecesLayer) return;
  const index = squareFromCanvasPoint(event.clientX, event.clientY);
  if (index !== null) onSquare(index);
});

function makeMove(move) {
  const name = moveName(state.board, move);
  state.history.push({ board: cloneBoard(state.board), side: state.side, move, name });
  state.board = applyMove(state.board, move);
  state.lastMove = move; state.selected = null; state.legal = [];
  state.side = state.side === RED ? BLACK : RED;
  const result = gameResult(state.board, state.side);
  if (result) { state.result = result; renderAll(); toast(result === 'draw' ? '和棋' : result === RED ? '红方获胜！' : '黑方获胜'); return; }
  renderAll();
  // AI 门禁（Batch 1）：联机模式下绝不触发 AI。
  if (!state.pvp && state.side === BLACK) requestAi();
}

function abortAi(message) {
  state.requestId += 1;
  state.worker?.terminate(); state.worker = null; state.thinking = false;
  // 回滚刚才的人类走法，避免引擎失败后黑方凭空多走一手或连续走两手。
  const snap = state.history.pop();
  if (snap) state.board = cloneBoard(snap.board);
  state.side = RED; state.result = null; state.selected = null; state.legal = [];
  state.lastMove = state.history.at(-1)?.move || null;
  renderAll(); toast(message);
}

/**
 * 创建 AI Worker（**唯一**的 `new Worker` 出口）。
 *
 * AI 门禁（Batch 1 / 设计 §4.1）：联机模式必须全部禁用 `requestAi` / `new Worker` / `hint`，
 * 且**不得创建 Worker 实例**（避免联机时误触发 AI）。单机路径行为零变化。
 *
 * @returns {Worker|null} Worker 实例；联机模式返回 null
 */
function spawnWorker() {
  if (state.pvp) return null;
  return new Worker('./xiangqi-worker.js', { type: 'module' });
}

function requestAi() {
  // AI 门禁：联机模式下直接返回（不置 thinking、不创建 Worker）。
  if (state.pvp) return;
  state.thinking = true; renderStatus();
  state.worker?.terminate();
  const worker = spawnWorker();
  if (!worker) { state.thinking = false; return; }
  state.worker = worker;
  const id = ++state.requestId;
  const started = Date.now();
  worker.onmessage = (event) => {
    if (id !== state.requestId) return;
    const data = event.data || {};
    state.thinking = false;
    $('#xq-engine').textContent = `${Date.now() - started} ms`;
    worker.terminate(); state.worker = null;
    const move = data.move ? { from: Number(data.move.from), to: Number(data.move.to) } : null;
    if (!data.ok || !move || !Number.isInteger(move.from) || !Number.isInteger(move.to) ||
        pieceColor(state.board[move.from]) !== BLACK || !legalMoves(state.board, move.from).includes(move.to)) {
      abortAi('引擎返回失败，已撤回上一手，请重试');
      return;
    }
    const name = moveName(state.board, move);
    state.history.push({ board: cloneBoard(state.board), side: BLACK, move, name });
    state.board = applyMove(state.board, move); state.lastMove = move; state.side = RED;
    const result = gameResult(state.board, RED);
    if (result) { state.result = result; toast(result === 'draw' ? '和棋' : result === RED ? '红方获胜！' : '黑方获胜'); }
    renderAll();
  };
  worker.onerror = () => { if (id !== state.requestId) return; abortAi('引擎加载失败，已撤回上一手，请重试'); };
  worker.postMessage({ id, board: state.board, color: BLACK, difficulty: state.difficulty });
}

function newGame() {
  // 联机对局由联机核心裁决，不允许中途开单机新局（否则双端分叉）。
  if (state.pvp) return;
  state.requestId += 1; state.worker?.terminate(); state.worker = null;
  state.board = initialBoard(); state.side = RED; state.selected = null; state.legal = [];
  state.history = []; state.flipped = false; state.thinking = false; state.result = null; state.lastMove = null;
  $('#xq-engine').textContent = '—'; renderAll(); toast('新对局开始，红方先行');
}
function undo() {
  // 联机悔棋属 Batch 5；单机路径行为零变化。
  if (state.pvp) return;
  if (!state.history.length) return;
  state.requestId += 1; state.worker?.terminate(); state.worker = null; state.thinking = false;
  let snap = state.history.pop();
  if (snap && snap.side === BLACK && state.history.length) snap = state.history.pop();
  if (!snap) { renderAll(); return; }
  state.board = cloneBoard(snap.board); state.side = RED; state.result = null;
  state.lastMove = state.history.at(-1)?.move || null; state.selected = null; state.legal = [];
  renderAll(); toast('已悔棋');
}
function flip() { state.flipped = !state.flipped; renderAll(); }

// ───────────────────────── 联机模式接线（Batch 1 / T-B1-1） ─────────────────────────

/** @type {{destroy: function, enter: function, exit: function, isActive: function, move: function, isMyTurn: function, surrender: function, session: object}|null} */
let pvpHandle = null;

/**
 * 把联机核心快照同步进单机渲染状态（**只读渲染**，不再本地改棋盘）。
 * @param {object} snap 核心快照
 */
function applyPvpSnapshot(snap) {
  state.board = snap.board.slice();
  state.side = snap.side;
  state.mySide = snap.mySide;
  state.history = snap.history.map((item) => ({
    board: item.board.slice(),
    side: item.side,
    move: item.mv,
    name: moveName(item.board, item.mv)
  }));
  state.lastMove = snap.history.length ? snap.history[snap.history.length - 1].mv : null;
  state.result = snap.result ? snap.result.winner : null;
  state.selected = null; state.legal = []; state.thinking = false;
  // 本端执黑时翻转棋盘，让自己的棋子在下方。
  state.flipped = snap.mySide === BLACK;
  renderAll();
}

/**
 * 进入联机模式：打开 AI 门禁并挂载联机面板。
 * @param {'host'|'guest'} role 角色
 */
function enterPvp(role) {
  if (!pvpHandle) return;
  state.pvp = true;
  state.requestId += 1; state.worker?.terminate(); state.worker = null; state.thinking = false;
  pvpHandle.enter(role);
  renderAll();
  toast('已进入联机模式，AI 已关闭');
}

/** 退出联机模式，恢复单机。 */
function exitPvp() {
  if (!pvpHandle) return;
  pvpHandle.exit();
  state.pvp = false;
  state.mySide = undefined;
  newGame();
  toast('已回到单机模式');
}

function bindWinbar() {
  const ctl = (action) => window.buddyAPI?.companionAction?.(action, { target: 'xiangqi' })?.catch?.(() => {});
  $('.ui-win-min')?.addEventListener('click', () => ctl('windowMin'));
  $('.ui-win-max')?.addEventListener('click', () => ctl('windowMax'));
  $('.ui-win-close')?.addEventListener('click', () => window.close());
}
function init() {
  drawBoard(); renderAll(); bindWinbar();
  $('#xq-new').addEventListener('click', newGame);
  $('#xq-undo').addEventListener('click', undo);
  $('#xq-flip').addEventListener('click', flip);
  $('#xq-difficulty').addEventListener('change', (event) => {
    state.difficulty = event.target.value;
    $('#xq-difficulty-desc').textContent = {
      easy: '低深度搜索并保留一定随机性，适合熟悉规则。',
      normal: '两层搜索与基本棋形评估，适合日常对局。',
      hard: '三层 Alpha-Beta 搜索，更重视子力与位置。',
      unbeatable: '五层迭代加深与更长思考时间，最强挑战。'
    }[state.difficulty];
  });
  bindPvp();
}

/**
 * 挂载联机面板与「单机 / 联机」模式开关。
 *
 * `pvp.enabled=false` 或 `buddyAPI` 未暴露联机方法时：**不创建任何联机 DOM 节点、
 * 不订阅 PVP_EVENT、零 socket**，开关与面板一并隐藏，单机零感知。
 */
async function bindPvp() {
  const toggle = $('#xq-mode');
  const panel = $('#xq-pvp');
  const surrenderBtn = $('#xq-surrender');
  if (!toggle || !panel) return;
  if (!window.buddyAPI || typeof window.buddyAPI.pvpHostStart !== 'function') {
    toggle.hidden = true;
    panel.hidden = true;
    return;
  }
  const client = createPvpClient();
  if (!(await isPvpEnabled(client))) {
    toggle.hidden = true;
    panel.hidden = true;
    return;
  }
  pvpHandle = mountXiangqiPvp({
    container: panel,
    client,
    onEnter: () => { state.pvp = true; },
    onExit: () => { state.pvp = false; },
    onSnapshot: applyPvpSnapshot,
    onSettled: (info) => {
      toast(info.outcome === 'win' ? '联机对局：你赢了' : info.outcome === 'lose' ? '联机对局：你输了' : '联机对局：和棋');
    },
    onError: (message) => toast(message)
  });
  panel.hidden = true;
  toggle.addEventListener('change', (event) => {
    if (event.target.value === 'pvp') enterPvp('host');
    else exitPvp();
  });
  if (surrenderBtn) {
    surrenderBtn.addEventListener('click', () => {
      if (state.pvp && pvpHandle) pvpHandle.surrender().catch(() => {});
    });
  }
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();

window.__buddyXiangqi = {
  version: '3.5.0', state: () => ({ ...state, board: state.board.slice(), worker: Boolean(state.worker), legal: state.legal.slice() }),
  newGame, undo, flip, play: (from, to) => { if (state.side === RED && !state.thinking && legalMoves(state.board, from).includes(to)) makeMove({ from, to }); },
  legal: (from) => legalMoves(state.board, from),
  difficulties: Object.keys(DIFFICULTIES)
};
