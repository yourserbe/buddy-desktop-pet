'use strict';

/**
 * v3.8.0 加速悬浮球的后台进程清理服务。
 *
 * 安全边界（必须严格遵守）：
 *  1. 只处理 Windows：读进程用 PowerShell，结束进程用系统自带 taskkill；
 *  2. 只读快照：先取一次进程列表，绝不边枚举边杀；
 *  3. 多重跳过：系统关键进程名 / 常见应用名与厂商目录 / 有可见窗口 /
 *     Windows 与已安装软件目录 / 路径不可读（无 Path 就不知道它是什么，一律不动）；
 *  4. 不杀自己：主进程 pid 与全部同名进程都在保护名单内；
 *  5. 单次上限：最多结束 MAX_KILLS 个，避免一次误伤一大片；
 *  6. 不递归：taskkill 不带 /T，只结束目标进程本身，不牵连其子进程；
 *  7. 全依赖可注入：platform / run / now 均可替换，单测不碰真实进程。
 */

const { spawn } = require('node:child_process');

/** 单次最多结束的进程数。 */
const MAX_KILLS = 20;
/** 进程名归一化：去扩展名、去首尾空白。 */
function normalizeName(name) {
  return String(name || '').trim().toLowerCase().replace(/\.exe$/i, '');
}

/**
 * 保护名单：系统关键进程、浏览器、常见开发工具与本项目自身。
 * 浏览器的多进程架构里大量后台渲染进程没有窗口，误杀会导致用户丢页面，必须保护。
 */
const PROTECTED_NAMES = Object.freeze(new Set([
  // Windows 内核 / 会话 / 登录 / 服务
  'system', 'system idle process', 'registry', 'smss', 'csrss', 'wininit', 'winlogon',
  'services', 'lsass', 'svchost', 'explorer', 'dwm', 'fontdrvhost', 'audiodg', 'ctfmon',
  'sihost', 'runtimebroker', 'shellexperiencehost', 'startmenuexperiencehost',
  'textinputhost', 'lockapp', 'applicationframehost', 'searchindexer', 'searchapp',
  'searchhost', 'spoolsv', 'winmgmt', 'wudfhost', 'wlanext', 'conhost', 'taskmgr',
  'tasklist', 'taskkill', 'powershell', 'pwsh', 'cmd', 'dllhost', 'winlogon',
  // 安全软件 / 输入 / 云同步
  'msmpeng', 'msascui', 'nissrv', 'mssense', 'securityhealthservice', 'securityhealthsystray',
  'defendernotifications', 'onedrive', 'dropbox', 'clouddrive', 'sogouinput', 'chinesesimple',
  // 浏览器（后台渲染进程无窗口，杀掉会丢标签页 / 下载）
  'chrome', 'msedge', 'firefox', 'opera', 'brave', 'chromium', 'iexplore', 'webkit',
  // 开发工具与本项目
  'node', 'npm', 'npx', 'git', 'code', 'devenv', 'electron', 'buddy',
  'workbuddy', 'workbuddy desktop pet', 'buddy-desktop-pet'
]));

/**
 * 常见应用名前缀保护：宁可少清，绝不误杀正在使用的软件。
 * 微信 / 抖音 / 浏览器 / 办公 / 游戏平台等进程常驻后台且没有窗口，
 * 结束它们会丢消息、丢页面或中断同步，必须整体跳过。
 */
const PROTECTED_PREFIXES = Object.freeze([
  'workbuddy', 'buddy', 'wechat', 'weixin', 'wx', 'qq', 'tim', 'douyin', 'bytedance',
  'msedge', 'chrome', 'chromium', 'firefox', 'brave', 'opera', 'webkit',
  'onedrive', 'dropbox', 'desktopassistant', 'lenovo', 'nv', 'nvidia', 'msi',
  'wps', 'kingsoft', 'dingtalk', 'feishu', 'lark', 'zoom', 'slack', 'discord',
  'steam', 'epic', 'origin', 'battle', 'riot', 'miho', 'spotify', 'itunes',
  'adobe', 'autodesk', 'java', 'python', 'node', 'electron', 'docker', 'vmware',
  'virtualbox', 'sogou', 'baidu', 'microsoft', 'office', 'git', 'code', 'crashpad'
]);

/**
 * 厂商目录保护：进程名可能是 crashpad_handler 这类通用组件，
 * 但从路径能看出属于哪个正在使用的软件，同样一律跳过。
 */
