'use strict';

/**
 * 《烬火纪元》测试：数据完整性、数值与存档逻辑、攻城状态机、注册契约、
 * 渲染层静态约束，以及世界层 / 界面层冒烟（DOM 与 Canvas 均为桩，不联网、不落盘）。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const DATA = require('../renderer/legend/js/data.js');
const L = require('../renderer/legend/js/logic.js');

const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
/** 固定序列随机源。 */
const seq = (values) => {
  let i = 0;
  return () => values[i++ % values.length];
};

/* ───────────────────────── 数据完整性 ───────────────────────── */

test('数据表引用自洽：技能 / 地图 / 怪物 / 词条 / 商店', () => {
  for (const cls of DATA.CLASS_IDS) {
    const c = DATA.CLASSES[cls];
    assert.equal(c.skills.length, 4, `${cls} 应有 4 个技能`);
    for (const id of c.skills) {
      assert.ok(DATA.SKILLS[id], `未知技能 ${id}`);
      assert.ok(DATA.SKILLS[id].unlock >= 1 && DATA.SKILLS[id].unlock <= DATA.MAX_LEVEL, `${id} 解锁等级越界`);
      assert.ok(DATA.SKILLS[id].cd > 0 && DATA.SKILLS[id].mp >= 0);
    }
  }
  for (const map of DATA.MAPS) {
    for (const id of map.mobs) assert.ok(DATA.MONSTERS[id], `${map.id} 引用未知怪物 ${id}`);
    if (map.boss) assert.equal(DATA.MONSTERS[map.boss].rank, 'boss', `${map.id} 的首领必须是 boss 阶`);
    if (!map.safe && !map.siege) assert.ok(map.mobs.length > 0, `${map.id} 应有普通怪`);
  }
  for (const id of Object.keys(DATA.MONSTERS)) assert.ok(DATA.MONSTERS[id].lv >= 1);
  for (const a of DATA.AFFIXES) assert.ok(DATA.STAT_META[a.id], `词条 ${a.id} 缺少显示名`);
  for (const list of [DATA.SHOP.gold, DATA.SHOP.gem]) {
    for (const g of list) {
      for (const key of Object.keys(g.give)) {
        assert.ok(
          DATA.MATERIAL_IDS.includes(key) || key === 'chest' || /^potion(Hp|Mp)(Big)?$/.test(key),
          `商品 ${g.id} 发放未知物品 ${key}`
        );
      }
    }
  }
  assert.equal(DATA.SLOTS.length, DATA.SLOT_IDS.length);
  assert.equal(new Set(DATA.SLOT_IDS).size, DATA.SLOTS.length, '部位 id 不得重复');
});

test('等级与经验：需求递增、升级与满级封顶', () => {
  for (let lv = 1; lv < DATA.MAX_LEVEL; lv += 1) {
    assert.ok(L.expForLevel(lv + 1) > L.expForLevel(lv), `等级 ${lv} 的经验需求应递增`);
  }
  const save = L.newSave('测试', 'warrior');
  const ups = L.gainExp(save, L.expForLevel(1) + L.expForLevel(2) + L.expForLevel(3) + 10);
  assert.equal(ups, 3);
  assert.equal(save.level, 4);
  assert.equal(save.exp, 10);
  const capped = L.newSave('封顶', 'mage');
  L.gainExp(capped, 1e12);
  assert.equal(capped.level, DATA.MAX_LEVEL);
  assert.equal(capped.exp, 0);
  assert.equal(capped.stats.maxLevel, DATA.MAX_LEVEL);
});

