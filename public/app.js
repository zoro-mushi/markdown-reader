import { initRecords } from './records.js';
import { initScan } from './scan.js';
import { matchGlobalShortcut, shortcutLabel, renderShortcutsDialog } from './shortcuts.js';
import { initWorkspace } from './workspace.js';
import { initNavigation } from './navigation.js';
import { initImageViewer } from './image-viewer.js';
import { copyFeedback, resetCopyFeedback } from './copy-feedback.js';
import { initReadingJump } from './reading-jump.js';
import { initTree } from './library-tree.js';
import { initDiagrams } from './diagrams.js';
import { initBackup, recoverLearning } from './learning-backup.js';
import { readingPosition } from './reading-position.js';
import { searchRuns, nearestMatch } from './document-search.js';
import { initTableCopy } from './table-copy.js';
import { initReadingPanel } from './reading-panel.js';
import { createReadingStore } from './reading-store.js';
import { initFormulaCopy, formulaMarkdown } from './formula-copy.js';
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
let recoveryNotice;
try { recoveryNotice = await recoverLearning(); }
catch { setStorageWarning('restore', '未能检查恢复副本，请检查浏览器存储权限和可用空间后重新打开。'); }
const model = {
  detachedDraft: false,
  token: '',
  files: [],
  roots: [],
  hiddenFiles: [],
  canShutdown: false,
  editors: [],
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
  review: { active: false, queue: [], index: 0, revealed: new Set() }
};
let toastTimer, progressTimer, preferenceTimer, findTimer, selectionTimer;
let restoring = false;
const systemTheme = matchMedia('(prefers-color-scheme: dark)');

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
function confirmInApp(message, { title = '确认操作', confirmText = '确定', cancelText = '取消' } = {}) {
  const dialog = $('#confirm-dialog');
  if (dialog.open) return Promise.resolve(false);
  $('#confirm-cancel').textContent = cancelText;
  $('#confirm-title').textContent = title;
  $('#confirm-message').textContent = message;
  $('#confirm-accept').textContent = confirmText;
  dialog.returnValue = '';
  return new Promise(resolve => {
    confirmationResolve = resolve;
    dialog.showModal();
    (['继续试排', '继续编辑'].includes(cancelText) ? $('#confirm-cancel') : $('#confirm-accept')).focus();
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
  bookmark: ['M6 3h12v18l-6-4-6 4z'],
  star: ['M12 2l3 6.4 7 1-5 5 1.2 7-6.2-3.3-6.2 3.3 1.2-7-5-5 7-1Z'],
  history: ['M3 4v6h6M3 10a9 9 0 1 1 1.5 7M12 7v5l4 2'],
  panel: ['M3 4h18v16H3zM9 4v16'],
  marker: ['M5 15l11-12 5 5L10 20zM6 17l-3 4h7'],
  gap: ['M3 8V4h4m4 0h2m4 0h4v4m0 4v1m0 4v3h-4m-4 0h-2m-4 0H3v-3m0-4v-1M8 12h8'],
  search: ['M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0ZM15 15l6 6'],
  outline: ['M3 4v11q0 3 3 3h2M3 10h5M9 4h12M12 10h9M12 18h9'],
  up: ['M12 20V4m-7 7 7-7 7 7'],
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
  file: ['M6 3.5h8l4 4v13H6a1 1 0 0 1-1-1v-15a1 1 0 0 1 1-1Z', 'M14 3.5v4h4'],
  edit: ['M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7', 'M18.5 2.5a2.12 2.12 0 0 1 3 3L12 15l-4 1 1-4Z'],
  typography: ['M4 6h11', 'M9.5 6v13', 'M14.5 12h6', 'M17.5 12v7'],
  palette: ['M12 3a9 9 0 1 0 0 18h1.5a2.5 2.5 0 0 0 0-5H12a2 2 0 0 1 0-4h4a5 5 0 0 0-4-9Z', 'M7.5 10.5h.01', 'M10.5 7.5h.01', 'M14.5 7.5h.01'],
  sun: ['M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z', 'M12 2v2', 'M12 20v2', 'M4.93 4.93l1.41 1.41', 'M17.66 17.66l1.41 1.41', 'M2 12h2', 'M20 12h2', 'M4.93 19.07l1.41-1.41', 'M17.66 6.34l1.41-1.41'],
  moon: ['M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z'],
  scan: ['M4 8V5a1 1 0 0 1 1-1h3', 'M16 4h3a1 1 0 0 1 1 1v3', 'M20 16v3a1 1 0 0 1-1 1h-3', 'M8 20H5a1 1 0 0 1-1-1v-3', 'M7 12h10'],
  archive: ['M3 5h18v4H3z', 'M5 9v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9', 'M10 13h4'],
  keyboard: ['M3 6h18a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1Z', 'M6 10h.01', 'M10 10h.01', 'M14 10h.01', 'M18 10h.01', 'M8 14h8']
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
const { capturePosition, restorePosition } = readingPosition(article, pane, model);
const refreshSidebarWidths = initSidebarWidths(loadBrowserPreference, saveBrowserPreference, capturePosition, restorePosition);
const tabPositions = new Map();
// A newly associated file can be too short to display the stored percentage.
// Do not replace that record just because the reader restored its viewport.
let restoredScroll = null;
const { renderLibrary, ensureDocumentVisible, selectFile } = initTree({
  model, element, svgIcon, openDocument, saveBrowserPreference, hideDocument, removeRootFolder,
  treeStar: id => tools.favorites.star(id, true)
});
const renderDiagrams = initDiagrams({ model, article, element, toast, svgIcon });
const jump = initReadingJump({ model, pane, capturePosition, restorePosition, svgIcon });
const chapters = initNavigation({ pane, model, goToAnchor, svgIcon, toast, selectMatch, panel: () => readingPanel });
const imageViewer = initImageViewer(article, toast);
const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
const hint = id => shortcutLabel(id, isMac);
renderShortcutsDialog($('#shortcuts-list'), isMac);
function openShortcuts() {
  const dialog = $('#shortcuts-dialog');
  if (dialog.open) dialog.close();
  else {
    $('#doc-dialog').close();
    dialog.showModal();
  }
}
function toggleThemeMode() {
  const current = model.preferences.mode === 'system' ? (systemTheme.matches ? 'dark' : 'light') : model.preferences.mode;
  const next = current === 'dark' ? 'light' : 'dark';
  updatePreferences({ mode: next });
  toast(next === 'dark' ? '已切换为深色模式' : '已切换为浅色模式');
}
const tools = initReaderTools({
  jump,
  openShortcuts,
  toggleThemeMode,
  shortcutHint: hint,
  model, api, svgIcon, toast, openDocument, showFolderDialog, renderLibrary, loadBrowserPreference, saveBrowserPreference,
  ensureDocumentVisible, refreshSidebarWidths, capturePosition, restorePosition, updateProgress,
  shutdownService: async () => {
    const ok = await confirmInApp('确定要停止本地阅读器服务吗？停止后当前页面将断开连接，可随时通过快捷方式重新启动。', {
      title: '停止本地服务',
      confirmText: '停止服务'
    });
    if (!ok) return;
    try {
      await api('system/shutdown', {});
      toast('正在停止本地阅读器服务…');
    } catch (error) { toast(error.message); }
  }
});

$('#formula-copy [data-format=latex]').prepend(svgIcon('copy'));
$('#formula-options').replaceChildren(svgIcon('chevron'));
initFormulaCopy(article, pane, toast);
initBackup({
  model, svgIcon, confirmInApp, canRestore: () => !model.loading && readingPanel.canLeave(),
  restored() {
    tools.favorites.reload();
    if (model.current) {
      loadReadingRecords(model.current.id);
      readingPanel.reset();
      renderReadingDecorations();
      updateProgress();
    }
  }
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
  workspace.syncType();
  $('#font-size').value = fontSize;
  $('#font-label').textContent = `${fontSize} px`;
  document.querySelectorAll('#mode-choices button').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.mode === mode)));
  document.querySelectorAll('.swatches button').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.accent === accent)));
  const toolbarTheme = $('#toolbar-theme');
  const menuTheme = $('#menu-theme');
  const themeText = effectiveMode === 'dark' ? '切换为浅色模式' : '切换为深色模式';
  const themeIcon = effectiveMode === 'dark' ? 'sun' : 'moon';
  const themeKey = hint('toggle-theme');
  if (toolbarTheme) {
    const themeLabel = `${themeText}（${themeKey}）`;
    toolbarTheme.replaceChildren(svgIcon(themeIcon));
    toolbarTheme.title = themeLabel;
    toolbarTheme.setAttribute('aria-label', themeLabel);
  }
  if (menuTheme) {
    const kbd = document.createElement('kbd');
    kbd.textContent = themeKey;
    menuTheme.replaceChildren(svgIcon(themeIcon), themeText, kbd);
  }
}
let savedPreferences, preferenceRevision = 0;
const layoutKey = 'moye_pending_layout';
let leavingPage = false;
window.addEventListener('pagehide', () => { leavingPage = true; flushOnLeave(); });
window.addEventListener('pageshow', () => { leavingPage = false; });
function pendingLayout() {
  try {
    const value = JSON.parse(sessionStorage.getItem(layoutKey));
    if (value?.layout && Date.now() - value.time < 60000) return value;
  } catch { /* Storage may be disabled. Keep the immediate server write available. */ }
}
function clearPendingLayout() {
  try { sessionStorage.removeItem(layoutKey); } catch { /* No tab storage. */ }
}
let appearance = {}, writingPreferences, preferenceSequence = 0;
const queuedPreferenceWrites = new Set();
const appearancePrefix = 'moye_pending_appearance:';
const appearanceKey = appearancePrefix + crypto.randomUUID();
// Continue the sequence across a reload. Fresh windows (including duplicated
// tabs with copied session storage) must start an independent writer.
const writerKey = 'moye_preference_writer';
let preferenceWriter = crypto.randomUUID();
try {
  if (performance.getEntriesByType('navigation')[0]?.type === 'reload') {
    const prior = JSON.parse(sessionStorage.getItem(writerKey));
    if (typeof prior?.writer === 'string' && Number.isSafeInteger(prior.sequence) && prior.sequence > 0) {
      preferenceWriter = prior.writer;
      preferenceSequence = prior.sequence;
    }
  } else sessionStorage.removeItem(writerKey);
} catch { /* Page-local ordering still works without session storage. */ }
const appearanceStatus = $('#appearance-status');
const retryAppearance = $('#appearance-retry'), revertAppearance = $('#appearance-revert');
let outstanding = {}, recoveryKeys = [];

