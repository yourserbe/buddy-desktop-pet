'use strict';

/**
 * 星漫剧场 · 数据层。
 *
 * 剧名 / 类型 / 评分 / 封面色板 / 集数等字段，逐项对照上游
 * open-apex-drama 的 lib/data/mock_data.dart 内置演示数据。
 * 分镜台词为本工程生成的本地演示文案，不对应任何真实剧集视频。
 * 想接入自有内容，按同样结构替换 RAW 即可。
 */

export const SCENES = Object.freeze([
  'starfield', 'rain', 'hangar', 'mountain', 'deepsea', 'train', 'city', 'room'
]);

export function hashString(str) {
  let h = 2166136261;
  const s = String(str || '');
  for (let i = 0; i < s.length; i += 1) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
export function seeded(seed) {
  let x = (seed >>> 0) || 1;
  return () => { x ^= x << 13; x >>>= 0; x ^= x >> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; };
}
export function mixHex(a, b, t) {
  const pa = parseInt(String(a).replace('#', ''), 16), pb = parseInt(String(b).replace('#', ''), 16);
  const k = t < 0 ? 0 : (t > 1 ? 1 : t);
  const ch = (shift) => Math.round(((pa >> shift) & 255) + (((pb >> shift) & 255) - ((pa >> shift) & 255)) * k).toString(16).padStart(2, '0');
  return `#${ch(16)}${ch(8)}${ch(0)}`;
}
export const clamp = (v, lo, hi) => v < lo ? lo : (v > hi ? hi : v);

/** 上游 mock 数据（12 部）。coverColors 顺序与 Dart Color 一致。 */
const RAW = [
  { id: 'flash-marriage', title: '闪婚老公是财阀', kind: '短剧', category: '都市', tags: ['甜宠', '逆袭'], episodes: 80, rating: 9.4, viewers: '100.1万', description: '一场意外的闪婚，让平凡女孩遇上了神秘财阀总裁。原本只想互相扶持的两个人，在一次次风波里慢慢靠近，开启高甜人生…', coverColors: ['#6E3B36', '#B5654A', '#2A1310'], episodeTitles: ['意外闪婚', '我不想再错过你了', '财阀的秘密'], badge: '热播' },
  { id: 'rebirth-comeback', title: '重生之逆风翻盘', kind: '短剧', category: '都市', tags: ['逆袭', '热血'], episodes: 80, rating: 9.2, viewers: '98.3万', description: '重生归来，改变人生轨迹，这一次她要把失去的全部拿回来。', coverColors: ['#2E4A52', '#5F8C8B', '#15282C'], episodeTitles: ['命运重启', '棋局初开', '逆风而上'] },
  { id: 'failed-love', title: '不如热恋的我们', kind: '短剧', category: '都市', tags: ['甜宠', '家庭'], episodes: 82, rating: 9.0, viewers: '82.7万', description: '分开多年后重逢，他们才发现心动从未停止。', coverColors: ['#6E4468', '#B0799A', '#34203A'], episodeTitles: ['久别', '假装陌生', '心动重来'] },
  { id: 'princess-crossing', title: '穿越之王妃有点拽', kind: '短剧', category: '古装', tags: ['穿越', '甜宠'], episodes: 78, rating: 9.1, viewers: '76.5万', description: '现代女孩意外穿越古代，成了人人避之不及的王妃。', coverColors: ['#7A4A2C', '#C98B5C', '#2A1A12'], episodeTitles: ['初入王府', '王爷别闹', '这一世我罩你'] },
  { id: 'hidden-identity', title: '夫人你马甲掉了', kind: '短剧', category: '都市', tags: ['甜宠', '逆袭'], episodes: 83, rating: 9.3, viewers: '88.2万', description: '隐藏身份的她，闪婚后被宠成全网羡慕的夫人。', coverColors: ['#463A69', '#8B7BB5', '#221C36'], episodeTitles: ['马甲初现', '夫人又掉马了', '全网都在磕'], badge: '甜宠' },
  { id: 'contract-bride', title: '总裁的契约新娘', kind: '短剧', category: '都市', tags: ['甜宠', '家庭'], episodes: 90, rating: 8.9, viewers: '64.8万', description: '一纸契约，把两个陌生人绑在了一起。', coverColors: ['#7A2F3A', '#C15C64', '#33141A'], episodeTitles: ['契约开始', '假戏真做', '心动成真'] },
  { id: 'eighties-space', title: '重生八零：她靠空间养崽崽', kind: '短剧', category: '年代', tags: ['家庭', '逆袭'], episodes: 100, rating: 9.0, viewers: '59.3万', description: '带着空间回到八零年代，她决定把日子过成诗。', coverColors: ['#3A4A38', '#7D9A74', '#1B261A'], episodeTitles: ['重回八零', '空间初醒', '日子有盼头'] },
  { id: 'changan-coroner', title: '长安第一女仵作', kind: '电视剧', category: '古装', tags: ['悬疑', '穿越'], episodes: 88, rating: 9.2, viewers: '48.6万', description: '大唐长安，一具无名尸牵出惊天迷局。', coverColors: ['#8A5A2A', '#D0A35D', '#3A2410'], episodeTitles: ['雨夜奇案', '长安暗涌', '真相将至'], badge: '口碑' },
  { id: 'night-sinking', title: '夜色沉沦', kind: '电视剧', category: '都市', tags: ['悬疑', '虐恋'], episodes: 72, rating: 8.8, viewers: '41.2万', description: '一场夜雨，让两个秘密缠身的人再次相遇。', coverColors: ['#2F3F5C', '#6A84A8', '#16202E'], episodeTitles: ['雨夜重逢', '秘密边缘', '无法回头'] },
  { id: 'heartbeat-signal', title: '她的心动信号', kind: '电影', category: '爱情', tags: ['甜宠', '家庭'], episodes: 110, rating: 8.7, viewers: '36.4万', description: '夏日海边，两个年轻人错过了整个青春。', coverColors: ['#5C2C46', '#A05C7A', '#2A1320'], episodeTitles: ['夏天的海', '心动信号', '迟到的答案'] },
  { id: 'female-bodyguard', title: '我的贴身女保镖', kind: '短剧', category: '动作', tags: ['热血', '都市'], episodes: 74, rating: 9.1, viewers: '70.5万', description: '王牌保镖遇上傲娇少爷，鸡飞狗跳的守护日常。', coverColors: ['#3B3B44', '#80808E', '#1A1A20'], episodeTitles: ['贴身保护', '别靠太近', '少爷别跑'] },
  { id: 'medical-consort', title: '绝世医妃不好惹', kind: '短剧', category: '古装', tags: ['穿越', '甜宠'], episodes: 92, rating: 9.2, viewers: '58.9万', description: '现代神医穿成落魄王妃，一手银针救夫君，也救自己。', coverColors: ['#4A2F55', '#9A6E93', '#20132A'], episodeTitles: ['王妃醒醒', '银针救人', '医妃很忙'], badge: '新剧' }
];

export const GENRES = Object.freeze(['全部', ...new Set(RAW.map((d) => d.category))]);
export const KINDS = Object.freeze(['全部', ...new Set(RAW.map((d) => d.kind))]);

const SCENE_BY_CATEGORY = Object.freeze({
  都市: ['city', 'rain', 'room', 'city', 'room', 'rain'],
  古装: ['mountain', 'room', 'mountain', 'room', 'mountain', 'room'],
  年代: ['room', 'city', 'room', 'city', 'room', 'room'],
  爱情: ['rain', 'room', 'city', 'rain', 'room', 'city'],
  动作: ['hangar', 'city', 'hangar', 'city', 'hangar', 'city']
});
const LEADS = Object.freeze(['林晚', '沈舟', '顾南', '苏晴', '陆沉', '江雪']);
const LINES = Object.freeze([
  (d, n) => [`旁白`, `${d.title} · 第 ${n} 集`],
  (d, n) => [LEADS[hashString(d.id) % LEADS.length], n % 2 ? '这一次，我不会再退让。' : '有些账，是时候算清了。'],
  () => ['旁白', '一场突如其来的变故，打破了原有的平静。'],
  (d, n) => [LEADS[(hashString(d.id) + 2) % LEADS.length], n % 3 ? '你终于来了。' : '我等这一天，已经很久了。'],
  (d, n) => [LEADS[hashString(d.id) % LEADS.length], n % 2 ? '故事才刚刚开始。' : '这一次，换我护着你。'],
  () => ['旁白', '预知后事，且看下一集。']
]);

function buildEpisode(d, episodeIndex) {
  const number = episodeIndex + 1;
  const title = `${d.episodeTitles[episodeIndex % d.episodeTitles.length]}`;
  const scenes = SCENE_BY_CATEGORY[d.category] || SCENE_BY_CATEGORY['都市'];
  const frames = LINES.map((make, i) => {
    const [who, text] = make(d, number);
    const seed = hashString(`${d.id}/${episodeIndex}/${i}`);
    const durationMs = clamp(1800 + text.length * 105, 2200, 5200);
    const scene = scenes[i % scenes.length];
    return {
      index: i, scene, who, text, narration: who === '旁白', durationMs,
      palette: { from: mixHex(d.coverColors[0], d.coverColors[1], 0.15 + (i % 3) * 0.12), to: mixHex(d.coverColors[1], d.coverColors[2], 0.32 + (i % 2) * 0.15), glow: d.coverColors[1] },
      mood: d.category, seed
    };
  });
  return {
    id: `${d.id}-e${number}`, index: episodeIndex, number, title,
    frameCount: frames.length, durationMs: frames.reduce((a, f) => a + f.durationMs, 0), frames
  };
}

export function buildCatalog(raw = RAW) {
  return raw.map((d, di) => {
    const episodes = Array.from({ length: d.episodes }, (_, i) => buildEpisode(d, i));
    return {
      id: d.id, title: d.title, kind: d.kind, category: d.category, genre: d.category,
      tags: d.tags.slice(), episodes: d.episodes, rating: d.rating, viewers: d.viewers,
      description: d.desc || d.description, desc: d.desc || d.description,
      palette: d.coverColors.slice(),
      cover: { from: d.coverColors[0], to: d.coverColors[1], glow: d.coverColors[2], angle: 135 },
      badge: d.badge || null, heat: Math.round(d.rating * 10000 + parseFloat(d.viewers) * 10),
      // 上游 Drama 也有这个字段（详情/最近更新用它显示首集标题），展开时一并带上
      episodeTitles: (d.episodeTitles || []).slice(),
      episodeCount: episodes.length, totalFrames: episodes.reduce((a, e) => a + e.frameCount, 0),
      totalMs: episodes.reduce((a, e) => a + e.durationMs, 0), episodes
    };
  });
}

export const CATALOG = buildCatalog();
export function listCatalog(catalog = CATALOG) { return catalog.slice(); }
export function searchDramas(query, catalog = CATALOG) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return catalog.slice();
  return catalog.filter((d) => d.title.toLowerCase().includes(q) || d.category.toLowerCase().includes(q) || d.kind.toLowerCase().includes(q) || d.description.toLowerCase().includes(q) || d.tags.some((t) => t.toLowerCase().includes(q)));
}
export function rankDramas(limit = 0, catalog = CATALOG) {
  const sorted = catalog.slice().sort((a, b) => b.heat - a.heat || a.id.localeCompare(b.id));
  return limit > 0 ? sorted.slice(0, limit) : sorted;
}
export function byGenre(genre, catalog = CATALOG) { return !genre || genre === '全部' ? catalog.slice() : catalog.filter((d) => d.category === genre); }
export function byKind(kind, catalog = CATALOG) { return !kind || kind === '全部' ? catalog.slice() : catalog.filter((d) => d.kind === kind); }
export function getDrama(id, catalog = CATALOG) { return catalog.find((d) => d.id === id) || null; }
export function getEpisode(catalogId, episodeId, catalog = CATALOG) {
  const d = getDrama(catalogId, catalog);
  if (!d) return null;
  if (!episodeId) return d.episodes[0] || null;
  return d.episodes.find((e) => e.id === episodeId) || null;
}
export function nextEpisode(catalogId, episodeId, catalog = CATALOG) {
  const d = getDrama(catalogId, catalog); if (!d) return null;
  const i = d.episodes.findIndex((e) => e.id === episodeId);
  return i >= 0 && i + 1 < d.episodes.length ? d.episodes[i + 1] : null;
}
export function frameAt(episode, ms) {
  if (!episode || !episode.frames || !episode.frames.length) return null;
  const t = clamp(Number(ms) || 0, 0, episode.durationMs);
  let acc = 0;
  for (let i = 0; i < episode.frames.length; i += 1) {
    const f = episode.frames[i];
    if (t < acc + f.durationMs || i === episode.frames.length - 1) return { frame: f, frameIndex: i, localMs: t - acc, progress: clamp((t - acc) / f.durationMs, 0, 1) };
    acc += f.durationMs;
  }
  return null;
}
export function episodeProgress(episode, ms) {
  if (!episode || !episode.durationMs) return 0;
  return clamp(Math.round(((Number(ms) || 0) / episode.durationMs) * 100), 0, 100) || 0;
}
