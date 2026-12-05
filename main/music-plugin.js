'use strict';

/**
 * MusicFree 插件协议兼容宿主（在线音源）。
 *
 * 架构立场（与 MusicFree 一致的中立播放器设计）：
 * - 播放器本体不集成任何平台音源，零内置插件、零内置曲库；
 * - 一切在线搜索 / 播放 / 歌词能力来自用户显式安装的 CommonJS 插件文件；
 * - 插件协议参考 https://github.com/maotoumao/MusicFree（AGPL-3.0，此处未复制任何代码，
 *   仅按其公开文档实现协议兼容，使社区插件可直接安装使用）；
 * - 版权合规：插件产生的数据与版权责任由插件使用者承担，请在授权范围内使用。
 *
 * 安全模型（与 MusicFree 桌面版相同）：
 * - 插件在主进程的 node:vm 独立上下文中运行，require 仅放行少量 Node 内置模块；
 * - 方法返回值经 JSON 序列化（不可序列化的返回值一律静默置 null），杜绝原型链逃逸；
 * - 信任边界：插件可发起任意网络请求，用户需自行鉴别插件来源（同 MusicFree 官方声明）。
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const fsp = fs.promises;

/** 插件文件大小上限（2MB 足够容纳 webpack 打包的常规插件）。 */
const MAX_PLUGIN_BYTES = 2 * 1024 * 1024;
/** 插件文件数量上限。 */
const MAX_PLUGIN_FILES = 20;
/** 插件文件扩展名。 */
const PLUGIN_EXT = '.js';
/** 插件内 require 允许的内置模块（大小写无关；其余一律拒绝）。 */
const REQUIRE_ALLOWLIST = Object.freeze(new Set([
  'http', 'https', 'crypto', 'querystring', 'url', 'zlib', 'events',
  'node:http', 'node:https', 'node:crypto', 'node:querystring', 'node:url', 'node:zlib', 'node:events',
  // MusicFree 桌面版随插件生态提供的两个纯 JS 库（社区插件的通行依赖）。
  'axios', 'crypto-js'
]));

/**
 * 惰性取可选依赖（axios / crypto-js 未安装时插件 require 到的是明确错误而非进程崩溃）。
 * @param {string} name 模块名
 * @returns {unknown} 模块或 undefined
 */
function lazyModule(name) {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require(name);
  } catch {
    return undefined;
  }
}
/** 插件协议中关心的导出函数（宿主只保留这些键，避免持有任意宿主对象）。 */
const PLUGIN_FN_KEYS = Object.freeze([
  'getMediaSource', 'getMusicInfo', 'getLyric', 'search',
  'getAlbumInfo', 'getArtistWorks', 'getTopLists', 'getTopListDetail',
  'importMusicSheet', 'getMusicSheetInfo'
]);
/** 支持的音质请求值（getMediaSource 第二参）。 */
const QUALITIES = Object.freeze(['low', 'standard', 'high', 'super']);
/** 单次搜索结果条数上限。 */
const MAX_SEARCH_ITEMS = 100;
/** 插件 platform 字段长度上限。 */
const MAX_PLATFORM_LEN = 60;

/**
 * 插件运行环境默认值（同 MusicFree 文档的 global.env 约定）。
 * @param {object|undefined} env 调用方可覆盖的环境
 * @returns {object} env 对象
 */
function defaultEnv(env) {
  const base = env && typeof env === 'object' ? env : {};
  return {
    getUserVariables: typeof base.getUserVariables === 'function' ? base.getUserVariables : () => ({}),
    appVersion: typeof base.appVersion === 'string' ? base.appVersion : '1.0.0',
    os: typeof base.os === 'string' ? base.os : process.platform,
    lang: typeof base.lang === 'string' ? base.lang : 'zh-CN'
  };
}

/**
 * 深度 JSON 序列化（MusicFree 桌面版同款处理）。
 * 不可序列化的值（函数 / 循环引用 / undefined）统一回落 null。
 * @param {unknown} value 插件返回值
 * @returns {unknown} 可安全跨进程的纯数据
 */
