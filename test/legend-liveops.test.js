'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const DATA = require('../renderer/legend/js/data.js');
const L = require('../renderer/legend/js/logic.js');
const LIVE = require('../renderer/legend/js/liveops-data.js');
const LO = require('../renderer/legend/js/liveops.js');
const Store = require('../renderer/legend/js/liveops-store.js');

const ts = (y, m, d, h = 12, min = 0) => new Date(y, m - 1, d, h, min, 0, 0).getTime();
const hero = (now = ts(2026, 1, 2)) => {
  const s = L.newSave('测试者', 'warrior');
  s.slotId = 'player';
  LO.ensureSave(s, { now });
  LO.dailyLogin(s, { now });
  return s;
};
const memStorage = () => {
  const map = new Map();
  return { getItem: (k) => map.has(k) ? map.get(k) : null, setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k), map };
};

test('v2 技能：30 级归一化不按等级裁剪，职业升级 cap 为 10/20/30/30/30', () => {
  assert.equal(DATA.SAVE_VERSION, 2);
  assert.equal(DATA.MAX_SKILL_LEVEL, 30);
  for (const cls of DATA.CLASS_IDS) {
    const raw = L.newSave('技能', cls);
    raw.level = 1;
    DATA.CLASSES[cls].skills.forEach((id, i) => { raw.skills[id] = 27 + i; });
    const fixed = L.normalizeSave(raw);
    DATA.CLASSES[cls].skills.forEach((id, i) => assert.equal(fixed.skills[id], 27 + i));
    for (let i = 0; i < 4; i += 1) {
      const s = hero(); s.cls = cls; s.level = 100; s.gold = 1e12; s.mats.page = 1e6;
      const id = DATA.CLASSES[cls].skills[i]; s.skills[id] = DATA.SKILL_CAPS[i];
      assert.equal(L.upgradeSkill(s, id).ok, false, `${cls} ${id} cap`);
    }
  }
});

test('转生由轮回主线驱动，旧特殊任务不再卡住，读档绝不清技能', () => {
  const s = hero();
  for (const id of DATA.CLASSES.warrior.skills) s.skills[id] = id === 'w-slash' ? 10 : id === 'w-whirl' ? 20 : 30;
  const before = { ...s.skills };
  s.rebornTasks = {}; s.rebornProgress = {};
  const start = LO.rebornStoryStatus(s);
  assert.equal(start.complete, false);
  assert.equal(start.reborn, 1);
  assert.equal(start.step.title, LIVE.REBORN_STORY[0].title);
  assert.equal(start.objectives.some((o) => o.key === 'level' && !o.done), true);
  assert.equal(L.canReborn(s).ok, false);
  s.level = 100; s.mats.pill = 99; s.gold = 1e9;
  const check = L.canReborn(s);
  assert.equal(check.ok, true);
  assert.equal(check.taskRequired, undefined);
  assert.equal(LO.rebornStoryStatus(s).done, true);
  assert.equal(L.doReborn(s).ok, true);
  assert.equal(s.level, 1);
  const claimed = LO.completeRebornStory(s, 1);
  assert.equal(claimed.ok, true);
  assert.equal(claimed.step.title, LIVE.REBORN_STORY[0].title);
  assert.equal(s.rebornStory['1'], true);
  assert.equal(LO.completeRebornStory(s, 1).ok, false, '轮回主线奖励不可重复领取');
  assert.equal(LO.rebornStoryStatus(s).reborn, 2);
  assert.deepEqual(s.skills, before);
  assert.deepEqual(L.normalizeSave(JSON.parse(JSON.stringify(s))).skills, before);
});

test('轮回主线覆盖十转，旧特殊任务未完成也不阻挡转生', () => {
  const s = hero();
  s.rebornTasks = {}; s.rebornProgress = {};
  for (let n = 1; n <= DATA.MAX_REBORN; n += 1) {
    const cost = L.rebornCost(s.reborn);
    s.level = DATA.MAX_LEVEL; s.mats.pill = cost.pill; s.gold = cost.gold;
    const status = LO.rebornStoryStatus(s);
    assert.equal(status.reborn, n);
    assert.equal(status.step.reborn, n);
    assert.equal(status.done, true);
    assert.equal(L.doReborn(s).ok, true, `第 ${n} 转应可完成`);
    assert.equal(LO.completeRebornStory(s, n).ok, true);
    assert.equal(s.rebornStory[String(n)], true);
  }
  assert.equal(s.reborn, DATA.MAX_REBORN);
  assert.equal(LO.rebornStoryStatus(s).complete, true);
  assert.equal(L.canReborn(s).ok, false);
});

test('v1 无损迁移：v2 回读后保留旧 key，三区服十二槽隔离且不覆盖占用槽', () => {
  const storage = memStorage(); let now = ts(2026, 2, 1);
  const old = L.newSave('旧角色', 'mage'); old.level = 73; old.gold = 456789;
  old.skills['m-thunder'] = 23;
  storage.setItem(LIVE.LEGACY_KEY, JSON.stringify(old));
  const store = Store.createStore(storage, () => now);
  const loaded = store.load();
  assert.equal(store.wasMigrated(), true);
  assert.equal(loaded.level, 73); assert.equal(loaded.gold, 456789); assert.equal(loaded.skills['m-thunder'], 23);
  assert.ok(storage.getItem(LIVE.SAVE_KEY)); assert.ok(storage.getItem(LIVE.LEGACY_KEY));
  assert.equal(store.createHero('不可覆盖', 'warrior', 0, 0).ok, false);
  const second = store.createHero('二区角色', 'taoist', 1, 2);
  assert.equal(second.ok, true);
  second.save.gems = 999; store.writeActive(second.save);
  assert.equal(store.select(0, 0).save.gems, old.gems);
  assert.equal(store.select(1, 2).save.gems, 999);
  const reloaded = Store.createStore(storage, () => now); reloaded.load();
  assert.equal(reloaded.profile().servers.length, 3);
  assert.equal(reloaded.profile().servers[1].slots[2].name, '二区角色');
});

test('删除角色需要名字、七天等待、可撤销与到期再次确认', () => {
  const storage = memStorage(); let now = ts(2026, 1, 1);
  const store = Store.createStore(storage, () => now);
  store.createHero('删除目标', 'warrior', 0, 0);
  assert.equal(store.requestDelete('错误').ok, false);
  assert.equal(store.requestDelete('删除目标').ok, true);
  assert.equal(store.finalizeDelete('删除目标').ok, false);
  assert.equal(store.undoDelete().ok, true);
  store.requestDelete('删除目标'); now += Store.DELETE_WAIT;
  assert.equal(store.finalizeDelete('错误').ok, false);
  assert.equal(store.finalizeDelete('删除目标').ok, true);
  assert.equal(store.activeSave(), null);
});

test('订单连点共用 pending、确认幂等、全额代金券仍激活首充', () => {
  const s = hero(); s.voucherCents = 600;
  const a = LO.createOrder(s, 'recharge6', { now: ts(2026, 1, 2), orderId: 'same-order' });
  const b = LO.createOrder(s, 'recharge6', { now: ts(2026, 1, 2), orderId: 'other' });
  assert.equal(a.order.orderId, b.order.orderId);
  const first = LO.confirmOrder(s, 'same-order', { now: ts(2026, 1, 2) });
  assert.equal(first.ok, true); assert.equal(first.order.voucherUsed, 600); assert.equal(first.order.simulatedCents, 0);
  assert.equal(s.diamonds, 60); assert.equal(s.voucherCents, 0); assert.equal(s.gems, 130, '含首日登录 10 元宝与首充 120 元宝');
  assert.equal(s.gold, 200 + 2000 + 100000); assert.equal(s.mats.stone, 2 + 3 + 30); assert.equal(s.mats.page, 20); assert.equal(s.mats.pill, 2);
  assert.ok(s.bag.some((it) => it.slot === 'weapon' && it.quality === 4));
  const snapshot = JSON.stringify(s);
  const again = LO.confirmOrder(s, 'same-order', { now: ts(2026, 1, 2) });
  assert.equal(again.duplicate, true); assert.equal(JSON.stringify(s), snapshot);
  const restored = L.normalizeSave(JSON.parse(snapshot));
  const pending = LO.createOrder(restored, 'recharge30', { now: ts(2026, 1, 2), orderId: 'restart-pending' });
  const raw = JSON.stringify(restored); const reboot = L.normalizeSave(JSON.parse(raw));
  assert.equal(LO.confirmOrder(reboot, 'restart-pending', { now: ts(2026, 1, 2) }).ok, true);
  assert.equal(LO.confirmOrder(reboot, 'restart-pending', { now: ts(2026, 1, 2) }).duplicate, true);
  assert.equal(reboot.diamonds, 60 + 330);
  assert.equal(LO.cancelOrder(reboot, pending.order.orderId).ok, false, '完成单不能取消');
});

