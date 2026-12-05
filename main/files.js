'use strict';

/**
 * 本地文件索引与检索服务。
 * - 扫描在主进程后台进行，受 MAX_FILES / MAX_DEPTH 与排除目录约束。
 * - 检索纯本地完成，结果与索引永不进入 AI 请求体。
 * - 过滤 / 打分 / 排序为纯函数，便于 node:test 单测。
 */

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');
const {
  IPC,
  ERROR_CODES,
  EXCLUDE_DIRS,
  EXCLUDE_FILES,
  MAX_FILES,
  MAX_DEPTH,
  TOP_HITS,
  INDEX_VERSION
} = require('./constants');

/**
 * 文件 id：路径 SHA-256 前 16 位。
 * @param {string} filePath 绝对路径
 * @returns {string} 16 位十六进制 id
 */
function hashId(filePath) {
  return crypto.createHash('sha256').update(filePath).digest('hex').slice(0, 16);
}

/**
 * 是否跳过该目录或文件。
 * @param {string} name 目录/文件名
 * @returns {boolean} true 表示跳过
 */
function shouldSkip(name) {
  const lower = String(name || '').toLowerCase();
  if (!lower || lower.startsWith('.')) return true;
  return EXCLUDE_DIRS.has(lower) || EXCLUDE_FILES.has(lower);
}

/**
 * 将 fs.Stats 转换为 FileEntry。
 * @param {string} filePath 绝对路径
 * @param {fs.Stats} stat 文件状态
 * @param {string} [name] 可选文件名
 * @returns {object} FileEntry
 */
function toEntry(filePath, stat, name) {
  return {
    id: hashId(filePath),
    name: name || path.basename(filePath),
    path: filePath,
    ext: path.extname(filePath).toLowerCase(),
    mtime: stat.mtimeMs,
    size: stat.size
  };
}

/**
 * 后台扫描多个根目录。
 * @param {string[]} roots 根目录列表
 * @param {object} [options] 扫描选项
 * @returns {Promise<object[]>} FileEntry 列表
 */
async function scanRoots(roots, options = {}) {
  const maxFiles = Number(options.maxFiles) > 0 ? Number(options.maxFiles) : MAX_FILES;
  const maxDepth = Number(options.maxDepth) >= 0 ? Number(options.maxDepth) : MAX_DEPTH;
  const entries = [];

  /**
   * 递归遍历单个目录。
   * @param {string} dir 当前目录
   * @param {number} depth 当前深度（根目录为 0）
   */
  async function walk(dir, depth) {
    if (depth > maxDepth || entries.length >= maxFiles) return;
    let dirents = [];
    try {
      dirents = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return; // 无权限或目录已删除：静默跳过
    }
    for (const dirent of dirents) {
      if (entries.length >= maxFiles) return;
      if (shouldSkip(dirent.name)) continue;
      const fullPath = path.join(dir, dirent.name);
      try {
        if (dirent.isDirectory()) {
          if (depth < maxDepth) await walk(fullPath, depth + 1);
        } else if (dirent.isFile()) {
          const stat = await fsp.stat(fullPath);
          entries.push(toEntry(fullPath, stat, dirent.name));
          if (typeof options.onProgress === 'function' && entries.length % 500 === 0) {
            options.onProgress(entries.length);
          }
        }
      } catch {
        // 单个文件不可读不影响整体索引
      }
    }
  }

  for (const root of Array.isArray(roots) ? roots : []) {
    if (entries.length >= maxFiles || typeof root !== 'string' || !root.trim()) continue;
    let stat = null;
    try {
      stat = await fsp.stat(root);
    } catch {
      continue;
    }
    if (stat.isFile()) {
      entries.push(toEntry(root, stat));
    } else if (stat.isDirectory()) {
      await walk(root, 0);
    }
  }
  return entries;
}

