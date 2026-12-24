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

export function initBackup({ model, svgIcon }) {
  const dialog = $('#backup-dialog');
  const input = $('#backup-file');
  const result = $('#backup-result');
  const md = $('#backup-md');
  const json = $('#backup-json');
  let request = 0;
  for (const id of ['#backup-open', '#menu-backup']) {
    const button = $(id);
    button.prepend(svgIcon('copy'));
    button.onclick = () => {
      $('#doc-dialog').close();
      dialog.showModal();
      input.value = result.textContent = '';
      request++;
      md.disabled = json.disabled = true;
      $('#backup-counts').textContent = '';
      try {
        const backup = backupFrom(localStorage);
        $('#backup-counts').textContent = Object.entries(backup.counts).map(([k, count]) => label[k] + ' ' + count).join('　');
        json.disabled = false;
        const records = backup.data['moye_annotations:' + model.current?.id] || [];
        md.disabled = !model.current || !rowsOf('moye_annotations:current', records).rows.length;
      } catch { result.textContent = '无法完整读取学习记录，请检查站点存储权限或损坏记录。原数据未改动。'; }
    };
  }
  json.onclick = () => {
    try {
      const backup = backupFrom(localStorage);
      download('moye-learning-' + backup.exportedAt.slice(0, 10) + '.json', JSON.stringify(backup, null, 2), 'application/json');
    } catch { result.textContent = '导出失败，未改动原数据。'; }
  };
  md.onclick = () => {
    try {
      const doc = model.current;
      const notes = JSON.parse(localStorage.getItem('moye_annotations:' + doc.id));
      download(doc.name + '-annotations.md', markdownNotes(doc.title, notes), 'text/markdown;charset=utf-8');
    } catch { result.textContent = '无法导出当前标注，请检查记录。'; }
  };
  input.onchange = async () => {
    const ticket = ++request;
    const file = input.files[0];
    result.textContent = '';
    if (!file) return;
    try {
      if (file.size > 64 * 1024 * 1024) throw new Error('备份文件超过 64 MB');
      const data = JSON.parse(await file.text());
      if (ticket !== request) return;
      const preview = previewBackup(data, backupFrom(localStorage), new Set(model.files.map(file => file.id)));
      result.textContent = Object.entries(preview).map(([kind, v]) =>
        label[kind] + '　新增 ' + v.added + ' · 重复 ' + v.duplicate + ' · 冲突 ' + v.conflict +
        (v.missing ? '（其中未匹配文档 ' + v.missing + '）' : '')).join('\n') + '\n仅预览，未导入。';
    } catch (error) {
      if (ticket === request) result.textContent = error instanceof SyntaxError ? 'JSON 格式错误，无法预览。' : error.message;
    }
  };
}
