'use strict';

/**
 * 陪伴系统单测：纪念物品 / 每日签到 / 好感度 / 赠送 / 互动 / 手机桌面布局 /
 * 坏档归一化 / 原子写盘持久化，外加渲染层与 IPC 静态契约（含切页重绘防回归）。
 *
 * 纪律与 role-progress.test.js 一致：注入隔离临时目录与可控时钟，零网络、不碰用户数据。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const DAY = 24 * 60 * 60 * 1000;

const {
  FILE_VERSION,
  PHONE_SLOTS,
  BAG_COLS,
  BAG_SLOTS,
  DAILY_INTERACT_LIMIT,
  INTERACT_GAIN,
  RARITIES,
  ITEM_CATALOG,
  AFFECTION_LEVELS,
  PHONE_SYSTEM_APPS,
  PHONE_DOWNLOAD_APPS,
  PHONE_APPS,
  dateKey,
  isDateKey,
  levelFor,
  freshState,
  normalizeState,
  createCompanionService
} = require('../main/companion');

/** 建一个隔离的临时目录 + 可控时钟（本地正午，避开时区边界）。 */
function setup(startTs = new Date(2026, 11, 2, 12, 0, 0).getTime()) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'companion-test-'));
  let clock = startTs;
  const now = () => clock;
  const svc = createCompanionService({ dir, now });
  return {
    svc,
    dir,
    now,
    advance: (ms) => { clock += ms; },
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true })
  };
}

// ───────────────────────── 1. 静态目录 / 纯函数 ─────────────────────────

test('目录完整性：24 件纪念物唯一、稀有度合法、6 级好感递增、4+21 应用白名单', () => {
  assert.equal(ITEM_CATALOG.length, 24);
  assert.equal(new Set(ITEM_CATALOG.map((item) => item.id)).size, 24, '物品 id 不得重复');
  assert.equal(new Set(ITEM_CATALOG.map((item) => item.name)).size, 24, '物品名不得重复');
  for (const item of ITEM_CATALOG) {
    assert.ok(item.name && item.glyph && item.lore, `${item.id} 应有名称/图标/纪念文案`);
    assert.ok(RARITIES[item.rarity], `${item.id} 稀有度必须在 RARITIES 中`);
  }
  assert.deepEqual(Object.keys(RARITIES), ['common', 'rare', 'epic', 'legendary']);
  assert.deepEqual(Object.values(RARITIES).map((r) => r.affection), [5, 9, 14, 25]);

  assert.equal(AFFECTION_LEVELS.length, 6);
  assert.deepEqual(AFFECTION_LEVELS.map((l) => l.name), ['初识', '熟悉', '信赖', '亲密', '挚友', '羁绊']);
  for (let i = 1; i < AFFECTION_LEVELS.length; i += 1) {
    assert.ok(AFFECTION_LEVELS[i].min > AFFECTION_LEVELS[i - 1].min, '等级阈值必须严格递增');
  }

  assert.equal(PHONE_SYSTEM_APPS.length, 4);
  assert.equal(PHONE_DOWNLOAD_APPS.length, 23, '13 个历史下载应用 + 象棋 + 五子棋 + DLL 医生 + 贪吃蛇大作战 + 硬件概览 + 跳一跳 + 天天酷跑 + 网络检测 + 接口调试 + 烬火纪元');
  assert.equal(PHONE_APPS.length, 27, '4 系统 + 23 下载');
  assert.equal(new Set(PHONE_APPS.map((app) => app.id)).size, 27, '应用 id 不得重复');
  assert.ok(PHONE_SYSTEM_APPS.every((app) => app.system === true), '四系统软件必须标 system');
  assert.equal(PHONE_SYSTEM_APPS.find((app) => app.id === 'store').name, '应用商城', '「应用」须已改名');
  assert.equal(PHONE_SLOTS, 48);
  assert.equal(BAG_SLOTS, 45);
  assert.equal(BAG_COLS, 9);
  assert.equal(FILE_VERSION, 1);
  assert.equal(DAILY_INTERACT_LIMIT, 3);
  assert.equal(INTERACT_GAIN, 2);
});

test('日期键：本地时区 YYYY-MM-DD，畸形输入严格拒绝', () => {
  assert.equal(dateKey(new Date(2026, 0, 5, 12, 0, 0).getTime()), '2026-01-05');
  assert.ok(isDateKey('2026-12-02'));
  for (const bad of ['2026-2-2', '2026-12-02T00:00:00Z', '20261202', '', 123, null, {}, []]) {
    assert.ok(!isDateKey(bad), `应拒绝 ${JSON.stringify(bad)}`);
  }
});

test('好感等级：阈值边界、进度 0..1、满级 next=null、非法值归零', () => {
  assert.equal(levelFor(0).name, '初识');
  assert.equal(levelFor(29).name, '初识');
  assert.equal(levelFor(30).name, '熟悉');
  assert.equal(levelFor(30).progress, 0);
  assert.ok(levelFor(55).progress > 0 && levelFor(55).progress < 1);
  assert.equal(levelFor(80).name, '信赖');
  assert.equal(levelFor(160).name, '亲密');
  assert.equal(levelFor(300).name, '挚友');
  assert.equal(levelFor(520).name, '羁绊');
  assert.equal(levelFor(520).next, null);
  assert.equal(levelFor(520).progress, 1);
  assert.equal(levelFor(99999).name, '羁绊');
  assert.equal(levelFor(-10).name, '初识');
  assert.equal(levelFor('abc').name, '初识');
  assert.equal(levelFor(NaN).name, '初识');
  assert.equal(levelFor(3.9).name, '初识', '小数向下取整');
});

test('全新存档：四系统软件按 0..3 出厂排布，视图一次下发完整目录', () => {
  const base = freshState();
  assert.equal(base.version, FILE_VERSION);
  assert.equal(base.affection, 0);
  assert.equal(base.items.length, 0);
  assert.deepEqual(base.phone.slots, { chat: 0, todo: 1, store: 2, settings: 3 });
  const { svc, now, cleanup } = setup();
  try {
    const v = svc.state();
    assert.equal(v.phone.apps.length, 27);
    assert.equal(v.phone.system.length, 4);
    assert.equal(v.phone.downloadable.length, 23);
    assert.equal(v.phone.slotCount, 48);
    assert.equal(v.bagSlots, 45);
    assert.equal(v.levels.length, 6);
    assert.equal(v.level.name, '初识');
    assert.equal(v.checkedToday, false);
    assert.equal(v.interactionsLeft, 3);
    assert.equal(v.checkinDays, 0);
    assert.equal(v.today, dateKey(now()));
  } finally {
    cleanup();
  }
});

// ───────────────────────── 2. 坏档归一化 ─────────────────────────

test('归一化：null / 数组 / 坏字段回落默认，未知物品与重复 uid 被丢弃', () => {
  assert.deepEqual(normalizeState(null), freshState());
  assert.deepEqual(normalizeState([]), freshState());
  assert.deepEqual(normalizeState('junk'), freshState());
  const n = normalizeState({
    affection: -9, giftsGiven: 'x', streak: 1e9,
    items: [
      { uid: 'a', itemId: 'feather-first', date: '2026-12-02', note: 'ok' },
      { uid: 'a', itemId: 'feather-first' },
      { uid: 'b', itemId: 'evil' },
      { uid: 'c', itemId: 'seedling', date: 'bad', note: 123 },
      { uid: 'x'.repeat(81), itemId: 'seedling' },
      'junk'
    ],
    checkinGrants: { '2026-12-02': 'seedling', bad: 'feather-first', '2026-12-03': 'evil' },
    interactionsToday: { date: 'nope', count: 999 },
    history: [{ type: 5, text: 'x'.repeat(300), at: 'bad' }, 'junk'],
    phone: { installed: ['game', 'game', 'evil'], slots: { chat: 99, evil: 2, game: 'x' } }
  });
  assert.equal(n.affection, 0);
  assert.equal(n.giftsGiven, 0);
  assert.equal(n.streak, 99999, '超大连续天数夹到上限');
  assert.equal(n.items.length, 2);
  assert.equal(n.items[0].uid, 'a');
  assert.equal(n.items[1].date, '');
  assert.equal(n.items[1].note, '');
  assert.deepEqual(Object.keys(n.checkinGrants), ['2026-12-02']);
  assert.equal(n.interactionsToday.date, '');
  assert.equal(n.interactionsToday.count, 3);
  assert.equal(n.history.length, 1);
  assert.equal(n.history[0].text.length, 120);
  assert.equal(n.history[0].at, 0);
  // v2.3.0：buddy / guide / dungeon 为预装应用，坏档 / 老档归一化时自动补齐，
  // 不能再断言「installed 只有 game」；改为验证未知 id 丢弃、重复项去重、预装自动补齐。
  assert.ok(!n.phone.installed.includes('evil'), '未知应用 id 必须丢弃');
  assert.equal(n.phone.installed.filter((id) => id === 'game').length, 1, '重复的应用 id 必须去重');
  assert.ok(n.phone.installed.includes('game'), '合法下载应用必须保留');
  for (const id of ['buddy', 'guide', 'dungeon']) {
    assert.ok(n.phone.installed.includes(id), `预装应用 ${id} 在归一化时自动补齐`);
  }
  assert.ok(!('evil' in n.phone.slots));
  assert.equal(n.phone.slots.chat, 0, '越界槽位回落出厂位置');
  assert.ok(n.phone.slots.game >= 4, '已安装应用自动补到空位');
  for (const id of ['buddy', 'guide', 'dungeon']) {
    assert.ok(Number.isInteger(n.phone.slots[id]), `预装应用 ${id} 也应自动补到空位`);
  }
  const values = Object.values(n.phone.slots);
  assert.equal(new Set(values).size, values.length, '槽位不得冲突');
  assert.ok(values.every((slot) => Number.isInteger(slot) && slot >= 0 && slot < PHONE_SLOTS));
});