test('取消订单不扣券，活动礼包每窗限购且发真实次数与材料', () => {
  const now = ts(2026, 1, 3); const s = hero(now); s.voucherCents = 300;
  LO.createOrder(s, 'pack6', { now, orderId: 'pack-order' });
  assert.equal(LO.cancelOrder(s, 'pack-order').ok, true); assert.equal(s.voucherCents, 300); assert.equal(s.diamonds, 0);
  const again = LO.createOrder(s, 'pack6', { now, orderId: 'pack-order-2' });
  assert.equal(LO.confirmOrder(s, again.order.orderId, { now }).ok, true);
  assert.equal(s.diamonds, 60); assert.equal(s.activities.paid.merchant, 3);
  assert.equal(LO.createOrder(s, 'pack6', { now }).ok, false);
});

test('会员续期从 max(now,expires) 加 30 天、预存封顶 90 天、每日礼不补领', () => {
  let now = ts(2026, 1, 1); const s = hero(now);
  const buy = (id) => { LO.createOrder(s, 'member30', { now, orderId: id }); return LO.confirmOrder(s, id, { now }); };
  assert.equal(buy('m1').ok, true);
  const first = s.membership.expiresAt; assert.equal(first, now + 30 * 86400000);
  now += 10 * 86400000; assert.equal(buy('m2').ok, true); assert.equal(s.membership.expiresAt, first + 30 * 86400000);
  assert.equal(buy('m3').ok, true); assert.equal(s.membership.expiresAt, first + 60 * 86400000);
  now += 10 * 86400000; assert.equal(buy('m4').ok, true); assert.equal(s.membership.expiresAt, now + 90 * 86400000);
  assert.equal(buy('m5').ok, false);
  s.diamonds = 0; s.gems = 0;
  assert.equal(LO.claimMembership(s, { now }).ok, true); assert.equal(s.diamonds, 15); assert.equal(s.gems, 10);
  assert.equal(LO.claimMembership(s, { now }).ok, false);
  now += 86400000; assert.equal(LO.claimMembership(s, { now }).ok, true);
});

test('七日按累计自然登录日，非连续不永失；第七天发 600 代金券与巡航', () => {
  const s = L.newSave('七日', 'warrior'); LO.ensureSave(s, { now: ts(2026, 1, 1) });
  const days = [1, 3, 7, 12, 18, 25, 31];
  for (const d of days) LO.dailyLogin(s, { now: ts(2026, 1, d) });
  assert.equal(s.newcomer.loginDays.length, 7); assert.equal(s.voucherCents, 600); assert.equal(s.newcomer.cruise, true);
  assert.equal(s.newcomer.tickets >= 7, true);
  const after = s.voucherCents; LO.dailyLogin(s, { now: ts(2026, 2, 2) }); assert.equal(s.voucherCents, after);
});

test('七日 24 抽保底星轨灵驹、足迹兑换与 Boss 积分票防重', () => {
  const now = ts(2026, 1, 1); const s = hero(now); s.newcomer.tickets = 0;
  for (let i = 0; i < 23; i += 1) { s.newcomer.tickets += 1; assert.equal(LO.drawNewcomer(s, { now, random: () => 0.99 }).ok, true); }
  assert.equal(s.pets.owned['star-foal'], undefined);
  s.newcomer.tickets += 1; const guaranteed = LO.drawNewcomer(s, { now, random: () => 0.99 });
  assert.equal(guaranteed.pet, 'star-foal'); assert.equal(s.pets.owned['star-foal'].level, 1);
  s.newcomer.footprints = 10; s.newcomer.tickets = 0; assert.equal(LO.drawNewcomer(s, { now, random: () => 0.99 }).ok, true); assert.equal(s.newcomer.footprints, 0);
  for (let i = 0; i < 9; i += 1) LO.onKill(s, { rank: 'boss', tpl: 'wolfking', event: true }, { now, random: () => 0.99 });
  assert.equal(s.newcomer.tickets, 3);
});

test('跨月保留神器材料魔神保底和付费次数，重置免费、任务、积分与限购', () => {
  const jan = ts(2026, 1, 10); const s = hero(jan);
  s.artifacts.pieces['demon-0'] = true; s.activities.materials.activity = 88; s.activities.materials.demonShard = 80;
  s.activities.demonPity = 177; s.activities.paid.demon = 42; s.activities.free.demon = 9;
  s.activities.task.kills = 800; s.activities.points.sword = 300; s.activities.packs['demon:pack6'] = 1;
  assert.equal(LO.ensureMonth(s, ts(2026, 2, 1)), true);
  assert.equal(s.artifacts.pieces['demon-0'], true); assert.equal(s.activities.materials.activity, 88); assert.equal(s.activities.demonPity, 177); assert.equal(s.activities.paid.demon, 42);
  assert.equal(s.activities.free.demon, 0); assert.equal(s.activities.task.kills, 0); assert.equal(s.activities.points.sword, 0); assert.deepEqual(s.activities.packs, {});
});

test('奇遇 20% 两侧与第 7 次保底，返场不重置兑换库存', () => {
  const now = ts(2026, 1, 1); const s = hero(now); s.activities.paid.merchant = 100;
  for (let i = 0; i < 6; i += 1) assert.equal(LO.activityAction(s, 'merchant', { now, random: () => 0.2 }).found, false);
  assert.equal(LO.activityAction(s, 'merchant', { now, random: () => 0.99 }).found, true);
  assert.equal(LO.activityAction(s, 'merchant', { now: ts(2026, 2, 1), random: () => 0.199 }).found, true);
  s.activities.materials.activity = 500;
  assert.equal(LO.exchangeMerchant(s, 'stone', { now }).ok, true);
  assert.equal(LO.exchangeMerchant(s, 'stone', { now }).ok, true);
  assert.equal(LO.exchangeMerchant(s, 'stone', { now: ts(2026, 1, 30) }).ok, false);
});

test('魔神总概率严格 0.1%，201 保底未拥有，自然命中清零，重复转 20 铸片', () => {
  const now = ts(2026, 1, 8); const s = hero(now);
  s.activities.paid.demon = 500;
  let r = LO.activityAction(s, 'demon', { now, random: () => 0.001 });
  assert.equal(r.hit, false);
  assert.equal(r.shards, 1, '每次未命中都应获得魔神铸片');
  assert.equal(s.activities.materials.demonShard, 1);
  assert.equal(s.activities.demonHistory[s.activities.demonHistory.length - 1].result, 'miss');
  r = LO.activityAction(s, 'demon', { now, random: (() => { const a = [0.0009, 0.2]; let i = 0; return () => a[i++]; })() });
  assert.equal(r.hit, true); assert.equal(r.id, 'demon-1'); assert.equal(s.activities.demonPity, 0);
  s.activities.demonPity = 200;
  r = LO.activityAction(s, 'demon', { now, random: () => 0.99 }); assert.equal(r.hit, true); assert.equal(s.artifacts.pieces[r.id], true); assert.equal(r.id, 'demon-0');
  const shards = s.activities.materials.demonShard;
  r = LO.activityAction(s, 'demon', { now, random: (() => { const a = [0, 0.2]; let i = 0; return () => a[i++]; })() });
  assert.equal(r.duplicate, true); assert.equal(s.activities.materials.demonShard, shards + 20);
  s.activities.demonPity = 99; s.activities.materials.demonShard = 80;
  const missing = Object.keys(LIVE.ARTIFACTS).find((id) => id.startsWith('demon-') && !s.artifacts.pieces[id]);
  const slot = Number(missing.slice(-1)); assert.equal(LO.exchangeDemon(s, slot).ok, true); assert.equal(s.activities.demonPity, 99, '兑换不清保底');
});

