/**
 * 音乐分区：简易音乐播放器（汽水音乐风格 UI）。
 * - 本地曲库：来自用户添加的本地文件夹（主进程扫描，音频经 buddy://music/<id> 只读协议供给）；
 * - 在线音源：MusicFree 插件协议兼容宿主——播放器本体零内置音源，
 *   搜索/播放/歌词全部来自用户自行安装的插件，音频由 <audio> 直连插件返回的 http(s) 直链；
 * - 播放/暂停、上下一首、进度拖拽、列表循环/单曲循环/随机；
 * - 本地同名 .lrc 与插件歌词（rawLrc 主进程已解析）均显示滚动歌词（timeupdate 高亮当前行）。
 */

import { $, escapeHtml, formatDuration, unwrap } from '../shared/ui.js';

/** @type {Array<object>} 本地曲库 */
let tracks = [];
/** @type {number} 本地播放索引（-1 未播放） */
let current = -1;
/** @type {boolean} 是否随机播放 */
let shuffle = false;
/** @type {number} 循环模式 0 列表循环 / 1 单曲循环 */
let repeatMode = 0;
/** @type {boolean} 用户正在拖拽进度条（暂停 timeupdate 覆盖） */
let seeking = false;
/** @type {Array<{time: number, text: string}>|null} 当前歌词 */
let lrcLines = null;
/** @type {boolean} 曲库是否已加载 */
let loaded = false;
/** @type {boolean} 插件列表是否已加载 */
let pluginsLoaded = false;
/** @type {string} 当前音源模式 local / online */
let mode = 'local';
/** @type {Array<{platform: string, version: string, error: string|null}>} 已安装插件 */
let plugins = [];
/** @type {string} 在线搜索使用的插件名 */
let activePlatform = '';
/** @type {Array<object>} 在线搜索结果 */
let onlineResults = [];
/** @type {number} 在线播放索引（-1 未播放） */
let onlineCurrent = -1;
/** @type {Array<{id: string, name: string, tracks: Array<object>}>} 歌单列表 */
let playlists = [];
/** @type {string} 当前选中歌单 id（空 = 未选中） */
let activePlaylist = '';

/**
 * 初始化音乐分区。
 * @param {HTMLElement} root #view-music 根节点
 * @returns {{activate: function}} 视图控制器
 */
