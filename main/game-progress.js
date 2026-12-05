'use strict';

/**
 * 雷霆战机：游戏存档服务（纯 Node，零网络，目录可注入便于单测）。
 *
 * 存档结构（userData/game/save.json）：
 *   coins / diamonds          —— 闯关产出的两种货币
 *   planes[]                  —— 飞机实例 {uid, id, level, parts[]}
 *   parts{}                   —— 未装配配件库存 {partId: count}
 *   selectedUid               —— 当前出战飞机 uid
 *   levels{}                  —— 关卡进度 {levelId: {cleared, stars, best}}
 *   stats{}                   —— 累计统计
 *
 * 规则：
 *  - 稀有度 R / SR / SSR / UR，宝箱按权重抽取飞机或配件；
 *  - 同款同级飞机可合成升级，合成 5 次到 Lv.6 满级；
 *  - 两架不同的满级（Lv.6）普通飞机可合成机甲战机，机甲满级 Lv.10；
 *  - 机甲升级消耗任意一架满级普通飞机 + 金币；
 *  - 配件可装配到飞机（每架 3 槽），提供攻击/生命/速度加成。
 */

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

/** 存档版本。 */
const SAVE_VERSION = 2;
/** 普通飞机满级（从 Lv.1 合成 5 次 → Lv.6）。 */
const PLANE_MAX_LEVEL = 6;
/** 机甲战机满级。 */
const MECH_MAX_LEVEL = 10;
/** 每架飞机配件槽数。 */
const PART_SLOTS = 3;
/** 飞机/配件总数上限（防注入撑爆）。 */
const MAX_PLANES = 200;
const MAX_PARTS = 9999;
/** 货币上限。 */
const MAX_CURRENCY = 1e9;

/**
 * 飞机图鉴。纯静态数据，不来自用户输入。
 * atk/hp/speed 为基础值（不含配件与角色属性加成）。
 * shape —— 渲染层据此绘制专属外形（见 renderer/game/ships.js）；
 * accent —— 副色（翼尖灯 / 能量纹 / 尾焰）；engine —— 发动机数量；
 * trait —— 该机型的形态与战斗特性，图鉴内展示，机甲会把这些特点融合。
 * 外形参考了现实同绰号战机的标志性特征：F-16 战隼、喷火式椭圆翼、
 * P-38 双尾撑、B-1B 宽翼、F-14 变后掠翼、B-2/F-117 隐身飞翼、
 * 歼-20 鸭翼菱形布局与超新星能量环。
 */
const PLANES = Object.freeze({
  'r-falcon': { name: '猎鹰', rarity: 'R', atk: 10, hp: 100, speed: 5.0, color: '#6cc6ff', accent: '#eaf6ff', shape: 'falcon', engine: 1, desc: '轻巧灵活的新手机型', trait: 'F-16 战隼式修长单发、后掠梯形翼与机腹进气，单束集中火力，转向最利落' },
  'r-sparrow': { name: '麻雀', rarity: 'R', atk: 8, hp: 130, speed: 5.5, color: '#8fe3a0', accent: '#d5ffe0', shape: 'sparrow', engine: 2, desc: '皮实耐打的练习机', trait: '喷火式大椭圆翼配短粗机身、双小垂尾，双发短喷，装甲厚、弹道左右分开' },
  'sr-lightning': { name: '闪电', rarity: 'SR', atk: 20, hp: 160, speed: 5.4, color: '#ffd166', accent: '#fff3c4', shape: 'lightning', engine: 2, desc: '高爆发电磁战机', trait: 'P-38「双身恶魔」双尾撑 + 共用平尾，机头炮集中、两撑间持续电弧，双路电磁弹' },
  'sr-blizzard': { name: '暴雪', rarity: 'SR', atk: 16, hp: 210, speed: 4.8, color: '#a9d8ff', accent: '#ffffff', shape: 'blizzard', engine: 4, desc: '厚装甲的冰雪轰炸机', trait: '重型轰炸机宽大平直翼 + 四具发动机吊舱，四路扇形压制，机身覆冰晶纹' },
  'ssr-phoenix': { name: '凤凰', rarity: 'SSR', atk: 34, hp: 240, speed: 6.0, color: '#ff8f6b', accent: '#ffd166', shape: 'phoenix', engine: 2, desc: '浴火重生的传说战机', trait: 'F-14 式可变后掠翼随节奏开合，双垂尾 + 火焰翼尖，三路火凤凰弹' },
  'ssr-void': { name: '虚空', rarity: 'SSR', atk: 40, hp: 200, speed: 5.8, color: '#b79cff', accent: '#e2d4ff', shape: 'void', engine: 0, desc: '来自深空的神秘机体', trait: 'B-2 飞翼 + F-117 锯齿棱角，无垂尾无尾焰，中央湮灭核心发射高速穿透束' },
  'ur-dragon': { name: '苍龙', rarity: 'UR', atk: 60, hp: 320, speed: 6.5, color: '#ffe38a', accent: '#ff9f43', shape: 'dragon', engine: 2, desc: '传说级东方巨龙战机', trait: '歼-20 式鸭翼 + 大后掠菱形主翼 + 双外倾垂尾，龙鳞纹与龙须，四路龙息弹' },
  'ur-nova': { name: '新星', rarity: 'UR', atk: 68, hp: 280, speed: 6.8, color: '#ff7bc8', accent: '#ffffff', shape: 'nova', engine: 0, desc: '超新星能量的极致机体', trait: '菱形隐身核 + 旋转星环与放射光刺，能量散射五路，弹体自带星芒拖尾' },
  // v3.0 新增四机：每稀有度各一款，形态来源互不重复（12 机 = 每稀有度 3 款）。
  'r-albatross': { name: '信天翁', rarity: 'R', atk: 11, hp: 150, speed: 4.6, color: '#9fd8ff', accent: '#f2fbff', shape: 'albatross', engine: 2, desc: '上单双翼的稳健练习机', trait: '上单双翼层叠 + 支柱与粗短机身，盘旋稳定，弹道上下两排' },
  'sr-peregrine': { name: '游隼', rarity: 'SR', atk: 24, hp: 175, speed: 6.2, color: '#ffb86b', accent: '#fff0d4', shape: 'peregrine', engine: 1, desc: '无尾三角翼的高速截击机', trait: '大三角翼 + 单垂尾，高速俯冲、单点贯穿弹' },
  'ssr-aurora': { name: '曙光', rarity: 'SSR', atk: 38, hp: 255, speed: 6.4, color: '#a8f0ff', accent: '#ffffff', shape: 'aurora', engine: 2, desc: '前掠光翼的高机动战机', trait: '前掠主翼 + 翼根边条，高机动、交叉光刃弹' },
  'ur-blackbird': { name: '黑鸟', rarity: 'UR', atk: 72, hp: 300, speed: 7.4, color: '#8f9bff', accent: '#d8ddff', shape: 'blackbird', engine: 2, desc: '超音速长机身侦察机', trait: '细长机体 + 菱形面积律 + 双大发动机吊舱，极速穿场、残影拖尾、超远射程单束弹' }
});

/**
 * 机甲战机图鉴（由两架不同的满级飞机合成）。
 * fuse —— 融合了哪些战机的形态特点；trait —— 独有的战斗特性（渲染层会读取）。
 */
const MECHS = Object.freeze({
  'mech-aegis': { name: '神盾机甲', rarity: 'MECH', atk: 80, hp: 500, speed: 5.2, color: '#5ce1ff', accent: '#d5f6ff', shape: 'aegis', engine: 2, fuse: '麻雀的圆润护甲 + 暴雪的宽翼', desc: '攻守兼备的合体机甲', trait: '宽肩盾甲与双侧能量盾翼，五路宽扇弹幕；每波开始自动展开一层护盾' },
  'mech-raven': { name: '渡鸦机甲', rarity: 'MECH', atk: 110, hp: 400, speed: 6.2, color: '#c77dff', accent: '#ff8fd0', shape: 'raven', engine: 2, fuse: '猎鹰的锐利后掠翼 + 虚空的隐身棱角', desc: '高速突袭的暗夜机甲', trait: '尖锐燕尾与双翼刃、单红眼，双路高速穿透弹；暴击率额外 +18%，残影随行' },
  'mech-titan': { name: '泰坦机甲', rarity: 'MECH', atk: 130, hp: 600, speed: 4.4, color: '#ffd166', accent: '#ff7b4d', shape: 'titan', engine: 4, fuse: '苍龙的龙首 + 凤凰的火焰翼 + 闪电的双炮', desc: '重火力压制的终极机甲', trait: '双肩重炮 + 龙首胸甲 + 背焰翼，三路巨型弹（伤害与弹体更大），四发推进' },
  // v3.0 新增三台机甲 + 战神（战神不计入 6 台普通机甲配方池）。
  'mech-skyvault': { name: '天穹机甲', rarity: 'MECH', atk: 118, hp: 560, speed: 5.0, color: '#7ce0ff', accent: '#e8ffff', shape: 'skyvault', engine: 4, fuse: '信天翁的双翼承载 + 曙光的前掠光翼', desc: '宽域光刃压制的空中堡垒', trait: '上下双翼 + 前掠光翼展开，宽域光刃弹幕；每层双翼独立散射' },
  'mech-nightblade': { name: '夜刃机甲', rarity: 'MECH', atk: 142, hp: 430, speed: 7.0, color: '#9a7bff', accent: '#ff9ae0', shape: 'nightblade', engine: 2, fuse: '游隼的三角翼俯冲 + 黑鸟的残影极速', desc: '极速残影的暗夜刺客', trait: '三角刃翼 + 极速残影，单点贯穿 + 分身弹；高速时留下三道残像' },
  'mech-thunderhell': { name: '雷狱机甲', rarity: 'MECH', atk: 136, hp: 520, speed: 4.8, color: '#ffe066', accent: '#7ce0ff', shape: 'thunderhell', engine: 4, fuse: '闪电的双尾撑电弧 + 新星的能量环', desc: '环形电弧炮的雷暴核心', trait: '环形电弧炮 + 五路散射，命中附加感电；双尾撑持续放电' },
  'mech-wargod': { name: '战神机甲', rarity: 'MECH', atk: 180, hp: 900, speed: 6.0, color: '#ff7b9c', accent: '#ffe38a', shape: 'wargod', engine: 6, fuse: '六台机甲特性汇聚', desc: '由满级机甲逐次融合的终极战神', trait: '按等级汇聚 6 台机甲全部特性，体型逐级放大，Lv.3 拥有全部机甲之力' }
});

/** 配件图鉴：type 决定加成属性，value 为每级增加值。 */
const PARTS = Object.freeze({
  'chip-power': { name: '攻击芯片', rarity: 'R', type: 'atk', value: 4, desc: '攻击 +4' },
  'armor-plate': { name: '装甲板', rarity: 'R', type: 'hp', value: 30, desc: '生命 +30' },
  'thruster': { name: '推进器', rarity: 'R', type: 'speed', value: 0.4, desc: '速度 +0.4' },
  'chip-power-sr': { name: '强攻芯片', rarity: 'SR', type: 'atk', value: 10, desc: '攻击 +10' },
  'armor-plate-sr': { name: '复合装甲', rarity: 'SR', type: 'hp', value: 80, desc: '生命 +80' },
  'thruster-sr': { name: '离子推进器', rarity: 'SR', type: 'speed', value: 0.9, desc: '速度 +0.9' },
  'chip-power-ssr': { name: '湮灭芯片', rarity: 'SSR', type: 'atk', value: 22, desc: '攻击 +22' },
  'thruster-ur': { name: '曲率引擎', rarity: 'UR', type: 'speed', value: 1.6, desc: '速度 +1.6' }
});

/** 稀有度中文名。 */
const RARITY_LABELS = Object.freeze({ R: 'R', SR: 'SR', SSR: 'SSR', UR: 'UR', MECH: '机甲' });

/**
 * 宝箱定义：
 *  - normal：金币购买，权重 R75 / SR22 / SSR3 / UR0（v3.0 下调 SSR）
 *  - premium：钻石购买，权重 R0 / SR52 / SSR40 / UR8（v3.0 下调 SSR / UR）
 * 概率严格低于旧值（普通 70/25/5/0、高级 0/40/45/15）；无隐藏保底。
 */
const BOXES = Object.freeze({
  normal: {
    name: '普通宝箱', coinCost: 200, diamondCost: 0,
    weights: { R: 75, SR: 22, SSR: 3, UR: 0 },
    partChance: 0.3, coins: [30, 80], diamonds: [0, 3]
  },
  premium: {
    name: '高级宝箱', coinCost: 0, diamondCost: 60,
    weights: { R: 0, SR: 52, SSR: 40, UR: 8 },
    partChance: 0.25, coins: [100, 260], diamonds: [5, 15]
  }
});

/* ───────── v3.0 增量规则表（全部由 view().catalog 下发，渲染层零硬编码） ───────── */

/** 机甲 id 白名单（战神也在内，但不允许作为普通合成 / 熔炼材料）。 */
const MECH_IDS = Object.freeze(new Set(Object.keys(MECHS)));

/** 三档难度：血量倍率由渲染层用，奖励倍率 / 宝箱升档由主进程结算。 */
const DIFFICULTIES = Object.freeze({
  normal: Object.freeze({ label: '普通', hpMul: 1, rewardMul: 1, chestTierBonus: 0 }),
  hard: Object.freeze({ label: '困难', hpMul: 3, rewardMul: 3, chestTierBonus: 1 }),
  hero: Object.freeze({ label: '英雄', hpMul: 15, rewardMul: 15, chestTierBonus: 2 })
});
const DIFFICULTY_IDS = Object.freeze(new Set(Object.keys(DIFFICULTIES)));

/**
 * 机甲配方（无序双机对，两机均需满级 Lv.6）。命中优先，未命中沿用旧稀有度兜底。
 * source 为图鉴「融合来源」文案，由 catalog 下发。
 */
const MECH_RECIPES = Object.freeze([
  Object.freeze({ ids: Object.freeze(['r-sparrow', 'sr-blizzard']), mechId: 'mech-aegis', source: '麻雀的圆润护甲 + 暴雪的宽翼' }),
  Object.freeze({ ids: Object.freeze(['r-falcon', 'ssr-void']), mechId: 'mech-raven', source: '猎鹰的锐利后掠翼 + 虚空的隐身棱角' }),
  Object.freeze({ ids: Object.freeze(['ssr-phoenix', 'ur-dragon']), mechId: 'mech-titan', source: '苍龙的龙首 + 凤凰的火焰翼 + 闪电的双炮' }),
  Object.freeze({ ids: Object.freeze(['r-albatross', 'ssr-aurora']), mechId: 'mech-skyvault', source: '信天翁的双翼承载 + 曙光的前掠光翼' }),
  Object.freeze({ ids: Object.freeze(['sr-peregrine', 'ur-blackbird']), mechId: 'mech-nightblade', source: '游隼的三角翼俯冲 + 黑鸟的残影极速' }),
  Object.freeze({ ids: Object.freeze(['sr-lightning', 'ur-nova']), mechId: 'mech-thunderhell', source: '闪电的双尾撑电弧 + 新星的能量环' })
]);

