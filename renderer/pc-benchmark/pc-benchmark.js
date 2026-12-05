/* Buddy 硬件概览：本机只读检测 + 内置离线跑分展示。 */

const VERSION = '3.6.0';
const $ = (sel) => document.querySelector(sel);
const esc = (value) => String(value == null ? '' : value)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const PART_LABELS = Object.freeze({ cpu: '处理器', gpu: '显卡', memory: '内存', disk: '磁盘', system: '系统' });

const state = { report: null, busy: false };

function unwrap(res, label) {
  if (res && typeof res === 'object' && 'ok' in res) {
    if (res.ok && res.data && typeof res.data === 'object' && 'error' in res.data) {
      throw new Error(res.data.error.message || `${label}失败`);
    }
    if (!res.ok) throw new Error((res.error && res.error.message) || `${label}失败`);
    return res.data;
  }
  return res;
}

async function call(action, payload = {}) {
  const result = await window.buddyAPI.pcBenchmarkAction(action, payload);
  const data = unwrap(result, '操作');
  if (data && data.error) throw new Error(data.error.message || '操作失败');
  return data;
}

let toastTimer = null;
function toast(message, isError = false) {
  const node = $('#pb-toast');
  node.textContent = String(message || '');
  node.classList.toggle('is-error', Boolean(isError));
  node.classList.remove('dd-hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.classList.add('dd-hidden'), 2600);
}

function setBusy(busy) {
  state.busy = busy;
  for (const id of ['#pb-rescan', '#pb-export']) $(id).disabled = busy;
  $('#pb-loading').classList.toggle('dd-hidden', !busy);
}

function format(value, unit = '') {
  if (value == null || value === '' || value === 0) return '—';
  return `${esc(value)}${unit}`;
}

function kv(rows) {
  return `<dl class="pb-kv">${rows.map(([label, value]) => `<dt>${esc(label)}</dt><dd>${value}</dd>`).join('')}</dl>`;
}

function card(title, icon, body, extra = '') {
  return `<section class="pb-detail-card ${extra}"><div class="pb-detail-title"><span class="pb-detail-icon">${esc(icon)}</span>${esc(title)}</div>${body}</section>`;
}

function renderScore(report) {
  const score = report.score;
  $('#pb-score').textContent = score.total.toLocaleString('zh-CN');
  $('#pb-score-fill').style.width = `${Math.max(2, Math.min(100, score.total / 1800))}%`;
  $('#pb-title').textContent = score.title;
  $('#pb-percentile').textContent = score.percentile;
  $('#pb-source').textContent = report.source.note;
  $('#pb-parts-list').innerHTML = Object.keys(PART_LABELS).map((key) => {
    const value = score.parts[key] || 0;
    return `<div class="pb-part pb-part-${key}">
      <div class="pb-part-head"><span>${esc(PART_LABELS[key])}</span><b>${value} / 1000</b></div>
      <div class="pb-part-track"><i data-width="${value / 10}"></i></div>
    </div>`;
  }).join('');
  // CSP 为 style-src 'self'：进度条宽度用 CSSOM 写入，不用内联 style 属性。
  Array.from(document.querySelectorAll('#pb-parts-list .pb-part-track i')).forEach((node) => {
    node.style.width = `${Number(node.dataset.width) || 0}%`;
  });
}

function renderDetails(report) {
  const h = report.hardware;
  const cards = [];

  cards.push(card('处理器 CPU', '▣', kv([
    ['型号', esc(h.cpu.name)],
    ['厂商', esc(h.cpu.manufacturer)],
    ['核心 / 线程', `${h.cpu.cores} 核 / ${h.cpu.threads} 线程`],
    ['基准频率', format(h.cpu.baseMHz, ' MHz')],
    ['L2 / L3 缓存', `${format(h.cpu.l2KB, ' KB')} / ${format(h.cpu.l3KB, ' KB')}`],
    ['插槽', esc(h.cpu.socket)],
    ['固件虚拟化', h.cpu.virtualization ? '已启用' : '未启用 / 未识别']
  ]), 'wide'));

  const gpuBody = h.gpus.length
    ? h.gpus.map((g, i) => `<div class="pb-sub"><div class="pb-sub-title">显卡 ${i + 1}</div>${kv([
        ['名称', esc(g.name)],
        // v3.7.0：标注显存数据来源。WMI AdapterRAM 是 32 位字段，>=4GB 会溢出截断。
        ['显存', format(g.vramGB, ' GB') + (g.vramSuspect
          ? '（系统接口溢出，数值可能偏小）'
          : g.vramSource === 'registry' ? '（读取自驱动真实值）' : '')],
        ['视频处理器', esc(g.processor)],
        ['驱动版本', esc(g.driver)],
        ['当前分辨率', esc(g.resolution)],
        ['刷新率', format(g.refreshHz, ' Hz')]
      ])}</div>`).join('')
    : kv([['状态', '未读取到显卡信息（系统查询受限）']]);
  cards.push(card('显卡 GPU', '◧', gpuBody, 'wide'));

  const modules = h.memory.modules.length
    ? `<div class="pb-sub"><div class="pb-sub-title">内存条明细（${h.memory.modules.length} 条）</div>${h.memory.modules.map((m) =>
        `<span class="pb-chip">${esc(m.slot)} · ${format(m.capacityGB, ' GB')} · ${format(m.speedMHz, ' MHz')} · ${esc(m.manufacturer)}</span>`
      ).join('')}</div>`
    : '';
  cards.push(card('内存 Memory', '▤', kv([
    ['总容量', format(h.memory.totalGB, ' GB')],
    ['已用 / 可用', `${format(h.memory.usedGB, ' GB')} / ${format(h.memory.freeGB, ' GB')}`],
    ['运行频率', format(h.memory.speedMHz, ' MHz')],
    ['内存条数', format(h.memory.sticks, ' 条')]
  ]) + modules));

  const diskBody = h.disks.length
    ? h.disks.map((d, i) => `<div class="pb-sub"><div class="pb-sub-title">磁盘 ${i + 1}</div>${kv([
        ['型号', esc(d.model)],
        ['容量', format(d.sizeGB, ' GB')],
        // v3.7.0：优先展示 Get-PhysicalDisk 的真实介质与总线，WMI 的 SCSI/固定硬盘对 NVMe 是误导。
        ['介质类型', esc(d.physicalMediaType || d.mediaType)],
        ['总线 / 接口', esc(d.busType || d.interfaceType)],
        ['固件', esc(d.firmware)],
        ['分区数', format(d.partitions)]
      ])}</div>`).join('')
    : kv([['状态', '未读取到磁盘信息（系统查询受限）']]);
  cards.push(card('存储 Disk', '◉', diskBody, 'wide'));

  cards.push(card('操作系统', '◈', kv([
    ['系统', esc(h.system.caption)],
    ['版本号', esc(h.system.release)],
    ['内部版本', esc(h.system.build)],
    ['系统架构', esc(h.system.osArch)],
    ['运行平台', `${esc(h.system.platform)} / ${esc(h.system.arch)}`],
    ['计算机名', esc(h.system.hostname)],
    ['已运行', format(h.system.uptimeHours, ' 小时')]
  ])));

  cards.push(card('整机 / 主板', '▦', kv([
    ['制造商', esc(h.system.manufacturer)],
    ['机型', esc(h.system.model)],
    ['系统类型', esc(h.system.systemType)],
    ['处理器数量', format(h.system.processors, ' 颗')],
    ['主板', `${esc(h.system.board)} ${esc(h.system.boardProduct)}`],
    ['BIOS', `${esc(h.system.biosVendor)} ${esc(h.system.biosVersion)}`]
  ])));

  $('#pb-details').innerHTML = cards.join('');
  $('#pb-details').classList.remove('dd-hidden');
}

async function scan() {
  if (state.busy) return;
  setBusy(true);
  try {
    const report = await call('scan');
    if (!report || !report.score || !report.hardware) throw new Error('检测结果不完整');
    state.report = report;
    renderScore(report);
    renderDetails(report);
    toast(report.source.detailed ? '检测完成 · 已读取完整硬件清单' : '检测完成 · 部分信息使用系统基础数据');
  } catch (err) {
    toast(`检测失败：${String(err && err.message || err)}`, true);
    $('#pb-source').textContent = '检测失败，可点击「重新检测」重试';
  } finally {
    setBusy(false);
  }
}

async function exportReport() {
  if (!state.report || state.busy) { toast('请先完成一次检测', true); return; }
  try {
    const result = await call('exportReport', { content: state.report.report });
    if (result && result.canceled) return;
    toast('报告已导出到你选择的位置');
  } catch (err) {
    toast(`导出失败：${String(err && err.message || err)}`, true);
  }
}

function bind() {
  $('#pb-rescan').addEventListener('click', scan);
  $('#pb-export').addEventListener('click', exportReport);
  const bar = document.querySelector('.ui-winbar');
  if (bar && window.buddyAPI && typeof window.buddyAPI.companionAction === 'function') {
    const ctl = (action) => {
      const result = window.buddyAPI.companionAction(action, { target: bar.dataset.win });
      if (result && typeof result.catch === 'function') result.catch(() => {});
    };
    bar.querySelector('.ui-win-min')?.addEventListener('click', () => ctl('windowMin'));
    bar.querySelector('.ui-win-max')?.addEventListener('click', () => ctl('windowMax'));
    bar.querySelector('.ui-win-close')?.addEventListener('click', () => window.close());
  }
}

function init() { bind(); scan(); }

window.__buddyPcBenchmark = {
  version: VERSION,
  state: () => ({ busy: state.busy, hasReport: Boolean(state.report), score: state.report ? state.report.score.total : null }),
  scan
};

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();
