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
export const pendingKey = 'moye_restore_pending_v1';
const stale = '学习数据已变化，请重新预览。';
const space = '请先导出学习数据，检查存储权限并释放浏览器空间，勿清除此站点数据。';

export function exclusiveRestore(action) {
  if (globalThis.navigator?.locks) return navigator.locks.request(pendingKey, action);
  return action();
}

function journalOf(raw, rowsOf) {
  const parsed = JSON.parse(raw);
  const journal = Array.isArray(parsed) ? parsed : parsed?.journal;
  if (!Array.isArray(journal) || !journal.length) throw new Error('撤销副本无效');
  for (const entry of journal) {
    rowsOf(entry.key, JSON.parse(entry.after));
    if (entry.before !== null) rowsOf(entry.key, JSON.parse(entry.before));
  }
  return journal;
}

function put(storage, key, value) {
  if (value === null) storage.removeItem(key);
  else storage.setItem(key, value);
}

function rollback(storage, journal, from, to) {
  for (const entry of [...journal].reverse()) {
    // Never replace an unrelated edit from another window.
    if (storage.getItem(entry.key) === entry[to]) put(storage, entry.key, entry[from]);
  }
  storage.removeItem(pendingKey);
}

export function recoverRestore(storage, rowsOf) {
  const raw = storage.getItem(pendingKey);
  if (!raw) return '';
  const undo = JSON.parse(raw).undo === true;
  // Publishing the new undo snapshot (or deleting it for undo) is the commit point.
  const current = storage.getItem(undoKey);
  if (undo ? current === null : current === raw) {
    storage.removeItem(pendingKey);
    return '上次操作已完成，已清理临时副本。';
  }
  const journal = journalOf(undo ? current : raw, rowsOf);
  rollback(storage, journal, undo ? 'after' : 'before', undo ? 'before' : 'after');
  return '上次操作中断，已回退未完成的写入并保留其他编辑。';
}

function transact(storage, journal, undo, previous) {
  if (storage.getItem(pendingKey)) throw new Error('存在未完成的恢复，请重新打开阅读器。');
  const [from, to] = undo ? ['after', 'before'] : ['before', 'after'];
  // Undo already has both images in undoKey. A small marker leaves space for rollback.
  const raw = JSON.stringify(undo ? { undo: true } : { savedAt: new Date().toISOString(), journal });
  try {
    storage.setItem(pendingKey, raw);
    if (storage.getItem(pendingKey) !== raw) throw new Error();
  } catch { throw new Error('恢复前备份失败，未导入。' + space); }
  const done = [];
  try {
    for (const entry of journal) {
      if (storage.getItem(entry.key) !== entry[from]) throw new Error(stale);
      put(storage, entry.key, entry[to]);
      done.push(entry);
    }
    if (storage.getItem(undoKey) !== previous || journal.some(e => storage.getItem(e.key) !== e[to])) throw new Error(stale);
    try { put(storage, undoKey, undo ? null : raw); }
    catch { throw new Error('撤销副本备份失败。' + space); }
  } catch (error) {
    try { rollback(storage, done, from, to); }
    catch { throw new Error('回退尚未完成，请释放存储空间后重新打开阅读器。'); }
    if (error.name === 'QuotaExceededError' || /quota/i.test(error.message)) throw new Error('浏览器空间不足（quota），已回退。' + space);
    throw error;
  }
  storage.removeItem(pendingKey);
}

export function commitRestore(storage, changes, before) {
  if (!changes.length) throw new Error('没有需要写入的记录');
  const journal = changes.map(entry => ({ ...entry, before: before.get(entry.key) ?? null }));
  if (journal.some(e => storage.getItem(e.key) !== e.before)) throw new Error(stale);
  transact(storage, journal, false, storage.getItem(undoKey));
}

export function undoRestore(storage, rowsOf) {
  const raw = storage.getItem(undoKey);
  if (!raw) throw new Error('没有可撤销的恢复');
  const journal = journalOf(raw, rowsOf);
  if (journal.some(e => storage.getItem(e.key) !== e.after)) {
    throw new Error('恢复后记录已有变化，已阻止撤销以保护新内容。请先导出当前数据并核对修改。');
  }
  transact(storage, journal, true, raw);
}
