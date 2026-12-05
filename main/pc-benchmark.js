'use strict';

/**
 * 硬件概览 / 本机跑分：只读采集 + 完全离线的综合评分。
 *
 * 安全边界（请在 UI 同步向用户说明）：
 *  - 只用 node:os 与固定的 PowerShell Get-CimInstance 查询读取本机信息；
 *  - 不联网、不上传任何硬件信息、不写系统设置、不执行任何修复或超频操作；
 *  - 「击败全球 X%」是内置离线基准分布的估算，不是在线排行榜；
 *  - PowerShell 命令是常量，不拼接任何渲染层传入的参数；输出有超时与大小上限；
 *  - 只读命令被系统策略拦截时自动降级为 node:os 数据，保证始终能出结果。
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

/** 固定查询脚本：只读 WMI/CIM，绝不接收外部参数。 */
const PS_SCRIPT = [
  "$ErrorActionPreference='SilentlyContinue'",
  '$o = [ordered]@{}',
  '$o.cpu = @(Get-CimInstance -ClassName Win32_Processor | Select-Object Name,Manufacturer,NumberOfCores,NumberOfLogicalProcessors,MaxClockSpeed,L2CacheSize,L3CacheSize,SocketDesignation,VirtualizationFirmwareEnabled)',
  '$o.gpu = @(Get-CimInstance -ClassName Win32_VideoController | Select-Object Name,AdapterRAM,DriverVersion,VideoProcessor,CurrentHorizontalResolution,CurrentVerticalResolution,CurrentRefreshRate,VideoModeDescription)',
  '$o.memory = @(Get-CimInstance -ClassName Win32_PhysicalMemory | Select-Object Capacity,Speed,Manufacturer,PartNumber,DeviceLocator,ConfiguredClockSpeed)',
  '$o.disk = @(Get-CimInstance -ClassName Win32_DiskDrive | Select-Object Model,Size,MediaType,InterfaceType,FirmwareRevision,Partitions)',
  '$o.baseboard = @(Get-CimInstance -ClassName Win32_BaseBoard | Select-Object Manufacturer,Product,Version)',
  '$o.bios = @(Get-CimInstance -ClassName Win32_BIOS | Select-Object Manufacturer,SMBIOSBIOSVersion,ReleaseDate)',
  '$o.os = @(Get-CimInstance -ClassName Win32_OperatingSystem | Select-Object Caption,Version,BuildNumber,OSArchitecture,TotalVisibleMemorySize,FreePhysicalMemory,LastBootUpTime)',
  '$o.computer = @(Get-CimInstance -ClassName Win32_ComputerSystem | Select-Object Manufacturer,Model,SystemType,TotalPhysicalMemory,NumberOfProcessors)',
  // v3.7.0：Win32_DiskDrive 的 MediaType/InterfaceType 对 NVMe 一律报 "Fixed hard disk media"/"SCSI"，
  // 必须用 Get-PhysicalDisk 的 BusType 才能区分 NVMe / SATA / HDD。
  '$o.physDisk = @(Get-PhysicalDisk | Select-Object FriendlyName,MediaType,BusType,Size)',
  // v3.7.0：Win32_VideoController.AdapterRAM 是 32 位字段，显存 >= 4GB 时会溢出并被截断成约 4GB。
  // 注册表里的 HardwareInformation.qwMemorySize 是 64 位真实值。
  '$o.gpuMem = @()',
  "$cls = 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}'",
  'if (Test-Path $cls) {',
  '  foreach ($k in Get-ChildItem $cls -ErrorAction SilentlyContinue) {',
  "    if ($k.PSChildName -notmatch '^\\d{4}$') { continue }",
  '    $p = Get-ItemProperty $k.PSPath -ErrorAction SilentlyContinue',
  '    if ($p -and $p.DriverDesc) {',
  "      $o.gpuMem += [pscustomobject]@{ DriverDesc = $p.DriverDesc; MemorySize = $p.'HardwareInformation.qwMemorySize' }",
  '    }',
  '  }',
  '}',
  '$o | ConvertTo-Json -Depth 6 -Compress'
].join('\n');

const PS_ARGS = Object.freeze(['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', PS_SCRIPT]);
const MAX_OUTPUT = 2 * 1024 * 1024;
const MAX_TEXT = 160;
const MAX_REPORT_BYTES = 256 * 1024;
const GIB = 1024 ** 3;

