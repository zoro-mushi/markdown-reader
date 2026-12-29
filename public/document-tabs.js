const $ = selector => document.querySelector(selector);
const key = 'moye_session_tabs';

export function initTabs({ favorites, locate, model, svgIcon, openDocument, loadBrowserPreference, saveBrowserPreference, toast, openExternal, preferredEditor }) {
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
  function remember(edited = false) {
    // Passive refreshes during startup or a failed read may have no document.
    if (restore.checked && ids.length && (model.current || edited)) {
      saveBrowserPreference(key, JSON.stringify({ ids, pinned: ids.filter(id => pinned.has(id)) }));
    }
  }
  restore.onchange = () => {
    if (restore.checked) remember(true);
    else {
      try { localStorage.removeItem(key); }
      catch { restore.checked = true; toast('无法关闭标签恢复，请检查存储权限'); }
    }
  };
  function remove(group, fallback) {
    const current = model.current?.id;
    if (!group.length || group.length === ids.length || model.loading) return;
    function commitTabs() {
      const items = group.map(id => ({ id, index: ids.indexOf(id) }));
      closed.push({ items, current });
      if (closed.length > 30) closed.shift();
      toast('已关闭 ' + items.length + ' 个标签', { text: '撤销关闭', onClick: reopen });
      ids = ids.filter(id => !group.includes(id));
    }
    if (group.includes(current)) {
      const closing = group.length === 1 ? model.current.relativePath : group.length + ' 个标签';
      openDocument(fallback, { closing, commitTabs });
    } else {
      commitTabs();
      refresh(true);
    }
  }
  function reopen() {
    if (model.loading) return;
    while (closed.length) {
      const entry = closed.at(-1);
      const items = entry.items.filter(({ id }) => !ids.includes(id) && visible(id));
      if (!items.length) { closed.pop(); continue; }
      const target = items.find(item => item.id === entry.current) || items[0];
      function commitTabs() {
        closed.splice(closed.indexOf(entry), 1);
        for (const { id, index } of items) ids.splice(Math.min(ids.length, index), 0, id);
      }
      if (model.current) openDocument(target.id, { commitTabs });
      else {
        commitTabs();
        refresh(true);
      }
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
    const pref = preferredEditor?.();
    const editorLabel = pref ? (pref.id === 'default' ? '用系统默认程序打开' : `用 ${pref.label} 编辑`) : '在外部编辑器中打开';
    for (const [label, disabled, run] of [
      [pinned.has(id) ? '取消固定' : '固定标签', index < 0, () => {
        if (pinned.has(id)) pinned.delete(id);
        else pinned.add(id);
        refresh(true);
      }],
      [editorLabel, !file || !openExternal, () => openExternal(file.id)],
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
  function refresh(edited = false) {
    const files = new Map(model.files.map(file => [file.id, file]));
    // The visible snapshot can outlive its file while a replacement is pending.
    if (model.current && !files.has(model.current.id) && (model.detachedDraft || model.files.some(f => f.path === model.current.path))) {
      files.set(model.current.id, model.current);
    }
    $('#home-tab').setAttribute('aria-current', String(!model.current));
    ids = ids.filter(id => files.has(id) && (!model.hiddenFiles.includes(id) || id === model.current?.id));
    ids.sort((a, b) => Number(pinned.has(b)) - Number(pinned.has(a)));
    remember(edited);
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
        refresh(true);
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
  return { sync, refresh, reopen, options, list: () => ids.filter(visible), startup(last) {
    if (!restore.checked) return model.files.some(file => file.id === last) ? last : undefined;
    return ids.includes(last) && visible(last) ? last : ids.find(visible);
  } };
}
