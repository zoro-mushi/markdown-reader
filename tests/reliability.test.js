import { randomUUID } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createReader } from '../server.js';
import { Library } from '../lib/library.js';
import { commitRestore, undoRestore, recoverRestore, pendingKey, undoKey } from '../public/restore.js';

const position = id => ({ id, anchor: 'first', quote: 'first paragraph', offset: 7, ratio: 0.68 });
const prefs = { mode: 'dark', accent: 'purple', fontSize: 20 };
const source = '# Chapter one\n\nfirst paragraph\n\nsecond paragraph\n';
async function temp(t, base = os.tmpdir()) {
  const folder = await fs.mkdtemp(path.join(base, 'reader-reliability-'));
  t.after(() => fs.rm(folder, { force: true, recursive: true }));
  return folder;
}
async function setup(t) {
  const dir = await temp(t);
  const parent = path.join(dir, 'notes'), child = path.join(parent, 'design');
  const a = path.join(child, 'A.md');
  await fs.mkdir(child, { recursive: true });
  await fs.writeFile(a, source);
  await fs.writeFile(path.join(parent, 'outside.md'), 'outside');
  const { library, server, token } = await createReader({ dataDir: dir });
  await library.addRoot(parent);
  const id = [...library.files.values()].find(f => f.path === a).id;
  await library.progress(position(id));
  const post = async (route, body) => {
    if (!server.listening) {
      await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
      t.after(() => server.close());
    }
    return fetch('http://127.0.0.1:' + server.address().port + '/api/' + route, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Reader-Token': token },
      body: JSON.stringify(body)
    });
  };
  return { dir, library, parent, child, id, a, post };
}

for (const first of ['parent', 'child']) test('I1 remove and re-add ' + first, async t => {
  const { library, parent, child, id, dir } = await setup(t);
  await library.addRoot(child);
  await library.updateHidden([id]);
  const root = library.state.roots[first === 'parent' ? 0 : 1];
  const before = structuredClone(library.state);
  const preview = await library.previewRemoval(root.id);
  assert.equal(preview.kept.length, 1);
  assert.equal(preview.lost.length, first === 'parent' ? 1 : 0);
  assert.deepEqual(library.state, before);
  await library.removeRoot(root.id, preview.signature);
  assert.equal(library.files.get(id).name, 'A.md');
  assert.equal(library.state.progress[id].ratio, 0.68);
  await assert.rejects(library.clearHistory([id]), /范围/);
  const other = library.state.roots[0];
  await library.removeRoot(other.id);
  assert.equal(library.archived().length, 2);
  const fresh = await new Library(dir).init();
  await fresh.addRoot(parent);
  assert.equal(fresh.files.size, 2);
  assert.equal(fresh.files.get(id).name, 'A.md');
  assert.equal(fresh.state.progress[id].ratio, 0.68);
  assert.deepEqual(fresh.state.hiddenFiles, [id]);
  assert.equal(fresh.state.lastDocument, id);
});

test('I1 stale impact cannot remove a changed group', async t => {
  const { library, child } = await setup(t);
  const root = library.state.roots[0];
  const { signature } = await library.previewRemoval(root.id);
  await library.addRoot(child);
  await assert.rejects(library.removeRoot(root.id, signature), /范围已变化/);
  assert.equal(library.state.roots.length, 2);
});

for (const step of ['writeFile', 'rename']) {
  for (const route of ['roots', 'roots/remove', 'preferences', 'progress']) {
    test('I2 ' + route + ' fails at ' + step + ', unrelated save and restart', async t => {
      const { library, child, post, id, dir } = await setup(t);
      const data = { roots: { path: child }, 'roots/remove': { id: library.state.roots[0].id },
        preferences: prefs, progress: { ...position(id), ratio: 0.2 } }[route];
      const disk = () => fs.readFile(library.statePath, 'utf8');
      const raw = await disk(), before = structuredClone(library.state), version = library.version;
      const original = fs[step];
      const stub = t.mock.method(fs, step, async (...args) => {
        if (args[0] === library.statePath + '.tmp') throw new Error('injected');
        return original(...args);
      });
      assert.equal((await post(route, data)).status, 400);
      stub.mock.restore();
      assert.equal(await disk(), raw);
      assert.deepEqual(library.state, before);
      assert.equal(library.version, version);
      assert(library.files.has(id));
      if (route === 'preferences') await library.updateHidden([id]);
      else await library.preferences(prefs);
      const fresh = await new Library(dir).init();
      assert.deepEqual(fresh.state.roots, before.roots);
      assert.deepEqual(fresh.state.progress, before.progress);
      assert.deepEqual(fresh.state.preferences, route === 'preferences' ? before.preferences : prefs);
      assert.equal((await post(route, data)).status, 200);
      assert.equal(library.state.roots.length, route === 'roots/remove' ? 0 : route === 'roots' ? 2 : 1);
      assert.equal(library.state.progress[id].ratio, route === 'progress' ? 0.2 : 0.68);
      assert.deepEqual(library.state.preferences, prefs);
    });
  }
}