/** 分项权重：综合分 = Σ(分项分 × 权重) × 180，满分约 180000。 */
const WEIGHTS = Object.freeze({ cpu: 0.32, gpu: 0.30, memory: 0.20, disk: 0.12, system: 0.06 });

/** 内置离线基准分布：score → 估算百分位。不是联网数据，UI 必须标注「离线估算」。 */
const BENCHMARK_BANDS = Object.freeze([
  Object.freeze({ score: 0, percentile: 1 }),
  Object.freeze({ score: 30000, percentile: 12 }),
  Object.freeze({ score: 55000, percentile: 28 }),
  Object.freeze({ score: 80000, percentile: 46 }),
  Object.freeze({ score: 105000, percentile: 63 }),
  Object.freeze({ score: 130000, percentile: 78 }),
  Object.freeze({ score: 155000, percentile: 90 }),
  Object.freeze({ score: 175000, percentile: 97 }),
  Object.freeze({ score: 200000, percentile: 99 })
]);

const clamp = (value, min, max) => Math.max(min, Math.min(max, Number.isFinite(value) ? value : min));
const int = (value, min, max, fallback) => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(clamp(n, min, max)) : fallback;
};
const num = (value, min, max, fallback) => {
  const n = Number(value);
  return Number.isFinite(n) ? clamp(n, min, max) : fallback;
};
const text = (value, fallback = '未识别') => {
  const s = String(value == null ? '' : value).replace(/[\r\n\t]+/g, ' ').trim();
  return s ? s.slice(0, MAX_TEXT) : fallback;
};
const array = (value, limit = 16) => (Array.isArray(value) ? value.slice(0, limit) : value ? [value].slice(0, limit) : []);
const bytesToGB = (value) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.round((n / GIB) * 10) / 10 : 0;
};

function percentileFromScore(score) {
  const s = clamp(Number(score), 0, 200000);
  for (let i = 1; i < BENCHMARK_BANDS.length; i += 1) {
    const a = BENCHMARK_BANDS[i - 1];
    const b = BENCHMARK_BANDS[i];
    if (s <= b.score) {
      const ratio = (s - a.score) / (b.score - a.score || 1);
      return Math.round(clamp(a.percentile + (b.percentile - a.percentile) * ratio, 1, 99));
    }
  }
  return 99;
}

function rankTitle(percentile) {
  const p = clamp(Number(percentile), 0, 100);
  if (p >= 95) return '旗舰级';
  if (p >= 82) return '发烧级';
  if (p >= 62) return '高性能';
  if (p >= 38) return '主流级';
  if (p >= 18) return '入门级';
  return '轻度办公';
}

/**
 * 兼容两种字段形状：原始 WMI（Name / NumberOfCores / AdapterRAM）与归一化快照（name / cores / vramGB）。
 * v3.7.0 修复：此前只读大写字段，而 scoreSnapshot 传入的是归一化后的全小写快照，
 * 导致显卡名与显存全部读不到，RTX 5060 被当成「未识别显卡」打 288 分。
 */
function pick(obj, ...keys) {
  for (const key of keys) {
    if (obj && obj[key] !== undefined && obj[key] !== null && obj[key] !== '') return obj[key];
  }
  return undefined;
}

function cpuScore(cpu = {}, osCpu = {}) {
  const name = text(pick(cpu, 'name', 'Name') || osCpu.model, '未识别 CPU').toLowerCase();
  const cores = int(pick(cpu, 'cores', 'NumberOfCores') || osCpu.cores, 1, 256, 2);
  const threads = int(pick(cpu, 'threads', 'NumberOfLogicalProcessors') || cores, 1, 512, cores);
  const mhz = num(pick(cpu, 'baseMHz', 'MaxClockSpeed') || osCpu.speed, 500, 8000, 2000);
  let base = 300;
  if (/core ultra 9|i9-|ryzen 9|threadripper|xeon w9/.test(name)) base = 780;
  else if (/core ultra 7|i7-|ryzen 7|xeon/.test(name)) base = 660;
  else if (/core ultra 5|i5-|ryzen 5|apple m[1-9] (pro|max|ultra)/.test(name)) base = 540;
  else if (/i3-|ryzen 3|apple m[1-9]/.test(name)) base = 420;
  else if (/pentium|celeron|athlon|atom/.test(name)) base = 220;
  const coreBonus = Math.min(180, cores * 12 + Math.max(0, threads - cores) * 4);
  const clockBonus = Math.min(90, (mhz - 2000) / 45);
  return Math.round(clamp(base + coreBonus + clockBonus, 100, 1000));
}

