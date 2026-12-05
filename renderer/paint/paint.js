/** Buddy Studio 画板：图层化 Canvas 2D 专业绘图工作台。 */
import {
  DOCUMENT_SIZE, TOOL_IDS, createDocument, cloneDocument, addLayer, duplicateLayer,
  removeLayer, moveLayer, updateLayer, activeLayer, clamp, hexToRgb, rgbToHex,
  pressureSize, normalizeRect, pointInRect
} from './model.js';

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const canvas = $('#paint-canvas');
const ctx = canvas.getContext('2d', { willReadFrequently: true });
const overlay = $('#overlay-canvas');
const octx = overlay.getContext('2d');
const viewport = $('#canvas-viewport');
const frame = $('#canvas-frame');
const status = $('#paint-status');
const layerList = $('#layer-list');
const navigatorCanvas = $('#navigator-canvas');
const navigatorCtx = navigatorCanvas.getContext('2d');
const newDocModal = $('#newdoc-modal');

const HISTORY_LIMIT = 40;
const SHAPE_TOOLS = ['line', 'rectangle', 'ellipse'];
const STROKE_TOOLS = ['brush', 'pencil', 'eraser'];
const TOOL_NAMES = {
  brush: '画笔', pencil: '铅笔', eraser: '橡皮', select: '选区', line: '直线', rectangle: '矩形', ellipse: '椭圆',
  fill: '油漆桶', eyedropper: '吸色', text: '文字', hand: '抓手', zoom: '缩放'
};

/**
 * 新建可立即绘画的文档。
 *
 * 旧版直接用 createDocument()：里面只有一个锁定的「背景」图层且它被设为当前层，
 * 于是画笔 / 填充 / 文字 / 橡皮全部被 currentLayerCanvas() 拒绝，用户打开画板
 * 就画不出任何东西——这是「画画软件功能无法使用」的根因。
 * 现在固定带一个空白绘画层并设为当前层；背景仍锁定并垫底色。
 */
function freshDocument(width = DOCUMENT_SIZE.width, height = DOCUMENT_SIZE.height) {
  const next = createDocument(width, height);
  addLayer(next, '图层 1');
  return next;
}

let doc = freshDocument();
let layerCanvases = new Map();
let past = [];
let future = [];
let tool = 'brush';
let color = '#6fd8a8';
let backgroundColor = '#ffffff';
let docBackground = '#ffffff';
let brushSize = 8;
let brushOpacity = 1;
let brushHardness = 0.8;
let brushSmoothing = 0.55;
let pressureEnabled = true;
let shapeFill = false;
let shapeWidth = 4;
let tolerance = 28;
let zoom = 1;
let panX = 0;
let panY = 0;
let drawing = false;
let panning = false;
let spaceDown = false;
let lastPoint = null;
// 形状工具的锚点必须独立保存：旧版用 lastPoint 兼作锚点，而 pointermove 每帧都
// 覆盖 lastPoint，于是直线 / 矩形 / 椭圆只会画出「最后一小段」，看起来完全不能用。
let shapeStart = null;
let shapeEnd = null;
let shapeShift = false;
let shapeAlt = false;
let selection = null;
let selecting = null;
let selectionDrag = null;
let hoverPoint = null;
let panStart = null;
let statusTimer = 0;
let opacityEditing = false;

function makeCanvas(width = doc.width, height = doc.height, fill = null) {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  const cctx = c.getContext('2d', { willReadFrequently: true });
  if (fill) {
    cctx.fillStyle = fill;
    cctx.fillRect(0, 0, width, height);
  }
  return c;
}

function copyCanvas(source) {
  const c = document.createElement('canvas');
  c.width = source.width;
  c.height = source.height;
  c.getContext('2d').drawImage(source, 0, 0);
  return c;
}

function syncOverlay() {
  if (overlay.width !== doc.width) overlay.width = doc.width;
  if (overlay.height !== doc.height) overlay.height = doc.height;
}

function applyCanvasBackground() {
  canvas.classList.toggle('is-transparent', docBackground === 'transparent');
}

function ensureLayerCanvases() {
  for (const layer of doc.layers) {
    if (!layerCanvases.has(layer.id)) {
      const fill = layer.locked ? (docBackground === 'transparent' ? null : docBackground) : null;
      layerCanvases.set(layer.id, makeCanvas(doc.width, doc.height, fill));
    }
  }
  for (const id of [...layerCanvases.keys()]) {
    if (!doc.layers.some((layer) => layer.id === id)) layerCanvases.delete(id);
  }
  syncOverlay();
}

function captureState() {
  return { doc: cloneDocument(doc), pixels: new Map([...layerCanvases].map(([id, c]) => [id, copyCanvas(c)])) };
}

function restoreState(state) {
  doc = cloneDocument(state.doc);
  layerCanvases = new Map([...state.pixels].map(([id, c]) => [id, copyCanvas(c)]));
  ensureLayerCanvases();
  canvas.width = doc.width;
  canvas.height = doc.height;
  selection = null;
  selecting = null;
  selectionDrag = null;
  fitCanvas();
  renderAll();
}

function pushHistory() {
  past.push(captureState());
  if (past.length > HISTORY_LIMIT) past.shift();
  future = [];
  updateHistoryUI();
}

function undo() {
  if (!past.length) return setStatus('没有可撤销的操作');
  future.push(captureState());
  restoreState(past.pop());
  setStatus('已撤销');
}

function redo() {
  if (!future.length) return setStatus('没有可重做的操作');
  past.push(captureState());
  restoreState(future.pop());
  setStatus('已重做');
}

function setStatus(text, sticky = false) {
  window.clearTimeout(statusTimer);
  status.textContent = text;
  if (!sticky) statusTimer = window.setTimeout(() => { status.textContent = '就绪 · 本地创作，不会上传画布'; }, 3200);
}

function compositeTo(target, clear = true) {
  if (clear) target.clearRect(0, 0, target.canvas.width, target.canvas.height);
  for (const layer of doc.layers) {
    if (!layer.visible) continue;
    const source = layerCanvases.get(layer.id);
    if (!source) continue;
    target.save();
    target.globalAlpha = layer.opacity;
    target.globalCompositeOperation = layer.blend;
    target.drawImage(source, 0, 0);
    target.restore();
  }
}

