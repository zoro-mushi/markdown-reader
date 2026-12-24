import test from 'node:test';
import assert from 'node:assert/strict';
import { backupFrom, previewBackup, markdownNotes } from '../public/learning-backup.js';

function backup(entries) {
  return backupFrom({
    length: Object.keys(entries).length,
    key: i => Object.keys(entries)[i],
    getItem: k => JSON.stringify(entries[k])
  });
}

const notes = { version: 7, annotations: [{ id: 'a', quote: '段落', note: '评语', extra: 1 }] };
const old = { 'moye_annotations:d': notes, 'moye_clozes:d': [{ id: 'x', quote: '答案', grade: 'uncertain' }],
  moye_favorites: ['d'], moye_recent: ['d', 'e'], unrelated: 'ignore' };

test('Backup round-trips arrays and envelopes without unrelated keys or writes', () => {
  const exported = JSON.parse(JSON.stringify(backup(old)));
  assert.deepEqual(exported.data['moye_annotations:d'], notes);
  assert.equal(exported.data.unrelated, undefined);
  assert.deepEqual(exported.counts, { annotations: 1, clozes: 1, favorites: 1, recent: 2 });
  assert.match(markdownNotes('文章', notes), /> 段落\n\n评语/);
  const local = backup({ ...old, 'moye_annotations:d': [{ id: 'a', quote: '不同' }], moye_recent: ['d'] });
  const before = JSON.stringify(local);
  const result = previewBackup(exported, local, new Set(['d']));
  assert.equal(result.annotations.conflict, 1);
  assert.equal(result.clozes.duplicate, 1);
  assert.equal(result.recent.added, 1);
  assert.equal(result.recent.missing, 1);
  assert.equal(JSON.stringify(local), before);
});

test('Preview rejects unexpected versions, keys, counts, broken quotes and duplicate IDs', () => {
  const valid = backup(old);
  for (const change of [{ version: 2 }, { counts: {} }, { data: { ignored: [] } }]) {
    assert.throws(() => previewBackup({ ...valid, ...change }, valid, new Set()));
  }
  assert.throws(() => backup({ 'moye_annotations:d': [{ id: 'bad' }] }));
  assert.throws(() => backup({ moye_recent: ['d', 'd'] }));
});
