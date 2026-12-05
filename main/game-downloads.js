'use strict';

/**
 * 游戏启动器「官方下载渠道」注册表 + 一键获取安装器服务。
 *
 * 设计原则（与工作便携方式增量一致，安全优先）：
 *  1. 注册表是全量硬编码白名单：只允许 https + 官方域名，渲染层无法自定义任何 URL；
 *  2. 渲染层只回传注册表里的键（type / name / url），主进程逐项比对后才动作；
 *  3. 「官网」按钮 → shell.openExternal（浏览器打开官方页面）；
 *     「一键安装」按钮 → axios 流式下载到系统「下载」目录 → shell.openPath 运行安装器；
 *  4. 下载额外收紧：文件名白名单、大小上限 300MB、超时 120s、跳转后二次校验 host。
 *
 * 本模块为纯 Node（axios + node:fs），除 electron 的 shell/app 外无其他副作用，
 * 且所有外部能力均可注入，便于单测零真实网络、零真实文件系统。
 */

const fs = require('node:fs');
const path = require('node:path');

/** 单次下载大小上限：300MB（超限立即中断并删除半成品文件）。 */
const MAX_DOWNLOAD_BYTES = 300 * 1024 * 1024;
/** 单次下载超时：120s。 */
const DOWNLOAD_TIMEOUT_MS = 120000;
/** 进度推送最小间隔：1s（再快渲染层也用不上，只会白耗 IPC）。 */
const PROGRESS_THROTTLE_MS = 1000;
/** 重定向跟随上限（跳转后仍需通过 host 白名单二次校验）。 */
const MAX_REDIRECTS = 3;
/** 允许落盘的安装器文件名：纯文件名，禁止任何路径分隔符或目录穿越。 */
const INSTALLER_NAME_RE = /^[A-Za-z0-9._-]+\.exe$/i;

/**
 * 通用平台下载配置（key 与 main/apps.js 中 game 项的 id 对齐）。
 * installer 为官方安装器直链（不确定的只给官网 site，绝不编造直链）。
 */
const PLATFORM_DOWNLOADS = Object.freeze({
  steam: Object.freeze({
    label: 'Steam',
    site: 'https://store.steampowered.com/about/',
    installer: Object.freeze({
      name: 'SteamSetup.exe',
      url: 'https://cdn.akamai.steamstatic.com/client/installer/SteamSetup.exe'
    })
  }),
  wegame: Object.freeze({
    label: 'WeGame',
    site: 'https://www.wegame.com.cn/',
    installer: null
  }),
  epic: Object.freeze({
    label: 'Epic Games',
    site: 'https://store.epicgames.com/',
    installer: null
  }),
  battlenet: Object.freeze({
    label: 'Battle.net',
    site: 'https://www.blizzard.com/download/',
    installer: null
  })
});

/**
 * 按游戏子分类（TODO_CATEGORIES.game.subs）组织的下载配置。
 * 我的世界：官方只提供网页下载器，故给官网 + 4399 版下载页（`news.4399.com/wdshijie/`，
 * 已实测可达；旧的 `news.4399.com/4399wdsj/` 为 404 死链，勿再使用），不编造 exe 直链。
 * 三角洲行动：国服由腾讯发行，官网下载器 / WeGame 两条路。
 */
const GAME_DOWNLOADS = Object.freeze({
  '我的世界': Object.freeze({
    sites: Object.freeze([
      Object.freeze({ label: '网易我的世界官网', url: 'https://mc.163.com/' }),
      Object.freeze({ label: '4399 我的世界下载页', url: 'https://news.4399.com/wdshijie/' })
    ]),
    installers: Object.freeze([])
  }),
  '三角洲行动': Object.freeze({
    sites: Object.freeze([
      Object.freeze({ label: '三角洲行动官网', url: 'https://df.qq.com/main.shtml' }),
      Object.freeze({ label: 'WeGame（腾讯官方平台）', url: 'https://www.wegame.com.cn/' })
    ]),
    installers: Object.freeze([])
  })
});

/**
 * 收集注册表内全部官方页面 URL。
 * @returns {string[]} 允许 openExternal 的 URL 列表
 */
function collectSiteUrls() {
  const urls = [];
  for (const config of Object.values(GAME_DOWNLOADS)) {
    for (const site of config.sites) urls.push(site.url);
  }
  for (const platform of Object.values(PLATFORM_DOWNLOADS)) {
    if (typeof platform.site === 'string' && platform.site) urls.push(platform.site);
  }
  return urls;
}

