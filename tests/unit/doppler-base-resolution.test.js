// @vitest-environment happy-dom
import pin from '../../shared/config/doppler-package.json' with { type: 'json' };
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it, vi } from 'vitest';
import { DOPPLER_KERNEL_BASE_URL, DOPPLER_MODULE_URL } from '../../shared/engine/doppler-urls.js';
import { resolveDopplerBrowserAssets } from '../../shared/engine/doppler-asset-base.js';
import { createReploidPeerUrl } from '../../shared/instance.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const readRepoFile = (relativePath) =>
  readFileSync(path.resolve(__dirname, '../../', relativePath), 'utf8');

const HOSTED = 'https://app.example/work';
const LOCAL = 'http://localhost:8000/x';
const pinnedModule = pageUrl => new URL(DOPPLER_MODULE_URL, pageUrl).href;

// [page, requested base]
const REFUSED = [
  [HOSTED, 'https://cdn.example/runtime'],
  [HOSTED, '//cdn.example/runtime'],
  [HOSTED, '\\\\cdn.example\\runtime'],
  [HOSTED, '/\\cdn.example/runtime'],
  [HOSTED, 'https:\\\\cdn.example'],
  [HOSTED, 'HTTPS://CDN.EXAMPLE/runtime'],
  [HOSTED, ' https://cdn.example/runtime'],
  [HOSTED, 'ht\ttps://cdn.example/runtime'],
  [HOSTED, 'https://app.example@cdn.example/runtime'],
  [HOSTED, 'https://app.example:443@cdn.example/'],
  [HOSTED, 'https://name:word@app.example/doppler'],
  [HOSTED, 'https://name@app.example/doppler'],
  [HOSTED, 'https://app.example.cdn.example/'],
  [HOSTED, 'https://app.example./doppler'],
  [HOSTED, 'https://app.example:8443/doppler'],
  [HOSTED, 'http://app.example/doppler'],
  [HOSTED, 'http://localhost:9000/doppler'],
  [HOSTED, 'http://127.0.0.1:9000/doppler'],
  [HOSTED, 'http://[::1]:9000/doppler'],
  [HOSTED, 'http://192.0.2.7/doppler'],
  [HOSTED, 'http://[2001:db8::7]/doppler'],
  [HOSTED, 'data:text/javascript,0'],
  [HOSTED, 'javascript:0'],
  [HOSTED, 'JaVaScRiPt:0'],
  [HOSTED, 'blob:https://app.example/7b1f7a0e'],
  [HOSTED, 'filesystem:https://app.example/temporary'],
  [HOSTED, 'file:///srv/doppler'],
  [HOSTED, 'http://['],
  // A query or fragment would choose the module path instead of the resolver.
  [HOSTED, '/doppler?path='],
  [HOSTED, '/doppler#'],
  [LOCAL, 'https://cdn.example/runtime'],
  [LOCAL, 'http://192.0.2.7:9000'],
  [LOCAL, 'http://localhost.:9000'],
  [LOCAL, 'http://localhost.example:9000'],
  [LOCAL, 'http://127.0.0.1.example:9000'],
  [LOCAL, 'http://127.example'],
  [LOCAL, 'http://[::2]:9000'],
  [LOCAL, 'http://[::ffff:192.0.2.7]:9000'],
  [LOCAL, 'http://0.0.0.0:9000'],
  [LOCAL, 'ws://localhost:9000'],
  // Only the page's own host decides: a public address is not loopback.
  ['http://192.0.2.7:8000/x', 'http://127.0.0.1:9000'],
  ['https://localhost.example/x', 'http://localhost:9000']
];

