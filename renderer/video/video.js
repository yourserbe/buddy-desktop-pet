/** Buddy Studio 剪辑：多轨时间线 + Canvas 节目监视器 + Web Audio 混音 + WebM 导出。 */
import {
  TRACKS, TRACK_IDS, createProject, createMedia, createClip, cloneProject, addMedia, addClip,
  getClip, getMedia, removeClip, splitClip, duplicateClip, moveClip, trimClip, updateClip,
  recalculateDuration, clipsAt, sourceTime, fadeOpacity, evaluateClip, addKeyframe, snapTime,
  formatTime, clamp, nextId
} from './model.js';

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const canvas = $('#video-canvas');
const ctx = canvas.getContext('2d', { willReadFrequently: true });
const source = $('#video-source');
const mediaList = $('#media-list');
const timelineLanes = $('#timeline-lanes');
const trackLanes = $('#track-lanes');
const ruler = $('#timeline-ruler');
const playheadEl = $('#playhead');
const statusEl = $('#video-status');

const HISTORY_LIMIT = 40;
const MIN_PPS = 20;
const MAX_PPS = 240;
let project = createProject();
let past = [];
let future = [];
let runtime = new Map();
let pps = 80;
let snapping = true;
let playing = false;
let playStartWall = 0;
let playStartTimeline = 0;
let rafId = 0;
let previewMuted = false;
let exporting = false;
let exportCancelled = false;
let exportSession = null;
/** 导出探针同样要忽略「预览静音」，但不应影响播放按钮等 UI 状态。 */
let probingAudio = false;
let audioContext = null;
let previewGain = null;
let streamDestination = null;
let drag = null;
let scrub = null;
let statusTimer = 0;
let inspectorEditing = false;

function setStatus(text, sticky = false) {
  window.clearTimeout(statusTimer);
  statusEl.textContent = text;
  if (!sticky) statusTimer = window.setTimeout(() => { statusEl.textContent = '本地项目 · 所有处理均在本机完成'; }, 3800);
}

function captureState() { return cloneProject(project); }
function pushHistory() {
  past.push(captureState());
  if (past.length > HISTORY_LIMIT) past.shift();
  future = [];
  updateHistoryUI();
}
function undo() {
  if (!past.length) return setStatus('没有可撤销的操作');
  future.push(captureState());
  project = past.pop();
  afterProjectRestore();
  setStatus('已撤销');
}
function redo() {
  if (!future.length) return setStatus('没有可重做的操作');
  past.push(captureState());
  project = future.pop();
  afterProjectRestore();
  setStatus('已重做');
}
function afterProjectRestore() {
  pause();
  project.playhead = clamp(project.playhead, 0, project.duration);
  renderAll();
  seekTo(project.playhead, false);
}
function updateHistoryUI() {
  $('#history-status').textContent = `历史 ${past.length} / ${HISTORY_LIMIT}`;
  $('#undo-btn').disabled = past.length === 0;
  $('#redo-btn').disabled = future.length === 0;
}

function ensureAudioContext() {
  if (audioContext) return audioContext;
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) return null;
  audioContext = new AudioCtx();
  previewGain = audioContext.createGain();
  previewGain.gain.value = 1;
  previewGain.connect(audioContext.destination);
  streamDestination = audioContext.createMediaStreamDestination();
  return audioContext;
}

function attachAudio(element) {
  const ac = ensureAudioContext();
  if (!ac || element.__buddyAudioAttached) return element.__buddyAudioGain || null;
  try {
    const mediaSource = ac.createMediaElementSource(element);
    const gain = ac.createGain();
    gain.gain.value = 0;
    mediaSource.connect(gain);
    gain.connect(previewGain);
    gain.connect(streamDestination);
    element.__buddyAudioAttached = true;
    element.__buddyAudioGain = gain;
    return gain;
  } catch (_) {
    return null;
  }
}

function makeRuntime(media) {
  if (runtime.has(media.id)) return runtime.get(media.id);
  let item;
  if (media.type === 'video') {
    const video = document.createElement('video');
    video.src = media.url;
    video.preload = 'auto';
    video.playsInline = true;
    video.crossOrigin = 'anonymous';
    item = { type: 'video', el: video, ready: false, objectUrl: media.url };
    video.addEventListener('loadeddata', () => { item.ready = true; });
    video.addEventListener('error', () => { item.ready = false; });
    attachAudio(video);
  } else if (media.type === 'audio') {
    const audio = document.createElement('audio');
    audio.src = media.url;
    audio.preload = 'auto';
    item = { type: 'audio', el: audio, ready: false, objectUrl: media.url };
    audio.addEventListener('loadeddata', () => { item.ready = true; });
    audio.addEventListener('error', () => { item.ready = false; });
    attachAudio(audio);
  } else if (media.type === 'image') {
    const image = new Image();
    image.src = media.url;
    item = { type: 'image', el: image, ready: false, objectUrl: media.url };
    image.onload = () => { item.ready = true; renderMediaBin(); };
  } else {
    item = { type: 'color', ready: true };
  }
  runtime.set(media.id, item);
  return item;
}

function mediaDuration(media) {
  return Math.max(0.1, media.duration || 5);
}

