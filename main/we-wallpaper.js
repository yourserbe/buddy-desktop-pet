'use strict';

/**
 * Wallpaper Engine 创意工坊壁纸发现服务（v4.0.0）。
 *
 * 目标：桌宠不启动 WE，也能自动定位本机 Steam 创意工坊里已订阅的 WE 壁纸，
 * 读出 project.json 的标题 / 预览 / 类型 / 自定义属性，并判定桌宠能否直接加载。
 *
 * 分类（WE 的 type 字段，大小写不敏感）：
 *   video / web          → 桌宠可直接加载（mode = video / html）
 *   scene / application  → WE 私有渲染格式（scene.pkg 等），桌宠无渲染器，标记不可用
 *
 * 边界：本服务只读，不下载、不解压、不解析 scene.pkg，也不改动任何 WE 文件。
 * 纯 Node 模块，fs / 根目录 / 存在性检查均可注入，便于无 WE 环境单测。
 */

const fs = require('node:fs');
const path = require('node:path');

/** Wallpaper Engine 的 Steam AppID，创意工坊壁纸都落在 content/<AppID> 下。 */
const WE_APP_ID = '431960';
const VIDEO_EXTS = Object.freeze(['.mp4', '.webm', '.m4v', '.mov']);
const HTML_EXTS = Object.freeze(['.html', '.htm']);
const IMAGE_EXTS = Object.freeze(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp']);
/** 单次扫描上限，防止异常目录把主进程拖死。 */
const MAX_WALLPAPERS = 500;
const MAX_PROPS = 80;
/** property.type 白名单：只把可交互属性暴露给渲染层，text 类纯说明文字不生成控件。 */
const PROP_TYPES = Object.freeze(['color', 'bool', 'slider', 'combo']);

/** 常见属性本地化文案 → 中文（WE 自带键 / 常见 id）。 */
const TEXT_ALIASES = Object.freeze({
  schemecolor: '主题配色',
  ui_browse_properties_scheme_color: '主题配色',
  playbackrate: '播放速度',
  ui_browse_properties_playback_rate: '播放速度',
  alignment: '对齐方式',
  align: '对齐方式',
  position: '位置',
  flip: '翻转',
  imagefilter: '图片筛选器',
  filter: '图片筛选器',
  filterstrength: '筛选器强度',
  showcoloroptions: '显示颜色选项',
  volume: '音量',
  brightness: '亮度'
});

/** 常见 Steam 根目录候选（Windows 多盘符 / 库目录）。 */
function defaultRoots() {
  const out = [];
  for (const drive of ['C', 'D', 'E', 'F', 'G', 'H']) {
    out.push(`${drive}:\\Program Files (x86)\\Steam`);
    out.push(`${drive}:\\Program Files\\Steam`);
    out.push(`${drive}:\\SteamLibrary`);
    out.push(`${drive}:\\Steam`);
    out.push(`${drive}:\\Games\\SteamLibrary`);
    out.push(`${drive}:\\Games\\Steam`);
  }
  return out;
}

/** 把任意候选根归一化到 .../steamapps/workshop/content/431960。 */
function normalizeRoot(base) {
  const raw = String(base == null ? '' : base).trim().replace(/^"|"$/g, '');
  if (!raw) return '';
  // VDF 里的路径是双反斜杠转义。
  const normalized = raw.replace(/\\\\/g, '\\');
  if (path.basename(normalized) === WE_APP_ID) return normalized;
  return path.join(normalized, 'steamapps', 'workshop', 'content', WE_APP_ID);
}

/** 解析 Steam 的 libraryfolders.vdf，取额外库路径。 */
function readLibraryFolders(steamRoot, fsImpl, existsSync) {
  const vdf = path.join(String(steamRoot), 'steamapps', 'libraryfolders.vdf');
  if (!existsSync(vdf)) return [];
  try {
    const text = fsImpl.readFileSync(vdf, 'utf8');
    const out = [];
    const re = /"path"\s*"([^"]+)"/g;
    let match = re.exec(text);
    while (match) {
      const value = match[1].replace(/\\\\/g, '\\');
      if (value && !out.includes(value)) out.push(value);
      match = re.exec(text);
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * 发现本机所有 WE 创意工坊壁纸目录。
 * @param {{fs?: object, existsSync?: function, extraRoots?: string[], steamRoots?: string[]}} [opts]
 * @returns {string[]} 存在的 workshop/content/431960 绝对路径列表
 */
function discoverRoots(opts = {}) {
  const fsImpl = opts.fs || fs;
  const existsSync = opts.existsSync || ((p) => { try { return fsImpl.existsSync(p); } catch { return false; } });
  const candidates = [];
  for (const root of (opts.extraRoots || [])) if (root) candidates.push(String(root));
  for (const root of (opts.steamRoots || [])) if (root) candidates.push(String(root));
  for (const root of defaultRoots()) candidates.push(root);
  // 已发现的 Steam 根里可能还有别的库，补扫一层 VDF。
  for (const root of [...candidates]) {
    for (const lib of readLibraryFolders(root, fsImpl, existsSync)) candidates.push(lib);
  }
  const out = [];
  for (const base of candidates) {
    const dir = normalizeRoot(base);
    if (dir && existsSync(dir) && !out.includes(dir)) out.push(dir);
  }
  return out;
}

/** 去掉 WE 属性文案里的 HTML 标签，并映射本地化键。 */
function propText(key, def) {
  const raw = String((def && def.text) || '').trim();
  const cleaned = raw.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
  const id = String(key).toLowerCase();
  if (cleaned && !/^ui_/i.test(cleaned)) return cleaned.slice(0, 80);
  return TEXT_ALIASES[id] || TEXT_ALIASES[cleaned.toLowerCase()] || String(key);
}

/**
 * 归一化 general.properties：只保留可交互类型，按 order 排序，全部转成可 JSON 序列化的纯值。
 * @param {object} raw project.json 的 general.properties
 * @returns {Array<object>} 属性定义列表
 */
function normalizeProperties(raw) {
  const source = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
  const out = [];
  for (const [key, def] of Object.entries(source)) {
    if (!def || typeof def !== 'object') continue;
    const type = String(def.type || '').toLowerCase();
    if (!PROP_TYPES.includes(type)) continue;
    const num = (value, fallback) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
    const options = Array.isArray(def.options)
      ? def.options.slice(0, 40).map((item) => ({
          label: String((item && (item.label != null ? item.label : item.value)) || ''),
          value: String((item && (item.value != null ? item.value : item.label)) || '')
        }))
      : [];
    out.push({
      id: String(key),
      type,
      text: propText(key, def),
      value: def.value == null ? null : def.value,
      min: num(def.min, 0),
      max: num(def.max, 100),
      step: num(def.step, 1) || 1,
      options,
      order: num(def.order, 9999)
    });
    if (out.length >= MAX_PROPS) break;
  }
  out.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  return out;
}

/** 在壁纸目录里找第一个匹配扩展名的文件（file 字段缺失时的兜底）。 */
function findByExts(dir, exts, readdirSync) {
  try {
    for (const name of readdirSync(dir)) {
      if (exts.includes(path.extname(name).toLowerCase())) return path.join(dir, name);
    }
  } catch { /* 目录不可读 */ }
  return '';
}

/**
 * 解析单个壁纸目录。
 * @returns {object|null} 壁纸条目；无 project.json 且无可识别主文件时返回 null
 */
function parseWallpaper(dir, fsImpl, existsSync) {
  const projectPath = path.join(dir, 'project.json');
  let project = null;
  if (existsSync(projectPath)) {
    try {
      const parsed = JSON.parse(fsImpl.readFileSync(projectPath, 'utf8'));
      if (parsed && typeof parsed === 'object') project = parsed;
    } catch { /* 坏 JSON 仍尝试按目录内容兜底 */ }
  }
  const readdirSync = (target) => {
    try { return fsImpl.readdirSync(target); } catch { return []; }
  };
  const id = String((project && project.workshopid) || path.basename(dir));
  const rawType = String((project && project.type) || '').toLowerCase();
  const declaredFile = String((project && project.file) || '');
  const declaredPath = declaredFile ? path.join(dir, declaredFile) : '';

  let mode = '';
  let filePath = '';
  let type = rawType || 'unknown';
  if (rawType === 'video' || VIDEO_EXTS.includes(path.extname(declaredFile).toLowerCase())) {
    type = 'video'; mode = 'video';
    filePath = existsSync(declaredPath) ? declaredPath : findByExts(dir, VIDEO_EXTS, readdirSync);
  } else if (rawType === 'web' || rawType === 'html' || HTML_EXTS.includes(path.extname(declaredFile).toLowerCase())) {
    type = 'web'; mode = 'html';
    filePath = existsSync(declaredPath) ? declaredPath : findByExts(dir, HTML_EXTS, readdirSync);
  } else if (rawType === 'scene' || rawType === 'application') {
    type = rawType;
  } else {
    // 无 project.json 或未知类型：按目录内容猜。
    const video = findByExts(dir, VIDEO_EXTS, readdirSync);
    const html = findByExts(dir, HTML_EXTS, readdirSync);
    if (video) { type = 'video'; mode = 'video'; filePath = video; }
    else if (html) { type = 'web'; mode = 'html'; filePath = html; }
  }

  const usable = Boolean(mode && filePath && existsSync(filePath));
  const previewName = String((project && project.preview) || '');
  let previewPath = previewName ? path.join(dir, previewName) : '';
  if (!previewPath || !existsSync(previewPath)) {
    const found = findByExts(dir, IMAGE_EXTS, readdirSync);
    previewPath = found || '';
  }

  let reason = '';
  if (!usable) {
    if (type === 'scene') reason = '场景壁纸（scene.pkg）需要 Wallpaper Engine 渲染器，桌宠无法直接显示';
    else if (type === 'application') reason = '应用程序类壁纸需要 Wallpaper Engine 运行时';
    else if (!filePath) reason = '未找到可直接播放的视频或网页文件';
    else reason = '主文件不可读';
  }

  return {
    id,
    title: String((project && project.title) || path.basename(dir)).slice(0, 120),
    type,
    mode,
    usable,
    filePath: usable ? filePath : '',
    previewPath: existsSync(previewPath) ? previewPath : '',
    dir,
    tags: Array.isArray(project && project.tags) ? project.tags.slice(0, 12).map(String) : [],
    workshopUrl: String((project && project.workshopurl) || ''),
    contentRating: String((project && project.contentrating) || ''),
    properties: normalizeProperties(project && project.general && project.general.properties),
    reason
  };
}

/**
 * 扫描所有已发现的 WE 壁纸目录。
 * @param {{fs?: object, existsSync?: function, extraRoots?: string[], steamRoots?: string[]}} [opts]
 * @returns {object} { roots, items, counts, checkedAt }
 */
function scan(opts = {}) {
  const fsImpl = opts.fs || fs;
  const existsSync = opts.existsSync || ((p) => { try { return fsImpl.existsSync(p); } catch { return false; } });
  const roots = discoverRoots({ ...opts, fs: fsImpl, existsSync });
  const items = [];
  for (const root of roots) {
    let entries = [];
    try { entries = fsImpl.readdirSync(root, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (items.length >= MAX_WALLPAPERS) break;
      const dir = path.join(root, entry.name);
      let isDir = Boolean(entry && entry.isDirectory && entry.isDirectory());
      if (!isDir) {
        try { isDir = fsImpl.statSync(dir).isDirectory(); } catch { isDir = false; }
      }
      if (!isDir) continue;
      const item = parseWallpaper(dir, fsImpl, existsSync);
      if (item) items.push(item);
    }
  }
  items.sort((a, b) => Number(b.usable) - Number(a.usable) || a.title.localeCompare(b.title, 'zh-CN'));
  const counts = {
    total: items.length,
    usable: items.filter((i) => i.usable).length,
    video: items.filter((i) => i.type === 'video').length,
    web: items.filter((i) => i.type === 'web').length,
    scene: items.filter((i) => i.type === 'scene' || i.type === 'application').length,
    other: items.filter((i) => !['video', 'web', 'scene', 'application'].includes(i.type)).length
  };
  return { roots, items, counts, checkedAt: Date.now() };
}

module.exports = {
  scan,
  discoverRoots,
  parseWallpaper,
  normalizeProperties,
  normalizeRoot,
  WE_APP_ID,
  VIDEO_EXTS,
  HTML_EXTS,
  IMAGE_EXTS,
  PROP_TYPES,
  TEXT_ALIASES
};
