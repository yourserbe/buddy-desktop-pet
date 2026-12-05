'use strict';

/**
 * 抠图增强 + 抠图工作台的单元测试（纯数据驱动，不依赖 DOM / Electron）。
 *
 * 覆盖：
 *  1. 深灰影棚背景 + 中央主体：旧算法（luma ≥ 175 硬约束）一个像素都删不掉，新算法必须整块删干净；
 *  2. 双色底：多背景簇聚类，两个底色都能被识别并删除；
 *  3. 连通性保护：主体内部与背景同色的区域不被挖穿；
 *  4. 1px 羽化：交界处出现 0 < alpha < 255 的过渡像素；
 *  5. 抠穿保护：整张同色图走 cutoutImage 必然抛中文错误兜底；
 *  6. 抠图工作台会话服务：打开 → 取原图 → 回传 PNG 的 IPC 链路与校验。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const UPLOAD_SOURCE = fs.readFileSync(path.join(ROOT, 'renderer', 'panel', 'role-upload.js'), 'utf8');

/** 与 renderer/shared/ui.js 同名的错误文案桩（只取本模块用到的键）。 */
const STRINGS_STUB = Object.freeze({
  ROLE_ERR_SIZE: '图片过大，请选择 10MB 以内的图片',
  ROLE_ERR_FORMAT: '仅支持 PNG / JPG / JPEG / WEBP 图片',
  ROLE_ERR_DECODE: '图片解码失败，请换一张图片重试',
  ROLE_ERR_CUTOUT: '抠图失败，已保留当前角色，可试试「使用原图不抠图」'
});

/**
 * 把 ES module 形式的 role-upload.js 加载成可直接调用的函数集合。
 * 做法与 test/qa-behavior.test.js 相同：替换唯一一条 import、去掉 export 前缀。
 * @param {{document?: object, decodeImageFile?: function}} [overrides] 注入项
 * @returns {object} 导出的纯函数与常量
 */
function loadRoleUpload(overrides = {}) {
  const source = UPLOAD_SOURCE
    .replace(/^import \{[^}]*\} from '\.\.\/shared\/ui\.js';/m,
      'const { STRINGS, decodeImageFile } = __ui;')
    .replace(/^export /gm, '');
  assert.ok(!/^import /m.test(source), 'role-upload.js 的 import 替换应成功');
  const ui = {
    STRINGS: STRINGS_STUB,
    decodeImageFile: overrides.decodeImageFile || (async () => {
      throw new Error('ROLE_ERR_DECODE');
    })
  };
  const factory = new Function('document', 'FileReader', 'Date', '__ui',
    `${source}
return {
  validateRoleFile, cutoutImage, encodeOriginal,
  findBackgroundColors, floodFillBackground, featherEdges, autoCutoutPixels,
  fitSize, clampTolerance,
  MAX_UPLOAD_BYTES, MAX_IMAGE_EDGE, DEFAULT_TOLERANCE, MIN_TOLERANCE, MAX_TOLERANCE
};`);
  return factory(overrides.document, overrides.FileReader, Date, ui);
}

/**
 * 用绘制回调生成一整块 RGBA 像素。
 * @param {number} w 宽
 * @param {number} h 高
 * @param {function(number, number): number[]} painter (x, y) => [r, g, b, a?]
 * @returns {Uint8ClampedArray} 像素数据
 */
function makePixels(w, h, painter) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const color = painter(x, y);
      const at = (y * w + x) * 4;
      data[at] = color[0];
      data[at + 1] = color[1];
      data[at + 2] = color[2];
      data[at + 3] = color.length > 3 ? color[3] : 255;
    }
  }
  return data;
}

/**
 * 取某个像素的 alpha。
 * @param {Uint8ClampedArray} data 像素
 * @param {number} w 宽
 * @param {number} x x 坐标
 * @param {number} y y 坐标
 * @returns {number} alpha
 */
function alphaAt(data, w, x, y) {
  return data[(y * w + x) * 4 + 3];
}

/** 极简 canvas 桩：只提供 cutoutImage 用到的 4 个方法。 */
function makeCanvasDocument() {
  let lastPixels = null;
  return {
    createElement(tag) {
      assert.equal(tag, 'canvas', '抠图只应创建 canvas 元素');
      const canvas = { width: 0, height: 0 };
      canvas.getContext = () => ({
        drawImage(image, dx, dy, w, h) {
          canvas.width = w;
          canvas.height = h;
          lastPixels = new Uint8ClampedArray(image._pixels);
        },
        getImageData() {
          return {
            data: new Uint8ClampedArray(lastPixels),
            width: canvas.width,
            height: canvas.height
          };
        },
        putImageData(imageData) {
          lastPixels = new Uint8ClampedArray(imageData.data);
        }
      });
      canvas.toDataURL = () => 'data:image/png;base64,iVBORw0KGgo=';
      return canvas;
    }
  };
}

