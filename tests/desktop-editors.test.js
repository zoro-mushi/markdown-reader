import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import {
  detectEditors,
  findObsidianVault,
  listAvailableEditors,
  resolveOpenDocumentCommand
} from '../lib/desktop.js';
import { renderMarkdown } from '../lib/markdown.js';
import { createReader } from '../server.js';

function makeExists(paths) {
  const set = new Set(paths);
  return target => set.has(target);
}

test('detectEditors resolves safe executables across Windows, macOS and Linux', () => {
  const winEnv = {
    LOCALAPPDATA: 'C:\\Users\\demo\\AppData\\Local',
    ProgramFiles: 'C:\\Program Files',
    'ProgramFiles(x86)': 'C:\\Program Files (x86)',
    PATH: 'C:\\Users\\demo\\AppData\\Local\\Programs\\Microsoft VS Code\\bin;C:\\Users\\demo\\AppData\\Local\\Programs\\cursor\\resources\\app\\bin;C:\\Users\\demo\\AppData\\Local\\Programs\\Obsidian'
  };
  const winFiles = [
    'C:\\Users\\demo\\AppData\\Local\\Programs\\Microsoft VS Code\\bin\\code.cmd',
    'C:\\Users\\demo\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe',
    'C:\\Users\\demo\\AppData\\Local\\Programs\\cursor\\resources\\app\\bin\\cursor.cmd',
    'C:\\Users\\demo\\AppData\\Local\\Programs\\cursor\\Cursor.exe',
    'C:\\Users\\demo\\AppData\\Local\\Programs\\Obsidian\\Obsidian.com',
    'C:\\Users\\demo\\AppData\\Local\\Programs\\Obsidian\\Obsidian.exe',
    'C:\\Program Files\\Typora\\Typora.exe'
  ];
  const winEditors = detectEditors({ platform: 'win32', env: winEnv, existsSync: makeExists(winFiles) });
  assert.deepEqual(winEditors.map(item => item.id), ['vscode', 'cursor', 'obsidian', 'typora', 'default']);
  for (const item of winEditors) {
    if (item.executable) assert.doesNotMatch(item.executable, /\.(cmd|bat|com)$/i);
  }

  // PATH-only .cmd/.com fallback without direct standard install paths
  const pathOnlyFiles = [
    'D:\\Apps\\VSCode\\bin\\code.cmd',
    'D:\\Apps\\VSCode\\Code.exe',
    'D:\\Apps\\Cursor\\resources\\app\\bin\\cursor.cmd',
    'D:\\Apps\\Cursor\\Cursor.exe',
    'D:\\Apps\\Obsidian\\Obsidian.com',
    'D:\\Apps\\Obsidian\\Obsidian.exe'
  ];
  const pathOnly = detectEditors({
    platform: 'win32',
    env: { PATH: 'D:\\Apps\\VSCode\\bin;D:\\Apps\\Cursor\\resources\\app\\bin;D:\\Apps\\Obsidian' },
    existsSync: makeExists(pathOnlyFiles)
  });
  assert.equal(pathOnly.find(item => item.id === 'vscode')?.executable, 'D:\\Apps\\VSCode\\Code.exe');
  assert.equal(pathOnly.find(item => item.id === 'cursor')?.executable, 'D:\\Apps\\Cursor\\Cursor.exe');
  assert.equal(pathOnly.find(item => item.id === 'obsidian')?.executable, 'D:\\Apps\\Obsidian\\Obsidian.exe');

  // Orphan .cmd without sibling .exe is never returned
  const orphanCmd = detectEditors({
    platform: 'win32',
    env: { PATH: 'D:\\Tools\\bin' },
    existsSync: makeExists(['D:\\Tools\\bin\\code.cmd', 'D:\\Tools\\bin\\cursor.cmd'])
  });
  assert.deepEqual(orphanCmd.map(item => item.id), ['default']);

  // macOS CLI + .app fallback
  const macCli = detectEditors({
    platform: 'darwin',
    env: { HOME: '/Users/demo', PATH: '/usr/local/bin' },
    existsSync: makeExists([
      '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code',
      '/Applications/Cursor.app',
      '/Applications/Obsidian.app',
      '/Applications/Typora.app'
    ])
  });
  assert.equal(macCli.find(item => item.id === 'vscode')?.executable, '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code');
  assert.equal(macCli.find(item => item.id === 'cursor')?.appPath, '/Applications/Cursor.app');
  assert.equal(macCli.find(item => item.id === 'obsidian')?.appPath, '/Applications/Obsidian.app');
  assert.equal(macCli.find(item => item.id === 'typora')?.appPath, '/Applications/Typora.app');

  // Linux which + standard/flatpak paths
  const linuxEditors = detectEditors({
    platform: 'linux',
    env: { HOME: '/home/demo', PATH: '/usr/bin' },
    existsSync: makeExists([
      '/usr/share/code/code',
      '/home/demo/.local/share/flatpak/exports/bin/md.obsidian.Obsidian',
      '/usr/bin/typora'
    ]),
    which: name => name === 'cursor' ? '/opt/cursor/cursor' : null
  });
  assert.deepEqual(linuxEditors.map(item => item.id), ['vscode', 'cursor', 'obsidian', 'typora', 'default']);
  assert.equal(linuxEditors.find(item => item.id === 'cursor')?.executable, '/opt/cursor/cursor');

  // Public list hides executable paths
  const publicList = listAvailableEditors({ platform: 'win32', env: winEnv, existsSync: makeExists(winFiles) });
  for (const item of publicList) {
    assert.deepEqual(Object.keys(item).sort(), ['id', 'label']);
  }
});

