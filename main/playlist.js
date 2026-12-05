'use strict';

/**
 * 歌单服务（音乐功能增量）：
 * - 本地 / 在线曲目均可收藏进歌单，持久化到 settings.music.playlists；
 * - 本地曲目按曲库 id（sha1-16）引用，在线曲目按 平台 + 曲目 id 引用并快照元数据；
 * - 全量归一化：脏数据丢弃、字段截断、key 去重、数量上限，保证持久化数据始终合法。
 */

const crypto = require('node:crypto');

/** 歌单数量上限。 */
const MAX_PLAYLISTS = 50;
/** 单个歌单曲目上限。 */
const MAX_PLAYLIST_TRACKS = 500;
/** 歌单 id 合法性（uuid 或持久化里已有的短 id）。 */
const ID_RE = /^[\w-]{4,36}$/;

/**
 * 归一化单条收藏曲目。非法输入返回 null（调用方丢弃）。
 * @param {unknown} raw 原始曲目
 * @returns {object|null} 归一化曲目（含 key 去重键）或 null
 */
function normalizeTrack(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const kind = raw.kind === 'online' ? 'online' : 'local';
  // 插件协议允许数字 id（MusicFree 常见），统一转字符串。
  const id = typeof raw.id === 'string' && raw.id.trim()
    ? raw.id.trim().slice(0, 64)
    : (Number.isFinite(raw.id) ? String(raw.id) : '');
  if (!id) return null;
  const platform = typeof raw.platform === 'string' ? raw.platform.trim().slice(0, 40) : '';
  if (kind === 'online' && !platform) return null;
  const track = {
    kind,
    id,
    title: typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim().slice(0, 120) : '未知曲目',
    artist: typeof raw.artist === 'string' ? raw.artist.trim().slice(0, 80) : '',
    album: typeof raw.album === 'string' ? raw.album.trim().slice(0, 80) : ''
  };
  if (kind === 'online') {
    track.platform = platform;
    track.duration = Number.isFinite(raw.duration) && raw.duration > 0 ? Math.round(raw.duration) : 0;
    track.artwork = typeof raw.artwork === 'string' && /^https?:\/\//.test(raw.artwork) ? raw.artwork.slice(0, 500) : '';
    // 直链快照：音频直链通常带时效，仅作兜底，播放时仍走插件重新解析。
    track.url = typeof raw.url === 'string' && /^https?:\/\//.test(raw.url) ? raw.url.slice(0, 1000) : '';
    track.key = `online:${platform}:${id}`;
  } else {
    track.hasLrc = raw.hasLrc === true;
    track.key = `local:${id}`;
  }
  return track;
}

/**
 * 归一化歌单数组：脏歌单 / 脏曲目丢弃、字段截断、去重、数量上限。
 * @param {unknown} raw 原始歌单数组
 * @returns {Array<{id: string, name: string, tracks: Array<object>}>} 合法歌单
 */
function normalizePlaylists(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seenIds = new Set();
  for (const item of raw) {
    if (out.length >= MAX_PLAYLISTS) break;
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const name = typeof item.name === 'string' ? item.name.trim().slice(0, 30) : '';
    if (!name) continue;
    let id = typeof item.id === 'string' && ID_RE.test(item.id) ? item.id : '';
    if (!id || seenIds.has(id)) id = crypto.randomUUID();
    seenIds.add(id);
    const tracks = [];
    const seenKeys = new Set();
    if (Array.isArray(item.tracks)) {
      for (const rawTrack of item.tracks) {
        if (tracks.length >= MAX_PLAYLIST_TRACKS) break;
        const track = normalizeTrack(rawTrack);
        if (track && !seenKeys.has(track.key)) {
          seenKeys.add(track.key);
          tracks.push(track);
        }
      }
    }
    out.push({ id, name, tracks });
  }
  return out;
}

/**
 * 创建歌单服务。
 * @param {{store: object}} deps 依赖（store 持久化）
 */
function createPlaylistService(deps = {}) {
  const store = deps.store;
  if (!store) throw new Error('PlaylistService 需要 store 依赖');

  function all() {
    const music = store.getSettings().music;
    return Array.isArray(music && music.playlists) ? music.playlists : [];
  }

  function save(list) {
    store.setSettings({ music: { playlists: list } });
  }

  return {
    /** @returns {Array<object>} 全部歌单 */
    list: () => all(),

    /**
     * 新建歌单（同名拒绝）。
     * @param {string} name 歌单名（≤30 字）
     */
    create(name) {
      const clean = String(name === null || name === undefined ? '' : name).trim().slice(0, 30);
      if (!clean) return { ok: false, message: '歌单名不能为空' };
      const list = all();
      if (list.length >= MAX_PLAYLISTS) return { ok: false, message: `最多创建 ${MAX_PLAYLISTS} 个歌单` };
      if (list.some((p) => p.name === clean)) return { ok: false, message: '已有同名歌单' };
      const playlist = { id: crypto.randomUUID(), name: clean, tracks: [] };
      save([...list, playlist]);
      return { ok: true, playlist, playlists: all() };
    },

    /** 删除歌单。 */
    remove(id) {
      const list = all();
      if (!list.some((p) => p.id === id)) return { ok: false, message: '歌单不存在' };
      save(list.filter((p) => p.id !== id));
      return { ok: true, playlists: all() };
    },

    /**
     * 收藏曲目（key 去重，重复收藏拒绝）。
     * @param {string} id 歌单 id
     * @param {object} track 本地/在线曲目
     */
    addTrack(id, track) {
      const list = all();
      const playlist = list.find((p) => p.id === id);
      if (!playlist) return { ok: false, message: '歌单不存在' };
      const normalized = normalizeTrack(track);
      if (!normalized) return { ok: false, message: '曲目信息不完整，无法收藏' };
      if (playlist.tracks.some((t) => t.key === normalized.key)) return { ok: false, message: '已在歌单中' };
      if (playlist.tracks.length >= MAX_PLAYLIST_TRACKS) return { ok: false, message: `歌单最多 ${MAX_PLAYLIST_TRACKS} 首` };
      playlist.tracks.push(normalized);
      save(list);
      return { ok: true, playlists: all() };
    },

    /** 按去重键移除曲目。 */
    removeTrack(id, key) {
      const list = all();
      const playlist = list.find((p) => p.id === id);
      if (!playlist) return { ok: false, message: '歌单不存在' };
      const before = playlist.tracks.length;
      playlist.tracks = playlist.tracks.filter((t) => t.key !== key);
      if (playlist.tracks.length === before) return { ok: false, message: '曲目不在歌单中' };
      save(list);
      return { ok: true, playlists: all() };
    }
  };
}

module.exports = {
  createPlaylistService,
  normalizeTrack,
  normalizePlaylists,
  MAX_PLAYLISTS,
  MAX_PLAYLIST_TRACKS
};
