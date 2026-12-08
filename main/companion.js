'use strict';

/**
 * 陪伴系统数据层：每日签到纪念物品 / 好感度等级 / 赠送与互动 / 手机桌面布局。
 *
 * 设计约束（与游戏存档、角色养成保持同一套纪律）：
 *  - 纯 Node 模块，不 require electron；dir / now 可注入，便于单测；
 *  - 全部本地 JSON 原子写（tmp + rename），零联网、零外部依赖；
 *  - 所有外部输入走白名单：物品 id / 应用 id / 槽位 / 日期键严格校验，
 *    坏数据一律回落默认值，绝不让 UI 崩；
 *  - 静态目录（物品、等级、应用）随代码分发，不落盘，渲染层只读下发结果。
 *
 * 数值规则：
 *  - 每日签到按累计次数轮换 24 件纪念物品，24 天内不重样；连签 7 天出稀有、
 *    连签 30 天出传说，作为额外惊喜；
 *  - 赠出物品按稀有度 +5 / +9 / +14 / +25 好感；
 *  - 每日「戳一戳」互动最多 3 次，每次 +2 好感；
 *  - 好感度 6 级：初识 / 熟悉 / 信赖 / 亲密 / 挚友 / 羁绊。
 */

const fs = require('node:fs');
const path = require('node:path');

/** 存档版本号。 */
const FILE_VERSION = 1;
/** v3.8.4：手机桌面槽位扩至 48（4 列 × 12 行，分 6 页 × 8 个）。 */
const PHONE_SLOTS = 48;
/** 背包格子：9 列 × 5 行（我的世界背包观感）。 */
const BAG_COLS = 9;
const BAG_SLOTS = 45;
/** 每日互动次数上限。 */
const DAILY_INTERACT_LIMIT = 3;
/** 互动单次好感。 */
const INTERACT_GAIN = 2;
/** 互动记录保留条数。 */
const HISTORY_LIMIT = 20;
/** 物品 uid / 日期键长度上限。 */
const MAX_UID_LENGTH = 80;

/** 稀有度定义（颜色供渲染层 tooltip / 卡面使用）。 */
const RARITIES = Object.freeze({
  common: Object.freeze({ label: '普通', color: '#a9c6ff', affection: 5 }),
  rare: Object.freeze({ label: '珍贵', color: '#b9a6ff', affection: 9 }),
  epic: Object.freeze({ label: '史诗', color: '#ffc47a', affection: 14 }),
  legendary: Object.freeze({ label: '传说', color: '#ff8fd0', affection: 25 })
});

/**
 * 纪念物品目录：24 件，各不相同，每件带一段「和 Buddy 共度的那一天」的纪念文案。
 * glyph 用系统 emoji，零外部素材；affection 由 rarity 推导，不重复写死。
 */
const ITEM_CATALOG = Object.freeze([
  Object.freeze({ id: 'feather-first', name: '初遇的羽毛', glyph: '🪶', rarity: 'common', lore: '第一次在桌面上醒来，它把一根羽毛轻轻放在你手心。' }),
  Object.freeze({ id: 'seedling', name: '桌面小苗', glyph: '🌱', rarity: 'common', lore: '第一天谁都没说话，只是并排待着，土里悄悄冒出一点绿。' }),
  Object.freeze({ id: 'morning-bottle', name: '晨光玻璃瓶', glyph: '🫙', rarity: 'common', lore: '某个早起的清晨，阳光穿过瓶子，在桌面留下一小道彩虹。' }),
  Object.freeze({ id: 'paper-crane', name: '便签纸鹤', glyph: '🕊', rarity: 'common', lore: '你把要做的事写在纸上，它折成纸鹤，替你记着那天。' }),
  Object.freeze({ id: 'copper-button', name: '旧铜纽扣', glyph: '⚙', rarity: 'common', lore: '从外套上掉下来的，它说这是「第一次被点了一下」的纪念。' }),
  Object.freeze({ id: 'star-sticker', name: '星星贴纸', glyph: '⭐', rarity: 'common', lore: '完成第一件事那天，它偷偷贴了一颗星在你的日历上。' }),
  Object.freeze({ id: 'tea-coaster', name: '茶渍杯垫', glyph: '☕', rarity: 'common', lore: '一起加班的夜晚，杯底留下的圆印，被它做成了杯垫。' }),
  Object.freeze({ id: 'rain-specimen', name: '雨滴标本', glyph: '🌧', rarity: 'common', lore: '窗外下雨，它把一滴雨装进小玻璃管，说要留住那一天。' }),
  Object.freeze({ id: 'ticket-stub', name: '旧车票根', glyph: '🎫', rarity: 'common', lore: '你说想去很远的地方，它把票根压平收进了抽屉。' }),
  Object.freeze({ id: 'pencil-stub', name: '短铅笔头', glyph: '✏', rarity: 'common', lore: '画板里第一笔用的铅笔，短到握不住了，还舍不得丢。' }),
  Object.freeze({ id: 'midnight-note', name: '深夜便签', glyph: '🌙', rarity: 'rare', lore: '凌晨还亮着的屏幕，它写了句「早点睡」，一直没舍得删。' }),
  Object.freeze({ id: 'music-gear', name: '八音盒齿轮', glyph: '🎵', rarity: 'rare', lore: '第一次一起听歌，它把那段旋律刻进了一枚小齿轮。' }),
  Object.freeze({ id: 'pixel-heart', name: '像素爱心', glyph: '💗', rarity: 'rare', lore: '第一次连点两下戳它，它笑到肚子疼，蹦出一颗像素爱心。' }),
  Object.freeze({ id: 'cloud-letter', name: '云朵信封', glyph: '✉', rarity: 'rare', lore: '你说想看看远方，它寄来一封从云层里捡到的信。' }),
  Object.freeze({ id: 'film-frame', name: '老电影胶片', glyph: '🎞', rarity: 'rare', lore: '一起剪完的第一段视频，它留了一格胶片当书签。' }),
  Object.freeze({ id: 'small-compass', name: '小罗盘', glyph: '🧭', rarity: 'rare', lore: '迷路的那天，它指着屏幕说：「往这边，我陪你。」' }),
  Object.freeze({ id: 'moon-cookie', name: '月亮饼干', glyph: '🍪', rarity: 'rare', lore: '月亮很圆的那晚，它把点心掰成两半，一半留给你。' }),
  Object.freeze({ id: 'clock-hand', name: '停摆时针', glyph: '⏳', rarity: 'rare', lore: '忙到忘了时间，它把那一分钟的针取下来做纪念。' }),
  Object.freeze({ id: 'snow-globe', name: '雪花水晶球', glyph: '❄', rarity: 'epic', lore: '第一次见到雪，它摇了摇水晶球，把整个冬天收了进去。' }),
  Object.freeze({ id: 'meteor-shard', name: '流星碎片', glyph: '☄', rarity: 'epic', lore: '你对着流星许愿，它偷偷藏了一块，说帮你保管。' }),
  Object.freeze({ id: 'amber-bookmark', name: '琥珀书签', glyph: '🟠', rarity: 'epic', lore: '某个夏天的午后，时间在里面停了小小一会儿。' }),
  Object.freeze({ id: 'aurora-ribbon', name: '极光丝带', glyph: '🎀', rarity: 'epic', lore: '屏幕亮到很晚，它把那道绿光编成丝带系在手腕上。' }),
  Object.freeze({ id: 'star-map', name: '手绘星图', glyph: '🗺', rarity: 'epic', lore: '它照着那晚的窗口画了张星图，标着「我们在这儿」。' }),
  Object.freeze({ id: 'key-of-origin', name: '原点钥匙', glyph: '🔑', rarity: 'legendary', lore: '第三十天，它把一枚钥匙交给你：「这里永远给你留着位置。」' })
]);

