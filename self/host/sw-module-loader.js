/**
 * @fileoverview Service Worker Module Loader
 * Intercepts ES6 module imports and serves from VFS when available.
 * Enables REPLOID to run entirely from IndexedDB with hot-reloading.
 */

const CACHE_NAME = 'reploid-modules-v0';
const VFS_DB_NAME = 'reploid-vfs-v0';
const VFS_STORE_NAME = 'files';
const INSTANCE_QUERY_PARAM = 'instance';
const INSTANCE_ID_MAX_LENGTH = 64;
const DEFAULT_SURFACE_ID = 'poolday';
const LAB_RUNTIME_ROUTES = new Set(['/zero', '/x']);
// Worker entry URLs must be within their existing lab registration scope.
// These four virtual URLs are delivery aliases, never new source or host routes.
const VERIFIER_ASSETS = new Map(['x', 'zero'].flatMap(surface => [
  [`/${surface}/__verifier__/worker.js`, { surface, path: '/core/verification-worker.js' }],
  [`/${surface}/__verifier__/acorn.js`, { surface, path: '/core/vendor/acorn.js' }]
]));
const LAB_RUNTIME_ASSET_PATHS = new Set([
  '/blueprint-index.json',
  '/index.html',
  '/zero.html',
  '/x.html',
  '/kernel/boot.js',
  '/styles/boot.css',
  '/styles/rd.css',
  '/styles/zero.css',
  '/ui/toast.js'
]);
const LAB_RUNTIME_ASSET_PREFIXES = [
  '/zero/',
  '/boot-helpers/',
  '/blueprints/',
  '/capabilities/',
  '/config/',
  '/core/',
  '/entry/',
  '/host/',
  '/infrastructure/',
  '/image/',
  '/kernel/',
  '/providers/',
  '/vendor/reploid/',
  '/vendor/engine-doppler/',
  '/lab/',
  '/personas/',
  '/prompts/',
  '/self/',
  '/shadow/',
  '/styles/proto/',
  '/tools/',
  '/ui/components/',
  '/ui/dashboard/',
  '/ui/panels/',
  '/ui/proto/',
  '/ui/shared/',
  '/ui/zero/',
  '/ui/zero-home/'
];
const SELF_BOOTSTRAP_PATHS = new Set([
  '/zero/boot.js',
  '/zero/store.js',
  '/zero/image.js',
  '/host/boot-x.js',
  '/config/lab-upgrade-levels.js',
  '/index.html',
  '/zero.html',
  '/x.html',
  '/kernel/index.html',
  '/kernel/boot.js',
  '/boot-spec.js',
  '/config/doppler-asset-base.js',
  '/instance.js',
  '/identity.js',
  '/reward-policy.js',
  '/swarm.js',
  '/core/utils.js',
  '/entry/start-app.js',
  '/host/seed-vfs.js',
  '/host/reploid-launch.js',
  '/host/start-app.js',
  '/host/start-reploid.js',
  '/host/vfs-bootstrap.js',
  '/host/sw-module-loader.js',
  '/sw.js'
]);
const NETWORK_FALLBACK_PATHS = new Set([
  '/host/file-access.js',
  '/capsule/index.js',
  '/cloud-access.js',
  '/cloud-access-status.js',
  '/cloud-access-windows.js',
  '/bridge.js',
  '/dream-instance.js',
  '/environment.js',
  '/identity.js',
  '/key-unsealer.js',
  '/manifest.js',
  '/receipt.js',
  '/reward-policy.js',
  '/runtime.js',
  '/swarm.js',
  '/tool-runner.js'
]);
// Used only for a file the instance was saved without; its own copy always wins. The library is here because a newer
// pool or communication module from the site can import a library file that an older instance never had.
const NETWORK_FALLBACK_PREFIXES = [
  '/capabilities/communication/',
  '/config/',
  '/core/',
  '/infrastructure/',
  '/lab/',
  '/capsule/',
  '/pool/',
  '/vendor/reploid/',
  '/vendor/engine-doppler/',
  '/ui/pool-home/',
  '/ui/reploid-home/',
  '/ui/boot-home/',
  '/ui/boot-wizard/'
];
const SELF_MIRROR_SOURCE_PREFIXES = [
  { targetPrefix: '/self/boot-helpers/', sourcePrefix: '/boot-helpers/' },
  { targetPrefix: '/self/capabilities/', sourcePrefix: '/capabilities/' },
  { targetPrefix: '/self/config/', sourcePrefix: '/config/' },
  { targetPrefix: '/self/core/', sourcePrefix: '/core/' },
  { targetPrefix: '/self/host/', sourcePrefix: '/host/' },
  { targetPrefix: '/self/infrastructure/', sourcePrefix: '/infrastructure/' },
  { targetPrefix: '/self/lab/', sourcePrefix: '/lab/' },
  { targetPrefix: '/self/styles/proto/', sourcePrefix: '/styles/proto/' },
  { targetPrefix: '/self/styles/', sourcePrefix: '/styles/' },
  { targetPrefix: '/self/tools/', sourcePrefix: '/tools/' },
  { targetPrefix: '/self/ui/components/', sourcePrefix: '/ui/components/' },
  { targetPrefix: '/self/ui/panels/', sourcePrefix: '/ui/panels/' },
  { targetPrefix: '/self/ui/proto/', sourcePrefix: '/ui/proto/' },
  { targetPrefix: '/self/ui/', sourcePrefix: '/ui/' },
  { targetPrefix: '/self/ui/zero/', sourcePrefix: '/ui/zero/' }
];

