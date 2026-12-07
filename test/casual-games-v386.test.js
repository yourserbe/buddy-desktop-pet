'use strict';

/**
 * v3.8.6 休闲小游戏回归：跳一跳 + 天天酷跑。
 *
 * 两个游戏的规则都抽在各自 renderer/*\/logic.js 里，用 UMD 同一份文件被
 * 浏览器与 Node 测试共同加载 —— 这里测的就是实际运行的代码，不做行为复刻。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = (relative) => fs.readFileSync(path.join(ROOT, relative), 'utf8');
const Jump = require('../renderer/jump-jump/logic.js');
const Dash = require('../renderer/dash-runner/logic.js');

/** 可复现的线性同余随机源。 */
function makeRng(seed) {
  let value = Number(seed) || 1;
  return () => {
    value = (value * 1103515245 + 12345) & 0x7fffffff;
    return value / 0x7fffffff;
  };
}

/** 内存版 localStorage。 */
function memoryStorage() {
  const data = new Map();
  return {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => { data.set(key, String(value)); }
  };
}

// ───────────────────── 跳一跳 ─────────────────────

test('JUMP-1 蓄力映射单调且有界（满蓄力可跨最远平台）', () => {
  assert.equal(Jump.chargeToPower(-3), 0);
  assert.equal(Jump.chargeToPower(5), 1);
  assert.equal(Jump.chargeToPower(NaN), 0);
  assert.equal(Jump.powerToDistance(0), Jump.MIN_JUMP);
  assert.equal(Jump.powerToDistance(1), Jump.MAX_JUMP);
  assert.ok(Jump.powerToDistance(0.5) > Jump.MIN_JUMP);
  assert.ok(Jump.powerToDistance(0.5) < Jump.MAX_JUMP);
});

test('JUMP-2 难度随进度递增：间距变大、平台变小，但始终可命中', () => {
  function average(index) {
    let distance = 0;
    let halfW = 0;
    const samples = 60;
    for (let i = 0; i < samples; i += 1) {
      const platform = Jump.nextPlatform({ x: 0, y: 0 }, index, makeRng(i + 1));
      distance += Math.hypot(platform.x, platform.y);
      halfW += platform.halfW;
    }
    return { distance: distance / samples, halfW: halfW / samples };
  }
  const early = average(0);
  const late = average(40);
  assert.ok(late.distance > early.distance, '后期平台间距应更大');
  assert.ok(late.halfW < early.halfW, '后期平台应更小');
  assert.ok(late.distance < Jump.MAX_JUMP, '最大间距必须仍在满蓄力可及范围内');
});

test('JUMP-3 落点判定区分中心 / 边缘 / 坠落', () => {
  const platform = { x: 100, y: 100, halfW: 36 };
  const center = Jump.judgeLanding({ x: 100, y: 100 }, platform);
  assert.deepEqual(center, { onPlatform: true, center: true, distance: 0 });

  const edge = Jump.judgeLanding({ x: 128, y: 100 }, platform);
  assert.equal(edge.onPlatform, true);
  assert.equal(edge.center, false);

  const miss = Jump.judgeLanding({ x: 145, y: 100 }, platform);
  assert.equal(miss.onPlatform, false);
  assert.equal(miss.center, false);
});

test('JUMP-4 中心命中连击加分，特殊方块奖励只触发一次', () => {
  const combo = Jump.scoreForLanding({ onPlatform: true, center: true }, 2, { special: false });
  assert.equal(combo.score, 2 + 3 * 2);
  assert.equal(combo.combo, 3);

  const broken = Jump.scoreForLanding({ onPlatform: true, center: false }, 5, { special: false });
  assert.equal(broken.score, 1);
  assert.equal(broken.combo, 0);

  const special = { special: true, bonus: 30, label: '音乐盒', specialTaken: false };
  const first = Jump.scoreForLanding({ onPlatform: true, center: true }, 0, special);
  assert.equal(first.bonus, 30);
  assert.equal(first.specialLabel, '音乐盒');
  special.specialTaken = true;
  const again = Jump.scoreForLanding({ onPlatform: true, center: true }, 0, special);
  assert.equal(again.bonus, 0, '同一块特殊方块的奖励不可重复领取');

  assert.equal(Jump.scoreForLanding({ onPlatform: false }, 9, special).score, 0);
});

test('JUMP-5 最高分存档：损坏数据回退 0，仅刷新纪录时写入', () => {
  const storage = memoryStorage();
  storage.setItem('buddy-jump-jump-best', 'not-a-number');
  assert.equal(Jump.loadBest(storage), 0);
  assert.equal(Jump.saveBest(storage, 42, 0), 42);
  assert.equal(storage.getItem('buddy-jump-jump-best'), '42');
  assert.equal(Jump.saveBest(storage, 30, 42), 42);
  assert.equal(storage.getItem('buddy-jump-jump-best'), '42');
  assert.equal(Jump.loadBest(null), 0, '无存储时静默降级');
});

