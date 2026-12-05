'use strict';

/**
 * 雷霆战机「宝箱存放栏」单测（v1.6.3）。
 *
 * 规则：
 *  - 通关首通宝箱按关卡品质进入存放栏（青铜/白银/黄金/钻石/传奇）；
 *  - 开启时间分别为 60 秒 / 5 分钟 / 10 分钟 / 1 小时 / 3 小时，必须真实等待；
 *  - 存放栏最多 5 个，满了以后新宝箱折算金币钻石，绝不吞奖励；
 *  - 坏存档的宝箱条目全部过滤，最多保留 5 个，id 计数器不回退。
 *
 * 时钟与随机源均可注入，测试不依赖真实等待。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  createGameProgressService, CHESTS, CHEST_SLOTS, LEVEL_CHESTS, CHAPTERS, SAVE_VERSION
} = require('../main/game-progress');

function makeDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'thunder-chest-')); }

/** 写入自定义存档。 */
function writeSave(dir, save) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'save.json'), JSON.stringify(save));
}

function baseSave(overrides = {}) {
  return {
    version: SAVE_VERSION,
    coins: 10000,
    diamonds: 1000,
    planes: [{ uid: 'plane-1', id: 'r-falcon', level: 1, parts: [] }],
    parts: {},
    selectedUid: 'plane-1',
    levels: {},
    stats: { kills: 0, boxesOpened: 0, wins: 0 },
    chests: [],
    nextUid: 2,
    nextChestId: 1,
    ...overrides
  };
}

test('五档宝箱：解锁时间严格对应 60s / 5min / 10min / 1h / 3h', () => {
  assert.deepEqual(Object.keys(CHESTS), ['bronze', 'silver', 'gold', 'diamond', 'legendary']);
  assert.equal(CHESTS.bronze.unlockSeconds, 60);
  assert.equal(CHESTS.silver.unlockSeconds, 300);
  assert.equal(CHESTS.gold.unlockSeconds, 600);
  assert.equal(CHESTS.diamond.unlockSeconds, 3600);
  assert.equal(CHESTS.legendary.unlockSeconds, 10800);
  assert.equal(CHEST_SLOTS, 5, '存放栏固定 5 格');
  // 六章 60 关全部有宝箱映射；每 2 关升一档，第 10 关（Boss）必为传奇。
  assert.deepEqual(Object.keys(LEVEL_CHESTS).slice(0, 5), ['1-1', '1-2', '1-3', '1-4', '1-5']);
  assert.equal(Object.keys(LEVEL_CHESTS).length, 60, '6 章 × 10 关都要有首通宝箱');
  assert.equal(LEVEL_CHESTS['1-1'], 'bronze');
  assert.equal(LEVEL_CHESTS['1-2'], 'bronze');
  assert.equal(LEVEL_CHESTS['1-3'], 'silver');
  assert.equal(LEVEL_CHESTS['1-5'], 'gold');
  assert.equal(LEVEL_CHESTS['1-10'], 'legendary', '第一章 Boss 关给传奇宝箱');
  assert.equal(LEVEL_CHESTS['6-10'], 'legendary', '最终章 Boss 关给传奇宝箱');
});

