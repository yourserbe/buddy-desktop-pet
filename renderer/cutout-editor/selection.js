/**
 * 抠图选区纯函数：默认只选择与画布边缘连通的相似颜色区域。
 * 角色内部与背景同色的皮肤、高光、衣饰不会因为颜色相同而被误删。
 * 高级用户仍可显式选择 global 模式处理特殊图片。
 */

/** RGB 欧氏距离平方。 */
function distanceSq(data, at, r, g, b) {
  const dr = data[at] - r;
  const dg = data[at + 1] - g;
  const db = data[at + 2] - b;
  return dr * dr + dg * dg + db * db;
}

/**
 * 计算吸色选区。
 * @param {Uint8ClampedArray|Uint8Array} data RGBA 像素
 * @param {number} w 宽
 * @param {number} h 高
 * @param {number} x 起点 x
 * @param {number} y 起点 y
 * @param {number} tolerance 容差
 * @param {{mode?: 'connected'|'global'}} [options] 选区模式
 * @returns {{mask: Uint8Array|null, count: number, globalCount: number, protectedCount: number, touchesEdge: boolean, mode: string}}
 */
export function selectSimilarPixels(data, w, h, x, y, tolerance, options = {}) {
  if (!data || w <= 0 || h <= 0 || x < 0 || y < 0 || x >= w || y >= h) {
    return { mask: null, count: 0, globalCount: 0, protectedCount: 0, touchesEdge: false, mode: options.mode || 'connected' };
  }
  const mode = options.mode === 'global' ? 'global' : 'connected';
  const total = w * h;
  const seed = y * w + x;
  const at = seed * 4;
  const r = data[at];
  const g = data[at + 1];
  const b = data[at + 2];
  const tol = Math.max(0, Number(tolerance) || 0);
  const tolSq = tol * tol;
  const candidates = new Uint8Array(total);
  let globalCount = 0;
  for (let i = 0; i < total; i += 1) {
    if (distanceSq(data, i * 4, r, g, b) <= tolSq) {
      candidates[i] = 1;
      globalCount += 1;
    }
  }
  if (!globalCount) {
    return { mask: null, count: 0, globalCount: 0, protectedCount: 0, touchesEdge: false, mode };
  }
  if (mode === 'global') {
    return { mask: candidates, count: globalCount, globalCount, protectedCount: 0, touchesEdge: true, mode };
  }

  // 从所有边缘候选像素开始洪泛，只保留能与图片外部连通的同色区域。
  // 关键点：即使角色内部有完全相同的颜色，只要被主体包围，就不会进入结果。
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;
  let touchesEdge = false;
  const enqueue = (idx) => {
    if (!candidates[idx] || visited[idx]) return;
    visited[idx] = 1;
    queue[tail++] = idx;
  };
  for (let col = 0; col < w; col += 1) {
    enqueue(col);
    enqueue((h - 1) * w + col);
  }
  for (let row = 0; row < h; row += 1) {
    enqueue(row * w);
    enqueue(row * w + w - 1);
  }
  while (head < tail) {
    const idx = queue[head++];
    const px = idx % w;
    const py = (idx / w) | 0;
    if (px === 0 || py === 0 || px === w - 1 || py === h - 1) touchesEdge = true;
    if (px > 0) enqueue(idx - 1);
    if (px + 1 < w) enqueue(idx + 1);
    if (py > 0) enqueue(idx - w);
    if (py + 1 < h) enqueue(idx + w);
  }
  const count = tail;
  if (!count || !visited[seed]) {
    return {
      mask: null,
      count: 0,
      globalCount,
      protectedCount: globalCount,
      touchesEdge: false,
      mode
    };
  }
  return { mask: visited, count, globalCount, protectedCount: globalCount - count, touchesEdge, mode };
}

/**
 * 选区安全统计：被保护像素、选区占比、是否触及边缘。
 * @param {{count: number, globalCount: number, protectedCount: number, touchesEdge: boolean, mode: string}} stats
 * @param {number} total 总像素数
 * @returns {{ratio: number, protectedRatio: number}}
 */
export function selectionStats(stats, total) {
  const safeTotal = Math.max(1, total);
  return {
    ratio: Math.max(0, stats.count) / safeTotal,
    protectedRatio: Math.max(0, stats.protectedCount) / safeTotal
  };
}
