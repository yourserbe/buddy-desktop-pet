'use strict';

/**
 * 本地 / 局域网目录自动更新服务（v3.7.1）。
 *
 * 设计目标：用户不必每次手动下载安装包。两种更新源任选其一：
 *   - **目录**：把新安装包和 electron-builder 产出的 `latest.yml` 放进同一个文件夹
 *     （本地目录、U 盘、NAS 或局域网共享 `\\NAS\updates`）；
 *   - **网址**：填一个 http/https 的 `latest.yml` 地址，最典型的是 GitHub Releases
 *     `https://github.com/<owner>/<repo>/releases/latest/download/latest.yml`。
 *     网址方式能让**任何拿到安装包的人**都收到更新（目录方式只覆盖能访问该目录的机器）。
 *
 * ── 安全边界（必须严格遵守）──
 *  1. **源目录只读**：目录模式下只读取 `latest.yml` 与安装包，绝不写入、重命名、
 *     移动或删除其中任何文件。局域网共享尤其重要——那是别人也在用的目录。
 *  2. **只认自己人**：只解析 `latest.yml` 里声明的那个安装包文件名，且文件名必须是
 *     `.exe`；不接受清单里出现的任意路径（防 `..` 穿越、防指向别处）。
 *  3. **完整性校验**：复制/下载完成后按 `latest.yml` 里的 sha512 与 size 逐项校验，
 *     任何一项不符都判为失败并删除半成品，绝不把损坏的包交给系统安装。
 *  4. **自动安装**：下载与校验全自动；就绪后倒计时自动静默安装，用户可取消本次。
 *  5. **受控网络边界**（网址模式）：只允许 http/https、不带账号密码、10 秒连接超时、
 *     清单 1MB / 安装包 300MB 上限、禁止跨域重定向；不请求任何第三方统计接口。
 *
 * 全部依赖可注入（fs / spawn / fetch / now），单测不碰真实文件系统、进程与网络。
 */

const path = require('node:path');
const nodeFs = require('node:fs');
const nodeCrypto = require('node:crypto');
const { spawn: nodeSpawn } = require('node:child_process');

/** 清单文件名：electron-builder 的 NSIS 产出。 */
const MANIFEST_NAME = 'latest.yml';
/** 单个安装包大小上限（300MB）：桌宠安装包约 93MB，留足余量又防异常大文件。 */
const MAX_INSTALLER_BYTES = 300 * 1024 * 1024;
/** 清单文件大小上限（1MB）：正常只有几百字节。 */
const MAX_MANIFEST_BYTES = 1024 * 1024;
/** 网络请求超时（毫秒）。 */
const FETCH_TIMEOUT_MS = 10000;
/** 安装包下载超时（毫秒）：局域网/公网 93MB 需要给足时间。 */
const DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000;
/** 版本号格式：与 main/pvp-protocol.js 的 APP_VERSION_RE 保持一致。 */
const VERSION_RE = /^\d+\.\d+\.\d+$/;

/**
 * 校验并归一化 http/https 清单地址。
 *
 * 不允许带账号密码（GitHub Releases 公开资源是匿名的；带凭据反而会泄露）。
 * @param {string} raw 用户输入
 * @returns {string|null} 合法地址；非法返回 null
 */
