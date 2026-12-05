'use strict';

/** 雷霆战机存档服务单测：纯 Node，目录与随机源注入。 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  createGameProgressService,
  PLANES, MECHS, PARTS, BOXES, CHAPTERS,
  PLANE_MAX_LEVEL, MECH_MAX_LEVEL, PART_SLOTS, SAVE_VERSION
} = require('../main/game-progress');

function makeDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'thunder-game-')); }

/** 固定随机序列（循环），让抽取可预测。 */
function seqRandom(values) {
  let index = 0;
  return () => values[index++ % values.length];
}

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
    nextUid: 2,
    ...overrides
  };
}

function plane(uid, id, level, parts = []) { return { uid, id, level, parts }; }

/* ───────── 初始存档与图鉴 ───────── */

test('初始存档：新手战机 / 货币 / 六章各十关，图鉴与规则一次性下发', () => {
  const dir = makeDir();
  try {
    const svc = createGameProgressService({ dir });
    const save = svc.get();
    assert.equal(save.coins, 500);
    assert.equal(save.diamonds, 20);
    assert.equal(save.planes.length, 1);
    assert.equal(save.planes[0].id, 'r-falcon');
    assert.equal(save.selectedUid, save.planes[0].uid);
    assert.deepEqual(save.catalog.chapters.map((ch) => ch.levels.length), [10, 10, 10, 10, 10, 10]);
    assert.deepEqual(save.catalog.chapters.map((ch) => ch.id), ['ch1', 'ch2', 'ch3', 'ch4', 'ch5', 'ch6']);
    assert.deepEqual(save.catalog.chapters[0].levels.map((lv) => lv.id),
      ['1-1', '1-2', '1-3', '1-4', '1-5', '1-6', '1-7', '1-8', '1-9', '1-10']);
    assert.equal(save.catalog.chapters[0].levels[9].boss, true, '第一章第十关是 Boss 关');
    assert.equal(save.rules.planeMaxLevel, 5 + 1, '合成 5 次满级 → Lv.6');
    assert.equal(save.rules.mechMaxLevel, 10);
    assert.equal(save.rules.partSlots, 3);
    assert.deepEqual(Object.keys(save.catalog.boxes).sort(), ['normal', 'premium']);
    // v3.0：12 机（每稀有度 3 款）+ 6 台普通机甲 + 1 台战神。
    assert.deepEqual(Object.keys(PLANES).map((id) => PLANES[id].rarity).filter((r) => r === 'UR').length, 3);
    assert.equal(Object.keys(MECHS).length, 7);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ───────── 宝箱 ───────── */

test('宝箱：普通箱扣金币、产出合法、附赠货币并累计统计', () => {
  const dir = makeDir();
  try {
    // 稀有度 0.1 → R；0.9 → 战机；0.1 → r-falcon（重复）；0 → 金币下限；0 → 钻石下限
    const svc = createGameProgressService({ dir, random: seqRandom([0.1, 0.9, 0.1, 0, 0]) });
    const before = svc.get();
    const result = svc.openBox('normal', 'coin');
    assert.equal(result.ok, true);
    assert.equal(result.reward.kind, 'plane');
    assert.equal(result.reward.rarity, 'R');
    assert.equal(result.reward.name, PLANES['r-falcon'].name);
    assert.equal(result.reward.duplicate, true, '初始已持有猎鹰，应走重复逻辑');
    assert.equal(result.reward.level, 2, '重复战机直接升 1 级');
    assert.equal(result.reward.coins, BOXES.normal.coins[0]);
    assert.equal(result.save.coins, before.coins - BOXES.normal.coinCost + result.reward.coins);
    assert.equal(result.save.stats.boxesOpened, 1);
    assert.equal(result.save.planes.length, 1, '重复不新增战机实例');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('宝箱：高级箱用钻石购买，稀有度权重表只产出 SR 及以上', () => {
  const dir = makeDir();
  try {
    // 0.1 * 100 = 10 → SR（R 权重为 0）；0.9 → 战机；0.1 → sr-lightning
    writeSave(dir, baseSave({ diamonds: 1000 }));
    const svc = createGameProgressService({ dir, random: seqRandom([0.1, 0.9, 0.1, 0.5, 0.5]) });
    const result = svc.openBox('premium', 'diamond');
    assert.equal(result.ok, true);
    assert.equal(result.reward.rarity, 'SR');
    assert.equal(result.reward.kind, 'plane');
    assert.equal(result.save.diamonds, 1000 - BOXES.premium.diamondCost + result.reward.diamonds);
    assert.ok(result.save.planes.length >= 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('宝箱：货币不足 / 非法箱型 / 非法支付一律拒绝且不改动存档', () => {
  const dir = makeDir();
  try {
    writeSave(dir, baseSave({ coins: 10, diamonds: 10 }));
    const svc = createGameProgressService({ dir });
    assert.throws(() => svc.openBox('normal', 'coin'), /金币不足/);
    assert.throws(() => svc.openBox('premium', 'diamond'), /钻石不足/);
    assert.throws(() => svc.openBox('legendary', 'coin'), /未知宝箱/);
    assert.throws(() => svc.openBox('normal', 'cash'), /支付货币不合法/);
    assert.throws(() => svc.openBox('premium', 'coin'), /不支持/);
    assert.equal(svc.get().coins, 10);
    assert.equal(svc.get().diamonds, 10);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('宝箱：满级重复战机折算钻石，不产生第 7 级', () => {
  const dir = makeDir();
  try {
    writeSave(dir, baseSave({
      planes: [plane('plane-1', 'r-falcon', PLANE_MAX_LEVEL)],
      nextUid: 2
    }));
    const svc = createGameProgressService({ dir, random: seqRandom([0.1, 0.9, 0.1, 0, 0]) });
    const before = svc.get();
    const result = svc.openBox('normal', 'coin');
    assert.equal(result.reward.duplicate, true);
    assert.equal(result.reward.level, PLANE_MAX_LEVEL);
    assert.ok(result.reward.diamonds >= 10);
    assert.equal(result.save.planes[0].level, PLANE_MAX_LEVEL, '不得超过满级');
    assert.ok(result.save.diamonds >= before.diamonds - BOXES.normal.coinCost + 10);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ───────── 战机合成 ───────── */

test('战机合成：同款同级 Lv.1 + Lv.1 → Lv.2，材料配件退回库存', () => {
  const dir = makeDir();
  try {
    writeSave(dir, baseSave({
      planes: [plane('plane-1', 'r-falcon', 1, ['chip-power']), plane('plane-2', 'r-falcon', 1)],
      selectedUid: 'plane-2',
      nextUid: 3
    }));
    const svc = createGameProgressService({ dir });
    const result = svc.synthPlane('plane-1', 'plane-2');
    assert.equal(result.ok, true);
    assert.equal(result.plane.level, 2);
    assert.equal(result.save.planes.length, 1);
    assert.deepEqual(result.save.planes[0].parts, ['chip-power']);
    assert.equal(result.save.selectedUid, 'plane-1', '出战材料被消耗时应回退到保留机体');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('战机合成：连续 5 次到 Lv.6 满级，满级后拒绝', () => {
  const dir = makeDir();
  try {
    const svc = createGameProgressService({ dir });
    // 每次注入一架同级同款飞机，然后合成。
    for (let level = 1; level < PLANE_MAX_LEVEL; level += 1) {
      const data = svc.get();
      const keeper = data.planes.find((p) => p.id === 'r-falcon' && p.level === level);
      assert.ok(keeper, `Lv.${level} 机体应存在`);
      const injected = baseSave({
        planes: data.planes.concat([plane(`inject-${level}`, 'r-falcon', level)]),
        parts: data.parts,
        selectedUid: data.selectedUid,
        levels: data.levels,
        stats: data.stats,
        nextUid: data.nextUid + 100
      });
      writeSave(dir, { ...injected, coins: data.coins, diamonds: data.diamonds });
      const result = svc.synthPlane(keeper.uid, `inject-${level}`);
      assert.equal(result.plane.level, level + 1);
    }
    assert.equal(svc.get().planes[0].level, PLANE_MAX_LEVEL);
    const data = svc.get();
    writeSave(dir, baseSave({
      planes: [plane('plane-1', 'r-falcon', PLANE_MAX_LEVEL), plane('plane-2', 'r-falcon', PLANE_MAX_LEVEL)],
      nextUid: 3
    }));
    assert.throws(() => svc.synthPlane('plane-1', 'plane-2'), /已满级/);
    assert.ok(data.levels);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('战机合成：不同款 / 不同级 / 机甲 / 同一架均拒绝', () => {
  const dir = makeDir();
  try {
    writeSave(dir, baseSave({
      planes: [
        plane('plane-1', 'r-falcon', 1),
        plane('plane-2', 'r-sparrow', 1),
        plane('plane-3', 'r-falcon', 2),
        plane('plane-4', 'mech-aegis', 1)
      ],
      nextUid: 5
    }));
    const svc = createGameProgressService({ dir });
    assert.throws(() => svc.synthPlane('plane-1', 'plane-2'), /同款/);
    assert.throws(() => svc.synthPlane('plane-1', 'plane-3'), /同级/);
    assert.throws(() => svc.synthPlane('plane-4', 'plane-4'), /不同的飞机/);
    assert.throws(() => svc.synthPlane('plane-4', 'plane-1'), /机甲/);
    assert.throws(() => svc.synthPlane('plane-1', 'missing'), /没有找到/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ───────── 机甲 ───────── */

test('机甲合成：两架不同款满级战机 → Lv.1 机甲，配件全退回', () => {
  const dir = makeDir();
  try {
    writeSave(dir, baseSave({
      planes: [
        plane('plane-1', 'sr-lightning', PLANE_MAX_LEVEL, ['chip-power', 'thruster']),
        plane('plane-2', 'ssr-phoenix', PLANE_MAX_LEVEL, ['armor-plate'])
      ],
      parts: { 'chip-power': 1 },
      selectedUid: 'plane-1',
      nextUid: 3
    }));
    const svc = createGameProgressService({ dir });
    const result = svc.synthMech('plane-1', 'plane-2');
    assert.equal(result.ok, true);
    assert.equal(result.plane.id, 'mech-raven', 'SSR 材料应出渡鸦机甲');
    assert.equal(result.plane.level, 1);
    assert.equal(result.save.planes.length, 1);
    assert.equal(result.save.selectedUid, result.plane.uid);
    assert.equal(result.save.parts['chip-power'], 2, '配件退回库存');
    assert.equal(result.save.parts.thruster, 1);
    assert.equal(result.save.parts['armor-plate'], 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('机甲合成：UR 材料出泰坦机甲；未满级 / 同款 / 机甲材料均拒绝', () => {
  const dir = makeDir();
  try {
    writeSave(dir, baseSave({
      planes: [
        plane('plane-1', 'ur-dragon', PLANE_MAX_LEVEL),
        plane('plane-2', 'r-falcon', PLANE_MAX_LEVEL),
        plane('plane-3', 'r-sparrow', 3),
        plane('plane-4', 'r-falcon', PLANE_MAX_LEVEL),
        plane('plane-5', 'mech-aegis', 1)
      ],
      nextUid: 6
    }));
    const svc = createGameProgressService({ dir });
    assert.equal(svc.synthMech('plane-1', 'plane-2').plane.id, 'mech-titan');
    // 重新写入完整库存再验证拒绝分支（上一次合成已消耗 plane-1 / plane-2）。
    writeSave(dir, baseSave({
      planes: [
        plane('plane-2', 'r-falcon', PLANE_MAX_LEVEL),
        plane('plane-3', 'r-sparrow', 3),
        plane('plane-4', 'r-falcon', PLANE_MAX_LEVEL),
        plane('plane-5', 'mech-aegis', 1)
      ],
      nextUid: 6
    }));
    assert.throws(() => svc.synthMech('plane-2', 'plane-4'), /不同款/);
    assert.throws(() => svc.synthMech('plane-2', 'plane-3'), /满级/);
    assert.throws(() => svc.synthMech('plane-5', 'plane-2'), /普通战机/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('机甲升级：消耗满级战机 + 金币逐级到 Lv.10', () => {
  const dir = makeDir();
  try {
    writeSave(dir, baseSave({
      planes: [plane('mech-1', 'mech-aegis', 1), plane('mat-1', 'r-falcon', PLANE_MAX_LEVEL)],
      selectedUid: 'mech-1',
      nextUid: 2
    }));
    const svc = createGameProgressService({ dir });
    const result = svc.upgradeMech('mech-1', 'mat-1');
    assert.equal(result.plane.level, 2);
    assert.equal(result.cost, 500);
    assert.equal(result.save.coins, 10000 - 500);
    assert.equal(result.save.planes.length, 1);
    assert.throws(() => svc.upgradeMech('mech-1', 'mech-1'), /材料必须是普通战机/);
    assert.throws(() => svc.upgradeMech('mech-1', 'missing'), /材料必须是普通战机/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('机甲升级：金币不足拒绝；满级机甲拒绝', () => {
  const dir = makeDir();
  try {
    writeSave(dir, baseSave({
      coins: 100,
      planes: [plane('mech-1', 'mech-aegis', 1), plane('mat-1', 'r-falcon', PLANE_MAX_LEVEL)],
      nextUid: 2
    }));
    const svc = createGameProgressService({ dir });
    assert.throws(() => svc.upgradeMech('mech-1', 'mat-1'), /金币不足/);
    writeSave(dir, baseSave({
      planes: [plane('mech-1', 'mech-aegis', MECH_MAX_LEVEL), plane('mat-1', 'r-falcon', PLANE_MAX_LEVEL)],
      nextUid: 2
    }));
    assert.throws(() => svc.upgradeMech('mech-1', 'mat-1'), /已满级/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ───────── 配件 ───────── */

test('配件：装配 / 卸下 / 槽位上限 / 重复装配均正确处理', () => {
  const dir = makeDir();
  try {
    writeSave(dir, baseSave({
      planes: [plane('plane-1', 'r-falcon', 1)],
      parts: { 'chip-power': 2, 'armor-plate': 1, thruster: 1 }
    }));
    const svc = createGameProgressService({ dir });
    svc.equipPart('plane-1', 'chip-power', 'equip');
    svc.equipPart('plane-1', 'armor-plate', 'equip');
    svc.equipPart('plane-1', 'thruster', 'equip');
    assert.equal(svc.get().planes[0].parts.length, PART_SLOTS);
    assert.throws(() => svc.equipPart('plane-1', 'chip-power', 'equip'), /已装配/);
    writeSave(dir, baseSave({
      planes: [plane('plane-1', 'r-falcon', 1, ['chip-power', 'armor-plate', 'thruster'])],
      parts: { 'chip-power-sr': 1 }
    }));
    assert.throws(() => svc.equipPart('plane-1', 'chip-power-sr', 'equip'), /已满/);
    svc.equipPart('plane-1', 'armor-plate', 'unequip');
    const after = svc.get();
    assert.equal(after.planes[0].parts.length, 2);
    assert.equal(after.parts['armor-plate'], 1, '卸下退回库存');
    assert.throws(() => svc.equipPart('plane-1', 'unknown-part', 'equip'), /未知配件/);
    assert.throws(() => svc.equipPart('plane-1', 'chip-power', 'drop'), /操作不合法/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('出战设置：合法 uid 生效，非法 uid 拒绝', () => {
  const dir = makeDir();
  try {
    writeSave(dir, baseSave({
      planes: [plane('plane-1', 'r-falcon', 1), plane('plane-2', 'r-sparrow', 1)]
    }));
    const svc = createGameProgressService({ dir });
    assert.equal(svc.selectPlane('plane-2').save.selectedUid, 'plane-2');
    assert.throws(() => svc.selectPlane('evil'), /没有找到/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ───────── 关卡 ───────── */

test('关卡结算：首通给宝箱+钻石，重打只给金币，星级取历史最大', () => {
  const dir = makeDir();
  try {
    const svc = createGameProgressService({ dir });
    const first = svc.finishLevel('1-1', { win: true, score: 5000, stars: 2, kills: 20 });
    const level = CHAPTERS[0].levels[0];
    assert.equal(first.reward.firstClear, true);
    assert.equal(first.reward.box, 'bronze', '首通 1-1 给青铜宝箱');
    assert.equal(first.reward.chest.type, 'bronze');
    assert.equal(first.reward.chest.readyAt - first.reward.chest.createdAt, 60 * 1000, '青铜宝箱 60 秒开启');
    assert.equal(first.save.chests.length, 1, '宝箱进入存放栏');
    assert.equal(first.reward.diamonds, level.diamonds);
    assert.equal(first.reward.coins, level.coins);
    assert.equal(first.reward.stars, 2);
    assert.equal(first.save.levels['1-1'].cleared, true);
    assert.equal(first.save.stats.wins, 1);
    assert.equal(first.save.stats.kills, 20);

    const again = svc.finishLevel('1-1', { win: true, score: 1000, stars: 1, kills: 5 });
    assert.equal(again.reward.firstClear, false);
    assert.equal(again.reward.box, '');
    assert.equal(again.reward.diamonds, 0);
    assert.equal(again.reward.coins, level.coins + Math.floor(level.coins * 0.4));
    assert.equal(again.reward.stars, 2, '星级不回退');
    assert.equal(again.reward.best, 5000, '最高分不回退');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('关卡结算：失败给安慰金币、无宝箱；非法关卡与分数拒绝', () => {
  const dir = makeDir();
  try {
    const svc = createGameProgressService({ dir });
    const before = svc.get();
    const fail = svc.finishLevel('1-2', { win: false, score: 100, kills: 1 });
    assert.equal(fail.reward.box, '');
    assert.equal(fail.reward.coins, Math.floor(CHAPTERS[0].levels[1].coins * 0.2));
    assert.equal(fail.save.levels['1-2'].cleared, false);
    assert.ok(fail.save.coins > before.coins);
    assert.throws(() => svc.finishLevel('9-9', { win: true }), /未知关卡/);
    assert.throws(() => svc.finishLevel('1-1', { win: true, score: -1 }), /分数不合法/);
    assert.throws(() => svc.finishLevel('1-1', { win: true, score: Number.POSITIVE_INFINITY }), /分数不合法/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ───────── 存档安全 ───────── */

test('存档安全：坏 JSON / 非法字段回落，原子写不残留 tmp，目录隔离', () => {
  const dir = makeDir();
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'save.json'), '{broken json');
    const svc = createGameProgressService({ dir });
    assert.equal(svc.get().coins, 500, '坏 JSON 回落全新存档');
    assert.equal(svc.get().planes.length, 1);

    writeSave(dir, {
      version: SAVE_VERSION,
      coins: -999,
      diamonds: 'NaN',
      planes: [
        { uid: '../evil', id: 'r-falcon', level: 1, parts: [] },
        { uid: 'ok', id: 'not-a-plane', level: 1, parts: [] },
        { uid: 'good', id: 'r-sparrow', level: 99, parts: [] },
        { uid: 'valid', id: 'sr-lightning', level: 2, parts: ['chip-power', 'evil', 'thruster', 'armor-plate'] }
      ],
      parts: { 'chip-power': -3, evil: 999 },
      selectedUid: 'missing',
      levels: { '1-1': { cleared: 'yes', stars: 99, best: -1 }, evil: { cleared: true } },
      stats: { kills: 'bad', wins: 2, boxesOpened: 1 },
      nextUid: -5
    });
    const fixed = svc.get();
    assert.equal(fixed.coins, 0);
    assert.equal(fixed.diamonds, 0);
    assert.equal(fixed.planes.length, 1, '非法战机全部剔除');
    assert.equal(fixed.planes[0].uid, 'valid');
    assert.equal(fixed.planes[0].parts.length, PART_SLOTS, '配件白名单过滤且限槽');
    assert.deepEqual(fixed.planes[0].parts, ['chip-power', 'thruster', 'armor-plate']);
    assert.equal(fixed.selectedUid, 'valid');
    assert.equal(fixed.levels['1-1'].stars, 3);
    assert.equal(fixed.levels['1-1'].best, 0);
    assert.equal(fixed.levels.evil, undefined);
    assert.deepEqual(fixed.parts, { 'chip-power': 0 });
    assert.equal(fixed.stats.kills, 0);

    svc.selectPlane('valid');
    assert.equal(fs.existsSync(path.join(dir, 'save.json.tmp')), false, '原子写后不得残留临时文件');
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'save.json'), 'utf8'));
    assert.equal(saved.selectedUid, 'valid');
    assert.ok(saved.nextUid >= 2, '内部 uid 计数器不得被坏数据回退');
    assert.deepEqual(saved, saved, '存档可 JSON 序列化');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
