import limits from './capability-directory-policy.json' with { type: 'json' };
import { boundedSnapshot, signIntroductionBody, verifyContact, verifyIntroductionSignature } from './introduction-records.js';
import { directoryContactShape, directoryNodeId, directorySelectorShape, fields, requireDirectory as check, wireBytes } from './capability-leases.js';
import { abortable } from '../cancellation.js';

export const CAPABILITY_DIRECTORY_MESSAGE = 'reploid:capability-directory';
const uuid = value => typeof value === 'string' && /^[a-f0-9-]{36}$/.test(value);
export const validPath = (path, maxHops) => Array.isArray(path) && path.length >= 2 && path.length <= maxHops + 1
  && path.every(directoryNodeId) && new Set(path).size === path.length;

const bindingShape = value => fields(value, ['local', 'remote']) && [value.local, value.remote].every(id => typeof id === 'string' && id.length <= 128);
function directoryPayload(type, data) {
  if (type === 'signal') return fields(data, ['record', 'forwarded']) && typeof data.forwarded === 'boolean'
    && data.record?.body?.schema === 'reploid.introduction/v1';
  if (type === 'call') {
    if (data?.op === 'put') return fields(data, ['op', 'lease']) && directoryContactShape(data.lease?.body?.contact)
      && directorySelectorShape(data.lease.body.selector);
    if (!directorySelectorShape(data?.selector)) return false;
    if (data.op === 'probe') return fields(data, ['op', 'selector', 'channel']) && bindingShape(data.channel);
    return data.op === 'find' && fields(data, ['op', 'selector', 'queryId', 'bucket', 'after', 'metadataOnly']);
  }
  if (typeof data?.available === 'boolean') return fields(data, ['available', 'channel']) && (!data.channel || bindingShape(data.channel));
  if (typeof data?.stored === 'boolean') return fields(data, ['stored']);
  return fields(data, ['referrals', 'canStore', 'records', 'more']) && typeof data.more === 'boolean' && typeof data.canStore === 'boolean'
    && Array.isArray(data.referrals) && data.referrals.length <= limits.maxFanout && data.referrals.every(directoryNodeId)
    && Array.isArray(data.records) && data.records.length <= limits.maxPage && data.records.every(row => fields(row, ['lease', 'path'])
      && directoryContactShape(row.lease?.body?.contact) && directorySelectorShape(row.lease.body.selector));
}

