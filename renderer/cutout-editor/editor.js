/**
 * 抠图工作台（独立编辑器窗口，renderer/cutout-editor/editor.html）。
 *
 * 职责：把「自动抠图 + 人工精修」做成一屏可用的工作台，产物仍是 PNG dataURL，
 * 由主进程转交面板的 pendingRole，后续 roleAdd 流程完全不变。
 *
 * 数据模型（关键设计）：
 *  - base：原图降采样后的 RGBA（≤1024 边长），**全程只读**；
 *  - work：唯一可写的工作副本，但只改 alpha 通道——RGB 永远等于原图。
 *    因此「恢复（模具保留）」只需把 alpha 还原，撤销栈也只存 alpha（1024² ≈ 1MB/层）。
 *  - selection：吸色得到的选区掩码（Uint8Array，1 = 选中）；默认仅边缘连通背景。
 *
 * 算法来源：自动抠图（多背景簇聚类 + 边缘泛洪 + 1px 羽化）直接复用
 * renderer/panel/role-upload.js 的纯函数 autoCutoutPixels，保证面板与编辑器同一套结果。
 *
 * 隐私红线：全程本机内存处理，零网络请求，不写临时文件。
 */

import {
  autoCutoutPixels,
  fitSize,
  clampTolerance,
  DEFAULT_TOLERANCE
} from '../panel/role-upload.js';
import { selectSimilarPixels, selectionStats } from './selection.js';

/** 撤销 / 重做栈深（每层只存 alpha 通道）。 */
const UNDO_DEPTH = 20;
/** 画布缩放范围。 */
const MIN_SCALE = 0.08;
const MAX_SCALE = 8;
/** 笔刷尺寸范围（px，直径）。 */
const BRUSH_MIN = 4;
const BRUSH_MAX = 64;
/** 软边笔刷的过渡带占半径比例。 */
const BRUSH_SOFT_RATIO = 0.45;
/** 选区高亮色（半透明红）。 */
const SELECTION_RGBA = Object.freeze([255, 86, 128, 120]);

const els = {
  open: document.getElementById('btn-open'),
  fileInput: document.getElementById('file-input'),
  save: document.getElementById('btn-save'),
  stage: document.getElementById('stage'),
  wrap: document.getElementById('canvas-wrap'),
  work: document.getElementById('work-canvas'),
  selection: document.getElementById('selection-canvas'),
  empty: document.getElementById('editor-empty'),
  hint: document.getElementById('editor-hint'),
  zoom: document.getElementById('zoom-label'),
  brush: document.getElementById('brush-size'),
  brushLabel: document.getElementById('brush-label'),
  tol: document.getElementById('tol'),
  tolLabel: document.getElementById('tol-label'),
  selectionMode: document.getElementById('selection-mode'),
  pickActions: document.getElementById('pick-actions'),
  pickScope: document.getElementById('pick-scope'),
  pickCount: document.getElementById('pick-count'),
  pickColor: document.getElementById('pick-color'),
  undo: document.getElementById('btn-undo'),
  redo: document.getElementById('btn-redo'),
  reset: document.getElementById('btn-reset'),
  auto: document.getElementById('btn-auto'),
  fit: document.getElementById('btn-fit'),
  done: document.getElementById('btn-done'),
  cancel: document.getElementById('btn-cancel'),
  pickRemove: document.getElementById('pick-remove'),
  pickKeep: document.getElementById('pick-keep'),
  pickClear: document.getElementById('pick-clear'),
  toolButtons: Array.from(document.querySelectorAll('.side-btn[data-tool]'))
};

const workCtx = els.work.getContext('2d', { willReadFrequently: true });
const selCtx = els.selection.getContext('2d', { willReadFrequently: true });

