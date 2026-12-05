/* 五子棋规则与 AI：15×15 自由规则，纯 ESM，渲染层 / Worker 共用。 */
export const SIZE = 15;
export const EMPTY = 0, HUMAN = 1, AI = 2;
export const DIFFICULTIES = Object.freeze({
  easy: { label: '简单', depth: 1, timeMs: 120, width: 8, noise: 0.55 },
  normal: { label: '普通', depth: 2, timeMs: 300, width: 10, noise: 0.12 },
  hard: { label: '困难', depth: 4, timeMs: 750, width: 12, noise: 0 },
  unbeatable: { label: '无法击败', depth: 6, timeMs: 1600, width: 14, noise: 0 }
});
const DIRS = [[1,0],[0,1],[1,1],[1,-1]];
const inside = (r,c) => r >= 0 && r < SIZE && c >= 0 && c < SIZE;
const idx = (r,c) => r * SIZE + c;
const rc = (i) => [Math.floor(i / SIZE), i % SIZE];

export function initialBoard() { return Array(SIZE * SIZE).fill(EMPTY); }
export function cloneBoard(board) { return board.slice(); }
export function other(player) { return player === HUMAN ? AI : HUMAN; }

export function checkWin(board, r, c, player = board[idx(r,c)]) {
  if (!inside(r,c) || !player || board[idx(r,c)] !== player) return null;
  for (const [dr,dc] of DIRS) {
    let count = 1;
    for (const sign of [-1,1]) {
      let nr = r + dr * sign, nc = c + dc * sign;
      while (inside(nr,nc) && board[idx(nr,nc)] === player) { count += 1; nr += dr * sign; nc += dc * sign; }
    }
    if (count >= 5) return { player, cells: (() => {
      const cells = [[r,c]];
      for (const sign of [-1,1]) { let nr=r+dr*sign,nc=c+dc*sign; while(inside(nr,nc)&&board[idx(nr,nc)]===player){cells.push([nr,nc]);nr+=dr*sign;nc+=dc*sign;} }
      return cells;
    })() };
  }
  return null;
}

export function isDraw(board) { return board.every((v) => v !== EMPTY); }

function lineInfo(board, r, c, player) {
  let best = { count: 0, open: 0, pattern: 0 };
  for (const [dr,dc] of DIRS) {
    let count = 1, open = 0;
    for (const sign of [-1,1]) {
      let nr=r+dr*sign,nc=c+dc*sign;
      while (inside(nr,nc) && board[idx(nr,nc)] === player) { count += 1; nr += dr*sign; nc += dc*sign; }
      if (inside(nr,nc) && board[idx(nr,nc)] === EMPTY) open += 1;
    }
    const score = count >= 5 ? 10000000 : count === 4 ? (open === 2 ? 1000000 : open === 1 ? 120000 : 0)
      : count === 3 ? (open === 2 ? 18000 : open === 1 ? 1800 : 0)
      : count === 2 ? (open === 2 ? 900 : open === 1 ? 120 : 0) : (open === 2 ? 20 : 0);
    if (score > best.pattern) best = { count, open, pattern: score };
  }
  return best;
}

export function moveScore(board, r, c, player) {
  if (board[idx(r,c)] !== EMPTY) return -Infinity;
  const attack = lineInfo(board,r,c,player).pattern;
  const defend = lineInfo(board,r,c,other(player)).pattern * 0.92;
  const center = 14 - (Math.abs(7-r) + Math.abs(7-c));
  return attack + defend + center * 2;
}

export function candidateMoves(board, width = 12) {
  const occupied = [];
  for (let i=0;i<board.length;i+=1) if (board[i] !== EMPTY) occupied.push(i);
  if (!occupied.length) return [idx(7,7)];
  const set = new Set();
  for (const i of occupied) {
    const [r,c] = rc(i);
    for (let dr=-2;dr<=2;dr+=1) for (let dc=-2;dc<=2;dc+=1) {
      if (!dr && !dc) continue;
      const nr=r+dr,nc=c+dc;
      if (inside(nr,nc) && board[idx(nr,nc)] === EMPTY) set.add(idx(nr,nc));
    }
  }
  return [...set].map((i) => { const [r,c]=rc(i); return { index:i, r, c, score: moveScore(board,r,c,AI) + moveScore(board,r,c,HUMAN) }; })
    .sort((a,b) => b.score-a.score).slice(0,width);
}

const WINDOWS = (() => {
  const list=[];
  for (const [dr,dc] of DIRS) for (let r=0;r<SIZE;r+=1) for (let c=0;c<SIZE;c+=1) {
    const endR=r+dr*4,endC=c+dc*4;
    if (!inside(endR,endC)) continue;
    list.push(Array.from({length:5},(_,k)=>idx(r+dr*k,c+dc*k)));
  }
  return list;
})();

