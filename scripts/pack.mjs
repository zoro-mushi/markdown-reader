#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeZipFile } from '../lib/zip.js';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const defaultAppDir = path.resolve(scriptDir, '..');

const CODE_ROOT_FILES = [
  'server.js',
  'package.json',
  'package-lock.json',
  'LICENSE',
  'start.cmd',
  'start-silent.vbs',
  'stop.cmd',
  'start.sh',
  'stop.sh',
  'start.command'
];
const CODE_DIRS = ['lib', 'public'];
const CODE_EXTRA_FILES = ['scripts/launcher.mjs', 'scripts/shortcut.mjs'];
const IGNORED_OS_FILES = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini']);

const SERVER_ROOT_DEPS = [
  'markdown-it',
  'markdown-it-task-lists',
  'markdown-it-texmath',
  'katex',
  'highlight.js'
];

const FORBIDDEN_PREFIXES = [
  '.git/',
  '.github/',
  '.reader-data/',
  '.reader-examples/',
  'examples/',
  'tests/',
  'docs/',
  'output/',
  '.playwright-cli/',
  '.idea/',
  '.workbuddy-ai/'
];
const FORBIDDEN_EXACT = new Set([
  'reader.config.json',
  'README.md',
  'SPEC.md',
  'CHANGELOG.md',
  'RELEASE.md',
  '.gitignore',
  'scripts/pack.mjs'
]);
const FORBIDDEN_NODE_MODULES_SEGMENTS = new Set(['test', 'tests', '__tests__', 'docs', 'example', 'examples']);
const EXECUTABLE_FILES = new Set([
  'start.sh',
  'stop.sh',
  'start.command',
  'scripts/launcher.mjs',
  'scripts/shortcut.mjs'
]);

function toPosix(relPath) {
  return relPath.split(path.sep).join('/');
}

function assertNoForbiddenEntries(entries) {
  for (const entry of entries) {
    const name = entry.name;
    const base = path.posix.basename(name);
    if (name.startsWith('.git/') || name.startsWith('.reader-data/') || name.startsWith('.reader-examples/')) {
      throw new Error(`打包安全校验失败：检测到禁止目录文件 ${name}`);
    }
    if (base === 'reader.config.json' || /^moye-learning-.*\.json$/i.test(base) || /\.md-annotations\.md$/i.test(base) || /\.log$/i.test(base)) {
      throw new Error(`打包安全校验失败：检测到隐私或运行文件 ${name}`);
    }
    if (!name.startsWith('node_modules/')) {
      if (FORBIDDEN_EXACT.has(name) || FORBIDDEN_PREFIXES.some(prefix => name.startsWith(prefix))) {
        throw new Error(`打包安全校验失败：检测到非运行白名单文件 ${name}`);
      }
    }
  }
}

async function collectFile(appDir, relPosix) {
  const fullPath = path.join(appDir, ...relPosix.split('/'));
  const stat = await fs.stat(fullPath);
  const data = await fs.readFile(fullPath);
  const mode = EXECUTABLE_FILES.has(relPosix) ? 0o755 : (stat.mode & 0o777);
  return { name: relPosix, data, mtime: stat.mtime, mode };
}

async function walkDir(rootDir, baseRelPosix, onFile, shouldDescend = () => true) {
  const dirEntries = await fs.readdir(rootDir, { withFileTypes: true });
  dirEntries.sort((a, b) => a.name.localeCompare(b.name));
  for (const item of dirEntries) {
    if (IGNORED_OS_FILES.has(item.name) || item.isSymbolicLink()) continue;
    const full = path.join(rootDir, item.name);
    const rel = baseRelPosix ? `${baseRelPosix}/${item.name}` : item.name;
    if (item.isDirectory()) {
      if (shouldDescend(rel, item.name)) await walkDir(full, rel, onFile, shouldDescend);
    } else if (item.isFile()) {
      await onFile(full, rel);
    }
  }
}

function readGitCommit(appDir) {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: appDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim() || null;
  } catch {
    return null;
  }
}

function computeServerDependencyClosure(lock) {
  const packages = lock.packages || {};
  const needed = new Set(['node_modules/mermaid']);
  const queue = SERVER_ROOT_DEPS.map(dep => `node_modules/${dep}`);
  while (queue.length) {
    const key = queue.pop();
    if (needed.has(key) || !packages[key]) continue;
    needed.add(key);
    const meta = packages[key];
    const deps = { ...meta.dependencies, ...meta.optionalDependencies };
    for (const dep of Object.keys(deps)) {
      let cur = key;
      let resolved = null;
      while (cur) {
        const candidate = `${cur}/node_modules/${dep}`;
        if (packages[candidate]) { resolved = candidate; break; }
        const idx = cur.lastIndexOf('/node_modules/');
        cur = idx === -1 ? '' : cur.slice(0, idx);
      }
      if (!resolved && packages[`node_modules/${dep}`]) resolved = `node_modules/${dep}`;
      if (resolved) queue.push(resolved);
    }
  }
  return needed;
}

