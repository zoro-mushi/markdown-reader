import { initReaderTools } from './reader-tools.js';
import { initSidebarWidths } from './sidebar-widths.js';

const $ = selector => document.querySelector(selector);
const pane = $('#reading-pane');
const article = $('#article');
const storageWarnings = new Map();
const sortOrders = new Set(['name-asc', 'name-desc', 'time-desc', 'time-asc']);
function setStorageWarning(key, message = '') {
  if (message) storageWarnings.set(key, message);
  else storageWarnings.delete(key);
  const warning = $('#storage-warning');
  warning.textContent = [...storageWarnings.values()].join('；');
  warning.hidden = storageWarnings.size === 0;
}
function loadBrowserPreference(key, fallback, parse, validate) {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    const value = parse(raw);
    if (!validate(value)) throw new Error('偏好格式无效');
    return value;
  } catch {
    setStorageWarning(key, '部分阅读偏好无法读取，已使用默认设置；原存储数据未改动');
    return fallback;
  }
}
function saveBrowserPreference(key, value) {
  try {
    localStorage.setItem(key, value);
    setStorageWarning(key);
  } catch {
    setStorageWarning(key, '浏览器未能保存阅读偏好，本次调整仅在当前页面有效；请检查存储权限或可用空间');
  }
}
const refreshSidebarWidths = initSidebarWidths(loadBrowserPreference, saveBrowserPreference);
const model = {
  token: '',
  files: [],
  roots: [],
  hiddenFiles: [],
  current: null,
  preferences: { mode: 'light', accent: 'blue', fontSize: 18 },
  loading: false,
  matches: [],
  matchIndex: -1,
  libraryKey: '',
  loadSequence: 0,
  sortOrder: loadBrowserPreference('moye_sort_order', 'name-asc', value => value, value => sortOrders.has(value)),
  collapsedFolders: new Set(loadBrowserPreference('moye_collapsed_folders', [], JSON.parse, value => Array.isArray(value) && value.every(key => typeof key === 'string'))),
  annotations: [],
  clozes: [],
  pendingSelection: null,
  editingAnnotationId: null,
  editingClozeId: null,
  review: { active: false, queue: [], index: 0, revealed: new Set() }
};
let toastTimer, progressTimer, preferenceTimer, findTimer, selectionTimer;
let restoring = false;
let mermaidPromise;
let diagramControllers = [];
let expandedDiagram = null;
const systemTheme = matchMedia('(prefers-color-scheme: dark)');

function saveCollapsedFolders() {
  saveBrowserPreference('moye_collapsed_folders', JSON.stringify([...model.collapsedFolders]));
}

