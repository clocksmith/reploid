/** Complete operations reuse room rendezvous, signaling, transport and durable execution. */
import config from './pool-config.json' with { type: 'json' };
import { runPeerOperationJob, PEER_ROOM_VERSION } from './peer-room.js';
import { openOperationConnection as connection, connectOperationProvider } from './operation-room-connect.js';
import { createPackPeerProvider } from './peer-pack-provider.js';
import { verifyPackPeerMessage, packPeerModel } from './peer-pack-job.js';
import { PEER_MESSAGE_TYPES } from './peer-protocol.js';
import { hashDopplerEvidence } from './executable-pack.js';
import { snapshotPackOperationData as snapshot } from './pack-operation.js';

const assert = (ok, message) => { if (!ok) throw new Error(`Operation room: ${message}`); };
const post = (channel, roomId, type, body) => channel.postMessage({ peerRoomVersion: PEER_ROOM_VERSION,
  roomId, type, body, createdAt: new Date().toISOString() });
function settings(input) {
  const policy = snapshot(input);
  assert(policy.schema === 'reploid.pool.operation-network-policy/v1', 'network policy required');
  for (const key of ['discoveryMs', 'advertMs', 'advertLifetimeMs', 'connectionMs', 'maxConnections', 'maxChannelBytes',
    'channelTimeoutMs', 'maxPendingIce', 'pendingIceMs']) assert(Number.isSafeInteger(policy[key]) && policy[key] > 0, `${key} required`);
  assert(typeof policy.dataChannelLabel === 'string' && policy.dataChannelLabel.length > 0, 'data channel label required');
  assert(policy.maxConnections === 1, 'the complete-job provider supports one connection');
  return policy;
}
export function createOperationRoomNetwork({ roomId, roomBusFactory, requesterClient, rtcConfig,
  policy: input = config.operationNetwork, jobPolicy = config.peerJobs }) {
  const policy = settings(input);
  assert(roomId && typeof roomBusFactory === 'function' && requesterClient && rtcConfig, 'room, requester and RTC configuration required');
  return Object.freeze({
    async describe({ model }) {
      const channel = roomBusFactory({ roomId, role: 'requester' });
      const adverts = new Map();
      const handler = event => {
        const message = event.data, advert = message?.body?.advert;
        if (message?.roomId === roomId && message.type === 'provider-advert' && advert?.body?.schema === jobPolicy.schemas.providerAdvert) {
          if (adverts.size < jobPolicy.assignmentPolicy.maxCandidates || adverts.has(advert.fromPeerId)) adverts.set(advert.fromPeerId, advert);
        }
      };
      channel.addEventListener('message', handler);
      try {
        await post(channel, roomId, 'provider-advert-request', { schema: 'reploid.peer.operation-discovery/v1', model });
        await new Promise(resolve => setTimeout(resolve, policy.discoveryMs));
        return snapshot({ adverts: [...adverts.values()], resources: policy.requestResources, limits: policy.requestLimits });
      } finally { channel.removeEventListener('message', handler); channel.close(); }
    },
    run({ request, providerAdverts, signal, onPartial }) {
      return runPeerOperationJob({ requesterClient, request, providerAdverts, signal, onPartial, policy: jobPolicy,
        connectTransport: ({ providerId, assignment, signal }) => connectOperationProvider({ roomId, roomBusFactory, rtcConfig,
          policy, providerId, assignment, signal,
          createTicket: ({ assignment: value }) => requesterClient.createPeerOperationConnection({ assignment: value, policy: jobPolicy }) }) });
    }
  });
}

/**
 * Calling start is explicit provider participation. Discovery alone never enables execution. `authorize(job)` decides each
 * signed job. `admitRequester(peerId)`, for a provider that answers only certain requesters, decides before anything is
 * opened for a connection ticket: a refused requester gets no answer, no address and no place among the connections.
 */