// ───────────────────── 1. 深灰背景（用户实测的失败场景）─────────────────────

test('CUTOUT-A1 深灰影棚背景 rgb(60,60,60) + 中央蓝色主体：背景全删、主体保留', () => {
  const mod = loadRoleUpload();
  const W = 120;
  const H = 120;
  const pixels = makePixels(W, H, (x, y) => {
    const inside = x >= 40 && x < 80 && y >= 30 && y < 90;
    return inside ? [40, 90, 200] : [60, 60, 60];
  });

  const stats = mod.autoCutoutPixels(pixels, W, H, mod.DEFAULT_TOLERANCE);
  // 旧算法在 luma=60 的深色底上删不掉任何像素；新算法必须成片删除。
  assert.ok(stats.removedRatio > 0.5, `深色背景应被大量删除，实测 ${stats.removedRatio}`);
  assert.ok(stats.clusters.length >= 1, '至少应有 1 个背景簇');
  assert.equal(alphaAt(pixels, W, 0, 0), 0, '左上角背景应变透明');
  assert.equal(alphaAt(pixels, W, W - 1, 0), 0, '右上角背景应变透明');
  assert.equal(alphaAt(pixels, W, 0, H - 1), 0, '左下角背景应变透明');
  assert.equal(alphaAt(pixels, W, W - 1, H - 1), 0, '右下角背景应变透明');
  assert.equal(alphaAt(pixels, W, 60, 60), 255, '主体中心必须保持不透明');
  // 主体内部远离边界的一整片都要保留（不是只剩中心一个点）。
  assert.equal(alphaAt(pixels, W, 45, 40), 255, '主体内部应完整保留');
  assert.equal(alphaAt(pixels, W, 75, 80), 255, '主体内部应完整保留');
});

test('CUTOUT-A2 双色底：两个背景簇都被识别并删除', () => {
  const mod = loadRoleUpload();
  const W = 120;
  const H = 120;
  const pixels = makePixels(W, H, (x) => (x < W / 2 ? [52, 52, 54] : [196, 194, 190]));

  const clusters = mod.findBackgroundColors(pixels, W, H);
  assert.ok(clusters.length >= 2, `双色底应至少识别 2 个背景簇，实测 ${clusters.length}`);
  const stats = mod.autoCutoutPixels(pixels, W, H, 25);
  assert.ok(stats.removedRatio > 0.95, `双色底应几乎全部删除，实测 ${stats.removedRatio}`);
  assert.equal(alphaAt(pixels, W, 5, 60), 0, '左半底色应透明');
  assert.equal(alphaAt(pixels, W, W - 5, 60), 0, '右半底色应透明');
});

test('CUTOUT-A3 连通性保护：主体内部与背景同色的区域不被挖穿', () => {
  const mod = loadRoleUpload();
  const W = 120;
  const H = 120;
  // 外圈深灰底；主体=深蓝方块，但方块正中间挖一个与背景完全同色的洞。
  const pixels = makePixels(W, H, (x, y) => {
    const inSubject = x >= 30 && x < 90 && y >= 30 && y < 90;
    const inHole = x >= 55 && x < 65 && y >= 55 && y < 65;
    if (!inSubject) return [60, 60, 60];
    if (inHole) return [60, 60, 60];
    return [40, 90, 200];
  });

  mod.autoCutoutPixels(pixels, W, H, mod.DEFAULT_TOLERANCE);
  assert.equal(alphaAt(pixels, W, 60, 60), 255, '主体内部的同色孔洞不得被清除（只清边缘连通域）');
  assert.equal(alphaAt(pixels, W, 2, 2), 0, '真正的背景仍应被清除');
});

// ───────────────────── 2. 羽化 ─────────────────────

