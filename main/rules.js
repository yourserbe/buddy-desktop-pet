'use strict';

/**
 * 本地规则引擎（纯函数）。无密钥或 AI 调用失败时提供开箱即用的对话能力。
 * 所有回复为中文，覆盖问候 / 自我介绍 / 时间日期 / FAQ / 功能引导 / 友好兜底。
 *
 * 自称（Buddy）不写死在回复里：REPLY_POOL 保持默认文案作为「模板」，
 * buildReplyPool(name) 在组装层按当前形象名替换，默认名时原样返回，
 * 既有调用方与单测语义完全不变。
 */

/** 默认自称；与 main/constants.js 的 DEFAULT_PET_NAME 一致。 */
const DEFAULT_NAME = 'Buddy';
/** 只匹配独立单词 Buddy，避免误伤产品名 WorkBuddy。 */
const SELF_NAME_RE = /\bBuddy\b/g;

const REPLY_POOL = Object.freeze({
  greeting: [
    '嗨呀，我在呢！今天也要元气满满哦~',
    '你好呀～看到你就开心！',
    '嘿！Buddy 在线，随时听你差遣。',
    '哈喽～要不要先聊两句？'
  ],
  selfIntro: [
    '我是 Buddy，WorkBuddy 的桌面小助手，一只住在你屏幕上的蓝色小精灵。',
    '我叫 Buddy，是你的桌面搭子：陪你聊天、帮你记待办、还能找文件。',
    '我是 Buddy！由 SVG 和一点点魔法组成，数据都存在你本机哦。'
  ],
  capability: [
    '能聊天、记待办、到点提醒，还能用中文找本机文件。你想先用哪个？',
    '点「待办」记一件事，或直接在聊天框说“帮我找上周的周报”。',
    '我会待办提醒和本机找文件，文件只在你电脑上检索，不上传。'
  ],
  time: [
    '现在时间我报给你啦：{VALUE}',
    '看一眼时钟：{VALUE}'
  ],
  date: [
    '今天是 {VALUE}，好好安排一下吧～',
    '日历显示：{VALUE}'
  ],
  todo: [
    '想记待办？点下面的「待办」，填标题和可选时间，到点我会用气泡和通知提醒你。',
    '待办交给我吧！打开「待办」面板添加，完成后勾选一下就行。'
  ],
  find: [
    '找文件交给我：在聊天框说“帮我找上周的周报”或“打开 README”，我只在本机搜索，绝不上传。',
    '我支持中文找文件哦～告诉我文件名关键词和时间，比如“找昨天的会议纪要”。'
  ],
  thanks: [
    '不客气，能帮到你我很开心！',
    '举手之劳～有事随时喊我。'
  ],
  mood: [
    '辛苦啦，先深呼吸一下，我会一直陪着你。',
    '抱抱你～休息一会儿，事情慢慢来。',
    '加油！你比自己想象的更厉害。'
  ],
  weather: [
    '我暂时没法联网查天气，不过记得看窗外，顺便让眼睛休息一下～'
  ],
  // 智能化升级增量：兜底话术改为「结论/诚实边界 + 可行动建议」，去掉无效寒暄。
  fallback: [
    '我不确定这个问题的答案。建议你换个关键词，或让我帮你在本机找找相关文件。',
    '这个我答不上来。想知道我能做什么？直接问“你能做什么”。',
    '目前我只会聊天、待办提醒和本机找文件，复杂的知识问题建议查一下搜索引擎。',
    '我不确定。你可以说“帮我找今天的报告”，我立刻在本机帮你检索。',
    '这题超出我的能力范围了。要记个待办回头处理吗？点「待办」就行。',
    '没有可靠信息，我不编。建议去搜索引擎或官方文档确认一下。',
    '我答不了这个。换个问法，或者让我帮你找本机文件都可以。',
    '目前没把握，别急着信我。你可以问我时间、能力，或让我找文件。'
  ]
});

/**
 * 依据文本生成稳定散列，保证同一输入得到同一回复（便于测试与复现）。
 * @param {string} text 输入文本
 * @returns {number} 非负整数散列
 */