function renderCanvas() {
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.restore();
  compositeTo(ctx);
}

function renderNavigator() {
  navigatorCtx.clearRect(0, 0, navigatorCanvas.width, navigatorCanvas.height);
  navigatorCtx.fillStyle = '#0c0e13';
  navigatorCtx.fillRect(0, 0, navigatorCanvas.width, navigatorCanvas.height);
  const scale = Math.min(navigatorCanvas.width / doc.width, navigatorCanvas.height / doc.height);
  const w = doc.width * scale;
  const h = doc.height * scale;
  navigatorCtx.drawImage(canvas, (navigatorCanvas.width - w) / 2, (navigatorCanvas.height - h) / 2, w, h);
}

function layerThumb(layer) {
  const source = layerCanvases.get(layer.id);
  const thumb = makeCanvas(76, 60);
  const tctx = thumb.getContext('2d');
  tctx.fillStyle = '#ffffff';
  tctx.fillRect(0, 0, thumb.width, thumb.height);
  if (source) {
    const scale = Math.min(thumb.width / doc.width, thumb.height / doc.height);
    const w = doc.width * scale;
    const h = doc.height * scale;
    tctx.drawImage(source, (thumb.width - w) / 2, (thumb.height - h) / 2, w, h);
  }
  return thumb.toDataURL('image/png');
}

function renderLayerList() {
  layerList.innerHTML = '';
  for (const layer of [...doc.layers].reverse()) {
    const row = document.createElement('div');
    row.className = `layer-row${layer.id === doc.activeLayerId ? ' is-active' : ''}${layer.visible ? '' : ' is-hidden-layer'}`;
    row.dataset.layerId = layer.id;
    row.innerHTML = `
      <button class="layer-eye" type="button" title="${layer.visible ? '隐藏' : '显示'}图层">${layer.visible ? '◉' : '○'}</button>
      <img class="layer-thumb" alt="" src="${layerThumb(layer)}" />
      <span class="layer-name"></span>
      <button class="layer-lock" type="button" title="${layer.locked ? '解锁图层（解锁后才能绘画）' : '锁定图层（防止误改）'}">${layer.locked ? '🔒' : '🔓'}</button>`;
    const nameEl = row.querySelector('.layer-name');
    nameEl.textContent = layer.name;
    row.addEventListener('click', (event) => {
      if (event.target.closest('.layer-eye') || event.target.closest('.layer-lock')) return;
      doc.activeLayerId = layer.id;
      renderAll();
    });
    row.querySelector('.layer-eye').addEventListener('click', () => {
      pushHistory();
      updateLayer(doc, layer.id, { visible: !layer.visible });
      renderAll();
    });
    // 锁定状态可直接点小锁切换：背景层解锁后也能画，不用再「新建图层」绕路。
    row.querySelector('.layer-lock').addEventListener('click', () => {
      pushHistory();
      updateLayer(doc, layer.id, { locked: !layer.locked });
      doc.activeLayerId = layer.id;
      renderAll();
      setStatus(layer.locked ? '图层已解锁，可以绘画' : '图层已锁定，防止误改');
    });
    // 双击图层名就地重命名。
    nameEl.addEventListener('dblclick', (event) => {
      event.stopPropagation();
      const input = document.createElement('input');
      input.className = 'layer-rename';
      input.value = layer.name;
      input.maxLength = 40;
      let done = false;
      const commit = (keep) => {
        if (done) return;
        done = true;
        const next = input.value.trim();
        if (keep && next && next !== layer.name) {
          pushHistory();
          updateLayer(doc, layer.id, { name: next });
          setStatus('图层已重命名');
        }
        renderAll();
      };
      input.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Enter') commit(true);
        if (e.key === 'Escape') commit(false);
      });
      input.addEventListener('blur', () => commit(true), { once: true });
      nameEl.replaceWith(input);
      input.focus();
      input.select();
    });
    layerList.appendChild(row);
  }
  const active = activeLayer(doc);
  $('#layer-count').textContent = String(doc.layers.length);
  $('#layer-blend').value = active?.blend || 'source-over';
  $('#layer-opacity').value = String(Math.round((active?.opacity ?? 1) * 100));
  $('#layer-opacity-label').textContent = `${Math.round((active?.opacity ?? 1) * 100)}%`;
  $('#layer-delete').disabled = !active || active.locked || doc.layers.length <= 1;
  // 锁定图层不能清空：按钮置灰，避免点了只弹一句错误像是功能坏了。
  $('#act-clear').disabled = !active || active.locked;
  $('#layer-duplicate').disabled = doc.layers.length >= 32;
  $('#layer-add').disabled = doc.layers.length >= 32;
  const index = doc.layers.findIndex((l) => l.id === doc.activeLayerId);
  $('#layer-merge').disabled = index <= 0 || Boolean(active?.locked);
  $('#layer-flip-h').disabled = !active || active.locked;
  $('#layer-flip-v').disabled = !active || active.locked;
  $('#memory-status').textContent = `图层 ${doc.layers.length} / 32`;
}

function updateHistoryUI() {
  $('#history-status').textContent = `历史 ${past.length} / ${HISTORY_LIMIT}`;
  $('#act-undo').disabled = past.length === 0;
  $('#act-redo').disabled = future.length === 0;
}

function updateSelectionUI() {
  const info = $('#selection-info');
  if (info) {
    info.textContent = selection
      ? `选区 ${Math.round(selection.width)} × ${Math.round(selection.height)} · 起点 (${Math.round(selection.x)}, ${Math.round(selection.y)})`
      : '未选择区域';
  }
  const clear = $('#selection-clear');
  if (clear) clear.disabled = !selection;
}

function renderAll() {
  renderCanvas();
  renderNavigator();
  renderLayerList();
  updateHistoryUI();
  updateToolUI();
  renderOverlay();
  updateSelectionUI();
}

