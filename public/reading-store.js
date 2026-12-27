// Preserve the original envelope and untouched records. Never migrate data on read.
export function createReadingStore(storage, warn) {
  const snapshots = new Map();
  function parse(kind, raw) {
    const parsed = raw === null ? [] : JSON.parse(raw);
    const rows = Array.isArray(parsed) ? parsed : parsed?.[kind];
    if (!Array.isArray(rows)) throw new Error();
    const ids = new Set();
    const items = [];
    for (const row of rows) {
      if (!row || typeof row.id !== 'string' || !row.id || ids.has(row.id) ||
          typeof row.quote !== 'string' || !row.quote.trim() || row.quote.length > 5000) continue;
      ids.add(row.id);
      const record = { ...row };
      if (kind === 'annotations') {
        record.color = ['yellow', 'green', 'red'].includes(row.color) ? row.color : 'yellow';
        record.note = typeof row.note === 'string' ? row.note : '';
      } else {
        record.hint = typeof row.hint === 'string' ? row.hint : '';
        record.grade = ['remembered', 'uncertain', 'forgotten'].includes(row.grade) ? row.grade : '';
      }
      items.push(record);
    }
    return { rows, items, parsed, raw };
  }
  function load(kind, docId) {
    const key = 'moye_' + kind + ':' + docId;
    snapshots.delete(kind);
    try {
      const data = parse(kind, storage.getItem(key));
      if (data.items.length !== data.rows.length) {
        warn(kind, '部分阅读记录无法识别，已暂停对应记录的写入，原数据未改动');
      } else {
        snapshots.set(kind, { key, docId, ...data });
        warn(kind, '');
      }
      return data.items;
    } catch {
      warn(kind, '阅读记录无法读取，已暂停写入，请检查浏览器站点数据');
      return [];
    }
  }

  // Previewing another window's edits must not advance the editor's baseline.
  function latest(kind) {
    const base = snapshots.get(kind);
    if (!base) return;
    const raw = storage.getItem(base.key);
    if (raw === base.raw) return base;
    let data;
    try { data = parse(kind, raw); } catch { /* Reject unreadable updates. */ }
    if (!data || data.rows.length !== data.items.length) throw new Error('其他页面的记录无法读取，未保存更改');
    return data;
  }
  function conflict(kind, id, data = latest(kind)) {
    const base = snapshots.get(kind);
    if (!base || data === base || !id) return;
    const before = base.rows.find(row => row.id === id);
    const row = data.rows.find(row => row.id === id);
    if (JSON.stringify(before) !== JSON.stringify(row)) return { row };
  }
  function additions(kind) {
    const base = snapshots.get(kind), data = latest(kind);
    if (!base || data === base) return [];
    const old = new Map(base.rows.map(row => [row.id, row]));
    return data.rows.filter(row => JSON.stringify(old.get(row.id)) !== JSON.stringify(row));
  }
  function change(kind, docId, id, patch, approved) {
    const snapshot = snapshots.get(kind);
    if (!snapshot || snapshot.docId !== docId) throw new Error('当前记录只读，未保存更改');
    const { key } = snapshot;
    const dataNow = latest(kind);
    const { parsed, rows } = dataNow;
    if (JSON.stringify(conflict(kind, id, dataNow)) !== JSON.stringify(approved)) {
      throw new Error('阅读记录已在其他页面更改，请重新核对');
    }
    const next = rows.slice();
    const index = next.findIndex(row => row.id === id);
    if (index < 0) {
      if (patch?.id !== id) throw new Error('找不到原记录');
      if (rows.length >= 10000) throw new Error('当前文档记录已达上限');
      next.push(patch);
    } else if (patch === null) next.splice(index, 1);
    else next[index] = { ...rows[index], ...patch };
    const data = Array.isArray(parsed) ? next : { ...parsed, [kind]: next };
    const updated = JSON.stringify(data);
    storage.setItem(key, updated);
    snapshots.set(kind, { key, docId, raw: updated, parsed: data, rows: next });
    return dataNow !== snapshot;
  }
  return { load, change, conflict, additions };
}