try {
  importScripts('/core/import-rewrite.js');
} catch (error) {
  console.warn('[SW] Shared import rewrite helper unavailable:', error?.message || error);
}

// Open IndexedDB connections to VFS databases keyed by instance.
const vfsDBMap = new Map();
const vfsDBOpening = new Map();
const clientInstanceMap = new Map();
const clientSurfaceMap = new Map();
const invalidationTokens = new Map();

function normalizeRoutePath(pathname = '/') {
  const normalized = String(pathname || '/').replace(/\/+$/, '') || '/';
  return normalized;
}

function isLabRuntimeRoutePath(pathname = '/') {
  return LAB_RUNTIME_ROUTES.has(normalizeRoutePath(pathname));
}

function isLabRuntimeAssetPath(pathname = '/') {
  return LAB_RUNTIME_ASSET_PATHS.has(pathname)
    || LAB_RUNTIME_ASSET_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

function getUrlPath(value) {
  if (!value) return null;
  try {
    const url = new URL(value, self.location.origin);
    if (url.origin !== self.location.origin) return null;
    return url.pathname;
  } catch {
    return null;
  }
}

function isLabRuntimeUrl(value) {
  const pathname = getUrlPath(value);
  return !!pathname && (isLabRuntimeRoutePath(pathname) || isLabRuntimeAssetPath(pathname));
}

function shouldHandleLabRuntimeFetch(request, url) {
  if (url.origin !== self.location.origin) return false;
  if (isLabRuntimeRoutePath(url.pathname) || VERIFIER_ASSETS.has(url.pathname)) return true;
  if (url.pathname.startsWith('/zero/__verifier__/')) return false;
  if (!isLabRuntimeAssetPath(url.pathname)) return false;
  if (isLabRuntimeUrl(request.referrer)) return true;
  return url.searchParams.has(INSTANCE_QUERY_PARAM)
    || url.searchParams.get('bootstrapper') === '1';
}

function sanitizeInstanceId(value) {
  const sanitized = String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, INSTANCE_ID_MAX_LENGTH);
  return sanitized || null;
}

function getInstanceIdFromUrl(urlString) {
  if (!urlString) return null;
  try {
    const url = new URL(urlString, self.location.origin);
    return sanitizeInstanceId(url.searchParams.get(INSTANCE_QUERY_PARAM));
  } catch {
    return null;
  }
}

function getSurfaceIdFromUrl(urlString) {
  if (!urlString) return DEFAULT_SURFACE_ID;
  try {
    const url = new URL(urlString, self.location.origin);
    const pathname = normalizeRoutePath(url.pathname);
    if (pathname.startsWith('/zero')) return 'zero';
    if (pathname.startsWith('/x')) return 'x';
    return DEFAULT_SURFACE_ID;
  } catch {
    return DEFAULT_SURFACE_ID;
  }
}

function normalizeSurfaceId(value) {
  const surfaceId = String(value || '').trim().toLowerCase();
  if (surfaceId === 'zero' || surfaceId === 'x') return surfaceId;
  return DEFAULT_SURFACE_ID;
}

