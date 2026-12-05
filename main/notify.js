'use strict';

/**
 * 系统通知封装。遵循设置中的 general.reminderEnabled，
 * 托盘隐藏状态下依旧可以触发（通知由主进程发出，与窗口可见性无关）。
 */

/**
 * @param {{getSettings: function}} deps 依赖
 */
function createNotifier(deps = {}) {
  const getSettings = typeof deps.getSettings === 'function' ? deps.getSettings : () => ({});
  let NotificationClass = null;
  try {
    // 延迟加载，便于纯逻辑模块在 Node 环境下被引用。
    ({ Notification: NotificationClass } = require('electron'));
  } catch {
    NotificationClass = null;
  }

  /**
   * 发送通知。
   * @param {string} title 标题
   * @param {string} body 内容
   * @returns {boolean} 是否成功发出
   */
  function send(title, body) {
    const settings = getSettings() || {};
    if (settings.general && settings.general.reminderEnabled === false) return false;
    if (!NotificationClass || typeof NotificationClass.isSupported !== 'function') return false;
    if (!NotificationClass.isSupported()) return false;
    try {
      const notification = new NotificationClass({
        title: String(title || 'Buddy 提醒'),
        body: String(body || ''),
        silent: false
      });
      notification.show();
      return true;
    } catch {
      return false;
    }
  }

  return { send };
}

module.exports = { createNotifier };
