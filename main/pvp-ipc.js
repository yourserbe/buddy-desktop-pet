'use strict';

/**
 * 联机 IPC 服务层（Batch 0 / T-B0-5）。
 *
 * `main/ipc.js` 只负责把 8 个 `IPC.PVP_*` 通道接到本模块的同名方法上；
 * `PVP_EVENT` 推送由 `PvpSession` 直推 `event.sender`（**不走** `winMgr.send()`）。
 *
 * 纪律：顶层不 require('electron')、不 require('ws')；全部依赖可注入，
 * 因此 `test/pvp-ipc.test.js` 可以在纯 Node 环境里验证 9 个通道的 ApiResult 形状。
 */

const {
  GAMES,
  MODES,
  LEAVE_REASONS,
  MESSAGE_TYPES,
  LOCAL_MESSAGE_TYPES,
  ERR_MESSAGES,
  parseLanTarget,
  isValidRoomCode,
  normalizeNick,
  validateParams,
  isObj,
  isStr
} = require('./pvp-protocol');
const { lazyWs } = require('./pvp-transport');
const { createDiscovery } = require('./pvp-discovery');
const { createPvpConfig } = require('./pvp-config');
const { createPvpRecords } = require('./pvp-records');
const { PvpSession } = require('./pvp-session');

/**
 * 构造带业务码的错误。
 * @param {string} code 错误码
 * @param {string} [message] 中文提示
 * @returns {Error} 错误
 */
function pvpError(code, message) {
  const error = new Error(message || ERR_MESSAGES[code] || code);
  error.code = code;
  return error;
}

/**
 * `pvp.hazardsSync` 关闭时的提示（§12.2 / K-20）。
 * 关闭时地牢合作**不可用**，**不得**降级为"弹幕不同步"。
 */
const HAZARDS_OFF_MESSAGE = '危险物同步未启用，地牢合作不可用';

/**
 * 惰性取地牢地图 id 白名单（凭证 mapId 校验用）。
 *
 * **兼容 Set 与数组**：`main/dungeon.js:144` 的 `MAP_IDS` 是
 * `Object.freeze(new Set(MAPS.map((m) => m.id)))`——是 **Set 不是数组**。
 * 早先这里只用 `Array.isArray` 判断，导致恒返回 null、**白名单从未生效**
 * （字符集合法但不存在的 mapId 如 `notamap` 能通过验签）。
 * `main/dungeon.js` 是零改动铁律，因此修复只落在本函数。
 *
 * @returns {string[]|null} 地图 id 数组；不可用返回 null（表示不做白名单）
 */
function dungeonMapIds() {
  try {
    // eslint-disable-next-line global-require
    const dungeon = require('./dungeon');
    const ids = dungeon.MAP_IDS;
    if (ids instanceof Set) return Array.from(ids);
    if (Array.isArray(ids)) return ids.slice();
    return null;
  } catch {
    return null;
  }
}

/**
 * 创建联机 IPC 服务。
 *
 * @param {object} [deps] 注入依赖
 * @returns {object} 服务对象（8 个 handler 方法 + getSession / dispose）
 */