/** 取出显存（单位 GB）。优先归一化的 vramGB，其次原始 AdapterRAM 字节数。 */
function readVramGB(gpu = {}) {
  const normalized = Number(pick(gpu, 'vramGB'));
  if (Number.isFinite(normalized) && normalized > 0) return normalized;
  return bytesToGB(pick(gpu, 'AdapterRAM', 'adapterRAM'));
}

function gpuScore(gpu = {}) {
  const rawName = text(pick(gpu, 'name', 'Name'), '未识别显卡');
  const name = rawName.toLowerCase();
  let vram = readVramGB(gpu);
  if (!vram || vram > 64) {
    const m = /(\d{1,2})\s*gb/i.exec(rawName);
    vram = m ? Number(m[1]) : 2;
  }
  let base = 260;
  if (/rtx\s*50|rtx\s*40/.test(name)) base = 880;
  else if (/rtx\s*30/.test(name)) base = 740;
  else if (/rtx\s*20|gtx\s*16|rx\s*9/.test(name)) base = 580;
  else if (/gtx\s*10|rx\s*7|rx\s*6/.test(name)) base = 470;
  else if (/arc\s*a[357]|rx\s*5|gtx\s*9/.test(name)) base = 370;
  else if (/iris|uhd|vega|hd graphics|apple|microsoft basic/.test(name)) base = 200;
  return Math.round(clamp(base + Math.min(120, vram * 14), 100, 1000));
}

function memoryScore(memory = {}) {
  const gb = num(memory.totalGB, 0, 2048, 0);
  let base = gb >= 64 ? 900 : gb >= 32 ? 760 : gb >= 16 ? 600 : gb >= 8 ? 420 : gb >= 4 ? 240 : 140;
  base += Math.min(80, Math.max(0, (num(memory.speedMHz, 0, 12000, 0) - 2133) / 40));
  base += Math.min(40, Math.max(0, int(memory.sticks, 1, 32, 1) - 1) * 20);
  return Math.round(clamp(base, 100, 1000));
}

function diskScore(disks = []) {
  const first = disks[0] || {};
  // v3.7.0：加入 Get-PhysicalDisk 的 BusType。WMI 的 MediaType/InterfaceType 对 NVMe 恒为
  // "Fixed hard disk media"/"SCSI"，只看它们会把 NVMe SSD 误判成机械盘。
  const hint = [
    text(pick(first, 'busType', 'BusType'), ''),
    text(pick(first, 'MediaType', 'mediaType'), ''),
    text(pick(first, 'InterfaceType', 'interfaceType'), ''),
    text(pick(first, 'model', 'Model'), '')
  ].join(' ').toLowerCase();
  let base = /nvme/.test(hint) ? 900 : /pcie|solid state|ssd/.test(hint) ? 760 : /hdd|hard disk drive/.test(hint) ? 300 : 340;
  base += Math.min(60, num(pick(first, 'sizeGB', 'Size'), 0, 100000, 0) / 40);
  return Math.round(clamp(base, 100, 1000));
}

function systemScore(system = {}) {
  let base = system.platform === 'win32' ? 620 : 560;
  const release = text(system.release, '');
  if (/^10\.0\./.test(release)) base += 120;
  if (system.arch === 'x64' || system.arch === 'arm64') base += 80;
  return Math.round(clamp(base, 100, 1000));
}

/** 纯函数：由已归一化快照计算分项分、总分与离线百分位。 */
function scoreSnapshot(snapshot) {
  const s = snapshot && typeof snapshot === 'object' ? snapshot : {};
  const parts = {
    cpu: cpuScore(s.cpu || {}, s.osCpu || {}),
    gpu: gpuScore(s.gpu || {}),
    memory: memoryScore(s.memory || {}),
    disk: diskScore(Array.isArray(s.disks) ? s.disks : []),
    system: systemScore(s.system || {})
  };
  const weighted = Object.keys(WEIGHTS).reduce((sum, key) => sum + parts[key] * WEIGHTS[key], 0);
  const total = Math.round(weighted * 180);
  const percentile = percentileFromScore(total);
  return { total, parts, weights: { ...WEIGHTS }, percentile, title: rankTitle(percentile), offlineEstimate: true };
}

