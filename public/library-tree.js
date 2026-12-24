const $ = selector => document.querySelector(selector);

export function initTree({
  model, element, svgIcon, openDocument, saveBrowserPreference, hideDocument, removeRootFolder, relinkRootFolder, treeStar
}) {
  function saveCollapsedFolders() {
    saveBrowserPreference('moye_collapsed_folders', JSON.stringify([...model.collapsedFolders]));
  }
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
    const hidden = new Set(model.hiddenFiles);
    const query = $('#file-query').value.trim();
    if (query) return;
    const folderKeys = getFolderKeys(model.files.filter(file => !hidden.has(file.id)));
    const shouldExpand = folderKeys.some(key => model.collapsedFolders.has(key));
    for (const key of folderKeys) {
      if (shouldExpand) model.collapsedFolders.delete(key);
      else model.collapsedFolders.add(key);
    }
    saveCollapsedFolders();
    renderLibrary();
  }

  $('#folder-toggle-all').addEventListener('click', toggleAllFolders);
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

  const list = $('#file-list');
  const rowSelector = '.folder-row,.file-item';
  const visibleRows = () => [...list.querySelectorAll(rowSelector)].filter(row => !row.closest('[hidden]'));
  list.addEventListener('keydown', event => {
    const row = event.target;
    if (!row.matches(rowSelector) || event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
    const folder = row.matches('.folder-row');
    const expanded = row.getAttribute('aria-expanded') === 'true';
    const filtering = !!$('#file-query').value.trim();
    const parent = row.parentElement.closest('.tree-children')?.previousElementSibling;
    let target;
    switch (event.key) {
      case 'Enter':
      case ' ':
        if (!folder || !filtering) row.click();
        break;
      case 'ArrowLeft':
        if (expanded && !filtering) row.click();
        else target = parent;
        break;
      case 'ArrowRight':
        if (!folder) return;
        if (!expanded) row.click();
        else target = row.nextElementSibling?.querySelector(rowSelector);
        break;
      case 'Home': case 'End': case 'ArrowUp': case 'ArrowDown': {
        const rows = visibleRows();
        const index = rows.indexOf(row);
        target = event.key === 'Home' ? rows[0] : event.key === 'End' ? rows.at(-1)
          : rows[index + (event.key === 'ArrowUp' ? -1 : 1)];
        break;
      }
      default: return;
    }
    event.preventDefault();
    target?.focus();
  });

  function renderLibrary() {
    const query = $('#file-query').value.trim().toLocaleLowerCase();
    const hidden = new Set(model.hiddenFiles);
    const visible = model.files.filter(file => {
      if (hidden.has(file.id)) return false;
      return file.relativePath.toLocaleLowerCase().includes(query) || file.name.toLocaleLowerCase().includes(query);
    });
    $('#file-count').textContent = `${visible.length} 篇`;
    updateFolderToggleButton(query, getFolderKeys(model.files.filter(file => !hidden.has(file.id))));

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

    const focused = list.contains(document.activeElement) ? document.activeElement.closest(rowSelector) : null;
    const focusKey = focused?.dataset.key;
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
      if (root.missing) rootRow.classList.add('is-missing');
      rootRow.style.setProperty('--depth', '0');
      rootRow.title = root.missing ? `${root.path}（路径无法访问，可重绑）` : root.path;
      rootRow.tabIndex = 0;
      rootRow.dataset.key = rootKey;
      rootRow.setAttribute('aria-expanded', String(!isRootCollapsed));

      const toggleIcon = element('span', 'folder-toggle-icon');
      toggleIcon.append(svgIcon('chevron'));
      const typeIcon = element('span', 'folder-type-icon');
      typeIcon.append(svgIcon(isRootCollapsed ? 'folderClosed' : 'folderOpen'));
      const title = element('span', 'folder-title', root.name);
      const badge = root.missing
        ? element('span', 'folder-missing-badge', '路径失效')
        : element('span', 'folder-count-badge', `${rootTree.totalCount} 篇`);
      const relinkBtn = element('button', 'folder-relink-btn', root.missing ? '重绑' : '↻');
      relinkBtn.title = '重新绑定文件夹路径（保留文档身份与阅读记录）';
      relinkBtn.setAttribute('aria-label', `重绑文件夹 ${root.name}`);
      relinkBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        relinkRootFolder?.(root);
      });
      const removeBtn = element('button', 'folder-remove-btn', '✕');
      removeBtn.title = '从阅读器移除文件夹（不删除源文件）';
      removeBtn.setAttribute('aria-label', `移除文件夹 ${root.name}`);
      removeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        removeRootFolder(root);
      });

      rootRow.append(toggleIcon, typeIcon, title, badge, relinkBtn, removeBtn);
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
          subRow.tabIndex = 0;
          subRow.dataset.key = subKey;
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
          fileItem.dataset.key = file.id;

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

          fileItem.append(icon, text, treeStar(file.id), hideBtn);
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

    if (focusKey) {
      const rows = visibleRows();
      const next = rows.find(row => row.dataset.key === focusKey) || rows.find(row => row.matches('[aria-current=true]')) || rows[0];
      next?.focus({ preventScroll: true });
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
  return { renderLibrary, ensureDocumentVisible };
}