test('灭世剑与救世甲 50/150/300 积分阶段奖励、120 材料确定修复', () => {
  const nowSword = ts(2026, 1, 15); const s = hero(nowSword);
  s.activities.paid.sword = 100; s.activities.paid.armor = 100;
  s.story.stoneSwordEligible = true; LO.pullStoneSword(s);
  for (let i = 0; i < 30; i += 1) LO.activityAction(s, 'sword', { now: nowSword, random: () => 0.5 });
  assert.equal(s.activities.points.sword, 300); assert.equal(s.activities.materials.swordDust, 30);
  s.activities.materials.swordDust = 120; assert.equal(LO.repairArtifact(s, 'sword').ok, true); assert.equal(s.artifacts.sword.repaired, true);
  const nowArmor = ts(2026, 1, 22);
  for (let i = 0; i < 30; i += 1) LO.activityAction(s, 'armor', { now: nowArmor, random: () => 0.5 });
  assert.equal(s.activities.materials.armorPlate, 30); s.activities.materials.armorPlate = 120;
  assert.equal(LO.repairArtifact(s, 'armor').ok, true); assert.equal(s.artifacts.savior.charges, 3);
});

test('救世甲每 60 秒恢复且保留余数，满 3 清锚点，致死立即复起扣 1', () => {
  let now = ts(2026, 1, 22); const s = hero(now); s.artifacts.savior.repaired = true; s.artifacts.savior.charges = 3;
  assert.equal(LO.trySaviorRevive(s, now).ok, true); assert.equal(s.artifacts.savior.charges, 2); assert.equal(s.artifacts.savior.anchorAt, now);
  now += 90000; assert.equal(LO.rechargeSavior(s, now), 1); assert.equal(s.artifacts.savior.charges, 3); assert.equal(s.artifacts.savior.anchorAt, 0);
  // 用独立锚点验证 90 秒只恢复一份，并把 30 秒余数留到下一轮。
  s.artifacts.savior.charges = 0; s.artifacts.savior.anchorAt = now;
  now += 90000; assert.equal(LO.rechargeSavior(s, now), 1); assert.equal(s.artifacts.savior.charges, 1); assert.equal(s.artifacts.savior.anchorAt, now - 30000);
  now += 30000; assert.equal(LO.rechargeSavior(s, now), 1); assert.equal(s.artifacts.savior.charges, 2);
  now += 120000; LO.rechargeSavior(s, now); assert.equal(s.artifacts.savior.charges, 3); assert.equal(s.artifacts.savior.anchorAt, 0);
});

test('世界 Boss 真实时间边界、同伤害排序、奖励防重与无人参战无奖励', () => {
  let now = ts(2026, 1, 2, 11, 29); const s = hero(now);
  const scheduled = LO.tickWorldBoss(s, { now });
  assert.equal(scheduled.current, null); assert.equal(scheduled.upcoming.status, 'scheduled'); assert.equal(scheduled.upcoming.eventId, '20260102-1130');
  assert.equal(LO.recordWorldBossDamage(s, { id: 'player', name: '玩家' }, 10, { now }).ok, false);
  now = ts(2026, 1, 2, 11, 30);
  LO.recordWorldBossDamage(s, { id: 'player', name: '玩家' }, 100, { now });
  LO.recordWorldBossDamage(s, { id: 'b', name: '乙' }, 100, { now: now + 1000 });
  LO.recordWorldBossDamage(s, { id: 'a', name: '甲' }, 100, { now: now + 1000 });
  const ranking = LO.rankWorldBoss(LO.tickWorldBoss(s, { now: now + 2000 }).current);
  assert.deepEqual(ranking.map((r) => r.participantId), ['player', 'a', 'b']);
  now = ts(2026, 1, 2, 12, 0); const result = LO.tickWorldBoss(s, { now });
  assert.ok(result.settled.includes('20260102-1130')); assert.equal(s.voucherCents, 600); assert.equal(s.gems, 310);
  const snapshot = JSON.stringify(s); LO.settleWorldBoss(s, '20260102-1130', { now }); assert.equal(JSON.stringify(s), snapshot);
  now = ts(2026, 1, 2, 16, 30); LO.tickWorldBoss(s, { now });
  now = ts(2026, 1, 2, 17, 0); LO.tickWorldBoss(s, { now }); assert.equal(s.worldBoss.events['20260102-1630'].status, 'settled'); assert.equal(s.gems, 310);
});

test('AI 单调成长不被回游压低，whale 永远战力榜一，对话与偶遇冷却真实', () => {
  let now = ts(2026, 1, 1); const s = hero(now); s.level = 100; s.reborn = 5;
  LO.updateAI(s, { now }); now += 10 * 3600000;
  const old = LO.updateAI(s, { now }).map((a) => a.power);
  s.level = 1; s.reborn = 0; const next = LO.updateAI(s, { now: now + 3600000 });
  next.slice(0, 12).forEach((a, i) => assert.ok(a.power >= old[i]));
  const rank = LO.aiRankings(s, 'power', { now: now + 3600000 }); assert.equal(rank[0].id, 'whale');
  assert.equal(LO.talkAI(s, 'ai-1', 'map', { now }).ok, true); assert.equal(LO.talkAI(s, 'ai-2', 'map', { now }).ok, false);
  assert.equal(LO.encounterAI(s, { now: now + 100000, random: () => 0.17 }).ok, true);
  assert.equal(LO.encounterAI(s, { now: now + 200000, random: () => 0 }).ok, false);
});

test('灵宠三档概率两侧、第 600 有效击杀必得首个未拥有，重复转 10 灵食与移速封顶', () => {
  const now = ts(2026, 1, 1); const s = hero(now);
  let r = LO.rollPet(s, 'boss', { now, random: () => 0.03 }); assert.equal(r.drop, false);
  s.pets.dry = 0; r = LO.rollPet(s, 'elite', { now, random: (() => { const a = [0.0049, 0.3]; let i = 0; return () => a[i++]; })() }); assert.equal(r.drop, true); assert.equal(r.pet, 'ember-fox');
  s.pets.dry = 599; r = LO.rollPet(s, 'normal', { now, random: () => 0.99 }); assert.equal(r.drop, true); assert.equal(r.pet, 'star-foal'); assert.equal(s.pets.dry, 0);
  r = LO.rollPet(s, 'normal', { now, random: () => 0 }); assert.equal(r.food, 10);
  s.pets.owned['star-foal'].level = 5; assert.equal(LO.mountSpeed(s), 1.18);
  for (const p of LIVE.PETS) s.pets.owned[p.id] = { level: 5 }; assert.equal(LO.mountSpeed(s), 1.18);
});

test('神器与套装真实计入 computeStats，主线部件只在指定章节发且防重', () => {
  const s = hero(); const bare = L.computeStats(s).power;
  s.artifacts.pieces['overlord-crown'] = true; assert.ok(L.computeStats(s).power > bare);
  const one = L.computeStats(s).power; s.artifacts.pieces['overlord-armor'] = true; assert.ok(L.computeStats(s).power > one);
  for (const id of Object.keys(LIVE.ARTIFACTS)) if (id.startsWith('demon-')) s.artifacts.pieces[id] = true;
  assert.ok(L.computeStats(s).power > one);
  s.artifacts.pieces = {};
  s.story.chapter = 1; s.story.actions.enterCity = true; s.story.kills.normal = 30; s.story.kills.wolfking = 1;
  assert.equal(LO.completeStory(s).ok, true); assert.equal(s.artifacts.pieces['overlord-crown'], true); assert.equal(s.story.chapter, 2);
  assert.equal(s.artifacts.pieces['overlord-armor'], undefined, '第二章不能提前发第三章神器');
});

test('石中剑资格只读主线，付费随机不可绕且只拔一次', () => {
  const s = hero(); s.diamonds = 1e6;
  assert.equal(LO.pullStoneSword(s).ok, false);
  s.story.stoneSwordEligible = true; assert.equal(LO.pullStoneSword(s).ok, true); assert.equal(LO.pullStoneSword(s).ok, false);
  assert.equal(s.diamonds, 1e6);
});

test('灭世剑斩杀阈值、失败目标锁、世界/活动/攻城/试炼免疫与 180 秒清图冷却', () => {
  let now = ts(2026, 1, 15); const s = hero(now); s.artifacts.sword.repaired = true;
  const normal = { uid: 'n', hp: 15, maxHp: 100, rank: 'normal' };
  assert.equal(LO.swordExecute(s, normal, { now, random: () => 0.89 }).execute, true);
  normal.hp = 50; assert.equal(LO.swordExecute(s, normal, { now, random: () => 0 }).ok, false);
  normal.hp = 15; assert.equal(LO.swordExecute(s, normal, { now, random: () => 0.99 }).failed, true);
  assert.equal(LO.swordExecute(s, normal, { now: now + 999, random: () => 0 }).locked, true);
  const boss = { uid: 'b', hp: 8, maxHp: 100, rank: 'boss', isBoss: true };
  assert.equal(LO.swordExecute(s, boss, { now: now + 2000, random: () => 0.19 }).execute, true);
  boss.hp = 9; assert.equal(LO.swordExecute(s, boss, { now: now + 2000, random: () => 0 }).ok, false);
  assert.equal(LO.swordExecute(s, { ...normal, worldBoss: true }, { now, random: () => 0 }).immune, true);
  assert.equal(LO.canSwordClear(s, now), true); LO.markSwordClear(s, now); assert.equal(LO.canSwordClear(s, now + 179999), false); assert.equal(LO.canSwordClear(s, now + 180000), true);
});