/** 编辑器全部可变状态。 */
const state = {
  ready: false,
  done: false,
  busy: false,
  /** 独立应用模式（自主选图，无面板回传会话）：完成后走本地保存而非回传面板。 */
  standalone: false,
  /** @type {ImageData|null} 原图（只读基准） */
  base: null,
  /** @type {ImageData|null} 工作副本（只改 alpha） */
  work: null,
  width: 0,
  height: 0,
  tool: 'pick',
  brushSize: 24,
  tolerance: DEFAULT_TOLERANCE,
  /** connected=只选边缘连通背景（默认）；global=全局同色（高级）。 */
  selectionMode: 'connected',
  /** @type {Uint8Array|null} 选区掩码 */
  selection: null,
  selectionStats: null,
  selectionColor: '#3c3c3c',
  scale: 1,
  panX: 0,
  panY: 0,
  /** @type {Uint8Array[]} 撤销栈（alpha 快照） */
  history: [],
  /** @type {Uint8Array[]} 重做栈 */
  future: [],
  /** @type {{x: number, y: number}|null} 当前笔画的上一个采样点 */
  stroke: null,
  /** @type {{x: number, y: number, originX: number, originY: number}|null} 平移手势 */
  panning: null,
  spaceHeld: false,
  /** @type {number|null} */
  renderFrame: null,
  /** @type {number|null} */
  hintTimer: null
};

/* ────────────────────────────── 提示 / 按钮状态 ────────────────────────────── */

/**
 * 在左栏显示一条提示（自动淡出）。
 * @param {string} text 提示内容
 * @param {number} [holdMs] 停留时长
 * @returns {void}
 */
function showHint(text, holdMs = 4000) {
  if (!els.hint) return;
  els.hint.textContent = text;
  if (state.hintTimer) clearTimeout(state.hintTimer);
  state.hintTimer = setTimeout(() => {
    if (els.hint && els.hint.textContent === text) els.hint.textContent = '';
  }, holdMs);
  state.hintTimer.unref?.();
}

/**
 * 同步撤销 / 重做按钮的可点状态。
 * @returns {void}
 */
function syncHistoryButtons() {
  if (els.undo) els.undo.disabled = !state.ready || state.history.length === 0;
  if (els.redo) els.redo.disabled = !state.ready || state.future.length === 0;
}

/**
 * 启用 / 禁用需要图片就绪的操作按钮。
 * @param {boolean} enabled 是否可用
 * @returns {void}
 */
function setActionsEnabled(enabled) {
  for (const button of [els.reset, els.auto, els.fit, els.done]) {
    // 独立模式下「完成」无回传会话，禁用它，改用「保存」导出 PNG。
    if (button) button.disabled = !enabled || (button === els.done && state.standalone);
  }
  if (els.save) els.save.disabled = !enabled;
  if (els.undo) els.undo.disabled = !enabled || state.history.length === 0;
  if (els.redo) els.redo.disabled = !enabled || state.future.length === 0;
}

/**
 * 切换忙碌态（回传期间禁用「完成」）。
 * @param {boolean} busy 是否忙碌
 * @returns {void}
 */
function setBusy(busy) {
  state.busy = busy;
  if (els.done) els.done.disabled = busy || state.standalone || !state.ready || state.done;
  if (els.save) els.save.disabled = busy || !state.ready;
  if (els.cancel) els.cancel.disabled = busy;
}

/* ────────────────────────────── 渲染 ────────────────────────────── */

/**
 * 请求下一帧重绘工作画布（笔画过程中高频调用时合并成一帧）。
 * @returns {void}
 */
function scheduleRender() {
  if (state.renderFrame !== null) return;
  state.renderFrame = requestAnimationFrame(() => {
    state.renderFrame = null;
    renderWork();
  });
}

/** 把工作副本刷到可见画布。 @returns {void} */
function renderWork() {
  if (!state.work) return;
  workCtx.putImageData(state.work, 0, 0);
}

/** 把选区掩码刷成半透明高亮层。 @returns {void} */
function renderSelection() {
  if (!state.selection || !state.width || !state.height) {
    selCtx.clearRect(0, 0, state.width, state.height);
    return;
  }
  const overlay = selCtx.createImageData(state.width, state.height);
  const out = overlay.data;
  const mask = state.selection;
  const [r, g, b, a] = SELECTION_RGBA;
  for (let i = 0; i < mask.length; i += 1) {
    if (!mask[i]) continue;
    const at = i * 4;
    out[at] = r;
    out[at + 1] = g;
    out[at + 2] = b;
    out[at + 3] = a;
  }
  selCtx.putImageData(overlay, 0, 0);
}

/** 同步缩放比例标签。 @returns {void} */
function syncZoomLabel() {
  if (els.zoom) els.zoom.textContent = `${Math.round(state.scale * 100)}%`;
}

/** 应用平移 / 缩放变换。 @returns {void} */
function applyTransform() {
  if (!els.wrap) return;
  els.wrap.style.transform = `translate(${state.panX}px, ${state.panY}px) scale(${state.scale})`;
  syncZoomLabel();
}

