import { createHash } from 'node:crypto';

const canonical = path => process.platform === 'win32' ? path.toLowerCase() : path;
const stale = '文件或记录已变化，请重新扫描并核对。';
function origin(doc) {
  return { path: doc.path, identity: doc.identity };
}

// A record keeps its origin. A physical file carries its own source ID even
// while displaying another record. Neither notes nor progress are copied.
function member(doc, group, original, sourceId, parked) {
  const result = { ...doc, group, origin: original, sourceId, parked };
  for (const key of ['heldFor', 'originalId', 'legacy', 'detached']) delete result[key];
  return result;
}

export function collectGroups(documents, next, retained) {
  let changed = false;
  const groups = new Map(), byPath = new Map(), byIdentity = new Map();
  // Collect unanswered replacements before a two-record decision can reserve
  // their only target. Also recover earlier decisions made by older clients.
  const missing = new Map();
  const paired = new Set(retained.map(r => r.active));
  for (const [id, doc] of Object.entries(documents)) {
    if (next.has(id) || paired.has(id) || doc.group || doc.heldFor || doc.detached) continue;
    const key = canonical(doc.path);
    if (!missing.has(key)) missing.set(key, []);
    missing.get(key).push(id);
  }
  function includePending(ids, group) {
    for (const id of ids) {
      const doc = documents[id];
      documents[id] = { ...member(doc, group, origin(doc), id, true), unresolved: true };
    }
    changed = true;
  }
  const reserved = new Set();
  function add(id) {
    const doc = documents[id];
    if (!groups.has(doc.group)) groups.set(doc.group, { id: doc.group, path: doc.origin.path, ids: [] });
    const group = groups.get(doc.group);
    if (doc.groupOrder === undefined) {
      documents[id] = { ...doc, groupOrder: group.ids.length };
      changed = true;
    }
    group.ids.push(id);
    if (id === doc.group) group.path = doc.origin.path;
    byPath.set(canonical(doc.path), doc.group);
    byPath.set(canonical(doc.origin.path), doc.group);
    if (doc.origin.identity) byIdentity.set(doc.origin.identity, { group: doc.group, id });
  }
  for (const pair of retained) {
    const a = documents[pair.id], b = documents[pair.active];
    const key = canonical(b?.path || a.path);
    const others = missing.get(key) || [];
    if (pair.currentPath && !others.length) {
      reserved.add(pair.active);
      if (pair.returned) reserved.add(pair.returned.id);
      continue;
    }
    const first = pair.originalId || pair.id;
    const second = first === pair.id ? pair.active : pair.id;
    // The inactive record carries the first physical file; the active one
    // carries the second, even when their reading histories were switched.
    documents[first] = member(documents[first], first, origin(a), first === pair.active ? second : first, !next.has(first));
    if (b) documents[second] = member(documents[second], first, origin(b), second === pair.active ? second : first, !next.has(second));
    includePending(others, first);
    missing.delete(key);
  }
  for (const [id, file] of next) {
    const ids = missing.get(canonical(file.path));
    if (!ids || reserved.has(id)) continue;
    const group = documents[id].group;
    if (group || ids.length > 1) includePending(ids, group || ids[0]);
  }
  for (const [id, doc] of Object.entries(documents)) {
    if (!doc.group) continue;
    if (!doc.parked && !next.has(id)) {
      documents[id] = { ...doc, parked: true };
      changed = true;
    }
    add(id);
  }
  if (groups.size) for (const [id, file] of next) {
    const doc = documents[id];
    if (doc.group || reserved.has(id)) continue;
    const returned = byIdentity.get(doc.identity);
    const group = returned?.group || byPath.get(canonical(file.path));
    if (!group) continue;
    const original = returned ? { path: file.path } : origin(doc);
    documents[id] = member(doc, group, original, returned?.id || id, false);
    add(id);
    changed = true;
  }
  for (const group of groups.values()) {
    // A destination may predate all of the original records in state.json.
    // Its insertion must not renumber previously confirmed records.
    group.ids.sort((a, b) => documents[a].groupOrder - documents[b].groupOrder);
    group.active = group.ids.filter(id => next.has(id));
    group.unresolved = group.ids.filter(id => documents[id].unresolved).length;
    group.returned = group.active.filter(id => documents[id].sourceId !== id && !documents[id].origin.identity);
  }
  return { groups: [...groups.values()], changed };
}

export function recoveryPlan(state, view, { group, id, candidate, restore }) {
  const info = view.scanInfo.groups.find(g => g.id === group);
  if (!info) throw new Error(stale);
  const docs = state.documents;
  const ids = [...info.ids];
  const moves = [];
  if (restore) {
    for (const target of info.active) {
      const owner = docs[target].sourceId;
      if (owner !== target) moves.push({ owner, target });
    }
    if (!moves.length || new Set(moves.map(m => m.owner)).size !== moves.length ||
        moves.some(m => !ids.includes(m.owner) || (view.files.has(m.owner) && !moves.some(n => n.target === m.owner)))) {
      throw new Error(stale);
    }
  } else if (id || candidate) {
    if (!ids.includes(id) || !docs[id].parked || !view.files.has(candidate) ||
        (docs[candidate].group && docs[candidate].group !== group) ||
        view.scanInfo.retained.some(r => r.active === candidate || r.returned?.id === candidate)) throw new Error(stale);
    if (!ids.includes(candidate)) ids.push(candidate);
    moves.push({ owner: id, target: candidate });
  }
  const records = ids.map(key => {
    const doc = docs[key], position = state.progress[key];
    return { id: key, inGroup: doc.group === group, path: doc.origin?.path || doc.path, currentPath: view.files.get(key)?.path,
      ratio: position?.ratio, quote: position?.quote, unresolved: !!doc.unresolved,
      returned: info.returned.includes(key), temporary: !!doc.origin && !doc.origin.identity };
  });
  const evidence = ids.map(key => [key, docs[key], state.progress[key]]);
  const stamp = createHash('sha256').update(JSON.stringify([evidence, moves])).digest('hex');
  return { records, moves, stamp };
}

export function applyRecovery(state, view, request) {
  const { moves, stamp } = recoveryPlan(state, view, request);
  if (!moves.length || stamp !== request.stamp) throw new Error(stale);
  const docs = state.documents, before = { ...docs };
  if (request.separate) {
    if (request.restore || !docs[request.id]?.unresolved || docs[request.candidate]?.group !== request.group) throw new Error(stale);
    docs[request.id] = { ...docs[request.id], unresolved: false };
    return [];
  }
  const order = view.scanInfo.groups.find(g => g.id === request.group).ids.length;
  for (const { target } of moves) {
    const file = before[target];
    docs[target] = { ...member(file, request.group, file.origin || origin(file), file.sourceId || target, true),
      groupOrder: file.groupOrder ?? order };
  }
  for (const { owner, target } of moves) {
    const { path, identity, revision, digest, body, sourceId } = before[target];
    docs[owner] = { ...before[owner], path, identity, revision, digest, body, sourceId: sourceId || target, parked: false, unresolved: false };
  }
  const last = moves.find(m => m.target === state.lastDocument);
  if (last) state.lastDocument = last.owner;
  return moves;
}