function forgetAppearance() {
  try {
    for (const key of recoveryKeys) localStorage.removeItem(key);
    localStorage.removeItem(appearanceKey);
  } catch { /* A later bootstrap will verify any remaining marker. */ }
  recoveryKeys = [];
  outstanding = {};
  retryAppearance.hidden = revertAppearance.hidden = true;
  $('#appearance-error').textContent = '';
  appearanceStatus.textContent = '已保存';
}
function reconcileAppearance(saved) {
  for (const key of Object.keys(outstanding)) {
    if (saved[key] === outstanding[key]) delete outstanding[key];
  }
  if (!Object.keys(outstanding).length && !Object.keys(appearance).length && !writingPreferences) forgetAppearance();
}
// Each departing window records only its own unconfirmed fields. Never replay
// a previous window's stale snapshot automatically over a newer server value.
function readAppearance() {
  try {
    const latest = {};
    for (const key of Object.keys(localStorage).filter(k => k.startsWith(appearancePrefix))) {
      const item = JSON.parse(localStorage.getItem(key));
      if (!item?.changes || Date.now() - item.time > 86400000) { localStorage.removeItem(key); continue; }
      recoveryKeys.push(key);
      for (const field of ['mode', 'accent', 'fontSize']) {
        if (Object.hasOwn(item.changes, field) && item.time >= (latest[field] || 0)) {
          latest[field] = item.time;
          outstanding[field] = item.changes[field];
        }
      }
    }
  } catch { /* Site storage may be unavailable. */ }
}
function flushOnLeave() {
  if (Object.keys(outstanding).length) {
    saveBrowserPreference(appearanceKey, JSON.stringify({ time: Date.now(), changes: outstanding }));
  }
  // A queued callback may never run once this page is discarded.
  for (const send of queuedPreferenceWrites) send();
  if (Object.keys(appearance).length) flushAppearance();
}
revertAppearance.onclick = () => { forgetAppearance(); receivePreferences(savedPreferences); };
retryAppearance.onclick = () => updatePreferences(outstanding);

