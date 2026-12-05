/**
 * 回合制棋类联机会话桥（Batch 1 / T-B1-1，设计 §4.1 / §7.2）。
 *
 * 把 `board-core.mjs`（纯规则）与渲染层联机客户端（`pvp-client.js` 的 `send` / `on`）接起来。
 * **本模块零 DOM、零 IPC 通道字符串、零网络**：客户端以参数注入，因此可以在 Node 里
 * 用假客户端做单测与冒烟。
 *
 * 结算约定（与 `main/pvp-session.js` 的 `result` 语义配套）：
 *  - `result.outcome` 是**发送方自己**的结果；接收方用 `mapPeerOutcome` 取反。
 *  - 检测到**非法走法** → 本端发 `err{E_PVP_ILLEGAL_MOVE}` + `result{outcome:'win'}`（对端判负）。
 *  - 检测到**状态分叉** → 本端发 `err{E_PVP_STATE_DIVERGED}` + `result{outcome:'draw'}`（本局作废判和）。
 *  - 引擎判出胜负 → 本端发 `result{outcome: 本端视角}`。
 */

import { createBoardPvp, VERDICT, REASON } from './board-core.mjs';

/** 非法走法 / 状态分叉时发给对端的错误码（与 `main/constants.js` 的 ERROR_CODES 一致）。 */
export const ILLEGAL_MOVE_CODE = 'E_PVP_ILLEGAL_MOVE';
export const STATE_DIVERGED_CODE = 'E_PVP_STATE_DIVERGED';

/**
 * 由房间参数 `firstMove` 决定主机是否先手。
 *
 * 先手归属**只由主机决定一次**并通过 `start.side` 下发，双端不各自掷骰（否则必然分叉）。
 *
 * @param {string} firstMove `'host'`（房主先手）或 `'random'`
 * @param {function(): number} [random] 0..1 随机源（缺省 `Math.random`；测试可注入）
 * @returns {'first'|'second'} 主机执先手还是后手
 */
export function decideHostSide(firstMove, random = Math.random) {
  if (firstMove === 'host') return 'first';
  return random() < 0.5 ? 'first' : 'second';
}

/**
 * 创建棋类联机会话桥。
 *
 * @param {object} options 选项
 * @param {object} options.adapter 适配器（`createXiangqiAdapter` / `createGomokuAdapter`）
 * @param {object} options.client 联机客户端（需 `send(t, d)` 与 `on(cb)`）
 * @param {'host'|'guest'} options.role 本端角色
 * @param {function(): number} [options.now] 时钟
 * @param {function(): number} [options.random] 0..1 随机源（仅主机决定先手用）
 * @returns {object} 会话桥
 */
