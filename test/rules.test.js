'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { reply, REPLY_POOL, hashText } = require('../main/rules');

test('问候与自我介绍命中对应回复池', () => {
  for (const text of ['你好', '嗨', '早上好', 'hello']) {
    assert.ok(REPLY_POOL.greeting.includes(reply(text)), `${text} 未命中问候池`);
  }
  for (const text of ['你是谁', '你叫什么', '自我介绍']) {
    assert.ok(REPLY_POOL.selfIntro.includes(reply(text)), `${text} 未命中自我介绍池`);
  }
});

test('时间与日期回复包含真实时间信息', () => {
  const now = new Date(2026, 0, 2, 9, 5, 0).getTime();
  const timeReply = reply('现在几点了', now);
  assert.match(timeReply, /09:05/);
  const dateReply = reply('今天几号', now);
  assert.match(dateReply, /2026年1月2日/);
  assert.match(dateReply, /星期五/);
});

test('FAQ 与功能引导覆盖能力/待办/找文件', () => {
  assert.ok(REPLY_POOL.capability.includes(reply('你能做什么')));
  assert.ok(REPLY_POOL.capability.includes(reply('help')));
  assert.ok(REPLY_POOL.todo.includes(reply('帮我记个待办')));
  assert.ok(REPLY_POOL.find.includes(reply('怎么找文件')));
  assert.ok(REPLY_POOL.thanks.includes(reply('谢谢')));
  assert.ok(REPLY_POOL.weather.includes(reply('今天天气怎么样')));
});

test('未知输入走友好兜底且池内不少于 8 条', () => {
  assert.ok(REPLY_POOL.fallback.length >= 8);
  const answer = reply('宇宙的意义是什么');
  assert.ok(REPLY_POOL.fallback.includes(answer));
  assert.ok(answer.length > 0);
});

test('空输入与非字符串输入安全降级', () => {
  assert.ok(REPLY_POOL.fallback.includes(reply('')));
  assert.ok(REPLY_POOL.fallback.includes(reply('   ')));
  assert.ok(typeof reply(null) === 'string');
});

test('回复选择稳定可复现', () => {
  assert.equal(hashText('你好'), hashText('你好'));
  assert.equal(reply('你好', 1000), reply('你好', 2000));
});