/** 把 WMI JSON + node:os 整理为稳定、可安全渲染的快照。 */
function normalizeSnapshot(raw = {}, base = {}) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const b = base && typeof base === 'object' ? base : {};
  const cpuRaw = array(r.cpu, 4)[0] || {};
  const gpuList = array(r.gpu, 8);
  const memList = array(r.memory, 16);
  const diskList = array(r.disk, 16);
  const physDiskList = array(r.physDisk, 16);
  const gpuMemList = array(r.gpuMem, 16);
  const osRow = array(r.os, 2)[0] || {};
  const computer = array(r.computer, 2)[0] || {};
  const board = array(r.baseboard, 2)[0] || {};
  const bios = array(r.bios, 2)[0] || {};
  const osCpu = base.osCpu || {};

  const memBytes = memList.reduce((sum, item) => sum + (Number(item && item.Capacity) || 0), 0);
  const totalGB = memBytes > 0 ? bytesToGB(memBytes) : num(base.totalGB, 0, 2048, 0);
  const speeds = memList.map((item) => Number(item && (item.ConfiguredClockSpeed || item.Speed)) || 0).filter((n) => n > 0);

  const cpu = {
    name: text(cpuRaw.Name || osCpu.model, '未识别 CPU'),
    manufacturer: text(cpuRaw.Manufacturer, '未识别'),
    cores: int(cpuRaw.NumberOfCores || osCpu.cores, 1, 256, 1),
    threads: int(cpuRaw.NumberOfLogicalProcessors || osCpu.cores, 1, 512, 1),
    baseMHz: int(cpuRaw.MaxClockSpeed || osCpu.speed, 500, 8000, 0),
    l2KB: int(cpuRaw.L2CacheSize, 0, 1048576, 0),
    l3KB: int(cpuRaw.L3CacheSize, 0, 1048576, 0),
    socket: text(cpuRaw.SocketDesignation, '未识别'),
    virtualization: Boolean(cpuRaw.VirtualizationFirmwareEnabled)
  };
  const gpus = gpuList.map((g) => {
    const gpuName = text(g && g.Name, '未识别显卡');
    const wmiRam = Number(g && g.AdapterRAM);
    // 优先用注册表的 64 位真实显存。WMI AdapterRAM 在 >= 4GB 时溢出截断到约 4GB。
    const regRow = gpuMemList.find((row) => {
      const desc = text(row && row.DriverDesc, '');
      return desc && (desc === gpuName || gpuName.includes(desc) || desc.includes(gpuName));
    });
    const regBytes = Number(regRow && regRow.MemorySize);
    let vramGB = 0;
    let vramSource = 'unknown';
    if (Number.isFinite(regBytes) && regBytes > 0) {
      vramGB = bytesToGB(regBytes);
      vramSource = 'registry';
    } else if (Number.isFinite(wmiRam) && wmiRam > 0) {
      vramGB = bytesToGB(wmiRam);
      vramSource = 'wmi';
    }
    // WMI 报告值恰好卡在 32 位上限附近时，几乎必然是溢出而非真实 4GB。
    const vramSuspect = vramSource === 'wmi' && wmiRam >= 4294967295;
    return {
      name: gpuName,
      vramGB,
      vramSource,
      vramSuspect,
      driver: text(g && g.DriverVersion, '未识别'),
      processor: text(g && g.VideoProcessor, '未识别'),
      resolution: g && g.CurrentHorizontalResolution
        ? `${int(g.CurrentHorizontalResolution, 0, 20000, 0)} × ${int(g.CurrentVerticalResolution, 0, 20000, 0)}`
        : text(g && g.VideoModeDescription, '未识别'),
      refreshHz: int(g && g.CurrentRefreshRate, 0, 1000, 0)
    };
  });
  const memory = {
    totalGB,
    usedGB: Math.max(0, Math.round((totalGB - num(base.freeGB, 0, 2048, 0)) * 10) / 10),
    freeGB: num(base.freeGB, 0, 2048, 0),
    speedMHz: speeds.length ? Math.round(Math.max(...speeds)) : 0,
    sticks: memList.length,
    modules: memList.map((m) => ({
      capacityGB: bytesToGB(m && m.Capacity),
      speedMHz: int(m && (m.ConfiguredClockSpeed || m.Speed), 0, 12000, 0),
      manufacturer: text(m && m.Manufacturer, '未识别'),
      partNumber: text(m && m.PartNumber, '未识别'),
      slot: text(m && m.DeviceLocator, '未识别')
    }))
  };
  const disks = diskList.map((d) => {
    const model = text(d && d.Model, '未识别磁盘');
    // 用 Get-PhysicalDisk 按型号匹配真实总线类型（NVMe / SATA / USB）。
    const phys = physDiskList.find((row) => {
      const friendly = text(row && row.FriendlyName, '');
      return friendly && (friendly === model || model.includes(friendly) || friendly.includes(model));
    });
    return {
      model,
      sizeGB: bytesToGB(d && d.Size),
      mediaType: text(d && d.MediaType, '未识别'),
      interfaceType: text(d && d.InterfaceType, '未识别'),
      // 真实介质与总线，优先于 WMI 的 MediaType/InterfaceType。
      busType: text(phys && phys.BusType, ''),
      physicalMediaType: text(phys && phys.MediaType, ''),
      firmware: text(d && d.FirmwareRevision, '未识别'),
      partitions: int(d && d.Partitions, 0, 256, 0),
      MediaType: text(d && d.MediaType, ''),
      InterfaceType: text(d && d.InterfaceType, '')
    };
  });
  const system = {
    platform: base.platform || process.platform,
    arch: base.arch || process.arch,
    release: text(osRow.Version || base.release, '未识别'),
    caption: text(osRow.Caption, '未识别操作系统'),
    build: text(osRow.BuildNumber, '未识别'),
    osArch: text(osRow.OSArchitecture, '未识别'),
    hostname: text(base.hostname, '未识别'),
    uptimeHours: Math.round(num(base.uptimeHours, 0, 100000, 0) * 10) / 10,
    manufacturer: text(computer.Manufacturer, '未识别'),
    model: text(computer.Model, '未识别'),
    systemType: text(computer.SystemType, '未识别'),
    processors: int(computer.NumberOfProcessors, 1, 16, 1),
    board: text(board.Manufacturer, '未识别'),
    boardProduct: text(board.Product, '未识别'),
    biosVersion: text(bios.SMBIOSBIOSVersion, '未识别'),
    biosVendor: text(bios.Manufacturer, '未识别')
  };

  return {
    cpu, osCpu: { model: osCpu.model || cpu.name, cores: osCpu.cores || cpu.cores, speed: osCpu.speed || cpu.baseMHz },
    gpu: gpus[0] || {}, gpus, memory, disks, system
  };
}

