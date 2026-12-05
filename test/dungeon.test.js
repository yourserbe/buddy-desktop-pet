'use strict';

/**
 * 地牢探险 · 星核之渊（main/dungeon.js）单测。
 *
 * 纯 Node 数据层，直接 require；用 createDungeonService({ dir, now, random }) 注入依赖。
 * 临时目录一律建在 os.tmpdir() 并在 after() 统一清理，绝不在 test/ 下留垃圾。
 */

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  FILE_VERSION,
  MAX_UPGRADE,
  MAX_INVENTORY,
  RUN_SLOTS,
  MAX_LOOT_PER_RUN,
  DROP_CONVERT_COINS,
  MAX_GEMS,
  MAX_POUCH,
  MAX_GEAR,
  MAX_HOLES,
  DRILL_COSTS,
  SPIN_COST,
  MATCH_BONUS,
  RARITIES,
  RARITY_IDS,
  WEAPONS,
  WEAPON_IDS,
  CLASSES,
  CLASS_IDS,
  MONSTERS,
  BOSSES,
  MAPS,
  MAP_IDS,
  HALL,
  STORY,
  TUTORIAL,
  GEMS,
  GEM_IDS,
  ITEMS,
  ITEM_IDS,
  RELICS,
  RELIC_IDS,
  GEAR,
  SKILL_BOOKS,
  SKILL_IDS,
  ACHIEVEMENTS,
  LOOT_WEIGHTS,
  relicBonus,
  evaluateAchievements,
  freshSave,
  normalizeSave,
  isWeaponMatch,
  dateKey,
  createDungeonService
} = require('../main/dungeon');

const DAY = 24 * 60 * 60 * 1000;
const START = new Date(2026, 11, 2, 12, 0, 0).getTime();

