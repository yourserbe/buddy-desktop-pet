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
  const LO = LG.liveops || null;
  const LIVE = LG.LIVE || null;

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
  /** 侠客对决防止无限风筝 / 无限治疗：45 秒后停止拉扯，120 秒强制判定玩家获胜。 */
  const DUEL_ANTI_STALL_AT = 45;
  const DUEL_HARD_LIMIT = 120;
  const BOSS_PHASE_NAMES = Object.freeze(['封锁阶段', '过载阶段', '终末阶段']);
  const BOSS_PHASE_CD = Object.freeze([1, 0.86, 0.72]);
  const BOSS_PHASE_POWER = Object.freeze([1, 1.14, 1.3]);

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
    const clock = typeof opts.getNow === 'function' ? opts.getNow : () => Date.now();
    const gameRandom = typeof opts.random === 'function' ? opts.random : Math.random;
    const emit = (name, a, b, c) => { if (typeof hooks[name] === 'function') hooks[name](a, b, c); };

    const W = {
      w: 2400, h: 1700, time: 0,
      cam: { x: 0, y: 0, w: 800, h: 600, zoom: 1, cssW: 800, cssH: 600, ratio: 1 },
      mapId: 'town', map: DATA.MAP_BY_ID.town, theme: ART.theme('town'),
      obstacles: [], decos: [], marks: [], npcs: [], buildings: [],
      monsters: [], drops: [], projectiles: [], effects: [], texts: [],
      summon: null, siege: null, siegeTimer: 0, aiAlly: null, activityChallenge: null,
      worldBossEvent: null, worldBossLeave: 0, returnMap: 'town', liveTick: 0, visiblePlayers: [],
      duels: {}, duelCooldown: {},
      homeId: null, homeState: null, pendingHome: null, path: [], storyTrial: null,
      cds: {}, bossTimer: 0, spawnTimer: 0, keys: {},
      player: null
    };

    /* ───────────── 初始化 ───────────── */

    function ensurePlayer() {
      const save = getSave();
      if (!save) return null;
      const characterId = save.slotId || `${save.name}:${save.createdAt}`;
      if (!W.player || W.player.cls !== save.cls || W.player.characterId !== characterId) {
        W.player = {
          characterId,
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
      const gun = Boolean(save.equip && save.equip.weapon && save.equip.weapon.gun);
      p.range = gun ? 320 : DATA.CLASSES[save.cls].range;
      p.weapon = gun ? 'gun' : save.cls === 'mage' ? 'staff' : (save.cls === 'taoist' || save.cls === 'talisman' ? 'talisman' : 'sword');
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
        const x = 80 + gameRandom() * (W.w - 160);
        const y = 80 + gameRandom() * (W.h - 160);
        if (minDistPlayer && p && Math.hypot(x - p.x, y - p.y) < minDistPlayer) continue;
        if (hitsObstacle(x, y, 26)) continue;
        return { x, y };
      }
      return { x: 80 + gameRandom() * (W.w - 160), y: 80 + gameRandom() * (W.h - 160) };
    }

    function hitsObstacle(x, y, pad) {
      for (const ob of W.obstacles) {
        if (Math.hypot(x - ob.x, y - ob.y) < ob.r + pad) return true;
      }
      for (const b of W.buildings) if (x >= b.x - pad && x <= b.x + b.w + pad && y >= b.y - pad && y <= b.y + b.h + pad) return true;
      return false;
    }

    function virtualMap(mapId) {
      if (mapId === 'worldboss') return { id: mapId, name: '界壁异常带', minLv: 1, maxLv: 999, theme: 'abyss', mobs: [], boss: null, bossRespawn: 0, event: true, width: 1600, height: 1100, desc: '仅在真实时间窗内结算伤害。' };
      if (mapId === 'activity:sword') return { id: mapId, name: '灭世剑封印试炼', minLv: 1, maxLv: 999, theme: 'lava', mobs: [], boss: null, bossRespawn: 0, event: true, width: 1400, height: 1000 };
      if (mapId === 'activity:armor') return { id: mapId, name: '救世甲生息防线', minLv: 1, maxLv: 999, theme: 'cave', mobs: [], boss: null, bossRespawn: 0, event: true, width: 1400, height: 1000 };
      if (mapId.startsWith('home:')) {
        const id = mapId.slice(5); const home = LIVE && LIVE.HOMES.find((h) => h.id === id);
        if (!home) return null;
        return { id: mapId, name: home.name, minLv: 1, maxLv: 999, theme: 'town', safe: true, home: id, mobs: [], boss: null, bossRespawn: 0, width: 1100, height: 760 };
      }
      const trials = {
        'story:hangar': ['西侧魔神机库', 'cave', ['zombie', 'skeleton'], 28],
        'story:seal': ['东北石剑庭', 'swamp', ['spider', 'croc'], 46],
        'story:house': ['住宅断路现场', 'cave', ['bat', 'zombie'], 60],
        'story:north': ['北塔执行署', 'abyss', ['knight', 'priest'], 90],
        'story:core': ['天穹枢核心', 'abyss', ['knight', 'demon'], 100]
      };
      const t = trials[mapId];
      if (!t) return null;
      return { id: mapId, name: t[0], minLv: 1, maxLv: 999, theme: t[1], mobs: t[2], boss: null, bossRespawn: 0, event: true, storyLevel: t[3], width: 1600, height: 1100 };
    }

    /**
     * 进入地图。
     * @param {string} mapId 地图 id
     * @param {object} [o] {keepSiege}
     */
    function loadMap(mapId, o = {}) {
      const save = getSave();
      const map = DATA.MAP_BY_ID[mapId] || virtualMap(mapId);
      if (!map) return false;
      W.mapId = mapId;
      W.map = map;
      W.visiblePlayers = []; W.duels = {}; W.duelCooldown = {};
      if (W.player) { W.player.poisonT = 0; W.player.poisonDmg = 0; W.player.poisonSrc = null; }
      W.theme = ART.theme(map.theme);
      if (map.siege) { W.w = 1800; W.h = 1500; }
      else if (map.width && map.height) { W.w = map.width; W.h = map.height; }
      else if (map.safe) { W.w = 1400; W.h = 1000; }
      else { W.w = 2400; W.h = 1700; }
      if (!o.keepChallenge && !mapId.startsWith('activity:')) W.activityChallenge = null;
      W.homeId = map.home || null;
      W.homeState = map.home && save ? save.housing : null;
      W.pendingHome = null;
      W.path = [];
      W.worldBossLeave = 0;
      // 旧地图的读条引用在数组清空前显式取消，外部测试或延迟回调也不能再结算。
      for (const m of W.monsters) cancelEnemyCast(m);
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
      W.buildings = [];
      W.aiAlly = null;
      if (mapId !== 'worldboss') W.worldBossEvent = null;
      W.bossTimer = 0;
      W.spawnTimer = 0;
      const p = ensurePlayer();
      if (p && !p.stats) refreshStats();
      const center = spawnPoint();
      if (!map.safe && !map.siege) {
        for (let i = 0; i < 36; i += 1) {
          const spot = freeSpot(0);
          if (Math.hypot(spot.x - center.x, spot.y - center.y) < 150) continue;
          W.obstacles.push({ x: spot.x, y: spot.y, r: 20 + gameRandom() * 16 });
        }
      }
      const decoCount = Math.round((W.w * W.h) / 14000);
      for (let i = 0; i < decoCount; i += 1) {
        W.decos.push({
          x: gameRandom() * W.w, y: gameRandom() * W.h,
          r: 3 + gameRandom() * 7, a: 0.25 + gameRandom() * 0.4,
          k: Math.floor(gameRandom() * 3), c: gameRandom() < 0.3,
          glow: ['lava', 'abyss', 'ember', 'frost', 'storm', 'blood', 'star', 'blight', 'time', 'void', 'throne'].includes(map.theme)
        });
      }
      if (map.safe && mapId === 'town') {
        for (const n of NPCS) {
          W.npcs.push(Object.assign({}, n, { x: center.x + n.dx, y: center.y + n.dy }));
        }
        if (LIVE && mapId === 'town') {
          W.buildings = LIVE.CITY_BUILDINGS.map((b) => Object.assign({}, b));
          const extras = [
            { id: 'story', name: '北塔世界主宰', panel: 'story', color: '#d6b56d', accent: '#f4d58a', weapon: 'staff', x: 700, y: 285 },
            { id: 'demon', name: '西侧魔神机库', panel: 'month', arg: 'demon', color: '#65d9d0', accent: '#e8e5d8', weapon: 'sword', x: 455, y: 385 },
            { id: 'stone', name: '东北石剑庭', panel: 'stone', color: '#d6b56d', accent: '#65d9d0', weapon: 'sword', x: 955, y: 335 },
            { id: 'worldboss', name: '界壁观测员', panel: 'worldboss', color: '#a7b5ae', accent: '#d14f91', weapon: 'staff', x: 820, y: 590 }
          ];
          for (const h of LIVE.HOMES) extras.push({ id: `home-${h.id}`, name: h.name, panel: 'housing', arg: h.id, color: '#e8e5d8', accent: '#65d9d0', weapon: 'talisman', x: h.door.x, y: h.door.y });
          // 第八章一开始枪商就在西南暗巷出现；玩家进巷对话即可解锁购买权。
          if (save && save.gun && (save.story.chapter === 8 || save.gun.unlocked || save.story.completed['8'])) {
            extras.push({ id: 'gun', name: '暗巷枪商·闻九', panel: 'gun', color: '#a7b5ae', accent: '#d6b56d', weapon: 'gun', x: 525, y: 715 });
          }
          W.npcs.push(...extras);
        }
      }
      if (map.home) {
        W.npcs.push(
          { id: 'bed', name: '生息床铺', panel: 'housing', fixture: 'bed', color: '#e8e5d8', accent: '#65d9d0', weapon: 'talisman', x: 270, y: 250 },
          { id: 'rack', name: '装备与神器展示', panel: 'housing', fixture: 'rack', color: '#d6b56d', accent: '#e8e5d8', weapon: 'sword', x: 810, y: 250 }
        );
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
        if (LO && save.liveopsReady && !map.safe && !map.siege && mapId !== 'worldboss') LO.onMapUnlocked(save, mapId, { now: clock() });
        emit('changed');
      }
      if (!map.safe && !map.siege) {
        for (let i = 0; i < MOB_CAP; i += 1) spawnMob();
        W.bossTimer = map.bossRespawn;
        if (LO && save && save.liveopsReady && mapId !== 'worldboss') {
          const encounter = LO.encounterAI(save, { now: clock(), random: gameRandom });
          if (encounter.ok) {
            W.aiAlly = { id: encounter.actor.id, name: encounter.actor.name, x: center.x + 45, y: center.y + 20, atkTimer: 0, face: 1, color: '#65d9d0', accent: '#d6b56d', weapon: 'sword', walk: 0 };
            emit('log', `【偶遇】本地模拟侠客 ${encounter.actor.name} 前来协战；不掉落、不分经验。`, 'system');
          }
          // 敌对 AI 只在普通野外出现，不干扰限时活动挑战、主线事件与世界 Boss 战。
          if (LO.rivalEncounter && !map.event && mapId !== 'worldboss') {
            const rival = LO.rivalEncounter(save, { now: clock(), random: gameRandom });
            if (rival.ok) spawnRival(rival);
          }
        }
      }
      emit('mapChanged', mapId);
      return true;
    }

    /* ───────────── 怪物 ───────────── */

    function cancelEnemyCast(m) {
      if (m && m.casting) m.casting = null;
    }

    function bossPhaseFor(m) {
      const ratio = m.maxHp > 0 ? m.hp / m.maxHp : 0;
      return ratio > 0.66 ? 1 : (ratio > 0.33 ? 2 : 3);
    }

    /** 共享世界 Boss 的 m.hp 已同步事件 hp，因此这里也按同一份血量即时转阶段。 */
    function syncBossPhase(m) {
      if (!m || m.dead || !m.st.boss) return;
      const next = bossPhaseFor(m);
      const previous = m.phase || 1;
      if (next === previous) {
        m.phaseName = BOSS_PHASE_NAMES[next - 1];
        return;
      }
      const oldCd = BOSS_PHASE_CD[previous - 1];
      const nextCd = BOSS_PHASE_CD[next - 1];
      m.phase = next;
      m.phaseName = BOSS_PHASE_NAMES[next - 1];
      // 已进入冷却的技能也即时缩放；读条时长不变，阶段提升绝不取消可躲避窗口。
      for (const id of Object.keys(m.skillCds || {})) m.skillCds[id] *= nextCd / oldCd;
      emit('announce', `${m.st.name} · ${m.phaseName}`);
      emit('log', `【阶段 ${next}/3】${m.st.name} 进入${m.phaseName}：技能伤害提高、冷却缩短，预警时间不变。`, 'boss');
    }

    function enemyCastSnapshot(m) {
      const c = m && !m.dead ? m.casting : null;
      if (!c) return null;
      return {
        id: c.id, name: c.name, remaining: Math.max(0, c.remaining), duration: c.duration,
        progress: L.clamp(c.progress || 0, 0, 1), radius: c.radius, x: c.x, y: c.y, color: c.color
      };
    }

    /** AI 技能决策：残血自保 → 召唤协同 → 大招爆发 → 持续毒 → 主攻循环。 */
    function selectAISkill(m, tgt) {
      const ai = m.ai;
      if (!ai || !ai.skills.length) return null;
      const ids = ai.skills;
      const d = Math.hypot(tgt.x - m.x, tgt.y - m.y);
      const hpRatio = m.hp / m.maxHp;
      // 超过 45 秒仍分不出胜负：停掉治疗与召唤，避免手机端出现打不完的对决。
      const stalled = Boolean(m.rival) && W.time - (m.duelAt || W.time) > DUEL_ANTI_STALL_AT;
      const ready = (id) => (ai.skillCds[id] || 0) <= 0;
      const byKind = (kind) => ids.find((id) => {
        const sk = DATA.ENEMY_SKILLS[id];
        return sk && sk.kind === kind && ready(id);
      });
      if (!stalled && hpRatio < 0.58) {
        const heal = byKind('heal');
        if (heal && gameRandom() < 0.55 + (0.58 - hpRatio)) return heal;
      }
      if (hpRatio < ai.guardAt) {
        const guard = byKind('buff');
        if (guard && gameRandom() < 0.72) return guard;
      }
      if (!stalled && (!ai.pet || ai.pet.dead) && gameRandom() < 0.42 * ai.skillBias) {
        const summon = byKind('summon');
        if (summon) return summon;
      }
      const burst = ids.find((id) => {
        const sk = DATA.ENEMY_SKILLS[id];
        return sk && sk.kind === 'attack' && sk.power >= 2 && ready(id) && d <= sk.radius * 0.85;
      });
      if (burst && gameRandom() < 0.5 + 0.25 * ai.aggression) return burst;
      const dot = ids.find((id) => {
        const sk = DATA.ENEMY_SKILLS[id];
        return sk && sk.dot && ready(id) && d <= sk.radius;
      });
      if (dot && gameRandom() < 0.4 * ai.skillBias) return dot;
      for (let step = 0; step < ids.length; step += 1) {
        const index = (ai.cursor + step) % ids.length;
        const id = ids[index];
        const sk = DATA.ENEMY_SKILLS[id];
        if (!sk || sk.kind !== 'attack' || !ready(id)) continue;
        if (d > Math.max(sk.radius + 50, ai.profile.range + 60)) continue;
        ai.cursor = (index + 1) % ids.length;
        return id;
      }
      return null;
    }

    /** AI 召唤物：继承主人部分攻击与生命，不掉落装备也不计入战绩。 */
    function spawnAIPet(owner, sk, power) {
      if (owner.ai && owner.ai.pet && !owner.ai.pet.dead) return owner.ai.pet;
      const pet = spawnMonster('knight', owner.x + 26, owner.y + 18, {
        aiPet: true, petOwner: owner, rivalName: owner.rivalName, homeX: owner.x, homeY: owner.y
      });
      pet.st = Object.assign({}, pet.st, {
        name: `${owner.rivalName}·战魂`, lv: owner.st.lv,
        hp: Math.max(80, Math.round(owner.maxHp * 0.26)),
        atk: Math.max(5, Math.round(owner.st.atk * power)),
        def: Math.max(1, Math.round(owner.st.def * 0.5)),
        exp: 0, gold: 0, shape: 'humanoid', color: sk.color,
        size: 0.72, speed: owner.st.speed * 1.08, range: 0, rank: 'normal', boss: false
      });
      pet.hp = pet.maxHp = pet.st.hp;
      pet.skillCds = {}; pet.skillDelay = 0; pet.skillCursor = 0;
      pet.ai = { skills: [], buffs: {}, kite: 0, aggression: 1 };
      if (owner.ai) owner.ai.pet = pet;
      addEffect('ring', pet.x, pet.y, 62, sk.color, 0.55);
      return pet;
    }

    /** AI 走位：远程保持射程风筝，残血后撤，近战贴身；读条期间不动。 */
    function updateAITactics(m, tgt, dt) {
      const ai = m.ai;
      if (!ai || m.casting || m.returning) return;
      if (ai.pet && ai.pet.dead) ai.pet = null;
      const buffs = ai.buffs || {};
      let changed = false;
      for (const key of Object.keys(buffs)) {
        buffs[key] -= dt;
        if (buffs[key] <= 0) { delete buffs[key]; changed = true; }
      }
      if (changed || ai.dirtyBuffs) {
        const guard = buffs.guard ? 35 : 0;
        const ice = buffs.ice ? 30 : 0;
        m.st.dmgRed = (ai.base && ai.base.dmgRed || 0) + guard + ice;
        m.st.atk = Math.round((ai.base && ai.base.atk || m.st.atk) * (buffs.rage ? 1.25 : 1));
        ai.dirtyBuffs = Boolean(changed);
      }
      const d = Math.hypot(tgt.x - m.x, tgt.y - m.y);
      const ideal = ai.profile.range;
      const hpRatio = m.hp / m.maxHp;
      const sp = m.st.speed * (m.slowT > 0 ? 0.5 : 1);
      const kite = (m.rival && W.time - (m.duelAt || W.time) > DUEL_ANTI_STALL_AT) ? 0 : ai.kite;
      let mode = null;
      if (kite > 0.3 && d < ideal * 0.55) mode = 'kite';
      else if (hpRatio < 0.3 && kite > 0.5 && d < ideal * 0.9) mode = 'retreat';
      else if (d > ideal * 0.92) mode = 'chase';
      if (mode === 'chase') { moveToward(m, tgt.x, tgt.y, sp, dt); return; }
      if (mode === 'kite' || mode === 'retreat') {
        const ang = Math.atan2(m.y - tgt.y, m.x - tgt.x);
        const factor = mode === 'retreat' ? Math.min(1, kite) : Math.min(0.85, kite * 0.8);
        const nx = m.x + Math.cos(ang) * sp * factor * dt;
        const ny = m.y + Math.sin(ang) * sp * factor * dt;
        if (nx > 30 && nx < W.w - 30 && ny > 30 && ny < W.h - 30 && !hitsObstacle(nx, ny, m.st.size * 12)) {
          m.x = nx; m.y = ny; m.face = tgt.x >= m.x ? 1 : -1;
        }
      }
    }

    function startEnemyCast(m, tgt) {
      if (m.aiPet) return false;
      const ai = m.ai;
      const ids = ai ? ai.skills : (DATA.MONSTERS[m.tpl].skills || []);
      if (!ids.length || m.casting || m.skillDelay > 0) return false;
      let id = null;
      if (ai) id = selectAISkill(m, tgt);
      else {
        for (let step = 0; step < ids.length; step += 1) {
          const index = (m.skillCursor + step) % ids.length;
          const candidate = ids[index];
          const sk = DATA.ENEMY_SKILLS[candidate];
          if (!sk || (m.skillCds[candidate] || 0) > 0) continue;
          m.skillCursor = (index + 1) % ids.length;
          id = candidate;
          break;
        }
      }
      if (!id) return false;
      const sk = DATA.ENEMY_SKILLS[id];
      if (!sk || (m.skillCds[id] || 0) > 0) return false;
      const selfCast = Boolean(ai) && ['heal', 'buff', 'summon'].includes(sk.kind);
      const d = Math.hypot(tgt.x - m.x, tgt.y - m.y);
      if (!selfCast && d > Math.max(260, sk.radius + 60)) return false;
      const index = ids.indexOf(id);
      const name = ai && ai.names[index] ? ai.names[index] : sk.name;
      if (ai) { ai.lastSkill = id; ai.combo += 1; }
      // 快照只在读条开始写入一次；之后目标移动，落点也绝不跟随。
      m.casting = {
        id, name, remaining: sk.windup, duration: sk.windup, progress: 0,
        radius: sk.radius, x: selfCast ? m.x : tgt.x, y: selfCast ? m.y : tgt.y,
        color: sk.color, kind: sk.kind || 'attack'
      };
      m.atkTimer = Math.max(m.atkTimer, sk.windup);
      if (m.st.boss) emit('log', `${m.st.name} 开始施放【${name}】，离开固定预警圈可躲避。`, 'boss');
      else if (ai && (selfCast || sk.power >= 2)) {
        emit('log', `【对决】${m.st.name} 起手【${name}】${selfCast ? '。' : '，离开预警圈可躲避！'}`, 'rival');
      }
      return true;
    }

    function resolveEnemyCast(m) {
      const c = m.casting;
      if (!c || m.dead || m.returning) return;
      const sk = DATA.ENEMY_SKILLS[c.id];
      // 先清除状态再造成伤害，复活或死亡引发的同步逻辑不可能让本圈重复结算。
      m.casting = null;
      if (!sk) return;
      const cds = m.ai ? m.ai.skillCds : m.skillCds;
      cds[c.id] = sk.cd * (m.st.boss ? BOSS_PHASE_CD[m.phase - 1] : 1);
      const power = sk.power * (m.st.boss ? BOSS_PHASE_POWER[m.phase - 1] : 1);
      const src = { atk: m.st.atk, crit: m.st.boss ? 8 : 4, critDmg: 150, hit: 5 };
      const p = W.player;
      const kind = c.kind || sk.kind || 'attack';
      if (kind === 'heal') {
        const amount = Math.round(m.maxHp * power);
        m.hp = Math.min(m.maxHp, m.hp + amount);
        addEffect('ring', m.x, m.y, c.radius, c.color, 0.5);
        addText(m.x, m.y - 36, `+${amount}`, '#b9ffcf', 13);
        emit('log', `【对决】${m.st.name} 以【${c.name}】恢复 ${amount} 点生命。`, 'rival');
        return;
      }
      if (kind === 'buff') {
        if (m.ai && DATA.BUFFS[sk.buff]) {
          m.ai.buffs[sk.buff] = 6;
          m.ai.dirtyBuffs = true;
        }
        addEffect('ring', m.x, m.y, c.radius, c.color, 0.5);
        emit('log', `【对决】${m.st.name} 开启【${c.name}】，接下来更难打了。`, 'rival');
        return;
      }
      if (kind === 'summon') {
        const pet = spawnAIPet(m, sk, power);
        if (pet) emit('log', `【对决】${m.st.name} 召唤战魂协同作战。`, 'rival');
        return;
      }
      addEffect('blast', c.x, c.y, c.radius, c.color, 0.45);
      if (p && !p.dead && Math.hypot(p.x - c.x, p.y - c.y) <= c.radius) {
        damagePlayer(L.calcDamage(src, p.stats, power, gameRandom), m);
        if (sk.dot && !p.dead) {
          p.poisonT = sk.dotTime;
          p.poisonDmg = Math.max(1, Math.round(m.st.atk * sk.dot));
          p.poisonAcc = 0;
          p.poisonSrc = m;
          addText(p.x, p.y - 42, '中毒', sk.color, 12);
        }
      }
      const sum = W.summon;
      if (sum && sum.hp > 0 && Math.hypot(sum.x - c.x, sum.y - c.y) <= c.radius) {
        damageSummon(L.calcDamage(src, { def: 0, dmgRed: 0, dodge: 0 }, power, gameRandom));
      }
    }

    function spawnMonster(tplId, x, y, extra) {
      const st = L.monsterStats(tplId);
      const skills = DATA.MONSTERS[tplId].skills || [];
      const m = {
        uid: L.uid('m'), tpl: tplId, st, x, y, homeX: x, homeY: y,
        hp: st.hp, maxHp: st.hp, atkTimer: 0.5 + gameRandom(),
        target: null, dead: false, deadT: 0, hit: 0, face: 1,
        slowT: 0, dotT: 0, dotDmg: 0, returning: false,
        skillCds: Object.fromEntries(skills.map((id) => [id, 0])), skillDelay: skills.length ? 0.8 : 0,
        skillCursor: 0, casting: null, phase: 1, phaseName: BOSS_PHASE_NAMES[0]
      };
      if (extra) Object.assign(m, extra);
      W.monsters.push(m);
      return m;
    }

    function spawnMob() {
      const mobs = W.map.mobs;
      if (!mobs || !mobs.length) return null;
      const spot = freeSpot(340);
      const extra = W.map.event ? { event: true, trial: W.mapId.startsWith('story:') } : undefined;
      return spawnMonster(L.pick(mobs), spot.x, spot.y, extra);
    }

    /** 无事务层环境下的降级档案：仍按职业给出完整技能与属性，不改变战斗流程。 */
    function fallbackAIProfile(actor, save) {
      const p = W.player;
      const cls = (actor && (DATA.CLASSES[actor.cls] ? actor.cls : null)) || 'warrior';
      const c = DATA.CLASSES[cls];
      const style = (LIVE && LIVE.AI_COMBAT_STYLE && LIVE.AI_COMBAT_STYLE[cls]) || { name: '近战压制', range: c.range, speed: 140, kite: 0.2, skills: c.skills.map((id, i) => `ai${i}`) };
      const stats = L.computeStats(save);
      const lv = Math.max(1, Math.min(200, (save.level || 1) + (actor && actor.whale ? 12 : 2)));
      const skills = style.skills.filter((id) => DATA.ENEMY_SKILLS[id]);
      return {
        id: (actor && actor.id) || 'ai', name: (actor && actor.name) || '侠客',
        whale: Boolean(actor && actor.whale), cls, clsName: c.name, glyph: c.glyph,
        color: c.accent || c.color, rankTitle: c.rankNames[0], reborn: 0, level: lv,
        power: Math.round(stats.power * 0.95), playerPower: Math.round(stats.power), ratio: 0.95,
        difficulty: { id: 'even', name: '势均力敌', color: '#ffd166' },
        trait: 'tactical', traitName: '稳健', styleName: style.name,
        range: style.range, speed: style.speed, kite: style.kite,
        aggression: 1, guardAt: 0.4, skillBias: 1,
        stats: {
          hp: Math.max(160, Math.round((p ? p.maxHp : stats.hp) * 0.95)),
          atk: Math.max(8, Math.round(stats.atk * 0.32)),
          def: Math.max(2, Math.round(stats.def * 0.35))
        },
        skills, skillNames: skills.map((id) => DATA.ENEMY_SKILLS[id].name)
      };
    }

    /**
     * 按 AI 职业战力档案生成对手。属性、技能、射程与性格全部来自事务层，
     * 让排行榜战力与实战强度一致；但仍复用怪物战斗流程，保留可躲避的读条预警。
     */
    function buildAIOpponent(profile, spot, opts) {
      const o = opts || {};
      if (!profile || !spot) return null;
      const lv = Math.max(1, Math.min(240, profile.level + profile.reborn * 10));
      const m = spawnMonster('knight', spot.x, spot.y, {
        rival: true, duel: Boolean(o.duel), rivalId: profile.id, rivalName: profile.name,
        rivalCls: profile.cls, rivalClsName: profile.clsName, rivalPower: profile.power,
        rivalWhale: Boolean(profile.whale), rivalProfile: profile
      });
      const st = Object.assign({}, m.st, {
        name: `${profile.name}·${profile.clsName}`, lv,
        hp: profile.stats.hp, atk: profile.stats.atk, def: profile.stats.def,
        exp: Math.round((12 + lv * 7 + lv * lv * 0.14) * 1.35),
        gold: Math.round(40 + lv * 10),
        shape: 'humanoid', color: profile.color,
        size: profile.whale ? 1.34 : 1.14,
        speed: profile.speed, range: profile.cls === 'warrior' ? 0 : Math.max(60, profile.range - 28),
        rank: 'normal', boss: false
      });
      m.st = st;
      m.hp = m.maxHp = st.hp;
      m.duelAt = W.time;
      m.skillCds = Object.fromEntries(profile.skills.map((id) => [id, 0]));
      m.skillDelay = 0.8;
      m.skillCursor = 0;
      m.ai = {
        profile, cls: profile.cls, skills: profile.skills.slice(),
        names: profile.skillNames.slice(), skillCds: m.skillCds,
        cursor: 0, kite: profile.kite, aggression: profile.aggression,
        guardAt: profile.guardAt, skillBias: profile.skillBias,
        buffs: {}, base: { atk: st.atk, dmgRed: st.dmgRed || 0 }, dirtyBuffs: false,
        pet: null, lastSkill: null, combo: 0
      };
      const quality = profile.whale ? 4 : profile.ratio >= 1.05 ? 3 : 2;
      m.loot = L.makeItem(lv, { r: gameRandom, cls: profile.cls, quality });
      return m;
    }

    /** 敌对 AI 侠客：按自身战力与职业生成真实对手，身上带一件可掉落装备。 */
    function spawnRival(encounter) {
      const s = getSave();
      if (!s || !encounter || !encounter.ok || !encounter.actor) return null;
      const profile = (LO && LO.aiCombatProfile ? LO.aiCombatProfile(s, encounter.actor, { now: clock() }) : null)
        || fallbackAIProfile(encounter.actor, s);
      const m = buildAIOpponent(profile, freeSpot(150), { duel: false });
      if (!m) return null;
      emit('log', `【挑战】${profile.clsName}·${profile.name}（${profile.difficulty.name} · ${profile.traitName}）找上门来。`, 'rival');
      emit('log', `【对决】${profile.name} 的【${profile.skillNames.join('、')}】已就绪，注意读条走位。`, 'rival');
      return m;
    }

    /**
     * 玩家主动向地图上可见的侠客发起挑战：把该侠客实体化成可攻击的对手，
     * 复用 rival 的掉落 / 世界频道 / 击杀统计流程。公平起见战力按双方等级缩放。
     */
    function duelPlayer(other) {
      const s = getSave();
      const p = W.player;
      if (!s || !p || p.dead || !other || !other.id) return { ok: false, reason: '当前无法发起挑战' };
      if (W.map.safe) return { ok: false, reason: '安全区不能发起挑战' };
      if (W.mapId.startsWith('home:')) return { ok: false, reason: '住宅内不能发起挑战' };
      const id = other.id;
      if (W.duels[id] && !W.duels[id].dead) {
        p.lock = W.duels[id]; p.target = W.duels[id];
        return { ok: true, again: true, rival: W.duels[id] };
      }
      const cd = W.duelCooldown[id] || 0;
      if (cd > W.time) return { ok: false, reason: `${other.name} 刚刚战败，正在恢复` };
      if (LO && LO.updateAI) LO.updateAI(s, { now: clock() });
      const actor = (s.ai && s.ai.actors ? s.ai.actors.find((a) => a.id === id) : null) || {
        id, name: other.name, journey: (Number(other.level) || 1) + (s.reborn || 0) * 100,
        power: L.computeStats(s).power * (other.whale ? 1.35 : 0.95), whale: Boolean(other.whale),
        cls: other.cls, trait: 'tactical'
      };
      const profile = (LO && LO.aiCombatProfile ? LO.aiCombatProfile(s, actor, { now: clock() }) : null)
        || fallbackAIProfile(actor, s);
      // 手机端偶发可见玩家坐标尚未同步，非法坐标会让对手落在 NaN，自动战斗永远追不到。
      const rawX = Number.isFinite(other.x) ? other.x : p.x + 40;
      const rawY = Number.isFinite(other.y) ? other.y : p.y;
      const spot = {
        x: Math.max(40, Math.min(W.w - 40, rawX)),
        y: Math.max(40, Math.min(W.h - 40, rawY))
      };
      const m = buildAIOpponent(profile, spot, { duel: true });
      if (!m) return { ok: false, reason: '对手数据尚未就绪' };
      W.duels[id] = m;
      p.lock = m; p.target = m; p.moveTo = null; W.path = []; p.manualT = 0;
      emit('log', `【挑战】你向 ${profile.clsName}·${profile.name}（${profile.difficulty.name} · ${profile.traitName}）发起挑战。`, 'rival');
      emit('log', `【对决】${profile.name} 的【${profile.skillNames.join('、')}】已就绪。`, 'rival');
      if (LO && s.liveopsReady && LO.pushChat) {
        LO.pushChat(s, { kind: 'notice', name: '系统', text: `${s.name || '你'} 向 ${other.name} 发起挑战！` }, { now: clock() });
      }
      emit('sfx', 'boss');
      emit('changed');
      return { ok: true, rival: m };
    }

    /** 锁定最近的可挑战侠客（供按钮 / 快捷键使用）。 */
    function duelNearest() {
      const p = W.player;
      if (!p || p.dead || W.map.safe || W.mapId.startsWith('home:')) return { ok: false, reason: '当前地图没有可挑战的侠客' };
      let best = null; let bestD = Infinity;
      for (const other of W.visiblePlayers) {
        if (W.duelCooldown[other.id] > W.time) continue;
        const d = Math.hypot(other.x - p.x, other.y - p.y);
        if (d < bestD) { best = other; bestD = d; }
      }
      if (!best) return { ok: false, reason: '附近没有可挑战的侠客' };
      return duelPlayer(best);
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

    function addEffect(kind, x, y, r, color, dur, opts) {
      const e = { kind, x, y, r, color, t: 0, dur: dur || 0.4 };
      if (opts) {
        if (opts.tier) e.tier = opts.tier;
        if (opts.icon) e.icon = opts.icon;
      }
      W.effects.push(e);
      if (W.effects.length > 80) W.effects.shift();
    }

    /** 六阶起技能范围与特效持续随阶位增长，同时把阶位传给渲染层做破界强化。 */
    function fxTier() {
      return W.player ? (W.player.rank || 1) : 1;
    }

    function fxScale(tier) {
      return tier >= 6 ? 1 + 0.12 * (tier - 5) : 1;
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
      addText(m.x + (gameRandom() * 16 - 8), m.y - 22, res.crit ? `暴击 ${res.dmg}` : String(res.dmg), res.crit ? '#ffd166' : '#ffffff', res.crit ? 16 : 13);
      if (src === 'player' && p.stats.lifesteal > 0 && p.hp > 0) {
        p.hp = Math.min(p.maxHp, p.hp + Math.round(res.dmg * p.stats.lifesteal / 100));
      }
      const save = getSave();
      if (LO && save && save.liveopsReady && (src === 'player' || src === 'summon') && m.worldBoss) {
        const recorded = LO.recordWorldBossDamage(save, { id: save.slotId || 'player', name: save.name }, Math.max(1, Math.round(res.dmg)), { now: clock() });
        if (recorded.ok) {
          m.hp = recorded.event.hp;
          if (W.worldBossEvent) W.worldBossEvent.hp = recorded.event.hp;
        } else {
          m.hp = Math.max(1, m.hp + res.dmg); // 时间窗外不把战场伤害写入事件。
        }
      }
      if (LO && save && save.liveopsReady && src === 'player' && !W.siege && !W.map.event && !m.dead && m.hp > 0 && save.artifacts.sword.repaired) {
        const exec = LO.swordExecute(save, m, { now: clock(), random: gameRandom });
        if (exec.execute) {
          m.hp = 0;
          addText(m.x, m.y - 42, '终止协议', '#d6b56d', 15);
          addEffect('rune', m.x, m.y, 38, '#65d9d0', 0.45);
        }
      }
      if (m.hp > 0) syncBossPhase(m);
      if (m.hp <= 0) killMonster(m, src);
    }

    function completeActivityChallenge(m) {
      const save = getSave();
      if (!m.activity || !W.activityChallenge || W.activityChallenge.completed) return;
      const ch = W.activityChallenge;
      ch.completed = true; ch.leaveIn = 1.4;
      if (LO && save && save.liveopsReady) {
        const result = LO.activityAction(save, ch.id, { now: clock(), noHit: ch.noHit, timed: ch.elapsed <= 45 });
        emit('log', result.ok ? `【活动挑战】积分 ${result.points || 0}，阶段材料已自动结算；${ch.noHit ? '无伤' : '受伤'} · ${ch.elapsed.toFixed(1)} 秒。` : result.reason, 'boss');
      }
      emit('changed');
    }

    function killMonster(m, src = 'player', fromClear = false) {
      cancelEnemyCast(m);
      const save = getSave();
      const p = W.player;
      if (src === 'ai') {
        m.dead = true; m.deadT = 0.5; m.hp = 0;
        // AI 不产生经验、掉落或击杀任务；其协助完成的活动首领仍会结束当前挑战，避免软锁。
        completeActivityChallenge(m);
        return;
      }
      if (m.worldBoss) {
        m.dead = true; m.deadT = 1.5; m.hp = 0;
        if (W.worldBossEvent) { W.worldBossEvent.hp = 0; W.worldBossEvent.status = 'defeated'; }
        if (LO && save && W.worldBossEvent) LO.settleWorldBoss(save, W.worldBossEvent.eventId, { now: clock() });
        W.worldBossLeave = 4;
        emit('announce', '世界 Boss 核心停止，伤害奖励已结算');
        emit('sfx', 'boss'); emit('changed');
        return;
      }
      m.dead = true;
      m.deadT = m.isBoss ? 1.2 : 0.6;
      m.hp = 0;
      if (m.rival) {
        if (m.ai && m.ai.pet && !m.ai.pet.dead) {
          m.ai.pet.dead = true; m.ai.pet.deadT = 0.4; m.ai.pet.hp = 0;
        }
        if (m.loot) {
          W.drops.push({ type: 'item', item: m.loot, x: m.x, y: m.y, t: 0 });
          emit('log', `【挑战获胜】${m.rivalName} 掉下 ${m.loot.name}，装备已落在地上。`, 'drop');
        }
        emit('log', `【世界频道】你击败了挑战者 ${m.rivalName}。`, 'rival');
        if (m.duel && m.rivalId) {
          W.duelCooldown[m.rivalId] = W.time + 30;
          if (LO && save.liveopsReady && LO.pushChat) {
            LO.pushChat(save, { kind: 'notice', name: '系统', text: `${save.name || '你'} 击败了 ${m.rivalName}！` }, { now: clock() });
          }
        }
        if (LO && save.liveopsReady && LO.aiArenaResult) {
          const r = LO.aiArenaResult(save, true, { now: clock(), actor: { name: m.rivalName, clsName: m.rivalClsName } });
          emit('log', `【竞技】击败 ${m.rivalName}，连胜 ${r.streak} 场，积分 ${r.rating}。`, 'rival');
        }
      }
      const st = m.st;
      save.stats.kills = (save.stats.kills || 0) + 1;
      save.daily.kills = (save.daily.kills || 0) + 1;
      if (st.boss) {
        save.stats.bossKills = (save.stats.bossKills || 0) + 1;
        save.daily.bossKills = (save.daily.bossKills || 0) + 1;
      }
      if (LO && save.liveopsReady && src === 'player') {
        const liveResult = LO.onKill(save, { rank: st.rank, tpl: m.tpl, gun: Boolean(save.equip.weapon && save.equip.weapon.gun), event: Boolean(m.event || m.activity), siege: Boolean(W.siege), rival: Boolean(m.rival), rivalWhale: Boolean(m.rivalWhale) }, { now: clock(), random: gameRandom });
        if (liveResult.pets && liveResult.pets.drop) {
          emit('log', liveResult.pets.duplicate ? '重复灵宠转化为 10 灵食。' : `【灵兽园】获得 ${liveResult.pets.name}，对应坐骑已解锁。`, 'drop');
        }
        for (const quest of liveResult.sideEvents || []) emit('log', `【支线完成】${quest.name}：${quest.text}`, 'drop');
        for (const egg of liveResult.eggs || []) emit('log', `【彩蛋解锁】${egg.name}：${egg.text}`, 'drop');
      }
      const ups = L.gainExp(save, st.exp);
      addText(p.x, p.y - 40, `经验 +${st.exp}`, '#7fd8ff', 12);
      const drops = L.rollDrops(m.tpl, { luck: p.stats.luck, cls: save.cls });
      for (const d of drops) {
        if (d.type === 'gold') {
          save.gold += d.amount;
          save.stats.goldEarned = (save.stats.goldEarned || 0) + d.amount;
          addText(m.x + (gameRandom() * 30 - 15), m.y - 6, `+${d.amount} 金币`, '#ffd166', 12);
        } else if (d.type === 'item') {
          W.drops.push({ type: 'item', item: d.item, x: m.x + (gameRandom() * 60 - 30), y: m.y + (gameRandom() * 40 - 20), t: 0 });
        } else if (d.type === 'material') {
          W.drops.push({ type: 'material', id: d.id, count: d.count, x: m.x + (gameRandom() * 60 - 30), y: m.y + (gameRandom() * 40 - 20), t: 0 });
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
      completeActivityChallenge(m);
      if (LO && save.liveopsReady && src === 'player' && !fromClear && st.rank === 'normal' && !W.map.safe && !W.map.siege && !m.event && !m.activity && gameRandom() < 0.04 && LO.canSwordClear(save, clock())) {
        LO.markSwordClear(save, clock());
        const targets = W.monsters.filter((other) => !other.dead && other !== m && other.st.rank === 'normal' && !other.isBoss && !other.event && !other.activity);
        emit('announce', `灭世剑终止协议：${targets.length} 个普通单位`);
        for (const other of targets) killMonster(other, 'player', true);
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
      if (W.activityChallenge) W.activityChallenge.noHit = false;
      p.hp -= res.dmg;
      addText(p.x, p.y - 26, `-${res.dmg}`, res.crit ? '#ff4d6a' : '#ff8a8a', res.crit ? 15 : 12);
      if (p.hp <= 0) {
        const save = getSave();
        if (LO && save.liveopsReady) {
          const revived = LO.trySaviorRevive(save, clock());
          if (revived.ok) {
            p.hp = p.maxHp; p.mp = p.maxMp; p.invuln = 2.5; p.dead = false;
            addEffect('revive', p.x, p.y, 82, '#65d9d0', 0.8);
            emit('log', `救世甲原地展开修复场：HP/MP 全满，剩余 ${revived.charges}/3 充能。`, 'level');
            emit('changed');
            return;
          }
        }
        if (W.activityChallenge) W.activityChallenge.noHit = false;
        p.hp = 0;
        p.dead = true;
        p.deadT = 3;
        p.target = null;
        p.lock = null;
        p.moveTo = null;
        if (from && from.rival) {
          const slots = Object.keys(save.equip || {}).filter((k) => save.equip[k]);
          if (slots.length) {
            const slot = slots[Math.floor(gameRandom() * slots.length) % slots.length];
            const item = save.equip[slot];
            save.equip[slot] = null;
            W.drops.push({ type: 'item', item, x: p.x, y: p.y, t: 0 });
            refreshStats();
            emit('log', `【挑战落败】你被 ${from.rivalName} 击倒，${item.name} 掉在地上，可返回捡回。`, 'death');
          }
          if (LO && save.liveopsReady && LO.aiArenaResult) {
            const r = LO.aiArenaResult(save, false, { now: clock(), actor: { name: from.rivalName, clsName: from.rivalClsName } });
            emit('log', `【竞技】败给 ${from.rivalName}，连胜中断，积分 ${r.rating}。`, 'rival');
          }
        }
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
      if (W.map.safe) return false;
      if ((W.cds[id] || 0) > 0) return false;
      return W.player.mp >= sk.mp;
    }

    function cast(id) {
      const save = getSave();
      const p = W.player;
      const sk = DATA.SKILLS[id];
      const lv = save.skills[id];
      const power = L.skillPower(id, lv, save.reborn, save.ascend && save.ascend.rank);
      p.mp -= sk.mp;
      W.cds[id] = sk.cd;
      emit('sfx', id);
      const tier = fxTier();
      const scale = fxScale(tier);
      const fx = tier >= 6 ? { tier } : null;
      const fxDur = tier >= 6 ? 0.8 : 0.55;
      if (save.settings.skillFx !== false) {
        const target = p.target && !p.target.dead ? p.target : p;
        const kinds = {
          'w-slash': 'blade', 'w-whirl': 'whirl', 'w-guard': 'shield', 'w-rage': 'rage',
          'm-fire': 'blast', 'm-ice': 'frost', 'm-thunder': 'rune',
          't-talisman': 'rune', 't-poison': 'rune', 't-summon': 'summonFx', 't-heal': 'healRing',
          'f-fire': 'squareRune', 'f-poison': 'squareRune', 'f-skeleton': 'bones', 'f-renew': 'renew'
        };
        if (kinds[id]) addEffect(kinds[id], target.x, target.y, (sk.radius || 52) * scale, sk.color, fxDur, fx);
        // 技能图标弹出反馈（写实图标）。
        addEffect('iconBurst', p.x, p.y, 30, sk.color, 0.62, { icon: id });
        if (tier >= 6) addEffect('ring', p.x, p.y, 62 * scale, sk.color, 0.8, fx);
      }
      if (sk.type === 'single') {
        const m = p.target;
        if (!m || m.dead) return;
        p.swing = 1;
        if (save.cls === 'warrior') {
          addEffect('slash', m.x, m.y, 34 * scale, sk.color, tier >= 6 ? 0.5 : 0.3, fx);
          damageMonster(m, L.calcDamage(p.stats, m, power), 'player');
        } else {
          W.projectiles.push({
            x: p.x, y: p.y - 10, tx: m.x, ty: m.y, target: m, speed: 520, color: sk.color, size: (6 + tier * 0.45) * scale, rank: tier, tier,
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
          addEffect('poison', cx, cy, sk.radius * scale, sk.color, tier >= 6 ? 1.6 : 1.2, fx);
          for (const m of W.monsters) {
            if (m.dead || Math.hypot(m.x - cx, m.y - cy) > sk.radius) continue;
            m.dotT = sk.dotTime;
            m.dotDmg = Math.max(1, Math.round(p.stats.atk * sk.dot));
          }
        } else {
          const kind = id === 'm-meteor' ? 'meteor' : (id === 'm-thunder' ? 'bolt' : 'blast');
          addEffect(kind, cx, cy, sk.radius * scale, sk.color, fxDur, fx);
          if (id === 'm-meteor') addEffect('blast', cx, cy, sk.radius * scale, sk.color, fxDur + 0.1, fx);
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
        addEffect('ring', p.x, p.y, 70 * scale, sk.color, fxDur, fx);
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
        addEffect('ring', W.summon.x, W.summon.y, 50 * scale, sk.color, fxDur, fx);
        emit('log', `${sk.summon === 'skeleton' ? '骨架' : '战魂'}应召而来。`, 'skill');
        return;
      }
      if (sk.type === 'heal') {
        const heal = Math.round(p.maxHp * sk.power);
        p.hp = Math.min(p.maxHp, p.hp + heal);
        addEffect('plus', p.x, p.y - 10, 20 * scale, sk.color, fxDur, fx);
        addText(p.x, p.y - 30, `+${heal}`, '#58d68d', 14);
        if (W.summon) {
          W.summon.hp = Math.min(W.summon.maxHp, W.summon.hp + Math.round(W.summon.maxHp * sk.power));
          addEffect('plus', W.summon.x, W.summon.y - 10, 20 * scale, sk.color, fxDur, fx);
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

    function resolveBuildings(ent, oldX, oldY) {
      for (const b of W.buildings) {
        const left = b.x - 18; const right = b.x + b.w + 18; const top = b.y - 18; const bottom = b.y + b.h + 18;
        if (ent.x <= left || ent.x >= right || ent.y <= top || ent.y >= bottom) continue;
        if (oldX <= left) { ent.x = left; continue; }
        if (oldX >= right) { ent.x = right; continue; }
        if (oldY <= top) { ent.y = top; continue; }
        if (oldY >= bottom) { ent.y = bottom; continue; }
        const sides = [Math.abs(ent.x - left), Math.abs(right - ent.x), Math.abs(ent.y - top), Math.abs(bottom - ent.y)];
        const min = Math.min(...sides);
        if (min === sides[0]) ent.x = left; else if (min === sides[1]) ent.x = right; else if (min === sides[2]) ent.y = top; else ent.y = bottom;
      }
    }

    function segmentBlocked(a, b, pad = 20) {
      for (const box of W.buildings) {
        const minX = box.x - pad; const maxX = box.x + box.w + pad;
        const minY = box.y - pad; const maxY = box.y + box.h + pad;
        let lo = 0; let hi = 1; let intersects = true;
        for (const axis of ['x', 'y']) {
          const start = a[axis]; const delta = b[axis] - start;
          const min = axis === 'x' ? minX : minY; const max = axis === 'x' ? maxX : maxY;
          if (Math.abs(delta) < 0.00001) {
            if (start <= min || start >= max) { intersects = false; break; }
          } else {
            let near = (min - start) / delta; let far = (max - start) / delta;
            if (near > far) { const tmp = near; near = far; far = tmp; }
            lo = Math.max(lo, near); hi = Math.min(hi, far);
            if (lo >= hi) { intersects = false; break; }
          }
        }
        if (intersects && hi > 0 && lo < 1) return true;
      }
      return false;
    }

    /** 静态建筑可见图最短路径；只在点击时计算，不进入逐帧热循环。 */
    function pathTo(x, y) {
      const p = W.player; const end = { x: L.clamp(x, 30, W.w - 30), y: L.clamp(y, 30, W.h - 30) };
      if (!p || !W.buildings.length || !segmentBlocked(p, end)) return [end];
      const nodes = [{ x: p.x, y: p.y }, end];
      for (const b of W.buildings) {
        const pad = 28;
        for (const pt of [
          { x: b.x - pad, y: b.y - pad }, { x: b.x + b.w + pad, y: b.y - pad },
          { x: b.x - pad, y: b.y + b.h + pad }, { x: b.x + b.w + pad, y: b.y + b.h + pad }
        ]) {
          if (pt.x > 25 && pt.y > 25 && pt.x < W.w - 25 && pt.y < W.h - 25 && !hitsObstacle(pt.x, pt.y, 16)) nodes.push(pt);
        }
      }
      const dist = nodes.map((_, i) => i === 0 ? 0 : Infinity); const prev = nodes.map(() => -1); const used = nodes.map(() => false);
      for (let step = 0; step < nodes.length; step += 1) {
        let at = -1;
        for (let i = 0; i < nodes.length; i += 1) if (!used[i] && (at < 0 || dist[i] < dist[at])) at = i;
        if (at < 0 || !Number.isFinite(dist[at])) break;
        used[at] = true; if (at === 1) break;
        for (let j = 0; j < nodes.length; j += 1) {
          if (used[j] || j === at || segmentBlocked(nodes[at], nodes[j])) continue;
          const next = dist[at] + Math.hypot(nodes[j].x - nodes[at].x, nodes[j].y - nodes[at].y);
          if (next < dist[j]) { dist[j] = next; prev[j] = at; }
        }
      }
      if (!Number.isFinite(dist[1])) return [end];
      const reversed = []; let at = 1;
      while (at > 0) { reversed.push(nodes[at]); at = prev[at]; }
      return reversed.reverse();
    }

    function setDestination(x, y) {
      const p = W.player; if (!p) return false;
      W.path = pathTo(x, y); p.moveTo = W.path.shift() || null;
      return Boolean(p.moveTo);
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
            cancelEnemyCast(m);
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
      // 侠客毒符的持续伤害：按秒结算，走位无法躲开已经中的毒。
      if (p.poisonT > 0) {
        p.poisonT -= dt;
        p.poisonAcc = (p.poisonAcc || 0) + dt;
        if (p.poisonAcc >= 1) {
          p.poisonAcc -= 1;
          if (p.poisonDmg && p.poisonSrc) damagePlayer({ dmg: p.poisonDmg, crit: false, miss: false }, p.poisonSrc);
          if (p.poisonT <= 0 || p.dead) { p.poisonT = 0; p.poisonDmg = 0; p.poisonSrc = null; }
        }
      }

      const speed = DATA.CLASSES[save.cls].speed * (1 + (p.stats.mspd || 0) / 100) * (LO && save.liveopsReady ? LO.mountSpeed(save) : 1);
      const oldX = p.x; const oldY = p.y;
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
        W.path = [];
        p.manualT = 1.2;
      } else if (p.moveTo) {
        if (moveToward(p, p.moveTo.x, p.moveTo.y, speed, dt)) p.moveTo = W.path.shift() || null;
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
              const gun = Boolean(save.equip.weapon && save.equip.weapon.gun);
              if (save.cls === 'warrior' && !gun) {
                addEffect('slash', t.x, t.y, 26 * fxScale(fxTier()), '#ffffff', fxTier() >= 6 ? 0.4 : 0.22, fxTier() >= 6 ? { tier: fxTier() } : null);
                damageMonster(t, L.calcDamage(p.stats, t, 1), 'player');
                emit('sfx', 'hit');
              } else {
                W.projectiles.push({
                  x: p.x, y: p.y - 10, tx: t.x, ty: t.y, target: t, speed: gun ? 720 : 480,
                  color: gun ? '#f4d58a' : DATA.CLASSES[save.cls].accent, size: (gun ? 6 : save.cls === 'talisman' ? 5 : 4) * fxScale(fxTier()),
                  gun, single: true, pierce: false, kind: gun ? 'gun' : 'basic', tier: fxTier(),
                  onHit: (mm) => damageMonster(mm, L.calcDamage(p.stats, mm, gun ? 1.25 : 1), 'player')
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
      resolveBuildings(p, oldX, oldY);
      if (W.pendingHome && W.mapId === 'town') {
        const home = LIVE.HOMES.find((h) => h.id === W.pendingHome);
        if (home && Math.hypot(p.x - home.door.x, p.y - home.door.y) < 62) {
          const id = W.pendingHome; W.pendingHome = null; enterHome(id);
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
      for (let i = W.monsters.length - 1; i >= 0; i -= 1) {
        const m = W.monsters[i];
        if (m.dead) {
          cancelEnemyCast(m);
          m.deadT -= dt;
          if (m.deadT <= 0) W.monsters.splice(i, 1);
          continue;
        }
        // 对决硬超时：手机端偶发走位 / 治疗循环导致打不完时，按玩家获胜收束，避免卡死。
        if (m.rival && W.time - (m.duelAt || W.time) > DUEL_HARD_LIMIT) {
          emit('log', `【挑战】${m.rivalName || m.st.name} 久战未决，按计时判定你获胜。`, 'rival');
          damageMonster(m, { dmg: m.hp + m.maxHp, crit: false, miss: false }, 'timeout');
          continue;
        }
        syncBossPhase(m);
        m.hit = Math.max(0, m.hit - dt);
        m.atkTimer = Math.max(0, m.atkTimer - dt);
        m.skillDelay = Math.max(0, (m.skillDelay || 0) - dt);
        for (const id of Object.keys(m.skillCds || {})) m.skillCds[id] = Math.max(0, m.skillCds[id] - dt);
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
        // 选取目标：优先召唤兽（若更近），否则玩家。每个怪物都读取当前 W.summon，
        // 避免同帧前一次范围伤害已令全局召唤兽置空后仍使用帧首旧引用。
        const sum = W.summon;
        let tgt = m.target;
        if (tgt && tgt !== p && (tgt !== W.summon || tgt.hp <= 0)) {
          cancelEnemyCast(m);
          tgt = null;
          m.target = null;
        }
        if (!tgt && !m.returning) {
          const dp = p.dead ? Infinity : Math.hypot(p.x - m.x, p.y - m.y);
          const ds = sum && sum.hp > 0 ? Math.hypot(sum.x - m.x, sum.y - m.y) : Infinity;
          if (p.inCamp) { cancelEnemyCast(m); m.target = null; continue; }
          if (Math.min(dp, ds) < AGGRO_RADIUS) tgt = ds < dp ? sum : p;
          m.target = tgt;
        }
        if (m.returning) {
          cancelEnemyCast(m);
          const arrived = moveToward(m, m.homeX, m.homeY, m.st.speed * 1.3, dt);
          m.hp = Math.min(m.maxHp, m.hp + m.maxHp * 0.2 * dt);
          if (arrived) { m.returning = false; m.target = null; }
          continue;
        }
        if (tgt === p && p.inCamp) {
          cancelEnemyCast(m);
          m.target = null;
          m.returning = true;
          continue;
        }
        if (!tgt) { cancelEnemyCast(m); continue; }
        if (m.aiPet && m.petOwner && !m.petOwner.dead) {
          m.homeX = m.petOwner.x; m.homeY = m.petOwner.y;
        }
        if (m.ai) updateAITactics(m, tgt, dt);
        const dHome = Math.hypot(m.x - m.homeX, m.y - m.homeY);
        if (dHome > LEASH || (tgt === p && p.dead)) {
          cancelEnemyCast(m);
          m.returning = true;
          m.target = null;
          continue;
        }
        // 读条期间不移动、不普攻；结束后只结算开始时的固定落点。
        if (m.casting) {
          m.casting.remaining -= dt;
          m.casting.progress = L.clamp(1 - m.casting.remaining / m.casting.duration, 0, 1);
          if (m.casting.remaining <= 0) resolveEnemyCast(m);
          continue;
        }
        const d = Math.hypot(tgt.x - m.x, tgt.y - m.y);
        if (startEnemyCast(m, tgt)) continue;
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
        // 主动解除所有怪物对旧召唤兽的引用；范围伤害、弹道和普攻共用此清理。
        for (const m of W.monsters) {
          if (m.target !== s) continue;
          cancelEnemyCast(m);
          m.target = null;
        }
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

    /* ───────────── 本地 AI 偶遇协战 ───────────── */
    function updateAIAlly(dt) {
      const a = W.aiAlly; const p = W.player;
      if (!a || !p || p.dead) return;
      a.atkTimer = Math.max(0, a.atkTimer - dt); a.walk += dt;
      let target = p.target && !p.target.dead ? p.target : null;
      if (!target) {
        let distance = 280;
        for (const m of W.monsters) {
          if (m.dead || m.worldBoss) continue;
          const d = Math.hypot(m.x - a.x, m.y - a.y);
          if (d < distance) { target = m; distance = d; }
        }
      }
      if (target) {
        const d = Math.hypot(target.x - a.x, target.y - a.y);
        if (d > 55) moveToward(a, target.x, target.y, 145, dt);
        else if (a.atkTimer <= 0) {
          a.atkTimer = 1.2;
          damageMonster(target, L.calcDamage({ atk: Math.max(1, Math.round(p.stats.atk * 0.15)), crit: 0, critDmg: 150, hit: 10 }, target, 1), 'ai');
        }
      } else if (Math.hypot(a.x - p.x, a.y - p.y) > 80) moveToward(a, p.x + 35, p.y + 20, 155, dt);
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
          spawnMonster('sguard', gate.x + (gameRandom() * 240 - 120), gate.y + (gameRandom() * 60 - 30));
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
          spawnMonster('srebel', W.w / 2 + (gameRandom() * 400 - 200), 120 + gameRandom() * 80);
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
        const chest = L.makeItem(Math.min(200, save.level + 3), { quality: gameRandom() < 0.4 ? 5 : 4, cls: save.cls });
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

    /* ───────────── 月度战场、住宅与主线 ───────────── */

    function enterWorldBoss() {
      const save = getSave(); if (!save || !LO) return { ok: false, reason: '世界事件尚未就绪' };
      const tick = LO.tickWorldBoss(save, { now: clock() }); const event = tick.current;
      if (!event || event.status !== 'active') return { ok: false, reason: '世界 Boss 只在 11:30–12:00、16:30–17:00 开放' };
      if (W.mapId === 'worldboss' && W.worldBossEvent && W.worldBossEvent.eventId === event.eventId) return { ok: true, already: true };
      W.returnMap = W.mapId === 'worldboss' ? 'town' : W.mapId;
      loadMap('worldboss'); W.worldBossEvent = event;
      const p = W.player; const m = spawnMonster('worldTitan', p.x + 260, p.y, { isBoss: true, worldBoss: true, event: true });
      m.hp = event.hp; m.maxHp = event.maxHp; m.homeX = m.x; m.homeY = m.y;
      syncBossPhase(m);
      p.target = m; p.lock = m; p.manualT = 0;
      emit('announce', `界壁吞光者 · ${event.eventId}`);
      emit('log', '仅当前 active 时间窗内的玩家真实伤害计入排行；到点自动结算。', 'boss');
      emit('changed'); return { ok: true, event };
    }

    function startActivityChallenge(id) {
      const save = getSave();
      if (!save || !LO || !['sword', 'armor'].includes(id)) return { ok: false, reason: '该活动不需要进入战场' };
      if (W.activityChallenge) return { ok: false, reason: '已有一场活动挑战正在进行' };
      const available = LO.activityActionAvailable(save, id, { now: clock() });
      if (!available.ok) return available;
      const returnMap = W.mapId.startsWith('activity:') ? 'town' : W.mapId;
      loadMap(`activity:${id}`);
      const p = W.player; const tpl = id === 'sword' ? 'swordPhantom' : 'houseBreaker';
      const m = spawnMonster(tpl, p.x + 230, p.y, { isBoss: true, activity: true, event: true });
      W.activityChallenge = { id, elapsed: 0, noHit: true, completed: false, leaveIn: 0, returnMap, monster: m };
      p.target = m; p.lock = m; p.manualT = 0;
      emit('announce', id === 'sword' ? '封印试炼：击败执剑幻影' : '生息防线：击败住宅断路兽');
      emit('log', '无伤与限时只读取本场实际受伤和耗时；失败不会预发积分。', 'boss');
      emit('changed'); return { ok: true, challenge: W.activityChallenge };
    }

    function enterHome(id) {
      const save = getSave(); const home = LIVE && LIVE.HOMES.find((h) => h.id === id);
      if (!save || !home) return { ok: false, reason: '住宅不存在' };
      if (!save.housing.owned[id]) return { ok: false, reason: '请先购买住宅' };
      if (W.homeId === id) return { ok: true, already: true };
      if (W.mapId !== 'town') loadMap('town');
      const p = W.player;
      if (Math.hypot(p.x - home.door.x, p.y - home.door.y) > 72) {
        W.pendingHome = id; setDestination(home.door.x, home.door.y); p.manualT = 1.2;
        emit('log', `正在沿主通道前往 ${home.name} 门外入口。`, 'system');
        return { ok: true, travelling: true };
      }
      const entered = LO.enterHome(save, id, Object.assign({}, home.door));
      if (!entered.ok) return entered;
      loadMap(`home:${id}`, { keepChallenge: false });
      emit('announce', `${home.name} · 房内禁止开火`);
      emit('changed'); return { ok: true, entered: true };
    }

    function leaveHome() {
      const save = getSave(); if (!save || !W.homeId) return { ok: false, reason: '当前不在住宅内' };
      const left = LO.leaveHome(save); const door = left.door;
      loadMap('town');
      if (door) { W.player.x = door.x; W.player.y = door.y + 42; }
      emit('changed'); return { ok: true, door };
    }

    const STORY_LOCATIONS = Object.freeze({
      enterCity: { x: 700, y: 285 }, enterHangar: { x: 455, y: 385 }, closeAssembly: { x: 455, y: 385 },
      enterSeal: { x: 955, y: 335 }, refusePower: { x: 955, y: 335 }, enterAlley: { x: 525, y: 715 },
      enterNorth: { x: 700, y: 285 }, rewrite: { x: 700, y: 285 },
      answerSignal: { x: 700, y: 285 }, refuseAscension: { x: 700, y: 285 },
      nameTheFallen: { x: 700, y: 285 }, acceptBloodline: { x: 700, y: 285 },
      claimDemonWings: { x: 700, y: 285 }, nameTheNameless: { x: 700, y: 285 },
      writeLastAnswer: { x: 700, y: 285 },
      readList: { x: 700, y: 285 }, keepTheMaybe: { x: 700, y: 285 },
      returnQuestion: { x: 700, y: 285 }, nameZero: { x: 700, y: 285 },
      writeOwnAnswer: { x: 700, y: 285 }
    });
    const STORY_MAP_ACTIONS = Object.freeze({
      enterStarcourt: 'starcourt', enterAbyssgate: 'abyssgate', enterEndless: 'endless',
      enterArchive: 'archive', faceZero: 'zerocore', faceChorus: 'chorus'
    });

    function storyAction(action) {
      const save = getSave(); if (!save || !LO) return { ok: false, reason: '主线尚未就绪' };
      if (action === 'enterHome') return { ok: false, reason: '请购买并从住宅门外真实进入' };
      if (action === 'saviorRevive') return { ok: false, reason: '必须在战斗中由救世甲真实复活' };
      if (STORY_MAP_ACTIONS[action]) {
        const mapId = STORY_MAP_ACTIONS[action];
        if (W.mapId !== mapId) {
          const map = DATA.MAPS.find((m) => m.id === mapId);
          return { ok: false, reason: `请先前往「${map ? map.name : mapId}」再执行` };
        }
      } else if (action === 'activateAnchor' || action === 'preserveAnchor') {
        if (!W.homeId) return { ok: false, reason: '必须位于已购买的住宅内' };
      } else {
        const at = STORY_LOCATIONS[action];
        if (!at) return { ok: false, reason: '该行动需要在对应地点执行' };
        if (W.mapId !== 'town' || Math.hypot(W.player.x - at.x, W.player.y - at.y) > 125) return { ok: false, reason: '请先点击“前往”，抵达对应城市地点' };
      }
      const res = LO.storyAction(save, action);
      if (res.ok) { emit('log', `【主线】${save.story.chapter} 章行动完成：${action}`, 'level'); emit('changed'); }
      return res;
    }

    function spawnStoryBoss(ch) {
      const keys = Object.keys(ch.kills || {}).filter((id) => DATA.MONSTERS[id]);
      // 必须先挑真正的 boss 模板：二周目章节同时含普通怪与首领，旧逻辑会先把
      // 星神侍者/渊魔传令官伪装成 boss 刷出来，既挡住地图原生首领刷新，也让玩家找不到目标。
      const key = keys.find((id) => id === W.map.boss)
        || keys.find((id) => DATA.MONSTERS[id].rank === 'boss')
        || keys.find((id) => !['normal', 'defense', 'drone', 'statue', 'breaker', 'gunKills'].includes(id));
      if (!key) return null;
      const alive = W.monsters.find((m) => !m.dead && m.tpl === key);
      if (alive) return alive;
      const p = W.player; return spawnMonster(key, Math.min(W.w - 100, p.x + 280), Math.max(100, p.y - 80), { isBoss: true, story: true, event: true, trial: true });
    }

    const STORY_CHAPTER_MAPS = Object.freeze({
      1: 'village', 2: 'story:hangar', 3: 'story:hangar', 4: 'swamp', 5: 'story:seal',
      6: 'story:house', 7: 'canyon', 8: 'abyss', 9: 'story:north', 10: 'story:core',
      11: 'village', 12: 'starcourt', 13: 'starcourt', 14: 'abyssgate', 15: 'abyssgate',
      16: 'starcourt', 17: 'endless', 18: 'endless',
      19: 'echoes', 20: 'archive', 21: 'echoes', 22: 'zerocore',
      23: 'archive', 24: 'chorus', 25: 'zerocore', 26: 'chorus'
    });

    /** 当前章节是否已在目标战斗地图；供追踪卡给出准确提示，避免误导连点。 */
    function atStoryBattleMap(chapterId) {
      const target = STORY_CHAPTER_MAPS[chapterId];
      return Boolean(target && W.mapId === target);
    }

    function goStoryTarget() {
      const save = getSave(); const status = LO && LO.storyStatus(save);
      if (!status || status.complete) return { ok: false, reason: '主线已全部完成' };
      const ch = status.chapter;
      const pendingAction = (ch.actions || []).find((a) => !save.story.actions[a]);
      if (pendingAction) {
        if (pendingAction === 'saviorRevive') {
          loadMap('story:house'); spawnStoryBoss({ kills: { houseBreaker: 1 } });
          emit('log', '在断路现场承受致命冲击；救世甲会原地复起，普通复活不计。', 'boss');
          return { ok: true, trial: true };
        }
        if (pendingAction === 'enterHome' || pendingAction === 'activateAnchor' || pendingAction === 'preserveAnchor') {
          if (W.homeId) return { ok: true, home: W.homeId };
          if (W.mapId !== 'town') loadMap('town');
          const owned = LIVE.HOMES.find((h) => save.housing.owned[h.id]);
          if (owned) { W.pendingHome = owned.id; setDestination(owned.door.x, owned.door.y); }
          else { const h = LIVE.HOMES[0]; setDestination(h.door.x, h.door.y); emit('openPanel', 'housing'); }
          return { ok: true, home: owned ? owned.id : null };
        }
        if (STORY_MAP_ACTIONS[pendingAction]) {
          const targetMap = STORY_MAP_ACTIONS[pendingAction];
          if (W.mapId !== targetMap) loadMap(targetMap);
          emit('log', `已抵达主线战场，点击「执行」完成：${ch.actionNames[pendingAction] || pendingAction}`, 'system');
          return { ok: true, mapId: targetMap, actionReady: true };
        }
        const at = STORY_LOCATIONS[pendingAction];
        if (at) {
          if (W.mapId !== 'town') loadMap('town');
          if (Math.hypot(W.player.x - at.x, W.player.y - at.y) <= 125) return storyAction(pendingAction);
          setDestination(at.x, at.y); W.player.manualT = 1.2;
          emit('log', '正在前往主线地点，抵达后再次执行该行动。', 'system');
          return { ok: true, travelling: true };
        }
      }
      const mapId = STORY_CHAPTER_MAPS[ch.id] || 'village';
      W.storyTrial = ch.id;
      // v5.6.1：已在目标地图时不再 loadMap。重复重载会清空正在战斗的怪物、
      // 把角色传回出生点并重置挂机节奏，连点追踪卡看起来就像画面卡住。
      const alreadyThere = W.mapId === mapId;
      if (!alreadyThere) {
        loadMap(mapId);
        emit('log', `【主线 ${ch.id}/${LIVE.STORY_CHAPTERS.length}】已进入 ${W.map.name}，战斗目标由真实击杀推进。`, 'boss');
      }
      const boss = spawnStoryBoss(ch); if (boss) { W.player.target = boss; W.player.lock = boss; }
      if (alreadyThere) emit('log', `已在 ${W.map.name}，目标怪物保持当前战斗状态，继续击杀即可推进。`, 'system');
      return { ok: true, mapId, chapter: ch.id, alreadyThere };
    }

    /**
     * 任务自动化：每秒心跳里自动领取「目标已全部达成」的主线章节与每日任务奖励。
     * 刻意不切图、不移动角色、不锁定目标，避免打断正在进行的挂机战斗与既有的主线流程测试。
     */
    function autoQuestTick(save) {
      if (!save || !save.settings || !save.settings.autoQuest) return;
      let changed = false;
      // 主线：章节目标全部达成但尚未领奖时，连续领取（最多 3 章 / 秒，防止异常循环）。
      if (save.story && LO && typeof LO.storyStatus === 'function' && typeof LO.completeStory === 'function') {
        for (let guard = 0; guard < 3; guard += 1) {
          let st;
          try { st = LO.storyStatus(save); } catch { break; }
          if (!st || st.complete || !st.done) break;
          const res = LO.completeStory(save);
          if (!res.ok) break;
          emit('log', `【自动任务】第 ${res.chapter} 章奖励已自动领取`, 'level');
          changed = true;
        }
      }
      // 每日：达成未领自动领取，避免玩家每天逐个点领。
      if (save.daily && typeof L.claimDaily === 'function' && Array.isArray(DATA.DAILY)) {
        for (const t of DATA.DAILY) {
          const p = L.dailyProgress(save, t.id);
          if (p && p.done && !p.claimed && L.claimDaily(save, t.id).ok) {
            emit('log', `【自动任务】已领取每日任务：${t.name}`, 'system');
            changed = true;
          }
        }
      }
      if (changed) emit('changed');
    }

    function updateLiveMaps(dt) {
      if (W.mapId === 'worldboss' && W.worldBossEvent) {
        const e = W.worldBossEvent; const now = clock();
        if (now >= e.endAt && e.status !== 'settled') {
          e.status = 'expired'; LO.tickWorldBoss(getSave(), { now });
          for (const m of W.monsters) if (m.worldBoss && !m.dead) { cancelEnemyCast(m); m.dead = true; m.deadT = 1; }
          W.worldBossLeave = 4; emit('announce', '世界 Boss 时间窗结束，已按已存伤害结算'); emit('changed');
        }
        if (W.worldBossLeave > 0) {
          W.worldBossLeave -= dt;
          if (W.worldBossLeave <= 0) loadMap(W.returnMap && (DATA.MAP_BY_ID[W.returnMap] || virtualMap(W.returnMap)) ? W.returnMap : 'town');
        }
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
      updateAIAlly(dt);
      if (W.activityChallenge) {
        W.activityChallenge.elapsed += dt;
        if (W.activityChallenge.completed) {
          W.activityChallenge.leaveIn -= dt;
          if (W.activityChallenge.leaveIn <= 0) { const to = W.activityChallenge.returnMap; W.activityChallenge = null; loadMap(to || 'town'); }
        }
      }
      W.liveTick += dt;
      // 住宅是私人空间：无论 liveops 是否就绪，都立即清空其它玩家，杜绝幽灵穿墙。
      if (W.homeId && W.visiblePlayers.length) W.visiblePlayers = [];
      if (LO && save.liveopsReady && W.liveTick >= 1) {
        W.liveTick = 0;
        LO.rechargeSavior(save, clock()); LO.tickWorldBoss(save, { now: clock() }); LO.updateAI(save, { now: clock() });
        // 已发起挑战或战败冷却中的侠客也不再以幽灵形式出现。
        W.visiblePlayers = (!W.homeId && LO.aiMapPositions)
          ? LO.aiMapPositions(save, W.mapId, { now: clock() }).filter((o) =>
            !(W.duels[o.id] && !W.duels[o.id].dead) && !(W.duelCooldown[o.id] > W.time))
          : [];
      }
      if (W.siege) updateSiege(dt);
      updateLiveMaps(dt);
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
      // 相机：严格以角色为中心（不再贴边钳制），角色始终位于画面正中。
      const p = W.player;
      const cam = W.cam;
      cam.x = p.x - cam.w / 2;
      cam.y = p.y - cam.h / 2;
    }

    function render() {
      const cam = W.cam;
      const th = W.theme;
      ctx.save();
      ART.drawGround(ctx, cam, W, th);
      ART.drawDeco(ctx, cam, W, th);
      if (W.mapId === 'town' && ART.drawCity) ART.drawCity(ctx, cam, W);
      if (W.mapId.startsWith('home:') && ART.drawHome) ART.drawHome(ctx, cam, W);
      const activeSave = getSave();
      // 每帧把穿戴状态同步给渲染项：换装备/换时装后世界里的角色立刻跟着变样，
      // 不污染 world 状态机（存档仍是唯一数据源）。
      if (activeSave && W.player) {
        W.player.fashion = (activeSave.fashion && activeSave.fashion.equipped) || {};
        W.player.equip = activeSave.equip || {};
      }
      const systemReducedMotion = typeof root.matchMedia === 'function' && root.matchMedia('(prefers-reduced-motion: reduce)').matches;
      ART.drawEnemyTelegraphs(ctx, cam, W, Boolean(activeSave && activeSave.settings.reducedMotion || systemReducedMotion));
      drawMarks();
      drawRings();
      for (const d of W.drops) ART.drawDrop(ctx, d, cam, W.time);
      const list = [];
      for (const ob of W.obstacles) list.push({ y: ob.y, kind: 'ob', ref: ob });
      for (const m of W.monsters) list.push({ y: m.y, kind: 'mob', ref: m });
      for (const other of W.visiblePlayers) list.push({ y: other.y, kind: 'other', ref: other });
      for (const n of W.npcs) list.push({ y: n.y, kind: 'npc', ref: n });
      if (W.summon) list.push({ y: W.summon.y, kind: 'sum', ref: W.summon });
      if (W.aiAlly) list.push({ y: W.aiAlly.y, kind: 'ai', ref: W.aiAlly });
      if (W.player) list.push({ y: W.player.y, kind: 'pl', ref: W.player });
      list.sort((a, b) => a.y - b.y);
      for (const it of list) {
        if (it.kind === 'ob') ART.drawObstacle(ctx, cam, it.ref, th);
        else if (it.kind === 'mob') {
          const m = it.ref;
          if (m.dead) ctx.globalAlpha = Math.max(0, m.deadT / 0.6);
          if (m.rival) {
            const prof = m.ai && m.ai.profile;
            const weapon = m.rivalCls === 'mage' ? 'staff' : (m.rivalCls === 'taoist' || m.rivalCls === 'talisman' ? 'talisman' : 'sword');
            const rivalSprite = LG.sprites && LG.sprites.classMini ? LG.sprites.classMini(m.rivalCls) : null;
            if (!ART.drawSpriteFigure(ctx, rivalSprite, m.x - cam.x, m.y - cam.y + 16, 46, { face: m.face })) {
              ART.drawHumanoid(ctx, {
                x: m.x - cam.x, y: m.y - cam.y, color: m.st.color, accent: prof ? prof.color : '#ff4d6a',
                weapon, cls: m.rivalCls, rank: prof ? prof.reborn + 1 : 1, walk: W.time, face: m.face
              });
            }
            // 模拟侠客扎堆时名标签会糊成一片：只给对决中或近处的对手挂名牌。
            const px = W.player ? W.player.x : m.x; const py = W.player ? W.player.y : m.y;
            const near = Math.hypot(m.x - px, m.y - py) < 300;
            if (m.duel || near) ART.drawNamePlate(ctx, {
              x: m.x - cam.x, y: m.y - cam.y - 26, name: m.rivalName, level: m.st.lv,
              clsName: m.rivalClsName, tone: prof ? prof.color : (m.rivalWhale ? '#ff6b82' : '#c9a0ff'),
              badge: prof ? `${prof.difficulty.name} · ${Math.round(prof.power)} 战力${m.duel ? ' · 对决中' : ''}` : (m.duel ? '对决中' : '挑战者'),
              active: true
            }, cam);
          } else ART.drawMonsterShape(ctx, { x: m.x - cam.x, y: m.y - cam.y, shape: m.st.shape, tpl: m.tpl, color: m.st.color, size: m.st.size, face: m.face, t: W.time, hit: m.hit > 0, dead: m.dead, elite: m.isBoss || m.st.rank === 'elite', eliteColor: m.isBoss ? '#ff4d6a' : '#ffd166' });
          ctx.globalAlpha = 1;
          if (!m.dead) { ART.drawMonsterBar(ctx, m, cam); ART.drawMonsterCast(ctx, m, cam); }
        } else if (it.kind === 'npc') ART.drawNpc(ctx, it.ref, cam, W.time);
        else if (it.kind === 'other') {
          const other = it.ref;
          const clsDef = DATA.CLASSES[other.cls];
          const weapon = other.cls === 'mage' ? 'staff' : (other.cls === 'taoist' || other.cls === 'talisman' ? 'talisman' : 'sword');
          ART.drawHumanoid(ctx, {
            x: other.x - cam.x, y: other.y - cam.y, color: other.color || (other.whale ? '#ffb085' : '#7ff0c0'),
            accent: clsDef ? clsDef.accent : (other.whale ? '#ff4d6a' : '#65d9d0'),
            weapon, cls: other.cls, rank: 1, walk: W.time + other.x * 0.01, face: 1
          });
          ART.drawNamePlate(ctx, {
            x: other.x - cam.x, y: other.y - cam.y - 26, name: other.name, level: other.level,
            clsName: other.clsName, tone: other.color || (other.whale ? '#ff9f68' : '#9ff5d4'),
            badge: other.whale ? '首富 · 可挑战' : `${other.clsName || '侠客'} · 可挑战`
          }, cam);
        }
        else if (it.kind === 'sum') ART.drawSummon(ctx, Object.assign({}, it.ref, { x: it.ref.x - cam.x, y: it.ref.y - cam.y }), W.time);
        else if (it.kind === 'ai') {
          const a = it.ref;
          ART.drawHumanoid(ctx, { x: a.x - cam.x, y: a.y - cam.y, color: a.color, accent: a.accent, weapon: a.weapon, walk: a.walk, face: a.face });
          ctx.font = '11px "Microsoft YaHei", sans-serif'; ctx.textAlign = 'center'; ctx.fillStyle = '#65d9d0';
          ctx.fillText(`${a.name} · 本地协战`, a.x - cam.x, a.y - cam.y - 36);
        } else ART.drawPlayer(ctx, Object.assign({}, it.ref, {
          x: it.ref.x - cam.x, y: it.ref.y - cam.y,
          fashion: activeSave && activeSave.fashion ? activeSave.fashion.equipped : null,
          // 住宅/安全区给角色展示舞台：更大、带待机展示光效；战斗地图保持适中不挡视野。
          showcase: Boolean(W.map && W.map.safe)
        }), W.time);
      }
      // 玩家名字
      const p = W.player;
      const save = activeSave;
      if (p && save) {
        ctx.font = 'bold 12px "Microsoft YaHei", sans-serif';
        ctx.textAlign = 'center';
        ctx.lineWidth = 4;
        ctx.strokeStyle = 'rgba(0,0,0,0.9)';
        // 战斗立绘 62px 头顶约 p.y-46、安全区展示 92px 头顶约 p.y-76，名牌按场景上移避免压住头像。
        const label = `${save.name} Lv.${save.level}`;
        const headTop = W.map && W.map.safe ? 98 : 52;
        const ny = p.y - cam.y - headTop;
        ctx.strokeText(label, p.x - cam.x, ny);
        ctx.fillStyle = '#ffe9a8';
        ctx.fillText(label, p.x - cam.x, ny);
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
      ctx.lineWidth = 1.4;
      ctx.strokeStyle = 'rgba(255, 209, 102, 0.26)';
      ctx.beginPath();
      ctx.ellipse(p.x - cam.x, p.y - cam.y + 14, 21, 8.5, 0, 0, Math.PI * 2);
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
          W.path = [];
          p.manualT = 0;
          return 'monster';
        }
      }
      // 地图上的其他侠客：点击即锁定并发起挑战（住宅内不显示、也不允许挑战）。
      for (const other of W.visiblePlayers) {
        if (W.duelCooldown[other.id] > W.time) continue;
        if (Math.hypot(other.x - pt.x, other.y - pt.y) < 30 / z) {
          const res = duelPlayer(other);
          if (res.ok) {
            emit('log', `已锁定 ${other.name}，点击技能或开启挂机即可攻击。`, 'rival');
            return 'player';
          }
          if (res.reason) emit('log', res.reason, 'system');
          return 'ground';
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
        setDestination(pt.x, pt.y);
        p.manualT = 0.8;
      } else {
        setDestination(pt.x, pt.y);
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

    function selectHudBoss() {
      const p = W.player;
      const aliveBoss = (m) => m && !m.dead && m.hp > 0 && m.st.boss;
      if (aliveBoss(p.lock)) return p.lock;
      if (aliveBoss(p.target)) return p.target;
      let engaged = null; let engagedD = Infinity;
      let nearest = null; let nearestD = Infinity;
      for (const m of W.monsters) {
        if (!aliveBoss(m)) continue;
        const d = Math.hypot(m.x - p.x, m.y - p.y);
        if (d < nearestD) { nearest = m; nearestD = d; }
        if (m.target && !m.returning && d < engagedD) { engaged = m; engagedD = d; }
      }
      return engaged || nearest;
    }

    function bossHudSnapshot(m) {
      if (!m) return null;
      const phase = bossPhaseFor(m);
      return {
        uid: m.uid, name: m.st.name, hp: Math.max(0, m.hp), maxHp: m.maxHp,
        phase, phaseName: BOSS_PHASE_NAMES[phase - 1], casting: enemyCastSnapshot(m)
      };
    }

    /** HUD 快照（供界面层轮询渲染）。 */
    function hud() {
      const p = W.player;
      const save = getSave();
      if (!p || !save) return null;
      const target = p.target && !p.target.dead ? p.target : null;
      return {
        hp: Math.max(0, Math.round(p.hp)), maxHp: p.maxHp,
        mp: Math.max(0, Math.round(p.mp)), maxMp: p.maxMp,
        cds: W.cds, buffs: Object.keys(p.buffs).map((k) => ({ id: k, left: p.buffs[k], ...DATA.BUFFS[k] })),
        siege: W.siege ? Object.assign({}, W.siege) : null,
        mapName: W.map.name, safe: Boolean(W.map.safe),
        target: target ? { name: target.st.name, hp: target.hp, maxHp: target.maxHp, boss: target.st.boss, casting: enemyCastSnapshot(target) } : null,
        boss: bossHudSnapshot(selectHudBoss()),
        dead: p.dead, summon: W.summon ? { hp: W.summon.hp, maxHp: W.summon.maxHp } : null,
        monsters: W.monsters.filter((m) => !m.dead).length,
        home: W.homeId, activity: W.activityChallenge ? { id: W.activityChallenge.id, elapsed: W.activityChallenge.elapsed, noHit: W.activityChallenge.noHit } : null,
        worldBoss: W.worldBossEvent ? { eventId: W.worldBossEvent.eventId, hp: W.worldBossEvent.hp, status: W.worldBossEvent.status } : null
      };
    }

    /** 小地图数据：其他玩家为本地模拟侠客，位置由 liveops 按地图与时间确定性推导。 */
    function minimap() {
      const save = getSave();
      const others = !W.homeId && LO && save && save.liveopsReady && LO.aiMapPositions
        ? LO.aiMapPositions(save, W.mapId, { now: clock() }).filter((o) =>
          !(W.duels[o.id] && !W.duels[o.id].dead) && !(W.duelCooldown[o.id] > W.time)) : [];
      return {
        w: W.w, h: W.h,
        player: W.player ? { x: W.player.x, y: W.player.y } : null,
        others,
        monsters: W.monsters.filter((m) => !m.dead).map((m) => ({ x: m.x, y: m.y, boss: m.st.boss })),
        drops: W.drops.map((d) => ({ x: d.x, y: d.y, item: d.type === 'item' })),
        npcs: W.npcs.map((n) => ({ x: n.x, y: n.y })),
        marks: W.marks.filter((mk) => !mk.hidden).map((mk) => ({ x: mk.x, y: mk.y, kind: mk.kind }))
      };
    }

    return {
      W, loadMap, update, render, click, setKey, resize, setZoom, hud, minimap, refreshStats,
      usePotion, startSiege, leaveSiege, collect, spawnMonster, spawnRival, cast, manualCast,
      routeTarget, routeNearest, routeSiege, setDestination, duelPlayer, duelNearest,
      enterWorldBoss, startActivityChallenge, enterHome, leaveHome, storyAction, goStoryTarget, atStoryBattleMap, autoQuestTick
    };
  }

  LG.createWorld = createWorld;
}(typeof self !== 'undefined' ? self : this));
