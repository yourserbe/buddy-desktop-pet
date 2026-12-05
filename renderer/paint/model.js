/** 画板纯数据模型：图层、历史、颜色与几何工具，不依赖 DOM，便于单测。 */

export const DOCUMENT_SIZE = Object.freeze({ width: 1200, height: 800 });
export const TOOL_IDS = Object.freeze(['brush', 'pencil', 'eraser', 'select', 'line', 'rectangle', 'ellipse', 'fill', 'eyedropper', 'text', 'hand', 'zoom']);
export const BLEND_MODES = Object.freeze(['source-over', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'difference']);

let sequence = 0;
export function nextId(prefix = 'layer') {
  sequence += 1;
  return `${prefix}-${Date.now().toString(36)}-${sequence.toString(36)}`;
}

export function clamp(value, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

export function createLayer(name = '图层', options = {}) {
  return {
    id: options.id || nextId(),
    name: String(name || '图层').slice(0, 40),
    visible: options.visible !== false,
    locked: options.locked === true,
    opacity: clamp(options.opacity ?? 1, 0, 1),
    blend: BLEND_MODES.includes(options.blend) ? options.blend : 'source-over'
  };
}

export function createDocument(width = DOCUMENT_SIZE.width, height = DOCUMENT_SIZE.height) {
  const background = createLayer('背景', { locked: true });
  return {
    width: clamp(Math.round(width), 64, 4096),
    height: clamp(Math.round(height), 64, 4096),
    layers: [background],
    activeLayerId: background.id
  };
}

export function cloneDocument(doc) {
  return {
    width: doc.width,
    height: doc.height,
    activeLayerId: doc.activeLayerId,
    layers: doc.layers.map((layer) => ({ ...layer }))
  };
}

export function activeLayer(doc) {
  return doc.layers.find((layer) => layer.id === doc.activeLayerId) || doc.layers[doc.layers.length - 1] || null;
}

export function addLayer(doc, name = '新图层', index) {
  if (doc.layers.length >= 32) throw new Error('最多支持 32 个图层');
  const layer = createLayer(name);
  const at = index === undefined ? doc.layers.length : clamp(Math.round(index), 0, doc.layers.length);
  doc.layers.splice(at, 0, layer);
  doc.activeLayerId = layer.id;
  return layer;
}

export function duplicateLayer(doc, id = doc.activeLayerId) {
  const index = doc.layers.findIndex((layer) => layer.id === id);
  if (index < 0) throw new Error('图层不存在');
  if (doc.layers.length >= 32) throw new Error('最多支持 32 个图层');
  const copy = { ...doc.layers[index], id: nextId(), name: `${doc.layers[index].name} 副本`, locked: false };
  doc.layers.splice(index + 1, 0, copy);
  doc.activeLayerId = copy.id;
  return copy;
}

export function removeLayer(doc, id = doc.activeLayerId) {
  const index = doc.layers.findIndex((layer) => layer.id === id);
  if (index < 0) throw new Error('图层不存在');
  if (doc.layers.length <= 1) throw new Error('至少保留一个图层');
  if (doc.layers[index].locked) throw new Error('背景图层已锁定');
  doc.layers.splice(index, 1);
  if (doc.activeLayerId === id) doc.activeLayerId = doc.layers[Math.max(0, index - 1)].id;
  return doc;
}

export function moveLayer(doc, id, delta) {
  const from = doc.layers.findIndex((layer) => layer.id === id);
  if (from < 0) throw new Error('图层不存在');
  const to = clamp(from + Math.round(Number(delta) || 0), 0, doc.layers.length - 1);
  if (from === to) return doc;
  const [layer] = doc.layers.splice(from, 1);
  doc.layers.splice(to, 0, layer);
  return doc;
}

export function updateLayer(doc, id, patch) {
  const layer = doc.layers.find((item) => item.id === id);
  if (!layer) throw new Error('图层不存在');
  if (patch.name !== undefined) layer.name = String(patch.name).slice(0, 40) || '图层';
  if (patch.visible !== undefined) layer.visible = Boolean(patch.visible);
  if (patch.locked !== undefined) layer.locked = Boolean(patch.locked);
  if (patch.opacity !== undefined) layer.opacity = clamp(patch.opacity, 0, 1);
  if (patch.blend !== undefined && BLEND_MODES.includes(patch.blend)) layer.blend = patch.blend;
  return layer;
}

export function createHistory(limit = 24) {
  const past = [];
  const future = [];
  return {
    get canUndo() { return past.length > 0; },
    get canRedo() { return future.length > 0; },
    get size() { return past.length; },
    commit(state) {
      past.push(cloneDocument(state));
      if (past.length > limit) past.shift();
      future.length = 0;
    },
    undo(current) {
      if (!past.length) return cloneDocument(current);
      future.push(cloneDocument(current));
      return cloneDocument(past.pop());
    },
    redo(current) {
      if (!future.length) return cloneDocument(current);
      past.push(cloneDocument(current));
      return cloneDocument(future.pop());
    },
    clear() { past.length = 0; future.length = 0; }
  };
}

export function hexToRgb(hex) {
  const value = String(hex || '').replace('#', '');
  const full = value.length === 3 ? value.split('').map((c) => c + c).join('') : value;
  if (!/^[0-9a-f]{6}$/i.test(full)) return { r: 0, g: 0, b: 0, a: 1 };
  return { r: parseInt(full.slice(0, 2), 16), g: parseInt(full.slice(2, 4), 16), b: parseInt(full.slice(4, 6), 16), a: 1 };
}

export function rgbToHex(r, g, b) {
  const channel = (v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0');
  return `#${channel(r)}${channel(g)}${channel(b)}`;
}

export function pressureSize(baseSize, pressure, enabled = true) {
  const base = clamp(baseSize, 1, 200);
  return enabled ? clamp(base * (0.25 + clamp(pressure, 0, 1) * 0.75), 1, 200) : base;
}

export function distance(a, b) {
  return Math.hypot(Number(b.x) - Number(a.x), Number(b.y) - Number(a.y));
}

export function normalizeRect(a, b) {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(Number(b.x) - Number(a.x)),
    height: Math.abs(Number(b.y) - Number(a.y))
  };
}

export function pointInRect(point, rect) {
  return point.x >= rect.x && point.y >= rect.y && point.x <= rect.x + rect.width && point.y <= rect.y + rect.height;
}
