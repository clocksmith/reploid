/** The Node server's Doppler adapter: the only server code that loads dopplerx. */
import { createRequire } from 'node:module';
import { createReploidDopplerRuntimeService } from '../../shared/infrastructure/doppler-runtime-service.js';
import { defineEngine } from '../../packages/reploid/src/engine/index.js';

export const dopplerEngine = defineEngine({
  name: 'dopplerx',
  capabilities: {
    split: () => import('dopplerx/partitions'),
    signed: () => import('dopplerx/host'),
    memory: () => import('dopplerx/partitions'),
    pieces: () => import('dopplerx/partitions'),
    device: () => import('dopplerx/tooling/device'),
    teardown: () => import('dopplerx/tooling'),
    storage: () => import('dopplerx/tooling/storage'),
    gpuNeeds: async () => ({ readModelGpuNeeds: (await import('dopplerx/tooling/manifest')).describeManifestGpuNeeds })
  },
  wholeModel: () => createReploidDopplerRuntimeService({ loadModule: () => import('dopplerx/compat') }),
  packageEntry: () => createRequire(import.meta.url).resolve('dopplerx/partitions')
});
