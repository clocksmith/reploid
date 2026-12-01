/**
 * @fileoverview Self-owned VFS seeding entry.
 */

import { SELF_BOOT_SPEC, toSourceWebPath } from '../boot-spec.js';
import { getRuntimeSelfMirrorsByBootProfile } from '../lab/profiles.js';
import { normalizeVfsPath } from '../lab/mirrors.js';
import { VFS_BYPASS_HEADER } from '../config/vfs-policy.js';
import {
  getCurrentReploidInstanceId,
  getCurrentReploidSessionStorage as getScopedSessionStorage,
  getCurrentReploidStorage as getScopedLocalStorage,
  getSurfaceIdFromUrl
} from '../../shared/instance.js';
import { renderBootErrorShell } from '../../shared/ui/poolday-primitives.js';
import {
  loadVfsManifest,
  seedVfsFromManifest,
  readVfsFile,
  writeVfsFile,
  ensureVfsFileMirrors,
  pruneVfsStoreToPaths
} from './vfs-bootstrap.js';
import {
  getBootSeedProfile,
  getBootSourceManifest,
  isLockedHomeBootProfile,
  pickBootSeedFiles,
  shouldAwaitFullManifestBeforeStart,
  shouldHydrateFullManifest
} from '../config/boot-seed.js';

const log = (...args) => console.log('[Bootstrap]', ...args);
const warn = (...args) => console.warn('[Bootstrap]', ...args);
const error = (...args) => console.error('[Bootstrap]', ...args);
const BOOTSTRAP_STATUS_ID = 'bootstrap-status-copy';
const BOOTSTRAP_PROGRESS_ID = 'bootstrap-progress-copy';
const BOOTSTRAP_PROGRESS_BAR_ID = 'bootstrap-progress-bar';
const BOOTSTRAP_STAGE_COPY = Object.freeze({
  starting: 'Preparing browser substrate.',
  service_worker: 'Preparing service worker.',
  'service_worker:register': 'Registering service worker.',
  'service_worker:ready': 'Waiting for service worker readiness.',
  'service_worker:control': 'Checking service worker control.',
  version_recovery: 'Refreshing stale boot substrate.',
  vfs_version: 'Checking VFS version.',
  manifest: 'Loading VFS manifest.',
  seed_boot: 'Seeding the minimal boot payload.',
  seed_background: 'Scheduling the full VFS hydration.',
  start_app: 'Loading the boot interface.',
  ready: 'Boot interface ready.'
});

const renderBootstrapLoading = () => {
  const wizardContainer = document.getElementById('wizard-container');
  if (!wizardContainer) return;
  wizardContainer.style.display = 'block';
  wizardContainer.innerHTML = `
    <div class="wizard-sections wizard-sections-home">
      <div class="wizard-step wizard-stage-placeholder">
        <div class="goal-header">
          <h2 class="type-h1">Booting Reploid</h2>
          <p class="type-caption" id="${BOOTSTRAP_STATUS_ID}">${BOOTSTRAP_STAGE_COPY.starting}</p>
          <div class="bootstrap-progress" aria-live="polite">
            <div class="bootstrap-progress-track">
              <div class="bootstrap-progress-bar" id="${BOOTSTRAP_PROGRESS_BAR_ID}" style="width: 0%"></div>
            </div>
            <p class="type-caption" id="${BOOTSTRAP_PROGRESS_ID}"></p>
          </div>
        </div>
      </div>
    </div>
  `;
};

