import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { LearningStore } from '../lib/learning.js';
import { createReader } from '../server.js';

test('LearningStore preserves envelopes, rejects corrupted files and keeps empty key after deleting last record', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'reader-learning-unit-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));

  const store = await new LearningStore(dataDir).init();
  const envelope = { version: 9, other: 'retain', annotations: [{ id: 'a1', quote: '原文', note: '笔记', custom: 42 }] };
  await store.migrateAbsent({ 'moye_annotations:doc1': envelope });
  const deleted = await store.changeRecord({
    kind: 'annotations',
    docId: 'doc1',
    id: 'a1',
    patch: null,
    expectedRaw: JSON.stringify(envelope)
  });
  assert.deepEqual(deleted.value, { version: 9, other: 'retain', annotations: [] });

  // Stale optimistic concurrency check must fail with 409
  await assert.rejects(
    () => store.changeRecord({ kind: 'annotations', docId: 'doc1', id: 'a2', patch: { id: 'a2', quote: 'x' }, expectedRaw: JSON.stringify(envelope) }),
    err => err.statusCode === 409
  );

  // Corrupted learning.json fails loudly on init
  await fs.writeFile(path.join(dataDir, 'learning.json'), '{broken');
  await assert.rejects(() => new LearningStore(dataDir).init(), /无法读取/);
});

test('HTTP learning API supports migrate-absent, 409 conflict, favorites undo, recent cap and revision updates', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'reader-learning-api-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const { server, token } = await createReader({ dataDir: path.join(root, 'data') });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const post = (route, body) => fetch(`${origin}/api/${route}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Reader-Token': token },
    body: JSON.stringify(body)
  });

  // Migrate seeds absent keys only and skips existing keys
  const mig1 = await (await post('learning/migrate', {
    data: {
      'moye_annotations:d1': [{ id: 'a1', quote: '第一段', note: '旧笔记' }],
      moye_favorites: ['d1', 'd2']
    }
  })).json();
  assert.deepEqual(mig1.migratedKeys.sort(), ['moye_annotations:d1', 'moye_favorites']);

  const mig2 = await (await post('learning/migrate', {
    data: {
      'moye_annotations:d1': [{ id: 'other', quote: '不应覆盖' }],
      'moye_clozes:d1': [{ id: 'c1', quote: '答案', hint: '提示' }]
    }
  })).json();
  assert.deepEqual(mig2.migratedKeys, ['moye_clozes:d1']);
  assert.deepEqual(mig2.skippedKeys, ['moye_annotations:d1']);
  assert.equal(mig2.data['moye_annotations:d1'][0].id, 'a1');

  // Change with wrong expectedRaw returns HTTP 409
  const conflict = await post('learning/change', {
    kind: 'annotations',
    docId: 'd1',
    id: 'a2',
    patch: { id: 'a2', quote: '新增' },
    expectedRaw: '[]'
  });
  assert.equal(conflict.status, 409);

  // Favorites remove returns next anchor for in-place undo
  const removed = await (await post('learning/list', { listKind: 'favorites', id: 'd1', add: false })).json();
  assert.deepEqual(removed.favorites, ['d2']);
  assert.equal(removed.next, 'd2');
  const undone = await (await post('learning/list', { listKind: 'favorites', id: 'd1', add: true, before: removed.next })).json();
  assert.deepEqual(undone.favorites, ['d1', 'd2']);

  // Recent deduplicates and caps at 30
  let lastRecent;
  for (let i = 0; i < 35; i++) {
    lastRecent = await (await post('learning/list', { listKind: 'recent', id: `doc-${i}` })).json();
  }
  assert.equal(lastRecent.recent.length, 30);
  assert.equal(lastRecent.recent[0], 'doc-34');

  const libRes = await (await fetch(`${origin}/api/library`)).json();
  assert.equal(libRes.learningRevision, lastRecent.revision);
});