test('首通前五关按新映射依次放进存放栏，readyAt 与品质时间一致', () => {
  const dir = makeDir();
  try {
    let clock = 1_700_000_000_000;
    const svc = createGameProgressService({ dir, now: () => clock });
    const expected = [
      ['1-1', 'bronze', 60], ['1-2', 'bronze', 60], ['1-3', 'silver', 300],
      ['1-4', 'silver', 300], ['1-5', 'gold', 600]
    ];
    for (let index = 0; index < expected.length; index += 1) {
      const [levelId, type, seconds] = expected[index];
      clock += 1000;
      const result = svc.finishLevel(levelId, { win: true, score: 1000, stars: 3, kills: 5 });
      assert.equal(result.reward.box, type, `${levelId} 应给 ${type}`);
      assert.equal(result.reward.chest.type, type);
      assert.equal(result.reward.chest.readyAt - result.reward.chest.createdAt, seconds * 1000);
      assert.equal(result.save.chests.length, index + 1);
    }
    const save = svc.get();
    assert.deepEqual(save.chests.map((c) => c.type),
      ['bronze', 'bronze', 'silver', 'silver', 'gold']);
    assert.equal(save.rules.chestSlots, 5);
    assert.deepEqual(Object.keys(save.catalog.chests).sort(),
      ['bronze', 'diamond', 'gold', 'legendary', 'silver']);
    assert.ok(Number.isFinite(save.serverNow), '下发 serverNow 供倒计时校准');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('未到开启时间一律拒绝；到点后可开启、释放栏位并产出合法奖励', () => {
  const dir = makeDir();
  try {
    let clock = 1_700_000_000_000;
    const svc = createGameProgressService({ dir, now: () => clock, random: () => 0.1 });
    const added = svc.addChest('bronze', 'test');
    const id = added.chest.id;
    assert.throws(() => svc.openChest(id), /还需 .*才能开启/);
    assert.equal(svc.get().chests.length, 1, '提前开启不得移除宝箱');

    clock += 59 * 1000;
    assert.throws(() => svc.openChest(id), /还需/);

    clock += 2 * 1000;
    const opened = svc.openChest(id);
    assert.equal(opened.ok, true);
    assert.equal(opened.reward.chestType, 'bronze');
    assert.equal(opened.reward.chestName, CHESTS.bronze.name);
    assert.ok(['plane', 'part'].includes(opened.reward.kind));
    assert.equal(opened.save.chests.length, 0, '开启后释放栏位');
    assert.equal(opened.save.stats.boxesOpened, 1);
    assert.throws(() => svc.openChest(id), /不存在或已开启/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('存放栏满 5 格：第 6 个宝箱折算金币钻石，不覆盖已有宝箱', () => {
  const dir = makeDir();
  try {
    const svc = createGameProgressService({ dir });
    for (let i = 0; i < 5; i += 1) {
      const result = svc.addChest('bronze', 'test');
      assert.equal(result.full, false);
      assert.equal(result.chest.type, 'bronze');
    }
    const before = svc.get();
    assert.equal(before.chests.length, 5);
    const sixth = svc.addChest('legendary', 'test');
    assert.equal(sixth.full, true);
    assert.equal(sixth.chest, null);
    assert.deepEqual(sixth.compensation, CHESTS.legendary.compensation);
    assert.equal(sixth.save.chests.length, 5);
    assert.equal(sixth.save.coins, before.coins + CHESTS.legendary.compensation.coins);
    assert.equal(sixth.save.diamonds, before.diamonds + CHESTS.legendary.compensation.diamonds);
    assert.ok(sixth.save.chests.every((c) => c.type === 'bronze'), '原有宝箱不能被覆盖');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('存放栏已满时首通：宝箱折算进金币钻石，通关进度照常记录', () => {
  const dir = makeDir();
  try {
    const svc = createGameProgressService({ dir });
    for (let i = 0; i < 5; i += 1) svc.addChest('bronze');
    const level = CHAPTERS[0].levels[0];
    const first = svc.finishLevel('1-1', { win: true, score: 3000, stars: 3, kills: 10 });
    assert.equal(first.reward.firstClear, true);
    assert.equal(first.reward.box, 'bronze');
    assert.equal(first.reward.chest, null);
    assert.equal(first.reward.chestOverflow, true);
    assert.deepEqual(first.reward.chestCompensation, CHESTS.bronze.compensation);
    assert.equal(first.save.chests.length, 5);
    assert.equal(first.save.levels['1-1'].cleared, true);
    assert.equal(first.reward.coins, level.coins + CHESTS.bronze.compensation.coins);
    assert.equal(first.reward.diamonds, level.diamonds + CHESTS.bronze.compensation.diamonds);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('重打已通关关卡不再发宝箱，失败也不发', () => {
  const dir = makeDir();
  try {
    const svc = createGameProgressService({ dir });
    svc.finishLevel('1-1', { win: true, score: 100, stars: 1 });
    const again = svc.finishLevel('1-1', { win: true, score: 200, stars: 2 });
    assert.equal(again.reward.box, '');
    assert.equal(again.reward.chest, null);
    assert.equal(again.save.chests.length, 1);

    const fail = svc.finishLevel('1-2', { win: false, score: 10 });
    assert.equal(fail.reward.box, '');
    assert.equal(fail.reward.chest, null);
    assert.equal(fail.save.chests.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('坏存档：非法宝箱过滤，id 计数器不回退', () => {
  const dir = makeDir();
  try {
    writeSave(dir, baseSave({
      chests: [
        { id: 'chest-9', type: 'bronze', createdAt: 1000, readyAt: 61000 },
        { id: 'evil', type: 'bronze', createdAt: 1000, readyAt: 61000 },
        { id: 'chest-2', type: 'not-a-chest', createdAt: 1000, readyAt: 61000 },
        { id: 'chest-3', type: 'gold', createdAt: 5000, readyAt: 1000 },
        { id: 'chest-10', type: 'silver', createdAt: 1000, readyAt: 301000 },
        { id: 'chest-10', type: 'bronze', createdAt: 1000, readyAt: 61000 }
      ],
      nextChestId: -3
    }));
    const svc = createGameProgressService({ dir });
    const save = svc.get();
    assert.equal(save.chests.length, 2, '非法 id / 未知品质 / 时间倒挂 / 重复 id 全部过滤');
    assert.deepEqual(save.chests.map((c) => c.id), ['chest-9', 'chest-10']);
    const added = svc.addChest('bronze');
    assert.equal(added.full, false);
    assert.equal(added.chest.id, 'chest-11', 'id 计数器不得被 -3 回退');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('坏存档塞入 8 个合法宝箱：最多保留 5 个', () => {
  const dir = makeDir();
  try {
    writeSave(dir, baseSave({
      chests: Array.from({ length: 8 }, (_, i) => ({
        id: `chest-${i + 20}`, type: 'silver', createdAt: 1000, readyAt: 301000
      }))
    }));
    const save = createGameProgressService({ dir }).get();
    assert.equal(save.chests.length, 5);
    assert.deepEqual(save.chests.map((c) => c.id),
      ['chest-20', 'chest-21', 'chest-22', 'chest-23', 'chest-24']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
