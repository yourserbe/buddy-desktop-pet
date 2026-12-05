'use strict';

/**
 * AI 对话服务：主进程发起 OpenAI 兼容请求，超时/网络/鉴权失败一律降级到本地规则引擎。
 * 隐私约束：请求体仅包含用户文本与固定 system prompt，绝不包含任何文件信息。
 */

const rules = require('./rules');
const { DEFAULT_TIMEOUT_MS, DEFAULT_PET_NAME } = require('./constants');

// LEGACY COMPAT：SYSTEM_PROMPT_TEMPLATE / SYSTEM_PROMPT / systemPromptFor 是旧值原样保留的
// 兼容导出（旧调用方与 test/pet-name.test.js:195–200 的硬断言依赖它们）。
// 生产对话链路一律使用下方的 SMART_SYSTEM_PROMPT_TEMPLATE / smartSystemPromptFor，两者不可混用。

/** system prompt 模板：{NAME} 按当前形象填充，产品名 WorkBuddy 不受影响。 */
const SYSTEM_PROMPT_TEMPLATE = '你是 WorkBuddy 的桌面宠物 {NAME}，性格可爱友好、简明幽默。请用中文回答，控制在 120 字以内。';
/** 默认固定文案，保持旧调用方与隐私断言完全不变。 */
const SYSTEM_PROMPT = SYSTEM_PROMPT_TEMPLATE.replace('{NAME}', DEFAULT_PET_NAME);

/**
 * 按当前形象自称生成 system prompt；未指定名字时返回原始固定文案。
 * @param {string} [name] 当前显示名
 * @returns {string} system prompt
 */
function systemPromptFor(name = DEFAULT_PET_NAME) {
  const safeName = typeof name === 'string' && name.trim() ? name.trim() : DEFAULT_PET_NAME;
  return SYSTEM_PROMPT_TEMPLATE.replace('{NAME}', safeName);
}

/**
 * 智能化升级增量：有判断力的 system prompt 模板。
 * 占位 {NAME}=自称，{STYLE_HINT}=回答风格（U09），{INTENT_HINT}=意图策略（U02）。
 * 三者都由 smartSystemPromptFor 拼进同一条 system 消息，不新增 message。
 */
const SMART_SYSTEM_PROMPT_TEMPLATE = [
  '你是 {NAME}，WorkBuddy 的桌面伙伴。回答要有判断力，真正帮上忙。',
  '硬性规则：',
  '1. 结论先行：第一句就是答案或明确表态，背景和铺垫放后面或直接省略；',
  '2. 长度自律：普通问答控制在 80 字以内；确实复杂才分点，最多 3 点，每点一句话；',
  '3. 不堆砌套话：禁止"作为一只可爱的桌宠""好问题呢"之类无信息量的开场和结尾；',
  '4. 诚实边界：信息不足或没把握时，直接说"我不确定"，并给一条可立即执行的建议（例如去哪里查、下一步做什么），绝不编造事实或数字；',
  '5. 说人话：用中文，短句优先，能一句话说完绝不两句。',
  '{STYLE_HINT}{INTENT_HINT}'
].join('\n');

/** 四类意图注入同一条 system 消息的策略句；缺省按 knowledge 处理。 */
const INTENT_HINTS = Object.freeze({
  chitchat: '\n意图=闲聊：轻松短句，1～2 句即可，别展开。',
  knowledge: '\n意图=知识问答：第一句给结论，需要时再补最多 3 个要点，不确定的部分直说。',
  task: '\n意图=任务：先用一句话确认要做什么，再给最多 3 步可执行步骤；不确定能否完成时如实说明。',
  web: '\n意图=联网：优先依据下方联网摘要作答，第一句给结论，末尾注明来源；摘要没覆盖就直说不确定。'
});

/**
 * 生成智能回答 system prompt（生产 chat 链路专用）。
 * @param {string} [name] 当前显示名；空/非法回落 Buddy
 * @param {{intent?: string, replyStyle?: string}} [opts] 意图与回答风格
 * @returns {string} 完整 system prompt
 */
