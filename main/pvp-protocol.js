'use strict';

/**
 * 联机对战协议层（Batch 0 / T-B0-2）。
 *
 * 职责：
 *  - 统一信封 {v,t,s,r,f,d,n?} 的编码与校验；
 *  - 25 个线上消息类型 + 1 个仅本机（渲染层 → 自己主进程）的伪类型 coopSettle；
 *  - 19 个权威事件 kind（含协议增量 `hazardSpawn` / `playerHit` / `chestOpen`）与逐 kind 子 schema；
 *  - 危险物 4 种类型（bullet/fan/zone/beam）的初始参数必填护栏（事件化同步，客机本地确定性推进）；
 *  - `hit{targetUid}`（主机分配的敌机实例 uid，非类型 id）；
 *  - 房间码、私有/虚拟局域网地址护栏（含 Tailscale 100.64/10）、wss 中转地址白名单、昵称规范化、FNV-1a；
 *  - 速率限制器与连接上下文。
 *
 * 纪律：
 *  - 纯函数模块：顶层不 require('electron')、不 require('ws')、不做任何网络 I/O；
 *  - 校验失败一律返回 {ok:false, code, reason}，**不抛异常**；
 *  - 超长帧返回 fatal:true，调用方必须立即断开（不计入 10 条非法配额）。
 *
 * 所有时间与随机源通过参数注入（now / randomBytes），便于无显示器单测。
 */

const PROTO_VERSION = 1;
/** 单条消息字节上限（snap 除外）。 */
const MAX_MSG_BYTES = 4096;
/** snap 消息字节上限。 */
const MAX_SNAP_BYTES = 16384;
/** 序号上限（2^31-1）。 */
const MAX_SEQ = 2147483647;
/** 同一连接连续非法消息配额，超出即断开并判对端负。 */
const MAX_BAD_MESSAGES = 10;

/** 房间码：6 位 / 32 字符集，剔除易混淆的 0 O 1 I。 */
const ROOM_CODE_LENGTH = 6;
const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ROOM_CODE_RE = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/;

/** 局域网默认 TCP 端口 / UDP 发现端口 / 组播组。 */
const DEFAULT_LAN_PORT = 45731;
const DISCOVERY_PORT = 45732;
const DISCOVERY_MULTICAST = '239.255.42.99';
/** UDP 信标魔数与体积上限。 */
const BEACON_MAGIC = 'buddy-pvp';
const MAX_BEACON_BYTES = 512;

/** 联机支持的游戏 id。 */
const GAMES = Object.freeze(['xiangqi', 'gomoku', 'snake', 'thunder', 'dungeon']);
/** 每款游戏的联机模式白名单（单机模式键值不受影响）。 */
const MODES = Object.freeze({
  xiangqi: Object.freeze(['duel']),
  gomoku: Object.freeze(['duel']),
  snake: Object.freeze(['duel', 'scoreRush', 'shrink', 'coop']),
  thunder: Object.freeze(['endless']),
  dungeon: Object.freeze(['coop'])
});
/**
 * 每款游戏允许的房间参数键白名单。
 *
 * 棋类（Batch 1 / PRD §4.1 §4.2）：
 *  - `firstMove`：先手归属，`'host'`（房主先手）或 `'random'`（随机，默认）；
 *    实际先后手由主机在 `start.side` 中下发，双端只读，不各自掷骰（避免分叉）。
 *  - `timeLimitSec`：每步限时，`0` 表示不限；象棋默认 60、五子棋默认 30。
 *  - `gameLimitSec`：局时上限，`0` 表示不限；象棋默认 1200（20 分钟），五子棋不限。
 *  - `undoLeft`：每人悔棋次数，默认 2（**本批次不接线游戏侧逻辑**，仅随 params 双端一致）。
 */
const PARAM_KEYS = Object.freeze({
  xiangqi: Object.freeze(['firstMove', 'timeLimitSec', 'gameLimitSec', 'undoLeft']),
  gomoku: Object.freeze(['firstMove', 'timeLimitSec', 'gameLimitSec', 'undoLeft']),
  snake: Object.freeze(['aiCount', 'durationSec']),
  thunder: Object.freeze(['ship', 'armor', 'durationSec']),
  dungeon: Object.freeze(['mapId'])
});

/**
 * 参数取值范围护栏（§13 Q-J：雷霆联机时长默认 180 s，可调范围 60..600）。
 * 越界一律**拒绝**（不 clamp），由主机在建房时决定，双端校验规则一致。
 */
const PARAM_RANGES = Object.freeze({
  thunder: Object.freeze({ durationSec: Object.freeze([60, 600]) }),
  xiangqi: Object.freeze({
    timeLimitSec: Object.freeze([0, 60]),
    gameLimitSec: Object.freeze([0, 3600]),
    undoLeft: Object.freeze([0, 2])
  }),
  gomoku: Object.freeze({
    timeLimitSec: Object.freeze([0, 60]),
    gameLimitSec: Object.freeze([0, 3600]),
    undoLeft: Object.freeze([0, 2])
  })
});

/**
 * 参数枚举白名单（值必须是其中之一，否则整条 params 被拒）。
 * 棋类每步限时按 PRD 只允许 30 / 60 / 不限（0）。
 */
const PARAM_ENUMS = Object.freeze({
  xiangqi: Object.freeze({
    firstMove: Object.freeze(['host', 'random']),
    timeLimitSec: Object.freeze([0, 30, 60])
  }),
  gomoku: Object.freeze({
    firstMove: Object.freeze(['host', 'random']),
    timeLimitSec: Object.freeze([0, 30, 60])
  })
});

/** 雷霆联机默认时长（秒）。 */
const DEFAULT_THUNDER_DURATION_SEC = 180;
/**
 * 参数默认值：校验通过后补齐，保证双端拿到完全一致的参数。
 * 棋类默认值来自 PRD §4.1 / §4.2（先手随机；象棋每步 60 s + 局时 20 分钟；五子棋每步 30 s）。
 */
const DEFAULT_PARAMS = Object.freeze({
  thunder: Object.freeze({ durationSec: DEFAULT_THUNDER_DURATION_SEC }),
  xiangqi: Object.freeze({ firstMove: 'random', timeLimitSec: 60, gameLimitSec: 1200, undoLeft: 2 }),
  gomoku: Object.freeze({ firstMove: 'random', timeLimitSec: 30, gameLimitSec: 0, undoLeft: 2 })
});

/** 25 个线上消息类型白名单（§2.2）。 */
const MESSAGE_TYPES = Object.freeze([
  'hello', 'helloAck', 'join', 'joinReject', 'ready', 'start', 'move', 'undoReq', 'undoResp',
  'snap', 'input', 'hit', 'ev', 'score', 'dead', 'emote', 'leave', 'ping', 'pong',
  'recon', 'reconAck', 'coopCred', 'result', 'rematch', 'err'
]);

/**
 * 仅本机伪类型：渲染层 → 自己主进程，**永不上网**。
 * 设计文档 §7.4 让主机渲染层用 pvpSend({t:'coopSettle'}) 请求签发凭证，
 * 但 §2.2 的 25 个线上类型不含它；此处显式分离，避免污染线上白名单。
 */
const LOCAL_MESSAGE_TYPES = Object.freeze(['coopSettle']);

/** 18 个联机错误码（§2.4），与 main/constants.js 的 ERROR_CODES 逐字一致。 */
const ERR_CODES = Object.freeze([
  'E_PVP_NO_SERVER', 'E_PVP_UNREACHABLE', 'E_PVP_ROOM_INVALID', 'E_PVP_ROOM_FULL', 'E_PVP_VERSION',
  'E_PVP_REJECTED', 'E_PVP_TIMEOUT', 'E_PVP_RATE_LIMIT', 'E_PVP_BAD_ADDR', 'E_PVP_ILLEGAL_MOVE',
  'E_PVP_STATE_DIVERGED', 'E_PVP_PROTOCOL', 'E_PVP_CRED_INVALID', 'E_PVP_CRED_REPLAY',
  'E_PVP_CRED_EXPIRED', 'E_PVP_NOT_READY', 'E_PVP_BUSY', 'E_PVP_NO_WS'
]);