// [page, requested base, resolved base]
const ACCEPTED = [
  [HOSTED, '/doppler', 'https://app.example/doppler'],
  [HOSTED, '/doppler///', 'https://app.example/doppler'],
  [HOSTED, '/vendor/../doppler', 'https://app.example/doppler'],
  [HOSTED, '/../../doppler', 'https://app.example/doppler'],
  [HOSTED, '\\doppler', 'https://app.example/doppler'],
  [HOSTED, 'https://app.example/doppler', 'https://app.example/doppler'],
  [HOSTED, 'HTTPS://APP.EXAMPLE:443/doppler', 'https://app.example/doppler'],
  [LOCAL, 'http://localhost:9000/doppler', 'http://localhost:9000/doppler'],
  [LOCAL, 'http://127.0.0.1:9000', 'http://127.0.0.1:9000'],
  [LOCAL, 'http://127.8.9.10:9000', 'http://127.8.9.10:9000'],
  [LOCAL, 'http://[::1]:9000', 'http://[::1]:9000'],
  ['http://[::1]:8000/', 'http://localhost:9000', 'http://localhost:9000'],
  ['http://127.0.0.2:8000/', 'https://localhost:9000', 'https://localhost:9000']
];

const memoryStorage = (initial = {}) => {
  const values = new Map(Object.entries(initial));
  return { values, getItem: key => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, String(value)); }, removeItem: key => { values.delete(key); } };
};
const pageWith = (page, base) => {
  const url = new URL(page);
  url.searchParams.set('dopplerBase', base);
  return url.href;
};

/** Runs the part of the shipped pool-entry page that chooses Doppler, before the application import. */
async function runPoolEntry(href, storage) {
  const script = /<script type="module">([\s\S]*?)const PRODUCT_BOOT_RECOVERY_KEY/.exec(readRepoFile('apps/poolday/pool-entry.html'))[1];
  const [statement, names, served] = /import \{([^}]+)\} from '([^']+)';/.exec(script);
  const modules = await import(`../../shared${served}`);
  const imported = names.split(',').map(name => name.trim());
  const window = {};
  new Function('window', 'location', 'localStorage', 'console', ...imported, script.replace(statement, ''))(
    window, { href }, storage, { warn() {} }, ...imported.map(name => modules[name]));
  return window;
}

/** Boots the shipped kernel page as far as its import map; the service-worker step never resolves. */
async function runKernelBoot(href, storage) {
  vi.resetModules();
  document.head.innerHTML = ''; document.body.innerHTML = '';
  Object.assign(window.happyDOM.settings, { disableCSSFileLoading: true, handleDisabledFileLoadingAsSuccess: true });
  window.happyDOM.setURL(href);
  vi.stubGlobal('localStorage', storage);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { getRegistrations: () => new Promise(() => {}) } });
  await import('../../self/kernel/boot.js');
  return JSON.parse(document.getElementById('reploid-doppler-importmap').textContent).imports;
}

const GLOBALS = ['DOPPLER_BASE_URL', 'REPLOID_DOPPLER_MODULE_URL', 'REPLOID_DOPPLER_KERNEL_BASE_URL',
  'REPLOID_DOPPLER_STORAGE_MODULE_URL', '__DOPPLER_KERNEL_BASE_PATH__'];
afterEach(() => {
  vi.unstubAllGlobals(); vi.restoreAllMocks();
  for (const name of GLOBALS) delete window[name];
  delete navigator.serviceWorker;
});

describe('Doppler asset base rule', () => {
  it.each(REFUSED)('on %s refuses %s as a requested or stored base', (pageUrl, base) => {
    expect(resolveDopplerBrowserAssets({ pageUrl, explicitBase: base }).moduleUrl).toBe(pinnedModule(pageUrl));
    expect(resolveDopplerBrowserAssets({ pageUrl, storedBase: base }).moduleUrl).toBe(pinnedModule(pageUrl));
  });

  it.each(ACCEPTED)('on %s accepts %s', (pageUrl, base, expected) => {
    expect(resolveDopplerBrowserAssets({ pageUrl, explicitBase: base })).toMatchObject({
      baseUrl: expected, moduleUrl: `${expected}/src/index.js`,
      kernelBaseUrl: `${expected}/src/gpu/kernels`, storageModuleUrl: `${expected}/src/tooling-exports/storage.js` });
  });

  it('keeps the pinned package as the default', () => {
    expect(resolveDopplerBrowserAssets({ pageUrl: LOCAL }).moduleUrl)
      .toBe(`http://localhost:8000/vendor/doppler/${pin.version}/src/index.js`);
  });
});