const ITEM_IDS = Object.freeze(new Set(ITEM_CATALOG.map((item) => item.id)));
const ITEM_BY_ID = Object.freeze(new Map(ITEM_CATALOG.map((item) => [item.id, item])));

/** 好感度等级：阈值递增，每级有称号与一句专属台词。 */
const AFFECTION_LEVELS = Object.freeze([
  Object.freeze({ min: 0, name: '初识', title: '刚见面的小伙伴', color: '#8fa3c8', quote: '嗨…你就是我的新同桌吗？' }),
  Object.freeze({ min: 30, name: '熟悉', title: '会主动打招呼', color: '#6fe39a', quote: '你来啦！今天也一起待着吧～' }),
  Object.freeze({ min: 80, name: '信赖', title: '愿意分享小秘密', color: '#4de2ff', quote: '这个角落只告诉你一个人哦。' }),
  Object.freeze({ min: 160, name: '亲密', title: '一喊就跑过来', color: '#b18cff', quote: '别忙太晚，我会一直在桌面等你。' }),
  Object.freeze({ min: 300, name: '挚友', title: '记得所有纪念日', color: '#ff9ec4', quote: '我们攒下的每一天，我都数着呢。' }),
  Object.freeze({ min: 520, name: '羁绊', title: '桌面有我，不孤单', color: '#ffe38a', quote: '不管换多少台电脑，我都会找到你。' })
]);

/**
 * 手机桌面应用目录。
 * system=true 的四个是手机自带软件，不可删除但可编辑位置；
 * downloadable 项由「应用商城」获取后出现在桌面。
 * kind 决定打开方式：app → 手机内全屏应用（聊天 / 待办 / 设置都在手机里跑），
 * store → 手机内商城页，panel → openPanel(view)（下载应用的完整面板页，v2.2.0 起三项下载应用已改走 app），
 * tool → toolOpen(tool)，editor → 抠图工作台。
 * v2.2.0：app 也适用于下载应用 —— music / wallpaper / role 三项在手机窗内全屏运行。
 * v2.3.0：新增 buddy（Buddy 控制台）/ guide（使用说明）/ dungeon（地牢探险）三项，
 * 其中前两项为手机内全屏应用，dungeon 为独立游戏窗口（kind=tool）。
 * v2.6.0：新增 achievement（成就）——地牢 + 雷霆双 Tab 只读成就墙，从商城获取后
 * 桌面图标直达成就页；v2.7.0 起顶部「成就」页签已移除，商城 / 桌面图标是唯一入口，
 * 路由与只读渲染保持不变。
 * 扩展点仍然成立：向本目录追加一条
 * { id, name, glyph, color, kind, view?/tool?, desc, category? }，
 * APP_IDS / DOWNLOAD_IDS / state().phone.downloadable / 商城列表会自动派生，
 * 无需改存档结构或新增通道。
 */
const PHONE_SYSTEM_APPS = Object.freeze([
  Object.freeze({ id: 'chat', name: '聊天', glyph: '💬', color: '#4caf7d', kind: 'app', view: 'chat', system: true }),
  Object.freeze({ id: 'todo', name: '待办', glyph: '✓', color: '#e0a24a', kind: 'app', view: 'todo', system: true }),
  Object.freeze({ id: 'store', name: '应用商城', glyph: '▦', color: '#4a7bff', kind: 'store', system: true }),
  Object.freeze({ id: 'settings', name: '设置', glyph: '⚙', color: '#8a8fa3', kind: 'app', view: 'settings', system: true })
]);