const PROTECTED_PATH_PARTS = Object.freeze([
  '\\tencent\\', '\\weixin\\', '\\wechat\\', '\\bytedance\\', '\\workbuddy\\',
  '\\microsoft\\', '\\nvidia corporation\\', '\\lenovo\\', '\\adobe\\',
  '\\kingsoft\\', '\\alibaba\\', '\\baidu\\', '\\sogou\\'
]);

/** 判断进程名是否在保护名单（精确名或常见应用前缀）。 */
function isProtectedName(name) {
  const normalized = normalizeName(name);
  if (!normalized) return false;
  if (PROTECTED_NAMES.has(normalized)) return true;
  return PROTECTED_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

/**
 * 路径是否位于 Windows 目录（含 System32 / SysWOW64）。
 * @param {string} path 可执行文件绝对路径
 * @returns {boolean}
 */
function isWindowsPath(filePath) {
  const p = String(filePath || '').trim();
  return /^[a-z]:\\windows\\/i.test(p);
}

/**
 * 路径是否位于已安装的软件目录（System / Program Files / ProgramData / 用户目录）。
 * 这些位置的进程几乎都是用户主动安装的软件，后台实例不可擅自结束。
 * 只清理「路径可读且不在这些目录」的残留进程，是刻意保守的选择。
 * @param {string} filePath 可执行文件绝对路径
 * @returns {boolean}
 */
function isInstalledAppPath(filePath) {
  const p = String(filePath || '').trim();
  if (/^[a-z]:\\(?:windows|program files(?: \(x86\))?|programdata|users)\\/i.test(p)) return true;
  const lower = p.toLowerCase();
  return PROTECTED_PATH_PARTS.some((part) => lower.includes(part));
}

/**
 * 把 PowerShell 返回的进程快照归一化为数组。
 * PowerShell 只有一项时 ConvertTo-Json 产出对象而非数组，这里统一成数组。
 * @param {unknown} raw 解析后的 JSON
 * @returns {Array<object>}
 */
function asProcessArray(raw) {
  if (Array.isArray(raw)) return raw;
  if (raw && typeof raw === 'object') return [raw];
  return [];
}

/**
 * 生成只读进程快照的 PowerShell 脚本（pid 为整数，无命令注入面）。
 * @param {number} selfPid 主进程 pid
 * @returns {string}
 */
function snapshotScript(selfPid) {
  const pid = Number.isInteger(selfPid) && selfPid > 0 ? selfPid : 0;
  return "$ErrorActionPreference='SilentlyContinue'; "
    + `Get-Process | Where-Object { $_.Id -ne ${pid} } | `
    + 'Select-Object Id,ProcessName,MainWindowHandle,Path,WorkingSet64 | ConvertTo-Json -Compress -Depth 2';
}

/**
 * 根据快照制定清理计划（纯函数）。
 * @param {Array<object>} processes 进程快照
 * @param {object} [options] 选项
 * @param {number[]} [options.excludePids] 额外排除的 pid
 * @param {number} [options.maxKills] 单次上限
 * @returns {{candidates: Array<object>, skipped: object, candidatesMb: number}}
 */
function planCleanup(processes, options = {}) {
  const exclude = new Set((Array.isArray(options.excludePids) ? options.excludePids : [])
    .map(Number).filter((n) => Number.isInteger(n) && n > 0));
  const limit = Number.isInteger(options.maxKills) && options.maxKills > 0
    ? Math.min(options.maxKills, MAX_KILLS)
    : MAX_KILLS;
  const skipped = { protected: 0, window: 0, systemPath: 0, noPath: 0, invalid: 0 };
  const candidates = [];
  const seen = new Set();

  for (const proc of asProcessArray(processes)) {
    const pid = Number(proc && proc.Id);
    const name = normalizeName(proc && proc.ProcessName);
    if (!Number.isInteger(pid) || pid <= 0 || !name || seen.has(pid)) {
      skipped.invalid += 1;
      continue;
    }
    seen.add(pid);
    if (exclude.has(pid) || isProtectedName(name)) {
      skipped.protected += 1;
      continue;
    }
    if (Number(proc.MainWindowHandle || 0) !== 0) {
      skipped.window += 1;
      continue;
    }
    const exePath = String(proc.Path || '').trim();
    if (!exePath) {
      skipped.noPath += 1;
      continue;
    }
    if (isWindowsPath(exePath) || isInstalledAppPath(exePath)) {
      skipped.systemPath += 1;
      continue;
    }
    const bytes = Number(proc.WorkingSet64);
    candidates.push({
      pid,
      name: String(proc.ProcessName),
      path: exePath,
      mb: Number.isFinite(bytes) && bytes > 0 ? Math.round(bytes / 1048576) : 0
    });
  }

  // 优先清理占用内存大的，且硬性封顶。
  candidates.sort((a, b) => b.mb - a.mb || a.pid - b.pid);
  const chosen = candidates.slice(0, limit);
  return {
    candidates: chosen,
    skipped,
    candidatesMb: chosen.reduce((sum, item) => sum + item.mb, 0)
  };
}

/** 默认命令执行器：spawn + 收集输出，永不 reject。 */
function defaultRun(command, args, options = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, args, { windowsHide: true, shell: false, ...options });
    } catch (error) {
      resolve({ code: -1, stdout: '', stderr: String(error && error.message || error) });
      return;
    }
    let stdout = '';
    let stderr = '';
    child.stdout && child.stdout.on('data', (chunk) => { stdout += String(chunk); });
    child.stderr && child.stderr.on('data', (chunk) => { stderr += String(chunk); });
    child.on('error', (error) => {
      resolve({ code: -1, stdout, stderr: String(error && error.message || error) });
    });
    child.on('close', (code) => {
      resolve({ code: Number.isInteger(code) ? code : -1, stdout, stderr });
    });
  });
}

