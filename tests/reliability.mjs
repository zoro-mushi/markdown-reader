// Run with the same READER_PLAYWRIGHT and READER_CHROMIUM as tests/workspace.mjs.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createReader } from '../server.js';

const { chromium } = createRequire(import.meta.url)(process.env.READER_PLAYWRIGHT || 'playwright-core');
const browser = await chromium.launch({ executablePath: process.env.READER_CHROMIUM });
const tmp = await fs.mkdtemp(path.join(tmpdir(), 'reader-p0-'));
const { server, library } = await createReader({ dataDir: tmp });
try {
  const parent = path.join(tmp, 'notes'), child = path.join(parent, 'design');
  const file = path.join(child, 'A.md');
  await fs.mkdir(child, { recursive: true });
  await fs.writeFile(file, '# Design\n\nFirst paragraph\n\nLast paragraph');
  await fs.writeFile(path.join(parent, 'other.md'), '# Other');
  await library.addRoot(parent);
  await library.addRoot(child);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const id = [...library.files.values()].find(f => f.path === file).id;
  const other = [...library.files.keys()].find(k => k !== id);
  const url = 'http://127.0.0.1:' + server.address().port + '/?doc=' + id;
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  context.setDefaultTimeout(6500);
  const errors = [];
  context.on('page', page => page.on('pageerror', error => errors.push(error.message)));
  const page = await context.newPage();
  const ann = 'moye_annotations:' + id, gaps = 'moye_clozes:' + id, marks = 'moye_bookmarks:' + id;
  const old = {
    [ann]: [{ id: 'a', quote: 'First paragraph', note: 'My note', color: 'yellow' }],
    [gaps]: [{ id: 'c', quote: 'Last paragraph', hint: 'gap' }],
    [marks]: [{ id: 'm', name: 'mark', quote: 'First paragraph', anchor: '', previous: '', next: '', index: 1 }],
    moye_favorites: [id]
  };
  const click = selector => page.locator(selector).click();
  const button = name => page.getByRole('button', { name, exact: true }).click();
  const get = key => page.evaluate(k => localStorage.getItem(k), key);
  const check = async () => {
    assert.equal(library.files.get(id).path, file);
    for (const [key, value] of Object.entries(old)) assert.deepEqual(JSON.parse(await get(key)), value);
  };
  await page.goto(url);
  await page.waitForSelector('#article h1');
  await page.evaluate(data => {
    for (const [key, value] of Object.entries(data)) localStorage.setItem(key, JSON.stringify(value));
  }, old);
  await page.reload();
  await page.waitForSelector('#article h1');
  async function preview(name) {
    const row = page.locator('.folder-row').filter({ has: page.locator('[aria-label="移除文件夹 ' + name + '"]') });
    await row.hover();
    await row.locator('.folder-remove-btn').click();
    await page.waitForSelector('#records-dialog[open]');
  }
  async function add(folder) {
    await click('#add-folder');
    await page.fill('#folder-path', folder);
    await click('#folder-form [type=submit]');
    await page.waitForSelector('#folder-dialog', { state: 'hidden' });
  }
  await preview('notes');
  await page.setViewportSize({ width: 375, height: 740 });
  assert(await page.locator('#records-dialog').evaluate(el => el.scrollWidth <= el.clientWidth));
  await page.setViewportSize({ width: 1440, height: 900 });
  assert.deepEqual(await page.locator('#records-body strong').allTextContents(), ['1 篇', '1 篇']);
  await click('#records-cancel');
  assert.equal(library.state.roots.length, 2);
  await check();
  await preview('notes');
  const save = library.save.bind(library);
  library.save = async state => {
    if (state.roots.length === 1 || state.preferences.accent === 'purple') throw new Error('injected failure');
    return save(state);
  };
  await click('#records-submit');
  await page.waitForSelector('#records-status.error');
  assert.equal(library.state.roots.length, 2);
  await click('#records-cancel');
  await click('#appearance');
  await click('#appearance-dialog [data-accent=purple]');
  await page.waitForSelector('#appearance-retry');
  assert.equal(await page.locator('html').getAttribute('data-accent'), 'blue');
  library.save = save;
  await click('#appearance-retry');
  await page.waitForFunction(() => !document.querySelector('#appearance-error').textContent);
  assert.equal(library.state.preferences.accent, 'purple');
  assert.equal(library.state.roots.length, 2);
  await click('#appearance-dialog .close-dialog');
  for (const [name, folder] of [['notes', parent], ['design', child]]) {
    await preview(name);
    await click('#records-submit');
    await page.waitForSelector('#records-dialog', { state: 'hidden' });
    await check();
    await add(folder);
    await check();
  }
  await preview('notes');
  await click('#records-submit');
  await page.waitForSelector('#records-dialog', { state: 'hidden' });
  await click('#backup-open');
  await click('#history-open');
  await click('#records-submit');
  await click('#confirm-cancel');
  assert(library.state.documents[other]);
  await click('#records-submit');
  await click('#confirm-accept');
  await page.getByText('清理已结束', { exact: true }).waitFor();
  await click('#records-submit');
  await page.waitForSelector('#records-dialog', { state: 'hidden' });
  assert(!library.state.documents[other]);
  await check();
  await click('#backup-dialog .close-dialog');
  console.log('I1 / I2 browser checks passed');

  const moved = path.join(child, 'B.md');
  await fs.rename(file, moved);
  await fs.writeFile(file, '# New');
  await click('#scan-open');
  await click('#scan-run');
  await page.waitForFunction(() => !document.querySelector('#scan-run').disabled);
  assert.equal(library.files.get(id).path, moved);
  const fresh = [...library.files.values()].find(f => f.path === file).id;
  assert.equal(await get('moye_annotations:' + fresh), null);
  assert.equal(await get(ann), JSON.stringify(old[ann]));
  await page.reload();
  await page.waitForSelector('#article mark.annotation-highlight');
  assert.match(await page.textContent('#breadcrumb'), /B.md/);
  await click('#scan-open');
  await fs.writeFile(file + '.tmp', '# Replacement');
  await fs.rename(file + '.tmp', file);
  await click('#scan-run');
  await click('#pending-records button');
  await page.locator('#records-body .identity-sheet').filter({ hasText: 'Replacement' }).waitFor();
  assert.equal(await page.textContent('#records-submit'), '是同一篇');
  assert(await page.isHidden('#confirm-dialog'));
  await button('暂不关联');
  await click('#pending-records button');
  await button('是同一篇');
  assert(!library.files.has(fresh));
  await click('#confirm-accept');
  await page.waitForSelector('#records-dialog', { state: 'hidden' });
  assert.equal(library.files.get(fresh).path, file);
  await click('#scan-dialog .close-dialog');
  console.log('I3 browser checks passed');

  const undo = 'moye_restore_snapshot_v1', pending = 'moye_restore_pending_v1';
  await click('#backup-open');
  async function merge(n) {
    const data = { [ann]: [{ id: 'a' + n, quote: 'Note ' + n }], [gaps]: [{ id: 'g' + n, quote: 'Gap ' + n }] };
    await page.setInputFiles('#backup-file', {
      name: 'fixture' + n + '.json', mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ format: 'moye-learning', version: 1, data,
        counts: { annotations: 1, clozes: 1, favorites: 0, recent: 0 } }))
    });
    await button('核对差异');
    await button('继续');
    await button('备份并恢复');
    await click('#confirm-accept');
  }
  await merge(1);
  await page.getByText(/已完成恢复/).waitFor();
  const first = await get(undo), after = await get(ann);
  assert(JSON.parse(first).savedAt);
  await page.evaluate(key => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function(k, value) {
      if (k === key) { Storage.prototype.setItem = set; throw new DOMException('quota', 'QuotaExceededError'); }
      return set.call(this, k, value);
    };
  }, gaps);
  await merge(2);
  await page.getByText(/浏览器空间不足/).waitFor();
  assert.equal(await get(undo), first);
  assert.equal(await get(ann), after);
  await click('#restore-undo');
  await click('#confirm-accept');
  await page.getByText('已撤销恢复。').waitFor();
  assert.equal(await get(ann), JSON.stringify(old[ann]));
  await merge(1);
  await page.getByText(/已完成恢复/).waitFor();
  const committed = await get(undo);
  const otherPage = await context.newPage();
  await otherPage.goto(url);
  await otherPage.waitForSelector('#article h1');
  // Stop the writing tab at the first data write, after the journal is durable.
  const started = Promise.withResolvers();
  await otherPage.exposeFunction('firstWrite', () => started.resolve());
  const interrupted = otherPage.evaluate(async key => {
    const { commitRestore, exclusiveRestore } = await import('/restore.js');
    const before = new Map([[key, localStorage.getItem(key)]]);
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function(k, value) {
      set.call(this, k, value);
      if (k === key) {
        window.firstWrite();
        const until = performance.now() + 8000;
        while (performance.now() < until) { /* page closed by harness */ }
      }
    };
    await exclusiveRestore(() => commitRestore(localStorage, [{ key, after: '[]' }], before));
  }, ann).catch(() => {});
  await started.promise;
  await otherPage.close();
  await interrupted;
  assert(await get(pending));
  const reopened = await context.newPage();
  await reopened.goto(url);
  await reopened.waitForSelector('#article h1');
  assert.equal(await get(pending), null);
  assert.equal(await get(undo), committed);
  assert.equal(await get(ann), after);
  await click('#restore-undo');
  await reopened.evaluate(key => localStorage.setItem(key, JSON.stringify([{ id: 'again', quote: 'New edit' }])), ann);
  await click('#confirm-accept');
  await page.getByText(/阻止撤销/).waitFor();
  assert.equal(JSON.parse(await get(ann))[0].id, 'again');
  assert.equal(await get(undo), committed);
  assert.deepEqual(errors, []);
  console.log('I4 browser checks passed');
} finally {
  await browser.close();
  server.close();
  await fs.rm(tmp, { recursive: true, force: true });
}
