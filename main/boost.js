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
const path = require('node:path');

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
 * v3.8.1 进程管理窗的「不可操作」名单：只含真正不能碰的系统关键进程与本项目自身。
 *
 * 与上面 clean 的保守名单不同：进程管理窗是用户主动逐个点「结束」的任务管理器，
 * 微信 / 浏览器 / 普通应用归用户决定，不再一律禁掉；但系统内核、登录、安全软件
 * 与 Buddy 自身仍然硬性禁止，避免因误点导致系统或应用崩溃。
 */
const SYSTEM_CRITICAL_NAMES = Object.freeze(new Set([
  'system', 'system idle process', 'registry', 'smss', 'csrss', 'wininit', 'winlogon',
  'services', 'lsass', 'svchost', 'explorer', 'dwm', 'fontdrvhost', 'audiodg', 'ctfmon',
  'sihost', 'runtimebroker', 'shellexperiencehost', 'startmenuexperiencehost',
  'textinputhost', 'lockapp', 'applicationframehost', 'searchindexer', 'searchapp',
  'searchhost', 'spoolsv', 'winmgmt', 'wudfhost', 'wlanext', 'conhost', 'dllhost',
  'taskkill', 'powershell', 'pwsh', 'cmd',
  'msmpeng', 'msascui', 'nissrv', 'mssense', 'securityhealthservice',
  'securityhealthsystray', 'defendernotifications',
  'workbuddy', 'workbuddy desktop pet', 'buddy-desktop-pet', 'buddy'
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
 * 进程管理窗用：判断一项是否「不可操作」（系统关键 / 自身 / 路径不可读）。
 * 普通应用即使有窗口也允许用户主动结束——这是任务管理器的正常行为，
 * 结束前界面会做二次确认。
 * @param {object} proc 进程快照项
 * @param {number} selfPid 主进程 pid
 * @param {string} selfName 主进程可执行文件名
 * @returns {boolean}
 */
function isSystemProcess(proc, selfPid = 0, selfName = '') {
  const pid = Number(proc && proc.Id);
  const name = normalizeName(proc && proc.ProcessName);
  const exePath = String((proc && proc.Path) || '').trim();
  if (!name) return true;
  if (Number.isInteger(selfPid) && selfPid > 0 && pid === selfPid) return true;
  if (selfName && name === normalizeName(selfName)) return true;
  if (SYSTEM_CRITICAL_NAMES.has(name)) return true;
  // 宿主 WorkBuddy 的所有子进程（WorkBuddy-app / WorkBuddy-xxx）一律保护，
  // 否则用户在列表里连点两次「结束」会直接关掉当前 WorkBuddy 会话。
  if (name.startsWith('workbuddy')) return true;
  if (!exePath || isWindowsPath(exePath)) return true;
  return false;
}

/**
 * 全量进程快照脚本（v3.8.1）：返回内存总量/可用量 + 全部进程。
 *
 * 用 Base64 包一层是为了绕开 PowerShell 5.1 的控制台编码——
 * 含中文路径的 JSON 经 GBK 输出会乱码，Node 解 base64 后按 UTF-8 解析则完全无损。
 * @param {number} selfPid 主进程 pid
 * @returns {string}
 */
function allSnapshotScript(selfPid) {
  const pid = Number.isInteger(selfPid) && selfPid > 0 ? selfPid : 0;
  return "$ErrorActionPreference='SilentlyContinue'; "
    + "$os=Get-CimInstance Win32_OperatingSystem; "
    + '$json=[pscustomobject]@{ '
    + 'totalMb=[math]::Round($os.TotalVisibleMemorySize/1024); '
    + 'freeMb=[math]::Round($os.FreePhysicalMemory/1024); '
    + 'procs=@(Get-Process | Where-Object { $_.Id -ne ' + pid + ' } | '
    + 'Select-Object Id,ProcessName,MainWindowHandle,Path,WorkingSet64) '
    + '} | ConvertTo-Json -Compress -Depth 4; '
    + '[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($json))';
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
  const selfName = typeof deps.selfName === 'string' && deps.selfName
    ? deps.selfName
    : (process.execPath ? path.basename(process.execPath) : '');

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

  /**
   * v3.8.1：全量进程列表 + 系统内存占用（只读，绝不结束任何进程）。
   * @returns {Promise<{totalMb:number,freeMb:number,usedPct:number,processCount:number,
   *   processes:Array<{pid:number,name:string,mb:number,system:boolean,window:boolean}>,at:number}>}
   */
  async function list() {
    ensureWindows();
    const result = await run('powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', allSnapshotScript(selfPid)]);
    const raw = String((result && result.stdout) || '').trim();
    if (!raw) {
      const error = new Error('读取进程列表失败');
      error.code = 'E_SNAPSHOT';
      throw error;
    }
    let parsed = null;
    try {
      // PowerShell 5.1 中文输出会乱码，脚本用 Base64 保证无损；兼容纯 JSON 桩。
      parsed = JSON.parse(Buffer.from(raw, 'base64').toString('utf8'));
    } catch {
      try { parsed = JSON.parse(raw); } catch {
        const error = new Error('进程列表解析失败');
        error.code = 'E_SNAPSHOT';
        throw error;
      }
    }
    const procs = asProcessArray(parsed && parsed.procs);
    const totalMb = Math.max(0, Math.round(Number(parsed && parsed.totalMb) || 0));
    const freeMb = Math.max(0, Math.round(Number(parsed && parsed.freeMb) || 0));
    const processes = [];
    for (const proc of procs) {
      const pid = Number(proc && proc.Id);
      const name = String((proc && proc.ProcessName) || '').trim();
      if (!Number.isInteger(pid) || pid <= 0 || !name) continue;
      const bytes = Number(proc.WorkingSet64);
      processes.push({
        pid,
        name,
        mb: Number.isFinite(bytes) && bytes > 0 ? Math.round(bytes / 1048576) : 0,
        system: isSystemProcess(proc, selfPid, selfName),
        window: Number(proc.MainWindowHandle || 0) !== 0
      });
    }
    // 占用高的在前；同名进程按 pid 稳定排序。
    processes.sort((a, b) => b.mb - a.mb || a.pid - b.pid);
    return {
      totalMb,
      freeMb,
      usedMb: Math.max(0, totalMb - freeMb),
      usedPct: totalMb > 0 ? Math.max(0, Math.min(100, Math.round((totalMb - freeMb) / totalMb * 100))) : 0,
      processCount: processes.length,
      processes,
      at: now()
    };
  }

  /**
   * v3.8.1：结束单个进程。必须重新快照校验 pid 仍存在且未被归入「系统」，
   * 防止旧列表里的 pid 被系统复用后误杀别的进程；不使用 /T 递归。
   */
  async function kill(pid) {
    ensureWindows();
    const target = Number(pid);
    if (!Number.isInteger(target) || target <= 0) {
      const error = new Error('无效的进程号');
      error.code = 'E_INVALID_ARG';
      throw error;
    }
    const snap = await list();
    const item = snap.processes.find((proc) => proc.pid === target);
    if (!item) {
      const error = new Error('进程已退出，请刷新列表');
      error.code = 'E_NOT_FOUND';
      throw error;
    }
    if (item.system) {
      const error = new Error('系统关键进程不能结束');
      error.code = 'E_PROTECTED';
      throw error;
    }
    const result = await run('taskkill.exe', ['/PID', String(target), '/F']);
    const ok = Boolean(result && result.code === 0);
    return {
      pid: target,
      name: item.name,
      ok,
      reason: ok ? '' : (String((result && result.stderr) || '').trim().slice(0, 160) || '结束失败'),
      at: now()
    };
  }

  return {
    preview, clean, list, kill,
    planCleanup, isProtectedName, isSystemProcess,
    PROTECTED_NAMES, SYSTEM_CRITICAL_NAMES, MAX_KILLS
  };
}

module.exports = {
  createBoostService,
  normalizeName,
  isProtectedName,
  isWindowsPath,
  asProcessArray,
  planCleanup,
  snapshotScript,
  allSnapshotScript,
  isInstalledAppPath,
  isSystemProcess,
  PROTECTED_NAMES,
  PROTECTED_PREFIXES,
  PROTECTED_PATH_PARTS,
  SYSTEM_CRITICAL_NAMES,
  MAX_KILLS
};
