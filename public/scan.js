const $ = selector => document.querySelector(selector);
export function initScan({ model, api, svgIcon, applyLibrary, canLeave }) {
  const dialog = $('#scan-dialog'), range = $('#scan-range'), run = $('#scan-run');
  const result = $('#scan-result'), open = $('#scan-open'), warning = $('#library-warning');
  let info, messages;
  open.append(svgIcon('folderOpen'));
  function draw() {
    if (!info) return;
    const { documents, directories, limits, duration, priority } = info;
    result.textContent = messages.join('；') || '扫描完成';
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
    messages = data.warnings || [];
    warning.replaceChildren(messages.join('；'));
    if (info?.priority || messages.length) {
      const link = document.createElement('button');
      link.textContent = info?.priority ? '查看优先扫描范围' : '查看扫描详情';
      link.onclick = open.onclick;
      warning.append(link);
    }
  } };
}
