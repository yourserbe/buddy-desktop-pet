'use strict';

/**
 * 联机会话与房间状态机（Batch 0 / T-B0-4）。
 *
 * 职责：
 *  - 主机：建房（房间码 + Ed25519 临时密钥对）、监听、UDP 宣告、握手、准备、开局、签发凭证；
 *  - 客机：连接、hello 握手、pin 主机公钥、验签凭证、上报输入；
 *  - 双方：入站帧校验（信封 + 载荷 + 速率 + 非法配额）、序号、心跳、断线与重连窗口；
 *  - `PVP_EVENT` 由本会话**直推 `event.sender`**（绕过 `winMgr.send()`，`main/windows.js` 零改动）。
 *
 * 纪律（§14 铁律 1）：
 *  - **顶层不 require('electron')、不 require('ws')**；
 *  - `ws` / `dgram` / `crypto` / `now` / `random` / `randomBytes` / `store` / `timers` / `sender` 全部可注入，
 *    因此可以在无显示器的 Node 环境里跑双实例测试。
 */

const {
  PROTO_VERSION,
  MAX_BAD_MESSAGES,
  MESSAGE_TYPES,
  LOCAL_MESSAGE_TYPES,
  ERR_MESSAGES,
  GAMES,
  MODES,
  DEFAULT_LAN_PORT,
  encode,
  validatePayload,
  validateLocalPayload,
  createConnCtx,
  consumeFrame,
  shouldDisconnect,
  makeRoomCode,
  isValidRoomCode,
  normalizeNick,
  isValidNick,
  parseLanTarget,
  isValidRelayUrl,
  validateParams
} = require('./pvp-protocol');
const { createLanTransport, createWsClient, lazyWs, wsMissingError } = require('./pvp-transport');
const { createDiscovery } = require('./pvp-discovery');
const coopCredential = require('./pvp-coop-credential');

/** 心跳参数（§2.6）。 */
const PING_INTERVAL_MS = 1000;
const PONG_TIMEOUT_MS = 3000;
const MAX_PONG_MISSES = 3;
/** 握手 / 加入超时。 */
const HANDSHAKE_TIMEOUT_MS = 5000;
/** 重连窗口：回合制 120s / 实时 30s。 */
const RECONNECT_WINDOW_TURN_MS = 120 * 1000;
const RECONNECT_WINDOW_REALTIME_MS = 30 * 1000;
/** 客机自动重连退避（秒）与最大次数。 */
const RECONNECT_BACKOFF_MS = Object.freeze([500, 1000, 2000, 4000, 8000]);
const MAX_RECONNECT_ATTEMPTS = 5;
/** 房间空闲过期（中转侧语义，此处用于主机自清）。 */
const ROOM_IDLE_TTL_MS = 10 * 60 * 1000;
/** 协议违规关闭码。 */
const CLOSE_PROTOCOL = 4002;
/** 超限帧关闭码。 */
const CLOSE_OVERSIZE = 1009;

/** 回合制游戏集合（决定重连窗口长度）。 */
const TURN_BASED_GAMES = Object.freeze(['xiangqi', 'gomoku']);

/**
 * 房间建立前（握手完成前）允许通过的消息类型。
 *
 * 其余类型一律按**非法帧**处理（计入 10 条配额、不改变任何状态）——防止对端仅用一帧
 * `ready` / `start` / `coopCred` / `snap` 就在 `this.room === null` 时打崩主进程（S-1）。
 * `helloAck` 完成握手；`joinReject` / `err` 结束握手；`ping` / `pong` 只回帧不改状态；
 * `leave` 表示对端在握手前离开（`finish()` 对 `room === null` 安全）。
 */
const PRE_ROOM_TYPES = Object.freeze(['helloAck', 'joinReject', 'err', 'ping', 'pong', 'leave']);

/** 会话状态名白名单。 */
const STATES = Object.freeze([
  'idle', 'listening', 'connecting', 'handshaking', 'waiting', 'starting', 'playing',
  'finished', 'peerLost', 'reconnecting', 'failed', 'closed'
]);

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
 * 默认定时器实现（可注入替换，便于无显示器确定性测试）。
 * @returns {object} 定时器集合
 */
function defaultTimers() {
  return {
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (id) => clearTimeout(id),
    setInterval: (fn, ms) => setInterval(fn, ms),
    clearInterval: (id) => clearInterval(id)
  };
}