/* ────────────────────────────── 撤销 / 重做 ────────────────────────────── */

/**
 * 取当前工作副本的 alpha 快照。
 * @returns {Uint8Array} alpha 通道副本
 */
function alphaSnapshot() {
  const data = state.work ? state.work.data : null;
  const total = state.width * state.height;
  const snapshot = new Uint8Array(total);
  if (!data) return snapshot;
  for (let i = 0; i < total; i += 1) snapshot[i] = data[i * 4 + 3];
  return snapshot;
}

/** 记录一次撤销点（栈满丢弃最旧），并清空重做栈。 @returns {void} */
function pushHistory() {
  if (!state.work) return;
  state.history.push(alphaSnapshot());
  while (state.history.length > UNDO_DEPTH) state.history.shift();
  state.future.length = 0;
  syncHistoryButtons();
}

/**
 * 把 alpha 快照写回工作副本。
 * @param {Uint8Array} snapshot alpha 快照
 * @returns {void}
 */
function applyAlpha(snapshot) {
  const data = state.work ? state.work.data : null;
  if (!data || !snapshot) return;
  const total = state.width * state.height;
  for (let i = 0; i < total; i += 1) data[i * 4 + 3] = snapshot[i];
  renderWork();
}

/** 撤销一步。 @returns {void} */
function undo() {
  if (!state.ready || state.history.length === 0) return;
  const snapshot = state.history.pop();
  state.future.push(alphaSnapshot());
  while (state.future.length > UNDO_DEPTH) state.future.shift();
  applyAlpha(snapshot);
  syncHistoryButtons();
}

/** 重做一步。 @returns {void} */
function redo() {
  if (!state.ready || state.future.length === 0) return;
  const snapshot = state.future.pop();
  state.history.push(alphaSnapshot());
  while (state.history.length > UNDO_DEPTH) state.history.shift();
  applyAlpha(snapshot);
  syncHistoryButtons();
}

/* ────────────────────────────── 选区（吸色） ────────────────────────────── */

/** 清空选区并隐藏选区操作区。 @returns {void} */
function clearSelection() {
  state.selection = null;
  state.selectionStats = null;
  renderSelection();
  syncPickUI();
}

/** 同步选区计数 / 操作区显示。 @returns {void} */
function syncPickUI() {
  const hasSelection = Boolean(state.selection);
  els.pickActions?.classList.toggle('is-hidden', !hasSelection);
  if (els.pickCount && state.selection) {
    let count = 0;
    for (let i = 0; i < state.selection.length; i += 1) {
      if (state.selection[i]) count += 1;
    }
    els.pickCount.textContent = String(count);
  }
  if (els.pickScope && state.selectionStats) {
    const stats = state.selectionStats;
    els.pickScope.textContent = stats.mode === 'connected'
      ? `安全选区 · 已保护 ${stats.protectedCount} 个内部同色像素`
      : `高级全局选区 · 可能包含角色内部`;
  }
  if (els.pickColor) els.pickColor.style.background = state.selectionColor;
}

/**
 * 以点击处颜色为基准建立选区。默认只选与画布边缘连通的背景，
 * 角色内部即使存在完全相同的颜色也不会被纳入，避免脸部、围裙被挖穿。
 * @param {number} x 图像 x 坐标
 * @param {number} y 图像 y 坐标
 * @returns {void}
 */
function pickColorAt(x, y) {
  if (!state.work) return;
  const data = state.work.data;
  const total = state.width * state.height;
  const at = (y * state.width + x) * 4;
  const r = data[at];
  const g = data[at + 1];
  const b = data[at + 2];
  const result = selectSimilarPixels(
    data, state.width, state.height, x, y,
    clampTolerance(state.tolerance), { mode: state.selectionMode }
  );
  state.selection = result.mask;
  state.selectionStats = result;
  state.selectionColor = `rgb(${r}, ${g}, ${b})`;
  renderSelection();
  syncPickUI();
  if (!result.mask || result.count === 0) {
    if (state.selectionMode === 'connected' && result.protectedCount > 0) {
      showHint(`已保护角色内部：这 ${result.protectedCount} 个同色像素未与画布边缘连通。请点背景，或切换「全局同色」高级模式`, 6500);
    } else {
      showHint('没有选中可擦除的背景，请换个位置再吸一次');
    }
    return;
  }
  const { ratio } = selectionStats(result, total);
  if (state.selectionMode === 'connected') {
    showHint(`已选中边缘连通背景 ${result.count} 个像素（${(ratio * 100).toFixed(1)}%），角色内部同色区域已保护；确认后点「去除所选」`, 6000);
  } else {
    showHint(`高级模式：已全局选中 ${result.count} 个像素，包含角色内部同色区域，请谨慎确认`, 6000);
  }
}