test('I2 in-flight changes stay private and concurrent queued saves compose after failure', async t => {
  const { library, child, id, dir } = await setup(t);
  const entered = Promise.withResolvers(), resume = Promise.withResolvers();
  const save = library.save.bind(library);
  t.mock.method(library, 'save', async state => {
    if (!state.roots.length) { entered.resolve(); await resume.promise; throw new Error('injected'); }
    await save(state);
  });
  const removal = library.removeRoot(library.state.roots[0].id);
  await entered.promise;
  const jobs = [library.preferences(prefs), library.addRoot(child), library.progress({ ...position(id), ratio: 0.9 })];
  assert.equal(library.snapshot().roots.length, 1);
  assert.equal(library.state.preferences.mode, 'light');
  resume.resolve();
  await assert.rejects(removal, /injected/);
  await Promise.all(jobs);
  const fresh = await new Library(dir).init();
  assert.equal(fresh.state.roots.length, 2);
  assert.equal(fresh.state.progress[id].ratio, 0.9);
  assert.deepEqual(fresh.state.preferences, prefs);
});

for (const reverse of [true, false]) test('I3 rename plus replacement, reversed=' + reverse, async t => {
  const { library, child, id, a } = await setup(t);
  const b = path.join(child, 'B.md');
  await fs.rename(a, b);
  await fs.writeFile(a, 'completely new file');
  const readdir = fs.readdir;
  t.mock.method(fs, 'readdir', async (...args) => {
    const rows = await readdir(...args);
    return reverse ? rows.reverse() : rows;
  });
  await library.scan();
  assert.equal(library.files.get(id).path, b);
  const fresh = [...library.files.values()].find(f => f.path === a);
  assert.notEqual(fresh.id, id);
  assert.equal((await library.document(fresh.id)).progress, null);
  assert.equal((await library.document(id)).progress.ratio, 0.68);
  assert.equal(library.scanInfo.pending.length, 0);
});

test('I3 atomic edit, same-volume move, ambiguous replacement and manual association', async t => {
  const { library, parent, id, a, dir } = await setup(t);
  const tmp = a + '.tmp';
  await fs.writeFile(tmp, source + '\nnew line');
  await fs.rename(tmp, a);
  await library.scan();
  assert.equal(library.files.get(id).path, a);
  const moved = path.join(parent, 'moved.md');
  await fs.rename(a, moved);
  await library.scan();
  assert.equal(library.files.get(id).path, moved);
  await fs.writeFile(tmp, 'totally unrelated');
  await fs.rename(tmp, moved);
  await library.scan();
  assert(!library.files.has(id));
  const candidate = library.scanInfo.pending[0].candidates[0];
  assert.notEqual(candidate.id, id);
  assert.equal((await library.document(candidate.id)).progress, null);
  const fresh = await new Library(dir).init();
  assert.equal(fresh.scanInfo.pending[0].id, id);
  await assert.rejects(fresh.associate({ id, candidate: candidate.id, revision: 'stale' }), /变化/);
  await fresh.associate({ id, candidate: candidate.id, revision: candidate.revision });
  assert.equal(fresh.files.get(id).path, moved);
  assert.equal(fresh.scanInfo.pending.length, 0);
  assert.equal((await fresh.document(id)).progress.ratio, 0.68);
});

test('I3 real cross-volume copy and missing original', { skip: !process.env.READER_SECOND_VOLUME }, async t => {
  const { library, id, a } = await setup(t);
  const folder = await temp(t, process.env.READER_SECOND_VOLUME);
  assert.notEqual((await fs.stat(folder)).dev, (await fs.stat(a)).dev);
  await fs.copyFile(a, path.join(folder, 'copy.md'));
  await library.addRoot(folder);
  const copy = [...library.files.values()].find(f => f.name === 'copy.md');
  assert.notEqual(copy.id, id);
  assert.equal((await library.document(copy.id)).progress, null);
  await fs.unlink(a);
  await library.scan();
  assert.equal(library.scanInfo.pending[0].candidates[0].id, copy.id);
  assert.equal(library.state.progress[id].ratio, 0.68);
});

function fixture() {
  const db = new Map([['a', '[0]']]);
  const storage = { getItem: k => db.get(k) ?? null, removeItem: k => db.delete(k),
    setItem(k, v) { if (k === this.fail) throw new Error('quota'); db.set(k, v); } };
  const commit = n => commitRestore(storage, [{ key: 'a', after: '[' + n + ']' }, { key: 'b', after: '[' + n + ']' }], new Map(db));
  commit(1);
  return { db, storage, commit };
}