class PvpSession {
  /**
   * @param {object} opts 会话选项
   * @param {'host'|'guest'} opts.role 角色
   * @param {string} opts.game 游戏 id
   * @param {string} opts.mode 模式
   * @param {object} [opts.params] 房间参数
   * @param {string} [opts.nick] 昵称
   * @param {object} opts.sender 发起窗口的 WebContents（或测试替身）
   * @param {{host?: string, port?: number, relayUrl?: string, roomCode?: string}} [opts.target] 客机目标
   * @param {object} opts.deps 注入依赖
   */
  constructor(opts = {}) {
    const deps = opts.deps || {};
    this.role = opts.role === 'guest' ? 'guest' : 'host';
    this.roleChar = this.role === 'host' ? 'h' : 'g';
    this.game = GAMES.includes(opts.game) ? opts.game : 'xiangqi';
    this.mode = MODES[this.game].includes(opts.mode) ? opts.mode : MODES[this.game][0];
    this.params = validateParams(this.game, opts.params === undefined ? {} : opts.params) || {};
    this.nick = normalizeNick(opts.nick, deps.randomBytes || require('node:crypto').randomBytes);
    this.sender = opts.sender || null;
    this.target = opts.target || {};

    this.deps = deps;
    this.now = typeof deps.now === 'function' ? deps.now : Date.now;
    this.randomBytes = deps.randomBytes || require('node:crypto').randomBytes;
    this.crypto = deps.crypto || require('node:crypto');
    this.timers = deps.timers || defaultTimers();
    this.appVersion = typeof deps.appVersion === 'string' ? deps.appVersion : '3.6.0';
    this.eventChannel = typeof deps.eventChannel === 'string' ? deps.eventChannel : 'pvp:event';
    this.records = deps.records || null;
    this.mapIds = Array.isArray(deps.mapIds) ? deps.mapIds : null;

    this.id = `${this.role}-${this.now()}-${this.randomBytes(4).toString('hex')}`;
    this.state = 'idle';
    this.via = this.target.relayUrl ? 'relay' : 'lan';
    this.disposed = false;

    /** @type {object|null} 房间信息 */
    this.room = null;
    /** @type {object|null} 当前对端链路 */
    this.link = null;
    /** @type {object|null} 传输层（主机为 LanTransport） */
    this.transport = null;
    /** @type {object|null} UDP 发现 */
    this.discovery = null;
    /** @type {function|null} 停止宣告 */
    this.stopAnnounce = null;
    /** @type {object|null} 主机临时密钥对 */
    this.keyPair = null;
    /** @type {object|null} 客机 pin 的主机公钥 */
    this.pinnedHostPubKey = null;
    /** @type {Set<string>} 已用 nonce（仅内存） */
    this.usedNonces = new Set();
    /** @type {object|null} 客机暂存待结算凭证（仅内存） */
    this.pendingCred = null;
    /** @type {string|null} 会话令牌（仅内存） */
    this.token = null;

    this.seqOut = 0;
    this.ctx = createConnCtx(this.roleChar, this.now);
    this.missCount = 0;
    this.pongPending = false;
    this.pongToken = 0;
    this.reconnects = 0;
    this.peerLostAt = null;
    this.reconDeadline = null;
    this.lastActiveAt = this.now();
    this.lastMetrics = {};
    this.lastOutcome = null;
    /** @type {Map<string, any>} 定时器句柄 */
    this.timerHandles = new Map();
    /** @type {Array<{t: string, d: object}>} 出站记录（测试观测用） */
    this.sentLog = [];
    /** @type {Array<object>} 推送记录（测试观测用） */
    this.eventLog = [];
    /** @type {Error|null} 最近一次被 try/catch 兜底捕获的内部异常（测试观测用） */
    this.lastError = null;
  }

  // ───────────────────────── 生命周期 ─────────────────────────

  /**
   * 启动会话。
   * @returns {Promise<object>} 主机返回房间信息；客机返回握手结果
   */
  async start() {
    if (this.disposed) throw pvpError('E_PVP_NOT_READY', '会话已销毁');
    if (this.state !== 'idle') throw pvpError('E_PVP_BUSY');

    if (this.role === 'host') return this.startHost();
    return this.startGuest();
  }

  /**
   * 主机建房。
   * @returns {Promise<object>} 房间信息
   */
  async startHost() {
    const wsMod = this.deps.ws || lazyWs();
    if (!wsMod) throw wsMissingError();

    const roomCode = makeRoomCode(this.randomBytes);
    this.keyPair = coopCredential.generateKeyPair(this.crypto);
    this.token = this.randomBytes(16).toString('hex');
    this.room = {
      code: roomCode,
      game: this.game,
      mode: this.mode,
      params: this.params,
      hostNick: this.nick,
      guestNick: null,
      hostReady: false,
      guestReady: false,
      phase: 'waiting',
      createdAt: this.now(),
      lastActiveAt: this.now()
    };

    this.transport = createLanTransport({ ws: wsMod });
    this.transport.onConnection((link) => this.onHostConnection(link));
    const preferred = Number.isInteger(this.deps.lanPort) ? this.deps.lanPort : DEFAULT_LAN_PORT;
    const port = await this.transport.start(preferred);

    this.discovery = createDiscovery({ dgram: this.deps.dgram });
    this.stopAnnounce = this.discovery.announce(this.toBeacon(port), this.deps.announceIntervalMs);

    this.state = 'listening';
    this.armIdleTimer();
    this.emitToRenderer({
      type: 'state',
      state: 'listening',
      room: this.roomView(),
      message: this.transport.isPortFallback()
        ? `默认端口被占用，已改用 ${port}`
        : '房间已创建，等待对方加入'
    });
    return {
      roomCode,
      port,
      game: this.game,
      mode: this.mode,
      params: this.params,
      nick: this.nick,
      portFallback: this.transport.isPortFallback()
    };
  }

  /**
   * 客机连接并握手。
   * @returns {Promise<object>} 握手结果
   */
  async startGuest() {
    const wsMod = this.deps.ws || lazyWs();
    if (!wsMod) throw wsMissingError();

    let url;
    if (this.target.relayUrl) {
      if (!isValidRelayUrl(this.target.relayUrl)) throw pvpError('E_PVP_BAD_ADDR');
      const base = this.target.relayUrl;
      const sep = base.includes('?') ? '&' : '?';
      const room = isValidRoomCode(this.target.roomCode) ? this.target.roomCode : '';
      url = `${base}${sep}role=g&room=${encodeURIComponent(room)}`;
      this.via = 'relay';
    } else {
      const parsed = parseLanTarget(`${this.target.host || ''}:${this.target.port || DEFAULT_LAN_PORT}`);
      if (!parsed) throw pvpError('E_PVP_BAD_ADDR');
      url = `ws://${parsed.host}:${parsed.port}`;
      this.via = 'lan';
    }

    this.state = 'connecting';
    this.emitToRenderer({ type: 'state', state: 'connecting', message: '正在连接…' });

    let link;
    try {
      link = await createWsClient({ ws: wsMod }, { url, handshakeTimeoutMs: HANDSHAKE_TIMEOUT_MS });
    } catch (error) {
      this.state = 'failed';
      this.emitToRenderer({ type: 'state', state: 'failed', reason: error.code || 'E_PVP_UNREACHABLE' });
      throw error;
    }
    this.attachLink(link);
    this.state = 'handshaking';

    // 握手结果 Promise：helloAck 成功 resolve，其余 reject。
    return new Promise((resolve, reject) => {
      this.handshakeResolve = resolve;
      this.handshakeReject = reject;
      this.timerHandles.set('handshake', this.timers.setTimeout(() => {
        this.timerHandles.delete('handshake');
        if (this.state !== 'handshaking') return;
        this.state = 'failed';
        this.emitToRenderer({ type: 'state', state: 'failed', reason: 'E_PVP_TIMEOUT' });
        this.closeLink(1000, 'handshake timeout');
        reject(pvpError('E_PVP_TIMEOUT'));
      }, HANDSHAKE_TIMEOUT_MS));

      this.sendRaw('hello', {
        appVersion: this.appVersion,
        proto: PROTO_VERSION,
        nick: this.nick,
        ...(isValidRoomCode(this.target.roomCode) ? { roomCode: this.target.roomCode } : {})
      });
    });
  }

