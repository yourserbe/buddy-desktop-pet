'use strict';

/**
 * 地牢探险 · 星核之渊 —— 纯 Node 数据层 + 存档服务。
 *
 * 设计原则：
 * - 所有数值（职业 / 武器 / 稀有度 / 地图 / 怪物 / Boss / 剧情）都在这里做**单一事实源**，
 *   渲染层通过 dungeon:state 下发的 catalog 消费，不硬编码数值。
 * - 战斗判定在渲染层（Canvas，实时），**奖励结算在主进程**（防改档刷资源）。
 * - createDungeonService({ dir, now, random }) 可注入，JSON 原子写 tmp + rename，坏档回落默认。
 * - 不依赖 Electron，单元测试可直接 require。
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const FILE_VERSION = 2;
const MAX_INVENTORY = 24;
/**
 * 副本内「随身物品栏」格数（v3.6.2：5 → 10）。
 *
 * 历史缺陷：只有 5 格时，清两三间房就满，openChestModal 会直接拒绝开箱
 * （「随身物品栏已满」），玩家必须先丢弃才能继续，且无法在宝箱里做取舍。
 * 现在扩到 10 格，并且满包时依然允许开箱 + 逐件替换（见 renderer 宝箱弹层）。
 */
const RUN_SLOTS = 10;
/**
 * 单次结算允许处理的战利品条数。
 * 必须 ≥ RUN_SLOTS：否则 10 格背包里带出的第 9、10 件会被主进程静默截断
 * （旧值 8 就是这么丢东西的）。留 4 条余量容纳同屏多箱的极端情况。
 */
const MAX_LOOT_PER_RUN = RUN_SLOTS + 4;
/** 背包已满时，通关额外掉落改为折算的金币（不再 pop 掉玩家已有武器）。 */
const DROP_CONVERT_COINS = 40;
const MAX_UPGRADE = 10;
const SPIN_COST = 60;
/** 宝石 / 随身道具 / 装备实例上限。 */
const MAX_GEMS = 40;
const MAX_POUCH = 5;
const MAX_GEAR = 12;
/** 武器打孔上限与费用表（第 n 个孔 = DRILL_COSTS[n-1]）。镶嵌与取下免费。 */
const MAX_HOLES = 3;
const DRILL_COSTS = Object.freeze([
  Object.freeze({ coins: 80, materials: 4 }),
  Object.freeze({ coins: 160, materials: 8 }),
  Object.freeze({ coins: 320, materials: 16 })
]);
/** 单次结算经验上限，防止渲染层伪造巨额收益。 */
const MAX_RUN_EXP = 1200;
const MAX_RUN_COINS = 800;
/** 地图解锁等级 = 玩家养成档案等级（与 role-progress 同源），地牢自身等级仍独立记录。 */

/** 六档稀有度：白 / 绿 / 蓝 / 紫 / 黄 / 红。倍率作用于武器基础伤害。 */
const RARITIES = Object.freeze([
  Object.freeze({ id: 'white', name: '白', label: '普通', color: '#d9dde6', mult: 1.00, weight: 50 }),
  Object.freeze({ id: 'green', name: '绿', label: '精良', color: '#5fd08a', mult: 1.15, weight: 25 }),
  Object.freeze({ id: 'blue', name: '蓝', label: '稀有', color: '#4aa8ff', mult: 1.35, weight: 14 }),
  Object.freeze({ id: 'purple', name: '紫', label: '史诗', color: '#b06cff', mult: 1.60, weight: 7 }),
  Object.freeze({ id: 'yellow', name: '黄', label: '传说', color: '#ffc94a', mult: 1.90, weight: 3 }),
  Object.freeze({ id: 'red', name: '红', label: '神话', color: '#ff5b6e', mult: 2.30, weight: 1 })
]);
const RARITY_IDS = Object.freeze(new Set(RARITIES.map((r) => r.id)));

/**
 * 武器谱。damage 为白板基础伤害；rate 为攻击间隔(ms)；range 为射程(px)；
 * speed 为弹速；pellets 为一次发射的弹丸数；melee 为近战扇形。
 * 稀有度倍率 × 职业适配 1.20 × 研究所强化 (1 + 0.08 × level)。
 */
const WEAPONS = Object.freeze([
  Object.freeze({ id: 'dagger', name: '匕首', glyph: '🗡', kind: 'melee', damage: 9, rate: 260, range: 46, speed: 0, pellets: 1, desc: '极快的近身连刺，适合刺客与血族。' }),
  Object.freeze({ id: 'sword', name: '剑', glyph: '⚔', kind: 'melee', damage: 14, rate: 380, range: 62, speed: 0, pellets: 1, desc: '攻守均衡的制式长剑。' }),
  Object.freeze({ id: 'greatsword', name: '大剑', glyph: '🗡', kind: 'melee', damage: 26, rate: 620, range: 82, speed: 0, pellets: 1, desc: '宽幅横扫，慢但一击重创。' }),
  Object.freeze({ id: 'bow', name: '弓', glyph: '🏹', kind: 'ranged', damage: 12, rate: 430, range: 520, speed: 9, pellets: 1, desc: '稳定单发，射程远。' }),
  Object.freeze({ id: 'crossbow', name: '弩', glyph: '➶', kind: 'ranged', damage: 20, rate: 700, range: 600, speed: 12, pellets: 1, desc: '高伤穿透，装填较慢。' }),
  Object.freeze({ id: 'pistol', name: '手枪', glyph: '🔫', kind: 'ranged', damage: 11, rate: 220, range: 560, speed: 13, pellets: 1, desc: '轻快连射，容错高。' }),
  Object.freeze({ id: 'rifle', name: '突击步枪', glyph: '🔫', kind: 'ranged', damage: 8, rate: 110, range: 520, speed: 15, pellets: 1, desc: '高射速压制，单发偏低。' }),
  Object.freeze({ id: 'shotgun', name: '霰弹枪', glyph: '💥', kind: 'ranged', damage: 7, rate: 620, range: 300, speed: 11, pellets: 5, desc: '五弹扇形，贴脸爆发。' }),
  Object.freeze({ id: 'sniper', name: '狙击枪', glyph: '🎯', kind: 'ranged', damage: 42, rate: 1000, range: 900, speed: 20, pellets: 1, desc: '一发入魂的穿透重击。' }),
  Object.freeze({ id: 'staff', name: '法杖', glyph: '🪄', kind: 'magic', damage: 15, rate: 480, range: 480, speed: 8, pellets: 1, desc: '命中溅射的奥术弹。' }),
  Object.freeze({ id: 'orb', name: '法球', glyph: '🔮', kind: 'magic', damage: 10, rate: 330, range: 420, speed: 10, pellets: 3, desc: '三连散射的魔力弹。' }),
  Object.freeze({ id: 'tome', name: '圣典', glyph: '📖', kind: 'magic', damage: 12, rate: 520, range: 400, speed: 8, pellets: 1, desc: '圣光弹，命中回复少量生命。' }),
  Object.freeze({ id: 'boomerang', name: '回旋镖', glyph: '🪃', kind: 'ranged', damage: 13, rate: 360, range: 380, speed: 9, pellets: 1, desc: '飞出又折返的环刃，手感独特的远程。' })
]);
const WEAPON_IDS = Object.freeze(new Set(WEAPONS.map((w) => w.id)));

/** 适配武器伤害加成：+20%。不适配可正常使用，只是没有加成。 */
const MATCH_BONUS = 1.20;

/** 九职业。baseHp / baseAtk / moveSpeed 为基础值，四维养成档案再额外加成。 */
const CLASSES = Object.freeze([
  Object.freeze({ id: 'warrior', name: '战士', glyph: '🛡', color: '#6fb4ff', weapons: ['sword', 'greatsword', 'dagger'], baseHp: 120, baseAtk: 12, moveSpeed: 3.2, passive: '格挡减伤额外 +20%', desc: '均衡的前排，靠格挡稳住战线。' }),
  Object.freeze({ id: 'mage', name: '法师', glyph: '✨', color: '#b06cff', weapons: ['staff', 'orb'], baseHp: 80, baseAtk: 16, moveSpeed: 3.0, passive: '弹速 +15%', desc: '脆皮高爆发，靠走位拉扯。' }),
  Object.freeze({ id: 'priest', name: '牧师', glyph: '✝', color: '#ffd76a', weapons: ['tome', 'staff'], baseHp: 95, baseAtk: 11, moveSpeed: 3.0, passive: '每清一房恢复 8 点生命', desc: '续航最强，适合长线推图。' }),
  Object.freeze({ id: 'berserker', name: '狂战士', glyph: '🪓', color: '#ff7a5c', weapons: ['greatsword', 'dagger'], baseHp: 140, baseAtk: 15, moveSpeed: 3.4, passive: '生命低于 50% 时伤害 +25%', desc: '血越低越凶，高风险高收益。' }),
  Object.freeze({ id: 'vampire', name: '血族', glyph: '🩸', color: '#e2566c', weapons: ['dagger', 'orb'], baseHp: 90, baseAtk: 13, moveSpeed: 3.6, passive: '击杀回复 4 点生命', desc: '以战养战，靠连杀维持续航。' }),
  Object.freeze({ id: 'hunter', name: '猎人', glyph: '🏹', color: '#5fd08a', weapons: ['bow', 'crossbow', 'boomerang'], baseHp: 85, baseAtk: 13, moveSpeed: 3.5, passive: '远程伤害 +10%', desc: '保持距离的持续输出。' }),
  Object.freeze({ id: 'assassin', name: '刺客', glyph: '🌙', color: '#8a8fa3', weapons: ['dagger', 'sword'], baseHp: 78, baseAtk: 14, moveSpeed: 3.9, passive: '背击暴击率 +30%', desc: '最灵活，绕后一刀。' }),
  Object.freeze({ id: 'summoner', name: '召唤师', glyph: '☾', color: '#5ad0c8', weapons: ['orb', 'tome'], baseHp: 88, baseAtk: 12, moveSpeed: 3.1, passive: '每房召唤 1 只协助作战', desc: '以多打少，本体偏脆。' }),
  Object.freeze({ id: 'gunner', name: '枪械师', glyph: '🔫', color: '#f0a35c', weapons: ['pistol', 'rifle', 'shotgun', 'sniper'], baseHp: 92, baseAtk: 12, moveSpeed: 3.2, passive: '弹丸数量 +20%（向上取整）', desc: '火力覆盖， gunplay 手感的枪械专精。' })
]);
const CLASS_IDS = Object.freeze(new Set(CLASSES.map((c) => c.id)));

