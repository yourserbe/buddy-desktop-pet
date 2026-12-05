'use strict';

/**
 * 中文自然语言解析（纯函数，零 Electron 依赖）。
 * 输出 intent / keywords / timeRange，供本地文件检索使用。
 * 相对时间一律按 Unix 毫秒计算，左闭右开。
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** 时间词表：从长到短移除，防止子串误伤。 */
const TIME_WORDS = Object.freeze([
  '上个星期', '上个周', '上星期', '上周', '前天', '昨日', '昨天', '今日', '今天',
  '这个星期', '这星期', '本周', '这周', '上个月', '上月', '这个月', '当月', '本月',
  '今年', '最近几天', '最近'
]);

/** 停用词表：意图词、语气词与泛化名词，不参与文件关键词匹配。 */
const STOP_WORDS = Object.freeze([
  '请帮我', '帮我找', '帮我搜', '帮我', '查找一下', '搜索一下', '找一下', '搜一下',
  '能不能', '可以吗', '请问', '帮忙', '给我', '一下', '查找', '搜索', '检索', '定位',
  '打开', '开启', '启动', '看看', '找找', '有没有', '一下', '的文件', '文件', '文档',
  '资料', '东西', '项目里的', '里面', '里的', '项目的', '关于', '一下',
  // 注意：不把“我/你/它”作为子串停用词，否则会把“你好”切成“好”。
  '的', '了', '吧', '呢', '吗', '啊', '哦', '呀', '和', '与',
  '在', '把', '给', '里', '中', '是', '有', '来', '去', '这个', '那个', '一个'
]);