function getVfsDbName(instanceId, surfaceId = DEFAULT_SURFACE_ID) {
  const id = sanitizeInstanceId(instanceId);
  const surface = normalizeSurfaceId(surfaceId);
  return id ? `${VFS_DB_NAME}--${surface}--${id}` : `${VFS_DB_NAME}--${surface}`;
}

function getInvalidationKey(dbName, path) {
  return `${dbName}:${path || '*'}`;
}

function getInvalidationToken(dbName, path) {
  return invalidationTokens.get(getInvalidationKey(dbName, path))
    || invalidationTokens.get(getInvalidationKey(dbName, '*'))
    || null;
}

function markInvalidated(dbName, path = null) {
  const token = Date.now().toString(36);
  invalidationTokens.set(getInvalidationKey(dbName, path || '*'), token);
  return token;
}

function getExplicitVerifierSurface(url) {
  if (url?.origin === self.location.origin && VERIFIER_ASSETS.has(url.pathname)) {
    return VERIFIER_ASSETS.get(url.pathname).surface;
  }
  return url?.origin === self.location.origin
    && ['/core/verification-worker.js', '/core/vendor/acorn.js'].includes(url.pathname)
    && ['x', 'zero'].includes(url.searchParams.get('surface'))
    ? url.searchParams.get('surface') : null;
}

async function resolveRequestInstanceId(event, request, url) {
  const direct = getInstanceIdFromUrl(url?.href || url);
  if (direct) return direct;
  // For these exact verifier URLs, an explicit lab surface with no named
  // instance means its default VFS. Never discover another open window's code.
  if (getExplicitVerifierSurface(url)) return null;

  const referrerId = getInstanceIdFromUrl(request?.referrer);
  if (referrerId) return referrerId;

  const clientId = event.clientId || event.resultingClientId;
  const mapped = clientId ? sanitizeInstanceId(clientInstanceMap.get(clientId)) : null;
  if (mapped) return mapped;

  if (!clientId) return null;

  try {
    const client = await self.clients.get(clientId);
    const clientInstanceId = getInstanceIdFromUrl(client?.url);
    if (clientInstanceId) return clientInstanceId;
  } catch {
    // Fall through to same-origin window discovery.
  }

  try {
    const clients = await self.clients.matchAll({
      type: 'window',
      includeUncontrolled: true
    });
    const instanceIds = new Set();
    for (const client of clients) {
      const clientInstanceId = getInstanceIdFromUrl(client?.url);
      if (clientInstanceId) {
        instanceIds.add(clientInstanceId);
      }
    }
    if (instanceIds.size === 1) {
      return Array.from(instanceIds)[0];
    }
  } catch {
    return null;
  }

  return null;
}

async function resolveRequestSurfaceId(event, request, url) {
  // A classic verifier's importScripts request has a worker client, not the
  // initiating window. Carry only its explicit lab namespace to parser loads.
  const verifierSurface = getExplicitVerifierSurface(url);
  if (verifierSurface) return verifierSurface;
  const directPath = getUrlPath(url?.href || url);
  if (directPath && isLabRuntimeRoutePath(directPath)) {
    return getSurfaceIdFromUrl(url?.href || url);
  }

  const referrerPath = getUrlPath(request?.referrer);
  if (referrerPath && isLabRuntimeRoutePath(referrerPath)) {
    return getSurfaceIdFromUrl(request.referrer);
  }

  const clientId = event.clientId || event.resultingClientId;
  const mapped = clientId ? clientSurfaceMap.get(clientId) : null;
  if (mapped) return normalizeSurfaceId(mapped);
  if (!clientId) return DEFAULT_SURFACE_ID;

  try {
    const client = await self.clients.get(clientId);
    if (client?.url) return getSurfaceIdFromUrl(client.url);
  } catch {
    return DEFAULT_SURFACE_ID;
  }

  return DEFAULT_SURFACE_ID;
}