function applyView() {
  frame.style.width = `${doc.width * zoom}px`;
  frame.style.height = `${doc.height * zoom}px`;
  frame.style.transform = `translate(calc(-50% + ${panX}px), calc(-50% + ${panY}px))`;
  $('#zoom-label').textContent = `${Math.round(zoom * 100)}%`;
  renderNavigator();
  renderOverlay();
}

function fitCanvas() {
  const pad = 64;
  zoom = clamp(Math.min((viewport.clientWidth - pad) / doc.width, (viewport.clientHeight - pad) / doc.height), 0.1, 2);
  panX = 0;
  panY = 0;
  applyView();
}

function setZoom(next, clientX, clientY) {
  const old = zoom;
  zoom = clamp(next, 0.1, 4);
  if (clientX !== undefined && clientY !== undefined) {
    const rect = viewport.getBoundingClientRect();
    const cx = clientX - rect.left - rect.width / 2;
    const cy = clientY - rect.top - rect.height / 2;
    panX = cx - (cx - panX) * (zoom / old);
    panY = cy - (cy - panY) * (zoom / old);
  }
  applyView();
}

function toStage(event) {
  const rect = canvas.getBoundingClientRect();
  return {
    x: clamp((event.clientX - rect.left) * (doc.width / rect.width), 0, doc.width),
    y: clamp((event.clientY - rect.top) * (doc.height / rect.height), 0, doc.height)
  };
}

function currentLayerCanvas() {
  const layer = activeLayer(doc);
  return layer && !layer.locked ? layerCanvases.get(layer.id) : null;
}

/** 有选区时把后续绘制裁剪到选区内（专业软件的常规行为）。 */
function applyClip(tctx) {
  if (!selection) return false;
  tctx.save();
  tctx.beginPath();
  tctx.rect(selection.x, selection.y, selection.width, selection.height);
  tctx.clip();
  return true;
}

function drawStamp(target, point, size, opacity, hardness, eraser) {
  const rgb = hexToRgb(color);
  const radius = Math.max(0.5, size / 2);
  // 铅笔硬度=100% 时 inner==radius 会让径向渐变退化，整笔什么都不画。
  // 留 0.5px 的内外半径差，保证任何硬度都能落笔。
  const inner = Math.min(clamp(hardness, 0.05, 1) * radius, Math.max(0, radius - 0.5));
  const gradient = target.createRadialGradient(point.x, point.y, inner, point.x, point.y, radius);
  const alpha = clamp(opacity, 0.01, 1);
  gradient.addColorStop(0, `rgba(${rgb.r},${rgb.g},${rgb.b},${alpha})`);
  gradient.addColorStop(1, `rgba(${rgb.r},${rgb.g},${rgb.b},0)`);
  target.save();
  target.globalCompositeOperation = eraser ? 'destination-out' : 'source-over';
  target.fillStyle = gradient;
  target.beginPath();
  target.arc(point.x, point.y, radius, 0, Math.PI * 2);
  target.fill();
  target.restore();
}

function strokeSegment(from, to, pressure) {
  const target = currentLayerCanvas();
  if (!target) return;
  const tctx = target.getContext('2d');
  const size = pressureSize(brushSize, pressure, pressureEnabled);
  const dist = Math.hypot(to.x - from.x, to.y - from.y);
  const spacing = Math.max(1, size * (0.12 + (1 - brushSmoothing) * 0.12));
  const steps = Math.max(1, Math.ceil(dist / spacing));
  const clipped = applyClip(tctx);
  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps;
    drawStamp(tctx, { x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t }, size, brushOpacity, tool === 'pencil' ? 1 : brushHardness, tool === 'eraser');
  }
  if (clipped) tctx.restore();
}

/**
 * 形状约束：Shift 让直线吸附 45°、矩形变正方形、椭圆变正圆；Alt 改为从起点向四周绘制。
 */
function constrainShape(from, to, shift, alt) {
  let end = { x: to.x, y: to.y };
  if (shift) {
    const dx = end.x - from.x;
    const dy = end.y - from.y;
    if (tool === 'line') {
      const len = Math.hypot(dx, dy);
      const step = Math.PI / 4;
      const angle = Math.round(Math.atan2(dy, dx) / step) * step;
      end = { x: from.x + Math.cos(angle) * len, y: from.y + Math.sin(angle) * len };
    } else {
      const size = Math.max(Math.abs(dx), Math.abs(dy));
      end = { x: from.x + (dx < 0 ? -size : size), y: from.y + (dy < 0 ? -size : size) };
    }
  }
  const start = alt ? { x: from.x - (end.x - from.x), y: from.y - (end.y - from.y) } : from;
  return { start, end };
}

function drawShapeOn(tctx, start, end) {
  const rect = normalizeRect(start, end);
  tctx.save();
  tctx.globalAlpha = brushOpacity;
  tctx.strokeStyle = color;
  tctx.fillStyle = color;
  tctx.lineWidth = shapeWidth;
  tctx.lineCap = 'round';
  tctx.lineJoin = 'round';
  tctx.beginPath();
  if (tool === 'line') {
    tctx.moveTo(start.x, start.y);
    tctx.lineTo(end.x, end.y);
  } else if (tool === 'rectangle') {
    tctx.rect(rect.x, rect.y, rect.width, rect.height);
  } else if (tool === 'ellipse') {
    tctx.ellipse(rect.x + rect.width / 2, rect.y + rect.height / 2, Math.max(0.1, rect.width / 2), Math.max(0.1, rect.height / 2), 0, 0, Math.PI * 2);
  }
  if (shapeFill && tool !== 'line') tctx.fill();
  else tctx.stroke();
  tctx.restore();
}

/** 松手时才把形状真正写进图层：预览阶段只画在 overlay 上，不污染图层与历史。 */
function commitShape() {
  const target = currentLayerCanvas();
  if (!target || !shapeStart || !shapeEnd) return;
  const { start, end } = constrainShape(shapeStart, shapeEnd, shapeShift, shapeAlt);
  if (Math.hypot(end.x - start.x, end.y - start.y) < 1.5) {
    return setStatus('按住鼠标拖动来绘制形状');
  }
  pushHistory();
  const tctx = target.getContext('2d');
  const clipped = applyClip(tctx);
  drawShapeOn(tctx, start, end);
  if (clipped) tctx.restore();
  setStatus(`${TOOL_NAMES[tool]}已绘制`);
}