/** 熔炼产出基数与精炼消耗：产出 = 基数 × (1 + 0.5 × (Lv−1)) 向下取整。 */
const SMELT = Object.freeze({
  base: Object.freeze({
    R: Object.freeze({ stardust: 20, coins: 30 }),
    SR: Object.freeze({ stardust: 50, coins: 60 }),
    SSR: Object.freeze({ stardust: 120, coins: 120 }),
    UR: Object.freeze({ stardust: 300, coins: 250 })
  }),
  levelFactor: 0.5,
  refine: Object.freeze({ stardustPerLevel: 40, coinsPerLevel: 120, maxLevel: 6 })
});

/** 雷霆战机 9 项成就（地牢 17 项由地牢服务单独下发）。 */
const GAME_ACHIEVEMENTS = Object.freeze([
  Object.freeze({ id: 'g-sortie', name: '初上战场', desc: '通关任意难度 1-1', cat: '闯关' }),
  Object.freeze({ id: 'g-boss', name: '星域开拓者', desc: '通关任意难度任一 Boss 关', cat: '闯关' }),
  Object.freeze({ id: 'g-normal', name: '六章归来', desc: '普通难度 60 关全清', cat: '闯关' }),
  Object.freeze({ id: 'g-mech', name: '机甲驾驶员', desc: '曾拥有任一机甲', cat: '收藏' }),
  Object.freeze({ id: 'g-smelt', name: '熔炼工匠', desc: '累计熔炼 50 架飞机', cat: '养成' }),
  Object.freeze({ id: 'g-draw10', name: '十连召唤', desc: '首次完成十连抽', cat: '抽奖' }),
  Object.freeze({ id: 'g-hard', name: '地狱行者', desc: '困难难度 60 关全清', cat: '闯关' }),
  Object.freeze({ id: 'g-wargod', name: '战神降临', desc: '战神机甲满级 Lv.3', cat: '养成' }),
  Object.freeze({ id: 'g-first-player', name: '首通玩家', desc: '普通 + 困难 + 英雄全部 60 关通关（180 关）', cat: '稀有', rare: true })
]);
const GAME_ACHIEVEMENT_IDS = Object.freeze(new Set(GAME_ACHIEVEMENTS.map((a) => a.id)));

/** 未解锁提示（逐字文案，catalog 下发）。 */
const UNLOCK_HINTS = Object.freeze({
  hard: '通关普通难度全部 6 章 60 关后解锁困难',
  hero: '战神机甲升至满级（Lv.3）后解锁英雄',
  wargod: '通关普通难度全部 6 章 60 关后解锁战神机甲合成'
});

/** 离线稀有标注：静态展示，不代表实时全服统计（Q1 已裁决口径）。 */
const ACHIEVEMENT_COPY = Object.freeze({
  rareBadge: '🌟 稀有成就 · 全服约 0.1% 玩家解锁',
  footer: '成就与稀有度标注均为本地展示，不代表实时全服统计'
});

/** 奖池概率弹层文案：由 catalog 下发，渲染层零硬编码。 */
const ODDS_COPY = Object.freeze({
  title: '奖池概率',
  duplicate: '※ 重复战机未满级自动升级、已满级折算 10 钻石',
  note: '展示概率即真实概率，十连无隐藏保底',
  partLabel: '配件概率',
  singleLabel: '单机型概率'
});

/**
 * 通关宝箱（宝箱存放栏）：5 档品质，需要等待真实时间才能开启。
 * unlockSeconds：青铜 60 秒 / 白银 5 分钟 / 黄金 10 分钟 / 钻石 1 小时 / 传奇 3 小时。
 * 品质越高稀有度权重越好、附赠货币越多；compensation 为存放栏满时的折算补偿。
 */
const CHEST_SLOTS = 5;
const CHESTS = Object.freeze({
  bronze: {
    name: '青铜宝箱', icon: '🥉', color: '#d59a6a', unlockSeconds: 60,
    weights: { R: 80, SR: 18, SSR: 2, UR: 0 }, partChance: 0.32,
    coins: [40, 90], diamonds: [0, 2], compensation: { coins: 120, diamonds: 2 }
  },
  silver: {
    name: '白银宝箱', icon: '🥈', color: '#c9d4e3', unlockSeconds: 300,
    weights: { R: 45, SR: 40, SSR: 14, UR: 1 }, partChance: 0.3,
    coins: [90, 180], diamonds: [2, 6], compensation: { coins: 260, diamonds: 5 }
  },
  gold: {
    name: '黄金宝箱', icon: '🥇', color: '#ffd166', unlockSeconds: 600,
    weights: { R: 15, SR: 45, SSR: 33, UR: 7 }, partChance: 0.28,
    coins: [180, 360], diamonds: [5, 12], compensation: { coins: 520, diamonds: 10 }
  },
  diamond: {
    name: '钻石宝箱', icon: '💎', color: '#4de2ff', unlockSeconds: 3600,
    weights: { R: 0, SR: 28, SSR: 50, UR: 22 }, partChance: 0.25,
    coins: [320, 620], diamonds: [12, 25], compensation: { coins: 900, diamonds: 22 }
  },
  legendary: {
    name: '传奇宝箱', icon: '👑', color: '#ff7bc8', unlockSeconds: 10800,
    weights: { R: 0, SR: 8, SSR: 42, UR: 50 }, partChance: 0.2,
    coins: [600, 1200], diamonds: [25, 50], compensation: { coins: 1600, diamonds: 40 }
  }
});
const CHEST_IDS = new Set(Object.keys(CHESTS));

/**
 * 章节剧情：每章开头由「3D 机甲 AI 铁砧」与桌宠角色对话，最终关前有 Boss 简报。
 * 纯静态文案，随存档目录一次性下发（渲染层只读）。
 *
 * v2.0.0：每章统一 10 关（第 10 关为 Boss），战役扩到 6 章 60 关。
 * 下面 LEGACY_CHAPTERS 保留前三章的原始剧情与 Boss 简报文案作为内容来源，
 * buildChapters() 会重新生成关卡数值与编号，再拼接后三章的新剧情。
 */
const LEVELS_PER_CHAPTER = 10;
const CHEST_TIERS = ['bronze', 'silver', 'gold', 'diamond', 'legendary'];

/** 各章 10 个关卡名，最后一关即 Boss。 */
const CHAPTER_NAMES = Object.freeze([
  Object.freeze(['云端巡逻', '峡谷突袭', '雷暴前线', '敌军基地', '高空拦截', '雷达盲区', '云海伏击', '编队瓦解', '旗舰外围', '钢铁指挥官']),
  Object.freeze(['熔岩边缘', '灰烬矿道', '熔炉长廊', '冷却塔群', '熔渣瀑布', '地脉断层', '铸日车间', '核心回廊', '抽取平台', '熔炉主脑']),
  Object.freeze(['裂隙入口', '星门残骸', '无光海域', '收割者前哨', '静默货仓', '引力潮汐', '播种者巢', '眼之回廊', '门枢', '终末之瞳']),
  Object.freeze(['星门崩塌', '残舰坟场', '碎星带', '掠夺者哨站', '静默信标', '黑潮涌动', '残核争夺', '旧战场', '母巢外缘', '葬星者 · 灰烬之冠']),
  Object.freeze(['逆向信号', '基因库', '原型机坟场', '镜像回廊', '协议锁', '记忆存档', '第一次收割', '零点工厂', '造物者之门', '元初 · 归档者']),
  Object.freeze(['门后之门', '时间残响', '未发射的指令', '最初的星核', '指挥官镜像', '终局阵列', '归零协议', '最后一道防线', '无名的信号', '原点 · 寂静之始'])
]);

/** 各章数值基线：关序每前进一关，血量 +0.16、速度 +0.035、金币 +coinStep。 */
const CHAPTER_BASES = Object.freeze([
  Object.freeze({ hp: 1, speed: 1, coins: 80, coinStep: 25, diamonds: 5 }),
  Object.freeze({ hp: 2.2, speed: 1.15, coins: 130, coinStep: 30, diamonds: 6 }),
  Object.freeze({ hp: 3.2, speed: 1.3, coins: 300, coinStep: 42, diamonds: 10 }),
  Object.freeze({ hp: 4.2, speed: 1.42, coins: 420, coinStep: 55, diamonds: 13 }),
  Object.freeze({ hp: 5.2, speed: 1.55, coins: 560, coinStep: 70, diamonds: 16 }),
  Object.freeze({ hp: 6.2, speed: 1.68, coins: 720, coinStep: 88, diamonds: 20 })
]);

/** Boss 简报里的耐久文案：900 × 关卡血量 × (1 + 波次 × 0.12) 的近似值。 */
const BOSS_HP_TEXT = Object.freeze(['约 4,300', '约 6,400', '约 8,200', '约 9,900', '约 11,700', '约 13,500']);

/**
 * 生成某章 10 关（纯静态、冻结），Boss 关有更高奖励与额外波次。
 * @param {number} ci 章节下标
 * @returns {ReadonlyArray<object>} 关卡列表
 */
function makeLevels(ci) {
  const base = CHAPTER_BASES[ci];
  const names = CHAPTER_NAMES[ci];
  const chapterNo = ci + 1;
  return Object.freeze(names.map((name, i) => {
    const seq = i + 1;
    const boss = seq === LEVELS_PER_CHAPTER;
    return Object.freeze({
      id: `${chapterNo}-${seq}`,
      name,
      waves: 3 + Math.min(5, Math.floor((seq - 1) / 2)) + (boss ? 1 : 0),
      hp: Number((base.hp + (seq - 1) * 0.16).toFixed(2)),
      speed: Number((base.speed + (seq - 1) * 0.035).toFixed(2)),
      boss,
      coins: Math.round((base.coins + (seq - 1) * base.coinStep) * (boss ? 1.6 : 1)),
      diamonds: base.diamonds + Math.floor((seq - 1) / 2) * (ci + 1) + (boss ? 10 : 0)
    });
  }));
}

/**
 * 后三章新剧情：星门崩塌后的余烬残部 → 母舰里的归档者 → 一切回放的原点。
 * 与前三章「信号 → 星核 → 星门」一脉相承，每章开场对话 + 最终 Boss 简报。
 */
const EXTRA_CHAPTERS = Object.freeze([
  Object.freeze({
    id: 'ch4', name: '第四章 · 余烬星域', subtitle: '余烬星域',
    intro: Object.freeze([
      Object.freeze({ who: 'robot', text: '眼闭上了，星门却没有关——它在崩塌。指挥官，门框碎成了几十万块，整片余烬星域都飘着收割舰队的残部。' }),
      Object.freeze({ who: 'pet', text: '残部？主舰都没了，它们还打？' }),
      Object.freeze({ who: 'robot', text: '不是打，是抢。它们失去了归档坐标，正疯狂搜刮这颗星球剩下的星核碎片，想凑够能量再开一次门。' }),
      Object.freeze({ who: 'pet', text: '那就让它们一块都拿不走。' }),
      Object.freeze({ who: 'robot', text: '还有个更麻烦的发现：最初那道「信号」的源点不在门那边，而在我们脚下——地核里藏着一枚备份星核。' }),
      Object.freeze({ who: 'pet', text: '所以它们从头到尾找的都是这个。先把残部清干净，再去问问那枚核是谁放的。' })
    ]),
    boss: Object.freeze({
      levelId: '4-10',
      name: '葬星者 · 灰烬之冠',
      icon: '👑',
      title: '第四章最终关 · 碎星王座',
      hp: '约 9,900',
      traits: Object.freeze(['余烬护体：外圈碎星带未击碎时，子弹伤害衰减 25%', '崩塌：每损失 20% 血量震落一轮碎星，落点有 1 秒预警', '贪婪：血量低于 40% 后会吸附场上掉落道具，抢到即回血']),
      skills: Object.freeze([
        Object.freeze({ name: '碎星雨', desc: '沿画面上方抛洒十余块碎星，落点提前亮起暗红光圈。' }),
        Object.freeze({ name: '王座冲撞', desc: '收拢碎星带后向前压上，撞机伤害是普通子弹的 3 倍。' }),
        Object.freeze({ name: '余烬回响', desc: '半血后每 9 秒复刻一次上一轮弹幕，弹速略快。' })
      ]),
      tips: Object.freeze([
        '碎星雨只打固定光圈，看到红圈提前横移，别站在原地硬扛。',
        '它收拢碎星带就是要冲撞，这时候往侧后方拉开一整屏。',
        '低血量会抢道具，治疗和护盾看到就立刻吃掉，别留在场上。',
        '把超频留给它半血后的第一波回响，用散射快速打穿余烬护体。'
      ]),
      dialogue: Object.freeze([
        Object.freeze({ who: 'boss', text: '门碎了，坐标丢了……那就把这颗星球剩下的，全拆成燃料。' }),
        Object.freeze({ who: 'pet', text: '你的燃料，是别人活着的家。' }),
        Object.freeze({ who: 'robot', text: '指挥官，它的碎星带只在冲撞前收拢——那两秒是唯一的破防窗口。' }),
        Object.freeze({ who: 'boss', text: '一枚备份星核，够我再把门撬开一次。' }),
        Object.freeze({ who: 'pet', text: '你连门框都拼不回去了。' }),
        Object.freeze({ who: 'robot', text: '碎星带能量正在下降，可以开始输出了。' })
      ])
    })
  }),
  Object.freeze({
    id: 'ch5', name: '第五章 · 造物者回廊', subtitle: '造物者回廊',
    intro: Object.freeze([
      Object.freeze({ who: 'robot', text: '指挥官，我们追进了母舰内部。这里没有武器，没有士兵，只有一排排看不到头的柜子。' }),
      Object.freeze({ who: 'pet', text: '柜子里装的是什么？' }),
      Object.freeze({ who: 'robot', text: '文明。每一格都是一整个星球的完整记录——语言、城市、名字，连……连桌宠的养成日志都在里面。' }),
      Object.freeze({ who: 'pet', text: '……我的日志？它们连这个都归档？' }),
      Object.freeze({ who: 'robot', text: '收割者只是搬运工。真正下令的是「归档者」：它要的不是星核，是把一切写进档案之后，抹掉原本。' }),
      Object.freeze({ who: 'pet', text: '那我偏要让它写不完。带我去最里面。' })
    ]),
    boss: Object.freeze({
      levelId: '5-10',
      name: '元初 · 归档者',
      icon: '📜',
      title: '第五章最终关 · 记忆中枢',
      hp: '约 11,700',
      traits: Object.freeze(['只读协议：每 10 秒冻结全场 1.5 秒，冻结期间玩家无法移动', '索引：按玩家最近 3 秒的移动轨迹投放回溯弹', '覆写：血量首次跌破 30% 时回写一次，恢复 12% 最大生命']),
      skills: Object.freeze([
        Object.freeze({ name: '索引光束', desc: '三条光束按玩家上一秒的位置依次扫过，有淡蓝色预描线。' }),
        Object.freeze({ name: '冻结指令', desc: '全场静止 1.5 秒，期间敌弹不推进但玩家也无法走位。' }),
        Object.freeze({ name: '覆写回档', desc: '跌破 30% 时回写一次血量，并清空场上所有子弹。' })
      ]),
      tips: Object.freeze([
        '回溯弹打的是「你刚刚走过的位置」，保持单向匀速移动就能全部甩开。',
        '冻结前屏幕会泛蓝，提前挪到安全侧，别在冻结瞬间卡在弹幕中间。',
        '30% 那次回写会清屏，别在回写前一刻把超频和护盾全交掉。',
        '它冻不住掉落道具，冻结前吃一个护盾能白赚一整轮输出时间。'
      ]),
      dialogue: Object.freeze([
        Object.freeze({ who: 'boss', text: '样本编号已登记。请保持静止，归档需要三秒。' }),
        Object.freeze({ who: 'pet', text: '我不是样本，我是来把柜子砸了的。' }),
        Object.freeze({ who: 'robot', text: '指挥官，它的索引只认「上一秒的位置」——别来回折返，一直往一个方向走。' }),
        Object.freeze({ who: 'boss', text: '已归档的文明有六万四千个，没有一个是自己走出来的。' }),
        Object.freeze({ who: 'pet', text: '那今天开一个先例。' }),
        Object.freeze({ who: 'robot', text: '记忆中枢的写入灯灭了，指挥官，它写不完了。' })
      ])
    })
  }),
  Object.freeze({
    id: 'ch6', name: '第六章 · 原点', subtitle: '原点',
    intro: Object.freeze([
      Object.freeze({ who: 'robot', text: '归档者停了。指挥官……它最后下发的那条指令，签名是你。' }),
      Object.freeze({ who: 'pet', text: '我的签名？' }),
      Object.freeze({ who: 'robot', text: '不是现在的你。时间戳在未来，编号比我们早了整整七轮。这颗星球、这场战争、连我，都被回放过六次。' }),
      Object.freeze({ who: 'pet', text: '所以前六次，我没能走到这里。' }),
      Object.freeze({ who: 'robot', text: '前六次，你都在最后一关把门关上了，然后一切重置。这次不一样——我们把「原点」带到了门前。' }),
      Object.freeze({ who: 'pet', text: '那就别再回放了。让它停下来，让这颗星球自己往下活。' })
    ]),
    boss: Object.freeze({
      levelId: '6-10',
      name: '原点 · 寂静之始',
      icon: '◈',
      title: '第六章最终关 · 零号协议',
      hp: '约 13,500',
      traits: Object.freeze(['回放：每损失 25% 血量复刻一次前六轮用过的弹幕组合', '静默：周期性关闭玩家自动射击 1 秒，这期间只能靠走位', '零号：血量低于 15% 后进入终局，全屏只剩一条缓慢移动的安全缝']),
      skills: Object.freeze([
        Object.freeze({ name: '六轮回放', desc: '依次放出前六轮的招牌弹幕，每轮间隔 1.2 秒，节奏由慢到快。' }),
        Object.freeze({ name: '静默场', desc: '机体周围展开白色静默环，环内玩家子弹全部失效 1 秒。' }),
        Object.freeze({ name: '归零协议', desc: '15% 以下全屏弹幕，安全缝每 3 秒换一次方向。' })
      ]),
      tips: Object.freeze([
        '回放是固定顺序，前两轮最松，趁这时候把血量压到 75% 以下再收着打。',
        '静默环亮起就别贪输出，专心横向拉开，环消失再火力全开。',
        '护盾和超频都留到 15% 的归零协议，安全缝每 3 秒换向，跟着缝走。',
        '第六轮回放会清空掉落，看到道具先吃，别等它刷完。'
      ]),
      dialogue: Object.freeze([
        Object.freeze({ who: 'boss', text: '第七次。你比前六次多走了十一步。' }),
        Object.freeze({ who: 'pet', text: '那这十一步，够不够把门关上？' }),
        Object.freeze({ who: 'robot', text: '指挥官，协议一旦归零，所有回放都会停——包括我。' }),
        Object.freeze({ who: 'pet', text: '你不会停。你会跟着这颗星球，一起往下活。' }),
        Object.freeze({ who: 'boss', text: '关闭原点，意味着再没有下一次重来的机会。' }),
        Object.freeze({ who: 'pet', text: '我本来就没打算重来。' }),
        Object.freeze({ who: 'robot', text: '全舰听令：把所有火力，交给指挥官。' })
      ])
    })
  })
]);