async function openVFS(dbName) {
  if (vfsDBMap.has(dbName)) return vfsDBMap.get(dbName);

  if (vfsDBOpening.has(dbName)) {
    return vfsDBOpening.get(dbName);
  }

  const pending = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      vfsDBOpening.delete(dbName);
      reject(new Error('VFS DB open timed out in service worker'));
    }, 5000);

    const request = indexedDB.open(dbName, 1);

    request.onerror = () => {
      clearTimeout(timeout);
      vfsDBOpening.delete(dbName);
      reject(request.error);
    };

    request.onblocked = () => {
      clearTimeout(timeout);
      vfsDBOpening.delete(dbName);
      reject(new Error('VFS DB blocked'));
    };

    request.onsuccess = () => {
      clearTimeout(timeout);
      const db = request.result;
      vfsDBMap.set(dbName, db);
      vfsDBOpening.delete(dbName);

      // Handle database close events (e.g., when deleted elsewhere)
      db.onclose = () => {
        vfsDBMap.delete(dbName);
      };

      db.onversionchange = () => {
        db.close();
        vfsDBMap.delete(dbName);
      };

      resolve(db);
    };

    request.onupgradeneeded = (event) => {
      const db = event.target.result;
      if (!db.objectStoreNames.contains(VFS_STORE_NAME)) {
        db.createObjectStore(VFS_STORE_NAME, { keyPath: 'path' });
      }
    };
  });

  vfsDBOpening.set(dbName, pending);
  return pending;
}

function closeVFS(dbName = null) {
  if (dbName) {
    vfsDBMap.get(dbName)?.close();
    vfsDBMap.delete(dbName);
    return;
  }

  for (const [name, db] of vfsDBMap.entries()) {
    db.close();
    vfsDBMap.delete(name);
  }
}

function shouldFallbackToNetwork(path) {
  if (['/core/verification-worker.js', '/core/vendor/acorn.js'].includes(path)) return false;
  return NETWORK_FALLBACK_PATHS.has(path)
    || NETWORK_FALLBACK_PREFIXES.some((prefix) => path.startsWith(prefix));
}

function getSelfMirrorSourcePath(path) {
  const match = SELF_MIRROR_SOURCE_PREFIXES.find((entry) => path.startsWith(entry.targetPrefix));
  if (!match) return null;
  return `${match.sourcePrefix}${path.slice(match.targetPrefix.length)}`;
}

async function readFromVFSWithMirrorFallback(path, dbName) {
  const content = await readFromVFS(path, dbName);
  if (content !== null) {
    return { content, path, mirrorFallback: false };
  }

  // Image modules are stored under their owned /self paths, while relative UI
  // imports use /image URLs. Resolve the declared alias within VFS, not network.
  const sourcePath = path.startsWith('/image/')
    ? `/self${path}` : getSelfMirrorSourcePath(path);
  if (!sourcePath || sourcePath === path) return null;
  const sourceContent = await readFromVFS(sourcePath, dbName);
  if (sourceContent === null) return null;
  return {
    content: sourceContent,
    path,
    sourcePath,
    mirrorFallback: true
  };
}

function rewriteModuleImports(content, requestUrl, instanceId, dbName, vfsPath) {
  if (!requestUrl.pathname.endsWith('.js') && !requestUrl.pathname.endsWith('.mjs')) {
    return content;
  }

  const version = requestUrl.searchParams.get('v')
    || getInvalidationToken(dbName, vfsPath)
    || getInvalidationToken(dbName, '*');
  if (!version) return content;

  const rewriter = self.REPLOID_IMPORT_REWRITE;
  if (!rewriter?.rewriteModuleImports) return content;

  return rewriter.rewriteModuleImports(content, {
    baseUrl: requestUrl,
    origin: self.location.origin,
    version,
    instanceId,
    instanceParam: INSTANCE_QUERY_PARAM
  });
}

// Read file from VFS
async function readFromVFS(path, dbName) {
  const db = await openVFS(dbName);

  return new Promise((resolve, reject) => {
    const tx = db.transaction(VFS_STORE_NAME, 'readonly');
    const store = tx.objectStore(VFS_STORE_NAME);
    const request = store.get(path);

    request.onsuccess = () => {
      if (request.result && request.result.content) {
        resolve(request.result.content);
      } else {
        resolve(null);
      }
    };

    request.onerror = () => reject(request.error);
  });
}

// Service Worker installation
self.addEventListener('install', (event) => {
  console.log('[SW] Installing module loader...');
  self.skipWaiting(); // Activate immediately
});

