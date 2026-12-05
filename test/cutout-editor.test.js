'use strict';

/**
 * 抠图工作台页面级测试：用最小 DOM 桩真实执行 renderer/cutout-editor/editor.js，
 * 驱动「自动抠图 → 边缘连通吸色 → 去除所选 → 撤销 → 橡皮笔刷 → 完成回传」整条链路。
 *
 * 断言重点（对应需求）：
 *  1. 打开即自动抠图：深灰影棚背景被删干净，主体保留；
 *  2. 吸色默认只选边缘连通背景：内部同色像素受保护，高级模式才全局选色；
 *  3. 撤销能回到上一步（alpha 快照栈）；
 *  4. 橡皮笔刷能局部擦除，「恢复」笔刷能还原；
 *  5. 完成时通过 buddyAPI.roleEditorSubmit 回传 PNG dataURL（面板据此刷新去背预览）。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const EDITOR_JS = fs.readFileSync(path.join(ROOT, 'renderer', 'cutout-editor', 'editor.js'), 'utf8');
const EDITOR_HTML = fs.readFileSync(path.join(ROOT, 'renderer', 'cutout-editor', 'editor.html'), 'utf8');
const SELECTION_JS = fs.readFileSync(path.join(ROOT, 'renderer', 'cutout-editor', 'selection.js'), 'utf8');

const IMAGE_W = 200;
const IMAGE_H = 200;
const BG = [60, 60, 60];
const SUBJECT = [40, 90, 200];

/**
 * 生成测试用「深灰底 + 中央蓝色方块」像素。
 * @returns {Uint8ClampedArray} RGBA 像素
 */
function makeSubjectPixels() {
  const data = new Uint8ClampedArray(IMAGE_W * IMAGE_H * 4);
  for (let y = 0; y < IMAGE_H; y += 1) {
    for (let x = 0; x < IMAGE_W; x += 1) {
      const inside = x >= 60 && x < 140 && y >= 60 && y < 140;
      const color = inside ? SUBJECT : BG;
      const at = (y * IMAGE_W + x) * 4;
      data[at] = color[0];
      data[at + 1] = color[1];
      data[at + 2] = color[2];
      data[at + 3] = 255;
    }
  }
  return data;
}

/**
 * 造一个最小 DOM 元素桩。
 * @param {string} id 元素 id
 * @param {string} tag 标签名
 * @returns {object} 元素桩
 */
function makeElement(id, tag = 'div') {
  const classes = new Set();
  const listeners = new Map();
  const element = {
    id,
    tagName: tag.toUpperCase(),
    style: {},
    dataset: {},
    disabled: false,
    value: '',
    textContent: '',
    width: 0,
    height: 0,
    innerHTML: '',
    classList: {
      add: (name) => classes.add(name),
      remove: (name) => classes.delete(name),
      contains: (name) => classes.has(name),
      toggle: (name, force) => {
        const on = force === undefined ? !classes.has(name) : Boolean(force);
        if (on) classes.add(name);
        else classes.delete(name);
        return on;
      }
    },
    addEventListener(type, handler) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(handler);
    },
    removeEventListener(type, handler) {
      const list = listeners.get(type) || [];
      const index = list.indexOf(handler);
      if (index >= 0) list.splice(index, 1);
    },
    /** 触发一次事件（测试专用）。 */
    emit(type, event = {}) {
      for (const handler of listeners.get(type) || []) handler(event);
    },
    getBoundingClientRect: () => ({
      left: 0, top: 0, width: IMAGE_W, height: IMAGE_H, right: IMAGE_W, bottom: IMAGE_H
    }),
    setPointerCapture() {},
    releasePointerCapture() {},
    hasPointerCapture: () => true,
    focus() {},
    querySelector: () => null,
    querySelectorAll: () => []
  };
  return element;
}

/**
 * 造 canvas 桩：像素存在一块可读的缓冲区里，toDataURL 输出 base64 原始 RGBA 便于断言。
 * @param {string} id 元素 id
 * @returns {object} canvas 桩
 */
