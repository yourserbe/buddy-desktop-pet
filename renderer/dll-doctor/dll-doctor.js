/* Buddy DLL 医生 v3.7.0：真实运行库诊断 + 崩溃归因 + 官方一键修复。 */

const VERSION = '3.7.0';
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));
const esc = (value) => String(value == null ? '' : value)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const state = {
  report: null,
  exe: null,
  logs: [],
  busy: false,
  pending: null
};

const STATUS_LABEL = { ok: '正常', warn: '提示', danger: '严重' };
const SEVERITY_LABEL = { critical: '严重', warning: '需处理', info: '提示' };
const VERDICT = {
  healthy: { title: '运行库完整，未发现需要处理的问题', text: '所有核心组件与运行库都在位。如果某个软件仍然打不开，多半不是 DLL 问题——请看下方「程序崩溃记录」，或用左侧「检查某个程序为什么打不开」定位。', cls: 'dd-stat-ok' },
  attention: { title: '发现可补齐的运行库', text: '有运行库未安装或缺失，会影响依赖它的软件。可在下方「发现的问题」里一键安装。', cls: 'dd-stat-warn' },
  'system-risk': { title: '发现核心组件异常', text: '有 Windows 核心文件或修复工具未检出，这是真正的系统文件损坏，需要先运行 DISM 修复组件存储，再运行 SFC。', cls: 'dd-stat-danger' },
  unsupported: { title: '当前系统不支持', text: 'DLL 医生的系统修复功能仅支持 Windows。', cls: 'dd-stat-warn' }
};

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
  const result = await window.buddyAPI.dllDoctorAction(action, payload);
  const data = unwrap(result, '操作');
  if (data && data.error) throw new Error(data.error.message || '操作失败');
  return data;
}

function timestamp() {
  return new Date().toLocaleString('zh-CN', { hour12: false });
}

function log(message) {
  state.logs.push(`[${timestamp()}] ${String(message || '')}`);
  if (state.logs.length > 200) state.logs = state.logs.slice(-200);
  const box = $('#dd-log');
  box.textContent = state.logs.join('\n');
  box.scrollTop = box.scrollHeight;
}

let toastTimer = null;
function toast(message, isError = false) {
  const node = $('#dd-toast');
  if (!node) return;
  node.textContent = String(message || '');
  node.classList.toggle('is-error', Boolean(isError));
  node.classList.remove('dd-hidden');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.classList.add('dd-hidden'), 3600);
}

function setBusy(busy) {
  state.busy = busy;
  $$('.dd-btn').forEach((button) => {
    if (button.id === 'dd-confirm-cancel' || button.closest('.ui-winbar-ctl')) return;
    button.disabled = busy;
  });
  syncConfirm();
}

function phraseFor() {
  return state.pending && state.pending.kind === 'install' ? '确认安装' : '确认修复';
}

function syncConfirm() {
  const ok = $('#dd-confirm-ok');
  if (!ok || !state.pending) return;
  ok.disabled = state.busy || !$('#dd-confirm-ack').checked
    || $('#dd-confirm-phrase').value.trim() !== phraseFor();
}

function renderStats(report) {
  const s = report.summary;
  const cards = [
    ['dd-stat-ok', s.ok, '检查通过'],
    ['dd-stat-warn', s.warn, '可选缺失'],
    ['dd-stat-danger', s.danger, '核心异常'],
    ['dd-stat-info', s.findings, '需要关注的问题']
  ];
  $('#dd-stats').innerHTML = cards.map(([cls, value, label]) => `
    <div class="dd-stat ${cls}"><span class="dd-stat-value">${Number(value)}</span><span class="dd-stat-label">${esc(label)}</span></div>
  `).join('');
}