async function importFiles(files) {
  const list = [...files];
  if (!list.length) return;
  ensureAudioContext();
  pushHistory();
  let imported = 0;
  for (const file of list) {
    const type = file.type.startsWith('video/') ? 'video' : file.type.startsWith('audio/') ? 'audio' : file.type.startsWith('image/') ? 'image' : null;
    if (!type) continue;
    const url = URL.createObjectURL(file);
    const media = createMedia({ name: file.name, type, url, duration: type === 'image' ? 5 : 0 });
    if (type === 'video' || type === 'audio') {
      const el = document.createElement(type === 'video' ? 'video' : 'audio');
      el.preload = 'metadata';
      el.src = url;
      await new Promise((resolve) => {
        const done = () => { el.removeEventListener('loadedmetadata', done); el.removeEventListener('error', done); resolve(); };
        el.addEventListener('loadedmetadata', done);
        el.addEventListener('error', done);
        window.setTimeout(done, 5000);
      });
      media.duration = Number.isFinite(el.duration) ? el.duration : 5;
      media.width = el.videoWidth || 0;
      media.height = el.videoHeight || 0;
    } else {
      const image = new Image();
      image.src = url;
      await new Promise((resolve) => { image.onload = resolve; image.onerror = resolve; window.setTimeout(resolve, 3000); });
      media.width = image.naturalWidth || 0;
      media.height = image.naturalHeight || 0;
    }
    addMedia(project, media);
    makeRuntime(media);
    imported += 1;
  }
  renderAll();
  setStatus(`已导入 ${imported} 个素材，双击素材或点击 ＋ 加入时间线`);
}

function addMediaToTimeline(mediaId, trackId = null) {
  const media = getMedia(project, mediaId);
  if (!media) return;
  const targetTrack = trackId || (media.type === 'audio' ? 'A1' : 'V1');
  const end = project.clips.filter((clip) => clip.trackId === targetTrack).reduce((max, clip) => Math.max(max, clip.start + clip.duration), 0);
  pushHistory();
  const clip = createClip(media, { trackId: targetTrack, start: end, duration: mediaDuration(media) });
  addClip(project, clip);
  project.playhead = clip.start;
  renderAll();
  seekTo(project.playhead, false);
  setStatus(`已添加「${media.name}」到 ${targetTrack}`);
}

function createDemoWav(seconds = 8) {
  const sampleRate = 22050;
  const count = Math.floor(sampleRate * seconds);
  const buffer = new ArrayBuffer(44 + count * 2);
  const view = new DataView(buffer);
  const write = (offset, text) => { for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i)); };
  write(0, 'RIFF'); view.setUint32(4, 36 + count * 2, true); write(8, 'WAVE'); write(12, 'fmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  write(36, 'data'); view.setUint32(40, count * 2, true);
  for (let i = 0; i < count; i += 1) {
    const t = i / sampleRate;
    const envelope = Math.min(1, t / 0.6, (seconds - t) / 0.8);
    const sample = (Math.sin(2 * Math.PI * 220 * t) + 0.45 * Math.sin(2 * Math.PI * 330 * t) + 0.2 * Math.sin(2 * Math.PI * 440 * t)) * 0.055 * Math.max(0, envelope);
    view.setInt16(44 + i * 2, clamp(sample, -1, 1) * 32767, true);
  }
  return URL.createObjectURL(new Blob([buffer], { type: 'audio/wav' }));
}

function createDemoProject() {
  pause();
  project = createProject({ name: 'Buddy Studio 演示项目' });
  past = []; future = [];
  const bg = addMedia(project, createMedia({ name: '深蓝背景', type: 'color', duration: 8, color: '#142033' }));
  const accent = addMedia(project, createMedia({ name: '青色强调', type: 'color', duration: 3, color: '#1f6f8b' }));
  const textMedia = addMedia(project, createMedia({ name: '字幕', type: 'color', duration: 5, color: '#000000' }));
  const demoAudio = addMedia(project, createMedia({ name: 'Demo 氛围音', type: 'audio', duration: 8, url: createDemoWav(8) }));
  addClip(project, createClip(bg, { trackId: 'V1', start: 0, duration: 8, name: '背景' }));
  addClip(project, createClip(accent, { trackId: 'V2', start: 1.2, duration: 3.2, opacity: 0.28, scale: 0.72, y: 120, fadeIn: 0.5, fadeOut: 0.7, name: '强调色块' }));
  addClip(project, createClip(textMedia, { trackId: 'T1', start: 1, duration: 4.5, text: 'Buddy Studio · 专业剪辑', fontSize: 96, fontColor: '#ffffff', y: -40, name: '主标题' }));
  addClip(project, createClip(textMedia, { trackId: 'T1', start: 5.1, duration: 2.2, text: '多轨 · 关键帧 · 混音 · 导出', fontSize: 54, fontColor: '#9fe8ff', y: 260, name: '副标题', fadeIn: 0.25, fadeOut: 0.35 }));
  addClip(project, createClip(demoAudio, { trackId: 'A1', start: 0, duration: 8, volume: 0.35, fadeIn: 0.5, fadeOut: 0.8, name: '氛围音' }));
  recalculateDuration(project);
  renderAll();
  seekTo(0, false);
  setStatus('演示项目已创建：含四轨画面、字幕与氛围音，可编辑并导出');
}

function renderMediaBin() {
  $('#media-count').textContent = String(project.media.length);
  if (!project.media.length) {
    mediaList.innerHTML = '<div id="media-empty" class="media-empty"><span>▤</span><b>还没有素材</b><small>导入视频、音频或图片<br />也可以先创建演示项目</small></div>';
    return;
  }
  mediaList.innerHTML = '';
  for (const media of project.media) {
    const item = document.createElement('div');
    item.className = 'media-item';
    item.dataset.mediaId = media.id;
    const glyph = media.type === 'video' ? '▶' : media.type === 'audio' ? '♫' : media.type === 'image' ? '▧' : '■';
    const thumb = media.type === 'image'
      ? `<img src="${media.url}" alt="" />`
      : media.type === 'color'
        ? '<span data-color-swatch>■</span>'
        : `<span>${glyph}</span>${media.type === 'audio' ? '<i class="clip-wave"></i>' : ''}`;
    item.innerHTML = `<div class="media-thumb">${thumb}</div><div class="media-info"><div class="media-name"></div><div class="media-meta">${media.type.toUpperCase()} · ${formatTime(mediaDuration(media))}</div></div><button class="mini-btn" type="button" data-add-media="${media.id}" title="加入时间线">＋</button>`;
    item.querySelector('.media-name').textContent = media.name;
    if (media.type === 'color') item.querySelector('[data-color-swatch]').style.color = media.color;
    item.addEventListener('click', (event) => {
      if (event.target.closest('[data-add-media]')) return addMediaToTimeline(media.id);
      $$('.media-item').forEach((el) => el.classList.toggle('is-active', el === item));
    });
    item.addEventListener('dblclick', () => addMediaToTimeline(media.id));
    mediaList.appendChild(item);
  }
}

