'use strict';

/**
 * 联机对战传输层（Batch 0 / T-B0-3）。
 *
 * - `LanTransport`：主进程内 `ws.WebSocketServer`（默认 TCP 45731，EADDRINUSE 自动降级 `listen(0)`）；
 * - `createWsClient`：客机直连（`ws://私有网段`）或中转（**只接受 `wss://`**）；
 * - `wrapSocket`：把 `ws` 的 socket 适配成统一的 PvpTransport 接口。
 *
 * 纪律：
 *  - **顶层不 require('ws')**：ws 走惰性 require（沿用 main/music-plugin.js 的 lazyModule 范式），
 *    缺失时抛 `E_PVP_NO_WS`，由 IPC 层转成中文提示并让 UI 置灰；
 *  - **顶层不 require('electron')**：全部依赖可注入，便于无显示器双实例测试；
 *  - 所有 `socket.on('error')` 必须有 handler，否则进程崩溃。
 */

const { DEFAULT_LAN_PORT, MAX_SNAP_BYTES, isValidRelayUrl } = require('./pvp-protocol');

/** ws 单帧接收上限：略高于 snap 的 16KB，超限由 ws 自行断开。 */
const MAX_PAYLOAD_BYTES = MAX_SNAP_BYTES + 1024;
/** 握手超时（§2.6）。 */
const HANDSHAKE_TIMEOUT_MS = 5000;

/**
 * 惰性获取 ws 模块。
 * @returns {object|null} ws 模块；缺失返回 null
 */
function lazyWs() {
  try {
    // eslint-disable-next-line global-require
    return require('ws');
  } catch {
    return null;
  }
}

/**
 * 构造缺依赖错误。
 * @returns {Error} 带 code 的错误
 */
function wsMissingError() {
  const error = new Error('联机模块不可用（缺少依赖）');
  error.code = 'E_PVP_NO_WS';
  return error;
}

/**
 * 把 ws socket 适配为统一传输接口。
 *
 * 二进制帧一律转成空字符串交给上层：JSON.parse('') 必然失败，
 * 会被计为一条非法消息（不致命），符合"只接受 UTF-8 JSON 文本帧"的协议约束。
 *
 * @param {object} socket ws 的 WebSocket 实例
 * @returns {{send: function, close: function, onMessage: function, onClose: function, isOpen: function}} 传输接口
 */
function wrapSocket(socket) {
  return {
    /** @param {string} frame 文本帧 */
    send(frame) {
      if (socket.readyState === 1) socket.send(frame);
    },
    /**
     * @param {number} [code] 关闭码
     * @param {string} [reason] 关闭原因
     */
    close(code, reason) {
      try {
        socket.close(code, reason);
      } catch {
        // 已关闭的 socket 再 close 会抛，忽略即可。
      }
    },
    /** @param {function(string): void} cb 文本帧回调 */
    onMessage(cb) {
      socket.on('message', (data, isBinary) => {
        cb(isBinary ? '' : String(data));
      });
    },
    /** @param {function(number): void} cb 关闭回调 */
    onClose(cb) {
      socket.on('close', (code) => cb(typeof code === 'number' ? code : 1006));
    },
    /** @returns {boolean} 是否处于 OPEN */
    isOpen() {
      return socket.readyState === 1;
    }
  };
}

/**
 * 创建局域网服务端传输。
 *
 * @param {{ws?: object}} [deps] 注入项（ws 模块）
 * @returns {{start: function, onConnection: function, stop: function, getPort: function, isPortFallback: function}} 传输对象
 */