function renderFindings(report) {
  const box = $('#dd-findings');
  const list = Array.isArray(report.findings) ? report.findings : [];
  if (!list.length) {
    box.innerHTML = '<div class="dd-empty">没有发现需要处理的问题。运行库与核心组件都完整。</div>';
    $('#dd-findings-count').textContent = '0 个问题';
    return;
  }
  $('#dd-findings-count').textContent = `${list.length} 个问题`;
  box.innerHTML = list.map((item, index) => {
    const fix = item.fix || null;
    let button = '';
    if (fix && fix.type === 'install') {
      button = `<button class="dd-btn dd-btn-primary dd-btn-inline" type="button" data-install="${esc(fix.key)}">${esc(fix.label)}</button>`;
    } else if (fix && fix.type === 'repair') {
      button = `<button class="dd-btn dd-btn-danger dd-btn-inline" type="button" data-repair="${esc(fix.key)}">${esc(fix.label)}</button>`;
    } else if (fix && fix.type === 'manual') {
      button = `<span class="dd-manual">建议：${esc(fix.label)}</span>`;
    }
    return `
      <article class="dd-finding dd-finding-${esc(item.severity)}">
        <div class="dd-finding-head">
          <span class="dd-chip dd-chip-${esc(item.severity === 'critical' ? 'danger' : item.severity === 'warning' ? 'warn' : 'ok')}">${esc(SEVERITY_LABEL[item.severity] || item.severity)}</span>
          <h3>${esc(item.title)}</h3>
        </div>
        <p>${esc(item.detail)}</p>
        <div class="dd-finding-actions">${button}</div>
      </article>
    `;
  }).join('');
  $$('[data-install]').forEach((button) => button.addEventListener('click', () => openInstallConfirm(button.dataset.install)));
  $$('[data-repair]').forEach((button) => button.addEventListener('click', () => openRepairConfirm(button.dataset.repair)));
}

function renderRuntimes(report) {
  const box = $('#dd-runtimes');
  const rt = report.runtimes || { vc: [], net4: null, netCore: [], directx: '' };
  if (!report.probeAvailable) {
    box.innerHTML = '<div class="dd-empty">系统查询受限，无法读取注册表中的真实运行库版本。文件体检结果仍然有效。</div>';
    return;
  }
  const rows = [];
  for (const row of rt.vc || []) {
    rows.push({ name: `VC++ 运行库（${row.arch.toUpperCase()}）`, value: row.version || '已安装', ok: true });
  }
  if (!rt.vc || !rt.vc.some((r) => r.arch === 'x64')) rows.push({ name: 'VC++ 运行库（X64）', value: '未安装', ok: false });
  if (!rt.vc || !rt.vc.some((r) => r.arch === 'x86')) rows.push({ name: 'VC++ 运行库（X86）', value: '未安装', ok: false });
  if (rt.net4) {
    rows.push({ name: '.NET Framework', value: `${rt.net4.semantic || rt.net4.version}（内部版本 ${rt.net4.release}）`, ok: true });
  } else {
    rows.push({ name: '.NET Framework', value: '未检测到 4.x', ok: false });
  }
  if (rt.netCore && rt.netCore.length) {
    rows.push({ name: '.NET（新版）', value: rt.netCore.join(' / '), ok: true });
  }
  if (rt.directx) rows.push({ name: 'DirectX 9.0c 组件版本', value: rt.directx, ok: true });

  box.innerHTML = rows.map((row) => `
    <div class="dd-runtime">
      <span class="dd-runtime-name">${esc(row.name)}</span>
      <span class="dd-runtime-value">${esc(row.value)}</span>
      <span class="dd-chip ${row.ok ? 'dd-chip-ok' : 'dd-chip-warn'}">${row.ok ? '已安装' : '缺失'}</span>
    </div>
  `).join('');
}

function renderCrashes(report) {
  const box = $('#dd-crashes');
  const list = Array.isArray(report.crashes) ? report.crashes : [];
  if (!report.probeAvailable) {
    box.innerHTML = '<div class="dd-empty">系统查询受限，无法读取事件日志。</div>';
    return;
  }
  if (!list.length) {
    box.innerHTML = '<div class="dd-empty">近 30 天没有记录到程序崩溃事件。</div>';
    return;
  }
  box.innerHTML = list.slice(0, 12).map((item) => {
    const tag = item.dllRelated === true
      ? '<span class="dd-chip dd-chip-warn">与 DLL 有关</span>'
      : item.dllRelated === false
        ? '<span class="dd-chip dd-chip-ok">与 DLL 无关</span>'
        : '<span class="dd-chip dd-chip-warn">未识别</span>';
    return `
      <article class="dd-crash">
        <div class="dd-crash-head">
          <span class="dd-crash-app">${esc(item.app)}</span>
          ${tag}
          <span class="dd-crash-count">${Number(item.count)} 次</span>
        </div>
        <div class="dd-crash-meta">
          异常代码 0x${esc(item.code)}${item.codeName ? `（${esc(item.codeName)}）` : ''}
          · 出错模块 ${esc(item.module || '未知')}
        </div>
        <div class="dd-crash-advice">${esc(item.advice)}</div>
      </article>
    `;
  }).join('');
}