function hashText(text) {
  let hash = 0;
  for (let index = 0; index < text.length; index += 1) {
    hash = (hash * 31 + text.charCodeAt(index)) >>> 0;
  }
  return hash;
}

/**
 * 从回复池稳定挑一条。
 * @param {readonly string[]} pool 回复池
 * @param {string} seed 输入文本
 * @param {string} [value] 可选模板变量
 * @returns {string} 回复
 */
function pick(pool, seed, value) {
  const template = pool[hashText(seed) % pool.length];
  return template.replace('{VALUE}', value || '');
}

/**
 * 按当前形象自称生成回复池：只有 greeting / selfIntro 含自称，其余池共享引用。
 * 名字等于默认值（或缺省/非法）时直接返回原始 REPLY_POOL，
 * 保证旧调用方与既有单测的 includes 断言完全成立。
 * @param {string} [name] 当前形象显示名
 * @returns {object} 回复池（冻结）
 */
function buildReplyPool(name = DEFAULT_NAME) {
  const safeName = typeof name === 'string' && name.trim() ? name.trim() : DEFAULT_NAME;
  if (safeName === DEFAULT_NAME) return REPLY_POOL;
  const personalize = (pool) => Object.freeze(
    pool.map((line) => line.replace(SELF_NAME_RE, safeName))
  );
  return Object.freeze({
    ...REPLY_POOL,
    greeting: personalize(REPLY_POOL.greeting),
    selfIntro: personalize(REPLY_POOL.selfIntro)
  });
}

/**
 * 生成两位数字字符串。
 * @param {number} value 数字
 * @returns {string} 两位数字
 */
function pad2(value) {
  return String(value).padStart(2, '0');
}

const WEEKDAYS = Object.freeze(['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六']);

/**
 * 规则回复入口。
 * @param {string} text 用户输入
 * @param {number} [now] 当前时间戳（便于单测注入）
 * @param {string} [name] 当前形象显示名；缺省为 Buddy
 * @returns {string} 桌宠回复
 */
function reply(text, now = Date.now(), name = DEFAULT_NAME) {
  const pool = buildReplyPool(name);
  const value = typeof text === 'string' ? text.trim() : '';
  if (!value) return pick(pool.fallback, 'empty');

  // 问候
  if (/^(你好|您好|嗨|哈喽|hi|hello|hey|早上好|下午好|晚上好|在吗)/i.test(value) || /你好呀|在吗/.test(value)) {
    return pick(pool.greeting, value);
  }
  // 自我介绍
  if (/你是谁|你叫什么|你的名字|自我介绍|buddy.*是什么|你是什么/i.test(value)) {
    return pick(pool.selfIntro, value);
  }
  // 时间与日期
  if (/几点|现在.*时间|当前时间|时间是多少|钟点/.test(value)) {
    const date = new Date(now);
    return pick(pool.time, value, `${pad2(date.getHours())}:${pad2(date.getMinutes())}`);
  }
  if (/日期|几号|星期几|周几|今天.*号/.test(value)) {
    const date = new Date(now);
    return pick(
      pool.date,
      value,
      `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 ${WEEKDAYS[date.getDay()]}`
    );
  }
  // FAQ
  if (/你能做什么|你会什么|有什么功能|能干什么|能干啥|你会干|help|帮助/i.test(value)) {
    return pick(pool.capability, value);
  }
  if (/谢谢|感谢|thank/i.test(value)) return pick(pool.thanks, value);
  if (/天气/.test(value)) return pick(pool.weather, value);
  // 功能引导
  if (/待办|提醒|记事|记一下|任务|清单/.test(value)) return pick(pool.todo, value);
  if (/找文件|搜文件|搜索文件|找不到文件|文件.*哪里|打开.*文件|检索文件/.test(value)) {
    return pick(pool.find, value);
  }
  if (/累|烦|不开心|难过|压力|加班|加油/.test(value)) return pick(pool.mood, value);
  return pick(pool.fallback, value);
}

module.exports = {
  DEFAULT_NAME,
  REPLY_POOL,
  buildReplyPool,
  hashText,
  pick,
  reply
};