/** 怪物模板。ai: chase / ranged / dart / charge。数值为 1 级基准，按地图系数缩放。 */
const MONSTERS = Object.freeze([
  Object.freeze({ id: 'slime', name: '苔藓史莱姆', glyph: '●', color: '#7fd08a', hp: 28, atk: 5, speed: 1.2, ai: 'chase', exp: 6, coin: 3, radius: 13 }),
  Object.freeze({ id: 'goblin', name: '哥布林', glyph: '♟', color: '#a8cf6a', hp: 39, atk: 7, speed: 1.6, ai: 'chase', exp: 9, coin: 4, radius: 13 }),
  Object.freeze({ id: 'archer', name: '哥布林弓手', glyph: '➶', color: '#c9d977', hp: 32, atk: 8, speed: 1.1, ai: 'ranged', exp: 11, coin: 5, radius: 12 }),
  Object.freeze({ id: 'skeleton', name: '骸骨兵', glyph: '☠', color: '#d8d4c8', hp: 53, atk: 10, speed: 1.5, ai: 'chase', exp: 13, coin: 6, radius: 14 }),
  Object.freeze({ id: 'bat', name: '墓园蝠群', glyph: '⟁', color: '#9a86c4', hp: 23, atk: 6, speed: 2.4, ai: 'dart', exp: 8, coin: 3, radius: 11 }),
  Object.freeze({ id: 'imp', name: '熔焰小鬼', glyph: '♨', color: '#ff8a4a', hp: 60, atk: 14, speed: 1.7, ai: 'ranged', exp: 16, coin: 8, radius: 13 }),
  Object.freeze({ id: 'mech', name: '机械卫兵', glyph: '▣', color: '#c9905a', hp: 90, atk: 16, speed: 1.1, ai: 'charge', exp: 20, coin: 10, radius: 17 }),
  Object.freeze({ id: 'wolf', name: '霜狼', glyph: '🐺', color: '#8fd8f0', hp: 76, atk: 17, speed: 2.2, ai: 'dart', exp: 21, coin: 11, radius: 15 }),
  Object.freeze({ id: 'wisp', name: '霜灵', glyph: '✧', color: '#a8e8ff', hp: 46, atk: 15, speed: 1.4, ai: 'ranged', exp: 18, coin: 9, radius: 12 }),
  Object.freeze({ id: 'eye', name: '虚空之眼', glyph: '◉', color: '#c07aff', hp: 81, atk: 21, speed: 1.3, ai: 'ranged', exp: 25, coin: 13, radius: 16 }),
  Object.freeze({ id: 'shade', name: '影武者', glyph: '◈', color: '#6a5a9a', hp: 97, atk: 23, speed: 2.1, ai: 'chase', exp: 28, coin: 14, radius: 14 }),
  Object.freeze({ id: 'dragonkin', name: '龙裔', glyph: '♜', color: '#ff9b5c', hp: 127, atk: 28, speed: 1.8, ai: 'charge', exp: 36, coin: 18, radius: 18 }),
  Object.freeze({ id: 'coreguard', name: '星核守卫', glyph: '✦', color: '#ffd76a', hp: 150, atk: 30, speed: 1.2, ai: 'ranged', exp: 40, coin: 20, radius: 18 })
]);
const MONSTER_IDS = Object.freeze(new Set(MONSTERS.map((m) => m.id)));

/** Boss：每张地图一个，HP 低于 50% 进入二阶段（攻速与技能频率提升）。 */
const BOSSES = Object.freeze({
  moss: Object.freeze({ id: 'moss_golem', name: '苔藓巨像', title: '回廊的守门石', glyph: '🗿', color: '#7fd08a', hp: 368, atk: 14, radius: 34, skills: [
    { name: '藤蔓横扫', type: 'fan', desc: '前方扇形挥击，格挡可大幅减伤' },
    { name: '孢子云', type: 'zone', desc: '留下减速孢子区，走出范围即可' }
  ] }),
  bone: Object.freeze({ id: 'bone_lord', name: '骸骨领主', title: '墓园的旧王', glyph: '☠', color: '#d8d4c8', hp: 552, atk: 18, radius: 32, skills: [
    { name: '骨矛齐射', type: 'volley', desc: '三连骨矛，横向走位躲避' },
    { name: '唤骸', type: 'summon', desc: '召唤两只骸骨兵' }
  ] }),
  forge: Object.freeze({ id: 'forge_heart', name: '熔炉之心', title: '工坊的不熄炉火', glyph: '🔥', color: '#ff8a4a', hp: 805, atk: 23, radius: 36, skills: [
    { name: '熔岩喷发', type: 'zone', desc: '地面依次亮起后喷火，看预警躲避' },
    { name: '熔铁冲撞', type: 'charge', desc: '直线冲锋，侧向闪开' }
  ] }),
  frost: Object.freeze({ id: 'frost_wyrm', name: '霜骸幼龙', title: '冰窟的沉睡者', glyph: '🐉', color: '#8fd8f0', hp: 1127, atk: 28, radius: 38, skills: [
    { name: '冰息', type: 'fan', desc: '锥形冰息，绕到侧后方' },
    { name: '冰锥雨', type: 'volley', desc: '全域落冰，保持移动' }
  ] }),
  void: Object.freeze({ id: 'void_watcher', name: '虚空观测者', title: '回廊之外的注视', glyph: '👁', color: '#c07aff', hp: 1553, atk: 32, radius: 36, skills: [
    { name: '虚空射线', type: 'beam', desc: '旋转射线，贴身绕圈' },
    { name: '镜影分身', type: 'summon', desc: '分身会模仿本体射击' }
  ] }),
  dragon: Object.freeze({ id: 'valek', name: '恶龙·瓦勒克', title: '夺走星核者', glyph: '🐲', color: '#ff5b6e', hp: 2185, atk: 39, radius: 44, skills: [
    { name: '星核吐息', type: 'fan', desc: '大范围扇形吐息，格挡或绕后' },
    { name: '陨星', type: 'zone', desc: '多点陨落，看地面预警' },
    { name: '狂暴', type: 'enrage', desc: '生命低于 40% 后攻速翻倍' }
  ] })
});

/** 六张地图。level = 解锁所需养成等级；rooms = 房间数；scale = 怪物数值系数。 */
const MAPS = Object.freeze([
  Object.freeze({ id: 'moss', name: '苔藓回廊', glyph: '🌿', color: '#5fd08a', level: 1, rooms: 5, scale: 1.15, reward: 1.15, mobs: ['slime', 'goblin'], desc: '潮湿的入口回廊，史莱姆与哥布林徘徊。' }),
  Object.freeze({ id: 'bone', name: '骸骨墓园', glyph: '☠', color: '#b0a8c4', level: 3, rooms: 6, scale: 1.6, reward: 1.65, mobs: ['skeleton', 'bat', 'archer'], desc: '旧王的安息地，骸骨在月光下重新站起。' }),
  Object.freeze({ id: 'forge', name: '熔渣工坊', glyph: '🔥', color: '#ff8a4a', level: 6, rooms: 7, scale: 2.15, reward: 2.3, mobs: ['imp', 'mech', 'slime'], desc: '不熄的熔炉仍在锻造战争机器。' }),
  Object.freeze({ id: 'frost', name: '霜寂冰窟', glyph: '❄', color: '#8fd8f0', level: 10, rooms: 8, scale: 2.85, reward: 3.1, mobs: ['wolf', 'wisp', 'skeleton'], desc: '幼龙的冻息封住了整条通道。' }),
  Object.freeze({ id: 'void', name: '虚空回廊', glyph: '🌌', color: '#c07aff', level: 15, rooms: 8, scale: 3.7, reward: 4.1, mobs: ['eye', 'shade', 'mech'], desc: '空间在此折叠，观察者从缝隙里回望。' }),
  Object.freeze({ id: 'dragon', name: '龙巢·星核之渊', glyph: '🐲', color: '#ff5b6e', level: 20, rooms: 9, scale: 4.8, reward: 6.0, mobs: ['dragonkin', 'coreguard', 'shade'], desc: '瓦勒克盘踞在星核之上，旅途的终点。' })
]);
const MAP_IDS = Object.freeze(new Set(MAPS.map((m) => m.id)));

/** 大厅设施（元气骑士式可走动交互点）。 */
const HALL = Object.freeze({
  lab: Object.freeze({ id: 'lab', name: '研究所', glyph: '⚗', x: 0.22, y: 0.36, desc: '消耗材料强化武器与护甲，各 10 级。' }),
  wheel: Object.freeze({ id: 'wheel', name: '抽奖转盘', glyph: '🎡', x: 0.5, y: 0.28, desc: `每次 ${SPIN_COST} 金币，按稀有度权重抽一把武器。` }),
  portal: Object.freeze({ id: 'portal', name: '副本传送点', glyph: '🌀', x: 0.78, y: 0.38, desc: '选择地图进入，高难地图需要足够等级。' }),
  chest: Object.freeze({ id: 'chest', name: '战利品箱', glyph: '🎁', x: 0.5, y: 0.72, desc: '查看背包、更换武器 / 装备与查看职业适配。' }),
  smithy: Object.freeze({ id: 'smithy', name: '铁匠铺', glyph: '🔨', x: 0.78, y: 0.72, desc: '给武器打孔（付费）与镶嵌宝石，取下宝石免费。' }),
  shrine: Object.freeze({ id: 'shrine', name: '成就殿堂', glyph: '🏛', x: 0.22, y: 0.72, desc: '查看战斗 / 击杀 / 收藏成就与永久增益的奇物。' })
});

