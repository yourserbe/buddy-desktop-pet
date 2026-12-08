'use strict';

/**
 * 《烬火纪元》世界层：地图、实体、自动战斗、技能、掉落、召唤与攻城战。
 *
 * 纯 Canvas 2D + requestAnimationFrame，所有数值来自 logic 层，存档由外部注入。
 */
(function (root) {
  const LG = root.LG = root.LG || {};
  const DATA = LG.DATA;
  const L = LG.logic;
  const ART = LG.art;

  const NPCS = Object.freeze([
    Object.freeze({ id: 'shop', name: '药店老板', panel: 'shop', color: '#ff7a59', accent: '#ffd9c2', weapon: 'staff', dx: -180, dy: -40 }),
    Object.freeze({ id: 'smith', name: '铁匠', panel: 'enhance', color: '#d6b56d', accent: '#fff0c2', weapon: 'sword', dx: 180, dy: -40 }),
    Object.freeze({ id: 'reborn', name: '转生使者', panel: 'reborn', color: '#b978ff', accent: '#e6d4ff', weapon: 'talisman', dx: -90, dy: -150 }),
    Object.freeze({ id: 'siege', name: '攻城传送使', panel: 'siege', color: '#ff4d6a', accent: '#ffd0d8', weapon: 'sword', dx: 90, dy: -150 })
  ]);

  /** 每张野外地图同时存活的普通怪数量。 */
  const MOB_CAP = 26;
  const SIEGE_SPAWN_GAP = 1.1;
  /** 野外地图出生点周围的营地半径：圈内快速回复、怪物不会主动攻击。 */
  const CAMP_RADIUS = 170;
  /** 怪物主动仇恨半径与脱战距离。 */
  const AGGRO_RADIUS = 185;
  const LEASH = 520;
  /** 复活后的无敌时间（秒）。 */
  const REVIVE_INVULN = 2.5;

  /**
   * 创建世界。
   * @param {object} opts {canvas, getSave, hooks}
   * @returns {object} 世界 API
   */
  function createWorld(opts) {
    const canvas = opts.canvas;
    const ctx = canvas.getContext('2d');
    const getSave = opts.getSave;
    const hooks = opts.hooks || {};
    const emit = (name, a, b, c) => { if (typeof hooks[name] === 'function') hooks[name](a, b, c); };

    const W = {
      w: 2400, h: 1700, time: 0,
      cam: { x: 0, y: 0, w: 800, h: 600, zoom: 1, cssW: 800, cssH: 600, ratio: 1 },
      mapId: 'town', map: DATA.MAP_BY_ID.town, theme: ART.theme('town'),
      obstacles: [], decos: [], marks: [], npcs: [],
      monsters: [], drops: [], projectiles: [], effects: [], texts: [],
      summon: null, siege: null, siegeTimer: 0,
      cds: {}, bossTimer: 0, spawnTimer: 0, keys: {},
      player: null
    };

    /* ───────────── 初始化 ───────────── */

    function ensurePlayer() {
      const save = getSave();
      if (!save) return null;
      if (!W.player || W.player.cls !== save.cls) {
        W.player = {
          x: W.w / 2, y: W.h / 2, cls: save.cls,
          weapon: save.cls === 'mage' ? 'staff' : (save.cls === 'taoist' || save.cls === 'talisman' ? 'talisman' : 'sword'),
          face: 1, walk: 0, swing: 0, hp: 1, mp: 1, maxHp: 1, maxMp: 1, stats: null,
          atkTimer: 0, target: null, lock: null, moveTo: null, manualT: 0,
          buffs: {}, potionCd: 0, dead: false, deadT: 0, fresh: true, invuln: 0, inCamp: false, range: DATA.CLASSES[save.cls].range
        };
      }
      return W.player;
    }

    /** 重新计算角色属性（装备 / 等级 / 增益变化后调用）。 */
    function refreshStats() {
      const save = getSave();
      const p = ensurePlayer();
      if (!save || !p) return;
      const extra = {};
      for (const key of Object.keys(p.buffs)) {
        const b = DATA.BUFFS[key];
        if (!b) continue;
        if (b.atk) extra.atk = (extra.atk || 0) + b.atk;
        if (b.dmgRed) extra.dmgRed = (extra.dmgRed || 0) + b.dmgRed;
        if (b.lifesteal) extra.lifesteal = (extra.lifesteal || 0) + b.lifesteal;
      }
      p.stats = L.computeStats(save, extra);
      p.maxHp = p.stats.hp;
      p.maxMp = p.stats.mp;
      p.hp = Math.min(p.hp, p.maxHp);
      p.mp = Math.min(p.mp, p.maxMp);
      p.range = DATA.CLASSES[save.cls].range;
      p.reborn = save.reborn || 0;
      p.rank = L.classRank(save.cls, save.reborn).tier;
      if (W.summon) {
        W.summon.atk = Math.round(p.stats.atk * 0.65);
      }
      // 首次创建时满血满蓝，避免出现「1 点生命」的开局。
      if (p.fresh) { p.hp = p.maxHp; p.mp = p.maxMp; p.fresh = false; }
    }

    /* ───────────── 地图 ───────────── */

    function spawnPoint() {
      if (W.map.siege) return { x: W.w / 2, y: W.h - 160 };
      return { x: W.w / 2, y: W.h / 2 };
    }

    function freeSpot(minDistPlayer) {
      const p = W.player;
      for (let i = 0; i < 40; i += 1) {
        const x = 80 + Math.random() * (W.w - 160);
        const y = 80 + Math.random() * (W.h - 160);
        if (minDistPlayer && p && Math.hypot(x - p.x, y - p.y) < minDistPlayer) continue;
        if (hitsObstacle(x, y, 26)) continue;
        return { x, y };
      }
      return { x: 80 + Math.random() * (W.w - 160), y: 80 + Math.random() * (W.h - 160) };
    }

    function hitsObstacle(x, y, pad) {
      for (const ob of W.obstacles) {
        if (Math.hypot(x - ob.x, y - ob.y) < ob.r + pad) return true;
      }
      return false;
    }

    /**
     * 进入地图。
     * @param {string} mapId 地图 id
     * @param {object} [o] {keepSiege}
     */
    function loadMap(mapId, o = {}) {
      const save = getSave();
      const map = DATA.MAP_BY_ID[mapId];
      if (!map) return false;
      W.mapId = mapId;
      W.map = map;
      W.theme = ART.theme(map.theme);
      if (map.siege) { W.w = 1800; W.h = 1500; }
      else if (map.safe) { W.w = 1400; W.h = 1000; }
      else { W.w = 2400; W.h = 1700; }
      W.monsters = [];
      W.drops = [];
      W.projectiles = [];
      W.effects = [];
      W.texts = [];
      W.summon = null;
      W.npcs = [];
      W.marks = [];
      W.obstacles = [];
      W.decos = [];
      W.bossTimer = 0;
      W.spawnTimer = 0;
      const p = ensurePlayer();
      if (p && !p.stats) refreshStats();
      const center = spawnPoint();
      if (!map.safe && !map.siege) {
        for (let i = 0; i < 36; i += 1) {
          const spot = freeSpot(0);
          if (Math.hypot(spot.x - center.x, spot.y - center.y) < 150) continue;
          W.obstacles.push({ x: spot.x, y: spot.y, r: 20 + Math.random() * 16 });
        }
      }
      const decoCount = Math.round((W.w * W.h) / 14000);
      for (let i = 0; i < decoCount; i += 1) {
        W.decos.push({
          x: Math.random() * W.w, y: Math.random() * W.h,
          r: 3 + Math.random() * 7, a: 0.25 + Math.random() * 0.4,
          k: Math.floor(Math.random() * 3), c: Math.random() < 0.3,
          glow: map.theme === 'lava' || map.theme === 'abyss'
        });
      }
      if (map.safe) {
        for (const n of NPCS) {
          W.npcs.push(Object.assign({}, n, { x: center.x + n.dx, y: center.y + n.dy }));
        }
      }
      if (map.siege) {
        W.marks.push({ kind: 'flag', x: W.w / 2, y: 300 });
        for (let i = 0; i < DATA.SIEGE.gates; i += 1) {
          W.marks.push({ kind: 'gate', index: i, x: W.w / 2, y: 1120 - i * 260 });
        }
        W.marks.push({ kind: 'gate', index: -1, x: W.w / 2, y: 1120 - DATA.SIEGE.gates * 260, hidden: true });
      }
      if (p) {
        p.x = center.x;
        p.y = center.y;
        p.moveTo = null;
        p.target = null;
        p.lock = null;
      }
      if (!map.siege) W.siege = null;
      if (!o.keepSiege && save) {
        save.mapId = mapId;
        emit('changed');
      }
      if (!map.safe && !map.siege) {
        for (let i = 0; i < MOB_CAP; i += 1) spawnMob();
        W.bossTimer = map.bossRespawn;
      }
      emit('mapChanged', mapId);
      return true;
    }

    /* ───────────── 怪物 ───────────── */

    function spawnMonster(tplId, x, y, extra) {
      const st = L.monsterStats(tplId);
      const m = {
        uid: L.uid('m'), tpl: tplId, st, x, y, homeX: x, homeY: y,
        hp: st.hp, maxHp: st.hp, atkTimer: 0.5 + Math.random(),
        target: null, dead: false, deadT: 0, hit: 0, face: 1,
        slowT: 0, dotT: 0, dotDmg: 0, returning: false
      };
      if (extra) Object.assign(m, extra);
      W.monsters.push(m);
      return m;
    }

    function spawnMob() {
      const mobs = W.map.mobs;
      if (!mobs || !mobs.length) return null;
      const spot = freeSpot(340);
      return spawnMonster(L.pick(mobs), spot.x, spot.y);
    }

    function spawnBoss() {
      const bossId = W.map.boss;
      if (!bossId) return;
      const spot = freeSpot(650);
      const m = spawnMonster(bossId, spot.x, spot.y, { isBoss: true });
      emit('announce', `首领降临：${m.st.name}`);
      emit('log', `【首领】${m.st.name} 出现在 ${W.map.name}！`, 'boss');
      emit('sfx', 'boss');
    }

    function aliveCount(filter) {
      let n = 0;
      for (const m of W.monsters) if (!m.dead && (!filter || filter(m))) n += 1;
      return n;
    }

    /* ───────────── 伤害与死亡 ───────────── */

    function addText(x, y, text, color, size) {
      W.texts.push({ x, y, text, color, size, t: 0, dur: 0.9 });
      if (W.texts.length > 60) W.texts.shift();
    }

    function addEffect(kind, x, y, r, color, dur) {
      W.effects.push({ kind, x, y, r, color, t: 0, dur: dur || 0.4 });
      if (W.effects.length > 80) W.effects.shift();
    }

    function damageMonster(m, res, src) {
      if (m.dead) return;
      const p = W.player;
      if (res.miss) {
        addText(m.x, m.y - 20, '闪避', '#9aa3c7');
        return;
      }
      m.hp -= res.dmg;
      m.hit = 0.12;
      m.target = src === 'summon' && W.summon ? W.summon : p;
      if (m.target === p) m.returning = false;
      addText(m.x + (Math.random() * 16 - 8), m.y - 22, res.crit ? `暴击 ${res.dmg}` : String(res.dmg), res.crit ? '#ffd166' : '#ffffff', res.crit ? 16 : 13);
      if (src === 'player' && p.stats.lifesteal > 0 && p.hp > 0) {
        p.hp = Math.min(p.maxHp, p.hp + Math.round(res.dmg * p.stats.lifesteal / 100));
      }
      if (m.hp <= 0) killMonster(m);
    }

    function killMonster(m) {
      const save = getSave();
      const p = W.player;
      m.dead = true;
      m.deadT = m.isBoss ? 1.2 : 0.6;
      m.hp = 0;
      const st = m.st;
      save.stats.kills = (save.stats.kills || 0) + 1;
      save.daily.kills = (save.daily.kills || 0) + 1;
      if (st.boss) {
        save.stats.bossKills = (save.stats.bossKills || 0) + 1;
        save.daily.bossKills = (save.daily.bossKills || 0) + 1;
      }
      const ups = L.gainExp(save, st.exp);
      addText(p.x, p.y - 40, `经验 +${st.exp}`, '#7fd8ff', 12);
      const drops = L.rollDrops(m.tpl, { luck: p.stats.luck, cls: save.cls });
      for (const d of drops) {
        if (d.type === 'gold') {
          save.gold += d.amount;
          save.stats.goldEarned = (save.stats.goldEarned || 0) + d.amount;
          addText(m.x + (Math.random() * 30 - 15), m.y - 6, `+${d.amount} 金币`, '#ffd166', 12);
        } else if (d.type === 'item') {
          W.drops.push({ type: 'item', item: d.item, x: m.x + (Math.random() * 60 - 30), y: m.y + (Math.random() * 40 - 20), t: 0 });
        } else if (d.type === 'material') {
          W.drops.push({ type: 'material', id: d.id, count: d.count, x: m.x + (Math.random() * 60 - 30), y: m.y + (Math.random() * 40 - 20), t: 0 });
        }
      }
      if (ups > 0) {
        // 升级后必须重算属性，否则会一直用旧等级的面板打架。
        refreshStats();
        p.hp = p.maxHp;
        p.mp = p.maxMp;
        addEffect('ring', p.x, p.y, 90, '#ffd166', 0.8);
        emit('announce', `升级！当前 ${save.level} 级`);
        emit('log', `恭喜升至 ${save.level} 级，生命与魔法已回满。`, 'level');
        emit('sfx', 'level');
      }
      if (st.boss) {
        emit('log', `【击杀】${st.name} 倒下了，掉落已散落一地。`, 'boss');
        emit('sfx', 'boss');
      }
      emit('sfx', 'kill');
      if (W.siege) {
        const ev = L.siegeOnKill(W.siege, m.tpl);
        if (ev) onSiegeEvent(ev);
      }
      emit('changed');
    }

    function damagePlayer(res, from) {
      const p = W.player;
      if (p.dead || p.invuln > 0) return;
      if (res.miss) {
        addText(p.x, p.y - 26, '闪避', '#9aa3c7');
        return;
      }
      p.hp -= res.dmg;
      addText(p.x, p.y - 26, `-${res.dmg}`, res.crit ? '#ff4d6a' : '#ff8a8a', res.crit ? 15 : 12);
      if (p.hp <= 0) {
        p.hp = 0;
        p.dead = true;
        p.deadT = 3;
        p.target = null;
        p.lock = null;
        p.moveTo = null;
        emit('log', from ? `你被 ${from.st.name} 击倒了，3 秒后原地复活。` : '你被击倒了。', 'death');
        emit('sfx', 'death');
        if (W.siege) {
          const ev = L.siegeOnDeath(W.siege);
          if (ev) onSiegeEvent(ev);
        }
      }
    }

    /* ───────────── 技能 ───────────── */

    function canCast(id) {
      const save = getSave();
      const sk = DATA.SKILLS[id];
      if (!sk || !save.skills[id]) return false;
      if ((W.cds[id] || 0) > 0) return false;
      return W.player.mp >= sk.mp;
    }

    function cast(id) {
      const save = getSave();
      const p = W.player;
      const sk = DATA.SKILLS[id];
      const lv = save.skills[id];
      const power = L.skillPower(id, lv);
      p.mp -= sk.mp;
      W.cds[id] = sk.cd;
      emit('sfx', 'skill');
      if (sk.type === 'single') {
        const m = p.target;
        if (!m || m.dead) return;
        p.swing = 1;
        if (save.cls === 'warrior') {
          addEffect('slash', m.x, m.y, 34, sk.color, 0.3);
          damageMonster(m, L.calcDamage(p.stats, m, power), 'player');
        } else {
          W.projectiles.push({
            x: p.x, y: p.y - 10, tx: m.x, ty: m.y, target: m, speed: 520, color: sk.color, size: 6 + (p.rank || 1) * 0.45, rank: p.rank || 1,
            onHit: (mm) => damageMonster(mm, L.calcDamage(p.stats, mm, power), 'player')
          });
        }
        return;
      }
      if (sk.type === 'aoe') {
        const center = p.target && !p.target.dead ? p.target : p;
        const cx = sk.range ? center.x : p.x;
        const cy = sk.range ? center.y : p.y;
        if (sk.dot) {
          addEffect('poison', cx, cy, sk.radius, sk.color, 1.2);
          for (const m of W.monsters) {
            if (m.dead || Math.hypot(m.x - cx, m.y - cy) > sk.radius) continue;
            m.dotT = sk.dotTime;
            m.dotDmg = Math.max(1, Math.round(p.stats.atk * sk.dot));
          }
        } else {
          const kind = id === 'm-meteor' ? 'meteor' : (id === 'm-thunder' ? 'bolt' : 'blast');
          addEffect(kind, cx, cy, sk.radius, sk.color, 0.5);
          if (id === 'm-meteor') addEffect('blast', cx, cy, sk.radius, sk.color, 0.6);
          for (const m of W.monsters.slice()) {
            if (m.dead || Math.hypot(m.x - cx, m.y - cy) > sk.radius) continue;
            damageMonster(m, L.calcDamage(p.stats, m, power), 'player');
          }
        }
        return;
      }
      if (sk.type === 'buff') {
        p.buffs[sk.buff] = sk.duration;
        refreshStats();
        addEffect('ring', p.x, p.y, 70, sk.color, 0.5);
        if (sk.buff === 'guard' || sk.buff === 'ice') {
          for (const m of W.monsters) {
            if (m.dead) continue;
            const d = Math.hypot(m.x - p.x, m.y - p.y);
            if (d > 170) continue;
            if (sk.buff === 'guard' && !m.st.boss) {
              const k = (m.x - p.x) / (d || 1);
              const j = (m.y - p.y) / (d || 1);
              m.x = L.clamp(m.x + k * 70, 40, W.w - 40);
              m.y = L.clamp(m.y + j * 70, 40, W.h - 40);
            }
            if (sk.buff === 'ice') m.slowT = 4;
          }
        }
        emit('log', `施放【${sk.name}】。`, 'skill');
        return;
      }
      if (sk.type === 'summon') {
        if (W.summon) return;
        W.summon = {
          x: p.x + 30 * p.face, y: p.y + 10, hp: Math.round(p.maxHp * 3), maxHp: Math.round(p.maxHp * 3),
          atk: Math.round(p.stats.atk * power), atkTimer: 0, face: 1, hit: 0, target: null,
          kind: sk.summon || 'spirit', rank: p.rank || 1
        };
        addEffect('ring', W.summon.x, W.summon.y, 50, sk.color, 0.5);
        emit('log', `${sk.summon === 'skeleton' ? '骨架' : '战魂'}应召而来。`, 'skill');
        return;
      }
      if (sk.type === 'heal') {
        const heal = Math.round(p.maxHp * sk.power);
        p.hp = Math.min(p.maxHp, p.hp + heal);
        addEffect('plus', p.x, p.y - 10, 20, sk.color, 0.6);
        addText(p.x, p.y - 30, `+${heal}`, '#58d68d', 14);
        if (W.summon) {
          W.summon.hp = Math.min(W.summon.maxHp, W.summon.hp + Math.round(W.summon.maxHp * sk.power));
          addEffect('plus', W.summon.x, W.summon.y - 10, 20, sk.color, 0.6);
        }
      }
    }

    /** 自动技能决策：按解锁顺序从高到低挑一个当前有用的技能。 */
    function tryAutoSkill() {
      const save = getSave();
      const p = W.player;
      if (!save.settings.autoSkill) return false;
      const ids = DATA.CLASSES[save.cls].skills;
      for (let i = ids.length - 1; i >= 0; i -= 1) {
        const id = ids[i];
        const sk = DATA.SKILLS[id];
        if (!canCast(id)) continue;
        const t = p.target;
        const dist = t ? Math.hypot(t.x - p.x, t.y - p.y) : Infinity;
        if (sk.type === 'single') {
          if (t && !t.dead && dist <= (sk.range || p.range + 24)) { cast(id); return true; }
        } else if (sk.type === 'aoe') {
          if (sk.range) {
            if (t && !t.dead && dist <= sk.range) { cast(id); return true; }
          } else if (nearCount(p.x, p.y, sk.radius) >= 1) { cast(id); return true; }
        } else if (sk.type === 'buff') {
          if (p.hp / p.maxHp < 0.8 && nearCount(p.x, p.y, 180) >= 1) { cast(id); return true; }
        } else if (sk.type === 'summon') {
          if (!W.summon && t && !t.dead) { cast(id); return true; }
        } else if (sk.type === 'heal') {
          if (p.hp / p.maxHp < 0.55) { cast(id); return true; }
        }
      }
      return false;
    }

    function nearCount(x, y, r) {
      let n = 0;
      for (const m of W.monsters) {
        if (!m.dead && Math.hypot(m.x - x, m.y - y) <= r) n += 1;
      }
      return n;
    }

    /* ───────────── 玩家 ───────────── */

    function moveToward(ent, tx, ty, speed, dt) {
      const dx = tx - ent.x;
      const dy = ty - ent.y;
      const d = Math.hypot(dx, dy);
      if (d < 1) return true;
      const step = Math.min(d, speed * dt);
      ent.x += (dx / d) * step;
      ent.y += (dy / d) * step;
      if (Math.abs(dx) > 2) ent.face = dx > 0 ? 1 : -1;
      return d - step < 2;
    }

    function usePotion(kind) {
      const save = getSave();
      const p = W.player;
      if (p.dead) return false;
      const big = kind.endsWith('Big');
      const key = kind;
      if ((save.potions[key] || 0) <= 0) return false;
      if (p.potionCd > 0) return false;
      const isHp = kind.startsWith('hp');
      if (isHp) {
        if (p.hp >= p.maxHp) return false;
        p.hp = Math.min(p.maxHp, p.hp + Math.round(p.maxHp * (big ? 0.7 : 0.35)));
      } else {
        if (p.mp >= p.maxMp) return false;
        p.mp = Math.min(p.maxMp, p.mp + Math.round(p.maxMp * (big ? 0.7 : 0.35)));
      }
      save.potions[key] -= 1;
      p.potionCd = 0.8;
      emit('sfx', 'potion');
      emit('changed');
      return true;
    }

    function autoPotion() {
      const save = getSave();
      const p = W.player;
      const threshold = Number(save.settings.autoPotion) || 0;
      if (threshold <= 0 || p.potionCd > 0) return;
      const ratio = p.hp / p.maxHp;
      if (ratio * 100 >= threshold) return;
      if (ratio < 0.3 && usePotion('hpBig')) return;
      if (usePotion('hp')) return;
      if (usePotion('hpBig')) return;
    }

    function pickTarget() {
      const save = getSave();
      const p = W.player;
      if (p.lock && !p.lock.dead) { p.target = p.lock; return; }
      p.lock = null;
      // 没有距离上限：找不到近处目标时会主动去追最近的怪，避免原地发呆。
      // 常规地图上不主动惹等级高出自己 3 级以上的怪；攻城战不做等级过滤。
      const maxLv = save.level + 3;
      let best = null;
      let bestD = Infinity;
      let fallback = null;
      let fallbackD = Infinity;
      for (const m of W.monsters) {
        if (m.dead) continue;
        const d = Math.hypot(m.x - p.x, m.y - p.y);
        if (m.isBoss && d > 450) continue; // 远处的首领不主动去送死
        if (d < fallbackD) { fallback = m; fallbackD = d; }
        if (!W.siege && m.st.lv > maxLv) continue;
        if (d < bestD) { best = m; bestD = d; }
      }
      p.target = best || fallback;
    }

    function updatePlayer(dt) {
      const save = getSave();
      const p = W.player;
      if (p.dead) {
        p.deadT -= dt;
        if (p.deadT <= 0) {
          p.dead = false;
          p.hp = p.maxHp;
          p.mp = p.maxMp;
          p.invuln = REVIVE_INVULN;
          const sp = spawnPoint();
          p.x = sp.x;
          p.y = sp.y;
          // 复活后周围怪物全部脱战回巢，避免在出生点被反复围殴。
          for (const m of W.monsters) {
            if (m.dead) continue;
            m.target = null;
            m.returning = true;
          }
          addEffect('ring', p.x, p.y, 80, '#7fd8ff', 0.6);
          emit('log', '你已在出生点复活。', 'system');
        }
        return;
      }
      // 增益计时
      let buffChanged = false;
      for (const key of Object.keys(p.buffs)) {
        p.buffs[key] -= dt;
        if (p.buffs[key] <= 0) { delete p.buffs[key]; buffChanged = true; }
      }
      if (buffChanged) refreshStats();
      // 回复
      const camp = spawnPoint();
      const inCamp = !W.map.safe && !W.map.siege && Math.hypot(p.x - camp.x, p.y - camp.y) < CAMP_RADIUS;
      p.inCamp = inCamp;
      const safe = W.map.safe || inCamp;
      p.hp = Math.min(p.maxHp, p.hp + p.maxHp * (safe ? 0.08 : 0.006) * dt);
      p.mp = Math.min(p.maxMp, p.mp + p.maxMp * (safe ? 0.08 : 0.012) * dt);
      if (p.invuln > 0) p.invuln -= dt;
      p.potionCd = Math.max(0, p.potionCd - dt);
      p.atkTimer = Math.max(0, p.atkTimer - dt);
      p.swing = Math.max(0, p.swing - dt * 4);
      p.manualT = Math.max(0, p.manualT - dt);
      for (const key of Object.keys(W.cds)) {
        if (W.cds[key] > 0) W.cds[key] = Math.max(0, W.cds[key] - dt);
      }
      autoPotion();

      const speed = DATA.CLASSES[save.cls].speed * (1 + (p.stats.mspd || 0) / 100);
      // 键盘移动优先
      let kx = 0;
      let ky = 0;
      if (W.keys.left) kx -= 1;
      if (W.keys.right) kx += 1;
      if (W.keys.up) ky -= 1;
      if (W.keys.down) ky += 1;
      if (kx || ky) {
        const len = Math.hypot(kx, ky) || 1;
        p.x += (kx / len) * speed * dt;
        p.y += (ky / len) * speed * dt;
        p.face = kx > 0 ? 1 : (kx < 0 ? -1 : p.face);
        p.walk += dt;
        p.moveTo = null;
        p.manualT = 1.2;
      } else if (p.moveTo) {
        if (moveToward(p, p.moveTo.x, p.moveTo.y, speed, dt)) p.moveTo = null;
        p.walk += dt;
        p.manualT = 0.4;
      }

      // 自动战斗
      // 生命告急且没有药水时自动撤回营地补给。
      if (!p.retreating && !inCamp && !W.map.safe && !W.map.siege && p.hp / p.maxHp < 0.25
        && (save.potions.hp || 0) + (save.potions.hpBig || 0) === 0) {
        p.retreating = true;
        p.moveTo = { x: camp.x, y: camp.y };
        p.manualT = 4;
        emit('log', '生命告急且没有药水，自动撤回营地补给。', 'system');
      }
      if (p.retreating && inCamp && p.hp / p.maxHp > 0.85) p.retreating = false;
      if (save.settings.autoBattle && p.manualT <= 0 && !W.map.safe && !p.retreating) {
        if (!p.target || p.target.dead) pickTarget();
        const t = p.target;
        if (t && !t.dead) {
          const d = Math.hypot(t.x - p.x, t.y - p.y);
          const range = p.range + (t.st.size - 1) * 12;
          if (d > range) {
            moveToward(p, t.x, t.y, speed, dt);
            p.walk += dt;
          } else {
            p.face = t.x >= p.x ? 1 : -1;
            if (!tryAutoSkill() && p.atkTimer <= 0) {
              p.atkTimer = L.attackInterval(p.stats);
              p.swing = 1;
              if (save.cls === 'warrior') {
                addEffect('slash', t.x, t.y, 26, '#ffffff', 0.22);
                damageMonster(t, L.calcDamage(p.stats, t, 1), 'player');
                emit('sfx', 'hit');
              } else {
                W.projectiles.push({
                  x: p.x, y: p.y - 10, tx: t.x, ty: t.y, target: t, speed: 480,
                  color: DATA.CLASSES[save.cls].accent, size: save.cls === 'talisman' ? 5 : 4,
                  onHit: (mm) => damageMonster(mm, L.calcDamage(p.stats, mm, 1), 'player')
                });
                emit('sfx', 'shoot');
              }
            }
          }
        } else if (W.siege) {
          // 攻城夺旗阶段：没有敌人时自动走向旗点。
          const flag = W.marks.find((mk) => mk.kind === 'flag');
          if (flag && W.siege.phase === 'flag') {
            if (Math.hypot(flag.x - p.x, flag.y + 40 - p.y) > 30) moveToward(p, flag.x, flag.y + 40, speed, dt);
            p.walk += dt;
          }
        }
      }
      // 边界与障碍
      p.x = L.clamp(p.x, 24, W.w - 24);
      p.y = L.clamp(p.y, 24, W.h - 24);
      for (const ob of W.obstacles) {
        const dx = p.x - ob.x;
        const dy = p.y - ob.y;
        const d = Math.hypot(dx, dy);
        const min = ob.r * 0.75 + 12;
        if (d < min && d > 0.001) {
          p.x = ob.x + (dx / d) * min;
          p.y = ob.y + (dy / d) * min;
        }
      }
      // 拾取
      if (save.settings.autoPick) collectNear(130);
      // 攻城读条
      if (W.siege && W.siege.phase === 'flag') {
        const flag = W.marks.find((mk) => mk.kind === 'flag');
        if (flag && Math.hypot(flag.x - p.x, flag.y - p.y) < 110) {
          const ev = L.siegeTick(W.siege, dt);
          if (ev) onSiegeEvent(ev);
        }
      }
    }

    /* ───────────── 掉落 ───────────── */

    function collect(drop) {
      const save = getSave();
      const idx = W.drops.indexOf(drop);
      if (idx < 0) return false;
      if (drop.type === 'material') {
        save.mats[drop.id] = (save.mats[drop.id] || 0) + (drop.count || 1);
        addText(drop.x, drop.y - 10, `${DATA.MATERIALS[drop.id].name} +${drop.count || 1}`, DATA.MATERIALS[drop.id].color, 12);
        emit('sfx', 'pick');
        W.drops.splice(idx, 1);
        emit('changed');
        return true;
      }
      const item = drop.item;
      const auto = save.settings.autoRecycle;
      if (auto >= 0 && item.quality <= auto && !item.locked) {
        const gain = L.recycleValue(item);
        save.gold += gain;
        save.stats.goldEarned = (save.stats.goldEarned || 0) + gain;
        addText(drop.x, drop.y - 10, `回收 +${gain}`, '#ffd166', 12);
        W.drops.splice(idx, 1);
        emit('changed');
        return true;
      }
      const res = L.addItem(save, item);
      if (!res.ok) {
        emit('toast', res.reason || '背包已满', 'warn');
        return false;
      }
      const q = DATA.QUALITIES[item.quality];
      addText(drop.x, drop.y - 10, item.name, q.color, 12);
      if (item.quality >= 3) {
        emit('log', `获得${q.name}装备：${item.name}`, 'drop');
        emit('sfx', 'drop');
      } else emit('sfx', 'pick');
      if (res.recycled) emit('toast', '背包已满，已自动回收最差的一件装备', 'warn');
      W.drops.splice(idx, 1);
      emit('changed');
      return true;
    }

    function collectNear(radius) {
      const p = W.player;
      for (const d of W.drops.slice()) {
        if (Math.hypot(d.x - p.x, d.y - p.y) <= radius) collect(d);
      }
    }

    /* ───────────── 怪物 AI ───────────── */

    function updateMonsters(dt) {
      const p = W.player;
      const sum = W.summon;
      for (let i = W.monsters.length - 1; i >= 0; i -= 1) {
        const m = W.monsters[i];
        if (m.dead) {
          m.deadT -= dt;
          if (m.deadT <= 0) W.monsters.splice(i, 1);
          continue;
        }
        m.hit = Math.max(0, m.hit - dt);
        m.atkTimer = Math.max(0, m.atkTimer - dt);
        if (m.slowT > 0) m.slowT -= dt;
        if (m.dotT > 0) {
          m.dotT -= dt;
          m.dotAcc = (m.dotAcc || 0) + dt;
          if (m.dotAcc >= 1) {
            m.dotAcc -= 1;
            damageMonster(m, { dmg: m.dotDmg, crit: false, miss: false }, 'player');
            if (m.dead) continue;
          }
        }
        // 选取目标：优先召唤兽（若更近），否则玩家。
        let tgt = m.target;
        if (tgt === sum && (!sum || sum.hp <= 0)) tgt = null;
        if (!tgt && !m.returning) {
          const dp = p.dead ? Infinity : Math.hypot(p.x - m.x, p.y - m.y);
          const ds = sum && sum.hp > 0 ? Math.hypot(sum.x - m.x, sum.y - m.y) : Infinity;
          if (p.inCamp) { m.target = null; continue; }
          if (Math.min(dp, ds) < AGGRO_RADIUS) tgt = ds < dp ? sum : p;
          m.target = tgt;
        }
        if (m.returning) {
          const arrived = moveToward(m, m.homeX, m.homeY, m.st.speed * 1.3, dt);
          m.hp = Math.min(m.maxHp, m.hp + m.maxHp * 0.2 * dt);
          if (arrived) { m.returning = false; m.target = null; }
          continue;
        }
        if (!tgt) continue;
        const dHome = Math.hypot(m.x - m.homeX, m.y - m.homeY);
        if (dHome > LEASH || (tgt === p && p.dead)) {
          m.returning = true;
          m.target = null;
          continue;
        }
        const d = Math.hypot(tgt.x - m.x, tgt.y - m.y);
        const reach = m.st.range ? m.st.range : 34 + m.st.size * 10;
        if (d > reach) {
          const sp = m.st.speed * (m.slowT > 0 ? 0.5 : 1);
          moveToward(m, tgt.x, tgt.y, sp, dt);
        } else {
          m.face = tgt.x >= m.x ? 1 : -1;
          if (m.atkTimer <= 0) {
            m.atkTimer = 1.5;
            const src = { atk: m.st.atk, crit: 5, critDmg: 150, hit: 0 };
            if (m.st.range) {
              W.projectiles.push({
                x: m.x, y: m.y - 8, tx: tgt.x, ty: tgt.y, target: tgt, speed: 320, color: m.st.color, size: 4,
                onHit: (ent) => {
                  if (ent === p) damagePlayer(L.calcDamage(src, p.stats, 1), m);
                  else if (W.summon && ent === W.summon) damageSummon(L.calcDamage(src, { def: 0, dmgRed: 0, dodge: 0 }, 1));
                }
              });
            } else if (tgt === p) {
              damagePlayer(L.calcDamage(src, p.stats, 1), m);
            } else if (sum && tgt === sum) {
              damageSummon(L.calcDamage(src, { def: 0, dmgRed: 0, dodge: 0 }, 1));
            }
          }
        }
      }
    }

    function damageSummon(res) {
      const s = W.summon;
      if (!s || res.miss) return;
      s.hp -= res.dmg;
      s.hit = 0.12;
      if (s.hp <= 0) {
        W.summon = null;
        emit('log', '战魂消散了。', 'system');
      }
    }

    function updateSummon(dt) {
      const s = W.summon;
      const p = W.player;
      if (!s) return;
      s.hit = Math.max(0, s.hit - dt);
      s.atkTimer = Math.max(0, s.atkTimer - dt);
      let tgt = p.target && !p.target.dead ? p.target : null;
      if (!tgt) {
        let bestD = 320;
        for (const m of W.monsters) {
          if (m.dead) continue;
          const d = Math.hypot(m.x - p.x, m.y - p.y);
          if (d < bestD) { bestD = d; tgt = m; }
        }
      }
      if (tgt) {
        const d = Math.hypot(tgt.x - s.x, tgt.y - s.y);
        if (d > 40) moveToward(s, tgt.x, tgt.y, 150, dt);
        else if (s.atkTimer <= 0) {
          s.atkTimer = 1.3;
          addEffect('slash', tgt.x, tgt.y, 20, '#7ff0c0', 0.2);
          damageMonster(tgt, L.calcDamage({ atk: s.atk, crit: 5, critDmg: 150, hit: 0 }, tgt, 1), 'summon');
        }
      } else if (Math.hypot(p.x - s.x, p.y - s.y) > 90) {
        moveToward(s, p.x, p.y, 170, dt);
      }
    }

    /* ───────────── 攻城战 ───────────── */

    function startSiege() {
      const save = getSave();
      if (!L.mapUnlocked(save, 'citadel')) return { ok: false, reason: L.mapLockReason(save, 'citadel') || '尚未解锁' };
      if (!L.siegeAvailable(save)) return { ok: false, reason: '今日攻城次数已用完' };
      save.siege.used += 1;
      W.siege = L.createSiege();
      W.siegeTimer = 0;
      loadMap('citadel', { keepSiege: true });
      emit('announce', '攻城战开始：破门、斩将、夺旗、守城');
      emit('log', '【攻城】你已进入赤霄王城，击杀城门守卫打开通路。', 'boss');
      emit('changed');
      return { ok: true };
    }

    function leaveSiege(toMap) {
      W.siege = null;
      loadMap(toMap || 'town');
    }

    function gateMark() {
      const idx = W.siege ? W.siege.gate : 0;
      return W.marks.find((mk) => mk.kind === 'gate' && mk.index === idx) || null;
    }

    function updateSiege(dt) {
      const s = W.siege;
      if (!s || s.done) return;
      W.siegeTimer -= dt;
      if (W.siegeTimer > 0) return;
      W.siegeTimer = SIEGE_SPAWN_GAP;
      if (s.phase === 'gate') {
        const gate = gateMark();
        if (!gate) return;
        const need = DATA.SIEGE.gateGuards - aliveCount((m) => m.tpl === 'sguard');
        for (let i = 0; i < need; i += 1) {
          spawnMonster('sguard', gate.x + (Math.random() * 240 - 120), gate.y + (Math.random() * 60 - 30));
        }
      } else if (s.phase === 'general') {
        if (aliveCount((m) => m.tpl === 'sgeneral') === 0) {
          const flag = W.marks.find((mk) => mk.kind === 'flag');
          spawnMonster('sgeneral', flag.x, flag.y + 60, { isBoss: true });
          emit('announce', '守城将军现身！');
        }
      } else if (s.phase === 'defend') {
        const need = DATA.SIEGE.waveSize - aliveCount((m) => m.tpl === 'srebel');
        for (let i = 0; i < Math.min(need, 2); i += 1) {
          spawnMonster('srebel', W.w / 2 + (Math.random() * 400 - 200), 120 + Math.random() * 80);
        }
      }
    }

    function onSiegeEvent(ev) {
      const save = getSave();
      const s = W.siege;
      if (ev === 'gate-down') {
        emit('announce', `第 ${s.gate} 道城门已破`);
        emit('log', `【攻城】第 ${s.gate} 道城门被攻破。`, 'boss');
      } else if (ev === 'gates-down') {
        emit('announce', '城门全破，守城将军现身');
        emit('log', '【攻城】城门全破，直取守城将军！', 'boss');
      } else if (ev === 'general-down') {
        emit('announce', '将军已斩，夺取王旗！');
        emit('log', '【攻城】守城将军倒下，站到王旗旁开始夺旗。', 'boss');
      } else if (ev === 'flag-captured') {
        emit('announce', '王旗到手，击退反扑');
        emit('log', `【攻城】王旗到手，击退 ${DATA.SIEGE.waves} 波反扑即可称王。`, 'boss');
      } else if (ev === 'wave-clear') {
        emit('announce', `第 ${s.wave} 波反扑已击退`);
      } else if (ev === 'win') {
        const reward = L.siegeReward();
        save.gems += reward.gems;
        save.gold += reward.gold;
        save.stats.goldEarned = (save.stats.goldEarned || 0) + reward.gold;
        save.stats.siegeWins = (save.stats.siegeWins || 0) + 1;
        const chest = L.makeItem(Math.min(200, save.level + 3), { quality: Math.random() < 0.4 ? 5 : 4, cls: save.cls });
        L.addItem(save, chest);
        emit('announce', '攻城胜利！你已是王城霸主');
        emit('log', `【攻城】胜利！获得元宝 ${reward.gems}、金币 ${reward.gold} 与 ${chest.name}。`, 'boss');
        emit('sfx', 'level');
        emit('siegeEnd', true);
        emit('changed');
      } else if (ev === 'fail') {
        emit('announce', '攻城失败');
        emit('log', '【攻城】你阵亡次数过多，攻城失败。', 'death');
        emit('siegeEnd', false);
        emit('changed');
      }
    }

    /* ───────────── 帧循环 ───────────── */

    function update(dt) {
      const save = getSave();
      if (!save) return;
      W.time += dt;
      save.daily.online = Math.min(86400, (save.daily.online || 0) + dt);
      updatePlayer(dt);
      updateMonsters(dt);
      updateSummon(dt);
      if (W.siege) updateSiege(dt);
      // 野外刷怪
      if (!W.map.safe && !W.map.siege) {
        W.spawnTimer -= dt;
        if (W.spawnTimer <= 0) {
          W.spawnTimer = 1.4;
          if (aliveCount((m) => !m.isBoss) < MOB_CAP) spawnMob();
        }
        if (W.map.boss) {
          W.bossTimer -= dt;
          if (W.bossTimer <= 0) {
            W.bossTimer = W.map.bossRespawn;
            if (aliveCount((m) => m.isBoss) === 0) spawnBoss();
          }
        }
      }
      // 弹道
      for (let i = W.projectiles.length - 1; i >= 0; i -= 1) {
        const pr = W.projectiles[i];
        const tgt = pr.target;
        if (tgt) { pr.tx = tgt.x; pr.ty = tgt.y; }
        const dx = pr.tx - pr.x;
        const dy = pr.ty - pr.y;
        const d = Math.hypot(dx, dy);
        const step = pr.speed * dt;
        if (d <= step + 6) {
          W.projectiles.splice(i, 1);
          if (tgt && !(tgt.dead) && !(tgt.hp <= 0)) pr.onHit(tgt);
        } else {
          pr.x += (dx / d) * step;
          pr.y += (dy / d) * step;
        }
      }
      for (let i = W.effects.length - 1; i >= 0; i -= 1) {
        const e = W.effects[i];
        e.t += dt;
        if (e.t >= e.dur) W.effects.splice(i, 1);
      }
      for (let i = W.texts.length - 1; i >= 0; i -= 1) {
        const tx = W.texts[i];
        tx.t += dt;
        if (tx.t >= tx.dur) W.texts.splice(i, 1);
      }
      // 掉落 90 秒后消失，避免满地堆积。
      for (let i = W.drops.length - 1; i >= 0; i -= 1) {
        const d = W.drops[i];
        d.t += dt;
        if (d.t > 90) W.drops.splice(i, 1);
      }
      // 相机
      const p = W.player;
      const cam = W.cam;
      cam.x = L.clamp(p.x - cam.w / 2, 0, Math.max(0, W.w - cam.w));
      cam.y = L.clamp(p.y - cam.h / 2, 0, Math.max(0, W.h - cam.h));
    }

    function render() {
      const cam = W.cam;
      const th = W.theme;
      ctx.save();
      ART.drawGround(ctx, cam, W, th);
      ART.drawDeco(ctx, cam, W, th);
      drawMarks();
      drawRings();
      for (const d of W.drops) ART.drawDrop(ctx, d, cam, W.time);
      const list = [];
      for (const ob of W.obstacles) list.push({ y: ob.y, kind: 'ob', ref: ob });
      for (const m of W.monsters) list.push({ y: m.y, kind: 'mob', ref: m });
      for (const n of W.npcs) list.push({ y: n.y, kind: 'npc', ref: n });
      if (W.summon) list.push({ y: W.summon.y, kind: 'sum', ref: W.summon });
      if (W.player) list.push({ y: W.player.y, kind: 'pl', ref: W.player });
      list.sort((a, b) => a.y - b.y);
      for (const it of list) {
        if (it.kind === 'ob') ART.drawObstacle(ctx, cam, it.ref, th);
        else if (it.kind === 'mob') {
          const m = it.ref;
          if (m.dead) ctx.globalAlpha = Math.max(0, m.deadT / 0.6);
          ART.drawMonsterShape(ctx, { x: m.x - cam.x, y: m.y - cam.y, shape: m.st.shape, color: m.st.color, size: m.st.size, face: m.face, t: W.time, hit: m.hit > 0 });
          ctx.globalAlpha = 1;
          if (!m.dead) ART.drawMonsterBar(ctx, m, cam);
        } else if (it.kind === 'npc') ART.drawNpc(ctx, it.ref, cam, W.time);
        else if (it.kind === 'sum') ART.drawSummon(ctx, Object.assign({}, it.ref, { x: it.ref.x - cam.x, y: it.ref.y - cam.y }), W.time);
        else ART.drawPlayer(ctx, Object.assign({}, it.ref, { x: it.ref.x - cam.x, y: it.ref.y - cam.y }), W.time);
      }
      // 玩家名字
      const p = W.player;
      const save = getSave();
      if (p && save) {
        ctx.font = 'bold 12px "Microsoft YaHei", sans-serif';
        ctx.textAlign = 'center';
        ctx.lineWidth = 3;
        ctx.strokeStyle = 'rgba(0,0,0,0.7)';
        const label = `${save.name} Lv.${save.level}`;
        ctx.strokeText(label, p.x - cam.x, p.y - cam.y - 34);
        ctx.fillStyle = '#ffe9a8';
        ctx.fillText(label, p.x - cam.x, p.y - cam.y - 34);
      }
      for (const pr of W.projectiles) ART.drawProjectile(ctx, pr, cam);
      for (const e of W.effects) ART.drawEffect(ctx, e, cam);
      for (const tx of W.texts) ART.drawText(ctx, tx, cam);
      // 主题雾化
      ctx.fillStyle = th.fog;
      ctx.fillRect(0, 0, cam.w, cam.h);
      // 镜头暗角：画面边缘压暗，界面元素和战斗主体更突出
      // （旧内核 / 测试桩的 createRadialGradient 可能返回 undefined，这里做一次兜底）
      const vg = ctx.createRadialGradient
        ? ctx.createRadialGradient(
          cam.w / 2, cam.h / 2, Math.min(cam.w, cam.h) * 0.38,
          cam.w / 2, cam.h / 2, Math.max(cam.w, cam.h) * 0.78
        )
        : null;
      if (vg && vg.addColorStop) {
        vg.addColorStop(0, 'rgba(0,0,0,0)');
        vg.addColorStop(1, 'rgba(0,0,0,0.4)');
        ctx.fillStyle = vg;
      } else {
        ctx.fillStyle = 'rgba(0,0,0,0.12)';
      }
      ctx.fillRect(0, 0, cam.w, cam.h);
      ctx.restore();
    }

    /** 脚下光环：玩家金色实线圈，当前锁定目标红色虚线圈（会转动）。 */
    function drawRings() {
      const cam = W.cam;
      const p = W.player;
      if (!p) return;
      ctx.save();
      ctx.lineWidth = 2;
      ctx.strokeStyle = 'rgba(255, 209, 102, 0.5)';
      ctx.beginPath();
      ctx.ellipse(p.x - cam.x, p.y - cam.y + 14, 20, 8, 0, 0, Math.PI * 2);
      ctx.stroke();
      const t = p.target || p.lock;
      if (t && !t.dead) {
        ctx.strokeStyle = 'rgba(255, 77, 106, 0.75)';
        ctx.setLineDash([6, 4]);
        ctx.lineDashOffset = -(W.time || 0) * 28;
        ctx.beginPath();
        ctx.ellipse(t.x - cam.x, t.y - cam.y + 12, 24, 10, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    }

    function drawMarks() {
      const cam = W.cam;
      const s = W.siege;
      for (const mk of W.marks) {
        if (mk.hidden) continue;
        const x = mk.x - cam.x;
        const y = mk.y - cam.y;
        if (mk.kind === 'gate') {
          const broken = !s || s.gate > mk.index;
          ctx.save();
          ctx.fillStyle = broken ? '#3a2f24' : '#7a664a';
          ctx.fillRect(x - 150, y - 16, 300, 32);
          ctx.strokeStyle = '#2a2118';
          ctx.lineWidth = 2;
          ctx.strokeRect(x - 150, y - 16, 300, 32);
          if (!broken) {
            ctx.fillStyle = '#d6b56d';
            ctx.font = 'bold 12px "Microsoft YaHei", sans-serif';
            ctx.textAlign = 'center';
            ctx.fillText(`第 ${mk.index + 1} 道城门`, x, y + 4);
          }
          ctx.restore();
        } else if (mk.kind === 'flag') {
          ctx.save();
          ctx.fillStyle = '#6a5a3a';
          ctx.fillRect(x - 3, y - 60, 6, 70);
          ctx.fillStyle = s && s.phase !== 'flag' && s.phase !== 'gate' && s.phase !== 'general' ? '#58d68d' : '#ff4d6a';
          ctx.beginPath();
          ctx.moveTo(x + 3, y - 60);
          ctx.lineTo(x + 44, y - 48);
          ctx.lineTo(x + 3, y - 34);
          ctx.closePath();
          ctx.fill();
          ctx.strokeStyle = 'rgba(255,217,102,0.5)';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(x, y, 110, 0, Math.PI * 2);
          ctx.stroke();
          if (s && s.phase === 'flag') {
            ctx.strokeStyle = '#ffd166';
            ctx.lineWidth = 5;
            ctx.beginPath();
            ctx.arc(x, y, 110, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.min(1, s.flag / DATA.SIEGE.flagTime));
            ctx.stroke();
          }
          ctx.restore();
        }
      }
    }

    /* ───────────── 交互 ───────────── */

    /** 视口坐标 → 世界坐标（视口坐标是 CSS 像素，镜头拉远时要先除以 zoom）。 */
    function toWorld(sx, sy) {
      const z = W.cam.zoom || 1;
      return { x: sx / z + W.cam.x, y: sy / z + W.cam.y };
    }

    /** 点击场景：优先点怪物 / 掉落 / NPC，否则移动。 */
    function click(sx, sy) {
      const save = getSave();
      const p = W.player;
      if (!p || p.dead) return;
      const pt = toWorld(sx, sy);
      // 判定半径按世界单位算；镜头拉远后要除以 zoom，保证手指点起来还是那么大一块。
      const z = W.cam.zoom || 1;
      for (const m of W.monsters) {
        if (m.dead) continue;
        if (Math.hypot(m.x - pt.x, m.y - pt.y) < (26 * m.st.size + 8) / z) {
          p.lock = m;
          p.target = m;
          p.moveTo = null;
          p.manualT = 0;
          return 'monster';
        }
      }
      for (const d of W.drops.slice()) {
        if (Math.hypot(d.x - pt.x, d.y - pt.y) < 22 / z) {
          collect(d);
          return 'drop';
        }
      }
      for (const n of W.npcs) {
        if (Math.hypot(n.x - pt.x, n.y - pt.y) < 34 / z) {
          emit('openPanel', n.panel);
          return 'npc';
        }
      }
      if (save.settings.autoBattle) {
        // 自动战斗中点击地面：临时接管移动。
        p.moveTo = { x: L.clamp(pt.x, 24, W.w - 24), y: L.clamp(pt.y, 24, W.h - 24) };
        p.manualT = 0.8;
      } else {
        p.moveTo = { x: L.clamp(pt.x, 24, W.w - 24), y: L.clamp(pt.y, 24, W.h - 24) };
      }
      return 'ground';
    }

    /** 真实追踪：锁定当前目标并交给现有移动 / 自动战斗逻辑接近。 */
    function routeTarget() {
      const p = W.player;
      if (!p || p.dead) return false;
      if (!p.target || p.target.dead) pickTarget();
      const t = p.target;
      if (!t || t.dead) return false;
      p.lock = t;
      p.moveTo = { x: t.x, y: t.y };
      p.manualT = 0;
      return true;
    }

    function routeNearest() {
      const p = W.player;
      if (!p || p.dead) return false;
      p.lock = null;
      p.target = null;
      pickTarget();
      return routeTarget();
    }

    function routeSiege() {
      const p = W.player;
      const s = W.siege;
      if (!p || !s || s.done) return false;
      const target = L.siegeTarget(s);
      if (target.monster) {
        let best = null;
        let distance = Infinity;
        for (const m of W.monsters) {
          if (m.dead || m.tpl !== target.monster) continue;
          const d = Math.hypot(m.x - p.x, m.y - p.y);
          if (d < distance) { best = m; distance = d; }
        }
        if (best) { p.target = best; return routeTarget(); }
      }
      const flag = W.marks.find((mk) => mk.kind === 'flag');
      const gate = gateMark();
      const mark = s.phase === 'flag' ? flag : gate;
      if (!mark) return false;
      p.moveTo = { x: mark.x, y: mark.y + (s.phase === 'flag' ? 40 : 0) };
      p.manualT = 0;
      return true;
    }

    /** 手动施放技能（快捷键 / 点击技能栏）。 */
    function manualCast(id) {
      const p = W.player;
      if (!p || p.dead) return false;
      if (!canCast(id)) return false;
      const sk = DATA.SKILLS[id];
      const free = sk.type === 'buff' || sk.type === 'summon' || sk.type === 'heal';
      if (!free) {
        if (!p.target || p.target.dead) pickTarget();
        if (!p.target) return false;
      }
      p.manualT = 0;
      cast(id);
      return true;
    }

    function setKey(name, down) {
      W.keys[name] = down;
    }

    function resize(w, h, dpr) {
      const ratio = Math.min(2, dpr || 1);
      const cam = W.cam;
      cam.cssW = Math.max(320, Math.round(w));
      cam.cssH = Math.max(240, Math.round(h));
      cam.ratio = ratio;
      const z = cam.zoom || 1;
      canvas.width = Math.max(320, Math.round(w * ratio));
      canvas.height = Math.max(240, Math.round(h * ratio));
      // 画布物理像素 = CSS 像素 × ratio；再乘 zoom 才是「世界单位 → 像素」。
      ctx.setTransform(ratio * z, 0, 0, ratio * z, 0, 0);
      // cam.w / cam.h 是镜头能看到的世界范围，zoom 越小看得越广。
      cam.w = Math.max(320, Math.round(cam.cssW / z));
      cam.h = Math.max(240, Math.round(cam.cssH / z));
    }

    /** 调整视野：zoom < 1 拉远（看得更广），> 1 拉近。 */
    function setZoom(z) {
      const next = Math.min(1.5, Math.max(0.5, Number(z) || 1));
      if (W.cam.zoom === next) return;
      W.cam.zoom = next;
      resize(W.cam.cssW, W.cam.cssH, W.cam.ratio);
    }

    /** HUD 快照（供界面层轮询渲染）。 */
    function hud() {
      const p = W.player;
      const save = getSave();
      if (!p || !save) return null;
      return {
        hp: Math.max(0, Math.round(p.hp)), maxHp: p.maxHp,
        mp: Math.max(0, Math.round(p.mp)), maxMp: p.maxMp,
        cds: W.cds, buffs: Object.keys(p.buffs).map((k) => ({ id: k, left: p.buffs[k], ...DATA.BUFFS[k] })),
        siege: W.siege ? Object.assign({}, W.siege) : null,
        mapName: W.map.name, safe: Boolean(W.map.safe),
        target: p.target && !p.target.dead ? { name: p.target.st.name, hp: p.target.hp, maxHp: p.target.maxHp, boss: p.target.st.boss } : null,
        dead: p.dead, summon: W.summon ? { hp: W.summon.hp, maxHp: W.summon.maxHp } : null,
        monsters: W.monsters.filter((m) => !m.dead).length
      };
    }

    /** 小地图数据。 */
    function minimap() {
      return {
        w: W.w, h: W.h,
        player: W.player ? { x: W.player.x, y: W.player.y } : null,
        monsters: W.monsters.filter((m) => !m.dead).map((m) => ({ x: m.x, y: m.y, boss: m.st.boss })),
        drops: W.drops.map((d) => ({ x: d.x, y: d.y, item: d.type === 'item' })),
        npcs: W.npcs.map((n) => ({ x: n.x, y: n.y })),
        marks: W.marks.filter((mk) => !mk.hidden).map((mk) => ({ x: mk.x, y: mk.y, kind: mk.kind }))
      };
    }

    return {
      W, loadMap, update, render, click, setKey, resize, setZoom, hud, minimap, refreshStats,
      usePotion, startSiege, leaveSiege, collect, spawnMonster, cast, manualCast,
      routeTarget, routeNearest, routeSiege
    };
  }

  LG.createWorld = createWorld;
}(typeof self !== 'undefined' ? self : this));
