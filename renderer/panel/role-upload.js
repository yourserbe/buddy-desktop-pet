/**
 * 上传角色自动抠图（渲染进程 Canvas，决策 A：A1 方案）。
 *
 * 算法规约（抠图增强版）：
 *  1. createImageBitmap 解码（四种格式浏览器原生支持）→ 最长边降采样到 1024；
 *  2. 沿四边等距取样，按「色差 ≤ 24」聚类，取样本数占比 ≥ 8% 的前 4 个簇作为背景色候选
 *     （多于一种底色时，例如影棚地面与背景墙、双色渐变底，都能一起识别）；
 *  3. 背景判据（纯色差，不再限制亮度与饱和度）：与任一背景簇的 RGB 距离 ≤ tolerance 即命中；
 *  4. 只有「与图像边缘连通」的命中像素才会被 4-邻域 BFS 泛洪清除——连通性保护保证主体
 *     内部与背景同色的区域（如深色衣服上的灰色高光）不会被挖穿；
 *  5. 二值掩码做 1px 羽化：与透明区相邻的不透明像素按透明邻居数衰减 alpha，消除硬边锯齿；
 *  6. putImageData → toDataURL('image/png')。
 *
 * 为什么去掉旧的 luma ≥ 175 / spread ≤ 32 硬约束：
 *  旧判据只认白色或浅色纯色背景，深灰影棚背景一个像素都删不掉，用户实测「去背后预览」
 *  与原图几乎一样。改为多簇 + 纯色差判据后可覆盖深色底、双色底、渐变底。
 *
 * 降级纪律（C06）：解码异常 / 透明占比 > 95% / 主体残留 < 2% 且四边已全透明 / dataURL 为空 /
 * 超时 → 抛出中文错误，调用方保留当前角色并提供「使用原图不抠图」（encodeOriginal）。
 * 隐私红线：全程内存处理，零网络请求，不写临时明文文件。
 *
 * 本模块同时导出纯函数（findBackgroundColors / floodFillBackground / featherEdges /
 * autoCutoutPixels / fitSize / clampTolerance），供「抠图工作台」编辑器逐帧复用，
 * 也可在单元测试中用像素矩阵直接驱动，无需 DOM。
 */

import { STRINGS, decodeImageFile } from '../shared/ui.js';

/** 上传图片最大字节数（与 main/constants.js 的 MAX_UPLOAD_BYTES 一致）。 */
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
/** 抠图降采样最长边（与 main/constants.js 的 MAX_IMAGE_EDGE 一致）。 */
export const MAX_IMAGE_EDGE = 1024;
/** 默认容差；C07 滑块范围 10–90。 */
export const DEFAULT_TOLERANCE = 40;
export const MIN_TOLERANCE = 10;
export const MAX_TOLERANCE = 90;
/** 边缘取样聚类色差阈值。 */
const SEED_DIST = 24;
/** 背景候选簇上限（多重底色：影棚地面 / 背景墙 / 双色渐变）。 */
const MAX_BACKGROUND_CLUSTERS = 4;
/** 背景候选簇的最小样本占比：低于 8% 视为路过的物体边缘，不算背景。 */
const MIN_CLUSTER_SHARE = 0.08;
/** 结果异常阈值：透明像素占比超过 95% 视为抠穿。 */
const MAX_TRANSPARENT_RATIO = 0.95;
/** 结果异常阈值：主体残留不透明像素低于 2% 且四边全透明视为抠穿。 */
const MIN_SUBJECT_RATIO = 0.02;
/** 处理时限：超时抛错走兜底，保证 5 秒内必有结果。 */
const DEADLINE_MS = 5000;
/** 羽化衰减表：透明邻居数 → alpha 系数。 */
const FEATHER_FACTOR = Object.freeze({ 1: 0.85, 2: 0.7, 3: 0.45, 4: 0.3 });

const ACCEPTED_TYPES = Object.freeze(new Set(['image/png', 'image/jpeg', 'image/webp']));
const ACCEPTED_EXTS = Object.freeze(new Set(['png', 'jpg', 'jpeg', 'webp']));

/**
 * 校验上传文件：格式白名单 + 10MB 上限。
 * @param {File} file 用户选择的文件
 * @returns {void} 不合法时抛出带中文提示的异常
 */
export function validateRoleFile(file) {
  if (!file || typeof file !== 'object') {
    throw new Error(STRINGS.ROLE_ERR_FORMAT);
  }
  const ext = String(file.name || '').split('.').pop().toLowerCase();
  if (!ACCEPTED_TYPES.has(file.type) && !ACCEPTED_EXTS.has(ext)) {
    throw new Error(STRINGS.ROLE_ERR_FORMAT);
  }
  if (Number(file.size) > MAX_UPLOAD_BYTES) {
    throw new Error(STRINGS.ROLE_ERR_SIZE);
  }
}

