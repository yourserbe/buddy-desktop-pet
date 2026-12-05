/**
 * QA 独立取证脚本（Round: 重新打包验收）— v2 修正断言作用域
 *
 * v1 失败 6 项，经核查全部为【本脚本断言作用域过宽】的测试代码缺陷，非源码缺陷：
 *   - `createPvpLauncher` / `createPvpAppView` / `gridWrap.insertBefore` 是 JS 标识符，
 *     不可能出现在 .css 中；`shell.appendChild(slot)` 同理（旧包 CSS 也不含）。
 *   - `.pvp-app-scroll` 在 companion.js 中以类名字符串形式出现（无前导点）：
 *     `scroll.className = 'app-scroll pvp-app-scroll';` —— 应断言 `pvp-app-scroll`。
 *   - `pvp-card` 在 pvp-ui.css 中为【合法且必需】：
 *       L13/L32/L272 `--pvp-card` 是颜色自定义属性；
 *       L258 `.pvp-card[hidden]` 服务 gomoku.html#gm-pvp / xiangqi.html#xq-pvp，
 *       与陪伴窗旧大卡片无关。陪伴窗 JS 已完全不含 pvp-card。
 *
 * v2 改为按文件职责分别断言。
 */
const asar = require('@electron/asar');
const path = require('path');
const fs = require('fs');

const SRC_ROOT = 'C:/Users/huhang/WorkBuddy/2026-11-30-12-34-35/buddy-desktop-pet';
const NEW_ASAR = path.join(SRC_ROOT, 'dist-v3.6.0-ui/win-unpacked/resources/app.asar');
const OLD_ASAR = path.join(SRC_ROOT, 'dist-v3.6.0/win-unpacked/resources/app.asar');

const MUST_EXIST = [
  'node_modules/ws/package.json',
  'node_modules/ws/lib/websocket.js',
  'renderer/pvp/pvp-ui.css',
  'renderer/companion/companion.js',
  'renderer/pvp/pvp-lobby.js',
  'renderer/pvp/pvp-client.js',
];

const JS = 'renderer/companion/companion.js';
const CSS = 'renderer/pvp/pvp-ui.css';

// 按文件职责划分的断言
const SCOPED = {
  [JS]: {
    mustHave: [
      'createPvpLauncher',
      'createPvpAppView',
      '#pvp-lobby-root',
      'gridWrap.insertBefore',
      'pvp-launcher',
      'pvp-app-scroll', // 类名字符串，无前导点
    ],
    mustNotHave: ['pvp-card', 'shell.appendChild(slot)'],
    // 旧包应命中
    oldMustHave: ['pvp-card', 'shell.appendChild(slot)'],
  },
  [CSS]: {
    mustHave: ['.pvp-launcher', '.pvp-app-scroll', '#pvp-lobby-root'],
    mustNotHave: ['shell.appendChild(slot)'],
    // pvp-card 在 CSS 中合法（--pvp-card 颜色变量 + gomoku/xiangqi 的 .pvp-card[hidden]）
    oldMustHave: [],
  },
};

