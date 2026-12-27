// Isolated retry checks for interrupted history cleanup.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createReader } from '../server.js';

const { chromium } = createRequire(import.meta.url)(process.env.READER_PLAYWRIGHT || 'playwright-core');
const browser = await chromium.launch({ executablePath: process.env.READER_CHROMIUM });
const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'reader-cleanup-'));
const { server, library } = await createReader({ dataDir: folder });
try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + server.address().port;
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.setDefaultTimeout(5000);
  const click = sel => page.locator(sel).click();
  const submit = () => click('#records-submit');
  const open = async () => {
    await page.goto(url);
    await click('#backup-open');
    await click('#history-open');
  };
  const title = name => page.locator('#records-title').filter({ hasText: name }).waitFor();
  const get = key => page.evaluate(k => localStorage.getItem(k), key);
  const jobKey = 'moye_history_cleanup_v1';
  for (const mode of ['offline', 'lost', 'partial', 'closed', 'skipped', 'changed']) {
    const root = path.join(folder, mode);
    await fs.mkdir(root);
    const child = path.join(root, 'child');
    await fs.mkdir(child);
    await fs.writeFile(path.join(child, 'a.md'), '# A');
    await fs.writeFile(path.join(root, 'b.md'), '# B');
    await library.addRoot(root);
    const a = [...library.files.values()].find(f => f.name === 'a.md').id;
    const b = [...library.files.keys()].find(id => id !== a);
    await library.removeRoot(library.state.roots[0].id);
    await open();
    const first = 'moye_annotations:' + a, second = 'moye_annotations:' + b;
    await page.evaluate(({ first, second, a, b, mode }) => {
      for (const k of [first, second, 'moye_annotations:other']) localStorage.setItem(k, 'old');
      localStorage.setItem('moye_favorites', JSON.stringify([a, b, 'other']));
      if (mode === 'partial') {
        const remove = Storage.prototype.removeItem;
        Storage.prototype.removeItem = function(key) {
          if (key === second) throw new Error('denied');
          return remove.call(this, key);
        };
      }
    }, { first, second, a, b, mode });
    const entered = Promise.withResolvers(), release = Promise.withResolvers();
    if (['offline', 'lost', 'closed', 'skipped'].includes(mode)) {
      await page.route('**/api/history/clear', async route => {
        if (mode !== 'offline') await route.fetch();
        entered.resolve();
        if (mode === 'closed') await release.promise;
        await route.abort().catch(() => {});
      }, { times: 1 });
    }
    await submit();
    await page.waitForSelector('#confirm-accept');
    if (mode === 'changed') {
      await page.evaluate(key => localStorage.setItem(key, 'later note'), second);
      await library.addRoot(child);
    }
    if (mode === 'skipped') await library.addRoot(root);
    await click('#confirm-accept');
    if (mode === 'closed') {
      await entered.promise;
      await page.goto('about:blank');
      release.resolve();
    } else if (mode === 'partial') {
      await title('本浏览器清理未完成');
      assert.equal(await get(first), null);
      assert.equal(await get(second), 'old');
      assert.match(await page.textContent('#records-body'), /已处理 1 \/ 2/);
    } else if (mode !== 'changed') {
      await title('未收到清理结果');
      assert.equal(!!library.state.documents[a], mode === 'offline' || mode === 'skipped');
      assert.equal(await get(first), 'old');
      assert(await get(jobKey));
      await click('#records-cancel');
    }
    if (mode !== 'changed') {
      await open();
      await title('未收到清理结果');
      await submit();
      if (mode !== 'skipped') {
        await title(mode === 'offline' ? '文档库尚未清理' : '本浏览器清理未完成');
        await submit();
      }
    }
    await title('清理已结束');
    assert.equal(await get(jobKey), null);
    assert.equal(await get('moye_annotations:other'), 'old');
    if (mode === 'skipped') {
      assert.equal(await get(first), 'old');
      assert.equal(await get(second), 'old');
      assert(library.files.has(a) && library.files.has(b));
      await library.removeRoot(library.state.roots[0].id);
      await library.clearHistory([a, b]);
    } else if (mode === 'changed') {
      assert(library.files.has(a));
      assert.equal(await get(first), 'old');
      assert.equal(await get(second), 'later note');
      assert.deepEqual(JSON.parse(await get('moye_favorites')), [a, 'other']);
    } else {
      assert.equal(await get(first), null);
      assert.equal(await get(second), null);
      assert.deepEqual(JSON.parse(await get('moye_favorites')), ['other']);
    }
    console.log('I9 passed', mode);
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  server.close();
  await fs.rm(folder, { recursive: true, force: true });
}
