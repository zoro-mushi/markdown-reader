const $ = selector => document.querySelector(selector);
const format = 'moye-learning';
const keys = /^moye_(?:(annotations|clozes):(.+)|(favorites|recent))$/;
const label = { annotations: '标注', clozes: '挖空', favorites: '收藏', recent: '最近阅读' };

function rowsOf(key, value) {
  const match = keys.exec(key);
  if (!match) throw new Error('备份含无关存储项');
  const [, kind, doc, list] = match;
  const rows = Array.isArray(value) ? value : kind && value?.[kind];
  if (!Array.isArray(rows)) throw new Error('记录格式错误');
  const ids = new Set();
  for (const row of rows) {
    const id = kind ? row?.id : row;
    if (typeof id !== 'string' || !id || ids.has(id)) throw new Error('记录 ID 无效或重复');
    if (kind && (typeof row.quote !== 'string' || !row.quote.trim() || row.quote.length > 5000)) {
      throw new Error('原文缺失或超长');
    }
    ids.add(id);
  }
  return { kind: kind || list, doc, rows };
}

function countsOf(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('缺少学习数据');
  const counts = { annotations: 0, clozes: 0, favorites: 0, recent: 0 };
  for (const [key, value] of Object.entries(data)) {
    const { kind, rows } = rowsOf(key, value);
    counts[kind] += rows.length;
  }
  return counts;
}

export function backupFrom(storage) {
  const data = {};
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (keys.test(key)) data[key] = JSON.parse(storage.getItem(key));
  }
  return { format, version: 1, exportedAt: new Date().toISOString(), counts: countsOf(data), data };
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  return value;
}

export function previewBackup(input, local, knownIds) {
  if (input?.format !== format || input.version !== 1) throw new Error('不支持的备份格式或版本');
  const counts = countsOf(input.data);
  const result = {};
  for (const [kind, count] of Object.entries(counts)) {
    if (input.counts?.[kind] !== count) throw new Error('备份数量校验失败');
    result[kind] = { added: 0, duplicate: 0, conflict: 0, missing: 0 };
  }
  for (const [key, value] of Object.entries(input.data)) {
    const { kind, rows, doc } = rowsOf(key, value);
    const current = rowsOf(key, local.data[key] ?? []).rows;
    const byId = new Map(current.map(row => [doc ? row.id : row, row]));
    for (const row of rows) {
      const id = doc ? row.id : row;
      const old = byId.get(id);
      const status = !byId.has(id) ? 'added'
        : JSON.stringify(canonical(row)) === JSON.stringify(canonical(old)) ? 'duplicate' : 'conflict';
      result[kind][status]++;
      if (!knownIds.has(doc || id)) result[kind].missing++;
    }
  }
  return result;
}

export function markdownNotes(title, value) {
  const { rows } = rowsOf('moye_annotations:current', value);
  const quote = text => text.split(/\r\n?|\n/).map(line => '> ' + line).join('\n');
  const colors = { yellow: '黄色', green: '绿色', red: '红色' };
  return ['# ' + title + ' · 标注', ...rows.map((row, index) => {
    const heading = '## ' + (index + 1) + '. ' + (colors[row.color] || '') + (row.note ? '批注' : '高亮');
    return [heading, quote(row.quote), row.note].filter(Boolean).join('\n\n');
  })].join('\n\n') + '\n';
}

function download(name, data, type) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([data], { type }));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

function formatSummary(summary) {
  return Object.entries(summary).map(([kind, v]) => {
    const extras = [];
    if (v.remapped) extras.push('已重映射 ' + v.remapped);
    if (v.missing) extras.push('未匹配文档 ' + v.missing);
    return label[kind] + '　新增 ' + v.added + ' · 重复 ' + v.duplicate + ' · 冲突 ' + v.conflict +
      (extras.length ? '（' + extras.join(' · ') + '）' : '');
  }).join('\n');
}

