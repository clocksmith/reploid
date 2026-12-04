import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { test, expect } from "@playwright/test";

export function register() {
  test.describe("product-fresh-reload", () => {


test('a returning browser leaves an old root worker and loads the new product bytes without clearing data', async ({ page }) => {
  const shell = await readFile(new URL('../../../apps/poolday/index.html', import.meta.url), 'utf8');
  const versionedPath = shell.match(/const productBundle = '([^']+)'/)[1];
  const hits = [];
  let updated = false;
  const server = createServer((request, response) => {
    const url = new URL(request.url, 'http://localhost');
    if (url.pathname === '/legacy-sw.js') {
      response.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store' });
      response.end(`self.addEventListener('install', () => self.skipWaiting());
        self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
        self.addEventListener('fetch', event => {
          if (new URL(event.request.url).pathname !== '/ui/react/app.js') return;
          event.respondWith(new Response("export function initPoolHome(root) { root.textContent = 'stale worker'; }",
            { headers: {'Content-Type': 'text/javascript'} }));
        });`);
      return;
    }
    if (url.pathname === '/') {
      response.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
      response.end(updated ? shell : '<script type="module" src="/ui/react/app.js"></script><main>old shell</main>');
      return;
    }
    if (url.pathname === '/ui/react/app.js') {
      hits.push(url.pathname + url.search);
      response.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'public, max-age=31536000' });
      response.end(url.search ? "export function initPoolHome(root) { root.textContent = 'fresh app'; }" : 'export {};');
      return;
    }
    response.writeHead(404).end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    await page.goto(`http://127.0.0.1:${server.address().port}/?view=computers`);
    await expect(page.getByText('old shell')).toBeVisible();
    await page.evaluate(async () => {
      localStorage.setItem('retained-draft', 'Keep this draft');
      localStorage.setItem('retained-preference', 'private');
      await navigator.serviceWorker.register('/legacy-sw.js', { scope: '/' });
      await navigator.serviceWorker.ready;
    });
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    updated = true;
    await page.reload();
    await expect(page.getByText('fresh app')).toBeVisible();
    await expect(page).toHaveURL(/\/\?view=computers$/);
    expect(hits).toEqual(['/ui/react/app.js', versionedPath]);
    expect(await page.evaluate(async () => ({
      draft: localStorage.getItem('retained-draft'), preference: localStorage.getItem('retained-preference'),
      registrations: (await navigator.serviceWorker.getRegistrations()).length
    }))).toEqual({ draft: 'Keep this draft', preference: 'private', registrations: 0 });
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});

  });
}
