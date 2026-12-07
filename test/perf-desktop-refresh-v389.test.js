'use strict';

/**
 * v3.8.9 桌面周期性刷新 / 整机顿挫回归测试。
 *
 * 背景（用户实测反馈）：开启桌宠后「隔一段时间桌面就刷新、鼠标也卡」。
 * 定位到两条独立根因，本文件锁住它们的修复契约：
 *
 *  1. **温度遥测每分钟拉起 PowerShell**：实测单次阻塞约 1450ms。无传感器的机器
 *     原先只缓存 60 秒，等于每分钟白跑一次同步 WMI 查询 → 周期性整机顿挫。
 *     契约：探测一次确认无传感器后永久停止；成功缓存拉长到 30 秒。
 *
 *  2. **天气壁纸 30fps 全屏重绘**：壁纸嵌在桌面层（WorkerW），每次全屏
 *     clearRect 都会让 Explorer 重新合成整个桌面 → 桌面图标反复刷新。
 *     契约：降到 12fps、页面不可见时停掉循环、尊重减少动态效果、
 *     时钟只在分钟变化时写 DOM。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const WALLPAPER = 'renderer/wallpaper/bundled/weather-wallpaper.html';

test('壁纸粒子动画必须限帧，且不得高于 15fps', () => {
  const html = read(WALLPAPER);
  const match = html.match(/var\s+FRAME_MS\s*=\s*1000\s*\/\s*(\d+)/);
  assert.ok(match, '壁纸必须显式声明 FRAME_MS 限帧');
  const fps = Number(match[1]);
  assert.ok(fps <= 15, `壁纸帧率 ${fps}fps 过高：嵌在桌面层的全屏重绘会让 Explorer 反复重合成`);
});

test('壁纸动画：页面不可见时必须停掉 rAF 循环', () => {
  const html = read(WALLPAPER);
  assert.ok(html.includes('visibilitychange'), '必须监听 visibilitychange');
  assert.ok(html.includes('PARTICLES_PAUSED'), '必须有暂停标志');
  // 循环入口必须先判暂停，否则被全屏应用覆盖时仍在白白重绘桌面层。
  assert.match(html, /function loop\([^)]*\)\s*\{\s*\n\s*\/\/[^\n]*\n\s*if\(PARTICLES_PAUSED\)\{RAF=null;return;\}/,
    'loop 必须在入口处检查暂停标志并停止排帧');
});

test('壁纸动画：必须尊重系统「减少动态效果」设置', () => {
  const html = read(WALLPAPER);
  assert.ok(html.includes('prefers-reduced-motion'), '必须读取 prefers-reduced-motion');
  assert.ok(html.includes('REDUCED_MOTION'), '必须有减少动效标志');
  // 开启减少动效时只画一帧静态粒子，不进入持续循环。
  assert.match(html, /if\(REDUCED_MOTION\)\{drawFrame\(type,day\);return;\}/,
    '减少动效时必须只画一帧就返回');
});

test('壁纸时钟：只有分钟变化才写 DOM，不得每秒无条件重写', () => {
  const html = read(WALLPAPER);
  const clockFn = html.slice(html.indexOf('function tickClock()'), html.indexOf('function tickClock()') + 600);
  assert.ok(clockFn.includes('!=='), 'tickClock 必须先比较再写入');
  assert.ok(clockFn.includes('textContent!==text'), '只有文本真的变了才允许写 DOM');
});

test('壁纸绘制逻辑必须抽成 drawFrame 供循环与单帧共用', () => {
  const html = read(WALLPAPER);
  assert.ok(html.includes('function drawFrame('), '必须抽出 drawFrame');
  assert.ok(html.includes('drawFrame(type,day);'), 'loop 必须调用 drawFrame');
});

test('温度遥测：无传感器时探测一次后永久停止，不再拉起 PowerShell', async () => {
  const { createTelemetryService } = require('../main/telemetry');
  let calls = 0;
  let t = 0;
  const svc = createTelemetryService({
    platform: 'win32',
    now: () => t,
    run: () => { calls += 1; return Promise.resolve({ code: 0, stdout: '' }); }
  });
  await svc.read();
  t += 10 * 60 * 1000; // 推进 10 分钟
  await svc.read();
  await svc.read();
  assert.equal(calls, 1, '无传感器时 10 分钟内只允许探测一次');
  assert.equal(svc.isProbedUnsupported(), true);
});

test('温度遥测：有传感器时不得被误判为不支持', async () => {
  const { createTelemetryService } = require('../main/telemetry');
  let t = 0;
  const svc = createTelemetryService({
    platform: 'win32',
    now: () => t,
    run: () => Promise.resolve({ code: 0, stdout: 'RAW=3231;SRC=wmi' })
  });
  const r = await svc.read();
  assert.equal(r.available, true);
  assert.equal(r.celsius, 50);
  assert.equal(svc.isProbedUnsupported(), false, '有读数时绝不能停止探测');
});

test('悬浮球渲染层：无传感器时必须停掉温度轮询', () => {
  const js = read('renderer/boost-ball/boost-ball.js');
  assert.ok(js.includes('stopTemperaturePolling'), '必须有停止轮询的函数');
  assert.ok(js.includes('clearInterval(temperatureTimer)'), '必须真正清理定时器');
  // 不能再出现「无条件每分钟轮询」的老写法。
  assert.ok(!/setInterval\(refreshTemperature,\s*60_000\)/.test(js),
    '不得无条件每分钟轮询：每次都会拉起 PowerShell 阻塞约 1.45 秒');
});