function receivePreferences(saved, submitted) {
  const position = capturePosition();
  savedPreferences = saved;
  reconcileAppearance(saved);
  model.preferences = { ...saved, ...appearance };
  applyPreferences();
  workspace.syncSaved(submitted);
  if (position) { restorePosition(position); updateProgress(); }
}
function writePreferences(body) {
  ++preferenceRevision;
  const sequence = ++preferenceSequence;
  const order = { writer: preferenceWriter, sequence };
  try { sessionStorage.setItem(writerKey, JSON.stringify(order)); } catch { /* Keep the in-memory order. */ }
  let sent;
  function send() {
    queuedPreferenceWrites.delete(send);
    return sent ||= api('preferences', { ...body, ...order });
  }
  if (writingPreferences && !leavingPage) queuedPreferenceWrites.add(send);
  const request = writingPreferences && !leavingPage ? writingPreferences.then(send, send) : send();
  writingPreferences = request;
  return request.finally(() => {
    if (writingPreferences === request) writingPreferences = null;
    ++preferenceRevision;
  });
}
async function saveLayout(changes, expectedFontSize, submitted) {
  clearTimeout(preferenceTimer);
  const queued = appearance;
  appearance = {};
  const patch = { ...queued, ...changes };
  try { sessionStorage.setItem(layoutKey, JSON.stringify({ ...changes, time: Date.now() })); }
  catch { /* A keepalive request still submits the layout. */ }
  try {
    const result = await writePreferences({ changes: patch, expectedFontSize: changes.fontSize === undefined ? undefined : expectedFontSize });
    if (!result.conflict && changes.fontSize !== undefined) delete outstanding.fontSize;
    receivePreferences(result.preferences, result.conflict ? null : submitted);
    if (result.conflict) throw new Error('请先确认字号。');
  } catch (error) {
    if (Object.keys(queued).length) appearanceFailure(error);
    throw error;
  } finally {
    if (!leavingPage) clearPendingLayout();
  }
}
function appearanceFailure(error) {
  receivePreferences(savedPreferences);
  if (!Object.keys(outstanding).length) return;
  retryAppearance.hidden = revertAppearance.hidden = false;
  const labels = { light: '浅色', dark: '深色', system: '跟随系统', blue: '靛蓝', purple: '紫藤', rose: '玫瑰', amber: '琥珀', slate: '石墨' };
  const values = Object.entries(outstanding).map(([key, value]) => key === 'fontSize' ? value + ' px' : labels[value]);
  appearanceStatus.textContent = '保存未确认';
  $('#appearance-error').textContent = '待重试　' + values.join(' · ') + '。当前显示已保存值。' + error.message;
  if (!$('#appearance-dialog').open) toast('外观尚未确认保存，请打开阅读外观核对。');
}
async function flushAppearance() {
  clearTimeout(preferenceTimer);
  const changes = appearance;
  appearance = {};
  if (!Object.keys(changes).length) return;
  appearanceStatus.textContent = '正在保存…';
  try {
    const result = await writePreferences({ changes });
    receivePreferences(result.preferences);
    if (!writingPreferences && !Object.keys(appearance).length && Object.keys(outstanding).length) {
      appearanceFailure(new Error('请核对其余修改。'));
    }
  } catch (error) {
    if (!writingPreferences && !Object.keys(appearance).length) appearanceFailure(error);
  }
}
function updatePreferences(values) {
  retryAppearance.hidden = revertAppearance.hidden = true;
  appearanceStatus.textContent = '等待保存';
  const position = capturePosition();
  Object.assign(appearance, values);
  Object.assign(outstanding, values);
  Object.assign(model.preferences, values);
  applyPreferences();
  if (position) { restorePosition(position); updateProgress(); }
  clearTimeout(preferenceTimer);
  preferenceTimer = setTimeout(flushAppearance, 150);
}
systemTheme.addEventListener('change', applyPreferences);
$('#mode-choices').addEventListener('click', event => { const button = event.target.closest('[data-mode]'); if (button) updatePreferences({ mode: button.dataset.mode }); });
$('.swatches').addEventListener('click', event => { const button = event.target.closest('[data-accent]'); if (button) updatePreferences({ accent: button.dataset.accent }); });
$('#font-size').addEventListener('input', event => updatePreferences({ fontSize: Number(event.target.value) }));
$('#appearance').addEventListener('click', () => $('#appearance-dialog').showModal());
$('#toolbar-theme').addEventListener('click', toggleThemeMode);
$('#shortcuts-open').addEventListener('click', openShortcuts);
$('#menu-theme').addEventListener('click', () => { $('#doc-dialog').close(); toggleThemeMode(); });
$('#menu-shortcuts').addEventListener('click', () => { $('#doc-dialog').close(); openShortcuts(); });
$('#menu-appearance').addEventListener('click', () => { $('#doc-dialog').close(); $('#appearance-dialog').showModal(); });
$('#type-appearance').addEventListener('click', () => $('#appearance-dialog').showModal());
document.querySelectorAll('.close-dialog').forEach(button => button.addEventListener('click', () => button.closest('dialog').close()));
function finishConfirmation(accepted) {
  const resolve = confirmationResolve;
  confirmationResolve = null;
  $('#confirm-dialog').close();
  resolve?.(accepted);
}
$('#confirm-cancel').addEventListener('click', () => finishConfirmation(false));
$('#confirm-accept').addEventListener('click', () => finishConfirmation(true));
$('#confirm-dialog').addEventListener('close', event => {
  if (!event.target.open) finishConfirmation(false);
});
const annotationColorLabels = { yellow: '黄色', green: '绿色', red: '红色' };
function displayQuote(value) { return String(value || '').replace(/\s+/g, ' ').trim(); }
const store = createReadingStore({
  getItem: key => localStorage.getItem(key),
  setItem: (key, value) => localStorage.setItem(key, value)
}, setStorageWarning);
function loadReadingRecords(id) {
  model.annotations = store.load('annotations', id);
  model.clozes = store.load('clozes', id);
  updateReadingCounts();
}
function updateReadingCounts() {
  const annotationCount = model.annotations.length;
  const clozeCount = model.clozes.length;
  $('#annotation-count').hidden = !annotationCount;
  $('#cloze-count').hidden = !clozeCount;
  $('#annotation-count').textContent = String(annotationCount);
  $('#cloze-count').textContent = String(clozeCount);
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
const READING_EXCLUDED = 'button:not(.cloze-gap),input,textarea,select,.diagram,.code-bar,.table-col-resizer,.table-resize-guide,script,style';
const readingOriginals = new WeakMap();
function atomicReadingText(node) {
  if (node.classList.contains('cloze-gap')) return node.dataset.answer || '';
  return formulaMarkdown(node);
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
  const blocked = 'button:not(.cloze-gap),input,textarea,select,.code-bar,.table-col-resizer,.table-resize-guide';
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
      mark.dataset.kind = record.note ? 'note' : 'highlight';
      mark.tabIndex = 0;
      mark.setAttribute('role', 'button');
      mark.setAttribute('aria-label', `打开批注：${displayQuote(record.quote).slice(0, 60)}`);
      return mark;
    }
    if (!model.review.active || model.review.revealed.has(record.id)) {
      const answer = element('span', 'cloze-answer');
      answer.dataset.clozeId = record.id;
      if (!model.review.active || model.review.free) {
        answer.tabIndex = 0;
        answer.setAttribute('role', 'button');
      }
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
  jump.update();
  const searchWasOpen = !$('#find-bar').hidden;
  const previous = searchWasOpen ? currentMatch() : null;
  if (searchWasOpen) clearMatches();
  clearReadingDecorations();
  const occupiedByBlock = new Map();
  model.annotations.forEach(record => applyReadingRecord(record, 'annotation', occupiedByBlock));
  model.clozes.forEach(record => applyReadingRecord(record, 'cloze', occupiedByBlock));
  for (const button of article.querySelectorAll('.copy-code')) {
    resetCopyFeedback(button);
    const hidden = button.closest('.code-block').querySelector('.cloze-gap');
    button.textContent = hidden ? '复制原码（含答案）' : '复制';
  }
  updateReadingCounts();
  readingPanel.refresh();
  if (searchWasOpen && !model.loading) searchDocument(previous);
}
const workspace = initWorkspace({
  model, article, pane, svgIcon, toast, confirmInApp, capturePosition, restorePosition, updateProgress,
  openDocument, saveLayout, panel: () => readingPanel
});
const readingPanel = initReadingPanel({
  workspace,
  model, store, locateRecord, article, pane, tools, toast, confirmInApp, svgIcon, element, displayQuote,
  capturePosition, restorePosition, refreshSidebarWidths, updateProgress, closeFind, results: chapters.results,
  createAnnotationRecord, createClozeRecord, renderReadingDecorations, hideSelectionToolbar
});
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
  const record = createAnnotationRecord(model.pendingSelection, color);
  if (!readingPanel.save('annotations', record.id, record)) return;
  hideSelectionToolbar();
  clearBrowserSelection();
  renderReadingDecorations();
  toast(`${annotationColorLabels[color]}高亮已保存`);
}
function showFolderDialog() { $('#folder-form [type=submit]').textContent = '添加并读取'; $('#folder-error').textContent = ''; $('#folder-dialog').showModal(); $('#folder-path').focus(); }
$('#add-folder').addEventListener('click', showFolderDialog);
$('#empty-add').addEventListener('click', showFolderDialog);
$('#home-add').addEventListener('click', showFolderDialog);
$('#folder-form').addEventListener('submit', async event => {
  event.preventDefault();
  const button = event.currentTarget.querySelector('[type=submit]');
  button.disabled = true;
  $('#folder-error').textContent = '';
  button.textContent = '正在读取…';
  try {
    const folder = $('#folder-path').value.trim().replace(/^"|"$/g, '');
    const data = await api('roots', { path: folder });
    $('#folder-dialog').close();
    await updateLibrary(data);
    toast(data.recovered ? '已重新收录 ' + data.recovered + ' 篇文档，沿用原阅读记录。' : '文件夹已添加，文档会自动更新');
    if (!model.current && model.files.length) await openDocument(model.files[0].id);
  } catch (error) {
    $('#folder-error').textContent = '添加失败。' + error.message;
  } finally {
    button.disabled = false;
    button.textContent = $('#folder-error').textContent ? '重试添加' : '添加并读取';
  }
});

