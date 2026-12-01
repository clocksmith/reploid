// @vitest-environment node
// One real native host against a scripted ledger. The host opens no GPU, joins no room and runs no model: only what it
// does with the ledger's answers is under test.
import { afterEach, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { hashJson } from '../../packages/reploid/src/artifacts/signatures.js';
import { openComputerIdentity, openFleetNativeHost } from '../../server/fleet/native-host.js';

const MODEL = { id: 'qwen-test', identity: 'sha256:' + 'c'.repeat(64) };
const cleanups = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

/** A host whose ledger answers each operation with `ledger[operation](payload)`; the list operations default to empty. */
async function hostWithLedger(configuration = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'fleet-host-ledger-'));
  cleanups.push(() => fs.rm(root, { recursive: true, force: true }));
  const ledger = { providerOpenMine: () => [], reconcileMine: () => [], recoverMine: () => [] }, calls = [];
  const server = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const { operation, payload } = JSON.parse(Buffer.concat(chunks));
    calls.push(operation);
    try { response.end(JSON.stringify({ result: await ledger[operation](payload) })); }
    catch (error) { response.writeHead(400); response.end(JSON.stringify({ error: ledger[operation] ? error.message : 'Unknown fleet operation' })); }
  });
  await new Promise(resolve => { server.listen(0, '127.0.0.1', resolve); });
  cleanups.push(() => new Promise(resolve => { server.close(resolve); server.closeIdleConnections(); }));
  const identityFile = path.join(root, 'identity.json'), roomTokenFile = path.join(root, 'room.secret');
  const identity = await openComputerIdentity(identityFile);
  await fs.writeFile(roomTokenFile, '0123456789abcdef0123456789abcdef', { mode: 0o600 });
  const host = await openFleetNativeHost({ configuration: { schema: 'reploid.fleet-native/v1', computerId: 'laptop', name: 'Laptop', identityFile,
    roomId: 'fleet-private-test', roomTokenFile, serviceUrl: `http://127.0.0.1:${server.address().port}/v1/fleet`, maxOutputTokens: 48,
    models: [{ mode: 'whole-model', model: MODEL }], ...configuration },
  loadRtc: async () => ({ RTCPeerConnection: class {}, RTCSessionDescription: class {}, RTCIceCandidate: class {} }),
  loadSocket: async () => ({ WebSocket: class {} }), loadGpu: async () => ({ globals: {}, create: () => ({}) }) });
  cleanups.push(() => host.close());
  return { host, ledger, calls, identity, root };
}

it('inspecting a request whose hold expired keeps the output this requester acknowledged', async () => {
  const { host, ledger, identity } = await hostWithLedger();
  const id = `service:${identity.peerId}:expired-1`, messages = [{ role: 'user', content: 'test' }];
  const binding = { id, executionId: 'expired-1', consumer: identity.peerId, mode: 'partition', model: { ...MODEL, adapterIdentities: [] },
    inputDigest: await hashJson(messages), maximum: 48, createdAt: 1, providers: [{ participantId: 'peer:' + 'a'.repeat(24), weight: 1 }] };
  ledger.request = () => ({ id, state: 'closing', binding });
  ledger.recover = () => ({ id, status: 'pending', heldCredits: 48, acknowledgedOutputTokens: 3, awaitingStages: [0] });
  const recovered = await host.recoverAccountedGeneration({ reservationId: id, messages }, { signal: new AbortController().signal });
  expect(recovered).toMatchObject({ status: 'unresolved', outcome: { acknowledged: { acknowledgedOutputTokens: 3 } } });

  ledger.request = () => ({ id, state: 'settled', binding, outcome: { id, status: 'expired', reason: 'stage-unclaimed-after-window', charge: 0, outputTokens: 0, settledAt: 2 } });
  expect(await host.inspectOutcome(id)).toMatchObject({ finished: { status: 'expired', charge: 0, outputTokens: 0 },
    acknowledged: { acknowledgedOutputTokens: 3 } });

  // A request that did complete still takes its count from the ledger.
  ledger.request = () => ({ id, state: 'settled', binding, outcome: { id, charge: 5, outputTokens: 5, settledAt: 3 } });
  expect(await host.inspectOutcome(id)).toMatchObject({ finished: { status: 'completed' }, acknowledged: { acknowledgedOutputTokens: 5 } });
});
