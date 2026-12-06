// @vitest-environment happy-dom
// With an earning account, the browser product session requests as the participant it registered for that
// account (host/credits/browser.js), so a charged route's requester is the paying account's device. Without
// one, each connection keeps its own identity. The product session and work swarm are the shipped modules;
// only the signaling mesh, transport, identity storage, model-file IO and peer-offer lock are injected.
import { afterEach, expect, it, vi } from 'vitest';
import { createSigningIdentity } from '../../packages/reploid/src/artifacts/identity.js';
import { resolveConfig } from '../../shared/vendor/reploid/config/index.js';
import { memoryStorage } from '../helpers/memory-storage.js';

const ports = vi.hoisted(() => ({ connection: null, bound: [], saved: 0, meshes: [] }));
vi.mock('../../shared/pool/identity.js', async original => ({ ...await original(), getPoolAuthToken: async () => 'fixture-search-token' }));
vi.mock('../../shared/identity.js', async original => ({ ...await original(),
  ensureIdentityBundle: async () => ports.connection, saveIdentityBundle: async () => { ports.saved += 1; } }));
vi.mock('../../shared/vendor/reploid/mesh/index.js', async original => ({ ...await original(),
  createPeerGenerationMesh: ({ ports: input }) => {
    let identity = null;
    const mesh = { async connect() { identity = await input.identity.ensure({}); input.createTransport(); }, async close() {},
      save: bundle => input.identity.save(bundle), rotate: value => input.identity.rotate(value),
      getSwarmSnapshot: () => ({ peerId: identity?.peerId ?? null, connectionState: identity ? 'connected' : 'disconnected', peers: [] }) };
    ports.meshes.push(mesh);
    return mesh;
  },
  createAutomaticPartitions: options => { ports.bound.push(options.identity.peerId); return { getModels: () => [], subscribe: () => () => {}, close: async () => {}, getState: () => ({}) }; }
}));
vi.mock('../../shared/vendor/reploid/transport/index.js', async original => ({ ...await original(),
  createSwarmTransport: () => ({ disconnect() {}, onMessage() {}, offMessage() {}, sendToPeer() {}, getPeerId: () => 'transport-requester', getConnectedPeers: () => [] }) }));
vi.mock('../../apps/poolday/host/work-model-files.js', async original => ({ ...await original(),
  createWorkModelFiles: () => ({ async attach() {}, async close() {}, announce() {}, getState: () => ({ sharing: false, preparing: false }) }) }));
vi.mock('../../apps/poolday/host/work-peer-offers.js', () => ({ createWorkPeerOffers: () => ({
  acquire: async () => 'transport-requester', attach: async () => {}, close() {}, getState: () => null }) }));
import { createProductSession } from '../../apps/poolday/host/product-session.js';
import { createBrowserWebAccess } from '../../apps/poolday/host/web-access.js';

const cleanups = [];
afterEach(async () => {
  await Promise.allSettled(cleanups.splice(0).map(close => close()));
  Object.assign(ports, { connection: null, bound: [], saved: 0, meshes: [] });
});
const open = async (participantIdentity, options = {}) => {
  const host = await createProductSession({ storage: memoryStorage(), operationNetwork: null, canonical: null, ordered: null, networkOptions: () => ({}),
    swarmNetworkOptions: () => ({ autoConnect: true, discoveryScope: 'public', config: resolveConfig({ overrides: { mesh: { roomId: 'mesh' } } }) }),
    ...(participantIdentity ? { participantIdentity } : {}), ...options });
  cleanups.push(() => host.close());
  return host;
};