function renderTrackHeaders() {
  $('#track-headers-list').innerHTML = TRACKS.map((track) => `<div class="track-header"><i></i><b>${track.name}</b><small>${track.id}</small></div>`).join('');
  $$('#track-headers-list .track-header').forEach((row, index) => { row.querySelector('i').style.background = TRACKS[index].color; });
}

function timelineWidth() {
  return Math.max(760, project.duration * pps + 240, timelineLanes.clientWidth || 760);
}

function renderTimeline() {
  const width = timelineWidth();
  $('#timeline-content').style.width = `${width + 104}px`;
  timelineLanes.style.width = `${width}px`;
  const ticks = Math.ceil(width / pps) + 1;
  const interval = pps >= 140 ? 1 : pps >= 70 ? 2 : pps >= 35 ? 5 : 10;
  ruler.innerHTML = '';
  for (let second = 0; second <= ticks + interval; second += interval) {
    const tick = document.createElement('span');
    tick.className = 'ruler-tick';
    tick.style.left = `${second * pps}px`;
    tick.textContent = formatTime(second);
    ruler.appendChild(tick);
  }
  trackLanes.innerHTML = TRACKS.map((track) => `<div class="track-lane" data-track="${track.id}"></div>`).join('');
  for (const clip of project.clips) {
    const lane = trackLanes.querySelector(`[data-track="${clip.trackId}"]`);
    if (!lane) continue;
    const track = TRACKS.find((item) => item.id === clip.trackId);
    const el = document.createElement('div');
    el.className = `timeline-clip${clip.id === project.selectedClipId ? ' is-selected' : ''}`;
    el.dataset.clipId = clip.id;
    el.style.left = `${clip.start * pps}px`;
    el.style.width = `${Math.max(8, clip.duration * pps)}px`;
    el.style.background = track.color;
    el.style.opacity = String(0.72 + clip.opacity * 0.28);
    const frames = Object.values(clip.keyframes).flat();
    el.innerHTML = `<span class="clip-label"></span>${clip.trackId === 'A1' ? '<i class="clip-wave"></i>' : ''}<i class="clip-handle left"></i><i class="clip-handle right"></i>`;
    el.querySelector('.clip-label').textContent = clip.name;
    for (const frame of frames) {
      const marker = document.createElement('i');
      marker.className = 'clip-keyframe';
      marker.style.left = `${frame.t * pps}px`;
      el.appendChild(marker);
    }
    lane.appendChild(el);
  }
  playheadEl.style.left = `${project.playhead * pps}px`;
  $('#timeline-duration').textContent = formatTime(project.duration);
  $('#clip-status').textContent = `${project.clips.length} 个片段`;
}

function renderInspector() {
  const clip = getClip(project);
  $('#inspector-empty').classList.toggle('is-hidden', Boolean(clip));
  $('#inspector-content').classList.toggle('is-hidden', !clip);
  $('#inspector-type').textContent = clip ? clip.trackId : '未选择';
  if (!clip) return;
  $('#clip-name').value = clip.name;
  $('#clip-start').value = clip.start.toFixed(2);
  $('#clip-duration').value = clip.duration.toFixed(2);
  $('#clip-in').value = clip.inPoint.toFixed(2);
  $('#clip-speed').value = String(clip.speed);
  $('#clip-reverse').checked = clip.reverse;
  $('#clip-opacity').value = String(Math.round(clip.opacity * 100));
  $('#clip-opacity-label').textContent = `${Math.round(clip.opacity * 100)}%`;
  $('#clip-scale').value = String(Math.round(clip.scale * 100));
  $('#clip-scale-label').textContent = `${Math.round(clip.scale * 100)}%`;
  $('#clip-x').value = String(Math.round(clip.x));
  $('#clip-y').value = String(Math.round(clip.y));
  $('#clip-volume').value = String(Math.round(clip.volume * 100));
  $('#clip-volume-label').textContent = `${Math.round(clip.volume * 100)}%`;
  $('#clip-muted').checked = clip.muted;
  $('#clip-fade-in').value = clip.fadeIn.toFixed(2);
  $('#clip-fade-out').value = clip.fadeOut.toFixed(2);
  $('#clip-text').value = clip.text;
  $('#clip-font-size').value = String(clip.fontSize);
  $('#clip-font-color').value = clip.fontColor;
  const frames = [];
  for (const [property, list] of Object.entries(clip.keyframes)) {
    for (const frame of list) frames.push(`<div class="keyframe-item"><span>${property} · ${frame.t.toFixed(2)}s = ${frame.v.toFixed(2)}</span><button type="button" data-remove-kf="${property}:${frame.t}" title="删除关键帧">×</button></div>`);
  }
  $('#keyframe-list').innerHTML = frames.join('') || '<small class="keyframe-empty">暂无关键帧</small>';
  $('#split-btn').disabled = false;
  $('#duplicate-btn').disabled = false;
  $('#delete-btn').disabled = false;
}

function updateSelectionUI() {
  $$('.timeline-clip').forEach((el) => el.classList.toggle('is-selected', el.dataset.clipId === project.selectedClipId));
  renderInspector();
}