// ───────────────────── 天天酷跑 ─────────────────────

test('DASH-1 跳跃 / 二段跳 / 落地重置，最多两段', () => {
  const player = Dash.createPlayer('cat');
  Dash.stepPlayer(player, 16, { jump: true });
  assert.equal(player.jumps, 1);
  assert.ok(player.vy < 0, '跳跃初速度应向上');
  const firstY = player.y;
  Dash.stepPlayer(player, 16, { jump: true });
  assert.equal(player.jumps, 2);
  assert.ok(player.y < firstY, '二段跳应继续上升');
  Dash.stepPlayer(player, 16, { jump: true });
  assert.equal(player.jumps, 2, '不得三段跳');

  for (let i = 0; i < 300; i += 1) Dash.stepPlayer(player, 16, {});
  assert.equal(player.y, Dash.GROUND_Y - Dash.STAND_HEIGHT, '最终应落回地面');
  assert.equal(player.jumps, 0, '落地后跳跃次数必须清零');
});

test('DASH-2 滑铲降低碰撞盒，且空中不能滑铲', () => {
  const player = Dash.createPlayer('cat');
  assert.equal(Dash.playerBox(player).h, Dash.STAND_HEIGHT);
  Dash.stepPlayer(player, 16, { slide: true });
  assert.equal(player.sliding, true);
  assert.equal(Dash.playerBox(player).h, Dash.SLIDE_HEIGHT);
  assert.equal(Dash.playerBox(player).y, Dash.GROUND_Y - Dash.SLIDE_HEIGHT);
  for (let i = 0; i < 60; i += 1) Dash.stepPlayer(player, 16, {});
  assert.equal(player.sliding, false, '滑铲应自动结束');

  const airborne = Dash.createPlayer('cat');
  Dash.stepPlayer(airborne, 16, { jump: true });
  Dash.stepPlayer(airborne, 16, { slide: true });
  assert.equal(airborne.sliding, false, '空中不得滑铲');
});

test('DASH-2b 空中碰撞盒跟随实时高度，不会隔空撞到地面障碍', () => {
  const player = Dash.createPlayer('cat');
  player.y = 300;
  player.vy = 0;
  const spike = { type: 'spike', x: Dash.PLAYER_X - 10, y: Dash.GROUND_Y - 22, w: 26, h: 22 };
  const result = Dash.checkCollisions(player, [spike], [], [], 0, Dash.PLAYER_X);
  assert.equal(result.hit, null, '角色已跳过地刺，不应按地面位置误判');
  assert.equal(Dash.playerBox(player).y, 300, '碰撞盒 Y 必须等于角色实时 Y');

  player.y = Dash.GROUND_Y - Dash.STAND_HEIGHT;
  assert.equal(Dash.checkCollisions(player, [spike], [], [], 0, Dash.PLAYER_X).hit, spike,
    '落回地面后仍应正常碰撞');
});

test('DASH-3 速度随距离递增，冲刺进一步加速且有上限', () => {
  assert.equal(Dash.speedForDistance(0), Dash.BASE_SPEED);
  assert.ok(Dash.speedForDistance(5000) > Dash.BASE_SPEED);
  assert.ok(Dash.speedForDistance(1e9) <= Dash.MAX_SPEED);
  const player = Dash.createPlayer('cat');
  Dash.applyPowerup(player, 'dash');
  assert.ok(Dash.speedForDistance(0, player) > Dash.BASE_SPEED);
});

test('DASH-4 赛道生成包含障碍 / 金币，首段无障碍', () => {
  const first = Dash.makeChunk(0, 0, makeRng(3));
  assert.equal(first.obstacles.length, 0, '开局第一段不应直接放障碍');
  assert.ok(first.coins.length > 0);
  assert.ok(first.endX > 0);

  const later = Dash.makeChunk(1000, 6, makeRng(7));
  assert.ok(later.obstacles.length > 0, '后期段落应出现障碍');
  assert.ok(later.coins.length > 0);
  assert.ok(later.powerups.length >= 0);
  assert.ok(later.endX > later.obstacles[0].x, '障碍必须落在段落范围内');
});

test('DASH-5 碰撞：护盾免伤一次、冲刺无敌、否则死亡', () => {
  const hit = { hit: { type: 'spike' }, coins: 0, powerups: [] };
  const player = Dash.createPlayer('cat');
  player.shield = 1;
  assert.equal(Dash.applyCollision(player, hit), true);
  assert.equal(player.shield, 0);
  assert.equal(Dash.applyCollision(player, hit), false);
  assert.equal(player.alive, false);

  const dashed = Dash.createPlayer('cat');
  Dash.applyPowerup(dashed, 'dash');
  assert.equal(Dash.applyCollision(dashed, hit), true, '冲刺期间应无敌');
  assert.equal(dashed.alive, true);
});