/** 每个用例一个隔离临时目录；after() 统一清理。 */
const dirs = [];
function makeService(opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-dungeon-'));
  dirs.push(dir);
  let clock = typeof opts.startTs === 'number' ? opts.startTs : START;
  const now = () => clock;
  const svc = createDungeonService({
    dir,
    now,
    random: typeof opts.random === 'function' ? opts.random : () => 0.99
  });
  return { svc, dir, now, advance: (ms) => { clock += ms; } };
}
after(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

// ───────────────────── 1. 静态目录 / 默认存档 / 归一化 ─────────────────────

test('freshSave 默认字段与静态目录单一事实源', () => {
  const save = freshSave();
  assert.deepEqual(save, {
    version: FILE_VERSION,
    level: 1, exp: 0, coins: 120, materials: 0, classId: '',
    equipped: { uid: 'start', id: 'sword', rarity: 'white', level: 0 },
    inventory: [], upgrades: { weapon: 0, armor: 0 }, cleared: {},
    tutorialDone: false, storySeen: false, spins: 0, lastDaily: '',
    // v2.4.0 新字段
    gems: [], pouch: [], relics: [], skills: [], equippedSkills: {},
    gear: [], gearEquipped: { armor: '', amulet: '', boots: '', ring: '' },
    holes: {}, socketed: {}, achievements: {},
    stats: { kills: 0, bossKills: 0, runs: 0, rooms: 0, chests: 0, drills: 0, gemsSocketed: 0 }
  });
  assert.equal(FILE_VERSION, 2);
  assert.equal(MAX_UPGRADE, 10);
  assert.equal(MAX_INVENTORY, 24);
  assert.equal(SPIN_COST, 60);
  assert.equal(MATCH_BONUS, 1.20);
  assert.equal(RARITIES.length, 6);
  assert.equal(RARITIES.reduce((sum, r) => sum + r.weight, 0), 100, '稀有度权重总和应为 100');
  for (let i = 1; i < RARITIES.length; i += 1) {
    assert.ok(RARITIES[i].weight < RARITIES[i - 1].weight, '稀有度权重应递减');
    assert.ok(RARITIES[i].mult > RARITIES[i - 1].mult, '稀有度倍率应递增');
  }
  assert.equal(CLASSES.length, 9);
  assert.equal(WEAPONS.length, 13);
  assert.equal(MONSTERS.length, 13);
  assert.equal(MAPS.length, 6);
  assert.equal(Object.keys(BOSSES).length, 6);
  assert.equal(Object.keys(HALL).length, 6, '大厅应有 6 个设施（含铁匠铺与成就殿堂）');
  assert.ok(HALL.smithy && HALL.shrine, 'v2.4.0 必须有 smithy / shrine 设施');
  assert.equal(STORY.length, 6);
  assert.equal(TUTORIAL.length, 4);
  // v2.4.0 新目录
  assert.equal(GEMS.length, 6);
  assert.equal(ITEMS.length, 2);
  assert.ok(ITEMS.some((i) => i.id === 'revive_totem') && ITEMS.some((i) => i.id === 'cow'), '道具必须含复活图腾与牛来');
  assert.equal(RELICS.length, 12);
  assert.equal(GEAR.length, 8);
  assert.equal(SKILL_BOOKS.length, 27, '9 职业 × 3 本技能书');
  assert.equal(ACHIEVEMENTS.length, 17);
  assert.equal(MAX_GEMS, 40);
  assert.equal(MAX_POUCH, 5);
  assert.equal(MAX_GEAR, 12);
  assert.equal(MAX_HOLES, 3);
  assert.equal(DRILL_COSTS.length, 3, '三个孔位的打孔价格表');
  assert.equal(LOOT_WEIGHTS.reduce((sum, w) => sum + w.weight, 0), 100, '掉落权重总和应为 100');
  // 战士三技能必须按用户指定命名
  const warriorBooks = SKILL_BOOKS.filter((b) => b.classId === 'warrior').map((b) => b.id);
  assert.deepEqual(warriorBooks.sort(), ['sk_rage', 'sk_storm', 'sk_stunpalm'], '战士技能书：狂暴 / 暴风斩 / 击晕');
  // 每个职业恰好 3 本技能书
  for (const cls of CLASSES) {
    assert.equal(SKILL_BOOKS.filter((b) => b.classId === cls.id).length, 3, `${cls.id} 应有 3 本技能书`);
  }
  // 奇物 effect 字段合法
  for (const relic of RELICS) {
    const eff = relic.effect || {};
    const keys = Object.keys(eff);
    assert.ok(keys.length > 0, `${relic.id} 应有加成 effect`);
    for (const k of keys) assert.ok(Number.isFinite(eff[k]) && eff[k] > 0, `${relic.id}.${k} 必须为正数`);
  }
  // 目录 id 集合
  assert.equal(GEM_IDS.size, GEMS.length);
  assert.equal(ITEM_IDS.size, ITEMS.length);
  assert.equal(RELIC_IDS.size, RELICS.length);
  assert.equal(SKILL_IDS.size, SKILL_BOOKS.length);
  assert.equal(new Set(ACHIEVEMENTS.map((a) => a.id)).size, ACHIEVEMENTS.length, '成就 id 不得重复');
  for (const map of MAPS) {
    assert.ok(BOSSES[map.id], `${map.id} 应有 Boss 定义`);
    assert.ok(map.mobs.every((id) => MONSTERS.some((m) => m.id === id)), `${map.id} 怪物 id 必须合法`);
  }
});

test('normalizeSave：null / 数组 / 非对象一律回落 freshSave', () => {
  for (const bad of [null, undefined, [], 'junk', 42, true]) {
    assert.deepEqual(normalizeSave(bad), freshSave(), `${JSON.stringify(bad)} 应回落默认`);
  }
  assert.deepEqual(normalizeSave({}), freshSave(), '空对象也应得到完整默认字段');
});

test('normalizeSave：坏字段夹取、未知武器 / 非法稀有度 / 重复 uid 丢弃', () => {
  const n = normalizeSave({
    level: 500, exp: -5, coins: -1, materials: 1e9,
    classId: 'evil',
    equipped: { uid: 'x', id: 'evil-weapon', rarity: 'white', level: 3 },
    inventory: [
      { uid: 'a', id: 'bow', rarity: 'blue', level: 0 },
      { uid: 'a', id: 'sword', rarity: 'white', level: 0 },        // 重复 uid
      { uid: 'b', id: 'not-a-weapon', rarity: 'white', level: 0 },  // 未知武器 id
      { uid: 'c', id: 'bow', rarity: 'rainbow', level: 0 },         // 非法稀有度
      { uid: '', id: 'bow', rarity: 'white', level: 0 },            // 空 uid
      { uid: 'd', id: 'dagger', rarity: 'white', level: 99 },       // 等级夹到 10
      'junk', null
    ],
    upgrades: { weapon: 99, armor: 3 },
    cleared: { moss: 3, evil: 5, frost: -1, dragon: 1e9 },
    tutorialDone: 'yes', storySeen: 0, spins: -3,
    lastDaily: '2026-12-02-extra-long'
  });
  assert.deepEqual(n.equipped, freshSave().equipped, '未知武器 id 的装备整体回落默认');
  assert.equal(n.inventory.length, 2, '未知 id / 非法稀有度 / 重复 uid / 空 uid 全部丢弃');
  assert.deepEqual(n.inventory.map((i) => i.uid), ['a', 'd']);
  assert.equal(n.inventory[1].level, MAX_UPGRADE, '武器强化等级夹到 10');
  assert.equal(n.level, 99);
  assert.equal(n.exp, 0);
  assert.equal(n.coins, 0);
  assert.equal(n.materials, 999999);
  assert.equal(n.classId, '');
  assert.deepEqual(n.upgrades, { weapon: 10, armor: 3 });
  assert.deepEqual(n.cleared, { moss: 3, dragon: 9999 }, '未知地图 / 非正数通关数被忽略，超大值夹到 9999');
  assert.equal(n.tutorialDone, true);
  assert.equal(n.storySeen, false);
  assert.equal(n.spins, 0);
  assert.equal(n.lastDaily, '2026-12-02', 'lastDaily 截断到 10 字符');
});

test('dateKey 使用本地时区 YYYY-MM-DD，非法时间戳不崩', () => {
  assert.equal(dateKey(new Date(2026, 0, 5, 12, 0, 0).getTime()), '2026-01-05');
  assert.equal(dateKey(new Date(2026, 11, 2, 12, 0, 0).getTime()), '2026-12-02');
  assert.equal(typeof dateKey(NaN), 'string');
});

// ───────────────────── 2. 稀有度权重 / 职业适配 ─────────────────────

test('isWeaponMatch：职业适配武器判定，不适配 / 未知 id 均为 false', () => {
  assert.equal(isWeaponMatch('warrior', 'sword'), true);
  assert.equal(isWeaponMatch('warrior', 'staff'), false);
  assert.equal(isWeaponMatch('mage', 'staff'), true);
  assert.equal(isWeaponMatch('priest', 'tome'), true);
  assert.equal(isWeaponMatch('gunner', 'sniper'), true);
  assert.equal(isWeaponMatch('gunner', 'bow'), false);
  assert.equal(isWeaponMatch('no-such-class', 'sword'), false);
  assert.equal(isWeaponMatch('warrior', 'no-such-weapon'), false);
  for (const cls of CLASSES) {
    assert.ok(cls.weapons.length > 0);
    for (const id of cls.weapons) {
      assert.ok(WEAPON_IDS.has(id), `${cls.id} 的适配武器 ${id} 必须在武器谱中`);
    }
  }
});

test('rollRarity：六档权重和 100，注入 random 可精确命中每一档与边界', () => {
  assert.equal(RARITIES.reduce((sum, r) => sum + r.weight, 0), 100);
  const cases = [
    [0, 'white'], [0.5, 'white'],
    [0.51, 'green'], [0.75, 'green'],
    [0.76, 'blue'], [0.89, 'blue'],
    [0.9, 'purple'], [0.96, 'purple'],
    [0.97, 'yellow'], [0.99, 'yellow'],
    [0.995, 'red'], [0.999, 'red']
  ];
  for (const [roll, expected] of cases) {
    const { svc } = makeService({ random: () => roll });
    assert.equal(svc.rollRarity().id, expected, `random=${roll} 应抽到 ${expected}`);
  }
  // 极端 / 非法 random 也不得返回 undefined。
  for (const bad of [1, -1, 1.5, NaN]) {
    const { svc } = makeService({ random: () => bad });
    assert.ok(RARITY_IDS.has(svc.rollRarity().id));
  }
});

// ───────────────────── 3. state(profileLevel) ─────────────────────

test('state(profileLevel) 下发完整 catalog，maps[i].unlocked 严格按养成等级判定', () => {
  const { svc, now } = makeService();
  const full = svc.state(20);
  assert.equal(full.today, dateKey(now()));
  assert.equal(full.unlockLevel, 20);
  const c = full.catalog;
  for (const key of ['rarities', 'classes', 'weapons', 'monsters', 'bosses', 'maps',
    'hall', 'story', 'tutorial', 'matchBonus', 'maxUpgrade', 'spinCost']) {
    assert.ok(c[key] !== undefined, `catalog 缺少 ${key}`);
  }
  assert.equal(c.rarities.length, 6);
  assert.equal(c.classes.length, 9);
  assert.equal(c.weapons.length, 13);
  assert.equal(c.monsters.length, 13);
  assert.equal(c.maps.length, 6);
  assert.equal(c.matchBonus, MATCH_BONUS);
  assert.equal(c.maxUpgrade, MAX_UPGRADE);
  assert.equal(c.spinCost, SPIN_COST);
  assert.ok(c.maps.every((m) => m.unlocked === true), 'profileLevel=20 应解锁全部地图');
  assert.ok(c.maps.every((m) => m.boss && m.boss.name), '每张地图都应带 Boss 定义');

  const low = svc.state(1);
  assert.equal(low.unlockLevel, 1);
  assert.deepEqual(low.catalog.maps.map((m) => m.unlocked), [true, false, false, false, false, false]);
  const mid = svc.state(10);
  assert.deepEqual(mid.catalog.maps.map((m) => m.unlocked), [true, true, true, true, false, false]);
  for (let i = 0; i < MAPS.length; i += 1) {
    assert.equal(mid.catalog.maps[i].unlocked, 10 >= MAPS[i].level);
  }
  // 不传 profileLevel 时用存档自身等级（默认 1）。
  assert.equal(svc.state().unlockLevel, 1);
  assert.equal(svc.state().catalog.maps[0].unlocked, true);
  assert.equal(svc.state().catalog.maps[5].unlocked, false);
});

// ───────────────────── 4. act() 九个 action ─────────────────────

test('act selectClass：非法 id 抛错；首次选职业赠送适配白板武器', () => {
  const { svc } = makeService();
  for (const bad of ['evil', '', 123, null]) {
    assert.throws(() => svc.act('selectClass', { classId: bad }), /职业不合法/);
  }
  assert.equal(svc.read().classId, '', '抛错前不得写脏数据');
  const r = svc.act('selectClass', { classId: 'warrior' });
  assert.equal(r.ok, true);
  assert.equal(r.state.save.classId, 'warrior');
  assert.equal(r.state.save.equipped.uid, 'starter-warrior');
  assert.equal(r.state.save.equipped.rarity, 'white');
  assert.equal(r.state.save.equipped.level, 0);
  assert.equal(isWeaponMatch('warrior', r.state.save.equipped.id), true, '赠送武器必须适配职业');
  for (const cls of CLASSES) {
    const s = svc.act('selectClass', { classId: cls.id }).state.save;
    assert.equal(s.classId, cls.id);
    assert.equal(s.equipped.uid, `starter-${cls.id}`);
    assert.equal(s.equipped.rarity, 'white');
    assert.equal(s.equipped.level, 0);
    assert.equal(isWeaponMatch(cls.id, s.equipped.id), true, `${cls.id} 应获赠适配白板武器`);
  }
});

test('act equip：背包不存在抛错；换装后旧装备回背包', () => {
  const { svc } = makeService();
  assert.throws(() => svc.act('equip', { uid: 'nope' }), /背包里没有这件武器/);
  svc.write(normalizeSave({
    equipped: { uid: 'old', id: 'sword', rarity: 'white', level: 2 },
    inventory: [
      { uid: 'w1', id: 'bow', rarity: 'blue', level: 1 },
      { uid: 'w2', id: 'staff', rarity: 'green', level: 0 }
    ]
  }));
  const r = svc.act('equip', { uid: 'w1' });
  assert.equal(r.state.save.equipped.uid, 'w1');
  assert.equal(r.state.save.equipped.id, 'bow');
  assert.equal(r.state.save.equipped.level, 1);
  assert.ok(r.state.save.inventory.some((i) => i.uid === 'old'), '旧装备应回到背包');
  assert.ok(r.state.save.inventory.some((i) => i.uid === 'w2'));
  assert.ok(!r.state.save.inventory.some((i) => i.uid === 'w1'), '新装备应从背包移除');
  // 默认 start 白板不回背包（避免占格子）。
  const { svc: svc2 } = makeService();
  svc2.write(normalizeSave({ inventory: [{ uid: 'w1', id: 'bow', rarity: 'blue', level: 0 }] }));
  const r2 = svc2.act('equip', { uid: 'w1' });
  assert.equal(r2.state.save.equipped.uid, 'w1');
  assert.equal(r2.state.save.inventory.length, 0);
});

test('act spin：金币不足抛错；成功扣 60 金币、累计 spins 并返回 weapon', () => {
  const { svc } = makeService();
  svc.write(normalizeSave({ coins: SPIN_COST - 1 }));
  assert.throws(() => svc.act('spin'), /金币不足/);
  assert.equal(svc.read().spins, 0, '失败不得改存档');

  const { svc: ok } = makeService({ random: () => 0.2 });
  const before = ok.read();
  const r = ok.act('spin');
  assert.equal(r.ok, true);
  assert.ok(r.weapon && typeof r.weapon === 'object', '应返回抽到的武器');
  assert.ok(WEAPON_IDS.has(r.weapon.id));
  assert.ok(RARITY_IDS.has(r.weapon.rarity));
  assert.equal(r.weapon.level, 0);
  assert.equal(r.state.save.coins, before.coins - SPIN_COST);
  assert.equal(r.state.save.spins, 1);
  assert.equal(r.state.save.inventory.length, 1);
  assert.equal(r.state.save.inventory[0].uid, r.weapon.uid);
  const again = ok.act('spin');
  assert.equal(again.state.save.coins, before.coins - SPIN_COST * 2);
  assert.equal(again.state.save.spins, 2);
  assert.throws(() => ok.act('spin'), /金币不足/, '金币耗尽后必须抛错');
});

test('act upgrade：材料 / 金币不足、上限 10 级均抛错；成功按公式扣费并升级', () => {
  const { svc: poor } = makeService();
  poor.write(normalizeSave({ materials: 0, coins: 1000 }));
  assert.throws(() => poor.act('upgrade', { kind: 'weapon' }), /材料或金币不足/);
  poor.write(normalizeSave({ materials: 100, coins: 0 }));
  assert.throws(() => poor.act('upgrade', { kind: 'weapon' }), /材料或金币不足/);
  poor.write(normalizeSave({ upgrades: { weapon: MAX_UPGRADE, armor: 0 }, materials: 999, coins: 999 }));
  assert.throws(() => poor.act('upgrade', { kind: 'weapon' }), /已达最高强化等级/);

  const { svc } = makeService();
  svc.write(normalizeSave({ materials: 100, coins: 1000 }));
  const r = svc.act('upgrade', { kind: 'weapon' });
  assert.equal(r.level, 1);
  assert.equal(r.costMaterials, 4);
  assert.equal(r.costCoins, 40);
  assert.equal(r.state.save.upgrades.weapon, 1);
  assert.equal(r.state.save.upgrades.armor, 0);
  assert.equal(r.state.save.materials, 96);
  assert.equal(r.state.save.coins, 960);
  const armor = svc.act('upgrade', { kind: 'armor' });
  assert.equal(armor.state.save.upgrades.armor, 1);
  assert.equal(armor.state.save.upgrades.weapon, 1);
  const second = svc.act('upgrade'); // 缺省 kind=weapon
  assert.equal(second.level, 2);
  assert.equal(second.costMaterials, 7); // 4 + 1*3
  assert.equal(second.costCoins, 70);    // 40 + 1*30
});

test('act enterMap：未知地图 / 等级不足抛错，合法返回地图定义', () => {
  const { svc } = makeService();
  assert.throws(() => svc.act('enterMap', { mapId: 'evil' }), /地图不存在/);
  assert.throws(() => svc.act('enterMap', { mapId: 'dragon', level: 1 }), /需要等级 20/);
  assert.throws(() => svc.act('enterMap', { mapId: 'void', level: 10 }), /需要等级 15/);
  const r = svc.act('enterMap', { mapId: 'moss', level: 1 });
  assert.equal(r.ok, true);
  assert.equal(r.map.id, 'moss');
  assert.equal(r.map.rooms, 5);
  assert.equal(svc.act('enterMap', { mapId: 'dragon', level: 20 }).map.id, 'dragon');
});

test('act finishRun：经验 / 金币上限截断、cleared 累加、每 100 经验升 1 级、kills 夹到 200', () => {
  const { svc } = makeService({ random: () => 0.99 }); // 0.99 确保不触发随机掉落
  // 高难地图 + 满 kills：exp/coins 必须被 MAX_RUN_EXP=1200 / MAX_RUN_COINS=800 截断。
  const capped = svc.act('finishRun', { mapId: 'dragon', kills: 99999, cleared: true, level: 20 });
  assert.equal(capped.exp, 1200);
  assert.equal(capped.coins, 800);
  assert.equal(capped.materials, 12);   // v2.9.0：round(2 * 6.0) 难度奖励同步上调
  assert.equal(capped.drop, null);
  assert.equal(capped.cleared, true);
  assert.equal(capped.state.save.exp, 1200);
  // 成就奖励：first_run 40 + deep_diver 400 + master_blade 200 + slayer_100 100 = 740
  assert.equal(capped.state.save.coins, 120 + 800 + 740, '金币含成就奖励');
  assert.equal(capped.state.save.materials, 12 + 18, 'v2.9.0：材料含成就奖励（基础 12 + 成就 18）');
  assert.deepEqual(capped.achievements.map((a) => a.id).sort(),
    ['deep_diver', 'first_run', 'master_blade', 'slayer_100'], '本次应解锁 4 项成就');
  assert.equal(capped.level, 13, '每 100 经验升 1 级');
  assert.equal(capped.state.save.cleared.dragon, 1);

  // 低难地图：v2.9.0 moss reward=1.15 → exp=115、coins=83；等级从 1 升到 2；cleared=false 不产出材料 / 掉落。
  const { svc: svc2 } = makeService({ random: () => 0.99 });
  const one = svc2.act('finishRun', { mapId: 'moss', kills: 20, cleared: false });
  assert.equal(one.exp, 115);   // (20 + 20*4) * 1.15
  assert.equal(one.coins, 83);  // (12 + 20*3) * 1.15
  assert.equal(one.materials, 0);
  assert.equal(one.drop, null);
  assert.equal(one.level, 2);
  assert.equal(one.state.save.cleared.moss, undefined);

  // cleared 累加：同一地图连清两次 → 计数 2，经验累计。
  const a = svc2.act('finishRun', { mapId: 'moss', kills: 0, cleared: true });
  const b = svc2.act('finishRun', { mapId: 'moss', kills: 0, cleared: true });
  assert.equal(a.state.save.cleared.moss, 1);
  assert.equal(b.state.save.cleared.moss, 2);
  assert.equal(a.materials, 2);
  assert.ok(b.state.save.exp > a.state.save.exp, '经验应累计');
  assert.throws(() => svc2.act('finishRun', { mapId: 'evil' }), /地图不存在/);
});

// ───────────────────── v2.4.0：铁匠铺 / 装备 / 技能 / 道具 ─────────────────────

test('act drill：费用阶梯正确，孔满抛错，统计累计', () => {
  const { svc } = makeService();
  svc.write(normalizeSave({ coins: 1000, materials: 100 }));
  const r1 = svc.act('drill', { uid: 'start' });
  assert.equal(r1.holes, 1);
  assert.equal(r1.costCoins, DRILL_COSTS[0].coins);
  assert.equal(r1.costMaterials, DRILL_COSTS[0].materials);
  assert.equal(svc.read().coins, 1000 - DRILL_COSTS[0].coins);
  assert.equal(svc.read().materials, 100 - DRILL_COSTS[0].materials);
  assert.equal(svc.read().stats.drills, 1);
  svc.act('drill', { uid: 'start' });
  const r3 = svc.act('drill', { uid: 'start' });
  assert.equal(r3.holes, 3);
  assert.throws(() => svc.act('drill', { uid: 'start' }), /最多 3 个孔/, '第 4 个孔必须拒绝');
  assert.throws(() => svc.act('drill', { uid: 'no-such' }), /没有这把武器/);
});

test('act socket / unsocket：镶嵌免费、占位拒绝、取下免费回库', () => {
  const { svc } = makeService();
  const gemA = { uid: 'g-a', id: GEMS[0].id };
  const gemB = { uid: 'g-b', id: GEMS[1].id };
  svc.write(normalizeSave({ coins: 1000, materials: 100, gems: [gemA, gemB] }));
  assert.throws(() => svc.act('socket', { uid: 'start', slot: 0, gemUid: 'g-a' }), /孔位不存在/, '没打孔不能镶');

  svc.act('drill', { uid: 'start' });
  assert.throws(() => svc.act('socket', { uid: 'start', slot: 0, gemUid: 'g-none' }), /宝石库里没有/);
  const s = svc.act('socket', { uid: 'start', slot: 0, gemUid: 'g-a' });
  assert.equal(s.gemId, GEMS[0].id);
  assert.deepEqual(svc.read().socketed.start, [{ uid: 'g-a', id: GEMS[0].id }]);
  assert.deepEqual(svc.read().gems.map((g) => g.uid), ['g-b'], '镶嵌后宝石离开宝石库');
  assert.equal(svc.read().stats.gemsSocketed, 1);
  assert.throws(() => svc.act('socket', { uid: 'start', slot: 0, gemUid: 'g-b' }), /已经镶了宝石/);

  const u = svc.act('unsocket', { uid: 'start', slot: 0 });
  assert.equal(u.uid, 'start');
  const after = svc.read().socketed.start || [];
  assert.ok(after.every((s) => s === null), '取下后孔位回空');
  assert.equal(svc.read().gems.length, 2, '取下免费，宝石回库');
  assert.deepEqual(svc.read().gems.map((g) => g.uid).sort(), ['g-a', 'g-b']);
  assert.throws(() => svc.act('unsocket', { uid: 'start', slot: 0 }), /没有宝石/, '空孔不可再取');
});

test('act equipGear / equipSkill / useItem：穿装备、换技能、消耗道具', () => {
  const { svc } = makeService();
  const gearDef = GEAR[0];
  svc.write(normalizeSave({
    classId: 'warrior',
    gear: [{ uid: 'ga', id: gearDef.id, rarity: 'blue' }, { uid: 'gb', id: gearDef.id, rarity: 'white' }],
    skills: ['sk_rage', 'sk_storm'],
    pouch: [{ uid: 'p-cow', id: 'cow' }, { uid: 'p-totem', id: 'revive_totem' }]
  }));
  const g = svc.act('equipGear', { uid: 'ga' });
  assert.equal(g.slot, gearDef.slot);
  assert.equal(svc.read().gearEquipped[gearDef.slot], 'ga');
  svc.act('equipGear', { uid: 'gb' });
  assert.equal(svc.read().gearEquipped[gearDef.slot], 'gb', '同槽位直接替换');
  assert.throws(() => svc.act('equipGear', { uid: 'no' }), /没有这件装备/);

  const sk = svc.act('equipSkill', { classId: 'warrior', skillId: 'sk_rage' });
  assert.equal(sk.skillId, 'sk_rage');
  assert.equal(svc.read().equippedSkills.warrior, 'sk_rage');
  svc.act('equipSkill', { skillId: 'sk_storm' }); // 缺省 classId 取存档职业
  assert.equal(svc.read().equippedSkills.warrior, 'sk_storm');
  assert.throws(() => svc.act('equipSkill', { classId: 'mage', skillId: 'sk_rage' }), /不属于该职业/);
  assert.throws(() => svc.act('equipSkill', { classId: 'mage', skillId: 'sk_nova' }), /还没有解锁/);
  assert.throws(() => svc.act('equipSkill', { classId: 'mage', skillId: 'no-such' }), /技能书不存在/);

  const used = svc.act('useItem', { uid: 'p-cow' });
  assert.equal(used.used.id, 'cow');
  assert.deepEqual(svc.read().pouch.map((it) => it.uid), ['p-totem'], '一次性道具用后消失');
  assert.throws(() => svc.act('useItem', { uid: 'p-cow' }), /没有这个道具/);
});

test('act finishRun：loot 白名单校验入库、技能书自动装备本职业首本、奇物去重', () => {
  const { svc } = makeService({ random: () => 0.99 });
  svc.write(normalizeSave({ classId: 'warrior' }));
  // 注意：主进程处理窗口 = MAX_LOOT_PER_RUN（RUN_SLOTS + 4 = 14 条），
  // 10 格随身背包带出的每一件都必须被处理，不能被静默截断。
  const loot = [
    { kind: 'weapon', id: 'bow', rarity: 'blue' },        // 合法武器
    { kind: 'weapon', id: 'evil-weapon', rarity: 'blue' }, // 未知武器 → 丢弃
    { kind: 'gem', id: GEMS[0].id },                       // 合法宝石
    { kind: 'item', id: 'cow' },                           // 合法道具
    { kind: 'relic', id: RELICS[0].id },                   // 合法奇物
    { kind: 'book', id: 'sk_storm' },                      // 本职业技能书 → 解锁并自动装备
    { kind: 'book', id: 'sk_rage' },                       // 第二本不自动顶掉已装备
    { kind: 'gem', id: 'not-a-gem' },                      // 非法 → 丢弃
    { kind: 'relic', id: RELICS[0].id },                   // 重复奇物 → 丢弃
    'junk'                                                 // 非对象 → 丢弃
  ];
  const r = svc.act('finishRun', { mapId: 'moss', kills: 5, cleared: false, loot });
  assert.equal(r.loot.weapons.length, 1);
  assert.deepEqual(r.loot.weapons[0], { id: 'bow', rarity: 'blue' });
  assert.equal(r.loot.gems, 1);
  assert.equal(r.loot.items, 1);
  assert.deepEqual(r.loot.relics, [RELICS[0].id]);
  assert.deepEqual(r.loot.books, ['sk_storm', 'sk_rage'], '两本不同书都解锁，但只有首本自动装备');
  assert.equal(r.loot.dropped, 4, '未知武器 + 非法宝石 + 重复奇物 + 非对象，共 4 条计入丢弃（窗口内全部处理）');
  const save = svc.read();
  assert.equal(save.gems.length, 1);
  assert.equal(save.pouch.length, 1);
  assert.deepEqual(save.relics, [RELICS[0].id]);
  assert.ok(save.skills.includes('sk_storm'));
  assert.equal(save.equippedSkills.warrior, 'sk_storm', '本职业首本技能书自动装备');
  assert.equal(save.inventory[0].id, 'bow');

  // 再跑一次同样 loot：武器继续入库，奇物 / 技能书 / 道具上限与去重生效
  const r2 = svc.act('finishRun', { mapId: 'moss', kills: 0, cleared: false, loot: [
    { kind: 'relic', id: RELICS[0].id },
    { kind: 'book', id: 'sk_storm' },
    { kind: 'gem', id: GEMS[0].id }
  ] });
  assert.deepEqual(r2.loot.relics, [], '奇物重复不再入库');
  assert.deepEqual(r2.loot.books, [], '技能书已解锁不重复');
  assert.equal(r2.loot.gems, 1, '宝石可以重复获得');
});

test('relicBonus：按 id 汇总奇物加成，未知 id 忽略', () => {
  const empty = relicBonus([]);
  for (const v of Object.values(empty)) assert.equal(v, 0);
  const ids = RELICS.slice(0, 3).map((r) => r.id);
  const bonus = relicBonus(ids);
  for (const key of Object.keys(bonus)) {
    const want = RELICS.slice(0, 3).reduce((sum, r) => sum + (Number(r.effect[key]) || 0), 0);
    assert.equal(bonus[key], want, `${key} 汇总应等于三件奇物之和`);
  }
  assert.equal(relicBonus(['no-such', 'junk']).dmgPct, 0, '未知奇物忽略');
});

test('evaluateAchievements：按统计 / 收藏判定，已达成不重复', () => {
  const save = normalizeSave({ classId: 'warrior' });
  assert.deepEqual(evaluateAchievements(save, 0), []);
  save.stats.runs = 1;
  const first = evaluateAchievements(save, 0);
  assert.deepEqual(first.map((a) => a.id), ['first_run']);
  // 标记已达成后不再重复
  save.achievements.first_run = true;
  assert.deepEqual(evaluateAchievements(save, 0), []);
  // 击杀成就按 stats.kills 判定
  save.stats.kills = 100;
  assert.deepEqual(evaluateAchievements(save, 0).map((a) => a.id), ['slayer_100']);
  // 单局击杀成就按 killsRun 参数判定
  const run = evaluateAchievements({ ...save, stats: { ...save.stats } }, 30);
  assert.ok(run.some((a) => a.id === 'master_blade'), '单局击杀 ≥30 应达成单局豪杰');
  // 奇物收藏成就
  save.relics = RELICS.slice(0, 3).map((r) => r.id);
  const relics = evaluateAchievements(save, 0);
  assert.ok(relics.some((a) => a.id === 'relic_3'), '收集 3 件奇物应达成');
});

test('normalizeSave：v2 新字段坏值夹取与上限', () => {
  const n = normalizeSave({
    gems: [
      { uid: 'a', id: GEMS[0].id },
      { uid: 'a', id: GEMS[0].id },        // 重复 uid
      { uid: 'b', id: 'not-a-gem' },        // 未知 id
      { uid: '', id: GEMS[1].id },          // 空 uid
      'junk'
    ],
    pouch: Array.from({ length: 8 }, (_, i) => ({ uid: `p${i}`, id: 'cow' })),
    relics: [RELICS[0].id, RELICS[0].id, 'no-such', 42],
    skills: ['sk_rage', 'sk_rage', 'no-such'],
    equippedSkills: { warrior: 'sk_storm', mage: 'sk_rage' },
    gear: [
      { uid: 'ga', id: GEAR[0].id, rarity: 'blue' },
      { uid: 'ga', id: GEAR[0].id, rarity: 'white' },   // 重复 uid
      { uid: 'gb', id: 'no-such-gear', rarity: 'blue' }, // 未知 id
      { uid: 'gc', id: GEAR[0].id, rarity: 'rainbow' }   // 非法稀有度
    ],
    stats: { kills: -5, bossKills: 1e9, runs: 3 }
  });
  assert.deepEqual(n.gems.map((g) => g.uid), ['a'], '重复 / 未知 / 空 uid / 非对象全部丢弃');
  assert.equal(n.pouch.length, MAX_POUCH, 'pouch 上限 5');
  assert.deepEqual(n.relics, [RELICS[0].id], '奇物去重且未知忽略');
  assert.deepEqual(n.skills, ['sk_rage'], '技能书去重且未知忽略');
  assert.deepEqual(n.equippedSkills, {}, '未解锁的技能书不得装备（mage 没有 sk_rage）');
  assert.deepEqual(n.gear.map((g) => g.uid), ['ga'], '装备去重且非法丢弃');
  assert.equal(n.stats.kills, 0);
  assert.equal(n.stats.bossKills, 999999, '超大统计夹到 999999');
  assert.equal(n.stats.runs, 3);
});

test('act daily：同日幂等 already:true，跨天重置再发放', () => {
  const { svc, advance, now } = makeService();
  const first = svc.act('daily');
  assert.equal(first.already, false);
  assert.equal(first.coins, 30);
  assert.equal(first.materials, 2);
  assert.equal(first.state.save.coins, 150);
  assert.equal(first.state.save.materials, 2);
  assert.equal(first.state.save.lastDaily, dateKey(now()));
  const again = svc.act('daily');
  assert.equal(again.already, true);
  assert.equal(again.state.save.coins, 150, '同日不得重复发放');
  assert.equal(again.state.save.materials, 2);
  advance(DAY);
  const next = svc.act('daily');
  assert.equal(next.already, false);
  assert.equal(next.state.save.coins, 180);
  assert.equal(next.state.save.materials, 4);
  assert.equal(next.state.save.lastDaily, dateKey(now()));
});

test('act tutorial / story 标记落盘，未知 action 拒绝且不写脏数据', () => {
  const { svc, dir } = makeService();
  assert.equal(svc.act('tutorial').state.save.tutorialDone, true);
  assert.equal(svc.act('story').state.save.storySeen, true);
  const reopened = createDungeonService({ dir, now: () => START, random: () => 0.99 });
  assert.equal(reopened.state().save.tutorialDone, true);
  assert.equal(reopened.state().save.storySeen, true);
  for (const bad of ['evil', '', 123, null]) {
    assert.throws(() => svc.act(bad), /未知动作/);
  }
  assert.equal(svc.read().tutorialDone, true, '未知 action 不得覆盖已有存档');
});

// ───────────────────── 5. 原子写 / 坏档 / 临时文件 ─────────────────────

test('原子写：重启服务数据仍在、坏 JSON 回落默认不崩溃、无 .tmp 残留', () => {
  const { svc, dir, now } = makeService();
  svc.act('selectClass', { classId: 'mage' });
  svc.act('tutorial');
  svc.act('daily');
  const before = svc.state().save;
  assert.ok(fs.existsSync(path.join(dir, 'save.json')));
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.endsWith('.tmp')), [],
    '成功写入不得残留临时文件');

  const reopened = createDungeonService({ dir, now, random: () => 0.99 });
  const afterSave = reopened.state().save;
  assert.equal(afterSave.classId, 'mage');
  assert.equal(afterSave.equipped.uid, 'starter-mage');
  assert.equal(afterSave.tutorialDone, true);
  assert.equal(afterSave.lastDaily, before.lastDaily);
  assert.equal(afterSave.coins, before.coins);

  // 坏 JSON 回落默认，不崩溃，也不产生 .tmp。
  fs.writeFileSync(path.join(dir, 'save.json'), '{broken', 'utf8');
  const broken = createDungeonService({ dir, now, random: () => 0.99 });
  assert.deepEqual(broken.state().save, freshSave());
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.endsWith('.tmp')), []);
});

