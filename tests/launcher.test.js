import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { resolveBrowserCommand } from '../lib/desktop.js';
import { createReader, probeHealth } from '../server.js';
import { planShortcuts } from '../scripts/shortcut.mjs';

const run = promisify(execFile);
const repoDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const launcherPath = path.join(repoDir, 'scripts', 'launcher.mjs');
const shortcutPath = path.join(repoDir, 'scripts', 'shortcut.mjs');

async function getFreePort() {
  const srv = net.createServer();
  srv.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  const port = srv.address().port;
  await new Promise(resolve => srv.close(resolve));
  return port;
}

test('Health endpoint validates host/origin and shutdown endpoint enforces allowShutdown and token', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'reader-health-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));

  // Default createReader disables shutdown
  const basic = await createReader({ dataDir });
  basic.server.listen(0, '127.0.0.1');
  await once(basic.server, 'listening');
  t.after(() => new Promise(resolve => basic.server.close(resolve)));
  const basicOrigin = `http://127.0.0.1:${basic.server.address().port}`;

  const health = await (await fetch(`${basicOrigin}/api/health`)).json();
  assert.equal(health.ok, true);
  assert.equal(health.app, 'markdown-reader');
  assert.equal(health.dataDir, dataDir);
  assert.equal(health.pid, process.pid);
  assert.equal((await fetch(`${basicOrigin}/api/health`, { headers: { Origin: 'https://evil.example' } })).status, 403);

  const bootstrap = await (await fetch(`${basicOrigin}/api/bootstrap`)).json();
  assert.equal(bootstrap.canShutdown, false);
  assert.ok(bootstrap.version);
  assert.equal(
    (await fetch(`${basicOrigin}/api/system/shutdown`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Reader-Token': bootstrap.token },
      body: '{}'
    })).status,
    403
  );

  // Enabled shutdown requires valid token and invokes onShutdown after writeQueue
  let shutdownCalled = false;
  const managed = await createReader({
    dataDir,
    allowShutdown: true,
    onShutdown: () => { shutdownCalled = true; }
  });
  managed.server.listen(0, '127.0.0.1');
  await once(managed.server, 'listening');
  t.after(() => new Promise(resolve => managed.server.close(resolve)));
  const managedOrigin = `http://127.0.0.1:${managed.server.address().port}`;
  assert.equal((await (await fetch(`${managedOrigin}/api/bootstrap`)).json()).canShutdown, true);
  assert.equal(
    (await fetch(`${managedOrigin}/api/system/shutdown`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Reader-Token': 'wrong' },
      body: '{}'
    })).status,
    403
  );
  assert.equal(shutdownCalled, false);
  const okRes = await fetch(`${managedOrigin}/api/system/shutdown`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Reader-Token': managed.token },
    body: '{}'
  });
  assert.equal(okRes.status, 200);
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(shutdownCalled, true);
});

test('Launcher starts in background, reuses single instance, registers root, reports status and stops cleanly', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'reader-launcher-'));
  const dataDir = path.join(root, 'data');
  const notesDir = path.join(root, 'notes');
  await fs.mkdir(notesDir, { recursive: true });
  await fs.writeFile(path.join(notesDir, 'hello.md'), '# 你好\n\n测试正文');
  const port = await getFreePort();
  const baseArgs = ['--port', String(port), '--data-dir', dataDir];

  t.after(async () => {
    await run(process.execPath, [launcherPath, 'stop', ...baseArgs]).catch(() => {});
    await fs.rm(root, { recursive: true, force: true });
  });

  // Background start
  const startRes = await run(process.execPath, [launcherPath, 'start', '--background', '--no-open', ...baseArgs]);
  assert.match(startRes.stdout, /已在后台启动阅读器/);
  const health = await probeHealth(port);
  assert.ok(health);

  // Runtime file exists
  const runtimeFile = path.join(dataDir, `runtime-${port}.json`);
  const runtime = JSON.parse(await fs.readFile(runtimeFile, 'utf8'));
  assert.equal(runtime.pid, health.pid);
  assert.ok(runtime.token);

  // Second start reuses instance and registers folder
  const reuseRes = await run(process.execPath, [launcherPath, 'start', '--no-open', ...baseArgs, '--add-root', notesDir]);
  assert.match(reuseRes.stdout, /已复用现有实例/);
  const listing = await (await fetch(`http://127.0.0.1:${port}/api/library`)).json();
  assert.equal(listing.files.length, 1);
  assert.equal(listing.files[0].name, 'hello.md');

  // Status shows running
  const statusRes = await run(process.execPath, [launcherPath, 'status', ...baseArgs]);
  assert.match(statusRes.stdout, /运行中/);

  // Stop shuts down cleanly and removes runtimeFile
  const stopRes = await run(process.execPath, [launcherPath, 'stop', ...baseArgs]);
  assert.match(stopRes.stdout, /已停止本地阅读器服务/);
  assert.equal(await probeHealth(port), null);
  await assert.rejects(() => fs.access(runtimeFile));

  // Second stop is idempotent
  const stopAgain = await run(process.execPath, [launcherPath, 'stop', ...baseArgs]);
  assert.match(stopAgain.stdout, /未在端口/);
});

