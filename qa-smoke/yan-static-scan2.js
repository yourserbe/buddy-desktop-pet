'use strict';

/**
 * QA 独立取证：补充静态核验。
 *  1) renderer/pvp/** 去注释后的 innerHTML / URL / 网络调用
 *  2) 无限循环动画是否为「新增」（对比上一版打包产物 dist-v3.6.0）
 *  3) will-change 滥用
 */

const path = require('node:path');
const fs = require('node:fs');

const ROOT = path.resolve(__dirname, '..');
const asar = require(path.join(ROOT, 'node_modules', '@electron', 'asar'));
const ASAR_PATH = path.join(ROOT, 'dist-v3.6.0', 'win-unpacked', 'resources', 'app.asar');

const stripCss = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '');
const stripJs = (s) => s
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');

const out = { pvp: {}, animation: {}, willChange: {} };

/* 1. pvp 去注释后 */
const pvpDir = path.join(ROOT, 'renderer/pvp');
for (const n of fs.readdirSync(pvpDir).filter((f) => /\.(js|html)$/.test(f))) {
  const s = stripJs(fs.readFileSync(path.join(pvpDir, n), 'utf8'));
  out.pvp[n] = {
    innerHTML: (s.match(/innerHTML/g) || []).length,
    outerHTML: (s.match(/outerHTML/g) || []).length,
    insertAdjacentHTML: (s.match(/insertAdjacentHTML/g) || []).length,
    documentWrite: (s.match(/document\.write/g) || []).length,
    httpUrl: (s.match(/https?:\/\//g) || []).length,
    wsUrl: (s.match(/wss?:\/\//g) || []).length,
    fetch: (s.match(/\bfetch\s*\(/g) || []).length,
    xhr: (s.match(/XMLHttpRequest/g) || []).length,
    newWebSocket: (s.match(/new WebSocket/g) || []).length,
    inlineStyleAttr: (s.match(/style="/g) || []).length
  };
}

/* 2. 无限循环动画：与上一版对比 */
function animStats(src) {
  const s = stripCss(src);
  const names = [...s.matchAll(/@keyframes\s+([\w-]+)/g)].map((m) => m[1]);
  const infiniteDecls = [...s.matchAll(/animation:\s*([\w-]+)[^;]*infinite/g)].map((m) => m[1]);
  return { keyframes: names, infiniteCount: infiniteDecls.length, infiniteNames: [...new Set(infiniteDecls)] };
}

for (const rel of ['renderer/companion/companion.css', 'renderer/pet/pet.css', 'renderer/pvp/pvp-ui.css']) {
  let before = null;
  try {
    before = animStats(asar.extractFile(ASAR_PATH, rel.replace(/\//g, '\\')).toString('utf8'));
  } catch (e) {
    before = { error: String(e && e.message ? e.message : e) };
  }
  const after = animStats(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
  out.animation[rel] = {
    before,
    after,
    newKeyframes: before.keyframes ? after.keyframes.filter((k) => !before.keyframes.includes(k)) : null,
    removedKeyframes: before.keyframes ? before.keyframes.filter((k) => !after.keyframes.includes(k)) : null,
    deltaInfinite: before.infiniteCount !== undefined ? after.infiniteCount - before.infiniteCount : null
  };
}

/* 3. will-change */
for (const rel of ['renderer/companion/companion.css', 'renderer/pet/pet.css', 'renderer/pvp/pvp-ui.css',
  'renderer/companion/companion.js', 'renderer/pet/pet.js', 'renderer/companion/companion.html']) {
  const s = stripCss(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
  out.willChange[rel] = (s.match(/will-change/g) || []).length;
}

fs.writeFileSync(path.join(__dirname, 'yan-static-scan2.json'), JSON.stringify(out, null, 2), 'utf8');
process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