function makeCanvas(id) {
  const canvas = makeElement(id, 'canvas');
  let buffer = new Uint8ClampedArray(0);
  let width = 0;
  let height = 0;
  Object.defineProperty(canvas, 'width', {
    get: () => width,
    set: (value) => {
      width = value;
      buffer = new Uint8ClampedArray(Math.max(4, width * height * 4));
    }
  });
  Object.defineProperty(canvas, 'height', {
    get: () => height,
    set: (value) => {
      height = value;
      buffer = new Uint8ClampedArray(Math.max(4, width * height * 4));
    }
  });
  /** 测试专用：读回当前像素。 */
  canvas.__pixels = () => buffer;
  canvas.getContext = () => ({
    clearRect() {
      buffer = new Uint8ClampedArray(buffer.length);
    },
    drawImage(image, dx, dy, w, h) {
      buffer = new Uint8ClampedArray(image.__pixels());
      width = w;
      height = h;
    },
    getImageData() {
      return { data: new Uint8ClampedArray(buffer), width, height };
    },
    putImageData(imageData) {
      buffer = new Uint8ClampedArray(imageData.data);
    },
    createImageData(w, h) {
      return { data: new Uint8ClampedArray(w * h * 4), width: w, height: h };
    }
  });
  canvas.toDataURL = () => `data:image/png;base64,${Buffer.from(buffer).toString('base64')}`;
  return canvas;
}

/**
 * 造一个最小的 document / window 环境并执行 editor.js。
 * @param {{payload?: {dataUrl?: string}|null}} [options] payload=null 表示主进程没有会话
 * @returns {Promise<object>} 环境句柄
 */
async function bootEditor(options = {}) {
  const payload = Object.prototype.hasOwnProperty.call(options, 'payload')
    ? options.payload
    : { dataUrl: 'data:image/png;base64,c29tZQ==', openedAt: 1 };
  const pixels = options.pixels || makeSubjectPixels();
  const ids = [...EDITOR_HTML.matchAll(/id="([^"]+)"/g)].map((match) => match[1]);
  const elements = new Map();
  for (const id of ids) {
    elements.set(id, id.endsWith('canvas') ? makeCanvas(id) : makeElement(id));
  }
  for (const id of ['tool-pick', 'tool-erase', 'tool-restore']) {
    elements.get(id).dataset.tool = id.replace('tool-', '');
  }
  const toolButtons = ['tool-pick', 'tool-erase', 'tool-restore'].map((id) => elements.get(id));

  const documentStub = {
    getElementById: (id) => elements.get(id),
    querySelectorAll: (selector) => (selector === '.side-btn[data-tool]' ? toolButtons : []),
    createElement: () => makeCanvas('created')
  };

  const submitted = [];
  const windowListeners = new Map();
  const windowStub = {
    buddyAPI: {
      roleEditorPayload: async () => ({ ok: true, data: payload }),
      roleEditorSubmit: async (payload) => {
        submitted.push(payload);
        return { ok: true, data: { delivered: true } };
      }
    },
    addEventListener(type, handler) {
      if (!windowListeners.has(type)) windowListeners.set(type, []);
      windowListeners.get(type).push(handler);
    },
    close() {
      windowStub.closed = true;
    },
    closed: false
  };

  class FakeImage {
    constructor() {
      this.onload = null;
      this.onerror = null;
    }

    set src(value) {
      this._src = value;
      if (this.onload) this.onload();
    }

    get src() {
      return this._src;
    }

    get naturalWidth() {
      return IMAGE_W;
    }

    get naturalHeight() {
      return IMAGE_H;
    }

    get width() {
      return IMAGE_W;
    }

    get height() {
      return IMAGE_H;
    }

    __pixels() {
      return pixels;
    }
  }

  const source = EDITOR_JS.replace(
    /^import \{[\s\S]*?\} from '\.\.\/panel\/role-upload\.js';/m,
    ''
  ).replace(/^import .*$/gm, '');
  assert.ok(!/^import /m.test(source), 'editor.js 的 import 应被替换');
  // 编辑器依赖的算法函数改为从真实模块取出后注入（保持与面板同一条算法路径）。
  const roleUpload = loadRoleUploadForEditor();

  const factory = new Function(
    'document', 'window', 'Image', 'ImageData', 'requestAnimationFrame',
    'autoCutoutPixels', 'fitSize', 'clampTolerance', 'DEFAULT_TOLERANCE',
    'selectSimilarPixels', 'selectionStats',
    `${source}\nreturn { state };`
  );
  const selectionSource = SELECTION_JS.replace(/^export /gm, '');
  const selectionApi = new Function(`${selectionSource}\nreturn { selectSimilarPixels, selectionStats };`)();
  const exportsObject = factory(
    documentStub,
    windowStub,
    FakeImage,
    class ImageDataStub {
      constructor(data, width, height) {
        this.data = data;
        this.width = width;
        this.height = height;
      }
    },
    (callback) => setTimeout(callback, 0),
    roleUpload.autoCutoutPixels,
    roleUpload.fitSize,
    roleUpload.clampTolerance,
    roleUpload.DEFAULT_TOLERANCE,
    selectionApi.selectSimilarPixels,
    selectionApi.selectionStats
  );

  // 等待 boot() 的异步链（取载荷 → 解码 → 适应窗口 → 自动抠图）走完。
  for (let i = 0; i < 5; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  return {
    elements,
    submitted,
    windowStub,
    windowListeners,
    state: exportsObject.state,
    canvas: elements.get('work-canvas'),
    emitKey(type, event) {
      for (const handler of windowListeners.get(type) || []) handler(event);
    }
  };
}

/**
 * 取出 role-upload.js 的纯函数（与面板共用同一份实现）。
 * @returns {object} 算法函数
 */
function loadRoleUploadForEditor() {
  const uploadSource = fs.readFileSync(path.join(ROOT, 'renderer', 'panel', 'role-upload.js'), 'utf8')
    .replace(/^import \{[^}]*\} from '\.\.\/shared\/ui\.js';/m,
      'const { STRINGS, decodeImageFile } = __ui;')
    .replace(/^export /gm, '');
  const ui = {
    STRINGS: { ROLE_ERR_CUTOUT: '抠图失败', ROLE_ERR_DECODE: '解码失败', ROLE_ERR_FORMAT: '格式不支持', ROLE_ERR_SIZE: '图片过大' },
    decodeImageFile: async () => { throw new Error('ROLE_ERR_DECODE'); }
  };
  return new Function('document', '__ui',
    `${uploadSource}\nreturn { autoCutoutPixels, fitSize, clampTolerance, DEFAULT_TOLERANCE };`)(
    undefined, ui);
}