const results = { asserts: [] };
function check(name, cond, detail) {
  results.asserts.push({ name, pass: !!cond, detail: detail || '' });
  console.log(`${cond ? 'PASS' : 'FAIL'} | ${name}${detail ? ' :: ' + detail : ''}`);
}
function norm(p) {
  return p.replace(/^[/\\]+/, '').replace(/\//g, '\\');
}

console.log('===== 1. listPackage 条目存在性 =====');
const newList = asar.listPackage(NEW_ASAR);
const oldList = asar.listPackage(OLD_ASAR);
console.log(`new asar 条目数 = ${newList.length} ; old asar 条目数 = ${oldList.length}`);
check('新 asar 条目数 > 0', newList.length > 0, `count=${newList.length}`);

const newSet = new Set(newList.map(norm));
const oldSet = new Set(oldList.map(norm));
for (const t of MUST_EXIST) {
  check(`[NEW asar] 条目存在: ${t}`, newSet.has(norm(t)));
}
for (const t of MUST_EXIST) {
  check(`[OLD asar] 条目存在(对照): ${t}`, oldSet.has(norm(t)));
}

console.log('\n===== 2. extractFile 实读文本 =====');
function readFrom(asarPath, label, entry) {
  const key = norm(entry);
  try {
    return { ok: true, buf: asar.extractFile(asarPath, key), usedKey: key };
  } catch (e1) {
    const fwd = entry.replace(/^[/\\]+/, '');
    try {
      return { ok: true, buf: asar.extractFile(asarPath, fwd), usedKey: fwd };
    } catch (e2) {
      return { ok: false, err: `${e1.message} / ${e2.message}` };
    }
  }
}

const text = { NEW: {}, OLD: {} };
for (const entry of [JS, CSS]) {
  for (const [label, p] of [
    ['NEW', NEW_ASAR],
    ['OLD', OLD_ASAR],
  ]) {
    const r = readFrom(p, label, entry);
    if (!r.ok) {
      check(`[${label}] extractFile 成功: ${entry}`, false, r.err);
      continue;
    }
    text[label][entry] = r.buf.toString('utf8');
    console.log(
      `   [${label}] ${entry} key="${r.usedKey}" bytes=${r.buf.length} chars=${text[label][entry].length}`
    );
    check(`[${label}] extractFile 成功: ${entry}`, true, `chars=${text[label][entry].length}`);
  }
}

console.log('\n===== 3. 按文件作用域的新旧标识断言 =====');
const hitTable = [];
for (const entry of [JS, CSS]) {
  const n = text.NEW[entry];
  const o = text.OLD[entry];
  if (!n || !o) continue;
  const spec = SCOPED[entry];
  for (const m of spec.mustHave) {
    hitTable.push({ file: entry, marker: m, expect: 'new', inNew: n.includes(m), inOld: o.includes(m) });
    check(`[NEW] ${entry} 含 "${m}"`, n.includes(m));
  }
  for (const m of spec.mustNotHave) {
    hitTable.push({ file: entry, marker: m, expect: 'absent-in-new', inNew: n.includes(m), inOld: o.includes(m) });
    check(`[NEW] ${entry} 不含 "${m}"`, !n.includes(m), n.includes(m) ? '意外命中' : '');
  }
  for (const m of spec.oldMustHave) {
    check(`[OLD] ${entry} 含 "${m}"(对照,证明旧包为优化前)`, o.includes(m));
  }
  check(`[DIFF] ${entry} 新旧内容不同`, n !== o, `newChars=${n.length} oldChars=${o.length}`);
}

console.log('\n===== 4. 字符数对照 =====');
// 注意：chars 为 Node 的 UTF-16 code unit 计数；Python 的 len() 是 code point 计数。
// companion.js 含 26 个 astral(emoji) 字符，故 Node chars = Python chars + 26。
// 跨语言比对必须用 bytes。
const charCounts = {};
const byteCounts = {};
for (const entry of [JS, CSS]) {
  charCounts[entry] = { new: text.NEW[entry]?.length ?? null, old: text.OLD[entry]?.length ?? null };
  byteCounts[entry] = {
    new: text.NEW[entry] ? Buffer.byteLength(text.NEW[entry], 'utf8') : null,
    old: text.OLD[entry] ? Buffer.byteLength(text.OLD[entry], 'utf8') : null,
  };
  console.log(
    `   ${entry}: NEW chars(utf16)=${charCounts[entry].new} bytes=${byteCounts[entry].new} | OLD chars=${charCounts[entry].old} bytes=${byteCounts[entry].old}`
  );
}

console.log('\n===== 5. 包内文件与当前源码逐字节一致性 =====');
for (const entry of [JS, CSS]) {
  const srcPath = path.join(SRC_ROOT, entry);
  if (!fs.existsSync(srcPath)) {
    check(`[SRC] 源码存在: ${entry}`, false);
    continue;
  }
  const srcText = fs.readFileSync(srcPath, 'utf8');
  check(
    `[SRC] 包内 ${entry} 与当前源码逐字节一致`,
    srcText === text.NEW[entry],
    `srcChars=${srcText.length} pkgChars=${text.NEW[entry]?.length}`
  );
  check(
    `[SRC] 旧包 ${entry} 与当前源码不同(证明旧包为优化前)`,
    text.OLD[entry] !== srcText,
    `oldChars=${text.OLD[entry]?.length}`
  );
}

console.log('\n===== 6. CSS 中 pvp-card 合法性的独立取证 =====');
const cssNew = text.NEW[CSS] || '';
const pvpCardLines = cssNew
  .split(/\r?\n/)
  .map((l, i) => ({ line: i + 1, text: l.trim() }))
  .filter((x) => x.text.includes('pvp-card'));
console.log('   新包 pvp-ui.css 中 pvp-card 出现位置:');
pvpCardLines.forEach((x) => console.log(`     L${x.line}: ${x.text}`));
const allVar = pvpCardLines.every(
  (x) => /--pvp-card\s*:/.test(x.text) || /var\(--pvp-card\)/.test(x.text) || /^\.pvp-card\[hidden\]/.test(x.text)
);
check(
  '[CSS] pvp-card 命中全部为合法用途(--pvp-card 变量 / .pvp-card[hidden] 供 gomoku+xiangqi)',
  allVar && pvpCardLines.length > 0,
  `hits=${pvpCardLines.length}`
);
// 陪伴窗旧大卡片的关键证据：companion.js 中不得出现 pvp-card
check('[JS] companion.js 中彻底无 pvp-card(旧桌面大卡片已移除)', !(text.NEW[JS] || '').includes('pvp-card'));
// launcher 高度约束
check('[CSS] .pvp-launcher 固定 60px 高度', /height:\s*60px/.test(cssNew) && /min-height:\s*60px/.test(cssNew));

const total = results.asserts.length;
const passed = results.asserts.filter((a) => a.pass).length;
const failed = results.asserts.filter((a) => !a.pass);
console.log('\n===== ASAR 验收汇总 (v2) =====');
console.log(`总断言: ${total}  通过: ${passed}  失败: ${total - passed}`);
console.log('charCounts: ' + JSON.stringify(charCounts));
console.log('byteCounts: ' + JSON.stringify(byteCounts));
console.log('\n命中表:');
console.table(hitTable);
if (failed.length) {
  console.log('\n失败明细:');
  failed.forEach((f) => console.log(`  - ${f.name} :: ${f.detail}`));
}
fs.writeFileSync(
  path.join(SRC_ROOT, 'qa-smoke/qa-repack-asar-result.json'),
  JSON.stringify({ version: 'v2', total, passed, charCounts, byteCounts, results, hitTable }, null, 2),
  'utf8'
);
console.log('\n已写入 qa-smoke/qa-repack-asar-result.json');
process.exit(failed.length ? 1 : 0);
