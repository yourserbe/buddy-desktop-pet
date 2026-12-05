'use strict';

/**
 * 待办服务：CRUD + 本地持久化 + 到点双重提醒（气泡 + 系统通知）。
 * reminded 标记在落盘数据中防止重启后或重复定时器导致重复提醒。
 */

const crypto = require('node:crypto');
const { IPC, ERROR_CODES, TODO_CATEGORIES, DEFAULT_TODO_CATEGORY } = require('./constants');

/**
 * 归一化分类与子分类：非法分类回落默认值，子分类必须属于该分类的 subs 白名单。
 * 旧数据 / 旧调用（两参 add）自然得到 { category: 'other', sub: '' }。
 * @param {unknown} category 分类 id
 * @param {unknown} sub 子分类名
 * @returns {{category: string, sub: string}} 归一化结果
 */
function normalizeCategory(category, sub) {
  const def = TODO_CATEGORIES.find((item) => item && item.id === category)
    || TODO_CATEGORIES.find((item) => item.id === DEFAULT_TODO_CATEGORY);
  let safeSub = '';
  if (typeof sub === 'string' && sub.trim()) {
    const candidate = sub.trim().slice(0, 12);
    if (Array.isArray(def.subs) && def.subs.includes(candidate)) safeSub = candidate;
  }
  return { category: def.id, sub: safeSub };
}

/**
 * @param {{store: object, notifier: object, emit?: function, getSettings?: function}} deps 依赖
 */
function createTodoService(deps = {}) {
  const store = deps.store;
  const notifier = deps.notifier || { send: () => false };
  const emit = typeof deps.emit === 'function' ? deps.emit : () => {};
  const getSettings = typeof deps.getSettings === 'function' ? deps.getSettings : () => ({});
  if (!store) throw new Error('TodoService 需要 store 依赖');

  /** @type {Map<string, NodeJS.Timeout>} */
  const timers = new Map();

  /** @returns {object[]} 待办列表 */
  function list() {
    return store.getTodos();
  }

  /**
   * 新增待办。
   * @param {string} title 标题
   * @param {number|null} dueAt 截止时间戳（毫秒）
   * @param {string} [category] 分类 id（TODO_CATEGORIES 之一，缺省 other）
   * @param {string} [sub] 子分类（须属于该分类 subs，非法时丢弃）
   * @returns {object} 新建的 Todo
   */
  function add(title, dueAt, category, sub) {
    const safeTitle = typeof title === 'string' ? title.trim() : '';
    if (!safeTitle) {
      const error = new Error('待办标题不能为空');
      error.code = ERROR_CODES.E_INVALID_ARG;
      throw error;
    }
    let safeDueAt = null;
    if (dueAt !== null && dueAt !== undefined && dueAt !== '') {
      const numeric = Number(dueAt);
      if (!Number.isFinite(numeric) || numeric <= 0) {
        const error = new Error('截止时间无效');
        error.code = ERROR_CODES.E_INVALID_ARG;
        throw error;
      }
      safeDueAt = numeric;
    }
    const cat = normalizeCategory(category, sub);
    const todo = {
      id: crypto.randomUUID(),
      title: safeTitle,
      dueAt: safeDueAt,
      category: cat.category,
      sub: cat.sub,
      done: false,
      reminded: false,
      createdAt: Date.now()
    };
    store.setTodos([...store.getTodos(), todo]);
    scheduleReminders();
    return todo;
  }

  /**
   * 切换完成状态。
   * @param {string} id 待办 id
   * @returns {object} 更新后的 Todo
   */
  function toggle(id) {
    const todos = store.getTodos();
    const index = todos.findIndex((todo) => todo.id === id);
    if (index < 0) {
      const error = new Error('待办不存在');
      error.code = ERROR_CODES.E_INVALID_ARG;
      throw error;
    }
    const updated = { ...todos[index], done: !todos[index].done };
    todos[index] = updated;
    store.setTodos(todos);
    scheduleReminders();
    return updated;
  }

  /**
   * 删除待办。
   * @param {string} id 待办 id
   * @returns {void}
   */
  function remove(id) {
    const todos = store.getTodos();
    const next = todos.filter((todo) => todo.id !== id);
    if (next.length === todos.length) {
      const error = new Error('待办不存在');
      error.code = ERROR_CODES.E_INVALID_ARG;
      throw error;
    }
    store.setTodos(next);
    scheduleReminders();
  }

  /**
   * 触发单条提醒：系统通知 + 气泡，并落盘 reminded 标记。
   * 到点提醒关闭时保持静默且不写 reminded，方便重新开启后补提醒过期待办。
   * @param {string} id 待办 id
   */
  function fireReminder(id) {
    timers.delete(id);
    const todos = store.getTodos();
    const todo = todos.find((item) => item.id === id);
    if (!todo || todo.done || todo.reminded || !todo.dueAt) return;
    const settings = getSettings() || {};
    const general = settings.general && typeof settings.general === 'object'
      ? settings.general
      : {};
    if (general.reminderEnabled === false) return;
    notifier.send('Buddy 提醒', todo.title);
    emit(IPC.PET_REMIND, { todoId: todo.id, title: todo.title, dueAt: todo.dueAt });
    todo.reminded = true;
    store.setTodos(todos);
  }

  /** 清除全部定时器并依据当前待办重新排程；过期未完成项立即提醒。 */
  function scheduleReminders() {
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
    const now = Date.now();
    for (const todo of store.getTodos()) {
      if (todo.done || todo.reminded || !todo.dueAt) continue;
      const delay = Math.max(0, Number(todo.dueAt) - now);
      const timer = setTimeout(() => fireReminder(todo.id), delay);
      timers.set(todo.id, timer);
    }
  }

  /** 清空定时器（应用退出前调用）。 */
  function dispose() {
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
  }

  return {
    list,
    add,
    toggle,
    remove,
    scheduleReminders,
    dispose,
    fireReminder
  };
}

module.exports = { createTodoService, normalizeCategory };