test('归一化防回归：持久化槽位优先于 freshState 默认布局，冲突自动让位', () => {
  // 若未先清空默认 slots，chat=9 会被默认 chat=0 挡住，位置编辑永远存不住。
  const n = normalizeState({ phone: { slots: { chat: 9, todo: 9, store: 2, settings: 3 } } });
  assert.equal(n.phone.slots.chat, 9, '持久化的自定义位置必须生效');
  assert.equal(n.phone.slots.todo, 0, '与 9 冲突时自动找空位');
  assert.equal(n.phone.slots.store, 2);
  assert.equal(n.phone.slots.settings, 3);
  // v2.3.0：预装应用出厂即在桌面，会额外占 3 个槽位；原「槽位总数恒为 4」不再成立，
  // 改为验证「系统四件套位置不变 + 预装自动补位 + 全局互不冲突」等价行为。
  for (const id of ['buddy', 'guide', 'dungeon']) {
    assert.ok(Number.isInteger(n.phone.slots[id]), `预装应用 ${id} 自动补到空位`);
  }
  const values = Object.values(n.phone.slots);
  assert.equal(new Set(values).size, values.length, '含预装应用在内，所有槽位互不冲突');
  assert.ok(values.every((slot) => Number.isInteger(slot) && slot >= 0 && slot < PHONE_SLOTS));
  // 无持久化位置时：系统四件套仍为出厂 0..3，预装应用依次补到 4..6。
  const def = normalizeState({ phone: { slots: {} } }).phone.slots;
  assert.deepEqual(
    { chat: def.chat, todo: def.todo, store: def.store, settings: def.settings },
    { chat: 0, todo: 1, store: 2, settings: 3 }, '无持久化位置时系统四件套仍用出厂布局');
  assert.equal(def.buddy, 4);
  assert.equal(def.guide, 5);
  assert.equal(def.dungeon, 6);
});

// ───────────────────────── 3. 每日签到 ─────────────────────────

test('签到：当日幂等，前 24 次轮换不重样，7/28 连签出稀有，30 天必出传说', () => {
  const { svc, advance, cleanup } = setup();
  try {
    const first = svc.checkin();
    assert.equal(first.already, false);
    assert.equal(first.item.itemId, 'feather-first');
    assert.equal(first.item.affection, 5);
    assert.equal(first.streak, 1);
    assert.equal(first.total, 1);
    assert.equal(first.state.checkinDays, 1);
    assert.equal(first.state.checkedToday, true);
    assert.equal(first.state.items.length, 1);

    const again = svc.checkin();
    assert.equal(again.already, true);
    assert.equal(again.item, null);
    assert.equal(again.state.items.length, 1, '同日重复签到不重复发物品');
    assert.equal(again.state.checkinDays, 1);

    const results = [first];
    for (let day = 2; day <= 30; day += 1) {
      advance(DAY);
      const r = svc.checkin();
      assert.equal(r.already, false, `第 ${day} 天应可签到`);
      assert.equal(r.streak, day);
      assert.equal(r.total, day);
      results.push(r);
    }
    const at = (day) => results[day - 1].item;
    for (const day of [7, 14, 21, 28]) {
      assert.ok(['epic', 'legendary'].includes(at(day).rarity), `第 ${day} 天连签应出史诗/传说`);
    }
    assert.equal(at(30).itemId, 'key-of-origin', '连签 30 天必出传说原点钥匙');
    assert.equal(at(30).rarity, 'legendary');

    const rotation = [];
    for (let day = 1; day <= 24; day += 1) {
      if ([7, 14, 21].includes(day)) continue;
      rotation.push(at(day).itemId);
    }
    assert.equal(rotation.length, 21);
    assert.equal(new Set(rotation).size, 21, '24 件目录内的轮换发放互不重复');
    assert.equal(at(25).itemId, 'feather-first', '第 25 次签到回到轮换首件（24 件循环）');
    assert.equal(results[29].state.checkinDays, 30);
    assert.equal(results[29].state.items.length, 30);
    assert.ok(results[29].state.history.some((h) => h.type === 'checkin'));
  } finally {
    cleanup();
  }
});

test('签到：断签后连签重置为 1，累计签到天数不清零', () => {
  const { svc, advance, cleanup } = setup();
  try {
    svc.checkin();
    advance(DAY);
    const second = svc.checkin();
    assert.equal(second.streak, 2);
    advance(3 * DAY); // 跳过两天
    const r = svc.checkin();
    assert.equal(r.streak, 1, '断签后重新开始连续计数');
    assert.equal(r.total, 3);
    assert.equal(r.state.checkinDays, 3);
  } finally {
    cleanup();
  }
});

test('签到：背包满 45 格时挤掉最旧一件，当天纪念物不丢', () => {
  const { svc, advance, now, cleanup } = setup();
  try {
    for (let day = 0; day < 46; day += 1) {
      svc.checkin();
      advance(DAY);
    }
    const s = svc.state();
    assert.equal(s.items.length, BAG_SLOTS, '背包不得超过 45 格');
    assert.equal(s.checkinDays, 46);
    assert.equal(s.items[0].date, dateKey(now() - DAY), '最新签到物品排在第一格');
    const uids = new Set(s.items.map((item) => item.uid));
    assert.equal(uids.size, BAG_SLOTS, '挤掉旧物后不得出现重复 uid');
  } finally {
    cleanup();
  }
});

// ───────────────────────── 4. 赠送 / 互动 ─────────────────────────

test('赠送：扣库存 + 按稀有度加好感 + 记历史，非法 uid 中文报错', () => {
  const { svc, cleanup } = setup();
  try {
    const c = svc.checkin();
    const g = svc.gift(c.item.uid);
    assert.equal(g.item.uid, c.item.uid);
    assert.equal(g.gain, RARITIES.common.affection);
    assert.equal(g.affection, 5);
    assert.equal(g.level.name, '初识');
    assert.equal(g.leveled, false);
    assert.ok(g.line.includes('初遇的羽毛'));
    assert.equal(g.state.items.length, 0, '赠出后背包扣库存');
    assert.equal(g.state.giftsGiven, 1);
    assert.ok(g.state.history.some((h) => h.type === 'gift'));
    assert.throws(() => svc.gift(c.item.uid), /不在背包/);
    assert.throws(() => svc.gift(''), /先选一件物品/);
    assert.throws(() => svc.gift(123), /先选一件物品/);
    assert.throws(() => svc.gift(null), /先选一件物品/);
  } finally {
    cleanup();
  }
});

test('赠送：跨 30 分阈值触发等级跃迁并切换专属台词', () => {
  const { svc, advance, cleanup } = setup();
  try {
    const uids = [];
    for (let day = 0; day < 6; day += 1) {
      uids.push(svc.checkin().item.uid);
      advance(DAY);
    }
    let last = null;
    for (let i = 0; i < 5; i += 1) {
      last = svc.gift(uids[i]);
      assert.equal(last.leveled, false, `第 ${i + 1} 次赠送不应升级`);
    }
    assert.equal(last.affection, 25);
    last = svc.gift(uids[5]);
    assert.equal(last.affection, 30);
    assert.equal(last.level.name, '熟悉');
    assert.equal(last.leveled, true);
    assert.ok(last.line.includes('熟悉'));
    assert.equal(last.state.giftsGiven, 6);
    assert.equal(last.state.items.length, 0);
  } finally {
    cleanup();
  }
});