/**
 * 把容差收敛到滑块范围。
 * @param {number} value 原始容差
 * @returns {number} 10–90 之间的整数
 */
export function clampTolerance(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return DEFAULT_TOLERANCE;
  return Math.min(MAX_TOLERANCE, Math.max(MIN_TOLERANCE, Math.round(num)));
}

/**
 * 把任意尺寸收敛到降采样上限（最长边 ≤ MAX_IMAGE_EDGE），保持宽高比。
 * @param {number} width 原始宽
 * @param {number} height 原始高
 * @returns {{w: number, h: number}} 降采样后的尺寸
 */
export function fitSize(width, height) {
  const w = Math.max(1, Math.round(Number(width) || 1));
  const h = Math.max(1, Math.round(Number(height) || 1));
  const scale = Math.min(1, MAX_IMAGE_EDGE / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * scale)), h: Math.max(1, Math.round(h * scale)) };
}

/**
 * RGB 欧氏距离的平方（避免逐像素开方）。
 * @returns {number} 距离平方
 */
function distSq(r1, g1, b1, r2, g2, b2) {
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  return dr * dr + dg * dg + db * db;
}

/**
 * 沿四条边等距取样并聚类，返回若干「背景候选色」（按样本数从多到少）。
 *
 * 规则：
 *  - 簇样本占比 ≥ MIN_CLUSTER_SHARE(8%) 才认定为背景候选，最多取前 MAX_BACKGROUND_CLUSTERS 个；
 *  - 若没有任何簇达到 8%（例如背景是强噪声照片），退化为「单个最大簇」，避免背景全靠不住；
 *  - 完全没有边缘样本时回落纯白（与旧行为一致）。
 *
 * @param {Uint8ClampedArray} data RGBA 像素
 * @param {number} w 宽
 * @param {number} h 高
 * @returns {Array<{r: number, g: number, b: number, n: number}>} 背景候选色（含样本数）
 */
export function findBackgroundColors(data, w, h) {
  const step = Math.max(1, Math.floor(Math.min(w, h) / 64));
  /** @type {Array<{r: number, g: number, b: number, n: number}>} */
  const clusters = [];
  const seedDistSq = SEED_DIST * SEED_DIST;
  let samples = 0;

  /** 采样一个像素并按最近簇归类（增量更新簇均值）。 @param {number} idx 像素起始下标 */
  function sample(idx) {
    samples += 1;
    const r = data[idx];
    const g = data[idx + 1];
    const b = data[idx + 2];
    for (const cluster of clusters) {
      if (distSq(r, g, b, cluster.r, cluster.g, cluster.b) <= seedDistSq) {
        cluster.r = (cluster.r * cluster.n + r) / (cluster.n + 1);
        cluster.g = (cluster.g * cluster.n + g) / (cluster.n + 1);
        cluster.b = (cluster.b * cluster.n + b) / (cluster.n + 1);
        cluster.n += 1;
        return;
      }
    }
    clusters.push({ r, g, b, n: 1 });
  }

  for (let x = 0; x < w; x += step) {
    sample(x * 4);
    sample(((h - 1) * w + x) * 4);
  }
  for (let y = 0; y < h; y += step) {
    sample(y * w * 4);
    sample((y * w + w - 1) * 4);
  }

  if (samples === 0 || clusters.length === 0) {
    return [{ r: 255, g: 255, b: 255, n: 0 }];
  }

  const sorted = clusters.slice().sort((a, b) => b.n - a.n);
  const candidates = sorted
    .filter((cluster) => cluster.n / samples >= MIN_CLUSTER_SHARE)
    .slice(0, MAX_BACKGROUND_CLUSTERS);
  const chosen = candidates.length > 0 ? candidates : [sorted[0]];
  return chosen.map((cluster) => ({
    r: Math.round(cluster.r),
    g: Math.round(cluster.g),
    b: Math.round(cluster.b),
    n: cluster.n
  }));
}

/**
 * 4-邻域 BFS 泛洪：把「从图像边缘连通、且与任一背景簇色差 ≤ tolerance」的像素 alpha 置 0。
 *
 * 连通性是从边缘出发的，因此主体内部与背景同色的区域不会被清除（防抠穿的第二道保险）。
 * @param {Uint8ClampedArray} data RGBA 像素（原地修改 alpha）
 * @param {number} w 宽
 * @param {number} h 高
 * @param {Array<{r: number, g: number, b: number}>} colors 背景候选色
 * @param {number} tolerance 容差（10–90，RGB 距离阈值）
 * @param {number} [deadline] 截止时间戳（毫秒）；0 或缺省表示用默认 5s 时限
 * @returns {number} 被清除的像素数
 */