for (const key of [pendingKey, 'b', undoKey]) test('I4 failed second merge preserves first undo at ' + key, () => {
  const { db, storage, commit } = fixture();
  const first = new Map(db);
  storage.fail = key;
  assert.throws(() => commit(2), /备份失败|空间不足/);
  assert.deepEqual(db, first);
  storage.fail = '';
  undoRestore(storage, () => {});
  assert.deepEqual(db, new Map([['a', '[0]']]));
});

test('I4 interrupted partial merge, committed merge and subsequent edit', () => {
  const { db, storage, commit } = fixture();
  const first = new Map(db);
  const snapshots = [];
  const set = storage.setItem;
  storage.setItem = (key, value) => { set.call(storage, key, value); snapshots.push(new Map(db)); };
  commit(2);
  storage.setItem = set;
  const final = new Map(db);
  for (const snapshot of snapshots) {
    db.clear();
    for (const [k, v] of snapshot) db.set(k, v);
    recoverRestore(storage, () => {});
    assert.deepEqual(db, snapshot.get(undoKey) === first.get(undoKey) ? first : final);
  }
  db.set('b', '[3]');
  assert.throws(() => undoRestore(storage, () => {}), /阻止撤销/);
  assert.equal(db.get('a'), '[2]');
  db.set('b', '[2]');
  undoRestore(storage, () => {});
  assert.equal(db.get('a'), '[1]');
  assert.equal(db.get('b'), '[1]');
  assert(!db.has(undoKey));
});

test('I3 old library without hashes keeps IDs, progress and unknown fields', async t => {
  const { dir, library, id } = await setup(t);
  const raw = JSON.parse(await fs.readFile(library.statePath, 'utf8'));
  const { path: filename, identity } = raw.documents[id];
  raw.documents[id] = { path: filename, identity, extension: 9 };
  raw.progress[id].future = 7;
  raw.preferences.layout = { kind: 'future' };
  await fs.writeFile(library.statePath, JSON.stringify(raw));
  const fresh = await new Library(dir).init();
  assert(fresh.files.has(id));
  await fresh.progress({ ...position(id), ratio: 0.74 });
  await fresh.preferences({ ...prefs, layout: { width: 800, gap: 10, height: 1.6, font: 'song' } });
  const state = JSON.parse(await fs.readFile(fresh.statePath, 'utf8'));
  assert.equal(state.documents[id].extension, 9);
  assert.equal(state.progress[id].future, 7);
  assert.equal(state.preferences.layout.kind, 'future');
});

test('I4 legacy undo snapshot, interrupted undo and unrelated edits', () => {
  const { storage, db } = fixture();
  const journal = JSON.parse(db.get(undoKey)).journal;
  db.set(undoKey, JSON.stringify(journal));
  db.set(pendingKey, JSON.stringify({ undo: true }));
  db.set('a', '[0]');
  db.set('b', '[42]');
  recoverRestore(storage, () => {});
  assert.equal(db.get('a'), '[1]');
  assert.equal(db.get('b'), '[42]');
  assert.throws(() => undoRestore(storage, () => {}), /阻止撤销/);
  db.set('b', '[1]');
  undoRestore(storage, () => {});
  assert.deepEqual(db, new Map([['a', '[0]']]));
});

const template = '# 项目周报\n\n## 本周进展\n\n';
const intro = Array.from({ length: 180 }, (_, i) => '通用介绍段落 ' + i).join('\n') + '\n';
for (const [name, before, after] of [
  ['two headings', '前端构建'.repeat(500), '后端服务'.repeat(500)],
  ['short', '甲', '乙'],
  ['long shared intro', intro + '本周发布', intro + '下周调研'],
  ['template only', '', '']
]) test('I7 independent replacement: ' + name, async t => {
  const { library, id, a, dir } = await setup(t);
  await fs.writeFile(a, template + before);
  await library.scan();
  assert(library.files.has(id));
  await library.progress({ ...position(id), ratio: .82 });
  await fs.writeFile(a + '.tmp', template + after);
  await fs.rename(a + '.tmp', a);
  await library.scan();
  const candidate = library.scanInfo.pending.find(r => r.id === id).candidates[0];
  assert.notEqual(candidate.id, id);
  assert.equal(library.state.progress[candidate.id], undefined);
  const fresh = await new Library(dir).init();
  assert.equal(fresh.scanInfo.pending[0].candidates[0].id, candidate.id);
  assert.equal(fresh.state.progress[id].ratio, .82);
});

