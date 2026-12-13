'use strict';

/**
 * 《烬火纪元》美术资源管理器。
 * 预加载 portraits/ 下的写实立绘、怪物/NPC/召唤兽/Boss 与技能图标，
 * 供角色面板（<img>）与世界 Canvas（drawImage）共用。
 * 图片缺失 / 未加载时接口返回 null，调用方回退到程序化绘制。
 */
(function (root) {
  const BASE = 'portraits/';

  // 职业立绘
  const CLASS_PORTRAIT = Object.freeze({
    warrior: 'warrior.png', mage: 'mage.png', taoist: 'taoist.png', talisman: 'talisman.png'
  });

  // 怪物形态 → 立绘（8 类）
  const MONSTER_SPRITE = Object.freeze({
    beast: 'monsters/怪物-狼王.png',
    flyer: 'monsters/怪物-蝙蝠.png',
    undead: 'monsters/怪物-尸王.png',
    insect: 'monsters/怪物-毒蛛.png',
    caster: 'monsters/怪物-巫蛊祭司.png',
    dragon: 'monsters/怪物-炎龙王.png',
    golem: 'monsters/怪物-熔岩巨像.png',
    demon: 'monsters/怪物-深渊魔君.png'
  });

  // 剧情 Boss 专属立绘（按怪物 id）
  const BOSS_SPRITE = Object.freeze({
    starGodEcho: 'bosses/Boss-星神投影.png',
    starGod: 'bosses/Boss-星神投影.png',
    demonSovereign: 'bosses/Boss-渊魔君主.png',
    nameless: 'bosses/Boss-无名终焉之主.png',
    namelessLord: 'bosses/Boss-无名终焉之主.png',
    zeroExecutioner: 'bosses/Boss-零号执行者.png',
    chorusSovereign: 'bosses/Boss-众声回响之主.png',
    zeroMarshal: 'bosses/Boss-零号元帅.png'
  });

  // NPC 名字 → 立绘
  const NPC_SPRITE = Object.freeze({
    '药店老板': 'npcs/NPC-药店老板.png',
    '铁匠': 'npcs/NPC-铁匠.png',
    '转生使者': 'npcs/NPC-转生使者.png',
    '攻城传送使': 'npcs/NPC-攻城传送使.png'
  });

  // 召唤兽种类 → 立绘
  const SUMMON_SPRITE = Object.freeze({
    spirit: 'summons/召唤兽-九尾灵狐.png',
    skeleton: 'summons/召唤兽-骸骨战将.png'
  });

  // 时装套装形象：4 职业 × 4 套（黑暗神 / 星神 / 渊魔 / 回声），与职业立绘同画风同姿态。
  // 玩家穿戴某系列时装时，立绘整体换成该套装的写实形象，而不是贴几块色块。
  const FASHION_SETS = Object.freeze(['dark', 'star', 'demon', 'echo']);
  const FASHION_PORTRAIT = Object.freeze({
    warrior: { dark: 'fashions/warrior-dark.png', star: 'fashions/warrior-star.png', demon: 'fashions/warrior-demon.png', echo: 'fashions/warrior-echo.png' },
    mage: { dark: 'fashions/mage-dark.png', star: 'fashions/mage-star.png', demon: 'fashions/mage-demon.png', echo: 'fashions/mage-echo.png' },
    taoist: { dark: 'fashions/taoist-dark.png', star: 'fashions/taoist-star.png', demon: 'fashions/taoist-demon.png', echo: 'fashions/taoist-echo.png' },
    talisman: { dark: 'fashions/talisman-dark.png', star: 'fashions/talisman-star.png', demon: 'fashions/talisman-demon.png', echo: 'fashions/talisman-echo.png' }
  });
  // 时装 id 前缀 → 所属系列，用于从 equipped 判定玩家主要穿的是哪套。
  const FASHION_SET_OF = Object.freeze({
    'dark-armor': 'dark', 'dark-wings': 'dark', 'night-blade': 'dark', 'frost-crown': 'dark', 'ember-cloak': 'dark',
    'star-armor': 'star', 'star-wings': 'star', 'star-scepter': 'star', 'star-crown': 'star', 'star-cloak': 'star',
    'demon-armor': 'demon', 'demon-wings': 'demon', 'demon-scythe': 'demon', 'demon-horns': 'demon', 'demon-cloak': 'demon',
    'echo-armor': 'echo', 'echo-wings': 'echo', 'echo-weapon': 'echo', 'echo-head': 'echo', 'echo-cloak': 'echo'
  });
  // 世界场景小角色专用紧凑立绘：把 480x840 大图预降采样到 96x168，
  // 避免 drawImage 直接缩到 46px 时把铠甲与五官挤成糊块。
  const CLASS_MINI = Object.freeze({
    warrior: 'minis/warrior.png', mage: 'minis/mage.png', taoist: 'minis/taoist.png', talisman: 'minis/talisman.png'
  });
  const FASHION_MINI = Object.freeze({
    warrior: { dark: 'minis/warrior-dark.png', star: 'minis/warrior-star.png', demon: 'minis/warrior-demon.png', echo: 'minis/warrior-echo.png' },
    mage: { dark: 'minis/mage-dark.png', star: 'minis/mage-star.png', demon: 'minis/mage-demon.png', echo: 'minis/mage-echo.png' },
    taoist: { dark: 'minis/taoist-dark.png', star: 'minis/taoist-star.png', demon: 'minis/taoist-demon.png', echo: 'minis/taoist-echo.png' },
    talisman: { dark: 'minis/talisman-dark.png', star: 'minis/talisman-star.png', demon: 'minis/talisman-demon.png', echo: 'minis/talisman-echo.png' }
  });
  // 安全区展示专用：192x336 中等分辨率，放大到 ~92px 仍清晰，战斗地图仍用 96x168 的 minis。
  const CLASS_SHOW = Object.freeze({
    warrior: 'showcase/warrior.png', mage: 'showcase/mage.png', taoist: 'showcase/taoist.png', talisman: 'showcase/talisman.png'
  });
  const FASHION_SHOW = Object.freeze({
    warrior: { dark: 'showcase/warrior-dark.png', star: 'showcase/warrior-star.png', demon: 'showcase/warrior-demon.png', echo: 'showcase/warrior-echo.png' },
    mage: { dark: 'showcase/mage-dark.png', star: 'showcase/mage-star.png', demon: 'showcase/mage-demon.png', echo: 'showcase/mage-echo.png' },
    taoist: { dark: 'showcase/taoist-dark.png', star: 'showcase/taoist-star.png', demon: 'showcase/taoist-demon.png', echo: 'showcase/taoist-echo.png' },
    talisman: { dark: 'showcase/talisman-dark.png', star: 'showcase/talisman-star.png', demon: 'showcase/talisman-demon.png', echo: 'showcase/talisman-echo.png' }
  });

  const cache = Object.create(null);
  let loaded = false;

  function register(key, rel) {
    if (cache[key]) return cache[key];
    if (typeof Image === 'undefined') return null;
    const img = new Image();
    img.decoding = 'async';
    img.src = BASE + rel;
    cache[key] = img;
    return img;
  }

  /** 预加载所有资源（浏览器环境）。Node 测试环境无 Image，安静跳过。 */
  function preload() {
    if (loaded || typeof Image === 'undefined') return;
    loaded = true;
    Object.keys(CLASS_PORTRAIT).forEach((k) => register('class:' + k, CLASS_PORTRAIT[k]));
    Object.keys(MONSTER_SPRITE).forEach((k) => register('shape:' + k, MONSTER_SPRITE[k]));
    Object.keys(BOSS_SPRITE).forEach((k) => register('boss:' + k, BOSS_SPRITE[k]));
    Object.keys(NPC_SPRITE).forEach((k) => register('npc:' + k, NPC_SPRITE[k]));
    Object.keys(SUMMON_SPRITE).forEach((k) => register('summon:' + k, SUMMON_SPRITE[k]));
    // 时装套装形象
    Object.keys(FASHION_PORTRAIT).forEach((cls) => FASHION_SETS.forEach((set) => register('fashion:' + cls + ':' + set, FASHION_PORTRAIT[cls][set])));
    // 世界小角色紧凑立绘
    Object.keys(CLASS_MINI).forEach((k) => register('mini:' + k, CLASS_MINI[k]));
    Object.keys(FASHION_MINI).forEach((cls) => FASHION_SETS.forEach((set) => register('minifashion:' + cls + ':' + set, FASHION_MINI[cls][set])));
    // 安全区展示立绘（更高分辨率）
    Object.keys(CLASS_SHOW).forEach((k) => register('show:' + k, CLASS_SHOW[k]));
    Object.keys(FASHION_SHOW).forEach((cls) => FASHION_SETS.forEach((set) => register('showfashion:' + cls + ':' + set, FASHION_SHOW[cls][set])));
    // 技能图标
    SKILL_IDS.forEach((id) => register('skill:' + id, 'skills/icons/' + id + '.png'));
  }

  const SKILL_IDS = [
    'w-slash', 'w-whirl', 'w-guard', 'w-rage',
    'm-fire', 'm-meteor', 'm-ice', 'm-thunder',
    't-talisman', 't-poison', 't-summon', 't-heal',
    'f-fire', 'f-poison', 'f-skeleton', 'f-renew'
  ];

  function ready(img) {
    return Boolean(img && img.complete && img.naturalWidth > 0);
  }

  /** 取已加载的图片元素；未就绪返回 null。 */
  function get(key) {
    const img = cache[key];
    return ready(img) ? img : null;
  }

  function classPortrait(cls) { return get('class:' + cls); }

  /** 从已穿戴时装判定主套装：按系列计数，取件数最多者；无穿戴返回 null。 */
  function fashionSet(equipped) {
    if (!equipped || typeof equipped !== 'object') return null;
    const count = { dark: 0, star: 0, demon: 0, echo: 0 };
    for (const slot of Object.keys(equipped)) {
      const id = equipped[slot];
      const set = id && FASHION_SET_OF[id];
      if (set && count[set] != null) count[set] += 1;
    }
    let best = null;
    for (const set of FASHION_SETS) if (!best || count[set] > count[best]) best = set;
    return count[best] > 0 ? best : null;
  }
  /** 时装套装写实形象（已加载的 img）；未穿戴或无图返回 null，由调用方回退职业立绘。 */
  function fashionPortrait(cls, equipped) {
    const set = fashionSet(equipped);
    if (!set || !FASHION_PORTRAIT[cls]) return null;
    return get('fashion:' + cls + ':' + set);
  }
  /** 供 <img> 直接引用的套装形象路径；无穿戴返回空串。 */
  function fashionPath(cls, equipped) {
    const set = fashionSet(equipped);
    return set && FASHION_PORTRAIT[cls] ? BASE + FASHION_PORTRAIT[cls][set] : '';
  }
  function skillIcon(id) { return get('skill:' + id); }
  function monsterSprite(shape, id) {
    if (id && BOSS_SPRITE[id]) {
      const b = get('boss:' + id);
      if (b) return b;
    }
    return get('shape:' + shape);
  }
  function npcSprite(name) { return get('npc:' + name); }
  function summonSprite(kind) { return get('summon:' + kind); }

  /** 世界场景小角色紧凑立绘（已加载的 img）；套装优先，未穿回退职业。 */
  function classMini(cls) { return get('mini:' + cls); }
  function fashionMini(cls, equipped) {
    const set = fashionSet(equipped);
    return set && FASHION_MINI[cls] ? get('minifashion:' + cls + ':' + set) : null;
  }
  /** 安全区展示用高分辨率立绘（已加载的 img）；套装优先，未穿回退职业。 */
  function classShow(cls) { return get('show:' + cls); }
  function fashionShow(cls, equipped) {
    const set = fashionSet(equipped);
    return set && FASHION_SHOW[cls] ? get('showfashion:' + cls + ':' + set) : null;
  }
  /** 供 <img> 标签直接引用的路径（无需预加载），缺失返回空串。 */
  function classPath(cls) { return CLASS_PORTRAIT[cls] ? BASE + CLASS_PORTRAIT[cls] : ''; }
  function skillPath(id) { return SKILL_IDS.indexOf(id) >= 0 ? BASE + 'skills/icons/' + id + '.png' : ''; }

  root.LG = root.LG || {};
  root.LG.sprites = Object.freeze({
    preload, get, ready, classPortrait, skillIcon, monsterSprite, npcSprite, summonSprite,
    classPath, skillPath, fashionSet, fashionPortrait, fashionPath, classMini, fashionMini, classShow, fashionShow,
    CLASS_PORTRAIT, MONSTER_SPRITE, BOSS_SPRITE, NPC_SPRITE, SUMMON_SPRITE, SKILL_IDS,
    FASHION_SETS, FASHION_PORTRAIT, FASHION_SET_OF, CLASS_MINI, FASHION_MINI,
    BASE
  });
}(typeof self !== 'undefined' ? self : this));
