import { fingerprint } from './sdp-fingerprint.js';
import { createCapabilityDirectory } from './capability-directory.js';
import { CAPABILITY_DIRECTORY_MESSAGE } from './capability-directory-wire.js';
import directoryLimits from './capability-directory-policy.json' with { type: 'json' };
import defaults from './introduction-policy.json' with { type: 'json' };
import { freezeJson } from '../config/index.js';
import { boundedSnapshot, createContact, verifyContact, sealIntroduction,
  verifyIntroduction, openIntroduction } from './introduction-records.js';

export const INTRODUCTION_CONTACT = 'reploid:introduction-contact';
export const INTRODUCTION_SIGNAL = 'reploid:introduction-signal';
const assert = (value, message) => { if (!value) throw new Error(message); };

/** Signed peer introductions and optional bounded capability discovery. Admission and forwarding have separate grants. */
export async function createPeerIntroductions({ transport, identity, roomId, authorize, createAdmission, policy = defaults,
  directory: directoryOptions, now = Date.now, onError = () => {} }) {
  policy = freezeJson(structuredClone({ maxRoutingContacts: defaults.maxRoutingContacts, contactFanout: defaults.contactFanout,
    directoryWarmupMs: defaults.directoryWarmupMs, ...policy }));
  assert(policy.schema === defaults.schema && Object.keys(defaults).every(key => key === 'schema'
    || Number.isSafeInteger(policy[key]) && policy[key] > 0), 'Invalid introduction policy');
  assert(typeof authorize === 'function', 'Introduction authorization is required');
  identity = structuredClone(identity);
  const peerId = transport.getPeerId();
  const publicMesh = transport.isPublicMesh?.() === true;
  // Each lease and follow ticket can also retain one signed remote contact.
  const directorySlots = directoryOptions ? 2 * directoryLimits.maxLeases : 0;
  const maxContacts = publicMesh ? Math.min(policy.maxRoutingContacts, defaults.maxRoutingContacts - directorySlots) : policy.maxContacts;
  const contacts = new Map(), attempts = new Map(), seen = new Map();
  let closed = false, contact = await createContact({ identity, peerId, roomId, sequence: now(), policy, createAdmission, now: now() });
  let directory, rotating = null, warmup = null;
  const direct = remote => transport.isDirectPeer?.(remote) ?? transport.getConnectedPeers().some(peer => peer.id === remote && peer.metadata?.transport !== 'signaling-relay');
  const blocked = id => id && directoryOptions?.isBlocked?.(id) === true;
  const allowedEndpoints = ({ contact, from, to }) => [contact?.body.peerId, contact?.body.participantId, from?.body.peerId,
    from?.body.participantId, to, contacts.get(to)?.record.body.participantId].every(id => !blocked(id));
  let inFlight = 0, windowStart = now(), windowCount = 0;
  const alive = () => assert(!closed, 'Introductions are closed');
  const permitted = async (action, details) => {
    alive();
    assert(allowedEndpoints(details) && await authorize(freezeJson({ action, roomId, ...structuredClone(details) })) === true && allowedEndpoints(details),
      `Introduction ${action} denied`);
    alive();
  };
  const prune = () => {
    for (const [key, value] of seen) if (value <= now()) seen.delete(key);
    for (const [key, value] of contacts) if (value.record.body.expiresAt <= now()) contacts.delete(key);
    for (const [key, value] of attempts) if (value.expiresAt <= now()) {
      attempts.delete(key); value.release?.(); if (!value.established) transport.cancelIntroduction?.(key, value.id);
    }
  };
  async function bounded(operation) {
    alive(); prune();
    if (now() - windowStart >= policy.windowMs) { windowStart = now(); windowCount = 0; }
    assert(inFlight < policy.maxPending && windowCount < policy.maxMessagesPerWindow, 'Introduction rate limit');
    inFlight++; windowCount++;
    try { return await operation(); } finally { inFlight--; }
  }
  async function retain(input, route, via = null) {
    const record = await verifyContact(input, { roomId, policy, now: now() });
    alive();
    assert(record.body.peerId !== peerId, 'Self introduction');
    await permitted('admit', { contact: record });
    const previous = contacts.get(record.body.peerId);
    if (previous) {
      assert(previous.record.body.participantId === record.body.participantId, 'Contact identity collision');
      assert(record.body.sequence >= previous.record.body.sequence, 'Stale contact sequence');
      if (record.body.sequence === previous.record.body.sequence) {
        assert(JSON.stringify(record.body) === JSON.stringify(previous.record.body), 'Contact sequence collision');
      }
    }
    if (publicMesh && !previous && contacts.size >= maxContacts && via === record.body.peerId && direct(via)) {
      const expendable = [...contacts.keys()].find(remote => !direct(remote) && !attempts.has(remote));
      if (expendable) contacts.delete(expendable);
    }
    assert(previous || contacts.size < maxContacts, 'Contact allocation exhausted');
    const keepRoute = previous?.via === record.body.peerId && direct(record.body.peerId);
    contacts.set(record.body.peerId, { record, route: keepRoute ? previous.route : route, via: keepRoute ? previous.via : via,
      announced: previous?.announced });
    return record;
  }
  const directRoute = via => async envelope => {
    const neighbor = contacts.get(via)?.record;
    if (neighbor) await permitted('connect', { contact: neighbor });
    assert(!blocked(via), 'Introduction route blocked');
    return transport.sendToPeer(via, INTRODUCTION_SIGNAL, envelope);
  };
  async function publish(remote, payload, route) {
    alive();
    const recipient = contacts.get(remote)?.record;
    assert(recipient && recipient.body.expiresAt > now() && contact.record.body.expiresAt > now(), 'Contact expired');
    await permitted('connect', { contact: recipient });
    const record = await sealIntroduction({ identity, contact, recipient, payload, policy, now: now() });
    await permitted('connect', { contact: recipient });
    assert(await route({ record, forwarded: false }) !== false, 'Introduction route unavailable');
    alive();
  }
  function exchange(remote, attempt) {
    return { attemptId: attempt.id, isActive: () => !closed && attempts.get(remote) === attempt, publish(message) {
      const payload = { ...boundedSnapshot(message, policy.maxMessageBytes), attemptId: attempt.id };
      // Preserve offer/answer/candidate order even when signing completes asynchronously.
      attempt.sending = attempt.sending.then(async () => {
        alive(); assert(attempts.get(remote) === attempt, 'Introduction attempt superseded');
        await publish(remote, payload, attempt.route);
      });
      attempt.sending.catch(error => { if (!closed) onError(error); });
      return attempt.sending;
    } };
  }
  function allocate(remote, id, route) {
    assert(attempts.has(remote) || attempts.size < policy.maxPending, 'Introduction attempt allocation exhausted');
    const attempt = { id, route, expiresAt: now() + policy.messageTtlMs, sending: Promise.resolve() };
    attempts.set(remote, attempt);
    return attempt;
  }
  // A peer already connected, already being introduced, or still opening a direct negotiation needs no introduction.
  // Replacing an opening direct negotiation trades a path both peers are completing for one through an introducer.
  const reachable = remote => transport.getConnectedPeers().some(peer => peer.id === remote) || attempts.has(remote)
    || transport.isOpeningDirectly?.(remote) === true;
  async function connectRecord(record, route, signal) {
    signal?.throwIfAborted();
    if (reachable(record.body.peerId)) return;
    assert((transport.canConnectPeer?.(record.body.peerId) ?? transport.getConnectedPeers().length < policy.maxContacts), 'Connected peer allocation exhausted');
    await permitted('connect', { contact: record });
    signal?.throwIfAborted();
    if (reachable(record.body.peerId)) return;
    const remote = record.body.peerId, attempt = allocate(remote, crypto.randomUUID(), route);
    const aborted = () => {
      if (attempts.get(remote) !== attempt || attempt.established) return;
      attempts.delete(remote); transport.cancelIntroduction?.(remote, attempt.id);
    };
    signal?.addEventListener('abort', aborted, { once: true });
    attempt.release = () => signal?.removeEventListener('abort', aborted);
    try { await transport.connectIntroducedPeer(remote, exchange(remote, attempt)); signal?.throwIfAborted(); }
    catch (error) { attempt.release(); if (attempts.get(remote) === attempt) attempts.delete(remote); throw error; }
  }
  async function receiveSignal(via, input, replyRoute) {
    assert(input?.forwarded === false || input?.forwarded === true, 'Invalid introduction route');
    const record = await verifyIntroduction(input.record, { roomId, policy, now: now() });
    alive();
    const { body } = record;
    assert(!seen.has(body.id), 'Replayed introduction');
    assert(seen.size < policy.maxMessagesPerWindow, 'Introduction replay allocation exhausted');
    seen.set(body.id, body.expiresAt);
    if (body.to !== peerId) {
      assert(!input.forwarded && via === body.from && body.to !== via, 'Introduction forwarding limit');
      assert(transport.getConnectedPeers().some(peer => peer.id === body.to), 'Introduction recipient unavailable');
      await permitted('forward', { from: body.contact, to: body.to });
      alive();
      assert(transport.sendToPeer(body.to, INTRODUCTION_SIGNAL, { record, forwarded: true }), 'Introduction forwarding failed');
      return;
    }
    const remote = body.from, route = replyRoute || directRoute(via);
    await retain(body.contact, route, via);
    const payload = await openIntroduction(record, contact);
    alive();
    assert(typeof payload.attemptId === 'string' && /^[a-f0-9-]{36}$/.test(payload.attemptId)
      && ['offer', 'answer', 'ice-candidate'].includes(payload.type), 'Invalid introduction negotiation');
    if (payload.type !== 'ice-candidate') assert(fingerprint(payload[payload.type]), 'Missing unique WebRTC certificate fingerprint');
    // Admission of a contact does not preserve a revoked connection grant.
    await permitted('connect', { contact: body.contact });
    let attempt = attempts.get(remote);
    if (attempt && attempt.id !== payload.attemptId) {
      // One deterministic initiator survives simultaneous introductions.
      assert(payload.type === 'offer' && peerId > remote, 'Introduction attempt collision');
      attempt.release?.(); transport.cancelIntroduction?.(remote, attempt.id); attempts.delete(remote); attempt = null;
    }
    if (!attempt) {
      assert(payload.type === 'offer' || payload.type === 'ice-candidate', 'Unsolicited introduction answer');
      assert((transport.canConnectPeer?.(remote) ?? transport.getConnectedPeers().length < policy.maxContacts), 'Connected peer allocation exhausted');
      attempt = allocate(remote, payload.attemptId, route);
    }
    assert(attempt.expiresAt > now(), 'Introduction attempt expired');
    await transport.acceptIntroductionSignal(remote, payload, exchange(remote, attempt));
  }
  async function receiveContact(via, input) {
    assert(typeof input?.forwarded === 'boolean', 'Invalid contact route');
    assert(input.forwarded || input.contact?.body?.peerId === via, 'Contact source mismatch');
    const prior = contacts.get(via);
    const record = await retain(input.contact, directRoute(via), via);
    if (directory && !input.forwarded && !prior && !warmup) {
      warmup = setTimeout(() => { warmup = null; if (!closed) directory.refresh().catch(onError); }, policy.directoryWarmupMs);
      warmup.unref?.();
    }
    if (!input.forwarded) {
      const entry = contacts.get(via);
      if (publicMesh && entry.announced === record.body.sequence) return;
      entry.announced = record.body.sequence;
      let neighbors = transport.getConnectedPeers().filter(peer => peer.id !== via && !blocked(peer.id));
      if (publicMesh) neighbors = neighbors.slice(0, policy.contactFanout);
      for (const peer of neighbors) {
        try {
          await permitted('forward', { from: record, to: peer.id });
          transport.sendToPeer(peer.id, INTRODUCTION_CONTACT, { contact: record, forwarded: true });
          const other = contacts.get(peer.id)?.record;
          if (other) {
            await permitted('forward', { from: other, to: via });
            transport.sendToPeer(via, INTRODUCTION_CONTACT, { contact: other, forwarded: true });
          }
        } catch (error) { onError(error); }
      }
    } else if (!publicMesh && peerId < record.body.peerId) await connectRecord(record, directRoute(via));
  }
  /** A contact expires, and a computer with no peers announces to nobody, so whoever hands it out renews it first. */
  async function renewContact() {
    if (contact.record.body.expiresAt > now() + policy.messageTtlMs) return;
    assert(attempts.size === 0, 'Cannot rotate contact during negotiation');
    rotating ||= createContact({ identity, peerId, roomId, sequence: Math.max(now(), contact.record.body.sequence + 1),
      policy, createAdmission, now: now() }).then(next => { alive(); contact = next; }).finally(() => { rotating = null; });
    await rotating;
  }
  const receive = (via, type, value, replyRoute) => {
    if (type === CAPABILITY_DIRECTORY_MESSAGE && directory) return directory.receive(via, value);
    // Snapshot before the first asynchronous authority check.
    const input = boundedSnapshot(value, policy.maxMessageBytes);
    return bounded(() => type === INTRODUCTION_CONTACT ? receiveContact(via, input)
      : type === INTRODUCTION_SIGNAL ? receiveSignal(via, input, replyRoute) : Promise.reject(new Error('Unknown introduction message')));
  };
  transport.onMessage(INTRODUCTION_CONTACT, (via, value) => { receive(via, INTRODUCTION_CONTACT, value).catch(onError); });
  transport.onMessage(INTRODUCTION_SIGNAL, (via, value) => { receive(via, INTRODUCTION_SIGNAL, value).catch(onError); });
  if (directoryOptions) {
    assert(typeof directoryOptions.getLocalCapabilities === 'function', 'Directory capability reader required');
    directory = createCapabilityDirectory({ transport, identity, roomId, policy, options: directoryOptions, now,
      localContact: () => contact.record, contactFor: remote => contacts.get(remote)?.record, grant: permitted, direct,
      admit: record => permitted('admit', { contact: record }), receiveSignal: (...args) => bounded(() => receiveSignal(...args)), onError,
      connect: async (input, route, signal) => { const record = await retain(input, route); await connectRecord(record, route, signal); } });
  }
  return Object.freeze({
    lookupCapabilities(input, options) { alive(); assert(directory, 'Capability directory unavailable'); return directory.lookup(input, options); },
    connectCapability(candidate, options) { alive(); assert(directory, 'Capability directory unavailable'); return directory.connectCapability(candidate, options); },
    refreshCapabilities() { alive(); return directory?.refresh() ?? Promise.resolve(); },
    getDirectoryState() { alive(); return directory?.state() ?? null; },
    async connectKnownPeer(remote, signal) {
      return bounded(async () => {
        const entry = contacts.get(remote);
        if (!entry || entry.via && (!direct(entry.via) || blocked(entry.via))) return false;
        await connectRecord(entry.record, entry.route, signal); return true;
      });
    },
    exportContact() { alive(); return structuredClone(contact.record); },
    async currentContact() { alive(); prune(); await renewContact(); return structuredClone(contact.record); },
    async announce(remote) {
      alive(); prune();
      await permitted('announce', { to: remote });
      await renewContact();
      transport.sendToPeer(remote, INTRODUCTION_CONTACT, { contact: contact.record, forwarded: false });
    },
    async connect(input, route, signal) {
      signal?.throwIfAborted();
      assert(typeof route === 'function', 'Reachable introduction route required');
      return bounded(async () => { const record = await retain(input, route); await connectRecord(record, route, signal); });
    },
    receive,
    cancelPending(remote) {
      const attempt = attempts.get(remote);
      if (attempt && !attempt.established) { attempt.release?.(); transport.cancelIntroduction?.(remote, attempt.id); attempts.delete(remote); }
    },
    retirePeer(remote, attemptId) {
      const attempt = attempts.get(remote);
      if (!attempt || !attemptId || attempt.id === attemptId) { attempt?.release?.(); contacts.delete(remote); attempts.delete(remote); }
    },
    settled(remote) { const attempt = attempts.get(remote); if (attempt) { attempt.established = true; attempt.release?.(); } },
    getState: () => ({ contacts: contacts.size, pending: attempts.size, closed }),
    close() {
      closed = true; clearTimeout(warmup); directory?.close();
      for (const [remote, attempt] of attempts) {
        attempt.release?.(); if (!attempt.established) transport.cancelIntroduction?.(remote, attempt.id);
      }
      contacts.clear(); attempts.clear(); seen.clear();
    }
  });
}
