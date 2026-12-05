/**
 * 回合制棋类联机核心（Batch 1 / T-B1-1，设计 §4.1）。
 *
 * **无权威端**：两端各自用 `engine.mjs` 独立校验走法与胜负，主进程不做任何棋类裁决。
 * 本模块是**纯 ESM**：零 DOM、零 IPC、零网络、零全局时钟（`now` 注入）、
 * 零 `Math.random`，因此可以在 Node 里直接 import 做单测与冒烟。
 *
 * 纪律：
 *  - 不 import 任何 `engine.mjs`（引擎由调用方以参数传入，避免把两款棋耦合进同一模块）；
 *  - 不出现任何 IPC 通道字符串、不出现 URL、不使用 `innerHTML` / 内联样式。
 *
 * 校验顺序（设计 §4.1「校验」列 + 「异常」列）：
 *  1. `ply` 与本地手数对不上 → **丢弃**（重复 / 乱序，不罚）；
 *  2. 不是对端回合 / 越界 / 引擎判非法 / 重复落子 → **非法走法，发送方判负**；
 *  3. `boardHash` 与本地 `applyMove` 结果不符 → **状态分叉，本局判和**。
 */

/** 校验结论。 */
export const VERDICT = Object.freeze({
  /** 校验通过，已落子。 */
  OK: 'ok',
  /** 重复 / 乱序 / 对局已结束 → 丢弃，不罚。 */
  DISCARD: 'discard',
  /** 非法走法 → 发送方判负。 */
  ILLEGAL: 'illegal',
  /** boardHash 不符 → 本局判和。 */
  DIVERGED: 'diverged'
});

/** 判负 / 判和 / 判胜的原因码（写入 `result` 的 reason，供 UI 与测试断言）。 */
export const REASON = Object.freeze({
  GAME: 'game',
  TURN: 'turn',
  ILLEGAL: 'illegal',
  DIVERGED: 'diverged',
  STEP_TIMEOUT: 'stepTimeout',
  GAME_TIMEOUT: 'gameTimeout',
  SURRENDER: 'surrender',
  ENGINE: 'engine'
});

/**
 * FNV-1a 32 位哈希，输出 8 位十六进制。
 *
 * **必须与 `main/pvp-protocol.js` 的 `fnv1a32` 逐位一致**：
 * 渲染层算的 `boardHash` 要能通过主进程 `BOARD_HASH_RE = /^[0-9a-f]{8}$/` 校验。
 *
 * @param {string} str 输入
 * @returns {string} 8 位十六进制
 */