test('三住宅购买、进入、十分钟休息与展示引用，枪需主线资格且属性真实', () => {
  let now = ts(2026, 1, 1); const s = hero(now); s.gold = 200000; s.gems = 10000;
  for (const h of LIVE.HOMES) { assert.equal(LO.buyHome(s, h.id).ok, true); assert.equal(LO.enterHome(s, h.id, h.door).ok, true); }
  assert.equal(LO.restHome(s, { now }).ok, true); assert.equal(LO.restHome(s, { now: now + 599999 }).ok, false); assert.equal(LO.restHome(s, { now: now + 600000 }).ok, true);
  const item = s.equip.weapon; assert.equal(LO.placeDisplay(s, 'racks', 'villa', 0, 'item', item.id).ok, true); assert.equal(item.locked, true); assert.ok(s.equip.weapon === item, '展示只锁引用不销毁');
  assert.equal(LO.buyGun(s).ok, false);
  s.gun.unlocked = true; s.gold = 36000; const gun = LO.buyGun(s); assert.equal(gun.ok, true); assert.equal(gun.item.range, 320); assert.equal(gun.item.damagePower, 1.25);
  const fixed = L.normalizeSave(JSON.parse(JSON.stringify(s))); assert.equal(fixed.bag.find((it) => it.id === gun.item.id).gun, true);
});

test('首充传说武器背包不可交付时整单不扣券不发货，释放空间后原订单可恢复', () => {
  const now = ts(2026, 1, 2); const s = hero(now); s.voucherCents = 600;
  s.bag = Array.from({ length: DATA.BAG_SIZE }, () => Object.assign(L.makeItem(10, { quality: 0 }), { locked: true }));
  const created = LO.createOrder(s, 'recharge6', { now, orderId: 'full-bag-first' });
  const failed = LO.confirmOrder(s, created.order.orderId, { now });
  assert.equal(failed.ok, false); assert.equal(s.voucherCents, 600); assert.equal(s.diamonds, 0); assert.equal(s.firstChargeAt, 0);
  assert.equal(created.order.status, 'pending'); assert.equal(created.order.applied, false);
  s.bag[0].locked = false;
  const done = LO.confirmOrder(s, created.order.orderId, { now });
  assert.equal(done.ok, true); assert.equal(s.voucherCents, 0); assert.equal(s.diamonds, 60); assert.ok(s.firstChargeAt > 0);
  assert.ok(s.bag.some((it) => it.slot === 'weapon' && it.quality === 4));
});

test('奇遇传说箱交付失败回滚材料与限购，展示类型和所有展位均受约束', () => {
  const now = ts(2026, 1, 2); const s = hero(now); s.activities.materials.activity = 100;
  s.bag = Array.from({ length: DATA.BAG_SIZE }, () => Object.assign(L.makeItem(10, { quality: 0 }), { locked: true }));
  const failed = LO.exchangeMerchant(s, 'chest', { now });
  assert.equal(failed.ok, false); assert.equal(s.activities.materials.activity, 100); assert.equal(s.activities.exchanges.chest || 0, 0);
  s.gold = 100000; assert.equal(LO.buyHome(s, 'apartment').ok, true);
  s.artifacts.pieces['overlord-crown'] = true;
  assert.equal(LO.placeDisplay(s, 'racks', 'apartment', 0, 'artifact', 'overlord-crown').ok, false);
  assert.equal(LO.placeDisplay(s, 'displays', 'apartment', 0, 'item', s.equip.weapon.id).ok, false);
  for (let i = 0; i < 2; i += 1) assert.equal(LO.placeDisplay(s, 'racks', 'apartment', i, 'item', s.equip.weapon.id).ok, true);
  assert.equal(LO.placeDisplay(s, 'displays', 'apartment', 0, 'artifact', 'overlord-crown').ok, true);
  assert.equal(LO.placeDisplay(s, 'displays', 'apartment', 1, 'artifact', 'overlord-crown').ok, false, '超出公寓展台容量');
  LO.removeDisplay(s, 'racks', 'apartment', 0); assert.equal(s.equip.weapon.locked, true);
  LO.removeDisplay(s, 'racks', 'apartment', 1); assert.equal(s.equip.weapon.displayLocked, false);
});

test('发现暗巷立即解锁枪购买权限与采购额度，可在第八章内完成枪械击杀', () => {
  const s = hero(); s.story.chapter = 8; s.gold = 0;
  assert.equal(LO.storyAction(s, 'enterAlley').ok, true);
  assert.equal(s.gun.unlocked, true, '发现枪商即可购买，解除枪击杀任务的循环依赖');
  assert.equal(s.gold, 36000, '采购额度随发现发放');
  const again = LO.storyAction(s, 'enterAlley');
  assert.equal(again.ok, true); assert.equal(again.grantGold, 0); assert.equal(s.gold, 36000, '重复对话不重复发额度');
  const gun = LO.buyGun(s);
  assert.equal(gun.ok, true, '在第八章内即可买到枪');
  assert.ok(gun.sideEvents.some((e) => e.id === 'sq-alley'), '买枪推进暗巷支线');
  assert.ok(gun.eggs.some((e) => e.id === 'egg-era'), '买枪解锁时代变了彩蛋');
  assert.equal(s.gold, 72000, '支线与彩蛋各返还 36000 金币');
  s.story.kills.gunKills = 30; s.story.kills.abyssLord = 1;
  assert.equal(LO.completeStory(s).ok, true);
  assert.equal(s.story.completed['8'], true);
});

test('每日首次免费行动每活动每窗最多 7 次，返场只消耗共享次数且不刷新库存', () => {
  const s = hero(ts(2026, 1, 1));
  for (let day = 1; day <= 7; day += 1) {
    const now = ts(2026, 1, day);
    const available = LO.activityActionAvailable(s, 'merchant', { now });
    assert.equal(available.source, 'daily');
    assert.equal(LO.activityAction(s, 'merchant', { now, random: () => 0.99 }).ok, true);
  }
  assert.equal(LO.dailyActionCount(s.activities, 'merchant'), 7);
  const returning = ts(2026, 1, 29);
  assert.equal(LO.activityActionAvailable(s, 'merchant', { now: returning }).ok, false);
  s.activities.free.merchant = 1; s.activities.exchanges.stone = 2;
  assert.equal(LO.activityAction(s, 'merchant', { now: returning, random: () => 0.99 }).ok, true);
  assert.equal(s.activities.free.merchant, 0); assert.equal(LO.dailyActionCount(s.activities, 'merchant'), 7);
  assert.equal(s.activities.exchanges.stone, 2, '返场不重置兑换库存');
});

test('七日盲盒明确返回中文奖励并保留最近记录，旧存档兼容', () => {
  const s = hero(ts(2026, 2, 2));
  s.newcomer.tickets = 3;
  const first = LO.drawNewcomer(s, { now: ts(2026, 2, 2), random: () => 0.2 });
  assert.equal(first.ok, true);
  assert.ok(first.label && first.label.includes('金币'), first.label);
  assert.equal(s.newcomer.history.length, 1);
  assert.equal(s.newcomer.history[0].label, first.label);
  s.newcomer.tickets = 2;
  const second = LO.drawNewcomer(s, { now: ts(2026, 2, 2), random: () => 0.9 });
  assert.equal(second.history.length, 2);
  assert.ok(second.label.includes('灵食') || second.label.includes('元宝'));
  const old = hero(ts(2026, 2, 2));
  delete old.newcomer.history;
  LO.normalizeInto(old, old, ts(2026, 2, 2));
  assert.deepEqual(old.newcomer.history, []);
});