function renderProjectMeta() {
  $('#project-name').textContent = project.name;
  $('#project-summary').textContent = `${project.width}×${project.height} · ${project.fps}fps`;
  $('#preview-quality').textContent = `${project.width} × ${project.height}`;
  $('#export-btn').disabled = project.clips.length === 0;
  $('#play-btn').disabled = project.duration <= 0 || exporting;
  $('#empty-hint').classList.toggle('is-hidden', project.clips.length > 0);
  $('#timeline-zoom-label').textContent = `${pps} px/s`;
}

function renderAll() {
  renderMediaBin();
  renderTimeline();
  renderInspector();
  renderProjectMeta();
  updateHistoryUI();
  updateTransport();
}

function drawMediaTo(target, media, item, clip, evaluated, width, height) {
  const scaleX = width / project.width;
  const scaleY = height / project.height;
  target.save();
  target.globalAlpha = clamp(evaluated.opacity, 0, 1);
  target.translate(width / 2 + evaluated.x * scaleX, height / 2 + evaluated.y * scaleY);
  target.scale(evaluated.scale, evaluated.scale);
  if (media.type === 'color') {
    target.fillStyle = media.color;
    target.fillRect(-width / 2 / Math.max(0.1, evaluated.scale), -height / 2 / Math.max(0.1, evaluated.scale), width / evaluated.scale, height / evaluated.scale);
  } else if (media.type === 'image' && item?.ready) {
    const fit = Math.min(width / item.el.naturalWidth, height / item.el.naturalHeight);
    const w = item.el.naturalWidth * fit;
    const h = item.el.naturalHeight * fit;
    target.drawImage(item.el, -w / 2, -h / 2, w, h);
  } else if (media.type === 'video' && item?.ready && item.el.readyState >= 2) {
    const vw = item.el.videoWidth || project.width;
    const vh = item.el.videoHeight || project.height;
    const fit = Math.min(width / vw, height / vh);
    const w = vw * fit;
    const h = vh * fit;
    target.drawImage(item.el, -w / 2, -h / 2, w, h);
  }
  target.restore();
}

function drawTextTo(target, clip, evaluated, width, height) {
  target.save();
  target.globalAlpha = clamp(evaluated.opacity, 0, 1);
  target.translate(width / 2 + evaluated.x * (width / project.width), height / 2 + evaluated.y * (height / project.height));
  target.scale(evaluated.scale, evaluated.scale);
  target.font = `700 ${clip.fontSize * (height / project.height)}px "Microsoft YaHei", sans-serif`;
  target.textAlign = 'center';
  target.textBaseline = 'middle';
  target.lineJoin = 'round';
  target.shadowColor = 'rgba(0,0,0,.72)';
  target.shadowBlur = 12;
  target.strokeStyle = 'rgba(0,0,0,.45)';
  target.lineWidth = Math.max(2, clip.fontSize * 0.045);
  const lines = clip.text.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const y = (i - (lines.length - 1) / 2) * clip.fontSize * 1.25 * (height / project.height);
    target.strokeText(lines[i], 0, y);
    target.fillStyle = clip.fontColor;
    target.fillText(lines[i], 0, y);
  }
  target.restore();
}

function drawProjectTo(target, width, height, at) {
  target.save();
  target.setTransform(1, 0, 0, 1, 0, 0);
  target.fillStyle = '#000000';
  target.fillRect(0, 0, width, height);
  target.restore();
  for (const trackId of ['V1', 'V2']) {
    for (const clip of clipsAt(project, at, trackId)) {
      const media = getMedia(project, clip.mediaId);
      if (!media) continue;
      const item = makeRuntime(media);
      drawMediaTo(target, media, item, clip, evaluateClip(clip, at), width, height);
    }
  }
  for (const clip of clipsAt(project, at, 'T1')) drawTextTo(target, clip, evaluateClip(clip, at), width, height);
}

function drawPreview() { drawProjectTo(ctx, canvas.width, canvas.height, project.playhead); }

function waitForSeek(element, target, timeout = 1200) {
  return new Promise((resolve) => {
    if (Math.abs(element.currentTime - target) < 0.025) return resolve();
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      element.removeEventListener('seeked', finish);
      window.clearTimeout(timer);
      resolve();
    };
    const timer = window.setTimeout(finish, timeout);
    element.addEventListener('seeked', finish);
    try { element.currentTime = target; } catch (_) { finish(); }
  });
}

async function seekTo(at, wait = true) {
  project.playhead = clamp(Number(at) || 0, 0, project.duration);
  pauseMedia();
  const waits = [];
  for (const clip of clipsAt(project, project.playhead)) {
    if (!['V1', 'V2', 'A1'].includes(clip.trackId)) continue;
    const media = getMedia(project, clip.mediaId);
    const item = media && makeRuntime(media);
    if (!item || !item.el || !['video', 'audio'].includes(item.type)) continue;
    const target = sourceTime(clip, project.playhead);
    item.el.playbackRate = clip.speed;
    if (wait) waits.push(waitForSeek(item.el, target));
    else item.el.currentTime = target;
  }
  if (waits.length) await Promise.all(waits);
  syncAudio(project.playhead, false);
  drawPreview();
  updateTransport();
}

function syncAudio(at, audible) {
  const activeIds = new Set();
  for (const clip of clipsAt(project, at)) {
    if (!['V1', 'V2', 'A1'].includes(clip.trackId)) continue;
    const media = getMedia(project, clip.mediaId);
    const item = media && makeRuntime(media);
    if (!item || !item.el || !item.__buddyAudioGain) continue;
    activeIds.add(media.id);
    // previewMuted 只管扬声器预览：导出/导出探针必须忽略它，否则用户静音预览后
    // 导出的 WebM 会整轨无声（实测体积 2766→1868 字节）。clip.muted 仍要遵守。
    const muted = clip.muted || (!exporting && !probingAudio && previewMuted);
    const gain = muted ? 0 : clip.volume * fadeOpacity(clip, at);
    item.__buddyAudioGain.gain.value = audible ? gain : 0;
  }
  for (const [id, item] of runtime) {
    if (!activeIds.has(id) && item.__buddyAudioGain) item.__buddyAudioGain.gain.value = 0;
  }
}