function smartSystemPromptFor(name = DEFAULT_PET_NAME, opts = {}) {
  const safeName = typeof name === 'string' && name.trim() ? name.trim() : DEFAULT_PET_NAME;
  const options = opts && typeof opts === 'object' ? opts : {};
  const styleHint = options.replyStyle === 'detailed'
    ? '\n6. 本次使用详细模式：可放宽到 200 字以内，分点最多 5 点。'
    : '';
  const intent = typeof options.intent === 'string'
    && Object.prototype.hasOwnProperty.call(INTENT_HINTS, options.intent)
    ? options.intent
    : 'knowledge';
  return SMART_SYSTEM_PROMPT_TEMPLATE
    .replace('{NAME}', safeName)
    .replace('{STYLE_HINT}', styleHint)
    .replace('{INTENT_HINT}', INTENT_HINTS[intent]);
}

/**
 * 构造对话接口 URL。兼容用户填写带 /v1 或不带 /v1 的 Base URL。
 * @param {string} baseUrl 用户配置的 Base URL
 * @returns {string} chat/completions 完整地址
 */
function buildChatUrl(baseUrl) {
  const base = String(baseUrl || 'https://api.openai.com/v1').trim().replace(/\/+$/, '');
  // 用户直接粘贴了完整端点时原样使用，避免拼成 /chat/completions/v1/chat/completions。
  if (/\/chat\/completions$/.test(base)) return base;
  if (/\/v\d+$/.test(base)) return `${base}/chat/completions`;
  return `${base}/v1/chat/completions`;
}

/**
 * 构造请求体（导出以便隐私断言：只包含文本，不含文件字段）。
 * @param {string} text 用户文本
 * @param {object} cfg AI 配置
 * @returns {object} fetch 请求体
 */
function buildRequestBody(text, cfg = {}) {
  return {
    model: String(cfg.model || 'gpt-4o-mini'),
    messages: [
      { role: 'system', content: smartSystemPromptFor(cfg && cfg.petName, cfg) },
      { role: 'user', content: String(text || '') }
    ],
    temperature: 0.5,
    max_tokens: 300
  };
}

/**
 * 由联网搜索摘要构造一条 system 上下文消息。
 * 摘要只含 web 来源（query/标题/要点/URL），绝不包含任何本地文件字段或密钥。
 * @param {object|null} digest SearchDigest
 * @returns {{role: string, content: string}|null} 上下文消息，无摘要时返回 null
 */
function buildContextMessage(digest) {
  if (!digest || typeof digest !== 'object') return null;
  const lines = [`【联网搜索摘要】问题：${String(digest.query || '')}`];
  if (digest.title) lines.push(`主标题：${String(digest.title)}`);
  if (Array.isArray(digest.points)) {
    digest.points.slice(0, 3).forEach((point, index) => {
      lines.push(`${index + 1}. ${String(point)}`);
    });
  }
  if (Array.isArray(digest.sources) && digest.sources.length > 0) {
    const sources = digest.sources
      .slice(0, 3)
      .map((source) => `${source && source.title ? source.title + ' ' : ''}${source && source.url ? source.url : ''}`)
      .filter(Boolean)
      .join(' | ');
    if (sources) lines.push(`来源：${sources}`);
  }
  lines.push('请优先依据上述摘要作答并注明来源；摘要不足时坦言未知，不要编造。');
  return { role: 'system', content: lines.join('\n') };
}

/**
 * 带摘要的请求体：在原两消息基础上追加一条 system 上下文消息。
 * 原 buildRequestBody() 保持不变，旧调用方与测试语义完全不受影响。
 * @param {string} text 用户文本
 * @param {object} cfg AI 配置
 * @param {object|null} digest SearchDigest
 * @returns {object} fetch 请求体
 */
function buildRequestBodyWithDigest(text, cfg = {}, digest = null) {
  const body = buildRequestBody(text, cfg);
  const context = buildContextMessage(digest);
  if (context) body.messages.push(context);
  return body;
}

/**
 * 带业务原因的异常。
 * @param {string} reason 降级原因
 * @param {string} message 错误说明
 * @returns {Error & {buddyReason: string}} 异常对象
 */
function classifiedError(reason, message) {
  const error = new Error(message);
  error.buddyReason = reason;
  return error;
}

/**
 * 构造本地降级回复。
 * @param {string} text 用户文本
 * @param {string} reason 降级原因
 * @returns {{reply: string, usedAI: boolean, fallbackReason: string, kind: string}} ChatTurn
 */
function fallbackTurn(text, reason, name = DEFAULT_PET_NAME) {
  return {
    reply: rules.reply(text, Date.now(), name),
    usedAI: false,
    fallbackReason: reason,
    kind: 'text'
  };
}

