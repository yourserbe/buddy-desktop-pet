'use strict';

/**
 * 全局常量：IPC 通道、默认配置、索引约束、阈值与错误码。
 * 本模块为纯数据模块，不依赖 Electron，可在单元测试中直接 require。
 */

/** IPC 通道枚举（namespace:action）。其中后三项为主进程推送事件。 */
const IPC = Object.freeze({
  APP_GET_STATE: 'app:getState',
  WINDOW_MOVE_BY: 'window:moveBy',
  WINDOW_DRAG_START: 'window:dragStart',
  WINDOW_DRAG_END: 'window:dragEnd',
  WINDOW_DROP: 'window:drop',
  WINDOW_RESTORE: 'window:restore',
  WINDOW_HIDE: 'window:hide',
  PANEL_OPEN: 'panel:open',
  CHAT_SEND: 'chat:send',
  AI_TEST: 'ai:test',
  DOC_OPEN: 'doc:open',
  DOC_PICK: 'doc:pick',
  DOC_REVISE: 'doc:revise',
  DOC_APPLY: 'doc:apply',
  DOC_SHARE: 'doc:share',
  DOC_TAKE_PENDING: 'doc:takePending',
  DOC_SHARED: 'doc:shared',
  REQ_DRAFT: 'req:draft',
  REQ_EXPORT: 'req:export',
  TODO_LIST: 'todo:list',
  TODO_ADD: 'todo:add',
  TODO_TOGGLE: 'todo:toggle',
  TODO_REMOVE: 'todo:remove',
  SETTINGS_GET: 'settings:get',
  SETTINGS_SET: 'settings:set',
  INDEX_STATUS: 'index:status',
  INDEX_REBUILD: 'index:rebuild',
  FILE_OPEN: 'file:open',
  PET_REMIND: 'pet:remind',
  PANEL_SET_VIEW: 'panel:setView',
  INDEX_PROGRESS: 'index:progress',
  APPEARANCE_SET: 'appearance:set',
  APPEARANCE_CHANGED: 'appearance:changed',
  PET_EMOTE: 'pet:emote',
  // —— 定制增量：4 请求 + 1 推送（THEME_CHANGED 为推送，不注册 handler）——
  ROLE_ADD: 'role:add',
  ROLE_LIST: 'role:list',
  ROLE_REMOVE: 'role:remove',
  ROLE_RENAME: 'role:rename',
  // —— 抠图工作台增量（3 通道）——
  //  ROLE_EDITOR_OPEN    ：面板 → 主进程，携带原图 dataURL，打开/聚焦编辑器窗口；
  //  ROLE_EDITOR_PAYLOAD ：编辑器 → 主进程，取回本次待编辑的原图；
  //  ROLE_EDITOR_RESULT  ：编辑器 → 主进程提交 PNG（有 handler），
  //                        同时作为主进程 → 面板的结果推送（同一通道双向使用，
  //                        语义都是「抠图工作台的产物」）。
  ROLE_EDITOR_OPEN: 'role:editorOpen',
  ROLE_EDITOR_PAYLOAD: 'role:editorPayload',
  ROLE_EDITOR_RESULT: 'role:editorResult',
  // —— 角色养成增量（为后续内置闯关游戏预留）：本地档案 / 加点 / 签到 / 每日任务 ——
  ROLE_PROGRESS_GET: 'role:progressGet',
  ROLE_PROGRESS_ALLOCATE: 'role:progressAllocate',
  ROLE_PROGRESS_CHECKIN: 'role:progressCheckin',
  ROLE_PROGRESS_TASK_DONE: 'role:progressTaskDone',
  // 角色样式自定义（外观 / 显示模式 / 配色滤镜），存于角色元数据。
  ROLE_STYLE_SET: 'role:styleSet',
  // —— 雷霆战机增量：存档读取 / 关卡结算 / 商店与合成动作（均为请求）——
  GAME_STATE: 'game:state',
  GAME_FINISH: 'game:finish',
  GAME_ACTION: 'game:action',
  THEME_SET: 'theme:set',
  THEME_CHANGED: 'theme:changed',
  // —— 网络能力增量：连通性状态（NET_STATUS 为请求，NET_CHANGED 为推送）——
  NET_STATUS: 'net:status',
  NET_CHANGED: 'net:changed',
  // —— 按键显示 HUD：主进程全局轮询 WASD → 悬浮窗推送（不注册 handler）——
  KEY_HUD_STATE: 'keyHud:state',
  // —— 工作便携方式增量：本机软件检测/启动 + 内置工具窗口/保存（均为请求）——
  APPS_DETECT: 'apps:detect',
  APPS_OPEN: 'apps:open',
  TOOL_OPEN: 'tool:open',
  TOOL_SAVE: 'tool:save',
  // —— 游戏识别增强增量：官方渠道一键获取安装器（请求）+ 下载进度推送 ——
  APPS_GAME_DOWNLOAD: 'apps:gameDownload',
  APPS_GAME_DOWNLOAD_PROGRESS: 'apps:gameDownloadProgress',
  // —— 壁纸增量：选择文件/应用壁纸（请求）+ 壁纸变化推送 ——
  WALLPAPER_PICK: 'wallpaper:pick',
  WALLPAPER_SET: 'wallpaper:set',
  WALLPAPER_CHANGED: 'wallpaper:changed',
  // v4.1.0：视频壁纸声音开关 / 音量（实时生效，不重建壁纸窗）
  WALLPAPER_AUDIO: 'wallpaper:audio',
  // v4.0.0：自动扫描本机 Wallpaper Engine 创意工坊壁纸（只读，不启动 WE）
  WE_WALLPAPER_SCAN: 'we-wallpaper:scan',
  // —— 音乐功能增量：本地音乐库（均为请求；音频经 buddy://music/<id> 协议供给）——
  MUSIC_LIST: 'music:list',
  MUSIC_ADD_DIR: 'music:addDir',
  MUSIC_REMOVE_DIR: 'music:removeDir',
  MUSIC_LRC: 'music:lrc',
  // —— 音乐在线音源增量：MusicFree 插件协议兼容宿主（均为请求；
  //    播放器本体零内置音源，音频流由插件返回的 http(s) 直链供给）——
  MUSIC_PLUGIN_LIST: 'music:pluginList',
  MUSIC_PLUGIN_ADD: 'music:pluginAdd',
  MUSIC_PLUGIN_REMOVE: 'music:pluginRemove',
  MUSIC_SEARCH: 'music:search',
  MUSIC_PLUGIN_MEDIA: 'music:pluginMedia',
  // —— 音乐歌单增量：本地/在线曲目收藏（持久化 settings.music.playlists）——
  PLAYLIST_LIST: 'music:playlistList',
  PLAYLIST_CREATE: 'music:playlistCreate',
  PLAYLIST_REMOVE: 'music:playlistRemove',
  PLAYLIST_ADD_TRACK: 'music:playlistAddTrack',
  PLAYLIST_REMOVE_TRACK: 'music:playlistRemoveTrack',
  // —— 陪伴系统增量：手机 / 物品栏 / 赠送（2 请求 + 1 推送）——
  //  COMPANION_OPEN     ：桌宠快捷栏 → 主进程，打开或聚焦陪伴窗并切页；
  //  COMPANION_ACTION   ：陪伴窗 → 主进程，所有数据动作复用单一通道（action 白名单）；
  //  COMPANION_NAVIGATE ：主进程 → 陪伴窗，窗口已存在时推送切页，不注册 handler。
  COMPANION_OPEN: 'companion:open',
  COMPANION_ACTION: 'companion:action',
  COMPANION_NAVIGATE: 'companion:navigate',
  // —— v2.3.0：桌宠显隐切换（托盘 / 全局快捷键 / 手机控制台共用）——
  PET_TOGGLE: 'pet:toggle',
  // —— v3.4.4：桌宠透明区域鼠标穿透（只在角色/按钮上接收点击）——
  PET_MOUSE_IGNORE: 'pet:mouse-ignore',
  // —— v3.7.1：主进程移动/显示窗口后通知渲染层强制重判穿透 ——
  // 窗口被主进程驱动（举起文件走路、贴边、恢复）后，渲染层缓存的指针坐标与
  // mouseIgnored 状态都相对新位置失效；不重判就会留下一块吞点击的透明矩形。
  PET_PASSTHROUGH_REFRESH: 'pet:passthrough-refresh',
  // —— v2.3.0：地牢探险（存档读取 + 单一 action 通道，与雷霆战机同构）——
  DUNGEON_STATE: 'dungeon:state',
  DUNGEON_ACTION: 'dungeon:action',
  // —— v3.0.0：磁盘清理助手（只读扫描 + 受控回收站）——
  //  DISK_CLEANER_SCAN   ：单一只读请求通道，action 白名单 drives/browse/apps/large/describe
  //  DISK_CLEANER_RECYCLE：移入回收站请求，需 ack 显式确认 + 路径护栏 + 批量≤10
  DISK_CLEANER_SCAN: 'disk-cleaner:scan',
  DISK_CLEANER_RECYCLE: 'disk-cleaner:recycle',
  // —— v3.1.0：星漫剧场（WebDAV 同步 + 更新清单，主进程受控网络边界）——
  DRAMA_SYNC: 'drama:sync',
  // —— v3.4.0：桌宠文件互动（Shell 请求 → 主进程 → 桌宠事件 / 回执）——
  FILE_INTERACTION_ACTION: 'file-interaction:action',
  FILE_INTERACTION_EVENT: 'file-interaction:event',
  // —— v3.5.0：DLL 医生（单一动作白名单通道；扫描只读，修复需二次确认 + UAC）——
  DLL_DOCTOR_ACTION: 'dll-doctor:action',
  // —— v3.5.0：硬件概览（本机只读检测 + 离线跑分，动作白名单 scan / exportReport）——
  PC_BENCHMARK_ACTION: 'pc-benchmark:action',
  // —— v4.0.0：网络检测工作台 + 实时延迟悬浮条（单一动作白名单通道）——
  //  overview / publicIp / interfaces / wifi / speed / dns / traceroute / ports / latency
  NETWORK_TOOL_ACTION: 'network-tool:action',
  // —— v4.2.0：接口调试工作台（单一动作白名单通道：send / load / save / parseCurl；
  //     v4.3.0 扩展 script / codegen / importCollection / exportCollection / exportFile /
  //     oauthToken / cancel / wsOpen / wsSend / wsClose / wsPoll / wsList）——
  API_STUDIO_ACTION: 'api-studio:action',
  // —— v3.7.1：本地/局域网目录自动更新（动作白名单 check / download / install）——
  UPDATER_ACTION: 'updater:action',
  // —— v3.7.1：更新状态推送（主进程 → 渲染层，不注册 handler）——
  UPDATER_EVENT: 'updater:event',
  // —— v3.8.0/3.8.1：加速悬浮球 + 进程管理（动作白名单：state / moveBy / preview / clean /
  //     dragStart / dragEnd / list / kill / openTaskManager / closeTaskManager / disable /
  //     v3.8.4 telemetry：CPU 温度只读遥测）——
  BOOST_ACTION: 'boost:action',
  // —— v3.8.2：漫剧下载进度推送（主进程 → 独立进度窗，不注册 handler）——
  STORE_DOWNLOAD_PROGRESS: 'store:downloadProgress',
  // —— v3.6.0：联机对战（8 请求 + 1 推送；PVP_EVENT 由会话直推 event.sender，不注册 handler）——
  PVP_HOST_START: 'pvp:hostStart',
  PVP_JOIN: 'pvp:join',
  PVP_DISCOVER: 'pvp:discover',
  PVP_SEND: 'pvp:send',
  PVP_EVENT: 'pvp:event',
  PVP_LEAVE: 'pvp:leave',
  PVP_CONFIG_GET: 'pvp:configGet',
  PVP_CONFIG_SET: 'pvp:configSet',
  PVP_RECORDS_GET: 'pvp:recordsGet'
});

