import { ensureReploidWindowInstance } from '../../shared/instance.js';
import { renderBootErrorShell, renderBootLoadingShell } from '../ui/rd-components.js';
import { openZeroStore } from './store.js';
import { validateZeroSource, hashZeroSource } from './image.js';

const SOURCE = '/zero/source.json';
const encoder = new TextEncoder();

async function readNetwork(path) {
  const response = await fetch(path, { cache: 'no-store', headers: { 'x-reploid-vfs-bypass': '1' } });
  if (!response.ok) throw new Error(`Missing Zero source: ${path} (${response.status})`);
  return response.text();
}

// Issued stock descriptors. A saved capsule whose source is still one of these, byte for byte,
// was never changed by its instance, so boot moves it to the current stock source and says so
// (upgradedFrom). Any capsule the instance changed, authored or exported keeps its own source.
const managedSeeds = new Set([
  '805eb3145b708369f748e8ea8a6c605f9b9189d68e5e2433f0439cfc906d17b6',
  '36042cd02cf73a645924f59b3a11ce31c2c8039912c0a90b7583ccfb289733aa',
  '222d1a6cb25b3c6a2840b6b20e9cf1e2faaf90ceaaa1f5ac37c2043a33984eee',
  '0c5bffd6141b182d51685709b77aabf411aee02a1d5bfdecc9d9607ef3594b96',
  'b63538a5a9f3a3b07f316d2ec7e0ec2322e99cc5ec3d51db2f15b24a65c4a89a',
  '8240655d4b14961475f20df01c9ea3d03bdbe8ebdb425b7233023559d97a8ab2',
  'f7ed67c80d6503d2a81736dabc09f59909ae723205a7ac94df18f517ae40722a',
  '4a8fb0090fa87e949cf9eb521b234cad5d6d5d4bbe7dba9034413595cf6b2e7c'
]);

async function verifiedZeroSource(text, read) {
  const source = validateZeroSource(JSON.parse(text)), files = {};
  for (const entry of source.files) {
    const path = '/' + entry.path, content = await read(path);
    if (typeof content !== 'string' || encoder.encode(content).length !== entry.bytes
      || await hashZeroSource(content) !== entry.sha256) throw new Error(`Zero source changed or missing: ${path}`);
    files[path] = content;
  }
  const config = JSON.parse(files['/' + source.boot.config]);
  if (config?.schema !== 'reploid.zero.boot/v1'
    || ['main', 'agent', 'ui'].some(key => config[key] !== source.boot[key])) throw new Error('Zero boot configuration does not match its source');
  return { source, config, files };
}

export async function prepareZero(store, read = readNetwork, managed = managedSeeds) {
  const saved = await store.read(SOURCE);
  if (saved === null && (await store.list('/')).length) return { legacy: true };
  const text = saved ?? await read(SOURCE);
  let prepared = await verifiedZeroSource(text, saved === null ? read : path => store.read(path));
  let version = await hashZeroSource(text);
  if (saved === null) await store.seed({ ...prepared.files, [SOURCE]: text });
  let upgradedFrom = null;
  if (saved !== null && managed.has(version)) {
    const successor = await read(SOURCE).catch(() => null);
    if (successor && successor !== text) {
      const verified = await verifiedZeroSource(successor, read);
      if (verified.config.provider === 'reploid') {
        await store.upgradeSource(saved, { ...verified.files, [SOURCE]: successor });
        prepared = verified;
        upgradedFrom = version;
        version = await hashZeroSource(successor);
      }
    }
  }
  return { source: prepared.source, config: prepared.config, version, legacy: false, upgradedFrom };
}

