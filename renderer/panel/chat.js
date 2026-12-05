/**
 * 聊天视图：消息气泡、历史滚动、降级轻提示、文件结果卡片，
 * 以及本轮新增的两条链路：
 *   1. 文档交付——拖入或选中文件后，改稿产出「改动预览」，用户确认才另存副本；
 *   2. 需求生成——把口述想法拆成条目清单，可逐条转待办、一键存成 Markdown。
 *
 * 隐私：文件正文只在用户主动点「发送」时才随改稿请求外发；
 * 文件路径只做本地展示与本地打开，绝不进入模型请求或联网搜索。
 */

import { $, STRINGS, escapeHtml, formatTime, unwrap, DEFAULT_PET_NAME, chatWelcome, chatDropHint } from '../shared/ui.js';

/** 文件类型 → 芯片上的短标签。 */
const KIND_LABEL = Object.freeze({ text: 'TXT', docx: 'DOCX', xlsx: 'XLSX', pdf: 'PDF' });

/**
 * 初始化聊天视图。
 * @param {Element} root 视图根节点（#view-chat）
 * @returns {{activate: function}} 视图控制器
 */
export function initChat(root) {
  const list = $('#chat-messages', root);
  const form = $('#chat-form', root);
  const input = $('#chat-input', root);
  const sendButton = $('#chat-send', root);
  const modeTag = $('#chat-mode', root);
  const searchTag = $('#chat-search-tag', root);
  const intentTag = $('#chat-intent-tag', root);
  const netTag = $('#chat-net-tag', root);
  const attachBtn = $('#chat-attach-btn', root);
  const reqBtn = $('#chat-req-btn', root);
  const attachBar = $('#chat-attach-bar', root);
  const attachKind = $('#chat-attach-kind', root);
  const attachName = $('#chat-attach-name', root);
  const attachMetaText = $('#chat-attach-meta', root);
  const attachNote = $('#chat-attach-note', root);
  const attachRemove = $('#chat-attach-remove', root);
  const dropHint = $('#chat-drop-hint', root);

  const DEFAULT_PLACEHOLDER = input ? input.placeholder : '';
  let initialized = false;
  /** U12（P2）：是否显示回答策略标签，由设置页开关持久化。 */
  let showIntentTag = true;
  /** 当前形象自称（★决策 C：只接收 panel.js 传入的字符串，本模块不再解析）。 */
  let currentPetName = DEFAULT_PET_NAME;
  /** 欢迎语气泡所在行，换肤时改写其文本，不新增气泡。 */
  let welcomeRow = null;
  /** 当前附着的文档；null 表示普通对话。 */
  let attachment = null;

  /** 滚动到底部。 */
  function scrollToBottom() {
    requestAnimationFrame(() => {
      list.scrollTop = list.scrollHeight;
    });
  }

  /**
   * 追加一条气泡消息。
   * @param {'user'|'buddy'} role 角色
   * @param {string} text 文本
   */
  function appendMessage(role, text) {
    const row = document.createElement('div');
    row.className = `msg-row ${role === 'user' ? 'is-user' : 'is-buddy'}`;
    const bubble = document.createElement('div');
    bubble.className = 'msg-bubble';
    bubble.textContent = String(text || '');
    row.append(bubble);
    list.append(row);
    scrollToBottom();
    return row;
  }

  /**
   * 显示等待气泡，返回移除函数。
   * @param {string} [label] 等待文案
   * @returns {function(): void} 移除等待气泡
   */
  function showPending(label) {
    const row = document.createElement('div');
    row.className = 'msg-row is-buddy is-pending';
    const bubble = document.createElement('div');
    bubble.className = 'msg-bubble msg-typing';
    bubble.innerHTML = '<span class="typing-dot"></span><span class="typing-dot"></span><span class="typing-dot"></span>'
      + `<span class="typing-text">${escapeHtml(label || '正在查资料…')}</span>`;
    row.append(bubble);
    list.append(row);
    scrollToBottom();
    return () => row.remove();
  }

  /**
   * 追加降级轻提示。
   * @param {string} text 提示文本
   */
  function appendHint(text) {
    const hint = document.createElement('div');
    hint.className = 'msg-hint';
    hint.textContent = text;
    list.append(hint);
    scrollToBottom();
  }

  /**
   * 追加"已联网搜索"标签（区别于降级提示，不干扰阅读）。
   * @param {number} count 来源数量
   */
  function appendSearchBadge(count) {
    const badge = document.createElement('div');
    badge.className = 'msg-search-badge';
    badge.textContent = count > 0 ? `已联网搜索 · ${count} 个来源` : '已联网搜索';
    list.append(badge);
    scrollToBottom();
  }

  /**
   * 仅允许 http/https 来源链接，避免搜索结果注入伪协议。
   * @param {unknown} value 原始 URL
   * @returns {string} 安全 URL 或空串
   */
  function safeHttpUrl(value) {
    const url = String(value === null || value === undefined ? '' : value).trim();
    return /^https?:\/\//i.test(url) ? url : '';
  }

  /**
   * 追加搜索来源链接（1–3 个小字链接）。
   * @param {object[]} sources SearchSource 列表
   */
  function appendSources(sources) {
    if (!Array.isArray(sources) || sources.length === 0) return;
    const links = sources
      .slice(0, 3)
      .map((source) => {
        const url = safeHttpUrl(source && source.url);
        if (!url) return '';
        const label = escapeHtml(source && source.title ? source.title : url);
        return `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
      })
      .filter(Boolean)
      .join('');
    if (!links) return;
    const box = document.createElement('div');
    box.className = 'source-links';
    box.innerHTML = `<span class="source-label">${STRINGS.CHAT_SOURCES}：</span>${links}`;
    list.append(box);
    scrollToBottom();
  }

  /**
   * 追加文件结果卡片列表。
   * @param {object[]} files FileHit 列表
   */
  function appendFiles(files) {
    if (!Array.isArray(files) || files.length === 0) {
      appendMessage('buddy', STRINGS.FILES_EMPTY);
      return;
    }
    const container = document.createElement('div');
    container.className = 'file-results';
    container.innerHTML = files.map((file) => `
      <article class="file-card">
        <div class="file-name">${escapeHtml(file.name)}</div>
        <div class="file-meta">${escapeHtml(file.path)}<br />修改时间：${escapeHtml(formatTime(file.mtime))}</div>
        <div class="file-actions">
          <button type="button" data-action="open" data-path="${escapeHtml(file.path)}">${STRINGS.FILE_OPEN}</button>
          <button type="button" data-action="reveal" data-path="${escapeHtml(file.path)}">${STRINGS.FILE_REVEAL}</button>
        </div>
      </article>
    `).join('');
    list.append(container);
    scrollToBottom();
  }

  /** 切换忙碌态（输入框与操作按钮一起锁，避免重复提交）。 */
  function setBusy(busy) {
    sendButton.disabled = busy;
    input.disabled = busy;
    if (attachBtn) attachBtn.disabled = busy;
    if (reqBtn) reqBtn.disabled = busy;
  }

  /**
   * 展示附件芯片。
   * @param {object|null} doc 文档元信息
   */
  function setAttachment(doc) {
    if (!doc) return;
    attachment = doc;
    attachBar?.classList.remove('is-hidden');
    if (attachName) attachName.textContent = doc.name || '';
    if (attachKind) attachKind.textContent = KIND_LABEL[doc.kind] || 'FILE';

    const parts = [];
    if (doc.size) parts.push(`${Math.max(1, Math.round(doc.size / 1024))} KB`);
    if (doc.kind === 'xlsx' && doc.rowCount) parts.push(`${doc.rowCount} 行 × ${doc.colCount} 列`);
    if (doc.kind === 'pdf') parts.push('只读');
    if (doc.truncated) parts.push('已截取前段');
    if (attachMetaText) attachMetaText.textContent = parts.join(' · ');

    if (attachNote) {
      attachNote.textContent = doc.hint
        || (doc.editable
          ? '说一句怎么改（例如「把第三章写简洁点」），改完先给你看改动，确认后才另存副本。'
          : '这份文件只能读，可以问我里面写了什么。');
    }
    if (input) {
      input.placeholder = doc.editable
        ? '说说想怎么改，或直接问关于这份文件的问题…'
        : '可以问我这份文件里写了什么…';
      input.focus();
    }
  }

  /** 移除附件，恢复普通对话。 */
  function clearAttachment() {
    attachment = null;
    attachBar?.classList.add('is-hidden');
    if (attachNote) attachNote.textContent = '';
    if (input) input.placeholder = DEFAULT_PLACEHOLDER;
  }

  /**
   * 按路径载入附件（拖放与按钮共用）。
   * @param {string} filePath 绝对路径
   * @returns {Promise<void>} 完成
   */
  async function attachFromPath(filePath) {
    if (!filePath) {
      appendHint('没有拿到文件路径，请改用「＋ 添加文件」按钮选择。');
      return;
    }
    const result = await unwrap(window.buddyAPI.docOpen(filePath));
    if (!result.ok) {
      appendHint(`打不开这个文件：${result.error.message}`);
      return;
    }
    setAttachment(result.data);
  }

  /**
   * 渲染改稿方案卡片：先看改动，再决定是否落盘。
   * @param {object} data { doc, after, changes, stat, blocks }
   */
  function appendReviseCard(data) {
    const doc = data.doc || {};
    const changes = Array.isArray(data.changes) ? data.changes : [];
    const blocks = Array.isArray(data.blocks) ? data.blocks : [];
    const stat = data.stat || {};

    const row = document.createElement('div');
    row.className = 'msg-row is-buddy';
    const card = document.createElement('div');
    card.className = 'doc-card';

    const changeList = changes.length
      ? `<ul class="doc-changes">${changes.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ul>`
      : '<p class="doc-changes-empty">模型没有逐条说明改动，请以右侧对比为准。</p>';

    const blockHtml = blocks.slice(0, 8).map((block) => `
      <div class="diff-block">
        ${(block.removed || []).map((line) => `<div class="diff-line is-del">- ${escapeHtml(line || '（空行）')}</div>`).join('')}
        ${(block.added || []).map((line) => `<div class="diff-line is-add">+ ${escapeHtml(line || '（空行）')}</div>`).join('')}
      </div>
    `).join('');

    card.innerHTML = `
      <div class="doc-card-head">
        <span class="doc-card-title">${escapeHtml(doc.name || '文档')} 的修改方案</span>
        <span class="doc-card-stat">+${Number(stat.added) || 0} / −${Number(stat.removed) || 0} 行</span>
      </div>
      <div class="doc-card-sub">改了这些地方</div>
      ${changeList}
      <div class="doc-card-sub">内容对比</div>
      <div class="diff-view">${blockHtml || '<div class="diff-empty">内容没有变化</div>'}</div>
      <div class="doc-card-actions">
        <button type="button" class="primary-btn" data-doc-action="save">另存为副本</button>
        <button type="button" class="ghost-btn" data-doc-action="discard">放弃</button>
        <span class="doc-card-hint">原文件不会被改动，副本名为「原名-修改版」</span>
      </div>
    `;
    row.append(card);
    list.append(row);
    scrollToBottom();

    const actions = card.querySelector('.doc-card-actions');
    const saveBtn = card.querySelector('[data-doc-action="save"]');
    const discardBtn = card.querySelector('[data-doc-action="discard"]');

    saveBtn.addEventListener('click', async () => {
      saveBtn.disabled = true;
      discardBtn.disabled = true;
      const result = await unwrap(window.buddyAPI.docApply(doc.path, data.after));
      if (!result.ok) {
        saveBtn.disabled = false;
        discardBtn.disabled = false;
        appendHint(`保存失败：${result.error.message}`);
        return;
      }
      const saved = result.data || {};
      actions.innerHTML = `
        <span class="doc-saved">已保存：${escapeHtml(saved.name || '副本')}</span>
        <button type="button" class="ghost-btn" data-doc-action="open">打开</button>
        <button type="button" class="ghost-btn" data-doc-action="reveal">所在文件夹</button>
      `;
      actions.querySelector('[data-doc-action="open"]')
        .addEventListener('click', () => window.buddyAPI.fileOpen(saved.path, false));
      actions.querySelector('[data-doc-action="reveal"]')
        .addEventListener('click', () => window.buddyAPI.fileOpen(saved.path, true));
    });

    discardBtn.addEventListener('click', () => {
      actions.innerHTML = '<span class="doc-discarded">已放弃，原文件未改动</span>';
    });
  }

  /**
   * 渲染需求草案卡片：条目可逐条转待办，整篇可存成 Markdown。
   * @param {object} data { title, summary, items, document }
   */
  function appendRequirementCard(data) {
    const items = Array.isArray(data.items) ? data.items : [];
    const row = document.createElement('div');
    row.className = 'msg-row is-buddy';
    const card = document.createElement('div');
    card.className = 'doc-card req-card';

    card.innerHTML = `
      <div class="doc-card-head">
        <span class="doc-card-title">${escapeHtml(data.title || '需求草案')}</span>
        <span class="doc-card-stat">${items.length} 条需求</span>
      </div>
      ${data.summary ? `<p class="req-summary">${escapeHtml(data.summary)}</p>` : ''}
      <div class="doc-card-sub">需求清单</div>
      <ul class="req-items">
        ${items.map((item) => `
          <li class="req-item">
            <span class="req-priority pri-${escapeHtml(String(item.priority || 'P1').toLowerCase())}">${escapeHtml(item.priority || 'P1')}</span>
            <div class="req-body">
              <div class="req-title">${escapeHtml(item.id || '')} ${escapeHtml(item.title || '')}</div>
              ${item.detail ? `<div class="req-detail">${escapeHtml(item.detail)}</div>` : ''}
            </div>
            <button type="button" class="ghost-btn req-todo" data-title="${escapeHtml(item.title || '')}">转待办</button>
          </li>
        `).join('')}
      </ul>
      <details class="req-doc">
        <summary>查看完整需求文档</summary>
        <pre class="req-doc-body">${escapeHtml(data.document || '')}</pre>
      </details>
      <div class="doc-card-actions">
        <button type="button" class="primary-btn" data-req-action="export">保存为 Markdown</button>
        <span class="doc-card-hint">存到「文档 / Buddy需求」</span>
      </div>
    `;
    row.append(card);
    list.append(row);
    scrollToBottom();

    card.querySelectorAll('.req-todo').forEach((button) => {
      button.addEventListener('click', async () => {
        button.disabled = true;
        const result = await unwrap(window.buddyAPI.todoAdd(button.dataset.title || '', null));
        if (result.ok) {
          button.textContent = '已加入';
        } else {
          button.disabled = false;
          appendHint(`加入待办失败：${result.error.message}`);
        }
      });
    });

    const exportBtn = card.querySelector('[data-req-action="export"]');
    exportBtn.addEventListener('click', async () => {
      exportBtn.disabled = true;
      const result = await unwrap(window.buddyAPI.reqExport(data.title || '需求草案', data.document || ''));
      if (!result.ok) {
        exportBtn.disabled = false;
        appendHint(`保存失败：${result.error.message}`);
        return;
      }
      const saved = result.data || {};
      const actions = card.querySelector('.doc-card-actions');
      actions.innerHTML = `
        <span class="doc-saved">已保存：${escapeHtml(saved.name || '需求文档')}</span>
        <button type="button" class="ghost-btn" data-req-action="open">打开</button>
        <button type="button" class="ghost-btn" data-req-action="reveal">所在文件夹</button>
      `;
      actions.querySelector('[data-req-action="open"]')
        .addEventListener('click', () => window.buddyAPI.fileOpen(saved.path, false));
      actions.querySelector('[data-req-action="reveal"]')
        .addEventListener('click', () => window.buddyAPI.fileOpen(saved.path, true));
    });
  }

  list.addEventListener('click', async (event) => {
    const button = event.target.closest('button[data-action]');
    if (!button) return;
    const path = button.dataset.path || '';
    const reveal = button.dataset.action === 'reveal';
    const result = await unwrap(window.buddyAPI.fileOpen(path, reveal));
    if (!result.ok) appendHint(`打开失败：${result.error.message}`);
  });

  // ── 添加文件 / 移除文件 ──
  attachBtn?.addEventListener('click', async () => {
    const result = await unwrap(window.buddyAPI.docPick());
    if (!result.ok) {
      appendHint(`选择文件失败：${result.error.message}`);
      return;
    }
    if (result.data) setAttachment(result.data);
  });

  attachRemove?.addEventListener('click', clearAttachment);

  // ── 拖放交付：面板内直接拖文件进来 ──
  root.addEventListener('dragover', (event) => {
    event.preventDefault();
    event.stopPropagation();
    dropHint?.classList.remove('is-hidden');
  });
  root.addEventListener('dragleave', (event) => {
    // 只有真正离开视图时才收起提示，避免掠过子元素导致闪烁。
    if (event.target === root) dropHint?.classList.add('is-hidden');
  });
  root.addEventListener('drop', async (event) => {
    event.preventDefault();
    event.stopPropagation();
    dropHint?.classList.add('is-hidden');
    const file = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
    if (!file) return;
    await attachFromPath(file.path);
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const text = input.value.trim();
    if (!text) return;

    appendMessage('user', text);
    input.value = '';
    setBusy(true);

    if (attachment) {
      const removePending = showPending(attachment.editable ? '正在按你的要求改…' : '正在读这份文件…');
      const result = await unwrap(window.buddyAPI.docRevise(attachment.path, text));
      removePending();
      setBusy(false);
      input.focus();

      if (!result.ok) {
        appendMessage('buddy', `没能处理这个文件：${result.error.message}`);
        return;
      }
      const data = result.data || {};
      if (data.mode === 'revise') appendReviseCard(data);
      else appendMessage('buddy', data.reply || STRINGS.FAILED);
      return;
    }

    const removePending = showPending();
    const result = await unwrap(window.buddyAPI.chatSend(text));

    removePending();
    setBusy(false);
    input.focus();

    if (!result.ok) {
      appendMessage('buddy', `抱歉，出错了：${result.error.message}`);
      return;
    }
    const turn = result.data || {};
    // U12：只消费主进程返回的 intent 字符串，不改变 setPetName 纯渲染契约。
    if (intentTag) {
      const label = STRINGS.CHAT_INTENT_LABEL[turn.intent];
      if (showIntentTag && typeof label === 'string') {
        intentTag.textContent = `${STRINGS.CHAT_INTENT_TAG} · ${label}`;
        intentTag.classList.remove('is-hidden');
      } else {
        intentTag.classList.add('is-hidden');
      }
    }
    appendMessage('buddy', turn.reply || STRINGS.FAILED);
    if (turn.kind === 'files') appendFiles(turn.files);
    if (turn.digest && turn.digest.sources) {
      appendSources(turn.digest.sources);
      appendSearchBadge(turn.digest.sources.length);
    }
    // 有搜索结果时不再提示"AI 不可用"——用户已经拿到有用信息，不该被降级文案干扰。
    // 离线有专属提示，不再叠加 AI 降级文案。
    if (turn.offline) {
      setNetTag({ online: false });
      appendHint(STRINGS.NET_OFFLINE_HINT);
    } else if (turn.notice) {
      appendHint(turn.notice);
    } else if (turn.fallbackReason && turn.fallbackReason !== 'offline' && !turn.digest) {
      appendHint(STRINGS.CHAT_FALLBACK_HINT);
    }
  });

  // ── 整理成需求 ──
  reqBtn?.addEventListener('click', async () => {
    const idea = input.value.trim();
    if (!idea) {
      appendHint('先在输入框写一句你想要什么，例如「做个记账小程序，能分类统计」。');
      input.focus();
      return;
    }
    appendMessage('user', idea);
    input.value = '';
    setBusy(true);
    const removePending = showPending('正在整理成需求…');
    const result = await unwrap(window.buddyAPI.reqDraft(idea));
    removePending();
    setBusy(false);
    input.focus();

    if (!result.ok) {
      appendMessage('buddy', `没能生成需求：${result.error.message}`);
      return;
    }
    appendRequirementCard(result.data || {});
  });

  /**
   * 更新联网状态徽标（网络能力增量）。
   * @param {{online: boolean|null}} [data] 主进程下发的网络状态
   */
  function setNetTag(data) {
    if (!netTag) return;
    const online = data && typeof data === 'object' ? data.online : null;
    if (online === null || online === undefined) {
      netTag.textContent = STRINGS.NET_CHECKING;
      netTag.classList.remove('is-offline');
      return;
    }
    netTag.textContent = online ? STRINGS.NET_ONLINE : STRINGS.NET_OFFLINE;
    netTag.classList.toggle('is-offline', online === false);
  }

  /**
   * 接收来自桌宠窗的文件（用户把文件拖到 Buddy 身上）。
   *
   * 同一份文件会通过两条路到达（事件推送 + 激活时取暂存），必须去重，
   * 否则会出现两条「收到文件」提示。
   *
   * @param {object} doc 文档元信息
   */
  function receiveSharedDoc(doc) {
    if (!doc) return;
    if (attachment && attachment.path === doc.path) return;
    setAttachment(doc);
    appendHint(`收到文件「${doc.name}」，说一句要怎么处理它吧。`);
  }

  /**
   * 更新当前自称：欢迎语与拖放提示就地改写，不新增气泡，保持会话连续。
   * @param {string} name 当前形象显示名
   */
  function setPetName(name) {
    const safeName = typeof name === 'string' && name.trim() ? name.trim() : DEFAULT_PET_NAME;
    if (safeName === currentPetName) return;
    currentPetName = safeName;
    if (welcomeRow) {
      const bubbleNode = welcomeRow.querySelector('.msg-bubble');
      if (bubbleNode) bubbleNode.textContent = chatWelcome(currentPetName);
    }
    if (dropHint) dropHint.textContent = chatDropHint(currentPetName);
  }

  /** 激活聊天视图：首次进入显示欢迎语并同步对话模式与当前形象自称。 */
  function activate() {
    if (!initialized) {
      initialized = true;
      welcomeRow = appendMessage('buddy', chatWelcome(currentPetName));
      if (dropHint) dropHint.textContent = chatDropHint(currentPetName);
    }
    // 刚打开的面板可能错过推送，这里主动取一次暂存的文件。
    unwrap(window.buddyAPI.docTakePending()).then((result) => {
      if (result.ok && result.data) receiveSharedDoc(result.data);
    });
    unwrap(window.buddyAPI.getState()).then((result) => {
      if (result.ok && modeTag) {
        modeTag.textContent = result.data.hasKey ? STRINGS.CHAT_AI_MODE : STRINGS.CHAT_LOCAL_MODE;
      }
      // 名字不再由本模块解析：panel.js 的 nameReady 是唯一事实源，
      // setView() 在 activate() 之后会把同一个名字传进来。
      const general = result.ok && result.data && result.data.settings
        ? result.data.settings.general
        : null;
      showIntentTag = !general || general.showIntentTag !== false;
      if (intentTag && !showIntentTag) intentTag.classList.add('is-hidden');
      if (searchTag) {
        const searchCfg = result.ok && result.data && result.data.settings
          ? result.data.settings.search
          : null;
        searchTag.classList.toggle('is-hidden', !searchCfg || searchCfg.enabled === false);
      }
      // 网络能力增量：打开面板即刷新联网徽标，并订阅后续状态变化。
      setNetTag(result.ok && result.data ? result.data.net : null);
      if (typeof window.buddyAPI.netStatus === 'function') {
        unwrap(window.buddyAPI.netStatus()).then((netResult) => {
          if (netResult.ok) setNetTag(netResult.data);
        });
      }
    });
  }

  window.buddyAPI.onDocShared?.(receiveSharedDoc);
  window.buddyAPI.onNetChanged?.(setNetTag);

  return { activate, setPetName };
}
