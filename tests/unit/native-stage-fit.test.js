// @vitest-environment node
// The Node server tells automatic placement which parts it cannot hold, under the operator's and the owner's limits.
// Transport, placement and the file host are injected; native-stage-model-fill.test.js covers the sizes themselves.
import { afterEach, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createSigningIdentity } from '../../packages/reploid/src/artifacts/identity.js';
import { selectPartitionPlan } from '../../shared/host/work-partition-plan.js';
import catalog from '../../shared/config/chat-models.json' with { type: 'json' };

const ports = vi.hoisted(() => ({ placement: null, unfitStages: null }));
vi.mock('../../packages/reploid/src/transport/index.js', async original => ({ ...await original(),
  createSwarmTransport: () => ({ onMessage() {}, offMessage() {}, sendToPeer() {}, getPeerId: () => 'transport', getConnectedPeers: () => [], disconnect() {} }) }));
vi.mock('../../packages/reploid/src/mesh/index.js', async original => ({ ...await original(),
  createPeerGenerationMesh: ({ ports: input }) => ({ connect: async () => { input.createTransport(); }, close: async () => {}, refreshAdvertisement() {}, getSwarmSnapshot: () => ({ peers: [] }) }),
  createAutomaticPartitions: options => { ports.placement = options;
    return { getState: () => ({ phase: 'idle', models: [] }), contribute: async () => {}, stop: async () => {}, close: async () => {} }; } }));
vi.mock('../../server/native-model-files.js', () => ({ createNativeModelFiles: async () => ({ close: async () => {}, announce: () => {},
  custodyCertificate: async () => null, getState: () => ({}), getDeliveryEvidence: () => [], unfitStages: (...args) => ports.unfitStages(...args) }) }));
const { createNativeParticipant } = await import('../../server/native-participant.js');

const roots = [], cleanups = [];
afterEach(async () => {
  await Promise.allSettled(cleanups.splice(0).map(close => close()));
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true });
});
const id = 'qwen-3-8-27b-text-q4k-ef16-af32', model = selectPartitionPlan(catalog, id, 'three').find(row => row.id === id);
async function open(options = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'native-stage-fit-')); roots.push(directory);
  const participant = await createNativeParticipant({ identity: await createSigningIdentity({ algorithm: 'Ed25519' }),
    rtc: { RTCPeerConnection() {} }, WebSocket() {}, model, modelDirectory: '/unused', cacheDirectory: directory, nativeGpu: vi.fn(),
    signalingUrl: 'ws://localhost:1', roomId: 'mesh', roomToken: 's'.repeat(32), ...options });
  cleanups.push(() => participant.close());
}

it('answers for every part with its plan and GPU limit, and passes the reasons on', async () => {
  const unfit = [{ index: 1, reason: 'too large', missingBytes: 1 }], signal = new AbortController().signal;
  ports.unfitStages = vi.fn(async () => unfit);
  await open();
  expect(await ports.placement.findUnfitStages(model, { signal })).toBe(unfit);
  const [selected, asked] = ports.unfitStages.mock.calls[0];
  expect(selected.identity).toBe(model.identity); expect(asked.signal).toBe(signal);
  expect(asked.stages.map(({ index, maxGpuBytes }) => [index, maxGpuBytes])).toEqual(model.partitionRuntime.maxGpuBufferBytes.map((bytes, index) => [index, bytes]));
});

it('has no answer without a file host, so a failed preparation still decides', async () => {
  await open({ cacheDirectory: undefined, resolvePartitionSource: undefined });
  expect(ports.placement.findUnfitStages).toBeNull();
});