function osFallback(osApi) {
  const cpus = typeof osApi.cpus === 'function' ? osApi.cpus() : [];
  const first = cpus[0] || {};
  return {
    osCpu: { model: first.model || '未识别 CPU', cores: cpus.length || 1, speed: first.speed || 2000 },
    totalGB: bytesToGB(typeof osApi.totalmem === 'function' ? osApi.totalmem() : 0),
    freeGB: bytesToGB(typeof osApi.freemem === 'function' ? osApi.freemem() : 0),
    platform: osApi.platform ? osApi.platform() : process.platform,
    arch: osApi.arch ? osApi.arch() : process.arch,
    release: osApi.release ? osApi.release() : '',
    hostname: osApi.hostname ? osApi.hostname() : '',
    uptimeHours: osApi.uptime ? osApi.uptime() / 3600 : 0
  };
}

function reportText(result) {
  const h = result.hardware;
  const lines = [
    'Buddy 硬件概览 · 本机体检报告',
    `生成时间：${result.generatedAt}`,
    '说明：全程本机只读、不联网、不上传任何硬件信息；分数与「击败占比」为内置离线基准估算。',
    '',
    `综合得分：${result.score.total}`,
    `离线估算：击败全球约 ${result.score.percentile}% 的电脑（${result.score.title}）`,
    ...Object.entries(result.score.parts).map(([key, value]) => `  ${key} 分项：${value} / 1000`),
    '',
    `CPU：${h.cpu.name}`,
    `  核心 / 线程：${h.cpu.cores} / ${h.cpu.threads}；基准频率：${h.cpu.baseMHz} MHz；插槽：${h.cpu.socket}`,
    `显卡：${h.gpus.map((g) => `${g.name}${g.vramGB ? ` (${g.vramGB} GB)` : ''}`).join('；') || '未识别'}`,
    `内存：${h.memory.totalGB} GB（${h.memory.sticks} 条${h.memory.speedMHz ? `，${h.memory.speedMHz} MHz` : ''}）`,
    `磁盘：${h.disks.map((d) => `${d.model} ${d.sizeGB} GB ${d.mediaType}`).join('；') || '未识别'}`,
    `系统：${h.system.caption} ${h.system.release}（${h.system.osArch}）`,
    `整机：${h.system.manufacturer} ${h.system.model}；主板 ${h.system.board} ${h.system.boardProduct}`,
    `数据来源：${result.source.note}`
  ];
  return lines.join('\n');
}