/** End-to-end signed control RPCs over explicitly listed live hops. The route never carries application traffic. */
export function createDirectoryWire({ transport, identity, roomId, policy, now, localContact, direct, contactFor,
  admit, grant, blocked, handle, onError }) {
  const self = transport.getPeerId(), waiting = new Map(), seen = new Map(), lifetime = new AbortController();
  let windowStart = now(), frames = 0, verifying = 0;
  const permittedPath = path => path.every(remote => !blocked(remote) && !blocked(contactFor(remote)?.body.participantId));
  const available = () => lifetime.signal.throwIfAborted();
  async function edge(remote, action, source) {
    available();
    check(direct(remote) && !blocked(remote), 'Directory hop unavailable');
    const neighbor = source?.body.peerId === remote ? source : contactFor(remote);
    check(neighbor && neighbor.body.expiresAt > now(), 'Directory hop contact expired');
    await admit(neighbor);
    if (action !== 'admit') await grant(action, { from: source || neighbor, to: remote });
    available();
    check(!blocked(remote) && !blocked(neighbor.body.participantId) && direct(remote), 'Directory hop revoked');
  }
  async function emit(path, type, id, data, deadline, replyBytes = 0, signal) {
    available();
    const contact = localContact();
    const maxHops = type === 'signal' ? limits.maxLookupHops * 2 : limits.maxLookupHops;
    check(validPath(path, maxHops) && path[0] === self && permittedPath(path), 'Invalid directory send route');
    const frame = await signIntroductionBody({ schema: limits.schema, roomId, path, type, id, data, deadline, replyBytes, contact }, identity);
    await edge(path[1], 'announce', contact);
    check(deadline > now() && contact.body.expiresAt > now(), 'Directory send expired');
    signal?.throwIfAborted();
    const size = wireBytes(frame);
    check(size <= policy.maxMessageBytes && (type !== 'reply' || size <= replyBytes), 'Directory reply exceeds allocation');
    check(transport.sendToPeer(path[1], CAPABILITY_DIRECTORY_MESSAGE, frame) !== false, 'Directory send failed');
    return size;
  }
  async function call(path, data, { deadline, signal, replyBytes = limits.maxReplyBytes } = {}) {
    available();
    check(waiting.size < limits.maxPending && deadline > now(), 'Directory request budget exhausted');
    const id = crypto.randomUUID(), timeout = AbortSignal.timeout(Math.max(1, deadline - now()));
    const signals = [lifetime.signal, timeout];
    if (signal) signals.push(signal);
    const scoped = AbortSignal.any(signals);
    scoped.throwIfAborted();
    let resolve;
    const answer = new Promise(done => { resolve = done; });
    waiting.set(id, { resolve, path, replyBytes });
    try {
      await abortable(() => emit(path, 'call', id, data, deadline, replyBytes, scoped), scoped);
      return await abortable(() => answer, scoped);
    } finally { waiting.delete(id); }
  }
  async function receive(via, raw) {
    available();
    if (now() - windowStart >= limits.windowMs) { windowStart = now(); frames = 0; }
    check(frames < limits.maxFramesPerWindow && verifying < limits.maxPending, 'Directory frame rate limited');
    frames++; verifying++;
    try {
      const frame = boundedSnapshot(raw, policy.maxMessageBytes), body = frame.body;
      check(body?.schema === limits.schema && body.roomId === roomId && uuid(body.id)
        && ['call', 'reply', 'signal'].includes(body.type) && Number.isSafeInteger(body.deadline)
        && body.deadline > now() && body.deadline <= now() + policy.messageTtlMs + policy.maxClockSkewMs
        && validPath(body.path, body.type === 'signal' ? limits.maxLookupHops * 2 : limits.maxLookupHops), 'Invalid directory frame');
      check(fields(body, ['schema', 'roomId', 'path', 'type', 'id', 'data', 'deadline', 'replyBytes', 'contact'])
        && directoryContactShape(body.contact) && directoryPayload(body.type, body.data), 'Invalid directory control payload');
      const { path, type, deadline, id, contact, replyBytes } = body, at = path.indexOf(self);
      check(at > 0 && via === path[at - 1] && permittedPath(path) && direct(via)
        && path[0] === contact?.body?.peerId && Number.isSafeInteger(replyBytes) && replyBytes >= 0
        && replyBytes <= limits.maxReplyBytes, 'Invalid directory route');
      const end = at === path.length - 1, pending = waiting.get(id);
      const size = wireBytes(frame);
      if (type === 'reply') {
        check(size <= replyBytes && (!end || pending && size <= pending.replyBytes
          && pending.path.every((remote, i) => remote === path[path.length - 1 - i]) && pending.path.length === path.length),
        'Unsolicited directory reply');
      }
      const source = await verifyContact(contact, { roomId, policy, now: now() });
      await verifyIntroductionSignature(frame, source.body.participantId);
      await admit(source);
      await edge(via, 'admit', source);
      for (const [key, expiry] of seen) if (expiry <= now()) seen.delete(key);
      const key = JSON.stringify([source.body.participantId, type, id]);
      check(!seen.has(key) && seen.size < limits.maxReplayIds && deadline > now(), 'Duplicate or expired directory frame');
      seen.set(key, deadline);
      if (!end) {
        await edge(path[at + 1], 'forward', source);
        check(deadline > now() && permittedPath(path), 'Directory forwarding expired');
        return transport.sendToPeer(path[at + 1], CAPABILITY_DIRECTORY_MESSAGE, frame);
      }
      if (type === 'reply') return pending.resolve({ data: body.data, size, contact: source });
      const reverse = [...path].reverse();
      const result = await handle({ type, data: body.data, path: reverse, source, deadline, replyBytes, id });
      if (type === 'call') await emit(reverse, 'reply', id, result, deadline, replyBytes);
    } finally { verifying--; }
  }
  transport.onMessage(CAPABILITY_DIRECTORY_MESSAGE, (via, frame) => { receive(via, frame).catch(error => {
    if (!lifetime.signal.aborted) onError(error);
  }); });
  return { call, receive, signal(path, envelope) {
    return emit(path, 'signal', crypto.randomUUID(), envelope, Math.min(now() + policy.messageTtlMs, envelope.record.body.expiresAt));
  }, close() { lifetime.abort(); waiting.clear(); seen.clear(); } };
}
