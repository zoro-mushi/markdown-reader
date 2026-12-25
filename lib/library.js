import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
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
  async removeRoot(id) {
    if (typeof id !== 'string') throw new Error('缺少文件夹 ID');
    const index = this.state.roots.findIndex(r => r.id === id);
    if (index === -1) throw new Error('未找到该文件夹');
    const [removed] = this.state.roots.splice(index, 1);
    this.version = randomUUID();
    for (const [docId, doc] of Object.entries(this.state.documents)) {
      if (isInside(removed.path, doc.path)) {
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
  async scanRange({ rootId, folder = '' }) {
    while (this.scanning) await this.scanning;
    const root = this.state.roots.find(r => r.id === rootId);
    if (rootId && !root) throw new Error('文档库已变更，请重新选择');
    if (folder && (!root || typeof folder !== 'string' || !this.scanInfo.folders[root.id]?.includes(folder))) {
      throw new Error('请选择已登记目录的直接子文件夹');
    }
    // Keep the priority only for this process. Never remove roots or progress.
    this.priority = root ? { rootId, folder } : null;
    await this.scan();
    return this.snapshot();
  }
  async performScan() {
    const started = performance.now();
    const priority = this.priority;
    const folders = {};
    let truncated = '', range;

    const next = new Map();
    const seen = new Set();
    const byPath = new Map(Object.entries(this.state.documents).map(([id, d]) => [canonical(d.path), { id, ...d }]));
    const byIdentity = new Map(Object.entries(this.state.documents).map(([id, d]) => [d.identity, { id, ...d }]));
    const warnings = [];
    let changed = false;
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
              range = { documents: next.size, directories: visited - 1, truncated };
            }
          }
        }
      }
      // Resolve small batches concurrently but assign IDs in traversal order.
      // Readdir order, duplicate handling and the cap stay deterministic.
      const batch = [];
      const flush = async () => {
        const results = await Promise.all(batch.splice(0).map(async file => {
          try {
            const real = await fs.realpath(file);
            if (isInside(root.path, real)) return { file, stat: await fs.stat(real) };
          } catch { return { file }; }
        }));
        for (const result of results) {
          if (!result) continue;
          const { file, stat } = result;
          if (!stat) { warnings.push('暂时无法读取：' + file); continue; }
          const physical = identity(stat);
          const previous = byPath.get(canonical(file)) || byIdentity.get(physical);
          const id = previous && !next.has(previous.id) ? previous.id : randomUUID();
          const old = this.state.documents[id];
          if (old?.path !== file || old.identity !== physical) {
            this.state.documents[id] = { path: file, identity: physical };
            changed = true;
          }
          next.set(id, { id, rootId: root.id, name: path.basename(file), relativePath: path.relative(root.path, file),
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
          if (next.size >= limits.documents) { truncated = 'documents'; return; }
          seen.add(canonical(file));
          batch.push(file);
          if (batch.length >= 16 || batch.length + next.size >= limits.documents) await flush();
        }
      }
      if (batch.length) await flush();
    };
    const roots = [...this.state.roots];
    if (priority) roots.sort((a, b) => Number(b.id === priority.rootId) - Number(a.id === priority.rootId));
    for (const root of roots) {
      if (truncated) break;
      await walk(root.path, root);
      if (priority?.rootId === root.id && !priority.folder) range = { documents: next.size, directories: visited, truncated };
    }
    if (priority && !range) { this.priority = null; warnings.push('优先扫描范围不可用，已恢复全部范围'); }
    if (truncated) warnings.unshift((truncated === 'documents' ? '已达 5000 篇文档' : '已达 20000 个目录') +
      '上限，搜索仅包含已收录的文档。');
    const info = { limits, documents: next.size, directories: visited, truncated, folders, range,
      priority: this.priority, duration: Math.round(performance.now() - started) };
    this.lastScan = Date.now();
    const different = changed || next.size !== this.files.size ||
      warnings.join('\n') !== this.warnings.join('\n') ||
      [...next].some(([id, file]) => {
        const old = this.files.get(id);
        return !old || old.revision !== file.revision || old.rootId !== file.rootId || old.path !== file.path;
      });
    if (different || this.scanInfo?.directories !== visited || this.scanInfo?.priority !== this.priority) this.version = randomUUID();
    this.scanInfo = info;
    this.files = next;
    this.warnings = warnings;
    if (changed) await this.save();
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
  async document(id) {
    const document = this.files.get(id);
    if (!document) throw new Error('文档已移走或不可访问，请检查左侧文档库');
    const real = await this.allowedPath(document.path);
    const stat = await fs.stat(real);
    if (stat.size > 10 * 1024 * 1024) throw new Error('首版支持 10 MB 以内的 Markdown 文件');
    const source = await fs.readFile(real, 'utf8');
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
    const { mode, accent, fontSize } = values;
    if (!['light', 'dark', 'system'].includes(mode) || !['blue', 'purple', 'amber', 'rose', 'slate'].includes(accent) || !Number.isInteger(fontSize) || fontSize < 16 || fontSize > 24) throw new Error('主题设置无效');
    const preferences = { ...this.state.preferences, mode, accent, fontSize };
    if (values.layout !== undefined) {
      const { font, height, gap, width, widthMode } = values.layout || {};
      if (!['sans', 'song', 'kai'].includes(font) || !Number.isFinite(height) || height < 1.4 || height > 2.4 ||
          !Number.isInteger(gap) || gap < 6 || gap > 32 ||
          !Number.isInteger(width) || width < 640 || width > 3840 ||
          (widthMode !== undefined && !['auto', 'fixed', 'fill'].includes(widthMode))) throw new Error('排版设置无效');
      preferences.layout = { font, height, gap, width };
      if (widthMode !== undefined) preferences.layout.widthMode = widthMode;
    }
    this.state.preferences = preferences;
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