/** 错误码 → 中文提示（渲染层直接展示，不自行拼接）。 */
const ERR_MESSAGES = Object.freeze({
  E_PVP_NO_SERVER: '未配置中转服务器 · 可用 Tailscale/ZeroTier 组虚拟局域网后填写主机地址（支持 100.x 内网地址）',
  E_PVP_UNREACHABLE: '服务器不可达',
  E_PVP_ROOM_INVALID: '房间不存在或已过期',
  E_PVP_ROOM_FULL: '房间已满',
  E_PVP_VERSION: '对方版本不一致，请升级到 3.6.0',
  E_PVP_REJECTED: '对方拒绝',
  E_PVP_TIMEOUT: '网络超时',
  E_PVP_RATE_LIMIT: '尝试过于频繁，请 60 秒后重试',
  E_PVP_BAD_ADDR: '跨网请配置中转服务器',
  E_PVP_ILLEGAL_MOVE: '对方走法违规',
  E_PVP_STATE_DIVERGED: '对局状态不一致',
  E_PVP_PROTOCOL: '对方协议违规',
  E_PVP_CRED_INVALID: '对局凭证无效',
  E_PVP_CRED_REPLAY: '对局凭证已使用',
  E_PVP_CRED_EXPIRED: '对局凭证已过期',
  E_PVP_NOT_READY: '当前状态不允许该操作',
  E_PVP_BUSY: '已有进行中的联机会话',
  E_PVP_NO_WS: '联机模块不可用（缺少依赖）'
});

/**
 * 权威事件 kind 白名单（§2.3 / §4.5），共 19 个。
 * `hazardSpawn` / `playerHit` / `chestOpen` 为协议增量（危险物事件化、受伤反馈、战斗内宝箱）。
 */
const EV_KINDS = Object.freeze([
  'mobSpawn', 'mobDead', 'roomCleared', 'doorOpen', 'bossSpawn', 'bossDead', 'chestSpawn', 'chestOpen',
  'hazardSpawn', 'playerHit', 'playerDowned', 'playerRevived', 'playerLeft', 'snakeDead', 'snakeRespawn',
  'foodAdd', 'foodDel', 'zoneShrink', 'scoreAdd'
]);

/**
 * 危险物类型白名单（§0.4 ①）：**4 种类型 / 5 处生成点**。
 * 实测 `dungeon.js`：`fireHazardBullet:1849`（bullet）、`useBossSkill:1861/1891`（fan）、
 * `:1865`（zone）、`:1884`（beam）——白名单**不得**出现第 5 种。
 */
const HAZARD_TYPES = Object.freeze(['bullet', 'fan', 'zone', 'beam']);

/**
 * 每种危险物**必须**下发的字段（客机据此本地确定性推进到 `life` 结束）。
 * 缺字段即整条丢弃——否则客机无法复现轨迹，等于"弹幕不同步"。
 */
const HAZARD_REQUIRED = Object.freeze({
  bullet: Object.freeze(['angle', 'speed', 'radius', 'dmg', 'life']),
  fan: Object.freeze(['angle', 'radius', 'spread', 'warn', 'life', 'dmg']),
  zone: Object.freeze(['radius', 'warn', 'life', 'dmg']),
  beam: Object.freeze(['angle', 'rot', 'length', 'life', 'dmg'])
});

/** 对局内角色枚举（信封 `f` 同一套）。 */
const ROLES = Object.freeze(['h', 'g']);

/** 离开原因白名单。 */
const LEAVE_REASONS = Object.freeze(['surrender', 'window', 'quit', 'timeout']);
/** 结算结果白名单。 */
const OUTCOMES = Object.freeze(['win', 'lose', 'draw', 'coopWin', 'coopLose', 'retreat']);
/** 命中类型白名单。 */
const HIT_KINDS = Object.freeze(['bullet', 'melee', 'skill', 'hazard']);
/** 表情 id 上限（0..23 共 24 个）。 */
const EMOTE_COUNT = 24;

/** 敏感键：载荷中出现任一即整条丢弃（§2.1 / S-01）。 */
const SENSITIVE_KEYS = Object.freeze([
  'path', 'file', 'apiKey', 'token', 'secret', 'home', 'cwd', 'settings', 'chat', 'history'
]);

/** 战绩 metrics 键白名单（§5.4）。 */
const METRIC_KEYS = Object.freeze([
  'moves', 'durationSec', 'score', 'wave', 'kills', 'surviveTicks', 'length', 'snakeKills',
  'mapId', 'cleared', 'teamKills', 'dmgSharePct', 'chests'
]);

/**
 * 快照实体允许的字段（贪吃蛇蛇 / 地牢怪 / 地牢玩家共用超集，§0.4 ① A 类 + §4.3）。
 * `uid` 为主机分配的实例 id（地牢怪必需）；`id` 为**类型 id**（地牢）或蛇序号（贪吃蛇）。
 */
const ENT_KEYS = Object.freeze([
  'uid', 'id', 't', 'role', 'x', 'y', 'a', 'len', 'alive', 'score', 'hp', 'mhp', 'st',
  'dead', 'flash', 'cs', 'ct', 'ca', 'dt', 'da', 'ps', 'inv', 'acd', 'b', 'big', 'opened', 'path'
]);

/**
 * ev 子载荷字段类型规格（逐 kind 校验，未声明字段剥离）。
 * `id` 允许整数（贪吃蛇序号）或字符串（地牢怪物**类型** id）。
 */
const EV_FIELD_SPECS = Object.freeze({
  uid: Object.freeze({ type: 'int', min: 0, max: 99999 }),
  id: Object.freeze({ type: 'id' }),
  x: Object.freeze({ type: 'float', min: -100000, max: 100000 }),
  y: Object.freeze({ type: 'float', min: -100000, max: 100000 }),
  hp: Object.freeze({ type: 'int', min: 0, max: 999999 }),
  mhp: Object.freeze({ type: 'int', min: 0, max: 999999 }),
  isBoss: Object.freeze({ type: 'bool' }),
  big: Object.freeze({ type: 'bool' }),
  room: Object.freeze({ type: 'int', min: 0, max: 999 }),
  role: Object.freeze({ type: 'role' }),
  killerRole: Object.freeze({ type: 'role' }),
  byRole: Object.freeze({ type: 'role' }),
  dmg: Object.freeze({ type: 'float', min: 0, max: 9999 }),
  score: Object.freeze({ type: 'int', min: 0, max: 9999999 }),
  stage: Object.freeze({ type: 'int', min: 0, max: 999 }),
  radius: Object.freeze({ type: 'float', min: 0, max: 100000 }),
  type: Object.freeze({ type: 'enum', values: HAZARD_TYPES }),
  angle: Object.freeze({ type: 'float', min: -1000, max: 1000 }),
  speed: Object.freeze({ type: 'float', min: -10000, max: 10000 }),
  spread: Object.freeze({ type: 'float', min: 0, max: 1000 }),
  warn: Object.freeze({ type: 'int', min: 0, max: 600000 }),
  life: Object.freeze({ type: 'int', min: 0, max: 600000 }),
  rot: Object.freeze({ type: 'float', min: -100, max: 100 }),
  length: Object.freeze({ type: 'float', min: 0, max: 100000 })
});

/** ev 子载荷允许的字段并集（由 EV_FIELD_SPECS 推导，保留导出以兼容既有引用）。 */
const EV_SUB_KEYS = Object.freeze(Object.keys(EV_FIELD_SPECS));

/**
 * 逐 kind 的必填 / 可选字段表（§4.5 B 类事件 + §0.4 ① 危险物事件化）。
 * 地牢：`mobSpawn{uid,id,x,y,hp,mhp,isBoss?}`、`hazardSpawn{type,x,y,…}`、`playerHit{role,dmg}`、`chestOpen{byRole}`；
 * 贪吃蛇：设计未给子 schema，按 §4.3 快照字段推导（`snakeDead{id,role?}` 等）。
 */
