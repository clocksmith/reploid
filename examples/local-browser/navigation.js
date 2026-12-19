import { isIP } from 'node:net';
import { createPageFetcher } from '../../server/search/page-fetch.js';

// Only the operator supplies a URL. The model may pick a link on the current
// document. Neither model text nor a client-supplied address reaches fetchPage.
function eligible(url) {
  return url.protocol === 'https:' && !url.username && !url.password && !url.port &&
    !isIP(url.hostname.replace(/^\[|\]$/g, '')) && url.hostname.includes('.') &&
    !/(?:^|\.)(?:localhost|local|internal|home|lan)\.?$/i.test(url.hostname) && url.href.length <= 2048;
}

export function publicUrl(value) {
  const url = new URL(value);
  if (!eligible(url)) {
    throw new Error('Choose a public HTTPS page without credentials or a custom port.');
  }
  url.hash = '';
  return url;
}

// Render only the bytes returned by Reploid's DNS- and redirect-checked reader.
// Chromium is offline in a fresh, script-free context. Never use a user profile.
export async function renderPage(browser, source, signal, singleSite = false) {
  const context = await browser.newContext({
    offline: true, javaScriptEnabled: false, serviceWorkers: 'block', acceptDownloads: false
  });
  const cancel = () => { void context.close().catch(() => { /* The finally block also awaits close. */ }); };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    signal.throwIfAborted();
    const page = await context.newPage();
    let delivered = false;
    await context.route('**/*', route => {
      const request = route.request();
      if (delivered || !request.isNavigationRequest() || request.url() !== source.url ||
          request.frame() !== page.mainFrame()) return route.abort();
      delivered = true;
      return route.fulfill({
        body: source.body, contentType: source.contentType,
        headers: { 'Content-Security-Policy': "default-src 'none'; base-uri 'none'; form-action 'none'; sandbox" }
      });
    });
    await page.goto(source.url, { waitUntil: 'domcontentloaded', timeout: 8000 });
    if (!delivered || page.url() !== source.url) throw new Error('Unexpected document.');
    const result = await page.evaluate(restricted => {
      const { document, location } = globalThis;
      const main = document.querySelector('main,article,[role="main"]') || document.body;
      const clean = text => (text || '').replace(/\s+/g, ' ').trim();
      const links = [];
      const seen = new Set();
      function linkLabel(a) {
        const heading = a.querySelector('h1,h2,h3,h4,h5,h6');
        return clean(heading?.innerText || a.innerText || a.getAttribute('aria-label') || a.querySelector('img')?.alt);
      }
      function addLink(a) {
        if (a.hasAttribute('download') || a.closest('[hidden],[aria-hidden="true"]')) return;
        const label = linkLabel(a);
        if (!label || !URL.canParse(a.getAttribute('href'), document.URL)) return;
        const target = new URL(a.getAttribute('href'), document.URL);
        target.hash = '';
        if (restricted && target.origin !== location.origin) return;
        if (target.protocol !== 'https:' || target.port || target.href === document.URL || target.username ||
            target.password || target.href.length > 2048 || seen.has(target.href)) return;
        seen.add(target.href);
        links.push({ label: label.slice(0, 110), url: target.href });
      }
      for (const root of new Set([main, document.body])) {
        for (const a of root.querySelectorAll('a[href]')) {
          if (links.length >= 40) break;
          addLink(a);
        }
      }
      const text = main.innerText.trim();
      return { title: clean(document.title || document.querySelector('h1')?.textContent).slice(0, 180),
        text: text.slice(0, 6000), truncated: text.length > 6000, links };
    }, singleSite);
    signal.throwIfAborted();
    return result;
  } finally {
    signal.removeEventListener('abort', cancel);
    await context.close();
  }
}

export function createNavigation({ start, render, fetchPage, singleSite = false, maxPages = 12 }) {
  const entry = publicUrl(start);
  const allowedOrigins = singleSite ? [entry.origin] : null;
  const read = fetchPage ?? createPageFetcher({ acceptTarget: href => eligible(new URL(href)) }).fetchPage;
  function allowed(href) {
    if (!URL.canParse(href)) return false;
    const url = new URL(href);
    return eligible(url) && (!singleSite || url.origin === entry.origin);
  }
  const history = [];
  let revision = 0;
  let remaining = maxPages;
  let busy = false;

  function view() {
    const current = history.at(-1);
    if (!current) return null;
    return { ...current, revision, remaining, back: history.length > 1,
      links: current.links.map((link, index) => ({ ...link, id: revision + '.' + (index + 1) })) };
  }

  async function navigate(action, signal) {
    signal.throwIfAborted();
    if (busy) throw new Error('A page is already loading.');
    const current = view();
    if (action === 'read' && current) return current;
    if (action === 'back' && current?.back) {
      history.pop();
      revision++;
      return view();
    }
    const url = !current && action === 'read' ? entry.href : current?.links.find(link => link.id === action)?.url;
    if (!allowed(url)) throw new Error('Choose a link from the current page.');
    if (!remaining) throw new Error('Page budget reached. Start a new session to continue.');
    remaining--;
    busy = true;
    try {
      const document = await read(url, { allowedOrigins, signal });
      signal.throwIfAborted();
      const final = publicUrl(document.url);
      if (singleSite && final.origin !== entry.origin) throw new Error('Page outside the starting site.');
      const data = await render({ ...document, url: final.href }, signal);
      signal.throwIfAborted();
      history.push({ ...data, url: final.href, links: data.links.filter(link => allowed(link.url)) });
      revision++;
      return view();
    } finally {
      busy = false;
    }
  }
  return { navigate, view, get remaining() { return remaining; } };
}
