// Serve the real example tree with disposable server and browser state.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createReader } from '../server.js';

const examples = fileURLToPath(new URL('../examples/', import.meta.url));
const { chromium } = createRequire(import.meta.url)(process.env.READER_PLAYWRIGHT || 'playwright-core');
const browser = await chromium.launch({ executablePath: process.env.READER_CHROMIUM });
const tmp = await mkdtemp(path.join(tmpdir(), 'reader-examples-'));
const { server, library } = await createReader({ dataDir: tmp });
try {
  await library.addRoot(examples);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  const files = library.snapshot().files;
  const ids = new Map(files.map(f => [f.relativePath.split(path.sep).join('/'), f.id]));
  const context = await browser.newContext({ viewport: { width: 1480, height: 960 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(6500);
  // Check the actual ClipboardItem blobs without replacing the user's clipboard.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: {
      async writeText(value) { window.clip = value; },
      async write([item]) {
        const blob = await item.getType('image/png');
        const image = await createImageBitmap(blob);
        const canvas = document.createElement('canvas');
        canvas.width = 200;
        canvas.height = 120;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(image, 0, 0, 200, 120);
        const colors = new Set(new Uint32Array(ctx.getImageData(0, 0, 200, 120).data.buffer));
        window.clip = { type: blob.type, width: image.width, height: image.height, colors: colors.size };
        image.close();
      }
    } });
  });
  const click = selector => page.locator(selector).first().click();
  const shot = async name => {
    if (process.argv.includes('--screenshots')) {
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: path.join(examples, 'assets', name + '-reader.png') });
    }
  };
  async function open(name) {
    assert(ids.has(name), name);
    await page.goto(base + '/?doc=' + ids.get(name));
    await page.waitForSelector('#article h1');
    await page.waitForFunction(() => !document.querySelector('.diagram[data-diagram-state=pending]'));
    await page.waitForFunction(() => !document.querySelector('.diagram[data-diagram-state=rendered] [data-diagram-action=copy-png]:disabled'));
  }
  async function copyImage(figure) {
    await page.evaluate(() => { window.clip = null; });
    await figure.locator('[data-diagram-action=copy-png]').click();
    await page.waitForFunction(() => window.clip || document.querySelector('#toast:not([hidden])')?.textContent.includes('失败'));
    const image = await page.evaluate(() => window.clip);
    assert(image && image.type === 'image/png' && image.colors > 2, JSON.stringify(image) + ' ' + await page.innerText('#toast'));
    return image;
  }
  await page.setViewportSize({ width: 1540, height: 1240 });
  await open('welcome.md');
  await shot('welcome');
  await page.setViewportSize({ width: 1480, height: 960 });
  await page.locator('#article a[href*="doc="]').first().click();
  await page.waitForSelector('#doc-tabs .current');
  await page.waitForSelector('#article .code-block');
  await click('.copy-code');
  await page.waitForSelector('.copy-code[data-copy-state=done]');
  assert.match(await page.evaluate(() => window.clip), /ThreadPoolExecutor/);
  await open('notes/reading-notes.md');
  await page.locator('#article p').first().evaluate(node => {
    const range = document.createRange();
    range.selectNodeContents(node);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
  });
  await click('[data-selection-action=note]');
  await page.fill('#annotation-note', '下次打开时，从这一节继续核对章节跳转。');
  await click('#annotation-form button[type=submit]');
  await page.waitForSelector('#article .annotation-highlight');
  await page.waitForSelector('#toast', { state: 'hidden' });
  await shot('reading-notes');
  await page.keyboard.press('Control+k');
  await page.fill('#command-query', 'introduction');
  assert.equal(await page.locator('#command-list button').count(), 2);
  await page.keyboard.press('Enter');
  await page.waitForSelector('#article .code-block');
  await click('#toolbar-star');
  await page.waitForSelector('#toolbar-star[aria-pressed=true]');
  await click('#saved-docs');
  await click('.saved-star');
  await click('#quick-dialog .toast-action');
  await page.waitForSelector('.saved-star');
  await click('#quick-dialog .close-dialog');
  await open('notes/reading-workspace.md');
  for (const folder of ['java', 'python']) {
    await click('#commands');
    await page.fill('#command-query', folder + '/introduction');
    await page.keyboard.press('Enter');
    await page.waitForURL('**/?doc=' + ids.get('scenarios/' + folder + '/introduction.md'));
  }
  assert.deepEqual(await page.locator('.doc-tab small').allTextContents(), ['java', 'python']);
  await click('#tabs-list');
  await page.fill('#command-query', 'java');
  await page.locator('#command-list button').click({ button: 'right' });
  await page.locator('#tab-actions').getByText('复制完整路径').click();
  assert.match(await page.evaluate(() => window.clip), /java.introduction[.]md$/);
  await click('#tabs-list');
  await page.fill('#command-query', 'java');
  await page.keyboard.press('Enter');
  await page.waitForURL('**/?doc=' + ids.get('scenarios/java/introduction.md'));
  const starred = await page.getAttribute('#toolbar-star', 'aria-pressed');
  await page.locator('.doc-tab.current').click({ button: 'right' });
  await page.locator('#tab-actions').getByText(starred === 'true' ? '取消收藏' : '加入收藏').click();
  await page.waitForFunction(prev => document.querySelector('#toolbar-star').getAttribute('aria-pressed') !== prev, starred);
  await click('#commands');
  for (const term of ['zjml', 'zhangjiemulu']) {
    await page.fill('#command-query', term);
    assert.equal(await page.innerText('#command-list button.active'), '章节目录');
  }
  await page.keyboard.press('Escape');
  assert(await page.locator('#command-dialog').isHidden());

  await open('notes/annotations-and-cloze.md');
  // The earlier code-copy exercise saves this document partway down.
  await click('#toc a');
  await click('#levels button');
  assert.equal(await page.locator('#toc a:visible').count(), 1);
  assert(await page.isDisabled('#chapter-prev'));
  await click('#chapter-next');
  assert.match(await page.innerText('#toc a.active'), /看图核对/);
  await click('#toc .chapter-row:has(a.active) button:last-child');
  assert.equal(await page.evaluate(() => window.clip), page.url());
  await click('#levels button:last-child');
  await page.locator('#toc a').last().click();
  assert(await page.isDisabled('#chapter-next'));
  await click('#chapter-prev');
  assert(await page.isEnabled('#chapter-next'));
  await page.locator('#toc a').nth(1).click();
  const position = () => page.locator('#reading-pane').evaluate(el => el.scrollTop);
  const beforeViewer = await position();
  await click('#article img.zoomable');
  await click('#zoom-in');
  await page.mouse.move(640, 400);
  await page.mouse.down();
  await page.mouse.move(560, 400);
  await page.mouse.up();
  assert.match(await page.locator('#image-stage img').evaluate(el => el.style.transform), /-80px/);
  await click('#image-copy');
  await page.waitForSelector('#image-copy[data-copy-state=done]');
  assert.equal(await page.evaluate(() => window.clip.width), 1440);
  const download = page.waitForEvent('download');
  await click('#image-save');
  assert.equal((await download).suggestedFilename(), 'task-dispatch.svg');
  await page.keyboard.press('Escape');
  assert.equal(await position(), beforeViewer);
  const docUrl = page.url();
  await page.locator('#article a', { hasText: '查看原图' }).click();
  await page.waitForSelector('#image-viewer[open]');
  assert.equal(page.url(), docUrl);
  await click('#image-viewer .close-dialog');
  await page.waitForSelector('#image-viewer[open]', { state: 'detached' });
  assert.equal(await position(), beforeViewer);
  await page.locator('#article a', { hasText: '查看原图' }).click();
  await page.waitForSelector('#image-viewer[open]');
  const stageBox = await page.locator('#image-stage').boundingBox();
  await page.mouse.click(stageBox.x + 12, stageBox.y + 12);
  await page.waitForSelector('#image-viewer[open]', { state: 'detached' });
  assert.equal(await position(), beforeViewer);
  await page.setViewportSize({ width: 360, height: 780 });
  await page.keyboard.press('Control+f');
  await page.fill('#find-query', '线程');
  await page.waitForFunction(() => document.querySelector('#find-count').textContent.startsWith('1 /'));
  await click('#find-results-toggle');
  await page.locator('#search-pane button').nth(1).click();
  assert.match(await page.innerText('#find-count'), /^2 /);
  assert(await page.isHidden('#search-pane'));
  await page.setViewportSize({ width: 1480, height: 960 });
  await open('notes/mermaid-gallery.md');
  const figures = page.locator('.diagram');
  const states = await figures.evaluateAll(nodes => nodes.map(n => n.dataset.diagramState));
  console.log('Mermaid states:', states);
  assert.deepEqual(states, [...Array(10).fill('rendered'), 'error']);
  for (let i = 0; i < 10; i++) {
    const figure = figures.nth(i);
    const size = await copyImage(figure);
    console.log('PNG', i + 1, size.width, size.height, size.colors);
    if (i === 0) {
      await figure.locator('[data-diagram-action=zoom-in]').click();
      assert.deepEqual(await copyImage(figure), size);
    }
  }
  const invalid = figures.last();
  assert(await invalid.locator('[data-diagram-action=copy-png]').isDisabled());
  await invalid.locator('.diagram-toggle').click();
  await invalid.locator('.diagram-copy').click();
  assert.match(await page.evaluate(() => window.clip), /缺少箭头目标/);
  const first = figures.first();
  for (const type of ['svg', 'png']) {
    await first.locator('.diagram-toggle').click();
    const next = page.waitForEvent('download');
    await first.locator('[data-diagram-action=export-' + type + ']').click();
    const data = await readFile(await (await next).path());
    if (type === 'svg') assert.match(data.toString(), /<svg/);
    else assert.equal(data.toString('ascii', 1, 4), 'PNG');
  }
  await click('#appearance');
  await click('[data-mode=dark]');
  await click('#appearance-dialog .close-dialog');
  await page.waitForSelector('#article[data-diagram-mode=dark] .diagram-canvas svg');
  await copyImage(first);
  await first.locator('[data-diagram-action=expand]').click();
  await copyImage(first);
  await first.locator('[data-diagram-action=expand]').click();
  await page.setViewportSize({ width: 360, height: 780 });
  await first.locator('.diagram-toggle').click();
  const menu = await first.locator('.diagram-options').boundingBox();
  assert(menu.x >= 0 && menu.x + menu.width <= 360);
  await page.keyboard.press('Escape');
  assert(await first.locator('.diagram-options').isHidden());
  await page.evaluate(() => { navigator.clipboard.write = async () => { throw new Error('denied'); }; });
  await first.locator('[data-diagram-action=copy-png]').click();
  await page.getByText(/图片复制失败/).waitFor();
  assert.equal(await first.locator('[data-diagram-action=copy-png]').getAttribute('data-copy-state'), null);
  await page.setViewportSize({ width: 1350, height: 850 });
  await open('notes/table-playground.md');
  assert.equal(await page.locator('.table-box').count(), 4);
  await click('.table-toggle');
  await click('.table-options button:nth-child(2)');
  await page.waitForSelector('.table-default[data-copy-state=done]');
  assert.match(await page.locator('.table-default').first().innerText(), /Markdown/);
  assert.match(await page.evaluate(() => window.clip), /合计 \|  \| 7 \| 30.00/);
  await open('notes/code-and-math.md');
  await page.locator('#article eq').first().press('Enter');
  await click('#formula-copy [data-format=latex]');
  await page.waitForSelector('#formula-copy [data-copy-state=done]', { state: 'attached' });
  assert.match(await page.evaluate(() => window.clip), /mc\^2/);
  await open('notes/search-and-navigation.md');
  await click('#find-button');
  await page.fill('#find-query', '第三位顾客开始等待');
  await page.waitForFunction(() => document.querySelector('#find-count').textContent.startsWith('1 /'));
  await open('notes/document-statistics.md');
  await click('#document-label');
  assert.match(await page.innerText('#doc-stats'), /334 字 · 约 1 分钟 · 1 个代码块 · 2 行代码 · 1 张图片 · 4 个标题/);
  await open('scenarios/long-document.md');
  await page.locator('#reading-pane').evaluate(el => { el.scrollTop = 420; });
  const top = () => page.locator('#reading-pane').evaluate(el => el.scrollTop);
  const start = await top();
  await page.locator('#toc a').filter({ hasText: '一张重复的单据' }).click();
  assert(await top() > start);
  const chapter = page.url();
  await page.goBack();
  await page.waitForFunction(y => Math.abs(document.querySelector('#reading-pane').scrollTop - y) < 3, start);
  await page.goForward();
  await page.waitForURL(chapter);
  assert(await top() > start);
  const focus = page.locator('#focus-mode');
  for (const width of [1440, 1024, 700, 390, 360, 320]) {
    await page.setViewportSize({ width, height: 800 });
    const x = (await focus.boundingBox()).x;
    await focus.click();
    assert.equal((await focus.boundingBox()).x, x);
    await click('#fold-tools');
    assert.equal((await focus.boundingBox()).x, x);
    await focus.click();
    assert.equal(await focus.getAttribute('aria-pressed'), 'false');
    assert(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
  }
  await page.setViewportSize({ width: 1350, height: 850 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const jump = page.locator('#reading-jump');
  for (const focused of [false, true]) {
    if (focused) await focus.click();
    await page.locator('#reading-pane').evaluate(el => { el.scrollTop = 2350; });
    await jump.click();
    assert.equal(await top(), 0);
    assert.equal(await jump.innerText(), '返回原处');
    await jump.click();
    assert(Math.abs(await top() - 2350) < 2);
    if (focused) await page.keyboard.press('Escape');
  }
  async function command(term) {
    await page.keyboard.press('Control+k');
    await page.fill('#command-query', term);
    await page.keyboard.press('Enter');
  }
  const beforeEnd = await top();
  await command('跳转至文末');
  assert(await top() > beforeEnd);
  await command('返回原处');
  assert(Math.abs(await top() - beforeEnd) < 2);
  await command('返回顶部');
  assert.equal(await focus.getAttribute('aria-pressed'), 'false');
  await page.locator('.file-item[title$="library-management.md"]').click();
  await page.waitForSelector('#article h1:text("从一棵文档树找到源文件")');
  assert(await jump.isHidden());
  await open('notes/library-management.md');
  const hide = '[aria-label="隐藏文档 shortcuts.md"]';
  const row = page.locator(hide).locator('..');
  await page.mouse.move(600, 100);
  const textWidth = () => row.locator('strong').evaluate(node => node.clientWidth);
  const initialWidth = await textWidth();
  await row.hover();
  assert.equal(await textWidth(), initialWidth);
  assert.equal(await row.locator('strong').evaluate(node => getComputedStyle(node).cursor), 'pointer');
  await click(hide);
  await page.waitForSelector(hide, { state: 'detached' });
  await click('#hidden-toggle');
  await click('#hidden-list button');
  await page.waitForSelector(hide, { state: 'attached' });
  await open('notes/reading-appearance.md');
  await click('#appearance');
  assert.deepEqual(await page.locator('#font-size').evaluate(el => [el.min, el.max]), ['16', '24']);
  await click('#appearance-dialog .close-dialog');
  await open('notes/live-update.md');
  const peer = await context.newPage();
  peer.setDefaultTimeout(6500);
  await peer.goto(page.url());
  await peer.waitForSelector('#toolbar-star[aria-pressed=false]');
  await click('#toolbar-star');
  await peer.waitForSelector('#toolbar-star[aria-pressed=true]');
  await peer.click('#toolbar-star');
  await page.waitForSelector('#toolbar-star[aria-pressed=false]');
  await peer.close();
  assert.deepEqual(errors, []);
  console.log('Examples browser checks passed');
} finally {
  await browser.close();
  server.close();
  await rm(tmp, { recursive: true, force: true });
}
