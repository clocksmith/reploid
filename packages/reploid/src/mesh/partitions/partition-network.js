import { channelClosed, createRoutePartitionNetwork } from './partition-route-network.js';
import { assertPartition as assert } from './partition-contract.js';
import { isParticipantId } from '../../contracts/identifiers.js';
import { holdChannelMessages } from '../../transport/held-channel-messages.js';

const LABEL = 'reploid-partitions';
const READY = 'reploid.partition-channel-ready/v1';
// What an accepting peer may send before this side has verified it and listens. A first request is one small message.
const EARLY_MESSAGES = 16, EARLY_BYTES = 262144;

/** Uses the existing mesh certificate/signature verifier; never trusts an advertised peer ID. */
export function createPartitionNetwork({ transport, verifyPeer, createEndpoint, maxPeers, timeoutMs, onPeer = () => {}, label = LABEL, ordered = null }) {
  if (ordered !== null) return createRoutePartitionNetwork({ transport, verifyPeer, createEndpoint, maxPeers, timeoutMs, onPeer, label, ordered });
  assert((/^reploid-partitions(?:-[a-z-]+)?$/.test(label) || label === 'reploid-training') && label.length <= 80, 'Invalid partition channel label');
  assert(typeof transport?.onDataChannel === 'function' && typeof transport.getPeerBinding === 'function'
    && typeof verifyPeer === 'function' && typeof createEndpoint === 'function'
    && Number.isSafeInteger(maxPeers) && maxPeers > 0 && Number.isSafeInteger(timeoutMs) && timeoutMs > 0
    && timeoutMs <= 2147483647, 'Partition network ports and budgets required');
  const entries = new Map(), retiring = new Set();
  let closed = false, closing = null, settlementFailure = null;
  const settleEntry = entry => {
    if (!entry.settlement) {
      entry.settlement = Promise.resolve().then(() => entry.endpoint?.close());
      retiring.add(entry.settlement);
      entry.settlement.then(() => retiring.delete(entry.settlement), error => {
        retiring.delete(entry.settlement); settlementFailure ||= error;
      });
    }
    return entry.settlement;
  };
  const wait = (entry, handshake) => new Promise((resolve, reject) => {
    const finish = error => {
      clearTimeout(timer); entry.channel.removeEventListener('open', opened);
      entry.channel.removeEventListener('message', message); entry.channel.removeEventListener('close', lost);
      entry.controller.signal.removeEventListener('abort', lost);
      error ? reject(error) : resolve();
    };
    const opened = () => { if (!handshake) finish(); };
    const message = event => {
      if (event.data !== READY) { finish(new Error('Invalid partition channel handshake')); return; }
      entry.early = holdChannelMessages({ channel: entry.channel, handshake: event, maxMessages: EARLY_MESSAGES, maxBytes: EARLY_BYTES,
        onOverflow() {
          entry.controller.abort(new Error('Partition peer sent too much before the channel was ready'));
          entry.channel.close();
        } });
      finish();
    };
    const lost = () => finish(entry.controller.signal.reason ?? channelClosed('Partition channel closed during authentication'));
    const timer = setTimeout(() => finish(new Error('Partition channel authentication timed out')), timeoutMs);
    entry.channel.addEventListener('open', opened);
    if (handshake) entry.channel.addEventListener('message', message, { once: true });
    entry.channel.addEventListener('close', lost, { once: true });
    entry.controller.signal.addEventListener('abort', lost, { once: true });
    if (entry.controller.signal.aborted || entry.channel.readyState === 'closed') lost();
    else if (!handshake && entry.channel.readyState === 'open') finish();
  });
  const attach = (peerId, channel, incoming) => {
    assert(!closed && !entries.has(peerId) && entries.size < maxPeers, 'Partition peer limit or duplicate connection');
    const entry = { channel, controller: new AbortController(), endpoint: null, promise: null, early: null };
    entries.set(peerId, entry);
    channel.addEventListener('close', () => {
      entry.controller.abort(channelClosed('Partition channel closed during authentication')); entry.early?.discard();
      if (entries.get(peerId) === entry) entries.delete(peerId);
      settleEntry(entry);
    }, { once: true });
    // Install the handshake listener before any asynchronous certificate verification.
    const ready = wait(entry, !incoming);
    ready.catch(() => {});
    entry.promise = (async () => {
      const timer = setTimeout(() => entry.controller.abort(new Error('Partition channel authentication timed out')), timeoutMs);
      try {
        const before = transport.getPeerBinding(peerId);
        assert(before, 'Authenticated WebRTC certificate binding required');
        const verifiedId = await verifyPeer(peerId, entry.controller.signal);
        entry.controller.signal.throwIfAborted();
        const after = transport.getPeerBinding(peerId);
        assert(isParticipantId(verifiedId) && before.local === after?.local && before.remote === after?.remote,
          'Partition peer identity or certificate changed');
        await ready;
        entry.controller.signal.throwIfAborted();
        entry.endpoint = createEndpoint({ channel, remoteParticipantId: verifiedId, remoteTransportId: peerId });
        if (incoming) channel.send(READY);
        onPeer(peerId, entry.endpoint);
        entry.early?.deliver();
        return entry.endpoint;
      } catch (error) {
        entry.early?.discard(); entry.controller.abort(); channel.close();
        if (entries.get(peerId) === entry) entries.delete(peerId);
        await settleEntry(entry).catch(() => {});
        throw error;
      } finally { clearTimeout(timer); }
    })();
    return entry.promise;
  };
  const unsubscribe = transport.onDataChannel(label, (peerId, channel) => {
    try { attach(peerId, channel, true).catch(() => {}); } catch { channel.close(); }
  });
  return Object.freeze({
    connect(peerId) {
      assert(!closed, 'Partition network closed');
      if (entries.has(peerId)) return entries.get(peerId).promise;
      assert(entries.size < maxPeers, 'Partition peer limit');
      const channel = transport.openDataChannel(peerId, label);
      try { return attach(peerId, channel, false); } catch (error) { channel.close(); throw error; }
    },
    close() {
      if (closing) return closing;
      closed = true; unsubscribe();
      const pending = [...entries.values()];
      closing = Promise.resolve().then(async () => {
        for (const entry of pending) { entry.controller.abort(channelClosed('Partition network closed')); entry.channel.close(); }
        await Promise.allSettled(pending.map(entry => entry.promise));
        const results = await Promise.allSettled([...retiring, ...pending.map(settleEntry)]);
        entries.clear();
        const failures = results.filter(result => result.status === 'rejected').map(result => result.reason);
        if (settlementFailure && !failures.includes(settlementFailure)) failures.push(settlementFailure);
        if (failures.length) throw new AggregateError(failures, 'Partition network settlement failed');
      });
      return closing;
    }
  });
}
