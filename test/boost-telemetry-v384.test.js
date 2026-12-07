'use strict';

/**
 * v3.8.4 加速球美化 + CPU 温度 / 实时帧率单测：
 *  - 温度服务：WMI 开尔文换算、计数器换算、非法值拒绝、失败降级、缓存与非 Windows 分支；
 *  - IPC：telemetry 只读动作路由、无传感器时 available:false；
 *  - 渲染层：温度 / 帧率徽标存在、rAF 采样与降级显示、不直连 IPC。
 * 所有命令均由 run 桩接管，测试绝不碰真实硬件或进程。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const {
  createTelemetryService,
  parseTemperature,
  toCelsius,
  READ_SCRIPT,
  HIT_CACHE_MS,
  MISS_CACHE_MS,
  MAX_CONSECUTIVE_FAILURES
} = require('../main/telemetry');

test('温度换算：WMI 0.1 开尔文 → 摄氏度（3231 → 50）', () => {
  assert.equal(toCelsius(3231, 'wmi'), 50);
  assert.equal(toCelsius(3000, 'probe'), 26.9);
  // 计数器部分实现直接给摄氏度，部分给开尔文，需按阈值区分。
  assert.equal(toCelsius(331, 'counter'), 57.9);
  assert.equal(toCelsius(52, 'counter'), 52);
});

test('温度换算：非法 / 越界读数一律拒绝，不编造温度', () => {
  for (const raw of [0, -1, NaN, Infinity]) {
    assert.equal(toCelsius(raw, 'wmi'), null);
  }
  assert.equal(toCelsius(100, 'wmi'), null);      // -263°C
  assert.equal(toCelsius(50000, 'wmi'), null);    // 离谱高温
  assert.equal(toCelsius(400, 'counter'), 126.9); // 126.85°C 仍在合法区间
  assert.equal(toCelsius(500, 'counter'), null);  // 226.85°C 越界
});

test('解析 PowerShell 输出：首个有效读数胜出，格式不符返回 null', () => {
  assert.deepEqual(parseTemperature('RAW=3231;SRC=wmi'), { celsius: 50, source: 'wmi' });
  assert.deepEqual(parseTemperature('警告\nRAW=3231 ; SRC=probe\n'), { celsius: 50, source: 'probe' });
  // 第一条 999 换算后越界被拒，继续取第二条有效读数。
  assert.deepEqual(parseTemperature('RAW=999;SRC=wmi\nRAW=3231;SRC=wmi'), { celsius: 50, source: 'wmi' });
  assert.equal(parseTemperature(''), null);
  assert.equal(parseTemperature('RAW=abc;SRC=wmi'), null);
  assert.equal(parseTemperature('RAW=3231;SRC=hack'), null);
  assert.equal(parseTemperature('RAW=3231'), null);
});

test('探测脚本为固定只读命令：无外部拼接、仅 CIM/Counter、shell:false', () => {
  assert.match(READ_SCRIPT, /Get-CimInstance/);
  assert.match(READ_SCRIPT, /Get-Counter/);
  assert.ok(!/Remove|Set-|Stop-|Start-|Invoke-Expression|iex/i.test(READ_SCRIPT));
  const svc = createTelemetryService({
    platform: 'win32',
    run: (command, args, options) => {
      assert.equal(command, 'powershell.exe');
      assert.ok(args.includes('-Command'));
      assert.equal(args[args.length - 1], READ_SCRIPT);
      assert.equal(options.shell, false);
      return Promise.resolve({ code: 0, stdout: 'RAW=3231;SRC=wmi' });
    }
  });
  return svc.read().then((r) => {
    assert.equal(r.available, true);
    assert.equal(r.celsius, 50);
  });
});

test('read：成功读数按命中缓存复用，不重复拉起命令', async () => {
  let calls = 0;
  let t = 1000;
  const svc = createTelemetryService({
    platform: 'win32',
    now: () => t,
    cacheMs: HIT_CACHE_MS,
    run: () => { calls += 1; return Promise.resolve({ code: 0, stdout: 'RAW=3231;SRC=wmi' }); }
  });
  const first = await svc.read();
  assert.equal(first.celsius, 50);
  t += 1000;
  await svc.read();
  assert.equal(calls, 1, '缓存期内应命中缓存');
  t += HIT_CACHE_MS;
  await svc.read();
  assert.equal(calls, 2, '缓存过期后应重新读取');
});

test('read：失败降级为 available:false，探测一次后永久停止（v3.8.9）', async () => {
  let calls = 0;
  let t = 0;
  const svc = createTelemetryService({
    platform: 'win32',
    now: () => t,
    run: () => { calls += 1; return Promise.resolve({ code: 0, stdout: '' }); }
  });
  const first = await svc.read();
  assert.equal(first.available, false);
  assert.equal(first.celsius, null);
  assert.equal(first.reason, 'no-sensor');
  t += 1000;
  await svc.read();
  assert.equal(calls, 1, `无传感器应按 ${MISS_CACHE_MS}ms 缓存`);
  // v3.8.9：本机确认无传感器后不再拉起 PowerShell。
  // 原实现每分钟白跑一次约 1450ms 的同步 WMI 查询，是「隔一段时间整机顿一下」的根因。
  t += MISS_CACHE_MS + 1;
  const again = await svc.read();
  assert.equal(calls, 1, '确认无传感器后不得再拉起命令');
  assert.equal(again.available, false);
  assert.equal(again.reason, 'no-sensor', '必须继续返回无传感器结论');
  assert.equal(svc.isProbedUnsupported(), true);
  t += MISS_CACHE_MS * 100;
  await svc.read();
  assert.equal(calls, 1, '永久停止：即使时间流逝很久也不重试');
});

test('read：偶发失败不立即定论，连续失败达上限才停止重试（v3.8.9）', async () => {
  let calls = 0;
  let t = 0;
  const svc = createTelemetryService({
    platform: 'win32',
    now: () => t,
    run: () => { calls += 1; return Promise.reject(new Error('spawn failed')); }
  });
  await svc.read();
  assert.equal(svc.isProbedUnsupported(), false, '第一次失败不应立即定论');
  t += MISS_CACHE_MS + 1;
  await svc.read();
  assert.equal(calls, MAX_CONSECUTIVE_FAILURES, '达到连续失败上限');
  assert.equal(svc.isProbedUnsupported(), true);
  t += MISS_CACHE_MS * 100;
  await svc.read();
  assert.equal(calls, MAX_CONSECUTIVE_FAILURES, '定论后不再拉起命令');
});

test('read：有传感器时成功缓存拉长到 30 秒，降低轮询开销（v3.8.9）', async () => {
  let calls = 0;
  let t = 1000;
  const svc = createTelemetryService({
    platform: 'win32',
    now: () => t,
    run: () => { calls += 1; return Promise.resolve({ code: 0, stdout: 'RAW=3231;SRC=wmi' }); }
  });
  await svc.read();
  t += HIT_CACHE_MS - 1;
  await svc.read();
  assert.equal(calls, 1, '30 秒内应命中缓存');
  t += 2;
  await svc.read();
  assert.equal(calls, 2, '缓存过期后重新读取');
  assert.equal(svc.isProbedUnsupported(), false, '有传感器时绝不能判定为不支持');
});

test('read：非 Windows 平台直接降级，绝不执行命令', async () => {
  const svc = createTelemetryService({
    platform: 'linux',
    run: () => { throw new Error('不应执行'); }
  });
  const r = await svc.read();
  assert.equal(r.available, false);
  assert.equal(r.reason, 'non-windows');
});

test('read：命令异常不抛出，转为 unavailable', async () => {
  const svc = createTelemetryService({
    platform: 'win32',
    run: () => Promise.reject(new Error('spawn failed'))
  });
  const r = await svc.read();
  assert.equal(r.available, false);
  assert.match(r.reason, /spawn failed/);
});

test('渲染层静态契约：温度 / 帧率徽标与 rAF 采样齐备，且不直连 IPC', () => {
  const html = read('renderer/boost-ball/boost-ball.html');
  const css = read('renderer/boost-ball/boost-ball.css');
  const js = read('renderer/boost-ball/boost-ball.js');
  const ipc = read('main/ipc.js');

  for (const id of ['ball-root', 'ball-clean', 'ball-temp', 'ball-fps', 'ball-label', 'ball-sub']) {
    assert.ok(html.includes(`id="${id}"`), `悬浮球缺少 #${id}`);
  }
  assert.ok(css.includes('.ball-orbit') && css.includes('conic-gradient'), '缺少环形流光样式');
  assert.ok(css.includes('@keyframes ball-breathe'), '缺少呼吸动效');
  assert.ok(css.includes('.ball-temp.is-hot') && css.includes('.ball-fps.is-low'), '缺少徽标状态配色');
  assert.match(css, /prefers-reduced-motion/, '应尊重系统减少动效设置');

  assert.ok(js.includes("boostAction('telemetry')"), '温度应走白名单 API');
  assert.ok(js.includes('requestAnimationFrame(tickFps)'), '缺少帧率采样');
  assert.ok(js.includes("'🌡 --°'"), '无传感器应降级显示 --');
  // v3.8.9：无传感器时必须停掉轮询，不能每分钟白跑一次 PowerShell。
  assert.ok(js.includes('stopTemperaturePolling'), '无传感器时应停止温度轮询');
  assert.ok(!/setInterval\(refreshTemperature,\s*60_000\)/.test(js), '不得无条件每分钟轮询温度');
  assert.ok(!/ipcRenderer/.test(js), '悬浮球渲染层不得直连 IPC');

  assert.ok(ipc.includes("action === 'telemetry'"), 'IPC 缺少 telemetry 只读动作');
});
