import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { once } from 'node:events';
import { Library, isInside } from '../lib/library.js';
import { renderMarkdown } from '../lib/markdown.js';
import { createReader } from '../server.js';

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'markdown-reader-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const notes = path.join(root, 'notes');
  await fs.mkdir(path.join(notes, 'sub'), { recursive: true });
  await fs.writeFile(path.join(notes, 'main.md'), '# 主文档\n\n正文\n\n[其他](./sub/other.md#章节)\n\n![图片](./sub/picture.svg)');
  await fs.writeFile(path.join(notes, 'sub', 'other.md'), '# 章节\n\n内容');
  await fs.writeFile(path.join(notes, 'sub', 'picture.svg'), '<svg xmlns="http://www.w3.org/2000/svg"></svg>');
  return { root, notes, dataDir: path.join(root, 'state') };
}

test('Markdown preserves structure, escapes HTML and produces unique heading anchors', () => {
  const output = renderMarkdown('---\ntitle: 自定义标题\n---\n# 标题\n\n## 标题\n\n## 标题-1\n\n<script>alert(1)</script>\n\n|a|b|\n|-|-|\n|1|2|\n\n- [x] 完成\n\n```js\nconsole.log("a");\n```\n\n```mermaid\ngraph LR\nA-->B\n```', 'fallback');
  assert.equal(output.title, '自定义标题');
  assert.equal(new Set(output.headings.map(h => h.id)).size, 3);
  assert.match(output.html, /&lt;script&gt;/);
  assert.doesNotMatch(output.html, /<script>/);
  assert.match(output.html, /<table(?:\s[^>]*)?>/);
  assert.match(output.html, /type="checkbox"/);
  assert.match(output.html, /data-mermaid=/);
  assert.match(output.html, /class="diagram-viewport"/);
  assert.match(output.html, /data-diagram-action="zoom-in"/);
  assert.match(output.html, /data-diagram-action="expand"/);
  assert.match(output.html, /diagram-copy/);
  assert.match(output.html, /data-diagram-action="copy-png"/);
  assert.match(output.html, /复制 Mermaid 源码/);
  assert.match(output.html, /data-diagram-action="export-svg"/);
  assert.match(output.html, /data-diagram-action="export-png"/);
  assert.match(output.html, /copy-code/);
  assert.match(output.html, /class="hljs language-js"/);
  assert.match(output.html, /hljs-built_in|hljs-title|hljs-variable|hljs-string/);
  assert.doesNotMatch(output.html, /<pre><pre>/);
  assert.doesNotMatch(output.html, /title: 自定义标题/);
});

