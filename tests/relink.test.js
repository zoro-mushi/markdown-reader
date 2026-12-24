import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Library, extractRelativeFromAnyOsPath, normalizeRelativePath } from '../lib/library.js';
import { resolveFolderPickerCommand } from '../lib/desktop.js';
import { createReader } from '../server.js';

test('normalizeRelativePath and extractRelativeFromAnyOsPath handle Windows, UNC and POSIX paths safely', () => {
  assert.equal(normalizeRelativePath('./sub\\book.md'), 'sub/book.md');
  assert.equal(normalizeRelativePath('../escape.md'), '');
  assert.equal(normalizeRelativePath('/abs/path.md'), '');

  assert.equal(extractRelativeFromAnyOsPath('D:\\Notes', 'd:\\notes\\sub\\guide.md'), 'sub/guide.md');
  assert.equal(extractRelativeFromAnyOsPath('D:\\Notes\\', 'D:\\Notes\\book.md'), 'book.md');
  assert.equal(extractRelativeFromAnyOsPath('D:\\Notes', 'D:\\Notes-backup\\guide.md'), null);
  assert.equal(extractRelativeFromAnyOsPath('\\\\server\\share\\docs', '\\\\SERVER\\share\\docs\\a\\b.md'), 'a/b.md');
  assert.equal(extractRelativeFromAnyOsPath('/Users/alice/notes', '/Users/alice/notes/sub/intro.md'), 'sub/intro.md');
  assert.equal(extractRelativeFromAnyOsPath('/Users/alice/notes', '/Users/alice/notes-old/intro.md'), null);
  assert.equal(extractRelativeFromAnyOsPath('D:\\Notes', '/home/alice/notes/book.md'), null);
});

test('Four-tier matching and relinkRoot preserve docId and progress across copied dirs and renames', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'reader-relink-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const dataDir = path.join(root, 'data');
  const dirA = path.join(root, 'notes-a');
  const dirB = path.join(root, 'notes-b');
  await fs.mkdir(path.join(dirA, 'sub'), { recursive: true });
  await fs.writeFile(path.join(dirA, 'alpha.md'), '# Alpha\n\nUnique alpha content');
  await fs.writeFile(path.join(dirA, 'sub', 'beta.md'), '# Beta\n\nUnique beta content');
  await fs.writeFile(path.join(dirA, 'dup-one.md'), '# Dup\n\nSame body');
  await fs.writeFile(path.join(dirA, 'dup-two.md'), '# Dup\n\nSame body');

  const lib = await new Library(dataDir).init();
  await lib.addRoot(dirA);
  const rootId = lib.state.roots[0].id;
  const alphaId = [...lib.files.values()].find(f => f.name === 'alpha.md').id;
  const betaId = [...lib.files.values()].find(f => f.name === 'beta.md').id;
  const dupOneId = [...lib.files.values()].find(f => f.name === 'dup-one.md').id;
  const dupTwoId = [...lib.files.values()].find(f => f.name === 'dup-two.md').id;
  await lib.progress({ id: alphaId, anchor: 'md-alpha', quote: 'Alpha', offset: 10, ratio: 0.7 });
  assert.equal(lib.state.documents[betaId].relativePath, 'sub/beta.md');
  assert.ok(lib.state.documents[alphaId].fingerprint);

  // Copy directory contents to a brand-new folder (simulating cross-volume / new machine copy with fresh inodes)
  await fs.mkdir(path.join(dirB, 'sub'), { recursive: true });
  await fs.copyFile(path.join(dirA, 'alpha.md'), path.join(dirB, 'alpha.md'));
  await fs.copyFile(path.join(dirA, 'sub', 'beta.md'), path.join(dirB, 'sub', 'beta.md'));
  await fs.copyFile(path.join(dirA, 'dup-one.md'), path.join(dirB, 'dup-one.md'));
  await fs.copyFile(path.join(dirA, 'dup-two.md'), path.join(dirB, 'dup-two.md'));

  // Remove original dirA so offline detection triggers
  await fs.rm(dirA, { recursive: true, force: true });
  await lib.scan();
  const offlineRoot = lib.snapshot().roots.find(r => r.id === rootId);
  assert.equal(offlineRoot.missing, true);
  assert.equal(offlineRoot.documentCount, 4);

  // Relink to dirB: all 4 docs recover original IDs via rootId + relativePath
  const relinkRes = await lib.relinkRoot(rootId, dirB);
  assert.equal(relinkRes.matched, 4);
  assert.equal(relinkRes.total, 4);
  assert.equal(relinkRes.root.missing, false);
  assert.equal(lib.state.progress[alphaId].ratio, 0.7);
  assert.equal(lib.files.get(dupOneId).name, 'dup-one.md');
  assert.equal(lib.files.get(dupTwoId).name, 'dup-two.md');

  // Rename alpha.md by copying to a new name and deleting original -> Tier 4 unique fingerprint recovers alphaId
  const renamedPath = path.join(dirB, 'alpha-renamed.md');
  await fs.copyFile(path.join(dirB, 'alpha.md'), renamedPath);
  await fs.rm(path.join(dirB, 'alpha.md'));
  await lib.scan();
  assert.equal(lib.files.get(alphaId).name, 'alpha-renamed.md');
  assert.equal(lib.state.progress[alphaId].ratio, 0.7);

  // Adding a duplicate file while original exists must NOT steal original IDs
  await fs.copyFile(path.join(dirB, 'sub', 'beta.md'), path.join(dirB, 'beta-copy.md'));
  await lib.scan();
  assert.equal(lib.files.get(betaId).name, 'beta.md');
  const copyFile = [...lib.files.values()].find(f => f.name === 'beta-copy.md');
  assert.notEqual(copyFile.id, betaId);
});

