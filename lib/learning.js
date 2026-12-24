import fs from 'node:fs/promises';
import path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { normalizeRelativePath } from './library.js';

export const LEARNING_FORMAT = 'moye-learning';
export const LEARNING_VERSION = 1;
const KEY_PATTERN = /^moye_(?:(annotations|clozes):(.+)|(favorites|recent))$/;
const BACKUP_FILE_PATTERN = /^learning-before-import-[\w.-]+\.json$/;
const STRATEGIES = new Set(['skip-conflict', 'overwrite-conflict', 'keep-newest']);
const MAX_RECORDS_PER_DOC = 10000;
const MAX_BACKUPS_KEPT = 20;
const MAX_RECENT = 30;

function httpError(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function cloneJson(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function canonicalJson(value) {
  if (Array.isArray(value)) return value.map(canonicalJson);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonicalJson(value[key])]));
  }
  return value;
}

function parseTimestamp(row) {
  const raw = row?.updatedAt || row?.createdAt;
  if (typeof raw !== 'string' || !raw) return NaN;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : NaN;
}

export function validateLearningEntry(key, value) {
  const match = KEY_PATTERN.exec(key);
  if (!match) throw httpError(`学习数据键名无效：${key}`);
  const [, kind, docId, listKind] = match;
  if (kind) {
    if (!docId || docId.length > 300) throw httpError(`文档 ID 无效：${key}`);
    const isArray = Array.isArray(value);
    const rows = isArray ? value : value?.[kind];
    if (!Array.isArray(rows)) throw httpError(`记录格式错误：${key}`);
    if (rows.length > MAX_RECORDS_PER_DOC) throw httpError(`单个文档记录数量超过上限（${MAX_RECORDS_PER_DOC}）：${key}`);
    const ids = new Set();
    for (const row of rows) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) throw httpError(`记录条目格式无效：${key}`);
      if (typeof row.id !== 'string' || !row.id || ids.has(row.id)) {
        throw httpError(`记录 ID 无效或重复：${key}`);
      }
      if (typeof row.quote !== 'string' || !row.quote.trim() || row.quote.length > 5000) {
        throw httpError(`原文缺失或超长：${key}`);
      }
      ids.add(row.id);
    }
    return { kind, docId, listKind: null, isArray, rows };
  }
  if (!Array.isArray(value)) throw httpError(`列表格式错误：${key}`);
  const ids = new Set();
  for (const item of value) {
    if (typeof item !== 'string' || !item || ids.has(item)) {
      throw httpError(`列表 ID 无效或重复：${key}`);
    }
    ids.add(item);
  }
  return { kind: listKind, docId: null, listKind, isArray: true, rows: value };
}

export function countLearningData(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw httpError('缺少学习数据对象');
  }
  const counts = { annotations: 0, clozes: 0, favorites: 0, recent: 0 };
  for (const [key, value] of Object.entries(data)) {
    const parsed = validateLearningEntry(key, value);
    counts[parsed.kind] += parsed.rows.length;
  }
  return counts;
}

function validateBackupEnvelope(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw httpError('备份文件内容必须是 JSON 对象');
  }
  if (input.format !== LEARNING_FORMAT || input.version !== LEARNING_VERSION) {
    throw httpError('不支持的备份格式或版本');
  }
  const counts = countLearningData(input.data);
  for (const [kind, count] of Object.entries(counts)) {
    if (input.counts?.[kind] !== count) {
      throw httpError('备份数量校验失败');
    }
  }
  if (input.documents !== undefined && (!input.documents || typeof input.documents !== 'object' || Array.isArray(input.documents))) {
    throw httpError('备份文档元数据格式无效');
  }
  return { counts, documents: input.documents || {} };
}

function collectReferencedDocIds(data) {
  const ids = new Set();
  for (const [key, value] of Object.entries(data)) {
    const parsed = validateLearningEntry(key, value);
    if (parsed.docId) ids.add(parsed.docId);
    else for (const id of parsed.rows) ids.add(id);
  }
  return ids;
}