function drawSelectionBox(target, rect) {
  const px = 1 / Math.max(zoom, 0.2);
  target.save();
  target.lineWidth = px;
  target.setLineDash([6 * px, 4 * px]);
  target.strokeStyle = 'rgba(0,0,0,.85)';
  target.strokeRect(rect.x, rect.y, rect.width, rect.height);
  target.lineDashOffset = 6 * px;
  target.strokeStyle = '#78e6ff';
  target.strokeRect(rect.x, rect.y, rect.width, rect.height);
  target.restore();
}

function drawBrushCursor(target, point) {
  const size = pressureSize(brushSize, 1, pressureEnabled);
  const radius = Math.max(0.5, size / 2);
  const px = 1 / Math.max(zoom, 0.2);
  target.save();
  target.lineWidth = px;
  target.beginPath();
  target.arc(point.x, point.y, radius, 0, Math.PI * 2);
  target.strokeStyle = 'rgba(0,0,0,.8)';
  target.stroke();
  target.beginPath();
  target.arc(point.x, point.y, Math.max(0.5, radius - px), 0, Math.PI * 2);
  target.strokeStyle = 'rgba(255,255,255,.95)';
  target.stroke();
  target.restore();
}

function textFont() {
  return `${clamp(Number($('#text-size').value) || 48, 8, 240)}px "${$('#text-font').value}"`;
}

function drawTextGhost(target, point) {
  const text = $('#text-input').value.trim();
  if (!text) return;
  target.save();
  target.globalAlpha = 0.45;
  target.fillStyle = color;
  target.textBaseline = 'top';
  target.font = textFont();
  target.fillText(text, point.x, point.y);
  target.restore();
}

function renderOverlay() {
  octx.save();
  octx.setTransform(1, 0, 0, 1, 0, 0);
  octx.clearRect(0, 0, overlay.width, overlay.height);
  octx.restore();
  if (drawing && shapeStart && shapeEnd) {
    const { start, end } = constrainShape(shapeStart, shapeEnd, shapeShift, shapeAlt);
    drawShapeOn(octx, start, end);
  }
  if (selection) drawSelectionBox(octx, selection);
  if (!drawing && hoverPoint) {
    if (STROKE_TOOLS.includes(tool)) drawBrushCursor(octx, hoverPoint);
    else if (tool === 'text') drawTextGhost(octx, hoverPoint);
  }
}

function colorMatches(data, index, target, tol) {
  return Math.abs(data[index] - target[0]) <= tol
    && Math.abs(data[index + 1] - target[1]) <= tol
    && Math.abs(data[index + 2] - target[2]) <= tol
    && Math.abs(data[index + 3] - target[3]) <= tol;
}

function floodFill(target, x, y, tol = tolerance) {
  const tctx = target.getContext('2d', { willReadFrequently: true });
  const { width, height } = target;
  const image = tctx.getImageData(0, 0, width, height);
  const data = image.data;
  const sx = clamp(Math.floor(x), 0, width - 1);
  const sy = clamp(Math.floor(y), 0, height - 1);
  const start = (sy * width + sx) * 4;
  const targetColor = [data[start], data[start + 1], data[start + 2], data[start + 3]];
  const replacement = hexToRgb(color);
  const repl = [replacement.r, replacement.g, replacement.b, 255];
  if (targetColor.every((v, i) => v === repl[i])) return;
  const stack = [[sx, sy]];
  const matches = (px, py) => px >= 0 && py >= 0 && px < width && py < height && colorMatches(data, (py * width + px) * 4, targetColor, tol);
  while (stack.length) {
    const [px, py] = stack.pop();
    if (!matches(px, py)) continue;
    let left = px;
    let right = px;
    while (matches(left - 1, py)) left -= 1;
    while (matches(right + 1, py)) right += 1;
    for (let nx = left; nx <= right; nx += 1) {
      const index = (py * width + nx) * 4;
      data[index] = repl[0]; data[index + 1] = repl[1]; data[index + 2] = repl[2]; data[index + 3] = repl[3];
      if (matches(nx, py - 1)) stack.push([nx, py - 1]);
      if (matches(nx, py + 1)) stack.push([nx, py + 1]);
    }
  }
  tctx.putImageData(image, 0, 0);
}

/** 油漆桶：有选区时只改选区内的像素，选区外保持原样。 */
function fillAt(target, point) {
  if (!selection) {
    floodFill(target, point.x, point.y, tolerance);
    return;
  }
  const temp = copyCanvas(target);
  floodFill(temp, point.x, point.y, tolerance);
  const tctx = target.getContext('2d');
  tctx.save();
  tctx.beginPath();
  tctx.rect(selection.x, selection.y, selection.width, selection.height);
  tctx.clip();
  tctx.clearRect(0, 0, target.width, target.height);
  tctx.drawImage(temp, 0, 0);
  tctx.restore();
}

function sampleColor(point) {
  const pixel = ctx.getImageData(clamp(Math.floor(point.x), 0, doc.width - 1), clamp(Math.floor(point.y), 0, doc.height - 1), 1, 1).data;
  return rgbToHex(pixel[0], pixel[1], pixel[2]);
}

function placeText(point) {
  const target = currentLayerCanvas();
  const text = $('#text-input').value.trim();
  if (!target) return setStatus('当前图层已锁定，先点图层右侧 🔒 解锁');
  if (!text) return setStatus('请输入要放置的文字');
  if (selection && !pointInRect(point, selection)) return setStatus('点在选区外，未放置文字');
  pushHistory();
  const tctx = target.getContext('2d');
  const clipped = applyClip(tctx);
  tctx.globalAlpha = brushOpacity;
  tctx.fillStyle = color;
  tctx.textBaseline = 'top';
  tctx.font = textFont();
  tctx.fillText(text, point.x, point.y);
  if (clipped) tctx.restore();
  renderAll();
  setStatus('文字已放置');
}

