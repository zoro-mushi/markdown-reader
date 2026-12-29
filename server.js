import { canPickFolder, listAvailableEditors, openDocumentInEditor, openReaderUrl, pickFolder, revealDocument } from './lib/desktop.js';
import http from 'node:http';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { Library, isInside } from './lib/library.js';
import { resolveRuntimeConfig } from './lib/config.js';

const base = path.dirname(fileURLToPath(import.meta.url));
const pkgVersion = (() => {
  try { return JSON.parse(fsSync.readFileSync(path.join(base, 'package.json'), 'utf8')).version || '0.0.0'; }
  catch { return '0.0.0'; }
})();
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.avif': 'image/avif', '.ico': 'image/x-icon', '.bmp': 'image/bmp', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf' };

export async function createReader({
  dataDir = path.join(base, '.reader-data'),
  allowShutdown = false,
  onShutdown = null,
  examples = false
} = {}) {
  const library = await new Library(dataDir).init();
  let picking = false;
  let shuttingDown = false;
  const token = randomBytes(24).toString('hex');
  const send = (res, status, value) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(value)); };
  const file = async (res, filename) => {
    const bytes = await fs.readFile(filename);
    res.writeHead(200, { 'Content-Type': types[path.extname(filename).toLowerCase()] || 'application/octet-stream' });
    res.end(bytes);
  };
  const server = http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: http: https:; font-src 'self'; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'");
    try {
      const expectedHost = `127.0.0.1:${server.address().port}`;
      if (req.headers.host !== expectedHost || (req.headers.origin && req.headers.origin !== `http://${expectedHost}`)) return send(res, 403, { error: '只允许本地阅读器访问' });
      const url = new URL(req.url, `http://${expectedHost}`);
      if (req.method === 'POST') {
        if (req.headers['x-reader-token'] !== token || !req.headers['content-type']?.startsWith('application/json')) return send(res, 403, { error: '请求校验失败，请刷新页面' });
        let bytes = 0;
        const chunks = [];
        for await (const chunk of req) { bytes += chunk.length; if (bytes > 32768) return send(res, 413, { error: '请求过大' }); chunks.push(chunk); }
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!body || typeof body !== 'object') throw new Error('请求格式无效');
        if (url.pathname === '/api/system/shutdown') {
          if (!allowShutdown) return send(res, 403, { error: '当前模式不支持关闭服务' });
          if (!shuttingDown) {
            shuttingDown = true;
            res.once('finish', () => {
              Promise.resolve(library.writeQueue).catch(() => {}).finally(() => {
                if (typeof onShutdown === 'function') onShutdown();
              });
            });
          }
          return send(res, 200, { ok: true });
        }
        if (url.pathname === '/api/system/pick-folder') {
          if (picking) throw new Error('已有文件夹选择窗口打开');
          picking = true;
          try { return send(res, 200, { path: await pickFolder() }); }
          finally { picking = false; }
        }
        if (url.pathname === '/api/system/reveal-document') await revealDocument(library, body.id);
        else if (url.pathname === '/api/system/open-document') return send(res, 200, { ok: true, ...await openDocumentInEditor(library, body) });
        else if (url.pathname === '/api/scan') return send(res, 200, await library.scanRange(body));
        else if (url.pathname === '/api/roots/preview') return send(res, 200, await library.previewRemoval(body.id));
        else if (url.pathname === '/api/history/list') return send(res, 200, library.archived());
        else if (url.pathname === '/api/history/status') {
          await library.writeQueue.catch(() => {});
          return send(res, 200, { receipt: library.historyStatus(body).receipt, ...library.snapshot() });
        } else if (url.pathname === '/api/history/clear') {
          const receipt = await library.clearHistory(body.ids, body.operation ? body : undefined);
          return send(res, 200, { ok: true, receipt, ...library.snapshot() });
        }
        else if (url.pathname === '/api/documents/recovery') return send(res, 200, library.recovery(body));
        else if (url.pathname === '/api/documents/recover') await library.recover(body);
        else if (url.pathname === '/api/documents/records') return send(res, 200, library.recordDetails(body.ids));
        else if (url.pathname === '/api/documents/excerpt') return send(res, 200, await library.excerpt(body.id, body.previousId));
        else if (url.pathname === '/api/documents/associate') await library.associate(body);
        else if (url.pathname === '/api/roots') {
          const recovered = await library.addRoot(body.path);
          return send(res, 200, { ok: true, recovered, ...library.snapshot() });
        }
        else if (url.pathname === '/api/roots/remove') await library.removeRoot(body.id, body.signature);
        else if (url.pathname === '/api/hidden') return send(res, 200, { ok: true, hiddenFiles: await library.updateHidden(body.hidden, body.change) });
        else if (url.pathname === '/api/preferences') return send(res, 200, { ok: true, ...await library.preferences(body) });
        else if (url.pathname === '/api/progress') await library.progress(body);
        else return send(res, 404, { error: '接口不存在' });
        if (['/api/roots/remove', '/api/documents/associate', '/api/documents/recover'].includes(url.pathname)) {
          return send(res, 200, { ok: true, ...library.snapshot() });
        }
        return send(res, 200, { ok: true });
      }
      if (req.method !== 'GET') return send(res, 405, { error: '不支持该方法' });
      if (url.pathname === '/api/health') {
        return send(res, 200, {
          ok: true,
          app: 'markdown-reader',
          version: pkgVersion,
          pid: process.pid,
          port: server.address().port,
          examples: Boolean(examples),
          dataDir: library.dataDir
        });
      }
      if (url.pathname === '/api/bootstrap') {
        // A reload can race the previous page's keepalive layout submission.
        if (url.searchParams.has('pendingLayout')) await library.writeQueue.catch(() => {});
        return send(res, 200, {
          token,
          version: pkgVersion,
          canPickFolder,
          canShutdown: Boolean(allowShutdown),
          editors: listAvailableEditors(),
          preferences: library.state.preferences,
          lastDocument: library.state.lastDocument,
          ...library.snapshot()
        });
      }
      if (url.pathname === '/api/library') {
        if (url.searchParams.get('poll') === '1') {
          const result = await library.poll(url.searchParams.get('doc'), url.searchParams.get('since'));
          return send(res, 200, { ...result, preferences: library.state.preferences });
        }
        await library.scan();
        return send(res, 200, library.snapshot());
      }
      if (url.pathname === '/api/document') return send(res, 200, await library.document(url.searchParams.get('id')));
      if (url.pathname === '/api/asset') return await file(res, await library.asset(url.searchParams.get('doc'), url.searchParams.get('path') || ''));
      const vendorRoots = [
        ['/vendor/mermaid/', path.join(base, 'node_modules/mermaid/dist')],
        ['/vendor/katex/', path.join(base, 'node_modules/katex/dist')],
        ['/vendor/hljs/', path.join(base, 'node_modules/highlight.js/styles')]
      ];
      const match = vendorRoots.find(([prefix]) => url.pathname.startsWith(prefix));
      const root = match ? match[1] : path.join(base, 'public');
      const relative = match ? url.pathname.slice(match[0].length) : url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
      const resolved = path.resolve(root, decodeURIComponent(relative));
      if (!isInside(root, resolved)) return send(res, 403, { error: '路径不可访问' });
      await file(res, resolved);
    } catch (error) { send(res, error.code === 'ENOENT' ? 404 : 400, { error: error.code === 'ENOENT' ? '文件不存在或已移动' : error.message }); }
  });
  return { server, library, token };
}