test('CUTOUT-A4 1px 羽化：交界出现过渡 alpha，硬边锯齿被软化', () => {
  const mod = loadRoleUpload();
  const W = 80;
  const H = 80;
  const pixels = makePixels(W, H, (x, y) => {
    const inside = x >= 20 && x < 60 && y >= 20 && y < 60;
    return inside ? [220, 60, 60] : [30, 30, 30];
  });
  const before = new Uint8ClampedArray(pixels);
  // 直接跑泛洪（不羽化）作为对照：alpha 只有 0 / 255 两种取值。
  const palette = mod.findBackgroundColors(before, W, H);
  mod.floodFillBackground(before, W, H, palette, mod.DEFAULT_TOLERANCE);
  let hardEdge = 0;
  for (let i = 0; i < before.length; i += 4) {
    if (before[i + 3] > 0 && before[i + 3] < 255) hardEdge += 1;
  }
  assert.equal(hardEdge, 0, '未羽化的掩码不应有中间 alpha');

  const stats = mod.autoCutoutPixels(pixels, W, H, mod.DEFAULT_TOLERANCE);
  let softEdge = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i + 3] > 0 && pixels[i + 3] < 255) softEdge += 1;
  }
  assert.ok(stats.softened > 0, '羽化应至少作用到一个边缘像素');
  assert.ok(softEdge > 0, '应交界处出现 0 < alpha < 255 的过渡像素');
  assert.equal(alphaAt(pixels, W, 40, 40), 255, '主体内部 alpha 不受羽化影响');
});

// ───────────────────── 3. 抠穿保护 / 规格 ─────────────────────

test('CUTOUT-A5 抠穿保护：整张同色图走 cutoutImage 必须抛中文错误', async () => {
  const W = 64;
  const H = 64;
  const pixels = makePixels(W, H, () => [60, 60, 60]);
  const mod = loadRoleUpload({
    document: makeCanvasDocument(),
    decodeImageFile: async () => ({ image: { _pixels: pixels }, width: W, height: H, close() {} })
  });
  await assert.rejects(
    () => mod.cutoutImage({ name: 'flat.png', type: 'image/png', size: 1024 }, 40),
    /抠图失败/,
    '透明占比 > 95% 时必须走兜底'
  );
});

test('CUTOUT-A6 cutoutImage 深灰底整链路：返回 PNG dataURL 与 removedRatio', async () => {
  const W = 120;
  const H = 120;
  const pixels = makePixels(W, H, (x, y) => {
    const inside = x >= 40 && x < 80 && y >= 30 && y < 90;
    return inside ? [40, 90, 200] : [60, 60, 60];
  });
  const mod = loadRoleUpload({
    document: makeCanvasDocument(),
    decodeImageFile: async () => ({ image: { _pixels: pixels }, width: W, height: H, close() {} })
  });
  const result = await mod.cutoutImage({ name: 'cat.png', type: 'image/png', size: 1024 }, 40);
  assert.ok(result.dataUrl.startsWith('data:image/png;base64,'), '输出必须是 PNG dataURL');
  assert.equal(result.width, W);
  assert.equal(result.height, H);
  assert.ok(result.removedRatio > 0.5, `removedRatio 应反映真实去除比例，实测 ${result.removedRatio}`);
});

test('CUTOUT-A7 尺寸与容差规格：fitSize 最长边 ≤1024、clampTolerance 收敛到 10–90', () => {
  const mod = loadRoleUpload();
  assert.deepEqual(mod.fitSize(4000, 2000), { w: 1024, h: 512 });
  assert.deepEqual(mod.fitSize(300, 200), { w: 300, h: 200 });
  assert.equal(mod.MAX_IMAGE_EDGE, 1024);
  assert.equal(mod.clampTolerance(1), mod.MIN_TOLERANCE);
  assert.equal(mod.clampTolerance(999), mod.MAX_TOLERANCE);
  assert.equal(mod.clampTolerance('abc'), mod.DEFAULT_TOLERANCE);
  assert.equal(mod.clampTolerance(40.4), 40);
});

