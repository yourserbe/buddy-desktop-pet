'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  DAY_MS,
  parse,
  detectIntent,
  extractKeywords,
  resolveRelativeTime,
  startOfDay,
  startOfWeek,
  classifyResponseIntent,
  RESPONSE_INTENTS
} = require('../main/nlp');

test('意图识别覆盖查找/打开/聊天', () => {
  assert.equal(detectIntent('帮我找上周的周报'), 'find');
  assert.equal(detectIntent('搜索一下会议纪要'), 'find');
  assert.equal(detectIntent('打开项目里的 README'), 'open');
  assert.equal(detectIntent('你好呀'), 'chat');
  assert.equal(detectIntent(''), 'chat');
});

test('关键词抽取移除停用词与时间词', () => {
  assert.deepEqual(extractKeywords('帮我找上周的周报'), ['周报']);
  const keywords = extractKeywords('打开项目里的 README');
  assert.ok(keywords.includes('readme'), '应保留英文文件名关键词');
  assert.ok(!keywords.includes('打开'));
  assert.ok(!keywords.includes('的'));
  assert.deepEqual(extractKeywords('你好'), ['你好']);
});

test('今天/昨天/前天按 mtime 生成左闭右开范围', () => {
  const now = new Date(2026, 10, 30, 14, 30, 0).getTime();
  const today = startOfDay(now);

  assert.deepEqual(parse('找今天的报告', now).timeRange, { from: today, to: today + DAY_MS });
  assert.deepEqual(parse('找昨天周报', now).timeRange, { from: today - DAY_MS, to: today });
  assert.deepEqual(resolveRelativeTime('前天的会议纪要', now), {
    from: today - 2 * DAY_MS,
    to: today - DAY_MS
  });
});

test('上周为上一个自然周（周一~下周一）', () => {
  const now = new Date(2026, 10, 30, 12, 0, 0).getTime();
  const thisMonday = startOfWeek(now);
  assert.equal(new Date(thisMonday).getDay(), 1);
  assert.deepEqual(parse('帮我找上周的周报', now).timeRange, {
    from: thisMonday - 7 * DAY_MS,
    to: thisMonday
  });
});

test('本月/上个月/今年边界', () => {
  const now = new Date(2026, 5, 18, 9, 0, 0).getTime();
  const monthStart = new Date(2026, 5, 1).getTime();
  const nextMonth = new Date(2026, 6, 1).getTime();
  assert.deepEqual(resolveRelativeTime('本月的文件', now), { from: monthStart, to: nextMonth });
  assert.deepEqual(resolveRelativeTime('上个月的文件', now), {
    from: new Date(2026, 4, 1).getTime(),
    to: monthStart
  });
  assert.deepEqual(resolveRelativeTime('今年的总结', now), {
    from: new Date(2026, 0, 1).getTime(),
    to: new Date(2027, 0, 1).getTime()
  });
});

test('parse 输出完整结构且无时间词时 timeRange 为 null', () => {
  const result = parse('打开 README', Date.now());
  assert.equal(result.intent, 'open');
  assert.ok(Array.isArray(result.keywords));
  assert.equal(result.timeRange, null);
  assert.deepEqual(Object.keys(result).sort(), ['intent', 'keywords', 'timeRange']);
});

// ───────────────────── 智能化升级增量：回答策略意图分流 ─────────────────────

test('classifyResponseIntent：四类意图各 ≥3 样例，parse() 三键断言不受影响', () => {
  assert.deepEqual([...RESPONSE_INTENTS].sort(),
    ['chitchat', 'knowledge', 'task', 'web']);

  // 任务指令：动作动词 / find / open 一律归 task。
  for (const text of ['打开 README', '帮我找上周的周报', '创建一个待办',
    '删除这个文件', '记一下明天开会', '把主题改成蓝色', '提醒我下午三点']) {
    assert.equal(classifyResponseIntent(text), 'task', `应判为 task：${text}`);
  }

  // 联网：needsWeb 为真且含时效性词。
  for (const text of ['今天天气怎么样', '最新新闻', '现在股价多少', '实时比分']) {
    assert.equal(classifyResponseIntent(text, { needsWeb: true }), 'web', `应判为 web：${text}`);
  }
  // needsWeb 为假时同样文本不误判为联网。
  assert.notEqual(classifyResponseIntent('今天天气怎么样', { needsWeb: false }), 'web');

  // 闲聊：问候 / 感谢 / 自我介绍 / 情绪。
  for (const text of ['你好呀', '谢谢', '你是谁', '我好累', '晚安', '太感谢了']) {
    assert.equal(classifyResponseIntent(text), 'chitchat', `应判为 chitchat：${text}`);
  }
  // QA 回归：情绪词必须是完整表达，「累计 / 烦恼症 / 累人」不得被误判为闲聊。
  for (const text of ['累计营收怎么算', '烦恼症怎么治', '这个东西挺累人的，怎么解决']) {
    assert.equal(classifyResponseIntent(text, { needsWeb: false }), 'knowledge',
      `含疑问特征的知识问答不得误判为 chitchat：${text}`);
  }

  // 知识问答：其余问句。
  for (const text of ['量子计算是什么', '为什么天是蓝色的', 'RPC 和 REST 的区别', '如何学习英语']) {
    assert.equal(classifyResponseIntent(text), 'knowledge', `应判为 knowledge：${text}`);
  }

  // 纯函数：非字符串 / 空对象均安全回落，不抛异常。
  assert.equal(classifyResponseIntent(null), 'knowledge');
  assert.equal(classifyResponseIntent('你好', {}), 'chitchat');
});
