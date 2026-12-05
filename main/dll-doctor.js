'use strict';

/**
 * DLL 医生 v3.7.0：真实运行库诊断 + 崩溃归因 + 官方一键修复。
 *
 * v3.7.0 之前的问题（本次修复）：
 *  1. TOOL_FILES 把 powershell.exe 当成 C:\Windows\System32\powershell.exe 检查，
 *     而真实路径是 System32\WindowsPowerShell\v1.0\powershell.exe —— 于是**每一台正常电脑**
 *     都会误报「核心组件异常 / 严重」，并劝用户去跑 30 分钟 DISM。
 *  2. 只查「文件在不在」，不查「版本对不对」，读不到注册表里真实安装的运行库。
 *  3. 完全不读事件日志，对「软件打不开」的真实原因视而不见。
 *  4. 报错 DLL 分析只按名字前缀猜，然后甩一个下载页链接。
 *
 * 安全边界（v3.7.0 收紧）：
 *  - 诊断全程本机只读；不联网、不上传任何信息。
 *  - 一键安装只允许 INSTALLERS 白名单中的微软官方地址，渲染层不能传 URL。
 *  - 下载完成后**强制校验 Authenticode 数字签名**，必须为 Valid 且签发者是 Microsoft 才允许执行。
 *  - 所有安装 / 修复都经 UAC 提权，且需渲染层二次确认。
 *  - 报告导出只写到用户在系统保存对话框里显式选择的位置。
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const https = require('node:https');
const { execFile } = require('node:child_process');

const { resolveImports } = require('./pe-imports');

/** 官方资料与安装包入口；URL 由主进程白名单校验，渲染层不能传任意地址。 */
const OFFICIAL_LINKS = Object.freeze({
  vcredist: Object.freeze({
    label: 'Microsoft Visual C++ 可再发行组件',
    url: 'https://learn.microsoft.com/en-us/cpp/windows/latest-supported-vc-redist?view=msvc-170',
    note: '官方最新 v14 运行库，覆盖 VS 2017–2026 构建的 x86 / x64 / ARM64 应用。'
  }),
  directx: Object.freeze({
    label: 'DirectX 最终用户运行时 Web 安装程序',
    url: 'https://www.microsoft.com/en-us/download/details.aspx?id=35',
    note: '只补齐老游戏使用的 D3DX / XInput / XAudio 等旧版并行组件，不会改动系统 DirectX 版本。'
  }),
  dotnet: Object.freeze({
    label: '.NET Framework 4.8 下载',
    url: 'https://dotnet.microsoft.com/en-us/download/dotnet-framework/net48',
    note: '官方 Runtime / 脱机安装程序与语言包入口。'
  }),
  sfc: Object.freeze({
    label: 'Microsoft：使用 SFC / DISM 修复系统文件',
    url: 'https://support.microsoft.com/en-us/topic/use-the-system-file-checker-tool-to-repair-missing-or-corrupted-system-files-79aa86cb-ca52-166a-92a3-966e85d4094e',
    note: '微软官方推荐的 DISM → SFC 修复顺序与结果说明。'
  })
});

/** 固定修复命令表：任何字段都不接受渲染层输入。 */
const REPAIRS = Object.freeze({
  dismScan: Object.freeze({
    label: 'DISM 组件健康扫描',
    file: 'dism.exe',
    args: Object.freeze(['/Online', '/Cleanup-Image', '/ScanHealth']),
    note: '只读检查 Windows 组件存储是否损坏，不会替换文件。'
  }),
  dismRestore: Object.freeze({
    label: 'DISM 修复组件存储',
    file: 'dism.exe',
    args: Object.freeze(['/Online', '/Cleanup-Image', '/RestoreHealth']),
    note: '用 Windows 更新或本机配置的修复源还原组件存储，可能需要联网且耗时较长。'
  }),
  sfc: Object.freeze({
    label: 'SFC 系统文件检查',
    file: 'sfc.exe',
    args: Object.freeze(['/scannow']),
    note: '扫描所有受保护系统文件，并用组件存储中的正确副本修复损坏项。'
  })
});

/**
 * 官方一键安装包白名单。
 * steps[0].file 是下载到的安装包；DirectX 需要先静默解压再跑 DXSETUP。
 * {dir} 由主进程生成的固定临时目录替换，绝不接受渲染层输入。
 */