let visibilityPending = false;
let visibilityRevision = 0;
async function setHidden(id, hide) {
  if (visibilityPending) return toast('正在保存文档列表，请稍后再试');
  const file = model.files.find(item => item.id === id);
  if (id && !file) return;
  const hidden = new Set(model.hiddenFiles);
  if (!id) hidden.clear();
  else if (hide) hidden.add(id);
  else hidden.delete(id);
  visibilityPending = true;
  try {
    const result = await api('hidden', { hidden: [...hidden], change: id ? { id, hide } : undefined });
    visibilityRevision++;
    model.hiddenFiles = result.hiddenFiles ?? [...hidden];
    model.libraryKey = '';
    renderLibrary();
    if (!model.current) renderHome();
    tools.refreshTabs();
    tools.favorites.sync();
    if ($('#hidden-dialog').open) {
      if (!id) $('#hidden-dialog').close();
      else renderHiddenDialog();
    }
    if (hide) {
      toast(`已隐藏《${file.name.replace(/\.(md|mdown|markdown)$/i, '')}》（原文件未删除）`, {
        text: '撤销', onClick: () => unhideDocument(id)
      });
    } else toast(id ? '已恢复展示文档' : '已恢复所有隐藏文档');
  } catch (error) {
    toast(`${hide ? '隐藏' : '恢复'}未确认：${error.message}`, {
      text: '重试', onClick: () => setHidden(id, hide)
    });
  } finally { visibilityPending = false; }
}
function hideDocument(id) { return setHidden(id, true); }
function unhideDocument(id) { return setHidden(id, false); }
function restoreAllHidden() { return setHidden(null, false); }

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

function removeRootFolder(root) {
  if ((!model.loading || refreshing) && readingPanel.canLeave()) {
    records.remove(root, workspace.hasTypeChanges() ? model.current?.path : null);
  }
}

$('#hidden-toggle').addEventListener('click', () => {
  renderHiddenDialog();
  $('#hidden-dialog').showModal();
});
$('#restore-all-hidden').addEventListener('click', restoreAllHidden);

const unsaved = new Map();
const saving = new Map();
let disconnected = false;
function connectionStatus() {
  const el = $('#connection');
  el.textContent = disconnected
    ? (unsaved.size ? '连接中断 · 进度未保存' : '连接已断开，正在重试…')
    : unsaved.size ? '阅读进度未保存 · 自动重试' : '本地文件 · 自动更新';
  el.title = [...unsaved.values()].map(entry => entry.message).join('；');
}
function writePosition(position) {
  const { id, anchor, quote, offset, ratio } = position;
  const send = async () => {
    if (tabPositions.get(id) !== position) return;
    try {
      await api('progress', { id, path: position.path, anchor, quote, offset, ratio, background: id !== model.current?.id });
      unsaved.delete(id);
    } catch (error) {
      unsaved.set(id, { position, message: error.message });
    }
    connectionStatus();
  };
  const job = saving.has(id) ? saving.get(id).then(send) : send();
  saving.set(id, job);
  return job.finally(() => { if (saving.get(id) === job) saving.delete(id); });
}
function persistPosition(position = capturePosition()) {
  if (!position || restoring || workspace.reviewing()) return;
  if (!model.files.some(file => file.id === position.id)) return;
  // Anchor entries have their own snapshots. A popstate already points at
  // the destination, so never attach the outgoing document to that entry.
  const entry = history.state;
  if (entry?.id === position.id && entry.readerIndex === historyIndex &&
      (entry.position || location.hash) && !workspace.hasTypeChanges()) {
    history.replaceState({ ...entry, position }, '');
  }
  if (restoredScroll?.id === position.id && restoredScroll.top === pane.scrollTop) return;
  restoredScroll = null;
  position.path = model.current?.path;
  tabPositions.set(position.id, position);
  return writePosition(position);
}
function updateProgress() {
  const ratio = pane.scrollTop / Math.max(1, pane.scrollHeight - pane.clientHeight);
  const percent = model.current && pane.scrollHeight <= pane.clientHeight ? 100 : Math.round(Math.max(0, Math.min(1, ratio)) * 100);
  $('#progress-label').textContent = `${percent}%`;
  $('#progress-fill').style.width = `${percent}%`;
  const top = pane.getBoundingClientRect().top;
  const heading = tools.headingAt(top + 120);
  tools.progress(percent, heading);
  chapters.update(heading);
  jump.update();
}
pane.addEventListener('scroll', () => {
  updateProgress();
  if (restoring) return;
  clearTimeout(progressTimer);
  progressTimer = setTimeout(() => persistPosition(), 350);
}, { passive: true });
window.addEventListener('pagehide', () => { clearTimeout(progressTimer); persistPosition(); });
document.addEventListener('visibilitychange', () => { if (document.hidden) persistPosition(); });

function goToAnchor(anchor, record = false) {
  if (!readingPanel.canLeave()) return;
  if (innerWidth <= 950 && document.body.classList.contains('toc-mobile')) readingPanel.close();
  let decoded;
  try { decoded = decodeURIComponent(anchor); } catch { decoded = anchor; }
  const target = (decoded.startsWith('md-') && document.getElementById(decoded)) || document.getElementById('md-' + decoded);
  if (!target || !article.contains(target)) { toast('文档中没有找到该章节'); return; }
  if (record) rememberDocument(model.current.id, anchor);
  pane.scrollTop += target.getBoundingClientRect().top - pane.getBoundingClientRect().top - 24;
  chapters.pin(target);
  updateProgress();
}

