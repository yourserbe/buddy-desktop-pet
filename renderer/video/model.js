/** 剪辑器纯数据模型：多轨项目、片段编辑、关键帧与时间计算，不依赖 DOM。 */

export const TRACKS = Object.freeze([
  { id: 'V2', name: '视频 2', type: 'video', color: '#8b7cff' },
  { id: 'V1', name: '视频 1', type: 'video', color: '#5cc8ff' },
  { id: 'T1', name: '字幕', type: 'text', color: '#f4d35e' },
  { id: 'A1', name: '音频', type: 'audio', color: '#6fd8a8' }
]);
export const TRACK_IDS = Object.freeze(TRACKS.map((track) => track.id));
export const MEDIA_TYPES = Object.freeze(['video', 'audio', 'image', 'color']);
const MIN_CLIP = 0.1;

let sequence = 0;
export function nextId(prefix = 'clip') {
  sequence += 1;
  return `${prefix}-${Date.now().toString(36)}-${sequence.toString(36)}`;
}

export function clamp(value, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

function mediaDuration(media) {
  return Math.max(0.1, Number(media.duration) || 5);
}

export function createProject(options = {}) {
  return {
    name: options.name || '未命名项目',
    width: options.width || 1920,
    height: options.height || 1080,
    fps: options.fps || 30,
    media: [],
    clips: [],
    selectedClipId: null,
    playhead: 0,
    duration: 0
  };
}

export function createMedia(input = {}) {
  const type = MEDIA_TYPES.includes(input.type) ? input.type : 'video';
  return {
    id: input.id || nextId('media'),
    name: String(input.name || '未命名素材').slice(0, 120),
    type,
    url: input.url || '',
    duration: clamp(input.duration ?? (type === 'image' || type === 'color' ? 5 : 0), 0, 36000),
    width: Number(input.width) || 0,
    height: Number(input.height) || 0,
    color: input.color || '#18202c'
  };
}

export function createClip(media, options = {}) {
  const trackId = options.trackId || (media.type === 'audio' ? 'A1' : 'V1');
  const inPoint = clamp(options.inPoint ?? 0, 0, Math.max(0, media.duration - MIN_CLIP));
  const speed = clamp(options.speed ?? 1, 0.1, 4);
  const maxDuration = media.type === 'video' || media.type === 'audio'
    ? Math.max(MIN_CLIP, (mediaDuration(media) - inPoint) / speed)
    : 36000;
  const duration = clamp(options.duration ?? media.duration ?? 5, MIN_CLIP, maxDuration);
  return {
    id: options.id || nextId(),
    mediaId: media.id,
    trackId,
    name: options.name || media.name,
    start: clamp(options.start ?? 0, 0, 36000),
    duration,
    inPoint,
    speed,
    reverse: options.reverse === true,
    volume: clamp(options.volume ?? 1, 0, 2),
    muted: options.muted === true,
    opacity: clamp(options.opacity ?? 1, 0, 1),
    scale: clamp(options.scale ?? 1, 0.1, 4),
    x: clamp(options.x ?? 0, -3000, 3000),
    y: clamp(options.y ?? 0, -3000, 3000),
    fadeIn: clamp(options.fadeIn ?? 0, 0, duration),
    fadeOut: clamp(options.fadeOut ?? 0, 0, duration),
    text: String(options.text ?? ''),
    fontSize: clamp(options.fontSize ?? 72, 8, 400),
    fontColor: options.fontColor || '#ffffff',
    keyframes: {
      opacity: Array.isArray(options.keyframes?.opacity) ? options.keyframes.opacity.map(normalizeKeyframe) : [],
      scale: Array.isArray(options.keyframes?.scale) ? options.keyframes.scale.map(normalizeKeyframe) : [],
      x: Array.isArray(options.keyframes?.x) ? options.keyframes.x.map(normalizeKeyframe) : [],
      y: Array.isArray(options.keyframes?.y) ? options.keyframes.y.map(normalizeKeyframe) : []
    }
  };
}

function normalizeKeyframe(frame) {
  return { t: clamp(Number(frame.t) || 0, 0, 36000), v: Number(frame.v) || 0 };
}

export function cloneProject(project) {
  return JSON.parse(JSON.stringify(project));
}

export function addMedia(project, input) {
  const media = input.id ? input : createMedia(input);
  if (!project.media.some((item) => item.id === media.id)) project.media.push(media);
  return media;
}

function trackAccepts(trackId, media) {
  if (trackId === 'A1') return media.type === 'audio';
  if (trackId === 'T1') return media.type === 'color' || media.type === 'image';
  return media.type === 'video' || media.type === 'image' || media.type === 'color';
}

export function addClip(project, clip) {
  if (!TRACK_IDS.includes(clip.trackId)) throw new Error('未知轨道');
  const media = project.media.find((item) => item.id === clip.mediaId);
  if (!media) throw new Error('素材不存在');
  if (!trackAccepts(clip.trackId, media)) throw new Error('素材类型与轨道不兼容');
  project.clips.push(clip);
  project.selectedClipId = clip.id;
  recalculateDuration(project);
  return clip;
}

export function getClip(project, id = project.selectedClipId) {
  return project.clips.find((clip) => clip.id === id) || null;
}

export function getMedia(project, id) {
  return project.media.find((media) => media.id === id) || null;
}

export function removeClip(project, id = project.selectedClipId) {
  const index = project.clips.findIndex((clip) => clip.id === id);
  if (index < 0) return false;
  project.clips.splice(index, 1);
  if (project.selectedClipId === id) project.selectedClipId = project.clips[index]?.id || project.clips[index - 1]?.id || null;
  recalculateDuration(project);
  return true;
}

export function splitClip(project, id, at) {
  const clip = getClip(project, id);
  if (!clip) throw new Error('片段不存在');
  const local = Number(at) - clip.start;
  if (local < MIN_CLIP || local > clip.duration - MIN_CLIP) throw new Error('播放头需位于片段内部');
  const right = cloneProject({ clips: [clip] }).clips[0];
  right.id = nextId();
  right.start = clip.start + local;
  right.duration = clip.duration - local;
  right.inPoint = clamp(clip.inPoint + local * clip.speed, 0, 36000);
  right.fadeIn = 0;
  clip.duration = local;
  clip.fadeOut = 0;
  project.clips.push(right);
  project.selectedClipId = right.id;
  recalculateDuration(project);
  return { left: clip, right };
}

export function duplicateClip(project, id = project.selectedClipId) {
  const clip = getClip(project, id);
  if (!clip) throw new Error('片段不存在');
  const copy = JSON.parse(JSON.stringify(clip));
  copy.id = nextId();
  copy.start = clip.start + clip.duration;
  project.clips.push(copy);
  project.selectedClipId = copy.id;
  recalculateDuration(project);
  return copy;
}

export function moveClip(project, id, start, trackId) {
  const clip = getClip(project, id);
  if (!clip) throw new Error('片段不存在');
  if (!TRACK_IDS.includes(trackId)) throw new Error('未知轨道');
  const media = project.media.find((item) => item.id === clip.mediaId);
  if (!media) throw new Error('素材不存在');
  if (!trackAccepts(trackId, media)) throw new Error('素材类型与轨道不兼容');
  clip.start = clamp(Number(start) || 0, 0, 36000);
  clip.trackId = trackId;
  recalculateDuration(project);
  return clip;
}

export function trimClip(project, id, edge, time) {
  const clip = getClip(project, id);
  if (!clip) throw new Error('片段不存在');
  if (edge === 'left') {
    const nextStart = clamp(Number(time), 0, clip.start + clip.duration - MIN_CLIP);
    const delta = nextStart - clip.start;
    clip.start = nextStart;
    clip.duration -= delta;
    clip.inPoint = clamp(clip.inPoint + delta * clip.speed, 0, 36000);
    clip.fadeIn = Math.min(clip.fadeIn, clip.duration);
  } else {
    clip.duration = clamp(Number(time) - clip.start, MIN_CLIP, 36000);
    clip.fadeOut = Math.min(clip.fadeOut, clip.duration);
  }
  recalculateDuration(project);
  return clip;
}

export function updateClip(project, id, patch) {
  const clip = getClip(project, id);
  if (!clip) throw new Error('片段不存在');
  const allowed = ['name', 'start', 'duration', 'inPoint', 'speed', 'reverse', 'volume', 'muted', 'opacity', 'scale', 'x', 'y', 'fadeIn', 'fadeOut', 'text', 'fontSize', 'fontColor'];
  for (const key of allowed) if (patch[key] !== undefined) clip[key] = patch[key];
  clip.start = clamp(clip.start, 0, 36000);
  clip.inPoint = clamp(clip.inPoint, 0, 36000);
  clip.speed = clamp(clip.speed, 0.1, 4);
  const media = project.media.find((item) => item.id === clip.mediaId);
  const maxDuration = media && (media.type === 'video' || media.type === 'audio')
    ? Math.max(MIN_CLIP, (mediaDuration(media) - clip.inPoint) / clip.speed)
    : 36000;
  clip.duration = clamp(clip.duration, MIN_CLIP, maxDuration);
  clip.volume = clamp(clip.volume, 0, 2);
  clip.opacity = clamp(clip.opacity, 0, 1);
  clip.scale = clamp(clip.scale, 0.1, 4);
  clip.x = clamp(clip.x, -3000, 3000);
  clip.y = clamp(clip.y, -3000, 3000);
  clip.fadeIn = clamp(clip.fadeIn, 0, clip.duration);
  clip.fadeOut = clamp(clip.fadeOut, 0, clip.duration);
  clip.fontSize = clamp(clip.fontSize, 8, 400);
  recalculateDuration(project);
  return clip;
}

export function recalculateDuration(project) {
  project.duration = project.clips.reduce((max, clip) => Math.max(max, clip.start + clip.duration), 0);
  project.playhead = clamp(project.playhead, 0, project.duration);
  return project.duration;
}

export function clipsAt(project, time, trackId = null) {
  return project.clips
    .filter((clip) => (!trackId || clip.trackId === trackId) && time >= clip.start && time < clip.start + clip.duration)
    .sort((a, b) => a.start - b.start);
}

export function topClipAt(project, time, trackId) {
  return clipsAt(project, time, trackId).at(-1) || null;
}

export function clipLocalTime(clip, projectTime) {
  return clamp(projectTime - clip.start, 0, clip.duration);
}

export function sourceTime(clip, projectTime) {
  const local = clipLocalTime(clip, projectTime);
  return clip.reverse
    ? Math.max(0, clip.inPoint + (clip.duration - local) * clip.speed)
    : clip.inPoint + local * clip.speed;
}

export function fadeOpacity(clip, projectTime) {
  const local = clipLocalTime(clip, projectTime);
  let value = clip.opacity;
  if (clip.fadeIn > 0) value *= clamp(local / clip.fadeIn, 0, 1);
  if (clip.fadeOut > 0) value *= clamp((clip.duration - local) / clip.fadeOut, 0, 1);
  return value;
}

export function evaluateKeyframes(frames, clip, projectTime, fallback) {
  if (!frames || frames.length === 0) return fallback;
  const local = clipLocalTime(clip, projectTime);
  const sorted = [...frames].sort((a, b) => a.t - b.t);
  if (local <= sorted[0].t) return sorted[0].v;
  for (let i = 1; i < sorted.length; i += 1) {
    if (local <= sorted[i].t) {
      const a = sorted[i - 1];
      const b = sorted[i];
      const t = (local - a.t) / Math.max(0.0001, b.t - a.t);
      return a.v + (b.v - a.v) * t;
    }
  }
  return sorted.at(-1).v;
}

export function evaluateClip(clip, projectTime) {
  return {
    opacity: fadeOpacity(clip, projectTime) * evaluateKeyframes(clip.keyframes.opacity, clip, projectTime, 1),
    scale: evaluateKeyframes(clip.keyframes.scale, clip, projectTime, clip.scale),
    x: evaluateKeyframes(clip.keyframes.x, clip, projectTime, clip.x),
    y: evaluateKeyframes(clip.keyframes.y, clip, projectTime, clip.y)
  };
}

export function addKeyframe(project, id, property, at, value) {
  const clip = getClip(project, id);
  if (!clip) throw new Error('片段不存在');
  if (!['opacity', 'scale', 'x', 'y'].includes(property)) throw new Error('不支持的关键帧属性');
  const local = clamp(Number(at) - clip.start, 0, clip.duration);
  const frames = clip.keyframes[property].filter((frame) => Math.abs(frame.t - local) > 0.001);
  frames.push({ t: local, v: Number(value) });
  clip.keyframes[property] = frames.sort((a, b) => a.t - b.t);
  return clip;
}

export function snapTime(time, candidates, threshold = 0.12) {
  const value = Number(time) || 0;
  let best = value;
  let bestDistance = threshold;
  for (const candidate of candidates) {
    const distance = Math.abs(candidate - value);
    if (distance <= bestDistance) { best = candidate; bestDistance = distance; }
  }
  return best;
}

export function formatTime(seconds, withFrames = false, fps = 30) {
  const safe = Math.max(0, Number(seconds) || 0);
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = Math.floor(safe % 60);
  const base = `${h ? String(h).padStart(2, '0') + ':' : ''}${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  if (!withFrames) return `${base}.${Math.floor((safe % 1) * 10)}`;
  return `${base}:${String(Math.floor((safe % 1) * fps)).padStart(2, '0')}`;
}