/**
 * 取某个像素的 alpha。
 * @param {Uint8ClampedArray} pixels 像素
 * @param {number} x 坐标
 * @param {number} y 坐标
 * @returns {number} alpha
 */
function alphaAt(pixels, x, y) {
  return pixels[(y * IMAGE_W + x) * 4 + 3];
}

test('编辑器页面：打开即自动抠图，深灰背景删净、主体保留', async () => {
  const page = await bootEditor();
  assert.equal(page.state.ready, true, '编辑器应完成载入');
  assert.equal(page.state.width, IMAGE_W);
  assert.equal(page.state.height, IMAGE_H);
  const pixels = page.canvas.__pixels();
  assert.equal(alphaAt(pixels, 2, 2), 0, '深灰背景角必须变透明');
  assert.equal(alphaAt(pixels, IMAGE_W - 3, IMAGE_H - 3), 0, '深灰背景角必须变透明');
  assert.equal(alphaAt(pixels, 100, 100), 255, '主体中心必须保留');
  assert.equal(page.state.history.length, 1, '打开时应记录一层撤销点（撤销即回原图）');
  assert.equal(page.elements.get('editor-empty').classList.contains('is-hidden'), true, '载入后应隐藏占位层');
});

test('编辑器页面：默认边缘连通吸色，去除背景后撤销可回滚', async () => {
  const page = await bootEditor();
  // 先重置回原图（alpha 全 255），再吸背景色。
  page.elements.get('btn-reset').emit('click');
  let pixels = page.canvas.__pixels();
  assert.equal(alphaAt(pixels, 2, 2), 255, '重置后背景应恢复不透明');

  const down = (x, y) => ({
    button: 0, clientX: x, clientY: y, pointerId: 1, preventDefault() {}
  });
  // 吸色工具默认激活：点左上角背景。
  page.elements.get('stage').emit('pointerdown', down(4, 4));
  assert.ok(page.state.selection, '吸色后应存在选区');
  assert.equal(page.elements.get('pick-actions').classList.contains('is-hidden'), false, '应显示选区操作区');
  const selectedCount = Number(page.elements.get('pick-count').textContent);
  assert.ok(selectedCount > 0, '选区像素数应大于 0');

  page.elements.get('pick-remove').emit('click');
  pixels = page.canvas.__pixels();
  assert.equal(alphaAt(pixels, 4, 4), 0, '所选背景应被去除');
  assert.equal(alphaAt(pixels, 100, 100), 255, '与所选不同色的主体必须保留');
  assert.equal(page.state.selection, null, '应用后选区应清空');

  // 撤销：回到「重置后的全不透明」状态。
  page.elements.get('btn-undo').emit('click');
  pixels = page.canvas.__pixels();
  assert.equal(alphaAt(pixels, 4, 4), 255, '撤销应还原被去除的背景');
});