function syncMedia(at, shouldPlay) {
  const active = new Set();
  for (const clip of clipsAt(project, at)) {
    if (!['V1', 'V2', 'A1'].includes(clip.trackId)) continue;
    const media = getMedia(project, clip.mediaId);
    const item = media && makeRuntime(media);
    if (!item || !item.el || !['video', 'audio'].includes(item.type)) continue;
    active.add(media.id);
    const target = sourceTime(clip, at);
    item.el.playbackRate = clip.speed;
    item.el.muted = false;
    if (clip.reverse) {
      item.el.pause();
      if (Math.abs(item.el.currentTime - target) > 0.045) item.el.currentTime = target;
    } else {
      if (Math.abs(item.el.currentTime - target) > 0.18) item.el.currentTime = target;
      if (shouldPlay && item.el.paused) item.el.play().catch(() => {});
      if (!shouldPlay) item.el.pause();
    }
  }
  for (const [id, item] of runtime) {
    if (!active.has(id) && item.el && ['video', 'audio'].includes(item.type)) item.el.pause();
  }
  syncAudio(at, shouldPlay);
}

function pauseMedia() {
  for (const item of runtime.values()) {
    if (item.el && ['video', 'audio'].includes(item.type)) item.el.pause();
  }
  syncAudio(project.playhead, false);
}

function updateTransport() {
  $('#time-label').textContent = `${formatTime(project.playhead, true, project.fps)} / ${formatTime(project.duration, true, project.fps)}`;
  $('#play-btn').textContent = playing ? '❚❚' : '▶';
  playheadEl.style.left = `${project.playhead * pps}px`;
}

function play() {
  if (project.duration <= 0 || exporting) return;
  ensureAudioContext()?.resume();
  if (project.playhead >= project.duration - 0.001) project.playhead = 0;
  playing = true;
  playStartWall = performance.now();
  playStartTimeline = project.playhead;
  syncMedia(project.playhead, true);
  $('#preview-status').textContent = '播放中';
  const tick = () => {
    if (!playing) return;
    const at = playStartTimeline + (performance.now() - playStartWall) / 1000;
    if (at >= project.duration) {
      project.playhead = project.duration;
      pause();
      drawPreview();
      updateTransport();
      return;
    }
    project.playhead = at;
    syncMedia(at, true);
    drawPreview();
    updateTransport();
    rafId = requestAnimationFrame(tick);
  };
  cancelAnimationFrame(rafId);
  rafId = requestAnimationFrame(tick);
}

function pause() {
  if (!playing) return;
  playing = false;
  cancelAnimationFrame(rafId);
  pauseMedia();
  $('#preview-status').textContent = '已暂停';
  updateTransport();
}

function togglePlay() { playing ? pause() : play(); }

function selectClip(id) {
  project.selectedClipId = id;
  updateSelectionUI();
}

function splitSelected() {
  const clip = getClip(project);
  if (!clip) return setStatus('请先选择片段');
  try {
    pushHistory();
    splitClip(project, clip.id, project.playhead);
    renderAll();
    setStatus('片段已在播放头处分割');
  } catch (error) { setStatus(error.message); }
}

function duplicateSelected() {
  try { pushHistory(); duplicateClip(project); renderAll(); setStatus('已复制片段'); }
  catch (error) { setStatus(error.message); }
}

function deleteSelected() {
  if (!getClip(project)) return;
  pushHistory();
  removeClip(project);
  renderAll();
  seekTo(project.playhead, false);
  setStatus('片段已删除');
}

function updateSelected(patch) {
  const clip = getClip(project);
  if (!clip) return;
  updateClip(project, clip.id, patch);
  renderTimeline();
  renderProjectMeta();
  drawPreview();
}

function addSelectedKeyframe(property) {
  const clip = getClip(project);
  if (!clip) return;
  pushHistory();
  const evaluated = evaluateClip(clip, project.playhead);
  addKeyframe(project, clip.id, property, project.playhead, evaluated[property]);
  renderTimeline();
  renderInspector();
  setStatus(`已添加 ${property} 关键帧`);
}

// ───────────────────────── 时间线交互 ─────────────────────────
trackLanes.addEventListener('pointerdown', (event) => {
  const clipEl = event.target.closest('.timeline-clip');
  if (!clipEl) return;
  event.preventDefault();
  const clip = getClip(project, clipEl.dataset.clipId);
  if (!clip) return;
  selectClip(clip.id);
  pushHistory();
  const edge = event.target.closest('.clip-handle') ? (event.target.classList.contains('left') ? 'left' : 'right') : null;
  drag = { id: clip.id, startX: event.clientX, startY: event.clientY, origStart: clip.start, origDuration: clip.duration, origTrack: clip.trackId, edge, moved: false };
  document.body.style.cursor = edge ? 'ew-resize' : 'grabbing';
});

