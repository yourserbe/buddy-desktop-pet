'use strict';

/**
 * 本地 JSON 持久化服务。
 * - 所有数据存放于 userData 目录，写入采用 tmp + rename 的原子方式。
 * - 密钥仅在内存中以明文存在，对外读取一律经 maskSettings 脱敏。
 * - 不依赖 Electron 顶层 API，单元测试可通过 createStore(tmpDir) 使用。
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { normalizeHotkey } = require('./hotkeys');
const {
  createDefaultSettings,
  SKINS,
  APPEARANCE_TYPES,
  DEFAULT_SKIN,
  USER_SKIN_PREFIX,
  USER_SKIN_RE,
  UUID_RE,
  ROLE_DIR,
  STYLE3D_IDS,
  DEFAULT_STYLE3D,
  WALLPAPER_MODES,
  THEME_COLOR_KEYS,
  THEME_DEFAULT_COLORS,
  THEME_COLOR_RE,
  UI_STYLES,
  DEFAULT_UI_STYLE
} = require('./constants');
const { normalizePlaylists } = require('./playlist');

const FILE_KEYS = Object.freeze({
  settings: 'settings.json',
  todos: 'todos.json',
  index: 'index.json',
  // 定制增量：user-roles/index.json（user-roles.js 为唯一读写方，此处仅代理）。
  userRoles: `${ROLE_DIR}/index.json`,
  // v3.6.0：联机战绩（≤200 局，不含 IP / 端口 / 路径 / 房间码）。
  pvpRecords: 'pvp/records.json'
});

/** v3.6.0：联机配置布尔 flag 白名单（默认全部 true）。 */
const PVP_FLAG_KEYS = Object.freeze([
  'enabled', 'thunderDeterministic', 'thunderTickWaves', 'hazardsSync', 'coopSettle', 'coopDowned',
  'prediction', 'relayEnabled'
]);

/**
 * v4.0.0：归一化壁纸自定义属性。键名/值类型与 main/wallpaper.js 的护栏保持一致，
 * 避免把任意对象写进 settings.json 或拼进壁纸 URL。
 * @param {unknown} raw 原始属性对象
 * @returns {object} 纯值属性对象
 */
function normalizeWallpaperProperties(raw) {
  const output = {};
  const source = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
  for (const key of Object.keys(source).slice(0, 40)) {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(key)) continue;
    const value = source[key];
    if (typeof value === 'string') output[key] = value.slice(0, 200);
    else if (typeof value === 'number' && Number.isFinite(value)) output[key] = value;
    else if (typeof value === 'boolean') output[key] = value;
    else if (value === null) output[key] = '';
  }
  return output;
}

/**
 * v4.0.0：归一化 Wallpaper Engine 创意工坊额外扫描目录（最多 8 条路径）。
 * @param {unknown} raw 原始目录数组
 * @returns {string[]} 路径数组
 */
function normalizeWeRoots(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const value = item.trim().slice(0, 512);
    if (value && !out.includes(value)) out.push(value);
    if (out.length >= 8) break;
  }
  return out;
}

/**
 * v4.1.0：归一化壁纸声音设置。muted 只接受布尔；volume 截断为 0-100 整数。
 * @param {unknown} mutedRaw 原始静音标志
 * @param {unknown} volumeRaw 原始音量
 * @param {object} fallback 默认值
 * @returns {{muted: boolean, volume: number}}
 */
function normalizeWallpaperAudio(mutedRaw, volumeRaw, fallback) {
  const base = fallback && typeof fallback === 'object' ? fallback : { muted: true, volume: 60 };
  const muted = typeof mutedRaw === 'boolean' ? mutedRaw : Boolean(base.muted);
  const num = Number(volumeRaw);
  const volume = Number.isFinite(num) ? Math.round(Math.min(100, Math.max(0, num)))
    : (Number.isFinite(Number(base.volume)) ? Number(base.volume) : 60);
  return { muted, volume };
}

/**
 * v4.0.0：归一化实时延迟悬浮条位置。只接受有限整数坐标，越界回落到默认。
 * @param {unknown} raw 原始位置
 * @param {object} fallback 默认值
 * @returns {{x: number, y: number}} 位置
 */