function setTool(next) {
  if (!TOOL_IDS.includes(next)) return;
  tool = next;
  updateToolUI();
  renderOverlay();
}

function updateToolUI() {
  $$('.rail-tool').forEach((button) => button.classList.toggle('is-active', button.dataset.tool === tool));
  $('#active-tool-name').textContent = TOOL_NAMES[tool];
  $('#brush-options').classList.toggle('is-hidden', !STROKE_TOOLS.includes(tool));
  $('#shape-options').classList.toggle('is-hidden', !SHAPE_TOOLS.includes(tool));
  $('#fill-options').classList.toggle('is-hidden', tool !== 'fill');
  $('#select-options').classList.toggle('is-hidden', tool !== 'select');
  $('#text-options').classList.toggle('is-hidden', tool !== 'text');
  viewport.classList.toggle('is-hand', tool === 'hand' || spaceDown);
  viewport.classList.toggle('is-zoom', tool === 'zoom');
}

function setColor(next, fromCustom = false) {
  if (!/^#[0-9a-f]{6}$/i.test(next)) return;
  color = next.toLowerCase();
  $('#color-custom').value = color;
  $('#color-hex').value = color.toUpperCase();
  const rgb = hexToRgb(color);
  $('#color-r').value = String(rgb.r);
  $('#color-g').value = String(rgb.g);
  $('#color-b').value = String(rgb.b);
  $('#foreground-color').style.background = color;
  $('#background-color').style.background = backgroundColor;
  $$('.color-dot').forEach((dot) => dot.classList.toggle('is-active', dot.dataset.color.toLowerCase() === color));
  if (fromCustom && ['eraser', 'fill', 'eyedropper'].includes(tool)) setTool('brush');
  renderOverlay();
}

function updateBrushLabels() {
  brushSize = Number($('#brush-size').value);
  brushOpacity = Number($('#brush-opacity').value) / 100;
  brushHardness = Number($('#brush-hardness').value) / 100;
  brushSmoothing = Number($('#brush-smoothing').value) / 100;
  pressureEnabled = $('#pressure-check').checked;
  shapeFill = $('#shape-fill').checked;
  shapeWidth = Number($('#shape-width').value);
  tolerance = Number($('#fill-tolerance').value);
  $('#brush-size-label').textContent = `${brushSize} px`;
  $('#brush-opacity-label').textContent = `${Math.round(brushOpacity * 100)}%`;
  $('#brush-hardness-label').textContent = `${Math.round(brushHardness * 100)}%`;
  $('#brush-smoothing-label').textContent = `${Math.round(brushSmoothing * 100)}%`;
  $('#shape-width-label').textContent = `${shapeWidth} px`;
  $('#fill-tolerance-label').textContent = String(tolerance);
  renderOverlay();
}

function addNewLayer() {
  try {
    pushHistory();
    addLayer(doc, `图层 ${doc.layers.length + 1}`);
    ensureLayerCanvases();
    renderAll();
    setStatus('已新建图层');
  } catch (error) { setStatus(error.message); }
}

function duplicateActiveLayer() {
  try {
    pushHistory();
    duplicateLayer(doc);
    // duplicateLayer 把副本插在源图层上方并把 active 指向副本。
    const activeIndex = doc.layers.findIndex((l) => l.id === doc.activeLayerId);
    const source = doc.layers[activeIndex - 1];
    if (source) layerCanvases.set(doc.activeLayerId, copyCanvas(layerCanvases.get(source.id)));
    ensureLayerCanvases();
    renderAll();
    setStatus('已复制图层');
  } catch (error) { setStatus(error.message); }
}

function deleteActiveLayer() {
  try {
    pushHistory();
    removeLayer(doc);
    ensureLayerCanvases();
    renderAll();
    setStatus('已删除图层');
  } catch (error) { setStatus(error.message); }
}

function clearActiveLayer() {
  const target = currentLayerCanvas();
  if (!target) return setStatus('当前图层已锁定，先点图层右侧 🔒 解锁');
  pushHistory();
  target.getContext('2d').clearRect(0, 0, target.width, target.height);
  renderAll();
  setStatus('当前图层已清空，可撤销');
}

function mergeDown() {
  const index = doc.layers.findIndex((l) => l.id === doc.activeLayerId);
  const upper = doc.layers[index];
  if (index <= 0) return setStatus('已经在最底层，无法向下合并');
  if (!upper || upper.locked) return setStatus('当前图层已锁定，先点 🔒 解锁');
  const lower = doc.layers[index - 1];
  const upperCanvas = layerCanvases.get(upper.id);
  const lowerCanvas = layerCanvases.get(lower.id);
  if (!upperCanvas || !lowerCanvas) return setStatus('图层内容异常，无法合并');
  pushHistory();
  const tctx = lowerCanvas.getContext('2d');
  tctx.save();
  tctx.globalAlpha = upper.opacity;
  tctx.globalCompositeOperation = upper.blend;
  tctx.drawImage(upperCanvas, 0, 0);
  tctx.restore();
  doc.layers.splice(index, 1);
  doc.activeLayerId = lower.id;
  ensureLayerCanvases();
  renderAll();
  setStatus(`已合并到「${lower.name}」`);
}

function flipActiveLayer(axis) {
  const layer = activeLayer(doc);
  const target = currentLayerCanvas();
  if (!layer || !target) return setStatus('当前图层已锁定，先点 🔒 解锁');
  pushHistory();
  const snapshot = copyCanvas(target);
  const tctx = target.getContext('2d');
  tctx.clearRect(0, 0, target.width, target.height);
  tctx.save();
  if (axis === 'h') {
    tctx.translate(target.width, 0);
    tctx.scale(-1, 1);
  } else {
    tctx.translate(0, target.height);
    tctx.scale(1, -1);
  }
  tctx.drawImage(snapshot, 0, 0);
  tctx.restore();
  renderAll();
  setStatus(axis === 'h' ? '图层已水平翻转' : '图层已垂直翻转');
}

function clearSelection() {
  if (!selection) return;
  selection = null;
  selecting = null;
  selectionDrag = null;
  renderAll();
  setStatus('已取消选区');
}

function clearSelectionArea() {
  const target = currentLayerCanvas();
  if (!target || !selection) return;
  pushHistory();
  target.getContext('2d').clearRect(selection.x, selection.y, selection.width, selection.height);
  renderAll();
  setStatus('选区内容已清除');
}

function openNewDocDialog() {
  newDocModal.classList.remove('is-hidden');
  $('#newdoc-width').focus();
  $('#newdoc-width').select();
}

function closeNewDocDialog() {
  newDocModal.classList.add('is-hidden');
}

function createDocumentFromDialog() {
  const width = clamp(Number($('#newdoc-width').value) || DOCUMENT_SIZE.width, 64, 4096);
  const height = clamp(Number($('#newdoc-height').value) || DOCUMENT_SIZE.height, 64, 4096);
  const choice = $('#newdoc-bg').value;
  docBackground = choice === 'transparent' ? 'transparent' : (choice === 'custom' ? backgroundColor : '#ffffff');
  doc = freshDocument(width, height);
  layerCanvases = new Map();
  past = [];
  future = [];
  selection = null;
  selecting = null;
  selectionDrag = null;
  shapeStart = null;
  shapeEnd = null;
  drawing = false;
  ensureLayerCanvases();
  canvas.width = doc.width;
  canvas.height = doc.height;
  applyCanvasBackground();
  $('#document-size').textContent = `${doc.width} × ${doc.height} px`;
  closeNewDocDialog();
  fitCanvas();
  renderAll();
  setStatus(`已创建 ${doc.width} × ${doc.height} 新文档，可直接绘画`);
}

async function savePng() {
  const button = $('#act-save');
  button.disabled = true;
  setStatus('正在合成导出图…');
  try {
    const bgFill = docBackground === 'transparent' ? null : docBackground;
    const full = makeCanvas(doc.width, doc.height, bgFill);
    compositeTo(full.getContext('2d'));
    let output = full;
    if (selection) {
      const w = Math.max(1, Math.round(selection.width));
      const h = Math.max(1, Math.round(selection.height));
      output = makeCanvas(w, h, bgFill);
      output.getContext('2d').drawImage(full, Math.round(selection.x), Math.round(selection.y), w, h, 0, 0, w, h);
    }
    const result = await window.buddyAPI.toolSave({
      tool: 'paint',
      dataUrl: output.toDataURL('image/png'),
      suggestedName: selection ? 'Buddy-Studio-选区.png' : 'Buddy-Studio-画作.png'
    });
    if (result && result.ok) {
      const data = result.data;
      setStatus(data && data.path ? `已保存：${data.name}` : '已取消保存');
    } else {
      setStatus((result && result.error && result.error.message) || '保存失败');
    }
  } catch (error) {
    setStatus(`导出失败：${error.message || '请重试'}`);
  } finally {
    button.disabled = false;
  }
}

// ───────────────────────── 事件接线 ─────────────────────────
$$('.rail-tool').forEach((button) => button.addEventListener('click', () => setTool(button.dataset.tool)));
$('#color-row').addEventListener('click', (event) => {
  const dot = event.target.closest('.color-dot');
  if (dot) setColor(dot.dataset.color);
});
$('#color-custom').addEventListener('input', (event) => setColor(event.target.value, true));
$('#color-hex').addEventListener('change', (event) => {
  let value = event.target.value.trim();
  if (!value.startsWith('#')) value = `#${value}`;
  if (/^#[0-9a-f]{3}$/i.test(value)) value = '#' + value.slice(1).split('').map((c) => c + c).join('');
  if (/^#[0-9a-f]{6}$/i.test(value)) setColor(value, true);
  else event.target.value = color.toUpperCase();
});
for (const channel of ['r', 'g', 'b']) {
  $(`#color-${channel}`).addEventListener('change', () => setColor(rgbToHex($('#color-r').value, $('#color-g').value, $('#color-b').value), true));
}
$('#swap-colors').addEventListener('click', () => {
  const previous = backgroundColor;
  backgroundColor = color;
  setColor(previous, true);
  $('#background-color').style.background = backgroundColor;
});
for (const id of ['brush-size', 'brush-opacity', 'brush-hardness', 'brush-smoothing', 'pressure-check', 'shape-fill', 'shape-width', 'fill-tolerance']) {
  $(`#${id}`).addEventListener('input', updateBrushLabels);
}
for (const id of ['text-input', 'text-size', 'text-font']) {
  $(`#${id}`).addEventListener('input', renderOverlay);
  $(`#${id}`).addEventListener('change', renderOverlay);
}
$('#layer-add').addEventListener('click', addNewLayer);
$('#layer-duplicate').addEventListener('click', duplicateActiveLayer);
$('#layer-delete').addEventListener('click', deleteActiveLayer);
$('#layer-up').addEventListener('click', () => { pushHistory(); moveLayer(doc, doc.activeLayerId, 1); renderAll(); });
$('#layer-down').addEventListener('click', () => { pushHistory(); moveLayer(doc, doc.activeLayerId, -1); renderAll(); });
$('#layer-merge').addEventListener('click', mergeDown);
$('#layer-flip-h').addEventListener('click', () => flipActiveLayer('h'));
$('#layer-flip-v').addEventListener('click', () => flipActiveLayer('v'));
$('#layer-blend').addEventListener('change', (event) => { pushHistory(); updateLayer(doc, doc.activeLayerId, { blend: event.target.value }); renderAll(); });
$('#layer-opacity').addEventListener('focusin', () => {
  if (!opacityEditing) { pushHistory(); opacityEditing = true; }
});
$('#layer-opacity').addEventListener('input', (event) => {
  updateLayer(doc, doc.activeLayerId, { opacity: Number(event.target.value) / 100 });
  $('#layer-opacity-label').textContent = `${event.target.value}%`;
  renderCanvas(); renderNavigator();
});
$('#layer-opacity').addEventListener('change', renderAll);
$('#layer-opacity').addEventListener('focusout', () => { opacityEditing = false; });
$('#act-undo').addEventListener('click', undo);
$('#act-redo').addEventListener('click', redo);
$('#act-clear').addEventListener('click', clearActiveLayer);
$('#act-save').addEventListener('click', savePng);
$('#new-doc').addEventListener('click', openNewDocDialog);
$('#newdoc-cancel').addEventListener('click', closeNewDocDialog);
$('#newdoc-confirm').addEventListener('click', createDocumentFromDialog);
newDocModal.addEventListener('click', (event) => { if (event.target === newDocModal) closeNewDocDialog(); });
$$('.modal-presets [data-size]').forEach((button) => button.addEventListener('click', () => {
  const [w, h] = button.dataset.size.split('x').map(Number);
  $('#newdoc-width').value = String(w);
  $('#newdoc-height').value = String(h);
}));
$('#selection-clear').addEventListener('click', clearSelection);
$('#zoom-in').addEventListener('click', () => setZoom(zoom * 1.2));
$('#zoom-out').addEventListener('click', () => setZoom(zoom / 1.2));
$('#zoom-fit').addEventListener('click', fitCanvas);

// ───────────────────────── 选区 ─────────────────────────
function beginSelection(point, event) {
  if (selection && pointInRect(point, selection)) {
    const target = currentLayerCanvas();
    if (!target) return setStatus('当前图层已锁定，无法移动选区内容');
    selectionDrag = { start: point, snapshot: copyCanvas(target), origin: { ...selection }, moved: false };
    canvas.setPointerCapture(event.pointerId);
    return;
  }
  selecting = { start: point };
  selection = null;
  canvas.setPointerCapture(event.pointerId);
  renderOverlay();
}

function updateSelection(point) {
  if (selectionDrag) {
    const dx = point.x - selectionDrag.start.x;
    const dy = point.y - selectionDrag.start.y;
    if (!selectionDrag.moved && Math.hypot(dx, dy) < 1) return;
    const target = currentLayerCanvas();
    if (!target) return;
    if (!selectionDrag.moved) { pushHistory(); selectionDrag.moved = true; }
    const { origin, snapshot } = selectionDrag;
    const tctx = target.getContext('2d');
    tctx.clearRect(0, 0, target.width, target.height);
    tctx.drawImage(snapshot, 0, 0);
    tctx.clearRect(origin.x, origin.y, origin.width, origin.height);
    tctx.drawImage(snapshot, origin.x, origin.y, origin.width, origin.height,
      origin.x + dx, origin.y + dy, origin.width, origin.height);
    selection = { x: origin.x + dx, y: origin.y + dy, width: origin.width, height: origin.height };
    renderCanvas();
    return;
  }
  if (selecting) {
    const rect = normalizeRect(selecting.start, point);
    selection = rect.width < 1 || rect.height < 1 ? null : rect;
  }
}

function endSelection() {
  if (selecting) {
    selecting = null;
    if (selection && (selection.width < 2 || selection.height < 2)) selection = null;
    renderAll();
    setStatus(selection
      ? `选区 ${Math.round(selection.width)} × ${Math.round(selection.height)}：拖动可移动，Delete 清除`
      : '已取消选区');
  }
  if (selectionDrag) {
    const moved = selectionDrag.moved;
    selectionDrag = null;
    renderAll();
    if (moved) setStatus('选区内容已移动');
  }
}

// ───────────────────────── 指针事件 ─────────────────────────
canvas.addEventListener('pointerdown', (event) => {
  if (event.button === 1 || tool === 'hand' || spaceDown) {
    panning = true;
    panStart = { x: event.clientX - panX, y: event.clientY - panY };
    viewport.classList.add('is-panning');
    canvas.setPointerCapture(event.pointerId);
    return;
  }
  if (event.button !== 0) return;
  const point = toStage(event);
  hoverPoint = point;
  if (tool === 'zoom') return setZoom(zoom * (event.altKey ? 0.8 : 1.25), event.clientX, event.clientY);
  // Alt 临时吸色（形状工具的 Alt 留给「从中心绘制」）。
  if (event.altKey && !SHAPE_TOOLS.includes(tool)) {
    setColor(sampleColor(point), true);
    return setStatus('已吸取颜色');
  }
  if (tool === 'eyedropper') return setColor(sampleColor(point), true);
  if (tool === 'text') return placeText(point);
  if (tool === 'select') return beginSelection(point, event);
  const target = currentLayerCanvas();
  if (!target) return setStatus('当前图层已锁定：点图层右侧 🔒 解锁，或选中其他图层后再画');
  if (tool === 'fill') {
    if (selection && !pointInRect(point, selection)) return setStatus('点在选区外，未填充');
    pushHistory();
    fillAt(target, point);
    renderAll();
    return setStatus('区域已填充');
  }
  drawing = true;
  lastPoint = point;
  canvas.setPointerCapture(event.pointerId);
  if (SHAPE_TOOLS.includes(tool)) {
    // 形状：只记锚点，预览走 overlay，松手时才提交到图层。
    shapeStart = point;
    shapeEnd = point;
    shapeShift = event.shiftKey;
    shapeAlt = event.altKey;
    renderOverlay();
  } else {
    pushHistory();
    strokeSegment(point, { x: point.x + 0.01, y: point.y + 0.01 }, event.pressure || 0.5);
    renderCanvas();
  }
});

canvas.addEventListener('pointermove', (event) => {
  if (panning && panStart) {
    panX = event.clientX - panStart.x;
    panY = event.clientY - panStart.y;
    applyView();
    return;
  }
  const point = toStage(event);
  hoverPoint = point;
  $('#cursor-position').textContent = `${Math.round(point.x)}, ${Math.round(point.y)}`;
  if (tool === 'select') {
    updateSelection(point);
    renderOverlay();
    updateSelectionUI();
    return;
  }
  if (drawing && lastPoint) {
    const target = currentLayerCanvas();
    if (target) {
      if (shapeStart) {
        // 关键：形状锚点 shapeStart 保持不变，只更新终点。
        shapeEnd = point;
        shapeShift = event.shiftKey;
        shapeAlt = event.altKey;
      } else {
        strokeSegment(lastPoint, point, event.pressure || 0.5);
        lastPoint = point;
        renderCanvas();
      }
    }
  }
  renderOverlay();
});

function finishPointer(event) {
  if (panning) {
    panning = false;
    panStart = null;
    viewport.classList.remove('is-panning');
  }
  if (selecting || selectionDrag) endSelection();
  if (drawing) {
    if (shapeStart) {
      if (event && Number.isFinite(event.clientX) && Number.isFinite(event.clientY)) {
        shapeEnd = toStage(event);
        shapeShift = Boolean(event.shiftKey);
        shapeAlt = Boolean(event.altKey);
      }
      commitShape();
    }
    drawing = false;
    shapeStart = null;
    shapeEnd = null;
    lastPoint = null;
    renderAll();
  }
}
canvas.addEventListener('pointerup', finishPointer);
canvas.addEventListener('pointercancel', finishPointer);
window.addEventListener('pointerup', finishPointer);
canvas.addEventListener('pointerleave', () => { hoverPoint = null; renderOverlay(); });

viewport.addEventListener('wheel', (event) => {
  if (event.ctrlKey || event.metaKey || tool === 'zoom') {
    event.preventDefault();
    setZoom(zoom * (event.deltaY < 0 ? 1.12 : 0.89), event.clientX, event.clientY);
  } else if (event.shiftKey) {
    event.preventDefault();
    panX -= event.deltaY;
    applyView();
  } else {
    event.preventDefault();
    panY -= event.deltaY;
    applyView();
  }
}, { passive: false });

window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    if (!newDocModal.classList.contains('is-hidden')) { closeNewDocDialog(); return; }
    if (selection) { clearSelection(); return; }
  }
  const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || '');
  if (event.code === 'Space' && !typing) { spaceDown = true; updateToolUI(); event.preventDefault(); }
  if (typing) return;
  const key = event.key.toLowerCase();
  if ((event.ctrlKey || event.metaKey) && key === 'z') { event.preventDefault(); event.shiftKey ? redo() : undo(); return; }
  if ((event.ctrlKey || event.metaKey) && key === 'y') { event.preventDefault(); redo(); return; }
  if ((event.ctrlKey || event.metaKey) && key === 's') { event.preventDefault(); savePng(); return; }
  if ((event.ctrlKey || event.metaKey) && key === 'd') { event.preventDefault(); clearSelection(); return; }
  const shortcuts = {
    b: 'brush', p: 'pencil', e: 'eraser', m: 'select', l: 'line', r: 'rectangle', o: 'ellipse',
    f: 'fill', i: 'eyedropper', t: 'text', h: 'hand', z: 'zoom'
  };
  if (shortcuts[key]) setTool(shortcuts[key]);
  if (event.key === '[' || event.key === ']') {
    $('#brush-size').value = String(clamp(brushSize + (event.key === '[' ? -2 : 2), 1, 160));
    updateBrushLabels();
  }
  if (event.key === 'Delete' || event.key === 'Backspace') {
    if (selection) clearSelectionArea();
    else clearActiveLayer();
  }
  if (event.key === '0' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); fitCanvas(); }
});
window.addEventListener('keyup', (event) => {
  if (event.code === 'Space') { spaceDown = false; updateToolUI(); }
});
window.addEventListener('resize', () => { if (zoom < 0.5) fitCanvas(); });

