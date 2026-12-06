'use strict';

/**
 * Batch 0 / T-B0-7：渲染层与联机模块静态扫描。
 *
 * 覆盖（设计 §8.1 / §14 铁律 3 / K-07 / K-18）：
 *  - `renderer/**` **全量**扫描：零 `fetch(` / `new WebSocket(` / `XMLHttpRequest`（既有白名单例外，逐条注明）；
 *  - `renderer/**` 的 `http(s)://` 只允许出现在 v3.5.0 既有文件中（占位符 / SVG 命名空间 / 第三方许可文本 / 内置壁纸）；
 *  - `renderer/pvp/**`：零 `innerHTML`、零 `style="…"` 属性、零 `<style>` 块、零 IPC 通道字符串；
 *  - `renderer/pvp/pvp.html` 与 5 个游戏 HTML 的 CSP 仍为 `connect-src 'none'` + `style-src 'self'`；
 *  - `main/pvp-*.js`（及未来的 `server/`）零 `child_process` / `exec(` / `spawn(` / `eval(` / `Function(`；
 *  - 7 个连接状态文案互不重叠；大厅两处原文提示逐字一致；
 *  - 绿色版打包脚本必须复制 `node_modules/ws` 且 package.json 声明 ws 依赖（PVP 可运行）。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

/**
 * 递归收集文件。
 * @param {string} dir 目录
 * @param {string[]} [out] 累积数组
 * @returns {string[]} 绝对路径数组
 */
function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

/** @param {string} abs 绝对路径 @returns {string} 相对项目根的 posix 路径 */
function rel(abs) {
  return path.relative(ROOT, abs).split(path.sep).join('/');
}

/** @param {string} file 相对路径 @returns {string} 文件内容 */
function read(file) {
  return fs.readFileSync(path.join(ROOT, file), 'utf8');
}

/**
 * 去掉 JS 注释（避免把"禁止 innerHTML"这类说明文字误判为违规）。
 * @param {string} src 源码
 * @returns {string} 去注释后的源码
 */
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
}

const RENDERER_FILES = walk(path.join(ROOT, 'renderer'))
  .map(rel)
  .filter((file) => /\.(js|mjs|html)$/.test(file));
const PVP_FILES = RENDERER_FILES.filter((file) => file.startsWith('renderer/pvp/'));

/**
 * 渲染层网络调用白名单（**v3.5.0 既有内容，非本次联机功能引入**）。
 * `renderer/wallpaper/bundled/weather-wallpaper.html` 是第三方内置天气壁纸，
 * 它在 `<webview>` / 独立窗口里运行，与联机链路无关；本次未改动该文件。
 */
const NETWORK_ALLOWLIST = Object.freeze(['renderer/wallpaper/bundled/weather-wallpaper.html']);

/**
 * `http(s)://` 白名单（全部为 v3.5.0 既有内容）：
 *  - `companion.js` / `drama.js`：输入框 placeholder 文案；
 *  - `ships.js` / `pet.html`：SVG 命名空间 `http://www.w3.org/2000/svg`（data: URI 内联）；
 *  - `panel.html`：AI 服务商地址示例（主进程才真正联网）；
 *  - `shared/notices.js`：第三方许可文本；
 *  - `wallpaper/bundled/weather-wallpaper.html`：内置壁纸。
 */
const URL_ALLOWLIST = Object.freeze([
  'renderer/companion/companion.js',
  'renderer/drama/drama.js',
  'renderer/game/ships.js',
  'renderer/panel/panel.html',
  'renderer/pet/pet.html',
  'renderer/shared/notices.js',
  'renderer/wallpaper/bundled/weather-wallpaper.html'
]);

