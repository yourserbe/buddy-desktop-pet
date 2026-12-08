'use strict';

/**
 * 雷霆战机增量（v3.0）数据层 / IPC / 静态 UI 契约回归。
 *
 * 覆盖 PRD §4.1–§4.8 的关键规则：十连原子性、概率表、熔炼/精炼产出、
 * 双机配方与兜底、三档难度倍率与独立进度、战神状态机、成就幂等，
 * 以及「IPC 通道不扩张、渲染层只读」的架构红线。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const {
  createGameProgressService,
  PLANES, MECHS, BOXES, CHAPTERS, SAVE_VERSION, LEVEL_IDS,
  DIFFICULTIES, MECH_RECIPES, SMELT, GAME_ACHIEVEMENTS,
  UNLOCK_HINTS, ACHIEVEMENT_COPY, ODDS_COPY,
  PLANE_MAX_LEVEL, MECH_MAX_LEVEL, CHEST_TIERS
} = require('../main/game-progress');

function makeDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'game-increment-')); }
function writeSave(dir, save) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'save.json'), JSON.stringify(save));
}
function baseSave(overrides = {}) {
  return {
    version: SAVE_VERSION,
    coins: 100000,
    diamonds: 10000,
    stardust: 10000,
    planes: [{ uid: 'plane-1', id: 'r-falcon', level: 1, parts: [] }],
    parts: {},
    selectedUid: 'plane-1',
    levels: {},
    stats: { kills: 0, boxesOpened: 0, wins: 0, smelted: 0, draw10: 0 },
    nextUid: 100,
    ...overrides
  };
}
function plane(uid, id, level, parts = []) { return { uid, id, level, parts }; }
function allNormalCleared() {
  return Object.fromEntries(Array.from(LEVEL_IDS, (id) => [id, { cleared: true, stars: 3, best: 9999 }]));
}
function allMechs() {
  return Object.keys(MECHS).filter((id) => id !== 'mech-wargod')
    .map((id, i) => plane(`mech-${i + 1}`, id, MECH_MAX_LEVEL));
}

/* ───────── 概率表与十连 ───────── */

test('v3.0 概率表：普通 SSR=3/UR=0，高级 SSR=40/UR=8，均严格低于现状', () => {
  assert.equal(BOXES.normal.weights.R, 75);
  assert.equal(BOXES.normal.weights.SR, 22);
  assert.equal(BOXES.normal.weights.SSR, 3);
  assert.equal(BOXES.normal.weights.UR, 0);
  assert.equal(BOXES.premium.weights.SR, 52);
  assert.equal(BOXES.premium.weights.SSR, 40);
  assert.equal(BOXES.premium.weights.UR, 8);
  assert.equal(Object.values(BOXES.normal.weights).reduce((a, b) => a + b, 0), 100);
  assert.equal(Object.values(BOXES.premium.weights).reduce((a, b) => a + b, 0), 100);
  assert.ok(BOXES.normal.weights.SSR < 5);
  assert.ok(BOXES.premium.weights.SSR < 45 && BOXES.premium.weights.UR < 15);
  // 单机型概率 = 稀有度权重/100 × (1-partChance) ÷ 3。
  const single = BOXES.premium.weights.UR / 100 * (1 - BOXES.premium.partChance) / 3;
  assert.equal(single, 0.02);
});