export function initBackup({ model, svgIcon, api, confirmInApp, toast, onRefreshLearning }) {
  const dialog = $('#backup-dialog');
  const input = $('#backup-file');
  const result = $('#backup-result');
  const md = $('#backup-md');
  const json = $('#backup-json');
  const controls = $('#backup-import-controls');
  const strategySelect = $('#backup-strategy');
  const includeMissing = $('#backup-include-missing');
  const importBtn = $('#backup-import');
  const undoBar = $('#backup-undo-bar');
  const undoText = $('#backup-undo-text');
  const undoBtn = $('#backup-undo');

  let request = 0;
  let pendingBackup = null;
  let lastBackupFile = '';

  function updateCounts(backup) {
    $('#backup-counts').textContent = Object.entries(backup.counts).map(([k, count]) => label[k] + ' ' + count).join('　');
    json.disabled = false;
    const records = backup.data['moye_annotations:' + model.current?.id] || [];
    md.disabled = !model.current || !rowsOf('moye_annotations:current', records).rows.length;
  }

  async function runPreview() {
    if (!pendingBackup) {
      controls.hidden = true;
      return;
    }
    const ticket = ++request;
    try {
      const preview = await api('learning/preview', {
        backup: pendingBackup,
        strategy: strategySelect.value,
        includeMissing: includeMissing.checked
      });
      if (ticket !== request) return;
      result.textContent = formatSummary(preview.summary) + '\n仅预览，未导入。';
      controls.hidden = false;
      importBtn.disabled = false;
    } catch (error) {
      if (ticket === request) {
        controls.hidden = true;
        result.textContent = error.message;
      }
    }
  }

  for (const id of ['#backup-open', '#menu-backup']) {
    const button = $(id);
    button.prepend(svgIcon('copy'));
    button.onclick = async () => {
      $('#doc-dialog').close();
      dialog.showModal();
      input.value = result.textContent = '';
      pendingBackup = null;
      controls.hidden = true;
      importBtn.disabled = true;
      undoBar.hidden = !lastBackupFile;
      if (lastBackupFile) undoText.textContent = `最近自动备份：${lastBackupFile}`;
      const ticket = ++request;
      md.disabled = json.disabled = true;
      $('#backup-counts').textContent = '';
      try {
        const snapshot = await api('learning');
        if (ticket !== request) return;
        updateCounts(snapshot);
      } catch {
        if (ticket !== request) return;
        result.textContent = '无法读取服务端学习记录，请检查本地服务连接。原数据未改动。';
      }
    };
  }

  json.onclick = async () => {
    json.disabled = true;
    try {
      const backup = await api('learning/export');
      download('moye-learning-' + backup.exportedAt.slice(0, 10) + '.json', JSON.stringify(backup, null, 2), 'application/json');
    } catch (error) {
      result.textContent = '导出失败：' + error.message;
    } finally {
      json.disabled = false;
    }
  };

  md.onclick = async () => {
    try {
      const doc = model.current;
      const snapshot = await api('learning');
      const notes = snapshot.data['moye_annotations:' + doc.id] || [];
      download(doc.name + '-annotations.md', markdownNotes(doc.title, notes), 'text/markdown;charset=utf-8');
    } catch { result.textContent = '无法导出当前标注，请检查记录。'; }
  };

  input.onchange = async () => {
    const ticket = ++request;
    const file = input.files[0];
    pendingBackup = null;
    controls.hidden = true;
    result.textContent = '';
    if (!file) return;
    try {
      if (file.size > 16 * 1024 * 1024) throw new Error('备份文件超过 16 MB');
      const data = JSON.parse(await file.text());
      if (ticket !== request) return;
      pendingBackup = data;
      await runPreview();
    } catch (error) {
      if (ticket === request) result.textContent = error instanceof SyntaxError ? 'JSON 格式错误，无法预览。' : error.message;
    }
  };

  strategySelect.onchange = () => { if (pendingBackup) runPreview(); };
  includeMissing.onchange = () => { if (pendingBackup) runPreview(); };

  importBtn.onclick = async () => {
    if (!pendingBackup) return;
    const labels = {
      'skip-conflict': '保留本机（跳过冲突）',
      'keep-newest': '保留较新（按更新时间）',
      'overwrite-conflict': '覆盖冲突（使用备份）'
    };
    const ok = await confirmInApp(
      `即将按「${labels[strategySelect.value]}」合并备份到服务端学习库。\n导入前会自动备份当前记录到数据目录 backups/，之后可随时撤销。`,
      { title: '导入并合并学习记录', confirmText: '确认导入' }
    );
    if (!ok) return;
    importBtn.disabled = true;
    try {
      const res = await api('learning/import', {
        backup: pendingBackup,
        strategy: strategySelect.value,
        includeMissing: includeMissing.checked
      });
      lastBackupFile = res.backupFile || '';
      undoBar.hidden = !lastBackupFile;
      undoText.textContent = `导入前已自动备份：${lastBackupFile}`;
      pendingBackup = null;
      input.value = '';
      controls.hidden = true;
      updateCounts({ counts: res.counts, data: res.data });
      result.textContent = formatSummary(res.summary) + '\n导入完成。';
      await onRefreshLearning?.(res);
      toast?.('学习记录已导入并合并');
    } catch (error) {
      result.textContent = '导入失败：' + error.message;
      importBtn.disabled = false;
    }
  };

  undoBtn.onclick = async () => {
    if (!lastBackupFile) return;
    const ok = await confirmInApp(`确定恢复到导入前的自动备份（${lastBackupFile}）吗？`, {
      title: '撤销本次导入',
      confirmText: '确认撤销'
    });
    if (!ok) return;
    undoBtn.disabled = true;
    try {
      const res = await api('learning/undo-import', { backupFile: lastBackupFile });
      lastBackupFile = '';
      undoBar.hidden = true;
      updateCounts({ counts: res.counts, data: res.data });
      result.textContent = `已撤销导入，恢复至自动备份：${res.restoredFrom}`;
      await onRefreshLearning?.(res);
      toast?.('已撤销上次导入');
    } catch (error) {
      result.textContent = '撤销失败：' + error.message;
    } finally {
      undoBtn.disabled = false;
    }
  };
}
