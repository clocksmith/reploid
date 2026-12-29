/** Tiny synthetic Doppler v2 recipe adapted from Doppler's capsule-v2-fixture. The signer exists for
 * one test only. No production signing authority, remote artifact source or physical GPU is used. */
import { buildCapsuleV2, getCapsuleIdentity, signCapsuleV2, verifyCapsule } from 'dopplerx/host';
import * as api from 'dopplerx';
import { assertRunsOnNode } from '../../server/jobs/node-model-check.js';
import { createReploidDopplerRuntimeService } from '../../shared/infrastructure/doppler-runtime-service.js';
import { createLocalPackExecutor } from '../../shared/pool/local-pack-executor.js';
import { createPackOperationRegistry } from '../../shared/pool/pack-operation-adapters.js';
import data from './node-jobs-capsule.json' with { type: 'json' };

const artifactStore = { readArtifact: async ({ artifactId }) => Uint8Array.from(Buffer.from(data.artifacts[artifactId], 'base64')) };

export async function signedJobsCapsule({ surface = 'node-webgpu', operation = 'generate' } = {}) {
  const recipe = structuredClone(data.recipe);
  recipe.targetPlans[0].qualification[0].surface = surface;
  const keys = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']);
  const authority = 'reploid-test-only';
  const publicKeyJwk = await crypto.subtle.exportKey('jwk', keys.publicKey);
  const capsule = await signCapsuleV2(buildCapsuleV2(recipe), { authority, publicKeyJwk,
    privateKeyJwk: await crypto.subtle.exportKey('jwk', keys.privateKey) });
  const identity = getCapsuleIdentity(capsule);
  // Pinned by Doppler hashTargetPlan for each variant. Session opening checks the selected digest again.
  const digest = data.targetPlanDigests[surface];
  const model = {
    modelId: capsule.modelId, modelHash: identity.semanticRoot, manifestHash: identity.envelopeDigest,
    runtime: 'doppler', backend: 'browser-webgpu', runtimeVersion: api.DOPPLER_VERSION,
    workload: createPackOperationRegistry()[operation].workload, executionMode: 'complete_pack_browser',
    executablePack: { ...identity, requiredOperation: operation, artifacts: capsule.artifacts, acceptedTargetPlanDigests: [digest] },
    packSource: 'https://fixture.invalid/capsule.json', packOpenOptions: { trustedSigners: { [authority]: publicKeyJwk } }
  };
  // Stand in for the release's offline pinning step. Doppler checks the signature and all local artifact bytes.
  async function assertRunsHere(selected) {
    const verified = await verifyCapsule(capsule, { ...model.packOpenOptions, artifactStore });
    const [plan] = verified.capsule.targetPlans;
    assertRunsOnNode(selected, new Map([[digest, {
      modelId: verified.capsule.modelId, envelopeDigest: verified.identity.envelopeDigest, qualification: plan.qualification
    }]]));
  }
  return { capsule, model, assertRunsHere };
}

// Doppler opens the signed capsule again and produces real operation receipts over synthetic logits.
export function capsuleExecutor(capsule) {
  const runtime = createReploidDopplerRuntimeService({ loadModule: async () => api, expectedVersion: api.DOPPLER_VERSION });
  const device = {
    getDevice: () => ({ limits: { maxBufferSize: 1024 }, createBuffer: () => ({ destroy() {} }),
      createCommandEncoder() {}, queue: { writeBuffer() {} } }),
    getProfile: () => ({ surface: 'node-webgpu', hasF16: false, hasSubgroups: false, maxBufferSize: 1024 })
  };
  const programFactory = async () => ({
    executionGraphHash: capsule.program.executionGraphHash,
    tokenize: () => [0, 2], decodeTokens: ids => ids.join(''),
    createIncrementalDecoder: () => ({ push: id => String(id), pendingText: () => '', finish: () => '' }),
    getTokenContract: () => ({}), reset() {}, getActiveAdapterIdentity: () => null,
    async executePhase() { return { logits: new Float32Array([3, 2, 1]) }; },
    releaseStepResult() {}, close() {}
  });
  const service = { ...runtime, openCapsule: ({ scope, options }) => runtime.openCapsule({
    scope, source: capsule, options: { ...options, artifactStore, device, programFactory }
  }) };
  return { service, executor: createLocalPackExecutor({ service }) };
}
