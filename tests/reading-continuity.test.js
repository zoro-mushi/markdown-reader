import test from 'node:test';
import assert from 'node:assert/strict';
import { bookmarkMatch } from '../public/bookmarks.js';

const row = { index: 1, anchor: 'a', previous: 'before', quote: 'same', next: 'after', fingerprint: 'old' };
const match = (texts, headings, fingerprint = 'new') => bookmarkMatch(row, texts, [...headings], fingerprint);

test('I5 unchanged document uses the saved index even for identical paragraphs', () => {
  assert.equal(match(['same', 'same'], 'aa', 'old').index, 1);
});

test('I5 changed source can identify one repeated excerpt by section and context', () => {
  const texts = ['new', 'before', 'same', 'after', 'before', 'same', 'after'];
  assert.equal(match(texts, 'aaaabbb').index, 2);
  assert.equal(match(texts, 'aaaaaaa').index, -1);
});

test('I5 a single equal excerpt in an unrelated chapter needs confirmation', () => {
  const texts = ['before', 'edited', 'after', 'another', 'same', 'end'];
  assert.deepEqual(match(texts, 'aaabbb'), { index: -1, candidates: [4] });
  assert.equal(match(['before', 'same', 'other'], 'bbb').index, -1);
});

test('I5 ambiguous and missing excerpts retain the original bookmark', () => {
  const frozen = Object.freeze(row);
  assert.deepEqual(bookmarkMatch(frozen, ['same', 'same'], ['b', 'c'], 'new'), { index: -1, candidates: [0, 1] });
  assert.deepEqual(match(['changed'], 'a'), { index: -1, candidates: [] });
});

test('I5 older bookmarks without a fingerprint or heading need context', () => {
  const old = { ...row, anchor: '', fingerprint: undefined };
  assert.equal(bookmarkMatch(old, ['x', 'same', 'y'], ['', '', ''], 'new').index, -1);
  assert.equal(bookmarkMatch(old, ['before', 'same', 'after'], ['', '', ''], 'new').index, 1);
});

test('I10 same chapter alone does not identify the last surviving duplicate', () => {
  assert.deepEqual(match(['before', 'edited', 'after', 'x', 'same', 'y'], 'aaaaaa'), { index: -1, candidates: [4] });
  assert.equal(match(['before', 'same', 'after'], 'aaa').index, 1);
  const legacy = { ...row, fingerprint: undefined, previous: '', next: '' };
  assert.equal(bookmarkMatch(legacy, ['x', 'same', 'y'], ['a', 'a', 'a']).index, -1);
});
