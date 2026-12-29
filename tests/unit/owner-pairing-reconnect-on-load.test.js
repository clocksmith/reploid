import { expect, it, vi } from 'vitest';
import { createChatSession } from '../../apps/poolday/host/chat-session.js';
import { createChatTestService } from '../fixtures/chat-service.js';
import { memoryStorage } from '../helpers/memory-storage.js';
import { startSwarmAutoconnect } from '../../apps/poolday/host/swarm-autoconnect.js';


it('reconnects a previously paired phone to its desktop room when the session opens', async () => {
  const roomId = 'reploid-swarm-owner-cd5dbb69addd22030a3ebd51d41b208c6148';
  const storage = memoryStorage({ 'reploid.owner-paired-desktop:v1': JSON.stringify({
    hostParticipantId: `peer:${'a'.repeat(24)}`, hostLabel: 'Studio', roomId, pairedAt: 1 }) });
  const connect = vi.fn(async () => {});
  const session = createChatSession({ storage, service: createChatTestService(),
    swarm: { getState: () => ({ consumer: { peers: [] } }), connect, getOwnerPairingChannel: () => null } });
  await vi.waitFor(() => expect(connect).toHaveBeenCalledWith(expect.objectContaining({ roomId })));
  await session.close();
});

it('does not connect anywhere on load when no desktop is paired', async () => {
  const connect = vi.fn(async () => {});
  const session = createChatSession({ storage: memoryStorage({}), service: createChatTestService(),
    swarm: { getState: () => ({ consumer: { peers: [] } }), connect, getOwnerPairingChannel: () => null } });
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(connect).not.toHaveBeenCalledWith(expect.objectContaining({ roomId: expect.anything() }));
  await session.close();
});

it.each(['reploid.owner-paired-desktop:v1', 'reploid.guest-host:v1'])('keeps a paused %s offline until explicit reconnect to its room', async key => {
  const roomId = 'reploid-swarm-remembered';
  const storage = memoryStorage({ [key]: JSON.stringify({ hostParticipantId: 'peer:' + 'b'.repeat(24), roomId }) });
  const connect = vi.fn(async () => {});
  const session = createChatSession({ storage, service: createChatTestService(), models: [],
    swarm: { getState: () => ({ paused: true }), connect, getOwnerPairingChannel: () => null } });
  try {
    await Promise.resolve();
    expect(connect).not.toHaveBeenCalled();
    await session.connect();
    expect(connect).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ roomId }));
  } finally { await session.close(); }
});

it('rechecks a live connection on wake and coalesces discovery retries without overriding a pause', async () => {
  vi.useFakeTimers();
  const eventTarget = Object.assign(new EventTarget(), { document: Object.assign(new EventTarget(), { hidden: false }) });
  let connected = true, enabled = true;
  const connect = vi.fn(async () => { connected = true; }), onWake = vi.fn();
  const auto = startSwarmAutoconnect({ eventTarget, connect, onWake, enabled: () => enabled, isConnected: () => connected,
    policy: { healthCheckMs: 60000, retryMs: [500] } });
  const visible = async hidden => {
    eventTarget.document.hidden = hidden;
    eventTarget.document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(1);
  };
  try {
    await vi.advanceTimersByTimeAsync(1);
    await visible(true);
    expect(onWake).not.toHaveBeenCalled();
    await visible(false);
    expect(onWake).toHaveBeenCalledOnce();
    expect(connect).not.toHaveBeenCalled();
    connected = false;
    eventTarget.dispatchEvent(new Event('online'));
    await visible(false);
    expect(connect).toHaveBeenCalledExactlyOnceWith({ automatic: true });
    connected = false;
    enabled = false;
    await visible(false);
    enabled = true;
    auto.pause();
    await visible(false);
    auto.close();
    await visible(false);
    expect(connect).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  } finally { auto.close(); vi.useRealTimers(); }
});