test('Markdown renders KaTeX math safely without affecting currency or code', () => {
  const output = renderMarkdown('# 公式 $x^2$\n\n行内 $E=mc^2$ 与 \\(a+b\\)。\n\n价格 $100 和 $200，代码 `$a+b$`。\n\n$$\n\\frac{1}{2}\n$$\n\n错误 $\\notarealcommand{x}$。', 'math');
  assert.match(output.html, /class="katex"/);
  assert.match(output.html, /class="katex-display"/);
  const formulas = [...output.html.matchAll(/<annotation encoding="application\/x-tex">([\s\S]*?)<\/annotation>/g)];
  assert.deepEqual(formulas.slice(0, 4).map(match => match[1].trim()), ['x^2', 'E=mc^2', 'a+b', '\\frac{1}{2}']);
  assert.match(output.html, /价格 \$100 和 \$200/);
  assert.match(output.html, /<code>\$a\+b\$<\/code>/);
  assert.equal(output.headings[0].text, '公式 x^2');
  const unknownLang = renderMarkdown('```notalang\nconst x = 1;\n```', 'code');
  assert.match(unknownLang.html, /const x = 1;/);
  assert.doesNotMatch(unknownLang.html, /class="hljs/);
});

test('Markdown assigns stable block anchors for annotating headings, code and display math', () => {
  const output = renderMarkdown('# 标题\n\n段落 [链接](https://example.com) 与 `code`。\n\n```js\nconst a = 1;\n```\n\n```mermaid\ngraph LR\nA-->B\n```\n\n第二段\n\n$$\nx^2\n$$', 'blocks');
  const blocks = [...output.html.matchAll(/data-block="([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(blocks, ['h-0', '0', 'c-0', '1', 'm-0']);
  assert.match(output.html, /<a [^>]*draggable="false"/);
  assert.doesNotMatch(output.html, /class="diagram"[^>]*data-block/);
});

test('Library discovers subdirectories, resolves links and notices external edits and renames', async t => {
  const fixtureData = await fixture(t);
  const { notes, dataDir } = fixtureData;
  const library = await new Library(dataDir).init();
  await library.addRoot(notes);
  assert.equal(library.files.size, 2);
  await library.addRoot(notes);
  assert.equal(library.state.roots.length, 1);
  const main = [...library.files.values()].find(f => f.name === 'main.md');
  const other = [...library.files.values()].find(f => f.name === 'other.md');
  const original = await library.document(main.id);
  assert.match(original.html, new RegExp(`doc=${other.id}`));
  assert.match(original.html, /\/api\/asset\?/);
  const progress = { id: main.id, anchor: '主文档', quote: '正文', offset: -22, ratio: 0.4 };
  await library.progress(progress);
  await library.preferences({ mode: 'dark', accent: 'purple', fontSize: 20 });
  await fs.writeFile(main.path, '# 主文档\n\n更新后的文字');
  await library.scan();
  assert.match((await library.document(main.id)).html, /更新后的文字/);
  assert.notEqual((await library.document(main.id)).fingerprint, original.fingerprint);
  await fs.rename(main.path, path.join(notes, 'renamed.md'));
  await library.scan();
  assert.equal(library.files.get(main.id).name, 'renamed.md');
  assert.equal(library.state.progress[main.id].quote, '正文');
  const restarted = await new Library(dataDir).init();
  assert.equal(restarted.state.lastDocument, main.id);
  assert.equal(restarted.state.preferences.accent, 'purple');
  assert.equal(restarted.state.progress[main.id].ratio, 0.4);
  await fs.rm(path.join(notes, 'renamed.md'));
  await restarted.scan();
  await assert.rejects(() => restarted.document(main.id), /移走|不可访问/);
});

test('Library rejects traversal, non-image files, invalid preferences and unreadable persisted state', async t => {
  const { root, notes, dataDir } = await fixture(t);
  const library = await new Library(dataDir).init();
  await library.addRoot(notes);
  const main = [...library.files.values()].find(f => f.name === 'main.md');
  await fs.writeFile(path.join(root, 'outside.png'), 'private');
  await assert.rejects(() => library.asset(main.id, '../outside.png'), /不在/);
  await assert.rejects(() => library.asset(main.id, 'main.md'), /仅允许/);
  assert.equal(isInside(notes, `${notes}-outside/file.md`), false);
  await assert.rejects(() => library.preferences({ mode: 'dark', accent: 'green', fontSize: 18 }), /无效/);
  await fs.writeFile(path.join(dataDir, 'state.json'), 'broken');
  await assert.rejects(() => new Library(dataDir).init(), /无法读取/);
});

test('HTTP serves reader and local Mermaid, authenticates writes and blocks foreign origins', async t => {
  const { notes, dataDir } = await fixture(t);
  const { server } = await createReader({ dataDir });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const bootstrap = await (await fetch(`${origin}/api/bootstrap`)).json();
  assert.ok(bootstrap.token);
  const home = await fetch(`${origin}/`);
  assert.equal(home.status, 200);
  assert.match(home.headers.get('content-security-policy') || '', /img-src[^;]*blob:/);
  assert.equal((await fetch(`${origin}/vendor/mermaid/mermaid.esm.min.mjs`)).status, 200);
  const katexCss = await fetch(`${origin}/vendor/katex/katex.min.css`);
  assert.equal(katexCss.status, 200);
  assert.match(katexCss.headers.get('content-type') || '', /text\/css/);
  const katexFont = await fetch(`${origin}/vendor/katex/fonts/KaTeX_Main-Regular.woff2`);
  assert.equal(katexFont.status, 200);
  assert.match(katexFont.headers.get('content-type') || '', /font\/woff2/);
  assert.equal((await fetch(`${origin}/vendor/hljs/github.min.css`)).status, 200);
  assert.equal((await fetch(`${origin}/vendor/hljs/github-dark-dimmed.min.css`)).status, 200);
  assert.equal((await fetch(`${origin}/vendor/katex/%2e%2e%2f%2e%2e%2fpackage.json`)).status, 403);
  assert.equal((await fetch(`${origin}/api/bootstrap`, { headers: { Origin: 'https://example.com' } })).status, 403);
  assert.equal((await fetch(`${origin}/api/roots`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: notes }) })).status, 403);
  const post = (route, values) => fetch(`${origin}/api/${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Reader-Token': bootstrap.token }, body: JSON.stringify(values) });
  assert.equal((await post('roots', { path: notes })).status, 200);
  const listing = await (await fetch(`${origin}/api/library`)).json();
  assert.equal(listing.files.length, 2);
  const doc = await (await fetch(`${origin}/api/document?id=${listing.files[0].id}`)).json();
  assert.ok(doc.html);
  assert.ok(doc.stats.words > 0);
  assert.equal((await post('system/reveal-document', { path: notes })).status, 400);
  assert.equal((await fetch(origin + '/api/system/pick-folder', { method: 'POST' })).status, 403);
  assert.equal((await post('preferences', { mode: 'dark', accent: 'amber', fontSize: 20 })).status, 200);
  assert.equal((await (await fetch(`${origin}/api/bootstrap`)).json()).preferences.accent, 'amber');
  assert.equal((await post('hidden', { hidden: [listing.files[0].id] })).status, 200);
  const hiddenListing = await (await fetch(`${origin}/api/library`)).json();
  assert.deepEqual(hiddenListing.hiddenFiles, [listing.files[0].id]);
  assert.equal((await post('roots/remove', { id: hiddenListing.roots[0].id })).status, 200);
  const emptyListing = await (await fetch(`${origin}/api/library`)).json();
  assert.equal(emptyListing.roots.length, 0);
  assert.equal(emptyListing.files.length, 0);
});

test('Library manages hidden files and removes registered roots cleanly', async t => {
  const { notes, dataDir } = await fixture(t);
  const library = await new Library(dataDir).init();
  await library.addRoot(notes);
  const file = [...library.files.values()][0];
  await library.updateHidden([file.id]);
  assert.deepEqual(library.snapshot().hiddenFiles, [file.id]);
  await assert.rejects(() => library.updateHidden('invalid'), /隐藏列表格式无效/);
  await assert.rejects(() => library.removeRoot(123), /缺少文件夹 ID/);
  await assert.rejects(() => library.removeRoot('non-existent-id'), /未找到该文件夹/);
  await library.removeRoot(library.state.roots[0].id);
  assert.equal(library.state.roots.length, 0);
  assert.equal(library.files.size, 0);
});

test('Reading statistics count prose once and separate code, images and diagrams', () => {
  const source = [
    '---', 'title: ignored', '---', '# 中文 Java 123', '',
    '[文档](https://example.org) **hello** `run()` ![alt](img.png)', '',
    '```js', 'let x = 1;', 'x++;', '```', '',
    '```mermaid', 'graph LR; A --> B', '```', '', '$x + y$'
  ].join('\n');
  assert.deepEqual(renderMarkdown(source, 'test').stats, { words: 8, codeBlocks: 1, codeLines: 2, images: 1 });
});

test('Idle polling skips full scans and detects active edits, renames and missed changes', async t => {
  const { notes, dataDir } = await fixture(t);
  const library = await new Library(dataDir).init();
  await library.addRoot(notes);
  const main = library.snapshot().files.find(file => file.name === 'main.md');
  const version = library.version;
  let scans = 0;
  const scan = library.performScan.bind(library);
  library.performScan = () => { scans++; return scan(); };
  assert.equal((await library.poll(main.id, version)).unchanged, true);
  await fs.appendFile(main.path, 'updated');
  const edited = await library.poll(main.id, version);
  assert.notEqual(edited.files.find(file => file.id === main.id).revision, main.revision);
  assert.equal(scans, 0);
  await fs.rename(main.path, path.join(notes, 'renamed.md'));
  const renamed = await library.poll(main.id, edited.version);
  assert.equal(renamed.files.find(file => file.id === main.id).name, 'renamed.md');
  assert.equal(scans, 1);
  library.lastScan = 0;
  assert.equal((await library.poll(main.id, renamed.version)).unchanged, true);
  await fs.writeFile(path.join(notes, 'another.md'), '# new');
  library.lastScan = 0;
  assert.equal((await library.poll(main.id, renamed.version)).files.length, 3);
  await fs.rename(notes, notes + '-offline');
  const offline = await library.poll(main.id, library.version);
  assert.equal(offline.files.length, 0);
  assert(offline.warnings.length);
  await fs.rename(notes + '-offline', notes);
  library.lastScan = 0;
  assert((await library.poll(main.id, offline.version)).files.some(file => file.id === main.id));
});

test('Identical progress avoids disk writes but switching documents updates the last document', async t => {
  const { notes, dataDir } = await fixture(t);
  const library = await new Library(dataDir).init();
  await library.addRoot(notes);
  const [a, b] = library.snapshot().files;
  const position = { id: a.id, anchor: '', offset: 0, ratio: 0, quote: '' };
  await library.progress(position);
  const previous = library.writeQueue;
  await library.progress(position);
  assert.equal(library.writeQueue, previous);
  await library.progress({ ...position, id: b.id });
  await library.progress(position);
  assert.equal(library.state.lastDocument, a.id);
  assert.notEqual(library.writeQueue, previous);
});

test('Visibility changes merge across pages and stay private until committed', async t => {
  const { notes, dataDir } = await fixture(t);
  const library = await new Library(dataDir).init();
  await library.addRoot(notes);
  const [a, b] = library.files.keys();
  await Promise.all([a, b].map(id => library.updateHidden([id], { id, hide: true })));
  assert.deepEqual(library.snapshot().hiddenFiles, [a, b]);
  await library.updateHidden([], { id: a, hide: false });
  assert.deepEqual(library.snapshot().hiddenFiles, [b]);
  const version = library.version;
  const state = library.statePath;
  library.statePath = path.join(state, 'unwritable');
  await assert.rejects(library.updateHidden([]));
  library.statePath = state;
  assert.equal(library.version, version);
  assert.deepEqual(library.snapshot().hiddenFiles, [b]);
  await library.progress({ id: b, anchor: '', offset: 0, ratio: 0 });
  await library.progress({ id: a, anchor: '', offset: 0, ratio: 0.5, background: true });
  const restored = await new Library(dataDir).init();
  assert.deepEqual(restored.state.hiddenFiles, [b]);
  assert.equal(restored.state.progress[a].ratio, 0.5);
  assert.equal(restored.state.lastDocument, b);
});

test('Markdown maps 1-based source lines accurately across BOM, LF/CRLF front matter, tables, code, Mermaid and math', () => {
  const source = [
    '\uFEFF---',
    'title: 行号测试',
    'author: tester',
    '---',
    '# 一级标题',
    '',
    '第一段第一行',
    '第一段第二行',
    '',
    '| 列1 | 列2 |',
    '| --- | --- |',
    '| 甲 | 乙 |',
    '| 丙 | 丁 |',
    '',
    '> 引用内容',
    '',
    '---',
    '',
    '- 列表项一',
    '',
    '```js',
    'const a = 1;',
    'const b = 2;',
    '```',
    '',
    '    indented()',
    '',
    '```mermaid',
    'graph LR',
    'A-->B',
    '```',
    '',
    '## 二级标题',
    '',
    '$$',
    'x^2',
    '$$'
  ].join('\r\n');
  const output = renderMarkdown(source, 'fallback');
  assert.equal(output.headings[0].line, 5);
  assert.equal(output.headings[1].line, 33);
  assert.match(output.html, /<h1 id="md-一级标题" data-block="h-0" data-line="5">/);
  assert.match(output.html, /<p data-block="0" data-line="7" data-line-end="8">/);
  assert.match(output.html, /<tr data-line="10">/);
  assert.match(output.html, /<tr data-line="12">/);
  assert.match(output.html, /<tr data-line="13">/);
  assert.match(output.html, /<blockquote data-line="15" data-line-end="15">/);
  assert.match(output.html, /<hr data-line="17" data-line-end="17">/);
  assert.match(output.html, /<li data-block="3" data-line="19" data-line-end="20">/);
  assert.match(output.html, /class="code-block" data-block="c-0" data-line="21" data-line-end="24" data-code-offset="1"/);
  assert.match(output.html, /<pre data-line="26" data-line-end="26" data-code-offset="0"><code>indented\(\)/);
  assert.match(output.html, /<figure class="diagram" data-diagram-state="pending" data-line="28">/);
  assert.doesNotMatch(output.html, /class="diagram"[^>]*data-block/);
  assert.match(output.html, /data-block="m-0"(?: data-line="35" data-line-end="37")?/);
  assert.doesNotMatch(output.html, /data-line="NaN"/);

  const plain = renderMarkdown('# 标题\n\n段落', 'plain');
  assert.equal(plain.headings[0].line, 1);
  assert.match(plain.html, /<p data-block="0" data-line="3" data-line-end="3">/);
});