function activeDialog() {
  return [...document.querySelectorAll('dialog[open]')].at(-1) || null;
}
function dialogFeedback(dialog) {
  let feedback = dialog.querySelector('.dialog-feedback');
  if (!feedback) {
    feedback = element('div', 'dialog-feedback');
    feedback.setAttribute('role', 'status');
    dialog.append(feedback);
  }
  return feedback;
}
function dismissToast() {
  clearTimeout(toastTimer);
  $('#toast').hidden = true;
  document.querySelectorAll('.dialog-feedback').forEach(feedback => { feedback.hidden = true; });
}
function toast(message, action) {
  const dialog = activeDialog();
  dismissToast();
  const el = dialog ? dialogFeedback(dialog) : $('#toast');
  el.replaceChildren();
  el.append(element('span', '', message));
  if (action && action.text && action.onClick) {
    const btn = element('button', 'toast-action', action.text);
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      el.hidden = true;
      action.onClick();
    });
    el.append(btn);
  }
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, action ? 5000 : 3500);
}
let confirmationResolve = null;
function confirmInApp(message, { title = '确认操作', confirmText = '确定' } = {}) {
  const dialog = $('#confirm-dialog');
  if (dialog.open) return Promise.resolve(false);
  $('#confirm-title').textContent = title;
  $('#confirm-message').textContent = message;
  $('#confirm-accept').textContent = confirmText;
  dialog.returnValue = '';
  return new Promise(resolve => {
    confirmationResolve = resolve;
    dialog.showModal();
    $('#confirm-accept').focus();
  });
}
async function api(route, values) {
  const response = await fetch(`/api/${route}`, values === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Reader-Token': model.token }, body: JSON.stringify(values), keepalive: true });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || '本地服务暂时不可用');
  return result;
}
function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
const iconPaths = {
  star: ['M12 2l3 6.4 7 1-5 5 1.2 7-6.2-3.3-6.2 3.3 1.2-7-5-5 7-1Z'],
  history: ['M3 4v6h6M3 10a9 9 0 1 1 1.5 7M12 7v5l4 2'],
  panel: ['M3 4h18v16H3zM9 4v16'],
  marker: ['M5 15l11-12 5 5L10 20zM6 17l-3 4h7'],
  gap: ['M3 8V4h4m4 0h2m4 0h4v4m0 4v1m0 4v3h-4m-4 0h-2m-4 0H3v-3m0-4v-1M8 12h8'],
  search: ['M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0ZM15 15l6 6'],
  outline: ['M3 4v11q0 3 3 3h2M3 10h5M9 4h12M12 10h9M12 18h9'],
  focus: ['M3 9V4h5m8 0h5v5M3 15v5h5m8 0h5v-5'],
  exit: ['M8 4v5H3m13-5v5h5M8 20v-5H3m13 5v-5h5'],
  more: ['M5 12h.1m6.9 0h.1m6.9 0h.1'],
  locate: ['M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0ZM12 1v5m0 12v5M1 12h5m12 0h5M14 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z'],
  collapse: ['M7 4l5 5 5-5M7 20l5-5 5 5'],
  sort: ['M4 6h16M4 12h11M4 18h6'],
  plus: ['M12 6v12M6 12h12'],
  copy: ['M9 9h12v12H9zM5 15H3V3h12v2'],
  clock: ['M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 7v5l3 2'],
  close: ['M6 6l12 12M6 18L18 6'],
  eye: ['M2 12Q12 -3 22 12Q12 27 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z'],
  sliders: ['M3 7h4m4 0h10M3 17h10m4 0h4M7 5h4v4H7zM13 15h4v4h-4z'],
  book: ['M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14'],
  chevron: ['M6 9l6 6 6-6'],
  folderClosed: ['M3.5 5.5h6l2 2h9a1 1 0 0 1 1 1v9.5a1 1 0 0 1-1 1h-17a1 1 0 0 1-1-1v-11a1.5 1.5 0 0 1 1.5-1.5Z'],
  folderOpen: ['M3 7.5h6l2 2h9.4a1 1 0 0 1 .96 1.29l-2.2 7.2H3.4a1.4 1.4 0 0 1-1.34-1.82L3 7.5Z'],
  file: ['M6 3.5h8l4 4v13H6a1 1 0 0 1-1-1v-15a1 1 0 0 1 1-1Z', 'M14 3.5v4h4']
};
function svgIcon(name, className = '') {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.classList.add('ui-icon');
  if (className) svg.classList.add(...className.split(/\s+/).filter(Boolean));
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  for (const d of iconPaths[name] || []) {
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}
const tools = initReaderTools({
  model, api, svgIcon, toast, openDocument, showFolderDialog, renderLibrary, loadBrowserPreference, saveBrowserPreference,
  ensureDocumentVisible, refreshSidebarWidths, capturePosition, restorePosition, updateProgress
});

function applyPreferences() {
  const { mode, accent, fontSize } = model.preferences;
  const effectiveMode = mode === 'system' ? systemTheme.matches ? 'dark' : 'light' : mode;
  document.documentElement.dataset.mode = effectiveMode;
  const hljsTheme = $('#hljs-theme');
  const nextHljsHref = effectiveMode === 'dark' ? '/vendor/hljs/github-dark-dimmed.min.css' : '/vendor/hljs/github.min.css';
  if (hljsTheme && hljsTheme.getAttribute('href') !== nextHljsHref) hljsTheme.setAttribute('href', nextHljsHref);
  if (article.dataset.diagramMode && article.dataset.diagramMode !== effectiveMode) refreshDiagramTheme();
  document.documentElement.dataset.accent = accent;
  document.documentElement.style.setProperty('--body-size', `${fontSize}px`);
  $('#font-size').value = fontSize;
  $('#font-label').textContent = `${fontSize} px`;
  document.querySelectorAll('#mode-choices button').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.mode === mode)));
  document.querySelectorAll('.swatches button').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.accent === accent)));
}
function updatePreferences(values) {
  Object.assign(model.preferences, values);
  applyPreferences();
  clearTimeout(preferenceTimer);
  preferenceTimer = setTimeout(async () => {
    try { await api('preferences', model.preferences); $('#appearance-error').textContent = ''; }
    catch (error) { $('#appearance-error').textContent = `保存失败：${error.message}`; }
  }, 150);
}
systemTheme.addEventListener('change', applyPreferences);
$('#mode-choices').addEventListener('click', event => { const button = event.target.closest('[data-mode]'); if (button) updatePreferences({ mode: button.dataset.mode }); });
$('.swatches').addEventListener('click', event => { const button = event.target.closest('[data-accent]'); if (button) updatePreferences({ accent: button.dataset.accent }); });
$('#font-size').addEventListener('input', event => updatePreferences({ fontSize: Number(event.target.value) }));
$('#appearance').addEventListener('click', () => $('#appearance-dialog').showModal());
document.querySelectorAll('.close-dialog').forEach(button => button.addEventListener('click', () => button.closest('dialog').close()));
$('#confirm-cancel').addEventListener('click', () => $('#confirm-dialog').close('cancel'));
$('#confirm-accept').addEventListener('click', () => $('#confirm-dialog').close('confirm'));
$('#confirm-dialog').addEventListener('close', () => {
  const resolve = confirmationResolve;
  confirmationResolve = null;
  const accepted = $('#confirm-dialog').returnValue === 'confirm';
  $('#confirm-dialog').returnValue = '';
  resolve?.(accepted);
});
const annotationColors = new Set(['yellow', 'green', 'red']);
const annotationColorLabels = { yellow: '黄色', green: '绿色', red: '红色' };
function recordStorageKey(kind, id) { return `moye_${kind}:${id}`; }
function displayQuote(value) { return String(value || '').replace(/\s+/g, ' ').trim(); }
function stripRecordRuntime(record) {
  const copy = { ...record };
  delete copy.__resolved;
  return copy;
}
function loadRecordSet(kind, id) {
  try {
    const raw = localStorage.getItem(recordStorageKey(kind, id));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    const property = kind === 'annotations' ? 'annotations' : 'clozes';
    const records = Array.isArray(parsed) ? parsed : parsed && parsed[property];
    if (!Array.isArray(records)) return [];
    return records.filter(record => record && typeof record.id === 'string' && typeof record.quote === 'string' && record.quote.trim() && record.quote.length <= 5000).map(record => ({
      ...record,
      color: kind === 'annotations' && annotationColors.has(record.color) ? record.color : 'yellow',
      note: kind === 'annotations' && typeof record.note === 'string' ? record.note.slice(0, 2000) : '',
      hint: kind === 'clozes' && typeof record.hint === 'string' ? record.hint.slice(0, 500) : '',
      grade: kind === 'clozes' && ['remembered', 'uncertain', 'forgotten'].includes(record.grade) ? record.grade : ''
    }));
  } catch {
    return [];
  }
}
function persistRecordSet(kind, records) {
  if (!model.current) return false;
  try {
    localStorage.setItem(recordStorageKey(kind, model.current.id), JSON.stringify(records.map(stripRecordRuntime)));
    return true;
  } catch {
    toast(`浏览器未能保存${kind === 'annotations' ? '标注' : '挖空'}，请检查本地存储空间`);
    return false;
  }
}
function loadReadingRecords(id) {
  model.annotations = loadRecordSet('annotations', id);
  model.clozes = loadRecordSet('clozes', id);
  updateReadingCounts();
}
function updateReadingCounts() {
  const annotationCount = model.annotations.length;
  const clozeCount = model.clozes.length;
  $('#annotation-count').hidden = !annotationCount;
  $('#cloze-count').hidden = !clozeCount;
  $('#annotation-count').textContent = String(annotationCount);
  $('#annotation-dialog-count').textContent = `${annotationCount} 条`;
  $('#cloze-count').textContent = String(clozeCount);
  $('#cloze-dialog-count').textContent = `${clozeCount} 条`;
}
function elementForNode(node) { return node && node.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement; }
function headingIdForBlock(block) {
  let active = '';
  for (const heading of article.querySelectorAll('h1,h2,h3,h4,h5,h6')) {
    if (heading.compareDocumentPosition(block) & Node.DOCUMENT_POSITION_FOLLOWING) active = heading.id;
  }
  return active;
}
// Reading text model shared by selection capture and record lookup.
// Plain text nodes (including links, inline code and highlighted code tokens) contribute their text;
// formulas and existing cloze gaps are atomic units that can only be marked as a whole.
const READING_EXCLUDED = 'button:not(.cloze-gap),input,textarea,select,.diagram,.code-bar,script,style';
const readingOriginals = new WeakMap();
function atomicReadingText(node) {
  if (node.classList.contains('cloze-gap')) return node.dataset.answer || '';
  if (node.classList.contains('katex')) {
    const tex = (node.querySelector('annotation[encoding="application/x-tex"]')?.textContent || node.textContent || '').trim();
    return node.closest('.katex-display') ? `$$${tex}$$` : `$${tex}$`;
  }
  if (node.classList.contains('katex-error')) return `$${(node.textContent || '').trim()}$`;
  return null;
}
function readingEntries(block) {
  const entries = [];
  let offset = 0;
  const push = (node, text, atomic) => {
    if (!text) return;
    entries.push({ node, text, atomic, start: offset, end: offset + text.length });
    offset += text.length;
  };
  const walk = parent => {
    for (const child of parent.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) { push(child, child.nodeValue || '', false); continue; }
      if (child.nodeType !== Node.ELEMENT_NODE) continue;
      const atomic = atomicReadingText(child);
      if (atomic !== null) { push(child, atomic, true); continue; }
      if (child.matches(READING_EXCLUDED)) continue;
      walk(child);
    }
  };
  walk(block);
  return entries;
}
function readingOffset(entries, container, offset, edge) {
  const point = document.createRange();
  point.setStart(container, offset);
  point.collapse(true);
  for (const entry of entries) {
    if (entry.atomic && (entry.node === container || entry.node.contains(container))) return edge === 'start' ? entry.start : entry.end;
    if (!entry.atomic && entry.node === container) return entry.start + Math.min(offset, entry.text.length);
    // The entry starts at or after the selection point.
    if (point.comparePoint(entry.node, 0) >= 0) return entry.start;
  }
  return entries.at(-1)?.end || 0;
}
function crossesAtomic(entries, start, end) {
  return entries.some(entry => entry.atomic && ((start > entry.start && start < entry.end) || (end > entry.start && end < entry.end)));
}
function selectionAnchor(range) {
  if (!range || range.collapsed || !article.contains(range.commonAncestorContainer)) return null;
  const startElement = elementForNode(range.startContainer);
  const endElement = elementForNode(range.endContainer);
  if (!startElement || !endElement || !article.contains(startElement) || !article.contains(endElement)) return null;
  const startBlock = startElement.closest('[data-block]');
  const endBlock = endElement.closest('[data-block]');
  if (!startBlock || startBlock !== endBlock || startBlock.closest('.diagram')) return null;
  const blocked = 'button:not(.cloze-gap),input,textarea,select,.code-bar';
  if (startElement.closest(blocked) || endElement.closest(blocked)) return null;
  if (startBlock.tagName === 'TABLE' && (startElement.closest('td,th') !== endElement.closest('td,th'))) return null;
  // Overlapping records cannot both be shown, so only fresh text can be marked.
  if ([...startBlock.querySelectorAll('.annotation-highlight,.cloze-gap,.cloze-answer')].some(mark => rangeOverlapsNode(range, mark))) return null;
  const entries = readingEntries(startBlock);
  const startOffset = readingOffset(entries, range.startContainer, range.startOffset, 'start');
  const endOffset = readingOffset(entries, range.endContainer, range.endOffset, 'end');
  if (endOffset <= startOffset) return null;
  const blockText = entries.map(entry => entry.text).join('');
  const quote = blockText.slice(startOffset, endOffset);
  if (!quote.trim() || quote.length > 5000) return null;
  return {
    quote,
    prefix: blockText.slice(Math.max(0, startOffset - 64), startOffset),
    suffix: blockText.slice(endOffset, endOffset + 64),
    headingId: headingIdForBlock(startBlock),
    blockTag: startBlock.tagName.toLowerCase(),
    blockIndex: startBlock.dataset.block || '',
    startOffset,
    endOffset
  };
}
function rangeOverlapsNode(range, node) {
  const nodeRange = document.createRange();
  nodeRange.selectNodeContents(node);
  return range.compareBoundaryPoints(Range.END_TO_START, nodeRange) < 0 && range.compareBoundaryPoints(Range.START_TO_END, nodeRange) > 0;
}
function candidateBlocks(record) {
  const blocks = [...article.querySelectorAll('[data-block]')].filter(block => !block.closest('.diagram'));
  return blocks.sort((a, b) => {
    const aPreferred = String(a.dataset.block) === String(record.blockIndex) && a.tagName.toLowerCase() === record.blockTag;
    const bPreferred = String(b.dataset.block) === String(record.blockIndex) && b.tagName.toLowerCase() === record.blockTag;
    return Number(bPreferred) - Number(aPreferred);
  });
}
function locateRecord(record) {
  let best = null;
  let bestScore = -Infinity;
  for (const block of candidateBlocks(record)) {
    const entries = readingEntries(block);
    const text = entries.map(entry => entry.text).join('');
    let offset = text.indexOf(record.quote);
    while (offset >= 0) {
      const end = offset + record.quote.length;
      if (!crossesAtomic(entries, offset, end)) {
        let score = 0;
        if (String(block.dataset.block) === String(record.blockIndex)) score += 20;
        if (block.tagName.toLowerCase() === record.blockTag) score += 3;
        if (record.headingId && headingIdForBlock(block) === record.headingId) score += 5;
        if (record.prefix && text.slice(Math.max(0, offset - record.prefix.length), offset) === record.prefix) score += 12;
        if (record.suffix && text.slice(end, end + record.suffix.length) === record.suffix) score += 12;
        if (Number.isFinite(record.startOffset)) score -= Math.min(3, Math.abs(record.startOffset - offset) / 1000);
        if (!best || score > bestScore) {
          best = { block, entries, start: offset, end };
          bestScore = score;
        }
      }
      offset = text.indexOf(record.quote, offset + Math.max(1, record.quote.length));
    }
  }
  return best;
}
function wrapMatch(match, createMark) {
  const marks = [];
  const entries = match.entries.filter(entry => entry.end > match.start && entry.start < match.end).reverse();
  for (const entry of entries) {
    if (!entry.node.isConnected) continue;
    let mark;
    if (entry.atomic) {
      mark = createMark(entry.text);
      entry.node.before(mark);
      mark.replaceChildren(entry.node);
    } else {
      const start = Math.max(0, match.start - entry.start);
      const end = Math.min(entry.end - entry.start, match.end - entry.start);
      if (start >= end) continue;
      const range = document.createRange();
      range.setStart(entry.node, start);
      range.setEnd(entry.node, end);
      mark = createMark(entry.text.slice(start, end));
      try { range.surroundContents(mark); }
      catch { continue; /* The text node boundary was changed by an overlapping mark. */ }
    }
    if (mark.classList.contains('cloze-gap')) {
      // Keep the hidden nodes (text, formula markup) so they can be restored exactly.
      readingOriginals.set(mark, [...mark.childNodes]);
      mark.replaceChildren(document.createTextNode(mark.dataset.clozeLabel || ''));
    }
    marks.push(mark);
  }
  // Multi-node clozes (e.g. highlighted code tokens) render as a single gap pill;
  // keep trailing segments hidden with their answer/original nodes for copy and restore.
  marks.reverse();
  if (marks.length > 1 && marks[0].classList.contains('cloze-gap')) {
    for (let i = 1; i < marks.length; i += 1) {
      const oldMark = marks[i];
      const rest = element('span', 'cloze-gap cloze-gap-continuation');
      rest.hidden = true;
      rest.dataset.clozeId = oldMark.dataset.clozeId || '';
      rest.dataset.answer = oldMark.dataset.answer || '';
      const original = readingOriginals.get(oldMark);
      if (original) readingOriginals.set(rest, original);
      oldMark.replaceWith(rest);
      marks[i] = rest;
    }
  }
  return marks;
}
function clearReadingDecorations() {
  const parents = new Set();
  for (const mark of [...article.querySelectorAll('.annotation-highlight,.cloze-answer,.cloze-gap')]) {
    const parent = mark.parentNode;
    if (!parent) continue;
    parents.add(parent);
    const original = readingOriginals.get(mark);
    if (original) mark.replaceWith(...original);
    else if (mark.classList.contains('cloze-gap')) mark.replaceWith(document.createTextNode(mark.dataset.answer || ''));
    else mark.replaceWith(...mark.childNodes);
  }
  parents.forEach(parent => parent.normalize());
}
function createAnnotationRecord(anchor, color, note = '') {
  const now = new Date().toISOString();
  return { id: `annotation-${crypto.randomUUID()}`, quote: anchor.quote, prefix: anchor.prefix, suffix: anchor.suffix, headingId: anchor.headingId, blockTag: anchor.blockTag, blockIndex: anchor.blockIndex, startOffset: anchor.startOffset, endOffset: anchor.endOffset, color, note: note.slice(0, 2000), createdAt: now, updatedAt: now, sourceFingerprint: model.current?.fingerprint || '' };
}
function createClozeRecord(anchor, hint = '') {
  const now = new Date().toISOString();
  return { id: `cloze-${crypto.randomUUID()}`, quote: anchor.quote, prefix: anchor.prefix, suffix: anchor.suffix, headingId: anchor.headingId, blockTag: anchor.blockTag, blockIndex: anchor.blockIndex, startOffset: anchor.startOffset, endOffset: anchor.endOffset, hint: hint.slice(0, 500), grade: '', createdAt: now, updatedAt: now, sourceFingerprint: model.current?.fingerprint || '' };
}
function applyReadingRecord(record, type, occupiedByBlock) {
  const match = locateRecord(record);
  if (!match) { record.__resolved = false; return; }
  const occupied = occupiedByBlock.get(match.block) || [];
  if (occupied.some(range => match.start < range.end && match.end > range.start)) { record.__resolved = false; return; }
  const marks = wrapMatch(match, segment => {
    if (type === 'annotation') {
      const mark = element('mark', `annotation-highlight annotation-${record.color}`);
      mark.dataset.annotationId = record.id;
      mark.dataset.annotationColor = record.color;
      mark.tabIndex = 0;
      mark.setAttribute('role', 'button');
      mark.setAttribute('aria-label', `打开批注：${displayQuote(record.quote).slice(0, 60)}`);
      return mark;
    }
    if (!model.review.active) {
      const gap = element('span', 'cloze-gap cloze-gap-static', '挖空');
      gap.dataset.clozeId = record.id;
      gap.dataset.answer = segment;
      gap.dataset.clozeLabel = '挖空';
      gap.setAttribute('aria-label', '挖空内容，进入回忆模式后揭晓');
      return gap;
    }
    if (model.review.revealed.has(record.id)) {
      const answer = element('span', 'cloze-answer');
      answer.dataset.clozeId = record.id;
      return answer;
    }
    const label = record.hint ? `提示：${record.hint}` : '点击揭晓';
    const gap = element('button', `cloze-gap${model.review.queue[model.review.index] === record.id ? ' is-current' : ''}`, label);
    gap.type = 'button';
    gap.dataset.clozeId = record.id;
    gap.dataset.answer = segment;
    gap.dataset.clozeLabel = label;
    gap.setAttribute('aria-label', record.hint ? `揭晓挖空，提示：${record.hint}` : '揭晓挖空');
    return gap;
  });
  record.__resolved = marks.length > 0;
  if (record.__resolved) occupied.push({ start: match.start, end: match.end });
  occupiedByBlock.set(match.block, occupied);
}
function renderReadingDecorations() {
  if (!model.current) { updateReadingCounts(); return; }
  const searchWasOpen = !$('#find-bar').hidden;
  if (searchWasOpen) clearMatches();
  clearReadingDecorations();
  const occupiedByBlock = new Map();
  model.annotations.forEach(record => applyReadingRecord(record, 'annotation', occupiedByBlock));
  model.clozes.forEach(record => applyReadingRecord(record, 'cloze', occupiedByBlock));
  updateReadingCounts();
  if ($('#annotation-dialog').open) renderAnnotationList();
  if ($('#cloze-dialog').open) renderClozeList();
  if (searchWasOpen) searchDocument();
}
function formatRecordDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '未知时间' : date.toLocaleDateString('zh-CN');
}
function recordMarks(id, selector) {
  return [...article.querySelectorAll(selector)].filter(mark => mark.dataset.annotationId === id || mark.dataset.clozeId === id);
}
function jumpToRecord(record, selector) {
  const marks = recordMarks(record.id, selector);
  if (!marks.length) { toast('这条记录暂时无法在当前正文中定位'); return; }
  marks[0].scrollIntoView({ behavior: 'smooth', block: 'center' });
  marks.forEach(mark => mark.classList.add('is-targeted'));
  setTimeout(() => marks.forEach(mark => mark.classList.remove('is-targeted')), 1600);
}
function renderAnnotationList() {
  const list = $('#annotation-list');
  list.replaceChildren();
  updateReadingCounts();
  const filter = $('#annotation-filter').value;
  const records = model.annotations.filter(record => filter === 'all' || (filter === 'unresolved' ? !record.__resolved : record.color === filter));
  if (!records.length) {
    list.append(element('li', 'annotation-empty', model.annotations.length ? '当前筛选条件下没有标注' : '选择正文文字后即可添加高亮或批注'));
    return;
  }
  for (const record of records) {
    const item = element('li', `annotation-card${record.__resolved ? '' : ' is-unresolved'}`);
    item.dataset.annotationId = record.id;
    item.dataset.color = record.color;
    const quote = element('button', 'annotation-card-quote', `“${displayQuote(record.quote)}”`);
    quote.type = 'button';
    quote.addEventListener('click', () => jumpToRecord(record, '.annotation-highlight'));
    const note = element('p', 'annotation-card-note', record.note || '仅高亮');
    const meta = element('p', 'annotation-card-meta', `${record.__resolved ? '已定位' : '待修复'} · ${annotationColorLabels[record.color]} · ${formatRecordDate(record.updatedAt)}`);
    const actions = element('div', 'annotation-card-actions');
    const jump = element('button', 'annotation-card-action', '跳转');
    const edit = element('button', 'annotation-card-action', '编辑');
    const remove = element('button', 'annotation-card-action', '删除');
    jump.type = edit.type = remove.type = 'button';
    jump.addEventListener('click', () => jumpToRecord(record, '.annotation-highlight'));
    edit.addEventListener('click', () => openAnnotationEditor(record));
    remove.addEventListener('click', async () => {
      if (!await confirmInApp('删除后无法从当前浏览器恢复这条标注。', { title: '删除标注', confirmText: '删除' })) return;
      model.annotations = model.annotations.filter(itemValue => itemValue.id !== record.id);
      persistRecordSet('annotations', model.annotations);
      renderReadingDecorations();
      renderAnnotationList();
      toast('标注已删除');
    });
    actions.append(jump, edit, remove);
    item.append(quote, note, meta, actions);
    list.append(item);
  }
}
function renderClozeList() {
  const list = $('#cloze-list');
  list.replaceChildren();
  updateReadingCounts();
  if (!model.clozes.length) {
    list.append(element('li', 'cloze-empty', '选择正文中的关键概念、条件或步骤，再点击“挖空”。'));
    return;
  }
  for (const record of model.clozes) {
    const item = element('li', `cloze-card${record.__resolved ? '' : ' is-unresolved'}`);
    item.dataset.clozeId = record.id;
    const quoteLength = Array.from(record.quote || '').length;
    const quote = element('button', 'cloze-card-quote', `挖空内容（${quoteLength} 字）`);
   quote.type = 'button';
    quote.setAttribute('aria-label', '跳转到这条挖空在正文中的位置');
    quote.title = '点击跳转到正文中的挖空位置';
   quote.addEventListener('click', () => jumpToRecord(record, '.cloze-answer,.cloze-gap'));
    const hint = element('p', 'cloze-card-hint', record.hint ? `提示：${record.hint}` : '没有提示');
    const grade = element('p', 'cloze-card-meta', `${record.__resolved ? '已定位' : '待修复'} · ${record.grade ? ({ remembered: '已记住', uncertain: '不确定', forgotten: '忘记' }[record.grade]) : '未复习'} · ${formatRecordDate(record.updatedAt)}`);
    const actions = element('div', 'cloze-card-actions');
    const jump = element('button', 'annotation-card-action', '跳转');
    const edit = element('button', 'annotation-card-action', '提示');
    const remove = element('button', 'annotation-card-action', '删除');
    jump.type = edit.type = remove.type = 'button';
    jump.addEventListener('click', () => jumpToRecord(record, '.cloze-answer,.cloze-gap'));
    edit.addEventListener('click', () => openClozeEditor(record));
    remove.addEventListener('click', async () => {
      if (!await confirmInApp('删除后无法从当前浏览器恢复这条挖空。', { title: '删除挖空', confirmText: '删除' })) return;
      model.clozes = model.clozes.filter(itemValue => itemValue.id !== record.id);
      persistRecordSet('clozes', model.clozes);
      renderReadingDecorations();
      renderClozeList();
      toast('挖空已删除');
    });
    actions.append(jump, edit, remove);
    item.append(quote, hint, grade, actions);
    list.append(item);
  }
}
function setAnnotationEditorColor(color) {
  const selected = annotationColors.has(color) ? color : 'yellow';
  document.querySelectorAll('[data-annotation-color]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.annotationColor === selected)));
  $('#annotation-form').dataset.color = selected;
}
function closeAnnotationEditor() {
  $('#annotation-form').hidden = true;
  $('#annotation-list').hidden = false;
  $('#annotation-error').textContent = '';
  model.pendingSelection = null;
  model.editingAnnotationId = null;
}
function openAnnotationEditor(record = null, anchor = null) {
  if (!model.current) { toast('请先打开一篇文档'); return; }
  hideSelectionToolbar(false);
  dismissToast();
  model.editingAnnotationId = record?.id || null;
  model.pendingSelection = anchor;
  $('#annotation-error').textContent = '';
  $('#annotation-list').hidden = true;
  $('#annotation-form').hidden = false;
  $('#annotation-quote').textContent = displayQuote(record?.quote || anchor?.quote || '');
  $('#annotation-note').value = record?.note || '';
  setAnnotationEditorColor(record?.color || 'yellow');
  const dialog = $('#annotation-dialog');
  if (!dialog.open) dialog.showModal();
  $('#annotation-note').focus();
}
function openAnnotationDialog() {
  if (!model.current) { toast('请先打开一篇文档'); return; }
  if (model.review.active) return;
  hideSelectionToolbar();
  dismissToast();
  closeAnnotationEditor();
  renderAnnotationList();
  $('#annotation-dialog').showModal();
}
function saveAnnotation() {
  if (!model.current) return;
  const note = $('#annotation-note').value.trim();
  const color = $('#annotation-form').dataset.color || 'yellow';
  if (model.editingAnnotationId) {
    const record = model.annotations.find(item => item.id === model.editingAnnotationId);
    if (record) { record.note = note; record.color = color; record.updatedAt = new Date().toISOString(); }
  } else if (model.pendingSelection) {
    if (model.annotations.length >= 10000) { $('#annotation-error').textContent = '标注数量已达到 10,000 条上限'; return; }
    model.annotations.push(createAnnotationRecord(model.pendingSelection, color, note));
  } else {
    $('#annotation-error').textContent = '请先从正文中选择文字';
    return;
  }
  persistRecordSet('annotations', model.annotations);
  closeAnnotationEditor();
  renderReadingDecorations();
  renderAnnotationList();
  toast('标注已保存');
}
function openClozeEditor(record = null, anchor = null) {
  if (!model.current) { toast('请先打开一篇文档'); return; }
  hideSelectionToolbar(false);
  dismissToast();
  model.editingClozeId = record?.id || null;
  model.pendingSelection = anchor;
  $('#cloze-error').textContent = '';
  $('#cloze-list').hidden = true;
  $('#cloze-form').hidden = false;
  $('#cloze-quote').textContent = displayQuote(record?.quote || anchor?.quote || '');
  $('#cloze-hint').value = record?.hint || '';
  const dialog = $('#cloze-dialog');
  if (!dialog.open) dialog.showModal();
  $('#cloze-hint').focus();
}
function closeClozeEditor() {
  $('#cloze-form').hidden = true;
  $('#cloze-list').hidden = false;
  $('#cloze-error').textContent = '';
  model.pendingSelection = null;
  model.editingClozeId = null;
}
function openClozeDialog() {
  if (!model.current) { toast('请先打开一篇文档'); return; }
  if (model.review.active) { stopClozeReview(); return; }
  hideSelectionToolbar();
  dismissToast();
  closeClozeEditor();
  renderClozeList();
  $('#cloze-dialog').showModal();
}
function saveCloze() {
  if (!model.current) return;
  const hint = $('#cloze-hint').value.trim();
  if (model.editingClozeId) {
    const record = model.clozes.find(item => item.id === model.editingClozeId);
    if (record) { record.hint = hint; record.updatedAt = new Date().toISOString(); }
  } else if (model.pendingSelection) {
    if (model.clozes.length >= 10000) { $('#cloze-error').textContent = '挖空数量已达到 10,000 条上限'; return; }
    model.clozes.push(createClozeRecord(model.pendingSelection, hint));
  } else {
    $('#cloze-error').textContent = '请先从正文中选择文字';
    return;
  }
  persistRecordSet('clozes', model.clozes);
  closeClozeEditor();
  renderReadingDecorations();
  renderClozeList();
  toast('挖空已保存');
}
function clearBrowserSelection() {
  const selection = window.getSelection();
  if (selection) selection.removeAllRanges();
}
function isSelectionEditorOpen() {
  return !$('#annotation-form').hidden || !$('#cloze-form').hidden;
}
function hideSelectionToolbar(clear = true) {
  clearTimeout(selectionTimer);
  $('#selection-toolbar').hidden = true;
  if (clear) model.pendingSelection = null;
}
function queueSelectionCapture(delay = 0) {
  clearTimeout(selectionTimer);
  selectionTimer = setTimeout(captureSelection, delay);
}
function captureSelection() {
  if (model.review.active) { hideSelectionToolbar(); return; }
  if (isSelectionEditorOpen()) return;
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) { hideSelectionToolbar(); return; }
  const range = selection.getRangeAt(0);
  const anchor = selectionAnchor(range);
  if (!anchor) { hideSelectionToolbar(); return; }
  model.pendingSelection = anchor;
  const toolbar = $('#selection-toolbar');
  toolbar.hidden = false;
  const rect = range.getBoundingClientRect();
  const width = toolbar.offsetWidth;
  const left = Math.min(Math.max(8, rect.left + (rect.width - width) / 2), Math.max(8, window.innerWidth - width - 8));
  const top = rect.top - toolbar.offsetHeight - 10;
  toolbar.style.left = `${left}px`;
  toolbar.style.top = `${Math.max(8, top < 8 ? rect.bottom + 10 : top)}px`;
}
function saveDirectHighlight(color) {
  if (!model.pendingSelection || !model.current) return;
  if (model.annotations.length >= 10000) { toast('标注数量已达到 10,000 条上限'); return; }
  model.annotations.push(createAnnotationRecord(model.pendingSelection, color, ''));
  persistRecordSet('annotations', model.annotations);
  hideSelectionToolbar();
  clearBrowserSelection();
  renderReadingDecorations();
  toast(`${annotationColorLabels[color]}高亮已保存`);
}
function currentReviewCloze() {
  const id = model.review.queue[model.review.index];
  return model.clozes.find(record => record.id === id) || null;
}
function updateClozeReviewUi() {
  const current = currentReviewCloze();
  const hasQueue = model.review.queue.length > 0;
  $('#cloze-review-progress').textContent = current ? `${model.review.index + 1} / ${model.review.queue.length} · ${displayQuote(current.quote).slice(0, 32)}` : '没有可复习的挖空';
  $('#cloze-reveal').disabled = !current || model.review.revealed.has(current.id);
  document.querySelectorAll('[data-cloze-grade]').forEach(button => { button.disabled = !current || !model.review.revealed.has(current.id); });
  $('#cloze-next').disabled = !hasQueue;
}
function focusCurrentCloze() {
  const current = currentReviewCloze();
  if (!current) return;
  requestAnimationFrame(() => {
    const target = article.querySelector(`.cloze-gap[data-cloze-id="${CSS.escape(current.id)}"]`);
    if (!target) return;
    target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    target.focus({ preventScroll: true });
  });
}
function syncReviewMode() {
  const active = model.review.active;
  $('#annotation-button').disabled = active;
  $('#find-button').disabled = active;
  if (active) { hideSelectionToolbar(); closeFind(); }
  $('#cloze-review-bar').hidden = !active;
}
function resetClozeReview() {
  model.review = { active: false, queue: [], index: 0, revealed: new Set() };
  $('#cloze-review-bar').hidden = true;
  $('#annotation-button').disabled = false;
  $('#find-button').disabled = false;
}
function stopClozeReview(showToast = false) {
  const wasActive = model.review.active;
  resetClozeReview();
  renderReadingDecorations();
  if (showToast && wasActive) toast('已退出回忆模式');
}
function startClozeReview(retry = false) {
  if (!model.current) { toast('请先打开一篇文档'); return; }
  const queue = model.clozes.filter(record => record.__resolved && (!retry || record.grade === 'forgotten' || record.grade === 'uncertain')).map(record => record.id);
  if (!queue.length) { toast(retry ? '暂无需要重练的错项' : '暂无可复习的挖空'); return; }
  model.review = { active: true, queue, index: 0, revealed: new Set() };
  $('#cloze-dialog').close();
  syncReviewMode();
  renderReadingDecorations();
  updateClozeReviewUi();
  focusCurrentCloze();
}
function advanceClozeReview() {
  if (!model.review.active) return;
  if (model.review.index >= model.review.queue.length - 1) {
    stopClozeReview();
    toast('本轮回忆完成');
    return;
  }
  model.review.index += 1;
  model.review.revealed.clear();
  renderReadingDecorations();
  updateClozeReviewUi();
  focusCurrentCloze();
}
function revealCurrentCloze() {
  const current = currentReviewCloze();
  if (!current) return;
  model.review.revealed.add(current.id);
  renderReadingDecorations();
  updateClozeReviewUi();
  document.querySelector('[data-cloze-grade="remembered"]')?.focus();
}
function gradeCurrentCloze(grade) {
  const current = currentReviewCloze();
  if (!current || !model.review.revealed.has(current.id)) return;
  current.grade = grade;
  current.updatedAt = new Date().toISOString();
  persistRecordSet('clozes', model.clozes);
  advanceClozeReview();
}
function showFolderDialog() { $('#folder-error').textContent = ''; $('#folder-dialog').showModal(); $('#folder-path').focus(); }
$('#add-folder').addEventListener('click', showFolderDialog);
$('#empty-add').addEventListener('click', showFolderDialog);
$('#folder-form').addEventListener('submit', async event => {
  event.preventDefault();
  const button = event.currentTarget.querySelector('[type=submit]');
  button.disabled = true;
  button.textContent = '正在读取…';
  try {
    const folder = $('#folder-path').value.trim().replace(/^"|"$/g, '');
    await api('roots', { path: folder });
    $('#folder-dialog').close();
    await refreshLibrary();
    toast('文件夹已添加，文档会自动更新');
    if (!model.current && model.files.length) await openDocument(model.files[0].id);
  } catch (error) { $('#folder-error').textContent = error.message; }
  finally { button.disabled = false; button.textContent = '添加并读取'; }
});

