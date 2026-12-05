/**
 * 渲染进程通用工具：DOM helper、HTML 转义、buddyAPI 包装与统一中文文案。
 * 渲染层禁止出现 IPC 通道字符串，只能通过 window.buddyAPI 调用。
 */

/** 统一中文文案池。含自称的文案用 {NAME} 占位，由 fillPetName 按当前形象填充。 */
export const STRINGS = Object.freeze({
  APP_NAME: 'WorkBuddy Buddy',
  PET_WELCOME: '嗨，我是 {NAME}！点我一下试试～',
  PET_LINES: Object.freeze([
    '今天也要加油哦~',
    '点我有惊喜！',
    '要不要记个待办？',
    '我会一直陪着你。',
    '摸摸头，心情好一点了吗？',
    '找文件交给我吧！',
    '休息一下，喝口水吧～',
    '嘿嘿，被你发现啦！',
    '桌面有我，不孤单。',
    '轻轻一点，快乐加倍。'
  ]),
  CHAT_TITLE: '和 {NAME} 聊天',
  CHAT_WELCOME: '嗨！我是 {NAME}。没有配置密钥也能和我聊天哦～',
  CHAT_DROP_HINT: '松开就把文件交给 {NAME}',
  CHAT_PLACEHOLDER: '说点什么，或试试“帮我找上周的周报”…',
  CHAT_SEND: '发送',
  CHAT_LOCAL_MODE: '本地规则模式',
  CHAT_AI_MODE: 'AI 模式',
  CHAT_FALLBACK_HINT: '（AI 暂不可用，已自动切换到本地回复）',
  FILES_EMPTY: '没找到相关文件，试试换个关键词或检查索引目录。',
  FILE_OPEN: '打开',
  FILE_REVEAL: '打开所在位置',
  TODO_TITLE: '我的待办',
  TODO_PLACEHOLDER: '要做什么？',
  TODO_ADD: '添加',
  TODO_EMPTY: '还没有待办，添加一条吧～',
  TODO_DUE: '截止',
  TODO_DELETE: '删除',
  TODO_ALL: '全部',
  TODO_OVERDUE: '已过期',
  TODO_SUB_NONE: '不细分',
  SETTINGS_TITLE: '设置',
  SET_AI: 'AI 接口配置',
  SET_BASE_URL: 'API Base URL',
  SET_API_KEY: 'API Key',
  SET_MODEL: '模型名称',
  SET_TIMEOUT: '超时（毫秒）',
  SET_SAVE: '保存 AI 设置',
  SET_DIRS: '索引目录',
  SET_DIR_ADD: '添加目录',
  SET_DIR_REMOVE: '移除',
  SET_REBUILD: '重新索引',
  SET_INDEX_STATUS: '索引状态',
  SET_GENERAL: '通用',
  SET_REMINDER: '到点提醒',
  SET_AUTOLAUNCH: '开机自启（仅本地保存）',
  SAVED: '已保存',
  FAILED: '操作失败，请稍后重试',

  // —— 增量：形象 / 3D / 搜索（旧键一律不改不删）——
  SET_APPEARANCE: '形象',
  SET_APPEARANCE_TYPE: '形象类型',
  SET_SKIN_2D: '2D 立绘',
  SET_SKIN_3D: '3D 模型',
  SET_SKIN_BLUE: '默认蓝紫',
  SET_SKIN_SHADOW: '暗影黑金',
  SET_SKIN_FORTUNE: '暴富金',
  SET_SKIN_QUANTUM: '量子白',
  SET_GLB_LOAD: '加载本地 .glb（P1）',
  SET_GLB_RESET: '重置为程序化形象',
  SET_SEARCH: '联网搜索',
  SET_SEARCH_ENABLE: '启用联网搜索',
  SET_SEARCH_MODE: '搜索模式',
  SET_SEARCH_PUBLIC: '公开兜底（无需密钥）',
  SET_SEARCH_CUSTOM: '第三方 API（P1）',
  SET_SEARCH_BASE_URL: '搜索 Base URL（P1）',
  SET_SEARCH_KEY: '搜索 Key（P1，仅本地保存）',
  SET_SEARCH_ENGINE: '引擎类型（P1）',
  CHAT_SEARCH_MODE: '联网增强',
  CHAT_SOURCES: '来源',
  CHAT_SEARCH_UNAVAILABLE: '联网搜索暂不可用，已用本地知识回答。',
  PET_3D_LOADING: '3D 形象加载中…',
  PET_3D_FAILED: '3D 形象加载失败，已切回 2D。',

  // —— 定制增量：主题调色 / 我的角色 / 关于署名（旧键不改不删）——
  SET_THEME: '主题调色',
  SET_THEME_PRESET: '预设主题',
  SET_THEME_PRESET_DEEP: '深空蓝',
  SET_THEME_PRESET_WARM: '暖阳橙',
  SET_THEME_PRESET_FOREST: '森林绿',
  SET_THEME_PRESET_SAKURA: '樱花粉',
  SET_THEME_COLORS: '自定义配色',
  SET_THEME_RESET: '恢复默认',
  SET_THEME_BG: '面板背景图',
  SET_THEME_BG_UPLOAD: '上传背景图',
  SET_THEME_BG_CLEAR: '清除背景图',
  SET_THEME_BG_NONE: '当前：无',
  SET_THEME_EXPORT: '导出主题 JSON',
  SET_THEME_IMPORT: '导入主题',
  SET_THEME_PREVIEW: '实时预览：面板/聊天配色随改随变',
  SET_ROLE: '我的角色',
  SET_ROLE_CURRENT: '当前角色',
  SET_ROLE_BUILTIN: '内置皮肤',
  SET_ROLE_CUSTOM: '自定义角色 ✓',
  SET_ROLE_UPLOAD: '上传角色图片',
  SET_ROLE_ORIGINAL: '使用原图不抠图',
  SET_ROLE_APPLY: '应用为桌宠角色',
  SET_ROLE_RESET: '重置为内置形象',
  SET_ROLE_TOLERANCE: '容差',
  SET_ROLE_PREVIEW_ORIGINAL: '原图预览',
  SET_ROLE_PREVIEW_CUTOUT: '去背后预览',
  SET_ROLE_HINT: '支持 PNG / JPG / JPEG / WEBP，单文件 ≤10MB；图片仅在本机处理，不会联网上传。图片版权与合规性由上传者自行负责。',
  SET_ABOUT: '关于与署名许可',
  ABOUT_TITLE: '关于 / 第三方署名许可',
  ROLE_ERR_SIZE: '图片过大，请选择 10MB 以内的图片',
  ROLE_ERR_FORMAT: '仅支持 PNG / JPG / JPEG / WEBP 图片',
  ROLE_ERR_DECODE: '图片解码失败，请换一张图片重试',
  ROLE_ERR_CUTOUT: '抠图失败，已保留当前角色，可试试「使用原图不抠图」',
  ROLE_OK_APPLIED: '已应用为桌宠角色，重启后仍然生效',
  ROLE_RESET_OK: '已重置为内置形象',
  THEME_OK: '主题已即时生效',
  THEME_RESET_OK: '已恢复默认主题',

  // —— 智能化升级增量：角色改名 / 3D 款式 / 回答风格（旧键不改不删）——
  SET_ROLE_LIST: '角色列表（上限 20）',
  SET_ROLE_RENAME: '改名',
  SET_ROLE_RENAME_TITLE: '给角色改名',
  SET_ROLE_RENAME_HINT: '改名后聊天自称会同步更新，历史消息不回溯。',
  SET_ROLE_NAME_INPUT: '角色名字（≤40 字）',
  SET_ROLE_USED: '✓ 使用中',
  SET_ROLE_EMPTY: '还没有自定义角色，上传一张图片试试。',
  SET_ROLE_LIMIT: '最多保存 20 个角色，请先删除不用的角色。',
  SET_ROLE_RENAME_OK: '改名成功，自称已同步更新',
  SET_STYLE3D: '3D 款式',
  SET_STYLE3D_HINT: '点卡片即时换装并持久化；经典款为升级前的紫色小球。',
  MECH_ORIGINAL_NOTICE: '3D 机甲形象为原创设计，非官方授权角色',
  SET_REPLY_STYLE: '回答风格',
  SET_REPLY_STYLE_CONCISE: '简洁（≤80 字）',
  SET_REPLY_STYLE_DETAILED: '详细（≤200 字）',
  CHAT_INTENT_TAG: '策略',
  CHAT_INTENT_LABEL: Object.freeze({
    chitchat: '闲聊',
    knowledge: '问答',
    task: '任务',
    web: '联网'
  }),

  // —— 网络能力增量：联网状态徽标 / 离线提示（旧键不改不删）——
  NET_CHECKING: '网络检测中…',
  NET_ONLINE: '已联网',
  NET_OFFLINE: '无法访问互联网',
  NET_OFFLINE_HINT: '无法访问互联网：请检查 Wi-Fi 或网线后再试～',

  // —— 抠图工作台增量：手动抠图入口与结果提示（旧键不改不删）——
  SET_ROLE_EDITOR: '手动抠图',
  SET_ROLE_EDITOR_TITLE: '打开抠图工作台，吸色 / 橡皮 / 恢复笔刷手工精修',
  ROLE_EDITOR_NEED_IMAGE: '请先选择一张角色图片，再打开抠图工作台',
  ROLE_EDITOR_OPEN_FAILED: '抠图工作台打开失败，请稍后重试',
  ROLE_EDITOR_FAILED: '抠图工作台回传失败，可重试或改用「使用原图不抠图」',
  ROLE_EDITOR_OK: '已完成手动抠图，可点「应用为桌宠角色」'
});