export async function connectZeroWorker(instance, serviceWorker = navigator.serviceWorker, surface = 'zero') {
  if (!serviceWorker) throw new Error('A Service Worker is required for verified tools');
  const labSurface = surface === 'zero' || surface === 'x' ? surface : 'zero';
  const registration = await serviceWorker.register('/sw.js?v=zero-capsule-v1', { scope: '/' + labSurface, updateViaCache: 'none' });
  await new Promise((resolve, reject) => {
    const check = () => {
      if (registration.active && serviceWorker.controller === registration.active) {
        clearTimeout(timer);
        serviceWorker.removeEventListener('controllerchange', check);
        resolve();
      }
    };
    const timer = setTimeout(() => {
      serviceWorker.removeEventListener('controllerchange', check);
      reject(new Error('Zero Service Worker did not take control; reload to retry'));
    }, 10000);
    serviceWorker.addEventListener('controllerchange', check);
    check();
  });
  await new Promise((resolve, reject) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => { channel.port1.close(); reject(new Error('Zero instance registration timed out')); }, 2000);
    channel.port1.onmessage = ({ data }) => {
      clearTimeout(timer); channel.port1.close();
      data?.success === true ? resolve() : reject(new Error('Zero instance registration failed'));
    };
    try {
      serviceWorker.controller.postMessage({ type: 'REGISTER_INSTANCE', data: { instanceId: instance, surfaceId: labSurface } }, [channel.port2]);
    } catch (error) {
      clearTimeout(timer); channel.port1.close(); channel.port2.close(); reject(error);
    }
  });
}

/** The RD design system styles the boot and error shells before any capsule is verified. */
const DESIGN_SYSTEM = '/styles/rd.css';

function linkStylesheet(document, href) {
  const linked = [...document.querySelectorAll('link[rel="stylesheet"]')]
    .some(link => link.getAttribute('href').split(/[?#]/)[0] === href);
  if (linked) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = href;
  document.head.append(link);
}

/**
 * A capsule brings its own stylesheets: every CSS file in its verified source, the design
 * system first and Zero's own arrangement (zero/) last. A saved capsule keeps the look it was
 * built with; the page links nothing on its behalf.
 */
export function linkCapsuleStyles(document, source) {
  const sheets = source.files.map(entry => entry.path).filter(path => path.endsWith('.css'))
    .sort((a, b) => Number(a.startsWith('zero/')) - Number(b.startsWith('zero/')));
  for (const sheet of sheets) linkStylesheet(document, '/' + sheet);
}

/** Say so whenever prepareZero moved an unchanged stock capsule to the current stock source. */
function reportStockUpgrade(win, title, prepared, setBootStatus) {
  if (!prepared.upgradedFrom) return;
  const notice = `${title} source upgraded from stock ${prepared.upgradedFrom.slice(0, 12)} to ${prepared.version.slice(0, 12)}`;
  win.console?.info?.(`[${title}] ${notice}`);
  setBootStatus(`${notice}…`);
}

/**
 * The network nucleus selects saved code and never clears an instance. The one source change
 * it makes is the visible stock upgrade in prepareZero, for a capsule its instance never changed.
 */
export async function bootZero(options = {}) {
  const { win = window, openStore = openZeroStore, read = readNetwork,
    connect = connectZeroWorker, load = url => import(url), onLegacy = null,
    mode = 'zero', title = 'Zero', host = null } = options;
  const mount = win.document.getElementById('app');
  let store;
  const setBootStatus = (status) => {
    if (!mount) return;
    const statusLine = mount.querySelector('#boot-loading-status');
    if (statusLine) statusLine.textContent = status;
    else renderBootLoadingShell(mount, { title, status });
  };
  linkStylesheet(win.document, DESIGN_SYSTEM);
  try {
    if (mount) renderBootLoadingShell(mount, { title, status: `Opening ${title}…` });
    const instance = ensureReploidWindowInstance(win);
    store = await openStore();
    setBootStatus(`Verifying ${title} source…`);
    const prepared = await prepareZero(store, read);
    if (prepared.legacy) {
      store.close();
      if (typeof onLegacy === 'function') await onLegacy(win);
      return { legacy: true };
    }
    reportStockUpgrade(win, title, prepared, setBootStatus);
    win.getReploidMode = () => mode;
    linkCapsuleStyles(win.document, prepared.source);
    setBootStatus(`Connecting ${title} worker…`);
    await (mode === 'zero' ? connect(instance, win.navigator.serviceWorker)
      : connect(instance, win.navigator.serviceWorker, mode));
    const query = `?instance=${encodeURIComponent(instance)}&v=${prepared.version}`;
    const { main } = await load('/' + prepared.source.boot.main + query);
    return await main({ store, mount, ...prepared, query, ...(host ? { host } : {}) });
  } catch (error) {
    store?.close();
    if (mount) {
      renderBootErrorShell(mount, {
        title,
        message: `${title} could not start: ${error.message}`,
        onRetry: () => { void bootZero(options).catch(() => {}); }
      });
    }
    throw error;
  }
}
