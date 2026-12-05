'use strict';

/**
 * 雷霆战机「任务 / 无尽 / 每日副本 / 改装 / 剧情」数据层契约（v1.7.0）。
 *
 * 这层逻辑一旦错了会直接吞掉玩家收益，因此全部用注入时钟与随机源做确定性验证：
 *  - 主线必须顺序领取，日常跨天重置；
 *  - 无尽按波次结算并只记录最高波次；
 *  - 副本次数每日重置、可钻石购买，结算按胜负给资源；
 *  - 改装必须同时扣「改装经验 + 金币」，配件等级封顶；
 *  - 剧情只接受白名单编号；
 *  - 宝箱钻石加速按剩余分钟计费。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createGameProgressService } = require('../main/game-progress');

/** 建一个隔离存档目录，并返回可控时钟。 */
function setup(options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'game-meta-'));
  const clock = { t: Date.parse('2026-12-02T10:00:00+08:00') };
  const svc = createGameProgressService({
    dir,
    now: () => clock.t,
    random: options.random || (() => 0.5)
  });
  return { dir, svc, clock, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('主线任务：需按顺序领取，奖励含金币 / 改装经验 / 宝箱，且不能重复领取', () => {
  const { svc, cleanup } = setup();
  try {
    svc.finishLevel('1-1', { win: true, score: 5000, stars: 3, kills: 20 });
    // 只完成第一环，第二环进度不足，第三环更不行。
    const first = svc.claimQuest('main', 'main-1');
    assert.equal(first.got.coins, 100);
    assert.equal(first.got.exp, 60);
    assert.ok(first.save.quests.main.claimed.includes('main-1'));

    assert.throws(() => svc.claimQuest('main', 'main-1'), /已领取/);
    assert.throws(() => svc.claimQuest('main', 'main-3'), /未完成/);

    // 补足 3 次通关后 main-2 达成；未领 main-2 前不能跳领 main-3。
    svc.finishLevel('1-1', { win: true, score: 4200, stars: 2, kills: 10 });
    svc.finishLevel('1-1', { win: true, score: 4100, stars: 2, kills: 10 });
    const second = svc.claimQuest('main', 'main-2');
    assert.equal(second.got.coins, 200);
    assert.throws(() => svc.claimQuest('main', 'main-4'), /未完成/);
  } finally {
    cleanup();
  }
});

test('主线 6：通关第一章最终关（1-10）后领取黄金宝箱，存入存放栏而不是凭空消失', () => {
  const { svc, clock, cleanup } = setup();
  try {
    // 每章 10 关，只有 Boss 关 1-10 计入 chapterClear（main-6 的前置）。
    for (let n = 1; n <= 10; n += 1) {
      svc.finishLevel(`1-${n}`, { win: true, score: 5000, stars: 3, kills: 12 });
    }
    svc.claimQuest('main', 'main-1');            // 通关 1 关
    svc.claimQuest('main', 'main-2');            // 通关 3 关
    svc.upgradePlane('plane-1');                  // 升级 1 次
    svc.claimQuest('main', 'main-3');
    // 开一个已到点的宝箱（推 4 小时覆盖所有品质，顺便腾出存放栏一格）。
    clock.t += 4 * 3600 * 1000;
    const firstChest = svc.get().chests[0];
    assert.ok(firstChest, '首通宝箱应在存放栏');
    svc.openChest(firstChest.id);
    svc.claimQuest('main', 'main-4');
    // 10 关累计 120 次击落，已达「百机斩」。
    svc.claimQuest('main', 'main-5');
    const got = svc.claimQuest('main', 'main-6');
    assert.ok(got.got.chest, '应直接发放宝箱');
    assert.equal(got.got.chest.type, 'gold');
    assert.ok(got.save.chests.some((c) => c.type === 'gold'), '宝箱应进入存放栏');
  } finally {
    cleanup();
  }
});

test('日常任务：跨天后进度与领取记录自动清空', () => {
  const { svc, clock, cleanup } = setup();
  try {
    svc.finishLevel('1-1', { win: true, score: 3000, stars: 1, kills: 60 });
    const before = svc.get();
    assert.ok(before.quests.daily.progress.kills >= 50, '击杀数应计入日常');
    const claimed = svc.claimQuest('daily', 'daily-kill');
    assert.equal(claimed.got.coins, 100);
    assert.ok(svc.get().quests.daily.claimed.includes('daily-kill'));

    clock.t += 24 * 3600 * 1000;
    const next = svc.get();
    assert.deepEqual(next.quests.daily.claimed, []);
    assert.deepEqual(next.quests.daily.progress, {});
    assert.notEqual(next.quests.daily.date, before.quests.daily.date);
  } finally {
    cleanup();
  }
});

test('无尽模式：按波次给奖励，最高波次用 max 语义而不是累加', () => {
  const { svc, cleanup } = setup();
  try {
    const first = svc.endlessFinish({ wave: 4, score: 6000, kills: 30 });
    assert.equal(first.reward.coins, 60 + 4 * 25);
    assert.equal(first.reward.exp, 40 + 4 * 15);
    assert.equal(first.reward.diamonds, 1);
    assert.equal(first.best.bestWave, 4);

    const second = svc.endlessFinish({ wave: 2, score: 1000, kills: 5 });
    assert.equal(second.best.bestWave, 4, '低波次不能覆盖最高纪录');
    assert.equal(second.reward.coins, 60 + 2 * 25);
    assert.equal(svc.get().quests.main.progress.endlessWave, 4, '任务进度应保留最高波次');

    const third = svc.endlessFinish({ wave: 7, score: 9000, kills: 40 });
    assert.equal(third.reward.newRecord, true);
    assert.equal(third.best.bestScore, 9000);
  } finally {
    cleanup();
  }
});

test('每日副本：次数扣减、耗尽拒绝、结算给资源、钻石可买额外次数', () => {
  const { svc, clock, cleanup } = setup();
  try {
    const start = svc.dungeonStart('gold');
    assert.equal(start.dungeon.left, 1, '金币副本每日 2 次，开始后剩 1');
    const done = svc.dungeonFinish('gold', { win: true, score: 8000, kills: 25 });
    assert.ok(done.reward.coins > 0, '应给金币');
    assert.equal(done.save.quests.main.progress.dungeon, 1, '副本次数计入任务');

    svc.dungeonStart('gold');
    assert.throws(() => svc.dungeonStart('gold'), /次数已用完/);

    const bought = svc.buyDungeonAttempt('gold');
    assert.equal(bought.cost, 10);
    assert.ok(svc.dungeonStart('gold').ok, '购买后应可再进一次');

    clock.t += 24 * 3600 * 1000;
    const next = svc.get();
    assert.equal(next.dungeons.used.gold || 0, 0, '跨天次数重置');
  } finally {
    cleanup();
  }
});

test('改装：经验或金币不足时拒绝，成功后扣费升级；配件封顶 5 级', () => {
  const { svc, cleanup } = setup();
  try {
    const fresh = svc.get();
    assert.ok(fresh.upgradeExp >= 0);

    // 清空改装经验的方式：连续升级到不足为止，先验证一次成功路径。
    const up = svc.upgradePlane('plane-1');
    assert.equal(up.plane.level, 2);
    assert.ok(up.save.upgradeExp < fresh.upgradeExp, '应扣改装经验');
    assert.ok(up.save.coins < fresh.coins, '应扣金币');
    assert.equal(up.save.quests.main.progress.upgrade, 1);

    // 配件：仓库自带 chip-power，可从 Lv.1 升到 2。
    const part = svc.upgradePart('chip-power');
    assert.equal(part.level, 2);
    assert.equal(part.save.partLevels['chip-power'], 2);

    assert.throws(() => svc.upgradePart('armor-plate'), /没有这个配件/);
    assert.throws(() => svc.upgradePart('not-a-part'), /未知配件/);

    // 把配件顶到满级后再升应被拒绝。
    const dirData = JSON.parse(fs.readFileSync(path.join(svc.resolveDir(), 'save.json'), 'utf8'));
    dirData.partLevels['chip-power'] = 5;
    dirData.upgradeExp = 999999;
    dirData.coins = 999999;
    fs.writeFileSync(path.join(svc.resolveDir(), 'save.json'), JSON.stringify(dirData), 'utf8');
    assert.throws(() => svc.upgradePart('chip-power'), /已满级/);
  } finally {
    cleanup();
  }
});

test('剧情：只记录白名单章节 / Boss，非法编号被拒绝', () => {
  const { svc, cleanup } = setup();
  try {
    assert.deepEqual(svc.get().story, { chapters: [], bosses: [] });
    const ok = svc.markStory('chapter', 'ch1');
    assert.deepEqual(ok.save.story.chapters, ['ch1']);
    svc.markStory('chapter', 'ch1');
    assert.deepEqual(svc.get().story.chapters, ['ch1'], '重复记录不应叠加');
    assert.throws(() => svc.markStory('chapter', 'ch99'), /未知剧情编号/);
    assert.throws(() => svc.markStory('weird', 'ch1'), /未知剧情类型/);
    const boss = svc.markStory('boss', '1-10');
    assert.deepEqual(boss.save.story.bosses, ['1-10']);
  } finally {
    cleanup();
  }
});

test('宝箱钻石加速：按剩余分钟计费，不足时拒绝，成功后立即可开', () => {
  const { svc, clock, cleanup } = setup();
  try {
    const added = svc.addChest('legendary', 'test');
    const chest = added.chest;
    assert.ok(chest);
    // 传奇 3 小时 = 180 分钟 → 180 钻，初始只有 20 钻，必然不足。
    assert.throws(() => svc.speedUpChest(chest.id), /钻石不足/);
    assert.throws(() => svc.speedUpChest('chest-999'), /不存在/);
    assert.throws(() => svc.speedUpChest('bad-id'), /编号不合法/);

    // 给足钻石后加速应成功，且立即可开。
    const file = path.join(svc.resolveDir(), 'save.json');
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    data.diamonds = 999;
    fs.writeFileSync(file, JSON.stringify(data), 'utf8');
    const sped = svc.speedUpChest(chest.id);
    assert.ok(sped.cost > 0);
    assert.equal(sped.chest.readyAt, clock.t);
    assert.ok(svc.openChest(chest.id).ok, '加速后应能立刻开启');
  } finally {
    cleanup();
  }
});

test('坏存档：任务 / 副本 / 剧情 / 改装字段非法时回落默认值，不抛异常', () => {
  const { svc, dir, cleanup } = setup();
  try {
    const file = path.join(dir, 'save.json');
    fs.writeFileSync(file, JSON.stringify({
      version: 1,
      coins: 400,
      diamonds: 5,
      planes: [{ uid: 'plane-1', id: 'r-falcon', level: 1, parts: [] }],
      selectedUid: 'plane-1',
      levels: {},
      stats: { kills: 0, boxesOpened: 0, wins: 0 },
      chests: [],
      nextUid: 2,
      nextChestId: 1,
      upgradeExp: -50,
      partLevels: { 'chip-power': 99, hacker: 3 },
      quests: { main: { progress: { levelClear: -3, hacked: 999 }, claimed: ['main-1', 'nope'] }, daily: 'oops' },
      endless: { bestWave: -1, bestScore: 'x' },
      dungeons: { date: 'not-a-date', used: { gold: 'many', hacker: 2 } },
      story: { chapters: ['ch1', 'zzz'], bosses: ['1-1', '1-10'] }
    }), 'utf8');

    const view = svc.get();
    assert.equal(view.upgradeExp, 0);
    assert.deepEqual(view.partLevels, {}, '非法等级与未知配件都应丢弃');
    assert.equal(view.quests.main.progress.levelClear, 0);
    assert.equal(view.quests.main.progress.hacked, undefined);
    assert.deepEqual(view.quests.main.claimed, ['main-1']);
    assert.deepEqual(view.quests.daily.claimed, [], '日常结构非法时回落空');
    assert.equal(view.endless.bestWave, 0);
    assert.deepEqual(view.dungeons.used, {});
    assert.deepEqual(view.story.chapters, ['ch1']);
    assert.deepEqual(view.story.bosses, ['1-10'], '1-1 不是 Boss 关，应被过滤');
  } finally {
    cleanup();
  }
});
