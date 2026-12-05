'use strict';

/**
 * 硬件概览专项测试：
 *  - 离线评分纯函数（确定性 / 非法输入 / 百分位插值 / 等级）；
 *  - 快照归一化与本机只读采集（成功 / 查询受限降级）；
 *  - 报告导出的安全护栏；
 *  - 应用商城 / 工具窗 / IPC / preload / CSP / 零联网接线契约。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const svcModule = require('../main/pc-benchmark');
const { IPC } = require('../main/constants');
const { TOOLS, TOOL_IDS } = require('../main/tools');
const { PHONE_DOWNLOAD_APPS, PHONE_APPS } = require('../main/companion');

const fakeOs = () => ({
  cpus: () => Array.from({ length: 8 }, () => ({ model: 'Intel(R) Core(TM) i7-12700K', speed: 3600 })),
  totalmem: () => 32 * 1024 ** 3,
  freemem: () => 20 * 1024 ** 3,
  platform: () => 'win32',
  arch: () => 'x64',
  release: () => '10.0.22631',
  hostname: () => 'BUDDY-PC',
  uptime: () => 7200
});

const SAMPLE_WMI = {
  cpu: [{ Name: 'Intel(R) Core(TM) i7-12700K', Manufacturer: 'GenuineIntel', NumberOfCores: 12, NumberOfLogicalProcessors: 20, MaxClockSpeed: 3600, L2CacheSize: 12288, L3CacheSize: 25600, SocketDesignation: 'LGA1700', VirtualizationFirmwareEnabled: true }],
  gpu: [{ Name: 'NVIDIA GeForce RTX 4070', AdapterRAM: 12 * 1024 ** 3, DriverVersion: '32.0.15.6094', VideoProcessor: 'GeForce RTX 4070', CurrentHorizontalResolution: 2560, CurrentVerticalResolution: 1440, CurrentRefreshRate: 144 }],
  memory: [
    { Capacity: 16 * 1024 ** 3, Speed: 3200, ConfiguredClockSpeed: 3200, Manufacturer: 'Kingston', PartNumber: 'KF432C16BB/16', DeviceLocator: 'DIMM A1' },
    { Capacity: 16 * 1024 ** 3, Speed: 3200, ConfiguredClockSpeed: 3200, Manufacturer: 'Kingston', PartNumber: 'KF432C16BB/16', DeviceLocator: 'DIMM B1' }
  ],
  disk: [{ Model: 'Samsung SSD 980 PRO 1TB', Size: 1000 * 1024 ** 3, MediaType: 'Fixed hard disk media', InterfaceType: 'SCSI', FirmwareRevision: '5B2QGXA7', Partitions: 3 }],
  baseboard: [{ Manufacturer: 'ASUSTeK COMPUTER INC.', Product: 'PRIME Z690-P', Version: 'Rev 1.xx' }],
  bios: [{ Manufacturer: 'American Megatrends Inc.', SMBIOSBIOSVersion: '2004', ReleaseDate: '2023' }],
  os: [{ Caption: 'Microsoft Windows 11 专业版', Version: '10.0.22631', BuildNumber: '22631', OSArchitecture: '64 位', TotalVisibleMemorySize: 33554432, FreePhysicalMemory: 20971520 }],
  computer: [{ Manufacturer: 'ASUS', Model: 'System Product Name', SystemType: 'x64-based PC', NumberOfProcessors: 1 }]
};

// ───────────────────────── 1. 离线评分纯函数 ─────────────────────────

test('硬件概览：评分确定性、分项权重与非法输入护栏', () => {
  const snapshot = svcModule.normalizeSnapshot(SAMPLE_WMI, {
    osCpu: { model: 'Intel i7', cores: 12, speed: 3600 },
    totalGB: 32, freeGB: 20, platform: 'win32', arch: 'x64',
    release: '10.0.22631', hostname: 'BUDDY-PC', uptimeHours: 2
  });
  const a = svcModule.scoreSnapshot(snapshot);
  const b = svcModule.scoreSnapshot(snapshot);
  assert.deepEqual(a, b, '同一快照必须给出完全相同的分数（无随机、无联网）');
  assert.deepEqual(Object.keys(a.parts).sort(), ['cpu', 'disk', 'gpu', 'memory', 'system']);
  assert.equal(Object.values(svcModule.WEIGHTS).reduce((x, y) => x + y, 0), 1);
  assert.ok(a.total > 0 && a.total <= 180000);
  assert.equal(a.offlineEstimate, true, '必须明确标注为离线估算');
  assert.ok(Object.values(a.parts).every((v) => Number.isInteger(v) && v >= 100 && v <= 1000));
  assert.equal(a.percentile, svcModule.percentileFromScore(a.total));
  assert.equal(a.title, svcModule.rankTitle(a.percentile));

  // 空 / 坏数据不得抛错或产出 NaN
  for (const bad of [null, undefined, 'x', {}, { cpu: null, memory: 'bad', disks: [null] }]) {
    const out = svcModule.scoreSnapshot(bad);
    assert.ok(Number.isFinite(out.total) && out.total > 0);
    assert.ok(Number.isFinite(out.percentile));
  }
});

test('硬件概览：击败占比按内置离线基准分段插值并夹紧', () => {
  assert.equal(svcModule.percentileFromScore(0), 1);
  assert.equal(svcModule.percentileFromScore(30000), 12);
  assert.equal(svcModule.percentileFromScore(80000), 46);
  assert.equal(svcModule.percentileFromScore(200000), 99);
  assert.equal(svcModule.percentileFromScore(999999), 99, '超上限夹紧');
  assert.equal(svcModule.percentileFromScore(-5), 1, '负数夹紧');
  const mid = svcModule.percentileFromScore(42500);
  assert.ok(mid > 12 && mid < 28, '分段之间必须线性插值');
  assert.ok(Number.isFinite(svcModule.percentileFromScore(NaN)));
  assert.equal(svcModule.rankTitle(99), '旗舰级');
  assert.equal(svcModule.rankTitle(50), '主流级');
  assert.equal(svcModule.rankTitle(0), '轻度办公');
  for (let s = 0; s <= 200000; s += 5000) {
    const p = svcModule.percentileFromScore(s);
    assert.ok(p >= 1 && p <= 99, `score ${s} 的百分位越界`);
  }
});

test('硬件概览：高端配置分数高于入门配置', () => {
  const base = (cpuName, gpuName, totalGB, media) => svcModule.scoreSnapshot({
    cpu: { Name: cpuName, NumberOfCores: 4, NumberOfLogicalProcessors: 8, MaxClockSpeed: 3000 },
    gpu: { Name: gpuName, AdapterRAM: 4 * 1024 ** 3 },
    memory: { totalGB, speedMHz: 3200, sticks: 2 },
    disks: [{ model: 'disk', sizeGB: 512, MediaType: media, InterfaceType: 'NVMe' }],
    system: { platform: 'win32', arch: 'x64', release: '10.0.22631' }
  }).total;
  const high = base('Intel Core i9-14900K', 'NVIDIA GeForce RTX 4090', 64, 'SSD');
  const low = base('Intel Celeron N4020', 'Intel UHD Graphics 600', 4, 'HDD');
  assert.ok(high > low * 1.5, `旗舰机应显著高于入门机：${high} vs ${low}`);
});

test('硬件概览：归一化快照必须能被评分函数正确读取（显卡字段名回归）', () => {
  // v3.7.0 回归：gpuScore 曾只读大写 Name/AdapterRAM，而归一化快照是全小写 name/vramGB，
  // 导致 RTX 5060 被当成「未识别显卡」打 288 分。测试必须走 normalizeSnapshot → scoreSnapshot 全链路。
  const snapshot = svcModule.normalizeSnapshot({
    cpu: [{ Name: 'AMD Ryzen 9 8940HX', NumberOfCores: 16, NumberOfLogicalProcessors: 32, MaxClockSpeed: 2401 }],
    gpu: [{ Name: 'NVIDIA GeForce RTX 5060 Laptop GPU', AdapterRAM: 4294967295, DriverVersion: '32.0.16.2140' }],
    gpuMem: [{ DriverDesc: 'NVIDIA GeForce RTX 5060 Laptop GPU', MemorySize: 8 * 1024 ** 3 }],
    memory: [{ Capacity: 16 * 1024 ** 3, Speed: 5200, ConfiguredClockSpeed: 5200 }],
    disk: [{ Model: 'YMTC YMSS2ED08D25MC', Size: 954 * 1024 ** 3, MediaType: 'Fixed hard disk media', InterfaceType: 'SCSI' }],
    physDisk: [{ FriendlyName: 'YMTC YMSS2ED08D25MC', MediaType: 'SSD', BusType: 'NVMe' }],
    os: [], computer: [], baseboard: [], bios: []
  }, { totalGB: 16, freeGB: 6.7, platform: 'win32', arch: 'x64', release: '10.0.26300' });

  // 显存必须来自注册表 64 位值，而不是 WMI 溢出的 4GB
  assert.equal(snapshot.gpus[0].vramGB, 8, '显存必须取注册表真实值，不能用 WMI 溢出的 4GB');
  assert.equal(snapshot.gpus[0].vramSource, 'registry');
  assert.equal(snapshot.gpus[0].vramSuspect, false);
  // 磁盘必须识别出 NVMe
  assert.equal(snapshot.disks[0].busType, 'NVMe');

  const score = svcModule.scoreSnapshot(snapshot);
  assert.ok(score.parts.gpu >= 900, `RTX 5060 显卡分应 >= 900，实际 ${score.parts.gpu}`);
  assert.ok(score.parts.disk >= 900, `NVMe 磁盘分应 >= 900，实际 ${score.parts.disk}`);
  assert.ok(score.total > 140000, `综合分应反映真实配置，实际 ${score.total}`);
});

test('硬件概览：WMI 显存溢出到 32 位上限时必须标记为可疑', () => {
  const snapshot = svcModule.normalizeSnapshot({
    gpu: [{ Name: 'NVIDIA GeForce RTX 4090', AdapterRAM: 4294967295 }],
    gpuMem: []
  }, {});
  assert.equal(snapshot.gpus[0].vramSource, 'wmi');
  assert.equal(snapshot.gpus[0].vramSuspect, true, '4GB 整且来自 WMI 时应标记溢出可疑');
});

test('硬件概览：评分函数同时兼容原始 WMI 与归一化两种字段形状', () => {
  const raw = svcModule.scoreSnapshot({
    cpu: { Name: 'AMD Ryzen 9 8940HX', NumberOfCores: 16, NumberOfLogicalProcessors: 32, MaxClockSpeed: 2401 },
    gpu: { Name: 'NVIDIA GeForce RTX 5060 Laptop GPU', AdapterRAM: 8 * 1024 ** 3 },
    memory: { totalGB: 16, speedMHz: 5200, sticks: 2 },
    disks: [{ model: 'disk', sizeGB: 954, busType: 'NVMe' }],
    system: { platform: 'win32', arch: 'x64', release: '10.0.26300' }
  });
  const normalized = svcModule.scoreSnapshot({
    cpu: { name: 'AMD Ryzen 9 8940HX', cores: 16, threads: 32, baseMHz: 2401 },
    gpu: { name: 'NVIDIA GeForce RTX 5060 Laptop GPU', vramGB: 8 },
    memory: { totalGB: 16, speedMHz: 5200, sticks: 2 },
    disks: [{ model: 'disk', sizeGB: 954, busType: 'NVMe' }],
    system: { platform: 'win32', arch: 'x64', release: '10.0.26300' }
  });
  assert.deepEqual(raw.parts, normalized.parts, '两种字段形状必须得到完全相同的分数');
});

test('硬件概览：快照归一化容错、字段截断与数组上限', () => {
  const n = svcModule.normalizeSnapshot({
    cpu: [{ Name: 'X'.repeat(500), NumberOfCores: 'abc' }],
    gpu: 'not-an-array', memory: [null, { Capacity: 'bad' }],
    disk: null, os: [], computer: []
  }, { totalGB: 8, freeGB: 3, platform: 'win32', arch: 'x64' });
  assert.ok(n.cpu.name.length <= 160, '超长字符串必须截断');
  assert.ok(Number.isInteger(n.cpu.cores) && n.cpu.cores >= 1);
  assert.ok(Array.isArray(n.gpus) && Array.isArray(n.disks));
  assert.equal(n.memory.totalGB, 8, '无有效内存条数据时回落到 os.totalmem');
  assert.equal(n.memory.freeGB, 3);
  assert.ok(n.system.caption.length > 0);
  assert.doesNotThrow(() => svcModule.normalizeSnapshot(null, {}));
  assert.doesNotThrow(() => svcModule.normalizeSnapshot(undefined, undefined));
});

// ───────────────────────── 2. 本机只读采集 ─────────────────────────

test('硬件概览：完整 CIM 只读查询可组装完整配置与离线分数', async () => {
  const calls = [];
  const runner = (file, args, options, cb) => {
    calls.push({ file, args, options });
    cb(null, JSON.stringify(SAMPLE_WMI));
  };
  const svc = svcModule.createPcBenchmarkService({
    os: fakeOs(), execFile: runner, platform: 'win32', now: () => 1764810000000
  });
  const result = await svc.scan();
  assert.equal(result.ok, true);
  assert.equal(result.source.detailed, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].file, 'powershell.exe');
  assert.deepEqual(calls[0].args.slice(0, 5), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command']);
  assert.equal(calls[0].options.timeout, 15000);
  assert.equal(result.hardware.cpu.cores, 12);
  assert.equal(result.hardware.cpu.threads, 20);
  assert.equal(result.hardware.gpus[0].name, 'NVIDIA GeForce RTX 4070');
  assert.equal(result.hardware.gpus[0].vramGB, 12);
  assert.equal(result.hardware.memory.totalGB, 32);
  assert.equal(result.hardware.memory.modules.length, 2);
  assert.equal(result.hardware.disks[0].sizeGB, 1000);
  assert.equal(result.privacy.offline, true);
  assert.equal(result.privacy.upload, false);
  assert.match(result.report, /综合得分/);
  assert.match(result.report, /离线/);
  assert.ok(result.score.total > 0);
});

test('硬件概览：查询被系统策略拦截时降级为系统基础信息，仍能出分', async () => {
  const runner = (_f, _a, _o, cb) => cb(new Error('blocked by policy'));
  const svc = svcModule.createPcBenchmarkService({ os: fakeOs(), execFile: runner, platform: 'win32' });
  const result = await svc.scan();
  assert.equal(result.ok, true);
  assert.equal(result.source.detailed, false);
  assert.match(result.source.note, /系统基础信息/);
  assert.equal(result.hardware.memory.totalGB, 32);
  assert.match(result.hardware.cpu.name, /i7-12700K/);
  assert.ok(result.score.total > 0);
});

test('硬件概览：非 Windows 平台不走 PowerShell，直接降级', async () => {
  let called = false;
  const svc = svcModule.createPcBenchmarkService({
    os: fakeOs(), platform: 'linux', execFile: () => { called = true; }
  });
  const result = await svc.scan();
  assert.equal(called, false);
  assert.equal(result.source.detailed, false);
  assert.ok(result.score.total > 0);
});

test('硬件概览：报告导出必须经系统保存对话框且限制大小', async () => {
  const writes = [];
  const svc = svcModule.createPcBenchmarkService({
    os: fakeOs(), platform: 'win32', execFile: (_f, _a, _o, cb) => cb(null, JSON.stringify(SAMPLE_WMI)),
    dialog: { showSaveDialog: async () => ({ canceled: false, filePath: 'C:\\Temp\\report.txt' }) },
    fs: { writeFileSync: (file, content, enc) => writes.push({ file, content, enc }) }
  });
  const r = await svc.run('exportReport', { content: 'hello' });
  assert.deepEqual(r, { canceled: false, path: 'C:\\Temp\\report.txt' });
  assert.equal(writes.length, 1);
  assert.equal(writes[0].content, 'hello');
  await assert.rejects(() => svc.run('exportReport', { content: 'x'.repeat(300 * 1024) }), /过大/);
  await assert.rejects(() => svc.run('exportReport', { content: null }), /不合法/);
  await assert.rejects(() => svc.run('unknown'), /未知/);

  const canceled = svcModule.createPcBenchmarkService({
    dialog: { showSaveDialog: async () => ({ canceled: true }) }, fs: { writeFileSync: () => { throw new Error('不应写入'); } }
  });
  assert.deepEqual(await canceled.exportReport('ok'), { canceled: true });
});

// ───────────────────────── 3. 接线与安全基线 ─────────────────────────

test('硬件概览：IPC / preload / 工具窗 / 应用商城接线完整', () => {
  assert.equal(IPC.PC_BENCHMARK_ACTION, 'pc-benchmark:action');
  const constants = read('main/constants.js');
  const preload = read('preload/preload.js');
  const ipc = read('main/ipc.js');
  assert.match(constants, /PC_BENCHMARK_ACTION: 'pc-benchmark:action'/);
  assert.match(preload, /PC_BENCHMARK_ACTION: 'pc-benchmark:action'/);
  assert.match(preload, /pcBenchmarkAction: \(action, payload\)/);
  assert.match(ipc, /handle\(IPC\.PC_BENCHMARK_ACTION/);
  assert.match(ipc, /createPcBenchmarkService/);
  assert.ok(TOOL_IDS.includes('pc-benchmark'));
  assert.equal(TOOLS['pc-benchmark'].url, 'buddy://app/pc-benchmark/pc-benchmark.html');
  assert.ok(fs.existsSync(path.join(ROOT, 'renderer/pc-benchmark/pc-benchmark.html')));
  assert.ok(fs.existsSync(path.join(ROOT, 'renderer/pc-benchmark/pc-benchmark.js')));
  assert.ok(fs.existsSync(path.join(ROOT, 'renderer/pc-benchmark/pc-benchmark.css')));
  const app = PHONE_DOWNLOAD_APPS.find((item) => item.id === 'pc-benchmark');
  assert.ok(app && app.kind === 'tool' && app.tool === 'pc-benchmark');
  assert.match(app.desc, /离线/);
  assert.equal(new Set(PHONE_APPS.map((item) => item.id)).size, PHONE_APPS.length);
});

test('硬件概览：只读、零联网、零上传、固定命令与 UI 契约', () => {
  const js = read('main/pc-benchmark.js');
  const ui = read('renderer/pc-benchmark/pc-benchmark.js');
  const html = read('renderer/pc-benchmark/pc-benchmark.html');
  const css = read('renderer/pc-benchmark/pc-benchmark.css');

  assert.ok(!/fetch\s*\(|XMLHttpRequest|WebSocket\s*\(|https?:\/\//.test(js), '服务层不得联网');
  assert.ok(!/fetch\s*\(|XMLHttpRequest|WebSocket\s*\(|https?:\/\//.test(ui), '渲染层不得联网');
  assert.match(html, /connect-src 'none'/);
  assert.match(js, /Get-CimInstance/);
  assert.ok(!/Set-Item|Remove-Item|New-Item|regsvr32|Invoke-Expression|Start-Process/.test(svcModule.PS_SCRIPT), '查询脚本只做只读 CIM 查询');
  assert.ok(!/\$\{/.test(svcModule.PS_SCRIPT), 'PowerShell 脚本为固定常量，不拼接任何外部参数');
  assert.match(js, /timeout: 15000/);
  assert.match(js, /MAX_OUTPUT/);
  assert.match(js, /offlineEstimate: true/);
  assert.match(js, /不联网、不上传/);
  assert.match(html, /离线估算/);
  assert.match(html, /data-win="pc-benchmark"/);
  assert.match(html, /id="pb-score"/);
  assert.match(html, /id="pb-percentile"/);
  assert.match(html, /id="pb-details"/);
  assert.match(ui, /window\.buddyAPI\.pcBenchmarkAction/);
  assert.ok(!ui.includes(IPC.PC_BENCHMARK_ACTION), '渲染层不得硬编码 IPC 通道字符串');
  assert.ok(!/style="/.test(ui), 'innerHTML 中不得出现被 CSP 拦截的内联 style 属性');
  assert.match(css, /\.ui-winbar/);
  assert.match(css, /\.pb-detail-card/);
});
