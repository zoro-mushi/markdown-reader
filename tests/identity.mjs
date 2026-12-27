// Run with the same READER_PLAYWRIGHT and READER_CHROMIUM as tests/workspace.mjs.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createReader } from '../server.js';

const { chromium } = createRequire(import.meta.url)(process.env.READER_PLAYWRIGHT || 'playwright-core');
const browser = await chromium.launch({ executablePath: process.env.READER_CHROMIUM });
const tmp = await fs.mkdtemp(path.join(tmpdir(), 'reader-identity-'));
let { server, library } = await createReader({ dataDir: tmp });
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
  const url = 'http://127.0.0.1:' + server.address().port + '/?doc=' + other;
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
  const peer = await context.newPage();
  const write = (key, value) => peer.evaluate(([k, v]) => localStorage.setItem(k, JSON.stringify(v)), [key, value]);
  const progress = (id, ratio) => library.progress({ id, ratio, quote: 'First paragraph', anchor: '', offset: 0 });
  await fs.rename(file, file + '.bak');
  await fs.writeFile(file, '# Design\n\nReplacement body');
  await library.scan();
  const b = library.scanInfo.pending[0].candidates[0].id;
  const notes = 'moye_annotations:' + b;
  await page.goto(url);
  await peer.goto(url);
  await page.waitForSelector('#article h1');
  await click('#scan-open');
  const review = async () => {
    await click('#pending-records button');
    await page.waitForSelector('.identity-pair');
  };
  const next = async () => {
    await button('是同一篇');
    await page.getByText('保持独立', { exact: true }).first().waitFor();
    assert(await page.locator('#records-dialog input').first().isChecked());
  };
  const link = async () => {
    await page.getByText('改用原记录', { exact: true }).first().click();
    await click('#records-submit');
  };
  const close = () => page.waitForSelector('#records-dialog', { state: 'hidden' });
  await review();
  assert.match(await page.textContent('#records-body'), /没有可用的旧记录摘录/);
  await button('暂不关联');
  await progress(id, .82);
  for (const [k, v] of Object.entries(old)) await write(k, v);
  await write(notes, [{ id: 'b', quote: 'Replacement body' }]);
  await review();
  assert.match(await page.textContent('#records-body'), /82%.*标注 1.*挖空 1.*书签 1.*已收藏.*First paragraph.*无阅读进度.*标注 1.*Replacement body/s);
  await next(); // learning records only
  await click('#records-cancel');
  assert(library.files.has(b));
  await write(notes, []);
  await progress(b, .29);
  await review();
  assert.match(await page.textContent('#records-body'), /29%.*本浏览器无学习记录/);
  await next(); // progress only
  await link();
  await write(notes, [{ id: 'new', quote: 'added in second window' }]);
  await click('#confirm-accept');
  await page.getByText(/本浏览器记录已变化/).waitFor();
  assert(library.files.has(b));
  await click('#records-cancel');
  await write(notes, { bad: true });
  await click('#pending-records button');
  await page.locator('#records-status.error').waitFor();
  assert.match(await page.textContent('#records-status'), /无法读取/);
  const later = [{ id: 'new', quote: 'added in second window' }];
  await write(notes, later);
  await click('#records-submit');
  await page.waitForSelector('.identity-pair');
  await page.setViewportSize({ width: 375, height: 800 });
  assert(await page.locator('#records-dialog').evaluate(d => d.scrollWidth <= d.clientWidth));
  await page.setViewportSize({ width: 1440, height: 900 });
  await next();
  await link();
  const save = library.save;
  library.save = async () => { throw new Error('disk full'); };
  await click('#confirm-accept');
  await page.locator('#records-status.error').waitFor();
  library.save = save;
  assert(library.files.has(b));
  await click('#records-submit');
  await click('#confirm-accept');
  await close();
  assert(library.files.has(id));
  await write(ann, [...old[ann], { id: 'later', quote: 'later edit' }]);
  for (const active of [b, id]) {
    await review();
    await click('#records-submit');
    await click('#confirm-accept');
    await close();
    assert(library.files.has(active));
  }
  const restored = path.join(child, 'original.md');
  await fs.rename(file + '.bak', restored);
  await click('#scan-run');
  await page.getByRole('button', { name: '核对两篇文档' }).waitFor();
  const port = server.address().port;
  await peer.close();
  await page.goto('about:blank');
  await new Promise(resolve => server.close(resolve));
  ({ server, library } = await createReader({ dataDir: tmp }));
  await new Promise(resolve => server.listen(port, '127.0.0.1', resolve));
  await page.goto(url);
  await click('#scan-open');
  await button('核对两篇文档');
  await page.getByText('放回原稿').waitFor();
  await click('#records-submit');
  await click('#confirm-accept');
  await close();
  assert.equal(library.files.get(id).path, restored);
  assert.equal(library.files.get(b).path, file);
  assert.equal(library.state.progress[id].ratio, .82);
  assert.equal(library.state.progress[b].ratio, .29);
  assert.deepEqual(JSON.parse(await get(notes)), later);
  assert.equal(JSON.parse(await get(ann))[1].quote, 'later edit');
  for (const key of [gaps, marks, 'moye_favorites']) assert.deepEqual(JSON.parse(await get(key)), old[key]);
  // A replacement of the open document must not write its scroll position
  // to the previous document, including when switching to a short file.
  await page.goto(url.replace(other, b));
  await page.getByText('Replacement body', { exact: true }).first().waitFor();
  await progress(b, .82);
  await fs.writeFile(file + '.tmp', '# Design\n\nIndependent file');
  await fs.rename(file + '.tmp', file);
  await page.locator('#article').getByText('Independent file').waitFor();
  const independent = [...library.files.values()].find(f => f.path === file).id;
  assert.notEqual(independent, b);
  assert.equal(library.state.progress[b].ratio, .82);
  await click('#scan-open');
  await button('确认关联');
  await button('按新文档保留');
  await close();
  assert.equal(library.scanInfo.pending.length, 0);
  await page.reload();
  await click('#scan-open');
  await page.locator('#pending-records .record-row').filter({ hasText: file }).getByRole('button').click();
  await click('#records-submit');
  await click('#confirm-accept');
  await close();
  await page.waitForURL('**/?doc=' + b);
  await page.locator('#article').getByText('Independent file').waitFor();
  assert.equal(library.state.progress[b].ratio, .82);
  assert.deepEqual(errors, []);
  console.log('I7 / I8 browser checks passed');
} finally {
  await browser.close();
  server.close();
  await fs.rm(tmp, { recursive: true, force: true });
}
