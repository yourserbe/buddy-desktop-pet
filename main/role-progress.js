'use strict';

/**
 * 角色养成档案服务（为后续内置闯关游戏预留的数据层）。
 *
 * 设计约束：
 *  - 纯 Node 模块，不 require electron；目录可注入，便于单测；
 *  - 每个角色（user:<uuid> 的 uuid，或内置皮肤名）独立一份档案：等级 / 经验 / 属性点 /
 *    四维属性 / 签到记录 / 每日任务完成标记；
 *  - 全部本地 JSON 落盘（tmp + rename 原子写），零网络、零外部依赖；
 *  - 输入白名单校验：属性 id、数量上限、日期格式严格校验；坏数据回落默认值，绝不让 UI 崩。
 *
 * 数值规则（可被游戏层复用）：
 *  - 升级所需经验：level * 100；升级奖励 3 点属性点；
 *  - 每日任务固定 3 项（聊天 / 待办 / 互动），完成各 +10 经验；
 *  - 签到连续天数：连续 +1，断签重置为 1；每日签到 +20 经验。
 */

const fs = require('node:fs');
const path = require('node:path');

/** 档案版本号。 */
const FILE_VERSION = 1;
/** 四维属性白名单。 */
const ATTRS = Object.freeze(['power', 'agility', 'wisdom', 'charm']);
/** 每日任务白名单（id → 经验奖励）。 */
const DAILY_TASKS = Object.freeze({
  chat: 10,
  todo: 10,
  interact: 10
});
/** 单次经验上限（防误传超大值）。 */
const MAX_EXP_GAIN = 1000;
/** 角色 id 长度上限（uuid 36 / 内置皮肤名 < 40）。 */
const MAX_ROLE_ID_LENGTH = 80;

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

/**
 * 校验日期键格式。
 * @param {unknown} value 待校验值
 * @returns {boolean} 是否合法
 */
