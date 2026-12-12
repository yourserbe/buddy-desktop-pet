'use strict';

/**
 * 《烬火纪元》纯逻辑层：数值、掉落、装备、存档、攻城状态机。
 *
 * 不触碰 DOM / Canvas，浏览器与 Node 通用（Node 侧由 test/legend.test.js 直接 require）。
 * 所有随机来源都可用 rnd 注入，便于确定性测试。
 */
(function (root, factory) {
  let data;
  let liveData;
  if (typeof module === 'object' && module.exports) {
    data = require('./data.js');
    liveData = require('./liveops-data.js');
  } else {
    data = root.LG.DATA;
    liveData = root.LG.LIVE || null;
  }
  const api = factory(data, liveData, root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.LG = root.LG || {}; root.LG.logic = api; }
}(typeof self !== 'undefined' ? self : this, function (DATA, LIVE, root) {
  const {
    QUALITIES, SLOTS, SLOT_IDS, TIERS, AFFIXES, AFFIX_BY_ID, STAT_META, CLASSES, CLASS_IDS,
    SKILLS, MAPS, MAP_BY_ID, MONSTERS, MATERIAL_IDS, TITLES, ACHIEVEMENTS, DAILY, SIEGE,
    MAX_LEVEL, MAX_REBORN, MAX_ENHANCE, BAG_SIZE, MAX_SKILL_LEVEL, SKILL_CAPS, OFFLINE_CAP, SAVE_VERSION
  } = DATA;

  /* ───────────────────────── 基础工具 ───────────────────────── */

  const clamp = (v, lo, hi) => (v < lo ? lo : (v > hi ? hi : v));
  const rnd = Math.random;
  const randInt = (lo, hi, r = rnd) => lo + Math.floor(r() * (hi - lo + 1));
  const randRange = (lo, hi, r = rnd) => lo + r() * (hi - lo);
  const pick = (list, r = rnd) => list[Math.floor(r() * list.length) % list.length];
  let uidSeq = 0;
  const uid = (prefix = 'id') => `${prefix}-${Date.now().toString(36)}-${(uidSeq += 1).toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`;

  /** 数值格式化：万 / 亿。 */
  function fmt(n) {
    const v = Math.round(Number(n) || 0);
    if (Math.abs(v) >= 1e8) return `${(v / 1e8).toFixed(2)}亿`;
    if (Math.abs(v) >= 1e4) return `${(v / 1e4).toFixed(1)}万`;
    return String(v);
  }

  /** 按权重抽取下标。 */
  function weightedIndex(weights, r = rnd) {
    let total = 0;
    for (const w of weights) total += Math.max(0, w);
    if (total <= 0) return 0;
    let roll = r() * total;
    for (let i = 0; i < weights.length; i += 1) {
      roll -= Math.max(0, weights[i]);
      if (roll < 0) return i;
    }
    return weights.length - 1;
  }

  /* ───────────────────────── 等级与经验 ───────────────────────── */

  /** 升到下一级所需经验。 */
  function expForLevel(level) {
    const l = Math.max(1, Math.floor(level));
    return Math.round(50 + l * 35 + l * l * 2.6);
  }

  /** 给角色增加经验并处理升级，返回升级次数。 */
  function gainExp(save, amount) {
    let ups = 0;
    let exp = save.exp + Math.max(0, Math.round(amount));
    while (save.level < MAX_LEVEL) {
      const need = expForLevel(save.level);
      if (exp < need) break;
      exp -= need;
      save.level += 1;
      ups += 1;
    }
    if (save.level >= MAX_LEVEL) {
      save.level = MAX_LEVEL;
      exp = 0;
    }
    save.exp = exp;
    if (save.level > (save.stats.maxLevel || 0)) save.stats.maxLevel = save.level;
    return ups;
  }

  /* ───────────────────────── 怪物数值 ───────────────────────── */

  /** 由模板推导怪物战斗数值。 */
  function monsterStats(id) {
    const tpl = MONSTERS[id];
    if (!tpl) throw new Error(`未知怪物：${id}`);
    const lv = tpl.lv;
    const boss = tpl.rank === 'boss';
    const hp = Math.round((40 + lv * 20 + lv * lv * 0.5) * (tpl.hpMul || 1));
    const atk = Math.round((4 + lv * 2.6) * (tpl.atkMul || 1));
    const def = Math.round((1 + lv * 0.9) * (tpl.defMul || 1));
    const exp = Math.round((10 + lv * 6 + lv * lv * 0.12) * (tpl.expMul || 1));
    const gold = Math.round((4 + lv * 2.4) * (boss ? 8 : 1));
    return {
      id, name: tpl.name, lv, rank: tpl.rank, boss,
      shape: tpl.shape, color: tpl.color, size: tpl.size || 1,
      hp, atk, def, exp, gold,
      range: tpl.range || 0,
      speed: boss ? 96 : 104
    };
  }

  /* ───────────────────────── 角色属性 ───────────────────────── */

  /** 五转之后的每一次升阶大幅增强：前五转每转 +15%，六到十转每转 +35%。 */
  const ASCEND_GATE = 5;

  function rebornStatMultiplier(reborn) {
    const r = clamp(Math.floor(reborn || 0), 0, MAX_REBORN);
    return r <= ASCEND_GATE
      ? 1 + 0.15 * r
      : 1 + 0.15 * ASCEND_GATE + 0.35 * (r - ASCEND_GATE);
  }

  /** 技能倍率：前五转每转 +8%，六到十转每转 +22%。 */
  function rebornSkillMultiplier(reborn) {
    const r = clamp(Math.floor(reborn || 0), 0, MAX_REBORN);
    return r <= ASCEND_GATE
      ? 1 + 0.08 * r
      : 1 + 0.08 * ASCEND_GATE + 0.22 * (r - ASCEND_GATE);
  }

  /** 满转后的超越境界倍率：主属性每境 +12%，技能倍率每境 +6%。 */
  function ascendStatMultiplier(rank) {
    return 1 + 0.12 * clamp(Math.floor(rank || 0), 0, LIVE.ASCENSION_RANKS.length);
  }

  function ascendSkillMultiplier(rank) {
    return 1 + 0.06 * clamp(Math.floor(rank || 0), 0, LIVE.ASCENSION_RANKS.length);
  }

  /** 职业基础属性（含等级与转生加成）。 */
  function baseStats(cls, level, reborn) {
    const c = CLASSES[cls];
    const lv = Math.max(0, Math.floor(level) - 1);
    const mul = rebornStatMultiplier(reborn);
    return {
      hp: Math.round((c.hp + c.hpPer * lv) * mul),
      mp: Math.round((c.mp + c.mpPer * lv) * mul),
      atk: Math.round((c.atk + c.atkPer * lv) * mul),
      def: Math.round((c.def + c.defPer * lv) * mul),
      crit: c.crit
    };
  }

  /** 单件装备最终属性（含强化与祝福加成）。 */
  function itemStats(item) {
    const out = {};
    if (!item) return out;
    const enhMul = 1 + 0.08 * (item.enhance || 0);
    const blessMul = (item.bless || 0) >= 10 ? 1.1 : 1;
    if (item.main) out[item.main.stat] = (out[item.main.stat] || 0) + Math.round(item.main.value * enhMul * blessMul);
    if (item.sub) out[item.sub.stat] = (out[item.sub.stat] || 0) + Math.round(item.sub.value * enhMul);
    for (const af of item.affixes || []) {
      out[af.stat] = (out[af.stat] || 0) + af.value;
    }
    return out;
  }

  const STAT_WEIGHT = Object.freeze({
    atk: 2.2, def: 1.4, hp: 0.3, mp: 0.1, crit: 9, critDmg: 3.5, lifesteal: 7,
    dodge: 6, aspd: 5, mspd: 1.5, hit: 4, dmgRed: 9, luck: 2
  });

  /** 战力评分（装备与总属性共用同一套权重）。 */
  function scoreStats(stats) {
    let sum = 0;
    for (const key of Object.keys(stats)) {
      const w = STAT_WEIGHT[key];
      if (w) sum += (stats[key] || 0) * w;
    }
    return Math.round(sum);
  }

  /** 装备评分。 */
  function itemScore(item) {
    return scoreStats(itemStats(item));
  }

  /**
   * 汇总角色总属性。
   * @param {object} save 存档
   * @param {object} [extra] 运行时加成（如增益），{atk: 25} 表示 +25%
   * @returns {object} 含 hp / mp / atk / def 等全部属性与 power
   */
  function computeStats(save, extra) {
    const base = baseStats(save.cls, save.level, save.reborn);
    const total = {
      hp: base.hp, mp: base.mp, atk: base.atk, def: base.def, crit: base.crit,
      critDmg: 150, lifesteal: 0, dodge: 0, aspd: 0, mspd: 0, hit: 0, dmgRed: 0, luck: 0
    };
    const add = (stats) => {
      for (const key of Object.keys(stats)) total[key] = (total[key] || 0) + stats[key];
    };
    for (const slot of SLOT_IDS) {
      const item = save.equip && save.equip[slot];
      if (item) add(itemStats(item));
    }
    const title = TITLES[save.title];
    if (title && title.bonus) add(title.bonus);
    // 主线与活动神器是独立六部位，不占用传统装备格，也不复制为背包物品。
    if (LIVE && save.artifacts && save.artifacts.pieces) {
      const counts = { overlord: 0, demon: 0 };
      for (const id of Object.keys(LIVE.ARTIFACTS)) {
        if (!save.artifacts.pieces[id]) continue;
        const artifact = LIVE.ARTIFACTS[id];
        add(artifact.stats || {});
        counts[artifact.set] += 1;
      }
      for (const set of Object.keys(counts)) {
        for (const bonus of LIVE.ARTIFACT_SET_BONUS[set] || []) if (counts[set] >= bonus.count) add(bonus.stats);
      }
      if (save.artifacts.sword && save.artifacts.sword.repaired) add({ atk: 420, crit: 6, hit: 6 });
      if (save.artifacts.savior && save.artifacts.savior.repaired) add({ hp: 3600, def: 180, dmgRed: 5 });
    }
    // 钻石时装：购买并穿戴后直接进入面板，不占用传统装备格；同系列三件另有套装属性。
    if (LIVE && save.fashion && save.fashion.equipped) {
      const setCounts = {};
      for (const id of Object.keys(save.fashion.equipped)) {
        const piece = LIVE.FASHIONS && LIVE.FASHIONS.find((f) => f.id === save.fashion.equipped[id]);
        if (!piece) continue;
        add(piece.stats || {});
        if (piece.set) setCounts[piece.set] = (setCounts[piece.set] || 0) + 1;
      }
      for (const set of Object.keys(setCounts)) {
        const cfg = LIVE.FASHION_SETS && LIVE.FASHION_SETS[set];
        if (cfg && setCounts[set] >= cfg.need) add(cfg.bonus || {});
      }
    }
    // 百分比加成（来自增益）。
    if (extra) {
      for (const key of Object.keys(extra)) {
        if (key === 'atk') total.atk = Math.round(total.atk * (1 + extra.atk / 100));
        else if (key === 'dmgRed' || key === 'lifesteal') total[key] = (total[key] || 0) + extra[key];
      }
    }
    // 超越境界作用于主属性，与装备/神器/套装乘算后再参与战力与伤害计算。
    const ascendMul = ascendStatMultiplier(save.ascend && save.ascend.rank);
    for (const key of ['hp', 'mp', 'atk', 'def']) total[key] = Math.round((total[key] || 0) * ascendMul);
    total.crit = clamp(Math.round(total.crit), 0, 75);
    total.dodge = clamp(Math.round(total.dodge), 0, 60);
    total.dmgRed = clamp(Math.round(total.dmgRed), 0, 80);
    total.lifesteal = clamp(Math.round(total.lifesteal), 0, 60);
    total.aspd = clamp(Math.round(total.aspd), 0, 200);
    total.power = scoreStats(total);
    return total;
  }

  /** 攻击间隔（秒）。 */
  function attackInterval(stats) {
    return 1.4 / (1 + (stats.aspd || 0) / 100);
  }

  /**
   * 伤害结算。
   * @param {object} src 攻击方 {atk, crit, critDmg, hit}
   * @param {object} dst 受击方 {def, dmgRed, dodge}
   * @param {number} power 倍率
   * @param {function} [r] 随机源
   * @returns {{dmg: number, crit: boolean, miss: boolean}}
   */
  function calcDamage(src, dst, power, r = rnd) {
    const hitChance = clamp(0.95 + ((src.hit || 0) - (dst.dodge || 0)) / 100, 0.35, 1);
    if (r() > hitChance) return { dmg: 0, crit: false, miss: true };
    const raw = Math.max(1, (src.atk || 1) * power - (dst.def || 0) * 0.55);
    let dmg = raw * (0.9 + r() * 0.2);
    const crit = r() * 100 < clamp(src.crit || 0, 0, 75);
    if (crit) dmg *= (src.critDmg || 150) / 100;
    dmg *= 1 - clamp(dst.dmgRed || 0, 0, 80) / 100;
    return { dmg: Math.max(1, Math.round(dmg)), crit, miss: false };
  }

  /* ───────────────────────── 装备生成 ───────────────────────── */

  /** 抽取品质。bonus 越大越容易出高品质；luck 提升高阶权重。 */
  function rollQuality(luck, bonus = 1, r = rnd) {
    const weights = QUALITIES.map((q) => {
      const high = q.id >= 2;
      return q.weight * (high ? (1 + (luck || 0) * 0.04) * bonus : 1);
    });
    return weightedIndex(weights, r);
  }

  function tierFor(level) {
    let found = TIERS[0];
    for (const t of TIERS) if (level >= t.min) found = t;
    return found;
  }

  function slotById(id) {
    return SLOTS.find((s) => s.id === id) || SLOTS[0];
  }

  /**
   * 生成一件装备。
   * @param {number} level 装备等级
   * @param {object} [opts] {slot, quality, luck, bonus, cls, r}
   */
  function makeItem(level, opts = {}) {
    const r = opts.r || rnd;
    const lv = clamp(Math.round(level || 1), 1, 200);
    const slot = opts.slot ? slotById(opts.slot) : pick(SLOTS, r);
    const quality = opts.quality != null ? clamp(Math.round(opts.quality), 0, QUALITIES.length - 1) : rollQuality(opts.luck, opts.bonus || 1, r);
    const q = QUALITIES[quality];
    const tier = tierFor(lv);
    const scale = 1 + lv * 0.22;
    const mainValue = Math.max(1, Math.round(slot.base * scale * q.mul * randRange(0.92, 1.08, r)));
    const subValue = slot.sub ? Math.max(1, Math.round(slot.subBase * scale * q.mul * randRange(0.92, 1.08, r))) : 0;
    const pool = AFFIXES.slice();
    const affixes = [];
    for (let i = 0; i < q.affixes && pool.length; i += 1) {
      const idx = Math.floor(r() * pool.length) % pool.length;
      const af = pool.splice(idx, 1)[0];
      const value = af.flat
        ? Math.round(randRange(af.min, af.max, r))
        : Math.max(1, Math.round(randRange(af.min, af.max, r) * af.scale * (1 + lv * 0.16)));
      affixes.push({ stat: af.id, value });
    }
    let baseName;
    if (slot.id === 'weapon') {
      const cls = CLASSES[opts.cls] || CLASSES.warrior;
      const tierIdx = Math.max(0, TIERS.indexOf(tier));
      baseName = cls.weaponNames[tierIdx] || cls.weaponNames[0];
    } else {
      baseName = slot.name;
    }
    const prefix = tier.prefix[q.id];
    const name = q.id === 0 ? `${tier.name}${baseName}` : `${prefix}${tier.name}${baseName}`;
    return {
      id: uid('it'),
      slot: slot.id,
      level: lv,
      quality: q.id,
      name,
      enhance: 0,
      bless: 0,
      main: { stat: slot.main, value: mainValue },
      sub: slot.sub ? { stat: slot.sub, value: subValue } : null,
      affixes,
      locked: false
    };
  }

  /** 装备等级提升后的属性重算（强化 / 祝福不改等级，仅用于展示）。 */
  function itemLine(item) {
    const parts = [];
    const stats = itemStats(item);
    for (const key of Object.keys(stats)) {
      const meta = STAT_META[key];
      if (!meta) continue;
      parts.push(`${meta.name} +${stats[key]}${meta.unit}`);
    }
    return parts;
  }

  /** 强化到下一级的花费与成功率。 */
  function enhanceCost(item) {
    const n = item.enhance || 0;
    return {
      stone: 1 + Math.floor(n / 3),
      gold: Math.round(150 * (1 + n) * (1 + (item.level || 1) * 0.06))
    };
  }

  /** 从当前强化等级 +1 的成功率（0~1）。 */
  function enhanceChance(item) {
    const n = item.enhance || 0;
    if (n < 5) return 1;
    const table = [1, 1, 1, 1, 1, 0.85, 0.75, 0.65, 0.55, 0.45, 0.4, 0.35, 0.3, 0.25, 0.2];
    return table[Math.min(n, table.length - 1)];
  }

  /**
   * 尝试强化。失败不掉级（本地单机版设定），只消耗材料。
   * @returns {{ok: boolean, success?: boolean, reason?: string}}
   */
  function tryEnhance(save, item, r = rnd) {
    if (!item) return { ok: false, reason: '没有装备' };
    const n = item.enhance || 0;
    if (n >= MAX_ENHANCE) return { ok: false, reason: '已达强化上限' };
    const cost = enhanceCost(item);
    if ((save.mats.stone || 0) < cost.stone) return { ok: false, reason: '强化石不足' };
    if (save.gold < cost.gold) return { ok: false, reason: '金币不足' };
    save.mats.stone -= cost.stone;
    save.gold -= cost.gold;
    const success = r() < enhanceChance(item);
    if (success) {
      item.enhance = n + 1;
      save.stats.enhanceMax = Math.max(save.stats.enhanceMax || 0, item.enhance);
    }
    save.stats.enhances = (save.stats.enhances || 0) + 1;
    save.daily.enhances = (save.daily.enhances || 0) + 1;
    return { ok: true, success };
  }

  /** 祝福：消耗 1 瓶祝福油，祝福值 +1~2，满 10 生效。 */
  function tryBless(save, item, r = rnd) {
    if (!item) return { ok: false, reason: '没有装备' };
    if ((item.bless || 0) >= 10) return { ok: false, reason: '祝福已满' };
    if ((save.mats.oil || 0) < 1) return { ok: false, reason: '祝福油不足' };
    save.mats.oil -= 1;
    item.bless = Math.min(10, (item.bless || 0) + randInt(1, 2, r));
    return { ok: true, bless: item.bless };
  }

  /** 回收一件装备获得的金币。 */
  function recycleValue(item) {
    const q = QUALITIES[item.quality] || QUALITIES[0];
    return Math.round((8 + item.level * 3) * (1 + q.id * 0.8) * (1 + (item.enhance || 0) * 0.5));
  }

  /* ───────────────────────── 掉落 ───────────────────────── */

  /**
   * 掉落判定。
   * @returns {Array<{type: string, id?: string, count?: number, amount?: number, item?: object}>}
   */
  function rollDrops(monsterId, opts = {}) {
    const r = opts.r || rnd;
    const st = monsterStats(monsterId);
    const luck = opts.luck || 0;
    const out = [];
    out.push({ type: 'gold', amount: Math.max(1, Math.round(st.gold * randRange(0.8, 1.2, r))) });
    const equipChance = st.boss ? 1 : (st.rank === 'elite' ? 0.6 : 0.2);
    const count = st.boss ? 2 : (r() < equipChance ? 1 : 0);
    for (let i = 0; i < count; i += 1) {
      const level = Math.max(1, st.lv + (st.boss ? randInt(0, 2, r) : randInt(-1, 1, r)));
      out.push({ type: 'item', item: makeItem(level, { luck, bonus: st.boss ? 3 : 1, cls: opts.cls, r }) });
    }
    if (r() < 0.12) out.push({ type: 'material', id: 'stone', count: 1 });
    if (r() < 0.03) out.push({ type: 'material', id: 'page', count: 1 });
    if (r() < 0.02) out.push({ type: 'material', id: 'oil', count: 1 });
    if (st.boss && r() < 0.25) out.push({ type: 'material', id: 'pill', count: 1 });
    return out;
  }

  /* ───────────────────────── 技能 ───────────────────────── */

  /**
   * 技能实际倍率：每级 +8%，每次转生再叠乘进阶倍率。
   * 五转后每转 +22%，六到十转形成明显的战力跃迁；旧调用缺省 0 转。
   */
  function skillPower(skillId, level, reborn, ascendRank) {
    const sk = SKILLS[skillId];
    if (!sk) return 0;
    const lvBonus = 1 + 0.08 * (Math.max(1, level) - 1);
    return sk.power * lvBonus * rebornSkillMultiplier(reborn) * ascendSkillMultiplier(ascendRank);
  }

  /**
   * 转生到展示阶位的映射：0..4 转对应 1..5 阶，五转仍为第五阶，
   * 六至十转依次解锁第六到第十阶（旧存档的 1..5 阶表现完全保留）。
   */
  function rankIndex(reborn) {
    const r = clamp(Math.floor(reborn || 0), 0, MAX_REBORN);
    return r <= 4 ? r : Math.min(r - 1, 9);
  }

  function classRank(cls, reborn) {
    const c = CLASSES[cls] || CLASSES.warrior;
    const max = c.rankNames.length - 1;
    const index = Math.min(rankIndex(reborn), max);
    return { tier: index + 1, title: c.rankNames[index], next: index < max ? c.rankNames[index + 1] : null };
  }

  /** 同源技能进阶名，不改变技能 id、解锁或旧存档。 */
  function skillName(skillId, reborn) {
    const sk = SKILLS[skillId];
    if (!sk) return '未知技能';
    const names = DATA.SKILL_EVOLUTIONS[skillId];
    return names ? names[Math.min(rankIndex(reborn), names.length - 1)] : sk.name;
  }

  /** 升级到下一级的花费。 */
  function skillCost(skillId, level) {
    const sk = SKILLS[skillId];
    const lv = Math.max(1, level);
    return {
      page: 1 + Math.floor(lv / 3),
      gold: Math.round(800 * lv * (1 + (sk ? sk.unlock : 1) * 0.05))
    };
  }

  /**
   * 升级技能。
   * @returns {{ok: boolean, reason?: string}}
   */
  function upgradeSkill(save, skillId) {
    const sk = SKILLS[skillId];
    if (!sk) return { ok: false, reason: '未知技能' };
    const lv = save.skills[skillId] || 0;
    if (lv === 0) {
      if (save.level < sk.unlock) return { ok: false, reason: `需要 ${sk.unlock} 级` };
      if (save.gold < 500) return { ok: false, reason: '金币不足' };
      save.gold -= 500;
      save.skills[skillId] = 1;
      return { ok: true };
    }
    if (lv >= SKILL_CAPS[Math.max(0, CLASSES[save.cls].skills.indexOf(skillId))]) return { ok: false, reason: '已达当前技能上限' };
    const cost = skillCost(skillId, lv);
    if ((save.mats.page || 0) < cost.page) return { ok: false, reason: '技能残页不足' };
    if (save.gold < cost.gold) return { ok: false, reason: '金币不足' };
    save.mats.page -= cost.page;
    save.gold -= cost.gold;
    save.skills[skillId] = lv + 1;
    return { ok: true };
  }

  /* ───────────────────────── 转生 ───────────────────────── */

  function rebornCost(reborn) {
    const n = Math.max(0, reborn || 0);
    return { pill: 1 + n, gold: 80000 * (1 + n) };
  }

  function canReborn(save) {
    if (save.reborn >= MAX_REBORN) return { ok: false, reason: '已达转生上限' };
    if (save.level < MAX_LEVEL) return { ok: false, reason: `需要满级 ${MAX_LEVEL}` };
    const cost = rebornCost(save.reborn);
    if ((save.mats.pill || 0) < cost.pill) return { ok: false, reason: '转生丹不足' };
    if (save.gold < cost.gold) return { ok: false, reason: '金币不足' };
    return { ok: true, cost };
  }

  function doReborn(save) {
    const check = canReborn(save);
    if (!check.ok) return check;
    save.mats.pill -= check.cost.pill;
    save.gold -= check.cost.gold;
    save.reborn += 1;
    save.level = 1;
    save.exp = 0;
    save.stats.reborn = save.reborn;
    return { ok: true, reborn: save.reborn };
  }

  /* ───────────────────────── 地图 ───────────────────────── */

  /** 地图是否已解锁。 */
  function mapUnlocked(save, mapId) {
    const map = MAP_BY_ID[mapId];
    if (!map) return false;
    if ((save.reborn || 0) < (map.needReborn || 0)) return false;
    if (map.needStory && !(save.story && save.story.completed && save.story.completed[String(map.needStory)])) return false;
    return save.level >= map.minLv || (save.reborn || 0) > 0;
  }

  function mapLockReason(save, mapId) {
    const map = MAP_BY_ID[mapId];
    if (!map) return '未知地图';
    if ((save.reborn || 0) < (map.needReborn || 0)) return `需要 ${map.needReborn} 转`;
    if (map.needStory && !(save.story && save.story.completed && save.story.completed[String(map.needStory)])) return `完成主线第 ${map.needStory} 章`;
    // 转生后等级重置为 1，但轮回权限保留，因此与 mapUnlocked 保持一致：转过生就不再受等级门槛限制。
    if (save.level < map.minLv && !(save.reborn || 0)) return `需要 ${map.minLv} 级`;
    return '';
  }

  /* ───────────────────────── 离线收益 ───────────────────────── */

  /** 每分钟挂机收益基准（按当前地图普通怪均值）。 */
  function idleRates(mapId) {
    const map = MAP_BY_ID[mapId];
    if (!map || !map.mobs.length) return { exp: 0, gold: 0, stone: 0 };
    let exp = 0;
    let gold = 0;
    for (const id of map.mobs) {
      const st = monsterStats(id);
      exp += st.exp;
      gold += st.gold;
    }
    exp /= map.mobs.length;
    gold /= map.mobs.length;
    // 按每分钟击杀 6 只、效率 60% 估算。
    return { exp: Math.round(exp * 6 * 0.6), gold: Math.round(gold * 6 * 0.6), stone: 0.6 * 0.12 };
  }

  /**
   * 结算离线收益。
   * @param {object} save 存档
   * @param {number} seconds 离线秒数
   * @returns {{seconds: number, exp: number, gold: number, stone: number, ups: number}}
   */
  function offlineReward(save, seconds) {
    const sec = clamp(Math.floor(seconds || 0), 0, OFFLINE_CAP);
    if (sec < 60) return { seconds: sec, exp: 0, gold: 0, stone: 0, ups: 0 };
    const rates = idleRates(save.mapId);
    const minutes = sec / 60;
    const exp = Math.round(rates.exp * minutes);
    const gold = Math.round(rates.gold * minutes);
    const stone = Math.floor(rates.stone * minutes);
    save.gold += gold;
    save.stats.goldEarned = (save.stats.goldEarned || 0) + gold;
    save.mats.stone = (save.mats.stone || 0) + stone;
    const ups = gainExp(save, exp);
    return { seconds: sec, exp, gold, stone, ups };
  }

  /* ───────────────────────── 攻城战状态机 ───────────────────────── */

  function createSiege() {
    return { phase: 'gate', gate: 0, killed: 0, flag: 0, wave: 0, deaths: 0, done: false, win: false, log: [] };
  }

  /** 当前阶段需要击杀的目标。 */
  function siegeTarget(s) {
    if (s.phase === 'gate') return { monster: 'sguard', count: SIEGE.gateGuards };
    if (s.phase === 'general') return { monster: 'sgeneral', count: SIEGE.generalCount };
    if (s.phase === 'defend') return { monster: 'srebel', count: SIEGE.waveSize };
    return { monster: null, count: 0 };
  }

  /** 击杀事件推进状态。 */
  function siegeOnKill(s, monsterId) {
    if (s.done) return null;
    if (s.phase === 'gate' && monsterId === 'sguard') {
      s.killed += 1;
      if (s.killed >= SIEGE.gateGuards) {
        s.gate += 1;
        s.killed = 0;
        if (s.gate >= SIEGE.gates) {
          s.phase = 'general';
          return 'gates-down';
        }
        return 'gate-down';
      }
      return 'gate-progress';
    }
    if (s.phase === 'general' && monsterId === 'sgeneral') {
      s.phase = 'flag';
      s.flag = 0;
      return 'general-down';
    }
    if (s.phase === 'defend' && monsterId === 'srebel') {
      s.killed += 1;
      if (s.killed >= SIEGE.waveSize) {
        s.wave += 1;
        s.killed = 0;
        if (s.wave >= SIEGE.waves) {
          s.phase = 'win';
          s.done = true;
          s.win = true;
          return 'win';
        }
        return 'wave-clear';
      }
      return 'wave-progress';
    }
    return null;
  }

  /** 夺旗读条。站在旗点时调用。 */
  function siegeTick(s, dt) {
    if (s.done || s.phase !== 'flag') return null;
    s.flag += Math.max(0, dt);
    if (s.flag >= SIEGE.flagTime) {
      s.phase = 'defend';
      s.wave = 0;
      s.killed = 0;
      return 'flag-captured';
    }
    return null;
  }

  /** 角色阵亡。 */
  function siegeOnDeath(s) {
    if (s.done) return null;
    s.deaths += 1;
    if (s.deaths >= SIEGE.maxDeaths) {
      s.phase = 'fail';
      s.done = true;
      s.win = false;
      return 'fail';
    }
    return 'death';
  }

  /** 攻城奖励。 */
  function siegeReward() {
    return { gems: SIEGE.rewardGems, gold: SIEGE.rewardGold, chest: SIEGE.rewardChest };
  }

  /* ───────────────────────── 成就 / 称号 / 每日 ───────────────────────── */

  /** 返回新达成的成就 id 列表，并写入存档。 */
  function checkAchievements(save) {
    const fresh = [];
    for (const a of ACHIEVEMENTS) {
      if (save.achievements[a.id]) continue;
      const value = save.stats[a.stat] || 0;
      if (value >= a.value) {
        save.achievements[a.id] = true;
        save.gems += a.gems;
        fresh.push(a.id);
      }
    }
    return fresh;
  }

  /** 称号是否已解锁。 */
  function titleUnlocked(save, id) {
    const t = TITLES[id];
    if (!t) return false;
    if (!t.need) return true;
    for (const key of Object.keys(t.need)) {
      if ((save.stats[key] || 0) < t.need[key]) return false;
    }
    return true;
  }

  function availableTitles(save) {
    return Object.keys(TITLES).filter((id) => titleUnlocked(save, id));
  }

  /** 本地自然日 key（YYYY-MM-DD）。 */
  function dayKey(ts) {
    const d = new Date(ts == null ? Date.now() : ts);
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }

  /** 跨天时重置每日进度。 */
  function dailyReset(save, ts) {
    const key = dayKey(ts);
    if (save.daily && save.daily.date === key) return false;
    save.daily = { date: key, kills: 0, bossKills: 0, enhances: 0, online: 0, claimed: {} };
    return true;
  }

  /** 每日任务进度 {value, target, done, claimed}。 */
  function dailyProgress(save, id) {
    const task = DAILY.find((t) => t.id === id);
    if (!task) return null;
    const d = save.daily || {};
    const value = task.type === 'sign' ? 1 : (d[task.type] || 0);
    const target = task.type === 'sign' ? 1 : task.value;
    return {
      id, value: Math.min(value, target), target,
      done: value >= target,
      claimed: Boolean(d.claimed && d.claimed[id])
    };
  }

  /** 领取每日奖励。 */
  function claimDaily(save, id) {
    const task = DAILY.find((t) => t.id === id);
    if (!task) return { ok: false, reason: '未知任务' };
    const prog = dailyProgress(save, id);
    if (!prog.done) return { ok: false, reason: '尚未达成' };
    if (prog.claimed) return { ok: false, reason: '今日已领取' };
    save.daily.claimed = save.daily.claimed || {};
    save.daily.claimed[id] = true;
    save.gems += task.gems || 0;
    save.gold += task.gold || 0;
    save.stats.goldEarned = (save.stats.goldEarned || 0) + (task.gold || 0);
    if (task.give) {
      for (const key of Object.keys(task.give)) {
        if (MATERIAL_IDS.includes(key)) save.mats[key] = (save.mats[key] || 0) + task.give[key];
      }
    }
    return { ok: true, task };
  }

  /* ───────────────────────── 背包 ───────────────────────── */

  /** 背包剩余空位。 */
  function bagFree(save) {
    return BAG_SIZE - (save.bag ? save.bag.length : 0);
  }

  /**
   * 把物品放入背包。
   * @returns {{ok: boolean, reason?: string, recycled?: number}}
   */
  function addItem(save, item) {
    if (!item) return { ok: false, reason: '没有物品' };
    if (!save.bag) save.bag = [];
    if (save.bag.length >= BAG_SIZE) {
      // 背包满：自动回收品质最低且未锁定的装备。
      let victim = null;
      for (const it of save.bag) {
        if (it.locked) continue;
        if (!victim || it.quality < victim.quality || (it.quality === victim.quality && itemScore(it) < itemScore(victim))) victim = it;
      }
      if (!victim) return { ok: false, reason: '背包已满' };
      const idx = save.bag.indexOf(victim);
      save.bag.splice(idx, 1);
      const gain = recycleValue(victim);
      save.gold += gain;
      save.stats.goldEarned = (save.stats.goldEarned || 0) + gain;
      save.bag.push(item);
      return { ok: true, recycled: 1, gain };
    }
    save.bag.push(item);
    if (item.quality === QUALITIES.length - 1) save.stats.mythCount = (save.stats.mythCount || 0) + 1;
    return { ok: true };
  }

  /** 穿戴背包里的一件装备（与当前部位互换）。 */
  function equipItem(save, bagId) {
    const idx = (save.bag || []).findIndex((it) => it.id === bagId);
    if (idx < 0) return { ok: false, reason: '物品不存在' };
    const item = save.bag[idx];
    const prev = save.equip[item.slot] || null;
    save.bag.splice(idx, 1);
    save.equip[item.slot] = item;
    if (prev) save.bag.push(prev);
    return { ok: true, item, prev };
  }

  /** 卸下装备到背包。 */
  function unequipSlot(save, slot) {
    const item = save.equip[slot];
    if (!item) return { ok: false, reason: '该部位没有装备' };
    if (bagFree(save) <= 0) return { ok: false, reason: '背包已满' };
    save.equip[slot] = null;
    save.bag.push(item);
    return { ok: true };
  }

  /** 一键装备：每个部位换上评分最高的装备。 */
  function equipBest(save) {
    let changed = 0;
    for (const slot of SLOT_IDS) {
      let best = null;
      let bestScore = save.equip[slot] ? itemScore(save.equip[slot]) : -1;
      for (const it of save.bag) {
        if (it.slot !== slot) continue;
        const s = itemScore(it);
        if (s > bestScore) { best = it; bestScore = s; }
      }
      if (best) {
        const idx = save.bag.indexOf(best);
        save.bag.splice(idx, 1);
        const prev = save.equip[slot];
        save.equip[slot] = best;
        if (prev) save.bag.push(prev);
        changed += 1;
      }
    }
    return changed;
  }

  /** 回收背包中指定品质及以下的未锁定装备，返回回收数量与金币。 */
  function recycleByQuality(save, maxQuality) {
    const keep = [];
    let count = 0;
    let gold = 0;
    for (const it of save.bag || []) {
      if (!it.locked && it.quality <= maxQuality) {
        count += 1;
        gold += recycleValue(it);
      } else keep.push(it);
    }
    save.bag = keep;
    save.gold += gold;
    save.stats.goldEarned = (save.stats.goldEarned || 0) + gold;
    return { count, gold };
  }

  /* ───────────────────────── 存档 ───────────────────────── */

  /** 新建存档。 */
  function newSave(name, cls) {
    const classId = CLASS_IDS.includes(cls) ? cls : 'warrior';
    const c = CLASSES[classId];
    const save = {
      v: SAVE_VERSION,
      createdAt: Date.now(),
      name: String(name || '').trim().slice(0, 12) || `${c.name}行者`,
      cls: classId,
      level: 1,
      exp: 0,
      reborn: 0,
      gold: 200,
      gems: 0,
      diamonds: 0,
      voucherCents: 0,
      bag: [],
      equip: Object.fromEntries(SLOT_IDS.map((s) => [s, null])),
      mats: { stone: 2, oil: 0, page: 0, pill: 0 },
      potions: { hp: 10, mp: 10, hpBig: 1, mpBig: 1 },
      skills: Object.fromEntries(c.skills.map((id, i) => [id, i === 0 ? 1 : 0])),
      mapId: 'village',
      title: 'newbie',
      stats: { kills: 0, bossKills: 0, goldEarned: 0, enhanceMax: 0, reborn: 0, siegeWins: 0, mythCount: 0, maxLevel: 1, enhances: 0, storyDone: 0 },
      achievements: {},
      daily: { date: dayKey(), kills: 0, bossKills: 0, enhances: 0, online: 0, claimed: {} },
      siege: { date: '', used: 0 },
      settings: { autoBattle: true, autoSkill: true, autoPick: true, autoRecycle: -1, autoPotion: 45, sound: true, sfx: true, sfxVolume: 100, music: true, musicVolume: 82, audioProfile: 3, skillFx: true, autoReborn: false, autoQuest: true, view: 2, reducedMotion: false },
      lastOnline: Date.now()
    };
    // 开局送一把优秀武器与一件衣服，直接能打。
    save.equip.weapon = makeItem(1, { slot: 'weapon', quality: 1, cls: classId });
    save.equip.armor = makeItem(1, { slot: 'armor', quality: 0 });
    return save;
  }

  /** 读档校验与修复：任何字段缺失或越界都回落到安全值。 */
  function normalizeSave(raw) {
    if (!raw || typeof raw !== 'object') return null;
    if (!CLASS_IDS.includes(raw.cls)) return null;
    const base = newSave(raw.name, raw.cls);
    const save = Object.assign(base, {});
    const num = (v, lo, hi, def) => {
      const n = Number(v);
      if (!Number.isFinite(n)) return def;
      return clamp(Math.floor(n), lo, hi);
    };
    save.createdAt = num(raw.createdAt, 0, Number.MAX_SAFE_INTEGER, base.createdAt);
    save.slotId = String(raw.slotId || '').slice(0, 20);
    save.name = String(raw.name || base.name).trim().slice(0, 12) || base.name;
    save.level = num(raw.level, 1, MAX_LEVEL, 1);
    save.exp = num(raw.exp, 0, expForLevel(save.level), 0);
    save.reborn = num(raw.reborn, 0, MAX_REBORN, 0);
    save.gold = num(raw.gold, 0, 1e12, base.gold);
    save.gems = num(raw.gems, 0, 1e9, 0);
    // 装备：逐件校验，坏数据直接丢弃。
    const fixItem = (it) => {
      if (!it || typeof it !== 'object') return null;
      if (!SLOT_IDS.includes(it.slot)) return null;
      if (!it.main || typeof it.main.stat !== 'string' || !STAT_META[it.main.stat]) return null;
      const slot = slotById(it.slot);
      const quality = num(it.quality, 0, QUALITIES.length - 1, 0);
      return {
        id: String(it.id || uid('it')).slice(0, 60),
        slot: it.slot,
        level: num(it.level, 1, 200, 1),
        quality,
        name: String(it.name || slot.name).slice(0, 40),
        enhance: num(it.enhance, 0, MAX_ENHANCE, 0),
        bless: num(it.bless, 0, 10, 0),
        main: { stat: slot.main, value: num(it.main.value, 1, 1e9, 1) },
        sub: it.sub && slot.sub && STAT_META[it.sub.stat]
          ? { stat: slot.sub, value: num(it.sub.value, 1, 1e9, 1) }
          : null,
        affixes: (Array.isArray(it.affixes) ? it.affixes : [])
          .filter((a) => a && AFFIX_BY_ID[a.stat])
          .slice(0, 5)
          .map((a) => ({ stat: a.stat, value: num(a.value, 1, 1e7, 1) })),
        locked: Boolean(it.locked),
        displayLocked: Boolean(it.displayLocked),
        displayWasLocked: Boolean(it.displayWasLocked),
        gun: Boolean(it.gun),
        range: it.gun ? 320 : undefined,
        projectileSpeed: it.gun ? 720 : undefined,
        radius: it.gun ? 6 : undefined,
        damagePower: it.gun ? 1.25 : undefined
      };
    };
    save.bag = (Array.isArray(raw.bag) ? raw.bag : []).map(fixItem).filter(Boolean).slice(0, BAG_SIZE);
    save.equip = Object.fromEntries(SLOT_IDS.map((s) => [s, fixItem(raw.equip && raw.equip[s])]));
    for (const key of MATERIAL_IDS) save.mats[key] = num(raw.mats && raw.mats[key], 0, 1e9, 0);
    for (const key of Object.keys(save.potions)) save.potions[key] = num(raw.potions && raw.potions[key], 0, 9999, 0);
    const skills = {};
    for (const id of CLASSES[save.cls].skills) {
      const lv = num(raw.skills && raw.skills[id], 0, MAX_SKILL_LEVEL, 0);
      // 已学技能只校验 id 与 0..30；转生回 1 级或旧档低等级都不得向下裁剪。
      skills[id] = lv;
    }
    if (!Object.values(skills).some((v) => v > 0)) skills[CLASSES[save.cls].skills[0]] = 1;
    save.skills = skills;
    save.mapId = MAP_BY_ID[raw.mapId] && !MAP_BY_ID[raw.mapId].siege ? raw.mapId : 'village';
    save.title = TITLES[raw.title] ? raw.title : 'newbie';
    for (const key of Object.keys(save.stats)) save.stats[key] = num(raw.stats && raw.stats[key], 0, 1e12, 0);
    save.stats.maxLevel = Math.max(save.stats.maxLevel, save.level);
    save.stats.reborn = Math.max(save.stats.reborn, save.reborn);
    save.achievements = {};
    for (const a of ACHIEVEMENTS) if (raw.achievements && raw.achievements[a.id]) save.achievements[a.id] = true;
    save.daily = {
      date: String((raw.daily && raw.daily.date) || dayKey()).slice(0, 10),
      kills: num(raw.daily && raw.daily.kills, 0, 1e9, 0),
      bossKills: num(raw.daily && raw.daily.bossKills, 0, 1e9, 0),
      enhances: num(raw.daily && raw.daily.enhances, 0, 1e9, 0),
      online: num(raw.daily && raw.daily.online, 0, 86400, 0),
      claimed: {}
    };
    for (const t of DAILY) if (raw.daily && raw.daily.claimed && raw.daily.claimed[t.id]) save.daily.claimed[t.id] = true;
    save.siege = {
      date: String((raw.siege && raw.siege.date) || '').slice(0, 10),
      used: num(raw.siege && raw.siege.used, 0, 99, 0)
    };
    for (const key of Object.keys(save.settings)) {
      const v = raw.settings ? raw.settings[key] : undefined;
      if (typeof base.settings[key] === 'boolean') save.settings[key] = typeof v === 'boolean' ? v : base.settings[key];
      else save.settings[key] = num(v, -1, 100, base.settings[key]);
    }
    // 音频 3 档：旧默认 30/65/82 统一提升到 82/100；玩家自定义音量保持不变。
    if (!(raw.settings && Number(raw.settings.audioProfile) >= 3)) {
      if ([30, 65].includes(save.settings.musicVolume)) save.settings.musicVolume = 82;
      if ([65, 85].includes(save.settings.sfxVolume)) save.settings.sfxVolume = 100;
      save.settings.audioProfile = 3;
    }
    // 视野档位：1 标准 / 2 广角 / 3 超广，越界一律回落到广角。
    save.settings.view = [1, 2, 3].indexOf(save.settings.view) >= 0 ? save.settings.view : 2;
    // 旧 sound 永久映射为音效开关；新存档可分别控制音乐、音效与技能特效。
    if (raw.settings && typeof raw.settings.sound === 'boolean' && typeof raw.settings.sfx !== 'boolean') save.settings.sfx = raw.settings.sound;
    save.lastOnline = num(raw.lastOnline, 0, Number.MAX_SAFE_INTEGER, Date.now());
    let live = null;
    if (typeof module === 'object' && module.exports) {
      try { live = require('./liveops.js'); } catch { live = null; }
    } else if (root.LG && root.LG.liveops) live = root.LG.liveops;
    if (live) live.normalizeInto(save, raw, Date.now());
    return save;
  }

  /** 存档 JSON 导出（带版本与时间戳）。 */
  function exportSave(save) {
    return JSON.stringify({ game: 'legend', v: SAVE_VERSION, exportedAt: Date.now(), save });
  }

  /** 导入存档文本，失败返回 null。 */
  function importSave(text) {
    try {
      const parsed = JSON.parse(String(text || ''));
      const raw = parsed && parsed.save ? parsed.save : parsed;
      return normalizeSave(raw);
    } catch {
      return null;
    }
  }

  /** 今日是否还能攻城（每日 1 次）。 */
  function siegeAvailable(save, ts) {
    const key = dayKey(ts);
    if (save.siege.date !== key) {
      save.siege.date = key;
      save.siege.used = 0;
    }
    return save.siege.used < 1;
  }

  return Object.freeze({
    clamp, randInt, randRange, pick, weightedIndex, fmt, uid,
    expForLevel, gainExp, monsterStats, baseStats, itemStats, itemScore, scoreStats,
    computeStats, attackInterval, calcDamage,
    rollQuality, makeItem, itemLine, slotById,
    enhanceCost, enhanceChance, tryEnhance, tryBless, recycleValue,
    rollDrops, skillPower, skillCost, upgradeSkill, classRank, skillName, rebornStatMultiplier, rebornSkillMultiplier, ascendStatMultiplier, ascendSkillMultiplier,
    rebornCost, canReborn, doReborn,
    mapUnlocked, mapLockReason, idleRates, offlineReward,
    createSiege, siegeTarget, siegeOnKill, siegeTick, siegeOnDeath, siegeReward,
    checkAchievements, titleUnlocked, availableTitles,
    dayKey, dailyReset, dailyProgress, claimDaily,
    bagFree, addItem, equipItem, unequipSlot, equipBest, recycleByQuality,
    newSave, normalizeSave, exportSave, importSave, siegeAvailable,
    STAT_WEIGHT
  });
}));