// ───────────────────────── QA 钩子与初始化 ─────────────────────────
window.__buddyPaint = {
  version: '3.7.0',
  state: () => ({
    tool, color, zoom: Math.round(zoom * 100), width: doc.width, height: doc.height,
    layerCount: doc.layers.length, activeLayer: activeLayer(doc)?.name,
    canUndo: past.length > 0, canRedo: future.length > 0,
    background: docBackground, tolerance,
    selection: selection ? { ...selection } : null,
    layers: doc.layers.map(({ id, name, visible, opacity, blend, locked }) => ({ id, name, visible, opacity, blend, locked }))
  }),
  setTool,
  addLayer: addNewLayer,
  undo,
  redo,
  fit: fitCanvas,
  clear: clearActiveLayer,
  clearSelection,
  mergeDown,
  flip: flipActiveLayer,
  /** 每个图层的像素统计（抽样），用于验证复制 / 合并 / 翻转是否真的生效。 */
  layerStats: () => doc.layers.map((layer) => {
    const source = layerCanvases.get(layer.id);
    const data = source.getContext('2d').getImageData(0, 0, source.width, source.height).data;
    let painted = 0;
    let minX = 1e9; let minY = 1e9; let maxX = -1; let maxY = -1;
    for (let y = 0; y < source.height; y += 2) {
      for (let x = 0; x < source.width; x += 2) {
        const i = (y * source.width + x) * 4;
        if (data[i + 3] > 0) {
          painted += 1;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    return {
      name: layer.name, locked: layer.locked, visible: layer.visible, painted,
      bbox: painted ? [minX, minY, maxX, maxY] : null
    };
  }),
  canvasStats: () => {
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let opaque = 0;
    let colored = 0;
    for (let i = 0; i < data.length; i += 64) {
      if (data[i + 3] > 0) opaque += 1;
      if (data[i] < 245 || data[i + 1] < 245 || data[i + 2] < 245) colored += 1;
    }
    return { width: canvas.width, height: canvas.height, opaque, colored };
  },
  /** overlay（预览层）上的像素数：用于验证形状/光标预览确实画出来了，且提交后被清空。 */
  overlayStats: () => {
    const data = octx.getImageData(0, 0, overlay.width, overlay.height).data;
    let painted = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i] > 0) painted += 1;
    return { painted, width: overlay.width, height: overlay.height };
  }
};

ensureLayerCanvases();
canvas.width = doc.width;
canvas.height = doc.height;
$$('.color-dot').forEach((dot) => { dot.style.background = dot.dataset.color; });
setColor(color);
updateBrushLabels();
applyCanvasBackground();
fitCanvas();
renderAll();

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