for (const action of ['link', 'separate']) test('I8 switch, restart and split after ' + action, async t => {
  const { library, id, a, dir, child } = await setup(t);
  const original = path.join(child, 'original.md');
  await library.progress({ ...position(id), ratio: .82 });
  await fs.rename(a, a + '.bak');
  await fs.writeFile(a, template + 'new');
  await library.scan();
  const { id: b, revision } = library.scanInfo.pending[0].candidates[0];
  const request = { id, candidate: b, revision, action };
  const { stamp } = library.recordDetails([id, b]);
  await library.progress({ ...position(b), ratio: .29 });
  await assert.rejects(library.associate({ ...request, stamp }), /变化/);
  request.stamp = library.recordDetails([id, b]).stamp;
  const save = library.save;
  library.save = async () => { throw new Error('disk full'); };
  await assert.rejects(library.associate(request), /disk full/);
  library.save = save;
  assert(library.files.has(b));
  assert.equal((await new Library(dir).init()).scanInfo.pending[0].id, id);
  await library.associate(request);
  const active = action === 'link' ? id : b;
  const fresh = await new Library(dir).init();
  assert.equal(fresh.scanInfo.pending.length, 0);
  assert.equal(fresh.files.get(active).path, a);
  for (let i = 0; i < 2; i++) {
    const held = fresh.scanInfo.retained[0];
    await fresh.associate({ id: held.id, candidate: held.active, revision: held.revision, action: 'switch' });
    assert.equal(fresh.files.get(held.id).path, a);
    assert.equal(fresh.state.progress[held.id].ratio, held.id === b ? .29 : .82);
  }
  await fresh.progress({ ...position(active), ratio: .91 });
  await fs.rename(a + '.bak', original);
  await fresh.scan();
  const restart = await new Library(dir).init();
  const held = restart.scanInfo.retained[0];
  assert.equal(held.returned.path, original);
  await restart.progress({ ...position(held.returned.id), ratio: .13 });
  await restart.associate({ id: held.id, candidate: held.active, revision: held.revision,
    action: 'split', returned: held.returned.id });
  const final = await new Library(dir).init();
  assert.equal(final.files.get(id).path, original);
  assert.equal(final.files.get(b).path, a);
  assert.equal(final.state.progress[id].ratio, active === id ? .91 : .82);
  assert.equal(final.state.progress[b].ratio, active === b ? .91 : .29);
  assert.equal(final.state.progress[final.scanInfo.retained[0].id].ratio, .13);
});

test('I9 receipts survive restart and retries skip re-added files and newer progress', async t => {
  const { library, dir, child, id, post } = await setup(t);
  await library.removeRoot(library.state.roots[0].id);
  const entries = library.archived().map(d => [d.id, d.stamp]);
  const request = { operation: randomUUID(), entries };
  const other = entries.find(([value]) => value !== id)[0];
  await library.addRoot(child);
  assert.equal((await post('history/status', request)).status, 200);
  const { receipt } = await (await post('history/clear', request)).json();
  assert.deepEqual(receipt.removed, [other]);
  assert(library.files.has(id));
  await library.removeRoot(library.state.roots[0].id);
  const fresh = await new Library(dir).init();
  assert.deepEqual(fresh.historyStatus(request).receipt, receipt);
  assert.deepEqual(await fresh.clearHistory(null, request), receipt);
  assert(fresh.state.documents[id]);
  await assert.rejects(fresh.clearHistory(null, { ...request, entries: entries.slice(0, 1) }), /范围/);
  const next = { operation: randomUUID(), entries: fresh.archived().map(d => [d.id, d.stamp]) };
  await fresh.progress({ ...position(id), ratio: .91 });
  assert.deepEqual((await fresh.clearHistory(null, next)).removed, []);
  assert.equal(fresh.state.progress[id].ratio, .91);
});

const report = (body, instructions = '请填写项目名称、负责人及当前状态。') =>
  [template, instructions, '本周完成事项及后续安排如下。', body, '如有风险，请在周五的例会上提出。', '此报告仅供项目组内部使用。'].join('\n\n');

const form = (rows = '| | | |', year = 2026) =>
  ['# ' + year + ' 年度项目进度表', '', '| 负责人 | 工作内容 | 状态 |', '| :--- | --- | ---: |',
    rows, '', '填表后统一交由项目经理复核。'].join('\n');