/**
 * 把选区应用到 alpha：去除（alpha=0）或保留（还原原图 alpha）。
 * @param {boolean} keep true 表示保留所选
 * @returns {void}
 */
function applySelection(keep) {
  if (!state.selection || !state.work || !state.base) return;
  pushHistory();
  const data = state.work.data;
  const base = state.base.data;
  const mask = state.selection;
  let changed = 0;
  for (let i = 0; i < mask.length; i += 1) {
    if (!mask[i]) continue;
    const at = i * 4;
    const next = keep ? base[at + 3] : 0;
    if (data[at + 3] !== next) {
      data[at + 3] = next;
      changed += 1;
    }
  }
  clearSelection();
  renderWork();
  showHint(keep ? `已保留所选 ${changed} 个像素` : `已去除所选 ${changed} 个像素`);
}

/* ────────────────────────────── 笔刷 ────────────────────────────── */

/** 画笔半径（图像像素）。 @returns {number} 半径 */
function brushRadius() {
  return Math.max(BRUSH_MIN / 2, state.brushSize / 2);
}

/**
 * 在一点落一个软边笔刷印子。
 *  - erase：alpha 按 falloff 衰减到 0（软边）；
 *  - restore：alpha 按 falloff 回归原图（RGB 本来就是原图，无需还原颜色）。
 * @param {number} cx 圆心 x（图像坐标，可为小数）
 * @param {number} cy 圆心 y
 * @returns {void}
 */
function paintDab(cx, cy) {
  if (!state.work || !state.base || state.tool === 'pick') return;
  const radius = brushRadius();
  const soft = Math.max(1, radius * BRUSH_SOFT_RATIO);
  const data = state.work.data;
  const base = state.base.data;
  const minX = Math.max(0, Math.floor(cx - radius));
  const maxX = Math.min(state.width - 1, Math.ceil(cx + radius));
  const minY = Math.max(0, Math.floor(cy - radius));
  const maxY = Math.min(state.height - 1, Math.ceil(cy + radius));
  const erasing = state.tool === 'erase';
  for (let y = minY; y <= maxY; y += 1) {
    const dy = y + 0.5 - cy;
    for (let x = minX; x <= maxX; x += 1) {
      const dx = x + 0.5 - cx;
      const distance = Math.sqrt(dx * dx + dy * dy);
      if (distance > radius) continue;
      const falloff = distance <= radius - soft ? 1 : (radius - distance) / soft;
      const at = (y * state.width + x) * 4;
      const current = data[at + 3];
      if (erasing) {
        const next = Math.round(current * (1 - falloff));
        if (next < current) data[at + 3] = next;
      } else {
        const target = base[at + 3];
        const next = Math.round(current + (target - current) * falloff);
        if (next > current) data[at + 3] = next;
      }
    }
  }
}

/**
 * 沿两点之间的线段连续落笔，避免快速拖动出现断点。
 * @param {number} x 目标 x
 * @param {number} y 目标 y
 * @returns {void}
 */
function strokeTo(x, y) {
  const from = state.stroke;
  if (!from) return;
  const radius = brushRadius();
  const step = Math.max(1, radius * 0.4);
  const dx = x - from.x;
  const dy = y - from.y;
  const distance = Math.sqrt(dx * dx + dy * dy);
  const count = Math.max(1, Math.ceil(distance / step));
  for (let i = 1; i <= count; i += 1) {
    const t = i / count;
    paintDab(from.x + dx * t, from.y + dy * t);
  }
  state.stroke = { x, y };
}

/* ────────────────────────────── 自动抠图 / 重置 ────────────────────────────── */

/**
 * 以原图为基准重跑自动抠图（带当前容差）。
 * @param {{silent?: boolean}} [options] silent 时不弹提示
 * @returns {void}
 */
