import { expect } from '@playwright/test';
import { createServer } from 'node:http';
import { startBrowserHost } from '../../examples/local-browser/server.js';

const start = 'https://docs.example.test/index';
const article = 'https://library.example.test/article';
const notice = 'https://docs.example.test/notice';
const pages = new Map([
  [start, '<title>Index</title><main>Welcome' +
    '<script>document.title = "This script ran"</script>' +
    '<a href="' + article + '#first"><h2>Read article</h2>See more</a>' +
    '<a href="' + article + '">Duplicate</a><a href="#same">Same</a>' +
    '<a href="/notice">Local notice</a><a href="/hidden" hidden>Hidden</a>' +
    '<a href="https://localhost/">Localhost</a><a href="http://outside.example.test">HTTP</a>' +
    '<a href="https://user:pass@outside.example.test">Credentials</a><a href="https://127.0.0.1/">Private</a>' +
    '<a download href="/download">File</a><a href="mailto:test@example.test">Email</a></main>'],
  [article, '<title>Article</title><main>The park closes at dusk. &lt;b&gt;Inert text&lt;/b&gt;</main>'],
  [notice, '<title>Notice</title><main>Public notice</main>']
]);

async function localSite(options = {}) {
  const visits = [];
  const host = await startBrowserHost({ start, ...options, fetchPage: async (url, { allowedOrigins }) => {
    visits.push(url);
    expect(allowedOrigins).toEqual(options.singleSite ? [new URL(start).origin] : null);
    if (!pages.has(url)) throw new Error('Unexpected page request');
    return { url, contentType: 'text/html; charset=utf-8', body: Buffer.from(pages.get(url)) };
  } });
  return { ...host, visits };
}

export async function checkLocalPages({ page }) {
  const host = await localSite();
  try {
    const requests = new Set();
    let dialogs = 0;
    page.on('dialog', async dialog => { dialogs++; await dialog.dismiss(); });
    page.on('request', request => requests.add(new URL(request.url()).origin));
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto(host.url);
    await expect(page.locator('#host')).toHaveText('docs.example.test');
    await expect(page.locator('#scope')).toHaveText('Public web');
    expect(page.url()).toBe(host.origin + '/');
    expect(host.visits).toEqual([]);
    await expect(page.locator('#ask')).toBeHidden();
    await page.getByRole('button', { name: 'Open page' }).click();
    await expect(page.locator('#title')).toHaveText('Index');
    await expect(page.locator('#links button')).toHaveCount(2);
    await expect(page.locator('#links .path')).toHaveText(['library.example.test/article', 'docs.example.test/notice']);
    await page.getByRole('button', { name: /Read article/ }).click();
    await expect(page.locator('#text')).toContainText('<b>Inert text</b>');
    await expect(page.locator('#host')).toHaveText('library.example.test');
    await expect(page.locator('#url')).toHaveText(article);
    await expect(page.locator('#text b')).toHaveCount(0);
    await expect(page.locator('#links button')).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.getByRole('button', { name: 'Back' }).click();
    await expect(page.locator('#title')).toHaveText('Index');
    await expect(page.locator('#host')).toHaveText('docs.example.test');
    expect(dialogs).toBe(0);
    await expect(page.locator('#budget')).toHaveText('10 page loads left');
    expect(host.visits).toEqual([start, article]);
    expect([...requests]).toEqual([host.origin]);
  } finally {
    await host.close();
  }
}

export async function checkSingleSite({ page }) {
  const host = await localSite({ singleSite: true });
  try {
    await page.goto(host.url);
    await expect(page.locator('#scope')).toHaveText('Single site');
    await page.locator('#open').click();
    await expect(page.locator('#links button')).toHaveCount(1);
    await page.getByRole('button', { name: /Local notice/ }).click();
    await expect(page.locator('#url')).toHaveText(notice);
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
  const host = await localSite({ connected: true });
  const agent = controller(host);
  try {
    await page.goto(host.url);
    await page.locator('#question').fill('When does the park close?');
    await page.locator('#submit').click();
    const first = await agent.next();
    expect(first.tools.map(tool => tool.function.name)).toEqual(['Browse']);
    expect(JSON.stringify(first)).not.toContain(new URL(host.url).hash.slice(1));
    const result = JSON.parse(first.messages.at(-1).content);
    expect(result.url).toBe(start);
    const [link] = result.links;
    expect(link.host).toBe('library.example.test');
    await agent.answer(first, '', [{ name: 'Browse', args: { link: link.id } }]);
    const second = await agent.next();
    expect(second.sessionId).toBe(first.sessionId);
    expect(second.requestId).not.toBe(first.requestId);
    expect(JSON.parse(second.messages.at(-1).content).url).toBe(article);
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
  const host = await localSite({ llamaPort: model.address().port, llamaKey: 'local-test-model' });
  try {
    await page.goto(host.url);
    await page.locator('#question').fill('Follow Read article. When does the park close?');
    await page.locator('#question').press('Enter');
    await expect(page.locator('#answer')).toHaveText('The park closes at dusk. <b>Inert text</b>');
    await expect(page.locator('#author')).toHaveText('Passage from this page');
    await page.getByRole('button', { name: 'Show in source' }).click();
    await expect(page.locator('#text mark')).toBeFocused();
    await expect(page.locator('#text mark')).toHaveText(await page.locator('#answer').textContent());
    await expect(page.locator('#text b')).toHaveCount(0);
    await expect(page.locator('#trail li')).toHaveText([start, article]);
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