// ───────────────────── 6. v2.4.1：丢弃 / 结算权威换装 ─────────────────────

test('act discard：weapon/gear/gem/item 四类按 uid 合法删除并落盘', () => {
  const { svc } = makeService();
  svc.write(normalizeSave({
    inventory: [{ uid: 'w1', id: 'bow', rarity: 'blue', level: 1 }],
    gear: [
      { uid: 'g1', id: GEAR[0].id, rarity: 'green' },
      { uid: 'g2', id: GEAR[2].id, rarity: 'white' }
    ],
    gems: [{ uid: 'm1', id: GEMS[0].id }],
    pouch: [{ uid: 'p1', id: 'cow' }]
  }));
  let r = svc.act('discard', { kind: 'weapon', uid: 'w1' });
  assert.equal(r.ok, true);
  assert.deepEqual(r.state.save.inventory.map((x) => x.uid), []);
  r = svc.act('discard', { kind: 'gear', uid: 'g1' });
  assert.deepEqual(r.state.save.gear.map((x) => x.uid), ['g2']);
  r = svc.act('discard', { kind: 'gem', uid: 'm1' });
  assert.deepEqual(r.state.save.gems.map((x) => x.uid), []);
  r = svc.act('discard', { kind: 'item', uid: 'p1' });
  assert.deepEqual(r.state.save.pouch.map((x) => x.uid), []);
  // 真实运行核对：磁盘上的存档与最后一次回带一致。
  const disk = svc.read();
  assert.equal(disk.inventory.length, 0);
  assert.deepEqual(disk.gear.map((x) => x.uid), ['g2']);
  assert.equal(disk.gems.length, 0);
  assert.equal(disk.pouch.length, 0);
  assert.deepEqual(disk, r.state.save);
});

