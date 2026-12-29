import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBrowserOwnerPairing } from '../../apps/poolday/host/owner-pairing.js';
import { createBrowserGuestJoin } from '../../apps/poolday/host/guest-join.js';
import { createChatSession } from '../../apps/poolday/host/chat-session.js';
import { createChatTestService } from '../fixtures/chat-service.js';
import { memoryStorage } from '../helpers/memory-storage.js';

const ROOM = 'reploid-swarm-guest-recheck', HOST = `peer:${'a'.repeat(24)}`, FRIEND = `peer:${'b'.repeat(24)}`;
const savedGuest = (extra = {}) => memoryStorage({ 'reploid.guest-host:v1': JSON.stringify({ hostParticipantId: HOST, hostLabel: 'Desk', roomId: ROOM, ...extra }) });
const savedOwner = () => memoryStorage({ 'reploid.owner-paired-desktop:v1': JSON.stringify({ hostParticipantId: HOST, roomId: ROOM }) });

/** A room whose computers prove who they are only when asked, as the mesh leaves the one it had no time for. */
function room() {
  const open = new Map(), verified = new Map(), asked = [];
  const channel = { roomId: ROOM,
    transport: { getConnectedPeers: () => [...open.keys()].map(id => ({ id })), getPeerBinding: id => open.has(id) ? { id } : null },
    getPeers: () => [], getPeerStates: () => [...open].map(([id, peer]) => ({ id, attemptId: peer.attemptId, channelState: 'open', path: 'direct' })),
    currentPeer: id => verified.get(id) ?? null,
    verifyPeer: vi.fn(async (id, signal) => {
      asked.push(id);
      const identity = await open.get(id).prove(signal);
      signal.throwIfAborted();
      verified.set(id, identity);
      return identity;
    }) };
  return { channel, asked,
    arrive(id, identity, { attemptId = `${id}:1`, prove = async () => identity } = {}) { verified.delete(id); open.set(id, { attemptId, prove }); },
    depart(id) { open.delete(id); verified.delete(id); } };
}
const settle = () => new Promise(resolve => setTimeout(resolve, 10));
afterEach(() => vi.useRealTimers());

