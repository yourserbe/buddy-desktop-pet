'use strict';

/**
 * 雷霆战机 v1.7.0 UI 契约：任务 / 剧情 / Boss 简报 / 无尽 / 副本 / 改装。
 *
 * 这轮功能大多是「入口 + 文案 + 模式开关」，一旦被后续重构删掉，玩家会直接看不到内容，
 * 所以用静态契约把关键节点钉住（真机链路由 qa-smoke 覆盖）。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const html = read('renderer/game/game.html');
const js = read('renderer/game/game.js');
const css = read('renderer/game/game.css');
const { CHAPTERS, MAIN_QUESTS, DAILY_QUESTS, DUNGEONS } = require('../main/game-progress');

test('主菜单有任务 / 无尽 / 副本三个入口，任务带可领取红点', () => {
  for (const id of ['home-quests', 'home-endless', 'home-dungeons', 'home-quests-badge']) {
    assert.match(html, new RegExp(`id="${id}"`), `缺少 #${id}`);
  }
  assert.match(js, /\$\('#home-quests'\)\?\.addEventListener\('click', \(\) => showScreen\('quests'\)\)/);
  assert.match(js, /\$\('#home-endless'\)\?\.addEventListener\('click', \(\) => showScreen\('endless'\)\)/);
  assert.match(js, /\$\('#home-dungeons'\)\?\.addEventListener\('click', \(\) => showScreen\('dungeons'\)\)/);
  assert.match(js, /function claimableQuestCount\(\)/, '应有可领取任务统计');
  assert.match(js, /badge\.classList\.toggle\('is-hidden', ready <= 0\)/, '无可领取时应隐藏红点');
});

test('任务页：主线 / 日常双页签、进度条与领取按钮', () => {
  for (const id of ['screen-quests', 'quest-list']) assert.match(html, new RegExp(`id="${id}"`), `缺少 #${id}`);
  assert.match(html, /data-quest-tab="main"/);
  assert.match(html, /data-quest-tab="daily"/);
  assert.match(js, /function renderQuests\(\)/);
  assert.match(js, /API\.gameAction\('claimQuest', \{ scope: btn\.dataset\.claimScope, questId: btn\.dataset\.quest \}\)/);
  assert.match(js, /quest-bar/, '应有进度条');
  assert.match(js, /前置未领/, '主线未领前置时应明确提示');
  assert.match(css, /\.quest-claim/, '领取按钮需有样式');
});

test('章节剧情：进入章节先播铁砧与桌宠对话，可跳过并可回顾', () => {
  for (const id of ['story-modal', 'story-avatar', 'story-speaker', 'story-text', 'story-next', 'story-skip', 'levels-story']) {
    assert.match(html, new RegExp(`id="${id}"`), `缺少 #${id}`);
  }
  assert.match(js, /function playStory\(/);
  assert.match(js, /\$\('#home-start'\)\?\.addEventListener\('click', \(\) => \{/, '开始闯关应先判断剧情');
  assert.match(js, /playStory\(chapter, \(\) => showScreen\('levels'\)\)/, '首次进入先播剧情再进关卡');
  assert.match(js, /storeStorySeen\('chapter', chapterId\)/, '看完应记录已读，避免每次进章节都弹');
  assert.match(js, /API\.gameAction\('storySeen', \{ kind, id \}\)/);
  // 桌宠一侧用账号名字，机甲 AI 固定为铁砧。
  assert.match(js, /铁砧 · 3D 机甲 AI/);
  assert.match(js, /account && account\.name/);
});

test('Boss 关：开战前展示属性 / 技能 / 打法 / 战前对话', () => {
  for (const id of ['boss-modal', 'boss-name', 'boss-traits', 'boss-skills', 'boss-tips', 'boss-dialogue', 'boss-fight']) {
    assert.match(html, new RegExp(`id="${id}"`), `缺少 #${id}`);
  }
  assert.match(js, /function showBossBrief\(/);
  assert.match(js, /if \(level\.boss && showBossBrief\(level\)\) return;/, 'Boss 关必须先看简报');
  assert.match(js, /\$\('#boss-fight'\)\?\.addEventListener\('click', /);
  assert.match(css, /\.boss-skills/);
  assert.match(css, /\.boss-tips/);
});

test('Boss 与章节剧情文案齐全（机器人 × 桌宠 × Boss 三方对话）', () => {
  const chapter = CHAPTERS[0];
  assert.ok(chapter.story, '第一章必须有剧情');
  const intro = chapter.story.intro;
  assert.ok(intro.length >= 5, `开场对话至少 5 句，实际 ${intro.length}`);
  const speakers = new Set(intro.map((line) => line.who));
  assert.ok(speakers.has('robot') && speakers.has('pet'), '开场必须是机器人与桌宠对话');
  for (const line of intro) assert.ok(line.text.length >= 10, '台词不能是占位符');

  const boss = chapter.story.boss;
  assert.equal(boss.levelId, '1-10');
  assert.ok(boss.skills.length >= 3, 'Boss 至少 3 个技能');
  assert.ok(boss.tips.length >= 3, 'Boss 至少 3 条打法要点');
  assert.ok(boss.traits.length >= 2, 'Boss 至少 2 条属性特性');
  assert.ok(boss.dialogue.length >= 4, 'Boss 战前对话至少 4 句');
  assert.ok(boss.dialogue.some((line) => line.who === 'boss'), '战前对话里必须有 Boss 说话');
  assert.ok(boss.dialogue.some((line) => line.who === 'pet'), '战前对话里必须有桌宠回应');
});

test('无尽模式：伪关卡 + 无限波次 + 逐波增强 + 独立结算', () => {
  for (const id of ['screen-endless', 'endless-start', 'endless-best']) {
    assert.match(html, new RegExp(`id="${id}"`), `缺少 #${id}`);
  }
  assert.match(js, /function startEndless\(\)/);
  assert.match(js, /waves: 9999/, '无尽伪关卡应为无限波次');
  assert.match(js, /mode === 'endless'/, '引擎需识别无尽模式');
  assert.match(js, /b\.mode === 'endless'\) \{[\s\S]{0,120}queueWave\(\)/, '清完一波应继续排队，不结束');
  assert.match(js, /API\.gameAction\('endlessFinish'/, '无尽结算走独立 action');
  assert.match(js, /settleEndless/);
});

test('每日副本：三种副本卡片、次数、钻石买次数、复用战斗引擎', () => {
  for (const id of ['screen-dungeons', 'dungeon-list']) assert.match(html, new RegExp(`id="${id}"`), `缺少 #${id}`);
  assert.equal(Object.keys(DUNGEONS).length, 3, '应有金币 / 经验 / 钻石三种副本');
  for (const type of ['gold', 'exp', 'diamond']) assert.ok(DUNGEONS[type], `缺少 ${type} 副本`);
  assert.match(js, /function renderDungeons\(\)/);
  assert.match(js, /API\.gameAction\('dungeonStart', \{ type \}\)/);
  assert.match(js, /API\.gameAction\('dungeonFinish', \{/);
  assert.match(js, /data-dungeon-buy/, '应有钻石购买额外次数入口');
  assert.match(js, /mode: 'dungeon'/, '副本复用战斗引擎需标记模式');
  assert.match(js, /\$\('#result-back'\)\?\.addEventListener/, '结算返回需按模式路由');
});

test('改装：战机与配件升级都消耗改装经验 + 金币', () => {
  assert.match(html, /id="wallet-exp"/, '顶栏应显示改装经验');
  assert.match(html, /id="upgrade-box"/);
  assert.match(js, /function renderUpgradeBox\(\)/);
  assert.match(js, /API\.gameAction\('upgradePlane', \{ uid: planeBtn\.dataset\.upgradePlane \}\)/);
  assert.match(js, /API\.gameAction\('upgradePart', \{ partId: partBtn\.dataset\.upgradePart \}\)/);
  assert.match(js, /🧪 \$\{cost\.exp\} · ◈ \$\{cost\.coins\}/, '界面需明示经验 + 金币双消耗');
  assert.match(js, /partLevels/, '配件等级要参与属性计算');
});

test('钻石用途：买宝箱 + 加速宝箱 + 买副本次数', () => {
  assert.match(html, /data-box="premium" data-currency="diamond"/, '高级宝箱用钻石购买');
  assert.match(js, /API\.gameAction\('chestSpeedUp', \{ chestId: speedBtn\.dataset\.chestSpeed \}\)/);
  assert.match(js, /data-chest-speed/, '宝箱格应有加速按钮');
  assert.match(js, /API\.gameAction\('buyDungeonAttempt'/);
  assert.match(js, /data-speed-cost/, '加速按钮需提示钻石消耗');
  assert.match(css, /\.chest-speed/);
});

test('任务定义覆盖日常与主线，且奖励字段合法', () => {
  assert.ok(MAIN_QUESTS.length >= 6, `主线任务至少 6 环，实际 ${MAIN_QUESTS.length}`);
  assert.ok(DAILY_QUESTS.length >= 4, `日常任务至少 4 条，实际 ${DAILY_QUESTS.length}`);
  const types = new Set(['levelClear', 'chapterClear', 'kills', 'upgrade', 'chestOpen', 'endlessWave', 'dungeon']);
  for (const quest of MAIN_QUESTS.concat(DAILY_QUESTS)) {
    assert.ok(types.has(quest.type), `${quest.id} 的事件类型非法：${quest.type}`);
    assert.ok(quest.count > 0, `${quest.id} 的目标次数应为正数`);
    const r = quest.rewards;
    assert.ok(r.coins || r.diamonds || r.exp || r.part || r.chest, `${quest.id} 必须有奖励`);
  }
  // 主线 id 唯一，顺序推进依赖顺序数组。
  assert.equal(new Set(MAIN_QUESTS.map((q) => q.id)).size, MAIN_QUESTS.length);
});