document.addEventListener('pointermove', (event) => {
  if (!drag) return;
  const clip = getClip(project, drag.id);
  if (!clip) return;
  const delta = (event.clientX - drag.startX) / pps;
  drag.moved = true;
  if (drag.edge) {
    if (drag.edge === 'left') {
      const latest = drag.origStart + drag.origDuration - 0.1;
      const next = clamp(snapTimeEnabled(drag.origStart + delta, snapCandidates(drag.id)), 0, latest);
      trimClip(project, clip.id, 'left', next);
    } else {
      trimClip(project, clip.id, 'right', Math.max(clip.start + 0.1, snapTimeEnabled(drag.origStart + drag.origDuration + delta, snapCandidates(drag.id))));
    }
  } else {
    const laneRect = trackLanes.getBoundingClientRect();
    const laneIndex = clamp(Math.floor((event.clientY - laneRect.top) / 46), 0, TRACKS.length - 1);
    const trackId = TRACKS[laneIndex].id;
    try {
      moveClip(project, clip.id, snapTimeEnabled(drag.origStart + delta, snapCandidates(drag.id)), trackId);
    } catch (error) {
      setStatus(error.message);
      return;
    }
  }
  renderTimeline();
  renderInspector();
  renderProjectMeta();
  updateTransport();
  drawPreview();
});

document.addEventListener('pointerup', () => {
  if (!drag) return;
  drag = null;
  document.body.style.cursor = '';
  renderAll();
});

function snapCandidates(excludeId = null) {
  const values = [0, project.playhead];
  for (const clip of project.clips) {
    if (clip.id === excludeId) continue;
    values.push(clip.start, clip.start + clip.duration);
  }
  return values;
}

ruler.addEventListener('pointerdown', (event) => {
  event.preventDefault();
  pause();
  scrub = true;
  const update = (clientX) => {
    const rect = timelineLanes.getBoundingClientRect();
    seekTo((clientX - rect.left) / pps, false);
  };
  update(event.clientX);
  const move = (e) => update(e.clientX);
  const up = () => { scrub = false; document.removeEventListener('pointermove', move); document.removeEventListener('pointerup', up); };
  document.addEventListener('pointermove', move);
  document.addEventListener('pointerup', up);
});

function setTimelineZoom(next) {
  pps = clamp(Math.round(next), MIN_PPS, MAX_PPS);
  $('#timeline-zoom').value = String(pps);
  renderTimeline();
  renderProjectMeta();
  updateTransport();
}
$('#timeline-zoom').addEventListener('input', (event) => setTimelineZoom(Number(event.target.value)));
$('#timeline-zoom-in').addEventListener('click', () => setTimelineZoom(pps * 1.25));
$('#timeline-zoom-out').addEventListener('click', () => setTimelineZoom(pps / 1.25));
$('#snap-btn').addEventListener('click', () => { snapping = !snapping; $('#snap-btn').classList.toggle('is-active', snapping); setStatus(snapping ? '吸附已开启' : '吸附已关闭'); });
// 关闭吸附时保留原始时间，开启时吸附到播放头与片段边缘。
function snapTimeEnabled(time, candidates, threshold = 0.12) { return snapping ? snapTime(time, candidates, threshold) : Number(time) || 0; }

/**
 * 在播放头一键添加字幕片段。
 *
 * 原来字幕轨道只能通过「演示项目」间接看到，用户自己导入素材后没有入口，
 * 看起来像字幕功能不存在。这里提供显式入口，并在右侧检查器直接选中它。
 */
function addTextClipAtPlayhead() {
  pushHistory();
  const media = project.media.find((item) => item.name === '字幕' && item.type === 'color')
    || addMedia(project, createMedia({ name: '字幕', type: 'color', duration: 5, color: '#000000' }));
  const start = clamp(project.playhead, 0, Math.max(0, project.duration));
  const clip = createClip(media, {
    trackId: 'T1', start, duration: 3, text: '在此输入字幕', fontSize: 72, fontColor: '#ffffff', name: '新字幕'
  });
  addClip(project, clip);
  recalculateDuration(project);
  project.selectedClipId = clip.id;
  renderAll();
  setStatus('已添加字幕：右侧「字幕」区可直接改文字、字号和颜色');
}

// ───────────────────────── 检查器事件 ─────────────────────────
$('#inspector-content').addEventListener('focusin', () => {
  if (!inspectorEditing) { pushHistory(); inspectorEditing = true; }
});
$('#inspector-content').addEventListener('focusout', () => { inspectorEditing = false; });
const inspectorBindings = [
  ['clip-name', 'change', (el) => ({ name: el.value })],
  ['clip-start', 'change', (el) => ({ start: Number(el.value) })],
  ['clip-duration', 'change', (el) => ({ duration: Number(el.value) })],
  ['clip-in', 'change', (el) => ({ inPoint: Number(el.value) })],
  ['clip-speed', 'change', (el) => ({ speed: Number(el.value) })],
  ['clip-reverse', 'change', (el) => ({ reverse: el.checked })],
  ['clip-opacity', 'input', (el) => ({ opacity: Number(el.value) / 100 })],
  ['clip-scale', 'input', (el) => ({ scale: Number(el.value) / 100 })],
  ['clip-x', 'change', (el) => ({ x: Number(el.value) })],
  ['clip-y', 'change', (el) => ({ y: Number(el.value) })],
  ['clip-volume', 'input', (el) => ({ volume: Number(el.value) / 100 })],
  ['clip-muted', 'change', (el) => ({ muted: el.checked })],
  ['clip-fade-in', 'change', (el) => ({ fadeIn: Number(el.value) })],
  ['clip-fade-out', 'change', (el) => ({ fadeOut: Number(el.value) })],
  ['clip-text', 'input', (el) => ({ text: el.value })],
  ['clip-font-size', 'change', (el) => ({ fontSize: Number(el.value) })],
  ['clip-font-color', 'change', (el) => ({ fontColor: el.value })]
];
for (const [id, eventName, patch] of inspectorBindings) {
  $(`#${id}`).addEventListener(eventName, (event) => {
    updateSelected(patch(event.target));
    if (id === 'clip-opacity') $('#clip-opacity-label').textContent = `${event.target.value}%`;
    if (id === 'clip-scale') $('#clip-scale-label').textContent = `${event.target.value}%`;
    if (id === 'clip-volume') $('#clip-volume-label').textContent = `${event.target.value}%`;
  });
}
$$('.kf-btn').forEach((button) => button.addEventListener('click', () => addSelectedKeyframe(button.dataset.kf)));
$('#keyframe-list').addEventListener('click', (event) => {
  const button = event.target.closest('[data-remove-kf]');
  if (!button) return;
  const [property, time] = button.dataset.removeKf.split(':');
  const clip = getClip(project);
  if (!clip) return;
  pushHistory();
  clip.keyframes[property] = clip.keyframes[property].filter((frame) => Math.abs(frame.t - Number(time)) > 0.001);
  renderTimeline();
  renderInspector();
});

