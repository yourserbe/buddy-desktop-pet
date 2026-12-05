/**
 * 待办视图（升级版）：
 * - 分类下拉（工作/学习/游戏/吃饭/休息/生活/其他）+ 工作子分类联动（画图/视频/表格…）
 * - 快捷时间条：30分钟 / 2小时 / 今晚8点 / 明早9点 / 清空
 * - 分类筛选条（全部 + 各分类，带计数）与列表分类徽标
 * - 过期未完成项标红提示
 * - 「🚀 快捷启动」：工作子分类（画图/视频/表格）与游戏子分类（热门游戏细分）
 *   游戏弹层按子分类过滤本机启动器（我的世界 ≠ Steam），并提供官方下载渠道一键获取。
 * 数据经 buddyAPI(todoAdd/List/Toggle/Remove/appsDetect/appsOpen/gameDownload) 与主进程交互；
 * 分类定义与官方下载计划来自 app:getState（主进程为唯一事实源，渲染层不硬编码 URL）。
 */

import { $, STRINGS, escapeHtml, formatTime, unwrap } from '../shared/ui.js';

/**
 * 分类+子分类 → 便携方式映射（key 形如 'work:画图' / 'game:我的世界'）：
 * 工作子分类：画图/视频 = 内置工具 + 本机检测到的软件；表格 = 本机检测（WPS/Excel）。
 * 游戏子分类：无内置工具，走 apps.game 中「sub 命中当前子分类」的启动器 + 官方下载渠道。
 */
const LAUNCH_MAP = Object.freeze({
  'work:画图': { apps: 'draw', tool: 'paint', toolLabel: '🖌️ 内置画板' },
  'work:视频': { apps: 'video', tool: 'video', toolLabel: '🎬 内置剪辑' },
  'work:表格': { apps: 'sheet', tool: null, toolLabel: '' },
  'game:我的世界': { apps: 'game' },
  'game:三角洲行动': { apps: 'game' },
  'game:英雄联盟': { apps: 'game' },
  'game:无畏契约': { apps: 'game' },
  'game:CS2': { apps: 'game' },
  'game:永劫无间': { apps: 'game' },
  'game:蛋仔派对': { apps: 'game' },
  'game:原神': { apps: 'game' },
  'game:金铲铲之战': { apps: 'game' }
});

/**
 * 按子分类过滤游戏启动器：命中当前子分类的优先；
 * 一个都没有时退回通用平台（sub === null，Steam / WeGame / Epic / 战网）。
 * @param {Array<object>} list 本机检测到的游戏项（含 sub 字段）
 * @param {string} sub 当前游戏子分类
 * @returns {Array<object>} 可展示的启动器
 */
function pickGameApps(list, sub) {
  const matched = list.filter((app) => app && app.sub === sub);
  if (matched.length > 0) return matched;
  return list.filter((app) => app && (app.sub === null || app.sub === undefined));
}

/**
 * 把下载进度渲染成短文案。
 * @param {{name?: string, percent?: number, received?: number, total?: number}} payload 进度负载
 * @returns {string} 进度文案
 */
function formatProgress(payload) {
  const percent = Number(payload && payload.percent);
  if (Number.isFinite(percent) && percent >= 0) {
    return `下载中 ${Math.min(100, Math.round(percent))}% · 完成后自动启动安装器`;
  }
  const received = Number(payload && payload.received) || 0;
  return `下载中，已获取 ${(received / (1024 * 1024)).toFixed(1)}MB…`;
}

/**
 * 渲染弹层里的单个操作按钮（内置工具 / 本机软件 / 官网 / 一键安装）。
 * @param {{kind: string, label: string, tool?: string, exe?: string, url?: string, name?: string}} option 按钮描述
 * @returns {string} 按钮 HTML
 */
function renderLaunchOption(option) {
  const attrs = [`data-launch="${escapeHtml(option.kind)}"`];
  if (option.tool) attrs.push(`data-tool="${escapeHtml(option.tool)}"`);
  if (option.exe) attrs.push(`data-exe="${escapeHtml(option.exe)}"`);
  if (option.url) attrs.push(`data-url="${escapeHtml(option.url)}"`);
  if (option.name) attrs.push(`data-name="${escapeHtml(option.name)}"`);
  return `<button type="button" ${attrs.join(' ')}>${escapeHtml(option.label)}</button>`;
}