/**
 * 皮肤 → 显示名 的唯一映射（渲染进程侧）。
 * 五个名字必须与 panel.html 五张 skin-card 上的文字逐字一致。
 * 主进程侧 main/constants.js 有同名映射；test/pet-name.test.js 会解析本文件源码
 * 并断言两份映射完全相同，避免跨进程漂移。
 */
export const SKIN_NAMES = Object.freeze({
  'rich-cat': '暴富喵',
  'scientist-cat': '物理喵',
  'steampunk-cat': '蒸汽喵',
  'naiwa-frog': '奶蛙',
  'xiaofeiyu': '小肥鱼'
});

/** 未知皮肤 / 3D 程序化形象 / 配置缺失时的回退自称。 */
export const DEFAULT_PET_NAME = 'Buddy';

/** 3D 机甲款式白名单（与 main/constants.js 的 STYLE3D_IDS 镜像，由单测比对）。 */
export const STYLE3D_IDS = Object.freeze([
  'vanguard-blue', 'strike-red', 'phantom-black', 'classic-purple'
]);
/** 3D 默认款式。 */
export const DEFAULT_STYLE3D = 'vanguard-blue';

/**
 * 由形象配置解析当前自称：2D 且皮肤在白名单内时用皮肤名，3D / 未知一律回退 Buddy。
 *
 * 智能化升级增量：第二参 roleName 为可选，渲染层只接收主进程已解析好的名字字符串，
 * 永不接触角色列表（1 参调用行为完全不变，user: → Buddy）。
 * @param {object|null} [appearance] 形象配置 { type, skin, model, style3d }
 * @param {string} [roleName] 可选：当前 user:<uuid> 角色已解析好的名字
 * @returns {string} 当前显示名
 */
