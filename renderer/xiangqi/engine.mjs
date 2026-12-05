/* 中国象棋规则与 AI 引擎：纯 ESM，渲染层和 Web Worker 共用。 */
export const SIZE = 9;
export const RED = 'red';
export const BLACK = 'black';
export const DIFFICULTIES = Object.freeze({
  easy: { label: '简单', depth: 1, timeMs: 180, randomness: 120 },
  normal: { label: '普通', depth: 2, timeMs: 450, randomness: 35 },
  hard: { label: '困难', depth: 3, timeMs: 900, randomness: 8 },
  unbeatable: { label: '无法击败', depth: 5, timeMs: 1800, randomness: 0 }
});

const VALUES = { k: 100000, r: 900, c: 450, n: 420, b: 210, a: 210, p: 100 };
const RED_PIECES = new Set(['K', 'R', 'C', 'N', 'B', 'A', 'P']);
const BLACK_PIECES = new Set(['k', 'r', 'c', 'n', 'b', 'a', 'p']);
const colorOf = (p) => p ? (RED_PIECES.has(p) ? RED : BLACK) : null;
const enemyOf = (c) => c === RED ? BLACK : RED;
const inside = (r, c) => r >= 0 && r < 10 && c >= 0 && c < 9;
const idx = (r, c) => r * 9 + c;
const rc = (i) => [Math.floor(i / 9), i % 9];

export function initialBoard() {
  const b = Array(90).fill('');
  const back = ['r', 'n', 'b', 'a', 'k', 'a', 'b', 'n', 'r'];
  for (let c = 0; c < 9; c += 1) { b[idx(0, c)] = back[c]; b[idx(9, c)] = back[c].toUpperCase(); }
  b[idx(2, 1)] = 'c'; b[idx(2, 7)] = 'c'; b[idx(7, 1)] = 'C'; b[idx(7, 7)] = 'C';
  for (const r of [3, 6]) for (const c of [0, 2, 4, 6, 8]) b[idx(r, c)] = r === 3 ? 'p' : 'P';
  return b;
}

export function cloneBoard(board) { return board.slice(); }
export function pieceColor(piece) { return colorOf(piece); }
export function generalIndex(board, color) {
  const target = color === RED ? 'K' : 'k';
  return board.indexOf(target);
}
export function inPalace(r, c, color) {
  return c >= 3 && c <= 5 && (color === RED ? r >= 7 && r <= 9 : r >= 0 && r <= 2);
}

function pseudoMovesFrom(board, from) {
  const piece = board[from];
  const side = colorOf(piece);
  if (!side) return [];
  const [r, c] = rc(from);
  const type = piece.toLowerCase();
  const out = [];
  const add = (nr, nc) => {
    if (!inside(nr, nc)) return;
    const target = board[idx(nr, nc)];
    if (!target || colorOf(target) !== side) out.push(idx(nr, nc));
  };
  if (type === 'k') {
    for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
      const nr = r + dr, nc = c + dc;
      if (inPalace(nr, nc, side)) add(nr, nc);
    }
  } else if (type === 'a') {
    for (const [dr, dc] of [[-2, -2], [-2, 2], [2, -2], [2, 2]]) {
      const nr = r + dr, nc = c + dc;
      if (inPalace(nr, nc, side) && !board[idx(r + dr / 2, c + dc / 2)]) add(nr, nc);
    }
  } else if (type === 'b') {
    for (const [dr, dc] of [[-2, -2], [-2, 2], [2, -2], [2, 2]]) {
      const nr = r + dr, nc = c + dc;
      if (inside(nr, nc) && (side === RED ? nr >= 5 : nr <= 4) && !board[idx(r + dr / 2, c + dc / 2)]) add(nr, nc);
    }
  } else if (type === 'n') {
    for (const [dr, dc, lr, lc] of [[-2,-1,-1,0],[-2,1,-1,0],[2,-1,1,0],[2,1,1,0],[-1,-2,0,-1],[1,-2,0,-1],[-1,2,0,1],[1,2,0,1]]) {
      const nr = r + dr, nc = c + dc;
      if (inside(nr, nc) && !board[idx(r + lr, c + lc)]) add(nr, nc);
    }
  } else if (type === 'r') {
    for (const [dr, dc] of [[-1,0],[1,0],[0,-1],[0,1]]) {
      let nr = r + dr, nc = c + dc;
      while (inside(nr, nc)) {
        const target = board[idx(nr, nc)];
        if (!target) out.push(idx(nr, nc));
        else { if (colorOf(target) !== side) out.push(idx(nr, nc)); break; }
        nr += dr; nc += dc;
      }
    }
  } else if (type === 'c') {
    for (const [dr, dc] of [[-1,0],[1,0],[0,-1],[0,1]]) {
      let nr = r + dr, nc = c + dc, screen = false;
      while (inside(nr, nc)) {
        const target = board[idx(nr, nc)];
        if (!screen) {
          if (!target) out.push(idx(nr, nc));
          else screen = true;
        } else if (target) {
          if (colorOf(target) !== side) out.push(idx(nr, nc));
          break;
        }
        nr += dr; nc += dc;
      }
    }
  } else if (type === 'p') {
    const forward = side === RED ? -1 : 1;
    add(r + forward, c);
    if ((side === RED && r <= 4) || (side === BLACK && r >= 5)) { add(r, c - 1); add(r, c + 1); }
  }
  return out;
}