test('init backfills legacy Windows state.json paths and HTTP /api/roots/relink validates conflicts', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'reader-relink-http-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const dataDir = path.join(root, 'data');
  const notesNew = path.join(root, 'migrated-notes');
  const otherNotes = path.join(root, 'other-notes');
  await fs.mkdir(path.join(notesNew, 'sub'), { recursive: true });
  await fs.mkdir(otherNotes, { recursive: true });
  await fs.writeFile(path.join(notesNew, 'sub', 'doc.md'), '# Migrated');
  await fs.writeFile(path.join(otherNotes, 'other.md'), '# Other');

  // Seed legacy Windows state.json without rootId/relativePath/fingerprint
  await fs.mkdir(dataDir, { recursive: true });
  await fs.writeFile(path.join(dataDir, 'state.json'), JSON.stringify({
    version: 1,
    roots: [{ id: 'legacy-root', path: 'D:\\OldNotes', name: 'OldNotes' }],
    documents: {
      'legacy-doc': { path: 'D:\\OldNotes\\sub\\doc.md', identity: '1:2:3' }
    },
    progress: { 'legacy-doc': { anchor: 'md-migrated', offset: 0, ratio: 0.5, quote: 'Migrated' } },
    preferences: { mode: 'light', accent: 'blue', fontSize: 18 },
    lastDocument: 'legacy-doc'
  }));

  const { server, token } = await createReader({ dataDir });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const post = (route, body) => fetch(`${origin}/api/${route}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Reader-Token': token },
    body: JSON.stringify(body)
  });

  const boot = await (await fetch(`${origin}/api/bootstrap`)).json();
  assert.equal(boot.roots[0].missing, true);
  assert.equal(boot.roots[0].documentCount, 1);

  assert.equal((await post('roots', { path: otherNotes })).status, 200);
  // Relinking legacy-root onto an already registered root must fail
  assert.equal((await post('roots/relink', { id: 'legacy-root', path: otherNotes })).status, 400);

  const relinkRes = await post('roots/relink', { id: 'legacy-root', path: notesNew });
  assert.equal(relinkRes.status, 200);
  const payload = await relinkRes.json();
  assert.equal(payload.matched, 1);
  assert.equal(payload.total, 1);

  const doc = await (await fetch(`${origin}/api/document?id=legacy-doc`)).json();
  assert.equal(doc.progress.ratio, 0.5);
});

test('resolveFolderPickerCommand supports win32, darwin and Linux desktop sessions', () => {
  const win = resolveFolderPickerCommand({ platform: 'win32', env: { SystemRoot: 'C:\\Windows' } });
  assert.equal(win.kind, 'powershell');

  const mac = resolveFolderPickerCommand({ platform: 'darwin', env: {} });
  assert.equal(mac.kind, 'osascript');
  assert.equal(mac.command, 'osascript');

  const headlessLinux = resolveFolderPickerCommand({
    platform: 'linux',
    env: {},
    which: () => '/usr/bin/zenity'
  });
  assert.equal(headlessLinux, null);

  const zenityLinux = resolveFolderPickerCommand({
    platform: 'linux',
    env: { DISPLAY: ':0' },
    which: name => name === 'zenity' ? '/usr/bin/zenity' : null
  });
  assert.equal(zenityLinux.kind, 'zenity');

  const kdialogLinux = resolveFolderPickerCommand({
    platform: 'linux',
    env: { WAYLAND_DISPLAY: 'wayland-0' },
    which: name => name === 'kdialog' ? '/usr/bin/kdialog' : null
  });
  assert.equal(kdialogLinux.kind, 'kdialog');
});
