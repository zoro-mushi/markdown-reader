// Isolated synthetic workload. No production state or user documents are read.
import { mkdtemp, mkdir, writeFile, appendFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createReader } from '../server.js';
import { createRequire } from 'node:module';

const tmp = await mkdtemp(path.join(tmpdir(), 'reader-bench-'));
const { server, library } = await createReader({ dataDir: tmp });
let browser;
try {
  const dir = path.join(tmp, 'library');
  await mkdir(dir);
  for (let i = 0; i < 300; i++) await writeFile(path.join(dir, i + '.md'), '# Doc ' + i);
  await library.addRoot(dir);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { id, path: filename } = library.snapshot().files[0];
  const base = 'http://127.0.0.1:' + server.address().port;
  let version = '';
  async function poll() {
    const result = await fetch(base + '/api/library?poll=1&doc=' + id + '&since=' + version);
    const text = await result.text();
    const data = JSON.parse(text);
    version = data.version || '';
    return { bytes: Buffer.byteLength(text), revision: data.files?.find(file => file.id === id)?.revision };
  }
  const first = await poll();
  const start = performance.now(), usage = process.cpuUsage();
  let bytes = 0;
  for (let i = 0; i < 5; i++) bytes += (await poll()).bytes;
  const cpu = process.cpuUsage(usage);
  console.log('5 idle polls', { elapsedMs: Math.round(performance.now() - start), cpuMs: (cpu.user + cpu.system) / 1000, bytes });
  await appendFile(filename, ' changed');
  const changed = performance.now();
  const result = await poll();
  if (!result.revision || result.revision === first.revision) throw new Error('Missed document change');
  console.log('Change detection at next poll (ms)', Math.round(performance.now() - changed));
  if (process.env.READER_PLAYWRIGHT) {
    const { chromium } = createRequire(import.meta.url)(process.env.READER_PLAYWRIGHT);
    browser = await chromium.launch({ executablePath: process.env.READER_CHROMIUM });
    const page = await browser.newPage();
    await page.goto(base);
    const elapsed = await page.evaluate(async () => {
      const { readingPosition } = await import('/reading-position.js');
      const article = document.createElement('article'), pane = document.createElement('div');
      pane.style.cssText = 'height:500px;overflow:auto;width:500px';
      pane.append(article);
      document.body.replaceChildren(pane);
      for (let i = 0; i < 5000; i++) {
        const p = document.createElement('p');
        p.dataset.block = i;
        p.textContent = 'Paragraph ' + i;
        article.append(p);
      }
      const { capturePosition } = readingPosition(article, pane, { current: { id: 'demo' } });
      pane.scrollTop = pane.scrollHeight;
      capturePosition();
      const start = performance.now();
      for (let i = 0; i < 40; i++) {
        pane.scrollTop -= 80;
        if (!capturePosition().quote) throw new Error('Position not found');
      }
      return Math.round(performance.now() - start);
    });
    console.log('40 position captures across 5000 paragraphs (ms)', elapsed);
  }
} finally {
  await browser?.close();
  server.close();
  await rm(tmp, { recursive: true, force: true });
}