const EV_SCHEMAS = Object.freeze({
  mobSpawn: Object.freeze({ required: ['uid', 'id', 'x', 'y', 'hp', 'mhp'], optional: ['isBoss'] }),
  mobDead: Object.freeze({ required: ['uid'], optional: ['killerRole'] }),
  roomCleared: Object.freeze({ required: ['room'], optional: [] }),
  doorOpen: Object.freeze({ required: ['room'], optional: [] }),
  bossSpawn: Object.freeze({ required: ['uid', 'id'], optional: [] }),
  bossDead: Object.freeze({ required: ['uid'], optional: [] }),
  chestSpawn: Object.freeze({ required: ['x', 'y'], optional: ['big'] }),
  chestOpen: Object.freeze({ required: ['byRole'], optional: [] }),
  hazardSpawn: Object.freeze({
    required: ['type', 'x', 'y'],
    optional: ['angle', 'speed', 'radius', 'dmg', 'life', 'spread', 'warn', 'rot', 'length']
  }),
  playerHit: Object.freeze({ required: ['role', 'dmg'], optional: [] }),
  playerDowned: Object.freeze({ required: ['role'], optional: [] }),
  playerRevived: Object.freeze({ required: ['role'], optional: ['hp'] }),
  playerLeft: Object.freeze({ required: ['role'], optional: [] }),
  snakeDead: Object.freeze({ required: ['id'], optional: ['role'] }),
  snakeRespawn: Object.freeze({ required: ['id'], optional: ['x', 'y'] }),
  foodAdd: Object.freeze({ required: ['id', 'x', 'y'], optional: [] }),
  foodDel: Object.freeze({ required: ['id'], optional: [] }),
  zoneShrink: Object.freeze({ required: ['stage', 'radius'], optional: [] }),
  scoreAdd: Object.freeze({ required: ['role', 'score'], optional: [] })
});


const NICK_RE = /^[\u4e00-\u9fa5A-Za-z0-9_]+$/;
const NICK_MAX = 12;
const APP_VERSION_RE = /^\d+\.\d+\.\d+$/;
const APP_VERSION_MAX = 16;
const SEED_RE = /^[0-9A-F]{8}$/;
const BOARD_HASH_RE = /^[0-9a-f]{8}$/;
const TOKEN_RE = /^[0-9a-f]{32}$/;
const NONCE_RE = /^[0-9a-f]{32}$/;
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;

/**
 * 地图 id 严格字符集（**值层面**护栏，S-4）。
 * 实测 6 张地图 id 为 `moss`/`bone`/`forge`/`frost`/`void`/`dragon`，全部满足本正则。
 */
const MAP_ID_RE = /^[a-z0-9_-]{1,32}$/;

/**
 * 值层面危险模式：路径分隔符、冒号、空白、控制字符、`..`。
 * 用于拦截 `C:\Users\huhang\secret`、`../../etc/passwd`、`192.168.1.5:45731` 这类
 * "键名合法但值泄露本机信息"的载荷（敏感键护栏只查键，不查值）。
 */
const UNSAFE_TEXT_RE = /[\/\\:\s\u0000-\u001f\u007f]|\.\./;

/** 快照实体蛇身折线点数上限（设计 §4.3）。 */
const MAX_ENT_PATH_POINTS = 24;

/** 速率限制（§2.3）：超限丢弃，不计入非法配额。 */
const RATE_LIMITS = Object.freeze({
  emote: Object.freeze({ max: 1, windowMs: 3000 }),
  input: Object.freeze({ max: 40, windowMs: 1000 }),
  snap: Object.freeze({ max: 20, windowMs: 1000 }),
  hit: Object.freeze({ max: 60, windowMs: 1000 }),
  all: Object.freeze({ max: 200, windowMs: 1000 })
});
/** 全局速率超限多少次后断开连接。 */
const RATE_LIMIT_DISCONNECT = 3;

// ───────────────────────── 基础校验辅助（§11.3，禁止各模块自写） ─────────────────────────

/** @returns {boolean} 是否为长度不超过 max 的字符串 */
function isStr(value, max) {
  return typeof value === 'string' && value.length <= max;
}

/** @returns {boolean} 是否为 [min,max] 内的整数 */
function isInt(value, min, max) {
  return Number.isInteger(value) && value >= min && value <= max;
}

/** @returns {boolean} 是否为 [min,max] 内的有限浮点数 */
function isFloat(value, min, max) {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
}

/** @returns {boolean} 是否为布尔值 */
function isBool(value) {
  return value === true || value === false;
}

/** @returns {boolean} 是否在白名单内 */
function isEnum(value, whitelist) {
  return Array.isArray(whitelist) && whitelist.includes(value);
}

/** @returns {boolean} 是否为非数组、非 null 的对象 */
function isObj(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** @returns {boolean} 是否为长度不超过 max 的数组 */
function isArr(value, max) {
  return Array.isArray(value) && value.length <= max;
}

/** @returns {boolean} 是否为长度 ≤256 且匹配正则的字符串 */
function matchRe(value, re) {
  return isStr(value, 256) && re.test(value);
}

/**
 * 值层面安全字符串：长度受限且不含路径分隔符 / 冒号 / 空白 / 控制字符 / `..`。
 * @param {unknown} value 待检测值
 * @param {number} max 最大长度
 * @returns {boolean} 是否安全
 */
function isSafeText(value, max) {
  return isStr(value, max) && !UNSAFE_TEXT_RE.test(value);
}

/**
 * 地图 id 值层面护栏（严格字符集）。
 * @param {unknown} value 待检测值
 * @returns {boolean} 是否为合法地图 id
 */
function isValidMapId(value) {
  return typeof value === 'string' && MAP_ID_RE.test(value);
}

/**
 * 返回只含 keys 的新对象（不修改入参）。
 * @param {object} obj 源对象
 * @param {string[]} keys 允许的键
 * @returns {object} 新对象
 */
function stripUnknown(obj, keys) {
  const out = {};
  if (!isObj(obj)) return out;
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(obj, key)) out[key] = obj[key];
  }
  return out;
}

/**
 * 递归检测敏感键（深度上限 4，防止恶意深层结构拖慢主进程）。
 *
 * @param {unknown} value 待检测值
 * @param {number} [depth] 当前深度
 * @param {string[]} [exempt] 顶层豁免键（仅协议自身声明的字段可用，如 `recon.token`）
 * @returns {boolean} 是否命中敏感键
 */
function hasSensitiveKey(value, depth = 0, exempt = []) {
  if (depth > 4) return false;
  if (Array.isArray(value)) return value.some((item) => hasSensitiveKey(item, depth + 1, exempt));
  if (!isObj(value)) return false;
  for (const key of Object.keys(value)) {
    if (SENSITIVE_KEYS.includes(key) && !(depth === 0 && exempt.includes(key))) return true;
    if (hasSensitiveKey(value[key], depth + 1, exempt)) return true;
  }
  return false;
}

/**
 * 敏感键护栏：命中即返回 null，调用方整条丢弃。
 * @param {object} obj 载荷
 * @returns {object|null} 原对象或 null
 */
function stripSensitive(obj) {
  return hasSensitiveKey(obj) ? null : obj;
}

/**
 * FNV-1a 32 位哈希，输出 8 位十六进制（棋盘/状态一致性校验用，非密码学强度）。
 * @param {string} str 输入字符串
 * @returns {string} 8 位小写十六进制
 */
