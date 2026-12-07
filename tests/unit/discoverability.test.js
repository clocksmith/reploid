// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { resolveBrowserTree } from '../../scripts/hosting-file-set.js';
import {
  CRAWLERS, DISALLOWED_PATHS, collectPublicPages, hostingFileFor, readPageHead, renderRobots
} from '../../scripts/build-discoverability.js';

const hosting = JSON.parse(readFileSync('firebase.json', 'utf8')).hosting.find(entry => entry.target === 'reploid');

describe('replo.id discoverability files', () => {
  it('allows every crawler and repeats the non-public paths in each named group', () => {
    const robots = renderRobots();
    const groups = robots.split('\n\n').filter(group => group.startsWith('User-agent:'));
    expect(groups.map(group => group.split('\n')[0].slice('User-agent: '.length))).toEqual(CRAWLERS);
    for (const group of groups) {
      expect(group).toContain('\nAllow: /\n');
      for (const entry of DISALLOWED_PATHS) expect(group).toContain(`\nDisallow: ${entry}`);
    }
    expect(robots).not.toMatch(/Crawl-delay/i);
    expect(robots.trimEnd().endsWith('Sitemap: https://replo.id/sitemap.xml')).toBe(true);
  });

  it('lists only served pages whose canonical URL Hosting resolves back to them', async () => {
    const pages = await collectPublicPages({ tree: await resolveBrowserTree(), hosting });
    expect(pages[0].url).toBe('https://replo.id/');
    for (const page of pages) expect(page.description).toBeTruthy();
    const committed = readFileSync('apps/poolday/sitemap.xml', 'utf8');
    expect([...committed.matchAll(/<loc>([^<]+)<\/loc>/g)].map(match => match[1])).toEqual(pages.map(page => page.url));
  });

  it('follows Hosting: static files first, then exact rewrites, never redirects', () => {
    const served = new Set(['index.html', 'docs.html']);
    expect(hostingFileFor('/', hosting, served)).toBe('index.html');
    expect(hostingFileFor('/docs', hosting, served)).toBe('docs.html');
    expect(hostingFileFor('/design/poolday', hosting, served)).toBeNull();
  });

  it('rejects a page head without its description, Open Graph tags or a single JSON-LD block', () => {
    const head = readPageHead('<title>T</title><link rel="canonical" href="https://replo.id/t" />');
    expect(head.problems).toEqual(expect.arrayContaining(['no single meta description', 'no og:url', '0 JSON-LD blocks']));
  });
});