test('act discard：非法 kind / uid 抛错且不写盘、不留 tmp', () => {
  const { svc, dir } = makeService();
  svc.write(normalizeSave({
    inventory: [{ uid: 'w1', id: 'bow', rarity: 'blue', level: 1 }],
    gear: [{ uid: 'g1', id: GEAR[0].id, rarity: 'green' }],
    gems: [{ uid: 'm1', id: GEMS[0].id }],
    pouch: [{ uid: 'p1', id: 'cow' }]
  }));
  const bad = [
    { kind: 'relic', uid: 'w1' },                 // 非法类别
    { kind: 'weapon', uid: '' },                  // 空 uid
    { kind: 'weapon', uid: 42 },                  // 非字符串
    { kind: 'weapon', uid: 'x'.repeat(41) },      // 超长 uid
    { kind: 'weapon', uid: 'missing' },           // 不存在的实例
    { kind: 'gear', uid: 'missing' },
    { kind: 'gem', uid: 'missing' },
    { kind: 'item', uid: 'missing' }
  ];
  for (const payload of bad) assert.throws(() => svc.act('discard', payload));
  const disk = svc.read();
  assert.deepEqual(disk.inventory.map((x) => x.uid), ['w1']);
  assert.deepEqual(disk.gear.map((x) => x.uid), ['g1']);
  assert.deepEqual(disk.gems.map((x) => x.uid), ['m1']);
  assert.deepEqual(disk.pouch.map((x) => x.uid), ['p1']);
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.endsWith('.tmp')), [], '异常路径不得残留 tmp');
});

