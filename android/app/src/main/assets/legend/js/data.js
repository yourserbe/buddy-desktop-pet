'use strict';

/**
 * 《烬火纪元》静态数据表。
 *
 * 纯数据、零依赖，浏览器与 Node 通用（Node 侧供 test/legend.test.js 直接 require）。
 * 全部内容为本项目原创：职业、技能、地图、怪物、装备与数值均为自行设计，
 * 不含任何第三方游戏的名称、素材或数值表。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.LG = root.LG || {}; root.LG.DATA = api; }
}(typeof self !== 'undefined' ? self : this, function () {
  const SAVE_VERSION = 2;
  const MAX_LEVEL = 100;
  const MAX_REBORN = 10;
  const MAX_ENHANCE = 15;
  const BAG_SIZE = 60;
  const MAX_SKILL_LEVEL = 30;
  const SKILL_CAPS = Object.freeze([10, 20, 30, 30, 30]);
  /** 离线收益结算上限（秒）。 */
  const OFFLINE_CAP = 8 * 3600;

  const QUALITIES = Object.freeze([
    Object.freeze({ id: 0, key: 'common', name: '普通', color: '#c9d2e3', mul: 1.0, affixes: 0, weight: 100 }),
    Object.freeze({ id: 1, key: 'fine', name: '优秀', color: '#58d68d', mul: 1.18, affixes: 1, weight: 46 }),
    Object.freeze({ id: 2, key: 'rare', name: '精良', color: '#4ea8ff', mul: 1.4, affixes: 2, weight: 18 }),
    Object.freeze({ id: 3, key: 'epic', name: '史诗', color: '#b978ff', mul: 1.7, affixes: 3, weight: 6 }),
    Object.freeze({ id: 4, key: 'legend', name: '传说', color: '#ff9a3c', mul: 2.1, affixes: 4, weight: 1.8 }),
    Object.freeze({ id: 5, key: 'myth', name: '神话', color: '#ff4d6a', mul: 2.6, affixes: 5, weight: 0.35 })
  ]);

  /** 装备部位：main 为该部位主属性，sub 为副属性。 */
  const SLOTS = Object.freeze([
    Object.freeze({ id: 'weapon', name: '武器', glyph: '刃', main: 'atk', base: 6, sub: null, subBase: 0 }),
    Object.freeze({ id: 'armor', name: '衣服', glyph: '甲', main: 'def', base: 4, sub: 'hp', subBase: 30 }),
    Object.freeze({ id: 'helm', name: '头盔', glyph: '冠', main: 'def', base: 2.5, sub: 'hp', subBase: 20 }),
    Object.freeze({ id: 'neck', name: '项链', glyph: '链', main: 'atk', base: 2.2, sub: null, subBase: 0 }),
    Object.freeze({ id: 'bracer', name: '手镯', glyph: '◎', main: 'def', base: 1.8, sub: 'atk', subBase: 1 }),
    Object.freeze({ id: 'ring', name: '戒指', glyph: '环', main: 'atk', base: 2.4, sub: null, subBase: 0 }),
    Object.freeze({ id: 'belt', name: '腰带', glyph: '▭', main: 'def', base: 2, sub: 'hp', subBase: 22 }),
    Object.freeze({ id: 'boots', name: '靴子', glyph: '履', main: 'def', base: 1.8, sub: 'hp', subBase: 14 }),
    Object.freeze({ id: 'charm', name: '护符', glyph: '❖', main: 'hp', base: 42, sub: null, subBase: 0 }),
    Object.freeze({ id: 'medal', name: '勋章', glyph: '✪', main: 'atk', base: 1.6, sub: 'def', subBase: 1.2 })
  ]);
  const SLOT_IDS = Object.freeze(SLOTS.map((s) => s.id));

  /** 装备等阶名（按装备等级分段）。 */
  const TIERS = Object.freeze([
    Object.freeze({ min: 1, name: '粗制', prefix: ['残破的', '结实的', '锋利的', '附魔的', '传世', '神铸'] }),
    Object.freeze({ min: 12, name: '铁铸', prefix: ['残破的', '结实的', '锋利的', '附魔的', '传世', '神铸'] }),
    Object.freeze({ min: 26, name: '精钢', prefix: ['残破的', '结实的', '锋利的', '附魔的', '传世', '神铸'] }),
    Object.freeze({ min: 46, name: '秘银', prefix: ['残破的', '结实的', '锋利的', '附魔的', '传世', '神铸'] }),
    Object.freeze({ min: 71, name: '龙纹', prefix: ['残破的', '结实的', '锋利的', '附魔的', '传世', '神铸'] }),
    Object.freeze({ min: 91, name: '赤霄', prefix: ['残破的', '结实的', '锋利的', '附魔的', '传世', '神铸'] })
  ]);

  /** 词条池。flat 词条不随等级缩放；scale 词条按装备等级放大。 */
  const AFFIXES = Object.freeze([
    Object.freeze({ id: 'atk', name: '攻击', unit: '', scale: 1.0, min: 1.0, max: 2.6 }),
    Object.freeze({ id: 'def', name: '防御', unit: '', scale: 0.8, min: 0.8, max: 2.0 }),
    Object.freeze({ id: 'hp', name: '生命', unit: '', scale: 9, min: 8, max: 20 }),
    Object.freeze({ id: 'crit', name: '暴击率', unit: '%', flat: true, min: 1, max: 3 }),
    Object.freeze({ id: 'critDmg', name: '暴击伤害', unit: '%', flat: true, min: 4, max: 12 }),
    Object.freeze({ id: 'lifesteal', name: '吸血', unit: '%', flat: true, min: 1, max: 4 }),
    Object.freeze({ id: 'dodge', name: '闪避', unit: '%', flat: true, min: 1, max: 3 }),
    Object.freeze({ id: 'aspd', name: '攻速', unit: '%', flat: true, min: 2, max: 6 }),
    Object.freeze({ id: 'mspd', name: '移速', unit: '%', flat: true, min: 2, max: 6 }),
    Object.freeze({ id: 'hit', name: '命中', unit: '%', flat: true, min: 1, max: 4 }),
    Object.freeze({ id: 'dmgRed', name: '伤害减免', unit: '%', flat: true, min: 1, max: 3 }),
    Object.freeze({ id: 'luck', name: '幸运', unit: '', flat: true, min: 1, max: 2 })
  ]);
  const AFFIX_BY_ID = Object.freeze(Object.fromEntries(AFFIXES.map((a) => [a.id, a])));

  /** 属性显示名与单位。 */
  const STAT_META = Object.freeze({
    hp: { name: '生命', unit: '' },
    mp: { name: '魔法', unit: '' },
    atk: { name: '攻击', unit: '' },
    def: { name: '防御', unit: '' },
    crit: { name: '暴击率', unit: '%' },
    critDmg: { name: '暴击伤害', unit: '%' },
    lifesteal: { name: '吸血', unit: '%' },
    dodge: { name: '闪避', unit: '%' },
    aspd: { name: '攻速', unit: '%' },
    mspd: { name: '移速', unit: '%' },
    hit: { name: '命中', unit: '%' },
    dmgRed: { name: '伤害减免', unit: '%' },
    luck: { name: '幸运', unit: '' }
  });

  /** 四职业：旧三职业 id 永久保留，talisman 为新增符师。 */
  const CLASSES = Object.freeze({
    warrior: Object.freeze({
      id: 'warrior', name: '武者', glyph: '武', color: '#ff7a59', accent: '#ffd166',
      desc: '近战先锋，血厚防高，冲锋与范围斩击兼备。',
      hp: 170, hpPer: 30, mp: 60, mpPer: 5, atk: 12, atkPer: 2.8, def: 6, defPer: 1.3,
      crit: 5, range: 58, speed: 150,
      skills: ['w-slash', 'w-whirl', 'w-guard', 'w-rage'],
      rankNames: ['初锋', '百战', '破岳', '镇岳', '天穹武圣', '烬焚战神', '裂界武尊', '万劫战皇', '烬火无双', '永恒武神'],
      weaponNames: ['铁剑', '重剑', '斩马刀', '破军刃', '龙纹剑', '赤霄剑']
    }),
    mage: Object.freeze({
      id: 'mage', name: '术士', glyph: '术', color: '#5aa9ff', accent: '#b9e2ff',
      desc: '远程群伤，范围爆发极高，但身板脆弱。',
      hp: 115, hpPer: 20, mp: 130, mpPer: 11, atk: 15, atkPer: 3.3, def: 4, defPer: 0.8,
      crit: 8, range: 215, speed: 145,
      skills: ['m-fire', 'm-meteor', 'm-ice', 'm-thunder'],
      rankNames: ['燃星', '御焰', '霜语', '雷霆', '天穹术皇', '陨星魔导', '虚空法王', '焚天灾星', '时序主宰', '永恒星神'],
      weaponNames: ['木杖', '铜杖', '晶核杖', '星辉杖', '龙纹杖', '赤霄杖']
    }),
    taoist: Object.freeze({
      id: 'taoist', name: '道士', glyph: '道', color: '#58d68d', accent: '#d9ffe9',
      desc: '召唤与毒术并重，能奶能耗，持久战最强。',
      hp: 135, hpPer: 24, mp: 110, mpPer: 9, atk: 13, atkPer: 2.9, def: 5, defPer: 1.0,
      crit: 6, range: 175, speed: 148,
      skills: ['t-talisman', 't-poison', 't-summon', 't-heal'],
      rankNames: ['清心', '通灵', '玄妙', '无极', '天穹道尊', '太乙仙尊', '御宿真君', '造化道君', '无道天尊', '永恒道祖'],
      weaponNames: ['桃木剑', '铜钱剑', '灵符剑', '玄冥剑', '龙纹符剑', '赤霄符剑']
    }),
    talisman: Object.freeze({
      id: 'talisman', name: '符师', glyph: '符', color: '#65d9d0', accent: '#f4d58a',
      desc: '以焰符远程制敌，布毒召骨，擅长持续压制与协同作战。',
      hp: 142, hpPer: 25, mp: 118, mpPer: 10, atk: 14, atkPer: 3.0, def: 5, defPer: 0.95,
      crit: 7, range: 195, speed: 148,
      skills: ['f-fire', 'f-poison', 'f-skeleton', 'f-renew'],
      rankNames: ['绘符', '驭火', '役骨', '万篆', '天穹符宗', '赤霄符王', '幽冥篆圣', '噬界天符', '轮回符帝', '永恒符神'],
      weaponNames: ['黄纸符', '朱砂符', '青冥符', '摄魂符', '龙纹宝篆', '赤霄天符']
    })
  });
  const CLASS_IDS = Object.freeze(Object.keys(CLASSES));

  /**
   * 技能表。type：single 单体 / aoe 范围 / buff 自身增益 / summon 召唤 / heal 治疗。
   * power 为攻击倍率；levelUp 每级额外 +8% 倍率。
   */
  const SKILLS = Object.freeze({
    'w-slash': Object.freeze({ id: 'w-slash', name: '裂地斩', unlock: 1, cd: 3, mp: 8, type: 'single', power: 1.8, range: 80, color: '#ffb066', desc: '蓄力劈砍，对单个目标造成 180% 攻击伤害。' }),
    'w-whirl': Object.freeze({ id: 'w-whirl', name: '旋风斩', unlock: 8, cd: 7, mp: 16, type: 'aoe', power: 1.3, radius: 100, color: '#ff7a59', desc: '原地旋转横扫，对周围敌人造成 130% 攻击伤害。' }),
    'w-guard': Object.freeze({ id: 'w-guard', name: '铁壁', unlock: 20, cd: 18, mp: 20, type: 'buff', buff: 'guard', duration: 6, power: 0, color: '#ffd166', desc: '6 秒内受到伤害降低 35%，并震退周围敌人。' }),
    'w-rage': Object.freeze({ id: 'w-rage', name: '浴血', unlock: 35, cd: 24, mp: 30, type: 'buff', buff: 'rage', duration: 8, power: 0, color: '#ff4d6a', desc: '8 秒内攻击 +25%、吸血 +20%。' }),
    'm-fire': Object.freeze({ id: 'm-fire', name: '火球术', unlock: 1, cd: 2.5, mp: 10, type: 'single', power: 1.7, range: 240, color: '#ff8a3c', desc: '掷出火球，对单个目标造成 170% 攻击伤害。' }),
    'm-meteor': Object.freeze({ id: 'm-meteor', name: '流星火雨', unlock: 10, cd: 9, mp: 30, type: 'aoe', power: 2.2, radius: 130, range: 240, color: '#ff6a3c', desc: '召唤流星砸落，对范围内敌人造成 220% 攻击伤害。' }),
    'm-ice': Object.freeze({ id: 'm-ice', name: '冰霜护甲', unlock: 22, cd: 20, mp: 25, type: 'buff', buff: 'ice', duration: 8, power: 0, color: '#7fd8ff', desc: '8 秒内受到伤害降低 30%，并减速周围敌人。' }),
    'm-thunder': Object.freeze({ id: 'm-thunder', name: '雷暴', unlock: 40, cd: 16, mp: 50, type: 'aoe', power: 3.4, radius: 105, range: 240, color: '#c9a2ff', desc: '引动雷暴，对范围内敌人造成 340% 攻击伤害。' }),
    't-talisman': Object.freeze({ id: 't-talisman', name: '灵魂火符', unlock: 1, cd: 2.6, mp: 9, type: 'single', power: 1.6, range: 200, color: '#7ff0c0', desc: '掷出火符，对单个目标造成 160% 攻击伤害。' }),
    't-poison': Object.freeze({ id: 't-poison', name: '施毒术', unlock: 9, cd: 10, mp: 22, type: 'aoe', power: 0.6, dot: 0.6, dotTime: 6, radius: 110, range: 200, color: '#9be564', desc: '毒雾笼罩 6 秒，每秒造成 60% 攻击伤害。' }),
    't-summon': Object.freeze({ id: 't-summon', name: '召唤战魂', unlock: 18, cd: 30, mp: 40, type: 'summon', power: 0.65, color: '#58d68d', desc: '召唤一名战魂替你作战，拥有你 65% 攻击与 3 倍生命。' }),
    't-heal': Object.freeze({ id: 't-heal', name: '群体治愈', unlock: 32, cd: 20, mp: 35, type: 'heal', power: 0.3, color: '#b9ffcf', desc: '为自己与战魂恢复 30% 最大生命。' }),
    'f-fire': Object.freeze({ id: 'f-fire', name: '离焰火符', unlock: 1, cd: 2.4, mp: 9, type: 'single', power: 1.75, range: 220, color: '#ffb45e', desc: '掷出离焰符，对单个目标造成 175% 攻击伤害。' }),
    'f-poison': Object.freeze({ id: 'f-poison', name: '蚀骨毒篆', unlock: 8, cd: 10, mp: 23, type: 'aoe', power: 0.55, dot: 0.55, dotTime: 7, radius: 120, range: 220, color: '#65d9a0', desc: '符阵蚀骨 7 秒，每秒造成 55% 攻击伤害。' }),
    'f-skeleton': Object.freeze({ id: 'f-skeleton', name: '召唤骨架', unlock: 18, cd: 30, mp: 42, type: 'summon', power: 0.72, summon: 'skeleton', color: '#d9e7df', desc: '召唤一具骨架协同作战，拥有你 72% 攻击与 3 倍生命。' }),
    'f-renew': Object.freeze({ id: 'f-renew', name: '回春灵符', unlock: 32, cd: 19, mp: 34, type: 'heal', power: 0.26, color: '#65d9d0', desc: '为自己与召唤物恢复 26% 最大生命。' })
  });

  /** 同源技能进阶：仅改变展示名，数值仍读取 SKILLS 与技能等级。 */
  const SKILL_EVOLUTIONS = Object.freeze({
    'w-slash': ['裂地斩', '断岳斩', '破军斩', '镇岳斩', '天穹断界', '焚天杀', '裂界斩', '万劫兵裁', '烬火无双', '永恒断界'],
    'w-whirl': ['旋风斩', '回风斩', '裂空旋', '八荒旋', '天穹剑域', '陨星剑舞', '碎界风暴', '万刃归宗', '烬火剑诀', '永恒剑域'],
    'w-guard': ['铁壁', '玄甲', '不动岳', '山河障', '天穹圣壁', '赤鳞战甲', '裂界壁垒', '万劫不灭', '烬火神御', '永恒圣壁'],
    'w-rage': ['浴血', '燃魂', '狂战意', '霸王血', '天穹战神', '焚血狂神', '裂界战意', '万劫血誓', '烬火霸主', '永恒战神'],
    'm-fire': ['火球术', '连珠火', '苍炎弹', '陨星火', '天穹烬灭', '焚星焰', '虚空烈焰', '灾星焚界', '时序烬火', '永恒星炎'],
    'm-meteor': ['流星火雨', '焰雨', '天火降临', '焚星雨', '天穹陨界', '星核坠落', '虚空陨星', '焚天灾雨', '纪元终焰', '永恒陨界'],
    'm-ice': ['冰霜护甲', '寒冰障', '霜华镜', '绝对零域', '天穹冰封神域', '极寒星盾', '虚空冰棱', '万载封印', '时序冰棺', '永恒霜域'],
    'm-thunder': ['雷暴', '惊雷', '九霄雷', '万雷引', '天穹神罚', '陨星雷霆', '虚空雷狱', '焚天雷劫', '纪元审判', '永恒神罚'],
    't-talisman': ['灵魂火符', '幽冥火符', '玄灵火符', '太乙神符', '天穹道火', '赤霄灵符', '御宿真火', '造化道印', '无道天符', '永恒道火'],
    't-poison': ['施毒术', '蛊毒术', '百毒阵', '万蛊噬心', '天穹毒域', '蚀骨仙蛊', '虚空毒瘴', '造化腐界', '无道毒经', '永恒毒域'],
    't-summon': ['召唤战魂', '召唤灵将', '召唤玄将', '召唤天尊', '天穹御灵', '太乙灵君', '御宿神将', '造化仙灵', '无道天尊', '永恒道灵'],
    't-heal': ['群体治愈', '回春术', '生生诀', '甘露法雨', '天穹回生', '太乙还魂', '御宿回春', '造化甘露', '无道续命', '永恒回生'],
    'f-fire': ['离焰火符', '赤焰火符', '紫霄火符', '焚天火符', '天穹烬符', '赤霄天火', '幽冥焰篆', '噬界火符', '轮回焚符', '永恒烬符'],
    'f-poison': ['蚀骨毒篆', '腐心毒篆', '百煞毒篆', '万毒天篆', '天穹蚀界', '赤霄毒篆', '幽冥蚀骨', '噬界毒界', '轮回毒篆', '永恒蚀界'],
    'f-skeleton': ['召唤骨架', '召唤铁骨', '召唤玄骨', '召唤骨将', '天穹骨皇', '赤霄骸王', '幽冥骨君', '噬界骸神', '轮回骨帝', '永恒骸皇'],
    'f-renew': ['回春灵符', '续命灵符', '青木灵符', '太清灵符', '天穹生符', '赤霄生篆', '幽冥还魂', '噬界回生', '轮回续命', '永恒生符']
  });

  /** 增益效果定义（百分比）。 */
  const BUFFS = Object.freeze({
    guard: Object.freeze({ name: '铁壁', dmgRed: 35, color: '#ffd166' }),
    rage: Object.freeze({ name: '浴血', atk: 25, lifesteal: 20, color: '#ff4d6a' }),
    ice: Object.freeze({ name: '冰霜护甲', dmgRed: 30, slow: 0.5, color: '#7fd8ff' })
  });

  /**
   * 敌方固定落点技能。power 为怪物攻击倍率，windup 是可供走位的真实读秒。
   * 怪物通过 skills 引用本表；Node 测试可直接校验引用与冻结状态。
   */
  const ENEMY_SKILLS = Object.freeze({
    packHowl: Object.freeze({ id: 'packHowl', name: '狼王扑杀', cd: 7, windup: 1.6, radius: 92, power: 1.25, color: '#f4d58a' }),
    corpseBurst: Object.freeze({ id: 'corpseBurst', name: '尸毒爆葬', cd: 8, windup: 1.8, radius: 110, power: 1.35, color: '#b978d6' }),
    venomPool: Object.freeze({ id: 'venomPool', name: '毒蛟涎潭', cd: 7.5, windup: 1.5, radius: 105, power: 1.2, color: '#65d9a0' }),
    dragonBreath: Object.freeze({ id: 'dragonBreath', name: '炎龙吐息', cd: 8, windup: 2, radius: 132, power: 1.5, color: '#ff7a59' }),
    frostTomb: Object.freeze({ id: 'frostTomb', name: '冰封神碑', cd: 8.5, windup: 2.1, radius: 125, power: 1.45, color: '#7fd8ff' }),
    abyssCrash: Object.freeze({ id: 'abyssCrash', name: '魔君坠击', cd: 7, windup: 1.7, radius: 118, power: 1.55, color: '#ff4d6a' }),
    steelOverrun: Object.freeze({ id: 'steelOverrun', name: '机库碾压', cd: 6.5, windup: 1.4, radius: 92, power: 1.25, color: '#65d9d0' }),
    protocolNova: Object.freeze({ id: 'protocolNova', name: '试作新星', cd: 7.5, windup: 1.8, radius: 120, power: 1.35, color: '#65d9d0' }),
    bladeSeal: Object.freeze({ id: 'bladeSeal', name: '幻影剑狱', cd: 6.8, windup: 1.6, radius: 100, power: 1.4, color: '#f4d58a' }),
    homePulse: Object.freeze({ id: 'homePulse', name: '断路脉冲', cd: 7.2, windup: 1.5, radius: 105, power: 1.3, color: '#e8e5d8' }),
    lawVerdict: Object.freeze({ id: 'lawVerdict', name: '执律裁决', cd: 7, windup: 2.2, radius: 128, power: 1.55, color: '#f4d58a' }),
    skyRift: Object.freeze({ id: 'skyRift', name: '天穹裂刑', cd: 6.5, windup: 2, radius: 140, power: 1.65, color: '#65d9d0' }),
    starDecree: Object.freeze({ id: 'starDecree', name: '星神敕令', cd: 8, windup: 2.2, radius: 150, power: 1.7, color: '#b9e2ff' }),
    demonPact: Object.freeze({ id: 'demonPact', name: '渊魔契约', cd: 7.5, windup: 1.8, radius: 125, power: 1.6, color: '#ff3d6e' }),
    nameErasure: Object.freeze({ id: 'nameErasure', name: '抹名·终焉', cd: 9, windup: 2.2, radius: 165, power: 1.9, color: '#e8e5d8' }),
    // —— 三周目：零号执行者与「最优解」的具象化技能 ——
    echoDecree: Object.freeze({ id: 'echoDecree', name: '回声敕令', cd: 8.5, windup: 2.1, radius: 155, power: 1.8, color: '#c9a0ff' }),
    optimumCut: Object.freeze({ id: 'optimumCut', name: '最优解裁剪', cd: 6.8, windup: 1.6, radius: 118, power: 1.65, color: '#8ab4ff' }),
    chorusWail: Object.freeze({ id: 'chorusWail', name: '众声哀鸣', cd: 9.5, windup: 2.2, radius: 178, power: 2, color: '#ffe9a8' }),
    titanFall: Object.freeze({ id: 'titanFall', name: '吞光坠界', cd: 6, windup: 2.2, radius: 150, power: 1.75, color: '#d14f91' }),
    generalCleave: Object.freeze({ id: 'generalCleave', name: '王城断军斩', cd: 7.2, windup: 1.8, radius: 118, power: 1.5, color: '#ffd166' }),
    emberLunge: Object.freeze({ id: 'emberLunge', name: '烈焰扑咬', cd: 7, windup: 1.2, radius: 78, power: 1.15, color: '#ff8a5c' }),
    moltenSlam: Object.freeze({ id: 'moltenSlam', name: '熔岩重锤', cd: 8, windup: 1.5, radius: 92, power: 1.25, color: '#e2563c' }),
    hellfire: Object.freeze({ id: 'hellfire', name: '炎魔火域', cd: 7.5, windup: 1.4, radius: 105, power: 1.2, color: '#ff9a3c' }),
    frostBite: Object.freeze({ id: 'frostBite', name: '霜牙突袭', cd: 6.5, windup: 1.1, radius: 74, power: 1.1, color: '#c9e8ff' }),
    iceQuake: Object.freeze({ id: 'iceQuake', name: '冰原震荡', cd: 8, windup: 1.6, radius: 96, power: 1.25, color: '#9fd4ff' }),
    snowSigil: Object.freeze({ id: 'snowSigil', name: '雪女冰符', cd: 7, windup: 1.4, radius: 100, power: 1.2, color: '#c9e8ff' }),
    abyssSlash: Object.freeze({ id: 'abyssSlash', name: '深渊断斩', cd: 6.5, windup: 1.2, radius: 86, power: 1.25, color: '#b978d6' }),
    voidHex: Object.freeze({ id: 'voidHex', name: '虚空咒印', cd: 7.5, windup: 1.5, radius: 108, power: 1.3, color: '#d64fb0' }),
    demonShock: Object.freeze({ id: 'demonShock', name: '魔兵震击', cd: 7, windup: 1.3, radius: 94, power: 1.3, color: '#c43a4f' }),
    guardCharge: Object.freeze({ id: 'guardCharge', name: '守门冲锋', cd: 7, windup: 1.2, radius: 82, power: 1.2, color: '#d6b56d' }),
    rebelBomb: Object.freeze({ id: 'rebelBomb', name: '反扑震雷', cd: 7.5, windup: 1.4, radius: 92, power: 1.25, color: '#ff8a5c' }),
    // —— 二转至十转：轮回十图专属技能（普通怪读条 1.1-1.6，首领 1.4-2.2，保留手机反应窗口）——
    emberSpark: Object.freeze({ id: 'emberSpark', name: '烬火飞溅', cd: 7, windup: 1.2, radius: 84, power: 1.3, color: '#ff9a3c' }),
    slagLash: Object.freeze({ id: 'slagLash', name: '熔渣鞭击', cd: 7.5, windup: 1.4, radius: 96, power: 1.35, color: '#e2563c' }),
    forgeBurst: Object.freeze({ id: 'forgeBurst', name: '熔炉喷发', cd: 8, windup: 1.6, radius: 108, power: 1.4, color: '#ff7a59' }),
    furnaceCrucible: Object.freeze({ id: 'furnaceCrucible', name: '熔神炼狱', cd: 7, windup: 2, radius: 136, power: 1.7, color: '#ff5a36' }),
    iceSplinter: Object.freeze({ id: 'iceSplinter', name: '冰棱刺', cd: 7, windup: 1.2, radius: 86, power: 1.35, color: '#d6f0ff' }),
    glacialSweep: Object.freeze({ id: 'glacialSweep', name: '冰川横扫', cd: 7.5, windup: 1.4, radius: 98, power: 1.4, color: '#9fd4ff' }),
    frostNova: Object.freeze({ id: 'frostNova', name: '霜华绽放', cd: 8, windup: 1.6, radius: 110, power: 1.45, color: '#c9e8ff' }),
    eternalWinter: Object.freeze({ id: 'eternalWinter', name: '永冬封界', cd: 7.5, windup: 2.1, radius: 138, power: 1.75, color: '#7fd8ff' }),
    arcBolt: Object.freeze({ id: 'arcBolt', name: '电弧', cd: 7, windup: 1.2, radius: 88, power: 1.4, color: '#c9a0ff' }),
    thunderCrash: Object.freeze({ id: 'thunderCrash', name: '雷撞', cd: 7.5, windup: 1.4, radius: 100, power: 1.45, color: '#8a6ad0' }),
    galeCut: Object.freeze({ id: 'galeCut', name: '风刃', cd: 8, windup: 1.6, radius: 112, power: 1.5, color: '#b48aff' }),
    stormJudgment: Object.freeze({ id: 'stormJudgment', name: '雷霆审判', cd: 7, windup: 2, radius: 140, power: 1.8, color: '#a878ff' }),
    bloodRend: Object.freeze({ id: 'bloodRend', name: '裂血', cd: 7, windup: 1.2, radius: 90, power: 1.45, color: '#ff5a6e' }),
    fangDive: Object.freeze({ id: 'fangDive', name: '獠牙俯冲', cd: 7.5, windup: 1.4, radius: 102, power: 1.5, color: '#e23a5a' }),
    crimsonHowl: Object.freeze({ id: 'crimsonHowl', name: '猩红嚎叫', cd: 8, windup: 1.6, radius: 114, power: 1.55, color: '#c43a4f' }),
    bloodMoonRise: Object.freeze({ id: 'bloodMoonRise', name: '血月升起', cd: 7.5, windup: 2.1, radius: 142, power: 1.85, color: '#ff3d6e' }),
    meteorShard: Object.freeze({ id: 'meteorShard', name: '陨星碎片', cd: 7, windup: 1.2, radius: 92, power: 1.5, color: '#a8d8ff' }),
    astralBeam: Object.freeze({ id: 'astralBeam', name: '星辉光束', cd: 7.5, windup: 1.4, radius: 104, power: 1.55, color: '#6a9ad0' }),
    voidDust: Object.freeze({ id: 'voidDust', name: '虚空尘', cd: 8, windup: 1.6, radius: 116, power: 1.6, color: '#c9e8ff' }),
    stellarCollapse: Object.freeze({ id: 'stellarCollapse', name: '星辰坍缩', cd: 7, windup: 2, radius: 144, power: 1.9, color: '#8ab4ff' }),
    blightSpore: Object.freeze({ id: 'blightSpore', name: '腐孢', cd: 7, windup: 1.2, radius: 94, power: 1.55, color: '#9ada6a' }),
    toxicCoil: Object.freeze({ id: 'toxicCoil', name: '毒藤缠绕', cd: 7.5, windup: 1.4, radius: 106, power: 1.6, color: '#6a9a38' }),
    miasma: Object.freeze({ id: 'miasma', name: '瘴气', cd: 8, windup: 1.6, radius: 118, power: 1.65, color: '#b4e878' }),
    holyRot: Object.freeze({ id: 'holyRot', name: '圣腐审判', cd: 7.5, windup: 2.1, radius: 146, power: 1.95, color: '#7ad84a' }),
    timeShard: Object.freeze({ id: 'timeShard', name: '时序碎片', cd: 7, windup: 1.2, radius: 96, power: 1.6, color: '#e8d08a' }),
    rewindSlash: Object.freeze({ id: 'rewindSlash', name: '逆流斩', cd: 7.5, windup: 1.4, radius: 108, power: 1.65, color: '#b49a5a' }),
    clockPulse: Object.freeze({ id: 'clockPulse', name: '钟摆脉冲', cd: 8, windup: 1.6, radius: 120, power: 1.7, color: '#d6c08a' }),
    eraCollapse: Object.freeze({ id: 'eraCollapse', name: '纪元崩塌', cd: 7, windup: 2, radius: 148, power: 2, color: '#ffe9a8' }),
    voidWave: Object.freeze({ id: 'voidWave', name: '虚空波', cd: 7, windup: 1.2, radius: 98, power: 1.65, color: '#b478f0' }),
    echoStrike: Object.freeze({ id: 'echoStrike', name: '回响击', cd: 7.5, windup: 1.4, radius: 110, power: 1.7, color: '#6a4a98' }),
    nullField: Object.freeze({ id: 'nullField', name: '虚无场', cd: 8, windup: 1.6, radius: 122, power: 1.75, color: '#c9a0ff' }),
    silentEnd: Object.freeze({ id: 'silentEnd', name: '寂灭终章', cd: 7.5, windup: 2.2, radius: 150, power: 2.1, color: '#9a5cf0' }),
    skyLance: Object.freeze({ id: 'skyLance', name: '天穹枪', cd: 7, windup: 1.2, radius: 100, power: 1.7, color: '#ffe9a8' }),
    sunflare: Object.freeze({ id: 'sunflare', name: '日耀', cd: 7.5, windup: 1.4, radius: 112, power: 1.75, color: '#d6b56d' }),
    decree: Object.freeze({ id: 'decree', name: '神谕', cd: 8, windup: 1.6, radius: 124, power: 1.8, color: '#f4d58a' }),
    throneVerdict: Object.freeze({ id: 'throneVerdict', name: '王座裁决', cd: 7.5, windup: 2.2, radius: 150, power: 2.2, color: '#ffd166' }),

    /*
     * 侠客 AI 职业技能。与野怪共用读条 / 固定落点 / 可躲避机制，
     * 但按职业分工：武者近战压制、术士远程爆发、道士召唤续航、符师毒符控场。
     * kind 决定结算方式；skillRef 指向同源玩家技能，展示名随转生阶位进阶。
     * 所有 windup 均 >= 0.9 秒，手机上仍可看清预警并走位。
     */
    aiWarSlash: Object.freeze({ id: 'aiWarSlash', name: '裂地斩', cd: 3.2, windup: 0.95, radius: 82, power: 1.8, color: '#ffb066', kind: 'attack', skillRef: 'w-slash' }),
    aiWarWhirl: Object.freeze({ id: 'aiWarWhirl', name: '旋风斩', cd: 8, windup: 1.2, radius: 110, power: 1.35, color: '#ff7a59', kind: 'attack', skillRef: 'w-whirl' }),
    aiWarGuard: Object.freeze({ id: 'aiWarGuard', name: '铁壁', cd: 18, windup: 1, radius: 92, power: 0.35, color: '#ffd166', kind: 'buff', buff: 'guard', skillRef: 'w-guard' }),
    aiWarRage: Object.freeze({ id: 'aiWarRage', name: '浴血', cd: 24, windup: 1.1, radius: 92, power: 0.25, color: '#ff4d6a', kind: 'buff', buff: 'rage', skillRef: 'w-rage' }),
    aiMageFire: Object.freeze({ id: 'aiMageFire', name: '火球术', cd: 2.8, windup: 0.95, radius: 86, power: 1.7, color: '#ff8a3c', kind: 'attack', skillRef: 'm-fire' }),
    aiMageMeteor: Object.freeze({ id: 'aiMageMeteor', name: '流星火雨', cd: 10, windup: 1.6, radius: 132, power: 2.2, color: '#ff6a3c', kind: 'attack', skillRef: 'm-meteor' }),
    aiMageIce: Object.freeze({ id: 'aiMageIce', name: '冰霜护甲', cd: 20, windup: 1.1, radius: 100, power: 0.3, color: '#7fd8ff', kind: 'buff', buff: 'ice', skillRef: 'm-ice' }),
    aiMageThunder: Object.freeze({ id: 'aiMageThunder', name: '雷暴', cd: 17, windup: 1.8, radius: 116, power: 3.4, color: '#c9a2ff', kind: 'attack', skillRef: 'm-thunder' }),
    aiTaoTalisman: Object.freeze({ id: 'aiTaoTalisman', name: '灵魂火符', cd: 2.8, windup: 0.95, radius: 84, power: 1.6, color: '#7ff0c0', kind: 'attack', skillRef: 't-talisman' }),
    aiTaoPoison: Object.freeze({ id: 'aiTaoPoison', name: '施毒术', cd: 10, windup: 1.2, radius: 112, power: 0.6, color: '#9be564', kind: 'attack', dot: 0.5, dotTime: 6, skillRef: 't-poison' }),
    aiTaoSummon: Object.freeze({ id: 'aiTaoSummon', name: '召唤战魂', cd: 30, windup: 1.3, radius: 96, power: 0.65, color: '#58d68d', kind: 'summon', skillRef: 't-summon' }),
    aiTaoHeal: Object.freeze({ id: 'aiTaoHeal', name: '群体治愈', cd: 20, windup: 1.2, radius: 100, power: 0.3, color: '#b9ffcf', kind: 'heal', skillRef: 't-heal' }),
    aiTalFire: Object.freeze({ id: 'aiTalFire', name: '离焰火符', cd: 2.6, windup: 0.95, radius: 84, power: 1.75, color: '#ffb45e', kind: 'attack', skillRef: 'f-fire' }),
    aiTalPoison: Object.freeze({ id: 'aiTalPoison', name: '蚀骨毒篆', cd: 10, windup: 1.2, radius: 118, power: 0.55, color: '#65d9a0', kind: 'attack', dot: 0.5, dotTime: 7, skillRef: 'f-poison' }),
    aiTalSkeleton: Object.freeze({ id: 'aiTalSkeleton', name: '召唤骨架', cd: 30, windup: 1.3, radius: 96, power: 0.72, color: '#d9e7df', kind: 'summon', skillRef: 'f-skeleton' }),
    aiTalRenew: Object.freeze({ id: 'aiTalRenew', name: '回春灵符', cd: 19, windup: 1.1, radius: 100, power: 0.26, color: '#65d9d0', kind: 'heal', skillRef: 'f-renew' })
  });

  /**
   * 地图表。mobs 为该图普通怪 id 列表；boss 为守图首领；
   * needReborn / needLevel 控制解锁；siege 标记攻城专用图。
   */
  const MAPS = Object.freeze([
    Object.freeze({ id: 'town', name: '烬火主城', minLv: 1, maxLv: 999, theme: 'town', safe: true, mobs: [], boss: null, bossRespawn: 0, needReborn: 0, desc: '安全区：药店、铁匠、转生使者与攻城传送使都在这里。' }),
    Object.freeze({ id: 'village', name: '新手村郊野', minLv: 1, maxLv: 12, theme: 'grass', mobs: ['rabbit', 'wolf', 'boar'], boss: 'wolfking', bossRespawn: 150, needReborn: 0, desc: '村外草场，适合初出茅庐的冒险者。' }),
    Object.freeze({ id: 'mine', name: '幽暗矿洞', minLv: 10, maxLv: 28, theme: 'cave', mobs: ['bat', 'zombie', 'skeleton'], boss: 'corpseking', bossRespawn: 170, needReborn: 0, desc: '废弃矿道，亡灵在黑暗中游荡。' }),
    Object.freeze({ id: 'swamp', name: '迷雾沼泽', minLv: 25, maxLv: 48, theme: 'swamp', mobs: ['spider', 'croc', 'shaman'], boss: 'serpent', bossRespawn: 190, needReborn: 0, desc: '毒雾弥漫，虫豸与巫蛊横行。' }),
    Object.freeze({ id: 'canyon', name: '烈焰峡谷', minLv: 45, maxLv: 72, theme: 'lava', mobs: ['lizard', 'golem', 'ifrit'], boss: 'firedragon', bossRespawn: 210, needReborn: 0, desc: '熔岩翻涌的峡谷，火系魔物盘踞。' }),
    Object.freeze({ id: 'snow', name: '冰封雪原', minLv: 70, maxLv: 92, theme: 'snow', mobs: ['snowwolf', 'icegolem', 'snowmaid'], boss: 'icelord', bossRespawn: 230, needReborn: 0, desc: '终年积雪的荒原，寒意刺骨。' }),
    Object.freeze({ id: 'abyss', name: '深渊魔域', minLv: 90, maxLv: 999, theme: 'abyss', mobs: ['knight', 'priest', 'demon'], boss: 'abyssLord', bossRespawn: 260, needReborn: 1, rebornTier: 1, desc: '一转之境：魔物巢穴，深渊魔君在此盘踞。' }),
    // —— 轮回十图：二转至十转，每转一张专属地图，主题、怪物、首领逐层递进 ——
    Object.freeze({ id: 'emberforge', name: '熔火炼狱·二转', minLv: 100, maxLv: 999, theme: 'ember', mobs: ['emberAcolyte', 'slagGolem', 'forgeWarden'], boss: 'emberTyrant', bossRespawn: 285, needReborn: 2, rebornTier: 2, desc: '二转之境：熔炉万年不熄，余烬里锻着上一次轮回的残甲。' }),
    Object.freeze({ id: 'frostcorridor', name: '永冻回廊·三转', minLv: 100, maxLv: 999, theme: 'frost', mobs: ['iceSentinel', 'glacierBeast', 'frostOracle'], boss: 'winterWarden', bossRespawn: 300, needReborn: 3, rebornTier: 3, desc: '三转之境：时间被冻成回廊，永冬守望者守着没人能走过的门。' }),
    Object.freeze({ id: 'stormdeck', name: '雷鸣天台·四转', minLv: 100, maxLv: 999, theme: 'storm', mobs: ['stormPage', 'thunderGolem', 'galeBlade'], boss: 'stormSovereign', bossRespawn: 315, needReborn: 4, rebornTier: 4, desc: '四转之境：天台之上雷云常驻，每一次判决都由雷霆亲手落下。' }),
    Object.freeze({ id: 'bloodmoon', name: '血月荒原·五转', minLv: 100, maxLv: 999, theme: 'blood', mobs: ['bloodAcolyte', 'crimsonWolf', 'moonReaver'], boss: 'bloodMoonKing', bossRespawn: 330, needReborn: 5, rebornTier: 5, desc: '五转之境：血月升起时，荒原上的影子会先于主人苏醒。' }),
    Object.freeze({ id: 'starfall', name: '星骸墓场·六转', minLv: 100, maxLv: 999, theme: 'star', mobs: ['starWisp', 'meteorGolem', 'astralSeer'], boss: 'starDevourer', bossRespawn: 345, needReborn: 6, rebornTier: 6, desc: '六转之境：坠落的星辰在此安葬，噬星者吞下每一段未完的轮回。' }),
    Object.freeze({ id: 'blightemple', name: '腐化圣殿·七转', minLv: 100, maxLv: 999, theme: 'blight', mobs: ['blightMonk', 'rotBeast', 'miasmaWitch'], boss: 'blightSaint', bossRespawn: 360, needReborn: 7, rebornTier: 7, desc: '七转之境：圣殿把祝福与腐败酿成同一种香气，慎辨来者。' }),
    Object.freeze({ id: 'timeruins', name: '时之废墟·八转', minLv: 100, maxLv: 999, theme: 'time', mobs: ['timeShade', 'clockGolem', 'rewindSeer'], boss: 'chronoWarden', bossRespawn: 375, needReborn: 8, rebornTier: 8, desc: '八转之境：废墟里的钟摆倒着走，纪元守望者记录每一次归来。' }),
    Object.freeze({ id: 'voidecho', name: '虚空回响·九转', minLv: 100, maxLv: 999, theme: 'void', mobs: ['voidWisp', 'nullGolem', 'echoSeer'], boss: 'voidSovereign', bossRespawn: 390, needReborn: 9, rebornTier: 9, desc: '九转之境：连光都不肯留下的地方，只剩自己的回响先一步抵达。' }),
    Object.freeze({ id: 'throne', name: '烬火王座·十转', minLv: 100, maxLv: 999, theme: 'throne', mobs: ['skyPage', 'sunGolem', 'decreeHerald'], boss: 'throneDominator', bossRespawn: 420, needReborn: 10, rebornTier: 10, desc: '十转之境：轮回的尽头不是终点，而是把权限还给城市之前的最后一次加冕。' }),
    // —— 二周目：主线第十章完成后开启，星神 / 渊魔 / 终焉三段战场 ——
    Object.freeze({ id: 'starcourt', name: '星神观星台·二周目', minLv: 130, maxLv: 999, theme: 'star', mobs: ['starAcolyte', 'starWarden'], boss: 'starGodEcho', bossRespawn: 450, needReborn: 10, needStory: 10, ngPlus: 1, desc: '二周目：星神在这里宣读新秩序，每个名字后面都跟着一个被批准的结局。' }),
    Object.freeze({ id: 'abyssgate', name: '渊魔裂隙·二周目', minLv: 135, maxLv: 999, theme: 'abyss', mobs: ['demonHerald', 'voidFiend'], boss: 'demonSovereign', bossRespawn: 470, needReborn: 10, needStory: 10, ngPlus: 2, desc: '二周目：恶魔说只要交出名字就能得到力量，裂隙里堆满了没有名字的人。' }),
    Object.freeze({ id: 'endless', name: '无名终焉·二周目', minLv: 150, maxLv: 999, theme: 'void', mobs: ['voidFiend', 'starWarden'], boss: 'nameless', bossRespawn: 520, needReborn: 10, needStory: 14, ngPlus: 3, desc: '二周目终局：星神与恶魔都被它吞下，只剩一个把名字擦掉的安静。' }),
    // —— 三周目：主线第 18 章完成后开启，回声 / 最优解 / 众声四段战场 ——
    Object.freeze({ id: 'echoes', name: '回声之城·三周目', minLv: 170, maxLv: 999, theme: 'star', mobs: ['echoCitizen', 'solutionScribe'], boss: 'zeroMarshal', bossRespawn: 560, needReborn: 10, needStory: 18, ngPlus: 4, desc: '三周目：每个居民都收到一份为你安排好的人生清单，连拒绝都被写成了选项。' }),
    Object.freeze({ id: 'archive', name: '最优解档案库·三周目', minLv: 175, maxLv: 999, theme: 'time', mobs: ['solutionScribe', 'answerGuard'], boss: 'zeroMarshal', bossRespawn: 580, needReborn: 10, needStory: 18, ngPlus: 5, desc: '三周目：零号把所有痛苦都计算成可消除项，也把每一次“不”从档案中删掉。' }),
    Object.freeze({ id: 'zerocore', name: '零号中枢·三周目', minLv: 180, maxLv: 999, theme: 'void', mobs: ['answerGuard', 'echoCitizen'], boss: 'zeroExecutor', bossRespawn: 600, needReborn: 10, needStory: 20, ngPlus: 6, desc: '三周目：没有私心的执行者在此推演一切，它唯一的错误是不允许你犯错。' }),
    Object.freeze({ id: 'chorus', name: '众声终局·三周目', minLv: 190, maxLv: 999, theme: 'throne', mobs: ['answerGuard', 'solutionScribe'], boss: 'chorusSovereign', bossRespawn: 640, needReborn: 10, needStory: 23, ngPlus: 7, desc: '三周目终局：所有被安排好的人生叠成一个声音，它问你凭什么让别人痛苦地自由。' }),
    Object.freeze({ id: 'citadel', name: '赤霄王城', minLv: 60, maxLv: 999, theme: 'citadel', mobs: [], boss: null, bossRespawn: 0, needReborn: 1, siege: true, desc: '攻城战专用地图：破门、斩将、夺旗、守城。' })
  ]);
  const MAP_BY_ID = Object.freeze(Object.fromEntries(MAPS.map((m) => [m.id, m])));

  /**
   * 怪物模板。lv 为基准等级；hpMul / atkMul / defMul / expMul 为倍率；
   * rank：normal / elite / boss；range 0 为近战。
   */
  const MONSTERS = Object.freeze({
    rabbit: Object.freeze({ name: '草兔', lv: 2, rank: 'normal', shape: 'beast', color: '#a9d48a', size: 0.8, hpMul: 0.8, atkMul: 0.8 }),
    wolf: Object.freeze({ name: '荒原狼', lv: 5, rank: 'normal', shape: 'beast', color: '#8d99ae', size: 1.0, hpMul: 1, atkMul: 1 }),
    boar: Object.freeze({ name: '獠牙野猪', lv: 9, rank: 'normal', shape: 'beast', color: '#a0744f', size: 1.1, hpMul: 1.2, atkMul: 1.05 }),
    wolfking: Object.freeze({ name: '荒原狼王', lv: 12, rank: 'boss', shape: 'beast', color: '#e0e6f5', size: 1.8, hpMul: 5, atkMul: 1.4, defMul: 1.4, expMul: 8, skills: Object.freeze(['packHowl']) }),
    bat: Object.freeze({ name: '矿洞蝙蝠', lv: 12, rank: 'normal', shape: 'flyer', color: '#7a6aa8', size: 0.85, hpMul: 0.85, atkMul: 1.05 }),
    zombie: Object.freeze({ name: '矿工僵尸', lv: 17, rank: 'normal', shape: 'undead', color: '#7fa37a', size: 1.0, hpMul: 1.15, atkMul: 0.95 }),
    skeleton: Object.freeze({ name: '持盾骷髅', lv: 23, rank: 'normal', shape: 'undead', color: '#d8d2c4', size: 1.05, hpMul: 1.1, atkMul: 1.1 }),
    corpseking: Object.freeze({ name: '矿洞尸王', lv: 27, rank: 'boss', shape: 'undead', color: '#8b5fd6', size: 1.9, hpMul: 5.2, atkMul: 1.45, defMul: 1.5, expMul: 9, skills: Object.freeze(['corpseBurst']) }),
    spider: Object.freeze({ name: '毒沼蜘蛛', lv: 28, rank: 'normal', shape: 'insect', color: '#7d8c3a', size: 1.0, hpMul: 0.95, atkMul: 1.1 }),
    croc: Object.freeze({ name: '沼泽巨鳄', lv: 34, rank: 'normal', shape: 'beast', color: '#4f7a5a', size: 1.2, hpMul: 1.3, atkMul: 1.05 }),
    shaman: Object.freeze({ name: '巫蛊祭司', lv: 41, rank: 'normal', shape: 'caster', color: '#a35fd6', size: 1.0, hpMul: 0.9, atkMul: 1.2, range: 190 }),
    serpent: Object.freeze({ name: '毒蛟', lv: 46, rank: 'boss', shape: 'dragon', color: '#5fd68d', size: 2.0, hpMul: 5.4, atkMul: 1.5, defMul: 1.5, expMul: 10, skills: Object.freeze(['venomPool']) }),
    lizard: Object.freeze({ name: '火焰蜥蜴', lv: 48, rank: 'normal', shape: 'beast', color: '#e2563c', size: 1.05, hpMul: 1.05, atkMul: 1.1, skills: Object.freeze(['emberLunge']) }),
    golem: Object.freeze({ name: '熔岩巨像', lv: 57, rank: 'normal', shape: 'golem', color: '#c9502f', size: 1.3, hpMul: 1.45, atkMul: 1.0, defMul: 1.4, skills: Object.freeze(['moltenSlam']) }),
    ifrit: Object.freeze({ name: '炎魔', lv: 66, rank: 'normal', shape: 'caster', color: '#ff9a3c', size: 1.1, hpMul: 1.0, atkMul: 1.25, range: 200, skills: Object.freeze(['hellfire']) }),
    firedragon: Object.freeze({ name: '炎龙王', lv: 70, rank: 'boss', shape: 'dragon', color: '#ff5a36', size: 2.1, hpMul: 5.6, atkMul: 1.55, defMul: 1.6, expMul: 11, skills: Object.freeze(['dragonBreath']) }),
    snowwolf: Object.freeze({ name: '雪原白狼', lv: 73, rank: 'normal', shape: 'beast', color: '#e6f0ff', size: 1.05, hpMul: 1.05, atkMul: 1.15, skills: Object.freeze(['frostBite']) }),
    icegolem: Object.freeze({ name: '冰霜巨像', lv: 81, rank: 'normal', shape: 'golem', color: '#9fd4ff', size: 1.35, hpMul: 1.5, atkMul: 1.05, defMul: 1.5, skills: Object.freeze(['iceQuake']) }),
    snowmaid: Object.freeze({ name: '雪女', lv: 88, rank: 'normal', shape: 'caster', color: '#c9e8ff', size: 1.05, hpMul: 0.95, atkMul: 1.3, range: 205, skills: Object.freeze(['snowSigil']) }),
    icelord: Object.freeze({ name: '冰霜领主', lv: 92, rank: 'boss', shape: 'golem', color: '#6fc3ff', size: 2.1, hpMul: 5.8, atkMul: 1.6, defMul: 1.7, expMul: 12, skills: Object.freeze(['frostTomb']) }),
    knight: Object.freeze({ name: '深渊骑士', lv: 94, rank: 'normal', shape: 'undead', color: '#6b4fa8', size: 1.15, hpMul: 1.3, atkMul: 1.15, skills: Object.freeze(['abyssSlash']) }),
    priest: Object.freeze({ name: '魔化祭司', lv: 102, rank: 'normal', shape: 'caster', color: '#d64fb0', size: 1.05, hpMul: 1.0, atkMul: 1.35, range: 210, skills: Object.freeze(['voidHex']) }),
    demon: Object.freeze({ name: '深渊魔兵', lv: 112, rank: 'normal', shape: 'demon', color: '#c43a4f', size: 1.25, hpMul: 1.35, atkMul: 1.25, skills: Object.freeze(['demonShock']) }),
    abyssLord: Object.freeze({ name: '深渊魔君', lv: 120, rank: 'boss', shape: 'demon', color: '#ff3d6e', size: 2.3, hpMul: 6.2, atkMul: 1.7, defMul: 1.8, expMul: 14, skills: Object.freeze(['abyssCrash']) }),
    // —— 科技主城原创主线与世界事件单位 ——
    hangarGuard: Object.freeze({ name: '机库门卫', lv: 28, rank: 'boss', shape: 'golem', color: '#65d9d0', size: 1.8, hpMul: 5, atkMul: 1.3, expMul: 7, skills: Object.freeze(['steelOverrun']) }),
    prototype: Object.freeze({ name: '魔神试作体', lv: 42, rank: 'boss', shape: 'golem', color: '#65d9d0', size: 2.1, hpMul: 6, atkMul: 1.4, expMul: 8, skills: Object.freeze(['protocolNova']) }),
    swordPhantom: Object.freeze({ name: '执剑幻影', lv: 62, rank: 'boss', shape: 'undead', color: '#d6b56d', size: 1.7, hpMul: 5.5, atkMul: 1.45, expMul: 8, skills: Object.freeze(['bladeSeal']) }),
    houseBreaker: Object.freeze({ name: '住宅断路兽', lv: 70, rank: 'boss', shape: 'beast', color: '#e8e5d8', size: 1.8, hpMul: 5.5, atkMul: 1.4, expMul: 8, skills: Object.freeze(['homePulse']) }),
    towerExecutor: Object.freeze({ name: '北塔执律官', lv: 98, rank: 'boss', shape: 'caster', color: '#d6b56d', size: 1.9, hpMul: 6, atkMul: 1.5, expMul: 10, skills: Object.freeze(['lawVerdict']) }),
    skyExecutioner: Object.freeze({ name: '天穹执刑者', lv: 118, rank: 'boss', shape: 'golem', color: '#65d9d0', size: 2.4, hpMul: 7, atkMul: 1.6, expMul: 12, skills: Object.freeze(['skyRift']) }),
    worldTitan: Object.freeze({ name: '界壁吞光者', lv: 100, rank: 'boss', shape: 'demon', color: '#d14f91', size: 2.8, hpMul: 9, atkMul: 1.4, expMul: 1, skills: Object.freeze(['titanFall']) }),
    // —— 二周目：星神 / 渊魔 / 终焉 ——
    starAcolyte: Object.freeze({ name: '星神侍者', lv: 130, rank: 'normal', shape: 'caster', color: '#b9e2ff', size: 1.1, hpMul: 1.5, atkMul: 1.4, range: 230, skills: Object.freeze(['voidHex']) }),
    starWarden: Object.freeze({ name: '星轨守卫', lv: 135, rank: 'normal', shape: 'golem', color: '#8ab4ff', size: 1.4, hpMul: 1.9, atkMul: 1.3, defMul: 1.6, skills: Object.freeze(['demonShock']) }),
    starGodEcho: Object.freeze({ name: '星神投影', lv: 150, rank: 'boss', shape: 'caster', color: '#e8f4ff', size: 2.6, hpMul: 8.5, atkMul: 1.9, defMul: 1.8, expMul: 20, skills: Object.freeze(['starDecree', 'skyRift']) }),
    demonHerald: Object.freeze({ name: '渊魔传令官', lv: 130, rank: 'normal', shape: 'demon', color: '#ff6b7a', size: 1.2, hpMul: 1.5, atkMul: 1.5, range: 180, skills: Object.freeze(['voidHex']) }),
    voidFiend: Object.freeze({ name: '噬名魔', lv: 138, rank: 'normal', shape: 'demon', color: '#7a1f3a', size: 1.3, hpMul: 2, atkMul: 1.45, skills: Object.freeze(['demonShock']) }),
    demonSovereign: Object.freeze({ name: '渊狱君王', lv: 152, rank: 'boss', shape: 'demon', color: '#ff3d6e', size: 2.8, hpMul: 9, atkMul: 2, defMul: 1.9, expMul: 22, skills: Object.freeze(['demonPact', 'abyssCrash']) }),
    nameless: Object.freeze({ name: '无名·终焉之主', lv: 160, rank: 'boss', shape: 'caster', color: '#e8e5d8', size: 3.1, hpMul: 12, atkMul: 2.1, defMul: 2, expMul: 30, skills: Object.freeze(['nameErasure', 'starDecree', 'abyssCrash']) }),
    // —— 三周目：回声纪元 / 零号执行者 / 众声之主 ——
    echoCitizen: Object.freeze({ name: '回声居民', lv: 165, rank: 'normal', shape: 'caster', color: '#c9a0ff', size: 1.15, hpMul: 1.7, atkMul: 1.5, range: 200, skills: Object.freeze(['optimumCut']) }),
    solutionScribe: Object.freeze({ name: '最优解书记', lv: 170, rank: 'normal', shape: 'caster', color: '#8ab4ff', size: 1.2, hpMul: 1.8, atkMul: 1.5, range: 220, skills: Object.freeze(['optimumCut']) }),
    answerGuard: Object.freeze({ name: '回答卫兵', lv: 175, rank: 'normal', shape: 'golem', color: '#ffe9a8', size: 1.4, hpMul: 2.1, atkMul: 1.45, defMul: 1.7, skills: Object.freeze(['optimumCut']) }),
    zeroMarshal: Object.freeze({ name: '零号执法官', lv: 178, rank: 'boss', shape: 'golem', color: '#d6b56d', size: 2.5, hpMul: 8.8, atkMul: 1.95, defMul: 1.9, expMul: 24, skills: Object.freeze(['optimumCut', 'skyRift']) }),
    zeroExecutor: Object.freeze({ name: '零号执行者', lv: 185, rank: 'boss', shape: 'caster', color: '#e8e5d8', size: 2.9, hpMul: 10.5, atkMul: 2.15, defMul: 2.05, expMul: 28, skills: Object.freeze(['echoDecree', 'nameErasure', 'optimumCut']) }),
    chorusSovereign: Object.freeze({ name: '众声·回响之主', lv: 195, rank: 'boss', shape: 'caster', color: '#ffe9a8', size: 3.3, hpMul: 14, atkMul: 2.25, defMul: 2.15, expMul: 36, skills: Object.freeze(['chorusWail', 'echoDecree', 'nameErasure']) }),
    // —— 攻城战专用守军 ——
    sguard: Object.freeze({ name: '城门守卫', lv: 70, rank: 'normal', shape: 'undead', color: '#d6b56d', size: 1.1, hpMul: 1.6, atkMul: 1.2, skills: Object.freeze(['guardCharge']) }),
    sgeneral: Object.freeze({ name: '守城将军', lv: 80, rank: 'boss', shape: 'demon', color: '#ffd166', size: 2.1, hpMul: 4.5, atkMul: 1.5, defMul: 1.6, expMul: 6, skills: Object.freeze(['generalCleave']) }),
    srebel: Object.freeze({ name: '反扑军士', lv: 75, rank: 'normal', shape: 'undead', color: '#ff8a5c', size: 1.1, hpMul: 1.4, atkMul: 1.25, skills: Object.freeze(['rebelBomb']) }),
    // —— 轮回十图：二转至十转专属怪物，每图 3 普通 + 1 首领，等级与倍率逐层递进 ——
    emberAcolyte: Object.freeze({ name: '烬火侍从', lv: 128, rank: 'normal', shape: 'caster', color: '#ff9a3c', size: 1.1, hpMul: 1.4, atkMul: 1.3, range: 205, skills: Object.freeze(['emberSpark']) }),
    slagGolem: Object.freeze({ name: '熔渣巨像', lv: 140, rank: 'normal', shape: 'golem', color: '#e2563c', size: 1.35, hpMul: 1.55, atkMul: 1.2, defMul: 1.5, skills: Object.freeze(['slagLash']) }),
    forgeWarden: Object.freeze({ name: '熔炉守卫', lv: 152, rank: 'normal', shape: 'demon', color: '#ff7a59', size: 1.25, hpMul: 1.5, atkMul: 1.4, skills: Object.freeze(['forgeBurst']) }),
    emberTyrant: Object.freeze({ name: '熔火暴君', lv: 160, rank: 'boss', shape: 'demon', color: '#ff5a36', size: 2.35, hpMul: 6.6, atkMul: 1.75, defMul: 1.9, expMul: 16, skills: Object.freeze(['furnaceCrucible']) }),
    iceSentinel: Object.freeze({ name: '寒霜哨兵', lv: 166, rank: 'normal', shape: 'undead', color: '#d6f0ff', size: 1.15, hpMul: 1.45, atkMul: 1.35, skills: Object.freeze(['iceSplinter']) }),
    glacierBeast: Object.freeze({ name: '冰川巨兽', lv: 180, rank: 'normal', shape: 'beast', color: '#9fd4ff', size: 1.4, hpMul: 1.6, atkMul: 1.3, defMul: 1.55, skills: Object.freeze(['glacialSweep']) }),
    frostOracle: Object.freeze({ name: '霜语先知', lv: 194, rank: 'normal', shape: 'caster', color: '#c9e8ff', size: 1.1, hpMul: 1.35, atkMul: 1.45, range: 215, skills: Object.freeze(['frostNova']) }),
    winterWarden: Object.freeze({ name: '永冬守望者', lv: 205, rank: 'boss', shape: 'golem', color: '#7fd8ff', size: 2.4, hpMul: 6.9, atkMul: 1.8, defMul: 2, expMul: 17, skills: Object.freeze(['eternalWinter']) }),
    stormPage: Object.freeze({ name: '雷鸣侍从', lv: 212, rank: 'normal', shape: 'flyer', color: '#c9a0ff', size: 1.05, hpMul: 1.4, atkMul: 1.4, skills: Object.freeze(['arcBolt']) }),
    thunderGolem: Object.freeze({ name: '雷霆巨像', lv: 226, rank: 'normal', shape: 'golem', color: '#8a6ad0', size: 1.45, hpMul: 1.6, atkMul: 1.35, defMul: 1.6, skills: Object.freeze(['thunderCrash']) }),
    galeBlade: Object.freeze({ name: '风刃行者', lv: 240, rank: 'normal', shape: 'caster', color: '#b48aff', size: 1.1, hpMul: 1.4, atkMul: 1.5, range: 220, skills: Object.freeze(['galeCut']) }),
    stormSovereign: Object.freeze({ name: '雷霆君主', lv: 252, rank: 'boss', shape: 'demon', color: '#a878ff', size: 2.45, hpMul: 7.2, atkMul: 1.85, defMul: 2.05, expMul: 18, skills: Object.freeze(['stormJudgment']) }),
    bloodAcolyte: Object.freeze({ name: '血月信徒', lv: 260, rank: 'normal', shape: 'caster', color: '#ff5a6e', size: 1.1, hpMul: 1.45, atkMul: 1.45, range: 220, skills: Object.freeze(['bloodRend']) }),
    crimsonWolf: Object.freeze({ name: '猩红魔狼', lv: 274, rank: 'normal', shape: 'beast', color: '#e23a5a', size: 1.25, hpMul: 1.5, atkMul: 1.5, skills: Object.freeze(['fangDive']) }),
    moonReaver: Object.freeze({ name: '血月掠夺者', lv: 288, rank: 'normal', shape: 'undead', color: '#c43a4f', size: 1.3, hpMul: 1.55, atkMul: 1.55, skills: Object.freeze(['crimsonHowl']) }),
    bloodMoonKing: Object.freeze({ name: '血月君王', lv: 300, rank: 'boss', shape: 'demon', color: '#ff3d6e', size: 2.5, hpMul: 7.5, atkMul: 1.9, defMul: 2.1, expMul: 19, skills: Object.freeze(['bloodMoonRise']) }),
    starWisp: Object.freeze({ name: '星骸游魂', lv: 308, rank: 'normal', shape: 'flyer', color: '#a8d8ff', size: 1.05, hpMul: 1.45, atkMul: 1.5, skills: Object.freeze(['meteorShard']) }),
    meteorGolem: Object.freeze({ name: '陨星巨像', lv: 322, rank: 'normal', shape: 'golem', color: '#6a9ad0', size: 1.5, hpMul: 1.65, atkMul: 1.4, defMul: 1.7, skills: Object.freeze(['astralBeam']) }),
    astralSeer: Object.freeze({ name: '星辉先知', lv: 336, rank: 'normal', shape: 'caster', color: '#c9e8ff', size: 1.1, hpMul: 1.4, atkMul: 1.6, range: 225, skills: Object.freeze(['voidDust']) }),
    starDevourer: Object.freeze({ name: '噬星者', lv: 348, rank: 'boss', shape: 'dragon', color: '#8ab4ff', size: 2.55, hpMul: 7.8, atkMul: 1.95, defMul: 2.2, expMul: 20, skills: Object.freeze(['stellarCollapse']) }),
    blightMonk: Object.freeze({ name: '腐化僧侣', lv: 356, rank: 'normal', shape: 'caster', color: '#9ada6a', size: 1.1, hpMul: 1.5, atkMul: 1.55, range: 225, skills: Object.freeze(['blightSpore']) }),
    rotBeast: Object.freeze({ name: '腐化兽', lv: 370, rank: 'normal', shape: 'beast', color: '#6a9a38', size: 1.35, hpMul: 1.6, atkMul: 1.6, skills: Object.freeze(['toxicCoil']) }),
    miasmaWitch: Object.freeze({ name: '瘴气巫师', lv: 384, rank: 'normal', shape: 'caster', color: '#b4e878', size: 1.1, hpMul: 1.45, atkMul: 1.65, range: 230, skills: Object.freeze(['miasma']) }),
    blightSaint: Object.freeze({ name: '腐化圣徒', lv: 396, rank: 'boss', shape: 'undead', color: '#7ad84a', size: 2.6, hpMul: 8.1, atkMul: 2, defMul: 2.25, expMul: 21, skills: Object.freeze(['holyRot']) }),
    timeShade: Object.freeze({ name: '时序残影', lv: 404, rank: 'normal', shape: 'undead', color: '#e8d08a', size: 1.15, hpMul: 1.5, atkMul: 1.6, skills: Object.freeze(['timeShard']) }),
    clockGolem: Object.freeze({ name: '时钟巨像', lv: 418, rank: 'normal', shape: 'golem', color: '#b49a5a', size: 1.5, hpMul: 1.7, atkMul: 1.5, defMul: 1.8, skills: Object.freeze(['rewindSlash']) }),
    rewindSeer: Object.freeze({ name: '逆流先知', lv: 432, rank: 'normal', shape: 'caster', color: '#d6c08a', size: 1.1, hpMul: 1.45, atkMul: 1.7, range: 230, skills: Object.freeze(['clockPulse']) }),
    chronoWarden: Object.freeze({ name: '纪元守望者', lv: 444, rank: 'boss', shape: 'golem', color: '#ffe9a8', size: 2.65, hpMul: 8.4, atkMul: 2.05, defMul: 2.35, expMul: 22, skills: Object.freeze(['eraCollapse']) }),
    voidWisp: Object.freeze({ name: '虚空幽火', lv: 452, rank: 'normal', shape: 'flyer', color: '#b478f0', size: 1.1, hpMul: 1.5, atkMul: 1.65, skills: Object.freeze(['voidWave']) }),
    nullGolem: Object.freeze({ name: '虚无巨像', lv: 466, rank: 'normal', shape: 'golem', color: '#6a4a98', size: 1.55, hpMul: 1.7, atkMul: 1.6, defMul: 1.85, skills: Object.freeze(['echoStrike']) }),
    echoSeer: Object.freeze({ name: '回响先知', lv: 480, rank: 'normal', shape: 'caster', color: '#c9a0ff', size: 1.1, hpMul: 1.5, atkMul: 1.75, range: 235, skills: Object.freeze(['nullField']) }),
    voidSovereign: Object.freeze({ name: '虚空君主', lv: 492, rank: 'boss', shape: 'demon', color: '#9a5cf0', size: 2.7, hpMul: 8.7, atkMul: 2.1, defMul: 2.4, expMul: 23, skills: Object.freeze(['silentEnd']) }),
    skyPage: Object.freeze({ name: '天穹侍从', lv: 500, rank: 'normal', shape: 'caster', color: '#ffe9a8', size: 1.15, hpMul: 1.55, atkMul: 1.7, range: 235, skills: Object.freeze(['skyLance']) }),
    sunGolem: Object.freeze({ name: '日耀巨像', lv: 514, rank: 'normal', shape: 'golem', color: '#d6b56d', size: 1.6, hpMul: 1.75, atkMul: 1.65, defMul: 1.9, skills: Object.freeze(['sunflare']) }),
    decreeHerald: Object.freeze({ name: '神谕传令官', lv: 528, rank: 'normal', shape: 'caster', color: '#f4d58a', size: 1.15, hpMul: 1.5, atkMul: 1.8, range: 240, skills: Object.freeze(['decree']) }),
    throneDominator: Object.freeze({ name: '王座主宰', lv: 540, rank: 'boss', shape: 'demon', color: '#ffd166', size: 2.8, hpMul: 9, atkMul: 2.2, defMul: 2.5, expMul: 25, skills: Object.freeze(['throneVerdict']) })
  });

  /** 材料。 */
  const MATERIALS = Object.freeze({
    stone: Object.freeze({ id: 'stone', name: '强化石', glyph: '◆', color: '#7fd8ff', desc: '装备强化必需材料。' }),
    oil: Object.freeze({ id: 'oil', name: '祝福油', glyph: '🜂', color: '#ffd166', desc: '为装备附加祝福值，满 10 点获得额外属性。' }),
    page: Object.freeze({ id: 'page', name: '技能残页', glyph: '页', color: '#b978ff', desc: '升级技能必需材料。' }),
    pill: Object.freeze({ id: 'pill', name: '转生丹', glyph: '☯', color: '#ff7a59', desc: '转生时消耗的丹药。' })
  });
  const MATERIAL_IDS = Object.freeze(Object.keys(MATERIALS));

  /** 商城：金币商品与元宝商品。 */
  const SHOP = Object.freeze({
    gold: Object.freeze([
      Object.freeze({ id: 'hp1', name: '金创药', glyph: '药', color: '#ff6b6b', price: 60, give: { potionHp: 5 }, desc: '恢复 35% 生命。' }),
      Object.freeze({ id: 'mp1', name: '魔法药', glyph: '药', color: '#5aa9ff', price: 60, give: { potionMp: 5 }, desc: '恢复 35% 魔法。' }),
      Object.freeze({ id: 'hp2', name: '强效金创药', glyph: '药', color: '#ff3d6e', price: 240, give: { potionHpBig: 3 }, desc: '恢复 70% 生命。' }),
      Object.freeze({ id: 'mp2', name: '强效魔法药', glyph: '药', color: '#3d8bff', price: 240, give: { potionMpBig: 3 }, desc: '恢复 70% 魔法。' }),
      Object.freeze({ id: 'stone', name: '强化石', glyph: '◆', color: '#7fd8ff', price: 320, give: { stone: 1 }, desc: '装备强化材料。' }),
      Object.freeze({ id: 'oil', name: '祝福油', glyph: '🜂', color: '#ffd166', price: 900, give: { oil: 1 }, desc: '为装备附加祝福。' })
    ]),
    gem: Object.freeze([
      Object.freeze({ id: 'page', name: '技能残页', glyph: '页', color: '#b978ff', price: 20, give: { page: 1 }, desc: '升级技能。' }),
      Object.freeze({ id: 'pill', name: '转生丹', glyph: '☯', color: '#ff7a59', price: 80, give: { pill: 1 }, desc: '转生必备。' }),
      Object.freeze({ id: 'stone10', name: '强化石 ×10', glyph: '◆', color: '#7fd8ff', price: 60, give: { stone: 10 }, desc: '强化石整包。' }),
      Object.freeze({ id: 'chest', name: '赤霄宝匣', glyph: '匣', color: '#ff4d6a', price: 260, give: { chest: 1 }, desc: '开启必得一件当前等级神话或传说装备。' })
    ])
  });

  /** 称号：装备后生效（同一时间只有一个）。 */
  const TITLES = Object.freeze({
    newbie: Object.freeze({ id: 'newbie', name: '初入烬火', bonus: {}, desc: '默认称号。' }),
    hunter: Object.freeze({ id: 'hunter', name: '猎魔人', bonus: { atk: 15 }, need: { kills: 500 }, desc: '累计击杀 500 只怪物。' }),
    bossbane: Object.freeze({ id: 'bossbane', name: '弑神者', bonus: { atk: 40, crit: 3 }, need: { bossKills: 20 }, desc: '累计击杀 20 只首领。' }),
    rich: Object.freeze({ id: 'rich', name: '万金之躯', bonus: { hp: 800 }, need: { goldEarned: 1000000 }, desc: '累计获得 100 万金币。' }),
    forger: Object.freeze({ id: 'forger', name: '锻造宗师', bonus: { def: 40 }, need: { enhanceMax: 10 }, desc: '任意装备强化到 +10。' }),
    reborn: Object.freeze({ id: 'reborn', name: '轮回行者', bonus: { atk: 60, hp: 1200 }, need: { reborn: 1 }, desc: '完成一次转生。' }),
    lord: Object.freeze({ id: 'lord', name: '王城霸主', bonus: { atk: 120, def: 80, hp: 3000, crit: 5 }, need: { siegeWins: 1 }, desc: '攻占赤霄王城。' }),
    covenant: Object.freeze({ id: 'covenant', name: '协约守望者', bonus: { hp: 1800, def: 100 }, need: { storyDone: 1 }, desc: '完成十章主线，把六份权限拆回各区。' }),
    hope: Object.freeze({ id: 'hope', name: '人类最后的希望', bonus: { hp: 4200, atk: 520, def: 260, crit: 8, dmgRed: 6 }, need: { storyDone: 2 }, desc: '完成二周目：星神与恶魔之外，你替人类写下了第三种答案。' }),
    echo: Object.freeze({ id: 'echo', name: '众声的回答', bonus: { hp: 6800, atk: 780, def: 420, crit: 10, dmgRed: 9, lifesteal: 4 }, need: { storyDone: 3 }, desc: '完成三周目：连“最优解”也不替你回答，因为每个人都要说出自己的那一句。' })
  });

  /** 成就：达成后一次性发放元宝。 */
  const ACHIEVEMENTS = Object.freeze([
    Object.freeze({ id: 'kill-100', name: '初试锋芒', desc: '累计击杀 100 只怪物', stat: 'kills', value: 100, gems: 20 }),
    Object.freeze({ id: 'kill-2000', name: '身经百战', desc: '累计击杀 2000 只怪物', stat: 'kills', value: 2000, gems: 60 }),
    Object.freeze({ id: 'kill-10000', name: '万人斩', desc: '累计击杀 10000 只怪物', stat: 'kills', value: 10000, gems: 150 }),
    Object.freeze({ id: 'lv-30', name: '小有所成', desc: '角色等级达到 30 级', stat: 'maxLevel', value: 30, gems: 30 }),
    Object.freeze({ id: 'lv-60', name: '名动一方', desc: '角色等级达到 60 级', stat: 'maxLevel', value: 60, gems: 80 }),
    Object.freeze({ id: 'lv-100', name: '登峰造极', desc: '角色等级达到 100 级', stat: 'maxLevel', value: 100, gems: 200 }),
    Object.freeze({ id: 'boss-1', name: '首领猎手', desc: '击杀任意首领', stat: 'bossKills', value: 1, gems: 30 }),
    Object.freeze({ id: 'boss-50', name: '首领克星', desc: '累计击杀 50 只首领', stat: 'bossKills', value: 50, gems: 120 }),
    Object.freeze({ id: 'enh-10', name: '精工细作', desc: '任意装备强化到 +10', stat: 'enhanceMax', value: 10, gems: 80 }),
    Object.freeze({ id: 'enh-15', name: '神匠', desc: '任意装备强化到 +15', stat: 'enhanceMax', value: 15, gems: 200 }),
    Object.freeze({ id: 'reb-1', name: '轮回', desc: '完成 1 次转生', stat: 'reborn', value: 1, gems: 200 }),
    Object.freeze({ id: 'reb-5', name: '五世轮回', desc: '完成 5 次转生', stat: 'reborn', value: 5, gems: 600 }),
    Object.freeze({ id: 'siege-1', name: '攻城拔寨', desc: '攻占赤霄王城 1 次', stat: 'siegeWins', value: 1, gems: 300 }),
    Object.freeze({ id: 'siege-10', name: '常胜霸主', desc: '攻占赤霄王城 10 次', stat: 'siegeWins', value: 10, gems: 800 }),
    Object.freeze({ id: 'myth-1', name: '神话降临', desc: '获得一件神话品质装备', stat: 'mythCount', value: 1, gems: 100 })
  ]);

  /** 每日任务（按本地自然日重置）。 */
  const DAILY = Object.freeze([
    Object.freeze({ id: 'sign', name: '每日签到', desc: '今日登录即可领取', type: 'sign', gems: 30, gold: 2000, give: { stone: 3 } }),
    Object.freeze({ id: 'kill-100', name: '清剿', desc: '今日击杀 100 只怪物', type: 'kills', value: 100, gems: 20, gold: 3000 }),
    Object.freeze({ id: 'kill-300', name: '大清剿', desc: '今日击杀 300 只怪物', type: 'kills', value: 300, gems: 50, gold: 8000, give: { stone: 5 } }),
    Object.freeze({ id: 'boss-2', name: '首领讨伐', desc: '今日击杀 2 只首领', type: 'bossKills', value: 2, gems: 40, gold: 5000, give: { page: 2 } }),
    Object.freeze({ id: 'enh-3', name: '锻造', desc: '今日强化 3 次', type: 'enhances', value: 3, gems: 30, gold: 3000, give: { stone: 3 } }),
    Object.freeze({ id: 'online-30', name: '坚守', desc: '今日在线 30 分钟', type: 'online', value: 1800, gems: 25, gold: 4000 })
  ]);

  /** 攻城战流程定义。 */
  const SIEGE = Object.freeze({
    gates: 3,
    gateGuards: 4,
    generalCount: 1,
    flagTime: 12,
    waves: 3,
    waveSize: 8,
    maxDeaths: 3,
    rewardGems: 200,
    rewardGold: 50000,
    rewardChest: 1
  });

  return Object.freeze({
    SAVE_VERSION, MAX_LEVEL, MAX_REBORN, MAX_ENHANCE, BAG_SIZE, MAX_SKILL_LEVEL, SKILL_CAPS, OFFLINE_CAP,
    QUALITIES, SLOTS, SLOT_IDS, TIERS, AFFIXES, AFFIX_BY_ID, STAT_META,
    CLASSES, CLASS_IDS, SKILLS, SKILL_EVOLUTIONS, BUFFS, ENEMY_SKILLS, MAPS, MAP_BY_ID, MONSTERS,
    MATERIALS, MATERIAL_IDS, SHOP, TITLES, ACHIEVEMENTS, DAILY, SIEGE
  });
}));
