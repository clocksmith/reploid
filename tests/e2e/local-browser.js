import { expect } from '@playwright/test';
import { createServer } from 'node:http';
import { readServedHarnessFile } from '../helpers/served-browser-files.js';
import { readerLink, startInferenceBridge } from '../../examples/local-browser/server.js';

const start = 'https://docs.example.test/index';
const article = 'https://library.example.test/article';
const notice = 'https://docs.example.test/notice';
const pages = new Map([
  [start, '<title>Index</title><main>Welcome' +
    '<script>document.title = "This script ran"</script><img src="https://docs.example.test/leak"><iframe src="https://docs.example.test/frame"></iframe><base href="https://other.example.test/"><form action="/post"><button>Send</button></form>' +
    '<a href="' + article + '#first"><h2>Read article</h2>See more</a>' +
    '<a href="' + article + '">Duplicate</a><a href="#same">Same</a>' +
    '<a href="/notice">Local notice</a><a href="/hidden" hidden>Hidden</a>' +
    '<a href="https://localhost/">Localhost</a><a href="http://outside.example.test">HTTP</a>' +
    '<a href="https://user:pass@outside.example.test">Credentials</a><a href="https://127.0.0.1/">Private</a>' +
    '<a download href="/download">File</a><a href="mailto:test@example.test">Email</a></main>'],
  [article, '<title>Article</title><main>The park closes at dusk. &lt;b&gt;Inert text&lt;/b&gt;</main>'],
  [notice, '<title>Notice</title><main>Public notice</main>']
]);

const site = 'https://replo.id';

// Serve the checkout at the production origin inside this test context only.
// Public page fixtures explicitly allow this origin. Loopback is a real socket.
async function localSite(page, options = {}) {
  const visits = [], inference = [];
  await page.route(site + '/**', async route => {
    let path = new URL(route.request().url()).pathname;
    if (path === '/browse') path = '/browse.html';
    const body = await readServedHarnessFile('/self' + path);
    if (!body) return route.fulfill({ status: 404, body: '' });
    const types = { js: 'text/javascript', css: 'text/css', html: 'text/html', json: 'application/json' };
    return route.fulfill({ contentType: types[path.split('.').at(-1)], body });
  });
  await page.route('https://*.example.test/**', async route => {
    const req = route.request();
    const url = req.url();
    visits.push(url);
    expect(req.method()).toBe('GET');
    const headers = await req.allHeaders();
    expect(headers.origin).toBe(site);
    for (const name of ['authorization', 'cookie', 'referer']) expect(headers[name]).toBeUndefined();
    if (!pages.has(url)) return route.abort();
    return route.fulfill({ contentType: 'text/html', body: pages.get(url), headers: { 'Access-Control-Allow-Origin': site } });
  });
  page.on('request', req => {
    const url = new URL(req.url());
    if (url.hostname === '127.0.0.1') inference.push({ path: url.pathname, method: req.method(), body: req.postData() });
  });
  // Simulate the browser's per-origin local-network grant only in disposable
  // inference tests. Manual navigation receives no such permission.
  if (options.connected || options.llamaPort) {
    await page.context().grantPermissions(['local-network-access'], { origin: site });
  }
  const session = options.connected || options.llamaPort
    ? await startInferenceBridge({ start, ...options })
    : { url: readerLink({ start, ...options }), close: async () => {} };
  return { ...session, visits, inference };
}

export async function checkLocalPages({ page }) {
  const host = await localSite(page);
  try {
    const requests = new Set();
    let dialogs = 0;
    page.on('dialog', async dialog => { dialogs++; await dialog.dismiss(); });
    page.on('request', request => requests.add(new URL(request.url()).origin));
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto(host.url);
    await expect(page.locator('#host')).toHaveText('docs.example.test');
    await expect(page.locator('#scope')).toHaveText('Public web');
    expect(page.url()).toBe(site + '/browse');
    expect(host.visits).toEqual([]);
    await expect(page.locator('#ask')).toBeHidden();
    await page.getByRole('button', { name: 'Open page' }).click();
    await expect(page.locator('#title')).toHaveText('Index');
    await expect(page.locator('#links button')).toHaveCount(2);
    await expect(page.locator('#links .path')).toHaveText(['library.example.test/article', 'docs.example.test/notice']);
    await page.getByRole('button', { name: /Read article/ }).click();
    await expect(page.locator('#text')).toContainText('<b>Inert text</b>');
    await expect(page.locator('#host')).toHaveText('library.example.test');
    await expect(page.locator('#url')).toHaveValue(article);
    await expect(page.locator('#text b')).toHaveCount(0);
    await expect(page.locator('#links button')).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.getByRole('button', { name: 'Back' }).click();
    await expect(page.locator('#title')).toHaveText('Index');
    await expect(page.locator('#host')).toHaveText('docs.example.test');
    expect(dialogs).toBe(0);
    await expect(page.locator('#budget')).toHaveText('10 page loads left');
    expect(host.visits).toEqual([start, article]);
    expect([...requests]).toEqual([site, new URL(start).origin, new URL(article).origin]);
    expect(host.inference).toEqual([]);
    await expect(page).toHaveTitle('Web reader | Reploid');
    await expect(page.locator('#text')).not.toContainText('This script ran');
    await expect(page.locator('#view form, #view iframe, #view img')).toHaveCount(0);
  } finally {
    await host.close();
  }
}

