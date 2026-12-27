import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { Library } from '../lib/library.js';
import { commitRestore, undoKey, undoRestore } from '../public/restore.js';
import { backupFrom, previewBackup } from '../public/learning-backup.js';

async function sandbox(t) {
  const tmp = await fs.mkdtemp(path.join(tmpdir(), 'reader-scope-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));
  return new Library(tmp).init();
}

test('Legacy preferences stay intact until layout is applied; invalid sizes cannot overwrite them', async t => {
  const library = await sandbox(t);
  const legacy = { mode: 'dark', accent: 'purple', fontSize: 21 };
  await library.preferences(legacy);
  assert.deepEqual(library.state.preferences, legacy);
  const layout = { font: 'song', width: 800, height: 2.1, gap: 24 };
  await library.preferences({ ...legacy, layout });
  await library.preferences({ ...legacy, accent: 'rose' });
  await assert.rejects(library.preferences({ ...legacy, layout: { ...layout, height: -1 } }));
  assert.deepEqual((await new Library(library.dataDir).init()).state.preferences, { ...legacy, accent: 'rose', layout });
  await assert.rejects(library.preferences({ ...legacy, layout: { ...layout, width: 3841 } }));
  await assert.rejects(library.preferences({ ...legacy, layout: { ...layout, widthMode: 'invalid' } }));
  await library.preferences({ ...legacy, layout: { ...layout, width: 3840, widthMode: 'fixed' } });
  assert.equal(library.state.preferences.layout.width, 3840);
});

test('Queued preference patches merge against disk state and reject stale draft sizes atomically', async t => {
  const library = await sandbox(t);
  library.state.preferences.future = { key: 1 };
  library.state.preferences.layout = { font: 'sans', height: 1.65, gap: 12, width: 800, future: 2 };
  const [,, conflict] = await Promise.all([
    library.preferences({ changes: { fontSize: 20, layout: { font: 'song', height: 2.1 } }, expectedFontSize: 18 }),
    library.preferences({ changes: { mode: 'dark', layout: { widthMode: 'fill' } } }),
    library.preferences({ changes: { fontSize: 16, layout: { gap: 32 } }, expectedFontSize: 18 })
  ]);
  assert.equal(conflict.conflict, true);
  const expected = { mode: 'dark', accent: 'blue', fontSize: 20, future: { key: 1 },
    layout: { font: 'song', height: 2.1, gap: 12, width: 800, widthMode: 'fill', future: 2 } };
  assert.deepEqual(conflict.preferences, expected);
  await assert.rejects(library.preferences({ changes: { accent: 'rose', layout: { gap: 33 } } }));
  assert.deepEqual((await new Library(library.dataDir).init()).state.preferences, expected);
});

test('Late preference writes only fill untouched fields and failed writes do not advance the sequence', async t => {
  const library = await sandbox(t);
  const write = (writer, sequence, changes) => library.preferences({ writer, sequence, changes });
  await write('a', 3, { mode: 'light', fontSize: 20 });
  await write('a', 1, { mode: 'dark', accent: 'rose', fontSize: 22 });
  assert.deepEqual(library.state.preferences, { mode: 'light', accent: 'rose', fontSize: 20 });
  await write('b', 1, { mode: 'system' });
  await write('a', 2, { mode: 'dark' });
  await assert.rejects(write('a', 4, { fontSize: 100 }));
  await write('a', 4, { fontSize: 21 });
  assert.deepEqual((await new Library(library.dataDir).init()).state.preferences,
    { mode: 'system', accent: 'rose', fontSize: 21 });
});

test('Scan reports actual truncation in a flat folder and stops at the directory budget', async t => {
  const library = await sandbox(t);
  const dir = path.join(library.dataDir, 'sample');
  library.state.roots = [{ id: 'r', path: dir, name: 'sample' }];
  const entries = (count, folder) => Array.from({ length: count }, (_, i) => ({
    name: i + (folder ? '' : '.md'), isFile: () => !folder, isDirectory: () => folder, isSymbolicLink: () => false
  }));
  let rows = entries(5000, false);
  t.mock.method(fs, 'readdir', async file => file === dir ? rows : []);
  t.mock.method(fs, 'realpath', async file => file);
  t.mock.method(fs, 'stat', async file => ({ dev: 1, ino: file, birthtimeMs: 1, size: 10 }));
  t.mock.method(library, 'save', async () => {});
  await library.scan();
  assert.equal(library.files.size, 5000);
  assert.equal(library.warnings.length, 0);
  rows = entries(5001, false);
  await library.scan();
  assert.match(library.warnings[0], /5000/);
  assert.equal(library.files.size, 5000);
  rows = entries(20000, true);
  await library.scan();
  assert.match(library.warnings[0], /20000/);
  assert.equal(library.scanInfo.directories, 20000);
  t.mock.restoreAll();
});

test('Priority scans use registered immediate children and preserve document identity and progress', async t => {
  const library = await sandbox(t);
  const dir = path.join(library.dataDir, 'notes');
  await fs.mkdir(path.join(dir, 'topic'), { recursive: true });
  await fs.writeFile(path.join(dir, 'topic', 'a.md'), '# A');
  await fs.writeFile(path.join(dir, 'b.md'), '# B');
  await library.addRoot(dir);
  const [file] = library.snapshot().files;
  await library.progress({ id: file.id, anchor: '', offset: 0, ratio: 0.5 });
  const rootId = file.rootId;
  await assert.rejects(library.scanRange({ rootId, folder: '../' }));
  const result = await library.scanRange({ rootId, folder: 'topic' });
  assert.equal(result.scanInfo.range.documents, 1);
  assert.equal(result.files.length, 2);
  assert.equal(library.state.progress[file.id].ratio, 0.5);
  assert.equal((await library.scanRange({})).scanInfo.priority, null);
});

test('Backup accepts optional bookmarks without breaking version one, rejects malformed anchors', () => {
  const row = { id: 'b', name: 'a', index: 1, quote: 'text', anchor: '', previous: '', next: '' };
  const sample = () => backupFrom({ length: 1, key: () => 'moye_bookmarks:d', getItem: () => JSON.stringify([row]) });
  const backup = sample();
  assert.equal(previewBackup(backup, backup, new Set(['d'])).bookmarks.duplicate, 1);
  row.index = -1;
  assert.throws(sample);
});

test('Failed snapshots block imports, partial writes roll back, later edits block undo', () => {
  const db = new Map([['a', '[1]']]);
  let fail = undoKey;
  const storage = {
    getItem: key => db.get(key) ?? null,
    setItem(key, value) { if (key === fail) throw new Error('quota'); db.set(key, value); },
    removeItem: key => db.delete(key)
  };
  const before = new Map(db);
  const run = () => commitRestore(storage, [{ key: 'a', after: '[2]' }, { key: 'b', after: '[3]' }], before);
  assert.throws(run, /备份失败/);
  assert.deepEqual(db, before);
  fail = 'b';
  assert.throws(run, /quota/);
  assert.equal(db.get('a'), '[1]');
  fail = null;
  run();
  db.set('b', '[4]');
  assert.throws(() => undoRestore(storage, () => {}), /阻止撤销/);
  assert.equal(db.get('a'), '[2]');
  assert.throws(run, /变化/);
  db.set('b', '[3]');
  undoRestore(storage, () => {});
  assert.deepEqual(db, before);
});