/**
 * 收集注册表内全部安装器直链（name → url）。
 * @returns {Map<string, string>} 安装器白名单
 */
function collectInstallers() {
  const map = new Map();
  for (const config of Object.values(GAME_DOWNLOADS)) {
    for (const installer of config.installers) map.set(installer.name, installer.url);
  }
  for (const platform of Object.values(PLATFORM_DOWNLOADS)) {
    if (platform.installer) map.set(platform.installer.name, platform.installer.url);
  }
  return map;
}

/**
 * 安装器白名单：name → 官方直链（派生自注册表，模块私有，运行期不再改写）。
 * 注意 Set/Map 用 Object.freeze 无法真正冻结内部项，故一律以「私有 + 只读约定」维护。
 */
const INSTALLER_REGISTRY = collectInstallers();
/** 允许打开的官方页面（逐字比对；派生自注册表）。 */
const SITE_REGISTRY = new Set(collectSiteUrls());
/** 允许访问的域名白名单（https 且 host 命中）。 */
const ALLOWED_HOSTS = new Set(
  [...SITE_REGISTRY, ...INSTALLER_REGISTRY.values()]
    .map((url) => {
      try {
        return new URL(url).hostname.toLowerCase();
      } catch {
        return '';
      }
    })
    .filter(Boolean)
);

/**
 * 校验 URL：必须 https 且 host 在白名单内。
 * @param {unknown} value 待校验 URL
 * @returns {boolean} 是否合法
 */
function isAllowedUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return false;
  let parsed = null;
  try {
    parsed = new URL(value.trim());
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  return ALLOWED_HOSTS.has(parsed.hostname.toLowerCase());
}

/**
 * 校验「官网页面」：必须与注册表逐字一致（不做前缀/子路径放行）。
 * @param {unknown} url 渲染层回传的 URL
 * @returns {string|null} 命中的官方 URL
 */
function officialSite(url) {
  const target = typeof url === 'string' ? url.trim() : '';
  return SITE_REGISTRY.has(target) ? target : null;
}

/**
 * 校验「安装器」：文件名在登记白名单内，且（若传了 url）与注册表逐字一致。
 * @param {unknown} name 安装器文件名
 * @param {unknown} [url] 渲染层回传的 URL
 * @returns {{name: string, url: string}|null} 命中项
 */
function officialInstaller(name, url) {
  const key = typeof name === 'string' ? name.trim() : '';
  if (!INSTALLER_NAME_RE.test(key)) return null;
  const expected = INSTALLER_REGISTRY.get(key);
  if (!expected) return null;
  if (url !== undefined && url !== null && url !== '') {
    if (typeof url !== 'string' || url.trim() !== expected) return null;
  }
  return { name: key, url: expected };
}

/**
 * 生成下发给渲染层的下载计划（单一事实源，避免渲染层硬编码 URL 漂移）。
 * @returns {{subs: Object<string, {sites: object[], installers: object[]}>, platforms: object[]}} 下载计划
 */
function downloadPlans() {
  const subs = {};
  for (const [sub, config] of Object.entries(GAME_DOWNLOADS)) {
    subs[sub] = {
      sites: config.sites.map((site) => ({ label: site.label, url: site.url })),
      installers: config.installers.map((installer) => ({
        label: installer.label,
        name: installer.name,
        url: installer.url
      }))
    };
  }
  const platforms = Object.entries(PLATFORM_DOWNLOADS).map(([id, platform]) => ({
    id,
    label: platform.label,
    site: platform.site,
    installer: platform.installer
      ? { name: platform.installer.name, url: platform.installer.url }
      : null
  }));
  return { subs, platforms };
}

/**
 * 从异常里提取可读消息。
 * @param {unknown} error 异常
 * @param {string} fallback 兜底文案
 * @returns {string} 消息
 */
function errorMessage(error, fallback) {
  if (error && typeof error.message === 'string' && error.message.trim()) {
    return error.message.trim().slice(0, 200);
  }
  return fallback;
}

/**
 * 尽力销毁流（下载被拒时避免连接悬空）。
 * @param {object|null} stream 可读流
 */
function destroyStream(stream) {
  try {
    if (stream && typeof stream.destroy === 'function') stream.destroy();
  } catch {
    // 已在错误态，忽略
  }
}