test('互动：每日 3 次上限每次 +2，跨天重置，超限中文报错', () => {
  const { svc, advance, cleanup } = setup();
  try {
    const a = svc.interact();
    assert.equal(a.gain, 2);
    assert.equal(a.affection, 2);
    assert.equal(a.line, '嘿嘿，痒～');
    assert.equal(svc.state().interactionsLeft, 2);
    svc.interact();
    svc.interact();
    assert.equal(svc.state().affection, 6);
    assert.equal(svc.state().interactionsLeft, 0);
    assert.throws(() => svc.interact(), /今天已经戳够啦/);
    assert.equal(svc.state().affection, 6, '超限不得再加好感');
    advance(DAY);
    assert.equal(svc.state().interactionsLeft, 3);
    const b = svc.interact();
    assert.equal(b.affection, 8);
    assert.equal(b.line, '嘿嘿，痒～', '跨天计数重置回第一句');
    assert.ok(svc.state().history.filter((h) => h.type === 'interact').length === 4);
  } finally {
    cleanup();
  }
});

// ───────────────────────── 5. 手机桌面 / 应用商城 ─────────────────────────

test('安装应用：自动占第一个空位，重复安装幂等，非法 id 拒绝', () => {
  const { svc, cleanup } = setup();
  try {
    assert.throws(() => svc.installApp('chat'), /不在商城里/);
    assert.throws(() => svc.installApp('__proto__'), /不在商城里/);
    assert.throws(() => svc.installApp(123), /不在商城里/);
    // v2.3.0：出厂四件套占 0..3，预装 buddy / guide / dungeon 经归一化补到 4..6，
    // 新装应用落到其后的空位；不再把精确槽位写死，只验证落在合法空位、幂等、互不重叠。
    const r = svc.installApp('game');
    assert.ok(Number.isInteger(r.slot) && r.slot >= 4 && r.slot < PHONE_SLOTS,
      '新装应用必须落在系统四件套之后的合法空位');
    assert.ok(r.state.phone.installed.includes('game'), '安装后 game 进入已安装列表');
    assert.equal(r.state.phone.installed.filter((id) => id === 'game').length, 1, 'game 只安装一次');
    for (const id of ['buddy', 'guide', 'dungeon']) {
      assert.ok(r.state.phone.installed.includes(id), `预装应用 ${id} 始终在桌面`);
    }
    assert.ok(Number.isInteger(r.state.phone.slots.game), 'state 视图里 game 应有桌面槽位');
    assert.ok(r.state.history.some((h) => h.type === 'install'));
    const again = svc.installApp('game');
    assert.equal(again.state.phone.installed.filter((id) => id === 'game').length, 1,
      '重复安装不重复计数');
    assert.equal(again.state.phone.slots.game, r.state.phone.slots.game,
      '重复安装不改变 state 视图里的槽位');
    const wall = svc.installApp('wallpaper');
    assert.ok(wall.state.phone.installed.includes('wallpaper'), '第二个应用也能安装');
    assert.notEqual(wall.slot, again.slot, '不同应用不得占同一槽位');
  } finally {
    cleanup();
  }
});

test('移动应用：空位直接落位，目标已占用则两应用交换', () => {
  const { svc, cleanup } = setup();
  try {
    svc.installApp('game');
    const empty = svc.moveApp('game', 9);
    assert.equal(empty.slot, 9);
    assert.equal(empty.swappedWith, null);
    assert.equal(svc.state().phone.slots.game, 9);

    const swap = svc.moveApp('chat', 9);
    assert.equal(swap.slot, 9);
    assert.equal(swap.swappedWith, 'game');
    assert.equal(svc.state().phone.slots.chat, 9);
    assert.equal(svc.state().phone.slots.game, 0, '被挤到 chat 原来的位置');

    assert.throws(() => svc.moveApp('game', 48), /位置不合法/);
    assert.throws(() => svc.moveApp('game', -1), /位置不合法/);
    assert.throws(() => svc.moveApp('game', 1.5), /位置不合法/);
    assert.throws(() => svc.moveApp('game', 'x'), /位置不合法/);
    assert.throws(() => svc.moveApp('evil', 5), /未知应用/);
    assert.throws(() => svc.moveApp('music', 5), /还没在桌面上/);
  } finally {
    cleanup();
  }
});

test('移除应用：仅下载应用可移除，系统四件套拒绝，可重新获取，预装应用自动补齐', () => {
  const { svc, cleanup } = setup();
  try {
    svc.installApp('game');
    svc.moveApp('game', 9);
    for (const id of ['chat', 'todo', 'store', 'settings']) {
      assert.throws(() => svc.removeApp(id), /手机自带软件不能移除/);
    }
    assert.throws(() => svc.removeApp('evil'), /手机自带软件不能移除/);
    const r = svc.removeApp('game');
    // v2.3.0：预装应用出厂即在桌面，移除 game 后 installed 仍有 buddy / guide / dungeon，
    // 原「installed 变空」断言不再成立；改为验证 game 摘除、槽位释放、预装仍在。
    assert.ok(!r.state.phone.installed.includes('game'), '移除后 game 不在已安装列表');
    assert.ok(!('game' in r.state.phone.slots), '移除后 game 不占桌面槽位');
    for (const id of ['buddy', 'guide', 'dungeon']) {
      assert.ok(r.state.phone.installed.includes(id), `预装应用 ${id} 仍在桌面`);
    }
    const reacquire = svc.installApp('game');
    assert.ok(reacquire.state.phone.installed.includes('game'), '移除后可重新获取');
    assert.ok(Number.isInteger(reacquire.slot) && reacquire.slot >= 4 && reacquire.slot < PHONE_SLOTS,
      '重新获取回到合法空位');
    // v2.3.0 预装语义：预装应用允许在商城移除，但下次读档由 normalizeState 自动补齐，入口不丢。
    svc.removeApp('buddy');
    assert.ok(svc.state().phone.installed.includes('buddy'),
      '预装应用移除后，下次读档自动补齐（升级后入口不丢）');
  } finally {
    cleanup();
  }
});

// ───────────────────────── 6. 持久化 / 原子写 ─────────────────────────

test('落盘原子写：重启服务数据仍在，坏 JSON 回落默认不崩溃，无 .tmp 残留', () => {
  const { svc, dir, now, advance, cleanup } = setup();
  try {
    svc.checkin();
    advance(DAY);
    svc.checkin();
    svc.installApp('game');
    svc.moveApp('game', 9);
    svc.interact();

    const reopened = createCompanionService({ dir, now });
    const s = reopened.state();
    assert.equal(s.items.length, 2);
    assert.equal(s.checkinDays, 2);
    assert.equal(s.affection, 2);
    // v2.3.0：预装应用随存档自动补齐，installed 不再是「只有 game」；
    // 改为验证已安装应用与三项预装应用跨重启都保留。
    assert.ok(s.phone.installed.includes('game'), '已安装应用跨重启保留');
    for (const id of ['buddy', 'guide', 'dungeon']) {
      assert.ok(s.phone.installed.includes(id), `预装应用 ${id} 跨重启仍在桌面`);
    }
    assert.equal(s.phone.slots.game, 9, '编辑后的位置跨重启保留');
    assert.equal(s.interactionsLeft, 2);
    assert.ok(fs.existsSync(path.join(dir, 'companion.json')));
    assert.deepEqual(fs.readdirSync(dir).filter((name) => name.endsWith('.tmp')), [],
      '成功写入不得残留临时文件');

    fs.writeFileSync(path.join(dir, 'companion.json'), '{broken', 'utf8');
    const broken = createCompanionService({ dir, now });
    assert.equal(broken.state().items.length, 0);
    assert.equal(broken.state().affection, 0);
    assert.equal(broken.state().phone.apps.length, 27, '坏档仍下发完整静态目录');
    assert.equal(broken.state().phone.slots.chat, 0);
  } finally {
    cleanup();
  }
});

test('状态视图：物品附带完整展示字段，渲染层无需自行拼目录', () => {
  const { svc, cleanup } = setup();
  try {
    svc.checkin();
    const item = svc.state().items[0];
    for (const key of ['uid', 'itemId', 'date', 'note', 'name', 'glyph',
      'rarity', 'rarityLabel', 'color', 'affection', 'lore']) {
      assert.ok(item[key] !== undefined && item[key] !== '', `物品视图缺少 ${key}`);
    }
    assert.equal(item.name, '初遇的羽毛');
    assert.equal(item.rarityLabel, RARITIES.common.label);
    assert.equal(item.color, RARITIES.common.color);
    assert.equal(item.affection, RARITIES.common.affection);
  } finally {
    cleanup();
  }
});

// ───────────────────────── 7. 静态契约（防回归） ─────────────────────────

