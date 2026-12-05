'use strict';

/**
 * 桌宠快捷栏融合验证：截图 + 布局断言 + 点击「背包」行为。
 * 用法：node qa-smoke/quickbar-verify.js [port] [outPng]
 */

const fs = require('node:fs');
const path = require('node:path');
const WebSocket = require('ws');

const PORT = Number(process.argv[2]) || 9334;
const OUT = process.argv[3] || path.join(__dirname, 'pet-quickbar-merged.png');

(async () => {
  const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
  const pet = targets.find((t) => t.url && t.url.includes('pet.html'));
  if (!pet) throw new Error('未找到桌宠窗目标');

  const ws = new WebSocket(pet.webSocketDebuggerUrl);
  let nextId = 1;
  const pending = new Map();
  await new Promise((resolve) => ws.on('open', resolve));
  ws.on('message', (raw) => {
    const msg = JSON.parse(String(raw));
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
  });
  const send = (method, params = {}) => new Promise((resolve) => {
    const id = nextId;
    nextId += 1;
    pending.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression) => {
    const reply = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    const res = reply.result;
    if (res.exceptionDetails) throw new Error(`页面执行失败: ${res.exceptionDetails.text}`);
    return res.result.value;
  };

  await send('Runtime.enable');
  await send('Page.enable');
  // 等 getState 与欢迎气泡落定。
  await new Promise((resolve) => setTimeout(resolve, 2000));

  // ── 1. 布局断言 ──
  const layout = await evaluate(`(() => {
    const bar = document.querySelector('.quick-bar');
    const buttons = [...document.querySelectorAll('.quick-btn')];
    const root = document.querySelector('#pet-root');
    const barRect = bar.getBoundingClientRect();
    const rootRect = root.getBoundingClientRect();
    return {
      buttonCount: buttons.length,
      labels: buttons.map((b) => b.textContent.trim()),
      companions: buttons.map((b) => b.dataset.companion),
      titles: buttons.map((b) => b.getAttribute('title')),
      icons: buttons.map((b) => {
        const svg = b.querySelector('svg.quick-icon');
        return svg ? { viewBox: svg.getAttribute('viewBox'), cls: svg.getAttribute('class') } : null;
      }),
      barRect: { left: Math.round(barRect.left), right: Math.round(barRect.right), width: Math.round(barRect.width) },
      rootRect: { left: Math.round(rootRect.left), right: Math.round(rootRect.right), width: Math.round(rootRect.width) },
      viewport: { w: window.innerWidth, h: window.innerHeight },
      barVisible: getComputedStyle(bar).display !== 'none'
    };
  })()`);
  console.log('[布局]', JSON.stringify(layout, null, 2));

  const overflows = layout.barRect.left < 0 || layout.barRect.right > layout.viewport.w;
  const centered = Math.abs((layout.barRect.left + layout.barRect.right) / 2 - (layout.rootRect.left + layout.rootRect.right) / 2) <= 1.5;
  console.log('[判定] 按钮数 =', layout.buttonCount, layout.buttonCount === 2 ? 'OK' : 'BAD');
  console.log('[判定] 文案   =', JSON.stringify(layout.labels));
  console.log('[判定] 入口   =', JSON.stringify(layout.companions));
  console.log('[判定] 溢出   =', overflows ? 'BAD（超出窗口）' : 'OK');
  console.log('[判定] 居中   =', centered ? 'OK' : 'BAD（未居中）');

  // ── 2. 截图（把整个 220x260 窗口截下来）──
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(OUT, Buffer.from(shot.result.data, 'base64'));
  console.log('[截图] 已保存', OUT);

  // ── 3. 点击「背包」→ 必须走 companionOpen('bag') ──
  const click = await evaluate(`(async () => {
    const calls = [];
    const api = window.buddyAPI;
    const orig = api.companionOpen;
    // contextBridge 属性不可写，这里只能记录按钮自身状态；
    // 真正的 companionOpen 调用由陪伴窗是否弹出佐证。
    const button = document.querySelector('.quick-btn[data-companion="bag"]');
    if (!button) return { error: '未找到背包按钮' };
    button.click();
    await new Promise((r) => setTimeout(r, 1500));
    return {
      clicked: true,
      hasCompanionApi: typeof orig === 'function',
      activeClass: button.classList.contains('is-active')
    };
  })()`);
  console.log('[点击]', JSON.stringify(click));

  // ── 4. 点击后是否真的打开了陪伴窗（新的 CDP target）──
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const after = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
  const companion = after.find((t) => t.url && t.url.includes('companion.html'));
  console.log('[陪伴窗]', companion ? `已打开: ${companion.url}` : '未检测到 companion.html 目标');
  console.log('[全部目标]', after.map((t) => t.url).join(' | '));

  ws.close();
})().catch((error) => {
  console.error('[验证失败]', error && error.stack ? error.stack : error);
  process.exit(1);
});
