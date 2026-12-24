import { canPickFolder, pickFolder, revealDocument } from './lib/desktop.js';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { Library, isInside } from './lib/library.js';

const base = path.dirname(fileURLToPath(import.meta.url));
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.avif': 'image/avif', '.ico': 'image/x-icon', '.bmp': 'image/bmp', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf' };
export async function createReader({ dataDir = path.join(base, '.reader-data') } = {}) {
  const library = await new Library(dataDir).init();
  let picking = false;
  const token = randomBytes(24).toString('hex');
  const send = (res, status, value) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(value)); };
  const file = async (res, filename) => {
    const bytes = await fs.readFile(filename);
    res.writeHead(200, { 'Content-Type': types[path.extname(filename)] || 'application/octet-stream' });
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
        if (url.pathname === '/api/system/pick-folder') {
          if (picking) throw new Error('已有文件夹选择窗口打开');
          picking = true;
          try { return send(res, 200, { path: await pickFolder() }); }
          finally { picking = false; }
        }
        if (url.pathname === '/api/system/reveal-document') await revealDocument(library, body.id);
        else if (url.pathname === '/api/roots') await library.addRoot(body.path);
        else if (url.pathname === '/api/roots/remove') await library.removeRoot(body.id);
        else if (url.pathname === '/api/hidden') return send(res, 200, { ok: true, hiddenFiles: await library.updateHidden(body.hidden, body.change) });
        else if (url.pathname === '/api/preferences') await library.preferences(body);
        else if (url.pathname === '/api/progress') await library.progress(body);
        else return send(res, 404, { error: '接口不存在' });
        return send(res, 200, { ok: true });
      }
      if (req.method !== 'GET') return send(res, 405, { error: '不支持该方法' });
      if (url.pathname === '/api/bootstrap') return send(res, 200, { token, canPickFolder, preferences: library.state.preferences, lastDocument: library.state.lastDocument, ...library.snapshot() });
      if (url.pathname === '/api/library') {
        if (url.searchParams.get('poll') === '1') {
          return send(res, 200, await library.poll(url.searchParams.get('doc'), url.searchParams.get('since')));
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
  return { server, library };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const examples = process.argv.includes('--examples');
    const dataDir = examples ? path.join(base, '.reader-examples') : process.env.READER_DATA_DIR || undefined;
    const { server, library } = await createReader({ dataDir });
    if (examples) {
      await library.addRoot(path.join(base, 'examples'));
      if (!library.files.has(library.state.lastDocument)) {
        library.state.lastDocument = library.snapshot().files.find(file => file.relativePath === 'welcome.md')?.id;
      }
    }
    const port = examples ? 4328 : Number(process.env.READER_PORT || 4318);
    server.on('error', error => { console.error(error.code === 'EADDRINUSE' ? `端口 ${port} 已被占用。若阅读器已经启动，请打开 http://127.0.0.1:${port}；${examples ? '否则请先释放该端口。' : '否则通过 READER_PORT 指定其他端口。'}` : error.message); process.exitCode = 1; });
    server.listen(port, '127.0.0.1', () => {
      const address = `http://127.0.0.1:${server.address().port}`;
      console.log(`本地 Markdown 阅读器：${address}\n关闭此窗口或按 Ctrl+C 停止服务。`);
      if (process.argv.includes('--open')) {
        if (process.platform === 'win32') spawn('rundll32.exe', ['url.dll,FileProtocolHandler', address], { windowsHide: true, stdio: 'ignore' }).on('error', () => {});
        else spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [address], { stdio: 'ignore' }).on('error', () => {});
      }
    });
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
