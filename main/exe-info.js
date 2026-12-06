'use strict';

/**
 * v3.8.2 快捷方式中文名服务：读取 Windows PE 文件的版本资源，
 * 优先取含中文的 FileDescription / ProductName，让「百度网盘」这类软件
 * 添加到手机桌面时显示中文名，而不是 exe 文件名 BaiduNetdisk。
 *
 * 安全边界：
 *  1. 只接受 .exe 绝对路径，路径用 PowerShell 单引号严格转义，不执行文件内容；
 *  2. 输出用 Base64 包 UTF-8 JSON，绕开 PowerShell 5.1 的 GBK 控制台乱码；
 *  3. 进程 5s 超时、非 Windows 直接回落文件名、任何失败都不阻断添加流程；
 *  4. 依赖（run / path / platform）全部可注入，测试不碰真实进程。
 */

const { spawn } = require('node:child_process');
const nodePath = require('node:path');

const RUN_TIMEOUT_MS = 5000;
const MAX_NAME_LENGTH = 40;
/** v3.8.3 UI：单个 exe 图标缩放为 64×64 PNG，原始字节上限 32KB（base64 入 settings.json 约 44KB）。 */
const ICON_SIZE = 64;
const MAX_ICON_BYTES = 32 * 1024;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PLACEHOLDER_RE = /^(?:todo|unknown|n\/a|file description|product name|company name|-|\(.*\))$/i;
const CJK_RE = /[\u3400-\u9fff\u3040-\u30ff]/u;

/** PowerShell 单引号字符串（内部单引号翻倍）。 */
function psQuote(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

/** 名称清洗：去控制字符 / 占位符 / 限长。 */
function cleanName(raw) {
  const value = String(raw == null ? '' : raw)
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_NAME_LENGTH)
    .trim();
  if (!value || PLACEHOLDER_RE.test(value)) return '';
  return value;
}

/**
 * 在候选名里挑一个最合适的：含中文优先，其次第一个非空候选，最后回落文件名。
 * @param {{FileDescription?:string,ProductName?:string}} info 版本信息
 * @param {string} fallback exe 文件名（去掉扩展名）
 * @returns {string}
 */
function pickDisplayName(info, fallback) {
  const candidates = [info && info.FileDescription, info && info.ProductName]
    .map(cleanName).filter(Boolean);
  const cjk = candidates.find((name) => CJK_RE.test(name));
  return cjk || candidates[0] || fallback || '快捷方式';
}

/** 生成读取版本资源的 PowerShell 脚本（输出 Base64 JSON）。 */
function displayNameScript(filePath) {
  return "$ErrorActionPreference='SilentlyContinue'; "
    + `$f=Get-Item -LiteralPath ${psQuote(filePath)} -ErrorAction SilentlyContinue; `
    + '$v=if($f){$f.VersionInfo}else{$null}; '
    + '$json=[pscustomobject]@{ '
    + 'FileDescription=[string]$v.FileDescription; '
    + 'ProductName=[string]$v.ProductName; '
    + 'CompanyName=[string]$v.CompanyName '
    + '} | ConvertTo-Json -Compress; '
    + '[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($json))';
}

/**
 * 生成提取 exe 图标的 PowerShell 脚本：只读关联图标资源，缩放为 64×64 PNG 后输出 Base64。
 * 安全边界：LiteralPath + 单引号转义；绝不执行 exe 内容；任何失败静默 exit 0；
 * 输出只有一行 Base64，避免 PowerShell 的 GBK 控制台乱码污染。
 */
function iconScript(filePath) {
  return '$ErrorActionPreference=\'SilentlyContinue\'; try { '
    + `Add-Type -AssemblyName System.Drawing; `
    + `$f=Get-Item -LiteralPath ${psQuote(filePath)} -ErrorAction Stop; `
    + '$ic=[System.Drawing.Icon]::ExtractAssociatedIcon($f.FullName); '
    + 'if(-not $ic){ exit 0 }; '
    + '$src=$ic.ToBitmap(); '
    + '$bmp=New-Object System.Drawing.Bitmap ' + ICON_SIZE + ',' + ICON_SIZE + '; '
    + '$g=[System.Drawing.Graphics]::FromImage($bmp); '
    + '$g.InterpolationMode=[System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic; '
    + '$g.DrawImage($src,0,0,' + ICON_SIZE + ',' + ICON_SIZE + '); '
    + '$g.Dispose(); $src.Dispose(); $ic.Dispose(); '
    + '$ms=New-Object System.IO.MemoryStream; '
    + '$bmp.Save($ms,[System.Drawing.Imaging.ImageFormat]::Png); '
    + '$bmp.Dispose(); '
    + `$bytes=$ms.ToArray(); $ms.Dispose(); `
    + `if($bytes.Length -gt ${MAX_ICON_BYTES}){ exit 0 }; `
    + '[Convert]::ToBase64String($bytes) '
    + '} catch { exit 0 }';
}

