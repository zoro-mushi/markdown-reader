import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { renderMarkdown } from './markdown.js';

const ignored = new Set(['node_modules', 'vendor', 'dist', 'build']);
const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;

export const isInside = (root, file) => {
  const relative = path.relative(root, file);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
};

export function normalizeRelativePath(value) {
  if (typeof value !== 'string') return '';
  let normalized = value.replaceAll('\\', '/').trim();
  while (normalized.startsWith('./')) normalized = normalized.slice(2);
  normalized = normalized.replace(/\/+/g, '/').replace(/\/$/, '');
  if (!normalized || normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) return '';
  const parts = normalized.split('/');
  if (parts.some(part => !part || part === '.' || part === '..')) return '';
  return parts.join('/');
}

const isWindowsStylePath = value => /^[a-zA-Z]:[\\/]|^\\\\/.test(value);

function normalizeWindowsSlashes(value) {
  const replaced = value.replaceAll('\\', '/');
  if (/^[a-zA-Z]:\/+$/.test(replaced)) return replaced.slice(0, 3);
  return replaced.replace(/\/+$/, '');
}

export function extractRelativeFromAnyOsPath(rootPath, docPath) {
  if (typeof rootPath !== 'string' || typeof docPath !== 'string') return null;
  const rootTrim = rootPath.trim();
  const docTrim = docPath.trim();
  if (!rootTrim || !docTrim) return null;

  const rootWin = isWindowsStylePath(rootTrim);
  const docWin = isWindowsStylePath(docTrim);
  if (rootWin !== docWin) return null;

  if (rootWin) {
    const rootNorm = normalizeWindowsSlashes(rootTrim);
    const docNorm = normalizeWindowsSlashes(docTrim);
    const rootLower = rootNorm.toLowerCase();
    const docLower = docNorm.toLowerCase();
    const prefix = rootLower.endsWith('/') ? rootLower : `${rootLower}/`;
    if (!docLower.startsWith(prefix)) return null;
    const rel = docNorm.slice(prefix.length);
    return normalizeRelativePath(rel) || null;
  }

  if (!rootTrim.startsWith('/') || !docTrim.startsWith('/')) return null;
  const rootNorm = path.posix.normalize(rootTrim);
  const docNorm = path.posix.normalize(docTrim);
  const rel = path.posix.relative(rootNorm, docNorm);
  if (!rel || rel === '..' || rel.startsWith('../') || path.posix.isAbsolute(rel)) return null;
  return normalizeRelativePath(rel) || null;
}

const canonical = file => process.platform === 'win32' ? file.toLowerCase() : file;
const canonicalRel = rel => process.platform === 'win32' ? rel.toLowerCase() : rel;
const revision = stat => `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}`;
const identity = stat => `${stat.dev}:${stat.ino}:${stat.birthtimeMs}`;
const basenameAny = value => String(value || '').replaceAll('\\', '/').split('/').pop() || '';
const sha256 = content => createHash('sha256').update(content).digest('hex');

