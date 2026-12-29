import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Library } from '../lib/library.js';

test('Example tour reaches every article and resolves internal links, headings and images', async t => {
  const tmp = await mkdtemp(path.join(tmpdir(), 'reader-examples-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const library = await new Library(tmp).init();
  await library.addRoot(fileURLToPath(new URL('../examples/', import.meta.url)));
  const files = library.snapshot().files;
  assert(files.length >= 17);
  assert.equal(files.filter(file => file.name === 'introduction.md').length, 2);
  const queue = [files.find(file => file.name === 'welcome.md').id];
  const home = await library.document(queue[0]);
  const checklist = home.html.split('id="md-全部功能体验清单"')[1]?.split('</table>')[0];
  assert(checklist, 'Missing feature checklist');
  const targets = new Set([...checklist.matchAll(/href="\/\?doc=([^"#]+)/g)].map(match => match[1]));
  for (const file of files) {
    if (file.id !== queue[0]) assert(targets.has(file.id), file.relativePath);
  }
  const read = new Set();
  for (const id of queue) {
    if (read.has(id)) continue;
    read.add(id);
    const doc = await library.document(id);
    assert(doc.headings.length > 0, doc.relativePath);
    for (const [, ref] of doc.html.matchAll(/<a [^>]*href="([^"]*)"/g)) {
      const normalized = ref.replaceAll('&amp;', '&');
      const url = new URL(normalized, 'http://localhost/');
      if (url.origin !== 'http://localhost') continue;
      if (url.pathname === '/api/asset') {
        await library.asset(id, url.searchParams.get('path'));
        continue;
      }
      const target = normalized.startsWith('#') ? id : url.searchParams.get('doc');
      assert.equal(url.pathname, '/', doc.relativePath + ' → ' + normalized);
      assert(library.files.has(target), normalized);
      queue.push(target);
      if (url.hash) {
        const anchor = decodeURIComponent(url.hash.slice(1));
        assert((await library.document(target)).headings.some(h => h.id === 'md-' + anchor || h.id === anchor), normalized);
      }
    }
    for (const [, ref] of doc.html.matchAll(/<img [^>]*src="([^"]*)"/g)) {
      const url = new URL(ref.replaceAll('&amp;', '&'), 'http://localhost/');
      await library.asset(id, url.searchParams.get('path'));
    }
  }
  assert.equal(read.size, files.length);
});