function fnv1a32(str) {
  let hash = 0x811c9dc5;
  const text = String(str);
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

// ───────────────────────── 房间码 / 地址 / 昵称 ─────────────────────────

/**
 * 生成 6 位房间码：crypto.randomBytes(6)，按 byte & 31 映射（32 整除 256，无偏）。
 * @param {(n: number) => Buffer} randomBytes 随机源
 * @returns {string} 房间码
 */
function makeRoomCode(randomBytes) {
  const bytes = randomBytes(ROOM_CODE_LENGTH);
  let code = '';
  for (let i = 0; i < ROOM_CODE_LENGTH; i += 1) {
    code += ROOM_CODE_ALPHABET[bytes[i] & 31];
  }
  return code;
}

/** @returns {boolean} 是否为合法房间码 */
function isValidRoomCode(value) {
  return typeof value === 'string' && ROOM_CODE_RE.test(value);
}

/**
 * 可用的虚拟局域网地址判定（§3.8）：
 * 10/8、172.16/12、192.168/16、127/8（回环），
 * 以及 Tailscale 的 CGNAT 段 100.64/10（100.64.0.0 ~ 100.127.255.255）。
 * ZeroTier 默认可自定义 10.x 网段，已被 10/8 覆盖。
 * @param {string} host 主机地址（纯 IPv4 点分十进制）
 * @returns {boolean} 是否属于允许的虚拟 / 私有网段
 */
function isPrivateAddr(host) {
  if (typeof host !== 'string' || !host.trim()) return false;
  const parts = host.trim().split('.');
  if (parts.length !== 4) return false;
  const nums = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return false;
    const num = Number(part);
    if (num < 0 || num > 255) return false;
    nums.push(num);
  }
  const [a, b] = nums;
  if (a === 10) return true;
  if (a === 127) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  // Tailscale 100.64/10：跨网虚拟局域网直连使用的 CGNAT 地址段。
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

/**
 * 解析手动直连地址：仅接受私有 / 虚拟局域网 IPv4（含 100.64/10），端口 1024..65535（缺省 45731）。
 * @param {string} raw 用户输入
 * @returns {{host: string, port: number}|null} 解析结果，非法返回 null
 */
function parseLanTarget(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const text = raw.trim();
  let host = text;
  let port = DEFAULT_LAN_PORT;
  const colon = text.lastIndexOf(':');
  if (colon > -1) {
    host = text.slice(0, colon);
    const portText = text.slice(colon + 1);
    if (!/^\d{1,5}$/.test(portText)) return null;
    port = Number(portText);
  }
  if (!isPrivateAddr(host)) return null;
  if (!isInt(port, 1024, 65535)) return null;
  return { host: host.trim(), port };
}

/**
 * 中转地址白名单：**只接受 wss://**（§2.5 / Q-F，不提供 ws://）。
 * @param {string} url 地址
 * @returns {boolean} 是否合法
 */
function isValidRelayUrl(url) {
  if (typeof url !== 'string' || !url.trim()) return false;
  let parsed;
  try {
    parsed = new URL(url.trim());
  } catch {
    return false;
  }
  if (parsed.protocol !== 'wss:') return false;
  if (!parsed.hostname) return false;
  if (parsed.username || parsed.password) return false;
  return true;
}

/**
 * 昵称规范化：剥离控制字符 → 截断 12 → 正则校验 → 失败回落「玩家XXXX」。
 * @param {unknown} raw 原始昵称
 * @param {(n: number) => Buffer} randomBytes 随机源（回落名用）
 * @returns {string} 合法昵称（1..12 字符）
 */
function normalizeNick(raw, randomBytes) {
  if (typeof raw === 'string') {
    // 剥离 C0/C1 控制字符与换行，再截断。
    const cleaned = raw.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').slice(0, NICK_MAX);
    if (cleaned && NICK_RE.test(cleaned)) return cleaned;
  }
  const suffix = randomBytes(2).toString('hex').toUpperCase();
  return `玩家${suffix}`;
}

/** @returns {boolean} 是否为合法昵称（已规范化形态） */
function isValidNick(value) {
  return typeof value === 'string' && value.length >= 1 && value.length <= NICK_MAX && NICK_RE.test(value);
}

// ───────────────────────── 信封编解码与校验 ─────────────────────────

/**
 * 编码信封。
 * @param {string} t 消息类型
 * @param {string} r 房间码
 * @param {'h'|'g'} f 发送方角色
 * @param {number} s 序号
 * @param {object} d 载荷
 * @param {number} [n] 对端序号确认
 * @returns {string} JSON 文本帧
 */
function encode(t, r, f, s, d, n) {
  const env = { v: PROTO_VERSION, t, s, r, f, d: d === undefined ? {} : d };
  if (isInt(n, 0, MAX_SEQ)) env.n = n;
  return JSON.stringify(env);
}

/**
 * 敏感键护栏（带**路径级**豁免）。
 *
 * - `recon.token`（§2.3 会话令牌）与 `snap.ents[].path`（§4.3 蛇身折线）是协议自身声明的字段，
 *   必须豁免；**除此之外任何消息、任何位置的敏感键一律整条丢弃**。
 * - `snap` 只豁免 `d.ents[i].path` 这一个路径：`snap` 顶层 `path`、`snap.ev[].path`、
 *   `snap.ents[i].path` 内部嵌套的敏感键仍然丢弃。
 *
 * @param {object} d 载荷
 * @param {string} t 消息类型
 * @returns {boolean} 是否命中敏感键
 */
function payloadHasSensitiveKey(d, t) {
  if (t !== 'snap') {
    return hasSensitiveKey(d, 0, t === 'recon' ? ['token'] : []);
  }
  const { ents, ...rest } = d;
  // snap 顶层（含 ev[]、food[]、zone、room 等）照常全量扫描。
  if (hasSensitiveKey(rest, 0, [])) return true;
  if (!Array.isArray(ents)) return hasSensitiveKey(ents, 0, []);
  for (const ent of ents) {
    if (!isObj(ent)) continue; // 非对象交给后续 schema 校验拒绝
    const { path, ...entRest } = ent;
    if (hasSensitiveKey(entRest, 0, [])) return true;
    // path 本身必须是纯数字数组：内部若藏对象/敏感键同样丢弃。
    if (hasSensitiveKey(path, 0, [])) return true;
  }
  return false;
}

/**
 * 信封级校验（先于类型校验）。
 *
 * @param {string} raw 原始文本帧
 * @param {{role?: 'h'|'g', seqInMax?: number}} [ctx] 连接上下文
 * @returns {{ok: true, env: object, bytes: number}|{ok: false, code: string, reason: string, fatal?: boolean, version?: boolean}} 结果
 */
function validateEnvelope(raw, ctx = {}) {
  const reject = (reason, fatal) => {
    const result = { ok: false, code: 'E_PVP_PROTOCOL', reason };
    if (fatal) result.fatal = true;
    return result;
  };
  if (typeof raw !== 'string') return reject('not-string', true);
  const bytes = Buffer.byteLength(raw, 'utf8');
  // 先用最宽松的上限挡住内存攻击，再按类型细分。
  if (bytes > MAX_SNAP_BYTES) return reject('oversize', true);

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return reject('json');
  }
  if (!isObj(parsed)) return reject('not-object');

  const limit = parsed.t === 'snap' ? MAX_SNAP_BYTES : MAX_MSG_BYTES;
  if (bytes > limit) return reject('oversize', true);

  // §2.5：协议版本不一致 → 由会话回 err{E_PVP_VERSION} 并关闭连接；**不计入** 10 条非法配额。
  if (parsed.v !== PROTO_VERSION) {
    return { ok: false, code: 'E_PVP_VERSION', reason: 'version', version: true };
  }
  if (!MESSAGE_TYPES.includes(parsed.t)) return reject('type');
  if (!isInt(parsed.s, 0, MAX_SEQ)) return reject('seq');
  if (typeof ctx.seqInMax === 'number' && parsed.s <= ctx.seqInMax) return reject('seq');
  if (!matchRe(parsed.r, ROOM_CODE_RE)) return reject('room');
  if (parsed.f !== 'h' && parsed.f !== 'g') return reject('role');
  if (ctx.role && parsed.f === ctx.role) return reject('role');
  if (!isObj(parsed.d)) return reject('data');
  // 敏感键护栏（含 recon.token 与 snap.ents[].path 的路径级豁免）。
  if (payloadHasSensitiveKey(parsed.d, parsed.t)) return reject('sensitive');

  // 信封层剥离未声明字段（不报错、不计数）。
  const env = { v: PROTO_VERSION, t: parsed.t, s: parsed.s, r: parsed.r, f: parsed.f, d: parsed.d };
  if (isInt(parsed.n, 0, MAX_SEQ)) env.n = parsed.n;
  return { ok: true, env, bytes };
}

