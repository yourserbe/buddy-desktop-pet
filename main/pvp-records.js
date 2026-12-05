'use strict';

/**
 * 联机战绩（Batch 0 / T-B0-4）。
 *
 * - 落盘 `userData/pvp/records.json`（`main/store.js` 的 `FILE_KEYS.pvpRecords`）；
 * - 最多保留 200 局，超出丢弃最旧；
 * - **红线**：记录中不得出现 IP、端口、文件路径、房间码、用户目录（§5.4 / S-08）。
 *   房间码只参与 `id` 的哈希派生，随后立即丢弃。
 *
 * 纪律：纯 Node，顶层不 require('electron')；store / now / randomBytes 均可注入。
 */

const {
  GAMES,
  MODES,
  OUTCOMES,
  validateMetrics,
  normalizeNick,
  fnv1a32,
  isInt,
  isStr
} = require('./pvp-protocol');

/** 战绩文件结构版本。 */
const RECORDS_VERSION = 1;
/** 最多保留局数。 */
const MAX_MATCHES = 200;
/** 战绩 id 形态（fnv1a32 的 8 位小写十六进制）。 */
const RECORD_ID_RE = /^[0-9a-f]{8}$/;
/** 落盘允许的顶层键（其余一律剥离）。 */
const RECORD_KEYS = Object.freeze([
  'id', 'ts', 'game', 'mode', 'via', 'outcome', 'opponent', 'metrics', 'reconnects'
]);
/** 隐私红线键：序列化后出现任一即视为实现缺陷（由 test/pvp-records.test.js 断言）。 */
const PRIVACY_FORBIDDEN_KEYS = Object.freeze([
  'ip', 'port', 'path', 'code', 'home', 'host', 'roomCode', 'token', 'file', 'cwd'
]);

/**
 * 收敛并脱敏一条战绩。
 *
 * **id 稳定性（S-5）**：`id` 只在 `append()`（即房间码还在的那一刻）计算一次并随记录持久化；
 * 复读 / `get()` 时**不得重算**——否则房间码已不在记录里，`seed` 退化为 `''+ts+game`，
 * 会导致 id 跨复读漂移、且同 ts+game 的不同房间撞 id。
 *
 * @param {object} raw 原始记录（可含 roomCode，仅用于派生 id；或已含持久化的 id）
 * @param {{now?: () => number, randomBytes?: function}} [deps] 注入项
 * @returns {object|null} 合法记录；非法返回 null
 */
function sanitizeRecord(raw, deps = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const now = typeof deps.now === 'function' ? deps.now() : Date.now();
  const randomBytes = deps.randomBytes || require('node:crypto').randomBytes;

  if (!GAMES.includes(raw.game)) return null;
  if (!isStr(raw.mode, 24) || !MODES[raw.game].includes(raw.mode)) return null;
  if (raw.via !== 'lan' && raw.via !== 'relay') return null;
  if (!OUTCOMES.includes(raw.outcome)) return null;
  const ts = isInt(raw.ts, 0, Number.MAX_SAFE_INTEGER) ? raw.ts : now;
  const metrics = validateMetrics(raw.metrics === undefined ? {} : raw.metrics);
  if (!metrics) return null;
  const reconnects = isInt(raw.reconnects, 0, 99) ? raw.reconnects : 0;
  const opponent = normalizeNick(raw.opponent, randomBytes);

  // id = fnv1a32(roomCode + ts + game)；房间码只参与哈希，不落盘。
  // 若记录里已带合法 id（复读路径），**原样保留**，绝不重算。
  const seed = `${typeof raw.roomCode === 'string' ? raw.roomCode : ''}${ts}${raw.game}`;
  const id = typeof raw.id === 'string' && RECORD_ID_RE.test(raw.id) ? raw.id : fnv1a32(seed);
  return {
    id,
    ts,
    game: raw.game,
    mode: raw.mode,
    via: raw.via,
    outcome: raw.outcome,
    opponent,
    metrics,
    reconnects
  };
}

