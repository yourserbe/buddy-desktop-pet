'use strict';

/**
 * 增量移动的节流器（v3.8.5）。
 *
 * 背景：自由活动原本每帧（60Hz）经 IPC 调一次 winMgr.moveBy → setPosition。
 * Windows 的透明 + alwaysOnTop 无边框窗口每次 setPosition 都要重新合成桌面图层，
 * 表现为「桌面图标全部刷新一下、整个系统一卡」。本模块把高频小位移合并成
 * 固定节拍的一次下发，**位移不丢失**（累加后一起发），只是位置更新变粗。
 *
 * 纯逻辑、无 Electron 依赖；时钟与定时器全部可注入，便于确定性单测。
 */

/** 默认节流间隔：48ms ≈ 20.8Hz，足够让散步看起来连贯，又远低于桌面重合成的痛点频率。 */
const DEFAULT_INTERVAL_MS = 48;

/**
 * 创建节流器。
 * @param {object} [options] 配置
 * @param {number} [options.intervalMs] 最小下发间隔（毫秒）
 * @param {(dx:number, dy:number)=>void} [options.sink] 实际下发位移的回调
 * @param {()=>number} [options.now] 时钟（注入用于确定性测试）
 * @param {(fn:Function, ms:number)=>any} [options.setTimer] 定时器注册（注入用于确定性测试）
 * @param {(id:any)=>void} [options.clearTimer] 定时器清理（注入用于确定性测试）
 * @returns {{push:Function, flush:Function, cancel:Function, pending:Function}}
 */
function createMoveThrottler(options = {}) {
  const rawInterval = Number(options.intervalMs);
  const intervalMs = Number.isFinite(rawInterval) && rawInterval > 0
    ? Math.max(8, Math.round(rawInterval))
    : DEFAULT_INTERVAL_MS;
  const sink = typeof options.sink === 'function' ? options.sink : () => {};
  const now = typeof options.now === 'function' ? options.now : Date.now;
  const setTimer = typeof options.setTimer === 'function' ? options.setTimer : setTimeout;
  const clearTimer = typeof options.clearTimer === 'function' ? options.clearTimer : clearTimeout;

  let pendingX = 0;
  let pendingY = 0;
  let lastFlushAt = 0;
  let timer = null;

  /** 把累积位移一次性交给 sink；没有待发位移时不做任何事。 */
  function flush() {
    if (timer !== null) {
      clearTimer(timer);
      timer = null;
    }
    const dx = pendingX;
    const dy = pendingY;
    pendingX = 0;
    pendingY = 0;
    if (!dx && !dy) return;
    lastFlushAt = now();
    sink(dx, dy);
  }

  /**
   * 追加一段位移。间隔已到就立即下发，否则累积并安排到点冲刷。
   * @param {number} dx 水平增量
   * @param {number} dy 垂直增量
   * @returns {void}
   */
  function push(dx, dy) {
    const mx = Number(dx) || 0;
    const my = Number(dy) || 0;
    if (!mx && !my) return;
    pendingX += mx;
    pendingY += my;
    const elapsed = now() - lastFlushAt;
    if (elapsed >= intervalMs) {
      flush();
      return;
    }
    if (timer === null) timer = setTimer(flush, intervalMs - elapsed);
  }

  /** 丢弃待发位移并取消定时器（窗口销毁 / 模式切换时调用）。 */
  function cancel() {
    if (timer !== null) {
      clearTimer(timer);
      timer = null;
    }
    pendingX = 0;
    pendingY = 0;
  }

  /** @returns {{x:number, y:number}} 当前待发位移快照 */
  function pending() {
    return { x: pendingX, y: pendingY };
  }

  return { push, flush, cancel, pending, intervalMs };
}

module.exports = { createMoveThrottler, DEFAULT_INTERVAL_MS };