/* ───────── v2.4.0 增量：宝石 / 道具 / 奇物 / 装备 / 技能书 / 成就 ───────── */

/** 宝石：镶嵌到武器孔位上生效（仅镶嵌在当前装备武器上时参与战斗加成）。 */
const GEMS = Object.freeze([
  Object.freeze({ id: 'ruby', name: '红宝石', glyph: '🔴', color: '#ff5b6e', desc: '攻击 +8%', effect: Object.freeze({ atkPct: 8 }) }),
  Object.freeze({ id: 'sapphire', name: '蓝宝石', glyph: '🔵', color: '#4aa8ff', desc: '受到伤害 -6%', effect: Object.freeze({ drPct: 6 }) }),
  Object.freeze({ id: 'topaz', name: '黄宝石', glyph: '🟡', color: '#ffc94a', desc: '攻速 +8%', effect: Object.freeze({ ratePct: 8 }) }),
  Object.freeze({ id: 'emerald', name: '绿宝石', glyph: '🟢', color: '#5fd08a', desc: '生命 +25', effect: Object.freeze({ hpFlat: 25 }) }),
  Object.freeze({ id: 'amethyst', name: '紫宝石', glyph: '🟣', color: '#b06cff', desc: '移速 +5%', effect: Object.freeze({ speedPct: 5 }) }),
  Object.freeze({ id: 'citrine', name: '橙宝石', glyph: '🟠', color: '#ff9b5c', desc: '伤害 +5%', effect: Object.freeze({ dmgPct: 5 }) })
]);
const GEM_IDS = Object.freeze(new Set(GEMS.map((g) => g.id)));

/** 随身道具（放进 5 格随身物品栏）：复活图腾被动触发，牛来主动召唤。 */
const ITEMS = Object.freeze([
  Object.freeze({ id: 'revive_totem', name: '复活图腾', glyph: '🗿', color: '#ffd76a', desc: '阵亡时原地复活一次（回复 50% 生命），随后消失。', passive: true }),
  Object.freeze({ id: 'cow', name: '牛来', glyph: '🐄', color: '#f0a35c', desc: '召唤一头属性与你相同的牛为你作战（一次性）。', passive: false })
]);
const ITEM_IDS = Object.freeze(new Set(ITEMS.map((i) => i.id)));

/**
 * 奇物：收藏品，获得后永久生效（成就殿堂可查看）。
 * effect 字段均为结构化加成：dmgPct / hpPct / hpFlat / atkPct / drPct / speedPct / ratePct / expPct / coinPct / lifestealFlat。
 */
const RELICS = Object.freeze([
  Object.freeze({ id: 'core_shard', name: '星核碎片', glyph: '✦', desc: '永久 +5% 伤害', effect: Object.freeze({ dmgPct: 5 }) }),
  Object.freeze({ id: 'dragon_scale', name: '龙鳞盾片', glyph: '🐉', desc: '永久 +8% 最大生命', effect: Object.freeze({ hpPct: 8 }) }),
  Object.freeze({ id: 'wind_feather', name: '疾风之羽', glyph: '🪶', desc: '永久 +6% 移速', effect: Object.freeze({ speedPct: 6 }) }),
  Object.freeze({ id: 'blood_jade', name: '血玉髓', glyph: '🩸', desc: '永久：每次击杀回复 2 点生命', effect: Object.freeze({ lifestealFlat: 2 }) }),
  Object.freeze({ id: 'sage_eye', name: '贤者之眼', glyph: '👁', desc: '永久 +10% 经验获取', effect: Object.freeze({ expPct: 10 }) }),
  Object.freeze({ id: 'iron_badge', name: '铁壁徽记', glyph: '🛡', desc: '永久 +4% 减伤', effect: Object.freeze({ drPct: 4 }) }),
  Object.freeze({ id: 'hunter_mark', name: '猎手印记', glyph: '🏹', desc: '永久 +6% 攻速', effect: Object.freeze({ ratePct: 6 }) }),
  Object.freeze({ id: 'greedy_coin', name: '贪婪硬币', glyph: '🪙', desc: '永久 +15% 金币获取', effect: Object.freeze({ coinPct: 15 }) }),
  Object.freeze({ id: 'thorn_band', name: '荆棘臂环', glyph: '🌿', desc: '永久 +3% 伤害 +3% 最大生命', effect: Object.freeze({ dmgPct: 3, hpPct: 3 }) }),
  Object.freeze({ id: 'shadow_pearl', name: '影之珠', glyph: '🌙', desc: '永久 +5% 移速 +5% 攻速', effect: Object.freeze({ speedPct: 5, ratePct: 5 }) }),
  Object.freeze({ id: 'star_crown', name: '星辉冠冕', glyph: '👑', desc: '永久 +10% 最大生命 +5% 伤害', effect: Object.freeze({ hpPct: 10, dmgPct: 5 }) }),
  Object.freeze({ id: 'abyss_proof', name: '深渊之证', glyph: '🌌', desc: '永久 +8% 伤害 +4% 减伤', effect: Object.freeze({ dmgPct: 8, drPct: 4 }) })
]);
const RELIC_IDS = Object.freeze(new Set(RELICS.map((r) => r.id)));

/** 装备：四槽位（盔甲 / 护符 / 战靴 / 战戒），稀有度倍率作用于全部数值。 */
const GEAR_SLOTS = Object.freeze(['armor', 'amulet', 'boots', 'ring']);
const GEAR_SLOT_NAMES = Object.freeze({ armor: '盔甲', amulet: '护符', boots: '战靴', ring: '战戒' });
const GEAR = Object.freeze([
  Object.freeze({ id: 'cloth_armor', name: '旅行布甲', slot: 'armor', glyph: '🧥', desc: '轻便耐穿的入门防具。', effect: Object.freeze({ hpFlat: 15, drPct: 2 }) }),
  Object.freeze({ id: 'knight_plate', name: '骑士重铠', slot: 'armor', glyph: '🛡', desc: '厚重的板甲，沉重但可靠。', effect: Object.freeze({ hpFlat: 35, drPct: 5 }) }),
  Object.freeze({ id: 'life_amulet', name: '生命护符', slot: 'amulet', glyph: '🧿', desc: '温润的护身符。', effect: Object.freeze({ hpFlat: 30 }) }),
  Object.freeze({ id: 'core_pendant', name: '星核吊坠', slot: 'amulet', glyph: '✧', desc: '嵌着星核碎屑的吊坠。', effect: Object.freeze({ hpFlat: 20, atkPct: 4 }) }),
  Object.freeze({ id: 'swift_boots', name: '疾行靴', slot: 'boots', glyph: '👟', desc: '磨旧的皮靴，跑得更快。', effect: Object.freeze({ speedPct: 8 }) }),
  Object.freeze({ id: 'wind_boots', name: '风灵之靴', slot: 'boots', glyph: '🪽', desc: '踏风而行的传说战靴。', effect: Object.freeze({ speedPct: 12, hpFlat: 10 }) }),
  Object.freeze({ id: 'power_ring', name: '力量之戒', slot: 'ring', glyph: '💍', desc: '指尖涌动的力量。', effect: Object.freeze({ atkPct: 6 }) }),
  Object.freeze({ id: 'tyrant_ring', name: '暴君指环', slot: 'ring', glyph: '٭', desc: '以绝对力量称王的象征。', effect: Object.freeze({ atkPct: 10 }) })
]);
const GEAR_IDS = Object.freeze(new Set(GEAR.map((g) => g.id)));

/**
 * 技能书：每职业 3 本，战斗中按 Q 释放，同职业只能装备一本。
 * effect.type 决定渲染层的表现原语；cd 为冷却毫秒。
 */