export class Library {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.statePath = path.join(dataDir, 'state.json');
    this.files = new Map();
    this.missingRoots = new Set();
    this.warnings = [];
    this.writeQueue = Promise.resolve();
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
    let backfilled = false;
    for (const doc of Object.values(this.state.documents)) {
      if (!doc || typeof doc !== 'object') continue;
      if (doc.rootId && doc.relativePath) {
        const cleaned = normalizeRelativePath(doc.relativePath);
        if (cleaned && cleaned !== doc.relativePath) {
          doc.relativePath = cleaned;
          backfilled = true;
        }
        continue;
      }
      for (const root of this.state.roots) {
        const rel = extractRelativeFromAnyOsPath(root.path, doc.path);
        if (rel) {
          doc.rootId = root.id;
          doc.relativePath = rel;
          backfilled = true;
          break;
        }
      }
    }
    if (backfilled) await this.save();
    await this.scan();
    return this;
  }
  save(changeHidden) {
    const job = this.writeQueue.catch(() => {}).then(async () => {
      // Resolve changes in write order. Do not expose pending visibility changes to polls.
      const hiddenFiles = changeHidden ? changeHidden(this.state.hiddenFiles) : this.state.hiddenFiles;
      const snapshot = JSON.stringify({ ...this.state, hiddenFiles }, null, 2);
      const temporary = `${this.statePath}.tmp`;
      await fs.writeFile(temporary, snapshot, 'utf8');
      await fs.rename(temporary, this.statePath);
      if (changeHidden) {
        this.state.hiddenFiles = hiddenFiles;
        this.version = randomUUID();
        return hiddenFiles;
      }
    });
    this.writeQueue = job;
    return job;
  }
  async addRoot(input) {
    if (typeof input !== 'string' || !path.isAbsolute(input)) throw new Error('请输入文件夹的绝对路径');
    const root = await fs.realpath(input.trim());
    if (!(await fs.stat(root)).isDirectory()) throw new Error('该路径不是文件夹');
    if (!this.state.roots.some(r => canonical(r.path) === canonical(root))) {
      this.state.roots.push({ id: randomUUID(), path: root, name: path.basename(root) || root });
      this.version = randomUUID();
      await this.save();
    }
    await this.scan();
  }
  async relinkRoot(id, newInput) {
    if (typeof id !== 'string' || !id) throw new Error('缺少文件夹 ID');
    if (typeof newInput !== 'string' || !path.isAbsolute(newInput.trim())) {
      throw new Error('请输入新文件夹的绝对路径');
    }
    const root = this.state.roots.find(r => r.id === id);
    if (!root) throw new Error('未找到该文件夹');
    const resolved = await fs.realpath(newInput.trim());
    if (!(await fs.stat(resolved)).isDirectory()) throw new Error('该路径不是文件夹');
    if (this.state.roots.some(r => r.id !== id && canonical(r.path) === canonical(resolved))) {
      throw new Error('该文件夹已在文档库中，请先移除重复项或选择其他目录');
    }
    const oldPath = root.path;
    const knownIds = new Set();
    for (const [docId, doc] of Object.entries(this.state.documents)) {
      if (!doc || typeof doc !== 'object') continue;
      if (doc.rootId === root.id) {
        knownIds.add(docId);
        if (!doc.relativePath) {
          const rel = extractRelativeFromAnyOsPath(oldPath, doc.path);
          if (rel) doc.relativePath = rel;
        }
        continue;
      }
      const rel = extractRelativeFromAnyOsPath(oldPath, doc.path);
      if (rel) {
        doc.rootId = root.id;
        doc.relativePath = rel;
        knownIds.add(docId);
      }
    }
    root.path = resolved;
    root.name = path.basename(resolved) || resolved;
    this.missingRoots.delete(root.id);
    this.version = randomUUID();
    await this.save();
    await this.scan();
    let total = 0;
    let matched = 0;
    for (const file of this.files.values()) {
      if (file.rootId !== root.id) continue;
      total++;
      if (knownIds.has(file.id)) matched++;
    }
    const updatedRoot = this.snapshot().roots.find(item => item.id === root.id);
    return { root: updatedRoot, matched, total };
  }
  async removeRoot(id) {
    if (typeof id !== 'string') throw new Error('缺少文件夹 ID');
    const index = this.state.roots.findIndex(r => r.id === id);
    if (index === -1) throw new Error('未找到该文件夹');
    const [removed] = this.state.roots.splice(index, 1);
    this.missingRoots.delete(removed.id);
    this.version = randomUUID();
    for (const [docId, doc] of Object.entries(this.state.documents)) {
      const belongs = doc?.rootId === removed.id ||
        (typeof doc?.path === 'string' && (isInside(removed.path, doc.path) || Boolean(extractRelativeFromAnyOsPath(removed.path, doc.path))));
      if (belongs) {
        delete this.state.documents[docId];
        delete this.state.progress[docId];
        this.files.delete(docId);
      }
    }
    if (this.state.lastDocument && !this.files.has(this.state.lastDocument)) {
      this.state.lastDocument = null;
    }
    await this.save();
    await this.scan();
  }
  async scan() {
    if (this.scanning) return this.scanning;
    this.scanning = this.performScan().finally(() => { this.scanning = null; });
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
        else if (file.revision !== revision(stat) && this.files.get(id) === file) {
          this.files.set(id, { ...file, revision: revision(stat), modified: stat.mtimeMs, size: stat.size });
          this.version = randomUUID();
        }
      } catch { scan = true; }
    }
    if (scan) await this.scan();
    if (since === this.version) return { unchanged: true, version: this.version };
    return { ...this.snapshot(), version: this.version };
  }
  async computeFileFingerprint(realPath, size) {
    if (size > MAX_DOCUMENT_BYTES) return undefined;
    try {
      const content = await fs.readFile(realPath);
      return sha256(content);
    } catch {
      return undefined;
    }
  }
  async performScan() {
    const next = new Map();
    const seen = new Set();
    const candidates = [];
    const missingRoots = new Set();
    const warnings = [];
    let changed = false;
    let visited = 0;

    const walk = async (directory, root, isRoot = false) => {
      if (++visited > 20000 || candidates.length >= 5000) {
        if (!warnings.includes('文档库过大，首版最多扫描 5000 篇文档和 20000 个目录。')) {
          warnings.push('文档库过大，首版最多扫描 5000 篇文档和 20000 个目录。');
        }
        return;
      }
      let entries;
      try { entries = await fs.readdir(directory, { withFileTypes: true }); }
      catch {
        if (isRoot) missingRoots.add(root.id);
        warnings.push(`无法访问：${directory}`);
        return;
      }
      for (const entry of entries) {
        if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
        const file = path.join(directory, entry.name);
        if (entry.isDirectory() && !ignored.has(entry.name)) await walk(file, root, false);
        else if (entry.isFile() && /\.md(?:own)?$|\.markdown$/i.test(entry.name) && !seen.has(canonical(file))) {
          if (candidates.length >= 5000) continue;
          seen.add(canonical(file));
          try {
            const real = await fs.realpath(file);
            if (!isInside(root.path, real)) continue;
            const stat = await fs.stat(real);
            const relOs = path.relative(root.path, file);
            candidates.push({
              root,
              file,
              real,
              name: entry.name,
              relOs,
              relPosix: normalizeRelativePath(relOs),
              stat,
              physical: identity(stat),
              matchedId: null,
              fingerprint: undefined
            });
          } catch { warnings.push(`暂时无法读取：${file}`); }
        }
      }
    };

    for (const root of this.state.roots) await walk(root.path, root, true);

    const historical = Object.entries(this.state.documents).map(([id, doc]) => ({ id, ...doc }));
    const byPath = new Map();
    const byIdentity = new Map();
    const byRootRel = new Map();
    for (const item of historical) {
      if (typeof item.path === 'string') byPath.set(canonical(item.path), item);
      if (typeof item.identity === 'string' && !byIdentity.has(item.identity)) byIdentity.set(item.identity, item);
      if (item.rootId && item.relativePath) {
        const key = `${item.rootId}:${canonicalRel(normalizeRelativePath(item.relativePath))}`;
        if (!byRootRel.has(key)) byRootRel.set(key, item);
      }
    }

    const usedIds = new Set();
    const presentPaths = new Set(candidates.map(item => canonical(item.file)));
    const claim = (cand, prev) => {
      if (!prev || usedIds.has(prev.id)) return false;
      cand.matchedId = prev.id;
      usedIds.add(prev.id);
      return true;
    };

    // Pass 1: exact path -> physical identity -> portable rootId + relativePath
    for (const cand of candidates) claim(cand, byPath.get(canonical(cand.file)));
    for (const cand of candidates) {
      if (!cand.matchedId) claim(cand, byIdentity.get(cand.physical));
    }
    for (const cand of candidates) {
      if (!cand.matchedId && cand.relPosix) {
        claim(cand, byRootRel.get(`${cand.root.id}:${canonicalRel(cand.relPosix)}`));
      }
    }

    // Pass 2: unique SHA-256 fingerprint match among unmatched files and orphaned docs
    const unmatched = candidates.filter(cand => !cand.matchedId);
    if (unmatched.length) {
      const orphansByFp = new Map();
      for (const item of historical) {
        if (usedIds.has(item.id) || !item.fingerprint) continue;
        if (typeof item.path === 'string' && presentPaths.has(canonical(item.path))) continue;
        const list = orphansByFp.get(item.fingerprint) || [];
        list.push(item);
        orphansByFp.set(item.fingerprint, list);
      }
      if (orphansByFp.size) {
        const unmatchedByFp = new Map();
        for (const cand of unmatched) {
          cand.fingerprint = await this.computeFileFingerprint(cand.real, cand.stat.size);
          if (!cand.fingerprint) continue;
          const list = unmatchedByFp.get(cand.fingerprint) || [];
          list.push(cand);
          unmatchedByFp.set(cand.fingerprint, list);
        }
        for (const cand of unmatched) {
          if (!cand.fingerprint || unmatchedByFp.get(cand.fingerprint)?.length !== 1) continue;
          const avail = (orphansByFp.get(cand.fingerprint) || []).filter(item => !usedIds.has(item.id));
          if (!avail.length) continue;
          const sameRoot = avail.filter(item => item.rootId === cand.root.id);
          if (sameRoot.length === 1) { claim(cand, sameRoot[0]); continue; }
          const lowerName = cand.name.toLowerCase();
          const sameName = avail.filter(item => basenameAny(item.relativePath || item.path).toLowerCase() === lowerName);
          if (sameName.length === 1) { claim(cand, sameName[0]); continue; }
          if (avail.length === 1) claim(cand, avail[0]);
        }
      }
    }

    for (const cand of candidates) {
      const id = cand.matchedId || randomUUID();
      const prev = this.state.documents[id];
      let fingerprint = cand.fingerprint;
      if (!fingerprint) {
        if (prev?.fingerprint && prev.size === cand.stat.size && prev.mtimeMs === cand.stat.mtimeMs) {
          fingerprint = prev.fingerprint;
        } else {
          fingerprint = await this.computeFileFingerprint(cand.real, cand.stat.size);
        }
      }
      const record = {
        path: cand.file,
        identity: cand.physical,
        rootId: cand.root.id,
        relativePath: cand.relPosix,
        size: cand.stat.size,
        mtimeMs: cand.stat.mtimeMs,
        ...(fingerprint ? { fingerprint } : {})
      };
      if (JSON.stringify(prev) !== JSON.stringify(record)) {
        this.state.documents[id] = record;
        changed = true;
      }
      next.set(id, {
        id,
        rootId: cand.root.id,
        name: cand.name,
        relativePath: cand.relOs,
        path: cand.file,
        modified: cand.stat.mtimeMs,
        size: cand.stat.size,
        revision: revision(cand.stat)
      });
    }

    this.lastScan = Date.now();
    const missingChanged = missingRoots.size !== this.missingRoots.size ||
      [...missingRoots].some(id => !this.missingRoots.has(id));
    const different = changed || missingChanged || next.size !== this.files.size ||
      warnings.join('\n') !== this.warnings.join('\n') ||
      [...next].some(([id, file]) => {
        const old = this.files.get(id);
        return !old || old.revision !== file.revision || old.rootId !== file.rootId || old.path !== file.path;
      });
    if (different) this.version = randomUUID();
    this.files = next;
    this.missingRoots = missingRoots;
    this.warnings = warnings;
    if (changed) await this.save();
  }
  snapshot() {
    const activeCounts = new Map();
    for (const file of this.files.values()) {
      activeCounts.set(file.rootId, (activeCounts.get(file.rootId) || 0) + 1);
    }
    const storedCounts = new Map();
    for (const doc of Object.values(this.state.documents)) {
      if (!doc || typeof doc !== 'object') continue;
      if (doc.rootId) {
        storedCounts.set(doc.rootId, (storedCounts.get(doc.rootId) || 0) + 1);
        continue;
      }
      const matchedRoot = this.state.roots.find(root => extractRelativeFromAnyOsPath(root.path, doc.path));
      if (matchedRoot) storedCounts.set(matchedRoot.id, (storedCounts.get(matchedRoot.id) || 0) + 1);
    }
    const roots = this.state.roots.map(root => {
      const missing = this.missingRoots.has(root.id);
      const documentCount = missing ? (storedCounts.get(root.id) || 0) : (activeCounts.get(root.id) || 0);
      return { ...root, missing, documentCount };
    });
    return {
      roots,
      files: [...this.files.values()].sort((a, b) => a.relativePath.localeCompare(b.relativePath, 'zh-CN')),
      hiddenFiles: this.state.hiddenFiles || [],
      warnings: this.warnings
    };
  }
  documentMetadataMap() {
    const rootNames = new Map(this.state.roots.map(root => [root.id, root.name]));
    const metadata = {};
    for (const file of this.files.values()) {
      const stored = this.state.documents[file.id];
      metadata[file.id] = {
        rootId: file.rootId,
        rootName: rootNames.get(file.rootId) || '',
        relativePath: normalizeRelativePath(file.relativePath),
        name: file.name,
        ...(stored?.fingerprint ? { fingerprint: stored.fingerprint } : {})
      };
    }
    for (const [docId, doc] of Object.entries(this.state.documents)) {
      if (metadata[docId] || !doc || typeof doc !== 'object') continue;
      const rel = normalizeRelativePath(doc.relativePath || '');
      if (!rel && !doc.fingerprint) continue;
      metadata[docId] = {
        rootId: doc.rootId || '',
        rootName: rootNames.get(doc.rootId) || '',
        relativePath: rel,
        name: basenameAny(rel || doc.path),
        ...(doc.fingerprint ? { fingerprint: doc.fingerprint } : {})
      };
    }
    return metadata;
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
  async document(id) {
    const document = this.files.get(id);
    if (!document) throw new Error('文档已移走或不可访问，请检查左侧文档库');
    const real = await this.allowedPath(document.path);
    const stat = await fs.stat(real);
    if (stat.size > MAX_DOCUMENT_BYTES) throw new Error('首版支持 10 MB 以内的 Markdown 文件');
    const source = await fs.readFile(real, 'utf8');
    const fingerprint = sha256(source);
    const record = this.state.documents[id];
    if (record && (record.fingerprint !== fingerprint || record.size !== stat.size || record.mtimeMs !== stat.mtimeMs)) {
      record.fingerprint = fingerprint;
      record.size = stat.size;
      record.mtimeMs = stat.mtimeMs;
      await this.save();
    }
    return {
      ...document,
      ...renderMarkdown(source, path.parse(document.name).name, (value, kind) => this.resource(document, value, kind)),
      fingerprint,
      progress: this.state.progress[id] || null
    };
  }
  async asset(id, relative) {
    const document = this.files.get(id);
    if (!document) throw new Error('找不到所属文档');
    const resolved = await this.allowedPath(path.resolve(path.dirname(document.path), relative));
    if (!/\.(png|jpe?g|gif|webp|svg|avif|bmp|ico)$/i.test(resolved)) throw new Error('首版仅允许读取本地图片和 Markdown 文档');
    return resolved;
  }
  async preferences(values) {
    const { mode, accent, fontSize } = values;
    if (!['light', 'dark', 'system'].includes(mode) || !['blue', 'purple', 'amber', 'rose', 'slate'].includes(accent) || !Number.isInteger(fontSize) || fontSize < 16 || fontSize > 24) throw new Error('主题设置无效');
    this.state.preferences = { mode, accent, fontSize };
    await this.save();
  }
  async progress(values) {
    const { id, anchor, offset, ratio, quote = '' } = values;
    if (!this.state.documents[id] || typeof anchor !== 'string' || anchor.length > 500 || typeof quote !== 'string' || quote.length > 300 || !Number.isFinite(offset) || Math.abs(offset) > 1000000 || !Number.isFinite(ratio) || ratio < 0 || ratio > 1) throw new Error('阅读位置无效');
    const previous = this.state.progress[id];
    if (this.state.lastDocument === id && previous && previous.anchor === anchor &&
        previous.offset === offset && previous.ratio === ratio && previous.quote === quote) {
      try { await this.writeQueue; return; }
      catch { /* Retry if the previous write did not reach disk. */ }
    }
    this.state.progress[id] = { anchor, offset, ratio, quote };
    if (values.background !== true) this.state.lastDocument = id;
    await this.save();
  }
  async updateHidden(hidden, change) {
    if (!Array.isArray(hidden) || !hidden.every(h => typeof h === 'string')) throw new Error('隐藏列表格式无效');
    if (change === undefined) return this.save(() => [...new Set(hidden)]);
    if (!change || typeof change.id !== 'string' || typeof change.hide !== 'boolean') throw new Error('隐藏操作无效');
    return this.save(current => change.hide
      ? [...new Set([...current, change.id])]
      : current.filter(id => id !== change.id));
  }
}