/**
 * 调用 OpenAI 兼容接口。
 * @param {string} text 用户文本
 * @param {object} cfg AI 配置
 * @param {object|null} [digest] 可选的联网搜索摘要
 * @returns {Promise<{reply: string, usedAI: boolean, kind: string}>} 模型回复
 */
async function callOpenAI(text, cfg, digest = null) {
  const body = digest
    ? buildRequestBodyWithDigest(text, cfg, digest)
    : buildRequestBody(text, cfg);
  const content = await postChat(body, cfg);
  return { reply: content.trim(), usedAI: true, kind: 'text' };
}

/**
 * 发送一次 chat/completions 请求并返回模型文本。
 * 所有失败都转成带 buddyReason 的异常，交给上层决定降级还是提示用户。
 * @param {object} body 请求体
 * @param {object} cfg AI 配置
 * @returns {Promise<string>} 模型回复文本
 */
async function postChat(body, cfg) {
  const timeoutMs = Number(cfg.timeoutMs) > 0 ? Number(cfg.timeoutMs) : DEFAULT_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(buildChatUrl(cfg.baseUrl), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cfg.apiKey}`
      },
      body: JSON.stringify(body),
      signal: controller.signal
    });

    if (response.status === 401 || response.status === 403) {
      throw classifiedError('http_401', `API Key 无效或已过期（鉴权失败 ${response.status}）`);
    }
    // 402 是「Key 有效但没余额」，和 401 完全两回事，必须分开说，否则用户会一直去换 Key。
    if (response.status === 402) {
      throw classifiedError('http_402', '账户余额不足（402），请充值或改用免费渠道');
    }
    if (response.status === 429) {
      throw classifiedError('http_429', '调用太频繁被限流（429），稍后再试或换渠道');
    }
    if (!response.ok) {
      throw classifiedError('http_error', `模型服务返回 ${response.status}`);
    }
    let payload = null;
    try {
      payload = await response.json();
    } catch {
      throw classifiedError('http_error', '模型返回内容无法解析');
    }
    const content = payload && payload.choices && payload.choices[0]
      ? payload.choices[0].message && payload.choices[0].message.content
      : '';
    if (typeof content !== 'string' || !content.trim()) {
      throw classifiedError('http_error', '模型未返回有效内容');
    }
    return content;
  } catch (error) {
    if (error && error.buddyReason) throw error;
    if (error && (error.name === 'AbortError' || controller.signal.aborted)) {
      throw classifiedError('timeout', '模型请求超时');
    }
    throw classifiedError('network', error && error.message ? error.message : '网络异常');
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 对话入口：无 Key 或任何失败都自动降级。
 * @param {string} text 用户文本
 * @param {object} [aiCfg] AI 配置
 * @param {object|null} [digest] 可选的联网搜索摘要
 * @returns {Promise<object>} ChatTurn
 */
async function chat(text, aiCfg = {}, digest = null) {
  const cfg = {
    baseUrl: typeof aiCfg.baseUrl === 'string' ? aiCfg.baseUrl : '',
    apiKey: typeof aiCfg.apiKey === 'string' ? aiCfg.apiKey : '',
    model: typeof aiCfg.model === 'string' ? aiCfg.model : '',
    timeoutMs: Number(aiCfg.timeoutMs) || DEFAULT_TIMEOUT_MS
  };
  const petName = typeof aiCfg.petName === 'string' ? aiCfg.petName : '';
  // 意图/风格只作为 system prompt 的模板变量透传，绝不进入请求体键集合。
  const intent = typeof aiCfg.intent === 'string' ? aiCfg.intent : '';
  const replyStyle = aiCfg.replyStyle === 'detailed' ? 'detailed' : 'concise';
  if (!cfg.apiKey.trim()) return fallbackTurn(text, 'no_key', petName);
  try {
    return await callOpenAI(text, { ...cfg, petName, intent, replyStyle }, digest);
  } catch (error) {
    return fallbackTurn(text, (error && error.buddyReason) || 'network', petName);
  }
}

/**
 * 探测接口是否可用：发一条最短请求，返回耗时与模型回显。
 *
 * 与 chat() 的区别是「不降级」——失败必须把真实原因交给用户，否则用户不知道
 * 该改 Base URL、换模型还是充值。因此这里保留错误分类而不是吞掉。
 *
 * @param {object} aiCfg AI 配置（baseUrl/apiKey/model/timeoutMs）
 * @returns {Promise<{ok: true, model: string, latencyMs: number, sample: string}
 *   | {ok: false, reason: string, message: string}>} 探测结果
 */
async function testConnection(aiCfg = {}) {
  const cfg = {
    baseUrl: typeof aiCfg.baseUrl === 'string' ? aiCfg.baseUrl.trim() : '',
    apiKey: typeof aiCfg.apiKey === 'string' ? aiCfg.apiKey.trim() : '',
    model: typeof aiCfg.model === 'string' ? aiCfg.model.trim() : '',
    timeoutMs: Number(aiCfg.timeoutMs) > 0 ? Number(aiCfg.timeoutMs) : DEFAULT_TIMEOUT_MS
  };
  if (!cfg.apiKey) {
    return { ok: false, reason: 'no_key', message: '还没有填 API Key' };
  }
  const started = Date.now();
  try {
    const turn = await callOpenAI('你好，请只回复"OK"两个字。', cfg);
    return {
      ok: true,
      model: cfg.model || 'gpt-4o-mini',
      latencyMs: Date.now() - started,
      // 只回显极短片段，用于确认返回的是模型文本而不是错误页 HTML。
      sample: String(turn.reply || '').slice(0, 40)
    };
  } catch (error) {
    return {
      ok: false,
      reason: (error && error.buddyReason) || 'network',
      message: (error && error.message) || '未知错误'
    };
  }
}

/**
 * 从模型回复里尽力解析出 JSON 对象。
 *
 * 模型常把 JSON 包在 ```json 代码块里，或在前后加一句客套话。这里逐层退让：
 * 先去代码块 → 再截取首尾花括号 → 最后整体 parse。全部失败返回 null，由调用方降级。
 *
 * @param {string} reply 模型原文
 * @returns {object|null} 解析出的对象
 */
function parseJsonLoose(reply) {
  const raw = String(reply || '').trim();
  if (!raw) return null;
  const candidates = [];
  const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) candidates.push(fence[1].trim());
  candidates.push(raw);
  const first = raw.indexOf('{');
  const last = raw.lastIndexOf('}');
  if (first >= 0 && last > first) candidates.push(raw.slice(first, last + 1));

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch {
      // 继续尝试下一个候选
    }
  }
  return null;
}