  // ───────────────────────── 链路管理 ─────────────────────────

  /**
   * 主机收到新连接。
   * @param {object} link 传输接口
   */
  onHostConnection(link) {
    if (this.disposed) {
      link.close(1000, 'session disposed');
      return;
    }
    if (this.link && this.link.isOpen()) {
      // 房间固定 2 人：第 3 个连接直接拒绝。
      this.sendOn(link, 'joinReject', { code: 'E_PVP_ROOM_FULL', message: ERR_MESSAGES.E_PVP_ROOM_FULL });
      link.close(1000, 'room full');
      return;
    }
    this.attachLink(link);
  }

  /**
   * 绑定对端链路。
   * @param {object} link 传输接口
   */
  attachLink(link) {
    this.link = link;
    this.ctx = createConnCtx(this.roleChar, this.now);
    this.missCount = 0;
    this.pongPending = false;
    link.onMessage((frame) => this.handleFrame(frame));
    link.onClose(() => this.onPeerClose());
    this.startHeartbeat();
  }

  /**
   * 发送已校验的消息给对端。
   * @param {string} t 消息类型
   * @param {object} d 载荷
   * @param {object} [link] 指定链路（默认当前链路）
   * @returns {number} 本条序号
   */
  sendRaw(t, d, link) {
    const target = link || this.link;
    if (!target || !target.isOpen()) return -1;
    this.seqOut += 1;
    const frame = encode(t, this.room ? this.room.code : 'AAAAAA', this.roleChar, this.seqOut, d, this.ctx.seqInMax);
    this.sentLog.push({ t, d });
    target.send(frame);
    return this.seqOut;
  }

  /**
   * 在指定链路上发送（用于拒绝第 3 个连接）。
   * @param {object} link 链路
   * @param {string} t 类型
   * @param {object} d 载荷
   */
  sendOn(link, t, d) {
    if (!link || !link.isOpen()) return;
    link.send(encode(t, this.room ? this.room.code : 'AAAAAA', this.roleChar, 0, d));
  }

  /**
   * 关闭对端链路。
   * @param {number} [code] 关闭码
   * @param {string} [reason] 原因
   */
  closeLink(code = 1000, reason = '') {
    if (!this.link) return;
    try {
      this.link.close(code, reason);
    } catch {
      // 忽略
    }
  }

  // ───────────────────────── 入站处理 ─────────────────────────

  /**
   * 处理一条入站帧。
   *
   * **兜底（S-1）**：内部任何异常都不得冒泡到主进程（不得触发 `uncaughtException`）。
   * 对端诱发的异常按协议违规处理：本端记胜，绝不让受害者记负。
   *
   * @param {string} frame 原始文本帧
   */
  handleFrame(frame) {
    if (this.disposed) return;
    try {
      this.handleFrameInner(frame);
    } catch (error) {
      this.lastError = error;
      const message = ERR_MESSAGES.E_PVP_PROTOCOL;
      try { this.sendRaw('err', { code: 'E_PVP_PROTOCOL', message }); } catch { /* 链路已断 */ }
      try { this.closeLink(CLOSE_PROTOCOL, 'internal error'); } catch { /* 忽略 */ }
      this.emitToRenderer({ type: 'error', reason: 'E_PVP_PROTOCOL', message });
      this.finish('win', 'E_PVP_PROTOCOL');
    }
  }

  /**
   * 入站帧处理主体（由 `handleFrame` 包 try/catch 调用）。
   * @param {string} frame 原始文本帧
   */
  handleFrameInner(frame) {
    this.lastActiveAt = this.now();
    // S-1：房间未建立时只放行握手 / 心跳 / 离开类消息，其余按非法帧处理并计入 10 条配额。
    // 白名单必须交给协议层（`consumeFrame`），否则合法帧会把 `badCount` 清零，配额永远不累积。
    const result = consumeFrame(frame, this.ctx, {
      now: this.now,
      game: this.game,
      allowedTypes: this.room ? null : PRE_ROOM_TYPES
    });

    if (!result.ok) {
      if (result.drop) return;
      if (result.version) {
        this.onVersionMismatch();
        return;
      }
      if (result.fatal) {
        // 超长帧 / 全局速率超限：立即断开，不计入 10 条配额。
        // **统一规则**：任何对端协议违规都不得让本端记负（否则对端发一条 5KB 帧即可让受害者记负）。
        this.sendRaw('err', { code: result.code, message: ERR_MESSAGES[result.code] || result.code });
        this.closeLink(result.reason === 'oversize' ? CLOSE_OVERSIZE : CLOSE_PROTOCOL, result.reason);
        this.emitToRenderer({ type: 'error', reason: result.code, message: ERR_MESSAGES[result.code] });
        this.finish('win', result.code);
        return;
      }
      if (shouldDisconnect(this.ctx)) {
        this.sendRaw('err', { code: 'E_PVP_PROTOCOL', message: ERR_MESSAGES.E_PVP_PROTOCOL });
        this.closeLink(CLOSE_PROTOCOL, 'protocol violation');
        this.emitToRenderer({ type: 'error', reason: 'E_PVP_PROTOCOL', message: ERR_MESSAGES.E_PVP_PROTOCOL });
        // 对端违规 → 判对端负（本端胜）。
        this.finish('win', 'E_PVP_PROTOCOL');
      }
      return;
    }

    const env = result.env;
    if (this.room) this.room.lastActiveAt = this.now();
    if (this.role === 'host') this.routeHost(env);
    else this.routeGuest(env);
  }

