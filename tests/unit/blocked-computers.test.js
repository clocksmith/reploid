import { createExecutionPolicy } from '../../packages/reploid/src/chat/execution-policy.js';
import { describe, expect, it, vi } from 'vitest';
import { createPeerGenerationMesh } from '../../packages/reploid/src/mesh/peer-generation.js';
import { resolveConfig } from '../../packages/reploid/src/config/index.js';
import { createSigningIdentity } from '../../packages/reploid/src/artifacts/identity.js';
import { createComputerPreferences } from '../../apps/poolday/host/computer-preferences.js';
import { projectChatCatalog } from '../../apps/poolday/host/chat-view.js';
import { projectNetworkPeers } from '../../apps/poolday/ui/pool-home/network-controls.js';
import policy from '../../apps/poolday/config/computer-preferences.json' with { type: 'json' };

const key = 'peer:' + 'a'.repeat(24);
const storage = () => { const values = new Map(); return { values, getItem: name => values.get(name) ?? null,
  setItem: (name, value) => values.set(name, value) }; };
const modelIdentity = 'sha256:' + 'a'.repeat(64);

/** One requester (index 0) and N providers of the same model, joined by an in-memory transport. */
async function fixture({ providers = 2, blocked = () => [] } = {}) {
  const count = providers + 1;
  const identities = await Promise.all(Array.from({ length: count }, () => createSigningIdentity({ algorithm: 'Ed25519' })));
  const handlers = Array.from({ length: count }, () => new Map()), wire = [];
  const send = (from, to, type, payload) => {
    payload = structuredClone(payload); wire.push({ from, to, type });
    queueMicrotask(() => Promise.resolve(handlers[to].get(type)?.('connection-' + from, payload)).catch(() => {}));
    return true;
  };
  const meshes = identities.map((identity, i) => {
    const listeners = new Map(), events = {
      on(name, fn) { if (!listeners.has(name)) listeners.set(name, new Set()); listeners.get(name).add(fn); return () => listeners.get(name).delete(fn); },
      emit(name, value) { for (const fn of listeners.get(name) || []) fn(value); }
    };
    return createPeerGenerationMesh({ config: resolveConfig({ overrides: { mesh: { enabled: true, executeJobs: true, roomId: 'block-test', generationTimeoutMs: 300 } } }), ports: {
      instanceId: 'instance-' + i, modelConfig: i ? { id: 'model' } : null,
      ...(i === 0 ? { getBlockedComputers: blocked } : {}),
      getExecutionState: () => ({ phase: i ? 'ready' : 'idle', modelIdentity, adapterIdentities: [] }),
      authorize: async () => true, admitsBeforeDisclosure: true, events, eventBus: events, utils: { generateId: () => crypto.randomUUID() },
      identity: { ensure: async () => identity, sync: async () => {}, save: async () => {} },
      generate: async () => ({ model: 'model', modelIdentity, adapterIdentities: [], content: 'answer from ' + i,
        completion: { schema: 'doppler.generation-completion/v1', promptTokenCount: 1, generatedTokenCount: 1, stopReason: 'eos-token' } }),
      createTransport: () => ({ init: async () => true, disconnect() {}, getPeerId: () => 'connection-' + i,
        getPeerBinding: peer => ({ local: 'certificate-' + i, remote: 'certificate-' + String(peer).split('-')[1] }),
        onMessage: (type, fn) => handlers[i].set(type, fn),
        broadcast: (type, payload) => { for (let to = 0; to < count; to++) if (to !== i) send(i, to, type, payload); return true; },
        sendToPeer: (peer, type, payload) => send(i, Number(String(peer).split('-')[1]), type, payload) })
    } });
  });
  for (const mesh of meshes) await mesh.connect();
  for (const mesh of meshes.slice(1)) mesh.refreshAdvertisement();
  const requester = meshes[0];
  await vi.waitFor(() => expect(requester.getSwarmSnapshot().peers.filter(peer => peer.readiness === 'ready')).toHaveLength(providers));
  const requestsTo = () => wire.filter(message => message.type === 'reploid:generation-request').map(message => message.to);
  const ask = (extra = {}) => requester.generate([{ role: 'user', content: 'prompt' }], null, { privacy: createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'open', ids: [] } }), modelId: 'model', modelIdentity, ...extra });
  const readvertise = () => { for (const mesh of meshes.slice(1)) mesh.refreshAdvertisement(); };
  return { identities, requester, wire, requestsTo, ask, readvertise, close: () => Promise.all(meshes.map(mesh => mesh.close())) };
}

