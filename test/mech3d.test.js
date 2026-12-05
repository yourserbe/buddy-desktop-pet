'use strict';

/**
 * 原创 3D 机甲款式回归（智能化升级增量 U06 / U07）：
 *  - MECH_PRESETS 四款齐全且与主/渲染两侧 STYLE3D_IDS 键集合一致；
 *  - 非法款式回落默认款；经典款保留 orb 分支；接口签名不变；
 *  - IP 红线：源码 / UI / README 无第三方 IP 词，且出现「原创形象，非官方授权角色」；
 *  - 切款式 dispose + 重建、2D 懒加载纪律与 loadGLB 扩展位均由源码断言把守。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const { STYLE3D_IDS, DEFAULT_STYLE3D: MAIN_DEFAULT_STYLE3D } = require('../main/constants');

/**
 * 读取项目内文本文件。
 * @param {string} relative 相对项目根目录路径
 * @returns {string} 文件内容
 */
function read(relative) {
  return fs.readFileSync(path.join(ROOT, relative), 'utf8');
}

const BUDDY3D_SOURCE = read('renderer/pet/buddy3d.js');
const PET_SOURCE = read('renderer/pet/pet.js');
const SETTINGS_SOURCE = read('renderer/panel/settings.js');
const PANEL_HTML = read('renderer/panel/panel.html');
const README = read('README.md');

/** 第三方 IP 词红线（任何源码 / 文案都不允许出现）。 */
const IP_WORDS = ['变形金刚', 'Transformers', 'transformers', 'Hasbro', 'Optimus', '擎天柱', '威震天', '大黄蜂'];

test('MECH_PRESETS：四款齐全，键集合与主/渲染两侧 STYLE3D_IDS 逐字一致', async () => {
  const { MECH_PRESETS, DEFAULT_STYLE3D, resolveMechPreset } = await import('../renderer/pet/buddy3d.js');
  const ui = await import('../renderer/shared/ui.js');

  const keys = Object.keys(MECH_PRESETS);
  assert.ok(keys.length >= 4, '款式不应少于 4 款');
  assert.deepEqual([...keys].sort(), [...STYLE3D_IDS].sort());
  assert.deepEqual([...keys].sort(), [...ui.STYLE3D_IDS].sort());
  assert.equal(DEFAULT_STYLE3D, 'vanguard-blue');
  assert.equal(MAIN_DEFAULT_STYLE3D, 'vanguard-blue');
  assert.equal(ui.DEFAULT_STYLE3D, 'vanguard-blue');
  assert.equal(Object.isFrozen(MECH_PRESETS), true);

  for (const id of STYLE3D_IDS) {
    const preset = MECH_PRESETS[id];
    assert.equal(preset.id, id);
    assert.ok(typeof preset.label === 'string' && preset.label.length > 0);
    assert.equal(typeof preset.bodyColor, 'number');
    assert.equal(typeof preset.glowColor, 'number');
    assert.ok(['antenna', 'visor', 'orb'].includes(preset.headStyle));
    assert.ok(['plate', 'blade', 'cloak', 'none'].includes(preset.shoulderStyle));
    assert.ok(['mech', 'orb'].includes(preset.shape));
  }
  // 经典款必须保留旧紫色球造型，老用户零感知。
  assert.equal(MECH_PRESETS['classic-purple'].shape, 'orb');
  assert.equal(MECH_PRESETS['classic-purple'].bodyColor, 0x7c8cff);

  // 非法 / 缺省款式统一回落默认款。
  assert.equal(resolveMechPreset().id, 'vanguard-blue');
  assert.equal(resolveMechPreset({}).id, 'vanguard-blue');
  assert.equal(resolveMechPreset({ style3d: 'not-a-mech' }).id, 'vanguard-blue');
  assert.equal(resolveMechPreset({ style3d: '__proto__' }).id, 'vanguard-blue');
  assert.equal(resolveMechPreset({ style3d: 'strike-red' }).id, 'strike-red');
});

test('原创机甲用 Three.js 内置几何体拼装，接口签名与 loadGLB 扩展位不变', () => {
  for (const geometry of [
    'BoxGeometry', 'CylinderGeometry', 'CapsuleGeometry', 'SphereGeometry', 'TorusGeometry'
  ]) {
    assert.ok(BUDDY3D_SOURCE.includes(`THREE.${geometry}`), `缺少内置几何体 ${geometry}`);
  }
  assert.ok(BUDDY3D_SOURCE.includes('function mesh(geometry, material)'), 'mesh() 注册机制必须保留');
  assert.ok(BUDDY3D_SOURCE.includes('function buildOrb(p)'), '经典 orb 分支必须保留');
  assert.ok(BUDDY3D_SOURCE.includes('function buildMech(p)'), '原创机甲分支必须存在');
  assert.ok(BUDDY3D_SOURCE.includes("return { rotateBy, playEmote, dispose, loadGLB, setSize };"),
    '对外接口签名不得改变');
  assert.ok(BUDDY3D_SOURCE.includes("import('three/addons/loaders/GLTFLoader.js')"), 'loadGLB 扩展位保留');
  assert.ok(BUDDY3D_SOURCE.includes('requestAnimationFrame(renderFrame)'), '待机动画帧保留');
  assert.ok(!/from\s+['"]three\/examples/.test(BUDDY3D_SOURCE), '不引入额外资产或示例模块');
});

test('切款式 dispose + 重建、同款不重建、ensurePromise 串行化', () => {
  assert.ok(PET_SOURCE.includes('let currentStyle3d = null'), 'pet.js 必须记录当前款式');
  assert.ok(PET_SOURCE.includes('currentStyle3d !== nextStyle3d'), '仅款式变化才重建');
  assert.ok(PET_SOURCE.includes('buddy3d.dispose()'), '重建前必须释放旧场景');
  assert.ok(PET_SOURCE.includes('ensurePromise = null'), '重建时重置并发保护');
  assert.ok(PET_SOURCE.includes('styleGeneration'), '快速切换需有代次保护防泄漏');
  assert.ok(PET_SOURCE.includes('{ style3d: currentStyle3d }'), '创建时必须传入款式');
  assert.ok(PET_SOURCE.includes('await import(\'./buddy3d.js\')'), '3D 仍为唯一动态 import');
});

test('IP 红线：代码 / UI / README 无第三方 IP 词，且声明原创非官方授权', () => {
  for (const [name, source] of [
    ['buddy3d.js', BUDDY3D_SOURCE],
    ['settings.js', SETTINGS_SOURCE],
    ['panel.html', PANEL_HTML],
    ['README.md', README]
  ]) {
    for (const word of IP_WORDS) {
      assert.ok(!source.includes(word), `${name} 不得出现 IP 词：${word}`);
    }
  }
  assert.ok(README.includes('原创设计，非官方授权角色'), 'README 必须出现原创声明');
  assert.ok(PANEL_HTML.includes('非官方授权角色'), '设置面板必须出现原创声明');
  assert.ok(BUDDY3D_SOURCE.includes('原创机甲风格，非官方授权角色'), '模块头部必须出现原创声明');

  // 款式卡用 data-style3d，绝不新增 data-skin 卡片（pet-name.test.js:71 四卡断言）。
  const styleCards = [...PANEL_HTML.matchAll(/data-style3d="([^"]+)"/g)].map((item) => item[1]);
  assert.equal(styleCards.length, 4);
  assert.deepEqual([...styleCards].sort(), [...STYLE3D_IDS].sort());
});