function compareLibraryEntries(a, b) {
  const order = ['name-asc', 'name-desc', 'time-desc', 'time-asc'].includes(model.sortOrder) ? model.sortOrder : 'name-asc';
  const nameResult = String(a.name || '').localeCompare(String(b.name || ''), 'zh-CN');
  const pathResult = String(a.relativePath || a.fullPath || a.path || '').localeCompare(String(b.relativePath || b.fullPath || b.path || ''), 'zh-CN');
  if (order === 'name-asc') return nameResult || pathResult;
  if (order === 'name-desc') return -nameResult || -pathResult;
  const aModified = Number(a.modified ?? a.latestModified) || 0;
  const bModified = Number(b.modified ?? b.latestModified) || 0;
  const timeResult = order === 'time-desc' ? bModified - aModified : aModified - bModified;
  return timeResult || nameResult || pathResult;
}

function sortFiles(files) {
  return [...files].sort(compareLibraryEntries);
}

function sortFolders(folders) {
  return [...folders].sort(compareLibraryEntries);
}

function getFolderKeys(files) {
  const keys = new Set(model.roots.map(root => `root:${root.id}`));
  for (const file of files) {
    const parts = file.relativePath.split(/[/\\]/);
    for (let i = 0; i < parts.length - 1; i++) keys.add(`dir:${file.rootId}:${parts.slice(0, i + 1).join('/')}`);
  }
  return [...keys];
}