/** 陪伴窗三个页面白名单（与桌宠快捷栏三个按钮一一对应）。 */
const COMPANION_TABS = Object.freeze(['phone', 'bag', 'gift', 'achievement']);

/** 统一错误码。E_INTERNAL 为未分类异常兜底。 */
const ERROR_CODES = Object.freeze({
  E_NO_KEY: 'E_NO_KEY',
  E_AI_TIMEOUT: 'E_AI_TIMEOUT',
  E_AI_NETWORK: 'E_AI_NETWORK',
  E_AI_HTTP: 'E_AI_HTTP',
  E_INVALID_ARG: 'E_INVALID_ARG',
  E_INDEX_BUSY: 'E_INDEX_BUSY',
  E_FILE_NOT_FOUND: 'E_FILE_NOT_FOUND',
  E_NOT_IMPLEMENTED: 'E_NOT_IMPLEMENTED',
  E_INTERNAL: 'E_INTERNAL',
  E_SEARCH_TIMEOUT: 'E_SEARCH_TIMEOUT',
  E_SEARCH_NETWORK: 'E_SEARCH_NETWORK',
  E_APPEARANCE_INVALID: 'E_APPEARANCE_INVALID',
  // —— 定制增量：上传角色 / 主题——
  E_ROLE_INVALID: 'E_ROLE_INVALID',
  E_ROLE_NOT_FOUND: 'E_ROLE_NOT_FOUND',
  E_FILE_TOO_LARGE: 'E_FILE_TOO_LARGE',
  E_IMAGE_DECODE: 'E_IMAGE_DECODE',
  E_PATH_DENIED: 'E_PATH_DENIED',
  E_BUSY: 'E_BUSY',
  E_NO_CARRY: 'E_NO_CARRY',
  E_NO_ACK: 'E_NO_ACK',
  // —— v3.6.0：联机对战 18 个错误码（与 main/pvp-protocol.js 的 ERR_CODES 逐字一致）——
  E_PVP_NO_SERVER: 'E_PVP_NO_SERVER',
  E_PVP_UNREACHABLE: 'E_PVP_UNREACHABLE',
  E_PVP_ROOM_INVALID: 'E_PVP_ROOM_INVALID',
  E_PVP_ROOM_FULL: 'E_PVP_ROOM_FULL',
  E_PVP_VERSION: 'E_PVP_VERSION',
  E_PVP_REJECTED: 'E_PVP_REJECTED',
  E_PVP_TIMEOUT: 'E_PVP_TIMEOUT',
  E_PVP_RATE_LIMIT: 'E_PVP_RATE_LIMIT',
  E_PVP_BAD_ADDR: 'E_PVP_BAD_ADDR',
  E_PVP_ILLEGAL_MOVE: 'E_PVP_ILLEGAL_MOVE',
  E_PVP_STATE_DIVERGED: 'E_PVP_STATE_DIVERGED',
  E_PVP_PROTOCOL: 'E_PVP_PROTOCOL',
  E_PVP_CRED_INVALID: 'E_PVP_CRED_INVALID',
  E_PVP_CRED_REPLAY: 'E_PVP_CRED_REPLAY',
  E_PVP_CRED_EXPIRED: 'E_PVP_CRED_EXPIRED',
  E_PVP_NOT_READY: 'E_PVP_NOT_READY',
  E_PVP_BUSY: 'E_PVP_BUSY',
  E_PVP_NO_WS: 'E_PVP_NO_WS'
});

