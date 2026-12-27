// Isolated Chromium checks, using the same environment as workspace.mjs.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createReader } from '../server.js';

const { chromium } = createRequire(import.meta.url)(process.env.READER_PLAYWRIGHT || 'playwright-core');
const browser = await chromium.launch({ executablePath: process.env.READER_CHROMIUM });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
context.setDefaultTimeout(6500);
const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'reader-navigation-'));
const dataDir = path.join(folder, 'state');
let { server, library } = await createReader({ dataDir });
const listen = port => new Promise(resolve => server.listen(port, '127.0.0.1', resolve));
const stop = () => new Promise(resolve => server.close(resolve));
const errors = [];
context.on('page', page => page.on('pageerror', e => errors.push(e.message)));
try {
  for (const name of ['Alpha', 'Beta', 'Gamma']) {
    await fs.writeFile(path.join(folder, name + '.md'), '# ' + name + '\n\n[章节](#second)\n\n' +
      '正文段落。\n\n'.repeat(50) + '## Second\n\n' + '更多内容。\n\n'.repeat(50));
  }
  await library.addRoot(folder);
  await library.preferences({ mode: 'light', accent: 'blue', fontSize: 16,
    layout: { font: 'sans', height: 1.65, gap: 12, widthMode: 'auto', width: 1480 } });
  await listen(0);
  const port = server.address().port;
  const origin = 'http://127.0.0.1:' + port;
  const id = [...library.files.values()].find(f => f.relativePath === 'Alpha.md').id;
  const open = async (url = origin + '/?doc=' + id) => {
    const page = await context.newPage();
    await page.goto(url);
    await page.waitForSelector('#article h1');
    return page;
  };
  let a = await open();
  const b = await open();
  const click = selector => a.locator(selector).click();
  const size = '#type-ranges [name=size]';
  const saved = page => page.waitForResponse(r => r.url().endsWith('/api/preferences'));
  const apply = async () => {
    await click('#type-apply');
    await a.waitForSelector('#type-pane', { state: 'hidden' });
  };
  const appearance = async selector => {
    await Promise.all([saved(b), b.click(selector)]);
  };
  await click('#type-button');
  await click('#presets button:nth-child(2)');
  await click('[data-width=fill]');
  await b.click('#appearance');
  const gate = Promise.withResolvers(), entered = Promise.withResolvers();
  await a.route('**/api/preferences', async route => {
    entered.resolve();
    await gate.promise;
    await route.continue();
  }, { times: 1 });
  await click('#type-apply');
  await entered.promise;
  await appearance('[data-accent=purple]');
  gate.resolve();
  await a.waitForSelector('#type-pane', { state: 'hidden' });
  await appearance('#mode-choices [data-mode=dark]');
  const expected = { mode: 'dark', accent: 'purple', fontSize: 20,
    layout: { font: 'song', height: 2.1, gap: 24, width: 1480, widthMode: 'fill' } };
  assert.deepEqual(library.state.preferences, expected);
  await a.reload();
  await a.waitForSelector('#article h1');
  assert.equal(await a.inputValue('#font-size'), '20');
  assert.equal(await a.getAttribute('#document-view', 'data-width-mode'), 'fill');
  await click('#type-button');
  await a.locator(size).press('Home');
  await Promise.all([saved(b), b.locator('#font-size').press('End')]);
  await a.waitForSelector('#size-adopt');
  assert.equal(await a.inputValue(size), '16');
  assert(await a.isDisabled('#type-apply'));
  await click('#size-adopt');
  assert.equal(await a.inputValue(size), '24');
  await a.locator(size).press('Home');
  await Promise.all([saved(b), b.locator('#font-size').press('ArrowLeft')]);
  await a.waitForSelector('#size-keep');
  await click('#size-keep');
  assert.equal(library.state.preferences.fontSize, 23);
  await a.route('**/api/preferences', route => route.abort(), { times: 1 });
  await click('#type-apply');
  await a.waitForSelector('#type-hint.type-error');
  await appearance('.swatches [data-accent=rose]');
  await apply();
  expected.fontSize = 16;
  expected.accent = 'rose';
  await b.waitForFunction(() => document.querySelector('#font-size').value === '16');
  await a.close();
  await b.close();
  await stop();
  ({ server, library } = await createReader({ dataDir }));
  await listen(port);
  assert.deepEqual(library.state.preferences, expected);
  a = await open();
  assert.equal(await a.getAttribute('html', 'data-accent'), 'rose');
  assert.equal(await a.getAttribute('html', 'data-mode'), 'dark');
  assert.equal(await a.inputValue('#font-size'), '16');
  console.log('I14 interleaved writes, both conflict choices, retry, refresh and restart passed');

  const article = name => a.waitForSelector('#article h1:text-is("' + name + '")');
  const file = async name => { await click('.file-item:has-text("' + name + '")'); await article(name); };
  const draft = async () => {
    await click('#type-button');
    await click('#presets button:nth-child(2)');
    await a.locator('#reading-pane').evaluate(el => el.scrollTop = 720);
  };
  const snapshot = () => a.evaluate(() => ({
    url: location.href, state: history.state, length: history.length,
    top: document.querySelector('#reading-pane').scrollTop,
    article: document.querySelector('#article h1').textContent,
    editing: !document.querySelector('#type-pane').hidden,
    ranges: [...document.querySelectorAll('#type-ranges input')].map(el => el.value),
    tabs: [...document.querySelectorAll('.doc-tab')].map(el => [el.textContent, el.className]),
    stored: localStorage.getItem('moye_session_tabs')
  }));
  const traverse = n => a.evaluate(n => history.go(n), n);
  let loads = 0;
  a.on('request', r => { if (r.url().includes('/api/document?')) loads++; });
  await file('Beta');
  await draft();
  const before = await snapshot();
  await traverse(-1);
  await a.waitForSelector('#confirm-dialog[open]');
  await a.evaluate(() => new Promise(resolve => {
    window.addEventListener('popstate', () => window.addEventListener('popstate', () => resolve(), { once: true }), { once: true });
    history.back();
  }));
  await click('#confirm-cancel');
  assert.deepEqual(await snapshot(), before);
  const count = loads;
  await traverse(-1);
  await click('#confirm-accept');
  await article('Alpha');
  assert.equal(loads, count + 1);
  await draft();
  const forward = await snapshot();
  await traverse(1);
  await click('#confirm-cancel');
  assert.deepEqual(await snapshot(), forward);
  await traverse(1);
  await click('#confirm-accept');
  await article('Beta');
  await traverse(-1);
  await article('Alpha');
  await traverse(1);
  await article('Beta');
  const slowProgress = Promise.withResolvers();
  const writing = Promise.withResolvers();
  await a.route('**/api/progress', async route => {
    writing.resolve();
    await slowProgress.promise;
    await route.continue();
  }, { times: 1 });
  const previousUrl = a.url();
  await traverse(-1);
  await writing.promise;
  await traverse(1);
  await a.waitForURL(previousUrl);
  const persisted = a.waitForResponse(r => r.url().endsWith('/api/progress'));
  slowProgress.resolve();
  await persisted;
  await draft();
  assert.equal((await snapshot()).article, 'Beta');
  await click('#article a');
  await a.waitForFunction(() => location.hash);
  await traverse(-1);
  await a.waitForFunction(() => !location.hash);
  assert.equal(await a.inputValue(size), '20');
  assert(await a.isVisible('#type-pane'));
  const pending = Promise.withResolvers();
  await a.route('**/api/preferences', async route => { await pending.promise; await route.continue(); }, { times: 1 });
  await click('#type-apply');
  await traverse(-1);
  await a.waitForFunction(() => document.querySelector('#toast').textContent.includes('正在保存'));
  await a.waitForURL(before.url);
  await article('Beta');
  pending.resolve();
  await a.waitForSelector('#type-pane', { state: 'hidden' });
  console.log('I15 back/forward, cancellation, single navigation, anchor and saving passed');

  const tab = name => a.locator('.doc-tab').filter({ hasText: name });
  const menu = name => tab(name).click({ button: 'right' });
  const action = text => a.locator('#tab-actions').getByText(text, { exact: true }).click();
  await menu('Alpha');
  await a.check('#restore-tabs');
  await action('固定标签');
  await file('Gamma');
  await click('#type-button');
  await click('#presets button:last-child');
  const original = await snapshot();
  const batch = async () => { await menu('Alpha'); await action('关闭右侧标签'); };
  for (const close of [() => click('.doc-tab.current button:last-child'),
    () => tab('Gamma').click({ button: 'middle' }), batch]) {
    await close();
    await click('#confirm-cancel');
    assert.deepEqual(await snapshot(), original);
  }
  await fs.writeFile(path.join(folder, 'Delta.md'), '# Delta');
  await click('#scan-open');
  await click('#scan-run');
  await a.waitForSelector('.file-item:has-text("Delta")');
  await click('#scan-dialog .close-dialog');
  assert.deepEqual(await snapshot(), original);
  await menu('Gamma');
  assert(await a.getByText('恢复误关标签', { exact: true }).isDisabled());
  await click('#tab-dialog .close-dialog');
  await tab('Beta').click();
  await click('#confirm-cancel');
  assert.deepEqual(await snapshot(), original);
  const leaving = a.waitForEvent('dialog');
  const reloading = a.reload();
  const warning = await leaving;
  assert.equal(warning.type(), 'beforeunload');
  await warning.accept();
  await reloading;
  await article('Gamma');
  assert.deepEqual((await snapshot()).tabs, original.tabs);
  assert.equal(await a.inputValue('#font-size'), '20');
  await click('#type-button');
  await click('#presets button:last-child');
  const previousLoads = loads;
  await batch();
  await click('#confirm-accept');
  await article('Alpha');
  assert.equal(loads, previousLoads + 1);
  await click('#toast .toast-action');
  await article('Gamma');
  assert.deepEqual((await snapshot()).tabs, original.tabs);
  for (const close of [() => click('.doc-tab.current button:last-child'),
    () => tab('Gamma').click({ button: 'middle' })]) {
    await click('#type-button');
    await click('#presets button:last-child');
    const prior = loads;
    await close();
    await click('#confirm-accept');
    await article('Beta');
    assert.equal(loads, prior + 1);
    await menu('Alpha');
    await action('恢复误关标签');
    await article('Gamma');
    assert.deepEqual((await snapshot()).tabs, original.tabs);
  }
  await a.close();
  a = await open(origin);
  await article('Gamma');
  assert.deepEqual((await snapshot()).tabs, original.tabs);
  assert.equal(await a.inputValue('#font-size'), '20');
  assert.deepEqual(errors, []);
  console.log('I16 close button, middle click, batch, rescan, pin, switch, undo and restart passed');
} finally {
  await browser.close();
  await stop();
  await fs.rm(folder, { recursive: true, force: true });
}