  /**
   * 握手完成前收到不允许的消息：按非法帧处理（计入 10 条配额），**不改变任何状态**。
   *
   * 主路径已由协议层 `consumeFrame({allowedTypes})` 拦截并计数；本方法只作为
   * 路由分支的**纵深防御**（房间在路由前被置空的极端情况），因此这里自己补计数。
   *
   * @param {object} env 已通过校验的信封
   */
  rejectBeforeRoom(env) {
    this.ctx.badCount += 1;
    if (!shouldDisconnect(this.ctx)) return;
    this.sendRaw('err', { code: 'E_PVP_PROTOCOL', message: ERR_MESSAGES.E_PVP_PROTOCOL });
    this.closeLink(CLOSE_PROTOCOL, 'protocol violation');
    this.emitToRenderer({ type: 'error', reason: 'E_PVP_PROTOCOL', message: ERR_MESSAGES.E_PVP_PROTOCOL });
    this.finish('win', 'E_PVP_PROTOCOL');
  }

  /**
   * §2.5：协议版本（信封 `v`）或握手 `proto` 不一致 → 回 `err{E_PVP_VERSION}` 并关闭连接。
   * **不计入** 10 条非法配额；主机不进入房间状态机（房间保持等待），客机握手直接 reject。
   * @param {string} [peerVersion] 对端上报的版本（仅用于提示文案，缺省时不显示）
   */
  onVersionMismatch(peerVersion) {
    const peer = typeof peerVersion === 'string' && peerVersion ? peerVersion : '不一致';
    const message = `对方版本 ${peer}，请升级到 ${this.appVersion}`;
    if (this.role === 'guest') {
      try { this.sendRaw('err', { code: 'E_PVP_VERSION', message }); } catch { /* 忽略 */ }
      this.onGuestRejected('E_PVP_VERSION', message);
      return;
    }
    try { this.sendRaw('err', { code: 'E_PVP_VERSION', message }); } catch { /* 链路已断 */ }
    this.closeLink(1000, 'version mismatch');
    this.emitToRenderer({ type: 'error', reason: 'E_PVP_VERSION', message });
  }

  /**
   * 主机侧消息路由。
   * @param {object} env 已校验信封
   */
  routeHost(env) {
    // 防御：主机房间必然存在，但任何分支都不得在 room === null 时解引用（S-1）。
    if (!this.room) {
      this.rejectBeforeRoom(env);
      return;
    }
    switch (env.t) {
      case 'hello':
        this.onGuestHello(env.d);
        return;
      case 'join':
        this.onGuestJoin(env.d);
        return;
      case 'ready':
        if (!this.room) {
          this.rejectBeforeRoom(env);
          return;
        }
        this.room.guestReady = env.d.ready;
        this.emitToRenderer({
          type: 'state',
          state: 'waiting',
          room: this.roomView(),
          peer: { nick: this.room.guestNick, ready: this.room.guestReady }
        });
        return;
      case 'ping':
        this.sendRaw('pong', { ts: env.d.ts });
        return;
      case 'pong':
        this.pongPending = false;
        this.missCount = 0;
        return;
      case 'leave':
        this.emitToRenderer({ type: 'state', state: 'finished', reason: 'OPPONENT_LEFT' });
        this.finish('win', 'OPPONENT_LEFT');
        return;
      case 'result':
        this.lastOutcome = env.d.outcome;
        this.lastMetrics = env.d.metrics;
        this.emitToRenderer({ type: 'msg', env });
        this.finish(this.mapPeerOutcome(env.d.outcome), 'RESULT');
        return;
      case 'recon':
        this.onRecon(env.d);
        return;
      default:
        this.emitToRenderer({ type: 'msg', env });
    }
  }

  /**
   * 客机侧消息路由。
   * @param {object} env 已校验信封
   */
  routeGuest(env) {
    switch (env.t) {
      case 'helloAck':
        this.onHelloAck(env.d);
        return;
      case 'joinReject':
      case 'err':
        // 握手完成后的 `err` 只是**通知**（设计 §7.2：检测到非法走法 / 状态分叉的一方会发 err）。
        // 绝不能把已开局的会话打成 failed，也不得关闭链路——否则紧随其后的 `result` 结算帧会丢，
        // 对端就写不出战绩。握手前的 err / joinReject 才走拒绝路径。
        if (this.room) {
          this.emitToRenderer({ type: 'msg', env });
          return;
        }
        this.onGuestRejected(env.d.code, env.d.message);
        return;
      case 'ready':
        if (!this.room) {
          this.rejectBeforeRoom(env);
          return;
        }
        this.room.hostReady = env.d.ready;
        this.emitToRenderer({
          type: 'state',
          state: 'waiting',
          room: this.roomView(),
          peer: { nick: this.room.hostNick, ready: this.room.hostReady }
        });
        return;
      case 'start':
        this.state = 'playing';
        this.emitToRenderer({ type: 'state', state: 'playing' });
        this.emitToRenderer({ type: 'msg', env });
        return;
      case 'ping':
        this.sendRaw('pong', { ts: env.d.ts });
        return;
      case 'pong':
        this.pongPending = false;
        this.missCount = 0;
        return;
      case 'coopCred':
        this.onCoopCred(env.d.cred);
        return;
      case 'leave':
        this.emitToRenderer({ type: 'state', state: 'finished', reason: 'OPPONENT_LEFT' });
        this.finish('win', 'OPPONENT_LEFT');
        return;
      case 'result':
        this.lastOutcome = env.d.outcome;
        this.lastMetrics = env.d.metrics;
        this.emitToRenderer({ type: 'msg', env });
        this.finish(this.mapPeerOutcome(env.d.outcome), 'RESULT');
        return;
      case 'rematch':
        this.state = 'waiting';
        this.emitToRenderer({ type: 'state', state: 'waiting', room: this.roomView() });
        return;
      case 'reconAck':
        this.state = 'playing';
        this.emitToRenderer({ type: 'state', state: 'playing' });
        this.emitToRenderer({ type: 'msg', env });
        return;
      default:
        this.emitToRenderer({ type: 'msg', env });
    }
  }