export function initMusic(root) {
  const audio = $('#music-audio', root);
  const cover = $('#music-cover', root);
  const titleNode = $('#music-title', root);
  const artistNode = $('#music-artist', root);
  const lyricsNode = $('#music-lyrics', root);
  const seek = $('#music-seek', root);
  const timeCur = $('#music-time-cur', root);
  const timeTotal = $('#music-time-total', root);
  const playBtn = $('#music-play', root);
  const prevBtn = $('#music-prev', root);
  const nextBtn = $('#music-next', root);
  const modeBtn = $('#music-mode', root);
  const shuffleBtn = $('#music-shuffle', root);
  const addDirBtn = $('#music-add-dir', root);
  const dirListNode = $('#music-dir-list', root);
  const listNode = $('#music-list', root);
  const srcLocalBtn = $('#music-src-local', root);
  const srcOnlineBtn = $('#music-src-online', root);
  const paneLocal = $('#music-pane-local', root);
  const paneOnline = $('#music-pane-online', root);
  const pluginAddBtn = $('#music-plugin-add', root);
  const pluginListNode = $('#music-plugin-list', root);
  const searchForm = $('#music-search-form', root);
  const searchInput = $('#music-search-input', root);
  const searchListNode = $('#music-search-list', root);
  const playlistForm = $('#music-playlist-form', root);
  const playlistNameInput = $('#music-playlist-name', root);
  const playlistNewBtn = $('#music-playlist-new', root);
  const playlistDelBtn = $('#music-playlist-del', root);
  const playlistListNode = $('#music-playlist-list', root);
  const playlistTracksNode = $('#music-playlist-tracks', root);

  const MODE_LABELS = Object.freeze(['🔁 列表循环', '🔂 单曲循环']);

  /** 渲染文件夹管理行。 */
  function renderDirs(dirs) {
    if (!Array.isArray(dirs) || dirs.length === 0) {
      dirListNode.innerHTML = '<p class="settings-note">尚未添加音乐文件夹</p>';
      return;
    }
    dirListNode.innerHTML = dirs.map((dir) => `
      <div class="music-dir-item">
        <span class="music-dir-path" title="${escapeHtml(dir)}">${escapeHtml(dir)}</span>
        <button class="music-dir-remove" type="button" data-dir="${escapeHtml(dir)}" title="移除">✕</button>
      </div>
    `).join('');
  }

  /** 渲染本地播放列表。 */
  function renderList() {
    if (tracks.length === 0) {
      listNode.innerHTML = '<p class="settings-note">曲库为空，添加文件夹后自动扫描</p>';
      return;
    }
    listNode.innerHTML = tracks.map((track, index) => `
      <div class="music-track ${mode === 'local' && index === current ? 'is-current' : ''}" data-index="${index}">
        <span class="music-track-index">${index + 1}</span>
        <span class="music-track-body">
          <span class="music-track-title">${escapeHtml(track.title)}</span>
          <span class="music-track-artist">${escapeHtml(track.artist)}</span>
        </span>
        <span class="music-track-lrc">${track.hasLrc ? '词' : ''}</span>
        <button class="music-track-fav" type="button" title="收藏到歌单" data-fav-local="${index}">＋</button>
      </div>
    `).join('');
  }

  /** 渲染在线插件管理行（点击切换当前音源，✕ 卸载）。 */
  function renderPlugins() {
    if (!Array.isArray(plugins) || plugins.length === 0) {
      pluginListNode.innerHTML = '<p class="settings-note">尚未安装音源插件，安装后即可在线搜索播放</p>';
      return;
    }
    pluginListNode.innerHTML = plugins.map((plugin) => `
      <span class="music-plugin-chip ${plugin.platform === activePlatform && !plugin.error ? 'is-active' : ''}"
            title="${escapeHtml(plugin.error || `${plugin.platform} v${plugin.version}`)}">
        <button class="music-plugin-select" type="button" data-platform="${escapeHtml(plugin.platform)}">
          ${escapeHtml(plugin.platform)}${plugin.error ? '（加载失败）' : ''}
        </button>
        <button class="music-plugin-remove" type="button" data-platform="${escapeHtml(plugin.platform)}" title="卸载">✕</button>
      </span>
    `).join('');
  }

  /** 渲染在线搜索结果。 */
  function renderSearchList() {
    if (onlineResults.length === 0) {
      searchListNode.innerHTML = '<p class="settings-note">输入关键词搜索，点击结果直接播放</p>';
      return;
    }
    searchListNode.innerHTML = onlineResults.map((item, index) => `
      <div class="music-track ${mode === 'online' && index === onlineCurrent ? 'is-current' : ''}" data-online-index="${index}">
        <span class="music-track-index">${index + 1}</span>
        <span class="music-track-body">
          <span class="music-track-title">${escapeHtml(item.title)}</span>
          <span class="music-track-artist">${escapeHtml(item.artist || '未知歌手')}${item.album ? ` · ${escapeHtml(item.album)}` : ''}</span>
        </span>
        <span class="music-track-lrc">${item.duration > 0 ? formatDuration(item.duration) : escapeHtml(item.platform || '')}</span>
        <button class="music-track-fav" type="button" title="收藏到歌单" data-fav-online="${index}">＋</button>
      </div>
    `).join('');
  }

  /** 渲染歌单 chips（点击选中，显示曲目数）。 */
  function renderPlaylists() {
    if (playlists.length === 0) {
      playlistListNode.innerHTML = '<p class="settings-note">还没有歌单，输入名称新建一个；点歌曲右侧的 ＋ 收藏</p>';
      playlistDelBtn.classList.add('is-hidden');
      playlistTracksNode.innerHTML = '';
      return;
    }
    playlistListNode.innerHTML = playlists.map((playlist) => `
      <span class="music-plugin-chip ${playlist.id === activePlaylist ? 'is-active' : ''}"
            title="${escapeHtml(`${playlist.name} · ${playlist.tracks.length} 首`)}">
        <button class="music-playlist-select" type="button" data-playlist-id="${escapeHtml(playlist.id)}">
          ${escapeHtml(playlist.name)}（${playlist.tracks.length}）
        </button>
      </span>
    `).join('');
    playlistDelBtn.classList.toggle('is-hidden', !activePlaylist);
  }

  /** 渲染当前歌单内的曲目（可播放 / 移除）。 */
  function renderPlaylistTracks() {
    const playlist = playlists.find((p) => p.id === activePlaylist);
    if (!playlist) {
      playlistTracksNode.innerHTML = '';
      return;
    }
    if (playlist.tracks.length === 0) {
      playlistTracksNode.innerHTML = '<p class="settings-note">歌单还是空的：点曲库或搜索结果右侧的 ＋ 收藏进来</p>';
      return;
    }
    playlistTracksNode.innerHTML = playlist.tracks.map((track, index) => `
      <div class="music-track" data-playlist-index="${index}">
        <span class="music-track-index">${index + 1}</span>
        <span class="music-track-body">
          <span class="music-track-title">${escapeHtml(track.title)}</span>
          <span class="music-track-artist">${escapeHtml(track.artist || '未知歌手')}${track.kind === 'online' ? ` · ${escapeHtml(track.platform)}` : ' · 本地'}</span>
        </span>
        <span class="music-track-lrc">${track.duration > 0 ? formatDuration(track.duration) : ''}</span>
        <button class="music-playlist-remove" type="button" title="从歌单移除" data-remove-key="${escapeHtml(track.key)}">✕</button>
      </div>
    `).join('');
  }

  /** 拉取歌单列表（保持选中项，失效时回落第一个）。 */
  async function refreshPlaylists() {
    const result = await unwrap(window.buddyAPI.playlistList());
    playlists = result.ok && Array.isArray(result.data) ? result.data : [];
    if (!playlists.some((p) => p.id === activePlaylist)) {
      activePlaylist = playlists.length > 0 ? playlists[0].id : '';
    }
    renderPlaylists();
    renderPlaylistTracks();
  }

  /**
   * 收藏曲目到当前歌单（无歌单时自动创建「我的歌单」）。
   * @param {HTMLElement} button 收藏按钮（成功后闪 ✓）
   * @param {object} track 本地/在线曲目
   */
  async function collectTrack(button, track) {
    let target = playlists.find((p) => p.id === activePlaylist) || playlists[0];
    if (!target) {
      const created = await unwrap(window.buddyAPI.playlistCreate('我的歌单'));
      if (!created.ok || !created.data || !created.data.ok) {
        button.textContent = '✕';
        setTimeout(() => { button.textContent = '＋'; }, 1200);
        return;
      }
      target = created.data.playlist;
    }
    const result = await unwrap(window.buddyAPI.playlistAddTrack(target.id, track));
    const ok = result.ok && result.data && result.data.ok !== false;
    button.textContent = ok ? '✓' : '✕';
    setTimeout(() => { button.textContent = '＋'; }, 1200);
    if (ok) await refreshPlaylists();
  }

  /** 渲染歌词（高亮当前行由 timeupdate 驱动）。 */
  function renderLyrics() {
    if (!lrcLines || lrcLines.length === 0) {
      lyricsNode.innerHTML = '';
      lyricsNode.classList.add('is-hidden');
      return;
    }
    lyricsNode.classList.remove('is-hidden');
    lyricsNode.innerHTML = lrcLines
      .map((line, index) => `<p class="music-lrc-line" data-lrc-index="${index}">${escapeHtml(line.text)}</p>`)
      .join('');
  }

  /** timeupdate 高亮歌词当前行并滚动。 */
  function highlightLyric() {
    if (!lrcLines || lrcLines.length === 0) return;
    const t = audio.currentTime || 0;
    let active = -1;
    for (let i = 0; i < lrcLines.length; i += 1) {
      if (lrcLines[i].time <= t) active = i;
      else break;
    }
    const prev = lyricsNode.querySelector('.music-lrc-line.is-active');
    if (prev) prev.classList.remove('is-active');
    if (active < 0) return;
    const node = lyricsNode.querySelector(`[data-lrc-index="${active}"]`);
    if (node) {
      node.classList.add('is-active');
      // 仅当歌词容器在可视范围内滚动跟随，避免与分区滚动冲突。
      node.scrollIntoView({ block: 'nearest' });
    }
  }

  /** 拉取本地曲目歌词。 */
  async function loadLrc(track) {
    lrcLines = null;
    renderLyrics();
    if (!track || !track.hasLrc) return;
    const result = await unwrap(window.buddyAPI.musicLrc(track.id));
    if (result.ok && Array.isArray(result.data && result.data.lines) && result.data.lines.length > 0) {
      lrcLines = result.data.lines;
      renderLyrics();
    }
  }

  /** 统一的播放状态 UI 更新。 */
  function setNowPlaying(title, artist) {
    titleNode.textContent = title;
    artistNode.textContent = artist;
    cover.classList.add('is-playing');
    playBtn.textContent = '⏸';
  }

  /**
   * 播放本地指定索引曲目。
   * @param {number} index 曲库索引
   */
  function playAt(index) {
    if (tracks.length === 0) return;
    mode = 'local';
    current = ((index % tracks.length) + tracks.length) % tracks.length;
    const track = tracks[current];
    timeCur.textContent = '0:00';
    timeTotal.textContent = '0:00';
    seek.value = '0';
    audio.src = `buddy://music/${track.id}`;
    audio.play().catch(() => { /* 自动播放被拦时保持暂停态，用户点播放键继续 */ });
    setNowPlaying(track.title, `${track.artist}${track.album ? ` · ${track.album}` : ''}`);
    loadLrc(track);
    renderList();
    renderSearchList();
  }

  /**
   * 播放在线搜索结果中的指定曲目（经插件解析直链与歌词）。
   * @param {number} index 在线结果索引
   */
  async function playOnlineAt(index) {
    if (onlineResults.length === 0 || !activePlatform) return;
    mode = 'online';
    onlineCurrent = ((index % onlineResults.length) + onlineResults.length) % onlineResults.length;
    const item = onlineResults[onlineCurrent];
    timeCur.textContent = '0:00';
    // 已知时长先预填（插件元数据），loadedmetadata 后以真实解码值覆盖。
    timeTotal.textContent = formatDuration(item && item.duration);
    seek.value = '0';
    setNowPlaying(`${item.title}（加载中…）`, item.artist || '未知歌手');
    const result = await unwrap(window.buddyAPI.musicPluginMedia(activePlatform, item));
    if (!result.ok || !result.data || !result.data.url) {
      setNowPlaying(`${item.title}（播放失败）`, '插件未返回可用音源');
      playBtn.textContent = '▶';
      cover.classList.remove('is-playing');
      return;
    }
    audio.src = result.data.url;
    audio.play().catch(() => {});
    setNowPlaying(item.title, `${item.artist || '未知歌手'} · ${activePlatform}`);
    lrcLines = Array.isArray(result.data.lines) && result.data.lines.length > 0 ? result.data.lines : null;
    renderLyrics();
    renderSearchList();
    renderList();
  }

  /** 播放 / 暂停切换（音源模式感知）。 */
  function togglePlay() {
    const hasSource = mode === 'online' ? onlineResults.length > 0 : tracks.length > 0;
    if (!hasSource) return;
    const currentIdx = mode === 'online' ? onlineCurrent : current;
    if (currentIdx < 0) {
      if (mode === 'online') playOnlineAt(0);
      else playAt(0);
      return;
    }
    if (audio.paused) {
      audio.play().catch(() => {});
      playBtn.textContent = '⏸';
      cover.classList.add('is-playing');
    } else {
      audio.pause();
      playBtn.textContent = '▶';
      cover.classList.remove('is-playing');
    }
  }

  /** 下一首（音源模式感知，按随机 / 顺序）。 */
  function next() {
    if (mode === 'online') {
      if (onlineResults.length === 0) return;
      if (shuffle && onlineResults.length > 1) {
        let pick = onlineCurrent;
        while (pick === onlineCurrent) pick = Math.floor(Math.random() * onlineResults.length);
        playOnlineAt(pick);
        return;
      }
      playOnlineAt(onlineCurrent + 1);
      return;
    }
    if (tracks.length === 0) return;
    if (shuffle && tracks.length > 1) {
      let pick = current;
      while (pick === current) pick = Math.floor(Math.random() * tracks.length);
      playAt(pick);
      return;
    }
    playAt(current + 1);
  }

  /** 上一首（音源模式感知）。 */
  function prev() {
    if (mode === 'online') {
      playOnlineAt(onlineCurrent - 1);
      return;
    }
    playAt(current - 1);
  }

  /** 拉取本地曲库（进入分区时刷新一次）。 */
  async function refresh() {
    const result = await unwrap(window.buddyAPI.musicList());
    if (result.ok && result.data) {
      tracks = Array.isArray(result.data.tracks) ? result.data.tracks : [];
      renderDirs(result.data.dirs);
      renderList();
    } else {
      tracks = [];
      renderDirs([]);
      renderList();
    }
  }

  /** 拉取已安装插件列表。 */
  async function refreshPlugins() {
    const result = await unwrap(window.buddyAPI.musicPluginList());
    plugins = result.ok && Array.isArray(result.data) ? result.data : [];
    if (!plugins.some((plugin) => !plugin.error && plugin.platform === activePlatform)) {
      const firstOk = plugins.find((plugin) => !plugin.error);
      activePlatform = firstOk ? firstOk.platform : '';
    }
    renderPlugins();
  }

  playBtn.addEventListener('click', togglePlay);
  nextBtn.addEventListener('click', next);
  prevBtn.addEventListener('click', prev);

  modeBtn.addEventListener('click', () => {
    repeatMode = (repeatMode + 1) % MODE_LABELS.length;
    modeBtn.textContent = MODE_LABELS[repeatMode];
  });

  shuffleBtn.addEventListener('click', () => {
    shuffle = !shuffle;
    shuffleBtn.classList.toggle('is-active', shuffle);
  });

  audio.addEventListener('ended', () => {
    if (repeatMode === 1) {
      audio.currentTime = 0;
      audio.play().catch(() => {});
      return;
    }
    next();
  });

  audio.addEventListener('timeupdate', () => {
    if (seeking) return;
    timeCur.textContent = formatDuration(audio.currentTime || 0);
    const total = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
    if (total > 0) seek.value = String(Math.round(((audio.currentTime || 0) / total) * 1000));
    highlightLyric();
  });

  audio.addEventListener('loadedmetadata', () => {
    // duration 可能是 NaN（未加载）或 Infinity（直播流），一律回落 0:00。
    timeTotal.textContent = formatDuration(Number.isFinite(audio.duration) ? audio.duration : 0);
  });

  seek.addEventListener('pointerdown', () => { seeking = true; });
  seek.addEventListener('pointerup', () => {
    seeking = false;
    const total = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
    if (total > 0 && (current >= 0 || onlineCurrent >= 0)) audio.currentTime = (Number(seek.value) / 1000) * total;
  });

  // 音源分段切换（本地曲库 / 在线音源）。
  function setMode(nextMode) {
    mode = nextMode;
    const local = nextMode === 'local';
    srcLocalBtn.classList.toggle('is-active', local);
    srcOnlineBtn.classList.toggle('is-active', !local);
    paneLocal.classList.toggle('is-hidden', !local);
    paneOnline.classList.toggle('is-hidden', local);
    renderList();
    renderSearchList();
  }
  srcLocalBtn.addEventListener('click', () => setMode('local'));
  srcOnlineBtn.addEventListener('click', () => {
    setMode('online');
    if (!pluginsLoaded) {
      pluginsLoaded = true;
      refreshPlugins();
    }
  });

  // 本地播放列表点击切歌 / 收藏（事件委托；收藏按钮优先于整行播放）。
  listNode.addEventListener('click', (event) => {
    const fav = event.target.closest('.music-track-fav');
    if (fav) {
      const track = tracks[Number(fav.dataset.favLocal)];
      if (track) collectTrack(fav, {
        kind: 'local', id: track.id, title: track.title, artist: track.artist, album: track.album, hasLrc: track.hasLrc
      });
      return;
    }
    const item = event.target.closest('.music-track');
    if (item) playAt(Number(item.dataset.index));
  });

  dirListNode.addEventListener('click', async (event) => {
    const button = event.target.closest('.music-dir-remove');
    if (!button) return;
    await unwrap(window.buddyAPI.musicRemoveDir(button.dataset.dir));
    current = -1;
    audio.pause();
    audio.removeAttribute('src');
    titleNode.textContent = '未在播放';
    artistNode.textContent = '选择歌曲开始播放';
    playBtn.textContent = '▶';
    lrcLines = null;
    renderLyrics();
    await refresh();
  });

  addDirBtn.addEventListener('click', async () => {
    const result = await unwrap(window.buddyAPI.musicAddDir());
    if (result.ok && result.data && result.data.ok) {
      await refresh();
    } else if (result.ok && result.data && result.data.message) {
      titleNode.textContent = result.data.message;
    }
  });

  // 插件安装 / 卸载 / 切换（事件委托）。
  pluginAddBtn.addEventListener('click', async () => {
    const result = await unwrap(window.buddyAPI.musicPluginAdd());
    if (!result.ok) return;
    if (result.data && result.data.ok === false && result.data.message) {
      titleNode.textContent = result.data.message;
      return;
    }
    await refreshPlugins();
  });

  pluginListNode.addEventListener('click', async (event) => {
    const selectBtn = event.target.closest('.music-plugin-select');
    if (selectBtn) {
      activePlatform = selectBtn.dataset.platform;
      renderPlugins();
      return;
    }
    const removeBtn = event.target.closest('.music-plugin-remove');
    if (!removeBtn) return;
    await unwrap(window.buddyAPI.musicPluginRemove(removeBtn.dataset.platform));
    onlineCurrent = -1;
    onlineResults = [];
    if (mode === 'online') {
      audio.pause();
      audio.removeAttribute('src');
      titleNode.textContent = '未在播放';
      artistNode.textContent = '选择歌曲开始播放';
      playBtn.textContent = '▶';
      lrcLines = null;
      renderLyrics();
    }
    await refreshPlugins();
    renderSearchList();
  });

  // 在线搜索。
  searchForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const keyword = (searchInput.value || '').trim();
    if (!keyword || !activePlatform) return;
    searchListNode.innerHTML = '<p class="settings-note">搜索中…</p>';
    const result = await unwrap(window.buddyAPI.musicSearch(activePlatform, keyword, 0));
    onlineResults = result.ok && result.data && Array.isArray(result.data.data) ? result.data.data : [];
    onlineCurrent = -1;
    if (onlineResults.length === 0) {
      searchListNode.innerHTML = '<p class="settings-note">没有搜到结果（插件无可用音源或关键词无匹配）</p>';
      return;
    }
    renderSearchList();
  });

  // 在线结果点击播放 / 收藏（事件委托）。
  searchListNode.addEventListener('click', (event) => {
    const fav = event.target.closest('.music-track-fav');
    if (fav) {
      const item = onlineResults[Number(fav.dataset.favOnline)];
      if (item) collectTrack(fav, {
        kind: 'online', id: String(item.id), title: item.title, artist: item.artist || '',
        album: item.album || '', duration: item.duration || 0, platform: item.platform || '',
        artwork: item.artwork || '', url: item.url || ''
      });
      return;
    }
    const item = event.target.closest('[data-online-index]');
    if (item) playOnlineAt(Number(item.dataset.onlineIndex));
  });

  // —— 歌单事件 ——
  // 新建歌单（表单提交，避免输入框回车刷新）。
  playlistForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const name = (playlistNameInput.value || '').trim();
    if (!name) return;
    playlistNewBtn.disabled = true;
    const result = await unwrap(window.buddyAPI.playlistCreate(name));
    playlistNewBtn.disabled = false;
    if (result.ok && result.data && result.data.ok) {
      playlistNameInput.value = '';
      activePlaylist = result.data.playlist.id;
      await refreshPlaylists();
    } else {
      playlistNameInput.placeholder = (result.data && result.data.message) || '创建失败';
    }
  });

  // 删除当前选中歌单。
  playlistDelBtn.addEventListener('click', async () => {
    if (!activePlaylist) return;
    const result = await unwrap(window.buddyAPI.playlistRemove(activePlaylist));
    if (result.ok && result.data && result.data.ok) {
      activePlaylist = '';
      await refreshPlaylists();
    }
  });

  // 歌单 chips 点击选中。
  playlistListNode.addEventListener('click', async (event) => {
    const chip = event.target.closest('.music-playlist-select');
    if (!chip) return;
    activePlaylist = chip.dataset.playlistId;
    renderPlaylists();
    renderPlaylistTracks();
  });

  // 歌单曲目点击播放 / 移除（事件委托）。
  playlistTracksNode.addEventListener('click', async (event) => {
    const removeBtn = event.target.closest('.music-playlist-remove');
    if (removeBtn) {
      const result = await unwrap(window.buddyAPI.playlistRemoveTrack(activePlaylist, removeBtn.dataset.removeKey));
      if (result.ok && result.data && result.data.ok) await refreshPlaylists();
      return;
    }
    const row = event.target.closest('[data-playlist-index]');
    if (!row) return;
    const playlist = playlists.find((p) => p.id === activePlaylist);
    const track = playlist && playlist.tracks[Number(row.dataset.playlistIndex)];
    if (track) playPlaylistTrack(track);
  });

  /**
   * 播放歌单内曲目：本地按 id 回曲库定位；在线按插件平台组队播放。
   * @param {object} track 歌单收藏曲目
   */
  function playPlaylistTrack(track) {
    if (track.kind === 'local') {
      const index = tracks.findIndex((t) => t.id === track.id);
      if (index < 0) {
        playlistTracksNode.innerHTML = '<p class="settings-note">该本地文件已不在曲库中（文件夹被移除或文件已删除）</p>';
        return;
      }
      setMode('local');
      playAt(index);
      return;
    }
    const installed = plugins.some((p) => !p.error && p.platform === track.platform);
    if (!installed) {
      setMode('online');
      refreshPlugins();
      playlistTracksNode.innerHTML = `<p class="settings-note">需要先安装音源插件「${escapeHtml(track.platform)}」才能播放这首歌</p>`;
      return;
    }
    // 以歌单内同平台在线曲目为播放队列（上下一首/随机在歌单内循环）。
    const playlist = playlists.find((p) => p.id === activePlaylist);
    const queue = (playlist ? playlist.tracks : [])
      .filter((t) => t.kind === 'online' && t.platform === track.platform)
      .map((t) => ({
        id: t.id, title: t.title, artist: t.artist, album: t.album,
        artwork: t.artwork, duration: t.duration, platform: t.platform, url: t.url
      }));
    if (!pluginsLoaded) {
      pluginsLoaded = true;
      refreshPlugins();
    }
    setMode('online');
    activePlatform = track.platform;
    renderPlugins();
    onlineResults = queue;
    const index = queue.findIndex((item) => String(item.id) === String(track.id));
    playOnlineAt(index >= 0 ? index : 0);
  }

  return {
    /** 首次进入时拉取本地曲库与歌单。 */
    activate: async () => {
      const init = [];
      if (!loaded) {
        loaded = true;
        init.push(refresh());
      }
      init.push(refreshPlaylists());
      await Promise.all(init);
    }
  };
}
