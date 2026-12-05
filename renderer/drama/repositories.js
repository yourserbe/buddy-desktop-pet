'use strict';

/**
 * 星漫剧场 · 片源契约与域模型。
 *
 * 结构对照上游 open-apex-drama：
 *   - `lib/models/*.dart`            → 本文件的 createXxx 域模型
 *   - `lib/data/repository/repositories.dart` → 三个仓库契约（Catalog / Rank / Playback）
 *   - `lib/data/remote/openhongguo_service.dart` 的 ApiException → 本文件的 ApiError
 *
 * 设计要点（都来自上游，值得保留）：
 *   1. **UI 只依赖契约**。换片源 = 新增一个实现文件，UI 一行不改。
 *   2. **游标分页**。`cursor` 原样回传即可翻页，`hasMore=false` 表示到底。
 *   3. **失败必须明示**。真实源失败要么抛 ApiError（带面向用户的中文文案），
 *      要么由 providers.js 降级到演示数据并标记 isFallback/fallbackReason —— 绝不静默黑屏。
 *   4. **选流规则统一**。优先未加密，再取分辨率最高；无法解码的流（如 bytevc2）
 *      必须被排除，全部不可解码时要明确报错而不是黑屏。
 *
 * 本工程与上游的差异：时间轴引擎以毫秒为单位，所以时长字段统一用 `durationMs`
 * （上游是 `durationSeconds`）；`StreamInfo` 额外带 `source` 与 `timeline`，
 * 用来表达「程序化分镜」这种没有媒体地址的演示流。
 */

/* ── 错误模型 ── */

/** 错误码 → 面向用户的文案。未知错误码一律给中性文案，不把内部细节甩给用户。 */
export const API_ERROR_MESSAGES = Object.freeze({
  RATE_LIMITED: '请求太频繁了，稍等一下再试',
  ANONYMOUS_LIMITED: '内容暂时获取失败，请稍后重试',
  DEVICE_REJECTED: '内容暂时获取失败，请稍后重试',
  AUTHENTICATION_REQUIRED: '该内容暂不支持匿名访问',
  CHALLENGE_REQUIRED: '该内容暂不支持匿名访问',
  CONTENT_UNAVAILABLE: '内容已下架或暂不可用',
  TRANSPORT: '网络异常，请检查网络后重试',
  NOT_FOUND: '没有找到这个内容',
  UNSUPPORTED: '当前片源暂不支持这个功能',
  NOT_CONFIGURED: '还没有配置片源',
  BAD_RESPONSE: '片源返回的数据格式不对'
});

export class ApiError extends Error {
  /**
   * @param {object} o
   * @param {string} o.code        机器可读错误码，见 API_ERROR_MESSAGES
   * @param {string} [o.message]   内部信息（写日志用，不直接展示）
   * @param {boolean} [o.retryable]
   * @param {number} [o.retryAfterMs]
   */
  constructor({ code, message = '', retryable = false, retryAfterMs = null } = {}) {
    super(message || code || 'ApiError');
    this.name = 'ApiError';
    this.code = String(code || 'UNKNOWN');
    this.retryable = Boolean(retryable);
    this.retryAfterMs = Number.isFinite(retryAfterMs) ? retryAfterMs : null;
  }

  /** 面向用户的提示文案。 */
  get userMessage() {
    return API_ERROR_MESSAGES[this.code] || '内容暂时获取失败，请稍后重试';
  }

  static is(err) { return err instanceof ApiError || (Boolean(err) && err.name === 'ApiError'); }
}

/** 把任意异常归一成 ApiError，避免把底层栈直接抛给 UI。 */
export function toApiError(err, fallbackCode = 'TRANSPORT') {
  if (ApiError.is(err)) return err;
  const message = err && err.message ? String(err.message) : String(err);
  return new ApiError({ code: fallbackCode, message, retryable: true });
}

/* ── 基础工具 ── */

const str = (v, fallback = '') => (v == null ? fallback : String(v));
const num = (v, fallback = 0) => { const n = Number(v); return Number.isFinite(n) ? n : fallback; };
const bool = (v, fallback = false) => (typeof v === 'boolean' ? v : fallback);
const list = (v) => (Array.isArray(v) ? v.slice() : []);

/** '#rrggbb' 归一化；非法值退回 fallback，避免脏数据把渐变算成 NaN。 */
export function normalizeHex(v, fallback = '#333333') {
  const s = str(v).trim();
  return /^#[0-9a-f]{6}$/i.test(s) ? s : fallback;
}

/* ── 域模型 ── */

/**
 * 剧集元数据。**不带分集数组** —— 分集一律走 `PlaybackRepository.episodes()`，
 * 否则真实片源（只有列表接口）会被迫一次性吐全部分集。
 *
 * @param {object} raw
 */