/** 把前三章的原始文案重新编号成 10 关，再拼上后三章新剧情。 */
function buildChapters(legacy) {
  const defs = legacy.map((ch, i) => ({
    id: ch.id,
    name: ch.name,
    subtitle: ch.subtitle,
    intro: ch.story.intro.map((line) => ({
      who: line.who,
      text: line.text.replace('五处战场', `${LEVELS_PER_CHAPTER} 处战场`)
    })),
    boss: Object.assign({}, ch.story.boss, {
      levelId: `${i + 1}-${LEVELS_PER_CHAPTER}`,
      hp: BOSS_HP_TEXT[i]
    })
  })).concat(EXTRA_CHAPTERS.map((ch) => ({
    id: ch.id, name: ch.name, subtitle: ch.subtitle,
    intro: ch.intro.map((line) => ({ who: line.who, text: line.text })),
    boss: Object.assign({}, ch.boss)
  })));
  return Object.freeze(defs.map((def, ci) => Object.freeze({
    id: def.id, name: def.name, subtitle: def.subtitle,
    levels: makeLevels(ci),
    story: Object.freeze({
      robot: '铁砧',
      intro: Object.freeze(def.intro.map((line) => Object.freeze(line))),
      boss: Object.freeze(def.boss)
    })
  })));
}

const LEGACY_CHAPTERS = Object.freeze([
  Object.freeze({
    id: 'ch1', name: '第一章 · 云层防线', subtitle: '云层防线',
    levels: Object.freeze([
      Object.freeze({ id: '1-1', name: '云端巡逻', waves: 3, hp: 1, speed: 1, boss: false, coins: 80, diamonds: 5 }),
      Object.freeze({ id: '1-2', name: '峡谷突袭', waves: 4, hp: 1.2, speed: 1.1, boss: false, coins: 110, diamonds: 8 }),
      Object.freeze({ id: '1-3', name: '雷暴前线', waves: 5, hp: 1.5, speed: 1.2, boss: false, coins: 150, diamonds: 5 }),
      Object.freeze({ id: '1-4', name: '敌军基地', waves: 5, hp: 1.8, speed: 1.3, boss: false, coins: 200, diamonds: 8 }),
      Object.freeze({ id: '1-5', name: '钢铁指挥官', waves: 6, hp: 2.2, speed: 1.35, boss: true, coins: 320, diamonds: 15 })
    ]),
    story: Object.freeze({
      robot: '铁砧',
      intro: Object.freeze([
        Object.freeze({ who: 'robot', text: '指挥官，机甲整备完毕。三分钟前，云层防线被一支不明舰队撕开了一道口子——它们正贴着城市低空盘旋。' }),
        Object.freeze({ who: 'pet', text: '盘旋？不轰炸，也不撤离，它们在等什么？' }),
        Object.freeze({ who: 'robot', text: '在等一个信号。我的长程雷达扫不到任何指挥频段，说明发信号的东西还没到。' }),
        Object.freeze({ who: 'pet', text: '那就在它到之前，把这条口子重新缝上。' }),
        Object.freeze({ who: 'robot', text: '遵命。五处战场，最后一处是钢铁指挥官的旗舰。打穿它，才能知道它们到底在找什么。' })
      ]),
      boss: Object.freeze({
        levelId: '1-5',
        name: '钢铁指挥官 · 泰坦-01',
        icon: '🛡',
        title: '第一章最终关 · 旗舰守卫',
        hp: '约 3,400',
        traits: Object.freeze(['重装甲：单发子弹伤害被大幅抵消，靠持续输出耗血', '巡移：只在画面上半区左右移动，不会追到下方', '狂化：血量低于 50% 后弹幕频率提升约 40%']),
        skills: Object.freeze([
          Object.freeze({ name: '扇形弹幕', desc: '一次射出 5 发扇形弹，覆盖正面 60° 范围，有明显预兆。' }),
          Object.freeze({ name: '重甲冲撞', desc: '机体短暂停顿后向前压上，撞机伤害是普通子弹的 3 倍。' }),
          Object.freeze({ name: '残血狂化', desc: '半血后进入狂化，弹幕间隔缩短，但移动速度不变。' })
        ]),
        tips: Object.freeze([
          '贴着画面中线输出最安全：它只会左右巡移，打不到正下方太远的位置。',
          '看到 5 发扇形弹的预兆就横向拉开半屏，弹幕散开后回到中线。',
          '半血后会狂化，先把护盾留到这一刻，不要提前耗光。',
          '不要贴脸贪输出——撞机伤害是子弹的 3 倍，一次就掉两成血。'
        ]),
        dialogue: Object.freeze([
          Object.freeze({ who: 'boss', text: '一架小型机体？也配闯到旗舰面前。' }),
          Object.freeze({ who: 'pet', text: '配不配，试过才知道。' }),
          Object.freeze({ who: 'robot', text: '指挥官，它的护盾每 2.4 秒循环一次，护盾落下的瞬间火力最猛——请以闪避为主。' }),
          Object.freeze({ who: 'boss', text: '你们连我为什么来都不知道，就急着送死。' }),
          Object.freeze({ who: 'pet', text: '打完你就说了。' })
        ])
      })
    })
  }),
  Object.freeze({
    id: 'ch2', name: '第二章 · 熔岩裂谷', subtitle: '熔岩裂谷',
    levels: Object.freeze([
      Object.freeze({ id: '2-1', name: '熔岩边缘', waves: 3, hp: 2.2, speed: 1.15, boss: false, coins: 130, diamonds: 6 }),
      Object.freeze({ id: '2-2', name: '灰烬矿道', waves: 4, hp: 2.4, speed: 1.2, boss: false, coins: 170, diamonds: 9 }),
      Object.freeze({ id: '2-3', name: '熔炉长廊', waves: 5, hp: 2.6, speed: 1.25, boss: false, coins: 220, diamonds: 8 }),
      Object.freeze({ id: '2-4', name: '冷却塔群', waves: 6, hp: 2.8, speed: 1.3, boss: false, coins: 280, diamonds: 10 }),
      Object.freeze({ id: '2-5', name: '熔核母舰', waves: 6, hp: 3, speed: 1.35, boss: true, coins: 420, diamonds: 18 })
    ]),
    story: Object.freeze({
      robot: '铁砧',
      intro: Object.freeze([
        Object.freeze({ who: 'robot', text: '指挥官，旗舰的黑匣子解出来了。那道撕开云层的信号不是求救，是一串坐标——指向地壳下方三公里的一条熔岩裂谷。' }),
        Object.freeze({ who: 'pet', text: '地底下？它们跑到地底做什么？' }),
        Object.freeze({ who: 'robot', text: '取「星核」。这颗星球所有的能量都压在那枚核里。它们想把星核抽出来，塞进一台星门。' }),
        Object.freeze({ who: 'pet', text: '星门开了会怎样？' }),
        Object.freeze({ who: 'robot', text: '会有更多舰队从门那边过来。我们只有一条路：沿裂谷打下去，在抽取完成之前把熔炉主脑砸掉。' })
      ]),
      boss: Object.freeze({
        levelId: '2-5',
        name: '熔炉主脑 · 铸日-07',
        icon: '🔥',
        title: '第二章最终关 · 熔核母舰',
        hp: '约 4,600',
        traits: Object.freeze(['熔壳：外层熔渣未碎时，子弹伤害衰减 20%', '过热：每 8 秒进入 2 秒过热，防御下降 30%，是唯一的高效输出窗口', '引力锚：周期性向下牵引，玩家移动会被拖慢约三成']),
        skills: Object.freeze([
          Object.freeze({ name: '熔岩喷柱', desc: '从画面底部升起数道火柱，落点有 1 秒预兆光圈。' }),
          Object.freeze({ name: '炉心过载', desc: '以自身为圆心炸开两圈环形弹幕，第二圈留有固定缺口。' }),
          Object.freeze({ name: '铸日之锤', desc: '短暂蓄力后砸下巨型火球，命中直接扣掉三成血。' })
        ]),
        tips: Object.freeze([
          '火柱只打固定落点，看到地面光圈就横移两步，不要原地硬扛。',
          '环形弹幕第二圈一定有缺口，绕到缺口处比乱闪更省血。',
          '过热那 2 秒是打穿熔壳的窗口，超频道具留到这时候再吃。',
          '引力锚生效时别贴边，被拖到角落就躲不开火柱了。'
        ]),
        dialogue: Object.freeze([
          Object.freeze({ who: 'boss', text: '你们追到炉心来了。可惜，星核已经抽到七成。' }),
          Object.freeze({ who: 'pet', text: '七成也够我把它砸回去。' }),
          Object.freeze({ who: 'robot', text: '指挥官，它的熔壳只在过热时失效——请把爆发留给那两秒。' }),
          Object.freeze({ who: 'boss', text: '这颗星球的血，会点亮我的星门。' }),
          Object.freeze({ who: 'pet', text: '那你先问过我的子弹。' })
        ])
      })
    })
  }),
  Object.freeze({
    id: 'ch3', name: '第三章 · 星门之后', subtitle: '星门之后',
    levels: Object.freeze([
      Object.freeze({ id: '3-1', name: '裂隙入口', waves: 4, hp: 3.2, speed: 1.3, boss: false, coins: 300, diamonds: 10 }),
      Object.freeze({ id: '3-2', name: '星门残骸', waves: 5, hp: 3.5, speed: 1.35, boss: false, coins: 360, diamonds: 12 }),
      Object.freeze({ id: '3-3', name: '无光海域', waves: 6, hp: 3.8, speed: 1.4, boss: false, coins: 430, diamonds: 12 }),
      Object.freeze({ id: '3-4', name: '收割者前哨', waves: 6, hp: 4, speed: 1.45, boss: false, coins: 500, diamonds: 15 }),
      Object.freeze({ id: '3-5', name: '终末之瞳', waves: 7, hp: 4.2, speed: 1.5, boss: true, coins: 680, diamonds: 25 })
    ]),
    story: Object.freeze({
      robot: '铁砧',
      intro: Object.freeze([
        Object.freeze({ who: 'robot', text: '……星门还是开了。指挥官，门那边没有舰队，只有一艘船。' }),
        Object.freeze({ who: 'pet', text: '一艘？' }),
        Object.freeze({ who: 'robot', text: '它比这颗星球还大。扫描显示它没有武器舱，只有一排排货仓——它们不是来打仗的，是来收成的。' }),
        Object.freeze({ who: 'pet', text: '把星球当庄稼收。' }),
        Object.freeze({ who: 'robot', text: '门正在合拢，我们只有一次机会：穿过去，打掉它的「眼」。那只眼一闭，整支收割舰队就找不到这里。' })
      ]),
      boss: Object.freeze({
        levelId: '3-5',
        name: '收割者 · 终末之瞳',
        icon: '👁',
        title: '第三章最终关 · 星门彼端',
        hp: '约 7,000',
        traits: Object.freeze(['凝视：视线扫过的位置会落下光柱，扫射方向有 1 秒预警', '相位：每损失 25% 血量折跃一次，短暂无敌并清空全场弹幕', '终末协议：血量低于 30% 后进入全屏弹幕，直到结束']),
        skills: Object.freeze([
          Object.freeze({ name: '审判光柱', desc: '三道追踪光柱依次落下，落点跟随玩家上一秒的位置。' }),
          Object.freeze({ name: '相位折跃', desc: '瞬移到画面另一侧，同时释放一圈扩散弹，折跃期间无敌。' }),
          Object.freeze({ name: '终末协议', desc: '血量 30% 以下全屏弹幕，只留一条缓慢移动的安全缝。' })
        ]),
        tips: Object.freeze([
          '光柱追的是「你上一秒的位置」，保持匀速移动就能让它全部落空。',
          '它折跃时无敌，别浪费超频，等它现身再吃。',
          '护盾道具留到 30% 以下：终末协议期间硬吃一发不会死。',
          '安全缝每 4 秒换一次方向，跟着缝走，别贪输出。'
        ]),
        dialogue: Object.freeze([
          Object.freeze({ who: 'boss', text: '一颗小小的星球，也值得你们追到这里。' }),
          Object.freeze({ who: 'pet', text: '不是值不值得，是我们的家。' }),
          Object.freeze({ who: 'robot', text: '指挥官，它的相位折跃会清空弹幕——那是唯一的呼吸窗口。' }),
          Object.freeze({ who: 'boss', text: '收成结束，门就会关上。你们只是谷仓里的一点杂音。' }),
          Object.freeze({ who: 'pet', text: '那就让这点杂音，把你的眼戳瞎。' }),
          Object.freeze({ who: 'robot', text: '全舰听令：把所有火力，交给指挥官。' })
        ])
      })
    })
  })
]);