describe('requester provider choice with a block list', () => {
  it('never sends a request to a computer blocked by its verified identity', async () => {
    let blocked = [];
    const f = await fixture({ blocked: () => blocked });
    try {
      // Identities are proven in the background one at a time, on advertisements.
      await vi.waitFor(() => { f.readvertise(); expect(f.requester.getSwarmSnapshot().peers.every(peer => peer.identityVerified)).toBe(true); });
      for (const [blockedIndex, other] of [[1, 2], [2, 1]]) {
        blocked = [f.identities[blockedIndex].peerId];
        const before = f.requestsTo().length;
        for (let i = 0; i < 3; i++) expect((await f.ask()).content).toBe('answer from ' + other);
        expect(f.requestsTo().slice(before)).toEqual([other, other, other]);
        expect(f.requester.getSwarmSnapshot().peers.find(peer => peer.peerId === 'connection-' + blockedIndex).blocked).toBe(true);
        expect(f.requester.getSwarmSnapshot().peers.find(peer => peer.peerId === 'connection-' + other).blocked).toBeUndefined();
      }
    } finally { await f.close(); }
  });

  it('asks a not-yet-identified candidate to prove its identity before choosing it, and passes over a blocked one', async () => {
    let blocked = [];
    const f = await fixture({ blocked: () => blocked });
    try {
      const unknown = f.requester.getSwarmSnapshot().peers.find(peer => !peer.identityVerified);
      expect(unknown).toBeTruthy();
      const index = Number(unknown.peerId.split('-')[1]), other = 3 - index;
      blocked = [f.identities[index].peerId];
      for (let i = 0; i < 3; i++) expect((await f.ask()).content).toBe('answer from ' + other);
      expect(f.requestsTo()).toEqual([other, other, other]);
    } finally { await f.close(); }
  });

  it('honours a block recorded against a connection id', async () => {
    const f = await fixture({ blocked: () => ['connection-1'] });
    try {
      expect((await f.ask()).content).toBe('answer from 2');
      expect(f.requestsTo()).toEqual([2]);
    } finally { await f.close(); }
  });

  it('finds no provider, and sends nothing, when the only provider is blocked', async () => {
    let blocked = [];
    const f = await fixture({ providers: 1, blocked: () => blocked });
    try {
      blocked = [f.identities[1].peerId];
      await vi.waitFor(() => expect(f.requester.getSwarmSnapshot().peers[0].blocked).toBe(true));
      expect(f.requester.hasAvailableProvider('model')).toBe(false);
      await expect(f.ask()).rejects.toThrow('No remote host slot available');
      expect(f.requestsTo()).toEqual([]);
      blocked = [];
      expect((await f.ask()).content).toBe('answer from 1');
    } finally { await f.close(); }
  });

  it('does not count a blocked computer as capacity for its model', () => {
    const model = { id: 'model', identity: modelIdentity };
    const peer = { peerId: 'a', model: 'model', modelIdentity, readiness: 'ready', hasInference: true, availableSlots: 1,
      identityProtocol: 1, admissionProtocol: 2 };
    expect(projectChatCatalog({ models: [model], peers: [peer] })[0]).toMatchObject({ availability: 'ready', providerIds: ['a'] });
    expect(projectChatCatalog({ models: [model], peers: [{ ...peer, blocked: true }] })[0])
      .toMatchObject({ availability: 'unavailable', providerIds: [] });
  });
});

