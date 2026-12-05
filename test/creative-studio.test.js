'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

function loadEsm(relativePath, names) {
  let code = fs.readFileSync(path.join(ROOT, relativePath), 'utf8');
  code = code.replace(/^export\s+/gm, '');
  const factory = new Function(`${code}\nreturn { ${names.join(', ')} };`);
  return factory();
}

const paint = loadEsm('renderer/paint/model.js', [
  'DOCUMENT_SIZE', 'TOOL_IDS', 'createDocument', 'cloneDocument', 'createLayer', 'addLayer', 'duplicateLayer',
  'removeLayer', 'moveLayer', 'updateLayer', 'activeLayer', 'createHistory', 'hexToRgb', 'rgbToHex',
  'pressureSize', 'normalizeRect', 'pointInRect', 'clamp'
]);
const video = loadEsm('renderer/video/model.js', [
  'TRACKS', 'TRACK_IDS', 'createProject', 'createMedia', 'createClip', 'cloneProject', 'addMedia', 'addClip',
  'getClip', 'removeClip', 'splitClip', 'duplicateClip', 'moveClip', 'trimClip', 'updateClip', 'recalculateDuration',
  'clipsAt', 'sourceTime', 'fadeOpacity', 'evaluateKeyframes', 'evaluateClip', 'addKeyframe', 'snapTime', 'formatTime'
]);

test('画板模型：默认文档、图层上限、锁定背景与活动图层', () => {
  const doc = paint.createDocument();
  assert.deepEqual(doc, { ...doc, width: paint.DOCUMENT_SIZE.width, height: paint.DOCUMENT_SIZE.height });
  assert.equal(doc.layers.length, 1);
  assert.equal(doc.layers[0].locked, true);
  const top = paint.addLayer(doc, '线稿');
  assert.equal(paint.activeLayer(doc).id, top.id);
  assert.throws(() => paint.removeLayer(doc, doc.layers[0].id), /背景图层已锁定/);
  for (let i = 0; i < 30; i += 1) paint.addLayer(doc, `图层 ${i}`);
  assert.equal(doc.layers.length, 32);
  assert.throws(() => paint.addLayer(doc, '超限'), /32/);
});

test('画板模型：复制、排序、混合与透明度均保持数据合法', () => {
  const doc = paint.createDocument();
  const bottom = paint.addLayer(doc, '底层');
  const top = paint.addLayer(doc, '顶层');
  paint.moveLayer(doc, bottom.id, 1);
  assert.equal(doc.layers.at(-1).id, bottom.id);
  const copy = paint.duplicateLayer(doc, bottom.id);
  assert.notEqual(copy.id, bottom.id);
  assert.equal(copy.name, '底层 副本');
  paint.updateLayer(doc, copy.id, { opacity: 0.42, blend: 'multiply', visible: false });
  assert.equal(copy.opacity, 0.42);
  assert.equal(copy.blend, 'multiply');
  assert.equal(copy.visible, false);
  assert.equal(paint.cloneDocument(doc).layers.length, doc.layers.length);
});

test('画板模型：24 步历史可撤销/重做，超限丢弃最旧状态', () => {
  const doc = paint.createDocument();
  const history = paint.createHistory(3);
  for (let i = 0; i < 5; i += 1) {
    history.commit(doc);
    paint.addLayer(doc, `状态 ${i}`);
  }
  assert.equal(history.size, 3);
  let state = history.undo(doc);
  assert.equal(state.layers.length, 5);
  state = history.undo(state);
  assert.equal(state.layers.length, 4);
  state = history.redo(state);
  assert.equal(state.layers.length, 5);
});

test('画板模型：颜色、压感与矩形几何工具', () => {
  assert.deepEqual(paint.hexToRgb('#6fd8a8'), { r: 111, g: 216, b: 168, a: 1 });
  assert.equal(paint.rgbToHex(111, 216, 168), '#6fd8a8');
  assert.equal(paint.pressureSize(20, 0, false), 20);
  assert.equal(paint.pressureSize(20, 1, true), 20);
  assert.ok(paint.pressureSize(20, 0, true) < 10);
  const rect = paint.normalizeRect({ x: 30, y: 40 }, { x: 10, y: 15 });
  assert.deepEqual(rect, { x: 10, y: 15, width: 20, height: 25 });
  assert.equal(paint.pointInRect({ x: 20, y: 20 }, rect), true);
  assert.equal(paint.pointInRect({ x: 0, y: 0 }, rect), false);
});