test('静态契约：切页必须重绘背包，赠送按钮按选中态判定（v3.6.0 融合后无需切页）', () => {
  const comp = read('renderer/companion/companion.js');
  const setTabBody = comp.match(/function setTab\(tab\) \{[\s\S]*?\n\}/);
  assert.ok(setTabBody, '应能定位 setTab 函数体');
  assert.ok(/renderBag\(\)/.test(setTabBody[0]),
    'setTab 必须重绘背包，否则切页后副标题 / 提示文案与赠送按钮状态会残留旧值');
  assert.ok(/bagMode = target === 'gift' \? 'gift' : 'bag'/.test(setTabBody[0]),
    '旧入口 gift 必须继续映射为「可赠送」态');
  assert.ok(/const page = target === 'gift' \? 'bag' : target;/.test(setTabBody[0]),
    '旧入口 gift 必须等价路由到融合后的背包页');
  assert.ok(/btn\.disabled = !item;/.test(comp),
    '融合后赠送按钮只看是否选中物品，不得再被 bagMode 置灰');
  assert.ok(!/btn\.disabled = !gift \|\| !item/.test(comp),
    '不得回退到「必须先切到赠送页才能送」的旧判定');
  assert.ok(!/\bIPC\./.test(comp), '渲染层不得出现 IPC 常量');
  assert.ok(!/companion:(open|action|navigate)/.test(comp), '渲染层不得硬编码通道字符串');
  assert.ok(comp.includes('window.__buddyCompanion'), '应保留 QA 只读观测钩子');
});