test('世界聊天可写入、AI 自动发言、玩家发言得到回应且读档保留', () => {
  const s = hero(ts(2026, 3, 2));
  const now = ts(2026, 3, 2);
  LO.pushChat(s, { kind: 'system', name: '系统', text: '进入地图：深渊魔域' }, { now });
  assert.equal(LO.chatMessages(s).length, 1);
  const auto = LO.tickChat(s, { now, random: () => 0.3 });
  assert.equal(auto.ok, true);
  assert.equal(auto.entry.kind, 'ai');
  assert.ok(LIVE.WORLD_LINES.includes(auto.entry.text));
  assert.equal(LO.tickChat(s, { now: now + 1000, random: () => 0.3 }).ok, false, 'AI 发言有节奏不会刷屏');
  const sent = LO.sendChat(s, '有人一起打世界 Boss 吗', { now: now + 40000, random: () => 0.2 });
  assert.equal(sent.ok, true);
  assert.equal(sent.entries[0].kind, 'player');
  assert.equal(sent.entries[1].kind, 'ai');
  assert.equal(LO.sendChat(s, '   ', { now: now + 40000 }).ok, false);
  const restored = LO.defaults(now);
  LO.normalizeInto(restored, JSON.parse(JSON.stringify(s)), now);
  assert.ok(LO.chatMessages(restored).length >= 4);
});

test('钻石时装购买真实扣钻、穿衣改变属性、可反复穿脱且读档保留', () => {
  const s = hero(ts(2026, 4, 2));
  s.diamonds = 100000;
  const before = L.computeStats(s);
  const armor = LO.buyFashion(s, 'dark-armor', { now: ts(2026, 4, 2) });
  assert.equal(armor.ok, true);
  assert.equal(s.diamonds, 70000);
  assert.equal(s.fashion.equipped.armor, 'dark-armor');
  const withArmor = L.computeStats(s);
  assert.equal(withArmor.hp - before.hp, 1800);
  assert.equal(withArmor.dmgRed - before.dmgRed, 12);
  const wings = LO.buyFashion(s, 'dark-wings', { now: ts(2026, 4, 2) });
  assert.equal(wings.ok, true);
  assert.equal(s.diamonds, 20000);
  assert.equal(L.computeStats(s).atk - before.atk, 260 + 380);
  assert.equal(LO.buyFashion(s, 'night-blade', { now: ts(2026, 4, 2) }).ok, false, '钻石不足不能购买');
  assert.equal(LO.toggleFashion(s, 'dark-wings', { now: ts(2026, 4, 2) }).equipped, false);
  assert.equal(L.computeStats(s).atk - before.atk, 260);
  assert.equal(LO.toggleFashion(s, 'dark-wings', { now: ts(2026, 4, 2) }).equipped, true);
  s.diamonds = 100000;
  assert.equal(LO.buyFashion(s, 'night-blade', { now: ts(2026, 4, 2) }).ok, true);
  const restored = hero(ts(2026, 4, 2));
  LO.normalizeInto(restored, JSON.parse(JSON.stringify(s)), ts(2026, 4, 2));
  assert.deepEqual(restored.fashion.equipped, s.fashion.equipped);
  assert.deepEqual(LO.fashionStats(restored), LO.fashionStats(s));
});

test('三件彩蛋按真实穿戴触发，旧档已穿三件也能补发，套装加成进入面板', () => {
  const now = ts(2026, 6, 8);
  const s = hero(now);
  s.diamonds = 300000;
  for (const id of ['dark-armor', 'dark-wings', 'night-blade']) {
    const r = LO.buyFashion(s, id, { now });
    assert.equal(r.ok, true, `购入 ${id}`);
  }
  assert.equal(s.eggs['egg-wardrobe'], true, '穿满三件应解锁彩蛋');
  assert.ok(LO.fashionSetStatus(s).some((set) => set.id === 'dark' && set.active), '黑暗神三件套激活');
  const darkBonus = LIVE.FASHION_SETS.dark.bonus;
  const withSet = LO.fashionStats(s);
  for (const key of Object.keys(darkBonus)) assert.ok(withSet[key] >= darkBonus[key], `${key} 应包含三件套加成`);

  // 旧存档：彩蛋上线前已经穿了三件，读档时补发而不是永远卡住。
  const legacy = JSON.parse(JSON.stringify(s));
  legacy.eggs['egg-wardrobe'] = false;
  legacy.gems = 0;
  const restored = hero(now);
  LO.normalizeInto(restored, legacy, now);
  assert.equal(restored.eggs['egg-wardrobe'], true, '旧档补发彩蛋');
  assert.ok(restored.gems >= 200, '补发彩蛋奖励');
});

test('满转后超越境界：主线十章开启，材料与钻石二选一，属性与技能倍率真实提升', () => {
  const now = ts(2026, 8, 1);
  const s = hero(now);
  s.reborn = DATA.MAX_REBORN;
  s.level = DATA.MAX_LEVEL;
  s.story.completed['10'] = true;
  s.stats.storyDone = 1;
  LO.normalizeInto(s, s, now);
  assert.equal(LO.ascendStatus(s).unlocked, true, '十转满级并通关一周目后开启');

  const locked = hero(now);
  LO.normalizeInto(locked, locked, now);
  assert.equal(LO.ascendStatus(locked).unlocked, false, '未满转不能突破');

  const beforeStats = L.computeStats(s);
  const beforeSkill = L.skillPower(DATA.CLASSES.warrior.skills[0], 30, s.reborn, 0);
  const cfg = LIVE.ASCENSION_RANKS[0];
  s.gold = cfg.gold + 1000;
  s.mats.stone = cfg.stone + 10;
  s.mats.page = cfg.page + 10;
  s.diamonds = cfg.diamonds + 500;
  const diamondsBefore = s.diamonds;
  const res = LO.doAscend(s, { pay: 'diamonds', now });
  assert.equal(res.ok, true);
  assert.equal(s.ascend.rank, 1);
  assert.equal(s.diamonds, diamondsBefore - cfg.diamonds, '无铸片时按钻石替代价扣除');
  assert.equal(s.mats.stone, 10);
  assert.equal(s.mats.page, 10);
  assert.ok(L.computeStats(s).atk > beforeStats.atk, '主属性真实提升');
  assert.ok(
    L.skillPower(DATA.CLASSES.warrior.skills[0], 30, s.reborn, s.ascend.rank) > beforeSkill,
    '技能倍率真实提升'
  );
  assert.equal(LO.ascendStatus(s).next.rank, 2);
});

test('二周目主线：18 章逻辑连贯，星神血脉 / 恶魔之翼在末段发放，终焉为首领', () => {
  assert.ok(LIVE.STORY_CHAPTERS.length >= 18);
  assert.equal(LIVE.STORY_KILL_LABELS.normal, '普通怪', '主线面板不得把统计键直接展示给玩家');
  const cycle2 = LIVE.STORY_CHAPTERS.filter((c) => c.cycle === 2);
  assert.equal(cycle2.length, 8);
  assert.deepEqual(cycle2.map((c) => c.id), Array.from({ length: 8 }, (_, i) => 11 + i));
  for (const ch of cycle2) {
    assert.ok(ch.text && ch.quote && ch.reward, `${ch.id} 章叙事与奖励必须完整`);
    assert.ok(Object.keys(ch.actions || {}).length, `${ch.id} 章必须有互动选择`);
    assert.ok(Object.keys(ch.kills || {}).length, `${ch.id} 章必须有战斗目标`);
  }
  const late = cycle2.filter((c) => c.id >= 16);
  assert.ok(late.some((c) => (c.artifacts || []).includes('star-5')), '星神血脉在末段发放');
  assert.ok(late.some((c) => (c.fashions || []).includes('demon-wings')), '恶魔之翼在末段发放');
  assert.ok(cycle2.some((c) => (c.kills || {}).nameless), '终焉之主作为最终首领');
  assert.equal(DATA.MONSTERS.nameless.name, '无名·终焉之主');
  assert.ok(DATA.TITLES.hope, '二周目称号已配置');
  assert.ok(LIVE.ARTIFACT_SET_BONUS.star && LIVE.ARTIFACT_SET_BONUS.mortal, '星神 / 凡人神器套装已配置');

  const s = hero(ts(2026, 7, 1));
  s.story.chapter = 16;
  s.story.actions.acceptBloodline = true;
  s.story.actions.claimDemonWings = true;
  s.story.kills.starWarden = 40;
  s.story.kills.demonHerald = 40;
  const before = { diamonds: s.diamonds, gems: s.gems };
  const res = LO.completeStory(s);
  assert.equal(res.ok, true);
  assert.equal(s.artifacts.pieces['star-5'], true, '星神血脉到账');
  assert.equal(s.fashion.owned['demon-wings'], true, '恶魔之翼到账');
  assert.equal(s.fashion.equipped.wings, 'demon-wings', '奖励时装立即穿戴');
  assert.ok(s.diamonds > before.diamonds && s.gems > before.gems, '奖励真实入账');
  assert.equal(s.story.chapter, 17);
});

