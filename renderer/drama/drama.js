'use strict';

/**
 * ApexDrama / 星漫剧场 v3.1.0
 * 按上游 open-apex-drama 的页面结构与交互复刻：首页 / 分类 / 看剧 / 追剧 / 我的，
 * 深色详情与沉浸式播放器。数据为上游 mock 字段 + 本地生成的分镜演示。
 * 网络能力仅用于用户显式配置的 WebDAV / 更新清单，统一经主进程受控 IPC。
 */

import { hashString, frameAt, episodeProgress } from './data.js';
import { effectiveMs, formatTime, danmuLayout, drawFrame } from './engine.js';
import {
  ApiError, toApiError, pickPlayableStream, bundleHasPlayableStream, streamLabel,
  createDrama, createEpisodeInfo, createPlaybackBundle
} from './repositories.js';
import { createRepositories, listProviders, describePlaybackFailure } from './providers.js';

const VERSION = '3.3.0';
const LS = { favs:'buddy.drama.favs', history:'buddy.drama.history', theme:'buddy.drama.theme', settings:'buddy.drama.settings', profile:'buddy.drama.profile', source:'buddy.drama.source' };
const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
const clamp = (v, lo, hi) => v < lo ? lo : (v > hi ? hi : v);
function load(key, fallback) { try { const v = JSON.parse(localStorage.getItem(key)); return v == null ? fallback : v; } catch { return fallback; } }
function save(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* 静默降级 */ } }

const savedProfile = load(LS.profile, {}) || {};
/* ── 弹幕与播放偏好（对齐上游 danmaku_prefs / playback_prefs 的取值区间） ── */
const DANMU_LIMITS = Object.freeze({ minSize: 10, maxSize: 40, minTravel: 2000, maxTravel: 20000, minOpacity: 0.2, maxOpacity: 1 });
const SPEED_STEPS = Object.freeze([0.75, 1, 1.25, 1.5, 2]);
const clampNum = (v, min, max, fallback) => { const n = Number(v); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback; };

/** 脏数据不得把弹幕画到看不见，也不得让音量越界。 */
function sanitizeSettings(raw) {
  const s = raw && typeof raw === 'object' ? raw : {};
  const area = ['scroll', 'top', 'bottom'].includes(s.danmuArea) ? s.danmuArea : 'scroll';
  return {
    danmuSize: clampNum(s.danmuSize, DANMU_LIMITS.minSize, DANMU_LIMITS.maxSize, 15),
    danmuTravelMs: clampNum(s.danmuTravelMs, DANMU_LIMITS.minTravel, DANMU_LIMITS.maxTravel, 8000),
    danmuOpacity: clampNum(s.danmuOpacity, DANMU_LIMITS.minOpacity, DANMU_LIMITS.maxOpacity, 1),
    danmuArea: area,
    danmuOn: s.danmuOn !== false,
    volume: clampNum(s.volume, 0, 1, 0.8),
    muted: s.muted === true,
    autoSync: s.autoSync === true,
    webdav: s.webdav && typeof s.webdav === 'object'
      ? { url: String(s.webdav.url || ''), username: String(s.webdav.username || ''), password: String(s.webdav.password || '') }
      : { url: '', username: '', password: '' }
  };
}

const state = {
  view:'home', prevView:'home', overlay:false,
  homeKind:'推荐', genre:'全部', kind:'全部', tags:new Set(), filtersExpanded:false,
  query:'', committed:'', detailId:null, detailTab:'episodes', detailExpanded:false, selectedEpisode:1,
  followingTab:'continue', rankMode:'heat',
  favs:Array.isArray(load(LS.favs, [])) ? load(LS.favs, []) : [],
  history:Array.isArray(load(LS.history, [])) ? load(LS.history, []) : [],
  theme:'light', player:null, localDramas:[], danmuPool:new Map(),
  /** 本地导入视频的地址表（episodeId → { url, fileName, width, height }）。 */
  localVideos:new Map(),
  profile:{ nickname:String(savedProfile.nickname || 'Apex 观众'), userId:String(savedProfile.userId || '10000001') },
  settings: sanitizeSettings(load(LS.settings, {})),
  // ── 片源抽象层 ──
  /** 当前片源 id（见 providers.js 的 listProviders）。 */
  sourceMode:String(load(LS.source, 'mock') || 'mock'),
  /** createRepositories() 的结果：{ mode, label, catalog, rank, playback, status }。 */
  repos:null,
  /** 已见过的剧集元数据（任何仓库调用返回的都会并进来），供详情/追剧按 id 查。 */
  known:new Map(),
  /** 各剧的分集列表缓存（seriesId → EpisodeInfo[]）。 */
  episodesBySeries:new Map(),
  homeItems:[], homeCursor:'', homeHasMore:false, recentItems:[],
  filterGroups:[], categoryItems:[], searchHomeData:null, searchItems:[], rankData:null, detailData:null,
  /** 视图请求令牌：切页太快时丢弃过期响应，避免旧数据盖掉新页面。 */
  viewToken:0,
  watchIndex:0, watchEpisodeIndex:0, watchMs:0, watchPlaying:true, watchRaf:0, watchLast:0, watchBundle:null,
  idleTimer:0, toastTimer:0, syncTimer:0, hintTimer:0, lastSyncAt:0
};
const MAIN_VIEWS = ['home','category','watch','following','profile'];
/** 首页频道。真实片源若不认某个频道，仓库会抛错并由 providers 降级说明。 */
const HOME_CHANNELS = Object.freeze(['推荐','漫剧','短剧','电影']);

