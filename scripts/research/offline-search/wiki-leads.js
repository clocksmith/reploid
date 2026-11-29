/** Lead sections and links from a MediaWiki pages-articles dump, as text chunks. No question is read here. */
import { createHash } from 'node:crypto';

const ENTITIES = { '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'", '&amp;': '&' };
const unescape = text => text.replace(/&(?:lt|gt|quot|apos|amp);/g, entity => ENTITIES[entity]);
const tag = (page, name) => { const found = page.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`)); return found ? unescape(found[1]) : ''; };

/** Pages of a dump from an async iterable of text chunks; holds at most one page at a time. */
export async function* pagesOf(chunks) {
  let held = '';
  for await (const chunk of chunks) {
    held += chunk;
    for (;;) {
      const from = held.indexOf('<page>'), to = held.indexOf('</page>', from);
      if (from < 0) { held = held.slice(-6); break; }
      if (to < 0) { held = held.slice(from); break; }
      yield held.slice(from, to);
      held = held.slice(to + 7);
    }
  }
}

/** Removes balanced `open`…`close` spans, however nested; an unclosed span drops the rest. */
function withoutNested(text, open, close) {
  let out = '', depth = 0, at = 0;
  while (at < text.length) {
    if (text.startsWith(open, at)) { depth++; at += open.length; } else if (depth && text.startsWith(close, at)) { depth--; at += close.length; } else { if (!depth) out += text[at]; at++; }
  }
  return out;
}

export function plainLead(wikitext) {
  let text = wikitext.replace(/<!--[\s\S]*?-->/g, '').split(/^==[^=].*==\s*$/m)[0];
  text = text.replace(/<ref[^>]*\/>/gi, '').replace(/<ref[\s\S]*?<\/ref>/gi, '').replace(/<(gallery|math|timeline|score)[\s\S]*?<\/\1>/gi, '');
  text = withoutNested(withoutNested(text, '{|', '|}'), '{{', '}}');
  for (;;) { const next = text.replace(/\[\[(?:File|Image|Category):(?:[^[\]]|\[\[[^[\]]*\]\])*\]\]/gi, ''); if (next === text) break; text = next; }
  text = text.replace(/\[\[(?:[^[\]|]*\|)?([^[\]|]*)\]\]/g, '$1').replace(/\[https?:\S+\s+([^\]]*)\]/g, '$1').replace(/\[https?:\S+\]/g, '');
  text = text.replace(/<[^>]+>/g, '').replace(/__[A-Z]+__/g, '').replace(/'{2,}/g, '').replace(/&nbsp;/g, ' ').replace(/&ndash;/g, '–').replace(/&mdash;/g, '—').replace(/&amp;/g, '&');
  return text.replace(/\(\s*[;,]?\s*\)/g, '').split('\n').map(line => line.replace(/\s+/g, ' ').replace(/\s+([,.;:])/g, '$1').trim()).filter(line => line && !/^[*#:;|!]/.test(line)).join('\n');
}

export const titleOf = target => { const name = target.split('#')[0].replace(/_/g, ' ').replace(/\s+/g, ' ').trim(); return name ? name[0].toUpperCase() + name.slice(1) : ''; };

/** One main-namespace page: a redirect, a disambiguation page (skipped), or an article with its lead and outgoing links. */
export function readPage(page) {
  if (tag(page, 'ns') !== '0') return null;
  const title = tag(page, 'title'), redirect = page.match(/<redirect title="([^"]*)"/);
  if (redirect) return { kind: 'redirect', title, target: unescape(redirect[1]) };
  const id = page.match(/<id>(\d+)<\/id>/)[1], revision = page.match(/<revision>\s*<id>(\d+)<\/id>/)?.[1] ?? null;
  const wikitext = tag(page, 'text');
  if (/\{\{\s*(?:[^{}|]*\bdisambig[^{}|]*|dab|hndis|geodis|surname|given name|set index article)\s*(?:\||\}\})/i.test(wikitext)) return null;
  const links = new Set([...wikitext.matchAll(/\[\[([^[\]|#]+)/g)].map(found => titleOf(found[1])).filter(name => name && !/^[A-Za-z ]+:/.test(name)));
  const text = plainLead(wikitext);
  return text ? { kind: 'article', id, revision, title, text, links } : null;
}

/**
 * How many articles link to each title, in fixed memory: a title is a 53-bit hash in an open table. An article counts
 * once per title it links to. A title's total adds the links to its redirects.
 */
export function createLinkCounter({ bits = 26 } = {}) {
  const size = 2 ** bits, keys = new Float64Array(size), counts = new Uint32Array(size);
  let used = 0;
  const keyOf = title => parseInt(createHash('sha1').update(title).digest('hex').slice(0, 13), 16) + 1;
  const slot = title => {
    const key = keyOf(title);
    let place = key % size;
    while (keys[place] !== 0 && keys[place] !== key) place = (place + 1) % size;
    if (keys[place] === 0) { if (++used > size * 0.8) throw new Error('Link table is full; use more bits'); keys[place] = key; }
    return place;
  };
  return Object.freeze({
    add(article) { for (const link of article.links) if (link !== article.title) counts[slot(link)]++; },
    addRedirect(title, target) { if (title !== target) counts[slot(target)] += counts[slot(title)]; },
    count: title => counts[slot(title)]
  });
}

/** Most linked first, then lowest page id. Rows are { id, title }. */
export const rankByLinks = (rows, counter) => rows.map(row => [counter.count(row.title), row])
  .sort((x, y) => y[0] - x[0] || Number(x[1].id) - Number(y[1].id)).map(([, row]) => row);