const prepareBootstrapVisibility = (bootProfile, options = {}) => {
  const { quiet = false } = options;
  const wizardContainer = document.getElementById('wizard-container');
  if (!wizardContainer) return;
  if (!isLockedHomeBootProfile(bootProfile)) {
    renderBootstrapLoading();
    return;
  }

  if (quiet) return;

  // Locked routes (/zero, /x): keep wizard-container empty/hidden (boot contract: no
  // wizard content before mirror:done). Show a minimal progress indicator in #app
  // instead so the viewport is never blank during VFS hydration.
  wizardContainer.style.display = 'none';
  wizardContainer.replaceChildren();

  const appEl = document.getElementById('app');
  if (appEl) {
    const title = bootProfile === 'x_home' ? 'X' : 'Zero';
    appEl.innerHTML = `
      <section id="boot-vfs-progress" class="pool-home boot-vfs-loader" data-boot-loading>
        <div class="pool-card pool-stack pool-gap-sm pool-page-main">
          <div class="pool-row pool-gap-sm">
            <span class="pool-spinner-host" role="status">
              <span class="pool-spinner" aria-hidden="true"></span>
              <span class="pool-visually-hidden">Preparing ${title}</span>
            </span>
            <h1 class="pool-heading">${title}</h1>
          </div>
          <p class="pool-status-line pool-muted" id="${BOOTSTRAP_STATUS_ID}" role="status">${BOOTSTRAP_STAGE_COPY.starting}</p>
          <progress class="pool-progress pool-progress-line" id="${BOOTSTRAP_PROGRESS_BAR_ID}" aria-label="${title} hydration progress" value="0" max="100"></progress>
          <p class="pool-caption pool-muted" id="${BOOTSTRAP_PROGRESS_ID}"></p>
        </div>
      </section>
    `;
  }
};

const setBootstrapStage = (stage) => {
  if (typeof window !== 'undefined') {
    window.REPLOID_BOOTSTRAP_STAGE = stage;
  }
  const statusEl = document.getElementById(BOOTSTRAP_STATUS_ID);
  if (statusEl) {
    statusEl.textContent = BOOTSTRAP_STAGE_COPY[stage] || stage;
  }
};

const setBootstrapProgress = (progress = {}) => {
  if (typeof window !== 'undefined') {
    window.REPLOID_BOOTSTRAP_PROGRESS = progress;
  }
  const total = Number(progress.total || 0);
  const current = Number(progress.current ?? progress.written ?? progress.fetched ?? 0);
  const percent = total > 0 ? Math.max(0, Math.min(100, Math.round((current / total) * 100))) : 0;
  const label = progress.label || '';
  const progressEl = document.getElementById(BOOTSTRAP_PROGRESS_ID);
  const barEl = document.getElementById(BOOTSTRAP_PROGRESS_BAR_ID);
  if (progressEl) {
    progressEl.textContent = label;
  }
  if (barEl) {
    if (barEl.tagName === 'PROGRESS') {
      barEl.value = percent;
      barEl.max = 100;
    } else {
      barEl.style.width = `${percent}%`;
    }
  }
};

const scheduleIdle = (fn) => {
  if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
    return new Promise((resolve) => {
      window.requestIdleCallback(() => resolve(fn()), { timeout: 1500 });
    });
  }
  return new Promise((resolve) => setTimeout(() => resolve(fn()), 0));
};

const renderBootstrapError = (err) => {
  error('Boot failed:', err);
  const bootProfile = getBootSeedProfile();
  if (isLockedHomeBootProfile(bootProfile)) {
    const appEl = document.getElementById('app') || document.body;
    renderBootErrorShell(appEl, {
      title: bootProfile === 'x_home' ? 'X' : 'Zero',
      message: `Bootstrap failed: ${err?.message || err}`,
      onRetry: () => window.location.reload()
    });
    return;
  }
  const wizardContainer = document.getElementById('wizard-container');
  if (wizardContainer) {
    wizardContainer.style.display = 'block';
  }
  const container = wizardContainer || document.body;
  const box = document.createElement('div');
  box.className = 'error-ui border-error';
  const header = document.createElement('div');
  header.className = 'error-ui-header';
  header.textContent = 'Bootstrap failed';
  const message = document.createElement('div');
  message.className = 'error-ui-message';
  message.textContent = err?.message || err;
  box.appendChild(header);
  box.appendChild(message);
  container.appendChild(box);
};