const filled = '| 陈宁 | 修复导入 | 已完成 |';
for (const action of ['separate', 'link']) test('I17 older pair with an inaccessible earlier record: ' + action, async t => {
  const { library, dir, a, id } = await setup(t);
  const first = library.state.documents[id];
  await fs.rename(a, a + '.A');
  await fs.writeFile(a, report('迁移仓库'));
  await library.scan();
  const b = library.scanInfo.pending[0].candidates[0].id;
  await library.progress({ ...position(b), ratio: .29 });
  // Recreate a legacy state with only B and C participating in the decision.
  delete library.state.documents[id];
  await fs.rename(a, a + '.B');
  await fs.writeFile(a, report('优化检索'));
  await library.scan();
  const { id: c, revision } = library.scanInfo.pending[0].candidates[0];
  await library.associate({ id: b, candidate: c, action, revision });
  await library.save({ ...library.state, documents: { [id]: first, ...library.state.documents } });
  const fresh = await new Library(dir).init();
  const group = fresh.scanInfo.groups[0];
  assert.deepEqual(group.ids, [id, b, c]);
  assert.deepEqual(group.active, [action === 'link' ? b : c]);
  assert.equal(fresh.scanInfo.retained.length, 0);
  assert.equal(fresh.recovery({ group: group.id }).records[0].unresolved, true);
  assert.equal(fresh.state.progress[id].ratio, .68);
  await fs.rename(a + '.A', a + '-original.md');
  await fs.rename(a + '.B', a + '-second.md');
  await fresh.scan();
  const query = { group: group.id, restore: true };
  await fresh.recover({ ...query, stamp: fresh.recovery(query).stamp });
  assert.equal(fresh.files.get(id).path, a + '-original.md');
  assert.equal(fresh.files.get(b).path, a + '-second.md');
  assert.equal(fresh.files.get(c).path, a);
});
const nextRow = '| 林青 | 迁移仓库 | 进行中 |';
for (const [name, before, after] of [
  ['identical blank', form(), form()],
  ['year change', form(), form(undefined, 2027) + '\n已立项。'],
  ['first entry', form(), form(filled)],
  ['placeholders', form('| — | 待填写 | TBD |'), form('| — | 待填写 | TBD |')],
  ['replace all data', form(filled), form(nextRow)],
  ['unrelated prose and shared first row', form(filled) + '\n旧项目', form(filled + '\n' + nextRow) + '\n新项目'],
  ['numbered empty rows', '序号 | 任务\n---|---\n1 | ___', '序号 | 任务\n---|---\n1 | ___'],
  ['without outer pipes', '人员 | 任务\n---|---\n待填 | ___', '人员 | 任务\n---|---\n待填 | ___']
]) test('I18 independent table: ' + name, async t => {
  const { library, dir, id, a } = await setup(t);
  await fs.writeFile(a, before);
  await library.scan();
  await fs.writeFile(a + '.tmp', after);
  await fs.rename(a + '.tmp', a);
  await library.scan();
  const fresh = await new Library(dir).init();
  const item = fresh.scanInfo.pending.find(r => r.id === id);
  const candidate = item.candidates[0].id;
  assert.notEqual(candidate, id);
  assert.equal(fresh.state.progress[id].ratio, .68);
  assert.equal(fresh.state.progress[candidate], undefined);
  const preview = await fresh.excerpt(candidate, id);
  assert.match(preview.table, /表头/);
  if (name === 'year change') assert.match(preview.excerpt, /已立项/);
  if (name === 'replace all data') assert.match(preview.excerpt, /迁移仓库/);
});

test('I18 actual data survives direct edits and atomic append, including old cached evidence', async t => {
  const { library, dir, id, a } = await setup(t);
  await fs.writeFile(a, form(filled));
  await library.scan();
  delete library.state.documents[id].body.table;
  await library.save(library.state);
  const fresh = await new Library(dir).init();
  assert.equal(fresh.state.documents[id].body.table.count, 1);
  await fs.writeFile(a + '.tmp', form(filled + '\n' + nextRow));
  await fs.rename(a + '.tmp', a);
  await fresh.scan();
  assert.equal(fresh.files.get(id).path, a);
  assert.equal(fresh.state.progress[id].ratio, .68);
  assert.equal(fresh.scanInfo.pending.length, 0);
  assert(!JSON.stringify(fresh.state.documents[id]).includes('迁移仓库'));
});

for (const first of ['A', 'B']) for (const separate of [true, false]) for (const read of [true, false]) {
  test('I17 delayed ' + first + ', separate=' + separate + ', C progress=' + read, async t => {
    const { library, dir, id, a, child } = await setup(t);
    await library.progress({ ...position(id), ratio: .82 });
    async function replace(name, content) {
      await fs.rename(a, a + '.' + name);
      await fs.writeFile(a, content);
      await library.scan();
      return [...library.files.values()].find(f => f.path === a).id;
    }
    const b = await replace('A', report('迁移仓库'));
    await library.progress({ ...position(b), ratio: .29 });
    const c = await replace('B', form(filled));
    if (read) await library.progress({ ...position(c), ratio: .46 });
    const group = library.scanInfo.groups[0].id;
    const owner = first === 'A' ? id : b, other = first === 'A' ? b : id;
    const request = { group, id: owner, candidate: c, separate };
    const plan = library.recovery(request);
    assert.deepEqual(plan.records.filter(r => r.unresolved).map(r => r.id), [id, b]);
    await library.recover({ ...request, stamp: plan.stamp });
    await library.scan();
    const fresh = await new Library(dir).init();
    assert.deepEqual(fresh.recovery({ group }).records.filter(r => r.unresolved).map(r => r.id), [other]);
    const target = separate ? c : owner;
    assert.equal(fresh.files.get(target).path, a);
    const change = { group, id: other, candidate: target };
    const stale = fresh.recovery(change).stamp;
    await fresh.progress({ ...position(target), ratio: .91 });
    await assert.rejects(fresh.recover({ ...change, stamp: stale }), /变化/);
    await fresh.recover({ ...change, stamp: fresh.recovery(change).stamp });
    assert.equal(fresh.files.get(other).path, a);
    await fs.rename(a, a + '.C');
    await fresh.scan();
    assert.equal(fresh.recovery({ group }).records.length, 3);
    const paths = ['A','B','C'].map(name => path.join(child, name + '-returned.md'));
    for (const [i, name] of ['A','B','C'].entries()) await fs.rename(a + '.' + name, paths[i]);
    await fresh.scan();
    const restore = { group, restore: true };
    await fresh.recover({ ...restore, stamp: fresh.recovery(restore).stamp });
    const final = await new Library(dir).init();
    for (const [i, key] of [id, b, c].entries()) {
      assert.equal(final.files.get(key).path, paths[i]);
      assert.equal(final.state.progress[key]?.ratio, key === target ? .91 : [.82, .29, read ? .46 : undefined][i]);
    }
  });
}

