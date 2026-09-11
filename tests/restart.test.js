import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { once } from 'node:events';
import { createReader } from '../server.js';

test('Stopping and restarting the HTTP service preserves the library, theme and reading position', async t => {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'reader-restart-'));
  t.after(() => fs.rm(workspace, { recursive: true, force: true }));
  const notes = path.join(workspace, 'notes');
  const dataDir = path.join(workspace, 'data');
  await fs.mkdir(notes);
  await fs.writeFile(path.join(notes, 'book.md'), '# 章节\n\n需要恢复的正文');
  async function start() {
    const { server } = await createReader({ dataDir });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return { server, origin: `http://127.0.0.1:${server.address().port}` };
  }
  const initial = await start();
  const bootstrap = await (await fetch(`${initial.origin}/api/bootstrap`)).json();
  const post = async (route, body) => {
    const response = await fetch(`${initial.origin}/api/${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Reader-Token': bootstrap.token }, body: JSON.stringify(body) });
    assert.equal(response.status, 200);
  };
  await post('roots', { path: notes });
  const listing = await (await fetch(`${initial.origin}/api/library`)).json();
  const id = listing.files[0].id;
  await post('preferences', { mode: 'dark', accent: 'rose', fontSize: 22 });
  await post('progress', { id, anchor: 'md-章节', quote: '需要恢复的正文', offset: 25, ratio: 0.65 });
  await new Promise(resolve => initial.server.close(resolve));
  const restarted = await start();
  t.after(() => new Promise(resolve => restarted.server.close(resolve)));
  const restored = await (await fetch(`${restarted.origin}/api/bootstrap`)).json();
  assert.equal(restored.lastDocument, id);
  assert.deepEqual(restored.preferences, { mode: 'dark', accent: 'rose', fontSize: 22 });
  assert.equal(restored.files[0].id, id);
  const document = await (await fetch(`${restarted.origin}/api/document?id=${id}`)).json();
  assert.equal(document.progress.ratio, 0.65);
  assert.equal(document.progress.quote, '需要恢复的正文');
});