const loadStartApp = async () => {
  const bootProfile = getBootSeedProfile();
  const useSelfOwnedLauncher = bootProfile === 'pool_home'
    || bootProfile === 'reploid_home'
    || bootProfile === 'substrate_console';
  const primaryStartEntry = useSelfOwnedLauncher
    ? SELF_BOOT_SPEC.host.reploidStartEntry || SELF_BOOT_SPEC.host.startEntry
    : SELF_BOOT_SPEC.host.startEntry;
  const buildCandidateUrl = (path) => {
    const url = new URL(path, window.location.origin);
    const currentParams = new URLSearchParams(window.location.search);
    currentParams.forEach((value, key) => {
      if (!url.searchParams.has(key)) {
        url.searchParams.set(key, value);
      }
    });
    if (typeof window !== 'undefined' && window.REPLOID_VFS_VERSION) {
      url.searchParams.set('v', window.REPLOID_VFS_VERSION);
    }
    url.searchParams.set('bootstrapper', '1');
    return url.toString();
  };
  const candidates = [
    toSourceWebPath(primaryStartEntry),
    '/entry/start-app.js'
  ];
  let lastError = null;

  for (const path of candidates) {
    try {
      return await import(buildCandidateUrl(path));
    } catch (err) {
      lastError = err;
    }
  }

  throw lastError || new Error('Failed to load start-app.js');
};

const SW_CONTROL_RELOAD_KEY = 'REPLOID_SW_CONTROL_RELOAD';
const NETWORK_VERSION_RELOAD_KEY = 'REPLOID_NETWORK_VERSION_RELOAD';
const VFS_VERSION_KEY = 'REPLOID_VFS_VERSION';
const SW_CONTROL_WAIT_MS = 1500;
const SW_READY_WAIT_MS = 3000;
const SW_REGISTER_WAIT_MS = 3000;
const SW_INSTANCE_REGISTER_ACK_MS = 1000;
const SERVICE_WORKER_BOOT_PROFILES = new Set(['zero_home', 'x_home']);
const SERVICE_WORKER_SCOPE_BY_BOOT_PROFILE = Object.freeze({
  zero_home: '/zero',
  x_home: '/x'
});
const LEGACY_ROOT_SERVICE_WORKER_SCOPE = '/';
const SW_LEGACY_ROOT_RELEASE_RELOAD_KEY = 'REPLOID_SW_LEGACY_ROOT_RELEASE_RELOAD';
const BOOT_SEED_READY_PREFIX = 'REPLOID_BOOT_SEED_READY';
const FULL_SEED_READY_PREFIX = 'REPLOID_FULL_SEED_READY';
const WARM_BOOT_PROBE_PATHS = Object.freeze([
  '/self/boot-spec.js',
  '/self/host/start-app.js',
  '/lab/profiles.js',
  '/lab/mirrors.js',
  '/config/boot-seed.js'
]);

const shouldUseServiceWorkerForBoot = (bootProfile) => SERVICE_WORKER_BOOT_PROFILES.has(bootProfile);

const normalizeServiceWorkerScopePath = (value = '/') => {
  const normalized = String(value || '/').replace(/\/+$/, '') || '/';
  return normalized;
};

const getServiceWorkerScopeForBoot = (bootProfile) => SERVICE_WORKER_SCOPE_BY_BOOT_PROFILE[bootProfile] || null;

const getExpectedBuildVersion = () => (
  (typeof window !== 'undefined' && window.REPLOID_BUILD_VERSION)
    ? String(window.REPLOID_BUILD_VERSION)
    : null
);

const getRegistrationScopePath = (registration) => {
  try {
    const scopeUrl = new URL(registration.scope);
    if (scopeUrl.origin !== window.location.origin) return null;
    return normalizeServiceWorkerScopePath(scopeUrl.pathname);
  } catch {
    return null;
  }
};

const isRegistrationActiveController = (registration) => {
  const controller = navigator.serviceWorker?.controller;
  return !!controller && registration?.active === controller;
};

