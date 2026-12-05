/**
 * 渲染层联机客户端（Batch 0 / T-B0-6）。
 *
 * 封装 `buddyAPI.pvpSend` / `onPvpEvent`，维护连接状态机与 RTT 估计。
 *
 * 纪律：
 *  - 渲染层**零网络调用**：所有网络 I/O 在主进程（`main/pvp-*.js`）；
 *  - 本模块不出现任何 IPC 通道字符串，只调用 `window.buddyAPI` 的白名单方法；
 *  - 昵称 / 表情 / 提示文本一律 `textContent`，禁止 `innerHTML`。
 */

import { unwrap } from '../shared/ui.js';

/**
 * 7 种连接状态文案（互不重叠，由 test/pvp-static.test.js 断言）。
 * @type {Readonly<Object<string, string>>}
 */
export const CONNECTION_STATES = Object.freeze({
  idle: '未连接',
  connecting: '正在连接…',
  handshaking: '正在握手…',
  waiting: '等待对方加入',
  playing: '对局中',
  peerLost: '对方已断线，等待重连',
  failed: '连接失败'
});

/** 状态名白名单。 */
export const STATE_NAMES = Object.freeze(Object.keys(CONNECTION_STATES));

/** 主进程状态 → 渲染层 7 态映射。 */
const SESSION_STATE_MAP = Object.freeze({
  idle: 'idle',
  listening: 'waiting',
  connecting: 'connecting',
  handshaking: 'handshaking',
  waiting: 'waiting',
  starting: 'playing',
  playing: 'playing',
  finished: 'idle',
  peerLost: 'peerLost',
  reconnecting: 'peerLost',
  failed: 'failed',
  closed: 'idle'
});

/**
 * 创建联机客户端。
 * @param {object} [api] buddyAPI（缺省取 window.buddyAPI）
 * @returns {object} 客户端
 */
