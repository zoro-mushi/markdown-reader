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

function mirrorLocal(storage, key, raw) {
  try {
    const existing = storage.getItem(key);
    if (existing !== null) {
      try {
        if (JSON.stringify(JSON.parse(existing)) === raw) return;
      } catch {
        // Do not overwrite malformed local data during passive hydration.
        return;
      }
    }
    storage.setItem(key, raw);
  } catch {
    // Ignore restricted/full browser storage when server persistence is active.
  }
}

export function createSyncedReadingStore({ api, storage, warn, onRevision }) {
  const cache = new Map();
  const snapshots = new Map();
  const adapter = {
    getItem: key => cache.has(key) ? cache.get(key) : null,
    setItem: (key, value) => cache.set(key, value)
  };
  const baseStore = createReadingStore(adapter, warn);

  function hydrate(data = {}) {
    cache.clear();
    for (const [key, value] of Object.entries(data)) {
      if (!/^moye_(?:annotations|clozes):/.test(key)) continue;
      const raw = JSON.stringify(value);
      cache.set(key, raw);
      mirrorLocal(storage, key, raw);
    }
  }

  function load(kind, docId) {
    const key = `moye_${kind}:${docId}`;
    snapshots.delete(kind);
    // If the server has no record for this document, surface broken localStorage data without touching it.
    if (!cache.has(key)) {
      try {
        const localRaw = storage.getItem(key);
        if (localRaw !== null) {
          const parsed = JSON.parse(localRaw);
          const rows = Array.isArray(parsed) ? parsed : parsed?.[kind];
          if (!Array.isArray(rows)) throw new Error();
        }
      } catch {
        warn(kind, '检测到本地浏览器旧记录损坏，已暂停对应记录写入；原数据未改动');
        return [];
      }
    }
    const items = baseStore.load(kind, docId);
    const raw = cache.has(key) ? cache.get(key) : null;
    if (raw === null) {
      snapshots.set(kind, { key, docId, expectedRaw: null });
    } else {
      try {
        const parsed = JSON.parse(raw);
        const rows = Array.isArray(parsed) ? parsed : parsed?.[kind];
        if (Array.isArray(rows) && items.length === rows.length) {
          snapshots.set(kind, { key, docId, expectedRaw: raw });
        }
      } catch {
        // Keep read-only when malformed.
      }
    }
    return items;
  }

  async function change(kind, docId, id, patch) {
    const snapshot = snapshots.get(kind);
    if (!snapshot || snapshot.docId !== docId) {
      throw new Error('当前记录只读，未保存更改');
    }
    const res = await api('learning/change', {
      kind,
      docId,
      id,
      patch,
      expectedRaw: snapshot.expectedRaw
    });
    cache.set(res.key, res.raw);
    snapshots.set(kind, { key: res.key, docId, expectedRaw: res.raw });
    try { storage.setItem(res.key, res.raw); } catch { /* Best-effort local mirror. */ }
    if (res.revision && onRevision) onRevision(res.revision);
    return res;
  }

  return { hydrate, load, change };
}