const releaseLegacyRootServiceWorkers = async () => {
  if (!('serviceWorker' in navigator)) return false;
  const registrations = await navigator.serviceWorker.getRegistrations();
  const rootRegistrations = registrations.filter(
    (registration) => getRegistrationScopePath(registration) === LEGACY_ROOT_SERVICE_WORKER_SCOPE
  );
  if (rootRegistrations.length === 0) return false;
  const controlsCurrentPage = rootRegistrations.some(isRegistrationActiveController);
  await Promise.all(rootRegistrations.map((registration) => registration.unregister()));
  return controlsCurrentPage;
};

const releaseBootServiceWorkers = async (bootProfile) => {
  if (!('serviceWorker' in navigator)) return false;
  const targetScopes = [
    LEGACY_ROOT_SERVICE_WORKER_SCOPE,
    getServiceWorkerScopeForBoot(bootProfile)
  ]
    .filter(Boolean)
    .map(normalizeServiceWorkerScopePath);
  const scopeSet = new Set(targetScopes);
  const registrations = await navigator.serviceWorker.getRegistrations();
  const bootRegistrations = registrations.filter((registration) => {
    const scopePath = getRegistrationScopePath(registration);
    return scopePath && scopeSet.has(scopePath);
  });
  if (bootRegistrations.length === 0) return false;
  const controlsCurrentPage = bootRegistrations.some(isRegistrationActiveController);
  await Promise.all(bootRegistrations.map((registration) => registration.unregister()));
  return controlsCurrentPage;
};

const getExpectedVfsVersion = () => (
  (typeof window !== 'undefined' && window.REPLOID_VFS_VERSION)
    ? String(window.REPLOID_VFS_VERSION)
    : 'unversioned'
);

const getSeedReadyKey = (prefix, bootProfile) => `${prefix}:${bootProfile}:${getExpectedVfsVersion()}`;

const isSeedReady = (prefix, bootProfile) => (
  getScopedLocalStorage().getItem(getSeedReadyKey(prefix, bootProfile)) === 'true'
);

const markSeedReady = (prefix, bootProfile) => {
  getScopedLocalStorage().setItem(getSeedReadyKey(prefix, bootProfile), 'true');
};

const isLikelyWarmBoot = (bootProfile) => {
  if (!isLockedHomeBootProfile(bootProfile)) return false;
  const expected = getExpectedVfsVersion();
  const storage = getScopedLocalStorage();
  if (expected !== 'unversioned' && storage.getItem(VFS_VERSION_KEY) !== expected) return false;
  return isSeedReady(BOOT_SEED_READY_PREFIX, bootProfile);
};

const hasWarmBootProbeFiles = async (bootProfile, runtimeSelfMirrors = [], bootFiles = []) => {
  if (!isLikelyWarmBoot(bootProfile)) return false;
  const probePaths = [
    ...WARM_BOOT_PROBE_PATHS,
    ...bootFiles.map(path => normalizeVfsPath(path)),
    ...runtimeSelfMirrors.map((mirror) => mirror.targetPath)
  ].filter(Boolean);
  const uniquePaths = [...new Set(probePaths)];
  for (const path of uniquePaths) {
    const content = await readVfsFile(path);
    if (content === null) return false;
  }
  return true;
};

const waitForServiceWorkerRegister = async (url, options = {}, timeoutMs = SW_REGISTER_WAIT_MS) => new Promise((resolve) => {
  let settled = false;

  const finish = (value) => {
    if (settled) return;
    settled = true;
    clearTimeout(timeoutId);
    resolve(value);
  };

  const timeoutId = setTimeout(() => finish(null), timeoutMs);

  navigator.serviceWorker.register(url, options)
    .then((registration) => finish(registration))
    .catch(() => finish(null));
});

const waitForServiceWorkerReady = async (timeoutMs = SW_READY_WAIT_MS) => {
  if (!('serviceWorker' in navigator)) return false;

  return new Promise((resolve) => {
    let settled = false;

    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutId);
      resolve(value);
    };

    const timeoutId = setTimeout(() => finish(false), timeoutMs);

    navigator.serviceWorker.ready
      .then(() => finish(true))
      .catch(() => finish(false));
  });
};