export async function checkSingleSite({ page }) {
  const host = await localSite(page, { singleSite: true });
  try {
    await page.goto(host.url);
    await expect(page.locator('#scope')).toHaveText('Single site');
    await page.locator('#open').click();
    await expect(page.locator('#links button')).toHaveCount(1);
    await page.getByRole('button', { name: /Local notice/ }).click();
    await expect(page.locator('#url')).toHaveValue(notice);
    expect(host.visits).toEqual([start, notice]);
  } finally {
    await host.close();
  }
}

function controller(host) {
  const headers = {
    'Content-Type': 'application/json', 'X-Reploid-External-Brain': '1', Authorization: 'Bearer ' + host.controllerKey
  };
  const root = host.origin + '/api/external-brain/requests';
  const pending = async () => (await (await fetch(root, { headers })).json()).pending;
  return {
    pending,
    async next() {
      await expect.poll(async () => (await pending()).length).toBe(1);
      return (await pending())[0];
    },
    async answer({ requestId, sessionId }, content, toolCalls) {
      const response = await fetch(root + '/' + requestId + '/respond', { method: 'POST', headers,
        body: JSON.stringify({ schema: 'reploid.external-brain.response/v1', requestId, sessionId, content, toolCalls }) });
      expect(response.ok).toBe(true);
    }
  };
}

export async function checkLocalAgent({ page }) {
  const host = await localSite(page, { connected: true });
  const agent = controller(host);
  try {
    await page.goto(host.url);
    await page.locator('#question').fill('When does the park close?');
    await page.locator('#submit').click();
    const first = await agent.next();
    expect(first.tools.map(tool => tool.function.name)).toEqual(['Browse']);
    expect(JSON.stringify(first)).not.toContain(new URL(host.url).hash.slice(1));
    const result = JSON.parse(first.messages.at(-1).content);
    expect(result.url).toBeUndefined();
    expect(result.title).toBe('Index');
    const [link] = result.links;
    expect(link.host).toBe('library.example.test');
    await agent.answer(first, '', [{ name: 'Browse', args: { link: link.id } }]);
    const second = await agent.next();
    expect(second.sessionId).toBe(first.sessionId);
    expect(second.requestId).not.toBe(first.requestId);
    expect(JSON.parse(second.messages.at(-1).content).title).toBe('Article');
    expect(JSON.stringify(second)).not.toContain(article);
    await agent.answer(second, 'At dusk. <strong>Source</strong>');
    await expect(page.locator('#answer')).toHaveText('At dusk. <strong>Source</strong>');
    await expect(page.locator('#answer strong')).toHaveCount(0);
    await expect(page.locator('#trail li')).toHaveText([start, article]);

    await page.locator('#back').click();
    await expect(page.locator('#title')).toHaveText('Index');
    await page.locator('#submit').click();
    const third = await agent.next();
    expect(third.sessionId).not.toBe(first.sessionId);
    await agent.answer(third, '', [{ name: 'Browse', args: { link: article } }]);
    await expect(page.locator('#status.error')).toBeVisible();
    expect(host.visits).toEqual([start, article]);

    await page.locator('#submit').click();
    await agent.next();
    await page.locator('#stop').click();
    await expect(page.getByRole('status')).toHaveText('Stopped.');
    await expect.poll(agent.pending).toEqual([]);
    await expect(page.locator('#submit')).toBeEnabled();
    expect(host.visits).toEqual([start, article]);
  } finally {
    await host.close();
  }
}

