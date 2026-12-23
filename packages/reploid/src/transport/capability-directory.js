import limits from './capability-directory-policy.json' with { type: 'json' };
import { abortable } from '../cancellation.js';
import { createDirectoryWire, validPath } from './capability-directory-wire.js';
import { bucketOf, capabilityKey, capabilitySelector, checkCapabilityLease, createCapabilityLease, directoryNodeId,
  joinRoutes, nearestRoutes, requireDirectory as check, sameCapability, wireBytes } from './capability-leases.js';

const leaseId = body => JSON.stringify([body.contact.body.peerId, body.contact.body.participantId, body.selector]);
const providerId = body => body.contact.body.participantId + '/' + body.contact.body.peerId;
const selectorId = selector => JSON.stringify(selector);
const sameBinding = (a, b) => !!a && !!b && a.local === b.local && a.remote === b.remote;
const uuid = value => typeof value === 'string' && /^[a-f0-9-]{36}$/.test(value);

/** Replicated, short-lived capability hints. Verification opens only the authenticated discovery path. */
export function createCapabilityDirectory({ transport, identity, roomId, policy, options, now, localContact, contactFor,
  grant, admit, direct, connect, receiveSignal, onError }) {
  const self = transport.getPeerId(), leases = new Map(), local = new Map(), follows = new Map(), queries = new Map();
  const lifetime = new AbortController();
  let operations = 0;
  async function bounded(operation) {
    check(operations < limits.maxPending, 'Directory operation allocation exhausted');
    operations++;
    try { return await operation(); } finally { operations--; }
  }
  const blocked = id => !!id && options.isBlocked?.(id) === true;
  const active = () => lifetime.signal.throwIfAborted();
  const binding = remote => transport.getPeerBinding?.(remote);
  const delay = remote => transport.getPeerStates?.().find(peer => peer.id === remote)?.roundTripMs ?? Infinity;
  const directIds = () => transport.getConnectedPeers().map(peer => peer.id).filter(id =>
    directoryNodeId(id) && direct(id) && !blocked(id) && contactFor(id)?.body.expiresAt > now() && !blocked(contactFor(id).body.participantId));
  const admitContact = async contact => {
    check(!blocked(contact.body.peerId) && !blocked(contact.body.participantId), 'Directory contact blocked');
    const known = contactFor(contact.body.peerId);
    check(!known || known.body.participantId === contact.body.participantId, 'Directory contact identity changed');
    await admit(contact);
    active();
  };
  const mayForward = async (source, to) => {
    try { await grant('forward', { from: source, to }); return !blocked(source.body.peerId) && !blocked(source.body.participantId) && !blocked(to); }
    catch { return false; }
  };
  const current = async () => {
    const rows = await options.getLocalCapabilities();
    active();
    check(Array.isArray(rows) && rows.length <= limits.maxLocalCapabilities, 'Local capability allocation exhausted');
    return rows.map(capabilitySelector);
  };
  const prune = () => {
    for (const [key, row] of leases) if (row.lease.body.expiresAt <= now() || blocked(row.path.at(-1))
      || blocked(row.lease.body.contact.body.participantId)) leases.delete(key);
    for (const [key, row] of follows) if (row.budget.deadline <= now() || row.lease.body.expiresAt <= now()) follows.delete(key);
    for (const [key, deadline] of queries) if (deadline <= now()) queries.delete(key);
  };
  const wire = createDirectoryWire({ transport, identity, roomId, policy, now, localContact, direct, contactFor, grant,
    admit: admitContact, blocked, handle, onError });
  async function save(lease, path, source) {
    await checkCapabilityLease(lease, { roomId, policy, now: now() });
    const body = lease.body, id = leaseId(body), owner = body.contact.body;
    check(source.body.peerId === owner.peerId && source.body.participantId === owner.participantId, 'Directory lease publisher mismatch');
    await admitContact(body.contact);
    if (!await mayForward(body.contact, self)) return false;
    prune();
    const previous = leases.get(id);
    if (!previous && (!body.active || leases.size >= limits.maxLeases)) return false;
    if (previous && (previous.lease.body.sequence > body.sequence
      || previous.lease.body.sequence === body.sequence && previous.lease.signature !== lease.signature)) return false;
    leases.set(id, { lease, path });
    return true;
  }
  async function page({ selector, bucket, after, metadataOnly }, source, path, replyBytes) {
    const key = await capabilityKey(roomId, selector, bucket);
    const helping = await mayForward(source, path.at(-1));
    const neighbors = [];
    if (helping) for (const remote of directIds()) {
      if (!path.includes(remote) && await mayForward(contactFor(remote), path.at(-1))) neighbors.push([self, remote]);
    }
    const referrals = (await nearestRoutes(neighbors, key, limits.maxFanout)).map(route => route.at(-1));
    const result = { referrals, canStore: helping && leases.size < limits.maxLeases, records: [], more: false };
    if (metadataOnly) return result;
    const available = await current(), rows = [];
    if (helping) rows.push(...leases.values());
    for (const row of local.values()) if (row.lease.body.active && available.some(item => sameCapability(item, row.lease.body.selector))) {
      rows.push({ lease: row.lease, path: [self] });
    }
    rows.sort((a, b) => (providerId(a.lease.body) > providerId(b.lease.body)) - (providerId(a.lease.body) < providerId(b.lease.body)));
    for (const row of rows) {
      const { body } = row.lease;
      if (!body.active || body.expiresAt <= now() || !sameCapability(body.selector, selector)
        || bucketOf(body.contact.body.participantId) !== bucket || providerId(body) <= after || !row.path.every(id => !blocked(id))
        || blocked(body.contact.body.participantId)) continue;
      if (row.path.length > 1 && !await mayForward(body.contact, source.body.peerId)) continue;
      // Allow room for the signed header, source contact and bounded path in the reply.
      if (result.records.length === limits.maxPage || wireBytes({ ...result, records: [...result.records, row] }) > replyBytes / 2) {
        result.more = true; break;
      }
      result.records.push(row);
    }
    return result;
  }
  async function handle({ type, data, path, source, replyBytes }) {
    active(); prune();
    if (type === 'signal') {
      check(data?.record?.body?.from === source.body.peerId && data.record.body.participantId === source.body.participantId && data.record.body.to === self, 'Directory signal endpoint mismatch');
      return receiveSignal(path[1], data, answer => wire.signal(path, answer));
    }
    if (data?.op === 'put') return { stored: await save(data.lease, path, source) };
    const selector = capabilitySelector(data?.selector);
    if (data.op === 'probe') {
      check(path.length === 2 && direct(path[1]), 'Direct directory proof required');
      await grant('connect', { contact: source });
      const channel = binding(path[1]);
      const reverse = { local: data.channel?.remote, remote: data.channel?.local };
      const available = sameBinding(channel, reverse) && (await current()).some(row => sameCapability(row, selector));
      return { available: available && sameBinding(channel, binding(path[1])), channel };
    }
    check(data.op === 'find' && uuid(data.queryId) && Number.isSafeInteger(data.bucket) && data.bucket >= 0
      && data.bucket < limits.buckets && typeof data.after === 'string' && data.after.length <= 256
      && typeof data.metadataOnly === 'boolean', 'Invalid directory query');
    const id = JSON.stringify([source.body.participantId, data.queryId, data.bucket]);
    check(!queries.has(id) && queries.size < limits.maxReplayIds, 'Duplicate directory query');
    queries.set(id, now() + limits.lookupMs);
    return page({ ...data, selector }, source, path, replyBytes);
  }
  function makeBudget(signal) {
    const signals = [lifetime.signal, AbortSignal.timeout(limits.lookupMs)];
    if (signal) signals.push(signal);
    return { signal: AbortSignal.any(signals), deadline: now() + limits.lookupMs, requests: limits.maxRequests,
      bytes: limits.maxRepliesBytes, id: crypto.randomUUID() };
  }
  const remaining = budget => !budget.signal.aborted && now() < budget.deadline && budget.requests > 0 && budget.bytes >= limits.maxReplyBytes;
  async function request(path, data, budget) {
    if (!remaining(budget)) return null;
    budget.requests--;
    budget.bytes -= limits.maxReplyBytes;
    try {
      const reply = await wire.call(path, data, { deadline: Math.min(budget.deadline, now() + limits.requestMs), signal: budget.signal });
      budget.bytes += limits.maxReplyBytes - reply.size;
      return reply.data;
    } catch { return null; } // A failed peer only consumes its assigned budget.
  }
  async function walk(selector, bucket, after, metadataOnly, budget, visit) {
    const key = await capabilityKey(roomId, selector, bucket), visited = new Set([self]);
    let routes = await nearestRoutes(directIds().map(id => [self, id]), key, limits.maxFanout);
    const stores = [];
    for (let count = 0; routes.length && remaining(budget) && count < limits.maxRequests / limits.buckets; count++) {
      const path = routes.shift(), remote = path.at(-1);
      if (visited.has(remote)) continue;
      visited.add(remote);
      const data = await request(path, { op: 'find', selector, queryId: budget.id, bucket, after, metadataOnly }, budget);
      if (!data || !Array.isArray(data.referrals) || data.referrals.length > limits.maxFanout
        || !Array.isArray(data.records) || data.records.length > limits.maxPage) continue;
      if (data.canStore === true) stores.push(path);
      if (visit) await visit(data, path);
      if (path.length <= limits.maxLookupHops) for (const id of data.referrals) {
        if (directoryNodeId(id) && !visited.has(id) && !blocked(id) && !routes.some(row => row.at(-1) === id)) routes.push([...path, id]);
      }
      routes = await nearestRoutes(routes, key, limits.maxRequests);
    }
    return nearestRoutes(stores, key, limits.maxRequests);
  }

  let refreshPending = null, refreshAgain = false, sequence = 0, timer = null;
  async function publish() {
    prune();
    const wanted = new Map((await current()).map(selector => [selectorId(selector), selector]));
    for (const id of new Set([...local.keys(), ...wanted.keys()])) {
      active();
      const previous = local.get(id), enabled = wanted.has(id), selector = wanted.get(id) || previous.lease.body.selector;
      if (!enabled && !previous.lease.body.active && previous.lease.body.expiresAt <= now()) { local.delete(id); continue; }
      let lease = previous?.lease;
      if (!lease || lease.body.active !== enabled || enabled && lease.body.expiresAt < now() + limits.repairMs + limits.jitterMs) {
        sequence = Math.max(sequence + 1, now());
        lease = await createCapabilityLease({ identity, roomId, contact: localContact(), selector, active: enabled, sequence, now: now() });
        active();
      }
      if (!previous && local.size >= limits.maxLocalCapabilities * 2) continue;
      const row = { lease, replicas: previous?.replicas || [] };
      local.set(id, row);
      if (!enabled && !row.replicas.length) continue;
      const budget = makeBudget();
      let routes = row.replicas;
      if (enabled) {
        const nearest = await walk(selector, bucketOf(identity.peerId), '', true, budget);
        routes = [...nearest, ...row.replicas.filter(path => !nearest.some(route => route.at(-1) === path.at(-1)))];
      }
      const accepted = [];
      for (const path of routes) {
        if (!remaining(budget) || accepted.length === limits.replicas) break;
        if (enabled && !(await current()).some(item => sameCapability(item, selector))) break;
        const response = await request(path, { op: 'put', lease }, budget);
        if (enabled && response?.stored === true || !enabled && !response?.stored) accepted.push(path);
      }
      row.replicas = accepted;
    }
  }
  function refresh() {
    active();
    if (refreshPending) { refreshAgain = true; return refreshPending; }
    clearTimeout(timer);
    refreshPending = (async () => {
      do { refreshAgain = false; await publish(); } while (refreshAgain && !lifetime.signal.aborted);
    })().finally(() => {
      refreshPending = null;
      if (!lifetime.signal.aborted) {
        timer = setTimeout(() => refresh().catch(onError), limits.repairMs + Math.floor(Math.random() * limits.jitterMs));
        timer.unref?.();
      }
    });
    return refreshPending;
  }

  async function lookup(input, { signal, cursor = null } = {}) {
    active(); signal?.throwIfAborted(); prune();
    const selector = capabilitySelector(input), budget = makeBudget(signal);
    let bucket = cursor?.bucket ?? 0, after = cursor?.after ?? '';
    check(Number.isSafeInteger(bucket) && bucket >= 0 && bucket < limits.buckets && typeof after === 'string' && after.length <= 256,
      'Invalid capability lookup cursor');
    budget.requests -= limits.maxPage;
    budget.bytes -= limits.maxPage * limits.maxReplyBytes;
    const candidates = [], followBudget = { deadline: budget.deadline + limits.connectMs, remaining: limits.maxPage };
    for (; bucket < limits.buckets && remaining(budget); bucket++, after = '') {
      const rows = new Map();
      let more = false, pageEnd = null;
      async function collect(data, route) {
        if (data.more === true && data.records?.length) {
          const last = data.records.at(-1)?.lease?.body;
          if (last?.contact?.body && directoryNodeId(last.contact.body.peerId) && typeof last.contact.body.participantId === 'string') {
            const end = providerId(last);
            if (end > after && end.length <= 256) { more = true; if (pageEnd === null || end < pageEnd) pageEnd = end; }
          }
        }
        for (const entry of data.records || []) {
          try {
            const lease = await checkCapabilityLease(entry.lease, { roomId, policy, now: now() }), body = lease.body, owner = body.contact.body;
            if (!body.active || owner.peerId === self || !sameCapability(body.selector, selector)
              || bucketOf(owner.participantId) !== bucket || providerId(body) <= after) continue;
            await admitContact(body.contact);
            if (!Array.isArray(entry.path) || entry.path.length > limits.maxLookupHops + 1 || entry.path.at(-1) !== owner.peerId) continue;
            const path = joinRoutes(route, entry.path);
            if (!validPath(path, limits.maxLookupHops * 2) || !direct(path[1]) || path.some(id => blocked(id))) continue;
            const key = providerId(body), previous = rows.get(key);
            // The shortest route wins, then the one whose first computer answers soonest.
            if (!previous || previous.path.length > path.length || previous.path.length === path.length && delay(path[1]) < delay(previous.path[1])) rows.set(key, { lease, path });
          } catch { /* A corrupt hint grants no route and does not suppress other suppliers. */ }
        }
      }
      prune();
      try {
        await abortable(async () => {
          const cached = await page({ selector, bucket, after, metadataOnly: false }, localContact(), [self], limits.maxReplyBytes);
          budget.signal.throwIfAborted();
          await collect(cached, [self]);
          await walk(selector, bucket, after, false, budget, collect);
        }, budget.signal);
      } catch (error) {
        if (!budget.signal.aborted) throw error;
      }
      for (const key of [...rows.keys()].sort()) {
        if (pageEnd !== null && key > pageEnd) break;
        if (candidates.length === limits.maxPage) { more = true; break; }
        const entry = rows.get(key), owner = entry.lease.body.contact.body, ticket = crypto.randomUUID();
        if (follows.size >= limits.maxLeases) follows.delete(follows.keys().next().value);
        follows.set(ticket, { ...entry, budget: followBudget });
        candidates.push({ ...selector, peerId: owner.peerId, participantId: owner.participantId, ticket });
        after = key;
      }
      if (more && pageEnd !== null && candidates.length < limits.maxPage) after = pageEnd;
      if (more || candidates.length === limits.maxPage || !remaining(budget)) break;
    }
    active(); signal?.throwIfAborted();
    return { candidates, nextCursor: bucket < limits.buckets ? { bucket, after } : null, coverage: 'bounded', exhausted: !remaining(budget) };
  }

  async function connectCapability(candidate, { signal } = {}) {
    active(); signal?.throwIfAborted(); prune();
    const entry = follows.get(candidate?.ticket);
    if (!entry || entry.budget.remaining <= 0) return false;
    const { path, lease, budget } = entry, owner = lease.body.contact.body;
    if (candidate.peerId !== owner.peerId || candidate.participantId !== owner.participantId || !sameCapability(lease.body.selector, candidate)) return false;
    follows.delete(candidate.ticket); budget.remaining--;
    const deadline = Math.min(budget.deadline, lease.body.expiresAt, now() + limits.connectMs);
    if (deadline <= now()) return false;
    const signals = [lifetime.signal, AbortSignal.timeout(deadline - now())];
    if (signal) signals.push(signal);
    const scoped = AbortSignal.any(signals);
    try {
      await abortable(async () => { await admitContact(lease.body.contact); await grant('connect', { contact: lease.body.contact }); }, scoped);
      if (!direct(owner.peerId)) {
        await abortable(() => connect(lease.body.contact, packet => wire.signal(path, packet), scoped), scoped);
        while (!direct(owner.peerId)) {
          scoped.throwIfAborted();
          check(path.every(id => !blocked(id)) && !blocked(owner.participantId), 'Capability route blocked');
          await new Promise(resolve => setTimeout(resolve, limits.pollMs));
        }
      }
      // The random RPC id, exact one-edge reply, expected signing identity and live host readiness bind this probe.
      const channel = binding(owner.peerId), attempt = transport.getPeerAttempt?.(owner.peerId);
      if (!channel) return false;
      const answer = await wire.call([self, owner.peerId], { op: 'probe', selector: lease.body.selector, channel }, { deadline, signal: scoped });
      await abortable(async () => { await admitContact(lease.body.contact); await grant('connect', { contact: lease.body.contact }); }, scoped);
      scoped.throwIfAborted();
      const remoteChannel = { local: answer.data?.channel?.remote, remote: answer.data?.channel?.local };
      return attempt === transport.getPeerAttempt?.(owner.peerId) && sameBinding(channel, binding(owner.peerId)) && sameBinding(channel, remoteChannel)
        && direct(owner.peerId) && answer.data?.available === true && answer.contact.body.participantId === owner.participantId;
    } catch { signal?.throwIfAborted(); return false; }
  }
  // Initial repair also covers providers already ready when the transport starts.
  timer = setTimeout(() => refresh().catch(onError), limits.repairMs);
  timer.unref?.();
  return { refresh, lookup: (input, options) => bounded(() => lookup(input, options)),
    connectCapability: (candidate, options) => bounded(() => connectCapability(candidate, options)), receive: wire.receive,
    state() { prune(); return { leases: leases.size, candidates: follows.size,
      publications: [...local.values()].filter(row => row.lease.body.active).map(row => ({ ...row.lease.body.selector, replicas: row.replicas.length })) }; },
    close() { clearTimeout(timer); lifetime.abort(); wire.close(); local.clear(); leases.clear(); queries.clear(); follows.clear(); } };
}