const waitForServiceWorkerControl = async (timeoutMs = SW_CONTROL_WAIT_MS) => {
  if (navigator.serviceWorker.controller) return true;

  return new Promise((resolve) => {
    let settled = false;

    const finish = (value) => {
      if (settled) return;
      settled = true;
      navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange);
      clearTimeout(timeoutId);
      resolve(value);
    };

    const onControllerChange = () => {
      finish(!!navigator.serviceWorker.controller);
    };

    const timeoutId = setTimeout(() => {
      finish(!!navigator.serviceWorker.controller);
    }, timeoutMs);

    navigator.serviceWorker.addEventListener('controllerchange', onControllerChange);
  });
};

const postServiceWorkerMessageWithAck = (target, message, timeoutMs = SW_INSTANCE_REGISTER_ACK_MS) => new Promise((resolve) => {
  if (!target || typeof MessageChannel === 'undefined') {
    resolve(false);
    return;
  }

  const channel = new MessageChannel();
  let settled = false;
  const finish = (value) => {
    if (settled) return;
    settled = true;
    clearTimeout(timeoutId);
    channel.port1.onmessage = null;
    channel.port1.close();
    try {
      channel.port2.close();
    } catch {
      // The worker owns port2 after transfer in browsers that detach it.
    }
    resolve(value);
  };

  const timeoutId = setTimeout(() => finish(false), timeoutMs);
  channel.port1.onmessage = (event) => {
    finish(event.data?.success === true);
  };

  try {
    target.postMessage(message, [channel.port2]);
  } catch {
    finish(false);
  }
});

const registerServiceWorkerInstance = async () => {
  if (!('serviceWorker' in navigator)) return false;
  const instanceId = getCurrentReploidInstanceId();
  if (!instanceId) return false;

  const message = {
    type: 'REGISTER_INSTANCE',
    data: {
      instanceId,
      surfaceId: getSurfaceIdFromUrl()
    }
  };
  const controller = navigator.serviceWorker.controller;
  if (controller) {
    const controllerAcked = await postServiceWorkerMessageWithAck(controller, message);
    if (controllerAcked) return true;
  }

  try {
    const registration = await navigator.serviceWorker.ready;
    if (registration?.active && registration.active !== controller) {
      return await postServiceWorkerMessageWithAck(registration.active, message);
    }
  } catch {
    // Service worker readiness is already handled by ensureServiceWorker.
  }

  return false;
};