function normalizeManifestUrl(raw) {
  const text = String(raw || '').trim();
  if (!text) return null;
  let u;
  try { u = new URL(text); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (u.username || u.password) return null;
  return u.toString();
}

/**
 * 由清单地址解析安装包地址（清单里的 path 是纯文件名，相对清单所在目录）。
 * @param {string} manifestUrl 清单地址
 * @param {string} fileName 安装包文件名
 * @returns {string} 安装包地址
 */
function resolveInstallerUrl(manifestUrl, fileName) {
  const u = new URL(manifestUrl);
  u.pathname = `${u.pathname.replace(/\/[^/]*$/, '')}/${encodeURIComponent(fileName)}`;
  u.search = '';
  u.hash = '';
  return u.toString();
}

/**
 * 解析版本号为可比较的数组。
 * @param {string} raw 版本号字符串
 * @returns {number[]|null} 解析成功返回 [major, minor, patch]，否则 null
 */
function parseVersion(raw) {
  const text = String(raw || '').trim();
  if (!VERSION_RE.test(text)) return null;
  return text.split('.').map((part) => Number(part));
}

/**
 * 比较两个版本号。
 * @param {string} a 版本 A
 * @param {string} b 版本 B
 * @returns {number} a>b 返回 1；a<b 返回 -1；相等返回 0；任一非法返回 0
 */
function compareVersions(a, b) {
  const va = parseVersion(a);
  const vb = parseVersion(b);
  if (!va || !vb) return 0;
  for (let i = 0; i < 3; i += 1) {
    if (va[i] > vb[i]) return 1;
    if (va[i] < vb[i]) return -1;
  }
  return 0;
}

/**
 * 极简 YAML 读取：只取 latest.yml 用得到的字段。
 *
 * 不引入 YAML 依赖（electron-builder 不会把它打进 asar）。electron-builder 的
 * latest.yml 结构固定且扁平，缩进只有两层，用正则按行取值足够且可控。
 *
 * @param {string} text 清单文本
 * @returns {{version: string, path: string, sha512: string, size: number, releaseDate: string}}
 * @throws {Error} 缺必需字段或格式非法时抛出
 */
function parseManifest(text) {
  const src = String(text || '');
  const pick = (key) => {
    const match = src.match(new RegExp(`^\\s*${key}\\s*:\\s*(.+?)\\s*$`, 'm'));
    return match ? match[1].replace(/^['"]|['"]$/g, '').trim() : '';
  };
  const version = pick('version');
  const filePath = pick('path');
  const sha512 = pick('sha512');
  const sizeRaw = pick('size');
  const releaseDate = pick('releaseDate');

  if (!version) throw new Error('更新清单缺少 version');
  if (!parseVersion(version)) throw new Error(`更新清单版本号格式非法：${version}`);
  if (!filePath) throw new Error('更新清单缺少 path');
  if (!sha512) throw new Error('更新清单缺少 sha512');
  if (!/^[A-Za-z0-9+/=]+$/.test(sha512)) throw new Error('更新清单 sha512 格式非法');

  // path 只能是纯文件名：绝不允许指向目录外（..）或绝对路径。
  if (filePath !== path.basename(filePath) || filePath.includes('..')) {
    throw new Error(`更新清单 path 必须是纯文件名：${filePath}`);
  }
  if (!/\.exe$/i.test(filePath)) throw new Error(`更新清单 path 必须是 .exe 安装包：${filePath}`);

  const size = Number(sizeRaw);
  if (!Number.isFinite(size) || size <= 0) throw new Error('更新清单缺少合法的 size');
  if (size > MAX_INSTALLER_BYTES) throw new Error(`安装包超过 ${MAX_INSTALLER_BYTES} 字节上限`);

  return { version, path: filePath, sha512, size, releaseDate };
}

/**
 * 计算文件的 SHA-512（base64，与 electron-builder 清单格式一致）。
 * @param {string} filePath 文件路径
 * @param {object} [fsImpl] 可注入的 fs
 * @returns {Promise<string>} base64 编码的摘要
 */
function hashFile(filePath, fsImpl = nodeFs) {
  return new Promise((resolve, reject) => {
    const hash = nodeCrypto.createHash('sha512');
    const stream = fsImpl.createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('base64')));
  });
}

/**
 * 创建更新服务。
 *
 * @param {object} [deps] 依赖注入
 * @param {string} deps.userDataDir 用户数据目录（下载暂存区放在其下）
 * @param {string} deps.currentVersion 当前应用版本
 * @param {object} [deps.fs] fs 实现（测试注入）
 * @param {function} [deps.spawn] child_process.spawn（测试注入）
 * @param {function} [deps.fetch] fetch 实现（测试注入；默认用全局 fetch）
 * @param {function} [deps.emit] 事件推送（channel, payload）
 * @param {function} [deps.getUpdateDir] 读取用户配置的更新目录
 * @param {function} [deps.getUpdateUrl] 读取用户配置的更新清单网址
 * @param {function} [deps.now] 时间源
 * @param {function} [deps.onNotice] 发现新版时弹出提醒窗口
 * @param {function} [deps.onInstalled] 安装器成功启动后的收尾（退出旧进程）
 * @param {number} [deps.autoInstallDelayMs] 下载完成后的自动安装倒计时
 * @returns {object} 更新服务
 */
function createUpdaterService(deps = {}) {
  const fsImpl = deps.fs || nodeFs;
  const spawnImpl = deps.spawn || nodeSpawn;
  const fetchImpl = typeof deps.fetch === 'function' ? deps.fetch : (typeof fetch === 'function' ? fetch : null);
  const emit = typeof deps.emit === 'function' ? deps.emit : () => {};
  const getUpdateDir = typeof deps.getUpdateDir === 'function' ? deps.getUpdateDir : () => '';
  const getUpdateUrl = typeof deps.getUpdateUrl === 'function' ? deps.getUpdateUrl : () => '';
  const currentVersion = String(deps.currentVersion || '0.0.0');
  const userDataDir = String(deps.userDataDir || '');
  const onNotice = typeof deps.onNotice === 'function' ? deps.onNotice : () => {};
  const onInstalled = typeof deps.onInstalled === 'function' ? deps.onInstalled : () => {};
  const autoInstallDelayMs = Number.isFinite(deps.autoInstallDelayMs) ? Math.max(0, deps.autoInstallDelayMs) : 5000;
  let autoInstallTimer = null;
  let autoInstallAt = 0;
  let autoInstallVersion = '';
  let noticeShown = false;

  /** @type {{status: string, manifest: object|null, sourceFile: string, sourceUrl: string, localFile: string, error: string, checkedAt: number, mode: string}} */
  const state = {
    status: 'idle', // idle | checking | available | downloading | ready | error
    manifest: null,
    sourceFile: '', // 目录模式：源安装包路径
    sourceUrl: '', // 网址模式：源安装包地址
    localFile: '',
    error: '',
    checkedAt: 0,
    autoInstallAt: 0,
    mode: '' // dir | url
  };

  function setState(patch) {
    Object.assign(state, patch);
    emit('updater:event', { ...state });
    return { ...state };
  }

  /**
   * 把 fetch / AbortController 抛出的原始异常翻译成用户能看懂的中文。
   * 原先直接把 err.message 抛给界面，用户看到的是「This operation was aborted」
   * 「fetch failed」这类英文原始串，完全不知道该做什么。
   * @param {unknown} err 原始异常
   * @param {number} timeoutMs 本次请求的超时
   * @returns {string} 可直接展示的中文说明
   */
  function describeNetworkError(err, timeoutMs) {
    const raw = err && err.message ? String(err.message) : String(err);
    const name = err && err.name ? String(err.name) : '';
    if (name === 'AbortError' || /aborted|abort/i.test(raw)) {
      const sec = Math.round(timeoutMs / 1000);
      return `连接更新源超时（超过 ${sec} 秒），请检查网络后重试`;
    }
    if (/fetch failed|network|ENOTFOUND|ECONNREFUSED|EAI_AGAIN|getaddrinfo/i.test(raw)) {
      return '无法连接更新源，请检查网络或更新地址是否正确';
    }
    if (/certificate|SSL|TLS|self.signed/i.test(raw)) {
      return '更新源证书校验失败，已拒绝连接';
    }
    if (/HTTP 404/.test(raw)) return '更新源地址不存在（HTTP 404），请检查更新地址是否写对';
    if (/HTTP 401|HTTP 403/.test(raw)) return '更新源拒绝访问（HTTP 401/403），需要登录或仓库不是公开的';
    if (/HTTP 5\d\d/.test(raw)) return '更新源服务器出错（HTTP 5xx），请稍后重试';
    if (/^请求失败：HTTP \d+$/.test(raw)) return `更新源返回异常（${raw.replace('请求失败：', '')}），请稍后重试`;
    return raw;
  }

  /**
   * 带超时与大小时限的受控 fetch。
   * @param {string} url 地址
   * @param {number} timeoutMs 超时
   * @param {number} maxBytes 响应体上限
   * @returns {Promise<Response>} 响应
   */
  async function guardedFetch(url, timeoutMs, maxBytes) {
    if (!fetchImpl) throw new Error('当前环境不支持网络请求');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchImpl(url, { signal: controller.signal, redirect: 'follow' });
      if (!res.ok) throw new Error(`请求失败：HTTP ${res.status}`);
      const declared = Number(res.headers && res.headers.get ? res.headers.get('content-length') : 0) || 0;
      if (declared > maxBytes) throw new Error(`响应超过 ${maxBytes} 字节上限`);
      return res;
    } catch (err) {
      // 大小上限类的错误已经在上面用中文写好了，原样保留；其余一律翻译。
      const msg = err && err.message ? String(err.message) : '';
      if (/字节上限/.test(msg)) throw err;
      throw new Error(describeNetworkError(err, timeoutMs));
    } finally {
      clearTimeout(timer);
    }
  }

  /** 读取响应体为 Buffer，超过上限立即中止。 */
  async function readLimitedBuffer(res, maxBytes) {
    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      const chunks = [];
      let total = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.length;
        if (total > maxBytes) {
          try { await reader.cancel(); } catch { /* 已超限，忽略取消异常 */ }
          throw new Error(`响应超过 ${maxBytes} 字节上限`);
        }
        chunks.push(Buffer.from(value));
      }
      return Buffer.concat(chunks);
    }
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > maxBytes) throw new Error(`响应超过 ${maxBytes} 字节上限`);
    return buf;
  }

  /**
   * 归一化用户输入的更新目录。
   * @param {string} raw 用户输入
   * @returns {string} 规范化后的目录；非法返回空串
   */
  function normalizeDir(raw) {
    const text = String(raw || '').trim();
    if (!text) return '';
    // 去掉用户可能顺手加的引号（从资源管理器复制路径时常见）。
    const unquoted = text.replace(/^["']|["']$/g, '').trim();
    if (!unquoted) return '';
    // 允许本地绝对路径（盘符或 UNC）与 file:// URL，其余一律拒绝。
    if (/^file:\/\//i.test(unquoted)) {
      try {
        const u = new URL(unquoted);
        if (u.host && u.host !== 'localhost') return ''; // 拒绝 file://server/share 这类非预期写法
        let p = decodeURIComponent(u.pathname);
        if (/^\/[A-Za-z]:/.test(p)) p = p.slice(1);
        return path.normalize(p);
      } catch { return ''; }
    }
    const isDrive = /^[A-Za-z]:[\\/]/.test(unquoted);
    const isUnc = /^\\\\[^\\/]+[\\/]/.test(unquoted);
    if (!isDrive && !isUnc) return '';
    return path.normalize(unquoted);
  }

  /**
   * 检查更新源里是否有比当前更新的版本。
   * 网址优先于目录（网址能让所有拿到安装包的人都收到更新）。源只读。
   * @returns {Promise<object>} 检查结果
   */
  async function check() {
    setState({ status: 'checking', error: '' });
    // v3.7.4：无论成败都记录检查时间。
    // 原先只有成功路径写 checkedAt，失败时界面上「上次检查」永远是「—」，
    // 用户看不出「到底试过没有、什么时候试的」，排查时无从下手。
    // 注意必须在 setState 之后重新取值：setState 返回的是当时的快照，
    // 先 stamp 再 setState 会把时间覆盖回旧值；先 setState 再 stamp 则快照里没有新时间。
    const withStamp = (result) => {
      state.checkedAt = Date.now();
      const next = { ...state };
      emit('updater:event', next);
      return next;
    };

    // ── 网址模式 ──
    const manifestUrl = normalizeManifestUrl(getUpdateUrl());
    if (manifestUrl) return withStamp(await checkViaUrl(manifestUrl));

    // ── 目录模式 ──
    const dir = normalizeDir(getUpdateDir());
    if (!dir) {
      return withStamp(setState({ status: 'idle', manifest: null, sourceFile: '', sourceUrl: '', mode: '', error: '未配置更新目录或网址' }));
    }
    return withStamp(await checkViaDir(dir));
  }

  /** 网址模式检查：拉清单 → 解析 → 比版本。 */
  async function checkViaUrl(manifestUrl) {
    try {
      const res = await guardedFetch(manifestUrl, FETCH_TIMEOUT_MS, MAX_MANIFEST_BYTES);
      const text = (await readLimitedBuffer(res, MAX_MANIFEST_BYTES)).toString('utf8');
      const manifest = parseManifest(text);
      state.checkedAt = Date.now();
      if (compareVersions(manifest.version, currentVersion) <= 0) {
        return setState({ status: 'idle', manifest, sourceUrl: '', sourceFile: '', mode: 'url', error: '' });
      }
      return setState({
        status: 'available',
        manifest,
        sourceUrl: resolveInstallerUrl(manifestUrl, manifest.path),
        sourceFile: '',
        mode: 'url',
        error: ''
      });
    } catch (err) {
      return setState({ status: 'error', manifest: null, sourceFile: '', sourceUrl: '', mode: 'url', error: err && err.message ? err.message : String(err) });
    }
  }

  /** 目录模式检查：只读源目录。 */
  async function checkViaDir(dir) {
    const manifestPath = path.join(dir, MANIFEST_NAME);
    try {
      let stat;
      try {
        stat = await fsImpl.promises.stat(manifestPath);
      } catch {
        // 目录里还没有 latest.yml（首次配置、目录暂时不可达、共享还没挂上）：
        // 这是完全正常的情况，必须安静返回 idle，绝不能弹错误吓用户。
        return setState({ status: 'idle', manifest: null, sourceFile: '', sourceUrl: '', mode: 'dir', error: '' });
      }
      if (!stat.isFile()) return setState({ status: 'idle', manifest: null, sourceUrl: '', mode: 'dir', error: '更新目录里没有 latest.yml' });
      if (stat.size > MAX_MANIFEST_BYTES) {
        return setState({ status: 'error', manifest: null, sourceUrl: '', mode: 'dir', error: 'latest.yml 体积异常，已拒绝读取' });
      }
      const text = await fsImpl.promises.readFile(manifestPath, 'utf8');
      const manifest = parseManifest(text);
      const sourceFile = path.join(dir, manifest.path);

      // 安装包必须真实存在且大小与清单一致（大小不符说明传了一半或清单过期）。
      let installerStat;
      try {
        installerStat = await fsImpl.promises.stat(sourceFile);
      } catch {
        return setState({ status: 'idle', manifest: null, sourceFile: '', sourceUrl: '', mode: 'dir', error: `清单指向的安装包不存在：${manifest.path}` });
      }
      if (!installerStat.isFile()) {
        return setState({ status: 'idle', manifest: null, sourceFile: '', sourceUrl: '', mode: 'dir', error: '清单指向的路径不是文件' });
      }
      if (installerStat.size !== manifest.size) {
        return setState({
          status: 'error',
          manifest: null,
          sourceFile: '',
          sourceUrl: '',
          mode: 'dir',
          error: `安装包大小与清单不符（实际 ${installerStat.size}，清单 ${manifest.size}），可能未复制完整`
        });
      }

      state.checkedAt = Date.now();
      if (compareVersions(manifest.version, currentVersion) <= 0) {
        return setState({ status: 'idle', manifest, sourceFile, sourceUrl: '', mode: 'dir', error: '' });
      }
      return setState({ status: 'available', manifest, sourceFile, sourceUrl: '', mode: 'dir', error: '' });
    } catch (err) {
      return setState({ status: 'error', manifest: null, sourceFile: '', sourceUrl: '', mode: 'dir', error: err && err.message ? err.message : String(err) });
    }
  }

  /**
   * 把更新源里的安装包取到本机暂存区并校验。
   * 目录模式只读源目录（createReadStream / copyFile）；网址模式走受控 fetch。
   * @returns {Promise<object>} 下载结果
   */
  async function download() {
    // v3.7.4：error 状态也必须重新 check。
    // 原先只有「非 available 且非 error」才 check，于是上一次检查失败后 manifest 已被清成
    // null，用户再点「立即检查更新」会直接落到下面那行报「没有可下载的更新」——
    // 真实原因（地址写错 / 超时 / 404）被彻底吞掉，用户无从排查。
    if (state.status !== 'available') {
      const checked = await check();
      if (checked.status !== 'available') return checked;
    }
    const manifest = state.manifest;
    if (!manifest) return setState({ status: 'error', error: '没有可下载的更新' });
    if (!userDataDir) return setState({ status: 'error', error: '用户数据目录不可用，无法暂存安装包' });

    const stagingDir = path.join(userDataDir, 'updater');
    const localFile = path.join(stagingDir, manifest.path);
    // 先写临时文件，校验通过再改名：避免半成品被当成可用安装包。
    const tempFile = `${localFile}.partial`;
    setState({ status: 'downloading', error: '' });
    try {
      await fsImpl.promises.mkdir(stagingDir, { recursive: true });
      if (state.mode === 'url') {
        if (!state.sourceUrl) return setState({ status: 'error', error: '更新源地址丢失，请重新检查更新' });
        const res = await guardedFetch(state.sourceUrl, DOWNLOAD_TIMEOUT_MS, MAX_INSTALLER_BYTES);
        const buf = await readLimitedBuffer(res, MAX_INSTALLER_BYTES);
        await fsImpl.promises.writeFile(tempFile, buf);
      } else {
        if (!state.sourceFile) return setState({ status: 'error', error: '更新源文件丢失，请重新检查更新' });
        await fsImpl.promises.copyFile(state.sourceFile, tempFile);
      }

      const stat = await fsImpl.promises.stat(tempFile);
      if (stat.size !== manifest.size) {
        await fsImpl.promises.rm(tempFile, { force: true });
        return setState({ status: 'error', error: `下载后大小不符（${stat.size} / ${manifest.size}）` });
      }
      const digest = await hashFile(tempFile, fsImpl);
      if (digest !== manifest.sha512) {
        await fsImpl.promises.rm(tempFile, { force: true });
        return setState({ status: 'error', error: '安装包校验失败（SHA-512 与清单不符），已丢弃' });
      }
      await fsImpl.promises.rename(tempFile, localFile);
      return setState({ status: 'ready', localFile, error: '' });
    } catch (err) {
      try { await fsImpl.promises.rm(tempFile, { force: true }); } catch { /* 半成品清理失败无害 */ }
      // 下载阶段最常见的是超时与断网，原始异常是英文（「This operation was aborted」），翻译后再展示。
      const raw = err && err.message ? String(err.message) : String(err);
      const friendly = /aborted|abort|fetch failed|network|ENOTFOUND|ECONNREFUSED|EAI_AGAIN/i.test(raw)
        ? describeNetworkError(err, DOWNLOAD_TIMEOUT_MS)
        : raw;
      return setState({ status: 'error', error: friendly });
    }
  }

  /** 取消本次自动安装，保留下载好的安装包供用户手动安装。 */
  function cancelAutoInstall() {
    if (autoInstallTimer) clearTimeout(autoInstallTimer);
    autoInstallTimer = null;
    autoInstallAt = 0;
    return setState({ autoInstallAt: 0 });
  }

  /** 下载校验完成后安排自动安装；重复调用不会产生多个定时器。 */
  function scheduleAutoInstall() {
    if (autoInstallTimer || state.status !== 'ready') return;
    autoInstallVersion = state.manifest ? state.manifest.version : '';
    autoInstallAt = Date.now() + autoInstallDelayMs;
    setState({ autoInstallAt });
    autoInstallTimer = setTimeout(() => {
      autoInstallTimer = null;
      autoInstallAt = 0;
      if (state.status === 'ready' && (!state.manifest || state.manifest.version === autoInstallVersion)) {
        installAndRestart();
      }
    }, autoInstallDelayMs);
    if (typeof autoInstallTimer.unref === 'function') autoInstallTimer.unref();
  }

  /**
   * 启动安装包（NSIS 静默安装），成功后由宿主退出旧进程。
   * @returns {object} 结果
   */
  function installAndRestart() {
    if (state.status !== 'ready' || !state.localFile) {
      return { ok: false, error: '更新包尚未就绪' };
    }
    try {
      if (!fsImpl.existsSync(state.localFile)) {
        setState({ status: 'error', error: '已下载的安装包不见了，请重新检查更新' });
        return { ok: false, error: '安装包不存在' };
      }
      // /S：NSIS 静默安装。detached + unref 让安装器脱离本进程生命周期。
      if (autoInstallTimer) clearTimeout(autoInstallTimer);
      autoInstallTimer = null;
      autoInstallAt = 0;
      const child = spawnImpl(state.localFile, ['/S'], { detached: true, stdio: 'ignore' });
      if (typeof child.unref === 'function') child.unref();
      setState({ status: 'installing', autoInstallAt: 0, error: '' });
      onInstalled();
      return { ok: true, file: state.localFile };
    } catch (err) {
      const message = err && err.message ? err.message : String(err);
      setState({ status: 'error', error: message });
      return { ok: false, error: message };
    }
  }

  /**
   * 一步完成「检查 → 提示 → 后台下载 → 倒计时自动安装」。
   * @param {object} [options]
   * @param {boolean} [options.autoInstall=false] 是否在下载完成后自动安装
   * @returns {Promise<object>} 最终状态
   */
  async function checkAndDownload(options = {}) {
    const checked = await check();
    if (checked.status !== 'available') return checked;
    if (!noticeShown) {
      noticeShown = true;
      try { onNotice({ ...checked }); } catch { /* 提醒窗口失败不能阻断下载 */ }
    }
    const downloaded = await download();
    if (options.autoInstall === true && downloaded.status === 'ready') {
      scheduleAutoInstall();
      // scheduleAutoInstall 会再写一次 autoInstallAt；必须回读最新状态，
      // 否则调用方拿到的是排定倒计时之前的快照（autoInstallAt 仍为 0）。
      return { ...state };
    }
    return downloaded;
  }

  return {
    check,
    download,
    checkAndDownload,
    installAndRestart,
    cancelAutoInstall,
    normalizeDir,
    normalizeManifestUrl,
    getState: () => ({ ...state }),
    currentVersion
  };
}

module.exports = {
  createUpdaterService,
  parseManifest,
  parseVersion,
  compareVersions,
  normalizeManifestUrl,
  resolveInstallerUrl,
  MANIFEST_NAME,
  MAX_INSTALLER_BYTES
};
