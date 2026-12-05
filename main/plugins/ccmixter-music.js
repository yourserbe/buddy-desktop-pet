'use strict';

/**
 * 默认音源插件：开放音乐 · ccMixter（MusicFree 插件协议）。
 *
 * 音源：ccMixter（https://ccmixter.org）——全球知名 Creative Commons 授权音乐社区，
 * 收录音乐人自愿以 CC 许可发布的原创与混音作品，任何人可合法在线聆听与下载；
 * 使用其官方公开查询 API（无需任何账号与 Key）。
 * 本文件为 WorkBuddy Desktop Pet 自研代码（MIT），随应用内置为默认音源。
 *
 * 说明：这不是盗版曲库插件——ccMixter 不含主流商业歌手的受版权保护曲目。
 */

const https = require('https');

const PLATFORM = '开放音乐·ccMixter';
const API = 'https://ccmixter.org/api/query';
const PAGE_SIZE = 30;
/**
 * ccMixter 直链有防盗链：需要浏览器 UA + 站内 Referer（缺一即 403）。
 * <audio> 元素发出的请求由主进程 webRequest 统一补 Referer（见 main/index.js）。
 */
const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/108.0.0.0 Safari/537.36',
  'Referer': 'https://ccmixter.org/'
};
/** 可直接播放的音频扩展名。 */
const PLAYABLE_RE = /\.(mp3|ogg|wav|flac|m4a|opus)$/i;
/** ccMixter 响应头很大（带 x-json 元数据，实测可超 128KB），显式放宽到 1MB。 */
const MAX_HEADER_SIZE = 1024 * 1024;

/** 手工构造查询串（vm 上下文无 URLSearchParams）。 */
function buildQuery(params) {
  const pairs = [];
  for (const [key, value] of Object.entries(params)) {
    pairs.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
  }
  return pairs.join('&');
}

/** 请求查询 API 并返回 JSON（node https + 放宽响应头上限）。 */
function apiGet(params) {
  const url = `${API}?${buildQuery(Object.assign({ f: 'json' }, params))}`;
  return new Promise((resolve, reject) => {
    const req = https.get(url, {
      headers: HEADERS,
      maxHeaderSize: MAX_HEADER_SIZE,
      timeout: 10000
    }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`ccMixter API HTTP ${res.statusCode}`));
        return;
      }
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { raw += chunk; });
      res.on('end', () => {
        try {
          const parsed = JSON.parse(raw);
          resolve(Array.isArray(parsed) ? parsed : []);
        } catch (error) {
          reject(new Error('ccMixter API 返回非 JSON'));
        }
      });
    });
    req.on('timeout', () => { req.destroy(new Error('ccMixter API 请求超时')); });
    req.on('error', reject);
  });
}

/** 解析 "3:38" / "1:02:33" 形式的时长为秒。 */
function parseDuration(ps) {
  if (typeof ps !== 'string' || !ps) return 0;
  const parts = ps.split(':').map((n) => parseInt(n, 10) || 0);
  return parts.reduce((acc, n) => acc * 60 + n, 0);
}

/**
 * 把一次上传记录转换为协议音乐条目。
 * 返回 null 当记录没有可直接播放的音频文件。
 */
function toItem(upload) {
  if (!upload || typeof upload.upload_id === 'undefined' || !upload.upload_name) return null;
  const files = Array.isArray(upload.files) ? upload.files : [];
  const audio = files.find((file) => file
    && typeof file.download_url === 'string'
    && PLAYABLE_RE.test(file.download_url)) || null;
  if (!audio) return null;
  const featuring = upload.upload_extra && typeof upload.upload_extra.featuring === 'string'
    ? upload.upload_extra.featuring
    : '';
  const artist = [upload.user_name, featuring].filter(Boolean).join(' & ') || '未知艺术家';
  return {
    platform: PLATFORM,
    id: String(upload.upload_id),
    title: String(upload.upload_name).slice(0, 120),
    artist: artist.slice(0, 80),
    album: String(upload.license_name || 'CC 授权').slice(0, 80),
    artwork: '',
    duration: parseDuration(audio.file_format_info && audio.file_format_info.ps),
    // 默认音源直链（IMusicItem.url 约定）：getMediaSource 优先复用，免去二次查询。
    url: audio.download_url
  };
}

module.exports = {
  platform: PLATFORM,
  version: '1.1.0',
  srcUrl: '',
  description: 'ccMixter CC 授权音乐社区（原创 / 混音），合法可自由聆听，无需任何账号。',

  /**
   * 搜索 CC 授权音乐。
   * @param {string} keyword 关键词
   * @param {number} page 页码（1 起始）
   * @returns {Promise<{data: object[], isEnd: boolean}>} 音乐条目列表
   */
  async search(keyword, page) {
    const pageNo = Math.max(1, Number(page) || 1);
    const kw = String(keyword || '').trim();
    const params = kw ? { any: kw, limit: PAGE_SIZE, offset: (pageNo - 1) * PAGE_SIZE }
      : { limit: PAGE_SIZE, offset: (pageNo - 1) * PAGE_SIZE, ord: 'date' };
    const rows = await apiGet(params);
    const items = [];
    for (const upload of Array.isArray(rows) ? rows : []) {
      const item = toItem(upload);
      if (item) items.push(item);
      if (items.length >= PAGE_SIZE) break;
    }
    return { data: items, isEnd: items.length < PAGE_SIZE };
  },

  /**
   * 获取真实播放地址：优先复用搜索结果里已带的默认直链，
   * 缺失时按 upload_id 二次查询。
   * @param {object} musicItem 音乐条目
   * @returns {Promise<{url: string}|null>} 音源描述
   */
  async getMediaSource(musicItem) {
    if (!musicItem || !musicItem.id) return null;
    if (typeof musicItem.url === 'string' && PLAYABLE_RE.test(musicItem.url)) {
      return { url: musicItem.url };
    }
    const rows = await apiGet({ ids: String(musicItem.id), limit: 1 });
    const item = toItem(Array.isArray(rows) ? rows[0] : null);
    if (!item) return null;
    return { url: item.url };
  },

  /** 该音源暂无歌词数据（返回空让播放器回退无歌词显示）。 */
  async getLyric() {
    return null;
  }
};