/**
 * 按时间范围与关键词过滤索引条目（纯函数）。
 * @param {object[]} entries FileEntry 列表
 * @param {{keywords?: string[], timeRange?: {from: number, to: number}|null}} parsed 解析结果
 * @returns {object[]} 过滤后的条目
 */
function filterEntries(entries, parsed) {
  const list = Array.isArray(entries) ? entries : [];
  const keywords = parsed && Array.isArray(parsed.keywords)
    ? parsed.keywords.map((word) => String(word).toLowerCase().trim()).filter(Boolean)
    : [];
  const range = parsed ? parsed.timeRange : null;

  return list.filter((entry) => {
    if (range) {
      const from = Number(range.from) || 0;
      const to = Number(range.to) || Number.MAX_SAFE_INTEGER;
      if (!(entry.mtime >= from && entry.mtime < to)) return false;
    }
    if (keywords.length === 0) return true;
    const haystack = `${entry.name} ${entry.path}`.toLowerCase();
    return keywords.some((keyword) => haystack.includes(keyword));
  });
}

/**
 * 打分：文件名完全匹配 > 前缀 > 包含 > 路径包含；全部关键词命中额外加分。
 * @param {object} entry FileEntry
 * @param {string[]} keywords 小写关键词
 * @returns {number} 分数
 */
function scoreEntry(entry, keywords) {
  const list = Array.isArray(keywords) ? keywords : [];
  if (list.length === 0) return 0;
  const name = String(entry.name || '').toLowerCase();
  const fullPath = String(entry.path || '').toLowerCase();
  const ext = String(entry.ext || '').toLowerCase();
  let score = 0;
  let matchedAll = true;

  for (const keyword of list) {
    let matched = false;
    if (name === keyword) {
      score += 100;
      matched = true;
    } else if (name.startsWith(keyword)) {
      score += 60;
      matched = true;
    } else if (name.includes(keyword)) {
      score += 40;
      matched = true;
    }
    if (fullPath.includes(keyword)) {
      score += 10;
      matched = true;
    }
    if (ext === `.${keyword}`) score += 5;
    if (!matched) matchedAll = false;
  }
  if (matchedAll) score += 15;
  return score;
}

/**
 * 检索并排序（纯函数），返回 Top20。
 * @param {object[]} entries FileEntry 列表
 * @param {{keywords?: string[], timeRange?: object|null}} parsed 解析结果
 * @param {number} [limit] 结果上限
 * @returns {object[]} FileHit 列表（含 score）
 */
function searchEntries(entries, parsed, limit = TOP_HITS) {
  const keywords = parsed && Array.isArray(parsed.keywords)
    ? parsed.keywords.map((word) => String(word).toLowerCase().trim()).filter(Boolean)
    : [];
  const hasTimeRange = Boolean(parsed && parsed.timeRange);
  if (keywords.length === 0 && !hasTimeRange) return [];

  return filterEntries(entries, parsed)
    .map((entry) => ({ ...entry, score: scoreEntry(entry, keywords) }))
    .sort((a, b) => b.score - a.score || b.mtime - a.mtime || a.path.localeCompare(b.path))
    .slice(0, limit);
}

/**
 * 创建索引器实例。
 * @param {{store: object, emit?: function}} deps 依赖
 */