test('敌对 AI 挑战有冷却且按概率出现', () => {
  const s = hero(ts(2026, 5, 2));
  const now = ts(2026, 5, 2);
  const first = LO.rivalEncounter(s, { now, random: () => 0.2 });
  assert.equal(first.ok, true);
  assert.ok(first.actor && first.actor.name);
  assert.equal(LO.rivalEncounter(s, { now: now + 1000, random: () => 0.2 }).ok, false, '挑战有冷却');
  assert.equal(LO.rivalEncounter(s, { now: now + 600000, random: () => 0.9 }).ok, false, '概率不中不会出现');
});

test('聚宝盆：每日免费金币、钻石批量兑换与跨天重置', () => {
  const s = hero(ts(2026, 6, 1)); s.level = 30; s.reborn = 2; s.gold = 0; s.diamonds = 600;
  const amount = LO.vaultGoldAmount(s);
  assert.ok(amount > 20000, '高等级高转免费金币更高');
  for (let i = 0; i < 3; i += 1) assert.equal(LO.claimGoldVault(s, { now: ts(2026, 6, 1) }).ok, true);
  assert.equal(s.gold, amount * 3 + 20000, '领满 3 次触发聚宝盆彩蛋额外 20000 金币');
  assert.ok(s.eggs['egg-vault'], '领满触发彩蛋');
  assert.equal(LO.claimGoldVault(s, { now: ts(2026, 6, 1) }).ok, false);
  const ex = LO.exchangeGold(s, 10, { now: ts(2026, 6, 1) });
  assert.equal(ex.ok, true); assert.equal(ex.cost, 100); assert.equal(ex.gold, 50000);
  assert.equal(s.diamonds, 530, '彩蛋额外奖励 30 钻');
  assert.equal(LO.exchangeGold(s, 1, { now: ts(2026, 6, 1) }).ok, true);
  const gv = LO.vaultOf(s, { now: ts(2026, 6, 2) });
  assert.equal(gv.claimed, 0); assert.equal(gv.exchanged, 0);
});

test('盲盒十连逐抽结算，批量购券与保底共用同一计数', () => {
  const s = hero(ts(2026, 6, 3)); s.newcomer.tickets = 0; s.newcomer.footprints = 0; s.diamonds = 500;
  const buy = LO.buyNewcomerTickets(s, 50, { now: ts(2026, 6, 3) });
  assert.equal(buy.ok, true); assert.equal(buy.cost, 500); assert.equal(s.newcomer.tickets, 50);
  const before = s.newcomer.draws;
  const ten = LO.drawNewcomer(s, { now: ts(2026, 6, 3), count: 10, random: () => 0.6 });
  assert.equal(ten.ok, true); assert.equal(ten.count, 10); assert.equal(ten.results.length, 10);
  assert.equal(ten.labels.length, 10); assert.equal(s.newcomer.draws, before + 10);
  assert.equal(s.newcomer.tickets, 40);
  assert.ok(ten.eggs.some((e) => e.id === 'egg-ten'), '十连解锁彩蛋');
  assert.equal(LO.eggStatus(s, { now: ts(2026, 6, 3) }).find((e) => e.id === 'egg-ten').unlocked, true);
  assert.equal(s.diamonds, 30, '十连彩蛋返还 30 钻');
  assert.equal(LO.buyNewcomerTickets(s, 4, { now: ts(2026, 6, 3) }).ok, false, '钻石不足不能继续买');
});

test('魔神转盘十连与批量购买行动次数统一结算保底与铸片', () => {
  const s = hero(ts(2026, 6, 8)); s.diamonds = 600;
  const buy = LO.buyActivityAction(s, 'demon', { now: ts(2026, 6, 8), count: 50 });
  assert.equal(buy.ok, true); assert.equal(buy.cost, 500); assert.equal(s.activities.paid.demon, 50);
  const ten = LO.activityAction(s, 'demon', { now: ts(2026, 6, 8), count: 10, random: () => 0.9 });
  assert.equal(ten.ok, true); assert.equal(ten.results.length, 10);
  assert.equal(s.activities.demonPity, 10);
  assert.equal(ten.shards, 10, '十连本身发放 10 铸片');
  assert.ok(s.activities.materials.demonShard >= 10, '铸片入账，支线奖励可能额外叠加');
  assert.equal(LO.buyActivityAction(s, 'demon', { now: ts(2026, 6, 8), count: 100 }).ok, false, '超出本窗上限');
});

test('支线任务按真实行为线性推进，彩蛋只解锁一次', () => {
  const s = hero(ts(2026, 6, 10)); s.level = 30;
  const kills = LO.sideQuestEvent(s, 'kill', 40, { now: ts(2026, 6, 10) });
  assert.ok(kills.some((e) => e.id === 'sq-lantern' && e.stage === 1));
  assert.equal(LO.sideQuestEvent(s, 'kill', 40, { now: ts(2026, 6, 10) }).length, 0, '已完成阶段不会重复发奖');
  const levels = LO.sideQuestEvent(s, 'level', s.level, { now: ts(2026, 6, 10) });
  assert.ok(levels.some((e) => e.id === 'sq-lantern' && e.stage === 2));
  const status = LO.sideQuestStatus(s, { now: ts(2026, 6, 10) });
  assert.equal(status.find((q) => q.id === 'sq-lantern').stages[0].done, true);
  const egg = LO.triggerEgg(s, 'egg-era', { now: ts(2026, 6, 10) });
  assert.ok(egg && egg.name); assert.equal(LO.triggerEgg(s, 'egg-era', { now: ts(2026, 6, 10) }), null);
  assert.equal(LO.eggStatus(s, { now: ts(2026, 6, 10) }).filter((e) => e.unlocked).length, 1);
});

test('本地侠客小地图位置确定性且与地图/时间窗关联', () => {
  const s = hero(ts(2026, 6, 12, 10, 0));
  const now = ts(2026, 6, 12, 10, 0, 30);
  const a = LO.aiMapPositions(s, 'village', { now });
  const b = LO.aiMapPositions(s, 'village', { now });
  assert.deepEqual(a, b, '同一时间窗位置一致');
  assert.ok(a.length >= 3 && a.length <= 13, '当前地图有若干其他玩家');
  assert.ok(a.every((p) => p.x >= 180 && p.x <= 2080 && p.y >= 160 && p.y <= 1410), '位置在地图内');
  assert.ok(LO.aiRankings(s, 'power', { now }).some((p) => p.player), '排行榜包含玩家自己');
});

test('住宅装饰可购买、摆放并产生休息加成，旧存档补齐装饰字段', () => {
  const s = hero(ts(2026, 6, 14)); s.gold = 200000; s.gems = 5000; s.diamonds = 50000;
  assert.equal(LO.buyHome(s, 'mansion').ok, true);
  assert.equal(LO.buyHomeDecor(s, 'lamp-moon').ok, true);
  assert.equal(s.gold, 200000 - 12000, '金币装饰按金币扣费');
  assert.equal(s.gems, 5000 - 1200, '云上大宅按元宝扣费');
  assert.equal(LO.buyHomeDecor(s, 'lamp-moon').ok, false, '不能重复购买');
  assert.equal(LO.placeHomeDecor(s, 'mansion', 'lamp-moon').ok, true);
  assert.equal(LO.buyHomeDecor(s, 'rug-ember').ok, true);
  assert.equal(LO.placeHomeDecor(s, 'mansion', 'rug-ember').ok, true);
  assert.equal(LO.placeHomeDecor(s, 'mansion', 'not-exist').ok, false, '未购买装饰不能摆放');
  assert.equal(s.housing.decor.placed.mansion.lamp, 'lamp-moon');
  const status = LO.homeDecorStatus(s, 'mansion');
  assert.ok(status.owned.some((d) => d.id === 'lamp-moon' && d.owned));
  assert.equal(status.bonus.hpRegen > 0, true, '摆放后产生真实加成');
  assert.equal(LO.enterHome(s, 'mansion').ok, true);
  const goldBefore = s.gold;
  const rest = LO.restHome(s, { now: ts(2026, 6, 14, 12) });
  assert.equal(rest.ok, true);
  assert.ok(rest.gold > 500, '装饰加成提高床休金币');
  assert.ok(s.gold > goldBefore, '金币真实入账');
  assert.equal(LO.removeHomeDecor(s, 'mansion', 'lamp').ok, true);
  assert.equal(LO.homeDecorBonus(s, 'mansion').hpRegen, 0, '收回后加成消失');
  const migrated = L.normalizeSave(JSON.parse(JSON.stringify(s)));
  assert.deepEqual(migrated.housing.decor.owned, s.housing.decor.owned, '装饰藏品随存档保留');
});