async function refreshDiagramTheme() {
  if (!model.current || !article.querySelector('[data-mermaid]')) return;
  const position = restoring ? null : capturePosition();
  await renderDiagrams(model.loadSequence, { rerender: true });
  if (position && !restoring) restorePosition(position);
}
const prepareTables = initTableCopy(article, svgIcon, toast, {
  loadPreference: loadBrowserPreference,
  savePreference: saveBrowserPreference,
  currentDocId: () => model.current?.id || ''
});
let historyIndex = history.state?.readerIndex ?? 0;
function rememberDocument(id, hash = '', replace = false) {
  const url = new URL(location.href);
  url.searchParams.set('doc', id);
  url.hash = hash;
  if (!replace && url.href === location.href) return;
  if (!replace) {
    if (history.state?.id === model.current?.id && model.current?.id === id && hash) {
      history.replaceState({ ...history.state, position: capturePosition() }, '', location.href);
    }
    historyIndex++;
  }
  const fromHome = !replace && history.state?.home === true;
  history[replace ? 'replaceState' : 'pushState']({ readerIndex: historyIndex, id, fromHome }, '', url);
}
const sourceNotice = $('#source-retry'), retrySource = sourceNotice.querySelector('button');
const changeNotice = $('#source-change'), openSource = $('#source-open'), staySource = $('#source-stay');
let replacementId;
function replacementForCurrent() {
  if (!model.current || model.files.some(file => file.id === model.current.id)) return;
  return model.files.find(file => file.path === model.current.path);
}
function showReplacement(file, failed = false) {
  if (replacementId !== file.id) {
    replacementId = file.id;
    staySource.hidden = false;
  }
  sourceNotice.hidden = true;
  changeNotice.hidden = false;
  changeNotice.querySelector('span').textContent = failed ? '新文件暂时无法读取，原文和试排仍保留。' :
    (staySource.hidden ? '正在阅读替换前的内容。' : '同一路径已换成另一份文件。') +
    file.relativePath + ' · 原文与新文件分别保留阅读进度。' + (workspace.saving() ? '排版保存中，请稍候。' : '');
  openSource.textContent = failed ? '重试读取' : '打开新文件';
  openSource.disabled = workspace.saving() || model.loading;
}
staySource.onclick = () => {
  staySource.hidden = true;
  changeNotice.querySelector('span').textContent = '正在阅读替换前的内容，阅读位置和试排已保留。';
};
openSource.onclick = () => {
  if (replacementId && !model.loading) openDocument(replacementId);
};
let refreshing = false, readFailures = 0;
function clearSourceNotice() {
  replacementId = null;
  changeNotice.hidden = true;
  sourceNotice.hidden = true;
  readFailures = 0;
}
retrySource.onclick = () => {
  if (model.current && !model.loading && !isSelectionEditorOpen() && !workspace.reviewing()) {
    openDocument(model.current.id, { refresh: true });
  }
};

