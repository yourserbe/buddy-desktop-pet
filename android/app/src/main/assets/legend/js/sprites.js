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

  /** 供 <img> 标签直接引用的路径（无需预加载），缺失返回空串。 */
  function classPath(cls) { return CLASS_PORTRAIT[cls] ? BASE + CLASS_PORTRAIT[cls] : ''; }
  function skillPath(id) { return SKILL_IDS.indexOf(id) >= 0 ? BASE + 'skills/icons/' + id + '.png' : ''; }

  root.LG = root.LG || {};
  root.LG.sprites = Object.freeze({
    preload, get, ready, classPortrait, skillIcon, monsterSprite, npcSprite, summonSprite,
    classPath, skillPath,
    CLASS_PORTRAIT, MONSTER_SPRITE, BOSS_SPRITE, NPC_SPRITE, SUMMON_SPRITE, SKILL_IDS,
    BASE
  });
}(typeof self !== 'undefined' ? self : this));
