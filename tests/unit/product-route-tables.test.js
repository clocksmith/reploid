import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Five places name the product's page routes. A route missing from any of them boots the wrong app on reload
// or a shared link (in December 2026 /models booted the legacy kernel). Compare them all, `/models/*` meaning
// "one model's page".
const read = path => readFileSync(path, 'utf8');
const sorted = values => [...new Set(values)].sort();

export function routeTables({ indexHtml, proxyStatic, firebase, routesTs }) {
  const listAfter = (source, marker) => {
    const start = source.indexOf(marker);
    if (start < 0) throw new Error(`Missing ${marker}`);
    const open = source.indexOf('[', start), close = source.indexOf(']', open);
    return [...source.slice(open, close).matchAll(/'([^']+)'/g)].map(match => match[1]);
  };
  const boot = listAfter(indexHtml, 'const productPaths = new Set(');
  if (/productPaths\.has\(pathname\) \|\| \/\^\\\/models\\\/\[\^\/\]\+\$\/\.test\(pathname\)/.test(indexHtml)) boot.push('/models/*');
  const theme = listAfter(indexHtml, 'if ([');
  if (/path\.startsWith\('\/models\/'\)/.test(indexHtml)) theme.push('/models/*');
  const proxy = listAfter(proxyStatic, 'const PRODUCT_ROUTES =').map(route => route.replace(':modelId', '*'));
  const hosting = JSON.parse(firebase).hosting.find(target => target.target === 'reploid').rewrites
    .filter(rule => rule.destination === '/index.html' && !['/zero', '/x'].includes(rule.source))
    .map(rule => rule.source.replace('/**', '/*'));
  const pathsBlock = routesTs.slice(routesTs.indexOf('const PATHS'), routesTs.indexOf('};', routesTs.indexOf('const PATHS')));
  const router = [...pathsBlock.matchAll(/'(\/[^']*)':/g)].map(match => match[1]);
  if (routesTs.includes("normalized.startsWith('/models/')")) router.push('/models/*');
  return { boot: sorted(boot), theme: sorted(theme), proxy: sorted(proxy), hosting: sorted(hosting), router: sorted(router) };
}

const sources = () => ({
  indexHtml: read('apps/poolday/index.html'),
  proxyStatic: read('server/proxy-static.js'),
  firebase: read('firebase.json'),
  routesTs: read('apps/poolday-ui/src/features/shell/domain/routes.ts')
});

describe('product route tables', () => {
  it('name the same routes in the boot page, theme preload, local server, hosting and the UI router', () => {
    const tables = routeTables(sources());
    expect(tables.router).toContain('/models/*');
    for (const name of ['boot', 'theme', 'proxy', 'hosting']) expect({ [name]: tables[name] }).toEqual({ [name]: tables.router });
  });

  it('catches a route missing from the boot page', () => {
    const current = sources();
    const indexHtml = current.indexHtml.replace("        '/models',\n", '');
    expect(indexHtml).not.toBe(current.indexHtml);
    const tables = routeTables({ ...current, indexHtml });
    expect(tables.boot).not.toEqual(tables.router);
  });
});
