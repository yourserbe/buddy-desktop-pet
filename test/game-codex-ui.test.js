'use strict';

/**
 * 雷霆战机 v1.8.0 UI 契约：飞机图鉴 / 章节分组 / 战斗掉落道具。
 *
 * 这些都是「玩家能不能看见、能不能捡到」的问题，静态契约先钉住关键节点，
 * 真机链路（掉落 → 拾取 → 生效）由 qa-smoke 覆盖。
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
const { PLANES, MECHS, CHAPTERS } = require('../main/game-progress');

test('主菜单有飞机图鉴入口，并接入屏幕渲染表', () => {
  assert.match(html, /id="home-codex"/, '缺少主菜单图鉴按钮');
  assert.match(js, /\$\('#home-codex'\)\?\.addEventListener\('click', \(\) => showScreen\('codex'\)\)/);
  assert.match(js, /codex: \(\) => renderCodex\(\)/, '图鉴页应注册到 SCREEN_RENDERERS');
  assert.match(html, /id="screen-codex"/);
  assert.match(html, /id="codex-grid"/);
});

test('图鉴列出全部机型（含机甲），未获得用黑色剪影 + 锁标记', () => {
  assert.match(js, /function renderCodex\(\)/);
  assert.match(js, /Object\.entries\(save\.catalog\.planes\)/, '应遍历飞机图鉴');
  assert.match(js, /Object\.entries\(save\.catalog\.mechs\)/, '应把机甲也列进图鉴');
  assert.match(js, /is-locked/, '未获得要有锁定样式');
  assert.match(js, /codex-lock">🔒<\/span>/, '未获得要挂锁');
  assert.match(js, /未获得/);
  assert.match(js, /已收集/);
  // 未获得用同一套形态绘制器画成黑色剪影，并由 CSS 再压暗一层。
  assert.match(js, /data-locked="\$\{has \? 0 : 1\}"/, '未获得要标记 locked');
  assert.match(js, /locked: node\.dataset\.locked === '1'/, '未获得应传 locked 给形态绘制器');
  assert.match(css, /\.codex-card\.is-locked \.codex-ship \{ filter: grayscale\(1\) brightness\(\.22\)/);
  assert.match(css, /\.codex-lock \{/);
});

test('图鉴「已获得」以主进程 codex 为准，而不是当前机库', () => {
  assert.match(js, /new Set\(Array\.isArray\(save\.codex\) \? save\.codex : \[\]\)/);
  assert.match(js, /已获得\$\{best/, '应显示已获得等级');
  assert.match(js, /获取：\$\{CODEX_HINTS/, '未获得应给获取途径');
});

test('机型总数与获取提示覆盖全部稀有度', () => {
  const total = Object.keys(PLANES).length + Object.keys(MECHS).length;
  assert.equal(total, 19, '12 架飞机 + 6 台机甲 + 1 台战神');
  for (const rarity of ['R', 'SR', 'SSR', 'UR', 'MECH']) {
    assert.match(js, new RegExp(`${rarity}: '[^']+'`), `缺少 ${rarity} 的获取提示`);
  }
});

test('关卡列表按章节分组，跨章节仍按顺序解锁', () => {
  assert.match(js, /class="chapter-head/, '应有章节标题');
  assert.match(js, /const flat = chapters\.flatMap\(\(ch\) => ch\.levels\)/, '解锁按全章节扁平顺序判断');
  assert.match(js, /data-story="\$\{ch\.id\}"/, '章节标题应有剧情回顾入口');
  assert.match(js, /const records = levelRecords\(\);/, '关卡进度按当前难度档读取');
  assert.match(js, /ch\.levels\.filter\(\(lv\) => records\[lv\.id\] && records\[lv\.id\]\.cleared\)/);
  assert.match(css, /\.chapter-head \{/);
  assert.match(css, /\.level-grid \{/);
});

test('难度分段控件初始普通选中，锁定档 aria-disabled 且可点击提示', () => {
  assert.match(html, /id="difficulty-bar"/, '缺少难度切换控件');
  assert.match(js, /let currentDifficulty = 'normal'/, '初始档位必须是普通');
  assert.match(js, /function renderDifficultyBar\(\)/);
  assert.match(js, /data-difficulty="\$\{diff\}"/);
  assert.match(js, /aria-disabled="\$\{unlocked \? 'false' : 'true'\}"/);
  assert.match(js, /difficultyUnlocked\(diff\)/, '锁定判定须走主进程下发的 unlocks');
  assert.match(js, /toast\(hints\[diff\] \|\| '该难度尚未解锁'\)/, '锁定档点按应弹解锁提示');
  assert.match(css, /\.difficulty-btn\.is-locked::after/);
  assert.match(css, /\.difficulty-btn\[aria-disabled="true"\] \{ cursor: not-allowed; \}/);
});

test('第一次进新章节先播剧情，播完自动进入该关', () => {
  assert.match(js, /function enterLevel\(level\)/);
  assert.match(js, /playStory\(chapter, \(\) => enterLevel\(level\)\)/, '剧情播完应自动开打');
  assert.match(js, /function chapterSeen\(chapter\)/, '应统一判断章节剧情是否已读');
  assert.match(js, /if \(chapter && !chapterSeen\(chapter\)\) \{/, '未看过才播剧情');
  assert.match(js, /playStory\(chapter, \(\) => enterLevel\(level\)\)/);
});

test('战斗道具：超频 / 治疗 / 护盾三种，超频持续 3 秒', () => {
  assert.match(js, /const DROP_TYPES = Object\.freeze\(\{/);
  for (const key of ['overdrive', 'heal', 'shield']) {
    assert.match(js, new RegExp(`${key}: \\{ label:`), `缺少 ${key} 道具`);
  }
  assert.match(js, /const OVERDRIVE_MS = 3000;/, '超频应为 3000 毫秒（按真实时间，不受帧率影响）');
  assert.match(js, /label: '超频'/);
  assert.match(js, /label: '治疗'/);
  assert.match(js, /label: '护盾'/);
});

test('小兵按概率掉落，连续不掉落有保底，Boss 不掉', () => {
  assert.match(js, /const DROP_CHANCE = Object\.freeze\(\{ scout: 0\.07, fighter: 0\.11, heavy: 0\.2, boss: 0 \}\)/);
  assert.match(js, /const DROP_PITY = 20/);
  assert.match(js, /function maybeDrop\(enemy\)/);
  assert.match(js, /b\.killsSinceDrop >= DROP_PITY/, '应触发保底');
  // 两处击杀（子弹 / 撞机）都要走掉落。
  const calls = js.match(/maybeDrop\(enemy\);/g) || [];
  assert.ok(calls.length >= 2, '子弹击落与撞机击落都应判定掉落');
});

test('拾取后立即生效：治疗回血、护盾吸收、超频改火力', () => {
  assert.match(js, /function applyDrop\(type\)/);
  assert.match(js, /p\.hp = Math\.min\(p\.maxHp, p\.hp \+ p\.maxHp \* HEAL_RATIO\)/);
  assert.match(js, /b\.shieldHp = Math\.round\(p\.maxHp \* SHIELD_RATIO\)/);
  assert.match(js, /b\.overdriveUntil = Date\.now\(\) \+ OVERDRIVE_MS/);
  // 护盾必须在扣血前吸收。
  assert.match(js, /if \(battle\.shieldHp > 0 && Date\.now\(\) < battle\.shieldUntil\) \{/);
  // 超频必须真的改成 7 路散射 + 更短射击间隔。
  assert.match(js, /const shots = overdrive \? 7 :/);
  assert.match(js, /p\.fireCd = Date\.now\(\) < b\.overdriveUntil \? 4 :/);
});

test('道具在画面上可见，增益状态同步到 dataset 便于观测', () => {
  assert.match(js, /for \(const drop of b\.drops\)/, '应绘制掉落物');
  assert.match(js, /c\.fillText\(def\.glyph, 0, 1\)/, '道具应显示图标');
  assert.match(js, /canvas\.dataset\.buffs = buffs\.join\(' '\)/);
  assert.match(js, /canvas\.dataset\.lastDrop = type/);
  assert.match(js, /超频 \$\{/, '应显示超频剩余秒数');
});

test('三章 Boss 简报都能被 playStory / showBossBrief 复用', () => {
  for (const chapter of CHAPTERS) {
    assert.ok(chapter.story.boss, `${chapter.id} 缺少 Boss 简报`);
  }
  assert.match(js, /function bossData\(level\)/);
  assert.match(js, /ch\.story\.boss\.levelId === level\.id/, 'Boss 简报按关卡 id 匹配');
  assert.match(js, /if \(level\.boss && showBossBrief\(level\)\) return;/, 'Boss 关先弹简报');
});