export function createOperationRoomProvider({ roomId, roomBusFactory, identity, models, observeCapabilities, authorize,
  admitRequester = () => true, adapterResolver = null, executor, rtcConfig, RTCPeerConnectionImpl, journal, policy: input = config.operationNetwork, jobPolicy = config.peerJobs, onError = () => {} }) {
  const policy = settings(input);
  assert(typeof observeCapabilities === 'function' && typeof authorize === 'function', 'explicit observations and admission required');
  models = snapshot(models);
  let channel, provider, interval, closed = true, announcing = null, latest = null;
  // `retired`: tickets whose connection ended, kept until they expire, so a copy replayed in the room opens nothing.
  const connections = new Map(), listeners = new Set(), disconnected = new Set(), issued = new Map(), retired = new Map();
  const hub = { subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    onDisconnect(fn) { disconnected.add(fn); return () => disconnected.delete(fn); },
    async send(message) { const peer = [...connections.values()].find(row => row.requesterId === message.toPeerId && row.bus);
      assert(peer, 'requester disconnected'); await peer.bus.send(message); } };
  // An answer to a discovery request names its requestId, so the asker can tell it from adverts the room replays.
  const echo = requestId => (typeof requestId === 'string' && requestId.length > 0 && requestId.length <= 128 ? { requestId } : {});
  const announce = async requestId => {
    if (closed) return;
    if (announcing) { await announcing; if (latest && !closed) await post(channel, roomId, 'provider-advert', { advert: latest, ...echo(requestId) }); return; }
    if (latest && Date.now() - Date.parse(latest.createdAt) < policy.advertMs) {
      await post(channel, roomId, 'provider-advert', { advert: latest, ...echo(requestId) }); return;
    }
    announcing = (async () => {
    for (const [hash, advert] of issued) if (Date.parse(advert.expiresAt) <= Date.now()) issued.delete(hash);
    for (const [hash, expiresAt] of retired) if (expiresAt <= Date.now()) retired.delete(hash);
    const advert = await provider.createAdvert({ capabilities: await observeCapabilities(provider.getState()),
      limits: policy.requestLimits, expiresAt: Date.now() + policy.advertLifetimeMs });
    if (closed) return;
    issued.set(advert.messageHash, advert);
    latest = advert;
    await post(channel, roomId, 'provider-advert', { advert, ...echo(requestId) });
    })();
    try { await announcing; } finally { announcing = null; }
  };
  const receive = async event => {
    const message = event.data;
    if (closed || message?.roomId !== roomId) return;
    if (message.type === 'provider-advert-request') { await announce(message.body?.requestId); return; }
    const ticket = message.body?.ticket;
    if (message.type !== 'peer-run-request' || message.body?.schema !== 'reploid.peer.operation-connect/v1' || ticket?.toPeerId !== identity.keyId) return;
    await verifyPackPeerMessage(ticket, { type: PEER_MESSAGE_TYPES.HEARTBEAT, recipient: identity.keyId, policy: jobPolicy });
    assert(admitRequester(ticket.fromPeerId) === true, 'requester not admitted');
    const body = ticket.body;
    assert(body.schema === 'reploid.peer.operation-connect/v1' && body.requesterId === ticket.fromPeerId
      && body.providerId === identity.keyId && typeof body.assignmentId === 'string' && body.assignmentId.length > 0
      && body.assignmentId.length <= jobPolicy.limits.maxIdentityCharacters
      && Date.parse(issued.get(body.providerAdvertHash)?.expiresAt) > Date.now(), 'connection ticket rejected');
    assert((await Promise.all(models.map(model => hashDopplerEvidence(packPeerModel(model))))).includes(await hashDopplerEvidence(body.model)), 'unknown connection model');
    if (closed) return;
    const existing = connections.get(body.assignmentId);
    assert(!existing || existing.requesterId === ticket.fromPeerId, 'connection belongs to a different requester');
    // A ticket whose connection ended never opens another. A newer ticket for the same assignment is its requester
    // connecting again, after a restart or a lost connection: the old connection is dead on that side, so it is
    // replaced. The same ticket again is a repeat and changes nothing; an older one is a replay and is refused.
    assert(!retired.has(ticket.messageHash), 'connection ticket already used');
    if (existing && existing.ticketHash !== ticket.messageHash) {
      assert(Date.parse(ticket.createdAt) > existing.ticketCreatedAt, 'connection ticket is older than the current one');
      existing.close();
    }
    if (!connections.has(body.assignmentId)) {
      assert(connections.size < policy.maxConnections, 'connection limit reached');
      let timer;
      // A requester that asks for it signals under this ticket's hash; an older page under the assignment.
      const sessionId = message.body.session === 'ticket' ? ticket.messageHash : body.assignmentId;
      const peer = connection({ channel, roomId, assignmentId: body.assignmentId, sessionId, localPeerId: identity.keyId,
        remotePeerId: ticket.fromPeerId, initiator: false, rtcConfig, policy, RTCPeerConnectionImpl, install(bus) {
          clearTimeout(timer);
          // The room's signals are unsigned, so whoever opened this channel is known only by what it signs: a connection
          // carries its own requester's messages and no other's.
          bus.subscribe(value => { if (value?.fromPeerId === peer.requesterId) for (const fn of listeners) fn(value); });
          bus.onDisconnect(() => { peer.close(); });
        } });
      const closePeer = peer.close;
      let peerClosed = false;
      peer.close = () => {
        if (peerClosed) return;
        peerClosed = true; clearTimeout(timer);
        if (ticketExpiresAt > Date.now()) retired.set(peer.ticketHash, ticketExpiresAt);
        if (connections.get(body.assignmentId) === peer) connections.delete(body.assignmentId);
        for (const fn of disconnected) fn('requester disconnected', { requesterId: peer.requesterId });
        closePeer();
      };
      peer.requesterId = ticket.fromPeerId;
      peer.ticketHash = ticket.messageHash;
      peer.sessionId = sessionId;
      peer.ticketCreatedAt = Date.parse(ticket.createdAt);
      const ticketExpiresAt = Date.parse(ticket.expiresAt);
      connections.set(body.assignmentId, peer);
      timer = setTimeout(() => peer.close(), policy.connectionMs);
      void peer.transport.connect().catch(error => { clearTimeout(timer); peer.close(); onError(error); });
    }
    const current = connections.get(body.assignmentId);
    await post(channel, roomId, 'peer-run-accepted', { schema: 'reploid.peer.operation-ready/v1', assignmentId: body.assignmentId,
      providerId: identity.keyId, ticketHash: ticket.messageHash, ...(current?.sessionId === ticket.messageHash ? { session: 'ticket' } : {}) });
  };
  const handler = event => { void receive(event).catch(onError); };
  const close = async () => {
    closed = true; clearInterval(interval);
    channel?.removeEventListener('message', handler);
    for (const peer of connections.values()) peer.close();
    connections.clear(); issued.clear(); retired.clear(); latest = null;
    try { await provider?.close(); } finally { channel?.close(); }
  };
  return {
    async start() {
      assert(closed, 'provider is already sharing'); closed = false;
      try {
      channel = roomBusFactory({ roomId, role: 'provider', localPeerId: identity.keyId });
      // The journal defaults to this page's IndexedDB; a host without one supplies its own.
      // A requester that reconnects within a connection's time, as a restarted server does, keeps its running job.
      provider = createPackPeerProvider({ identity, models, authorize, adapterResolver, executor, bus: hub, policy: jobPolicy, onError,
        reconnectGraceMs: policy.connectionMs,
        ...(journal ? { journal } : {}) });
      channel.addEventListener('message', handler);
      interval = setInterval(() => { void announce().catch(onError); }, policy.advertMs);
      await announce();
      } catch (error) { await close(); throw error; }
    },
    close,
    getState() { return { sharing: !closed, connections: connections.size, execution: provider?.getState() ?? null }; }
  };
}