// Service Worker activation
self.addEventListener('activate', (event) => {
  console.log('[SW] Activating module loader...');
  event.waitUntil(self.clients.claim()); // Take control immediately
});

// Intercept fetch requests
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  // Project compatibility imports onto the same declared source URL. Lab
  // images include this library closure in their own VFS and export.
  if (url.origin === self.location.origin && /^\/self\/vendor\/(?:reploid|engine-doppler)\//.test(url.pathname)) {
    const target = new URL(url.href);
    target.pathname = url.pathname.slice('/self'.length);
    event.respondWith(Promise.resolve(Response.redirect(target.href, 307)));
    return;
  }

  if (!shouldHandleLabRuntimeFetch(event.request, url)) {
    return;
  }

  // Skip reserved paths that should bypass the VFS loader.
  if (
    url.pathname === '/doppler'
    || url.pathname.startsWith('/doppler/')
    || url.pathname === '/proto'
    || url.pathname.startsWith('/proto/')
    || url.pathname === '/dr'
    || url.pathname.startsWith('/dr/')
  ) {
    return;
  }

  // Skip boot loader and other network-only entrypoints.
  if (
    url.pathname === '/entry/seed-vfs.js'
    || url.pathname === '/app.js'
    || url.pathname === '/config/boot-seed.js'
  ) {
    return;
  }

  // Keep the cold-boot nucleus on an immutable network path so an empty VFS
  // can still hydrate itself from the canonical /self namespace.
  if (SELF_BOOTSTRAP_PATHS.has(url.pathname)
    && !(url.pathname.startsWith('/zero/') && url.searchParams.get('v'))) {
    return;
  }

  if (!VERIFIER_ASSETS.has(url.pathname) && url.searchParams.get('bootstrapper') === '1') {
    return;
  }

  // Allow explicit bypass for VFS seeding and diagnostics.
  if (!VERIFIER_ASSETS.has(url.pathname) && event.request.headers.get('x-reploid-vfs-bypass') === '1') {
    return;
  }

  // Configurable extensions
  const VFS_EXTENSIONS = ['.js', '.json', '.wgsl', '.md', '.css', '.html'];
  if (!VFS_EXTENSIONS.some(ext => url.pathname.endsWith(ext))) {
    return; // Let browser handle other requests
  }

  // Only intercept requests from our origin
  if (url.origin !== self.location.origin) {
    return;
  }

  event.respondWith(handleModuleRequest(event.request, url, event));
});

