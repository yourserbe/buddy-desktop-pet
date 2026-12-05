'use strict';

/**
 * QA 独立取证：静态扫描（性能红线 / 零回归铁律 / 主题变量化）。
 * 只读，不修改任何项目文件。
 */

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const stripCss = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '');

const out = { filters: {}, zeroRegression: {}, theme: {}, quickbar: {}, dragTick: {}, buddy3d: {} };

/* ───────── 1. 滤镜 / will-change / 动画扫描 ───────── */

const CSS_FILES = [
  'renderer/companion/companion.css',
  'renderer/pvp/pvp-ui.css',
  'renderer/pet/pet.css',
  'renderer/companion/companion.html',
  'renderer/pvp/pvp.html',
  'renderer/pet/pet.html'
];

for (const f of CSS_FILES) {
  const raw = read(f);
  const s = stripCss(raw);
  out.filters[f] = {
    backdropFilter: (s.match(/backdrop-filter/g) || []).length,
    filterBlur: (s.match(/filter:\s*blur/g) || []).length,
    filterDropShadow: (s.match(/filter:\s*drop-shadow/g) || []).length,
    filterAny: (s.match(/[^-]filter\s*:/g) || []).length,
    willChange: (s.match(/will-change/g) || []).length,
    infiniteKeyword: (s.match(/infinite/g) || []).length,
    keyframes: (s.match(/@keyframes/g) || []).length,
    boxShadow: (s.match(/box-shadow/g) || []).length,
    textShadow: (s.match(/text-shadow/g) || []).length
  };
}

/* ───────── 2. 零回归铁律 ───────── */

const constants = require(path.join(ROOT, 'main/constants'));
out.zeroRegression.ipcChannelCount = Object.values(constants.IPC).length;
out.zeroRegression.companionTabs = constants.COMPANION_TABS;
out.zeroRegression.dragTick = {
  exported: Object.prototype.hasOwnProperty.call(constants, 'DRAG_TICK_MS'),
  value: constants.DRAG_TICK_MS,
  min: constants.DRAG_TICK_MIN_MS,
  max: constants.DRAG_TICK_MAX_MS
};

