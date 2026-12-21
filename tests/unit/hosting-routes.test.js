import { describe, expect, it } from 'vitest';
import fs from 'node:fs';

import { createHostingRoutes, globToRegExp } from '../../server/cloudflare/web/hosting-routes.js';

const firebase = JSON.parse(fs.readFileSync('firebase.json', 'utf8'));
const site = [].concat(firebase.hosting).find((entry) => entry.target === 'reploid');
const routes = createHostingRoutes(site);

describe('firebase.json Hosting rules outside Firebase (reploid-web)', () => {
  it('matches Firebase globs', () => {
    expect(globToRegExp('**/*.html').test('/index.html')).toBe(true);
    expect(globToRegExp('**/*.html').test('/x/design.html')).toBe(true);
    expect(globToRegExp('**/*.js').test('/a.json')).toBe(false);
    expect(globToRegExp('/models/**').test('/models/a/b')).toBe(true);
    expect(globToRegExp('/models/**').test('/modelsx')).toBe(false);
    expect([...['/browse', '/browse/', '/browse.html'].map((path) => globToRegExp('/browse{,/,.html}').test(path))]).toEqual([true, true, true]);
    expect(globToRegExp('/browse{,/,.html}').test('/browsex')).toBe(false);
  });

  it('rewrites every app route to the page Firebase serves for it', () => {
    for (const rule of site.rewrites) {
      const sample = rule.source.replace('/**', '/a/b');
      expect(routes.rewrite(sample), rule.source).toBe(rule.destination);
    }
    expect(routes.rewrite('/not-a-route')).toBeNull();
  });

  it('redirects with the status and filled-in segments Firebase uses', () => {
    expect(routes.redirect('/design/poolday')).toEqual({ location: '/design', status: 301 });
    const model = site.redirects.find((rule) => rule.source.endsWith('/:file') && rule.destination.startsWith('https://'));
    const found = routes.redirect(model.source.replace(':file', 'weights.bin'));
    expect(found).toEqual({ location: model.destination.replace(':file', 'weights.bin'), status: Number(model.type) });
    // The manifest's own rule comes first in firebase.json and wins over the :file rule.
    const manifest = site.redirects.find((rule) => rule.source.endsWith('/manifest.json'));
    expect(routes.redirect(manifest.source).location).toBe(manifest.destination);
    expect(routes.redirect('/ask')).toBeNull();
  });

  it('applies every header block whose glob matches the requested path, in order', () => {
    const keys = (path) => routes.headersFor(path).map((header) => header.key);
    expect(keys('/index.html')).toContain('Cache-Control');
    expect(keys('/browse/')).toEqual(expect.arrayContaining(['Content-Security-Policy', 'X-Content-Type-Options', 'Referrer-Policy']));
    for (const rule of site.headers) {
      const sample = rule.source.replace('**/', '/a/').replace('/**', '/a/b').replace('*', 'x').replace('{,/,.html}', '');
      for (const header of rule.headers) {
        expect(routes.headersFor(sample.startsWith('/') ? sample : `/${sample}`).some((found) => found.key === header.key), rule.source).toBe(true);
      }
    }
  });
});