async function handleModuleRequest(request, url, event) {
  const pathname = url.pathname;
  const [instanceId, surfaceId] = await Promise.all([
    resolveRequestInstanceId(event, request, url),
    resolveRequestSurfaceId(event, request, url)
  ]);
  const dbName = getVfsDbName(instanceId, surfaceId);

  // Convert URL path to VFS path
  let vfsPath = VERIFIER_ASSETS.get(pathname)?.path || pathname;
  if (vfsPath.startsWith('/reploid/')) {
    vfsPath = vfsPath.substring(8); // Remove /reploid prefix
  }
  if (!vfsPath.startsWith('/')) {
    vfsPath = '/' + vfsPath;
  }

  // Only log module requests for debugging (reduce verbosity)
  const shouldLog = false; // Set to true for debugging module loading
  if (shouldLog) console.log(`[SW] Module request: ${pathname} -> VFS: ${vfsPath}`);

  try {
    const vfsResult = await readFromVFSWithMirrorFallback(vfsPath, dbName);
    const content = vfsResult?.content ?? null;

    if (content !== null) {
      if (shouldLog) console.log(`[SW] Serving from VFS: ${vfsPath}`);
      const getMimeType = (path) => {
        if (path.endsWith('.json')) return 'application/json; charset=utf-8';
        if (path.endsWith('.wgsl') || path.endsWith('.md')) return 'text/plain; charset=utf-8';
        if (path.endsWith('.css')) return 'text/css; charset=utf-8';
        if (path.endsWith('.html')) return 'text/html; charset=utf-8';
        return 'application/javascript; charset=utf-8';
      };

      const responseContent = rewriteModuleImports(content, url, instanceId, dbName, vfsPath);
      return new Response(responseContent, {
        status: 200,
        headers: {
          'Content-Type': getMimeType(vfsPath),
          'X-VFS-Source': 'true',
          ...(vfsResult.mirrorFallback ? { 'X-VFS-Mirror-Fallback': vfsResult.sourcePath } : {}),
          'Cache-Control': 'no-cache',
          'Access-Control-Allow-Origin': '*'
        }
      });
    }

    // Doppler is served as its own static app under /doppler/ and is not part of the
    // Reploid VFS hydration by default. If it's not present in VFS, fall back to network.
    if (vfsPath.startsWith('/doppler/')) {
      return fetch(request);
    }

    if (vfsPath.startsWith('/boot-helpers/')) {
      return fetch(request);
    }

    if (shouldFallbackToNetwork(vfsPath)) {
      return fetch(request);
    }

    // Missing application mirrors may use only the same canonical dependencies
    // already allowed on the public browser tree. Redirect so relative imports
    // resolve from that source URL; preserve version and instance parameters.
    const sourcePath = getSelfMirrorSourcePath(vfsPath);
    if (sourcePath && shouldFallbackToNetwork(sourcePath)) {
      const sourceUrl = new URL(url.href);
      sourceUrl.pathname = sourcePath;
      return Response.redirect(sourceUrl.href, 307);
    }

    // First-load behavior: the SW can control the page before the VFS is hydrated.
    // For non-JS assets (especially CSS), fall back to network instead of returning
    // a JS "throw" payload with 404, which breaks boot styling.
    if (!pathname.endsWith('.js')) {
      return fetch(request);
    }

    console.error(`[SW] Missing module in VFS: ${vfsPath}`);
    return new Response(`// Missing module in VFS: ${vfsPath}\nthrow new Error('Module missing in VFS: ${vfsPath}');`, {
      status: 404,
      headers: {
        'Content-Type': 'application/javascript; charset=utf-8',
        'X-VFS-Miss': 'true'
      }
    });
  } catch (error) {
    console.error(`[SW] Error loading module ${vfsPath}:`, error);
    return new Response(`// Module load failed: ${vfsPath}\nconsole.error('Failed to load module from VFS');`, {
      status: 500,
      headers: { 'Content-Type': 'application/javascript; charset=utf-8' }
    });
  }
}

// Handle messages from main thread
self.addEventListener('message', (event) => {
  const { type, data } = event.data || {};
  if (!type) return;

  switch (type) {
    case 'REGISTER_INSTANCE': {
      const instanceId = sanitizeInstanceId(data?.instanceId);
      const surfaceId = normalizeSurfaceId(data?.surfaceId);
      const clientId = event.source?.id;
      const registered = !!(instanceId && clientId);
      if (instanceId && clientId) {
        clientInstanceMap.set(clientId, instanceId);
        clientSurfaceMap.set(clientId, surfaceId);
      }
      if (event.ports[0]) event.ports[0].postMessage({ success: registered });
      break;
    }

    case 'INVALIDATE_MODULE': {
      // Clear cache for specific module to force reload
      const instanceId = sanitizeInstanceId(data?.instanceId);
      const dbName = getVfsDbName(instanceId, data?.surfaceId);
      const path = typeof data?.path === 'string' ? data.path : null;
      const token = markInvalidated(dbName, path);
      console.log(`[SW] Invalidating module cache: ${path || '*'} (${dbName})`);
      caches.delete(CACHE_NAME).catch(() => {});
      if (event.ports[0]) event.ports[0].postMessage({ success: true, token });
      break;
    }

    case 'INVALIDATE_ALL': {
      // Clear all module caches
      const instanceId = sanitizeInstanceId(data?.instanceId);
      const dbName = getVfsDbName(instanceId, data?.surfaceId);
      const token = markInvalidated(dbName, null);
      console.log('[SW] Invalidating all module caches');
      caches.delete(CACHE_NAME).catch(() => {});
      if (event.ports[0]) event.ports[0].postMessage({ success: true, token });
      break;
    }

    case 'CLOSE_VFS':
      // Close VFS connection before database deletion
      console.log('[SW] Received CLOSE_VFS request');
      closeVFS();
      if (event.ports[0]) event.ports[0].postMessage({ success: true });
      break;

    case 'PING':
      // Health check
      if (event.ports[0]) event.ports[0].postMessage({ pong: true, timestamp: Date.now() });
      break;

    default:
      console.warn(`[SW] Unknown message type: ${type}`);
  }
});