function buildLibraryMatchIndexes(library) {
  const metaMap = library.documentMetadataMap();
  const byRootPath = new Map();
  const byRelPath = new Map();
  const byFingerprint = new Map();
  const add = (map, key, id) => {
    if (!key) return;
    const list = map.get(key) || [];
    list.push(id);
    map.set(key, list);
  };
  for (const file of library.files.values()) {
    const meta = metaMap[file.id];
    if (!meta) continue;
    const rel = normalizeRelativePath(meta.relativePath || '');
    const rootName = String(meta.rootName || '').trim().toLowerCase();
    if (rootName && rel) add(byRootPath, `${rootName}:${rel.toLowerCase()}`, file.id);
    if (rel) add(byRelPath, rel.toLowerCase(), file.id);
    if (meta.fingerprint) add(byFingerprint, meta.fingerprint, file.id);
  }
  return { byRootPath, byRelPath, byFingerprint };
}

function resolveDocTarget(sourceDocId, backupDocs, library, indexes) {
  if (library.files.has(sourceDocId) || Boolean(library.state.documents[sourceDocId])) {
    return { sourceId: sourceDocId, targetId: sourceDocId, matchType: 'exact' };
  }
  const meta = backupDocs?.[sourceDocId];
  if (meta && typeof meta === 'object') {
    const rel = normalizeRelativePath(meta.relativePath || '');
    const rootName = String(meta.rootName || '').trim().toLowerCase();
    if (rootName && rel) {
      const hits = indexes.byRootPath.get(`${rootName}:${rel.toLowerCase()}`) || [];
      if (hits.length === 1) return { sourceId: sourceDocId, targetId: hits[0], matchType: 'root-path' };
    }
    if (rel) {
      const hits = indexes.byRelPath.get(rel.toLowerCase()) || [];
      if (hits.length === 1) return { sourceId: sourceDocId, targetId: hits[0], matchType: 'relative-path' };
    }
    if (typeof meta.fingerprint === 'string' && meta.fingerprint) {
      const hits = indexes.byFingerprint.get(meta.fingerprint) || [];
      if (hits.length === 1) return { sourceId: sourceDocId, targetId: hits[0], matchType: 'fingerprint' };
    }
  }
  return { sourceId: sourceDocId, targetId: sourceDocId, matchType: 'missing' };
}

function writeEnvelope(existing, incoming, kind, mergedRows) {
  if (existing !== undefined) {
    return Array.isArray(existing) ? mergedRows : { ...cloneJson(existing), [kind]: mergedRows };
  }
  return Array.isArray(incoming) ? mergedRows : { ...cloneJson(incoming), [kind]: mergedRows };
}

function resolveConflictWinner(localRow, incomingRow, strategy) {
  if (strategy === 'overwrite-conflict') return cloneJson(incomingRow);
  if (strategy === 'keep-newest') {
    const localTime = parseTimestamp(localRow);
    const incomingTime = parseTimestamp(incomingRow);
    if (Number.isFinite(incomingTime) && (!Number.isFinite(localTime) || incomingTime > localTime)) {
      return cloneJson(incomingRow);
    }
  }
  return cloneJson(localRow);
}

