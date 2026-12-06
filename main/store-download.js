'use strict';

/**
 * v3.8.1 应用商城「漫剧」一键下载服务：从 Sxuan-Coder/open-apex-drama 的
 * GitHub Releases 取最新 Windows x64 便携包，校验 sha256 后解压，返回可执行文件路径。
 *
 * 安全边界：
 *  1. 只访问固定仓库的 releases/latest API 与该 API 返回的 github.com 下载直链；
 *  2. 清单 <2MB、压缩包 <250MB，带超时，超限即中止；
 *  3. 校验 GitHub 提供的 sha256 digest，不符则整包丢弃；
 *  4. 解压只用系统自带 Expand-Archive，路径由单引号严格转义，不执行包内任何脚本；
 *  5. 查找可执行文件时限制深度与数量，优先 ApexDrama.exe；
 *  6. 依赖全部可注入（fetch / run / fs / path / crypto / now），测试不碰真实网络与进程。
 */

const nodeFs = require('node:fs');
const nodePath = require('node:path');
const nodeCrypto = require('node:crypto');
const { spawn } = require('node:child_process');

const REPO_API = 'https://api.github.com/repos/Sxuan-Coder/open-apex-drama/releases/latest';
const RELEASE_PREFIX = 'https://github.com/Sxuan-Coder/open-apex-drama/releases/download/';
const MAX_META_BYTES = 2 * 1024 * 1024;
const MAX_ARCHIVE_BYTES = 250 * 1024 * 1024;
const META_TIMEOUT_MS = 15000;
const DOWNLOAD_TIMEOUT_MS = 180000;
const ZIP_NAME_RE = /^ApexDrama-[\w.\-+]+-windows-x64\.zip$/i;
const EXE_NAME = 'ApexDrama.exe';
const MAX_WALK_DEPTH = 5;
const MAX_WALK_ENTRIES = 4000;

/** PowerShell 单引号字符串（内部单引号翻倍）。 */
function psQuote(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

/** 版本号只允许发布标签常见的字符集，避免拼进路径时穿越。 */
function safeVersion(raw) {
  const value = String(raw || '').trim().replace(/^v/i, '');
  return /^[\w.\-+]{1,40}$/.test(value) ? value : '';
}

/** 默认命令执行器：spawn + 收集输出，永不 reject。 */
function defaultRun(command, args) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, args, { windowsHide: true, shell: false });
    } catch (error) {
      resolve({ code: -1, stdout: '', stderr: String(error && error.message || error) });
      return;
    }
    let stderr = '';
    child.stderr && child.stderr.on('data', (chunk) => { stderr += String(chunk); });
    child.on('error', (error) => {
      resolve({ code: -1, stdout: '', stderr: String(error && error.message || error) });
    });
    child.on('close', (code) => {
      resolve({ code: Number.isInteger(code) ? code : -1, stdout: '', stderr });
    });
  });
}

/**
 * 从 releases/latest 的 JSON 里挑出 Windows x64 便携包（纯函数）。
 * @param {unknown} raw GitHub API 响应
 * @returns {{version:string,name:string,url:string,size:number,sha256:string,fileName:string}}
 */
function pickWindowsAsset(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('更新源没有返回有效的发布信息');
  const version = safeVersion(raw.tag_name);
  if (!version) throw new Error('发布版本号不合法');
  const assets = Array.isArray(raw.assets) ? raw.assets : [];
  const asset = assets.find((item) => {
    if (!item || typeof item.name !== 'string' || !ZIP_NAME_RE.test(item.name)) return false;
    const url = String(item.browser_download_url || '');
    const size = Number(item.size);
    const digest = String(item.digest || '');
    return url.startsWith(RELEASE_PREFIX) && url.endsWith(`/${item.name}`)
      && Number.isInteger(size) && size > 1024 * 1024 && size <= MAX_ARCHIVE_BYTES
      && /^sha256:[a-f0-9]{64}$/i.test(digest);
  });
  if (!asset) throw new Error('最新版没有可用的 Windows x64 便携包');
  return {
    version,
    name: String(raw.name || `ApexDrama v${version}`).slice(0, 120),
    url: asset.browser_download_url,
    size: Number(asset.size),
    sha256: String(asset.digest).replace(/^sha256:/i, '').toLowerCase(),
    fileName: asset.name
  };
}