function normalizeLatencyBarPosition(raw, fallback) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const x = Number(source.x);
  const y = Number(source.y);
  if (Number.isFinite(x) && Number.isFinite(y) &&
      x >= -8192 && x <= 16384 && y >= -8192 && y <= 16384) {
    return { x: Math.round(x), y: Math.round(y) };
  }
  return { x: fallback && fallback.x != null ? fallback.x : -1, y: fallback && fallback.y != null ? fallback.y : -1 };
}

/**
 * 归一化联机配置分组（settings.pvp）。
 * 严格校验在 main/pvp-config.js；此处只做类型收敛，保证 setSettings 不丢字段。
 * @param {unknown} raw 原始分组
 * @returns {object} 归一化结果
 */
function normalizePvpSettings(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const port = Number(source.lanPort);
  const out = {
    serverUrl: typeof source.serverUrl === 'string' ? source.serverUrl.slice(0, 256) : '',
    nickname: typeof source.nickname === 'string' ? source.nickname.slice(0, 12) : '',
    lanPort: Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : 45731
  };
  for (const key of PVP_FLAG_KEYS) out[key] = source[key] !== false;
  return out;
}

/**
 * 深拷贝（仅用于 JSON 可序列化数据）。
 * @template T
 * @param {T} value 输入值
 * @returns {T} 拷贝
 */
function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

/**
 * 创建存储实例。
 * @param {string} [userDataDir] 数据目录；缺省时使用系统临时目录（仅测试场景）
 */
