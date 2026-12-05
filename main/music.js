'use strict';

/**
 * 本地音乐服务（简易版汽水音乐体验）：
 * - 用户添加本地音乐文件夹（持久化到 settings.music.dirs），递归扫描音频文件；
 * - 曲目元数据优先读 ID3v2 标签（TIT2/TPE1/TALB），缺失时回落文件名；
 * - 同名 .lrc 文件解析为带时间轴歌词；
 * - 音频经 buddy://music/<id> 只读协议供给沙箱渲染进程（路径穿越守卫见 index.js）。
 * 说明：不接入任何在线曲库——抖音/汽水音乐无公开 API，第三方抓取违反平台条款，
 * 本服务零网络请求，只播放用户本机拥有的音频文件。
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const fsp = fs.promises;

/** 音频扩展名白名单。 */
const AUDIO_EXTS = Object.freeze(['.mp3', '.flac', '.wav', '.m4a', '.ogg']);
/** 文件夹数量上限（防止配置爆炸）。 */
const MAX_DIRS = 10;
/** 单次扫描曲目上限（防御性，防止误选超大目录卡死）。 */
const MAX_TRACKS = 2000;
/** 目录递归深度上限。 */
const MAX_DEPTH = 4;

/**
 * 由绝对路径生成稳定曲目 id（sha1 前 16 位）。
 * @param {string} filePath 音频文件绝对路径
 * @returns {string} 曲目 id
 */
function trackIdFor(filePath) {
  return crypto.createHash('sha1').update(filePath).digest('hex').slice(0, 16);
}

/** 从文件名推断标题（去扩展名）。 */
function titleFromFilename(filePath) {
  return path.basename(filePath, path.extname(filePath)).trim() || path.basename(filePath);
}

/**
 * 解析 ID3v2.3 / v2.4 文本帧（TIT2 标题 / TPE1 歌手 / TALB 专辑）。
 * 只读文件头几 KB，纯函数可测；任何异常返回空对象。
 * @param {Buffer|Uint8Array} buf 文件头部字节
 * @returns {{title: string, artist: string, album: string}} 解析结果（可能为空串）
 */
function parseId3v2(buf) {
  const out = { title: '', artist: '', album: '' };
  try {
    if (!buf || buf.length < 10) return out;
    if (String.fromCharCode(buf[0], buf[1], buf[2]) !== 'ID3') return out;
    const major = buf[3];
    if (major !== 3 && major !== 4) return out;
    // 标签大小为 syncsafe 整数（每字节只用低 7 位）。
    const tagSize = ((buf[6] & 0x7f) << 21) | ((buf[7] & 0x7f) << 14) | ((buf[8] & 0x7f) << 7) | (buf[9] & 0x7f);
    const end = Math.min(10 + tagSize, buf.length);
    const frameNames = { TIT2: 'title', TPE1: 'artist', TALB: 'album' };
    let pos = 10;
    while (pos + 10 <= end) {
      const id = String.fromCharCode(buf[pos], buf[pos + 1], buf[pos + 2], buf[pos + 3]);
      const frameName = frameNames[id];
      let size = major === 4
        ? ((buf[pos + 4] & 0x7f) << 21) | ((buf[pos + 5] & 0x7f) << 14) | ((buf[pos + 6] & 0x7f) << 7) | (buf[pos + 7] & 0x7f)
        : buf.readUInt32BE(pos + 4);
      if (size <= 0 || pos + 10 + size > end) break;
      if (frameName && !out[frameName]) {
        out[frameName] = decodeTextFrame(buf.slice(pos + 10, pos + 10 + size));
      }
      pos += 10 + size;
    }
  } catch {
    /* 非法标签一律静默回落文件名。 */
  }
  return out;
}

/**
 * 解码 ID3 文本帧内容（按首字节编码声明）。
 * @param {Buffer} body 帧体
 * @returns {string} 解码后的文本（trim，去 NUL）
 */
