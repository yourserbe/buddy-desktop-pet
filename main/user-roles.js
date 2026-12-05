'use strict';

/**
 * 自定义角色（userRoles）本地存储服务。
 *
 * 设计约束（决策 B）：
 *  - 内置 SKINS 白名单固定四套，一个不改；用户角色用 "user:<uuid>" 前缀接入。
 *  - 图片文件名一律 crypto.randomUUID()，绝不使用用户原始文件名 → 阻断路径穿越。
 *  - index.json 读入后逐项校验 id；hasOwnProperty 查询 → 阻断原型污染。
 *  - 全程本地：base64 解码 + fs 写盘，无网络请求、无临时明文文件。
 *  - 可注入 dir 做单测；不 require electron（默认目录由调用方传入）。
 */

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const {
  ERROR_CODES,
  USER_SKIN_PREFIX,
  UUID_RE,
  ROLE_DIR,
  MAX_UPLOAD_BYTES,
  DATA_URL_RE,
  SKINS,
  DEFAULT_SKIN
} = require('./constants');

/** 索引文件版本。 */
const INDEX_VERSION = 1;
/** 用户角色展示名最大长度。 */
const MAX_NAME_LENGTH = 40;

/**
 * 角色样式白名单与取值域（角色应用自定义，纯数值，最终以 CSS 形式作用于图片）。
 * 全部为数字，渲染前还会再校验一次；这里先归一，杜绝任何字符串注入。
 */
const STYLE_SCHEMA = Object.freeze({
  scale: { min: 0.3, max: 3, def: 1 },
  offsetX: { min: -200, max: 200, def: 0 },
  offsetY: { min: -200, max: 200, def: 0 },
  rotate: { min: -180, max: 180, def: 0 },
  opacity: { min: 0.2, max: 1, def: 1 },
  flipX: { min: 0, max: 1, def: 0 },
  brightness: { min: 0.3, max: 2, def: 1 },
  contrast: { min: 0.3, max: 2, def: 1 },
  saturate: { min: 0, max: 3, def: 1 },
  hue: { min: -180, max: 180, def: 0 }
});
/** 显示模式白名单（3D 机甲 / 经典小球 / 自定义图片）。 */
const DISPLAY_MODES = Object.freeze(['2d', '3d']);

/**
 * 构造带业务错误码的异常。
 * @param {string} code 错误码
 * @param {string} message 中文提示
 * @returns {Error} 异常
 */
function roleError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

/**
 * 归一化角色样式：未知字段丢弃，数值收敛到取值域，非数值回落默认。
 * @param {unknown} style 原始样式对象
 * @returns {object} 归一化样式
 */
function normalizeStyle(style) {
  const out = {};
  const raw = style && typeof style === 'object' && !Array.isArray(style) ? style : {};
  for (const [key, rule] of Object.entries(STYLE_SCHEMA)) {
    const value = Number(raw[key]);
    out[key] = Number.isFinite(value)
      ? Math.min(rule.max, Math.max(rule.min, Math.round(value * 100) / 100))
      : rule.def;
  }
  return out;
}

/** 默认样式（全部字段取默认值）。 @returns {object} 默认样式 */
function defaultStyle() {
  return normalizeStyle({});
}

/**
 * 校验并解码 dataURL。
 * @param {unknown} dataUrl data:image/(png|jpeg|webp);base64,... 字符串
 * @returns {Buffer} 解码后的字节
 */
function validateDataUrl(dataUrl) {
  if (typeof dataUrl !== 'string') {
    throw roleError(ERROR_CODES.E_ROLE_INVALID, '图片数据格式不正确');
  }
  const match = DATA_URL_RE.exec(dataUrl);
  if (!match) {
    throw roleError(ERROR_CODES.E_ROLE_INVALID, '仅支持 PNG / JPG / JPEG / WEBP 图片');
  }
  const buffer = Buffer.from(match[1], 'base64');
  // base64 往返校验，避免把损坏数据写成"图片"。
  if (buffer.length === 0 || buffer.toString('base64').replace(/=+$/, '') !== match[1].replace(/=+$/, '')) {
    throw roleError(ERROR_CODES.E_IMAGE_DECODE, '图片解码失败，请换一张图片重试');
  }
  if (buffer.length > MAX_UPLOAD_BYTES) {
    throw roleError(ERROR_CODES.E_FILE_TOO_LARGE, '图片过大，请选择 10MB 以内的图片');
  }
  return buffer;
}

/**
 * 创建自定义角色存储实例。
 * @param {{dir?: string}} [options] 目录配置；dir 缺省时不落盘直到首次写入
 * @returns {object} UserRolesService
 */