/* ── 主题 / Toast ── */
function applyTheme(theme) { state.theme = theme === 'dark' ? 'dark' : 'light'; document.documentElement.dataset.theme = state.theme; save(LS.theme, state.theme); }
function initTheme() { const saved = load(LS.theme, null); const system = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'; applyTheme(saved || system); }
function toast(message, isError = false) { const el = $('#toast'); if (!el) return; el.textContent = message; el.classList.toggle('is-error', !!isError); el.classList.remove('is-hidden'); clearTimeout(state.toastTimer); state.toastTimer = setTimeout(() => el.classList.add('is-hidden'), 3200); }

/* ── 视觉原语 ── */
function coverVars(d) { const c = d.cover || { from:'#333', to:'#666', glow:'#999' }; return `--c1:${c.from};--c2:${c.to};--c3:${c.glow}`; }
/**
 * 页面 CSP 为 `style-src 'self'`：innerHTML 模板里写的 `style="…"` 属性会被浏览器整条丢弃
 * （海报渐变、进度条宽度、收藏高亮色全部失效，控制台还会刷 60+ 条 CSP 违规）。
 * 因此模板统一写 `data-style="…"`，插入 DOM 后由 hydrate() 走 CSSOM 补上——CSSOM 不受 CSP 限制。
 */
function styleAttr(decls) { return `data-style="${esc(decls)}"`; }
function hydrate(root) {
  if (!root || !root.querySelectorAll) return;
  root.querySelectorAll('[data-style]').forEach((el) => {
    const raw = el.getAttribute('data-style') || '';
    for (const part of raw.split(';')) {
      const i = part.indexOf(':');
      if (i <= 0) continue;
      const name = part.slice(0, i).trim();
      const value = part.slice(i + 1).trim();
      if (!name || !value) continue;
      if (name.startsWith('--')) el.style.setProperty(name, value);
      else el.style[name.replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = value;
    }
    el.removeAttribute('data-style');
  });
}
/** innerHTML + hydrate 一步到位，避免漏调 hydrate。 */
function setHtml(el, html) { if (!el) return; el.innerHTML = html; hydrate(el); }
function posterHtml(d) {
  return `<button class="poster-card" data-open="${esc(d.id)}" type="button">
    <div class="poster-cover" ${styleAttr(coverVars(d))}><span class="poster-light"></span><span class="poster-orb"></span><span class="poster-mark">${esc(d.title.slice(0,1))}</span>
      ${d.badge ? `<span class="poster-badge">${esc(d.badge)}</span>` : ''}<span class="poster-total">全${d.episodeCount}集</span><span class="poster-play"><i>▶</i></span>
    </div><div class="poster-title">${esc(d.title)}</div><div class="poster-meta">${d.rating ? d.rating.toFixed(1)+'分 · ' : ''}${esc(d.category)}</div>
  </button>`;
}
function gridHtml(list) { return list.length ? list.map(posterHtml).join('') : `<div class="empty-state" ${styleAttr('grid-column:1/-1')}><div class="empty-ico">⌕</div><b>没有找到匹配的剧集</b><span>换个关键词或筛选条件试试</span></div>`; }
function bindCards(root) { root.querySelectorAll('[data-open]').forEach((b) => b.addEventListener('click', () => showDetail(b.dataset.open))); }
function emptyState(icon, title, message) { return `<div class="empty-state"><div class="empty-ico">${icon}</div><b>${esc(title)}</b><span>${esc(message)}</span></div>`; }
/* ── 片源：仓库接入 ── */
/** 把仓库返回的剧集并进已知表，之后 UI 才能按 id 查（详情 / 追剧 / 历史都靠它）。 */
function remember(items) { for (const d of items || []) if (d && d.id) state.known.set(d.id, d); return items || []; }
function allDramas() { return [...state.known.values()]; }
function findDrama(id) { return state.known.get(id) || null; }
function isLocalDrama(d) { return Boolean(d && String(d.id).startsWith('local-')); }
/** 分集列表一律从缓存取；没缓存就向仓库要。本地导入的剧在导入时就写进缓存。 */
function episodesOf(d) { return (d && state.episodesBySeries.get(d.id)) || []; }
async function ensureEpisodes(d) {
  if (!d) return [];
  const cached = state.episodesBySeries.get(d.id);
  if (cached) return cached;
  const list = await state.repos.playback.episodes(d.id);
  state.episodesBySeries.set(d.id, list);
  return list;
}
/** 播放解析：本地导入的视频自己造 bundle，其余交给仓库（走前台点播解析）。 */
async function resolveBundle(d, ep) {
  if (isLocalDrama(d)) {
    const local = state.localVideos.get(ep.id) || {};
    return createPlaybackBundle({
      episodeId: ep.id, durationMs: ep.durationMs || 0, episode: ep,
      streams: [{ definition: '原画', source: 'video', url: local.url || '', width: local.width || 0, height: local.height || 0 }]
    });
  }
  return state.repos.playback.resolveForPlayback(ep.id);
}
/** 每次取数前调用：拿到令牌，返回时令牌变了就说明用户已经切走，丢弃结果。 */
function nextToken() { state.viewToken += 1; return state.viewToken; }
function tokenAlive(t) { return t === state.viewToken; }
/** 仓库层统一报错出口：把 ApiError 翻成用户能懂的一句话。 */
function reportError(err, fallbackText = '内容暂时获取失败，请稍后重试。') {
  const e = toApiError(err);
  toast(e.userMessage || fallbackText, true);
  return e;
}
/** 顶部状态条：当前片源 + 是否降级 + 原因。 */
function syncSourceBanner() {
  const bar = $('#drama-fallback'), text = $('#drama-fallback-text');
  if (!bar || !text || !state.repos) return;
  const s = state.repos.status;
  const label = state.repos.label || '演示数据';
  text.textContent = s.isFallback ? `${label}（已降级：${s.fallbackReason}）` : `${label}`;
  bar.classList.toggle('is-fallback', Boolean(s.isFallback));
}

/* ── 视图导航 ── */
async function navigate(view) {
  if (!MAIN_VIEWS.includes(view) && !['detail','search','rank'].includes(view)) view = 'home';
  if (view === 'detail' && !state.detailId) view = 'home';
  if (state.view === 'watch' && view !== 'watch') stopWatch();
  state.prevView = state.view;
  state.view = view;
  state.overlay = !MAIN_VIEWS.includes(view);
  $('#drama-shell').classList.toggle('is-overlay', state.overlay);
  $$('.drama-view').forEach((v) => v.classList.toggle('is-active', v.dataset.view === view));
  $$('.drama-nav-btn').forEach((b) => b.classList.toggle('is-active', b.dataset.view === view));
  $('#drama-main').scrollTop = 0;
  if (view === 'home') await renderHome();
  else if (view === 'category') await renderCategory();
  else if (view === 'watch') await startWatch();
  else if (view === 'following') await renderFollowing();
  else if (view === 'profile') renderProfile();
  else if (view === 'detail') await renderDetail();
  else if (view === 'search') await renderSearch();
  else if (view === 'rank') await renderRank();
  syncSourceBanner();
}

/* ── 首页 ── */
async function renderHome() {
  const token = nextToken();
  const tabs = $('#home-tabs');
  tabs.querySelectorAll('.home-tab').forEach((b) => b.classList.toggle('is-active', b.dataset.kind === state.homeKind));
  try {
    const [page, recent] = await Promise.all([
      state.repos.catalog.discoverFeed(state.homeKind, { cursor: state.homeCursor || '' }),
      state.repos.catalog.newReleases()
    ]);
    if (!tokenAlive(token)) return;
    remember(page.items); remember(recent);
    state.homeItems = page.items; state.homeCursor = page.cursor; state.homeHasMore = page.hasMore;
    state.recentItems = recent;
  } catch (err) { reportError(err); return; }
  const grid = $('#home-grid'); setHtml(grid, gridHtml(state.homeItems)); bindCards(grid);
  const recentRow = $('#recent-row');
  setHtml(recentRow, state.recentItems.slice(0, 8).map((d) => `<button class="recent-card" data-open="${esc(d.id)}" type="button"><div class="recent-thumb" ${styleAttr(coverVars(d))}><span class="poster-mark">${esc(d.title.slice(0,1))}</span></div><b>${esc(d.title)}</b><span>${esc(d.episodeTitles?.[0] || '正片')}</span></button>`).join(''));
  bindCards(recentRow);
  syncSourceBanner();
}
/** 「换一换」：优先用真实游标翻页；到底了就回到第一页。 */
async function shuffleHome() {
  state.homeCursor = state.homeHasMore ? state.homeCursor : '';
  await renderHome();
  toast(state.homeHasMore ? '已为你换一批' : '已经到底了，重新从头推荐');
}

/* ── 分类 ── */
/** 把当前筛选状态转成仓库要的 selections（「全部」等于不筛）。 */
function currentSelections() {
  const pick = (v) => (v && v !== '全部' ? [v] : []);
  return { kind: pick(state.kind), genre: pick(state.genre), tags: [...state.tags] };
}
function renderFilterPanel() {
  const panel = $('#filter-panel');
  const groups = state.filterGroups;
  panel.innerHTML = groups.map((g, gi) => {
    if (gi >= 2 && !state.filtersExpanded) return '';
    const active = g.key === 'kind' ? state.kind : g.key === 'genre' ? state.genre : (state.tags.size ? [...state.tags].join('/') : '全部');
    const options = [{ label:'全部', value:'全部' }, ...g.options];
    return `<div class="filter-group"><span class="filter-label">${esc(g.name)}</span><div class="filter-options">${options.map((o) => {
      const on = g.key === 'kind' ? state.kind === o.value : g.key === 'genre' ? state.genre === o.value : (o.value === '全部' ? state.tags.size === 0 : state.tags.has(o.value));
      return `<button class="filter-chip ${on ? 'is-active' : ''}" data-filter="${esc(g.key)}" data-value="${esc(o.value)}" type="button">${esc(o.label)}</button>`;
    }).join('')}</div></div>`;
  }).join('') + `<button id="filter-more" class="filter-more" type="button">${state.filtersExpanded ? '收起' : '更多筛选 ▾'}</button>`;
  panel.querySelectorAll('[data-filter]').forEach((b) => b.addEventListener('click', () => {
    const key = b.dataset.filter, value = b.dataset.value;
    if (key === 'kind') state.kind = value;
    else if (key === 'genre') state.genre = value;
    else if (value === '全部') state.tags.clear();
    else if (state.tags.has(value)) state.tags.delete(value); else state.tags.add(value);
    renderCategory();
  }));
  $('#filter-more').addEventListener('click', () => { state.filtersExpanded = !state.filtersExpanded; renderFilterPanel(); });
}
async function renderCategory() {
  const token = nextToken();
  try {
    if (!state.filterGroups.length) state.filterGroups = await state.repos.catalog.filterPanel();
    const page = await state.repos.catalog.filter({ selections: currentSelections(), cursor: '' });
    if (!tokenAlive(token)) return;
    remember(page.items);
    state.categoryItems = page.items;
    state.categoryHasMore = page.hasMore;
  } catch (err) { reportError(err); return; }
  renderFilterPanel();
  $('#filter-result-title').textContent = [state.kind === '全部' ? null : state.kind, state.genre === '全部' ? null : state.genre, ...state.tags].filter(Boolean).join('/') || '全部';
  // 第一页条数只是「当前页」，有下一页时必须说明，否则会把 6 部当成总数
  $('#filter-count').textContent = state.categoryHasMore ? `${state.categoryItems.length} 部（还有更多）` : `${state.categoryItems.length} 部`;
  const grid = $('#category-grid'); setHtml(grid, gridHtml(state.categoryItems)); bindCards(grid);
  syncSourceBanner();
}

/* ── 看剧 ── */
function watchPool() { const list = allDramas(); return list.length ? list : []; }
function currentWatchDrama() { const pool = watchPool(); return pool.length ? pool[state.watchIndex % pool.length] : null; }
function currentWatchEpisode() {
  const d = currentWatchDrama(); if (!d) return null;
  const list = episodesOf(d); if (!list.length) return null;
  return list[state.watchEpisodeIndex % list.length];
}
async function startWatch() {
  cancelAnimationFrame(state.watchRaf); state.watchLast = 0;
  await loadWatchBundle();
  const loop = (ts) => {
    if (state.view !== 'watch' || state.player) return;
    if (!state.watchLast) state.watchLast = ts;
    const delta = Math.min(120, ts - state.watchLast); state.watchLast = ts;
    const ep = currentWatchEpisode();
    if (!ep) return;
    if (state.watchPlaying) state.watchMs += delta;
    if (state.watchMs >= (ep.durationMs || 0)) {
      const d = currentWatchDrama();
      if (state.watchEpisodeIndex + 1 < episodesOf(d).length) { state.watchEpisodeIndex += 1; state.watchMs = 0; loadWatchBundle(); }
      else { state.watchIndex = (state.watchIndex + 1) % Math.max(1, watchPool().length); state.watchEpisodeIndex = 0; state.watchMs = 0; loadWatchBundle(); }
    }
    drawWatch(ts);
    state.watchRaf = requestAnimationFrame(loop);
  };
  renderWatchMeta(); state.watchRaf = requestAnimationFrame(loop);
}
/** 看剧流要画分镜，所以先把当前这一集解析成 bundle（失败就停在当前帧，不白屏）。 */
async function loadWatchBundle() {
  const d = currentWatchDrama(), ep = currentWatchEpisode();
  if (!d || !ep) { state.watchBundle = null; renderWatchMeta(); return; }
  try {
    await ensureEpisodes(d);
    state.watchBundle = await resolveBundle(d, ep);
  } catch (err) { state.watchBundle = null; reportError(err); }
  renderWatchMeta();
}
function stopWatch() { cancelAnimationFrame(state.watchRaf); state.watchRaf = 0; }
function renderWatchMeta() {
  const d = currentWatchDrama(), ep = currentWatchEpisode();
  if (!d) { $('#watch-title').textContent = '暂无内容'; $('#watch-tags').textContent = ''; $('#watch-desc').textContent = '当前片源没有可推荐的内容。'; return; }
  $('#watch-title').textContent = d.title;
  $('#watch-tags').textContent = `${d.tags.join(' · ')} · ${d.category} · 全${d.episodeCount}集`;
  $('#watch-desc').textContent = d.description;
  $('#watch-fav').classList.toggle('is-on', state.favs.includes(d.id));
  $('#watch-fav').querySelector('span').textContent = state.favs.includes(d.id) ? '★' : '♡';
  void ep;
}
function drawWatch(ts = performance.now()) {
  const stream = state.watchBundle && pickPlayableStream(state.watchBundle);
  if (!stream || !stream.timeline) return;
  const at = frameAt(stream.timeline, state.watchMs); if (!at) return;
  const canvas = $('#watch-canvas'), ctx = canvas.getContext('2d');
  drawFrame(ctx, at.frame, canvas.width, canvas.height, { theme:'dark', showSubtitle:true, fade:Math.max(.2, Math.min(1, at.localMs/180, (at.frame.durationMs-at.localMs)/180)) });
  $('#watch-progress-bar').style.width = `${(state.watchMs / ep.durationMs) * 100}%`;
  void ts;
}
function stepWatch(dir) {
  const pool = watchPool();
  if (!pool.length) return;
  state.watchIndex = (state.watchIndex + dir + pool.length) % pool.length;
  state.watchEpisodeIndex = 0; state.watchMs = 0;
  loadWatchBundle().then(() => drawWatch());
}

/* ── 追剧 / 我的 ── */
/** 按 id 补齐剧集元数据：重启后收藏/历史里的剧可能还没加载过。 */
async function hydrateKnown(ids) {
  const missing = [...new Set(ids)].filter((id) => id && !state.known.has(id));
  for (const id of missing) {
    try {
      const detail = await state.repos.catalog.seriesDetail(id);
      remember([detail.drama]); remember(detail.related);
      await ensureEpisodes(detail.drama);
    } catch { /* 单个补齐失败不影响其它条目，渲染时会跳过 */ }
  }
}
async function renderFollowing() {
  const token = nextToken();
  $$('#following-tabs button').forEach((b) => b.classList.toggle('is-active', b.dataset.follow === state.followingTab));
  const box = $('#following-content');
  const ids = state.followingTab === 'favorites' ? state.favs : state.history.map((h) => h.id);
  try { await hydrateKnown(ids); } catch (err) { reportError(err); }
  if (!tokenAlive(token)) return;
  if (state.followingTab === 'favorites') {
    const list = state.favs.map((id) => findDrama(id)).filter(Boolean);
    setHtml(box, list.length ? `<div class="poster-grid">${gridHtml(list)}</div>` : emptyState('★','还没有收藏','在详情页点收藏，好剧就会出现在这里'));
    bindCards(box); return;
  }
  const rows = state.history.map((h) => {
    const d = findDrama(h.id); if (!d) return null;
    const ep = episodesOf(d).find((e) => e.id === h.episodeId); if (!ep) return null;
    const pct = episodeProgress(ep, h.ms);
    if (state.followingTab === 'continue' && !(pct > 0 && pct < 100)) return null;
    return { h, d, ep, pct };
  }).filter(Boolean);
  if (!rows.length) { setHtml(box, emptyState('◷', state.followingTab === 'continue' ? '还没有正在追的剧' : '暂无观看历史', '点开一集短剧，播放进度会自动保存到这里')); return; }
  setHtml(box, `<div class="continue-grid">${rows.map(({ h, d, ep, pct }) =>
    `<button class="continue-card" data-resume="${esc(h.id)}" data-episode="${esc(h.episodeId)}" type="button"><div class="continue-cover" ${styleAttr(coverVars(d))}><span class="poster-mark">${esc(d.title.slice(0,1))}</span></div><div class="continue-body"><b>${esc(d.title)}</b><span>${esc(ep.title)} · 看到 ${pct}%</span><div class="continue-bar"><i ${styleAttr(`width:${pct}%`)}></i></div></div></button>`
  ).join('')}</div>`);
  box.querySelectorAll('[data-resume]').forEach((b) => b.addEventListener('click', () => {
    const d = findDrama(b.dataset.resume); if (!d) { toast('这条记录已失效，请重新导入文件。', true); return; }
    openPlayer(d.id, b.dataset.episode, { resume:true });
  }));
}
function renderProfile() {
  $('#profile-name').textContent = state.profile.nickname;
  $('#profile-id').textContent = `ID: ${state.profile.userId}`;
  $('#profile-avatar').textContent = state.profile.nickname.slice(0,1).toUpperCase();
  $('#stat-continue').textContent = String(state.history.length);
  $('#stat-favorites').textContent = String(state.favs.length);
  $('#stat-history').textContent = String(state.history.length);
}

/* ── 详情 ── */
async function showDetail(id) { const d = findDrama(id); if (!d) return; state.detailId = id; state.detailTab = 'episodes'; state.detailExpanded = false; state.selectedEpisode = 1; await navigate('detail'); }
async function renderDetail() {
  const box = $('#detail-content'); if (!box || !state.detailId) return;
  const token = nextToken();
  let d = findDrama(state.detailId);
  try {
    const detail = await state.repos.catalog.seriesDetail(state.detailId);
    remember([detail.drama]); remember(detail.related);
    d = detail.drama;
    state.detailData = detail;
    const eps = await ensureEpisodes(d);
    if (!tokenAlive(token)) return;
    state.detailEpisodes = eps;
  } catch (err) { reportError(err); if (!d) return; state.detailEpisodes = episodesOf(d); }
  if (!d) return;
  const fav = state.favs.includes(d.id);
  const hist = state.history.find((h) => h.id === d.id);
  const episodes = state.detailEpisodes || episodesOf(d);
  const visible = state.detailExpanded ? episodes.length : Math.min(20, episodes.length);
  const related = (state.detailData && state.detailData.related) || [];
  setHtml(box, `<div class="detail-inner" ${styleAttr(`--detail-glow:${d.cover.glow}33`)}>
    <div class="detail-topbar"><button id="detail-back" class="round-icon" type="button">←</button><div><button id="detail-fav" class="round-icon${fav ? ' is-fav' : ''}" type="button">${fav ? '★' : '☆'}</button><button id="detail-share" class="round-icon" type="button">↗</button></div></div>
    <div class="detail-head"><div class="detail-cover" ${styleAttr(coverVars(d))}><span class="poster-light"></span><span class="poster-orb"></span><span class="poster-mark">${esc(d.title.slice(0,1))}</span></div>
      <div class="detail-info"><h1>${esc(d.title)}</h1><div class="detail-tags">${esc(d.tags.join(' · '))}</div><div class="detail-rating"><b>${d.rating ? d.rating.toFixed(1)+'分' : ''}</b><span>${esc(d.viewers)}在追</span></div><div class="detail-meta">${esc(d.category)} · 全${d.episodeCount}集 · ${esc(d.kind)}</div></div>
    </div>
    <p class="detail-desc">${esc(d.description)}</p>
    <div class="detail-tabs"><button class="${state.detailTab==='episodes'?'is-active':''}" data-dtab="episodes" type="button">选集</button><button class="${state.detailTab==='detail'?'is-active':''}" data-dtab="detail" type="button">详情</button></div>
    ${state.detailTab === 'episodes' ? `<div class="episode-grid">${episodes.slice(0,visible).map((e,i)=>`<button class="episode-chip ${state.selectedEpisode===i+1?'is-active':''}" data-ep="${e.id}" type="button">${i+1}</button>`).join('')}</div>${episodes.length>visible?`<button id="expand-episodes" class="expand-episodes" type="button">展开全部 ${episodes.length} 集</button>`:''}<button id="detail-play" class="detail-play" type="button">▶ ${hist ? '继续观看' : '立即播放'} · 第 ${state.selectedEpisode} 集</button>` : `<div class="modal-note is-dark-panel">${esc(d.description)}<br><br>类型：${esc(d.kind)} · 分类：${esc(d.category)} · 集数：${d.episodeCount}<br>标签：${esc(d.tags.join(' / '))}</div>`}
    ${related.length ? `<div class="detail-related"><div class="section-head"><h2>相关推荐</h2></div><div class="poster-grid">${related.map(posterHtml).join('')}</div></div>` : ''}
  </div>`);
  $('#detail-back').addEventListener('click', () => navigate('home'));
  $('#detail-fav').addEventListener('click', () => { toggleFav(d.id); renderDetail(); });
  $('#detail-share').addEventListener('click', () => shareDrama(d));
  box.querySelectorAll('[data-dtab]').forEach((b) => b.addEventListener('click', () => { state.detailTab = b.dataset.dtab; renderDetail(); }));
  box.querySelectorAll('[data-ep]').forEach((b) => b.addEventListener('click', () => { state.selectedEpisode = episodes.findIndex((e) => e.id === b.dataset.ep) + 1; renderDetail(); }));
  $('#expand-episodes')?.addEventListener('click', () => { state.detailExpanded = true; renderDetail(); });
  $('#detail-play')?.addEventListener('click', () => openPlayer(d.id, episodes[state.selectedEpisode-1].id, { resume:!!hist }));
  bindCards(box);
}
function toggleFav(id) { state.favs = state.favs.includes(id) ? state.favs.filter((x) => x !== id) : [...state.favs, id]; save(LS.favs, state.favs); toast(state.favs.includes(id) ? '已收藏' : '已取消收藏'); scheduleSync(); }

/* ── 搜索 / 榜单 ── */
async function openSearch() { state.query = ''; state.committed = ''; $('#search-input').value = ''; await navigate('search'); setTimeout(() => $('#search-input').focus(), 50); }
async function renderSearch() {
  const box = $('#search-content');
  const token = nextToken();
  try {
    if (!state.committed) {
      const home = await state.repos.catalog.searchHome();
      if (!tokenAlive(token)) return;
      state.searchHomeData = home;
    } else {
      const page = await state.repos.catalog.searchPage(state.committed, { cursor: '' });
      if (!tokenAlive(token)) return;
      remember(page.items);
      state.searchItems = page.items;
    }
  } catch (err) { reportError(err); return; }
  if (!state.committed) {
    const home = state.searchHomeData || { guesses: [], hotBoard: [] };
    setHtml(box, `<div class="search-block"><h3>猜你想搜</h3><div class="hot-list">${home.guesses.map((c)=>`<button class="hot-chip" data-q="${esc(c.text)}" type="button">${esc(c.text)}</button>`).join('')}</div></div><div class="search-block"><h3>热搜榜</h3><div class="hot-list">${home.hotBoard.map((c)=>`<button class="hot-chip" data-q="${esc(c.text)}" type="button">${esc(c.text)}${c.score?`<i>${esc(c.score)}</i>`:''}</button>`).join('')}</div></div>`);
  } else {
    const list = state.searchItems;
    setHtml(box, `<div class="section-head"><h2>“${esc(state.committed)}” 的搜索结果</h2><span class="muted">${list.length} 部</span></div><div class="poster-grid">${gridHtml(list)}</div>`);
    bindCards(box);
  }
  box.querySelectorAll('[data-q]').forEach((b) => b.addEventListener('click', () => { $('#search-input').value = b.dataset.q; submitSearch(); }));
}
async function submitSearch() { const q = $('#search-input').value.trim(); if (!q) return; state.query = q; state.committed = q; await renderSearch(); }
async function renderRank() {
  const token = nextToken();
  try {
    const page = await state.repos.rank.rankPage({ boardId: state.rankMode });
    if (!tokenAlive(token)) return;
    state.rankData = page;
    remember(page.entries.map((e) => e.drama).filter(Boolean));
  } catch (err) { reportError(err); return; }
  $$('#rank-tabs button').forEach((b) => b.classList.toggle('is-active', b.dataset.rank === state.rankMode));
  const list = (state.rankData ? state.rankData.entries : []).filter((e) => e.drama);
  setHtml($('#rank-list'), list.map((e,i)=>`<button class="rank-row" data-open="${esc(e.drama.id)}" type="button"><span class="rank-no">${e.rank || i+1}</span><span class="rank-thumb" ${styleAttr(coverVars(e.drama))}><span class="poster-mark">${esc(e.drama.title.slice(0,1))}</span></span><span class="rank-info"><b>${esc(e.drama.title)}</b><span>${esc(e.drama.category)} · ${esc(e.drama.tags.join(' / '))}</span></span><span class="rank-score">${e.drama.rating.toFixed(1)}</span></button>`).join(''));
  bindCards($('#rank-list'));
}

/* ── 播放器 ── */
function playerSummary() { const p=state.player; return p ? { id:p.drama.id, episodeId:p.ep.id, ms:Math.round(p.ms), durationMs:p.ep.durationMs, playing:p.playing, speed:p.speed, source:p.source, danmuOn:p.danmuOn, subtitleOn:p.subtitleOn, locked:p.locked, mini:p.mini, frameIndex:p.frameIndex, volume:state.settings.volume, muted:state.settings.muted, definition:p.stream ? p.stream.definition : '', streams:p.bundle ? p.bundle.streams.length : 0 } : null; }
/** 顶部副标题：第 N 集 · 清晰度。 */
function playerSubtitleText(p) { return `第 ${p.ep.number || 1} 集 · ${p.stream ? streamLabel(p.stream) : '标清'}`; }
/** 当前 bundle 里可选的清晰度（按流出现顺序去重）。 */
function availableDefinitions(bundle) { return [...new Set((bundle && bundle.streams || []).map((s) => s.definition))]; }
async function openPlayer(catalogId, episodeId, opts = {}) {
  const drama = findDrama(catalogId);
  if (!drama) { toast('没有找到这个剧集。', true); return; }
  let episodes;
  try { episodes = await ensureEpisodes(drama); } catch (err) { reportError(err); return; }
  const ep = episodes.find((e)=>e.id===episodeId) || episodes[0];
  if (!ep) { toast('这个剧集暂时没有可播放的分集。', true); return; }
  if (state.player) saveHistory();
  closePlayer(false);
  // 播放解析：失败必须说人话，不能黑屏
  let bundle;
  try { bundle = await resolveBundle(drama, ep); } catch (err) { toast(describePlaybackFailure(err, null), true); return; }
  const stream = pickPlayableStream(bundle, { definition: opts.definition || null });
  if (!stream) { toast(describePlaybackFailure(null, bundle), true); return; }
  const hist = state.history.find((h)=>h.id===drama.id && h.episodeId===ep.id);
  const startMs = opts.resume && hist ? Math.min(hist.ms, ep.durationMs || hist.ms) : 0;
  const p = { drama, ep, bundle, stream, ms:startMs, playing:true, speed:1, source:stream.source, danmuOn:state.settings.danmuOn!==false, subtitleOn:true, locked:false, mini:false, frameIndex:0, raf:0, lastTs:0, lastSave:0, fastForward:false, sleepTimer:0, sleepMode:null, videoUrl:stream.url||null, danmu:[], lastDanmuRender:0 };
  state.player = p;
  $('#player').classList.remove('is-hidden'); $('#player').setAttribute('aria-hidden','false');
  // 手势提示只在新开剧时亮 4 秒，之后淡出，避免长期压在 Canvas 字幕条上
  const hint=$('#player-hint');
  if (hint) { hint.classList.remove('is-gone'); clearTimeout(state.hintTimer); state.hintTimer=setTimeout(()=>hint.classList.add('is-gone'),4000); }
  $('#player-title').textContent = drama.title; $('#player-subtitle').textContent = playerSubtitleText(p);
  $('#episode-panel').classList.add('is-hidden'); $('#danmu-panel').classList.add('is-hidden');
  renderEpisodePanel(); syncDanmuPanel(); updatePlayerChrome();
  p.danmu = await loadDanmu(drama, ep);
  if (state.player !== p) return; // 等弹幕期间用户已经切走，别把旧弹幕画到新剧上
  renderDanmu();
  const canvas=$('#frame-canvas'), video=$('#local-video');
  if (p.source === 'video') {
    canvas.classList.add('is-hidden'); video.classList.remove('is-hidden');
    if (!p.videoUrl) { toast('这个视频地址已失效，请重新导入文件或换一集。', true); closePlayer(); return; }
    video.src=p.videoUrl; video.currentTime=startMs/1000; video.playbackRate=p.speed;
    applyVolumeToVideo();
    try { await video.play(); } catch { p.playing=false; }
  } else { video.classList.add('is-hidden'); canvas.classList.remove('is-hidden'); video.pause(); }
  p.lastTs=0; p.raf=requestAnimationFrame(tick); saveHistory(); wakeControls();
}
function closePlayer(persist = true) {
  const p=state.player; if (!p) return;
  if (persist) saveHistory();
  cancelAnimationFrame(p.raf); clearTimeout(p.sleepTimer); clearTimeout(state.hintTimer);
  const video=$('#local-video'); if (video) { video.pause(); video.removeAttribute('src'); video.load(); }
  state.player=null;
  $('#player')?.classList.add('is-hidden'); $('#player')?.classList.remove('is-mini','is-fullscreen','is-locked','is-idle'); $('#player')?.setAttribute('aria-hidden','true');
  $('#episode-panel')?.classList.add('is-hidden');
  if (state.view==='watch') startWatch();
}
function tick(ts) {
  const p=state.player; if (!p || !p.playing) return;
  if (!p.lastTs) p.lastTs=ts;
  const delta=Math.min(120,ts-p.lastTs); p.lastTs=ts;
  if (p.source==='video') { const v=$('#local-video'); p.ms=(v.currentTime||0)*1000; if (v.ended) { onEpisodeEnd(); return; } }
  else { p.ms += effectiveMs(delta,p.speed*(p.fastForward?1.5:1)); if (p.ms>=p.ep.durationMs) { p.ms=p.ep.durationMs; onEpisodeEnd(); return; } }
  renderPlayerFrame(ts);
  if (ts-p.lastSave>1000) { saveHistory(); p.lastSave=ts; }
  p.raf=requestAnimationFrame(tick);
}
function renderPlayerFrame(ts=performance.now()) {
  const p=state.player; if (!p) return;
  if (p.source==='frame') {
    const stream=p.stream; if (!stream || !stream.timeline) return;
    const at=frameAt(stream.timeline,p.ms); if (!at) return; p.frameIndex=at.frameIndex;
    // 画布分辨率跟随所选清晰度（真实片源同理：换档就是换流）
    const canvas=$('#frame-canvas'), w=stream.width||1280, h=stream.height||720;
    if (canvas.width!==w||canvas.height!==h) { canvas.width=w; canvas.height=h; }
    const fade=Math.min(1,at.localMs/180,(at.frame.durationMs-at.localMs)/180);
    drawFrame(canvas.getContext('2d'),at.frame,w,h,{theme:'dark',showSubtitle:p.subtitleOn,fade:Math.max(.15,fade)});
  }
  const dur=Math.max(1,p.ep.durationMs||0);
  $('#player-time').textContent=formatTime(p.ms); $('#player-duration').textContent=formatTime(dur); $('#player-progress').value=String(Math.round((p.ms/dur)*1000)); $('#player-play').textContent=p.playing?'❚❚':'▶';
  if (ts-p.lastDanmuRender>80) { renderDanmu(); p.lastDanmuRender=ts; }
}

/** 音量只对真实音轨有意义；演示内容是程序化分镜，没有声音。 */
function hasAudioTrack() { const p=state.player; return Boolean(p && p.source==='video'); }
function applyVolumeToVideo() { const v=$('#local-video'); if (!v) return; v.volume=state.settings.volume; v.muted=state.settings.muted; }
function setVolume(value) {
  state.settings.volume=clampNum(value,0,1,state.settings.volume);
  if (state.settings.volume>0 && state.settings.muted) state.settings.muted=false;
  save(LS.settings,state.settings); applyVolumeToVideo(); updatePlayerChrome();
}
function setMuted(on) { state.settings.muted=!!on; save(LS.settings,state.settings); applyVolumeToVideo(); updatePlayerChrome(); }
function cycleSpeed() { const p=state.player; if (!p) return; const i=SPEED_STEPS.indexOf(p.speed); setSpeed(SPEED_STEPS[(i+1)%SPEED_STEPS.length]); }
function setDanmuOn(on) { const p=state.player; if (!p) return; p.danmuOn=!!on; state.settings.danmuOn=p.danmuOn; save(LS.settings,state.settings); syncDanmuPanel(); updatePlayerChrome(); renderDanmu(); }
/**
 * 清晰度切换：只在当前 bundle 真实提供的档位里循环。
 * 只有一个档位时明确告诉用户，不做「点了变一下但画面没变」的假切换。
 */
function cycleQuality() {
  const p=state.player; if (!p) return;
  const defs=availableDefinitions(p.bundle);
  if (defs.length<=1) { toast(`当前片源只提供「${defs[0]||'标清'}」一个清晰度。`); return; }
  const i=defs.indexOf(p.stream.definition);
  const next=defs[(i+1)%defs.length];
  const stream=pickPlayableStream(p.bundle,{definition:next});
  if (!stream) { toast(describePlaybackFailure(null,p.bundle),true); return; }
  p.stream=stream; p.source=stream.source; p.videoUrl=stream.url||null;
  if (stream.source==='video') {
    const v=$('#local-video'); if (v) { v.src=stream.url; v.currentTime=p.ms/1000; v.playbackRate=p.speed; applyVolumeToVideo(); if (p.playing) v.play().catch(()=>{}); }
  }
  updatePlayerChrome(); renderPlayerFrame();
}

/** 把设置面板的控件同步到当前偏好（换剧 / 切集 / 打开面板时都要对齐）。 */
function syncDanmuPanel() {
  const s=state.settings, p=state.player;
  const on=$('#danmu-on'), size=$('#danmu-size'), travel=$('#danmu-travel'), opacity=$('#danmu-opacity');
  if (!on || !size || !travel || !opacity) return;
  on.checked = p ? p.danmuOn : s.danmuOn;
  size.value=String(s.danmuSize); $('#danmu-size-val').textContent=String(s.danmuSize);
  travel.value=String(s.danmuTravelMs); $('#danmu-travel-val').textContent=`${(s.danmuTravelMs/1000).toFixed(1)} 秒`;
  opacity.value=String(Math.round(s.danmuOpacity*100)); $('#danmu-opacity-val').textContent=`${Math.round(s.danmuOpacity*100)}%`;
  $$('#danmu-area [data-area]').forEach((b)=>b.classList.toggle('is-active', b.dataset.area===s.danmuArea));
}

function updatePlayerChrome() {
  const p=state.player; if (!p) return;
  const s=state.settings;
  $('#player').classList.toggle('is-locked',p.locked); $('#player').classList.toggle('is-mini',p.mini);
  $('#player-lock-overlay').classList.toggle('is-hidden',!p.locked);
  $('#player-lock').textContent = p.locked ? '🔒' : '🔓';
  $('#player-danmu-quick').classList.toggle('is-on',p.danmuOn);
  $('#player-danmu').classList.toggle('is-on',p.danmuOn);
  $('#player-danmu-label').textContent = p.danmuOn ? '弹幕开' : '弹幕关';
  $('#player-subtitle').classList.toggle('is-on',p.subtitleOn);
  $('#player-speed').textContent=`${p.speed}×`;
  $('#player-quality').textContent = p.stream ? p.stream.definition : '标清';
  $('#player-subtitle').textContent = playerSubtitleText(p);
  const faved = state.favs.includes(p.drama.id);
  $('#player-fav').classList.toggle('is-on', faved);
  $('#player-fav-ico').textContent = faved ? '★' : '☆';
  $('#player-fav-label').textContent = faved ? '已收藏' : '收藏';
  // 音量：没有音轨时禁用并说明，避免做出一个点了没反应的假滑块。
  const audio = hasAudioTrack();
  const vol=$('#player-volume'), mute=$('#player-mute'), note=$('#player-volume-note');
  vol.disabled = !audio; mute.disabled = !audio;
  vol.value = String(Math.round(s.volume*100));
  mute.textContent = (s.muted || s.volume===0) ? '🔇' : '🔊';
  mute.classList.toggle('is-on', s.muted || s.volume===0);
  note.textContent = audio ? '' : '演示内容无音轨';
  // 禁用态的控件点击不会有任何反馈，所以把原因写进 title，鼠标悬停即可看到
  const why = audio ? '' : '演示内容没有音轨，导入本地视频后即可调节音量';
  vol.title = why || '音量'; mute.title = why || '静音';
}
function setPlaying(on) { const p=state.player; if (!p) return; p.playing=!!on; p.lastTs=0; if (p.source==='video') { const v=$('#local-video'); if (p.playing) v.play().catch(()=>{}); else v.pause(); } if (p.playing) p.raf=requestAnimationFrame(tick); else cancelAnimationFrame(p.raf); renderPlayerFrame(); wakeControls(); }
function seekTo(ms) { const p=state.player; if (!p) return; p.ms=clamp(Number(ms)||0,0,p.ep.durationMs||0); if (p.source==='video') { const v=$('#local-video'); if (v.readyState>0) v.currentTime=p.ms/1000; } renderPlayerFrame(); saveHistory(); }
function setSpeed(speed) { const p=state.player; if (!p) return; p.speed=clamp(Number(speed)||1,.25,4); if (p.source==='video') $('#local-video').playbackRate=p.speed*(p.fastForward?1.5:1); updatePlayerChrome(); }
function switchEpisode(dir) { const p=state.player; if (!p) return; const list=episodesOf(p.drama), i=list.findIndex((e)=>e.id===p.ep.id), next=list[clamp(i+dir,0,list.length-1)]; if (next && next.id!==p.ep.id) openPlayer(p.drama.id,next.id); }
function onEpisodeEnd() { const p=state.player; if (!p) return; if (p.sleepMode==='episode') { setPlaying(false); clearTimeout(p.sleepTimer); p.sleepTimer=0; toast('播完本集，已自动暂停。'); return; } const list=episodesOf(p.drama), i=list.findIndex((e)=>e.id===p.ep.id), next=list[i+1]; if (next && !isLocalDrama(p.drama)) openPlayer(p.drama.id,next.id); else { setPlaying(false); toast('本剧已全部看完。'); } }
function saveHistory() { const p=state.player; if (!p) return; const item={id:p.drama.id,episodeId:p.ep.id,ms:Math.round(p.ms),at:Date.now(),durationMs:p.ep.durationMs||0}; state.history=[item,...state.history.filter((h)=>!(h.id===item.id&&h.episodeId===item.episodeId))].slice(0,60); save(LS.history,state.history); scheduleSync(); }
function renderEpisodePanel() { const p=state.player; if (!p) return; const panel=$('#episode-panel'); const list=episodesOf(p.drama); panel.innerHTML=`<div class="episode-panel-head"><b>选集</b><button id="episode-close" class="glass-btn" type="button">✕</button></div>${list.map((e)=>`<button class="episode-panel-item ${e.id===p.ep.id?'is-active':''}" data-ep="${esc(e.id)}" type="button">${esc(e.title)}<span>第 ${e.number||e.index+1} 集 · ${formatTime(e.durationMs)}</span></button>`).join('')}`; $('#episode-close').addEventListener('click',()=>panel.classList.add('is-hidden')); panel.querySelectorAll('[data-ep]').forEach((b)=>b.addEventListener('click',()=>{ panel.classList.add('is-hidden'); if (b.dataset.ep!==p.ep.id) openPlayer(p.drama.id,b.dataset.ep); })); }
function setLocked(on) { const p=state.player; if (!p) return; p.locked=!!on; updatePlayerChrome(); }
function setMini(on) { const p=state.player; if (!p) return; p.mini=!!on; $('#player').classList.toggle('is-mini',p.mini); if (p.mini) toast('已进入迷你小窗，点右上角「小窗」还原。'); }
async function toggleFullscreen() { const el=$('#player'); try { if (!document.fullscreenElement) await el.requestFullscreen(); else await document.exitFullscreen(); } catch { toast('当前环境不支持全屏。',true); } }
function wakeControls() { const p=state.player; if (!p||p.locked) return; $('#player').classList.remove('is-idle'); clearTimeout(state.idleTimer); state.idleTimer=setTimeout(()=>{ if (state.player&&state.player.playing) $('#player').classList.add('is-idle'); },3000); }

/* ── 弹幕 ── */
/** 弹幕由仓库层提供（真实片源从弹幕接口取；演示数据本地生成）。失败返回空数组，不影响播放。 */
async function loadDanmu(drama, ep) {
  const key=`${drama.id}/${ep.id}`;
  let cues = state.danmuPool.get(key);
  if (!cues) {
    try { cues = await state.repos.playback.danmaku(drama.id, ep.id); } catch { cues = []; }
    state.danmuPool.set(key, cues);
  }
  const s=state.settings;
  return cues.map((c,i)=>({ id:`${key}-${i}`, text:c.text, atMs:c.offsetMs, mode:s.danmuArea, size:s.danmuSize }));
}

/**
 * 弹幕绘制。位置一律走 CSSOM（el.style.x = …）而不是 innerHTML 里的 style 属性：
 * 页面 CSP 是 style-src 'self'，内联 style 属性会被拦截，CSSOM 不受限制。
 */
function renderDanmu() {
  const p=state.player, layer=$('#danmu-layer');
  if (!p || !layer) return;
  if (!p.danmuOn) { layer.textContent=''; return; }
  const s=state.settings;
  const rect=layer.getBoundingClientRect();
  const width=rect.width||960, height=rect.height||240;
  // 滚动时长（毫秒）换算成每秒像素：越短的时长越快。
  const speed=Math.round(width/(s.danmuTravelMs/1000));
  const list=p.danmu.map((d)=>({ ...d, mode:s.danmuArea, size:s.danmuSize }));
  const items=danmuLayout(list,width,p.ms,{ speed, lanes:Math.max(3,Math.min(8,Math.floor(height/(s.danmuSize*1.9)))), fontSize:s.danmuSize, height });
  const frag=document.createDocumentFragment();
  for (const d of items) {
    const el=document.createElement('span');
    el.className='danmu-item';
    el.textContent=d.text;
    el.style.left=`${d.x}px`;
    el.style.top=`${d.y}px`;
    el.style.fontSize=`${d.size}px`;
    el.style.opacity=String(Math.max(0,Math.min(1,d.alpha*s.danmuOpacity)));
    frag.appendChild(el);
  }
  layer.textContent='';
  layer.appendChild(frag);
}
function sendDanmu(text) { const p=state.player,t=String(text||'').trim(); if (!p||!t) return; p.danmu.push({id:`u-${Date.now()}`,text:t.slice(0,60),atMs:p.ms,mode:state.settings.danmuArea,size:state.settings.danmuSize}); renderDanmu(); toast('弹幕已发送'); }

/* ── 手势 / 键盘 ── */
function bindGestures() {
  const stage=$('#player-stage'); let start=null,longPress=0,didLong=false,moved=false;
  stage.addEventListener('pointerdown',(e)=>{ if (e.target.closest('button,input,select,.player-controls,.episode-panel')) return; start={x:e.clientX,y:e.clientY}; moved=false; didLong=false; longPress=setTimeout(()=>{ const p=state.player; if (p&&start) { didLong=true; p.fastForward=true; if (p.source==='video') $('#local-video').playbackRate=p.speed*1.5; toast('1.5× 加速中'); } },500); });
  stage.addEventListener('pointermove',(e)=>{ if (!start) return; if (Math.abs(e.clientX-start.x)>12||Math.abs(e.clientY-start.y)>12) { moved=true; clearTimeout(longPress); } });
  stage.addEventListener('pointerup',(e)=>{ clearTimeout(longPress); const p=state.player; if (p&&p.fastForward) { p.fastForward=false; if (p.source==='video') $('#local-video').playbackRate=p.speed; } if (start&&moved&&p) { const dx=e.clientX-start.x,dy=e.clientY-start.y; if (Math.abs(dx)>60&&Math.abs(dx)>Math.abs(dy)) seekTo(p.ms+(dx<0?5000:-5000)); else if (Math.abs(dy)>90&&Math.abs(dy)>Math.abs(dx)*1.5) switchEpisode(dy<0?1:-1); } start=null; });
  stage.addEventListener('pointercancel',()=>{ clearTimeout(longPress); start=null; if (state.player) state.player.fastForward=false; });
  stage.addEventListener('click',(e)=>{ if (e.target.closest('button,input,select,.player-controls,.episode-panel')) return; if (!moved&&!didLong&&state.player) setPlaying(!state.player.playing); moved=false; didLong=false; });
  stage.addEventListener('dblclick',(e)=>{ if (!e.target.closest('button,input,select')) toggleFullscreen(); });
  stage.addEventListener('mousemove',wakeControls);
  const watch=$('#watch-stage'); let wy=null;
  watch.addEventListener('pointerdown',(e)=>{ wy=e.clientY; });
  watch.addEventListener('pointerup',(e)=>{ if (wy!=null&&Math.abs(e.clientY-wy)>70) stepWatch(e.clientY<wy?1:-1); wy=null; });
  watch.addEventListener('click',(e)=>{ if (e.target.closest('button')) return; state.watchPlaying=!state.watchPlaying; });
  watch.addEventListener('wheel',(e)=>{ e.preventDefault(); if (Math.abs(e.deltaY)>30) stepWatch(e.deltaY>0?1:-1); },{passive:false});
}
function bindKeyboard() {
  document.addEventListener('keydown',(e)=>{
    const p=state.player;
    if (e.key==='Escape'&&!p&&state.overlay) { navigate('home'); return; }
    if (!p) { if (state.view==='watch'&&(e.key==='ArrowDown'||e.key==='ArrowUp')) { e.preventDefault(); stepWatch(e.key==='ArrowDown'?1:-1); } return; }
    if (e.target.matches('input,textarea,select')) return;
    if (e.code==='Space') { e.preventDefault(); setPlaying(!p.playing); }
    else if (e.code==='ArrowLeft') { e.preventDefault(); seekTo(p.ms-5000); }
    else if (e.code==='ArrowRight') { e.preventDefault(); seekTo(p.ms+5000); }
    else if (e.code==='ArrowUp') { e.preventDefault(); switchEpisode(-1); }
    else if (e.code==='ArrowDown') { e.preventDefault(); switchEpisode(1); }
    else if (e.code==='KeyF') toggleFullscreen();
    else if (e.code==='KeyM') { p.subtitleOn=!p.subtitleOn; updatePlayerChrome(); renderPlayerFrame(); }
    else if (e.code==='Escape') { if (p.mini) setMini(false); else if (document.fullscreenElement) document.exitFullscreen().catch(()=>{}); else closePlayer(); }
  });
}

/* ── 分享 / 定时 / 弹窗 / 同步 / 更新 ── */
async function shareDrama(d) { const text=`《${d.title}》· ${d.category}\n${d.description}\n—— 来自 ApexDrama / 星漫剧场 v${VERSION}`; try { if (navigator.share) { await navigator.share({title:d.title,text}); return; } } catch {} try { await navigator.clipboard.writeText(text); toast('分享文本已复制'); } catch { toast(text); } }
function setSleepTimer(minutes,mode=null) { const p=state.player; if (!p) return; clearTimeout(p.sleepTimer); p.sleepTimer=0; p.sleepMode=mode; if (mode==='episode') { toast('将在本集播完后暂停'); return; } const m=Number(minutes)||0; if (m<=0) { toast('已取消定时关闭'); return; } p.sleepTimer=setTimeout(()=>{ setPlaying(false); toast(`${m} 分钟已到，已暂停播放。`); },m*60000); toast(`将在 ${m} 分钟后暂停`); }
function openModal(title,html) { $('#modal-title').textContent=title; setHtml($('#modal-body'),html); $('#modal').classList.remove('is-hidden'); $('#modal').setAttribute('aria-hidden','false'); }
function closeModal() { $('#modal').classList.add('is-hidden'); $('#modal').setAttribute('aria-hidden','true'); }
function showTimer() { openModal('定时关闭',`<p>到点后自动暂停，不会关闭整个应用。</p><div class="modal-actions">${[15,30,60].map((m)=>`<button class="primary-btn" data-timer="${m}" type="button">${m} 分钟</button>`).join('')}<button class="primary-btn" data-timer="episode" type="button">播完本集</button><button class="round-icon" data-timer="0" type="button">取消</button></div>`); $$('#modal-body [data-timer]').forEach((b)=>b.addEventListener('click',()=>{ const v=b.dataset.timer; setSleepTimer(v==='episode'?0:Number(v),v==='episode'?'episode':null); closeModal(); })); }
function showAbout() { openModal('关于 ApexDrama',`<p><b>ApexDrama / 星漫剧场 v${VERSION}</b></p><div class="modal-note">页面结构、主题色、导航与交互对照 open-apex-drama 源码复刻。上游为 GNU AGPL-3.0 项目；本工程保留相同开源协议与致谢。内置剧名字段来自上游 mock 演示数据，分镜为本地生成，不连接第三方短剧平台，不提供真实剧集视频。可导入本地视频播放。<br><br>内容来自可替换的片源（Catalog / Rank / Playback 三个仓库契约），在「我的 → 数据源」里切换；真实片源失败会自动降级到演示数据并说明原因。</div><div class="modal-actions"><button id="about-ok" class="primary-btn" type="button">知道了</button></div>`); $('#about-ok').addEventListener('click',closeModal); }
function showSync() { const c=state.settings.webdav; openModal('WebDAV 同步',`<p>同步追剧、观看历史与主题设置。连接信息仅保存在本机，请求由主进程受控发出。</p><div class="modal-form"><label>WebDAV 地址<input id="sync-url" type="url" placeholder="https://example.com/webdav" value="${esc(c.url)}" /></label><label>账号<input id="sync-user" autocomplete="username" value="${esc(c.username)}" /></label><label>密码<input id="sync-pass" type="password" autocomplete="current-password" value="${esc(c.password)}" /></label><label class="modal-check"><input id="sync-auto" type="checkbox" ${state.settings.autoSync?'checked':''} /> 自动同步（防抖 3 秒 + 5 分钟冷却）</label></div><div class="modal-actions"><button id="sync-test" class="primary-btn" type="button">测试连接</button><button id="sync-upload" class="primary-btn" type="button">上传本机数据</button><button id="sync-download" class="primary-btn" type="button">下载并合并</button></div><p id="sync-status" class="modal-note">尚未连接</p>`); const read=()=>{ state.settings.webdav={url:$('#sync-url').value.trim(),username:$('#sync-user').value,password:$('#sync-pass').value}; state.settings.autoSync=$('#sync-auto').checked; save(LS.settings,state.settings); }; $('#sync-test').addEventListener('click',async()=>{ read(); const s=$('#sync-status'); s.textContent='正在测试…'; const r=await callSync({action:'webdav',op:'test',config:state.settings.webdav}); s.textContent=r&&r.ok?`连接成功 · HTTP ${r.status}`:`连接失败：${r&&r.error?r.error:'未知错误'}`; }); $('#sync-upload').addEventListener('click',async()=>{ read(); const s=$('#sync-status'); s.textContent='正在上传…'; const r=await callSync({action:'webdav',op:'put',config:state.settings.webdav,data:syncPayload()}); s.textContent=r&&r.ok?'上传成功':`上传失败：${r&&r.error?r.error:'未知错误'}`; if(r&&r.ok)state.lastSyncAt=Date.now(); }); $('#sync-download').addEventListener('click',async()=>{ read(); const s=$('#sync-status'); s.textContent='正在下载…'; const r=await callSync({action:'webdav',op:'get',config:state.settings.webdav}); if(r&&r.ok&&r.data){mergeSync(r.data);s.textContent='下载并合并成功';renderFollowing();}else s.textContent=`下载失败：${r&&r.error?r.error:'无数据'}`; }); }
async function callSync(payload) { if (!window.buddyAPI||typeof window.buddyAPI.dramaSync!=='function') return {ok:false,error:'同步服务未连接'}; try { const raw=await window.buddyAPI.dramaSync(payload); return raw&&raw.ok&&raw.data?raw.data:raw; } catch(e){ return {ok:false,error:e&&e.message?e.message:String(e)}; } }
function syncPayload(){return {version:VERSION,favs:state.favs,history:state.history,theme:state.theme,updatedAt:Date.now()};}
function mergeSync(data){if(!data||typeof data!=='object')return;if(Array.isArray(data.favs))state.favs=[...new Set([...state.favs,...data.favs.filter((x)=>typeof x==='string')])];if(Array.isArray(data.history)){const map=new Map(state.history.map((h)=>[`${h.id}/${h.episodeId}`,h]));data.history.forEach((h)=>{if(h&&typeof h.id==='string'&&typeof h.episodeId==='string'&&!map.has(`${h.id}/${h.episodeId}`))map.set(`${h.id}/${h.episodeId}`,h);});state.history=[...map.values()].sort((a,b)=>(b.at||0)-(a.at||0)).slice(0,60);}if(data.theme==='light'||data.theme==='dark')applyTheme(data.theme);save(LS.favs,state.favs);save(LS.history,state.history);}
function scheduleSync(){if(!state.settings.autoSync||!state.settings.webdav.url)return;clearTimeout(state.syncTimer);state.syncTimer=setTimeout(()=>{if(Date.now()-state.lastSyncAt<300000)return;callSync({action:'webdav',op:'put',config:state.settings.webdav,data:syncPayload()}).then((r)=>{if(r&&r.ok)state.lastSyncAt=Date.now();});},3000);}
function showUpdate(){openModal('检查更新',`<p>当前版本：<b>v${VERSION}</b></p><div class="modal-note"><b>v3.1.0 更新日志</b><br>· 对照上游复刻首页 / 分类 / 看剧 / 追剧 / 我的<br>· 深色详情与沉浸式播放器<br>· 倍速 / 长按加速 / 自动连播 / 续播 / 定时关闭<br>· 弹幕 / 控制层锁定 / 迷你小窗 / 手势 / 快捷键<br>· 追剧收藏 / 观看历史 / WebDAV 同步<br>· 深浅双主题 / 本地视频导入</div><div class="modal-actions"><button id="update-check" class="primary-btn" type="button">检查更新</button></div><p id="update-status">本地构建版本，可在下方填写更新清单地址。</p><div class="modal-form"><label>更新清单 URL（可选）<input id="update-url" type="url" placeholder="https://example.com/drama-update.json" /></label></div>`);$('#update-check').addEventListener('click',async()=>{const url=$('#update-url').value.trim(),status=$('#update-status');status.textContent='正在检查…';const r=await callSync({action:'update',url});if(r&&r.ok)status.textContent=r.latestVersion&&r.latestVersion!==VERSION?`发现新版本 v${r.latestVersion}：${r.notes||''}`:`当前已是最新版本 v${VERSION}。`;else status.textContent=`检查失败：${r&&r.error?r.error:'未配置更新清单'}`;});}
function editProfile(){openModal('编辑昵称',`<div class="modal-form"><label>昵称<input id="nickname-input" maxlength="16" value="${esc(state.profile.nickname)}" /></label></div><div class="modal-actions"><button id="save-profile" class="primary-btn" type="button">保存</button></div>`);$('#save-profile').addEventListener('click',()=>{const name=$('#nickname-input').value.trim();if(!name)return;state.profile.nickname=name;save(LS.profile,state.profile);renderProfile();closeModal();toast('昵称已保存');});}

/* ── 数据源 ── */
/** 重新按当前模式创建仓库并刷新当前页面。真实片源失败时自动退回演示数据并说明原因。 */
async function reloadSource() {
  state.repos = await createRepositories(state.sourceMode);
  state.known.clear(); state.episodesBySeries.clear(); state.danmuPool.clear();
  state.filterGroups = []; state.homeCursor = ''; state.homeHasMore = false;
  state.searchHomeData = null; state.rankData = null; state.detailData = null;
  syncSourceBanner();
  await navigate(state.view === 'detail' ? 'home' : state.view);
  return state.repos;
}
/** 数据源切换弹层：列出已登记的片源，切换后立即生效。 */
function showSource() {
  const options = listProviders();
  const status = state.repos ? state.repos.status : { isFallback:false, fallbackReason:'' };
  openModal('数据源', `<p>短剧内容来自可替换的片源。新增片源只需实现 <b>Catalog / Rank / Playback</b> 三个仓库契约，界面不用改。</p>
    <div class="modal-form">${options.map((o)=>`<label class="modal-check"><input type="radio" name="drama-source" value="${esc(o.id)}" ${o.id===state.sourceMode?'checked':''} /> ${esc(o.label)}</label>`).join('')}</div>
    <p id="source-status" class="modal-note">${status.isFallback ? `当前已降级：${esc(status.fallbackReason)}` : `当前片源：${esc(state.repos ? state.repos.label : '演示数据')}`}</p>
    <div class="modal-actions"><button id="source-apply" class="primary-btn" type="button">应用</button></div>`);
  $('#source-apply').addEventListener('click', async () => {
    const picked = document.querySelector('input[name="drama-source"]:checked');
    if (!picked) return;
    state.sourceMode = picked.value; save(LS.source, state.sourceMode);
    closeModal();
    await reloadSource();
    toast(state.repos.status.isFallback ? `已切换，但${state.repos.status.fallbackReason}` : `已切换到「${state.repos.label}」`, state.repos.status.isFallback);
  });
}

/* ── 本地视频 ── */
/**
 * 导入本地视频。本地文件不是「片源」（不参与首页/分类浏览），但播放走同一套
 * bundle 模型，所以这里把它归一化成 Drama + EpisodeInfo 写进缓存即可。
 */
async function importVideos(files){
  for (const file of Array.from(files||[])) {
    if (!file.type.startsWith('video/')) { toast(`已跳过非视频文件：${file.name}`, true); continue; }
    const id = `local-${hashString(file.name+file.size)}`;
    const url = URL.createObjectURL(file);
    const ep = createEpisodeInfo({ id:`${id}-ep`, seriesId:id, index:0, number:1, title:'正片', durationMs:0, playable:true });
    const d = createDrama({
      id, title:file.name.replace(/\.[^.]+$/,''), kind:'本地', category:'本地', tags:['本地视频'],
      description:`用户导入的本地视频：${file.name}`, coverColors:['#1b2238','#4b5a8a','#a8c7ff'], episodeCount:1
    });
    state.localVideos.set(ep.id, { url, fileName:file.name, width:0, height:0 });
    state.episodesBySeries.set(id, [ep]);
    state.localDramas = [d, ...state.localDramas.filter((x)=>x.id!==id)];
    state.known.set(d.id, d);
    // 读真实时长与分辨率，失败不阻塞播放
    const probe = document.createElement('video');
    probe.preload='metadata'; probe.src=url;
    probe.onloadedmetadata = () => {
      ep.durationMs = Math.round((probe.duration||0)*1000);
      const local = state.localVideos.get(ep.id);
      if (local) { local.width = probe.videoWidth||0; local.height = probe.videoHeight||0; }
      probe.removeAttribute('src'); probe.load();
    };
    await openPlayer(id, ep.id);
  }
}

/* ── 事件绑定 ── */
function bindUi(){
  $$('.drama-nav-btn').forEach((b)=>b.addEventListener('click',()=>navigate(b.dataset.view)));
  $$('.home-tab').forEach((b)=>b.addEventListener('click',()=>{state.homeKind=b.dataset.kind;state.homeCursor='';state.homeHasMore=false;renderHome();}));
  $('#shuffle-feed').addEventListener('click',()=>{shuffleHome();});
  $('#open-rank').addEventListener('click',()=>navigate('rank')); $('#open-search').addEventListener('click',openSearch); $('#category-search').addEventListener('click',openSearch);
  $('#open-updates').addEventListener('click',()=>{state.homeKind='推荐';state.homeCursor='';navigate('home');toast('已展示最近更新');});
  $('#rank-back').addEventListener('click',()=>navigate('home')); $$('#rank-tabs button').forEach((b)=>b.addEventListener('click',()=>{state.rankMode=b.dataset.rank;renderRank();}));
  $('#search-back').addEventListener('click',()=>navigate('home')); $('#search-submit').addEventListener('click',submitSearch); $('#search-input').addEventListener('keydown',(e)=>{if(e.key==='Enter')submitSearch();});
  $$('#following-tabs button').forEach((b)=>b.addEventListener('click',()=>{state.followingTab=b.dataset.follow;renderFollowing();}));
  $$('[data-stat]').forEach((b)=>b.addEventListener('click',()=>{state.followingTab=b.dataset.stat;navigate('following');}));
  $$('[data-menu]').forEach((b)=>b.addEventListener('click',()=>{const m=b.dataset.menu;if(m==='category')navigate('category');else if(m==='sync')showSync();else if(m==='source')showSource();else if(m==='import')$('#video-file').click();else if(m==='about')showAbout();else{state.followingTab=m;navigate('following');}}));
  $('#edit-profile').addEventListener('click',editProfile); $('#check-update').addEventListener('click',showUpdate); $('#open-sync').addEventListener('click',showSync);
  $('#sync-now').addEventListener('click',async()=>{if(!state.settings.webdav.url){showSync();return;}const r=await callSync({action:'webdav',op:'put',config:state.settings.webdav,data:syncPayload()});toast(r&&r.ok?'同步成功':`同步失败：${r&&r.error?r.error:'未知错误'}`,!(r&&r.ok));if(r&&r.ok)state.lastSyncAt=Date.now();});
  $('#github-star').addEventListener('click',()=>toast('上游项目：github.com/Sxuan-Coder/open-apex-drama'));
  $('#theme-toggle').addEventListener('click',()=>applyTheme(state.theme==='dark'?'light':'dark'));
  $('#drama-retry').addEventListener('click',()=>{reloadSource();});
  $('#video-file').addEventListener('change',(e)=>{importVideos(e.target.files);e.target.value='';});
  $('#watch-open-full').addEventListener('click',()=>{const d=currentWatchDrama(),ep=currentWatchEpisode();if(d&&ep)openPlayer(d.id,ep.id);});
  $('#watch-fav').addEventListener('click',()=>{const d=currentWatchDrama();if(!d)return;toggleFav(d.id);renderWatchMeta();});
  $('#watch-share').addEventListener('click',()=>{const d=currentWatchDrama();if(d)shareDrama(d);});
  $('#watch-episodes').addEventListener('click',()=>{const d=currentWatchDrama(),ep=currentWatchEpisode();if(d&&ep)openPlayer(d.id,ep.id);});

  $('#player-back').addEventListener('click',()=>closePlayer());
  $('#player-play').addEventListener('click',()=>{ if (state.player) setPlaying(!state.player.playing); });
  $('#player-prev-ep').addEventListener('click',()=>switchEpisode(-1)); $('#player-next-ep').addEventListener('click',()=>switchEpisode(1));
  $('#player-progress').addEventListener('input',(e)=>{const p=state.player;if(p)seekTo((Number(e.target.value)/1000)*(p.ep.durationMs||0));});
  $('#player-speed').addEventListener('click',cycleSpeed);
  $('#player-quality').addEventListener('click',cycleQuality);
  $('#player-episodes').addEventListener('click',()=>{ $('#danmu-panel').classList.add('is-hidden'); $('#episode-panel').classList.toggle('is-hidden'); });
  // 弹幕开关：左上角快捷按钮与右侧操作栏共用同一份状态
  $('#player-danmu').addEventListener('click',()=>{ if (state.player) setDanmuOn(!state.player.danmuOn); });
  $('#player-danmu-quick').addEventListener('click',()=>{ if (state.player) setDanmuOn(!state.player.danmuOn); });
  $('#player-danmu-settings').addEventListener('click',()=>{ $('#episode-panel').classList.add('is-hidden'); syncDanmuPanel(); $('#danmu-panel').classList.toggle('is-hidden'); });
  $('#danmu-panel-close').addEventListener('click',()=>$('#danmu-panel').classList.add('is-hidden'));
  $('#player-subtitle').addEventListener('click',()=>{ if (!state.player) return; state.player.subtitleOn=!state.player.subtitleOn; updatePlayerChrome(); renderPlayerFrame(); });
  // 弹幕设置：每一项都立即生效并落盘
  $('#danmu-on').addEventListener('change',(e)=>{ if (state.player) setDanmuOn(e.target.checked); });
  $('#danmu-size').addEventListener('input',(e)=>{ state.settings.danmuSize=clampNum(e.target.value,DANMU_LIMITS.minSize,DANMU_LIMITS.maxSize,15); save(LS.settings,state.settings); syncDanmuPanel(); renderDanmu(); });
  $('#danmu-travel').addEventListener('input',(e)=>{ state.settings.danmuTravelMs=clampNum(e.target.value,DANMU_LIMITS.minTravel,DANMU_LIMITS.maxTravel,8000); save(LS.settings,state.settings); syncDanmuPanel(); renderDanmu(); });
  $('#danmu-opacity').addEventListener('input',(e)=>{ state.settings.danmuOpacity=clampNum(Number(e.target.value)/100,DANMU_LIMITS.minOpacity,DANMU_LIMITS.maxOpacity,1); save(LS.settings,state.settings); syncDanmuPanel(); renderDanmu(); });
  $$('#danmu-area [data-area]').forEach((b)=>b.addEventListener('click',()=>{ state.settings.danmuArea=b.dataset.area; save(LS.settings,state.settings); syncDanmuPanel(); renderDanmu(); }));
  // 音量：仅在有真实音轨时可用
  $('#player-volume').addEventListener('input',(e)=>setVolume(Number(e.target.value)/100));
  // 无音轨时静音键是 disabled（见 updatePlayerChrome），点击不会触发，这里不做多余分支
  $('#player-mute').addEventListener('click',()=>setMuted(!state.settings.muted));
  $('#player-timer').addEventListener('click',showTimer); $('#player-share').addEventListener('click',()=>{ if (state.player) shareDrama(state.player.drama); });
  $('#player-fullscreen').addEventListener('click',toggleFullscreen);
  $('#player-fav').addEventListener('click',()=>{const p=state.player;if(!p)return;toggleFav(p.drama.id);updatePlayerChrome();});
  $('#player-mini').addEventListener('click',()=>{ if (state.player) setMini(!state.player.mini); });
  $('#player-lock').addEventListener('click',()=>{ if (state.player) setLocked(!state.player.locked); });
  $('#player-unlock').addEventListener('click',()=>setLocked(false));
  $('#danmu-send').addEventListener('click',()=>{sendDanmu($('#danmu-text').value);$('#danmu-text').value='';}); $('#danmu-text').addEventListener('keydown',(e)=>{if(e.key==='Enter'){sendDanmu(e.target.value);e.target.value='';}});
  $('#modal-close').addEventListener('click',closeModal); $('#modal').addEventListener('click',(e)=>{if(e.target===$('#modal'))closeModal();});
  bindGestures(); bindKeyboard();
  const bar=document.querySelector('.ui-winbar');
  if(bar&&window.buddyAPI&&typeof window.buddyAPI.companionAction==='function'){const ctl=(action)=>{const r=window.buddyAPI.companionAction(action,{target:'drama'});if(r&&r.catch)r.catch(()=>{});};bar.querySelector('.ui-win-min')?.addEventListener('click',()=>ctl('windowMin'));bar.querySelector('.ui-win-max')?.addEventListener('click',()=>ctl('windowMax'));bar.querySelector('.ui-win-close')?.addEventListener('click',()=>window.close());}
}

async function init(){
  initTheme(); bindUi();
  state.repos = await createRepositories(state.sourceMode);
  syncSourceBanner();
  await renderHome(); renderProfile();
  window.__buddyDrama={
    version:VERSION,
    catalog:()=>allDramas().map((d)=>({id:d.id,title:d.title,kind:d.kind,category:d.category,tags:d.tags,episodeCount:d.episodeCount,rating:d.rating,viewers:d.viewers,badge:d.badge})),
    search:async(q)=>(await state.repos.catalog.searchPage(q,{cursor:''})).items.map((d)=>d.id),
    rank:async()=>(await state.repos.rank.rankPage({boardId:state.rankMode})).entries.map((e)=>e.drama&&e.drama.id).filter(Boolean),
    detail:async(id)=>{const d=findDrama(id);if(!d)return null;const eps=await ensureEpisodes(d);return {id:d.id,title:d.title,description:d.description,episodes:eps.map((e)=>({id:e.id,title:e.title,number:e.number,durationMs:e.durationMs}))};},
    state:()=>({view:state.view,theme:state.theme,favs:state.favs.slice(),historyCount:state.history.length,followingTab:state.followingTab,player:playerSummary(),watch:{index:state.watchIndex,episodeIndex:state.watchEpisodeIndex,ms:Math.round(state.watchMs),playing:state.watchPlaying},source:{mode:state.repos?state.repos.mode:state.sourceMode,label:state.repos?state.repos.label:'',isFallback:Boolean(state.repos&&state.repos.status.isFallback),fallbackReason:state.repos?state.repos.status.fallbackReason:''},known:state.known.size}),
    // ── 数据源 ──
    providers:()=>listProviders(),
    dataMode:()=>state.sourceMode,
    setDataMode:async(m)=>{state.sourceMode=String(m||'mock');save(LS.source,state.sourceMode);await reloadSource();return state.repos.status;},
    // ── 播放器 ──
    navigate:(v)=>navigate(v), open:(id,ep,opts)=>openPlayer(id,ep,opts), play:()=>setPlaying(true), pause:()=>setPlaying(false), seek:(ms)=>seekTo(ms), setSpeed:(s)=>setSpeed(s),
    nextEpisode:()=>switchEpisode(1), prevEpisode:()=>switchEpisode(-1), sendDanmu:(t)=>sendDanmu(t),
    setDanmu:(on)=>{state.player.danmuOn=!!on;updatePlayerChrome();renderDanmu();}, setSubtitle:(on)=>{state.player.subtitleOn=!!on;updatePlayerChrome();renderPlayerFrame();},
    setTheme:(t)=>applyTheme(t), setLocked:(on)=>setLocked(on), setMini:(on)=>setMini(on), setTimer:(m,mode)=>setSleepTimer(m,mode||null), close:()=>closePlayer(),
    toggleFav:(id)=>{toggleFav(id);return state.favs.includes(id);},
    watchNext:()=>stepWatch(1), watchPrev:()=>stepWatch(-1), watchToggle:()=>{state.watchPlaying=!state.watchPlaying;},
    canvasStats:()=>{const c=$('#frame-canvas'),ctx=c.getContext('2d'),d=ctx.getImageData(0,0,c.width,c.height).data;let lit=0;for(let i=0;i<d.length;i+=16)if(d[i]+d[i+1]+d[i+2]>90)lit+=1;return{width:c.width,height:c.height,lit,total:d.length/4};}
  };
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',()=>{init().catch((e)=>{console.error(e);});});else init().catch((e)=>{console.error(e);});
