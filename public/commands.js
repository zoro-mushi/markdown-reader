import { phoneticKeys } from './pinyin.js';
const $ = selector => document.querySelector(selector);
export function initCommands({ tabs, readIds, model, openDocument, openLibrary, reopen, jump, shutdownService, openExternal, preferredEditor, availableEditors, openShortcuts, toggleThemeMode, shortcutHint }) {
  const keyHint = typeof shortcutHint === 'function' ? shortcutHint : () => '';
  const dialog = $('#command-dialog');
  const input = $('#command-query');
  const list = $('#command-list');
  const frequency = new Map();
  const keys = new Map();
  const hint = document.createElement('footer');
  dialog.append(hint);
  let active, buttons, tabsOnly;
  function choose(index) {
    if (!buttons.length) return;
    buttons[active]?.classList.remove('active');
    active = (index + buttons.length) % buttons.length;
    buttons[active].classList.add('active');
    buttons[active].scrollIntoView({ block: 'nearest' });
  }
  function draw() {
    list.replaceChildren();
    buttons = [];
    const term = input.value.trim().toLowerCase().replaceAll('\\', '/');
    function score(value) {
      const text = value.toLowerCase().replaceAll('\\', '/');
      if (text.includes(term)) return 2;
      if (!/^[a-z]+$/.test(term)) return 0;
      if (!keys.has(text)) keys.set(text, phoneticKeys(text));
      return Number(keys.get(text).includes(term));
    }
    const items = [];
    function add(label, run, detail = '', group = '常用操作', id = null) {
      if (tabsOnly && !id) return;
      const rank = Math.max(score(label), detail ? score(detail) : 0);
      if (rank) items.push({ label, run, detail, group, id, rank });
    }
    if (model.current) {
      if (!model.review.active) {
        add('查找正文', () => $('#find-button').click(), keyHint('find') || (/Mac/.test(navigator.platform) ? '⌘ F' : 'Ctrl F'));
        add('阅读排版', () => $('#type-button').click(), keyHint('toggle-type'));
        add('文档书签', () => $('#bookmark-button').click(), keyHint('toggle-bookmarks'));
        add('章节目录', () => $('#chapter-index').click());
        for (const [name, id, keyId] of [['上一节', 'chapter-prev', 'prev-chapter'], ['下一节', 'chapter-next', 'next-chapter']]) {
          if (!$('#chapter-steps').hidden && !$('#' + id).disabled) add(name, () => $('#' + id).click(), keyHint(keyId));
        }
        add('返回顶部', jump.top);
        if (jump.canReturn()) add('返回原处', jump.back);
        add('跳转至文末', jump.end);
        const picture = document.querySelector('#article img.zoomable');
        if (picture) add('查看图片', () => picture.click(), picture.alt);
      }
      add('全部标签', () => open(true));
      add('恢复误关标签', reopen);
      add(document.body.classList.contains('focus-reading') ? '退出专注阅读' : '专注阅读',
        () => $('#focus-mode').click(), document.body.classList.contains('focus-reading') ? 'Esc' : keyHint('toggle-focus'));
      add('展开 / 收起右侧栏', () => $('#toc-toggle').click(), keyHint('toggle-outline'));
      for (const [name, id] of [['标签管理','menu-tabs'], ['查看批注与高亮','annotation-button'],
        ['挖空复习','cloze-button'], ['定位当前文档','locate'], ['打开所在文件夹','reveal-file']]) add(name, () => $('#' + id).click());
      if (openExternal && preferredEditor && availableEditors) {
        const pref = preferredEditor();
        add('在外部编辑器中打开', () => openExternal(), [pref.label, keyHint('open-editor')].filter(Boolean).join(' · '));
        for (const item of availableEditors()) {
          const label = item.id === 'default' ? '用系统默认程序打开' : `用 ${item.label} 编辑`;
          add(label, () => openExternal(model.current.id, item.id), item.id === 'default' ? '' : item.id);
        }
      }
    }
    add('展开 / 收起左侧文档库', () => $('#toggle-library').click(), keyHint('toggle-library'));
    if (toggleThemeMode) add('切换浅色 / 深色主题', toggleThemeMode, keyHint('toggle-theme'));
    if (openShortcuts) add('快捷键一览', openShortcuts, keyHint('shortcuts'));
    add('文档库扫描详情', () => $('#scan-open').click());
    add('筛选文档库', () => { if (openLibrary() !== false) $('#file-query').focus(); });
    for (const [name, id] of [['最近阅读','recent-docs'], ['我的收藏','saved-docs'], ['阅读外观与主题','appearance'],
      ['添加文件夹','add-folder'], ['学习数据与备份','backup-open']]) add(name, () => $('#' + id).click());
    if (model.canShutdown && shutdownService) {
      add('停止本地阅读器服务', shutdownService, '关闭后台服务进程');
    }
    const recent = readIds('moye_recent');
    const latest = new Set(recent.slice(0, 3));
    const files = new Map(model.files.map(f => [f.id, f]));
    const hidden = new Set(model.hiddenFiles);
    const roots = new Map(model.roots.map(root => [root.id, root.name]));
    for (const id of tabsOnly ? tabs.list() : new Set([...recent, ...files.keys()])) {
      const file = files.get(id);
      if (!file || hidden.has(id)) continue;
      const group = tabsOnly ? '已打开' : latest.has(id) ? '最近阅读' : '文档';
      const detail = (roots.get(file.rootId) || '') + ' / ' + file.relativePath;
      add(file.name, () => openDocument(id), detail, group, id);
    }
    items.sort((a, b) => b.rank - a.rank || (!a.id && !b.id
      ? (frequency.get(b.label) || 0) - (frequency.get(a.label) || 0) : 0));
    // Keep recent files visible above the fold without dropping less-used commands.
    if (!term && !tabsOnly) {
      const actions = items.filter(item => !item.id);
      const docs = items.filter(item => item.id);
      const recentCount = docs.filter(item => item.group === '最近阅读').length;
      const rest = actions.slice(4);
      for (const item of rest) item.group = '更多操作';
      items.length = 0;
      items.push(...actions.slice(0, 4), ...docs.slice(0, recentCount), ...rest, ...docs.slice(recentCount));
    }
    let previous;
    for (const { label, run, detail, group, id } of tabsOnly ? items : items.slice(0, 60)) {
      if (group !== previous) {
        const title = document.createElement('h3');
        title.textContent = group === '常用操作' ? group + ' · 按本次使用频率' : group;
        list.append(title);
        previous = group;
      }
      const button = document.createElement('button');
      button.textContent = (id && id === model.current?.id ? '● ' : '') + label;
      if (detail) {
        const small = document.createElement(id || label === '查看图片' ? 'small' : 'kbd');
        small.textContent = detail;
        button.append(small);
      }
      button.onclick = () => {
        dialog.close();
        if (!id) frequency.set(label, (frequency.get(label) || 0) + 1);
        run();
      };
      if (tabsOnly) button.oncontextmenu = event => {
        event.preventDefault();
        dialog.close();
        tabs.options(id);
      };
      buttons.push(button);
      list.append(button);
    }
    hint.textContent = !items.length ? '没有匹配项' : !tabsOnly && items.length > 60
      ? '仅显示前 60 项，请缩小搜索范围' : '↑ ↓ 选择　Enter 打开　Esc 关闭' + (tabsOnly ? '　右键管理' : '');
    choose(0);
    list.scrollTop = 0;
  }
  input.oninput = draw;
  input.onkeydown = event => {
    if (event.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      dialog.close();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      buttons[active]?.click();
    } else if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
      event.preventDefault();
      choose(active + (event.key === 'ArrowDown' ? 1 : -1));
    }
  };
  function open(onlyTabs) {
    tabsOnly = onlyTabs;
    const title = onlyTabs ? '全部标签' : '快捷操作';
    dialog.querySelector('h2').textContent = title;
    dialog.setAttribute('aria-label', title);
    input.placeholder = onlyTabs ? '搜索已打开的标签…' : '搜索操作、文档名、路径或拼音…';
    input.value = '';
    dialog.showModal();
    draw();
    input.focus();
  }
  $('#commands').onclick = () => open(false);
  $('#tabs-list').onclick = () => open(true);
}