export function petNameFor(appearance = null, roleName = '') {
  if (!appearance || typeof appearance !== 'object') return DEFAULT_PET_NAME;
  // 3D 是程序化几何体，不属于任何一套立绘，统一叫 Buddy。
  if (appearance.type && appearance.type !== '2d') return DEFAULT_PET_NAME;
  const skin = appearance.skin;
  if (typeof skin === 'string' && skin.startsWith('user:')) {
    if (typeof roleName === 'string' && roleName.trim()) return roleName.trim().slice(0, 40);
    return DEFAULT_PET_NAME;
  }
  return Object.prototype.hasOwnProperty.call(SKIN_NAMES, skin)
    ? SKIN_NAMES[skin]
    : DEFAULT_PET_NAME;
}

/**
 * 用当前自称填充文案模板中的 {NAME} 占位符。
 * @param {string} template 文案模板
 * @param {string} [name] 当前自称；空值或非法值回退 Buddy
 * @returns {string} 填充后的文案
 */
export function fillPetName(template, name = DEFAULT_PET_NAME) {
  const safeName = typeof name === 'string' && name.trim() ? name.trim() : DEFAULT_PET_NAME;
  const source = template === null || template === undefined ? '' : String(template);
  return source.split('{NAME}').join(safeName);
}

/** 宠物窗启动气泡文案。 @param {string} [name] 当前自称 @returns {string} 文案 */
export function petWelcome(name = DEFAULT_PET_NAME) {
  return fillPetName(STRINGS.PET_WELCOME, name);
}

/** 面板聊天页标题。 @param {string} [name] 当前自称 @returns {string} 文案 */
export function chatTitle(name = DEFAULT_PET_NAME) {
  return fillPetName(STRINGS.CHAT_TITLE, name);
}

/** 面板聊天欢迎语。 @param {string} [name] 当前自称 @returns {string} 文案 */
export function chatWelcome(name = DEFAULT_PET_NAME) {
  return fillPetName(STRINGS.CHAT_WELCOME, name);
}

/** 面板拖放提示文案。 @param {string} [name] 当前自称 @returns {string} 文案 */
export function chatDropHint(name = DEFAULT_PET_NAME) {
  return fillPetName(STRINGS.CHAT_DROP_HINT, name);
}

/**
 * 把 #RGB / #RRGGBB / #RRGGBBAA 色值转成 "r,g,b" 分量串，供 rgba(var(--x-rgb), a) 使用。
 * 非法输入返回空串（调用方据此跳过分量变量）。
 * @param {string} hex 十六进制色值
 * @returns {string} "r,g,b" 或空串
 */
