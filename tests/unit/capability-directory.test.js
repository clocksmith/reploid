import { expect, it, vi } from 'vitest';
import { webcrypto } from 'node:crypto';
import { createSigningIdentity } from '../../packages/reploid/src/artifacts/identity.js';
import { createPeerIntroductions, INTRODUCTION_CONTACT } from '../../packages/reploid/src/transport/introductions.js';
import { CAPABILITY_DIRECTORY_MESSAGE } from '../../packages/reploid/src/transport/capability-directory-wire.js';
import limits from '../../packages/reploid/src/transport/capability-directory-policy.json' with { type: 'json' };
import policy from '../../packages/reploid/src/transport/introduction-policy.json' with { type: 'json' };
vi.stubGlobal('crypto', webcrypto);
const selector = { modelIdentity: 'sha256:' + 'e'.repeat(64), kind: 'whole-model' };
const sdp = { type: 'offer', sdp: 'a=fingerprint:sha-256 ' + Array(32).fill('ab').join(':') };

async function network(ids, { bucket = null } = {}) {
  const nodes = new Map(), frames = [], errors = [];
  let clock = Date.now(), intercept = () => false;
  for (const id of ids) {
    const node = { links: new Set(), capabilities: [], blocked: new Set(), helping: true, prepared: [], certificate: id, attempt: 'first', listeners: new Map() };
    const transport = {
      getPeerAttempt: () => node.attempt,
      getPeerBinding: remote => node.links.has(remote) ? { local: node.certificate, remote: nodes.get(remote).certificate } : null,
      getPeerStates: () => Object.entries(node.delays ?? {}).map(([remote, roundTripMs]) => ({ id: remote, roundTripMs })),
      getPeerId: () => id, getConnectedPeers: () => [...node.links].map(remote => ({ id: remote })),
      isPublicMesh: () => true, isDirectPeer: remote => node.links.has(remote), onMessage: (type, cb) => node.listeners.set(type, cb),
      sendToPeer(remote, type, data) {
        if (!node.links.has(remote)) return false;
        const row = { sender: id, remote, type, data: structuredClone(data) };
        frames.push(row);
        if (!intercept(row)) queueMicrotask(() => nodes.get(remote).listeners.get(type)?.(id, row.data));
        return true;
      },
      connectIntroducedPeer: (remote, exchange) => exchange.publish({ type: 'offer', offer: sdp }),
      async acceptIntroductionSignal(remote, data) {
        node.prepared.push({ remote, data });
        if (data.type === 'offer') {
          node.links.add(remote); nodes.get(remote).links.add(id);
          node.controller.settled(remote); nodes.get(remote).controller.settled(id);
        }
      }
    };
    let identity;
    do { identity = await createSigningIdentity({ algorithm: 'ECDSA' }); }
    while (bucket !== null && parseInt(identity.peerId.slice(-2), 16) % limits.buckets !== bucket);
    node.controller = await createPeerIntroductions({ transport, identity, now: () => clock, roomId: 'directory-room',
      policy: { ...policy, directoryWarmupMs: 120000 }, directory: { getLocalCapabilities: () => node.capabilities, isBlocked: key => node.blocked.has(key) },
      authorize: ({ action }) => action !== 'forward' || node.helping, onError: error => errors.push({ id, error: error.message }) });
    nodes.set(id, node);
  }
  return { nodes, frames, errors, advance: ms => { clock += ms; }, intercept: cb => { intercept = cb; },
    async link(a, b) {
      nodes.get(a).links.add(b); nodes.get(b).links.add(a);
      await Promise.all([[a, b], [b, a]].map(([from, to]) => nodes.get(to).controller.receive(from, INTRODUCTION_CONTACT, {
        contact: nodes.get(from).controller.exportContact(), forwarded: false })));
    },
    unlink(a, b) { nodes.get(a).links.delete(b); nodes.get(b).links.delete(a); },
    close() { for (const node of nodes.values()) node.controller.close(); } };
}

