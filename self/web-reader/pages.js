// The destination gets a normal credentialless browser request. Never relay
// page traffic, attach an inference token, or execute a fetched document.
const MAX_BYTES = 2_000_000;
const MAX_TEXT = 6000;
const UNSUPPORTED = 'Use a public HTTPS address without credentials, an IP literal or a custom port.';
const UNREADABLE = 'This tab could not read the page. The site may block cross-origin reads, redirect or be offline.';

export function publicUrl(input) {
  if (!URL.canParse(input)) throw new Error(UNSUPPORTED);
  const url = new URL(input);
  const host = url.hostname.replace(/\.$/, '');
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.href.length > 2048 ||
      !host.includes('.') || host.startsWith('[') || /^[\d.]+$/.test(host) ||
      /(?:^|\.)(?:localhost|local|internal|home|lan|home\.arpa)$/i.test(host)) throw new Error(UNSUPPORTED);
  url.hash = '';
  return url;
}

async function readBytes(response) {
  const type = (response.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
  if (!response.ok || !['text/html', 'application/xhtml+xml', 'text/plain'].includes(type)) {
    await response.body?.cancel();
    if (!response.ok) throw new Error('The site returned HTTP ' + response.status + '.');
    throw new Error('Choose an HTML or plain text page.');
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error('This page is empty.');
  const decoder = new TextDecoder();
  let bytes = 0, body = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > MAX_BYTES) {
      await reader.cancel();
      throw new Error('This page exceeds the 2 MB reader limit.');
    }
    body += decoder.decode(value, { stream: true });
  }
  return { body: body + decoder.decode(), plain: type === 'text/plain' };
}

export async function fetchPage(address, { signal }) {
  const url = publicUrl(address).href;
  const lifetime = AbortSignal.any([signal, AbortSignal.timeout(12000)]);
  try {
    // A browser cannot validate intermediate locations in a redirect chain.
    const response = await fetch(url, {
      method: 'GET', mode: 'cors', credentials: 'omit', redirect: 'error', cache: 'no-store',
      referrerPolicy: 'no-referrer', targetAddressSpace: 'public', signal: lifetime
    });
    const data = await readBytes(response);
    lifetime.throwIfAborted();
    return { ...data, url };
  } catch (error) {
    signal.throwIfAborted();
    if (lifetime.aborted) throw new Error('The page took longer than 12 seconds to load.');
    if (error instanceof TypeError) throw new Error(UNREADABLE);
    throw error;
  }
}

const clean = value => (value || '').replace(/\s+/g, ' ').trim();

function linkFrom(anchor, address) {
  if (anchor.hasAttribute('download')) return null;
  const href = anchor.getAttribute('href');
  if (!href || !URL.canParse(href, address)) return null;
  const heading = anchor.querySelector('h1,h2,h3,h4,h5,h6');
  const label = clean(heading?.textContent || anchor.textContent) ||
    clean(anchor.getAttribute('aria-label') || anchor.querySelector('img')?.alt);
  if (!label) return null;
  try {
    return { label: label.slice(0, 110), url: publicUrl(new URL(href, address)).href };
  } catch {
    return null; // Non-public links have no action in the reader.
  }
}

function linksFor(roots, url, singleSite) {
  const links = [];
  const seen = new Set([url]);
  const origin = new URL(url).origin;
  for (const root of new Set(roots)) {
    for (const anchor of root.querySelectorAll('a[href]')) {
      const link = linkFrom(anchor, url);
      if (!link || seen.has(link.url) || (singleSite && new URL(link.url).origin !== origin)) continue;
      seen.add(link.url);
      links.push(link);
      if (links.length === 40) return links;
    }
  }
  return links;
}

function plainText(root) {
  // Line wraps in HTML source are often in the middle of a sentence. Keep
  // paragraph and list boundaries separate from that formatting whitespace.
  for (const node of root.querySelectorAll('br,p,li,div,section,article,tr,dl,dt,dd,h1,h2,h3,h4,h5,h6,blockquote,pre')) {
    node.before('\n\n');
    node.after('\n\n');
  }
  return root.textContent.split(/\n{2,}/).map(clean).filter(Boolean).join('\n');
}

export function extractPage({ body, plain, url }, singleSite = false) {
  if (plain) return { title: new URL(url).hostname, text: body.slice(0, MAX_TEXT), truncated: body.length > MAX_TEXT, links: [] };
  // Template contents belong to an inert document. No fetched node ever enters
  // the live DOM. URLs resolve against the requested page, never a supplied base.
  const template = document.implementation.createHTMLDocument().createElement('template');
  template.innerHTML = body;
  const root = template.content;
  for (const node of root.querySelectorAll('script,style,noscript,template,iframe,object,embed,svg,math,form,[hidden],[aria-hidden="true"]')) node.remove();
  const main = root.querySelector('main,article,[role="main"]') || root;
  const title = clean(root.querySelector('title')?.textContent || main.querySelector('h1')?.textContent).slice(0, 180);
  root.querySelector('title')?.remove();
  const links = linksFor([main, root], url, singleSite);
  const text = plainText(main);
  return { title, text: text.slice(0, MAX_TEXT), truncated: text.length > MAX_TEXT, links };
}
