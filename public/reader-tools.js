import { copyFeedback } from './copy-feedback.js';
import { initTabs } from './document-tabs.js';
import { initCommands } from './commands.js';
import { initFavorites } from './favorites.js';
const $ = selector => document.querySelector(selector);

export function initReaderTools({
  model, api, svgIcon, toast, openDocument, showFolderDialog, renderLibrary, loadBrowserPreference, saveBrowserPreference,
  ensureDocumentVisible, refreshSidebarWidths, capturePosition, restorePosition, updateProgress, jump, shutdownService,
  openShortcuts, toggleThemeMode, shortcutHint
}) {
  const body = document.body;
  const dialog = $('#doc-dialog');
  const query = $('#file-query');
  const focus = $('#focus-mode');
  const picker = $('#pick-folder');

  const icons = {
    'saved-docs': 'star', 'recent-docs': 'history', 'quick-reveal': 'folderOpen', 'quick-copy': 'copy',
    'annotation-button': 'marker', 'cloze-button': 'gap', 'find-button': 'search',
    'toc-toggle': 'outline', 'focus-mode': 'focus', 'doc-menu': 'more', locate: 'locate',
    'menu-locate': 'locate', 'reveal-file': 'folderOpen', 'copy-path': 'copy',
    'copy-relative': 'copy', 'menu-tabs': 'panel', 'menu-add': 'plus', 'pick-folder': 'folderOpen',
    'menu-appearance': 'palette', 'menu-shortcuts': 'keyboard', 'shortcuts-open': 'keyboard'
  };
  for (const [id, icon] of Object.entries(icons)) document.getElementById(id).prepend(svgIcon(icon));
  for (const [selector, icon] of Object.entries({
    '#toggle-library': 'panel', '.brand-icon': 'book', '.add-folder span': 'plus',
    '.hidden-icon': 'eye', '.sort-icon': 'sort', '.folder-toggle-all-icon': 'collapse',
    '#appearance': 'palette', '.file-search span:last-child': 'search'
  })) $(selector).replaceChildren(svgIcon(icon));

  const formatHint = typeof shortcutHint === 'function' ? shortcutHint : () => '';
  const withHint = (base, id) => {
    const key = formatHint(id);
    return key ? `${base}（${key}）` : base;
  };
  const cmdKbd = $('#commands kbd');
  if (cmdKbd && formatHint('commands')) cmdKbd.textContent = formatHint('commands').replaceAll('+', ' ');
  const menuShortcuts = $('#menu-shortcuts');
  if (menuShortcuts && formatHint('shortcuts')) {
    const kbd = document.createElement('kbd');
    kbd.textContent = formatHint('shortcuts');
    menuShortcuts.append(kbd);
  }
  $('#toggle-library').title = withHint('文档库', 'toggle-library');
  $('#toc-toggle').title = withHint('章节目录', 'toggle-outline');
  $('#find-button').title = withHint('查找正文', 'find');
  $('#type-button').title = withHint('阅读排版', 'toggle-type');
  $('#bookmark-button').title = withHint('文档书签', 'toggle-bookmarks');
  $('#shortcuts-open').title = withHint('快捷键一览', 'shortcuts');
  focus.title = withHint('专注阅读', 'toggle-focus');

  let preferredEditorId = loadBrowserPreference('moye_external_editor', '', value => value, value => typeof value === 'string');
  function availableEditors() {
    return model.editors?.length ? model.editors : [{ id: 'default', label: '系统默认程序' }];
  }
  function preferredEditor() {
    const list = availableEditors();
    return list.find(item => item.id === preferredEditorId) || list[0];
  }
  function editorActionLabel(editor) {
    return editor.id === 'default' ? '用系统默认程序打开' : `用 ${editor.label} 编辑`;
  }
  function currentLineFor(docId) {
    if (docId !== model.current?.id) return undefined;
    const heading = headingAt($('#reading-pane').getBoundingClientRect().top + 120);
    const line = Number(heading?.dataset.line);
    return Number.isInteger(line) && line > 0 ? line : undefined;
  }
  const quickEditorMenu = $('#quick-editor-menu');
  const quickOpenMenu = $('#quick-open-menu');
  const toolbarEditorGroup = $('#toolbar-editor-group');
  const toolbarEditMenu = $('#toolbar-edit-menu');
  const toolbarEditorPopover = $('#toolbar-editor-popover');
  function closeEditorMenu() {
    if (!quickEditorMenu.hidden) {
      quickEditorMenu.hidden = true;
      quickOpenMenu.setAttribute('aria-expanded', 'false');
    }
    if (!toolbarEditorPopover.hidden) {
      toolbarEditorPopover.hidden = true;
      toolbarEditMenu.setAttribute('aria-expanded', 'false');
    }
  }
  function populateEditorMenu(container, list, pref) {
    container.replaceChildren();
    for (const item of list) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.setAttribute('role', 'menuitemradio');
      btn.setAttribute('aria-checked', String(item.id === pref.id));
      btn.textContent = (item.id === pref.id ? '✓ ' : '') + editorActionLabel(item);
      btn.onclick = () => {
        closeEditorMenu();
        openExternal(model.current?.id, item.id);
      };
      container.append(btn);
    }
  }
  function syncEditors() {
    const list = availableEditors();
    const pref = preferredEditor();
    const label = editorActionLabel(pref);
    const hasDoc = Boolean(model.current);
    toolbarEditorGroup.hidden = !hasDoc;
    const toolbarEdit = $('#toolbar-edit');
    toolbarEdit.hidden = !hasDoc;
    toolbarEdit.disabled = !hasDoc;
    toolbarEdit.title = withHint(label, 'open-editor');
    toolbarEdit.setAttribute('aria-label', label);
    toolbarEdit.replaceChildren(svgIcon('edit'));

    toolbarEditMenu.hidden = list.length <= 1;
    toolbarEditMenu.disabled = !hasDoc;
    toolbarEditMenu.replaceChildren(svgIcon('chevron'));
    populateEditorMenu(toolbarEditorPopover, list, pref);

    const quickBtn = $('#quick-open-editor');
    quickBtn.disabled = !hasDoc;
    quickBtn.title = withHint(label, 'open-editor');
    quickBtn.replaceChildren(svgIcon('edit'), label);

    quickOpenMenu.hidden = list.length <= 1;
    quickOpenMenu.disabled = !hasDoc;
    quickOpenMenu.replaceChildren(svgIcon('chevron'));
    populateEditorMenu(quickEditorMenu, list, pref);

    const openEditor = $('#open-editor');
    openEditor.disabled = !hasDoc;
    openEditor.replaceChildren(svgIcon('edit'), label);

    const choices = $('#doc-editor-choices');
    choices.hidden = list.length <= 1;
    choices.replaceChildren();
    for (const item of list) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'editor-choice';
      btn.setAttribute('aria-pressed', String(item.id === pref.id));
      btn.textContent = item.label;
      btn.disabled = !hasDoc;
      btn.onclick = async () => {
        if (await openExternal(model.current?.id, item.id)) dialog.close();
      };
      choices.append(btn);
    }
  }
  async function openExternal(docId = model.current?.id, editorId = preferredEditor().id) {
    if (!docId) return false;
    const list = availableEditors();
    const target = list.find(item => item.id === editorId) || list[0];
    if (preferredEditorId !== target.id) {
      preferredEditorId = target.id;
      saveBrowserPreference('moye_external_editor', preferredEditorId);
      syncEditors();
    }
    const line = currentLineFor(docId);
    try {
      const result = await api('system/open-document', { id: docId, editor: target.id, ...(line ? { line } : {}) });
      toast(`已调用 ${result.editor.label} 打开文档`);
      return true;
    } catch (error) {
      toast(error.message);
      return false;
    }
  }
  quickOpenMenu.onclick = event => {
    event.stopPropagation();
    const open = quickEditorMenu.hidden;
    closeEditorMenu();
    if (open) {
      quickEditorMenu.hidden = false;
      quickOpenMenu.setAttribute('aria-expanded', 'true');
      quickEditorMenu.firstChild?.focus({ preventScroll: true });
    }
  };
  toolbarEditMenu.onclick = event => {
    event.stopPropagation();
    const open = toolbarEditorPopover.hidden;
    closeEditorMenu();
    if (open) {
      toolbarEditorPopover.hidden = false;
      toolbarEditMenu.setAttribute('aria-expanded', 'true');
      toolbarEditorPopover.firstChild?.focus({ preventScroll: true });
    }
  };
  document.addEventListener('click', event => {
    if (!quickEditorMenu.hidden && !quickEditorMenu.contains(event.target) && !quickOpenMenu.contains(event.target)) {
      quickEditorMenu.hidden = true;
      quickOpenMenu.setAttribute('aria-expanded', 'false');
    }
    if (!toolbarEditorPopover.hidden && !toolbarEditorPopover.contains(event.target) && !toolbarEditMenu.contains(event.target)) {
      toolbarEditorPopover.hidden = true;
      toolbarEditMenu.setAttribute('aria-expanded', 'false');
    }
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !document.querySelector('dialog[open]')) {
      if (!toolbarEditorPopover.hidden) {
        event.preventDefault();
        event.stopPropagation();
        closeEditorMenu();
        toolbarEditMenu.focus({ preventScroll: true });
      } else if (!quickEditorMenu.hidden) {
        event.preventDefault();
        event.stopPropagation();
        closeEditorMenu();
        quickOpenMenu.focus({ preventScroll: true });
      }
    }
  }, true);
  $('#toolbar-edit').onclick = $('#quick-open-editor').onclick = () => openExternal(model.current?.id);
  $('#open-editor').onclick = async () => {
    if (await openExternal(model.current?.id)) dialog.close();
  };

  function readIds(key) {
    return loadBrowserPreference(key, [], JSON.parse, list => Array.isArray(list) && list.every(id => typeof id === 'string'));
  }
  const favorites = initFavorites({ model, svgIcon, toast, api, locate, openDocument, openExternal, preferredEditor });
  const tabs = initTabs({ favorites, locate, model, svgIcon, openDocument, loadBrowserPreference, saveBrowserPreference, toast, openExternal, preferredEditor });
  initCommands({ tabs, readIds, model, openDocument, openLibrary, reopen: tabs.reopen, jump, shutdownService, openExternal, preferredEditor, availableEditors, openShortcuts, toggleThemeMode, shortcutHint: formatHint });
  $('#recent-docs').onclick = () => favorites.showRecent(readIds('moye_recent'));
  $('#quick-reveal').onclick = () => $('#reveal-file').click();
  $('#quick-copy').onclick = () => copyFeedback($('#quick-copy'), '路径',
    () => navigator.clipboard.writeText(model.current.path), toast, '复制失败，请打开文档信息手动复制路径');

  let headings = [];
  function headingAt(limit) {
    let low = 0, high = headings.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (headings[mid].getBoundingClientRect().top < limit) low = mid + 1;
      else high = mid;
    }
    return headings[low - 1];
  }
  function sync(record = false) {
    const doc = model.current;
    closeEditorMenu();
    for (const button of [focus, $('#doc-menu'), $('#breadcrumb'), $('#locate')]) button.disabled = !doc;
    headings = doc ? [...$('#article').querySelectorAll('h1,h2,h3,h4,h5,h6')] : [];
    $('.document-meta').hidden = $('#file-tools').hidden = !doc;
    document.querySelectorAll('[data-doc-sep]').forEach(el => { el.hidden = !doc; });
    favorites.sync();
    syncEditors();
    if (doc && record) {
      const recent = [doc.id, ...readIds('moye_recent').filter(id => id !== doc.id)].slice(0, 30);
      saveBrowserPreference('moye_recent', JSON.stringify(recent));
    }
    if (doc) {
      const { words, codeBlocks, codeLines, images } = doc.stats;
      const duration = words ? '约 ' + Math.ceil(words / 350) + ' 分钟' : '无正文';
      $('#document-label').replaceChildren(svgIcon('file'), words.toLocaleString('zh-CN') + ' 字', svgIcon('clock'), duration);
      $('#doc-path').textContent = doc.path;
      syncDocStats();
    } else {
      dialog.close();
      exitFocus();
    }
    tabs.sync();
  }

  const fold = $('#fold-tools');
  function foldTools(collapsed) {
    body.classList.toggle('tools-folded', collapsed);
    fold.setAttribute('aria-expanded', String(!collapsed));
    fold.textContent = collapsed ? '展开工具栏' : '收起工具栏';
  }
  fold.onclick = () => {
    const position = capturePosition();
    foldTools(!body.classList.contains('tools-folded'));
    restorePosition(position);
    updateProgress();
  };
  $('#focus-settings').append(svgIcon('palette'));
  $('#focus-settings').onclick = () => $('#appearance-dialog').showModal();
  $('#focus-marks').append(svgIcon('eye'));
  $('#focus-marks').onclick = () => {
    $('#focus-marks').setAttribute('aria-pressed', String(body.classList.toggle('show-marks')));
  };
  function setFocus(on) {
    if (on && !document.dispatchEvent(new Event('reader-focus', { cancelable: true }))) return;
    const position = capturePosition();
    body.classList.remove('library-mobile', 'toc-mobile');
    body.classList.toggle('focus-reading', on);
    foldTools(false);
    body.classList.remove('show-marks');
    $('#focus-marks').setAttribute('aria-pressed', 'false');
    focus.focus({ preventScroll: true });
    focus.setAttribute('aria-pressed', String(on));
    focus.title = on ? '退出专注阅读（Esc）' : withHint('专注阅读', 'toggle-focus');
    focus.setAttribute('aria-label', focus.title);
    focus.replaceChildren(svgIcon(on ? 'exit' : 'focus'));
    $('#focus-progress').hidden = !on;
    document.dispatchEvent(new Event('reader-layout'));
    refreshSidebarWidths();
    if (position) restorePosition(position);
    updateProgress();
  }
  function exitFocus() {
    if (body.classList.contains('focus-reading')) setFocus(false);
  }
  focus.onclick = () => setFocus(!body.classList.contains('focus-reading'));

  function openLibrary() {
    const position = capturePosition();
    if (innerWidth <= 950 && !document.dispatchEvent(new Event('reader-library', { cancelable: true }))) return false;
    exitFocus();
    body.classList.remove('library-hidden', 'toc-mobile');
    body.classList.toggle('library-mobile', innerWidth <= 700);
    refreshSidebarWidths();
    if (position) restorePosition(position);
  }
  function locate(doc) {
    dialog.close();
    if (!doc) return;
    if (openLibrary() === false) return;
    if (model.hiddenFiles.includes(doc.id)) {
      toast('当前文档已隐藏', { text: '查看隐藏文档', onClick: () => $('#hidden-toggle').click() });
      return;
    }
    const previous = query.value;
    query.value = '';
    ensureDocumentVisible(doc.id);
    renderLibrary();
    const item = [...document.querySelectorAll('.tree-star')].find(button => button.dataset.file === doc.id)?.closest('.file-item');
    if (!item) return toast('当前文档已不在文档库中');
    item.scrollIntoView({ block: 'center' });
    item.focus({ preventScroll: true });
    if (previous) toast('已暂时清除筛选', {
      text: '恢复筛选', onClick: () => { query.value = previous; renderLibrary(); }
    });
  }
  function syncDocStats() {
    const doc = model.current;
    if (!doc) return;
    const { words, codeBlocks, codeLines, images } = doc.stats;
    const duration = words ? '约 ' + Math.ceil(words / 350) + ' 分钟' : '无正文';
    const parts = [
      words + ' 字', duration, codeBlocks + ' 个代码块', codeLines + ' 行代码',
      images + ' 张图片', doc.headings.length + ' 个标题', (doc.size / 1024).toFixed(1) + ' KB'
    ];
    const annotations = $('#annotation-count')?.textContent?.trim();
    const clozes = $('#cloze-count')?.textContent?.trim();
    if (annotations && annotations !== '0') parts.push(annotations + ' 条标注');
    if (clozes && clozes !== '0') parts.push(clozes + ' 处挖空');
    $('#doc-stats').textContent = parts.join(' · ');
  }
  $('#locate').onclick = $('#menu-locate').onclick = () => locate(model.current);
  for (const select of ['#breadcrumb', '#doc-menu', '#document-label']) {
    $(select).onclick = () => { syncDocStats(); dialog.showModal(); };
  }
  $('#menu-add').onclick = () => { dialog.close(); showFolderDialog(); };
  $('#reveal-file').onclick = async () => {
    try {
      await api('system/reveal-document', { id: model.current.id });
      dialog.close();
    } catch (error) { toast(error.message); }
  };
  for (const [selector, key] of [['#copy-path', 'path'], ['#copy-relative', 'relativePath']]) {
    $(selector).onclick = () => copyFeedback($(selector), key === 'path' ? '完整路径' : '相对路径',
      () => navigator.clipboard.writeText(model.current[key]), toast, '复制失败，请选中上方路径手动复制');
  }

  picker.onclick = async () => {
    picker.disabled = true;
    $('#folder-error').textContent = '请在系统窗口中选择文件夹';
    try {
      const { path } = await api('system/pick-folder', {});
      $('#folder-error').textContent = '';
      if (path && $('#folder-dialog').open) $('#folder-path').value = path;
    } catch (error) { $('#folder-error').textContent = error.message; }
    finally { picker.disabled = false; }
  };

  query.placeholder = '搜索文件名或路径';
  function progress(percent, heading) {
    if (!$('#focus-progress').hidden) {
      $('#focus-title').textContent = model.current?.title || '';
      $('#focus-heading').textContent = heading?.textContent || model.current?.title || '';
      $('#focus-progress progress').value = percent;
      $('#focus-percent').textContent = percent + '%';
      const remaining = Math.ceil((model.current?.stats.words || 0) * (100 - percent) / 35000);
      $('#focus-time').textContent = remaining ? '约剩 ' + remaining + ' 分钟' : '';
    }
  }
  syncEditors();
  return { sync, syncEditors, openExternal, favorites, startupTab: tabs.startup, refreshTabs: tabs.refresh, exitFocus, progress, headingAt };
}