function runAutoCutout(options = {}) {
  if (!state.work || !state.base) return;
  pushHistory();
  state.work.data.set(state.base.data);
  const stats = autoCutoutPixels(state.work.data, state.width, state.height, state.tolerance);
  clearSelection();
  renderWork();
  if (options.silent) return;
  const percent = (stats.removedRatio * 100).toFixed(1);
  if (stats.removedRatio > 0.95) {
    showHint(`自动抠图去掉了 ${percent}% 的像素，几乎把整张图都当成背景了：可点「撤销」或换用「恢复」笔刷找回`);
    return;
  }
  showHint(`自动抠图完成：去掉 ${percent}% 像素（识别到 ${stats.clusters.length} 个背景色）`);
}

/** 恢复到原图（alpha 全部还原）。 @returns {void} */
function resetToOriginal() {
  if (!state.work || !state.base) return;
  pushHistory();
  state.work.data.set(state.base.data);
  clearSelection();
  renderWork();
  showHint('已恢复到原图');
}

/* ────────────────────────────── 视图（缩放 / 平移） ────────────────────────────── */

/** 缩放到适口大小并居中。 @returns {void} */
function fitToWindow(retry = true) {
  if (!state.width || !state.height || !els.stage) return;
  const rect = els.stage.getBoundingClientRect();
  if (rect.width < 40 || rect.height < 40) {
    // 窗口还没完成布局（刚创建、尚未显示）：下一帧再试一次，避免首屏缩放算歪。
    if (retry) requestAnimationFrame(() => fitToWindow(false));
    return;
  }
  const usableWidth = Math.max(80, rect.width - 48);
  const usableHeight = Math.max(80, rect.height - 48);
  const scale = Math.min(usableWidth / state.width, usableHeight / state.height);
  state.scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));
  state.panX = (rect.width - state.width * state.scale) / 2;
  state.panY = (rect.height - state.height * state.scale) / 2;
  applyTransform();
}

/**
 * 围绕某个屏幕点缩放。
 * @param {number} clientX 屏幕 x
 * @param {number} clientY 屏幕 y
 * @param {number} factor 缩放系数
 * @returns {void}
 */
function zoomAt(clientX, clientY, factor) {
  if (!els.stage) return;
  const rect = els.stage.getBoundingClientRect();
  const px = clientX - rect.left;
  const py = clientY - rect.top;
  const next = Math.min(MAX_SCALE, Math.max(MIN_SCALE, state.scale * factor));
  if (Math.abs(next - state.scale) < 0.0001) return;
  const ratio = next / state.scale;
  state.panX = px - (px - state.panX) * ratio;
  state.panY = py - (py - state.panY) * ratio;
  state.scale = next;
  applyTransform();
}

/**
 * 把屏幕事件坐标换算为图像像素坐标。
 * @param {PointerEvent} event 指针事件
 * @param {boolean} [clampInside] 越界时是否夹取到画布内（拖动中为 true）
 * @returns {{x: number, y: number}|null} 图像坐标；不允许夹取且越界时为 null
 */
function toImagePoint(event, clampInside = false) {
  if (!state.width || !state.height) return null;
  const rect = els.work.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  const rawX = ((event.clientX - rect.left) / rect.width) * state.width;
  const rawY = ((event.clientY - rect.top) / rect.height) * state.height;
  if (!clampInside && (rawX < 0 || rawY < 0 || rawX >= state.width || rawY >= state.height)) {
    return null;
  }
  return {
    x: Math.min(state.width - 1, Math.max(0, Math.floor(rawX))),
    y: Math.min(state.height - 1, Math.max(0, Math.floor(rawY)))
  };
}

/* ────────────────────────────── 指针交互 ────────────────────────────── */

/**
 * 按下：中键 / 空格+左键平移；吸色工具取色；其余工具落笔。
 * @param {PointerEvent} event 指针事件
 * @returns {void}
 */
function onPointerDown(event) {
  if (!state.ready || state.busy || state.done) return;
  const panRequested = event.button === 1 || (event.button === 0 && state.spaceHeld);
  if (panRequested) {
    state.panning = { x: event.clientX, y: event.clientY, originX: state.panX, originY: state.panY };
    els.stage.classList.add('is-panning');
    els.stage.setPointerCapture(event.pointerId);
    event.preventDefault();
    return;
  }
  if (event.button !== 0) return;
  const point = toImagePoint(event);
  if (!point) return;
  if (state.tool === 'pick') {
    pickColorAt(point.x, point.y);
    return;
  }
  pushHistory();
  state.stroke = { x: point.x, y: point.y };
  paintDab(point.x, point.y);
  scheduleRender();
  els.stage.setPointerCapture(event.pointerId);
  event.preventDefault();
}

