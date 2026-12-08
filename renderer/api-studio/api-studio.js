/* Buddy API Studio v4.3.0 · 启动入口。
 * 实际逻辑拆分在 js/ 目录：core（状态与模型）→ views（渲染）→ actions（动作）→ modals（弹层）→ bind（事件与启动）。
 * 所有网络请求由主进程服务发出，渲染层 CSP 为 connect-src 'none'，不直接联网；
 * 集合 / 历史 / Cookie / 环境变量只存本地 JSON。
 */
'use strict';

(function startApiStudio() {
  const boot = () => {
    if (!window.AS || typeof window.AS.boot !== 'function') {
      const toastNode = document.querySelector('#as-toast');
      if (toastNode) {
        toastNode.textContent = '接口工作台脚本加载失败，请重启应用';
        toastNode.dataset.error = 'true';
        toastNode.classList.add('show');
      }
      return;
    }
    Promise.resolve(window.AS.boot()).catch((err) => {
      const toastNode = document.querySelector('#as-toast');
      if (toastNode) {
        toastNode.textContent = `启动失败：${err && err.message ? err.message : err}`;
        toastNode.dataset.error = 'true';
        toastNode.classList.add('show');
      }
    });
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
}());