function updateFolderToggleButton(query, folderKeys) {
  const button = $('#folder-toggle-all');
  const label = $('#folder-toggle-all-label');
  const disabled = Boolean(query) || !folderKeys.length;
  const allExpanded = folderKeys.length > 0 && folderKeys.every(key => !model.collapsedFolders.has(key));
  const action = allExpanded ? '全部折叠' : '全部展开';
  button.disabled = disabled;
  label.textContent = action;
  button.title = query ? '搜索时目录已自动展开' : action;
  button.setAttribute('aria-label', action);
  button.setAttribute('aria-expanded', String(allExpanded));
}

function toggleAllFolders() {
  const query = $('#file-query').value.trim();
  if (query) return;
  const folderKeys = getFolderKeys(model.files.filter(file => !model.hiddenFiles.includes(file.id)));
  const shouldExpand = folderKeys.some(key => model.collapsedFolders.has(key));
  for (const key of folderKeys) {
    if (shouldExpand) model.collapsedFolders.delete(key);
    else model.collapsedFolders.add(key);
  }
  saveCollapsedFolders();
  renderLibrary();
}

$('#folder-toggle-all').addEventListener('click', toggleAllFolders);

async function hideDocument(id) {
  const file = model.files.find(f => f.id === id);
  if (!file) return;
  if (!model.hiddenFiles.includes(id)) {
    model.hiddenFiles.push(id);
  }
  await api('hidden', { hidden: model.hiddenFiles }).catch(() => {});
  renderLibrary();
  toast(`已隐藏《${file.name.replace(/\.(md|mdown|markdown)$/i, '')}》（原文件未删除）`, {
    text: '撤销',
    onClick: () => unhideDocument(id)
  });
}

async function unhideDocument(id) {
  model.hiddenFiles = model.hiddenFiles.filter(h => h !== id);
  await api('hidden', { hidden: model.hiddenFiles }).catch(() => {});
  renderLibrary();
  renderHiddenDialog();
  toast('已恢复展示文档');
}

async function restoreAllHidden() {
  model.hiddenFiles = [];
  await api('hidden', { hidden: [] }).catch(() => {});
  renderLibrary();
  $('#hidden-dialog').close();
  toast('已恢复所有隐藏文档');
}

function renderHiddenDialog() {
  const list = $('#hidden-list');
  list.replaceChildren();
  const hiddenDocs = model.files.filter(f => model.hiddenFiles.includes(f.id));
  if (!hiddenDocs.length) {
    list.append(element('p', 'library-empty', '暂无已隐藏的文档'));
    $('#restore-all-hidden').disabled = true;
    return;
  }
  $('#restore-all-hidden').disabled = false;
  for (const doc of hiddenDocs) {
    const row = element('div', 'hidden-item-row');
    const info = element('div', 'hidden-item-info');
    info.append(
      element('strong', '', doc.name.replace(/\.(md|mdown|markdown)$/i, '')),
      element('small', '', doc.relativePath)
    );
    const restoreBtn = element('button', 'library-tool-btn', '恢复展示');
    restoreBtn.addEventListener('click', () => unhideDocument(doc.id));
    row.append(info, restoreBtn);
    list.append(row);
  }
}

async function removeRootFolder(root) {
  const ok = await confirmInApp(`确定从阅读器移除文件夹“${root.name}”吗？\n\n提示：本地源文件完整保留，不会被删除。`, { title: '移除文档文件夹', confirmText: '移除' });
  if (!ok) return;
  try {
    await api('roots/remove', { id: root.id });
    toast(`已从阅读器移除文件夹“${root.name}”`);
    if (model.current && model.current.rootId === root.id) {
      model.current = null;
      tools.sync();
      model.annotations = [];
      model.clozes = [];
      resetClozeReview();
      updateReadingCounts();
      $('#document-view').hidden = true;
      $('#empty-state').hidden = false;
      $('#toc').replaceChildren();
      $('#breadcrumb').textContent = '你的私人阅读空间';
    }
    await refreshLibrary();
  } catch (err) {
    toast(`移除失败：${err.message}`);
  }
}

