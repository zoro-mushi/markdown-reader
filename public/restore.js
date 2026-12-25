// Plans never write. Each category counts missing documents separately from duplicates.
export function planRestore(input, local, known, selected, replacements, rowsOf, equal) {
  const report = {}, conflicts = [], changes = [];
  for (const [key, value] of Object.entries(input.data)) {
    const { kind, doc, rows } = rowsOf(key, value);
    if (!selected.has(kind)) continue;
    const counts = report[kind] ??= { added: 0, duplicate: 0, missing: 0, conflict: 0, replaced: 0, full: 0 };
    const original = local.data[key];
    const current = original ? rowsOf(key, original).rows : [];
    const byId = new Map(current.map((item, i) => [doc ? item.id : item, i]));
    const next = current.slice();
    for (const item of rows) {
      const id = doc ? item.id : item;
      if (!known.has(doc || id)) { counts.missing++; continue; }
      const i = byId.get(id);
      if (i === undefined) {
        if (kind === 'recent' && next.length >= 30) { counts.full++; continue; }
        next.push(item);
        counts.added++;
      } else if (equal(current[i], item)) counts.duplicate++;
      else {
        const token = JSON.stringify([key, id]);
        conflicts.push({ kind, doc, token, local: current[i], incoming: item });
        if (replacements.has(token)) { next[i] = item; counts.replaced++; }
        else counts.conflict++;
      }
    }
    if (next.length !== current.length || next.some((row, i) => row !== current[i])) {
      const template = original ?? value;
      const data = Array.isArray(template) ? next : { ...template, [kind]: next };
      changes.push({ key, after: JSON.stringify(data) });
    }
  }
  return { report, conflicts, changes };
}

export const undoKey = 'moye_restore_snapshot_v1';
const stale = '学习数据已变化，请重新预览。';
function apply(storage, changes, from, to) {
  const done = [];
  try {
    for (const entry of changes) {
      if (storage.getItem(entry.key) !== entry[from]) throw new Error(stale);
      if (entry[to] === null) storage.removeItem(entry.key);
      else storage.setItem(entry.key, entry[to]);
      done.push(entry);
    }
  } catch (error) {
    for (const entry of done.reverse()) {
      if (storage.getItem(entry.key) !== entry[to]) throw new Error('发生并发更改，请检查备份副本和学习记录');
      if (entry[from] === null) storage.removeItem(entry.key);
      else storage.setItem(entry.key, entry[from]);
    }
    throw error;
  }
}

export function commitRestore(storage, changes, before) {
  if (!changes.length) throw new Error('没有需要写入的记录');
  const journal = changes.map(entry => ({ ...entry, before: before.get(entry.key) ?? null }));
  if (journal.some(e => storage.getItem(e.key) !== e.before)) throw new Error(stale);
  const raw = JSON.stringify(journal);
  try {
    storage.setItem(undoKey, raw);
    if (storage.getItem(undoKey) !== raw) throw new Error();
  } catch { throw new Error('恢复前备份失败，未导入。请检查存储权限和剩余空间。'); }
  apply(storage, journal, 'before', 'after');
}

export function undoRestore(storage, rowsOf) {
  const raw = storage.getItem(undoKey);
  if (!raw) throw new Error('没有可撤销的恢复');
  const journal = JSON.parse(raw);
  if (!Array.isArray(journal) || !journal.length) throw new Error('撤销副本无效');
  for (const entry of journal) {
    rowsOf(entry.key, JSON.parse(entry.after));
    if (entry.before !== null) rowsOf(entry.key, JSON.parse(entry.before));
    const current = storage.getItem(entry.key);
    if (current !== entry.after && current !== entry.before) throw new Error('恢复后记录已有变化，已阻止撤销以保护新内容。');
  }
  if (raw !== storage.getItem(undoKey)) throw new Error(stale);
  apply(storage, journal.filter(e => storage.getItem(e.key) !== e.before), 'after', 'before');
  storage.removeItem(undoKey);
}