test('剪辑模型：媒体入库、多轨添加与不兼容轨道拒绝', () => {
  const project = video.createProject();
  const media = video.addMedia(project, video.createMedia({ name: '镜头.mp4', type: 'video', duration: 10, width: 1920, height: 1080 }));
  const audio = video.addMedia(project, video.createMedia({ name: '配乐.wav', type: 'audio', duration: 12 }));
  const clip = video.createClip(media, { trackId: 'V1', start: 1, duration: 4 });
  video.addClip(project, clip);
  video.addClip(project, video.createClip(audio, { trackId: 'A1', start: 0, duration: 12 }));
  assert.equal(project.clips.length, 2);
  assert.equal(project.duration, 12);
  assert.throws(() => video.moveClip(project, clip.id, 2, 'A1'), /不兼容/);
});

test('剪辑模型：分割保留入点与时长，复制与删除正确维护选择', () => {
  const project = video.createProject();
  const media = video.addMedia(project, video.createMedia({ name: 'A.mp4', type: 'video', duration: 30 }));
  const clip = video.addClip(project, video.createClip(media, { trackId: 'V1', start: 2, duration: 10, inPoint: 1, speed: 2 }));
  const result = video.splitClip(project, clip.id, 7);
  assert.equal(result.left.duration, 5);
  assert.equal(result.right.duration, 5);
  assert.equal(result.right.start, 7);
  assert.equal(result.right.inPoint, 11);
  const copy = video.duplicateClip(project, result.right.id);
  assert.equal(copy.start, 12);
  assert.equal(project.clips.length, 3);
  assert.equal(video.removeClip(project, copy.id), true);
  assert.equal(project.clips.length, 2);
});

test('剪辑模型：修剪边界、关键帧插值与淡入淡出', () => {
  const project = video.createProject();
  const media = video.addMedia(project, video.createMedia({ name: 'A.mp4', type: 'video', duration: 20 }));
  const clip = video.addClip(project, video.createClip(media, { trackId: 'V1', start: 2, duration: 10, fadeIn: 2, fadeOut: 2 }));
  video.trimClip(project, clip.id, 'left', 3);
  assert.equal(clip.start, 3);
  assert.equal(clip.duration, 9);
  video.trimClip(project, clip.id, 'right', 10);
  assert.equal(clip.duration, 7);
  video.addKeyframe(project, clip.id, 'opacity', 4, 0.2);
  video.addKeyframe(project, clip.id, 'opacity', 8, 1);
  assert.ok(Math.abs(video.evaluateKeyframes(clip.keyframes.opacity, clip, 6, 1) - 0.6) < 1e-9);
  assert.ok(video.fadeOpacity(clip, 3) < 0.01);
  assert.ok(video.fadeOpacity(clip, 5) > 0.9);
  const evaluated = video.evaluateClip(clip, 6);
  assert.ok(evaluated.opacity > 0 && evaluated.opacity < 1);
});

test('剪辑模型：倒放源时间、吸附与时间码格式化', () => {
  const project = video.createProject();
  const media = video.addMedia(project, video.createMedia({ name: 'A.mp4', type: 'video', duration: 20 }));
  const clip = video.createClip(media, { trackId: 'V1', start: 0, duration: 5, inPoint: 2, speed: 2, reverse: true });
  assert.equal(video.sourceTime(clip, 0), 12);
  assert.equal(video.sourceTime(clip, 5), 2);
  assert.equal(video.snapTime(4.05, [0, 4, 8], 0.1), 4);
  assert.equal(video.formatTime(65.5, true, 30), '01:05:15');
});