function createFileIndexer(deps = {}) {
  const store = deps.store;
  const emit = typeof deps.emit === 'function' ? deps.emit : () => {};
  if (!store) throw new Error('FileIndexer 需要 store 依赖');

  let building = false;
  let currentIndex = store.getIndex();

  /** @returns {{builtAt: number, count: number, roots: string[], building: boolean}} 索引状态 */
  function status() {
    const index = currentIndex || store.getIndex();
    return {
      builtAt: index ? index.builtAt : 0,
      count: index && Array.isArray(index.entries) ? index.entries.length : 0,
      roots: index && Array.isArray(index.roots) ? index.roots.slice() : [],
      building
    };
  }

  /**
   * 执行扫描与持久化（调用方需自行管理 building 标记）。
   * @param {string[]} roots 根目录
   * @returns {Promise<object>} FileIndex
   */
  async function build(roots) {
    const safeRoots = Array.isArray(roots) ? roots.filter((root) => typeof root === 'string') : [];
    emit(IPC.INDEX_PROGRESS, { phase: 'start', count: 0 });
    const entries = await scanRoots(safeRoots);
    const index = {
      version: INDEX_VERSION,
      builtAt: Date.now(),
      roots: safeRoots.slice(),
      entries
    };
    store.setIndex(index);
    currentIndex = index;
    emit(IPC.INDEX_PROGRESS, { phase: 'done', count: entries.length });
    return index;
  }

  /**
   * 后台重建（带并发保护）。
   * @param {string[]} [roots] 目录列表，缺省取设置
   * @param {{wait?: boolean}} [options] wait=true 时等待现有构建结束而非直接报忙
   * @returns {Promise<{count: number}>} 索引数量
   */
  async function rebuild(roots, options = {}) {
    const busyError = () => {
      const error = new Error('索引正在构建中');
      error.code = ERROR_CODES.E_INDEX_BUSY;
      return error;
    };
    if (building) {
      if (!options.wait) throw busyError();
      const deadline = Date.now() + 60000;
      while (building && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      if (building) throw busyError();
    }
    building = true;
    try {
      const targets = Array.isArray(roots) ? roots : store.getSettings().indexDirs;
      const index = await build(targets);
      return { count: index.entries.length };
    } finally {
      building = false;
    }
  }

  /**
   * 首次启动补齐索引：无索引或根目录变化时异步重建。
   * @param {string[]} roots 当前设置目录
   * @returns {boolean} 是否触发重建
   */
  function ensureIndex(roots) {
    const index = currentIndex || store.getIndex();
    const targetRoots = Array.isArray(roots) ? roots.slice() : [];
    const sameRoots = Boolean(index)
      && Array.isArray(index.roots)
      && index.roots.length === targetRoots.length
      && index.roots.every((root, indexAt) => root === targetRoots[indexAt]);
    if (sameRoots || building) return false;
    building = true;
    build(targetRoots)
      .catch(() => {})
      .finally(() => { building = false; });
    return true;
  }

  /**
   * 本地检索。
   * @param {object} parsed NLP 解析结果
   * @returns {object[]} FileHit 列表
   */
  function search(parsed) {
    const index = currentIndex || store.getIndex();
    const entries = index && Array.isArray(index.entries) ? index.entries : [];
    return searchEntries(entries, parsed);
  }

  /**
   * 打开文件或定位到所在文件夹。
   * @param {string} filePath 绝对路径
   * @param {boolean} reveal true=定位，false=直接打开
   * @returns {Promise<void>}
   */
  async function open(filePath, reveal) {
    if (typeof filePath !== 'string' || !filePath.trim()) {
      const error = new Error('文件路径不能为空');
      error.code = ERROR_CODES.E_INVALID_ARG;
      throw error;
    }
    if (!fs.existsSync(filePath)) {
      const error = new Error('文件不存在或已被移动');
      error.code = ERROR_CODES.E_FILE_NOT_FOUND;
      throw error;
    }
    const { shell } = require('electron');
    if (reveal) {
      shell.showItemInFolder(filePath);
      return;
    }
    const failure = await shell.openPath(filePath);
    if (failure) {
      const error = new Error(failure);
      error.code = ERROR_CODES.E_FILE_NOT_FOUND;
      throw error;
    }
  }

  return {
    status,
    build,
    rebuild,
    ensureIndex,
    search,
    open,
    scanRoots
  };
}

module.exports = {
  hashId,
  shouldSkip,
  toEntry,
  scanRoots,
  filterEntries,
  scoreEntry,
  searchEntries,
  createFileIndexer
};
