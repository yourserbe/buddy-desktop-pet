'use strict';

/**
 * 月度玩法纯状态层。日期与随机均通过 opts 注入；不操作 DOM、Canvas 或存储。
 * UI 与世界只调用这里的事务函数，奖励、概率、排行、订单和防重均在同一处结算。
 */
(function (root, factory) {
  let DATA; let LIVE; let L;
  if (typeof module === 'object' && module.exports) {
    DATA = require('./data.js'); LIVE = require('./liveops-data.js'); L = require('./logic.js');
  } else { DATA = root.LG.DATA; LIVE = root.LG.LIVE; L = root.LG.logic; }
  const api = factory(DATA, LIVE, L);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.LG = root.LG || {}; root.LG.liveops = api; }
}(typeof self !== 'undefined' ? self : this, function (DATA, LIVE, L) {
  const DAY = 86400000;
  const HOUR = 3600000;
  const ACTIVITY_IDS = LIVE.ACTIVITIES.map((a) => a.id);
  const HOME_DECOR_SLOTS = ['lamp', 'rug', 'plant', 'shelf', 'sofa', 'window', 'fountain', 'piano', 'trophy', 'hologram'];
  const MATERIAL_KEYS = ['activity', 'demonShard', 'swordDust', 'armorPlate'];
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const integer = (v, def, lo, hi) => {
    const n = Number(v);
    return Number.isFinite(n) ? clamp(Math.floor(n), lo, hi) : def;
  };
  const nowOf = (opts) => opts && Number.isFinite(opts.now) ? opts.now : Date.now();
  const randomOf = (opts) => opts && typeof opts.random === 'function' ? opts.random : Math.random;
  const copy = (o) => JSON.parse(JSON.stringify(o));
  const ENSURED = typeof WeakSet === 'function' ? new WeakSet() : null;
  const pad = (n) => String(n).padStart(2, '0');
  function dayKey(ts) { const d = new Date(ts); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
  function monthKey(ts) { const d = new Date(ts); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; }
  function compactDay(ts) { return dayKey(ts).replace(/-/g, ''); }
  function localTime(y, m, d, hh, mm) { return new Date(y, m, d, hh, mm, 0, 0).getTime(); }
  function freshAI(now) {
    return {
      lastAt: now, globalDialogueAt: 0, nextEncounterAt: 0, nextRivalAt: 0,
      actors: LIVE.AI_NAMES.map((name, i) => ({
        id: `ai-${i + 1}`, name, journey: 1 + i * 3, power: 10 + i * 5,
        cls: LIVE.AI_CLASS_ASSIGN[`ai-${i + 1}`] || 'warrior',
        trait: LIVE.AI_TRAIT_ASSIGN[i] || 'tactical', dialogues: {}
      })).concat([
        { id: 'whale', name: '天穹首富', journey: 1000, power: 10000, whale: true, cls: 'warrior', trait: 'aggressive', dialogues: {} }
      ])
    };
  }
  function defaults(now) {
    return {
      diamonds: 0, voucherCents: 0, orders: [], firstChargeAt: 0,
      membership: { expiresAt: 0, lastClaim: '' },
      goldVault: { day: '', claimed: 0, exchanged: 0, onlineClaimed: 0 },
      gemsShrine: { day: '', freeClaimed: 0, onlineClaimed: 0, exchanged: 0, active: 0, activeClaims: {}, milestones: {} },
      newcomer: {
        loginDays: [], claimed: {}, day: '', tickets: 0, footprints: 0, draws: 0,
        killCounter: 0, mapToday: 0, mapIds: [], bossScore: 0, bossClaims: {}, cruise: false,
        history: []
      },
      activities: {
        month: '', materials: { activity: 0, demonShard: 0, swordDust: 0, armorPlate: 0 },
        free: {}, paid: { merchant: 0, demon: 0, sword: 0, armor: 0 }, bought: {},
        packs: {}, exchanges: {}, task: {}, taskClaims: {}, dailyActions: {}, loginDays: [],
        merchantMiss: 0, demonPity: 0, demonHistory: [], points: { sword: 0, armor: 0 }, pointClaims: {}
      },
      artifacts: {
        pieces: {}, sword: { pulled: false, repaired: false, clearReadyAt: 0, locks: {} },
        savior: { repaired: false, charges: 0, anchorAt: 0 }
      },
      worldBoss: { events: {}, receipts: {} },
      ai: freshAI(now),
      chat: { messages: [], nextAt: 0 },
      fashion: { owned: {}, equipped: {} },
      sideQuests: { progress: {}, claimed: {} },
      eggs: {}, rivalWins: 0,
      // 竞技战绩：与本地 AI 切磋的胜负、连胜和积分，纯本机存档。
      aiArena: { wins: 0, losses: 0, streak: 0, best: 0, rating: 1000, history: [] },
      pets: { owned: {}, food: 0, dry: 0 },
      housing: { owned: {}, current: null, lastRestAt: 0, racks: {}, displays: {}, returnDoor: null, decor: { owned: {}, placed: {} } },
      gun: { unlocked: false, owned: false, kills: 0 },
      story: { chapter: 1, completed: {}, kills: {}, actions: {}, stoneSwordEligible: false, stoneSwordPulled: false },
      rebornTasks: {}, rebornStory: {}
    };
  }
  function safeObject(v) { return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; }
  function boolMap(raw, allowed) {
    const out = {};
    const src = safeObject(raw);
    for (const k of Object.keys(src)) if (!allowed || allowed.includes(k)) if (src[k]) out[k] = true;
    return out;
  }
  function numMap(raw, allowed, hi) {
    const out = {};
    const src = safeObject(raw);
    for (const k of allowed) out[k] = integer(src[k], 0, 0, hi == null ? 1e12 : hi);
    return out;
  }
  function normalizeInto(save, raw, now) {
    const src = safeObject(raw);
    const d = defaults(now || Date.now());
    save.diamonds = integer(src.diamonds, 0, 0, 1e9);
    save.voucherCents = integer(src.voucherCents, 0, 0, 1e9);
    const deletion = safeObject(src.deletePending);
    if (deletion.name && deletion.confirmAfter) save.deletePending = {
      name: String(deletion.name).slice(0, 12), requestedAt: integer(deletion.requestedAt, 0, 0, Number.MAX_SAFE_INTEGER),
      confirmAfter: integer(deletion.confirmAfter, 0, 0, Number.MAX_SAFE_INTEGER)
    }; else delete save.deletePending;
    save.firstChargeAt = integer(src.firstChargeAt, 0, 0, Number.MAX_SAFE_INTEGER);
    save.orders = (Array.isArray(src.orders) ? src.orders : []).slice(-120).map((o) => ({
      orderId: String(o.orderId || '').slice(0, 80), productId: String(o.productId || '').slice(0, 80),
      originalCents: integer(o.originalCents, 0, 0, 1e7), voucherUsed: integer(o.voucherUsed, 0, 0, 1e7),
      simulatedCents: integer(o.simulatedCents, 0, 0, 1e7), status: ['pending', 'completed', 'cancelled'].includes(o.status) ? o.status : 'cancelled',
      applied: Boolean(o.applied), month: String(o.month || '').slice(0, 7), activity: ACTIVITY_IDS.includes(o.activity) ? o.activity : '',
      createdAt: integer(o.createdAt, 0, 0, Number.MAX_SAFE_INTEGER)
    })).filter((o) => o.orderId && o.productId);
    const mem = safeObject(src.membership);
    save.membership = { expiresAt: integer(mem.expiresAt, 0, 0, Number.MAX_SAFE_INTEGER), lastClaim: String(mem.lastClaim || '').slice(0, 10) };
    const gv = safeObject(src.goldVault);
    save.goldVault = {
      day: /^\d{4}-\d{2}-\d{2}$/.test(String(gv.day || '')) ? String(gv.day) : '',
      claimed: integer(gv.claimed, 0, 0, 10), exchanged: integer(gv.exchanged, 0, 0, 1000),
      onlineClaimed: integer(gv.onlineClaimed, 0, 0, 10)
    };
    const gs = safeObject(src.gemsShrine);
    save.gemsShrine = {
      day: /^\d{4}-\d{2}-\d{2}$/.test(String(gs.day || '')) ? String(gs.day) : '',
      freeClaimed: integer(gs.freeClaimed, 0, 0, LIVE.GEMS_SHRINE.freePerDay),
      onlineClaimed: integer(gs.onlineClaimed, 0, 0, LIVE.GEMS_SHRINE.onlinePerDay),
      exchanged: integer(gs.exchanged, 0, 0, LIVE.GEMS_SHRINE.exchangePerDay),
      active: integer(gs.active, 0, 0, 100000),
      activeClaims: boolMap(gs.activeClaims, LIVE.GEMS_SHRINE.activeTiers.map((t) => t.id)),
      milestones: boolMap(gs.milestones, LIVE.GEMS_SHRINE.milestones.map((m) => m.id))
    };
    const nc = safeObject(src.newcomer);
    save.newcomer = {
      loginDays: Array.isArray(nc.loginDays) ? nc.loginDays.map((v) => String(v).slice(0, 10)).filter((v) => /^\d{4}-\d{2}-\d{2}$/.test(v)).filter((v, i, a) => a.indexOf(v) === i).slice(0, 7) : [],
      claimed: boolMap(nc.claimed), day: String(nc.day || '').slice(0, 10), tickets: integer(nc.tickets, 0, 0, 9999),
      footprints: integer(nc.footprints, 0, 0, 99999), draws: integer(nc.draws, 0, 0, 99999), killCounter: integer(nc.killCounter, 0, 0, 99999),
      mapToday: integer(nc.mapToday, 0, 0, 5), mapIds: Array.isArray(nc.mapIds) ? nc.mapIds.map(String).slice(0, 30) : [],
      bossScore: integer(nc.bossScore, 0, 0, 9999), bossClaims: boolMap(nc.bossClaims), cruise: Boolean(nc.cruise),
      history: (Array.isArray(nc.history) ? nc.history : []).slice(-8).map((h) => ({
        label: String(h && h.label || '盲盒奖励').slice(0, 60),
        pet: Boolean(h && h.pet), at: integer(h && h.at, 0, 0, Number.MAX_SAFE_INTEGER)
      }))
    };
    const ac = safeObject(src.activities);
    save.activities = {
      month: String(ac.month || '').slice(0, 7), materials: numMap(ac.materials, MATERIAL_KEYS, 1e9),
      free: numMap(ac.free, ACTIVITY_IDS, 10000), paid: numMap(ac.paid, ACTIVITY_IDS, 100000), bought: numMap(ac.bought, ACTIVITY_IDS, 100000),
      packs: numMap(ac.packs, ACTIVITY_IDS.flatMap((id) => LIVE.PACKS.map((p) => `${id}:${p.id}`)), 1),
      exchanges: numMap(ac.exchanges, LIVE.MERCHANT_EXCHANGES.map((e) => e.id), 99),
      task: numMap(ac.task, LIVE.MONTH_TASKS.map((t) => t.id), 1e9), taskClaims: boolMap(ac.taskClaims, LIVE.MONTH_TASKS.map((t) => t.id)),
      dailyActions: numMap(ac.dailyActions, [], 1e9), loginDays: Array.isArray(ac.loginDays) ? ac.loginDays.map(String).slice(0, 31) : [],
      merchantMiss: integer(ac.merchantMiss, 0, 0, 6), demonPity: integer(ac.demonPity, 0, 0, 200),
      demonHistory: (Array.isArray(ac.demonHistory) ? ac.demonHistory : []).slice(-8).map((h) => ({
        result: ['miss', 'piece', 'duplicate'].includes(h && h.result) ? h.result : 'miss',
        id: String(h && h.id || '').slice(0, 20), name: String(h && h.name || '').slice(0, 30),
        shards: integer(h && h.shards, 0, 0, 100), pity: integer(h && h.pity, 0, 0, 201), at: integer(h && h.at, 0, 0, Number.MAX_SAFE_INTEGER)
      })),
      points: numMap(ac.points, ['sword', 'armor'], 1e9), pointClaims: boolMap(ac.pointClaims)
    };
    const dailySrc = safeObject(ac.dailyActions);
    save.activities.dailyActions = {};
    for (const k of Object.keys(dailySrc).slice(0, 40)) save.activities.dailyActions[k] = integer(dailySrc[k], 0, 0, 4);
    const ar = safeObject(src.artifacts);
    const sw = safeObject(ar.sword); const sv = safeObject(ar.savior);
    save.artifacts = {
      pieces: boolMap(ar.pieces, Object.keys(LIVE.ARTIFACTS)),
      sword: { pulled: Boolean(sw.pulled), repaired: Boolean(sw.repaired), clearReadyAt: integer(sw.clearReadyAt, 0, 0, Number.MAX_SAFE_INTEGER), locks: {} },
      savior: { repaired: Boolean(sv.repaired), charges: integer(sv.charges, 0, 0, 3), anchorAt: integer(sv.anchorAt, 0, 0, Number.MAX_SAFE_INTEGER) }
    };
    const locks = safeObject(sw.locks);
    for (const k of Object.keys(locks).slice(-80)) save.artifacts.sword.locks[k] = integer(locks[k], 0, 0, Number.MAX_SAFE_INTEGER);
    const wb = safeObject(src.worldBoss);
    save.worldBoss = { events: {}, receipts: boolMap(wb.receipts) };
    const events = safeObject(wb.events);
    for (const id of Object.keys(events).slice(-16)) {
      const e = safeObject(events[id]);
      const participants = {};
      for (const pid of Object.keys(safeObject(e.participants)).slice(0, 100)) {
        const p = e.participants[pid];
        participants[pid] = { damage: integer(p.damage, 0, 0, 1e15), firstAt: integer(p.firstAt, 0, 0, Number.MAX_SAFE_INTEGER), name: String(p.name || pid).slice(0, 20) };
      }
      save.worldBoss.events[id] = {
        eventId: id, startAt: integer(e.startAt, 0, 0, Number.MAX_SAFE_INTEGER), endAt: integer(e.endAt, 0, 0, Number.MAX_SAFE_INTEGER),
        status: ['scheduled', 'active', 'defeated', 'expired', 'settled'].includes(e.status) ? e.status : 'expired',
        hp: integer(e.hp, 5000000, 0, 1e15), maxHp: integer(e.maxHp, 5000000, 1, 1e15), participants
      };
    }
    const ai = safeObject(src.ai);
    save.ai = freshAI(now || Date.now());
    save.ai.lastAt = integer(ai.lastAt, now || Date.now(), 0, Number.MAX_SAFE_INTEGER);
    save.ai.globalDialogueAt = integer(ai.globalDialogueAt, 0, 0, Number.MAX_SAFE_INTEGER);
    save.ai.nextEncounterAt = integer(ai.nextEncounterAt, 0, 0, Number.MAX_SAFE_INTEGER);
    save.ai.nextRivalAt = integer(ai.nextRivalAt, 0, 0, Number.MAX_SAFE_INTEGER);
    if (Array.isArray(ai.actors)) {
      for (const actor of save.ai.actors) {
        const old = ai.actors.find((a) => a && a.id === actor.id);
        if (!old) continue;
        actor.journey = clamp(Number.isFinite(Number(old.journey)) ? Number(old.journey) : actor.journey, 0, 100000);
        actor.power = clamp(Number.isFinite(Number(old.power)) ? Number(old.power) : actor.power, 0, 1e15);
        // 职业与性格按 id 固定，旧档缺字段时也保持同一套人设。
        actor.cls = DATA.CLASS_IDS.includes(old.cls) ? old.cls : LIVE.AI_CLASS_ASSIGN[actor.id] || actor.cls;
        actor.trait = LIVE.AI_TRAITS[old.trait] ? old.trait : actor.trait;
        actor.dialogues = {};
        for (const k of Object.keys(safeObject(old.dialogues))) actor.dialogues[k] = integer(old.dialogues[k], 0, 0, Number.MAX_SAFE_INTEGER);
      }
    }
    const chat = safeObject(src.chat);
    save.chat = {
      nextAt: integer(chat.nextAt, 0, 0, Number.MAX_SAFE_INTEGER),
      messages: (Array.isArray(chat.messages) ? chat.messages : []).slice(-60).map((m) => ({
        kind: ['system', 'player', 'ai', 'rival', 'notice'].includes(m && m.kind) ? m.kind : 'system',
        name: String(m && m.name || '系统').slice(0, 12),
        text: String(m && m.text || '').slice(0, 140),
        at: integer(m && m.at, 0, 0, Number.MAX_SAFE_INTEGER)
      })).filter((m) => m.text)
    };
    const fs = safeObject(src.fashion);
    save.fashion = { owned: boolMap(fs.owned, LIVE.FASHIONS.map((f) => f.id)), equipped: {} };
    for (const slot of LIVE.FASHION_SLOTS) {
      const id = String(safeObject(fs.equipped)[slot.id] || '');
      const piece = LIVE.FASHIONS.find((f) => f.id === id && f.slot === slot.id);
      if (piece && save.fashion.owned[piece.id]) save.fashion.equipped[slot.id] = piece.id;
    }
    const sq = safeObject(src.sideQuests);
    const sqKeys = LIVE.SIDE_QUESTS.flatMap((q) => q.stages.map((_, i) => `${q.id}:${i + 1}`));
    save.sideQuests = {
      progress: numMap(sq.progress, sqKeys, 1e9),
      claimed: boolMap(sq.claimed, sqKeys)
    };
    save.eggs = boolMap(src.eggs, LIVE.EASTER_EGGS.map((e) => e.id));
    // 旧存档兼容：彩蛋上线前已经穿过三件时直接补发，避免“明明穿了却解锁不了”。
    if (!save.eggs['egg-wardrobe'] && new Set(Object.values(save.fashion.equipped).filter(Boolean)).size >= 3) {
      save.eggs['egg-wardrobe'] = true; grant(save, (LIVE.EASTER_EGGS.find((e) => e.id === 'egg-wardrobe') || {}).reward);
    }
    save.rivalWins = integer(src.rivalWins, 0, 0, 1e9);
    const arena = safeObject(src.aiArena);
    save.aiArena = {
      wins: integer(arena.wins, 0, 0, 1e9), losses: integer(arena.losses, 0, 0, 1e9),
      streak: integer(arena.streak, 0, 0, 1e9), best: integer(arena.best, 0, 0, 1e9),
      rating: integer(arena.rating, 1000, 0, 1e9),
      history: (Array.isArray(arena.history) ? arena.history : []).slice(-20).map((h) => ({
        win: Boolean(h && h.win), name: String(h && h.name || '侠客').slice(0, 12),
        cls: String(h && h.cls || '').slice(0, 16), at: integer(h && h.at, 0, 0, Number.MAX_SAFE_INTEGER)
      }))
    };
    const pe = safeObject(src.pets);
    save.pets = { owned: {}, food: integer(pe.food, 0, 0, 1e9), dry: integer(pe.dry, 0, 0, 600) };
    for (const p of LIVE.PETS) if (safeObject(pe.owned)[p.id]) save.pets.owned[p.id] = { level: integer(pe.owned[p.id].level, 1, 1, 5) };
    const ho = safeObject(src.housing);
    save.housing = {
      owned: boolMap(ho.owned, LIVE.HOMES.map((h) => h.id)), current: LIVE.HOMES.some((h) => h.id === ho.current) ? ho.current : null,
      lastRestAt: integer(ho.lastRestAt, 0, 0, Number.MAX_SAFE_INTEGER), racks: {}, displays: {},
      returnDoor: ho.returnDoor && Number.isFinite(ho.returnDoor.x) && Number.isFinite(ho.returnDoor.y) ? { x: ho.returnDoor.x, y: ho.returnDoor.y } : null,
      decor: { owned: {}, placed: {} }
    };
    for (const kind of ['racks', 'displays']) {
      for (const h of LIVE.HOMES) {
        const entries = safeObject(safeObject(ho[kind])[h.id]);
        save.housing[kind][h.id] = {};
        for (const k of Object.keys(entries)) if (/^\d+$/.test(k) && entries[k] && typeof entries[k] === 'object') save.housing[kind][h.id][k] = { type: String(entries[k].type || '').slice(0, 12), id: String(entries[k].id || '').slice(0, 80) };
      }
    }
    const hd = safeObject(ho.decor);
    save.housing.decor.owned = boolMap(safeObject(hd.owned), LIVE.HOME_DECOR.map((d) => d.id));
    for (const h of LIVE.HOMES) {
      const placed = safeObject(safeObject(hd.placed)[h.id]);
      save.housing.decor.placed[h.id] = {};
      for (const slot of HOME_DECOR_SLOTS) {
        const id = String(placed[slot] || '');
        if (LIVE.HOME_DECOR.some((d) => d.id === id)) save.housing.decor.placed[h.id][slot] = id;
      }
    }
    const gu = safeObject(src.gun);
    save.gun = { unlocked: Boolean(gu.unlocked), owned: Boolean(gu.owned), kills: integer(gu.kills, 0, 0, 1e9) };
    const st = safeObject(src.story);
    save.story = {
      chapter: integer(st.chapter, 1, 1, LIVE.STORY_CHAPTERS.length + 1), completed: boolMap(st.completed, STORY_IDS()), kills: numMap(st.kills, STORY_KILL_KEYS(), 1e9),
      actions: boolMap(st.actions), stoneSwordEligible: Boolean(st.stoneSwordEligible), stoneSwordPulled: Boolean(st.stoneSwordPulled)
    };
    save.rebornTasks = boolMap(src.rebornTasks, LIVE.REBORN_TASKS.map((t) => String(t.reborn)));
    save.rebornProgress = numMap(src.rebornProgress, LIVE.REBORN_TASKS.map((t) => String(t.reborn)), 1e9);
    save.rebornStory = boolMap(src.rebornStory, LIVE.REBORN_STORY.map((t) => String(t.reborn)));
    const asc = safeObject(src.ascend);
    save.ascend = {
      rank: integer(asc.rank, 0, 0, LIVE.ASCENSION_RANKS.length),
      claimed: boolMap(asc.claimed, LIVE.ASCENSION_RANKS.map((r) => String(r.rank)))
    };
    if (save.story.stoneSwordPulled) save.artifacts.sword.pulled = true;
    return save;
  }
  function STORY_IDS() { return LIVE.STORY_CHAPTERS.map((c) => String(c.id)); }
  function STORY_KILL_KEYS() { const keys = new Set(); for (const c of LIVE.STORY_CHAPTERS) for (const k of Object.keys(c.kills || {})) keys.add(k); return Array.from(keys); }
  function ensureSave(save, opts) {
    if (!save) return save;
    const now = nowOf(opts);
    if (!ENSURED || !ENSURED.has(save)) {
      normalizeInto(save, save, now);
      save.liveopsReady = true;
      if (ENSURED) ENSURED.add(save);
    }
    rechargeSavior(save, now);
    ensureMonth(save, now);
    return save;
  }
  function grant(save, give) {
    for (const key of Object.keys(give || {})) {
      const n = give[key];
      if (['gold', 'gems', 'diamonds', 'voucherCents'].includes(key)) save[key] = (save[key] || 0) + n;
      else if (DATA.MATERIAL_IDS.includes(key)) save.mats[key] = (save.mats[key] || 0) + n;
      else if (MATERIAL_KEYS.includes(key)) save.activities.materials[key] = (save.activities.materials[key] || 0) + n;
      else if (key === 'petFood') save.pets.food += n;
    }
  }
  function earnGold(save, n) {
    grant(save, { gold: n });
    save.stats.goldEarned = (save.stats.goldEarned || 0) + n;
  }
  /** 聚宝盆每日状态：跨天自动重置免费次数、兑换次数与在线礼。 */
  function vaultOf(save, opts) {
    ensureSave(save, opts); const gv = save.goldVault; const day = dayKey(nowOf(opts));
    if (gv.day !== day) { gv.day = day; gv.claimed = 0; gv.exchanged = 0; gv.onlineClaimed = 0; }
    return gv;
  }
  /** 免费金币随等级与转生提高，让高转玩家也有稳定金币来源。 */
  function vaultGoldAmount(save) {
    const lv = Math.max(1, save.level || 1); const rb = Math.max(0, save.reborn || 0);
    return Math.round((2200 + lv * 420 + rb * 3600) * (1 + Math.min(1.5, rb * 0.08)));
  }
  function claimGoldVault(save, opts) {
    const gv = vaultOf(save, opts);
    if (gv.claimed >= 3) return { ok: false, reason: '今日 3 次免费金币已领完，可用钻石兑换' };
    const gold = vaultGoldAmount(save);
    gv.claimed += 1; earnGold(save, gold);
    const eggs = gv.claimed >= 3 ? checkEggs(save, 'vaultFull', opts) : [];
    return { ok: true, gold, claimed: gv.claimed, remaining: 3 - gv.claimed, eggs };
  }
  function exchangeGold(save, count, opts) {
    const gv = vaultOf(save, opts); const n = integer(count, 1, 1, 50); const cost = n * 10;
    if (gv.exchanged + n > 50) return { ok: false, reason: '今日钻石兑换上限 50 次' };
    if (save.diamonds < cost) return { ok: false, reason: `钻石不足，需要 ${cost} 钻` };
    const gold = n * 5000;
    save.diamonds -= cost; gv.exchanged += n; earnGold(save, gold);
    return { ok: true, count: n, cost, gold, exchanged: gv.exchanged };
  }
  /** 在线挂机礼：每累计 10 分钟可领一次金币，按当前地图挂机收益计算。 */
  function claimOnlineGold(save, opts) {
    const gv = vaultOf(save, opts);
    if (gv.onlineClaimed >= 6) return { ok: false, reason: '今日在线金币已领满 6 次' };
    const rates = L.idleRates(save.mapId);
    const gold = Math.max(1000, Math.round((rates.gold || 0) * 12));
    gv.onlineClaimed += 1; earnGold(save, gold);
    return { ok: true, gold, claimed: gv.onlineClaimed, remaining: 6 - gv.onlineClaimed };
  }

  /* ───────────────────────── 元宝祈愿池 ───────────────────────── */
  /** 元宝六条途径共用一处结算：跨天只重置每日项，里程碑永久保留。 */
  function shrineOf(save, opts) {
    ensureSave(save, opts);
    const gs = save.gemsShrine; const day = dayKey(nowOf(opts));
    if (gs.day !== day) {
      gs.day = day; gs.freeClaimed = 0; gs.onlineClaimed = 0;
      gs.exchanged = 0; gs.active = 0; gs.activeClaims = {};
    }
    return gs;
  }
  /** 免费祈愿随等级与转生提高，让高转玩家也有稳定元宝来源。 */
  function shrineGemsAmount(save) {
    const lv = Math.max(1, save.level || 1); const rb = Math.max(0, save.reborn || 0);
    return Math.round((30 + lv * 2 + rb * 40) * (1 + Math.min(1, rb * 0.06)));
  }
  function claimFreeGems(save, opts) {
    const gs = shrineOf(save, opts); const cfg = LIVE.GEMS_SHRINE;
    if (gs.freeClaimed >= cfg.freePerDay) return { ok: false, reason: `今日 ${cfg.freePerDay} 次免费祈愿已领完` };
    const gems = shrineGemsAmount(save);
    gs.freeClaimed += 1; grant(save, { gems });
    return { ok: true, gems, claimed: gs.freeClaimed, remaining: cfg.freePerDay - gs.freeClaimed };
  }
  /** 在线祈愿按当前地图挂机收益折算，随转生额外加成。 */
  function claimOnlineGems(save, opts) {
    const gs = shrineOf(save, opts); const cfg = LIVE.GEMS_SHRINE;
    if (gs.onlineClaimed >= cfg.onlinePerDay) return { ok: false, reason: `今日在线祈愿已领满 ${cfg.onlinePerDay} 次` };
    const rates = L.idleRates(save.mapId);
    const gems = Math.max(15, Math.round((rates.gold || 0) * 0.15)) + Math.max(0, save.reborn || 0) * 20;
    gs.onlineClaimed += 1; grant(save, { gems });
    return { ok: true, gems, claimed: gs.onlineClaimed, remaining: cfg.onlinePerDay - gs.onlineClaimed };
  }
  function exchangeGems(save, count, opts) {
    const gs = shrineOf(save, opts); const cfg = LIVE.GEMS_SHRINE;
    const n = integer(count, 1, 1, cfg.exchangePerDay);
    if (gs.exchanged + n > cfg.exchangePerDay) return { ok: false, reason: `今日钻石兑换上限 ${cfg.exchangePerDay} 次` };
    const cost = n * cfg.exchangeDiamonds;
    if (save.diamonds < cost) return { ok: false, reason: `钻石不足，需要 ${cost} 钻` };
    const gems = n * cfg.exchangeGems;
    save.diamonds -= cost; gs.exchanged += n; grant(save, { gems });
    return { ok: true, count: n, cost, gems, exchanged: gs.exchanged };
  }
  /** 活跃度只由真实行为累积，击杀掉落也在同一处入账，杜绝 UI 重复结算。 */
  function shrineEvent(save, type, opts) {
    const gs = shrineOf(save, opts);
    const points = LIVE.GEMS_SHRINE.activeSources[type] || 0;
    if (points) gs.active = Math.min(100000, gs.active + points);
    return gs.active;
  }
  function claimActiveGems(save, id, opts) {
    const gs = shrineOf(save, opts);
    const tier = LIVE.GEMS_SHRINE.activeTiers.find((t) => t.id === id);
    if (!tier) return { ok: false, reason: '宝箱档位无效' };
    if (gs.activeClaims[tier.id]) return { ok: false, reason: '今日该档位已领取' };
    if (gs.active < tier.points) return { ok: false, reason: `活跃度不足，需要 ${tier.points}` };
    gs.activeClaims[tier.id] = true; grant(save, { gems: tier.gems });
    return { ok: true, tier, gems: tier.gems };
  }
  function claimMilestoneGems(save, id, opts) {
    const gs = shrineOf(save, opts);
    const ms = LIVE.GEMS_SHRINE.milestones.find((m) => m.id === id);
    if (!ms) return { ok: false, reason: '里程碑无效' };
    if (gs.milestones[ms.id]) return { ok: false, reason: '该里程碑已领取' };
    const value = ms.kind === 'level' ? (save.level || 1) : (save.reborn || 0);
    if (value < ms.value) return { ok: false, reason: `尚未达成：${ms.desc}` };
    gs.milestones[ms.id] = true; grant(save, { gems: ms.gems });
    return { ok: true, milestone: ms, gems: ms.gems };
  }
  function shrineStatus(save, opts) {
    const gs = shrineOf(save, opts); const cfg = LIVE.GEMS_SHRINE;
    return {
      freeClaimed: gs.freeClaimed, freeRemaining: cfg.freePerDay - gs.freeClaimed, freeAmount: shrineGemsAmount(save),
      onlineClaimed: gs.onlineClaimed, onlineRemaining: cfg.onlinePerDay - gs.onlineClaimed,
      exchanged: gs.exchanged, exchangeRemaining: cfg.exchangePerDay - gs.exchanged,
      active: gs.active,
      tiers: cfg.activeTiers.map((t) => ({ ...t, claimed: Boolean(gs.activeClaims[t.id]), done: gs.active >= t.points })),
      milestones: cfg.milestones.map((m) => {
        const value = m.kind === 'level' ? (save.level || 1) : (save.reborn || 0);
        return { ...m, progress: Math.min(value, m.value), claimed: Boolean(gs.milestones[m.id]), done: value >= m.value };
      })
    };
  }
  function hash32(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
  }
  /**
   * 本地模拟侠客在当前地图的可见位置。
   * 位置由 id + 地图 + 时间窗确定性推导，无需写入存档；同一时间窗内平滑移动。
   */
  function aiMapPositions(save, mapId, opts) {
    ensureSave(save, opts); const now = nowOf(opts);
    const span = 60000; const bucket = Math.floor(now / span); const t = (now % span) / span;
    const seed = hash32(String(mapId || 'town'));
    const out = [];
    for (const a of (save.ai.actors || [])) {
      if (hash32(`${seed}:${a.id}:online`) % 100 < 28) continue;
      const px = (k) => 180 + (hash32(`${a.id}:${seed}:${k}:${bucket}`) % 1900);
      const py = (k) => 160 + (hash32(`${a.id}:${seed}:${k}:${bucket}`) % 1250);
      const sx = px('sx'), sy = py('sy'), ex = px('ex'), ey = py('ey');
      const ease = t * t * (3 - 2 * t);
      const cls = aiClassOf(a);
      out.push({
        id: a.id, name: a.name, whale: Boolean(a.whale), cls, clsName: DATA.CLASSES[cls].name,
        color: DATA.CLASSES[cls].accent || DATA.CLASSES[cls].color,
        x: Math.round(sx + (ex - sx) * ease), y: Math.round(sy + (ey - sy) * ease),
        level: Math.max(1, Math.floor((a.journey || 1) % 100)) + Math.floor((a.journey || 1) / 100) * 10
      });
    }
    return out;
  }
  /**
   * 支线任务推进：只推进每条支线当前未完成的阶段，避免跳阶段领奖。
   * 绝对值型目标（等级、时装数等）直接取当前值覆盖，累计型按真实事件累加。
   */
  function sideQuestEvent(save, type, amount, opts) {
    ensureSave(save, opts);
    const n = Math.max(0, integer(amount, 1, 0, 1e9));
    const ABSOLUTE = ['level', 'fashion', 'reborn'];
    const events = [];
    for (const q of LIVE.SIDE_QUESTS) {
      for (let i = 0; i < q.stages.length; i++) {
        const stage = q.stages[i]; const key = `${q.id}:${i + 1}`;
        if (save.sideQuests.claimed[key]) continue;
        if (stage.type !== type) break;
        const prev = save.sideQuests.progress[key] || 0;
        const next = ABSOLUTE.includes(type) ? Math.max(prev, n) : prev + n;
        save.sideQuests.progress[key] = next;
        if (next >= stage.target) {
          save.sideQuests.claimed[key] = true;
          grant(save, stage.reward);
          events.push({ id: q.id, stage: i + 1, name: q.name, text: stage.text, reward: stage.reward });
        }
        break;
      }
    }
    return events;
  }
  /** 支线任务当前状态：供追踪器与面板展示。 */
  function sideQuestStatus(save, opts) {
    ensureSave(save, opts);
    return LIVE.SIDE_QUESTS.map((q) => {
      const stages = q.stages.map((stage, i) => {
        const key = `${q.id}:${i + 1}`;
        return Object.assign({}, stage, { key, value: Math.min(stage.target, save.sideQuests.progress[key] || 0), done: Boolean(save.sideQuests.claimed[key]) });
      });
      const current = stages.find((s) => !s.done);
      return Object.assign({}, q, { stages, current: current || null, complete: !current });
    });
  }
  /** 彩蛋解锁：同一彩蛋只触发一次，奖励立即入账并返回完整故事。 */
  function triggerEgg(save, id, opts) {
    ensureSave(save, opts);
    if (save.eggs[id]) return null;
    const egg = LIVE.EASTER_EGGS.find((e) => e.id === id); if (!egg) return null;
    save.eggs[id] = true; grant(save, egg.reward); return egg;
  }
  function checkEggs(save, type, opts) {
    const out = [];
    for (const egg of LIVE.EASTER_EGGS) if (egg.trigger === type) {
      const hit = triggerEgg(save, egg.id, opts);
      if (hit) { out.push(hit); shrineEvent(save, 'egg', opts); }
    }
    return out;
  }
  function eggStatus(save, opts) {
    ensureSave(save, opts);
    return LIVE.EASTER_EGGS.map((e) => Object.assign({}, e, { unlocked: Boolean(save.eggs[e.id]) }));
  }
  function dailyLogin(save, opts) {
    ensureSave(save, opts);
    const now = nowOf(opts); const day = dayKey(now); const nc = save.newcomer; const out = [];
    if (nc.day !== day) {
      nc.day = day; nc.killCounter = 0; nc.mapToday = 0; nc.mapIds = []; nc.bossScore = 0; nc.bossClaims = {};
      nc.tickets += 1; out.push('每日免费盲盒 +1');
    }
    if (!nc.loginDays.includes(day) && nc.loginDays.length < 7) {
      nc.loginDays.push(day);
      const index = nc.loginDays.length;
      if (!nc.claimed[`login-${index}`]) {
        nc.claimed[`login-${index}`] = true;
        grant(save, { gold: 2000 * index, gems: 10 * index, stone: 2 + index, page: Math.floor(index / 2) });
        out.push(`第 ${index} 个累计登录日奖励`);
        if (index === 7) { grant(save, { voucherCents: 600 }); nc.cruise = true; out.push('600 代金券与自动巡航已到账'); }
      }
    }
    const a = save.activities;
    if (!a.loginDays.includes(day)) a.loginDays.push(day);
    a.task.login = Math.min(3, a.loginDays.length);
    const hour = new Date(now).getHours();
    if (hour >= 22 || hour < 5) for (const egg of checkEggs(save, 'nightLogin', opts)) out.push(`彩蛋解锁：${egg.name}`);
    return out;
  }
  function claimNewcomerTask(save, kind, opts) {
    ensureSave(save, opts); const nc = save.newcomer; const day = nc.loginDays.length;
    if (!day) return { ok: false, reason: '尚未解锁首日' };
    const key = `${nc.day}:${kind}`;
    if (nc.claimed[key]) return { ok: false, reason: '今日任务礼已领取' };
    const done = kind === 'footprints' ? nc.footprints >= 1 : kind === 'boss' ? nc.bossScore >= 1 : nc.killCounter >= 20;
    if (!done) return { ok: false, reason: '任务尚未完成' };
    nc.claimed[key] = true; nc.tickets += 1; grant(save, { gold: 1500 * day, stone: day });
    return { ok: true, tickets: 1 };
  }
  function rewardLabel(rewards) {
    if (!rewards) return '空奖励';
    if (rewards.pet) {
      const pet = LIVE.PETS.find((p) => p.id === rewards.pet);
      return `${pet ? pet.name : rewards.pet}（坐骑已解锁）`;
    }
    const parts = [];
    if (rewards.gold) parts.push(`金币 ${rewards.gold}`);
    if (rewards.stone) parts.push(`元宝 ${rewards.stone}`);
    if (rewards.petFood) parts.push(`灵食 ${rewards.petFood}`);
    return parts.join(' · ') || '空奖励';
  }
  function drawNewcomerOne(save, opts) {
    ensureSave(save, opts); const nc = save.newcomer; const r = randomOf(opts);
    if (nc.tickets > 0) nc.tickets -= 1;
    else if (nc.footprints >= 10) nc.footprints -= 10;
    else return { ok: false, reason: '需要 1 张抽奖券或 10 足迹' };
    nc.draws += 1;
    shrineEvent(save, 'draw', opts);
    let pet = null;
    if (nc.draws >= 24 && !save.pets.owned['star-foal']) pet = 'star-foal';
    else if (r() < 0.01 && !save.pets.owned['star-foal']) pet = 'star-foal';
    if (pet) save.pets.owned[pet] = { level: 1 };
    const rewards = pet ? { pet } : (r() < 0.34 ? { gold: 3000 + nc.draws * 100 } : (r() < 0.5 ? { stone: 3 } : { petFood: 2 }));
    const label = rewardLabel(rewards);
    earnGold(save, rewards.gold || 0);
    if (rewards.gold) delete rewards.gold;
    grant(save, rewards);
    nc.history = (nc.history || []).concat([{ label, pet: Boolean(pet), at: nowOf(opts) }]).slice(-8);
    return { ok: true, pet, rewards, label, history: nc.history.slice(), pity: Math.max(0, 24 - nc.draws) };
  }
  /** 盲盒单抽 / 十连：按券优先、足迹兜底，逐抽结算且失败不扣后续次数。 */
  function drawNewcomer(save, opts) {
    const n = integer(opts && opts.count, 1, 1, 100);
    if (n === 1) {
      const one = drawNewcomerOne(save, opts);
      if (one.ok) one.sideEvents = sideQuestEvent(save, 'draw', 1, opts);
      return one;
    }
    const results = []; let tickets = 0, footprints = 0;
    for (let i = 0; i < n; i++) {
      const before = { tickets: save.newcomer.tickets, footprints: save.newcomer.footprints };
      const one = drawNewcomerOne(save, opts);
      if (!one.ok) return { ok: results.length > 0, count: results.length, results, tickets, footprints, reason: one.reason };
      if (save.newcomer.tickets < before.tickets) tickets += 1; else footprints += 1;
      results.push(one);
    }
    const sideEvents = sideQuestEvent(save, 'draw', n, opts);
    if (n >= 10) sideEvents.push(...sideQuestEvent(save, 'drawTen', 1, opts));
    const eggs = n >= 10 ? checkEggs(save, 'drawTen', opts) : [];
    return {
      ok: true, count: n, results, tickets, footprints, sideEvents, eggs,
      labels: results.map((r) => r.label), history: save.newcomer.history.slice(),
      pity: Math.max(0, 24 - save.newcomer.draws)
    };
  }
  /** 批量购买盲盒券：10 钻 1 张，单次最多 50 张。 */
  function buyNewcomerTickets(save, count, opts) {
    ensureSave(save, opts); const n = integer(count, 1, 1, 50); const cost = n * 10;
    if (save.diamonds < cost) return { ok: false, reason: `钻石不足，需要 ${cost} 钻` };
    if (save.newcomer.tickets + n > 9999) return { ok: false, reason: '抽奖券已达上限' };
    save.diamonds -= cost; save.newcomer.tickets += n;
    return { ok: true, count: n, cost, tickets: save.newcomer.tickets };
  }
  function onMapUnlocked(save, mapId, opts) {
    ensureSave(save, opts); const nc = save.newcomer;
    if (!nc.mapIds.includes(mapId) && nc.mapToday < 5) { nc.mapIds.push(mapId); nc.mapToday += 1; nc.footprints += 1; }
    taskEvent(save, 'map', 1);
    const sideEvents = sideQuestEvent(save, 'map', 1, opts);
    return { footprints: nc.footprints, sideEvents };
  }
  function ensureMonth(save, now) {
    if (!save.activities) return false;
    const key = monthKey(now); const a = save.activities;
    if (a.month === key) return false;
    // 永久材料、已付费次数、魔神保底、神器均不在此处清零。
    a.month = key; a.free = { merchant: 0, demon: 0, sword: 0, armor: 0 }; a.bought = { merchant: 0, demon: 0, sword: 0, armor: 0 };
    a.packs = {}; a.exchanges = {}; a.task = { login: 0, kills: 0, bosses: 0, challenges: 0, worldBoss: 0 }; a.taskClaims = {};
    a.dailyActions = {}; a.loginDays = []; a.points = { sword: 0, armor: 0 }; a.pointClaims = {};
    return true;
  }
  function activeActivities(now) {
    const day = new Date(now).getDate();
    if (day >= 29) return LIVE.ACTIVITIES.map((a) => Object.assign({}, a, { returning: true }));
    return LIVE.ACTIVITIES.filter((a) => day >= a.start && day <= a.end).map((a) => Object.assign({}, a, { returning: false }));
  }
  function activityOpen(save, id, now) { ensureMonth(save, now); return activeActivities(now).some((a) => a.id === id); }
  function claimMonthTask(save, id, opts) {
    ensureSave(save, opts); const now = nowOf(opts); const a = save.activities; const task = LIVE.MONTH_TASKS.find((t) => t.id === id);
    if (!task) return { ok: false, reason: '未知任务' };
    if (a.taskClaims[id]) return { ok: false, reason: '已领取' };
    if ((a.task[id] || 0) < task.target) return { ok: false, reason: '任务未完成' };
    a.taskClaims[id] = true; grant(save, { activity: 7 });
    for (const activity of LIVE.ACTIVITIES) a.free[activity.id] = (a.free[activity.id] || 0) + 2;
    return { ok: true, materials: 7, actionsPerActivity: 2 };
  }
  function dailyActionCount(activities, id) {
    return Object.keys(activities.dailyActions).filter((key) => key.endsWith(`:${id}`) && activities.dailyActions[key]).length;
  }
  function consumeActivityAction(save, id, now) {
    if (!activityOpen(save, id, now)) return { ok: false, reason: '活动未开放；返场仅续做未完成内容' };
    const a = save.activities; const day = dayKey(now); const dailyKey = `${day}:${id}`;
    if (!a.dailyActions[dailyKey] && dailyActionCount(a, id) < 7) { a.dailyActions[dailyKey] = 1; return { ok: true, source: 'daily' }; }
    if ((a.free[id] || 0) > 0) { a.free[id] -= 1; return { ok: true, source: 'free' }; }
    if ((a.paid[id] || 0) > 0) { a.paid[id] -= 1; return { ok: true, source: 'paid' }; }
    return { ok: false, reason: '行动次数不足，可用 10 钻购买 1 次' };
  }
  function buyActivityAction(save, id, opts) {
    ensureSave(save, opts); const now = nowOf(opts); const n = integer(opts && opts.count, 1, 1, 100);
    if (!activityOpen(save, id, now)) return { ok: false, reason: '活动未开放' };
    const cost = n * 10;
    if (save.diamonds < cost) return { ok: false, reason: `钻石不足，需要 ${cost} 钻` };
    if ((save.activities.bought[id] || 0) + n > 100) return { ok: false, reason: '本窗付费次数上限 100 次，已超出' };
    save.diamonds -= cost; save.activities.bought[id] += n; save.activities.paid[id] += n;
    return { ok: true, count: n, cost, paid: save.activities.paid[id] };
  }
  function activityActionAvailable(save, id, opts) {
    ensureSave(save, opts); const now = nowOf(opts);
    if (!activityOpen(save, id, now)) return { ok: false, reason: '活动未开放；返场仅续做未完成内容' };
    const a = save.activities; const dailyKey = `${dayKey(now)}:${id}`;
    if (!a.dailyActions[dailyKey] && dailyActionCount(a, id) < 7) return { ok: true, source: 'daily' };
    if ((a.free[id] || 0) > 0) return { ok: true, source: 'free' };
    if ((a.paid[id] || 0) > 0) return { ok: true, source: 'paid' };
    return { ok: false, reason: '行动次数不足，可领取五周任务礼或用 10 钻购买' };
  }
  function activityActionOne(save, id, opts, now, r) {
    const used = consumeActivityAction(save, id, now);
    if (!used.ok) return used;
    const a = save.activities; a.task.challenges = (a.task.challenges || 0) + 1; taskEvent(save, 'activity', 1);
    if (opts && opts.noHit) taskEvent(save, 'noHit', 1);
    if (opts && opts.timed) taskEvent(save, 'timed', 1);
    if (id === 'merchant') {
      a.merchantMiss += 1;
      const found = a.merchantMiss >= 7 || r() < 0.2;
      if (found) { a.merchantMiss = 0; const count = 5 + Math.floor(r() * 6); grant(save, { activity: count }); return { ok: true, found: true, materials: count, miss: 0 }; }
      earnGold(save, 800); return { ok: true, found: false, miss: a.merchantMiss, nextPity: 7 - a.merchantMiss };
    }
    if (id === 'demon') return Object.assign({ ok: true }, demonDraw(save, r, opts));
    if (id === 'sword' || id === 'armor') {
      const points = 10; a.points[id] += points;
      const key = id === 'sword' ? 'swordDust' : 'armorPlate'; const rewards = [];
      for (const threshold of [50, 150, 300]) {
        const claimKey = `${id}:${threshold}`;
        if (a.points[id] >= threshold && !a.pointClaims[claimKey]) {
          const amount = threshold === 50 ? 5 : threshold === 150 ? 10 : 15;
          a.pointClaims[claimKey] = true; grant(save, { [key]: amount }); rewards.push({ threshold, amount });
        }
      }
      return { ok: true, points: a.points[id], rewards };
    }
    return { ok: false, reason: '未知活动' };
  }
  /** 活动单抽 / 十连：魔神转盘、奇遇商人等共用行动次数，逐抽记录全览。 */
  function activityAction(save, id, opts) {
    ensureSave(save, opts); const now = nowOf(opts); const r = randomOf(opts);
    const n = integer(opts && opts.count, 1, 1, 10);
    if (n === 1) {
      const one = activityActionOne(save, id, opts, now, r);
      if (one.ok) {
        shrineEvent(save, 'activity', opts);
        one.sideEvents = sideQuestEvent(save, 'activity', 1, opts);
        if (id === 'demon') one.sideEvents.push(...sideQuestEvent(save, 'draw', 1, opts));
        if ((save.activities.materials.demonShard || 0) >= 80) one.eggs = checkEggs(save, 'demonShard80', opts);
      }
      return one;
    }
    const results = [];
    for (let i = 0; i < n; i++) {
      const one = activityActionOne(save, id, opts, now, r);
      results.push(one);
      if (!one.ok) break;
    }
    const ok = results.filter((x) => x.ok);
    if (!ok.length) return results[0] || { ok: false, reason: '无可用行动次数' };
    shrineEvent(save, 'activity', opts);
    const summary = { ok: true, count: ok.length, results, partial: ok.length < n };
    if (id === 'demon') {
      summary.shards = ok.reduce((sum, x) => sum + (x.shards || 0), 0);
      summary.pieces = ok.filter((x) => x.hit && !x.duplicate).map((x) => x.name);
      summary.duplicates = ok.filter((x) => x.hit && x.duplicate).length;
    } else if (id === 'merchant') {
      summary.materials = ok.reduce((sum, x) => sum + (x.materials || 0), 0);
      summary.found = ok.filter((x) => x.found).length;
    } else {
      summary.points = save.activities.points[id] || 0;
    }
    summary.sideEvents = sideQuestEvent(save, 'activity', ok.length, opts);
    if (id === 'demon') {
      summary.sideEvents.push(...sideQuestEvent(save, 'draw', ok.length, opts));
      if ((save.activities.materials.demonShard || 0) >= 80) summary.eggs = checkEggs(save, 'demonShard80', opts);
    }
    return summary;
  }
  function demonDraw(save, r, opts) {
    const a = save.activities; a.demonPity += 1;
    const missing = Object.keys(LIVE.ARTIFACTS).filter((id) => LIVE.ARTIFACTS[id].set === 'demon' && !save.artifacts.pieces[id]);
    const record = (out) => {
      a.demonHistory = (a.demonHistory || []).concat([{
        result: !out.hit ? 'miss' : out.duplicate ? 'duplicate' : 'piece',
        id: out.id || '', name: out.name || '', shards: out.shards || 0,
        pity: out.pity, at: nowOf(opts)
      }]).slice(-8);
      return out;
    };
    const hit = a.demonPity >= 201 || r() < 0.001;
    if (!hit) {
      grant(save, { demonShard: 1 });
      return record({ hit: false, shards: 1, pity: a.demonPity });
    }
    if (!missing.length) { a.demonPity = 0; grant(save, { demonShard: 20 }); return record({ hit: true, duplicate: true, shards: 20, pity: 0 }); }
    let id;
    if (a.demonPity >= 201) id = missing[0];
    else {
      const slot = Math.min(5, Math.floor(r() * 6)); id = `demon-${slot}`;
      if (save.artifacts.pieces[id]) { a.demonPity = 0; grant(save, { demonShard: 20 }); return record({ hit: true, duplicate: true, id, name: LIVE.ARTIFACTS[id].name, shards: 20, pity: 0 }); }
    }
    save.artifacts.pieces[id] = true; a.demonPity = 0;
    return record({ hit: true, id, name: LIVE.ARTIFACTS[id].name, pity: 0 });
  }
  function exchangeMerchant(save, id, opts) {
    ensureSave(save, opts); const now = nowOf(opts);
    if (!activityOpen(save, 'merchant', now)) return { ok: false, reason: '奇遇商人未开放' };
    const ex = LIVE.MERCHANT_EXCHANGES.find((e) => e.id === id); if (!ex) return { ok: false, reason: '未知兑换' };
    const used = save.activities.exchanges[id] || 0;
    if (used >= ex.limit) return { ok: false, reason: '本窗兑换次数已用完，返场不会重置' };
    if (save.activities.materials.activity < ex.cost) return { ok: false, reason: '活动材料不足' };
    save.activities.materials.activity -= ex.cost; save.activities.exchanges[id] = used + 1;
    if (ex.give) grant(save, ex.give);
    let item = null;
    if (ex.chest) {
      item = L.makeItem(save.level, { quality: 4, cls: save.cls });
      const added = L.addItem(save, item);
      if (!added.ok) {
        save.activities.materials.activity += ex.cost;
        save.activities.exchanges[id] = used;
        return { ok: false, reason: `${added.reason}，材料已退回` };
      }
    }
    return { ok: true, item };
  }
  function exchangeDemon(save, slot) {
    const id = `demon-${integer(slot, -1, -1, 5)}`;
    if (!LIVE.ARTIFACTS[id]) return { ok: false, reason: '部位无效' };
    if (save.artifacts.pieces[id]) return { ok: false, reason: '该部位已拥有' };
    if (save.activities.materials.demonShard < 80) return { ok: false, reason: '需要 80 魔神铸片' };
    save.activities.materials.demonShard -= 80; save.artifacts.pieces[id] = true;
    return { ok: true, id, pity: save.activities.demonPity };
  }
  function repairArtifact(save, kind) {
    if (kind === 'sword') {
      if (!save.story.stoneSwordPulled || !save.artifacts.sword.pulled) return { ok: false, reason: '须由主线获得资格并亲手拔剑，付费与随机不能绕过' };
      if (save.artifacts.sword.repaired) return { ok: false, reason: '灭世剑已修复' };
      if (save.activities.materials.swordDust < 120) return { ok: false, reason: '需要 120 剑尘' };
      save.activities.materials.swordDust -= 120; save.artifacts.sword.repaired = true; return { ok: true };
    }
    if (kind === 'armor') {
      if (save.artifacts.savior.repaired) return { ok: false, reason: '救世甲已修复' };
      if (save.activities.materials.armorPlate < 120) return { ok: false, reason: '需要 120 甲片' };
      save.activities.materials.armorPlate -= 120; save.artifacts.savior.repaired = true; save.artifacts.savior.charges = 3; save.artifacts.savior.anchorAt = 0; return { ok: true };
    }
    return { ok: false, reason: '未知神器' };
  }
  function pullStoneSword(save) {
    if (!save.story.stoneSwordEligible) return { ok: false, reason: '石剑拒绝：须完成第五章并拒绝居民供能' };
    if (save.story.stoneSwordPulled) return { ok: false, reason: '石中剑只能拔取一次' };
    save.story.stoneSwordPulled = true; save.artifacts.sword.pulled = true;
    return { ok: true, sealed: true };
  }
  function rechargeSavior(save, now) {
    if (!save.artifacts || !save.artifacts.savior) return 0;
    const s = save.artifacts.savior;
    if (s.charges >= 3) { s.charges = 3; s.anchorAt = 0; return 0; }
    if (!s.anchorAt) { s.anchorAt = now; return 0; }
    const count = Math.floor((now - s.anchorAt) / 60000);
    if (count <= 0) return 0;
    const gained = Math.min(3 - s.charges, count); s.charges += gained;
    if (s.charges >= 3) s.anchorAt = 0; else s.anchorAt += count * 60000;
    return gained;
  }
  function trySaviorRevive(save, now) {
    rechargeSavior(save, now); const s = save.artifacts.savior;
    if (!s.repaired && !(save.story.chapter === 7 && s.charges > 0)) return { ok: false };
    if (s.charges <= 0) return { ok: false };
    s.charges -= 1; if (!s.anchorAt) s.anchorAt = now;
    recordSaviorRevive(save);
    return { ok: true, charges: s.charges, invuln: 2.5 };
  }
  function productById(id) { return LIVE.PRODUCTS.find((p) => p.id === id); }
  function createOrder(save, productId, opts) {
    ensureSave(save, opts); const now = nowOf(opts); const product = productById(productId);
    if (!product) return { ok: false, reason: '商品不存在' };
    const pending = save.orders.find((o) => o.productId === productId && o.status === 'pending');
    if (pending) return { ok: true, order: pending, reused: true };
    if (product.actions) {
      const activity = currentProductActivity(now);
      if (!activity) return { ok: false, reason: '当前没有可购买的活动礼包' };
      if ((save.activities.packs[`${activity}:${productId}`] || 0) >= 1) return { ok: false, reason: '该活动礼包每窗限购 1 次' };
    }
    const id = opts && opts.orderId ? String(opts.orderId) : `local-${now.toString(36)}-${Math.floor(randomOf(opts)() * 1e9).toString(36)}`;
    const order = {
      orderId: id, productId, originalCents: product.originalCents, voucherUsed: 0, simulatedCents: product.originalCents,
      status: 'pending', applied: false, createdAt: now, month: monthKey(now), activity: product.actions ? currentProductActivity(now) : ''
    };
    save.orders.push(order); if (save.orders.length > 120) save.orders.shift();
    return { ok: true, order };
  }
  function currentProductActivity(now) { const list = activeActivities(now); return list.length === 1 ? list[0].id : (list.length ? list[0].id : ''); }
  function confirmOrder(save, orderId, opts) {
    ensureSave(save, opts); const now = nowOf(opts); const order = save.orders.find((o) => o.orderId === orderId);
    if (!order) return { ok: false, reason: '订单不存在' };
    if (order.status === 'completed' && order.applied) return { ok: true, order, receipt: receipt(order), duplicate: true };
    if (order.status === 'cancelled') return { ok: false, reason: '订单已取消' };
    const product = productById(order.productId); if (!product) return { ok: false, reason: '商品已失效' };
    if (product.membership && save.membership.expiresAt >= now + 90 * DAY) return { ok: false, reason: '会员预存已达 90 天上限' };
    if (product.actions && (save.activities.packs[`${order.activity}:${product.id}`] || 0) >= 1) return { ok: false, reason: '该窗礼包已购买' };
    if (!save.firstChargeAt && order.originalCents >= 600 && save.bag.length >= DATA.BAG_SIZE && save.bag.every((it) => it.locked)) {
      return { ok: false, reason: '首充传说武器需要 1 个可回收的背包空位；本次未扣券、未发货' };
    }
    const voucherUsed = Math.min(save.voucherCents, order.originalCents);
    // 以下在同一次同步事务内完成，调用方只在成功后做一次完整存档写入。
    save.voucherCents -= voucherUsed;
    order.voucherUsed = voucherUsed; order.simulatedCents = order.originalCents - voucherUsed;
    save.diamonds += product.diamonds || 0;
    if (product.actions) {
      save.activities.paid[order.activity] += product.actions;
      save.activities.materials.activity += product.materials || 0;
      save.activities.packs[`${order.activity}:${product.id}`] = 1;
    }
    if (product.membership) {
      const base = Math.max(now, save.membership.expiresAt || 0);
      save.membership.expiresAt = Math.min(now + 90 * DAY, base + 30 * DAY);
    }
    if (!save.firstChargeAt && order.originalCents >= 600) {
      save.firstChargeAt = now; grant(save, { gems: 120, gold: 100000, stone: 30, page: 20, pill: 2 });
      const weapon = L.makeItem(save.level, { slot: 'weapon', quality: 4, cls: save.cls });
      L.addItem(save, weapon); order.firstChargeWeapon = weapon.name;
    }
    order.status = 'completed'; order.applied = true; order.completedAt = now;
    return { ok: true, order, receipt: receipt(order) };
  }
  function receipt(o) { return `${o.orderId} · 已完成 · 代金券 ${(o.voucherUsed / 100).toFixed(2)} 元 · 本地模拟 ${(o.simulatedCents / 100).toFixed(2)} 元`; }
  function cancelOrder(save, orderId) {
    const order = save.orders.find((o) => o.orderId === orderId);
    if (!order) return { ok: false, reason: '订单不存在' };
    if (order.status === 'completed') return { ok: false, reason: '已完成订单不能取消' };
    if (order.status === 'pending') order.status = 'cancelled';
    return { ok: true, order };
  }
  function claimMembership(save, opts) {
    const now = nowOf(opts); const m = save.membership; const day = dayKey(now);
    if (m.expiresAt <= now) return { ok: false, reason: '会员已过期或未开通' };
    if (m.lastClaim === day) return { ok: false, reason: '今日已领取，不补领错过的日期' };
    m.lastClaim = day; grant(save, { diamonds: 15, gems: 10, stone: 2, page: 1 });
    return { ok: true };
  }
  function bossWindow(now, which) {
    const d = new Date(now); const y = d.getFullYear(); const m = d.getMonth(); const day = d.getDate();
    const hm = which || (d.getHours() < 16 || (d.getHours() === 16 && d.getMinutes() < 30) ? '1130' : '1630');
    const h = hm === '1130' ? 11 : 16; const startAt = localTime(y, m, day, h, 30); const endAt = localTime(y, m, day, h + 1, 0);
    return { eventId: `${compactDay(now)}-${hm}`, startAt, endAt };
  }
  function tickWorldBoss(save, opts) {
    ensureSave(save, opts); const now = nowOf(opts); const wb = save.worldBoss; const settled = [];
    for (const id of Object.keys(wb.events)) {
      const e = wb.events[id];
      if (e.status !== 'settled' && (e.status === 'defeated' || now >= e.endAt)) { settleWorldBoss(save, id, { now }); settled.push(id); }
    }
    let current = null; let upcoming = null;
    for (const hm of ['1130', '1630']) {
      const w = bossWindow(now, hm);
      let e = wb.events[w.eventId];
      if (now < w.startAt) {
        if (!e && !upcoming) { e = Object.assign(w, { status: 'scheduled', hp: 5000000, maxHp: 5000000, participants: {} }); wb.events[w.eventId] = e; }
        if (e && e.status === 'scheduled' && !upcoming) upcoming = e;
        continue;
      }
      if (now < w.endAt) {
        e = e || Object.assign(w, { status: 'active', hp: 5000000, maxHp: 5000000, participants: {} });
        if (e.status === 'scheduled' || e.status === 'expired') e.status = 'active';
        wb.events[w.eventId] = e; current = e; break;
      }
    }
    return { current, upcoming, settled };
  }
  function recordWorldBossDamage(save, participant, damage, opts) {
    const tick = tickWorldBoss(save, opts); const now = nowOf(opts); const e = tick.current;
    if (!e || e.status !== 'active' || now < e.startAt || now >= e.endAt) return { ok: false, reason: '世界 Boss 不在开放时间' };
    const amount = integer(damage, 0, 0, 1e12); if (!amount) return { ok: false, reason: '伤害无效' };
    const id = String(participant.id || participant.participantId || 'player');
    const p = e.participants[id] || { damage: 0, firstAt: now, name: String(participant.name || id).slice(0, 20) };
    p.damage += amount; e.participants[id] = p; e.hp = Math.max(0, e.hp - amount);
    save.activities.task.worldBoss = Math.max(1, save.activities.task.worldBoss || 0); taskEvent(save, 'worldBoss', 1);
    if (e.hp <= 0) e.status = 'defeated';
    return { ok: true, event: e, damage: p.damage };
  }
  function rankWorldBoss(event) {
    return Object.keys(event.participants || {}).map((id) => Object.assign({ participantId: id }, event.participants[id]))
      .filter((p) => p.damage > 0).sort((a, b) => b.damage - a.damage || a.firstAt - b.firstAt || a.participantId.localeCompare(b.participantId));
  }
  function settleWorldBoss(save, eventId, opts) {
    const e = save.worldBoss.events[eventId]; if (!e) return { ok: false, reason: '事件不存在' };
    if (e.status === 'settled') return { ok: true, duplicate: true, ranking: rankWorldBoss(e) };
    const ranking = rankWorldBoss(e); const now = nowOf(opts); const pid = save.slotId || 'player';
    const index = ranking.findIndex((p) => p.participantId === pid); const rewards = [];
    if (!save.worldBoss.receipts[eventId] && index >= 0) {
      let give;
      if (index === 0) give = { voucherCents: 600, gems: 300 };
      else if (index <= 2) give = { gems: 200 };
      else if (index <= 9) give = { gems: 100 };
      else give = { gems: 30 };
      grant(save, give); rewards.push(give); save.worldBoss.receipts[eventId] = true;
    }
    e.status = 'settled'; e.settledAt = now;
    return { ok: true, ranking, rewards, participated: index >= 0 };
  }
  function updateAI(save, opts) {
    ensureSave(save, opts); const now = nowOf(opts); const ai = save.ai; const elapsed = Math.max(0, now - (ai.lastAt || now)); const hours = elapsed / HOUR;
    const jp = save.reborn * 100 + save.level; const pp = L.computeStats(save).power;
    for (let i = 0; i < 12; i += 1) {
      const a = ai.actors[i]; a.journey += hours * (0.35 + 0.03 * (i % 8));
      a.journey = Math.max(a.journey, Math.min(1000, jp * (0.85 + 0.02 * (i % 6)) + 4));
      const next = Math.round(pp * (0.85 + 0.02 * (i % 6)) * Math.pow(a.journey / Math.max(1, jp), 0.65));
      a.power = Math.max(a.power, next);
    }
    const whale = ai.actors[12]; const maxNormal = Math.max(pp, ...ai.actors.slice(0, 12).map((a) => a.power));
    whale.power = Math.max(whale.power + 25 * hours, Math.ceil(1.15 * (maxNormal + 1)));
    whale.journey = Math.max(whale.journey, Math.min(1000, jp + 10)); ai.lastAt = now;
    return ai.actors;
  }
  /** 侠客职业：旧存档按固定 id 映射，保证人设永不漂移。 */
  function aiClassOf(actor) {
    const cls = actor && actor.cls;
    if (DATA.CLASS_IDS.includes(cls)) return cls;
    return (actor && LIVE.AI_CLASS_ASSIGN[actor.id]) || 'warrior';
  }

  /** 战力差分级：挑战前就能看出对手分量。 */
  function aiDifficulty(power, playerPower) {
    const ratio = (Number(power) || 1) / Math.max(1, Number(playerPower) || 1);
    if (ratio < 0.72) return { id: 'easy', name: '切磋', color: '#58d68d' };
    if (ratio < 1.05) return { id: 'even', name: '势均力敌', color: '#ffd166' };
    if (ratio < 1.45) return { id: 'hard', name: '强敌', color: '#ff8a5c' };
    return { id: 'extreme', name: '碾压', color: '#ff4d6a' };
  }

  /**
   * 由 AI 自身战力与职业生成实战档案。
   * 属性以玩家面板为基准做软性缩放，战力比是主因，职业技能决定打法差异，
   * 因此排行榜上的战力与实战强度一致，同时不会出现一击秒杀的碾压局。
   */
  function aiCombatProfile(save, actor, opts) {
    ensureSave(save, opts);
    if (!actor) return null;
    const cls = aiClassOf(actor);
    const c = DATA.CLASSES[cls];
    const style = LIVE.AI_COMBAT_STYLE[cls] || LIVE.AI_COMBAT_STYLE.warrior;
    const traitId = LIVE.AI_TRAITS[actor.trait] ? actor.trait : 'tactical';
    const trait = LIVE.AI_TRAITS[traitId];
    const power = Math.max(1, Math.round(Number(actor.power) || 1));
    const playerStats = L.computeStats(save);
    const playerPower = Math.max(1, playerStats.power || 1);
    const raw = power / playerPower;
    const ratio = clamp(raw, 0.5, 1.85);
    const journey = Math.max(0, Math.floor(Number(actor.journey) || 0));
    const reborn = clamp(Math.floor(journey / 100), 0, DATA.MAX_REBORN);
    const level = clamp(journey % 100 || 1, 1, DATA.MAX_LEVEL);
    const stats = {
      hp: Math.max(120, Math.round(playerStats.hp * Math.pow(ratio, 0.92) * style.hpMul)),
      mp: Math.max(60, Math.round(playerStats.mp * 0.9 * style.hpMul)),
      atk: Math.max(6, Math.round(playerStats.atk * Math.pow(ratio, 1.05) * style.atkMul * Math.pow(trait.aggression, 0.2))),
      def: Math.max(2, Math.round(playerStats.def * Math.pow(ratio, 0.88) * style.defMul)),
      crit: clamp(Math.round((playerStats.crit || 5) + reborn * 0.8 + (traitId === 'berserk' ? 4 : 0)), 0, 65),
      critDmg: clamp(Math.round(150 + reborn * 2), 150, 260),
      hit: clamp(Math.round(3 + reborn), 0, 40),
      dodge: clamp(Math.round(3 + reborn * 0.6 + (cls === 'mage' ? 3 : 0)), 0, 45),
      dmgRed: clamp(Math.round((playerStats.dmgRed || 0) * 0.6 + (cls === 'warrior' ? 3 : 0)), 0, 45)
    };
    const skills = style.skills.slice();
    const skillNames = skills.map((id) => {
      const sk = DATA.ENEMY_SKILLS[id];
      return sk && sk.skillRef ? L.skillName(sk.skillRef, reborn) : (sk ? sk.name : id);
    });
    return {
      id: actor.id, name: actor.name, whale: Boolean(actor.whale),
      cls, clsName: c.name, glyph: c.glyph, color: c.accent || c.color,
      rankTitle: L.classRank(cls, reborn).title,
      reborn, level, journey, power, playerPower,
      ratio: Math.round(raw * 100) / 100, difficulty: aiDifficulty(power, playerPower),
      trait: traitId, traitName: trait.name, styleName: style.name,
      range: style.range, speed: style.speed,
      kite: clamp(style.kite * trait.kite, 0, 1.2),
      aggression: trait.aggression, guardAt: trait.guardAt, skillBias: trait.skillBias,
      stats, hp: stats.hp, skills, skillNames
    };
  }

  /** 一场 AI 切磋的战绩结算：胜负、连胜、积分与最近二十场记录。 */
  function aiArenaResult(save, win, opts) {
    ensureSave(save, opts);
    const a = save.aiArena;
    const won = Boolean(win);
    const delta = won ? 12 : -8;
    if (won) { a.wins += 1; a.streak += 1; a.best = Math.max(a.best, a.streak); }
    else { a.losses += 1; a.streak = 0; }
    a.rating = clamp(a.rating + delta, 0, 1e9);
    const actor = (opts && opts.actor) || {};
    a.history.push({
      win: won, name: String(actor.name || '侠客').slice(0, 12),
      cls: String(actor.clsName || '').slice(0, 16), at: nowOf(opts)
    });
    a.history = a.history.slice(-20);
    return { ok: true, win: won, delta, rating: a.rating, streak: a.streak, best: a.best, wins: a.wins, losses: a.losses };
  }

  function aiRankings(save, kind, opts) {
    updateAI(save, opts); const list = save.ai.actors.map((a) => {
      const cls = aiClassOf(a);
      const reborn = Math.floor(a.journey / 100);
      return {
        id: a.id, name: a.name, journey: a.journey, power: Math.round(a.power), whale: Boolean(a.whale),
        cls, clsName: DATA.CLASSES[cls].name, glyph: DATA.CLASSES[cls].glyph,
        rankTitle: L.classRank(cls, reborn).title, traitName: LIVE.AI_TRAITS[a.trait] ? LIVE.AI_TRAITS[a.trait].name : '稳健',
        reborn, level: Math.max(1, Math.floor(a.journey % 100))
      };
    });
    list.push({
      id: save.slotId || 'player', name: save.name, journey: save.reborn * 100 + save.level,
      power: L.computeStats(save).power, player: true, reborn: save.reborn, level: save.level,
      cls: save.cls, clsName: DATA.CLASSES[save.cls].name, glyph: DATA.CLASSES[save.cls].glyph,
      rankTitle: L.classRank(save.cls, save.reborn).title, traitName: '本人'
    });
    return list.sort((a, b) => kind === 'level' ? (b.journey - a.journey || a.id.localeCompare(b.id)) : (b.power - a.power || a.id.localeCompare(b.id)));
  }
  function talkAI(save, id, category, opts) {
    ensureSave(save, opts); const now = nowOf(opts); const actor = save.ai.actors.find((a) => a.id === id);
    if (!actor) return { ok: false, reason: '本地模拟侠客不存在' };
    if (now - save.ai.globalDialogueAt < 90000) return { ok: false, reason: '全局对话冷却 90 秒' };
    if (now - (actor.dialogues.lastAt || 0) < 600000) return { ok: false, reason: '该侠客对话冷却 10 分钟' };
    const list = LIVE.AI_DIALOGUES[category] || LIVE.AI_DIALOGUES.map; const index = Math.floor(randomOf(opts)() * list.length) % list.length;
    actor.dialogues.lastAt = now; save.ai.globalDialogueAt = now;
    return { ok: true, text: list[index], simulated: true, actor: actor.name };
  }
  function encounterAI(save, opts) {
    ensureSave(save, opts); const now = nowOf(opts);
    if (now < save.ai.nextEncounterAt) return { ok: false, reason: '偶遇冷却 20 分钟' };
    if (randomOf(opts)() >= 0.18) return { ok: false, reason: '本次未偶遇' };
    const i = Math.floor(randomOf(opts)() * 12) % 12; save.ai.nextEncounterAt = now + 1200000;
    return { ok: true, actor: save.ai.actors[i], attackRatio: 0.15, noRewards: true };
  }

  /* ───────────── 世界聊天 ───────────── */
  const CHAT_KINDS = ['system', 'player', 'ai', 'rival', 'notice'];
  function pushChat(save, entry, opts) {
    // 聊天是高频写入：只保证结构存在，绝不触发月度重置等存档副作用。
    if (!save) return null;
    const now = nowOf(opts);
    const kind = CHAT_KINDS.includes(entry && entry.kind) ? entry.kind : 'system';
    const text = String(entry && entry.text || '').trim().slice(0, 140);
    if (!text) return null;
    const msg = {
      kind,
      name: String(entry && entry.name || (kind === 'system' ? '系统' : '旅人')).slice(0, 12),
      text, at: integer(entry && entry.at || now, 0, 0, Number.MAX_SAFE_INTEGER)
    };
    if (!save.chat) save.chat = { messages: [], nextAt: 0 };
    save.chat.messages = (save.chat.messages || []).concat([msg]).slice(-60);
    return msg;
  }
  function chatMessages(save) {
    if (!save || !save.chat) return [];
    return (save.chat.messages || []).slice();
  }
  function tickChat(save, opts) {
    ensureSave(save, opts); const now = nowOf(opts); const r = randomOf(opts);
    if (now < (save.chat.nextAt || 0)) return { ok: false, reason: '聊天冷却中' };
    updateAI(save, opts);
    const actors = save.ai.actors;
    const actor = actors[Math.floor(r() * actors.length) % actors.length];
    const lines = LIVE.WORLD_LINES;
    const text = lines[Math.floor(r() * lines.length) % lines.length];
    save.chat.nextAt = now + 18000 + Math.floor(r() * 16000);
    const entry = pushChat(save, { kind: 'ai', name: actor.name, text }, opts);
    return { ok: true, entry, actor };
  }
  function sendChat(save, text, opts) {
    ensureSave(save, opts);
    const clean = String(text == null ? '' : text).trim().slice(0, 80);
    if (!clean) return { ok: false, reason: '请输入聊天内容' };
    const mine = pushChat(save, { kind: 'player', name: String(save.name || '我').slice(0, 12), text: clean }, opts);
    const entries = [mine];
    const r = randomOf(opts);
    if (r() < 0.65) {
      const actors = save.ai.actors;
      const actor = actors[Math.floor(r() * actors.length) % actors.length];
      const replies = LIVE.AI_REPLIES;
      entries.push(pushChat(save, { kind: 'ai', name: actor.name, text: replies[Math.floor(r() * replies.length) % replies.length] }, opts));
    }
    const sideEvents = sideQuestEvent(save, 'chat', 1, opts);
    const eggs = checkEggs(save, 'chat', opts);
    return { ok: true, entries, sideEvents, eggs };
  }

  /* ───────────── 钻石时装 ───────────── */
  function fashionById(id) { return LIVE.FASHIONS.find((f) => f.id === id) || null; }
  /** 同时穿戴的时装数（按 id 去重）：彩蛋与三件套都以“穿在身上”为准。 */
  function fashionEquippedCount(save) {
    if (!save || !save.fashion || !save.fashion.equipped) return 0;
    return new Set(Object.values(save.fashion.equipped).filter(Boolean)).size;
  }
  function buyFashion(save, id, opts) {
    ensureSave(save, opts);
    const f = fashionById(id);
    if (!f) return { ok: false, reason: '这件时装不存在' };
    if (save.fashion.owned[f.id]) return { ok: false, reason: '已经拥有这件时装' };
    if ((save.diamonds || 0) < f.price) return { ok: false, reason: `钻石不足，需要 ${f.price} 钻石` };
    save.diamonds -= f.price;
    save.fashion.owned[f.id] = true;
    save.fashion.equipped[f.slot] = f.id;
    pushChat(save, { kind: 'notice', name: '系统', text: `${save.name || '你'} 购入了「${f.name}」，角色形象已更新。` }, opts);
    const ownedCount = Object.keys(save.fashion.owned).length;
    const sideEvents = sideQuestEvent(save, 'fashion', ownedCount, opts);
    const eggs = fashionEquippedCount(save) >= 3 ? checkEggs(save, 'fashion3', opts) : [];
    return { ok: true, fashion: f, cost: f.price, sideEvents, eggs };
  }
  function toggleFashion(save, id, opts) {
    ensureSave(save, opts);
    const f = fashionById(id);
    if (!f || !save.fashion.owned[f.id]) return { ok: false, reason: '尚未拥有这件时装' };
    const wasOn = save.fashion.equipped[f.slot] === f.id;
    save.fashion.equipped[f.slot] = wasOn ? null : f.id;
    const eggs = fashionEquippedCount(save) >= 3 ? checkEggs(save, 'fashion3', opts) : [];
    return { ok: true, fashion: f, equipped: !wasOn, eggs };
  }
  function fashionStats(save) {
    const total = {};
    if (!save || !save.fashion || !save.fashion.equipped) return total;
    const counts = {};
    for (const id of Object.keys(save.fashion.equipped)) {
      const f = fashionById(save.fashion.equipped[id]);
      if (!f) continue;
      for (const key of Object.keys(f.stats || {})) total[key] = (total[key] || 0) + f.stats[key];
      if (f.set) counts[f.set] = (counts[f.set] || 0) + 1;
    }
    for (const set of Object.keys(counts)) {
      const cfg = LIVE.FASHION_SETS && LIVE.FASHION_SETS[set];
      if (cfg && counts[set] >= cfg.need) {
        for (const key of Object.keys(cfg.bonus || {})) total[key] = (total[key] || 0) + cfg.bonus[key];
      }
    }
    return total;
  }

  /** 三件套图鉴状态：已穿戴件数与是否满足加成。 */
  function fashionSetStatus(save) {
    ensureSave(save);
    const counts = {};
    for (const id of Object.keys(save.fashion.equipped || {})) {
      const f = fashionById(save.fashion.equipped[id]);
      if (f && f.set) counts[f.set] = (counts[f.set] || 0) + 1;
    }
    return Object.keys(LIVE.FASHION_SETS || {}).map((key) => {
      const cfg = LIVE.FASHION_SETS[key];
      return Object.assign({}, cfg, { id: key, count: Math.min(cfg.need, counts[key] || 0), active: (counts[key] || 0) >= cfg.need });
    });
  }

  /** 敌对 AI 挑战：进入野外时按冷却生成，会主动攻击并携带一件可掉落装备。 */
  function rivalEncounter(save, opts) {
    ensureSave(save, opts); const now = nowOf(opts); const r = randomOf(opts);
    if (now < (save.ai.nextRivalAt || 0)) return { ok: false, reason: '挑战冷却中' };
    if (r() >= 0.45) { save.ai.nextRivalAt = now + 90000; return { ok: false, reason: '本次未遇到挑战者' }; }
    updateAI(save, opts);
    const i = Math.floor(r() * 12) % 12;
    const actor = save.ai.actors[i];
    save.ai.nextRivalAt = now + 420000;
    return { ok: true, actor, gearSlot: null };
  }
  function rollPet(save, rank, opts) {
    const r = randomOf(opts); const chance = rank === 'boss' ? 0.03 : rank === 'elite' ? 0.005 : 0.0008;
    save.pets.dry += 1; let drop = save.pets.dry >= 600 || r() < chance;
    if (!drop) return { drop: false, dry: save.pets.dry };
    const missing = LIVE.PETS.filter((p) => !save.pets.owned[p.id]);
    let pet;
    if (save.pets.dry >= 600) pet = missing[0];
    else pet = LIVE.PETS[Math.floor(r() * LIVE.PETS.length) % LIVE.PETS.length];
    save.pets.dry = 0;
    if (!pet) { save.pets.food += 10; return { drop: true, duplicate: true, food: 10 }; }
    if (save.pets.owned[pet.id]) { save.pets.food += 10; return { drop: true, duplicate: true, pet: pet.id, food: 10 }; }
    save.pets.owned[pet.id] = { level: 1 }; return { drop: true, pet: pet.id, name: pet.name, mountUnlocked: true };
  }
  function feedPet(save, id) {
    const pet = save.pets.owned[id]; if (!pet) return { ok: false, reason: '尚未拥有该灵宠' };
    if (pet.level >= 5) return { ok: false, reason: '灵宠已满 5 级' };
    const cost = pet.level * 5; if (save.pets.food < cost) return { ok: false, reason: `需要 ${cost} 灵食` };
    save.pets.food -= cost; pet.level += 1; return { ok: true, level: pet.level, speed: mountSpeed(save) };
  }
  function mountSpeed(save) {
    let best = 1;
    for (const p of LIVE.PETS) if (save.pets.owned[p.id]) best = Math.max(best, 1.1 + 0.02 * (save.pets.owned[p.id].level - 1));
    return Math.min(1.45, Math.round(best * 100) / 100);
  }
  function buyHome(save, id) {
    const home = LIVE.HOMES.find((h) => h.id === id); if (!home) return { ok: false, reason: '住宅不存在' };
    if (save.housing.owned[id]) return { ok: false, reason: '已拥有该住宅' };
    if ((save[home.currency] || 0) < home.price) return { ok: false, reason: `${home.currency === 'gold' ? '金币' : '元宝'}不足` };
    save[home.currency] -= home.price; save.housing.owned[id] = true; return { ok: true, home };
  }
  function decorById(id) { return LIVE.HOME_DECOR.find((d) => d.id === id) || null; }
  function buyHomeDecor(save, id) {
    const d = decorById(id); if (!d) return { ok: false, reason: '装饰不存在' };
    if (save.housing.decor.owned[id]) return { ok: false, reason: '已拥有该装饰' };
    const cur = save[d.currency] || 0;
    if (cur < d.price) return { ok: false, reason: `${d.currency === 'gold' ? '金币' : d.currency === 'gems' ? '元宝' : '钻石'}不足，需要 ${d.price}` };
    save[d.currency] -= d.price; save.housing.decor.owned[id] = true;
    // 装饰购买后不自动摆放：玩家可在任意已拥有住宅的自由展位摆放。
    return { ok: true, decor: d };
  }
  /** 摆放装饰：每个住宅每类展位只有一件，重复摆放会替换原有装饰（原装饰仍在藏品里）。 */
  function placeHomeDecor(save, homeId, decorId) {
    const home = LIVE.HOMES.find((h) => h.id === homeId); if (!home || !save.housing.owned[homeId]) return { ok: false, reason: '住宅未拥有' };
    const d = decorById(decorId); if (!d) return { ok: false, reason: '装饰不存在' };
    if (!save.housing.decor.owned[decorId]) return { ok: false, reason: '尚未购买该装饰' };
    const slot = d.icon;
    if (!HOME_DECOR_SLOTS.includes(slot)) return { ok: false, reason: '装饰类型无效' };
    const prev = save.housing.decor.placed[homeId][slot];
    save.housing.decor.placed[homeId][slot] = decorId;
    return { ok: true, slot, replaced: prev || null };
  }
  function removeHomeDecor(save, homeId, slot) {
    if (!HOME_DECOR_SLOTS.includes(slot)) return { ok: false, reason: '展位无效' };
    const prev = save.housing.decor.placed[homeId][slot];
    if (!prev) return { ok: false, reason: '该展位为空' };
    delete save.housing.decor.placed[homeId][slot];
    return { ok: true, decorId: prev };
  }
  /** 当前住宅已摆放装饰的合计加成。 */
  function homeDecorBonus(save, homeId) {
    const bonus = { hpRegen: 0, mpRegen: 0, goldFind: 0, expGain: 0 };
    const placed = save.housing.decor.placed[homeId] || {};
    for (const id of Object.values(placed)) {
      const d = decorById(id); if (!d) continue;
      for (const k of Object.keys(bonus)) bonus[k] += (d.bonus && d.bonus[k]) || 0;
    }
    return bonus;
  }
  function homeDecorStatus(save, homeId) {
    const placed = save.housing.decor.placed[homeId] || {};
    return {
      owned: LIVE.HOME_DECOR.map((d) => Object.assign({}, d, { owned: Boolean(save.housing.decor.owned[d.id]), placedIn: LIVE.HOMES.filter((h) => save.housing.decor.placed[h.id] && save.housing.decor.placed[h.id][d.icon] === d.id).map((h) => h.id) })),
      placed: Object.assign({}, placed),
      bonus: homeDecorBonus(save, homeId)
    };
  }
  function enterHome(save, id, door) {
    if (!save.housing.owned[id]) return { ok: false, reason: '请先购买住宅' };
    save.housing.current = id; save.housing.returnDoor = door || null; storyAction(save, 'enterHome'); return { ok: true };
  }
  function leaveHome(save) { const door = save.housing.returnDoor; save.housing.current = null; save.housing.returnDoor = null; return { ok: true, door }; }
  function restHome(save, opts) {
    const now = nowOf(opts); if (!save.housing.current) return { ok: false, reason: '请先进入住宅' };
    if (now - save.housing.lastRestAt < 600000) return { ok: false, reason: '床铺休息冷却 10 分钟', remaining: 600000 - (now - save.housing.lastRestAt) };
    save.housing.lastRestAt = now;
    const bonus = homeDecorBonus(save, save.housing.current);
    const gold = Math.round(500 + bonus.goldFind * 260);
    if (gold > 0) earnGold(save, gold);
    return { ok: true, full: true, gold, bonus };
  }
  function syncDisplayLocks(save) {
    const refs = new Set();
    for (const home of LIVE.HOMES) {
      for (const kind of ['racks', 'displays']) {
        for (const ref of Object.values(save.housing[kind][home.id] || {})) if (ref && ref.type === 'item') refs.add(ref.id);
      }
    }
    for (const item of save.bag.concat(DATA.SLOT_IDS.map((id) => save.equip[id]).filter(Boolean))) {
      if (refs.has(item.id)) {
        if (!item.displayLocked) item.displayWasLocked = Boolean(item.locked);
        item.displayLocked = true; item.locked = true;
      } else if (item.displayLocked) {
        item.locked = Boolean(item.displayWasLocked); item.displayLocked = false; item.displayWasLocked = false;
      }
    }
  }
  function placeDisplay(save, kind, homeId, index, type, refId) {
    const home = LIVE.HOMES.find((h) => h.id === homeId); if (!home || !save.housing.owned[homeId]) return { ok: false, reason: '住宅未拥有' };
    const cap = kind === 'racks' ? home.racks : home.displays; if (index < 0 || index >= cap) return { ok: false, reason: '展位不存在' };
    if (type === 'artifact' && !save.artifacts.pieces[refId]) return { ok: false, reason: '神器未拥有' };
    let item = null;
    if (type === 'item') {
      item = save.bag.find((it) => it.id === refId) || DATA.SLOT_IDS.map((s) => save.equip[s]).find((it) => it && it.id === refId);
      if (!item) return { ok: false, reason: '装备不存在' };
    }
    if (!['artifact', 'item'].includes(type)) return { ok: false, reason: '展示类型无效' };
    if ((kind === 'racks' && type !== 'item') || (kind === 'displays' && type !== 'artifact')) return { ok: false, reason: kind === 'racks' ? '装备架只展示装备引用' : '神器展台只展示已拥有神器' };
    save.housing[kind][homeId][index] = { type, id: refId };
    syncDisplayLocks(save);
    return { ok: true, referenceOnly: true };
  }
  function removeDisplay(save, kind, homeId, index) { delete save.housing[kind][homeId][index]; syncDisplayLocks(save); return { ok: true }; }
  function buyGun(save) {
    if (!save.gun.unlocked && !save.story.completed['8']) return { ok: false, reason: '完成第八章后发现暗巷枪商' };
    if (save.gun.owned) return { ok: false, reason: '已拥有燧星铳' };
    if (save.gold < 36000) return { ok: false, reason: '需要 36000 金币' };
    save.gold -= 36000; save.gun.owned = true;
    const gun = L.makeItem(save.level, { slot: 'weapon', quality: 4, cls: save.cls });
    gun.name = '燧星铳'; gun.gun = true; gun.range = 320; gun.projectileSpeed = 720; gun.radius = 6; gun.damagePower = 1.25;
    const res = L.addItem(save, gun); if (!res.ok) { save.gold += 36000; save.gun.owned = false; return { ok: false, reason: res.reason }; }
    const sideEvents = sideQuestEvent(save, 'buyGun', 1, { now: Date.now() });
    const eggs = checkEggs(save, 'buyGun', { now: Date.now() });
    return { ok: true, item: gun, sideEvents, eggs };
  }
  function currentChapter(save) {
    const chapter = integer(save && save.story && save.story.chapter, 1, 1, LIVE.STORY_CHAPTERS.length + 1);
    if (chapter > LIVE.STORY_CHAPTERS.length) return null;
    return LIVE.STORY_CHAPTERS[chapter - 1] || null;
  }
  function storyAction(save, action) {
    if (action === 'enterAlley') {
      // 发现暗巷枪商即解锁购买权与采购额度，玩家才能在第八章内完成 30 次燧星铳击杀。
      // 章节完成仍保留八转奖励；重复触发只补一次额度，避免循环刷金币。
      const already = Boolean(save.story.actions.enterAlley);
      save.story.actions.enterAlley = true;
      save.gun.unlocked = true;
      if (!already) grant(save, { gold: 36000 });
      return { ok: true, chapter: 8, action, unlockedGun: true, grantGold: already ? 0 : 36000 };
    }
    const ch = currentChapter(save); if (!ch) return { ok: false, reason: '主线已完成' };
    if (!(ch.actions || []).includes(action)) return { ok: false, reason: '当前章节没有该行动' };
    if (action === 'saviorRevive') return { ok: false, reason: '必须在战斗中由救世甲真实复活' };
    save.story.actions[action] = true;
    return { ok: true, chapter: ch.id, action };
  }
  function recordSaviorRevive(save) {
    const ch = currentChapter(save); if (ch && ch.id === 7) save.story.actions.saviorRevive = true;
  }
  function storyStatus(save) {
    const ch = currentChapter(save); if (!ch) return { complete: true };
    const kills = {};
    for (const key of Object.keys(ch.kills || {})) kills[key] = { value: save.story.kills[key] || 0, target: ch.kills[key], done: (save.story.kills[key] || 0) >= ch.kills[key] };
    const actions = {};
    for (const key of ch.actions || []) actions[key] = Boolean(save.story.actions[key]);
    const rebornDone = save.reborn >= (ch.reborn || 0);
    const done = Object.values(kills).every((v) => v.done) && Object.values(actions).every(Boolean) && rebornDone;
    return { chapter: ch, kills, actions, rebornDone, done, complete: false };
  }
  function completeStory(save) {
    const ch = currentChapter(save); if (!ch) return { ok: false, reason: '主线已全部完成' };
    const key = String(ch.id); if (save.story.completed[key]) return { ok: false, reason: '章节奖励已发放' };
    const status = storyStatus(save); if (!status.done) return { ok: false, reason: '章节目标尚未全部完成', status };
    save.story.completed[key] = true;
    if (ch.artifact) save.artifacts.pieces[ch.artifact] = true;
    for (const id of ch.artifacts || []) save.artifacts.pieces[id] = true;
    for (const id of ch.fashions || []) {
      const piece = LIVE.FASHIONS.find((f) => f.id === id);
      if (piece) { save.fashion.owned[id] = true; save.fashion.equipped[piece.slot] = id; }
    }
    if (ch.grant) grant(save, ch.grant);
    if (ch.grantTitle) save.title = ch.grantTitle;
    if (ch.id === 5) save.story.stoneSwordEligible = true;
    if (ch.id === 6) { save.housing.owned.apartment = true; save.artifacts.savior.charges = 3; save.artifacts.savior.anchorAt = 0; }
    // 第八章的购买权与 36000 采购额度在「发现暗巷」行动时发放，
    // 否则玩家无法在本章完成 30 次燧星铳击杀（循环依赖）。此处只保留八转权限。
    if (ch.id === 8) { save.gun.unlocked = true; }
    if (ch.id === 10) { save.title = 'covenant'; save.stats.storyDone = 1; taskEvent(save, 'story', 1); }
    if (ch.id === 18) { save.title = 'hope'; save.stats.storyDone = 2; }
    // 三周目：第 19 章读到清单、第 21 章留下“可是”墙，各自解锁对应彩蛋；
    // 第 26 章写下自己的回答，storyDone 升到 3 并换发「众声的回答」。
    if (ch.id === 19) checkEggs(save, 'echoList', { now: Date.now() });
    if (ch.id === 21) checkEggs(save, 'maybeWall', { now: Date.now() });
    if (ch.id === 26) {
      save.title = 'echo';
      save.stats.storyDone = 3;
    }
    shrineEvent(save, 'story', { now: Date.now() });
    save.story.chapter = Math.min(LIVE.STORY_CHAPTERS.length + 1, ch.id + 1);
    return { ok: true, chapter: ch.id, artifact: ch.artifact || null, artifacts: ch.artifacts || [], fashions: ch.fashions || [], next: currentChapter(save) };
  }
  /**
   * 满转后的超越境界：十转只代表轮回圆满，真正的长期目标是继续把神魔的力量还给凡人。
   * 主线十章完成即可开启；魔神铸片不足时允许用钻石支付同一境界的替代成本。
   */
  function ascendStatus(save) {
    ensureSave(save);
    const rank = save.ascend.rank;
    const next = LIVE.ASCENSION_RANKS[rank] || null;
    const unlocked = (save.reborn || 0) >= DATA.MAX_REBORN
      && (save.level || 0) >= DATA.MAX_LEVEL
      && Boolean(save.story.completed['10']);
    let reason = '';
    if (!unlocked) {
      if ((save.reborn || 0) < DATA.MAX_REBORN) reason = `需要 ${DATA.MAX_REBORN} 转`;
      else if ((save.level || 0) < DATA.MAX_LEVEL) reason = `需要 ${DATA.MAX_LEVEL} 级`;
      else reason = '需要先完成主线第 10 章';
    } else if (!next) reason = '超越境界已修满';
    const shards = save.activities.materials.demonShard || 0;
    const materialOk = Boolean(next)
      && (save.gold || 0) >= next.gold
      && (save.mats.stone || 0) >= next.stone
      && (save.mats.page || 0) >= next.page
      && (shards >= next.shard || (save.diamonds || 0) >= next.diamonds);
    return {
      unlocked, complete: !next, rank, max: LIVE.ASCENSION_RANKS.length, next, reason, materialOk,
      shards, canPayShard: Boolean(next) && shards >= next.shard,
      canPayDiamond: Boolean(next) && (save.diamonds || 0) >= next.diamonds
    };
  }

  function doAscend(save, opts) {
    const st = ascendStatus(save);
    if (!st.unlocked) return { ok: false, reason: st.reason };
    if (!st.next) return { ok: false, reason: st.reason || '超越境界已修满' };
    const n = st.next;
    if ((save.gold || 0) < n.gold) return { ok: false, reason: `需要 ${L.fmt(n.gold)} 金币` };
    if ((save.mats.stone || 0) < n.stone) return { ok: false, reason: `需要 ${n.stone} 强化石` };
    if ((save.mats.page || 0) < n.page) return { ok: false, reason: `需要 ${n.page} 技能残页` };
    const shards = save.activities.materials.demonShard || 0;
    const pay = opts && opts.pay === 'diamonds' ? 'diamonds' : (shards >= n.shard ? 'shard' : 'diamonds');
    if (pay === 'shard' && shards < n.shard) return { ok: false, reason: `需要 ${n.shard} 魔神铸片，或 ${L.fmt(n.diamonds)} 钻石` };
    if (pay === 'diamonds' && (save.diamonds || 0) < n.diamonds) return { ok: false, reason: `需要 ${L.fmt(n.diamonds)} 钻石` };
    save.gold -= n.gold;
    save.mats.stone -= n.stone;
    save.mats.page -= n.page;
    if (pay === 'shard') save.activities.materials.demonShard -= n.shard;
    else save.diamonds -= n.diamonds;
    save.ascend.rank = n.rank;
    save.ascend.claimed[String(n.rank)] = true;
    return { ok: true, rank: n.rank, config: n, paid: pay, next: ascendStatus(save).next };
  }

  function onKill(save, info, opts) {
    ensureSave(save, opts); const rank = info.rank || 'normal'; const tpl = info.tpl || ''; const out = { pets: null, story: false, sideEvents: [], eggs: [] };
    if (rank === 'normal') {
      save.newcomer.killCounter += 1; if (save.newcomer.killCounter % 20 === 0) save.newcomer.footprints += 1;
      save.activities.task.kills = (save.activities.task.kills || 0) + 1;
      out.sideEvents.push(...sideQuestEvent(save, 'kill', 1, opts));
    }
    if (rank === 'boss') {
      save.activities.task.bosses = (save.activities.task.bosses || 0) + 1;
      save.newcomer.bossScore += 1;
      for (const score of [3, 6, 9]) if (save.newcomer.bossScore >= score && !save.newcomer.bossClaims[score]) { save.newcomer.bossClaims[score] = true; save.newcomer.tickets += 1; }
      if (!info.event && !info.siege) taskEvent(save, 'boss', 1);
      out.sideEvents.push(...sideQuestEvent(save, 'boss', 1, opts));
    }
    if (info.gun) { save.gun.kills += 1; taskEvent(save, 'gun', 1); out.sideEvents.push(...sideQuestEvent(save, 'gunKill', 1, opts)); }
    if (info.rivalWhale) out.eggs.push(...checkEggs(save, 'whaleDefeat', opts));
    if (info.rival) {
      save.rivalWins = (save.rivalWins || 0) + 1;
      if (save.rivalWins >= 3) out.eggs.push(...checkEggs(save, 'rival3', opts));
    }
    const ch = currentChapter(save);
    if (ch && ch.kills) {
      let key = null;
      if (ch.kills[tpl] != null) key = tpl;
      else if (ch.id === 8 && info.gun && ch.kills.gunKills != null) key = 'gunKills';
      else if (rank === 'normal') key = ({ 1: 'normal', 2: 'defense', 3: 'drone', 4: 'statue', 7: 'breaker', 11: 'normal' })[ch.id] || null;
      if (key && ch.kills[key] != null && save.story.kills[key] < ch.kills[key]) { save.story.kills[key] += 1; out.story = true; }
    }
    if (!info.event && !info.siege && ['normal', 'elite', 'boss'].includes(rank)) {
      out.pets = rollPet(save, rank, opts);
      const drop = LIVE.GEMS_SHRINE.killDrops[rank] || 0;
      if (drop) { grant(save, { gems: drop }); out.gems = (out.gems || 0) + drop; }
      shrineEvent(save, rank === 'normal' ? 'kill' : rank, opts);
    }
    return out;
  }
  function taskEvent(save, type, amount) {
    if (!save.rebornTasks || !save.rebornProgress) return;
    const next = Math.min(10, (save.reborn || 0) + 1); const task = LIVE.REBORN_TASKS[next - 1];
    if (!task || task.type !== type || save.rebornTasks[String(next)]) return;
    save.rebornProgress[String(next)] = (save.rebornProgress[String(next)] || 0) + (amount || 1);
    if (save.rebornProgress[String(next)] >= task.target) save.rebornTasks[String(next)] = true;
  }
  function rebornTask(save) {
    const next = Math.min(10, (save.reborn || 0) + 1); const task = LIVE.REBORN_TASKS[next - 1];
    if (!task) return null;
    return Object.assign({}, task, { value: Math.min(task.target, save.rebornProgress && save.rebornProgress[String(next)] || 0), done: Boolean(save.rebornTasks && save.rebornTasks[String(next)]) });
  }
  /** 轮回主线状态。目标直接取当前转生的真实条件，不再依赖可能已过期的活动任务。 */
  function rebornStoryStatus(save) {
    ensureSave(save);
    const current = save.reborn || 0;
    const final = LIVE.REBORN_STORY[LIVE.REBORN_STORY.length - 1];
    if (current >= DATA.MAX_REBORN || !LIVE.REBORN_STORY[current]) {
      return { complete: true, reborn: DATA.MAX_REBORN, step: final, objectives: [], done: false, claimed: Boolean(save.rebornStory && save.rebornStory[String(DATA.MAX_REBORN)]) };
    }
    const reborn = current + 1;
    const step = LIVE.REBORN_STORY[reborn - 1];
    const cost = L.rebornCost(current);
    const objectives = [
      { key: 'level', label: `达到 ${DATA.MAX_LEVEL} 级`, value: Math.min(save.level || 0, DATA.MAX_LEVEL), target: DATA.MAX_LEVEL, done: (save.level || 0) >= DATA.MAX_LEVEL },
      { key: 'pill', label: '备齐转生丹', value: Math.min(save.mats.pill || 0, cost.pill), target: cost.pill, done: (save.mats.pill || 0) >= cost.pill },
      { key: 'gold', label: '备齐转生金币', value: Math.min(save.gold || 0, cost.gold), target: cost.gold, done: (save.gold || 0) >= cost.gold }
    ];
    return { complete: false, reborn, step, objectives, done: objectives.every((o) => o.done), claimed: Boolean(save.rebornStory && save.rebornStory[String(reborn)]) };
  }
  /** 完成一次轮回主线并发放章节奖励；必须由实际转生触发，重复调用不会重复发奖。 */
  function completeRebornStory(save, rebornNo) {
    ensureSave(save);
    const n = integer(rebornNo, save.reborn || 0, 1, DATA.MAX_REBORN);
    if ((save.reborn || 0) < n) return { ok: false, reason: '尚未完成该次转生' };
    const step = LIVE.REBORN_STORY[n - 1];
    if (!step) return { ok: false, reason: '轮回主线已全部完成' };
    if (save.rebornStory[String(n)]) return { ok: false, reason: '轮回章节奖励已领取' };
    save.rebornStory[String(n)] = true;
    const reward = { gems: 20 * n, gold: 5000 * n, stone: 2 * n };
    grant(save, reward);
    return { ok: true, reborn: n, step, reward };
  }
  function swordExecute(save, target, opts) {
    if (!save.artifacts.sword.repaired) return { ok: false, reason: '未修复' };
    const now = nowOf(opts); const uid = String(target.uid || target.id || ''); const rank = target.rank || (target.st && target.st.rank) || 'normal';
    const boss = Boolean(target.isBoss || target.st && target.st.boss || rank === 'boss'); const ratio = target.hp / target.maxHp;
    if (target.worldBoss || target.event || target.siege || target.trial || (boss && target.activity)) return { ok: false, immune: true };
    const threshold = boss ? 0.08 : 0.16; const chance = boss ? 0.2 : 0.9;
    if (ratio > threshold) return { ok: false, reason: '生命阈值未满足' };
    if ((save.artifacts.sword.locks[uid] || 0) > now) return { ok: false, locked: true };
    if (randomOf(opts)() < chance) return { ok: true, execute: true };
    save.artifacts.sword.locks[uid] = now + (boss ? 5000 : 1000);
    return { ok: false, failed: true };
  }
  function canSwordClear(save, now) { return save.artifacts.sword.repaired && now >= save.artifacts.sword.clearReadyAt; }
  function markSwordClear(save, now) { save.artifacts.sword.clearReadyAt = now + 180000; }
  return Object.freeze({
    dayKey, monthKey, defaults, normalizeInto, ensureSave, grant, earnGold, vaultOf, vaultGoldAmount, claimGoldVault, exchangeGold, claimOnlineGold, aiMapPositions,
    shrineOf, shrineGemsAmount, claimFreeGems, claimOnlineGems, exchangeGems, shrineEvent, claimActiveGems, claimMilestoneGems, shrineStatus,
    dailyLogin, claimNewcomerTask, drawNewcomer, buyNewcomerTickets, onMapUnlocked,
    ensureMonth, activeActivities, activityOpen, claimMonthTask, buyActivityAction, dailyActionCount, activityActionAvailable, activityAction, exchangeMerchant, exchangeDemon,
    repairArtifact, pullStoneSword, rechargeSavior, trySaviorRevive,
    createOrder, confirmOrder, cancelOrder, claimMembership, productById,
    bossWindow, tickWorldBoss, recordWorldBossDamage, rankWorldBoss, settleWorldBoss,
    updateAI, aiClassOf, aiDifficulty, aiCombatProfile, aiArenaResult,
    aiRankings, talkAI, encounterAI, rivalEncounter,
    pushChat, chatMessages, tickChat, sendChat,
    fashionById, buyFashion, toggleFashion, fashionStats, fashionSetStatus,
    sideQuestEvent, sideQuestStatus, triggerEgg, checkEggs, eggStatus,
    rollPet, feedPet, mountSpeed,
    buyHome, decorById, buyHomeDecor, placeHomeDecor, removeHomeDecor, homeDecorBonus, homeDecorStatus,
    enterHome, leaveHome, restHome, placeDisplay, removeDisplay, buyGun,
    currentChapter, storyAction, recordSaviorRevive, storyStatus, completeStory, onKill,
    ascendStatus, doAscend,
    taskEvent, rebornTask, rebornStoryStatus, completeRebornStory, swordExecute, canSwordClear, markSwordClear
  });
}));
