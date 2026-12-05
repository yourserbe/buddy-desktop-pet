'use strict';

/**
 * 雷霆战机「飞机图鉴 / 三章剧情 / 章节推进」数据层契约（v1.8.0）。
 *
 * 重点守住两件事：
 *  - 图鉴记录的是「曾获得」，合成消耗掉的机型不能从图鉴里消失；
 *  - 新增章节必须自带完整剧情与 Boss 简报，否则 Boss 战前会开天窗。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  createGameProgressService, CHAPTERS, LEVEL_CHESTS, MAIN_QUESTS, LEVEL_IDS
} = require('../main/game-progress');

/** 建一个隔离存档目录，并返回可控时钟。 */
function setup(options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'game-codex-'));
  const clock = { t: Date.parse('2026-12-02T10:00:00+08:00') };
  const svc = createGameProgressService({
    dir,
    now: () => clock.t,
    random: options.random || (() => 0.5)
  });
  return { dir, svc, clock, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('六章结构：每章 10 关、编号连续，第 10 关都是 Boss 关', () => {
  assert.equal(CHAPTERS.length, 6);
  for (const [index, chapter] of CHAPTERS.entries()) {
    assert.equal(chapter.levels.length, 10, `${chapter.id} 应有 10 关`);
    const prefix = `${index + 1}-`;
    assert.deepEqual(chapter.levels.map((lv) => lv.id),
      Array.from({ length: 10 }, (_, i) => `${prefix}${i + 1}`));
    assert.equal(chapter.levels[9].boss, true, `${chapter.id} 第十关必须是 Boss 关`);
    assert.equal(chapter.levels.slice(0, 9).filter((lv) => lv.boss).length, 0, '前九关不应有 Boss');
    // 难度必须递增，避免后续章节比第一章还软。
    assert.ok(chapter.levels[9].hp > chapter.levels[0].hp, `${chapter.id} 关底难度应更高`);
  }
  assert.equal(LEVEL_IDS.size, 60, '6 章 × 10 关全部进白名单');
});

test('每章剧情与 Boss 简报齐全：台词 5 句以上、特性 3 条、技能 3 个、打法 4 条、对话 4 句', () => {
  for (const chapter of CHAPTERS) {
    assert.ok(chapter.story, `${chapter.id} 缺少 story`);
    assert.ok(chapter.story.intro.length >= 5, `${chapter.id} 开场台词太少`);
    const boss = chapter.story.boss;
    assert.ok(boss, `${chapter.id} 缺少 Boss 简报`);
    assert.equal(boss.levelId, chapter.levels[9].id, `${chapter.id} Boss 简报应挂第 10 关`);
    assert.ok(boss.name && boss.title && boss.hp, `${chapter.id} Boss 缺少名称 / 称号 / 耐久`);
    assert.ok(boss.traits.length >= 3, `${chapter.id} Boss 特性不足`);
    assert.ok(boss.skills.length >= 3, `${chapter.id} Boss 技能不足`);
    assert.ok(boss.tips.length >= 4, `${chapter.id} Boss 打法要点不足`);
    assert.ok(boss.dialogue.length >= 4, `${chapter.id} 战前对话不足`);
    // 台词只允许 robot / pet / boss 三个说话人，渲染层按这三种取头像。
    for (const line of chapter.story.intro.concat(boss.dialogue)) {
      assert.ok(['robot', 'pet', 'boss'].includes(line.who), `未知说话人 ${line.who}`);
      assert.ok(line.text.length >= 2, '台词不能为空');
    }
  }
});

test('剧情有递进：信号 → 星核 → 星门 → 余烬 → 归档 → 原点', () => {
  const text = CHAPTERS.map((ch) => ch.story.intro.map((line) => line.text).join('')).join('');
  for (const key of ['信号', '星核', '星门', '余烬', '归档', '回放', '原点']) {
    assert.match(text, new RegExp(key), `剧情应回收「${key}」线索`);
  }
});

test('所有首通宝箱映射都指向真实关卡，且品质合法', () => {
  const valid = new Set(['bronze', 'silver', 'gold', 'diamond', 'legendary']);
  for (const [levelId, chest] of Object.entries(LEVEL_CHESTS)) {
    assert.ok(LEVEL_IDS.has(levelId), `${levelId} 不是合法关卡`);
    assert.ok(valid.has(chest), `${levelId} 的宝箱品质非法`);
  }
  // 每关都要有宝箱，不能出现首通什么都没给。
  for (const chapter of CHAPTERS) {
    for (const level of chapter.levels) {
      assert.ok(LEVEL_CHESTS[level.id], `${level.id} 缺少首通宝箱`);
    }
  }
});

test('图鉴：新档只记录初始机型，开箱获得新机型后自动进图鉴', () => {
  const { svc, cleanup } = setup();
  try {
    assert.deepEqual(svc.get().codex, ['r-falcon']);
    // random 固定 0.5 → 普通宝箱抽到 R 池第二架「麻雀」。
    const opened = svc.openBox('normal', 'coin');
    assert.ok(opened.save.planes.some((p) => p.id === 'r-sparrow'), '开箱应获得麻雀');
    assert.ok(opened.save.codex.includes('r-sparrow'), '新机型应写入图鉴');
    assert.ok(opened.save.codex.includes('r-falcon'), '初始机型保留');
  } finally {
    cleanup();
  }
});

test('图鉴记录「曾获得」：合成消耗掉机型后仍然保留在 codex 里', () => {
  const { svc, cleanup } = setup();
  try {
    const base = svc.get();
    // 直接构造一份「图鉴里有两架 UR，但机库只剩初始机」的存档，模拟合成后的状态。
    const normalized = svc.normalizeSave({
      ...base,
      planes: [{ uid: 'plane-1', id: 'r-falcon', level: 1, parts: [] }],
      codex: ['r-falcon', 'ur-dragon', 'mech-titan', 'not-a-plane']
    });
    assert.deepEqual(normalized.codex.sort(), ['mech-titan', 'r-falcon', 'ur-dragon']);
    assert.ok(!normalized.codex.includes('not-a-plane'), '非法机型应被过滤');
  } finally {
    cleanup();
  }
});

test('旧存档没有 codex 字段也能正常读，并按机库补全', () => {
  const { svc, cleanup } = setup();
  try {
    const base = svc.get();
    const normalized = svc.normalizeSave({
      ...base,
      codex: undefined,
      planes: [{ uid: 'plane-1', id: 'sr-lightning', level: 3, parts: [] }]
    });
    assert.deepEqual(normalized.codex, ['sr-lightning']);
  } finally {
    cleanup();
  }
});

test('章节推进：打赢第二章 Boss 后「熔岩尽头」可领，第三章 Boss 解锁「星门彼端」', () => {
  const { svc, clock, cleanup } = setup();
  try {
    const chapterClearQuest = MAIN_QUESTS.find((q) => q.id === 'main-10');
    assert.equal(chapterClearQuest.type, 'chapterClear');
    assert.equal(chapterClearQuest.count, 2);

    // 依次打通前两章各 10 关，只有最终 Boss 关（1-10 / 2-10）计入 chapterClear。
    for (const ch of [1, 2]) {
      for (let n = 1; n <= 10; n += 1) {
        svc.finishLevel(`${ch}-${n}`, { win: true, score: 8000, stars: 3, kills: 20 });
      }
    }
    let save = svc.get();
    assert.equal(save.quests.main.progress.chapterClear, 2);
    assert.ok(save.levelsByDifficulty.normal['2-10'].cleared, '普通档第二章 Boss 关（2-10）应记录通关');
    assert.ok(save.levels['2-10'].cleared, '兼容镜像 levels 也应同步');

    // 补齐其它主线前置：改装 3 次、开 1 个宝箱、无尽第 5 波、副本 3 次。
    svc.upgradePlane('plane-1');
    svc.upgradePlane('plane-1');
    svc.upgradePlane('plane-1');
    clock.t += 4 * 3600 * 1000;
    const chest = svc.get().chests[0];
    assert.ok(chest, '首通宝箱应在存放栏');
    svc.openChest(chest.id);
    svc.endlessFinish({ wave: 5, score: 6000, kills: 40 });
    for (const type of ['gold', 'exp', 'gold']) {
      svc.dungeonStart(type);
      svc.dungeonFinish(type, { win: true, score: 8000, kills: 20 });
    }

    // 前 9 环必须依次领取（中途任一环没完成就会卡住，这里应全部可领）。
    for (const q of MAIN_QUESTS.slice(0, 9)) {
      const progress = svc.get().quests.main.progress[q.type] || 0;
      assert.ok(progress >= q.count, `${q.id} 进度不足：${progress}/${q.count}`);
      svc.claimQuest('main', q.id);
    }
    // 前面几环也发过宝箱，先把存放栏腾空再领，避免奖励被折算成货币。
    clock.t += 4 * 3600 * 1000;
    for (const item of svc.get().chests.map((c) => c.id)) svc.openChest(item);
    const got = svc.claimQuest('main', 'main-10');
    assert.equal(got.got.chest.type, 'gold');
    assert.ok(got.save.chests.some((c) => c.type === 'gold'));

    // 打完第三章最终关（3-10），chapterClear = 3，main-11 的宝箱是传奇。
    for (let n = 1; n <= 10; n += 1) {
      svc.finishLevel(`3-${n}`, { win: true, score: 9000, stars: 3, kills: 24 });
    }
    assert.equal(svc.get().quests.main.progress.chapterClear, 3);
    assert.equal(MAIN_QUESTS.find((q) => q.id === 'main-11').rewards.chest, 'legendary');
  } finally {
    cleanup();
  }
});