function createStore(userDataDir) {
  const root = path.resolve(
    typeof userDataDir === 'string' && userDataDir.trim()
      ? userDataDir
      : path.join(os.tmpdir(), 'buddy-desktop-pet-store')
  );
  fs.mkdirSync(root, { recursive: true });

  /** @param {string} key 逻辑文件名 */
  function filePath(key) {
    if (!Object.prototype.hasOwnProperty.call(FILE_KEYS, key)) {
      throw new Error(`未知的存储键: ${key}`);
    }
    return path.join(root, FILE_KEYS[key]);
  }

  /**
   * 读取 JSON；文件不存在或内容损坏时返回 fallback。
   * @template T
   * @param {string} key 逻辑文件名
   * @param {T} fallback 默认值
   * @returns {T}
   */
  function read(key, fallback) {
    try {
      const raw = fs.readFileSync(filePath(key), 'utf8');
      return JSON.parse(raw);
    } catch (error) {
      if (error && (error.code === 'ENOENT' || error instanceof SyntaxError)) {
        return clone(fallback);
      }
      throw error;
    }
  }

  /**
   * 原子写入 JSON。
   * @param {string} key 逻辑文件名
   * @param {unknown} value 待写入数据
   */
  function write(key, value) {
    const target = filePath(key);
    const temp = `${target}.tmp`;
    // userRoles 落在 user-roles/ 子目录，写入前确保父目录存在（其余键仍是 root 本身）。
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(temp, JSON.stringify(value, null, 2), 'utf8', { flag: 'w' });
    try {
      fs.renameSync(temp, target);
    } catch (error) {
      // Windows 上个别情况 rename 覆盖已存在文件会返回 EPERM，退化为删除后重命名。
      if (error && (error.code === 'EPERM' || error.code === 'EEXIST')) {
        fs.rmSync(target, { force: true });
        fs.renameSync(temp, target);
      } else {
        throw error;
      }
    }
  }

  /**
   * 读取用户角色索引（惰性 require，避免与 user-roles.js 形成循环依赖）。
   * @returns {{version: number, roles: object[]}} 索引
   */
  function getUserRoles() {
    const { createUserRolesService } = require('./user-roles');
    return createUserRolesService({ dir: path.join(root, ROLE_DIR) }).readIndex();
  }

  /**
   * 写入用户角色索引（唯一写入方仍为 user-roles.js，此处代理供 IPC/校验使用）。
   * @param {{version: number, roles: object[]}} index 索引
   * @returns {void}
   */
  function setUserRoles(index) {
    const { createUserRolesService } = require('./user-roles');
    createUserRolesService({ dir: path.join(root, ROLE_DIR) }).writeIndex(index);
  }

  /**
   * 判断 user:<uuid> 皮肤是否真实存在：正则 + 索引登记 + 图片文件三重校验。
   * 用户手动删掉图片文件后，配置残留会在这里自动回落默认立绘（不让桌宠消失）。
   * @param {unknown} skin 皮肤值
   * @returns {boolean} 是否有效
   */
  function isValidUserSkin(skin) {
    if (typeof skin !== 'string' || !USER_SKIN_RE.test(skin)) return false;
    const id = skin.slice(USER_SKIN_PREFIX.length);
    if (!UUID_RE.test(id)) return false;
    const index = getUserRoles();
    if (!Array.isArray(index.roles) || !index.roles.some((role) => role && role.id === id)) {
      return false;
    }
    try {
      return fs.existsSync(path.join(root, ROLE_DIR, `${id}.png`));
    } catch {
      return false;
    }
  }

  /**
   * 归一化主题配置：只接受已知颜色键与合法色值，缺字段补默认。
   * @param {unknown} raw 原始 theme 配置
   * @returns {{preset: string, colors: object, background: object}} 归一化配置
   */
  function normalizeTheme(raw) {
    const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const rawColors = source.colors && typeof source.colors === 'object' ? source.colors : {};
    const colors = {};
    for (const key of THEME_COLOR_KEYS) {
      const value = rawColors[key];
      colors[key] = typeof value === 'string' && THEME_COLOR_RE.test(value)
        ? value
        : THEME_DEFAULT_COLORS[key];
    }
    const rawBackground = source.background && typeof source.background === 'object' ? source.background : {};
    const revision = Number.isFinite(Number(rawBackground.revision)) ? Number(rawBackground.revision) : 0;
    return {
      preset: ['deep-space', 'warm-sun', 'forest', 'sakura', 'custom'].includes(source.preset)
        ? source.preset
        : 'deep-space',
      colors,
      background: { enabled: rawBackground.enabled !== false, revision },
      // v3.6.9：界面画风必须在这里一起归一化，否则 setSettings 重建 theme 时会把它丢掉，
      // 导致画风无法持久化（真机验收抓到的缺陷）。
      style: UI_STYLES.includes(source.style) ? source.style : DEFAULT_UI_STYLE
    };
  }

  /** @returns {object} 合并默认值后的设置（旧配置缺字段自动补齐，不报错） */
  function getSettings() {
    const stored = read('settings', {}) || {};
    const defaults = createDefaultSettings();
    const ai = stored.ai && typeof stored.ai === 'object' ? stored.ai : {};
    const general = stored.general && typeof stored.general === 'object' ? stored.general : {};
    const appearance = stored.appearance && typeof stored.appearance === 'object' ? stored.appearance : {};
    const search = stored.search && typeof stored.search === 'object' ? stored.search : {};
    const wallpaper = stored.wallpaper && typeof stored.wallpaper === 'object' ? stored.wallpaper : {};
    const theme = stored.theme && typeof stored.theme === 'object' ? stored.theme : {};
    const indexDirs = Array.isArray(stored.indexDirs)
      ? stored.indexDirs.filter((item) => typeof item === 'string' && item.trim().length > 0)
      : defaults.indexDirs;

    const timeoutMs = Number(ai.timeoutMs);
    return {
      ai: {
        baseUrl: typeof ai.baseUrl === 'string' ? ai.baseUrl : defaults.ai.baseUrl,
        apiKey: typeof ai.apiKey === 'string' ? ai.apiKey : defaults.ai.apiKey,
        model: typeof ai.model === 'string' ? ai.model : defaults.ai.model,
        timeoutMs: Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : defaults.ai.timeoutMs,
        replyStyle: ai.replyStyle === 'detailed' ? 'detailed' : 'concise'
      },
      indexDirs: indexDirs.slice(),
      general: {
        reminderEnabled: typeof general.reminderEnabled === 'boolean'
          ? general.reminderEnabled
          : defaults.general.reminderEnabled,
        autoLaunch: typeof general.autoLaunch === 'boolean'
          ? general.autoLaunch
          : defaults.general.autoLaunch,
        showIntentTag: typeof general.showIntentTag === 'boolean'
          ? general.showIntentTag
          : defaults.general.showIntentTag,
        // v2.3.0：全局显隐快捷键，非法值自动回落 Alt+B（纯函数校验，不依赖 Electron）。
        toggleHotkey: normalizeHotkey(
          typeof general.toggleHotkey === 'string'
            ? general.toggleHotkey
            : defaults.general.toggleHotkey
        ),
        hideQuickBar: typeof general.hideQuickBar === 'boolean'
          ? general.hideQuickBar
          : defaults.general.hideQuickBar,
        fileInteractionEnabled: typeof general.fileInteractionEnabled === 'boolean'
          ? general.fileInteractionEnabled
          : defaults.general.fileInteractionEnabled,
        classicMenuEnabled: typeof general.classicMenuEnabled === 'boolean'
          ? general.classicMenuEnabled
          : defaults.general.classicMenuEnabled,
        // v3.7.1：更新目录必须是字符串；长度上限 512 防异常输入。
        // 路径合法性由 updater.normalizeDir 判定，这里只做类型与长度护栏。
        updateDir: typeof general.updateDir === 'string'
          ? general.updateDir.slice(0, 512)
          : defaults.general.updateDir,
        // v3.7.1：更新清单网址（http/https）。网址优先于目录。
        updateUrl: typeof general.updateUrl === 'string'
          ? general.updateUrl.slice(0, 1024)
          : defaults.general.updateUrl,
        autoCheckUpdate: typeof general.autoCheckUpdate === 'boolean'
          ? general.autoCheckUpdate
          : defaults.general.autoCheckUpdate,
        // v3.6.2：活动模式是字符串枚举，不能走布尔白名单；非法值一律回落 'stay'。
        petMode: general.petMode === 'free' ? 'free' : defaults.general.petMode,
        // v3.7.5：陪伴中心置顶开关，旧配置缺字段时补默认 false。
        companionAlwaysOnTop: typeof general.companionAlwaysOnTop === 'boolean'
          ? general.companionAlwaysOnTop
          : defaults.general.companionAlwaysOnTop,
        // v3.8.0：加速悬浮球开关，旧配置缺字段时补默认 false。
        boostBallEnabled: typeof general.boostBallEnabled === 'boolean'
          ? general.boostBallEnabled
          : defaults.general.boostBallEnabled,
        // v4.0.0：实时延迟悬浮条开关 / 穿透锁定 / 位置。旧配置缺字段自动补默认。
        latencyBarEnabled: typeof general.latencyBarEnabled === 'boolean'
          ? general.latencyBarEnabled
          : defaults.general.latencyBarEnabled,
        latencyBarLocked: typeof general.latencyBarLocked === 'boolean'
          ? general.latencyBarLocked
          : defaults.general.latencyBarLocked,
        latencyBarPosition: normalizeLatencyBarPosition(general.latencyBarPosition, defaults.general.latencyBarPosition),
        // v5.2.0：按键显示 HUD 开关 / 位置（旧配置缺字段自动补默认）。
        keyHudEnabled: typeof general.keyHudEnabled === 'boolean'
          ? general.keyHudEnabled
          : defaults.general.keyHudEnabled,
        keyHudPosition: normalizeLatencyBarPosition(general.keyHudPosition, defaults.general.keyHudPosition),
        // v5.3.0：全键模式（旧配置缺字段自动补默认），否则开关写入会被丢弃。
        keyHudFullMode: typeof general.keyHudFullMode === 'boolean'
          ? general.keyHudFullMode
          : defaults.general.keyHudFullMode
      },
      appearance: {
        type: APPEARANCE_TYPES.includes(appearance.type) ? appearance.type : defaults.appearance.type,
        // 内置四套白名单 ∪ 已存在的 user:<uuid>；用户删图后自动回落默认立绘。
        skin: SKINS.includes(appearance.skin) || isValidUserSkin(appearance.skin)
          ? appearance.skin
          : DEFAULT_SKIN,
        model: typeof appearance.model === 'string' ? appearance.model : '',
        // 3D 款式：旧配置缺字段 / 非法值自动补默认，2D 模式下该字段被忽略但照样保留。
        style3d: STYLE3D_IDS.includes(appearance.style3d) ? appearance.style3d : DEFAULT_STYLE3D
      },
      search: {
        enabled: typeof search.enabled === 'boolean' ? search.enabled : defaults.search.enabled,
        provider: search.provider === 'custom' ? 'custom' : 'public',
        baseUrl: typeof search.baseUrl === 'string' ? search.baseUrl : '',
        apiKey: typeof search.apiKey === 'string' ? search.apiKey : '',
        engine: ['tavily', 'serper', 'generic'].includes(search.engine) ? search.engine : 'generic'
      },
      // 壁纸增量：旧配置缺段自动补「关闭」。
      wallpaper: {
        mode: WALLPAPER_MODES.includes(wallpaper.mode) ? wallpaper.mode : 'off',
        path: typeof wallpaper.path === 'string' ? wallpaper.path : '',
        // v4.0.0：WE 壁纸属性与额外扫描目录必须随配置持久化，旧配置自动补空。
        properties: normalizeWallpaperProperties(wallpaper.properties),
        weRoots: normalizeWeRoots(wallpaper.weRoots),
        // v4.1.0：视频壁纸声音（旧配置默认静音 60%）。
        ...normalizeWallpaperAudio(wallpaper.muted, wallpaper.volume, defaults.wallpaper)
      },
      // 音乐增量：本地音乐文件夹白名单（旧配置缺段自动补空）+ 歌单（本地/在线收藏）。
      music: {
        dirs: Array.isArray(stored.music && stored.music.dirs)
          ? stored.music.dirs.filter((d) => typeof d === 'string' && d).slice(0, 10)
          : [],
        playlists: normalizePlaylists(stored.music && stored.music.playlists)
      },
      theme: normalizeTheme(theme),
      // v3.6.0：联机配置分组（serverUrl 只接受 wss://，严格校验在 main/pvp-config.js）。
      pvp: normalizePvpSettings(stored.pvp)
    };
  }

  /**
   * 合并更新设置。未出现的字段保持原值；apiKey 传空字符串表示清空。
   * @param {object} patch 设置补丁
   * @returns {object} 更新后的完整设置
   */
  function setSettings(patch) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw new Error('设置补丁必须是对象');
    }
    const current = getSettings();
    const defaults = createDefaultSettings();
    const next = {
      ai: { ...current.ai },
      indexDirs: current.indexDirs.slice(),
      general: { ...current.general },
      appearance: { ...current.appearance },
      search: { ...current.search },
      theme: normalizeTheme(current.theme)
    };
    if (patch.ai && typeof patch.ai === 'object') {
      for (const field of ['baseUrl', 'apiKey', 'model', 'timeoutMs', 'replyStyle']) {
        if (Object.prototype.hasOwnProperty.call(patch.ai, field)) {
          next.ai[field] = patch.ai[field];
        }
      }
      if (next.ai.replyStyle !== 'detailed') next.ai.replyStyle = 'concise';
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'indexDirs')) {
      if (!Array.isArray(patch.indexDirs)) {
        throw new Error('indexDirs 必须是字符串数组');
      }
      next.indexDirs = patch.indexDirs
        .filter((item) => typeof item === 'string' && item.trim().length > 0)
        .map((item) => item.trim());
    }
    if (patch.general && typeof patch.general === 'object') {
      for (const field of ['reminderEnabled', 'autoLaunch', 'showIntentTag', 'hideQuickBar', 'fileInteractionEnabled', 'classicMenuEnabled', 'autoCheckUpdate', 'companionAlwaysOnTop', 'boostBallEnabled', 'latencyBarEnabled', 'latencyBarLocked', 'keyHudEnabled', 'keyHudFullMode']) {
        if (Object.prototype.hasOwnProperty.call(patch.general, field)) {
          next.general[field] = Boolean(patch.general[field]);
        }
      }
      // v3.7.1：更新目录是字符串，不能走 Boolean 白名单；长度上限 512。
      if (Object.prototype.hasOwnProperty.call(patch.general, 'updateDir')) {
        const raw = patch.general.updateDir;
        next.general.updateDir = typeof raw === 'string' ? raw.slice(0, 512) : '';
      }
      // v3.7.1：更新清单网址；长度上限 1024。
      if (Object.prototype.hasOwnProperty.call(patch.general, 'updateUrl')) {
        const raw = patch.general.updateUrl;
        next.general.updateUrl = typeof raw === 'string' ? raw.slice(0, 1024) : '';
      }
      // v2.3.0：快捷键是字符串，不能走上面的 Boolean 白名单循环。
      if (Object.prototype.hasOwnProperty.call(patch.general, 'toggleHotkey')) {
        next.general.toggleHotkey = normalizeHotkey(patch.general.toggleHotkey);
      }
      // v3.6.2：活动模式同为字符串枚举，非法值在 ipc 层已校验，此处再收敛一次。
      if (Object.prototype.hasOwnProperty.call(patch.general, 'petMode')) {
        next.general.petMode = patch.general.petMode === 'free' ? 'free' : 'stay';
      }
      // v4.0.0：悬浮条位置是对象，单独归一化（不能走 Boolean 白名单循环）。
      if (Object.prototype.hasOwnProperty.call(patch.general, 'latencyBarPosition')) {
        next.general.latencyBarPosition = normalizeLatencyBarPosition(
          patch.general.latencyBarPosition, defaults.general.latencyBarPosition
        );
      }
      // v5.2.0：按键 HUD 位置同样只接受有限整数坐标。
      if (Object.prototype.hasOwnProperty.call(patch.general, 'keyHudPosition')) {
        next.general.keyHudPosition = normalizeLatencyBarPosition(
          patch.general.keyHudPosition, defaults.general.keyHudPosition
        );
      }
    }
    // 增量白名单合并：只接受已知字段，非法值在 ipc 层已校验，此处再做一次收敛。
    if (patch.appearance && typeof patch.appearance === 'object') {
      for (const field of ['type', 'skin', 'model', 'style3d']) {
        if (Object.prototype.hasOwnProperty.call(patch.appearance, field)) {
          next.appearance[field] = patch.appearance[field];
        }
      }
      if (!APPEARANCE_TYPES.includes(next.appearance.type)) next.appearance.type = current.appearance.type;
      if (!SKINS.includes(next.appearance.skin) && !isValidUserSkin(next.appearance.skin)) {
        next.appearance.skin = current.appearance.skin;
      }
      if (typeof next.appearance.model !== 'string') next.appearance.model = '';
      if (!STYLE3D_IDS.includes(next.appearance.style3d)) {
        next.appearance.style3d = STYLE3D_IDS.includes(current.appearance.style3d)
          ? current.appearance.style3d
          : DEFAULT_STYLE3D;
      }
    }
    if (patch.search && typeof patch.search === 'object') {
      for (const field of ['enabled', 'provider', 'baseUrl', 'apiKey', 'engine']) {
        if (Object.prototype.hasOwnProperty.call(patch.search, field)) {
          next.search[field] = patch.search[field];
        }
      }
      if (typeof next.search.enabled !== 'boolean') next.search.enabled = current.search.enabled;
      if (!['public', 'custom'].includes(next.search.provider)) next.search.provider = current.search.provider;
      if (typeof next.search.baseUrl !== 'string') next.search.baseUrl = '';
      if (typeof next.search.apiKey !== 'string') next.search.apiKey = '';
      if (!['tavily', 'serper', 'generic'].includes(next.search.engine)) next.search.engine = 'generic';
    }
    // 主题走白名单合并；非法色值由 normalizeTheme 逐键回落默认，不影响其他设置。
    if (patch.theme && typeof patch.theme === 'object' && !Array.isArray(patch.theme)) {
      next.theme = normalizeTheme(patch.theme);
    }
    // 壁纸白名单合并：mode 非法回落当前值，path 必须是字符串。
    next.wallpaper = { ...current.wallpaper };
    if (patch.wallpaper && typeof patch.wallpaper === 'object' && !Array.isArray(patch.wallpaper)) {
      for (const field of ['mode', 'path']) {
        if (Object.prototype.hasOwnProperty.call(patch.wallpaper, field)) {
          next.wallpaper[field] = patch.wallpaper[field];
        }
      }
      if (!WALLPAPER_MODES.includes(next.wallpaper.mode)) next.wallpaper.mode = current.wallpaper.mode;
      if (typeof next.wallpaper.path !== 'string') next.wallpaper.path = '';
      // v4.0.0：属性 / WE 目录是结构化字段，必须单独归一化，不能被全局白名单丢弃。
      if (Object.prototype.hasOwnProperty.call(patch.wallpaper, 'properties')) {
        next.wallpaper.properties = normalizeWallpaperProperties(patch.wallpaper.properties);
      }
      if (Object.prototype.hasOwnProperty.call(patch.wallpaper, 'weRoots')) {
        next.wallpaper.weRoots = normalizeWeRoots(patch.wallpaper.weRoots);
      }
      // v4.1.0：声音字段单独归一化，避免漏字段时把当前值重置成默认。
      if (Object.prototype.hasOwnProperty.call(patch.wallpaper, 'muted')
        || Object.prototype.hasOwnProperty.call(patch.wallpaper, 'volume')) {
        const audio = normalizeWallpaperAudio(
          Object.prototype.hasOwnProperty.call(patch.wallpaper, 'muted')
            ? patch.wallpaper.muted : current.wallpaper.muted,
          Object.prototype.hasOwnProperty.call(patch.wallpaper, 'volume')
            ? patch.wallpaper.volume : current.wallpaper.volume,
          current.wallpaper
        );
        next.wallpaper.muted = audio.muted;
        next.wallpaper.volume = audio.volume;
      }
    }
    // 音乐白名单合并：dirs 必须是非空字符串数组（上限 10）；playlists 全量归一化。
    if (patch.music && typeof patch.music === 'object' && !Array.isArray(patch.music)) {
      next.music = {
        dirs: Array.isArray(patch.music.dirs)
          ? patch.music.dirs.filter((d) => typeof d === 'string' && d).slice(0, 10)
          : current.music.dirs,
        playlists: Array.isArray(patch.music.playlists)
          ? normalizePlaylists(patch.music.playlists)
          : current.music.playlists
      };
    }
    // v3.6.0：联机配置分组必须保留，否则设置面板的其它写入会把联机配置抹掉。
    next.pvp = normalizePvpSettings(current.pvp);
    if (patch.pvp && typeof patch.pvp === 'object' && !Array.isArray(patch.pvp)) {
      const merged = { ...next.pvp };
      for (const field of ['serverUrl', 'nickname', 'lanPort']) {
        if (Object.prototype.hasOwnProperty.call(patch.pvp, field)) merged[field] = patch.pvp[field];
      }
      for (const key of PVP_FLAG_KEYS) {
        if (Object.prototype.hasOwnProperty.call(patch.pvp, key)) merged[key] = patch.pvp[key];
      }
      next.pvp = normalizePvpSettings(merged);
    }
    write('settings', next);
    return getSettings();
  }

  /**
   * 脱敏设置：完整密钥绝不离开主进程。
   * @param {object} [settings] 指定设置，缺省读取当前设置
   * @returns {object} 脱敏后的设置（含 hasKey 与掩码字段）
   */
  function maskSettings(settings) {
    const source = settings || getSettings();
    const key = source.ai && typeof source.ai.apiKey === 'string' ? source.ai.apiKey : '';
    const hasKey = key.trim().length > 0;
    // 旧格式保持不变：sk-****mnop
    const apiKeyMask = hasKey ? `${key.slice(0, 3)}****${key.slice(-4)}` : '';
    const searchSource = source.search && typeof source.search === 'object' ? source.search : {};
    const searchKey = typeof searchSource.apiKey === 'string' ? searchSource.apiKey : '';
    const searchHasKey = searchKey.trim().length > 0;
    const searchApiKeyMask = searchHasKey
      ? (searchKey.length > 7 ? `${searchKey.slice(0, 3)}****${searchKey.slice(-4)}` : '****')
      : '';
    return {
      ...clone(source),
      hasKey,
      ai: {
        ...source.ai,
        apiKey: apiKeyMask,
        apiKeyMask,
        hasKey
      },
      // 搜索 Key 与 AI Key 同策略：仅掩码回显，绝不泄露明文。
      search: {
        ...searchSource,
        apiKey: searchApiKeyMask,
        apiKeyMask: searchApiKeyMask,
        hasKey: searchHasKey
      }
    };
  }

  /** @returns {object|null} 索引数据 */
  function getIndex() {
    return read('index', null);
  }

  /** @param {object} index 索引数据 */
  function setIndex(index) {
    write('index', index);
  }

  /** @returns {Array<object>} 待办列表 */
  function getTodos() {
    const todos = read('todos', []);
    return Array.isArray(todos) ? todos : [];
  }

  /** @param {Array<object>} todos 待办列表 */
  function setTodos(todos) {
    write('todos', Array.isArray(todos) ? todos : []);
  }

  return {
    getUserDataDir: () => root,
    read,
    write,
    getSettings,
    setSettings,
    maskSettings,
    getIndex,
    setIndex,
    getTodos,
    setTodos,
    getUserRoles,
    setUserRoles
  };
}

let defaultStore = null;

/**
 * 获取应用全局存储实例（仅在 Electron 主进程中调用）。
 * @returns {ReturnType<typeof createStore>} 存储实例
 */
function getStore() {
  if (!defaultStore) {
    const { app } = require('electron');
    defaultStore = createStore(app.getPath('userData'));
  }
  return defaultStore;
}

module.exports = {
  FILE_KEYS,
  PVP_FLAG_KEYS,
  normalizePvpSettings,
  createStore,
  getStore,
  clone
};
