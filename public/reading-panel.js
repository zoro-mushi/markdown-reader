const $ = selector => document.querySelector(selector);
const all = selector => [...document.querySelectorAll(selector)];
const labels = { remembered: '记住了', uncertain: '有点模糊', forgotten: '忘记了' };
const tabs = { type: '#type-button', bookmarks: '#bookmark-button', results: '#find-results-toggle', toc: '#toc-toggle', annotations: '#annotation-button', clozes: '#cloze-button' };
const isMistake = record => ['uncertain', 'forgotten'].includes(record.grade);

export function initReadingPanel({
  model, store, workspace, article, pane, tools, toast, confirmInApp, svgIcon, element, displayQuote,
  capturePosition, restorePosition, refreshSidebarWidths, updateProgress, closeFind, results,
  createAnnotationRecord, createClozeRecord, renderReadingDecorations, hideSelectionToolbar
}) {
  const body = document.body;
  const side = $('#outline');
  const container = $('#record-pane');
  const settings = $('#mark-settings');
  const leader = $('#note-link');
  const filter = $('#annotation-filter');
  const narrow = () => innerWidth <= 950;
  const tab = () => side.dataset.panel;
  const shown = () => narrow() ? body.classList.contains('toc-mobile') : !body.classList.contains('toc-hidden');
  const mode = () => !model.review.active ? 'browse' : model.review.free ? 'free' : 'order';
  let active = null, editor = null, category = 'all', frame;
  const hidden = new Set();

  function button(text, click, style = 'annotation-card-action') {
    const node = element('button', style, text);
    node.type = 'button';
    node.onclick = click;
    return node;
  }
  function save(kind, id, patch) {
    const records = model[kind];
    const index = records.findIndex(record => record.id === id);
    if (!model.current || model.loading) { toast('文档加载中，请稍后再试'); return false; }
    if (index < 0 && records.length >= 10000) { toast('当前文档记录已达上限'); return false; }
    try {
      store.change(kind, model.current.id, id, patch);
    } catch (error) {
      toast(error instanceof DOMException ? '浏览器拒绝写入，未保存更改，请检查存储权限及剩余空间' : error.message);
      return false;
    }
    if (!patch) records.splice(index, 1);
    else if (index < 0) records.push(patch);
    else Object.assign(records[index], patch);
    return true;
  }
  function markId(node) { return node.dataset.annotationId || node.dataset.clozeId; }
  function marks() { return [...article.querySelectorAll('.annotation-highlight,.cloze-gap,.cloze-answer')]; }
  function ordered(kind) {
    const order = new Map();
    for (const node of marks()) if (!order.has(markId(node))) order.set(markId(node), order.size);
    return [...model[kind]].sort((a, b) => (order.get(a.id) ?? Infinity) - (order.get(b.id) ?? Infinity));
  }
  function align() {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      leader.setAttribute('hidden', '');
      if (body.classList.contains('focus-reading') || narrow() || !active || !shown() || tab() !== 'annotations' || editor) return;
      const mark = article.querySelector('.annotation-highlight.is-linked:not(.mark-muted)');
      const card = $('#annotation-list .is-linked');
      if (!mark || !card) return;
      const line = mark.getClientRects()[0];
      const end = card.getBoundingClientRect();
      const bounds = pane.getBoundingClientRect(), list = container.getBoundingClientRect();
      if (!line || line.top < bounds.top || line.bottom > bounds.bottom || end.top + 24 < list.top || end.top + 24 > list.bottom) return;
      const x = Math.min(bounds.right - 16, article.getBoundingClientRect().right + 10);
      const y = line.top + line.height / 2;
      const mx = (x + end.left) / 2;
      const ey = end.top + 24;
      leader.querySelector('circle').setAttribute('cx', x);
      leader.querySelector('circle').setAttribute('cy', y);
      leader.querySelector('path').setAttribute('d', `M${x} ${y} C${mx} ${y},${mx} ${ey},${end.left} ${ey}`);
      leader.removeAttribute('hidden');
    });
  }
  function focusRecord(id, jump) {
    active = id;
    const nodes = marks();
    for (const node of nodes) node.classList.toggle('is-linked', markId(node) === id);
    for (const card of container.querySelectorAll('li[data-id]')) card.classList.toggle('is-linked', card.dataset.id === id);
    container.querySelector('.is-linked')?.scrollIntoView({ block: 'nearest' });
    if (jump) {
      const target = nodes.find(node => markId(node) === id);
      if (!target) toast('无法定位，请检查原文是否已更改');
      else target.scrollIntoView({ block: 'center', inline: 'nearest' });
    }
    align();
  }

  function canLeave() {
    if (!editor) return true;
    const { input, form, record, kind } = editor;
    const note = kind === 'annotations';
    const before = (note ? record?.note : record?.hint) || '';
    if (input.value === before && (!note || form.dataset.color === (record?.color || 'yellow'))) return true;
    toast('还有未保存的修改，请先保存或取消编辑');
    input.focus();
    return false;
  }
  function finishEdit() {
    editor = null;
    $('#annotation-form').hidden = $('#cloze-form').hidden = true;
    container.classList.remove('editing');
  }
  function edit(kind, record, anchor) {
    if (!model.current || model.review.active || !canLeave()) return;
    hideSelectionToolbar();
    getSelection()?.removeAllRanges();
    show(kind, record?.id);
    const note = kind === 'annotations';
    const prefix = note ? 'annotation' : 'cloze';
    const form = $('#' + prefix + '-form');
    const input = note ? $('#annotation-note') : $('#cloze-hint');
    editor = { kind, record, anchor, docId: model.current.id, input, form };
    container.classList.add('editing');
    form.hidden = false;
    $('#' + prefix + '-quote').textContent = displayQuote(record?.quote ?? anchor.quote);
    input.value = (note ? record?.note : record?.hint) || '';
    if (note) pickColor(record?.color || 'yellow');
    container.scrollTop = 0;
    input.focus({ preventScroll: true });
    align();
  }
  function pickColor(color) {
    $('#annotation-form').dataset.color = color;
    for (const choice of all('#annotation-form [data-annotation-color]')) {
      choice.setAttribute('aria-pressed', String(choice.dataset.annotationColor === color));
    }
  }
  function submit(event) {
    event.preventDefault();
    if (!editor || editor.docId !== model.current?.id) return;
    const { kind, record, anchor, input, form } = editor;
    const text = input.value.trim();
    const note = kind === 'annotations';
    const patch = record ? { updatedAt: new Date().toISOString(), ...(note ? { note: text, color: form.dataset.color } : { hint: text }) }
      : note ? createAnnotationRecord(anchor, form.dataset.color, text) : createClozeRecord(anchor, text);
    const id = record?.id ?? patch.id;
    if (!save(kind, id, patch)) return;
    finishEdit();
    category = filter.value = 'all';
    active = id;
    renderReadingDecorations();
    toast(note ? '标注已保存' : '挖空已保存');
  }
  let repair = null;
  function cancelRepair() {
    repair = null;
    $('#repair-bar').hidden = true;
    body.classList.remove('repairing');
    hideSelectionToolbar();
  }
  function beginRepair(kind, record) {
    if (!canLeave()) return;
    close();
    repair = { kind, record, doc: model.current };
    body.classList.add('repairing');
    $('#repair-bar').hidden = false;
    getSelection()?.removeAllRanges();
    pane.focus({ preventScroll: true });
  }
  $('#repair-cancel').onclick = cancelRepair;
  $('#repair-preview').onclick = async () => {
    const target = repair, anchor = model.pendingSelection;
    if (!target || !anchor) return;
    const { doc, record, kind } = target;
    hideSelectionToolbar();
    const message = '原文\n' + record.quote + '\n\n新原文\n' + anchor.quote;
    if (!await confirmInApp(message, { title: '重新关联原文', confirmText: '确认关联' })) return;
    if (repair !== target || model.current !== doc) return;
    if (!save(kind, record.id, { ...anchor, sourceFingerprint: doc.fingerprint || '' })) return;
    cancelRepair();
    getSelection()?.removeAllRanges();
    renderReadingDecorations();
    show(kind, record.id);
    toast(record.__resolved ? '已重新关联原文' : '关联仍需检查');
  };
  async function remove(kind, record) {
    const doc = model.current;
    const label = kind === 'annotations' ? '标注' : '挖空';
    if (!await confirmInApp('删除后无法恢复这条' + label + '。', { title: '删除' + label, confirmText: '删除' })) return;
    if (model.current !== doc || !save(kind, record.id, null)) return;
    active = null;
    renderReadingDecorations();
    toast(label + '已删除');
  }

  function card(kind, record, index) {
    const note = kind === 'annotations';
    const prefix = note ? 'annotation' : 'cloze';
    const item = element('li', prefix + '-card');
    item.dataset.id = record.id;
    item.dataset.color = record.color || '';
    item.classList.toggle('is-unresolved', !record.__resolved);
    const title = note ? (record.note ? '批注' : '高亮') : '第 ' + (index + 1) + ' 处';
    const head = element('div', 'record-title', title);
    head.prepend(svgIcon(note ? 'marker' : 'gap'));
    const status = note ? String(record.updatedAt || '').slice(0, 10) : labels[record.grade] || '未复习';
    head.append(element('small', '', record.__resolved ? status : '待修复'));
    const revealed = !model.review.active || model.review.revealed.has(record.id);
    const quote = button(revealed ? displayQuote(record.quote) : record.hint || '定位到正文', () => focusRecord(record.id, true), prefix + '-card-quote');
    const text = note ? record.note : revealed && record.hint ? '提示：' + record.hint : '';
    item.append(head, quote);
    if (text) item.append(element('p', 'annotation-card-note', text));
    item.onclick = event => { if (!event.target.closest('button')) focusRecord(record.id, true); };
    const actions = element('div', 'annotation-card-actions');
    if (model.review.free && record.__resolved) {
      actions.append(button(revealed ? '再次隐藏' : '揭晓答案', () => reveal(record.id, true)));
    } else if (!model.review.active) {
      if (note) {
        for (const [color, label] of [['yellow', '黄色'], ['green', '绿色'], ['red', '红色']]) {
          const dot = button('', () => {
            if (save(kind, record.id, { color, updatedAt: new Date().toISOString() })) renderReadingDecorations();
          }, 'color-dot');
          dot.dataset.color = color;
          dot.title = label;
          dot.setAttribute('aria-label', label);
          dot.setAttribute('aria-pressed', String(color === record.color));
          actions.append(dot);
        }
      }
      if (!record.__resolved) actions.append(button('重新关联原文', () => beginRepair(kind, record)));
      actions.append(button(note ? '编辑' : '编辑提示', () => edit(kind, record)), button('删除', () => remove(kind, record)));
    }
    item.append(actions);
    return item;
  }

  function drawNotes() {
    const list = $('#annotation-list');
    list.replaceChildren();
    const records = ordered('annotations');
    const matches = (row, key) => key === 'all' || (key === 'note' ? !!row.note : !row.note);
    for (const b of all('[data-filter]')) {
      const key = b.dataset.filter;
      b.textContent = ({ all: '全部', note: '批注', highlight: '高亮' })[key] + ' ' + records.filter(row => matches(row, key)).length;
      b.setAttribute('aria-pressed', String(key === category));
    }
    for (const row of records) {
      if (!matches(row, category)) continue;
      if (filter.value === 'unresolved' ? row.__resolved : filter.value !== 'all' && filter.value !== row.color) continue;
      list.append(card('annotations', row));
    }
    if (!list.childElementCount) list.append(element('li', 'annotation-empty', records.length ? '没有符合条件的标注' : '选中正文文字即可添加高亮或批注'));
  }
  function drawGaps() {
    const list = $('#cloze-list'), practice = $('#practice');
    list.replaceChildren();
    practice.replaceChildren();
    for (const b of all('#clozes-pane [data-mode]')) b.setAttribute('aria-pressed', String(mode() === b.dataset.mode));
    const rows = ordered('clozes');
    const review = model.review;
    const mistakes = rows.some(row => row.__resolved && isMistake(row));
    if (mode() === 'order') {
      const current = rows.find(row => row.id === review.queue[review.index]);
      const total = review.queue.length;
      const progress = element('progress');
      progress.max = total;
      progress.value = review.index;
      practice.append(element('p', '', '已完成 ' + review.index + ' / ' + total), progress);
      if (current) {
        practice.append(element('h3', '', current.hint || '回想正文中的空缺内容'));
        if (review.revealed.has(current.id)) {
          practice.append(element('p', 'review-answer', current.quote));
          for (const [grade, label] of Object.entries(labels)) {
            practice.append(button(label, () => {
              if (save('clozes', current.id, { grade, updatedAt: new Date().toISOString() })) advance();
            }, grade === 'remembered' ? 'primary' : ''));
          }
        } else practice.append(button('揭晓答案', () => reveal(current.id, true), 'primary'));
        practice.append(button('跳过', advance));
      } else practice.append(element('h3', '', '本轮复习完成'));
    } else {
      if (review.free) practice.append(button('全部重新隐藏', () => { review.revealed.clear(); renderReadingDecorations(); }));
      if (!review.active && rows.some(row => row.__resolved)) {
        practice.append(button('开始顺序复习', () => start('order'), 'primary'));
      }
      if (!rows.length) list.append(element('li', 'cloze-empty', '选中正文中的关键内容，再点击「挖空」'));
      rows.forEach((row, index) => list.append(card('clozes', row, index)));
    }
    if (mistakes && (!review.active || review.index === review.queue.length)) {
      practice.append(button('重练错项', () => start('order', true)));
    }
    if (review.active) practice.append(button('结束复习', () => start('browse')));
  }

  function resetReview() {
    model.review = { active: false, free: false, queue: [], index: 0, revealed: new Set() };
    $('#find-button').disabled = false;
  }
  function start(next, retry = false) {
    const queue = ordered('clozes').filter(row => row.__resolved && (!retry || isMistake(row))).map(row => row.id);
    if (next !== 'browse' && !queue.length) return toast('暂无可复习的挖空');
    resetReview();
    active = null;
    if (next !== 'browse') {
      closeFind();
      hideSelectionToolbar();
      $('#find-button').disabled = true;
      Object.assign(model.review, { active: true, free: next === 'free', queue });
      active = queue[0];
    }
    renderReadingDecorations();
    container.scrollTop = 0;
    if (active) focusRecord(active, true);
  }
  function advance() {
    const review = model.review;
    review.revealed.clear();
    active = review.queue[++review.index] || null;
    renderReadingDecorations();
    container.scrollTop = 0;
    if (active) focusRecord(active, true);
  }
  function reveal(id, jump) {
    const { free, queue, index, revealed } = model.review;
    if (!free && queue[index] !== id) return toast('请按侧栏顺序完成当前题目');
    if (free && revealed.has(id)) revealed.delete(id);
    else revealed.add(id);
    active = id;
    renderReadingDecorations();
    focusRecord(id, jump);
  }

  function visibility() {
    for (const node of marks()) {
      const muted = model.review.active ? !!node.dataset.annotationId : hidden.has(node.dataset.kind || 'gap');
      node.classList.toggle('mark-muted', muted);
      if (node.matches('[role=button]')) node.tabIndex = muted ? -1 : 0;
    }
    $('#toggle-marks').textContent = hidden.size === 3 ? '恢复全部阅读标记' : '隐藏全部阅读标记';
    align();
  }
  function refresh() {
    visibility();
    const visible = shown() && !body.classList.contains('focus-reading');
    for (const [name, selector] of Object.entries(tabs)) {
      $(selector).setAttribute('aria-pressed', String(visible && tab() === name));
    }
    if (!visible || ['toc', 'results', 'type', 'bookmarks'].includes(tab())) { leader.setAttribute('hidden', ''); return; }
    if (tab() === 'annotations') drawNotes();
    else drawGaps();
    focusRecord(active, false);
  }
  function layout(name) {
    workspace.layout(name);
    side.dataset.panel = name;
    $('#outline-contents').hidden = name !== 'toc';
    container.hidden = $('#panel-settings').hidden = ['toc', 'results', 'type', 'bookmarks'].includes(name);
    $('#search-pane').hidden = name !== 'results';
    if (name === 'results') results();
    $('#annotations-pane').hidden = name !== 'annotations';
    $('#clozes-pane').hidden = name !== 'clozes';
    for (const b of all('[data-panel-tab]')) b.setAttribute('aria-pressed', String(b.dataset.panelTab === name));
    refreshSidebarWidths();
  }
  function show(name, id = null) {
    if (!canLeave()) return;
    if (!model.current && name !== 'toc') return toast('请先打开一篇文档');
    cancelRepair();
    tools.exitFocus();
    const position = capturePosition();
    hideSelectionToolbar();
    finishEdit();
    const wasReview = model.review.active;
    if (wasReview) resetReview();
    active = id;
    if (id) category = filter.value = 'all';
    body.classList.remove('library-mobile', 'toc-hidden');
    body.classList.toggle('toc-mobile', narrow());
    layout(name);
    if (wasReview) renderReadingDecorations();
    else refresh();
    if (position) restorePosition(position);
    if (id && narrow()) focusRecord(id, true);
    updateProgress();
  }
  function close() {
    if (!canLeave()) return;
    const position = capturePosition();
    const reviewing = model.review.active;
    reset();
    body.classList.remove('toc-mobile');
    body.classList.toggle('toc-hidden', !narrow());
    refreshSidebarWidths();
    if (reviewing) renderReadingDecorations();
    else refresh();
    if (position) restorePosition(position);
    updateProgress();
  }
  function reset() {
    cancelRepair();
    finishEdit();
    resetReview();
    focusRecord(null, false);
    filter.value = category = 'all';
    if (tab() !== 'toc') {
      body.classList.remove('toc-mobile');
      layout('toc');
    }
    settings.hidden = true;
    $('#mark-options').setAttribute('aria-expanded', 'false');
  }
  function handleMark(event) {
    const node = event.target.closest('.annotation-highlight,.cloze-gap,.cloze-answer');
    if (body.classList.contains('focus-reading') || !node || node.classList.contains('mark-muted') || !getSelection().isCollapsed) return false;
    if (node.closest('a') && node.dataset.annotationId && (event.ctrlKey || event.metaKey)) return false;
    event.preventDefault();
    if (model.review.active) reveal(markId(node), false);
    else show(node.dataset.annotationId ? 'annotations' : 'clozes', markId(node));
    return true;
  }

  function toggleSettings() {
    settings.hidden = !settings.hidden;
    $('#mark-options').setAttribute('aria-expanded', String(!settings.hidden));
  }
  $('#mark-options').append(svgIcon('sliders'));
  $('#close-panel').append(svgIcon('close'));
  $('#mark-options').onclick = $('#panel-settings').onclick = toggleSettings;
  document.addEventListener('pointerdown', event => {
    if (!settings.hidden && !event.target.closest('#mark-options,#panel-settings,#mark-settings')) toggleSettings();
  });
  for (const input of all('#mark-settings input')) input.onchange = () => {
    if (model.review.active) start('browse');
    if (input.checked) hidden.delete(input.dataset.visible);
    else hidden.add(input.dataset.visible);
    visibility();
  };
  $('#toggle-marks').onclick = () => {
    const checked = hidden.size === 3;
    for (const input of all('#mark-settings input')) {
      input.checked = checked;
      input.onchange();
    }
    toggleSettings();
  };
  for (const [name, selector] of Object.entries(tabs)) {
    $(selector).onclick = () => shown() && tab() === name && !body.classList.contains('focus-reading') ? close() : show(name);
  }
  for (const b of all('[data-panel-tab]')) b.onclick = () => { if (tab() !== b.dataset.panelTab) show(b.dataset.panelTab); };
  for (const b of all('[data-filter]')) b.onclick = () => { category = b.dataset.filter; refresh(); };
  for (const b of all('#clozes-pane [data-mode]')) b.onclick = () => start(b.dataset.mode);
  filter.onchange = refresh;
  $('#close-panel').onclick = close;
  for (const b of all('#annotation-form [data-annotation-color]')) b.onclick = () => pickColor(b.dataset.annotationColor);
  $('#annotation-form').onsubmit = $('#cloze-form').onsubmit = submit;
  $('#annotation-cancel').onclick = $('#cloze-cancel').onclick = () => { finishEdit(); refresh(); };
  article.addEventListener('keydown', event => {
    if (['Enter', ' '].includes(event.key) && event.target.matches('.annotation-highlight,.cloze-answer[role=button]')) handleMark(event);
  });
  document.addEventListener('keydown', event => {
    if (body.classList.contains('focus-reading') || event.defaultPrevented || event.key !== 'Escape' || $('dialog[open],.diagram.is-expanded') || !$('#find-bar').hidden) return;
    if (repair) { event.preventDefault(); cancelRepair(); return; }
    if (!settings.hidden) { event.preventDefault(); toggleSettings(); }
    else if (editor) { if (canLeave()) { finishEdit(); refresh(); } }
    else if (shown() && (tab() !== 'toc' || narrow())) close();
  }, true);
  for (const name of ['reader-focus', 'reader-library']) document.addEventListener(name, event => {
    if (!canLeave()) { event.preventDefault(); return; }
    if (repair) cancelRepair();
    if (tab() !== 'toc' && (event.type === 'reader-library' || model.review.active || ['type', 'bookmarks'].includes(tab()))) show('toc');
  });
  pane.addEventListener('scroll', align, { passive: true });
  container.addEventListener('scroll', align, { passive: true });
  new ResizeObserver(align).observe(side);
  matchMedia('(max-width:950px)').addEventListener('change', () => {
    if (tab() !== 'toc') body.classList.toggle('toc-mobile', narrow());
    refreshSidebarWidths();
    refresh();
  });
  document.addEventListener('reader-layout', refresh);
  window.addEventListener('beforeunload', event => {
    if (editor && !canLeave()) { event.preventDefault(); event.returnValue = true; }
  });
  layout('toc');
  return { show, reset, refresh, save, edit, handleMark, close, canLeave };
}