const INSTALLERS = Object.freeze({
  'vcredist-x64': Object.freeze({
    label: 'VC++ 运行库（64 位）',
    url: 'https://aka.ms/vs/17/release/vc_redist.x64.exe',
    file: 'vc_redist.x64.exe',
    approxMB: 24,
    steps: Object.freeze([Object.freeze({ file: '{download}', args: Object.freeze(['/install', '/quiet', '/norestart']) })]),
    okCodes: Object.freeze([0, 1638]),
    note: '微软官方最新 v14 运行库 64 位版。退出码 1638 表示已安装更新版本，属正常。',
    verifies: 'vc-x64'
  }),
  'vcredist-x86': Object.freeze({
    label: 'VC++ 运行库（32 位）',
    url: 'https://aka.ms/vs/17/release/vc_redist.x86.exe',
    file: 'vc_redist.x86.exe',
    approxMB: 13,
    steps: Object.freeze([Object.freeze({ file: '{download}', args: Object.freeze(['/install', '/quiet', '/norestart']) })]),
    okCodes: Object.freeze([0, 1638]),
    note: '32 位程序即使在 64 位系统上也需要它。退出码 1638 表示已安装更新版本，属正常。',
    verifies: 'vc-x86'
  }),
  'vcredist-arm64': Object.freeze({
    label: 'VC++ 运行库（ARM64）',
    url: 'https://aka.ms/vs/17/release/vc_redist.arm64.exe',
    file: 'vc_redist.arm64.exe',
    approxMB: 12,
    steps: Object.freeze([Object.freeze({ file: '{download}', args: Object.freeze(['/install', '/quiet', '/norestart']) })]),
    okCodes: Object.freeze([0, 1638]),
    note: '仅 ARM64 设备需要。',
    verifies: 'vc-arm64'
  }),
  directx: Object.freeze({
    label: 'DirectX 旧版游戏组件',
    url: 'https://download.microsoft.com/download/8/4/A/84A35BF1-DAFE-4AE8-82AF-AD2AE20B6B14/directx_Jun2010_redist.exe',
    file: 'directx_Jun2010_redist.exe',
    approxMB: 96,
    steps: Object.freeze([
      Object.freeze({ file: '{download}', args: Object.freeze(['/Q', '/T:{dir}']) }),
      Object.freeze({ file: '{dir}\\DXSETUP.exe', args: Object.freeze(['/silent']) })
    ]),
    okCodes: Object.freeze([0]),
    note: '补齐 D3DX9 / D3DX10 / D3DX11 / XInput / XAudio 等老游戏组件，不会改动系统 DirectX 版本。体积较大。',
    verifies: 'directx-legacy'
  }),
  dotnet48: Object.freeze({
    label: '.NET Framework 4.8',
    url: 'https://go.microsoft.com/fwlink/?LinkId=2085155',
    file: 'ndp48-web.exe',
    approxMB: 2,
    steps: Object.freeze([Object.freeze({ file: '{download}', args: Object.freeze(['/q', '/norestart']) })]),
    okCodes: Object.freeze([0, 5100]),
    note: '微软官方 .NET Framework 4.8 安装程序（安装过程需要联网）。退出码 5100 表示已安装。',
    verifies: 'net4'
  })
});

/** 扫描项定义：required=true 的核心项缺失才判为严重；其余缺失只提示。 */
const DLL_GROUPS = Object.freeze([
  Object.freeze({
    category: 'Windows 核心组件', severity: 'required', note: '受保护系统文件，缺失应优先运行 DISM / SFC。',
    names: Object.freeze(['kernel32.dll', 'user32.dll', 'gdi32.dll', 'shell32.dll', 'ole32.dll', 'advapi32.dll', 'ntdll.dll', 'ws2_32.dll'])
  }),
  Object.freeze({
    category: 'VC++ 运行库', severity: 'optional', note: '很多软件与游戏依赖；建议从微软官方入口安装或修复。',
    names: Object.freeze(['msvcp140.dll', 'vcruntime140.dll', 'vcruntime140_1.dll', 'ucrtbase.dll', 'concrt140.dll', 'vccorlib140.dll'])
  }),
  Object.freeze({
    category: 'DirectX 现代组件', severity: 'required', note: '随 Windows 提供；缺失通常说明系统组件损坏。',
    names: Object.freeze(['d3d11.dll', 'd3d12.dll', 'dxgi.dll', 'd3dcompiler_47.dll'])
  }),
  Object.freeze({
    category: 'DirectX 旧版游戏组件', severity: 'optional', note: '并非 Windows 自带；仅老游戏需要，可用官方安装器补齐。',
    names: Object.freeze(['d3dx9_43.dll', 'd3dx10_43.dll', 'd3dx11_43.dll', 'xinput1_3.dll', 'xaudio2_7.dll'])
  })
]);

/**
 * v3.7.0 修复：工具文件按候选路径列表查找，而不是假定都在 System32 根目录。
 * powershell.exe 实际位于 System32\WindowsPowerShell\v1.0\，此前按根目录查必然误报「严重」。
 */
const TOOL_FILES = Object.freeze([
  Object.freeze({ name: 'sfc.exe', rel: Object.freeze(['System32\\sfc.exe']) }),
  Object.freeze({ name: 'dism.exe', rel: Object.freeze(['System32\\dism.exe']) }),
  Object.freeze({
    name: 'powershell.exe',
    rel: Object.freeze(['System32\\WindowsPowerShell\\v1.0\\powershell.exe', 'System32\\powershell.exe'])
  })
]);

/** Windows 异常代码含义。dllRelated 决定这次崩溃到底要不要按 DLL 问题处理。 */
const EXCEPTION_CODES = Object.freeze({
  c0000005: { name: '访问违例', dllRelated: false, advice: '程序读写到了不允许的内存，属于程序自身崩溃，通常不是 DLL 缺失。' },
  c0000135: { name: '找不到 DLL', dllRelated: true, advice: '程序启动时缺少依赖的 DLL，需要补齐对应运行库。' },
  c0000139: { name: '找不到入口点', dllRelated: true, advice: 'DLL 存在但版本不对，缺少程序需要的导出函数，通常是运行库版本过旧。' },
  c000007b: { name: '映像格式错误', dllRelated: true, advice: '32 位与 64 位组件混用，需要补齐对应架构的运行库。' },
  c0000142: { name: 'DLL 初始化失败', dllRelated: true, advice: '某个 DLL 加载时初始化失败，可能是运行库损坏或版本冲突。' },
  c0000409: { name: '栈缓冲区溢出', dllRelated: false, advice: '程序自身缺陷或被安全软件拦截。' },
  c0000374: { name: '堆损坏', dllRelated: false, advice: '内存堆被破坏，通常是程序自身缺陷。' },
  c00000fd: { name: '栈溢出', dllRelated: false, advice: '递归过深或线程栈空间不足。' },
  c000001d: { name: '非法指令', dllRelated: false, advice: '程序执行了当前 CPU 不支持的指令。' },
  c0000096: { name: '特权指令', dllRelated: false, advice: '程序执行了特权指令。' },
  c000008e: { name: '除零错误', dllRelated: false, advice: '程序计算错误。' },
  c0000001: { name: '一般保护异常', dllRelated: false, advice: '程序内部错误。' },
  c0000006: { name: '访问无效地址', dllRelated: false, advice: '程序访问了无效内存地址。' },
  c0000008: { name: '无效句柄', dllRelated: false, advice: '程序使用了已失效的句柄，属于程序自身缺陷。' },
  c000000d: { name: '无效参数', dllRelated: false, advice: '程序传入了非法参数，属于程序自身缺陷。' },
  c0000017: { name: '内存不足', dllRelated: false, advice: '系统或进程内存不足，建议关闭占用内存的程序后重试。' },
  c000041d: { name: '用户回调中未处理异常', dllRelated: false, advice: '程序在界面回调里崩溃，通常是程序自身缺陷。' }
});