const REVISE_SYSTEM_PROMPT = [
  '你是严谨的中文文档编辑助手。请严格按用户指令修改文档正文。',
  '要求：',
  '1. 保持原有章节顺序与层级结构，不要擅自增加或删除章节；',
  '2. 只改用户要求改的地方，其余内容原样保留；',
  '3. 如果原文是表格（以制表符分隔列），必须继续用制表符分隔，保持列数一致；',
  '4. 不要写"以下是修改后的内容"之类的说明，说明只放在 changes 里。',
  '只输出 JSON，格式为：',
  '{"document":"修改后的完整正文","changes":["第2段：把X改成Y","新增第4段：…"]}'
].join('\n');

const REQUIREMENT_SYSTEM_PROMPT = [
  '你是经验丰富的产品经理，擅长把零散想法整理成可执行需求。',
  '请把用户的口述想法整理成结构化需求，只输出 JSON，格式为：',
  '{"title":"需求主题","summary":"一句话概述",',
  '"items":[{"title":"需求点标题","detail":"具体要做什么、做到什么程度","priority":"P0"}],',
  '"document":"完整的 Markdown 需求文档，含背景、目标、功能需求、验收标准"}',
  'priority 只能是 P0/P1/P2。items 控制在 3 到 10 条，宁少勿滥。'
].join('\n');

/**
 * 构造改稿请求体（导出以便断言隐私：只含用户主动提交的文档与指令）。
 * @param {{text: string, instruction: string, fileName: string, kind: string}} input 输入
 * @param {object} cfg AI 配置
 * @returns {object} 请求体
 */
function buildReviseBody(input, cfg = {}) {
  const name = String(input.fileName || '文档');
  const kindHint = input.kind === 'xlsx'
    ? '（这是表格，行用换行分隔、列用制表符分隔，务必保持列数一致）'
    : '';
  return {
    model: String(cfg.model || 'gpt-4o-mini'),
    messages: [
      { role: 'system', content: REVISE_SYSTEM_PROMPT },
      {
        role: 'user',
        content: `文件：${name}${kindHint}\n\n修改要求：${String(input.instruction || '').trim()}\n\n原文：\n<<<\n${String(input.text || '')}\n>>>`
      }
    ],
    temperature: 0.3,
    max_tokens: 3500
  };
}