export function createDrama(raw = {}) {
  const coverColors = list(raw.coverColors).slice(0, 3).map((c, i) => normalizeHex(c, ['#333333', '#666666', '#999999'][i]));
  while (coverColors.length < 3) coverColors.push(['#333333', '#666666', '#999999'][coverColors.length]);
  const episodeCount = Math.max(0, Math.trunc(num(raw.episodeCount, 0)));
  const rating = Math.min(10, Math.max(0, num(raw.rating, 0)));
  const viewers = str(raw.viewers);
  return {
    id: str(raw.id),
    title: str(raw.title, '未命名'),
    kind: str(raw.kind, '短剧'),
    category: str(raw.category, '其他'),
    tags: list(raw.tags).map((t) => str(t)).filter(Boolean),
    episodeCount,
    rating,
    viewers,
    description: str(raw.description),
    episodeTitles: list(raw.episodeTitles).map((t) => str(t)).filter(Boolean),
    badge: raw.badge ? str(raw.badge) : null,
    /** 真实封面图地址；为空时 UI 用渐变占位。 */
    coverUrl: str(raw.coverUrl),
    /** 所属合集总季数；0/1 表示单季，卡片不显示季数角标。 */
    seasonCount: Math.max(0, Math.trunc(num(raw.seasonCount, 0))),
    coverColors,
    // ── 以下为本工程 UI 直接消费的派生字段 ──
    cover: { from: coverColors[0], to: coverColors[1], glow: coverColors[2], angle: 135 },
    palette: coverColors.slice(),
    /** 榜单排序用的热度。真实片源没给就按评分兜底，保证排序稳定。 */
    heat: Number.isFinite(Number(raw.heat)) ? Number(raw.heat) : Math.round(rating * 10000 + (parseFloat(viewers) || 0) * 10)
  };
}

/** 发现/搜索/筛选的一页：条目 + 下一页游标。 */
export function createDramaPage(raw = {}) {
  return {
    items: list(raw.items).map(createDrama),
    cursor: str(raw.cursor),
    hasMore: bool(raw.hasMore, Boolean(raw.cursor))
  };
}

/** 一条公开列出的分集。 */
export function createEpisodeInfo(raw = {}) {
  const durationMs = Math.max(0, Math.trunc(num(raw.durationMs, 0)));
  return {
    id: str(raw.id),
    seriesId: str(raw.seriesId),
    index: Math.max(0, Math.trunc(num(raw.index, 0))),
    number: Math.max(1, Math.trunc(num(raw.number, 1))),
    title: str(raw.title, '正片'),
    durationMs,
    /** 是否有可播内容。false 时 UI 应置灰而不是点开黑屏。 */
    playable: bool(raw.playable, true)
  };
}

/** 播放模型中的一个流表示形式。 */
export function createStreamInfo(raw = {}) {
  const source = raw.source === 'frame' ? 'frame' : 'video';
  const timeline = raw.timeline && Array.isArray(raw.timeline.frames) && raw.timeline.frames.length
    ? { frames: raw.timeline.frames, durationMs: Math.max(0, Math.trunc(num(raw.timeline.durationMs, 0))) }
    : null;
  return {
    definition: str(raw.definition, '标清'),
    /**
     * 'video' = 真实媒体地址；'frame' = 本地程序化分镜（演示数据专用，没有地址）。
     * 真实片源只会给 'video'。
     */
    source,
    url: str(raw.url),
    backupUrl: str(raw.backupUrl),
    codec: str(raw.codec),
    width: Math.max(0, Math.trunc(num(raw.width, 0))),
    height: Math.max(0, Math.trunc(num(raw.height, 0))),
    hls: bool(raw.hls),
    dash: bool(raw.dash),
    protected: bool(raw.protected),
    encryption: str(raw.encryption),
    /** 仅 source==='frame'：分镜时间轴，供 Canvas 渲染。 */
    timeline
  };
}

/** 一次播放解析的结果：候选流 + 可用内容密钥。 */
export function createPlaybackBundle(raw = {}) {
  return {
    episodeId: str(raw.episodeId),
    streams: list(raw.streams).map(createStreamInfo),
    /** 16 字节 AES 密钥的小写十六进制；未加密或解析失败时为空。 */
    contentKeyHex: str(raw.contentKeyHex),
    /** 流地址失效时间（unix 秒）；0 表示未知。 */
    expiresAt: Math.max(0, Math.trunc(num(raw.expiresAt, 0))),
    durationMs: Math.max(0, Math.trunc(num(raw.durationMs, 0))),
    durationSeconds: Math.max(0, Math.trunc(num(raw.durationMs, 0) / 1000)),
    /** 解析时一并带回的分集信息，省得 UI 再查一次。 */
    episode: raw.episode ? createEpisodeInfo(raw.episode) : null
  };
}

