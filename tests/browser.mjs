// Run with a locally available Playwright installation. All writes stay in a temporary library.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createReader } from '../server.js';

const { chromium } = createRequire(import.meta.url)(process.env.READER_PLAYWRIGHT || 'playwright-core');
const browser = await chromium.launch({ executablePath: process.env.READER_CHROMIUM });
const tmp = await mkdtemp(path.join(tmpdir(), 'reader-test-'));
const { server, library } = await createReader({ dataDir: tmp });
try {
  const folder = path.join(tmp, 'notes');
  await mkdir(folder);
  const source = '# Test\n\nUpdated paragraph\n\nNew answer\n\nSearch **across** words.\n\n| Name | Math |\n| --- | --- |\n| item | $x^2$ |\n\n' + 'Long text.\n\n'.repeat(80);
  await writeFile(path.join(folder, 'Main.md'), source);
  await writeFile(path.join(folder, 'Other.md'), '# Second');
  await library.addRoot(folder);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  const id = library.snapshot().files.find(file => file.name === 'Main.md').id;
  const context = await browser.newContext({ viewport: { width: 1350, height: 800 } });
  context.setDefaultTimeout(3500);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const click = selector => page.locator(selector).first().click();
  const stored = key => page.evaluate(k => localStorage.getItem(k), key);
  const ann = 'moye_annotations:' + id, gaps = 'moye_clozes:' + id;
  const data = {
    [ann]: JSON.stringify({ version: 8, annotations: [{ id: 'a', quote: 'Old', note: 'retain', color: 'red', other: 7 }] }),
    [gaps]: JSON.stringify([{ id: 'g', quote: 'Gone', grade: 'remembered', hint: 'retain' }])
  };
  await page.goto(base);
  await page.evaluate(seed => Object.assign(localStorage, seed), data);
  await page.goto(base + '/?doc=' + id);
  await page.waitForSelector('#article h1');
  async function repair(panel, text, accept) {
    if (!await page.isVisible('#' + panel + '-list')) await click('#' + panel + '-button');
    await page.getByRole('button', { name: '重新关联原文' }).click();
    await page.getByText(text, { exact: true }).first().evaluate(el => {
      const range = new Range();
      range.selectNodeContents(el);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
    });
    await click('#repair-preview');
    assert((await page.innerText('#confirm-message')).includes(text));
    await click(accept ? '#confirm-accept' : '#confirm-cancel');
    if (!accept) await click('#repair-cancel');
  }
  await repair('annotation', 'Updated paragraph', false);
  assert.equal(await stored(ann), data[ann]);
  await repair('annotation', 'Updated paragraph', true);
  await page.waitForSelector('.annotation-highlight');
  const changed = JSON.parse(await stored(ann));
  assert.equal(changed.version, 8);
  assert.equal(changed.annotations[0].other, 7);
  assert.equal(changed.annotations[0].quote, 'Updated paragraph');
  await repair('cloze', 'New answer', true);
  await page.waitForSelector('.cloze-answer');
  assert.equal(JSON.parse(await stored(gaps))[0].grade, 'remembered');
  await click('#backup-open');
  const download = page.waitForEvent('download');
  await click('#backup-json');
  const file = await (await download).path();
  const exported = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(exported.counts.annotations, 1);
  await page.setInputFiles('#backup-file', file);
  await page.getByText('仅预览，未导入。', { exact: false }).waitFor();
  assert.deepEqual(JSON.parse(await stored(ann)), changed);
  await click('#backup-dialog .close-dialog');
  assert.deepEqual(errors, []);
  console.log('Browser checks passed');
} finally {
  await browser.close();
  server.close();
  await rm(tmp, { recursive: true, force: true });
}