test('resolveOpenDocumentCommand handles editors, line jumps, Obsidian vaults and errors', () => {
  const winEnv = { SystemRoot: 'C:\\Windows', APPDATA: 'C:\\Users\\demo\\AppData\\Roaming', LOCALAPPDATA: 'C:\\Users\\demo\\AppData\\Local', ProgramFiles: 'C:\\Program Files' };
  const winFiles = [
    'C:\\Users\\demo\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe',
    'C:\\Users\\demo\\AppData\\Local\\Programs\\cursor\\Cursor.exe',
    'C:\\Users\\demo\\AppData\\Local\\Programs\\Obsidian\\Obsidian.exe',
    'C:\\Program Files\\Typora\\Typora.exe'
  ];
  const vaultJson = JSON.stringify({ vaults: { abc: { path: 'D:\\Vault' } } });
  const winOpts = {
    platform: 'win32',
    env: winEnv,
    existsSync: makeExists(winFiles),
    readFileSync: target => {
      if (target === 'C:\\Users\\demo\\AppData\\Roaming\\obsidian\\obsidian.json') return vaultJson;
      const err = new Error('ENOENT');
      err.code = 'ENOENT';
      throw err;
    },
    realpathSync: target => target
  };

  assert.deepEqual(resolveOpenDocumentCommand('D:\\Docs\\a.md', 'default', winOpts), {
    command: 'C:\\Windows\\explorer.exe',
    args: ['D:\\Docs\\a.md'],
    editor: { id: 'default', label: '系统默认程序' }
  });
  assert.deepEqual(resolveOpenDocumentCommand('D:\\Docs\\a.md', 'vscode', winOpts), {
    command: 'C:\\Users\\demo\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe',
    args: ['D:\\Docs\\a.md'],
    editor: { id: 'vscode', label: 'VS Code' }
  });
  assert.deepEqual(resolveOpenDocumentCommand('D:\\Docs\\a.md', 'vscode', { ...winOpts, line: 42 }), {
    command: 'C:\\Users\\demo\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe',
    args: ['--goto', 'D:\\Docs\\a.md:42'],
    editor: { id: 'vscode', label: 'VS Code' }
  });
  assert.deepEqual(resolveOpenDocumentCommand('D:\\Docs\\a.md', 'cursor', { ...winOpts, line: 7 }), {
    command: 'C:\\Users\\demo\\AppData\\Local\\Programs\\cursor\\Cursor.exe',
    args: ['--goto', 'D:\\Docs\\a.md:7'],
    editor: { id: 'cursor', label: 'Cursor' }
  });
  assert.deepEqual(resolveOpenDocumentCommand('D:\\Docs\\a.md', 'typora', winOpts), {
    command: 'C:\\Program Files\\Typora\\Typora.exe',
    args: ['D:\\Docs\\a.md'],
    editor: { id: 'typora', label: 'Typora' }
  });

  // Obsidian: inside vault (case-insensitive drive + Chinese/spaces URI encoded)
  const inside = resolveOpenDocumentCommand('d:\\Vault\\中文 笔记\\note.md', 'obsidian', winOpts);
  assert.equal(inside.command, 'C:\\Users\\demo\\AppData\\Local\\Programs\\Obsidian\\Obsidian.exe');
  assert.equal(inside.args[0], `obsidian://open?path=${encodeURIComponent('d:/Vault/中文 笔记/note.md')}`);
  assert.equal(findObsidianVault('d:\\Vault\\note.md', winOpts).status, 'found');

  // Obsidian: sibling directory prefix must NOT match
  assert.equal(findObsidianVault('D:\\Vault2\\note.md', winOpts).status, 'not_in_vault');
  assert.throws(() => resolveOpenDocumentCommand('D:\\Vault2\\note.md', 'obsidian', winOpts), /Obsidian 仓库/);

  // Obsidian: missing/corrupt obsidian.json falls back cleanly to URI launch
  const noConfigOpts = { ...winOpts, readFileSync: () => { throw new Error('missing'); } };
  assert.equal(findObsidianVault('D:\\Elsewhere\\note.md', noConfigOpts).status, 'unknown');
  assert.equal(resolveOpenDocumentCommand('D:\\Elsewhere\\note.md', 'obsidian', noConfigOpts).args[0], `obsidian://open?path=${encodeURIComponent('D:/Elsewhere/note.md')}`);

  // macOS .app launch and default
  const macOpts = {
    platform: 'darwin',
    env: { HOME: '/Users/demo' },
    existsSync: makeExists(['/Applications/Cursor.app', '/Applications/Typora.app', '/Applications/Obsidian.app']),
    readFileSync: () => { throw new Error('missing'); },
    realpathSync: target => target
  };
  assert.deepEqual(resolveOpenDocumentCommand('/Users/demo/note.md', 'default', macOpts).command, 'open');
  assert.deepEqual(resolveOpenDocumentCommand('/Users/demo/note.md', 'cursor', macOpts).args, ['-a', '/Applications/Cursor.app', '/Users/demo/note.md']);
  assert.deepEqual(resolveOpenDocumentCommand('/Users/demo/note.md', 'typora', macOpts).args, ['-a', '/Applications/Typora.app', '/Users/demo/note.md']);
  assert.equal(resolveOpenDocumentCommand('/Users/demo/note.md', 'obsidian', macOpts).command, 'open');

  // Linux default & typora
  const linuxOpts = {
    platform: 'linux',
    env: { HOME: '/home/demo', PATH: '/usr/bin' },
    existsSync: makeExists(['/usr/bin/typora']),
    readFileSync: () => { throw new Error('missing'); },
    realpathSync: target => target
  };
  assert.deepEqual(resolveOpenDocumentCommand('/home/demo/note.md', 'default', linuxOpts).command, 'xdg-open');
  assert.deepEqual(resolveOpenDocumentCommand('/home/demo/note.md', 'typora', linuxOpts).command, '/usr/bin/typora');

  // Validation errors
  assert.throws(() => resolveOpenDocumentCommand('D:\\Docs\\a.md', 'vim', winOpts), /不支持的外部编辑器/);
  assert.throws(() => resolveOpenDocumentCommand('D:\\Docs\\a.md', 'vscode', { ...winOpts, existsSync: () => false }), /未检测到已安装/);
  for (const line of [0, -1, 1.5, 'abc', 1000001]) {
    assert.throws(() => resolveOpenDocumentCommand('D:\\Docs\\a.md', 'vscode', { ...winOpts, line }), /行号参数无效/);
  }
});