export function createPvpClient(api = (typeof window !== 'undefined' ? window.buddyAPI : null)) {
  /** @type {Set<function>} */
  const listeners = new Set();
  let unsubscribe = null;
  let state = 'idle';
  let rttMs = 0;
  let room = null;
  let peer = null;
  let lastError = null;
  let lastPingAt = 0;

  /**
   * 广播给订阅者。
   * @param {object} evt 事件
   */
  function emit(evt) {
    for (const listener of [...listeners]) {
      try {
        listener(evt);
      } catch {
        // 订阅者异常不影响主流程。
      }
    }
  }

  /**
   * 切换状态。
   * @param {string} next 目标状态名
   * @param {object} [extra] 附加信息
   */
  function setState(next, extra = {}) {
    const mapped = SESSION_STATE_MAP[next] || 'idle';
    state = mapped;
    emit({ type: 'state', state: mapped, label: CONNECTION_STATES[mapped], ...extra });
  }

  /**
   * 处理主进程推送。
   * @param {object} evt PVP_EVENT 负载
   */
  function handleEvent(evt) {
    if (!evt || typeof evt !== 'object') return;
    switch (evt.type) {
      case 'state':
        if (evt.room) room = evt.room;
        if (evt.peer) peer = evt.peer;
        if (evt.reason) lastError = { code: evt.reason, message: evt.message || '' };
        if (evt.state === 'coopSettleReady' || evt.state === 'coopSettleIssued') {
          emit(evt);
          return;
        }
        setState(evt.state || 'idle', { reason: evt.reason, message: evt.message, room, peer });
        return;
      case 'msg':
        emit(evt);
        return;
      case 'peerLost':
        setState('peerLost', { countdownSec: evt.countdownSec, message: evt.message });
        return;
      case 'peerBack':
        setState(evt.state || 'waiting', { message: evt.message });
        return;
      case 'error':
        lastError = { code: evt.reason || 'E_PVP_PROTOCOL', message: evt.message || '' };
        emit({ type: 'error', reason: lastError.code, message: lastError.message });
        return;
      case 'discovered':
        emit(evt);
        return;
      case 'closed':
        setState('idle', { reason: evt.reason });
        emit(evt);
        return;
      default:
        emit(evt);
    }
  }

  /** 订阅主进程推送（幂等）。 */
  function connect() {
    if (unsubscribe || !api || typeof api.onPvpEvent !== 'function') return;
    unsubscribe = api.onPvpEvent(handleEvent);
  }

  /** 取消订阅。 */
  function disconnect() {
    if (typeof unsubscribe === 'function') unsubscribe();
    unsubscribe = null;
  }

  /**
   * @param {function} cb 订阅回调
   * @returns {function} 取消订阅函数
   */
  function on(cb) {
    if (typeof cb !== 'function') return () => {};
    listeners.add(cb);
    return () => listeners.delete(cb);
  }

  /** @returns {Promise<object>} 联机配置 */
  async function configGet() {
    if (!api) return { ok: false, error: { code: 'E_PVP_NO_WS', message: '联机模块不可用' } };
    return unwrap(api.pvpConfigGet());
  }

  /**
   * @param {object} patch 配置补丁
   * @returns {Promise<object>} 写入后的配置
   */
  async function configSet(patch) {
    if (!api) return { ok: false, error: { code: 'E_PVP_NO_WS', message: '联机模块不可用' } };
    return unwrap(api.pvpConfigSet(patch || {}));
  }

  /**
   * @param {object} options 建房参数
   * @returns {Promise<object>} 房间信息
   */
  async function hostStart(options) {
    if (!api) return { ok: false, error: { code: 'E_PVP_NO_WS', message: '联机模块不可用' } };
    connect();
    setState('connecting');
    const result = await unwrap(api.pvpHostStart(options || {}));
    if (!result.ok) {
      lastError = result.error;
      setState('failed', { reason: result.error.code, message: result.error.message });
      return result;
    }
    room = {
      code: result.data.roomCode,
      game: result.data.game,
      mode: result.data.mode,
      params: result.data.params,
      hostNick: result.data.nick,
      guestNick: null,
      phase: 'waiting'
    };
    setState('waiting', { room });
    return result;
  }

  /**
   * @param {object} options 加入参数
   * @returns {Promise<object>} 握手结果
   */
  async function join(options) {
    if (!api) return { ok: false, error: { code: 'E_PVP_NO_WS', message: '联机模块不可用' } };
    connect();
    setState('connecting');
    const result = await unwrap(api.pvpJoin(options || {}));
    if (!result.ok) {
      lastError = result.error;
      setState('failed', { reason: result.error.code, message: result.error.message });
      return result;
    }
    room = {
      code: result.data.roomCode,
      game: result.data.game,
      mode: result.data.mode,
      params: result.data.params,
      hostNick: result.data.hostNick,
      guestNick: result.data.guestNick,
      phase: 'waiting'
    };
    peer = { nick: result.data.hostNick, ready: false };
    setState('waiting', { room, peer });
    return result;
  }

  /**
   * @param {number} [windowMs] 扫描窗口
   * @returns {Promise<object>} 房间列表
   */
  async function discover(windowMs) {
    if (!api) return { ok: false, error: { code: 'E_PVP_NO_WS', message: '联机模块不可用' } };
    return unwrap(api.pvpDiscover(windowMs));
  }

  /**
   * 发送已结构化的消息给对端。
   * @param {string} t 消息类型
   * @param {object} [d] 载荷
   * @returns {Promise<object>} 结果
   */
  async function send(t, d) {
    if (!api) return { ok: false, error: { code: 'E_PVP_NO_WS', message: '联机模块不可用' } };
    return unwrap(api.pvpSend(t, d || {}));
  }

  /**
   * @param {string} [reason] 离开原因
   * @returns {Promise<object>} 结果
   */
  async function leave(reason = 'quit') {
    if (!api) return { ok: false, error: { code: 'E_PVP_NO_WS', message: '联机模块不可用' } };
    const result = await unwrap(api.pvpLeave(reason));
    setState('idle');
    return result;
  }

  /** @returns {Promise<object>} 战绩 */
  async function recordsGet() {
    if (!api) return { ok: false, error: { code: 'E_PVP_NO_WS', message: '联机模块不可用' } };
    return unwrap(api.pvpRecordsGet());
  }

  /**
   * 记录一次 ping 发送时刻（供 RTT 估计）。
   * @param {number} ts 时间戳
   */
  function notePing(ts) {
    lastPingAt = ts;
  }

  /**
   * 记录一次 pong，回算 RTT。
   * @param {number} ts 回显时间戳
   */
  function notePong(ts) {
    if (!lastPingAt || ts < lastPingAt) return;
    rttMs = ts - lastPingAt;
    lastPingAt = 0;
  }

  return {
    connect,
    disconnect,
    on,
    configGet,
    configSet,
    hostStart,
    join,
    discover,
    send,
    leave,
    recordsGet,
    notePing,
    notePong,
    get state() { return state; },
    get label() { return CONNECTION_STATES[state] || CONNECTION_STATES.idle; },
    get rttMs() { return rttMs; },
    get room() { return room; },
    get peer() { return peer; },
    get lastError() { return lastError; }
  };
}