function createFolderTreeNode(name, fullPath) {
  return {
    name,
    fullPath,
    subfolders: new Map(),
    files: [],
    totalCount: 0,
    latestModified: 0
  };
}

function ensureDocumentVisible(id) {
  const file = model.files.find(f => f.id === id);
  if (!file) return;
  let changed = false;
  const rootKey = 'root:' + file.rootId;
  if (model.collapsedFolders.has(rootKey)) {
    model.collapsedFolders.delete(rootKey);
    changed = true;
  }
  const parts = file.relativePath.split(/[/\\]/);
  for (let i = 0; i < parts.length - 1; i++) {
    const dirPath = parts.slice(0, i + 1).join('/');
    const folderKey = 'dir:' + file.rootId + ':' + dirPath;
    if (model.collapsedFolders.has(folderKey)) {
      model.collapsedFolders.delete(folderKey);
      changed = true;
    }
  }
  if (changed) saveCollapsedFolders();
}

function renderLibrary() {
  const query = $('#file-query').value.trim().toLocaleLowerCase();
  const visible = model.files.filter(file => {
    if (model.hiddenFiles.includes(file.id)) return false;
    return file.relativePath.toLocaleLowerCase().includes(query) || file.name.toLocaleLowerCase().includes(query);
  });
  $('#file-count').textContent = `${visible.length} 篇`;
  updateFolderToggleButton(query, getFolderKeys(model.files.filter(file => !model.hiddenFiles.includes(file.id))));

  const hiddenCount = model.hiddenFiles.filter(id => model.files.some(f => f.id === id)).length;
  const hiddenToggle = $('#hidden-toggle');
  if (hiddenCount > 0) {
    hiddenToggle.hidden = false;
    $('#hidden-count').textContent = String(hiddenCount);
  } else {
    hiddenToggle.hidden = true;
  }

  const sortLabels = {
    'name-asc': '名称 ↑',
    'name-desc': '名称 ↓',
    'time-desc': '时间 ↓',
    'time-asc': '时间 ↑'
  };
  $('#sort-label').textContent = sortLabels[model.sortOrder] || '排序';
  $('#sort-button').title = '排序 · ' + $('#sort-label').textContent;

  const list = $('#file-list');
  list.replaceChildren();

  const rootModified = new Map();
  for (const file of visible) rootModified.set(file.rootId, Math.max(rootModified.get(file.rootId) || 0, Number(file.modified) || 0));
  const sortedRoots = sortFolders(model.roots.map(root => ({ ...root, latestModified: rootModified.get(root.id) || 0 })));

  for (const root of sortedRoots) {
    const rootFiles = visible.filter(file => file.rootId === root.id);
    if (query && !rootFiles.length) continue;

    const rootTree = createFolderTreeNode(root.name, '');
    for (const file of rootFiles) {
      const parts = file.relativePath.split(/[/\\]/);
      let curr = rootTree;
      for (let i = 0; i < parts.length - 1; i++) {
        const seg = parts[i];
        const segPath = parts.slice(0, i + 1).join('/');
        if (!curr.subfolders.has(seg)) {
          curr.subfolders.set(seg, createFolderTreeNode(seg, segPath));
        }
        curr = curr.subfolders.get(seg);
      }
      curr.files.push(file);
    }

    const calcCounts = (node) => {
      let count = node.files.length;
      let latestModified = node.files.reduce((latest, file) => Math.max(latest, Number(file.modified) || 0), 0);
      for (const sub of node.subfolders.values()) {
        count += calcCounts(sub);
        latestModified = Math.max(latestModified, sub.latestModified);
      }
      node.totalCount = count;
      node.latestModified = latestModified;
      return count;
    };
    calcCounts(rootTree);

    const rootContainer = element('div', 'tree-folder root-folder');
    const rootKey = 'root:' + root.id;
    const isRootCollapsed = !query && model.collapsedFolders.has(rootKey);

    const rootRow = element('div', 'folder-row');
    rootRow.style.setProperty('--depth', '0');
    rootRow.title = root.path;
    rootRow.setAttribute('aria-expanded', String(!isRootCollapsed));

    const toggleIcon = element('span', 'folder-toggle-icon');
    toggleIcon.append(svgIcon('chevron'));
    const typeIcon = element('span', 'folder-type-icon');
    typeIcon.append(svgIcon(isRootCollapsed ? 'folderClosed' : 'folderOpen'));
    const title = element('span', 'folder-title', root.name);
    const badge = element('span', 'folder-count-badge', `${rootTree.totalCount} 篇`);
    const removeBtn = element('button', 'folder-remove-btn', '✕');
    removeBtn.title = '从阅读器移除文件夹（不删除源文件）';
    removeBtn.setAttribute('aria-label', `移除文件夹 ${root.name}`);
    removeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      removeRootFolder(root);
    });

    rootRow.append(toggleIcon, typeIcon, title, badge, removeBtn);
    rootRow.addEventListener('click', () => {
      if (model.collapsedFolders.has(rootKey)) {
        model.collapsedFolders.delete(rootKey);
      } else {
        model.collapsedFolders.add(rootKey);
      }
      saveCollapsedFolders();
      renderLibrary();
    });

    rootContainer.append(rootRow);

    const childrenContainer = element('div', 'tree-children');
    if (isRootCollapsed) childrenContainer.hidden = true;

    const renderNodeContents = (node, parentEl, depth) => {
      const sortedSubs = sortFolders([...node.subfolders.values()]);
      for (const sub of sortedSubs) {
        const subKey = 'dir:' + root.id + ':' + sub.fullPath;
        const isSubCollapsed = !query && model.collapsedFolders.has(subKey);

        const subContainer = element('div', 'tree-folder sub-folder');
        const subRow = element('div', 'folder-row');
        subRow.style.setProperty('--depth', String(depth));
        subRow.title = sub.fullPath;
        subRow.setAttribute('aria-expanded', String(!isSubCollapsed));

        const subToggle = element('span', 'folder-toggle-icon');
        subToggle.append(svgIcon('chevron'));
        const subType = element('span', 'folder-type-icon');
        subType.append(svgIcon(isSubCollapsed ? 'folderClosed' : 'folderOpen'));
        const subTitle = element('span', 'folder-title', sub.name);
        const subBadge = element('span', 'folder-count-badge', String(sub.totalCount));

        subRow.append(subToggle, subType, subTitle, subBadge);
        subRow.addEventListener('click', () => {
          if (model.collapsedFolders.has(subKey)) {
            model.collapsedFolders.delete(subKey);
          } else {
            model.collapsedFolders.add(subKey);
          }
          saveCollapsedFolders();
          renderLibrary();
        });

        subContainer.append(subRow);

        const subChildren = element('div', 'tree-children');
        if (isSubCollapsed) subChildren.hidden = true;
        renderNodeContents(sub, subChildren, depth + 1);
        subContainer.append(subChildren);

        parentEl.append(subContainer);
      }

      const sortedFiles = sortFiles(node.files);
      for (const file of sortedFiles) {
        const fileItem = element('div', 'file-item');
        fileItem.style.setProperty('--depth', String(depth));
        fileItem.setAttribute('aria-current', String(file.id === model.current?.id));
        fileItem.title = file.path;
        fileItem.tabIndex = 0;
        fileItem.addEventListener('keydown', event => {
          if (event.target === fileItem && event.key === 'Enter') openDocument(file.id);
        });

        const icon = element('span', 'file-icon');
        icon.append(svgIcon('file'));

        const text = element('div', 'file-text');
        text.append(element('strong', '', file.name.replace(/\.(md|mdown|markdown)$/i, '')));
        if (query && file.relativePath !== file.name) {
          text.append(element('small', '', file.relativePath));
        }

        const hideBtn = element('button', 'file-action-btn', '✕');
        hideBtn.title = '从列表中隐藏（不删除源文件）';
        hideBtn.setAttribute('aria-label', `隐藏文档 ${file.name}`);
        hideBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          hideDocument(file.id);
        });

        fileItem.append(icon, text, hideBtn);
        fileItem.addEventListener('click', () => openDocument(file.id));
        parentEl.append(fileItem);
      }
    };

    renderNodeContents(rootTree, childrenContainer, 1);
    rootContainer.append(childrenContainer);

    if (!rootFiles.length) {
      childrenContainer.append(element('p', 'library-empty', '这个文件夹中还没有 Markdown 文档。'));
    }

    list.append(rootContainer);
  }

  if (!model.roots.length) list.append(element('p', 'library-empty', '添加文件夹，让分散的手册在这里相遇。'));
  else if (query && !visible.length) list.append(element('p', 'library-empty', '没有匹配的文件。'));
}

$('#file-query').addEventListener('input', renderLibrary);
$('#sort-button').addEventListener('click', event => {
  event.stopPropagation();
  const menu = $('#sort-menu');
  const expanded = !menu.hidden;
  menu.hidden = expanded;
  $('#sort-button').setAttribute('aria-expanded', String(!expanded));
});
document.addEventListener('click', event => {
  if (!event.target.closest('.sort-menu-container')) {
    $('#sort-menu').hidden = true;
    $('#sort-button').setAttribute('aria-expanded', 'false');
  }
});
$('#sort-menu').addEventListener('click', event => {
  const btn = event.target.closest('[data-sort]');
  if (!btn) return;
  const sort = btn.dataset.sort;
  model.sortOrder = sort;
  saveBrowserPreference('moye_sort_order', sort);
  $('#sort-menu').querySelectorAll('[data-sort]').forEach(b => b.classList.toggle('active', b.dataset.sort === sort));
  $('#sort-menu').hidden = true;
  $('#sort-button').setAttribute('aria-expanded', 'false');
  renderLibrary();
});
$('#hidden-toggle').addEventListener('click', () => {
  renderHiddenDialog();
  $('#hidden-dialog').showModal();
});
$('#restore-all-hidden').addEventListener('click', restoreAllHidden);

function capturePosition() {
  if (!model.current) return null;
  const top = pane.getBoundingClientRect().top;
  const blocks = [...article.querySelectorAll('[data-block],h1,h2,h3,h4,h5,h6')];
  const block = blocks.find(node => node.getBoundingClientRect().bottom > top + 20);
  const headings = [...article.querySelectorAll('h1,h2,h3,h4,h5,h6')];
  const heading = headings.filter(node => node.getBoundingClientRect().top <= top + 80).at(-1) || headings[0];
  return { id: model.current.id, anchor: heading?.id || '', quote: block?.textContent.trim().slice(0, 250) || '', offset: block ? block.getBoundingClientRect().top - top : 0, ratio: Math.max(0, Math.min(1, pane.scrollTop / Math.max(1, pane.scrollHeight - pane.clientHeight))) };
}
function restorePosition(position) {
  if (!position) { pane.scrollTop = 0; return; }
  const blocks = [...article.querySelectorAll('[data-block],h1,h2,h3,h4,h5,h6')];
  const matches = position.quote ? blocks.filter(node => node.textContent.trim().slice(0, 250) === position.quote) : [];
  const block = matches.length === 1 ? matches[0] : null;
  const heading = position.anchor ? document.getElementById(position.anchor) : null;
  if (block) pane.scrollTop += block.getBoundingClientRect().top - pane.getBoundingClientRect().top - position.offset;
  else if (heading && article.contains(heading)) pane.scrollTop += heading.getBoundingClientRect().top - pane.getBoundingClientRect().top - 24;
  else pane.scrollTop = position.ratio * (pane.scrollHeight - pane.clientHeight);
}
async function persistPosition(position = capturePosition()) {
  if (!position || restoring) return;
  try { await api('progress', position); }
  catch (error) { $('#connection').textContent = `阅读进度未保存：${error.message}`; }
}
function updateProgress() {
  const ratio = pane.scrollTop / Math.max(1, pane.scrollHeight - pane.clientHeight);
  const percent = model.current && pane.scrollHeight <= pane.clientHeight ? 100 : Math.round(Math.max(0, Math.min(1, ratio)) * 100);
  $('#progress-label').textContent = `${percent}%`;
  $('#progress-fill').style.width = `${percent}%`;
  const top = pane.getBoundingClientRect().top;
  const heading = tools.headingAt(top + 120);
  tools.progress(percent, heading);
}
pane.addEventListener('scroll', () => {
  updateProgress();
  if (restoring) return;
  clearTimeout(progressTimer);
  progressTimer = setTimeout(() => persistPosition(), 350);
}, { passive: true });
window.addEventListener('pagehide', () => { clearTimeout(progressTimer); persistPosition(); });
document.addEventListener('visibilitychange', () => { if (document.hidden) persistPosition(); });