test('创作工具静态契约：专业工作台结构、CSP 与 QA 钩子齐备', () => {
  const paintHtml = fs.readFileSync(path.join(ROOT, 'renderer/paint/paint.html'), 'utf8');
  const paintJs = fs.readFileSync(path.join(ROOT, 'renderer/paint/paint.js'), 'utf8');
  const videoHtml = fs.readFileSync(path.join(ROOT, 'renderer/video/video.html'), 'utf8');
  const videoJs = fs.readFileSync(path.join(ROOT, 'renderer/video/video.js'), 'utf8');
  for (const token of ['layer-list', 'navigator-canvas', 'brush-opacity', 'color-hex', 'tool-options']) assert.ok(paintHtml.includes(token), `画板缺少 ${token}`);
  for (const token of ['timeline-panel', 'media-bin', 'inspector-panel', 'clip-text', 'resolution-select']) assert.ok(videoHtml.includes(token), `剪辑缺少 ${token}`);
  assert.match(paintHtml, /Content-Security-Policy/);
  assert.match(videoHtml, /media-src 'self' blob: data:/);
  assert.match(paintJs, /window\.__buddyPaint/);
  assert.match(videoJs, /window\.__buddyVideo/);
  assert.match(videoJs, /createMediaStreamDestination/);
  assert.match(videoJs, /captureStream/);
});