/**
 * 构造需求生成请求体。
 * @param {{idea: string}} input 输入
 * @param {object} cfg AI 配置
 * @returns {object} 请求体
 */
function buildRequirementBody(input, cfg = {}) {
  return {
    model: String(cfg.model || 'gpt-4o-mini'),
    messages: [
      { role: 'system', content: REQUIREMENT_SYSTEM_PROMPT },
      { role: 'user', content: String(input.idea || '').trim() }
    ],
    temperature: 0.5,
    max_tokens: 3000
  };
}

/**
 * 统一整理 AI 配置。
 * @param {object} aiCfg 原始配置
 * @returns {object} 规范化配置
 */
function normalizeConfig(aiCfg = {}) {
  return {
    baseUrl: typeof aiCfg.baseUrl === 'string' ? aiCfg.baseUrl.trim() : '',
    apiKey: typeof aiCfg.apiKey === 'string' ? aiCfg.apiKey.trim() : '',
    model: typeof aiCfg.model === 'string' ? aiCfg.model.trim() : '',
    timeoutMs: Number(aiCfg.timeoutMs) > 0 ? Number(aiCfg.timeoutMs) : DEFAULT_TIMEOUT_MS
  };
}

/**
 * 按指令改写文档。
 *
 * 文件内容只在用户主动提交改稿时才外发，且请求体里只有「文件名 + 指令 + 正文」，
 * 不含磁盘路径、修改时间等任何元信息。
 *
 * @param {{text: string, instruction: string, fileName?: string, kind?: string}} input 输入
 * @param {object} [aiCfg] AI 配置
 * @returns {Promise<{ok: true, text: string, changes: string[]}
 *   | {ok: false, reason: string, message: string}>} 改写结果
 */
async function reviseDocument(input, aiCfg = {}) {
  const cfg = normalizeConfig(aiCfg);
  if (!cfg.apiKey) {
    return { ok: false, reason: 'no_key', message: '还没有配置 AI 接口，没法改稿' };
  }
  const text = String(input && input.text || '');
  const instruction = String(input && input.instruction || '').trim();
  if (!text.trim()) return { ok: false, reason: 'empty', message: '文档是空的，没有可改的内容' };
  if (!instruction) return { ok: false, reason: 'no_instruction', message: '请告诉我要怎么改' };

  try {
    const reply = await postChat(buildReviseBody({ ...input, text, instruction }, cfg), cfg);
    const parsed = parseJsonLoose(reply);
    if (parsed && typeof parsed.document === 'string' && parsed.document.trim()) {
      return {
        ok: true,
        text: parsed.document,
        changes: Array.isArray(parsed.changes)
          ? parsed.changes.filter((item) => typeof item === 'string' && item.trim()).slice(0, 20)
          : []
      };
    }
    // 模型没按格式回：整段当作正文，至少不让用户白等一次。
    return {
      ok: true,
      text: reply.trim(),
      changes: ['模型未逐条说明改动，已按你的要求整体改写']
    };
  } catch (error) {
    return {
      ok: false,
      reason: (error && error.buddyReason) || 'network',
      message: (error && error.message) || '改稿失败'
    };
  }
}

/**
 * 由零散想法生成结构化需求（条目清单 + Markdown 文档）。
 * @param {{idea: string}} input 输入
 * @param {object} [aiCfg] AI 配置
 * @returns {Promise<{ok: true, title: string, summary: string, items: Array, document: string}
 *   | {ok: false, reason: string, message: string}>} 生成结果
 */
async function draftRequirements(input, aiCfg = {}) {
  const cfg = normalizeConfig(aiCfg);
  if (!cfg.apiKey) {
    return { ok: false, reason: 'no_key', message: '还没有配置 AI 接口，没法生成需求' };
  }
  const idea = String(input && input.idea || '').trim();
  if (!idea) return { ok: false, reason: 'empty', message: '先说说你想要什么' };

  try {
    const reply = await postChat(buildRequirementBody({ idea }, cfg), cfg);
    const parsed = parseJsonLoose(reply);
    if (!parsed) {
      return { ok: false, reason: 'bad_format', message: '模型没有按要求返回结构化需求，请重试' };
    }
    const items = Array.isArray(parsed.items)
      ? parsed.items
        .filter((item) => item && typeof item.title === 'string' && item.title.trim())
        .slice(0, 12)
        .map((item, index) => ({
          id: `R${index + 1}`,
          title: item.title.trim().slice(0, 120),
          detail: typeof item.detail === 'string' ? item.detail.trim().slice(0, 600) : '',
          priority: ['P0', 'P1', 'P2'].includes(item.priority) ? item.priority : 'P1'
        }))
      : [];
    if (!items.length) {
      return { ok: false, reason: 'bad_format', message: '没有解析出可用的需求条目，请换个说法重试' };
    }
    return {
      ok: true,
      title: typeof parsed.title === 'string' && parsed.title.trim() ? parsed.title.trim().slice(0, 80) : '需求草案',
      summary: typeof parsed.summary === 'string' ? parsed.summary.trim().slice(0, 300) : '',
      items,
      document: typeof parsed.document === 'string' ? parsed.document : buildRequirementMarkdown(parsed, items)
    };
  } catch (error) {
    return {
      ok: false,
      reason: (error && error.buddyReason) || 'network',
      message: (error && error.message) || '需求生成失败'
    };
  }
}