test('resolveBrowserCommand supports app mode, browser mode, none and fallback across platforms', () => {
  assert.equal(resolveBrowserCommand('http://127.0.0.1:4318', 'none', { platform: 'linux' }), null);

  const winApp = resolveBrowserCommand('http://127.0.0.1:4318', 'app', {
    platform: 'win32',
    env: { 'ProgramFiles(x86)': 'C:\\Program Files (x86)' },
    existsSync: p => p.endsWith('msedge.exe')
  });
  assert.equal(winApp.appMode, true);
  assert.deepEqual(winApp.args, ['--app=http://127.0.0.1:4318']);

  const winFallback = resolveBrowserCommand('http://127.0.0.1:4318', 'app', {
    platform: 'win32',
    env: {},
    existsSync: () => false
  });
  assert.equal(winFallback.appMode, false);
  assert.equal(winFallback.command, 'rundll32.exe');

  const macApp = resolveBrowserCommand('http://127.0.0.1:4318', 'app', {
    platform: 'darwin',
    existsSync: p => p.includes('Google Chrome.app')
  });
  assert.equal(macApp.appMode, true);
  assert.deepEqual(macApp.args, ['--app=http://127.0.0.1:4318']);

  const linuxFallback = resolveBrowserCommand('http://127.0.0.1:4318', 'app', {
    platform: 'linux',
    env: { PATH: '/usr/bin' },
    existsSync: () => false
  });
  assert.equal(linuxFallback.appMode, false);
  assert.equal(linuxFallback.command, 'xdg-open');
});

test('Shortcut planner and dry-run CLI produce valid platform descriptors', async () => {
  const winItems = planShortcuts({
    appDir: 'D:\\Tools\\markdown-reader',
    platform: 'win32',
    env: { USERPROFILE: 'C:\\Users\\Alice', APPDATA: 'C:\\Users\\Alice\\AppData\\Roaming' },
    mode: 'app',
    target: 'both',
    stopShortcut: true
  });
  assert.equal(winItems.length, 4);
  assert.equal(winItems[0].targetPath, 'wscript.exe');
  assert.match(winItems[0].arguments, /start-silent\.vbs" --app$/);
  assert.match(winItems[0].iconLocation, /public\\icon\.ico,0$/);

  const linuxItems = planShortcuts({
    appDir: '/opt/markdown-reader',
    platform: 'linux',
    home: '/home/alice',
    mode: 'browser',
    target: 'both',
    stopShortcut: true
  });
  assert.equal(linuxItems.length, 4);
  assert.match(linuxItems[0].content, /Terminal=false/);
  assert.match(linuxItems[0].content, /--browser/);

  const macItems = planShortcuts({
    appDir: '/Applications/markdown-reader',
    platform: 'darwin',
    home: '/Users/alice',
    mode: 'app',
    target: 'desktop',
    stopShortcut: true
  });
  assert.equal(macItems.length, 2);
  assert.equal(macItems[0].type, 'macos-app');
  assert.match(macItems[0].files['Contents/MacOS/launch'], /--background --app/);

  const dry = await run(process.execPath, [shortcutPath, '--dry-run', '--target', 'desktop']);
  const parsed = JSON.parse(dry.stdout);
  assert.equal(parsed.remove, false);
  assert.equal(parsed.items.length, 1);
});