/** 正式章节表：6 章 × 10 关 = 60 关，UI / 白名单 / 宝箱映射全部由它推导。 */
const CHAPTERS = buildChapters(LEGACY_CHAPTERS);

/**
 * 主线任务：顺序推进，前一个领奖后才算「当前」；进度按累计计数判定。
 * rewards: {coins, diamonds, exp, part, chest}
 */
const MAIN_QUESTS = Object.freeze([
  Object.freeze({ id: 'main-1', title: '首次出击', desc: '通关任意一关', type: 'levelClear', count: 1, rewards: { coins: 100, exp: 60 } }),
  Object.freeze({ id: 'main-2', title: '云层清扫', desc: '累计通关 3 关', type: 'levelClear', count: 3, rewards: { coins: 200, exp: 120 } }),
  Object.freeze({ id: 'main-3', title: '机体强化', desc: '升级 1 次战机或配件', type: 'upgrade', count: 1, rewards: { diamonds: 8, exp: 80 } }),
  Object.freeze({ id: 'main-4', title: '补给开箱', desc: '开启 1 个宝箱', type: 'chestOpen', count: 1, rewards: { coins: 150, exp: 60 } }),
  Object.freeze({ id: 'main-5', title: '百机斩', desc: '累计击落 100 架敌机', type: 'kills', count: 100, rewards: { coins: 300, diamonds: 5, exp: 150 } }),
  Object.freeze({ id: 'main-6', title: '击穿防线', desc: '通关第一章最终关 1-10', type: 'chapterClear', count: 1, rewards: { diamonds: 20, exp: 300, chest: 'gold' } }),
  Object.freeze({ id: 'main-7', title: '无尽试炼', desc: '无尽模式抵达第 5 波', type: 'endlessWave', count: 5, rewards: { coins: 400, diamonds: 10, exp: 200 } }),
  Object.freeze({ id: 'main-8', title: '副本常客', desc: '完成 3 次每日副本', type: 'dungeon', count: 3, rewards: { diamonds: 15, exp: 250 } }),
  Object.freeze({ id: 'main-9', title: '改装大师', desc: '累计升级 3 次战机或配件', type: 'upgrade', count: 3, rewards: { coins: 500, diamonds: 20, exp: 400 } }),
  Object.freeze({ id: 'main-10', title: '熔岩尽头', desc: '通关第二章最终关 2-10', type: 'chapterClear', count: 2, rewards: { coins: 600, diamonds: 20, exp: 400, chest: 'gold' } }),
  Object.freeze({ id: 'main-11', title: '星门彼端', desc: '通关第三章最终关 3-10', type: 'chapterClear', count: 3, rewards: { coins: 900, diamonds: 30, exp: 600, chest: 'legendary' } }),
  Object.freeze({ id: 'main-12', title: '改装宗师', desc: '累计升级 6 次战机或配件', type: 'upgrade', count: 6, rewards: { coins: 800, diamonds: 25, exp: 600 } }),
  Object.freeze({ id: 'main-13', title: '余烬清剿', desc: '通关第四章最终关 4-10', type: 'chapterClear', count: 4, rewards: { coins: 1200, diamonds: 35, exp: 800, chest: 'legendary' } }),
  Object.freeze({ id: 'main-14', title: '写不完的档案', desc: '通关第五章最终关 5-10', type: 'chapterClear', count: 5, rewards: { coins: 1600, diamonds: 45, exp: 1000, chest: 'legendary' } }),
  Object.freeze({ id: 'main-15', title: '原点协议', desc: '通关第六章最终关 6-10', type: 'chapterClear', count: 6, rewards: { coins: 2400, diamonds: 60, exp: 1400, chest: 'legendary' } }),
  Object.freeze({ id: 'main-16', title: '千机斩', desc: '累计击落 1000 架敌机', type: 'kills', count: 1000, rewards: { coins: 1500, diamonds: 40, exp: 900 } }),
  Object.freeze({ id: 'main-17', title: '无尽深渊', desc: '无尽模式抵达第 12 波', type: 'endlessWave', count: 12, rewards: { coins: 1800, diamonds: 50, exp: 1100 } }),
  Object.freeze({ id: 'main-18', title: '终极改装', desc: '累计升级 10 次战机或配件', type: 'upgrade', count: 10, rewards: { coins: 2000, diamonds: 55, exp: 1300, chest: 'legendary' } })
]);

/** 日常任务：本地日期跨天自动重置。 */
const DAILY_QUESTS = Object.freeze([
  Object.freeze({ id: 'daily-clear', title: '日常出击', desc: '通关 2 次关卡', type: 'levelClear', count: 2, rewards: { coins: 120, exp: 40 } }),
  Object.freeze({ id: 'daily-kill', title: '清空航道', desc: '击落 50 架敌机', type: 'kills', count: 50, rewards: { coins: 100, exp: 30 } }),
  Object.freeze({ id: 'daily-chest', title: '开箱时刻', desc: '开启 1 个宝箱', type: 'chestOpen', count: 1, rewards: { coins: 80, exp: 30 } }),
  Object.freeze({ id: 'daily-dungeon', title: '副本巡礼', desc: '完成 1 次每日副本', type: 'dungeon', count: 1, rewards: { diamonds: 5, exp: 40 } }),
  Object.freeze({ id: 'daily-endless', title: '无尽一游', desc: '无尽模式抵达第 3 波', type: 'endlessWave', count: 3, rewards: { coins: 150, exp: 50 } })
]);

/** 无尽模式：波次无限，按抵达波次结算。 */
const ENDLESS = Object.freeze({ name: '无尽模式', icon: '♾', rewardPerWave: 25, baseCoins: 60, baseExp: 40, expPerWave: 15 });

/**
 * 每日副本：每天固定次数，按战果结算。
 * reward 为区间基数，实际 = base * (0.6 + 0.4 * 表现系数)。
 */
const DUNGEONS = Object.freeze({
  gold: Object.freeze({
    id: 'gold', name: '金币副本', icon: '◈', color: '#ffd166', attempts: 2,
    desc: '补给舱满载金币，四波护航机后开仓。', waves: 4, hp: 0.75, speed: 1,
    reward: { coins: 420, label: '金币' }
  }),
  exp: Object.freeze({
    id: 'exp', name: '经验副本', icon: '🧪', color: '#4de2ff', attempts: 2,
    desc: '模拟舱对抗训练，稳定产出改装经验。', waves: 4, hp: 0.9, speed: 1.05,
    reward: { exp: 150, label: '改装经验' }
  }),
  diamond: Object.freeze({
    id: 'diamond', name: '钻石副本', icon: '◆', color: '#c77dff', attempts: 1,
    desc: '高危矿区，五波精英机，产出钻石。', waves: 5, hp: 1.15, speed: 1.1,
    reward: { diamonds: 14, label: '钻石' }
  })
});

/** 改装规则：升战机 / 配件都要改装经验 + 金币。 */
const UPGRADE = Object.freeze({
  plane: Object.freeze({ expBase: 60, coinBase: 120, maxLevel: PLANE_MAX_LEVEL, mechMaxLevel: MECH_MAX_LEVEL }),
  part: Object.freeze({ expBase: 50, coinBase: 100, maxLevel: 5 })
});

/** 钻石特殊用途：加速宝箱、购买副本额外次数。 */
const DIAMOND = Object.freeze({
  chestPerMinute: 1,          // 加速 1 分钟 1 钻（向上取整，最少 1）
  dungeonAttemptCost: 10      // 购买 1 次副本额外挑战
});


/**
 * 首通关卡 → 宝箱品质：每 2 关升一档（青铜 → 白银 → 黄金 → 钻石 → 传奇），
 * 章节每推进 2 章整体再抬一档。全部由章节表推导，60 关不漏项。
 */
const LEVEL_CHESTS = Object.freeze(Object.fromEntries(
  CHAPTERS.flatMap((ch, ci) => ch.levels.map((lv, li) => [
    lv.id,
    CHEST_TIERS[Math.min(CHEST_TIERS.length - 1, Math.floor(li / 2) + Math.floor(ci / 2))]
  ]))
));

/** 全部关卡 id 的白名单集合。 */
const LEVEL_IDS = new Set(CHAPTERS.flatMap((ch) => ch.levels.map((lv) => lv.id)));
/** 全部飞机 id（含机甲）。 */
const ALL_PLANE_IDS = new Set(Object.keys(PLANES).concat(Object.keys(MECHS)));
/** 全部配件 id。 */
const PART_IDS = new Set(Object.keys(PARTS));
/** 任务 / 副本白名单。 */
const MAIN_QUEST_IDS = new Set(MAIN_QUESTS.map((q) => q.id));
const DAILY_QUEST_IDS = new Set(DAILY_QUESTS.map((q) => q.id));
const DUNGEON_IDS = new Set(Object.keys(DUNGEONS));
const CHAPTER_IDS = new Set(CHAPTERS.map((ch) => ch.id));
const BOSS_LEVEL_IDS = new Set(CHAPTERS.filter((ch) => ch.story && ch.story.boss).map((ch) => ch.story.boss.levelId));
/** 任务可统计的事件类型（渲染层与主进程共用同一套 key）。 */
const QUEST_TYPES = new Set(['levelClear', 'chapterClear', 'kills', 'upgrade', 'chestOpen', 'endlessWave', 'dungeon']);

/** 可注入随机源（便于单测确定性验证）。 */
function defaultRandom() { return Math.random(); }

/**
 * 把等待毫秒格式化成中文时长（用于「还需 x 才能开启」提示）。
 * @param {number} ms 剩余毫秒
 * @returns {string} 时长文案
 */
function formatWait(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h) return `${h} 小时 ${m} 分`;
  if (m) return `${m} 分 ${s} 秒`;
  return `${s} 秒`;
}

/**
 * 创建游戏存档服务。
 * @param {{dir?: string, random?: function, now?: function}} [options] 目录 / 随机源 / 时钟注入
 * @returns {object} GameProgressService
 */