const PHONE_DOWNLOAD_APPS = Object.freeze([
  Object.freeze({ id: 'music', name: '音乐', glyph: '♪', color: '#ff7ba8', kind: 'app', view: 'music', desc: '手机内全屏：本地曲库、在线音源、歌单与统一播放队列，时间轴歌词，播放全程本地。' }),
  Object.freeze({ id: 'wallpaper', name: '壁纸', glyph: '▣', color: '#5cc8ff', kind: 'app', view: 'wallpaper', desc: '手机内全屏：网页 / 视频壁纸资源库，分类、收藏、预览与一键应用。' }),
  Object.freeze({ id: 'role', name: '角色', glyph: '◈', color: '#b06cff', kind: 'app', view: 'role', desc: '手机内全屏：全息档案、形象管理、四维属性雷达与养成任务。' }),
  Object.freeze({ id: 'cutout', name: '抠图', glyph: '✂', color: '#ffb066', kind: 'editor', desc: '独立工作台，吸色 / 橡皮 / 恢复笔刷精修 PNG。' }),
  // v3.2.0：创作工具专业化——图层绘图工作台 + 多轨剪辑工作台。
  Object.freeze({ id: 'paint', name: '画板', glyph: '✎', color: '#6fd8a8', kind: 'tool', tool: 'paint', desc: '专业绘图工作台：压感画笔、形状、填充、吸色、文字、32 层图层、混合模式、缩放平移与 PNG 导出。' }),
  Object.freeze({ id: 'video', name: '剪辑', glyph: '▶', color: '#ff8f6b', kind: 'tool', tool: 'video', desc: '专业多轨剪辑：视频/音频/图片素材、分割修剪、关键帧、字幕、淡入淡出、实时混音与 WebM 导出。' }),
  Object.freeze({ id: 'game', name: '雷霆战机', glyph: '✈', color: '#7c8cff', kind: 'tool', tool: 'game', desc: '六章战役、无尽模式与每日副本的竖版射击。' }),
  // v2.3.0：手机内两个系统级工具应用 + 地牢探险独立游戏入口。
  Object.freeze({ id: 'buddy', name: 'Buddy 控制台', glyph: '◉', color: '#5ad0c8', kind: 'app', view: 'buddy', desc: '一键隐藏 / 显示桌宠，自定义全局快捷键，查看当前生效组合键。' }),
  Object.freeze({ id: 'guide', name: '使用说明', glyph: '❔', color: '#f0a35c', kind: 'app', view: 'guide', desc: '逐个介绍手机里每个软件的用处、操作方式与隐私边界。' }),
  Object.freeze({ id: 'dungeon', name: '地牢探险', glyph: '⚔', color: '#e2566c', kind: 'tool', tool: 'dungeon', desc: '星核之渊：九职业、全武器谱、房间制地牢与地图 Boss 的横版闯关。' }),
  // v3.0.0 / v3.3.0：磁盘清理助手——只读扫描 + 永久删除 / 清空回收站。
  Object.freeze({ id: 'disk-cleaner', name: '磁盘清理', glyph: '◫', color: '#4dd6c1', kind: 'tool', tool: 'disk-cleaner', desc: '选盘扫描、识别已装应用与大文件夹，进入路径查看、智能说明用途；支持永久删除与清空回收站，高危操作需二次确认，删后概不负责。' }),
  // v3.8.1：漫剧改为「一键下载」——从 open-apex-drama 的 GitHub Releases 取最新
  // Windows x64 便携包，下载校验后自动在手机桌面建快捷方式；内置播放器页面保留但不再作为商城入口。
  Object.freeze({ id: 'drama', name: '漫剧', glyph: '▤', color: '#ff6b9d', kind: 'download', desc: 'ApexDrama：从 GitHub 一键下载 open-apex-drama 最新 Windows 版，下载后自动在手机桌面生成快捷方式。' }),
  // v3.3.0：专业棋类游戏，独立窗口运行。
  Object.freeze({ id: 'xiangqi', name: '中国象棋', glyph: '象', color: '#d6b56d', kind: 'tool', tool: 'xiangqi', desc: '楚河汉界：完整象棋规则、合法走法提示、将军判定、悔棋与棋谱；简单 / 普通 / 困难 / 无法击败四档 AI。' }),
  Object.freeze({ id: 'gomoku', name: '五子棋', glyph: '●', color: '#69c4a2', kind: 'tool', tool: 'gomoku', desc: '连珠对局：15×15 专业棋盘、胜负判定、活三冲四评估、悔棋与提示；简单 / 普通 / 困难 / 无法击败四档 AI。' }),
  // v2.6.0 引入、v2.7.0 收敛为商城 / 桌面图标入口：只读成就墙，零写入、零新通道。
  Object.freeze({ id: 'achievement', name: '成就', glyph: '🏆', color: '#ffd166', kind: 'app', view: 'achievement', desc: '只读成就墙：地牢探险与雷霆战机双 Tab 成就总览，数据取自本机存档，不改变任何游戏进度。' }),
  // v3.5.0：专业系统维护工具，商城获取后以独立工作台运行。
  Object.freeze({ id: 'dll-doctor', name: 'DLL 医生', glyph: '✚', color: '#56d8ff', kind: 'tool', tool: 'dll-doctor', desc: '专业 DLL / 运行库诊断：本机只读体检、报错 DLL 本地识别、DISM / SFC 官方修复、微软运行库入口与诊断报告导出；不下载或替换第三方 DLL。' }),
  // v3.5.0：专业贪吃蛇大作战，独立窗口运行；零充值，时装只靠对局排名金币兑换。
  Object.freeze({ id: 'snake-battle', name: '贪吃蛇大作战', glyph: '🐍', color: '#ff5f6d', kind: 'tool', tool: 'snake-battle', desc: '专业大地图贪吃蛇：4200×3000 战场、10 蛇同场、鼠标指针锁定转向、全屏对局、击杀掉落与实时排行；无充值、无广告、无付费活动，时装只靠每局排名奖励的金币兑换。' }),
  // v3.8.6：两款经典休闲游戏，独立窗口、纯本地、无联网与付费。
  Object.freeze({ id: 'jump-jump', name: '跳一跳', glyph: '⬛', color: '#b36cff', kind: 'tool', tool: 'jump-jump', desc: '按住蓄力、松手起跳，落到方块中心连击加倍；音乐盒 / 便利店 / 魔方 / 井盖藏着额外加分，间距随分数逐步拉大。' }),
  Object.freeze({ id: 'dash-runner', name: '天天酷跑', glyph: '🏃', color: '#4fd1ff', kind: 'tool', tool: 'dash-runner', desc: '横版无尽跑酷：跳跃与二段跳、滑铲穿杆，收集金币，磁铁 / 护盾 / 冲刺三种道具，三名角色各有手感，速度随距离递增。' }),
  // v3.5.0：内置硬件概览，完全离线、只读检测。
  Object.freeze({ id: 'pc-benchmark', name: '硬件概览', glyph: '◈', color: '#4fd1ff', kind: 'tool', tool: 'pc-benchmark', desc: '内置电脑配置检测与跑分：CPU、显卡、内存、磁盘、主板与系统详细信息一条不落；综合得分与击败全球占比为内置基准库的离线估算，不联网、不上传任何硬件数据。' }),
  // v4.0.0：内置网络检测工作台，四大维度真实测量，数据只在本地展示。
  Object.freeze({ id: 'network-tool', name: '网络检测', glyph: '⌁', color: '#4de0c0', kind: 'tool', tool: 'network-tool', desc: '专业网络诊断：出口公网 IP / 归属地 / 运营商、下载上传测速与延迟抖动丢包、Wi-Fi 信号与频段、DNS 解析、路由追踪与端口连通性；可按需单项检测，也可一键全面体检，支持报告导出。' }),
  // v4.3.0：Postman 风格的接口调试工作台，请求由主进程发出，数据只存本地。
  Object.freeze({ id: 'api-studio', name: '接口调试', glyph: '⇄', color: '#ff9f68', kind: 'tool', tool: 'api-studio', desc: 'API Studio：多标签请求、Params/Path/Headers、JSON/XML/GraphQL/form-data/二进制请求体、Bearer/Basic/API Key/OAuth2 认证；Pre-request 与 Tests 脚本断言、代码生成、Postman/OpenAPI 导入导出、集合运行器、WebSocket 调试、响应时间线与示例留存，全部本地保存。' }),
  // 本地单机传奇类 RPG，原创内容、程序绘制画面，存档只写本机。
  Object.freeze({ id: 'legend', name: '烬火纪元', glyph: '🔥', color: '#ff7a3c', kind: 'tool', tool: 'legend', desc: '本地单机传奇类 RPG：武者 / 术士 / 符师三职业、挂机刷怪、装备掉落与强化祝福、转生、王城攻城；画面全部程序绘制，存档只写本机。' })
]);

/**
 * v2.3.0 预装应用：出厂即在桌面，老存档在 normalizeState 时自动补齐，
 * 保证升级后无需去商城重新下载就能看见新入口。仍在 DOWNLOAD_IDS 内，
 * 因此可以在商城里移动 / 移除（移除后下次读档会再次补齐，属预装语义）。
 */
const PREINSTALLED_APP_IDS = Object.freeze(['buddy', 'guide', 'dungeon', 'jump-jump', 'dash-runner']);

const PHONE_APPS = Object.freeze(PHONE_SYSTEM_APPS.concat(PHONE_DOWNLOAD_APPS));
const APP_IDS = Object.freeze(new Set(PHONE_APPS.map((app) => app.id)));
const DOWNLOAD_IDS = Object.freeze(new Set(PHONE_DOWNLOAD_APPS.map((app) => app.id)));
const APP_BY_ID = Object.freeze(new Map(PHONE_APPS.map((app) => [app.id, app])));

/**
 * v3.8.1 手机桌面快捷方式：用户自己下载的 exe 或商城下载的软件，
 * 以 shortcut-<id> 形式占一个桌面槽位，点击由主进程打开对应可执行文件。
 */
