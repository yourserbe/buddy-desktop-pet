/**
 * 雷霆战机 UI 回归：开箱弹层「收下奖励」卡死问题（v1.6.1 修复）。
 *
 * 根因：game.css 未定义 .is-hidden，导致 #box-modal（初始带 is-hidden）
 * 从启动起就一直盖住全屏；点击「收下奖励」执行 classList.add('is-hidden')
 * 同样没有任何视觉变化，表现为「点了没反应」。
 *
 * 本测试做静态契约校验 + 真机冒烟（qa-smoke/game-smoke.mjs）做视觉校验。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', 'renderer', 'game');
const read = (name) => fs.readFileSync(path.join(ROOT, name), 'utf8');

test('game.css 定义全局 .is-hidden，且优先级足以覆盖 .modal 的 display:flex', () => {
  const css = read('game.css');
  const rule = css.match(/\.is-hidden\s*\{[^}]*\}/);
  assert.ok(rule, 'game.css 必须定义 .is-hidden 隐藏规则');
  assert.match(rule[0], /display\s*:\s*none/, '隐藏规则必须把 display 设为 none');
  assert.match(rule[0], /!important/, '必须带 !important，否则会被 .modal { display:flex } 覆盖');
  // 隐藏规则必须出现在 .modal 定义之前或之后均可（!important 已保证优先级），
  // 但必须存在 .modal 的 display 声明，说明确实需要覆盖。
  assert.match(css, /\.modal\s*\{[^}]*display\s*:\s*flex/, '弹层本身是 flex 布局，依赖 .is-hidden 隐藏');
});

test('game.html 中所有依赖 is-hidden 的浮层初始均带隐藏类', () => {
  const html = read('game.html');
  for (const id of ['box-modal', 'battle-overlay', 'result-box']) {
    const tag = html.match(new RegExp(`<[^>]*id="${id}"[^>]*>`));
    assert.ok(tag, `HTML 中应存在 #${id}`);
    assert.match(tag[0], /is-hidden/, `#${id} 初始必须带 is-hidden，避免启动即遮挡界面`);
  }
  assert.match(html, /id="box-close"[^>]*>收下奖励</, '「收下奖励」按钮 id 必须与 JS 绑定一致');
});

test('game.js 用 setBoxModal 双保险显隐，收下奖励按钮绑定隐藏', () => {
  const js = read('game.js');
  assert.match(js, /function setBoxModal\(visible\)/, '应有统一的弹层显隐函数');
  assert.match(js, /modal\.classList\.toggle\('is-hidden', !visible\)/, '应同步 class');
  assert.match(js, /modal\.style\.display = visible \? '' : 'none'/, '应同步 inline style 兜底');
  assert.match(js, /\$\('#box-close'\)\?\.addEventListener\('click', \(\) => setBoxModal\(false\)\)/,
    '「收下奖励」必须绑定到 setBoxModal(false)');
  assert.match(js, /setBoxModal\(true\)/, '开箱后应显式显示弹层');
  // 其余浮层（暂停层 / 结算提示）用 classList 隐藏是允许的：CSS 规则由上面的用例守护。
});

test('showBoxReward 对空奖励与缺失存档字段有兜底，不会抛错卡死', () => {
  const js = read('game.js');
  assert.match(js, /const r = reward && typeof reward === 'object' \? reward : \{\}/, '奖励对象应做空值兜底');
  assert.match(js, /const maxLevel = \(save && save\.rules && save\.rules\.planeMaxLevel\) \|\| 6/,
    '等级上限读取应防御 save 未就绪');
  assert.ok(js.includes('[A-Z]{1,4}'), '稀有度应做白名单校验，避免注入 class');
});