// pvp 渲染层零 innerHTML / 零 URL / 零网络
const pvpDir = path.join(ROOT, 'renderer/pvp');
const pvpFiles = fs.readdirSync(pvpDir).filter((n) => /\.(js|html)$/.test(n));
out.zeroRegression.pvp = {};
for (const n of pvpFiles) {
  const s = fs.readFileSync(path.join(pvpDir, n), 'utf8');
  out.zeroRegression.pvp[n] = {
    innerHTML: (s.match(/innerHTML/g) || []).length,
    outerHTML: (s.match(/outerHTML/g) || []).length,
    insertAdjacentHTML: (s.match(/insertAdjacentHTML/g) || []).length,
    httpUrl: (s.match(/https?:\/\//g) || []).length,
    wsUrl: (s.match(/wss?:\/\//g) || []).length,
    fetch: (s.match(/\bfetch\s*\(/g) || []).length,
    XMLHttpRequest: (s.match(/XMLHttpRequest/g) || []).length,
    WebSocket: (s.match(/new WebSocket/g) || []).length
  };
}

// 关键文件是否被本轮改动（用 mtime 粗判 + 内容指纹）
const KEY_FILES = ['main/dungeon.js', 'renderer/game/game.js', 'main/pvp-protocol.js', 'main/constants.js'];
out.zeroRegression.keyFileMtime = {};
for (const f of KEY_FILES) {
  const st = fs.statSync(path.join(ROOT, f));
  out.zeroRegression.keyFileMtime[f] = st.mtime.toISOString();
}

// 错误文案 / 协议常量指纹
const pvpProto = read('main/pvp-protocol.js');
out.zeroRegression.pvpProtocol = {
  protoVersion: (pvpProto.match(/PROTO_VERSION\s*=\s*(\d+)/) || [])[1] || null,
  errCodeCount: (pvpProto.match(/E_PVP_[A-Z_]+/g) || []).length
};

// 窗口安全基线
const win = read('main/windows.js');
out.zeroRegression.windowBaseline = {
  contextIsolation: win.includes('contextIsolation: true'),
  nodeIntegration: win.includes('nodeIntegration: false'),
  sandbox: win.includes('sandbox: true'),
  size220x260: win.includes('width: 220') && win.includes('height: 260'),
  transparent: win.includes('transparent: true'),
  alwaysOnTop: win.includes('alwaysOnTop: true'),
  frameFalse: win.includes('frame: false'),
  skipTaskbar: win.includes('skipTaskbar: true'),
  dragAbsoluteAlgorithm: win.includes('const nextX = Math.round(point.x - dragOffset.x);')
    && win.includes('const nextY = Math.round(point.y - dragOffset.y);')
};

/* ───────── 3. 主题变量化 ───────── */

const compCss = stripCss(read('renderer/companion/companion.css'));
const cyberVars = ['--cyber-cyan', '--cyber-violet', '--cyber-magenta', '--cyber-lime',
  '--cyber-bg-0', '--cyber-bg-1', '--cyber-bg-2', '--cyber-card', '--cyber-line',
  '--cyber-ink', '--cyber-muted', '--cyber-grid'];
out.theme.cyberVarsPresent = {};
for (const v of cyberVars) out.theme.cyberVarsPresent[v] = compCss.includes(v);

// 炫彩覆盖层里是否出现硬编码 hex（覆盖层 = 最后一个「科技炫彩覆盖层」注释之后）
const overlayStart = compCss.indexOf('科技炫彩');
const overlay = overlayStart >= 0 ? compCss.slice(overlayStart) : '';
out.theme.overlayLength = overlay.length;
out.theme.overlayHardcodedHex = (overlay.match(/#[0-9a-fA-F]{3,8}\b/g) || []);
out.theme.overlayRgbaLiteral = (overlay.match(/rgba?\(\s*\d+/g) || []).length;
out.theme.overlayVarRefs = (overlay.match(/var\(--/g) || []).length;

const compJs = read('renderer/companion/companion.js');
out.theme.accentRgbDispatched = /root\.setProperty\('--pet-accent-rgb'/.test(compJs);
out.theme.applyThemeVarsExists = /function applyThemeVars\(/.test(compJs);

/* ───────── 4. 快捷栏 ───────── */

const petHtml = read('renderer/pet/pet.html');
out.quickbar.buttons = [...petHtml.matchAll(/data-companion="([a-z]+)"/g)].map((m) => m[1]);
out.quickbar.buttonCount = (petHtml.match(/class="quick-btn"/g) || []).length;
out.quickbar.giftLiteralCount = (petHtml.match(/gift/g) || []).length;
out.quickbar.oldLabelCount = (petHtml.match(/物品栏|赠送/g) || []).length;

const petCss = stripCss(read('renderer/pet/pet.css'));
const qb = petCss.match(/\.quick-bar \{[\s\S]*?\n\}/);
out.quickbar.quickBarRule = qb ? qb[0].replace(/\s+/g, ' ').slice(0, 400) : null;
const bubble = petCss.match(/\.bubble \{[\s\S]*?\n\}/);
out.quickbar.bubbleRule = bubble ? bubble[0].replace(/\s+/g, ' ').slice(0, 500) : null;
out.quickbar.glassSolidDefined = petCss.includes('--glass-solid:');
const petJs = read('renderer/pet/pet.js');
out.quickbar.glassSolidSynced = /root\.setProperty\('--glass-solid'/.test(petJs);

/* ───────── 5. buddy3d 角速度 ───────── */

const b3d = read('renderer/pet/buddy3d.js');
out.buddy3d.coreSpin = (b3d.match(/const CORE_SPIN_RAD_PER_SEC = ([\d.]+)/) || [])[1] || null;
out.buddy3d.beltSpin = (b3d.match(/const BELT_SPIN_RAD_PER_SEC = ([\d.]+)/) || [])[1] || null;
out.buddy3d.activeInterval = (b3d.match(/const ACTIVE_FRAME_INTERVAL_MS = ([\d.]+)/) || [])[1] || null;
out.buddy3d.idleInterval = (b3d.match(/const IDLE_FRAME_INTERVAL_MS = ([\d.]+)/) || [])[1] || null;
out.buddy3d.usesDt = b3d.includes('CORE_SPIN_RAD_PER_SEC * dtSeconds') && b3d.includes('BELT_SPIN_RAD_PER_SEC * dtSeconds');
out.buddy3d.legacyPerFrameIncrement = /rig\.core\.rotation\.z \+= 0\.008/.test(b3d);
// 旧实现：每帧 0.008 rad @ 30fps → 0.24 rad/s；每帧 0.003 @ 30fps → 0.09 rad/s
out.buddy3d.equivalence = {
  coreLegacyRadPerSec: 0.008 * 30,
  coreNowRadPerSec: Number(out.buddy3d.coreSpin),
  beltLegacyRadPerSec: 0.003 * 30,
  beltNowRadPerSec: Number(out.buddy3d.beltSpin)
};

/* ───────── 6. 启动错峰 ───────── */

const idx = read('main/index.js');
const deferCalls = [...idx.matchAll(/deferStartup\('([a-z-]+)', (\d+)/g)].map((m) => ({ label: m[1], delay: Number(m[2]) }));
out.startup = {
  deferCalls,
  maxDelay: Math.max(...deferCalls.map((d) => d.delay)),
  fileIndexLast: deferCalls.find((d) => d.label === 'file-index').delay === Math.max(...deferCalls.map((d) => d.delay)),
  petWindowBeforeIndex: idx.indexOf('winMgr.createPetWindow()') < idx.indexOf('files.ensureIndex'),
  unref: /timer\.unref/.test(idx)
};

fs.writeFileSync(path.join(__dirname, 'yan-static-scan.json'), JSON.stringify(out, null, 2), 'utf8');
process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