const ensureServiceWorker = async () => {
  if (!('serviceWorker' in navigator)) {
    window.REPLOID_SW_CONTROLLED = false;
    window.REPLOID_SW_DEGRADED = true;
    warn('Service workers are unavailable. Continuing with network-backed bootstrap.');
    return null;
  }
  const bootProfile = getBootSeedProfile();
  const serviceWorkerScope = getServiceWorkerScopeForBoot(bootProfile);
  const scopedSessionStorage = getScopedSessionStorage();
  const legacyRootControlled = await releaseLegacyRootServiceWorkers();
  if (legacyRootControlled) {
    const hasReloaded = scopedSessionStorage.getItem(SW_LEGACY_ROOT_RELEASE_RELOAD_KEY, { legacyFallback: false }) === 'true';
    if (!hasReloaded) {
      scopedSessionStorage.setItem(SW_LEGACY_ROOT_RELEASE_RELOAD_KEY, 'true');
      warn('Reloading to release legacy root service worker control');
      window.location.reload();
      return new Promise(() => {});
    }
  }
  scopedSessionStorage.removeItem(SW_LEGACY_ROOT_RELEASE_RELOAD_KEY);
  setBootstrapStage('service_worker:register');
  const version = (typeof window !== 'undefined' && window.REPLOID_SW_VERSION)
    ? window.REPLOID_SW_VERSION
    : null;
  const serviceWorkerEntry = SELF_BOOT_SPEC.host.serviceWorkerBootstrapEntry || SELF_BOOT_SPEC.host.serviceWorkerEntry;
  const swUrl = version
    ? `${serviceWorkerEntry}?v=${encodeURIComponent(version)}`
    : serviceWorkerEntry;
  const reg = await waitForServiceWorkerRegister(swUrl, { scope: serviceWorkerScope });
  if (!reg) {
    window.REPLOID_SW_CONTROLLED = false;
    window.REPLOID_SW_DEGRADED = true;
    warn('Service worker registration timed out. Continuing with network-backed bootstrap; VFS hot-reload may require a later refresh.');
    return null;
  }
  setBootstrapStage('service_worker:ready');
  const ready = await waitForServiceWorkerReady();
  if (!ready) {
    warn('Service worker readiness timed out. Continuing while checking for control.');
  }
  setBootstrapStage('service_worker:control');
  const hasController = await waitForServiceWorkerControl();
  window.REPLOID_SW_CONTROLLED = hasController;

  if (!hasController) {
    const hasReloaded = scopedSessionStorage.getItem(SW_CONTROL_RELOAD_KEY, { legacyFallback: false }) === 'true';
    if (!hasReloaded) {
      scopedSessionStorage.setItem(SW_CONTROL_RELOAD_KEY, 'true');
      warn('Reloading to allow service worker control');
      window.location.reload();
      return new Promise(() => {});
    }
    scopedSessionStorage.removeItem(SW_CONTROL_RELOAD_KEY);
    window.REPLOID_SW_DEGRADED = true;
    warn('Service worker is active but not controlling this page. Continuing with network-backed bootstrap; VFS hot-reload may require a later refresh.');
    return reg;
  }
  scopedSessionStorage.removeItem(SW_CONTROL_RELOAD_KEY);
  const registeredInstance = await registerServiceWorkerInstance();
  if (!registeredInstance) {
    warn('Service worker instance registration was not acknowledged. Continuing with query/referrer instance resolution.');
  }
  return reg;
};

const ensureVfsVersion = async () => {
  const storage = getScopedLocalStorage();
  const expected = (typeof window !== 'undefined' && window.REPLOID_VFS_VERSION)
    ? window.REPLOID_VFS_VERSION
    : null;
  if (!expected) return false;
  const current = storage.getItem(VFS_VERSION_KEY);
  if (current === expected) return false;
  // A build is not permission to erase an agent's tools, work, or source.
  // Missing seed files are added below; existing bytes remain authoritative.
  storage.setItem(VFS_VERSION_KEY, expected);
  return false;
};

const shouldPreserveBootVfs = ({ bootProfile, vfsReset }) => {
  if (vfsReset) return false;
  if (
    bootProfile === 'reploid_home'
    || bootProfile === 'substrate_console'
    || bootProfile === 'zero_home'
    || bootProfile === 'x_home'
  ) return true;
  return getScopedLocalStorage().getItem('REPLOID_PRESERVE_ON_BOOT') === 'true';
};

const maybeFullReset = async () => {
  if (typeof window.shouldResetAll !== 'function') return;
  if (!window.shouldResetAll()) return;

  log('Full reset requested...');
  try {
    await window.performFullReset();
  } catch (err) {
    warn('Full reset failed:', err?.message || err);
  } finally {
    getScopedLocalStorage().setItem('REPLOID_RESET_ALL', 'false');
  }
};

const extractBuildVersionFromHtml = (html) => {
  const match = String(html || '').match(/REPLOID_BUILD_VERSION\s*=\s*['"]([^'"]+)['"]/);
  return match ? match[1] : null;
};

const fetchNetworkBuildVersion = async () => {
  if (typeof window === 'undefined' || typeof fetch !== 'function') return null;
  const url = new URL('/index.html', window.location.origin);
  url.searchParams.set('reploid-version-probe', Date.now().toString(36));
  const response = await fetch(url.toString(), {
    cache: 'no-store',
    headers: { [VFS_BYPASS_HEADER]: '1' }
  });
  if (!response.ok) return null;
  const html = await response.text();
  return extractBuildVersionFromHtml(html);
};