test('act discard：丢弃当前装备武器回退默认白板，孔位与镶嵌记录同步清除', () => {
  const { svc } = makeService();
  svc.write(normalizeSave({
    equipped: { uid: 'w-equip', id: 'sniper', rarity: 'red', level: 6 },
    inventory: [{ uid: 'w-bag', id: 'bow', rarity: 'blue', level: 1 }],
    holes: { 'w-equip': 2 },
    socketed: { 'w-equip': [{ uid: 'm1', id: GEMS[0].id }, null] }
  }));
  const r = svc.act('discard', { kind: 'weapon', uid: 'w-equip' });
  assert.deepEqual(r.state.save.equipped, freshSave().equipped, '回退默认白板剑');
  assert.deepEqual(r.state.save.inventory.map((x) => x.uid), ['w-bag'], '背包武器保留');
  assert.equal(r.state.save.holes['w-equip'], undefined, '幽灵孔位清除');
  assert.equal(r.state.save.socketed['w-equip'], undefined, '幽灵镶嵌清除');
  assert.deepEqual(svc.read().equipped, freshSave().equipped, '磁盘同步回退');
});

test('act discard：丢弃已穿戴装备清空对应槽位，其他槽位不受影响', () => {
  const { svc } = makeService();
  const armor = GEAR.find((g) => g.slot === 'armor');
  const amulet = GEAR.find((g) => g.slot === 'amulet');
  svc.write(normalizeSave({
    gear: [
      { uid: 'g-armor', id: armor.id, rarity: 'blue' },
      { uid: 'g-amulet', id: amulet.id, rarity: 'green' }
    ],
    gearEquipped: { armor: 'g-armor', amulet: 'g-amulet', boots: '', ring: '' }
  }));
  const r = svc.act('discard', { kind: 'gear', uid: 'g-armor' });
  assert.equal(r.state.save.gearEquipped.armor, '', '丢弃已穿戴装备清空槽位');
  assert.equal(r.state.save.gearEquipped.amulet, 'g-amulet', '其他槽位不受影响');
  assert.deepEqual(r.state.save.gear.map((x) => x.uid), ['g-amulet']);
  // 丢弃未穿戴的那件也不影响空槽。
  const r2 = svc.act('discard', { kind: 'gear', uid: 'g-amulet' });
  assert.equal(r2.state.save.gearEquipped.amulet, '');
  assert.equal(r2.state.save.gear.length, 0);
  assert.deepEqual(svc.read().gearEquipped, { armor: '', amulet: '', boots: '', ring: '' });
});