export function evaluate(board, perspective = AI) {
  let score=0;
  for (const cells of WINDOWS) {
    let a=0,b=0;
    for (const i of cells) { if (board[i]===AI) a+=1; else if (board[i]===HUMAN) b+=1; }
    if (a && b) continue;
    const val = (n) => [0,2,18,220,5200,1000000][n] || 0;
    if (a) score += val(a) * (perspective===AI?1:-1);
    if (b) score += val(b) * (perspective===AI?-1:1);
  }
  return score;
}

function orderedCandidates(board, player, width) {
  return candidateMoves(board, Math.max(width, 8)).map((m) => ({ ...m, score: moveScore(board,m.r,m.c,player) }))
    .sort((a,b)=>b.score-a.score).slice(0,width);
}

function search(board, side, perspective, depth, alpha, beta, deadline) {
  if (Date.now() > deadline) return evaluate(board,perspective);
  if (isDraw(board)) return 0;
  const candidates = orderedCandidates(board, side, depth >= 3 ? 10 : 8);
  if (!candidates.length) return 0;
  const maximizing = side === perspective;
  let best = maximizing ? -Infinity : Infinity;
  for (const move of candidates) {
    board[move.index] = side;
    let value;
    if (checkWin(board,move.r,move.c,side)) value = side === perspective ? 10000000 + depth : -10000000 - depth;
    else if (depth <= 1) value = evaluate(board,perspective);
    else value = search(board,other(side),perspective,depth-1,alpha,beta,deadline);
    board[move.index] = EMPTY;
    if (maximizing) { best=Math.max(best,value); alpha=Math.max(alpha,best); }
    else { best=Math.min(best,value); beta=Math.min(beta,best); }
    if (beta<=alpha || Date.now()>deadline) break;
  }
  return best;
}

/** 返回 {index,r,c,score,depth,elapsedMs} 或 null。 */
export function chooseMove(board, aiPlayer = AI, difficulty = 'normal', options = {}) {
  const cfg=DIFFICULTIES[difficulty]||DIFFICULTIES.normal;
  const started=Date.now(), deadline=started+(Number(options.timeMs)||cfg.timeMs);
  // 空盘没有邻近候选点，直接建议天元，保证「提示」在开局也可用。
  if (board.every((cell) => cell === EMPTY)) {
    const r = Math.floor(SIZE / 2), c = Math.floor(SIZE / 2), index = r * SIZE + c;
    return { index, r, c, score: 0, depth: 0, elapsedMs: Date.now() - started };
  }
  const candidates=orderedCandidates(board,aiPlayer,Math.max(14,cfg.width));
  if (!candidates.length) return null;
  // 必胜手优先。
  for (const m of candidates) { board[m.index]=aiPlayer; const win=checkWin(board,m.r,m.c,aiPlayer); board[m.index]=EMPTY; if(win)return {...m,score:10000000,depth:1,elapsedMs:Date.now()-started}; }
  // 再挡对手必胜手。
  for (const m of candidates) { board[m.index]=other(aiPlayer); const win=checkWin(board,m.r,m.c,other(aiPlayer)); board[m.index]=EMPTY; if(win)return {...m,score:9000000,depth:1,elapsedMs:Date.now()-started}; }
  let best=candidates[0], bestScore=-Infinity, reached=0;
  for (let depth=1;depth<=cfg.depth;depth+=1) {
    let iterationBest=null,iterationScore=-Infinity;
    const scored=[];
    for (const move of candidates) {
      if (Date.now()>deadline) break;
      board[move.index]=aiPlayer;
      const value=depth<=1?evaluate(board,aiPlayer):search(board,other(aiPlayer),aiPlayer,depth-1,-Infinity,Infinity,deadline);
      board[move.index]=EMPTY;
      scored.push({move,value});
      if(value>iterationScore){iterationScore=value;iterationBest=move;}
    }
    if(!iterationBest)break;
    best=iterationBest;bestScore=iterationScore;reached=depth;
    candidates.sort((a,b)=>(scored.find(x=>x.move===b)?.value??-Infinity)-(scored.find(x=>x.move===a)?.value??-Infinity));
    if(Date.now()>deadline)break;
  }
  if(cfg.noise){
    const noisy=candidates.slice(0,5).map(m=>({m,v:moveScore(board,m.r,m.c,aiPlayer)+Math.random()*cfg.noise*250000})).sort((a,b)=>b.v-a.v);
    if(noisy[0]&&reached<=1)best=noisy[0].m;
  }
  return {...best,score:bestScore,depth:reached,elapsedMs:Date.now()-started};
}
