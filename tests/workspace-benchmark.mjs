// Isolated reader benchmark. Run separately from other test suites.
import { createReader } from '../server.js';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const { chromium } = createRequire(import.meta.url)(process.env.READER_PLAYWRIGHT || 'playwright-core');
const tmp = await mkdtemp(path.join(tmpdir(), 'reader-bench-'));
const notes = path.join(tmp, 'notes');
const { server, library } = await createReader({ dataDir: path.join(tmp, 'state') });
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.READER_CHROMIUM });
  await mkdir(notes);
  for (let i = 0; i < 1000; i += 25) {
    await Promise.all(Array.from({ length: 25 }, (_, j) => writeFile(
      path.join(notes, '线程池' + (i + j) + '.md'),
      '# Note ' + (i + j) + '\n\n' + '## Queue\n\nCoffee order\n\n'.repeat(12)
    )));
  }
  await library.addRoot(notes);
  const median = values => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
  const scans = [], searches = [], switches = [];
  for (let i = 0; i < 5; i++) {
    const t = performance.now();
    await library.scan();
    scans.push(performance.now() - t);
  }
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const page = await browser.newPage();
  await page.goto('http://127.0.0.1:' + server.address().port + '/?doc=' + library.snapshot().files[0].id);
  await page.waitForSelector('#article h1');
  for (let i = 1; i <= 7; i++) {
    await page.click('#commands');
    searches.push(await page.evaluate(i => {
      const t = performance.now();
      const input = document.querySelector('#command-query');
      input.value = 'xcc' + i;
      input.dispatchEvent(new Event('input'));
      void document.querySelector('#command-list').offsetHeight;
      return performance.now() - t;
    }, i));
    await page.fill('#command-query', '线程池' + i + '.md');
    const t = performance.now();
    await page.keyboard.press('Enter');
    await page.waitForFunction(i => document.querySelector('#article h1')?.textContent === 'Note ' + i, i);
    switches.push(performance.now() - t);
  }
  const session = await page.context().newCDPSession(page);
  console.log({
    scanMs: median(scans), searchMs: median(searches), switchMs: median(switches),
    heapMiB: (await session.send('Runtime.getHeapUsage')).usedSize / 1048576,
    peakNodeRssMiB: process.resourceUsage().maxRSS / 1024
  });
} finally {
  await browser?.close();
  server.close();
  await rm(tmp, { recursive: true, force: true });
}
