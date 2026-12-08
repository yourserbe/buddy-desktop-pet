#!/usr/bin/env node
/**
 * 把桌面端的游戏资源同步到安卓工程的 assets 目录。
 *
 *   node scripts/sync-android-assets.js          # 同步
 *   node scripts/sync-android-assets.js --check  # 只校验是否已同步（CI / 测试用）
 *
 * android/app/build.gradle 里也有一个同名的 Gradle 任务，构建 APK 时会自动执行；
 * 这个脚本是给「只改了 renderer/legend、想在不装 Android SDK 的机器上刷新副本」用的。
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'renderer', 'legend');
const DST = path.join(ROOT, 'android', 'app', 'src', 'main', 'assets', 'legend');

const checkOnly = process.argv.includes('--check');

/** 收集目录下所有相对路径（不含目录本身），结果按字典序稳定。 */
function walk(dir, base = dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full, base));
    else out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out.sort();
}

if (!fs.existsSync(SRC)) {
  console.error(`[sync-android-assets] 找不到源目录：${SRC}`);
  process.exit(1);
}

const files = walk(SRC);

if (checkOnly) {
  const problems = [];
  if (!fs.existsSync(DST)) {
    problems.push('assets/legend 不存在');
  } else {
    const have = new Set(walk(DST));
    for (const rel of files) {
      const a = fs.readFileSync(path.join(SRC, rel));
      const bPath = path.join(DST, rel);
      if (!have.has(rel)) problems.push(`缺少 ${rel}`);
      else if (!a.equals(fs.readFileSync(bPath))) problems.push(`内容不一致 ${rel}`);
      have.delete(rel);
    }
    for (const extra of have) problems.push(`多余 ${extra}`);
  }
  if (problems.length) {
    console.error('[sync-android-assets] 资源副本与 renderer/legend 不一致：');
    for (const p of problems) console.error('  - ' + p);
    console.error('请运行：node scripts/sync-android-assets.js');
    process.exit(1);
  }
  console.log(`[sync-android-assets] 已是最新（${files.length} 个文件）`);
  process.exit(0);
}

// 先清空旧副本，避免删掉的文件残留在 assets 里。
fs.rmSync(DST, { recursive: true, force: true });
fs.mkdirSync(DST, { recursive: true });

let bytes = 0;
for (const rel of files) {
  const from = path.join(SRC, rel);
  const to = path.join(DST, rel);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
  bytes += fs.statSync(from).size;
}

console.log(
  `[sync-android-assets] 已同步 ${files.length} 个文件（${(bytes / 1024).toFixed(1)} KB）→ ` +
  path.relative(ROOT, DST)
);
