'use strict';

/**
 * 局域网发现（Batch 0 / T-B0-3）。
 *
 * - 主机每 1000ms 向 `255.255.255.255:45732` 广播 + 向 `239.255.42.99:45732` 组播（双通道）；
 * - 客机 `scan(windowMs)` 绑定 UDP 45732（reuseAddr），收集 1500ms 后按房间码去重返回；
 * - 绑定失败时 `degraded: true`，UI 降级为"仅手动 IP"（§3.7）。
 *
 * 纪律：顶层不 require('electron')、不 require('ws')；dgram 可注入；
 * 信标 ≤ 512 字节且**不含任何敏感信息**（无 IP / 路径 / 端口以外的内容）。
 */

const {
  DISCOVERY_PORT,
  DISCOVERY_MULTICAST,
  BEACON_MAGIC,
  MAX_BEACON_BYTES,
  PROTO_VERSION,
  GAMES,
  MODES,
  isValidRoomCode,
  isValidNick,
  isInt,
  isStr
} = require('./pvp-protocol');

/** 主机宣告周期。 */
const ANNOUNCE_INTERVAL_MS = 1000;
/** 默认扫描窗口（§2.6，R-03 要求 ≤ 2000ms）。 */
const DEFAULT_SCAN_MS = 1500;
/** 扫描窗口上限（防止渲染层传入超大值把主进程挂住）。 */
const MAX_SCAN_MS = 2000;

/**
 * 编码 UDP 信标。
 * @param {{code: string, game: string, mode: string, nick: string, port: number, state: string}} beacon 信标
 * @returns {string|null} JSON 文本；非法或超长返回 null
 */
function encodeBeacon(beacon) {
  if (!beacon || typeof beacon !== 'object') return null;
  if (!isValidRoomCode(beacon.code)) return null;
  if (!GAMES.includes(beacon.game)) return null;
  if (!isStr(beacon.mode, 24) || !MODES[beacon.game].includes(beacon.mode)) return null;
  if (!isValidNick(beacon.nick)) return null;
  if (!isInt(beacon.port, 1024, 65535)) return null;
  const state = isStr(beacon.state, 16) ? beacon.state : 'waiting';
  const text = JSON.stringify({
    p: BEACON_MAGIC,
    v: PROTO_VERSION,
    code: beacon.code,
    game: beacon.game,
    mode: beacon.mode,
    nick: beacon.nick,
    port: beacon.port,
    state
  });
  if (Buffer.byteLength(text, 'utf8') > MAX_BEACON_BYTES) return null;
  return text;
}

/**
 * 解码 UDP 信标。
 * @param {Buffer|string} raw 原始数据
 * @returns {object|null} 信标对象；非法返回 null
 */