function decodeTextFrame(body) {
  try {
    if (!body || body.length < 1) return '';
    const encoding = body[0];
    let text = '';
    if (encoding === 0) text = body.slice(1).toString('latin1');
    else if (encoding === 1) text = body.slice(1).toString('utf16le');
    else if (encoding === 2) text = body.swap16().slice(1).toString('utf16le');
    else if (encoding === 3) text = body.slice(1).toString('utf8');
    else return '';
    // 去 BOM 与 NUL，压缩空白。
    return text.replace(/^\uFEFF/, '').replace(/\u0000+/g, ' ').replace(/\s+/g, ' ').trim();
  } catch {
    return '';
  }
}

/**
 * 解析 .lrc 歌词文本为有序时间轴。
 * 支持多时间戳行与毫秒精度；非法行跳过。
 * @param {string} text lrc 文本
 * @returns {Array<{time: number, text: string}>} 按 time 升序的歌词行
 */
function parseLrc(text) {
  const lines = [];
  if (typeof text !== 'string') return lines;
  const re = /\[(\d{1,2}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
  for (const raw of text.split(/\r?\n/)) {
    re.lastIndex = 0;
    const stamps = [];
    let match;
    let lastIndex = 0;
    while ((match = re.exec(raw)) !== null) {
      if (match.index !== lastIndex) break; // 时间戳必须从行首连续出现。
      const min = parseInt(match[1], 10);
      const sec = parseInt(match[2], 10);
      const fracRaw = match[3] || '';
      const frac = fracRaw ? parseInt(fracRaw, 10) / (10 ** fracRaw.length) : 0;
      stamps.push(min * 60 + sec + frac);
      lastIndex = re.lastIndex;
    }
    if (stamps.length === 0 || lastIndex >= raw.length) continue;
    const content = raw.slice(lastIndex).trim();
    if (!content) continue;
    for (const time of stamps) lines.push({ time, text: content });
  }
  return lines.sort((a, b) => a.time - b.time);
}

/**
 * 创建音乐服务。
 * @param {{store: object, dialog?: object, existsSync?: function, fsPromises?: object}} deps 依赖
 */
function createMusicService(deps = {}) {
  const store = deps.store;
  if (!store) throw new Error('MusicService 需要 store 依赖');
  const existsSync = deps.existsSync || ((p) => { try { return fs.existsSync(p); } catch { return false; } });
  const fsPromises = deps.fsPromises || fsp;
  /** @type {Map<string, {path: string, lrcPath: string|null}>} id → 文件映射（协议守卫数据源） */
  const registry = new Map();

  function dirs() {
    const music = store.getSettings().music;
    return Array.isArray(music && music.dirs) ? music.dirs.filter((d) => typeof d === 'string' && d) : [];
  }

  /** 单文件元数据读取（ID3 头部最多 256KB；失败静默回落文件名）。 */
  async function readMeta(filePath) {
    const meta = { title: titleFromFilename(filePath), artist: '', album: '' };
    try {
      const handle = await fsPromises.open(filePath, 'r');
      try {
        const head = Buffer.alloc(256 * 1024);
        const { bytesRead } = await handle.read(head, 0, head.length, 0);
        const parsed = parseId3v2(head.subarray(0, bytesRead));
        if (parsed.title) meta.title = parsed.title;
        if (parsed.artist) meta.artist = parsed.artist;
        if (parsed.album) meta.album = parsed.album;
      } finally {
        await handle.close();
      }
    } catch {
      /* 读不到就用文件名。 */
    }
    return meta;
  }

  /**
   * 递归扫描目录（深度与数量双重上限）。
   * @param {string} dir 根目录
   * @param {number} depth 当前深度
   * @param {string[]} out 收集到的音频文件
   */
  async function walkDir(dir, depth, out) {
    if (depth > MAX_DEPTH || out.length >= MAX_TRACKS) return;
    let entries = [];
    try {
      entries = await fsPromises.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (out.length >= MAX_TRACKS) return;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walkDir(full, depth + 1, out);
      } else if (entry.isFile() && AUDIO_EXTS.includes(path.extname(entry.name).toLowerCase())) {
        out.push(full);
      }
    }
  }

  /**
   * 扫描全部已配置目录并重建注册表。
   * @returns {Promise<Array<object>>} 曲目列表（不含真实路径）
   */
  async function scan() {
    registry.clear();
    const roots = dirs();
    const files = [];
    for (const root of roots) {
      if (!existsSync(root)) continue;
      await walkDir(root, 0, files);
    }
    files.sort((a, b) => a.localeCompare(b, 'zh-CN'));
    const tracks = [];
    for (const filePath of files) {
      const id = trackIdFor(filePath);
      const lrcPath = filePath.slice(0, -path.extname(filePath).length) + '.lrc';
      const meta = await readMeta(filePath);
      registry.set(id, { path: filePath, lrcPath: existsSync(lrcPath) ? lrcPath : null });
      tracks.push({
        id,
        title: meta.title,
        artist: meta.artist || '未知歌手',
        album: meta.album || '',
        hasLrc: Boolean(registry.get(id).lrcPath)
      });
      if (tracks.length >= MAX_TRACKS) break;
    }
    return tracks;
  }

  /**
   * 协议守卫：id → 可安全提供的真实文件路径。
   * 只放行注册表内且扩展名为音频白名单的现存文件。
   * @param {string} id 曲目 id
   * @returns {string|null} 绝对路径或 null
   */
  function resolve(id) {
    const entry = typeof id === 'string' ? registry.get(id.toLowerCase()) : null;
    if (!entry) return null;
    if (!AUDIO_EXTS.includes(path.extname(entry.path).toLowerCase())) return null;
    if (!existsSync(entry.path)) return null;
    return entry.path;
  }

  /**
   * 取指定曲目的解析后歌词。
   * @param {string} id 曲目 id
   * @returns {Promise<Array<{time: number, text: string}>|null>} 歌词行或 null
   */
  async function lyrics(id) {
    const entry = typeof id === 'string' ? registry.get(id.toLowerCase()) : null;
    if (!entry || !entry.lrcPath) return null;
    try {
      const text = await fsPromises.readFile(entry.lrcPath, 'utf8');
      const parsed = parseLrc(text);
      return parsed.length > 0 ? parsed : null;
    } catch {
      return null;
    }
  }

  /** 追加音乐文件夹（dialog 选目录 → 持久化）。@returns {Promise<object>} 扫描结果 */
  async function addDir() {
    if (!deps.dialog) throw new Error('当前环境不支持选择文件夹');
    const result = await deps.dialog.showOpenDialog(null, {
      title: '选择音乐文件夹',
      properties: ['openDirectory']
    });
    if (result.canceled || !Array.isArray(result.filePaths) || !result.filePaths[0]) {
      return { ok: false, canceled: true };
    }
    const chosen = result.filePaths[0];
    const current = dirs();
    if (current.includes(chosen)) return { ok: false, message: '该文件夹已在列表中' };
    if (current.length >= MAX_DIRS) return { ok: false, message: `最多添加 ${MAX_DIRS} 个文件夹` };
    store.setSettings({ music: { dirs: [...current, chosen] } });
    const tracks = await scan();
    return { ok: true, dirs: dirs(), tracks };
  }

  /** 移除音乐文件夹并重扫。@returns {Promise<object>} 扫描结果 */
  async function removeDir(target) {
    const current = dirs();
    if (!current.includes(target)) return { ok: false, message: '文件夹不存在' };
    store.setSettings({ music: { dirs: current.filter((d) => d !== target) } });
    const tracks = await scan();
    return { ok: true, dirs: dirs(), tracks };
  }

  return {
    scan,
    resolve,
    lyrics,
    addDir,
    removeDir,
    dirs,
    /** @returns {number} 注册表大小（测试用） */
    size: () => registry.size
  };
}

module.exports = {
  createMusicService,
  trackIdFor,
  parseId3v2,
  decodeTextFrame,
  parseLrc,
  AUDIO_EXTS,
  MAX_DIRS,
  MAX_TRACKS,
  MAX_DEPTH
};