export function fnv1a32(str) {
  let hash = 0x811c9dc5;
  const text = String(str);
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * 棋盘规范化（哈希前必须做，保证双端同形）。
 *
 * 为什么要规范化而不是直接 `board.join('')`：
 *  - 象棋空格是 `''`、五子棋空格是 `0`，但历史遗留代码里也可能出现 `null` / `undefined`；
 *    `join` 会把 `null`/`undefined` 渲染成空串，与 `''` 恰好同形——这里**显式**统一，
 *    避免将来某端改成 `null` 时哈希悄悄漂移；
 *  - 稀疏数组（hole）在 `join` 下会少字符，长度对不上就必须拒绝，不能算出一个"看起来合法"的哈希。
 *
 * @param {Array} board 棋盘
 * @param {number} cells 期望格数
 * @returns {string[]|null} 规范化后的字符串数组；形状不对返回 null
 */
export function normalizeBoard(board, cells) {
  if (!Array.isArray(board) || board.length !== cells) return null;
  const out = new Array(cells);
  for (let i = 0; i < cells; i += 1) {
    const value = board[i];
    out[i] = value === null || value === undefined ? '' : String(value);
  }
  return out;
}

/**
 * 计算棋盘哈希（FNV-1a 32 over 规范化后的 `join('')`）。
 * @param {Array} board 棋盘
 * @param {number} cells 期望格数
 * @returns {string|null} 8 位十六进制；棋盘形状不对返回 null
 */
export function hashBoard(board, cells) {
  const norm = normalizeBoard(board, cells);
  if (!norm) return null;
  return fnv1a32(norm.join(''));
}

/**
 * 构造象棋适配器（引擎由调用方注入，保持本模块零引擎依赖）。
 * @param {object} engine `renderer/xiangqi/engine.mjs`
 * @returns {object} 适配器
 */
export function createXiangqiAdapter(engine) {
  const { RED, BLACK, initialBoard, isLegalMove, applyMove, gameResult, pieceColor } = engine;
  return {
    game: 'xiangqi',
    cells: 90,
    /** `sides[0]` 是先手（象棋红先）。 */
    sides: Object.freeze([RED, BLACK]),
    initialBoard,
    /**
     * 走法是否合法：越界 / 不是自己的子 / 引擎判非法（含自照、将帅照面）→ false。
     * @param {Array} board 走子前棋盘
     * @param {{from: number, to: number}} mv 走法
     * @param {string} side 走子方
     * @returns {boolean} 是否合法
     */
    isLegal(board, mv, side) {
      if (!mv || !Number.isInteger(mv.from) || !Number.isInteger(mv.to)) return false;
      if (mv.from < 0 || mv.from >= 90 || mv.to < 0 || mv.to >= 90) return false;
      if (pieceColor(board[mv.from]) !== side) return false;
      return isLegalMove(board, mv.from, mv.to);
    },
    /**
     * @param {Array} board 走子前棋盘
     * @param {{from: number, to: number}} mv 走法
     * @returns {Array} 走子后棋盘
     */
    apply(board, mv) {
      return applyMove(board, { from: mv.from, to: mv.to });
    },
    /**
     * 走完后判定胜负（走 `engine.gameResult`，`sideToMove` 为**对方**）。
     * @param {Array} boardAfter 走子后棋盘
     * @param {{from: number, to: number}} mv 走法
     * @param {string} side 走子方
     * @returns {{over: boolean, winner: (string|null), cells: number[][]}} 判定
     */
    judge(boardAfter, mv, side) {
      const other = side === RED ? BLACK : RED;
      const verdict = gameResult(boardAfter, other);
      if (verdict === null) return { over: false, winner: null, cells: [] };
      return { over: true, winner: verdict === 'draw' ? 'draw' : verdict, cells: [] };
    },
    /** @param {{from: number, to: number}} mv 走法 @returns {object} 协议 mv */
    toWire(mv) { return { from: mv.from, to: mv.to }; },
    /** @param {object} mv 协议 mv @returns {{from: number, to: number}} 走法 */
    fromWire(mv) {
      if (!mv || typeof mv !== 'object') return null;
      return { from: mv.from, to: mv.to };
    }
  };
}

/**
 * 构造五子棋适配器（引擎由调用方注入）。
 * @param {object} engine `renderer/gomoku/engine.mjs`
 * @returns {object} 适配器
 */
export function createGomokuAdapter(engine) {
  const { SIZE, EMPTY, HUMAN, AI, initialBoard, cloneBoard, checkWin, isDraw } = engine;
  const cells = SIZE * SIZE;
  return {
    game: 'gomoku',
    cells,
    /** `sides[0]` 是先手（五子棋黑先）。 */
    sides: Object.freeze([HUMAN, AI]),
    initialBoard,
    /**
     * 落子是否合法：越界 / **该点已有棋子（重复落子）** → false。
     * 不引入禁手规则（避免与单机规则分叉，PRD §4.2）。
     * @param {Array} board 落子前棋盘
     * @param {{i: number}} mv 落子
     * @param {number} side 落子方
     * @returns {boolean} 是否合法
     */
    isLegal(board, mv) {
      if (!mv || !Number.isInteger(mv.i)) return false;
      if (mv.i < 0 || mv.i >= cells) return false;
      return board[mv.i] === EMPTY;
    },
    /**
     * @param {Array} board 落子前棋盘
     * @param {{i: number}} mv 落子
     * @param {number} side 落子方
     * @returns {Array} 落子后棋盘
     */
    apply(board, mv, side) {
      const next = cloneBoard(board);
      next[mv.i] = side;
      return next;
    },
    /**
     * 落子后判定胜负（`checkWin` 五连 / `isDraw` 棋盘满）。
     * @param {Array} boardAfter 落子后棋盘
     * @param {{i: number}} mv 落子
     * @param {number} side 落子方
     * @returns {{over: boolean, winner: (number|string|null), cells: number[][]}} 判定
     */
    judge(boardAfter, mv, side) {
      const r = Math.floor(mv.i / SIZE);
      const c = mv.i % SIZE;
      const win = checkWin(boardAfter, r, c, side);
      if (win) return { over: true, winner: side, cells: win.cells };
      if (isDraw(boardAfter)) return { over: true, winner: 'draw', cells: [] };
      return { over: false, winner: null, cells: [] };
    },
    /** @param {{i: number}} mv 落子 @returns {object} 协议 mv */
    toWire(mv) { return { i: mv.i }; },
    /** @param {object} mv 协议 mv @returns {{i: number}} 落子 */
    fromWire(mv) {
      if (!mv || typeof mv !== 'object') return null;
      return { i: mv.i };
    }
  };
}

/**
 * 创建回合制联机对局核心。
 *
 * @param {object} adapter 适配器（`createXiangqiAdapter` / `createGomokuAdapter`）
 * @param {{now?: function}} [options] 注入项
 * @returns {object} 对局核心
 */
export function createBoardPvp(adapter, options = {}) {
  const now = typeof options.now === 'function' ? options.now : Date.now;
  const { cells, sides } = adapter;
  if (!Number.isInteger(cells) || cells <= 0) throw new TypeError('adapter.cells 必须为正整数');
  if (!Array.isArray(sides) || sides.length !== 2) throw new TypeError('adapter.sides 必须为 2 元数组');

  let board = adapter.initialBoard();
  let side = sides[0];
  /** @type {Array<{board: Array, side: *, mv: object, hash: string}>} */
  let history = [];
  /** @type {{winner: *, cells: number[][], reason: string}|null} */
  let result = null;
  let mySide = null;
  let peerSide = null;
  let params = { timeLimitSec: 0, gameLimitSec: 0 };
  let startedAt = 0;
  let stepDeadline = 0;
  let gameDeadline = 0;

  /** @returns {string|null} 当前棋盘哈希 */
  function hashOf(target) {
    return hashBoard(target, cells);
  }

  /** @param {*} value 某一方 @returns {*} 对方 */
  function otherOf(value) {
    return value === sides[0] ? sides[1] : sides[0];
  }

  /** 重置每步 / 整局截止时间。 */
  function armDeadlines(base) {
    const step = Number(params.timeLimitSec) || 0;
    const total = Number(params.gameLimitSec) || 0;
    stepDeadline = step > 0 ? base + step * 1000 : 0;
    gameDeadline = total > 0 ? startedAt + total * 1000 : 0;
  }

  /** 落子并推进回合（调用方已确认校验通过）。 */
  function commit(mv, mover) {
    const before = board;
    const next = adapter.apply(board, mv, mover);
    const nextHash = hashOf(next);
    history.push({ board: before, side: mover, mv, hash: nextHash });
    board = next;
    side = otherOf(mover);
    armDeadlines(now());
    const judged = adapter.judge(board, mv, mover);
    if (judged.over) {
      result = { winner: judged.winner, cells: judged.cells || [], reason: REASON.ENGINE };
    }
    return nextHash;
  }

  return {
    /**
     * 开局 / 重开。
     * @param {{mySide: *, params?: object, startedAt?: number}} init 初始化
     * @returns {object} 快照
     */
    begin(init = {}) {
      board = adapter.initialBoard();
      side = sides[0];
      history = [];
      result = null;
      mySide = init.mySide === undefined ? sides[0] : init.mySide;
      peerSide = otherOf(mySide);
      const given = init.params && typeof init.params === 'object' ? init.params : {};
      params = {
        timeLimitSec: Number(given.timeLimitSec) || 0,
        gameLimitSec: Number(given.gameLimitSec) || 0
      };
      startedAt = Number.isFinite(init.startedAt) ? init.startedAt : now();
      armDeadlines(startedAt);
      return this.snapshot();
    },

    /** @returns {object} 只读快照（board / history 均为副本） */
    snapshot() {
      return {
        game: adapter.game,
        board: board.slice(),
        side,
        mySide,
        peerSide,
        ply: history.length,
        hash: hashOf(board),
        // `board` 是**走子前**的棋盘：渲染层用它算棋谱名称，未来 `rollbackTo(ply)` 也靠它重建。
        history: history.map((item) => ({
          board: item.board.slice(),
          side: item.side,
          mv: { ...item.mv },
          hash: item.hash
        })),
        result: result ? { winner: result.winner, cells: result.cells.map((cell) => cell.slice()), reason: result.reason } : null,
        params: { ...params },
        stepDeadline,
        gameDeadline
      };
    },

    /** @returns {boolean} 是否轮到本端 */
    isMyTurn() {
      return result === null && mySide !== null && side === mySide;
    },

    /** @returns {boolean} 对局是否已结束 */
    isOver() {
      return result !== null;
    },

    /** @returns {number} 已走手数 */
    ply() {
      return history.length;
    },

    /** @returns {string|null} 当前棋盘哈希 */
    hash() {
      return hashOf(board);
    },

    /**
     * 本端走子：校验 → 落子 → 返回要发给对端的 `move` 载荷。
     *
     * @param {object} mv 走法（象棋 `{from,to}`；五子棋 `{i}`）
     * @returns {{verdict: string, reason?: string, payload?: object, over?: boolean}} 结果
     */
    localMove(mv) {
      if (result !== null) return { verdict: VERDICT.DISCARD, reason: 'over' };
      if (mySide === null) return { verdict: VERDICT.DISCARD, reason: 'notStarted' };
      if (side !== mySide) return { verdict: VERDICT.ILLEGAL, reason: REASON.TURN };
      if (!adapter.isLegal(board, mv, mySide)) return { verdict: VERDICT.ILLEGAL, reason: REASON.ILLEGAL };
      const nextHash = commit(mv, mySide);
      return {
        verdict: VERDICT.OK,
        payload: {
          game: adapter.game,
          mv: adapter.toWire(mv),
          boardHash: nextHash,
          ply: history.length
        },
        over: result !== null
      };
    },

    /**
     * 处理对端 `move` 消息：**独立校验**，不信任对端。
     *
     * @param {{game: string, mv: object, boardHash: string, ply: number}} d 已通过协议层校验的载荷
     * @returns {{verdict: string, reason?: string, expected?: string, got?: string, over?: boolean}} 结果
     */
    remoteMove(d) {
      if (result !== null) return { verdict: VERDICT.DISCARD, reason: 'over' };
      if (!d || typeof d !== 'object') return { verdict: VERDICT.DISCARD, reason: 'badPayload' };
      // 对局类型与房间不符：语义级协议违规，按非法走法处理（发送方判负）。
      if (d.game !== adapter.game) return { verdict: VERDICT.ILLEGAL, reason: REASON.GAME };
      // ply 对不上：重复 / 乱序 → 丢弃（设计 §4.1「异常」列），不罚。
      if (!Number.isInteger(d.ply)) return { verdict: VERDICT.DISCARD, reason: 'badPly' };
      if (d.ply <= history.length) return { verdict: VERDICT.DISCARD, reason: 'dup' };
      if (d.ply > history.length + 1) return { verdict: VERDICT.DISCARD, reason: 'order' };
      const mv = adapter.fromWire(d.mv);
      if (!mv) return { verdict: VERDICT.ILLEGAL, reason: REASON.ILLEGAL };
      // 不是对端的回合 → 非法走法（发送方判负）。
      if (side !== peerSide) return { verdict: VERDICT.ILLEGAL, reason: REASON.TURN };
      if (!adapter.isLegal(board, mv, peerSide)) return { verdict: VERDICT.ILLEGAL, reason: REASON.ILLEGAL };
      const next = adapter.apply(board, mv, peerSide);
      const expected = hashOf(next);
      // boardHash 交叉校验：分叉原因不明 → 本局作废并判和。
      if (expected !== d.boardHash) {
        return { verdict: VERDICT.DIVERGED, reason: REASON.DIVERGED, expected, got: d.boardHash };
      }
      commit(mv, peerSide);
      return { verdict: VERDICT.OK, over: result !== null };
    },

    /**
     * 强制写入结果（分叉判和 / 超时判负 / 认输）。
     * @param {*} winner 胜方（`sides` 之一或 `'draw'`）
     * @param {string} reason 原因码
     * @returns {object} 快照
     */
    forceResult(winner, reason) {
      if (result === null) result = { winner, cells: [], reason };
      return this.snapshot();
    },

    /**
     * 本端视角的结算 outcome（写入 `result.outcome`，**发送方视角**）。
     * @returns {'win'|'lose'|'draw'|null} outcome
     */
    myOutcome() {
      if (result === null) return null;
      if (result.winner === 'draw') return 'draw';
      return result.winner === mySide ? 'win' : 'lose';
    },

    /**
     * 轮询超时（每步限时 → 判负；局时上限 → 判和）。
     *
     * @param {number} [at] 当前时刻（缺省取注入时钟）
     * @returns {{type: string, loser?: *, reason: string}|null} 超时事件；无超时返回 null
     */
    tick(at) {
      if (result !== null || startedAt === 0) return null;
      const ts = Number.isFinite(at) ? at : now();
      // 局时上限优先：双方均未胜 → 判和。
      if (gameDeadline > 0 && ts >= gameDeadline) {
        result = { winner: 'draw', cells: [], reason: REASON.GAME_TIMEOUT };
        return { type: REASON.GAME_TIMEOUT, reason: REASON.GAME_TIMEOUT };
      }
      if (stepDeadline > 0 && ts >= stepDeadline) {
        const loser = side;
        result = { winner: otherOf(loser), cells: [], reason: REASON.STEP_TIMEOUT };
        return { type: REASON.STEP_TIMEOUT, loser, reason: REASON.STEP_TIMEOUT };
      }
      return null;
    },

    /** @returns {{timeLimitSec: number, gameLimitSec: number}} 当前参数 */
    params() {
      return { ...params };
    }
  };
}