describe.each([['pool-entry', async (href, storage) => (await runPoolEntry(href, storage)).REPLOID_DOPPLER_MODULE_URL],
  ['kernel boot', async (href, storage) => (await runKernelBoot(href, storage))['@simulatte/doppler']]])('%s Doppler base', (_name, boot) => {
  it('neither loads nor keeps a refused base', async () => {
    const storage = memoryStorage();
    expect(await boot(pageWith(HOSTED, 'https://cdn.example/runtime'), storage)).toBe(pinnedModule(HOSTED));
    expect(storage.values.has('DOPPLER_BASE_URL')).toBe(false);
  });

  it('discards a stored base that no longer passes', async () => {
    const storage = memoryStorage({ DOPPLER_BASE_URL: 'https://cdn.example/runtime', OTHER: 'kept' });
    expect(await boot(HOSTED, storage)).toBe(pinnedModule(HOSTED));
    expect([...storage.values]).toEqual([['OTHER', 'kept']]);
  });

  it('keeps a stored base that passes when the request is refused', async () => {
    const storage = memoryStorage({ DOPPLER_BASE_URL: '/builds/current' });
    expect(await boot(pageWith(HOSTED, '//cdn.example'), storage)).toBe('https://app.example/builds/current/src/index.js');
    expect(storage.values.get('DOPPLER_BASE_URL')).toBe('/builds/current');
  });

  it('still lets a local developer select and keep a loopback build', async () => {
    const storage = memoryStorage();
    expect(await boot(pageWith(LOCAL, 'http://localhost:9000/doppler'), storage)).toBe('http://localhost:9000/doppler/src/index.js');
    expect(storage.values.get('DOPPLER_BASE_URL')).toBe('http://localhost:9000/doppler');
    expect(await boot(LOCAL, storage)).toBe('http://localhost:9000/doppler/src/index.js');
  });

  it.each(['reset', 'clear', 'default'])('%s returns to the pinned package', async keyword => {
    const storage = memoryStorage({ DOPPLER_BASE_URL: '/builds/current' });
    expect(await boot(pageWith(HOSTED, keyword), storage)).toBe(pinnedModule(HOSTED));
    expect(storage.values.has('DOPPLER_BASE_URL')).toBe(false);
  });

  it('local selects the /doppler checkout for this page only', async () => {
    const storage = memoryStorage({ DOPPLER_BASE_URL: '/builds/current' });
    expect(await boot(pageWith(LOCAL, 'local'), storage)).toBe('http://localhost:8000/doppler/src/index.js');
    expect(storage.values.has('DOPPLER_BASE_URL')).toBe(false);
  });

  it('works when storage is unavailable', async () => {
    const blocked = () => { throw new Error('storage blocked'); };
    expect(await boot(pageWith(HOSTED, '/builds/current'), { getItem: blocked, setItem: blocked, removeItem: blocked }))
      .toBe('https://app.example/builds/current/src/index.js');
  });
});

