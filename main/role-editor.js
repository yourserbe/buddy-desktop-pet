'use strict';

/**
 * 抠图工作台会话服务：把「面板 → 编辑器窗口 → 面板」这条链路串起来。
 *
 * 为什么需要它：
 *  - 原图 dataURL 十几 MB，不能塞进 BrowserWindow 的 URL 参数；这里在主进程内存里
 *    暂存一份待编辑载荷，编辑器加载完成后用白名单 IPC 主动取回（ROLE_EDITOR_PAYLOAD）。
 *  - 编辑器「完成」时把 PNG dataURL 交回（ROLE_EDITOR_RESULT），由这里校验、
 *    清理会话、关闭窗口，再把结果推给面板（同一通道，方向相反）。
 *
 * 纪律：
 *  - 输入只接受 PNG / JPEG / WEBP 的 base64 dataURL，输出只接受 PNG（透明通道的唯一保证）；
 *  - 只做长度与格式校验，不解码不落盘：图片数据全程留在内存，零网络、零临时文件；
 *  - 窗口被用户直接关闭（取消）时会话立即失效，面板状态因此保持不变。
 *
 * 本模块是纯 Node 模块（不 require electron），可注入 winMgr / emit 做单测。
 */

const { IPC, DATA_URL_RE, ERROR_CODES } = require('./constants');

/** 编辑器产物必须是 PNG dataURL（透明背景只能用 PNG 承载）。 */
const PNG_DATA_URL_RE = /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/;
/** 输入 dataURL 长度上限：10MB 原图 base64 约 13.4MB，留 1.6MB 余量。 */
const MAX_INPUT_URL_LENGTH = 15 * 1024 * 1024;
/** 产物 dataURL 长度上限：1024 边长 PNG 最坏约 6MB base64，留一倍余量。 */
const MAX_OUTPUT_URL_LENGTH = 12 * 1024 * 1024;

/**
 * 构造带业务错误码的异常。
 * @param {string} code 错误码
 * @param {string} message 中文说明
 * @returns {Error} 异常对象
 */
function makeError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

/**
 * 创建抠图工作台会话服务。
 * @param {{winMgr?: object, emit?: function}} [deps] 依赖（窗口管理器 / 事件推送出口）
 * @returns {object} RoleEditorService
 */
function createRoleEditorService(deps = {}) {
  const winMgr = deps.winMgr || null;
  const emit = typeof deps.emit === 'function' ? deps.emit : () => {};
  /** 待编辑原图（空串表示当前没有会话）。 */
  let pendingDataUrl = '';
  /** 会话开始时间（毫秒），仅供编辑器显示，不参与校验。 */
  let pendingOpenedAt = 0;

  /**
   * 校验并暂存面板送来的原图。
   * @param {unknown} dataUrl 原图 dataURL
   * @returns {string} 归一化后的 dataURL
   */
  function acceptInput(dataUrl) {
    if (typeof dataUrl !== 'string' || !DATA_URL_RE.test(dataUrl)) {
      throw makeError(ERROR_CODES.E_ROLE_INVALID, '仅支持 PNG / JPG / JPEG / WEBP 图片');
    }
    if (dataUrl.length > MAX_INPUT_URL_LENGTH) {
      throw makeError(ERROR_CODES.E_FILE_TOO_LARGE, '图片过大，请选择 10MB 以内的图片');
    }
    return dataUrl;
  }

  /**
   * 校验编辑器交回的 PNG 产物。
   * @param {unknown} dataUrl PNG dataURL
   * @returns {string} 归一化后的 dataURL
   */
  function acceptOutput(dataUrl) {
    if (typeof dataUrl !== 'string' || !PNG_DATA_URL_RE.test(dataUrl)) {
      throw makeError(ERROR_CODES.E_ROLE_INVALID, '抠图结果必须是 PNG 图片');
    }
    if (dataUrl.length > MAX_OUTPUT_URL_LENGTH) {
      throw makeError(ERROR_CODES.E_FILE_TOO_LARGE, '抠图结果过大，请重试');
    }
    return dataUrl;
  }

  /** 清空会话（幂等）：窗口关闭、完成回传后都会调用。 */
  function resetSession() {
    pendingDataUrl = '';
    pendingOpenedAt = 0;
  }

  /**
   * 打开（或聚焦 / 复用）抠图工作台，并把原图交给它。
   * @param {unknown} dataUrl 面板侧原图 dataURL
   * @returns {{opened: boolean, reused: boolean}} 结果
   */
  function open(dataUrl) {
    // 独立应用模式：没有原图载荷时清空会话、只打开窗口，由编辑器自主选图 + 本地保存。
    const standalone = typeof dataUrl !== 'string' || dataUrl === '';
    const normalized = standalone ? '' : acceptInput(dataUrl);
    const changed = normalized !== pendingDataUrl;
    pendingDataUrl = normalized;
    pendingOpenedAt = standalone ? 0 : Date.now();

    if (!winMgr || typeof winMgr.createEditorWindow !== 'function') {
      throw makeError(ERROR_CODES.E_INTERNAL, '当前环境不支持打开抠图工作台');
    }
    const result = winMgr.createEditorWindow({ onClosed: resetSession });
    const win = result && result.window ? result.window : null;
    if (!win) throw makeError(ERROR_CODES.E_INTERNAL, '当前环境不支持打开抠图工作台');

    if (!result.created && changed && typeof winMgr.reloadEditorWindow === 'function') {
      // 换了另一张图：让编辑器重新加载并取回新载荷（页面状态随之重置）。
      winMgr.reloadEditorWindow();
    } else if (typeof win.focus === 'function') {
      win.focus();
    }
    return { opened: true, reused: !result.created };
  }

  /**
   * 编辑器取回本次待编辑的原图。
   * @returns {{dataUrl: string, openedAt: number}|null} 载荷；没有会话时为 null
   */
  function payload() {
    if (!pendingDataUrl) return null;
    return { dataUrl: pendingDataUrl, openedAt: pendingOpenedAt };
  }

  /**
   * 编辑器完成回传：校验 → 清理会话 → 关窗 → 推送结果给面板。
   *
   * 关窗与 invoke 返回存在先后竞争：窗口销毁后编辑器侧的 Promise 可能收不到回执，
   * 但结果已通过 ROLE_EDITOR_RESULT 推给面板，用户可见的确认来自面板提示，
   * 因此这里同步关窗是安全的（也避免了「结果已提交但窗口还开着可以再提交」）。
   * @param {unknown} dataUrl 编辑器导出的 PNG dataURL
   * @returns {{delivered: boolean}} 结果
   */
  function submit(dataUrl) {
    const normalized = acceptOutput(dataUrl);
    resetSession();
    if (winMgr && typeof winMgr.closeEditorWindow === 'function') winMgr.closeEditorWindow();
    emit(IPC.ROLE_EDITOR_RESULT, { dataUrl: normalized });
    return { delivered: true };
  }

  /**
   * 放弃当前会话并关闭窗口（面板侧主动取消时可用）。
   * @returns {{closed: boolean}} 结果
   */
  function cancel() {
    const hadSession = Boolean(pendingDataUrl);
    resetSession();
    if (winMgr && typeof winMgr.closeEditorWindow === 'function') winMgr.closeEditorWindow();
    return { closed: hadSession };
  }

  return {
    open,
    payload,
    submit,
    cancel,
    resetSession,
    hasPending: () => Boolean(pendingDataUrl)
  };
}

module.exports = {
  createRoleEditorService,
  PNG_DATA_URL_RE,
  MAX_INPUT_URL_LENGTH,
  MAX_OUTPUT_URL_LENGTH
};
