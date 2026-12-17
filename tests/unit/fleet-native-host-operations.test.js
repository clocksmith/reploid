// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { openComputerIdentity, openFleetNativeHost } from '../../server/fleet/native-host.js';
import { openFleetCredits } from '../../server/fleet/credits.js';
import { startFleetService } from '../../server/fleet/service.js';
import { MESH_OPERATION_GRANT_SCHEMA, createMeshOperationEnvelope } from '../../packages/reploid/src/mesh/operation-envelope.js';

// The host under test is real; only the mesh participant it would open is scripted.
const scripted = vi.hoisted(() => ({ participant: null }));
vi.mock('../../server/native-participant.js', async original => ({ ...await original(),
  createNativeParticipant: async () => scripted.participant }));

const roots = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => fs.rm(root, { recursive: true, force: true }))); });

it('keeps the hold of a mesh operation that is running when the idle ledger round asks what is active', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'fleet-host-operation-')); roots.push(root);
  const askerDir = path.join(root, 'asker'), modelDir = path.join(root, 'model');
  await fs.mkdir(askerDir, { recursive: true, mode: 0o700 }); await fs.mkdir(modelDir, { recursive: true });
  const asker = await openComputerIdentity(path.join(askerDir, 'identity.json'));
  const provider = await openComputerIdentity(path.join(root, 'provider.json'));
  const tokenFile = path.join(root, 'room.secret');
  await fs.writeFile(tokenFile, '0123456789abcdef0123456789abcdef', { mode: 0o600 });
  const manifest = JSON.stringify({ modelId: 'qwen-test' });
  await fs.writeFile(path.join(modelDir, 'manifest.json'), manifest);
  const model = { id: 'qwen-test', identity: 'sha256:' + createHash('sha256').update(manifest).digest('hex'),
    generation: { maxTokens: 16 } };
  const credits = await openFleetCredits({ file: path.join(root, 'credits.sqlite'),
    computers: [['asker', asker], ['provider', provider]].map(([id, key]) => ({ id, name: id, ownerId: id,
      providers: [{ participantId: key.peerId, publicJwk: key.publicJwk }] })),
    policy: { schema: 'reploid.service-credit-policy/v1', version: 'test/operation-1', unit: 'noncash-service-credit',
      creditsPerOutputToken: 1, maxDebt: 256, maxOutputTokens: 128, maxPendingPerComputer: 4,
      maxClockSkewMs: 30000, maxRequestMs: 120000, allowSameOwner: false, wholeModelTerminalCharge: 0 } });
  const service = await startFleetService({ credits, models: [model],
    placementPolicy: { maxObservationAgeMs: 30000, minSwitchHoldMs: 1000, maxGpuUtilization: 0.9, minHostHeadroomBytes: 0 } });
  let sent, release;
  const reached = new Promise(resolve => { sent = resolve; }), gate = new Promise(resolve => { release = resolve; });
  scripted.participant = {
    getState: () => ({ phase: 'ready', models: [model] }),
    getNetworkState: () => ({ peers: [{ peerId: 'provider-peer', participantId: provider.peerId, identityVerified: true,
      modelIdentity: model.identity, supportedOperations: ['generate', 'scoreTargetSequence'] }] }),
    async contribute() {}, async close() {},
    // The operation has been reserved and dispatched, and is now with the provider.
    async sendMeshOperation() { sent(); await gate; throw Object.assign(Error('Provider went away'), { payloadSent: false }); }
  };
  let host = null;
  try {
    host = await openFleetNativeHost({
      configuration: { schema: 'reploid.fleet-native/v1', computerId: 'asker', name: 'Asker', identityFile: path.join(askerDir, 'identity.json'),
        roomId: 'fleet-private-test', roomTokenFile: tokenFile, serviceUrl: service.url,
        models: [{ mode: 'partition', ordered: null, model, directory: modelDir }] },
      loadRtc: async () => ({ RTCPeerConnection: class {}, RTCSessionDescription: class {}, RTCIceCandidate: class {} }),
      loadSocket: async () => ({ WebSocket: class {} }),
      loadGpu: async () => ({ globals: {}, create: () => ({}) })
    });
    await host.select(0, false);
    const envelope = await createMeshOperationEnvelope({ requestId: 'held-operation', operation: 'scoreTargetSequence', modelId: model.id,
      manifestDigest: model.identity, maxCostUnits: 1, payload: { messages: [{ role: 'user', content: 'Test.' }], target: 'Yes.' },
      execution: { protection: 'plaintext', route: 'remote', participants: { kind: 'named', ids: [provider.peerId] } },
      recipientGrant: { schema: MESH_OPERATION_GRANT_SCHEMA, recipient: provider.peerId, grantedAt: Date.now(), revokedAt: null } });
    const id = `service:${asker.peerId}:held-operation`;
    const running = host.textParticipant.executeMeshOperation(envelope).then(() => null, error => error);
    await reached;
    expect(credits.request(id).state).toBe('dispatched');
    // The automatic loop's round, while the operation is with the provider: it is this host's and stays held.
    await host.reconcileCredits();
    expect(credits.request(id).state).toBe('dispatched');
    release();
    expect((await running).message).toBe('Provider went away');
    // Once it has ended, nothing is left held.
    expect(credits.snapshot().accounts.every(account => account.held === 0)).toBe(true);
  } finally {
    release?.();
    await host?.close();
    await service.close();
    credits.close();
  }
});