test('元宝祈愿池六条途径：免费/在线/兑换/活跃度/击杀掉落/里程碑', () => {
  const t = ts(2026, 9, 20);
  const s = hero(t);
  s.gems = 0; s.diamonds = 5000; s.level = 60; s.reborn = 6;
  const cfg = LIVE.GEMS_SHRINE;

  // 1) 免费祈愿：每日 3 次，随等级与转生提高
  const amount = LO.shrineGemsAmount(s);
  assert.ok(amount > 30, '高等级高转生单次祈愿高于基础值');
  assert.equal(LO.claimFreeGems(s, { now: t }).gems, amount);
  assert.equal(LO.claimFreeGems(s, { now: t }).gems, amount);
  assert.equal(LO.claimFreeGems(s, { now: t }).gems, amount);
  assert.equal(LO.claimFreeGems(s, { now: t }).ok, false, '当日第三次后不可再领');
  assert.equal(s.gems, amount * 3, '三次祈愿真实入账');

  // 2) 在线祈愿：6 次上限，随地图收益结算
  for (let i = 0; i < cfg.onlinePerDay; i += 1) assert.equal(LO.claimOnlineGems(s, { now: t }).ok, true);
  assert.equal(LO.claimOnlineGems(s, { now: t }).ok, false);

  // 3) 钻石结算：100 钻 = 200 元宝，每日 10 次，钻石不足失败
  const before = s.gems;
  const ex = LO.exchangeGems(s, 5, { now: t });
  assert.equal(ex.ok, true);
  assert.equal(ex.cost, 500);
  assert.equal(ex.gems, 1000);
  assert.equal(s.gems, before + 1000);
  assert.equal(s.diamonds, 5000 - 500);
  assert.equal(LO.exchangeGems(s, 6, { now: t }).ok, false, '超过当日 10 次上限');
  s.diamonds = 0;
  assert.equal(LO.exchangeGems(s, 1, { now: t }).ok, false, '钻石不足不发货');

  // 4) 击杀掉落 + 活跃度宝箱：击杀直接掉元宝，累积活跃度后领奖
  const gemBefore = s.gems;
  LO.onKill(s, { rank: 'normal', tpl: 'rat' }, { now: t });
  assert.equal(s.gems, gemBefore + cfg.killDrops.normal, '普通怪击杀直接掉元宝');
  for (let i = 0; i < 40; i += 1) LO.onKill(s, { rank: 'normal', tpl: 'rat' }, { now: t });
  const st = LO.shrineStatus(s, { now: t });
  assert.ok(st.active >= 30, '击杀累积活跃度');
  assert.equal(LO.claimActiveGems(s, 'a30', { now: t }).ok, true);
  assert.equal(LO.claimActiveGems(s, 'a30', { now: t }).ok, false, '同档位当日不可重复领取');
  assert.equal(LO.claimActiveGems(s, 'a240', { now: t }).ok, false, '活跃度不足不发奖');

  // 5) 境界里程碑：达标可领且永久防重，读档不重复
  assert.equal(LO.claimMilestoneGems(s, 'lv50', { now: t }).ok, true);
  assert.equal(LO.claimMilestoneGems(s, 'lv50', { now: t }).ok, false);
  assert.equal(LO.claimMilestoneGems(s, 'rb5', { now: t }).ok, true, '六转满足五转里程碑');
  assert.equal(LO.claimMilestoneGems(s, 'rb10', { now: t }).ok, false, '六转不满足十转里程碑');
  const migrated = L.normalizeSave(JSON.parse(JSON.stringify(s)));
  assert.equal(LO.claimMilestoneGems(migrated, 'lv50', { now: t }).ok, false, '里程碑领取记录随存档保留');

  // 6) 跨自然日：每日项重置，里程碑仍保留
  const next = ts(2026, 9, 21);
  const nextStatus = LO.shrineStatus(s, { now: next });
  assert.equal(nextStatus.freeRemaining, cfg.freePerDay, '次日免费次数重置');
  assert.equal(nextStatus.onlineRemaining, cfg.onlinePerDay, '次日在线次数重置');
  assert.equal(nextStatus.exchangeRemaining, cfg.exchangePerDay, '次日兑换次数重置');
  assert.equal(nextStatus.active, 0, '次日活跃度重置');
  assert.equal(nextStatus.milestones.find((m) => m.id === 'lv50').claimed, true, '里程碑跨日保留');
});

test('元宝祈愿池旧存档自动补齐字段，无字段也不会结算失败', () => {
  const raw = L.newSave('旧档', 'mage');
  const parsed = JSON.parse(JSON.stringify(raw));
  delete parsed.gemsShrine;
  const s = L.normalizeSave(parsed);
  assert.ok(s.gemsShrine, '旧存档补齐元宝祈愿池字段');
  assert.deepEqual(s.gemsShrine.activeClaims, {});
  assert.equal(LO.claimFreeGems(s, { now: ts(2026, 10, 1) }).ok, true);
  assert.equal(s.gems > 0, true);
});

test('侠客 AI 四职业固定分配，旧存档自动补齐职业与竞技战绩', () => {
  const now = ts(2026, 11, 1);
  const s = hero(now);
  const classes = new Set(s.ai.actors.map((a) => LO.aiClassOf(a)));
  assert.equal(classes.size, 4, '四职业都有 AI 代表');
  assert.equal(LO.aiClassOf(s.ai.actors[0]), 'warrior');
  assert.equal(LO.aiClassOf(s.ai.actors[3]), 'talisman');
  const raw = JSON.parse(JSON.stringify(s));
  raw.ai.actors.forEach((a) => { delete a.cls; delete a.trait; });
  delete raw.aiArena;
  const migrated = L.normalizeSave(raw);
  assert.equal(LO.aiClassOf(migrated.ai.actors[3]), 'talisman', '旧档按固定 id 恢复职业');
  assert.ok(migrated.aiArena && migrated.aiArena.rating === 1000, '旧档补齐竞技战绩');
});

test('AI 战力档案：战力越高实战属性越强，职业技能与阶位名同源', () => {
  const now = ts(2026, 11, 2);
  const s = hero(now); s.level = 60; s.reborn = 3;
  const weak = Object.assign({}, s.ai.actors[0], { power: 100, journey: 60 });
  const strong = Object.assign({}, s.ai.actors[0], { power: 100000, journey: 560 });
  const a = LO.aiCombatProfile(s, weak, { now });
  const b = LO.aiCombatProfile(s, strong, { now });
  assert.ok(b.stats.atk > a.stats.atk && b.stats.hp > a.stats.hp, '战力越高实战属性越强');
  assert.equal(b.cls, a.cls);
  assert.deepEqual(b.skills, a.skills, '同一侠客职业技能固定');
  assert.equal(b.skillNames[0], L.skillName('w-slash', b.reborn), '技能名随转生阶位进阶');
  assert.notEqual(b.rankTitle, a.rankTitle, '转生阶位体现在称号');
  assert.equal(b.difficulty.id, 'extreme', '压倒性战力识别为碾压局');
  assert.equal(LO.aiDifficulty(100, 1000).id, 'easy');
  assert.ok(LO.aiRankings(s, 'power', { now }).every((r) => r.clsName), '排行榜显示职业');
  assert.ok(LO.aiMapPositions(s, 'village', { now }).every((p) => p.clsName), '地图玩家显示职业');
});

test('竞技战绩：胜负、连胜、积分与最近记录真实结算并随存档保留', () => {
  const now = ts(2026, 11, 3);
  const s = hero(now);
  const actor = { name: '祁澜', clsName: '武者' };
  let r = LO.aiArenaResult(s, true, { now, actor });
  assert.equal(r.streak, 1); assert.equal(r.rating, 1012);
  r = LO.aiArenaResult(s, true, { now: now + 1000, actor });
  assert.equal(r.streak, 2); assert.equal(r.best, 2); assert.equal(r.rating, 1024);
  r = LO.aiArenaResult(s, false, { now: now + 2000, actor });
  assert.equal(r.streak, 0); assert.equal(r.best, 2); assert.equal(r.rating, 1016);
  assert.equal(s.aiArena.history.length, 3);
  assert.equal(s.aiArena.history[2].win, false);
  const migrated = L.normalizeSave(JSON.parse(JSON.stringify(s)));
  assert.equal(migrated.aiArena.best, 2, '战绩随存档保留');
});

