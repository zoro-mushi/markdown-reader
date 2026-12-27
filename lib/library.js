import { recoveryPlan, applyRecovery } from './record-groups.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { assignDocuments, evidence, readRevision, analyzeMarkdown, evidenceVersion, lineHash } from './document-identity.js';
import { renderMarkdown } from './markdown.js';

const limits = { documents: 5000, directories: 20000 };
const ignored = new Set(['node_modules', 'vendor', 'dist', 'build']);
export const isInside = (root, file) => {
  const relative = path.relative(root, file);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
};
const canonical = file => process.platform === 'win32' ? file.toLowerCase() : file;
const revision = stat => `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}`;
const identity = stat => `${stat.dev}:${stat.ino}:${stat.birthtimeMs}`;

export class Library {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.statePath = path.join(dataDir, 'state.json');
    this.files = new Map();
    this.warnings = [];
    this.writeQueue = Promise.resolve();
    this.preferenceWriters = new Map();
    this.version = randomUUID();
    this.lastScan = 0;
  }
  async init() {
    await fs.mkdir(this.dataDir, { recursive: true });
    try { this.state = JSON.parse(await fs.readFile(this.statePath, 'utf8')); }
    catch (error) {
      if (error.code !== 'ENOENT') throw new Error(`阅读记录无法读取，请先备份并检查 ${this.statePath}`);
      this.state = { version: 1, roots: [], documents: {}, progress: {}, preferences: { mode: 'light', accent: 'blue', fontSize: 18 }, lastDocument: null };
    }
    if (this.state.version !== 1 || !Array.isArray(this.state.roots) || !this.state.documents || !this.state.progress || !this.state.preferences) throw new Error('不支持的阅读记录格式');
    if (!Array.isArray(this.state.hiddenFiles)) this.state.hiddenFiles = [];
    await this.scan();
    return this;
  }
  enqueue(operation) {
    const job = this.writeQueue.catch(() => {}).then(operation);
    this.writeQueue = job;
    return job;
  }
  async save(state) {
    const temporary = `${this.statePath}.tmp`;
    try {
      await fs.writeFile(temporary, JSON.stringify(state, null, 2), 'utf8');
      await fs.rename(temporary, this.statePath);
    } catch (error) {
      await fs.unlink(temporary).catch(() => {});
      throw new Error('无法保存文档库，请检查磁盘空间、文件占用和写入权限。', { cause: error });
    }
  }
  async publish(state, view, write = true) {
    if (write) await this.save(state);
    this.state = state;
    if (view) Object.assign(this, view);
  }
  async addRoot(input) {
    if (typeof input !== 'string' || !path.isAbsolute(input)) throw new Error('请输入文件夹的绝对路径');
    return this.enqueue(async () => {
      const root = await fs.realpath(input.trim());
      if (!(await fs.stat(root)).isDirectory()) throw new Error('该路径不是文件夹');
      const roots = [...this.state.roots];
      if (!roots.some(r => canonical(r.path) === canonical(root))) {
        roots.push({ id: randomUUID(), path: root, name: path.basename(root) || root });
      }
      const previous = this.state.documents, visible = this.files;
      await this.rescan({ ...this.state, roots });
      return [...this.files.keys()].filter(id => previous[id] && !visible.has(id)).length;
    });
  }
  async removal(id) {
    if (typeof id !== 'string') throw new Error('缺少文件夹 ID');
    const removed = this.state.roots.find(r => r.id === id);
    if (!removed) throw new Error('未找到该文件夹');
    const roots = this.state.roots.filter(r => r.id !== id);
    const draft = await this.performScan({ ...this.state, roots });
    const kept = [], lost = [];
    for (const file of this.files.values()) {
      if (isInside(removed.path, file.path)) (draft.view.files.has(file.id) ? kept : lost).push(file.path);
    }
    const signature = createHash('sha256').update(JSON.stringify([roots, kept, lost])).digest('hex');
    return { draft, impact: { kept, lost, signature } };
  }
  previewRemoval(id) {
    return this.enqueue(async () => (await this.removal(id)).impact);
  }
  removeRoot(id, signature) {
    return this.enqueue(async () => {
      const { draft, impact } = await this.removal(id);
      if (signature !== undefined && signature !== impact.signature) throw new Error('影响范围已变化，请重新核对。');
      await this.publish(draft.state, draft.view);
    });
  }
  async rescan(state = this.state, priority = this.priority) {
    const draft = await this.performScan(state, priority);
    await this.publish(draft.state, draft.view, state !== this.state || draft.changed);
  }
  async scan() {
    if (!this.scanning) {
      this.scanning = this.enqueue(() => this.rescan()).finally(() => { this.scanning = null; });
    }
    return this.scanning;
  }
  // Explicit library requests still force a scan. Background polls share the last
  // directory walk, but validate the open document on every foreground tick.
  async poll(id, since) {
    if (this.scanning) await this.scanning;
    const file = this.files.get(id);
    let scan = Date.now() - this.lastScan >= 12000;
    if (!scan && file) {
      try {
        const stat = await fs.stat(await this.allowedPath(file.path));
        if (!stat.isFile() || this.state.documents[id]?.identity !== identity(stat)) scan = true;
        else if (file.revision !== revision(stat) && (this.scanInfo.pending.length || this.scanInfo.retained.length || this.scanInfo.groups.length)) scan = true;
        else if (file.revision !== revision(stat)) await this.enqueue(async () => {
          if (this.files.get(id) !== file) return;
          const current = await fs.stat(await this.allowedPath(file.path));
          const doc = this.state.documents[id];
          if (identity(current) !== doc.identity) { scan = true; return; }
          const proof = await evidence(file.path, current, revision(current), doc);
          const documents = { ...this.state.documents, [id]: { ...doc, revision: revision(current), digest: proof.digest, body: proof.body } };
          const files = new Map(this.files);
          files.set(id, { ...file, revision: revision(current), modified: current.mtimeMs, size: current.size });
          await this.publish({ ...this.state, documents }, { files, version: randomUUID() });
        });
      } catch { scan = true; }
    }
    if (scan) await this.scan();
    if (since === this.version) return { unchanged: true, version: this.version };
    return { ...this.snapshot(), version: this.version };
  }
  async scanRange({ rootId, folder = '' }) {
    return this.enqueue(async () => {
      const root = this.state.roots.find(r => r.id === rootId);
      if (rootId && !root) throw new Error('文档库已变更，请重新选择');
      if (folder && (!root || typeof folder !== 'string' || !this.scanInfo.folders[root.id]?.includes(folder))) {
        throw new Error('请选择已登记目录的直接子文件夹');
      }
      await this.rescan(this.state, root ? { rootId, folder } : null);
      return this.snapshot();
    });
  }
  async performScan(state = this.state, priority = this.priority) {
    const started = performance.now();
    const documents = { ...state.documents };
    const folders = {};
    let truncated = '', range;
    const scanned = [];
    const seen = new Set();
    const byPath = new Map(Object.values(documents).filter(d => !d.detached && !d.heldFor && !d.parked).map(d => [canonical(d.path), d]));
    const warnings = [];
    let visited = 0;
    const walk = async (directory, root) => {
      if (visited >= limits.directories) { truncated = 'directories'; return; }
      visited++;
      let entries;
      try { entries = await fs.readdir(directory, { withFileTypes: true }); }
      catch { warnings.push(`无法访问：${directory}`); return; }
      if (directory === root.path) {
        folders[root.id] = entries.filter(e => e.isDirectory() && !ignored.has(e.name) && !e.name.startsWith('.')).map(e => e.name);
        if (priority?.rootId === root.id && priority.folder) {
          const folder = priority.folder;
          if (folders[root.id].includes(folder)) {
            const target = path.join(directory, folder);
            const real = await fs.realpath(target).catch(() => null);
            if (real && isInside(root.path, real)) {
              await walk(target, root);
              range = { documents: scanned.length, directories: visited - 1, truncated };
            }
          }
        }
      }
      // Readdir order, duplicate handling and the cap stay deterministic.
      const batch = [];
      const flush = async () => {
        const results = await Promise.all(batch.splice(0).map(async file => {
          try {
            const real = await fs.realpath(file);
            if (!isInside(root.path, real)) return;
            const stat = await fs.stat(real);
            const previous = byPath.get(canonical(file));
            const proof = await evidence(real, stat, revision(stat), previous, identity(stat)).catch(() => ({}));
            return { file, stat, proof };
          } catch { return { file }; }
        }));
        for (const result of results) {
          if (!result) continue;
          const { file, stat } = result;
          if (!stat) { warnings.push('暂时无法读取：' + file); continue; }
          scanned.push({ ...result.proof, identity: identity(stat), rootId: root.id,
            name: path.basename(file), relativePath: path.relative(root.path, file),
            path: file, modified: stat.mtimeMs, size: stat.size, revision: revision(stat) });
        }
      };
      for (const entry of entries) {
        if (truncated) return;
        if (range && directory === root.path && root.id === priority.rootId && entry.name === priority.folder) continue;
        if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
        const file = path.join(directory, entry.name);
        if (entry.isDirectory() && !ignored.has(entry.name)) {
          if (batch.length) await flush();
          await walk(file, root);
        } else if (entry.isFile() && /\.md(?:own)?$|\.markdown$/i.test(entry.name) && !seen.has(canonical(file))) {
          if (scanned.length >= limits.documents) { truncated = 'documents'; return; }
          seen.add(canonical(file));
          batch.push(file);
          if (batch.length >= 16 || batch.length + scanned.length >= limits.documents) await flush();
        }
      }
      if (batch.length) await flush();
    };
    const roots = [...state.roots];
    if (priority) roots.sort((a, b) => Number(b.id === priority.rootId) - Number(a.id === priority.rootId));
    for (const root of roots) {
      if (truncated) break;
      await walk(root.path, root);
      if (priority?.rootId === root.id && !priority.folder) range = { documents: scanned.length, directories: visited, truncated };
    }
    if (priority && !range) { priority = null; warnings.push('优先扫描范围不可用，已恢复全部范围'); }
    if (truncated) warnings.unshift((truncated === 'documents' ? '已达 5000 篇文档' : '已达 20000 个目录') +
      '上限，搜索仅包含已收录的文档。');
    const { next, pending, retained, groups, changed } = assignDocuments(documents, scanned);
    for (const item of pending) {
      const position = state.progress[item.id];
      item.ratio = position?.ratio;
      item.quote = position?.quote;
    }
    const info = { pending, retained, groups, limits, documents: next.size, directories: visited, truncated, folders, range,
      priority, duration: Math.round(performance.now() - started) };
    const different = changed || next.size !== this.files.size ||
      warnings.join('\n') !== this.warnings.join('\n') ||
      [...next].some(([id, file]) => {
        const old = this.files.get(id);
        return !old || old.revision !== file.revision || old.rootId !== file.rootId || old.path !== file.path;
      });
    const refresh = state.documents !== this.state.documents || different || state.roots !== this.state.roots || this.scanInfo?.directories !== visited || this.scanInfo?.priority !== priority;
    return { changed, state: { ...state, documents }, view: {
      version: refresh ? randomUUID() : this.version, lastScan: Date.now(), priority, scanInfo: info, files: next, warnings
    } };
  }
  archived() {
    const protectedIds = new Set(this.scanInfo.retained.flatMap(r => [r.id, r.active, r.returned?.id]));
    return Object.entries(this.state.documents)
      .filter(([id, doc]) => !doc.group && !protectedIds.has(id) && !this.state.roots.some(root => isInside(root.path, doc.path)))
      .map(([id, doc]) => ({
        id, path: doc.path,
        stamp: createHash('sha256').update(JSON.stringify([doc, this.state.progress[id]])).digest('base64url').slice(0, 16)
      }));
  }
  historyStatus({ operation, entries }) {
    if (typeof operation !== 'string' || !/^[0-9a-f-]{36}$/.test(operation) ||
        !Array.isArray(entries) || !entries.length || entries.length > 500 ||
        entries.some(pair => !Array.isArray(pair) || pair.length !== 2 ||
          typeof pair[0] !== 'string' || typeof pair[1] !== 'string') ||
        new Set(entries.map(([id]) => id)).size !== entries.length) throw new Error('清理范围无效。');
    const signature = createHash('sha256').update(JSON.stringify(entries)).digest('hex');
    const receipt = this.state.historyReceipts?.find(item => item.operation === operation);
    if (receipt && receipt.signature !== signature) throw new Error('清理范围与上次确认不一致。');
    return { signature, receipt };
  }
  clearHistory(ids, request) {
    return this.enqueue(async () => {
      const eligible = new Map(this.archived().map(d => [d.id, d.stamp]));
      let receipt;
      if (request) {
        const status = this.historyStatus(request);
        if (status.receipt) return status.receipt;
        ids = request.entries.filter(([id, stamp]) => eligible.get(id) === stamp).map(([id]) => id);
        receipt = { operation: request.operation, signature: status.signature, removed: ids };
      } else if (!Array.isArray(ids) || !ids.length || ids.some(id => !eligible.has(id))) {
        throw new Error('目录已变化，请重新核对清理范围。');
      }
      const documents = { ...this.state.documents }, progress = { ...this.state.progress };
      for (const id of ids) { delete documents[id]; delete progress[id]; }
      // Publish the receipt and the deletion in the same atomic state write.
      const receipts = receipt ? { historyReceipts: [...(this.state.historyReceipts || []).slice(-63), receipt] } : {};
      await this.rescan({ ...this.state, ...receipts, documents, progress,
        lastDocument: ids.includes(this.state.lastDocument) ? null : this.state.lastDocument,
        hiddenFiles: this.state.hiddenFiles.filter(id => !ids.includes(id)) });
      return receipt;
    });
  }
  recovery(request) {
    return recoveryPlan(this.state, this, request);
  }
  recover(request) {
    return this.enqueue(async () => {
      const draft = await this.performScan(this.state);
      const moves = applyRecovery(draft.state, draft.view, request);
      const confirmed = await this.performScan(draft.state);
      for (const { owner, target } of moves) {
        const old = draft.view.files.get(target), file = confirmed.view.files.get(owner);
        if (old.path !== file?.path || old.revision !== file.revision) throw new Error('文件已变化，请重新扫描。');
      }
      await this.publish(confirmed.state, confirmed.view);
    });
  }
  recordDetails(ids, state = this.state) {
    if (!Array.isArray(ids) || !ids.length || ids.length > 3 ||
        ids.some(id => typeof id !== 'string' || !Object.hasOwn(state.documents, id))) {
      throw new Error('文档已变化，请重新扫描。');
    }
    const records = ids.map(id => {
      const { path, identity, revision, heldFor } = state.documents[id];
      const position = state.progress[id];
      return { id, path, identity, revision, heldFor, ratio: position?.ratio, quote: position?.quote, position };
    });
    const stamp = createHash('sha256').update(JSON.stringify(records)).digest('hex');
    return { stamp, records: records.map(({ id, path, ratio, quote }) => ({ id, path, ratio, quote })) };
  }
  associate({ id, candidate, revision: expected, action = 'link', stamp, returned }) {
    return this.enqueue(async () => {
      const draft = await this.performScan(this.state);
      const { documents } = draft.state;
      const { pending, retained } = draft.view.scanInfo;
      const request = pending.find(entry => entry.id === id);
      const held = retained.find(entry => entry.id === id && entry.active === candidate);
      const target = draft.view.files.get(candidate);
      const initial = action === 'link' || action === 'separate';
      const stale = '文件或记录已变化，请重新扫描并核对。';
      if (!target || target.revision !== expected || (initial
        ? !request?.candidates.some(f => f.id === candidate)
        : !held || !['switch', 'split'].includes(action) || held.returned?.id !== returned)) {
        throw new Error(stale);
      }
      const ids = returned ? [id, candidate, returned] : [id, candidate];
      if (stamp !== undefined && stamp !== this.recordDetails(ids, draft.state).stamp) throw new Error(stale);

      // Only exchange file evidence. Progress, browser keys and unknown fields
      // always stay with the record ID that owns them.
      function bind(owner, file, extra = {}) {
        const { path, identity, revision, digest, body } = file;
        const doc = { ...documents[owner], path, identity, revision, digest, body };
        for (const key of ['heldFor', 'originalId', 'detached', 'legacy', 'lines']) delete doc[key];
        documents[owner] = { ...doc, ...extra };
      }
      const originalId = held?.originalId || id;
      const inactive = documents[id], current = documents[candidate];
      let active = candidate;
      if (action === 'separate') {
        bind(id, inactive, { heldFor: candidate, originalId });
      } else if (action === 'split') {
        if (!returned || !held.returned || new Set(ids).size !== 3) throw new Error(stale);
        active = originalId === id ? candidate : id;
        const source = documents[returned];
        bind(originalId, source);
        bind(active, current);
        // The reappearing file may have acquired notes while awaiting review.
        bind(returned, source, { heldFor: originalId, originalId, legacy: true });
      } else {
        active = id;
        bind(id, current);
        bind(candidate, inactive, { heldFor: id, originalId,
          ...(inactive.detached || inactive.legacy ? { legacy: true } : {}) });
      }
      if (draft.state.lastDocument === candidate) draft.state.lastDocument = active;
      else if (returned && draft.state.lastDocument === returned) draft.state.lastDocument = originalId;
      const confirmed = await this.performScan(draft.state);
      const file = confirmed.view.files.get(active);
      if (file?.path !== target.path || file.revision !== expected ||
          (action === 'split' && confirmed.view.files.get(originalId)?.revision !== held.returned.revision)) {
        throw new Error(stale);
      }
      await this.publish(confirmed.state, confirmed.view);
    });
  }
  snapshot() {
    return { scanInfo: this.scanInfo, roots: this.state.roots, files: [...this.files.values()].sort((a, b) => a.relativePath.localeCompare(b.relativePath, 'zh-CN')), hiddenFiles: this.state.hiddenFiles || [], warnings: this.warnings };
  }
  async allowedPath(file) {
    const real = await fs.realpath(file);
    if (!this.state.roots.some(root => isInside(root.path, real))) throw new Error('文件不在已添加的文档目录内');
    return real;
  }
  resource(document, value, kind) {
    if (value.startsWith('#') || /^https?:\/\//i.test(value)) return value;
    if (kind === 'link' && /^mailto:/i.test(value)) return value;
    if (/^[a-z][a-z\d+.-]*:/i.test(value) || value.startsWith('//')) return '#unsupported-resource';
    let decoded;
    const [withoutHash, hash = ''] = value.split('#');
    try { decoded = decodeURIComponent(withoutHash.split('?')[0]); } catch { return '#invalid-resource'; }
    const target = path.resolve(path.dirname(document.path), decoded);
    if (kind === 'link') {
      const linked = [...this.files.values()].find(file => canonical(file.path) === canonical(target));
      if (linked) return `/?doc=${encodeURIComponent(linked.id)}${hash ? `#${hash}` : ''}`;
    }
    return `/api/asset?doc=${encodeURIComponent(document.id)}&path=${encodeURIComponent(decoded)}`;
  }
  async excerpt(id, previousId) {
    const file = this.files.get(id);
    if (!file) throw new Error('候选文档已变化');
    const handle = await fs.open(await this.allowedPath(file.path), 'r');
    try {
      const stat = await handle.stat();
      if (identity(stat) !== this.state.documents[id]?.identity || revision(stat) !== file.revision) throw new Error('候选文档已变化');
      if (stat.size > 10 * 1024 * 1024) throw new Error('文档超过 10 MB，无法核对。');
      const raw = await handle.readFile('utf8');
      const after = await fs.stat(file.path);
      if (identity(after) !== identity(stat) || revision(after) !== file.revision) throw new Error('候选文档已变化');
      const { prose: lines, title, table, sample: tableSample } = analyzeMarkdown(raw);
      const previous = this.state.documents[previousId]?.body;
      const markdown = raw.slice(0, 1600) + (raw.length > 1600 ? '\n…' : '');
      if (table) {
        const { rows } = table;
        const note = previous?.evidenceVersion !== evidenceVersion ? '原表缺少可靠的填写摘要。' : previous?.table?.count === 0 ? '原表没有有效数据行。' :
          previous?.table ? '原有数据行未能确认完整保留。' : '';
        const extra = lines.find(line => !previous?.lines?.includes(lineHash(line)));
        const excerpt = rows.length ? rows.slice(0, 3).map(row => row.join(' · ')).join('；') : '表内尚未填写' + (extra ? '。' + extra : '');
        return { markdown, title, excerpt: excerpt.slice(0, 160), sample: tableSample,
          table: note + '当前文档的表格有 ' + rows.length +
          ' 行填写内容。表头、分隔行、空白、固定指标名、示例行和占位符不作为关联依据。' };
      }
      const legacy = previous?.evidenceVersion !== evidenceVersion;
      const old = new Set(legacy ? [] : previous.lines || previous.tail);
      const candidates = previous?.tail ? lines.slice(-32) : lines;
      const sample = old.size && candidates.find(line => !old.has(lineHash(line)));
      const templateOnly = !legacy && previous.emptyForm && previous.count > 0;
      const shared = templateOnly && lines.find(line => old.has(lineHash(line)));
      return { markdown, title, legacy, templateOnly, shared: shared ? shared.slice(0, 120) : '',
        excerpt: (sample || lines.join(' ') || raw).replace(/\s+/g, ' ').trim().slice(0, 160) };
    } finally { await handle.close(); }
  }
  async document(id) {
    const document = this.files.get(id);
    if (!document) throw new Error('文档已移走或不可访问，请检查左侧文档库');
    const real = await this.allowedPath(document.path);
    const stat = await fs.stat(real);
    if (this.state.documents[id]?.identity !== identity(stat)) throw new Error('文件已变化，请重新扫描文档库');
    if (stat.size > 10 * 1024 * 1024) throw new Error('首版支持 10 MB 以内的 Markdown 文件');
    const source = (await readRevision(real, stat)).toString('utf8');
    if (this.state.documents[id]?.identity !== identity(stat) || this.files.get(id)?.path !== document.path) {
      throw new Error('读取期间文件已变化，请重新扫描文档库');
    }
    return { ...document, ...renderMarkdown(source, path.parse(document.name).name, (value, kind) => this.resource(document, value, kind)), fingerprint: createHash('sha256').update(source).digest('hex'), progress: this.state.progress[id] || null };
  }
  async asset(id, relative) {
    const document = this.files.get(id);
    if (!document) throw new Error('找不到所属文档');
    const resolved = await this.allowedPath(path.resolve(path.dirname(document.path), relative));
    if (!/\.(png|jpe?g|gif|webp|svg|avif|bmp|ico)$/i.test(resolved)) throw new Error('首版仅允许读取本地图片和 Markdown 文档');
    return resolved;
  }
  async preferences(values) {
    return this.enqueue(async () => {
      const previous = this.state.preferences;
      // Legacy clients submit a complete snapshot. New clients send only edited fields.
      // Keepalive requests can overtake a debounced write on page exit.
      // Order only fields from the same page, after entering the write queue.
      const { writer, sequence } = values;
      let patch = values.changes;
      let revisions;
      if (patch && typeof writer === 'string' && writer.length <= 100 && Number.isSafeInteger(sequence) && sequence > 0) {
        revisions = this.preferenceWriters.get(writer) || {};
        patch = Object.fromEntries(['mode', 'accent', 'fontSize', 'layout']
          .filter(field => Object.hasOwn(patch, field) && sequence > (revisions[field] || 0))
          .map(field => [field, patch[field]]));
        if (!Object.keys(patch).length) return { preferences: previous };
      }
      const input = patch ?? values;
      const { mode, accent, fontSize } = patch ? { ...previous, ...patch } : input;
      if (!['light', 'dark', 'system'].includes(mode) || !['blue', 'purple', 'amber', 'rose', 'slate'].includes(accent) || !Number.isInteger(fontSize) || fontSize < 16 || fontSize > 24) throw new Error('主题设置无效');
      const preferences = { ...previous, mode, accent, fontSize };
      if (input.layout !== undefined) {
        if (!input.layout || typeof input.layout !== 'object' || Array.isArray(input.layout)) throw new Error('排版设置无效');
        const { widthMode: oldMode, ...rest } = previous.layout || {};
        const { font, height, gap, width, widthMode } = patch ? {
          font: 'sans', height: 1.95, gap: 18, width: 1480, widthMode: previous.layout ? oldMode : 'auto',
          ...rest, ...input.layout
        } : input.layout;
        if (!['sans', 'song', 'kai'].includes(font) || !Number.isFinite(height) || height < 1.4 || height > 2.4 ||
            !Number.isInteger(gap) || gap < 6 || gap > 32 ||
            !Number.isInteger(width) || width < 640 || width > 3840 ||
            (widthMode !== undefined && !['auto', 'fixed', 'fill'].includes(widthMode))) throw new Error('排版设置无效');
        preferences.layout = { ...rest, font, height, gap, width };
        if (widthMode !== undefined) preferences.layout.widthMode = widthMode;
      }
      if (patch?.fontSize !== undefined && values.expectedFontSize !== undefined && previous.fontSize !== values.expectedFontSize && fontSize !== previous.fontSize) {
        return { conflict: true, preferences: previous };
      }
      await this.publish({ ...this.state, preferences });
      if (revisions) {
        for (const field of Object.keys(patch)) revisions[field] = sequence;
        this.preferenceWriters.delete(writer);
        this.preferenceWriters.set(writer, revisions);
        if (this.preferenceWriters.size > 1024) this.preferenceWriters.delete(this.preferenceWriters.keys().next().value);
      }
      return { preferences };
    });
  }
  async progress(values) {
    const { id, anchor, offset, ratio, quote = '' } = values;
    if (!this.state.documents[id] || typeof anchor !== 'string' || anchor.length > 500 || typeof quote !== 'string' || quote.length > 300 || !Number.isFinite(offset) || Math.abs(offset) > 1000000 || !Number.isFinite(ratio) || ratio < 0 || ratio > 1) throw new Error('阅读位置无效');
    const previous = this.state.progress[id];
    if (this.state.lastDocument === id && previous && previous.anchor === anchor &&
        previous.offset === offset && previous.ratio === ratio && previous.quote === quote) {
      const pending = this.writeQueue;
      await pending.catch(() => {});
      if (pending === this.writeQueue && previous === this.state.progress[id] && this.state.lastDocument === id) return;
    }
    return this.enqueue(() => {
      if (!Object.hasOwn(this.state.documents, id)) throw new Error('阅读位置无效');
      const doc = this.state.documents[id];
      if (doc.parked || doc.heldFor || doc.detached || (values.path && values.path !== doc.path)) return;
      const progress = { ...this.state.progress, [id]: { ...this.state.progress[id], anchor, offset, ratio, quote } };
      return this.publish({ ...this.state, progress, lastDocument: values.background === true ? this.state.lastDocument : id });
    });
  }
  async updateHidden(hidden, change) {
    if (!Array.isArray(hidden) || !hidden.every(h => typeof h === 'string')) throw new Error('隐藏列表格式无效');
    if (change !== undefined && (!change || typeof change.id !== 'string' || typeof change.hide !== 'boolean')) throw new Error('隐藏操作无效');
    return this.enqueue(async () => {
      const current = this.state.hiddenFiles;
      const hiddenFiles = !change ? [...new Set(hidden)] : change.hide
        ? [...new Set([...current, change.id])] : current.filter(id => id !== change.id);
      await this.publish({ ...this.state, hiddenFiles }, { version: randomUUID() });
      return hiddenFiles;
    });
  }
}
