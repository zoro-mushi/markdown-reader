import { initFavorites } from './favorites.js';
const $ = selector => document.querySelector(selector);

export function initReaderTools({
  model, api, svgIcon, toast, openDocument, showFolderDialog, renderLibrary, loadBrowserPreference, saveBrowserPreference,
  ensureDocumentVisible, refreshSidebarWidths, capturePosition, restorePosition, updateProgress
}) {
  const body = document.body;
  const tabs = $('#doc-tabs');
  const dialog = $('#doc-dialog');
  const query = $('#file-query');
  const focus = $('#focus-mode');
  const picker = $('#pick-folder');
  const ids = [];
  const icons = {
    'saved-docs': 'star', 'recent-docs': 'history', 'quick-reveal': 'folderOpen', 'quick-copy': 'copy',
    'annotation-button': 'marker', 'cloze-button': 'gap', 'find-button': 'search',
    'toc-toggle': 'outline', 'focus-mode': 'focus', 'doc-menu': 'more', locate: 'locate',
    'menu-locate': 'locate', 'reveal-file': 'folderOpen', 'copy-path': 'copy',
    'copy-relative': 'copy', 'menu-add': 'plus', 'pick-folder': 'folderOpen'
  };
  for (const [id, icon] of Object.entries(icons)) document.getElementById(id).prepend(svgIcon(icon));
  for (const [selector, icon] of Object.entries({
    '#toggle-library': 'panel', '.brand-icon': 'book', '.add-folder span': 'plus',
    '.hidden-icon': 'eye', '.sort-icon': 'sort', '.folder-toggle-all-icon': 'collapse',
    '#appearance': 'sliders', '.file-search span:last-child': 'search'
  })) $(selector).replaceChildren(svgIcon(icon));

  function readIds(key) {
    return loadBrowserPreference(key, [], JSON.parse, list => Array.isArray(list) && list.every(id => typeof id === 'string'));
  }
  const favorites = initFavorites({ model, svgIcon, toast, api, locate, openDocument });
  let recent = readIds('moye_recent');
  function quickList(title, entries) {
    const quick = $('#quick-dialog');
    $('#saved-query').hidden = true;
    const list = $('#quick-list');
    $('#quick-dialog h2').textContent = title;
    list.replaceChildren();
    const files = new Map(model.files.map(file => [file.id, file]));
    for (const id of entries) {
      const file = files.get(id);
      if (!file || model.hiddenFiles.includes(id)) continue;
      const button = document.createElement('button');
      const detail = document.createElement('small');
      detail.textContent = file.path;
      button.append(file.name, detail);
      button.onclick = () => { quick.close(); openDocument(id); };
      list.append(button);
    }
    if (!list.childElementCount) list.textContent = '暂无可显示的文档';
    quick.showModal();
  }
  $('#recent-docs').onclick = () => quickList('最近阅读', recent);
  $('#quick-reveal').onclick = () => $('#reveal-file').click();
  $('#quick-copy').onclick = () => $('#copy-path').click();

  function refreshTabs() {
    const files = new Map(model.files.map(file => [file.id, file]));
    for (let i = ids.length - 1; i >= 0; i--) if (!files.has(ids[i])) ids.splice(i, 1);
    tabs.replaceChildren();
    tabs.hidden = ids.length === 0 || (ids.length === 1 && ids[0] === model.current?.id);
    if (tabs.hidden) return;
    for (const id of ids) {
      const file = files.get(id);
      const item = document.createElement('div');
      const tab = document.createElement('button');
      const close = document.createElement('button');
      item.className = 'doc-tab';
      item.classList.toggle('current', id === model.current?.id);
      tab.textContent = file.name;
      tab.title = file.path;
      tab.setAttribute('aria-current', String(id === model.current?.id));
      tab.onclick = () => { if (model.current?.id !== id) openDocument(id); };
      close.title = '关闭 ' + file.name;
      close.setAttribute('aria-label', close.title);
      close.append(svgIcon('close'));
      close.onclick = () => {
        if (model.current?.id === id && !document.dispatchEvent(new Event('reader-navigate', { cancelable: true }))) return;
        const index = ids.indexOf(id);
        ids.splice(index, 1);
        if (id === model.current?.id) openDocument(ids[index] || ids[index - 1]);
        else refreshTabs();
      };
      item.append(tab, close);
      tabs.append(item);
    }
    tabs.querySelector('.current')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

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
    for (const button of [focus, $('#doc-menu'), $('#breadcrumb'), $('#locate')]) button.disabled = !doc;
    headings = doc ? [...$('#article').querySelectorAll('h1,h2,h3,h4,h5,h6')] : [];
    $('.document-meta').hidden = $('#file-tools').hidden = !doc;
    favorites.sync();
    if (doc && record) {
      recent = [doc.id, ...recent.filter(id => id !== doc.id)].slice(0, 30);
      saveBrowserPreference('moye_recent', JSON.stringify(recent));
    }
    if (doc) {
      if (!ids.includes(doc.id)) ids.push(doc.id);
      const { words, codeBlocks, codeLines, images } = doc.stats;
      const duration = words ? '约 ' + Math.ceil(words / 350) + ' 分钟' : '无正文';
      $('#document-label').replaceChildren(svgIcon('file'), words.toLocaleString('zh-CN') + ' 字', svgIcon('clock'), duration);
      $('#doc-path').textContent = doc.path;
      $('#doc-stats').textContent = [
        words + ' 字', duration, codeBlocks + ' 个代码块', codeLines + ' 行代码',
        images + ' 张图片', doc.headings.length + ' 个标题', (doc.size / 1024).toFixed(1) + ' KB'
      ].join(' · ');
    } else {
      dialog.close();
      exitFocus();
    }
    refreshTabs();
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
  $('#exit-focus').prepend(svgIcon('exit'));
  $('#exit-focus').onclick = exitFocus;
  $('#focus-settings').append(svgIcon('sliders'));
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
    (on ? $('#exit-focus') : focus).focus({ preventScroll: true });
    focus.setAttribute('aria-pressed', String(on));
    focus.title = on ? '退出专注阅读（Esc）' : '专注阅读';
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
  $('#locate').onclick = $('#menu-locate').onclick = () => locate(model.current);
  for (const select of ['#breadcrumb', '#doc-menu', '#document-label']) {
    $(select).onclick = () => dialog.showModal();
  }
  $('#menu-add').onclick = () => { dialog.close(); showFolderDialog(); };
  $('#reveal-file').onclick = async () => {
    try {
      await api('system/reveal-document', { id: model.current.id });
      dialog.close();
    } catch (error) { toast(error.message); }
  };
  for (const [selector, key] of [['#copy-path', 'path'], ['#copy-relative', 'relativePath']]) {
    $(selector).onclick = async () => {
      try {
        await navigator.clipboard.writeText(model.current[key]);
        dialog.close();
        toast('已复制路径');
      } catch { toast('复制失败，请选中上方路径手动复制'); }
    };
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

  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || $('dialog[open]') || $('.diagram.is-expanded')) return;
    if (event.key === 'Escape' && $('#find-bar').hidden) exitFocus();
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      if (openLibrary() === false) return;
      query.select();
      query.focus();
    }
  });
  query.placeholder = '搜索文档   Ctrl K';
  let active;
  function progress(percent, heading) {
    if (!$('#focus-progress').hidden) {
      $('#focus-title').textContent = model.current?.title || '';
      $('#focus-heading').textContent = heading?.textContent || model.current?.title || '';
      $('#focus-progress progress').value = percent;
      $('#focus-percent').textContent = percent + '%';
      const remaining = Math.ceil((model.current?.stats.words || 0) * (100 - percent) / 35000);
      $('#focus-time').textContent = remaining ? '约剩 ' + remaining + ' 分钟' : '';
    }
    if (active?.isConnected && active.dataset.anchor === heading?.id) return;
    active?.classList.remove('active');
    const toc = $('#toc');
    active = heading && [...toc.children].find(link => link.dataset.anchor === heading.id);
    if (active) {
      active.classList.add('active');
      if (toc.clientHeight) active.scrollIntoView({ block: 'nearest' });
    }
  }
  return { sync, favorites, refreshTabs, exitFocus, progress, headingAt };
}