function renderComponents(report) {
  const box = $('#dd-components');
  if (!Array.isArray(report.components) || !report.components.length) {
    box.innerHTML = '<div class="dd-empty">没有可显示的检查项。</div>';
    return;
  }
  box.innerHTML = report.components.map((item) => `
    <article class="dd-component">
      <div class="dd-component-head">
        <span class="dd-component-name">${esc(item.name)}</span>
        <span class="dd-chip dd-chip-${esc(item.status)}">${esc(STATUS_LABEL[item.status] || item.status)}</span>
      </div>
      <div class="dd-component-category">${esc(item.category)}</div>
      <div class="dd-component-detail">${esc(item.detail)}</div>
      <div class="dd-component-note">${esc(item.note)}</div>
    </article>
  `).join('');
}

function renderRepairs(report) {
  const repairs = report.repairs || {};
  const order = [
    ['dismScan', 'STEP 01', '先检查组件存储健康状态。'],
    ['dismRestore', 'STEP 02', '若组件存储损坏，先用官方 DISM 还原修复源。'],
    ['sfc', 'STEP 03', '最后运行 SFC，让系统用正确副本修复受保护文件。']
  ];
  $('#dd-repairs').innerHTML = order.map(([action, step, hint]) => {
    const def = repairs[action] || {};
    return `
      <article class="dd-repair">
        <div class="dd-repair-step">${esc(step)}</div>
        <h3>${esc(def.label || action)}</h3>
        <p>${esc(hint)} ${esc(def.note || '')}</p>
        <button class="dd-btn dd-btn-danger" type="button" data-repair="${esc(action)}">运行此步骤</button>
      </article>
    `;
  }).join('');
  $$('[data-repair]').forEach((button) => button.addEventListener('click', () => openRepairConfirm(button.dataset.repair)));
}

function renderLinks(report) {
  const links = report.links || {};
  $$('.dd-link-btn').forEach((button) => {
    const entry = links[button.dataset.link];
    if (entry) button.title = `${entry.label}：${entry.note}`;
  });
}

function renderReport(report) {
  state.report = report;
  const verdict = VERDICT[report.summary.verdict] || VERDICT.attention;
  $('#dd-verdict-title').textContent = verdict.title;
  $('#dd-verdict-text').textContent = verdict.text;
  $('#dd-os').innerHTML = `
    <b>${esc(report.os.platform)} · ${esc(report.os.arch)}</b><br />
    Windows Release ${esc(report.os.release)}<br />
    系统目录 ${esc(report.os.systemRoot)}<br />
    体检时间 ${esc(new Date(report.generatedAt).toLocaleString('zh-CN', { hour12: false }))}
  `;
  $('#dd-scan-time').textContent = `扫描于 ${new Date(report.generatedAt).toLocaleString('zh-CN', { hour12: false })}`;
  $('#dd-safety-list').innerHTML = (report.safety || []).map((item) => `<li>${esc(item)}</li>`).join('');
  renderStats(report);
  renderFindings(report);
  renderRuntimes(report);
  renderCrashes(report);
  renderComponents(report);
  renderRepairs(report);
  renderLinks(report);
  log(`体检完成：通过 ${report.summary.ok}，可选缺失 ${report.summary.warn}，核心异常 ${report.summary.danger}，需要关注的问题 ${report.summary.findings} 个。`);
}

async function scan() {
  setBusy(true);
  try {
    log('开始体检：检查系统文件、读取注册表真实运行库版本、分析事件日志崩溃记录。');
    renderReport(await call('scan'));
    toast('体检完成');
  } catch (err) {
    log(`体检失败：${err.message}`);
    toast(err.message, true);
  } finally {
    setBusy(false);
  }
}

function showAnalysis(data) {
  const box = $('#dd-analysis');
  if (!data.ok) {
    box.innerHTML = `<h3>无法分析</h3><p>${esc(data.reason)}</p>`;
    box.classList.remove('dd-hidden');
    return;
  }
  const local = data.local || { found: [] };
  const localText = local.found && local.found.length
    ? `本机已存在：${local.found.join(' / ')}`
    : '本机系统目录中未找到这个文件';
  const buttons = (data.installers || []).map((key) =>
    `<button class="dd-btn dd-btn-primary dd-btn-inline" type="button" data-install="${esc(key)}">一键安装对应运行库</button>`
  ).join('');
  box.innerHTML = `
    <h3>分析结果：${esc(data.name)}</h3>
    <div class="dd-analysis-grid">
      <div class="dd-analysis-item"><span>可能归属</span><b>${esc(data.family)}</b></div>
      <div class="dd-analysis-item"><span>识别置信度</span><b>${esc(data.confidence)}</b></div>
      <div class="dd-analysis-item"><span>建议动作</span><b>${esc(data.action)}</b></div>
    </div>
    <p>${esc(localText)}</p>
    <p>${esc(data.advice)}</p>
    <div class="dd-finding-actions">${buttons}</div>
  `;
  box.classList.remove('dd-hidden');
  $$('[data-install]', box).forEach((button) => button.addEventListener('click', () => openInstallConfirm(button.dataset.install)));
  log(`分析 ${data.name}：${data.family}，建议 ${data.action}。`);
}