describe('blocked computers in local preferences', () => {
  it('stores the verified identity, restores it, and unblocks by either id', async () => {
    const store = storage();
    const preferences = createComputerPreferences({ storage: store, verifyPeer: async () => key });
    await preferences.block('wire-a');
    expect(preferences.getBlocked()).toEqual([key]);
    await preferences.block('wire-b', { participantId: key });
    expect(preferences.getState().blocked).toEqual([key]);
    expect(JSON.parse(store.values.get(policy.storageKey)).blocked).toEqual([key]);
    const restored = createComputerPreferences({ storage: store });
    expect(restored.getBlocked()).toEqual([key]);
    restored.unblock('wire-c', { participantId: key });
    expect(restored.getBlocked()).toEqual([]);
    expect(createComputerPreferences({ storage: store }).getBlocked()).toEqual([]);
  });

  it('falls back to the connection id when no identity can be proven, and keeps saved names', async () => {
    const store = storage();
    const named = createComputerPreferences({ storage: store, verifyPeer: async () => key });
    await named.rename('wire', 'Desk');
    const preferences = createComputerPreferences({ storage: store, verifyPeer: async () => { throw new Error('no proof'); } });
    await preferences.block('wire-a');
    expect(preferences.getBlocked()).toEqual(['wire-a']);
    expect(preferences.getState().names).toEqual({ [key]: 'Desk' });
    preferences.unblock('wire-a');
    expect(preferences.getBlocked()).toEqual([]);
  });

  it('reads a store written before blocking existed and rejects a malformed list', () => {
    const store = storage();
    store.setItem(policy.storageKey, JSON.stringify({ schema: policy.schema, names: {}, baseline: null }));
    expect(createComputerPreferences({ storage: store }).getBlocked()).toEqual([]);
    store.setItem(policy.storageKey, JSON.stringify({ schema: policy.schema, names: {}, baseline: null, blocked: ['a', 'a'] }));
    const invalid = createComputerPreferences({ storage: store });
    expect(invalid.getBlocked()).toEqual([]); expect(invalid.getState().error).toContain('blocked');
  });

  it('does not block when storage is unavailable', async () => {
    const preferences = createComputerPreferences({ storage: null });
    await expect(preferences.block('wire-a')).rejects.toThrow('not saved');
    expect(preferences.getBlocked()).toEqual([]);
  });
});

describe('a request pinned to one verified computer', () => {
  it('goes only to the pinned identity while another computer is ready, whether or not it was proven first', async () => {
    const f = await fixture();
    try {
      for (const target of [1, 2, 1]) {
        const before = f.requestsTo().length;
        expect((await f.ask({ requiredRecipient: f.identities[target].peerId })).content).toBe('answer from ' + target);
        expect(f.requestsTo().slice(before)).toEqual([target]);
      }
    } finally { await f.close(); }
  });

  it('fails closed with nothing sent when the pinned identity is not serving', async () => {
    const f = await fixture();
    try {
      const stranger = (await createSigningIdentity({ algorithm: 'Ed25519' })).peerId;
      await expect(f.ask({ requiredRecipient: stranger })).rejects.toMatchObject({ code: 'PINNED_RECIPIENT_UNAVAILABLE' });
      expect(f.requestsTo()).toEqual([]);
      // Nothing stays reserved: an ordinary request still finds a computer.
      expect((await f.ask()).content).toMatch(/answer from [12]/);
    } finally { await f.close(); }
  });

  it('prefers the verified identity that answered this conversation before', async () => {
    const f = await fixture();
    try {
      const context = { requestContext: { contextId: 'thread-1' } };
      await vi.waitFor(() => { f.readvertise(); expect(f.requester.getSwarmSnapshot().peers.every(peer => peer.identityVerified)).toBe(true); });
      const first = await f.ask({ requiredRecipient: f.identities[2].peerId, ...context });
      expect(first.content).toBe('answer from 2');
      expect((await f.ask(context)).content).toBe('answer from 2');
    } finally { await f.close(); }
  });
});
