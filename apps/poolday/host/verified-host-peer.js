import { INVALID_IDENTITY_PROOF } from '../../../packages/reploid/src/mesh/index.js';

// Find the connection that belongs to one specific computer, proven by its signed identity.
// Shared by owner pairing and guest join so both trust a host the same way.

const PEER_POLL_MS = 40;

export const waitFor = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) { reject(signal.reason); return; }
  const timer = setTimeout(() => {
    signal?.removeEventListener('abort', onAbort);
    resolve();
  }, ms);
  function onAbort() {
    clearTimeout(timer);
    reject(signal.reason);
  }
  signal?.addEventListener('abort', onAbort, { once: true });
});

const candidatePeers = channel => {
  const peers = typeof channel.getPeers === 'function' ? channel.getPeers() : [];
  const connected = typeof channel.transport?.getConnectedPeers === 'function'
    ? channel.transport.getConnectedPeers().map(peer => peer.id) : [];
  return { peers, ids: [...new Set([...peers.map(peer => peer.peerId), ...connected])] };
};

// Older links may omit the room. A supplied room must match, including on reconnect.
const inRoom = (channel, roomId) => !!channel?.transport && (!roomId || channel.roomId === roomId);

/** An already verified connection to the host on this channel, with its path and ready model, or null. */
export function resolveVerifiedPeer(channel, hostParticipantId, roomId) {
  if (!inRoom(channel, roomId)) return null;
  const { peers, ids } = candidatePeers(channel);
  const states = typeof channel.getPeerStates === 'function' ? channel.getPeerStates() : [];
  for (const peerId of ids) {
    if (!channel.transport.getPeerBinding?.(peerId)) continue;
    if (channel.currentPeer?.(peerId) !== hostParticipantId) continue;
    const peerInfo = peers.find(peer => peer.peerId === peerId) || null;
    const linkState = states.find(item => item.id === peerId) || null;
    return {
      hostPeer: peerId,
      transportPath: linkState?.path || 'connected',
      readyModel: peerInfo?.readiness === 'ready' ? (peerInfo.model || null) : null
    };
  }
  return null;
}

// Identity can finish resolving after a room switch. Check the live channel again both
// before sending a code or command and while accepting the host's reply.
export function currentHostPeer(active, transport, roomId, peer) {
  if (!inRoom(active, roomId) || active.transport !== transport) return null;
  return active.currentPeer(peer);
}

/**
 * Wait up to waitMs for a connection whose verified identity is the host, checking each new binding once.
 * Nothing secret is sent while searching; callers send their code or token only to the returned peer.
 */
export async function findVerifiedHostPeer({ getChannel, hostParticipantId, targetRoomId = null, signal, waitMs,
  now = Date.now, isClosed = () => false, unavailable = 'Connection unavailable', notFound = 'Could not find the verified computer on this connection. Confirm it is online and retry.' }) {
  const deadline = now() + Math.max(0, waitMs);
  const checkedBindings = new Map();
  while (!isClosed()) {
    signal.throwIfAborted();
    const active = getChannel();
    if (!active?.transport) throw new Error(unavailable);
    if (targetRoomId && active.roomId !== targetRoomId) {
      throw new Error('Swarm connection moved away from the requested room');
    }
    const roomId = targetRoomId || active.roomId, transport = active.transport;
    const currentPeer = peer => currentHostPeer(getChannel(), transport, roomId, peer);
    const existing = resolveVerifiedPeer(active, hostParticipantId);
    if (existing) return { channel: active, hostPeer: existing.hostPeer, currentPeer };
    for (const peerId of candidatePeers(active).ids) {
      signal.throwIfAborted();
      const binding = active.transport?.getPeerBinding?.(peerId);
      if (!binding) continue;
      const bindingKey = JSON.stringify(binding);
      if (checkedBindings.get(peerId) === bindingKey) continue;
      checkedBindings.set(peerId, bindingKey);
      try {
        if (await active.verifyPeer(peerId, signal) === hostParticipantId) return { channel: active, hostPeer: peerId, currentPeer };
      } catch { /* Keep checking other connected peers without disclosing anything. */ }
    }
    if (now() >= deadline) break;
    await waitFor(Math.min(PEER_POLL_MS, Math.max(1, deadline - now())), signal);
  }
  throw new Error(notFound);
}