const SKILL_BOOKS = Object.freeze([
  // 战士
  Object.freeze({ id: 'sk_rage', classId: 'warrior', name: '狂暴', glyph: '🟥', cd: 10000, desc: '开启后移速增加、攻速增加、双倍伤害，持续 5 秒。', effect: Object.freeze({ type: 'buff', dur: 5000, dmgMul: 2, speedMul: 1.3, rateMul: 0.5 }) }),
  Object.freeze({ id: 'sk_storm', classId: 'warrior', name: '暴风斩', glyph: '🌪', cd: 8000, desc: '朝鼠标方向释放比角色大 3.5 倍的龙卷风，造成 5 倍范围伤害。', effect: Object.freeze({ type: 'tornado', radiusMult: 3.5, dmgMult: 5, speed: 6, range: 420 }) }),
  Object.freeze({ id: 'sk_stunpalm', classId: 'warrior', name: '击晕', glyph: '💥', cd: 3000, desc: '击晕所有怪物（含 Boss）1 秒，被击晕者无法移动与攻击。', effect: Object.freeze({ type: 'stunAll', dur: 1000 }) }),
  // 法师
  Object.freeze({ id: 'sk_nova', classId: 'mage', name: '奥术新星', glyph: '✴', cd: 8000, desc: '以自身为中心爆发奥术冲击，4 倍范围伤害。', effect: Object.freeze({ type: 'aoe', radius: 220, dmgMult: 4 }) }),
  Object.freeze({ id: 'sk_slowfield', classId: 'mage', name: '时间迟缓', glyph: '⏳', cd: 10000, desc: '让所有敌人行动减速 60%，持续 4 秒。', effect: Object.freeze({ type: 'slowAll', factor: 0.4, dur: 4000 }) }),
  Object.freeze({ id: 'sk_blink', classId: 'mage', name: '以太闪现', glyph: '🌫', cd: 5000, desc: '向鼠标方向瞬移一段距离。', effect: Object.freeze({ type: 'blink', dist: 220 }) }),
  // 牧师
  Object.freeze({ id: 'sk_sanctuary', classId: 'priest', name: '圣光庇护', glyph: '✝', cd: 12000, desc: '回复 30% 生命并获得 2 秒无敌。', effect: Object.freeze({ type: 'heal', healPct: 30, invuln: 2000 }) }),
  Object.freeze({ id: 'sk_smite', classId: 'priest', name: '神圣惩击', glyph: '🔦', cd: 8000, desc: '圣光轰击当前血量最高的敌人，造成 6 倍伤害。', effect: Object.freeze({ type: 'smite', dmgMult: 6 }) }),
  Object.freeze({ id: 'sk_renew', classId: 'priest', name: '复苏之环', glyph: '💚', cd: 15000, desc: '5 秒内持续回复共 25% 生命。', effect: Object.freeze({ type: 'hot', healPct: 25, dur: 5000 }) }),
  // 狂战士
  Object.freeze({ id: 'sk_bloodrage', classId: 'berserker', name: '血怒', glyph: '🩸', cd: 12000, desc: '消耗 10% 生命，6 秒内伤害 +80%。', effect: Object.freeze({ type: 'buff', costHpPct: 10, dmgMul: 1.8, dur: 6000 }) }),
  Object.freeze({ id: 'sk_whirlwind', classId: 'berserker', name: '旋风斩', glyph: '🌀', cd: 10000, desc: '3 秒内对周围 2.5 倍角色半径持续造成 2 倍伤害。', effect: Object.freeze({ type: 'whirlwind', radiusMult: 2.5, dmgMult: 2, dur: 3000 }) }),
  Object.freeze({ id: 'sk_indomitable', classId: 'berserker', name: '不屈', glyph: '🗿', cd: 15000, desc: '激发潜能：回复 20% 生命并获得 2 秒无敌与加速。', effect: Object.freeze({ type: 'heal', healPct: 20, invuln: 2000, speedMul: 1.3, dur: 2000 }) }),
  // 血族
  Object.freeze({ id: 'sk_reap', classId: 'vampire', name: '血腥收割', glyph: '🌕', cd: 9000, desc: '收割周围敌人，并回复造成伤害 50% 的生命。', effect: Object.freeze({ type: 'aoe', radius: 180, dmgMult: 3, lifestealPct: 50 }) }),
  Object.freeze({ id: 'sk_batdash', classId: 'vampire', name: '蝙蝠群', glyph: '🦇', cd: 7000, desc: '化作蝙蝠群向前突进，对路径敌人造成 2.5 倍伤害。', effect: Object.freeze({ type: 'dash', dmgMult: 2.5, dist: 260 }) }),
  Object.freeze({ id: 'sk_bloodpool', classId: 'vampire', name: '血池', glyph: '🩸', cd: 14000, desc: '放置血池，站在其中 5 秒共回复 30% 生命。', effect: Object.freeze({ type: 'zoneHeal', radius: 130, healPct: 30, dur: 5000 }) }),
  // 猎人
  Object.freeze({ id: 'sk_arrowrain', classId: 'hunter', name: '箭雨', glyph: '🏹', cd: 10000, desc: '在鼠标位置降下箭雨，4 倍范围伤害。', effect: Object.freeze({ type: 'rain', radius: 160, dmgMult: 4, dur: 1500 }) }),
  Object.freeze({ id: 'sk_hawkeye', classId: 'hunter', name: '鹰眼', glyph: '🦅', cd: 12000, desc: '6 秒内射程与伤害 +50%。', effect: Object.freeze({ type: 'buff', dmgMul: 1.5, rangeMul: 1.5, dur: 6000 }) }),
  Object.freeze({ id: 'sk_trap', classId: 'hunter', name: '捕兽陷阱', glyph: '⛓', cd: 8000, desc: '在脚下放置陷阱，触发的敌人被定身 2 秒。', effect: Object.freeze({ type: 'trap', stun: 2000 }) }),
  // 刺客
  Object.freeze({ id: 'sk_shadowveil', classId: 'assassin', name: '影遁', glyph: '🌑', cd: 12000, desc: '潜入阴影 3 秒，敌人失去目标。', effect: Object.freeze({ type: 'stealth', dur: 3000 }) }),
  Object.freeze({ id: 'sk_backstab', classId: 'assassin', name: '背刺', glyph: '🔪', cd: 8000, desc: '闪现到最近敌人背后，造成 4 倍伤害。', effect: Object.freeze({ type: 'blinkBehind', dmgMult: 4 }) }),
  Object.freeze({ id: 'sk_poisonblade', classId: 'assassin', name: '毒刃', glyph: '☠', cd: 10000, desc: '5 秒内攻击附带中毒，每秒造成攻击 50% 的持续伤害。', effect: Object.freeze({ type: 'poison', dpsMult: 0.5, dur: 5000 }) }),
  // 召唤师
  Object.freeze({ id: 'sk_packcall', classId: 'summoner', name: '群狼召唤', glyph: '🐺', cd: 12000, desc: '召唤 3 只灵狼协助作战（本房间有效）。', effect: Object.freeze({ type: 'summon', count: 3 }) }),
  Object.freeze({ id: 'sk_golemwill', classId: 'summoner', name: '傀儡强化', glyph: '⚙', cd: 10000, desc: '6 秒内召唤物伤害翻倍。', effect: Object.freeze({ type: 'buffAllies', dmgMul: 2, dur: 6000 }) }),
  Object.freeze({ id: 'sk_soulstorm', classId: 'summoner', name: '灵魂风暴', glyph: '🌪', cd: 11000, desc: '召唤物向各方向齐射一轮弹幕。', effect: Object.freeze({ type: 'alliesBarrage', count: 16 }) }),
  // 枪械师
  Object.freeze({ id: 'sk_bulletwall', classId: 'gunner', name: '弹幕全开', glyph: '💥', cd: 9000, desc: '向全方向倾泻 24 发弹丸。', effect: Object.freeze({ type: 'barrage', count: 24 }) }),
  Object.freeze({ id: 'sk_tacticalreload', classId: 'gunner', name: '战术装填', glyph: '🔧', cd: 11000, desc: '4 秒内攻速大幅提升。', effect: Object.freeze({ type: 'buff', rateMul: 0.4, dur: 4000 }) }),
  Object.freeze({ id: 'sk_grenade', classId: 'gunner', name: '榴弹', glyph: '💣', cd: 7000, desc: '向鼠标位置投掷榴弹，3 倍范围伤害。', effect: Object.freeze({ type: 'aoeAtMouse', radius: 150, dmgMult: 3 }) })
]);
const SKILL_IDS = Object.freeze(new Set(SKILL_BOOKS.map((s) => s.id)));

/**
 * 成就：三大类（combat 战斗 / kill 击杀 / relic 收藏奇物）。
 * goal.type 取值：runs / rooms / clears / clearMap / killsRun / kills / bossKills / relics / gemsSocketed / drills / skills。
 */
const ACHIEVEMENTS = Object.freeze([
  Object.freeze({ id: 'first_run', cat: 'combat', name: '初次出击', desc: '完成第一次副本探险', goal: Object.freeze({ type: 'runs', n: 1 }), reward: Object.freeze({ coins: 40, materials: 1 }) }),
  Object.freeze({ id: 'room_master', cat: 'combat', name: '清房达人', desc: '累计清理 50 间房', goal: Object.freeze({ type: 'rooms', n: 50 }), reward: Object.freeze({ coins: 120, materials: 3 }) }),
  Object.freeze({ id: 'survivor', cat: 'combat', name: '幸存者', desc: '通关任意地图合计 5 次', goal: Object.freeze({ type: 'clears', n: 5 }), reward: Object.freeze({ coins: 150, materials: 4 }) }),
  Object.freeze({ id: 'deep_diver', cat: 'combat', name: '深渊行者', desc: '通关「龙巢·星核之渊」', goal: Object.freeze({ type: 'clearMap', map: 'dragon', n: 1 }), reward: Object.freeze({ coins: 400, materials: 10 }) }),
  Object.freeze({ id: 'master_blade', cat: 'combat', name: '单局豪杰', desc: '单次副本击杀 ≥ 30 只怪物', goal: Object.freeze({ type: 'killsRun', n: 30 }), reward: Object.freeze({ coins: 200, materials: 5 }) }),
  Object.freeze({ id: 'slayer_100', cat: 'kill', name: '百人斩', desc: '累计击杀 100 只怪物', goal: Object.freeze({ type: 'kills', n: 100 }), reward: Object.freeze({ coins: 100, materials: 2 }) }),
  Object.freeze({ id: 'slayer_500', cat: 'kill', name: '五百人斩', desc: '累计击杀 500 只怪物', goal: Object.freeze({ type: 'kills', n: 500 }), reward: Object.freeze({ coins: 250, materials: 5 }) }),
  Object.freeze({ id: 'slayer_1000', cat: 'kill', name: '千人斩', desc: '累计击杀 1000 只怪物', goal: Object.freeze({ type: 'kills', n: 1000 }), reward: Object.freeze({ coins: 600, materials: 10 }) }),
  Object.freeze({ id: 'boss_first', cat: 'kill', name: '屠龙者', desc: '首次击败 Boss', goal: Object.freeze({ type: 'bossKills', n: 1 }), reward: Object.freeze({ coins: 150, materials: 3 }) }),
  Object.freeze({ id: 'boss_hunter', cat: 'kill', name: 'Boss 猎手', desc: '累计击败 5 个 Boss', goal: Object.freeze({ type: 'bossKills', n: 5 }), reward: Object.freeze({ coins: 300, materials: 6 }) }),
  Object.freeze({ id: 'boss_legend', cat: 'kill', name: '传说猎手', desc: '累计击败 15 个 Boss', goal: Object.freeze({ type: 'bossKills', n: 15 }), reward: Object.freeze({ coins: 800, materials: 12 }) }),
  Object.freeze({ id: 'relic_3', cat: 'relic', name: '奇物收集家', desc: '收集 3 件奇物', goal: Object.freeze({ type: 'relics', n: 3 }), reward: Object.freeze({ coins: 120, materials: 3 }) }),
  Object.freeze({ id: 'relic_8', cat: 'relic', name: '奇物大师', desc: '收集 8 件奇物', goal: Object.freeze({ type: 'relics', n: 8 }), reward: Object.freeze({ coins: 400, materials: 8 }) }),
  Object.freeze({ id: 'relic_all', cat: 'relic', name: '奇物图鉴完成', desc: '收集全部 12 件奇物', goal: Object.freeze({ type: 'relics', n: RELICS.length }), reward: Object.freeze({ coins: 1200, materials: 20 }) }),
  Object.freeze({ id: 'gem_5', cat: 'relic', name: '宝石匠', desc: '累计镶嵌 5 颗宝石', goal: Object.freeze({ type: 'gemsSocketed', n: 5 }), reward: Object.freeze({ coins: 100, materials: 2 }) }),
  Object.freeze({ id: 'drill_3', cat: 'relic', name: '打孔师傅', desc: '累计打孔 3 次', goal: Object.freeze({ type: 'drills', n: 3 }), reward: Object.freeze({ coins: 80, materials: 2 }) }),
  Object.freeze({ id: 'books_6', cat: 'relic', name: '技能收藏家', desc: '解锁 6 本技能书', goal: Object.freeze({ type: 'skills', n: 6 }), reward: Object.freeze({ coins: 200, materials: 4 }) })
]);
const ACHIEVEMENT_IDS = Object.freeze(new Set(ACHIEVEMENTS.map((a) => a.id)));

