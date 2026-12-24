import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { crc32, createZip, listZipEntries } from '../lib/zip.js';
import { buildPackage } from '../scripts/pack.mjs';

const run = promisify(execFile);
const repoDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function extractZip(buffer, destDir) {
  const entries = listZipEntries(buffer);
  return (async () => {
    for (const entry of entries) {
      const nameLen = buffer.readUInt16LE(entry.localOffset + 26);
      const extraLen = buffer.readUInt16LE(entry.localOffset + 28);
      const dataStart = entry.localOffset + 30 + nameLen + extraLen;
      const payload = buffer.subarray(dataStart, dataStart + entry.compressedSize);
      const raw = entry.method === 0 ? payload : zlib.inflateRawSync(payload);
      assert.equal(raw.length, entry.uncompressedSize, entry.name);
      assert.equal(crc32(raw), entry.crc32, entry.name);
      const outPath = path.join(destDir, ...entry.name.split('/'));
      await fs.mkdir(path.dirname(outPath), { recursive: true });
      await fs.writeFile(outPath, raw, { mode: entry.mode || 0o644 });
      if (process.platform !== 'win32' && entry.mode) {
        await fs.chmod(outPath, entry.mode);
      }
    }
    return entries;
  })();
}

async function getFreePort() {
  const srv = net.createServer();
  srv.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  const port = srv.address().port;
  await new Promise(resolve => srv.close(resolve));
  return port;
}

test('lib/zip.js round-trips UTF-8 paths, CRC32, empty files and executable mode bits', async t => {
  const dest = await fs.mkdtemp(path.join(os.tmpdir(), 'reader-zip-'));
  t.after(() => fs.rm(dest, { recursive: true, force: true }));

  const payload = Buffer.from('鎏页 ZIP 压缩测试\n'.repeat(20), 'utf8');
  const archive = createZip([
    { name: '说明/测试.txt', data: payload, mode: 0o644 },
    { name: 'run.sh', data: Buffer.from('#!/bin/sh\necho ok\n'), mode: 0o755 },
    { name: 'empty.txt', data: Buffer.alloc(0), mode: 0o644 }
  ]);
  const entries = await extractZip(archive, dest);
  assert.equal(entries.length, 3);
  assert.equal(entries.find(item => item.name === 'run.sh').mode, 0o755);
  assert.equal(entries.find(item => item.name === 'empty.txt').method, 0);
  assert.deepEqual(await fs.readFile(path.join(dest, '说明', '测试.txt')), payload);
  assert.throws(() => createZip([{ name: '../escape.txt', data: Buffer.from('x') }]), /路径/);
});

test('pack code whitelist includes runtime files and excludes dev, docs and privacy files', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'reader-pack-code-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const fakeApp = path.join(root, 'app');
  const outDir = path.join(root, 'out');
  await fs.mkdir(path.join(fakeApp, 'lib'), { recursive: true });
  await fs.mkdir(path.join(fakeApp, 'public'), { recursive: true });
  await fs.mkdir(path.join(fakeApp, 'scripts'), { recursive: true });
  await fs.mkdir(path.join(fakeApp, 'examples'), { recursive: true });
  await fs.mkdir(path.join(fakeApp, 'tests'), { recursive: true });
  await fs.mkdir(path.join(fakeApp, 'docs'), { recursive: true });
  await fs.mkdir(path.join(fakeApp, '.reader-data'), { recursive: true });
  await fs.mkdir(path.join(fakeApp, '.git'), { recursive: true });

  await fs.writeFile(path.join(fakeApp, 'package.json'), JSON.stringify({ name: 'markdown-reader', version: '0.3.0', engines: { node: '>=22' } }));
  await fs.writeFile(path.join(fakeApp, 'package-lock.json'), JSON.stringify({ packages: {} }));
  await fs.writeFile(path.join(fakeApp, 'server.js'), '// server');
  await fs.writeFile(path.join(fakeApp, 'start.sh'), '#!/bin/sh\n');
  await fs.writeFile(path.join(fakeApp, 'lib', 'config.js'), '// config');
  await fs.writeFile(path.join(fakeApp, 'public', 'index.html'), '<h1>ok</h1>');
  await fs.writeFile(path.join(fakeApp, 'scripts', 'launcher.mjs'), '// launcher');
  await fs.writeFile(path.join(fakeApp, 'scripts', 'shortcut.mjs'), '// shortcut');
  await fs.writeFile(path.join(fakeApp, 'scripts', 'pack.mjs'), '// should not pack');

  // Privacy/dev/docs decoys that must never appear in package
  await fs.writeFile(path.join(fakeApp, '.reader-data', 'state.json'), '{"secret":true}');
  await fs.writeFile(path.join(fakeApp, 'reader.config.json'), '{}');
  await fs.writeFile(path.join(fakeApp, 'moye-learning-2026.json'), '{}');
  await fs.writeFile(path.join(fakeApp, 'README.md'), '# readme');
  await fs.writeFile(path.join(fakeApp, 'examples', 'welcome.md'), '# ex');
  await fs.writeFile(path.join(fakeApp, 'tests', 'x.test.js'), '// test');
  await fs.writeFile(path.join(fakeApp, 'docs', 'note.md'), '# doc');
  await fs.writeFile(path.join(fakeApp, '.git', 'HEAD'), 'ref: refs/heads/master');

  const zipRes = await buildPackage({ appDir: fakeApp, mode: 'code', format: 'zip', outDir });
  const zipBuf = await fs.readFile(zipRes.outputPath);
  const entries = listZipEntries(zipBuf);
  const names = new Set(entries.map(item => item.name));

  for (const required of ['server.js', 'package.json', 'package-lock.json', 'lib/config.js', 'public/index.html', 'scripts/launcher.mjs', 'scripts/shortcut.mjs', 'BUILD_INFO.json']) {
    assert(names.has(required), `missing ${required}`);
  }
  for (const forbidden of ['.reader-data/state.json', 'reader.config.json', 'moye-learning-2026.json', 'README.md', 'examples/welcome.md', 'tests/x.test.js', 'docs/note.md', '.git/HEAD', 'scripts/pack.mjs']) {
    assert(!names.has(forbidden), `unexpected ${forbidden}`);
  }
  assert.equal(entries.find(item => item.name === 'start.sh').mode, 0o755);

  const dirRes = await buildPackage({ appDir: fakeApp, mode: 'code', format: 'dir', outDir });
  const buildInfo = JSON.parse(await fs.readFile(path.join(dirRes.outputPath, 'BUILD_INFO.json'), 'utf8'));
  assert.equal(buildInfo.mode, 'code');
  assert.equal(buildInfo.includesDependencies, false);
  assert.equal(buildInfo.lockfileSha256.length, 64);
});