function needsTypeConfirmation() {
  return model.current && workspace.hasTypeChanges();
}
function confirmLeave(id, closing) {
  if (!id) return confirmInApp('返回文档库将放弃尚未应用的试排，已保存的排版和阅读位置会保留。', {
    title: '返回文档库？', cancelText: '继续试排', confirmText: '放弃并返回'
  });
  if (id === replacementId && !closing) return confirmInApp('打开新文件将放弃尚未应用的试排。原文进度不会写入新文件。', {
    title: '打开同路径的新文件？', cancelText: '留在原文', confirmText: '放弃并切换'
  });
  const target = model.files.find(file => file.id === id)?.relativePath || id;
  return confirmInApp('当前阅读 ' + model.current.relativePath + '（' + $('#progress-label').textContent +
    '）。' + (closing ? '将关闭 ' + closing : '将切换到 ' + target) +
    '。继续将放弃尚未应用的试排，已保存的排版不变。', {
    title: closing ? '关闭标签？' : '切换文档？', cancelText: '继续试排',
    confirmText: closing ? '放弃并关闭' : '放弃并切换'
  });
}
async function openDocument(id, { refresh = false, hash = '', fromHistory = false, closing, commitTabs } = {}) {
  if (!refresh && (!model.loading || refreshing) && model.current?.id === id) {
    if (fromHistory && history.state?.position) restorePosition(history.state.position);
    else if (hash) goToAnchor(hash, !fromHistory);
    document.body.classList.remove('library-mobile');
    return;
  }
  const keepType = refresh && model.current?.id === id && workspace.editingType();
  const replacing = !refresh && replacementForCurrent()?.id === id;
  if (!keepType && !readingPanel.canLeave()) return;
  if (!refresh && !fromHistory && needsTypeConfirmation() && !await confirmLeave(id, closing)) return;
  if (replacing && replacementForCurrent()?.id !== id) return toast('文件再次变化，请核对最新文件。');
  if (!refresh) {
    workspace.cancelReview();
    if (!replacing) clearSourceNotice();
  }
  const sequence = ++model.loadSequence;
  if (!refresh) { clearTimeout(progressTimer); await persistPosition(); }
  // A fast Forward can return to the still-visible document during the progress write.
  if (sequence !== model.loadSequence || (fromHistory && history.state?.id && history.state.id !== id)) return;
  const previous = refresh ? currentMatch() : null;
  let position = refresh ? capturePosition() : tabPositions.get(id);
  if (!refresh && !replacing) readingPanel.reset();
  if (replacing) openSource.disabled = true;
  hideSelectionToolbar();
  model.loading = true;
  refreshing = refresh;
  retrySource.disabled = true;
  retrySource.textContent = '重试中…';
  try {
    let data;
    try {
      data = await api(`document?id=${encodeURIComponent(id)}`);
    } catch (error) {
      if (replacing) {
        const file = replacementForCurrent();
        if (sequence === model.loadSequence && file?.id === id) showReplacement(file, true);
        return;
      }
      if (!refresh || model.current?.id !== id) throw error;
      if (sequence !== model.loadSequence) return;
      sourceNotice.querySelector('span').textContent =
        '当前显示上次成功读取的内容。读取失败 ' + (++readFailures) + ' 次，将自动重试。';
      sourceNotice.hidden = false;
      return;
    }
    if (sequence !== model.loadSequence) return;
    if (replacing) {
      if (replacementForCurrent()?.id !== id) return;
      readingPanel.reset();
    }
    if (refresh) {
      if (isSelectionEditorOpen() || workspace.reviewing()) return;
      position = capturePosition();
      if (!workspace.editingType()) readingPanel.reset();
    }
    clearSourceNotice();
    restoring = true;
    model.current = data;
    jump.update();
    loadReadingRecords(data.id);
    $('#empty-state').hidden = true;
    $('#library-home').hidden = true;
    $('#document-view').hidden = false;
    article.innerHTML = data.html;
    for (const formula of article.querySelectorAll('eq, eqn')) {
      formula.tabIndex = 0;
      formula.setAttribute('aria-label', '数学公式，按 Enter 打开复制选项');
    }
    prepareTables();
    $('#breadcrumb').textContent = data.relativePath.split(/[/\\]/).join('  ›  ');
    $('#breadcrumb').title = data.path;
    commitTabs?.();
    tools.sync(!refresh);
    $('#document-update').textContent = refresh ? '已同步最新内容' : '与源文件保持同步';
    document.title = `${data.title} · 鎏页`;
    chapters.render(data.headings);
    imageViewer.prepare();
    workspace.indexDocument();
    selectFile(id);
    document.body.classList.remove('library-mobile');
    if (!refresh && !fromHistory) rememberDocument(id, hash);
    restorePosition(position || data.progress);
    await renderDiagrams(sequence);
    if (sequence !== model.loadSequence) return;
    renderReadingDecorations();
    await Promise.all([...article.querySelectorAll('img')].filter(img => !img.loading || img.loading !== 'lazy').map(img => img.decode().catch(() => {})));
    if (sequence !== model.loadSequence) return;
    if (fromHistory && history.state?.position?.id === id) restorePosition(history.state.position);
    else if (hash) goToAnchor(hash);
    else restorePosition(position || data.progress);
    restoredScroll = data.progress && model.associated?.has(id) && !hash ? { id, top: pane.scrollTop } : null;
    restoring = false;
    updateProgress();
    if (!$('#find-bar').hidden) searchDocument(previous);
    await persistPosition();
    if (keepType && workspace.editingType()) workspace.sourceUpdated();
    else if (refresh) toast('源文档已更新，阅读位置已恢复');
  } catch (error) {
    if (sequence !== model.loadSequence) return;
    model.current = null;
    jump.update();
    tools.sync();
    model.annotations = [];
    model.clozes = [];
    readingPanel.reset();
    updateReadingCounts();
    article.replaceChildren(element('h1', '', '暂时无法打开文档'), element('p', '', error.message));
    $('#empty-state').hidden = true;
    $('#library-home').hidden = true;
    $('#document-view').hidden = false;
    chapters.render([]);
    $('#breadcrumb').textContent = '文档不可访问';
    $('#breadcrumb').title = '';
    renderLibrary();
    toast(error.message);
  } finally {
    if (sequence === model.loadSequence) {
      restoring = refreshing = model.loading = false;
      retrySource.disabled = false;
      openSource.disabled = workspace.saving();
      retrySource.textContent = '立即重试';
    }
  }
}
article.addEventListener('click', async event => {
  const copy = event.target.closest('.copy-code');
  if (copy) {
    // 复制时还原挖空内容，保证剪贴板里是原始代码
    const code = copy.closest('.code-block').querySelector('code').cloneNode(true);
    for (const item of code.querySelectorAll('.cloze-gap')) item.replaceWith(document.createTextNode(item.dataset.answer || ''));
    await copyFeedback(copy, '代码', () => navigator.clipboard.writeText(code.textContent), toast,
      '复制失败，请选中代码后手动复制');
    return;
  }
  if (readingPanel.handleMark(event)) return;
  const link = event.target.closest('a');
  if (!link) return;
  const url = new URL(link.href, location.href);
  if (url.origin === location.origin && url.searchParams.has('doc') && url.pathname === '/') {
    event.preventDefault();
    await openDocument(url.searchParams.get('doc'), { hash: url.hash.slice(1) });
  } else if (url.origin === location.origin && link.getAttribute('href')?.startsWith('#')) {
    event.preventDefault(); goToAnchor(url.hash.slice(1), true);
  } else if (url.origin === location.origin && url.pathname === '/api/asset') {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && link.contains(selection.anchorNode)) {
      event.preventDefault();
      return;
    }
    event.preventDefault();
    await imageViewer.openAsset(url, link);
  } else if (!(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0)) {
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && link.contains(selection.anchorNode)) return;
    const nestedImg = link.querySelector('img');
    if (nestedImg?.naturalWidth && nestedImg?.naturalHeight &&
        new URL(nestedImg.currentSrc || nestedImg.src, location.href).href === url.href) {
      event.preventDefault();
      imageViewer.show(nestedImg, link, nestedImg.alt || link.textContent.trim() || '图片');
    }
  }
});
// Restore the original entry before asking. Replay only the approved traversal.
// Only traverse entries from this document. A new push automatically drops
// the old forward branch, and the browser may evict the oldest entries.
function skipUnavailable(next) {
  const direction = Math.sign(next - historyIndex);
  const nav = window.navigation;
  if (nav?.currentEntry) {
    const entries = nav.entries();
    const start = nav.currentEntry.index;
    for (let i = start + direction; entries[i]?.sameDocument; i += direction) {
      const url = new URL(entries[i].url);
      if (url.pathname !== '/') break;
      const target = url.searchParams.get('doc');
      if (!target || model.files.some(file => file.id === target)) {
        history.go(i - start);
        return;
      }
    }
  }
  history.go(historyIndex - next);
}
let historyPrompt, approvedIndex;
window.addEventListener('popstate', async event => {
  const id = new URLSearchParams(location.search).get('doc') || event.state?.id;
  const next = event.state?.readerIndex;
  if (historyPrompt) {
    if (next !== historyIndex) {
      history.go(historyIndex - next);
      return;
    }
    if (historyPrompt.asking) return;
    historyPrompt.asking = true;
    const target = historyPrompt;
    const accepted = await confirmLeave(target.id);
    historyPrompt = null;
    if (accepted) {
      approvedIndex = target.index;
      history.go(target.index - historyIndex);
    }
    return;
  }
  const approved = Number.isInteger(next) && approvedIndex === next;
  approvedIndex = null;
  if (Number.isInteger(next) && next !== historyIndex && id &&
      id !== model.current?.id && !model.files.some(file => file.id === id)) {
    skipUnavailable(next);
    return;
  }
  if (next !== historyIndex && id !== model.current?.id && !approved) {
    const allowed = readingPanel.canLeave();
    if (!allowed || needsTypeConfirmation()) {
      if (Number.isInteger(next)) {
        if (allowed) historyPrompt = { id, index: next };
        history.go(historyIndex - next);
      } else if (model.current) rememberDocument(model.current.id, '', true);
      return;
    }
  }
  if (Number.isInteger(next)) historyIndex = next;
  if (!id || (id !== model.current?.id && !model.files.some(file => file.id === id))) {
    persistPosition();
    showLibraryHome();
    return;
  }
  openDocument(id, { hash: location.hash.slice(1), fromHistory: true });
});