/**
 * 创建游戏下载服务。所有外部能力可注入，便于单测。
 * @param {{axios?: object, fs?: object, shell?: object, app?: object, downloadsDir?: string,
 *          now?: function}} [deps] 注入项
 * @returns {{openSite: function, downloadInstaller: function, run: function}} 服务实例
 */
function createGameDownloadService(deps = {}) {
  const fsImpl = deps.fs || fs;
  const now = typeof deps.now === 'function' ? deps.now : () => Date.now();

  /** 惰性取 axios（测试可注入桩）。 */
  function axiosClient() {
    return deps.axios || require('axios');
  }

  /** 惰性取 shell（单元测试注入桩，生产走 electron）。 */
  function shellApi() {
    if (deps.shell) return deps.shell;
    const electron = require('electron');
    return electron && electron.shell ? electron.shell : null;
  }

  /** 解析下载目录：优先注入，其次 app.getPath('downloads')。 */
  function downloadsDir() {
    if (typeof deps.downloadsDir === 'string' && deps.downloadsDir) return deps.downloadsDir;
    const app = deps.app || (require('electron') || {}).app;
    if (!app || typeof app.getPath !== 'function') return '';
    return app.getPath('downloads');
  }

  /**
   * 在下载目录里取一个不冲突的目标路径（同名文件自动加 -2 / -3 序号）。
   * @param {string} dir 目录
   * @param {string} name 白名单内文件名
   * @returns {string} 目标绝对路径
   */
  function uniquePath(dir, name) {
    const ext = path.extname(name);
    const base = name.slice(0, name.length - ext.length);
    let target = path.join(dir, name);
    let index = 2;
    while (fsImpl.existsSync(target)) {
      target = path.join(dir, `${base}-${index}${ext}`);
      index += 1;
    }
    return target;
  }

  /**
   * 把响应流写入磁盘，逐块统计字节数并在超限时中断。
   * @param {object} stream 可读流（axios response.data）
   * @param {string} target 目标路径
   * @param {{total: number, report: function}} ctx 进度回调上下文
   * @returns {Promise<number>} 实际写入字节数
   */
  function pipeToFile(stream, target, ctx) {
    return new Promise((resolve, reject) => {
      const writer = fsImpl.createWriteStream(target);
      let received = 0;
      let settled = false;
      const settle = (fn, value) => {
        if (settled) return;
        settled = true;
        fn(value);
      };
      const failAfterWriterClosed = (error) => {
        destroyStream(writer);
        // destroy() 会让 destroyed 同步变 true，但文件此时可能尚未 open/close。
        // 必须等真正的 close 事件，调用方才能安全删除半成品文件。
        if (writer.closed === true) settle(reject, error);
        else writer.once('close', () => settle(reject, error));
      };
      stream.on('data', (chunk) => {
        received += chunk.length;
        if (received > MAX_DOWNLOAD_BYTES) {
          destroyStream(stream);
          failAfterWriterClosed(new Error('安装器超过 300MB 上限，已中断下载'));
          return;
        }
        ctx.report(received);
      });
      stream.on('error', (error) => {
        failAfterWriterClosed(error);
      });
      writer.on('error', (error) => {
        destroyStream(stream);
        failAfterWriterClosed(error);
      });
      writer.on('finish', () => settle(resolve, received));
      stream.pipe(writer);
    });
  }

  /**
   * 打开官方下载页面（浏览器）。
   * @param {unknown} url 渲染层回传的 URL
   * @returns {Promise<{ok: boolean, opened?: boolean, url?: string, message?: string}>} 结果
   */
  async function openSite(url) {
    const target = officialSite(url);
    if (!target) return { ok: false, message: '只支持打开官方下载页面，已取消' };
    const shell = shellApi();
    if (!shell || typeof shell.openExternal !== 'function') {
      return { ok: false, message: '当前环境无法打开浏览器' };
    }
    try {
      await shell.openExternal(target);
      return { ok: true, opened: true, url: target };
    } catch (error) {
      return { ok: false, message: errorMessage(error, '打开官网失败') };
    }
  }

  /**
   * 下载官方安装器到「下载」目录并运行它。
   * @param {unknown} name 安装器文件名（白名单）
   * @param {unknown} [url] 可选 URL（必须与注册表一致）
   * @param {{onProgress?: function}} [options] 进度回调（已节流至 1s 一次）
   * @returns {Promise<{ok: boolean, path?: string, name?: string, opened?: boolean, message?: string}>} 结果
   */
  async function downloadInstaller(name, url, options = {}) {
    const found = officialInstaller(name, url);
    if (!found) return { ok: false, message: '安装器不在官方白名单内，已取消下载' };

    let dir = '';
    try {
      dir = downloadsDir();
    } catch {
      dir = '';
    }
    if (!dir) return { ok: false, message: '无法定位系统「下载」目录' };
    try {
      fsImpl.mkdirSync(dir, { recursive: true });
    } catch {
      // 目录通常已存在；创建失败交给下面的写盘错误统一处理
    }

    const target = uniquePath(dir, found.name);
    const onProgress = typeof options.onProgress === 'function' ? options.onProgress : () => {};
    let lastEmitAt = 0;
    const report = (received, total) => {
      const at = now();
      if (at - lastEmitAt < PROGRESS_THROTTLE_MS) return;
      lastEmitAt = at;
      onProgress({
        name: found.name,
        received,
        total,
        percent: total > 0 ? Math.min(100, (received / total) * 100) : -1
      });
    };

    let response = null;
    try {
      response = await axiosClient().get(found.url, {
        responseType: 'stream',
        timeout: DOWNLOAD_TIMEOUT_MS,
        maxRedirects: MAX_REDIRECTS,
        maxContentLength: MAX_DOWNLOAD_BYTES,
        maxBodyLength: MAX_DOWNLOAD_BYTES,
        headers: { 'User-Agent': 'BuddyDesktopPet game-download' }
      });
    } catch (error) {
      return { ok: false, message: errorMessage(error, '下载失败，请稍后重试') };
    }

    const stream = response && response.data;
    if (!stream || typeof stream.pipe !== 'function') {
      destroyStream(stream);
      return { ok: false, message: '下载源返回异常内容，已取消' };
    }

    // 重定向后二次校验 host：防止 302 到非官方域名（SSRF / 任意文件下载）。
    const finalUrl = response.request && response.request.res && response.request.res.responseUrl;
    if (typeof finalUrl === 'string' && finalUrl && !isAllowedUrl(finalUrl)) {
      destroyStream(stream);
      return { ok: false, message: '下载被重定向到非官方域名，已取消' };
    }

    const total = Number(response.headers && response.headers['content-length']) || 0;
    if (total > MAX_DOWNLOAD_BYTES) {
      destroyStream(stream);
      return { ok: false, message: '安装器超过 300MB 上限，已取消下载' };
    }

    let written = 0;
    try {
      written = await pipeToFile(stream, target, { total, report });
    } catch (error) {
      try {
        fsImpl.unlinkSync(target);
      } catch {
        // 半成品可能未创建，忽略
      }
      return { ok: false, message: errorMessage(error, '下载中断，请重试') };
    }

    onProgress({
      name: found.name,
      received: written,
      total: total || written,
      percent: 100
    });

    const shell = shellApi();
    let opened = false;
    if (shell && typeof shell.openPath === 'function') {
      try {
        await shell.openPath(target);
        opened = true;
      } catch {
        // 已下载成功，运行失败只影响提示文案
        opened = false;
      }
    }
    return { ok: true, path: target, name: found.name, opened };
  }

  /**
   * 统一切口：按 type 分发到「打开官网」或「下载安装器」。
   * @param {unknown} payload 渲染层载荷 { type, name, url }
   * @param {{onProgress?: function}} [options] 进度回调
   * @returns {Promise<object>} 结果
   */
  async function run(payload, options = {}) {
    const input = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
    if (input.type === 'site') return openSite(input.url);
    if (input.type === 'installer') return downloadInstaller(input.name, input.url, options);
    return { ok: false, message: '未知的下载操作类型' };
  }

  return { openSite, downloadInstaller, run };
}

module.exports = {
  GAME_DOWNLOADS,
  PLATFORM_DOWNLOADS,
  INSTALLER_REGISTRY,
  SITE_REGISTRY,
  ALLOWED_HOSTS,
  MAX_DOWNLOAD_BYTES,
  DOWNLOAD_TIMEOUT_MS,
  PROGRESS_THROTTLE_MS,
  INSTALLER_NAME_RE,
  isAllowedUrl,
  officialSite,
  officialInstaller,
  downloadPlans,
  createGameDownloadService
};