export function createBoardSession(options) {
  const { adapter, client, role } = options;
  if (!adapter) throw new TypeError('缺少 adapter');
  if (!client || typeof client.send !== 'function' || typeof client.on !== 'function') {
    throw new TypeError('client 必须提供 send(t, d) 与 on(cb)');
  }
  const now = typeof options.now === 'function' ? options.now : Date.now;
  const random = typeof options.random === 'function' ? options.random : Math.random;
  const isHost = role !== 'guest';

  const core = createBoardPvp(adapter, { now });
  /** @type {Array<function>} */
  const changeListeners = [];
  /** @type {Array<function>} */
  const settledListeners = [];
  /** @type {Array<function>} */
  const errorListeners = [];
  let started = false;
  let settled = false;
  let startedAt = 0;
  let pendingStart = null;

  /** @param {object} payload 负载 @param {function} cb 回调 */
  function emit(list, payload) {
    for (const listener of [...list]) {
      try {
        listener(payload);
      } catch {
        // 订阅者异常不影响对局。
      }
    }
  }

  /** 广播局面变化。 */
  function notifyChange() {
    emit(changeListeners, core.snapshot());
  }

  /** 广播错误（UI 提示用）。 */
  function notifyError(code, message) {
    emit(errorListeners, { code, message });
  }

  /**
   * 结算：发 `result` 并通知 UI。
   * @param {'win'|'lose'|'draw'} outcome 本端视角
   * @param {string} reason 原因码
   * @returns {Promise<void>} 完成
   */
  async function settle(outcome, reason) {
    if (settled) return;
    settled = true;
    const durationSec = Math.max(0, Math.round((now() - startedAt) / 1000));
    const metrics = { moves: core.ply(), durationSec };
    try {
      await client.send('result', { outcome, metrics });
    } catch {
      // 链路已断：本地仍要给出结论。
    }
    emit(settledListeners, { outcome, reason, snapshot: core.snapshot() });
    notifyChange();
  }

  /**
   * 引擎判出胜负后结算。
   * @returns {Promise<void>} 完成
   */
  async function settleFromEngine() {
    const outcome = core.myOutcome();
    if (outcome === null) return;
    await settle(outcome, REASON.ENGINE);
  }

  /**
   * 开局。
   * @param {object} params 房间参数
   * @param {'first'|'second'} hostSide 主机执先手还是后手
   */
  function begin(params, hostSide) {
    const firstSide = adapter.sides[0];
    const secondSide = adapter.sides[1];
    const hostPlays = hostSide === 'second' ? secondSide : firstSide;
    const mySide = isHost ? hostPlays : (hostPlays === firstSide ? secondSide : firstSide);
    startedAt = now();
    core.begin({ mySide, params, startedAt });
    started = true;
    settled = false;
    notifyChange();
  }

  return {
    /** @returns {object} 核心快照 */
    snapshot() {
      return core.snapshot();
    },

    /** @returns {boolean} 是否已开局 */
    isStarted() {
      return started;
    },

    /** @returns {boolean} 是否已结算 */
    isSettled() {
      return settled;
    },

    /** @returns {boolean} 是否轮到本端 */
    isMyTurn() {
      return started && !settled && core.isMyTurn();
    },

    /** @returns {boolean} 对局是否已分出结果 */
    isOver() {
      return core.isOver();
    },

    /**
     * 订阅局面变化。
     * @param {function} cb 回调
     * @returns {function} 取消订阅
     */
    onChange(cb) {
      if (typeof cb !== 'function') return () => {};
      changeListeners.push(cb);
      return () => {
        const index = changeListeners.indexOf(cb);
        if (index >= 0) changeListeners.splice(index, 1);
      };
    },

    /**
     * 订阅结算。
     * @param {function} cb 回调
     * @returns {function} 取消订阅
     */
    onSettled(cb) {
      if (typeof cb !== 'function') return () => {};
      settledListeners.push(cb);
      return () => {
        const index = settledListeners.indexOf(cb);
        if (index >= 0) settledListeners.splice(index, 1);
      };
    },

    /**
     * 订阅错误（非法走法 / 状态分叉 / 协议错误）。
     * @param {function} cb 回调
     * @returns {function} 取消订阅
     */
    onError(cb) {
      if (typeof cb !== 'function') return () => {};
      errorListeners.push(cb);
      return () => {
        const index = errorListeners.indexOf(cb);
        if (index >= 0) errorListeners.splice(index, 1);
      };
    },

    /**
     * 主机开局：决定先后手 → 发 `start` → 本端立即开局。
     *
     * @param {object} [params] 房间参数（缺省用适配器默认）
     * @returns {Promise<'first'|'second'>} 主机所执先后手
     */
    async hostStart(params) {
      if (!isHost) throw new Error('只有主机可以发起开局');
      const roomParams = params && typeof params === 'object' ? params : {};
      const hostSide = decideHostSide(roomParams.firstMove, random);
      pendingStart = { params: roomParams, hostSide };
      await client.send('start', {
        startAt: now() + 1000,
        params: roomParams,
        side: hostSide
      });
      begin(roomParams, hostSide);
      return hostSide;
    },

    /**
     * 本端走子。
     * @param {object} mv 走法
     * @returns {Promise<{verdict: string, reason?: string}>} 结果
     */
    async move(mv) {
      if (!started) return { verdict: VERDICT.DISCARD, reason: 'notStarted' };
      const outcome = core.localMove(mv);
      if (outcome.verdict !== VERDICT.OK) {
        notifyError(ILLEGAL_MOVE_CODE, '这一步不合法');
        return outcome;
      }
      notifyChange();
      try {
        await client.send('move', outcome.payload);
      } catch {
        // 发送失败由主进程心跳 / 超时兜底。
      }
      if (outcome.over) await settleFromEngine();
      return outcome;
    },

    /**
     * 处理主进程推送（`pvp-client.js` 的 `on` 回调）。
     * @param {object} evt 事件
     * @returns {Promise<void>} 完成
     */
    async handleEvent(evt) {
      if (!evt || typeof evt !== 'object') return;
      if (evt.type === 'error') {
        notifyError(evt.reason || 'E_PVP_PROTOCOL', evt.message || '');
        return;
      }
      if (evt.type !== 'msg' || !evt.env) return;
      const env = evt.env;
      if (env.t === 'start' && !isHost) {
        const d = env.d || {};
        begin(d.params && typeof d.params === 'object' ? d.params : {}, d.side === 'second' ? 'second' : 'first');
        return;
      }
      if (env.t === 'move') {
        await this.handleRemoteMove(env.d || {});
        return;
      }
      if (env.t === 'result') {
        // 对端已结算：本端由 `main/pvp-session.js` 的 `mapPeerOutcome` 落战绩，这里只更新 UI。
        if (!settled) {
          settled = true;
          emit(settledListeners, { outcome: null, reason: 'peerResult', snapshot: core.snapshot() });
          notifyChange();
        }
      }
    },

    /**
     * 处理对端 `move`：**独立校验**，不信任对端。
     *
     * @param {object} d `move` 载荷
     * @returns {Promise<{verdict: string, reason?: string}>} 结果
     */
    async handleRemoteMove(d) {
      if (!started) return { verdict: VERDICT.DISCARD, reason: 'notStarted' };
      const outcome = core.remoteMove(d);
      if (outcome.verdict === VERDICT.OK) {
        notifyChange();
        if (outcome.over) await settleFromEngine();
        return outcome;
      }
      if (outcome.verdict === VERDICT.DISCARD) return outcome;
      if (outcome.verdict === VERDICT.ILLEGAL) {
        // 对端走法违规 → 对端判负（本端胜）。
        // **先结算再通知**：`result` 是结算帧，`err` 只是通知；顺序反了的话
        // 对端一旦因 err 提前收口就收不到 result，会写不出战绩。
        notifyError(ILLEGAL_MOVE_CODE, '对方走法违规');
        core.forceResult(core.snapshot().mySide, REASON.ILLEGAL);
        await settle('win', REASON.ILLEGAL);
        try { await client.send('err', { code: ILLEGAL_MOVE_CODE, message: '走法不合法' }); } catch { /* 忽略 */ }
        return outcome;
      }
      // VERDICT.DIVERGED：分叉原因不明 → 本局作废并判和。
      notifyError(STATE_DIVERGED_CODE, '对局状态不一致');
      core.forceResult('draw', REASON.DIVERGED);
      await settle('draw', REASON.DIVERGED);
      try { await client.send('err', { code: STATE_DIVERGED_CODE, message: '棋盘状态不一致' }); } catch { /* 忽略 */ }
      return outcome;
    },

    /**
     * 轮询超时（每步限时判负 / 局时上限判和）。
     * @param {number} [at] 当前时刻
     * @returns {Promise<object|null>} 超时事件
     */
    async tick(at) {
      if (!started || settled) return null;
      const event = core.tick(at);
      if (!event) return null;
      if (event.type === REASON.GAME_TIMEOUT) {
        await settle('draw', REASON.GAME_TIMEOUT);
        return event;
      }
      const snap = core.snapshot();
      await settle(snap.mySide === event.loser ? 'lose' : 'win', REASON.STEP_TIMEOUT);
      return event;
    },

    /**
     * 主动认输。
     * @returns {Promise<void>} 完成
     */
    async surrender() {
      if (!started || settled) return;
      const snap = core.snapshot();
      const peerSide = snap.mySide === adapter.sides[0] ? adapter.sides[1] : adapter.sides[0];
      core.forceResult(peerSide, REASON.SURRENDER);
      await settle('lose', REASON.SURRENDER);
    },

    /** @returns {{params: object, hostSide: string}|null} 主机已决定的开局信息 */
    pendingStart() {
      return pendingStart ? { params: { ...pendingStart.params }, hostSide: pendingStart.hostSide } : null;
    }
  };
}