// ───────────────────────── 载荷校验 ─────────────────────────

/**
 * 校验并收敛房间参数（补齐默认值 + 范围护栏）。
 * @param {string} game 游戏 id
 * @param {unknown} params 参数
 * @returns {object|null} 收敛后的参数，非法返回 null
 */
function validateParams(game, params) {
  if (!isObj(params)) return null;
  const keys = PARAM_KEYS[game];
  if (!keys) return null;
  const ranges = PARAM_RANGES[game] || {};
  const enums = PARAM_ENUMS[game] || {};
  const out = {};
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(params, key)) continue;
    const value = params[key];
    const enumValues = enums[key];
    if (enumValues && !enumValues.includes(value)) return null;
    if (typeof value === 'string') {
      // 值层面护栏：mapId 走严格字符集；其余字符串参数（ship/armor/firstMove）禁止路径/地址形态。
      if (key === 'mapId') {
        if (!isValidMapId(value)) return null;
      } else if (!isSafeText(value, 32)) {
        return null;
      }
      out[key] = value;
    } else if (isBool(value)) {
      out[key] = value;
    } else if (isInt(value, 0, 100000)) {
      const range = ranges[key];
      // 越界直接拒绝（不 clamp）：Q-J 雷霆 durationSec 60..600。
      if (range && (value < range[0] || value > range[1])) return null;
      out[key] = value;
    } else {
      return null;
    }
  }
  // 补齐默认值：双端校验规则一致 → 双端拿到的参数完全相同（Q-J 默认 180 s；棋类见 PRD §4.1/§4.2）。
  const defaults = DEFAULT_PARAMS[game];
  if (defaults) {
    for (const key of Object.keys(defaults)) {
      if (!Object.prototype.hasOwnProperty.call(out, key)) out[key] = defaults[key];
    }
  }
  if (Buffer.byteLength(JSON.stringify(out), 'utf8') > 1024) return null;
  return out;
}

/**
 * 校验并收敛战绩 metrics。
 *
 * 值层面审计（S-4）：除 `mapId` 外全部字段为整数（0..99999999）或布尔，值本身不携带本机信息；
 * `mapId` 走严格字符集 `^[a-z0-9_-]{1,32}$`，杜绝 `C:\Users\...` / `../../etc/passwd` /
 * `192.168.1.5:45731` 被写进受害者 `records.json`。
 *
 * @param {unknown} metrics 原始 metrics
 * @returns {object|null} 收敛结果，非法返回 null
 */
function validateMetrics(metrics) {
  if (!isObj(metrics)) return null;
  const out = {};
  for (const key of METRIC_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(metrics, key)) continue;
    const value = metrics[key];
    if (key === 'mapId') {
      if (!isValidMapId(value)) return null;
      out[key] = value;
    } else if (key === 'cleared') {
      if (!isBool(value)) return null;
      out[key] = value;
    } else if (isInt(value, 0, 99999999)) {
      out[key] = value;
    } else {
      return null;
    }
  }
  if (Buffer.byteLength(JSON.stringify(out), 'utf8') > 1024) return null;
  return out;
}

/**
 * 校验并收敛快照实体（贪吃蛇蛇 / 地牢怪 / 地牢玩家共用超集）。
 * `uid` = 主机分配的实例 id；`id` = 类型 id（地牢，字符串）或蛇序号（贪吃蛇，整数）。
 * @param {unknown} ent 实体
 * @returns {object|null} 收敛结果，非法返回 null
 */
function validateEntity(ent) {
  if (!isObj(ent)) return null;
  const out = {};
  for (const key of ENT_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(ent, key)) continue;
    const value = ent[key];
    switch (key) {
      case 'uid':
        if (!isInt(value, 0, 99999)) return null;
        out.uid = value;
        break;
      case 'id':
        // 地牢：类型 id 字符串；贪吃蛇：蛇序号整数。字符串走值层面护栏（禁路径/地址形态）。
        if (isInt(value, 0, 99999)) out.id = value;
        else if (isSafeText(value, 24)) out.id = value;
        else return null;
        break;
      case 't':
      case 'st':
      case 'cs':
        if (!isSafeText(value, 16)) return null;
        out[key] = value;
        break;
      case 'role':
        if (!isEnum(value, ROLES)) return null;
        out.role = value;
        break;
      case 'x':
      case 'y':
        if (!isFloat(value, -100000, 100000)) return null;
        out[key] = value;
        break;
      case 'a':
      case 'ca':
      case 'da':
        if (!isFloat(value, -1000, 1000)) return null;
        out[key] = value;
        break;
      case 'len':
        if (!isInt(value, 0, 9999)) return null;
        out.len = value;
        break;
      case 'alive':
      case 'dead':
      case 'b':
      case 'ps':
      case 'inv':
      case 'big':
      case 'opened':
        if (!isBool(value)) return null;
        out[key] = value;
        break;
      case 'score':
        if (!isInt(value, 0, 9999999)) return null;
        out.score = value;
        break;
      case 'hp':
      case 'mhp':
        if (!isInt(value, 0, 999999)) return null;
        out[key] = value;
        break;
      case 'flash':
      case 'ct':
      case 'dt':
      case 'acd':
        // 表现/计时类字段：毫秒或闪烁强度，浮点即可。
        if (!isFloat(value, 0, 600000)) return null;
        out[key] = value;
        break;
      case 'path': {
        // 设计 §4.3：蛇身折线最多 24 点（信封层已做路径级敏感键豁免）。
        if (!isArr(value, MAX_ENT_PATH_POINTS)) return null;
        const path = [];
        for (const num of value) {
          if (!isFloat(num, -100000, 100000)) return null;
          path.push(num);
        }
        out.path = path;
        break;
      }
      default:
        break;
    }
  }
  return out;
}

/**
 * 按规格校验单个 ev 字段。
 * @param {unknown} value 字段值
 * @param {object} spec EV_FIELD_SPECS 中的一项
 * @returns {boolean} 是否合法
 */
function matchSpec(value, spec) {
  switch (spec.type) {
    case 'int':
      return isInt(value, spec.min, spec.max);
    case 'float':
      return isFloat(value, spec.min, spec.max);
    case 'bool':
      return isBool(value);
    case 'str':
      // 值层面护栏：ev 字符串字段不得携带路径/地址形态。
      return isSafeText(value, spec.max);
    case 'enum':
      return isEnum(value, spec.values);
    case 'role':
      return isEnum(value, ROLES);
    case 'id':
      return isInt(value, 0, 99999) || isSafeText(value, 24);
    default:
      return false;
  }
}

/**
 * 校验 ev 子载荷（**逐 kind** schema：必填缺失即丢弃，未声明字段剥离）。
 * `hazardSpawn` 额外按 `HAZARD_REQUIRED[type]` 要求确定性推进所需的全部初始参数。
 *
 * @param {unknown} raw 子载荷（含 kind 自身）
 * @param {string} kind 事件 kind
 * @returns {object|null} 收敛结果（不含 kind），非法返回 null
 */
function validateEvSub(raw, kind) {
  if (!isObj(raw)) return null;
  const schema = EV_SCHEMAS[kind];
  if (!schema) return null;
  const out = {};
  for (const key of schema.required) {
    if (!Object.prototype.hasOwnProperty.call(raw, key)) return null;
    const spec = EV_FIELD_SPECS[key];
    if (!spec || !matchSpec(raw[key], spec)) return null;
    out[key] = raw[key];
  }
  for (const key of schema.optional) {
    if (!Object.prototype.hasOwnProperty.call(raw, key)) continue;
    const spec = EV_FIELD_SPECS[key];
    if (!spec || !matchSpec(raw[key], spec)) return null;
    out[key] = raw[key];
  }
  if (kind === 'hazardSpawn') {
    const required = HAZARD_REQUIRED[out.type];
    if (!required) return null;
    for (const key of required) {
      if (!Object.prototype.hasOwnProperty.call(out, key)) return null;
    }
  }
  return out;
}