  /**
   * 主机处理 hello：版本双校验 + 房间状态校验。
   * @param {object} d 载荷
   */
  onGuestHello(d) {
    if (!this.room) {
      // 防御：房间未建立时不得解引用（S-1）。按非法帧处理。
      this.rejectBeforeRoom({ t: 'hello', d });
      return;
    }
    // 版本双校验（不降级兼容）：主机在 hello 阶段即拒绝，不进入房间状态机。
    // 注：`d.proto` 不一致已在协议层以 `version` 结果拦截（§2.5）并由 `handleFrameInner`
    // 转交 `onVersionMismatch()`；此处为纵深防御，走同一条出口，保证行为一致。
    if (d.proto !== PROTO_VERSION || d.appVersion !== this.appVersion) {
      this.onVersionMismatch(d.appVersion);
      return;
    }
    if (d.roomCode && d.roomCode !== this.room.code) {
      this.sendRaw('joinReject', { code: 'E_PVP_ROOM_INVALID', message: ERR_MESSAGES.E_PVP_ROOM_INVALID });
      this.closeLink(1000, 'room mismatch');
      return;
    }
    if (this.room.guestNick && this.room.phase !== 'waiting') {
      this.sendRaw('joinReject', { code: 'E_PVP_ROOM_FULL', message: ERR_MESSAGES.E_PVP_ROOM_FULL });
      this.closeLink(1000, 'room full');
      return;
    }
    if (this.room.phase !== 'waiting') {
      this.sendRaw('joinReject', { code: 'E_PVP_NOT_READY', message: ERR_MESSAGES.E_PVP_NOT_READY });
      this.closeLink(1000, 'not ready');
      return;
    }
    this.room.guestNick = d.nick;
    this.state = 'waiting';
    this.sendRaw('helloAck', {
      appVersion: this.appVersion,
      proto: PROTO_VERSION,
      roomCode: this.room.code,
      hostNick: this.room.hostNick,
      game: this.room.game,
      mode: this.room.mode,
      params: this.room.params,
      sessionToken: this.token,
      hostPubKey: this.keyPair ? this.keyPair.publicKeyB64 : undefined
    });
    this.emitToRenderer({
      type: 'state',
      state: 'waiting',
      room: this.roomView(),
      peer: { nick: d.nick, ready: false }
    });
  }

  /**
   * 主机处理 join。
   * @param {object} d 载荷
   */
  onGuestJoin(d) {
    if (!this.room) {
      this.rejectBeforeRoom({ t: 'join', d });
      return;
    }
    if (d.roomCode !== this.room.code || d.game !== this.room.game || d.mode !== this.room.mode) {
      this.sendRaw('joinReject', { code: 'E_PVP_ROOM_INVALID', message: ERR_MESSAGES.E_PVP_ROOM_INVALID });
      this.closeLink(1000, 'room mismatch');
      return;
    }
    if (this.room.phase !== 'waiting') {
      // 不支持中途加入（R-58）。
      this.sendRaw('joinReject', { code: 'E_PVP_NOT_READY', message: ERR_MESSAGES.E_PVP_NOT_READY });
      this.closeLink(1000, 'not ready');
      return;
    }
    this.room.guestNick = d.nick;
    this.emitToRenderer({
      type: 'state',
      state: 'waiting',
      room: this.roomView(),
      peer: { nick: d.nick, ready: this.room.guestReady }
    });
  }

  /**
   * 客机处理 helloAck：pin 公钥 + 进入 waiting。
   * @param {object} d 载荷
   */
  onHelloAck(d) {
    this.clearTimer('handshake');
    if (this.room) {
      // 握手已完成：重复 helloAck 属协议违规（对端不得重置本端房间状态），按非法帧计入配额。
      this.rejectBeforeRoom({ t: 'helloAck', d });
      return;
    }
    // 版本双校验（不降级兼容）。`d.proto` 不一致已在协议层以 `version` 结果拦截（§2.5），
    // 此处为纵深防御，统一走 `onVersionMismatch()`（回 err + 关闭 + reject 握手）。
    if (d.appVersion !== this.appVersion || d.proto !== PROTO_VERSION) {
      this.onVersionMismatch(d.appVersion);
      return;
    }
    this.room = {
      code: d.roomCode,
      game: d.game,
      mode: d.mode,
      params: d.params,
      hostNick: d.hostNick,
      guestNick: this.nick,
      hostReady: false,
      guestReady: false,
      phase: 'waiting',
      createdAt: this.now(),
      lastActiveAt: this.now()
    };
    this.game = d.game;
    this.mode = d.mode;
    this.params = d.params;
    this.token = d.sessionToken || null;
    if (d.hostPubKey) {
      this.pinnedHostPubKey = coopCredential.importPublicKey(d.hostPubKey, this.crypto);
      if (!this.pinnedHostPubKey) {
        this.onGuestRejected('E_PVP_CRED_INVALID', ERR_MESSAGES.E_PVP_CRED_INVALID);
        return;
      }
    }
    this.state = 'waiting';
    this.emitToRenderer({
      type: 'state',
      state: 'waiting',
      room: this.roomView(),
      peer: { nick: d.hostNick, ready: false }
    });
    if (this.handshakeResolve) {
      const resolve = this.handshakeResolve;
      this.handshakeResolve = null;
      this.handshakeReject = null;
      resolve({
        roomCode: d.roomCode,
        game: d.game,
        mode: d.mode,
        params: d.params,
        hostNick: d.hostNick,
        guestNick: this.nick
      });
    }
  }

  /**
   * 客机被拒绝（joinReject / err）。
   * @param {string} code 错误码
   * @param {string} message 提示
   */
  onGuestRejected(code, message) {
    this.clearTimer('handshake');
    // 已结算的会话不得被打回 failed（否则战绩与状态不一致）。
    if (this.state !== 'finished') this.state = 'failed';
    this.emitToRenderer({ type: 'state', state: 'failed', reason: code, message: message || ERR_MESSAGES[code] });
    this.closeLink(1000, code);
    if (this.handshakeReject) {
      const reject = this.handshakeReject;
      this.handshakeResolve = null;
      this.handshakeReject = null;
      reject(pvpError(code, message));
    }
  }

