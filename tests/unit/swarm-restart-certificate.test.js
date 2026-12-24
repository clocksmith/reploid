import { createHash } from 'node:crypto';
import wrtc from '@roamhq/wrtc';
import { afterEach, expect, it } from 'vitest';
import { resolveConfig } from '../../packages/reploid/src/config/index.js';
import { createWebRTCSwarm } from '../../packages/reploid/src/transport/swarm.js';
import { createNativeRtcAdapter } from '../../server/native-rtc-adapter.js';

const wait = ms => new Promise(done => setTimeout(done, ms));
const until = async ready => { for (let i = 0; i < 250 && !ready(); i += 1) await wait(20); expect(ready()).toBeTruthy(); };
const open = [];
afterEach(() => { for (const swarm of open.splice(0)) swarm.disconnect(); });

/** Two real connections whose signaling this test can read and forge. */
async function pair({ relay = async message => message, bound = true } = {}) {
  const sockets = {}, connections = {}, rtc = createNativeRtcAdapter(wrtc);
  const join = async id => {
    class Socket {
      static OPEN = 1;
      readyState = 1;
      constructor() { sockets[id] = this; queueMicrotask(() => this.onopen?.()); }
      close() { this.readyState = 3; }
      receive(message) { return this.onmessage?.({ data: JSON.stringify(message) }); }
      send(text) {
        const message = JSON.parse(text);
        if (message.type === 'join') queueMicrotask(() => this.receive({ type: 'joined', peerId: id, roomId: 'test', peers: id === 'b' ? ['a'] : [] }));
        else if (message.targetPeer) void relay(message, connections).then(sent => sockets[message.targetPeer]?.receive(sent));
      }
    }
    class Connection extends rtc.RTCPeerConnection { constructor(...args) { super(...args); connections[id] = this; } }
    const swarm = createWebRTCSwarm({ peerId: id, getSessionId: () => 's', getRoomCredentials: () => ({ roomId: 'test', token: 'x'.repeat(32) }),
      config: resolveConfig({ overrides: { mesh: { enabled: true, roomId: 'test' },
        webrtc: { signalingUrl: 'wss://fixture.invalid', rtcConfig: { iceServers: [] }, heartbeatIntervalMs: 60000, connectTimeoutMs: 5000 } } }),
      ...rtc, WebSocket: Socket, RTCPeerConnection: Connection, EventBus: { emit() {} },
      Utils: { generateId: () => id, logger: { info() {}, debug() {}, warn() {}, error() {} } } });
    open.push(swarm); await swarm.init(); return swarm;
  };
  const a = await join('a'), b = await join('b');
  await until(() => a.getConnectedPeers().length && b.getConnectedPeers().length && (!bound || a.getPeerBinding('b') && b.getPeerBinding('a')));
  return { a, b, sockets, connections, binding: a.getPeerBinding('b') };
}
const withOtherCertificate = (sdp, setup) => sdp.replace(/a=fingerprint:.*\r\n/g, `a=fingerprint:sha-256 ${Array(32).fill('AB').join(':')}\r\n`)
  .replace(/a=setup:\w+/, `a=setup:${setup}`);

it.each(['active', 'actpass'])('ignores a restart offer that names another certificate (setup %s)', async setup => {
  const { a, b, sockets, connections, binding } = await pair();
  let heard = 0; a.onMessage('sync-request', () => { heard += 1; });
  const { sdp } = await connections.b.createOffer({ iceRestart: true });
  await sockets.a.receive({ type: 'offer', peerId: 'b', offer: { type: 'offer', sdp: withOtherCertificate(sdp, setup), reploidRenegotiation: 1 } });
  await wait(150);
  expect(a.getPeerBinding('b')).toEqual(binding);
  b.sendToPeer('a', 'sync-request', {});
  await until(() => heard === 1);
}, 20000);

it('ignores an answer to its own restart that names another certificate, and still takes the real one', async () => {
  const { a, sockets, connections, binding } = await pair(), deliver = sockets.b.receive.bind(sockets.b);
  let offer = null; sockets.b.receive = message => { if (message.type === 'offer') offer = message.offer; };
  const restarted = a.restartPath('b', { timeoutMs: 5000 });
  await until(() => offer);
  await sockets.a.receive({ type: 'answer', peerId: 'b', answer: { type: 'answer', sdp: withOtherCertificate(connections.b.localDescription.sdp, 'active') } });
  await wait(100);
  expect(a.getPeerBinding('b')).toEqual(binding);
  sockets.b.receive = deliver;
  await deliver({ type: 'offer', peerId: 'a', offer });
  expect(await restarted).toBe(true);
  expect(a.getPeerBinding('b')).toEqual(binding);
}, 20000);

it('never gains a certificate from a restart when the peer named its own in a way that identifies nobody', async () => {
  const sha512 = async connection => {
    let own; await until(() => { void connection.getStats().then(stats => { own ??= [...stats.values()].find(row => row.type === 'certificate'); }); return own; });
    return createHash('sha512').update(Buffer.from(own.base64Certificate, 'base64')).digest('hex').toUpperCase().match(/../g).join(':');
  };
  const relay = async (message, connections) => message.type !== 'offer' ? message : { ...message,
    offer: { ...message.offer, sdp: message.offer.sdp.replace(/a=fingerprint:.*\r\n/g, `a=fingerprint:sha-512 ${await sha512(connections[message.peerId])}\r\n`) } };
  const { a, b, sockets, connections, binding } = await pair({ relay, bound: false }), [here, there] = binding ? [b, a] : [a, b];
  const [from, to] = binding ? ['a', 'b'] : ['b', 'a'];
  expect(here.getPeerBinding(from)).toBeNull();
  expect(there.getPeerBinding(to)).not.toBeNull();
  const { sdp } = await connections[from].createOffer({ iceRestart: true });
  await sockets[to].receive({ type: 'offer', peerId: from, offer: { type: 'offer', reploidRenegotiation: 1,
    sdp: withOtherCertificate(sdp, 'active').replace('m=application', `a=fingerprint:sha-256 ${Array(32).fill('CD').join(':')}\r\nm=application`) } });
  await wait(150);
  expect(here.getPeerBinding(from)).toBeNull();
}, 20000);

it('restarts an open connection that keeps its certificates', async () => {
  const { a, b, binding } = await pair();
  expect(await a.restartPath('b', { timeoutMs: 5000 })).toBe(true);
  expect(a.getPeerBinding('b')).toEqual(binding);
  expect(b.getPeerBinding('a')).toEqual({ local: binding.remote, remote: binding.local });
}, 20000);