async function analyze() {
  const name = $('#dd-dll-name').value.trim();
  if (!name) { toast('请先输入报错 DLL 文件名', true); return; }
  setBusy(true);
  try {
    showAnalysis(await call('analyze', { name }));
  } catch (err) {
    toast(err.message, true);
  } finally {
    setBusy(false);
  }
}

async function openOfficial(key) {
  setBusy(true);
  try {
    const result = await call('openOfficial', { key });
    log(`已打开官方入口：${result.label}`);
    toast('已在默认浏览器打开官方页面');
  } catch (err) {
    log(`打开官方入口失败：${err.message}`);
    toast(err.message, true);
  } finally {
    setBusy(false);
  }
}

function showExe(data) {
  const panel = $('#dd-exe-panel');
  const box = $('#dd-exe');
  state.exe = data;
  if (!data || data.canceled) { panel.classList.add('dd-hidden'); return; }
  const missing = data.missing || [];
  const head = `
    <div class="dd-exe-head">
      <b>${esc(data.fileName)}</b>
      <span class="dd-muted">${esc(data.archLabel)} · 共 ${Number(data.total)} 个依赖 DLL</span>
    </div>
  `;
  if (!missing.length) {
    box.innerHTML = `${head}<div class="dd-exe-ok">这个程序依赖的 ${Number(data.total)} 个 DLL 在本机全部齐全，不是缺少 DLL 导致的打不开。建议排查该软件自身配置、权限或显卡驱动。</div>`;
  } else {
    const rows = missing.map((item) => {
      const buttons = (item.installers || []).map((key) =>
        `<button class="dd-btn dd-btn-primary dd-btn-inline" type="button" data-install="${esc(key)}">安装对应运行库</button>`
      ).join('');
      return `
        <article class="dd-finding dd-finding-warning">
          <div class="dd-finding-head">
            <span class="dd-chip dd-chip-warn">缺失</span>
            <h3>${esc(item.name)}</h3>
          </div>
          <p>归属：${esc(item.family)}（置信度 ${esc(item.confidence)}）· 需要 ${Number(item.functionCount)} 个函数 · 建议：${esc(item.action)}</p>
          <div class="dd-finding-actions">${buttons}</div>
        </article>
      `;
    }).join('');
    box.innerHTML = `${head}<div class="dd-exe-missing">缺少 ${missing.length} 个依赖 DLL，这就是它打不开的原因：</div>${rows}`;
  }
  panel.classList.remove('dd-hidden');
  $$('[data-install]', box).forEach((button) => button.addEventListener('click', () => openInstallConfirm(button.dataset.install)));
  panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

async function inspect() {
  setBusy(true);
  try {
    log('正在解析所选程序的导入表，检查其依赖的 DLL 是否齐全…');
    const data = await call('inspectExe', {});
    if (data && data.canceled) { log('已取消选择。'); return; }
    showExe(data);
    log(`依赖检查完成：${data.fileName}（${data.archLabel}），共 ${data.total} 个依赖，缺失 ${data.missingCount} 个。`);
    toast(data.missingCount ? `发现 ${data.missingCount} 个缺失依赖` : '依赖齐全');
  } catch (err) {
    log(`依赖检查失败：${err.message}`);
    toast(err.message, true);
  } finally {
    setBusy(false);
  }
}

function installerDef(key) {
  return state.report && state.report.installers ? state.report.installers[key] : null;
}

function repairDef(action) {
  return state.report && state.report.repairs ? state.report.repairs[action] : null;
}

function openRepairConfirm(action) {
  const def = repairDef(action);
  if (!def) { toast('修复信息未就绪，请重新体检', true); return; }
  state.pending = { kind: 'repair', key: action };
  $('#dd-confirm-title').textContent = '确认运行系统修复';
  $('#dd-confirm-desc').textContent = `${def.label}。${def.note || ''} 操作会弹出 Windows UAC；请保存工作，过程中不要强制关机。`;
  $('#dd-confirm-command').textContent = `C:\\Windows\\System32\\${def.file} ${(def.args || []).join(' ')}`;
  $('#dd-confirm-ack-text').textContent = '我已保存工作，理解该操作会调用 Windows 官方工具并弹出 UAC 授权。';
  $('#dd-confirm-phrase-hint').textContent = '确认修复';
  $('#dd-confirm-phrase').placeholder = '确认修复';
  $('#dd-confirm-ok').textContent = '开始修复';
  $('#dd-confirm-ack').checked = false;
  $('#dd-confirm-phrase').value = '';
  $('#dd-confirm').classList.remove('dd-hidden');
  syncConfirm();
  $('#dd-confirm-phrase').focus();
}

function openInstallConfirm(key) {
  const def = installerDef(key);
  if (!def) { toast('安装包信息未就绪，请重新体检', true); return; }
  state.pending = { kind: 'install', key };
  $('#dd-confirm-title').textContent = '确认安装官方运行库';
  $('#dd-confirm-desc').textContent = `${def.label}。${def.note || ''} 将从微软官方地址下载（约 ${def.approxMB} MB），下载后强制校验数字签名必须由微软签发，通过后才会弹出 UAC 执行安装。`;
  $('#dd-confirm-command').textContent = `${def.url}\n→ ${def.file} ${(def.steps[0].args || []).join(' ')}`;
  $('#dd-confirm-ack-text').textContent = '我已保存工作，理解该操作会联网下载微软官方安装包并弹出 UAC 授权。';
  $('#dd-confirm-phrase-hint').textContent = '确认安装';
  $('#dd-confirm-phrase').placeholder = '确认安装';
  $('#dd-confirm-ok').textContent = '下载并安装';
  $('#dd-confirm-ack').checked = false;
  $('#dd-confirm-phrase').value = '';
  $('#dd-confirm').classList.remove('dd-hidden');
  syncConfirm();
  $('#dd-confirm-phrase').focus();
}

function closeConfirm() {
  state.pending = null;
  $('#dd-confirm').classList.add('dd-hidden');
}

async function confirmAction() {
  if (!state.pending || state.busy) return;
  const pending = state.pending;
  if (!$('#dd-confirm-ack').checked || $('#dd-confirm-phrase').value.trim() !== phraseFor()) {
    toast('请完成二次确认', true);
    return;
  }
  closeConfirm();
  setBusy(true);
  try {
    if (pending.kind === 'install') {
      log(`开始安装 ${installerDef(pending.key)?.label || pending.key}：正在从微软官方地址下载并校验数字签名…`);
      const result = await call('installRuntime', { key: pending.key, ack: true, confirm: '确认安装' });
      log(`${result.label}：${result.message}（签名签发者：${result.signature && result.signature.subject || '未知'}）`);
      toast(result.message, !result.success && !result.canceled);
      if (result.success) {
        log('安装结束，正在重新体检以确认结果…');
        renderReport(await call('scan'));
      }
    } else {
      log(`启动 ${repairDef(pending.key)?.label || pending.key}：等待 UAC 授权。`);
      const result = await call(pending.key, { ack: true, confirm: '确认修复' });
      if (result.canceled) log('你取消了 UAC 授权，未执行修复。');
      else log(`${result.label} 完成，退出码 ${result.exitCode}。\n${result.output || result.stdout || '(无标准输出)'}${result.errors ? `\n错误输出：\n${result.errors}` : ''}`);
      toast(result.canceled ? '已取消 UAC 授权' : result.success ? '系统修复已完成' : '修复结束，请查看日志中的退出码', !result.success && !result.canceled);
    }
  } catch (err) {
    log(`操作失败：${err.message}`);
    toast(err.message, true);
  } finally {
    setBusy(false);
  }
}

function buildReportText() {
  const r = state.report;
  const lines = [
    'Buddy DLL 医生诊断报告',
    `生成时间：${new Date().toLocaleString('zh-CN', { hour12: false })}`,
    `版本：${VERSION}`,
    ''
  ];
  if (r) {
    lines.push('== 系统 ==', `${r.os.platform} ${r.os.release} ${r.os.arch}`, r.os.systemRoot, '');
    lines.push('== 摘要 ==', `通过 ${r.summary.ok} / 可选缺失 ${r.summary.warn} / 核心异常 ${r.summary.danger} / 需关注问题 ${r.summary.findings}`, '');
    lines.push('== 发现的问题 ==');
    if (r.findings.length) {
      for (const f of r.findings) lines.push(`[${SEVERITY_LABEL[f.severity] || f.severity}] ${f.title}\n    ${f.detail}\n    建议：${f.fix ? f.fix.label : '无'}`);
    } else {
      lines.push('（无）');
    }
    lines.push('', '== 运行库实况 ==');
    for (const vc of r.runtimes.vc || []) lines.push(`VC++ ${vc.arch.toUpperCase()}: ${vc.version}`);
    lines.push(r.runtimes.net4 ? `.NET Framework: ${r.runtimes.net4.semantic || r.runtimes.net4.version} (Release ${r.runtimes.net4.release})` : '.NET Framework: 未检测到');
    if (r.runtimes.directx) lines.push(`DirectX 9.0c 组件版本: ${r.runtimes.directx}`);
    lines.push('', '== 程序崩溃记录（近 30 天） ==');
    if (r.crashes.length) {
      for (const c of r.crashes) lines.push(`${c.app} x${c.count} | 0x${c.code} ${c.codeName} | 模块 ${c.module || '未知'} | ${c.dllRelated === true ? '与 DLL 有关' : c.dllRelated === false ? '与 DLL 无关' : '未识别'}`);
    } else {
      lines.push('（无）');
    }
    lines.push('', '== 组件 ==');
    for (const item of r.components) {
      lines.push(`[${STATUS_LABEL[item.status] || item.status}] ${item.name} | ${item.category} | ${item.detail}`);
    }
    lines.push('', '== 安全原则 ==');
    for (const item of r.safety) lines.push(`- ${item}`);
  }
  if (state.exe && !state.exe.canceled) {
    lines.push('', '== 程序依赖检查 ==', `${state.exe.fileName} (${state.exe.archLabel})`, `依赖 ${state.exe.total} 个，缺失 ${state.exe.missingCount} 个`);
    for (const m of state.exe.missing || []) lines.push(`  缺失 ${m.name} -> ${m.family}，建议 ${m.action}`);
  }
  lines.push('', '== 操作日志 ==', ...state.logs);
  return lines.join('\n');
}

async function exportReport() {
  setBusy(true);
  try {
    const result = await call('exportReport', { content: buildReportText() });
    if (!result.canceled) {
      log(`报告已导出：${result.path}`);
      toast('诊断报告已导出');
    }
  } catch (err) {
    log(`导出报告失败：${err.message}`);
    toast(err.message, true);
  } finally {
    setBusy(false);
  }
}

function bind() {
  $('#dd-rescan').addEventListener('click', scan);
  $('#dd-inspect').addEventListener('click', inspect);
  $('#dd-export').addEventListener('click', exportReport);
  $('#dd-analyze').addEventListener('click', analyze);
  $('#dd-dll-name').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') analyze();
  });
  $('#dd-exe-clear').addEventListener('click', () => {
    state.exe = null;
    $('#dd-exe-panel').classList.add('dd-hidden');
    $('#dd-exe').innerHTML = '';
  });
  $$('.dd-link-btn').forEach((button) => button.addEventListener('click', () => openOfficial(button.dataset.link)));
  $('#dd-clear-log').addEventListener('click', () => {
    state.logs = [];
    $('#dd-log').textContent = '日志已清空。';
  });
  $('#dd-confirm-ack').addEventListener('change', syncConfirm);
  $('#dd-confirm-phrase').addEventListener('input', syncConfirm);
  $('#dd-confirm-cancel').addEventListener('click', closeConfirm);
  $('#dd-confirm-ok').addEventListener('click', confirmAction);
  $('#dd-confirm').addEventListener('click', (event) => {
    if (event.target === $('#dd-confirm')) closeConfirm();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && state.pending) closeConfirm();
  });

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

function init() {
  bind();
  log('DLL 医生已启动。诊断只读；安装与修复都会先让你确认。');
  scan();
}

window.__buddyDllDoctor = {
  version: VERSION,
  state: () => ({
    busy: state.busy,
    logs: state.logs.length,
    hasReport: Boolean(state.report),
    findings: state.report ? state.report.findings.length : 0,
    pending: state.pending
  }),
  scan,
  analyze: (name) => { $('#dd-dll-name').value = name; return analyze(); },
  inspect,
  openRepairConfirm,
  openInstallConfirm,
  exportReport
};

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();