export async function checkLocalModel({ page }) {
  const calls = [];
  const model = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const payload = JSON.parse(body);
    const actions = payload.response_format.schema.properties.action.enum;
    const options = JSON.parse(payload.messages[1].content).options;
    calls.push({ url: req.url, authorization: req.headers.authorization, actions, options });
    const content = JSON.stringify({ action: actions[0], answer: 'Invented by the model' });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content } }] }));
  });
  await new Promise((resolve, reject) => {
    model.once('error', reject);
    model.listen(0, '127.0.0.1', resolve);
  });
  const host = await localSite(page, { llamaPort: model.address().port, llamaKey: 'local-test-model' });
  try {
    await page.goto(site + '/browse');
    await expect(page.locator('#provider')).toContainText('No model is connected');
    await page.goto(host.url);
    await expect(page.locator('#question')).toBeVisible();
    expect(page.url()).toBe(site + '/browse');
    expect(host.inference).toHaveLength(0);
    await page.locator('#question').fill('Follow Read article. When does the park close?');
    await page.locator('#question').press('Enter');
    await expect(page.locator('#answer')).toHaveText('The park closes at dusk. <b>Inert text</b>');
    await expect(page.locator('#author')).toHaveText('Passage from this page');
    await page.getByRole('button', { name: 'Show in source' }).click();
    await expect(page.locator('#text mark')).toBeFocused();
    await expect(page.locator('#text mark')).toHaveText(await page.locator('#answer').textContent());
    await expect(page.locator('#text b')).toHaveCount(0);
    await expect(page.locator('#trail li')).toHaveText([start, article]);
    expect(host.inference.map(entry => entry.path)).toEqual(['/v1/decision', '/v1/decision']);
    for (const entry of host.inference) {
      expect(entry.method).toBe('POST');
      expect(entry.body).not.toContain(start);
      expect(entry.body).not.toContain(article);
      expect(entry.body).not.toContain('local-test-model');
    }
    expect(calls.map(call => call.actions[0])).toEqual([expect.stringMatching(/^Open /), expect.stringMatching(/^Quote /)]);
    expect(calls[0].options[0].host).toBe('library.example.test');
    for (const call of calls) {
      expect(call.url).toBe('/v1/chat/completions');
      expect(call.authorization).toBe('Bearer local-test-model');
    }
    expect(host.visits).toEqual([start, article]);
  } finally {
    await host.close();
    await new Promise(resolve => model.close(resolve));
  }
}

export async function checkBlockedPages({ page }) {
  const host = await localSite(page);
  const failed = 'https://docs.example.test/blocked';
  const redirect = 'https://docs.example.test/redirect';
  const slow = 'https://docs.example.test/slow';
  await page.route(failed, route => route.fulfill({ contentType: 'text/html',
    headers: { 'Access-Control-Allow-Origin': 'https://other.example.test' }, body: '<title>Denied</title>' }));
  await page.route(redirect, route => route.fulfill({ status: 302,
    headers: { Location: article, 'Access-Control-Allow-Origin': site } }));
  await page.goto(host.url);
  for (const address of [failed, redirect]) {
    await page.locator('#url').fill(address);
    await page.locator('#open').click();
    await expect(page.getByRole('status')).toContainText('could not read');
    await expect(page.locator('#original')).toHaveAttribute('href', address);
    await expect(page.locator('#view')).toBeHidden();
  }
  let finish;
  const wait = new Promise(resolve => { finish = resolve; });
  await page.route(slow, async route => {
    await wait;
    await route.fulfill({ body: 'Late response', headers: { 'Access-Control-Allow-Origin': site } });
  });
  const pending = page.waitForRequest(slow);
  await page.locator('#url').fill(slow);
  await page.locator('#open').click();
  await pending;
  await page.locator('#stop').click();
  await expect(page.getByRole('status')).toHaveText('Stopped.');
  finish();
  await expect(page.locator('#view')).toBeHidden();
  expect(host.inference).toEqual([]);
  expect(host.visits).toEqual([]);
  await page.locator('#url').fill(notice);
  await page.locator('#open').click();
  await expect(page.locator('#title')).toHaveText('Notice');
  expect(host.visits).toEqual([notice]);
}

export async function checkAbsentModel({ page }) {
  const host = await localSite(page, { connected: true });
  await page.goto(host.url);
  await host.close();
  await page.locator('#question').fill('Where is the notice?');
  await page.locator('#submit').click();
  await expect(page.getByRole('status')).toContainText('Cannot reach local inference');
  await expect(page.locator('#answer')).toBeEmpty();
  await expect(page.locator('#title')).toHaveText('Index');
  await page.getByRole('button', { name: /Local notice/ }).click();
  await expect(page.locator('#title')).toHaveText('Notice');
  expect(host.visits).toEqual([start, notice]);
  expect(host.inference.map(request => request.path)).toEqual(['/v1/decision']);
}

export async function checkHostedRoute({ page, baseURL }) {
  await page.goto(new URL('/browse', baseURL).href);
  await expect(page.getByRole('heading', { name: 'Read in this tab' })).toBeVisible();
  await expect(page.locator('#provider')).toContainText('No model is connected');
  await expect(page.locator('#url')).toHaveValue('https://spec.whatwg.org/');
  await expect(page.locator('#ask')).toBeHidden();
}
