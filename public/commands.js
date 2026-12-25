const $ = selector => document.querySelector(selector);
export function initCommands({ model, openDocument, openLibrary, reopen, jump, shutdownService, externalEditor }) {
  const dialog = $('#command-dialog');
  const input = $('#command-query');
  const list = $('#command-list');
  let active = 0;
  function choose(index) {
    if (!list.children.length) return;
    list.children[active]?.classList.remove('active');
    active = (index + list.children.length) % list.children.length;
    const selected = list.children[active];
    selected.classList.add('active');
    selected.scrollIntoView({ block: 'nearest' });
  }
  function draw() {
    list.replaceChildren();
    const term = input.value.toLowerCase().trim();
    function add(label, run, detail = '') {
      if (!(label + ' ' + detail).toLowerCase().includes(term)) return;
      const button = document.createElement('button');
      button.textContent = label;
      if (detail) {
        const small = document.createElement('small');
        small.textContent = detail;
        button.append(small);
      }
      button.onclick = () => { dialog.close(); run(); };
      list.append(button);
    }
    add('筛选文档库', () => { if (openLibrary() !== false) $('#file-query').focus(); });
    for (const [name, id] of [['最近阅读','recent-docs'], ['我的收藏','saved-docs'], ['阅读外观与主题','appearance'],
      ['添加文件夹','add-folder'], ['学习数据与备份','backup-open']]) add(name, () => $('#' + id).click());
    if (model.canShutdown && shutdownService) {
      add('停止本地阅读器服务', shutdownService, '关闭后台服务进程');
    }
    if (model.current) {
      if (model.editor?.enabled && externalEditor) {
        const line = externalEditor.viewportLine();
        if (model.editor.supportsLine) {
          add(`在 ${model.editor.label} 中编辑当前位置`, () => externalEditor.open({ id: model.current.id, line }), `第 ${line} 行`);
        } else {
          add(`在 ${model.editor.label} 中打开当前文档`, () => externalEditor.open({ id: model.current.id }));
        }
      }
      add('恢复误关标签', reopen);
      if (!model.review.active) {
        add('返回顶部', jump.top);
        if (jump.canReturn()) add('返回原处', jump.back);
        add('跳转至文末', jump.end);
      }
      for (const [name, id] of [['标签管理','menu-tabs'], [document.body.classList.contains('focus-reading') ? '退出专注阅读' : '专注阅读','focus-mode'], ['查看批注与高亮','annotation-button'],
        ['挖空复习','cloze-button'], ['定位当前文档','locate'], ['打开所在文件夹','reveal-file']]) add(name, () => $('#' + id).click());
    }
    for (const file of model.files) {
      if (list.childElementCount >= 60) break;
      if (model.hiddenFiles.includes(file.id)) continue;
      const root = model.roots.find(item => item.id === file.rootId);
      add(file.name, () => openDocument(file.id), (root?.name || '') + ' / ' + file.relativePath);
    }
    if (!list.children.length) list.textContent = '没有匹配的文档或操作';
    choose(0);
  }
  input.oninput = draw;
  input.onkeydown = event => {
    if (event.isComposing) return;
    if (event.key === 'Enter') {
      // Closing the dialog restores focus. Do not activate that button a second time.
      event.preventDefault();
      list.children[active]?.click();
    }
    else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      choose(active + (event.key === 'ArrowDown' ? 1 : -1));
    }
  };
  $('#commands').onclick = () => {
    input.value = '';
    dialog.showModal();
    draw();
    input.focus();
  };
}