/**
 * v3.6.0 联机对战总开关（Feature Flag，§12.2）。
 * 默认 true；关闭时联机入口不显示、PVP_HOST_START / PVP_JOIN 返回 E_PVP_NOT_READY，
 * 单机玩法 100% 不受影响。运行时可由 settings.json 的 pvp.enabled 覆盖。
 */
const PVP_ENABLED = true;

/** 交互与索引阈值。 */
const DRAG_THRESHOLD = 5;
// 拖拽跟随节拍：16ms ≈ 60Hz，与主流显示器刷新率对齐。
// 历史缺陷：v3.6.0 及之前本常量只在模块内声明、忘记写进 module.exports，
// main/windows.js 解构拿到 undefined，setInterval(fn, undefined) 会被 Node 当成 1ms，
// 实测以 ~99Hz（约 10ms）驱动 setPosition，比设计值快近一倍，与系统光标渲染争抢，
// 是「拖拽时光标发飘 / 桌宠卡顿」的直接来源。导出后必须由 test/perf-cursor.test.js 把守。
// v3.9.0：拖拽跟随从 16ms（≈60Hz）降到 24ms（≈42Hz）。透明置顶窗每次
// setPosition 都会触发 Windows 桌面图层重合成；高频跟随与「鼠标发涩」
// 正相关，降低节拍后跟手观感基本不变，系统合成压力明显下降。
const DRAG_TICK_MS = 24;
// 拖拽节拍的合法区间：低于 8ms 属于无效高频（历史缺陷值），高于 33ms 会明显掉帧。
const DRAG_TICK_MIN_MS = 8;
const DRAG_TICK_MAX_MS = 33;
const EDGE_SNAP = 40;
// 探出式停靠：露出足够面积让 Buddy 本体（含脸部）可见，避免"拖到边缘就消失"。
// 220x260 窗口露出 150px 时，四个方向都能露出 Buddy 大半个身子与脸部。
const HALF_VISIBLE_PX = 150;
const HIDDEN_OPACITY = 0.9;
const MAX_FILES = 20000;
const MAX_DEPTH = 6;
const TOP_HITS = 20;
const INDEX_VERSION = 1;
const DEFAULT_TIMEOUT_MS = 15000;
const MAX_CHAT_LENGTH = 4000;

