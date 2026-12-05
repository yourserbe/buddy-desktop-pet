'use strict';

/**
 * 联机配置（Batch 0 / T-B0-4）。
 *
 * - 持久化到 `userData/settings.json` 的 `pvp` 分组：{serverUrl, nickname, lanPort, enabled, ...flags}；
 * - `serverUrl` **只接受 wss://**（Q-F：不提供 ws://）；
 * - Feature Flag（§12.2）：`enabled` 关闭时联机入口不显示、IPC 返回 `E_PVP_NOT_READY`，单机 100% 不受影响。
 *
 * 纪律：纯 Node，顶层不 require('electron')；store / randomBytes 可注入。
 */

const {
  DEFAULT_LAN_PORT,
  isValidRelayUrl,
  normalizeNick,
  isInt
} = require('./pvp-protocol');
const { lazyWs } = require('./pvp-transport');

/** 布尔型 flag 白名单（默认全部 true）。 */
const FLAG_KEYS = Object.freeze([
  'enabled', 'thunderDeterministic', 'thunderTickWaves', 'hazardsSync', 'coopSettle', 'coopDowned',
  'prediction', 'relayEnabled'
]);
/** 配置默认值。 */
const DEFAULTS = Object.freeze({
  serverUrl: '',
  nickname: '',
  lanPort: DEFAULT_LAN_PORT
});

/**
 * 归一化 pvp 分组（纯函数，store.js 与本模块共用同一套规则）。
 * @param {unknown} raw 原始分组
 * @returns {object} 归一化结果
 */
function normalizePvpSettings(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const port = Number(source.lanPort);
  const out = {
    serverUrl: typeof source.serverUrl === 'string' ? source.serverUrl.slice(0, 256) : DEFAULTS.serverUrl,
    nickname: typeof source.nickname === 'string' ? source.nickname.slice(0, 12) : DEFAULTS.nickname,
    lanPort: isInt(port, 1024, 65535) ? port : DEFAULTS.lanPort
  };
  for (const key of FLAG_KEYS) {
    out[key] = source[key] !== false;
  }
  return out;
}

/**
 * 创建联机配置服务。
 * @param {{store?: object, randomBytes?: function, wsAvailable?: () => boolean}} [deps] 注入项
 * @returns {{get: function, set: function, hasRelay: function, flags: function}} 服务
 */
function createPvpConfig(deps = {}) {
  const store = deps.store || null;
  const randomBytes = deps.randomBytes || require('node:crypto').randomBytes;
  const wsAvailable = typeof deps.wsAvailable === 'function'
    ? deps.wsAvailable
    : () => Boolean(lazyWs());

  /** 内存兜底：store 不可用（精简测试桩）时仍可工作。 */
  let memory = normalizePvpSettings({});

  function readGroup() {
    if (store && typeof store.getSettings === 'function') {
      const settings = store.getSettings();
      if (settings && typeof settings === 'object' && settings.pvp) {
        return normalizePvpSettings(settings.pvp);
      }
    }
    return normalizePvpSettings(memory);
  }

  function writeGroup(group) {
    memory = normalizePvpSettings(group);
    if (store && typeof store.setSettings === 'function') {
      store.setSettings({ pvp: memory });
    }
  }

  /**
   * 读取配置（对渲染层暴露的形状）。
   * @returns {{serverUrl: string, nickname: string, lanPort: number, hasRelay: boolean, wsAvailable: boolean, enabled: boolean, flags: object}} 配置
   */
  function get() {
    const group = readGroup();
    const flags = {};
    for (const key of FLAG_KEYS) flags[key] = group[key];
    return {
      serverUrl: group.serverUrl,
      nickname: group.nickname,
      lanPort: group.lanPort,
      hasRelay: isValidRelayUrl(group.serverUrl),
      wsAvailable: Boolean(wsAvailable()),
      enabled: group.enabled,
      flags
    };
  }

  /**
   * 写入配置补丁。
   * @param {object} patch 补丁
   * @returns {object} 写入后的配置
   * @throws {Error} 非法值抛带 code 的错误
   */
  function set(patch) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      const error = new Error('配置补丁必须是对象');
      error.code = 'E_INVALID_ARG';
      throw error;
    }
    const next = readGroup();
    if (Object.prototype.hasOwnProperty.call(patch, 'serverUrl')) {
      const url = typeof patch.serverUrl === 'string' ? patch.serverUrl.trim() : '';
      if (url && !isValidRelayUrl(url)) {
        const error = new Error('中转服务器地址必须以 wss:// 开头');
        error.code = 'E_PVP_BAD_ADDR';
        throw error;
      }
      next.serverUrl = url;
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'nickname')) {
      next.nickname = normalizeNick(patch.nickname, randomBytes);
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'lanPort')) {
      const port = Number(patch.lanPort);
      if (!isInt(port, 1024, 65535)) {
        const error = new Error('端口必须在 1024 到 65535 之间');
        error.code = 'E_INVALID_ARG';
        throw error;
      }
      next.lanPort = port;
    }
    for (const key of FLAG_KEYS) {
      if (Object.prototype.hasOwnProperty.call(patch, key)) {
        next[key] = patch[key] !== false;
      }
    }
    writeGroup(next);
    return get();
  }

  /** @returns {boolean} 是否已配置可用的 wss 中转地址 */
  function hasRelay() {
    return isValidRelayUrl(readGroup().serverUrl);
  }

  /** @returns {object} 全部 flag 快照 */
  function flags() {
    const group = readGroup();
    const out = {};
    for (const key of FLAG_KEYS) out[key] = group[key];
    return out;
  }

  return { get, set, hasRelay, flags };
}

module.exports = {
  FLAG_KEYS,
  DEFAULTS,
  normalizePvpSettings,
  createPvpConfig
};
