import { expect, it, vi } from 'vitest';
import { createPartitionLink } from '../../packages/reploid/src/mesh/partitions/partition-link.js';
import { createP2PTransport } from '../../packages/reploid/src/transport/assignment.js';

vi.mock('../../packages/reploid/src/transport/assignment.js', () => ({ createP2PTransport: vi.fn() }));
vi.mock('../../packages/reploid/src/mesh/peer-identity.js', () => ({
  createMeshPeerIdentity: () => ({ verify: async peer => peer, close() {} })
}));

function fixture(createEndpoint) {
  let accept;
  const closeTransport = vi.fn();
  createP2PTransport.mockImplementationOnce(({ onAuxiliaryChannel, onStateChange }) => {
    accept = onAuxiliaryChannel;
    closeTransport.mockImplementation(() => onStateChange('closed'));
    return { close: closeTransport, getState: () => 'connected' };
  });
  const link = createPartitionLink({ identity: { peerId: 'peer:' + 'a'.repeat(24) },
    kind: 'entry', roomId: 'room', initiator: false, timeoutMs: 5000, createEndpoint });
  link.acceptCode(btoa(JSON.stringify({ schema: 'reploid.partition-link/v1', peerId: 'peer:' + 'b'.repeat(24),
    roomId: 'room', kind: 'entry', signals: [] })));
  const channel = Object.assign(new EventTarget(), { label: 'reploid-partition-entry', readyState: 'open',
    send: vi.fn(), close: vi.fn() });
  expect(accept(channel)).toBe(true);
  return { link, channel, closeTransport };
}

it('disposes an endpoint that finishes opening after link closure without announcing readiness', async () => {
  const started = Promise.withResolvers(), opening = Promise.withResolvers();
  const { link, channel } = fixture(() => { started.resolve(); return opening.promise; });
  await started.promise;
  await link.close();
  const close = vi.fn();
  opening.resolve({ close });
  await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(link.endpoint).toBeNull();
  expect(channel.send).not.toHaveBeenCalled();
});

it('closes the transport exactly once even if endpoint cleanup throws', async () => {
  const close = vi.fn(() => { throw new Error('endpoint cleanup failed'); });
  const { link, closeTransport } = fixture(() => ({ close }));
  await vi.waitFor(() => expect(link.getState().ready).toBe(true));
  await expect(link.close()).rejects.toThrow('endpoint cleanup failed');
  await link.close();
  expect(closeTransport).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
});