/**
 * 生成 datetime-local 输入框所需的本地时间值。
 * @param {number} ts 毫秒时间戳
 * @returns {string} 如 2026-12-01T20:00
 */
function toLocalInputValue(ts) {
  const date = new Date(ts);
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    + `T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * 归一化待办分类（旧数据无 category 时回落 other）。
 * @param {object} todo 待办数据
 * @param {Array} categories 分类定义
 * @returns {{id: string, label: string, emoji: string, sub: string}} 渲染所需分类信息
 */
function resolveCategory(todo, categories) {
  const raw = todo && typeof todo.category === 'string' ? todo.category : 'other';
  const def = categories.find((item) => item.id === raw)
    || categories.find((item) => item.id === 'other')
    || { id: 'other', label: '其他', emoji: '📌', subs: [] };
  return {
    id: def.id,
    label: def.label,
    emoji: def.emoji || '',
    sub: typeof todo.sub === 'string' && todo.sub ? todo.sub : ''
  };
}

/**
 * 初始化待办视图。
 * @param {Element} root 视图根节点
 * @returns {{activate: function}} 视图控制器
 */
export function initTodo(root) {
  const form = $('#todo-form', root);
  const titleInput = $('#todo-title', root);
  const dueInput = $('#todo-due', root);
  const catSelect = $('#todo-category', root);
  const subSelect = $('#todo-sub', root);
  const quickBar = $('#todo-quick', root);
  const filtersBar = $('#todo-filters', root);
  const list = $('#todo-list', root);

  /** @type {Array<{id: string, label: string, emoji: string, subs: string[]}>} */
  let categories = [];
  /** @type {object[]} 主进程返回的待办列表 */
  let todos = [];
  /** @type {string} 当前筛选分类 id */
  let activeFilter = 'all';
  let initialized = false;
  /** @type {object|null} 本机软件检测结果缓存 */
  let appsCache = null;
  /** @type {{subs: Object, platforms: object[]}|null} 官方下载渠道计划缓存 */
  let downloadsCache = null;
  /** @type {{name: string, paint: function}|null} 当前下载进度落点（弹层里的进度文本） */
  let progressSink = null;

  /** 检测本机画图/剪辑/表格/游戏软件（结果缓存，重进面板不重复探测）。 */
  async function detectApps() {
    if (appsCache) return appsCache;
    const result = await unwrap(window.buddyAPI.appsDetect());
    appsCache = result.ok && result.data
      ? result.data
      : { draw: [], video: [], sheet: [], game: [] };
    return appsCache;
  }

  /**
   * 拉取主进程下发的官方下载计划（渲染层零硬编码 URL），只请求一次。
   * @returns {Promise<{subs: Object, platforms: object[]}>} 下载计划
   */
  async function loadDownloads() {
    if (downloadsCache) return downloadsCache;
    const result = await unwrap(window.buddyAPI.getState());
    const data = result.ok && result.data ? result.data : null;
    const plan = data && data.gameDownloads ? data.gameDownloads : null;
    downloadsCache = {
      subs: plan && plan.subs && typeof plan.subs === 'object' ? plan.subs : {},
      platforms: plan && Array.isArray(plan.platforms) ? plan.platforms : []
    };
    return downloadsCache;
  }

  /**
   * 组装当前游戏子分类的「官方下载」按钮。
   * 优先该子分类的配置（如我的世界官网 / 4399 下载页 / 三角洲官网）；
   * 无该子分类配置且本机一个启动器都没有时，退回通用平台（Steam 直链装、其余给官网）。
   * @param {string} sub 游戏子分类
   * @param {boolean} withPlatformFallback 是否允许平台兜底
   * @returns {Promise<Array<object>>} 下载按钮描述
   */
  async function gameDownloadOptions(sub, withPlatformFallback) {
    const plan = await loadDownloads();
    const config = plan.subs && plan.subs[sub] ? plan.subs[sub] : null;
    const options = [];
    if (config) {
      for (const site of Array.isArray(config.sites) ? config.sites : []) {
        options.push({ kind: 'site', url: site.url, label: `⬇️ ${site.label}` });
      }
      for (const installer of Array.isArray(config.installers) ? config.installers : []) {
        options.push({
          kind: 'installer',
          name: installer.name,
          url: installer.url,
          label: `⬇️ ${installer.label}`
        });
      }
      if (options.length > 0) return options;
    }
    if (!withPlatformFallback) return options;
    for (const platform of plan.platforms) {
      if (!platform) continue;
      if (platform.installer) {
        options.push({
          kind: 'installer',
          name: platform.installer.name,
          url: platform.installer.url,
          label: `⬇️ 一键安装 ${platform.label}`
        });
      } else if (platform.site) {
        options.push({ kind: 'site', url: platform.site, label: `⬇️ ${platform.label} 官网` });
      }
    }
    return options;
  }

  /**
   * 执行「官方下载」按钮：打开官网或一键下载安装器（URL 由主进程按白名单校验）。
   * @param {Element} button 触发的按钮
   * @param {Element|null} pop 弹层节点
   * @returns {Promise<void>}
   */
  async function runDownloadAction(button, pop) {
    const kind = button.dataset.launch;
    const progress = pop ? pop.querySelector('.todo-launch-progress') : null;
    const payload = { type: kind, url: button.dataset.url || '' };
    if (kind === 'installer') payload.name = button.dataset.name || '';
    if (progress) progress.textContent = kind === 'installer' ? '准备下载…' : '正在打开官网…';
    if (kind === 'installer') {
      progressSink = {
        name: payload.name,
        paint: (text) => {
          if (progress && progress.isConnected) progress.textContent = text;
        }
      };
    }
    const result = await unwrap(window.buddyAPI.gameDownload(payload));
    progressSink = null;
    if (!progress || !progress.isConnected) return;
    if (result.ok) {
      const saved = result.data && result.data.path ? String(result.data.path) : '';
      progress.textContent = kind === 'installer'
        ? `已保存到下载目录${saved ? `（${saved}）` : ''}，安装器已启动`
        : '已在浏览器打开官网';
      return;
    }
    progress.textContent = (result.error && result.error.message) || '操作失败，请稍后再试';
  }

  /**
   * 展开/收起「便携方式」弹层：内置工具 + 本机检测到的软件 + 官方下载渠道。
   * @param {Element} item 待办条目节点
   */
  async function toggleLaunch(item) {
    const existing = item.querySelector('.todo-launch-pop');
    if (existing) {
      existing.remove();
      progressSink = null;
      return;
    }
    document.querySelectorAll('.todo-launch-pop').forEach((el) => el.remove());
    progressSink = null;
    const catId = item.dataset.cat || '';
    const sub = item.dataset.sub || '';
    const plan = LAUNCH_MAP[`${catId}:${sub}`];
    if (!plan) return;
    const body = item.querySelector('.todo-body');
    const pop = document.createElement('div');
    pop.className = 'todo-launch-pop';
    pop.innerHTML = `
      <div class="todo-launch-title">便携方式 · ${escapeHtml(sub)}</div>
      <div class="todo-launch-opts"><span class="todo-launch-hint">正在检测本机软件…</span></div>
    `;
    body.appendChild(pop);
    const opts = pop.querySelector('.todo-launch-opts');
    const apps = await detectApps();
    const detected = Array.isArray(apps[plan.apps]) ? apps[plan.apps] : [];
    const isGame = plan.apps === 'game';
    // 游戏弹层按子分类过滤：我的世界只显示我的世界相关启动器，无命中才退回通用平台。
    const appList = isGame ? pickGameApps(detected, sub) : detected;
    const options = [];
    if (plan.tool) options.push({ kind: 'tool', tool: plan.tool, label: plan.toolLabel });
    for (const app of appList) options.push({ kind: 'app', exe: app.exe, label: app.label });
    if (isGame) {
      const downloads = await gameDownloadOptions(sub, appList.length === 0);
      for (const option of downloads) options.push(option);
    }
    const hint = isGame && appList.length === 0 && options.length > 0
      ? '<span class="todo-launch-hint">未检测到本机启动器，可从官方渠道获取：</span>'
      : '';
    opts.innerHTML = options.length > 0
      ? hint
        + '<div class="todo-launch-actions">'
        + options.map(renderLaunchOption).join('')
        + '</div>'
        + '<div class="todo-launch-progress"></div>'
      : '<span class="todo-launch-hint">未检测到本机相关软件，可把文件直接拖给 Buddy 处理</span>';
  }

  /** 从主进程拉取分类定义并填充分类下拉。 */
  async function loadCategories() {
    const result = await unwrap(window.buddyAPI.getState());
    const data = result.ok && result.data ? result.data : null;
    const remote = Array.isArray(data && data.todoCategories) ? data.todoCategories : [];
    categories = remote.length > 0 ? remote : [{ id: 'other', label: '其他', emoji: '📌', subs: [] }];
    catSelect.innerHTML = categories.map((cat) => `
      <option value="${escapeHtml(cat.id)}">${escapeHtml(cat.emoji)} ${escapeHtml(cat.label)}</option>
    `).join('');
    syncSubSelect();
    renderFilters();
  }

  /** 分类变化时联动子分类下拉：有 subs 的分类显示「不细分 + 子项」。 */
  function syncSubSelect() {
    const def = categories.find((cat) => cat.id === catSelect.value)
      || categories.find((cat) => cat.id === 'other');
    const subs = def && Array.isArray(def.subs) ? def.subs : [];
    if (subs.length === 0) {
      subSelect.classList.add('is-hidden');
      subSelect.innerHTML = '';
      return;
    }
    subSelect.classList.remove('is-hidden');
    subSelect.innerHTML = `<option value="">${STRINGS.TODO_SUB_NONE}</option>` + subs.map((sub) => `
      <option value="${escapeHtml(sub)}">${escapeHtml(sub)}</option>
    `).join('');
    subSelect.value = '';
  }

  /** 渲染分类筛选条（全部 + 各分类，按当前列表计数）。 */
  function renderFilters() {
    const countOf = (id) => todos.filter((todo) => resolveCategory(todo, categories).id === id).length;
    const chips = [{ id: 'all', label: STRINGS.TODO_ALL, emoji: '' }]
      .concat(categories.map((cat) => ({ id: cat.id, label: cat.label, emoji: cat.emoji || '' })));
    filtersBar.innerHTML = chips.map((chip) => {
      const count = chip.id === 'all' ? todos.length : countOf(chip.id);
      return `
        <button type="button" class="todo-chip ${chip.id === activeFilter ? 'is-active' : ''}"
                data-cat="${escapeHtml(chip.id)}">
          ${escapeHtml(chip.emoji)} ${escapeHtml(chip.label)}（${count}）
        </button>
      `;
    }).join('');
  }

  /** 渲染待办列表（按筛选过滤）。 */
  function renderList() {
    const visible = activeFilter === 'all'
      ? todos
      : todos.filter((todo) => resolveCategory(todo, categories).id === activeFilter);
    if (visible.length === 0) {
      list.innerHTML = `<div class="empty-state">${STRINGS.TODO_EMPTY}</div>`;
      return;
    }
    const now = Date.now();
    list.innerHTML = visible.map((todo) => {
      const cat = resolveCategory(todo, categories);
      const overdue = !todo.done && todo.dueAt && Number(todo.dueAt) < now;
      const due = todo.dueAt
        ? `<div class="todo-due ${overdue ? 'is-overdue' : ''}">${STRINGS.TODO_DUE} ${escapeHtml(formatTime(todo.dueAt))}${overdue ? ` · ${STRINGS.TODO_OVERDUE}` : ''}</div>`
        : '';
      // 带「🚀 快捷启动」的分类+子分类（工作：画图/视频/表格；游戏：热门游戏细分）。
      const canLaunch = Boolean(LAUNCH_MAP[`${cat.id}:${cat.sub}`]);
      const launchBtn = canLaunch
        ? `<button class="todo-launch" type="button" data-action="launch" title="便携方式">🚀</button>`
        : '';
      return `
        <div class="todo-item ${todo.done ? 'is-done' : ''}" data-id="${escapeHtml(todo.id)}"
             data-cat="${escapeHtml(cat.id)}" data-sub="${escapeHtml(cat.sub)}">
          <input class="todo-checkbox" type="checkbox" data-action="toggle" ${todo.done ? 'checked' : ''}
                 aria-label="完成 ${escapeHtml(todo.title)}" />
          <div class="todo-body">
            <div class="todo-title">
              <span class="todo-cat" data-cat="${escapeHtml(cat.id)}">${escapeHtml(cat.emoji)} ${escapeHtml(cat.label)}</span>${escapeHtml(todo.title)}
              ${cat.sub ? `<span class="todo-sub">· ${escapeHtml(cat.sub)}</span>` : ''}
            </div>
            ${due}
          </div>
          ${launchBtn}
          <button class="todo-delete" type="button" data-action="remove" title="${STRINGS.TODO_DELETE}">✕</button>
        </div>
      `;
    }).join('');
  }

  /** 从主进程拉取并渲染列表 + 筛选条。 */
  async function refresh() {
    const result = await unwrap(window.buddyAPI.todoList());
    if (!result.ok) {
      list.innerHTML = `<div class="empty-state">${STRINGS.FAILED}</div>`;
      renderFilters();
      return;
    }
    todos = Array.isArray(result.data) ? result.data : [];
    renderList();
    renderFilters();
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const title = titleInput.value.trim();
    if (!title) {
      titleInput.focus();
      return;
    }
    const dueValue = dueInput.value;
    const dueAt = dueValue ? new Date(dueValue).getTime() : null;
    const result = await unwrap(window.buddyAPI.todoAdd(
      title,
      Number.isFinite(dueAt) ? dueAt : null,
      catSelect.value,
      subSelect.classList.contains('is-hidden') ? '' : subSelect.value
    ));
    if (result.ok) {
      titleInput.value = '';
      dueInput.value = '';
    }
    await refresh();
  });

  // 分类变化 → 联动子分类
  catSelect.addEventListener('change', syncSubSelect);

  // 快捷时间条：一键写入 datetime-local
  quickBar.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button) return;
    const mins = Number(button.dataset.mins);
    if (Number.isFinite(mins) && mins > 0) {
      dueInput.value = toLocalInputValue(Date.now() + mins * 60 * 1000);
      return;
    }
    const preset = button.dataset.preset;
    if (preset === 'tonight') {
      const d = new Date();
      d.setHours(20, 0, 0, 0);
      if (d.getTime() < Date.now()) d.setDate(d.getDate() + 1);
      dueInput.value = toLocalInputValue(d.getTime());
      return;
    }
    if (preset === 'tomorrow') {
      const d = new Date(Date.now() + 24 * 60 * 60 * 1000);
      d.setHours(9, 0, 0, 0);
      dueInput.value = toLocalInputValue(d.getTime());
      return;
    }
    if (preset === 'clear') dueInput.value = '';
  });

  // 分类筛选条
  filtersBar.addEventListener('click', (event) => {
    const chip = event.target.closest('.todo-chip');
    if (!chip) return;
    activeFilter = chip.dataset.cat || 'all';
    renderList();
    renderFilters();
  });

  list.addEventListener('click', async (event) => {
    // 弹层内的按钮：内置工具 / 本机软件 / 官方下载渠道。
    const launchOpt = event.target.closest('[data-launch]');
    if (launchOpt) {
      const pop = launchOpt.closest('.todo-launch-pop');
      const kind = launchOpt.dataset.launch;
      if (kind === 'tool') {
        await unwrap(window.buddyAPI.toolOpen(launchOpt.dataset.tool));
        if (pop) pop.remove();
        return;
      }
      if (kind === 'app') {
        await unwrap(window.buddyAPI.appsOpen(launchOpt.dataset.exe));
        if (pop) pop.remove();
        return;
      }
      if (kind === 'site' || kind === 'installer') {
        await runDownloadAction(launchOpt, pop);
        return;
      }
      return;
    }
    const button = event.target.closest('button[data-action]');
    if (!button) return;
    const item = button.closest('.todo-item');
    if (!item) return;
    const id = item.dataset.id;
    if (button.dataset.action === 'launch') {
      await toggleLaunch(item);
      return;
    }
    if (button.dataset.action === 'remove') {
      await unwrap(window.buddyAPI.todoRemove(id));
    }
    await refresh();
  });

  list.addEventListener('change', async (event) => {
    const checkbox = event.target.closest('input[data-action="toggle"]');
    if (!checkbox) return;
    const item = checkbox.closest('.todo-item');
    if (!item) return;
    await unwrap(window.buddyAPI.todoToggle(item.dataset.id));
    await refresh();
  });

  // 下载进度推送：只在弹层里正等待同一个安装器时更新文本（主进程已节流至 1s 一次）。
  if (window.buddyAPI && typeof window.buddyAPI.onGameDownloadProgress === 'function') {
    window.buddyAPI.onGameDownloadProgress((payload) => {
      if (!progressSink || !payload || typeof payload !== 'object') return;
      if (payload.name && progressSink.name && payload.name !== progressSink.name) return;
      progressSink.paint(formatProgress(payload));
    });
  }

  /** 激活待办视图：每次进入都刷新，避免提醒状态陈旧。 */
  function activate() {
    initialized = true;
    loadCategories().then(refresh).catch(refresh);
  }

  return { activate, refresh, isInitialized: () => initialized };
}
