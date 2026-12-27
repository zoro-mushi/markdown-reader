// Run with the same READER_PLAYWRIGHT and READER_CHROMIUM as tests/workspace.mjs.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createReader } from '../server.js';

const { chromium } = createRequire(import.meta.url)(process.env.READER_PLAYWRIGHT || 'playwright-core');
const browser = await chromium.launch({ executablePath: process.env.READER_CHROMIUM });
const tmp = await fs.mkdtemp(path.join(tmpdir(), 'reader-groups-'));
let { server, library } = await createReader({ dataDir: tmp });
try {
  const parent = path.join(tmp, 'notes'), child = path.join(parent, 'design');
  const file = path.join(child, 'A.md');
  await fs.mkdir(child, { recursive: true });
  const report = body => ['# 项目周报', '请填写项目名称、负责人及当前状态。', '本周完成事项及后续安排如下。', body,
    '如有风险，请在周五的例会上提出。', '此报告仅供项目组内部使用。'].join('\n\n');
  await fs.writeFile(file, report('修复导入'));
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
  const peer = await context.newPage();
  const click = sel => page.locator(sel).click();
  const button = text => page.getByRole('button', { name: text, exact: true }).click();
  const submit = () => click('#records-submit');
  const row = label => page.locator('.recovery-row').filter({ hasText: label });
  const progress = (id, ratio, quote) => library.progress({ id, ratio, anchor: '', offset: 0, quote });
  const write = values => peer.evaluate(data => {
    for (const [key, value] of Object.entries(data)) localStorage.setItem(key, JSON.stringify(value));
  }, values);
  const check = async values => {
    for (const [key, value] of Object.entries(values)) {
      assert.deepEqual(await page.evaluate(k => JSON.parse(localStorage.getItem(k)), key), value);
    }
  };
  const data = {};
  const seed = (key, quote) => {
    data['moye_annotations:' + key] = [
      { id: 'note', quote, color: 'yellow', note: '批注 ' + quote },
      { id: 'light', quote, color: 'blue' }
    ];
    data['moye_clozes:' + key] = [{ id: 'gap', quote }];
    data['moye_bookmarks:' + key] = [{ id: 'mark', name: quote, quote, anchor: '', index: 1, previous: '', next: '' }];
  };
  await progress(id, .82, '修复导入');
  await fs.rename(file, file + '.A');
  await fs.writeFile(file, report('迁移仓库'));
  await library.scan();
  const b = library.scanInfo.pending[0].candidates[0].id;
  await progress(b, .29, '迁移仓库');
  await page.goto(url);
  await peer.goto(url);
  seed(id, '修复导入');
  seed(b, '迁移仓库');
  data.moye_favorites = [id, b];
  await write(data);
  await click('#scan-open');
  await button('确认关联');
  await page.waitForSelector('.identity-sheet');
  assert.match(await page.textContent('#records-body'), /填写说明.*82%.*修复导入.*29%.*迁移仓库/s);
  await button('暂不关联');
  await click('#scan-run');
  await button('确认关联');
  await button('是同一篇');
  assert(await page.locator('#records-dialog input').first().isChecked());
  await submit();
  await page.waitForSelector('#records-dialog', { state: 'hidden' });
  await check(data);
  await fs.rename(file, file + '.B');
  await click('#scan-run');
  await page.getByText(/当前文件已移走/).first().waitFor();
  await button('查看与恢复');
  await row('82%').getByRole('button').click();
  await page.selectOption('.recovery-target', other);
  await submit();
  await button('确认切换').then(() => row('82%').getByText('使用中').waitFor());
  assert.equal(library.files.get(id).name, 'other.md');
  await row('记录 C').getByRole('button').click();
  await submit();
  await button('确认切换');
  await row('记录 C').getByText('使用中').waitFor();
  await button('完成');
  console.log('I12 comparison, defer, default independent and I13 missing target passed');

  await fs.writeFile(file, report('优化检索'));
  await click('#scan-run');
  await page.getByText(/4 组记录/).first().waitFor();
  const c = [...library.files.values()].find(f => f.path === file).id;
  await progress(c, .46, '优化检索');
  seed(c, '优化检索');
  await write(data);
  await write({ ['moye_annotations:' + b]: { broken: true } });
  await button('查看与恢复');
  await page.waitForSelector('#records-status.error');
  assert.match(await page.textContent('#records-status'), /无法读取/);
  await write(data);
  await submit();
  const selectA = async () => {
    await row('82%').getByRole('button').click();
    await page.selectOption('.recovery-target', c);
    await submit();
    await page.getByRole('button', { name: '确认切换' }).waitFor();
    assert.match(await page.textContent('#records-body'), /优化检索.*82%.*46%.*转为保留/s);
  };
  await selectA();
  await button('返回记录列表');
  assert(library.files.has(c));
  await selectA();
  data['moye_annotations:' + id].push({ id: 'later', quote: '新增批注', note: '保留我' });
  await write(data);
  await button('确认切换');
  await page.getByText(/另一窗口的学习记录已变化/).waitFor();
  assert(library.files.has(c));
  const save = library.save;
  library.save = async () => { throw new Error('disk full'); };
  await button('确认切换');
  await page.waitForSelector('#records-status.error');
  assert(library.files.has(c));
  library.save = save;
  await submit();
  await row('82%').getByText('使用中').waitFor();
  await button('完成');
  assert.equal(library.files.get(id).path, file);
  await progress(id, .91, '后续阅读');
  await check(data);
  console.log('I13 cancellation, bad storage, concurrent notes and failed write retry passed');

  const original = path.join(child, 'Original.md'), second = path.join(child, 'Second.md');
  await fs.rename(file + '.A', original);
  await fs.rename(file + '.B', second);
  const port = server.address().port;
  await peer.close();
  await page.goto('about:blank');
  await new Promise(resolve => server.close(resolve));
  ({ server, library } = await createReader({ dataDir: tmp }));
  await new Promise(resolve => server.listen(port, '127.0.0.1', resolve));
  await page.goto(url);
  await click('#scan-open');
  await button('查看与恢复');
  await button('核对并分别恢复');
  await page.getByRole('button', { name: '确认分别恢复' }).waitFor();
  await page.setViewportSize({ width: 375, height: 810 });
  assert(await page.locator('#records-dialog').evaluate(el => el.scrollWidth <= el.clientWidth));
  await button('确认分别恢复');
  await page.getByText(/已分别恢复，各组记录均已保留/).waitFor();
  for (const [owner, path, ratio] of [[id, original, .91], [b, second, .29], [c, file, .46]]) {
    assert.equal(library.files.get(owner).path, path);
    assert.equal(library.state.progress[owner].ratio, ratio);
  }
  await check(data);
  assert.deepEqual(errors, []);
  console.log('I13 restart, narrow viewport and original files restored with notes passed');
} finally {
  await browser.close();
  server.close();
  await fs.rm(tmp, { recursive: true, force: true });
}