test('act discard：已镶嵌宝石被丢弃时清理所有武器孔位引用', () => {
  const { svc } = makeService();
  svc.write(normalizeSave({
    equipped: { uid: 'w1', id: 'sword', rarity: 'white', level: 0 },
    holes: { w1: 2 },
    socketed: { w1: [{ uid: 'm1', id: GEMS[0].id }, { uid: 'm2', id: GEMS[1].id }] },
    gems: [{ uid: 'm1', id: GEMS[0].id }]
  }));
  const r = svc.act('discard', { kind: 'gem', uid: 'm1' });
  assert.deepEqual(r.state.save.gems.map((x) => x.uid), []);
  assert.deepEqual(r.state.save.socketed.w1, [null, { uid: 'm2', id: GEMS[1].id }]);
  assert.deepEqual(svc.read().socketed, r.state.save.socketed);
});

test('act finishRun：loot 内 gear 入库 + equipSelection 权威武器/装备换装', () => {
  const { svc } = makeService();
  svc.write(normalizeSave({
    classId: 'warrior',
    equipped: { uid: 'old-weapon', id: 'sword', rarity: 'white', level: 0 }
  }));
  const loot = [
    { kind: 'weapon', id: 'bow', rarity: 'blue' },       // index 0
    { kind: 'gear', id: GEAR[0].id, rarity: 'purple' },  // index 1
    { kind: 'gem', id: GEMS[0].id }                      // index 2
  ];
  const r = svc.act('finishRun', {
    mapId: 'moss', kills: 0, cleared: false, loot,
    equipSelection: { weapon: 0, gear: 1 }
  });
  assert.equal(r.loot.gears.length, 1, 'gear 必须入库');
  assert.deepEqual(r.loot.gears[0], { id: GEAR[0].id, rarity: 'purple' });
  assert.equal(r.state.save.equipped.id, 'bow', '武器换装落盘');
  assert.equal(r.state.save.equipped.rarity, 'blue');
  assert.equal(r.state.save.equipped.uid, r.equipped.uid, 'extra 回带同一实例');
  assert.deepEqual(r.state.save.inventory.map((x) => x.uid), ['old-weapon'], '旧武器回背包');
  const gearUid = r.state.save.gear[0].uid;
  assert.equal(r.state.save.gearEquipped[GEAR[0].slot], gearUid, '装备按槽位落盘');
  assert.equal(r.gearEquipped[GEAR[0].slot], gearUid, 'extra 回带装备槽');
  // 真实运行核对：磁盘存档与回带一致。
  assert.deepEqual(svc.read().equipped, r.state.save.equipped);
  assert.deepEqual(svc.read().gearEquipped, r.state.save.gearEquipped);
});