function createUserRolesService(options = {}) {
  const dir = typeof options.dir === 'string' && options.dir.trim()
    ? path.resolve(options.dir)
    : path.join(require('node:os').tmpdir(), 'buddy-desktop-pet', ROLE_DIR);
  const indexPath = path.join(dir, 'index.json');

  /** @returns {void} 确保目录存在 */
  function ensureDir() {
    fs.mkdirSync(dir, { recursive: true });
  }

  /**
   * 校验单个角色元数据。
   * @param {unknown} role 原始条目
   * @returns {object|null} 合法条目或 null
   */
  function normalizeRole(role) {
    if (!role || typeof role !== 'object' || Array.isArray(role)) return null;
    if (typeof role.id !== 'string' || !UUID_RE.test(role.id)) return null;
    return {
      id: role.id,
      name: typeof role.name === 'string' && role.name.trim()
        ? role.name.trim().slice(0, MAX_NAME_LENGTH)
        : '我的角色',
      createdAt: Number.isFinite(Number(role.createdAt)) ? Number(role.createdAt) : Date.now(),
      bytes: Number.isFinite(Number(role.bytes)) ? Number(role.bytes) : 0,
      source: role.source === 'original' ? 'original' : 'cutout',
      previousSkin: SKINS.includes(role.previousSkin) ? role.previousSkin : DEFAULT_SKIN,
      style: normalizeStyle(role.style)
    };
  }

  /**
   * 读取并归一化索引（损坏/版本不符一律回退空索引，不让桌宠消失）。
   * @returns {{version: number, roles: object[]}} 索引
   */
  function readIndex() {
    let raw = null;
    try {
      raw = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
    } catch (error) {
      if (error && error.code === 'ENOENT') return { version: INDEX_VERSION, roles: [] };
      return { version: INDEX_VERSION, roles: [] };
    }
    if (!raw || raw.version !== INDEX_VERSION || !Array.isArray(raw.roles)) {
      return { version: INDEX_VERSION, roles: [] };
    }
    const seen = new Set();
    const roles = [];
    for (const item of raw.roles) {
      const role = normalizeRole(item);
      if (!role || seen.has(role.id)) continue;
      seen.add(role.id);
      roles.push(role);
    }
    return { version: INDEX_VERSION, roles };
  }

  /**
   * 原子写入索引（tmp + rename）。
   * @param {{version: number, roles: object[]}} index 索引
   * @returns {void}
   */
  function writeIndex(index) {
    const roles = Array.isArray(index && index.roles)
      ? index.roles.map(normalizeRole).filter(Boolean)
      : [];
    ensureDir();
    const temp = `${indexPath}.tmp`;
    fs.writeFileSync(temp, JSON.stringify({ version: INDEX_VERSION, roles }, null, 2), 'utf8', { flag: 'w' });
    try {
      fs.renameSync(temp, indexPath);
    } catch (error) {
      if (error && (error.code === 'EPERM' || error.code === 'EEXIST')) {
        fs.rmSync(indexPath, { force: true });
        fs.renameSync(temp, indexPath);
      } else {
        throw error;
      }
    }
  }

  /**
   * 安全解析图片路径：id 必须通过 UUID 正则，且结果必须仍在 dir 内。
   * @param {string} id 角色 UUID
   * @returns {string} 绝对路径
   */
  function resolvePath(id) {
    if (typeof id !== 'string' || !UUID_RE.test(id)) {
      throw roleError(ERROR_CODES.E_ROLE_INVALID, '角色 id 不合法');
    }
    const target = path.resolve(dir, `${id}.png`);
    if (target !== dir && !target.startsWith(dir + path.sep)) {
      throw roleError(ERROR_CODES.E_ROLE_INVALID, '角色 id 不合法');
    }
    return target;
  }

  /**
   * 判断角色是否存在（索引 + 文件双校验）。
   * @param {string} id 角色 UUID
   * @returns {boolean} 是否存在
   */
  function has(id) {
    try {
      const target = resolvePath(id);
      if (!fs.existsSync(target)) return false;
      return readIndex().roles.some((role) => role.id === id);
    } catch {
      return false;
    }
  }

  /**
   * 列出本地角色元数据。
   * @returns {object[]} UserRole[]
   */
  function list() {
    return readIndex().roles;
  }

  /**
   * 写入一张新角色图片并登记元数据。
   * @param {string} dataUrl PNG/JPEG/WEBP 的 base64 dataURL
   * @param {{name?: string, source?: string, previousSkin?: string}} [opts] 元数据
   * @returns {object} UserRole
   */
  function add(dataUrl, opts = {}) {
    const buffer = validateDataUrl(dataUrl);
    const options = opts && typeof opts === 'object' ? opts : {};
    const id = randomUUID();
    ensureDir();
    fs.writeFileSync(resolvePath(id), buffer, { flag: 'wx' });
    const role = {
      id,
      name: typeof options.name === 'string' && options.name.trim()
        ? options.name.trim().slice(0, MAX_NAME_LENGTH)
        : '我的角色',
      createdAt: Date.now(),
      bytes: buffer.length,
      source: options.source === 'original' ? 'original' : 'cutout',
      previousSkin: SKINS.includes(options.previousSkin) ? options.previousSkin : DEFAULT_SKIN,
      style: normalizeStyle(options.style)
    };
    const index = readIndex();
    // 极端情况下随机 UUID 撞车：换新 id，绝不覆盖已有文件。
    if (index.roles.some((item) => item.id === id)) {
      const retryId = randomUUID();
      fs.renameSync(resolvePath(id), resolvePath(retryId));
      role.id = retryId;
    }
    index.roles.push(role);
    writeIndex(index);
    return role;
  }

  /**
   * 删除角色图片与元数据；若该文件正被使用，调用方据此回退 previousSkin。
   * @param {string} id 角色 UUID
   * @returns {object|null} 被删除的角色；不存在时返回 null
   */
  function remove(id) {
    const target = resolvePath(id);
    const index = readIndex();
    const found = index.roles.find((role) => role.id === id);
    if (!found) {
      // 索引缺失但文件残留时也清掉文件，保证状态干净。
      fs.rmSync(target, { force: true });
      return null;
    }
    fs.rmSync(target, { force: true });
    writeIndex({ version: INDEX_VERSION, roles: index.roles.filter((role) => role.id !== id) });
    return found;
  }

  /**
   * 修改角色展示名（智能化升级增量，R05）。
   *
   * 安全约束：
   *  - id 必须过 UUID_RE + resolvePath 路径穿越守卫；
   *  - name 为空 / 非法字符时回落原名，不报错、不抛异常；
   *  - 长度 > 40 截断；数组查找（非对象键）阻断原型污染；
   *  - 写回走 writeIndex() 的 normalizeRole + tmp/rename 原子写；全程零网络。
   *
   * @param {string} id 角色 UUID
   * @param {string} name 新名字
   * @returns {object|null} 改名后的角色；不存在返回 null
   */
  function rename(id, name) {
    // resolvePath 同时校验 UUID 与路径穿越，非法 id 按既有约定抛 E_ROLE_INVALID。
    resolvePath(id);
    const index = readIndex();
    const found = index.roles.find((role) => role.id === id);
    if (!found) return null;
    const originalName = typeof found.name === 'string' && found.name.trim()
      ? found.name.trim()
      : '我的角色';
    let candidate = typeof name === 'string' ? name.trim() : '';
    // 阻断路径注入与 HTML 注入；非法时回落原名（不报错）。
    if (!candidate || /[\\/:*?"<>|\r\n\x00-\x1f]/.test(candidate)) {
      candidate = originalName;
    }
    const nextName = candidate.slice(0, MAX_NAME_LENGTH);
    const updated = { ...found, name: nextName };
    const roles = index.roles.map((role) => (role.id === id ? updated : role));
    writeIndex({ version: INDEX_VERSION, roles });
    // 返回归一化后的条目（与 list() 语义一致）。
    return normalizeRole(updated);
  }

  /**
   * 修改角色样式（外观 / 显示模式 / 配色滤镜）。
   *
   * 安全约束：id 过 UUID + 路径穿越守卫；style 只接受 STYLE_SCHEMA 中的数值字段，
   * 未知字段与非法值一律回落默认，绝不把字符串写进可能作为 CSS 使用的字段。
   *
   * @param {string} id 角色 UUID
   * @param {object} style 样式补丁
   * @returns {object|null} 更新后的角色；不存在返回 null
   */
  function setStyle(id, style) {
    resolvePath(id);
    const index = readIndex();
    const found = index.roles.find((role) => role.id === id);
    if (!found) return null;
    // 与已有样式合并：只传部分字段时保留其余自定义值。
    const merged = { ...(found.style || defaultStyle()), ...(style && typeof style === 'object' ? style : {}) };
    const updated = { ...found, style: normalizeStyle(merged) };
    const roles = index.roles.map((role) => (role.id === id ? updated : role));
    writeIndex({ version: INDEX_VERSION, roles });
    return normalizeRole(updated);
  }

  /**
   * 归一化为 appearance.skin 值。
   * @param {string} id 角色 UUID
   * @returns {string} "user:<uuid>"
   */
  function skinFor(id) {
    if (typeof id !== 'string' || !UUID_RE.test(id)) {
      throw roleError(ERROR_CODES.E_ROLE_INVALID, '角色 id 不合法');
    }
    return `${USER_SKIN_PREFIX}${id}`;
  }

  return {
    resolveDir: () => dir,
    resolvePath,
    validateDataUrl,
    readIndex,
    writeIndex,
    add,
    list,
    remove,
    rename,
    setStyle,
    has,
    skinFor
  };
}

module.exports = {
  INDEX_VERSION,
  createUserRolesService,
  validateDataUrl,
  normalizeStyle,
  defaultStyle,
  STYLE_SCHEMA,
  DISPLAY_MODES,
  roleError
};
