const $ = selector => document.querySelector(selector);
export function initScan({ model, api, svgIcon, applyLibrary, canLeave, review, recover }) {
  const dialog = $('#scan-dialog'), range = $('#scan-range'), run = $('#scan-run');
  const result = $('#scan-result'), open = $('#scan-open'), warning = $('#library-warning');
  let info, messages;
  open.append(svgIcon('folderOpen'));
  function draw() {
    if (!info) return;
    const { documents, directories, limits, duration, priority } = info;
    result.textContent = messages.join('；') || '扫描完成';
    const pending = $('#pending-records');
    pending.replaceChildren();
    for (const item of info.pending || []) {
      const row = document.createElement('div');
      row.className = 'record-row';
      const button = document.createElement('button');
      button.textContent = '确认关联';
      button.onclick = () => { if (canLeave()) review(item, draw); };
      row.append(item.path, button);
      pending.append(row);
    }
    if (info.retained?.length || info.groups?.length) {
      const title = document.createElement('h3');
      title.textContent = '保留的记录';
      pending.append(title);
      for (const group of info.groups || []) {
        const row = document.createElement('div'), button = document.createElement('button');
        row.className = 'record-row';
        button.textContent = '查看与恢复';
        button.onclick = () => { if (canLeave()) recover(group.id, draw); };
        const note = group.returned.length ? ' · 原稿已出现' : group.active.length ? '' : ' · 当前文件已移走';
        const pendingCount = group.unresolved ? ' · ' + group.unresolved + ' 组待核对' : '';
        row.append(group.path + ' · ' + group.ids.length + ' 组记录' + pendingCount + note, button);
        pending.append(row);
      }
      for (const item of info.retained || []) {
        const row = document.createElement('div'), button = document.createElement('button');
        row.className = 'record-row';
        button.textContent = item.returned ? '核对两篇文档' : '查看与恢复';
        button.disabled = !item.currentPath;
        button.onclick = () => { if (canLeave()) review(item, draw); };
        row.append(item.currentPath || item.path + '（请重新添加当前文件）', button);
        pending.append(row);
      }
    }
    const stats = $('#scan-stats');
    stats.replaceChildren();
    for (const [key, name, value] of [['documents', '已收录文档', documents], ['directories', '已访问目录', directories]]) {
      const meter = document.createElement('progress');
      meter.max = limits[key];
      meter.value = value;
      meter.setAttribute('aria-label', name);
      if (info.truncated === key) meter.className = 'limit';
      stats.append(name + '　' + value.toLocaleString() + ' / ' + meter.max.toLocaleString(), meter);
    }
    stats.append('最近一次遍历耗时 ' + duration + ' ms');
    if (info.range) stats.append('　优先范围收录 ' + info.range.documents + ' 篇' + (info.range.truncated ? '（未扫完）' : ''));
    range.replaceChildren(new Option('全部目录（默认顺序）', '{}'));
    for (const root of model.roots) {
      for (const folder of ['', ...info.folders[root.id] || []]) {
        const opt = new Option(root.path + (folder ? ' / ' + folder : ''), JSON.stringify({ rootId: root.id, folder }));
        range.add(opt);
        if (root.id === priority?.rootId && folder === priority.folder) opt.selected = true;
      }
    }
  }
  open.onclick = () => { draw(); dialog.showModal(); };
  run.onclick = async () => {
    if (!canLeave()) return;
    run.disabled = true;
    result.textContent = '正在扫描…';
    try {
      const data = await api('scan', JSON.parse(range.value));
      applyLibrary(data);
      draw();
    } catch (error) { result.textContent = '扫描失败：' + error.message; }
    finally { run.disabled = false; }
  };
  return { update(data) {
    info = data.scanInfo;
    messages = [...(data.warnings || [])];
    if (info?.pending?.length) messages.push(info.pending.length + ' 篇阅读记录待确认');
    const unresolved = info?.groups?.reduce((sum, group) => sum + group.unresolved, 0);
    if (unresolved) messages.push(unresolved + ' 组历史记录待核对');
    if (info?.groups?.some(group => group.returned.length) || info?.retained?.some(item => item.returned)) messages.push('原稿重新出现，请核对记录');
    if (info?.groups?.some(group => !group.active.length)) messages.push('文件已移走，保留的记录可重新指定目标');
    if (dialog.open) draw();
    warning.replaceChildren(messages.join('；'));
    if (info?.priority || messages.length) {
      const link = document.createElement('button');
      link.textContent = info?.priority ? '查看优先扫描范围' : '查看扫描详情';
      link.onclick = open.onclick;
      warning.append(link);
    }
  } };
}