/**
 * 校验凭证形状（密码学验签在 pvp-coop-credential.js）。
 * @param {unknown} cred 凭证
 * @returns {object|null} 收敛结果，非法返回 null
 */
function validateCredShape(cred) {
  if (!isObj(cred)) return null;
  if (!isValidRoomCode(cred.roomCode)) return null;
  // 值层面护栏（S-4）：凭证 mapId 与战绩 metrics.mapId 同一套严格字符集。
  if (!isValidMapId(cred.mapId)) return null;
  if (!isInt(cred.hostKills, 0, 200) || !isInt(cred.guestKills, 0, 200)) return null;
  if (!isInt(cred.rooms, 0, 20) || !isInt(cred.chests, 0, 20)) return null;
  if (!isBool(cred.bossKilled) || !isBool(cred.cleared)) return null;
  if (!isInt(cred.ts, 0, Number.MAX_SAFE_INTEGER)) return null;
  if (!matchRe(cred.nonce, NONCE_RE)) return null;
  if (!isStr(cred.sig, 88) || !BASE64URL_RE.test(cred.sig)) return null;
  return {
    roomCode: cred.roomCode,
    mapId: cred.mapId,
    hostKills: cred.hostKills,
    guestKills: cred.guestKills,
    rooms: cred.rooms,
    chests: cred.chests,
    bossKilled: cred.bossKilled,
    cleared: cred.cleared,
    ts: cred.ts,
    nonce: cred.nonce,
    sig: cred.sig
  };
}

/**
 * 载荷校验（信封通过后调用）。
 *
 * @param {{t: string, d: object}} env 已通过信封校验的信封
 * @param {{now?: () => number, game?: string, historyLen?: number, lastK?: object}} [ctx] 上下文
 * @returns {{ok: true, d: object}|{ok: false, code: string, reason: string}} 结果
 */