test('敌方技能表冻结且所有 Boss 与 45 级以上普通怪配置完整', () => {
  assert.ok(Object.isFrozen(DATA.ENEMY_SKILLS));
  for (const sk of Object.values(DATA.ENEMY_SKILLS)) {
    assert.ok(Object.isFrozen(sk));
    for (const key of ['id', 'name', 'cd', 'windup', 'radius', 'power', 'color']) assert.ok(sk[key] !== undefined, `${sk.id} 缺 ${key}`);
    assert.ok(sk.cd > 0 && sk.radius > 0 && sk.power > 0 && /^#[0-9a-f]{6}$/i.test(sk.color));
  }
  for (const [id, tpl] of Object.entries(DATA.MONSTERS)) {
    const ids = tpl.skills || [];
    if (tpl.rank === 'boss') assert.ok(ids.length >= 1, `${id} Boss 必须有技能`);
    if (tpl.rank === 'normal' && tpl.lv >= 45) assert.ok(ids.length >= 1, `${id} 高等级普通怪必须有技能`);
    if (tpl.rank === 'normal' && tpl.lv < 45) assert.equal(ids.length, 0, `${id} 新手普通怪保持简单机制`);
    for (const skillId of ids) {
      const sk = DATA.ENEMY_SKILLS[skillId];
      assert.ok(sk, `${id} 引用了未知技能 ${skillId}`);
      if (tpl.rank === 'boss') assert.ok(sk.windup >= 1.4 && sk.windup <= 2.2, `${id} Boss 读条应保留手机反应时间`);
      else assert.ok(sk.windup >= 1.1 && sk.windup <= 1.6, `${id} 普通怪读条应保留手机反应时间`);
    }
  }
});

test('怪物数值随等级单调递增', () => {
  // 同模板倍率下等级越高越强；每张图里最高级怪的生命应高于最低级怪。
  for (const map of DATA.MAPS) {
    const mobs = map.mobs.map((id) => L.monsterStats(id)).sort((a, b) => a.lv - b.lv);
    if (mobs.length < 2) continue;
    assert.ok(mobs[mobs.length - 1].hp > mobs[0].hp, `${map.name} 高等级怪应更强`);
    assert.ok(mobs[mobs.length - 1].exp > mobs[0].exp, `${map.name} 高等级怪经验应更多`);
  }
  for (const id of Object.keys(DATA.MONSTERS)) {
    const m = L.monsterStats(id);
    assert.ok(m.hp > 0 && m.atk > 0 && m.def >= 0 && m.exp > 0 && m.gold > 0, `${id} 数值必须为正`);
  }
  const boss = L.monsterStats('wolfking');
  const mob = L.monsterStats('boar');
  assert.ok(boss.hp > mob.hp * 3 && boss.atk > mob.atk, '首领应显著强于同级普通怪');
});

/* ───────────────────────── 装备与数值 ───────────────────────── */

test('装备生成：确定性、品质决定词条数、等级越高属性越高', () => {
  const a = L.makeItem(40, { slot: 'weapon', quality: 3, cls: 'mage', r: seq([0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5]) });
  const b = L.makeItem(40, { slot: 'weapon', quality: 3, cls: 'mage', r: seq([0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5]) });
  assert.deepEqual(Object.assign({}, a, { id: 0 }), Object.assign({}, b, { id: 0 }), '同随机序列应生成同属性装备');
  assert.equal(a.affixes.length, 3, '史诗品质应有 3 条词条');
  assert.equal(a.main.stat, 'atk');
  for (let q = 0; q < DATA.QUALITIES.length; q += 1) {
    const it = L.makeItem(30, { slot: 'armor', quality: q, r: seq([0.5]) });
    assert.equal(it.affixes.length, DATA.QUALITIES[q].affixes, `品质 ${q} 词条数不符`);
    assert.equal(it.quality, q);
  }
  const low = L.makeItem(10, { slot: 'weapon', quality: 0, r: seq([0.5]) });
  const high = L.makeItem(80, { slot: 'weapon', quality: 0, r: seq([0.5]) });
  assert.ok(high.main.value > low.main.value * 3, '高等级装备主属性应显著更高');
  assert.ok(L.itemScore(high) > L.itemScore(low));
});

test('强化与祝福：消耗材料、失败不掉级、祝福满 10 主属性 +10%', () => {
  const save = L.newSave('锻造', 'warrior');
  const item = save.equip.weapon;
  save.mats.stone = 50;
  save.gold = 1e6;
  const before = item.main.value;
  const okRes = L.tryEnhance(save, item, () => 0);
  assert.equal(okRes.ok, true);
  assert.equal(okRes.success, true);
  assert.equal(item.enhance, 1);
  assert.ok(L.itemStats(item).atk > before, '强化后属性应提升');
  assert.equal(L.enhanceChance(item), 1, '前 5 级必定成功');

  item.enhance = 8;
  const stoneBefore = save.mats.stone;
  const fail = L.tryEnhance(save, item, () => 0.999);
  assert.equal(fail.ok, true);
  assert.equal(fail.success, false);
  assert.equal(item.enhance, 8, '失败不掉级');
  assert.ok(save.mats.stone < stoneBefore, '失败仍消耗强化石');

  save.mats.stone = 0;
  assert.equal(L.tryEnhance(save, item).ok, false, '材料不足不能强化');
  item.enhance = DATA.MAX_ENHANCE;
  assert.equal(L.tryEnhance(save, item).ok, false, '满级后不能再强化');

  const base = L.makeItem(30, { slot: 'ring', quality: 0, r: seq([0.5]) });
  const plain = L.itemStats(base).atk;
  save.mats.oil = 20;
  for (let i = 0; i < 10 && base.bless < 10; i += 1) {
    const res = L.tryBless(save, base, () => 0.99);
    assert.equal(res.ok, true);
  }
  assert.equal(base.bless, 10);
  assert.equal(L.itemStats(base).atk, Math.round(plain * 1.1), '祝福圆满主属性 +10%');
  assert.equal(L.tryBless(save, base).ok, false, '祝福满后不能再用');
});

test('伤害公式：命中 / 暴击 / 闪避 / 减伤', () => {
  const src = { atk: 100, crit: 100, critDmg: 200, hit: 0 };
  const dst = { def: 0, dmgRed: 0, dodge: 0 };
  const crit = L.calcDamage(src, dst, 1, () => 0.5);
  assert.equal(crit.crit, true);
  assert.equal(crit.dmg, 200);
  const normal = L.calcDamage({ atk: 100, crit: 0, critDmg: 150, hit: 0 }, dst, 1, () => 0.5);
  assert.equal(normal.crit, false);
  assert.equal(normal.dmg, 100);
  const miss = L.calcDamage({ atk: 100, crit: 0, hit: 0 }, { def: 0, dmgRed: 0, dodge: 100 }, 1, () => 0.99);
  assert.equal(miss.miss, true);
  assert.equal(miss.dmg, 0);
  const reduced = L.calcDamage({ atk: 100, crit: 0, hit: 0 }, { def: 0, dmgRed: 50, dodge: 0 }, 1, () => 0.5);
  assert.equal(reduced.dmg, 50);
  const defended = L.calcDamage({ atk: 100, crit: 0, hit: 0 }, { def: 100, dmgRed: 0, dodge: 0 }, 1, () => 0.5);
  assert.equal(defended.dmg, 45, '防御按 0.55 折算');
  assert.ok(L.calcDamage({ atk: 1, crit: 0, hit: 0 }, { def: 1e6, dmgRed: 0, dodge: 0 }, 1, () => 0.5).dmg >= 1, '伤害至少为 1');
});

test('属性汇总：装备 / 称号 / 增益叠加，战力随之提升', () => {
  const save = L.newSave('汇总', 'taoist');
  const bare = L.computeStats(save);
  save.equip.ring = L.makeItem(20, { slot: 'ring', quality: 4, r: seq([0.5]) });
  const geared = L.computeStats(save);
  assert.ok(geared.atk > bare.atk);
  assert.ok(geared.power > bare.power);
  const buffed = L.computeStats(save, { atk: 25, dmgRed: 35 });
  assert.equal(buffed.atk, Math.round(geared.atk * 1.25));
  assert.equal(buffed.dmgRed, geared.dmgRed + 35);
  assert.ok(L.attackInterval({ aspd: 100 }) < L.attackInterval({ aspd: 0 }), '攻速越高攻击间隔越短');
});

/* ───────────────────────── 掉落 ───────────────────────── */

test('掉落：首领必掉两件、幸运提升高品质', () => {
  const bossDrops = L.rollDrops('wolfking', { r: seq([0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5]) });
  assert.equal(bossDrops.filter((d) => d.type === 'item').length, 2);
  assert.ok(bossDrops.some((d) => d.type === 'gold' && d.amount > 0));

  const count = (luck) => {
    let high = 0;
    const r = seq(Array.from({ length: 97 }, (_, i) => ((i * 37) % 100) / 100));
    for (let i = 0; i < 4000; i += 1) {
      const it = L.makeItem(40, { luck, r });
      if (it.quality >= 2) high += 1;
    }
    return high;
  };
  const plain = count(0);
  const lucky = count(30);
  assert.ok(plain > 0, '应当能抽到精良及以上');
  assert.ok(lucky > plain, `幸运应提升高品质概率（${plain} → ${lucky}）`);
});

/* ───────────────────────── 背包 ───────────────────────── */

test('背包：穿戴互换、一键最强、回收保留锁定、满包自动回收', () => {
  const save = L.newSave('背包', 'warrior');
  const better = L.makeItem(20, { slot: 'weapon', quality: 3, cls: 'warrior', r: seq([0.5]) });
  save.bag.push(better);
  const old = save.equip.weapon;
  const res = L.equipItem(save, better.id);
  assert.equal(res.ok, true);
  assert.equal(save.equip.weapon, better);
  assert.ok(save.bag.includes(old), '原装备回到背包');
  assert.equal(L.unequipSlot(save, 'weapon').ok, true);
  assert.equal(save.equip.weapon, null);

  save.bag.push(L.makeItem(5, { slot: 'helm', quality: 0, r: seq([0.5]) }));
  const changed = L.equipBest(save);
  assert.ok(changed >= 2, '一键装备应换上武器与头盔');
  assert.equal(save.equip.weapon.id, better.id);

  const locked = L.makeItem(10, { slot: 'ring', quality: 0, r: seq([0.5]) });
  locked.locked = true;
  const junk = L.makeItem(10, { slot: 'neck', quality: 1, r: seq([0.5]) });
  save.bag = [locked, junk];
  const goldBefore = save.gold;
  const rec = L.recycleByQuality(save, 1);
  assert.equal(rec.count, 1);
  assert.ok(save.gold > goldBefore);
  assert.deepEqual(save.bag.map((it) => it.id), [locked.id], '锁定装备不回收');

  save.bag = [];
  for (let i = 0; i < DATA.BAG_SIZE; i += 1) {
    save.bag.push(L.makeItem(1, { slot: DATA.SLOT_IDS[i % DATA.SLOT_IDS.length], quality: 0, r: seq([0.5]) }));
  }
  const over = L.addItem(save, L.makeItem(1, { slot: 'ring', quality: 0, r: seq([0.5]) }));
  assert.equal(over.ok, true);
  assert.equal(over.recycled, 1, '满包时应自动回收一件');
  assert.equal(save.bag.length, DATA.BAG_SIZE);
});

/* ───────────────────────── 技能 / 转生 / 地图 ───────────────────────── */

test('技能：倍率随等级提升、升级消耗残页与金币', () => {
  assert.equal(L.skillPower('m-fire', 1), DATA.SKILLS['m-fire'].power);
  assert.ok(L.skillPower('m-fire', 5) > L.skillPower('m-fire', 1));
  const save = L.newSave('技能', 'mage');
  assert.equal(save.skills['m-fire'], 1, '初始职业应自带第一个技能');
  assert.equal(L.upgradeSkill(save, 'm-meteor').ok, false, '未达等级不能学习');
  save.level = 12;
  save.gold = 1000;
  assert.equal(L.upgradeSkill(save, 'm-meteor').ok, true);
  assert.equal(save.skills['m-meteor'], 1);
  assert.equal(L.upgradeSkill(save, 'm-meteor').ok, false, '没有残页不能升级');
  save.mats.page = 10;
  save.gold = 1e6;
  assert.equal(L.upgradeSkill(save, 'm-meteor').ok, true);
  assert.equal(save.skills['m-meteor'], 2);
  assert.equal(save.mats.page, 10 - L.skillCost('m-meteor', 1).page);
  save.skills['m-meteor'] = DATA.MAX_SKILL_LEVEL;
  assert.equal(L.upgradeSkill(save, 'm-meteor').ok, false, '满级后不能再升');
});

test('符师：新存档、装备命名、四技能与五阶同源进阶', () => {
  assert.ok(DATA.CLASS_IDS.includes('talisman'));
  assert.deepEqual(DATA.CLASS_IDS.slice(0, 3), ['warrior', 'mage', 'taoist'], '旧三职业 id 与顺序保持不变');
  const save = L.newSave('青符', 'talisman');
  assert.equal(save.cls, 'talisman');
  assert.equal(save.skills['f-fire'], 1);
  assert.equal(Object.keys(save.skills).length, 4);
  assert.match(save.equip.weapon.name, /黄纸符/);
  assert.deepEqual(DATA.CLASSES.talisman.skills.map((id) => DATA.SKILLS[id].type), ['single', 'aoe', 'summon', 'heal']);
  const basePower = L.skillPower('f-fire', 1);
  for (let reborn = 0; reborn < 5; reborn += 1) {
    assert.equal(L.classRank('talisman', reborn).tier, reborn + 1);
    assert.equal(L.skillName('f-fire', reborn), DATA.SKILL_EVOLUTIONS['f-fire'][reborn]);
    assert.ok(Math.abs(L.skillPower('f-fire', 1, reborn) - basePower * (1 + 0.08 * reborn)) < 1e-9, '前五转每转 +8% 技能倍率');
  }
  assert.equal(L.classRank('talisman', 5).tier, 5, '五转仍为第五阶');
  for (let reborn = 6; reborn <= 10; reborn += 1) {
    assert.equal(L.classRank('talisman', reborn).tier, reborn, '六到十转依次解锁六到十阶');
    assert.equal(L.skillName('f-fire', reborn), DATA.SKILL_EVOLUTIONS['f-fire'][reborn - 1]);
  }
  assert.equal(L.classRank('talisman', 10).next, null, '十阶封顶');
  assert.equal(DATA.CLASSES.talisman.rankNames.length, 10);
  assert.equal(DATA.SKILL_EVOLUTIONS['f-fire'].length, 10);
  assert.ok(Math.abs(L.rebornSkillMultiplier(10) - 2.5) < 1e-9, '十转技能倍率累计 +150%');
  assert.ok(Math.abs(L.rebornStatMultiplier(10) - 3.5) < 1e-9, '十转基础属性累计 ×3.5');
  assert.ok(L.rebornSkillMultiplier(6) - L.rebornSkillMultiplier(5) > 0.2, '六转起技能倍率大幅跃迁');
  assert.ok(L.rebornStatMultiplier(6) - L.rebornStatMultiplier(5) > 0.3, '六转起属性大幅跃迁');
  assert.ok(Math.abs(L.skillPower('f-fire', 5, 10) - basePower * (1 + 0.08 * 4) * 2.5) < 1e-9, '十转累计 +150% 并与等级叠乘');
});

test('旧三职业存档 normalize 保持职业、成长与技能兼容', () => {
  for (const cls of ['warrior', 'mage', 'taoist']) {
    const raw = L.newSave(`旧${cls}`, cls);
    raw.level = 73;
    raw.reborn = 3;
    raw.gold = 456789;
    raw.settings.view = 3;
    for (const id of DATA.CLASSES[cls].skills) raw.skills[id] = 4;
    const fixed = L.normalizeSave(JSON.parse(JSON.stringify(raw)));
    assert.equal(fixed.cls, cls);
    assert.equal(fixed.level, 73);
    assert.equal(fixed.reborn, 3);
    assert.equal(fixed.gold, 456789);
    assert.equal(fixed.settings.view, 3);
    assert.equal(fixed.settings.reducedMotion, false, '旧存档补减少动效默认值');
    assert.deepEqual(Object.keys(fixed.skills), DATA.CLASSES[cls].skills);
    for (const id of DATA.CLASSES[cls].skills) assert.equal(fixed.skills[id], 4);
    assert.equal(L.classRank(cls, fixed.reborn).tier, 4);
  }
  assert.equal(DATA.CLASSES.taoist.name, '道士');
  assert.equal(DATA.CLASSES.talisman.name, '符师');
});

test('转生：满级 + 材料齐备才可转，属性倍率提升', () => {
  const save = L.newSave('转生', 'warrior');
  assert.equal(L.canReborn(save).ok, false, '未满级不能转生');
  save.level = DATA.MAX_LEVEL;
  save.mats.pill = 1;
  save.gold = 80000;
  const res = L.doReborn(save);
  assert.equal(res.ok, true);
  assert.equal(save.reborn, 1);
  assert.equal(save.level, 1);
  assert.equal(save.mats.pill, 0);
  // 对照组必须穿同一套装备：newSave 的初始武器 / 护甲带随机词条与数值浮动，
  // 拿两套不同装备比攻击力会偶发失败（随机roll高的一方反而更低）。
  const twin = L.newSave('对照', 'warrior');
  twin.equip = JSON.parse(JSON.stringify(save.equip));
  assert.ok(L.computeStats(save).atk > L.computeStats(twin).atk, '一转后同级属性应更高');
  assert.equal(L.canReborn(save).ok, false);
  assert.equal(L.mapUnlocked(save, 'abyss'), true, '一转解锁深渊魔域');
});

test('地图解锁：按等级与转生门槛', () => {
  const save = L.newSave('地图', 'warrior');
  assert.equal(L.mapUnlocked(save, 'town'), true);
  assert.equal(L.mapUnlocked(save, 'village'), true);
  assert.equal(L.mapUnlocked(save, 'mine'), false);
  assert.match(L.mapLockReason(save, 'mine'), /10 级/);
  save.level = 30;
  assert.equal(L.mapUnlocked(save, 'swamp'), true);
  assert.equal(L.mapUnlocked(save, 'abyss'), false);
  assert.match(L.mapLockReason(save, 'abyss'), /1 转/);
  assert.equal(L.mapUnlocked(save, 'nope'), false);
});

test('轮回十图：一转至十转各一张专属地图，逐转解锁且数据完整', () => {
  const tiers = DATA.MAPS.filter((m) => m.rebornTier).slice().sort((a, b) => a.rebornTier - b.rebornTier);
  assert.equal(tiers.length, DATA.MAX_REBORN, `应有 ${DATA.MAX_REBORN} 张转生地图`);
  for (let i = 0; i < tiers.length; i += 1) {
    const m = tiers[i];
    assert.equal(m.rebornTier, i + 1, `第 ${i + 1} 张应为 ${i + 1} 转地图`);
    assert.equal(m.needReborn, i + 1, `${m.id} 的转生门槛应为 ${i + 1} 转`);
    assert.match(read('renderer/legend/js/art.js'), new RegExp(`\\b${m.theme}:\\s*\\{`), `${m.id} 主题 ${m.theme} 必须已定义，否则会回退成草地`);
    assert.equal(m.mobs.length, 3, `${m.id} 应有 3 种普通怪`);
    assert.ok(DATA.MONSTERS[m.boss], `${m.id} 的首领模板必须存在`);
    assert.equal(DATA.MONSTERS[m.boss].rank, 'boss');
    assert.ok(DATA.MONSTERS[m.boss].skills.length >= 1, `${m.boss} 必须有技能`);
    for (const id of m.mobs) {
      assert.ok(DATA.MONSTERS[id], `${m.id} 引用未知怪物 ${id}`);
      assert.ok(DATA.MONSTERS[id].skills.length >= 1, `${id} 高等级普通怪必须有技能`);
    }
  }
  // 首领等级、生命与经验随转数严格递增。
  for (let i = 1; i < tiers.length; i += 1) {
    const prev = L.monsterStats(tiers[i - 1].boss);
    const cur = L.monsterStats(tiers[i].boss);
    assert.ok(cur.lv > prev.lv, `${tiers[i].id} 首领等级应高于上一转`);
    assert.ok(cur.hp > prev.hp, `${tiers[i].id} 首领生命应高于上一转`);
    assert.ok(cur.exp > prev.exp, `${tiers[i].id} 首领经验应高于上一转`);
  }
  // 逐转解锁：刚好达到该转数时才开放对应地图。
  for (let n = 0; n < DATA.MAX_REBORN; n += 1) {
    const save = L.newSave(`轮回${n}`, 'warrior');
    save.level = 1;
    save.reborn = n;
    for (const m of tiers) {
      assert.equal(L.mapUnlocked(save, m.id), m.rebornTier <= n, `${n} 转时 ${m.id} 的解锁状态不正确`);
    }
  }
  const maxed = L.newSave('满转', 'warrior');
  maxed.level = 1; maxed.reborn = DATA.MAX_REBORN;
  assert.equal(L.mapUnlocked(maxed, 'throne'), true, '十转应解锁烬火王座');
  assert.equal(L.mapLockReason(maxed, 'throne'), '');
});

/* ───────────────────────── 离线收益 / 攻城 / 成长 ───────────────────────── */

test('离线收益：不足一分钟不给、上限 8 小时、发放经验金币强化石', () => {
  const save = L.newSave('离线', 'warrior');
  save.mapId = 'village';
  assert.deepEqual(L.offlineReward(save, 30), { seconds: 30, exp: 0, gold: 0, stone: 0, ups: 0 });
  const goldBefore = save.gold;
  const r = L.offlineReward(save, 3600);
  assert.equal(r.seconds, 3600);
  assert.ok(r.exp > 0 && r.gold > 0);
  assert.equal(save.gold, goldBefore + r.gold);
  const capped = L.offlineReward(L.newSave('上限', 'warrior'), 100 * 3600);
  assert.equal(capped.seconds, DATA.OFFLINE_CAP, '离线收益上限 8 小时');
  const safe = L.newSave('主城', 'warrior');
  safe.mapId = 'town';
  assert.equal(L.offlineReward(safe, 3600).exp, 0, '安全区没有挂机收益');
});

test('攻城状态机：破门 → 斩将 → 夺旗 → 守城 → 胜利，阵亡超限失败', () => {
  const s = L.createSiege();
  assert.equal(s.phase, 'gate');
  assert.deepEqual(L.siegeTarget(s), { monster: 'sguard', count: DATA.SIEGE.gateGuards });
  for (let g = 0; g < DATA.SIEGE.gates; g += 1) {
    for (let i = 0; i < DATA.SIEGE.gateGuards; i += 1) L.siegeOnKill(s, 'sguard');
  }
  assert.equal(s.phase, 'general');
  assert.equal(L.siegeOnKill(s, 'srebel'), null, '非当前阶段目标不推进');
  assert.equal(L.siegeOnKill(s, 'sgeneral'), 'general-down');
  assert.equal(s.phase, 'flag');
  assert.equal(L.siegeTick(s, 1), null);
  assert.equal(L.siegeTick(s, DATA.SIEGE.flagTime), 'flag-captured');
  assert.equal(s.phase, 'defend');
  let last = null;
  for (let w = 0; w < DATA.SIEGE.waves; w += 1) {
    for (let i = 0; i < DATA.SIEGE.waveSize; i += 1) last = L.siegeOnKill(s, 'srebel');
  }
  assert.equal(last, 'win');
  assert.equal(s.done, true);
  assert.equal(s.win, true);
  assert.equal(L.siegeOnKill(s, 'srebel'), null, '结束后不再推进');
  assert.ok(L.siegeReward().gems > 0);

  const fail = L.createSiege();
  for (let i = 0; i < DATA.SIEGE.maxDeaths - 1; i += 1) assert.equal(L.siegeOnDeath(fail), 'death');
  assert.equal(L.siegeOnDeath(fail), 'fail');
  assert.equal(fail.done, true);
  assert.equal(fail.win, false);
});

test('成就 / 称号 / 每日任务', () => {
  const save = L.newSave('成长', 'warrior');
  save.stats.kills = 120;
  save.stats.bossKills = 1;
  const fresh = L.checkAchievements(save);
  assert.ok(fresh.includes('kill-100'));
  assert.ok(fresh.includes('boss-1'));
  assert.equal(save.achievements['kill-100'], true);
  assert.equal(L.checkAchievements(save).length, 0, '已达成的不重复发放');
  assert.equal(L.titleUnlocked(save, 'hunter'), false);
  save.stats.kills = 600;
  assert.equal(L.titleUnlocked(save, 'hunter'), true);
  assert.ok(L.availableTitles(save).includes('hunter'));
  assert.equal(L.titleUnlocked(save, 'nope'), false);

  const day = L.dayKey(Date.now());
  assert.equal(L.dailyReset(save, Date.now()), false);
  assert.equal(save.daily.date, day);
  const sign = L.dailyProgress(save, 'sign');
  assert.equal(sign.done, true);
  const gemsBefore = save.gems;
  assert.equal(L.claimDaily(save, 'sign').ok, true);
  assert.ok(save.gems > gemsBefore);
  assert.equal(L.claimDaily(save, 'sign').ok, false, '同一天不能重复领取');
  assert.equal(L.claimDaily(save, 'kill-300').ok, false, '未达成不能领取');
  save.daily.date = '2000-01-01';
  assert.equal(L.dailyReset(save, Date.now()), true, '跨天应重置');
  assert.equal(save.daily.claimed.sign, undefined);
});

/* ───────────────────────── 存档 ───────────────────────── */

test('音频默认音量全面调高，旧存档仅迁移旧默认值且保留自定义音量', () => {
  const fresh = L.newSave('音量', 'warrior');
  assert.equal(fresh.settings.musicVolume, 82);
  assert.equal(fresh.settings.sfxVolume, 100);
  assert.equal(fresh.settings.audioProfile, 3);
  const legacy = JSON.parse(JSON.stringify(fresh));
  legacy.settings.musicVolume = 30; legacy.settings.sfxVolume = 65; delete legacy.settings.audioProfile;
  const migrated = L.normalizeSave(legacy);
  assert.equal(migrated.settings.musicVolume, 82);
  assert.equal(migrated.settings.sfxVolume, 100);
  assert.equal(migrated.settings.audioProfile, 3);
  const mid = JSON.parse(JSON.stringify(fresh));
  mid.settings.musicVolume = 65; mid.settings.sfxVolume = 85; delete mid.settings.audioProfile;
  const upgraded = L.normalizeSave(mid);
  assert.equal(upgraded.settings.musicVolume, 82);
  assert.equal(upgraded.settings.sfxVolume, 100);
  const custom = JSON.parse(JSON.stringify(fresh));
  custom.settings.musicVolume = 12; custom.settings.sfxVolume = 40; delete custom.settings.audioProfile;
  const normalized = L.normalizeSave(custom);
  assert.equal(normalized.settings.musicVolume, 12);
  assert.equal(normalized.settings.sfxVolume, 40);
  assert.equal(normalized.settings.audioProfile, 3);
});

test('存档：新建、修复坏数据、导出导入往返、非法输入拒绝', () => {
  const save = L.newSave('  很长很长很长很长很长很长的名字  ', 'mage');
  assert.equal(save.name.length, 12, '名字截断到 12 字');
  assert.ok(save.equip.weapon, '开局自带武器');
  assert.equal(save.skills['m-fire'], 1);

  const fixed = L.normalizeSave({
    cls: 'taoist', name: 'x', level: 9999, exp: -5, gold: 'abc', gems: 1e99, reborn: 50,
    bag: [{ slot: 'nope' }, null, { slot: 'ring', main: { stat: 'atk', value: 5 }, quality: 99, affixes: [{ stat: 'zzz', value: 1 }, { stat: 'crit', value: 2 }] }],
    equip: { weapon: { slot: 'weapon', main: { stat: 'atk', value: 10 }, quality: 2, enhance: 999 } },
    skills: { 't-poison': 99, 't-talisman': 0 },
    mapId: 'citadel', title: 'zzz', settings: { autoBattle: 'yes', autoPotion: 500 },
    stats: { kills: -3 }
  });
  assert.equal(fixed.cls, 'taoist');
  assert.equal(fixed.level, DATA.MAX_LEVEL);
  assert.equal(fixed.exp, 0);
  assert.equal(fixed.gold, 200, '非法金币回落默认值');
  assert.equal(fixed.reborn, DATA.MAX_REBORN);
  assert.equal(fixed.bag.length, 1, '坏装备被丢弃');
  assert.equal(fixed.bag[0].quality, DATA.QUALITIES.length - 1);
  assert.equal(fixed.bag[0].affixes.length, 1, '非法词条被丢弃');
  assert.equal(fixed.equip.weapon.enhance, DATA.MAX_ENHANCE);
  assert.equal(fixed.mapId, 'village', '攻城地图不作为常驻地图');
  assert.equal(fixed.title, 'newbie');
  assert.equal(fixed.settings.autoBattle, true);
  assert.equal(fixed.settings.autoPotion, 100);
  assert.equal(fixed.stats.kills, 0);
  assert.equal(fixed.skills['t-poison'], DATA.MAX_SKILL_LEVEL, '技能等级越界被收敛');
  const noSkill = L.normalizeSave({ cls: 'taoist', level: 50, skills: { 't-talisman': 0, 't-poison': 0 } });
  assert.equal(noSkill.skills['t-talisman'], 1, '没有任何技能时补回初始技能');

  assert.equal(L.normalizeSave(null), null);
  assert.equal(L.normalizeSave({ cls: 'nope' }), null);
  assert.equal(L.importSave('not json'), null);
  assert.equal(L.importSave('{"save":{"cls":"nope"}}'), null);

  const round = L.importSave(L.exportSave(save));
  assert.equal(round.cls, save.cls);
  assert.equal(round.name, save.name);
  assert.equal(round.bag.length, save.bag.length);
  assert.equal(round.equip.weapon.name, save.equip.weapon.name);
});

test('攻城次数：每日一次，跨天重置', () => {
  const save = L.newSave('攻城', 'warrior');
  assert.equal(L.siegeAvailable(save), true);
  save.siege.used += 1;
  assert.equal(L.siegeAvailable(save), false);
  save.siege.date = '2000-01-01';
  assert.equal(L.siegeAvailable(save), true, '跨天后次数重置');
  assert.equal(save.siege.used, 0);
});

/* ───────────────────────── 注册与静态约束 ───────────────────────── */

test('注册：legend 工具窗口、应用入口与图标', () => {
  const { TOOLS, TOOL_IDS } = require('../main/tools');
  const { PHONE_DOWNLOAD_APPS } = require('../main/companion');
  assert.ok(TOOL_IDS.includes('legend'));
  assert.equal(TOOLS.legend.url, 'buddy://app/legend/legend.html');
  assert.ok(TOOLS.legend.width >= 1100 && TOOLS.legend.height >= 720);
  const app = PHONE_DOWNLOAD_APPS.find((a) => a.id === 'legend');
  assert.ok(app, '应用商城应含烬火纪元');
  assert.equal(app.kind, 'tool');
  assert.equal(app.tool, 'legend');
  assert.match(read('renderer/companion/companion.js'), /legend:\s*'<path/, '应提供专属线性图标');
});

test('渲染层静态约束：CSP、无内联样式、无网络调用与 URL 字面量', () => {
  const html = read('renderer/legend/legend.html');
  assert.match(html, /connect-src 'none'/);
  assert.match(html, /style-src 'self'/);
  assert.ok(!/style\s*=\s*["']/.test(html), 'HTML 不得使用内联 style 属性');
  assert.ok(!/<style[\s>]/.test(html), 'HTML 不得包含 <style> 块');
  const files = fs.readdirSync(path.join(ROOT, 'renderer/legend/js')).map((f) => `renderer/legend/js/${f}`);
  for (const file of files.concat(['renderer/legend/legend.html'])) {
    const src = read(file);
    assert.ok(!/\bfetch\s*\(/.test(src), `${file} 不得调用 fetch`);
    assert.ok(!/new\s+WebSocket\s*\(/.test(src), `${file} 不得创建 WebSocket`);
    assert.ok(!/XMLHttpRequest/.test(src), `${file} 不得使用 XMLHttpRequest`);
    assert.ok(!/https?:\/\//.test(src), `${file} 不得出现 http(s):// 字面量`);
  }
  for (const m of html.matchAll(/<script src="([^"]+)"/g)) {
    assert.ok(fs.existsSync(path.join(ROOT, 'renderer/legend', m[1])), `脚本不存在：${m[1]}`);
  }
  assert.ok(fs.existsSync(path.join(ROOT, 'renderer/legend/legend.css')));
});

/* ───────────────────────── 世界层 / 界面层冒烟 ───────────────────────── */

function loadRenderer() {
  globalThis.self = globalThis;
  for (const name of ['data', 'liveops-data', 'icons', 'sprites', 'logic', 'art', 'world', 'ui']) {
    const file = path.join(ROOT, 'renderer/legend/js', `${name}.js`);
    vm.runInThisContext(fs.readFileSync(file, 'utf8'), { filename: file });
  }
  return globalThis.LG;
}

const fakeCtx = () => new Proxy({}, {
  get: (t, k) => {
    if (k in t) return t[k];
    // 渐变要返回带 addColorStop 的对象，否则「用了渐变」这条路径在桩里根本走不到
    if (k === 'createLinearGradient' || k === 'createRadialGradient') {
      return () => ({ addColorStop() {} });
    }
    return () => {};
  },
  set: (t, k, v) => { t[k] = v; return true; }
});

function makeWorld(save, hooks = {}, random, canvas) {
  const targetCanvas = canvas || { width: 1280, height: 800, getContext: () => fakeCtx() };
  const options = { canvas: targetCanvas, getSave: () => save, hooks };
  if (random) options.random = random;
  return globalThis.LG.createWorld(options);
}

function geared(cls, level) {
  const save = L.newSave('冒烟', cls);
  save.level = level;
  for (const slot of DATA.SLOT_IDS) {
    save.equip[slot] = L.makeItem(level, { slot, quality: 3, cls, r: seq([0.5]) });
  }
  for (const id of DATA.CLASSES[cls].skills) save.skills[id] = 3;
  save.potions.hp = 20;
  save.potions.mp = 20;
  return save;
}

function enemyCombatWorld(tpl = 'wolfking', canvas) {
  loadRenderer();
  const save = geared('warrior', 60);
  save.settings.autoBattle = false; save.settings.autoSkill = false; save.settings.autoPotion = 0;
  const logs = []; const announces = [];
  const world = makeWorld(save, { log: (m) => logs.push(m), announce: (m) => announces.push(m), changed() {}, sfx() {}, toast() {} }, () => 0.5, canvas);
  world.loadMap('activity:sword');
  world.W.monsters = []; world.W.obstacles = [];
  const p = world.W.player;
  p.x = 900; p.y = 500; p.hp = p.maxHp; p.invuln = 0; p.inCamp = false; p.stats.dodge = 0;
  const m = world.spawnMonster(tpl, p.x + 50, p.y, { isBoss: DATA.MONSTERS[tpl].rank === 'boss' });
  m.atkTimer = 999; m.skillDelay = 0;
  p.target = m; p.lock = m;
  return { world, save, p, m, logs, announces };
}

test('敌方 Boss 三阶段即时公告并真实提高技能伤害、缩短冷却', () => {
  const { world, p, m, logs, announces } = enemyCombatWorld('wolfking');
  p.stats.def = 0; p.stats.dmgRed = 0; // 隔离防御取整，直接验证同一技能的阶段倍率。
  const id = DATA.MONSTERS.wolfking.skills[0]; const sk = DATA.ENEMY_SKILLS[id];
  world.update(0.01);
  assert.equal(m.casting.id, id);
  world.update(sk.windup);
  const phaseOneLoss = p.maxHp - p.hp;
  assert.ok(phaseOneLoss > 0, '一阶段技能必须真实命中');
  m.hp = m.maxHp * 0.65; m.atkTimer = 999; world.update(0.01);
  assert.equal(m.phase, 2); assert.equal(world.hud().boss.phaseName, '过载阶段');
  m.hp = m.maxHp * 0.32; m.atkTimer = 999; world.update(0.01);
  assert.equal(m.phase, 3); assert.equal(world.hud().boss.phaseName, '终末阶段');
  p.hp = p.maxHp; m.skillCds[id] = 0; m.skillDelay = 0; m.atkTimer = 999;
  world.update(0.01); world.update(sk.windup);
  const phaseThreeLoss = p.maxHp - p.hp;
  assert.ok(phaseThreeLoss > phaseOneLoss * 1.2, `三阶段倍率应真实生效：${phaseOneLoss} → ${phaseThreeLoss}`);
  assert.ok(Math.abs(m.skillCds[id] - sk.cd * 0.72) < 0.001, '三阶段冷却倍率应真实生效');
  assert.ok(logs.some((line) => line.includes('阶段 2/3')) && logs.some((line) => line.includes('阶段 3/3')));
  assert.ok(announces.some((line) => line.includes('终末阶段')));
});

test('敌方读条停止普攻，结束时真实命中范围内玩家与召唤兽且不重复结算', () => {
  const { world, p, m } = enemyCombatWorld('wolfking');
  const sk = DATA.ENEMY_SKILLS[DATA.MONSTERS.wolfking.skills[0]];
  world.W.summon = { x: p.x + 5, y: p.y, hp: 5000, maxHp: 5000, atk: 1, atkTimer: 999, face: 1, hit: 0 };
  world.update(0.01);
  assert.ok(m.casting && m.casting.duration === sk.windup);
  const summonHp = world.W.summon.hp;
  world.update(sk.windup * 0.5);
  assert.equal(p.hp, p.maxHp, '读条期间不得穿插普通攻击');
  assert.equal(world.W.summon.hp, summonHp);
  world.update(sk.windup * 0.5 + 0.01);
  assert.ok(p.hp < p.maxHp, '读条结束应通过 calcDamage/damagePlayer 扣血');
  assert.ok(world.W.summon.hp < summonHp, '范围内召唤兽也应受伤');
  assert.equal(m.casting, null);
  const hits = world.W.texts.filter((t) => /^-\d/.test(t.text)).length;
  world.update(0.01);
  assert.equal(world.W.texts.filter((t) => /^-\d/.test(t.text)).length, hits, '同一次读条不能重复结算');
});

test('召唤兽读条中消散会取消旧圈并重新追击玩家，不误取消玩家目标', () => {
  const { world, p, m } = enemyCombatWorld('wolfking');
  const sk = DATA.ENEMY_SKILLS.packHowl;
  world.W.summon = { x: p.x + 40, y: p.y, hp: 1, maxHp: 1, atk: 1, atkTimer: 999, face: 1, hit: 0 };
  const killer = world.spawnMonster('rabbit', p.x + 45, p.y);
  killer.st.atk = 100000; killer.atkTimer = 0; killer.target = world.W.summon;
  // 反向遍历让 Boss 先对召唤兽开读条，再由另一只怪真实击杀召唤兽。
  world.W.monsters = [killer, m];
  world.update(0.01);
  assert.equal(world.W.summon, null);
  assert.equal(m.casting, null, '目标消散必须立即取消旧读条');
  assert.equal(m.target, null);
  m.skillDelay = 999; m.skillCds.packHowl = 999;
  world.update(sk.windup + 0.1);
  assert.equal(p.hp, p.maxHp, '已取消的旧圈不得在之后结算');
  assert.equal(m.target, p, '下一帧必须重新选择存活玩家，不得保留旧对象');
  m.atkTimer = 0;
  world.update(0.01);
  assert.ok(p.hp < p.maxHp, '重选后应能真实攻击玩家');

  const playerTarget = enemyCombatWorld('wolfking');
  playerTarget.world.update(0.01);
  assert.equal(playerTarget.m.target, playerTarget.p);
  playerTarget.world.update(0.1);
  assert.ok(playerTarget.m.casting, '玩家目标合法时不能被新校验误取消');
});

test('Boss 自身范围圈击杀召唤兽后清除旧目标，不重放旧圈且能重选玩家', () => {
  const { world, p, m } = enemyCombatWorld('wolfking');
  const sk = DATA.ENEMY_SKILLS.packHowl;
  const sum = world.W.summon = { x: p.x + 40, y: p.y, hp: 1, maxHp: 1, atk: 1, atkTimer: 999, face: 1, hit: 0 };
  world.update(0.01);
  assert.equal(m.target, sum);
  const oldCast = m.casting;
  assert.ok(oldCast);
  world.update(sk.windup + 0.02);
  assert.equal(world.W.summon, null, '本次真实范围伤害必须杀死召唤兽');
  assert.equal(m.casting, null);
  assert.equal(m.target, null, '致死清理必须同步解除 Boss 的旧目标');
  p.hp = p.maxHp; m.skillDelay = 999; m.skillCds.packHowl = 999; m.atkTimer = 999;
  world.update(0.01);
  assert.equal(m.target, p, '下一帧应对照当前 W.summon 并重选存活玩家');
  assert.equal(m.casting, null);
  world.update(sk.windup + 0.1);
  assert.equal(p.hp, p.maxHp, '已结束的旧圈不能因目标重选而重复结算');
});

test('预警合并系统与游戏减少动效，Node 无 matchMedia 安全且保留高对比边界', () => {
  const arcs = [];
  const ctx = new Proxy({}, {
    get: (target, key) => {
      if (key === 'arc') return (x, y, r) => arcs.push({ r, color: ctx.strokeStyle, width: ctx.lineWidth });
      if (key === 'createLinearGradient' || key === 'createRadialGradient') return () => ({ addColorStop() {} });
      if (key in target) return target[key];
      return () => {};
    },
    set: (target, key, value) => { target[key] = value; return true; }
  });
  const canvas = { width: 1280, height: 800, getContext: () => ctx };
  const { world, m, save } = enemyCombatWorld('wolfking', canvas);
  world.update(0.01); world.update(0.2);
  const original = globalThis.LG.art.drawEnemyTelegraphs;
  const mediaDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'matchMedia');
  const radius = m.casting.radius;
  function renderedTelegraphArcs() {
    arcs.length = 0;
    world.render();
    return arcs.filter((a) => a.color === DATA.ENEMY_SKILLS.packHowl.color);
  }
  try {
    delete globalThis.matchMedia;
    save.settings.reducedMotion = false;
    assert.ok(renderedTelegraphArcs().some((a) => a.r < radius - 1), 'Node 无 matchMedia 时必须安全且保留普通收缩圈');
    globalThis.matchMedia = () => ({ matches: false });
    save.settings.reducedMotion = true;
    assert.ok(!renderedTelegraphArcs().some((a) => a.r < radius - 1), '游戏内开关必须驱动 world.render 减少动效');
    save.settings.reducedMotion = false;
    globalThis.matchMedia = () => ({ matches: true });
    assert.ok(!renderedTelegraphArcs().some((a) => a.r < radius - 1), '系统偏好必须独立驱动 world.render 减少动效');
  } finally {
    if (mediaDescriptor) Object.defineProperty(globalThis, 'matchMedia', mediaDescriptor);
    else delete globalThis.matchMedia;
  }

  function arcsFor(reduced) {
    arcs.length = 0;
    original(ctx, { x: 0, y: 0, w: 5000, h: 5000 }, world.W, reduced);
    return arcs.slice();
  }
  const reduced = arcsFor(true);
  assert.ok(reduced.some((a) => a.r === radius && a.color === 'rgba(5, 10, 9, 0.92)' && a.width >= 6), '危险圈必须有深色底描边');
  assert.ok(reduced.some((a) => a.r === radius && a.color === DATA.ENEMY_SKILLS.packHowl.color), '深色底层上仍须画技能亮色边线');
  assert.ok(reduced.some((a) => a.r === radius && a.color === '#f4d58a'), '减少动效仍须保留真实进度弧');
  assert.ok(!reduced.some((a) => a.r < radius - 1), '减少动效不得绘制收缩圆');
  assert.ok(arcsFor(false).some((a) => a.r < radius - 1), '普通模式保留收缩提示');
});

test('敌方技能落点固定，读条期间走出半径可完整躲避', () => {
  const { world, p, m } = enemyCombatWorld('firedragon');
  const sk = DATA.ENEMY_SKILLS[DATA.MONSTERS.firedragon.skills[0]];
  world.update(0.01);
  const cast = { x: m.casting.x, y: m.casting.y, radius: m.casting.radius };
  assert.equal(cast.x, p.x); assert.equal(cast.y, p.y);
  p.x += cast.radius + 100;
  world.update(0.2);
  assert.equal(m.casting.x, cast.x); assert.equal(m.casting.y, cast.y, '预警不得追踪移动后的玩家');
  world.update(sk.windup);
  assert.equal(p.hp, p.maxHp, '离开固定范围必须无伤');
  assert.equal(m.casting, null);
});

test('45 级以上普通怪会施法，新手普通怪仍不施法', () => {
  const high = enemyCombatWorld('golem');
  high.world.update(0.01);
  assert.ok(high.m.casting, '熔岩巨像应进入真实读条');
  assert.equal(high.world.hud().boss, null, '普通怪不能占用独立 Boss HUD');
  assert.equal(high.world.hud().target.casting.name, DATA.ENEMY_SKILLS.moltenSlam.name);
  high.world.render();
  const low = enemyCombatWorld('rabbit');
  low.world.update(2);
  assert.equal(low.m.casting, null);
});

test('怪物死亡、脱战回巢与换图会取消读条且不再结算', () => {
  const death = enemyCombatWorld('wolfking');
  death.world.update(0.01);
  death.m.hp = 1;
  assert.equal(death.world.manualCast('w-slash'), true);
  assert.ok(death.m.dead); assert.equal(death.m.casting, null);
  death.world.update(3);
  assert.equal(death.p.hp, death.p.maxHp, '死亡怪物不得延迟结算');

  const leash = enemyCombatWorld('wolfking');
  leash.world.update(0.01);
  leash.m.homeX = leash.m.x - 600;
  leash.world.update(0.01);
  assert.ok(leash.m.returning); assert.equal(leash.m.casting, null);
  leash.world.update(3);
  assert.equal(leash.p.hp, leash.p.maxHp, '脱战回巢不得延迟结算');

  const changed = enemyCombatWorld('wolfking');
  changed.world.update(0.01); const old = changed.m;
  changed.world.loadMap('town');
  assert.equal(old.casting, null, '换图应清理旧实体读条引用');
  changed.world.update(3);
  assert.equal(changed.p.hp, changed.p.maxHp);
});

test('Boss HUD 优先锁定目标，回退交战/最近 Boss，并包含真实读条快照', () => {
  const { world, p, m } = enemyCombatWorld('wolfking');
  const other = world.spawnMonster('corpseking', p.x + 20, p.y, { isBoss: true });
  other.atkTimer = 999; other.skillDelay = 999; other.target = p;
  assert.equal(world.hud().boss.uid, m.uid, '锁定 Boss 优先');
  p.lock = null; p.target = other;
  assert.equal(world.hud().boss.uid, other.uid, '当前目标 Boss 其次');
  p.target = null; m.target = null;
  assert.equal(world.hud().boss.uid, other.uid, '无锁定时优先交战 Boss');
  other.target = null; other.x = p.x + 250;
  assert.equal(world.hud().boss.uid, m.uid, '均无交战时选择最近存活 Boss');
  p.target = m; p.lock = m; world.update(0.01);
  const boss = world.hud().boss;
  assert.equal(boss.phase, 1); assert.equal(boss.casting.x, p.x); assert.equal(boss.casting.y, p.y);
  assert.ok(boss.casting.remaining > 0 && boss.casting.duration >= 1.4 && boss.casting.progress >= 0 && boss.casting.progress <= 1);
  m.dead = true; other.dead = true;
  assert.equal(world.hud().boss, null);
});

test('世界层冒烟：载入地图、自动战斗、掉落拾取、技能、药水与渲染', () => {
  const LG = loadRenderer();
  const save = geared('warrior', 30);
  const logs = [];
  const world = makeWorld(save, { log: (m) => logs.push(m), changed() {}, announce() {}, sfx() {}, toast() {} });
  world.loadMap('village');
  world.refreshStats();
  assert.equal(world.W.mapId, 'village');
  assert.ok(world.W.monsters.length >= 20, '进入野外应刷满怪物');
  assert.equal(world.W.obstacles.length > 0, true);

  for (let i = 0; i < 30 * 60; i += 1) world.update(1 / 30);
  assert.ok(save.stats.kills > 0, `自动战斗应产生击杀（实际 ${save.stats.kills}）`);
  assert.ok(save.gold > 200, '击杀应获得金币');
  world.render();

  // 掉落：自动拾取进背包，自动回收按品质。
  const p = world.W.player;
  const before = save.bag.length;
  world.W.drops.push({ type: 'item', item: L.makeItem(20, { slot: 'ring', quality: 4, cls: 'warrior', r: seq([0.5]) }), x: p.x, y: p.y, t: 0 });
  world.update(0.05);
  assert.equal(save.bag.length, before + 1, '自动拾取应进背包');
  save.settings.autoRecycle = 0;
  world.W.drops.push({ type: 'item', item: L.makeItem(20, { slot: 'neck', quality: 0, cls: 'warrior', r: seq([0.5]) }), x: p.x, y: p.y, t: 0 });
  const goldBefore = save.gold;
  world.update(0.05);
  assert.equal(save.bag.length, before + 1, '自动回收品质内的装备不进背包');
  assert.ok(save.gold >= goldBefore);

  // 材料掉落
  world.W.drops.push({ type: 'material', id: 'stone', count: 2, x: p.x, y: p.y, t: 0 });
  const stoneBefore = save.mats.stone;
  world.update(0.05);
  assert.equal(save.mats.stone, stoneBefore + 2);

  // 药水
  p.hp = 10;
  const potBefore = save.potions.hp;
  assert.equal(world.usePotion('hp'), true);
  assert.equal(save.potions.hp, potBefore - 1);
  assert.ok(p.hp > 10);

  // 各主题渲染不抛错
  for (const map of DATA.MAPS) {
    if (map.siege) continue;
    if (!L.mapUnlocked(save, map.id)) continue;
    world.loadMap(map.id);
    world.render();
  }
});

test('世界层冒烟：四职业技能施放、冷却与增益', () => {
  const LG = loadRenderer();
  for (const cls of DATA.CLASS_IDS) {
    const save = geared(cls, 60);
    const world = makeWorld(save, { log() {}, changed() {}, announce() {}, sfx() {}, toast() {} });
    world.loadMap('village');
    world.refreshStats();
    const p = world.W.player;
    const mob = world.spawnMonster('boar', p.x + 40, p.y);
    p.target = mob;
    const first = DATA.CLASSES[cls].skills[0];
    assert.equal(world.manualCast(first), true, `${cls} 首个技能应可施放`);
    assert.ok(world.W.cds[first] > 0, '施放后进入冷却');
    assert.equal(world.manualCast(first), false, '冷却中不可再次施放');
    const buff = DATA.CLASSES[cls].skills.find((id) => DATA.SKILLS[id].type === 'buff' || DATA.SKILLS[id].type === 'summon' || DATA.SKILLS[id].type === 'heal');
    if (buff) {
      if (DATA.SKILLS[buff].type === 'summon') {
        assert.equal(world.manualCast(buff), true);
        assert.ok(world.W.summon, '召唤技能应生成战魂');
      } else if (DATA.SKILLS[buff].type === 'heal') {
        p.hp = Math.round(p.maxHp * 0.3);
        assert.equal(world.manualCast(buff), true);
        assert.ok(p.hp > Math.round(p.maxHp * 0.3), '治疗应回血');
      } else {
        p.mp = p.maxMp;
        assert.equal(world.manualCast(buff), true);
        assert.ok(Object.keys(p.buffs).length > 0, '增益应生效');
      }
    }
    for (let i = 0; i < 90; i += 1) world.update(1 / 30);
    world.render();
  }
});

test('符师真实战斗：火符命中、毒篆持续伤害、骨架召唤与回春', () => {
  loadRenderer();
  const save = geared('talisman', 60);
  save.settings.autoBattle = false;
  save.settings.autoSkill = false;
  const world = makeWorld(save, { log() {}, changed() {}, announce() {}, sfx() {}, toast() {} });
  world.loadMap('village');
  world.refreshStats();
  const p = world.W.player;
  let mob = world.spawnMonster('boar', p.x + 40, p.y);
  p.target = mob;

  assert.equal(world.manualCast('f-fire'), true);
  for (let i = 0; i < 10; i += 1) world.update(1 / 30);
  assert.ok(mob.hp < mob.maxHp, '离焰火符弹道应造成实际伤害');
  assert.ok(world.W.cds['f-fire'] > 0);

  if (mob.dead) { mob = world.spawnMonster('boar', p.x + 40, p.y); p.target = mob; }
  p.mp = p.maxMp;
  assert.equal(world.manualCast('f-poison'), true);
  assert.ok(mob.dotT > 0 && mob.dotDmg > 0, '毒篆应设置真实持续伤害');
  p.mp = p.maxMp;
  assert.equal(world.manualCast('f-skeleton'), true);
  assert.ok(world.W.summon && world.W.summon.kind === 'skeleton', '应召唤骨架而非仅展示文本');
  p.hp = Math.round(p.maxHp * 0.3);
  p.mp = p.maxMp;
  assert.equal(world.manualCast('f-renew'), true);
  assert.ok(p.hp > Math.round(p.maxHp * 0.3), '回春灵符应实际回血');
  world.render();
});

test('世界层冒烟：攻城开局、刷出守军、每日次数限制', () => {
  loadRenderer();
  const save = geared('taoist', 80);
  save.reborn = 1;
  const logs = [];
  const world = makeWorld(save, { log: (m) => logs.push(m), changed() {}, announce() {}, sfx() {}, toast() {}, siegeEnd() {} });
  const res = world.startSiege();
  assert.equal(res.ok, true);
  assert.equal(world.W.mapId, 'citadel');
  assert.equal(world.W.siege.phase, 'gate');
  assert.ok(world.W.marks.some((mk) => mk.kind === 'flag'));
  for (let i = 0; i < 30 * 20; i += 1) world.update(1 / 30);
  assert.ok(world.W.monsters.some((m) => m.tpl === 'sguard'), '应刷出城门守卫');
  world.render();
  assert.equal(world.startSiege().ok, false, '每日只能攻城一次');
  world.leaveSiege('town');
  assert.equal(world.W.mapId, 'town');
  assert.equal(world.W.siege, null);

  const locked = L.newSave('未解锁', 'warrior');
  const w2 = makeWorld(locked, {});
  assert.equal(w2.startSiege().ok, false, '未一转不能攻城');
});

test('界面层冒烟：11 个面板渲染与关键操作', () => {
  const LG = loadRenderer();
  const els = new Map();
  const makeEl = () => {
    const el = {
      value: '', textContent: '', scrollTop: 0, disabled: false, dataset: {}, style: {},
      children: [],
      classList: { add() {}, remove() {}, contains: () => false, toggle() {} },
      addEventListener() {},
      appendChild(c) { el.children.push(c); return c; },
      removeChild() {},
      querySelector: () => makeEl(),
      querySelectorAll: () => [],
      getAttribute: () => null,
      setAttribute() {},
      getContext: () => fakeCtx(),
      select() {}
    };
    let html = '';
    Object.defineProperty(el, 'innerHTML', { get: () => html, set: (v) => { html = String(v); } });
    return el;
  };
  const doc = {
    querySelector: (sel) => { if (!els.has(sel)) els.set(sel, makeEl()); return els.get(sel); },
    querySelectorAll: () => [],
    getElementById: (id) => doc.querySelector(`#${id}`),
    createElement: () => makeEl(),
    addEventListener() {},
    execCommand: () => true
  };
  global.document = doc;
  Object.defineProperty(globalThis, 'navigator', { value: { clipboard: { writeText: async () => {} } }, configurable: true, writable: true });

  const save = geared('mage', 40);
  const world = makeWorld(save, { log() {}, changed() {}, announce() {}, sfx() {}, toast() {} });
  world.loadMap('town');
  world.refreshStats();
  let replaced = null;
  const ui = LG.createUI({
    getSave: () => save,
    world,
    hooks: { changed() {}, sfx() {}, replaceSave: (next) => { replaced = next; } }
  });
  ui.bind();
  ui.refreshTop();
  ui.renderSkillBar();
  ui.tickHud();
  ui.drawMinimap();
  ui.log('测试日志', 'system');
  ui.banner('测试公告');
  ui.toast('测试提示', 'warn');

  for (const name of ['role', 'bag', 'skill', 'enhance', 'reborn', 'map', 'shop', 'siege', 'daily', 'ach', 'settings']) {
    ui.open(name);
  }
  ui.open('bag');
  const item = L.makeItem(40, { slot: 'weapon', quality: 5, cls: 'mage', r: seq([0.5]) });
  save.bag.push(item);
  ui.handle('bag-sel', item.id);
  ui.handle('equip', item.id);
  assert.equal(save.equip.weapon.id, item.id, '点击装备应穿上');
  ui.handle('equip-best');
  ui.handle('sort-bag');
  ui.handle('recycle-q', '0');
  const lockItem = L.makeItem(10, { slot: 'ring', quality: 0, r: seq([0.5]) });
  save.bag.push(lockItem);
  ui.handle('bag-sel', lockItem.id);
  ui.handle('lock', lockItem.id);
  assert.equal(lockItem.locked, true);
  ui.handle('recycle-one', lockItem.id);
  assert.ok(save.bag.includes(lockItem), '锁定的装备不能被回收');

  ui.open('shop');
  const hpBefore = save.potions.hp;
  save.gold = 1e6;
  ui.handle('buy', 'gold:hp1');
  assert.equal(save.potions.hp, hpBefore + 5);
  const stoneBefore = save.mats.stone;
  ui.handle('buy', 'gem:stone10');
  assert.equal(save.mats.stone, stoneBefore, '元宝不足时不能购买');
  save.gems = 1000;
  ui.handle('buy', 'gem:stone10');
  assert.equal(save.mats.stone, stoneBefore + 10);
  ui.handle('buy', 'gem:chest');

  ui.open('enhance');
  ui.handle('enh-sel', 'equip:weapon');
  const enhBefore = save.equip.weapon.enhance;
  save.mats.stone = 99;
  save.mats.oil = 5;
  ui.handle('enhance');
  assert.equal(save.equip.weapon.enhance, enhBefore + 1, '强化应 +1');
  ui.handle('bless');
  assert.ok(save.equip.weapon.bless > 0);

  ui.open('skill');
  save.mats.page = 99;
  const lvBefore = save.skills['m-fire'];
  ui.handle('skill-up', 'm-fire');
  assert.equal(save.skills['m-fire'], lvBefore + 1);

  ui.open('daily');
  const gemsBefore = save.gems;
  ui.handle('claim-daily', 'sign');
  assert.ok(save.gems > gemsBefore);

  ui.open('ach');
  ui.handle('set-title', 'newbie');

  ui.open('map');
  ui.handle('goto-map', 'village');
  assert.equal(world.W.mapId, 'village');

  ui.open('settings');
  ui.handle('toggle', 'sound');
  assert.equal(save.settings.sound, false);
  ui.handle('export');
  const area = doc.getElementById('save-text');
  assert.ok(area.value.includes('"game":"legend"'), '导出应写入文本框');
  ui.handle('confirm-import');
  assert.ok(replaced && replaced.cls === 'mage', '导入应回调替换存档');
  ui.handle('reset');
  ui.close();
  ui.open('role');
  ui.open('enhance');
  assert.deepEqual(ui.stack(), ['role', 'enhance'], '嵌套入口应进入同一 LIFO 栈');
  ui.close();
  assert.deepEqual(ui.stack(), ['role'], 'Esc / 安卓返回使用的 close 只关闭最上层');
  ui.close();
  assert.deepEqual(ui.stack(), []);
  ui.open('settings');
  ui.handle('toggle', 'reducedMotion');
  assert.equal(save.settings.reducedMotion, true);
  ui.close();
  delete global.document;
  delete globalThis.navigator;
});

/* ───────────────────────── 安卓外壳 ───────────────────────── */

const ANDROID = path.join(ROOT, 'android');

test('安卓工程文件齐全', () => {
  const need = [
    'settings.gradle',
    'build.gradle',
    'gradle.properties',
    'README.md',
    'gradlew',
    'gradlew.bat',
    'gradle/wrapper/gradle-wrapper.jar',
    'gradle/wrapper/gradle-wrapper.properties',
    'app/build.gradle',
    'app/src/main/AndroidManifest.xml',
    'app/src/main/java/com/buddy/legend/MainActivity.java',
    'app/src/main/java/com/buddy/legend/Updater.java',
    'app/src/main/res/xml/file_paths.xml',
    'app/src/main/res/values/strings.xml',
    'app/src/main/res/values/colors.xml',
    'app/src/main/res/values/styles.xml',
    'app/src/main/res/mipmap-anydpi-v26/ic_launcher.xml',
    'app/src/main/res/mipmap-anydpi-v26/ic_launcher_round.xml',
  ];
  for (const rel of need) {
    assert.ok(fs.existsSync(path.join(ANDROID, rel)), `缺少 android/${rel}`);
  }
  const gradle = fs.readFileSync(path.join(ANDROID, 'app/build.gradle'), 'utf8');
  assert.match(gradle, /syncLegendAssets/, 'app/build.gradle 应注册资源同步任务');
  assert.match(gradle, /merge.*Assets/, '资源同步任务应挂到 merge*Assets');
  assert.match(gradle, /lint/i, 'lint 任务也要显式依赖资源同步，否则 release 构建会被隐式依赖校验拦住');
  assert.match(gradle, /namespace 'com\.buddy\.legend'/);
  // 签名口令不能进仓库
  const ignore = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8');
  assert.match(ignore, /android\/keystore\.properties/);
  assert.match(ignore, /android\/local\.properties/);
});

test('安卓清单只申请更新所需的两个权限并禁止明文流量', () => {
  const raw = fs.readFileSync(path.join(ANDROID, 'app/src/main/AndroidManifest.xml'), 'utf8');
  // 注释里会提到权限名，做断言前先剥掉，避免「注释里有」被误判成「声明了」。
  const manifest = raw.replace(/<!--[\s\S]*?-->/g, '');
  const perms = [...manifest.matchAll(/<uses-permission android:name="([^"]+)"/g)].map((m) => m[1]).sort();
  assert.deepEqual(perms, [
    'android.permission.INTERNET',
    'android.permission.REQUEST_INSTALL_PACKAGES'
  ], '权限清单必须精确：只有更新要用的 INTERNET 与安装包权限，不能多也不能少');
  assert.ok(!/ACCESS_NETWORK_STATE|READ_EXTERNAL|WRITE_EXTERNAL|READ_PHONE|ACCESS_FINE_LOCATION/.test(manifest), '不得夹带无关权限');
  assert.match(manifest, /usesCleartextTraffic="false"/, '更新通道只走 https');
  assert.match(manifest, /android:exported="true"/);
  assert.match(manifest, /launchMode="singleTask"/);
  assert.match(manifest, /configChanges="[^"]*orientation[^"]*screenSize/);
  // FileProvider：不导出、只授权 cache/updates/ 一个目录
  assert.match(manifest, /androidx\.core\.content\.FileProvider/);
  assert.match(manifest, /android:authorities="\$\{applicationId\}\.fileprovider"/);
  assert.match(manifest, /android:exported="false"/);
  assert.match(manifest, /android:grantUriPermissions="true"/);
  const paths = fs.readFileSync(path.join(ANDROID, 'app/src/main/res/xml/file_paths.xml'), 'utf8');
  const exposed = [...paths.matchAll(/<(cache-path|files-path|external-path|external-files-path)[^>]*path="([^"]*)"/g)]
    .map((m) => `${m[1]}:${m[2]}`);
  assert.deepEqual(exposed, ['cache-path:updates/'], 'FileProvider 只能暴露更新缓存目录');
});

test('自动更新器：清单校验、版本比较、下载校验与安装入口', () => {
  const src = fs.readFileSync(
    path.join(ANDROID, 'app/src/main/java/com/buddy/legend/Updater.java'),
    'utf8'
  );
  // 更新通道：两个地址互为备份，且都必须是 https
  const urls = [...src.matchAll(/"(https:\/\/[^"]+)"/g)].map((m) => m[1]);
  assert.ok(urls.length >= 2, '应至少配置两个清单地址互为备份');
  assert.ok(urls.some((u) => u.includes('releases/download/android-latest/android-latest.json')));
  assert.ok(urls.some((u) => u.includes('raw.githubusercontent.com') && u.endsWith('android/latest.json')));
  assert.ok(urls.every((u) => u.startsWith('https://')), '更新通道只能是 https');
  // 清单字段与校验
  for (const key of ['versionCode', 'versionName', 'apkUrl', 'sha256', 'size']) {
    assert.ok(src.includes(`"${key}"`), `清单应读取 ${key}`);
  }
  assert.match(src, /apkUrl\.startsWith\("https:\/\/"\)/, 'apkUrl 必须是 https');
  assert.match(src, /sha256\.length\(\) != 64/, '缺少校验值的清单必须拒绝');
  assert.match(src, /MessageDigest\.getInstance\("SHA-256"\)/, '安装包要算 SHA-256');
  assert.match(src, /!update\.sha256\.equals\(sha256\(part\)\)/, '哈希不一致必须中止安装');
  assert.match(src, /found\.versionCode <= localVersionCode\(\)/, '只有版本号更大才算新版本');
  // 下载与安装
  assert.match(src, /setInstanceFollowRedirects\(true\)/, 'Release 下载会 302 到对象存储，必须跟随跳转');
  assert.match(src, /setConnectTimeout/);
  assert.match(src, /setReadTimeout/);
  assert.match(src, /canRequestPackageInstalls\(\)/, '安卓 8+ 需先确认是否允许安装未知来源');
  assert.match(src, /ACTION_MANAGE_UNKNOWN_APP_SOURCES/);
  assert.match(src, /FileProvider\.getUriForFile/);
  assert.match(src, /application\/vnd\.android\.package-archive/);
  assert.match(src, /FLAG_GRANT_READ_URI_PERMISSION/);
  assert.ok(!/Runtime\.getRuntime|exec\(|ProcessBuilder/.test(src), '更新器不得执行外部命令');
});

test('更新清单 android/latest.json 与构建版本自洽', () => {
  const manifestPath = path.join(ANDROID, 'latest.json');
  assert.ok(fs.existsSync(manifestPath), '缺少 android/latest.json（发布脚本会生成它）');
  const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const gradle = fs.readFileSync(path.join(ANDROID, 'app/build.gradle'), 'utf8');
  const code = Number(/versionCode\s+(\d+)/.exec(gradle)[1]);
  const name = /versionName\s+'([^']+)'/.exec(gradle)[1];
  assert.equal(m.versionCode, code, '清单 versionCode 必须与 build.gradle 一致，否则新包会被当成旧版本');
  assert.equal(m.versionName, name, '清单 versionName 必须与 build.gradle 一致');
  assert.match(m.sha256, /^[0-9a-f]{64}$/, '必须带安装包 SHA-256');
  assert.ok(Number.isInteger(m.size) && m.size > 0, '必须带安装包字节数');
  assert.match(m.apkUrl, /^https:\/\/github\.com\/[^/]+\/[^/]+\/releases\/download\/android-latest\//);
  assert.ok(m.apkUrl.endsWith(`JinHuoJiYuan-${name}-release.apk`), '下载地址应与产物命名一致');
  assert.ok(Array.isArray(m.notes) && m.notes.length > 0, '应带更新说明');
});

test('MainActivity 只服务 legend.app 虚拟主机并关闭文件访问', () => {
  const src = fs.readFileSync(
    path.join(ANDROID, 'app/src/main/java/com/buddy/legend/MainActivity.java'),
    'utf8'
  );
  assert.match(src, /HOST\s*=\s*"legend\.app"/);
  assert.ok(src.includes('"https://" + HOST + "/legend/legend.html"'), '启动地址应是虚拟主机下的游戏页');
  assert.match(src, /web\.loadUrl\(START_URL\)/);
  assert.match(src, /shouldInterceptRequest/);
  assert.match(src, /!HOST\.equals\(uri\.getHost\(\)\)\)\s*return blocked\(\)/, '非虚拟主机必须拒绝');
  assert.match(src, /path\.contains\("\.\."\)/, '必须拦截路径穿越');
  assert.match(src, /403/);
  assert.match(src, /setAllowFileAccess\(false\)/);
  assert.match(src, /setAllowContentAccess\(false\)/);
  assert.match(src, /setDomStorageEnabled\(true\)/, '存档依赖 localStorage');
  assert.match(src, /LG\.ui\.close\(\)/, '返回键应先关闭面板');
  assert.ok(
    !/HttpURLConnection|OkHttp|java\.net\.URL|openConnection/.test(src),
    '联网代码只允许出现在 Updater 里，外壳不得自己发请求'
  );
  // 暴露给页面的桥：只有版本号与一个检查更新动作
  assert.match(src, /addJavascriptInterface\(new Bridge\(\), "LegendNative"\)/);
  const bridge = src.slice(
    src.indexOf('private final class Bridge'),
    src.indexOf('private void checkUpdate(final boolean manual)')
  );
  const exposed = [...bridge.matchAll(/@JavascriptInterface\s+public\s+[\w<>\[\]]+\s+(\w+)\(/g)].map((m) => m[1]);
  assert.deepEqual(exposed.sort(), ['checkUpdate', 'version', 'versionCode'], '桥上只暴露版本号与检查更新');
  assert.ok(!/canRequestPackageInstalls|openInstallPermissionSettings/.test(bridge), '桥不得暴露安装/权限相关能力');
  // 启动时静默检查；手动检查要给明确回话
  assert.match(src, /checkUpdate\(false\)/, '启动后应自动检查一次');
  assert.match(src, /checkUpdate\(true\)/, '设置里的按钮应触发手动检查');
  assert.match(src, /canRequestPackageInstalls\(\)/, '从权限设置返回后应自动续装');
});

test('设置面板的检查更新入口只在安卓外壳里出现', () => {
  const ui = read('renderer/legend/js/ui.js');
  assert.match(ui, /window\.LegendNative/, '应按桥是否存在决定是否渲染');
  assert.match(ui, /data-act="check-update"/);
  assert.match(ui, /case 'check-update'/, '点击应触发原生检查');
  // 桌面端没有桥：面板渲染里不能无条件出现按钮
  const settings = ui.slice(ui.indexOf('function panelSettings'), ui.indexOf('/* ───────────── 行为'));
  assert.match(settings, /const native = \(typeof window !== 'undefined' && window\.LegendNative\) \|\| null/);
  assert.match(settings, /const verBlock = native\s*\?/, '版本区块必须由桥存在与否决定');
  assert.match(settings, /\$\{verBlock\}/);
});

test('安卓 assets 副本与 renderer/legend 一致', () => {
  const src = path.join(ROOT, 'renderer/legend');
  const dst = path.join(ANDROID, 'app/src/main/assets/legend');
  const walk = (dir, base = dir) => {
    const out = [];
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) out.push(...walk(full, base));
      else out.push(path.relative(base, full).split(path.sep).join('/'));
    }
    return out.sort();
  };
  const a = walk(src);
  const b = walk(dst);
  assert.deepEqual(b, a, 'assets 文件清单应与 renderer/legend 一致（先跑 node scripts/sync-android-assets.js）');
  for (const rel of a) {
    assert.ok(
      fs.readFileSync(path.join(src, rel)).equals(fs.readFileSync(path.join(dst, rel))),
      `${rel} 内容不一致`
    );
  }
  assert.ok(a.includes('legend.html') && a.includes('js/main.js'));
});

test('触屏与响应式适配已就位', () => {
  const main = read('renderer/legend/js/main.js');
  const html = read('renderer/legend/legend.html');
  const css = read('renderer/legend/legend.css');
  assert.match(main, /pointerdown/, '点击与触摸应统一走 pointerdown');
  assert.match(main, /is-embedded/, '非桌面宿主应标记 is-embedded');
  assert.match(main, /LG\.ui\s*=/, '应暴露 LG.ui 供安卓返回键调用');
  assert.match(html, /user-scalable=no/);
  assert.match(html, /viewport-fit=cover/);
  assert.match(html, /tips-touch/);
  assert.match(css, /touch-action:\s*none/);
  assert.match(css, /@media \(max-width:\s*820px\)/);
  assert.match(css, /@media \(max-height:\s*480px\)/);
  assert.match(css, /\.is-embedded/);
});

/* ───────────────────────── 视野与手机小屏布局 ───────────────────────── */

test('视野档位：默认广角、越界回落、相机缩放可切换', () => {
  assert.equal(L.newSave('V', 'warrior').settings.view, 2, '默认应为广角');
  assert.equal(L.normalizeSave({ cls: 'taoist', level: 50 }).settings.view, 2, '老存档没有 view 字段时应补成广角');
  assert.equal(L.normalizeSave({ cls: 'taoist', level: 50, settings: { view: 99 } }).settings.view, 2, '越界值应回落');
  assert.equal(L.normalizeSave({ cls: 'taoist', level: 50, settings: { view: 1 } }).settings.view, 1, '标准档应保留');
  assert.equal(L.normalizeSave({ cls: 'taoist', level: 50, settings: { view: 3 } }).settings.view, 3, '超广档应保留');

  const world = read('renderer/legend/js/world.js');
  assert.ok(world.includes('function setZoom'), '世界层应暴露 setZoom');
  assert.ok(world.includes('cam.cssW / z'), '镜头范围应按 zoom 放大');
  assert.ok(world.includes('sx / z + W.cam.x'), '点击坐标换算应考虑 zoom');
  assert.ok(read('renderer/legend/js/ui.js').includes('set-view'), '设置面板应有视野下拉');
  assert.ok(read('renderer/legend/js/main.js').includes('VIEW_ZOOM'), '启动层应把档位映射成缩放');
});

test('面板与创角容器不会被内容撑破（手机小屏可滚动）', () => {
  const css = read('renderer/legend/legend.css');
  assert.ok(
    css.includes('display: flex; align-items: center; justify-content: center;'),
    '面板遮罩必须是 flex 容器，否则百分比 max-height 不生效'
  );
  assert.ok(css.includes('flex: 1 1 auto; min-height: 0'), '面板内容区必须允许收缩才能滚动');
  assert.ok(css.includes('#create { position: absolute; inset: 0; z-index: 30; display: flex; overflow: auto;'), '创角层应可滚动');
  assert.ok(css.includes('#offline-mask { position: absolute; inset: 0; z-index: 40; display: flex; overflow: auto;'), '离线弹窗应可滚动');
  assert.ok(css.includes('margin: auto'), '居中应用 margin:auto，避免内容溢出时顶部被裁');
});

/* ───────────────────────── 界面升级 ───────────────────────── */

test('界面升级：顶栏 / 技能栏 / 面板 / 世界层的视觉与信息层级已就位', () => {
  const html = read('renderer/legend/legend.html');
  const ui = read('renderer/legend/js/ui.js');
  const css = read('renderer/legend/legend.css');
  const world = read('renderer/legend/js/world.js');
  const art = read('renderer/legend/js/art.js');

  // 顶栏：职业色头像 + 等级角标 + 图标化数值
  assert.ok(html.includes('id="tb-glyph"') && html.includes('id="tb-lv"'), '头像应拆成字形 + 等级角标');
  assert.ok(html.includes('id="tg-hp-text"'), '目标框应显示血量数值');
  assert.ok(ui.includes("$('#tb-avatar').dataset.cls = save.cls"), '头像应按职业上色');
  assert.ok(ui.includes("$('#tb-lv').textContent"), '应刷新等级角标');
  assert.ok(ui.includes("classList.toggle('full'"), '满级经验条应换成金色');
  assert.ok(css.includes('.tb-avatar[data-cls="warrior"]') && css.includes('.tb-lv'), '职业色与等级角标样式');
  assert.ok(css.includes('exp-flow'), '经验条应有流光动画');

  // 技能栏：扇形冷却 + 就绪辉光 + 残血告警
  assert.ok(css.includes('conic-gradient') && css.includes('var(--cd'), '冷却遮罩应是扇形');
  assert.ok(ui.includes("cdEl.style.setProperty('--cd'"), '冷却应通过 CSS 变量驱动');
  assert.ok(ui.includes("cdEl.style.height"), '没有 setProperty 时应退回高度遮罩');
  assert.ok(ui.includes("classList.toggle('low'"), '残血应给血条加告警类');
  assert.ok(css.includes('@keyframes bar-low'), '残血闪烁动画');

  // 面板与按钮：入场动画 + 悬停反馈
  assert.ok(css.includes('@keyframes panel-in') && css.includes('@keyframes mask-in'), '面板入场动画');
  assert.ok(css.includes('.panel-head h2::before'), '面板标题装饰条');
  assert.ok(css.includes('.class-card.selected::after'), '创角选中角标');

  // 世界层：脚下光环、镜头暗角、掉落光柱、飘字弹出
  assert.ok(world.includes('function drawRings'), '应绘制脚下光环');
  assert.ok(world.includes('createRadialGradient'), '镜头暗角');
  assert.ok(world.includes("if (vg && vg.addColorStop)"), '渐变要有兜底，避免旧内核报错');
  assert.ok(art.includes('createLinearGradient'), '高品质掉落光柱');
  assert.ok(art.includes('const pop = 1 + Math.max(0, 0.32 - tx.t)'), '飘字弹出效果');

  // 小地图：进入游戏立刻画一次，不能等主循环节流
  assert.ok(read('renderer/legend/js/main.js').includes('ui.drawMinimap();'), '载入存档后应立即绘制小地图');
});

test('矮屏布局：左侧小地图不被底部菜单条压住', () => {
  const css = read('renderer/legend/legend.css');
  const block = css.slice(css.indexOf('@media (max-height: 480px)'));
  assert.ok(block.includes('#left { top: 55px'), '矮屏左侧起点');
  assert.ok(block.includes('#minimap { width: 124px; height: 62px; }'), '矮屏小地图应压矮，给菜单条让位');
  assert.ok(block.includes('#menu {') && block.includes('bottom: 62px'), '矮屏菜单条位置');
});

test('地图其他玩家可点击锁定并发起挑战，战败后进入冷却', () => {
  loadRenderer();
  const save = geared('warrior', 40);
  save.settings.autoBattle = false;
  const logs = [];
  const world = makeWorld(save, { log: (m) => logs.push(m), changed() {}, sfx() {}, toast() {} }, () => 0.5);
  world.loadMap('village');
  const p = world.W.player;
  p.x = 900; p.y = 500; p.hp = p.maxHp;
  world.W.visiblePlayers = [{ id: 'duel-a', name: '奶蛙', level: 42, whale: false, x: p.x + 30, y: p.y }];
  const result = world.duelPlayer(world.W.visiblePlayers[0]);
  assert.equal(result.ok, true, '发起挑战成功');
  assert.equal(result.rival.rival, true);
  assert.equal(result.rival.duel, true);
  assert.equal(world.W.player.lock, result.rival, '锁定到挑战对手');
  assert.equal(world.W.player.target, result.rival, '自动战斗目标同步');
  assert.ok(logs.some((m) => m.includes('发起挑战')), '世界频道记录挑战');
  assert.ok(result.rival.loot, '对手身上有可掉落装备');
  // 战败后进入冷却，不再重复刷新为幽灵玩家：用足够高的攻击力完成击杀。
  p.stats.atk = 100000;
  p.stats.crit = 0; p.stats.hit = 100;
  result.rival.st.def = 0;
  save.settings.autoBattle = true;
  for (let i = 0; i < 30 && !result.rival.dead; i += 1) world.update(0.3);
  assert.equal(result.rival.dead, true, '挑战对手可被击败');
  assert.ok(world.W.duelCooldown['duel-a'] > 0, '击败后记录冷却');
  assert.ok(logs.some((m) => m.includes('击败了挑战者')), '世界频道记录击败');
});

test('二周目主线：前往第 12 章目标时直接刷出星神投影，而不是伪装的星神侍者', () => {
  loadRenderer();
  // 只在本用例里补上 liveops 并重新求值 world，避免影响其它依赖“无 liveops 回退”的用例。
  for (const name of ['liveops', 'world']) {
    const file = path.join(ROOT, 'renderer/legend/js', `${name}.js`);
    vm.runInThisContext(fs.readFileSync(file, 'utf8'), { filename: file });
  }
  const save = geared('warrior', 100);
  LG.liveops.normalizeInto(save, save, Date.now());
  save.reborn = 10;
  save.story.chapter = 12;
  for (let i = 1; i <= 11; i += 1) save.story.completed[String(i)] = true;
  save.story.actions.enterStarcourt = true;
  save.story.kills.starAcolyte = 0;
  save.story.kills.starGodEcho = 0;
  const logs = [];
  const world = makeWorld(save, { log: (m) => logs.push(m), changed() {}, sfx() {}, toast() {} }, () => 0.5);
  const res = world.goStoryTarget();
  assert.equal(res.ok, true);
  assert.equal(world.W.mapId, 'starcourt');
  const bosses = world.W.monsters.filter((m) => !m.dead && m.isBoss);
  assert.ok(bosses.some((m) => m.tpl === 'starGodEcho'), '必须刷出星神投影');
  assert.ok(!bosses.some((m) => m.tpl === 'starAcolyte'), '普通侍者不能被当成主线首领');
});

test('二周目主线：已在目标地图时重复前往不重载地图、不打断挂机', () => {
  loadRenderer();
  for (const name of ['liveops', 'world']) {
    const file = path.join(ROOT, 'renderer/legend/js', `${name}.js`);
    vm.runInThisContext(fs.readFileSync(file, 'utf8'), { filename: file });
  }
  const save = geared('warrior', 100);
  LG.liveops.normalizeInto(save, save, Date.now());
  save.reborn = 10;
  save.story.chapter = 13;
  for (let i = 1; i <= 12; i += 1) save.story.completed[String(i)] = true;
  save.story.actions.enterStarcourt = true;
  save.story.actions.refuseAscension = true;
  save.story.kills.starWarden = 15;
  const logs = [];
  const world = makeWorld(save, { log: (m) => logs.push(m), changed() {}, sfx() {}, toast() {} }, () => 0.5);
  const first = world.goStoryTarget();
  assert.equal(first.ok, true);
  assert.equal(first.alreadyThere, false, '首次进入目标地图需要重载');
  assert.equal(world.W.mapId, 'starcourt');
  const before = { x: world.W.player.x, y: world.W.player.y, monsters: world.W.monsters.length };
  const second = world.goStoryTarget();
  assert.equal(second.ok, true);
  assert.equal(second.alreadyThere, true, '已在目标地图不应再次重载');
  assert.deepEqual({ x: world.W.player.x, y: world.W.player.y }, { x: before.x, y: before.y }, '不得把角色传回出生点');
  assert.equal(world.W.monsters.length, before.monsters, '不得清空正在战斗的怪物');
  assert.equal(logs.filter((m) => m.includes('已进入')).length, 1, '不得重复刷已进入日志');
  assert.ok(logs.some((m) => m.includes('保持当前战斗状态')), '应给出已在目标地图的提示');
});

test('侠客对决防卡死：超时停止风筝并最终判定玩家获胜', () => {
  loadRenderer();
  const save = geared('warrior', 40);
  save.settings.autoBattle = false;
  const logs = [];
  const world = makeWorld(save, { log: (m) => logs.push(m), changed() {}, sfx() {}, toast() {} }, () => 0.5);
  world.loadMap('village');
  const p = world.W.player;
  p.x = 900; p.y = 500; p.hp = p.maxHp;
  world.W.visiblePlayers = [{ id: 'duel-stall', name: '慢性子', level: 42, whale: false, x: p.x + 40, y: p.y }];
  const result = world.duelPlayer(world.W.visiblePlayers[0]);
  assert.equal(result.ok, true);
  const rival = result.rival;
  assert.ok(Number.isFinite(rival.duelAt), '对决开始时间必须记录');
  // 模拟手机端久战：把开始时间推到 45 秒前，AI 不再风筝与自愈。
  rival.duelAt = world.W.time - 46;
  assert.ok(rival.ai.kite >= 0, '初始保留职业风筝性格');
  world.update(0.05);
  assert.ok(logs.some((m) => m.includes('久战未决')) === false, '45 秒仅取消风筝，并不立即结算');
  // 硬超时后必须收束，避免玩家卡在打不完的战斗里。
  rival.duelAt = world.W.time - 121;
  world.update(0.05);
  assert.equal(rival.dead, true, '硬超时后对手应被判定击败');
  assert.ok(logs.some((m) => m.includes('久战未决')), '必须有超时结算提示');
});

test('住宅内不显示其它玩家，相机严格以角色为中心', () => {
  loadRenderer();
  const save = geared('warrior', 10);
  save.housing = { owned: { apartment: true }, current: 'apartment', lastRestAt: 0, racks: {}, displays: {}, returnDoor: null, decor: { owned: {}, placed: {} } };
  const world = makeWorld(save, { changed() {}, sfx() {}, toast() {} }, () => 0.5);
  world.loadMap('home:apartment');
  world.W.visiblePlayers = [{ id: 'ghost', name: '幽灵玩家', level: 10, x: 100, y: 100 }];
  world.update(1.1);
  assert.equal(world.W.visiblePlayers.length, 0, '住宅内其它玩家被隐藏');
  const mini = world.minimap();
  assert.equal(mini.others.length, 0, '住宅小地图也不显示其它玩家');
  // 相机：任意坐标都严格居中，不再被地图边缘钳制。
  world.W.player.x = 20; world.W.player.y = 20;
  world.update(0.016);
  const p = world.W.player; const cam = world.W.cam;
  assert.ok(Math.abs((cam.x + cam.w / 2) - p.x) < 0.001, '角色始终位于画面水平中心');
  assert.ok(Math.abs((cam.y + cam.h / 2) - p.y) < 0.001, '角色始终位于画面垂直中心');
});

/* ───────────────────────── 召唤兽 / 怪物 / 角色重绘 ───────────────────────── */

test('召唤兽拥有独立高阶造型与转生阶数细节', () => {
  const art = read('renderer/legend/js/art.js');
  for (const name of ['drawSummonAura', 'drawSpiritBeast', 'drawBoneWarden', 'glowEye', 'grad', 'radialGrad']) {
    assert.ok(art.includes(`function ${name}(`), `缺少 ${name} 绘制函数`);
  }
  assert.ok(art.includes("s.kind === 'skeleton'"), '骨架系应走骸骨战将绘制');
  assert.ok(art.includes('Math.min(8, rank + 1)'), '阶数应驱动尾数与符文数量');
  assert.ok(art.includes('cls: p.cls'), '角色绘制应传入职业以生成职业化造型');
});

test('召唤兽 / 八类怪物 / 三职业均可无异常绘制', () => {
  loadRenderer();
  const art = globalThis.LG.art;
  for (const rank of [1, 3, 5]) {
    for (const kind of ['spirit', 'skeleton']) {
      assert.doesNotThrow(
        () => art.drawSummon(fakeCtx(), { x: 100, y: 100, kind, rank, face: 1, hit: false }, 1.2),
        `${kind} ${rank} 转绘制异常`
      );
    }
  }
  for (const shape of ['flyer', 'undead', 'insect', 'golem', 'caster', 'dragon', 'demon', 'beast']) {
    assert.doesNotThrow(
      () => art.drawMonsterShape(fakeCtx(), {
        x: 100, y: 100, shape, color: '#7d8c3a', size: 1.2, face: -1, t: 1.3, hit: true, elite: true
      }),
      `${shape} 绘制异常`
    );
  }
  for (const cls of ['warrior', 'mage', 'taoist']) {
    assert.doesNotThrow(
      () => art.drawHumanoid(fakeCtx(), {
        x: 100, y: 100, color: '#ff7a59', accent: '#ffd166', weapon: 'sword', cls,
        face: 1, walk: 0.4, fashion: { armor: 'dark-armor', wings: 'dark-wings', head: 'frost-crown' }
      }),
      `${cls} 绘制异常`
    );
  }
  assert.doesNotThrow(
    () => art.drawPlayer(fakeCtx(), {
      x: 100, y: 100, cls: 'mage', rank: 4, face: 1, walk: 0.5, swing: 0.2, weapon: 'staff', fashion: {}
    }, 1.2),
    '玩家整体绘制异常'
  );
});

test('六到十阶拥有破界光环与技能特效强化', () => {
  const artText = read('renderer/legend/js/art.js');
  const worldText = read('renderer/legend/js/world.js');
  const uiText = read('renderer/legend/js/ui.js');
  for (const name of ['drawAscendAura', 'drawAscendFx', 'ASCEND_COLORS']) {
    assert.ok(artText.includes(name), `缺少 ${name} 高阶视觉`);
  }
  assert.ok(artText.includes('Math.min(10, p.rank || 1)'), '玩家阶位应支持到十阶');
  assert.ok(artText.includes('tier >= 6'), '特效强化仅对六阶以上生效');
  assert.ok(worldText.includes('function fxScale(tier)'), '高阶技能范围应有专属缩放');
  assert.ok(worldText.includes('e.tier = opts.tier'), '施法应把阶位传给渲染层');
  assert.ok(uiText.includes('六到十转每转 +35%'), '转生面板应说明高阶增强');

  loadRenderer();
  const art = globalThis.LG.art;
  for (let tier = 5; tier <= 10; tier += 1) {
    assert.doesNotThrow(
      () => art.drawPlayer(fakeCtx(), { x: 120, y: 120, cls: 'warrior', rank: tier, face: 1, walk: 0.6, swing: 0.2, weapon: 'sword', fashion: {} }, 1.4),
      `${tier} 阶光环绘制异常`
    );
    assert.doesNotThrow(
      () => art.drawEffect(fakeCtx(), { kind: 'blast', x: 120, y: 120, r: 70, color: '#ff7a59', t: 0.3, dur: 0.8, tier }, { x: 0, y: 0, w: 640, h: 480 }),
      `${tier} 阶技能特效绘制异常`
    );
    assert.doesNotThrow(
      () => art.drawProjectile(fakeCtx(), { x: 120, y: 120, tx: 220, ty: 80, color: '#67e8f9', size: 8, tier }, { x: 0, y: 0 }),
      `${tier} 阶弹道绘制异常`
    );
  }
});

function aiRivalWorld(cls, actorId, randomValue) {
  loadRenderer();
  const save = geared('warrior', 60);
  save.settings.autoBattle = false; save.settings.autoSkill = false; save.settings.autoPotion = 0;
  const logs = [];
  const world = makeWorld(save, { log: (m) => logs.push(m), changed() {}, sfx() {}, toast() {}, announce() {} }, () => randomValue === undefined ? 0.5 : randomValue);
  world.loadMap('activity:sword');
  world.W.monsters = []; world.W.obstacles = [];
  const p = world.W.player;
  p.x = 900; p.y = 500; p.hp = p.maxHp; p.invuln = 0; p.inCamp = false;
  const m = world.spawnRival({ ok: true, actor: { id: actorId, name: '洛遥', cls, trait: 'tactical', power: 9999, journey: 260 } });
  return { world, save, p, m, logs };
}

test('侠客 AI 按职业携带技能、保持射程并真实读条施法', () => {
  const { world, p, m } = aiRivalWorld('mage', 'ai-2');
  assert.ok(m && m.ai, '敌对侠客应生成职业化档案');
  assert.equal(m.ai.cls, 'mage');
  assert.deepEqual(m.ai.skills, globalThis.LG.LIVE.AI_COMBAT_STYLE.mage.skills);
  assert.ok(m.st.range > 100 && m.ai.kite > 0.5, '术士保持远程并会风筝');
  m.x = p.x + 120; m.y = p.y; m.target = p; m.atkTimer = 999; m.skillDelay = 0;
  world.update(0.01);
  assert.ok(m.casting, '术士应进入技能读条');
  assert.ok(m.ai.skills.includes(m.casting.id), '施放的是本职业技能而非野怪技能');
  assert.ok(m.casting.name && m.casting.duration > 0, '技能带展示名与可躲避读条');
});

test('侠客 AI 残血优先治疗、道士召唤战魂、远程被近身后拉开距离', () => {
  const heal = aiRivalWorld('taoist', 'ai-3');
  heal.m.x = heal.p.x + 120; heal.m.y = heal.p.y;
  heal.m.homeX = heal.m.x; heal.m.homeY = heal.m.y;
  heal.m.hp = heal.m.maxHp * 0.3;
  heal.m.target = heal.p; heal.m.casting = null; heal.m.skillDelay = 0; heal.m.atkTimer = 999;
  for (const id of heal.m.ai.skills) heal.m.ai.skillCds[id] = 0;
  let healed = false;
  for (let i = 0; i < 60 && !healed; i += 1) {
    heal.world.update(0.02);
    if (heal.m.casting && DATA.ENEMY_SKILLS[heal.m.casting.id].kind === 'heal') healed = true;
  }
  assert.ok(healed, '残血时应优先读条治疗');

  const summon = aiRivalWorld('taoist', 'ai-3', 0.2);
  summon.m.x = summon.p.x + 120; summon.m.y = summon.p.y;
  summon.m.homeX = summon.m.x; summon.m.homeY = summon.m.y;
  summon.m.target = summon.p; summon.m.casting = null; summon.m.skillDelay = 0; summon.m.atkTimer = 999;
  for (const id of summon.m.ai.skills) summon.m.ai.skillCds[id] = 0;
  for (let i = 0; i < 140 && !summon.m.ai.pet; i += 1) summon.world.update(0.02);
  assert.ok(summon.m.ai.pet && !summon.m.ai.pet.dead, '道士侠客应召唤战魂协同作战');
  assert.equal(summon.m.ai.pet.rivalName, summon.m.rivalName);

  const kite = aiRivalWorld('mage', 'ai-2');
  kite.m.x = kite.p.x + 40; kite.m.y = kite.p.y;
  kite.m.target = kite.p; kite.m.casting = null; kite.m.skillDelay = 999;
  kite.world.update(0.1);
  assert.ok(Math.hypot(kite.m.x - kite.p.x, kite.m.y - kite.p.y) > 45, '远程侠客被贴身后应拉开距离');
});

/* ───────────────────────── 任务自动化 ───────────────────────── */

test('任务自动化：新档默认开启，旧档迁移补齐开关', () => {
  assert.equal(L.newSave('自动', 'warrior').settings.autoQuest, true, '新档应默认开启任务自动化');
  const raw = L.newSave('旧档', 'warrior');
  delete raw.settings.autoQuest;
  const migrated = L.normalizeSave(JSON.parse(JSON.stringify(raw)));
  assert.equal(migrated.settings.autoQuest, true, '缺失字段的旧档应回落到默认开启');
});

test('任务自动化：达成未领的每日与主线会自动领取，关闭后不领取', () => {
  loadRenderer();
  const save = L.newSave('托管', 'warrior');
  save.story = save.story || { chapter: 1, kills: {}, actions: {}, completed: {} };
  const world = makeWorld(save, { log() {}, changed() {}, announce() {}, sfx() {}, toast() {} });
  // 让一个每日任务处于「达成未领」状态。
  const daily = DATA.DAILY.find((t) => t.type !== 'sign');
  if (daily) save.daily[daily.type] = daily.value;
  const gemsBefore = save.gems;
  // 直接调用自动化心跳，避免依赖实时计时。
  world.autoQuestTick(save);
  if (daily) assert.equal(Boolean(save.daily.claimed[daily.id]), true, '达成的每日任务应被自动领取');
  assert.ok(save.gems >= gemsBefore, '自动领取不应减少货币');

  // 关闭开关后不再自动领取其它任务。
  save.settings.autoQuest = false;
  const other = DATA.DAILY.find((t) => t.type !== 'sign' && t.id !== daily.id);
  if (other) {
    save.daily[other.type] = other.value;
    world.autoQuestTick(save);
    assert.equal(Boolean(save.daily.claimed[other.id]), false, '关闭自动化后不应领取');
  }
});

/* ───────────────────────── 角色面板 / 高清立绘 / 图片图标 ───────────────────────── */

test('图片样式图标：gear 带唯一渐变 id、神器按套装配色、套装徽章可切换', () => {
  loadRenderer();
  const icons = globalThis.LG.icons;
  assert.ok(icons && typeof icons.gear === 'function', '应有 gear 图标生成器');
  const a = icons.gear('weapon', '#ff4d6a');
  const b = icons.gear('armor', '#ffd166');
  assert.match(a, /<svg class="gear-icon"/);
  assert.match(a, /linearGradient/);
  assert.notEqual((a.match(/id="gear\d+f"/) || [])[0], (b.match(/id="gear\d+f"/) || [])[0], '多个图标渐变 id 必须唯一');
  assert.match(a, /#ff4d6a/, '应带品质主色');
  const relic = icons.artifact('demon-2', true, 'demon');
  assert.match(relic, /sword|weapon|#ff4d6a/, '魔神刃应按套装取色与武器造型');
  assert.match(icons.crest('echo', true), /set-crest on/, '激活套装徽章应高亮');
});

test('高清立绘：drawPortrait 在桩 ctx 下可绘制四职业与高阶转生', () => {
  loadRenderer();
  const art = globalThis.LG.art;
  assert.ok(art && typeof art.drawPortrait === 'function', '应导出 drawPortrait');
  for (const cls of ['warrior', 'mage', 'taoist', 'talisman']) {
    assert.doesNotThrow(() => art.drawPortrait(fakeCtx(), {
      x: 120, y: 220, scale: 1.3, cls, rank: 10, weapon: 'sword',
      fashion: { wings: 'demon-wings', head: 'demon-horns', armor: 'demon-armor', cloak: 'demon-cloak' }
    }), `${cls} 立绘异常`);
  }
  const src = read('renderer/legend/js/art.js');
  assert.ok(src.includes('function drawPortrait('), '应有独立立绘函数');
  assert.ok(src.includes('starShape(ctx, 0, -92'), '应有胸甲宝石高光');
});

test('角色面板：经典传奇装备栏与属性条结构就位', () => {
  const ui = read('renderer/legend/js/ui.js');
  assert.ok(ui.includes('legend-role') && ui.includes('lr-paperdoll'), '应有纸娃娃布局');
  assert.ok(ui.includes('id="role-portrait"'), '应有立绘 canvas');
  assert.ok(ui.includes('data-act="live-equip-open"'), '装备槽应可点击查看详情');
  for (const slot of ['helm', 'neck', 'weapon', 'armor', 'bracer', 'ring', 'belt', 'boots', 'charm', 'medal']) {
    assert.ok(ui.includes(`'${slot}'`), `应含装备槽 ${slot}`);
  }
  assert.ok(ui.includes('战斗力') && ui.includes('lsb-track'), '应有战力与属性条');
  const css = read('renderer/legend/legend.css');
  assert.ok(css.includes('.legend-role') && css.includes('.lsb-track.hp'), '应有面板与属性条样式');
});

/* ───────────────────────── 写实素材接入（立绘 / 图标 / 立体地图） ───────────────────────── */

test('写实素材：sprites 管理器映射齐全，Node 环境无 Image 时静默降级', () => {
  loadRenderer();
  const S = globalThis.LG.sprites;
  assert.ok(S && typeof S.preload === 'function', '应有 sprites 资源管理器');
  assert.deepEqual(Object.keys(S.CLASS_PORTRAIT).sort(), ['mage', 'talisman', 'taoist', 'warrior']);
  assert.equal(S.SKILL_IDS.length, 16, '应有 16 个职业技能图标');
  assert.equal(Object.keys(S.MONSTER_SPRITE).length, 8, '应有 8 类怪物立绘');
  assert.equal(Object.keys(S.BOSS_SPRITE).length >= 6, true, '应有 6+ 剧情 Boss 立绘');
  assert.equal(Object.keys(S.NPC_SPRITE).length, 4, '应有 4 个 NPC 立绘');
  // Node 无 Image：preload 不抛错，取图返回 null（调用方回退程序绘制）。
  assert.doesNotThrow(() => S.preload());
  assert.equal(S.classPortrait('warrior'), null);
  assert.equal(S.skillIcon('w-slash'), null);
  // <img> 路径接口可用于角色面板 / 技能栏。
  assert.match(S.classPath('warrior'), /portraits\/warrior\.png$/);
  assert.match(S.skillPath('m-fire'), /skills\/icons\/m-fire\.png$/);
});

test('世界绘制：图片可用时 drawSpriteFigure 绘制，Node 桩下安全跳过', () => {
  loadRenderer();
  const art = globalThis.LG.art;
  assert.ok(typeof art.drawSpriteFigure === 'function', '应导出 drawSpriteFigure');
  // 无图片返回 false；有桩图片（带自然尺寸）在 Proxy ctx 上不抛错。
  assert.equal(art.drawSpriteFigure(fakeCtx(), null, 10, 20, 40), false);
  const fakeImg = { naturalWidth: 100, naturalHeight: 200, complete: true };
  assert.doesNotThrow(() => art.drawSpriteFigure(fakeCtx(), fakeImg, 10, 20, 40, { face: -1 }));
  const src = read('renderer/legend/js/art.js');
  assert.ok(src.includes("e.kind === 'iconBurst'"), '应有技能图标弹出特效');
  assert.ok(src.includes('侧面暗面'), '主城建筑应有立体侧面');
});

test('技能图标：技能栏优先引用 PNG，世界特效携带技能 id', () => {
  const ui = read('renderer/legend/js/ui.js');
  assert.ok(ui.includes('skillPath(id)') && ui.includes('skill-icon-img'), '技能栏应优先用图片图标');
  assert.ok(ui.includes('role-portrait-img') && ui.includes('data-role-sprite'), '角色面板应优先用写直立绘');
  const world = read('renderer/legend/js/world.js');
  assert.ok(world.includes("addEffect('iconBurst'") && world.includes('e.icon = opts.icon'), '技能释放应弹出图标');
  const html = read('renderer/legend/legend.html');
  assert.ok(html.includes('js/sprites.js'), '应加载 sprites 资源管理器');
});