test('renderMarkdown annotates headings with 1-based source lines across frontmatter', () => {
  const plain = renderMarkdown('# First\n\nParagraph\n\n## Second', 'plain');
  assert.equal(plain.headings[0].line, 1);
  assert.equal(plain.headings[1].line, 5);
  assert.match(plain.html, /<h1[^>]*data-line="1"/);
  assert.match(plain.html, /<h2[^>]*data-line="5"/);

  const withFront = renderMarkdown('---\r\ntitle: Demo\r\ntags: [a]\r\n---\r\n# Heading One\r\n\r\n### Heading Three', 'front');
  assert.equal(withFront.headings[0].line, 5);
  assert.equal(withFront.headings[1].line, 7);
  assert.match(withFront.html, /<h1[^>]*data-line="5"/);
  assert.match(withFront.html, /<h3[^>]*data-line="7"/);
});

test('HTTP bootstrap exposes safe editors list and open-document validates auth and inputs', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'reader-editors-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const notes = path.join(root, 'notes');
  await fs.mkdir(notes, { recursive: true });
  await fs.writeFile(path.join(notes, 'hello.md'), '# Hello\n\nWorld');

  const { server, library } = await createReader({ dataDir: path.join(root, 'state') });
  await library.addRoot(notes);
  const docId = [...library.files.keys()][0];
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));

  const origin = `http://127.0.0.1:${server.address().port}`;
  const bootstrap = await (await fetch(`${origin}/api/bootstrap`)).json();
  assert(Array.isArray(bootstrap.editors));
  assert(bootstrap.editors.some(item => item.id === 'default'));
  for (const item of bootstrap.editors) {
    assert.deepEqual(Object.keys(item).sort(), ['id', 'label']);
  }

  assert.equal(
    (await fetch(`${origin}/api/system/open-document`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: docId, editor: 'default' })
    })).status,
    403
  );
  assert.equal(
    (await fetch(`${origin}/api/system/open-document`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Reader-Token': bootstrap.token, Origin: 'https://evil.example' },
      body: JSON.stringify({ id: docId, editor: 'default' })
    })).status,
    403
  );

  const post = body => fetch(`${origin}/api/system/open-document`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Reader-Token': bootstrap.token },
    body: JSON.stringify(body)
  });
  assert.equal((await post({ id: 'missing-id', editor: 'default' })).status, 400);
  assert.equal((await post({ id: docId, editor: 'notepad++' })).status, 400);
  assert.equal((await post({ id: docId, editor: 'default', line: 0 })).status, 400);
});
