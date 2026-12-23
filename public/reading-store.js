// Preserve the original envelope and untouched records. Never migrate data on read.
export function createReadingStore(storage, warn) {
  const snapshots = new Map();
  function load(kind, docId) {
    const key = `moye_${kind}:${docId}`;
    snapshots.delete(kind);
    try {
      const raw = storage.getItem(key);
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
      if (items.length !== rows.length) {
        warn(kind, '部分阅读记录无法识别，已暂停对应记录的写入，原数据未改动');
      } else {
        snapshots.set(kind, { key, docId, raw, parsed, rows });
        warn(kind, '');
      }
      return items;
    } catch {
      warn(kind, '阅读记录无法读取，已暂停写入，请检查浏览器站点数据');
      return [];
    }
  }

  function change(kind, docId, id, patch) {
    const snapshot = snapshots.get(kind);
    if (!snapshot || snapshot.docId !== docId) throw new Error('当前记录只读，未保存更改');
    const { key, raw, parsed, rows } = snapshot;
    if (storage.getItem(key) !== raw) throw new Error('阅读记录已在其他页面更改，请刷新后再编辑');
    const next = rows.slice();
    const index = next.findIndex(row => row.id === id);
    if (index < 0) {
      if (patch?.id !== id) throw new Error('找不到原记录');
      next.push(patch);
    } else if (patch === null) next.splice(index, 1);
    else next[index] = { ...rows[index], ...patch };
    const data = Array.isArray(parsed) ? next : { ...parsed, [kind]: next };
    const updated = JSON.stringify(data);
    storage.setItem(key, updated);
    snapshots.set(kind, { key, docId, raw: updated, parsed: data, rows: next });
  }
  return { load, change };
}