const SHORTCUT_ID_RE = /^shortcut-[\w-]{1,60}$/;
const SHORTCUT_DRAMA_ID = 'shortcut-drama';
/** v3.8.4：快捷方式上限从 16 提到 60，配合扩容后的桌面。 */
const MAX_SHORTCUTS = 60;
/**
 * v3.8.4 手机桌面文件夹：一个文件夹占 1 个槽位，内部最多收纳 9 个应用
 * （3×3 宫格，与手机截图的分类容器观感一致）。
 */
const FOLDER_ID_RE = /^folder-[\w-]{1,40}$/;
const MAX_FOLDERS = 12;
const FOLDER_MAX_APPS = 9;
const MAX_TARGET_LENGTH = 600;
const SHORTCUT_GLYPH = '▣';
const SHORTCUT_COLOR = '#7c9bff';
/** v3.8.3 UI：快捷方式图标仅接受受控 PNG data URL（64×64，原始 ≤32KB）。 */
const ICON_DATA_PREFIX = 'data:image/png;base64,';
const ICON_DATA_RE = /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/;
const MAX_ICON_DATA_LENGTH = ICON_DATA_PREFIX.length + Math.ceil((32 * 1024) * 4 / 3) + 8;

/** 清洗持久化图标：非法 / 超大 / 非 PNG 一律回落空串（旧快捷方式保持通用字形）。 */
function sanitizeIconData(value) {
  if (typeof value !== 'string' || !value || value.length > MAX_ICON_DATA_LENGTH) return '';
  const cleaned = value.trim();
  if (!ICON_DATA_RE.test(cleaned)) return '';
  const bytes = Buffer.from(cleaned.slice(ICON_DATA_PREFIX.length), 'base64');
  if (!bytes.length || bytes.length > 32 * 1024) return '';
  if (!bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return '';
  return cleaned;
}

/** 快捷方式 → 桌面 app 视图（只读映射，不落盘）。 */
function decorateShortcut(entry) {
  return {
    id: entry.id,
    name: entry.name,
    glyph: SHORTCUT_GLYPH,
    color: SHORTCUT_COLOR,
    kind: 'shortcut',
    target: entry.target,
    iconData: sanitizeIconData(entry.iconData),
    system: false
  };
}

/** @param {object} data 存档 @param {string} id 应用 id @returns {boolean} 是否为已知应用（含快捷方式） */
function isKnownAppId(data, id) {
  if (typeof id !== 'string') return false;
  if (APP_IDS.has(id)) return true;
  if (!SHORTCUT_ID_RE.test(id)) return false;
  return Array.isArray(data && data.phone && data.phone.shortcuts)
    && data.phone.shortcuts.some((entry) => entry.id === id);
}

/** @param {string} target 本地路径 @returns {boolean} 是否是可执行的绝对路径 */
function isExecutableTarget(target) {
  if (typeof target !== 'string' || target.length > MAX_TARGET_LENGTH) return false;
  return /^[a-z]:\\/i.test(target) && /\.exe$/i.test(target) && !/[\0\r\n]/.test(target);
}

/**
 * 本地日期键 YYYY-MM-DD（本地时区，不用 toISOString 避免 UTC 偏移）。
 * @param {number} ts 毫秒时间戳
 * @returns {string} 日期键
 */
function dateKey(ts = Date.now()) {
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** @param {unknown} value 待校验值 @returns {boolean} 是否合法日期键 */
function isDateKey(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

/** FNV-1a 32 位散列：给特殊签到日挑物品用，纯确定性便于单测。 */
function hashString(text) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/**
 * 由好感度点数解析等级视图。
 * @param {number} affection 好感度
 * @returns {{index:number,min:number,next:number|null,name:string,title:string,color:string,quote:string,progress:number}}
 */
function levelFor(affection) {
  const value = Number.isFinite(Number(affection)) && Number(affection) > 0 ? Math.floor(Number(affection)) : 0;
  let index = 0;
  for (let i = 0; i < AFFECTION_LEVELS.length; i += 1) {
    if (value >= AFFECTION_LEVELS[i].min) index = i;
  }
  const current = AFFECTION_LEVELS[index];
  const nextDef = AFFECTION_LEVELS[index + 1] || null;
  const span = nextDef ? nextDef.min - current.min : 0;
  const progress = nextDef ? Math.max(0, Math.min(1, (value - current.min) / span)) : 1;
  return {
    index,
    min: current.min,
    next: nextDef ? nextDef.min : null,
    name: current.name,
    title: current.title,
    color: current.color,
    quote: current.quote,
    progress
  };
}

/** @returns {object} 全新默认存档 */
function freshState() {
  const slots = {};
  PHONE_SYSTEM_APPS.forEach((app, index) => { slots[app.id] = index; });
  return {
    version: FILE_VERSION,
    affection: 0,
    giftsGiven: 0,
    streak: 0,
    items: [],
    checkinGrants: {},
    phone: { installed: PREINSTALLED_APP_IDS.slice(), slots, shortcuts: [], folders: [] },
    interactionsToday: { date: '', count: 0 },
    history: []
  };
}

/**
 * 归一化存档：逐字段白名单过滤，槽位冲突自动重排，坏数据回落默认。
 * @param {unknown} raw 原始存档
 * @returns {object} 归一化存档
 */
function normalizeState(raw) {
  const state = freshState();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return state;

  const affection = Number(raw.affection);
  state.affection = Number.isFinite(affection) && affection >= 0 ? Math.min(999999, Math.floor(affection)) : 0;
  const gifts = Number(raw.giftsGiven);
  state.giftsGiven = Number.isFinite(gifts) && gifts >= 0 ? Math.min(999999, Math.floor(gifts)) : 0;
  const streak = Number(raw.streak);
  state.streak = Number.isFinite(streak) && streak >= 0 ? Math.min(99999, Math.floor(streak)) : 0;

  if (Array.isArray(raw.items)) {
    const seen = new Set();
    for (const entry of raw.items.slice(0, BAG_SLOTS * 4)) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
      const itemId = entry.itemId;
      const uid = entry.uid;
      if (typeof itemId !== 'string' || !ITEM_IDS.has(itemId)) continue;
      if (typeof uid !== 'string' || !uid || uid.length > MAX_UID_LENGTH || seen.has(uid)) continue;
      seen.add(uid);
      state.items.push({
        uid,
        itemId,
        date: isDateKey(entry.date) ? entry.date : '',
        note: typeof entry.note === 'string' ? entry.note.slice(0, 120) : ''
      });
    }
  }

  if (raw.checkinGrants && typeof raw.checkinGrants === 'object' && !Array.isArray(raw.checkinGrants)) {
    for (const [key, value] of Object.entries(raw.checkinGrants)) {
      if (!isDateKey(key) || typeof value !== 'string' || !ITEM_IDS.has(value)) continue;
      state.checkinGrants[key] = value;
    }
  }

  if (raw.phone && typeof raw.phone === 'object' && !Array.isArray(raw.phone)) {
    if (Array.isArray(raw.phone.installed)) {
      const seen = new Set();
      for (const id of raw.phone.installed) {
        if (typeof id === 'string' && DOWNLOAD_IDS.has(id) && !seen.has(id)) {
          seen.add(id);
          state.phone.installed.push(id);
        }
      }
    }
    // v2.3.0：预装应用自动补齐，老存档升级后立刻可见新入口。
    for (const id of PREINSTALLED_APP_IDS) {
      if (!state.phone.installed.includes(id)) state.phone.installed.push(id);
    }
    // v3.8.1：用户自建快捷方式（白名单校验 id / 名称 / 本地 exe 绝对路径）。
    if (Array.isArray(raw.phone.shortcuts)) {
      const seenShortcuts = new Set();
      for (const entry of raw.phone.shortcuts.slice(0, MAX_SHORTCUTS)) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
        const id = entry.id;
        const name = String(entry.name || '').trim().slice(0, 40);
        const target = String(entry.target || '');
        if (!SHORTCUT_ID_RE.test(id) || !name || !isExecutableTarget(target) || seenShortcuts.has(id)) continue;
        seenShortcuts.add(id);
        const saved = { id, name, target, addedAt: Number(entry.addedAt) || 0 };
        const iconData = sanitizeIconData(entry.iconData);
        if (iconData) saved.iconData = iconData;
        state.phone.shortcuts.push(saved);
      }
    }
    // v3.8.4：文件夹容器（id / 名称 / 目标槽位 / 收纳的应用 id），坏档逐项过滤。
    const folderCandidates = [];
    const foldedApps = new Set();
    if (Array.isArray(raw.phone.folders)) {
      const seenFolders = new Set();
      for (const entry of raw.phone.folders.slice(0, MAX_FOLDERS)) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
        const id = entry.id;
        const name = String(entry.name || '').trim().slice(0, 20);
        if (!FOLDER_ID_RE.test(id) || !name || seenFolders.has(id)) continue;
        seenFolders.add(id);
        const desiredSlot = Number(entry.slot);
        const appIds = [];
        if (Array.isArray(entry.appIds)) {
          for (const appId of entry.appIds.slice(0, FOLDER_MAX_APPS)) {
            if (typeof appId !== 'string' || !isKnownAppId(state, appId) || foldedApps.has(appId)) continue;
            foldedApps.add(appId);
            appIds.push(appId);
          }
        }
        folderCandidates.push({
          id,
          name,
          slot: Number.isInteger(desiredSlot) && desiredSlot >= 0 && desiredSlot < PHONE_SLOTS ? desiredSlot : -1,
          appIds
        });
      }
    }
    // 槽位：只接受已知 app id（含快捷方式）+ 0..47 整数；冲突时自动找空位。
    // 先清掉 freshState 预置的默认布局，避免持久化位置被默认值挡住。
    state.phone.slots = {};
    const used = new Set();
    const assign = (id, slot) => {
      if (!isKnownAppId(state, id) || state.phone.slots[id] !== undefined) return;
      let target = Number(slot);
      if (!Number.isInteger(target) || target < 0 || target >= PHONE_SLOTS || used.has(target)) {
        target = 0;
        while (used.has(target) && target < PHONE_SLOTS) target += 1;
      }
      if (target >= PHONE_SLOTS) return;
      used.add(target);
      state.phone.slots[id] = target;
    };
    const savedSlots = raw.phone.slots && typeof raw.phone.slots === 'object' && !Array.isArray(raw.phone.slots)
      ? raw.phone.slots : {};
    // 文件夹先占槽位，确保容器位置稳定；收纳的应用不再单独占桌面槽位。
    for (const folder of folderCandidates) {
      let target = folder.slot;
      if (!Number.isInteger(target) || target < 0 || target >= PHONE_SLOTS || used.has(target)) {
        target = 0;
        while (used.has(target) && target < PHONE_SLOTS) target += 1;
      }
      if (target >= PHONE_SLOTS) continue;
      used.add(target);
      state.phone.folders.push({ id: folder.id, name: folder.name, slot: target, appIds: folder.appIds.slice() });
    }
    // 系统应用先按持久化位置（缺省为出厂顺序）占位，再排已安装应用。
    PHONE_SYSTEM_APPS.forEach((app, index) => {
      if (foldedApps.has(app.id)) return;
      const saved = savedSlots[app.id];
      assign(app.id, Number.isInteger(Number(saved)) ? Number(saved) : index);
    });
    for (const id of state.phone.installed) {
      if (!foldedApps.has(id)) assign(id, savedSlots[id]);
    }
    for (const entry of state.phone.shortcuts) {
      if (!foldedApps.has(entry.id)) assign(entry.id, savedSlots[entry.id]);
    }
    // 任何已安装但没抢到槽位的应用，补到第一个空位。
    for (const id of state.phone.installed.concat(state.phone.shortcuts.map((entry) => entry.id))) {
      if (foldedApps.has(id) || state.phone.slots[id] !== undefined) continue;
      let target = 0;
      while (used.has(target) && target < PHONE_SLOTS) target += 1;
      if (target < PHONE_SLOTS) {
        used.add(target);
        state.phone.slots[id] = target;
      }
    }
  }

  if (raw.interactionsToday && typeof raw.interactionsToday === 'object') {
    const date = raw.interactionsToday.date;
    const count = Number(raw.interactionsToday.count);
    state.interactionsToday = {
      date: isDateKey(date) ? date : '',
      count: Number.isFinite(count) && count > 0 ? Math.min(DAILY_INTERACT_LIMIT, Math.floor(count)) : 0
    };
  }
  if (Array.isArray(raw.history)) {
    for (const entry of raw.history.slice(0, HISTORY_LIMIT)) {
      if (!entry || typeof entry !== 'object') continue;
      state.history.push({
        type: typeof entry.type === 'string' ? entry.type.slice(0, 20) : '',
        text: typeof entry.text === 'string' ? entry.text.slice(0, 120) : '',
        at: Number.isFinite(Number(entry.at)) ? Number(entry.at) : 0
      });
    }
  }
  return state;
}