/** 形象白名单：五套形象——三套原创立绘（暴富喵 / 物理喵 / 蒸汽喵）+ 奶蛙
 *  （Naiwa 素材，许可见 renderer/pet/skins/naiwa-frog/NOTICE.md，仅限个人非商业使用）
 *  + 小肥鱼（v3.6.3，用户提供的原创立绘，素材 renderer/pet/skins/xiaofeiyu.png）。
 *  均为图片渲染（<img>，APNG 自动逐帧播放）。旧 SVG 皮肤已退役，
 *  历史设置里的旧皮肤名会在 store 归一化时自动回落到默认立绘。 */
const SKINS = Object.freeze(['rich-cat', 'scientist-cat', 'steampunk-cat', 'naiwa-frog', 'xiaofeiyu']);
/** 立绘形象：渲染走 <img> 而非内置 SVG，素材在 renderer/pet/skins/。 */
const IMAGE_SKINS = SKINS;
const APPEARANCE_TYPES = Object.freeze(['2d', '3d']);
const DEFAULT_SKIN = 'rich-cat';

/** 皮肤 → 显示名 的主进程侧映射。
 *  渲染层是浏览器 ESM、主进程是 CJS，两者无法共享同一份模块，故这里镜像一份
 *  renderer/shared/ui.js 的 SKIN_NAMES；test/pet-name.test.js 会解析 ui.js 源码
 *  并断言两份映射逐字一致，杜绝跨进程漂移。五个名字与 panel.html 卡片文字相同。 */