  /**
   * 主机处理重连请求。
   * @param {object} d 载荷
   */
  onRecon(d) {
    if (!this.token || d.token !== this.token) {
      this.sendRaw('err', { code: 'E_PVP_ROOM_INVALID', message: ERR_MESSAGES.E_PVP_ROOM_INVALID });
      this.closeLink(1000, 'bad token');
      return;
    }
    if (this.reconDeadline === null || this.now() > this.reconDeadline) {
      this.sendRaw('err', { code: 'E_PVP_TIMEOUT', message: ERR_MESSAGES.E_PVP_TIMEOUT });
      this.closeLink(1000, 'reconnect window closed');
      return;
    }
    this.clearTimer('recon');
    this.reconDeadline = null;
    this.peerLostAt = null;
    this.reconnects += 1;
    this.state = this.room && this.room.phase === 'playing' ? 'playing' : 'waiting';
    this.emitToRenderer({
      type: 'state',
      state: 'peerBack',
      room: this.roomView(),
      message: '对方已重连，请发送当前状态'
    });
  }

  /**
   * 客机处理合作凭证：验签 → 暂存 → 通知渲染层。
   * @param {object} cred 凭证
   */
  onCoopCred(cred) {
    if (!this.pinnedHostPubKey) {
      // 握手未完成 / 主机未下发公钥：不得把 null 交给 crypto.verify（会抛异常）。
      this.emitToRenderer({ type: 'error', reason: 'E_PVP_CRED_INVALID', message: ERR_MESSAGES.E_PVP_CRED_INVALID });
      return;
    }
    const result = coopCredential.verify(this.pinnedHostPubKey, cred, {
      now: this.now,
      usedNonces: this.usedNonces,
      mapIds: this.mapIds,
      consume: true,
      crypto: this.crypto
    });
    if (!result.ok) {
      this.emitToRenderer({ type: 'error', reason: result.code, message: ERR_MESSAGES[result.code] });
      return;
    }
    this.pendingCred = cred;
    this.emitToRenderer({ type: 'state', state: 'coopSettleReady' });
  }

  // ───────────────────────── 出站（渲染层 → 对端） ─────────────────────────

  /**
   * 渲染层 `PVP_SEND` 的出口。
   * @param {string} t 消息类型
   * @param {object} d 载荷
   * @returns {{accepted: boolean, seq: number}} 结果
   * @throws {Error} 校验失败抛带 code 的错误
   */
  sendToPeer(t, d) {
    if (this.disposed || !this.room) throw pvpError('E_PVP_NOT_READY');
    if (!this.link || !this.link.isOpen()) throw pvpError('E_PVP_UNREACHABLE');

    if (LOCAL_MESSAGE_TYPES.includes(t)) {
      // 仅本机伪类型：主机渲染层请求签发凭证。
      if (this.role !== 'host') throw pvpError('E_PVP_NOT_READY');
      const local = validateLocalPayload(t, d);
      if (!local.ok) throw pvpError('E_PVP_PROTOCOL');
      return { accepted: this.issueCoopCredential(local.d), seq: this.seqOut };
    }

    if (!MESSAGE_TYPES.includes(t)) throw pvpError('E_PVP_PROTOCOL');
    // 出站前先过一遍载荷 schema，避免把垃圾发给对端。
    const check = validatePayload(
      { v: PROTO_VERSION, t, s: 0, r: this.room.code, f: this.roleChar, d: d === undefined ? {} : d },
      { now: this.now, game: this.game }
    );
    if (!check.ok) throw pvpError('E_PVP_PROTOCOL');

    if (t === 'ready' && this.role === 'host') {
      this.room.hostReady = check.d.ready;
      this.emitToRenderer({
        type: 'state',
        state: 'waiting',
        room: this.roomView(),
        peer: { nick: this.room.guestNick, ready: this.room.guestReady }
      });
    }
    if (t === 'ready' && this.role === 'guest') {
      this.room.guestReady = check.d.ready;
    }
    if (t === 'start' && this.role === 'host') {
      // 幂等：重复点"开始对局"只有第一次生效。
      if (this.room.phase !== 'waiting') throw pvpError('E_PVP_NOT_READY');
      this.room.phase = 'playing';
      this.state = 'starting';
      this.timers.setTimeout(() => {
        // 幂等保护：0ms 定时器可能晚于对端诱发的结算（非法走法 / 分叉 / 超时）落地，
        // 绝不能把已经 finished 的会话打回 playing（否则战绩与状态不一致）。
        if (this.disposed || this.state !== 'starting') return;
        this.state = 'playing';
        this.emitToRenderer({ type: 'state', state: 'playing' });
      }, 0);
    }
    if (t === 'result') {
      this.lastOutcome = check.d.outcome;
      this.lastMetrics = check.d.metrics;
    }

    const seq = this.sendRaw(t, check.d);
    if (t === 'result') {
      this.emitToRenderer({ type: 'msg', env: { v: PROTO_VERSION, t, s: seq, r: this.room.code, f: this.roleChar, d: check.d } });
      this.finish(this.mapOutcome(check.d.outcome), 'RESULT');
    }
    return { accepted: true, seq };
  }

  /**
   * 主机签发合作凭证并下发给客机。
   * @param {object} d coopSettle 载荷
   * @returns {boolean} 是否成功
   */
  issueCoopCredential(d) {
    if (!this.keyPair || !this.room) return false;
    const cred = coopCredential.issue(this.keyPair.privateKey, {
      roomCode: this.room.code,
      mapId: d.mapId,
      hostKills: d.teamKills,
      guestKills: d.teamKills,
      rooms: d.rooms,
      chests: d.chests,
      bossKilled: d.bossKilled,
      cleared: d.cleared,
      ts: this.now(),
      nonce: this.randomBytes(16).toString('hex')
    }, this.crypto);
    this.sendRaw('coopCred', { cred });
    this.emitToRenderer({ type: 'state', state: 'coopSettleIssued' });
    return true;
  }

  /**
   * 取走客机暂存凭证（单次消费，由 IPC 层的 coopFinishRun 调用）。
   * @returns {object|null} 凭证
   */
  consumePendingCred() {
    const cred = this.pendingCred;
    this.pendingCred = null;
    return cred;
  }

  // ───────────────────────── 心跳 / 断线 / 重连 ─────────────────────────