/** 某格是否被一方攻击（不含将帅照面，照面由 isInCheck 单独判定）。 */
export function isSquareAttacked(board, r, c, byColor) {
  if (!inside(r, c)) return false;
  const target = idx(r, c);
  for (let from = 0; from < 90; from += 1) {
    if (colorOf(board[from]) === byColor && pseudoMovesFrom(board, from).includes(target)) return true;
  }
  return false;
}

export function isInCheck(board, color) {
  const g = generalIndex(board, color);
  if (g < 0) return true;
  const enemy = enemyOf(color);
  const [r, c] = rc(g);
  if (isSquareAttacked(board, r, c, enemy)) return true;
  // 将帅照面：两将同列且中间无子，等价于被对方将/帅直接攻击。
  const enemyGeneral = generalIndex(board, enemy);
  if (enemyGeneral >= 0) {
    const [er, ec] = rc(enemyGeneral);
    if (ec === c) {
      const step = er < r ? 1 : -1;
      let clear = true;
      for (let rr = er + step; rr !== r; rr += step) {
        if (board[idx(rr, c)]) { clear = false; break; }
      }
      if (clear) return true;
    }
  }
  return false;
}

/** 走子后是否合法（不能自照、不能将帅照面）。 */
export function isLegalMove(board, from, to) {
  const piece = board[from];
  const side = colorOf(piece);
  if (!side || !pseudoMovesFrom(board, from).includes(to)) return false;
  const next = cloneBoard(board);
  next[to] = next[from]; next[from] = '';
  return !isInCheck(next, side);
}

export function legalMoves(board, from) {
  return pseudoMovesFrom(board, from).filter((to) => isLegalMove(board, from, to));
}

export function allLegalMoves(board, color = RED) {
  const moves = [];
  for (let from = 0; from < 90; from += 1) {
    if (colorOf(board[from]) !== color) continue;
    for (const to of legalMoves(board, from)) moves.push({ from, to });
  }
  return moves;
}

export function applyMove(board, move) {
  const next = cloneBoard(board);
  next[move.to] = next[move.from]; next[move.from] = '';
  return next;
}

/** 返回 red / black / draw / null。 */
export function gameResult(board, sideToMove = RED) {
  if (generalIndex(board, RED) < 0) return BLACK;
  if (generalIndex(board, BLACK) < 0) return RED;
  const moves = allLegalMoves(board, sideToMove);
  if (moves.length) return null;
  return isInCheck(board, sideToMove) ? enemyOf(sideToMove) : 'draw';
}

const POSITION = {
  p: Array.from({ length: 10 }, (_, r) => Array.from({ length: 9 }, (_, c) => {
    const advance = 9 - r;
    return 10 + advance * 8 + (c >= 2 && c <= 6 ? 8 : 0);
  })),
  n: Array.from({ length: 10 }, (_, r) => Array.from({ length: 9 }, (_, c) => (r >= 7 ? 18 : 4) + (c === 4 ? 8 : 0))),
  c: Array.from({ length: 10 }, (_, r) => Array.from({ length: 9 }, (_, c) => (r <= 4 ? 12 : 2))),
  r: Array.from({ length: 10 }, (_, r) => Array.from({ length: 9 }, (_, c) => (r <= 4 ? 8 : 0)))
};

export function evaluate(board, perspective = RED) {
  let score = 0;
  for (let i = 0; i < 90; i += 1) {
    const p = board[i];
    if (!p) continue;
    const side = colorOf(p);
    const [r0, c0] = rc(i);
    const r = side === RED ? r0 : 9 - r0;
    const type = p.toLowerCase();
    let positional = 0;
    if (type === 'p') positional = POSITION.p[r][c0];
    else if (type === 'n') positional = POSITION.n[r][c0];
    else if (type === 'c') positional = POSITION.c[r][c0];
    else if (type === 'r') positional = POSITION.r[r][c0];
    else if (type === 'b' || type === 'a') positional = 8;
    score += (side === perspective ? 1 : -1) * (VALUES[type] + positional);
  }
  return score;
}

