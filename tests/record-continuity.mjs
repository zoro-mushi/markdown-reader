// Isolated browser checks. Use READER_PLAYWRIGHT and READER_CHROMIUM as in workspace.mjs.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { createReader } from '../server.js';

const { chromium } = createRequire(import.meta.url)(process.env.READER_PLAYWRIGHT || 'playwright-core');
const browser = await chromium.launch({ executablePath: process.env.READER_CHROMIUM });
const dataDir = await fs.mkdtemp(path.join(tmpdir(), 'reader-continuity-'));
let { server, library } = await createReader({ dataDir });
const listen = port => new Promise(resolve => server.listen(port, '127.0.0.1', resolve));
const stop = () => new Promise(resolve => server.close(resolve));
try {
  const dir = path.join(dataDir, 'notes'), file = path.join(dir, 'report.md');
  await fs.mkdir(dir);
  await fs.writeFile(path.join(dir, 'other.md'), '# Other');
  const form = '# 2026 年度项目进度表\n\n| 负责人 | 工作内容 | 状态 |\n|---|---|---|\n| | | |\n\n填表后统一交由项目经理复核。';
  await fs.writeFile(file, form);
  await library.addRoot(dir);
  const current = () => [...library.files.values()].find(f => f.path === file).id;
  const a = current(), other = [...library.files.keys()].find(id => id !== a);
  const progress = (id, ratio, quote = '') => library.progress({ id, ratio, quote, anchor: '', offset: 0 });
  const replace = async (name, text) => {
    await fs.rename(file, file + '.' + name);
    await fs.writeFile(file, text);
    await library.scan();
    return current();
  };
  await progress(a, .82);
  const b = await replace('A', form.replace('2026', '2027') + '\n已立项。');
  await listen(0);
  const port = server.address().port;
  const url = 'http://127.0.0.1:' + port + '/?doc=' + other;
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  ctx.setDefaultTimeout(6500);
  const errors = [];
  ctx.on('page', p => p.on('pageerror', e => errors.push(e.message)));
  const page = await ctx.newPage(), peer = await ctx.newPage();
  const click = selector => page.locator(selector).click();
  const button = name => page.getByRole('button', { name, exact: true }).click();
  const wait = text => page.locator('#records-body').getByText(text).first().waitFor();
  const row = label => page.locator('.recovery-row').filter({ hasText: label });
  const submit = () => click('#records-submit');
  const seed = {};
  function records(id, quote) {
    seed['moye_annotations:' + id] = [{ id: 'note', quote, note: '批注' }, { id: 'light', quote, color: 'yellow' }];
    seed['moye_clozes:' + id] = [{ id: 'gap', quote }];
    seed['moye_bookmarks:' + id] = [{ id: 'mark', name: quote, quote, anchor: '', index: 1, previous: '', next: '' }];
  }
  const write = () => peer.evaluate(values => {
    for (const [key, data] of Object.entries(values)) localStorage.setItem(key, JSON.stringify(data));
  }, seed);
  const check = async () => {
    for (const [key, value] of Object.entries(seed)) {
      assert.deepEqual(await page.evaluate(k => JSON.parse(localStorage.getItem(k)), key), value);
    }
  };
  const restart = async () => {
    await page.goto('about:blank');
    await peer.goto('about:blank');
    await stop();
    ({ server, library } = await createReader({ dataDir }));
    await listen(port);
    await page.goto(url);
    await peer.goto(url);
    await click('#scan-open');
  };
  const narrow = async () => {
    await page.setViewportSize({ width: 375, height: 810 });
    assert(await page.locator('#records-dialog').evaluate(el => el.scrollWidth <= el.clientWidth));
    await page.setViewportSize({ width: 1440, height: 900 });
  };
  await page.goto(url);
  await peer.goto(url);
  await click('#scan-open');
  await button('确认关联');
  await wait(/没有可用的旧记录摘录/);
  assert.match(await page.innerText('#records-body'), /原表没有有效数据行.*已立项.*负责人/s);
  assert.equal(await page.innerText('#records-submit'), '分别保留');
  assert(await page.locator('#records-submit').evaluate(el => el.classList.contains('primary')));
  const previewMode = text => page.locator('.record-preview').getByRole('button', { name:text, exact:true }).click();
  await previewMode('Markdown');
  assert.match(await page.innerText('.record-preview pre'), /2027 年度项目进度表/);
  await narrow();
  await previewMode('正文');
  await narrow();
  await button('稍后核对');
  assert.equal(current(), b);
  await progress(b, .29, '已立项');
  records(a, '旧表说明');
  records(b, '已立项');
  await write();
  await click('#scan-run');
  await button('确认关联');
  await wait(/旧表说明/);
  await button('是同一篇…');
  await click('#confirm-cancel');
  assert.equal(current(), b);
  await button('稍后核对');

  const c = await replace('B', form.replace('2026', '2028').replace('| | | |', '| 林青 | 迁移 | 进行中 |'));
  await progress(c, .46, '迁移');
  records(c, '迁移');
  seed.moye_favorites = [a, b, c];
  await write();
  await click('#scan-run');
  await page.getByText(/3 组记录 · 2 组待核对/).first().waitFor();
  await button('查看与恢复');
  await row('29%').getByRole('button', { name: '核对', exact: true }).click();
  await wait(/目标正文.*林青/);
  await button('暂不处理');
  await row('29%').getByRole('button', { name: '核对', exact: true }).click();
  await button('确认独立保留');
  await row('29%').getByText('已保留').waitFor();
  await restart();
  await button('查看与恢复');
  await row('82%').getByText('待核对').waitFor();
  await narrow();
  await row('82%').getByRole('button', { name: '核对', exact: true }).click();
  const switchRecord = async () => {
    await page.getByText('是同一篇，改用原记录').click();
    await button('下一步');
    await click('#confirm-accept');
  };
  await wait(/目标正文.*林青/);
  seed['moye_annotations:' + a].push({ id: 'later', quote: '后续编辑' });
  await write();
  await switchRecord();
  await wait(/另一窗口/);
  assert.equal(current(), c);
  const save = library.save;
  library.save = async () => { throw new Error('disk full'); };
  await switchRecord();
  await page.waitForSelector('#records-status.error');
  assert.equal(current(), c);
  library.save = save;
  await submit();
  await click('#confirm-accept');
  await row('82%').getByText('使用中').waitFor();
  assert.equal(current(), a);
  await check();
  await progress(a, .91, '新的阅读位置');
  await button('完成');
  await fs.rename(file, file + '.C');
  await click('#scan-run');
  await page.getByText(/当前文件已移走/).first().waitFor();
  await button('查看与恢复');
  await row('91%').getByText('选择目标').click();
  await button('返回记录列表');
  await button('完成');
  const originals = ['A', 'B', 'C'].map(name => path.join(dir, name + '.md'));
  for (const [i, name] of ['A', 'B', 'C'].entries()) await fs.rename(file + '.' + name, originals[i]);
  await restart();
  await button('查看与恢复');
  await button('核对并分别恢复');
  await button('确认分别恢复');
  await wait(/已分别恢复/);
  await check();
  for (const [i, id] of [a, b, c].entries()) {
    assert.equal(library.files.get(id).path, originals[i]);
    assert.equal(library.state.progress[id].ratio, [.91, .29, .46][i]);
  }
  console.log('I17 deferred tables, cancellation, conflict, failure, restart, separate recovery and local records passed');
  await button('完成');
  for (const link of [false, true]) {
    const target = path.join(dir, 'form-' + link + '.md');
    await fs.writeFile(target, form);
    await library.scan();
    const old = [...library.files.values()].find(f => f.path === target).id;
    await progress(old, .82);
    await fs.rename(target, target + '.old');
    await fs.writeFile(target, form.replace('| | | |', '| 林青 | 调研 | 进行中 |'));
    await library.scan();
    const candidate = [...library.files.values()].find(f => f.path === target).id;
    await progress(candidate, .29);
    await click('#scan-run');
    await button('确认关联');
    await wait(/林青/);
    await button(link ? '是同一篇…' : '分别保留');
    if (link) await click('#confirm-accept');
    await page.waitForSelector('#records-dialog', { state: 'hidden' });
    await restart();
    assert.equal(library.files.get(link ? old : candidate).path, target);
    assert.equal(library.state.progress[old].ratio, .82);
    assert.equal(library.state.progress[candidate].ratio, .29);
  }
  for (const formatted of [false, true]) for (const link of [false, true]) {
    const target = path.join(dir, 'annual-' + formatted + '-' + link + '.md');
    const instructions = ['填报要求：请在年底前提交所有资料。', '统计口径以本部门年末数据为准。'];
    const original = '# 2025 年度工作计划\n\n' + instructions.map(line => formatted ? '> - **' + line + '**' : line).join('\n');
    await fs.writeFile(target, original);
    await library.scan();
    const old = [...library.files.values()].find(f => f.path === target).id;
    await progress(old, .78);
    await fs.rename(target, target + '.old');
    await fs.writeFile(target, original.replace('2025', '2026') + '\n新厂验收');
    await library.scan();
    const candidate = [...library.files.values()].find(f => f.path === target).id;
    assert.notEqual(old, candidate);
    await progress(candidate, .29);
    records(old, '旧摘要');
    records(candidate, '新厂验收');
    seed.moye_favorites = [old, candidate];
    await write();
    await click('#scan-run');
    await button('确认关联');
    await wait(/新厂验收/);
    await wait(/旧摘要/);
    await narrow();
    await previewMode('Markdown');
    const raw = await page.innerText('.record-preview pre');
    assert.equal(raw, original.replace('2025', '2026') + '\n新厂验收');
    await narrow();
    await previewMode('正文');
    assert.equal(await page.innerText('.record-preview mark'), '新厂验收');
    assert.match(await page.innerText('.record-preview blockquote'), /填报要求/);
    assert.match(await page.innerText('#records-body'), /annual-.*78%.*旧摘要.*29%/s);
    await button('稍后核对');
    await restart();
    await check();
    await button('确认关联');
    await wait(/新厂验收/);
    if (link) {
      await button('是同一篇…');
      await click('#confirm-cancel');
      await check();
      assert.equal(library.files.get(candidate).path, target);
    }
    await button(link ? '是同一篇…' : '分别保留');
    if (link) await click('#confirm-accept');
    await page.waitForSelector('#records-dialog', { state:'hidden' });
    await restart();
    await check();
    assert.equal(library.files.get(link ? old : candidate).path, target);
    assert.equal(library.state.progress[old].ratio, .78);
    assert.equal(library.state.progress[candidate].ratio, .29);
  }
  console.log('I22/I27 annual template, defer, cancel, separate, link, restart and both record sets passed');
  const annual = path.join(dir, 'quoted.md');
  const quoted = '# 2025 年度工作计划\n\n> 填报要求：每年年末汇总，交由部门负责人复核。\n> 统计口径以本部门年末数据为准。';
  await fs.writeFile(annual, quoted);
  await library.scan();
  const annualId = () => [...library.files.values()].find(f => f.path === annual).id;
  const previous = annualId();
  await page.goto(url.replace(other, previous));
  await page.locator('#article blockquote p').evaluate(el => {
    getSelection().selectAllChildren(el);
    el.dispatchEvent(new MouseEvent('mouseup', { bubbles:true }));
  });
  await click('[data-selection-action=note]');
  await page.fill('#annotation-note', '2025 专用批注');
  await click('#annotation-form [type=submit]');
  await page.waitForSelector('.annotation-highlight');
  await fs.writeFile(annual + '.tmp', quoted.replace('2025', '2026') + '\n\n## 主要成果\n新厂验收完成。');
  await fs.rename(annual + '.tmp', annual);
  await page.waitForSelector('#article h1:has-text("2026")');
  const updated = annualId();
  assert.notEqual(updated, previous);
  for (let i = 0; i < 2; i++) {
    await page.reload();
    await page.waitForSelector('#article h1:has-text("2026")');
    assert.equal(await page.locator('.annotation-highlight').count(), 0);
    assert.equal(await page.evaluate(id => localStorage.getItem('moye_annotations:' + id), updated), null);
    assert.match(await page.evaluate(id => localStorage.getItem('moye_annotations:' + id), previous), /2025 专用批注/);
    await restart();
    assert.equal(annualId(), updated);
    await page.goto(url.replace(other, updated));
  }
  console.log('I27 live replacement isolates old annotation across reload and restart');
  assert.deepEqual(errors, []);
  console.log('I18 missing excerpt, table evidence, defer, independent and explicit link with existing progress passed');
} finally {
  await browser.close();
  await stop();
  await fs.rm(dataDir, { recursive: true, force: true });
}
