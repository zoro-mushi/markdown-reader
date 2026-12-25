import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { normalizeEditorConfig } from '../lib/config.js';
import { resolveEditorCommand } from '../lib/desktop.js';
import { computeBlockSubLine, computeCodeLineColumn } from '../public/external-editor.js';
import { createReader } from '../server.js';

function fakeSpawnRecorder({ error = null } = {}) {
  const calls = [];
  const spawnImpl = (command, args, options) => {
    calls.push({ command, args, options });
    const child = new EventEmitter();
    child.unref = () => { child.unreffed = true; };
    queueMicrotask(() => {
      if (error) child.emit('error', error);
      else child.emit('spawn');
    });
    return child;
  };
  return { calls, spawnImpl };
}

test('Client line/column calculators handle code blocks, soft wraps, atomic math and lineEnd clamping', () => {
  assert.deepEqual(computeCodeLineColumn(10, 14, 1, ''), { line: 11, column: 1 });
  assert.deepEqual(computeCodeLineColumn(10, 14, 1, 'const x = 1;\n  let'), { line: 12, column: 6 });
  assert.deepEqual(computeCodeLineColumn(10, 14, 0, 'a\nb\nc\nd\ne\nf'), { line: 14, column: 2 });
  const entries = [
    { text: 'line1\nline2 ', atomic: false, start: 0, end: 12 },
    { text: '$$\na\nb\n$$', atomic: true, start: 12, end: 21 },
    { text: '\nline3 tail', atomic: false, start: 21, end: 32 }
  ];
  assert.deepEqual(computeBlockSubLine(5, 8, entries, 8), { line: 6, column: 1 });
  assert.deepEqual(computeBlockSubLine(5, 8, entries, 25), { line: 7, column: 1 });
  assert.deepEqual(computeBlockSubLine(5, 6, entries, 25), { line: 6, column: 1 });
});