test('renderer/** 全量扫描：零 fetch / new WebSocket / XMLHttpRequest（仅既有白名单例外）', () => {
  assert.ok(RENDERER_FILES.length > 20, `渲染层文件数异常：${RENDERER_FILES.length}`);
  const hits = [];
  for (const file of RENDERER_FILES) {
    const src = stripComments(read(file));
    if (/new\s+WebSocket\s*\(/.test(src) || /\bfetch\s*\(/.test(src) || /XMLHttpRequest/.test(src)) {
      hits.push(file);
    }
  }
  const unexpected = hits.filter((file) => !NETWORK_ALLOWLIST.includes(file));
  assert.deepEqual(unexpected, [], `渲染层出现网络调用：${unexpected.join(', ')}`);
  // 白名单不得覆盖联机目录。
  for (const file of NETWORK_ALLOWLIST) {
    assert.ok(!file.startsWith('renderer/pvp/'), `renderer/pvp/** 绝不允许进白名单：${file}`);
  }
});

test('renderer/** 的 http(s):// 只出现在 v3.5.0 既有文件中；renderer/pvp/** 零 URL', () => {
  const hits = [];
  for (const file of RENDERER_FILES) {
    const src = stripComments(read(file));
    if (/https?:\/\//.test(src)) hits.push(file);
  }
  const unexpected = hits.filter((file) => !URL_ALLOWLIST.includes(file));
  assert.deepEqual(unexpected, [], `渲染层新增了 http(s):// 字面量：${unexpected.join(', ')}`);
  for (const file of hits) {
    assert.ok(!file.startsWith('renderer/pvp/'), `renderer/pvp/** 不得出现 URL：${file}`);
  }
});

test('renderer/pvp/**：零 innerHTML / outerHTML / insertAdjacentHTML / document.write', () => {
  assert.ok(PVP_FILES.length >= 5, `联机渲染层文件数异常：${PVP_FILES.length}`);
  for (const file of PVP_FILES) {
    const src = stripComments(read(file));
    for (const token of ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'document.write']) {
      assert.ok(!src.includes(token), `${file} 不得使用 ${token}（铁律 3）`);
    }
  }
});

test('renderer/pvp/**：零 style="…" 属性与 <style> 块（样式全在 pvp-ui.css）', () => {
  for (const file of PVP_FILES) {
    const src = stripComments(read(file));
    assert.ok(!/style\s*=\s*["']/.test(src), `${file} 不得使用 style="…" 内联样式（K-18）`);
    assert.ok(!/<style[\s>]/.test(src), `${file} 不得包含 <style> 块（K-18）`);
  }
  // 样式文件必须存在且被页面引用。
  assert.ok(fs.existsSync(path.join(ROOT, 'renderer/pvp/pvp-ui.css')), '缺少 renderer/pvp/pvp-ui.css');
  const html = read('renderer/pvp/pvp.html');
  assert.match(html, /<link rel="stylesheet" href="\.\/pvp-ui\.css" \/>/);
});

test('CSP：pvp.html 与 5 个游戏 HTML 均为 connect-src none + style-src self', () => {
  const pages = [
    'renderer/pvp/pvp.html',
    'renderer/game/game.html',
    'renderer/dungeon/dungeon.html',
    'renderer/snake-battle/snake-battle.html',
    'renderer/xiangqi/xiangqi.html',
    'renderer/gomoku/gomoku.html'
  ];
  for (const page of pages) {
    if (!fs.existsSync(path.join(ROOT, page))) continue;
    const src = read(page);
    assert.match(src, /connect-src 'none'/, `${page} 必须保持 connect-src 'none'`);
    assert.match(src, /style-src 'self'/, `${page} 必须保持 style-src 'self'`);
  }
});

test('renderer/pvp/**：零 IPC 通道字符串（只允许走 buddyAPI 白名单）', () => {
  for (const file of PVP_FILES) {
    const src = stripComments(read(file));
    assert.ok(!/['"`]pvp:[A-Za-z]/.test(src), `${file} 不得硬编码 IPC 通道字符串`);
  }
});

test('main/pvp-*.js 与 server/：零 child_process / exec( / spawn( / eval( / Function(', () => {
  const targets = walk(path.join(ROOT, 'main'))
    .map(rel)
    .filter((file) => /^main\/pvp-.*\.js$/.test(file));
  const serverDir = path.join(ROOT, 'server');
  if (fs.existsSync(serverDir)) {
    for (const file of walk(serverDir).map(rel)) {
      if (/\.js$/.test(file)) targets.push(file);
    }
  }
  assert.ok(targets.length >= 8, `联机主进程模块数异常：${targets.length}`);
  for (const file of targets) {
    const src = stripComments(read(file));
    for (const token of ['child_process', 'exec(', 'spawn(', 'eval(', 'Function(']) {
      assert.ok(!src.includes(token), `${file} 不得出现 ${token}`);
    }
  }
});

test('main/pvp-*.js：零 Math.random（房间码 / nonce 必须走 crypto.randomBytes）', () => {
  for (const file of walk(path.join(ROOT, 'main')).map(rel).filter((f) => /^main\/pvp-.*\.js$/.test(f))) {
    const src = stripComments(read(file));
    assert.ok(!src.includes('Math.random'), `${file} 不得使用 Math.random`);
  }
});

test('renderer/pvp/pvp-client.js：7 个连接状态文案互不重叠', () => {
  const src = read('renderer/pvp/pvp-client.js');
  const block = src.match(/CONNECTION_STATES = Object\.freeze\(\{([\s\S]*?)\}\);/);
  assert.ok(block, '未找到 CONNECTION_STATES 定义');
  const labels = [...block[1].matchAll(/(\w+):\s*'([^']+)'/g)].map((m) => m[1]);
  const texts = [...block[1].matchAll(/(\w+):\s*'([^']+)'/g)].map((m) => m[2]);
  assert.equal(labels.length, 7, `应为 7 个状态，实际 ${labels.length}`);
  assert.equal(new Set(texts).size, 7, `状态文案必须互不重叠：${texts.join(' / ')}`);
  for (const key of ['idle', 'connecting', 'handshaking', 'waiting', 'playing', 'peerLost', 'failed']) {
    assert.ok(labels.includes(key), `缺少状态 ${key}`);
  }
});

test('大厅两处原文提示逐字一致（NO_RELAY_HINT / HAZARDS_OFF_HINT）', () => {
  const lobby = read('renderer/pvp/pvp-lobby.js');
  const { ERR_MESSAGES, ERR_CODES } = require('../main/pvp-protocol');
  const { ERROR_CODES } = require('../main/constants');
  const { HAZARDS_OFF_MESSAGE } = require('../main/pvp-ipc');
  const noRelay = '未配置中转服务器 · 可用 Tailscale/ZeroTier 组虚拟局域网后填写主机地址（支持 100.x 内网地址）';
  assert.ok(lobby.includes(noRelay), '大厅缺少可操作的虚拟局域网 / 自建中转引导文案');
  assert.equal(ERR_MESSAGES.E_PVP_NO_SERVER, noRelay, 'E_PVP_NO_SERVER 文案必须逐字一致');
  assert.ok(lobby.includes('跨网也可直接用 Tailscale/ZeroTier 组虚拟局域网'), '大厅缺少局域网面板的虚拟局域网直连提示');
  assert.ok(lobby.includes(HAZARDS_OFF_MESSAGE), `大厅缺少「${HAZARDS_OFF_MESSAGE}」原文`);
  assert.match(HAZARDS_OFF_MESSAGE, /危险物同步未启用/);
  // 18 个错误码在 constants 与协议层逐字一致。
  assert.equal(ERR_CODES.length, 18);
  for (const code of ERR_CODES) assert.equal(ERROR_CODES[code], code, `constants 缺少 ${code}`);
});

test('陪伴中心联机入口：仅在 mountPvpEntry 返回 mounted 时才插入节点（pvp.enabled=false 零感知）', () => {
  const companion = read('renderer/companion/companion.js');
  assert.match(companion, /import \{ mountPvpEntry \} from '\.\.\/pvp\/pvp-lobby\.js';/);
  const fn = companion.match(/async function mountPvpCard\(\)[\s\S]*?\n}/);
  assert.ok(fn, '未找到 mountPvpCard');
  assert.match(fn[0], /mountPvpEntry\(/, '必须经 mountPvpEntry 挂载（由它判定 enabled）');
  assert.match(fn[0], /result\.mounted/, '必须以 result.mounted 作为插入前提');
  // 联机挂载段整体不得使用内联样式 / innerHTML（样式全在 renderer/pvp/pvp-ui.css）。
  const mountSection = companion.slice(
    companion.indexOf('const PVP_SHORT_STATES'),
    companion.indexOf('async function bootstrap')
  );
  assert.ok(mountSection.length > 500, '未定位到联机挂载段');
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML/.test(mountSection), '联机挂载段不得使用 innerHTML');
  assert.ok(!/style\s*=\s*["']/.test(stripComments(mountSection)), '联机入口不得使用内联样式');
  const html = read('renderer/companion/companion.html');
  assert.match(html, /<link rel="stylesheet" href="\.\.\/pvp\/pvp-ui\.css" \/>/);
});

test('陪伴中心联机入口：桌面只放紧凑 launcher，绝不把完整表单追加到导航栏之后', () => {
  const companion = read('renderer/companion/companion.js');
  const fn = companion.match(/async function mountPvpCard\(\)[\s\S]*?\n}/);
  assert.ok(fn, '未找到 mountPvpCard');
  const body = fn[0];

  // ① 旧实现（把 #pvp-card 追加到 .phone-shell 末尾、挤掉 .phone-grid-wrap）必须彻底消失。
  assert.ok(!/shell\.appendChild\(slot\)/.test(body), '不得再把联机卡片 appendChild 到 .phone-shell 末尾');
  assert.ok(!/pvp-card/.test(body), '不得再创建 #pvp-card 桌面大卡片');

  // ② launcher 插在 .phone-grid-wrap 内、#phone-grid 之前（普通流，不占 4×6 槽位）。
  assert.match(body, /querySelector\('\.phone-grid-wrap'\)/, 'launcher 容器必须是 .phone-grid-wrap');
  assert.match(body, /querySelector\('#phone-grid'\)/, '必须以 #phone-grid 作为插入锚点');
  assert.match(body, /gridWrap\.insertBefore\(launcher, grid\)/, 'launcher 必须在 #phone-grid 之前');

  // ③ launcher 结构：图标 + 标题 + 一行说明 + 实时状态 + 右侧箭头。
  const launcher = companion.match(/function createPvpLauncher\(\)[\s\S]*?\n}/);
  assert.ok(launcher, '未找到 createPvpLauncher');
  assert.match(launcher[0], /id = 'pvp-launcher'/);
  assert.match(launcher[0], /className = 'pvp-launcher'/);
  assert.match(launcher[0], /pvp-launcher-icon/);
  assert.match(launcher[0], /pvp-launcher-title/);
  assert.match(launcher[0], /textContent = '联机对战'/);
  assert.match(launcher[0], /pvp-launcher-desc/);
  assert.match(launcher[0], /pvp-launcher-state/);
  assert.match(launcher[0], /pvp-launcher-arrow/);
  assert.match(launcher[0], /textContent = PVP_SHORT_STATES\.idle/, 'launcher 初始状态必须是「未连接」');

  // ④ 紧凑高度（56–68px）写在外部 CSS，绝不用内联样式。
  const css = read('renderer/pvp/pvp-ui.css');
  assert.match(css, /\.pvp-launcher \{[\s\S]*?height: 60px;/, 'launcher 高度必须紧凑（60px）');
  assert.match(css, /\.pvp-launcher-icon/, '缺少 .pvp-launcher-icon 样式');
  assert.match(css, /\.pvp-launcher-state/, '缺少 .pvp-launcher-state 样式');
  assert.match(css, /\.pvp-launcher\[data-state="playing"\]/, '缺少状态配色');
});

test('陪伴中心联机入口：完整大厅放进手机内全屏应用 #app-pvp（动态创建，路由可回退）', () => {
  const companion = read('renderer/companion/companion.js');

  // ① 动态 app-view 骨架：沿用 .app-view / .app-head / .app-scroll / .app-gesture。
  const view = companion.match(/function createPvpAppView\(\)[\s\S]*?\n}/);
  assert.ok(view, '未找到 createPvpAppView');
  assert.match(view[0], /root\.id = 'app-pvp'/, '必须创建 #app-pvp');
  assert.match(view[0], /className = 'app-view app-pvp is-hidden'/, '必须沿用 app-view 体系并默认隐藏');
  assert.match(view[0], /lobbyRoot\.id = 'pvp-lobby-root'/, '必须创建 #pvp-lobby-root');
  assert.match(view[0], /className = 'app-scroll pvp-app-scroll'/, '内容区必须可滚动');
  assert.match(view[0], /className = 'app-gesture'/, '底部手势栏必须保留');
  assert.match(view[0], /dataset\.appNav = action/, '手势栏按钮必须产出 data-app-nav 属性（供事件委托识别）');

  // ② mountPvpEntry 的 root 指向 lobbyRoot，而不是桌面卡片。
  const fn = companion.match(/async function mountPvpCard\(\)[\s\S]*?\n}/);
  assert.ok(fn, '未找到 mountPvpCard');
  assert.match(fn[0], /mountPvpEntry\(view\.lobbyRoot\)/, '大厅必须挂到 #pvp-lobby-root');

  // ③ 路由：PHONE_APPS 含 pvp；launcher 点击走 openPhoneApp('pvp')；返回 / 手势栏接线。
  const appsLine = companion.match(/const PHONE_APPS = Object\.freeze\(\[[^\]]*\]\);/);
  assert.ok(appsLine, '未找到 PHONE_APPS');
  assert.match(appsLine[0], /'pvp'/, 'PHONE_APPS 必须包含 pvp');
  assert.match(fn[0], /openPhoneApp\('pvp'\)/, 'launcher 点击必须走 openPhoneApp');
  assert.match(fn[0], /navigateBack\(\)/, '顶部返回按钮必须接线');
  assert.match(fn[0], /bindAppGestureBar\(view\.gesture\)/, '动态手势栏必须直接绑定（bindEvents 早于 bootstrap）');

  // ④ 动态视图缺失时不得进路由（零回归：pvp 未挂载时 openPhoneApp('pvp') 直接返回）。
  const open = companion.match(/function openPhoneApp\([\s\S]*?\n}/);
  assert.ok(open, '未找到 openPhoneApp');
  assert.match(open[0], /if \(!view\) return;/, '视图不存在时必须直接返回');
  assert.match(companion, /function bindAppGestureBar\(bar\)/, '手势栏绑定必须抽成可复用函数');
  assert.match(
    companion,
    /\$\$\('\.app-gesture'\)\.forEach\(\(bar\) => bindAppGestureBar\(bar\)\)/,
    '静态 app-view 仍走统一绑定'
  );

  // ⑤ 状态同步：订阅 result.handle.client 的 state 事件，只读、不新增网络调用 / IPC。
  assert.match(fn[0], /subscribePvpState\(launcher, view\.badge, result\.handle\)/);
  const sub = companion.match(/function subscribePvpState\([\s\S]*?\n}/);
  assert.ok(sub, '未找到 subscribePvpState');
  assert.match(sub[0], /client\.on\(/, '必须订阅 client 事件');
  assert.match(sub[0], /evt\.type === 'state'/, '必须处理 state 事件');
  assert.match(sub[0], /evt\.type === 'closed'/, '必须处理 closed 事件');
  assert.match(sub[0], /evt\.type === 'error'/, '必须处理 error 事件');
  assert.ok(!/buddyAPI\.|fetch\(|new WebSocket/.test(sub[0]), '状态同步不得新增网络调用或 IPC');
});

test('陪伴中心联机入口：pvp.enabled=false / 配置失败时零节点、零 socket', () => {
  const companion = read('renderer/companion/companion.js');
  const fn = companion.match(/async function mountPvpCard\(\)[\s\S]*?\n}/);
  assert.ok(fn, '未找到 mountPvpCard');
  const body = fn[0];

  const guardIdx = body.indexOf('result.mounted');
  const appendIdx = body.indexOf('shell.appendChild(view.root)');
  const launcherIdx = body.indexOf('createPvpLauncher()');
  assert.ok(guardIdx > 0, '缺少 result.mounted 判定');
  assert.ok(appendIdx > guardIdx, '#app-pvp 必须在 mounted 判定之后才挂载');
  assert.ok(launcherIdx > guardIdx, 'launcher 必须在 mounted 判定之后才创建');
  // 配置读取抛异常也按「不可用」处理，绝不留下半截 DOM。
  assert.match(body, /catch \{[\s\S]*?return;/, 'mountPvpEntry 抛错必须静默降级');
  // 幂等：重入不重复挂载。
  assert.match(body, /document\.getElementById\('app-pvp'\)/, '需防重入');
});

test('陪伴中心联机入口：全屏大厅窄窗口紧凑样式（560–600px 宽可用）', () => {
  const css = read('renderer/pvp/pvp-ui.css');
  assert.match(css, /\.app-pvp \{/, '缺少 .app-pvp 样式');
  assert.match(css, /\.pvp-app-head-text/, '缺少标题层级样式');
  assert.match(css, /\.pvp-app-badge/, '缺少状态徽标样式');
  assert.match(css, /\.pvp-app-scroll/, '缺少可滚动内容区样式');
  assert.match(css, /\.pvp-app-lobby\.pvp-root/, '缺少大厅紧凑覆盖');
  assert.match(css, /\.pvp-app-lobby \.pvp-panel[\s\S]*?max-width: none;/, '面板不得保留 720px 桌面宽度');
  assert.match(css, /\.pvp-app-lobby \.pvp-input,[\s\S]*?max-width: 100%;/, '输入 / 下拉不得溢出');
  assert.match(css, /\.pvp-app-lobby \.pvp-btn[\s\S]*?white-space: nowrap;/, '按钮不得被挤压换行');
});

test('v3.6.0 科技炫彩：联机入口 / 全屏大厅炫彩层变量化，零 backdrop-filter、零内联样式', () => {
  const css = read('renderer/pvp/pvp-ui.css');
  const companion = read('renderer/companion/companion.js');

  // ① 炫彩层必须走 CSS 变量，不得把颜色写死在 launcher / 大厅上。
  for (const token of ['--pvp-cyber-cyan-rgb', '--pvp-cyber-violet-rgb', '--pvp-cyber-magenta-rgb']) {
    assert.ok(css.includes(token), `pvp-ui.css 缺少炫彩变量 ${token}`);
  }
  const cyber = css.slice(css.indexOf('v3.6.0：科技炫彩'));
  assert.ok(cyber.length > 1000, '未定位到联机炫彩覆盖层');

  // ② 性能红线：联机样式不得使用 backdrop-filter / filter: blur / drop-shadow。
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!/backdrop-filter/.test(stripped), 'pvp-ui.css 不得使用 backdrop-filter');
  assert.ok(!/filter:\s*(blur|drop-shadow)/.test(stripped), 'pvp-ui.css 不得使用 filter: blur / drop-shadow');
  assert.ok(!/animation:\s*[a-z-]+\s+[^;]*infinite/.test(cyber), '炫彩层不得新增无限循环动画');

  // ③ 既有紧凑布局契约不得回退（上一轮修好的联机入口布局）。
  assert.match(css, /\.pvp-launcher \{[\s\S]*?height: 60px;/, 'launcher 高度必须仍是 60px');
  assert.match(css, /\.pvp-launcher\[data-state="playing"\]/);
  assert.match(css, /\.pvp-app-lobby \.pvp-panel[\s\S]*?max-width: none;/);
  assert.match(css, /\.pvp-app-lobby \.pvp-input,[\s\S]*?max-width: 100%;/);
  assert.match(css, /\.pvp-app-lobby \.pvp-btn[\s\S]*?white-space: nowrap;/);

  // ④ 陪伴中心联机挂载段仍不得出现内联样式 / innerHTML（炫彩层全在外部 CSS）。
  const mountSection = companion.slice(
    companion.indexOf('const PVP_SHORT_STATES'),
    companion.indexOf('async function bootstrap')
  );
  assert.ok(mountSection.length > 500, '未定位到联机挂载段');
  assert.ok(!/style\s*=\s*["']/.test(stripComments(mountSection)), '联机入口不得使用内联样式');
});

test('绿色版打包守护：package-zip.py 复制 node_modules/ws，package.json 声明 ws 依赖', () => {  const script = read('scripts/package-zip.py');
  assert.ok(script.includes('APP_FOLDERS'), 'package-zip.py 结构变化，请同步更新本断言');
  assert.match(script, /node_modules[\/\\]ws/, 'package-zip.py 必须写明 node_modules/ws 包内路径');
  assert.match(script, /ws_root\s*=\s*ROOT\s*\/\s*"node_modules"\s*\/\s*"ws"/, '未找到 ws 源目录定义');
  assert.match(
    script,
    /add_tree\(archive,\s*ws_root,\s*app_root\s*\/\s*"node_modules"\s*\/\s*"ws"\)/,
    'package-zip.py 未把 ws 整目录复制到 resources/app/node_modules/ws'
  );
  const manifest = JSON.parse(read('package.json'));
  assert.ok(manifest.dependencies && manifest.dependencies.ws, 'package.json dependencies 必须声明 ws');
});
