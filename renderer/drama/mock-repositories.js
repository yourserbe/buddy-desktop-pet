'use strict';

/**
 * 星漫剧场 · 演示数据片源。
 *
 * 把 `data.js` 里内置的 12 部演示剧包装成契约的三个仓库，让 UI 与真实片源走**同一条路**。
 * 这是「片源接口抽象」的参考实现：新增片源时照这个文件的形状写就行。
 *
 * 剧名/类型/评分/封面色板来自上游 open-apex-drama 的 mock 演示数据；
 * 分镜台词为本工程本地生成，不连接任何第三方短剧平台，不提供真实剧集视频。
 */

import { buildCatalog, hashString } from './data.js';
import {
  ApiError, createDrama, createDramaPage, createEpisodeInfo, createPlaybackBundle,
  createDanmakuCue, createSearchPage, createSearchHome, createSearchCandidate,
  createFilterGroup, createRankPage, createRankTab, createRankEntry, createSeriesDetail
} from './repositories.js';

/** 演示分页每页条数：12 部正好两页，首页与「换一换」都能观察到内容变化。 */
export const MOCK_PAGE_SIZE = 6;

/** 演示流的清晰度档位（分辨率不同，时间轴相同）。 */
export const MOCK_DEFINITIONS = Object.freeze([
  Object.freeze({ definition: '流畅', width: 960, height: 540 }),
  Object.freeze({ definition: '标清', width: 1280, height: 720 }),
  Object.freeze({ definition: '高清', width: 1920, height: 1080 })
]);

/** 演示弹幕样本（原先散在 UI 层，现在归仓库层负责）。 */
const DANMAKU_SAMPLES = Object.freeze([
  '这个镜头好有氛围', '来了来了', '台词写得真好', '画面好舒服', '继续继续',
  '这段好治愈', '收藏了', '同感', '啊啊啊好喜欢', '细节满分'
]);

const RANK_BOARDS = Object.freeze([
  { boardId: 'heat', label: '热度榜' },
  { boardId: 'rating', label: '评分榜' },
  { boardId: 'new', label: '新剧榜' }
]);

const delay = (ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());

/**
 * @param {object} [opts]
 * @param {number} [opts.delayMs] 模拟网络延迟（默认 0，演示数据不需要拖慢界面）
 */