for (const [name, before, after] of [
  ['boilerplate', report('修复导入'), report('迁移仓库')],
  ['long preamble', report('修复导入', intro), report('迁移仓库', intro)],
  ['several answers', report('导入\n校验\n测试'), report('迁移\n备份\n存档')],
  ['empty form', report('修复导入'), report('')],
  ['unchanged empty prompts', report(''), report('')],
  ['empty prompts filled in', report(''), report('一')],
  ['titles only', template, template]
]) test('I12 independent: ' + name, async t => {
  const { library, a, dir, id } = await setup(t);
  await fs.writeFile(a, before);
  await library.scan();
  await library.progress({ ...position(id), ratio: .82 });
  await fs.writeFile(a + '.tmp', after);
  await fs.rename(a + '.tmp', a);
  await library.scan();
  const candidate = library.scanInfo.pending.find(r => r.id === id).candidates[0];
  assert.notEqual(candidate.id, id);
  if (name === 'boilerplate' || name === 'long preamble') assert.equal((await library.excerpt(candidate.id, id)).excerpt, '迁移仓库');
  const restart = await new Library(dir).init();
  assert.equal(restart.scanInfo.pending[0].id, id);
  assert.equal(restart.state.progress[id].ratio, .82);
  assert.equal(restart.state.progress[candidate.id], undefined);
});

test('I12 edits and atomic insertion preserve complete earlier prose', async t => {
  const { library, a, id } = await setup(t);
  for (const content of [report('修复导入'), report('修复导入', intro)]) {
    await fs.writeFile(a, content);
    await library.scan();
    const next = content.includes(intro) ? content + '\n\n补充验收' : content.replace('修复导入', '修复导入\n补充验收');
    await fs.writeFile(a + '.tmp', next);
    await fs.rename(a + '.tmp', a);
    await library.scan();
    assert.equal(library.files.get(id).path, a);
    assert.equal(library.state.progress[id].ratio, .68);
  }
});

for (const action of ['link', 'separate']) test('I13 replacement chain, missing target, returns and restart: ' + action, async t => {
  const { library, a, id, dir, child } = await setup(t);
  const move = async name => fs.rename(a, a + '.' + name);
  await library.progress({ ...position(id), ratio: .82 });
  await move('A');
  await fs.writeFile(a, report('迁移仓库'));
  await library.scan();
  const { id: b, revision } = library.scanInfo.pending[0].candidates[0];
  await library.progress({ ...position(b), ratio: .29 });
  await library.associate({ id, candidate: b, revision, action });
  await move('B');
  if (action === 'separate') {
    await library.scan();
    assert.equal(library.scanInfo.groups[0].active.length, 0);
    assert.deepEqual(new Set(library.scanInfo.groups[0].ids), new Set([id, b]));
  }
  await fs.writeFile(a, report('优化检索'));
  await library.scan();
  const group = library.scanInfo.groups[0].id;
  const c = library.scanInfo.groups[0].active[0];
  const plan = (lib, values) => {
    const query = { group, ...values };
    return { ...query, stamp: lib.recovery(query).stamp };
  };
  const query = { id, candidate: c };
  const stale = plan(library, query);
  if (action === 'link') {
    await library.progress({ ...position(c), ratio: .46 });
    await assert.rejects(library.recover(stale), /变化/);
  }
  const save = library.save;
  library.save = async () => { throw new Error('disk full'); };
  await assert.rejects(library.recover(plan(library, query)), /disk full/);
  library.save = save;
  assert(library.files.has(c));
  const restart = await new Library(dir).init();
  assert(restart.files.has(c));
  await restart.recover(plan(restart, query));
  assert.equal(restart.files.get(id).path, a);
  await restart.progress({ ...position(id), ratio: .91 });
  await move('C');
  await fs.writeFile(a, report('整理手册'));
  await restart.scan();
  const d = restart.scanInfo.groups[0].active[0];
  assert.equal(new Set([id, b, c, d]).size, 4);
  assert.equal(restart.scanInfo.groups[0].ids.length, 4);
  const originals = [[b, 'B'], [id, 'A'], [c, 'C']];
  if (action === 'separate') originals.reverse();
  for (const [owner, key] of originals) {
    const original = path.join(child, key + '-original.md');
    await fs.rename(a + '.' + key, original);
    await restart.scan();
    const temp = restart.scanInfo.groups[0].returned[0];
    await restart.progress({ ...position(temp), ratio: .11 });
    await restart.recover(plan(restart, { restore: true }));
    assert.equal(restart.files.get(owner).path, original);
    assert(restart.scanInfo.groups[0].ids.includes(temp));
    assert.equal(restart.state.progress[temp].ratio, .11);
  }
  const final = await new Library(dir).init();
  assert.equal(final.state.progress[id].ratio, .91);
  assert.equal(final.state.progress[b].ratio, .29);
  assert.equal(final.state.progress[c]?.ratio, action === 'link' ? .46 : undefined);
  assert.equal(final.files.get(d).path, a);
  assert.deepEqual(new Set(final.scanInfo.groups[0].active), new Set([id, b, c, d]));
  assert.equal(await fs.readFile(a, 'utf8'), report('整理手册'));
  assert.equal(await fs.readFile(final.files.get(id).path, 'utf8'), source);
});