test('三周目主线：19-26 章连贯，回声六器 / 回声时装 / 众声称号与彩蛋真实到账', () => {
  assert.equal(LIVE.STORY_CHAPTERS.length, 26);
  const cycle3 = LIVE.STORY_CHAPTERS.filter((c) => c.cycle === 3);
  assert.equal(cycle3.length, 8);
  assert.deepEqual(cycle3.map((c) => c.id), Array.from({ length: 8 }, (_, i) => 19 + i));
  for (const ch of cycle3) {
    assert.ok(ch.text && ch.quote && ch.reward, `${ch.id} 章叙事与奖励必须完整`);
    assert.ok(Object.keys(ch.actions || {}).length, `${ch.id} 章必须有互动选择`);
    assert.ok(Object.keys(ch.kills || {}).length, `${ch.id} 章必须有战斗目标`);
  }
  assert.ok(cycle3.some((c) => (c.artifacts || []).includes('echo-5')), '回声心在末段发放');
  assert.ok(cycle3.some((c) => (c.kills || {}).chorusSovereign), '众声之主作为最终首领');
  assert.ok(DATA.TITLES.echo, '三周目称号已配置');
  assert.ok(LIVE.ARTIFACT_SET_BONUS.echo && LIVE.FASHION_SETS.echo, '回声套装已配置');
  const echoArt = Object.keys(LIVE.ARTIFACTS).filter((k) => k.startsWith('echo-'));
  assert.equal(echoArt.length, 6, '回声六器齐备');
  assert.equal(LIVE.FASHIONS.filter((f) => f.set === 'echo').length, 5, '回声时装五部位齐备');

  const maps = DATA.MAPS.filter((m) => m.ngPlus > 3);
  assert.equal(maps.length, 4);
  for (const m of maps) {
    assert.ok(DATA.MONSTERS[m.boss] && DATA.MONSTERS[m.boss].rank === 'boss', `${m.id} 必须有真首领`);
    assert.ok(L.mapUnlocked({ level: 100, reborn: 10, story: { completed: Object.fromEntries(Array.from({ length: 23 }, (_, i) => [String(i + 1), true])) } }, m.id), `${m.id} 在第 23 章后应已解锁`);
  }
  assert.ok(cycle3.every((ch) => ch.title && ch.title.length > 1), '章节标题不得是英文 id');
  assert.equal(LIVE.STORY_CHAPTERS[17].title, '人类最后的希望');
  assert.equal(LIVE.STORY_CHAPTERS[25].title, '众声的回答');
});

test('三周目推进：满转存档逐章完成到第 26 章，storyDone 升到 3 且三件奖励全部到账', () => {
  const now = ts(2026, 12, 11);
  const s = hero(now);
  s.level = DATA.MAX_LEVEL;
  s.reborn = DATA.MAX_REBORN;
  s.story.chapter = 19;
  for (let i = 1; i <= 18; i += 1) s.story.completed[String(i)] = true;
  s.title = 'hope';
  s.stats.storyDone = 2;
  for (let n = 0; n < 8; n += 1) {
    const st = LO.storyStatus(s);
    if (st.complete) break;
    const ch = st.chapter;
    for (const key of Object.keys(ch.kills || {})) s.story.kills[key] = ch.kills[key];
    for (const action of ch.actions || []) s.story.actions[action] = true;
    const res = LO.completeStory(s);
    assert.equal(res.ok, true, `第 ${ch.id} 章应可完成：${res.reason || ''}`);
  }
  assert.equal(LO.storyStatus(s).complete, true);
  assert.equal(s.story.chapter, 27);
  assert.equal(s.title, 'echo');
  assert.equal(s.stats.storyDone, 3);
  assert.equal(Object.keys(s.artifacts.pieces).filter((k) => k.startsWith('echo-')).length, 6);
  assert.equal(s.eggs['egg-echo'], true);
  assert.equal(s.eggs['egg-maybe'], true);
  const migrated = L.normalizeSave(JSON.parse(JSON.stringify(s)));
  assert.equal(migrated.stats.storyDone, 3, '三周目进度随存档保留');
  assert.equal(migrated.title, 'echo');
});

test('三周目主线：19-26 章连贯，回声六器 / 回声时装 / 众声称号与彩蛋真实到账', () => {
  assert.equal(LIVE.STORY_CHAPTERS.length, 26);
  const cycle3 = LIVE.STORY_CHAPTERS.filter((c) => c.cycle === 3);
  assert.equal(cycle3.length, 8);
  assert.deepEqual(cycle3.map((c) => c.id), Array.from({ length: 8 }, (_, i) => 19 + i));
  for (const ch of cycle3) {
    assert.ok(ch.text && ch.quote && ch.reward, `${ch.id} 章叙事与奖励必须完整`);
    assert.ok(Object.keys(ch.actions || {}).length, `${ch.id} 章必须有互动选择`);
    assert.ok(Object.keys(ch.kills || {}).length, `${ch.id} 章必须有战斗目标`);
  }
  assert.ok(cycle3.some((c) => (c.artifacts || []).includes('echo-5')), '回声心在末段发放');
  assert.ok(cycle3.some((c) => (c.kills || {}).chorusSovereign), '众声之主作为最终首领');
  assert.ok(DATA.TITLES.echo, '三周目称号已配置');
  assert.ok(LIVE.ARTIFACT_SET_BONUS.echo && LIVE.FASHION_SETS.echo, '回声套装已配置');
  const echoArt = Object.keys(LIVE.ARTIFACTS).filter((k) => k.startsWith('echo-'));
  assert.equal(echoArt.length, 6, '回声六器齐备');
  assert.equal(LIVE.FASHIONS.filter((f) => f.set === 'echo').length, 5, '回声时装五部位齐备');

  const maps = DATA.MAPS.filter((m) => m.ngPlus > 3);
  assert.equal(maps.length, 4);
  for (const m of maps) {
    assert.ok(DATA.MONSTERS[m.boss] && DATA.MONSTERS[m.boss].rank === 'boss', `${m.id} 必须有真首领`);
    assert.ok(L.mapUnlocked({ level: 100, reborn: 10, story: { completed: Object.fromEntries(Array.from({ length: 23 }, (_, i) => [String(i + 1), true])) } }, m.id), `${m.id} 在第 23 章后应已解锁`);
  }
  assert.ok(cycle3.every((ch) => ch.title && ch.title.length > 1), '章节标题不得是英文 id');
  assert.equal(LIVE.STORY_CHAPTERS[17].title, '人类最后的希望');
  assert.equal(LIVE.STORY_CHAPTERS[25].title, '众声的回答');
});

test('三周目推进：满转存档逐章完成到第 26 章，storyDone 升到 3 且三件奖励全部到账', () => {
  const now = ts(2026, 12, 11);
  const s = hero(now);
  s.level = DATA.MAX_LEVEL;
  s.reborn = DATA.MAX_REBORN;
  s.story.chapter = 19;
  for (let i = 1; i <= 18; i += 1) s.story.completed[String(i)] = true;
  s.title = 'hope';
  s.stats.storyDone = 2;
  for (let n = 0; n < 8; n += 1) {
    const st = LO.storyStatus(s);
    if (st.complete) break;
    const ch = st.chapter;
    for (const key of Object.keys(ch.kills || {})) s.story.kills[key] = ch.kills[key];
    for (const action of ch.actions || []) s.story.actions[action] = true;
    const res = LO.completeStory(s);
    assert.equal(res.ok, true, `第 ${ch.id} 章应可完成：${res.reason || ''}`);
  }
  assert.equal(LO.storyStatus(s).complete, true);
  assert.equal(s.story.chapter, 27);
  assert.equal(s.title, 'echo');
  assert.equal(s.stats.storyDone, 3);
  assert.equal(Object.keys(s.artifacts.pieces).filter((k) => k.startsWith('echo-')).length, 6);
  assert.equal(s.eggs['egg-echo'], true);
  assert.equal(s.eggs['egg-maybe'], true);
  const migrated = L.normalizeSave(JSON.parse(JSON.stringify(s)));
  assert.equal(migrated.stats.storyDone, 3, '三周目进度随存档保留');
  assert.equal(migrated.title, 'echo');
});
