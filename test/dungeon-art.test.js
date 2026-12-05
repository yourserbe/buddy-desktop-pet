'use strict';

/**
 * v2.9.0 地牢美术升级契约测试：
 * - art.js 独立模块导出接口齐全
 * - 13 怪 / 6 Boss / 6 设施 / 宝箱 / 盟友均能绘制多边形造型
 * - 未知 id / null ctx 安全降级
 * - 难度数值按 PRD 提升（main/dungeon.js 单一事实源）
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

/** 把 ESM art.js 转成 CommonJS 后加载（零依赖、纯函数，可安全转换）。 */
function loadArt() {
  const src = read('renderer/dungeon/art.js');
  const cjs = src.replace(/^export function /gm, 'function ')
    + '\nmodule.exports = { drawFacility, drawHero, drawMonster, drawBoss, drawChest, drawAlly };';
  const m = new Module(path.join(ROOT, 'renderer/dungeon/art.cjs-test'));
  m.filename = path.join(ROOT, 'renderer/dungeon/art.cjs-test');
  m.paths = Module._nodeModulePaths(path.dirname(m.filename));
  m._compile(cjs, m.filename);
  return m.exports;
}

/** 记录所有 Canvas 调用的伪 ctx。 */
function fakeCtx() {
  const calls = { fill: 0, stroke: 0, moveTo: 0, lineTo: 0, arc: 0, save: 0, restore: 0, drawImage: 0, clip: 0 };
  const noop = (name) => (...args) => { if (name in calls) calls[name] += 1; return undefined; };
  const ctx = {
    calls,
    canvas: { width: 960, height: 540 },
    save: noop('save'), restore: noop('restore'),
    beginPath: noop('beginPath'), closePath: noop('closePath'),
    moveTo: noop('moveTo'), lineTo: noop('lineTo'), arc: noop('arc'), ellipse: noop('ellipse'),
    quadraticCurveTo: noop('quadraticCurveTo'), bezierCurveTo: noop('bezierCurveTo'),
    rect: noop('rect'), fill: noop('fill'), stroke: noop('stroke'), clip: noop('clip'),
    fillRect: noop('fillRect'), strokeRect: noop('strokeRect'), clearRect: noop('clearRect'),
    translate: noop('translate'), rotate: noop('rotate'), scale: noop('scale'),
    setTransform: noop('setTransform'), drawImage: noop('drawImage'), fillText: noop('fillText'),
    strokeText: noop('strokeText'), setLineDash: noop('setLineDash'),
    createRadialGradient: () => ({ addColorStop: noop('addColorStop') }),
    createLinearGradient: () => ({ addColorStop: noop('addColorStop') }),
    measureText: () => ({ width: 10 }),
    globalAlpha: 1, fillStyle: '', strokeStyle: '', lineWidth: 1, lineJoin: '', lineCap: '',
    font: '', textAlign: '', shadowBlur: 0, shadowColor: ''
  };
  return ctx;
}

const ART = loadArt();

test('art.js 导出接口齐全', () => {
  for (const fn of ['drawFacility', 'drawHero', 'drawMonster', 'drawBoss', 'drawChest', 'drawAlly']) {
    assert.equal(typeof ART[fn], 'function', `缺少导出 ${fn}`);
  }
});

test('13 种怪物造型：均绘制多边形（moveTo/lineTo），主体不靠 arc', () => {
  const ids = ['slime', 'goblin', 'archer', 'skeleton', 'bat', 'imp', 'mech', 'wolf', 'wisp', 'eye', 'shade', 'dragonkin', 'coreguard'];
  for (const id of ids) {
    const ctx = fakeCtx();
    ART.drawMonster(ctx, id, 100, 100, 14, { time: 1234, facing: 'right' });
    assert.ok(ctx.calls.moveTo >= 3, `${id} 应有多边形剪影（moveTo=${ctx.calls.moveTo}）`);
    assert.ok(ctx.calls.lineTo >= 3, `${id} 应有多边形边（lineTo=${ctx.calls.lineTo}）`);
    assert.ok(ctx.calls.arc <= 8, `${id} 的 arc 只能用于眼睛/光晕/细节（arc=${ctx.calls.arc}）`);
    assert.equal(ctx.calls.save, ctx.calls.restore, `${id} save/restore 必须配对`);
  }
});

test('6 Boss 造型：均绘制多边形，二阶段分支可用', () => {
  const ids = ['moss', 'bone', 'forge', 'frost', 'void', 'dragon'];
  for (const id of ids) {
    for (const phase2 of [false, true]) {
      const ctx = fakeCtx();
      ART.drawBoss(ctx, id, 200, 150, 36, { time: 900, phase2, color: '#7fd08a' });
      assert.ok(ctx.calls.moveTo >= 4, `${id} Boss 应有复杂剪影`);
      assert.ok(ctx.calls.arc <= 16, `${id} Boss arc 仅用于眼睛/光晕/细节（触须眼球允许更多局部圆）`);
      assert.equal(ctx.calls.save, ctx.calls.restore, `${id} Boss save/restore 配对`);
    }
  }
});

