'use strict';

/**
 * 奶蛙皮肤（naiwa-frog）集成测试。
 * 覆盖：四处白名单同步（constants / pet.js / settings.js / panel.html）、
 * 素材文件与 APNG 结构、体积预算、合规署名、store 归一化不回归、
 * IPC 白名单校验、buddy://app 协议子目录支持。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

const ROOT = path.resolve(__dirname, '..');
const SKIN = 'naiwa-frog';
const SKINS_DIR = path.join(ROOT, 'renderer', 'pet', 'skins');
const FROG_DIR = path.join(SKINS_DIR, SKIN);
/** 奶蛙全部新增素材的体积预算：3MB。 */
const NAIWA_BUDGET_BYTES = 3 * 1024 * 1024;
const LEGACY_SKINS = ['rich-cat', 'scientist-cat', 'steampunk-cat'];

/**
 * 解析 PNG 的 acTL / fcTL 结构。
 * @param {string} file PNG 文件路径
 * @returns {{frames: number, plays: number, regions: Array<{width:number,height:number,delayMs:number}>}}
 */
function readApngStructure(file) {
  const data = fs.readFileSync(file);
  assert.deepEqual([...data.subarray(1, 4)], [0x50, 0x4e, 0x47], `${path.basename(file)} 必须是 PNG`);
  let pos = 8;
  let frames = -1;
  let plays = -1;
  const regions = [];
  while (pos + 8 <= data.length) {
    const len = data.readUInt32BE(pos);
    const type = data.toString('ascii', pos + 4, pos + 8);
    const body = data.subarray(pos + 8, pos + 8 + len);
    if (type === 'acTL') {
      frames = body.readUInt32BE(0);
      plays = body.readUInt32BE(4);
    } else if (type === 'fcTL') {
      regions.push({
        width: body.readUInt32BE(4),
        height: body.readUInt32BE(8),
        delayMs: body.readUInt16BE(20) / (body.readUInt16BE(22) || 100) * 1000
      });
    }
    if (type === 'IEND') break;
    pos += 12 + len;
  }
  return { frames, plays, regions };
}

// ─────────── 行为级测试设施：隔离 DOM + 虚拟时钟中真实执行 pet.js ───────────
//
// renderer/pet/pet.js 是浏览器 ESM 且顶层即注册事件。这里只在内存中替换两处
// （静态 import 行、动态 import('./buddy3d.js')），再通过 new Function 注入最小
// DOM / window.buddyAPI / 虚拟时钟，让交互逻辑真正运行，而不是 grep 源码字符串。
// 所有依赖经参数注入，不污染 globalThis，用例之间彼此隔离。

const PET_SOURCE_PATH = path.join(ROOT, 'renderer', 'pet', 'pet.js');
const MAIN_SRC = './skins/naiwa-frog.png';
const LAUGH_SRC = './skins/naiwa-frog/laugh.png';
const LAUGH_MS = 1600;
const REACT_MS = 950;
const RANDOM_LINE = '随机台词A';

/** 创建最小 DOM 元素桩：className 与 classList 保持联动，贴近真实 DOM。 */
function createDomElement() {
  const listeners = new Map();
  const attrs = new Map();
  let classes = new Set();
  let className = '';
  const classList = {
    add(name) {
      classes.add(name);
      className = [...classes].join(' ');
    },
    remove(name) {
      classes.delete(name);
      className = [...classes].join(' ');
    },
    contains(name) { return classes.has(name); }
  };
  return {
    listeners,
    attrs,
    onerror: null,
    textContent: '',
    dataset: {},
    get className() { return className; },
    set className(value) {
      className = String(value);
      classes = new Set(className.split(/\s+/).filter(Boolean));
    },
    classList,
    addEventListener(type, fn) {
      const list = listeners.get(type) || [];
      list.push(fn);
      listeners.set(type, list);
    },
    setAttribute(name, value) { attrs.set(name, String(value)); },
    getAttribute(name) { return attrs.has(name) ? attrs.get(name) : null; },
    removeAttribute(name) { attrs.delete(name); },
    setPointerCapture() {},
    releasePointerCapture() {},
    dispatch(type, event = {}) {
      for (const fn of listeners.get(type) || []) fn(event);
    }
  };
}

