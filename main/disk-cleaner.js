'use strict';

/**
 * 磁盘清理助手 —— 主进程只读扫描 + 用户显式触发的永久删除 / 回收站清理。
 *
 * 安全纪律：
 *  1. 所有扫描 / 统计 / 识别只读文件系统；
 *  2. 永久删除必须 ack + 输入「永久删除」，清空回收站必须输入「清空回收站」；
 *  3. 根目录护栏 classifySafety() 拦截系统关键根、浅层目录与未知条目；
 *  4. 单次≤10，逐项安全分级，失败逐项回报；
 *  5. 不提供后台自动删除，全部由用户在窗口内显式确认后触发。
 *
 * 全部文件系统 / 命令执行依赖可注入（fs / stat / run / now），便于 node:test 零真实磁盘。
 */

const path = require('node:path');

/** 扫描上限：限深 / 限量 / 限时。 */
const MAX_SCAN_DEPTH = 3;
const MAX_SCAN_ITEMS = 20000;
const SCAN_TIME_MS = 8000;
/** 单次回收站删除上限。 */
const MAX_RECYCLE_BATCH = 10;

/** 安全分级 → 是否可删除。 */
const REMOVABLE = Object.freeze({
  system: false,
  appdata: false,
  unknown: false,
  cache: true,
  download: true,
  temp: true,
  build: true,
  user: true
});

/** 根目录 / 系统关键路径禁止清单（小写 basename 精确匹配）。 */
const HARD_DENY_NAMES = Object.freeze([
  'windows', 'program files', 'program files (x86)', 'programdata',
  'users', '用户', 'appdata', 'system volume information', '$recycle.bin',
  '$windows.~bt', '$windows.~ws', 'boot', 'efi', 'recovery',
  'documents and settings', 'perflogs', 'inetpub'
]);

/** 绝对路径中任一段出现即硬拦的系统目录（出现在任意层级都禁止清理）。 */
const ABSOLUTE_DENY_SEGMENTS = Object.freeze([
  'windows', 'program files', 'program files (x86)', 'programdata',
  'system volume information', '$recycle.bin', '$windows.~bt', '$windows.~ws',
  'boot', 'efi', 'recovery', 'documents and settings', 'perflogs', 'inetpub'
]);

/**
 * 智能说明规则库：纯数据，按优先级顺序匹配；未命中回落 unknown。
 * trust: 'known' 识别到 / 'guess' 推测 / 'unknown' 未知。
 * removable 仅作建议，最终由 classifySafety + 用户确认决定。
 */
const RULES = Object.freeze([
  Object.freeze({ re: /^(windows|system volume information|\$recycle\.bin|\$windows\.~bt|\$windows\.~ws|boot|efi|recovery)$/i, trust: 'known', removable: false, kind: 'system', desc: 'Windows 系统关键目录。删除会导致系统无法启动或功能异常，严禁清理。' }),
  Object.freeze({ re: /^program files( \(x86\))?$/i, trust: 'known', removable: false, kind: 'system', desc: '已安装程序的目录。要卸载软件请用「设置 → 应用」或软件自带卸载器，直接删除会残留注册表与依赖。' }),
  Object.freeze({ re: /^programdata$/i, trust: 'known', removable: false, kind: 'system', desc: '程序的全局配置与数据目录。删除会破坏已安装软件，请勿手动清理。' }),
  Object.freeze({ re: /^appdata$/i, trust: 'known', removable: false, kind: 'appdata', desc: '应用数据目录（含配置、缓存、聊天记录等）。删除会丢失软件数据，建议用软件内的清理功能。' }),
  Object.freeze({ re: /(^|[\\/])wechat files$|(^|[\\/])聊天记录$|^微信/i, trust: 'known', removable: false, kind: 'appdata', desc: '微信 / 聊天软件数据，包含聊天记录与接收的文件。删除不可恢复，请用应用内「存储空间管理」。' }),
  Object.freeze({ re: /node_modules$/i, trust: 'known', removable: true, kind: 'build', desc: '前端项目的依赖包（npm / yarn 安装）。删除后对项目执行 npm install 即可恢复；注意先关闭相关开发工具。' }),
  Object.freeze({ re: /(^|[\\/])(cache|cachestorage|code cache|gpucache)$/i, trust: 'known', removable: true, kind: 'cache', desc: '浏览器 / 应用的缓存目录。删除安全，但首次访问网站或应用会重新下载、稍微变慢，不影响账号与登录。' }),
  Object.freeze({ re: /^temp$|\.tmp$|^~?\$|~(?!\$)/i, trust: 'guess', removable: true, kind: 'temp', desc: '临时文件。通常可清理，但若是程序正在使用中的文件会删除失败；失败可跳过，不影响系统。' }),
  Object.freeze({ re: /^(downloads?|下载)$/i, trust: 'known', removable: true, kind: 'download', desc: '下载文件夹，存放从网上下载的安装包、压缩包与资料。清理前请确认里面的文件已不再需要。' }),
  Object.freeze({ re: /\.git$|\.svn$|\.hg$/i, trust: 'known', removable: false, kind: 'user', desc: '版本控制仓库元数据（Git / SVN），含完整提交历史。删除后无法恢复历史记录，除非有远端仓库。' }),
  Object.freeze({ re: /(^|[\\/])(dist|build|target|out)$/i, trust: 'guess', removable: true, kind: 'build', desc: '构建产物目录（编译 / 打包输出）。通常由源码重新生成，删除前确认不是唯一产物。' }),
  Object.freeze({ re: /\.(log|dmp|etl)$/i, trust: 'guess', removable: true, kind: 'temp', desc: '日志 / 崩溃转储文件。删除一般不影响功能，但排查问题时需要它们。' })
]);

