import { describe, expect, it, vi } from 'vitest';
import { createPartitionNetwork } from '../../packages/reploid/src/mesh/partitions/partition-network.js';
import { createLoggedPeerVerification } from '../../server/native-peer-verification.js';
import { fixture as routeFixture } from '../fixtures/ordered-partition-ports.js';
import { channels } from '../helpers/memory-peer-network.js';

const FAILED = 'Native participant identity verification failed';
const CLOSED = 'Native participant split-model channel closed before its identity check ended';
const remote = 'peer:' + 'b'.repeat(24);
/** Ends as the mesh's own check does: with the reason of the signal it was given. */
const untilAborted = (_peerId, signal) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));

/** One dialing network whose peer never answers, with the native participant's logging around the check. */
async function dialer(ordered, { verify = untilAborted, timeoutMs = 1000 } = {}) {
  const far = [], logger = { warn: vi.fn() }, state = { stopped: false }, stages = ordered ? routeFixture(3) : null;
  const network = createPartitionNetwork({ maxPeers: 4, timeoutMs, createEndpoint: () => ({ close() {} }),
    transport: { onDataChannel: () => () => {}, getPeerBinding: () => ({ local: 'a', remote: 'b' }),
      openDataChannel: () => { const pair = channels(); far.push(pair[1]); return pair[0]; } },
    verifyPeer: createLoggedPeerVerification({ verify, logger, isClosed: () => state.stopped }),
    ...(ordered ? { label: 'reploid-partitions-ordered', ordered: { maxRouteBytes: 16384, validateRoute: async () => true } } : {}) });
  return { far, logger, state, network, dial: () => network.connect('transport-b', ordered ? { route: stages.route } : undefined),
    async close() { await network.close(); await stages?.runner.close(); } };
}
const settled = () => new Promise(resolve => setTimeout(resolve, 5));

describe.each([['control', false], ['ordered route', true]])('identity check on a %s channel', (_name, ordered) => {
  it('names a channel the peer closed as closed, once, and not as a failed identity', async () => {
    const f = await dialer(ordered);
    for (let dial = 0; dial < 3; dial++) {
      const connecting = f.dial(), refused = expect(connecting).rejects.toThrow();
      f.far.at(-1).close(); await refused; await settled();
    }
    expect(f.logger.warn.mock.calls).toEqual([[CLOSED, 'transport-b', expect.stringContaining('closed during authentication')]]);
    await f.close();
  });
  it('still reports a check that timed out as failed, every time', async () => {
    const f = await dialer(ordered, { timeoutMs: 10 });
    for (let dial = 0; dial < 2; dial++) { await expect(f.dial()).rejects.toThrow(); await settled(); }
    expect(f.logger.warn.mock.calls).toEqual(Array(2).fill([FAILED, 'transport-b', expect.stringContaining('timed out')]));
    await f.close();
  });
  it('still reports a refused proof as failed', async () => {
    const f = await dialer(ordered, { verify: async () => { throw new Error('Peer identity signature mismatch'); } });
    await expect(f.dial()).rejects.toThrow('signature mismatch');
    expect(f.logger.warn.mock.calls).toEqual([[FAILED, 'transport-b', 'Peer identity signature mismatch']]);
    await f.close();
  });
  it('says nothing when this participant itself stops', async () => {
    const f = await dialer(ordered), refused = expect(f.dial()).rejects.toThrow();
    f.state.stopped = true;
    await Promise.all([refused, f.close()]);
    expect(f.logger.warn).not.toHaveBeenCalled();
  });
});

it('names a later close again once the peer has been verified in between', async () => {
  const outcomes = ['closed', remote, 'closed', 'closed'], logger = { warn: vi.fn() };
  const check = createLoggedPeerVerification({ logger, verify: async () => {
    const outcome = outcomes.shift();
    if (outcome === 'closed') throw Object.assign(new Error('channel closed'), { code: 'PARTITION_CHANNEL_CLOSED' });
    return outcome;
  } });
  const results = [];
  for (let i = 0; i < 4; i++) results.push(await check('transport-b').catch(error => error.message));
  expect(results).toEqual(['channel closed', remote, 'channel closed', 'channel closed']);
  expect(logger.warn).toHaveBeenCalledTimes(2);
});