/** 一条待渲染的弹幕：文案 + 出现时间。 */
export function createDanmakuCue(raw = {}) {
  return { text: str(raw.text), offsetMs: Math.max(0, Math.trunc(num(raw.offsetMs, 0))) };
}

/** 搜索候选：联想词或热词条目。 */
export function createSearchCandidate(raw = {}) {
  return {
    text: str(raw.text),
    seriesId: str(raw.seriesId),
    coverUrl: str(raw.coverUrl),
    episodeCount: Math.max(0, Math.trunc(num(raw.episodeCount, 0))),
    score: str(raw.score)
  };
}

/** 搜索结果的一页。 */
export function createSearchPage(raw = {}) {
  return {
    items: list(raw.items).map(createDrama),
    cursor: str(raw.cursor),
    hasMore: bool(raw.hasMore, Boolean(raw.cursor))
  };
}

/** 搜索首页（未输入时）：猜你想搜 + 热搜榜。 */
export function createSearchHome(raw = {}) {
  return {
    guesses: list(raw.guesses).map(createSearchCandidate),
    hotBoard: list(raw.hotBoard).map(createSearchCandidate)
  };
}

/** 分类筛选面板的一组：key + 显示名 + 可选值。 */
export function createFilterGroup(raw = {}) {
  return {
    key: str(raw.key),
    name: str(raw.name),
    // 上游是 (label, value) 元组；也接受 {label,value} 与纯字符串（此时 label=value）。
    // 早先漏了纯字符串这一路，会静默产出空标签，筛选面板直接看不见选项。
    options: list(raw.options).map((o) => {
      if (Array.isArray(o)) return { label: str(o[0]), value: str(o[1], str(o[0])) };
      if (typeof o === 'string' || typeof o === 'number') { const s = str(o); return { label: s, value: s }; }
      const label = str(o && o.label);
      return { label, value: str(o && o.value, label) };
    }).filter((o) => o.label)
  };
}

/** 榜单 Tab。contentId/boardId 用于回传，服务端目录是「内容 → 榜单」两级。 */
export function createRankTab(raw = {}) {
  return {
    label: str(raw.label),
    contentLabel: str(raw.contentLabel, '全部'),
    contentId: str(raw.contentId),
    boardId: str(raw.boardId),
    selected: bool(raw.selected),
    contentSelected: bool(raw.contentSelected)
  };
}

/** 榜单一行。演员行没有对应剧集，drama 保持 null，不要为它拼一部假剧。 */
export function createRankEntry(raw = {}) {
  return {
    rank: Math.max(0, Math.trunc(num(raw.rank, 0))),
    drama: raw.drama ? createDrama(raw.drama) : null,
    score: str(raw.score),
    actor: str(raw.actor),
    actorId: str(raw.actorId),
    avatarUrl: str(raw.avatarUrl),
    intro: str(raw.intro),
    details: list(raw.details).map((d) => str(d))
  };
}

export function createRankPage(raw = {}) {
  return {
    tabs: list(raw.tabs).map(createRankTab),
    entries: list(raw.entries).map(createRankEntry),
    contentId: str(raw.contentId),
    boardId: str(raw.boardId)
  };
}

/** 详情页聚合：完整剧集数据 + 相关推荐。 */
export function createSeriesDetail(raw = {}) {
  return {
    drama: createDrama(raw.drama),
    related: list(raw.related).map(createDrama),
    /** 分集列表；真实片源也可以让 UI 单独调 episodes()。 */
    episodes: raw.episodes ? list(raw.episodes).map(createEpisodeInfo) : null
  };
}

/* ── 选流规则（移植上游 playback.dart）── */

/** 播放器没有解码器的编码。开了必然黑屏（音频/弹幕仍正常）。 */
export const UNDECODABLE_CODECS = Object.freeze(['bytevc2']);

export function isUndecodableCodec(codec) { return UNDECODABLE_CODECS.includes(str(codec).toLowerCase()); }

export function streamIsUndecodable(stream) { return Boolean(stream) && isUndecodableCodec(stream.codec); }

/** 这条流此刻能否直接开：有内容、可解码，加密流还需要已拿到密钥。 */
export function canPlayStream(stream, bundle) {
  if (!stream) return false;
  if (streamIsUndecodable(stream)) return false;
  const hasContent = stream.source === 'frame' ? Boolean(stream.timeline) : Boolean(stream.url);
  if (!hasContent) return false;
  if (stream.protected && !(bundle && bundle.contentKeyHex)) return false;
  return true;
}

export function bundleHasPlayableStream(bundle) {
  return Boolean(bundle) && list(bundle.streams).some((s) => canPlayStream(s, bundle));
}

/**
 * 是否所有有内容的流都无法解码。此时必须提示用户，而不是静默黑屏。
 * 没有地址的档位不算在内：它们本来就不是候选。
 */
