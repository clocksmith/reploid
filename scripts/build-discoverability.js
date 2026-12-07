#!/usr/bin/env node
/**
 * Generates /robots.txt, /sitemap.xml and /llms.txt for replo.id from the served tree.
 *
 * A served HTML page is public, and listed, when its head declares a canonical
 * replo.id URL that the reploid Hosting target resolves back to that same file.
 * Titles and descriptions come from each page's own head; the documentation list
 * comes from the Developer Guide's repository references. Nothing here is a
 * separate page list that could drift from what Hosting serves.
 */
import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const SITE_ORIGIN = 'https://replo.id';
/** The generated files live in the product root and are served at the site root. */
export const DISCOVERABILITY_DIR = 'apps/poolday';
export const DISCOVERABILITY_FILES = Object.freeze(['robots.txt', 'sitemap.xml', 'llms.txt']);

/** Crawlers named explicitly; a named group replaces `*` for that crawler, so each repeats the rules. */
export const CRAWLERS = Object.freeze([
  '*', 'GPTBot', 'OAI-SearchBot', 'ChatGPT-User', 'ClaudeBot', 'Claude-SearchBot', 'Claude-User', 'anthropic-ai',
  'Google-Extended', 'PerplexityBot', 'Perplexity-User', 'Applebot-Extended', 'CCBot', 'meta-externalagent'
]);
/**
 * Request paths that are service endpoints, never pages: the HTTP APIs (/api, the OpenAI- and
 * Anthropic-compatible /v1 surface and its fleet account, statement, pairing and computer
 * endpoints, /change-control), receipts and account sign-in. Firebase serves none of them today;
 * same-origin deployments of server/ do, so crawlers are kept off them.
 */
export const DISALLOWED_PATHS = Object.freeze(['/api/', '/v1/', '/change-control/', '/receipts/', '/accounts/']);

const README_SUMMARY = 'Reploid turns participating computers into shared inference capacity. Serving computers can read the input they execute.';
const PACKAGES = Object.freeze([
  { title: 'reploid on npm', url: 'https://www.npmjs.com/package/reploid',
    description: 'The published Reploid CLI (`npx reploid`): inspect available models, ask a ready peer directly without downloading weights, or serve a model from your own GPU.' },
  { title: 'clocksmith/reploid on GitHub', url: 'https://github.com/clocksmith/reploid',
    description: 'Source repository: shared AI inference across participating computers, with browser-native agents and governed improvement.' }
]);
const DOCS_SOURCE = 'apps/poolday-ui/src/features/docs/domain/docsContent.ts';

const decode = value => value.replaceAll('&quot;', '"').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');
const escapeXml = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const attribute = (html, pattern, name) => {
  const tags = [...html.matchAll(pattern)];
  if (tags.length !== 1) return null;
  return decode(/\b(?:content|href)="([^"]*)"/.exec(tags[0][0])?.[1] ?? '') || null;
};

/** Head metadata a listed page must carry, or the reasons it is incomplete. */
export function readPageHead(html) {
  const title = /<title>([^<]+)<\/title>/.exec(html)?.[1]?.trim();
  const canonical = attribute(html, /<link\s+rel="canonical"[^>]*>/g);
  const description = attribute(html, /<meta\s+name="description"[^>]*>/g);
  const og = Object.fromEntries(['type', 'title', 'description', 'url']
    .map(key => [key, attribute(html, new RegExp(`<meta\\s+property="og:${key}"[^>]*>`, 'g'))]));
  const ld = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map(match => match[1]);
  const problems = [];
  if (!title) problems.push('no <title>');
  if (!description) problems.push('no single meta description');
  for (const [key, value] of Object.entries(og)) if (!value) problems.push(`no og:${key}`);
  if (og.url && og.url !== canonical) problems.push('og:url differs from canonical');
  if (ld.length !== 1) problems.push(`${ld.length} JSON-LD blocks`);
  else { try { JSON.parse(ld[0]); } catch { problems.push('JSON-LD does not parse'); } }
  return { title: title ? decode(title) : null, canonical, description, problems };
}

/** The served file Hosting answers for a request path: a static file wins, then the first matching rewrite. */
export function hostingFileFor(requestPath, hosting, served) {
  if ((hosting.redirects || []).some(redirect => redirect.source === requestPath)) return null;
  const direct = requestPath.endsWith('/') ? `${requestPath}index.html` : requestPath;
  if (served.has(direct.slice(1))) return direct.slice(1);
  const rewrite = (hosting.rewrites || []).find(entry => entry.source === requestPath);
  return rewrite?.destination?.startsWith('/') ? rewrite.destination.slice(1) : null;
}

function git(args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', env: { ...process.env, TZ: 'UTC' } }).trim();
}
/** UTC date of the last commit that touched a source file, or today while it has uncommitted changes. */
function lastModified(sourcePath) {
  if (git(['status', '--porcelain', '--', sourcePath])) return new Date().toISOString().slice(0, 10);
  return git(['log', '-1', '--format=%cd', '--date=format-local:%Y-%m-%d', '--', sourcePath]) || new Date().toISOString().slice(0, 10);
}
const isShallow = () => git(['rev-parse', '--is-shallow-repository']) === 'true';