export async function probeHealth(port, timeoutMs = 1500) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) return null;
    const data = await response.json();
    return data?.ok && data?.app === 'markdown-reader' ? data : null;
  } catch {
    return null;
  }
}

export async function registerRootsOnRunning(port, roots) {
  if (!roots?.length) return;
  const address = `http://127.0.0.1:${port}`;
  const bootstrapResponse = await fetch(`${address}/api/bootstrap`, { signal: AbortSignal.timeout(3000) });
  if (!bootstrapResponse.ok) throw new Error('无法获取运行中阅读器的会话信息');
  const { token } = await bootstrapResponse.json();
  for (const dir of roots) {
    try {
      const response = await fetch(`${address}/api/roots`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Reader-Token': token },
        body: JSON.stringify({ path: dir }),
        signal: AbortSignal.timeout(10000)
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        console.warn(`警告：未能添加目录 ${dir}：${result.error || response.status}`);
      }
    } catch (error) {
      console.warn(`警告：未能添加目录 ${dir}：${error.message}`);
    }
  }
}

async function writeRuntimeFile(filePath, payload) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const temp = `${filePath}.${process.pid}.tmp`;
  await fs.writeFile(temp, JSON.stringify(payload, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  await fs.rename(temp, filePath);
  if (process.platform !== 'win32') {
    await fs.chmod(filePath, 0o600).catch(() => {});
  }
}

async function removeOwnRuntimeFile(filePath) {
  try {
    const current = JSON.parse(await fs.readFile(filePath, 'utf8'));
    if (current?.pid === process.pid) {
      await fs.rm(filePath, { force: true });
    }
  } catch {
    // Ignore missing or unreadable runtime file on exit.
  }
}

function printHelp() {
  console.log([
    '用法：node server.js [选项] [文档文件夹...]',
    '',
    '选项：',
    '  --open               启动后打开浏览器',
    '  --no-open            启动后不自动打开浏览器',
    '  --app                优先以浏览器独立 App 窗口打开',
    '  --browser            以默认浏览器标签页打开',
    '  --port <端口>        指定监听端口（默认 4318，示例模式 4328）',
    '  --data-dir <目录>    指定外部数据目录',
    '  --config <文件>      指定配置文件路径',
    '  --add-root <目录>    启动时注册 Markdown 文件夹（可重复）',
    '  --examples           启动内置示例库（需包含 examples/ 目录）',
    '  -h, --help           显示此帮助信息'
  ].join('\n'));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const config = resolveRuntimeConfig({ appDir: base, argv: process.argv.slice(2), env: process.env });
    if (config.help) {
      printHelp();
      process.exit(0);
    }
    const examplesDir = path.join(base, 'examples');
    if (config.examples && !fsSync.existsSync(examplesDir)) {
      console.error('当前运行包未包含示例目录 examples/，请使用普通模式启动。');
      process.exitCode = 1;
    } else {
      let closing = false;
      let serverRef;
      let libraryRef;
      const gracefulShutdown = async () => {
        if (closing) return;
        closing = true;
        const forceTimer = setTimeout(() => {
          removeOwnRuntimeFile(config.runtimeFile).finally(() => process.exit(0));
        }, 4000);
        forceTimer.unref();
        await new Promise(resolve => {
          if (!serverRef) return resolve();
          serverRef.close(() => resolve());
          serverRef.closeIdleConnections?.();
        });
        await Promise.resolve(libraryRef?.writeQueue).catch(() => {});
        await removeOwnRuntimeFile(config.runtimeFile);
        clearTimeout(forceTimer);
        process.exit(0);
      };

      const { server, library, token } = await createReader({
        dataDir: config.dataDir,
        allowShutdown: true,
        onShutdown: gracefulShutdown,
        examples: config.examples
      });
      serverRef = server;
      libraryRef = library;

      if (config.examples) {
        await library.addRoot(examplesDir);
        if (!library.files.has(library.state.lastDocument)) {
          library.state.lastDocument = library.snapshot().files.find(item => item.relativePath === 'welcome.md')?.id;
        }
      }

      server.on('error', async error => {
        if (error.code === 'EADDRINUSE') {
          const health = await probeHealth(config.port);
          const address = `http://127.0.0.1:${config.port}`;
          if (health) {
            await registerRootsOnRunning(config.port, config.addRoots).catch(err => console.warn(`警告：${err.message}`));
            if (config.shouldOpen) openReaderUrl(address, config.openMode);
            console.log(`阅读器已在运行：${address}（已复用现有实例）`);
            return;
          }
          console.error(`端口 ${config.port} 已被其他程序占用。${config.examples ? '请先释放该端口或使用 --port 指定其他端口。' : '可通过 READER_PORT、--port 或外部配置文件指定其他端口。'}`);
          process.exitCode = 1;
          return;
        }
        console.error(error.message);
        process.exitCode = 1;
      });

      server.listen(config.port, '127.0.0.1', async () => {
        const port = server.address().port;
        const address = `http://127.0.0.1:${port}`;
        for (const dir of config.addRoots) {
          try { await library.addRoot(dir); }
          catch (err) { console.warn(`警告：未能添加目录 ${dir}：${err.message}`); }
        }
        await writeRuntimeFile(config.runtimeFile, {
          app: 'markdown-reader',
          version: pkgVersion,
          pid: process.pid,
          port,
          token,
          dataDir: config.dataDir,
          examples: config.examples,
          startedAt: new Date().toISOString()
        });
        process.once('SIGINT', gracefulShutdown);
        process.once('SIGTERM', gracefulShutdown);
        console.log(`本地 Markdown 阅读器：${address}`);
        console.log(`数据目录：${config.dataDir}`);
        if (config.configPath) console.log(`配置文件：${config.configPath}`);
        if (config.dataDirSource === 'legacy-local') {
          console.log('提示：当前沿用项目内旧版 .reader-data 目录；如需避免覆盖更新误删，可运行 npm run config:init 迁移到外部数据目录。');
        }
        console.log('关闭此窗口、按 Ctrl+C 或运行 stop 脚本可停止服务。');
        if (config.shouldOpen) openReaderUrl(address, config.openMode);
      });
    }
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
