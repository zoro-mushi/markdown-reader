const $ = selector => document.querySelector(selector);
const key = 'moye_session_tabs';

export function initTabs({ favorites, locate, model, svgIcon, openDocument, loadBrowserPreference, saveBrowserPreference, toast }) {
  const tabs = $('#doc-tabs');
  const menu = $('#tab-dialog');
  const restore = $('#restore-tabs');
  const previous = loadBrowserPreference(key, null, JSON.parse, value =>
    value && ['ids', 'pinned'].every(name => Array.isArray(value[name]) && value[name].every(id => typeof id === 'string')));
  restore.checked = !!previous;
  let ids = [...new Set(previous?.ids || [])];
  const pinned = new Set(previous?.pinned);
  const closed = [];
  let dragged;
  const visible = id => !model.hiddenFiles.includes(id) && model.files.some(file => file.id === id);
  const mayLeave = () => document.dispatchEvent(new Event('reader-navigate', { cancelable: true }));
  function remember() {
    if (restore.checked && model.current) {
      saveBrowserPreference(key, JSON.stringify({ ids, pinned: ids.filter(id => pinned.has(id)) }));
    }
  }
  restore.onchange = () => {
    if (restore.checked) remember();
    else {
      try { localStorage.removeItem(key); }
      catch { restore.checked = true; toast('无法关闭标签恢复，请检查存储权限'); }
    }
  };
  function remove(group, fallback) {
    const current = model.current?.id;
    if (!group.length || group.length === ids.length || model.loading) return;
    if (group.includes(current) && !mayLeave()) return;
    for (const id of group) closed.push({ id, index: ids.indexOf(id) });
    closed.splice(0, Math.max(0, closed.length - 30));
    ids = ids.filter(id => !group.includes(id));
    if (group.includes(current)) openDocument(fallback);
    else refresh();
  }
  function reopen() {
    if (model.loading || !mayLeave()) return;
    while (closed.length) {
      const { id, index } = closed.pop();
      if (ids.includes(id) || !visible(id)) continue;
      ids.splice(Math.min(ids.length, index), 0, id);
      openDocument(id);
      return;
    }
    toast('没有可恢复的标签');
  }
  function options(id) {
    const index = ids.indexOf(id);
    const other = ids.filter(item => item !== id && !pinned.has(item));
    const right = ids.slice(index + 1).filter(item => !pinned.has(item));
    const actions = $('#tab-actions');
    actions.replaceChildren();
    const file = model.files.find(item => item.id === id);
    $('#tab-name').textContent = file?.relativePath || '标签管理';
    for (const [label, disabled, run] of [
      [pinned.has(id) ? '取消固定' : '固定标签', index < 0, () => {
        if (pinned.has(id)) pinned.delete(id);
        else pinned.add(id);
        refresh();
      }],
      ['复制完整路径', !file, async () => {
        try { await navigator.clipboard.writeText(file.path); toast('已复制完整路径'); }
        catch { toast('复制失败，请检查剪贴板权限'); }
      }],
      ['在文档库中定位', !file, () => locate(file)],
      [favorites.has(id) ? '取消收藏' : '加入收藏', !file, () => favorites.toggle(id)],
      ['关闭其他标签', !other.length, () => remove(other, id)],
      ['关闭右侧标签', !right.length, () => remove(right, id)],
      ['恢复误关标签', !closed.length, reopen]
    ]) {
      const button = document.createElement('button');
      button.textContent = label;
      button.disabled = disabled;
      button.onclick = () => {
        menu.close();
        if (visible(id)) run();
        else toast('文档已不在列表中');
      };
      actions.append(button);
    }
    menu.showModal();
  }
  function refresh() {
    const files = new Map(model.files.map(file => [file.id, file]));
    ids = ids.filter(id => files.has(id) && (!model.hiddenFiles.includes(id) || id === model.current?.id));
    ids.sort((a, b) => Number(pinned.has(b)) - Number(pinned.has(a)));
    remember();
    const strip = $('#tab-strip');
    strip.replaceChildren();
    $('#tabs-list').textContent = '全部标签 · ' + ids.length + ' ⌄';
    tabs.hidden = !ids.length || (ids.length === 1 && ids[0] === model.current?.id && !pinned.has(ids[0]));
    if (tabs.hidden) return;
    const groups = new Map();
    for (const id of ids) {
      const file = files.get(id);
      if (!groups.has(file.name)) groups.set(file.name, []);
      groups.get(file.name).push(file);
    }
    for (const [index, id] of ids.entries()) {
      const file = files.get(id);
      const item = document.createElement('div');
      const tab = document.createElement('button');
      const close = document.createElement('button');
      item.className = 'doc-tab';
      item.classList.toggle('current', id === model.current?.id);
      tab.textContent = (pinned.has(id) ? '● ' : '') + file.name;
      const peers = groups.get(file.name).filter(other => other !== file);
      if (peers.length) {
        const label = document.createElement('span');
        label.textContent = tab.textContent;
        const folder = document.createElement('small');
        const suffix = (doc, count) => doc.path.split(/[\\/]/).slice(-count - 1, -1).join('/');
        let count = 1;
        while (count < file.path.split(/[\\/]/).length && peers.some(other => suffix(other, count) === suffix(file, count))) count++;
        folder.textContent = suffix(file, count);
        tab.replaceChildren(label, folder);
      }
      tab.title = file.path;
      tab.setAttribute('aria-current', String(id === model.current?.id));
      tab.onclick = () => { if (model.current?.id !== id) openDocument(id); };
      close.title = '关闭 ' + file.name;
      close.setAttribute('aria-label', close.title);
      close.append(svgIcon('close'));
      close.disabled = ids.length === 1;
      close.onclick = () => remove([id], ids[index + 1] || ids[index - 1]);
      item.onauxclick = event => { if (event.button === 1) { event.preventDefault(); close.click(); } };
      item.onmousedown = event => { if (event.button === 1) event.preventDefault(); };
      item.oncontextmenu = event => { event.preventDefault(); options(id); };
      item.draggable = true;
      item.ondragstart = event => { dragged = id; event.dataTransfer.effectAllowed = 'move'; };
      item.ondragend = () => { dragged = null; };
      item.ondragover = event => { if (dragged) event.preventDefault(); };
      item.ondrop = event => {
        event.preventDefault();
        if (!ids.includes(dragged) || pinned.has(dragged) !== pinned.has(id)) return;
        ids.splice(ids.indexOf(dragged), 1);
        ids.splice(index, 0, dragged);
        dragged = null;
        refresh();
      };
      item.append(tab, close);
      strip.append(item);
    }
    tabs.querySelector('.current')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  $('#menu-tabs').onclick = () => { $('#doc-dialog').close(); options(model.current.id); };
  function sync() {
    if (model.current && !ids.includes(model.current.id)) ids.push(model.current.id);
    refresh();
  }
  return { sync, refresh, reopen, options, list: () => ids.filter(visible), first: () => ids.find(visible) };
}