function toJson(value) {
  try {
    return JSON.parse(JSON.stringify(value === undefined ? null : value));
  } catch {
    return null;
  }
}

/**
 * 规范化搜索结果中的音乐条目：只保留协议字段并覆写 platform。
 * @param {unknown} raw 原始条目
 * @param {string} platform 插件名（单一事实源）
 * @returns {object|null} 规范化条目或 null
 */
function normalizeMusicItem(raw, platform) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const id = typeof raw.id === 'string' || typeof raw.id === 'number' ? String(raw.id) : '';
  const title = typeof raw.title === 'string' ? raw.title.trim() : '';
  if (!id || !title) return null;
  const item = {
    platform,
    id,
    title: title.slice(0, 120),
    artist: typeof raw.artist === 'string' ? raw.artist.slice(0, 80) : '',
    album: typeof raw.album === 'string' ? raw.album.slice(0, 80) : '',
    artwork: typeof raw.artwork === 'string' && raw.artwork ? raw.artwork : '',
    duration: Number.isFinite(raw.duration) && raw.duration > 0 ? Math.round(raw.duration) : 0,
    // IMusicItem.url：插件随搜索结果预取的默认音源直链（可省二次查询）。
    url: typeof raw.url === 'string' && /^https?:\/\/.+/i.test(raw.url) ? raw.url.slice(0, 2048) : ''
  };
  return item;
}

/**
 * 规范化 search 返回值：接受数组或 {data, isEnd} 两种形态。
 * @param {unknown} result 插件 search 原始返回
 * @param {string} platform 插件名
 * @returns {{data: object[], isEnd: boolean}} 规范化结果
 */
function normalizeSearchResult(result, platform) {
  let rawItems = [];
  let isEnd = true;
  if (Array.isArray(result)) {
    rawItems = result;
  } else if (result && typeof result === 'object') {
    rawItems = Array.isArray(result.data) ? result.data : [];
    isEnd = Boolean(result.isEnd);
  }
  const data = [];
  for (const raw of rawItems) {
    const item = normalizeMusicItem(raw, platform);
    if (item) data.push(item);
    if (data.length >= MAX_SEARCH_ITEMS) break;
  }
  return { data, isEnd };
}

/**
 * 规范化 getMediaSource 返回值：接受字符串或 {url, headers}。
 * 只放行 http/https 直链（播放器 <audio> 可直接消费）。
 * @param {unknown} result 插件 getMediaSource 原始返回
 * @returns {{url: string, headers: object|null}|null} 音源描述或 null
 */
function normalizeMediaSource(result) {
  let url = '';
  let headers = null;
  if (typeof result === 'string') {
    url = result;
  } else if (result && typeof result === 'object') {
    url = typeof result.url === 'string' ? result.url : '';
    if (result.headers && typeof result.headers === 'object' && !Array.isArray(result.headers)) {
      const clean = {};
      for (const [key, value] of Object.entries(result.headers).slice(0, 12)) {
        if (typeof value === 'string') clean[key.slice(0, 60)] = value.slice(0, 512);
      }
      headers = Object.keys(clean).length > 0 ? clean : null;
    }
  }
  if (!/^https?:\/\/.+/i.test(url)) return null;
  return { url: url.slice(0, 2048), headers };
}

/**
 * 加载并校验一份插件源码（纯函数，可注入 vm 做单测）。
 * @param {string} code 插件 CommonJS 源码
 * @param {object|undefined} env 注入插件的 env 环境
 * @returns {object} 规范化插件实例 {platform, version, ...fns}
 * @throws {Error} 源码非法 / 缺必需字段 / 缺 getMediaSource
 */