/** 受控 fetch：固定超时 + 响应大小上限。 */
async function guardedFetch(fetchImpl, url, timeoutMs, maxBytes) {
  if (typeof fetchImpl !== 'function') throw new Error('当前环境不支持网络请求');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, { signal: controller.signal, redirect: 'follow' });
    if (!res || !res.ok) throw new Error(`请求失败：HTTP ${res && res.status ? res.status : '未知'}`);
    const declared = Number(res.headers && res.headers.get ? res.headers.get('content-length') : 0) || 0;
    if (declared > maxBytes) throw new Error(`响应超过 ${maxBytes} 字节上限`);
    return res;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 读取响应体为 Buffer，超过上限立即取消。
 * v3.8.2：可选 onProgress(received, declaredTotal) 只在整数百分比变化时上报，
 * 避免每个数据块都推一次 IPC；declaredTotal 为 0 时只报字节数。
 */
async function readLimitedBuffer(res, maxBytes, onProgress, declaredTotal) {
  const totalBytes = Number(declaredTotal) > 0 ? Number(declaredTotal) : 0;
  let lastPercent = -1;
  const report = typeof onProgress === 'function'
    ? (received) => {
      const percent = totalBytes > 0 ? Math.min(100, Math.round(received / totalBytes * 100)) : 0;
      if (percent === lastPercent) return;
      lastPercent = percent;
      try { onProgress(received, totalBytes); } catch { /* 进度回调不得影响下载 */ }
    }
    : null;

  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks = [];
    let received = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.length;
      if (received > maxBytes) {
        try { await reader.cancel(); } catch { /* 已超限，忽略取消异常 */ }
        throw new Error(`响应超过 ${maxBytes} 字节上限`);
      }
      chunks.push(Buffer.from(value));
      if (report) report(received);
    }
    return Buffer.concat(chunks);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > maxBytes) throw new Error(`响应超过 ${maxBytes} 字节上限`);
  if (report) report(buf.length);
  return buf;
}

/**
 * 在解压目录里找主程序：限制深度与扫描数量，优先 ApexDrama.exe。
 * @param {string} root 解压根目录
 * @param {object} fs fs 实现
 * @param {object} path path 实现
 * @returns {string} exe 绝对路径，找不到返回空串
 */
