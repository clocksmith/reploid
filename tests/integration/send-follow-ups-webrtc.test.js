// @vitest-environment node
// A lost last packet on real node WebRTC. A local relay between the two connections drops exactly one packet: the only
// packet of a small request, so nothing later in the send can reveal the loss. The peer never opens the follow-up channel.
import dgram from 'node:dgram';
import wrtc from '@roamhq/wrtc';
import { afterEach, expect, it } from 'vitest';
import { createNativeRtcAdapter } from '../../server/native-rtc-adapter.js';
import { createPartitionDataChannel } from '../../packages/reploid/src/transport/partition-data-channel.js';
import policy from '../../shared/config/partition-policy.json' with { type: 'json' };

const cleanups = [];
afterEach(async () => { for (const clean of cleanups.splice(0).reverse()) await clean(); });
const { RTCPeerConnection } = createNativeRtcAdapter(wrtc, { safeClose: true });
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const until = (target, event, ready) => new Promise(resolve => {
  if (ready()) { resolve(); return; }
  target.addEventListener(event, () => { if (ready()) resolve(); });
});
const candidateOf = sdp => sdp.split('\r\n').find(line => /^a=candidate:.* udp .* \d+\.\d+\.\d+\.\d+ \d+ typ host/i.test(line));
const through = (sdp, candidate, port) => sdp.split('\r\n').filter(line => !line.startsWith('a=candidate:') || line === candidate)
  .map(line => line === candidate ? line.split(' ').map((part, index) => index === 5 ? String(port) : part).join(' ') : line).join('\r\n');
async function socket(address) {
  const made = dgram.createSocket('udp4');
  await new Promise(resolve => made.bind(0, address, resolve));
  cleanups.push(() => new Promise(resolve => made.close(resolve)));
  return made;
}

async function connection(withFollowUps) {
  const a = new RTCPeerConnection({ iceServers: [] }), b = new RTCPeerConnection({ iceServers: [] });
  cleanups.push(async () => { a.close(); b.close(); await wait(100); });
  const channel = a.createDataChannel('partition', { ordered: true });
  const side = a.createDataChannel('reploid-follow-ups', { negotiated: true, id: 1000, ordered: false, maxRetransmits: 0 });
  const labels = [], arrived = new Promise(resolve => b.addEventListener('datachannel', event => { labels.push(event.channel.label); resolve(event.channel); }));
  const described = async pc => { await until(pc, 'icegatheringstatechange', () => pc.iceGatheringState === 'complete'); return pc.localDescription; };
  await a.setLocalDescription(await a.createOffer());
  const offer = await described(a), from = candidateOf(offer.sdp), [address, port] = [from.split(' ')[4], Number(from.split(' ')[5])];
  const nearA = await socket(address), nearB = await socket(address), relay = { drop: false, dropped: 0 };
  await b.setRemoteDescription({ type: 'offer', sdp: through(offer.sdp, from, nearB.address().port) });
  await b.setLocalDescription(await b.createAnswer());
  const answer = await described(b), to = candidateOf(answer.sdp), [peerAddress, peerPort] = [to.split(' ')[4], Number(to.split(' ')[5])];
  nearA.on('message', data => {
    // 23 is DTLS application data; the request below is the only packet of this size.
    if (relay.drop && data[0] === 23 && data.length > 500) { relay.drop = false; relay.dropped += 1; return; }
    nearB.send(data, peerPort, peerAddress);
  });
  nearB.on('message', data => nearA.send(data, port, address));
  await a.setRemoteDescription({ type: 'answer', sdp: through(answer.sdp, to, nearA.address().port) });
  const remote = await arrived;
  await until(channel, 'open', () => channel.readyState === 'open' && side.readyState === 'open');
  const common = { limits: policy.executionChannel, authorize: async () => true, serve: async (_, bytes) => ({ sum: bytes.reduce((x, y) => x + y, 0) }) };
  const client = createPartitionDataChannel({ ...common, channel, localParticipantId: 'a', remoteParticipantId: 'b',
    ...(withFollowUps && { followUps: { channel: side, count: 3, gapMs: 10 } }) });
  const server = createPartitionDataChannel({ ...common, channel: remote, localParticipantId: 'b', remoteParticipantId: 'a' });
  cleanups.push(() => { client.close(); server.close(); });
  const request = async () => {
    const started = performance.now(), reply = await client.request({ step: 1 }, new Uint8Array(400).fill(1));
    expect(reply).toEqual({ sum: 400 });
    return performance.now() - started;
  };
  return { request, relay, labels };
}

it.each([[false], [true]])('resends a lost last packet (follow-ups: %s)', async withFollowUps => {
  const f = await connection(withFollowUps);
  for (let i = 0; i < 3; i++) { await f.request(); await wait(300); }
  f.relay.drop = true;
  const lost = await f.request();
  expect(f.relay.dropped).toBe(1);
  // WebRTC's resend timer is at least 400 ms. With follow-ups the loss shows about 30 ms after the send.
  if (withFollowUps) expect(lost).toBeLessThan(250); else expect(lost).toBeGreaterThan(350);
  await wait(300);
  await f.request();
  expect(f.labels).toEqual(['partition']);
}, 30000);