test('十连抽：一次扣费 ×10、10 张结果、统计与成就一次落盘', () => {
  const dir = makeDir();
  try {
    writeSave(dir, baseSave({ coins: 10000 }));
    const svc = createGameProgressService({ dir, random: () => 0 });
    const before = svc.get();
    const result = svc.openBox10('normal', 'coin');
    assert.equal(result.ok, true);
    assert.equal(result.cost, BOXES.normal.coinCost * 10);
    assert.equal(result.rewards.length, 10);
    assert.equal(result.save.stats.boxesOpened, before.stats.boxesOpened + 10);
    assert.equal(result.save.stats.draw10, 1);
    assert.equal(result.save.achievements['g-draw10'], true);
    // random=0 → R + 配件，附赠金币按下限，余额只扣一次十连价。
    const rewardCoins = result.rewards.reduce((sum, r) => sum + r.coins, 0);
    assert.equal(result.save.coins, 10000 - 2000 + rewardCoins);
    assert.equal(fs.existsSync(path.join(dir, 'save.json.tmp')), false);
    const persisted = JSON.parse(fs.readFileSync(path.join(dir, 'save.json'), 'utf8'));
    assert.equal(persisted.stats.draw10, 1, '十连必须原子落盘');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('十连抽：余额不足整体拒绝，不产生部分扣费或部分发放', () => {
  const dir = makeDir();
  try {
    writeSave(dir, baseSave({ coins: 1999 }));
    const svc = createGameProgressService({ dir, random: () => 0 });
    assert.throws(() => svc.openBox10('normal', 'coin'), /金币不足/);
    const save = svc.get();
    assert.equal(save.coins, 1999);
    assert.equal(save.planes.length, 1);
    assert.equal(save.stats.boxesOpened, 0);
    assert.equal(save.stats.draw10, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ───────── 熔炼与精炼 ───────── */

test('熔炼逐档校验：产出精确、出战机与机甲拒绝、stats.smelted 累加', () => {
  for (const [id, level, dust, coins] of [
    ['r-sparrow', 1, 20, 30],
    ['r-sparrow', 6, 70, 105],
    ['ur-blackbird', 6, 1050, 875]
  ]) {
    const dir = makeDir();
    try {
      writeSave(dir, baseSave({
        planes: [plane('plane-1', 'r-falcon', 1), plane('mat', id, level, ['chip-power'])],
        selectedUid: 'plane-1',
        parts: {},
        stardust: 0,
        coins: 100
      }));
      const svc = createGameProgressService({ dir });
      const result = svc.smeltPlane('mat');
      assert.equal(result.gain.stardust, dust);
      assert.equal(result.gain.coins, coins);
      assert.equal(result.save.coins, 100 + coins);
      assert.equal(result.save.stardust, dust);
      assert.equal(result.save.parts['chip-power'], 1, '配件退回库存');
      assert.equal(result.save.stats.smelted, 1);
      assert.equal(result.save.planes.length, 1);
      assert.throws(() => svc.smeltPlane('plane-1'), /出战飞机不可熔炼/);
      assert.throws(() => svc.smeltPlane('bad uid'), /不合法/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  const dir = makeDir();
  try {
    writeSave(dir, baseSave({
      planes: [plane('plane-1', 'r-falcon', 1), plane('m', 'mech-aegis', 1)],
      selectedUid: 'plane-1'
    }));
    const svc = createGameProgressService({ dir });
    assert.throws(() => svc.smeltPlane('m'), /机甲战机不可熔炼/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('精炼升级：星尘 40×Lv / 金币 120×Lv，Lv.6 封顶，资源不足拒绝', () => {
  const dir = makeDir();
  try {
    writeSave(dir, baseSave({
      planes: [plane('plane-1', 'r-falcon', 3), plane('mech', 'mech-aegis', 1)],
      stardust: 200, coins: 1000, selectedUid: 'plane-1'
    }));
    const svc = createGameProgressService({ dir });
    const result = svc.refinePlane('plane-1');
    assert.equal(result.plane.level, 4);
    assert.deepEqual(result.cost, { stardust: 120, coins: 360 });
    assert.equal(result.save.stardust, 80);
    assert.equal(result.save.coins, 640);
    assert.equal(result.save.quests.main.progress.upgrade, 1);
    assert.throws(() => svc.refinePlane('mech'), /机甲战机不可精炼/);
    writeSave(dir, baseSave({ planes: [plane('plane-1', 'r-falcon', 5)], stardust: 0, coins: 1000 }));
    assert.throws(() => svc.refinePlane('plane-1'), /星尘不足/);
    writeSave(dir, baseSave({ planes: [plane('plane-1', 'r-falcon', 6)], stardust: 999, coins: 999 }));
    assert.throws(() => svc.refinePlane('plane-1'), /已满级/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ───────── 配方与战神 ───────── */

test('机甲配方：6 配方优先命中，未命中沿用旧稀有度兜底', () => {
  assert.equal(MECH_RECIPES.length, 6);
  const pairs = [
    [['r-albatross', 'ssr-aurora'], 'mech-skyvault'],
    [['sr-peregrine', 'ur-blackbird'], 'mech-nightblade'],
    [['sr-lightning', 'ur-nova'], 'mech-thunderhell']
  ];
  for (const [[a, b], expected] of pairs) {
    const dir = makeDir();
    try {
      writeSave(dir, baseSave({
        planes: [plane('a', a, PLANE_MAX_LEVEL), plane('b', b, PLANE_MAX_LEVEL)],
        selectedUid: 'a'
      }));
      const svc = createGameProgressService({ dir });
      const result = svc.synthMech('b', 'a');
      assert.equal(result.plane.id, expected, `${a}+${b} 应命中配方`);
      assert.equal(result.recipe.mechId, expected);
      assert.ok(result.recipe.source);
      assert.equal(result.save.achievements['g-mech'], true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  const dir = makeDir();
  try {
    // ur-blackbird + r-falcon 不在任何配方里 → 旧兜底 UR→泰坦。
    writeSave(dir, baseSave({
      planes: [plane('a', 'ur-blackbird', PLANE_MAX_LEVEL), plane('b', 'r-falcon', PLANE_MAX_LEVEL)],
      selectedUid: 'a'
    }));
    const svc = createGameProgressService({ dir });
    const result = svc.synthMech('a', 'b');
    assert.equal(result.plane.id, 'mech-titan');
    assert.equal(result.recipe, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('战神：2 台满级机甲合成升 1 级，3 次到 Lv.3 解锁英雄并集齐特性', () => {
  const dir = makeDir();
  try {
    const planes = allMechs();
    writeSave(dir, baseSave({
      planes,
      selectedUid: planes[0].uid,
      unlocks: { hard: true, hero: false },
      wargod: { level: 0, fused: [] }
    }));
    const svc = createGameProgressService({ dir });
    for (let i = 0; i < 3; i += 1) {
      const result = svc.synthWargod(planes[i * 2].uid, planes[i * 2 + 1].uid);
      assert.equal(result.wargod.level, i + 1);
      assert.equal(result.plane.level, i + 1);
      assert.equal(result.save.wargod.fused.length, (i + 1) * 2);
    }
    const save = svc.get();
    assert.equal(save.wargod.level, 3);
    assert.equal(save.unlocks.hero, true);
    assert.equal(save.achievements['g-wargod'], true);
    assert.equal(save.planes.find((p) => p.id === 'mech-wargod').level, 3);
    assert.equal(new Set(save.wargod.fused).size, 6);
    assert.throws(() => svc.synthWargod('x', 'y'), /已满级/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('战神约束：困难未解锁拒绝，战神/未满级/已融合机甲不得作材料', () => {
  const dir = makeDir();
  try {
    const planes = allMechs();
    writeSave(dir, baseSave({ planes, selectedUid: planes[0].uid, unlocks: { hard: false, hero: false } }));
    const svc = createGameProgressService({ dir });
    assert.throws(() => svc.synthWargod(planes[0].uid, planes[1].uid), /解锁战神机甲合成/);
    writeSave(dir, baseSave({
      planes: planes.concat([plane('wg', 'mech-wargod', 1)]),
      selectedUid: planes[0].uid,
      wargod: { level: 1, fused: ['mech-aegis', 'mech-raven'] },
      unlocks: { hard: true, hero: false }
    }));
    assert.throws(() => svc.synthWargod('wg', planes[0].uid), /战神不能作为合成材料/);
    assert.throws(() => svc.synthWargod(planes[0].uid, planes[0].uid), /两台不同/);
    assert.throws(() => svc.synthWargod('missing', planes[1].uid), /没有找到机甲/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ───────── 难度与存档迁移 ───────── */

test('v1→v2 迁移：旧扁平 levels 进入 normal 档并镜像，新字段补齐', () => {
  const dir = makeDir();
  try {
    writeSave(dir, {
      version: 1, coins: 1234, diamonds: 56,
      planes: [plane('plane-1', 'r-falcon', 2)],
      selectedUid: 'plane-1',
      levels: { '1-1': { cleared: true, stars: 3, best: 888 } },
      stats: { kills: 7, boxesOpened: 3, wins: 1 }
    });
    const save = createGameProgressService({ dir }).get();
    assert.equal(save.version, 2);
    assert.equal(save.coins, 1234);
    assert.equal(save.levelsByDifficulty.normal['1-1'].cleared, true);
    assert.deepEqual(save.levelsByDifficulty.hard, {});
    assert.deepEqual(save.levelsByDifficulty.hero, {});
    assert.equal(save.levels['1-1'].stars, 3);
    assert.equal(save.stardust, 0);
    assert.deepEqual(save.wargod, { level: 0, fused: [] });
    assert.deepEqual(save.unlocks, { hard: false, hero: false });
    assert.equal(save.achievements['g-sortie'], true);
    assert.equal(save.catalog.difficulty.hero.rewardMul, 15);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('难度：普通 60 关全清才解锁困难；锁定档拒绝结算并弹逐字文案', () => {
  const dir = makeDir();
  try {
    const svc = createGameProgressService({ dir });
    assert.throws(() => svc.finishLevel('1-1', { win: true, score: 1, difficulty: 'hard' }),
      new RegExp(UNLOCK_HINTS.hard.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    for (const id of LEVEL_IDS) svc.finishLevel(id, { win: true, score: 10, stars: 3 });
    assert.equal(svc.get().unlocks.hard, true);
    assert.equal(svc.get().unlocks.hero, false);
    assert.equal(svc.get().achievements['g-normal'], true);
    const result = svc.finishLevel('1-1', { win: true, score: 10, difficulty: 'hard' });
    assert.equal(result.reward.difficulty, 'hard');
    assert.equal(result.reward.multiplier, 3);
    assert.equal(result.reward.chestTierBonus, 1);
    assert.equal(result.reward.box, CHEST_TIERS[CHEST_TIERS.indexOf('bronze') + 1]);
    assert.equal(result.save.levelsByDifficulty.hard['1-1'].cleared, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('难度：各档进度独立、奖励 ×3/×15、宝箱品质 +1/+2 封顶传奇、高难任务去重', () => {
  const dir = makeDir();
  try {
    const levels = allNormalCleared();
    writeSave(dir, baseSave({
      levels,
      unlocks: { hard: true, hero: true },
      wargod: { level: 3, fused: ['mech-aegis', 'mech-raven', 'mech-titan', 'mech-skyvault', 'mech-nightblade', 'mech-thunderhell'] },
      planes: [plane('plane-1', 'r-falcon', 1), plane('wg', 'mech-wargod', 3)],
      chests: []
    }));
    const svc = createGameProgressService({ dir });
    const lv = CHAPTERS[0].levels[0];
    const hard = svc.finishLevel('1-1', { win: true, score: 100, stars: 3, difficulty: 'hard' });
    assert.equal(hard.reward.coins, lv.coins * 3);
    assert.equal(hard.reward.diamonds, lv.diamonds * 3);
    assert.equal(hard.reward.exp, (30 + 30 + 20) * 3);
    assert.equal(hard.reward.box, 'silver');
    const hero = svc.finishLevel('1-1', { win: true, score: 100, stars: 3, difficulty: 'hero' });
    assert.equal(hero.reward.coins, lv.coins * 15);
    assert.equal(hero.reward.box, 'gold', '青铜 +2 档 = 黄金');
    const beforeClear = svc.get().quests.main.progress.levelClear;
    svc.finishLevel('1-1', { win: true, score: 100, difficulty: 'hard' });
    assert.equal(svc.get().quests.main.progress.levelClear, beforeClear, '高难重打不得重复计入任务');
    assert.equal(svc.finishLevel('1-1', { win: false, score: 0, difficulty: 'hard' }).reward.coins,
      Math.floor(lv.coins * 0.2 * 3));
    assert.equal(svc.get().levelsByDifficulty.hero['1-1'].cleared, true);
    assert.equal(svc.get().levels['1-1'].stars, 3, '高难度不得污染 normal 镜像');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('宝箱升档封顶传奇：首通仍只发 1 个，突破倍率不放大存放数量', () => {
  const dir = makeDir();
  try {
    writeSave(dir, baseSave({
      levels: allNormalCleared(),
      unlocks: { hard: true, hero: true },
      wargod: { level: 3, fused: [] },
      planes: [plane('plane-1', 'r-falcon', 1), plane('wg', 'mech-wargod', 3)],
      chests: []
    }));
    const svc = createGameProgressService({ dir });
    const result = svc.finishLevel('6-10', { win: true, score: 1, difficulty: 'hero' });
    assert.equal(result.reward.box, 'legendary');
    assert.equal(result.save.chests.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('成就幂等：只写 true 不写 false，重复达成不改写达成时间', () => {
  const dir = makeDir();
  try {
    const svc = createGameProgressService({ dir });
    svc.finishLevel('1-1', { win: true, score: 100 });
    const first = svc.get();
    assert.equal(first.achievements['g-sortie'], true);
    assert.ok(first.achievedAt['g-sortie']);
    svc.finishLevel('1-1', { win: true, score: 200 });
    const again = svc.get();
    assert.equal(again.achievedAt['g-sortie'], first.achievedAt['g-sortie']);
    assert.equal(GAME_ACHIEVEMENTS.length, 9);
    assert.equal(GAME_ACHIEVEMENTS.find((a) => a.id === 'g-first-player').rare, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ───────── IPC：白名单扩展但不扩张通道 ───────── */

/** 在 electron 桩下加载模块。 */
function loadWithElectron(relativePath, electronMock) {
  const resolved = require.resolve(path.join(ROOT, relativePath));
  delete require.cache[resolved];
  const originalLoad = Module._load;
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === 'electron') return electronMock;
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    return require(resolved);
  } finally {
    Module._load = originalLoad;
  }
}
function makeIpcMain() {
  const handlers = new Map();
  return {
    handlers,
    handle(channel, fn) { handlers.set(channel, fn); },
    removeHandler(channel) { handlers.delete(channel); }
  };
}
function makeDeps(extra = {}) {
  return Object.assign({
    winMgr: { send() {}, moveBy() {}, drop: () => ({}), restore() {}, hideToTray() {}, openPanel() {} },
    store: {
      getSettings: () => ({ ai: { apiKey: '', model: '' }, indexDirs: [] }),
      maskSettings: () => ({ hasKey: false })
    },
    files: { status: () => ({ count: 0 }), search: () => [], rebuild: async () => ({ count: 0 }), open: async () => {} },
    todos: { list: () => [], add: () => ({}), toggle: () => ({}), remove: () => {} },
    ai: { chat: async () => ({}) }
  }, extra);
}

test('IPC：4 个新动作进白名单，未知动作仍 E_INVALID_ARG，通道数 89', async () => {
  const { IPC } = require('../main/constants');
  const ipcMain = makeIpcMain();
  const { registerAll } = loadWithElectron('main/ipc.js', { ipcMain });
  const dir = makeDir();
  try {
    const game = createGameProgressService({ dir, random: () => 0 });
    writeSave(dir, baseSave({ coins: 10000, diamonds: 1000, stardust: 1000 }));
    registerAll(makeDeps({ gameProgress: game }));
    assert.equal(Object.values(IPC).length, 106);
    const invoke = async (action, payload) => ipcMain.handlers.get(IPC.GAME_ACTION)({}, Object.assign({ action }, payload));
    const ten = await invoke('boxOpen10', { boxId: 'normal', currency: 'coin' });
    assert.equal(ten.ok, true);
    assert.equal(ten.data.rewards.length, 10);
    const bad = await invoke('unknownAction', {});
    assert.equal(bad.ok, false);
    assert.equal(bad.error.code, 'E_INVALID_ARG');
    for (const action of ['boxOpen10', 'smeltPlane', 'refinePlane', 'synthWargod']) {
      assert.ok(read('main/ipc.js').includes(`case '${action}'`));
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('IPC：companion:action state 只读聚合 game 9 项 + dungeon 17 项成就', async () => {
  const { IPC } = require('../main/constants');
  const ipcMain = makeIpcMain();
  const { registerAll } = loadWithElectron('main/ipc.js', { ipcMain });
  const dir = makeDir();
  try {
    const game = createGameProgressService({ dir });
    const dungeonDefs = Array.from({ length: 17 }, (_, i) => ({ id: `d${i}`, name: `D${i}` }));
    registerAll(makeDeps({
      gameProgress: game,
      companion: { state: () => ({ today: '2026-12-03', items: [] }) },
      dungeon: { state: () => ({ catalog: { achievements: dungeonDefs }, save: { achievements: { d0: true }, stats: {} } }) }
    }));
    const result = await ipcMain.handlers.get(IPC.COMPANION_ACTION)({}, { action: 'state' });
    assert.equal(result.ok, true);
    const data = result.data;
    assert.ok(data.state, '原 companion state 不得丢失');
    assert.equal(data.achievements.game.definitions.length, 9);
    assert.equal(data.achievements.game.progress.total, 180);
    assert.equal(data.achievements.dungeon.definitions.length, 17);
    assert.equal(data.achievements.dungeon.flags.d0, true);
    assert.equal(data.achievements.game.copy.rareBadge, ACHIEVEMENT_COPY.rareBadge);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ───────── 渲染层静态契约（只读、零硬编码） ───────── */

test('渲染层：概率/解锁/成就文案全部由 catalog 下发，渲染层零写盘', () => {
  const game = read('renderer/game/game.js');
  const companion = read('renderer/companion/companion.js');
  const html = read('renderer/game/game.html');
  for (const id of ['difficulty-bar', 'shop-odds', 'odds-modal', 'box10-modal', 'smelt-modal', 'wargod-panel']) {
    assert.ok(html.includes(`id="${id}"`), `游戏 UI 缺少 #${id}`);
  }
  assert.match(game, /save\.catalog\.boxes/, '概率必须来自 catalog');
  assert.match(game, /save\.catalog\.unlockHints/, '解锁提示必须来自 catalog');
  assert.match(game, /save\.catalog\.smelt/, '熔炼/精炼消耗必须来自 catalog');
  assert.match(game, /'boxOpen10'/, '十连走白名单动作');
  assert.match(game, /API\.gameAction\('smeltPlane'/);
  assert.match(game, /API\.gameAction\('refinePlane'/);
  assert.match(game, /API\.gameAction\('synthWargod'/);
  assert.match(game, /difficulty: battle\.difficulty/, '结算回传难度');
  assert.ok(ODDS_COPY.duplicate.includes('10 钻石'));
  assert.match(companion, /achievements: \(\) => currentAchievements/, 'QA 钩子暴露只读成就');
  assert.ok(!/companionAction\('(state|checkin|gift|interact)'[^\n]*achievement/.test(companion), '成就页不得写存档');
});

test('绘制器：7 台原创人形机甲共用机械骨架，战神三级结构完整', () => {
  const ships = read('renderer/game/ships.js');
  const game = read('renderer/game/game.js');
  for (const shape of ['albatross', 'peregrine', 'aurora', 'blackbird',
    'skyvault', 'nightblade', 'thunderhell', 'wargod']) {
    assert.ok(ships.includes(`${shape}: draw`), `缺少 ${shape} 绘制登记`);
  }
  for (const shape of ['aegis', 'raven', 'titan', 'skyvault', 'nightblade', 'thunderhell', 'wargod']) {
    assert.ok(ships.includes(`${shape}: draw`), `缺少 ${shape} 绘制登记`);
  }
  for (const helper of ['armor', 'joint', 'plate', 'mechHead', 'mechTorso', 'mechArms', 'mechLegs', 'mechGlow']) {
    assert.ok(ships.includes(`function ${helper}(`), `人形机甲缺少共享助手 ${helper}`);
  }
  const wargod = ships.match(/function drawWargod\([\s\S]*?\n\}/)[0];
  for (const contract of [/level >= 2/, /level >= 3/, /mechHead/, /mechTorso/, /mechArms/, /mechLegs/, /const flames = level >= 3 \? 6 : 2/, /c\.scale\(0\.62, 0\.62\)/]) {
    assert.match(wargod, contract, '战神需保留分级融合与完整人形结构');
  }
  assert.match(ships, /1\.25 \+ 0\.15 \* \(wargodLevel - 1\)/, '战神体型公式');
  assert.match(ships, /SHAPE_DRAWERS\[base\.shape\] \|\| drawFalcon/, '未知机型回落猎鹰');
  assert.match(game, /scale: isMech \? 0\.66 : 1\.12/, '72px 图鉴机甲需收紧缩放保留脚部边距');
  assert.match(game, /scale: isMech \? size \/ 106 : size \/ 62/, '机库机甲小图需按含焰包围盒缩放');
  for (const id of Object.keys(PLANES).concat(Object.keys(MECHS))) {
    assert.ok(ships.includes(`'${id}':`), `绘制元信息缺少 ${id}`);
  }
  assert.equal(DIFFICULTIES.hero.hpMul, 15);
  assert.equal(DIFFICULTIES.hard.rewardMul, 3);
  assert.equal(SMELT.refine.maxLevel, PLANE_MAX_LEVEL);
});