  /**
   * 启动 1Hz 心跳。
   *
   * 丢包口径（§2.6）：每个 tick 检查上一轮 ping 是否已收到 pong；未收到记 1 次丢失。
   * 连续 3 次丢失（≈3s）→ 判定断线。收到 pong 立即清零计数。
   */
  startHeartbeat() {
    this.clearTimer('heartbeat');
    const handle = this.timers.setInterval(() => {
      if (this.disposed || !this.link || !this.link.isOpen()) return;
      if (this.pongPending) {
        this.missCount += 1;
        if (this.missCount >= MAX_PONG_MISSES) {
          this.pongPending = false;
          this.onPeerLost();
          return;
        }
      }
      this.pongPending = true;
      this.sendRaw('ping', { ts: this.now() });
    }, PING_INTERVAL_MS);
    this.timerHandles.set('heartbeat', handle);
  }

  /** 判定对端断线：进入重连窗口。 */
  onPeerLost() {
    if (this.disposed || this.state === 'peerLost' || this.state === 'reconnecting') return;
    this.clearTimer('heartbeat');
    const windowMs = TURN_BASED_GAMES.includes(this.game)
      ? RECONNECT_WINDOW_TURN_MS
      : RECONNECT_WINDOW_REALTIME_MS;
    this.peerLostAt = this.now();
    this.reconDeadline = this.now() + windowMs;
    this.state = 'peerLost';
    this.emitToRenderer({
      type: 'peerLost',
      state: 'peerLost',
      countdownSec: Math.round(windowMs / 1000),
      message: `对方已断线，${Math.round(windowMs / 1000)} 秒内可重连`
    });
    this.timerHandles.set('recon', this.timers.setTimeout(() => {
      this.timerHandles.delete('recon');
      if (this.disposed || this.state !== 'peerLost') return;
      this.reconDeadline = null;
      this.emitToRenderer({ type: 'state', state: 'finished', reason: 'OPPONENT_TIMEOUT' });
      this.finish('win', 'OPPONENT_TIMEOUT');
    }, windowMs));

    if (this.role === 'guest') this.scheduleReconnect(0);
  }

  /**
   * 客机自动重连（退避 0.5/1/2/4/8s，最多 5 次）。
   * @param {number} attempt 第几次尝试
   */
  scheduleReconnect(attempt) {
    if (this.disposed || attempt >= MAX_RECONNECT_ATTEMPTS) return;
    const delay = RECONNECT_BACKOFF_MS[attempt];
    this.timerHandles.set(`retry-${attempt}`, this.timers.setTimeout(async () => {
      this.timerHandles.delete(`retry-${attempt}`);
      if (this.disposed || this.state !== 'peerLost') return;
      this.state = 'reconnecting';
      this.emitToRenderer({ type: 'state', state: 'reconnecting', message: `正在重连（第 ${attempt + 1} 次）` });
      try {
        const wsMod = this.deps.ws || lazyWs();
        if (!wsMod) throw wsMissingError();
        const url = this.via === 'relay'
          ? `${this.target.relayUrl}?role=g&room=${encodeURIComponent(this.room ? this.room.code : '')}`
          : `ws://${this.target.host}:${this.target.port || DEFAULT_LAN_PORT}`;
        const link = await createWsClient({ ws: wsMod }, { url, handshakeTimeoutMs: HANDSHAKE_TIMEOUT_MS });
        this.attachLink(link);
        this.state = this.room && this.room.phase === 'playing' ? 'playing' : 'waiting';
        this.reconnects += 1;
        this.clearTimer('recon');
        this.reconDeadline = null;
        this.peerLostAt = null;
        this.emitToRenderer({ type: 'peerBack', state: this.state, message: '已重连' });
        if (this.token) {
          this.sendRaw('recon', { token: this.token, lastS: Math.max(0, this.ctx.seqInMax) });
        }
      } catch {
        this.state = 'peerLost';
        this.scheduleReconnect(attempt + 1);
      }
    }, delay));
  }

  /** 对端链路关闭。 */
  onPeerClose() {
    if (this.disposed) return;
    this.clearTimer('heartbeat');
    if (this.state === 'failed' || this.state === 'closed' || this.state === 'finished') return;
    this.onPeerLost();
  }

  /** 房间空闲过期自清。 */
  armIdleTimer() {
    this.clearTimer('idle');
    this.timerHandles.set('idle', this.timers.setTimeout(() => {
      this.timerHandles.delete('idle');
      if (this.disposed) return;
      if (this.now() - this.lastActiveAt >= ROOM_IDLE_TTL_MS && this.state === 'listening') {
        this.emitToRenderer({ type: 'closed', reason: 'E_PVP_ROOM_INVALID', message: ERR_MESSAGES.E_PVP_ROOM_INVALID });
        this.dispose();
      } else {
        this.armIdleTimer();
      }
    }, ROOM_IDLE_TTL_MS));
  }

  // ───────────────────────── 结算 / 离开 ─────────────────────────

  /**
   * 把协议 outcome 映射成本端视角的胜/负/平。
   *
   * **语义**：`result.outcome` 是**发送方自己**的结果。发送方用 `mapOutcome` 结算自己，
   * 接收方必须用 `mapPeerOutcome` 取反，否则「A 赢了」会让 A 与 B **双双记胜**。
   *
   * @param {string} outcome 协议 outcome（发送方视角）
   * @returns {'win'|'lose'|'draw'} 本端结果
   */
  mapOutcome(outcome) {
    if (outcome === 'win' || outcome === 'coopWin') return 'win';
    if (outcome === 'draw') return 'draw';
    return 'lose';
  }

  /**
   * 把**对端上报的** outcome 映射成本端视角（与 `mapOutcome` 互逆）。
   *
   * `retreat`（地牢撤退）两端都记负，不取反。
   *
   * @param {string} outcome 对端上报的协议 outcome
   * @returns {'win'|'lose'|'draw'} 本端结果
   */
  mapPeerOutcome(outcome) {
    if (outcome === 'draw') return 'draw';
    if (outcome === 'retreat') return 'lose';
    if (outcome === 'win' || outcome === 'coopWin') return 'lose';
    return 'win';
  }