const SKIN_NAMES = Object.freeze({
  'rich-cat': '暴富喵',
  'scientist-cat': '物理喵',
  'steampunk-cat': '蒸汽喵',
  'naiwa-frog': '奶蛙',
  'xiaofeiyu': '小肥鱼'
});
/** 未知皮肤 / 3D 程序化形象 / 配置缺失时的回退自称。 */
const DEFAULT_PET_NAME = 'Buddy';

// —— 智能化升级增量：3D 原创机甲款式（与 renderer/pet/buddy3d.js 的 MECH_PRESETS 键集合由单测比对）——
/** 3D 机甲款式白名单（原创形象，非官方授权角色）。 */
const STYLE3D_IDS = Object.freeze(['vanguard-blue', 'strike-red', 'phantom-black', 'classic-purple']);
/** 3D 默认款式：机甲蓝·先锋。 */
const DEFAULT_STYLE3D = 'vanguard-blue';

// —— 定制增量：自定义角色 / 主题 / 上传约束（共享契约，渲染侧有等价镜像）——
/** 自定义角色皮肤前缀：appearance.skin = "user:<uuid>"，不进 SKINS 白名单。 */
const USER_SKIN_PREFIX = 'user:';
/** 完整 user: 皮肤 id 的合法格式（uuid v4 形态，大小写不敏感）。 */
const USER_SKIN_RE = /^user:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** 裸 UUID 格式（文件名 / index.json 的 id 校验）。 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** userData 下自定义角色目录名。 */
const ROLE_DIR = 'user-roles';
/** userData 下 MusicFree 兼容音源插件目录名。 */
const PLUGIN_DIR_NAME = 'musicfree-plugins';
/** 上传图片最大字节数：10MB。 */
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
/** 抠图降采样最长边：保证 Canvas 泛洪在 5s 内完成。 */
const MAX_IMAGE_EDGE = 1024;
/** 允许的 dataURL 前缀（PNG / JPEG / WEBP，base64）。 */
const DATA_URL_RE = /^data:image\/(?:png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/i;
/** 主题颜色键（顺序与 panel.css :root 一一对应）。 */
const THEME_COLOR_KEYS = Object.freeze([
  'bg', 'bgSoft', 'card', 'line', 'primary', 'primaryDeep', 'accent', 'ink', 'muted', 'danger'
]);
/** 默认主题颜色：与 panel.css :root 现值逐字一致（深空蓝）。 */
const THEME_DEFAULT_COLORS = Object.freeze({
  bg: '#10132b',
  bgSoft: '#191d3c',
  card: '#262b58',
  line: '#969fff',
  primary: '#7c8cff',
  primaryDeep: '#6a5cff',
  accent: '#b18cff',
  ink: '#eef1ff',
  muted: '#a4abd8',
  danger: '#ff8ba7'
});
/** 颜色格式：#RGB / #RRGGBB / #RRGGBBAA。 */
const THEME_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

/**
 * 界面画风白名单（v3.6.9）。
 * 画风与「预设配色」是两个正交维度：配色只换 10 个颜色变量，
 * 画风换的是整套界面语言（底纹、卡片、图标、字体、圆角、描边）。
 * 渲染层按 data-style 挂 CSS 变量层；这里只做白名单校验，非法值回落默认。
 */
const UI_STYLES = Object.freeze(['cyber', 'guofeng', 'anime', 'pixel', 'minimal', 'vapor']);
/** 默认画风：科技炫彩（即 v3.6.8 及之前的唯一界面风格，保证升级后外观不变）。 */
const DEFAULT_UI_STYLE = 'cyber';

/**
 * 由形象配置解析当前自称：2D 且皮肤在白名单内时用皮肤名；
 * 3D / 未知 / user: 自定义角色回退 Buddy，除非传入 roles 列表并解析出真名。
 *
 * 智能化升级增量：第二参 roles 为可选，1 参调用行为完全不变（user: → Buddy），
 * 旧调用方与 test/pet-name.test.js 的既有断言零改动。改名后的真名来自 UserRole.name，
 * 由主进程单一事实源解析后下发，渲染层永不接触角色列表。
 *
 * 只依赖纯数据，便于主进程各组装层（chat / AI 降级）直接调用，也便于单测。
 * @param {object|null} [appearance] 形象配置 { type, skin, model, style3d }
 * @param {object[]|null} [roles] 可选：UserRole[]，用于解析 user:<uuid> 的真实名字
 * @returns {string} 当前显示名
 */
function petNameFor(appearance = null, roles = null) {
  if (!appearance || typeof appearance !== 'object') return DEFAULT_PET_NAME;
  if (appearance.type && appearance.type !== '2d') return DEFAULT_PET_NAME;
  const skin = appearance.skin;
  if (typeof skin === 'string' && skin.startsWith(USER_SKIN_PREFIX)) {
    if (Array.isArray(roles)) {
      const id = skin.slice(USER_SKIN_PREFIX.length);
      // 数组查找而非对象键查询，阻断 __proto__/constructor 原型污染。
      const matched = roles.find((role) => role && typeof role === 'object' && role.id === id);
      if (matched && typeof matched.name === 'string' && matched.name.trim()) {
        return matched.name.trim().slice(0, 40);
      }
    }
    return DEFAULT_PET_NAME;
  }
  return Object.prototype.hasOwnProperty.call(SKIN_NAMES, skin)
    ? SKIN_NAMES[skin]
    : DEFAULT_PET_NAME;
}

const SEARCH_TOP_N = 3;
const SEARCH_TIMEOUT_MS = 6000;
const EMOTE_DURATION_MS = 950;

/**
 * 面板视图白名单。
 * 顶部导航只有 聊天/待办/应用/设置 四项；music/wallpaper 是「应用」里的子页，
 * 仍保留在白名单里，供 openPanel 从应用卡片直达。
 */
const VIEWS = Object.freeze(['chat', 'todo', 'apps', 'role', 'music', 'wallpaper', 'settings']);

/** 壁纸模式白名单。 */
const WALLPAPER_MODES = Object.freeze(['off', 'html', 'video']);

/**
 * 待办分类定义（唯一事实源）：主进程校验 + 经 app:getState 下发渲染层。
 * subs 为该分类下的二级分类；其余分类的 subs 为空数组即无子分类。
 */
const TODO_CATEGORIES = Object.freeze([
  { id: 'work', label: '工作', emoji: '💼', subs: Object.freeze(['画图', '视频', '表格', '文档', '会议', '代码']) },
  { id: 'study', label: '学习', emoji: '📖', subs: Object.freeze([]) },
  // 游戏细分：当下热门游戏/启动器（渲染层「🚀 快捷启动」按此逐一映射）。
  { id: 'game', label: '游戏', emoji: '🎮', subs: Object.freeze(['我的世界', '三角洲行动', '英雄联盟', '无畏契约', 'CS2', '永劫无间', '蛋仔派对', '原神', '金铲铲之战']) },
  { id: 'eat', label: '吃饭', emoji: '🍜', subs: Object.freeze(['早餐', '午餐', '晚餐', '夜宵']) },
  { id: 'rest', label: '休息', emoji: '🛸', subs: Object.freeze([]) },
  { id: 'life', label: '生活', emoji: '🏠', subs: Object.freeze(['购物', '家务', '缴费']) },
  { id: 'other', label: '其他', emoji: '📌', subs: Object.freeze([]) }
]);

/** 默认待办分类 id（旧数据或非法值回落到这里）。 */
const DEFAULT_TODO_CATEGORY = 'other';

/** 索引排除目录（大小写不敏感比较）。 */
const EXCLUDE_DIRS = Object.freeze(new Set([
  'node_modules', '.git', 'dist', 'build', 'vendor', '.svn', '.hg', '.idea', '.vscode', 'coverage'
]));

/** 索引排除的系统文件（大小写不敏感比较）。 */
const EXCLUDE_FILES = Object.freeze(new Set([
  'desktop.ini', 'thumbs.db', '.ds_store', 'npm-debug.log', 'yarn-error.log'
]));

/**
 * 生成默认索引目录（Windows 桌面 / 文档 / 下载）。
 * 使用函数而非共享数组，避免调用方修改后污染默认值。
 * @returns {string[]} 默认目录绝对路径数组
 */
function defaultIndexDirs() {
  const os = require('node:os');
  const path = require('node:path');
  const home = os.homedir();
  return [
    path.join(home, 'Desktop'),
    path.join(home, 'Documents'),
    path.join(home, 'Downloads')
  ];
}

/**
 * 生成一份全新的默认设置对象。
 * AI 配置留空，由用户在设置面板填写（架构裁决 1）。
 * @returns {{ai: object, indexDirs: string[], general: object}} 默认设置
 */
function createDefaultSettings() {
  return {
    ai: {
      baseUrl: '',
      apiKey: '',
      model: '',
      timeoutMs: DEFAULT_TIMEOUT_MS,
      // U09 回答风格：简洁（默认）/ 详细。
      replyStyle: 'concise'
    },
    indexDirs: defaultIndexDirs(),
    general: {
      reminderEnabled: true,
      autoLaunch: false,
      // U12（P2）：聊天输入框附近显示当前识别的回答策略标签。
      showIntentTag: true,
      // v2.3.0：全局显隐快捷键（Electron accelerator），默认 Alt+B，允许用户自定义。
      toggleHotkey: 'Alt+B',
      // v3.3.0：隐藏桌宠底部物品栏 / 赠送 / 手机三个快捷入口。
      hideQuickBar: false,
      // v3.4.0：启用桌面文件右键互动（举起 / 放下 / 摧毁）。
      fileInteractionEnabled: true,
      // v3.4.2：Windows 11 开启经典右键菜单，让 Buddy 条目直接出现在第一层。
      classicMenuEnabled: true,
      // v3.7.1：自动更新目录（本地文件夹 / U 盘 / 局域网共享）。空串 = 不检查更新。
      // 只读：本应用绝不写入该目录。
      updateDir: '',
      // v3.7.1：自动更新清单网址（http/https，如 GitHub Releases）。填了网址就优先用它，
      // 这样任何拿到安装包的人都能收到更新（目录方式只覆盖能访问该目录的机器）。
      // 默认指向本项目公开仓库的 Releases：装完即自动检查更新，无需每个人手动填地址。
      // 仓库改名或换成自己的源时改这里；留空串则完全不联网检查。
      updateUrl: 'https://github.com/yourserbe/buddy-desktop-pet/releases/latest/download/latest.yml',
      // v3.7.1：启动时自动检查并在后台下载更新（安装与重启仍需用户确认）。
      autoCheckUpdate: true,
      // v3.6.2：桌宠活动模式。'stay' = 停留（原地不动，默认）；'free' = 自由活动（自己在屏幕内走动）。
      petMode: 'stay',
      // v3.7.5：陪伴中心窗口「置顶」开关。只影响窗口层级，不改变当前页面。
      companionAlwaysOnTop: false,
      // v3.8.0：加速悬浮球开关。显示/隐藏独立的置顶小球，点击清理后台多余进程。
      boostBallEnabled: false,
      // v4.0.0：实时延迟悬浮条。桌面置顶小条实时显示到公共 DNS 的延迟，默认鼠标穿透不挡游戏。
      latencyBarEnabled: false,
      // v4.0.0：悬浮条冻结/穿透模式。true = 固定显示、鼠标穿透（默认，不干扰游戏）；false = 可拖动。
      latencyBarLocked: true,
      // v4.0.0：悬浮条位置（屏幕坐标，空 = 按工作区自动定位）。
      latencyBarPosition: { x: -1, y: -1 },
      // v5.2.0：按键显示 HUD（WASD + 左右键 CPS）。默认右上角，全程鼠标穿透不挡游戏。
      keyHudEnabled: false,
      // v5.2.0：HUD 位置（屏幕坐标，空 = 按工作区右上角自动定位）。
      keyHudPosition: { x: -1, y: -1 },
      // v5.3.0：全键模式。false = WASD 紧凑窗，true = 全键盘大窗。
      keyHudFullMode: false
    },
    // 增量：缺字段的旧配置会自动补齐这两组默认值。
    appearance: {
      type: '2d',
      skin: DEFAULT_SKIN,
      model: '',
      style3d: DEFAULT_STYLE3D
    },
    search: {
      enabled: true,
      provider: 'public',
      baseUrl: '',
      apiKey: '',
      engine: 'generic'
    },
    // 壁纸增量：默认关闭；mode ∈ WALLPAPER_MODES（off/html/video）。
    // v4.0.0：properties 保存 WE 壁纸自定义属性的当前值（仅简单值，随壁纸一起持久化）。
    wallpaper: {
      mode: 'off',
      path: '',
      properties: {},
      weRoots: [],
      // v4.1.0：视频壁纸声音。默认静音（不打扰桌面），音量 0-100。
      muted: true,
      volume: 60
    },
    // 定制增量：主题配置缺省补齐（旧配置缺字段自动补默认）。
    theme: {
      preset: 'deep-space',
      colors: { ...THEME_DEFAULT_COLORS },
      background: { enabled: false, revision: 0 },
      // v3.6.9：界面画风（旧配置无此字段 → 回落 DEFAULT_UI_STYLE）。
      style: DEFAULT_UI_STYLE
    }
  };
}

module.exports = {
  IPC,
  ERROR_CODES,
  PVP_ENABLED,
  DRAG_THRESHOLD,
  DRAG_TICK_MS,
  DRAG_TICK_MIN_MS,
  DRAG_TICK_MAX_MS,
  EDGE_SNAP,
  HALF_VISIBLE_PX,
  HIDDEN_OPACITY,
  MAX_FILES,
  MAX_DEPTH,
  TOP_HITS,
  INDEX_VERSION,
  DEFAULT_TIMEOUT_MS,
  MAX_CHAT_LENGTH,
  SKINS,
  IMAGE_SKINS,
  APPEARANCE_TYPES,
  DEFAULT_SKIN,
  SKIN_NAMES,
  DEFAULT_PET_NAME,
  STYLE3D_IDS,
  DEFAULT_STYLE3D,
  USER_SKIN_PREFIX,
  USER_SKIN_RE,
  UUID_RE,
  ROLE_DIR,
  PLUGIN_DIR_NAME,
  MAX_UPLOAD_BYTES,
  MAX_IMAGE_EDGE,
  DATA_URL_RE,
  THEME_COLOR_KEYS,
  THEME_DEFAULT_COLORS,
  THEME_COLOR_RE,
  UI_STYLES,
  DEFAULT_UI_STYLE,
  petNameFor,
  SEARCH_TOP_N,
  SEARCH_TIMEOUT_MS,
  EMOTE_DURATION_MS,
  VIEWS,
  WALLPAPER_MODES,
  TODO_CATEGORIES,
  DEFAULT_TODO_CATEGORY,
  EXCLUDE_DIRS,
  EXCLUDE_FILES,
  defaultIndexDirs,
  createDefaultSettings,
  COMPANION_TABS
};

// 惰性默认设置快照：preload 的沙箱环境不支持 node:os，
// 因此不能在模块顶层调用 createDefaultSettings()（仅在首次访问时计算）。
let defaultSettingsCache = null;
Object.defineProperty(module.exports, 'DEFAULT_SETTINGS', {
  enumerable: true,
  get() {
    if (!defaultSettingsCache) defaultSettingsCache = Object.freeze(createDefaultSettings());
    return defaultSettingsCache;
  }
});
