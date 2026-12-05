/**
 * 雷霆战机战斗手感回归（v1.6.2）。
 *
 * 修复三件事：
 * 1) 点进关卡必须 3 秒倒计时后自动开战。原实现在 startBattle() 末尾调用了
 *    stopBattle()，而 stopBattle() 会把 battle.paused 置为 true，导致一进关卡
 *    就暂停在「准备战斗…」，必须按 P 解除，看起来像「点 P 才能开始」。
 * 2) 飞机 / 子弹 / 敌机 / 星空整体放慢，改由统一节奏系数控制。
 * 3) 战场纵向加长（640 → 800），画布按可用高度等比缩放，HUD 与画布同宽。
 *
 * 同时修复 battle.keys 初始为空对象导致方向键 / WASD 从未生效的问题。
 * 这里做静态契约校验，真机视觉链路见 qa-smoke/game-smoke.mjs。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const js = read('renderer/game/game.js');
const html = read('renderer/game/game.html');
const css = read('renderer/game/game.css');
const tools = read('main/tools.js');

/** 截取某个顶层函数体，避免注释里的同名文字干扰断言。 */
function bodyOf(name, nextMarker) {
  const start = js.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `game.js 应包含 ${name}()`);
  const end = nextMarker ? js.indexOf(nextMarker, start) : js.length;
  return js.slice(start, end > start ? end : js.length);
}

test('startBattle 只取消旧帧循环，不会把新战斗置为暂停', () => {
  const start = bodyOf('startBattle', 'let lastTime = 0;');
  assert.match(start, /paused: false/, '新战斗初始必须是未暂停');
  assert.match(start, /cancelBattleLoop\(\);/, '应调用 cancelBattleLoop 清理上一局');
  assert.doesNotMatch(start, /^\s*stopBattle\(\);/m,
    'startBattle 内绝不能调用 stopBattle()，否则一进关卡就 paused，必须按 P 才能开打');
  assert.doesNotMatch(start, /^\s*stopBattle\(\)/m);
  assert.match(js, /function cancelBattleLoop\(\)[\s\S]*?function stopBattle\(\)/,
    'cancelBattleLoop 与 stopBattle 必须拆开：前者只停帧，后者才置 paused');
});

test('进关卡 3 秒倒计时后自动开战，并按 P 暂停时冻结倒计时', () => {
  assert.match(js, /const COUNTDOWN_MS = 3000;/, '倒计时必须是 3 秒');
  assert.match(js, /phase: 'countdown', countdownEndsAt: performance\.now\(\) \+ COUNTDOWN_MS/,
    '开局应进入 countdown 阶段并设定截止时间');
  const loop = bodyOf('loop', 'function endBattle(');
  assert.match(loop, /battle\.phase === 'countdown' && now >= battle\.countdownEndsAt/,
    'loop 必须按真实时间判断倒计时结束');
  assert.match(loop, /battle\.phase = 'playing'/, '到点自动切换到 playing，无需按键');
  assert.match(loop, /if \(battle\.phase === 'playing'\)/, '只有 playing 阶段推进物理');
  assert.match(js, /battle\.phase !== 'playing'\) return;/, 'updateBattle 也要拦截非战斗阶段');
  assert.match(js, /秒后开始战斗/, '画布上应绘制「N 秒后开始战斗」提示');
  assert.match(js, /开始战斗！/, '倒计时结束后显示开战提示');
  const pause = bodyOf('togglePause', '/* ───────────────────── 启动');
  assert.match(pause, /battle\.countdownEndsAt \+= now - battle\.pauseStartedAt/,
    '暂停时倒计时必须冻结，恢复时补偿暂停时长');
});

test('战斗阶段同步到 canvas dataset，供真机冒烟观测', () => {
  assert.match(js, /function syncBattleUi\(now\)/, '应有阶段同步函数');
  assert.match(js, /canvas\.dataset\.phase = phase/, '应写入 data-phase');
  assert.match(js, /canvas\.dataset\.countdown = String\(countdownSeconds\(now\)\)/, '应写入剩余秒数');
  assert.match(js, /syncBattleUi\(now\);\s*\n\s*drawBattle\(now\);/, '每帧同步后再绘制');
});

test('操控 / 敌机 / 子弹 / 星空统一降速，且子弹速度确实引用系数', () => {
  const scales = ['MOVE_SCALE', 'ENEMY_MOVE_SCALE', 'BULLET_SCALE', 'STAR_SCALE'];
  for (const name of scales) {
    const hit = js.match(new RegExp(`const ${name} = ([\\d.]+);`));
    assert.ok(hit, `应定义 ${name}`);
    const value = Number(hit[1]);
    assert.ok(value > 0 && value < 1, `${name} 必须小于 1（当前 ${value}）`);
  }
  assert.match(js, /const speed = b\.stats\.speed \* MOVE_SCALE;/, '玩家移动应乘降速系数');
  assert.match(js, /star\.y \+= star\.speed \* 2\.2 \* STAR_SCALE;/, '星空滚动应乘降速系数');
  assert.match(js, /enemy\.y \+= enemy\.speed \* 2\.2 \* ENEMY_MOVE_SCALE;/, '敌机下落应乘降速系数');
  assert.match(js, /vy: \(overdrive \? -13\.5 : -11\) \* BULLET_SCALE/, '玩家子弹应乘降速系数');
  assert.match(js, /vy: 4\.2 \* BULLET_SCALE/, '敌机子弹应乘降速系数');
  assert.match(js, /vy: 3\.4 \* BULLET_SCALE/, 'Boss 弹幕应乘降速系数');
  assert.match(js, /delay: i \* 34/, '敌机出场间隔同步放缓');
});

test('战场纵向加长：JS / HTML / CSS 三处尺寸一致，且画布等比缩放', () => {
  const h = js.match(/const H = (\d+);/);
  assert.ok(h, '应定义战场高度 H');
  assert.ok(Number(h[1]) > 640, `战场应比 v1.6.1 的 640 更长（当前 ${h[1]}）`);
  assert.match(html, new RegExp(`<canvas id="game-canvas" width="480" height="${h[1]}">`),
    'HTML canvas 的像素尺寸必须与逻辑 H 一致');
  assert.match(css, new RegExp(`#game-canvas \\{[\\s\\S]*?height: ${h[1]}px`),
    'CSS 默认画布高度必须与逻辑 H 一致');
  const fit = bodyOf('fitStage', 'function updateBattleHud(');
  assert.match(fit, /availH \/ H/, '应按可用高度等比缩放');
  assert.match(fit, /wrap\.style\.width/, '遮罩容器宽度跟随画布');
  assert.match(fit, /canvas\.style\.width/, '画布宽度受缩放控制');
  assert.match(fit, /hud\.style\.width/, 'HUD 宽度与画布对齐');
  const windowCfg = tools.match(/game: \{[^}]*height: (\d+)/);
  assert.ok(windowCfg && Number(windowCfg[1]) > 720, '游戏窗口高度应同步增大以容纳更长的战场');
});

test('方向键 / WASD 按键表预置，键盘操控不再失效', () => {
  const start = bodyOf('startBattle', 'let lastTime = 0;');
  for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'KeyA', 'KeyD', 'KeyW', 'KeyS']) {
    assert.match(start, new RegExp(`${key}: false`), `battle.keys 应预置 ${key}`);
  }
  assert.doesNotMatch(start, /keys: \{\}/, '不能用空对象初始化按键表');
});
