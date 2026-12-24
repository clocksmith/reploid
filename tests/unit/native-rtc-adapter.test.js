import wrtc from '@roamhq/wrtc';
import { describe, expect, it, vi } from 'vitest';
import { fingerprint } from '../../packages/reploid/src/transport/sdp-fingerprint.js';
import { createNativeRtcAdapter, NATIVE_CLOSE_DELAY_MS } from '../../server/native-rtc-adapter.js';

const NAMES = ['localDescription', 'remoteDescription', 'currentLocalDescription', 'currentRemoteDescription',
  'pendingLocalDescription', 'pendingRemoteDescription'];
/** The library's inner object ends the process when a description is read while the library is changing it. */
class Inner {
  iceGatheringState = 'new';
  reads = [];
  local = null;
  remote = null;
  changing = 0;
}
for (const name of NAMES) Object.defineProperty(Inner.prototype, name, { get() {
  this.reads.push(name);
  if (name === 'localDescription' && this.iceGatheringState === 'complete') return this.local;
  if (name === 'remoteDescription' && !this.changing) return this.remote;
  throw new Error('segmentation fault');
} });
/** Like the library, it defines its properties on every connection and they cannot be replaced there. */
class NativeConnection extends EventTarget {
  signalingState = 'stable';
  constructor() {
    super();
    const inner = this._pc = new Inner();
    for (const name of [...NAMES, 'iceGatheringState']) Object.defineProperty(this, name, { get: () => inner[name] && inner[name] });
  }
  get reads() { return this._pc.reads; }
  async createOffer() { return { type: 'offer', sdp: 'made offer' }; }
  async createAnswer() { return { type: 'answer', sdp: 'made answer' }; }
  async setLocalDescription(description) {
    if (description.sdp === 'refused') throw new Error('refused');
    this._pc.local = description; this._pc.iceGatheringState = 'gathering';
    this.signalingState = description.type === 'offer' ? 'have-local-offer' : 'stable';
  }
  async change(apply) { this._pc.changing += 1; await new Promise(done => setTimeout(done, 2)); apply(); this._pc.changing -= 1; }
  /** The library keeps its own reading of what a peer sends. */
  async setRemoteDescription({ type, sdp }) {
    await this.change(() => { this._pc.remote = { type, sdp: sdp.replace(' + ignored', '') }; this.signalingState = type === 'offer' ? 'have-remote-offer' : 'stable'; });
  }
  async addIceCandidate({ candidate }) {
    if (!this._pc.remote) throw new Error('no remote description');
    await this.change(() => { this._pc.remote = { ...this._pc.remote, sdp: this._pc.remote.sdp + candidate }; });
  }
  gathered() { this._pc.local = { ...this._pc.local, sdp: this._pc.local.sdp + ' + addresses' }; this._pc.iceGatheringState = 'complete'; }
}
const open = () => new (createNativeRtcAdapter({ RTCPeerConnection: NativeConnection }).RTCPeerConnection)();
const offer = { type: 'offer', sdp: 'offer' }, answer = { type: 'answer', sdp: 'answer' };