// A proof has this long, and a computer that gave none is asked again after this long. Both double up to their limit.
const PROOF_MS = 2500, MAX_PROOF_MS = 10000;
const RETRY_MS = 1000, MAX_RETRY_MS = 30000;
// About four minutes without an answer. A new connection, or opening the page again, starts over.
const MAX_FAILURES = 10;
const doubled = (base, times, limit) => Math.min(base * 2 ** times, limit);

/**
 * Keep looking for a remembered host among the computers connected now, so a host that returns after a reload, a
 * restart or behind another peer is found without waiting for its next advertisement. A computer that proves to be
 * someone else, or whose proof does not hold, is not asked again on that connection. One that gave no answer, as a
 * busy computer may, is asked again a bounded number of times.
 * Call refresh() whenever connections may have changed. target() returns the remembered host, or null for none.
 * Only the identity proof is asked of a peer; nothing the person wrote, and no code or token, is sent.
 */
export function createHostRecheck({ getChannel, target, onVerified }) {
  const askedOn = new WeakMap();
  let probe = null, retry = null;
  const openConnections = channel => (channel.getPeerStates?.() || []).filter(peer => peer.channelState === 'open' && peer.attemptId);

  function cancel() {
    clearTimeout(retry);
    const ended = probe;
    probe = null;
    ended?.controller.abort();
  }

  /** Whether the running proof still concerns the remembered host, this room's transport and that same connection. */
  const isCurrent = running => {
    const channel = getChannel();
    return probe === running && target() === running.wanted && inRoom(channel, running.wanted.roomId)
      && channel.transport === running.transport
      && openConnections(channel).some(peer => peer.id === running.next.id && peer.attemptId === running.next.attemptId);
  };

  function refresh() {
    if (probe && !isCurrent(probe)) cancel();
    clearTimeout(retry);
    const channel = getChannel(), wanted = target();
    if (probe || !wanted || !inRoom(channel, wanted.roomId)
      || resolveVerifiedPeer(channel, wanted.hostParticipantId)) return;
    const transport = channel.transport, connections = openConnections(channel);
    // What a connection answered while another host was sought says nothing about how long to wait for this one.
    if (askedOn.get(transport)?.host !== wanted.hostParticipantId) askedOn.set(transport, { host: wanted.hostParticipantId, asked: new Map() });
    const { asked } = askedOn.get(transport);
    for (const id of asked.keys()) if (!connections.some(peer => peer.id === id)) asked.delete(id);
    const next = connections.map(peer => {
      const before = asked.get(peer.id);
      return before?.attemptId === peer.attemptId ? before : { id: peer.id, attemptId: peer.attemptId, failures: 0, at: 0 };
    }).sort((a, b) => a.at - b.at)[0];
    if (!next || next.at === Infinity) return;
    const wait = next.at - performance.now();
    if (wait > 0) { retry = setTimeout(refresh, wait); return; }
    asked.set(next.id, next);
    const running = { controller: new AbortController(), wanted, transport, next };
    probe = running;
    void prove(channel, running);
  }

  async function prove(channel, running) {
    const { controller, next, wanted } = running;
    let participant = null, final = false;
    try {
      // Asked in the same turn that chose this channel, so a room change cannot come between them.
      participant = await channel.verifyPeer(next.id, AbortSignal.any([controller.signal,
        AbortSignal.timeout(doubled(PROOF_MS, next.failures, MAX_PROOF_MS))]));
    } catch (error) { final = error?.code === INVALID_IDENTITY_PROOF; }
    if (probe !== running) return;
    const current = isCurrent(running);
    probe = null;
    if (current) {
      next.at = participant || final || next.failures + 1 >= MAX_FAILURES ? Infinity
        : performance.now() + doubled(RETRY_MS, next.failures, MAX_RETRY_MS);
      next.failures++;
      if (participant === wanted.hostParticipantId) { onVerified(); return; }
    }
    refresh(); // Also picks up a connection that opened during this proof.
  }

  return Object.freeze({ refresh, cancel });
}