test('act finishRun：越界/伪造/类型不符 equipSelection 静默忽略，绝不装备未入库物品', () => {
  const loot = [
    { kind: 'weapon', id: 'bow', rarity: 'blue' },       // index 0
    { kind: 'gear', id: GEAR[0].id, rarity: 'green' }    // index 1
  ];
  const cases = [
    { weapon: 99, gear: -1 },                 // 越界 / 负数
    { weapon: '0', gear: '1' },               // 字符串
    { weapon: 0.5, gear: 1.2 },               // 非整数
    { weapon: 1, gear: 0 },                   // 类型错位：1 是 gear、0 是 weapon
    { weapon: null, gear: undefined },
    'not-an-object'
  ];
  for (const equipSelection of cases) {
    const { svc } = makeService();
    svc.write(normalizeSave({
      classId: 'warrior',
      equipped: { uid: 'old-weapon', id: 'sword', rarity: 'white', level: 0 }
    }));
    const r = svc.act('finishRun', {
      mapId: 'moss', kills: 0, cleared: false, loot, equipSelection
    });
    assert.equal(r.state.save.equipped.uid, 'old-weapon', '伪造选择不得替换当前武器');
    for (const slot of ['armor', 'amulet', 'boots', 'ring']) {
      assert.equal(r.state.save.gearEquipped[slot], '', '伪造选择不得占用装备槽');
    }
    assert.equal(r.state.save.inventory.length, 1, '战利品仍正常入库');
    assert.equal(r.state.save.gear.length, 1, 'gear 仍正常入库');
  }
});

test('act finishRun：equipSelection.gear 槽位对象让四件装备同时穿戴且互不顶替', () => {
  const { svc } = makeService();
  svc.write(normalizeSave({ classId: 'warrior' }));
  // 每个槽位取一件不同的装备定义（GEAR 里每槽恰好两件，取首件）。
  const defBySlot = {};
  for (const def of GEAR) if (!defBySlot[def.slot]) defBySlot[def.slot] = def;
  const slots = ['armor', 'amulet', 'boots', 'ring'];
  const loot = slots.map((slot) => ({ kind: 'gear', id: defBySlot[slot].id, rarity: 'blue' }));
  const gearSelection = {};
  slots.forEach((slot, i) => { gearSelection[slot] = i; });
  const r = svc.act('finishRun', {
    mapId: 'moss', kills: 0, cleared: false, loot,
    equipSelection: { gear: gearSelection }
  });
  assert.equal(r.loot.gears.length, 4, '四件 gear 都要入库');
  const uids = [];
  for (const slot of slots) {
    const uid = r.state.save.gearEquipped[slot];
    assert.ok(uid, `${slot} 槽位必须穿戴`);
    uids.push(uid);
    const inst = r.state.save.gear.find((g) => g.uid === uid);
    assert.ok(inst, `${slot} 槽位 uid 必须指向入库实例`);
    assert.equal(inst.id, defBySlot[slot].id, `${slot} 槽位装备 id 正确`);
  }
  assert.equal(new Set(uids).size, 4, '四个槽位 uid 必须互不相同');
  assert.deepEqual(svc.read().gearEquipped, r.state.save.gearEquipped, '磁盘存档核对');
});

test('act finishRun：equipSelection.gear 混合合法/越界/槽位错配时只装备合法槽位', () => {
  const { svc } = makeService();
  const armor = GEAR.find((g) => g.slot === 'armor');
  const amulet = GEAR.find((g) => g.slot === 'amulet');
  const ring = GEAR.find((g) => g.slot === 'ring');
  svc.write(normalizeSave({
    classId: 'warrior',
    gear: [{ uid: 'old-ring', id: ring.id, rarity: 'white' }],
    gearEquipped: { armor: '', amulet: '', boots: '', ring: 'old-ring' }
  }));
  const loot = [
    { kind: 'gear', id: amulet.id, rarity: 'green' },  // index 0 → amulet 合法
    { kind: 'gear', id: armor.id, rarity: 'blue' }     // index 1 → 被 boots 错配引用
  ];
  const r = svc.act('finishRun', {
    mapId: 'moss', kills: 0, cleared: false, loot,
    equipSelection: { gear: { amulet: 0, armor: 99, boots: 1 } }
  });
  const amuletUid = r.state.save.gear.find((g) => g.id === amulet.id).uid;
  assert.equal(r.state.save.gearEquipped.amulet, amuletUid, '合法护符索引生效');
  assert.equal(r.state.save.gearEquipped.armor, '', '越界 armor 索引忽略');
  assert.equal(r.state.save.gearEquipped.boots, '', 'boots 索引指向 armor 装备（槽位不符）忽略');
  assert.equal(r.state.save.gearEquipped.ring, 'old-ring', '未涉及的槽位保持原状');
  assert.deepEqual(svc.read().gearEquipped, r.state.save.gearEquipped, '磁盘存档核对');
});