describe('native connection descriptions', () => {
  it('answers from the applied text while the library may still be changing its own', async () => {
    const connection = open();
    expect([connection.localDescription, connection.remoteDescription, connection.currentRemoteDescription]).toEqual([null, null, null]);
    await connection.setRemoteDescription(offer);
    await connection.setLocalDescription(answer);
    expect([connection.localDescription, connection.remoteDescription]).toEqual([answer, offer]);
    expect([connection.currentLocalDescription, connection.currentRemoteDescription]).toEqual([answer, offer]);
    expect(connection.reads).toEqual(['remoteDescription']);
  });

  it('answers with what the library accepted from the peer, not with what the peer sent', async () => {
    const connection = open();
    await connection.setRemoteDescription({ type: 'offer', sdp: 'offer + ignored' });
    expect(connection.remoteDescription).toEqual(offer);
  });

  it('never reads the peer\'s description while its addresses are being added', async () => {
    const connection = open();
    await connection.setRemoteDescription(offer);
    const adding = [connection.addIceCandidate({ candidate: ' a' }), connection.addIceCandidate({ candidate: ' b' })];
    const again = connection.setRemoteDescription({ type: 'offer', sdp: 'second' }), late = connection.addIceCandidate({ candidate: ' c' });
    expect(connection.remoteDescription).toEqual(offer);
    await Promise.all([...adding, again, late]);
    expect(connection.remoteDescription.sdp).toBe('second');
    expect(connection._pc.remote.sdp).toBe('second c');
    await expect(open().addIceCandidate({ candidate: ' a' })).rejects.toThrow('no remote description');
  });

  it('refuses an address that was still waiting when the real connection closed', async () => {
    const { RTCPeerConnection } = createNativeRtcAdapter(wrtc);
    const [caller, called] = [new RTCPeerConnection({ iceServers: [] }), new RTCPeerConnection({ iceServers: [] })];
    caller.createDataChannel('data');
    const applying = called.setRemoteDescription(await caller.createOffer()).catch(() => {});
    const adding = called.addIceCandidate({ candidate: 'candidate:1 1 udp 1 127.0.0.1 9 typ host', sdpMid: '0', sdpMLineIndex: 0 });
    called.close(); caller.close();
    await expect(adding).rejects.toThrow('closed');
    await applying;
  });

  it('lists every address once they are all known, reading the library a single time', async () => {
    const connection = open();
    await connection.setLocalDescription(offer);
    connection.gathered();
    expect(connection.localDescription).toEqual({ type: 'offer', sdp: 'offer + addresses' });
    expect(connection.pendingLocalDescription.sdp).toBe('offer + addresses');
    await connection.setRemoteDescription(answer);
    expect([connection.currentLocalDescription.sdp, connection.pendingLocalDescription]).toEqual(['offer + addresses', null]);
    expect(connection.reads).toEqual(['localDescription', 'remoteDescription']);

    const called = open();
    await called.setRemoteDescription(offer); await called.setLocalDescription(answer); called.gathered();
    expect([called.localDescription.sdp, called.currentLocalDescription.sdp, called.pendingLocalDescription]).toEqual(['answer + addresses', 'answer + addresses', null]);
  });

  it('never reads the library again after a renegotiation, whose gathering state can still say complete', async () => {
    const connection = open();
    await connection.setLocalDescription(offer); connection.gathered();
    await connection.setRemoteDescription(answer);
    await connection.setLocalDescription({ type: 'offer', sdp: 'restart' });
    connection._pc.iceGatheringState = 'complete';
    expect(connection.localDescription.sdp).toBe('restart');
    expect(connection.currentLocalDescription).toEqual(offer);
    expect([connection.pendingLocalDescription.sdp, connection.pendingRemoteDescription]).toEqual(['restart', null]);
    await connection.setRemoteDescription({ type: 'answer', sdp: 'restart answer' });
    expect([connection.currentLocalDescription.sdp, connection.remoteDescription.sdp]).toEqual(['restart', 'restart answer']);
    expect(connection.reads).toEqual(['remoteDescription', 'remoteDescription']);
  });

  it('keeps the earlier descriptions when one is refused or rolled back', async () => {
    const connection = open();
    await connection.setRemoteDescription(offer); await connection.setLocalDescription(answer);
    await expect(connection.setLocalDescription({ type: 'offer', sdp: 'refused' })).rejects.toThrow('refused');
    expect(connection.localDescription).toEqual(answer);
    await connection.setLocalDescription({ type: 'offer', sdp: 'withdrawn' });
    await connection.setLocalDescription({ type: 'rollback' });
    expect([connection.localDescription, connection.remoteDescription]).toEqual([answer, offer]);
  });

  it('binds no certificate that the real library ignored, and keeps its descriptions through a rollback', async () => {
    const { RTCPeerConnection } = createNativeRtcAdapter(wrtc);
    const [caller, called] = [new RTCPeerConnection({ iceServers: [] }), new RTCPeerConnection({ iceServers: [] })];
    const hex = (count, value) => Array(count).fill(value).join(':');
    try {
      caller.createDataChannel('data');
      const sent = await caller.createOffer();
      const mixed = sent.sdp.replace(/a=fingerprint:.+\r\n/g, `a=fingerprint:sha-512 ${hex(64, 'AB')}\r\n`)
        .replace('m=application', `a=fingerprint:sha-256 ${hex(32, 'CD')}\r\nm=application`);
      expect(mixed).toMatch(/sha-256 CD/);
      await called.setRemoteDescription({ type: 'offer', sdp: mixed });
      expect(called.remoteDescription.sdp).not.toMatch(/sha-256/);
      expect(fingerprint(called.remoteDescription)).toBeNull();
      expect(fingerprint({ sdp: mixed })).toBeNull();
      expect(fingerprint(sent)).toMatch(/^sha-256 /);
      await caller.setLocalDescription(sent);
      await caller.setLocalDescription({ type: 'rollback' });
      expect([caller.signalingState, caller.localDescription]).toEqual(['stable', null]);
    } finally { caller.close(); called.close(); }
  });

  it('takes effect on the real library, whose connections exchange certificates as before', async () => {
    const { RTCPeerConnection } = createNativeRtcAdapter(wrtc);
    const [caller, called] = [new RTCPeerConnection({ iceServers: [] }), new RTCPeerConnection({ iceServers: [] })];
    try {
      for (const name of NAMES) expect(Object.getOwnPropertyDescriptor(caller._pc, name)?.get).toBeTypeOf('function');
      caller.createDataChannel('data');
      const sent = await caller.createOffer(); await caller.setLocalDescription(sent); await called.setRemoteDescription(sent);
      const reply = await called.createAnswer(); await called.setLocalDescription(reply); await caller.setRemoteDescription(reply);
      const certificate = description => /a=fingerprint:(.+)/.exec(description.sdp)[1];
      expect(certificate(caller.localDescription)).toBe(certificate(called.remoteDescription));
      expect(certificate(called.localDescription)).toBe(certificate(caller.remoteDescription));
      await vi.waitFor(() => expect(caller.iceGatheringState).toBe('complete'));
      expect(caller.localDescription.sdp).toMatch(/a=candidate:/);
    } finally { caller.close(); called.close(); }
  });

  it('makes the description itself when none is given', async () => {
    const connection = open();
    await connection.setLocalDescription();
    expect(connection.localDescription).toEqual({ type: 'offer', sdp: 'made offer' });
    await connection.setRemoteDescription(offer); await connection.setLocalDescription();
    expect(connection.localDescription).toEqual({ type: 'answer', sdp: 'made answer' });
  });
});