export function floodFillBackground(data, w, h, colors, tolerance, deadline) {
  const tol = clampTolerance(tolerance);
  const tolSq = tol * tol;
  const total = w * h;
  const limit = Number.isFinite(deadline) && deadline > 0 ? deadline : Date.now() + DEADLINE_MS;
  const palette = Array.isArray(colors) && colors.length > 0 ? colors : [{ r: 255, g: 255, b: 255 }];
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;
  let removed = 0;

  /**
   * 背景判据：与任一背景簇的 RGB 距离 ≤ tolerance。无亮度/饱和度硬约束。
   * @param {number} idx 像素序号（非字节下标）
   * @returns {boolean} 是否为背景
   */
  function isBackground(idx) {
    const at = idx * 4;
    const r = data[at];
    const g = data[at + 1];
    const b = data[at + 2];
    for (let i = 0; i < palette.length; i += 1) {
      const color = palette[i];
      if (distSq(r, g, b, color.r, color.g, color.b) <= tolSq) return true;
    }
    return false;
  }

  /** 校验并入队一个候选像素（去重）。 @param {number} idx 像素序号 */
  function visit(idx) {
    if (visited[idx] || !isBackground(idx)) return;
    visited[idx] = 1;
    queue[tail++] = idx;
  }

  for (let x = 0; x < w; x += 1) {
    visit(x);
    visit((h - 1) * w + x);
  }
  for (let y = 0; y < h; y += 1) {
    visit(y * w);
    visit(y * w + w - 1);
  }

  while (head < tail) {
    if ((head & 0xffff) === 0 && Date.now() > limit) {
      throw new Error(STRINGS.ROLE_ERR_CUTOUT);
    }
    const idx = queue[head++];
    const at = idx * 4;
    data[at + 3] = 0;
    removed += 1;
    const x = idx % w;
    const y = (idx - x) / w;
    if (x > 0) visit(idx - 1);
    if (x < w - 1) visit(idx + 1);
    if (y > 0) visit(idx - w);
    if (y < h - 1) visit(idx + w);
  }
  return removed;
}

/**
 * 1px 边缘羽化：对与透明区 4-邻接的不透明像素，按其透明邻居数衰减 alpha。
 *
 * 只做一层邻域统计（不是完整距离变换），复杂度 O(w·h)，1024×1024 下约 4M 次比较，
 * 足以消除 BFS 二值掩码的硬边锯齿，又不会拖慢 5s 时限。
 * @param {Uint8ClampedArray} data RGBA 像素（原地修改 alpha）
 * @param {number} w 宽
 * @param {number} h 高
 * @returns {number} 被羽化的像素数
 */
export function featherEdges(data, w, h) {
  const total = w * h;
  // 先快照 alpha：逐像素边读边写会让已羽化的邻居影响后续判定。
  const alpha = new Uint8Array(total);
  for (let i = 0; i < total; i += 1) alpha[i] = data[i * 4 + 3];
  let softened = 0;
  for (let y = 0; y < h; y += 1) {
    const rowBase = y * w;
    for (let x = 0; x < w; x += 1) {
      const idx = rowBase + x;
      const current = alpha[idx];
      if (current === 0) continue;
      let transparent = 0;
      if (x > 0 && alpha[idx - 1] === 0) transparent += 1;
      if (x < w - 1 && alpha[idx + 1] === 0) transparent += 1;
      if (y > 0 && alpha[idx - w] === 0) transparent += 1;
      if (y < h - 1 && alpha[idx + w] === 0) transparent += 1;
      if (transparent === 0) continue;
      const factor = FEATHER_FACTOR[transparent] || 0.3;
      const next = Math.round(current * factor);
      if (next < current) {
        data[idx * 4 + 3] = next;
        softened += 1;
      }
    }
  }
  return softened;
}

/**
 * 统计不透明像素数量。
 * @param {Uint8ClampedArray} data RGBA 像素
 * @param {number} total 像素总数
 * @returns {number} alpha > 0 的像素数
 */
function countOpaque(data, total) {
  let opaque = 0;
  for (let i = 0; i < total; i += 1) {
    if (data[i * 4 + 3] > 0) opaque += 1;
  }
  return opaque;
}

/**
 * 取样四角与四边中点，判断图像边缘是否已全部透明。
 * @param {Uint8ClampedArray} data RGBA 像素
 * @param {number} w 宽
 * @param {number} h 高
 * @returns {boolean} 边缘是否全透明
 */
