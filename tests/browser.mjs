// Run with a locally available Playwright installation. All writes stay in a temporary library.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { appendFile, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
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
  await click('#close-panel');
  await page.keyboard.press('Control+k');
  await page.fill('#command-query', 'Other');
  await page.keyboard.press('Enter');
  await page.getByRole('heading', { name: 'Second' }).waitFor();
  await page.locator('.doc-tab').first().click({ button: 'middle' });
  await page.waitForSelector('#doc-tabs', { state: 'hidden' });
  await click('#doc-menu');
  await click('#menu-tabs');
  await page.check('#restore-tabs');
  await page.getByRole('button', { name: '恢复误关标签' }).click();
  await page.waitForSelector('.table-box');
  await page.reload();
  await page.waitForSelector('.doc-tab.current');
  assert.equal(await page.locator('.doc-tab').count(), 2);
  await click('.annotation-highlight');
  await page.getByRole('button', { name: '编辑', exact: true }).click();
  await page.fill('#annotation-note', 'Uncommitted');
  await page.locator('.doc-tab.current').click({ button: 'middle' });
  assert.equal(await page.locator('.doc-tab').count(), 2);
  assert.equal(await page.inputValue('#annotation-note'), 'Uncommitted');
  await click('#annotation-cancel');
  await click('#close-panel');
  await page.locator('.doc-tab').first().click({ button: 'right' });
  await page.getByRole('button', { name: '关闭右侧标签' }).click();
  await page.waitForSelector('#doc-tabs', { state: 'hidden' });
  await click('#recent-docs');
  await page.fill('#saved-query', 'Other');
  assert.equal(await page.locator('.saved-row').count(), 1);
  await click('#quick-dialog .close-dialog');
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { value: {
      async write([item]) {
        window.copied = {};
        for (const type of item.types) {
          const blob = await item.getType(type);
          window.copied[type] = type === 'image/png' ? blob.size : await blob.text();
        }
      },
      async writeText(value) { window.copied = value; }
    } });
  });
  await click('.table-toggle');
  await click('.table-options button:nth-child(4)');
  await page.waitForFunction(() => window.copied?.['image/png'] > 100);
  await click('.table-toggle');
  await page.fill('.table-options input[aria-label^="行号"]', '2');
  await page.getByRole('button', { name: '复制此行' }).click();
  assert.equal(await page.evaluate(() => window.copied), 'item\t$x^2$');
  await click('.table-toggle');
  await page.getByRole('button', { name: '复制此列' }).click();
  assert.equal(await page.evaluate(() => window.copied), 'Name\nitem');
  await click('.table-default');
  await page.waitForFunction(() => window.copied?.['text/html']?.includes('<table'));
  assert.match(await page.evaluate(() => window.copied['text/plain']), /item\t\$x\^2\$/);
  await click('#find-button');
  await page.fill('#find-query', 'Search across words');
  await page.waitForFunction(() => document.querySelector('#find-count').textContent === '1 / 1');
  await page.fill('#find-query', 'Long text');
  await page.waitForFunction(() => document.querySelector('#find-count').textContent === '1 / 80');
  await click('#find-next');
  await appendFile(path.join(folder, 'Main.md'), '\n\nUpdated ending\n\n```mermaid\ngraph LR\n A-->B\n```');
  await page.waitForSelector('.diagram-canvas svg', { timeout: 9000 });
  await page.waitForFunction(() => document.querySelector('#find-count').textContent === '2 / 80');
  await click('#find-close');
  await click('#focus-mode');
  await page.keyboard.press('Escape');
  await click('#folder-toggle-all');
  await click('#folder-toggle-all');
  await click('#toolbar-star');
  await page.waitForSelector('#toolbar-star[aria-pressed=true]');
  await click('#saved-docs');
  await click('.saved-star');
  await click('#quick-dialog .toast-action');
  await page.waitForSelector('.saved-star');
  await click('#quick-dialog .close-dialog');
  await click('#appearance');
  await click('[data-mode=dark]');
  await click('#appearance-dialog .close-dialog');
  await page.setViewportSize({ width: 390, height: 820 });
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.setViewportSize({ width: 1350, height: 800 });
  await rm(path.join(folder, 'Other.md'));
  await page.waitForFunction(() => !document.querySelector('.file-item[title$="Other.md"]'), null, { timeout: 18000 });
  await click('#doc-menu');
  await click('#menu-tabs');
  await page.getByRole('button', { name: '恢复误关标签' }).click();
  assert.equal(await page.innerText('#article h1'), 'Test');
  assert.deepEqual(errors, []);
  console.log('Browser checks passed');
} finally {
  await browser.close();
  server.close();
  await rm(tmp, { recursive: true, force: true });
}