test('v3.6.0 融合契约：顶部两页签 + 单一背包入口 + 旧 gift 入口向后兼容', () => {
  const html = read('renderer/companion/companion.html');
  const js = read('renderer/companion/companion.js');

  // ① 顶部页签收敛为「手机 / 背包」两个。
  assert.match(js, /const TABS = Object\.freeze\(\['phone', 'bag'\]\)/);
  assert.match(js, /const LEGACY_TABS = Object\.freeze\(\['gift'\]\)/);
  assert.match(js, /const ROUTED_PAGES = Object\.freeze\(\[\.\.\.TABS, \.\.\.LEGACY_TABS, 'achievement'\]\)/);
  assert.ok(html.includes('data-tab="phone"') && html.includes('data-tab="bag"'), '顶部必须保留手机 / 背包');
  assert.ok(!html.includes('data-tab="gift"'), '顶部不得再有独立赠送页签');

  // ② 手机 dock 只呈现一个「背包」入口，但 JS 仍兼容 data-dock="gift"。
  const dockButtons = html.match(/data-dock="[a-z]+"/g) || [];
  assert.equal(dockButtons.filter((d) => d === 'data-dock="bag"').length, 1, 'dock 只能有一个背包入口');
  assert.ok(!dockButtons.includes('data-dock="gift"'), 'dock 不再重复呈现赠送入口');
  assert.ok(js.includes("if (action === 'bag' || action === 'gift') setTab(action);"),
    '旧 data-dock="gift" 必须继续可用');

  // ③ 统一界面内完成「浏览 → 选中 → 赠送」，不再有「切到赠送页」这类跨页引导。
  assert.ok(!js.includes('切到「赠送」页可送出'), '融合后不得再要求先切页');
  assert.match(js, /btn\.textContent = item \? `🎁 送给 Buddy（\+\$\{item\.affection\}）` : '先点一件纪念物选中它～';/);

  // ④ 背包渲染改走 createElement / textContent，零 innerHTML、零内联 style 属性。
  const bagBody = js.match(/function renderBag\(\)[\s\S]*?\n\}/);
  assert.ok(bagBody, '应能定位 renderBag');
  assert.ok(!/innerHTML/.test(bagBody[0]), '背包渲染不得使用 innerHTML');
  assert.ok(!/style\s*=\s*["']/.test(bagBody[0]), '背包渲染不得产生内联 style 属性');
  const tipBody = js.match(/function showTooltip\([\s\S]*?\n\}/);
  assert.ok(tipBody && !/innerHTML/.test(tipBody[0]), 'tooltip 不得使用 innerHTML');
});

test('静态契约：三通道 constants ↔ preload ↔ ipc 三处一致，动作白名单完整', () => {
  const { IPC } = require('../main/constants');
  const preload = read('preload/preload.js');
  const ipc = read('main/ipc.js');
  for (const key of ['COMPANION_OPEN', 'COMPANION_ACTION', 'COMPANION_NAVIGATE']) {
    const channel = IPC[key];
    assert.ok(channel, `constants 缺少 ${key}`);
    assert.ok(preload.includes(`'${channel}'`), `preload 镜像缺少 ${channel}`);
    assert.ok(ipc.includes(`IPC.${key}`), `ipc.js 缺少 ${key} handler`);
  }
  assert.equal(IPC.COMPANION_OPEN, 'companion:open');
  assert.equal(IPC.COMPANION_ACTION, 'companion:action');
  assert.equal(IPC.COMPANION_NAVIGATE, 'companion:navigate');
  assert.equal(Object.values(IPC).length, 108, '通道总数 85 + 2 v3.4.0 + 1 v3.4.4 + 2 v3.5.0 + 9 v3.6.0 + 3 v3.7.1 + 1 v3.8.0（加速悬浮球动作）+ 1 v3.8.2（漫剧下载进度推送）+ 2 v4.0.0（网络检测与 WE 扫描）+ 1 v4.1.0（壁纸声音）+ 1 v4.2.0（接口调试）');
  for (const action of ['state', 'checkin', 'gift', 'interact', 'appInstall', 'appMove', 'appRemove', 'windowMin', 'windowMax', 'windowPin', 'weather']) {
    assert.ok(new RegExp(`case '${action}'`).test(ipc), `COMPANION_ACTION 缺少动作 ${action}`);
  }
  assert.ok(/default: throw makeError\(ERROR_CODES\.E_INVALID_ARG, '未知陪伴操作'\)/.test(ipc),
    '未知动作必须走白名单拒绝');
  assert.ok(ipc.includes('getCompanionWindow()') && ipc.includes('IPC.THEME_CHANGED'),
    'THEME_SET 必须额外向陪伴窗广播主题变更');
  assert.ok(ipc.includes('IPC.COMPANION_NAVIGATE') && ipc.includes('result.existing'),
    '窗口已存在时推送切页而非重建');
});

test('静态契约：桌宠快捷栏双按钮、陪伴窗两页与关键 DOM 齐备', () => {
  const pet = read('renderer/pet/pet.html');
  // v3.6.1：桌宠快捷栏的「物品栏」+「赠送」合并为单一「背包」入口，只剩 bag + phone 两个按钮。
  for (const tab of ['bag', 'phone']) {
    assert.ok(pet.includes(`data-companion="${tab}"`), `桌宠快捷栏缺少 ${tab}`);
  }
  assert.ok(!pet.includes('data-companion="gift"'), '赠送已并入背包，快捷栏不得再有 gift 按钮');
  assert.ok(pet.includes('背包') && pet.includes('手机'), '快捷栏文案应为「背包 / 手机」');
  assert.equal((pet.match(/class="quick-btn"/g) || []).length, 2, '快捷栏应正好两个按钮');
  assert.ok(!pet.includes('物品栏') && !pet.includes('赠送'),
    '快捷栏不得残留「物品栏 / 赠送」旧文案（防止靠注释字面量蒙混过关）');
  assert.ok(read('renderer/pet/pet.js').includes('companionOpen'),
    '桌宠快捷栏应走 companionOpen 打开陪伴窗');
  const html = read('renderer/companion/companion.html');
  assert.equal((html.match(/class="win-tab"/g) || []).length, 2, 'v3.6.0 顶部仅保留手机 / 背包两个导航入口');
  for (const tab of ['phone', 'bag']) {
    assert.ok(html.includes(`data-tab="${tab}"`), `陪伴窗缺少 ${tab} 页签`);
  }
  assert.ok(!html.includes('data-tab="gift"'), 'v3.6.0 赠送已并入背包，顶部不得再有赠送页签');
  assert.ok(!html.includes('data-tab="achievement"'), '成就不得出现在顶部导航');
  for (const id of ['phone-grid', 'bag-grid', 'bag-tooltip', 'btn-checkin', 'btn-gift',
    'page-achievement', 'achv-list', 'achv-footer',
    'app-store', 'store-list', 'level-track', 'theme-presets', 'theme-colors',
    'clock-time', 'clock-date', 'wx-icon', 'wx-temp', 'ctx-menu', 'edit-banner']) {
    assert.ok(html.includes(`id="${id}"`), `陪伴窗缺少 #${id}`);
  }
  const css = read('renderer/companion/companion.css');
  assert.ok(css.includes('bag-slot'), '背包格子应有我的世界式内阴影样式');
  assert.ok(css.includes('scrollbar-width: none') && css.includes('::-webkit-scrollbar'),
    '手机 UI 应隐藏桌面式原生滚动条，保持 vivo/OriginOS 观感');
});

test('成就页：双 Tab 只读展示主进程聚合数据，首通玩家稀有标注由 catalog 下发', () => {
  const js = read('renderer/companion/companion.js');
  const html = read('renderer/companion/companion.html');
  const ipc = read('main/ipc.js');
  assert.match(js, /const TABS = Object\.freeze\(\['phone', 'bag'\]\)/);
  assert.match(js, /const LEGACY_TABS = Object\.freeze\(\['gift'\]\)/);
  assert.match(js, /const ROUTED_PAGES = Object\.freeze\(\[\.\.\.TABS, \.\.\.LEGACY_TABS, 'achievement'\]\)/);
  assert.match(js, /function renderAchievements\(\)/);
  assert.match(js, /currentAchievements/, '成就数据来自主进程聚合');
  assert.match(js, /achievements: \(\) => currentAchievements/, 'QA 钩子只读暴露成就');
  assert.ok(!/gameAction|gameFinish/.test(js), '手机页不得写游戏存档');
  assert.match(html, /data-achv-tab="dungeon"/);
  assert.match(html, /data-achv-tab="game"/);
  assert.match(ipc, /case 'state': \{/, '成就聚合挂在既有 companion:action state');
  assert.match(ipc, /achievements: \{ game, dungeon \}/);
  assert.match(ipc, /definitions: view\.catalog\.achievements/);
  assert.match(ipc, /definitions: dungeonState\.catalog\.achievements/);
});

// ───────────────────────── 7.5 v2.6.0：成就入商城 / 无框标题栏 / 胶囊页签 ─────────────────────────

test('v2.6.0 成就入商城：目录自动派生 downloadable，安装后出现在桌面槽位', () => {
  const byId = new Map(PHONE_DOWNLOAD_APPS.map((app) => [app.id, app]));
  const achievement = byId.get('achievement');
  assert.ok(achievement, 'PHONE_DOWNLOAD_APPS 应含成就应用');
  assert.equal(achievement.name, '成就');
  assert.equal(achievement.glyph, '🏆');
  assert.equal(achievement.kind, 'app');
  assert.equal(achievement.view, 'achievement');
  assert.match(achievement.desc, /只读/);
  assert.ok(achievement.color && achievement.color.startsWith('#'));
  const { svc, cleanup } = setup();
  try {
    const before = svc.state();
    assert.ok(before.phone.downloadable.some((app) => app.id === 'achievement'));
    assert.ok(!before.phone.installed.includes('achievement'), '成就不是预装，需从商城获取');
    const result = svc.installApp('achievement');
    assert.equal(result.appId, 'achievement');
    assert.ok(result.state.phone.installed.includes('achievement'));
    assert.ok(Number.isInteger(result.state.phone.slots.achievement));
    const removed = svc.removeApp('achievement');
    assert.ok(!removed.state.phone.installed.includes('achievement'));
  } finally {
    cleanup();
  }
});

test('v2.6.0 成就应用路由：商城与桌面共用 setTab，返回栈安全', () => {
  const js = read('renderer/companion/companion.js');
  const html = read('renderer/companion/companion.html');
  assert.match(js, /'guide', 'achievement'\]/, '成就需进手机内应用白名单');
  assert.match(js, /if \(appId === 'achievement'\) \{ setTab\('achievement'\); return; \}/);
  const setTabBody = js.match(/function setTab\(tab\) \{[\s\S]*?\n\}/);
  assert.ok(setTabBody, '应能定位 setTab 函数体');
  assert.match(setTabBody[0], /page === 'achievement'/, 'setTab 需处理成就页');
  assert.match(setTabBody[0], /dataset\.app = 'achievement'/, '成就页需同步应用标记');
  assert.match(js, /if \(activeApp === 'achievement'\) \{ setTab\('phone'\); return; \}/, '返回键需从成就回手机');
  assert.match(js, /achievementTab: \(\) => achievementTab/, 'QA 钩子暴露成就子页签');
  assert.ok(!html.includes('data-tab="achievement"'), '顶部不得残留成就按钮');
  assert.ok(html.includes('id="page-achievement"'));
  assert.ok(html.includes('data-achv-tab="dungeon"') && html.includes('data-achv-tab="game"'));
});

test('v2.6.0 无框标题栏：frame:false + 窗口按钮 + drag/no-drag + IPC 白名单', () => {
  const tools = read('main/tools.js');
  const html = read('renderer/companion/companion.html');
  const css = read('renderer/companion/companion.css');
  const js = read('renderer/companion/companion.js');
  const ipc = read('main/ipc.js');
  const companionBody = tools.match(/function openCompanion\(tab\) \{[\s\S]*?\n  \}/);
  assert.ok(companionBody, '应能定位 openCompanion');
  assert.match(companionBody[0], /frame: false,/, '陪伴窗必须无框');
  assert.match(companionBody[0], /minWidth: COMPANION_WINDOW\.min\[0\]/, '最小宽度不得删');
  assert.match(companionBody[0], /minHeight: COMPANION_WINDOW\.min\[1\]/, '最小高度不得删');
  assert.match(companionBody[0], /resizable: false/, 'v2.8.0 手机为固定尺寸窗口');
  assert.match(companionBody[0], /ready-to-show/, '显示流程不得改');
  for (const id of ['win-pin', 'win-min', 'win-close']) {
    assert.ok(html.includes(`id="${id}"`), `标题栏缺少 #${id}`);
  }
  assert.ok(!html.includes('id="win-max"'), 'v2.8.0 已移除最大化按钮');
  assert.ok(html.includes('class="win-ctl win-pin"'), 'v3.7.5 必须有置顶按钮');
  assert.ok(html.includes('aria-pressed="false"'), '置顶按钮初始状态必须可访问');
  assert.ok(html.includes('class="win-ctl win-min"'));
  assert.match(css, /\.win-bar \{[\s\S]*?-webkit-app-region: drag;/);
  assert.match(css, /\.win-tabs \{[\s\S]*?-webkit-app-region: no-drag;/);
  assert.match(css, /\.win-controls \{[\s\S]*?-webkit-app-region: no-drag;/);
  assert.match(css, /\.win-ctl \{[\s\S]*?-webkit-app-region: no-drag;/);
  const titleBar = css.match(/\.win-bar \{[\s\S]*?\n\}/)[0];
  assert.doesNotMatch(titleBar, /backdrop-filter|filter:/, '标题栏不得使用透明合成滤镜');
  assert.doesNotMatch(titleBar, /animation:|@keyframes/, '标题栏不得持续脉冲');
  assert.doesNotMatch(css, /win-dot-pulse|win-bar-glow|\.win-bar::?(before|after)/, '旧标题栏动画与发光层应移除');
  assert.match(titleBar, /background: linear-gradient\(180deg, #261f3a 0%, #1b1629 100%\)/, '标题栏使用稳定不透明渐变');
  assert.ok(!html.includes('win-bar-glow'), '标题栏不得叠加模糊发光层');
  assert.ok(js.includes("windowControl('windowMin')"));
  assert.ok(!js.includes("windowControl('windowMax')"), '固定窗口不应有最大化接线');
  assert.match(ipc, /case 'windowMin':/, '最小化必须走 companion:action 白名单');
  assert.match(ipc, /case 'windowMax':/, '最大化必须走 companion:action 白名单');
  assert.match(ipc, /case 'windowPin':/, '置顶必须走 companion:action 白名单');
  assert.match(ipc, /setAlwaysOnTop\(pinned\)/, '置顶开关只改窗口层级');
  assert.ok(js.includes("act('windowPin'") && js.includes('setPinState(result.pinned)'),
    '置顶按钮必须回写按钮外观');
  assert.match(ipc, /\.minimize\(\)/);
  assert.match(ipc, /\.unmaximize\(\)/);
  assert.match(ipc, /\.maximize\(\)/);
  assert.match(ipc, /getCompanionWindow\(\)/);
  assert.ok(!/ipcMain\.handle\([^)]*window/i.test(ipc), '不得新增窗口控制 IPC 通道');
});

test('v2.6.0 页签：科技感过渡样式，三个页签文字不变（v2.8.0 改矩形圆角）', () => {
  const css = read('renderer/companion/companion.css');
  const html = read('renderer/companion/companion.html');
  const tabStyle = css.match(/\.win-tab \{[\s\S]*?\n\}/);
  assert.ok(tabStyle, '应能定位 .win-tab 样式');
  assert.doesNotMatch(tabStyle[0], /border-radius: 999px/, 'v2.8.0 不应再是胶囊');
  assert.match(tabStyle[0], /border-radius: 7px/, '页签需矩形小圆角');
  assert.match(tabStyle[0], /transition:[^;]*transform/, '页签需平滑 scale 过渡');
  assert.match(css, /\.win-tab\.is-active \{[\s\S]*?linear-gradient\([\s\S]*?box-shadow:/, '选中态需渐变与发光');
  for (const tab of ['手机', '背包']) {
    assert.ok(html.includes(`>${tab}</button>`), `页签文字 ${tab} 不得改动`);
  }
  assert.ok(!html.includes('>赠送</button>'), 'v3.6.0 顶部不再有赠送页签');
});

test('v3.6.0 科技炫彩：炫彩层变量化、零 backdrop-filter / 零新增无限动画、正文可读', () => {
  const css = read('renderer/companion/companion.css');
  const pvpCss = read('renderer/pvp/pvp-ui.css');
  const js = read('renderer/companion/companion.js');

  // ① 炫彩层必须新增派生变量，而不是硬编码覆盖用户主题。
  for (const token of ['--cyber-cyan-rgb', '--cyber-violet-rgb', '--cyber-magenta-rgb', '--cyber-ink', '--cyber-muted']) {
    assert.ok(css.includes(token), `companion.css 缺少炫彩变量 ${token}`);
  }
  assert.match(js, /root\.setProperty\('--pet-accent-rgb'/, '主题服务需下发强调色 rgb，炫彩层才能跟随用户主题');

  // ② 性能红线：陪伴中心与联机入口不得出现 backdrop-filter / filter: blur / drop-shadow。
  const noFilter = (src, name) => {
    const stripped = src.replace(/\/\*[\s\S]*?\*\//g, '');
    assert.ok(!/backdrop-filter/.test(stripped), `${name} 不得使用 backdrop-filter`);
    assert.ok(!/filter:\s*(blur|drop-shadow)/.test(stripped), `${name} 不得使用 filter: blur / drop-shadow`);
  };
  noFilter(css, 'companion.css');
  noFilter(pvpCss, 'pvp-ui.css');

  // ③ 发光只用 box-shadow / text-shadow，且炫彩层不新增无限循环动画。
  const cyberRaw = css.slice(css.indexOf('v3.6.0：科技炫彩'));
  assert.ok(cyberRaw.length > 2000, '未定位到炫彩覆盖层');
  const cyber = cyberRaw.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!/animation:\s*[a-z-]+\s+[^;]*infinite/.test(cyber), '炫彩层不得新增无限循环动画');
  assert.ok(!/will-change/.test(cyber), '炫彩层不得新增 will-change');
  assert.match(cyber, /box-shadow:/, '发光应走 box-shadow');
  assert.match(cyber, /text-shadow:/, '文字发光应走 text-shadow');

  // ④ 可读性：正文与次要文字不得用低对比度纯透明色。
  assert.match(cyberRaw, /--cyber-ink:\s*#eaf6ff/);
  assert.match(cyberRaw, /--cyber-muted:\s*#9db3da/);
});

// ───────────────────────── 8. v2.1.0：三个系统软件搬进手机 ─────────────────────────

test('v2.1.0 数据层：聊天 / 待办 / 设置改为手机内应用（kind=app），商城仍为 store', () => {
  const byId = new Map(PHONE_SYSTEM_APPS.map((app) => [app.id, app]));
  assert.equal(byId.get('chat').kind, 'app');
  assert.equal(byId.get('todo').kind, 'app');
  assert.equal(byId.get('settings').kind, 'app');
  assert.equal(byId.get('store').kind, 'store');
  for (const id of ['chat', 'todo', 'settings']) {
    assert.equal(byId.get(id).view, id, `${id} 的 view 应与 id 一致`);
    assert.equal(byId.get(id).system, true, `${id} 仍是不可删除的系统软件`);
  }
  const main = read('main/companion.js');
  assert.ok(/kind 决定打开方式：app → 手机内全屏应用/.test(main),
    '数据层注释须说明 kind=app 的语义');
  const downloadById = new Map(PHONE_DOWNLOAD_APPS.map((app) => [app.id, app]));
  assert.ok(['music', 'wallpaper', 'role'].every((id) => downloadById.get(id).kind === 'app'
    && downloadById.get(id).view === id),
  'v2.2.0：音乐 / 壁纸 / 角色三项改走手机内全屏应用，view 与 id 一致');
  assert.ok(['cutout', 'paint', 'video', 'game'].every((id) => downloadById.get(id).kind !== 'app'),
    '仅这三项进手机，其余四项仍走 editor / tool');
  const html = read('renderer/companion/companion.html');
  assert.ok(html.includes('id="app-store"'), '商城仍是手机内独立 app-view');
});

test('v2.1.0 静态契约：手机内三个全屏应用 DOM / 样式 / 共享外壳齐备', () => {
  const html = read('renderer/companion/companion.html');
  const css = read('renderer/companion/companion.css');
  for (const id of ['app-chat', 'app-todo', 'app-settings']) {
    assert.ok(html.includes(`id="${id}"`), `缺少 #${id}`);
  }
  for (const id of ['chat-form', 'chat-input', 'chat-send', 'chat-messages', 'chat-back',
    'chat-more', 'chat-plus', 'chat-emoji-btn', 'chat-quick', 'chat-emoji-panel', 'chat-menu',
    'todo-form', 'todo-title', 'todo-category', 'todo-sub', 'todo-due', 'todo-quick',
    'todo-filters', 'todo-list', 'todo-back', 'todo-count',
    'set-title', 'set-tip', 'set-search', 'set-search-input', 'set-detail',
    'set-detail-back', 'set-detail-body', 'set-account-avatar', 'set-empty']) {
    assert.ok(html.includes(`id="${id}"`), `缺少 #${id}`);
  }
  for (const key of ['reminderEnabled', 'searchEnabled', 'autoLaunch', 'showIntentTag']) {
    assert.ok(html.includes(`data-set-toggle="${key}"`), `缺少设置开关 ${key}`);
  }
  assert.ok(html.includes('data-app-nav="back"'), '三个应用都要有手势返回键');
  assert.ok(html.includes('data-app-time'), '三个应用状态栏都要显示时间');
  for (const cls of ['.app-chat', '.app-todo', '.app-settings', '.app-view.is-hidden',
    '.app-status', '.app-gesture', '.app-gesture--light', '.chat-grid', '.chat-scanline',
    '.chat-hud', '.chat-bubble', '.chat-avatar', '.chat-compose', '.todo-item', '.todo-chip',
    '.set-title', '.set-card', '.set-row', '.set-switch', '.set-search', '.set-detail',
    '.set-panel', '.set-notices', '.set-skins']) {
    assert.ok(css.includes(cls), `CSS 缺少 ${cls}`);
  }
  for (const area of ['.chat-scroll', '.todo-scroll', '.set-scroll', '.set-detail-body']) {
    assert.ok(css.includes(area), `CSS 缺少 ${area} 的隐藏滚动条规则`);
  }
});

test('v2.1.0 静态契约：系统三件套在手机内路由，不再打开独立面板窗', () => {
  const comp = read('renderer/companion/companion.js');
  assert.ok(comp.includes("if (app.kind === 'app') { openPhoneApp(appId); return; }"),
    'openAppById 必须把 kind=app 路由进手机内全屏应用');
  assert.ok(/function openPhoneApp\(appId, options = \{\}\)/.test(comp));
  assert.ok(/function closePhoneApp\(\)/.test(comp));
  assert.ok(/function navigateBack\(\)/.test(comp));
  assert.ok(comp.includes("app.kind === 'store') { openStore(); return; }"),
    '商城仍走独立 app-view');
  assert.ok(comp.includes("else if (action === 'settings') openPhoneApp('settings');"),
    'dock 设置必须走手机内设置页');
  assert.ok(!comp.includes("openPanel('settings')"), '不得再为设置打开独立面板窗');
  assert.ok(!/openPanel\('(chat|todo)'\)/.test(comp), '不得再为聊天 / 待办打开独立面板窗');
  assert.ok(comp.includes("action === 'back') navigateBack()"),
    '手势返回键应接入返回栈');
  assert.ok(comp.includes('dataset.app = appId') && comp.includes('appStack.push'),
    '应维护当前应用与返回栈');
  for (const fn of ['activateChat', 'sendChat', 'renderChat', 'chatTagFor',
    'refreshTodos', 'renderTodoList', 'renderTodoControls', 'activateTodo',
    'activateSettings', 'renderSettings', 'renderSetDetail', 'openSetDetail',
    'applySetSearch', 'toggleSetting']) {
    assert.ok(new RegExp(`(async )?function ${fn}\\(`).test(comp), `缺少 ${fn}`);
  }
  assert.ok(!/\bIPC\./.test(comp), '渲染层不得出现 IPC 常量');
  assert.ok(!/companion:(open|action|navigate)/.test(comp), '渲染层不得硬编码通道字符串');
});

test('v2.1.0 静态契约：三个应用接真实 API，零硬编码业务数据', () => {
  const comp = read('renderer/companion/companion.js');
  for (const api of ['chatSend', 'todoList', 'todoAdd', 'todoToggle', 'todoRemove',
    'settingsGet', 'settingsSet', 'themeSet', 'aiTest', 'indexStatus', 'indexRebuild',
    'netStatus', 'fileOpen', 'setAppearance', 'getState']) {
    assert.ok(comp.includes(`window.buddyAPI.${api}(`), `未接真实 API ${api}`);
  }
  assert.ok(comp.includes('data.todoCategories'), '分类定义须来自 app:getState 单一事实源');
  assert.ok(comp.includes('THIRD_PARTY_NOTICES'), '关于页应复用统一署名文本');
  assert.ok(comp.includes('chatWelcome(petName)'), '聊天欢迎语须复用共享文案');
  assert.ok(comp.includes('formatTime('), '时间戳须复用共享格式化工具');
});

test('v2.1.0 版本一致：package.json / APP_VERSION / 关于页逐字对齐', () => {
  const pkg = JSON.parse(read('package.json'));
  const comp = read('renderer/companion/companion.js');
  const version = pkg.version;
  assert.equal(version, '4.9.0', 'package.json 版本应与应用当前版本一致');
  assert.ok(comp.includes(`const APP_VERSION = '${version}';`), '关于页版本必须与 package.json 逐字一致');
  assert.ok(comp.includes("setKv('版本', APP_VERSION)"), '关于页须显示当前版本');
});

test('v2.1.0 QA 钩子：暴露手机内应用状态与三个应用的数据视图', () => {
  const comp = read('renderer/companion/companion.js');
  for (const key of ['app:', 'appStack:', 'openApp:', 'closeApp:', 'back:',
    'chat:', 'sendChat,', 'todos:', 'refreshTodos,', 'settings:', 'setDetail:', 'openSetDetail',
    'music:', 'wallpaper:', 'role:']) {
    assert.ok(comp.includes(key), `QA 钩子缺少 ${key}`);
  }
});

// ───────────────────────── v2.8.0：UI 美化增量 ─────────────────────────

test('文件拖到桌宠：打开手机聊天并显示本地文件卡片', () => {
  const ipc = read('main/ipc.js');
  const comp = read('renderer/companion/companion.js');
  const share = ipc.match(/handle\(IPC\.DOC_SHARE,[\s\S]*?\n  \}\);/);
  assert.ok(share, '应能定位 DOC_SHARE handler');
  assert.match(share[0], /openCompanion\('phone'\)/);
  assert.ok(!share[0].includes("winMgr.openPanel('chat')"), '不应再跳到旧聊天面板');
  assert.match(share[0], /COMPANION_NAVIGATE, \{ tab: 'phone', app: 'chat' \}/);
  assert.match(share[0], /webContents\.send\(IPC\.DOC_SHARED, meta\)/);
  assert.match(comp, /onDocShared\?\.\(\(doc\) =>/);
  assert.match(comp, /attachment: true/);
  assert.match(comp, /data-chat-file=/);
});

test('v2.8.0 成就页返回键：DOM 存在且接线回手机桌面', () => {
  const html = read('renderer/companion/companion.html');
  const js = read('renderer/companion/companion.js');
  assert.ok(html.includes('id="achv-back"'), '成就页应有返回按钮 #achv-back');
  assert.ok(html.includes('data-achv-tab="dungeon"'), '成就双 Tab 不得移除');
  assert.ok(js.includes("$('#achv-back')?.addEventListener('click', () => setTab('phone'))"), '返回键应回手机桌面');
});

test('v2.8.0 陪伴窗固定尺寸 + 四角圆角：resizable:false + 无最大化按钮 + border-radius', () => {
  const tools = read('main/tools.js');
  const html = read('renderer/companion/companion.html');
  const css = read('renderer/companion/companion.css');
  const body = tools.match(/function openCompanion\(tab\) \{[\s\S]*?\n  \}/);
  assert.ok(body, '应能定位 openCompanion');
  assert.match(body[0], /resizable: false/, '手机必须固定尺寸');
  assert.ok(!html.includes('id="win-max"'), '最大化按钮必须移除');
  assert.match(css, /html, body \{[\s\S]*?border-radius: 14px/, '根容器需平滑圆角');
  assert.match(css, /\.companion-root \{[\s\S]*?border-radius: 14px/, '内容容器需平滑圆角');
  assert.ok(!/background:\s*transparent/.test(css.match(/html, body \{[\s\S]*?\}/)[0]), '不得启用透明底色（防残影）');
});

test('v2.8.0 五个工具窗自绘标题栏：frame:false + ui-winbar 结构 + 三按钮接线', () => {
  const tools = read('main/tools.js');
  const windows = read('main/windows.js');
  const ipc = read('main/ipc.js');
  const defs = [
    ['paint', 'renderer/paint/paint.html', 'renderer/paint/paint.css', 'renderer/paint/paint.js', 'Buddy Studio · 画板'],
    ['video', 'renderer/video/video.html', 'renderer/video/video.css', 'renderer/video/video.js', 'Buddy Studio · 剪辑'],
    ['game', 'renderer/game/game.html', 'renderer/game/game.css', 'renderer/game/game.js', '雷霆战机'],
    ['dungeon', 'renderer/dungeon/dungeon.html', 'renderer/dungeon/dungeon.css', 'renderer/dungeon/dungeon.js', '地牢探险 · 星核之渊'],
    ['editor', 'renderer/cutout-editor/editor.html', 'renderer/cutout-editor/editor.css', 'renderer/cutout-editor/editor.js', '抠图工作台']
  ];
  const openBody = tools.match(/function openTool\(tool\) \{[\s\S]*?\n  \}/);
  assert.ok(openBody && /frame: false/.test(openBody[0]), '工具窗必须无框');
  assert.match(tools, /getToolWindow\(tool\)/, '工具窗 getter 必须存在');
  const editorBody = windows.match(/function createEditorWindow\(options = \{\}\) \{[\s\S]*?\n  \}/);
  assert.ok(editorBody && /frame: false/.test(editorBody[0]), '抠图工作台必须无框');
  assert.match(ipc, /function resolveControlWindow\(/, '窗口控制 target 解析函数必须存在');
  assert.match(ipc, /name === 'editor'/, 'editor 必须在白名单内');
  assert.match(ipc, /ids\.includes\(name\)/, '工具窗 target 必须白名单校验');
  for (const [id, htmlPath, cssPath, jsPath, title] of defs) {
    const html = read(htmlPath), css = read(cssPath), js = read(jsPath);
    assert.ok(html.includes(`class="ui-winbar" data-win="${id}"`), `${id} 缺少自绘标题栏`);
    assert.ok(html.includes(title), `${id} 标题文字缺失`);
    for (const cls of ['ui-winbar-brand', 'ui-winbar-spacer', 'ui-win-min', 'ui-win-max', 'ui-win-close']) {
      assert.ok(html.includes(cls), `${id} 标题栏缺少 ${cls}`);
    }
    assert.match(css, /\.ui-winbar \{[\s\S]*?background: linear-gradient/, `${id} 标题栏需科技风渐变`);
    assert.match(css, /\.ui-winbar-spacer \{[\s\S]*?-webkit-app-region: drag/, `${id} 标题栏需可拖拽`);
    assert.match(js, /bindUiWinbar/, `${id} 需接线窗口按钮`);
    assert.match(js, /\{ target \}/, `${id} 需传 target 给窗口控制`);
    assert.match(js, /typeof document\.querySelector !== 'function'/, `${id} 接线需在无 DOM 环境下降级`);
  }
});

// ───────────────────────── v3.6.0：联机对战入口布局契约 ─────────────────────────

test('v3.6.0 联机入口：桌面只放紧凑 launcher，完整大厅走手机内全屏 #app-pvp', () => {
  const js = read('renderer/companion/companion.js');
  const html = read('renderer/companion/companion.html');
  const pvpCss = read('renderer/pvp/pvp-ui.css');

  // ① 旧回归：不得再把大表单 appendChild 到 .phone-shell 末尾（挤掉 .phone-grid-wrap）。
  const fn = js.match(/async function mountPvpCard\(\)[\s\S]*?\n}/);
  assert.ok(fn, '未找到 mountPvpCard');
  assert.ok(!/shell\.appendChild\(slot\)/.test(fn[0]), '不得再把联机卡片追加到导航栏之后');
  assert.ok(!/pvp-card/.test(fn[0]), '不得再创建 #pvp-card 桌面大卡片');

  // ② launcher 插在 .phone-grid-wrap 内、#phone-grid 之前；全屏大厅挂 #pvp-lobby-root。
  assert.match(fn[0], /querySelector\('\.phone-grid-wrap'\)/);
  assert.match(fn[0], /querySelector\('#phone-grid'\)/);
  assert.match(fn[0], /gridWrap\.insertBefore\(launcher, grid\)/);
  assert.match(fn[0], /mountPvpEntry\(view\.lobbyRoot\)/);
  assert.match(fn[0], /shell\.appendChild\(view\.root\)/);
  assert.match(fn[0], /openPhoneApp\('pvp'\)/);
  assert.match(fn[0], /result\.mounted/, '必须以 result.mounted 作为插入前提');

  // ③ 路由白名单 + 动态视图缺失时不得进路由。
  const appsLine = js.match(/const PHONE_APPS = Object\.freeze\(\[[^\]]*\]\);/);
  assert.ok(appsLine && /'pvp'/.test(appsLine[0]), 'PHONE_APPS 必须含 pvp');
  assert.match(js, /if \(!view\) return;/, '动态视图缺失时 openPhoneApp 必须直接返回');
  assert.match(js, /function bindAppGestureBar\(bar\)/, '手势栏绑定需可复用（动态视图晚于 bindEvents）');

  // ④ 桌面槽位不受影响：renderPhone 仍只重绘 #phone-grid，launcher 不占 phone.slots。
  const renderPhone = js.match(/function renderPhone\(\)[\s\S]*?\n}/);
  assert.ok(renderPhone, '未找到 renderPhone');
  assert.match(renderPhone[0], /grid\.innerHTML = parts\.join\(''\)/, 'renderPhone 只重绘 #phone-grid');
  assert.ok(!/pvp-launcher/.test(renderPhone[0]), 'renderPhone 不得删除 launcher');

  // ⑤ 样式全部在外部 CSS（companion.html 已引用 pvp-ui.css），无内联样式。
  assert.match(html, /<link rel="stylesheet" href="\.\.\/pvp\/pvp-ui\.css" \/>/);
  assert.match(pvpCss, /\.pvp-launcher \{[\s\S]*?height: 60px;/);
  assert.match(pvpCss, /\.app-pvp \{/);
});

test('v3.6.8 待办界面：分区排版 + 下拉弹层可读', () => {
  const html = read('renderer/companion/companion.html');
  const css = read('renderer/companion/companion.css');
  const comp = read('renderer/companion/companion.js');
  const panelCss = read('renderer/panel/panel.css');

  assert.ok(html.includes('todo-card'), '待办必须拆成分区卡片');
  assert.ok(html.includes('todo-card-title'), '每个分区必须有标题');
  assert.ok(html.includes('todo-field'), '分类 / 子分类 / 时间必须带字段标签');
  assert.ok(html.includes('id="todo-due-clear"'), '清空时间按钮必须保留');

  // 原生下拉弹层必须显式声明背景与文字颜色，否则 Windows 会画成白底浅字、完全看不清。
  assert.match(css, /\.todo-opts select option[^{]*\{[^}]*background:[^}]*color:/,
    '陪伴中心待办下拉选项必须显式配色');
  assert.match(panelCss, /\.todo-form-v2 \.todo-meta select option[^{]*\{[^}]*background:[^}]*color:/,
    '面板待办下拉选项同样必须显式配色');

  assert.match(comp, /subSelect\.closest\('\.todo-field'\)/, '无子分类时必须隐藏整个字段而不是只藏 select');
  assert.ok(comp.includes('textContent = `${label} (${visible.length})`'), '计数必须跟随当前筛选');
});

test('v3.6.9 界面画风：六套画风齐备、默认 cyber、切换走 themeSet 且不改配色', () => {
  const js = read('renderer/companion/companion.js');
  const css = read('renderer/companion/companion.css');
  const html = read('renderer/companion/companion.html');
  const constants = read('main/constants.js');
  const service = read('main/theme-service.js');

  // ① 渲染层与主进程白名单必须逐字一致（否则设置页会出现点不动的画风）。
  const ids = ['cyber', 'guofeng', 'anime', 'pixel', 'minimal', 'vapor'];
  for (const id of ids) {
    assert.ok(js.includes(`'${id}',`), `companion.js 缺少画风 ${id}`);
    assert.ok(css.includes(`html[data-style="${id}"]`), `companion.css 缺少画风 ${id} 的样式层`);
  }
  assert.match(constants, /const UI_STYLES = Object\.freeze\(\['cyber', 'guofeng', 'anime', 'pixel', 'minimal', 'vapor'\]\)/);
  assert.match(constants, /const DEFAULT_UI_STYLE = 'cyber'/);

  // ② 默认画风必须写在 HTML 上，避免首屏闪烁。
  assert.match(html, /<html lang="zh-CN" data-style="cyber">/);

  // ③ cyber 层必须已被作用域化：不得再有裸 .win-bar 覆盖（否则别的画风会被它压住）。
  const cyberLayer = css.slice(css.indexOf('v3.6.0：科技炫彩'));
  assert.ok(!/^\.win-bar\s*\{/m.test(cyberLayer), 'cyber 层必须挂 html[data-style="cyber"]');

  // ④ 画风切换只传 style，不得带 colors（否则 preset 会被打成 custom、配色被覆盖）。
  assert.match(js, /window\.buddyAPI\.themeSet\(\{ style \}\)/);
  assert.match(js, /const uiStyleBtn = event\.target\.closest\('\[data-set-style\]'\)/);

  // ⑤ 主题服务必须白名单校验并持久化 style，且只传 style 时不改 preset。
  assert.match(service, /UI_STYLES\.includes\(theme\.style\) \? theme\.style : DEFAULT_UI_STYLE/);
  assert.match(service, /const style = typeof input\.style === 'string' && UI_STYLES\.includes\(input\.style\)/);
  assert.match(service, /return \{ colors, preset, style, hasBackground: enabled, revision \};/);

  // ⑥ 性能红线：新增画风层不得引入 backdrop-filter / filter: blur。
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!/backdrop-filter/.test(stripped), '画风层不得使用 backdrop-filter');
  assert.ok(!/filter:\s*(blur|drop-shadow)/.test(stripped), '画风层不得使用 filter: blur / drop-shadow');
});

test('v3.6.9 待办快捷启动：手机版必须具备弹层、映射与下载进度', () => {
  const js = read('renderer/companion/companion.js');
  const css = read('renderer/companion/companion.css');

  assert.match(js, /const TODO_LAUNCH_MAP = Object\.freeze\(\{/, '必须有分类+子分类 → 便携方式映射');
  for (const key of ['work:画图', 'work:视频', 'work:表格', 'game:我的世界']) {
    assert.ok(js.includes(`'${key}'`), `映射缺少 ${key}`);
  }
  assert.match(js, /async function toggleTodoLaunch\(item\)/, '必须有快捷启动弹层');
  assert.match(js, /window\.buddyAPI\.appsDetect\(\)/, '必须检测本机软件');
  assert.match(js, /window\.buddyAPI\.toolOpen\(/, '必须能打开内置工具');
  assert.match(js, /window\.buddyAPI\.appsOpen\(/, '必须能启动本机软件');
  assert.match(js, /window\.buddyAPI\.gameDownload\(/, '必须能走官方下载');
  assert.match(js, /onGameDownloadProgress/, '必须监听下载进度');
  assert.match(js, /data-todo-action="launch"/, '列表项必须渲染启动按钮');
  assert.match(js, /data-todo-launch=/, '弹层按钮必须带 data-todo-launch');

  // 样式必须存在，否则弹层会没有边框与排版。
  assert.match(css, /\.todo-launch-pop \{/);
  assert.match(css, /\.todo-launch-opts button \{/);
});

test('v3.6.9 画风持久化：store.normalizeTheme 必须保留 style（否则画风存不下来）', () => {
  const store = read('main/store.js');
  // 真机验收抓到的缺陷：setSettings 用 normalizeTheme 重建 theme，漏了 style 就丢。
  assert.match(store, /UI_STYLES\.includes\(source\.style\) \? source\.style : DEFAULT_UI_STYLE/,
    'normalizeTheme 必须归一化并保留 style');
  assert.match(store, /UI_STYLES,\s*\n\s*DEFAULT_UI_STYLE\s*\n\} = require\('\.\/constants'\)/,
    'store 必须从 constants 引入画风白名单');
});

test('v3.6.9 联机入口卡片必须跟随画风（手机桌面常驻卡片）', () => {
  const css = read('renderer/companion/companion.css');
  for (const id of ['guofeng', 'anime', 'pixel', 'minimal', 'vapor']) {
    assert.ok(css.includes(`html[data-style="${id}"] .pvp-launcher {`),
      `画风 ${id} 必须覆盖 .pvp-launcher，否则手机桌面会有一块不跟随画风`);
    assert.ok(css.includes(`html[data-style="${id}"] .pvp-launcher-title`),
      `画风 ${id} 必须覆盖联机卡片标题文字颜色`);
    assert.ok(css.includes(`html[data-style="${id}"] .pvp-launcher-state`),
      `画风 ${id} 必须覆盖联机状态胶囊`);
  }
});