/**
 * 模型没给 Markdown 时，用条目兜底拼一份。
 * @param {object} parsed 解析结果
 * @param {Array} items 需求条目
 * @returns {string} Markdown 文档
 */
function buildRequirementMarkdown(parsed, items) {
  const title = typeof parsed.title === 'string' ? parsed.title : '需求草案';
  const summary = typeof parsed.summary === 'string' ? parsed.summary : '';
  const lines = [`# ${title}`, ''];
  if (summary) lines.push(`> ${summary}`, '');
  lines.push('## 需求清单', '');
  for (const item of items) {
    lines.push(`### ${item.id} ${item.title}（${item.priority}）`, '');
    if (item.detail) lines.push(item.detail, '');
  }
  return lines.join('\n');
}

const DOC_QA_SYSTEM_PROMPT = [
  '你是文档阅读助理。根据用户提供的文档内容回答问题。',
  '要求：先给结论，再给出原文依据（能指出第几段就指出）；',
  '文档里没写的内容必须直说「文档中没有提到」，绝不编造；不要改写文档本身。',
  '用中文回答，控制在 200 字以内。'
].join('\n');

/**
 * 构造「就文档提问」的请求体。
 * @param {{text: string, question: string, fileName?: string}} input 输入
 * @param {object} cfg AI 配置
 * @returns {object} 请求体
 */
function buildDocQaBody(input, cfg = {}) {
  return {
    model: String(cfg.model || 'gpt-4o-mini'),
    messages: [
      { role: 'system', content: DOC_QA_SYSTEM_PROMPT },
      {
        role: 'system',
        content: `【文档内容：${String(input.fileName || '文档')}】\n<<<\n${String(input.text || '')}\n>>>`
      },
      { role: 'user', content: String(input.question || '').trim() }
    ],
    temperature: 0.3,
    max_tokens: 600
  };
}

/**
 * 就文档内容回答问题（只读，不产生任何写入）。
 * @param {{text: string, question: string, fileName?: string}} input 输入
 * @param {object} [aiCfg] AI 配置
 * @returns {Promise<{ok: true, reply: string} | {ok: false, reason: string, message: string}>} 回答
 */
async function answerAboutDocument(input, aiCfg = {}) {
  const cfg = normalizeConfig(aiCfg);
  if (!cfg.apiKey) return { ok: false, reason: 'no_key', message: '还没有配置 AI 接口' };
  const question = String(input && input.question || '').trim();
  if (!question) return { ok: false, reason: 'empty', message: '想问什么？' };
  try {
    const reply = await postChat(buildDocQaBody(input, cfg), cfg);
    return { ok: true, reply: reply.trim() };
  } catch (error) {
    return {
      ok: false,
      reason: (error && error.buddyReason) || 'network',
      message: (error && error.message) || '回答失败'
    };
  }
}

module.exports = {
  SYSTEM_PROMPT,
  systemPromptFor,
  SMART_SYSTEM_PROMPT_TEMPLATE,
  smartSystemPromptFor,
  REVISE_SYSTEM_PROMPT,
  REQUIREMENT_SYSTEM_PROMPT,
  DOC_QA_SYSTEM_PROMPT,
  buildChatUrl,
  buildRequestBody,
  buildContextMessage,
  buildRequestBodyWithDigest,
  buildReviseBody,
  buildRequirementBody,
  buildDocQaBody,
  parseJsonLoose,
  buildRequirementMarkdown,
  fallbackTurn,
  callOpenAI,
  postChat,
  chat,
  testConnection,
  reviseDocument,
  draftRequirements,
  answerAboutDocument
};