/** 房间宝箱掉落权重（渲染层开箱用；结算时主进程逐条校验）。 */
const LOOT_WEIGHTS = Object.freeze([
  Object.freeze({ kind: 'weapon', weight: 30 }),
  Object.freeze({ kind: 'gem', weight: 24 }),
  Object.freeze({ kind: 'gear', weight: 18 }),
  Object.freeze({ kind: 'item', weight: 12 }),
  Object.freeze({ kind: 'book', weight: 9 }),
  Object.freeze({ kind: 'relic', weight: 7 })
]);

/** 剧情：首次进入逐句播放。 */
const STORY = Object.freeze([
  '很久以前，星核悬在地底最深处，替这片大陆守住昼夜与四季。',
  '直到恶龙瓦勒克撕开龙巢的封印，把星核裹进自己的逆鳞。',
  '地表从此没有黎明，风里只剩灰。勇者们一个接一个下去，没有一个回来。',
  '而你——一直陪在我身边的小伙伴——叼着一柄旧剑，站在了回廊入口。',
  '「别怕，」它回头看了你一眼，「我认得回家的路。」',
  '苔藓回廊的石门缓缓开启。故事，从这里开始。'
]);

/** 新手教程脚本：WASD → 稻草人（攻击 / 格挡）→ 回大厅。 */
const TUTORIAL = Object.freeze([
  Object.freeze({ id: 'move', title: '第一步：移动', text: '用 W A S D 走到发光的标记点。', goal: 'move', hint: 'W / A / S / D 移动' }),
  Object.freeze({ id: 'attack', title: '第二步：攻击', text: '击中稻草人 3 次。空格自动锁定，或用鼠标左键手动瞄准。', goal: 'hits', target: 3, hint: '空格 / 鼠标左键 攻击' }),
  Object.freeze({ id: 'block', title: '第三步：格挡', text: '按住右键或 Shift 格挡一次稻草人的反击。', goal: 'blocks', target: 1, hint: '鼠标右键 / Shift 格挡' }),
  Object.freeze({ id: 'done', title: '准备就绪', text: '教程完成！回到大厅挑选职业，然后去副本传送点出发。', goal: 'done', hint: '点击返回大厅' })
]);

/** 武器是否适配职业。@returns {boolean} */
function isWeaponMatch(classId, weaponId) {
  const cls = CLASSES.find((c) => c.id === classId);
  return Boolean(cls && cls.weapons.includes(weaponId));
}

/** 在 equipped / inventory 中找一把武器实例（铁匠铺打孔 / 镶嵌用）。 */
function findWeaponEntry(save, uid) {
  if (!save || typeof uid !== 'string') return null;
  if (save.equipped && save.equipped.uid === uid) return save.equipped;
  return (Array.isArray(save.inventory) ? save.inventory : []).find((i) => i.uid === uid) || null;
}

/**
 * 汇总奇物加成（主进程结算经验 / 金币用；渲染层自己按 catalog 计算战斗加成）。
 * @returns {object} 各维加成数值（百分比均为整数百分数）
 */
function relicBonus(relicIds) {
  const out = { dmgPct: 0, hpPct: 0, hpFlat: 0, atkPct: 0, drPct: 0, speedPct: 0, ratePct: 0, expPct: 0, coinPct: 0, lifestealFlat: 0 };
  for (const id of Array.isArray(relicIds) ? relicIds : []) {
    const relic = RELICS.find((r) => r.id === id);
    if (!relic) continue;
    for (const [key, value] of Object.entries(relic.effect || {})) {
      if (key in out) out[key] += Number(value) || 0;
    }
  }
  return out;
}

/** @returns {string} 本地日期键 YYYY-MM-DD */
function dateKey(now) {
  const d = new Date(now);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** @returns {object} 全新默认存档（v2：宝石 / 随身道具 / 奇物 / 技能 / 装备 / 打孔镶嵌 / 成就 / 统计） */
function freshSave() {
  return {
    version: FILE_VERSION,
    level: 1,
    exp: 0,
    coins: 120,
    materials: 0,
    classId: '',
    equipped: { uid: 'start', id: 'sword', rarity: 'white', level: 0 },
    inventory: [],
    upgrades: { weapon: 0, armor: 0 },
    cleared: {},
    tutorialDone: false,
    storySeen: false,
    spins: 0,
    lastDaily: '',
    // v2.4.0 新增
    gems: [],
    pouch: [],
    relics: [],
    skills: [],
    equippedSkills: {},
    gear: [],
    gearEquipped: { armor: '', amulet: '', boots: '', ring: '' },
    holes: {},
    socketed: {},
    achievements: {},
    stats: { kills: 0, bossKills: 0, runs: 0, rooms: 0, chests: 0, drills: 0, gemsSocketed: 0 }
  };
}

/** 逐字段白名单归一化，坏档自动回落默认。 */
function normalizeSave(raw) {
  const save = freshSave();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return save;
  const int = (value, fallback, min, max) => {
    const n = Number(value);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.floor(n))) : fallback;
  };
  save.level = int(raw.level, 1, 1, 99);
  save.exp = int(raw.exp, 0, 0, 999999);
  save.coins = int(raw.coins, 120, 0, 999999);
  save.materials = int(raw.materials, 0, 0, 999999);
  if (typeof raw.classId === 'string' && CLASS_IDS.has(raw.classId)) save.classId = raw.classId;
  if (raw.upgrades && typeof raw.upgrades === 'object') {
    save.upgrades.weapon = int(raw.upgrades.weapon, 0, 0, MAX_UPGRADE);
    save.upgrades.armor = int(raw.upgrades.armor, 0, 0, MAX_UPGRADE);
  }
  const normWeapon = (entry, fallbackUid) => {
    if (!entry || typeof entry !== 'object') return null;
    if (typeof entry.id !== 'string' || !WEAPON_IDS.has(entry.id)) return null;
    if (typeof entry.rarity !== 'string' || !RARITY_IDS.has(entry.rarity)) return null;
    return {
      uid: typeof entry.uid === 'string' && entry.uid.length <= 40 ? entry.uid : fallbackUid,
      id: entry.id,
      rarity: entry.rarity,
      level: int(entry.level, 0, 0, MAX_UPGRADE)
    };
  };
  const equipped = normWeapon(raw.equipped, 'start');
  if (equipped) save.equipped = equipped;
  if (Array.isArray(raw.inventory)) {
    const seen = new Set();
    for (const entry of raw.inventory.slice(0, MAX_INVENTORY * 2)) {
      const item = normWeapon(entry, '');
      if (!item || !item.uid || seen.has(item.uid)) continue;
      seen.add(item.uid);
      save.inventory.push(item);
      if (save.inventory.length >= MAX_INVENTORY) break;
    }
  }
  if (raw.cleared && typeof raw.cleared === 'object' && !Array.isArray(raw.cleared)) {
    for (const id of MAP_IDS) {
      const n = int(raw.cleared[id], 0, 0, 9999);
      if (n > 0) save.cleared[id] = n;
    }
  }
  save.tutorialDone = Boolean(raw.tutorialDone);
  save.storySeen = Boolean(raw.storySeen);
  save.spins = int(raw.spins, 0, 0, 999999);
  save.lastDaily = typeof raw.lastDaily === 'string' ? raw.lastDaily.slice(0, 10) : '';

  // ───── v2.4.0 新字段归一化（v1 旧档读取时自动补默认值） ─────
  const gemSeen = new Set();
  if (Array.isArray(raw.gems)) {
    for (const g of raw.gems.slice(0, MAX_GEMS * 2)) {
      if (!g || typeof g !== 'object') continue;
      if (typeof g.id !== 'string' || !GEM_IDS.has(g.id)) continue;
      const uid = typeof g.uid === 'string' && g.uid.length <= 40 ? g.uid : '';
      if (!uid || gemSeen.has(uid)) continue;
      gemSeen.add(uid);
      save.gems.push({ uid, id: g.id });
      if (save.gems.length >= MAX_GEMS) break;
    }
  }
  const pouchSeen = new Set();
  if (Array.isArray(raw.pouch)) {
    for (const it of raw.pouch.slice(0, MAX_POUCH * 2)) {
      if (!it || typeof it !== 'object') continue;
      if (typeof it.id !== 'string' || !ITEM_IDS.has(it.id)) continue;
      const uid = typeof it.uid === 'string' && it.uid.length <= 40 ? it.uid : '';
      if (!uid || pouchSeen.has(uid)) continue;
      pouchSeen.add(uid);
      save.pouch.push({ uid, id: it.id });
      if (save.pouch.length >= MAX_POUCH) break;
    }
  }
  if (Array.isArray(raw.relics)) {
    const seen = new Set();
    for (const r of raw.relics.slice(0, RELICS.length * 2)) {
      if (typeof r !== 'string' || !RELIC_IDS.has(r) || seen.has(r)) continue;
      seen.add(r);
      save.relics.push(r);
    }
  }
  if (Array.isArray(raw.skills)) {
    const seen = new Set();
    for (const s of raw.skills.slice(0, SKILL_IDS.size * 2)) {
      if (typeof s !== 'string' || !SKILL_IDS.has(s) || seen.has(s)) continue;
      seen.add(s);
      save.skills.push(s);
    }
  }
  if (raw.equippedSkills && typeof raw.equippedSkills === 'object' && !Array.isArray(raw.equippedSkills)) {
    for (const cls of CLASSES) {
      const sid = raw.equippedSkills[cls.id];
      if (typeof sid !== 'string' || !SKILL_IDS.has(sid)) continue;
      const book = SKILL_BOOKS.find((b) => b.id === sid);
      if (book && book.classId === cls.id && save.skills.includes(sid)) save.equippedSkills[cls.id] = sid;
    }
  }
  const gearSeen = new Set();
  if (Array.isArray(raw.gear)) {
    for (const g of raw.gear.slice(0, MAX_GEAR * 2)) {
      if (!g || typeof g !== 'object') continue;
      if (typeof g.id !== 'string' || !GEAR_IDS.has(g.id)) continue;
      if (typeof g.rarity !== 'string' || !RARITY_IDS.has(g.rarity)) continue;
      const uid = typeof g.uid === 'string' && g.uid.length <= 40 ? g.uid : '';
      if (!uid || gearSeen.has(uid)) continue;
      gearSeen.add(uid);
      save.gear.push({ uid, id: g.id, rarity: g.rarity });
      if (save.gear.length >= MAX_GEAR) break;
    }
  }
  if (raw.gearEquipped && typeof raw.gearEquipped === 'object' && !Array.isArray(raw.gearEquipped)) {
    for (const slot of GEAR_SLOTS) {
      const uid = raw.gearEquipped[slot];
      if (typeof uid !== 'string' || !uid) continue;
      const g = save.gear.find((entry) => entry.uid === uid);
      if (g && GEAR.find((def) => def.id === g.id).slot === slot) save.gearEquipped[slot] = uid;
    }
  }
  if (raw.holes && typeof raw.holes === 'object' && !Array.isArray(raw.holes)) {
    const uids = new Set([save.equipped.uid, ...save.inventory.map((i) => i.uid)]);
    for (const [uid, n] of Object.entries(raw.holes)) {
      if (!uids.has(uid)) continue;
      const count = int(n, 0, 0, MAX_HOLES);
      if (count > 0) save.holes[uid] = count;
    }
  }
  if (raw.socketed && typeof raw.socketed === 'object' && !Array.isArray(raw.socketed)) {
    const uids = new Set([save.equipped.uid, ...save.inventory.map((i) => i.uid)]);
    for (const [uid, arr] of Object.entries(raw.socketed)) {
      if (!uids.has(uid) || !Array.isArray(arr)) continue;
      const holes = save.holes[uid] || 0;
      const slots = arr.slice(0, holes).map((entry) => {
        if (!entry || typeof entry !== 'object') return null;
        if (typeof entry.uid !== 'string' || !entry.uid) return null;
        if (typeof entry.id !== 'string' || !GEM_IDS.has(entry.id)) return null;
        return { uid: entry.uid, id: entry.id };
      });
      if (slots.some((s) => s !== null)) save.socketed[uid] = slots;
    }
  }
  if (raw.achievements && typeof raw.achievements === 'object' && !Array.isArray(raw.achievements)) {
    for (const id of ACHIEVEMENT_IDS) {
      if (raw.achievements[id]) save.achievements[id] = true;
    }
  }
  if (raw.stats && typeof raw.stats === 'object' && !Array.isArray(raw.stats)) {
    for (const key of Object.keys(save.stats)) {
      save.stats[key] = int(raw.stats[key], 0, 0, 999999);
    }
  }
  return save;
}

