'use strict';
// 一次性实测：测量遥测 PowerShell 探测脚本的真实耗时与系统影响。
// 用法：node qa-independent/probe-telemetry-cost.js
const { spawn } = require('node:child_process');
const os = require('node:os');
const { READ_SCRIPT } = require('../main/telemetry');

function once(label) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const child = spawn('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', READ_SCRIPT
    ], { windowsHide: true, shell: false });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.on('error', (e) => resolve({ label, ms: Date.now() - t0, err: e.message }));
    child.on('close', (code) => resolve({ label, ms: Date.now() - t0, code, out: out.trim() }));
  });
}

(async () => {
  console.log('CPU 核心数:', os.cpus().length);
  for (let i = 1; i <= 3; i += 1) {
    const r = await once(`第${i}次`);
    console.log(`${r.label}: ${r.ms} ms  code=${r.code}  输出=${JSON.stringify(r.out || r.err)}`);
  }
  console.log('\n结论参考：>1000ms 的同步 PowerShell+WMI 会造成可感知的整机顿挫。');
})();