const directions = '本表用于记录本年度工作，所有填写人请在十二月底前完成填写。\n填报完成后交由所在部门统一归档，电子版和纸质版内容须一致。';
const targets = '| 序号 | 指标 | 年度目标 |\n|---|---|---|\n|1|营收| |\n|2|成本| |';
for (const [name, body, addition, keep] of [
  ['instructions', directions, '完成新工厂验收。', false],
  ['long instructions', '统计口径以本部门年末数据为准，填写完成后请及时归档。\n'.repeat(80), '新增成果', false],
  ['fixed metric labels', targets, '|3|利润|500万|', false],
  ['example row', form('| 示例 | 演示任务 | 已完成 |').split('\n\n填表')[0], nextRow, false],
  ['real targets', targets.replace('营收| ', '营收|2000万'), '|3|利润|500万|', true],
  ['actual prose', '一期已移交三栋厂房，二期还在建设。\n现场检查确认设备符合验收标准。', '完成交付。', true]
]) test('I22 annual replacement: ' + name, async t => {
  const { library, a, dir, id } = await setup(t);
  await fs.writeFile(a, '# 2025 工作计划\n\n' + body);
  await library.scan();
  await fs.writeFile(a + '.tmp', '# 2026 工作计划\n\n' + body + '\n' + addition);
  await fs.rename(a + '.tmp', a);
  await library.scan();
  const fresh = await new Library(dir).init();
  assert.equal(fresh.files.has(id), keep);
  assert.equal(fresh.state.progress[id].ratio, .68);
  if (keep) return;
  const candidate = fresh.scanInfo.pending.find(r => r.id === id).candidates[0].id;
  assert.equal(fresh.state.progress[candidate], undefined);
  assert((await fresh.excerpt(candidate, id)).excerpt.includes(addition.includes('|') ? addition.split('|')[2].trim() : addition));
});

const prompts = ['填报要求：每年年末汇总，交由部门负责人复核。', '统计口径以本部门年末数据为准。'];
const indicators = '| 序号 | **指标** | 年度目标 |\n|---|---|---|\n|1|**营收**|**待填写**|\n|2|成本|—|';
const plan = (body, year = 2025) => '# ' + year + ' 年度计划\n\n' + body;
for (const [name, before, after, keep = false] of [
  ...['plain', 'quote', 'bullet', 'ordered', 'bold', 'nested'].map((name, index) => {
    const text = prompts.map((line, j) => [line, '> ' + line, '- ' + line, (j + 1) + '. ' + line,
      '**' + line + '**', '> - **' + line.slice(0, 4) + '**' + line.slice(4)][index]).join('\n');
    return [name, plan(text), plan(text + '\n\n## 主要成果\n新厂验收完成。', 2026)];
  }),
  ...[targets, indicators, indicators.replace('**营收**', '**示例项目**').replace('**待填写**', '100')].map((value, i) =>
    ['metrics ' + i, plan(value), plan(value + '\n|3|利润|500万|', 2026)]),
  ['format prose', plan('一期已移交。\n设备已验收。'), plan('> **一期已移交。**\n> 设备已验收。'), true],
  ['format table', plan(targets.replace('营收| ', '营收|600')), plan(indicators.replace('**待填写**','**600**')), true],
  ['formatted append', plan(targets.replace('营收| ', '营收|600')), plan(indicators.replace('**待填写**','**600**') + '\n|3|利润|500万|'), true],
  ['code', plan('~~~md\n**验收**\n~~~'), plan('~~~md\n验收\n~~~')],
  ['escape', plan('\\*验收\\*'), plan('*验收*')],
  ['number', plan('完成交付\n目标 12'), plan('完成交付\n目标 120')],
  ['answer', plan('填报要求：请核对\n**实际完成**'), plan('填报要求：请核对\n未完成')]
]) test('I27 Markdown evidence: ' + name, async t => {
  const { library, dir, id, a } = await setup(t);
  await fs.writeFile(a, before);
  await library.scan();
  assert(library.files.has(id));
  await fs.writeFile(a + '.tmp', after);
  await fs.rename(a + '.tmp', a);
  await library.scan();
  const fresh = await new Library(dir).init();
  assert.equal(fresh.files.has(id), keep);
  assert.equal(fresh.state.progress[id].ratio, .68);
  if (!keep) {
    const candidate = fresh.scanInfo.pending.find(item => item.id === id).candidates[0].id;
    assert.equal(fresh.state.progress[candidate], undefined);
    const preview = await fresh.excerpt(candidate, id);
    if (after.includes('新厂验收')) assert.match(preview.excerpt, /新厂验收/);
    if (after.includes('500万')) assert.match(preview.excerpt, /500万/);
  }
});

