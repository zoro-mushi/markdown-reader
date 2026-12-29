import { imageScale, resolveImageWidths } from '../public/table-image.js';
import { isAssetImagePath, assetTitle } from '../public/image-viewer.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFavorites } from '../public/favorites.js';
import { markdownTable } from '../public/table-copy.js';
import { positionIndex } from '../public/reading-position.js';
import { nearestMatch } from '../public/document-search.js';
import { renderMarkdown } from '../lib/markdown.js';
import {
  MIN_COL_WIDTH,
  MAX_COL_WIDTH,
  MAX_STORED_COL_WIDTH,
  clampColWidth,
  isLongHeaderText,
  tableFingerprint,
  tableStorageKey,
  findSavedTableWidths,
  validateTableWidthsStore,
  pruneTableWidthsStore
} from '../public/table-resize.js';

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

test('Table column clamping and header fingerprints are deterministic', () => {
  assert.equal(clampColWidth(20), MIN_COL_WIDTH);
  assert.equal(clampColWidth(1500), MAX_COL_WIDTH);
  assert.equal(clampColWidth(123.6), 124);
  assert.equal(clampColWidth(NaN), MIN_COL_WIDTH);
  assert.equal(clampColWidth(Infinity, 60, 400), 60);
  const fp = tableFingerprint(['品名', ' 单价 ', '数量']);
  assert.equal(fp, tableFingerprint(['品名', '单价', '数量']));
  assert.notEqual(fp, tableFingerprint(['品名', '数量', '单价']));
  assert.equal(tableStorageKey(2, ['品名', '单价', '数量']), `2:${fp}`);
});

test('Saved table width lookup handles exact keys, unique shifts, ambiguity and column changes', () => {
  const headers = ['品名', '数量'];
  const key0 = tableStorageKey(0, headers);
  const key1 = tableStorageKey(1, headers);
  const key2 = tableStorageKey(2, headers);

  assert.deepEqual(findSavedTableWidths({ [key0]: [120, 80], [key1]: [200, 90] }, 1, headers), [200, 90]);
  const copy = findSavedTableWidths({ [key0]: [120, 80] }, 0, headers);
  copy[0] = 999;
  assert.deepEqual(findSavedTableWidths({ [key0]: [120, 80] }, 0, headers), [120, 80]);

  // Unique match survives table index shift.
  assert.deepEqual(findSavedTableWidths({ [key0]: [160, 95] }, 2, headers), [160, 95]);
  // Ambiguous duplicate headers do not guess when exact index is missing.
  assert.equal(findSavedTableWidths({ [key0]: [160, 95], [key1]: [180, 95] }, 2, headers), null);
  // Column count mismatch returns null.
  assert.equal(findSavedTableWidths({ [key2]: [160, 95, 70] }, 2, headers), null);
  assert.equal(findSavedTableWidths(null, 0, headers), null);
  assert.equal(findSavedTableWidths({ [key0]: [120, 80] }, 0, []), null);
});

test('Table width store validation and LRU pruning reject corrupt data and drop empty docs', () => {
  assert.equal(validateTableWidthsStore({}), true);
  assert.equal(validateTableWidthsStore({ docA: { updatedAt: 100, tables: { '0:2:abcd1234': [MIN_COL_WIDTH, 220] } } }), true);
  assert.equal(validateTableWidthsStore({ docA: { tables: { '0:1:abcd1234': [MAX_STORED_COL_WIDTH] } } }), true);
  for (const invalid of [
    null,
    [],
    { docA: null },
    { docA: { updatedAt: 'bad', tables: {} } },
    { docA: { tables: [] } },
    { docA: { tables: { k: [] } } },
    { docA: { tables: { k: [MIN_COL_WIDTH - 1] } } },
    { docA: { tables: { k: [MAX_STORED_COL_WIDTH + 1] } } },
    { docA: { tables: { k: [NaN] } } }
  ]) {
    assert.equal(validateTableWidthsStore(invalid), false);
  }
  const pruned = pruneTableWidthsStore({
    empty: { updatedAt: 999, tables: {} },
    oldDoc: { updatedAt: 10, tables: { a: [100] } },
    midDoc: { updatedAt: 20, tables: { b: [110] } },
    newDoc: { updatedAt: 30, tables: { c: [120] } }
  }, 2);
  assert.deepEqual(Object.keys(pruned).sort(), ['midDoc', 'newDoc']);
});

test('Image export resolves custom column widths with font scaling and clamping', () => {
  const measured = [120, 180, 90];
  assert.deepEqual(resolveImageWidths(measured, null), measured);
  assert.deepEqual(resolveImageWidths(measured, [100, 200]), measured);
  assert.deepEqual(resolveImageWidths(measured, [100, 0, 200]), measured);
  assert.deepEqual(resolveImageWidths(measured, [30, 300, 2000], 1), [56, 300, 1200]);
  assert.deepEqual(resolveImageWidths(measured, [100, 200, 150], 16 / 15.3), [105, 209, 157]);
});

test('Long header classification keeps short and medium CJK/ASCII headers single-line', () => {
  assert.equal(isLongHeaderText('当前状态'), false);
  assert.equal(isLongHeaderText('最后更新时间'), false);
  assert.equal(isLongHeaderText('Last Updated Time'), false);
  assert.equal(isLongHeaderText('本年度第一季度各部门实际完成进度与预算偏差说明'), true);
});

test('Asset image path check and title fallback handle extensions, nested images and filenames', () => {
  for (const name of ['a.png', 'B.PNG', 'dir/photo.JPEG', '图.webp', './assets/task.svg', 'x.avif', 'y.bmp', 'z.ico', 'c.gif']) {
    assert.equal(isAssetImagePath(name), true, name);
  }
  for (const name of ['doc.pdf', 'notes.md', 'archive.zip', 'png', '', null, undefined]) {
    assert.equal(isAssetImagePath(name), false, String(name));
  }
  const urlWithPath = new URL('http://127.0.0.1:4318/api/asset?doc=1&path=..%2Fassets%2Ftask%20dispatch.PNG');
  assert.equal(assetTitle(urlWithPath, { querySelector: () => ({ alt: ' 嵌套图片说明 ' }), textContent: '链接文本' }), '嵌套图片说明');
  assert.equal(assetTitle(urlWithPath, { querySelector: () => ({ alt: '   ' }), textContent: '链接文本' }), 'task dispatch.PNG');
  const urlWithoutPath = new URL('http://127.0.0.1:4318/api/asset?doc=1');
  assert.equal(assetTitle(urlWithoutPath, { querySelector: () => null, textContent: ' 查看原图 ' }), '查看原图');
  assert.equal(assetTitle(urlWithoutPath, { querySelector: () => null, textContent: '  ' }), '图片');
});