it('replicates a signed model hint, negotiates through three surviving hops and checks current readiness directly', async () => {
  const mesh = await network(['phone', 'a', 'b', 'gpu']);
  try {
    const phone = mesh.nodes.get('phone'), gpu = mesh.nodes.get('gpu');
    await mesh.link('phone', 'a'); await mesh.link('a', 'b'); await mesh.link('b', 'gpu');
    gpu.capabilities.push(selector);
    await gpu.controller.refreshCapabilities();
    expect(gpu.controller.getDirectoryState().publications[0].replicas).toBe(3);
    const result = await phone.controller.lookupCapabilities(selector);
    expect(result).toMatchObject({ candidates: [{ peerId: 'gpu', ...selector }], coverage: 'bounded' });
    expect(phone.links.has('gpu')).toBe(false);
    expect(await phone.controller.connectCapability(result.candidates[0])).toBe(true);
    expect(gpu.prepared).toHaveLength(1);
    const outgoingSignals = mesh.frames.filter(row => row.data?.body?.type === 'signal');
    expect(outgoingSignals[0].data.body.path).toEqual(['phone', 'a', 'b', 'gpu']);
    expect(JSON.stringify(outgoingSignals)).not.toContain('a=fingerprint');
    expect(mesh.frames.find(row => row.data?.body?.data?.op === 'probe').data.body.path).toEqual(['phone', 'gpu']);
    expect(await phone.controller.connectCapability(result.candidates[0])).toBe(false);
    const next = await phone.controller.lookupCapabilities(selector);
    gpu.capabilities = [];
    expect(await phone.controller.connectCapability(next.candidates[0])).toBe(false);
    expect(mesh.errors).toEqual([]);
    await gpu.controller.refreshCapabilities();
    expect((await phone.controller.lookupCapabilities(selector)).candidates).toEqual([]);
  } finally { mesh.close(); }
});

it.each([['near', 'far'], ['far', 'near']])('reaches a search contributor through the quicker of two equal routes (%s)', async (quick, slow) => {
  const mesh = await network(['phone', 'near', 'far', 'searcher']);
  try {
    const phone = mesh.nodes.get('phone'), searcher = mesh.nodes.get('searcher');
    phone.delays = { [quick]: 12, [slow]: 180 };
    for (const relay of ['near', 'far']) { await mesh.link('phone', relay); await mesh.link(relay, 'searcher'); }
    const search = { kind: 'web-search', modelIdentity: 'sha256:' + 'c'.repeat(64) };
    searcher.capabilities.push(search);
    await searcher.controller.refreshCapabilities();
    const { candidates } = await phone.controller.lookupCapabilities(search);
    expect(candidates).toMatchObject([{ peerId: 'searcher', ...search }]);
    expect(await phone.controller.connectCapability(candidates[0])).toBe(true);
    expect(mesh.frames.find(row => row.data?.body?.type === 'signal').data.body.path).toEqual(['phone', quick, 'searcher']);
    expect((await phone.controller.lookupCapabilities(selector)).candidates).toEqual([]);
  } finally { mesh.close(); }
});