test('I27 legacy digests refresh in place, or require review when the original is missing', async t => {
  const { library, dir, id, a } = await setup(t);
  const original = plan(prompts.map(line => '> ' + line).join('\n'));
  await fs.writeFile(a, original);
  await library.scan();
  const legacy = { ...library.state.documents[id].body, evidenceVersion: 2, emptyForm: false };
  library.state.documents[id].body = legacy;
  await library.save(library.state);
  const refreshed = await new Library(dir).init();
  assert.equal(refreshed.state.documents[id].body.evidenceVersion, 4);
  assert(refreshed.state.documents[id].body.emptyForm);
  assert.equal(refreshed.state.progress[id].ratio, .68);
  refreshed.state.documents[id].body = legacy;
  await refreshed.save(refreshed.state);
  await fs.rename(a, a + '.old');
  await fs.writeFile(a, original + '\n\n新增成果');
  const missing = await new Library(dir).init();
  const candidate = missing.scanInfo.pending.find(entry => entry.id === id).candidates[0].id;
  assert.notEqual(id, candidate);
  assert.equal(missing.state.progress[candidate], undefined);
  assert.equal(missing.state.progress[id].ratio, .68);
  assert(!JSON.stringify(missing.state.documents).includes('新增成果'));
});

const mixedBody = '本期验收通过。\n第二批设备全部交付。\n\n' + targets;
for (const [name, before, after, keep = false] of [
  ...[prompts.join('\n').replace('填报要求', '[填报要求](guide.md)'), prompts.join('\n').replace('，', '，\n'),
    targets.replace('指标', '指标名称（必填）'), targets.replace('指标', '考核项目'),
    indicators.replace('待填写', '待填写…')].map((body, i) =>
      ['directions and labels ' + i, plan(body), plan(body + (body.startsWith('|') ? '\n|3|利润|500万|' : '\n\n新厂验收完成。'), 2026)]),
  ['format with blank table', plan(mixedBody), plan(mixedBody.replace('本期验收通过。', '**本期验收通过。**')), true],
  ['blank table only', plan(targets), plan(targets)],
  ['link target changed', plan('[验收报告](one.md)'), plan('[验收报告](two.md)')]
]) test('I32 mixed Markdown: ' + name, async t => {
  const { library, dir, id, a } = await setup(t);
  await fs.writeFile(a, before);
  await library.scan();
  await fs.writeFile(a + '.tmp', after);
  await fs.rename(a + '.tmp', a);
  await library.scan();
  const fresh = await new Library(dir).init();
  const active = [...fresh.files.values()].find(file => file.path === a);
  assert.equal(active.id === id, keep);
  assert.equal(fresh.state.progress[id].ratio, .68);
  if (!keep) {
    assert.equal(fresh.state.progress[active.id], undefined);
    assert(fresh.scanInfo.pending.some(r => r.id === id));
  }
});

test('I33 replacing the file during a read must not expose new text under the old ID', async t => {
  const { library, a, id } = await setup(t);
  await fs.writeFile(a + '.tmp', '# New document\n\nUnrelated');
  const open = fs.open;
  const stub = t.mock.method(fs, 'open', async (file, ...args) => {
    const handle = await open(file, ...args);
    if (file === a) {
      const read = handle.readFile.bind(handle);
      handle.readFile = async () => {
        await fs.rename(a, a + '.bak');
        await fs.rename(a + '.tmp', a);
        return read();
      };
    }
    return handle;
  });
  await assert.rejects(library.document(id), /变化/);
  stub.mock.restore();
  await library.scan();
  const fresh = [...library.files.values()].find(file => file.path === a);
  assert.notEqual(fresh.id, id);
  assert.equal((await library.document(fresh.id)).progress, null);
});