/** 未知条目统一说明——不臆测、给出可操作建议。 */
const UNKNOWN_DESC = '未能识别此文件/文件夹的用途。建议搜索该名称，或在资源管理器中打开查看内容后再决定；本工具不会替你判断未知条目。';

/** 格式化字节为可读文本。 */
function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 0) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i += 1; }
  // 整数不带小数点（2 KB），非整数保留 1 位（3.5 MB）。
  const text = Number.isInteger(v) ? String(v) : v.toFixed(1);
  return `${text} ${units[i]}`;
}

/** 规范化路径分隔符与大小写，便于比较。 */
function norm(p) {
  return String(p || '').replace(/\//g, '\\').toLowerCase();
}

/** 取 basename（兼容 / 与 \）。 */
function baseName(p) {
  const s = String(p || '').replace(/[\\/]+$/, '');
  const parts = s.split(/[\\/]/);
  return parts[parts.length - 1] || s;
}

/** 相对盘符的深度（X:\a\b → 2）。 */
function depthFromRoot(p) {
  const s = String(p || '').replace(/\//g, '\\');
  const parts = s.split('\\').filter(Boolean);
  // 去掉盘符段（如 C:）
  return Math.max(0, parts.length - 1);
}

/**
 * 智能说明：按规则库匹配 name/path。
 * @returns {{desc:string, trust:'known'|'guess'|'unknown', removable:boolean, kind:string}}
 */
function describeItem(name, itemPath) {
  const nm = String(name || '') || baseName(itemPath);
  const pathNorm = norm(itemPath);
  for (const rule of RULES) {
    // 规则要么命中名称（含 ^...$ 锚定的 basename 规则），要么命中规范化后的完整路径
    // （含 (^|[\\/])cache$ 这类路径片段规则）。
    if (rule.re.test(nm) || rule.re.test(pathNorm)) {
      return { desc: rule.desc, trust: rule.trust, removable: rule.removable, kind: rule.kind };
    }
  }
  return { desc: UNKNOWN_DESC, trust: 'unknown', removable: false, kind: 'unknown' };
}

/**
 * 安全分级：根目录护栏 + 知识库分级。
 * @returns {{level: keyof REMOVABLE, hardDeny: boolean, reason: string}}
 */
function classifySafety(itemPath) {
  const p = String(itemPath || '');
  const name = baseName(p);
  const lower = name.toLowerCase();
  // 盘符根 X:\ 或 X: → 硬拦
  if (/^[a-zA-Z]:\\?$/.test(p.trim()) || /^[a-zA-Z]:$/.test(name)) {
    return { level: 'system', hardDeny: true, reason: '盘符根目录禁止清理。' };
  }
  // 浅层目录（深度 < 3）硬拦：避免误删用户一级目录。
  if (depthFromRoot(p) < 3) {
    return { level: 'system', hardDeny: true, reason: '目录层级过浅，属于用户 / 系统顶层，禁止清理。' };
  }
  // 路径任意段命中系统关键目录 → 硬拦（防止 C:\Windows\x\y 这类绕过）。
  const segments = norm(p).split('\\').filter(Boolean);
  for (const seg of segments) {
    const s = seg.replace(/:$/, '');
    if (ABSOLUTE_DENY_SEGMENTS.includes(s)) {
      return { level: 'system', hardDeny: true, reason: `路径含系统关键目录「${s}」，禁止清理。` };
    }
    if (s === 'appdata') {
      return { level: 'appdata', hardDeny: true, reason: '路径位于 AppData 应用数据目录，禁止清理。' };
    }
  }
  if (HARD_DENY_NAMES.includes(lower)) {
    return { level: 'system', hardDeny: true, reason: `系统关键目录「${name}」禁止清理。` };
  }
  const info = describeItem(name, p);
  const level = info.kind in REMOVABLE ? info.kind : 'unknown';
  return {
    level,
    hardDeny: !REMOVABLE[level],
    reason: info.desc
  };
}

/**
 * 创建磁盘清理服务。
 * @param {{fs?:object, run?:function, now?:function}} [deps] 注入项
 */
function createDiskCleanerService(deps = {}) {
  const fs = deps.fs || require('node:fs');
  const fsp = fs.promises || require('node:fs').promises;
  const run = typeof deps.run === 'function' ? deps.run : null;
  const now = typeof deps.now === 'function' ? deps.now : () => Date.now();

  /** 递归统计目录体积（限深 / 限量 / 限时），只读。 */
  async function dirSize(dir, opts = {}) {
    const maxDepth = Number.isFinite(opts.maxDepth) ? opts.maxDepth : MAX_SCAN_DEPTH;
    const deadline = now() + SCAN_TIME_MS;
    let count = 0;
    let timedOut = false;
    async function walk(cur, depth) {
      if (timedOut || depth > maxDepth || count >= MAX_SCAN_ITEMS) return 0;
      if (now() > deadline) { timedOut = true; return 0; }
      let entries;
      try { entries = await fsp.readdir(cur, { withFileTypes: true }); } catch { return 0; }
      let total = 0;
      for (const e of entries) {
        if (timedOut || count >= MAX_SCAN_ITEMS) { timedOut = true; break; }
        count += 1;
        const full = path.join(cur, e.name);
        try {
          if (e.isSymbolicLink()) continue; // 跳过符号链接，避免循环 / 越界
          if (e.isDirectory()) total += await walk(full, depth + 1);
          else {
            const st = await fsp.stat(full);
            total += Number(st.size) || 0;
          }
        } catch { /* 单个条目不可读则跳过，不影响整体 */ }
      }
      return total;
    }
    const bytes = await walk(dir, 0);
    return { bytes, count, partial: timedOut || count >= MAX_SCAN_ITEMS };
  }

  /** 枚举逻辑磁盘：Windows 用 wmic / PowerShell，注入 run 便于测试。 */
  async function listDrives() {
    // 注入 run 时返回结构化文本；真实环境用 PowerShell 输出 CSV。
    const command = "Get-CimInstance Win32_LogicalDisk | Select-Object DeviceID,VolumeName,Size,FreeSpace | ConvertTo-Csv -NoTypeInformation";
    let text;
    if (run) {
      text = await run(command);
    } else {
      const { execFile } = require('node:child_process');
      text = await new Promise((resolve) => {
        execFile('powershell', ['-NoProfile', '-Command', command], { timeout: 10000 }, (err, stdout) => resolve(stdout || ''));
      });
    }
    const lines = String(text || '').split(/\r?\n/).filter(Boolean);
    const drives = [];
    for (let i = 1; i < lines.length; i += 1) {
      const cols = lines[i].split(',').map((c) => c.replace(/^"|"$/g, '').trim());
      if (!/^[a-zA-Z]:$/.test(cols[0] || '')) continue;
      const total = Number(cols[2]) || 0;
      const free = Number(cols[3]) || 0;
      drives.push({
        letter: cols[0].toUpperCase(),
        label: cols[1] || '',
        total,
        free,
        used: Math.max(0, total - free),
        usedPct: total ? Math.round(((total - free) / total) * 100) : 0
      });
    }
    return { drives };
  }

  /** 只读浏览目录：列出子项 + 体积 + 修改时间 + 智能说明。 */
  async function browse(itemPath, opts = {}) {
    const target = String(itemPath || '').trim();
    if (!target) throw Object.assign(new Error('缺少路径'), { code: 'E_INVALID_ARG' });
    const entries = await fsp.readdir(target, { withFileTypes: true });
    const items = [];
    let count = 0;
    for (const e of entries) {
      if (count >= MAX_SCAN_ITEMS) break;
      count += 1;
      const full = path.join(target, e.name);
      const isDir = e.isDirectory();
      let size = 0;
      let mtime = 0;
      try {
        const st = await fsp.stat(full);
        size = isDir ? (await dirSize(full, { maxDepth: 1 })).bytes : (Number(st.size) || 0);
        mtime = Number(st.mtimeMs) || 0;
      } catch { /* 不可读跳过统计，仍显示条目 */ }
      const desc = describeItem(e.name, full);
      items.push({
        name: e.name,
        path: full,
        isDir,
        size,
        sizeText: formatBytes(size),
        mtime,
        desc: desc.desc,
        trust: desc.trust,
        removableSuggestion: desc.removable,
        safety: classifySafety(full)
      });
    }
    items.sort((a, b) => b.size - a.size);
    return {
      path: target,
      parent: path.dirname(target),
      items,
      partial: count >= MAX_SCAN_ITEMS
    };
  }

  /** 扫描已安装应用：常见安装位置下的一级目录（只读）。 */
  async function detectInstalledApps(drive) {
    const roots = [];
    const d = String(drive || 'C:').toUpperCase().replace(/\\$/, '');
    roots.push(path.join(`${d}\\`, 'Program Files'));
    roots.push(path.join(`${d}\\`, 'Program Files (x86)'));
    const local = process.env.LOCALAPPDATA;
    if (local) roots.push(path.join(local, 'Programs'));
    const apps = [];
    const seen = new Set();
    for (const root of roots) {
      let entries;
      try { entries = await fsp.readdir(root, { withFileTypes: true }); } catch { continue; }
      for (const e of entries) {
        if (!e.isDirectory()) continue;
        const full = path.join(root, e.name);
        if (seen.has(full.toLowerCase())) continue;
        seen.add(full.toLowerCase());
        const sz = await dirSize(full, { maxDepth: 2 });
        const desc = describeItem(e.name, full);
        apps.push({
          name: e.name,
          path: full,
          size: sz.bytes,
          sizeText: formatBytes(sz.bytes),
          desc: desc.desc,
          trust: desc.trust,
          removable: false // 应用必须走正规卸载
        });
      }
    }
    apps.sort((a, b) => b.size - a.size);
    return { apps };
  }

  /** 大文件夹 / 大文件榜：扫描 root 下一级并按体积降序 Top N。 */
  async function findLargeItems(root, opts = {}) {
    const limit = Number.isFinite(opts.limit) ? Math.max(1, Math.min(100, opts.limit)) : 20;
    const target = String(root || '').trim();
    if (!target) throw Object.assign(new Error('缺少路径'), { code: 'E_INVALID_ARG' });
    let entries;
    try { entries = await fsp.readdir(target, { withFileTypes: true }); } catch { return { items: [], partial: false }; }
    const items = [];
    let partial = false;
    for (const e of entries) {
      if (e.isSymbolicLink()) continue;
      const full = path.join(target, e.name);
      let size = 0;
      let p = false;
      try {
        if (e.isDirectory()) { const r = await dirSize(full, { maxDepth: 2 }); size = r.bytes; p = r.partial; }
        else { const st = await fsp.stat(full); size = Number(st.size) || 0; }
      } catch { /* 跳过 */ }
      if (p) partial = true;
      const desc = describeItem(e.name, full);
      items.push({
        name: e.name, path: full, isDir: e.isDirectory(), size,
        sizeText: formatBytes(size), desc: desc.desc, trust: desc.trust,
        removableSuggestion: desc.removable, safety: classifySafety(full)
      });
    }
    items.sort((a, b) => b.size - a.size);
    return { items: items.slice(0, limit), partial };
  }

  /**
   * 移入回收站：唯一删除入口，受最严格约束。
   * @param {{paths?:string[], ack?:boolean, recycle?:function}} payload
   */
  async function recycleItems(payload = {}) {
    const list = Array.isArray(payload.paths) ? payload.paths : [];
    if (payload.ack !== true) throw Object.assign(new Error('必须显式确认'), { code: 'E_NO_ACK' });
    if (list.length === 0) throw Object.assign(new Error('没有待清理项'), { code: 'E_INVALID_ARG' });
    if (list.length > MAX_RECYCLE_BATCH) {
      throw Object.assign(new Error(`单次最多清理 ${MAX_RECYCLE_BATCH} 项`), { code: 'E_TOO_MANY' });
    }
    const moved = [], rejected = [], failed = [];
    for (const raw of list) {
      const p = String(raw || '');
      const safety = classifySafety(p);
      if (safety.hardDeny) {
        rejected.push({ path: p, reason: safety.reason });
        continue;
      }
      try {
        if (typeof payload.recycle === 'function') await payload.recycle(p);
        else await sendToRecycleBin(p, run);
        moved.push({ path: p });
      } catch (err) {
        failed.push({ path: p, reason: String(err && err.message || err) });
      }
    }
    return { moved, rejected, failed };
  }

  /**
   * 永久删除：用户必须勾选确认并输入「永久删除」。不会移入回收站，不能撤销。
   * 仍复用路径护栏、未知条目拦截与单次≤10，失败逐项回报。
   */
  async function deletePermanently(payload = {}) {
    const list = Array.isArray(payload.paths) ? payload.paths : [];
    if (payload.ack !== true) throw Object.assign(new Error('必须显式确认'), { code: 'E_NO_ACK' });
    if (payload.confirmText !== '永久删除') throw Object.assign(new Error('请输入「永久删除」完成二次确认'), { code: 'E_NO_ACK' });
    if (list.length === 0) throw Object.assign(new Error('没有待清理项'), { code: 'E_INVALID_ARG' });
    if (list.length > MAX_RECYCLE_BATCH) throw Object.assign(new Error(`单次最多清理 ${MAX_RECYCLE_BATCH} 项`), { code: 'E_TOO_MANY' });
    const deleted = [], rejected = [], failed = [];
    for (const raw of list) {
      const p = String(raw || '');
      const safety = classifySafety(p);
      if (safety.hardDeny) { rejected.push({ path: p, reason: safety.reason }); continue; }
      try {
        if (typeof payload.remove === 'function') await payload.remove(p);
        else await fsp.rm(p, { recursive: true, force: false, maxRetries: 2, retryDelay: 120 });
        deleted.push({ path: p });
      } catch (err) {
        failed.push({ path: p, reason: String(err && err.message || err) });
      }
    }
    return { deleted, rejected, failed, permanent: true };
  }

  /** 一键清空 Windows 回收站：必须输入「清空回收站」，不提供后台自动执行。 */
  async function emptyRecycleBin(payload = {}) {
    if (payload.ack !== true) throw Object.assign(new Error('必须显式确认'), { code: 'E_NO_ACK' });
    if (payload.confirmText !== '清空回收站') throw Object.assign(new Error('请输入「清空回收站」完成二次确认'), { code: 'E_NO_ACK' });
    if (typeof payload.emptyRecycle === 'function') await payload.emptyRecycle();
    else {
      const command = 'Clear-RecycleBin -Force -ErrorAction Stop';
      if (run) await run(command);
      else {
        const { execFile } = require('node:child_process');
        await new Promise((resolve, reject) => {
          execFile('powershell', ['-NoProfile', '-NonInteractive', '-Command', command], { timeout: 30000 }, (err, stdout, stderr) => {
            if (err) reject(new Error(stderr || err.message)); else resolve(stdout);
          });
        });
      }
    }
    return { emptied: true, permanent: true };
  }

  return {
    MAX_SCAN_DEPTH, MAX_SCAN_ITEMS, MAX_RECYCLE_BATCH,
    RULES, REMOVABLE, HARD_DENY_NAMES,
    formatBytes, describeItem, classifySafety, depthFromRoot, baseName,
    listDrives, browse, detectInstalledApps, findLargeItems, recycleItems,
    deletePermanently, emptyRecycleBin, dirSize
  };
}

/** 真实环境：PowerShell 把路径移入回收站（可恢复），失败抛错。 */
async function sendToRecycleBin(target, runFn) {
  // 按类型选择 DeleteDirectory / DeleteFile，两者都带 SendToRecycleBin（可恢复）。
  let isDir = false;
  try { isDir = require('node:fs').statSync(target).isDirectory(); } catch { /* 交给 PowerShell 报错 */ }
  const method = isDir ? 'DeleteDirectory' : 'DeleteFile';
  const ps = `Add-Type -AssemblyName Microsoft.VisualBasic; ` +
    `[Microsoft.VisualBasic.FileIO.FileSystem]::${method}(${JSON.stringify(target)},` +
    `'OnlyErrorDialogs','SendToRecycleBin')`;
  let out;
  if (runFn) out = await runFn(ps);
  else {
    const { execFile } = require('node:child_process');
    out = await new Promise((resolve, reject) => {
      execFile('powershell', ['-NoProfile', '-Command', ps], { timeout: 15000 }, (err, stdout, stderr) => {
        if (err) reject(new Error(stderr || err.message)); else resolve(stdout);
      });
    });
  }
  // DeleteFile 对目录会失败，尝试 DeleteDirectory。
  if (out && /cannot|not found|不存在|失败/i.test(String(out))) throw new Error(String(out));
  return out;
}

module.exports = {
  createDiskCleanerService,
  formatBytes,
  describeItem,
  classifySafety,
  depthFromRoot,
  baseName,
  RULES,
  REMOVABLE,
  HARD_DENY_NAMES,
  MAX_RECYCLE_BATCH,
  UNKNOWN_DESC
};