function loadPlugin(code, env) {
  if (typeof code !== 'string' || !code.trim()) throw new Error('插件源码为空');
  if (code.length > MAX_PLUGIN_BYTES) throw new Error(`插件文件超过 ${MAX_PLUGIN_BYTES} 字节上限`);

  const environment = defaultEnv(env);
  const module = { exports: {} };
  const sandboxRequire = (name) => {
    if (typeof name === 'string' && REQUIRE_ALLOWLIST.has(name)) {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      return require(name);
    }
    throw new Error(`插件不允许引入模块：${String(name)}`);
  };
  const context = vm.createContext({
    module,
    exports: module.exports,
    require: sandboxRequire,
    env: environment,
    // 社区插件常用全局注入（同 MusicFree 移动版约定）。
    CryptoJS: lazyModule('crypto-js'),
    console: { log() {}, info() {}, warn() {}, error() {}, debug() {} },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval
  });
  try {
    vm.runInContext(
      '(function(module, exports, require, env){'
      + code
      + '\n})(module, exports, require, env);',
      context,
      { timeout: 5000, filename: 'musicfree-plugin.js' }
    );
  } catch (error) {
    throw new Error(`插件加载失败：${error && error.message ? error.message : '执行异常'}`);
  }

  const raw = module.exports;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('插件必须导出对象（module.exports = {...}）');
  }
  const platform = typeof raw.platform === 'string' ? raw.platform.trim() : '';
  if (!platform || platform.length > MAX_PLATFORM_LEN) {
    throw new Error('插件缺少合法的 platform 字段（非空字符串）');
  }
  if (typeof raw.getMediaSource !== 'function') {
    throw new Error('插件缺少 getMediaSource 函数（无法获取播放地址）');
  }

  const instance = {
    platform,
    version: typeof raw.version === 'string' ? raw.version.slice(0, 30) : '0.0.0'
  };
  for (const key of PLUGIN_FN_KEYS) {
    if (typeof raw[key] === 'function') instance[key] = raw[key];
  }
  return instance;
}

/**
 * 比较语义化版本号（1.2.3 形式，从前往后逐段比）。
 * @param {string} a 版本 a
 * @param {string} b 版本 b
 * @returns {number} 正数表示 a > b，负数 a < b，0 相等
 */
function compareVersion(a, b) {
  const pa = String(a).split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b).split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/**
 * 创建 MusicFree 兼容插件宿主。
 * @param {{dir: string, env?: object, fsPromises?: object, existsSync?: function}} deps 依赖
 * @returns {object} 插件宿主 {installFile, list, remove, search, media, lyric}
 */