test('Full pruned intranet package runs standalone, serves all assets, renders rich markdown and guards --examples', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'reader-pack-full-'));
  const outDir = path.join(root, 'out');
  const extracted = path.join(root, 'extracted');
  const dataDir = path.join(root, 'data');
  const notesDir = path.join(root, 'notes');
  await fs.mkdir(notesDir, { recursive: true });
  await fs.writeFile(
    path.join(notesDir, 'rich.md'),
    '# 离线手册\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\n```js\nconsole.log(1);\n```\n\n公式 $E=mc^2$\n\n```mermaid\ngraph LR\nA-->B\n```\n'
  );

  const fullRes = await buildPackage({ appDir: repoDir, mode: 'full', format: 'zip', outDir, pruneVendor: true });
  const buf = await fs.readFile(fullRes.outputPath);
  const entries = await extractZip(buf, extracted);
  const names = new Set(entries.map(item => item.name));
  assert(names.has('BUILD_INFO.json'));
  assert(names.has('node_modules/.reader-lock-sha256'));
  assert(!names.has('examples/welcome.md'));
  assert(!names.has('README.md'));
  assert(!names.has('tests/reader.test.js'));
  assert(names.has('node_modules/mermaid/dist/mermaid.esm.min.mjs'));
  assert(!names.has('node_modules/mermaid/dist/mermaid.js'));
  assert(names.has('node_modules/katex/dist/fonts/KaTeX_Main-Regular.woff2'));
  assert(!names.has('node_modules/katex/dist/fonts/KaTeX_Main-Regular.ttf'));
  assert(names.has('node_modules/highlight.js/styles/github.min.css'));
  assert(names.has('node_modules/highlight.js/styles/github-dark-dimmed.min.css'));
  assert(!names.has('node_modules/highlight.js/styles/monokai.min.css'));

  const port = await getFreePort();
  const launcher = path.join(extracted, 'scripts', 'launcher.mjs');
  t.after(async () => {
    await run(process.execPath, [launcher, 'stop', '--port', String(port), '--data-dir', dataDir]).catch(() => {});
    await fs.rm(root, { recursive: true, force: true });
  });

  // Missing examples/ gives friendly error
  await assert.rejects(
    () => run(process.execPath, [path.join(extracted, 'server.js'), '--examples', '--no-open']),
    err => /未包含示例目录/.test(err.stderr || err.message)
  );

  // Standalone launch serves all routes and renders rich markdown
  await run(process.execPath, [launcher, 'start', '--background', '--no-open', '--port', String(port), '--data-dir', dataDir, '--add-root', notesDir]);
  const origin = `http://127.0.0.1:${port}`;
  for (const route of [
    '/',
    '/favicon.svg',
    '/icon.ico',
    '/api/health',
    '/vendor/mermaid/mermaid.esm.min.mjs',
    '/vendor/katex/katex.min.css',
    '/vendor/katex/fonts/KaTeX_Main-Regular.woff2',
    '/vendor/hljs/github.min.css',
    '/vendor/hljs/github-dark-dimmed.min.css'
  ]) {
    const res = await fetch(`${origin}${route}`);
    assert.equal(res.status, 200, route);
  }
  const listing = await (await fetch(`${origin}/api/library`)).json();
  assert.equal(listing.files.length, 1);
  const doc = await (await fetch(`${origin}/api/document?id=${listing.files[0].id}`)).json();
  assert.match(doc.html, /<table/);
  assert.match(doc.html, /hljs language-js/);
  assert.match(doc.html, /class="katex"/);
  assert.match(doc.html, /data-mermaid=/);
});