describe('channels that arrive after a native connection closed', () => {
  /** The library keeps such a channel until the connection is closed again. */
  class Closable extends NativeConnection {
    kept = new Set();
    close() { this.signalingState = 'closed'; this.kept.clear(); }
    arrive(channel) { this.kept.add(channel); this.dispatchEvent(Object.assign(new Event('datachannel'), { channel })); }
  }
  const channel = () => Object.assign(new EventTarget(), { readyState: 'open', bufferedAmount: 0, onmessage() {}, send() {}, close: vi.fn() });
  const settled = () => new Promise(done => setTimeout(done, NATIVE_CLOSE_DELAY_MS * 2));

  for (const safeClose of [true, false]) it(`are closed and let go, with safeClose ${safeClose}`, async () => {
    const connection = new (createNativeRtcAdapter({ RTCPeerConnection: Closable }, { safeClose }).RTCPeerConnection)();
    connection.close();
    await settled();
    expect(connection.signalingState).toBe('closed');
    const late = channel();
    connection.arrive(late);
    expect([late.close.mock.calls.length, late.onmessage]).toEqual([1, null]);
    await settled();
    expect(connection.kept.size).toBe(0);
  });

  it('leave an open connection and its channels alone', async () => {
    const connection = new (createNativeRtcAdapter({ RTCPeerConnection: Closable }, { safeClose: true }).RTCPeerConnection)();
    const early = channel();
    connection.arrive(early);
    await settled();
    expect([early.close.mock.calls.length, connection.kept.size, connection.signalingState]).toEqual([0, 1, 'stable']);
  });
});