test('act finishRun：旧数字形状 equipSelection.gear 仍兼容', () => {
  const { svc } = makeService();
  svc.write(normalizeSave({ classId: 'warrior' }));
  const armor = GEAR.find((g) => g.slot === 'armor');
  const r = svc.act('finishRun', {
    mapId: 'moss', kills: 0, cleared: false,
    loot: [
      { kind: 'weapon', id: 'bow', rarity: 'blue' },       // index 0
      { kind: 'gear', id: armor.id, rarity: 'purple' }     // index 1
    ],
    equipSelection: { weapon: 0, gear: 1 }
  });
  assert.equal(r.state.save.equipped.id, 'bow', '旧形状武器索引仍生效');
  assert.equal(r.state.save.gearEquipped[armor.slot], r.state.save.gear[0].uid, '旧数字形状装备到正确槽位');
  assert.deepEqual(svc.read().gearEquipped, r.state.save.gearEquipped);
});

test('act finishRun：gear 入库遵守 MAX_GEAR 上限，满仓时 equipSelection 不装备', () => {
  const { svc } = makeService();
  const gear = Array.from({ length: MAX_GEAR }, (_, i) => ({
    uid: `g${i}`, id: GEAR[i % GEAR.length].id, rarity: 'white'
  }));
  svc.write(normalizeSave({ gear }));
  assert.equal(svc.read().gear.length, MAX_GEAR);
  const loot = [
    { kind: 'gear', id: GEAR[0].id, rarity: 'green' },
    { kind: 'gear', id: GEAR[1].id, rarity: 'green' }
  ];
  const r = svc.act('finishRun', {
    mapId: 'moss', kills: 0, cleared: false, loot,
    equipSelection: { gear: 0 }
  });
  assert.equal(r.loot.gears.length, 0, '满仓 gear 不得入库');
  assert.equal(r.loot.dropped, 2, '超上限的两件都计入丢弃');
  assert.equal(r.state.save.gear.length, MAX_GEAR);
  for (const slot of ['armor', 'amulet', 'boots', 'ring']) {
    assert.equal(r.state.save.gearEquipped[slot], '', '未入库的 gear 不得被装备');
  }
});

// ───────────────────── v3.6.2：10 格随身背包 + 绝不静默丢东西 ─────────────────────

test('v3.6.2：随身背包 10 格、结算窗口 ≥ 背包格数', () => {
  assert.equal(RUN_SLOTS, 10, '副本内随身物品栏应为 10 格');
  assert.ok(MAX_LOOT_PER_RUN >= RUN_SLOTS, '结算处理窗口必须 ≥ 背包格数，否则第 9/10 件会被静默截断');
  const { svc } = makeService();
  const c = svc.state(20).catalog;
  assert.equal(c.runSlots, RUN_SLOTS, 'catalog 必须下发 runSlots');
  assert.equal(c.maxLootPerRun, MAX_LOOT_PER_RUN);
  assert.equal(c.maxInventory, MAX_INVENTORY, 'catalog 必须下发武器背包上限');
  assert.equal(c.maxGear, MAX_GEAR);
  assert.equal(c.maxGems, MAX_GEMS);
});

test('v3.6.2：10 格背包带出的 10 件武器全部入库（不被窗口截断）', () => {
  const { svc } = makeService();
  svc.write(normalizeSave({ classId: 'warrior' }));
  const loot = Array.from({ length: RUN_SLOTS }, () => ({ kind: 'weapon', id: 'bow', rarity: 'blue' }));
  const r = svc.act('finishRun', { mapId: 'moss', kills: 0, cleared: false, loot });
  assert.equal(r.loot.weapons.length, RUN_SLOTS, '10 件都必须入库');
  assert.equal(r.loot.dropped, 0);
  assert.equal(svc.read().inventory.length, RUN_SLOTS);
});

test('v3.6.2：武器背包已满时 spin 拒绝且不扣金币、不删玩家已有武器', () => {
  const { svc } = makeService();
  const inventory = Array.from({ length: MAX_INVENTORY }, (_, i) => ({
    uid: `w${i}`, id: 'bow', rarity: 'white', level: 0
  }));
  svc.write(normalizeSave({ classId: 'warrior', coins: 500, inventory }));
  const before = svc.read();
  assert.throws(() => svc.act('spin'), /武器背包已满/);
  const after = svc.read();
  assert.equal(after.coins, before.coins, '拒绝时不得扣金币');
  assert.equal(after.inventory.length, MAX_INVENTORY, '不得静默删掉玩家已有武器');
  assert.deepEqual(after.inventory.map((w) => w.uid), before.inventory.map((w) => w.uid));
  assert.equal(after.spins, before.spins);
});

test('v3.6.2：满仓 equip 仍可正常换装（一出一进），任何武器都不会被静默截断', () => {
  const { svc } = makeService();
  const inventory = Array.from({ length: MAX_INVENTORY }, (_, i) => ({
    uid: `w${i}`, id: 'bow', rarity: 'white', level: 0
  }));
  svc.write(normalizeSave({
    classId: 'warrior',
    inventory,
    equipped: { uid: 'eq', id: 'sword', rarity: 'blue', level: 0 }
  }));
  const r = svc.act('equip', { uid: 'w3' });
  assert.equal(r.state.save.equipped.uid, 'w3', '满仓换装应正常生效');
  const after = svc.read();
  assert.equal(after.inventory.length, MAX_INVENTORY, '一出一进，长度不变');
  assert.equal(after.inventory[0].uid, 'eq', '旧武器回到背包');
  const uids = new Set(after.inventory.map((w) => w.uid));
  for (let i = 0; i < MAX_INVENTORY; i += 1) {
    if (i !== 3) assert.ok(uids.has(`w${i}`), `武器 w${i} 不得丢失`);
  }
});

test('v3.6.2：通关掉落遇满仓改为折算金币，不 pop 玩家已有武器', () => {
  // random() = 0.99 仍会命中掉落（0.35 + reward*0.05 之上由 random 决定），这里用 0.01 强制掉落。
  const { svc } = makeService({ random: () => 0.01 });
  const inventory = Array.from({ length: MAX_INVENTORY }, (_, i) => ({
    uid: `w${i}`, id: 'bow', rarity: 'white', level: 0
  }));
  svc.write(normalizeSave({ classId: 'warrior', inventory }));
  const r = svc.act('finishRun', { mapId: 'moss', kills: 0, cleared: true, loot: [] });
  assert.equal(r.drop, null, '满仓时不再给武器掉落');
  assert.equal(r.dropConvertedCoins, DROP_CONVERT_COINS, '必须折算金币并告知渲染层');
  const after = svc.read();
  assert.equal(after.inventory.length, MAX_INVENTORY, '一件都不能少');
  assert.deepEqual(after.inventory.map((w) => w.uid), inventory.map((w) => w.uid));
});

test('v3.6.2：结算换装在满仓时不得装备未入库的武器，也不得丢任何武器', () => {
  const { svc } = makeService();
  const inventory = Array.from({ length: MAX_INVENTORY }, (_, i) => ({
    uid: `w${i}`, id: 'bow', rarity: 'white', level: 0
  }));
  svc.write(normalizeSave({
    classId: 'warrior',
    inventory,
    equipped: { uid: 'eq', id: 'sword', rarity: 'blue', level: 0 }
  }));
  const r = svc.act('finishRun', {
    mapId: 'moss', kills: 0, cleared: false,
    loot: [{ kind: 'weapon', id: 'dagger', rarity: 'green' }],
    equipSelection: { weapon: 0 }
  });
  assert.equal(r.loot.weapons.length, 0, '满仓时新武器无法入库');
  assert.equal(r.loot.dropped, 1, '必须如实计入丢弃');
  const after = svc.read();
  assert.equal(after.equipped.uid, 'eq', '不得装备未入库的武器');
  assert.equal(after.inventory.length, MAX_INVENTORY, '一件都不能少');
  assert.deepEqual(after.inventory.map((w) => w.uid), inventory.map((w) => w.uid));
});