/** 创建硬件概览服务。deps 可注入 os / execFile / dialog / now，便于纯单元测试。 */
function createPcBenchmarkService(deps = {}) {
  const osApi = deps.os || os;
  const runner = deps.execFile || execFile;
  const fsApi = deps.fs || fs;
  const platform = deps.platform || process.platform;
  const now = typeof deps.now === 'function' ? deps.now : () => Date.now();

  function windowsDetails() {
    return new Promise((resolve, reject) => {
      if (platform !== 'win32') { reject(new Error('非 Windows 平台')); return; }
      runner('powershell.exe', PS_ARGS, { timeout: 15000, maxBuffer: MAX_OUTPUT, windowsHide: true }, (err, stdout) => {
        if (err) { reject(err); return; }
        const out = String(stdout || '').slice(0, MAX_OUTPUT);
        const start = out.indexOf('{');
        const end = out.lastIndexOf('}');
        if (start < 0 || end <= start) { reject(new Error('查询结果不是有效 JSON')); return; }
        try { resolve(JSON.parse(out.slice(start, end + 1))); } catch (_) { reject(new Error('查询结果解析失败')); }
      });
    });
  }

  async function scan() {
    const base = osFallback(osApi);
    let raw = {};
    let detailed = false;
    let note = '完整硬件清单（本机 CIM 只读查询）';
    try {
      raw = await windowsDetails();
      detailed = true;
    } catch (err) {
      note = `详细清单查询受限（${String(err && err.message || err).slice(0, 80)}），已使用系统基础信息估算`;
    }
    const hardware = normalizeSnapshot(raw, base);
    const score = scoreSnapshot(hardware);
    const result = {
      ok: true,
      generatedAt: new Date(now()).toISOString(),
      score,
      hardware,
      source: { detailed, note },
      privacy: {
        offline: true,
        upload: false,
        note: '全程本机只读；不联网、不上传任何硬件信息；分数与击败占比均为内置离线基准估算。'
      }
    };
    result.report = reportText(result);
    return result;
  }

  async function exportReport(content) {
    if (typeof content !== 'string' || Buffer.byteLength(content, 'utf8') > MAX_REPORT_BYTES) {
      throw new Error('报告内容不合法或过大');
    }
    const dialog = deps.dialog || require('electron').dialog;
    if (!dialog || typeof dialog.showSaveDialog !== 'function') throw new Error('当前环境不支持保存对话框');
    const picked = await dialog.showSaveDialog({
      title: '导出硬件概览报告',
      defaultPath: `Buddy-硬件概览-${String(now()).slice(0, 10)}.txt`,
      filters: [{ name: '文本报告', extensions: ['txt', 'log'] }]
    });
    if (!picked || picked.canceled || !picked.filePath) return { canceled: true };
    fsApi.writeFileSync(picked.filePath, content, 'utf8');
    return { canceled: false, path: picked.filePath };
  }

  async function run(action, payload = {}) {
    switch (action) {
      case 'scan': return scan();
      case 'exportReport': return exportReport(payload.content);
      default: throw new Error('未知的硬件概览动作');
    }
  }

  return { scan, exportReport, run, scoreSnapshot, normalizeSnapshot };
}

module.exports = {
  createPcBenchmarkService,
  scoreSnapshot,
  normalizeSnapshot,
  percentileFromScore,
  rankTitle,
  WEIGHTS,
  BENCHMARK_BANDS,
  PS_SCRIPT,
  PS_ARGS
};