const recoverFromStaleNetworkVersion = async (bootProfile) => {
  const expected = getExpectedBuildVersion();
  if (!expected) return false;

  let networkVersion = null;
  try {
    networkVersion = await fetchNetworkBuildVersion();
  } catch (err) {
    warn('Build version preflight skipped:', err?.message || err);
    return false;
  }

  const scopedSessionStorage = getScopedSessionStorage();
  if (!networkVersion || networkVersion === expected) {
    scopedSessionStorage.removeItem(NETWORK_VERSION_RELOAD_KEY);
    return false;
  }

  const marker = `${expected}->${networkVersion}`;
  if (scopedSessionStorage.getItem(NETWORK_VERSION_RELOAD_KEY, { legacyFallback: false }) === marker) {
    warn(`Build version preflight still sees stale shell ${expected}; continuing after one recovery reload.`);
    return false;
  }

  setBootstrapStage('version_recovery');
  warn(`Refreshing stale boot substrate: loaded ${expected}, network has ${networkVersion}.`);
  scopedSessionStorage.setItem(NETWORK_VERSION_RELOAD_KEY, marker);
  // Release the stale shell without deleting the instance's live self.
  try {
    getScopedLocalStorage().removeItem(VFS_VERSION_KEY);
  } catch {
    // Storage wrappers may be unavailable in partially loaded shells.
  }
  try {
    await releaseBootServiceWorkers(bootProfile);
  } catch (err) {
    warn('Failed to release stale service worker during version recovery:', err?.message || err);
  }
  window.location.reload();
  return true;
};