test('六设施造型：各自独立绘制，save/restore 配对', () => {
  const ids = ['lab', 'wheel', 'portal', 'chest', 'smithy', 'shrine'];
  for (const id of ids) {
    const ctx = fakeCtx();
    ART.drawFacility(ctx, id, 120, 100, 27, '#7c8cff', 500);
    assert.ok(ctx.calls.moveTo >= 2, `${id} 设施应有多边形造型`);
    assert.equal(ctx.calls.save, ctx.calls.restore, `${id} 设施 save/restore 配对`);
  }
});

test('宝箱 / 盟友 / 玩家造型：均可用且状态分支安全', () => {
  for (const big of [false, true]) {
    for (const opened of [false, true]) {
      const ctx = fakeCtx();
      ART.drawChest(ctx, 100, 100, 26, big, opened, 800);
      assert.ok(ctx.calls.moveTo >= 2, '宝箱应有箱体多边形');
      assert.equal(ctx.calls.save, ctx.calls.restore);
    }
  }
  for (const cow of [true, false]) {
    const ctx = fakeCtx();
    ART.drawAlly(ctx, { x: 50, y: 50, r: 16, cow, hp: 50, maxHp: 100, dead: false }, 500);
    assert.ok(ctx.calls.moveTo >= 2, '盟友应有多边形造型');
    assert.equal(ctx.calls.save, ctx.calls.restore);
  }
  const ctx = fakeCtx();
  ART.drawHero(ctx, 100, 100, 16, { aim: 0.5, blocking: true, stealth: false, time: 500, petImage: null, petName: '测试' });
  assert.ok(ctx.calls.moveTo >= 4, '玩家勇者应有多边形身体');
  assert.equal(ctx.calls.save, ctx.calls.restore);
});

test('未知 id / null ctx 安全降级，不抛错', () => {
  assert.doesNotThrow(() => ART.drawMonster(fakeCtx(), 'unknown', 0, 0, 14, {}));
  assert.doesNotThrow(() => ART.drawBoss(fakeCtx(), 'unknown', 0, 0, 36, {}));
  assert.doesNotThrow(() => ART.drawFacility(fakeCtx(), 'unknown', 0, 0, 27, '#fff', 0));
  assert.doesNotThrow(() => ART.drawMonster(null, 'slime', 0, 0, 14, {}));
  assert.doesNotThrow(() => ART.drawHero(null, 0, 0, 16, {}));
  assert.doesNotThrow(() => ART.drawAlly(fakeCtx(), null, 0));
});

test('源码纪律：art.js 中 arc() 仅用于局部细节（≤5 处）', () => {
  const src = read('renderer/dungeon/art.js');
  const arcCalls = (src.match(/\.arc\s*\(/g) || []).length;
  assert.ok(arcCalls <= 5, `art.js 的 arc 调用应极少（当前 ${arcCalls}）`);
});

test('v2.9.0 难度数值：怪物 / Boss / 地图系数按 PRD 提升', () => {
  const src = read('main/dungeon.js');
  // 首图史莱姆 28/5、Boss 苔藓巨像 368/14、地图 scale 1.15/4.8
  assert.match(src, /id: 'slime'[^}]*hp: 28, atk: 5/);
  assert.match(src, /moss: Object\.freeze\(\{[^}]*hp: 368, atk: 14/);
  assert.match(src, /id: 'moss', name: '苔藓回廊'[^}]*scale: 1\.15, reward: 1\.15/);
  assert.match(src, /id: 'dragon', name: '龙巢[^}]*scale: 4\.8, reward: 6\.0/);
});

test('v2.9.0 渲染层：dungeon.js 引入 art.js 并消费造型接口', () => {
  const src = read('renderer/dungeon/dungeon.js');
  for (const fn of ['drawFacility', 'drawHero', 'drawMonster', 'drawBoss', 'drawChest', 'drawAlly']) {
    assert.match(src, new RegExp(`import[^;]*${fn}[^;]*from '\\./art\\.js'`), `应引入 ${fn}`);
  }
  assert.match(src, /enemyFireMs: 1250/);
  assert.match(src, /bossSkillMs: 2700/);
  assert.match(src, /maxMobs: 11/);
  assert.match(src, /function bossArtId\(/);
});

test('v3.6.2：有桌宠立绘时立绘就是角色主体（drawImage 一次、不裁切、save/restore 配对）', () => {
  const ctx = fakeCtx();
  const petImage = { complete: true, naturalWidth: 64, naturalHeight: 64 };
  ART.drawHero(ctx, 100, 100, 16, { aim: 0.5, blocking: false, stealth: false, time: 500, petImage, petName: '测试' });
  assert.equal(ctx.calls.drawImage, 1, '立绘必须作为主体绘制一次');
  assert.equal(ctx.calls.clip, 0, '立绘模式不再用 facePts 裁切');
  assert.equal(ctx.calls.save, ctx.calls.restore, 'save/restore 必须配对');
  assert.ok(ctx.calls.moveTo >= 2, '地面阴影 / 武器仍用多边形');

  // 未加载完成的图片必须回退到多边形勇者，不能画破图。
  const broken = fakeCtx();
  ART.drawHero(broken, 100, 100, 16, { petImage: { complete: false, naturalWidth: 0, naturalHeight: 0 } });
  assert.equal(broken.calls.drawImage, 0, '未加载完成的立绘不得绘制');
  assert.ok(broken.calls.moveTo >= 4, '回退到多边形勇者');
  assert.equal(broken.calls.save, broken.calls.restore);
});