it('requires an unexpired admitted provider and a forwarding grant, and repairs replica loss', async () => {
  const mesh = await network(['requester', 'relay', 'gpu', 'spare']);
  try {
    const requester = mesh.nodes.get('requester'), relay = mesh.nodes.get('relay'), gpu = mesh.nodes.get('gpu');
    await mesh.link('requester', 'relay'); await mesh.link('relay', 'gpu');
    gpu.capabilities.push(selector); await gpu.controller.refreshCapabilities();
    expect(gpu.controller.getDirectoryState().publications[0].replicas).toBe(2);
    await mesh.link('gpu', 'spare'); await gpu.controller.refreshCapabilities();
    expect(gpu.controller.getDirectoryState().publications[0].replicas).toBe(3);
    const candidate = (await requester.controller.lookupCapabilities(selector)).candidates[0];
    requester.blocked.add(candidate.participantId);
    expect(await requester.controller.connectCapability(candidate)).toBe(false);
    expect((await requester.controller.lookupCapabilities(selector)).candidates).toEqual([]);
    requester.blocked.clear();
    const lastLease = () => mesh.frames.filter(frame => frame.sender === 'gpu' && frame.data.body?.data?.op === 'put').at(-1).data.body.data.lease;
    const original = lastLease();
    mesh.advance(limits.leaseMs - limits.repairMs);
    await gpu.controller.refreshCapabilities();
    const renewed = lastLease();
    expect(renewed.body.sequence).toBeGreaterThan(original.body.sequence);
    expect(renewed.body.expiresAt).toBeGreaterThan(original.body.expiresAt);
    mesh.advance(limits.repairMs + 1);
    expect((await requester.controller.lookupCapabilities(selector)).candidates).toHaveLength(1);
    mesh.advance(limits.leaseMs + 1);
    expect(requester.controller.getDirectoryState().leases).toBe(0);
    expect((await requester.controller.lookupCapabilities(selector)).candidates).toEqual([]);
    relay.helping = false;
    mesh.unlink('gpu', 'spare'); await gpu.controller.refreshCapabilities();
    expect(gpu.controller.getDirectoryState().publications[0].replicas).toBe(0);
    expect((await requester.controller.lookupCapabilities(selector)).candidates).toEqual([]);
  } finally { mesh.close(); }
});

it('rejects mutated or replayed directory messages and stops a cancelled traversal', async () => {
  const mesh = await network(['one', 'two']);
  try {
    await mesh.link('one', 'two');
    const one = mesh.nodes.get('one'), two = mesh.nodes.get('two');
    await one.controller.lookupCapabilities(selector);
    const row = mesh.frames.find(frame => frame.type === CAPABILITY_DIRECTORY_MESSAGE && frame.data.body.type === 'call');
    const receive = frame => two.controller.receive('one', row.type, frame);
    const fake = structuredClone(row.data); fake.body.data.selector.kind = 'model-files';
    await expect(receive(fake)).rejects.toThrow('signature');
    await expect(receive(row.data)).rejects.toThrow('Duplicate');
    const oversized = structuredClone(row.data);
    oversized.body.path = Array(limits.maxLookupHops + 2).fill('two');
    await expect(receive(oversized)).rejects.toThrow('Invalid directory frame');
    const abort = new AbortController();
    mesh.intercept(frame => {
      if (frame.data?.body?.type === 'call') abort.abort(new Error('stop lookup'));
      return true;
    });
    await expect(one.controller.lookupCapabilities(selector, { signal: abort.signal })).rejects.toThrow('stop lookup');
  } finally { mesh.close(); }
});

it('pages one hot provider bucket without duplicating or skipping a supplier', async () => {
  const suppliers = ['server1', 'server2', 'server3', 'server4', 'server5', 'server6'];
  const mesh = await network(['client', ...suppliers], { bucket: 0 });
  try {
    const client = mesh.nodes.get('client');
    for (const remote of suppliers) {
      await mesh.link('client', remote);
      const provider = mesh.nodes.get(remote);
      provider.capabilities.push(selector); await provider.controller.refreshCapabilities();
      mesh.unlink('client', remote);
    }
    for (const remote of suppliers) await mesh.link('client', remote);
    const first = await client.controller.lookupCapabilities(selector);
    expect(first.candidates).toHaveLength(limits.maxPage);
    const next = await client.controller.lookupCapabilities(selector, { cursor: first.nextCursor });
    expect([...first.candidates, ...next.candidates].map(hit => hit.peerId).sort()).toEqual(suppliers);
    expect(next.nextCursor).toBeNull();
    const probe = await client.controller.lookupCapabilities(selector);
    const chosen = probe.candidates[0];
    mesh.intercept(({ remote, data }) => {
      if (remote === 'client' && data?.body?.type === 'reply' && data.body.data?.available === true) client.attempt = 'replacement';
      return false;
    });
    expect(await client.controller.connectCapability(chosen)).toBe(false);
  } finally { mesh.close(); }
});