/** .NET Framework 4.x Release 号 → 语义版本。 */
const NET4_RELEASES = Object.freeze([
  Object.freeze({ release: 533320, version: '4.8.1' }),
  Object.freeze({ release: 528040, version: '4.8' }),
  Object.freeze({ release: 461808, version: '4.7.2' }),
  Object.freeze({ release: 461308, version: '4.7.1' }),
  Object.freeze({ release: 460798, version: '4.7' }),
  Object.freeze({ release: 394802, version: '4.6.2' }),
  Object.freeze({ release: 394254, version: '4.6.1' }),
  Object.freeze({ release: 393295, version: '4.6' }),
  Object.freeze({ release: 379893, version: '4.5.2' })
]);

const MAX_REPORT_BYTES = 256 * 1024;
const REPAIR_TIMEOUT_MS = 30 * 60 * 1000;
const PROBE_TIMEOUT_MS = 60000;
const MAX_DOWNLOAD_BYTES = 200 * 1024 * 1024;

function basenameSafe(value) {
  const raw = String(value == null ? '' : value).trim();
  const name = raw.split(/[\\/]/).pop();
  return name.slice(0, 120);
}

function psQuote(value) {
  return `'${String(value == null ? '' : value).replace(/'/g, "''")}'`;
}

function psArray(values) {
  return `@(${values.map(psQuote).join(',')})`;
}

function trunc(value, max = 20000) {
  const text = String(value == null ? '' : value);
  return text.length > max ? `${text.slice(0, max)}\n… 日志已截断` : text;
}

function net4VersionFromRelease(release) {
  const r = Number(release);
  if (!Number.isFinite(r) || r <= 0) return '';
  for (const row of NET4_RELEASES) {
    if (r >= row.release) return row.version;
  }
  return '';
}

/** 固定只读探测脚本：注册表真实运行库 + 事件日志崩溃。不接受任何外部参数。 */
const PROBE_SCRIPT = [
  "$ErrorActionPreference='SilentlyContinue'",
  '$o = [ordered]@{}',
  '$o.vc = @()',
  "$roots = @('HKLM:\\SOFTWARE\\Microsoft\\VisualStudio\\14.0\\VC\\Runtimes','HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\VisualStudio\\14.0\\VC\\Runtimes')",
  'foreach ($root in $roots) {',
  '  if (Test-Path $root) {',
  '    foreach ($k in Get-ChildItem $root) {',
  "      if ($k.PSChildName -eq 'debug') { continue }",
  '      $p = Get-ItemProperty $k.PSPath',
  '      if ($p -and $p.Installed -eq 1) {',
  "        $o.vc += [pscustomobject]@{ arch = $k.PSChildName; version = \"$($p.Version)\"; root = $root }",
  '      }',
  '    }',
  '  }',
  '}',
  '$o.net4 = $null',
  "$n = Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\NET Framework Setup\\NDP\\v4\\Full'",
  'if ($n) { $o.net4 = [pscustomobject]@{ version = "$($n.Version)"; release = [int]$n.Release } }',
  '$o.netCore = @()',
  "$cc = 'HKLM:\\SOFTWARE\\dotnet\\Setup\\InstalledVersions\\x64\\sharedfx\\Microsoft.NETCore.App'",
  'if (Test-Path $cc) { foreach ($k in Get-ChildItem $cc) { $o.netCore += $k.PSChildName } }',
  "$dx = Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\DirectX'",
  '$o.directx = ""',
  'if ($dx) { $o.directx = "$($dx.Version)" }',
  '$o.events = @()',
  '$ev = Get-WinEvent -FilterHashtable @{ LogName = "Application"; StartTime = (Get-Date).AddDays(-30) } -MaxEvents 3000',
  'foreach ($e in $ev) {',
  '  $pn = $e.ProviderName',
  '  $isCrash = ($pn -eq "Application Error" -and $e.Id -eq 1000)',
  '  $isSxs = ($pn -eq "SideBySide" -and ($e.Id -eq 33 -or $e.Id -eq 59))',
  '  $isNet = ($pn -eq ".NET Runtime" -and $e.Id -eq 1026)',
  '  if (-not ($isCrash -or $isSxs -or $isNet)) { continue }',
  '  try {',
  '    $x = [xml]$e.ToXml()',
  '    $d = @{}',
  '    foreach ($node in $x.Event.EventData.Data) { $d[$node.Name] = "$($node."#text")" }',
  '    $o.events += [pscustomobject]@{ time = $e.TimeCreated.ToString("o"); provider = $pn; id = $e.Id; data = $d }',
  '  } catch { }',
  '}',
  '$o | ConvertTo-Json -Depth 6 -Compress'
].join('\n');

/** 数字签名校验脚本：必须 Valid 且签发者是 Microsoft，否则拒绝执行。 */
const SIGNATURE_SCRIPT = (file) => [
  "$ErrorActionPreference='Stop'",
  `$sig = Get-AuthenticodeSignature -LiteralPath ${psQuote(file)}`,
  "if ($sig.Status -ne 'Valid') { Write-Output ('SIG_INVALID|' + $sig.Status); exit 1 }",
  '$subject = $sig.SignerCertificate.Subject',
  "if ($subject -notmatch 'Microsoft Corporation') { Write-Output ('SIG_NOT_MS|' + $subject); exit 1 }",
  "Write-Output ('SIG_OK|' + $subject)"
].join('\n');