/**
 * 移动：平移视图或延续笔画。
 * @param {PointerEvent} event 指针事件
 * @returns {void}
 */
function onPointerMove(event) {
  if (state.panning) {
    state.panX = state.panning.originX + (event.clientX - state.panning.x);
    state.panY = state.panning.originY + (event.clientY - state.panning.y);
    applyTransform();
    return;
  }
  if (!state.stroke) return;
  const point = toImagePoint(event, true);
  if (!point) return;
  strokeTo(point.x, point.y);
  scheduleRender();
}

/**
 * 抬起 / 取消：结束手势。
 * @param {PointerEvent} event 指针事件
 * @returns {void}
 */
function onPointerUp(event) {
  if (state.panning) {
    state.panning = null;
    els.stage.classList.remove('is-panning');
  }
  state.stroke = null;
  if (els.stage.hasPointerCapture(event.pointerId)) {
    els.stage.releasePointerCapture(event.pointerId);
  }
}

/* ────────────────────────────── 载入与导出 ────────────────────────────── */

/**
 * 解码 dataURL 图片并按最长边 1024 绘制到画布，建立 base / work。
 * @param {string} dataUrl 原图 dataURL
 * @returns {Promise<void>} 完成即就绪
 */
function loadImage(dataUrl) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => {
      try {
        const size = fitSize(image.naturalWidth || image.width, image.naturalHeight || image.height);
        els.work.width = size.w;
        els.work.height = size.h;
        els.work.style.width = `${size.w}px`;
        els.work.style.height = `${size.h}px`;
        els.selection.width = size.w;
        els.selection.height = size.h;
        els.selection.style.width = `${size.w}px`;
        els.selection.style.height = `${size.h}px`;
        workCtx.clearRect(0, 0, size.w, size.h);
        workCtx.drawImage(image, 0, 0, size.w, size.h);
        const base = workCtx.getImageData(0, 0, size.w, size.h);
        state.base = base;
        state.work = new ImageData(new Uint8ClampedArray(base.data), size.w, size.h);
        state.width = size.w;
        state.height = size.h;
        state.history.length = 0;
        state.future.length = 0;
        state.selection = null;
        selCtx.clearRect(0, 0, size.w, size.h);
        syncPickUI();
        renderWork();
        resolve();
      } catch (error) {
        reject(error instanceof Error ? error : new Error('图片解码失败，请换一张图片重试'));
      }
    };
    image.onerror = () => reject(new Error('图片解码失败，请换一张图片重试'));
    image.src = dataUrl;
  });
}

/**
 * 完成：导出 PNG dataURL 交回主进程（主进程转交面板并关闭本窗）。
 * @returns {Promise<void>} 完成即结束
 */
async function finish() {
  if (!state.ready || state.busy || state.done) return;
  setBusy(true);
  try {
    // 导出前先同步刷一次画布：笔画的重绘是 rAF 批处理的，窗口被遮挡时 rAF 会被节流，
    // 不刷就可能导出上一帧的像素。
    renderWork();
    const dataUrl = els.work.toDataURL('image/png');
    const result = await window.buddyAPI.roleEditorSubmit({ dataUrl });
    if (result && result.ok) {
      state.done = true;
      setBusy(false);
      setActionsEnabled(false);
      showHint('已回传抠图结果，正在返回面板…', 8000);
      return;
    }
    setBusy(false);
    showHint((result && result.error && result.error.message) || '回传失败，请重试');
  } catch (error) {
    setBusy(false);
    showHint((error && error.message) || '回传失败，请重试');
  }
}

/* ────────────────────────────── 自主选图 / 本地保存（独立应用模式） ────────────────────────────── */

/**
 * 独立应用模式：从本地选择图片作为原图，不经过面板暂存会话。
 * 复用与面板上传相同的格式白名单与 10MB 上限；解码走 FileReader（本地内存，零网络）。
 * @param {File} file 用户选择的图片
 * @returns {Promise<void>} 完成即就绪
 */
