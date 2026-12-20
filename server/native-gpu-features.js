/** The adapter features a catalog model needs, as its engine reports them. */
import { readFile } from 'node:fs/promises';
import { resolveServedFile } from './browser-roots.js';
import { sha256Digest } from './hashing.js';
import { engine } from './engine/index.js';

/** The kernel path policy a model runs under in this execution mode. */
export const modelKernelPathPolicy = (model, mode) => (mode === 'partition'
  ? model?.partitionRuntime?.runtimeConfig?.inference?.kernelPathPolicy
  : model?.loadOptions?.runtimeConfig?.inference?.kernelPathPolicy) ?? null;

/** Needs for a catalog model: its manifest is the bundled pinned copy when there is one, otherwise `manifestBytes`
 * (checked against the model identity). Null when neither is available, or when
 * the engine does not say. */
export async function modelGpuNeeds({ model, mode = 'whole-model', manifestBytes = null, declarations = null }) {
  if (!model || !engine.supports('gpuNeeds')) return null;
  let bytes = manifestBytes;
  const pinned = model.source?.files?.find(file => file.role === 'model-manifest')?.url;
  if (!bytes && /^\/config\/model-manifests\/[a-f0-9]{64}\.json$/.test(pinned || '')) {
    bytes = await readFile(resolveServedFile(pinned, { roots: ['shared'] })).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
  }
  if (!bytes || sha256Digest(bytes) !== model.identity) return null;
  const { readModelGpuNeeds } = await engine.load('gpuNeeds', ['readModelGpuNeeds']);
  return readModelGpuNeeds(JSON.parse(Buffer.from(bytes).toString('utf8')), { kernelPathPolicy: modelKernelPathPolicy(model, mode), declarations });
}