test('编辑器页面：吸色保留所选 + 橡皮 / 恢复笔刷 + 完成回传 PNG', async () => {
  const page = await bootEditor();
  const down = (x, y) => ({ button: 0, clientX: x, clientY: y, pointerId: 1, preventDefault() {} });
  const move = (x, y) => ({ clientX: x, clientY: y, pointerId: 1 });

  // 1) 恢复笔刷：把背景里的一小块找回来（模具保留）。
  page.elements.get('tool-restore').emit('click');
  assert.equal(page.state.tool, 'restore');
  page.elements.get('brush-size').value = '40';
  page.elements.get('brush-size').emit('input');
  page.elements.get('stage').emit('pointerdown', down(20, 20));
  page.elements.get('stage').emit('pointerup', down(20, 20));
  await new Promise((resolve) => setTimeout(resolve, 5));
  let pixels = page.canvas.__pixels();
  assert.ok(alphaAt(pixels, 20, 20) > 0, '恢复笔刷应把该处 alpha 还原');

  // 2) 撤销恢复笔刷。
  page.elements.get('btn-undo').emit('click');
  pixels = page.canvas.__pixels();
  assert.equal(alphaAt(pixels, 20, 20), 0, '撤销后该处应重新透明');

  // 3) 橡皮笔刷：擦掉主体中心的一部分。
  page.elements.get('tool-erase').emit('click');
  assert.equal(page.state.tool, 'erase');
  page.elements.get('stage').emit('pointerdown', down(100, 100));
  page.elements.get('stage').emit('pointermove', move(104, 104));
  page.elements.get('stage').emit('pointerup', down(104, 104));
  await new Promise((resolve) => setTimeout(resolve, 5));
  pixels = page.canvas.__pixels();
  assert.equal(alphaAt(pixels, 100, 100), 0, '橡皮应把主体中心擦成透明');
  assert.equal(alphaAt(pixels, 62, 62), 255, '笔刷之外的主体应不受影响');

  // 4) 完成：回传 PNG dataURL 给主进程（面板据此刷新去背预览）。
  page.elements.get('btn-done').emit('click');
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(page.submitted.length, 1, '完成时必须回传一次');
  assert.ok(page.submitted[0].dataUrl.startsWith('data:image/png;base64,'), '回传内容必须是 PNG dataURL');
  const exported = new Uint8ClampedArray(Buffer.from(page.submitted[0].dataUrl.split(',')[1], 'base64'));
  assert.equal(alphaAt(exported, 100, 100), 0, '导出像素应与画布一致（擦除生效）');
  assert.equal(alphaAt(exported, 100, 61), 255, '导出像素应与画布一致（主体保留）');
  assert.equal(page.state.done, true, '回传成功后应进入完成态');
});

test('编辑器页面：默认安全选区不误删角色内部同色脸部', async () => {
  const pixels = makeSubjectPixels();
  for (let y = 0; y < IMAGE_H; y += 1) {
    for (let x = 0; x < IMAGE_W; x += 1) {
      if (x >= 85 && x < 115 && y >= 80 && y < 115) {
        const at = (y * IMAGE_W + x) * 4;
        pixels[at] = BG[0];
        pixels[at + 1] = BG[1];
        pixels[at + 2] = BG[2];
      }
    }
  }
  const page = await bootEditor({ pixels });
  page.elements.get('btn-reset').emit('click');
  page.elements.get('selection-mode').value = 'connected';
  page.elements.get('selection-mode').emit('change');
  const down = (x, y) => ({ button: 0, clientX: x, clientY: y, pointerId: 1, preventDefault() {} });
  page.elements.get('stage').emit('pointerdown', down(4, 4));
  assert.ok(page.state.selectionStats.protectedCount > 0, '内部同色脸部应被统计为受保护');
  assert.match(page.elements.get('pick-scope').textContent, /已保护/, '界面应明确显示内部保护');
  page.elements.get('pick-remove').emit('click');
  const result = page.canvas.__pixels();
  assert.equal(alphaAt(result, 4, 4), 0, '边缘背景应被去除');
  assert.equal(alphaAt(result, 100, 100), 255, '角色内部同色脸部必须完整保留');
});

test('编辑器页面：独立模式（无载荷）提示自主选图，保持占位层且不进就绪态', async () => {
  const page = await bootEditor({ payload: null });
  assert.equal(page.state.ready, false, '没有原图时不得进入就绪态');
  assert.equal(page.state.standalone, true, '无载荷应进入独立应用模式');
  assert.equal(page.elements.get('editor-empty').classList.contains('is-hidden'), false, '占位层应保持可见');
  assert.match(page.elements.get('editor-empty').textContent, /选择图片/, '应提示自主选择图片');
  assert.match(page.elements.get('editor-hint').textContent, /选择图片/, '左栏也应给出提示');
  assert.equal(page.elements.get('btn-done').disabled, true, '独立模式下「完成」不可点');
  assert.equal(page.submitted.length, 0);
});
