import { copyFeedback } from './copy-feedback.js';
const $ = selector => document.querySelector(selector);
const key = 'moye_favorites';

export function parseFavorites(raw) {
  const ids = raw === null ? [] : JSON.parse(raw);
  if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string')) throw new Error('收藏数据无法识别');
  return new Set(ids);
}

export function initFavorites({ model, svgIcon, toast, api, locate, openDocument, externalEditor }) {
  const dialog = $('#quick-dialog');
  const list = $('#quick-list');
  const query = $('#saved-query');
  const toolbar = $('#toolbar-star');
  let saved = new Set();
  let menu, recent;
  function paint(button, id, withText = false) {
    const selected = saved.has(id);
    const label = selected ? '取消收藏' : '收藏文档';
    button.title = label;
    button.setAttribute('aria-label', label);
    button.setAttribute('aria-pressed', String(selected));
    button.replaceChildren(svgIcon('star'));
    if (withText) button.append(label);
  }
  function sync() {
    toolbar.hidden = !model.current;
    for (const button of [toolbar, $('#star-file'), $('#menu-star')]) {
      paint(button, model.current?.id, button !== toolbar);
    }
    for (const button of document.querySelectorAll('.tree-star')) {
      if (button.getAttribute('aria-pressed') !== String(saved.has(button.dataset.file))) paint(button, button.dataset.file);
    }
    if (dialog.open && !query.hidden) draw();
  }
  function reload() {
    try { saved = parseFavorites(localStorage.getItem(key)); }
    catch { toast('无法读取收藏，请检查浏览器站点数据，原记录未改动'); }
    sync();
  }
  async function change(id, add, before) {
    if (!id) return;
    const write = () => {
      const ids = parseFavorites(localStorage.getItem(key));
      const entries = [...ids];
      const index = entries.indexOf(id);
      if (add && index < 0) {
        const next = entries.indexOf(before);
        entries.splice(next < 0 ? entries.length : next, 0, id);
      } else if (!add && index >= 0) entries.splice(index, 1);
      else return null;
      localStorage.setItem(key, JSON.stringify(entries));
      return { next: entries[index] };
    };
    try {
      const result = navigator.locks ? await navigator.locks.request(key, write) : write();
      reload();
      if (result && !add) {
        const name = model.files.find(file => file.id === id)?.name || '文档';
        toast('已取消收藏《' + name + '》', { text: '撤销', onClick: () => change(id, true, result.next) });
      }
    } catch { toast('收藏未保存，请检查站点存储权限、容量或数据格式'); }
  }
  for (const button of [toolbar, $('#star-file'), $('#menu-star')]) {
    button.onclick = () => change(model.current?.id, !saved.has(model.current?.id));
  }
  function star(id, tree = false) {
    const button = document.createElement('button');
    button.className = tree ? 'tree-star' : 'saved-star';
    button.dataset.file = id;
    paint(button, id);
    button.onclick = event => {
      event.stopPropagation();
      change(id, !saved.has(id));
    };
    return button;
  }
  function hideMenu() {
    if (!menu) return;
    menu.previousElementSibling.setAttribute('aria-expanded', 'false');
    menu.remove();
    menu = null;
  }
  function options(button, file) {
    const wasOpen = menu?.previousElementSibling === button;
    hideMenu();
    if (wasOpen) return;
    menu = document.createElement('div');
    menu.className = 'saved-menu';
    button.setAttribute('aria-expanded', 'true');
    button.after(menu);
    const actions = [
      ['locate', '定位文档', () => { dialog.close(); locate(file); }],
      ...(model.editor?.enabled && externalEditor
        ? [['edit', `在 ${model.editor.label} 中打开`, () => {
          const params = file.id === model.current?.id
            ? { id: file.id, line: externalEditor.viewportLine() }
            : { id: file.id };
          dialog.close();
          return externalEditor.open(params);
        }]]
        : []),
      ['folderOpen', '打开所在文件夹', () => api('system/reveal-document', { id: file.id })],
      ['copy', '复制路径', item => copyFeedback(item, '路径',
        () => navigator.clipboard.writeText(file.path), toast, '复制失败，请允许剪贴板写入后重试')]
    ];
    for (const [icon, label, action] of actions) {
      const item = document.createElement('button');
      item.append(svgIcon(icon), label);
      item.onclick = async () => {
        if (icon !== 'copy') {
          hideMenu();
          button.focus({ preventScroll: true });
        }
        try { await action(item); } catch (error) { toast(error.message); }
      };
      menu.append(item);
    }
    menu.scrollIntoView({ block: 'nearest' });
    menu.firstChild.focus({ preventScroll: true });
  }
  function draw() {
    hideMenu();
    const scroll = list.scrollTop;
    const active = list.contains(document.activeElement) ? [...list.children].indexOf(document.activeElement.closest('.saved-row')) : -1;
    list.replaceChildren();
    const files = new Map(model.files.map(file => [file.id, file]));
    const term = query.value.trim().toLowerCase();
    let count = 0;
    for (const id of recent || saved) {
      const file = files.get(id);
      if (!file || model.hiddenFiles.includes(id)) continue;
      count++;
      const root = model.roots.find(item => item.id === file.rootId);
      const path = [root?.name, file.relativePath].filter(Boolean).join(' / ');
      if (!path.toLowerCase().includes(term)) continue;
      const row = document.createElement('div');
      row.className = 'saved-row';
      const open = document.createElement('button');
      open.title = file.path;
      const detail = document.createElement('small');
      detail.textContent = path;
      open.append(file.name, detail);
      open.onclick = () => { dialog.close(); openDocument(id); };
      const more = document.createElement('button');
      more.append(svgIcon('more'));
      more.setAttribute('aria-label', '更多操作');
      more.setAttribute('aria-expanded', 'false');
      more.onclick = () => options(more, file);
      row.append(svgIcon('file'), open, star(id), more);
      list.append(row);
    }
    $('#quick-dialog h2').textContent = (recent ? '最近阅读 · ' : '我的收藏 · ') + count;
    if (!list.childElementCount) list.textContent = term ? '没有匹配的文档' : '暂无可显示的文档';
    list.scrollTop = scroll;
    if (active >= 0) (list.children[active]?.querySelector('.saved-star') || query).focus({ preventScroll: true });
  }
  query.oninput = () => { list.scrollTop = 0; draw(); };
  function show(entries) {
    recent = entries;
    query.setAttribute('aria-label', recent ? '搜索最近阅读' : '搜索收藏');
    query.hidden = false;
    query.value = '';
    dialog.showModal();
    reload();
    list.scrollTop = 0;
    query.focus();
  };
  $('#saved-docs').onclick = () => show(null);
  dialog.addEventListener('close', () => { hideMenu(); query.hidden = true; });
  dialog.addEventListener('click', event => {
    if (menu && !menu.parentElement.contains(event.target)) hideMenu();
  });
  dialog.addEventListener('cancel', event => {
    if (menu) {
      event.preventDefault();
      menu.previousElementSibling.focus();
      hideMenu();
    }
  });
  window.addEventListener('storage', event => {
    if (event.key === key || event.key === null) reload();
  });
  reload();
  return { sync, star, showRecent: show };
}