function clearMatches() {
  for (const mark of article.querySelectorAll('mark[data-search]')) mark.replaceWith(document.createTextNode(mark.textContent));
  article.normalize();
  model.matches = [];
  model.matchIndex = -1;
  chapters.results();
  $('#find-count').textContent = '0 / 0';
}
function currentMatch() {
  const hit = model.matches[model.matchIndex];
  return hit && { hit, index: model.matchIndex, top: hit.marks[0].getBoundingClientRect().top };
}
function searchDocument(previous = null) {
  clearTimeout(findTimer);
  clearMatches();
  const query = $('#find-query').value.trim();
  if (!query) return;
  model.matches = searchRuns(article, query);
  if (model.matches.length) selectMatch(nearestMatch(model.matches, previous?.hit, previous?.index), previous?.top);
}
function selectMatch(index, top) {
  if (!model.matches.length) return;
  model.matches[model.matchIndex]?.marks.forEach(mark => mark.classList.remove('current'));
  model.matchIndex = (index + model.matches.length) % model.matches.length;
  const { marks } = model.matches[model.matchIndex];
  marks.forEach(mark => mark.classList.add('current'));
  chapters.results();
  pane.scrollTop += marks[0].getBoundingClientRect().top - (top ?? pane.getBoundingClientRect().top + pane.clientHeight / 3);
  $('#find-count').textContent = `${model.matchIndex + 1} / ${model.matches.length}${model.matches.length === 3000 ? '+' : ''}`;
}
function showFind() { $('#find-bar').hidden = false; $('#find-query').focus(); $('#find-query').select(); }
function closeFind() {
  clearTimeout(findTimer);
  clearMatches();
  if (!$('#search-pane').hidden) {
    readingPanel.closeTransient('results');
  }
  $('#find-bar').hidden = true;
  $('#find-button').focus();
}
$('#find-button').addEventListener('click', showFind);
$('#find-close').addEventListener('click', closeFind);
$('#find-query').addEventListener('input', () => { clearTimeout(findTimer); findTimer = setTimeout(searchDocument, 120); });
$('#find-query').addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); selectMatch(model.matchIndex + (event.shiftKey ? -1 : 1)); } });
$('#find-previous').addEventListener('click', () => selectMatch(model.matchIndex - 1));
$('#find-next').addEventListener('click', () => selectMatch(model.matchIndex + 1));
const selectionToolbar = $('#selection-toolbar');
selectionToolbar.addEventListener('pointerdown', event => event.preventDefault());
selectionToolbar.querySelectorAll('[data-highlight-color]').forEach(button => button.addEventListener('click', () => saveDirectHighlight(button.dataset.highlightColor)));
selectionToolbar.querySelector('[data-selection-action="note"]').addEventListener('click', () => {
  if (!model.pendingSelection) return;
  const anchor = model.pendingSelection;
  hideSelectionToolbar(false);
  readingPanel.edit('annotations', null, anchor);
});
selectionToolbar.querySelector('[data-selection-action="cloze"]').addEventListener('click', () => {
  if (!model.pendingSelection) return;
  const anchor = model.pendingSelection;
  hideSelectionToolbar(false);
  readingPanel.edit('clozes', null, anchor);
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
  if (event.defaultPrevented || event.isComposing || $('.diagram.is-expanded')) return;
  const openDialog = $('dialog[open]');
  if (event.key === 'Escape') {
    if (openDialog) return;
    if (!$('#find-bar').hidden) closeFind();
    else tools.exitFocus();
    return;
  }
  const matched = matchGlobalShortcut(event);
  if (!matched) return;
  if (openDialog) {
    if (matched.id === 'shortcuts' && openDialog.id === 'shortcuts-dialog') {
      event.preventDefault();
      openDialog.close();
    }
    return;
  }
  switch (matched.id) {
    case 'commands':
      event.preventDefault();
      $('#commands').click();
      break;
    case 'find':
      if (model.current && !model.review.active) { event.preventDefault(); showFind(); }
      break;
    case 'shortcuts':
      event.preventDefault();
      openShortcuts();
      break;
    case 'toggle-library':
      event.preventDefault();
      $('#toggle-library').click();
      break;
    case 'toggle-outline':
      if (model.current) { event.preventDefault(); $('#toc-toggle').click(); }
      break;
    case 'open-editor':
      if (model.current) { event.preventDefault(); tools.openExternal(); }
      break;
    case 'toggle-star':
      if (model.current) { event.preventDefault(); $('#toolbar-star').click(); }
      break;
    case 'toggle-bookmarks':
      if (model.current && !model.review.active) { event.preventDefault(); $('#bookmark-button').click(); }
      break;
    case 'toggle-focus':
      if (model.current) { event.preventDefault(); $('#focus-mode').click(); }
      break;
    case 'toggle-type':
      if (model.current && !model.review.active) { event.preventDefault(); $('#type-button').click(); }
      break;
    case 'toggle-theme':
      event.preventDefault();
      toggleThemeMode();
      break;
    case 'prev-chapter':
      if (model.current && !model.review.active && !$('#chapter-steps').hidden && !$('#chapter-prev').disabled) {
        event.preventDefault();
        $('#chapter-prev').click();
      }
      break;
    case 'next-chapter':
      if (model.current && !model.review.active && !$('#chapter-steps').hidden && !$('#chapter-next').disabled) {
        event.preventDefault();
        $('#chapter-next').click();
      }
      break;
  }
});
$('#toggle-library').addEventListener('click', () => {
  const position = capturePosition();
  const wasFocused = document.body.classList.contains('focus-reading');
  tools.exitFocus();
  const mobile = matchMedia('(max-width:700px)').matches;
  if (mobile && document.body.classList.contains('toc-mobile')) {
    if (!readingPanel.canLeave()) return;
    readingPanel.close();
  }
  if (wasFocused) document.body.classList.toggle(mobile ? 'library-mobile' : 'library-hidden', mobile);
  else document.body.classList.toggle(mobile ? 'library-mobile' : 'library-hidden');
  const visible = mobile ? document.body.classList.contains('library-mobile') : !document.body.classList.contains('library-hidden');
  $('#toggle-library').setAttribute('aria-expanded', visible);
  $('#toggle-library').setAttribute('aria-label', `${visible ? '收起' : '展开'}文档库`);
  refreshSidebarWidths();
  if (position) restorePosition(position);
});
const records = initRecords({ api, toast, element, confirmInApp, updateLibrary, model, openDocument,
  reload: () => tools.favorites.reload() });