function goToAnchor(anchor) {
  let decoded;
  try { decoded = decodeURIComponent(anchor); } catch { decoded = anchor; }
  const target = document.getElementById(`md-${decoded}`) || document.getElementById(decoded);
  if (!target || !article.contains(target)) { toast('文档中没有找到该章节'); return; }
  pane.scrollTop += target.getBoundingClientRect().top - pane.getBoundingClientRect().top - 24;
  document.body.classList.remove('toc-mobile');
  updateProgress();
}
function renderToc(headings) {
  $('#toc').replaceChildren();
  for (const heading of headings) {
    const link = element('a', '', heading.text);
    link.href = `#${encodeURIComponent(heading.id)}`;
    link.dataset.level = heading.level;
    link.dataset.anchor = heading.id;
    link.addEventListener('click', event => { event.preventDefault(); goToAnchor(heading.id); });
    $('#toc').append(link);
  }
  if (!headings.length) $('#toc').append(element('p', 'library-empty', '本篇没有章节标题'));
}
const DIAGRAM_MIN_SCALE = 0.1;
const DIAGRAM_MAX_SCALE = 4;
const DIAGRAM_ZOOM_STEP = 1.25;
// Inline diagrams never shrink below this just to fit the frame height; taller ones scroll instead.
const DIAGRAM_READABLE_SCALE = 0.6;
let diagramRenderRun = 0;
let diagramExportRun = 0;
let diagramResizeObserver;
let diagramResizeFrame = 0;
const pendingDiagramResizes = new Set();
// Mermaid configuration is global, so renders and exports take turns.
let mermaidLock = Promise.resolve();
function withMermaid(task) {
  const run = mermaidLock.then(task, task);
  mermaidLock = run.catch(() => {});
  return run;
}
function diagramConfig(mode) {
  return { startOnLoad: false, securityLevel: 'strict', theme: mode === 'dark' ? 'dark' : 'neutral', fontFamily: getComputedStyle(document.body).fontFamily, suppressErrorRendering: true, maxTextSize: 100000 };
}
// Mermaid 11 checks div.getBoundingClientRect().width === wrappingWidth strictly (#7794/#8608),
// skipping text wrap under fractional DPR or browser zoom (e.g. 200.000015px vs 200px).
async function renderMermaidSvg(mermaid, id, source) {
  const containerId = `d${id}`;
  const original = Element.prototype.getBoundingClientRect;
  Element.prototype.getBoundingClientRect = function (...args) {
    const rect = original.apply(this, args);
    if (
      this.localName === 'div' &&
      this.namespaceURI === 'http://www.w3.org/1999/xhtml' &&
      this.parentElement?.localName.toLowerCase() === 'foreignobject' &&
      this.style.whiteSpace === 'nowrap' &&
      /^\d+(?:\.\d+)?px$/.test(this.style.maxWidth) &&
      document.getElementById(containerId)?.contains(this)
    ) {
      const maxWidth = parseFloat(this.style.maxWidth);
      if (Math.abs(rect.width - maxWidth) < 0.5) return new DOMRect(rect.x, rect.y, maxWidth, rect.height);
    }
    return rect;
  };
  try { return await mermaid.render(id, source); }
  finally { Element.prototype.getBoundingClientRect = original; }
}
function clampDiagramScale(value) { return Math.min(DIAGRAM_MAX_SCALE, Math.max(DIAGRAM_MIN_SCALE, Math.round(value * 1000) / 1000)); }
function diagramNaturalSize(svg) {
  const box = svg.viewBox?.baseVal;
  if (box && box.width > 0 && box.height > 0) return { width: box.width, height: box.height };
  const rect = svg.getBoundingClientRect();
  return { width: Math.max(1, rect.width), height: Math.max(1, rect.height) };
}
function diagramFitScale(controller) {
  const { viewport, natural, figure } = controller;
  const style = getComputedStyle(viewport);
  const padX = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
  const padY = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
  const expanded = figure.classList.contains('is-expanded');
  const frameHeight = expanded ? viewport.clientHeight : parseFloat(style.maxHeight) || window.innerHeight * 0.68;
  const widthFit = Math.max(120, viewport.clientWidth - padX) / natural.width;
  const heightFit = Math.max(120, frameHeight - padY) / natural.height;
  // Expanded view shows the whole diagram (small ones may grow up to 2x); inline view never upscales.
  if (expanded) return clampDiagramScale(Math.min(2, widthFit, heightFit));
  return clampDiagramScale(Math.min(1, widthFit, Math.max(heightFit, Math.min(DIAGRAM_READABLE_SCALE, widthFit))));
}
function syncDiagramControls(controller) {
  controller.buttons.forEach(button => {
    const action = button.dataset.diagramAction;
    button.disabled = !controller.enabled || (action === 'zoom-out' && controller.scale <= DIAGRAM_MIN_SCALE) || (action === 'zoom-in' && controller.scale >= DIAGRAM_MAX_SCALE);
  });
  controller.output.textContent = `${Math.round(controller.scale * 100)}%`;
}
function applyDiagramZoom(controller, nextScale, { anchor = null, reset = false } = {}) {
  if (!controller.enabled || !controller.svg) return;
  const { viewport, canvas, svg, natural } = controller;
  const previous = controller.scale || 1;
  const rect = viewport.getBoundingClientRect();
  const offsetX = anchor ? anchor.clientX - rect.left : viewport.clientWidth / 2;
  const offsetY = anchor ? anchor.clientY - rect.top : viewport.clientHeight / 2;
  const contentX = viewport.scrollLeft + offsetX;
  const contentY = viewport.scrollTop + offsetY;
  controller.scale = clampDiagramScale(nextScale);
  const width = Math.round(natural.width * controller.scale);
  const height = Math.round(natural.height * controller.scale);
  svg.style.width = `${width}px`;
  svg.style.height = `${height}px`;
  svg.style.maxWidth = 'none';
  canvas.style.width = `${width}px`;
  syncDiagramControls(controller);
  if (reset) { viewport.scrollTo({ left: 0, top: 0, behavior: 'auto' }); return; }
  // Keep the point under the cursor (or the viewport center) in place while zooming.
  const ratio = controller.scale / previous;
  viewport.scrollLeft = contentX * ratio - offsetX;
  viewport.scrollTop = contentY * ratio - offsetY;
}
function fitDiagram(controller) {
  if (!controller?.enabled) return;
  controller.fitted = true;
  applyDiagramZoom(controller, diagramFitScale(controller), { reset: true });
}
function zoomDiagram(controller, nextScale, anchor) {
  controller.fitted = false;
  applyDiagramZoom(controller, nextScale, { anchor });
}
function setDiagramState(figure, state, message) {
  figure.dataset.diagramState = state;
  const status = figure.querySelector('.diagram-status');
  if (status) { status.textContent = message; status.hidden = state === 'rendered'; }
  const controller = figure.__diagramController;
  if (controller) { controller.enabled = state === 'rendered'; syncDiagramControls(controller); }
}
function showDiagramError(node, message, error) {
  const detail = String(error?.message || error?.str || '').trim().split('\n').slice(0, 6).join('\n');
  node.replaceChildren(element('p', 'diagram-error', message));
  if (detail) node.append(element('pre', 'diagram-error-detail', detail));
}
function setExpandedDiagram(controller, open) {
  if (!controller) return;
  if (open && expandedDiagram && expandedDiagram !== controller) setExpandedDiagram(expandedDiagram, false);
  controller.figure.classList.toggle('is-expanded', open);
  document.body.classList.toggle('diagram-expanded', open);
  expandedDiagram = open ? controller : null;
  requestAnimationFrame(() => {
    fitDiagram(controller);
    if (open) controller.viewport.focus({ preventScroll: true });
    else controller.expandButton.focus({ preventScroll: true });
  });
}
function observeDiagram(controller) {
  diagramResizeObserver ||= new ResizeObserver(entries => {
    for (const entry of entries) {
      const target = entry.target.closest('.diagram')?.__diagramController;
      if (!target?.fitted || !target.enabled) continue;
      // Inline frames grow with the diagram, so only width changes trigger a refit there.
      const width = Math.round(entry.contentRect.width);
      const height = target.figure.classList.contains('is-expanded') ? Math.round(entry.contentRect.height) : 0;
      if (width === target.observedWidth && height === target.observedHeight) continue;
      target.observedWidth = width;
      target.observedHeight = height;
      pendingDiagramResizes.add(target);
    }
    if (pendingDiagramResizes.size && !diagramResizeFrame) {
      // Defer layout writes out of the ResizeObserver callback to avoid loop notifications.
      diagramResizeFrame = requestAnimationFrame(() => {
        diagramResizeFrame = 0;
        const targets = [...pendingDiagramResizes];
        pendingDiagramResizes.clear();
        for (const target of targets) {
          if (target.fitted && target.enabled && target.viewport.isConnected) fitDiagram(target);
        }
      });
    }
  });
  diagramResizeObserver.observe(controller.viewport);
}
function createDiagramController(figure) {
  const viewport = figure.querySelector('.diagram-viewport');
  const canvas = figure.querySelector('.diagram-canvas');
  const svg = canvas?.querySelector('svg');
  if (!viewport || !canvas || !svg) return null;
  const existing = figure.__diagramController;
  if (existing) {
    // Re-render (e.g. theme change): reuse listeners, swap in the new SVG.
    Object.assign(existing, { svg, natural: diagramNaturalSize(svg), enabled: true });
    fitDiagram(existing);
    return existing;
  }
  const controller = { figure, viewport, canvas, svg, natural: diagramNaturalSize(svg), output: figure.querySelector('.diagram-scale'), buttons: [...figure.querySelectorAll('[data-diagram-action]')], expandButton: figure.querySelector('[data-diagram-action="expand"]'), enabled: true, fitted: true, scale: 1, dragging: false, dragX: 0, dragY: 0, scrollX: 0, scrollY: 0 };
  figure.__diagramController = controller;
  diagramControllers.push(controller);
  syncDiagramControls(controller);
  controller.buttons.forEach(button => button.addEventListener('click', () => {
    const action = button.dataset.diagramAction;
    if (action === 'zoom-in') zoomDiagram(controller, controller.scale * DIAGRAM_ZOOM_STEP);
    else if (action === 'zoom-out') zoomDiagram(controller, controller.scale / DIAGRAM_ZOOM_STEP);
    else if (action === 'fit') fitDiagram(controller);
    else if (action === 'expand') setExpandedDiagram(controller, !figure.classList.contains('is-expanded'));
    else if (action === 'export-svg' || action === 'export-png') exportDiagram(controller, action.slice(7));
  }));
  viewport.addEventListener('keydown', event => {
    if (event.key === 'Escape' && figure.classList.contains('is-expanded')) { event.preventDefault(); setExpandedDiagram(controller, false); return; }
    if (!controller.enabled) return;
    if (event.key === '+' || event.key === '=') { event.preventDefault(); zoomDiagram(controller, controller.scale * DIAGRAM_ZOOM_STEP); }
    else if (event.key === '-') { event.preventDefault(); zoomDiagram(controller, controller.scale / DIAGRAM_ZOOM_STEP); }
    else if (event.key === '0') { event.preventDefault(); fitDiagram(controller); }
    else if (event.key === '1') { event.preventDefault(); zoomDiagram(controller, 1); }
  });
  viewport.addEventListener('wheel', event => {
    if (!controller.enabled || (!event.ctrlKey && !event.metaKey)) return;
    event.preventDefault();
    // Proportional zoom: smooth for trackpad pinch (small deltas), ~20% per mouse wheel notch.
    const delta = event.deltaY * (event.deltaMode === 1 ? 33 : event.deltaMode === 2 ? 400 : 1);
    zoomDiagram(controller, controller.scale * Math.exp(-Math.max(-120, Math.min(120, delta)) * 0.0025), event);
  }, { passive: false });
  viewport.addEventListener('pointerdown', event => {
    if (!controller.enabled || event.button !== 0 || event.pointerType === 'touch') return;
    controller.dragging = true;
    controller.dragX = event.clientX;
    controller.dragY = event.clientY;
    controller.scrollX = viewport.scrollLeft;
    controller.scrollY = viewport.scrollTop;
    viewport.classList.add('is-dragging');
    viewport.setPointerCapture(event.pointerId);
    event.preventDefault();
  });
  viewport.addEventListener('pointermove', event => {
    if (!controller.dragging) return;
    viewport.scrollLeft = controller.scrollX - (event.clientX - controller.dragX);
    viewport.scrollTop = controller.scrollY - (event.clientY - controller.dragY);
  });
  const stopDragging = event => {
    if (!controller.dragging) return;
    controller.dragging = false;
    viewport.classList.remove('is-dragging');
    if (viewport.hasPointerCapture(event.pointerId)) viewport.releasePointerCapture(event.pointerId);
  };
  viewport.addEventListener('pointerup', stopDragging);
  viewport.addEventListener('pointercancel', stopDragging);
  viewport.addEventListener('dblclick', () => fitDiagram(controller));
  // Two-finger pinch zoom on touch screens; one-finger panning stays native scrolling.
  let pinch = null;
  const touchDistance = touches => Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY) || 1;
  viewport.addEventListener('touchstart', event => {
    if (controller.enabled && event.touches.length === 2) pinch = { distance: touchDistance(event.touches), scale: controller.scale };
  }, { passive: true });
  viewport.addEventListener('touchmove', event => {
    if (!pinch || event.touches.length !== 2) return;
    event.preventDefault();
    const [a, b] = event.touches;
    zoomDiagram(controller, pinch.scale * touchDistance(event.touches) / pinch.distance, { clientX: (a.clientX + b.clientX) / 2, clientY: (a.clientY + b.clientY) / 2 });
  }, { passive: false });
  const endPinch = event => { if (event.touches.length < 2) pinch = null; };
  viewport.addEventListener('touchend', endPinch);
  viewport.addEventListener('touchcancel', endPinch);
  observeDiagram(controller);
  fitDiagram(controller);
  return controller;
}
function renderDiagrams(sequence, options = {}) { return withMermaid(() => renderDiagramsNow(sequence, options)); }
async function renderDiagramsNow(sequence, { rerender = false } = {}) {
  if (!rerender) {
    diagramControllers = [];
    expandedDiagram = null;
    document.body.classList.remove('diagram-expanded');
    diagramResizeObserver?.disconnect();
    if (diagramResizeFrame) { cancelAnimationFrame(diagramResizeFrame); diagramResizeFrame = 0; }
    pendingDiagramResizes.clear();
  }
  const nodes = [...article.querySelectorAll('[data-mermaid]')];
  if (!nodes.length) return;
  const run = ++diagramRenderRun;
  const stale = () => sequence !== model.loadSequence || run !== diagramRenderRun;
  try {
    mermaidPromise ||= import('/vendor/mermaid/mermaid.esm.min.mjs').then(module => module.default);
    const mermaid = await mermaidPromise;
    // Mermaid measures label text while laying out; wait for page fonts so boxes match the final glyphs.
    await document.fonts?.ready;
    if (stale()) return;
    const mode = document.documentElement.dataset.mode === 'dark' ? 'dark' : 'light';
    mermaid.initialize(diagramConfig(mode));
    article.dataset.diagramMode = mode;
    for (let i = 0; i < nodes.length; i++) {
      if (stale()) return;
      const node = nodes[i];
      const figure = node.closest('.diagram');
      try {
        const result = await renderMermaidSvg(mermaid, `diagram-${sequence}-${run}-${i}`, node.dataset.mermaid);
        if (stale()) return;
        node.innerHTML = result.svg;
        setDiagramState(figure, 'rendered', '已渲染');
      } catch (error) {
        if (stale()) return;
        showDiagramError(node, '图形暂时无法渲染，可展开下方源码查看。', error);
        setDiagramState(figure, 'error', '图形语法或渲染失败，已保留源码');
      }
    }
  } catch {
    for (const node of nodes) {
      const figure = node.closest('.diagram');
      node.replaceChildren(element('p', 'diagram-error', '图形组件无法加载，可展开下方源码查看。'));
      setDiagramState(figure, 'error', '图形组件无法加载，已保留源码');
    }
    mermaidPromise = null;
    return;
  }
  for (const figure of article.querySelectorAll('.diagram[data-diagram-state="rendered"]')) createDiagramController(figure);
}
function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = element('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function diagramFileName(controller, extension) {
  const index = [...article.querySelectorAll('.diagram')].indexOf(controller.figure) + 1;
  const title = (model.current?.title || '图形').replace(/[\\/:*?"<>|\s]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || '图形';
  return `${title}-图${index}.${extension}`;
}
async function buildExportSvg(controller) {
  const source = controller.figure.querySelector('[data-mermaid]')?.dataset.mermaid;
  const mode = article.dataset.diagramMode === 'dark' ? 'dark' : 'light';
  const background = getComputedStyle(controller.viewport).backgroundColor;
  const text = await withMermaid(async () => {
    const mermaid = await mermaidPromise;
    // Plain SVG text labels (no foreignObject) keep the file portable and the PNG canvas untainted.
    mermaid.initialize({ ...diagramConfig(mode), htmlLabels: false, flowchart: { htmlLabels: false } });
    try { return (await mermaid.render(`diagram-export-${++diagramExportRun}`, source)).svg; }
    finally { mermaid.initialize(diagramConfig(mode)); }
  });
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  const svg = doc.documentElement;
  if (doc.querySelector('parsererror') || svg.localName !== 'svg') throw new Error('SVG 解析失败');
  const box = svg.viewBox.baseVal;
  const width = Math.ceil(box?.width || controller.natural.width);
  const height = Math.ceil(box?.height || controller.natural.height);
  svg.setAttribute('width', width);
  svg.setAttribute('height', height);
  svg.style.removeProperty('max-width');
  const rect = doc.createElementNS('http://www.w3.org/2000/svg', 'rect');
  rect.setAttribute('x', box?.x || 0);
  rect.setAttribute('y', box?.y || 0);
  rect.setAttribute('width', '100%');
  rect.setAttribute('height', '100%');
  rect.setAttribute('fill', background);
  svg.insertBefore(rect, svg.firstChild);
  return { markup: new XMLSerializer().serializeToString(svg), width, height };
}
async function exportDiagram(controller, format) {
  if (!controller.enabled) return;
  try {
    const { markup, width, height } = await buildExportSvg(controller);
    const svgBlob = new Blob([markup], { type: 'image/svg+xml;charset=utf-8' });
    if (format === 'svg') { downloadBlob(svgBlob, diagramFileName(controller, 'svg')); toast('已导出 SVG'); return; }
    const url = URL.createObjectURL(svgBlob);
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      const ratio = Math.min(3, Math.max(2, window.devicePixelRatio || 1));
      const canvas = element('canvas');
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
      const png = await new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('PNG 生成失败')), 'image/png'));
      downloadBlob(png, diagramFileName(controller, 'png'));
      toast('已导出 PNG');
    } finally { URL.revokeObjectURL(url); }
  } catch (error) { toast(`导出失败：${error.message}`); }
}
async function refreshDiagramTheme() {
  if (!model.current || !article.querySelector('[data-mermaid]')) return;
  const position = restoring ? null : capturePosition();
  await renderDiagrams(model.loadSequence, { rerender: true });
  if (position && !restoring) restorePosition(position);
}
async function openDocument(id, { refresh = false, hash = '', fromHistory = false } = {}) {
  const sequence = ++model.loadSequence;
  if (!refresh) { clearTimeout(progressTimer); await persistPosition(); }
  if (sequence !== model.loadSequence) return;
  if (model.review.active) resetClozeReview();
  hideSelectionToolbar();
  const position = refresh ? capturePosition() : null;
  model.loading = true;
  try {
    const data = await api(`document?id=${encodeURIComponent(id)}`);
    if (sequence !== model.loadSequence) return;
    restoring = true;
    model.current = data;
    loadReadingRecords(data.id);
    $('#empty-state').hidden = true;
    $('#document-view').hidden = false;
    article.innerHTML = data.html;
    article.querySelectorAll('table').forEach(table => { const wrapper = element('div', 'table-scroll'); wrapper.tabIndex = 0; wrapper.setAttribute('role', 'region'); wrapper.setAttribute('aria-label', '数据表格'); table.replaceWith(wrapper); wrapper.append(table); });
    $('#breadcrumb').textContent = data.relativePath.split(/[/\\]/).join('  ›  ');
    $('#breadcrumb').title = data.path;
    tools.sync(!refresh);
    $('#document-update').textContent = refresh ? '已同步最新内容' : '与源文件保持同步';
    document.title = `${data.title} · 鎏页`;
    renderToc(data.headings);
    ensureDocumentVisible(id);
    renderLibrary();
    document.body.classList.remove('library-mobile');
    if (!refresh && !fromHistory) history.pushState(null, '', `/?doc=${encodeURIComponent(id)}${hash ? `#${hash}` : ''}`);
    restorePosition(position || data.progress);
    await renderDiagrams(sequence);
    if (sequence !== model.loadSequence) return;
    renderReadingDecorations();
    await Promise.all([...article.querySelectorAll('img')].filter(img => !img.loading || img.loading !== 'lazy').map(img => img.decode().catch(() => {})));
    if (sequence !== model.loadSequence) return;
    if (hash) goToAnchor(hash); else restorePosition(position || data.progress);
    restoring = false;
    updateProgress();
    if (!$('#find-bar').hidden) searchDocument();
    await persistPosition();
    if (refresh) toast('源文档已更新，阅读位置已恢复');
  } catch (error) {
    if (sequence !== model.loadSequence) return;
    model.current = null;
    tools.sync();
    model.annotations = [];
    model.clozes = [];
    resetClozeReview();
    updateReadingCounts();
    article.replaceChildren(element('h1', '', '暂时无法打开文档'), element('p', '', error.message));
    $('#empty-state').hidden = true;
    $('#document-view').hidden = false;
    $('#toc').replaceChildren();
    $('#breadcrumb').textContent = '文档不可访问';
    $('#breadcrumb').title = '';
    renderLibrary();
    toast(error.message);
  } finally { if (sequence === model.loadSequence) { restoring = false; model.loading = false; } }
}
article.addEventListener('click', async event => {
  const diagramCopy = event.target.closest('.diagram-copy');
  if (diagramCopy) {
    try { await navigator.clipboard.writeText(diagramCopy.closest('.diagram').querySelector('[data-mermaid]').dataset.mermaid); toast('Mermaid 源码已复制'); }
    catch { toast('复制失败，请展开源码后手动复制'); }
    return;
  }
  const copy = event.target.closest('.copy-code');
  if (copy) {
    // 复制时还原挖空内容，保证剪贴板里是原始代码
    const code = copy.closest('.code-block').querySelector('code').cloneNode(true);
    for (const item of code.querySelectorAll('.cloze-gap')) item.replaceWith(document.createTextNode(item.dataset.answer || ''));
    try { await navigator.clipboard.writeText(code.textContent); toast('代码已复制'); }
    catch { toast('复制失败，请选中代码后手动复制'); }
    return;
  }
  const gap = event.target.closest('.cloze-gap');
  if (gap) {
    if (gap.closest('a')) event.preventDefault();
    if (!model.review.active) return;
    if (gap.dataset.clozeId !== model.review.queue[model.review.index]) { toast('请按回忆栏顺序完成当前挖空'); return; }
    revealCurrentCloze();
    return;
  }
  const annotationMark = event.target.closest('.annotation-highlight');
  // 链接内的高亮：普通点击打开批注，Ctrl/⌘ 点击仍跟随链接
  if (annotationMark && !model.review.active && !(annotationMark.closest('a') && (event.ctrlKey || event.metaKey))) {
    if (annotationMark.closest('a')) event.preventDefault();
    const record = model.annotations.find(item => item.id === annotationMark.dataset.annotationId);
    if (record) openAnnotationEditor(record);
    return;
  }
  const link = event.target.closest('a');
  if (!link) return;
  const url = new URL(link.href, location.href);
  if (url.origin === location.origin && url.searchParams.has('doc') && url.pathname === '/') {
    event.preventDefault();
    await openDocument(url.searchParams.get('doc'), { hash: url.hash.slice(1) });
  } else if (url.origin === location.origin && link.getAttribute('href')?.startsWith('#')) {
    event.preventDefault(); goToAnchor(url.hash.slice(1));
  }
});
window.addEventListener('popstate', () => { const params = new URLSearchParams(location.search); const id = params.get('doc'); if (id) openDocument(id, { hash: location.hash.slice(1), fromHistory: true }); });

function clearMatches() {
  for (const mark of article.querySelectorAll('mark[data-search]')) mark.replaceWith(document.createTextNode(mark.textContent));
  article.normalize();
  model.matches = [];
  model.matchIndex = -1;
  $('#find-count').textContent = '0 / 0';
}
function searchDocument() {
  clearMatches();
  const query = $('#find-query').value.trim().toLocaleLowerCase();
  if (!query) return;
  const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT, { acceptNode: node => node.parentElement.closest('.diagram,.katex,button,script,style') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT });
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const node of nodes) {
    const text = node.textContent;
    const lower = text.toLocaleLowerCase();
    let offset = 0, index = lower.indexOf(query), fragment;
    if (index < 0) continue;
    fragment = document.createDocumentFragment();
    while (index >= 0 && model.matches.length < 3000) {
      fragment.append(document.createTextNode(text.slice(offset, index)));
      const mark = element('mark', '', text.slice(index, index + query.length));
      mark.dataset.search = 'true';
      fragment.append(mark);
      model.matches.push(mark);
      offset = index + query.length;
      index = lower.indexOf(query, offset);
    }
    fragment.append(document.createTextNode(text.slice(offset)));
    node.replaceWith(fragment);
  }
  if (model.matches.length) selectMatch(0);
}
function selectMatch(index) {
  if (!model.matches.length) return;
  model.matches[model.matchIndex]?.classList.remove('current');
  model.matchIndex = (index + model.matches.length) % model.matches.length;
  const mark = model.matches[model.matchIndex];
  mark.classList.add('current');
  pane.scrollTop += mark.getBoundingClientRect().top - pane.getBoundingClientRect().top - pane.clientHeight / 3;
  $('#find-count').textContent = `${model.matchIndex + 1} / ${model.matches.length}${model.matches.length === 3000 ? '+' : ''}`;
}
function showFind() { $('#find-bar').hidden = false; $('#find-query').focus(); $('#find-query').select(); }
function closeFind() { clearTimeout(findTimer); clearMatches(); $('#find-bar').hidden = true; $('#find-button').focus(); }
$('#find-button').addEventListener('click', showFind);
$('#find-close').addEventListener('click', closeFind);
$('#find-query').addEventListener('input', () => { clearTimeout(findTimer); findTimer = setTimeout(searchDocument, 120); });
$('#find-query').addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); selectMatch(model.matchIndex + (event.shiftKey ? -1 : 1)); } });
$('#find-previous').addEventListener('click', () => selectMatch(model.matchIndex - 1));
$('#find-next').addEventListener('click', () => selectMatch(model.matchIndex + 1));
$('#annotation-button').addEventListener('click', openAnnotationDialog);
$('#cloze-button').addEventListener('click', openClozeDialog);
$('#annotation-filter').addEventListener('change', renderAnnotationList);
document.querySelectorAll('[data-annotation-color]').forEach(button => button.addEventListener('click', () => setAnnotationEditorColor(button.dataset.annotationColor)));
$('#annotation-form').addEventListener('submit', event => { event.preventDefault(); saveAnnotation(); });
$('#annotation-cancel').addEventListener('click', closeAnnotationEditor);
$('#annotation-dialog').addEventListener('close', closeAnnotationEditor);
$('#cloze-form').addEventListener('submit', event => { event.preventDefault(); saveCloze(); });
$('#cloze-cancel').addEventListener('click', closeClozeEditor);
$('#cloze-dialog').addEventListener('close', closeClozeEditor);
$('#cloze-start').addEventListener('click', () => startClozeReview(false));
$('#cloze-retry').addEventListener('click', () => startClozeReview(true));
$('#cloze-reveal').addEventListener('click', revealCurrentCloze);
$('#cloze-next').addEventListener('click', advanceClozeReview);
$('#cloze-exit').addEventListener('click', () => stopClozeReview(true));
document.querySelectorAll('[data-cloze-grade]').forEach(button => button.addEventListener('click', () => gradeCurrentCloze(button.dataset.clozeGrade)));
const selectionToolbar = $('#selection-toolbar');
selectionToolbar.addEventListener('pointerdown', event => event.preventDefault());
selectionToolbar.querySelectorAll('[data-highlight-color]').forEach(button => button.addEventListener('click', () => saveDirectHighlight(button.dataset.highlightColor)));
selectionToolbar.querySelector('[data-selection-action="note"]').addEventListener('click', () => {
  if (!model.pendingSelection) return;
  const anchor = model.pendingSelection;
  hideSelectionToolbar(false);
  openAnnotationEditor(null, anchor);
});
selectionToolbar.querySelector('[data-selection-action="cloze"]').addEventListener('click', () => {
  if (!model.pendingSelection) return;
  const anchor = model.pendingSelection;
  hideSelectionToolbar(false);
  openClozeEditor(null, anchor);
});
article.addEventListener('mouseup', () => queueSelectionCapture());
article.addEventListener('keyup', () => queueSelectionCapture());
article.addEventListener('touchend', () => queueSelectionCapture(140), { passive: true });
document.addEventListener('selectionchange', () => queueSelectionCapture(70));
document.addEventListener('mousedown', event => {
  if (!event.target.closest('#selection-toolbar') && !event.target.closest('.article') && !isSelectionEditorOpen()) hideSelectionToolbar();
});
pane.addEventListener('scroll', () => hideSelectionToolbar(), { passive: true });
document.addEventListener('keydown', event => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f' && !document.querySelector('dialog[open]')) { event.preventDefault(); showFind(); }
  if (event.key === 'Escape' && !$('#find-bar').hidden) closeFind();
});
$('#toggle-library').addEventListener('click', () => {
  tools.exitFocus();
  const mobile = matchMedia('(max-width:700px)').matches;
  document.body.classList.toggle(mobile ? 'library-mobile' : 'library-hidden');
  const visible = mobile ? document.body.classList.contains('library-mobile') : !document.body.classList.contains('library-hidden');
  $('#toggle-library').setAttribute('aria-expanded', visible);
  $('#toggle-library').setAttribute('aria-label', `${visible ? '收起' : '展开'}文档库`);
  refreshSidebarWidths();
});
$('#toc-toggle').addEventListener('click', () => {
  tools.exitFocus();
  const mobile = matchMedia('(max-width:950px)').matches;
  document.body.classList.toggle(mobile ? 'toc-mobile' : 'toc-hidden');
  const visible = mobile ? document.body.classList.contains('toc-mobile') : !document.body.classList.contains('toc-hidden');
  $('#toc-toggle').setAttribute('aria-expanded', visible);
  $('#toc-toggle').setAttribute('aria-label', `${visible ? '收起' : '展开'}章节目录`);
  refreshSidebarWidths();
});
async function refreshLibrary() {
  const data = await api('library');
  const key = JSON.stringify(data);
  model.files = data.files;
  model.roots = data.roots;
  if (Array.isArray(data.hiddenFiles)) model.hiddenFiles = data.hiddenFiles;
  if (key !== model.libraryKey) { model.libraryKey = key; renderLibrary(); tools.refreshTabs(); }
  $('#library-warning').textContent = data.warnings.join('；');
  $('#connection').textContent = '本地文件 · 自动更新';
  if (model.current && !model.loading) {
    const latest = model.files.find(file => file.id === model.current.id);
    if (!latest || latest.revision !== model.current.revision || latest.path !== model.current.path) await openDocument(model.current.id, { refresh: true });
  }
}
async function poll() {
  try {
    if (!document.hidden) {
      if ($('#connection').textContent.startsWith('连接已断开')) model.token = (await api('bootstrap')).token;
      await refreshLibrary();
    }
  }
  catch { $('#connection').textContent = '连接已断开，正在重试…'; }
  finally { setTimeout(poll, 2000); }
}
async function boot() {
  try {
    const data = await api('bootstrap');
    $('#pick-folder').hidden = !data.canPickFolder;
    Object.assign(model, {
      token: data.token,
      files: data.files,
      roots: data.roots,
      hiddenFiles: data.hiddenFiles || [],
      preferences: data.preferences
    });
    $('#sort-menu').querySelectorAll('[data-sort]').forEach(b => b.classList.toggle('active', b.dataset.sort === model.sortOrder));
    applyPreferences();
    renderLibrary();
    const id = new URLSearchParams(location.search).get('doc') || data.lastDocument;
    if (id) await openDocument(id, { hash: location.hash.slice(1), fromHistory: true });
    poll();
  } catch (error) { toast(`启动失败：${error.message}。请启动本地服务后刷新页面。`); }
}
boot();
