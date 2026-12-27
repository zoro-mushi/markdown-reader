// Isolated Chromium checks. Same environment as tests/workspace.mjs.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createReader } from '../server.js';

const { chromium } = createRequire(import.meta.url)(process.env.READER_PLAYWRIGHT || 'playwright-core');
const browser = await chromium.launch({ executablePath: process.env.READER_CHROMIUM });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
context.setDefaultTimeout(8000);
const errors = [];
context.on('page', p => p.on('pageerror', error => errors.push(error.message)));
const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'reader-state-'));
let { library, server } = await createReader({ dataDir });
const listen = port => new Promise(resolve => server.listen(port, '127.0.0.1', resolve));
const stop = () => new Promise(resolve => server.close(resolve));
try {
  const folder = path.join(dataDir, 'notes'), file = path.join(folder, 'Alpha.md');
  await fs.mkdir(folder);
  const source = name => '# ' + name + '\n\n[下一节](#part)\n\n' +
    (name + ' 正文。\n\n').repeat(55) + '## Part\n\n' + (name + ' 后文。\n\n').repeat(30);
  for (const name of ['Alpha', 'Beta', 'Gamma']) await fs.writeFile(path.join(folder, name + '.md'), source(name));
  await listen(0);
  const port = server.address().port, origin = 'http://127.0.0.1:' + port + '/';
  let p = await context.newPage();
  const click = selector => p.locator(selector).click();
  const wait = selector => p.waitForSelector(selector);
  const hidden = selector => p.waitForSelector(selector, { state: 'hidden' });
  const title = name => wait('#article h1:text-is("' + name + '")');
  const fileClick = name => click('.file-item[title$="' + name + '.md"]');
  const traverse = n => p.evaluate(n => history.go(n), n);
  const add = async () => {
    await click('#empty-add');
    await p.fill('#folder-path', folder);
    await click('#folder-form [type=submit]');
    await title('Alpha');
  };
  const snapshot = () => p.evaluate(() => ({
    url: location.href, index: history.state.readerIndex, length: history.length,
    tab: document.querySelector('.doc-tab.current')?.textContent, title: document.querySelector('#article h1')?.textContent,
    top: document.querySelector('#reading-pane').scrollTop, editing: !document.querySelector('#type-pane').hidden,
    size: document.querySelector('#type-ranges [name=size]').value
  }));
  const draft = async () => {
    await click('#type-button');
    await click('#presets button:last-child');
    await p.locator('#reading-pane').evaluate(el => el.scrollTop = 780);
  };
  const home = async () => {
    await wait('#library-home');
    assert.equal(p.url(), origin);
    assert.equal(await p.locator('#article h1,.doc-tab.current,.file-item[aria-current=true]').count(), 0);
    assert.equal(await p.locator('#home-files button').count(), 3);
  };
  await p.goto(origin);
  await add();
  assert.equal((await snapshot()).index, 1);
  await draft();
  const reading = await snapshot();
  await traverse(-1);
  await click('#confirm-cancel');
  assert.deepEqual(await snapshot(), reading);
  await traverse(-1);
  await click('#confirm-accept');
  await home();
  assert.equal((await snapshot()).index, 0);
  await p.reload();
  await home();
  await traverse(1);
  await title('Alpha');
  assert.equal((await snapshot()).index, 1);
  await p.locator('#reading-pane').evaluate(el => el.scrollTop = 320);
  await click('#article a');
  await p.waitForFunction(() => location.hash);
  const anchor = await snapshot();
  await traverse(-1);
  await p.waitForFunction(() => !location.hash);
  await traverse(1);
  await p.waitForFunction(() => location.hash);
  assert.deepEqual(await snapshot(), anchor);
  await fileClick('Beta');
  await title('Beta');
  const beta = await snapshot();
  await traverse(-1);
  await title('Alpha');
  await draft();
  const previous = await snapshot();
  await traverse(1);
  await click('#confirm-cancel');
  assert.deepEqual(await snapshot(), previous);
  await click('#type-cancel');
  await fileClick('Gamma');
  await title('Gamma');
  const branch = await snapshot();
  assert.equal(branch.index, beta.index);
  assert.equal(branch.length, beta.length);
  assert.match(branch.tab, /Gamma/);
  await click('#home-tab');
  await home();
  assert.equal(await p.getAttribute('#home-tab', 'aria-current'), 'true');
  const homeLength = (await snapshot()).length;
  await click('#home-tab');
  assert.equal((await snapshot()).length, homeLength);
  await traverse(-1);
  await title('Gamma');
  await traverse(-branch.index);
  await home();
  await click('#home-files button:first-child');
  await title('Alpha');
  const root = p.locator('.folder-row').first();
  await root.hover();
  await root.locator('.folder-remove-btn').click();
  await click('#records-submit');
  await wait('#empty-state');
  const empty = await snapshot();
  await add();
  assert.equal((await snapshot()).index, empty.index + 1);
  await traverse(-1);
  await home();
  await traverse(1);
  await title('Alpha');
  console.log('I21 initial root, reload, branch, anchors, draft, remove/re-add passed');

  const replace = async name => {
    await fs.writeFile(file + '.tmp', source(name));
    await fs.rename(file + '.tmp', file);
  };
  const scan = async () => {
    await click('#scan-open');
    await Promise.all([p.waitForResponse(r => r.url().endsWith('/api/scan')), click('#scan-run')]);
    await click('#scan-dialog .close-dialog');
  };
  const current = () => [...library.files.values()].find(f => f.path === file).id;
  await draft();
  const old = current(), before = await snapshot();
  await replace('Replacement');
  await wait('#source-change');
  const second = current();
  assert.notEqual(old, second);
  await click('#source-stay');
  await scan();
  await p.waitForResponse(r => r.url().includes('/api/library?poll=1'));
  assert(await p.isHidden('#confirm-dialog'));
  assert(await p.isHidden('#source-stay'));
  assert.equal((await snapshot()).top, before.top);
  await p.setViewportSize({ width: 375, height: 810 });
  assert(await p.locator('#source-change').evaluate(el => el.scrollWidth <= el.clientWidth));
  await p.setViewportSize({ width: 1440, height: 900 });
  await click('#source-open');
  await click('#confirm-cancel');
  await replace('Latest');
  await scan();
  const latest = current();
  assert.notEqual(latest, second);
  await wait('#source-stay');
  await p.route('**/api/document?*', route => route.abort(), { times: 1 });
  await click('#source-open');
  await click('#confirm-accept');
  await p.getByText('重试读取', { exact: true }).waitFor();
  const held = await snapshot();
  for (const key of ['title', 'url', 'top', 'size', 'editing']) assert.equal(held[key], before[key], key);
  assert.equal(library.state.progress[latest], undefined);
  assert.equal(library.state.progress[second], undefined);
  let reads = 0;
  p.on('request', r => { if (r.url().includes('/api/document?id=' + latest)) reads++; });
  await click('#source-open');
  await click('#confirm-accept');
  await title('Latest');
  await hidden('#source-change');
  assert.equal(reads, 1);
  assert.equal((await snapshot()).top, 0);
  assert.equal((await snapshot()).editing, false);
  assert.equal(new URL(p.url()).searchParams.get('doc'), latest);
  await draft();
  const gate = Promise.withResolvers();
  await p.route('**/api/preferences', async route => { await gate.promise; await route.continue(); }, { times: 1 });
  await click('#type-apply');
  await replace('DuringSave');
  await wait('#source-change');
  assert(await p.isDisabled('#source-open'));
  gate.resolve();
  await hidden('#type-pane');
  await wait('#source-open:enabled');
  await title('Latest');
  await click('#source-open');
  await title('DuringSave');
  console.log('I19 polling, manual scan, repeated replacement, read error, retry, save in flight passed');

  const disk = async () => JSON.parse(await fs.readFile(library.statePath, 'utf8')).preferences;
  library.state.preferences.futureSetting = 'keep';
  library.state.preferences.layout.customSetting = 42;
  const change = async (values, reload = true) => {
    await click('#appearance');
    const loaded = reload && p.waitForEvent('load');
    await p.evaluate(({ values, reload }) => {
      for (const [key, value] of Object.entries(values)) {
        if (key === 'fontSize') {
          const input = document.querySelector('#font-size');
          input.value = value;
          input.dispatchEvent(new Event('input'));
        } else document.querySelector('#appearance-dialog [data-' + key + '=' + value + ']').click();
      }
      if (reload) location.reload();
    }, { values, reload });
    if (reload) { await loaded; await wait('#article h1'); }
  };
  const check = async values => {
    await p.waitForFunction(v => Object.entries(v).every(([k, value]) =>
      k === 'mode' && value === 'system' ?
        document.querySelector('[data-mode="system"]').getAttribute('aria-pressed') === 'true' &&
        document.documentElement.dataset.mode === (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') :
      k === 'fontSize' ? document.querySelector('#font-size').valueAsNumber === value :
        document.documentElement.dataset[k] === value), values);
    const prefs = await disk();
    for (const [k,v] of Object.entries(values)) assert.equal(prefs[k], v, k);
    assert.equal(prefs.layout.height, 1.65);
    assert.equal(prefs.futureSetting, 'keep');
    assert.equal(prefs.layout.customSetting, 42);
  };
  for (const values of [{ mode:'dark' }, { accent:'purple' }, { fontSize:21 }]) {
    await change(values);
    await check(values);
  }
  await change({ mode:'system', accent:'slate', fontSize:22 });
  await check({ mode:'system', accent:'slate', fontSize:22 });
  const url = p.url();
  const combined = { mode:'light', accent:'rose', fontSize:20 };
  for (const values of [{ mode:'dark' }, { accent:'purple' }, { fontSize:21 }, combined]) {
    await change(values, false);
    await p.close();
    p = await context.newPage();
    await p.goto(url);
    await wait('#article h1');
    await check(values);
  }
  const writePreferences = library.preferences.bind(library);
  for (const [network, older, newer] of [
    [true, { mode:'dark' }, { mode:'light' }],
    [false, { accent:'purple' }, { accent:'rose' }],
    [true, { fontSize:23 }, { fontSize:20 }],
    [false, { mode:'dark', accent:'blue', fontSize:19 }, combined]
  ]) {
    const arrived = Promise.withResolvers(), release = Promise.withResolvers(), done = Promise.withResolvers();
    if (network) {
      // Replay the intercepted request after unload, even if Chromium has disposed of its route.
      await p.route('**/api/preferences', async route => {
        const request = route.request();
        arrived.resolve();
        await release.promise;
        const result = await context.request.post(request.url(), { data: request.postDataJSON(),
          headers: { 'x-reader-token': request.headers()['x-reader-token'] } });
        done.resolve(result.status());
        await route.abort().catch(() => {});
      }, { times:1 });
    } else {
      library.preferences = async body => {
        library.preferences = writePreferences;
        arrived.resolve();
        await release.promise;
        const result = await writePreferences(body);
        done.resolve(200);
        return result;
      };
    }
    await change(older, false);
    await arrived.promise;
    await click('#appearance-dialog .close-dialog');
    await change(newer);
    await check(combined);
    release.resolve();
    assert.equal(await done.promise, 200);
    await p.waitForResponse(r => r.url().includes('library?poll=1'));
    await check(combined);
    assert.equal(await p.textContent('#appearance-status'), '已保存');
  }
  const blocked = Promise.withResolvers(), releaseOld = Promise.withResolvers(), completed = Promise.withResolvers();
  library.preferences = async body => {
    library.preferences = writePreferences;
    blocked.resolve();
    await releaseOld.promise;
    const result = await writePreferences(body);
    completed.resolve();
    return result;
  };
  await change({ accent:'purple' }, false);
  await blocked.promise;
  await p.reload();
  await wait('#article h1');
  const confirmed = p.waitForResponse(r => r.url().endsWith('/api/preferences'));
  await change({ accent:'blue' }, false);
  await confirmed;
  await check({ accent:'blue' });
  releaseOld.resolve();
  await completed.promise;
  await check({ accent:'blue' });
  await click('#appearance-dialog .close-dialog');
  await change(combined);
  await check(combined);
  console.log('I29 delayed transport and queue entry, mode, accent, size and combined edits passed');
  const save = library.save.bind(library);
  for (const values of [{ mode:'dark' }, { accent:'blue' }, { fontSize:19 }, { ...combined, accent:'amber' }]) {
    const arrived = Promise.withResolvers(), release = Promise.withResolvers();
    let writes = 0;
    library.save = async state => {
      if (state.preferences !== library.state.preferences) { writes++; arrived.resolve(); await release.promise; }
      await save(state);
    };
    await change(values, false);
    await arrived.promise;
    const request = p.waitForRequest(r => r.url().includes('bootstrap?pendingLayout=1'));
    const reload = p.reload();
    await request;
    release.resolve();
    await reload;
    await check(values);
    assert.equal(writes, 1);
  }
  library.save = async state => {
    if (state.preferences !== library.state.preferences) throw new Error('disk full');
    await save(state);
  };
  await change({ mode:'dark' });
  await click('#appearance');
  await wait('#appearance-retry');
  assert.equal((await disk()).mode, 'light');
  library.save = save;
  await click('#appearance-retry');
  await hidden('#appearance-error:not(:empty)');
  await check({ mode:'dark' });
  await click('#appearance-dialog .close-dialog');
  await p.route('**/api/preferences', r => r.abort(), { times: 1 });
  await change({ accent:'blue' }, false);
  await wait('#appearance-retry');
  await click('#appearance-revert');
  await check({ accent:'amber' });
  await p.close();
  await stop();
  ({ server, library } = await createReader({ dataDir }));
  await listen(port);
  p = await context.newPage();
  await p.goto(url);
  await wait('#article h1');
  await check({ mode:'dark', accent:'amber', fontSize:20 });
  assert.deepEqual(errors, []);
  console.log('I20 immediate reload, close/reopen, in-flight save, failure, retry, restart passed');
} finally {
  await browser.close();
  await stop();
  await fs.rm(dataDir, { recursive:true, force:true });
}
