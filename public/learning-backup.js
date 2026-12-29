import { validBookmark } from './bookmarks.js';
import { planRestore, commitRestore, undoRestore, undoKey, recoverRestore, exclusiveRestore } from './restore.js';

const $ = selector => document.querySelector(selector);
const format = 'moye-learning';
const keys = /^moye_(?:(annotations|clozes|bookmarks):(.+)|(favorites|recent))$/;
const label = { bookmarks: '书签', annotations: '标注', clozes: '挖空', favorites: '收藏', recent: '最近阅读' };

export function rowsOf(key, value) {
  const match = typeof key === 'string' && keys.exec(key);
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
    if (kind === 'bookmarks' && (!Array.isArray(value) || !validBookmark(row))) throw new Error('书签格式无效');
    ids.add(id);
  }
  return { kind: kind || list, doc, rows };
}

function countsOf(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('缺少学习数据');
  const counts = { annotations: 0, clozes: 0, favorites: 0, recent: 0 };
  for (const [key, value] of Object.entries(data)) {
    const { kind, rows } = rowsOf(key, value);
    counts[kind] = (counts[kind] || 0) + rows.length;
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
  if (!input.counts || Object.keys(input.counts).some(k => !Object.hasOwn(counts, k) && !(k === 'bookmarks' && input.counts[k] === 0))) {
    throw new Error('备份数量校验失败');
  }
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

export async function recoverLearning() {
  return exclusiveRestore(() => recoverRestore(localStorage, rowsOf));
}

export function initBackup({ model, svgIcon, confirmInApp, canRestore, restored }) {
  const dialog = $('#backup-dialog');
  const input = $('#backup-file');
  const result = $('#backup-result');
  const md = $('#backup-md');
  const json = $('#backup-json');
  let request = 0;
  const flow = $('#restore-flow'), undo = $('#restore-undo');
  function showSnapshot() {
    const box = $('#restore-snapshot');
    try {
      const raw = localStorage.getItem(undoKey);
      const time = JSON.parse(raw)?.savedAt;
      box.hidden = !raw;
      $('#restore-time').textContent = time ? new Date(time).toLocaleString('zh-CN') : '旧版副本，时间未知';
    } catch { box.hidden = true; }
  }
  window.addEventListener('storage', event => {
    if (dialog.open && event.key === undoKey) showSnapshot();
  });
  function reset() {
    request++;
    result.classList.remove('error');
    flow.replaceChildren();
    input.value = result.textContent = '';
    showSnapshot();
  }
  undo.onclick = async () => {
    if (!canRestore()) return;
    let snapshot;
    try { snapshot = localStorage.getItem(undoKey); }
    catch { result.textContent = '无法读取撤销副本'; return; }
    if (!await confirmInApp('恢复到上次合并前的副本（' + $('#restore-time').textContent + '）？如果记录又被修改，将停止撤销。', {
      title: '撤销上次恢复', confirmText: '确认撤销'
    })) return;
    try {
      await exclusiveRestore(() => {
        if (snapshot !== localStorage.getItem(undoKey)) throw new Error('副本已变化，请重新核对。');
        undoRestore(localStorage, rowsOf);
      });
      reset();
      restored();
      result.textContent = '已撤销恢复。';
    } catch (error) {
      result.classList.add('error');
      result.textContent = error.message;
      result.scrollIntoView({ block: 'nearest' });
    }
  };
  for (const id of ['#backup-open', '#menu-backup']) {
    const button = $(id);
    button.prepend(svgIcon('archive'));
    button.onclick = () => {
      $('#doc-dialog').close();
      dialog.showModal();
      reset();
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
    result.classList.remove('error');
    flow.replaceChildren();
    const ticket = ++request;
    const file = input.files[0];
    result.textContent = '';
    if (!file) return;
    try {
      if (file.size > 64 * 1024 * 1024) throw new Error('备份文件超过 64 MB');
      const data = JSON.parse(await file.text());
      if (ticket !== request) return;
      const known = new Map(model.files.map(file => [file.id, file.relativePath]));
      const local = backupFrom(localStorage);
      const before = new Map();
      for (const key of Object.keys(data?.data || {})) {
        if (!keys.test(key)) throw new Error('备份含无关存储项');
        const raw = localStorage.getItem(key);
        if (JSON.stringify(raw === null ? undefined : JSON.parse(raw)) !== JSON.stringify(local.data[key])) {
          throw new Error('学习数据已变化，请重新预览。');
        }
        before.set(key, raw);
      }
      previewBackup(data, local, known);
      result.textContent = '仅预览，未导入。未匹配的文档将跳过。';
      wizard({ data, local, known, before, ticket });
    } catch (error) {
      if (ticket === request) result.textContent = error instanceof SyntaxError ? 'JSON 格式错误，无法预览。' : error.message;
    }
  };

  function wizard({ data, local, known, before, ticket }) {
    const kinds = Object.keys(data.counts).filter(k => Object.hasOwn(label, k) && data.counts[k] > 0);
    const selected = new Set(kinds.filter(k => k !== 'recent'));
    const replacements = new Set();
    const equal = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
    const notice = result.textContent;
    const node = (tag, text) => {
      const el = document.createElement(tag);
      el.textContent = text;
      return el;
    };
    function button(name, run, primary = false) {
      const el = node('button', name);
      el.onclick = run;
      if (primary) el.className = 'primary';
      flow.append(el);
      return el;
    }
    function toggle(key, name, set, parent = flow) {
      const el = node('label', name);
      const check = document.createElement('input');
      check.type = 'checkbox';
      check.checked = set.has(key);
      check.onchange = () => check.checked ? set.add(key) : set.delete(key);
      el.prepend(check);
      parent.append(el);
    }
    function draw(step) {
      if (ticket !== request) return;
      const { changes, conflicts, report } = planRestore(data, local, known, selected, replacements, rowsOf, equal);
      const rail = node('div', '');
      rail.className = 'restore-stages';
      ['选择范围', '核对差异', '备份确认', '恢复报告'].forEach((name, i) => {
        const stage = node('span', name);
        if (i === step) stage.setAttribute('aria-current', 'step');
        rail.append(stage);
      });
      flow.replaceChildren(rail);
      result.textContent = step ? '' : notice;
      const table = document.createElement('table');
      const header = table.createTHead().insertRow();
      for (const title of step ? ['类型', '新增', '替换', '跳过'] : ['数据类型', '可新增', '重复', '冲突', '未匹配']) {
        header.append(node('th', title));
      }
      const body = table.createTBody();
      if (!step) {
        const full = planRestore(data, local, known, new Set(kinds), replacements, rowsOf, equal);
        for (const kind of kinds) {
          const row = body.insertRow();
          const v = full.report[kind];
          toggle(kind, label[kind], selected, row.insertCell());
          for (const value of [v.added, v.duplicate, v.conflict, v.missing]) row.insertCell().textContent = value;
        }
        if (!kinds.length) { result.textContent = '备份中没有学习记录。'; return; }
        flow.append(table);
        if (full.report.recent?.full) flow.append(node('p', '最近阅读已达容量，另跳过 ' + full.report.recent.full + ' 条。'));
        button('核对差异', () => {
          if (selected.size) draw(1);
          else result.textContent = '请至少选择一类记录';
        }, true);
        return;
      }
      for (const [kind, v] of Object.entries(report)) {
        const row = body.insertRow();
        for (const value of [label[kind], v.added, v.replaced, v.duplicate + v.missing + v.conflict + v.full]) {
          row.insertCell().textContent = value;
        }
      }
      flow.append(table);
      if (step === 1) flow.append(node('p', '跳过重复、未匹配、超限及保留本地的记录。勾选冲突项后，下一步将重新统计。'));
      if (step === 3) {
        input.value = '';
        result.classList.remove('error');
        result.textContent = '已完成恢复。可撤销上次合并。';
        showSnapshot();
        button('完成', () => dialog.close(), true);
        return;
      }
      if (step === 1) {
        if (conflicts.length) flow.append(node('p', '冲突默认保留本地。勾选以下项目才会替换。'));
        for (const entry of conflicts) {
          const detail = row => [row.quote, row.note, row.color, row.hint, row.grade, row.name].filter(Boolean).join(' · ');
          toggle(entry.token, '采用备份 · ' + label[entry.kind] + ' · ' + known.get(entry.doc) +
            '\n本地　' + detail(entry.local) + '\n备份　' + detail(entry.incoming), replacements);
        }
        button('上一步', () => draw(0));
        button('继续', () => draw(2), true);
      } else {
        flow.append(node('p', changes.length ? '先创建临时副本，合并成功后才替换上一次撤销副本。备份失败将停止导入。建议先导出全部 JSON。' : '没有需要写入的记录。'));
        button('上一步', () => draw(1));
        const submit = button('备份并恢复', async () => {
          if (!canRestore()) return;
          if (!await confirmInApp('确认将以上变更写入当前浏览器？原始 Markdown 不会改变。', {
            title: '确认恢复学习记录', confirmText: '确认写入'
          }) || ticket !== request || !dialog.open) return;
          try {
            const ids = new Set(model.files.map(f => f.id));
            if (ids.size !== known.size || [...known.keys()].some(id => !ids.has(id))) throw new Error('文档库已变化，请重新预览。');
            submit.disabled = true;
            result.textContent = '正在创建临时副本并合并学习记录…';
            await exclusiveRestore(() => {
              if (ticket !== request || !dialog.open) throw new Error('操作已取消。');
              commitRestore(localStorage, changes, before);
            });
          } catch (error) {
            result.classList.add('error');
            result.textContent = '恢复已停止。' + error.message;
            showSnapshot();
            submit.disabled = false;
            submit.textContent = '重试合并';
            result.scrollIntoView({ block: 'nearest' });
            return;
          }
          restored();
          draw(3);
        }, true);
        submit.disabled = !changes.length;
      }
      flow.scrollIntoView({ block: 'nearest' });
    }
    draw(0);
  }
}
