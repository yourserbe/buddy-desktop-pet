'use strict';

/**
 * QA 独立取证：在更晚的打包产物里查找 `.pvp-launcher` 的 backdrop-filter 基线。
 * 只读。
 */

const path = require('node:path');
const fs = require('node:fs');

const ROOT = path.resolve(__dirname, '..');
const asar = require(path.join(ROOT, 'node_modules', '@electron', 'asar'));

const BUILDS = [
  'dist-v3.6.0/win-unpacked/resources/app.asar',
  'dist-v3.6.0-ui/win-unpacked/resources/app.asar',
  'dist-final/win-unpacked/resources/app.asar',
  'dist-rightfix/win-unpacked/resources/app.asar',
  'dist-rollback/win-unpacked/resources/app.asar'
];

const out = {};
for (const rel of BUILDS) {
  const full = path.join(ROOT, rel);
  if (!fs.existsSync(full)) { out[rel] = { missing: true }; continue; }
  const row = { mtime: fs.statSync(full).mtime.toISOString(), files: {} };
  for (const css of ['renderer/companion/companion.css', 'renderer/pvp/pvp-ui.css']) {
    let s;
    try { s = asar.extractFile(full, css.replace(/\//g, '\\')).toString('utf8'); } catch (e) { row.files[css] = { error: e.message }; continue; }
    const stripped = s.replace(/\/\*[\s\S]*?\*\//g, '');
    const lines = s.split('\n');
    const hits = [];
    for (let i = 0; i < lines.length; i += 1) {
      if (!/backdrop-filter|filter:\s*drop-shadow/.test(lines[i])) continue;
      let sel = '';
      for (let j = i; j >= 0; j -= 1) {
        if (/\{/.test(lines[j])) { sel = lines[j].replace(/\s*\{.*$/, '').trim() || lines[j - 1].trim(); break; }
      }
      hits.push({ line: i + 1, selector: sel, decl: lines[i].trim().slice(0, 100) });
    }
    row.files[css] = {
      hasPvpLauncher: s.includes('pvp-launcher'),
      backdropFilter: (stripped.match(/backdrop-filter/g) || []).length,
      dropShadow: (stripped.match(/filter:\s*drop-shadow/g) || []).length,
      hits
    };
  }
  out[rel] = row;
}

fs.writeFileSync(path.join(__dirname, 'yan-launcher-baseline.json'), JSON.stringify(out, null, 2), 'utf8');
process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