async function openLocalFile(file) {
  if (!file) return;
  const ext = String(file.name || '').split('.').pop().toLowerCase();
  const accepted = ['image/png', 'image/jpeg', 'image/webp'].includes(file.type)
    || ['png', 'jpg', 'jpeg', 'webp'].includes(ext);
  if (!accepted) throw new Error('仅支持 PNG / JPG / JPEG / WEBP 图片');
  if (Number(file.size) > 10 * 1024 * 1024) throw new Error('图片过大，请选择 10MB 以内的图片');

  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('图片读取失败，请重试'));
    reader.readAsDataURL(file);
  });
  await loadImage(dataUrl);
  // 独立打开时主进程没有待回传会话：重置为「可编辑」状态，完成按钮在此模式下用于本地保存。
  state.standalone = true;
  state.ready = true;
  state.done = false;
  els.empty?.classList.add('is-hidden');
  fitToWindow();
  setActionsEnabled(true);
  runAutoCutout({ silent: true });
  showHint('已自动识别背景并抠图，可继续精修；完成后点「保存」导出 PNG');
}

/**
 * 把当前画布导出为 PNG，经系统对话框保存到用户选择的位置。
 * 走 TOOL_SAVE 通道（tool=cutout），与画板共用同一套保存逻辑，不新增 IPC。
 * @returns {Promise<void>} 完成即返回
 */
async function saveLocal() {
  if (!state.ready || state.busy) return;
  setBusy(true);
  try {
    renderWork();
    const dataUrl = els.work.toDataURL('image/png');
    const result = await window.buddyAPI.toolSave({
      tool: 'cutout',
      dataUrl,
      suggestedName: 'Buddy-抠图.png'
    });
    setBusy(false);
    if (result && result.ok && result.data && result.data.canceled) return;
    if (result && result.ok) {
      showHint(`已保存到 ${result.data.name || '本地'}，可到「应用 → 角色」上传为桌宠形象`);
      return;
    }
    showHint((result && result.error && result.error.message) || '保存失败，请重试');
  } catch (error) {
    setBusy(false);
    showHint((error && error.message) || '保存失败，请重试');
  }
}

/* ────────────────────────────── 事件绑定 ────────────────────────────── */

/** 绑定工具栏 / 侧栏 / 画布的全部交互。 @returns {void} */
function bindEvents() {
  els.open?.addEventListener('click', () => els.fileInput?.click());
  els.fileInput?.addEventListener('change', async () => {
    const file = els.fileInput.files && els.fileInput.files[0];
    els.fileInput.value = '';
    if (!file) return;
    try {
      await openLocalFile(file);
    } catch (error) {
      showHint((error && error.message) || '图片载入失败，请重试', 8000);
    }
  });
  els.save?.addEventListener('click', () => saveLocal());

  for (const button of els.toolButtons) {
    button.addEventListener('click', () => {
      const tool = button.dataset.tool;
      if (!tool) return;
      state.tool = tool;
      for (const item of els.toolButtons) item.classList.toggle('is-active', item === button);
    });
  }

  els.brush?.addEventListener('input', () => {
    const value = Number(els.brush.value);
    state.brushSize = Number.isFinite(value)
      ? Math.min(BRUSH_MAX, Math.max(BRUSH_MIN, Math.round(value)))
      : 24;
    if (els.brushLabel) els.brushLabel.textContent = String(state.brushSize);
  });

  els.tol?.addEventListener('input', () => {
    state.tolerance = clampTolerance(els.tol.value);
    if (els.tolLabel) els.tolLabel.textContent = String(state.tolerance);
  });

  els.selectionMode?.addEventListener('change', () => {
    state.selectionMode = els.selectionMode.value === 'global' ? 'global' : 'connected';
    clearSelection();
    showHint(state.selectionMode === 'connected'
      ? '安全模式：只选择与画布边缘连通的背景，角色内部同色区域不会被误删'
      : '已切换高级全局选色：会选中全图所有相似颜色，请谨慎操作', 6000);
  });

  els.undo?.addEventListener('click', () => undo());
  els.redo?.addEventListener('click', () => redo());
  els.reset?.addEventListener('click', () => resetToOriginal());
  els.auto?.addEventListener('click', () => runAutoCutout());
  els.fit?.addEventListener('click', () => fitToWindow());
  els.done?.addEventListener('click', () => finish());
  els.cancel?.addEventListener('click', () => window.close());

  els.pickRemove?.addEventListener('click', () => applySelection(false));
  els.pickKeep?.addEventListener('click', () => applySelection(true));
  els.pickClear?.addEventListener('click', () => clearSelection());

  els.stage?.addEventListener('pointerdown', onPointerDown);
  els.stage?.addEventListener('pointermove', onPointerMove);
  els.stage?.addEventListener('pointerup', onPointerUp);
  els.stage?.addEventListener('pointercancel', onPointerUp);
  els.stage?.addEventListener('wheel', (event) => {
    if (!state.ready) return;
    event.preventDefault();
    zoomAt(event.clientX, event.clientY, event.deltaY < 0 ? 1.12 : 1 / 1.12);
  }, { passive: false });
  // 阻止画布区域的右键菜单，避免误操作打断笔画。
  els.stage?.addEventListener('contextmenu', (event) => event.preventDefault());

  window.addEventListener('keydown', (event) => {
    if (event.key === ' ') {
      state.spaceHeld = true;
      els.stage?.classList.add('is-pan');
      event.preventDefault();
      return;
    }
    const meta = event.ctrlKey || event.metaKey;
    if (meta && (event.key === 'z' || event.key === 'Z')) {
      event.preventDefault();
      if (event.shiftKey) redo();
      else undo();
      return;
    }
    if (meta && (event.key === 'y' || event.key === 'Y')) {
      event.preventDefault();
      redo();
      return;
    }
    if (event.key === 'Escape') clearSelection();
  });

  window.addEventListener('keyup', (event) => {
    if (event.key === ' ') {
      state.spaceHeld = false;
      els.stage?.classList.remove('is-pan');
    }
  });

  window.addEventListener('resize', () => {
    if (!state.ready) return;
    applyTransform();
  });
}

