/**
 * 内置视频壁纸播放器 v4.1.0：
 *  - 从 ?src= 读取视频地址，循环铺满全屏；从 ?muted= / ?volume= 读取声音设置；
 *  - 从 ?props= （URL 安全 base64 JSON）读取 Wallpaper Engine 壁纸的自定义属性，
 *    按属性名启发式映射为播放速度 / 对齐 / 位置 / 翻转 / 滤镜 / 主题配色 / 音量。
 *  - 暴露 window.__buddyWallpaperAudio(muted, volume) 供主进程实时切换，不重建壁纸。
 *
 * 说明：这里适配 WE 视频壁纸的通用参数；WE 场景壁纸（scene.pkg）依赖私有渲染器，
 * 桌宠不解析也不模拟；其专有属性（X-Ray、粒子、图片筛选器等）无法在此生效。
 * 本页面无 CSP 限制，允许内联 style。
 */

const video = document.getElementById('wallpaper-video');
const errorTip = document.getElementById('error-tip');

const params = new URLSearchParams(window.location.search);
const src = params.get('src') || '';

/** v4.1.0：声音状态。muted=true 默认不打扰桌面；volume 为 0-100。 */
let muted = params.get('muted') === '1';
let volume = params.has('volume') && Number.isFinite(Number(params.get('volume')))
  ? clamp(Number(params.get('volume')), 0, 100)
  : 60;

/** 把 0-1 比例或 0-100 数值统一成 0-100 音量。 */
function normalizeVolume(num) {
  if (!Number.isFinite(num)) return null;
  return clamp(num >= 0 && num <= 1 ? num * 100 : num, 0, 100);
}

/** 应用声音到 <video>。 */
function applyAudio() {
  video.muted = muted;
  video.volume = volume / 100;
}

/** 主进程实时调用：只改声音，不重设 src。 */
window.__buddyWallpaperAudio = function (nextMuted, nextVolume) {
  if (typeof nextMuted === 'boolean') muted = nextMuted;
  const target = normalizeVolume(Number(nextVolume));
  if (target != null) volume = target;
  applyAudio();
};

applyAudio();

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

/** 解码主进程传入的 URL 安全 base64 JSON 属性。 */
function decodeProps(raw) {
  if (!raw) return {};
  try {
    const padded = String(raw).replace(/-/g, '+').replace(/_/g, '/');
    const bytes = Uint8Array.from(atob(padded), (ch) => ch.charCodeAt(0));
    const parsed = JSON.parse(new TextDecoder('utf-8').decode(bytes));
    return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : {};
  } catch {
    return {};
  }
}

/** 把通用 WE 属性映射成 <video> 的播放参数与 CSS。 */
function applyProperties(props) {
  const entries = Object.entries(props);
  if (!entries.length) return;
  const filters = [];
  let flip = false;
  for (const [key, value] of entries) {
    const id = key.toLowerCase();
    const num = Number(value);
    const text = String(value == null ? '' : value).toLowerCase();
    // v4.1.0：WE 的 volume 属性（0-1 比例或 0-100 数值）直接驱动播放器音量。
    if (id.includes('volume') || id.includes('音量') || id.includes('sound') || id.includes('声音')) {
      if (typeof value === 'boolean') muted = !value;
      else if (text === 'true') muted = false;
      else if (text === 'false') muted = true;
      else {
        const target = normalizeVolume(num);
        if (target != null) volume = target;
      }
    } else if (id.includes('mute') || id.includes('静音')) {
      muted = value === true || value === 1 || text === 'true' || text === '1';
    } else if (id.includes('rate') || id.includes('speed')) {
      if (Number.isFinite(num) && num > 0 && num <= 16) video.playbackRate = num;
    } else if (id.includes('flip') || id.includes('mirror')) {
      flip = value === true || value === 1 || text === 'true' || text === '1';
    } else if (id.includes('align') || id.includes('fit')) {
      const allowed = ['cover', 'contain', 'fill', 'none', 'scale-down'];
      if (allowed.includes(text)) video.style.objectFit = text;
    } else if (id.includes('position') || id === 'pos') {
      if (Number.isFinite(num)) video.style.objectPosition = `50% ${clamp(num, 0, 100)}%`;
    } else if (id.includes('brightness') || id.includes('亮度')) {
      if (Number.isFinite(num)) filters.push(`brightness(${clamp(num, 0.1, 3)})`);
    } else if (id.includes('strength') || id.includes('intensity') || id.includes('强度')) {
      if (Number.isFinite(num)) filters.push(`saturate(${clamp(num / 100, 0, 3)})`);
    } else if (id.includes('blur') || id.includes('模糊')) {
      if (Number.isFinite(num)) filters.push(`blur(${clamp(num, 0, 20)}px)`);
    } else if (id.includes('filter') && value) {
      const presets = { none: '', grayscale: 'grayscale(1)', sepia: 'sepia(1)', invert: 'invert(1)', blur: 'blur(4px)' };
      if (Object.prototype.hasOwnProperty.call(presets, text)) filters.push(presets[text]);
    } else if (id.includes('color') && typeof value === 'string') {
      // WE 的 color 值是 "r g b" 0..1 浮点串；作为桌面底色近似主题配色。
      const match = /^\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*$/.exec(value);
      if (match) {
        const to255 = (part) => Math.round(clamp(Number(part), 0, 1) * 255);
        document.body.style.background = `rgb(${to255(match[1])},${to255(match[2])},${to255(match[3])})`;
      } else if (/^#[0-9a-f]{3,8}$/i.test(value)) {
        document.body.style.background = value;
      }
    }
  }
  if (flip) video.style.transform = 'scaleX(-1)';
  if (filters.length) video.style.filter = filters.filter(Boolean).join(' ');
}

applyProperties(decodeProps(params.get('props')));
applyAudio();

if (src) {
  video.src = src;
  // 自动播放失败（极少数非静音策略场景）时静默重试。
  video.play().catch(() => {
    const retry = () => video.play().catch(() => { });
    window.addEventListener('pointerdown', retry, { once: true });
  });
} else {
  errorTip.style.display = 'flex';
}

video.addEventListener('error', () => {
  errorTip.style.display = 'flex';
});
