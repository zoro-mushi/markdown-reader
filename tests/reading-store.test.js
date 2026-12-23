import test from 'node:test';
import assert from 'node:assert/strict';
import { createReadingStore } from '../public/reading-store.js';

function fixture(raw) {
  const state = new Map([['moye_annotations:book', raw], ['moye_clozes:book', raw]]);
  const warnings = new Map();
  const store = createReadingStore({
    getItem: key => state.get(key) ?? null,
    setItem: (key, value) => state.set(key, value)
  }, (key, value) => warnings.set(key, value));
  return { store, warnings, state };
}

const original = { id: 'one', quote: '原文', blockIndex: '3', note: '批注', prefix: '前', extra: { version: 2 } };
test('Old arrays and wrapped annotations survive loading and editing without migration', () => {
  const rows = [original, { id: 'two', quote: '待修复', color: 'red' }];
  for (const value of [rows, { version: 7, annotations: rows, other: 'retain' }]) {
    const raw = JSON.stringify(value, null, 2);
    const { store, state } = fixture(raw);
    const records = store.load('annotations', 'book');
    records[0].__resolved = true;
    assert.equal(state.get('moye_annotations:book'), raw);
    store.change('annotations', 'book', 'one', { note: '更新' });
    const updated = [{ ...original, note: '更新' }, rows[1]];
    assert.deepEqual(JSON.parse(state.get('moye_annotations:book')), Array.isArray(value) ? updated : { ...value, annotations: updated });
    assert.equal(state.get('moye_clozes:book'), raw);
  }
});

test('Cloze grading preserves hints, anchors and envelope, and writes only to the loaded document', () => {
  const gap = { id: 'old', quote: '$x^2$', hint: '平方', grade: 'uncertain', headingId: 'md-test' };
  const { store, state } = fixture(JSON.stringify({ clozes: [gap] }));
  store.load('clozes', 'book');
  assert.throws(() => store.change('clozes', 'other', gap.id, null));
  store.change('clozes', 'book', gap.id, { grade: 'remembered' });
  store.change('clozes', 'book', 'new', { id: 'new', quote: '新记录' });
  store.change('clozes', 'book', 'new', null);
  assert.deepEqual(JSON.parse(state.get('moye_clozes:book')), { clozes: [{ ...gap, grade: 'remembered' }] });
});

test('Malformed, duplicate or concurrently modified records cannot be overwritten', () => {
  for (const raw of ['{', '{}', 'null', JSON.stringify([original, null]), JSON.stringify([original, original])]) {
    const { store, warnings, state } = fixture(raw);
    store.load('annotations', 'book');
    assert.ok(warnings.get('annotations'));
    assert.throws(() => store.change('annotations', 'book', 'one', null));
    assert.equal(state.get('moye_annotations:book'), raw);
  }
  const { store, state } = fixture(JSON.stringify([original]));
  store.load('annotations', 'book');
  state.set('moye_annotations:book', '[]');
  assert.throws(() => store.change('annotations', 'book', original.id, null), /其他页面/);
  assert.equal(state.get('moye_annotations:book'), '[]');
});