const scan = initScan({ model, api, svgIcon, applyLibrary, canLeave: readingPanel.canLeave, review: records.review, recover: records.recover });
let libraryVersion = '';
async function updateLibrary(data, changedIds = [], discardPath) {
  for (const id of changedIds) tabPositions.delete(id);
  visibilityRevision++;
  libraryVersion = '';
  applyLibrary(data, discardPath);
  if (model.current && !replacementId && changedIds.includes(model.current.id)) {
    const owner = model.files.find(file => file.path === model.current.path);
    if (owner && owner.id !== model.current.id) return openDocument(owner.id);
  }
  await refreshCurrent();
}
function renderHome() {
  const hidden = new Set(model.hiddenFiles);
  const files = model.files.filter(file => !hidden.has(file.id));
  $('#breadcrumb').textContent = model.roots.length ? '文档库' : '你的私人阅读空间';
  $('#library-home').hidden = !model.roots.length;
  $('#empty-state').hidden = !!model.roots.length;
  const list = $('#home-files');
  list.replaceChildren();
  for (const file of files.slice(0, 12)) {
    const button = element('button', '', file.relativePath);
    button.onclick = () => openDocument(file.id);
    list.append(button);
  }
  if (!files.length) list.append(element('p', '', '暂无可见文档。'));
  if (files.length > 12) list.append(element('p', '', '其余文档可在左侧文档库查看。'));
}
$('#home-tab').onclick = async () => {
  if (!model.current || model.loading || !readingPanel.canLeave()) return;
  if (needsTypeConfirmation() && !await confirmLeave(null)) return;
  persistPosition();
  history.pushState({ readerIndex: ++historyIndex, home: true }, '', '/');
  showLibraryHome();
};
$('#draft-leave').onclick = async () => {
  if (!model.detachedDraft || workspace.saving()) return;
  const doc = model.current, next = replacementForCurrent()?.id;
  if ((isSelectionEditorOpen() || workspace.hasTypeChanges()) && !await confirmInApp('离开后无法恢复本页草稿。已保存的记录不变。', {
    title: '放弃尚未保存的修改？', cancelText: '继续编辑',
    confirmText: next ? '放弃并打开新稿' : '放弃并返回'
  })) return;
  if (!model.detachedDraft || doc !== model.current || next !== replacementForCurrent()?.id) {
    return toast('文件状态已变化，请重新核对。');
  }
  model.detachedDraft = false;
  if (!next) return returnToLibrary();
  readingPanel.reset();
  await openDocument(next);
};
function returnToLibrary() {
  // Only traverse a known, immediately preceding reader home. Replacing the
  // document with "/" here would create two adjacent copies of the same page.
  if (historyIndex > 0 && history.state?.readerIndex === historyIndex && history.state.fromHome) {
    // Do not start an automatic reread of the removed file before popstate.
    ++model.loadSequence;
    model.loading = true;
    refreshing = false;
    approvedIndex = historyIndex - 1;
    history.back();
    return;
  }
  showLibraryHome();
}
function showLibraryHome() {
  ++model.loadSequence;
  restoring = refreshing = model.loading = false;
  clearSourceNotice();
  clearTimeout(progressTimer);
  workspace.cancelReview();
  hideSelectionToolbar();
  if (!$('#find-bar').hidden) closeFind();
  model.current = null;
  jump.update();
  tools.sync();
  model.annotations = [];
  model.clozes = [];
  readingPanel.reset();
  updateReadingCounts();
  article.replaceChildren();
  $('#document-view').hidden = true;
  renderHome();
  renderLibrary();
  pane.scrollTop = 0;
  updateProgress();
  chapters.render([]);
  $('#breadcrumb').title = '';
  document.title = '鎏页';
  history.replaceState({ readerIndex: historyIndex, home: true }, '', '/');
}
function trackAssociations(data) {
  model.associated = new Set((data.scanInfo?.retained || []).map(item => item.active));
  for (const group of data.scanInfo?.groups || []) for (const id of group.active) model.associated.add(id);
  model.reservedTargets = new Set(model.associated);
  for (const item of data.scanInfo?.retained || []) if (item.returned) model.reservedTargets.add(item.returned.id);
}
function applyLibrary(data, discardPath) {
  trackAssociations(data);
  const key = JSON.stringify([data.files, data.roots, data.hiddenFiles]);
  model.files = data.files;
  model.roots = data.roots;
  const current = model.current;
  if (current && model.detachedDraft) {
    if (model.files.some(file => file.id === current.id)) {
      model.detachedDraft = false;
      toast('原文件已恢复，可继续编辑。');
    }
    readingPanel.syncDraft();
  } else if (current && !model.roots.some(root => root.id === current.rootId) &&
      !model.files.some(file => file.id === current.id)) {
    if (discardPath !== current.path && (isSelectionEditorOpen() || workspace.hasTypeChanges() || workspace.saving())) {
      model.detachedDraft = true;
      clearSourceNotice();
      readingPanel.syncDraft();
    } else if (!replacementForCurrent()) returnToLibrary();
  }
  if (Array.isArray(data.hiddenFiles)) {
    model.hiddenFiles = data.hiddenFiles;
    if ($('#hidden-dialog').open) renderHiddenDialog();
  }
  if (key !== model.libraryKey) {
    model.libraryKey = key;
    renderLibrary();
    tools.refreshTabs();
    tools.favorites.sync();
    workspace.refresh();
    if (!model.current && $('#document-view').hidden) renderHome();
  }
  if (model.detachedDraft) { scan.update(data); return; }
  const replacement = replacementForCurrent();
  if (replacement && (replacementId || workspace.editingType())) {
    if (replacementId !== replacement.id) showReplacement(replacement);
  } else if (replacementId) clearSourceNotice();
  scan.update(data);
}
async function refreshCurrent() {
  disconnected = false;
  connectionStatus();
  for (const [id, { position }] of unsaved) {
    if (!model.files.some(file => file.id === id)) {
      unsaved.delete(id);
      connectionStatus();
    } else if (!saving.has(id)) writePosition(position);
  }
  if (model.current && !model.detachedDraft && !model.loading && !isSelectionEditorOpen() && !workspace.reviewing()) {
    const latest = model.files.find(file => file.id === model.current.id);
    if (!latest) {
      const replacement = model.files.find(file => file.path === model.current.path);
      if (replacement) {
        if (replacementId || workspace.editingType()) {
          if (replacementId !== replacement.id || openSource.disabled !== workspace.saving()) showReplacement(replacement);
          return;
        }
        tabPositions.delete(replacement.id);
        return openDocument(replacement.id);
      }
    }
    if (readFailures || !latest || latest.rootId !== model.current.rootId || latest.revision !== model.current.revision || latest.path !== model.current.path) await openDocument(model.current.id, { refresh: true });
  }
}
async function poll() {
  try {
    if (!document.hidden) {
      if (disconnected) model.token = (await api('bootstrap')).token;
      const params = new URLSearchParams({ poll: '1', doc: model.current?.id || '', since: libraryVersion });
      const revision = visibilityRevision, preferenceTicket = preferenceRevision;
      const data = await api('library?' + params);
      if (revision !== visibilityRevision) return;
      if (!writingPreferences && preferenceTicket === preferenceRevision && data.preferences &&
          JSON.stringify(data.preferences) !== JSON.stringify(savedPreferences)) receivePreferences(data.preferences);
      if (!data.unchanged) applyLibrary(data);
      libraryVersion = data.version || '';
      await refreshCurrent();
    }
  }
  catch { disconnected = true; connectionStatus(); }
  finally { setTimeout(poll, 2000); }
}
async function boot() {
  try {
    readAppearance();
    const pending = pendingLayout();
    if (pending) toast('正在核对刷新前提交的排版…');
    const data = await api(pending || recoveryKeys.length ? 'bootstrap?pendingLayout=1' : 'bootstrap');
    if (pending) dismissToast();
    $('#pick-folder').hidden = !data.canPickFolder;
    Object.assign(model, {
      token: data.token,
      files: data.files,
      roots: data.roots,
      hiddenFiles: data.hiddenFiles || [],
      canShutdown: Boolean(data.canShutdown),
      editors: Array.isArray(data.editors) ? data.editors : [],
      preferences: data.preferences
    });
    tools.syncEditors();
    $('#sort-menu').querySelectorAll('[data-sort]').forEach(b => b.classList.toggle('active', b.dataset.sort === model.sortOrder));
    savedPreferences = { ...data.preferences };
    if (recoveryKeys.length) appearanceFailure(new Error('请核对上次离开时的修改。'));
    applyPreferences();
    trackAssociations(data);
    scan.update(data);
    renderLibrary();
    const last = tools.startupTab(data.lastDocument);
    const id = new URLSearchParams(location.search).get('doc') || (!history.state?.home && last);
    if (id) {
      if (history.state?.id !== id) rememberDocument(id, location.hash, true);
      await openDocument(id, { hash: location.hash.slice(1), fromHistory: true });
    } else {
      history.replaceState({ readerIndex: historyIndex, home: true }, '', '/');
      renderHome();
      tools.sync();
    }
    if (pending) {
      clearPendingLayout();
      const { fontSize, layout } = data.preferences;
      if ((pending.fontSize !== undefined && pending.fontSize !== fontSize) || !layout || Object.keys(pending.layout).some(k => pending.layout[k] !== layout?.[k])) {
        workspace.recoverLayout(pending);
      }
    }
    if (recoveryNotice) toast(recoveryNotice);
    poll();
  } catch (error) { toast(`启动失败：${error.message}。请启动本地服务后刷新页面。`); }
}
boot();