function decodeBeacon(raw) {
  let parsed;
  try {
    parsed = JSON.parse(typeof raw === 'string' ? raw : Buffer.from(raw).toString('utf8'));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  if (parsed.p !== BEACON_MAGIC || parsed.v !== PROTO_VERSION) return null;
  if (!isValidRoomCode(parsed.code)) return null;
  if (!GAMES.includes(parsed.game)) return null;
  if (!isStr(parsed.mode, 24) || !MODES[parsed.game].includes(parsed.mode)) return null;
  if (!isValidNick(parsed.nick)) return null;
  if (!isInt(parsed.port, 1024, 65535)) return null;
  return {
    code: parsed.code,
    game: parsed.game,
    mode: parsed.mode,
    nick: parsed.nick,
    port: parsed.port,
    state: isStr(parsed.state, 16) ? parsed.state : 'waiting'
  };
}

/**
 * 创建发现服务。
 * @param {{dgram?: object}} [deps] 注入项
 * @returns {{announce: function, scan: function, stop: function}} 发现服务
 */
function createDiscovery(deps = {}) {
  const dgram = deps.dgram || require('node:dgram');
  /** @type {Set<object>} */
  const sockets = new Set();
  /** @type {Set<NodeJS.Timeout>} */
  const timers = new Set();

  /**
   * 周期宣告信标（广播 + 组播双通道）。
   * @param {object} beacon 信标
   * @param {number} [intervalMs] 周期
   * @returns {function(): void} 停止函数
   */
  function announce(beacon, intervalMs = ANNOUNCE_INTERVAL_MS) {
    const text = encodeBeacon(beacon);
    if (!text) return () => {};
    const buffer = Buffer.from(text, 'utf8');
    let sock;
    try {
      sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    } catch {
      return () => {};
    }
    sockets.add(sock);
    // 绑定失败（防火墙 / 端口被占）时静默降级：宣告不可用不影响已建立的直连。
    sock.on('error', () => {});
    let bound = false;
    const sendAll = () => {
      if (!bound) return;
      try {
        sock.send(buffer, 0, buffer.length, DISCOVERY_PORT, '255.255.255.255');
      } catch { /* 忽略：部分网卡不支持广播 */ }
      try {
        sock.send(buffer, 0, buffer.length, DISCOVERY_PORT, DISCOVERY_MULTICAST);
      } catch { /* 忽略：未加入组播组时可能失败 */ }
    };
    sock.bind(0, () => {
      bound = true;
      try { sock.setBroadcast(true); } catch { /* 忽略 */ }
      try { sock.addMembership(DISCOVERY_MULTICAST); } catch { /* 忽略 */ }
      sendAll();
    });
    const timer = setInterval(sendAll, Math.max(200, intervalMs));
    if (typeof timer.unref === 'function') timer.unref();
    timers.add(timer);
    return () => {
      clearInterval(timer);
      timers.delete(timer);
      sockets.delete(sock);
      try { sock.close(); } catch { /* 忽略 */ }
    };
  }

  /**
   * 扫描局域网房间。
   * @param {number} [windowMs] 收集窗口（上限 2000ms）
   * @returns {Promise<{rooms: object[], degraded: boolean}>} 扫描结果
   */
  function scan(windowMs = DEFAULT_SCAN_MS) {
    const wait = isInt(windowMs, 100, MAX_SCAN_MS) ? windowMs : DEFAULT_SCAN_MS;
    return new Promise((resolve) => {
      /** @type {Map<string, object>} */
      const found = new Map();
      let sock;
      try {
        sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      } catch {
        resolve({ rooms: [], degraded: true });
        return;
      }
      sockets.add(sock);
      let settled = false;
      const finish = (degraded) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        sockets.delete(sock);
        try { sock.close(); } catch { /* 忽略 */ }
        resolve({ rooms: [...found.values()], degraded });
      };
      // 注意：扫描定时器**不得 unref**——它承担"必然 resolve"的职责；
      // 若被 unref，在无真实 socket 保活的环境（无显示器单测 / 假 dgram）里事件循环会提前排空，
      // 导致 scan() 永远不返回。
      const timer = setTimeout(() => finish(false), wait);

      sock.on('error', () => finish(true));
      sock.on('message', (data, rinfo) => {
        const beacon = decodeBeacon(data);
        if (!beacon) return;
        // 按房间码去重；同一房间保留首次出现的主机地址。
        if (found.has(beacon.code)) return;
        found.set(beacon.code, {
          code: beacon.code,
          game: beacon.game,
          mode: beacon.mode,
          nick: beacon.nick,
          host: rinfo && typeof rinfo.address === 'string' ? rinfo.address : '',
          port: beacon.port,
          state: beacon.state
        });
      });
      try {
        sock.bind(DISCOVERY_PORT, () => {
          try { sock.addMembership(DISCOVERY_MULTICAST); } catch { /* 忽略 */ }
        });
      } catch {
        finish(true);
      }
    });
  }

  /** 关闭全部 socket 与定时器。 */
  function stop() {
    for (const timer of timers) clearInterval(timer);
    timers.clear();
    for (const sock of sockets) {
      try { sock.close(); } catch { /* 忽略 */ }
    }
    sockets.clear();
  }

  return { announce, scan, stop };
}

module.exports = {
  ANNOUNCE_INTERVAL_MS,
  DEFAULT_SCAN_MS,
  MAX_SCAN_MS,
  encodeBeacon,
  decodeBeacon,
  createDiscovery
};