describe('Other Doppler base readers', () => {
  it('the VFS hydrator reads Doppler files only from an accepted base', async () => {
    vi.resetModules();
    window.happyDOM.setURL(HOSTED);
    const storage = memoryStorage({ DOPPLER_BASE_URL: 'https://cdn.example/runtime' }), requested = [];
    vi.stubGlobal('localStorage', storage);
    vi.stubGlobal('fetch', async url => { requested.push(String(url)); return new Response('export {};', { status: 200 }); });
    window.DOPPLER_BASE_URL = 'https://cdn.example/runtime';
    const { seedVfsFromManifest } = await import('../../self/host/vfs-bootstrap.js');
    const seeding = seedVfsFromManifest({ files: ['/doppler/src/index.js'] }, { logger: { info() {}, warn() {}, error() {} } });
    // The write after the read needs IndexedDB, which this environment lacks.
    await expect(seeding).rejects.toThrow(/IndexedDB/);
    expect(requested.length).toBeGreaterThan(0);
    expect(requested.every(url => new URL(url, HOSTED).origin === 'https://app.example')).toBe(true);
    expect(storage.values.has('DOPPLER_BASE_URL')).toBe(false);
  });

  it('a peer URL carries a base only when the current page accepts it', async () => {
    const { acceptedDopplerBaseParameter } = await import('../../shared/engine/doppler-asset-base.js');
    const peerBase = href => {
      window.happyDOM.setURL(href);
      const url = createReploidPeerUrl('/x', { dopplerBase: acceptedDopplerBaseParameter(href) });
      return new URL(url).searchParams.get('dopplerBase');
    };
    expect(peerBase(pageWith(HOSTED, 'https://cdn.example/runtime'))).toBe(null);
    expect(peerBase(pageWith(HOSTED, '//cdn.example'))).toBe(null);
    expect(peerBase(pageWith(HOSTED, '/doppler'))).toBe('/doppler');
    expect(peerBase(pageWith(LOCAL, 'http://127.0.0.1:9000'))).toBe('http://127.0.0.1:9000');
    expect(peerBase(pageWith(LOCAL, 'local'))).toBe('local');
    expect(peerBase(pageWith(HOSTED, 'reset'))).toBe('reset');
    window.happyDOM.setURL(pageWith(HOSTED, 'https://cdn.example/runtime'));
    expect(new URL(createReploidPeerUrl('/x')).searchParams.has('dopplerBase')).toBe(false);
  });

  it('a failed load keeps its cause and tries no other address', async () => {
    const { loadDopplerModule } = await import('../../shared/engine/doppler-loader.js');
    vi.stubGlobal('REPLOID_DOPPLER_MODULE_URL', 'data:text/javascript,throw new Error("broken build")');
    vi.stubGlobal('__DOPPLER_KERNEL_BASE_PATH__', undefined);
    const error = await loadDopplerModule().catch(failure => failure);
    expect(error.message).toContain('Inspect the first failed module request.');
    expect(error.cause.message).toContain('broken build');
    vi.unstubAllGlobals();
  });

  it('whole models use the page build and partitions the pinned one', async () => {
    const { loadDopplerModule, loadDopplerPartitions } = await import('../../shared/engine/doppler-loader.js');
    vi.stubGlobal('REPLOID_DOPPLER_MODULE_URL', 'data:text/javascript,export const built = "here"');
    vi.stubGlobal('REPLOID_DOPPLER_KERNEL_BASE_URL', '/doppler/src/gpu/kernels/');
    vi.stubGlobal('__DOPPLER_KERNEL_BASE_PATH__', undefined);
    expect((await loadDopplerModule()).built).toBe('here');
    expect(globalThis.__DOPPLER_KERNEL_BASE_PATH__).toBe('/doppler/src/gpu/kernels');
    await loadDopplerPartitions().catch(() => {});
    expect(globalThis.__DOPPLER_KERNEL_BASE_PATH__).toBe(DOPPLER_KERNEL_BASE_URL);
    vi.unstubAllGlobals();
  });

  it('the pool entry chooses the engine build before importing the application, and names nothing of Doppler', () => {
    const html = readRepoFile('apps/poolday/pool-entry.html');
    expect(html).toMatch(/const productBundle = '\/ui\/react\/app\.js(\?v=[0-9a-f]+)?'/);
    expect(html.indexOf('choosePageBuild(')).toBeGreaterThan(0);
    expect(html.indexOf('choosePageBuild(')).toBeLessThan(html.indexOf('import(`${productBundle}'));
    expect(html).not.toMatch(/DOPPLER/);
    // Before the application, the page fetches only the address rules: no model catalog.
    const imports = file => [...readRepoFile(file).matchAll(/^(?:import|export) [^;]*? from '([^']+)';/gm)].map(match => match[1]);
    expect(imports('shared/engine/page.js')).toEqual(['./doppler-page.js']);
    expect(imports('shared/engine/doppler-page.js')).toEqual(['./doppler-asset-base.js', './doppler-asset-base.js']);
    expect(readRepoFile('shared/engine/doppler-asset-base.js')).not.toMatch(/doppler-local-models|chat-models/);
  });
});