export function bundleAllUndecodable(bundle) {
  const available = list(bundle && bundle.streams).filter((s) => s.source === 'frame' ? Boolean(s.timeline) : Boolean(s.url));
  return available.length > 0 && available.every(streamIsUndecodable);
}

/**
 * 选流：优先未加密，再按分辨率取最高；给定 definition 时只在该档位里选。
 * @returns {object|null} 不可播时返回 null，调用方必须给出明确报错。
 */
export function pickPlayableStream(bundle, { definition = null } = {}) {
  let best = null;
  for (const stream of list(bundle && bundle.streams)) {
    if (!canPlayStream(stream, bundle)) continue;
    if (definition != null && stream.definition !== definition) continue;
    if (best === null
      || (best.protected && !stream.protected)
      || (best.protected === stream.protected && stream.height > best.height)) {
      best = stream;
    }
  }
  return best;
}

/** 默认选流：先未加密，再取分辨率最高。 */
export function preferredStream(bundle) {
  const streams = list(bundle && bundle.streams);
  if (!streams.length) return null;
  const clear = streams.filter((s) => !s.protected && (s.source === 'frame' ? Boolean(s.timeline) : Boolean(s.url)));
  const pool = clear.length ? clear : streams;
  return pool.slice().sort((a, b) => b.height - a.height)[0] || null;
}

/** 流的可读标签，如「高清 · HLS · 加密」。 */
export function streamLabel(stream) {
  if (!stream) return '未知';
  let label = stream.definition || '未知';
  if (stream.hls) label += ' · HLS';
  else if (stream.dash) label += ' · DASH';
  if (stream.protected) label += ' · 加密';
  return label;
}

/* ── 仓库契约 ── */

/**
 * 发现 / 搜索。
 * 每个方法都返回 Promise；失败抛 ApiError。
 */
export const CATALOG_METHODS = Object.freeze([
  'discoverFeed',     // (channelLabel, { cursor }) => DramaPage
  'searchPage',       // (query, { cursor, pageSize }) => SearchPage
  'suggest',          // (prefix) => string[]
  'searchHome',       // () => SearchHome
  'categorySeries',   // (categoryId) => Drama[]
  'filter',           // ({ selections, cursor }) => DramaPage
  'filterPanel',      // () => FilterGroupData[]
  'seriesDetail',     // (seriesId) => SeriesDetail
  'newReleases'       // ({ date }) => Drama[]
]);

/** 榜单。 */
export const RANK_METHODS = Object.freeze(['rankPage']); // ({ contentId, boardId }) => RankPage

/** 分集与播放。 */
export const PLAYBACK_METHODS = Object.freeze([
  'episodes',          // (seriesId) => EpisodeInfo[]
  'resolve',           // (episodeId) => PlaybackBundle
  'resolveForPlayback',// (episodeId) => PlaybackBundle（前台点播，可在 resolve 之上加取址恢复）
  'invalidate',        // (episodeId) => void（开流失败时作废缓存）
  'danmaku'            // (seriesId, episodeId) => DanmakuCue[]（失败返回空数组，不影响播放）
]);

function assertShape(repo, methods, kind, label) {
  if (!repo || typeof repo !== 'object') {
    throw new ApiError({ code: 'BAD_RESPONSE', message: `${label} 片源没有提供 ${kind} 仓库` });
  }
  const missing = methods.filter((m) => typeof repo[m] !== 'function');
  if (missing.length) {
    throw new ApiError({
      code: 'BAD_RESPONSE',
      message: `${label} 的 ${kind} 仓库缺少方法：${missing.join(', ')}`
    });
  }
  return repo;
}

/**
 * 接入新片源时立刻校验形状 —— 半成品 Provider 在启动就报错，
 * 而不是等到用户点进某个页面才白屏。
 */
export function assertCatalogRepository(repo, label = '片源') { return assertShape(repo, CATALOG_METHODS, 'Catalog', label); }
export function assertRankRepository(repo, label = '片源') { return assertShape(repo, RANK_METHODS, 'Rank', label); }
export function assertPlaybackRepository(repo, label = '片源') { return assertShape(repo, PLAYBACK_METHODS, 'Playback', label); }

/** 一次性校验一个片源必须提供的三个仓库。 */
export function assertProvider(provider, label = '片源') {
  if (!provider || typeof provider !== 'object') {
    throw new ApiError({ code: 'BAD_RESPONSE', message: `${label} 不是一个对象` });
  }
  const out = {
    label: str(provider.label, label),
    catalog: assertCatalogRepository(provider.catalog, label),
    rank: assertRankRepository(provider.rank, label),
    playback: assertPlaybackRepository(provider.playback, label)
  };
  if (typeof provider.isReady === 'function') out.isReady = provider.isReady;
  return out;
}