function extractRelativeModuleImports(source) {
  const refs = [];
  const staticRe = /(?:^|[;,{}\s])(?:import|export)\s+(?:type\s+)?(?:(?:\*\s+as\s+[\w$]+|\{[^}]*\}|[\w$]+(?:\s*,\s*(?:\{[^}]*\}|\*\s+as\s+[\w$]+))?)\s+from\s+)?['"](\.[^'"]+)['"]/g;
  const dynamicRe = /\bimport\s*\(\s*['"](\.[^'"]+)['"]\s*\)/g;
  for (const re of [staticRe, dynamicRe]) {
    re.lastIndex = 0;
    let match;
    while ((match = re.exec(source))) {
      refs.push(match[1]);
    }
  }
  return refs;
}

function findExternalMermaidImports(appDir) {
  const distDir = path.join(appDir, 'node_modules', 'mermaid', 'dist');
  const entry = path.join(distDir, 'mermaid.esm.min.mjs');
  const chunkDir = path.join(distDir, 'chunks', 'mermaid.esm.min');
  if (!fsSync.existsSync(entry) || !fsSync.existsSync(chunkDir)) {
    return ['missing mermaid.esm.min.mjs or chunks/mermaid.esm.min'];
  }
  const files = [
    entry,
    ...fsSync.readdirSync(chunkDir).filter(f => f.endsWith('.mjs')).map(f => path.join(chunkDir, f))
  ];
  const problems = [];
  const distPrefix = path.resolve(distDir) + path.sep;
  for (const file of files) {
    const src = fsSync.readFileSync(file, 'utf8');
    for (const spec of extractRelativeModuleImports(src)) {
      const target = path.resolve(path.dirname(file), spec);
      if (!target.startsWith(distPrefix) || !fsSync.existsSync(target)) {
        problems.push(`${toPosix(path.relative(distDir, file))} -> ${spec}`);
      }
    }
    for (const match of src.matchAll(/\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) {
      const spec = match[1];
      if (!spec.startsWith('./') && !spec.startsWith('../')) {
        problems.push(`bare:${toPosix(path.relative(distDir, file))} -> ${spec}`);
      }
    }
  }
  return problems;
}

function packageKeyForNodeModulePath(relPosix) {
  const parts = relPosix.split('/');
  let key = '';
  for (let i = 0; i < parts.length; i++) {
    if (parts[i] === 'node_modules' && i + 1 < parts.length) {
      if (parts[i + 1].startsWith('@') && i + 2 < parts.length) {
        key = parts.slice(0, i + 3).join('/');
        i += 2;
      } else {
        key = parts.slice(0, i + 2).join('/');
        i += 1;
      }
    }
  }
  return key;
}

function isGeneralPrunedFile(relPosix, pkgKey) {
  if (!pkgKey) return false;
  const inside = relPosix.slice(pkgKey.length + 1);
  if (!inside) return false;
  const base = path.posix.basename(inside);
  const lower = base.toLowerCase();
  if (lower.endsWith('.map') || lower.endsWith('.d.ts') || lower.endsWith('.d.mts') || lower.endsWith('.d.cts') || lower.endsWith('.ts')) {
    return true;
  }
  if (/^(readme|changelog|history)(\.|$)/i.test(base)) return true;
  if (lower === 'package.json' || lower.startsWith('license') || lower.startsWith('licence')) return false;
  return false;
}

function verifyPackedMermaidImports(entries) {
  const nameSet = new Set(entries.map(entry => entry.name));
  const mermaidFiles = entries.filter(entry =>
    entry.name === 'node_modules/mermaid/dist/mermaid.esm.min.mjs' ||
    (entry.name.startsWith('node_modules/mermaid/dist/chunks/mermaid.esm.min/') && entry.name.endsWith('.mjs'))
  );
  if (!mermaidFiles.length) throw new Error('打包自检失败：缺少 Mermaid ESM 入口文件');
  const missing = [];
  for (const entry of mermaidFiles) {
    const src = entry.data.toString('utf8');
    const dir = path.posix.dirname(entry.name);
    for (const spec of extractRelativeModuleImports(src)) {
      const target = path.posix.normalize(path.posix.join(dir, spec));
      if (!nameSet.has(target)) missing.push(`${entry.name} -> ${spec}`);
    }
  }
  if (missing.length) {
    throw new Error(`打包自检失败：Mermaid 存在缺失的 chunk 引用：${missing.slice(0, 5).join(', ')}`);
  }
}

async function collectNodeModules(appDir, { lock, pruneVendor }) {
  const nmDir = path.join(appDir, 'node_modules');
  if (!fsSync.existsSync(path.join(nmDir, 'markdown-it', 'package.json'))) {
    throw new Error('缺少 node_modules 依赖，请先在项目目录运行 npm ci。');
  }

  let allowedPackages = null;
  let prunedMermaidClosure = false;
  if (pruneVendor) {
    const mermaidProblems = findExternalMermaidImports(appDir);
    if (mermaidProblems.length === 0) {
      allowedPackages = computeServerDependencyClosure(lock);
      prunedMermaidClosure = true;
    } else {
      console.warn(`提示：Mermaid 存在非自包含导入，保守保留全部依赖包：${mermaidProblems.slice(0, 3).join(', ')}`);
    }
  }

  const entries = [];
  await walkDir(
    nmDir,
    'node_modules',
    async (full, rel) => {
      if (rel === 'node_modules/.package-lock.json' || rel === 'node_modules/.reader-lock-sha256') return;
      const pkgKey = packageKeyForNodeModulePath(rel);
      if (pruneVendor) {
        if (allowedPackages && pkgKey && !allowedPackages.has(pkgKey)) return;
        if (rel.startsWith('node_modules/highlight.js/styles/')) {
          if (rel !== 'node_modules/highlight.js/styles/github.min.css' && rel !== 'node_modules/highlight.js/styles/github-dark-dimmed.min.css') {
            return;
          }
        }
        if (rel.startsWith('node_modules/katex/dist/fonts/') && !rel.endsWith('.woff2')) return;
        if (rel.startsWith('node_modules/katex/dist/contrib/')) return;
        if (prunedMermaidClosure && rel.startsWith('node_modules/mermaid/dist/')) {
          const keep = rel === 'node_modules/mermaid/dist/mermaid.esm.min.mjs' ||
            (rel.startsWith('node_modules/mermaid/dist/chunks/mermaid.esm.min/') && rel.endsWith('.mjs'));
          if (!keep) return;
        }
        if (isGeneralPrunedFile(rel, pkgKey)) return;
      }
      const stat = await fs.stat(full);
      const data = await fs.readFile(full);
      entries.push({ name: rel, data, mtime: stat.mtime, mode: stat.mode & 0o777 });
    },
    (rel, name) => {
      if (name === '.bin' || name === '.cache') return false;
      if (pruneVendor) {
        const pkgKey = packageKeyForNodeModulePath(rel);
        if (allowedPackages && pkgKey && !allowedPackages.has(pkgKey)) return false;
        if (rel === 'node_modules/katex/dist/contrib') return false;
        if (prunedMermaidClosure && rel.startsWith('node_modules/mermaid/dist/')) {
          const ok = rel === 'node_modules/mermaid/dist' ||
            rel === 'node_modules/mermaid/dist/chunks' ||
            rel === 'node_modules/mermaid/dist/chunks/mermaid.esm.min';
          if (!ok) return false;
        }
        if (pkgKey && rel.length > pkgKey.length) {
          const insideParts = rel.slice(pkgKey.length + 1).split('/');
          if (insideParts.some(seg => FORBIDDEN_NODE_MODULES_SEGMENTS.has(seg))) return false;
        }
      }
      return true;
    }
  );

  if (pruneVendor && prunedMermaidClosure) {
    verifyPackedMermaidImports(entries);
  }
  return entries;
}

export async function buildPackage({
  appDir = defaultAppDir,
  mode = 'code',
  format = 'zip',
  outDir = path.join(appDir, 'output'),
  pruneVendor = true,
  name
} = {}) {
  if (!['code', 'deps', 'full'].includes(mode)) throw new Error('参数 --mode 仅支持 code、deps 或 full');
  if (!['zip', 'dir'].includes(format)) throw new Error('参数 --format 仅支持 zip 或 dir');

  const pkgPath = path.join(appDir, 'package.json');
  const lockPath = path.join(appDir, 'package-lock.json');
  const pkg = JSON.parse(await fs.readFile(pkgPath, 'utf8'));
  const lockRaw = await fs.readFile(lockPath, 'utf8');
  const lock = JSON.parse(lockRaw);
  const lockfileSha256 = createHash('sha256').update(lockRaw).digest('hex');

  const entries = [];
  if (mode === 'code' || mode === 'full') {
    for (const rel of CODE_ROOT_FILES) {
      if (fsSync.existsSync(path.join(appDir, rel))) {
        entries.push(await collectFile(appDir, rel));
      }
    }
    for (const dir of CODE_DIRS) {
      const fullDir = path.join(appDir, dir);
      if (!fsSync.existsSync(fullDir)) throw new Error(`缺少必需目录：${dir}`);
      await walkDir(fullDir, dir, async (full, rel) => {
        const stat = await fs.stat(full);
        const data = await fs.readFile(full);
        entries.push({ name: rel, data, mtime: stat.mtime, mode: stat.mode & 0o777 });
      });
    }
    for (const rel of CODE_EXTRA_FILES) {
      if (fsSync.existsSync(path.join(appDir, ...rel.split('/')))) {
        entries.push(await collectFile(appDir, rel));
      }
    }
  }

  if (mode === 'deps' || mode === 'full') {
    const depEntries = await collectNodeModules(appDir, { lock, pruneVendor });
    entries.push(...depEntries);
    entries.push({
      name: 'node_modules/.reader-lock-sha256',
      data: Buffer.from(`${lockfileSha256}\n`, 'utf8'),
      mtime: new Date(),
      mode: 0o644
    });
  }

  const buildInfo = {
    name: pkg.name,
    version: pkg.version,
    mode,
    builtAt: new Date().toISOString(),
    gitCommit: readGitCommit(appDir),
    lockfileSha256,
    nodeEngine: pkg.engines?.node || '>=22',
    includesDependencies: mode !== 'code',
    prunedVendor: mode !== 'code' ? pruneVendor : false
  };
  entries.push({
    name: 'BUILD_INFO.json',
    data: Buffer.from(JSON.stringify(buildInfo, null, 2) + '\n', 'utf8'),
    mtime: new Date(),
    mode: 0o644
  });

  entries.sort((a, b) => a.name.localeCompare(b.name));
  assertNoForbiddenEntries(entries);

  const uncompressedBytes = entries.reduce((sum, entry) => sum + entry.data.length, 0);
  const prefix = name || `${pkg.name}-v${pkg.version}`;
  const targetName = `${prefix}-${mode}`;

  if (format === 'dir') {
    const targetDir = path.join(outDir, targetName);
    await fs.rm(targetDir, { recursive: true, force: true });
    for (const entry of entries) {
      const dest = path.join(targetDir, ...entry.name.split('/'));
      await fs.mkdir(path.dirname(dest), { recursive: true });
      await fs.writeFile(dest, entry.data, { mode: entry.mode || 0o644 });
      if (process.platform !== 'win32' && entry.mode) {
        await fs.chmod(dest, entry.mode).catch(() => {});
      }
    }
    return { mode, format, outputPath: targetDir, count: entries.length, uncompressedBytes, bytes: uncompressedBytes, buildInfo };
  }

  const outputPath = path.join(outDir, `${targetName}.zip`);
  const result = await writeZipFile(outputPath, entries);
  return { mode, format, outputPath: result.outputPath, count: result.count, uncompressedBytes, bytes: result.bytes, buildInfo };
}

function parseArgs(argv) {
  const options = {
    mode: 'code',
    format: 'zip',
    outDir: undefined,
    pruneVendor: true,
    name: undefined
  };
  const readValue = (i, token, flag) => {
    const eq = token.indexOf('=');
    if (eq !== -1) return { value: token.slice(eq + 1), next: i };
    if (i + 1 >= argv.length) throw new Error(`参数 ${flag} 缺少取值`);
    return { value: argv[i + 1], next: i + 1 };
  };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--mode' || token.startsWith('--mode=')) {
      const { value, next } = readValue(i, token, '--mode');
      options.mode = value;
      i = next;
    } else if (token === '--format' || token.startsWith('--format=')) {
      const { value, next } = readValue(i, token, '--format');
      options.format = value;
      i = next;
    } else if (token === '--out' || token.startsWith('--out=')) {
      const { value, next } = readValue(i, token, '--out');
      options.outDir = path.resolve(value);
      i = next;
    } else if (token === '--name' || token.startsWith('--name=')) {
      const { value, next } = readValue(i, token, '--name');
      options.name = value;
      i = next;
    } else if (token === '--no-prune-vendor') {
      options.pruneVendor = false;
    } else if (token === '--help' || token === '-h') {
      options.help = true;
    } else {
      throw new Error(`未知参数：${token}`);
    }
  }
  return options;
}

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log([
      '用法：node scripts/pack.mjs [选项]',
      '',
      '选项：',
      '  --mode code|deps|full   打包模式（默认 code 纯代码增量包）',
      '  --format zip|dir        输出格式（默认 zip）',
      '  --out <目录>            输出目录（默认 ./output）',
      '  --name <前缀>           自定义产物文件名前缀',
      '  --no-prune-vendor       保留未裁剪的完整 node_modules'
    ].join('\n'));
    return;
  }
  const result = await buildPackage({
    appDir: defaultAppDir,
    mode: options.mode,
    format: options.format,
    outDir: options.outDir,
    pruneVendor: options.pruneVendor,
    name: options.name
  });
  console.log(`打包完成：${result.outputPath}`);
  console.log(`模式：${result.mode} · 文件数：${result.count} · 原始体积：${formatSize(result.uncompressedBytes)} · 产物体积：${formatSize(result.bytes)}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