it('offers an attached browser as its own search route only while it is on, disclosed and no search server is set', async () => {
  ports.connection = await createSigningIdentity({ algorithm: 'Ed25519' });
  const bridge = { id: 'attached-browser', search: vi.fn(async () => []), fetch: vi.fn() };
  const attachment = { server: 'search.example.org', searchProvider: 'device-browser-extension' };
  // Without a disclosure path the adapter answers a direct call but never qualifies for per-answer search.
  const undisclosed = await open(null, { webAccess: { ...attachment, enabled: () => true, access: createBrowserWebAccess({ bridge, authorized: () => true }) } });
  expect(undisclosed.browserSearch.available()).toBe(true);
  expect(undisclosed.browserSearch.qualified()).toBe(false);
  expect(undisclosed.chat.preferredSearchRoute()).toBeNull();
  await undisclosed.browserSearch.provider.search('public question', {});
  expect(bridge.search).toHaveBeenCalledWith('public question', {}, undefined);
  bridge.search.mockClear();

  let on = false;
  const describeDisclosure = ({ id, version }) => ({ schema: 'reploid.auxiliary-path/v1', id, version,
    hops: [{ recipient: 'https://search.example.org', placement: 'remote', disclosure: 'plaintext' }] });
  const host = await open(null, { webAccess: { ...attachment, enabled: () => on, access: createBrowserWebAccess({ bridge, authorized: () => on, describeDisclosure }) } });
  // Injecting the attachment enables nothing.
  expect(host.webSearch.state().url).toBe('');
  expect(host.chat.preferredSearchRoute()).toBeNull();
  on = true;
  // No MCP server is set: the chat selects the browser route, and its permission names the attachment's service.
  expect(host.chat.preferredSearchRoute()).toBe('browser-search');
  expect(host.browserSearch.provider).toMatchObject({ searchProvider: 'device-browser-extension', searchServer: 'search.example.org' });
  expect(host.deviceSearch.qualified()).toBe(false);
  // A search server takes the browser route's place: withdrawn at once, and the server's route needs its own switch.
  host.webSearch.configure({ url: 'https://mcp.example.net/mcp' });
  expect(host.chat.preferredSearchRoute()).toBeNull();
  await expect(host.browserSearch.provider.search('another question', {})).rejects.toThrow('Device search is off');
  host.webSearch.setEnabled(true);
  expect(host.chat.preferredSearchRoute()).toBe('device-search');
  host.webSearch.configure({ url: '' });
  expect(host.chat.preferredSearchRoute()).toBe('browser-search');
  on = false;
  expect(host.chat.preferredSearchRoute()).toBeNull();
  expect(bridge.search).not.toHaveBeenCalled();
});

it('uses the existing browser identity for protected server-search requests', async () => {
  ports.connection = await createSigningIdentity({ algorithm: 'Ed25519' });
  const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
    schema: 'reploid.server-search-status/v1', enabled: true, provider: 'brave'
  }), { headers: { 'Content-Type': 'application/json' } }));
  try {
    const host = await open();
    await host.search.refresh();
    expect(host.search.available()).toBe(true);
    expect(fetcher).toHaveBeenCalledWith('/api/retrieval/status', expect.objectContaining({
      headers: expect.objectContaining({ Authorization: 'Bearer fixture-search-token' })
    }));
  } finally { fetcher.mockRestore(); }
});

it('requests as the registered participant when the earning account supplies one, and as the connection identity otherwise', async () => {
  const registered = await createSigningIdentity({ algorithm: 'Ed25519' });
  ports.connection = await createSigningIdentity({ algorithm: 'Ed25519' });
  const host = await open(async () => registered);
  await vi.waitFor(() => expect(host.swarm.partitions.requesterIdentity()).toBe(registered.peerId), { timeout: 5000 });
  expect(ports.bound).toEqual([registered.peerId]);
  // Connection counters are saved to the copy only; the registered identity is never rotated or stored by the swarm.
  await ports.meshes[0].save({ ...registered, contribution: { receiptsConsumed: 1 } });
  expect(ports.saved).toBe(0);
  expect(() => ports.meshes[0].rotate({})).toThrow('does not rotate here');
  expect(registered).not.toHaveProperty('contribution');

  // A page without an earning service resolves no identity: the connection's own identity applies.
  const plain = await open(async () => null);
  await vi.waitFor(() => expect(plain.swarm.partitions.requesterIdentity()).toBe(ports.connection.peerId), { timeout: 5000 });
}, 20000);