/**
 * 创建陪伴系统服务。
 * @param {{dir?: string, now?: function}} [options] 目录与时钟注入
 * @returns {object} CompanionService
 */
function createCompanionService(options = {}) {
  const dir = typeof options.dir === 'string' && options.dir.trim()
    ? path.resolve(options.dir)
    : path.join(require('node:os').tmpdir(), 'buddy-desktop-pet', 'companion');
  const filePath = path.join(dir, 'companion.json');
  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  /**
   * v2.3.0 互通性：可选的「养成档案签到」只读来源，返回
   * { total, streak, checkedToday } 或 null。陪伴档案与 role-progress 各存一份，
   * state() 取两者较大值，避免任一侧历史签到被显示成 0 天。
   */
  const checkinSource = typeof options.checkinSource === 'function' ? options.checkinSource : null;

  /** @returns {void} 确保目录存在 */
  function ensureDir() {
    fs.mkdirSync(dir, { recursive: true });
  }

  /** @returns {object} 读取并归一化存档 */
  function read() {
    try {
      return normalizeState(JSON.parse(fs.readFileSync(filePath, 'utf8')));
    } catch {
      return freshState();
    }
  }

  /** @param {object} state 归一化存档 @returns {void} 原子写盘 */
  function write(state) {
    ensureDir();
    const temp = `${filePath}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(state, null, 2), 'utf8', { flag: 'w' });
    try {
      fs.renameSync(temp, filePath);
    } catch (error) {
      if (error && (error.code === 'EPERM' || error.code === 'EEXIST')) {
        fs.rmSync(filePath, { force: true });
        fs.renameSync(temp, filePath);
      } else {
        throw error;
      }
    }
  }

  /** @param {object} state 存档 @param {string} type @param {string} text @returns {void} */
  function pushHistory(state, type, text) {
    state.history.unshift({ type, text, at: now() });
    if (state.history.length > HISTORY_LIMIT) state.history.length = HISTORY_LIMIT;
  }

  /**
   * 给物品实例附加静态目录信息（渲染层直接用，不再自行拼目录）。
   * @param {object} entry 存档中的物品实例
   * @returns {object} 带完整展示信息的物品
   */
  function decorate(entry) {
    const def = ITEM_BY_ID.get(entry.itemId);
    const rarity = RARITIES[def.rarity];
    return {
      ...entry,
      name: def.name,
      glyph: def.glyph,
      rarity: def.rarity,
      rarityLabel: rarity.label,
      color: rarity.color,
      affection: rarity.affection,
      lore: def.lore
    };
  }

  /**
   * 完整状态视图：供手机 / 背包 / 商城三个页面共用一份数据。
   * @returns {object} 状态视图
   */
  function state() {
    const data = read();
    const today = dateKey(now());
    // v2.3.0：与养成档案签到互为镜像，取较大值，任何一侧签过到都不再显示 0 天。
    let syncedTotal = 0;
    let syncedStreak = 0;
    let syncedToday = false;
    if (checkinSource) {
      try {
        const external = checkinSource();
        if (external && typeof external === 'object') {
          const total = Number(external.total);
          const streak = Number(external.streak);
          if (Number.isFinite(total) && total > 0) syncedTotal = Math.floor(total);
          if (Number.isFinite(streak) && streak > 0) syncedStreak = Math.floor(streak);
          syncedToday = Boolean(external.checkedToday);
        }
      } catch { /* 养成档案不可用时退回本档案数据 */ }
    }
    return {
      version: FILE_VERSION,
      affection: data.affection,
      level: levelFor(data.affection),
      levels: AFFECTION_LEVELS,
      giftsGiven: data.giftsGiven,
      streak: Math.max(data.streak, syncedStreak),
      checkinDays: Math.max(Object.keys(data.checkinGrants).length, syncedTotal),
      checkedToday: Boolean(data.checkinGrants[today] || syncedToday),
      items: data.items.map(decorate),
      bagSlots: BAG_SLOTS,
      bagCols: BAG_COLS,
      phone: {
        apps: PHONE_APPS.concat(data.phone.shortcuts.map(decorateShortcut)),
        system: PHONE_SYSTEM_APPS,
        downloadable: PHONE_DOWNLOAD_APPS,
        installed: data.phone.installed.slice(),
        shortcuts: data.phone.shortcuts.map((entry) => ({ ...entry })),
        folders: data.phone.folders.map((entry) => ({ id: entry.id, name: entry.name, slot: entry.slot, appIds: entry.appIds.slice() })),
        slots: { ...data.phone.slots },
        slotCount: PHONE_SLOTS
      },
      interactionsLeft: data.interactionsToday.date === today
        ? Math.max(0, DAILY_INTERACT_LIMIT - data.interactionsToday.count)
        : DAILY_INTERACT_LIMIT,
      history: data.history.slice(),
      today
    };
  }

  /**
   * 按累计签到次数轮换物品；连签 7 天出史诗/珍贵，连签 30 天必出传说。
   * @param {string} today 日期键
   * @param {number} streak 连续天数
   * @param {number} total 累计签到次数
   * @returns {object} 物品目录项
   */
  function pickItem(today, streak, total) {
    if (streak > 0 && streak % 30 === 0) return ITEM_CATALOG[ITEM_CATALOG.length - 1];
    if (streak > 0 && streak % 7 === 0) {
      const pool = ITEM_CATALOG.filter((item) => item.rarity === 'epic' || item.rarity === 'legendary');
      return pool[hashString(today) % pool.length];
    }
    return ITEM_CATALOG[(total - 1) % ITEM_CATALOG.length];
  }

  /**
   * 每日签到：发一件纪念物品，一天一次；连续天数按上次签到是否为昨天判定。
   * @returns {{ok:boolean, already:boolean, item:object|null, streak:number, total:number, state:object}}
   */
  function checkin() {
    const data = read();
    const today = dateKey(now());
    if (data.checkinGrants[today]) {
      return { ok: true, already: true, item: null, streak: data.streak, total: Object.keys(data.checkinGrants).length, state: state() };
    }
    const yesterday = dateKey(now() - 24 * 60 * 60 * 1000);
    const lastDates = Object.keys(data.checkinGrants).sort();
    const last = lastDates[lastDates.length - 1] || '';
    data.streak = last === yesterday ? data.streak + 1 : 1;
    const total = Object.keys(data.checkinGrants).length + 1;
    const def = pickItem(today, data.streak, total);
    const entry = {
      uid: `ci-${today}-${def.id}`,
      itemId: def.id,
      date: today,
      note: `第 ${total} 次签到 · ${today}`
    };
    data.checkinGrants[today] = def.id;
    // 背包满了不再丢弃签到纪念物：挤掉最旧的一件并记一条历史。
    if (data.items.length >= BAG_SLOTS) data.items.pop();
    data.items.unshift(entry);
    pushHistory(data, 'checkin', `签到获得「${def.name}」`);
    write(data);
    return { ok: true, already: false, item: decorate(entry), streak: data.streak, total, state: state() };
  }

  /**
   * 赠送物品给桌宠：扣库存、按稀有度加好感、记录互动，返回等级变化。
   * @param {string} uid 物品实例 id
   * @returns {{item:object, gain:number, affection:number, level:object, leveled:boolean, line:string, state:object}}
   */
  function gift(uid) {
    if (typeof uid !== 'string' || !uid.trim()) throw new Error('请先选一件物品');
    const data = read();
    const index = data.items.findIndex((item) => item.uid === uid.trim());
    if (index < 0) throw new Error('这件物品已经不在背包里了');
    const entry = data.items[index];
    const def = ITEM_BY_ID.get(entry.itemId);
    const rarity = RARITIES[def.rarity];
    const before = levelFor(data.affection);
    data.affection = Math.min(999999, data.affection + rarity.affection);
    data.giftsGiven += 1;
    data.items.splice(index, 1);
    const after = levelFor(data.affection);
    const leveled = after.index > before.index;
    const line = leveled
      ? `哇！「${def.name}」…我们的关系变成「${after.name}」啦！${after.quote}`
      : `收到「${def.name}」啦！${after.quote}`;
    pushHistory(data, 'gift', `送出「${def.name}」 +${rarity.affection} 好感`);
    write(data);
    return { item: decorate(entry), gain: rarity.affection, affection: data.affection, level: after, leveled, line, state: state() };
  }

  /**
   * 戳一戳互动：每天最多 3 次，每次 +2 好感。
   * @returns {{gain:number, affection:number, level:object, line:string, state:object}}
   */
  function interact() {
    const data = read();
    const today = dateKey(now());
    if (data.interactionsToday.date !== today) data.interactionsToday = { date: today, count: 0 };
    if (data.interactionsToday.count >= DAILY_INTERACT_LIMIT) {
      throw new Error('今天已经戳够啦，明天再来找我玩～');
    }
    data.interactionsToday.count += 1;
    data.affection = Math.min(999999, data.affection + INTERACT_GAIN);
    const after = levelFor(data.affection);
    const line = ['嘿嘿，痒～', '又戳我！', '在呢在呢～'][data.interactionsToday.count - 1];
    pushHistory(data, 'interact', `戳一戳 +${INTERACT_GAIN} 好感`);
    write(data);
    return { gain: INTERACT_GAIN, affection: data.affection, level: after, line, state: state() };
  }

  /** v3.8.4：已被应用或文件夹占用的桌面槽位集合。 */
  function usedPhoneSlots(data) {
    const used = new Set(Object.values(data.phone.slots));
    for (const folder of data.phone.folders) {
      if (Number.isInteger(folder.slot)) used.add(folder.slot);
    }
    return used;
  }

  /** v3.8.4：取第一个空闲桌面槽位；满员返回 -1。 */
  function firstFreeSlot(data) {
    const used = usedPhoneSlots(data);
    for (let slot = 0; slot < PHONE_SLOTS; slot += 1) {
      if (!used.has(slot)) return slot;
    }
    return -1;
  }

  /** v3.8.4：找到收纳指定应用的文件夹（含 slot 与条目索引）。 */
  function findFolderByApp(data, appId) {
    return data.phone.folders.find((folder) => folder.appIds.includes(appId)) || null;
  }

  /**
   * 在应用商城获取一个软件：加入已安装，自动放到第一个空桌面槽位。
   * @param {string} appId 应用 id
   * @returns {{appId:string, slot:number, state:object}}
   */
  function installApp(appId) {
    if (typeof appId !== 'string' || !DOWNLOAD_IDS.has(appId)) throw new Error('这个应用不在商城里');
    if (APP_BY_ID.get(appId).kind === 'download') throw new Error('这个应用需要一键下载，请点「一键下载」按钮');
    const data = read();
    if (!data.phone.installed.includes(appId)) data.phone.installed.push(appId);
    if (data.phone.slots[appId] === undefined) {
      const slot = firstFreeSlot(data);
      if (slot < 0) throw new Error('手机桌面已经放满啦');
      data.phone.slots[appId] = slot;
    }
    pushHistory(data, 'install', `安装了「${APP_BY_ID.get(appId).name}」`);
    write(data);
    return { appId, slot: data.phone.slots[appId], state: state() };
  }

  /**
   * v3.8.1：新增 / 更新桌面快捷方式（本地 exe 绝对路径）。
   * id 固定时可覆盖（漫剧重新下载后刷新目标路径），否则自动生成。
   * @param {{id?:string,name:string,target:string,iconData?:string}} input 快捷方式信息（iconData 可选）
   * @returns {{appId:string,slot:number,state:object}}
   */
  function addShortcut(input = {}) {
    const id = typeof input.id === 'string' && SHORTCUT_ID_RE.test(input.id)
      ? input.id
      : `shortcut-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    const name = String(input.name || '').trim().slice(0, 40);
    const target = String(input.target || '');
    if (!name || !isExecutableTarget(target)) throw new Error('请选择一个 Windows 可执行程序（.exe）');
    const data = read();
    // 首次启动时 freshState 只给系统应用预置槽位；预装应用在 normalizeState 时才补位。
    // 先与规范化视图对齐，避免新快捷方式占了稍后会被预装应用抢走的槽位。
    for (const [knownId, slot] of Object.entries(normalizeState(data).phone.slots)) {
      if (data.phone.slots[knownId] === undefined) data.phone.slots[knownId] = slot;
    }
    const iconData = sanitizeIconData(input.iconData);
    const existing = data.phone.shortcuts.find((entry) => entry.id === id);
    if (existing) {
      existing.name = name;
      existing.target = target;
      existing.addedAt = now();
      // 无新图标时保留旧图标（例如商城重新下载只刷新路径）。
      if (iconData) existing.iconData = iconData;
    } else {
      if (data.phone.shortcuts.length >= MAX_SHORTCUTS) throw new Error('桌面快捷方式已达上限');
      const entry = { id, name, target, addedAt: now() };
      if (iconData) entry.iconData = iconData;
      data.phone.shortcuts.push(entry);
    }
    if (data.phone.slots[id] === undefined) {
      const slot = firstFreeSlot(data);
      if (slot < 0) throw new Error('手机桌面已经放满啦');
      data.phone.slots[id] = slot;
    }
    pushHistory(data, 'install', `添加了桌面快捷方式「${name}」`);
    write(data);
    return { appId: id, slot: data.phone.slots[id], state: state() };
  }

  /** @param {string} id 快捷方式 id @returns {string} 目标 exe 路径（只读） */
  function shortcutTarget(id) {
    if (typeof id !== 'string' || !SHORTCUT_ID_RE.test(id)) return '';
    const entry = read().phone.shortcuts.find((item) => item.id === id);
    return entry ? entry.target : '';
  }

  /** @param {string} id 快捷方式 id */
  function removeShortcut(id) {
    if (typeof id !== 'string' || !SHORTCUT_ID_RE.test(id)) throw new Error('未知快捷方式');
    const data = read();
    const before = data.phone.shortcuts.length;
    data.phone.shortcuts = data.phone.shortcuts.filter((entry) => entry.id !== id);
    if (data.phone.shortcuts.length === before) throw new Error('这个快捷方式不存在');
    delete data.phone.slots[id];
    for (const folder of data.phone.folders) folder.appIds = folder.appIds.filter((appId) => appId !== id);
    pushHistory(data, 'install', '移除了一个桌面快捷方式');
    write(data);
    return { appId: id, state: state() };
  }

  /**
   * v3.8.2：重命名桌面快捷方式（用户可把自动识别不理想的英文名改成中文）。
   * 只改显示名，不动目标路径与槽位。
   * @param {string} id 快捷方式 id
   * @param {string} name 新名称
   */
  function renameShortcut(id, name) {
    if (typeof id !== 'string' || !SHORTCUT_ID_RE.test(id)) throw new Error('未知快捷方式');
    const cleaned = String(name == null ? '' : name)
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f\u007f]/g, ' ')
      .trim().slice(0, 40).trim();
    if (!cleaned) throw new Error('名称不能为空');
    const data = read();
    const entry = data.phone.shortcuts.find((item) => item.id === id);
    if (!entry) throw new Error('这个快捷方式不存在');
    entry.name = cleaned;
    pushHistory(data, 'install', `把桌面快捷方式改名为「${cleaned}」`);
    write(data);
    return { appId: id, name: cleaned, state: state() };
  }

  /**
   * 把应用移动到指定槽位；目标槽位已有应用或文件夹时两者交换位置。
   * @param {string} appId 应用 id
   * @param {number} slot 目标槽位 0..47
   * @returns {{appId:string, slot:number, swappedWith:string|null, state:object}}
   */
  function moveApp(appId, slot) {
    if (typeof appId !== 'string') throw new Error('未知应用');
    const target = Number(slot);
    if (!Number.isInteger(target) || target < 0 || target >= PHONE_SLOTS) throw new Error('位置不合法');
    const data = read();
    if (!isKnownAppId(data, appId)) throw new Error('未知应用');
    if (data.phone.slots[appId] === undefined) throw new Error('这个应用还没在桌面上');
    const from = data.phone.slots[appId];
    const occupant = Object.keys(data.phone.slots).find((id) => id !== appId && data.phone.slots[id] === target);
    const folder = data.phone.folders.find((entry) => entry.slot === target);
    if (folder) folder.slot = from;
    else if (occupant && occupant !== appId) data.phone.slots[occupant] = from;
    data.phone.slots[appId] = target;
    write(data);
    return { appId, slot: target, swappedWith: occupant || (folder ? folder.id : null), state: state() };
  }

  /**
   * v3.8.4：在桌面空白处新建分类文件夹，占 1 个槽位。
   * @param {{name:string}} input 文件夹名称（1..20 字）
   */
  function createFolder(input = {}) {
    const name = String(input.name == null ? '' : input.name)
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f\u007f]/g, ' ')
      .trim().slice(0, 20).trim();
    if (!name) throw new Error('文件夹名称不能为空');
    const data = read();
    if (data.phone.folders.length >= MAX_FOLDERS) throw new Error('文件夹已达上限');
    const slot = firstFreeSlot(data);
    if (slot < 0) throw new Error('手机桌面已经放满啦');
    const id = `folder-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    data.phone.folders.push({ id, name, slot, appIds: [] });
    pushHistory(data, 'install', `新建了文件夹「${name}」`);
    write(data);
    return { folderId: id, slot, state: state() };
  }

  /** v3.8.4：重命名文件夹（只改显示名，不动槽位与内部应用）。 */
  function renameFolder(id, name) {
    if (typeof id !== 'string' || !FOLDER_ID_RE.test(id)) throw new Error('未知文件夹');
    const cleaned = String(name == null ? '' : name)
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f\u007f]/g, ' ')
      .trim().slice(0, 20).trim();
    if (!cleaned) throw new Error('文件夹名称不能为空');
    const data = read();
    const folder = data.phone.folders.find((entry) => entry.id === id);
    if (!folder) throw new Error('这个文件夹不存在');
    folder.name = cleaned;
    pushHistory(data, 'install', `把文件夹改名为「${cleaned}」`);
    write(data);
    return { folderId: id, name: cleaned, state: state() };
  }

  /** v3.8.4：删除文件夹，内部应用回到桌面空槽位（空间不足时拒绝，绝不丢应用）。 */
  function deleteFolder(id) {
    if (typeof id !== 'string' || !FOLDER_ID_RE.test(id)) throw new Error('未知文件夹');
    const data = read();
    const index = data.phone.folders.findIndex((entry) => entry.id === id);
    if (index < 0) throw new Error('这个文件夹不存在');
    const folder = data.phone.folders[index];
    data.phone.folders.splice(index, 1);
    for (const appId of folder.appIds) {
      const slot = firstFreeSlot(data);
      if (slot < 0) throw new Error('桌面空间不足，无法展开文件夹');
      if (data.phone.slots[appId] === undefined) data.phone.slots[appId] = slot;
    }
    pushHistory(data, 'install', `删除了文件夹「${folder.name}」`);
    write(data);
    return { folderId: id, restored: folder.appIds.length, state: state() };
  }

  /** v3.8.4：把桌面应用收进文件夹（若已在别的文件夹里则直接移动）。 */
  function addAppToFolder(appId, folderId) {
    if (typeof appId !== 'string' || !isKnownAppId(read(), appId)) throw new Error('未知应用');
    if (typeof folderId !== 'string' || !FOLDER_ID_RE.test(folderId)) throw new Error('未知文件夹');
    const data = read();
    const folder = data.phone.folders.find((entry) => entry.id === folderId);
    if (!folder) throw new Error('这个文件夹不存在');
    if (folder.appIds.includes(appId)) return { folderId, appId, state: state() };
    if (folder.appIds.length >= FOLDER_MAX_APPS) throw new Error('这个文件夹已经装满啦');
    const previous = findFolderByApp(data, appId);
    if (previous) previous.appIds = previous.appIds.filter((id) => id !== appId);
    else if (data.phone.slots[appId] === undefined) throw new Error('这个应用还没在桌面上');
    else delete data.phone.slots[appId];
    folder.appIds.push(appId);
    pushHistory(data, 'install', `把应用收进文件夹「${folder.name}」`);
    write(data);
    return { folderId, appId, state: state() };
  }

  /** v3.8.4：把应用从文件夹移回桌面空槽位。 */
  function removeAppFromFolder(appId) {
    if (typeof appId !== 'string') throw new Error('未知应用');
    const data = read();
    const folder = findFolderByApp(data, appId);
    if (!folder) throw new Error('这个应用不在文件夹里');
    const slot = firstFreeSlot(data);
    if (slot < 0) throw new Error('手机桌面已经放满啦，先移走一些应用');
    folder.appIds = folder.appIds.filter((id) => id !== appId);
    data.phone.slots[appId] = slot;
    pushHistory(data, 'install', `把应用从「${folder.name}」移回桌面`);
    write(data);
    return { folderId: folder.id, appId, slot, state: state() };
  }

  /**
   * 从手机桌面移除应用（系统四件套不可移除）。
   * @param {string} appId 应用 id
   * @returns {{appId:string, state:object}}
   */
  function removeApp(appId) {
    if (typeof appId === 'string' && SHORTCUT_ID_RE.test(appId)) return removeShortcut(appId);
    if (typeof appId !== 'string' || !DOWNLOAD_IDS.has(appId)) throw new Error('手机自带软件不能移除');
    const data = read();
    data.phone.installed = data.phone.installed.filter((id) => id !== appId);
    delete data.phone.slots[appId];
    for (const folder of data.phone.folders) folder.appIds = folder.appIds.filter((id) => id !== appId);
    write(data);
    return { appId, state: state() };
  }

  return {
    resolveDir: () => dir,
    state,
    checkin,
    gift,
    interact,
    installApp,
    addShortcut,
    shortcutTarget,
    removeShortcut,
    renameShortcut,
    moveApp,
    createFolder,
    renameFolder,
    deleteFolder,
    addAppToFolder,
    removeAppFromFolder,
    removeApp,
    read,
    normalizeState
  };
}

module.exports = {
  FILE_VERSION,
  PHONE_SLOTS,
  MAX_FOLDERS,
  FOLDER_MAX_APPS,
  BAG_COLS,
  BAG_SLOTS,
  DAILY_INTERACT_LIMIT,
  INTERACT_GAIN,
  RARITIES,
  ITEM_CATALOG,
  ITEM_BY_ID,
  AFFECTION_LEVELS,
  PHONE_SYSTEM_APPS,
  PHONE_DOWNLOAD_APPS,
  PHONE_APPS,
  APP_BY_ID,
  dateKey,
  isDateKey,
  levelFor,
  freshState,
  normalizeState,
  sanitizeIconData,
  createCompanionService
};