/**
 * 建立一次性的 pet.js 运行环境，返回可观测状态与事件驱动器。
 * @param {object} [options] 配置
 * @param {string} [options.skin] 启动时持久化的皮肤
 * @param {string} [options.type] 启动时持久化的类型
 * @param {Function} [options.import3D] 替换 import('./buddy3d.js') 的桩
 * @returns {Promise<object>} 环境句柄
 */
async function createPetHarness(options = {}) {
  const { skin = SKIN, type = '2d' } = options;
  const source = fs.readFileSync(PET_SOURCE_PATH, 'utf8');
  const importLine = /^import\s*\{[^}]*\}\s*from\s*['"]\.\.\/shared\/ui\.js['"]\s*;?/m;
  const dynamicImport = /import\(\s*['"]\.\/buddy3d\.js['"]\s*\)/;
  // 自检：替换必须命中，否则设施失效会伪装成「通过」。
  assert.ok(importLine.test(source), 'pet.js 静态 import 行未找到，行为测试设施需要更新');
  assert.ok(dynamicImport.test(source), 'pet.js 动态 import 未找到，行为测试设施需要更新');
  const transformed = source
    .replace(importLine, () => 'const { $, $$, STRINGS, randomPick, unwrap, DEFAULT_PET_NAME, petNameFor, petWelcome } = __qaUi;')
    .replace(dynamicImport, () => '__qaImport3D()');

  let now = 100000;
  let nextId = 1;
  const timers = [];
  const errors = [];
  const FakeDate = { now: () => now };
  const setTimeoutStub = (fn, ms) => {
    const timer = { id: nextId, at: now + ms, fn, cleared: false, fired: false, interval: 0 };
    nextId += 1;
    timers.push(timer);
    return timer.id;
  };
  const clearTimeoutStub = (id) => {
    const timer = timers.find((item) => item.id === id);
    if (timer) timer.cleared = true;
  };
  const setIntervalStub = (fn, ms) => {
    const timer = { id: nextId, at: now + ms, fn, cleared: false, fired: false, interval: ms };
    nextId += 1;
    timers.push(timer);
    return timer.id;
  };

  /** 推进虚拟时钟，按到期顺序触发定时器（interval 会重新排期）。 */
  function advance(ms) {
    const target = now + ms;
    for (let guard = 0; guard < 2000; guard += 1) {
      const due = timers
        .filter((timer) => !timer.cleared && !timer.fired && timer.at <= target)
        .sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      now = due.at;
      due.fired = true;
      try {
        due.fn();
      } catch (error) {
        errors.push(error);
      }
      if (due.interval) {
        due.at = now + due.interval;
        due.fired = false;
      }
    }
    now = target;
  }

  const shortTimers = () => timers.filter((timer) => !timer.cleared && !timer.fired && !timer.interval);
  // laughTimer 的回调必然引用 laughTimer / stopLaugh / applyImageSkin 之一，
  // 借此与 bubbleTimer / reactTimer 区分开，无需导出模块私有变量。
  const activeLaughTimers = () => shortTimers()
    .filter((timer) => /laughTimer|stopLaugh|applyImageSkin/.test(String(timer.fn)));

  const els = {
    '#bubble': createDomElement(),
    '#buddy': createDomElement(),
    '.buddy-shell': createDomElement(),
    '#buddy-img': createDomElement(),
    '#buddy-3d': createDomElement(),
    '#buddy-loading': createDomElement()
  };
  const documentStub = {
    querySelector: (selector) => els[selector] || null,
    querySelectorAll: () => [],
    body: createDomElement(),
    addEventListener() {}
  };

  let onAppearanceChanged = null;
  let beforeUnload = null;
  const apiStub = {
    getState: () => Promise.resolve({
      ok: true,
      data: { settings: { appearance: { type, skin, model: '' } } }
    }),
    dragStart: () => Promise.resolve({ ok: true }),
    dragEnd: () => Promise.resolve({ ok: true, data: { snapped: false } }),
    restore: () => Promise.resolve({ ok: true }),
    openPanel: () => Promise.resolve({ ok: true }),
    docShare: () => Promise.resolve({ ok: true }),
    onRemind() {},
    onPetEmote() {},
    onAppearanceChanged: (fn) => { onAppearanceChanged = fn; }
  };
  const windowStub = {
    buddyAPI: apiStub,
    addEventListener: (event, fn) => { if (event === 'beforeunload') beforeUnload = fn; }
  };
  const uiStub = {
    $: (selector) => els[selector] || null,
    $$: () => [],
    // 自称相关桩：本文件专注双击大笑，真实名字映射由 test/pet-name.test.js 覆盖。
    DEFAULT_PET_NAME: 'Buddy',
    petNameFor: () => SKIN,
    petWelcome: () => '欢迎词',
    STRINGS: {
      PET_LINES: [RANDOM_LINE, '随机台词B'],
      PET_WELCOME: '欢迎词',
      FAILED: '失败'
    },
    randomPick: (items) => items[0],
    unwrap: async (promise) => {
      const result = await promise;
      return result && result.ok
        ? { ok: true, data: result.data }
        : { ok: false, error: { message: 'stub failure' } };
    }
  };
  const import3D = options.import3D || (() => Promise.reject(new Error('3D stub unavailable')));

  const run = new Function(
    'document', 'window', 'Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval',
    '__qaUi', '__qaImport3D',
    transformed
  );
  run(documentStub, windowStub, FakeDate, setTimeoutStub, clearTimeoutStub,
    setIntervalStub, clearTimeoutStub, uiStub, import3D);
  // 启动时 getState().then(...) 会异步应用持久化外观，等一个宏任务。
  await new Promise((resolve) => setImmediate(resolve));

  const buddy = els['#buddy'];
  const pointer = (extra) => ({
    pointerType: 'mouse', button: 0, shiftKey: false,
    clientX: 10, clientY: 10, pointerId: 1, preventDefault() {}, ...extra
  });
  const down = (extra = {}) => buddy.dispatch('pointerdown', pointer(extra));
  const up = (extra = {}) => buddy.dispatch('pointerup', pointer(extra));
  const tap = () => { down(); up(); };

  return {
    els,
    buddy,
    img: els['#buddy-img'],
    bubble: els['#bubble'],
    shell: els['.buddy-shell'],
    down,
    up,
    tap,
    advance,
    shortTimers,
    activeLaughTimers,
    errors,
    now: () => now,
    src: () => els['#buddy-img'].getAttribute('src'),
    appearanceChanged: (payload) => onAppearanceChanged(payload),
    dispose() { if (beforeUnload) beforeUnload(); }
  };
}

// ───────────────────────── 1. 白名单四处同步 ─────────────────────────

test('奶蛙：皮肤白名单四处同步（constants / pet.js / settings.js / panel.html）', () => {
  const constants = require('../main/constants');
  // v3.6.3：新增用户立绘「小肥鱼」，排在奶蛙之后；前三套猫与奶蛙的相对顺序不得改变。
  assert.deepEqual(constants.SKINS, [...LEGACY_SKINS, SKIN, 'xiaofeiyu'], '白名单应为三套猫 + 奶蛙 + 小肥鱼');
  assert.equal(constants.IMAGE_SKINS, constants.SKINS, 'IMAGE_SKINS 必须与 SKINS 保持同一引用');
  assert.equal(constants.DEFAULT_SKIN, 'rich-cat', '默认皮肤不得改变');
  assert.deepEqual(constants.SKINS.slice(0, 3), LEGACY_SKINS, '旧皮肤名与顺序不得改变');

  // pet.js / settings.js 的重复常量必须与 constants 一致（渲染层不走 node 依赖）。
  const petSource = fs.readFileSync(path.join(ROOT, 'renderer/pet/pet.js'), 'utf8');
  const settingsSource = fs.readFileSync(path.join(ROOT, 'renderer/panel/settings.js'), 'utf8');
  const parseList = (text) => text.split(',')
    .map((item) => item.trim().replace(/^['"]|['"]$/g, ''))
    .filter(Boolean);
  const petMatch = petSource.match(/const IMAGE_SKINS = Object\.freeze\(\[([^\]]+)\]\)/);
  const settingsMatch = settingsSource.match(/const IMAGE_SKINS = \[([^\]]+)\]/);
  assert.ok(petMatch, 'pet.js 必须定义 IMAGE_SKINS 白名单');
  assert.ok(settingsMatch, 'settings.js 必须定义 IMAGE_SKINS 白名单');
  assert.deepEqual(parseList(petMatch[1]), [...constants.SKINS], 'pet.js 的 IMAGE_SKINS 必须与 constants 同步');
  assert.deepEqual(parseList(settingsMatch[1]), [...constants.SKINS], 'settings.js 的 IMAGE_SKINS 必须与 constants 同步');

  // 面板卡片：data-skin 顺序与白名单一致，缩略图文件真实存在。
  const html = fs.readFileSync(path.join(ROOT, 'renderer/panel/panel.html'), 'utf8');
  const cards = [...html.matchAll(/class="skin-card[^"]*"\s+type="button"\s+data-skin="([^"]+)"/g)]
    .map((match) => match[1]);
  assert.deepEqual(cards, [...constants.SKINS], '面板皮肤卡片必须与白名单一致（含奶蛙）');
  const thumbs = [...html.matchAll(/class="skin-thumb"\s+src="([^"]+)"/g)].map((match) => match[1]);
  assert.equal(thumbs.length, cards.length, '每张卡片都必须有缩略图');
  for (const src of thumbs) {
    const file = path.resolve(path.join(ROOT, 'renderer/panel'), src);
    assert.ok(fs.existsSync(file), `缩略图缺失：${src}`);
  }
  assert.ok(html.includes('奶蛙'), '面板必须显示「奶蛙」名称');
  assert.ok(html.includes('五款'), '面板说明文案应更新为五款形象');
});

// ───────────────────────── 2. 素材与 APNG 结构 ─────────────────────────

test('奶蛙：素材文件存在、APNG 结构合法、总体积不超预算', () => {
  const mainPng = path.join(SKINS_DIR, `${SKIN}.png`);
  const laughPng = path.join(FROG_DIR, 'laugh.png');
  assert.ok(fs.existsSync(mainPng), '缺少主立绘 naiwa-frog.png');
  assert.ok(fs.existsSync(laughPng), '缺少大笑素材 naiwa-frog/laugh.png');

  // 主立绘：APNG、无限循环、待机静置保留 ≥1s 的长停顿（眨眼/环视才有"呼吸感"）。
  const main = readApngStructure(mainPng);
  assert.ok(main.frames >= 2, '主立绘必须是 APNG（≥2 帧）');
  assert.equal(main.plays, 0, '主立绘必须无限循环播放');
  assert.equal(main.regions.length, main.frames, '每一帧都必须有 fcTL 定义');
  const maxDelay = Math.max(...main.regions.map((region) => region.delayMs));
  assert.ok(maxDelay >= 1000, `待机静置帧应保留 ≥1s 停顿，实测最长 ${maxDelay}ms`);

  // 大笑素材：APNG、循环播放，供双击彩蛋临时切换。
  const laugh = readApngStructure(laughPng);
  assert.ok(laugh.frames >= 2, '大笑素材必须是 APNG（≥2 帧）');
  assert.equal(laugh.plays, 0, '大笑素材应循环播放');

  // 体积预算：主立绘 + naiwa-frog/ 目录全部文件 ≤ 3MB，严禁打包全量 422 帧。
  let total = fs.statSync(mainPng).size;
  for (const name of fs.readdirSync(FROG_DIR)) {
    const stat = fs.statSync(path.join(FROG_DIR, name));
    if (stat.isFile()) total += stat.size;
  }
  assert.ok(total <= NAIWA_BUDGET_BYTES, `奶蛙素材总体积 ${total} 字节超出 ${NAIWA_BUDGET_BYTES} 预算`);
});

// ───────────────────────── 3. 合规署名 ─────────────────────────

test('奶蛙：合规署名（NOTICE.md 与 README 必须保留出处与许可）', () => {
  const noticePath = path.join(FROG_DIR, 'NOTICE.md');
  assert.ok(fs.existsSync(noticePath), '缺少 NOTICE.md 署名文件');
  const notice = fs.readFileSync(noticePath, 'utf8');
  for (const keyword of ['github.com/yugh6/Naiwa', 'PolyForm Noncommercial', '非商业', '不得冒充原创']) {
    assert.ok(notice.includes(keyword), `NOTICE.md 缺少关键署名信息：${keyword}`);
  }
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  for (const keyword of ['yugh6/Naiwa', 'PolyForm Noncommercial', '非商业']) {
    assert.ok(readme.includes(keyword), `README 缺少奶蛙素材来源与许可说明：${keyword}`);
  }
});

// ───────────────────────── 4. store 归一化不回归 ─────────────────────────

test('奶蛙：store 归一化不回归（新皮肤可持久化，非法/旧值回落默认）', () => {
  const { createStore } = require('../main/store');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-frog-store-'));
  try {
    const store = createStore(dir);
    const updated = store.setSettings({ appearance: { type: '2d', skin: SKIN } });
    assert.equal(updated.appearance.skin, SKIN, 'naiwa-frog 应被白名单接受');
    assert.equal(store.getSettings().appearance.skin, SKIN, 'naiwa-frog 必须持久化，重启后保持');

    // setSettings 合并时的非法补丁值：收敛为当前皮肤而不是默认皮肤。
    const merged = store.setSettings({ appearance: { skin: 'definitely-not-a-skin' } });
    assert.equal(merged.appearance.skin, SKIN, '非法补丁值应保持当前皮肤不变');

    // 旧配置（非法皮肤名 / 缺字段）仍收敛为默认值，三套猫旧值保持兼容。
    const legacyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-frog-legacy-'));
    try {
      const legacy = createStore(legacyDir);
      legacy.write('settings', { appearance: { type: '2d', skin: 'blue-purple' } });
      assert.equal(legacy.getSettings().appearance.skin, 'rich-cat', '历史非法皮肤名应回落默认');
      legacy.write('settings', { appearance: { skin: 'retired-svg-skin' } });
      assert.equal(legacy.getSettings().appearance.skin, 'rich-cat');
      legacy.write('settings', { appearance: { type: '3d', skin: 'steampunk-cat' } });
      const kept = legacy.getSettings().appearance;
      assert.equal(kept.skin, 'steampunk-cat', '旧的三套猫皮肤必须保持兼容');
      assert.equal(kept.type, '3d', '3D 模式设置不得被换肤改动影响');
      legacy.write('settings', { ai: { baseUrl: 'https://api.example.com' } });
      const filled = legacy.getSettings();
      assert.equal(filled.appearance.skin, 'rich-cat', '缺 appearance 字段时补默认值');
      assert.equal(filled.ai.baseUrl, 'https://api.example.com', '其余设置不受影响');
    } finally {
      fs.rmSync(legacyDir, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ───────────────────────── 5. IPC 白名单校验 ─────────────────────────

test('奶蛙：IPC appearance:set 接受新皮肤并广播，非法皮肤仍被拒绝', async () => {
  const { IPC } = require('../main/constants');
  const ipcMainStub = {
    handlers: new Map(),
    handle(channel, fn) { this.handlers.set(channel, fn); },
    removeHandler() {}
  };
  const originalLoad = Module._load;
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === 'electron') return { ipcMain: ipcMainStub };
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    const resolved = require.resolve(path.join(ROOT, 'main/ipc.js'));
    delete require.cache[resolved];
    const ipc = require(resolved);
    const broadcasts = [];
    let saved = null;
    ipc.registerAll({
      winMgr: {
        send: (channel, payload) => broadcasts.push({ channel, payload }),
        moveBy: () => {}, drop: () => ({}), restore: () => {}, hideToTray: () => {}, openPanel: () => {}
      },
      store: {
        getSettings: () => ({ appearance: saved || { type: '2d', skin: 'rich-cat', model: '' } }),
        setSettings: (patch) => { saved = patch.appearance; return saved; },
        maskSettings: () => ({})
      },
      files: { status: () => ({ count: 0 }), search: () => [], rebuild: async () => ({ count: 0 }), open: async () => {} },
      todos: { list: () => [], add: () => ({}), toggle: () => ({}), remove: () => {} },
      ai: { chat: async () => ({}) }
    });

    const handler = ipcMainStub.handlers.get(IPC.APPEARANCE_SET);
    // wrap 后的真实签名是 (event, payload)。
    const result = await handler(null, { type: '2d', skin: SKIN, model: '' });
    assert.equal(result.ok, true, 'naiwa-frog 必须通过 appearance:set 校验');
    assert.equal(result.data.skin, SKIN);
    assert.equal(result.data.type, '2d');
    assert.ok(broadcasts.some((event) => event.channel === IPC.APPEARANCE_CHANGED
      && event.payload.skin === SKIN), '换肤必须广播 appearance:changed');

    const bad = await handler(null, { type: '2d', skin: 'not-a-skin' });
    assert.equal(bad.ok, false, '非法皮肤必须被拒绝');
    assert.equal(bad.error.code, 'E_APPEARANCE_INVALID');

    const badType = await handler(null, { type: '4d', skin: SKIN });
    assert.equal(badType.ok, false, '非法类型必须被拒绝');
  } finally {
    Module._load = originalLoad;
  }
});

// ───────────────────────── 6. 协议子目录支持 ─────────────────────────

test('奶蛙：buddy://app 协议支持皮肤子目录（laugh.png 位于 skins/naiwa-frog/）', () => {
  const source = fs.readFileSync(path.join(ROOT, 'main/index.js'), 'utf8');
  const match = source.match(/function resolveRendererFile\(relative\) \{[\s\S]*?\n\}/);
  assert.ok(match, 'main/index.js 必须定义 resolveRendererFile');
  assert.ok(source.includes('startsWith(root + path.sep)'), '协议 handler 必须包含路径穿越守卫');

  // 用真实源码构建解析函数（不启动 Electron），验证子目录与穿越行为。
  const RENDERER_ROOT = path.join(ROOT, 'renderer');
  const resolve = new Function(
    'path', 'RENDERER_ROOT', 'THREE_ADDONS_ROOT', 'THREE_BUILD_ROOT',
    `${match[0]}\nreturn resolveRendererFile;`
  )(
    path, RENDERER_ROOT,
    path.join(ROOT, 'node_modules', 'three', 'examples', 'jsm'),
    path.join(ROOT, 'node_modules', 'three', 'build')
  );

  const nested = resolve('pet/skins/naiwa-frog/laugh.png');
  assert.equal(nested.target, path.join(RENDERER_ROOT, 'pet', 'skins', 'naiwa-frog', 'laugh.png'),
    '子目录路径必须解析到 renderer/pet/skins/naiwa-frog/laugh.png');
  assert.ok(fs.existsSync(nested.target), '大笑素材必须真实存在于协议可解析的路径');

  const traversal = resolve('../main/constants.js');
  assert.ok(!traversal.target.startsWith(RENDERER_ROOT + path.sep), '路径穿越必须落在渲染根目录之外');
});

// ───────────────────────── 7. 双击大笑接线 ─────────────────────────

test('奶蛙：双击大笑逻辑接线（pet.js 引用 laugh 素材且拖拽不误触）', () => {
  const petSource = fs.readFileSync(path.join(ROOT, 'renderer/pet/pet.js'), 'utf8');
  assert.ok(petSource.includes('skins/naiwa-frog/laugh.png'), 'pet.js 必须引用大笑素材路径');
  assert.ok(/lastTapAt = 0/.test(petSource), '起拖时必须重置双击窗口，避免拖拽误触大笑');
  assert.ok(/DOUBLE_TAP_WINDOW_MS\s*=\s*\d+/.test(petSource), '必须定义双击窗口常量');
  assert.ok(/laughTimer/.test(petSource) && /clearTimeout\(laughTimer\)/.test(petSource),
    '大笑定时器必须可清理，避免动画堆叠');
});

// ───────────────────────── 8. 双击大笑行为级回归 ─────────────────────────
//
// 本节全部断言「修复后应通过」的正确行为；当前未修复实现上预期为红阶段。
// 严禁为了让当前变绿而放宽断言、删断言或退回源码字符串检查。

test('奶蛙行为：双击切到大笑素材，1.6s 后恢复主立绘（基线）', async () => {
  const h = await createPetHarness();
  try {
    assert.equal(h.src(), MAIN_SRC, '启动应按持久化配置显示奶蛙主立绘');
    h.tap();
    h.advance(100); // < 420ms 连击窗口
    h.tap();
    assert.equal(h.src(), LAUGH_SRC, '连击窗口内第二次按下应切到大笑素材');
    assert.equal(h.activeLaughTimers().length, 1, '大笑期间应只有 1 个大笑定时器');
    h.advance(LAUGH_MS);
    assert.equal(h.src(), MAIN_SRC, '1.6s 到期应恢复主立绘');
    assert.equal(h.activeLaughTimers().length, 0, '到期后大笑定时器应被清空');
  } finally {
    h.dispose();
  }
});

test('奶蛙行为：大笑中再次按下立即恢复，且不刷新连击窗口（Bug A）', async () => {
  const h = await createPetHarness();
  try {
    h.tap();
    h.advance(100);
    h.tap();
    assert.equal(h.src(), LAUGH_SRC, '前置条件：已进入大笑');

    h.advance(100);
    h.tap();
    assert.equal(h.src(), MAIN_SRC, '大笑中再次按下应立即恢复主立绘，而不是续期大笑');
    assert.equal(h.activeLaughTimers().length, 0, '恢复时必须清掉大笑定时器');

    h.advance(100);
    h.tap();
    assert.equal(h.src(), MAIN_SRC, '恢复后连击窗口必须已重置，不得再次触发大笑');
  } finally {
    h.dispose();
  }
});

test('奶蛙行为：大笑中切换 2D 皮肤必须清掉大笑状态（Bug C）', async () => {
  const h = await createPetHarness();
  try {
    h.tap();
    h.advance(100);
    h.tap();
    assert.equal(h.src(), LAUGH_SRC, '前置条件：已进入大笑');
    const before = h.shortTimers().length;

    h.appearanceChanged({ type: '2d', skin: 'rich-cat', model: '' });
    assert.equal(h.src(), './skins/rich-cat.png', '换肤应立即显示新皮肤立绘');
    assert.equal(h.activeLaughTimers().length, 0, 'applyAppearance 必须清掉 laughTimer');
    assert.ok(h.shortTimers().length < before,
      `换肤后不应残留大笑定时器（换肤前 ${before} 个短定时器）`);

    h.advance(LAUGH_MS + 100);
    assert.equal(h.src(), './skins/rich-cat.png', '等待 1.6s 后仍应保持新皮肤，不被旧 timer 改写');
  } finally {
    h.dispose();
  }
});

test('奶蛙行为：大笑中切到 3D 必须清掉大笑状态（Bug C）', async () => {
  // 让 3D 模块挂起，隔离出「切 3D」本身的状态清理，不与 3D 失败回退耦合。
  const h = await createPetHarness({ import3D: () => new Promise(() => {}) });
  try {
    h.tap();
    h.advance(100);
    h.tap();
    assert.equal(h.src(), LAUGH_SRC, '前置条件：已进入大笑');
    const before = h.shortTimers().length;

    h.appearanceChanged({ type: '3d', skin: SKIN, model: '' });
    assert.equal(h.buddy.getAttribute('data-mode'), '3d', '应进入 3D 模式');
    assert.equal(h.activeLaughTimers().length, 0, '切 3D 必须清掉 laughTimer');
    assert.ok(h.shortTimers().length < before, '切 3D 后不应残留大笑定时器');

    h.advance(LAUGH_MS + 100);
    assert.notEqual(h.src(), LAUGH_SRC, '3D 下不应再显示大笑立绘');
  } finally {
    h.dispose();
  }
});

test('奶蛙行为：大笑素材加载失败时恢复立绘且不残留 timer（Bug C）', async () => {
  const h = await createPetHarness();
  try {
    h.tap();
    h.advance(100);
    h.tap();
    assert.equal(h.src(), LAUGH_SRC, '前置条件：已进入大笑');
    assert.equal(typeof h.img.onerror, 'function', '大笑时应挂上素材缺失回退');
    const before = h.shortTimers().length;

    h.img.onerror();
    assert.equal(h.src(), MAIN_SRC, '大笑素材缺失应回退主立绘');
    assert.equal(h.activeLaughTimers().length, 0, 'onerror 回退必须清掉 laughTimer');
    assert.ok(h.shortTimers().length < before, 'onerror 回退后不应残留大笑定时器');
  } finally {
    h.dispose();
  }
});

test('奶蛙行为：起拖重置连击窗口，拖完立刻按下不误触大笑（基线）', async () => {
  const h = await createPetHarness();
  try {
    h.down();
    h.buddy.dispatch('pointermove', { clientX: 40, clientY: 40 }); // 越过 5px 阈值
    h.up();
    h.advance(50);
    h.tap();
    assert.notEqual(h.src(), LAUGH_SRC, '拖拽后 420ms 内按下不应被当作双击');
    assert.equal(h.src(), MAIN_SRC, '拖拽后应保持主立绘');
  } finally {
    h.dispose();
  }
});

test('奶蛙行为：3D 加载失败回退 2D 必须恢复当前立绘，不留空白窗口（Bug D）', async () => {
  const h = await createPetHarness({ import3D: () => Promise.reject(new Error('stub 3D failure')) });
  try {
    assert.equal(h.src(), MAIN_SRC, '前置条件：2D 奶蛙立绘已显示');
    h.appearanceChanged({ type: '3d', skin: SKIN, model: '' });
    // ensure3D 的 catch 在动态 import reject 之后的微任务中执行。
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(h.buddy.getAttribute('data-mode'), '2d', '3D 失败后应标记回 2D');
    assert.equal(h.buddy.getAttribute('data-image'), '1', '回退后必须重新启用立绘渲染位');
    assert.equal(h.src(), MAIN_SRC, '回退后立绘 src 必须恢复为当前皮肤');
    assert.equal(h.img.classList.contains('is-hidden'), false, '立绘不得保持隐藏');
    assert.equal(h.shell.classList.contains('is-hidden'), false,
      'buddyShell 必须取消 is-hidden，避免 canvas / 立绘 / SVG 三者全隐藏');
  } finally {
    h.dispose();
  }
});

test('奶蛙行为：大笑期间不得叠加整图动作、缩短时长或覆盖台词（Bug B）', async () => {
  const h = await createPetHarness();
  try {
    h.tap();
    h.advance(100);
    h.tap();
    assert.equal(h.src(), LAUGH_SRC, '前置条件：已进入大笑');

    assert.doesNotMatch(h.buddy.className, /anim-(bounce|tilt|wave)/,
      '大笑素材自带全身动作，pointerup 的 react() 不应叠加整图变换');
    assert.notEqual(h.bubble.textContent, RANDOM_LINE,
      '大笑台词不应被 react() 的随机 PET_LINES 覆盖');
    assert.ok(h.bubble.textContent.length > 0, '大笑应保留专属台词');

    const offsets = h.shortTimers().map((timer) => timer.at - h.now());
    assert.ok(offsets.includes(LAUGH_MS), '大笑反应时长应保持 1600ms');
    assert.ok(!offsets.includes(REACT_MS),
      '不得被 react() 的 950ms 默认时长覆盖（会提前清掉大笑表情）');
  } finally {
    h.dispose();
  }
});
