import { expect, it, vi } from 'vitest';
import { createSwarmTransport } from '../../packages/reploid/src/transport/room.js';
import { resolveConfig } from '../../packages/reploid/src/config/index.js';

function webRtcRoom(createWebRTCSwarm) {
  const config = resolveConfig({ overrides: { mesh: { enabled: true, roomId: 'room' },
    webrtc: { transportOrder: ['webrtc'] } } });
  return createSwarmTransport({ config, createWebRTCSwarm, peerId: 'local',
    Utils: { logger: { info() {}, warn() {} } }, EventBus: { emit() {} } });
}

const swarm = init => ({ init, disconnect: vi.fn(), onMessage() {}, getPeerId: () => 'local',
  getConnectionState: () => 'connected' });

it.each(['throws', 'returns false'])('retries with a fresh WebRTC transport when initialization %s', async mode => {
  const first = swarm(async () => {
    if (mode === 'throws') throw new Error('join failed');
    return false;
  });
  first.getConnectionState = () => 'disconnected';
  const next = swarm(vi.fn(async () => true));
  const room = webRtcRoom(vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(next));
  try {
    expect(await room.init()).toBe(false);
    expect(room.getTransportType()).toBeNull();
    expect(first.disconnect).toHaveBeenCalledOnce();
    expect(await room.init()).toBe(true);
    expect(next.init).toHaveBeenCalledOnce();
    expect(room.getConnectionState()).toBe('connected');
  } finally { room.disconnect(); }
});

it('keeps a WebRTC-only swarm that scheduled its own signaling retry', async () => {
  const retrying = swarm(async () => false);
  retrying.getConnectionState = () => 'retrying';
  const room = webRtcRoom(() => retrying);
  try {
    expect(await room.init()).toBe(true);
    expect(room.getConnectionState()).toBe('retrying');
    expect(retrying.disconnect).not.toHaveBeenCalled();
  } finally { room.disconnect(); }
});

it('shares a pending WebRTC initialization without reporting premature success', async () => {
  const started = Promise.withResolvers(), join = Promise.withResolvers();
  const first = swarm(async () => { started.resolve(); return join.promise; });
  const room = webRtcRoom(() => first);
  try {
    const opening = room.init();
    await started.promise;
    const second = room.init();
    join.reject(new Error('join failed'));
    expect(await Promise.all([opening, second])).toEqual([false, false]);
    expect(first.disconnect).toHaveBeenCalledOnce();
  } finally { room.disconnect(); }
});

it('delivers application web messages through a room and rejects unknown message types', async () => {
  const channels = new Set();
  class Channel {
    constructor(name) { this.name = name; channels.add(this); }
    postMessage(data) {
      for (const channel of channels) if (channel !== this && channel.name === this.name) {
        queueMicrotask(() => channel.onmessage?.({ data: structuredClone(data) }));
      }
    }
    close() { channels.delete(this); }
  }
  const config = resolveConfig({ overrides: { mesh: { enabled: true, roomId: 'room' },
    webrtc: { broadcastRoomId: 'room', transportOrder: ['broadcast'] } } });
  const make = peerId => createSwarmTransport({ config, peerId, BroadcastChannel: Channel,
    Utils: { generateId: () => peerId, logger: { info() {}, warn() {}, debug() {}, error() {} } }, EventBus: { emit() {} } });
  const a = make('peer-a'), b = make('peer-b'), web = vi.fn(), unknown = vi.fn();
  try {
    b.onMessage('reploid:web-offer', web);
    b.onMessage('unknown-message', unknown);
    await a.init(); await b.init();
    expect(a.getPeerId()).toBe('peer-a');
    expect(a._getPeerId()).toBe(a.getPeerId());
    a.sendToPeer('peer-b', 'reploid:web-offer', { resource: 'public-page' });
    a.sendToPeer('peer-b', 'unknown-message', {});
    await vi.waitFor(() => expect(web).toHaveBeenCalledOnce());
    expect(web).toHaveBeenCalledWith('peer-a', { resource: 'public-page' }, expect.any(Object));
    expect(unknown).not.toHaveBeenCalled();
  } finally { a.disconnect(); b.disconnect(); }
});