function edgesCleared(data, w, h) {
  const midX = Math.floor(w / 2);
  const midY = Math.floor(h / 2);
  const points = [
    [0, 0], [w - 1, 0], [0, h - 1], [w - 1, h - 1],
    [midX, 0], [midX, h - 1], [0, midY], [w - 1, midY]
  ];
  for (const point of points) {
    if (data[(point[1] * w + point[0]) * 4 + 3] !== 0) return false;
  }
  return true;
}

/**
 * 抠穿保护：透明占比过高，或主体残留不足 2% 且四边全透明 → 抛中文错误。
 * @param {Uint8ClampedArray} data RGBA 像素
 * @param {number} w 宽
 * @param {number} h 高
 * @param {number} removed 被泛洪清除的像素数
 * @returns {void} 命中保护条件时抛错
 */
function assertCutoutSane(data, w, h, removed) {
  const total = w * h;
  const removedRatio = removed / total;
  if (removedRatio > MAX_TRANSPARENT_RATIO) {
    throw new Error(STRINGS.ROLE_ERR_CUTOUT);
  }
  const opaqueRatio = countOpaque(data, total) / total;
  if (opaqueRatio < MIN_SUBJECT_RATIO && edgesCleared(data, w, h)) {
    throw new Error(STRINGS.ROLE_ERR_CUTOUT);
  }
}

/**
 * 对已解好的像素做一次完整自动抠图（聚类 → 泛洪 → 羽化）。
 *
 * 纯函数式数据处理，不碰 DOM：自动抠图与「抠图工作台」编辑器共用同一条算法路径。
 * @param {Uint8ClampedArray} data RGBA 像素（原地修改 alpha，RGB 不变）
 * @param {number} w 宽
 * @param {number} h 高
 * @param {number} [tolerance] 容差 10–90
 * @param {number} [deadline] 截止时间戳（毫秒）
 * @returns {{removed: number, softened: number, removedRatio: number, clusters: object[]}} 统计
 */
export function autoCutoutPixels(data, w, h, tolerance = DEFAULT_TOLERANCE, deadline = 0) {
  const total = Math.max(1, w * h);
  const clusters = findBackgroundColors(data, w, h);
  const removed = floodFillBackground(data, w, h, clusters, tolerance, deadline);
  const softened = featherEdges(data, w, h);
  return { removed, softened, removedRatio: removed / total, clusters };
}

/**
 * 自动抠图：输入图片文件，输出透明背景 PNG dataURL。
 * @param {File} file 用户选择的图片（PNG/JPG/JPEG/WEBP，≤10MB）
 * @param {number} [tolerance] 容差 10–90，默认 40
 * @returns {Promise<{dataUrl: string, width: number, height: number, removedRatio: number}>} 结果
 */
export async function cutoutImage(file, tolerance = DEFAULT_TOLERANCE) {
  validateRoleFile(file);
  const deadline = Date.now() + DEADLINE_MS;
  const tol = clampTolerance(tolerance);

  let source;
  try {
    source = await decodeImageFile(file);
  } catch {
    throw new Error(STRINGS.ROLE_ERR_DECODE);
  }

  try {
    const size = fitSize(source.width, source.height);
    const w = size.w;
    const h = size.h;

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.drawImage(source.image, 0, 0, w, h);
    if (typeof source.close === 'function') source.close();

    const imageData = context.getImageData(0, 0, w, h);
    const stats = autoCutoutPixels(imageData.data, w, h, tol, deadline);
    // 先做抠穿保护再回写画布：命中保护时不必浪费一次 putImageData。
    assertCutoutSane(imageData.data, w, h, stats.removed);
    context.putImageData(imageData, 0, 0);

    const dataUrl = canvas.toDataURL('image/png');
    if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/png;base64,')) {
      throw new Error(STRINGS.ROLE_ERR_CUTOUT);
    }
    return { dataUrl, width: w, height: h, removedRatio: stats.removedRatio };
  } catch (error) {
    if (error && error.message === STRINGS.ROLE_ERR_CUTOUT) throw error;
    throw new Error(STRINGS.ROLE_ERR_CUTOUT);
  }
}

/**
 * 「使用原图不抠图」兜底：直接读取原始文件为 dataURL（保留原格式，不经 Canvas）。
 * @param {File} file 用户选择的图片
 * @returns {Promise<string>} dataURL
 */
export function encodeOriginal(file) {
  validateRoleFile(file);
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      if (!/^data:image\/(?:png|jpeg|webp);base64,/.test(result)) {
        reject(new Error(STRINGS.ROLE_ERR_DECODE));
        return;
      }
      resolve(result);
    };
    reader.onerror = () => reject(new Error(STRINGS.ROLE_ERR_DECODE));
    reader.readAsDataURL(file);
  });
}