// ───────────────────────── 导出 ─────────────────────────
function pickMime() {
  for (const mime of ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']) {
    if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(mime)) return mime;
  }
  return '';
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

async function exportProject() {
  if (exporting) {
    exportCancelled = true;
    setStatus('正在取消导出…');
    return;
  }
  if (!project.clips.length) return setStatus('时间线为空，无法导出');
  pause();
  exporting = true;
  exportCancelled = false;
  $('#export-btn').textContent = '取消导出';
  $('#export-btn').classList.add('is-busy');
  $('#export-overlay').classList.remove('is-hidden');
  $('#export-title').textContent = '正在实时渲染';
  $('#export-percent').textContent = '0%';
  $('#export-progress-bar').style.width = '0%';
  renderProjectMeta();
  const [width, height] = $('#resolution-select').value.split('x').map(Number);
  const fps = Number($('#fps-select').value) || 30;
  const output = document.createElement('canvas');
  output.width = width; output.height = height;
  const outputCtx = output.getContext('2d');
  const stream = output.captureStream(fps);
  const ac = ensureAudioContext();
  if (ac) {
    await ac.resume();
    previewGain.gain.value = 0;
    for (const track of streamDestination.stream.getAudioTracks()) stream.addTrack(track);
  }
  const mime = pickMime();
  const recorder = mime ? new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: width >= 3840 ? 24000000 : width >= 1920 ? 12000000 : 6000000 }) : new MediaRecorder(stream);
  const chunks = [];
  recorder.ondataavailable = (event) => { if (event.data && event.data.size) chunks.push(event.data); };
  const stopped = new Promise((resolve) => { recorder.onstop = resolve; });
  let raf = 0;
  try {
    await seekTo(0, true);
    recorder.start(250);
    const startWall = performance.now();
    syncMedia(0, true);
    await new Promise((resolve) => {
      const tick = () => {
        if (exportCancelled) return resolve();
        const at = (performance.now() - startWall) / 1000;
        const current = Math.min(at, project.duration);
        project.playhead = current;
        syncMedia(current, true);
        drawProjectTo(outputCtx, width, height, current);
        const percent = Math.round((current / project.duration) * 100);
        $('#export-percent').textContent = `${percent}%`;
        $('#export-progress-bar').style.width = `${percent}%`;
        updateTransport();
        if (at >= project.duration) return resolve();
        raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
    });
    recorder.stop();
    await stopped;
    if (exportCancelled) throw new Error('EXPORT_CANCELLED');
    const blob = new Blob(chunks, { type: 'video/webm' });
    if (!blob.size) throw new Error('empty');
    $('#export-title').textContent = '正在保存文件';
    $('#export-percent').textContent = '100%';
    const dataUrl = await blobToDataUrl(blob);
    const result = await window.buddyAPI.toolSave({ tool: 'video', dataUrl, suggestedName: 'Buddy-Studio-剪辑.webm' });
    if (result && result.ok) {
      const data = result.data;
      setStatus(data && data.path ? `已保存：${data.name}` : '已取消保存');
    } else {
      setStatus((result && result.error && result.error.message) || '保存失败');
    }
  } catch (error) {
    if (error.message === 'EXPORT_CANCELLED') setStatus('导出已取消');
    else setStatus(`导出失败：${error.message || '请重试'}`);
  } finally {
    cancelAnimationFrame(raf);
    exporting = false;
    exportCancelled = false;
    if (previewGain) previewGain.gain.value = 1;
    pauseMedia();
    $('#export-overlay').classList.add('is-hidden');
    $('#export-btn').textContent = '导出 WebM';
    $('#export-btn').classList.remove('is-busy');
    renderProjectMeta();
    seekTo(project.playhead, false);
  }
}

// ───────────────────────── 全局事件 ─────────────────────────
$('#video-file').addEventListener('change', (event) => { importFiles(event.target.files); event.target.value = ''; });
$('#pick-btn').addEventListener('click', () => $('#video-file').click());
$('#demo-btn').addEventListener('click', createDemoProject);
$('#undo-btn').addEventListener('click', undo);
$('#redo-btn').addEventListener('click', redo);
$('#split-btn').addEventListener('click', splitSelected);
$('#add-text-btn').addEventListener('click', addTextClipAtPlayhead);
$('#duplicate-btn').addEventListener('click', duplicateSelected);
$('#delete-btn').addEventListener('click', deleteSelected);
$('#play-btn').addEventListener('click', togglePlay);
$('#go-start').addEventListener('click', () => { pause(); seekTo(0, true); });
$('#go-end').addEventListener('click', () => { pause(); seekTo(project.duration, true); });
$('#prev-frame').addEventListener('click', () => { pause(); seekTo(project.playhead - 1 / project.fps, true); });
$('#next-frame').addEventListener('click', () => { pause(); seekTo(project.playhead + 1 / project.fps, true); });
$('#mute-preview').addEventListener('click', () => { previewMuted = !previewMuted; $('#mute-preview').classList.toggle('is-active', previewMuted); syncAudio(project.playhead, playing); });
$('#export-btn').addEventListener('click', exportProject);