const PUNCTUATION_RE = /[，。！？、,.!?;；:：\s"'“”‘’()（）\[\]【】<>《》~～\-_/\\]+/g;

/**
 * 当日 00:00 的时间戳。
 * @param {number} ts 任意时间戳
 * @returns {number} 当日零点
 */
function startOfDay(ts) {
  const date = new Date(ts);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

/**
 * 本周一 00:00 的时间戳（周一为一周起点）。
 * @param {number} ts 任意时间戳
 * @returns {number} 本周一零点
 */
function startOfWeek(ts) {
  const day = new Date(ts).getDay();
  const daysSinceMonday = (day + 6) % 7;
  return startOfDay(ts) - daysSinceMonday * DAY_MS;
}

/**
 * 解析相对时间词。裁决 4：上周 = 上一个自然周（周一 00:00 ~ 本周一 00:00）。
 * @param {string} text 用户输入
 * @param {number} now 当前时间戳
 * @returns {{from: number, to: number}|null} 时间范围或 null
 */
function resolveRelativeTime(text, now) {
  const value = String(text || '');
  const today = startOfDay(now);
  const thisMonday = startOfWeek(now);
  const date = new Date(now);
  const year = date.getFullYear();
  const month = date.getMonth();
  const thisMonth = new Date(year, month, 1).getTime();
  const nextMonth = new Date(year, month + 1, 1).getTime();

  if (/前天/.test(value)) return { from: today - 2 * DAY_MS, to: today - DAY_MS };
  if (/昨日|昨天/.test(value)) return { from: today - DAY_MS, to: today };
  if (/今日|今天/.test(value)) return { from: today, to: today + DAY_MS };
  if (/上个星期|上个周|上星期|上周/.test(value)) {
    return { from: thisMonday - 7 * DAY_MS, to: thisMonday };
  }
  if (/这个星期|这星期|本周|这周/.test(value)) {
    return { from: thisMonday, to: thisMonday + 7 * DAY_MS };
  }
  if (/上个月|上月/.test(value)) {
    return { from: new Date(year, month - 1, 1).getTime(), to: thisMonth };
  }
  if (/这个月|当月|本月/.test(value)) return { from: thisMonth, to: nextMonth };
  if (/今年/.test(value)) {
    return { from: new Date(year, 0, 1).getTime(), to: new Date(year + 1, 0, 1).getTime() };
  }
  return null;
}

/**
 * 意图识别：打开 > 查找 > 聊天。
 * @param {string} text 用户输入
 * @returns {'find'|'open'|'chat'} 意图
 */
function detectIntent(text) {
  const value = String(text || '');
  if (/打开|开启|启动|定位|看看/.test(value)) return 'open';
  if (/找|搜|检索|查一下|有没有| locate/.test(value)) return 'find';
  return 'chat';
}

/**
 * 关键词抽取：移除时间词与停用词后按标点切分，统一小写。
 * @param {string} text 用户输入
 * @returns {string[]} 关键词数组（去重、保序）
 */
function extractKeywords(text) {
  let work = String(text || '').toLowerCase();
  const removable = [...TIME_WORDS, ...STOP_WORDS].sort((a, b) => b.length - a.length);
  for (const word of removable) {
    if (work.includes(word)) work = work.split(word).join(' ');
  }
  const tokens = work
    .replace(PUNCTUATION_RE, ' ')
    .split(/\s+/)
    .map((token) => token.trim())
    .filter((token) => token.length > 0 && /[a-z0-9\u4e00-\u9fa5]/.test(token));
  return [...new Set(tokens)];
}

/**
 * 解析用户输入。
 * @param {string} text 用户输入
 * @param {number} [now] 当前时间戳（便于单测注入）
 * @returns {{intent: 'find'|'open'|'chat', keywords: string[], timeRange: object|null}} 解析结果
 */
function parse(text, now = Date.now()) {
  const safeText = typeof text === 'string' ? text : '';
  return {
    intent: detectIntent(safeText),
    keywords: extractKeywords(safeText),
    timeRange: resolveRelativeTime(safeText, now)
  };
}

// —— 智能化升级增量：回答策略意图分类（独立纯函数，不扩展 parse() 的三键结构）——

/** 回答策略意图枚举。 */
const RESPONSE_INTENTS = Object.freeze(['chitchat', 'knowledge', 'task', 'web']);

/** —— 网络能力意图：天气 / 新闻（纯函数，供 ipc.handleChat 网络直答短路）—— */

/** 天气问法。 */
const WEATHER_RE = /天气|气温|温度|降雨|下雨|下雪|带伞|湿度|紫外线|风力|热不热|冷不冷/;
/** 天气问法的否定排除（问的是天气类产品/开发，不是真天气）。 */
const WEATHER_NEG_RE = /天气\s*(?:api|API|插件|接口|代码|数据|预报器|查询器)/;
/** 新闻/资讯问法。 */
const NEWS_RE = /新闻|热搜|热点|头条|资讯|要闻|发生了什么|大事件/;
/** 新闻问法的否定排除（问的是新闻写作等概念，不是要资讯）。 */
const NEWS_NEG_RE = /新闻稿|新闻写作|新闻学|新闻系|新闻标题|新闻发布会|新闻采访|新闻自由|新闻价值|新闻伦理/;

/**
 * 判断输入是否为天气查询（纯函数，零网络）。
 * @param {string} text 用户输入
 * @returns {boolean} 是天气查询返回 true
 */
function isWeatherQuery(text) {
  const value = typeof text === 'string' ? text.trim() : '';
  return Boolean(value) && WEATHER_RE.test(value) && !WEATHER_NEG_RE.test(value);
}

/**
 * 判断输入是否为新闻/资讯查询（纯函数，零网络）。
 * @param {string} text 用户输入
 * @returns {boolean} 是新闻查询返回 true
 */
function isNewsQuery(text) {
  const value = typeof text === 'string' ? text.trim() : '';
  return Boolean(value) && NEWS_RE.test(value) && !NEWS_NEG_RE.test(value);
}

/** 日历问法：日期/星期几等确定性本地数据，无需 AI 也不需联网。 */
const CALENDAR_RE = /星期几|礼拜几|周几|几号|什么日期|日期是多少|今天日期|明天日期|后天日期|日历/;
/** 日历问法的否定排除（问的是日历类产品/工具，不是真问日期）。 */
const CALENDAR_NEG_RE = /日历\s*(?:app|APP|应用|软件|推荐|组件|插件|代码|壁纸)/;
/** 时钟问法：问当前时间（问法须贴近「问表」，避免「几点开会」这类日程问法误判）。 */
const CLOCK_RE = /几点(?:了|钟|啦)?\s*[?？!！。]{0,2}$|现在.{0,6}时间|当前时间|时间是多少/;
/** 时钟问法的否定排除（问的是日程安排，不是问表）。 */
const CLOCK_NEG_RE = /几点(?:起床|上班|上学|下班|放学|开会|开始|结束|出发|起飞|发车|开门|关门|上线)/;

/**
 * 判断输入是否为日历/日期查询（纯函数，零网络）。
 * @param {string} text 用户输入
 * @returns {boolean} 是日期查询返回 true
 */
function isCalendarQuery(text) {
  const value = typeof text === 'string' ? text.trim() : '';
  return Boolean(value) && CALENDAR_RE.test(value) && !CALENDAR_NEG_RE.test(value);
}

/**
 * 判断输入是否为时钟/时间查询（纯函数，零网络）。
 * @param {string} text 用户输入
 * @returns {boolean} 是时间查询返回 true
 */
function isClockQuery(text) {
  const value = typeof text === 'string' ? text.trim() : '';
  return Boolean(value) && CLOCK_RE.test(value) && !CLOCK_NEG_RE.test(value);
}

/** 任务动作动词：命中即按任务策略回答（find/open 另有本地短路，不走 AI）。 */const TASK_VERBS_RE = /打开|创建|新建|删除|移除|保存|记一下|提醒我|帮我做|设置|改成|关掉|执行|运行|关闭/;
/** 时效性词：与 needsWeb 同时为真才判为联网策略。 */
const TIME_SENSITIVE_RE = /最新|新闻|今天|实时|股价|天气|比分|现在.*怎样|近期|目前|此刻|刚刚|今日/;
/** 闲聊/情绪/感谢/自我介绍类。情绪词须为完整表达，避免「累计/烦恼症」等子串误判。 */
const CHITCHAT_RE = /^(你好|您好|嗨|哈喽|hi|hello|hey|早上好|下午好|晚上好|在吗|晚安|拜拜)|谢谢|感谢|你是谁|你叫什么|自我介绍|好累|很累|太累|好烦|很烦|心烦|烦死了|疲惫|累死了|不开心|难过|压力|加油|抱抱/;

/**
 * 判定回答策略意图（纯正则 + 可选 needsWeb，零网络、零 Electron 依赖）。
 * 判定顺序：task > web > chitchat > knowledge。
 *
 * @param {string} text 用户输入
 * @param {{needsWeb?: boolean}} [opts] needsWeb 由调用方复用 search.needsWebSearch 结果
 * @returns {'chitchat'|'knowledge'|'task'|'web'} 回答策略意图
 */
function classifyResponseIntent(text, opts = {}) {
  const value = typeof text === 'string' ? text : '';
  const options = opts && typeof opts === 'object' ? opts : {};
  // 文件意图（find/open）与动作动词一律归为 task；本地短路在调用方先行处理。
  const parsedIntent = detectIntent(value);
  if (parsedIntent === 'find' || parsedIntent === 'open' || TASK_VERBS_RE.test(value)) return 'task';
  if (options.needsWeb === true && TIME_SENSITIVE_RE.test(value)) return 'web';
  if (CHITCHAT_RE.test(value)) return 'chitchat';
  return 'knowledge';
}

module.exports = {
  RESPONSE_INTENTS,
  classifyResponseIntent,
  isWeatherQuery,
  isNewsQuery,
  isCalendarQuery,
  isClockQuery,
  DAY_MS,
  TIME_WORDS,
  STOP_WORDS,
  startOfDay,
  startOfWeek,
  resolveRelativeTime,
  detectIntent,
  extractKeywords,
  parse
};
