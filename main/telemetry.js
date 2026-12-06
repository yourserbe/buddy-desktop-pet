'use strict';

/**
 * v3.8.4 加速悬浮球：本机遥测只读采集（CPU 温度）。
 *
 * 安全边界（与 boost.js 一致，必须严格遵守）：
 *  1. 只在 Windows 上尝试读取；其它平台直接返回 unavailable；
 *  2. 命令固定、不接受任何外部输入拼接，spawn + shell:false，杜绝注入；
 *  3. 纯只读：仅 Get-CimInstance / Get-Counter，绝不写注册表或结束进程；
 *  4. 多源探测：WMI 热区 → WMI 温度探针 → 性能计数器；任一有合理读数即用；
 *  5. 失败降级：本机探针不可用（常见于台式机 / 虚拟机）时返回 available:false，
 *     由渲染层显示「--」，绝不编造温度数字；
 *  6. 缓存：成功 5 秒、失败 60 秒，避免悬浮球反复拉起 PowerShell；
 *  7. 全依赖可注入：platform / run / now / cacheMs 均可替换，单测不碰真实硬件。
 */

const { spawn } = require('node:child_process');

/** 成功读数的缓存时长。 */
const HIT_CACHE_MS = 5000;
/** 读取失败的缓存时长（探针不可用的机器不必反复尝试）。 */
const MISS_CACHE_MS = 60000;
/** 合理温度区间（摄氏度），超出即判为无效读数。 */
const MIN_C = 0;
const MAX_C = 150;

/**
 * 固定 PowerShell 探测脚本：依次尝试三种只读温度源，输出首个有效原始值。
 * 输出格式严格为 `RAW=<number>;SRC=<source>`，便于 JS 侧解析与单元测试。
 * 所有异常都被吞掉，脚本永不因探针缺失而中断或弹出窗口。
 */
const READ_SCRIPT = [
  "$ErrorActionPreference='SilentlyContinue';",
  'try {',
  '  $z = Get-CimInstance -Namespace root/wmi -ClassName MSAcpi_ThermalZoneTemperature -ErrorAction Stop | Select-Object -First 1;',
  '  if ($z -and $z.CurrentTemperature -gt 2000) { Write-Output (\'RAW=\' + $z.CurrentTemperature + \';SRC=wmi\'); exit 0 }',
  '} catch {}',
  'try {',
  '  $p = Get-CimInstance -ClassName Win32_TemperatureProbe -ErrorAction Stop | Where-Object { $_.CurrentReading -gt 2000 } | Select-Object -First 1;',
  '  if ($p) { Write-Output (\'RAW=\' + $p.CurrentReading + \';SRC=probe\'); exit 0 }',
  '} catch {}',
  'try {',
  '  $c = Get-Counter -Counter \'\\Thermal Zone Information(*)\\Temperature\' -ErrorAction Stop;',
  '  $v = @($c.CounterSamples | ForEach-Object { $_.CookedValue } | Where-Object { $_ -gt 200 });',
  '  if ($v.Count -gt 0) { Write-Output (\'RAW=\' + $v[0] + \';SRC=counter\'); exit 0 }',
  '} catch {}',
  'exit 0'
].join(' ');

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
    let settled = false;
    const finish = (code, err) => {
      if (settled) return;
      settled = true;
      resolve({ code, stdout, stderr: err || stderr });
    };
    child.stdout && child.stdout.on('data', (chunk) => { stdout += String(chunk); });
    child.stderr && child.stderr.on('data', (chunk) => { stderr += String(chunk); });
    child.on('error', (error) => finish(-1, String(error && error.message || error)));
    child.on('close', (code) => finish(Number.isInteger(code) ? code : -1));
  });
}

/**
 * 把原始读数换算为摄氏度。
 * wmi/probe 为 0.1 开尔文；counter 为开尔文（个别实现直接给摄氏度，故用阈值判断）。
 * @param {number} raw 原始读数
 * @param {string} source 数据来源
 * @returns {number|null} 合法摄氏度或 null
 */
function toCelsius(raw, source) {
  if (!Number.isFinite(raw) || raw <= 0) return null;
  let c;
  if (source === 'counter') c = raw > 200 ? raw - 273.15 : raw;
  else c = raw / 10 - 273.15;
  if (!Number.isFinite(c) || c < MIN_C || c > MAX_C) return null;
  return Math.round(c * 10) / 10;
}

/**
 * 解析 PowerShell 输出，提取首个有效温度。
 * @param {string} stdout 命令标准输出
 * @returns {{celsius:number, source:string}|null}
 */
function parseTemperature(stdout) {
  const text = String(stdout || '');
  const matches = text.match(/RAW=([0-9.]+)\s*;\s*SRC=(wmi|probe|counter)/g) || [];
  for (const line of matches) {
    const raw = Number(line.match(/RAW=([0-9.]+)/)[1]);
    const source = line.match(/SRC=(wmi|probe|counter)/)[1];
    const celsius = toCelsius(raw, source);
    if (celsius !== null) return { celsius, source };
  }
  return null;
}

function unavailable(reason) {
  return { available: false, celsius: null, source: null, reason: String(reason || 'unsupported') };
}

/**
 * 创建遥测服务。
 * @param {{platform?:string, run?:function, now?:function, cacheMs?:number}} [deps]
 */
function createTelemetryService(deps = {}) {
  const platform = typeof deps.platform === 'string' ? deps.platform : process.platform;
  const run = typeof deps.run === 'function' ? deps.run : defaultRun;
  const now = typeof deps.now === 'function' ? deps.now : () => Date.now();
  const cacheMs = Number.isFinite(deps.cacheMs)
    ? Math.max(0, deps.cacheMs)
    : HIT_CACHE_MS;

  let cached = null;
  let cachedAt = -Infinity;
  let inflight = null;

  async function readFresh() {
    if (platform !== 'win32') return unavailable('non-windows');
    try {
      const result = await run('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', READ_SCRIPT
      ], { timeout: 8000, shell: false });
      const parsed = parseTemperature(result && result.stdout);
      if (!parsed) return unavailable('no-sensor');
      return {
        available: true,
        celsius: parsed.celsius,
        source: parsed.source,
        reason: null
      };
    } catch (error) {
      return unavailable(error && error.message ? error.message : 'read-failed');
    }
  }

  async function read() {
    const timestamp = now();
    const ttl = cached && cached.available ? cacheMs : MISS_CACHE_MS;
    if (cached && timestamp - cachedAt < ttl) return { ...cached };
    if (inflight) return inflight;
    inflight = readFresh().then((value) => {
      cached = value;
      cachedAt = now();
      inflight = null;
      return { ...value };
    }, (error) => {
      cached = unavailable(error && error.message ? error.message : 'read-failed');
      cachedAt = now();
      inflight = null;
      return { ...cached };
    });
    return inflight;
  }

  return { read, parseTemperature, toCelsius, READ_SCRIPT };
}

module.exports = {
  createTelemetryService,
  parseTemperature,
  toCelsius,
  READ_SCRIPT,
  HIT_CACHE_MS,
  MISS_CACHE_MS
};
