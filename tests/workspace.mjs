// Run with a locally available Playwright installation. All writes stay in a temporary library.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createReader } from '../server.js';

const { chromium } = createRequire(import.meta.url)(process.env.READER_PLAYWRIGHT || 'playwright-core');
const browser = await chromium.launch({ executablePath: process.env.READER_CHROMIUM });
const tmp = await mkdtemp(path.join(tmpdir(), 'reader-workspace-'));
const { server, library } = await createReader({ dataDir: tmp });
try {
  const folder = path.join(tmp, 'notes');
  await mkdir(folder);
  const source = path.join(folder, 'Main.md');
  await writeFile(source, '# A\n\nFirst target\n\nSecond target\n\nEnd');
  await mkdir(path.join(folder, 'more'));
  await writeFile(path.join(folder, 'more', 'other.md'), '# Other');
  await library.addRoot(folder);
  await library.preferences({ fontSize: 21, mode: 'dark', accent: 'rose' });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { id } = library.snapshot().files.find(f => f.name === 'Main.md');
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(6000);
  const click = selector => page.locator(selector).first().click();
  const button = name => page.getByRole('button', { name, exact: true }).first().click();
  const stored = key => page.evaluate(k => localStorage.getItem(k), key);
  const open = async () => {
    await page.goto('http://127.0.0.1:' + server.address().port + '/?doc=' + id);
    await page.waitForSelector('#article h1');
  };
  await open();
  const size = () => page.locator('#article').evaluate(el => getComputedStyle(el).fontSize);
  assert.equal(await size(), '21px');
  await click('#type-button');
  await button('舒展');
  assert.equal(await size(), '20px');
  await click('#close-panel');
  assert.equal(await size(), '21px');
  await click('#type-button');
  await click('#type-reset');
  const saved = page.waitForResponse(r => r.url().endsWith('/api/preferences'));
  await click('#type-apply');
  assert((await saved).ok());
  await open();
  assert.equal(await size(), '18px');
  assert.equal(library.state.preferences.accent, 'rose');

  const widths = () => page.evaluate(() => ['reading-pane', 'document-view'].map(id => document.getElementById(id).clientWidth));
  await page.setViewportSize({ width: 3840, height: 1080 });
  assert((await widths())[1] > 2700);
  await click('#type-button');
  await button('固定上限');
  await page.locator('#type-ranges [name=width]').press('End');
  assert.equal(await page.inputValue('#type-ranges [name=width]'), '3840');
  await button('铺满');
  await button('舒展');
  const applied = page.waitForResponse(r => r.url().endsWith('/api/preferences'));
  await click('#type-apply');
  assert((await applied).ok());
  await open();
  assert.equal(library.state.preferences.layout.widthMode, 'fill');
  for (const width of [3840, 3440, 2560, 1920, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const [pane, doc] = await widths();
    assert.equal(doc, pane);
  }
  await page.setViewportSize({ width: 1440, height: 900 });

  const key = 'moye_bookmarks:' + id;
  await click('#bookmark-button');
  for (const i of [2, 3]) {
    await click('#bookmark-pins button:nth-child(' + i + ')');
    await page.fill('#bookmark-name', 'Anchor ' + i);
    await click('#bookmark-form .primary');
  }
  const original = await stored(key);
  assert.equal(JSON.parse(original).length, 2);
  await click('.bookmark-card button:last-child');
  await click('#toast .toast-action');
  assert.equal(JSON.parse(await stored(key)).length, 2);
  const restoredBookmarks = await stored(key);
  // One matching neighbor remains after insertion, so direct recovery is safe.
  await writeFile(source, '# A\n\nInserted\n\nFirst target\n\nSecond target\n\nEnd');
  await open();
  await click('#bookmark-button');
  await page.getByText('已按原文找回').first().waitFor();
  assert.equal(await page.getByText('已按原文找回').count(), 2);
  await writeFile(source, '# A\n\nInserted\n\nFirst target\n\nChanged paragraph\n\nEnd');
  await open();
  await click('#bookmark-button');
  // I10: First target now has two different neighbors in the same section.
  assert.equal(await page.getByText('已按原文找回').count(), 0);
  const card = name => page.locator('.bookmark-card').filter({ hasText: name });
  await card('Anchor 2').getByText('重新定位').click();
  await page.getByText(/同一章只剩/).waitFor();
  await button('取消定位');
  assert.equal(await stored(key), restoredBookmarks);
  await card('Anchor 3').getByText('重新定位').click();
  await click('#bookmark-pins button:nth-child(4)');
  await click('#confirm-accept');
  await page.waitForFunction(k => JSON.parse(localStorage.getItem(k)).some(row => row.quote === 'Changed paragraph'), key);
  await click('#scan-open');
  await page.selectOption('#scan-range', { index: 2 });
  await click('#scan-run');
  await page.getByText(/优先范围收录 1 篇/).waitFor();
  await click('#scan-dialog .close-dialog');

  const ann = 'moye_annotations:' + id, gaps = 'moye_clozes:' + id;
  const old = { version: 7, extra: 42, annotations: [{ id: 'a', quote: 'First target', note: 'Keep' }] };
  await page.evaluate(([k,v]) => localStorage.setItem(k, JSON.stringify(v)), [ann,old]);
  const data = {
    [ann]: [{ id: 'a', quote: 'First target', note: 'Replace' }, { id: 'b', quote: 'Inserted' }],
    [gaps]: [{ id: 'c', quote: 'End' }],
    moye_favorites: [id, 'missing'],
    moye_recent: [id]
  };
  const upload = () => page.setInputFiles('#backup-file', {
    name: 'fixture.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ format: 'moye-learning', version: 1, data,
      counts: { annotations: 2, clozes: 1, favorites: 2, recent: 1 } }))
  });
  await click('#backup-open');
  await upload();
  await button('核对差异');
  const conflict = page.locator('#restore-flow input');
  assert(!await conflict.isChecked());
  await conflict.check();
  await button('继续');
  await button('备份并恢复');
  assert.equal(await stored(ann), JSON.stringify(old));
  await click('#confirm-accept');
  await page.getByText(/已完成恢复/).waitFor();
  const merged = JSON.parse(await stored(ann));
  assert.equal(merged.extra, 42);
  assert.deepEqual(merged.annotations, data[ann]);
  assert.deepEqual(JSON.parse(await stored(gaps)), data[gaps]);
  assert.deepEqual(JSON.parse(await stored('moye_favorites')), [id]);
  assert.equal(await stored('moye_restore_snapshot_v1') !== null, true);
  await click('#restore-undo');
  await click('#confirm-accept');
  await page.getByText('已撤销恢复。').waitFor();
  assert.equal(await stored(ann), JSON.stringify(old));
  assert.equal(await stored(gaps), null);
  await click('#backup-dialog .close-dialog');
  for (const width of [1024, 701, 390, 320]) {
    await page.setViewportSize({ width, height: 760 });
    assert(await page.locator('.toolbar').evaluate(el => el.scrollWidth <= el.clientWidth));
    await click('#type-button');
    await page.waitForSelector('#type-pane');
    await click('#close-panel');
  }
  assert.deepEqual(errors, []);
  console.log('Workspace checks passed');
} finally {
  await browser.close();
  server.close();
  await rm(tmp, { recursive: true, force: true });
}