/**
 * 创建 DLL 医生服务。
 * @param {object} [deps] 可注入 fs / os / execFile / shell / dialog / now / platform / systemRoot / logDir / https
 */
function createDllDoctorService(deps = {}) {
  const fsApi = deps.fs || fs;
  const osApi = deps.os || os;
  const pathApi = deps.path || path;
  const runner = deps.execFile || execFile;
  const platform = deps.platform || process.platform;
  const arch = deps.arch || process.arch;
  const systemRoot = String(deps.systemRoot || process.env.SystemRoot || 'C:\\Windows').replace(/[\\/]+$/, '');
  const logDir = deps.logDir || pathApi.join(osApi.tmpdir(), 'buddy-dll-doctor');
  const now = typeof deps.now === 'function' ? deps.now : () => Date.now();
  const is64BitWindows = arch === 'x64' || arch === 'arm64';

  function readFileIfExists(file) {
    try {
      if (fsApi.existsSync(file)) return fsApi.readFileSync(file, 'utf8');
    } catch (_) {
      return '';
    }
    return '';
  }

  function windowsDirs() {
    const system32 = pathApi.join(systemRoot, 'System32');
    const dirs = [system32];
    if (is64BitWindows) dirs.push(pathApi.join(systemRoot, 'SysWOW64'));
    return dirs;
  }

  function existsInWindows(fileName) {
    const dirs = windowsDirs();
    const found = dirs.filter((dir) => {
      try {
        return fsApi.existsSync(pathApi.join(dir, fileName));
      } catch (_) {
        return false;
      }
    });
    return { found, dirs };
  }

  function statusFor(item, found) {
    if (found) return 'ok';
    return item.severity === 'required' ? 'danger' : 'warn';
  }

  function runProcess(file, args, options = {}) {
    return new Promise((resolve) => {
      runner(file, args, {
        windowsHide: true,
        timeout: options.timeout || REPAIR_TIMEOUT_MS,
        maxBuffer: 8 * 1024 * 1024
      }, (error, stdout, stderr) => {
        resolve({ error, stdout: String(stdout || ''), stderr: String(stderr || '') });
      });
    });
  }

  function powershellPath() {
    return pathApi.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  }

  /** 读取注册表真实运行库与事件日志；失败时返回 null，不影响文件体检。 */
  async function probeSystem() {
    if (platform !== 'win32') return null;
    const result = await runProcess(
      powershellPath(),
      ['-NoProfile', '-NonInteractive', '-Command', PROBE_SCRIPT],
      { timeout: PROBE_TIMEOUT_MS }
    );
    if (result.error && !result.stdout) return null;
    const text = result.stdout.trim();
    const start = text.indexOf('{');
    if (start < 0) return null;
    try {
      return JSON.parse(text.slice(start));
    } catch (_) {
      return null;
    }
  }

  function normalizeRuntimes(probe) {
    if (!probe) return { vc: [], net4: null, netCore: [], directx: '' };
    const vcSeen = new Map();
    for (const row of Array.isArray(probe.vc) ? probe.vc : []) {
      const archKey = String(row && row.arch || '').toLowerCase();
      if (!archKey) continue;
      // 同一架构在两个注册表视图都出现时保留版本更高的一条。
      const prev = vcSeen.get(archKey);
      const version = String(row && row.version || '');
      if (!prev || version > prev.version) vcSeen.set(archKey, { arch: archKey, version });
    }
    const net4 = probe.net4 && Number(probe.net4.release) > 0
      ? {
        version: String(probe.net4.version || ''),
        release: Number(probe.net4.release),
        semantic: net4VersionFromRelease(probe.net4.release)
      }
      : null;
    return {
      vc: Array.from(vcSeen.values()).sort((a, b) => a.arch.localeCompare(b.arch)),
      net4,
      netCore: (Array.isArray(probe.netCore) ? probe.netCore : []).map((v) => String(v)).filter(Boolean),
      directx: String(probe.directx || '')
    };
  }

  /** 把事件日志按「程序 + 模块 + 异常代码」聚合，避免同一次崩溃刷屏。 */
  function normalizeCrashes(probe) {
    const events = probe && Array.isArray(probe.events) ? probe.events : [];
    const groups = new Map();
    for (const ev of events) {
      const data = (ev && ev.data) || {};
      const app = String(data.AppName || '').trim();
      const code = String(data.ExceptionCode || '').trim().toLowerCase().replace(/^0x/, '');
      if (!app) continue;
      const moduleName = String(data.ModuleName || '').trim();
      const key = `${app}|${moduleName}|${code}`;
      const time = String(ev.time || '');
      const prev = groups.get(key);
      if (prev) {
        prev.count += 1;
        if (time > prev.lastTime) prev.lastTime = time;
        continue;
      }
      groups.set(key, {
        app,
        appPath: String(data.AppPath || '').trim(),
        module: moduleName,
        modulePath: String(data.ModulePath || '').trim(),
        code,
        package: String(data.PackageFullName || '').trim(),
        provider: String(ev.provider || ''),
        eventId: Number(ev.id) || 0,
        count: 1,
        lastTime: time
      });
    }
    return Array.from(groups.values())
      .sort((a, b) => (b.count - a.count) || (b.lastTime > a.lastTime ? 1 : -1))
      .slice(0, 25)
      .map((item) => {
        const info = EXCEPTION_CODES[item.code] || null;
        return {
          ...item,
          codeName: info ? info.name : '',
          dllRelated: info ? info.dllRelated : null,
          advice: info ? info.advice : '未识别的异常代码，建议查看该程序官方支持。'
        };
      });
  }

  /**
   * 生成「真正的问题」清单：每条都带明确结论与可执行的修复动作。
   * probeAvailable=false 时**绝不能**根据空的运行库列表报「未安装」——那会重蹈 v3.6 的假告警覆辙。
   */
  function buildFindings(components, runtimes, crashes, probeAvailable) {
    const findings = [];
    const missingTools = components.filter((c) => c.status === 'danger' && c.category === 'Windows 修复工具');
    const missingDanger = components.filter((c) => c.status === 'danger' && c.category !== 'Windows 修复工具');
    const missingOptional = components.filter((c) => c.status === 'warn');

    if (missingTools.length) {
      findings.push({
        id: 'tools-missing',
        severity: 'critical',
        title: 'Windows 自带修复工具缺失',
        detail: `未找到：${missingTools.map((c) => c.name).join('、')}。这说明 Windows 安装本身不完整，Buddy 的修复功能无法工作。`,
        fix: { type: 'manual', label: '需要重装或修复 Windows', key: 'sfc' }
      });
    }

    if (missingDanger.length) {
      findings.push({
        id: 'core-missing',
        severity: 'critical',
        title: `${missingDanger.length} 个 Windows 核心组件文件缺失`,
        detail: `缺失：${missingDanger.map((c) => c.name).join('、')}。这是系统文件损坏，需要按顺序运行 DISM 修复组件存储，再运行 SFC。`,
        fix: { type: 'repair', label: '运行 DISM → SFC', key: 'dismRestore' }
      });
    }

    if (!probeAvailable) {
      findings.push({
        id: 'probe-unavailable',
        severity: 'info',
        title: '无法读取运行库真实版本',
        detail: '系统查询受限， Buddy 没能读到注册表里的运行库版本，所以无法判断 VC++ / .NET 是否已安装。文件存在性检查结果仍然有效。请以「组件检查」里的结果为准。',
        fix: null
      });
    } else {
      // VC++ 运行库：按架构检查，缺哪个补哪个。
      const vcArch = new Map((runtimes.vc || []).map((row) => [row.arch, row.version]));
      if (!vcArch.has('x64')) {
        findings.push({
          id: 'vc-missing-x64',
          severity: 'warning',
          title: '未安装 VC++ 运行库（64 位）',
          detail: '64 位程序需要它。缺少会导致依赖 msvcp140.dll / vcruntime140.dll 的软件无法启动。',
          fix: { type: 'install', label: '一键安装 VC++ 运行库（64 位）', key: 'vcredist-x64' }
        });
      }
      if (!vcArch.has('x86')) {
        findings.push({
          id: 'vc-missing-x86',
          severity: 'warning',
          title: '未安装 VC++ 运行库（32 位）',
          detail: '32 位程序即使在 64 位系统上也需要它。缺少会导致依赖 msvcp140.dll / vcruntime140.dll 的老软件无法启动。',
          fix: { type: 'install', label: '一键安装 VC++ 运行库（32 位）', key: 'vcredist-x86' }
        });
      }

      if (!runtimes.net4) {
        findings.push({
          id: 'net4-missing',
          severity: 'warning',
          title: '未检测到 .NET Framework 4.x',
          detail: '许多 Windows 桌面软件依赖 .NET Framework 4.x。缺少时这些软件会在启动时直接报错退出。',
          fix: { type: 'install', label: '一键安装 .NET Framework 4.8', key: 'dotnet48' }
        });
      }
    }

    const missingDx = missingOptional.filter((c) => c.category === 'DirectX 旧版游戏组件');
    if (missingDx.length) {
      findings.push({
        id: 'dx-legacy-missing',
        severity: 'info',
        title: `缺少 ${missingDx.length} 个 DirectX 旧版游戏组件`,
        detail: `缺失：${missingDx.map((c) => c.name).join('、')}。只有老游戏需要它们；如果你不玩老游戏，可以忽略。`,
        fix: { type: 'install', label: '一键补齐 DirectX 旧版组件', key: 'directx' }
      });
    }

    // 崩溃归因：这是「软件打不开」的真实答案。
    const dllCrashes = crashes.filter((c) => c.dllRelated === true);
    const otherCrashes = crashes.filter((c) => c.dllRelated === false);

    for (const crash of dllCrashes.slice(0, 4)) {
      findings.push({
        id: `crash-dll-${crash.app}-${crash.code}`,
        severity: 'warning',
        title: `${crash.app} 因运行库问题崩溃（${crash.count} 次）`,
        detail: `异常代码 0x${crash.code}（${crash.codeName}）。${crash.advice}`,
        fix: { type: 'install', label: '一键安装 VC++ 运行库', key: 'vcredist-x64' }
      });
    }

    for (const crash of otherCrashes.slice(0, 4)) {
      findings.push({
        id: `crash-other-${crash.app}-${crash.code}`,
        severity: 'info',
        title: `${crash.app} 崩溃，但与 DLL 无关（${crash.count} 次）`,
        detail: `异常代码 0x${crash.code}（${crash.codeName}），出错模块 ${crash.module || '未知'}。${crash.advice} 运行 DISM / SFC 对这类问题没有帮助。`,
        fix: { type: 'manual', label: crash.package ? '在 Microsoft Store 更新该应用' : '更新或重装该软件', key: 'sfc' }
      });
    }

    return findings;
  }

  function scanComponents() {
    const components = [];
    for (const group of DLL_GROUPS) {
      for (const name of group.names) {
        const result = existsInWindows(name);
        components.push({
          name,
          category: group.category,
          status: statusFor(group, result.found.length > 0),
          severity: group.severity,
          detail: result.found.length
            ? `已找到：${result.found.map((dir) => pathApi.join(dir, name)).join(' / ')}`
            : `未在这些目录找到：${result.dirs.map((dir) => pathApi.join(dir, name)).join(' / ')}`,
          note: group.note
        });
      }
    }
    for (const tool of TOOL_FILES) {
      const candidates = tool.rel.map((rel) => pathApi.join(systemRoot, rel));
      const hit = candidates.find((file) => {
        try { return fsApi.existsSync(file); } catch (_) { return false; }
      });
      components.push({
        name: tool.name,
        category: 'Windows 修复工具',
        status: hit ? 'ok' : 'danger',
        severity: 'required',
        detail: hit ? `已找到：${hit}` : `未找到：${candidates.join(' / ')}`,
        note: 'Buddy 仅调用 Windows 自带工具，不内置第三方 DLL。'
      });
    }
    return components;
  }

  async function scan() {
    const generatedAt = new Date(now()).toISOString();
    const components = scanComponents();
    const probe = await probeSystem();
    const runtimes = normalizeRuntimes(probe);
    const crashes = normalizeCrashes(probe);
    const findings = buildFindings(components, runtimes, crashes, Boolean(probe));

    const summary = {
      total: components.length,
      ok: components.filter((item) => item.status === 'ok').length,
      warn: components.filter((item) => item.status === 'warn').length,
      danger: components.filter((item) => item.status === 'danger').length,
      findings: findings.length,
      critical: findings.filter((f) => f.severity === 'critical').length
    };
    summary.verdict = platform !== 'win32'
      ? 'unsupported'
      : summary.critical > 0 ? 'system-risk'
        : findings.some((f) => f.severity === 'warning') ? 'attention'
          : 'healthy';

    return {
      generatedAt,
      supported: platform === 'win32',
      os: { platform, release: osApi.release(), arch, systemRoot },
      summary,
      components,
      runtimes,
      crashes,
      findings,
      links: OFFICIAL_LINKS,
      repairs: REPAIRS,
      installers: INSTALLERS,
      probeAvailable: Boolean(probe),
      safety: [
        '诊断全程本机只读，不联网、不上传任何信息。',
        '一键安装只从微软官方白名单地址下载，下载后强制校验数字签名必须为 Microsoft 签发。',
        '所有安装与系统修复都经 UAC 提权，需要你亲自确认。',
        '不下载、不复制、不注册、不删除任何第三方 DLL。',
        '修复前建议保存工作、接通电源；验证到 100% 前不要强制关机。'
      ]
    };
  }

  /** 本地规则分析一个报错 DLL 名，并结合本机真实安装情况给出结论。 */
  function analyzeDll(rawName) {
    const raw = String(rawName == null ? '' : rawName).trim();
    const name = basenameSafe(raw);
    if (/[\\/]/.test(raw) || !/^[A-Za-z0-9._+-]+\.dll$/i.test(name)) {
      return { ok: false, name, reason: '请输入合法 DLL 文件名，例如 msvcp140.dll 或 d3dx9_43.dll。' };
    }
    const lower = name.toLowerCase();
    let result;
    if (/^(msvcp|msvcr|vcruntime|ucrtbase|concrt|vccorlib|mfc)/.test(lower)) {
      result = { family: 'VC++ 运行库', link: 'vcredist', action: '安装 VC++ 运行库', confidence: '高', installers: ['vcredist-x64', 'vcredist-x86'] };
    } else if (/^(d3dx|d3dcompiler|xinput|xaudio|xact|x3daudio)/.test(lower)) {
      result = { family: 'DirectX 旧版游戏组件', link: 'directx', action: '补齐 DirectX 旧版组件', confidence: '高', installers: ['directx'] };
    } else if (/^(api-ms-win|ext-ms-win)/.test(lower)) {
      result = { family: 'Windows API Set / 系统组件', link: 'sfc', action: '运行 DISM → SFC', confidence: '高', installers: [] };
    } else if (/^(kernel32|user32|gdi32|shell32|ole32|advapi32|ntdll|ws2_32)/.test(lower)) {
      result = { family: 'Windows 核心系统 DLL', link: 'sfc', action: '运行 DISM → SFC', confidence: '高', installers: [] };
    } else if (/^(d3d1[12]|dxgi|d3d9|dinput|dsound)/.test(lower)) {
      result = { family: 'Windows DirectX 现代组件', link: 'sfc', action: '运行 DISM → SFC', confidence: '中', installers: [] };
    } else if (/^(clr|mscoree|mscoreei|system\.|microsoft\.)/.test(lower)) {
      result = { family: '.NET Framework / 托管运行时', link: 'dotnet', action: '安装 .NET Framework', confidence: '中', installers: ['dotnet48'] };
    } else {
      result = { family: '未识别的第三方或应用自带 DLL', link: 'sfc', action: '先做系统体检', confidence: '低', installers: [] };
    }

    // 结合本机真实情况：文件在不在、在哪个架构目录。
    const presence = existsInWindows(name);
    return {
      ok: true,
      name,
      ...result,
      local: {
        found: presence.found.map((dir) => pathApi.join(dir, name)),
        dirs: presence.dirs
      },
      advice: result.family.startsWith('未识别')
        ? '不要从 DLL 下载站复制文件。这类 DLL 属于某个具体软件，优先重装该软件；若系统文件也有异常再运行 DISM → SFC。'
        : '优先按官方渠道修复运行库或系统组件；把单个 DLL 复制进 System32 不是安全做法。'
    };
  }

  function openOfficial(key) {
    const entry = OFFICIAL_LINKS[key];
    if (!entry) throw new Error('未知的官方链接');
    const shell = deps.shell || require('electron').shell;
    if (!shell || typeof shell.openExternal !== 'function') throw new Error('当前环境不支持打开外部链接');
    return Promise.resolve(shell.openExternal(entry.url)).then(() => ({ opened: true, key, label: entry.label, url: entry.url }));
  }

  async function runRepair(action, payload) {
    const def = REPAIRS[action];
    if (!def) throw new Error('未知的系统修复动作');
    if (platform !== 'win32') throw new Error('DLL 医生仅支持 Windows');
    if (payload.ack !== true || String(payload.confirm || '').trim() !== '确认修复') {
      throw new Error('请先勾选风险确认并输入「确认修复」');
    }
    const toolPath = pathApi.join(systemRoot, 'System32', def.file);
    if (!fsApi.existsSync(toolPath)) throw new Error(`找不到 Windows 工具：${def.file}`);
    try { fsApi.mkdirSync(logDir, { recursive: true }); } catch (_) { /* 日志目录失败不阻断修复 */ }
    const stamp = String(now()).replace(/[^0-9]/g, '');
    const stdoutPath = pathApi.join(logDir, `${action}-${stamp}.out.log`);
    const stderrPath = pathApi.join(logDir, `${action}-${stamp}.err.log`);
    const script = [
      "$ErrorActionPreference='Stop'",
      'try {',
      `  $p = Start-Process -FilePath ${psQuote(toolPath)} -ArgumentList ${psArray(def.args)} -Verb RunAs -Wait -PassThru -RedirectStandardOutput ${psQuote(stdoutPath)} -RedirectStandardError ${psQuote(stderrPath)}`,
      '  Write-Output ("EXITCODE=" + $p.ExitCode)',
      '} catch {',
      "  Write-Output 'UAC_CANCELLED'",
      '  exit 1223',
      '}'
    ].join('\n');
    const result = await runProcess(powershellPath(), ['-NoProfile', '-NonInteractive', '-Command', script]);
    const stdout = result.stdout;
    const match = stdout.match(/EXITCODE=(-?\d+)/);
    const exitCode = match ? Number(match[1]) : (stdout.includes('UAC_CANCELLED') ? 1223 : result.error ? 1 : 0);
    return {
      action,
      label: def.label,
      note: def.note,
      exitCode,
      success: exitCode === 0,
      canceled: exitCode === 1223,
      command: `${toolPath} ${def.args.join(' ')}`,
      stdout,
      stderr: result.stderr,
      output: trunc(readFileIfExists(stdoutPath), 16000),
      errors: trunc(readFileIfExists(stderrPath), 8000),
      logs: { stdoutPath, stderrPath }
    };
  }

  /** 下载官方安装包到固定目录，跟随重定向并限制体积。 */
  function download(url, target) {
    const client = deps.https || https;
    return new Promise((resolve, reject) => {
      const get = (currentUrl, redirectsLeft) => {
        let req;
        try {
          req = client.get(currentUrl, { headers: { 'User-Agent': 'Buddy-DllDoctor' } }, (res) => {
            const status = res.statusCode || 0;
            if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
              res.resume();
              if (redirectsLeft <= 0) { reject(new Error('下载重定向次数过多')); return; }
              get(new URL(res.headers.location, currentUrl).toString(), redirectsLeft - 1);
              return;
            }
            if (status !== 200) {
              res.resume();
              reject(new Error(`官方地址返回 HTTP ${status}`));
              return;
            }
            let received = 0;
            const out = fsApi.createWriteStream(target);
            res.on('data', (chunk) => {
              received += chunk.length;
              if (received > MAX_DOWNLOAD_BYTES) {
                req.destroy();
                out.destroy();
                reject(new Error('安装包体积超出安全上限'));
              }
            });
            res.pipe(out);
            out.on('finish', () => out.close(() => resolve({ bytes: received })));
            out.on('error', reject);
          });
        } catch (err) {
          reject(err);
          return;
        }
        req.on('error', reject);
        req.setTimeout(120000, () => { req.destroy(new Error('下载超时')); });
      };
      get(url, 5);
    });
  }

  /** 强制校验数字签名：不通过就绝不执行。 */
  async function verifySignature(file) {
    const result = await runProcess(
      powershellPath(),
      ['-NoProfile', '-NonInteractive', '-Command', SIGNATURE_SCRIPT(file)],
      { timeout: 60000 }
    );
    const line = result.stdout.trim().split(/\r?\n/).pop() || '';
    if (line.startsWith('SIG_OK|')) return { valid: true, subject: line.slice(7) };
    if (line.startsWith('SIG_INVALID|')) return { valid: false, reason: `数字签名状态为 ${line.slice(12)}` };
    if (line.startsWith('SIG_NOT_MS|')) return { valid: false, reason: `签发者不是微软：${line.slice(11)}` };
    return { valid: false, reason: '无法读取数字签名' };
  }

  async function installRuntime(key, payload = {}) {
    const def = INSTALLERS[key];
    if (!def) throw new Error('未知的官方安装包');
    if (platform !== 'win32') throw new Error('DLL 医生仅支持 Windows');
    if (payload.ack !== true || String(payload.confirm || '').trim() !== '确认安装') {
      throw new Error('请先勾选风险确认并输入「确认安装」');
    }
    try { fsApi.mkdirSync(logDir, { recursive: true }); } catch (_) { /* 目录失败不阻断 */ }
    const stamp = String(now()).replace(/[^0-9]/g, '');
    const downloadPath = pathApi.join(logDir, `${stamp}-${def.file}`);
    const extractDir = pathApi.join(logDir, `${stamp}-dx`);

    // 1. 下载官方包
    const dl = await download(def.url, downloadPath);
    // 2. 强制验签，不通过绝不执行
    const sig = await verifySignature(downloadPath);
    if (!sig.valid) {
      throw new Error(`已拒绝执行：安装包数字签名校验失败（${sig.reason}）`);
    }
    // 3. 经 UAC 静默执行
    const stepResults = [];
    for (const step of def.steps) {
      const file = step.file.replace('{download}', downloadPath).replace('{dir}', extractDir);
      const args = step.args.map((a) => a.replace('{dir}', extractDir));
      const script = [
        "$ErrorActionPreference='Stop'",
        'try {',
        `  $p = Start-Process -FilePath ${psQuote(file)} -ArgumentList ${psArray(args)} -Verb RunAs -Wait -PassThru`,
        '  Write-Output ("EXITCODE=" + $p.ExitCode)',
        '} catch {',
        "  Write-Output 'UAC_CANCELLED'",
        '  exit 1223',
        '}'
      ].join('\n');
      const res = await runProcess(powershellPath(), ['-NoProfile', '-NonInteractive', '-Command', script]);
      const match = res.stdout.match(/EXITCODE=(-?\d+)/);
      const exitCode = match ? Number(match[1]) : (res.stdout.includes('UAC_CANCELLED') ? 1223 : 1);
      stepResults.push({ file, args, exitCode, canceled: exitCode === 1223, stderr: trunc(res.stderr, 4000) });
      if (exitCode === 1223) break;
    }

    const last = stepResults[stepResults.length - 1] || { exitCode: 1 };
    const canceled = stepResults.some((s) => s.canceled);
    const success = !canceled && def.okCodes.includes(last.exitCode);

    return {
      key,
      label: def.label,
      note: def.note,
      url: def.url,
      bytes: dl.bytes,
      signature: sig,
      steps: stepResults,
      exitCode: last.exitCode,
      canceled,
      success,
      message: canceled
        ? '你取消了 UAC 授权，未执行安装。'
        : success
          ? (last.exitCode === 1638 || last.exitCode === 5100
            ? '系统已安装相同或更新版本，无需重复安装。'
            : '安装完成。建议重新打开之前报错的软件确认是否恢复。')
          : `安装程序退出码 ${last.exitCode}，未成功。请查看日志或改用官方页面手动安装。`
    };
  }

  /** 检查一个 exe 的导入依赖在本机是否齐全——回答「这个软件为什么打不开」。 */
  async function inspectExe(payload = {}) {
    if (platform !== 'win32') throw new Error('DLL 医生仅支持 Windows');
    let target = String(payload.path || '').trim();
    if (!target) {
      const dialog = deps.dialog || require('electron').dialog;
      if (!dialog || typeof dialog.showOpenDialog !== 'function') throw new Error('当前环境不支持文件选择对话框');
      const picked = await dialog.showOpenDialog({
        title: '选择打不开的程序',
        properties: ['openFile'],
        filters: [{ name: '可执行文件', extensions: ['exe', 'dll'] }]
      });
      if (!picked || picked.canceled || !Array.isArray(picked.filePaths) || !picked.filePaths[0]) {
        return { canceled: true };
      }
      target = picked.filePaths[0];
    }
    if (!/\.(exe|dll)$/i.test(target)) throw new Error('只能检查 .exe 或 .dll 文件');
    let stat;
    try {
      stat = fsApi.statSync(target);
    } catch (_) {
      throw new Error('文件不存在或无法读取');
    }
    if (!stat.isFile()) throw new Error('只能检查文件，不能检查文件夹');

    const pathDirs = String(process.env.PATH || '').split(';').map((d) => d.trim()).filter(Boolean);
    const resolved = resolveImports(target, { systemRoot, is64BitWindows, pathDirs }, { fs: fsApi, path: pathApi });

    const describe = (d) => {
      const hint = analyzeDll(d.name);
      return hint.ok
        ? { family: hint.family, installers: hint.installers, action: hint.action, confidence: hint.confidence }
        : { family: '未识别', installers: [], action: '重装该软件', confidence: '低' };
    };

    return {
      canceled: false,
      filePath: resolved.filePath,
      fileName: basenameSafe(target),
      arch: resolved.arch,
      archLabel: resolved.archLabel,
      isDll: resolved.isDll,
      dependencies: resolved.dependencies.map((d) => ({
        name: d.name,
        kind: d.kind,
        functionCount: d.functionCount,
        resolvedPath: d.resolvedPath,
        missing: d.missing,
        virtual: d.virtual
      })),
      missing: resolved.missing.map((d) => ({
        name: d.name,
        kind: d.kind,
        functionCount: d.functionCount,
        ...describe(d)
      })),
      total: resolved.dependencies.length,
      missingCount: resolved.missing.length
    };
  }

  async function exportReport(content) {
    if (typeof content !== 'string' || Buffer.byteLength(content, 'utf8') > MAX_REPORT_BYTES) {
      throw new Error('报告内容不合法或过大');
    }
    const dialog = deps.dialog || require('electron').dialog;
    if (!dialog || typeof dialog.showSaveDialog !== 'function') throw new Error('当前环境不支持保存对话框');
    const result = await dialog.showSaveDialog({
      title: '导出 DLL 医生诊断报告',
      defaultPath: `Buddy-DLL-Doctor-${String(now()).slice(0, 10)}.txt`,
      filters: [{ name: '文本报告', extensions: ['txt', 'log'] }]
    });
    if (!result || result.canceled || !result.filePath) return { canceled: true };
    fsApi.writeFileSync(result.filePath, content, 'utf8');
    return { canceled: false, path: result.filePath };
  }

  async function run(action, payload = {}) {
    switch (action) {
      case 'scan': return scan();
      case 'analyze': return analyzeDll(payload.name);
      case 'inspectExe': return inspectExe(payload);
      case 'openOfficial': return openOfficial(payload.key);
      case 'exportReport': return exportReport(payload.content);
      case 'installRuntime': return installRuntime(payload.key, payload);
      case 'dismScan':
      case 'dismRestore':
      case 'sfc': return runRepair(action, payload);
      default: throw new Error('未知的 DLL 医生动作');
    }
  }

  return { scan, analyzeDll, inspectExe, installRuntime, run, OFFICIAL_LINKS, REPAIRS, INSTALLERS };
}

module.exports = {
  createDllDoctorService,
  OFFICIAL_LINKS,
  REPAIRS,
  INSTALLERS,
  DLL_GROUPS,
  TOOL_FILES,
  EXCEPTION_CODES
};