describe('a returning guest and its host', () => {
  it.each(['guest', 'owner'])('keeps the remembered %s host offline outside the intended room', async kind => {
    const network = room(), getChannel = () => network.channel;
    network.arrive('desk', HOST);
    const side = kind === 'guest' ? createBrowserGuestJoin({ getChannel, storage: savedGuest() })
      : createBrowserOwnerPairing({ getChannel, storage: savedOwner() });
    try {
      side.refreshConnection();
      await vi.waitFor(() => expect(side.state().status).toBe('online'));
      const request = side.circleOwnerRequest?.();
      for (const roomId of ['reploid-swarm-another', undefined]) {
        network.channel.roomId = roomId;
        side.refreshConnection();
        expect(side.state()).toMatchObject({ status: 'offline', hostParticipantId: HOST });
        if (request) {
          await expect(request({ op: 'circle-invites.list' })).rejects.toThrow(/changed/);
          expect(side.circleOwnerRequest()).toBeNull();
        }
      }
      expect(network.asked).toEqual(['desk']);
    } finally { side.close(); }
  });

  it.each(['guest', 'owner'])('withholds the %s link when the channel changes during verification', async kind => {
    const network = room(), sendToPeer = vi.fn();
    let channel = network.channel;
    Object.assign(channel.transport, { sendToPeer, onMessage: vi.fn() });
    network.arrive('desk', HOST);
    channel.currentPeer = () => HOST;
    channel.verifyPeer = async () => { channel = null; return HOST; };
    const getChannel = () => channel;
    const side = kind === 'guest' ? createBrowserGuestJoin({ getChannel, storage: memoryStorage() })
      : createBrowserOwnerPairing({ getChannel, storage: memoryStorage() });
    try {
      const link = { roomId: ROOM, signal: AbortSignal.timeout(500) };
      const attempt = kind === 'guest' ? side.join({ ...link, hostPeerId: HOST, token: 'a'.repeat(43) })
        : side.pair({ ...link, hostParticipantId: HOST, code: 'a'.repeat(24) });
      await expect(attempt).rejects.toThrow(/changed/);
      expect(sendToPeer).not.toHaveBeenCalled();
    } finally { side.close(); }
  });

  it('publishes invite controls only for a live paired host and invalidates retained controls on disconnect', async () => {
    const network = room();
    const storage = memoryStorage({ 'reploid.owner-paired-desktop:v1': JSON.stringify({ hostParticipantId: HOST, roomId: ROOM }) });
    const swarm = { getState: () => ({ consumer: { peers: [] } }), connect: async () => {}, getOwnerPairingChannel: () => network.channel };
    const session = createChatSession({ storage, service: createChatTestService(), swarm });
    const changes = [];
    const off = session.subscribe(() => changes.push(Boolean(session.circleInvites)));
    try {
      expect(session.circleInvites).toBeNull();
      network.arrive('desk', HOST);
      session.refreshNetwork();
      await vi.waitFor(() => expect(changes.at(-1)).toBe(true));
      const port = session.circleInvites;
      expect(session.circleInvites).toBe(port);
      network.depart('desk');
      session.refreshNetwork();
      expect(changes.at(-1)).toBe(false);
      expect(session.circleInvites).toBeNull();
      await expect(port.list()).rejects.toThrow('changed');
    } finally { off(); await session.close(); }
  });

  it('respects an explicit owner command port even without a network', async () => {
    const request = vi.fn(async () => []);
    const session = createChatSession({ storage: memoryStorage(), service: createChatTestService(), getCircleOwnerRequest: () => request });
    try {
      expect(await session.circleInvites.list()).toEqual([]);
      expect(request).toHaveBeenCalledWith({ op: 'circle-invites.list' });
    } finally { await session.close(); }
  });

  it('finds the host behind another guest, through the session\'s own network refresh', async () => {
    const network = room();
    network.arrive('friend', FRIEND); network.arrive('desk', HOST);
    const session = createChatSession({ storage: savedGuest(), service: createChatTestService(),
      swarm: { getState: () => ({ consumer: { peers: [] } }), connect: async () => {}, getOwnerPairingChannel: () => network.channel } });
    session.refreshNetwork();
    await vi.waitFor(() => expect(session.guestJoin.state().status).toBe('online'));
    network.depart('desk'); session.refreshNetwork();
    expect(session.guestJoin.state().status).toBe('offline');
    // The host restarts while the friend stays: a new connection is a new question.
    network.arrive('desk', HOST, { attemptId: 'desk:2' }); session.refreshNetwork();
    await vi.waitFor(() => expect(session.guestJoin.state().status).toBe('online'));
    await session.close();
  });

  it('never takes another computer for the host, and does not ask it twice on one connection', async () => {
    const network = room();
    network.arrive('impostor', FRIEND); network.arrive('second', `peer:${'c'.repeat(24)}`);
    const guest = createBrowserGuestJoin({ storage: savedGuest(), getChannel: () => network.channel, connect: async () => {} });
    for (let round = 0; round < 3; round++) { guest.refreshConnection(); await settle(); }
    expect(guest.state().status).toBe('offline');
    expect(network.asked).toEqual(['impostor', 'second']);
    guest.close();
  });

  it('still finds a host that connects while another proof is running', async () => {
    const network = room();
    let answer;
    network.arrive('friend', FRIEND, { prove: () => new Promise(resolve => { answer = () => resolve(FRIEND); }) });
    const guest = createBrowserGuestJoin({ storage: savedGuest(), getChannel: () => network.channel, connect: async () => {} });
    guest.refreshConnection();
    await vi.waitFor(() => expect(answer).toBeTypeOf('function'));
    network.arrive('desk', HOST); guest.refreshConnection();
    answer();
    await vi.waitFor(() => expect(guest.state().status).toBe('online'));
    guest.close();
  });

  it('asks a host again that was too busy to prove itself, less and less often', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const network = room(); let busy = true;
    network.arrive('desk', HOST, { prove: async () => { if (busy) throw Error('no proof in time'); return HOST; } });
    const guest = createBrowserGuestJoin({ storage: savedGuest(), getChannel: () => network.channel, connect: async () => {} });
    guest.refreshConnection();
    await vi.advanceTimersByTimeAsync(0);
    for (let round = 0; round < 20; round++) guest.refreshConnection(); // Page updates do not bring it forward.
    await vi.advanceTimersByTimeAsync(900);
    expect(network.asked).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(network.asked.length).toBeGreaterThan(3);
    expect(network.asked.length).toBeLessThan(9);
    expect(guest.state().status).toBe('offline');
    busy = false;
    await vi.advanceTimersByTimeAsync(31_000);
    expect(guest.state().status).toBe('online');
    const asked = network.asked.length;
    guest.leave(); await vi.advanceTimersByTimeAsync(120_000);
    expect(network.asked).toHaveLength(asked);
  });

  it('gives up on a silent computer after ten proofs, until it connects again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const network = room();
    network.arrive('desk', HOST, { prove: async () => null });
    const guest = createBrowserGuestJoin({ storage: savedGuest(), getChannel: () => network.channel, connect: async () => {} });
    guest.refreshConnection();
    await vi.advanceTimersByTimeAsync(3_600_000); guest.refreshConnection(); await vi.advanceTimersByTimeAsync(60_000);
    expect(network.asked).toHaveLength(10);
    network.arrive('desk', HOST, { attemptId: 'desk:2' }); guest.refreshConnection(); await vi.advanceTimersByTimeAsync(0);
    expect(guest.state().status).toBe('online');
    guest.close();
  });

  it('asks a computer whose proof does not hold only once', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const network = room();
    network.arrive('forger', null, { prove: async () => { throw Object.assign(Error('Invalid recipient identity proof'), { code: 'invalid-identity-proof' }); } });
    const guest = createBrowserGuestJoin({ storage: savedGuest(), getChannel: () => network.channel, connect: async () => {} });
    guest.refreshConnection(); await vi.advanceTimersByTimeAsync(600_000);
    expect(network.asked).toEqual(['forger']);
    guest.close();
  });

  it('drops a proof when its connection is replaced and asks on the new one at once', async () => {
    const before = room(), after = room();
    let signalSeen, current = before;
    before.arrive('friend', FRIEND, { prove: signal => { signalSeen = signal; return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))); } });
    after.arrive('desk', HOST);
    const guest = createBrowserGuestJoin({ storage: savedGuest(), getChannel: () => current.channel, connect: async () => {} });
    guest.refreshConnection();
    expect(before.asked).toEqual(['friend']); // Asked in the same turn, before the room can change.
    current = after; guest.refreshConnection();
    expect(signalSeen.aborted).toBe(true);
    expect(after.asked).toEqual(['desk']);
    await vi.waitFor(() => expect(guest.state().status).toBe('online'));
    expect(before.asked).toEqual(['friend']);
    guest.close();
  });

  it('a paired device that is unpaired while a retry is due asks nobody again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const network = room();
    network.arrive('desk', HOST, { prove: async () => null });
    const owner = createBrowserOwnerPairing({ getChannel: () => network.channel, connect: async () => {},
      storage: memoryStorage({ 'reploid.owner-paired-desktop:v1': JSON.stringify({ hostParticipantId: HOST, hostLabel: 'Desk', roomId: ROOM, pairedAt: 1 }) }) });
    owner.refreshConnection(); await vi.advanceTimersByTimeAsync(3500);
    const asked = network.asked.length;
    expect(asked).toBeGreaterThan(1);
    owner.unpair(); await vi.advanceTimersByTimeAsync(300_000);
    expect(network.asked).toHaveLength(asked);
    owner.close();
  });

  it.each(['guest', 'owner'])('a new %s link stops the search for the earlier host, and a failed one resumes it', async kind => {
    const network = room(); let signalSeen, silent = true;
    network.arrive('desk', HOST, { prove: signal => {
      signalSeen ??= signal;
      return silent ? new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))) : HOST;
    } });
    const ports = { getChannel: () => network.channel, connect: async () => {} };
    const other = `peer:${'d'.repeat(24)}`, stop = new AbortController();
    const side = kind === 'guest' ? createBrowserGuestJoin({ ...ports, storage: savedGuest() })
      : createBrowserOwnerPairing({ ...ports, storage: memoryStorage({ 'reploid.owner-paired-desktop:v1': JSON.stringify({ hostParticipantId: HOST, hostLabel: 'Desk', roomId: ROOM, pairedAt: 1 }) }) });
    side.refreshConnection();
    expect(signalSeen.aborted).toBe(false);
    const joining = kind === 'guest' ? side.join({ hostPeerId: other, token: 'a'.repeat(43), signal: stop.signal })
      : side.pair({ hostParticipantId: other, code: 'b'.repeat(24), signal: stop.signal });
    joining.catch(() => {});
    expect(signalSeen.aborted).toBe(true);
    silent = false; network.arrive('desk', HOST, { attemptId: 'desk:2' });
    stop.abort(new Error('stopped'));
    await expect(joining).rejects.toThrow();
    await vi.waitFor(() => expect(side.state()).toMatchObject({ status: 'online', hostParticipantId: HOST }));
    side.close();
  });

  it('an invite that ends during a proof, or after one, leaves the host offline and still the only one named', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] });
    for (const provenFirst of [false, true]) {
      const network = room(), onChange = vi.fn(); let finish;
      network.arrive('desk', HOST, { prove: () => provenFirst ? HOST : new Promise(resolve => { finish = () => resolve(HOST); }) });
      const guest = createBrowserGuestJoin({ storage: savedGuest({ expiresAt: Date.now() + 1000 }), getChannel: () => network.channel, connect: async () => {}, onChange });
      guest.refreshConnection(); await vi.advanceTimersByTimeAsync(500);
      expect(guest.state().status).toBe(provenFirst ? 'online' : 'offline');
      onChange.mockClear(); await vi.advanceTimersByTimeAsync(600);
      expect(onChange).toHaveBeenCalledTimes(1);
      finish?.(); await vi.advanceTimersByTimeAsync(5000);
      // The mesh itself may still record a late proof; the ended invite must not show as online.
      network.channel.currentPeer = () => HOST;
      expect(guest.state()).toMatchObject({ status: 'offline', joined: true, hostParticipantId: HOST });
      expect(network.asked).toEqual(['desk']);
      guest.close();
    }
  });

  it.each(['leave', 'close'])('%s ends the search and asks nobody else', async ending => {
    const network = room(), onChange = vi.fn();
    let signalSeen;
    network.arrive('friend', FRIEND, { prove: signal => { signalSeen = signal; return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))); } });
    network.arrive('desk', HOST);
    const guest = createBrowserGuestJoin({ storage: savedGuest(), getChannel: () => network.channel, connect: async () => {}, onChange });
    guest.refreshConnection();
    await vi.waitFor(() => expect(signalSeen).toBeDefined());
    guest[ending](); onChange.mockClear();
    await settle(); guest.refreshConnection(); await settle();
    expect(signalSeen.aborted).toBe(true);
    expect(network.asked).toEqual(['friend']);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('asks nobody once the invite has expired', async () => {
    const network = room(); let time = Date.now();
    network.arrive('desk', HOST);
    const guest = createBrowserGuestJoin({ storage: savedGuest({ expiresAt: time + 1000 }), getChannel: () => network.channel, connect: async () => {}, now: () => time });
    time += 2000; guest.refreshConnection(); await settle();
    expect(network.asked).toEqual([]);
    guest.close();
  });
});