/**
 * 启动：取回主进程暂存的原图 → 解码 → 适应窗口 → 自动抠图。
 * @returns {Promise<void>} 完成即启动结束
 */
async function boot() {
  bindEvents();
  setActionsEnabled(false);
  if (els.brush) els.brush.value = String(state.brushSize);
  if (els.brushLabel) els.brushLabel.textContent = String(state.brushSize);
  if (els.tol) els.tol.value = String(state.tolerance);
  if (els.tolLabel) els.tolLabel.textContent = String(state.tolerance);
  if (els.selectionMode) els.selectionMode.value = state.selectionMode;
  syncPickUI();

  try {
    const response = await window.buddyAPI.roleEditorPayload();
    if (!response || !response.ok || !response.data || !response.data.dataUrl) {
      // 独立应用模式：没有面板暂存会话 → 等待用户自主选择图片。
      state.standalone = true;
      if (els.empty) els.empty.textContent = '点击左上角「📂 选择图片」导入一张本地图片开始抠图';
      showHint('独立模式：请先「选择图片」，抠好后点「保存」导出 PNG', 8000);
      return;
    }
    await loadImage(response.data.dataUrl);
    state.ready = true;
    els.empty?.classList.add('is-hidden');
    fitToWindow();
    setActionsEnabled(true);
    // 初始状态就是自动抠图结果；第一层撤销点已由 runAutoCutout 内部记录，撤销即回原图。
    runAutoCutout({ silent: true });
    showHint('已自动识别背景并抠图，可继续用左侧工具精修');
  } catch (error) {
    els.empty?.classList.remove('is-hidden');
    if (els.empty) els.empty.textContent = (error && error.message) || '图片载入失败，请点击「选择图片」重试';
    showHint((error && error.message) || '图片载入失败，请重试', 8000);
  }
}

boot();


/* v2.8.0 通用自绘标题栏接线：无框窗窗口控制复用 companion:action，零新增 IPC 通道。 */
(function bindUiWinbar() {
  if (typeof document.querySelector !== 'function') return; // 测试 harness / 旧环境降级
  const bar = document.querySelector('.ui-winbar');
  if (!bar || !window.buddyAPI || typeof window.buddyAPI.companionAction !== 'function') return;
  const target = bar.dataset.win || 'companion';
  const ctl = (action) => {
    try {
      const r = window.buddyAPI.companionAction(action, { target });
      if (r && typeof r.catch === 'function') r.catch(() => {});
    } catch (_) { /* 测试 harness 无该能力时静默降级 */ }
  };
  bar.querySelector('.ui-win-min')?.addEventListener('click', () => ctl('windowMin'));
  bar.querySelector('.ui-win-max')?.addEventListener('click', () => ctl('windowMax'));
  bar.querySelector('.ui-win-close')?.addEventListener('click', () => window.close());
})();
