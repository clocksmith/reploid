import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { servedPathOf } from '../../server/browser-roots.js';
import { getRouteBootSpec } from '../../self/boot-spec.js';
import {
  BOOT_SEED_PROFILES,
  pickBootSeedFiles,
  shouldAwaitFullManifestBeforeStart,
  shouldHydrateFullManifest
} from '../../self/config/boot-seed.js';
import { AWAKEN_REQUIRED_MODULES } from '../../self/config/module-resolution.js';
import {
  getRouteModuleOverrides,
  resolveModules
} from '../../self/boot-helpers/config.js';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const manifestPath = path.resolve(__dirname, '../../self/config/vfs-manifest.json');
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
const genesisConfigPath = path.resolve(__dirname, '../../self/config/genesis-levels.json');
const genesisConfig = JSON.parse(readFileSync(genesisConfigPath, 'utf8'));
const moduleRegistryPath = path.resolve(__dirname, '../../self/config/module-registry.json');
const moduleRegistry = JSON.parse(readFileSync(moduleRegistryPath, 'utf8'));

describe('boot seed manifest', () => {
  it('includes the shared instance helper in the checked-in VFS manifest', () => {
    expect(manifest.files).toContain('self/instance.js');
  });

  it('hydrates self/instance.js and tabula-rasa contracts in the reploid home boot seed', () => {
    const bootFiles = pickBootSeedFiles(manifest.files, 'reploid_home');

    expect(bootFiles).toContain('self/host/start-reploid.js');
    expect(bootFiles).toContain('self/kernel/boot.js');
    expect(bootFiles).toContain('self/boot-spec.js');
    expect(bootFiles).not.toContain('self/dream-instance.js');
    expect(bootFiles).toContain('self/instance.js');
    expect(bootFiles).toContain('blueprints/tabula-rasa-runtime.json');
    expect(bootFiles).toContain('blueprints/blueprint-index-contract.json');
    expect(bootFiles).toContain('blueprints/tool-contract.json');
    expect(bootFiles).toContain('blueprints/promotion-contract.json');
    expect(bootFiles).not.toContain('blueprints/0x00007F-recursive-gepa-ring.json');
    expect(bootFiles).not.toContain('blueprints/rgr-dream-instance-manifest.json');
    expect(bootFiles).toContain('ui/reploid-home/index.js');
    expect(bootFiles).toContain('capabilities/communication/swarm-transport.js');
    expect(bootFiles).toContain('core/utils.js');
    expect(bootFiles).toContain('infrastructure/event-bus.js');
    expect(bootFiles).not.toContain('ui/boot-home/index.js');
    expect(bootFiles.some((file) => file.startsWith('ui/boot-wizard/'))).toBe(false);
  });

  it('skips full manifest hydration for locked and minimal home profiles', () => {
    expect(shouldHydrateFullManifest('reploid_home')).toBe(false);
    expect(shouldHydrateFullManifest('zero_home')).toBe(false);
    expect(shouldHydrateFullManifest('pool_home')).toBe(false);
    expect(shouldHydrateFullManifest('substrate_console')).toBe(false);
    expect(shouldHydrateFullManifest('x_home')).toBe(false);
    expect(shouldHydrateFullManifest('wizard')).toBe(true);
  });

  it('never gates a lab boot on full-repository hydration', () => {
    expect(shouldAwaitFullManifestBeforeStart('x_home')).toBe(false);
    expect(shouldAwaitFullManifestBeforeStart('zero_home')).toBe(false);
    expect(shouldAwaitFullManifestBeforeStart('reploid_home')).toBe(false);
    expect(shouldAwaitFullManifestBeforeStart('pool_home')).toBe(false);
    expect(shouldAwaitFullManifestBeforeStart('wizard')).toBe(false);
  });

  it('hydrates the Zero runtime UI files in the locked boot seed', () => {
    const bootFiles = pickBootSeedFiles(manifest.files, 'zero_home');

    expect(bootFiles).not.toContain('blueprint-index.json');
    expect(bootFiles).toContain('config/doppler-local-models.js');
    expect(bootFiles).toContain('config/immutability.js');
    expect(bootFiles).toContain('config/surface-intents.js');
    expect(bootFiles).not.toContain('blueprints/blueprint-index-contract.json');
    expect(bootFiles).not.toContain('blueprints/tool-contract.json');
    expect(bootFiles).not.toContain('blueprints/promotion-contract.json');
    expect(bootFiles).not.toContain('blueprints/rgr-runtime-contract.json');
    expect(bootFiles).toContain('ui/zero/index.js');
    expect(bootFiles).toContain('styles/zero.css');
    expect(bootFiles.some((file) => file.startsWith('styles/poolday/'))).toBe(false);
    expect(bootFiles).toContain('core/run-replay-bundle.js');
    expect(bootFiles).not.toContain('styles/poolday.css');
    expect(bootFiles).not.toContain('styles/rd-components.css');
    expect(bootFiles).not.toContain('styles/rd-primitives.css');
    expect(bootFiles).not.toContain('styles/rd-tokens.css');
    expect(bootFiles).toContain('config/zero-goals.js');
    expect(bootFiles).toContain('config/zero-inference.js');
    expect(bootFiles).toContain('ui/zero-home/index.js');
    expect(bootFiles).not.toContain('ui/boot-home/index.js');
    expect(bootFiles.some((file) => file.startsWith('ui/boot-wizard/'))).toBe(false);
    expect(bootFiles).not.toContain('capabilities/system/doppler-toolbox.js');
    expect(bootFiles).not.toContain('capabilities/system/substrate-loader.js');
    expect(bootFiles).not.toContain('infrastructure/error-store.js');
    expect(bootFiles).toContain('infrastructure/telemetry-timeline.js');
    expect(bootFiles).toContain('ui/zero/replay-panel.js');
    expect(bootFiles).toContain('infrastructure/replay-engine.js');
    expect(bootFiles).not.toContain('self/cloud-access.js');
    expect(bootFiles).not.toContain('self/cloud-access-status.js');
    expect(bootFiles).not.toContain('self/identity.js');
    expect(bootFiles).not.toContain('self/key-unsealer.js');
    expect(bootFiles).not.toContain('self/receipt.js');
    expect(bootFiles).not.toContain('self/reward-policy.js');
    expect(bootFiles).not.toContain('self/swarm.js');
    expect(bootFiles).not.toContain('ui/pool-home/index.js');
    expect(bootFiles).not.toContain('ui/reploid-home/index.js');
  });

  it('keeps surface intent import dependencies in every boot seed profile', () => {
    for (const profile of Object.keys(BOOT_SEED_PROFILES)) {
      const bootFiles = pickBootSeedFiles(manifest.files, profile);
      if (!bootFiles.includes('config/surface-intents.js')) continue;

      expect(bootFiles, profile).toContain('config/immutability.js');
      expect(bootFiles, profile).toContain('config/tool-surfaces.js');
    }
  });

  it('seeds no Poolday product file into any VFS profile', async () => {
    const { openBrowserTree } = await import('../../server/browser-tree.js');
    const tree = await openBrowserTree();
    const product = new Set(tree.files.filter(served => tree.owner(served) === 'apps/poolday'));
    const canonical = file => file.replace(/^self\//, '');
    expect(manifest.files.filter(file => product.has(canonical(file)))).toEqual([]);
    for (const profile of Object.keys(BOOT_SEED_PROFILES)) {
      expect(pickBootSeedFiles(manifest.files, profile).filter(file => product.has(canonical(file))), profile).toEqual([]);
    }
  });

  it('hydrates the shared local Doppler contract for Poolday, Zero, and X', () => {
    for (const profile of ['pool_home', 'zero_home', 'x_home']) {
      expect(pickBootSeedFiles(manifest.files, profile), profile)
        .toContain('config/doppler-local-models.js');
    }
  });

  it('hydrates the configured external provider adapter for Zero and X', () => {
    for (const profile of ['zero_home', 'x_home']) {
      const files = pickBootSeedFiles(manifest.files, profile);
      expect(files, profile).toContain('providers/external-brain.js');
    }
  });

  it('starts Zero from the same complete minimal source as X', () => {
    const zeroBootFiles = pickBootSeedFiles(manifest.files, 'zero_home');
    const xBootFiles = pickBootSeedFiles(manifest.files, 'x_home');
    const xBootSet = new Set(xBootFiles);

    // The image must contain the actual shared runtime source, not rely on an
    // installed package outside its exported self.
    expect(xBootFiles).toContain('vendor/reploid/agent/lab-strategy.js');
    expect(xBootFiles).toContain('self/kernel/boot.js');
    expect(xBootFiles).toContain('self/image/export.js');
    expect(xBootFiles).toContain('config/self-source-manifest.json');
    expect(xBootFiles.some(file => file.startsWith('pool/'))).toBe(false);
    // Zero can ask the mesh for an answer through this page's request-only host. The seed carries exactly the mesh
    // modules that host imports.
    const files = ['self/zero/mesh.js'];
    for (const file of files) {
      const directory = path.posix.dirname(file);
      const source = readFileSync(path.resolve(__dirname, '../..', file), 'utf8');
      for (const [, specifier] of source.matchAll(/(?:\bfrom|^import)\s*['"](\.[^'"]+)['"]/gm)) {
        const target = path.posix.join(directory, specifier);
        if (!files.includes(target)) files.push(target);
      }
    }
    const meshFiles = files.filter(file => file.startsWith('packages/reploid/src/mesh/')).map(file => servedPathOf(file));
    expect(meshFiles).toContain('vendor/reploid/mesh/peer-generation.js');
    // Each module of that path is in the seed under the very path its importer asks for. `self/host/` files are not.
    const served = files.filter(file => file.startsWith('self/zero/') || file.startsWith('packages/reploid/src/')).map(file => servedPathOf(file));
    expect(served).toContain('zero/request-inference.js');
    expect(served.filter(file => !xBootFiles.includes(file))).toEqual([]);
    expect(files.filter(file => file.startsWith('self/host/'))).toEqual([]);
    expect(xBootFiles.filter(file => file.startsWith('vendor/reploid/mesh/')).sort()).toEqual(meshFiles.sort());
    expect(zeroBootFiles).not.toContain('tools/DeleteFile.js');
    expect(zeroBootFiles).not.toContain('tools/CopyFile.js');
    expect(zeroBootFiles).not.toContain('tools/git.js');
    expect(zeroBootFiles).toContain('tools/CreateTool.js');
    expect(zeroBootFiles).not.toContain('tools/ReadFile.js');
    expect(zeroBootFiles).not.toContain('tools/WriteFile.js');
    expect(zeroBootFiles).not.toContain('tools/EditFile.js');
    expect(zeroBootFiles).not.toContain('tools/ListFiles.js');
    expect(zeroBootFiles).not.toContain('tools/Grep.js');
    expect(zeroBootFiles).not.toContain('tools/ListTools.js');
    expect(zeroBootFiles).not.toContain('tools/LoadModule.js');
    expect(zeroBootFiles).not.toContain('tools/ProposeSelfPatch.js');
    expect(zeroBootFiles).not.toContain('tools/Promote.js');
    expect(zeroBootFiles).not.toContain('core/improvement-episode.js');
    expect(zeroBootFiles).not.toContain('blueprints/promotion-contract.json');
    expect(zeroBootFiles).not.toContain('blueprints/rgr-runtime-contract.json');
    expect(zeroBootFiles).not.toContain('capabilities/system/README.md');
    expect(zeroBootFiles).not.toContain('core/README.md');
    expect(zeroBootFiles).not.toContain('infrastructure/README.md');
    expect(zeroBootFiles.every((file) => xBootSet.has(file))).toBe(true);
    expect(xBootFiles).not.toContain('core/improvement-episode.js');
    expect(xBootFiles).not.toContain('tools/Promote.js');
    expect(xBootFiles).not.toContain('ui/proto/index.js');
    expect(xBootFiles).toEqual(zeroBootFiles);
  });

  it('routes /zero to the Zero tabula-rasa profile', () => {
    expect(getRouteBootSpec('/zero')).toMatchObject({
      mode: 'zero',
      bootProfile: 'zero_home',
      genesisLevel: 'spark',
      surface: 'zero'
    });
  });

  it('normalizes substrate route trailing slashes', () => {
    expect(getRouteBootSpec('/zero/')).toMatchObject({
      mode: 'zero',
      bootProfile: 'zero_home'
    });
    expect(getRouteBootSpec('/x/')).toMatchObject({
      mode: 'x',
      bootProfile: 'x_home'
    });
  });

  it('expands capsule genesis into a complete awaken runtime', () => {
    const resolved = resolveModules('capsule', genesisConfig, moduleRegistry, {});

    expect(resolved).toEqual(expect.arrayContaining(AWAKEN_REQUIRED_MODULES));
    expect(resolved).toEqual(expect.arrayContaining([
      'ContextManager',
      'PersonaManager',
      'CircuitBreaker',
      'ProviderRegistry'
    ]));
  });

  it('prunes optional service modules from the Zero route before module imports', () => {
    const overrides = getRouteModuleOverrides('/zero');
    const resolved = resolveModules('spark', genesisConfig, moduleRegistry, overrides);

    expect(resolved).toEqual(expect.arrayContaining(AWAKEN_REQUIRED_MODULES));
    expect(resolved).not.toEqual(expect.arrayContaining([
      'DopplerToolbox',
      'ErrorStore',
      'SubstrateLoader',
      'TelemetryTimeline'
    ]));
    expect(getRouteModuleOverrides('/x')).toEqual(overrides);
  });
});