function validatePayload(env, ctx = {}) {
  const reject = (reason) => ({ ok: false, code: 'E_PVP_PROTOCOL', reason });
  /**
   * §2.5：握手 proto 不一致 → 由会话回 err{E_PVP_VERSION} 并关闭连接；**不计入** 10 条非法配额。
   * @param {string} reason 原因
   * @returns {object} 结果
   */
  const versionReject = (reason) => ({ ok: false, code: 'E_PVP_VERSION', reason, version: true });
  const now = typeof ctx.now === 'function' ? ctx.now() : Date.now();
  const d = env && isObj(env.d) ? env.d : null;
  if (!d) return reject('data');
  const lastK = isObj(ctx.lastK) ? ctx.lastK : {};

  switch (env.t) {
    case 'hello': {
      if (!matchRe(d.appVersion, APP_VERSION_RE) || d.appVersion.length > APP_VERSION_MAX) return reject('appVersion');
      if (d.proto !== PROTO_VERSION) return versionReject('proto');
      if (!isValidNick(d.nick)) return reject('nick');
      const out = { appVersion: d.appVersion, proto: d.proto, nick: d.nick };
      if (Object.prototype.hasOwnProperty.call(d, 'roomCode')) {
        if (!isValidRoomCode(d.roomCode)) return reject('roomCode');
        out.roomCode = d.roomCode;
      }
      return { ok: true, d: out };
    }
    case 'helloAck': {
      if (!matchRe(d.appVersion, APP_VERSION_RE) || d.appVersion.length > APP_VERSION_MAX) return reject('appVersion');
      if (d.proto !== PROTO_VERSION) return versionReject('proto');
      if (!isValidRoomCode(d.roomCode)) return reject('roomCode');
      if (!isValidNick(d.hostNick)) return reject('hostNick');
      if (!isEnum(d.game, GAMES)) return reject('game');
      if (!isStr(d.mode, 24) || !MODES[d.game].includes(d.mode)) return reject('mode');
      const params = validateParams(d.game, d.params);
      if (!params) return reject('params');
      const out = {
        appVersion: d.appVersion, proto: d.proto, roomCode: d.roomCode, hostNick: d.hostNick,
        game: d.game, mode: d.mode, params
      };
      // §3.5：握手成功后主机下发会话令牌（仅内存，用于重连）。可选字段。
      if (Object.prototype.hasOwnProperty.call(d, 'sessionToken')) {
        if (!matchRe(d.sessionToken, TOKEN_RE)) return reject('sessionToken');
        out.sessionToken = d.sessionToken;
      }
      if (Object.prototype.hasOwnProperty.call(d, 'hostPubKey')) {
        if (!isStr(d.hostPubKey, 64) || !BASE64URL_RE.test(d.hostPubKey)) return reject('hostPubKey');
        out.hostPubKey = d.hostPubKey;
      } else if (d.game === 'dungeon') {
        // 地牢合作必须下发主机公钥，否则客机无法验签凭证。
        return reject('hostPubKey');
      }
      return { ok: true, d: out };
    }
    case 'join': {
      if (!isValidRoomCode(d.roomCode)) return reject('roomCode');
      if (!isValidNick(d.nick)) return reject('nick');
      if (!isEnum(d.game, GAMES)) return reject('game');
      if (!isStr(d.mode, 24) || !MODES[d.game].includes(d.mode)) return reject('mode');
      return { ok: true, d: { roomCode: d.roomCode, nick: d.nick, game: d.game, mode: d.mode } };
    }
    case 'joinReject':
    case 'err': {
      if (!isEnum(d.code, ERR_CODES)) return reject('code');
      if (!isStr(d.message, 64)) return reject('message');
      return { ok: true, d: { code: d.code, message: d.message } };
    }
    case 'ready': {
      if (!isBool(d.ready)) return reject('ready');
      return { ok: true, d: { ready: d.ready } };
    }
    case 'start': {
      if (!isInt(d.startAt, 0, Number.MAX_SAFE_INTEGER)) return reject('startAt');
      if (d.startAt > now + 10000) return reject('startAt');
      const game = ctx.game;
      const out = { startAt: d.startAt };
      if (Object.prototype.hasOwnProperty.call(d, 'seed')) {
        if (!matchRe(d.seed, SEED_RE)) return reject('seed');
        out.seed = d.seed;
      } else if (game === 'thunder') {
        return reject('seed');
      }
      const params = validateParams(game || 'xiangqi', d.params === undefined ? {} : d.params);
      if (!params) return reject('params');
      out.params = params;
      if (Object.prototype.hasOwnProperty.call(d, 'side')) {
        if (d.side !== 'first' && d.side !== 'second') return reject('side');
        out.side = d.side;
      }
      return { ok: true, d: out };
    }
    case 'move': {
      if (d.game !== 'xiangqi' && d.game !== 'gomoku') return reject('game');
      if (!isObj(d.mv)) return reject('mv');
      if (d.game === 'xiangqi') {
        if (!isInt(d.mv.from, 0, 89) || !isInt(d.mv.to, 0, 89)) return reject('mv');
      } else if (!isInt(d.mv.i, 0, 224)) {
        return reject('mv');
      }
      if (!matchRe(d.boardHash, BOARD_HASH_RE)) return reject('boardHash');
      if (!isInt(d.ply, 1, 9999)) return reject('ply');
      // 渲染层历史长度可选注入；主进程默认只做范围校验。
      if (typeof ctx.historyLen === 'number' && d.ply !== ctx.historyLen + 1) return reject('ply');
      const mv = d.game === 'xiangqi'
        ? { from: d.mv.from, to: d.mv.to }
        : { i: d.mv.i };
      return { ok: true, d: { game: d.game, mv, boardHash: d.boardHash, ply: d.ply } };
    }
    case 'undoReq': {
      if (!isInt(d.ply, 0, 9999)) return reject('ply');
      return { ok: true, d: { ply: d.ply } };
    }
    case 'undoResp': {
      if (!isBool(d.accept)) return reject('accept');
      if (!isInt(d.left, 0, 2)) return reject('left');
      return { ok: true, d: { accept: d.accept, left: d.left } };
    }
    case 'snap': {
      if (!isInt(d.k, 0, Number.MAX_SAFE_INTEGER)) return reject('k');
      if (typeof lastK.snap === 'number' && d.k <= lastK.snap) return reject('k');
      if (!isInt(d.tick, 0, Number.MAX_SAFE_INTEGER)) return reject('tick');
      if (!isInt(d.t, 0, 600000)) return reject('t');
      if (!isArr(d.ents, 64)) return reject('ents');
      const ents = [];
      for (const item of d.ents) {
        const ent = validateEntity(item);
        if (!ent) return reject('ents');
        ents.push(ent);
      }
      const out = { k: d.k, tick: d.tick, t: d.t, ents };
      if (Object.prototype.hasOwnProperty.call(d, 'ev')) {
        if (!isArr(d.ev, 16)) return reject('ev');
        const events = [];
        for (const item of d.ev) {
          if (!isObj(item) || !isEnum(item.kind, EV_KINDS)) return reject('ev');
          const sub = validateEvSub(item, item.kind);
          if (!sub) return reject('ev');
          events.push({ kind: item.kind, ...sub });
        }
        out.ev = events;
      }
      // §4.3 贪吃蛇：food 增量（新增/删除 id 列表）与缩圈阶段。
      if (Object.prototype.hasOwnProperty.call(d, 'food')) {
        if (!isArr(d.food, 32)) return reject('food');
        const food = [];
        for (const item of d.food) {
          if (!isObj(item)) return reject('food');
          const id = item.id;
          if (!isInt(id, 0, 99999)) return reject('food');
          const entry = { id };
          if (Object.prototype.hasOwnProperty.call(item, 'x')) {
            if (!isFloat(item.x, -100000, 100000)) return reject('food');
            entry.x = item.x;
          }
          if (Object.prototype.hasOwnProperty.call(item, 'y')) {
            if (!isFloat(item.y, -100000, 100000)) return reject('food');
            entry.y = item.y;
          }
          food.push(entry);
        }
        out.food = food;
      }
      if (Object.prototype.hasOwnProperty.call(d, 'zone')) {
        if (!isObj(d.zone)) return reject('zone');
        if (!isInt(d.zone.stage, 0, 999)) return reject('zone');
        if (!isFloat(d.zone.radius, 0, 100000)) return reject('zone');
        out.zone = { stage: d.zone.stage, radius: d.zone.radius };
      }
      // §0.4 ① A 类：地牢房间状态。
      if (Object.prototype.hasOwnProperty.call(d, 'room')) {
        if (!isObj(d.room)) return reject('room');
        const room = {};
        if (Object.prototype.hasOwnProperty.call(d.room, 'room')) {
          if (!isInt(d.room.room, 0, 999)) return reject('room');
          room.room = d.room.room;
        }
        for (const key of ['doorOpen', 'bossPhase2', 'bossEnraged']) {
          if (!Object.prototype.hasOwnProperty.call(d.room, key)) continue;
          if (!isBool(d.room[key])) return reject('room');
          room[key] = d.room[key];
        }
        for (const key of ['bossHp', 'bossMaxHp']) {
          if (!Object.prototype.hasOwnProperty.call(d.room, key)) continue;
          if (!isInt(d.room[key], 0, 999999)) return reject('room');
          room[key] = d.room[key];
        }
        out.room = room;
      }
      return { ok: true, d: out };
    }
    case 'input': {
      if (!isInt(d.k, 0, Number.MAX_SAFE_INTEGER)) return reject('k');
      if (typeof lastK.input === 'number' && d.k <= lastK.input) return reject('k');
      const out = { k: d.k };
      const hasDir = Object.prototype.hasOwnProperty.call(d, 'dir');
      const hasAng = Object.prototype.hasOwnProperty.call(d, 'ang');
      if (hasDir) {
        if (!isInt(d.dir, 0, 3)) return reject('dir');
        out.dir = d.dir;
      }
      if (hasAng) {
        if (!isFloat(d.ang, -Math.PI, Math.PI)) return reject('ang');
        out.ang = d.ang;
      }
      if (!hasDir && !hasAng) return reject('dir');
      if (Object.prototype.hasOwnProperty.call(d, 'fire')) {
        if (!isBool(d.fire)) return reject('fire');
        out.fire = d.fire;
      }
      return { ok: true, d: out };
    }
    case 'hit': {
      if (!isInt(d.k, 0, Number.MAX_SAFE_INTEGER)) return reject('k');
      // §0.4 ①：`targetUid` 是主机分配的敌机**实例** uid；`targetId`（类型 id）已废弃，缺失即丢弃。
      if (!isInt(d.targetUid, 0, 99999)) return reject('targetUid');
      if (!isInt(d.dmg, 1, 9999)) return reject('dmg');
      if (!isEnum(d.kind, HIT_KINDS)) return reject('kind');
      return { ok: true, d: { k: d.k, targetUid: d.targetUid, dmg: d.dmg, kind: d.kind } };
    }
    case 'ev': {
      if (!isEnum(d.kind, EV_KINDS)) return reject('kind');
      const sub = validateEvSub(d, d.kind);
      if (!sub) return reject('sub');
      return { ok: true, d: { kind: d.kind, ...sub } };
    }
    case 'score':
    case 'dead': {
      if (!isInt(d.score, 0, 9999999)) return reject('score');
      if (!isInt(d.wave, 0, 9999)) return reject('wave');
      if (!isInt(d.ticks, 0, 10000000)) return reject('ticks');
      if (!isInt(d.kills, 0, 99999)) return reject('kills');
      const out = { score: d.score, wave: d.wave, ticks: d.ticks, kills: d.kills };
      if (env.t === 'score') {
        if (!isBool(d.alive)) return reject('alive');
        out.alive = d.alive;
      }
      return { ok: true, d: out };
    }
    case 'emote': {
      if (!isInt(d.id, 0, EMOTE_COUNT - 1)) return reject('id');
      return { ok: true, d: { id: d.id } };
    }
    case 'leave': {
      if (!isEnum(d.reason, LEAVE_REASONS)) return reject('reason');
      return { ok: true, d: { reason: d.reason } };
    }
    case 'ping':
    case 'pong': {
      if (!isInt(d.ts, 0, Number.MAX_SAFE_INTEGER)) return reject('ts');
      return { ok: true, d: { ts: d.ts } };
    }
    case 'recon': {
      if (!matchRe(d.token, TOKEN_RE)) return reject('token');
      if (!isInt(d.lastS, 0, MAX_SEQ)) return reject('lastS');
      return { ok: true, d: { token: d.token, lastS: d.lastS } };
    }
    case 'reconAck': {
      if (!isObj(d.state)) return reject('state');
      if (Buffer.byteLength(JSON.stringify(d.state), 'utf8') > 8192) return reject('state');
      return { ok: true, d: { state: d.state } };
    }
    case 'coopCred': {
      const cred = validateCredShape(d.cred);
      if (!cred) return reject('cred');
      return { ok: true, d: { cred } };
    }
    case 'result': {
      if (!isEnum(d.outcome, OUTCOMES)) return reject('outcome');
      const metrics = validateMetrics(d.metrics === undefined ? {} : d.metrics);
      if (!metrics) return reject('metrics');
      return { ok: true, d: { outcome: d.outcome, metrics } };
    }
    case 'rematch':
      return { ok: true, d: {} };
    default:
      return reject('type');
  }
}

/**
 * 校验仅本机伪类型 coopSettle 的载荷（主机渲染层 → 主机主进程）。
 * @param {unknown} d 载荷
 * @returns {{ok: true, d: object}|{ok: false, code: string, reason: string}} 结果
 */