/**
 * 成就评估：按 save 的统计 / 收藏计算已完成但未领取的成就。
 * @param {object} save 归一化存档
 * @param {number} [killsRun] 本次副本击杀数（用于单局击杀成就）
 * @returns {Array<object>} 新完成成就列表（含奖励）
 */
function evaluateAchievements(save, killsRun = 0) {
  const totalClears = Object.values(save.cleared || {}).reduce((sum, n) => sum + n, 0);
  const done = [];
  for (const ach of ACHIEVEMENTS) {
    if (save.achievements[ach.id]) continue;
    const goal = ach.goal || {};
    let value = 0;
    switch (goal.type) {
      case 'runs': value = save.stats.runs; break;
      case 'rooms': value = save.stats.rooms; break;
      case 'clears': value = totalClears; break;
      case 'clearMap': value = save.cleared[goal.map] || 0; break;
      case 'killsRun': value = killsRun; break;
      case 'kills': value = save.stats.kills; break;
      case 'bossKills': value = save.stats.bossKills; break;
      case 'relics': value = save.relics.length; break;
      case 'gemsSocketed': value = save.stats.gemsSocketed; break;
      case 'drills': value = save.stats.drills; break;
      case 'skills': value = save.skills.length; break;
      default: value = 0;
    }
    if (value >= (goal.n || 1)) done.push({ id: ach.id, name: ach.name, cat: ach.cat, reward: { ...ach.reward } });
  }
  return done;
}

/**
 * 创建地牢存档服务。
 * @param {{dir?: string, now?: function, random?: function}} options 可注入依赖
 * @returns {object} service
 */
