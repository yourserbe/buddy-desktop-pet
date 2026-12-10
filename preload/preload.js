'use strict';

/**
 * contextBridge 防腐层：只暴露白名单方法，渲染进程无法接触 ipcRenderer 本体。
 *
 * 注意：webPreferences.sandbox=true 时，preload 的 require 是受限 polyfill，
 * 不能加载项目内的相对模块（如 ../main/constants）。因此通道表在此内联，
 * 并由 test/preload-channels.test.js 自动断言与 main/constants.js 的 IPC 完全一致。
 * 渲染进程代码仍不得出现任何通道字符串。
 */

const { contextBridge, ipcRenderer } = require('electron');

/** IPC 通道枚举（与 main/constants.js 的 IPC 保持一致）。 */
const IPC = Object.freeze({
  APP_GET_STATE: 'app:getState',
  BOOST_ACTION: 'boost:action',
  // v3.8.2 漫剧下载进度推送（与 main/constants.js 镜像）
  STORE_DOWNLOAD_PROGRESS: 'store:downloadProgress',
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
  ROLE_ADD: 'role:add',
  ROLE_LIST: 'role:list',
  ROLE_REMOVE: 'role:remove',
  ROLE_RENAME: 'role:rename',
  // —— 抠图工作台增量（与 main/constants.js 镜像）——
  ROLE_EDITOR_OPEN: 'role:editorOpen',
  ROLE_EDITOR_PAYLOAD: 'role:editorPayload',
  ROLE_EDITOR_RESULT: 'role:editorResult',
  // —— 角色养成增量（本地档案 / 加点 / 签到 / 每日任务）——
  ROLE_PROGRESS_GET: 'role:progressGet',
  ROLE_PROGRESS_ALLOCATE: 'role:progressAllocate',
  ROLE_PROGRESS_CHECKIN: 'role:progressCheckin',
  ROLE_PROGRESS_TASK_DONE: 'role:progressTaskDone',
  ROLE_STYLE_SET: 'role:styleSet',
  GAME_STATE: 'game:state',
  GAME_FINISH: 'game:finish',
  GAME_ACTION: 'game:action',
  THEME_SET: 'theme:set',
  THEME_CHANGED: 'theme:changed',
  NET_STATUS: 'net:status',
  NET_CHANGED: 'net:changed',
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
  // v4.1.0：视频壁纸声音实时切换
  WALLPAPER_AUDIO: 'wallpaper:audio',
  // v4.0.0（与 main/constants.js 镜像）
  WE_WALLPAPER_SCAN: 'we-wallpaper:scan',
  // —— 音乐功能增量：本地音乐库（均为请求）——
  MUSIC_LIST: 'music:list',
  MUSIC_ADD_DIR: 'music:addDir',
  MUSIC_REMOVE_DIR: 'music:removeDir',
  MUSIC_LRC: 'music:lrc',
  // —— 音乐在线音源增量：MusicFree 插件协议兼容宿主（均为请求）——
  MUSIC_PLUGIN_LIST: 'music:pluginList',
  MUSIC_PLUGIN_ADD: 'music:pluginAdd',
  MUSIC_PLUGIN_REMOVE: 'music:pluginRemove',
  MUSIC_SEARCH: 'music:search',
  MUSIC_PLUGIN_MEDIA: 'music:pluginMedia',
  // —— 音乐歌单增量（与 main/constants.js 镜像）——
  PLAYLIST_LIST: 'music:playlistList',
  PLAYLIST_CREATE: 'music:playlistCreate',
  PLAYLIST_REMOVE: 'music:playlistRemove',
  PLAYLIST_ADD_TRACK: 'music:playlistAddTrack',
  PLAYLIST_REMOVE_TRACK: 'music:playlistRemoveTrack',
  // —— 陪伴系统增量（与 main/constants.js 镜像）——
  COMPANION_OPEN: 'companion:open',
  COMPANION_ACTION: 'companion:action',
  COMPANION_NAVIGATE: 'companion:navigate',
  // v2.3.0（与 main/constants.js 镜像）
  PET_TOGGLE: 'pet:toggle',
  // v3.4.4（与 main/constants.js 镜像）
  PET_MOUSE_IGNORE: 'pet:mouse-ignore',
  // v3.7.1（与 main/constants.js 镜像）：窗口被移动后通知渲染层重判穿透
  PET_PASSTHROUGH_REFRESH: 'pet:passthrough-refresh',
  DUNGEON_STATE: 'dungeon:state',
  DUNGEON_ACTION: 'dungeon:action',
  // v3.0.0：磁盘清理助手（只读扫描 + 受控回收站）
  DISK_CLEANER_SCAN: 'disk-cleaner:scan',
  DISK_CLEANER_RECYCLE: 'disk-cleaner:recycle',
  // v3.1.0：星漫剧场同步 / 更新清单
  DRAMA_SYNC: 'drama:sync',
  // v3.4.0：桌宠文件互动
  FILE_INTERACTION_ACTION: 'file-interaction:action',
  FILE_INTERACTION_EVENT: 'file-interaction:event',
  // v3.5.0：DLL 医生
  DLL_DOCTOR_ACTION: 'dll-doctor:action',
  // v3.5.0：硬件概览（本机只读 + 离线跑分）
  PC_BENCHMARK_ACTION: 'pc-benchmark:action',
  // v4.0.0：网络检测工作台 + 实时延迟悬浮条
  NETWORK_TOOL_ACTION: 'network-tool:action',
  API_STUDIO_ACTION: 'api-studio:action',
  // v3.7.1：自动更新（1 请求 + 1 推送，与 main/constants.js 镜像）
  UPDATER_ACTION: 'updater:action',
  UPDATER_EVENT: 'updater:event',
  // v3.6.0：联机对战（8 请求 + 1 推送，与 main/constants.js 镜像）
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

/**
 * 发起请求-响应调用。
 * @param {string} channel IPC 通道
 * @param {...unknown} args 参数
 * @returns {Promise<object>} ApiResult
 */
function invoke(channel, ...args) {
  return ipcRenderer.invoke(channel, ...args);
}

/**
 * 订阅主进程事件。
 * @param {string} channel IPC 事件通道
 * @param {function} callback 回调函数
 * @returns {function} 取消订阅函数
 */
function on(channel, callback) {
  if (typeof callback !== 'function') return () => {};
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

const buddyAPI = Object.freeze({
  // 应用
  getState: () => invoke(IPC.APP_GET_STATE),

  // v3.8.0 加速悬浮球：state / preview / clean / disable
  boostAction: (action, payload) => invoke(IPC.BOOST_ACTION, { ...(payload || {}), action }),

  // 窗口
  moveBy: (dx, dy) => invoke(IPC.WINDOW_MOVE_BY, { dx, dy }),
  dragStart: () => invoke(IPC.WINDOW_DRAG_START),
  dragEnd: (options) => invoke(IPC.WINDOW_DRAG_END, { snap: !options || options.snap !== false }),
  drop: (payload) => invoke(IPC.WINDOW_DROP, payload),
  restore: () => invoke(IPC.WINDOW_RESTORE),
  hide: () => invoke(IPC.WINDOW_HIDE),
  openPanel: (view) => invoke(IPC.PANEL_OPEN, { view }),

  // 对话
  chatSend: (text) => invoke(IPC.CHAT_SEND, { text }),
  aiTest: (payload) => invoke(IPC.AI_TEST, payload || {}),

  // 文档交付：读取、选择、改稿、另存副本
  docOpen: (filePath) => invoke(IPC.DOC_OPEN, { path: filePath }),
  docPick: () => invoke(IPC.DOC_PICK),
  docRevise: (filePath, text) => invoke(IPC.DOC_REVISE, { path: filePath, text }),
  docApply: (filePath, text) => invoke(IPC.DOC_APPLY, { path: filePath, text }),
  docShare: (filePath) => invoke(IPC.DOC_SHARE, { path: filePath }),
  docTakePending: () => invoke(IPC.DOC_TAKE_PENDING),
  onDocShared: (callback) => on(IPC.DOC_SHARED, callback),

  // 需求生成：拆条目与导出 Markdown
  reqDraft: (idea) => invoke(IPC.REQ_DRAFT, { idea }),
  reqExport: (title, markdown) => invoke(IPC.REQ_EXPORT, { title, markdown }),

  // 待办
  todoList: () => invoke(IPC.TODO_LIST),
  todoAdd: (title, dueAt, category, sub) => invoke(IPC.TODO_ADD, { title, dueAt, category, sub }),
  todoToggle: (id) => invoke(IPC.TODO_TOGGLE, { id }),
  todoRemove: (id) => invoke(IPC.TODO_REMOVE, { id }),

  // 设置与索引
  settingsGet: () => invoke(IPC.SETTINGS_GET),
  settingsSet: (patch) => invoke(IPC.SETTINGS_SET, { patch }),
  indexStatus: () => invoke(IPC.INDEX_STATUS),
  indexRebuild: () => invoke(IPC.INDEX_REBUILD),
  fileOpen: (filePath, reveal) => invoke(IPC.FILE_OPEN, { path: filePath, reveal }),

  // 形象（增量）
  setAppearance: (config) => invoke(IPC.APPEARANCE_SET, config),
  onAppearanceChanged: (callback) => on(IPC.APPEARANCE_CHANGED, callback),
  onPetEmote: (callback) => on(IPC.PET_EMOTE, callback),

  // 定制增量：我的角色（自定义角色全程本地，dataURL 经白名单交主进程写盘）
  roleAdd: (role) => invoke(IPC.ROLE_ADD, role),
  roleList: () => invoke(IPC.ROLE_LIST),
  roleRemove: (id) => invoke(IPC.ROLE_REMOVE, { id }),
  roleRename: (id, name) => invoke(IPC.ROLE_RENAME, { id, name }),
  roleStyleSet: (id, style) => invoke(IPC.ROLE_STYLE_SET, { id, style }),

  // 抠图工作台（编辑器窗口）：打开并移交原图 / 取回待编辑原图 / 回传 PNG + 面板订阅结果
  roleEditorOpen: (dataUrl) => invoke(IPC.ROLE_EDITOR_OPEN, { dataUrl }),
  roleEditorPayload: () => invoke(IPC.ROLE_EDITOR_PAYLOAD),
  roleEditorSubmit: (payload) => invoke(IPC.ROLE_EDITOR_RESULT, payload || {}),
  onRoleEditorResult: (callback) => on(IPC.ROLE_EDITOR_RESULT, callback),

  // 角色养成（为后续闯关游戏预留）：档案 / 加点 / 签到 / 每日任务
  roleProgress: (id) => invoke(IPC.ROLE_PROGRESS_GET, id ? { id } : {}),
  roleAllocate: (attr, id) => invoke(IPC.ROLE_PROGRESS_ALLOCATE, { attr, id }),
  roleCheckin: (id) => invoke(IPC.ROLE_PROGRESS_CHECKIN, id ? { id } : {}),
  roleTaskDone: (taskId, id) => invoke(IPC.ROLE_PROGRESS_TASK_DONE, { taskId, id }),
  gameState: (id) => invoke(IPC.GAME_STATE, id ? { id } : {}),
  gameFinish: (levelId, result) => invoke(IPC.GAME_FINISH, { levelId, result: result || {} }),
  gameAction: (action, payload) => invoke(IPC.GAME_ACTION, { ...(payload || {}), action }),

  // 定制增量：主题调色 / 背景图
  themeSet: (patch) => invoke(IPC.THEME_SET, patch),
  onThemeChanged: (callback) => on(IPC.THEME_CHANGED, callback),

  // 网络能力增量：联网状态查询 / 状态变化推送
  netStatus: () => invoke(IPC.NET_STATUS),
  onNetChanged: (callback) => on(IPC.NET_CHANGED, callback),
  // v5.2.0：按键显示 HUD 的全局 WASD 状态推送。
  onKeyHudState: (callback) => on(IPC.KEY_HUD_STATE, callback),

  // 工作便携方式：本机软件检测/启动 + 内置工具（画板/剪辑）
  appsDetect: () => invoke(IPC.APPS_DETECT),
  appsOpen: (exe) => invoke(IPC.APPS_OPEN, { exe }),
  toolOpen: (tool) => invoke(IPC.TOOL_OPEN, { tool }),
  toolSave: (payload) => invoke(IPC.TOOL_SAVE, payload || {}),

  // 游戏识别增强：官方渠道一键获取安装器（type: 'site' 打开官网 / 'installer' 下载并运行）
  gameDownload: (payload) => invoke(IPC.APPS_GAME_DOWNLOAD, payload || {}),
  onGameDownloadProgress: (callback) => on(IPC.APPS_GAME_DOWNLOAD_PROGRESS, callback),

  // v3.8.2：漫剧下载独立进度窗订阅（阶段 / 百分比 / 字节数）
  onStoreDownloadProgress: (callback) => on(IPC.STORE_DOWNLOAD_PROGRESS, callback),

  // v3.4.0：桌宠文件互动回执与事件
  fileInteractionAction: (payload) => invoke(IPC.FILE_INTERACTION_ACTION, payload || {}),
  onFileInteraction: (callback) => on(IPC.FILE_INTERACTION_EVENT, callback),

  // 壁纸：选择文件、应用壁纸、订阅变化
  wallpaperPick: (kind) => invoke(IPC.WALLPAPER_PICK, { kind }),
  wallpaperSet: (payload) => invoke(IPC.WALLPAPER_SET, payload || {}),
  // v4.1.0：视频壁纸声音开关 / 音量（实时生效）
  wallpaperAudio: (payload) => invoke(IPC.WALLPAPER_AUDIO, payload || {}),
  // v4.0.0：扫描本机 WE 创意工坊壁纸（只读）
  weWallpaperScan: () => invoke(IPC.WE_WALLPAPER_SCAN),
  onWallpaperChanged: (callback) => on(IPC.WALLPAPER_CHANGED, callback),

  // 音乐：曲库列表、增删文件夹、歌词
  musicList: () => invoke(IPC.MUSIC_LIST),
  musicAddDir: () => invoke(IPC.MUSIC_ADD_DIR),
  musicRemoveDir: (dir) => invoke(IPC.MUSIC_REMOVE_DIR, { dir }),
  musicLrc: (id) => invoke(IPC.MUSIC_LRC, { id }),

  // 音乐在线音源：插件管理 / 搜索 / 播放地址+歌词（MusicFree 协议兼容宿主）
  musicPluginList: () => invoke(IPC.MUSIC_PLUGIN_LIST),
  musicPluginAdd: () => invoke(IPC.MUSIC_PLUGIN_ADD),
  musicPluginRemove: (platform) => invoke(IPC.MUSIC_PLUGIN_REMOVE, { platform }),
  musicSearch: (platform, keyword, page) => invoke(IPC.MUSIC_SEARCH, { platform, keyword, page }),
  musicPluginMedia: (platform, musicItem) => invoke(IPC.MUSIC_PLUGIN_MEDIA, { platform, musicItem }),

  // 音乐歌单：列表 / 新建 / 删除 / 收藏曲目 / 移除曲目
  playlistList: () => invoke(IPC.PLAYLIST_LIST),
  playlistCreate: (name) => invoke(IPC.PLAYLIST_CREATE, { name }),
  playlistRemove: (id) => invoke(IPC.PLAYLIST_REMOVE, { id }),
  playlistAddTrack: (id, track) => invoke(IPC.PLAYLIST_ADD_TRACK, { id, track }),
  playlistRemoveTrack: (id, key) => invoke(IPC.PLAYLIST_REMOVE_TRACK, { id, key }),

  // 陪伴系统：手机 / 物品栏 / 赠送（窗口单例 + 单一 action 通道）
  companionOpen: (tab) => invoke(IPC.COMPANION_OPEN, { tab }),
  companionAction: (action, payload) => invoke(IPC.COMPANION_ACTION, { ...(payload || {}), action }),
  onCompanionNavigate: (callback) => on(IPC.COMPANION_NAVIGATE, callback),

  // v2.3.0：桌宠显隐 / 地牢探险
  petToggle: () => invoke(IPC.PET_TOGGLE),
  // v3.4.4：透明区域鼠标穿透，ignore=true 时点击落到桌面
  petMouseIgnore: (ignore) => invoke(IPC.PET_MOUSE_IGNORE, { ignore: Boolean(ignore) }),
  // v3.7.1：主进程移动窗口后通知渲染层丢弃旧坐标、立即重判穿透
  onPetPassthroughRefresh: (callback) => on(IPC.PET_PASSTHROUGH_REFRESH, callback),
  dungeonState: () => invoke(IPC.DUNGEON_STATE),
  dungeonAction: (action, payload) => invoke(IPC.DUNGEON_ACTION, { ...(payload || {}), action }),

  // v3.0.0 / v3.3.0：磁盘清理助手（只读扫描 + 永久删除 / 清空回收站，均需显式确认）
  diskCleanerScan: (action, payload) => invoke(IPC.DISK_CLEANER_SCAN, { ...(payload || {}), action }),
  diskCleanerRecycle: (paths, ack) => invoke(IPC.DISK_CLEANER_RECYCLE, { paths, ack }),
  diskCleanerDelete: (paths, ack, confirmText) => invoke(IPC.DISK_CLEANER_RECYCLE, { paths, ack, confirmText, mode: 'permanent' }),
  diskCleanerEmptyRecycle: (ack, confirmText) => invoke(IPC.DISK_CLEANER_RECYCLE, { ack, confirmText, mode: 'emptyRecycle' }),

  // v3.1.0：星漫剧场（WebDAV 同步 / 更新清单，主进程受控网络边界）
  dramaSync: (payload) => invoke(IPC.DRAMA_SYNC, payload || {}),

  // v3.5.0：DLL 医生（动作白名单由主进程校验）
  dllDoctorAction: (action, payload) => invoke(IPC.DLL_DOCTOR_ACTION, { ...(payload || {}), action }),

  // v3.5.0：硬件概览（只读检测 / 报告导出，动作白名单由主进程校验）
  pcBenchmarkAction: (action, payload) => invoke(IPC.PC_BENCHMARK_ACTION, { ...(payload || {}), action }),

  // v4.0.0：网络检测工作台（动作白名单由主进程校验）
  networkToolAction: (action, payload) => invoke(IPC.NETWORK_TOOL_ACTION, { ...(payload || {}), action }),

  // v4.3.0：接口调试工作台（动作白名单由主进程校验）
  apiStudioAction: (action, payload) => invoke(IPC.API_STUDIO_ACTION, { ...(payload || {}), action }),

  // v3.7.1：自动更新（动作白名单 check / download / install / state）
  updaterAction: (action, payload) => invoke(IPC.UPDATER_ACTION, { ...(payload || {}), action }),
  onUpdaterEvent: (callback) => on(IPC.UPDATER_EVENT, callback),

  // v3.6.0：联机对战（8 请求 + 1 推送；推送由会话直推发起窗口，不走 winMgr）
  pvpHostStart: (options) => invoke(IPC.PVP_HOST_START, options || {}),
  pvpJoin: (options) => invoke(IPC.PVP_JOIN, options || {}),
  pvpDiscover: (windowMs) => invoke(IPC.PVP_DISCOVER, { windowMs }),
  pvpSend: (t, d) => invoke(IPC.PVP_SEND, { t, d: d || {} }),
  onPvpEvent: (callback) => on(IPC.PVP_EVENT, callback),
  pvpLeave: (reason) => invoke(IPC.PVP_LEAVE, { reason }),
  pvpConfigGet: () => invoke(IPC.PVP_CONFIG_GET),
  pvpConfigSet: (patch) => invoke(IPC.PVP_CONFIG_SET, patch || {}),
  pvpRecordsGet: () => invoke(IPC.PVP_RECORDS_GET),

  // 事件订阅（返回取消订阅函数）
  onRemind: (callback) => on(IPC.PET_REMIND, callback),
  onPanelView: (callback) => on(IPC.PANEL_SET_VIEW, callback),
  onIndexProgress: (callback) => on(IPC.INDEX_PROGRESS, callback)
});

contextBridge.exposeInMainWorld('buddyAPI', buddyAPI);
