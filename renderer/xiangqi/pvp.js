/**
 * 象棋联机适配器（Batch 1 / T-B1-1，设计 §4.1）。
 *
 * 职责：把联机大厅 / 房间 UI 挂进象棋页面，并把棋盘走子接到 `board-session.mjs`。
 *
 * 纪律（Batch 0 铁律 3）：
 *  - 全部样式在 `renderer/pvp/pvp-ui.css`，**禁止 `style="…"` 与 `<style>` 块**；
 *  - 所有文本节点用 `textContent`，**禁止 `innerHTML`**；
 *  - 渲染层零网络调用：只通过 `window.buddyAPI` 白名单方法（由 `pvp-client.js` 封装）；
 *  - 昵称 / 提示文本一律 `textContent`。
 *
 * **AI 门禁**：`xiangqi.js` 在联机模式下把 `state.pvp` 置为 true，
 * `requestAi()` / `spawnWorker()` 全部提前 return，因此本模块**不创建任何 Worker**。
 */

import { createPvpClient } from '../pvp/pvp-client.js';
import { mountRoom } from '../pvp/pvp-room.js';
import { el } from '../pvp/pvp-lobby.js';
import { createXiangqiAdapter, VERDICT } from '../pvp/board-core.mjs';
import { createBoardSession } from '../pvp/board-session.mjs';
import * as engine from './engine.mjs';

/** 联机模式下每 1 秒轮询一次超时（每步限时 / 局时上限）。 */
export const TICK_INTERVAL_MS = 1000;

/**
 * 挂载象棋联机面板。
 *
 * @param {object} options 选项
 * @param {HTMLElement} options.container 面板容器
 * @param {function} options.onEnter  进入联机模式回调（由 `xiangqi.js` 置 `state.pvp = true`）
 * @param {function} options.onExit   退出联机模式回调（恢复单机）
 * @param {function} options.onSnapshot 局面变化回调（把核心快照同步给棋盘渲染）
 * @param {function} options.onSettled  结算回调
 * @param {function} [options.onError]  错误提示回调
 * @param {object} [options.client] 注入客户端（测试用）
 * @param {function} [options.now] 注入时钟
 * @returns {{destroy: function, session: object, enter: function, exit: function}} 句柄
 */
export function mountXiangqiPvp(options) {
  const { container, onEnter, onExit, onSnapshot, onSettled, onError } = options;
  const client = options.client || createPvpClient();
  const adapter = createXiangqiAdapter(engine);
  const session = createBoardSession({
    adapter,
    client,
    role: options.role === 'guest' ? 'guest' : 'host',
    now: options.now,
    random: options.random
  });

  container.textContent = '';
  container.classList.add('pvp-board-panel');

  const bar = el('div', 'pvp-board-bar');
  const statusText = el('span', 'pvp-status-text', '联机大厅');
  bar.appendChild(statusText);
  container.appendChild(bar);

  const lobbyBox = el('div', 'pvp-board-lobby');
  container.appendChild(lobbyBox);

  const notice = el('p', 'pvp-error', '');
  notice.setAttribute('role', 'alert');
  container.appendChild(notice);

  let role = 'host';
  /** @type {{destroy: function}|null} */
  let roomHandle = null;
  let tickTimer = null;
  let active = false;

  /** 停掉超时轮询。 */
  function stopTick() {
    if (tickTimer !== null) {
      clearInterval(tickTimer);
      tickTimer = null;
    }
  }

  /** 启动超时轮询。 */
  function startTick() {
    stopTick();
    tickTimer = setInterval(() => {
      session.tick().then((event) => {
        if (event && typeof onError === 'function') {
          onError(event.type === 'gameTimeout' ? '局时已到，本局判和' : '步时已到');
        }
      }).catch(() => {});
    }, TICK_INTERVAL_MS);
  }

  /** 渲染房间等待页。 */
  function showRoom() {
    if (roomHandle) roomHandle.destroy();
    lobbyBox.textContent = '';
    roomHandle = mountRoom(lobbyBox, { client, role });
    statusText.textContent = '联机房间';
  }

  /** 订阅核心事件。 */
  session.onChange((snapshot) => {
    if (typeof onSnapshot === 'function') onSnapshot(snapshot);
  });
  session.onSettled((info) => {
    stopTick();
    statusText.textContent = info.outcome === 'win' ? '你赢了' : info.outcome === 'lose' ? '你输了' : '和棋';
    if (typeof onSettled === 'function') onSettled(info);
  });
  session.onError((err) => {
    notice.textContent = err.message || err.code;
    if (typeof onError === 'function') onError(err.message || err.code);
  });

  const off = client.on((evt) => {
    session.handleEvent(evt).catch(() => {});
    if (evt.type === 'state' && evt.state === 'playing') {
      startTick();
      statusText.textContent = '对局中';
    }
    if (evt.type === 'state' && evt.state === 'idle') {
      stopTick();
    }
  });

  return {
    /** @returns {object} 联机会话桥 */
    session,

    /**
     * 进入联机模式（由 `xiangqi.js` 的模式开关调用）。
     * @param {'host'|'guest'} nextRole 角色
     */
    enter(nextRole) {
      role = nextRole === 'guest' ? 'guest' : 'host';
      active = true;
      container.hidden = false;
      showRoom();
      if (typeof onEnter === 'function') onEnter();
    },

    /** 退出联机模式，恢复单机。 */
    exit() {
      active = false;
      stopTick();
      if (roomHandle) {
        roomHandle.destroy();
        roomHandle = null;
      }
      lobbyBox.textContent = '';
      container.hidden = true;
      statusText.textContent = '单机模式';
      notice.textContent = '';
      if (typeof onExit === 'function') onExit();
    },

    /** @returns {boolean} 是否处于联机模式 */
    isActive() {
      return active;
    },

    /**
     * 走子（由 `xiangqi.js` 的 `onSquare` 在联机模式下调用）。
     * @param {{from: number, to: number}} mv 走法
     * @returns {Promise<{verdict: string}>} 结果
     */
    move(mv) {
      return session.move(mv);
    },

    /** @returns {boolean} 是否轮到本端 */
    isMyTurn() {
      return session.isMyTurn();
    },

    /** 主动认输。 */
    surrender() {
      return session.surrender();
    },

    /** 销毁。 */
    destroy() {
      stopTick();
      off();
      if (roomHandle) roomHandle.destroy();
      roomHandle = null;
      container.textContent = '';
      container.classList.remove('pvp-board-panel');
      active = false;
    }
  };
}

/** 导出校验结论常量，供 `xiangqi.js` 判定是否需要提示。 */
export { VERDICT };