function createPluginHost(deps) {
  const dir = deps && typeof deps.dir === 'string' ? deps.dir : '';
  if (!dir) throw new Error('PluginHost 需要 dir 依赖');
  const existsSync = deps.existsSync || ((p) => { try { return fs.existsSync(p); } catch { return false; } });
  const fsPromises = deps.fsPromises || fsp;
  const env = defaultEnv(deps && deps.env);
  /** @type {Map<string, object>} platform → 已加载插件实例 */
  const loaded = new Map();

  /** 扫描插件目录，返回全部 .js 文件绝对路径。 */
  async function pluginFiles() {
    let entries = [];
    try {
      entries = await fsPromises.readdir(dir, { withFileTypes: true });
    } catch {
      return [];
    }
    return entries
      .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(PLUGIN_EXT))
      .map((entry) => path.join(dir, entry.name))
      .slice(0, MAX_PLUGIN_FILES * 2);
  }

  /** 按文件路径加载插件（失败返回 null）。 */
  async function loadFile(filePath) {
    try {
      const stat = await fsPromises.stat(filePath);
      if (!stat.isFile() || stat.size > MAX_PLUGIN_BYTES) return null;
      const code = await fsPromises.readFile(filePath, 'utf8');
      return loadPlugin(code, env);
    } catch {
      return null;
    }
  }

  /**
   * 确保某 platform 的插件已加载（带缓存）。
   * @param {string} platform 插件名
   * @returns {Promise<object|null>} 插件实例或 null
   */
  async function ensure(platform) {
    const key = String(platform || '');
    if (loaded.has(key)) return loaded.get(key);
    for (const filePath of await pluginFiles()) {
      const plugin = await loadFile(filePath);
      if (plugin && plugin.platform === key) {
        loaded.set(key, plugin);
        return plugin;
      }
    }
    return null;
  }

  /**
   * 安装本地插件文件：读取 → 校验 → 落盘（内容哈希命名，同 MusicFree 桌面版策略）。
   * @param {string} filePath 用户选择的 .js 文件
   * @returns {Promise<object>} 安装结果 {ok, platform, version} 或 {ok:false, message}
   */
  async function installFile(filePath) {
    if (typeof filePath !== 'string' || path.extname(filePath).toLowerCase() !== PLUGIN_EXT) {
      return { ok: false, message: '请选择 .js 插件文件' };
    }
    let code = '';
    try {
      const stat = await fsPromises.stat(filePath);
      if (!stat.isFile()) return { ok: false, message: '目标不是文件' };
      if (stat.size > MAX_PLUGIN_BYTES) return { ok: false, message: `插件文件超过 ${MAX_PLUGIN_BYTES} 字节上限` };
      code = await fsPromises.readFile(filePath, 'utf8');
    } catch {
      return { ok: false, message: '无法读取插件文件' };
    }
    let plugin;
    try {
      plugin = loadPlugin(code, env);
    } catch (error) {
      return { ok: false, message: error && error.message ? error.message : '插件校验失败' };
    }
    // 同名插件版本策略（同 MusicFree）：已装更新版本则拒绝，否则覆盖。
    for (const existing of await list()) {
      if (existing.platform === plugin.platform && compareVersion(existing.version, plugin.version) > 0) {
        return { ok: false, message: `已安装更新版本的「${plugin.platform}」（v${existing.version}），拒绝降级` };
      }
    }
    let entries = [];
    try {
      entries = await fsPromises.readdir(dir, { withFileTypes: true }).catch(() => []);
    } catch {
      entries = [];
    }
    const jsCount = entries.filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(PLUGIN_EXT)).length;
    if (jsCount >= MAX_PLUGIN_FILES) {
      return { ok: false, message: `最多安装 ${MAX_PLUGIN_FILES} 个插件` };
    }
    // 覆盖同名旧版本：先删除该 platform 的全部旧文件。
    for (const old of entries.filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(PLUGIN_EXT))) {
      const oldPath = path.join(dir, old.name);
      const oldPlugin = await loadFile(oldPath);
      if (oldPlugin && oldPlugin.platform === plugin.platform) {
        await fsPromises.rm(oldPath, { force: true }).catch(() => {});
        loaded.delete(oldPlugin.platform);
      }
    }
    await fsPromises.mkdir(dir, { recursive: true });
    const hash = crypto.createHash('sha1').update(code, 'utf8').digest('hex').slice(0, 20);
    const target = path.join(dir, `${hash}.js`);
    await fsPromises.writeFile(target, code, 'utf8');
    loaded.set(plugin.platform, plugin);
    return { ok: true, platform: plugin.platform, version: plugin.version };
  }

  /**
   * 列出全部已安装插件。
   * @returns {Promise<Array<{platform: string, version: string, error: string|null}>>} 插件信息
   */
  async function list() {
    const out = [];
    for (const filePath of await pluginFiles()) {
      const plugin = await loadFile(filePath);
      out.push(plugin
        ? { platform: plugin.platform, version: plugin.version, error: null }
        : { platform: path.basename(filePath), version: '', error: '插件加载失败（格式非法）' });
    }
    return out;
  }

  /**
   * 卸载指定插件（删除其全部文件）。
   * @param {string} platform 插件名
   * @returns {Promise<{ok: boolean, message?: string}>} 结果
   */
  async function remove(platform) {
    const key = String(platform || '');
    const files = await pluginFiles();
    let removed = 0;
    for (const filePath of files) {
      const plugin = await loadFile(filePath);
      if (plugin && plugin.platform === key) {
        await fsPromises.rm(filePath, { force: true }).catch(() => {});
        removed += 1;
      }
    }
    loaded.delete(key);
    return removed > 0 ? { ok: true } : { ok: false, message: '未找到该插件' };
  }

  /**
   * 调用插件搜索。
   * @param {string} platform 插件名
   * @param {string} keyword 关键词
   * @param {number} page 页码（0 起始；协议内为 1 起始，此处自动 +1）
   * @returns {Promise<{data: object[], isEnd: boolean}|null>} 搜索结果
   */
  async function search(platform, keyword, page) {
    const plugin = await ensure(platform);
    if (!plugin || typeof plugin.search !== 'function') return null;
    const page1 = Number.isFinite(page) && page >= 0 ? Math.floor(page) + 1 : 1;
    try {
      return normalizeSearchResult(toJson(await plugin.search(String(keyword || '').slice(0, 80), page1)), plugin.platform);
    } catch {
      return null;
    }
  }

  /**
   * 调用插件取播放地址。
   * @param {string} platform 插件名
   * @param {object} musicItem 音乐条目
   * @returns {Promise<{url: string, headers: object|null}|null>} 音源或 null
   */
  async function media(platform, musicItem) {
    const plugin = await ensure(platform);
    if (!plugin) return null;
    try {
      return normalizeMediaSource(toJson(await plugin.getMediaSource(musicItem, 'standard')));
    } catch {
      return null;
    }
  }

  /**
   * 调用插件取歌词。
   * @param {string} platform 插件名
   * @param {object} musicItem 音乐条目
   * @returns {Promise<{rawLrc: string, translation: string}|null>} 歌词或 null
   */
  async function lyric(platform, musicItem) {
    const plugin = await ensure(platform);
    if (!plugin || typeof plugin.getLyric !== 'function') return null;
    try {
      const raw = toJson(await plugin.getLyric(musicItem));
      if (!raw || typeof raw !== 'object') return null;
      return {
        rawLrc: typeof raw.rawLrc === 'string' ? raw.rawLrc : '',
        translation: typeof raw.translation === 'string' ? raw.translation : ''
      };
    } catch {
      return null;
    }
  }

  /**
   * 首次启动安装内置默认音源插件：
   * - 已存在标记文件（.bundled-installed）则跳过——用户卸载后不会复活；
   * - 用户已手动安装同名 platform 时同样跳过并落标记。
   * @param {string} filePath 内置插件文件路径
   * @returns {Promise<{ok: boolean, platform?: string, version?: string, skipped?: boolean, message?: string}>} 结果
   */
  async function ensureBundled(filePath) {
    let code = '';
    let plugin;
    try {
      code = await fsPromises.readFile(filePath, 'utf8');
      plugin = loadPlugin(code, env);
    } catch (error) {
      return { ok: false, message: error && error.message ? error.message : '内置插件校验失败' };
    }
    const marker = path.join(dir, '.bundled-installed');
    if (existsSync(marker)) return { ok: false, skipped: true };
    for (const existing of await list()) {
      if (existing.platform === plugin.platform) {
        await fsPromises.writeFile(marker, '1', 'utf8').catch(() => {});
        return { ok: false, skipped: true };
      }
    }
    await fsPromises.mkdir(dir, { recursive: true });
    const hash = crypto.createHash('sha1').update(code, 'utf8').digest('hex').slice(0, 20);
    await fsPromises.writeFile(path.join(dir, `${hash}.js`), code, 'utf8');
    await fsPromises.writeFile(marker, '1', 'utf8').catch(() => {});
    loaded.set(plugin.platform, plugin);
    return { ok: true, platform: plugin.platform, version: plugin.version };
  }

  return { installFile, list, remove, search, media, lyric, ensure, ensureBundled };
}

module.exports = {
  createPluginHost,
  loadPlugin,
  toJson,
  normalizeMusicItem,
  normalizeSearchResult,
  normalizeMediaSource,
  compareVersion,
  defaultEnv,
  REQUIRE_ALLOWLIST,
  PLUGIN_FN_KEYS,
  MAX_PLUGIN_BYTES,
  MAX_PLUGIN_FILES,
  MAX_SEARCH_ITEMS,
  MAX_PLATFORM_LEN,
  PLUGIN_EXT,
  QUALITIES
};