export function createMockProvider({ delayMs = 0 } = {}) {
  const full = buildCatalog();
  const byId = new Map(full.map((d) => [d.id, d]));
  const episodeById = new Map();
  for (const d of full) for (const ep of d.episodes) episodeById.set(ep.id, { drama: d, ep });

  const dramas = full.map(toDrama);
  const dramaById = new Map(dramas.map((d) => [d.id, d]));

  /** 播放解析缓存：episodeId → PlaybackBundle。真实片源同样需要这层缓存。 */
  const bundleCache = new Map();
  const danmakuCache = new Map();

  function toDrama(d) {
    return createDrama({
      id: d.id, title: d.title, kind: d.kind, category: d.category, tags: d.tags,
      episodeCount: d.episodeCount, rating: d.rating, viewers: d.viewers,
      description: d.description, episodeTitles: d.episodeTitles, badge: d.badge,
      coverColors: d.palette, heat: d.heat
    });
  }

  function page(items, cursor, size) {
    const start = Number.parseInt(cursor, 10);
    const from = Number.isFinite(start) && start > 0 ? start : 0;
    if (from >= items.length) return createDramaPage({ items: [], cursor: '', hasMore: false });
    const end = Math.min(from + size, items.length);
    const hasMore = end < items.length;
    return createDramaPage({ items: items.slice(from, end), cursor: hasMore ? String(end) : '', hasMore });
  }

  function toEpisodeInfo(d, ep) {
    return createEpisodeInfo({
      id: ep.id, seriesId: d.id, index: ep.index, number: ep.number,
      title: ep.title, durationMs: ep.durationMs, playable: true
    });
  }

  function sortByBoard(list, boardId) {
    const items = list.slice();
    if (boardId === 'rating') items.sort((a, b) => b.rating - a.rating || a.id.localeCompare(b.id));
    else if (boardId === 'new') items.sort((a, b) => (b.badge === '新剧' ? 1 : 0) - (a.badge === '新剧' ? 1 : 0) || b.episodeCount - a.episodeCount);
    else items.sort((a, b) => b.heat - a.heat || a.id.localeCompare(b.id));
    return items;
  }

  const catalog = {
    async discoverFeed(channelLabel, { cursor = '' } = {}) {
      await delay(delayMs);
      const all = !channelLabel || channelLabel === '推荐' ? dramas : dramas.filter((d) => d.kind === channelLabel);
      return page(all, cursor, MOCK_PAGE_SIZE);
    },

    async searchPage(query, { cursor = '', pageSize = 20 } = {}) {
      await delay(delayMs);
      const q = String(query || '').trim().toLowerCase();
      if (!q) return createSearchPage({ items: dramas.slice(), cursor: '', hasMore: false });
      const all = dramas.filter((d) => d.title.toLowerCase().includes(q)
        || d.category.toLowerCase().includes(q)
        || d.kind.toLowerCase().includes(q)
        || d.description.toLowerCase().includes(q)
        || d.tags.some((t) => t.toLowerCase().includes(q)));
      return createSearchPage(page(all, cursor, pageSize));
    },

    async suggest(prefix) {
      await delay(delayMs);
      const p = String(prefix || '').trim();
      return p ? [`${p} 短剧`, `${p} 完结`, `${p} 第一季`] : [];
    },

    async searchHome() {
      await delay(delayMs);
      return createSearchHome({
        guesses: dramas.slice(0, 6).map((d) => createSearchCandidate({ text: d.title, seriesId: d.id, episodeCount: d.episodeCount })),
        hotBoard: dramas.filter((d) => d.badge).map((d) => createSearchCandidate({
          text: d.title, seriesId: d.id, episodeCount: d.episodeCount, score: `${d.rating.toFixed(1)}分`
        }))
      });
    },

    async categorySeries(categoryId) {
      await delay(delayMs);
      const key = String(categoryId || '');
      return dramas.filter((d) => d.category === key || d.kind === key);
    },

    async filter({ selections = {}, cursor = '' } = {}) {
      await delay(delayMs);
      const pick = (k) => (Array.isArray(selections[k]) ? selections[k] : []).filter((v) => v && v !== '全部');
      const kinds = pick('kind'), genres = pick('genre'), tags = pick('tags');
      const all = dramas.filter((d) => (!kinds.length || kinds.includes(d.kind))
        && (!genres.length || genres.includes(d.category))
        && (!tags.length || tags.every((t) => d.tags.includes(t))));
      return page(all, cursor, MOCK_PAGE_SIZE);
    },

    async filterPanel() {
      await delay(delayMs);
      const uniq = (fn) => [...new Set(dramas.flatMap(fn))];
      return [
        createFilterGroup({ key: 'kind', name: '体裁', options: uniq((d) => [d.kind]) }),
        createFilterGroup({ key: 'genre', name: '分类', options: uniq((d) => [d.category]) }),
        createFilterGroup({ key: 'tags', name: '标签', options: uniq((d) => d.tags) })
      ];
    },

    async seriesDetail(seriesId) {
      await delay(delayMs);
      const d = dramaById.get(String(seriesId));
      if (!d) throw new ApiError({ code: 'NOT_FOUND', message: `未知剧集 ${seriesId}` });
      return createSeriesDetail({
        drama: d,
        related: dramas.filter((x) => x.id !== d.id && x.category === d.category).slice(0, 6)
      });
    },

    async newReleases({ date = null } = {}) {
      await delay(delayMs);
      void date; // 演示数据没有真实更新日历，按「有角标」近似
      return dramas.filter((d) => d.badge === '新剧' || d.badge === '热播');
    }
  };

  const rank = {
    async rankPage({ contentId = '', boardId = '' } = {}) {
      await delay(delayMs);
      const board = RANK_BOARDS.find((b) => b.boardId === boardId) || RANK_BOARDS[0];
      const list = sortByBoard(dramas, board.boardId);
      return createRankPage({
        contentId: String(contentId || ''),
        boardId: board.boardId,
        tabs: RANK_BOARDS.map((b) => createRankTab({
          label: b.label, contentLabel: '全部', contentId: '', boardId: b.boardId, selected: b.boardId === board.boardId, contentSelected: true
        })),
        entries: list.map((d, i) => createRankEntry({ rank: i + 1, drama: d, score: `${d.heat}热度` }))
      });
    }
  };

  const playback = {
    async episodes(seriesId) {
      await delay(delayMs);
      const d = byId.get(String(seriesId));
      if (!d) throw new ApiError({ code: 'NOT_FOUND', message: `未知剧集 ${seriesId}` });
      return d.episodes.map((ep) => toEpisodeInfo(d, ep));
    },

    async resolve(episodeId) {
      await delay(delayMs);
      const key = String(episodeId);
      const cached = bundleCache.get(key);
      if (cached) return cached;
      const hit = episodeById.get(key);
      if (!hit) throw new ApiError({ code: 'NOT_FOUND', message: `未知分集 ${episodeId}` });
      const { drama, ep } = hit;
      // 三个档位的时间轴相同，但输出分辨率不同：切换清晰度会真的改变 Canvas 尺寸，
      // 不是「点了变一下但画面没变」的假切换。
      const timeline = { frames: ep.frames, durationMs: ep.durationMs };
      const bundle = createPlaybackBundle({
        episodeId: ep.id,
        durationMs: ep.durationMs,
        episode: toEpisodeInfo(drama, ep),
        streams: MOCK_DEFINITIONS.map((d) => ({
          definition: d.definition, source: 'frame', width: d.width, height: d.height, timeline
        }))
      });
      bundleCache.set(key, bundle);
      return bundle;
    },

    async resolveForPlayback(episodeId) { return playback.resolve(episodeId); },

    invalidate(episodeId) { bundleCache.delete(String(episodeId)); },

    async danmaku(seriesId, episodeId) {
      await delay(delayMs);
      const key = `${seriesId}/${episodeId}`;
      if (danmakuCache.has(key)) return danmakuCache.get(key).slice();
      const hit = episodeById.get(String(episodeId));
      const durationMs = hit ? hit.ep.durationMs : 0;
      const count = Math.max(6, Math.min(14, Math.floor(durationMs / 3500) || 6));
      const cues = DANMAKU_SAMPLES.slice(0, count).map((text, i) => createDanmakuCue({
        text, offsetMs: Math.round(durationMs * (0.08 + (i / count) * 0.78))
      }));
      danmakuCache.set(key, cues);
      return cues.slice();
    }
  };

  return {
    label: '演示数据',
    /** 演示数据永远就绪；真实片源在这里检查配置是否完整。 */
    isReady: async () => true,
    catalog,
    rank,
    playback,
    // 仅供测试与 QA 钩子读取内部数据，UI 不得依赖
    _internal: { full, dramas, hashString }
  };
}