function createPvpIpc(deps = {}) {
  const now = typeof deps.now === 'function' ? deps.now : Date.now;
  const randomBytes = deps.randomBytes || require('node:crypto').randomBytes;
  const appVersion = typeof deps.appVersion === 'string' ? deps.appVersion : '3.6.0';
  const eventChannel = typeof deps.eventChannel === 'string' ? deps.eventChannel : 'pvp:event';
  const wsAvailable = typeof deps.wsAvailable === 'function'
    ? deps.wsAvailable
    : () => Boolean(deps.ws || lazyWs());

  const config = deps.config || createPvpConfig({
    store: deps.store,
    randomBytes,
    wsAvailable
  });
  const records = deps.records || createPvpRecords({ store: deps.store, now, randomBytes });

  /** @type {PvpSession|null} 单实例会话 */
  let session = null;
  /** @type {object|null} 发现服务（按需创建） */
  let discovery = null;

  /** @returns {boolean} ws 是否可用 */
  function requireWs() {
    if (!wsAvailable()) throw pvpError('E_PVP_NO_WS');
    return true;
  }

  /** 校验联机总开关。 */
  function requireEnabled() {
    const flags = config.flags();
    if (!flags.enabled) throw pvpError('E_PVP_NOT_READY', '联机功能已关闭');
  }

  /** 单实例保护。 */
  function requireFree() {
    if (session && session.isAlive()) throw pvpError('E_PVP_BUSY');
  }

  /**
   * 地牢合作必须开启危险物事件化同步（§12.2 K-20）。
   * @param {unknown} game 游戏 id
   */
  function requireHazardsSync(game) {
    if (game !== 'dungeon') return;
    const flags = config.flags();
    if (!flags.hazardsSync) throw pvpError('E_PVP_NOT_READY', HAZARDS_OFF_MESSAGE);
  }

  /**
   * 构造会话依赖。
   * @param {object} sender 发起窗口
   * @returns {object} deps
   */
  function sessionDeps(sender) {
    return {
      ws: deps.ws,
      dgram: deps.dgram,
      crypto: deps.crypto,
      now,
      randomBytes,
      timers: deps.timers,
      appVersion,
      eventChannel,
      records,
      mapIds: Array.isArray(deps.mapIds) ? deps.mapIds : dungeonMapIds(),
      lanPort: config.get().lanPort,
      announceIntervalMs: deps.announceIntervalMs,
      sender
    };
  }

  /**
   * 建房。
   * @param {object} payload 请求
   * @param {object} event IPC 事件（取 event.sender）
   * @returns {Promise<object>} 房间信息
   */
  async function hostStart(payload = {}, event = {}) {
    requireEnabled();
    requireWs();
    requireFree();
    if (!GAMES.includes(payload.game)) throw pvpError('E_INVALID_ARG', '未知游戏');
    if (!isStr(payload.mode, 24) || !MODES[payload.game].includes(payload.mode)) {
      throw pvpError('E_INVALID_ARG', '未知模式');
    }
    requireHazardsSync(payload.game);
    const params = validateParams(payload.game, payload.params === undefined ? {} : payload.params);
    if (!params) throw pvpError('E_INVALID_ARG', '房间参数不合法');
    const nick = normalizeNick(
      payload.nick || config.get().nickname,
      randomBytes
    );

    session = new PvpSession({
      role: 'host',
      game: payload.game,
      mode: payload.mode,
      params,
      nick,
      sender: event && event.sender ? event.sender : null,
      deps: sessionDeps(event && event.sender ? event.sender : null)
    });
    session.bindSenderDestroyed();
    try {
      const info = await session.start();
      return info;
    } catch (error) {
      session.dispose();
      session = null;
      throw error;
    }
  }

  /**
   * 加入房间。
   * @param {object} payload 请求
   * @param {object} event IPC 事件
   * @returns {Promise<object>} 握手结果
   */
  async function join(payload = {}, event = {}) {
    requireEnabled();
    requireWs();
    requireFree();
    const via = payload.via === 'relay' ? 'relay' : 'lan';
    requireHazardsSync(payload.game);
    const nick = normalizeNick(payload.nick || config.get().nickname, randomBytes);
    /** @type {object} */
    let target;
    if (via === 'relay') {
      const serverUrl = config.get().serverUrl;
      if (!serverUrl) throw pvpError('E_PVP_NO_SERVER');
      if (!isValidRoomCode(payload.roomCode)) throw pvpError('E_PVP_ROOM_INVALID');
      target = { relayUrl: serverUrl, roomCode: payload.roomCode };
    } else {
      const parsed = parseLanTarget(
        typeof payload.host === 'string' && payload.host.includes(':')
          ? payload.host
          : `${payload.host || ''}:${payload.port || config.get().lanPort}`
      );
      if (!parsed) throw pvpError('E_PVP_BAD_ADDR');
      target = {
        host: parsed.host,
        port: parsed.port,
        roomCode: isValidRoomCode(payload.roomCode) ? payload.roomCode : undefined
      };
    }

    session = new PvpSession({
      role: 'guest',
      game: GAMES.includes(payload.game) ? payload.game : 'xiangqi',
      mode: isStr(payload.mode, 24) ? payload.mode : 'duel',
      params: {},
      nick,
      sender: event && event.sender ? event.sender : null,
      target,
      deps: sessionDeps(event && event.sender ? event.sender : null)
    });
    session.bindSenderDestroyed();
    try {
      const info = await session.start();
      return info;
    } catch (error) {
      session.dispose();
      session = null;
      throw error;
    }
  }

  /**
   * 扫描局域网房间。
   * @param {object} [payload] 请求
   * @returns {Promise<{rooms: object[], degraded: boolean}>} 扫描结果
   */
  async function discover(payload = {}) {
    requireEnabled();
    if (!discovery) discovery = createDiscovery({ dgram: deps.dgram });
    const windowMs = isObj(payload) ? payload.windowMs : undefined;
    return discovery.scan(windowMs);
  }

  /**
   * 渲染层 → 对端。
   * @param {object} payload `{t, d}`
   * @returns {{accepted: boolean, seq: number}} 结果
   */
  function send(payload = {}) {
    if (!session || !session.isAlive()) throw pvpError('E_PVP_NOT_READY');
    const t = payload.t;
    if (typeof t !== 'string') throw pvpError('E_PVP_PROTOCOL');
    if (!MESSAGE_TYPES.includes(t) && !LOCAL_MESSAGE_TYPES.includes(t)) {
      throw pvpError('E_PVP_PROTOCOL');
    }
    return session.sendToPeer(t, payload.d === undefined ? {} : payload.d);
  }

  /**
   * 离开会话。
   * @param {object} payload `{reason}`
   * @returns {{left: boolean}} 结果
   */
  function leave(payload = {}) {
    if (!session) return { left: false };
    const reason = LEAVE_REASONS.includes(payload.reason) ? payload.reason : 'quit';
    const left = session.leave(reason);
    session = null;
    return { left };
  }

  /** @returns {object} 联机配置 */
  function configGet() {
    return config.get();
  }

  /**
   * @param {object} payload 配置补丁
   * @returns {object} 写入后的配置
   */
  function configSet(payload = {}) {
    return config.set(payload);
  }

  /** @returns {{version: number, matches: object[], stats: object}} 战绩 */
  function recordsGet() {
    const data = records.get();
    return { version: data.version, matches: data.matches, stats: records.statsAll() };
  }

  /** @returns {PvpSession|null} 当前会话 */
  function getSession() {
    return session;
  }

  /** 销毁会话与发现服务。 */
  function dispose() {
    if (session) {
      session.dispose();
      session = null;
    }
    if (discovery) {
      discovery.stop();
      discovery = null;
    }
  }

  return {
    hostStart,
    join,
    discover,
    send,
    leave,
    configGet,
    configSet,
    recordsGet,
    getSession,
    dispose
  };
}

module.exports = {
  createPvpIpc,
  pvpError,
  dungeonMapIds,
  HAZARDS_OFF_MESSAGE
};