export function rgbOf(hex) {
  const match = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.exec(
    String(hex === null || hex === undefined ? '' : hex).trim()
  );
  if (!match) return '';
  let body = match[1];
  if (body.length === 3) body = body.split('').map((ch) => ch + ch).join('');
  const r = parseInt(body.slice(0, 2), 16);
  const g = parseInt(body.slice(2, 4), 16);
  const b = parseInt(body.slice(4, 6), 16);
  return `${r},${g},${b}`;
}

/**
 * 解码图片文件为可绘制位图（主题背景图与角色抠图共用）。
 * 优先 createImageBitmap（Chromium 104 原生支持），失败回退 <img> + objectURL。
 * 全程本地解码，无网络请求。
 * @param {File|Blob} file 图片文件
 * @returns {Promise<{image: CanvasImageSource, width: number, height: number, close?: Function}>} 位图
 */
export function decodeImageFile(file) {
  if (typeof createImageBitmap === 'function') {
    return createImageBitmap(file)
      .then((bitmap) => ({
        image: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        close: () => bitmap.close()
      }))
      .catch(() => decodeImageViaElement(file));
  }
  return decodeImageViaElement(file);
}

/**
 * <img> + objectURL 回退解码。
 * @param {File|Blob} file 图片文件
 * @returns {Promise<{image: HTMLImageElement, width: number, height: number}>} 位图
 */
function decodeImageViaElement(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve({
        image,
        width: image.naturalWidth || image.width,
        height: image.naturalHeight || image.height
      });
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('ROLE_ERR_DECODE'));
    };
    image.src = url;
  });
}

/**
 * 查询单个元素。
 * @param {string} selector CSS 选择器
 * @param {ParentNode} [root] 查找根
 * @returns {Element|null} 元素
 */
export function $(selector, root = document) {
  return root.querySelector(selector);
}

/**
 * 查询多个元素。
 * @param {string} selector CSS 选择器
 * @param {ParentNode} [root] 查找根
 * @returns {Element[]} 元素数组
 */
export function $$(selector, root = document) {
  return Array.from(root.querySelectorAll(selector));
}

/**
 * HTML 转义，防止用户输入或文件名注入。
 * @param {unknown} value 输入
 * @returns {string} 转义后字符串
 */
/** & 用 \x26 书写，避免源码中的 HTML 实体字面量被工具链二次解码。 */
export function escapeHtml(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '\x26amp;')
    .replace(/</g, '\x26lt;')
    .replace(/>/g, '\x26gt;')
    .replace(/"/g, '\x26quot;')
    .replace(/'/g, '\x26#39;');
}

/**
 * 时间戳格式化。
 * @param {number} timestamp Unix 毫秒
 * @returns {string} 本地化时间字符串
 */
export function formatTime(timestamp) {
  const numeric = Number(timestamp);
  if (!Number.isFinite(numeric) || numeric <= 0) return '';
  const date = new Date(numeric);
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} `
    + `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * 时长格式化（秒 → m:ss / h:mm:ss）。音频播放进度与曲目时长专用。
 * 注意与 formatTime（Unix 毫秒 → 日期时间，供待办等使用）语义不同——
 * 音乐分区禁止使用 formatTime（秒会被当成毫秒时间戳格式化成 1970-01-01）。
 * @param {number} seconds 时长秒数
 * @returns {string} "0:00" / "3:05" / "1:02:03"
 */
export function formatDuration(seconds) {
  const total = Number(seconds);
  if (!Number.isFinite(total) || total <= 0) return '0:00';
  const whole = Math.floor(total);
  const pad = (value) => String(value).padStart(2, '0');
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const secs = whole % 60;
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(secs)}` : `${minutes}:${pad(secs)}`;
}

/**
 * 统一解包 ApiResult。
 * @param {Promise<object>} promise buddyAPI 调用
 * @returns {Promise<{ok: boolean, data?: unknown, error?: object}>} 解包结果
 */
export async function unwrap(promise) {
  try {
    const result = await promise;
    if (result && result.ok) return { ok: true, data: result.data };
    return { ok: false, error: result && result.error ? result.error : { code: 'E_UNKNOWN', message: STRINGS.FAILED } };
  } catch (error) {
    return { ok: false, error: { code: 'E_INTERNAL', message: error && error.message ? error.message : STRINGS.FAILED } };
  }
}

/**
 * 从数组中随机取一项，可避免与上一项相同。
 * @param {Array<string>} items 候选数组
 * @param {string} [previous] 上一次取值
 * @returns {string} 选中项
 */
export function randomPick(items, previous = '') {
  if (!Array.isArray(items) || items.length === 0) return '';
  if (items.length === 1) return items[0];
  let index = Math.floor(Math.random() * items.length);
  if (items[index] === previous) index = (index + 1) % items.length;
  return items[index];
}