  /**
   * 结束本局并写战绩。
   * @param {'win'|'lose'|'draw'} outcome 本端结果
   * @param {string} reason 结束原因
   */
  finish(outcome, reason) {
    if (this.disposed) return;
    if (this.state === 'finished') return;
    this.state = 'finished';
    if (this.room) this.room.phase = 'finished';
    this.clearTimer('heartbeat');
    this.clearTimer('recon');
    this.reconDeadline = null;

    if (this.records && this.room) {
      const opponent = this.role === 'host' ? this.room.guestNick : this.room.hostNick;
      try {
        this.records.append({
          roomCode: this.room.code,
          ts: this.now(),
          game: this.game,
          mode: this.mode,
          via: this.via,
          outcome: this.protocolOutcome(outcome),
          opponent: opponent || '',
          metrics: this.lastMetrics || {},
          reconnects: this.reconnects
        });
      } catch {
        // 战绩写失败不影响对局结束。
      }
    }
    this.emitToRenderer({ type: 'state', state: 'finished', reason, outcome });
  }

  /**
   * 本端结果 → 落盘 outcome（合作对局保留 coop 前缀）。
   * @param {'win'|'lose'|'draw'} outcome 本端结果
   * @returns {string} 落盘 outcome
   */
  protocolOutcome(outcome) {
    if (this.game === 'dungeon') {
      if (outcome === 'win') return 'coopWin';
      if (outcome === 'lose') return 'coopLose';
    }
    return outcome;
  }

  /**
   * 主动离开（认输 / 关窗 / 退出）。
   * @param {'surrender'|'window'|'quit'} reason 原因
   * @returns {boolean} 是否已离开
   */
  leave(reason = 'quit') {
    if (this.disposed) return false;
    try {
      this.sendRaw('leave', { reason });
    } catch {
      // 链路已断时忽略
    }
    this.emitToRenderer({ type: 'closed', reason });
    this.finish('lose', 'LEFT');
    this.dispose();
    return true;
  }

  /** 销毁会话：清定时器、关链路、停传输与宣告。 */
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.state = 'closed';
    for (const key of [...this.timerHandles.keys()]) this.clearTimer(key);
    this.timerHandles.clear();
    if (this.stopAnnounce) {
      try { this.stopAnnounce(); } catch { /* 忽略 */ }
      this.stopAnnounce = null;
    }
    if (this.discovery) {
      try { this.discovery.stop(); } catch { /* 忽略 */ }
      this.discovery = null;
    }
    this.closeLink(1000, 'dispose');
    this.link = null;
    if (this.transport) {
      try { this.transport.stop(); } catch { /* 忽略 */ }
      this.transport = null;
    }
    this.pendingCred = null;
    this.pinnedHostPubKey = null;
    this.keyPair = null;
    this.token = null;
    if (this.sender && typeof this.sender.removeListener === 'function' && this.onSenderDestroyed) {
      try { this.sender.removeListener('destroyed', this.onSenderDestroyed); } catch { /* 忽略 */ }
    }
  }

  /** @returns {boolean} 会话是否仍在进行 */
  isAlive() {
    return !this.disposed && this.state !== 'closed' && this.state !== 'failed';
  }

  // ───────────────────────── 推送与视图 ─────────────────────────

  /**
   * 直推 `PVP_EVENT` 到发起窗口（**不走** `winMgr.send()`）。
   * @param {object} evt 事件
   */
  emitToRenderer(evt) {
    this.eventLog.push(evt);
    const sender = this.sender;
    if (!sender || typeof sender.send !== 'function') return;
    if (typeof sender.isDestroyed === 'function' && sender.isDestroyed()) return;
    try {
      sender.send(this.eventChannel, evt);
    } catch {
      // 窗口已销毁时忽略。
    }
  }

  /**
   * 绑定窗口销毁：视为主动认输（§3.6 / R-23）。
   */
  bindSenderDestroyed() {
    const sender = this.sender;
    if (!sender || typeof sender.once !== 'function') return;
    this.onSenderDestroyed = () => {
      if (this.disposed) return;
      this.leave('window');
    };
    try {
      sender.once('destroyed', this.onSenderDestroyed);
    } catch {
      // 忽略
    }
  }

  /** @returns {object|null} 房间只读视图 */
  roomView() {
    if (!this.room) return null;
    return {
      code: this.room.code,
      game: this.room.game,
      mode: this.room.mode,
      params: { ...this.room.params },
      hostNick: this.room.hostNick,
      guestNick: this.room.guestNick,
      phase: this.room.phase
    };
  }

  /**
   * UDP 信标（不含任何敏感信息）。
   * @param {number} port 实际监听端口
   * @returns {object} 信标
   */
  toBeacon(port) {
    return {
      code: this.room ? this.room.code : 'AAAAAA',
      game: this.game,
      mode: this.mode,
      nick: this.nick,
      port,
      state: this.room && this.room.phase === 'waiting' ? 'waiting' : 'playing'
    };
  }

  /**
   * 清除单个定时器。
   * @param {string} key 定时器键
   */
  clearTimer(key) {
    const handle = this.timerHandles.get(key);
    if (handle === undefined) return;
    this.timerHandles.delete(key);
    if (key === 'heartbeat') this.timers.clearInterval(handle);
    else this.timers.clearTimeout(handle);
  }

  /**
   * 观测快照（测试用）。
   * @returns {object} 状态快照
   */
  snapshot() {
    return {
      id: this.id,
      role: this.role,
      state: this.state,
      game: this.game,
      mode: this.mode,
      seqOut: this.seqOut,
      seqInMax: this.ctx.seqInMax,
      badCount: this.ctx.badCount,
      missCount: this.missCount,
      reconnects: this.reconnects,
      room: this.roomView(),
      disposed: this.disposed
    };
  }
}

module.exports = {
  PvpSession,
  STATES,
  PRE_ROOM_TYPES,
  PING_INTERVAL_MS,
  PONG_TIMEOUT_MS,
  MAX_PONG_MISSES,
  HANDSHAKE_TIMEOUT_MS,
  RECONNECT_WINDOW_TURN_MS,
  RECONNECT_WINDOW_REALTIME_MS,
  RECONNECT_BACKOFF_MS,
  MAX_RECONNECT_ATTEMPTS,
  ROOM_IDLE_TTL_MS,
  CLOSE_PROTOCOL,
  CLOSE_OVERSIZE,
  TURN_BASED_GAMES,
  MAX_BAD_MESSAGES,
  pvpError
};
