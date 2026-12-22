/**
 * @fileoverview The providing side of a direct connection (direct-messages.js): one address that gives the computers its
 * owner named this provider's signed advert, and takes one signed WebRTC offer at a time from them. A question is
 * checked in this order, and nothing is kept or opened before all of it passed: its size and form, its sender's place
 * among the named, its signature, recipient, age and life, its offer, that it was never used, that it names an advert
 * this process gave out, and that no other job is connected. A connection on which nothing runs or was said for a while,
 * as one whose requester was killed, gives way to the next request.
 */
import config from '../../shared/pool/pool-config.json' with { type: 'json' };
import { createPackPeerProvider } from '../../shared/pool/peer-pack-provider.js';
import { directPeerConnection, openDirectChannel } from './direct-connect.js';
import { readRequest, signAnswer } from './direct-messages.js';
import { refusal, serveQuestions } from './signed-http.js';

const { operationNetwork: network, peerJobs: policy } = config;
export const DIRECT_JOBS_PATH = '/jobs';
const MAX_ADVERTS = 64;
// WebRTC notices a killed requester only after longer than another one waits to connect (network.connectionMs).
const QUIET_MS = 5000;
/** Adds `hash` to `map` until `expiresAt`, dropping what has expired. */
const keep = (map, hash, expiresAt) => {
  for (const [known, until] of map) if (until <= Date.now()) map.delete(known);
  map.set(hash, Date.parse(expiresAt));
};

/** The same surface as a provider in a room (shared/pool/operation-room-network.js), and its `address` once started. */
export function createDirectProvider({ host, port, identity, models, journal, observeCapabilities, authorize, admitRequester,
  adapterResolver = null, executor, RTCPeerConnectionImpl, onError = () => {} }) {
  if (typeof observeCapabilities !== 'function' || typeof authorize !== 'function' || typeof admitRequester !== 'function') {
    throw new TypeError('A direct provider needs its observations, its admission and the requesters it answers');
  }
  const NativePeerConnection = directPeerConnection(RTCPeerConnectionImpl);
  // Adverts live in memory, so a restarted provider takes no request made for the one before it. `used`: the requests
  // taken, each until it would no longer be valid.
  const adverts = new Map(), used = new Map(), listeners = new Set(), disconnected = new Set();
  let provider = null, service = null, current = null, closed = false;
  const bus = {
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    onDisconnect(fn) { disconnected.add(fn); return () => disconnected.delete(fn); },
    async send(message) {
      if (!current?.channel.bus || current.requesterId !== message.toPeerId) throw new Error('requester disconnected');
      current.heardAt = Date.now();
      await current.channel.bus.send(message);
    }
  };

  const advertise = async () => {
    const advert = await provider.createAdvert({ capabilities: await observeCapabilities(provider.getState()),
      limits: network.requestLimits, expiresAt: Date.now() + network.advertLifetimeMs });
    keep(adverts, advert.messageHash, advert.expiresAt);
    if (adverts.size > MAX_ADVERTS) adverts.delete(adverts.keys().next().value);
    return advert;
  };

  /** Opens the one connection of `request`; its answer goes back signed, and it has one connection time to open. */
  const accept = async ({ fromPeerId: requesterId, body: { assignmentId, offer } }, gone) => {
    const answered = Promise.withResolvers();
    let ended = false;
    const close = () => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      answered.reject(refusal(409, 'the connection did not open'));
      if (current === connection) current = null;
      for (const fn of disconnected) fn('requester disconnected', { requesterId });
      connection.channel.close();
    };
    const timer = setTimeout(close, network.connectionMs);
    const channel = openDirectChannel({ offer, exchange: answered.resolve, RTCPeerConnectionImpl: NativePeerConnection, install(opened) {
      clearTimeout(timer);
      // A connection carries its own requester's messages and no other's.
      opened.subscribe(message => {
        if (message?.fromPeerId !== requesterId) return;
        connection.heardAt = Date.now();
        for (const fn of listeners) fn(message);
      });
      opened.onDisconnect(close);
    } });
    const connection = current = { requesterId, assignmentId, channel, close, heardAt: Date.now() };
    channel.open().catch(error => { answered.reject(refusal(400, 'the offer could not be used')); if (!ended) onError(error); close(); });
    gone.addEventListener('abort', close, { once: true });
    try { return await answered.promise; } finally { gone.removeEventListener('abort', close); }
  };

  /** Nothing runs or waits on the current connection, and neither side said anything on it for a while. */
  const quiet = () => {
    const { active, queued } = provider.getState();
    return !active && queued === 0 && Date.now() - current.heardAt >= QUIET_MS;
  };

  const answer = async (message, { gone }) => {
    const { request, connects } = await readRequest(message, { identity, admits: admitRequester });
    if (closed) throw refusal(503, 'this computer is stopping');
    if (gone.aborted) throw refusal(409, 'the asker hung up');
    // Nothing waits from here until the request is kept as used, or its connection is made, so of two copies one is refused.
    if (used.has(request.messageHash)) throw refusal(403, 'this request was used before');
    // Its used hash may be dropped from now on, so one that ran out while it was checked is refused too.
    if (Date.parse(request.expiresAt) <= Date.now()) throw refusal(400, 'peer message expired');
    keep(used, request.messageHash, request.expiresAt);
    if (!connects) return advertise();
    const { advertHash, assignmentId } = request.body;
    if (!(adverts.get(advertHash) > Date.now())) throw refusal(409, 'the advert it names is not a current one of this computer');
    // The requester connecting again for the same job replaces its connection: the earlier one is dead on its side.
    const again = current?.requesterId === request.fromPeerId && current.assignmentId === assignmentId;
    if (current && !again && !quiet()) throw refusal(409, 'it is connected for another job');
    current?.close();
    return signAnswer(identity, request, await accept(request, gone));
  };

  return {
    async start() {
      if (provider) throw new Error('This provider was already started');
      provider = createPackPeerProvider({ identity, models, authorize, adapterResolver, executor, bus, policy, journal, onError,
        // A requester that reconnects within a connection's time, as a restarted server does, keeps its running job.
        reconnectGraceMs: network.connectionMs });
      service = await serveQuestions({ host, port, path: DIRECT_JOBS_PATH, answer, onError });
    },
    async close() {
      closed = true;
      current?.close();
      try { await provider?.close(); } finally { await service?.close(); }
    },
    get address() { return service?.address ?? null; },
    get port() { return service?.port ?? null; },
    getState: () => ({ sharing: service !== null && !closed, connections: current ? 1 : 0, execution: provider?.getState() ?? null })
  };
}