test('CUTOUT-A8 源码纪律：role-upload.js 零网络 API、仍只 import 一行 ui.js', () => {
  assert.ok(!/\bfetch\s*\(/.test(UPLOAD_SOURCE), '不得调用 fetch');
  assert.ok(!UPLOAD_SOURCE.includes('XMLHttpRequest'), '不得使用 XHR');
  assert.ok(!/\bWebSocket\s*\(/.test(UPLOAD_SOURCE), '不得使用 WebSocket');
  assert.ok(!/https?:\/\//.test(UPLOAD_SOURCE), '不得出现网络地址');
  const imports = UPLOAD_SOURCE.match(/^import .*$/gm) || [];
  assert.equal(imports.length, 1, '只允许一行 import（qa-behavior 依赖该结构）');
  assert.ok(imports[0].includes("'../shared/ui.js'"), '唯一 import 必须来自 shared/ui.js');
});

// ───────────────────── 4. 智能吸色选区（内部同色保护） ─────────────────────

/** 加载 selection.js 的纯函数。 */
function loadSelectionApi() {
  const source = fs.readFileSync(path.join(ROOT, 'renderer', 'cutout-editor', 'selection.js'), 'utf8')
    .replace(/^export /gm, '');
  return new Function(`${source}\nreturn { selectSimilarPixels, selectionStats };`)();
}

test('CUTOUT-S1 边缘连通选区：背景全选，主体内部同色皮肤/高光被保护', () => {
  const mod = loadSelectionApi();
  const W = 120;
  const H = 120;
  const pixels = makePixels(W, H, (x, y) => {
    const inSubject = x >= 30 && x < 90 && y >= 30 && y < 90;
    const inFace = x >= 50 && x < 70 && y >= 45 && y < 70;
    return inSubject && !inFace ? [40, 90, 200] : [255, 238, 224];
  });
  const result = mod.selectSimilarPixels(pixels, W, H, 2, 2, 40, { mode: 'connected' });
  assert.ok(result.mask, '背景应形成有效选区');
  assert.ok(result.count > 5000, '外圈背景应被完整选中');
  assert.ok(result.protectedCount > 0, '内部同色脸部必须计入保护数量');
  const face = 55 * W + 60;
  assert.equal(result.mask[face], 0, '角色内部同色脸部不得进入删除选区');
  assert.equal(result.touchesEdge, true);
});

test('CUTOUT-S2 点击角色内部同色区：默认拒绝建立危险选区', () => {
  const mod = loadSelectionApi();
  const W = 80;
  const H = 80;
  const pixels = makePixels(W, H, (x, y) => {
    const inside = x >= 20 && x < 60 && y >= 20 && y < 60;
    return inside ? [40, 90, 200] : [255, 238, 224];
  });
  const result = mod.selectSimilarPixels(pixels, W, H, 40, 40, 40, { mode: 'connected' });
  assert.equal(result.mask, null, '内部同色区域未连通边缘时必须拒绝选区');
  assert.equal(result.count, 0);
  assert.ok(result.protectedCount > 0);
});

test('CUTOUT-S3 高级全局模式仍可选全图同色，但统计明确提示风险', () => {
  const mod = loadSelectionApi();
  const W = 80;
  const H = 80;
  const pixels = makePixels(W, H, (x, y) => {
    const inside = x >= 20 && x < 60 && y >= 20 && y < 60;
    return inside ? [40, 90, 200] : [255, 238, 224];
  });
  const result = mod.selectSimilarPixels(pixels, W, H, 2, 2, 40, { mode: 'global' });
  assert.ok(result.count > 4000, '全局模式应选中所有同色背景');
  assert.equal(result.protectedCount, 0, '全局模式不声称提供内部保护');
  assert.deepEqual(mod.selectionStats(result, W * H), {
    ratio: result.count / (W * H), protectedRatio: 0
  });
});

test('CUTOUT-S4 非法坐标与空数据安全返回空选区', () => {
  const mod = loadSelectionApi();
  for (const args of [[null, 10, 10, 1, 1, 40], [new Uint8ClampedArray(400), 10, 10, -1, 1, 40], [new Uint8ClampedArray(400), 10, 10, 10, 10, 40]]) {
    const result = mod.selectSimilarPixels(...args);
    assert.equal(result.mask, null);
    assert.equal(result.count, 0);
  }
});

// ───────────────────── 5. 抠图工作台会话服务 ─────────────────────

test('EDITOR-SESSION-1 打开 → 取原图 → 回传 PNG：校验、关窗与 IPC 推送闭环', () => {
  const { createRoleEditorService, MAX_INPUT_URL_LENGTH } = require('../main/role-editor');
  const { IPC, DATA_URL_RE } = require('../main/constants');
  const jpeg = 'data:image/jpeg;base64,/9j/4AAQ';
  const png = 'data:image/png;base64,iVBORw0KGgo=';
  assert.ok(DATA_URL_RE.test(jpeg), '测试用 JPEG dataURL 必须符合共享通道常量');

  const calls = { create: 0, reload: 0, close: 0, focus: 0 };
  let onClosed = null;
  const winMgr = {
    createEditorWindow(options) {
      calls.create += 1;
      onClosed = options && typeof options.onClosed === 'function' ? options.onClosed : null;
      const isFirst = calls.create === 1;
      return { window: { focus: () => { calls.focus += 1; } }, created: isFirst };
    },
    reloadEditorWindow() { calls.reload += 1; },
    closeEditorWindow() { calls.close += 1; }
  };
  const events = [];
  const service = createRoleEditorService({
    winMgr,
    emit: (channel, payload) => events.push({ channel, payload })
  });

  assert.equal(service.payload(), null, '没有会话时取原图应返回 null');
  assert.throws(() => service.open('data:text/html,<script>alert(1)</script>'), /仅支持 PNG/);
  assert.throws(() => service.open(`data:image/png;base64,${'A'.repeat(MAX_INPUT_URL_LENGTH)}`),
    /图片过大/, '超长载荷必须拒绝');

  assert.deepEqual(service.open(jpeg), { opened: true, reused: false });
  assert.equal(calls.create, 1);
  assert.equal(calls.focus, 1, '新建后应聚焦窗口');
  assert.equal(service.payload().dataUrl, jpeg, '编辑器应能取回原图');

  // 换一张图再点「手动抠图」：窗口复用并重新加载，取回新载荷。
  const webp = 'data:image/webp;base64,UklGRg==';
  assert.deepEqual(service.open(webp), { opened: true, reused: true });
  assert.equal(calls.reload, 1, '换了图片必须让编辑器重新加载');
  assert.equal(service.payload().dataUrl, webp);

  // 同一个应用内重复提交非 PNG 或非法内容必须拒绝，且不破坏会话。
  assert.throws(() => service.submit(jpeg), /必须是 PNG/);
  assert.throws(() => service.submit('data:image/png;base64,'), /必须是 PNG/);
  assert.equal(service.hasPending(), true, '校验失败不得清空会话');

  assert.deepEqual(service.submit(png), { delivered: true });
  assert.equal(calls.close, 1, '回传成功后应关闭编辑器窗口');
  assert.equal(service.hasPending(), false, '回传成功后会话必须失效');
  assert.equal(service.payload(), null);
  assert.equal(events.length, 1);
  assert.equal(events[0].channel, IPC.ROLE_EDITOR_RESULT, '结果必须走 ROLE_EDITOR_RESULT 推给面板');
  assert.equal(events[0].payload.dataUrl, png);

  // 用户直接关窗（取消）：会话失效，不产生任何推送。
  service.open(jpeg);
  assert.equal(typeof onClosed, 'function', '新建编辑器窗口时应绑定关闭回调');
  onClosed();
  assert.equal(service.hasPending(), false, '关窗即取消，会话必须清理');
  assert.equal(events.length, 1, '取消不得向面板推送结果');

  // 独立应用模式：空载荷合法（编辑器自主选图），打开窗口但不建立回传会话。
  const beforeCreate = calls.create;
  assert.doesNotThrow(() => service.open(''));
  assert.equal(calls.create, beforeCreate + 1, '独立模式应打开编辑器窗口');
  assert.equal(service.payload(), null, '独立模式没有面板回传会话');
});

test('EDITOR-SESSION-2 无窗口管理能力时明确报错，不产生半成品会话', () => {
  const { createRoleEditorService } = require('../main/role-editor');
  const service = createRoleEditorService({ emit: () => {} });
  assert.throws(() => service.open('data:image/png;base64,iVBORw0KGgo='), /不支持打开抠图工作台/);
});

test('EDITOR-PAGE-1 编辑器页面零网络 API，且只通过 buddyAPI 走通道', () => {
  const html = fs.readFileSync(path.join(ROOT, 'renderer', 'cutout-editor', 'editor.html'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'renderer', 'cutout-editor', 'editor.css'), 'utf8');
  const js = fs.readFileSync(path.join(ROOT, 'renderer', 'cutout-editor', 'editor.js'), 'utf8');
  assert.ok(html.includes('editor.js') && html.includes('editor.css'), '编辑器页面必须引入自身资源');
  assert.ok(!/https?:\/\//.test(html), '页面不得引用外部地址');
  assert.ok(!/\bfetch\s*\(/.test(js), '编辑器不得调用 fetch');
  assert.ok(!js.includes('XMLHttpRequest'), '编辑器不得使用 XHR');
  assert.ok(!/https?:\/\//.test(js), '编辑器不得内嵌网络地址');
  assert.ok(!js.includes('ipcRenderer'), '编辑器不得直接访问 ipcRenderer');
  const { IPC } = require('../main/constants');
  for (const channel of Object.values(IPC)) {
    assert.ok(!js.includes(`'${channel}'`) && !js.includes(`"${channel}"`), `编辑器不得硬编码通道 ${channel}`);
  }
  // 主题变量与面板同源（十色），避免编辑器配色漂移。
  for (const key of ['--bg:', '--card:', '--line:', '--primary:', '--ink:', '--muted:', '--danger:']) {
    assert.ok(css.includes(key), `编辑器样式缺少主题变量 ${key}`);
  }
});
