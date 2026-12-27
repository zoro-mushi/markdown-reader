// Isolated Chromium checks. Use READER_PLAYWRIGHT and READER_CHROMIUM as in tests/workspace.mjs.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createReader } from '../server.js';

const { chromium } = createRequire(import.meta.url)(process.env.READER_PLAYWRIGHT || 'playwright-core');
const browser = await chromium.launch({ executablePath: process.env.READER_CHROMIUM });
const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'reader-refresh-'));
const { server, library } = await createReader({ dataDir: path.join(folder, 'state') });
try {
  const file = path.join(folder, 'Notes.md');
  const source = Array.from({ length: 90 }, (_, i) => 'Reading paragraph ' + i).join('\n\n');
  await fs.writeFile(file, source);
  await fs.writeFile(path.join(folder, 'Other.md'), '# Other');
  await library.addRoot(folder);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const id = [...library.files.values()].find(f => f.path === file).id;
  const url = 'http://127.0.0.1:' + server.address().port + '/?doc=' + id;
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.setDefaultTimeout(10000);
  const click = selector => page.locator(selector).click();
  const wait = selector => page.waitForSelector(selector);
  const target = page.getByText('Reading paragraph 45', { exact: true });
  const height = async () => (await target.boundingBox()).y;
  const notice = page.locator('#source-retry');
  const update = async version => {
    await fs.writeFile(file, '# Version ' + version + '\n\n' + source);
    await library.scan();
  };
  const edit = async () => {
    await target.waitFor();
    await click('#type-button');
    await page.getByRole('button', { name: '紧凑', exact: true }).click();
    await page.getByRole('button', { name: '固定上限', exact: true }).click();
    await target.evaluate(el => el.scrollIntoView({ block: 'start' }));
    return height();
  };
  const check = async y => {
    assert(await page.isVisible('#type-pane'));
    assert.equal(await page.locator('#type-ranges [name=size]').inputValue(), '16');
    assert.equal(await page.getAttribute('#document-view', 'data-width-mode'), 'fixed');
    assert(Math.abs(await height() - y) < 3, 'moved from ' + y + ' to ' + await height());
  };
  const route = '**/api/document?*';
  const fail = times => page.route(route, r => r.abort(), { times });
  await page.goto(url);
  let y = await edit();
  await fail(1);
  await update(1);
  await notice.waitFor();
  assert.match(await notice.textContent(), /上次成功读取/);
  await check(y);
  assert.equal(await page.locator('#article h1').count(), 0);
  await page.getByText('Version 1', { exact: true }).first().waitFor();
  await notice.waitFor({ state: 'hidden' });
  await check(y);
  await click('#type-cancel');
  assert(await page.isHidden('#type-pane'));
  console.log('I11 transient failure, automatic recovery and cancel passed');

  y = await edit();
  await fail(2);
  await update(2);
  await notice.filter({ hasText: '失败 2 次' }).waitFor();
  await check(y);
  assert.equal(await page.textContent('#article h1'), 'Version 1');
  await click('#source-retry button');
  await notice.waitFor({ state: 'hidden' });
  assert.equal(await page.textContent('#article h1'), 'Version 2');
  await check(y);
  await click('#type-apply');
  await page.waitForSelector('#type-pane', { state: 'hidden' });
  assert.equal(library.state.preferences.fontSize, 16);
  console.log('I11 repeated failures, manual retry and apply passed');

  y = await edit();
  await fail(2);
  await update(3);
  await notice.filter({ hasText: '失败 2 次' }).waitFor();
  await check(y);
  assert.equal(await page.textContent('#article h1'), 'Version 2');
  await notice.waitFor({ state: 'hidden' });
  await check(y);
  assert.equal(await page.textContent('#article h1'), 'Version 3');
  await click('#type-cancel');
  console.log('I11 repeated failures and automatic recovery passed');

  for (const mode of ['switch', 'remove']) {
    await click('#type-button');
    await page.getByRole('button', { name: '舒展', exact: true }).click();
    const gate = Promise.withResolvers(), ready = Promise.withResolvers(), done = Promise.withResolvers();
    await page.route(route, async r => {
      const response = await r.fetch();
      ready.resolve();
      await gate.promise;
      await r.fulfill({ response });
      done.resolve();
    }, { times: 1 });
    await update(mode);
    await Promise.race([ready.promise, new Promise((_, reject) => setTimeout(() => reject(Error('missing refresh')), 7000).unref())]);
    if (mode === 'switch') {
      await click('.file-item:has-text("Other")');
      await click('#confirm-cancel');
      assert(await page.isVisible('#type-pane'));
      await click('.file-item:has-text("Other")');
      await click('#confirm-accept');
      await wait('#article h1:has-text("Other")');
    } else {
      const row = page.locator('.folder-row').first();
      await row.hover();
      await row.locator('.folder-remove-btn').click();
      await wait('#records-submit');
      assert.match(await page.textContent('#records-body'), /放弃尚未应用的试排/);
      await click('#records-submit');
      await wait('#empty-state');
    }
    gate.resolve();
    await done.promise;
    await page.waitForTimeout(250);
    assert(await notice.isHidden());
    assert(await page.isHidden('#type-pane'));
    if (mode === 'switch') {
      assert.equal(await page.textContent('#article h1'), 'Other');
      await click('.file-item:has-text("Notes")');
      await wait('#article h1:has-text("Version switch")');
    } else assert(await page.isVisible('#empty-state'));
    console.log('I11 ignored late response after', mode);
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  server.close();
  await fs.rm(folder, { recursive: true, force: true });
}