test('v3.6.8 画板可用性：新文档默认带可绘画图层，不再只有锁定的背景层', () => {
  const paintJs = fs.readFileSync(path.join(ROOT, 'renderer/paint/paint.js'), 'utf8');
  const paintHtml = fs.readFileSync(path.join(ROOT, 'renderer/paint/paint.html'), 'utf8');
  assert.match(paintJs, /function freshDocument\(/, '必须有专门的新建文档工厂');
  assert.match(paintJs, /addLayer\(next, '图层 1'\)/, '工厂必须自动建一个可绘画图层');
  assert.equal(/let doc = createDocument\(\)/.test(paintJs), false, '初始文档不得直接等于只有锁定背景的 createDocument()');
  assert.match(paintJs, /let doc = freshDocument\(\)/);
  assert.match(paintJs, /doc = freshDocument\(/, '新建文档也必须走同一工厂');
  assert.match(paintJs, /可直接绘画/, '状态提示应明确告诉用户现在就能画');
  assert.match(paintHtml, /v3\.7\.0/);
  assert.match(paintJs, /version: '3\.7\.0'/);
});

test('v3.6.7 画板可用性：图层小锁可切换，锁定层的清空按钮置灰', () => {
  const paintJs = fs.readFileSync(path.join(ROOT, 'renderer/paint/paint.js'), 'utf8');
  assert.match(paintJs, /class="layer-lock"/, '图层行必须渲染可点的小锁');
  assert.match(paintJs, /\.layer-lock'\)\.addEventListener\('click'/, '小锁必须接线');
  assert.match(paintJs, /locked: !layer\.locked/, '点击小锁必须真的切换 locked 状态');
  assert.match(paintJs, /\$\('#act-clear'\)\.disabled = !active \|\| active\.locked/, '锁定层必须禁用清空按钮');
  assert.match(paintJs, /event\.target\.closest\('\.layer-lock'\)/, '点小锁不能连带选中图层');
});

test('v3.6.7 剪辑可用性：预览静音不得静音导出音轨', () => {
  const videoJs = fs.readFileSync(path.join(ROOT, 'renderer/video/video.js'), 'utf8');
  assert.match(videoJs, /let probingAudio = false/, '导出探针需要独立标记');
  assert.match(videoJs, /clip\.muted \|\| \(!exporting && !probingAudio && previewMuted\)/,
    '只有片段自身静音或预览静音(非导出场景)才能把增益置 0');
  assert.match(videoJs, /probingAudio = true;[\s\S]*finally \{ probingAudio = false; \}/,
    '导出探针必须始终复位标记，避免影响后续预览');
});

test('v3.6.7 剪辑可用性：字幕按钮与快捷键真正接入', () => {
  const videoHtml = fs.readFileSync(path.join(ROOT, 'renderer/video/video.html'), 'utf8');
  const videoJs = fs.readFileSync(path.join(ROOT, 'renderer/video/video.js'), 'utf8');
  assert.ok(videoHtml.includes('id="add-text-btn"'));
  assert.match(videoJs, /function addTextClipAtPlayhead\(\)/);
  assert.match(videoJs, /\$\('#add-text-btn'\)\.addEventListener\('click', addTextClipAtPlayhead\)/);
  assert.match(videoJs, /key === 't'\) addTextClipAtPlayhead\(\)/);
  assert.match(videoJs, /trackId: 'T1'/);
  assert.match(videoHtml, /v3\.7\.0/);
  assert.match(videoJs, /version: '3\.7\.0'/);
});

test('v3.6.8 画板形状工具：锚点独立保存，拖动不再把形状缩成一小段', () => {
  const paintJs = fs.readFileSync(path.join(ROOT, 'renderer/paint/paint.js'), 'utf8');
  const paintHtml = fs.readFileSync(path.join(ROOT, 'renderer/paint/paint.html'), 'utf8');
  const paintCss = fs.readFileSync(path.join(ROOT, 'renderer/paint/paint.css'), 'utf8');

  assert.match(paintJs, /let shapeStart = null/, '形状必须有独立锚点');
  assert.match(paintJs, /let shapeEnd = null/, '形状必须有独立终点');
  // 关键回归：形状分支只更新终点，绝不能覆盖锚点（lastPoint 只能给笔刷用）。
  assert.match(paintJs, /if \(shapeStart\) \{[\s\S]*?shapeEnd = point;[\s\S]*?\} else \{[\s\S]*?lastPoint = point;/,
    '形状分支只能更新 shapeEnd，锚点必须保持不变');
  assert.match(paintJs, /function commitShape\(\)/, '松手时必须提交形状');
  assert.match(paintJs, /drawShapeOn\(octx/, '形状预览必须画在 overlay 上');
  assert.match(paintJs, /function constrainShape\(/, '必须支持 Shift / Alt 约束');
  assert.match(paintJs, /Math\.PI \/ 4/, 'Shift 必须让直线吸附 45°');
  assert.match(paintJs, /按住鼠标拖动来绘制形状/, '只点击不拖动时必须给出提示且不留痕迹');
  assert.ok(paintHtml.includes('id="overlay-canvas"'), '必须存在预览层画布');
  assert.ok(paintCss.includes('.overlay-canvas'), '预览层必须有样式');
  assert.match(paintJs, /overlayStats/, 'QA 钩子必须能验证预览层');
});

test('v3.6.8 画板专业能力：选区、容差、图层增强与导出选区', () => {
  const paintJs = fs.readFileSync(path.join(ROOT, 'renderer/paint/paint.js'), 'utf8');
  const paintHtml = fs.readFileSync(path.join(ROOT, 'renderer/paint/paint.html'), 'utf8');
  const paintModel = fs.readFileSync(path.join(ROOT, 'renderer/paint/model.js'), 'utf8');

  assert.ok(paintModel.includes("'select'"), '工具表必须包含选区');
  assert.ok(paintHtml.includes('data-tool="select"'), '工具栏必须有选区按钮');
  for (const fn of ['function beginSelection(', 'function updateSelection(', 'function endSelection(',
    'function clearSelection(', 'function clearSelectionArea(', 'function applyClip(']) {
    assert.ok(paintJs.includes(fn), `缺少 ${fn}`);
  }
  assert.match(paintJs, /selectionDrag = \{ start: point, snapshot: copyCanvas\(target\)/, '选区移动必须基于图层快照');
  assert.match(paintJs, /Buddy-Studio-选区\.png/, '有选区时应只导出选区');

  assert.ok(paintHtml.includes('id="fill-tolerance"'), '油漆桶必须有容差滑块');
  assert.match(paintJs, /function floodFill\(target, x, y, tol = tolerance\)/, '填充必须使用容差参数');
  assert.match(paintJs, /function fillAt\(/, '有选区时填充必须限制在选区内');

  for (const fn of ['function mergeDown(', 'function flipActiveLayer(', 'createDocumentFromDialog']) {
    assert.ok(paintJs.includes(fn), `缺少 ${fn}`);
  }
  assert.ok(paintHtml.includes('id="layer-merge"') && paintHtml.includes('id="layer-flip-h"') && paintHtml.includes('id="layer-flip-v"'),
    '图层面板必须有合并与翻转按钮');
  assert.match(paintJs, /className = 'layer-rename'/, '双击图层名必须能重命名');
  assert.ok(paintHtml.includes('id="newdoc-modal"'), '新建文档必须走对话框');
  assert.match(paintJs, /docBackground === 'transparent'/, '必须支持透明背景');
  assert.match(paintJs, /const HISTORY_LIMIT = 40/, '历史步数应提升到 40');
  assert.match(paintJs, /event\.altKey && !SHAPE_TOOLS\.includes\(tool\)/, '非形状工具下 Alt 应临时吸色');
});