/** Public pages: served HTML whose canonical replo.id URL Hosting resolves back to the same file. */
export async function collectPublicPages({ tree, hosting }) {
  const served = new Set(tree.files);
  const pages = [];
  for (const file of tree.files.filter(name => name.endsWith('.html'))) {
    const head = readPageHead((await tree.read(file)).toString('utf8'));
    if (!head.canonical) continue;
    const url = new URL(head.canonical);
    if (url.origin !== SITE_ORIGIN || url.search || url.hash) throw new Error(`${file}: canonical must be a plain ${SITE_ORIGIN} URL`);
    if (head.problems.length) throw new Error(`${file}: ${head.problems.join('; ')}`);
    const resolved = hostingFileFor(url.pathname, hosting, served);
    if (resolved !== file) throw new Error(`${file}: Hosting serves ${url.pathname} from ${resolved ?? 'nothing'}`);
    pages.push({ file, source: tree.source?.(file) ?? file, url: url.href, path: url.pathname, title: head.title, description: head.description });
  }
  if (!pages.some(page => page.path === '/')) throw new Error('The home page declares no canonical URL');
  // The home page first, then the rest by path.
  return pages.sort((a, b) => Number(b.path === '/') - Number(a.path === '/') || a.path.localeCompare(b.path));
}

/** Repository documents the Developer Guide links to, with its own one-line descriptions. */
export async function readGuideReferences() {
  const source = await fs.readFile(path.join(root, DOCS_SOURCE), 'utf8');
  const references = [...source.matchAll(/^- \[([^\]]+)\]\((https:\/\/github\.com\/clocksmith\/reploid\/[^)\s]+)\) — (.+)$/gm)]
    // The last entry ends the template literal: drop its closing backtick before unescaping.
    .map(([, title, url, description]) => ({ title, url,
      description: description.replace(/(?<!\\)`,?$/, '').replaceAll('\\`', '`').trim() }));
  if (!references.length) throw new Error(`No repository references found in ${DOCS_SOURCE}`);
  return references;
}

export function renderRobots() {
  const groups = CRAWLERS.map(agent => [`User-agent: ${agent}`, 'Allow: /', ...DISALLOWED_PATHS.map(entry => `Disallow: ${entry}`)].join('\n'));
  return `${groups.join('\n\n')}\n\nSitemap: ${SITE_ORIGIN}/sitemap.xml\n`;
}

export function renderSitemap(pages) {
  const urls = pages.map(page => `  <url>\n    <loc>${escapeXml(page.url)}</loc>\n    <lastmod>${page.lastmod}</lastmod>\n  </url>`);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`;
}

export function renderLlms(pages, references) {
  const home = pages.find(page => page.path === '/');
  const line = entry => `- [${entry.title}](${entry.url}): ${entry.description}`;
  return [
    `# ${home.title}`, '', `> ${home.description}`, '', README_SUMMARY, '',
    '## Pages', '', ...pages.map(line), '',
    '## Packages and source', '', ...PACKAGES.map(line), '',
    '## Docs', '', ...references.map(line), ''
  ].join('\n');
}

// A first build has no committed sitemap to keep dates from.
const existingLastmods = async file => Object.fromEntries([...(await fs.readFile(file, 'utf8').catch(error => { if (error.code === 'ENOENT') return ''; throw error; }))
  .matchAll(/<loc>([^<]+)<\/loc>\s*<lastmod>([^<]+)<\/lastmod>/g)].map(([, loc, lastmod]) => [loc, lastmod]));

/** Write (or with checkOnly, verify) the three files. Shallow clones keep the committed lastmod dates. */
export async function buildDiscoverability({ tree, checkOnly = false } = {}) {
  const config = JSON.parse(await fs.readFile(path.join(root, 'firebase.json'), 'utf8'));
  const hosting = config.hosting.find(entry => entry.target === 'reploid');
  if (!hosting) throw new Error('firebase.json has no reploid Hosting target');
  const pages = await collectPublicPages({ tree, hosting });
  const sitemapPath = path.join(root, DISCOVERABILITY_DIR, 'sitemap.xml');
  const committed = isShallow() ? await existingLastmods(sitemapPath) : {};
  for (const page of pages) page.lastmod = committed[page.url] || lastModified(page.source);
  const outputs = {
    'robots.txt': renderRobots(),
    'sitemap.xml': renderSitemap(pages),
    'llms.txt': renderLlms(pages, await readGuideReferences())
  };
  for (const [name, contents] of Object.entries(outputs)) {
    const target = path.join(root, DISCOVERABILITY_DIR, name);
    // A missing file is simply stale; any other read error still throws.
    const current = await fs.readFile(target, 'utf8').catch(error => { if (error.code === 'ENOENT') return null; throw error; });
    if (current === contents) continue;
    if (checkOnly) throw new Error(`${DISCOVERABILITY_DIR}/${name} is stale; run npm run build:browser-bundle`);
    await fs.writeFile(target, contents);
  }
  return { pages: pages.map(page => page.url) };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { resolveBrowserTree } = await import('./hosting-file-set.js');
  buildDiscoverability({ tree: await resolveBrowserTree(), checkOnly: process.argv.includes('--check') })
    .then(({ pages }) => console.log(`[discoverability] ${pages.length} public pages: ${pages.join(' ')}`))
    .catch(error => { console.error(`[discoverability] ${error.message}`); process.exitCode = 1; });
}