function isDateKey(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

/** 生成一份全新档案。 @returns {object} 默认档案 */
function freshProfile() {
  return {
    level: 1,
    exp: 0,
    points: 0,
    attrs: { power: 0, agility: 0, wisdom: 0, charm: 0 },
    lastCheckin: '',
    streak: 0,
    totalCheckins: 0,
    tasks: {}
  };
}

/**
 * 归一化档案（坏字段回落默认值，防止损坏 JSON 让 UI 崩）。
 * @param {unknown} raw 原始档案
 * @returns {object} 归一化档案
 */
function normalizeProfile(raw) {
  const base = freshProfile();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;
  const level = Number(raw.level);
  const exp = Number(raw.exp);
  const points = Number(raw.points);
  base.level = Number.isInteger(level) && level >= 1 && level <= 999 ? level : 1;
  base.exp = Number.isFinite(exp) && exp >= 0 ? Math.floor(exp) : 0;
  base.points = Number.isInteger(points) && points >= 0 ? Math.min(points, 9999) : 0;
  if (raw.attrs && typeof raw.attrs === 'object') {
    for (const key of ATTRS) {
      const value = Number(raw.attrs[key]);
      base.attrs[key] = Number.isInteger(value) && value >= 0 ? Math.min(value, 9999) : 0;
    }
  }
  base.lastCheckin = isDateKey(raw.lastCheckin) ? raw.lastCheckin : '';
  const streak = Number(raw.streak);
  base.streak = Number.isInteger(streak) && streak >= 0 ? Math.min(streak, 9999) : 0;
  const totalCheckins = Number(raw.totalCheckins);
  base.totalCheckins = Number.isInteger(totalCheckins) && totalCheckins >= 0 ? totalCheckins : 0;
  if (raw.tasks && typeof raw.tasks === 'object' && !Array.isArray(raw.tasks)) {
    for (const [key, value] of Object.entries(raw.tasks)) {
      if (!isDateKey(key) || !value || typeof value !== 'object') continue;
      const done = Array.isArray(value.done)
        ? value.done.filter((id) => typeof id === 'string' && Object.prototype.hasOwnProperty.call(DAILY_TASKS, id))
        : [];
      base.tasks[key] = { done: Array.from(new Set(done)) };
    }
  }
  return base;
}

/**
 * 校验角色 id（uuid 或内置皮肤名，白名单字符集）。
 * @param {unknown} id 角色 id
 * @returns {string} 归一化 id；非法时抛错
 */
function validateRoleId(id) {
  if (typeof id !== 'string' || !id.trim() || id.length > MAX_ROLE_ID_LENGTH) {
    throw new Error('角色 id 不合法');
  }
  if (!/^[A-Za-z0-9_.:-]+$/.test(id)) {
    throw new Error('角色 id 不合法');
  }
  return id.trim();
}

/**
 * 创建角色养成服务。
 * @param {{dir?: string, now?: function}} [options] 目录与时钟注入（便于单测）
 * @returns {object} RoleProgressService
 */
function createRoleProgressService(options = {}) {
  const dir = typeof options.dir === 'string' && options.dir.trim()
    ? path.resolve(options.dir)
    : path.join(require('node:os').tmpdir(), 'buddy-desktop-pet', 'role-progress');
  const filePath = path.join(dir, 'progress.json');
  const now = typeof options.now === 'function' ? options.now : () => Date.now();

  /** @returns {void} 确保目录存在 */
  function ensureDir() {
    fs.mkdirSync(dir, { recursive: true });
  }

  /** @returns {{version: number, profiles: object}} 读取档案表（坏数据回落空表） */
  function readAll() {
    let raw = null;
    try {
      raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch {
      return { version: FILE_VERSION, profiles: {} };
    }
    if (!raw || raw.version !== FILE_VERSION || !raw.profiles || typeof raw.profiles !== 'object'
      || Array.isArray(raw.profiles)) {
      return { version: FILE_VERSION, profiles: {} };
    }
    const profiles = {};
    for (const [id, value] of Object.entries(raw.profiles)) {
      try {
        profiles[validateRoleId(id)] = normalizeProfile(value);
      } catch {
        /* 跳过非法 id */
      }
    }
    return { version: FILE_VERSION, profiles };
  }

  /**
   * 原子写入档案表。
   * @param {{version: number, profiles: object}} data 档案表
   * @returns {void}
   */
  function writeAll(data) {
    ensureDir();
    const temp = `${filePath}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(data, null, 2), 'utf8', { flag: 'w' });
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

  /**
   * 升级结算：够经验就升级，每级奖励 3 属性点。
   * @param {object} profile 档案（原地修改）
   * @returns {number} 升了几级
   */
  function settleLevel(profile) {
    let levels = 0;
    while (profile.level < 999 && profile.exp >= profile.level * 100) {
      profile.exp -= profile.level * 100;
      profile.level += 1;
      profile.points += 3;
      levels += 1;
    }
    return levels;
  }

  /**
   * 取（或新建）某角色的档案，并附带当日任务状态。
   * @param {string} id 角色 id
   * @returns {object} 档案视图
   */
  function get(id) {
    const roleId = validateRoleId(id);
    const data = readAll();
    const profile = normalizeProfile(data.profiles[roleId]);
    const today = dateKey(now());
    const done = Array.isArray(profile.tasks[today] && profile.tasks[today].done)
      ? profile.tasks[today].done
      : [];
    return {
      id: roleId,
      level: profile.level,
      exp: profile.exp,
      expToNext: profile.level * 100,
      points: profile.points,
      attrs: { ...profile.attrs },
      checkin: {
        lastCheckin: profile.lastCheckin,
        streak: profile.streak,
        total: profile.totalCheckins,
        checkedToday: profile.lastCheckin === today
      },
      tasks: Object.keys(DAILY_TASKS).map((taskId) => ({
        id: taskId,
        reward: DAILY_TASKS[taskId],
        done: done.includes(taskId)
      })),
      today
    };
  }

  /**
   * 加经验（内部方法，供任务 / 签到 / 游戏层调用）。
   * @param {string} id 角色 id
   * @param {number} amount 经验值
   * @returns {object} 更新后的档案视图
   */
  function addExp(id, amount) {
    const roleId = validateRoleId(id);
    const gain = Number(amount);
    if (!Number.isFinite(gain) || gain <= 0 || gain > MAX_EXP_GAIN) {
      throw new Error('经验值不合法');
    }
    const data = readAll();
    const profile = normalizeProfile(data.profiles[roleId]);
    profile.exp += Math.floor(gain);
    settleLevel(profile);
    data.profiles[roleId] = profile;
    writeAll(data);
    return get(roleId);
  }

  /**
   * 分配属性点：消耗 1 点，指定属性 +1。
   * @param {string} id 角色 id
   * @param {string} attr 属性 id（power/agility/wisdom/charm）
   * @returns {object} 更新后的档案视图
   */
  function allocate(id, attr) {
    const roleId = validateRoleId(id);
    if (typeof attr !== 'string' || !ATTRS.includes(attr)) {
      throw new Error('属性类型不合法');
    }
    const data = readAll();
    const profile = normalizeProfile(data.profiles[roleId]);
    if (profile.points <= 0) throw new Error('没有可用的属性点，升级或完成任务可获得');
    profile.points -= 1;
    profile.attrs[attr] += 1;
    data.profiles[roleId] = profile;
    writeAll(data);
    return get(roleId);
  }

  /**
   * 每日签到：连续签到 +1 天，断签重置为 1；每天仅一次，奖励 20 经验。
   * @param {string} id 角色 id
   * @returns {{ok: boolean, already: boolean, profile: object}} 签到结果
   */
  function checkin(id) {
    const roleId = validateRoleId(id);
    const today = dateKey(now());
    const data = readAll();
    const profile = normalizeProfile(data.profiles[roleId]);
    if (profile.lastCheckin === today) {
      return { ok: true, already: true, profile: get(roleId) };
    }
    // 连续判定：上次签到是昨天。
    const yesterdayDate = new Date(now() - 24 * 60 * 60 * 1000);
    const yesterday = dateKey(yesterdayDate.getTime());
    profile.streak = profile.lastCheckin === yesterday ? profile.streak + 1 : 1;
    profile.lastCheckin = today;
    profile.totalCheckins += 1;
    profile.exp += 20;
    settleLevel(profile);
    data.profiles[roleId] = profile;
    writeAll(data);
    return { ok: true, already: false, profile: get(roleId) };
  }

  /**
   * 完成每日任务：当天该任务首次完成奖励经验，重复点击不重复奖励。
   * @param {string} id 角色 id
   * @param {string} taskId 任务 id
   * @returns {{ok: boolean, already: boolean, profile: object}} 任务结果
   */
  function completeTask(id, taskId) {
    const roleId = validateRoleId(id);
    if (typeof taskId !== 'string' || !Object.prototype.hasOwnProperty.call(DAILY_TASKS, taskId)) {
      throw new Error('任务类型不合法');
    }
    const today = dateKey(now());
    const data = readAll();
    const profile = normalizeProfile(data.profiles[roleId]);
    if (!profile.tasks[today]) profile.tasks[today] = { done: [] };
    const done = profile.tasks[today].done;
    if (done.includes(taskId)) {
      return { ok: true, already: true, profile: get(roleId) };
    }
    done.push(taskId);
    profile.exp += DAILY_TASKS[taskId];
    settleLevel(profile);
    data.profiles[roleId] = profile;
    writeAll(data);
    return { ok: true, already: false, profile: get(roleId) };
  }

  /** 删除某角色档案（角色被删除时清理）。 @param {string} id 角色 id @returns {boolean} 是否删除 */
  function remove(id) {
    const roleId = validateRoleId(id);
    const data = readAll();
    if (!Object.prototype.hasOwnProperty.call(data.profiles, roleId)) return false;
    delete data.profiles[roleId];
    writeAll(data);
    return true;
  }

  return {
    resolveDir: () => dir,
    get,
    addExp,
    allocate,
    checkin,
    completeTask,
    remove,
    readAll,
    ATTRS,
    DAILY_TASKS
  };
}

module.exports = {
  createRoleProgressService,
  dateKey,
  isDateKey,
  normalizeProfile,
  ATTRS,
  DAILY_TASKS,
  FILE_VERSION
};