test('resolveEditorCommand handles Windows .exe/cli.js safety, system zero-concat, Obsidian URI and Typora', () => {
  const vscode = normalizeEditorConfig('vscode');
  const winFromBinCmd = resolveEditorCommand(vscode, 'C:\\Docs\\a & b (测试).md', {
    line: 12,
    column: 4,
    platform: 'win32',
    env: { PATH: 'C:\\Tools\\VSCode\\bin' },
    existsSync: p => p === 'C:\\Tools\\VSCode\\bin\\code.cmd' ||
      p === 'C:\\Tools\\VSCode\\Code.exe' ||
      p === 'C:\\Tools\\VSCode\\resources\\app\\out\\cli.js'
  });
  assert.equal(winFromBinCmd.command, 'C:\\Tools\\VSCode\\Code.exe');
  assert.deepEqual(winFromBinCmd.args, ['C:\\Tools\\VSCode\\resources\\app\\out\\cli.js', '-g', 'C:\\Docs\\a & b (测试).md:12:4']);
  assert.equal(winFromBinCmd.env.ELECTRON_RUN_AS_NODE, '1');
  assert.equal(winFromBinCmd.lineApplied, true);

  const cursor = normalizeEditorConfig('cursor');
  const winCursorNoCli = resolveEditorCommand(cursor, 'C:\\Docs\\note.md', {
    line: 5,
    platform: 'win32',
    env: { PATH: 'C:\\Cursor\\resources\\app\\bin' },
    existsSync: p => p === 'C:\\Cursor\\resources\\app\\bin\\cursor.cmd' || p === 'C:\\Cursor\\Cursor.exe'
  });
  assert.equal(winCursorNoCli.command, 'C:\\Cursor\\Cursor.exe');
  assert.deepEqual(winCursorNoCli.args, ['-g', 'C:\\Docs\\note.md:5:1']);
  assert.equal(winCursorNoCli.env, undefined);

  const sys = normalizeEditorConfig('system');
  const winSystem = resolveEditorCommand(sys, 'C:\\Docs\\$(whoami) & x.md', {
    line: 9,
    platform: 'win32',
    env: { SystemRoot: 'C:\\Windows' }
  });
  assert.equal(winSystem.command, 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  assert.equal(winSystem.args.includes('C:\\Docs\\$(whoami) & x.md'), false);
  assert.equal(winSystem.env.READER_OPEN_TARGET, 'C:\\Docs\\$(whoami) & x.md');
  assert.equal(winSystem.lineApplied, false);

  const obs = normalizeEditorConfig('obsidian');
  const linuxObs = resolveEditorCommand(obs, '/notes/中文 & 笔记.md', { platform: 'linux', env: {} });
  assert.equal(linuxObs.command, 'xdg-open');
  assert.equal(linuxObs.args[0], `obsidian://open?path=${encodeURIComponent('/notes/中文 & 笔记.md')}`);

  const typora = normalizeEditorConfig('typora');
  const macTypora = resolveEditorCommand(typora, '/notes/readme.md', {
    platform: 'darwin',
    env: {},
    existsSync: p => p === '/Applications/Typora.app'
  });
  assert.deepEqual(macTypora, { command: 'open', args: ['-a', 'Typora', '/notes/readme.md'], lineApplied: false });
});

test('POST /api/system/open-editor enforces disabled state, token, origin, sandbox, validation and sanitized discovery', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'reader-editor-api-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const notes = path.join(root, 'notes');
  await fs.mkdir(notes, { recursive: true });
  const specialName = "a & b $(echo hi) '中文'.md";
  const mdPath = path.join(notes, specialName);
  await fs.writeFile(mdPath, '# 标题\n\n正文');
  const outsidePath = path.join(root, 'secret.md');
  await fs.writeFile(outsidePath, '# secret');

  // 1) Disabled by default
  const off = await createReader({ dataDir: path.join(root, 'state-off') });
  off.server.listen(0, '127.0.0.1');
  await once(off.server, 'listening');
  t.after(() => new Promise(resolve => off.server.close(resolve)));
  const offOrigin = `http://127.0.0.1:${off.server.address().port}`;
  const offBoot = await (await fetch(`${offOrigin}/api/bootstrap`)).json();
  assert.deepEqual(offBoot.editor, { enabled: false, label: '', supportsLine: false });
  assert.equal((await (await fetch(`${offOrigin}/api/health`)).json()).editorEnabled, false);
  const offPost = await fetch(`${offOrigin}/api/system/open-editor`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Reader-Token': off.token },
    body: JSON.stringify({ id: 'any' })
  });
  assert.equal(offPost.status, 403);

  // 2) Enabled with custom command + spawn double
  const recorder = fakeSpawnRecorder();
  const customEditor = normalizeEditorConfig({
    label: 'MyEd',
    command: '/opt/private/bin/my-secret-editor',
    args: ['+{line}', '{file}'],
    argsWithoutLine: ['{file}']
  });
  const on = await createReader({
    dataDir: path.join(root, 'state-on'),
    editor: customEditor,
    editorOptions: { spawnImpl: recorder.spawnImpl }
  });
  await on.library.addRoot(notes);
  const docId = on.library.snapshot().files[0].id;
  on.server.listen(0, '127.0.0.1');
  await once(on.server, 'listening');
  t.after(() => new Promise(resolve => on.server.close(resolve)));
  const origin = `http://127.0.0.1:${on.server.address().port}`;

  // Bootstrap and health must not leak command or args
  const bootRaw = await (await fetch(`${origin}/api/bootstrap`)).text();
  const healthRaw = await (await fetch(`${origin}/api/health`)).text();
  assert.doesNotMatch(bootRaw, /my-secret-editor|\+\{line\}/);
  assert.doesNotMatch(healthRaw, /my-secret-editor|\+\{line\}/);
  assert.deepEqual(JSON.parse(bootRaw).editor, { enabled: true, label: 'MyEd', supportsLine: true });
  assert.equal(JSON.parse(healthRaw).editorEnabled, true);

  const post = (body, headers = {}) => fetch(`${origin}/api/system/open-editor`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Reader-Token': on.token, ...headers },
    body: JSON.stringify(body)
  });

  // Security rejections
  assert.equal((await post({ id: docId }, { 'X-Reader-Token': 'bad' })).status, 403);
  assert.equal((await post({ id: docId }, { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await post({ id: 'missing-id' })).status, 400);
  for (const badLine of [0, -5, 1.5, 1_000_001, '--malicious']) {
    assert.equal((await post({ id: docId, line: badLine })).status, 400, String(badLine));
  }
  assert.equal((await post({ id: docId, line: 1, column: 0 })).status, 400);

  // Symlink escaping root rejected even if registered path is swapped to symlink
  const linkPath = path.join(notes, 'escape.md');
  await fs.symlink(outsidePath, linkPath);
  const existing = on.library.files.get(docId);
  on.library.files.set('escape-id', { ...existing, id: 'escape-id', path: linkPath });
  assert.equal((await post({ id: 'escape-id', line: 1 })).status, 400);

  // Extra fields (path/command/args) are ignored; shell:false preserves special characters verbatim
  const ok = await post({
    id: docId,
    line: 3,
    column: 2,
    path: outsidePath,
    file: outsidePath,
    command: 'rm',
    args: ['-rf', '/']
  });
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { ok: true, label: 'MyEd', lineApplied: true });
  assert.equal(recorder.calls.length, 1);
  assert.equal(recorder.calls[0].command, '/opt/private/bin/my-secret-editor');
  assert.deepEqual(recorder.calls[0].args, ['+3', await fs.realpath(mdPath)]);
  assert.equal(recorder.calls[0].options.shell, false);

  // Without line uses argsWithoutLine
  const docOnly = await post({ id: docId });
  assert.equal(docOnly.status, 200);
  assert.deepEqual(await docOnly.json(), { ok: true, label: 'MyEd', lineApplied: false });
  assert.deepEqual(recorder.calls[1].args, [await fs.realpath(mdPath)]);

  // Spawn error returns 400 gracefully without crashing server
  const failing = await createReader({
    dataDir: path.join(root, 'state-fail'),
    editor: normalizeEditorConfig('vscode'),
    editorOptions: { spawnImpl: fakeSpawnRecorder({ error: Object.assign(new Error('ENOENT'), { code: 'ENOENT' }) }).spawnImpl }
  });
  await failing.library.addRoot(notes);
  const failDocId = failing.library.snapshot().files[0].id;
  failing.server.listen(0, '127.0.0.1');
  await once(failing.server, 'listening');
  t.after(() => new Promise(resolve => failing.server.close(resolve)));
  const failRes = await fetch(`http://127.0.0.1:${failing.server.address().port}/api/system/open-editor`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Reader-Token': failing.token },
    body: JSON.stringify({ id: failDocId, line: 2 })
  });
  assert.equal(failRes.status, 400);
  assert.match((await failRes.json()).error, /无法启动 VS Code/);
});
