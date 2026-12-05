'use strict';

/**
 * 星漫剧场 · 片源注册表与失败降级。
 *
 * 对照上游 open-apex-drama 的 `lib/providers/data_providers.dart`：
 *   - `DataMode` 开关 → 这里的 `createRepositories(mode)`
 *   - `homeFeedProvider` 的降级 → 这里的 `withFallback`（失败降级到演示数据并标记原因）
 *
 * **新增片源只需两步**：
 *   1. 写一个文件，导出 `{ label, isReady?, catalog, rank, playback }`（形状见 repositories.js）；
 *   2. 在下面 `PROVIDER_DEFS` 里登记，或运行时调 `registerProvider(id, def)`。
 * UI 一行都不用改。
 *
 * 网络注意：`drama.html` 的 CSP 是 `connect-src 'none'`，渲染层不能直接发请求。
 * 真实片源必须把请求交给主进程受控代理（参考现有 WebDAV 同步走 `buddyAPI.dramaSync`），
 * 再由本层把结果包装成契约模型。
 */

import {
  ApiError, toApiError, assertProvider, bundleHasPlayableStream, bundleAllUndecodable,
  CATALOG_METHODS
} from './repositories.js';
import { createMockProvider } from './mock-repositories.js';

/** 已登记的片源。新增片源在这里加一行即可。 */
const PROVIDER_DEFS = new Map([
  ['mock', { label: '演示数据', create: (opts) => createMockProvider(opts) }]
]);

/** 运行时登记片源（插件化接入用）。重复登记会覆盖，便于测试替换。 */
export function registerProvider(id, def) {
  const key = String(id || '').trim();
  if (!key) throw new ApiError({ code: 'BAD_RESPONSE', message: '片源 id 不能为空' });
  if (!def || typeof def.create !== 'function') {
    throw new ApiError({ code: 'BAD_RESPONSE', message: `片源 ${key} 必须提供 create()` });
  }
  PROVIDER_DEFS.set(key, { label: String(def.label || key), create: def.create });
  return key;
}

export function listProviders() {
  return [...PROVIDER_DEFS.entries()].map(([id, def]) => ({ id, label: def.label }));
}

export function hasProvider(id) { return PROVIDER_DEFS.has(String(id || '')); }

/** 永远可用的兜底片源：任何模式下都能构造出来。 */
function mockProvider() {
  const def = PROVIDER_DEFS.get('mock');
  return assertProvider(def.create({}), '演示数据');
}

/**
 * 给仓库套上降级：真实片源失败时改用演示数据，并把原因写进 `status`。
 *
 * 降级策略（不是无脑全降级）：
 *   - 浏览类（catalog / rank）→ 降级。宁可给演示内容，也不要白屏。
 *   - 播放类（episodes / resolve）→ **不降级**。用户点的是真实剧集，
 *     拿演示分镜顶替只会让人以为片子就长这样；必须把原因报出来。
 *   - 弹幕 → 永不抛错，失败返回空数组（弹幕是锦上添花，不该影响播放）。
 *
 * @param {object} real     真实片源（{ catalog, rank, playback }）
 * @param {object} fallback 兜底片源（同形状）
 * @param {object} status   就地写入 isFallback / fallbackReason / lastError
 */
export function withFallback(real, fallback, status) {
  const mark = (err) => {
    const e = toApiError(err);
    status.isFallback = true;
    status.fallbackReason = e.userMessage;
    status.lastError = e;
    return e;
  };
  const clear = () => {
    status.isFallback = false;
    status.fallbackReason = '';
    status.lastError = null;
  };
  const degrade = (group, name) => async (...args) => {
    try {
      const out = await real[group][name](...args);
      clear();
      return out;
    } catch (err) {
      mark(err);
      return fallback[group][name](...args);
    }
  };
  const passthrough = (group, name) => async (...args) => real[group][name](...args);
  const safe = (group, name, empty) => async (...args) => {
    try { return await real[group][name](...args); } catch { return empty; }
  };

  const catalog = {};
  for (const m of CATALOG_METHODS) catalog[m] = degrade('catalog', m);
  const rank = { rankPage: degrade('rank', 'rankPage') };
  const playback = {
    episodes: passthrough('playback', 'episodes'),
    resolve: passthrough('playback', 'resolve'),
    resolveForPlayback: passthrough('playback', 'resolveForPlayback'),
    invalidate: (episodeId) => { try { real.playback.invalidate(episodeId); } catch { /* 作废缓存失败无害 */ } },
    danmaku: safe('playback', 'danmaku', [])
  };
  return { catalog, rank, playback };
}

/**
 * 按模式取一套仓库。任何失败都退回演示数据并说明原因，界面永不白屏。
 *
 * @param {string} mode 片源 id（见 listProviders）
 * @returns {Promise<{mode:string,label:string,catalog:object,rank:object,playback:object,status:object}>}
 */
export async function createRepositories(mode = 'mock') {
  const wanted = String(mode || 'mock');
  const status = { mode: wanted, label: '演示数据', isFallback: false, fallbackReason: '', lastError: null };
  const mock = mockProvider();
  const fallbackOnly = (reason, err = null) => {
    status.mode = 'mock';
    status.label = mock.label;
    status.isFallback = true;
    status.fallbackReason = reason;
    status.lastError = err;
    return { mode: 'mock', label: mock.label, catalog: mock.catalog, rank: mock.rank, playback: mock.playback, status };
  };

  if (wanted === 'mock') {
    return { mode: 'mock', label: mock.label, catalog: mock.catalog, rank: mock.rank, playback: mock.playback, status };
  }
  const def = PROVIDER_DEFS.get(wanted);
  if (!def) return fallbackOnly(`未知片源「${wanted}」，已改用演示数据`);

  let provider;
  try {
    provider = assertProvider(def.create({}), def.label);
  } catch (err) {
    const e = toApiError(err, 'BAD_RESPONSE');
    return fallbackOnly(`${def.label}不可用：${e.userMessage}`, e);
  }
  status.label = provider.label;

  if (typeof provider.isReady === 'function') {
    try {
      const ready = await provider.isReady();
      if (!ready) return fallbackOnly(`${provider.label}还没有配置好，已改用演示数据`, new ApiError({ code: 'NOT_CONFIGURED' }));
    } catch (err) {
      const e = toApiError(err);
      return fallbackOnly(`${provider.label}不可用：${e.userMessage}`, e);
    }
  }

  const wrapped = withFallback(provider, mock, status);
  return { mode: wanted, label: provider.label, catalog: wrapped.catalog, rank: wrapped.rank, playback: wrapped.playback, status };
}

/**
 * 播放解析失败时给用户一句人话，而不是黑屏。
 * @returns {string}
 */
export function describePlaybackFailure(err, bundle) {
  if (bundle && bundleAllUndecodable(bundle)) {
    return '这个视频用的编码本机播放器解不了（音频与弹幕正常），请换一个清晰度或换一集。';
  }
  if (bundle && !bundleHasPlayableStream(bundle)) {
    return '这一集暂时没有可播放的线路，请稍后重试或换一集。';
  }
  const e = toApiError(err);
  return e.userMessage;
}