(async () => {
  try {
    const bootProfile = getBootSeedProfile();
    prepareBootstrapVisibility(bootProfile, { quiet: isLikelyWarmBoot(bootProfile) });
    setBootstrapStage('starting');
    await maybeFullReset();
    if (await recoverFromStaleNetworkVersion(bootProfile)) {
      return new Promise(() => {});
    }

    setBootstrapStage('service_worker');
    if (shouldUseServiceWorkerForBoot(bootProfile)) {
      await ensureServiceWorker();
    } else {
      window.REPLOID_SW_CONTROLLED = false;
      window.REPLOID_SW_DEGRADED = false;
      log(`Skipping service worker for boot profile "${bootProfile}".`);
    }
    setBootstrapStage('vfs_version');
    const vfsReset = await ensureVfsVersion();

    setBootstrapStage('manifest');
    const { manifest, text } = await loadVfsManifest();
    const preserveOnBoot = shouldPreserveBootVfs({ bootProfile, vfsReset });
    const sourceManifest = getBootSourceManifest(bootProfile);
    // Capture before hydration installs the stock descriptor. Returning instances
    // keep their exact owned source, including legacy role metadata.
    const initializeSourceManifest = sourceManifest
      && await readVfsFile('/config/self-source-manifest.json') === null;
    const bootFiles = pickBootSeedFiles(manifest?.files || [], bootProfile);
    if (bootFiles.length === 0) {
      throw new Error('Boot seed manifest is empty');
    }
    const runtimeSelfMirrors = getRuntimeSelfMirrorsByBootProfile(bootProfile, manifest?.files || []);
    const bootVfsPaths = new Set(bootFiles.map((path) => normalizeVfsPath(path)));
    const bootRuntimeSelfMirrors = runtimeSelfMirrors.filter((mirror) => bootVfsPaths.has(mirror.sourcePath));
    const warmBootReady = !vfsReset && await hasWarmBootProbeFiles(bootProfile, runtimeSelfMirrors, bootFiles);
    const fullHydrationReady = warmBootReady && isSeedReady(FULL_SEED_READY_PREFIX, bootProfile);
    if (!warmBootReady) {
      prepareBootstrapVisibility(bootProfile);
    }
    const mirrorRuntimeSelf = (progressScope) => {
      if (runtimeSelfMirrors.length === 0) return null;
      return ensureVfsFileMirrors(runtimeSelfMirrors, {
        overwrite: !preserveOnBoot,
        logger: console,
        progressScope,
        onProgress: setBootstrapProgress
      });
    };

    const skipBootVfsPaths = new Set(bootFiles.map((p) => (p.startsWith('/') ? p : `/${p}`)));
    const scheduleFullSeed = () => scheduleIdle(async () => {
      try {
        log(`Background seeding full VFS set (${(manifest?.files || []).length} files)...`);
        const result = await seedVfsFromManifest(
          manifest,
          {
            preserveOnBoot,
            logger: console,
            manifestText: text,
            skipVfsPaths: skipBootVfsPaths,
            fetchConcurrency: 6,
            progressScope: 'full',
            progressLabel: 'Full VFS hydration',
            onProgress: setBootstrapProgress
          }
        );
        await mirrorRuntimeSelf('full');
        markSeedReady(FULL_SEED_READY_PREFIX, bootProfile);
        return result;
      } catch (e) {
        warn('Background VFS seed failed:', e?.message || e);
        throw e;
      }
    });

    if (warmBootReady) {
      log(`Using warm VFS boot profile "${bootProfile}" (${bootFiles.length} boot files already seeded).`);
      setBootstrapProgress({
        scope: 'boot',
        phase: 'warm',
        label: 'Warm VFS boot: boot payload already seeded.',
        total: bootFiles.length,
        current: bootFiles.length,
        written: 0,
        skipped: bootFiles.length
      });
    } else {
      log(`Seeding boot VFS set (${bootFiles.length} files)...`);
      setBootstrapStage('seed_boot');
      await seedVfsFromManifest(
        { files: bootFiles },
        {
          preserveOnBoot,
          logger: console,
          manifestText: sourceManifest ? JSON.stringify({ version: 1, files: bootFiles }) : text,
          fetchConcurrency: 16,
          progressScope: 'boot',
          progressLabel: 'Boot VFS seed',
          onProgress: setBootstrapProgress
        }
      );
      if (bootRuntimeSelfMirrors.length > 0) {
        await ensureVfsFileMirrors(bootRuntimeSelfMirrors, {
          overwrite: !preserveOnBoot,
          logger: console,
          progressScope: 'boot',
          onProgress: setBootstrapProgress
        });
        if (!preserveOnBoot) {
          await pruneVfsStoreToPaths([
            ...bootFiles.map((path) => (path.startsWith('/') ? path : `/${path}`)),
            ...bootRuntimeSelfMirrors.flatMap((mirror) => [mirror.sourcePath, mirror.targetPath])
          ], {
            logger: console
          });
        }
      }
      if (initializeSourceManifest) {
        await writeVfsFile('/config/self-source-manifest.json', JSON.stringify(sourceManifest));
      }
      markSeedReady(BOOT_SEED_READY_PREFIX, bootProfile);
    }

    if (shouldHydrateFullManifest(bootProfile)) {
      if (fullHydrationReady) {
        window.REPLOID_VFS_FULL_SEED_PROMISE = null;
        log(`Using warm full VFS profile "${bootProfile}"; full hydration already seeded.`);
      } else {
        // Locked route homes wait here so no runtime sees a partial VFS.
        // Other broad modes keep the promise for awaken-time gating.
        setBootstrapStage('seed_background');
        window.REPLOID_VFS_FULL_SEED_PROMISE = scheduleFullSeed();
        if (shouldAwaitFullManifestBeforeStart(bootProfile)) {
          await window.REPLOID_VFS_FULL_SEED_PROMISE;
        }
      }
    } else {
      window.REPLOID_VFS_FULL_SEED_PROMISE = null;
      log(`Skipping full VFS hydration for minimal boot profile "${bootProfile}".`);
    }

    log('Loading start-app.js from VFS...');
    setBootstrapStage('start_app');
    await loadStartApp();
    setBootstrapStage('ready');
  } catch (err) {
    setBootstrapStage(`error:${err?.message || err}`);
    renderBootstrapError(err);
  }
})();