test('Cross-device backup export, remapping preview, strategies, auto-backup and undo-import work end-to-end', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'reader-cross-device-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  // Device A
  const devAData = path.join(root, 'device-a-data');
  const devANotes = path.join(root, 'device-a', 'Handbook');
  await fs.mkdir(path.join(devANotes, 'sub'), { recursive: true });
  await fs.writeFile(path.join(devANotes, 'sub', 'guide.md'), '# Guide\n\nPath matched content');
  await fs.writeFile(path.join(devANotes, 'orig-name.md'), '# Unique\n\nFingerprint matched content');
  await fs.writeFile(path.join(devANotes, 'only-a.md'), '# Only A\n\nMissing on B');

  const devA = await createReader({ dataDir: devAData });
  devA.server.listen(0, '127.0.0.1');
  await once(devA.server, 'listening');
  t.after(() => new Promise(resolve => devA.server.close(resolve)));
  const aOrigin = `http://127.0.0.1:${devA.server.address().port}`;
  const postA = (route, body) => fetch(`${aOrigin}/api/${route}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Reader-Token': devA.token },
    body: JSON.stringify(body)
  });
  await postA('roots', { path: devANotes });
  const aFiles = devA.library.snapshot().files;
  const aGuide = aFiles.find(f => f.name === 'guide.md').id;
  const aUnique = aFiles.find(f => f.name === 'orig-name.md').id;
  const aOnly = aFiles.find(f => f.name === 'only-a.md').id;

  await postA('learning/change', {
    kind: 'annotations',
    docId: aGuide,
    id: 'shared-note',
    patch: { id: 'shared-note', quote: 'Path matched content', note: 'From A (newer)', updatedAt: '2026-12-24T12:00:00.000Z' }
  });
  await postA('learning/change', {
    kind: 'clozes',
    docId: aUnique,
    id: 'fp-gap',
    patch: { id: 'fp-gap', quote: 'Fingerprint matched content', hint: 'fp hint' }
  });
  await postA('learning/change', {
    kind: 'annotations',
    docId: aOnly,
    id: 'orphan-note',
    patch: { id: 'orphan-note', quote: 'Missing on B', note: 'keep if opted in' }
  });
  await postA('learning/list', { listKind: 'favorites', id: aGuide, add: true });

  const exported = await (await fetch(`${aOrigin}/api/learning/export`)).json();
  assert.ok(exported.documents[aGuide].fingerprint);
  assert.equal(exported.documents[aGuide].rootName, 'Handbook');
  assert.equal(exported.documents[aGuide].relativePath, 'sub/guide.md');

  // Device B with brand-new root path, fresh doc IDs, renamed unique file, and missing only-a.md
  const devBData = path.join(root, 'device-b-data');
  const devBNotes = path.join(root, 'device-b', 'Handbook');
  await fs.mkdir(path.join(devBNotes, 'sub'), { recursive: true });
  await fs.writeFile(path.join(devBNotes, 'sub', 'guide.md'), '# Guide\n\nPath matched content');
  await fs.writeFile(path.join(devBNotes, 'renamed-on-b.md'), '# Unique\n\nFingerprint matched content');

  const devB = await createReader({ dataDir: devBData });
  devB.server.listen(0, '127.0.0.1');
  await once(devB.server, 'listening');
  t.after(() => new Promise(resolve => devB.server.close(resolve)));
  const bOrigin = `http://127.0.0.1:${devB.server.address().port}`;
  const postB = (route, body) => fetch(`${bOrigin}/api/${route}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Reader-Token': devB.token },
    body: JSON.stringify(body)
  });
  await postB('roots', { path: devBNotes });
  const bFiles = devB.library.snapshot().files;
  const bGuide = bFiles.find(f => f.name === 'guide.md').id;
  const bUnique = bFiles.find(f => f.name === 'renamed-on-b.md').id;
  assert.notEqual(aGuide, bGuide);
  assert.notEqual(aUnique, bUnique);

  // Seed conflicting older note on Device B
  await postB('learning/change', {
    kind: 'annotations',
    docId: bGuide,
    id: 'shared-note',
    patch: { id: 'shared-note', quote: 'Path matched content', note: 'From B (older)', updatedAt: '2026-12-24T08:00:00.000Z' }
  });
  const beforeLearning = await (await fetch(`${bOrigin}/api/learning`)).json();

  // Read-only preview detects remapping, conflict, and missing without modifying Device B
  const preview = await (await postB('learning/preview', { backup: exported, strategy: 'keep-newest', includeMissing: false })).json();
  assert.equal(preview.summary.annotations.conflict, 1);
  assert.equal(preview.summary.annotations.remapped, 1);
  assert.equal(preview.summary.annotations.missing, 1);
  assert.equal(preview.summary.clozes.added, 1);
  assert.equal(preview.summary.clozes.remapped, 1);
  assert.equal(preview.summary.favorites.remapped, 1);
  const afterPreview = await (await fetch(`${bOrigin}/api/learning`)).json();
  assert.deepEqual(afterPreview.data, beforeLearning.data);

  // Import with skip-conflict keeps Device B note and skips missing doc
  const skipRes = await (await postB('learning/import', { backup: exported, strategy: 'skip-conflict', includeMissing: false })).json();
  assert.equal(skipRes.data[`moye_annotations:${bGuide}`][0].note, 'From B (older)');
  assert.equal(skipRes.data[`moye_clozes:${bUnique}`][0].id, 'fp-gap');
  assert.equal(skipRes.data[`moye_annotations:${aOnly}`], undefined);
  assert.deepEqual(skipRes.data.moye_favorites, [bGuide]);

  // Undo restores exact pre-import state
  const undoRes = await (await postB('learning/undo-import', { backupFile: skipRes.backupFile })).json();
  assert.deepEqual(undoRes.data, beforeLearning.data);

  // Path traversal rejected on undo-import
  assert.equal((await postB('learning/undo-import', { backupFile: '../learning.json' })).status, 400);

  // Import with keep-newest + includeMissing applies newer note from A and keeps orphan doc
  const newestRes = await (await postB('learning/import', { backup: exported, strategy: 'keep-newest', includeMissing: true })).json();
  assert.equal(newestRes.data[`moye_annotations:${bGuide}`][0].note, 'From A (newer)');
  assert.equal(newestRes.data[`moye_annotations:${aOnly}`][0].id, 'orphan-note');
  const backupFiles = await fs.readdir(path.join(devBData, 'backups'));
  assert(backupFiles.includes(newestRes.backupFile));
});