/**
 * Base64 → 受控 PNG data URL：校验签名与体积，非法数据一律回落空串。
 * @param {string} raw PowerShell 输出的 Base64
 * @returns {string} 可直接用于 <img src> 的 data URL，失败为空串
 */
function cleanIcon(raw) {
  const value = String(raw == null ? '' : raw).trim().replace(/\s+/g, '');
  if (!value || value.length > Math.ceil(MAX_ICON_BYTES * 4 / 3) + 8) return '';
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return '';
  const bytes = Buffer.from(value, 'base64');
  if (!bytes.length || bytes.length > MAX_ICON_BYTES) return '';
  if (!bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) return '';
  return `data:image/png;base64,${bytes.toString('base64')}`;
}

/** 默认命令执行器：spawn + 收集 stdout，带超时，永不 reject。 */
function defaultRun(command, args, timeoutMs = RUN_TIMEOUT_MS) {
  return new Promise((resolve) => {
    let child;
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    try {
      child = spawn(command, args, { windowsHide: true, shell: false });
    } catch (error) {
      finish({ code: -1, stdout: '', stderr: String(error && error.message || error) });
      return;
    }
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* 进程可能已退出 */ }
      finish({ code: -1, stdout, stderr: '读取版本信息超时' });
    }, timeoutMs);
    child.stdout && child.stdout.on('data', (chunk) => { stdout += String(chunk); });
    child.stderr && child.stderr.on('data', (chunk) => { stderr += String(chunk); });
    child.on('error', (error) => {
      clearTimeout(timer);
      finish({ code: -1, stdout, stderr: String(error && error.message || error) });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      finish({ code: Number.isInteger(code) ? code : -1, stdout, stderr });
    });
  });
}

/**
 * @param {{run?:function,path?:object,platform?:string}} [deps] 注入项
 */
function createExeInfoService(deps = {}) {
  const run = typeof deps.run === 'function' ? deps.run : defaultRun;
  const path = deps.path && typeof deps.path.basename === 'function' ? deps.path : nodePath;
  const platform = typeof deps.platform === 'string' ? deps.platform : process.platform;

  /**
   * 读取 exe 的显示名（失败或非 Windows 一律回落文件名）。
   * @param {string} filePath exe 绝对路径
   * @returns {Promise<string>}
   */
  async function displayName(filePath) {
    const target = String(filePath || '');
    const fallback = cleanName(path.basename(target, '.exe')) || '快捷方式';
    if (platform !== 'win32' || !/\.exe$/i.test(target)) return fallback;
    let result;
    try {
      result = await run('powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', displayNameScript(target)], RUN_TIMEOUT_MS);
    } catch {
      return fallback;
    }
    if (!result || result.code !== 0) return fallback;
    const raw = String(result.stdout || '').trim();
    if (!raw) return fallback;
    let info = null;
    try {
      info = JSON.parse(Buffer.from(raw, 'base64').toString('utf8'));
    } catch {
      // 兼容直接返回纯 JSON 的注入桩。
      try { info = JSON.parse(raw); } catch { info = null; }
    }
    if (!info || typeof info !== 'object') return fallback;
    return pickDisplayName(info, fallback);
  }

  /**
   * 提取 exe 的真实图标（失败 / 非 Windows / 非 .exe 一律返回空串，绝不阻断添加流程）。
   * @param {string} filePath exe 绝对路径
   * @returns {Promise<string>} 受控 PNG data URL
   */
  async function icon(filePath) {
    const target = String(filePath || '');
    if (platform !== 'win32' || !/\.exe$/i.test(target)) return '';
    if (typeof path.isAbsolute === 'function' && !path.isAbsolute(target)) return '';
    let result;
    try {
      result = await run('powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', iconScript(target)], RUN_TIMEOUT_MS);
    } catch {
      return '';
    }
    if (!result || result.code !== 0) return '';
    return cleanIcon(result.stdout);
  }

  return { displayName, icon };
}

module.exports = {
  createExeInfoService,
  displayNameScript,
  iconScript,
  cleanName,
  cleanIcon,
  pickDisplayName,
  psQuote,
  MAX_NAME_LENGTH,
  MAX_ICON_BYTES,
  ICON_SIZE
};