/**
 * 创建战绩服务。
 * @param {{store?: object, now?: () => number, randomBytes?: function}} [deps] 注入项
 * @returns {{get: function, append: function, clear: function, stats: function, statsAll: function}} 服务
 */
function createPvpRecords(deps = {}) {
  const store = deps.store || null;
  const now = typeof deps.now === 'function' ? deps.now : Date.now;
  const randomBytes = deps.randomBytes || require('node:crypto').randomBytes;
  const STORE_KEY = 'pvpRecords';

  /** 内存兜底：store 不可用（精简测试桩）时仍可工作。 */
  let memory = { version: RECORDS_VERSION, matches: [] };

  function readFile() {
    if (store && typeof store.read === 'function') {
      const data = store.read(STORE_KEY, null);
      if (data && typeof data === 'object' && Array.isArray(data.matches)) {
        return { version: RECORDS_VERSION, matches: data.matches.slice() };
      }
      return { version: RECORDS_VERSION, matches: [] };
    }
    return { version: RECORDS_VERSION, matches: memory.matches.slice() };
  }

  function writeFile(data) {
    memory = { version: RECORDS_VERSION, matches: data.matches.slice() };
    if (store && typeof store.write === 'function') {
      store.write(STORE_KEY, memory);
    }
  }

  /** @returns {{version: number, matches: object[]}} 全部战绩（最旧在前） */
  function get() {
    const data = readFile();
    // 读盘后二次脱敏：防止历史脏数据把敏感键带进渲染层。
    const matches = [];
    for (const item of data.matches) {
      const clean = sanitizeRecord(item, { now, randomBytes });
      if (clean) matches.push(clean);
    }
    return { version: RECORDS_VERSION, matches: matches.slice(-MAX_MATCHES) };
  }

  /**
   * 追加一局。
   * @param {object} rec 原始记录
   * @returns {object|null} 落盘后的记录；非法返回 null
   */
  function append(rec) {
    const clean = sanitizeRecord(rec, { now, randomBytes });
    if (!clean) return null;
    const data = readFile();
    data.matches.push(clean);
    // 超出 200 局丢弃最旧。
    while (data.matches.length > MAX_MATCHES) data.matches.shift();
    writeFile(data);
    return clean;
  }

  /** 清空全部战绩。 */
  function clear() {
    writeFile({ version: RECORDS_VERSION, matches: [] });
  }

  /**
   * 单款游戏统计。
   * @param {object[]} matches 战绩数组（最旧在前）
   * @param {string} game 游戏 id
   * @returns {{win: number, lose: number, draw: number, rate: number, bestStreak: number, curStreak: number}} 统计
   */
  function computeStats(matches, game) {
    let win = 0;
    let lose = 0;
    let draw = 0;
    let bestStreak = 0;
    let curStreak = 0;
    for (const item of matches) {
      if (item.game !== game) continue;
      const isWin = item.outcome === 'win' || item.outcome === 'coopWin';
      const isDraw = item.outcome === 'draw';
      if (isWin) {
        win += 1;
        curStreak += 1;
        if (curStreak > bestStreak) bestStreak = curStreak;
      } else {
        if (isDraw) draw += 1;
        else lose += 1;
        curStreak = 0;
      }
    }
    const total = win + lose + draw;
    return {
      win,
      lose,
      draw,
      rate: total > 0 ? Math.round((win / total) * 1000) / 1000 : 0,
      bestStreak,
      curStreak
    };
  }

  /**
   * @param {string} game 游戏 id
   * @returns {object} 该游戏统计
   */
  function stats(game) {
    return computeStats(get().matches, game);
  }

  /** @returns {Object<string, object>} 全部游戏统计 */
  function statsAll() {
    const matches = get().matches;
    const out = {};
    for (const game of GAMES) out[game] = computeStats(matches, game);
    return out;
  }

  return { get, append, clear, stats, statsAll };
}

module.exports = {
  RECORDS_VERSION,
  MAX_MATCHES,
  RECORD_ID_RE,
  RECORD_KEYS,
  PRIVACY_FORBIDDEN_KEYS,
  sanitizeRecord,
  createPvpRecords
};