mediaList.addEventListener('dragover', (event) => { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; });
mediaList.addEventListener('drop', (event) => { event.preventDefault(); importFiles(event.dataTransfer.files); });

window.addEventListener('keydown', (event) => {
  const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || '');
  if (typing) return;
  const key = event.key.toLowerCase();
  if (event.code === 'Space') { event.preventDefault(); togglePlay(); return; }
  if ((event.ctrlKey || event.metaKey) && key === 'z') { event.preventDefault(); event.shiftKey ? redo() : undo(); return; }
  if ((event.ctrlKey || event.metaKey) && key === 'y') { event.preventDefault(); redo(); return; }
  if ((event.ctrlKey || event.metaKey) && key === 'd') { event.preventDefault(); duplicateSelected(); return; }
  if (key === 's') splitSelected();
  if (key === 't') addTextClipAtPlayhead();
  if (event.key === 'Delete' || event.key === 'Backspace') deleteSelected();
  if (event.key === 'ArrowLeft') { event.preventDefault(); pause(); seekTo(project.playhead - (event.shiftKey ? 1 : 1 / project.fps), true); }
  if (event.key === 'ArrowRight') { event.preventDefault(); pause(); seekTo(project.playhead + (event.shiftKey ? 1 : 1 / project.fps), true); }
  if (event.key === 'Home') { event.preventDefault(); pause(); seekTo(0, true); }
  if (event.key === 'End') { event.preventDefault(); pause(); seekTo(project.duration, true); }
  if (event.key === '=' || event.key === '+') setTimelineZoom(pps * 1.2);
  if (event.key === '-') setTimelineZoom(pps / 1.2);
});

window.addEventListener('resize', () => { renderTimeline(); updateTransport(); });

async function exportProbe(durationMs = 600) {
  pause();
  probingAudio = true;
  try {
  const probe = document.createElement('canvas');
  probe.width = 640; probe.height = 360;
  const probeCtx = probe.getContext('2d');
  const stream = probe.captureStream(30);
  const ac = ensureAudioContext();
  if (ac) {
    await ac.resume().catch(() => {});
    previewGain.gain.value = 0;
    for (const track of streamDestination.stream.getAudioTracks()) stream.addTrack(track);
  }
  const mime = pickMime();
  const recorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
  const chunks = [];
  recorder.ondataavailable = (event) => { if (event.data && event.data.size) chunks.push(event.data); };
  const stopped = new Promise((resolve) => { recorder.onstop = resolve; });
  await seekTo(0, true);
  recorder.start(100);
  const start = performance.now();
  await new Promise((resolve) => {
    const tick = () => {
      const at = Math.min(project.duration, (performance.now() - start) / 1000);
      syncMedia(at, true);
      drawProjectTo(probeCtx, probe.width, probe.height, at);
      if (performance.now() - start >= durationMs || at >= project.duration) return resolve();
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  recorder.stop();
  await stopped;
  pauseMedia();
  if (previewGain) previewGain.gain.value = 1;
  const blob = new Blob(chunks, { type: 'video/webm' });
  return { size: blob.size, mime: recorder.mimeType, width: probe.width, height: probe.height, audioTracks: stream.getAudioTracks().length };
  } finally { probingAudio = false; }
}

// ───────────────────────── QA 钩子与初始化 ─────────────────────────
window.__buddyVideo = {
  version: '3.7.0',
  state: () => ({
    name: project.name, duration: project.duration, playhead: project.playhead, mediaCount: project.media.length,
    clipCount: project.clips.length, selectedClipId: project.selectedClipId, playing, exporting,
    tracks: TRACKS.map((track) => ({ id: track.id, clips: project.clips.filter((clip) => clip.trackId === track.id).length })),
    clips: project.clips.map((clip) => ({ id: clip.id, name: clip.name, trackId: clip.trackId, start: clip.start, duration: clip.duration, keyframes: Object.values(clip.keyframes).flat().length }))
  }),
  project: () => cloneProject(project),
  createDemo: createDemoProject,
  addTextClip: (text = 'QA 字幕', start = 0, duration = 3) => {
    const media = project.media.find((item) => item.name === '字幕') || addMedia(project, createMedia({ name: '字幕', type: 'color', duration: 5 }));
    pushHistory();
    addClip(project, createClip(media, { trackId: 'T1', start, duration, text, name: text }));
    renderAll();
    seekTo(start, false);
  },
  select: selectClip,
  split: splitSelected,
  seek: (time) => seekTo(time, true),
  play,
  pause,
  addKeyframe: (property) => addSelectedKeyframe(property),
  exportProbe,
  canvasStats: () => {
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let lit = 0;
    for (let i = 0; i < data.length; i += 64) if (data[i] + data[i + 1] + data[i + 2] > 30) lit += 1;
    return { width: canvas.width, height: canvas.height, lit };
  }
};

canvas.width = 960;
canvas.height = 540;
renderTrackHeaders();
renderAll();
drawPreview();

(function bindUiWinbar() {
  if (typeof document.querySelector !== 'function') return;
  const bar = document.querySelector('.ui-winbar');
  if (!bar || !window.buddyAPI || typeof window.buddyAPI.companionAction !== 'function') return;
  const target = bar.dataset.win || 'companion';
  const ctl = (action) => {
    try {
      const result = window.buddyAPI.companionAction(action, { target });
      if (result && typeof result.catch === 'function') result.catch(() => {});
    } catch (_) { /* 测试环境静默降级 */ }
  };
  bar.querySelector('.ui-win-min')?.addEventListener('click', () => ctl('windowMin'));
  bar.querySelector('.ui-win-max')?.addEventListener('click', () => ctl('windowMax'));
  bar.querySelector('.ui-win-close')?.addEventListener('click', () => window.close());
})();