/**
 * 创建加速清理服务。
 * @param {{platform?: string, run?: function, now?: function, selfPid?: number}} [deps]
 */
function createBoostService(deps = {}) {
  const platform = typeof deps.platform === 'string' ? deps.platform : process.platform;
  const run = typeof deps.run === 'function' ? deps.run : defaultRun;
  const now = typeof deps.now === 'function' ? deps.now : () => Date.now();
  const selfPid = Number.isInteger(deps.selfPid) && deps.selfPid > 0 ? deps.selfPid : process.pid;

  function ensureWindows() {
    if (platform !== 'win32') {
      const error = new Error('后台进程清理仅支持 Windows');
      error.code = 'E_UNSUPPORTED';
      throw error;
    }
  }

  /** 只读快照：供界面显示「预计可清理 N 项」。 */
  async function preview(options = {}) {
    ensureWindows();
    const result = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', snapshotScript(selfPid)]);
    if (result && result.code !== 0 && !(result.stdout || '').trim()) {
      const error = new Error('读取进程列表失败，未执行任何清理');
      error.code = 'E_SNAPSHOT';
      throw error;
    }
    let parsed = null;
    try { parsed = JSON.parse((result && result.stdout || '').trim() || '[]'); } catch { parsed = []; }
    const plan = planCleanup(parsed, { excludePids: options.excludePids, maxKills: options.maxKills });
    return {
      scanned: asProcessArray(parsed).length,
      candidates: plan.candidates,
      count: plan.candidates.length,
      estimatedMb: plan.candidatesMb,
      skipped: plan.skipped,
      at: now()
    };
  }

  /** 清理：结束快照中筛出的后台进程，返回逐项结果。 */
  async function clean(options = {}) {
    const snap = await preview(options);
    const killed = [];
    const failed = [];
    for (const item of snap.candidates) {
      const result = await run('taskkill.exe', ['/PID', String(item.pid), '/F']);
      if (result && result.code === 0) killed.push(item);
      else failed.push({ ...item, reason: (result && result.stderr || '').trim().slice(0, 160) || '结束失败' });
    }
    return {
      scanned: snap.scanned,
      count: snap.candidates.length,
      killed,
      failed,
      killedMb: killed.reduce((sum, item) => sum + item.mb, 0),
      skipped: snap.skipped,
      at: snap.at
    };
  }

  return { preview, clean, planCleanup, isProtectedName, PROTECTED_NAMES, MAX_KILLS };
}

module.exports = {
  createBoostService,
  normalizeName,
  isProtectedName,
  isWindowsPath,
  asProcessArray,
  planCleanup,
  snapshotScript,
  isInstalledAppPath,
  PROTECTED_NAMES,
  PROTECTED_PREFIXES,
  PROTECTED_PATH_PARTS,
  MAX_KILLS
};