function orderedMoves(board, color) {
  const moves = allLegalMoves(board, color);
  const score = (m) => {
    const target = board[m.to];
    const attacker = board[m.from];
    return (target ? VALUES[target.toLowerCase()] * 10 - VALUES[attacker.toLowerCase()] : 0);
  };
  return moves.sort((a, b) => score(b) - score(a));
}

function search(board, side, perspective, depth, alpha, beta, deadline) {
  if (Date.now() > deadline) return evaluate(board, perspective);
  const result = gameResult(board, side);
  if (result === perspective) return 1000000 + depth;
  if (result === enemyOf(perspective)) return -1000000 - depth;
  if (result === 'draw') return 0;
  if (depth <= 0) return evaluate(board, perspective);
  const maximizing = side === perspective;
  let best = maximizing ? -Infinity : Infinity;
  for (const move of orderedMoves(board, side)) {
    const value = search(applyMove(board, move), enemyOf(side), perspective, depth - 1, alpha, beta, deadline);
    if (maximizing) { best = Math.max(best, value); alpha = Math.max(alpha, best); }
    else { best = Math.min(best, value); beta = Math.min(beta, best); }
    if (beta <= alpha || Date.now() > deadline) break;
  }
  return best;
}

/** 迭代加深 + Alpha-Beta。返回 {from,to,score,depth,elapsedMs} 或 null。 */
export function chooseMove(board, aiColor = BLACK, difficulty = 'normal', options = {}) {
  const cfg = DIFFICULTIES[difficulty] || DIFFICULTIES.normal;
  const deadline = Date.now() + (Number(options.timeMs) || cfg.timeMs);
  const rootMoves = orderedMoves(board, aiColor);
  if (!rootMoves.length) return null;
  let best = rootMoves[0], bestScore = -Infinity, reached = 0;
  for (let depth = 1; depth <= cfg.depth; depth += 1) {
    let iterationBest = null, iterationScore = -Infinity;
    const scored = [];
    for (const move of rootMoves) {
      if (Date.now() > deadline) break;
      const next = applyMove(board, move);
      const immediate = gameResult(next, enemyOf(aiColor));
      let score;
      if (immediate === aiColor) score = 1000000 + depth;
      else if (immediate === enemyOf(aiColor)) score = -1000000 - depth;
      else score = search(next, enemyOf(aiColor), aiColor, depth - 1, -Infinity, Infinity, deadline);
      scored.push({ move, score });
      if (score > iterationScore) { iterationScore = score; iterationBest = move; }
    }
    if (!iterationBest) break;
    best = iterationBest; bestScore = iterationScore; reached = depth;
    if (bestScore >= 1000000 || Date.now() > deadline) break;
    rootMoves.sort((a, b) => {
      const sa = scored.find((x) => x.move === a)?.score ?? -Infinity;
      const sb = scored.find((x) => x.move === b)?.score ?? -Infinity;
      return sb - sa;
    });
  }
  if (cfg.randomness && reached <= 2) {
    const scored = rootMoves.map((move) => ({ move, score: search(applyMove(board, move), enemyOf(aiColor), aiColor, 0, -Infinity, Infinity, deadline) + (Math.random() - 0.5) * cfg.randomness }));
    scored.sort((a, b) => b.score - a.score);
    best = scored[0]?.move || best;
  }
  return { ...best, score: bestScore, depth: reached, elapsedMs: (Number(options.timeMs) || cfg.timeMs) - Math.max(0, deadline - Date.now()) };
}

export function moveName(board, move) {
  const piece = board[move.from];
  if (!piece) return '';
  const [fromR, fromC] = rc(move.from);
  const [toR, toC] = rc(move.to);
  const names = { k: '将', a: '士', b: '象', n: '马', r: '车', c: '炮', p: '兵' };
  const side = colorOf(piece);
  const type = piece.toLowerCase();
  const chineseDigits = ['一', '二', '三', '四', '五', '六', '七', '八', '九'];
  const formatNumber = (value) => side === RED ? chineseDigits[value - 1] || String(value) : String(value);
  const fileNumber = (c) => side === RED ? 9 - c : c + 1;
  const forward = side === RED ? toR < fromR : toR > fromR;
  const action = toR === fromR ? '平' : forward ? '进' : '退';
  // 车/炮/兵/将同列走子记步数；马/相/仕与横行走子记目标纵线。
  const suffix = action !== '平' && fromC === toC && !['n', 'b', 'a'].includes(type)
    ? Math.abs(toR - fromR)
    : fileNumber(toC);
  return `${names[type]}${formatNumber(fileNumber(fromC))}${action}${formatNumber(suffix)}`;
}
