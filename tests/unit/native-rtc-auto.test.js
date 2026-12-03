import { describe, expect, it, vi } from 'vitest';
import { createAutomaticRtcConfig, DIRECT_RTC_CONFIG } from '../../server/native-rtc-auto.js';
import { publicNeighborSample } from '../../packages/reploid/src/transport/public-neighbors.js';
import limits from '../../packages/reploid/src/transport/public-mesh-policy.json' with { type: 'json' };

const relay = { iceTransportPolicy: 'all', iceServers: [{ urls: ['turn:turn.cloudflare.com:3478?transport=udp'], username: 'u', credential: 'c' }] };

describe('automatic relay credentials for native participants', () => {
  it('uses issued TURN credentials, reuses them until near expiry, then renews', async () => {
    let time = 0;
    const renew = vi.fn(async () => ({ rtcFile: '/x/rtc.json', expiresAt: new Date(time + 600000).toISOString() }));
    const get = createAutomaticRtcConfig('/x', { renew, readerFor: () => async () => relay, now: () => time, warn: () => {} });
    expect(await get()).toEqual(relay);
    time = 400000; expect(await get()).toEqual(relay);
    expect(renew).toHaveBeenCalledTimes(1);
    time = 500000; await get();
    expect(renew).toHaveBeenCalledTimes(2);
  });

  it('falls back to direct STUN, warns once and retries no sooner than a minute later', async () => {
    let time = 0; const warn = vi.fn();
    const renew = vi.fn(async () => { throw new Error('RTC issuer returned HTTP 503'); });
    const get = createAutomaticRtcConfig('/x', { renew, now: () => time, warn });
    expect(await get()).toEqual(DIRECT_RTC_CONFIG);
    time = 30000; expect(await get()).toEqual(DIRECT_RTC_CONFIG);
    expect(renew).toHaveBeenCalledTimes(1);
    time = 61000; await get();
    expect(renew).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(DIRECT_RTC_CONFIG.iceServers.length).toBeGreaterThan(0);
  });

  it('never returns an expired relay configuration', async () => {
    let time = 0;
    const get = createAutomaticRtcConfig('/x', { renew: async () => ({ rtcFile: '/x/rtc.json', expiresAt: new Date(1000).toISOString() }),
      readerFor: () => async () => relay, now: () => time, warn: () => {} });
    time = 5000;
    expect(await get()).toEqual(DIRECT_RTC_CONFIG);
  });
});

describe('public neighbor sample', () => {
  const ids = n => Array.from({ length: n }, (_, i) => `peer-${String(i).padStart(3, '0')}`);
  it('connects every member of a room up to the neighbor target', () => {
    const members = ids(limits.neighborTarget + 1);
    expect(new Set(publicNeighborSample(members[0], members))).toEqual(new Set(members.slice(1)));
  });
  it('fills the sample limit with distinct members in a larger room', () => {
    const members = ids(128);
    const sample = publicNeighborSample(members[5], members, 0);
    expect(sample).toHaveLength(limits.sampleLimit);
    expect(new Set(sample).size).toBe(limits.sampleLimit);
    expect(sample).not.toContain(members[5]);
  });
});

describe('participant ICE source', async () => {
  const { resolveNativeRtcConfig } = await import('../../server/native-rtc-auto.js');
  it('uses automatic relay credentials by default, direct STUN with --no-relay, and refuses both flags', () => {
    expect(typeof resolveNativeRtcConfig({ 'identity-file': '/tmp/x/identity.json' })).toBe('function');
    expect(resolveNativeRtcConfig({ 'identity-file': '/tmp/x/identity.json', 'no-relay': true })).toBeNull();
    expect(() => resolveNativeRtcConfig({ 'no-relay': true, 'rtc-config-file': '/tmp/x/rtc.json' })).toThrow('Choose');
    expect(typeof resolveNativeRtcConfig({ 'rtc-config-file': '/tmp/x/rtc.json' })).toBe('function');
  });
});
