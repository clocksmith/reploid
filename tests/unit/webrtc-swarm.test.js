/**
 * @fileoverview Unit tests for WebRTCSwarm module
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import UtilsModule from '../../core/utils.js';
import EventBusModule from '../../infrastructure/event-bus.js';
import WebRTCSwarmModule from '../../capabilities/communication/webrtc-swarm.js';
import { openSwarm } from '../helpers/open-swarm.js';
import { resolveConfig } from '../../shared/vendor/reploid/config/index.js';

const { value: config } = resolveConfig();
const MAX_BACKOFF_MS = config.webrtc.maxBackoffMs;

describe('WebRTCSwarm', () => {
  let swarm;
  let utils;
  let eventBus;
  let mockLocalStorage;
  let emittedEvents;

  beforeEach(() => {
    // Setup Utils mock
    utils = UtilsModule.factory();
    utils.logger = {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn()
    };

    // Setup EventBus
    const eventBusFn = EventBusModule.factory({ Utils: utils });
    emittedEvents = [];
    eventBus = {
      on: eventBusFn.on,
      emit: vi.fn((event, data) => {
        emittedEvents.push({ event, data });
        eventBusFn.emit(event, data);
      }),
      unsubscribeModule: eventBusFn.unsubscribeModule
    };

    // Mock localStorage
    mockLocalStorage = {};
    vi.stubGlobal('localStorage', {
      getItem: vi.fn((key) => mockLocalStorage[key] || null),
      setItem: vi.fn((key, value) => { mockLocalStorage[key] = value; }),
      removeItem: vi.fn((key) => { delete mockLocalStorage[key]; })
    });

    // Create swarm instance
    swarm = WebRTCSwarmModule.factory({ Utils: utils, EventBus: eventBus });
  });

  afterEach(() => {
    swarm.disconnect();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  describe('Received envelopes', () => {
    const envelope = (overrides = {}) => ({ protocolVersion: 1, type: 'goal-update', peerId: 'remote', timestamp: 7,
      payload: { id: 'goal' }, payloadSize: 13, ...overrides });
    const limit = config.webrtc.maxMessageBytes;

    async function receiving() {
      const opened = openSwarm(), channel = await opened.open(), handled = [];
      opened.swarm.onMessage('goal-update', (peer, payload) => handled.push([peer, payload]));
      const before = opened.swarm.getStats();
      return { ...opened, handled, receive: data => channel.onmessage({ data: typeof data === 'string' ? data : JSON.stringify(data) }),
        rejected: () => opened.swarm.getStats().rejected - before.rejected, clock: opened.swarm.getClock() };
    }

    it('delivers a valid envelope and moves the clock past the sender', async () => {
      const f = await receiving();
      try {
        f.receive(envelope({ timestamp: f.clock + 40 }));
        expect(f.handled).toEqual([['remote', { id: 'goal' }]]);
        expect(f.swarm.getClock()).toBe(f.clock + 41);
        expect(f.rejected()).toBe(0);
      } finally { f.swarm.disconnect(); }
    });

    it.each([
      ['another protocol version', envelope({ protocolVersion: 999 })],
      ['an unknown type', envelope({ type: 'invalid-type' })],
      ['no peer ID', envelope({ peerId: null })],
      ['another peer\'s ID', envelope({ peerId: 'someone-else' })],
      ['no timestamp', envelope({ timestamp: null })],
      ['a timestamp that is not a number', envelope({ timestamp: '7' })],
      ['a declared size over the limit', envelope({ payloadSize: limit + 1 })],
      ['a frame over twice the limit', envelope({ payload: { id: 'x'.repeat(limit * 2) } })],
      ['a frame that is not JSON', 'not valid json'],
      ['a frame that is not an object', 'null']
    ])('refuses %s without handling it or moving the clock', async (_case, data) => {
      const f = await receiving();
      try {
        f.receive(data);
        expect(f.handled).toEqual([]);
        expect(f.rejected()).toBe(1);
        expect(f.swarm.getClock()).toBe(f.clock);
        expect(f.swarm.getConnectedPeers()).toHaveLength(1);
        f.receive(envelope());
        expect(f.handled).toHaveLength(1);
      } finally { f.swarm.disconnect(); }
    });
  });

  describe('Sent envelopes', () => {
    it('wraps a payload with version, sender, next clock and size, and refuses one over the limit', async () => {
      const { swarm: joined, open } = openSwarm();
      try {
        const channel = await open(), clock = joined.getClock();
        channel.send.mockClear();
        expect(joined.sendToPeer('remote', 'goal-update', { id: 'goal' })).toBe(true);
        expect(JSON.parse(channel.send.mock.calls[0][0])).toEqual({ protocolVersion: 1, type: 'goal-update', peerId: 'local',
          timestamp: clock + 1, payload: { id: 'goal' }, payloadSize: 13 });
        expect(joined.sendToPeer('remote', 'goal-update', 'x'.repeat(config.webrtc.maxMessageBytes))).toBe(false);
        expect(joined.broadcast('goal-update', { id: 'goal' })).toBe(1);
        expect(channel.send).toHaveBeenCalledTimes(2);
      } finally { joined.disconnect(); }
    });
  });

  describe('Reconnect Logic', () => {
    it('doubles the wait after each failed attempt up to the limit, and stops on disconnect', async () => {
      vi.useFakeTimers();
      const attempts = [];
      class ClosingWebSocket {
        static OPEN = 1;
        constructor() { attempts.push(Date.now()); queueMicrotask(() => this.onclose?.()); }
        close() {}
      }
      try {
        vi.stubGlobal('WebSocket', ClosingWebSocket);
        swarm.disconnect();
        swarm = WebRTCSwarmModule.factory({ Utils: utils, EventBus: eventBus });
        await swarm.init();
        await vi.advanceTimersByTimeAsync(130_000);
        const waits = attempts.slice(1).map((at, i) => at - attempts[i]);
        expect(waits.slice(0, 7)).toEqual([1000, 2000, 4000, 8000, 16000, MAX_BACKOFF_MS, MAX_BACKOFF_MS]);
        const made = attempts.length;
        swarm.disconnect();
        await vi.advanceTimersByTimeAsync(MAX_BACKOFF_MS * 2);
        expect(attempts).toHaveLength(made);
      } finally { swarm.disconnect(); vi.useRealTimers(); }
    });
  });

  describe('Logical Clock', () => {
    it('should start at 0', () => {
      expect(swarm.getClock()).toBe(0);
    });
  });

  describe('Connection State', () => {
    it('should start in stopped state', () => {
      expect(swarm.getConnectionState()).toBe('stopped');
    });
  });

  describe('Peer Management', () => {
    it('should return empty array when no peers connected', () => {
      expect(swarm.getConnectedPeers()).toEqual([]);
    });
  });

  describe('Stats', () => {
    it('should return stats object', () => {
      const stats = swarm.getStats();

      expect(stats).toHaveProperty('connectionState');
      expect(stats).toHaveProperty('connectedPeers');
      expect(stats).toHaveProperty('totalPeers');
      expect(stats).toHaveProperty('messagesSent');
      expect(stats).toHaveProperty('messagesReceived');
      expect(stats).toHaveProperty('bytesSent');
      expect(stats).toHaveProperty('bytesReceived');
      expect(stats).toHaveProperty('relayMessagesSent');
      expect(stats).toHaveProperty('latencyByPeer');
      expect(stats).toHaveProperty('pendingIceCandidateCount');
      expect(stats).toHaveProperty('uptime');
    });

    it('should start with zero message counts', () => {
      const stats = swarm.getStats();

      expect(stats.messagesSent).toBe(0);
      expect(stats.messagesReceived).toBe(0);
      expect(stats.bytesSent).toBe(0);
      expect(stats.bytesReceived).toBe(0);
    });
  });

  describe('Message Handler Registration', () => {
    it('should allow registering handlers for valid types', () => {
      const handler = vi.fn();

      // Should not throw
      expect(() => {
        swarm.onMessage('ping', handler);
      }).not.toThrow();
    });

    it('should warn when registering handler for unknown type', () => {
      const handler = vi.fn();

      swarm.onMessage('unknown-type', handler);

      expect(utils.logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('unknown type')
      );
    });
  });

  describe('Feature Flag', () => {
    it('honors an explicitly disabled transport configuration', async () => {
      mockLocalStorage['REPLOID_SWARM_ENABLED'] = 'false';
      swarm.disconnect();
      swarm = WebRTCSwarmModule.factory({ Utils: utils, EventBus: eventBus,
        config: resolveConfig({ overrides: { mesh: { enabled: false } } }) });
      mockLocalStorage['REPLOID_SWARM_ENABLED'] = 'true';

      const result = await swarm.init();

      expect(result).toBe(false);
      expect(utils.logger.info).toHaveBeenCalledWith(
        expect.stringContaining('Disabled')
      );
    });

    it('settles an initial signaling failure and enters retrying state', async () => {
      class ClosingWebSocket {
        static OPEN = 1;

        constructor() {
          queueMicrotask(() => this.onclose?.());
        }

        close() {}
      }
      vi.stubGlobal('WebSocket', ClosingWebSocket);
      swarm.disconnect();
      swarm = WebRTCSwarmModule.factory({ Utils: utils, EventBus: eventBus });

      await expect(swarm.init()).resolves.toBe(false);
      expect(swarm.getConnectionState()).toBe('retrying');
      swarm.disconnect();
      expect(swarm.getConnectionState()).toBe('stopped');
    });
    it('automatically readmits discovery after signaling drops without a second init', async () => {
      vi.useFakeTimers();
      let listener;
      const adapter = {
        subscribe(next) { listener = next; return () => { listener = null; }; },
        publish: vi.fn(message => {
          if (message.type === 'join') queueMicrotask(() => listener?.({ ...message, type: 'joined', peers: [] }));
        }),
      };
      try {
        swarm.disconnect();
        swarm = WebRTCSwarmModule.factory({ Utils: utils, EventBus: eventBus, signalingAdapter: adapter });
        await expect(swarm.init()).resolves.toBe(true);
        await listener({ type: 'unavailable', reason: 'Fixture connection dropped' });
        expect(swarm.getConnectionState()).toBe('retrying');
        await vi.advanceTimersByTimeAsync(MAX_BACKOFF_MS);
        const joins = () => adapter.publish.mock.calls.filter(([m]) => m.type === 'join');
        expect(joins()).toHaveLength(2);
        expect(swarm.getConnectionState()).toBe('connected');
        swarm.disconnect();
        await vi.advanceTimersByTimeAsync(MAX_BACKOFF_MS);
        expect(joins()).toHaveLength(2);
      } finally { swarm.disconnect(); vi.useRealTimers(); }
    });

  });

  describe('Broadcast', () => {
    it('should return 0 when no peers connected', () => {
      const result = swarm.broadcast('ping', { ts: Date.now() });
      expect(result).toBe(0);
    });
  });

  describe('Send to Peer', () => {
    it('should return false when peer not found', () => {
      const result = swarm.sendToPeer('non-existent-peer', 'ping', {});
      expect(result).toBe(false);
    });
  });

  describe('Disconnect', () => {
    it('should not throw when called before init', () => {
      expect(() => {
        swarm.disconnect();
      }).not.toThrow();
    });

    it('should set connection state to stopped', () => {
      swarm.disconnect();
      expect(swarm.getConnectionState()).toBe('stopped');
    });
  });

  describe('Peer Identity', () => {
    it('names this peer for SwarmSync', async () => {
      const { swarm: joined, open } = openSwarm();
      try {
        await open();
        expect(joined._getPeerId()).toBe('local');
        expect(joined._getSessionId()).toBe('session');
      } finally { joined.disconnect(); }
    });
  });
});
