'use strict';

/**
 * QA 独立取证：从上一版打包产物（dist-v3.6.0，2026-12-05 10:50，早于本轮全部改动）
 * 中提取 CSS，统计「本轮净减少的滤镜数量」。只读，不解压落地任何文件。
 */

const path = require('node:path');
const fs = require('node:fs');

const ROOT = path.resolve(__dirname, '..');
const asar = require(path.join(ROOT, 'node_modules', '@electron', 'asar'));

const ASAR_PATH = path.join(ROOT, 'dist-v3.6.0', 'win-unpacked', 'resources', 'app.asar');
const TARGETS = [
  'renderer/companion/companion.css',
  'renderer/pvp/pvp-ui.css',
  'renderer/pet/pet.css'
];

const stripCss = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '');

function count(src) {
  const s = stripCss(src);
  return {
    backdropFilter: (s.match(/backdrop-filter/g) || []).length,
    filterBlur: (s.match(/filter:\s*blur/g) || []).length,
    filterDropShadow: (s.match(/filter:\s*drop-shadow/g) || []).length
  };
}

const out = { asar: ASAR_PATH, asarMtime: fs.statSync(ASAR_PATH).mtime.toISOString(), files: {} };
let totalBefore = 0;
let totalAfter = 0;

for (const rel of TARGETS) {
  let before = null;
  try {
    const buf = asar.extractFile(ASAR_PATH, rel.replace(/\//g, '\\'));
    before = count(buf.toString('utf8'));
  } catch (e) {
    before = { error: String(e && e.message ? e.message : e) };
  }
  const after = count(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
  const b = before.error ? null : before;
  out.files[rel] = {
    before,
    after,
    deltaBackdropFilter: b ? after.backdropFilter - b.backdropFilter : null,
    deltaDropShadow: b ? after.filterDropShadow - b.filterDropShadow : null,
    deltaBlur: b ? after.filterBlur - b.filterBlur : null
  };
  if (b) {
    totalBefore += b.backdropFilter + b.filterBlur + b.filterDropShadow;
    totalAfter += after.backdropFilter + after.filterBlur + after.filterDropShadow;
  }
}

out.totalFiltersBefore = totalBefore;
out.totalFiltersAfter = totalAfter;
out.netReduction = totalBefore - totalAfter;

fs.writeFileSync(path.join(__dirname, 'yan-filter-delta.json'), JSON.stringify(out, null, 2), 'utf8');
process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