function createDungeonService(options = {}) {
  const dir = typeof options.dir === 'string' && options.dir.trim()
    ? path.resolve(options.dir)
    : path.join(os.tmpdir(), 'buddy-desktop-pet', 'dungeon');
  const filePath = path.join(dir, 'save.json');
  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  const random = typeof options.random === 'function' ? options.random : Math.random;

  function ensureDir() {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  }
  function read() {
    try {
      return normalizeSave(JSON.parse(fs.readFileSync(filePath, 'utf8')));
    } catch {
      return freshSave();
    }
  }
  /** 原子写：tmp + rename。 */
  function write(save) {
    ensureDir();
    const tmp = `${filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(save, null, 2), 'utf8');
    fs.renameSync(tmp, filePath);
  }

  /** 按权重抽一档稀有度。@returns {object} rarity */
  function rollRarity() {
    const total = RARITIES.reduce((sum, r) => sum + r.weight, 0);
    let roll = random() * total;
    for (const r of RARITIES) {
      roll -= r.weight;
      if (roll <= 0) return r;
    }
    return RARITIES[0];
  }

  /** 随机一把武器实例。@returns {object} weapon entry */
  function rollWeapon() {
    const weapon = WEAPONS[Math.min(WEAPONS.length - 1, Math.floor(random() * WEAPONS.length))];
    return {
      uid: `w-${Date.now().toString(36)}-${Math.floor(random() * 1e6).toString(36)}`,
      id: weapon.id,
      rarity: rollRarity().id,
      level: 0
    };
  }

  /**
   * 战利品入库 uid：带 loot 下标，便于 finishRun 的 equipSelection 精确回指同一实例。
   * @param {string} prefix 类别前缀
   * @param {number} index loot 数组下标
   * @returns {string} 短 uid（≤40 字符）
   */
  function lootUid(prefix, index) {
    return `${prefix}-${Date.now().toString(36)}-${Math.floor(random() * 1e6).toString(36)}-${index}`;
  }

  /**
   * 完整状态视图（渲染层唯一数据源）。
   * @param {number} [profileLevel] 养成档案等级，用于地图解锁判定
   * @returns {object}
   */
  function state(profileLevel) {
    const save = read();
    const level = Number.isFinite(Number(profileLevel)) && Number(profileLevel) > 0
      ? Number(profileLevel) : save.level;
    return {
      save,
      unlockLevel: level,
      catalog: {
        rarities: RARITIES,
        classes: CLASSES,
        weapons: WEAPONS,
        monsters: MONSTERS,
        bosses: BOSSES,
        maps: MAPS.map((m) => ({ ...m, boss: BOSSES[m.id], unlocked: level >= m.level })),
        hall: HALL,
        story: STORY,
        tutorial: TUTORIAL,
        matchBonus: MATCH_BONUS,
        maxUpgrade: MAX_UPGRADE,
        spinCost: SPIN_COST,
        // v2.4.0 增量
        gems: GEMS,
        items: ITEMS,
        relics: RELICS,
        gear: GEAR,
        gearSlots: GEAR_SLOTS,
        gearSlotNames: GEAR_SLOT_NAMES,
        skillBooks: SKILL_BOOKS,
        achievements: ACHIEVEMENTS,
        smithy: { maxHoles: MAX_HOLES, costs: DRILL_COSTS },
        lootWeights: LOOT_WEIGHTS,
        maxPouch: MAX_POUCH,
        // v3.6.2：把各仓库上限下发给渲染层，战利品箱才能显示「已用 / 上限」并在满仓时提前预警。
        maxInventory: MAX_INVENTORY,
        maxGear: MAX_GEAR,
        maxGems: MAX_GEMS,
        runSlots: RUN_SLOTS,
        maxLootPerRun: MAX_LOOT_PER_RUN
      },
      today: dateKey(now())
    };
  }

  /**
   * 单一 action 通道：所有写操作走白名单，参数在主进程校验。
   * @param {string} action 动作名
   * @param {object} payload 参数
   * @returns {{ok: boolean, state: object, [key: string]: unknown}}
   */
  function act(action, payload = {}) {
    const save = read();
    const p = payload || {};
    let extra = {};

    switch (action) {
      case 'selectClass': {
        if (typeof p.classId !== 'string' || !CLASS_IDS.has(p.classId)) throw new Error('职业不合法');
        save.classId = p.classId;
        // 首次选职业赠送一把该职业适配的白板武器，保证「适配 +20%」立即可感知。
        const cls = CLASSES.find((c) => c.id === p.classId);
        const starter = WEAPONS.find((w) => w.id === cls.weapons[0]);
        save.equipped = { uid: `starter-${p.classId}`, id: starter.id, rarity: 'white', level: 0 };
        break;
      }
      case 'equip': {
        const found = save.inventory.find((item) => item.uid === p.uid);
        if (!found) throw new Error('背包里没有这件武器');
        save.inventory = save.inventory.filter((item) => item.uid !== p.uid);
        if (save.equipped.uid !== 'start') save.inventory.unshift(save.equipped);
        save.equipped = found;
        // 换装是「一出一进」，长度不变；万一超出也绝不静默截断（会删掉玩家的武器），
        // 直接拒绝并让玩家先自行清理背包。
        if (save.inventory.length > MAX_INVENTORY) {
          throw new Error(`武器背包已满（${MAX_INVENTORY} 格），请先丢弃一把武器再换装`);
        }
        break;
      }
      case 'spin': {
        if (save.coins < SPIN_COST) throw new Error('金币不足');
        // 历史缺陷：背包满时 `save.inventory.pop()` 会静默删掉玩家已有的一把武器，
        // 玩家花 60 金币却失去一件旧装备且毫无提示。现在满包直接拒绝，不扣金币。
        if (save.inventory.length >= MAX_INVENTORY) {
          throw new Error(`武器背包已满（${MAX_INVENTORY} 格），请先到战利品箱丢弃一把武器`);
        }
        save.coins -= SPIN_COST;
        save.spins += 1;
        const item = rollWeapon();
        save.inventory.unshift(item);
        extra = { weapon: item };
        break;
      }
      case 'upgrade': {
        const kind = p.kind === 'armor' ? 'armor' : 'weapon';
        const level = save.upgrades[kind];
        if (level >= MAX_UPGRADE) throw new Error('已达最高强化等级');
        const costMaterials = 4 + level * 3;
        const costCoins = 40 + level * 30;
        if (save.materials < costMaterials || save.coins < costCoins) throw new Error('材料或金币不足');
        save.materials -= costMaterials;
        save.coins -= costCoins;
        save.upgrades[kind] = level + 1;
        extra = { level: level + 1, costMaterials, costCoins };
        break;
      }
      case 'enterMap': {
        const map = MAPS.find((m) => m.id === p.mapId);
        if (!map) throw new Error('地图不存在');
        const level = Number.isFinite(Number(p.level)) ? Number(p.level) : save.level;
        if (level < map.level) throw new Error(`需要等级 ${map.level} 才能解锁「${map.name}」`);
        extra = { map };
        break;
      }
      case 'finishRun': {
        const map = MAPS.find((m) => m.id === p.mapId);
        if (!map) throw new Error('地图不存在');
        const cleared = Boolean(p.cleared);
        const kills = Math.min(200, Math.max(0, Math.floor(Number(p.kills) || 0)));
        const bossKilled = Boolean(p.bossKilled);
        const rooms = Math.min(20, Math.max(0, Math.floor(Number(p.rooms) || 0)));
        let exp = Math.round((20 + kills * 4 + (cleared ? 60 : 0)) * map.reward);
        let coins = Math.round((12 + kills * 3 + (cleared ? 40 : 0)) * map.reward);
        const materials = cleared ? Math.round(2 * map.reward) : 0;
        let drop = null;
        if (cleared && random() < 0.35 + map.reward * 0.05) {
          drop = rollWeapon();
        }
        // v2.4.0：战斗统计 + 战利品带出（逐条白名单校验，防止伪造）。
        save.stats.kills += kills;
        if (bossKilled) save.stats.bossKills += 1;
        save.stats.runs += 1;
        save.stats.rooms += rooms;
        save.stats.chests += Math.min(20, Math.max(0, Math.floor(Number(p.chests) || 0)));
        // v3.6.2：处理窗口必须 ≥ RUN_SLOTS，否则 10 格背包带出的第 9、10 件会被静默截断。
        const loot = Array.isArray(p.loot) ? p.loot.slice(0, MAX_LOOT_PER_RUN) : [];
        const applied = { weapons: [], gears: [], gems: 0, items: 0, relics: [], books: [], dropped: 0 };
        // 只记录真正入库的实例：渲染层传来的 equipSelection 是 loot 下标，不能自带 uid。
        const staged = { weapon: [], gear: [] };
        for (let lootIndex = 0; lootIndex < loot.length; lootIndex += 1) {
          const entry = loot[lootIndex];
          if (!entry || typeof entry !== 'object') { applied.dropped += 1; continue; }
          const kind = entry.kind;
          if (kind === 'weapon' && WEAPON_IDS.has(entry.id) && RARITY_IDS.has(entry.rarity)) {
            if (save.inventory.length >= MAX_INVENTORY) { applied.dropped += 1; continue; }
            const item = { uid: lootUid('loot', lootIndex), id: entry.id, rarity: entry.rarity, level: 0 };
            save.inventory.unshift(item);
            applied.weapons.push({ id: item.id, rarity: item.rarity });
            staged.weapon.push({ index: lootIndex, ...item });
          } else if (kind === 'gear' && GEAR_IDS.has(entry.id) && RARITY_IDS.has(entry.rarity)) {
            if (save.gear.length >= MAX_GEAR) { applied.dropped += 1; continue; }
            const inst = { uid: lootUid('gear', lootIndex), id: entry.id, rarity: entry.rarity };
            save.gear.push(inst);
            applied.gears.push({ id: inst.id, rarity: inst.rarity });
            staged.gear.push({ index: lootIndex, ...inst });
          } else if (kind === 'gem' && GEM_IDS.has(entry.id)) {
            if (save.gems.length >= MAX_GEMS) { applied.dropped += 1; continue; }
            save.gems.push({ uid: lootUid('gem', lootIndex), id: entry.id });
            applied.gems += 1;
          } else if (kind === 'item' && ITEM_IDS.has(entry.id)) {
            if (save.pouch.length >= MAX_POUCH) { applied.dropped += 1; continue; }
            save.pouch.push({ uid: lootUid('item', lootIndex), id: entry.id });
            applied.items += 1;
          } else if (kind === 'relic' && RELIC_IDS.has(entry.id) && !save.relics.includes(entry.id)) {
            save.relics.push(entry.id);
            applied.relics.push(entry.id);
          } else if (kind === 'book' && SKILL_IDS.has(entry.id)) {
            const book = SKILL_BOOKS.find((b) => b.id === entry.id);
            if (!save.skills.includes(entry.id)) {
              save.skills.push(entry.id);
              if (book && book.classId === save.classId && !save.equippedSkills[save.classId]) {
                save.equippedSkills[save.classId] = entry.id;
              }
              applied.books.push(entry.id);
            }
          } else {
            applied.dropped += 1;
          }
        }
        // v2.4.1：战斗内换装由主进程在结算时权威落盘。
        // 索引越界 / 类型不符 / 未成功入库（背包已满）一律静默忽略，绝不装备不存在的物品。
        const selection = p.equipSelection && typeof p.equipSelection === 'object' ? p.equipSelection : {};
        const pickStaged = (kind, list) => {
          const idx = selection[kind];
          if (typeof idx !== 'number' || !Number.isInteger(idx) || idx < 0 || idx >= loot.length) return null;
          return list.find((stagedItem) => stagedItem.index === idx) || null;
        };
        const weaponPick = pickStaged('weapon', staged.weapon);
        let weaponEquipSkipped = false;
        if (weaponPick) {
          // 换装是「一出一进」：先摘掉新武器，再把旧武器放回背包，长度不变。
          // 旧实现用 length = MAX_INVENTORY 静默截断，一旦触发就等于删掉玩家的一把武器。
          const nextInventory = save.inventory.filter((item) => item.uid !== weaponPick.uid);
          const oldEquipped = save.equipped && save.equipped.uid !== 'start' ? save.equipped : null;
          if (oldEquipped && nextInventory.length + 1 > MAX_INVENTORY) {
            // 放不下旧武器就整笔放弃本次换装：新武器仍留在背包里，玩家什么都没丢。
            weaponEquipSkipped = true;
          } else {
            if (oldEquipped) nextInventory.unshift(oldEquipped);
            save.inventory = nextInventory;
            save.equipped = { uid: weaponPick.uid, id: weaponPick.id, rarity: weaponPick.rarity, level: 0 };
          }
        }
        // gear 支持两种形状：新的槽位对象 {slot: lootIndex}（四槽位独立，互不顶替），
        // 以及旧的单数字索引（任意 staged gear）。非法 / 未入库 / 槽位不符一律静默忽略。
        const gearSelection = selection.gear;
        if (gearSelection && typeof gearSelection === 'object' && !Array.isArray(gearSelection)) {
          for (const slot of GEAR_SLOTS) {
            const idx = gearSelection[slot];
            if (typeof idx !== 'number' || !Number.isInteger(idx) || idx < 0 || idx >= loot.length) continue;
            const pick = staged.gear.find((item) => item.index === idx);
            if (!pick) continue;
            const def = GEAR.find((g) => g.id === pick.id);
            if (!def || def.slot !== slot) continue;
            save.gearEquipped[slot] = pick.uid;
          }
        } else {
          const gearPick = pickStaged('gear', staged.gear);
          if (gearPick) {
            const def = GEAR.find((g) => g.id === gearPick.id);
            if (def) save.gearEquipped[def.slot] = gearPick.uid;
          }
        }
        // 奇物的经验 / 金币加成由主进程权威结算，再统一截断。
        const bonus = relicBonus(save.relics);
        exp = Math.min(MAX_RUN_EXP, Math.round(exp * (1 + bonus.expPct / 100)));
        coins = Math.min(MAX_RUN_COINS, Math.round(coins * (1 + bonus.coinPct / 100)));
        save.exp += exp;
        save.coins += coins;
        save.materials += materials;
        // 地牢自身等级：每 100 经验升 1 级，与养成档案曲线一致。
        save.level = Math.min(99, 1 + Math.floor(save.exp / 100));
        if (cleared) save.cleared[map.id] = (save.cleared[map.id] || 0) + 1;
        // 通关额外掉落：背包满时旧实现 pop() 掉玩家已有的一把武器去腾格子。
        // 现在改为「掉落改为折算金币」，玩家既拿到奖励也不丢任何已有装备。
        let dropConvertedCoins = 0;
        if (drop) {
          if (save.inventory.length >= MAX_INVENTORY) {
            dropConvertedCoins = DROP_CONVERT_COINS;
            save.coins += dropConvertedCoins;
            drop = null;
          } else {
            save.inventory.unshift(drop);
          }
        }
        // 成就结算（含奖励发放）。
        const unlocked = evaluateAchievements(save, kills);
        for (const ach of unlocked) {
          save.achievements[ach.id] = true;
          save.coins += ach.reward.coins;
          save.materials += ach.reward.materials;
        }
        extra = {
          exp, coins, materials, drop, cleared, level: save.level, loot: applied,
          achievements: unlocked, bossKilled,
          // v3.6.2：背包满导致的两类「本该拿到却没拿到」必须让玩家看见，而不是静默吞掉。
          weaponEquipSkipped,
          dropConvertedCoins,
          // v2.4.1：结算后实际生效的装备，供渲染层结算页提示（唯一事实源仍是存档）。
          equipped: { ...save.equipped },
          gearEquipped: { ...save.gearEquipped }
        };
        break;
      }
      case 'tutorial': save.tutorialDone = true; break;
      case 'story': save.storySeen = true; break;
      // ───── v2.4.0：铁匠铺（打孔付费 / 镶嵌免费 / 取下免费）与装备 / 技能 ─────
      case 'drill': {
        const w = findWeaponEntry(save, p.uid);
        if (!w) throw new Error('没有这把武器');
        const cur = save.holes[w.uid] || 0;
        if (cur >= MAX_HOLES) throw new Error(`每把武器最多 ${MAX_HOLES} 个孔`);
        const cost = DRILL_COSTS[cur];
        if (save.coins < cost.coins || save.materials < cost.materials) {
          throw new Error(`打孔需要 ${cost.coins} 金币 + ${cost.materials} 材料`);
        }
        save.coins -= cost.coins;
        save.materials -= cost.materials;
        save.holes[w.uid] = cur + 1;
        while ((save.socketed[w.uid] || []).length < cur + 1) {
          save.socketed[w.uid] = [...(save.socketed[w.uid] || []), null];
        }
        save.stats.drills += 1;
        extra = { uid: w.uid, holes: cur + 1, costCoins: cost.coins, costMaterials: cost.materials };
        break;
      }
      case 'socket': {
        const w = findWeaponEntry(save, p.uid);
        if (!w) throw new Error('没有这把武器');
        const holes = save.holes[w.uid] || 0;
        const slot = Math.floor(Number(p.slot));
        if (!Number.isFinite(slot) || slot < 0 || slot >= holes) throw new Error('孔位不存在，请先打孔');
        if (!save.socketed[w.uid]) save.socketed[w.uid] = new Array(holes).fill(null);
        if (save.socketed[w.uid][slot]) throw new Error('这个孔已经镶了宝石，先取下再换');
        const gem = save.gems.find((g) => g.uid === p.gemUid);
        if (!gem) throw new Error('宝石库里没有这颗宝石');
        save.gems = save.gems.filter((g) => g.uid !== gem.uid);
        save.socketed[w.uid][slot] = { uid: gem.uid, id: gem.id };
        save.stats.gemsSocketed += 1;
        extra = { uid: w.uid, slot, gemId: gem.id };
        break;
      }
      case 'unsocket': {
        const w = findWeaponEntry(save, p.uid);
        if (!w) throw new Error('没有这把武器');
        const holes = save.holes[w.uid] || 0;
        const slot = Math.floor(Number(p.slot));
        if (!Number.isFinite(slot) || slot < 0 || slot >= holes) throw new Error('孔位不存在');
        const slotVal = (save.socketed[w.uid] || [])[slot];
        if (!slotVal || typeof slotVal !== 'object') throw new Error('这个孔没有宝石');
        if (save.gems.length >= MAX_GEMS) throw new Error('宝石库已满');
        save.gems.push({ uid: slotVal.uid, id: slotVal.id });
        save.socketed[w.uid][slot] = null;
        extra = { uid: w.uid, slot };
        break;
      }
      case 'equipGear': {
        const g = save.gear.find((entry) => entry.uid === p.uid);
        if (!g) throw new Error('背包里没有这件装备');
        const def = GEAR.find((entry) => entry.id === g.id);
        if (!def) throw new Error('装备定义异常');
        save.gearEquipped[def.slot] = g.uid;
        extra = { uid: g.uid, slot: def.slot, id: g.id };
        break;
      }
      case 'equipSkill': {
        const clsId = p.classId === undefined ? save.classId : p.classId;
        if (typeof clsId !== 'string' || !CLASS_IDS.has(clsId)) throw new Error('职业不合法');
        if (typeof p.skillId !== 'string' || !SKILL_IDS.has(p.skillId)) throw new Error('技能书不存在');
        const book = SKILL_BOOKS.find((b) => b.id === p.skillId);
        if (!book || book.classId !== clsId) throw new Error('这本技能书不属于该职业');
        if (!save.skills.includes(p.skillId)) throw new Error('还没有解锁这本技能书');
        save.equippedSkills[clsId] = p.skillId;
        extra = { classId: clsId, skillId: p.skillId };
        break;
      }
      case 'useItem': {
        const idx = save.pouch.findIndex((it) => it.uid === p.uid);
        if (idx < 0) throw new Error('随身物品里没有这个道具');
        const used = save.pouch.splice(idx, 1)[0];
        extra = { used };
        break;
      }
      // ───── v2.4.1：大厅背包丢弃（四类，按 uid 白名单，非法参数一律不写盘）─────
      case 'discard': {
        const kind = p.kind;
        const uid = p.uid;
        const KINDS = ['weapon', 'gear', 'gem', 'item'];
        if (!KINDS.includes(kind) || typeof uid !== 'string' || !uid || uid.length > 40) {
          throw new Error('丢弃参数不合法');
        }
        if (kind === 'weapon') {
          const inBag = save.inventory.some((item) => item.uid === uid);
          const equippedNow = Boolean(save.equipped && save.equipped.uid === uid);
          if (!inBag && !equippedNow) throw new Error('背包里没有这件武器');
          save.inventory = save.inventory.filter((item) => item.uid !== uid);
          if (equippedNow) save.equipped = { ...freshSave().equipped };
          // 打孔 / 镶嵌记录随武器一起消失，避免留下幽灵孔位。
          delete save.holes[uid];
          delete save.socketed[uid];
        } else if (kind === 'gear') {
          const inst = save.gear.find((item) => item.uid === uid);
          if (!inst) throw new Error('装备背包里没有这件装备');
          save.gear = save.gear.filter((item) => item.uid !== uid);
          const def = GEAR.find((g) => g.id === inst.id);
          if (def && save.gearEquipped[def.slot] === uid) save.gearEquipped[def.slot] = '';
        } else if (kind === 'gem') {
          let found = save.gems.some((gem) => gem.uid === uid);
          for (const uidKey of Object.keys(save.socketed)) {
            const slots = save.socketed[uidKey];
            if (Array.isArray(slots) && slots.some((slot) => slot && slot.uid === uid)) found = true;
          }
          if (!found) throw new Error('宝石库里没有这颗宝石');
          save.gems = save.gems.filter((gem) => gem.uid !== uid);
          for (const uidKey of Object.keys(save.socketed)) {
            const slots = save.socketed[uidKey];
            if (!Array.isArray(slots)) continue;
            save.socketed[uidKey] = slots.map((slot) => (slot && slot.uid === uid ? null : slot));
          }
        } else {
          const inPouch = save.pouch.some((it) => it.uid === uid);
          if (!inPouch) throw new Error('随身物品里没有这个道具');
          save.pouch = save.pouch.filter((it) => it.uid !== uid);
        }
        extra = { kind, uid };
        break;
      }
      case 'daily': {
        const today = dateKey(now());
        if (save.lastDaily === today) {
          extra = { already: true };
          break;
        }
        save.lastDaily = today;
        save.coins += 30;
        save.materials += 2;
        extra = { already: false, coins: 30, materials: 2 };
        break;
      }
      default: throw new Error('未知动作');
    }
    write(save);
    return { ok: true, ...extra, state: state(p.level) };
  }

  return Object.freeze({ state, act, read, write, rollRarity, rollWeapon, resolveDir: () => dir });
}

module.exports = Object.freeze({
  FILE_VERSION,
  MAX_UPGRADE,
  MAX_INVENTORY,
  RUN_SLOTS,
  MAX_LOOT_PER_RUN,
  DROP_CONVERT_COINS,
  SPIN_COST,
  MATCH_BONUS,
  MAX_HOLES,
  DRILL_COSTS,
  MAX_GEMS,
  MAX_POUCH,
  MAX_GEAR,
  RARITIES,
  RARITY_IDS,
  WEAPONS,
  WEAPON_IDS,
  CLASSES,
  CLASS_IDS,
  MONSTERS,
  MONSTER_IDS,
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
  GEAR_IDS,
  GEAR_SLOTS,
  GEAR_SLOT_NAMES,
  SKILL_BOOKS,
  SKILL_IDS,
  ACHIEVEMENTS,
  ACHIEVEMENT_IDS,
  LOOT_WEIGHTS,
  freshSave,
  normalizeSave,
  isWeaponMatch,
  findWeaponEntry,
  relicBonus,
  evaluateAchievements,
  dateKey,
  createDungeonService
});