function validateLocalPayload(t, d) {
  const reject = (reason) => ({ ok: false, code: 'E_PVP_PROTOCOL', reason });
  if (t !== 'coopSettle') return reject('type');
  if (!isObj(d)) return reject('data');
  // 值层面护栏（S-4）：签发凭证的 mapId 与战绩同一套严格字符集。
  if (!isValidMapId(d.mapId)) return reject('mapId');
  if (!isInt(d.teamKills, 0, 200)) return reject('teamKills');
  if (!isInt(d.rooms, 0, 20)) return reject('rooms');
  if (!isInt(d.chests, 0, 20)) return reject('chests');
  if (!isBool(d.bossKilled) || !isBool(d.cleared)) return reject('flags');
  return {
    ok: true,
    d: {
      mapId: d.mapId, teamKills: d.teamKills, rooms: d.rooms,
      chests: d.chests, bossKilled: d.bossKilled, cleared: d.cleared
    }
  };
}

// ───────────────────────── 连接上下文与速率限制 ─────────────────────────

/**
 * 创建固定窗口速率限制器。
 * @param {() => number} [now] 时钟
 * @returns {{allow: function, noteOver: function, reset: function, overCount: number}} 限制器
 */
function createRateLimiter(now = Date.now) {
  const state = new Map();
  let overCount = 0;
  return {
    /**
     * @param {string} key 计数键
     * @param {number} max 窗口内上限
     * @param {number} windowMs 窗口长度
     * @returns {boolean} 是否放行
     */
    allow(key, max, windowMs) {
      const ts = now();
      const entry = state.get(key);
      if (!entry || ts - entry.start >= windowMs) {
        state.set(key, { start: ts, count: 1 });
        return true;
      }
      if (entry.count >= max) return false;
      entry.count += 1;
      return true;
    },
    /** @returns {number} 累计全局超限次数 */
    noteOver() {
      overCount += 1;
      return overCount;
    },
    reset() {
      state.clear();
      overCount = 0;
    },
    get overCount() {
      return overCount;
    }
  };
}

/**
 * 创建连接上下文（每条连接一个）。
 * @param {'h'|'g'} role 本端角色
 * @param {() => number} [now] 时钟
 * @returns {object} 上下文
 */
function createConnCtx(role, now = Date.now) {
  return {
    role,
    seqInMax: -1,
    badCount: 0,
    lastK: { snap: -1, input: -1 },
    limiter: createRateLimiter(now)
  };
}

/**
 * 校验并消费一条入站帧：信封 → 载荷 → 速率限制 → 非法配额。
 *
 * 版本不一致（信封 `v` 或握手 `proto`）返回 `version: true`：**不计入** 10 条非法配额，
 * 由会话层回 `err{E_PVP_VERSION}` 并关闭连接（§2.5）。
 *
 * @param {string} raw 原始帧
 * @param {object} ctx createConnCtx 的返回值
 * @param {{now?: () => number, game?: string, allowedTypes?: string[]}} [extra] 额外上下文
 * @returns {{ok: true, env: object}|{ok: false, code: string, reason: string, fatal?: boolean, drop?: boolean, version?: boolean}} 结果
 */
function consumeFrame(raw, ctx, extra = {}) {
  const now = typeof extra.now === 'function' ? extra.now : Date.now;
  const envResult = validateEnvelope(raw, ctx);
  if (!envResult.ok) {
    if (envResult.fatal || envResult.version) return envResult;
    ctx.badCount += 1;
    return { ...envResult, badCount: ctx.badCount };
  }
  const env = envResult.env;

  // 全局速率限制：超限 3 次即断开。
  if (!ctx.limiter.allow('all', RATE_LIMITS.all.max, RATE_LIMITS.all.windowMs)) {
    if (ctx.limiter.noteOver() >= RATE_LIMIT_DISCONNECT) {
      return { ok: false, code: 'E_PVP_RATE_LIMIT', reason: 'rate-all', fatal: true };
    }
    return { ok: false, code: 'E_PVP_RATE_LIMIT', reason: 'rate-all', drop: true };
  }
  // 分类型速率限制：超限丢弃，不计入非法配额。
  const typeLimit = RATE_LIMITS[env.t];
  if (typeLimit && !ctx.limiter.allow(env.t, typeLimit.max, typeLimit.windowMs)) {
    return { ok: false, code: 'E_PVP_RATE_LIMIT', reason: `rate-${env.t}`, drop: true };
  }

  const payloadResult = validatePayload(env, { now, game: extra.game, lastK: ctx.lastK });
  if (!payloadResult.ok) {
    // 版本不一致不计入配额（§2.5）。
    if (payloadResult.version) return payloadResult;
    ctx.badCount += 1;
    return { ...payloadResult, badCount: ctx.badCount };
  }

  // 握手前类型白名单（会话层注入，S-1）。
  // 不在白名单内的**协议合法**帧按非法帧处理并计入 10 条配额；必须放在清零之前，
  // 否则 `ctx.badCount = 0` 会把配额吃掉，对端可以无限刷握手前帧而不被断开。
  // 同时**不推进** `seqInMax` / `lastK` 水位：避免对端用一个高 seq 的垃圾帧
  // 把后续真正的握手帧打成「乱序」而自残。
  if (Array.isArray(extra.allowedTypes) && !extra.allowedTypes.includes(env.t)) {
    ctx.badCount += 1;
    return { ok: false, code: 'E_PVP_PROTOCOL', reason: 'pre-room', badCount: ctx.badCount };
  }

  // 合法消息：清零非法计数并推进序号/帧号水位。
  ctx.badCount = 0;
  ctx.seqInMax = env.s;
  if (env.t === 'snap') ctx.lastK.snap = payloadResult.d.k;
  if (env.t === 'input') ctx.lastK.input = payloadResult.d.k;
  return { ok: true, env: { ...env, d: payloadResult.d } };
}

/** @returns {boolean} 非法计数是否已达断开阈值 */
function shouldDisconnect(ctx) {
  return ctx.badCount >= MAX_BAD_MESSAGES;
}

module.exports = {
  PROTO_VERSION,
  MAX_MSG_BYTES,
  MAX_SNAP_BYTES,
  MAX_SEQ,
  MAX_BAD_MESSAGES,
  ROOM_CODE_LENGTH,
  ROOM_CODE_ALPHABET,
  ROOM_CODE_RE,
  DEFAULT_LAN_PORT,
  DISCOVERY_PORT,
  DISCOVERY_MULTICAST,
  BEACON_MAGIC,
  MAX_BEACON_BYTES,
  MAP_ID_RE,
  UNSAFE_TEXT_RE,
  MAX_ENT_PATH_POINTS,
  GAMES,
  MODES,
  PARAM_KEYS,
  PARAM_RANGES,
  PARAM_ENUMS,
  DEFAULT_PARAMS,
  DEFAULT_THUNDER_DURATION_SEC,
  MESSAGE_TYPES,
  LOCAL_MESSAGE_TYPES,
  ERR_CODES,
  ERR_MESSAGES,
  EV_KINDS,
  EV_FIELD_SPECS,
  EV_SCHEMAS,
  HAZARD_TYPES,
  HAZARD_REQUIRED,
  ROLES,
  LEAVE_REASONS,
  OUTCOMES,
  HIT_KINDS,
  EMOTE_COUNT,
  SENSITIVE_KEYS,
  METRIC_KEYS,
  ENT_KEYS,
  EV_SUB_KEYS,
  RATE_LIMITS,
  RATE_LIMIT_DISCONNECT,
  NICK_MAX,
  isStr,
  isInt,
  isFloat,
  isBool,
  isEnum,
  isObj,
  isArr,
  matchRe,
  isSafeText,
  isValidMapId,
  stripUnknown,
  hasSensitiveKey,
  payloadHasSensitiveKey,
  stripSensitive,
  fnv1a32,
  makeRoomCode,
  isValidRoomCode,
  isPrivateAddr,
  parseLanTarget,
  isValidRelayUrl,
  normalizeNick,
  isValidNick,
  encode,
  validateEnvelope,
  validatePayload,
  validateLocalPayload,
  validateParams,
  validateMetrics,
  validateEntity,
  validateEvSub,
  validateCredShape,
  createRateLimiter,
  createConnCtx,
  consumeFrame,
  shouldDisconnect
};