function findExecutable(root, fs, path) {
  const queue = [{ dir: root, depth: 0 }];
  const found = [];
  let visited = 0;
  while (queue.length && visited < MAX_WALK_ENTRIES) {
    const item = queue.shift();
    visited += 1;
    let entries = [];
    try { entries = fs.readdirSync(item.dir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      const full = path.join(item.dir, entry.name);
      if (entry.isDirectory()) {
        if (item.depth < MAX_WALK_DEPTH) queue.push({ dir: full, depth: item.depth + 1 });
      } else if (entry.isFile() && /\.exe$/i.test(entry.name) && found.length < 200) {
        found.push(full);
      }
    }
  }
  const exact = found.find((file) => path.basename(file).toLowerCase() === EXE_NAME.toLowerCase());
  return exact || found[0] || '';
}

/**
 * 创建漫剧一键下载服务。
 * @param {{fetch?:function,run?:function,fs?:object,path?:object,crypto?:object,
 *   baseDir?:string,platform?:string,now?:function}} [deps]
 */
function createStoreDownloadService(deps = {}) {
  const fetchImpl = typeof deps.fetch === 'function'
    ? deps.fetch : (typeof fetch === 'function' ? fetch : null);
  const run = typeof deps.run === 'function' ? deps.run : defaultRun;
  const fs = deps.fs && deps.fs.promises && deps.fs.readdirSync ? deps.fs : nodeFs;
  const path = deps.path && typeof deps.path.join === 'function' ? deps.path : nodePath;
  const crypto = deps.crypto && typeof deps.crypto.createHash === 'function' ? deps.crypto : nodeCrypto;
  const baseDir = typeof deps.baseDir === 'string' && deps.baseDir.trim() ? deps.baseDir : '';
  const platform = typeof deps.platform === 'string' ? deps.platform : process.platform;
  const now = typeof deps.now === 'function' ? deps.now : () => Date.now();

  function ensureWindows() {
    if (platform !== 'win32') {
      const error = new Error('漫剧 Windows 版下载仅支持 Windows');
      error.code = 'E_UNSUPPORTED';
      throw error;
    }
  }

  /** 只读查询最新版信息（不下载、不写盘）。 */
  async function latest() {
    const res = await guardedFetch(fetchImpl, REPO_API, META_TIMEOUT_MS, MAX_META_BYTES);
    const buf = await readLimitedBuffer(res, MAX_META_BYTES);
    let json = null;
    try { json = JSON.parse(buf.toString('utf8')); } catch { throw new Error('发布信息不是合法 JSON'); }
    const meta = pickWindowsAsset(json);
    return { ...meta, checkedAt: now() };
  }

  /**
   * 下载最新版便携包 → 校验 sha256 → 解压 → 返回 exe 路径。
   * 解压目录先落在 .staging，成功后再整体替换正式目录，旧版不会先被删掉。
   *
   * v3.8.2：可选 onProgress(progress) 上报 {phase, percent, received, total, message}。
   * phase: meta / download / verify / extract / done；回调抛错一律吞掉，绝不影响下载。
   * @param {(progress:object)=>void} [onProgress] 进度回调
   */
  async function install(onProgress) {
    const report = typeof onProgress === 'function'
      ? (phase, extra = {}) => {
        const payload = {
          phase,
          percent: 0,
          received: 0,
          total: 0,
          message: '',
          ...extra
        };
        try { onProgress(payload); } catch { /* 进度回调不得影响下载 */ }
      }
      : () => {};

    ensureWindows();
    if (!baseDir) {
      const error = new Error('用户数据目录不可用，无法保存下载内容');
      error.code = 'E_NO_DIR';
      throw error;
    }
    report('meta', { message: '正在获取最新版本信息…' });
    const meta = await latest();
    report('download', { percent: 0, total: meta.size, message: '正在下载…' });
    const res = await guardedFetch(fetchImpl, meta.url, DOWNLOAD_TIMEOUT_MS, MAX_ARCHIVE_BYTES);
    const buf = await readLimitedBuffer(res, MAX_ARCHIVE_BYTES, (received) => {
      report('download', {
        percent: meta.size > 0 ? Math.min(99, Math.round(received / meta.size * 100)) : 0,
        received,
        total: meta.size,
        message: '正在下载…'
      });
    }, meta.size);
    if (buf.length !== meta.size) throw new Error(`下载大小不符（${buf.length} / ${meta.size}）`);
    report('verify', { percent: 100, received: buf.length, total: meta.size, message: '下载完成，正在校验 SHA-256…' });
    const digest = crypto.createHash('sha256').update(buf).digest('hex').toLowerCase();
    if (digest !== meta.sha256) throw new Error('压缩包校验失败（SHA-256 不符），已丢弃');

    const staging = path.join(baseDir, '.staging');
    const zipFile = path.join(staging, meta.fileName);
    const unpacked = path.join(staging, `apex-drama-${meta.version}`);
    const finalDir = path.join(baseDir, `apex-drama-${meta.version}`);
    // 从创建暂存目录起全部纳入 finally：写盘 / 解压 / 搬移任一步失败都不留半成品。
    try {
      await fs.promises.mkdir(staging, { recursive: true });
      await fs.promises.writeFile(zipFile, buf);
      report('extract', { percent: 100, received: buf.length, total: meta.size, message: '校验通过，正在解压安装…' });
      await fs.promises.rm(unpacked, { recursive: true, force: true });
      const script = `$ErrorActionPreference='Stop'; Expand-Archive -LiteralPath ${psQuote(zipFile)} `
        + `-DestinationPath ${psQuote(unpacked)} -Force`;
      const result = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script]);
      if (!result || result.code !== 0) {
        throw new Error(`解压失败：${String((result && result.stderr) || '').trim().slice(0, 160) || '未知原因'}`);
      }
      const exePath = findExecutable(unpacked, fs, path);
      if (!exePath) throw new Error('压缩包里没有找到 ApexDrama.exe');
      await fs.promises.mkdir(path.dirname(finalDir), { recursive: true });
      // 目录已存在（重复下载同版本）时先删旧的，再把新解压结果整体搬过去。
      await fs.promises.rm(finalDir, { recursive: true, force: true });
      await fs.promises.rename(unpacked, finalDir);
      // exe 可能位于压缩包内的子目录，保留相对层级再拼到正式目录。
      const finalExe = path.join(finalDir, path.relative(unpacked, exePath));
      const installResult = {
        version: meta.version,
        name: meta.name,
        exePath: finalExe,
        size: meta.size,
        sha256: meta.sha256,
        installedAt: now()
      };
      report('done', {
        percent: 100,
        received: buf.length,
        total: meta.size,
        version: meta.version,
        name: meta.name,
        message: `漫剧 v${meta.version} 安装完成`
      });
      return installResult;
    } finally {
      // 失败时清理暂存；成功时 unpacked 已被 rename，zip 仍可安全删除。
      try { await fs.promises.rm(zipFile, { force: true }); } catch { /* 清理失败无害 */ }
      try { await fs.promises.rm(unpacked, { recursive: true, force: true }); } catch { /* 清理失败无害 */ }
    }
  }

  return { latest, install, pickWindowsAsset, findExecutable, REPO_API };
}

module.exports = {
  createStoreDownloadService,
  pickWindowsAsset,
  findExecutable,
  safeVersion,
  psQuote,
  REPO_API,
  MAX_ARCHIVE_BYTES
};
