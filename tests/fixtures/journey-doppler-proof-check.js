// Physical GPU access is disabled. The positive and negative controls use the same origin files.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { observeBrowserDoppler } from './observe-browser-doppler.js';

const version = '0.2.0', prefix = `/vendor/doppler/${version}/`;
const digest = value => createHash('sha256').update(value).digest('hex');
const entry = 'export const value = 42;\n', worker = 'postMessage(42);\n', appEntry = 'export const app = 1;\n';
const files = new Map([['src/index.js', digest(entry)], ['src/worker.js', digest(worker)], ['src/tag.wgsl', digest('let a = 1;\n')]]);
const server = createServer((request, response) => {
  const { pathname } = new URL(request.url, 'http://localhost');
  if (pathname === '/sw.js') {
    response.setHeader('Content-Type', 'text/javascript');
    response.end(`self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
      self.addEventListener('fetch', e => e.respondWith(caches.match(e.request).then(hit => hit ?? fetch(e.request))));`);
  } else if (pathname === prefix + 'src/index.js') {
    response.setHeader('Content-Type', 'text/javascript'); response.end(entry);
  } else if (pathname === prefix + 'src/worker.js') {
    response.setHeader('Content-Type', 'text/javascript'); response.end(worker);
  } else if (pathname === '/ui/react/app.js') {
    response.setHeader('Content-Type', 'text/javascript'); response.end(appEntry);
  } else if (pathname === prefix + 'src/tag.wgsl') {
    response.setHeader('Content-Type', 'text/plain'); response.end('let a = 1;\n');
  } else {
    response.setHeader('Content-Type', 'text/html'); response.end('<!DOCTYPE html><title>Verifier check</title>');
  }
});
try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  for (const stale of [null, 'page', 'worker']) {
    const profile = await mkdtemp(join(tmpdir(), 'reploid-doppler-chrome-'));
    const child = spawn(process.env.REPLOID_TEST_CHROME || chromium.executablePath(), [
      '--headless', '--disable-gpu', '--disable-extensions', '--no-first-run', '--disable-background-networking',
      `--user-data-dir=${profile}`, '--remote-debugging-port=0', 'about:blank',
    ], { stdio: 'ignore' });
    const exited = once(child, 'exit');
    const watchdog = setTimeout(() => child.kill(), 20000);
    let observer, browser;
    try {
      let address;
      for (let attempt = 0; attempt < 100 && !address && child.exitCode === null; attempt++) {
        address = await readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(() => null);
        if (!address) await delay(50);
      }
      assert.ok(address, 'Chrome did not expose its dedicated DevTools endpoint');
      const [port, resource] = address.trim().split('\n');
      observer = await observeBrowserDoppler({ endpoint: `ws://127.0.0.1:${port}${resource}`, origin, version, files,
        appEntry: { path: 'ui/react/app.js', sha256: digest(appEntry) } });
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
      const [page] = browser.contexts()[0].pages();
      await page.goto(origin);
      await page.evaluate(async ({ prefixPath, entryText, workerText }) => {
        await navigator.serviceWorker.register('/sw.js');
        await navigator.serviceWorker.ready;
        if (!navigator.serviceWorker.controller) {
          await new Promise(resolve => navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true }));
        }
        const cache = await caches.open('doppler-proof');
        await cache.put(prefixPath + 'src/index.js', new Response(entryText, { headers: { 'content-type': 'text/javascript' } }));
        await cache.put(prefixPath + 'src/worker.js', new Response(workerText, { headers: { 'content-type': 'text/javascript' } }));
        localStorage.setItem('proof-slot', JSON.stringify({ peerId: 'enrolled-provider' }));
        sessionStorage.setItem('REPLOID_CONTRIBUTOR_SLOT_V1', '0');
        void navigator.locks.request('reploid:work-contributor:identity:v1:0', () => new Promise(() => {}));
        await import('/ui/react/app.js');
      }, { prefixPath: prefix, entryText: stale === 'page' ? 'export const value = 17;\n' : entry,
        workerText: stale === 'worker' ? 'postMessage(17);\n' : worker });
      const value = await page.evaluate(async prefixPath => {
        const mod = await import(prefixPath + 'src/index.js');
        const worker = new Worker(prefixPath + 'src/worker.js', { type: 'module' });
        const workerValue = await new Promise((resolve, reject) => {
          worker.addEventListener('message', e => resolve(e.data), { once: true });
          worker.addEventListener('error', reject, { once: true });
        });
        await fetch(prefixPath + 'src/tag.wgsl').then(response => response.text());
        return [mod.value, workerValue];
      }, prefix);
      assert.deepEqual(value, [stale === 'page' ? 17 : 42, stale === 'worker' ? 17 : 42]);
      const result = await observer.snapshot();
      assert.ok(result.loaded.some(row => row.path === 'src/worker.js' && row.targetType === 'worker' && row.evidence === 'parsed-source'),
        JSON.stringify(result));
      assert.ok(result.loaded.some(row => row.path === 'src/tag.wgsl' && row.evidence === 'resource-body'), JSON.stringify(result));
      const responder = await observer.readResponder('enrolled-provider', ['proof-slot']);
      assert.ok(result.loaded.some(row => row.targetId === responder && row.evidence === 'reploid-entry'));
      await assert.rejects(observer.readResponder('another-provider', ['proof-slot']), /enrolled provider/);
      const expectedFailures = { page: 'src/index.js (page, parsed-source)', worker: 'src/worker.js (worker, parsed-source)' };
      assert.deepEqual(result.problems, stale ? ['Doppler bytes differ from the archive: ' + expectedFailures[stale]] : []);
    } finally {
      clearTimeout(watchdog);
      observer?.close();
      await browser?.close();
      child.kill();
      await exited;
      await rm(profile, { recursive: true, force: true });
    }
  }
  console.log('Observed service-worker-cached module, module worker, and WGSL. Rejected stale cached tab and worker bytes and an unbound provider.');
} finally {
  server.closeAllConnections();
  server.close();
}
