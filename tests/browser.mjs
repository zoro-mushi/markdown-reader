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
  library.state.lastDocument = id;
  await page.goto(base);
  await page.waitForSelector('#article h1');
  const otherRow = '.file-item[title$="Other.md"]';
  await page.focus('.folder-row');
  await page.keyboard.press('ArrowLeft');
  await page.waitForSelector('.folder-row[aria-expanded=false]:focus');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('End');
  assert(await page.locator(otherRow + ':focus').count());
  await page.keyboard.press('Enter');
  await page.getByRole('heading', { name: 'Second' }).waitFor();
  const length = await page.evaluate(() => history.length);
  await click(otherRow);
  await page.goBack();
  await page.getByRole('heading', { name: 'Test' }).waitFor();
  assert.equal(await page.evaluate(() => history.length), length);
  await page.goForward();
  await page.getByRole('heading', { name: 'Second' }).waitFor();
  await page.goBack();
  await page.waitForSelector('.table-box');
  const fail = route => route.fulfill({ status: 500, json: { error: 'test failure' } });
  await page.route('**/api/hidden', fail);
  await page.hover(otherRow);
  await click(otherRow + ' .file-action-btn');
  await page.waitForSelector('#toast .toast-action');
  assert.match(await page.innerText('#toast'), /隐藏未确认/);
  assert.equal(await page.locator(otherRow).count(), 1);
  await page.unroute('**/api/hidden', fail);
  await click('#toast .toast-action');
  await page.waitForSelector('#hidden-toggle');
  await click('#hidden-toggle');
  await page.route('**/api/hidden', fail);
  await click('#restore-all-hidden');
  await page.waitForSelector('#hidden-dialog .toast-action');
  assert(await page.isVisible('#hidden-list button'));
  await page.unroute('**/api/hidden', fail);
  await click('#hidden-dialog .toast-action');
  await page.waitForSelector('#hidden-dialog', { state: 'hidden' });
  await page.route('**/api/progress', fail);
  await page.evaluate(() => { document.querySelector('#reading-pane').scrollTop = 850; });
  await page.waitForFunction(() => document.querySelector('#connection').textContent.includes('未保存'));
  await page.waitForResponse(r => r.url().includes('/api/library?'));
  await page.waitForResponse(r => r.url().endsWith('/api/progress') && r.status() === 500);
  assert.match(await page.innerText('#connection'), /未保存/);
  const latestRatio = await page.locator('#reading-pane').evaluate(el => {
    el.scrollTop = 1250;
    return el.scrollTop / (el.scrollHeight - el.clientHeight);
  });
  await page.waitForRequest(r => r.url().endsWith('/api/progress') && r.postDataJSON().ratio === latestRatio);
  await page.unroute('**/api/progress', fail);
  await page.waitForFunction(() => document.querySelector('#connection').textContent.includes('自动更新'));
  assert.equal(library.state.progress[id].ratio, latestRatio);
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
  await click('.annotation-highlight');
  await page.getByRole('button', { name: '编辑', exact: true }).click();
  await page.fill('#annotation-note', 'History draft');
  await page.evaluate(() => history.back());
  await page.waitForFunction(doc => location.search.includes(doc) && document.querySelector('#toast').textContent.includes('未保存'), id);
  assert.equal(await page.inputValue('#annotation-note'), 'History draft');
  await click('#annotation-cancel');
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
  await page.evaluate(() => {
    const clipboard = navigator.clipboard;
    const writeText = clipboard.writeText;
    window.writeCount = 0;
    clipboard.writeText = () => new Promise(resolve => {
      window.writeCount++;
      window.finishCopy = () => { clipboard.writeText = writeText; resolve(); };
    });
  });
  await click('#doc-menu');
  await click('#copy-path');
  await page.getByText('处理中…', { exact: true }).waitFor();
  await click('#copy-path');
  assert.equal(await page.evaluate(() => window.writeCount), 1);
  await page.evaluate(() => window.finishCopy());
  await page.waitForSelector('#copy-path[data-copy-state=done]');
  await page.waitForSelector('#copy-path[data-copy-state]', { state: 'detached' });
  await page.keyboard.press('Escape');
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

  // Default instance (no editor configured): all external editor entries stay hidden/absent
  assert.equal(await page.locator('#quick-edit').isVisible(), false);
  assert.equal(await page.locator('#open-editor').isVisible(), false);
  assert.equal(await page.locator('#selection-edit').isVisible(), false);
  assert.equal(await page.locator('.toc-edit-btn').count(), 0);
  await page.keyboard.press('Control+k');
  assert.equal(await page.locator('#command-list button', { hasText: '编辑当前位置' }).count(), 0);
  await page.keyboard.press('Escape');

  assert.deepEqual(errors, []);

  // Second isolated instance with external editor enabled (spawn recorder double)
  const { EventEmitter } = await import('node:events');
  const { normalizeEditorConfig } = await import('../lib/config.js');
  const spawned = [];
  const editorTmp = await mkdtemp(path.join(tmpdir(), 'reader-editor-browser-'));
  const editorNotes = path.join(editorTmp, 'notes');
  await mkdir(editorNotes);
  const editorDocPath = path.join(editorNotes, 'Guide.md');
  const editorContent = [
    '---',
    'title: 外部编辑测试',
    '---',
    '# 第一章',
    '',
    '普通段落正文用于测试选区与挖空',
    '',
    '| 名称 | 说明 |',
    '| --- | --- |',
    '| 第一行 | 数据一 |',
    '| 第二行 | 目标单元格 |',
    '',
    '```js',
    'const first = 1;',
    'const secondLineTarget = 2;',
    '```',
    '',
    '## 第二章',
    '',
    ...Array.from({ length: 40 }, (_, i) => `填充段落 ${i + 1}\n`)
  ].join('\n');
  await writeFile(editorDocPath, editorContent);
  const realEditorDocPath = await (await import('node:fs/promises')).realpath(editorDocPath);
  const editorApp = await createReader({
    dataDir: editorTmp,
    editor: normalizeEditorConfig('vscode'),
    editorOptions: {
      spawnImpl(command, args, options) {
        spawned.push({ command, args, options });
        const child = new EventEmitter();
        child.unref = () => {};
        queueMicrotask(() => child.emit('spawn'));
        return child;
      }
    }
  });
  try {
    await editorApp.library.addRoot(editorNotes);
    const edDocId = editorApp.library.snapshot().files[0].id;
    editorApp.library.state.lastDocument = edDocId;
    await new Promise(resolve => editorApp.server.listen(0, '127.0.0.1', resolve));
    const edBase = 'http://127.0.0.1:' + editorApp.server.address().port;
    const edContext = await browser.newContext({ viewport: { width: 1350, height: 800 } });
    edContext.setDefaultTimeout(3500);
    const edPage = await edContext.newPage();
    const edErrors = [];
    edPage.on('pageerror', error => edErrors.push(error.message));
    await edPage.goto(edBase);
    await edPage.waitForSelector('#article h1');

    // TOC button hover must not shift title width and jumps to front-matter-compensated line 4
    const firstTocRow = edPage.locator('#toc .toc-row').first();
    const firstTocLink = firstTocRow.locator('a');
    const widthBefore = (await firstTocLink.boundingBox()).width;
    await firstTocRow.hover();
    const widthAfter = (await firstTocLink.boundingBox()).width;
    assert.equal(widthBefore, widthAfter);
    await firstTocRow.locator('.toc-edit-btn').click();
    await edPage.waitForFunction(() => document.querySelector('#toast')?.textContent.includes('第 4 行'));
    assert.deepEqual(spawned.at(-1).args, ['-g', `${realEditorDocPath}:4:1`]);
    assert.equal(spawned.at(-1).options.shell, false);

    // Code block line 2 selection -> #selection-edit sends exact line & column
    await edPage.waitForTimeout(350);
    await edPage.evaluate(() => {
      const code = document.querySelector('.code-block code');
      const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        const idx = node.nodeValue.indexOf('secondLineTarget');
        if (idx >= 0) {
          const range = new Range();
          range.setStart(node, idx);
          range.setEnd(node, idx + 6);
          getSelection().removeAllRanges();
          getSelection().addRange(range);
          document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
          break;
        }
      }
    });
    await edPage.waitForSelector('#selection-edit', { state: 'visible' });
    await edPage.locator('#selection-edit').click();
    await edPage.waitForFunction(() => document.querySelector('#toast')?.textContent.includes('第 15 行'));
    assert.deepEqual(spawned.at(-1).args, ['-g', `${realEditorDocPath}:15:7`]);

    // Annotate table row 2 ("目标单元格") -> card 外部编辑 jumps to line 11
    await edPage.waitForTimeout(350);
    await edPage.evaluate(() => {
      const td = [...document.querySelectorAll('td')].find(el => el.textContent.trim() === '目标单元格');
      const range = new Range();
      range.selectNodeContents(td);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    });
    await edPage.waitForSelector('[data-selection-action="note"]', { state: 'visible' });
    await edPage.locator('[data-selection-action="note"]').click();
    await edPage.fill('#annotation-note', 'Table row note');
    await edPage.locator('#annotation-form [type="submit"]').click();
    await edPage.waitForSelector('#annotation-list li');
    await edPage.locator('#annotation-list li').first().click();
    await edPage.locator('#annotation-list .annotation-card-action', { hasText: '外部编辑' }).click();
    await edPage.waitForFunction(() => document.querySelector('#toast')?.textContent.includes('第 11 行'));
    assert.deepEqual(spawned.at(-1).args, ['-g', `${realEditorDocPath}:11:1`]);

    // Unresolved annotation card hides 外部编辑
    await edPage.evaluate(id => {
      const key = 'moye_annotations:' + id;
      const rows = JSON.parse(localStorage.getItem(key));
      rows.push({ id: 'missing-ann', quote: '不存在的原文', color: 'yellow', note: 'lost' });
      localStorage.setItem(key, JSON.stringify(rows));
    }, edDocId);
    await edPage.goto(edBase + '/?doc=' + edDocId);
    await edPage.waitForSelector('#article h1');
    await edPage.locator('#annotation-button').click();
    assert.equal(await edPage.locator('#annotation-list li.is-unresolved button', { hasText: '外部编辑' }).count(), 0);

    // Repair mode hides #selection-edit
    await edPage.locator('#annotation-list li.is-unresolved button', { hasText: '重新关联原文' }).click();
    await edPage.evaluate(() => {
      const p = [...document.querySelectorAll('#article p')].find(el => el.textContent.includes('普通段落正文'));
      const range = new Range();
      range.selectNodeContents(p);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    });
    await edPage.waitForSelector('#selection-toolbar', { state: 'visible' });
    assert.equal(await edPage.locator('#selection-edit').isVisible(), false);
    await edPage.locator('#repair-cancel').click();

    // Cloze card hides 外部编辑 during review mode
    await edPage.evaluate(() => {
      const p = [...document.querySelectorAll('#article p')].find(el => el.textContent.includes('普通段落正文'));
      const range = new Range();
      range.selectNodeContents(p);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    });
    await edPage.waitForSelector('[data-selection-action="cloze"]', { state: 'visible' });
    await edPage.locator('[data-selection-action="cloze"]').click();
    await edPage.fill('#cloze-hint', 'hint');
    await edPage.locator('#cloze-form [type="submit"]').click();
    await edPage.waitForSelector('#cloze-list button', { hasText: '外部编辑' });
    await edPage.locator('#clozes-pane [data-mode="free"]').click();
    assert.equal(await edPage.locator('#cloze-list button', { hasText: '外部编辑' }).count(), 0);
    await edPage.locator('#clozes-pane [data-mode="browse"]').click();

    // Scroll down and test global entry points (#quick-edit, #open-editor, #recent-docs, Ctrl+K)
    await edPage.locator('#toc-toggle').click();
    await edPage.evaluate(() => { document.querySelector('#reading-pane').scrollTop = 900; });
    await edPage.waitForTimeout(350);
    const beforeGlobal = spawned.length;
    await edPage.locator('#quick-edit').click();
    await edPage.waitForFunction(n => true, beforeGlobal);
    await edPage.waitForTimeout(350);
    assert.equal(spawned.length, beforeGlobal + 1);
    const viewportArg = spawned.at(-1).args[1];
    assert.match(viewportArg, /:\d+:1$/);
    assert.notEqual(viewportArg, `${realEditorDocPath}:1:1`);

    await edPage.locator('#doc-menu').click();
    await edPage.locator('#open-editor').click();
    await edPage.waitForSelector('#doc-dialog', { state: 'hidden' });
    assert.equal(spawned.length, beforeGlobal + 2);

    await edPage.waitForTimeout(350);
    await edPage.locator('#recent-docs').click();
    await edPage.locator('.saved-row button[aria-label="更多操作"]').first().click();
    await edPage.locator('.saved-menu button', { hasText: '在 VS Code 中打开' }).click();
    await edPage.waitForSelector('#quick-dialog', { state: 'hidden' });
    assert.equal(spawned.length, beforeGlobal + 3);

    await edPage.waitForTimeout(350);
    await edPage.keyboard.press('Control+k');
    await edPage.fill('#command-query', '编辑当前位置');
    await edPage.keyboard.press('Enter');
    await edPage.waitForTimeout(200);
    assert.equal(spawned.length, beforeGlobal + 4);

    // Draft protection + instant focus sync
    await edPage.locator('#annotation-button').click();
    const resolvedCard = edPage.locator('#annotation-list li:not(.is-unresolved)').first();
    await resolvedCard.click();
    await resolvedCard.getByRole('button', { name: '编辑', exact: true }).click();
    await edPage.fill('#annotation-note', 'Draft must survive');
    await edPage.waitForTimeout(900);
    await appendFile(editorDocPath, '\n\n外部新增段落标记\n');
    await edPage.evaluate(() => window.dispatchEvent(new Event('focus')));
    await edPage.waitForFunction(() => document.querySelector('#document-update').textContent.includes('完成当前标记编辑后自动同步'));
    assert.equal(await edPage.inputValue('#annotation-note'), 'Draft must survive');
    await edPage.locator('#annotation-cancel').click();
    await edPage.waitForFunction(() => document.querySelector('#article').textContent.includes('外部新增段落标记'));

    assert.deepEqual(edErrors, []);
    await edContext.close();
  } finally {
    editorApp.server.close();
    await rm(editorTmp, { recursive: true, force: true });
  }

  console.log('Browser checks passed');
} finally {
  await browser.close();
  server.close();
  await rm(tmp, { recursive: true, force: true });
}