test('DASH-6 磁铁扩大拾取范围，道具可重复叠加护盾上限', () => {
  const player = Dash.createPlayer('cat');
  const coin = { x: Dash.PLAYER_X + 90, y: Dash.GROUND_Y - 40, r: 9, taken: false };
  const without = Dash.checkCollisions(player, [], [coin], [], 0, Dash.PLAYER_X);
  assert.equal(without.coins, 0, '无磁铁时远处金币不应被拾取');
  const withMagnet = Dash.checkCollisions(player, [], [coin], [], 130, Dash.PLAYER_X);
  assert.equal(withMagnet.coins, 1);
  assert.equal(coin.taken, true);

  Dash.applyPowerup(player, 'shield');
  Dash.applyPowerup(player, 'shield');
  Dash.applyPowerup(player, 'shield');
  assert.equal(player.shield, 2, '护盾最多 2 层');
});

test('DASH-7 得分与最高分存档', () => {
  assert.equal(Dash.scoreForRun(259, 3), 55);
  const storage = memoryStorage();
  assert.equal(Dash.loadBest(storage), 0);
  assert.equal(Dash.saveBest(storage, 88, 0), 88);
  assert.equal(Dash.saveBest(storage, 12, 88), 88);
  assert.equal(Dash.loadBest(storage), 88);
});

// ───────────────────── 接入与静态契约 ─────────────────────

test('GAMES-1 两个游戏已注册为预装桌面应用与独立工具窗口', () => {
  const companion = read('main/companion.js');
  const tools = read('main/tools.js');
  assert.ok(companion.includes("id: 'jump-jump'"), '跳一跳未进入手机应用列表');
  assert.ok(companion.includes("id: 'dash-runner'"), '天天酷跑未进入手机应用列表');
  assert.ok(companion.includes("'jump-jump', 'dash-runner'"), '两个游戏应为预装应用，升级后桌面直接可见');

  assert.ok(tools.includes('buddy://app/jump-jump/jump-jump.html'), '跳一跳窗口未注册');
  assert.ok(tools.includes('buddy://app/dash-runner/dash-runner.html'), '天天酷跑窗口未注册');
});

test('GAMES-2 游戏资源齐全、CSP 完整、零网络请求', () => {
  for (const [dir, html, js] of [
    ['jump-jump', 'jump-jump.html', 'jump-jump.js'],
    ['dash-runner', 'dash-runner.html', 'dash-runner.js']
  ]) {
    const base = path.join(ROOT, 'renderer', dir);
    assert.ok(fs.existsSync(path.join(base, html)), `${html} 缺失`);
    assert.ok(fs.existsSync(path.join(base, 'logic.js')), 'logic.js 缺失');
    assert.ok(fs.existsSync(path.join(base, js)), `${js} 缺失`);
    assert.ok(fs.existsSync(path.join(base, `${dir}.css`)), 'CSS 缺失');

    const page = read(`renderer/${dir}/${html}`);
    assert.ok(page.includes('Content-Security-Policy'), '必须保留 CSP');
    assert.ok(page.includes('script-src \'self\''), '脚本仅允许同源');
    assert.ok(page.includes('connect-src \'none\''), '不得开放网络');

    const script = read(`renderer/${dir}/${js}`);
    assert.ok(!script.includes('fetch('), '游戏不得联网');
    assert.ok(!script.includes('XMLHttpRequest'), '游戏不得联网');
    assert.ok(!script.includes('innerHTML'), '不得使用 innerHTML');
  }
});

test('GAMES-4 两款游戏的关闭按钮直接关闭当前窗口，最小化/最大化仍走白名单', () => {
  for (const [dir, js, target] of [
    ['jump-jump', 'jump-jump.js', 'jump-jump'],
    ['dash-runner', 'dash-runner.js', 'dash-runner']
  ]) {
    const source = read(`renderer/${dir}/${js}`);
    assert.match(source, /classList\.contains\('ui-win-close'\)\)\s*\{\s*window\.close\(\);\s*return;/);
    assert.ok(source.includes(`{ target: '${target}' }`), '窗口控制必须指定当前游戏');
    assert.doesNotMatch(source, /:\s*'windowClose'/, '关闭不得依赖缺失的 IPC 动作');
  }
  const ipc = read('main/ipc.js');
  assert.match(ipc, /case 'windowClose':[\s\S]*?win\.close\(\)/, '主进程必须补齐 windowClose 白名单');
});

test('GAMES-3 逻辑模块是浏览器与测试共用的同一份 UMD 文件', () => {
  for (const file of ['renderer/jump-jump/logic.js', 'renderer/dash-runner/logic.js']) {
    const source = read(file);
    assert.ok(source.includes('typeof module === \'object\' && module.exports'), `${file} 缺少 Node 导出`);
    assert.ok(source.includes('root.JumpJumpLogic') || source.includes('root.DashRunnerLogic'), `${file} 缺少浏览器导出`);
  }
});