function createGameProgressService(options = {}) {
  const dir = typeof options.dir === 'string' && options.dir.trim()
    ? path.resolve(options.dir)
    : path.join(os.tmpdir(), 'buddy-desktop-pet', 'game');
  const filePath = path.join(dir, 'save.json');
  const random = typeof options.random === 'function' ? options.random : defaultRandom;
  const now = typeof options.now === 'function' ? options.now : () => Date.now();

  /**
   * 本地日期 key（YYYY-MM-DD）：日常任务与副本按本地自然日重置，不用 UTC 以免跨时区错位。
   * @returns {string} 日期 key
   */
  function todayKey() {
    const d = new Date(now());
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${d.getFullYear()}-${m}-${day}`;
  }

  function freshSave() {
    return {
      version: SAVE_VERSION,
      coins: 500,
      diamonds: 20,
      planes: [{ uid: 'plane-1', id: 'r-falcon', level: 1, parts: [] }],
      parts: { 'chip-power': 1 },
      selectedUid: 'plane-1',
      // v3.0：levelsByDifficulty 为权威，levels 仅作 normal 兼容镜像。
      levelsByDifficulty: { normal: {}, hard: {}, hero: {} },
      levels: {},
      stardust: 0,
      stats: { kills: 0, boxesOpened: 0, wins: 0, smelted: 0, draw10: 0 },
      wargod: { level: 0, fused: [] },
      achievements: {},
      achievedAt: {},
      unlocks: { hard: false, hero: false },
      questMarks: { normal: {}, hard: {}, hero: {} },
      chests: [],
      upgradeExp: 120,
      partLevels: {},
      codex: ['r-falcon'],
      quests: { main: { progress: {}, claimed: [] }, daily: { date: todayKey(), progress: {}, claimed: [] } },
      endless: { bestWave: 0, bestScore: 0, runs: 0 },
      dungeons: { date: todayKey(), used: {}, bought: {} },
      story: { chapters: [], bosses: [] },
      nextUid: 2,
      nextChestId: 1
    };
  }

  /** @returns {void} 确保目录存在 */
  function ensureDir() { fs.mkdirSync(dir, { recursive: true }); }

  /** 资产 id 白名单。 @param {unknown} id @returns {boolean} */
  function isPlaneId(id) { return typeof id === 'string' && ALL_PLANE_IDS.has(id); }
  function isPartId(id) { return typeof id === 'string' && PART_IDS.has(id); }

  /**
   * 归一化飞机实例。
   * @param {unknown} raw 原始数据
   * @returns {object|null} 合法实例，否则 null
   */
  function normalizePlane(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    if (typeof raw.uid !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(raw.uid)) return null;
    if (!isPlaneId(raw.id)) return null;
    const isMech = Object.prototype.hasOwnProperty.call(MECHS, raw.id);
    const level = Number(raw.level);
    if (!Number.isInteger(level) || level < 1 || level > (isMech ? MECH_MAX_LEVEL : PLANE_MAX_LEVEL)) return null;
    const parts = [];
    if (Array.isArray(raw.parts)) {
      // 先按白名单过滤再去重截槽，避免非法 id 占位导致有效配件被误删。
      for (const id of raw.parts) {
        if (!isPartId(id) || parts.includes(id)) continue;
        parts.push(id);
        if (parts.length >= PART_SLOTS) break;
      }
    }
    return { uid: raw.uid, id: raw.id, level, parts };
  }

  /**
   * 归一化存放栏宝箱：id / 类型 / 时间戳全部白名单校验，坏条目直接丢弃。
   * @param {unknown} raw 原始条目
   * @returns {object|null} 合法宝箱或 null
   */
  function normalizeChest(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    if (typeof raw.id !== 'string' || !/^chest-[A-Za-z0-9_-]{1,30}$/.test(raw.id)) return null;
    if (!CHEST_IDS.has(raw.type)) return null;
    const createdAt = Number(raw.createdAt);
    const readyAt = Number(raw.readyAt);
    // 允许 readyAt === createdAt：钻石加速会把倒计时直接拉到当前时刻。
    if (!Number.isFinite(createdAt) || createdAt < 0 || !Number.isFinite(readyAt) || readyAt < createdAt) return null;
    return {
      id: raw.id,
      type: raw.type,
      createdAt: Math.floor(createdAt),
      readyAt: Math.floor(readyAt),
      source: typeof raw.source === 'string' ? raw.source.slice(0, 60) : ''
    };
  }

  /**
   * 归一化存档（坏数据回落，绝不让 UI 崩）。
   * @param {unknown} raw 原始存档
   * @returns {object} 归一化存档
   */
  function normalizeSave(raw) {
    const base = freshSave();
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;
    // v3.0：显式接受 v1 并迁移，绝不丢老玩家进度；其它未知版本仍回落全新档。
    const version = Number(raw.version);
    if (version !== 1 && version !== SAVE_VERSION) return base;
    const num = (value, max) => {
      const n = Number(value);
      return Number.isFinite(n) && n >= 0 ? Math.min(Math.floor(n), max) : 0;
    };
    /** 关卡记录白名单归一化（三档共用）。 */
    const normalizeLevelMap = (source) => {
      const out = {};
      if (!source || typeof source !== 'object' || Array.isArray(source)) return out;
      for (const [id, value] of Object.entries(source)) {
        if (!LEVEL_IDS.has(id) || !value || typeof value !== 'object') continue;
        const stars = Number(value.stars);
        const best = Number(value.best);
        out[id] = {
          cleared: Boolean(value.cleared),
          stars: Number.isInteger(stars) ? Math.min(Math.max(stars, 0), 3) : 0,
          best: Number.isFinite(best) && best >= 0 ? Math.floor(best) : 0
        };
      }
      return out;
    };
    base.coins = num(raw.coins, MAX_CURRENCY);
    base.diamonds = num(raw.diamonds, MAX_CURRENCY);
    if (Array.isArray(raw.planes)) {
      const seen = new Set();
      const planes = [];
      for (const item of raw.planes) {
        const plane = normalizePlane(item);
        if (plane && !seen.has(plane.uid)) {
          seen.add(plane.uid);
          planes.push(plane);
          if (planes.length >= MAX_PLANES) break;
        }
      }
      if (planes.length) base.planes = planes;
    }
    // 图鉴「曾获得」：既接受存档记录，也把当前机库里的机型并进来，
    // 这样合成消耗掉的飞机不会从图鉴里消失。
    base.codex = [];
    if (Array.isArray(raw.codex)) {
      for (const id of raw.codex) {
        if (isPlaneId(id) && !base.codex.includes(id)) base.codex.push(id);
      }
    }
    for (const plane of base.planes) {
      if (!base.codex.includes(plane.id)) base.codex.push(plane.id);
    }
    base.parts = {};
    if (raw.parts && typeof raw.parts === 'object' && !Array.isArray(raw.parts)) {
      for (const [id, count] of Object.entries(raw.parts)) {
        if (isPartId(id)) base.parts[id] = num(count, MAX_PARTS);
      }
    }
    base.selectedUid = typeof raw.selectedUid === 'string' && base.planes.some((p) => p.uid === raw.selectedUid)
      ? raw.selectedUid : (base.planes[0] && base.planes[0].uid) || '';
    // v1 → v2 迁移：旧扁平 levels 全部作为 normal 档，hard/hero 从空开始。
    const legacyLevels = normalizeLevelMap(raw.levels);
    const savedByDiff = raw.levelsByDifficulty && typeof raw.levelsByDifficulty === 'object'
      && !Array.isArray(raw.levelsByDifficulty) ? raw.levelsByDifficulty : null;
    base.levelsByDifficulty = {
      normal: version === 1 || !savedByDiff ? legacyLevels : normalizeLevelMap(savedByDiff.normal),
      hard: version === 1 || !savedByDiff ? {} : normalizeLevelMap(savedByDiff.hard),
      hero: version === 1 || !savedByDiff ? {} : normalizeLevelMap(savedByDiff.hero)
    };
    base.levels = { ...base.levelsByDifficulty.normal };
    if (raw.stats && typeof raw.stats === 'object') {
      base.stats = {
        kills: num(raw.stats.kills, MAX_CURRENCY),
        boxesOpened: num(raw.stats.boxesOpened, MAX_CURRENCY),
        wins: num(raw.stats.wins, MAX_CURRENCY),
        smelted: num(raw.stats.smelted, MAX_CURRENCY),
        draw10: num(raw.stats.draw10, MAX_CURRENCY)
      };
    }
    // ── v3.0 新字段：星尘 / 战神 / 成就 / 时间戳 / 解锁 / 高难首通标记 ──
    base.stardust = num(raw.stardust, MAX_CURRENCY);
    const wg = raw.wargod && typeof raw.wargod === 'object' && !Array.isArray(raw.wargod) ? raw.wargod : {};
    const wgLevel = Number(wg.level);
    base.wargod = {
      level: Number.isInteger(wgLevel) ? Math.min(Math.max(wgLevel, 0), 3) : 0,
      fused: []
    };
    if (Array.isArray(wg.fused)) {
      for (const id of wg.fused) {
        if (!MECH_IDS.has(id) || id === 'mech-wargod' || base.wargod.fused.includes(id)) continue;
        base.wargod.fused.push(id);
        if (base.wargod.fused.length >= 6) break;
      }
    }
    // 战神等级与机库实例双向一致（I4）：level>0 补建 / 对齐等级，level=0 移除。
    base.planes = base.planes.filter((p) => p.id !== 'mech-wargod' || base.wargod.level > 0);
    const wargodPlane = base.planes.find((p) => p.id === 'mech-wargod');
    if (wargodPlane) {
      wargodPlane.level = base.wargod.level;
    } else if (base.wargod.level > 0) {
      const wargodUid = `plane-wargod-${base.wargod.level}`;
      if (!base.planes.some((p) => p.uid === wargodUid)) {
        base.planes.push({ uid: wargodUid, id: 'mech-wargod', level: base.wargod.level, parts: [] });
      }
    }
    base.achievements = {};
    base.achievedAt = {};
    if (raw.achievements && typeof raw.achievements === 'object' && !Array.isArray(raw.achievements)) {
      for (const [id, value] of Object.entries(raw.achievements)) {
        if (!GAME_ACHIEVEMENT_IDS.has(id) || value !== true) continue;
        base.achievements[id] = true;
      }
    }
    if (raw.achievedAt && typeof raw.achievedAt === 'object' && !Array.isArray(raw.achievedAt)) {
      for (const [id, value] of Object.entries(raw.achievedAt)) {
        if (!base.achievements[id]) continue;
        const ts = Number(value);
        base.achievedAt[id] = Number.isFinite(ts) && ts >= 0 ? Math.floor(ts) : now();
      }
    }
    const savedUnlocks = raw.unlocks && typeof raw.unlocks === 'object' ? raw.unlocks : {};
    base.unlocks = { hard: Boolean(savedUnlocks.hard), hero: Boolean(savedUnlocks.hero) };
    const savedMarks = raw.questMarks && typeof raw.questMarks === 'object' ? raw.questMarks : {};
    base.questMarks = { normal: {}, hard: {}, hero: {} };
    for (const diff of ['normal', 'hard', 'hero']) {
      const source = savedMarks[diff];
      if (!source || typeof source !== 'object' || Array.isArray(source)) continue;
      for (const [id, value] of Object.entries(source)) if (LEVEL_IDS.has(id) && value === true) base.questMarks[diff][id] = true;
    }
    base.chests = [];
    if (Array.isArray(raw.chests)) {
      const seen = new Set();
      for (const item of raw.chests) {
        const chest = normalizeChest(item);
        if (chest && !seen.has(chest.id)) {
          seen.add(chest.id);
          base.chests.push(chest);
          if (base.chests.length >= CHEST_SLOTS) break;
        }
      }
    }
    const maxChestId = base.chests.reduce((max, chest) => {
      const seq = Number(String(chest.id).replace('chest-', ''));
      return Number.isFinite(seq) ? Math.max(max, seq) : max;
    }, 0);
    base.nextChestId = Math.max(num(raw.nextChestId, MAX_CURRENCY), maxChestId + 1, base.chests.length + 1);

    // ── 改装经济：经验池 + 配件等级 ──
    base.upgradeExp = num(raw.upgradeExp, MAX_CURRENCY);
    base.partLevels = {};
    if (raw.partLevels && typeof raw.partLevels === 'object' && !Array.isArray(raw.partLevels)) {
      for (const [id, level] of Object.entries(raw.partLevels)) {
        if (!isPartId(id)) continue;
        const lv = Number(level);
        if (Number.isInteger(lv) && lv >= 1 && lv <= UPGRADE.part.maxLevel) base.partLevels[id] = lv;
      }
    }

    // ── 任务进度：只接受已知任务与已知事件 key 的计数 ──
    const normalizeQuests = (source, ids, isDaily) => {
      const out = { progress: {}, claimed: [] };
      if (source && typeof source === 'object' && !Array.isArray(source)) {
        const progress = source.progress;
        if (progress && typeof progress === 'object' && !Array.isArray(progress)) {
          for (const [type, value] of Object.entries(progress)) {
            if (QUEST_TYPES.has(type)) out.progress[type] = num(value, MAX_CURRENCY);
          }
        }
        if (Array.isArray(source.claimed)) {
          for (const id of source.claimed) {
            if (typeof id === 'string' && ids.has(id) && !out.claimed.includes(id)) out.claimed.push(id);
          }
        }
        if (isDaily) out.date = typeof source.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(source.date) ? source.date : '';
      }
      return out;
    };
    const savedQuests = raw.quests && typeof raw.quests === 'object' ? raw.quests : {};
    base.quests = {
      main: normalizeQuests(savedQuests.main, MAIN_QUEST_IDS, false),
      daily: normalizeQuests(savedQuests.daily, DAILY_QUEST_IDS, true)
    };
    // 跨天：把昨天的日常进度与领取记录清空（主进程侧也做一次，避免只靠渲染层）。
    if (base.quests.daily.date !== todayKey()) {
      base.quests.daily = { date: todayKey(), progress: {}, claimed: [] };
    }

    // ── 无尽模式最好成绩 ──
    const endless = raw.endless && typeof raw.endless === 'object' ? raw.endless : {};
    base.endless = {
      bestWave: num(endless.bestWave, 9999),
      bestScore: num(endless.bestScore, MAX_CURRENCY),
      runs: num(endless.runs, MAX_CURRENCY)
    };

    // ── 每日副本次数（按类型计数，跨天清零） ──
    const savedDungeons = raw.dungeons && typeof raw.dungeons === 'object' ? raw.dungeons : {};
    const sameDay = savedDungeons.date === todayKey();
    base.dungeons = { date: todayKey(), used: {}, bought: {} };
    if (sameDay) {
      for (const key of ['used', 'bought']) {
        const source = savedDungeons[key];
        if (!source || typeof source !== 'object' || Array.isArray(source)) continue;
        for (const [type, value] of Object.entries(source)) {
          if (DUNGEON_IDS.has(type)) base.dungeons[key][type] = num(value, 99);
        }
      }
    }

    // ── 已看过的剧情 / Boss 简报 ──
    const savedStory = raw.story && typeof raw.story === 'object' ? raw.story : {};
    base.story = { chapters: [], bosses: [] };
    if (Array.isArray(savedStory.chapters)) {
      for (const id of savedStory.chapters) if (CHAPTER_IDS.has(id) && !base.story.chapters.includes(id)) base.story.chapters.push(id);
    }
    if (Array.isArray(savedStory.bosses)) {
      for (const id of savedStory.bosses) if (BOSS_LEVEL_IDS.has(id) && !base.story.bosses.includes(id)) base.story.bosses.push(id);
    }

    base.nextUid = Math.max(num(raw.nextUid, MAX_CURRENCY), base.planes.length + 1);
    // 解锁单向只升不降；成就按权威数据推导补齐（已 true 的永不清除）。
    recomputeUnlocks(base);
    syncAchievements(base);
    return base;
  }

  /** 全部 60 关是否清空（指定难度）。 @param {object} data 存档 @param {string} diff 难度 @returns {boolean} */
  function allCleared(data, diff) {
    const bucket = data.levelsByDifficulty && data.levelsByDifficulty[diff];
    if (!bucket) return false;
    for (const id of LEVEL_IDS) if (!bucket[id] || !bucket[id].cleared) return false;
    return true;
  }

  /** 解锁只升不降：普通 60 关全清 → hard；战神 Lv.3 → hero。 @param {object} data 存档 @returns {void} */
  function recomputeUnlocks(data) {
    if (!data.unlocks) data.unlocks = { hard: false, hero: false };
    if (allCleared(data, 'normal')) data.unlocks.hard = true;
    if (data.wargod && data.wargod.level >= 3) data.unlocks.hero = true;
  }
  function isHardUnlocked(data) { return Boolean(data && data.unlocks && data.unlocks.hard); }
  function isHeroUnlocked(data) { return Boolean(data && data.unlocks && data.unlocks.hero); }

  /**
   * 成就同步：只写 true 不写 false（幂等），首次达成写 achievedAt 时间戳。
   * @param {object} data 存档（原地修改，由调用方统一 writeAll）
   * @returns {string[]} 本次新解锁的成就 id
   */
  function syncAchievements(data) {
    const fresh = [];
    const grant = (id) => {
      if (!id || data.achievements[id]) return;
      data.achievements[id] = true;
      data.achievedAt[id] = now();
      fresh.push(id);
    };
    const cleared = (diff, id) => Boolean(data.levelsByDifficulty[diff]
      && data.levelsByDifficulty[diff][id] && data.levelsByDifficulty[diff][id].cleared);
    const diffs = ['normal', 'hard', 'hero'];
    if (diffs.some((d) => cleared(d, '1-1'))) grant('g-sortie');
    for (const id of BOSS_LEVEL_IDS) {
      if (diffs.some((d) => cleared(d, id))) { grant('g-boss'); break; }
    }
    if (allCleared(data, 'normal')) grant('g-normal');
    if (allCleared(data, 'hard')) grant('g-hard');
    if (diffs.every((d) => allCleared(data, d))) grant('g-first-player');
    const ownsMech = data.planes.some((p) => MECH_IDS.has(p.id))
      || (data.codex || []).some((id) => MECH_IDS.has(id));
    if (ownsMech) grant('g-mech');
    if (numField(data.stats, 'smelted') >= 50) grant('g-smelt');
    if (numField(data.stats, 'draw10') >= 1) grant('g-draw10');
    if (data.wargod && data.wargod.level >= 3) grant('g-wargod');
    return fresh;
  }
  function numField(obj, key) {
    const n = obj && Number(obj[key]);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }

  /** @returns {object} 读取存档（坏数据回落全新存档） */
  function readAll() {
    try {
      return normalizeSave(JSON.parse(fs.readFileSync(filePath, 'utf8')));
    } catch {
      return freshSave();
    }
  }

  /** @param {object} data 存档 @returns {void} 原子写入 */
  function writeAll(data) {
    ensureDir();
    const temp = `${filePath}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(data, null, 2), 'utf8', { flag: 'w' });
    try {
      fs.renameSync(temp, filePath);
    } catch (error) {
      if (error && (error.code === 'EPERM' || error.code === 'EEXIST')) {
        fs.rmSync(filePath, { force: true });
        fs.renameSync(temp, filePath);
      } else {
        throw error;
      }
    }
  }

  /** @returns {string} 生成唯一飞机 uid */
  function nextUid(data) {
    const uid = `plane-${data.nextUid}`;
    data.nextUid += 1;
    return uid;
  }

  /** @param {object} data @param {string} uid @returns {object|null} 找飞机 */
  function findPlane(data, uid) {
    return data.planes.find((p) => p.uid === uid) || null;
  }

  /** @param {unknown} value @returns {boolean} uid 白名单 */
  function isUid(value) {
    return typeof value === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(value);
  }

  /** @param {object} plane 飞机实例 @returns {boolean} 是否机甲（含战神） */
  function isMechPlane(plane) {
    return Boolean(plane && Object.prototype.hasOwnProperty.call(MECHS, plane.id));
  }

  /**
   * 熔炼产出：稀有度基数 × (1 + levelFactor × (Lv−1))，向下取整。
   * @param {object} plane 普通飞机实例
   * @returns {{stardust: number, coins: number}} 产出
   */
  function smeltGain(plane) {
    const base = SMELT.base[PLANES[plane.id].rarity] || SMELT.base.R;
    const factor = 1 + SMELT.levelFactor * (plane.level - 1);
    return {
      stardust: Math.floor(base.stardust * factor),
      coins: Math.floor(base.coins * factor)
    };
  }

  /**
   * 配件退回库存（原地修改 data，不落盘）。
   * @param {object} data 存档
   * @param {string[]} parts 待退回配件 id
   * @returns {void}
   */
  function refundParts(data, parts) {
    if (!Array.isArray(parts)) return;
    for (const part of parts) {
      if (isPartId(part)) data.parts[part] = Math.min((data.parts[part] || 0) + 1, MAX_PARTS);
    }
  }

  /**
   * 按无序双机对查找机甲配方。
   * @param {string} idA 飞机 id
   * @param {string} idB 飞机 id
   * @returns {object|null} 命中的配方
   */
  function findMechRecipe(idA, idB) {
    return MECH_RECIPES.find((recipe) => (
      (recipe.ids[0] === idA && recipe.ids[1] === idB)
      || (recipe.ids[0] === idB && recipe.ids[1] === idA)
    )) || null;
  }

  /**
   * 首通宝箱品质升档，封顶传奇。
   * @param {string} type 原始品质
   * @param {number} bonus 升档数
   * @returns {string} 升档后的品质
   */
  function upliftChest(type, bonus) {
    const index = Math.max(0, CHEST_TIERS.indexOf(type));
    return CHEST_TIERS[Math.min(CHEST_TIERS.length - 1, index + Math.max(0, Math.floor(Number(bonus) || 0)))];
  }

  /**
   * 难度键归一化：非法值回落 normal，避免坏渲染数据击穿权威结算。
   * @param {unknown} value 渲染层传入的难度
   * @returns {string} 合法难度键
   */
  function resolveDifficulty(value) {
    return DIFFICULTY_IDS.has(value) ? value : 'normal';
  }

  /** @param {object} data @returns {object} 对外暴露的存档视图（深拷贝） */
  function view(data) {
    return JSON.parse(JSON.stringify({
      version: data.version,
      coins: data.coins,
      diamonds: data.diamonds,
      planes: data.planes,
      parts: data.parts,
      selectedUid: data.selectedUid,
      levels: data.levels,
      levelsByDifficulty: data.levelsByDifficulty,
      stardust: data.stardust,
      wargod: data.wargod,
      achievements: data.achievements,
      achievedAt: data.achievedAt,
      unlocks: data.unlocks,
      questMarks: data.questMarks,
      stats: data.stats,
      chests: data.chests,
      upgradeExp: data.upgradeExp,
      partLevels: data.partLevels,
      // 序列化时再并一次机库机型：开箱 / 合成后无需额外记账，图鉴永不漏。
      codex: Array.from(new Set((data.codex || []).concat(data.planes.map((p) => p.id)))),
      quests: data.quests,
      endless: data.endless,
      dungeons: data.dungeons,
      story: data.story,
      catalog: {
        planes: PLANES, mechs: MECHS, parts: PARTS, boxes: BOXES, chests: CHESTS,
        chapters: CHAPTERS, rarity: RARITY_LABELS,
        quests: { main: MAIN_QUESTS, daily: DAILY_QUESTS },
        dungeons: DUNGEONS, endless: ENDLESS, upgrade: UPGRADE, diamond: DIAMOND,
        // v3.0：概率 / 熔炼 / 难度 / 配方 / 成就文案全部由这里下发，渲染层零硬编码。
        difficulty: DIFFICULTIES, smelt: SMELT, mechRecipes: MECH_RECIPES,
        achievements: GAME_ACHIEVEMENTS, unlockHints: UNLOCK_HINTS,
        achievementCopy: ACHIEVEMENT_COPY, oddsCopy: ODDS_COPY
      },
      rules: {
        planeMaxLevel: PLANE_MAX_LEVEL, mechMaxLevel: MECH_MAX_LEVEL,
        partSlots: PART_SLOTS, chestSlots: CHEST_SLOTS,
        partMaxLevel: UPGRADE.part.maxLevel
      },
      // 渲染层倒计时以主进程时钟为准，避免页面长时间挂起后的漂移。
      serverNow: now()
    }));
  }

  /**
   * 取存档视图（含图鉴与规则，渲染层一次拿齐）。
   * @returns {object} 存档视图
   */
  function get() { return view(readAll()); }

  /**
   * 按权重抽取稀有度。
   * @param {object} weights 权重表
   * @returns {string} 稀有度 id
   */
  function rollRarity(weights) {
    const entries = Object.entries(weights).filter(([, w]) => Number(w) > 0);
    const total = entries.reduce((sum, [, w]) => sum + Number(w), 0);
    if (!total) return 'R';
    let roll = random() * total;
    for (const [rarity, weight] of entries) {
      roll -= Number(weight);
      if (roll < 0) return rarity;
    }
    return entries[entries.length - 1][0];
  }

  /**
   * 按稀有度抽取一个 id。
   * @param {string} rarity 稀有度
   * @param {object} pool 图鉴池
   * @returns {string} id
   */
  function pickId(rarity, pool) {
    const ids = Object.keys(pool).filter((id) => pool[id].rarity === rarity);
    if (!ids.length) return '';
    return ids[Math.floor(random() * ids.length) % ids.length];
  }

  /**
   * 整数区间随机（含两端）。
   * @param {[number, number]} range 区间
   * @returns {number} 结果
   */
  function rollRange(range) {
    const [min, max] = range;
    return min + Math.floor(random() * (max - min + 1));
  }

  /**
   * 按宝箱配置抽取一个奖励并写入 data（原地修改，不落盘）。
   * 商店宝箱与通关宝箱共用同一套抽取规则，避免两套概率漂移。
   * @param {object} data 存档
   * @param {object} box 宝箱配置（weights / partChance / coins / diamonds）
   * @returns {object} reward
   */
  function drawReward(data, box) {
    const rarity = rollRarity(box.weights);
    const reward = { rarity, kind: '', id: '', name: '', coins: 0, diamonds: 0, duplicate: false, level: 1 };
    if (random() < box.partChance) {
      const id = pickId(rarity, PARTS) || pickId('R', PARTS);
      const part = PARTS[id];
      data.parts[id] = Math.min((data.parts[id] || 0) + 1, MAX_PARTS);
      reward.kind = 'part';
      reward.id = id;
      reward.name = part.name;
    } else {
      const id = pickId(rarity, PLANES) || pickId('R', PLANES);
      const plane = PLANES[id];
      reward.id = id;
      const existing = data.planes.find((p) => p.id === id);
      if (existing) {
        // 重复飞机 → 合成材料：若未满级则立即升 1 级，满级则折算钻石。
        if (existing.level < PLANE_MAX_LEVEL) {
          existing.level += 1;
          reward.duplicate = true;
          reward.level = existing.level;
        } else {
          data.diamonds = Math.min(data.diamonds + 10, MAX_CURRENCY);
          reward.duplicate = true;
          reward.diamonds += 10;
          reward.level = PLANE_MAX_LEVEL;
        }
      } else {
        const uid = nextUid(data);
        data.planes.push({ uid, id, level: 1, parts: [] });
        reward.id = id;
        reward.level = 1;
      }
      reward.kind = 'plane';
      reward.name = plane.name;
    }
    reward.coins = rollRange(box.coins);
    reward.diamonds += rollRange(box.diamonds);
    data.coins = Math.min(data.coins + reward.coins, MAX_CURRENCY);
    data.diamonds = Math.min(data.diamonds + reward.diamonds, MAX_CURRENCY);
    return reward;
  }

  /**
   * 累加任务进度（主线与日常共享同一套计数器）。
   * endlessWave 用 max 语义：只记录到达过的最高波次，而不是累加。
   * @param {object} data 存档
   * @param {string} type 事件类型
   * @param {number} amount 数量
   * @returns {void}
   */
  function bumpQuest(data, type, amount) {
    if (!QUEST_TYPES.has(type)) return;
    const value = Math.max(0, Math.floor(Number(amount) || 0));
    if (!value) return;
    for (const scope of ['main', 'daily']) {
      const bucket = data.quests[scope].progress;
      const prev = Number(bucket[type]) || 0;
      bucket[type] = type === 'endlessWave'
        ? Math.min(Math.max(prev, value), MAX_CURRENCY)
        : Math.min(prev + value, MAX_CURRENCY);
    }
  }

  /**
   * 战机升级消耗：等级越高越贵，机甲成长空间更大。
   * @param {object} plane 飞机实例
   * @returns {{exp: number, coins: number, max: number}} 消耗
   */
  function planeUpgradeCost(plane) {
    const isMech = Object.prototype.hasOwnProperty.call(MECHS, plane.id);
    return {
      exp: UPGRADE.plane.expBase * plane.level,
      coins: UPGRADE.plane.coinBase * plane.level,
      max: isMech ? UPGRADE.plane.mechMaxLevel : UPGRADE.plane.maxLevel
    };
  }

  /**
   * 配件升级消耗。
   * @param {number} level 当前等级
   * @returns {{exp: number, coins: number}} 消耗
   */
  function partUpgradeCost(level) {
    return { exp: UPGRADE.part.expBase * level, coins: UPGRADE.part.coinBase * level };
  }

  /**
   * 发放任务奖励（金币 / 钻石 / 改装经验 / 配件 / 宝箱）。
   * @param {object} data 存档
   * @param {object} rewards 奖励
   * @returns {object} 实际发放明细
   */
  function grantRewards(data, rewards) {
    const got = { coins: 0, diamonds: 0, exp: 0, part: '', chest: null, chestOverflow: false };
    const r = rewards && typeof rewards === 'object' ? rewards : {};
    if (Number(r.coins) > 0) {
      got.coins = Math.floor(Number(r.coins));
      data.coins = Math.min(data.coins + got.coins, MAX_CURRENCY);
    }
    if (Number(r.diamonds) > 0) {
      got.diamonds = Math.floor(Number(r.diamonds));
      data.diamonds = Math.min(data.diamonds + got.diamonds, MAX_CURRENCY);
    }
    if (Number(r.exp) > 0) {
      got.exp = Math.floor(Number(r.exp));
      data.upgradeExp = Math.min(data.upgradeExp + got.exp, MAX_CURRENCY);
    }
    if (isPartId(r.part)) {
      data.parts[r.part] = Math.min((data.parts[r.part] || 0) + 1, MAX_PARTS);
      got.part = r.part;
    }
    if (CHEST_IDS.has(r.chest)) {
      const placed = putChest(data, r.chest, 'quest');
      got.chest = placed.chest;
      got.chestOverflow = placed.full;
      if (placed.compensation) {
        data.coins = Math.min(data.coins + placed.compensation.coins, MAX_CURRENCY);
        data.diamonds = Math.min(data.diamonds + placed.compensation.diamonds, MAX_CURRENCY);
        got.coins += placed.compensation.coins;
        got.diamonds += placed.compensation.diamonds;
      }
    }
    return got;
  }

  /**
   * 领取任务奖励：顺序校验（主线必须先领前置）、完成度校验、防重复领取。
   * @param {string} scope main / daily
   * @param {string} questId 任务 id
   * @returns {object} {ok, save, quest, got}
   */
  function claimQuest(scope, questId) {
    if (scope !== 'main' && scope !== 'daily') throw new Error('未知任务分组');
    const list = scope === 'main' ? MAIN_QUESTS : DAILY_QUESTS;
    const quest = list.find((q) => q.id === questId);
    if (!quest) throw new Error('未知任务');
    const data = readAll();
    const bucket = data.quests[scope];
    if (bucket.claimed.includes(questId)) throw new Error('该任务奖励已领取');
    const progress = Number(bucket.progress[quest.type]) || 0;
    if (progress < quest.count) throw new Error(`任务未完成（${progress}/${quest.count}）`);
    if (scope === 'main') {
      const index = MAIN_QUESTS.findIndex((q) => q.id === questId);
      for (let i = 0; i < index; i += 1) {
        if (!bucket.claimed.includes(MAIN_QUESTS[i].id)) throw new Error('请先领取前置主线任务');
      }
    }
    bucket.claimed.push(questId);
    const got = grantRewards(data, quest.rewards);
    writeAll(data);
    return { ok: true, save: view(data), quest, got };
  }

  /**
   * 战机升级：消耗改装经验 + 金币，等级 +1（不走合成消耗材料）。
   * @param {string} uid 飞机 uid
   * @returns {object} {ok, save, plane, cost}
   */
  function upgradePlane(uid) {
    const data = readAll();
    const plane = findPlane(data, uid);
    if (!plane) throw new Error('没有找到飞机');
    const cost = planeUpgradeCost(plane);
    if (plane.level >= cost.max) throw new Error('战机已满级');
    if (data.upgradeExp < cost.exp) throw new Error(`改装经验不足（需要 ${cost.exp}）`);
    if (data.coins < cost.coins) throw new Error(`金币不足（需要 ${cost.coins}）`);
    data.upgradeExp -= cost.exp;
    data.coins -= cost.coins;
    plane.level += 1;
    bumpQuest(data, 'upgrade', 1);
    writeAll(data);
    return { ok: true, save: view(data), plane: { ...plane }, cost };
  }

  /**
   * 配件升级：同类配件全局强化 1 级（仓库里必须有该配件）。
   * @param {string} partId 配件 id
   * @returns {object} {ok, save, partId, level, cost}
   */
  function upgradePart(partId) {
    if (!isPartId(partId)) throw new Error('未知配件');
    const data = readAll();
    if (!data.parts[partId]) throw new Error('仓库里没有这个配件');
    const level = data.partLevels[partId] || 1;
    if (level >= UPGRADE.part.maxLevel) throw new Error('配件已满级');
    const cost = partUpgradeCost(level);
    if (data.upgradeExp < cost.exp) throw new Error(`改装经验不足（需要 ${cost.exp}）`);
    if (data.coins < cost.coins) throw new Error(`金币不足（需要 ${cost.coins}）`);
    data.upgradeExp -= cost.exp;
    data.coins -= cost.coins;
    data.partLevels[partId] = level + 1;
    bumpQuest(data, 'upgrade', 1);
    writeAll(data);
    return { ok: true, save: view(data), partId, level: level + 1, cost };
  }

  /**
   * 无尽模式结算：按抵达波次给金币 / 钻石 / 改装经验，并刷新最好成绩。
   * @param {{wave?: number, score?: number, kills?: number}} result 战果
   * @returns {object} {ok, save, reward, best}
   */
  function endlessFinish(result = {}) {
    const wave = Math.max(0, Math.min(Math.floor(Number(result.wave) || 0), 9999));
    const score = Math.max(0, Math.min(Math.floor(Number(result.score) || 0), 1e9));
    const kills = Math.max(0, Math.min(Math.floor(Number(result.kills) || 0), 100000));
    const data = readAll();
    const reward = {
      coins: ENDLESS.baseCoins + wave * ENDLESS.rewardPerWave,
      diamonds: Math.floor(wave / 3),
      exp: ENDLESS.baseExp + wave * ENDLESS.expPerWave,
      wave,
      newRecord: wave > data.endless.bestWave
    };
    data.coins = Math.min(data.coins + reward.coins, MAX_CURRENCY);
    data.diamonds = Math.min(data.diamonds + reward.diamonds, MAX_CURRENCY);
    data.upgradeExp = Math.min(data.upgradeExp + reward.exp, MAX_CURRENCY);
    data.stats.kills += kills;
    data.endless.bestWave = Math.max(data.endless.bestWave, wave);
    data.endless.bestScore = Math.max(data.endless.bestScore, score);
    data.endless.runs += 1;
    bumpQuest(data, 'endlessWave', wave);
    writeAll(data);
    return { ok: true, save: view(data), reward, best: { ...data.endless } };
  }

  /**
   * 开始每日副本：先扣次数（中途退出也计入，提示里已写明）。
   * @param {string} type 副本 id
   * @returns {object} {ok, save, dungeon}
   */
  function dungeonStart(type) {
    if (!DUNGEON_IDS.has(type)) throw new Error('未知副本');
    const cfg = DUNGEONS[type];
    const data = readAll();
    const used = data.dungeons.used[type] || 0;
    const total = cfg.attempts + (data.dungeons.bought[type] || 0);
    if (used >= total) throw new Error('今日次数已用完，可用钻石购买额外次数');
    data.dungeons.used[type] = used + 1;
    writeAll(data);
    return {
      ok: true,
      save: view(data),
      dungeon: { ...cfg, used: used + 1, total, left: Math.max(0, total - used - 1) }
    };
  }

  /**
   * 每日副本结算：按胜负与得分给固定资源，并计入任务进度。
   * @param {string} type 副本 id
   * @param {{win?: boolean, score?: number, kills?: number}} result 战果
   * @returns {object} {ok, save, reward}
   */
  function dungeonFinish(type, result = {}) {
    if (!DUNGEON_IDS.has(type)) throw new Error('未知副本');
    const cfg = DUNGEONS[type];
    const win = Boolean(result.win);
    const score = Math.max(0, Math.min(Math.floor(Number(result.score) || 0), 1e9));
    const kills = Math.max(0, Math.min(Math.floor(Number(result.kills) || 0), 100000));
    const data = readAll();
    // 赢了按得分线性给（0.8~1.0），没赢按 0.3 保底，避免「打一半白跑」。
    const factor = win ? 0.8 + 0.2 * Math.min(1, score / 8000) : 0.3;
    const reward = { coins: 0, diamonds: 0, exp: 0, label: cfg.reward.label };
    if (cfg.reward.coins) reward.coins = Math.round(cfg.reward.coins * factor);
    if (cfg.reward.diamonds) reward.diamonds = Math.max(1, Math.round(cfg.reward.diamonds * factor));
    if (cfg.reward.exp) reward.exp = Math.round(cfg.reward.exp * factor);
    data.coins = Math.min(data.coins + reward.coins, MAX_CURRENCY);
    data.diamonds = Math.min(data.diamonds + reward.diamonds, MAX_CURRENCY);
    data.upgradeExp = Math.min(data.upgradeExp + reward.exp, MAX_CURRENCY);
    data.stats.kills += kills;
    bumpQuest(data, 'dungeon', 1);
    writeAll(data);
    return { ok: true, save: view(data), reward };
  }

  /**
   * 钻石购买 1 次副本额外挑战（每日最多 5 次，防止无限刷）。
   * @param {string} type 副本 id
   * @returns {object} {ok, save, cost}
   */
  function buyDungeonAttempt(type) {
    if (!DUNGEON_IDS.has(type)) throw new Error('未知副本');
    const data = readAll();
    const bought = data.dungeons.bought[type] || 0;
    if (bought >= 5) throw new Error('今日额外次数已达上限');
    if (data.diamonds < DIAMOND.dungeonAttemptCost) throw new Error(`钻石不足（需要 ${DIAMOND.dungeonAttemptCost}）`);
    data.diamonds -= DIAMOND.dungeonAttemptCost;
    data.dungeons.bought[type] = bought + 1;
    writeAll(data);
    return { ok: true, save: view(data), cost: DIAMOND.dungeonAttemptCost };
  }

  /**
   * 钻石加速宝箱：按剩余分钟计费，直接把 readyAt 拉到当前时间。
   * @param {string} chestId 宝箱 id
   * @returns {object} {ok, save, cost, chest}
   */
  function speedUpChest(chestId) {
    if (typeof chestId !== 'string' || !/^chest-[A-Za-z0-9_-]{1,30}$/.test(chestId)) throw new Error('宝箱编号不合法');
    const data = readAll();
    const chest = data.chests.find((item) => item.id === chestId);
    if (!chest) throw new Error('宝箱不存在或已开启');
    const ts = now();
    const left = chest.readyAt - ts;
    if (left <= 0) throw new Error('宝箱已经可以开启，不用加速');
    const minutes = Math.ceil(left / 60000);
    const cost = Math.max(1, Math.ceil(minutes * DIAMOND.chestPerMinute));
    if (data.diamonds < cost) throw new Error(`钻石不足（需要 ${cost}）`);
    data.diamonds -= cost;
    chest.readyAt = ts;
    writeAll(data);
    return { ok: true, save: view(data), cost, chest: { ...chest } };
  }

  /**
   * 记录剧情 / Boss 简报已读。
   * @param {'chapter'|'boss'} kind 类型
   * @param {string} id 章节 id 或关卡 id
   * @returns {object} {ok, save}
   */
  function markStory(kind, id) {
    if (kind !== 'chapter' && kind !== 'boss') throw new Error('未知剧情类型');
    const data = readAll();
    const whitelist = kind === 'chapter' ? CHAPTER_IDS : BOSS_LEVEL_IDS;
    if (!whitelist.has(id)) throw new Error('未知剧情编号');
    const list = kind === 'chapter' ? data.story.chapters : data.story.bosses;
    if (!list.includes(id)) list.push(id);
    writeAll(data);
    return { ok: true, save: view(data) };
  }

  /** @param {string} boxId @param {string} currency @returns {object} {ok, save, reward} 商店即时开箱 */
  function openBox(boxId, currency) {
    const box = BOXES[boxId];
    if (!box) throw new Error('未知宝箱类型');
    if (currency !== 'coin' && currency !== 'diamond') throw new Error('支付货币不合法');
    const cost = currency === 'coin' ? box.coinCost : box.diamondCost;
    if (!cost) throw new Error('该宝箱不支持这种支付方式');
    const data = readAll();
    const key = currency === 'coin' ? 'coins' : 'diamonds';
    if (data[key] < cost) throw new Error(key === 'coins' ? '金币不足' : '钻石不足');
    data[key] -= cost;
    const reward = drawReward(data, box);
    data.stats.boxesOpened += 1;
    bumpQuest(data, 'chestOpen', 1);
    writeAll(data);
    return { ok: true, save: view(data), reward };
  }

  /**
   * 十连抽：一次扣费、10 次独立同分布抽取、一次落盘；任一步失败整体回滚。
   * 无隐藏保底（PRD Q4 默认口径），展示概率即真实概率。
   * @param {string} boxId 宝箱 id
   * @param {string} currency 支付货币
   * @returns {{ok: boolean, save: object, rewards: object[], cost: number}}
   */
  function openBox10(boxId, currency) {
    const box = BOXES[boxId];
    if (!box) throw new Error('未知宝箱类型');
    if (currency !== 'coin' && currency !== 'diamond') throw new Error('支付货币不合法');
    const unitCost = currency === 'coin' ? box.coinCost : box.diamondCost;
    if (!unitCost) throw new Error('该宝箱不支持这种支付方式');
    const cost = unitCost * 10;
    const data = readAll();
    const key = currency === 'coin' ? 'coins' : 'diamonds';
    if (data[key] < cost) throw new Error(key === 'coins' ? '金币不足' : '钻石不足');
    data[key] -= cost;
    const rewards = [];
    for (let i = 0; i < 10; i += 1) rewards.push(drawReward(data, box));
    data.stats.boxesOpened += 10;
    data.stats.draw10 += 1;
    bumpQuest(data, 'chestOpen', 10);
    syncAchievements(data);
    writeAll(data);
    return { ok: true, save: view(data), rewards, cost };
  }

  /**
   * 熔炼普通飞机：按稀有度与等级产出星尘/金币，配件退回库存，不可撤销。
   * 出战飞机、机甲与战神一律拒绝；熔炼后若选中态失效则回退到剩余首架。
   * @param {string} uid 飞机 uid
   * @returns {{ok: boolean, save: object, plane: object, gain: object}}
   */
  function smeltPlane(uid) {
    if (!isUid(uid)) throw new Error('飞机编号不合法');
    const data = readAll();
    const plane = findPlane(data, uid);
    if (!plane) throw new Error('没有找到飞机');
    if (uid === data.selectedUid) throw new Error('出战飞机不可熔炼，请先切换出战');
    if (isMechPlane(plane)) throw new Error('机甲战机不可熔炼');
    if (!Object.prototype.hasOwnProperty.call(PLANES, plane.id)) throw new Error('该机型不可熔炼');
    const gain = smeltGain(plane);
    const snapshot = { uid: plane.uid, id: plane.id, level: plane.level };
    refundParts(data, plane.parts);
    data.planes = data.planes.filter((p) => p.uid !== uid);
    if (!data.planes.some((p) => p.uid === data.selectedUid)) {
      data.selectedUid = data.planes[0] ? data.planes[0].uid : '';
    }
    data.stardust = Math.min(data.stardust + gain.stardust, MAX_CURRENCY);
    data.coins = Math.min(data.coins + gain.coins, MAX_CURRENCY);
    data.stats.smelted += 1;
    syncAchievements(data);
    writeAll(data);
    return { ok: true, save: view(data), plane: snapshot, gain: { ...gain, parts: [...plane.parts] } };
  }

  /**
   * 精炼升级：消耗星尘 + 金币令普通飞机 Lv.+1，上限 Lv.6；与旧升级方式并存。
   * @param {string} uid 飞机 uid
   * @returns {{ok: boolean, save: object, plane: object, cost: object}}
   */
  function refinePlane(uid) {
    if (!isUid(uid)) throw new Error('飞机编号不合法');
    const data = readAll();
    const plane = findPlane(data, uid);
    if (!plane) throw new Error('没有找到飞机');
    if (isMechPlane(plane)) throw new Error('机甲战机不可精炼');
    const maxLevel = Math.min(PLANE_MAX_LEVEL, SMELT.refine.maxLevel);
    if (plane.level >= maxLevel) throw new Error('战机已满级');
    const cost = {
      stardust: SMELT.refine.stardustPerLevel * plane.level,
      coins: SMELT.refine.coinsPerLevel * plane.level
    };
    if (data.stardust < cost.stardust) throw new Error(`星尘不足（需要 ${cost.stardust}）`);
    if (data.coins < cost.coins) throw new Error(`金币不足（需要 ${cost.coins}）`);
    data.stardust -= cost.stardust;
    data.coins -= cost.coins;
    plane.level += 1;
    bumpQuest(data, 'upgrade', 1);
    writeAll(data);
    return { ok: true, save: view(data), plane: { ...plane }, cost };
  }

  /**
   * 战神合成：2 台满级（Lv.10）普通机甲融合升 1 级，3 次到 Lv.3。
   * 需先解锁困难；战神不可作为材料；材料 id 不可重复消耗；配件退回库存。
   * @param {string} uidA 主机甲 uid（主体轮廓来源）
   * @param {string} uidB 副机甲 uid（标志性部件来源）
   * @returns {{ok: boolean, save: object, wargod: object, plane: object}}
   */
  function synthWargod(uidA, uidB) {
    if (!isUid(uidA) || !isUid(uidB) || uidA === uidB) throw new Error('请选择两台不同的机甲');
    const data = readAll();
    if (!isHardUnlocked(data)) throw new Error(UNLOCK_HINTS.wargod);
    if (data.wargod.level >= 3) throw new Error('战神机甲已满级');
    const a = findPlane(data, uidA);
    const b = findPlane(data, uidB);
    if (!a || !b) throw new Error('没有找到机甲');
    if (!isMechPlane(a) || !isMechPlane(b)) throw new Error('材料必须是普通机甲');
    if (a.id === 'mech-wargod' || b.id === 'mech-wargod') throw new Error('战神不能作为合成材料');
    if (a.id === b.id) throw new Error('请选择两台不同型号的机甲');
    if (a.level < MECH_MAX_LEVEL || b.level < MECH_MAX_LEVEL) throw new Error('材料机甲必须都是满级 Lv.10');
    if (data.wargod.fused.includes(a.id) || data.wargod.fused.includes(b.id)) throw new Error('该机甲已用于战神融合');
    refundParts(data, a.parts.concat(b.parts));
    data.planes = data.planes.filter((p) => p.uid !== uidA && p.uid !== uidB);
    data.wargod.fused.push(a.id, b.id);
    data.wargod.level = Math.min(3, data.wargod.level + 1);
    const existing = data.planes.find((p) => p.id === 'mech-wargod');
    let wargodPlane = existing;
    if (!wargodPlane) {
      const preferredUid = `plane-wargod-${data.wargod.level}`;
      const uid = data.planes.some((p) => p.uid === preferredUid) ? nextUid(data) : preferredUid;
      wargodPlane = { uid, id: 'mech-wargod', level: data.wargod.level, parts: [] };
      data.planes.push(wargodPlane);
    }
    wargodPlane.level = data.wargod.level;
    if (data.selectedUid === uidA || data.selectedUid === uidB) data.selectedUid = wargodPlane.uid;
    if (!data.codex.includes('mech-wargod')) data.codex.push('mech-wargod');
    recomputeUnlocks(data);
    syncAchievements(data);
    writeAll(data);
    return {
      ok: true,
      save: view(data),
      wargod: { level: data.wargod.level, fused: [...data.wargod.fused] },
      plane: { ...wargodPlane }
    };
  }

  /**
   * 把宝箱放进存放栏（原地修改 data，不落盘；由调用方统一 writeAll）。
   * 存放栏满时不入栏，返回折算补偿，绝不吞掉通关奖励。
   * @param {object} data 存档
   * @param {string} type 宝箱品质
   * @param {string} source 来源标记
   * @returns {{chest: object|null, full: boolean, compensation: object|null}}
   */
  function putChest(data, type, source) {
    const cfg = CHESTS[type];
    if (!cfg) throw new Error('未知宝箱品质');
    const ts = now();
    const chest = {
      id: `chest-${data.nextChestId}`,
      type,
      createdAt: ts,
      readyAt: ts + cfg.unlockSeconds * 1000,
      source: typeof source === 'string' ? source.slice(0, 60) : ''
    };
    data.nextChestId += 1;
    if (data.chests.length >= CHEST_SLOTS) {
      return { chest: null, full: true, compensation: { ...cfg.compensation } };
    }
    data.chests.push(chest);
    return { chest: { ...chest }, full: false, compensation: null };
  }

  /**
   * 独立放入一个宝箱（活动 / 测试 / 后续扩展用）。
   * @param {string} type 宝箱品质
   * @param {string} [source] 来源标记
   * @returns {object} {ok, save, chest, full, compensation}
   */
  function addChest(type, source) {
    const data = readAll();
    const placed = putChest(data, type, source);
    if (placed.compensation) {
      data.coins = Math.min(data.coins + placed.compensation.coins, MAX_CURRENCY);
      data.diamonds = Math.min(data.diamonds + placed.compensation.diamonds, MAX_CURRENCY);
    }
    writeAll(data);
    return { ok: true, save: view(data), ...placed };
  }

  /**
   * 开启存放栏里到点的宝箱：未到时间 / 不存在一律拒绝。
   * @param {string} chestId 宝箱 id
   * @returns {object} {ok, save, reward, chest}
   */
  function openChest(chestId) {
    if (typeof chestId !== 'string' || !/^chest-[A-Za-z0-9_-]{1,30}$/.test(chestId)) {
      throw new Error('宝箱编号不合法');
    }
    const data = readAll();
    const chest = data.chests.find((item) => item.id === chestId);
    if (!chest) throw new Error('宝箱不存在或已开启');
    const ts = now();
    if (ts < chest.readyAt) {
      throw new Error(`宝箱还需 ${formatWait(chest.readyAt - ts)} 才能开启`);
    }
    const cfg = CHESTS[chest.type];
    data.chests = data.chests.filter((item) => item.id !== chestId);
    const reward = drawReward(data, cfg);
    reward.chestType = chest.type;
    reward.chestName = cfg.name;
    data.stats.boxesOpened += 1;
    bumpQuest(data, 'chestOpen', 1);
    writeAll(data);
    return { ok: true, save: view(data), reward, chest: { ...chest } };
  }

  /**
   * 同款同级飞机合成升级（5 次到 Lv.6）。
   * @param {string} uidA 保留的飞机 uid
   * @param {string} uidB 被消耗的材料飞机 uid
   * @returns {object} {ok, save, plane}
   */
  function synthPlane(uidA, uidB) {
    if (typeof uidA !== 'string' || typeof uidB !== 'string' || uidA === uidB) throw new Error('请选择两架不同的飞机');
    const data = readAll();
    const a = findPlane(data, uidA);
    const b = findPlane(data, uidB);
    if (!a || !b) throw new Error('没有找到飞机');
    if (Object.prototype.hasOwnProperty.call(MECHS, a.id) || Object.prototype.hasOwnProperty.call(MECHS, b.id)) {
      throw new Error('机甲战机不能用于普通合成');
    }
    if (a.id !== b.id) throw new Error('只有同款飞机才能合成');
    if (a.level !== b.level) throw new Error('只有同级飞机才能合成');
    if (a.level >= PLANE_MAX_LEVEL) throw new Error('飞机已满级');
    // b 的配件退回库存，避免玩家损失。
    for (const part of b.parts) data.parts[part] = Math.min((data.parts[part] || 0) + 1, MAX_PARTS);
    a.level += 1;
    data.planes = data.planes.filter((p) => p.uid !== uidB);
    if (data.selectedUid === uidB) data.selectedUid = uidA;
    writeAll(data);
    return { ok: true, save: view(data), plane: { ...a } };
  }

  /**
   * 两架不同的满级普通飞机合成机甲战机。命中 6 个双机配方时出对应机甲，
   * 未命中任何配方沿用旧稀有度兜底（UR→泰坦 / SSR→渡鸦 / 其余→神盾），零回退。
   * @param {string} uidA 材料 1
   * @param {string} uidB 材料 2
   * @returns {object} {ok, save, plane, recipe}
   */
  function synthMech(uidA, uidB) {
    if (typeof uidA !== 'string' || typeof uidB !== 'string' || uidA === uidB) throw new Error('请选择两架不同的满级飞机');
    const data = readAll();
    const a = findPlane(data, uidA);
    const b = findPlane(data, uidB);
    if (!a || !b) throw new Error('没有找到飞机');
    if (a.id === b.id) throw new Error('需要两架不同款的满级飞机');
    if (isMechPlane(a) || isMechPlane(b)) {
      throw new Error('材料必须是普通战机');
    }
    if (a.level < PLANE_MAX_LEVEL || b.level < PLANE_MAX_LEVEL) throw new Error('材料必须都是满级 Lv.6');
    // 配方优先；未命中时按稀有度兜底，保证旧行为不回退。
    const recipe = findMechRecipe(a.id, b.id);
    let mechId = '';
    let source = '';
    if (recipe) {
      mechId = recipe.mechId;
      source = recipe.source;
    } else {
      const maxRarity = [a.id, b.id].reduce((best, id) => {
        const order = ['R', 'SR', 'SSR', 'UR'];
        return order.indexOf(PLANES[id].rarity) > order.indexOf(best) ? PLANES[id].rarity : best;
      }, 'R');
      mechId = maxRarity === 'UR' ? 'mech-titan'
        : (maxRarity === 'SSR' ? 'mech-raven' : 'mech-aegis');
    }
    const uid = nextUid(data);
    const mech = { uid, id: mechId, level: 1, parts: [] };
    // 两架材料的配件全部退回库存，合成不吞玩家资产。
    for (const part of a.parts.concat(b.parts)) {
      data.parts[part] = Math.min((data.parts[part] || 0) + 1, MAX_PARTS);
    }
    data.planes = data.planes.filter((p) => p.uid !== uidA && p.uid !== uidB);
    data.planes.push(mech);
    data.selectedUid = uid;
    if (!data.codex.includes(mechId)) data.codex.push(mechId);
    syncAchievements(data);
    writeAll(data);
    return {
      ok: true,
      save: view(data),
      plane: { ...mech },
      recipe: recipe ? { mechId: recipe.mechId, source: source || MECHS[mechId].fuse } : null
    };
  }

  /**
   * 机甲升级：消耗任意一架满级普通飞机 + 金币。
   * @param {string} mechUid 机甲 uid
   * @param {string} materialUid 材料飞机 uid
   * @returns {object} {ok, save, plane}
   */
  function upgradeMech(mechUid, materialUid) {
    const data = readAll();
    const mech = findPlane(data, mechUid);
    const material = findPlane(data, materialUid);
    if (!mech || !Object.prototype.hasOwnProperty.call(MECHS, mech.id) || mech.id === 'mech-wargod') {
      throw new Error('没有找到机甲战机');
    }
    if (!material || Object.prototype.hasOwnProperty.call(MECHS, material.id)) throw new Error('材料必须是普通战机');
    if (material.level < PLANE_MAX_LEVEL) throw new Error('材料必须满级 Lv.6');
    if (mech.level >= MECH_MAX_LEVEL) throw new Error('机甲已满级');
    const cost = 500 * mech.level;
    if (data.coins < cost) throw new Error(`金币不足（需要 ${cost}）`);
    data.coins -= cost;
    for (const part of material.parts) data.parts[part] = Math.min((data.parts[part] || 0) + 1, MAX_PARTS);
    data.planes = data.planes.filter((p) => p.uid !== materialUid);
    mech.level += 1;
    writeAll(data);
    return { ok: true, save: view(data), plane: { ...mech }, cost };
  }

  /**
   * 装配 / 卸下配件。
   * @param {string} planeUid 飞机 uid
   * @param {string} partId 配件 id
   * @param {'equip'|'unequip'} mode 模式
   * @returns {object} {ok, save}
   */
  function equipPart(planeUid, partId, mode) {
    if (!isPartId(partId)) throw new Error('未知配件');
    if (mode !== 'equip' && mode !== 'unequip') throw new Error('操作不合法');
    const data = readAll();
    const plane = findPlane(data, planeUid);
    if (!plane) throw new Error('没有找到飞机');
    if (mode === 'equip') {
      if (plane.parts.includes(partId)) throw new Error('这架飞机已装配该配件');
      if (plane.parts.length >= PART_SLOTS) throw new Error('配件槽已满');
      if (!data.parts[partId]) throw new Error('库存中没有这个配件');
      data.parts[partId] -= 1;
      plane.parts.push(partId);
    } else {
      const idx = plane.parts.indexOf(partId);
      if (idx < 0) throw new Error('这架飞机没有装配该配件');
      plane.parts.splice(idx, 1);
      data.parts[partId] = Math.min((data.parts[partId] || 0) + 1, MAX_PARTS);
    }
    writeAll(data);
    return { ok: true, save: view(data) };
  }

  /** @param {string} uid @returns {object} {ok, save} 设置出战飞机 */
  function selectPlane(uid) {
    const data = readAll();
    if (!findPlane(data, uid)) throw new Error('没有找到飞机');
    data.selectedUid = uid;
    writeAll(data);
    return { ok: true, save: view(data) };
  }

  /**
   * 关卡结算：按难度倍率发放金币/钻石/改装经验；首通给宝箱与钻石，重打只给金币。
   * 每档难度独立进度与首通标记；高难度任务计数每档每关仅首次通关计入一次（Q-N1
   * 默认 normal 档沿用现状每次胜利计数）。突破材料未引入，不受倍率影响。
   * @param {string} levelId 关卡 id
   * @param {{score?: number, stars?: number, win?: boolean, kills?: number, difficulty?: string}} result 战斗结果
   * @returns {object} {ok, save, reward}
   */
  function finishLevel(levelId, result = {}) {
    if (!LEVEL_IDS.has(levelId)) throw new Error('未知关卡');
    const level = CHAPTERS.flatMap((ch) => ch.levels).find((lv) => lv.id === levelId);
    const difficulty = resolveDifficulty(result.difficulty);
    const cfg = DIFFICULTIES[difficulty];
    const win = Boolean(result.win);
    const score = Number(result.score);
    const stars = Number(result.stars);
    const kills = Number(result.kills);
    if (!Number.isFinite(score) || score < 0 || score > 1e9) throw new Error('分数不合法');
    const earnedStars = win ? (Number.isInteger(stars) ? Math.min(Math.max(stars, 1), 3) : 1) : 0;
    const data = readAll();
    if (difficulty === 'hard' && !isHardUnlocked(data)) throw new Error(UNLOCK_HINTS.hard);
    if (difficulty === 'hero' && !isHeroUnlocked(data)) throw new Error(UNLOCK_HINTS.hero);
    const bucket = data.levelsByDifficulty[difficulty];
    const prev = bucket[levelId] || { cleared: false, stars: 0, best: 0 };
    const firstClear = win && !prev.cleared;
    const reward = {
      coins: 0, diamonds: 0, exp: 0, box: '', chest: null, chestOverflow: false, chestCompensation: null,
      firstClear, difficulty, multiplier: cfg.rewardMul, chestTierBonus: cfg.chestTierBonus,
      stars: Math.max(prev.stars, earnedStars),
      best: Math.max(prev.best, Math.floor(score))
    };
    const mul = cfg.rewardMul;
    if (win) {
      reward.coins = Math.round((level.coins + (firstClear ? 0 : Math.floor(level.coins * 0.4))) * mul);
      reward.diamonds = firstClear ? Math.round(level.diamonds * mul) : 0;
      // 改装经验：星级越高越多，首通额外加成，让升级曲线跟得上关卡强度。
      reward.exp = Math.round((30 + earnedStars * 10 + (firstClear ? 20 : 0)) * mul);
      if (firstClear) {
        // 首通仍发 1 个宝箱，品质按难度 +1/+2 档（封顶传奇）。
        const chestType = upliftChest(LEVEL_CHESTS[levelId] || 'bronze', cfg.chestTierBonus);
        const placed = putChest(data, chestType, `level:${levelId}:${difficulty}`);
        reward.box = chestType;
        reward.chest = placed.chest;
        reward.chestOverflow = placed.full;
        if (placed.compensation) {
          reward.chestCompensation = placed.compensation;
          reward.coins += placed.compensation.coins;
          reward.diamonds += placed.compensation.diamonds;
        }
      }
    } else {
      reward.coins = Math.floor(level.coins * 0.2 * mul);
      reward.exp = Math.round(8 * mul);
    }
    data.coins = Math.min(data.coins + reward.coins, MAX_CURRENCY);
    data.diamonds = Math.min(data.diamonds + reward.diamonds, MAX_CURRENCY);
    data.upgradeExp = Math.min(data.upgradeExp + reward.exp, MAX_CURRENCY);
    // 任务进度：normal 每次胜利计数；hard/hero 每档每关仅首次通关计数，防止刷同一关骗奖励。
    if (win) {
      const mark = difficulty !== 'normal' && Boolean(data.questMarks[difficulty][levelId]);
      if (difficulty === 'normal' || !mark) {
        bumpQuest(data, 'levelClear', 1);
        // 只有打赢 Boss 关才算「章节通关」，避免刷 1-1 五次骗走章节奖励。
        if (level.boss) bumpQuest(data, 'chapterClear', 1);
      }
      if (difficulty !== 'normal' && firstClear) data.questMarks[difficulty][levelId] = true;
    }
    if (Number.isFinite(kills) && kills > 0) bumpQuest(data, 'kills', Math.min(Math.floor(kills), 10000));
    const record = {
      cleared: prev.cleared || win,
      stars: reward.stars,
      best: reward.best
    };
    bucket[levelId] = record;
    // levels 仅为 normal 的兼容镜像；高难度不覆盖它，避免低难度视图被污染。
    if (difficulty === 'normal') data.levels[levelId] = { ...record };
    if (win) data.stats.wins += 1;
    if (Number.isFinite(kills) && kills > 0) data.stats.kills += Math.min(Math.floor(kills), 10000);
    recomputeUnlocks(data);
    syncAchievements(data);
    writeAll(data);
    return { ok: true, save: view(data), reward };
  }

  return {
    resolveDir: () => dir,
    get,
    openBox,
    openBox10,
    smeltPlane,
    refinePlane,
    addChest,
    openChest,
    synthPlane,
    synthMech,
    synthWargod,
    upgradeMech,
    equipPart,
    selectPlane,
    finishLevel,
    upgradePlane,
    upgradePart,
    planeUpgradeCost,
    partUpgradeCost,
    claimQuest,
    endlessFinish,
    dungeonStart,
    dungeonFinish,
    buyDungeonAttempt,
    speedUpChest,
    markStory,
    normalizeSave,
    PLANES, MECHS, PARTS, BOXES, CHESTS, CHAPTERS, LEVEL_CHESTS,
    MAIN_QUESTS, DAILY_QUESTS, DUNGEONS, ENDLESS, UPGRADE, DIAMOND,
    RARITY_LABELS, DIFFICULTIES, DIFFICULTY_IDS, MECH_RECIPES, MECH_IDS,
    SMELT, GAME_ACHIEVEMENTS, GAME_ACHIEVEMENT_IDS, UNLOCK_HINTS,
    ACHIEVEMENT_COPY, ODDS_COPY,
    PLANE_MAX_LEVEL, MECH_MAX_LEVEL, PART_SLOTS, CHEST_SLOTS,
    isHardUnlocked, isHeroUnlocked, recomputeUnlocks, syncAchievements
  };
}

module.exports = {
  createGameProgressService,
  PLANES, MECHS, PARTS, BOXES, CHESTS, CHAPTERS, LEVEL_CHESTS, RARITY_LABELS,
  MAIN_QUESTS, DAILY_QUESTS, DUNGEONS, ENDLESS, UPGRADE, DIAMOND,
  DIFFICULTIES, DIFFICULTY_IDS, MECH_RECIPES, MECH_IDS,
  SMELT, GAME_ACHIEVEMENTS, GAME_ACHIEVEMENT_IDS, UNLOCK_HINTS,
  ACHIEVEMENT_COPY, ODDS_COPY,
  PLANE_MAX_LEVEL, MECH_MAX_LEVEL, PART_SLOTS, CHEST_SLOTS, SAVE_VERSION, LEVEL_IDS,
  LEVELS_PER_CHAPTER, CHEST_TIERS, BOSS_LEVEL_IDS
};