export class LearningStore {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.filePath = path.join(dataDir, 'learning.json');
    this.backupDir = path.join(dataDir, 'backups');
    this.writeQueue = Promise.resolve();
    this.state = null;
  }

  get revision() {
    return this.state?.revision || '';
  }

  async init() {
    await fs.mkdir(this.dataDir, { recursive: true });
    let loaded = null;
    try {
      loaded = JSON.parse(await fs.readFile(this.filePath, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') {
        throw new Error(`学习记录无法读取，请先备份并检查 ${this.filePath}`);
      }
    }
    if (!loaded) {
      this.state = {
        format: LEARNING_FORMAT,
        version: LEARNING_VERSION,
        updatedAt: new Date().toISOString(),
        revision: randomUUID(),
        data: {}
      };
      return this;
    }
    if (loaded.format !== LEARNING_FORMAT || loaded.version !== LEARNING_VERSION) {
      throw new Error(`不支持的学习记录格式：${this.filePath}`);
    }
    countLearningData(loaded.data);
    this.state = {
      format: LEARNING_FORMAT,
      version: LEARNING_VERSION,
      updatedAt: typeof loaded.updatedAt === 'string' ? loaded.updatedAt : new Date().toISOString(),
      revision: typeof loaded.revision === 'string' && loaded.revision ? loaded.revision : randomUUID(),
      data: cloneJson(loaded.data)
    };
    return this;
  }

  save(mutator) {
    const job = this.writeQueue.catch(() => {}).then(async () => {
      const nextState = cloneJson(this.state);
      const outcome = mutator(nextState);
      nextState.updatedAt = new Date().toISOString();
      nextState.revision = randomUUID();
      await fs.mkdir(this.dataDir, { recursive: true });
      const tempPath = `${this.filePath}.${process.pid}.tmp`;
      await fs.writeFile(tempPath, JSON.stringify(nextState, null, 2) + '\n', 'utf8');
      await fs.rename(tempPath, this.filePath);
      this.state = nextState;
      return outcome;
    });
    this.writeQueue = job;
    return job;
  }

  snapshot() {
    const data = cloneJson(this.state.data);
    return {
      format: LEARNING_FORMAT,
      version: LEARNING_VERSION,
      updatedAt: this.state.updatedAt,
      revision: this.state.revision,
      counts: countLearningData(data),
      data
    };
  }

  async changeRecord({ kind, docId, id, patch, expectedRaw } = {}) {
    if (!['annotations', 'clozes'].includes(kind)) throw httpError('记录类型无效');
    if (typeof docId !== 'string' || !docId || docId.length > 300) throw httpError('文档 ID 无效');
    if (typeof id !== 'string' || !id) throw httpError('记录 ID 无效');
    const key = `moye_${kind}:${docId}`;
    return this.save(draft => {
      const hasKey = Object.prototype.hasOwnProperty.call(draft.data, key);
      const currentRaw = hasKey ? JSON.stringify(draft.data[key]) : null;
      if (expectedRaw !== undefined && expectedRaw !== currentRaw) {
        throw httpError('阅读记录已在其他页面更改，请刷新后再编辑', 409);
      }
      const existing = hasKey ? draft.data[key] : [];
      const rows = Array.isArray(existing) ? existing.slice() : existing[kind].slice();
      const index = rows.findIndex(row => row.id === id);
      if (index < 0) {
        if (!patch || typeof patch !== 'object' || patch.id !== id) {
          throw httpError('找不到原记录');
        }
        rows.push(cloneJson(patch));
      } else if (patch === null) {
        rows.splice(index, 1);
      } else if (patch && typeof patch === 'object' && !Array.isArray(patch)) {
        rows[index] = { ...rows[index], ...cloneJson(patch) };
      } else {
        throw httpError('记录修改内容无效');
      }
      const nextValue = Array.isArray(existing) ? rows : { ...existing, [kind]: rows };
      validateLearningEntry(key, nextValue);
      draft.data[key] = nextValue;
      return { key, raw: JSON.stringify(nextValue), value: cloneJson(nextValue) };
    }).then(res => ({ ...res, revision: this.state.revision }));
  }

  async updateList({ listKind, id, add, before } = {}) {
    if (!['favorites', 'recent'].includes(listKind)) throw httpError('列表类型无效');
    if (typeof id !== 'string' || !id || id.length > 300) throw httpError('文档 ID 无效');
    const key = `moye_${listKind}`;
    return this.save(draft => {
      const current = Array.isArray(draft.data[key]) ? draft.data[key].slice() : [];
      let nextAnchor;
      if (listKind === 'favorites') {
        if (typeof add !== 'boolean') throw httpError('收藏操作参数无效');
        const index = current.indexOf(id);
        if (add && index < 0) {
          const insertAt = before ? current.indexOf(before) : -1;
          current.splice(insertAt < 0 ? current.length : insertAt, 0, id);
        } else if (!add && index >= 0) {
          nextAnchor = current[index + 1];
          current.splice(index, 1);
        }
        validateLearningEntry(key, current);
        draft.data[key] = current;
        return { favorites: current.slice(), next: nextAnchor };
      }
      const nextRecent = [id, ...current.filter(item => item !== id)].slice(0, MAX_RECENT);
      validateLearningEntry(key, nextRecent);
      draft.data[key] = nextRecent;
      return { recent: nextRecent.slice() };
    }).then(res => ({ ...res, revision: this.state.revision }));
  }

  async migrateAbsent(entries) {
    if (!entries || typeof entries !== 'object' || Array.isArray(entries)) {
      throw httpError('迁移数据格式无效');
    }
    for (const [key, value] of Object.entries(entries)) {
      validateLearningEntry(key, value);
    }
    return this.save(draft => {
      const migratedKeys = [];
      const skippedKeys = [];
      for (const [key, value] of Object.entries(entries)) {
        if (Object.prototype.hasOwnProperty.call(draft.data, key)) {
          skippedKeys.push(key);
          continue;
        }
        draft.data[key] = cloneJson(value);
        migratedKeys.push(key);
      }
      return { migratedKeys, skippedKeys };
    }).then(res => ({
      ...res,
      counts: countLearningData(this.state.data),
      revision: this.state.revision,
      data: cloneJson(this.state.data)
    }));
  }

  exportBackup(library) {
    const data = cloneJson(this.state.data);
    const metaMap = library.documentMetadataMap();
    const documents = {};
    for (const docId of collectReferencedDocIds(data)) {
      if (metaMap[docId]) documents[docId] = metaMap[docId];
    }
    return {
      format: LEARNING_FORMAT,
      version: LEARNING_VERSION,
      exportedAt: new Date().toISOString(),
      counts: countLearningData(data),
      documents,
      data
    };
  }

  planImport(backupInput, library, { strategy = 'skip-conflict', includeMissing = false } = {}) {
    if (!STRATEGIES.has(strategy)) throw httpError('不支持的冲突处理策略');
    const { documents: backupDocs } = validateBackupEnvelope(backupInput);
    const indexes = buildLibraryMatchIndexes(library);
    const docMappingCache = new Map();
    const resolve = docId => {
      if (!docMappingCache.has(docId)) {
        docMappingCache.set(docId, resolveDocTarget(docId, backupDocs, library, indexes));
      }
      return docMappingCache.get(docId);
    };

    const summary = {
      annotations: { added: 0, duplicate: 0, conflict: 0, remapped: 0, missing: 0 },
      clozes: { added: 0, duplicate: 0, conflict: 0, remapped: 0, missing: 0 },
      favorites: { added: 0, duplicate: 0, conflict: 0, remapped: 0, missing: 0 },
      recent: { added: 0, duplicate: 0, conflict: 0, remapped: 0, missing: 0 }
    };
    const nextData = cloneJson(this.state.data);

    for (const [sourceKey, rawValue] of Object.entries(backupInput.data)) {
      const parsed = validateLearningEntry(sourceKey, rawValue);
      if (parsed.docId) {
        const mapping = resolve(parsed.docId);
        const isMissing = mapping.matchType === 'missing';
        const isRemapped = !isMissing && mapping.targetId !== parsed.docId;
        const targetKey = `moye_${parsed.kind}:${mapping.targetId}`;
        const existingValue = Object.prototype.hasOwnProperty.call(nextData, targetKey) ? nextData[targetKey] : undefined;
        const mergedRows = existingValue === undefined
          ? []
          : (Array.isArray(existingValue) ? existingValue.slice() : existingValue[parsed.kind].slice());
        const indexById = new Map(mergedRows.map((row, idx) => [row.id, idx]));
        let changed = false;

        for (const row of parsed.rows) {
          if (isMissing) summary[parsed.kind].missing++;
          if (isRemapped) summary[parsed.kind].remapped++;
          const existingIndex = indexById.get(row.id);
          if (existingIndex === undefined) {
            summary[parsed.kind].added++;
            if (!isMissing || includeMissing) {
              indexById.set(row.id, mergedRows.length);
              mergedRows.push(cloneJson(row));
              changed = true;
            }
          } else {
            const existingRow = mergedRows[existingIndex];
            if (JSON.stringify(canonicalJson(existingRow)) === JSON.stringify(canonicalJson(row))) {
              summary[parsed.kind].duplicate++;
            } else {
              summary[parsed.kind].conflict++;
              if (!isMissing || includeMissing) {
                const winner = resolveConflictWinner(existingRow, row, strategy);
                if (JSON.stringify(canonicalJson(winner)) !== JSON.stringify(canonicalJson(existingRow))) {
                  mergedRows[existingIndex] = winner;
                  changed = true;
                }
              }
            }
          }
        }
        if (changed) {
          const candidate = writeEnvelope(existingValue, rawValue, parsed.kind, mergedRows);
          validateLearningEntry(targetKey, candidate);
          nextData[targetKey] = candidate;
        }
      } else {
        const existingList = Array.isArray(nextData[sourceKey]) ? nextData[sourceKey].slice() : [];
        const existingSet = new Set(existingList);
        let changed = false;
        for (const docId of parsed.rows) {
          const mapping = resolve(docId);
          const isMissing = mapping.matchType === 'missing';
          const isRemapped = !isMissing && mapping.targetId !== docId;
          if (isMissing) summary[parsed.kind].missing++;
          if (isRemapped) summary[parsed.kind].remapped++;
          if (existingSet.has(mapping.targetId)) {
            summary[parsed.kind].duplicate++;
          } else {
            summary[parsed.kind].added++;
            if (!isMissing || includeMissing) {
              existingSet.add(mapping.targetId);
              existingList.push(mapping.targetId);
              changed = true;
            }
          }
        }
        if (changed) {
          nextData[sourceKey] = parsed.kind === 'recent' ? existingList.slice(0, MAX_RECENT) : existingList;
          validateLearningEntry(sourceKey, nextData[sourceKey]);
        }
      }
    }

    return {
      strategy,
      includeMissing: Boolean(includeMissing),
      summary,
      docMappings: [...docMappingCache.values()],
      nextData
    };
  }

  async writeAutoBackup(currentState) {
    await fs.mkdir(this.backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const suffix = randomBytes(3).toString('hex');
    const filename = `learning-before-import-${stamp}-${suffix}.json`;
    const target = path.join(this.backupDir, filename);
    const temp = `${target}.${process.pid}.tmp`;
    await fs.writeFile(temp, JSON.stringify(currentState, null, 2) + '\n', 'utf8');
    await fs.rename(temp, target);

    const files = (await fs.readdir(this.backupDir))
      .filter(name => BACKUP_FILE_PATTERN.test(name))
      .sort();
    while (files.length > MAX_BACKUPS_KEPT) {
      const oldest = files.shift();
      await fs.rm(path.join(this.backupDir, oldest), { force: true }).catch(() => {});
    }
    return filename;
  }

  async applyImport(backupInput, library, { strategy = 'skip-conflict', includeMissing = false } = {}) {
    if (!STRATEGIES.has(strategy)) throw httpError('不支持的冲突处理策略');
    // Validate and compute plan against latest queued state inside save()
    let backupFile = null;
    let summary = null;
    let docMappings = null;
    const job = this.writeQueue.catch(() => {}).then(async () => {
      const plan = this.planImport(backupInput, library, { strategy, includeMissing });
      backupFile = await this.writeAutoBackup(this.state);
      summary = plan.summary;
      docMappings = plan.docMappings;
      const nextState = {
        format: LEARNING_FORMAT,
        version: LEARNING_VERSION,
        updatedAt: new Date().toISOString(),
        revision: randomUUID(),
        data: plan.nextData
      };
      await fs.mkdir(this.dataDir, { recursive: true });
      const tempPath = `${this.filePath}.${process.pid}.tmp`;
      await fs.writeFile(tempPath, JSON.stringify(nextState, null, 2) + '\n', 'utf8');
      await fs.rename(tempPath, this.filePath);
      this.state = nextState;
    });
    this.writeQueue = job;
    await job;
    return {
      backupFile,
      summary,
      docMappings,
      counts: countLearningData(this.state.data),
      revision: this.state.revision,
      data: cloneJson(this.state.data)
    };
  }

  async undoImport(backupFile) {
    if (typeof backupFile !== 'string' || !BACKUP_FILE_PATTERN.test(backupFile) || path.basename(backupFile) !== backupFile) {
      throw httpError('备份文件名无效');
    }
    const target = path.join(this.backupDir, backupFile);
    let parsed;
    try {
      parsed = JSON.parse(await fs.readFile(target, 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') throw httpError('未找到指定的自动备份文件', 404);
      throw httpError('自动备份文件损坏，无法撤销');
    }
    if (parsed.format !== LEARNING_FORMAT || parsed.version !== LEARNING_VERSION) {
      throw httpError('自动备份文件格式无效');
    }
    countLearningData(parsed.data);
    await this.save(draft => {
      draft.data = cloneJson(parsed.data);
    });
    return {
      restoredFrom: backupFile,
      counts: countLearningData(this.state.data),
      revision: this.state.revision,
      data: cloneJson(this.state.data)
    };
  }
}