function createLanTransport(deps = {}) {
  const wsMod = deps.ws || lazyWs();
  if (!wsMod) throw wsMissingError();

  let server = null;
  let port = 0;
  let portFallback = false;
  let connectionCb = null;
  /** @type {Set<object>} */
  const sockets = new Set();

  /**
   * 监听指定端口。
   * @param {number} targetPort 目标端口（0 表示由 OS 分配）
   * @returns {Promise<number>} 实际端口
   */
  function listen(targetPort) {
    return new Promise((resolve, reject) => {
      const srv = new wsMod.WebSocketServer({
        host: '0.0.0.0',
        port: targetPort,
        maxPayload: MAX_PAYLOAD_BYTES
      });
      let settled = false;
      const onError = (err) => {
        if (settled) return;
        settled = true;
        try { srv.close(); } catch { /* 忽略 */ }
        reject(err);
      };
      srv.once('error', onError);
      srv.once('listening', () => {
        if (settled) return;
        settled = true;
        srv.removeListener('error', onError);
        // 运行期错误必须有人接，否则进程崩溃。
        srv.on('error', () => {});
        server = srv;
        const address = srv.address();
        port = address && typeof address.port === 'number' ? address.port : targetPort;
        srv.on('connection', (socket) => {
          sockets.add(socket);
          socket.on('error', () => {});
          socket.on('close', () => sockets.delete(socket));
          if (connectionCb) connectionCb(wrapSocket(socket), socket);
        });
        resolve(port);
      });
    });
  }

  /**
   * 启动监听；默认端口被占用时自动改用 OS 分配端口（§3.7）。
   * @param {number} [preferredPort] 期望端口
   * @returns {Promise<number>} 实际端口
   */
  async function start(preferredPort = DEFAULT_LAN_PORT) {
    if (server) return port;
    try {
      port = await listen(preferredPort);
      portFallback = false;
    } catch (error) {
      if (!error || error.code !== 'EADDRINUSE') throw error;
      port = await listen(0);
      portFallback = true;
    }
    return port;
  }

  /** @param {function(object, object): void} cb 连接回调（link, socket） */
  function onConnection(cb) {
    connectionCb = cb;
  }

  /** 关闭服务端与全部连接。 */
  function stop() {
    for (const socket of sockets) {
      try { socket.terminate(); } catch { /* 忽略 */ }
    }
    sockets.clear();
    if (server) {
      try { server.close(); } catch { /* 忽略 */ }
      server = null;
    }
    port = 0;
  }

  return {
    start,
    onConnection,
    stop,
    getPort: () => port,
    isPortFallback: () => portFallback
  };
}

/**
 * 创建 WebSocket 客户端连接（客机直连或中转）。
 *
 * @param {{ws?: object}} [deps] 注入项
 * @param {{url: string, handshakeTimeoutMs?: number}} target 目标
 * @returns {Promise<object>} 已 open 的传输接口
 */
function createWsClient(deps = {}, target = {}) {
  const wsMod = deps.ws || lazyWs();
  if (!wsMod) return Promise.reject(wsMissingError());
  const url = typeof target.url === 'string' ? target.url : '';
  if (!url) {
    const error = new Error('服务器不可达');
    error.code = 'E_PVP_UNREACHABLE';
    return Promise.reject(error);
  }
  // 中转只接受 wss://；局域网直连由调用方拼 ws://私有网段。
  if (url.startsWith('wss://') && !isValidRelayUrl(url)) {
    const error = new Error('跨网请配置中转服务器');
    error.code = 'E_PVP_BAD_ADDR';
    return Promise.reject(error);
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    let socket;
    try {
      socket = new wsMod.WebSocket(url, {
        maxPayload: MAX_PAYLOAD_BYTES,
        handshakeTimeout: target.handshakeTimeoutMs || HANDSHAKE_TIMEOUT_MS
      });
    } catch (error) {
      const wrapped = new Error('服务器不可达');
      wrapped.code = 'E_PVP_UNREACHABLE';
      wrapped.cause = error;
      reject(wrapped);
      return;
    }
    socket.on('error', (error) => {
      if (settled) return;
      settled = true;
      const wrapped = new Error('服务器不可达');
      wrapped.code = 'E_PVP_UNREACHABLE';
      wrapped.cause = error;
      reject(wrapped);
    });
    socket.on('open', () => {
      if (settled) return;
      settled = true;
      resolve(wrapSocket(socket));
    });
    socket.on('close', () => {
      if (settled) return;
      settled = true;
      const wrapped = new Error('网络超时');
      wrapped.code = 'E_PVP_TIMEOUT';
      reject(wrapped);
    });
  });
}

module.exports = {
  MAX_PAYLOAD_BYTES,
  HANDSHAKE_TIMEOUT_MS,
  lazyWs,
  wsMissingError,
  wrapSocket,
  createLanTransport,
  createWsClient
};
