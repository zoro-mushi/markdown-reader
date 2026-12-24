import { imageScale } from '../public/table-image.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFavorites } from '../public/favorites.js';
import { markdownTable } from '../public/table-copy.js';
import { positionIndex } from '../public/reading-position.js';
import { nearestMatch } from '../public/document-search.js';
import { renderMarkdown } from '../lib/markdown.js';

test('Markdown table preserves alignment, empty cells, pipes and math after rendering', () => {
  const table = markdownTable([['a', 'b', 'c'], ['a|b', '', '$x^2$']], ['left', 'center', 'right']);
  assert.equal(table.split('\n')[1], '| :--- | :---: | ---: |');
  const { html } = renderMarkdown(table, 'Table');
  assert.match(html, /text-align:left">a\|b/);
  assert.match(html, /text-align:center"><\/td>/);
  assert.match(html, /application\/x-tex">x\^2/);
});

test('Favorites accept old ID arrays and reject unreadable data before changes', () => {
  assert.deepEqual([...parseFavorites('["b","a","b"]')], ['b', 'a']);
  assert.equal(parseFavorites(null).size, 0);
  for (const raw of ['{', 'null', '[1]', '{"ids":[]}']) assert.throws(() => parseFavorites(raw));
});

test('Repeated passages resolve using section, neighbors and legacy ratio', () => {
  const sections = ['a', 'a', 'a', 'b', 'b', 'b', 'b'];
  const texts = ['x', 'quote', 'y', 'x', 'quote', 'y', 'quote'];
  const old = { quote: 'quote', ratio: 0.94 };
  assert.equal(positionIndex(texts, old, sections), 6);
  assert.equal(positionIndex(texts, { ...old, anchor: 'a' }, sections), 1);
  assert.equal(positionIndex(texts, { ...old, previous: 'x', next: 'y', index: 5 }, sections), 4);
  assert.equal(positionIndex(texts, { quote: 'gone' }, sections), -1);
});

test('Reload keeps the nearest matching context or a valid neighboring index', () => {
  const matches = ['a', 'b', 'c', 'a'].map(context => ({ context }));
  assert.equal(nearestMatch(matches, { context: 'a' }, 2), 3);
  assert.equal(nearestMatch(matches, { context: 'c' }, 1), 2);
  assert.equal(nearestMatch(matches, { context: 'gone' }, 9), 3);
});

test('Table rasterization limits pixel count and rejects oversized sheets', () => {
  assert.equal(imageScale(400, 500), 2);
  assert(imageScale(4000, 2500) ** 2 * 10000000 <= 12000000);
  assert.throws(() => imageScale(8000, 8000), RangeError);
  assert.throws(() => imageScale(8193, 40), RangeError);
});
