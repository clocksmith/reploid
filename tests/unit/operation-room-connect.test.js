// How a requester picks the provider's advert in a room that also replays earlier messages: the answer naming its
// discovery request wins; a newer advert signed before the connection is accepted gets a ticket of its own.
import { describe, expect, it } from 'vitest';
import { connectOperationProvider, requestProviderAdvert } from '../../shared/pool/operation-room-connect.js';

const roomId = 'room-connect-1', providerId = 'sha256:' + 'a'.repeat(64);
const iso = offset => new Date(Date.now() + offset).toISOString();
const advert = (hash, createdOffset) => ({ fromPeerId: providerId, messageHash: hash, createdAt: iso(createdOffset), expiresAt: iso(createdOffset + 30000) });
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const until = async (check, label, ms = 8000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (check()) return; await wait(20); }
  throw new Error(`${label} did not settle`);
};

/** A room channel this test speaks for: it records what the requester posts and delivers what the test sends. */
function room({ refusals = 0 } = {}) {
  const listeners = new Set(), posted = [];
  const bus = {
    addEventListener: (type, fn) => listeners.add(fn), removeEventListener: (type, fn) => listeners.delete(fn),
    async postMessage(message) { if (refusals-- > 0) throw new Error('fetch failed'); posted.push(structuredClone(message)); }, close() {}
  };
  const deliver = (type, body) => { for (const fn of [...listeners]) fn({ data: { roomId, type, body } }); };
  return { bus, posted, deliver, requests: () => posted.filter(message => message.type === 'peer-run-request') };
}

function connect(channel, signal, { signing = () => 0, rtc = { opened: 0 }, verifying = () => 0 } = {}) {
  let signed = 0;
  const attempt = connectOperationProvider({ roomId, roomBusFactory: () => channel.bus, rtcConfig: { iceServers: [] },
    policy: { connectionMs: 12000 }, providerId, signal, currentAdvert: true, verifyAdvert: async advert => { const ms = verifying(advert); if (ms) await wait(ms); return true; },
    createTicket: async ({ assignment }) => {
      await wait(signing(signed++));
      return { messageHash: `ticket-for:${assignment.providerAdvertHash}`, createdAt: new Date().toISOString() };
    },
    assignment: { assignmentId: 'assignment-1', requesterId: 'sha256:' + 'b'.repeat(64), providerAdvertHash: null },
    // Reaching WebRTC means the requester took an acceptance.
    RTCPeerConnectionImpl: class { constructor() { rtc.opened += 1; throw new Error('no WebRTC in this test'); } } });
  attempt.catch(() => {});
  return attempt;
}
const named = request => request.body.ticket.messageHash.replace('ticket-for:', '');

describe('choosing the provider advert in a replaying room', () => {
  it('keeps the answer even when an advert the room replayed before it carries a later stamp', async () => {
    const channel = room(), controller = new AbortController(), rtc = { opened: 0 };
    connect(channel, controller.signal, { rtc });
    await until(() => channel.posted.some(message => message.type === 'provider-advert-request'), 'discovery request');
    const { requestId } = channel.posted.find(message => message.type === 'provider-advert-request').body;
    channel.deliver('provider-advert', { advert: advert('replayed-later-stamp', -1000) });
    channel.deliver('provider-advert', { advert: advert('answer', -5000), requestId });
    await until(() => channel.requests().length === 1, 'ticket');
    await wait(200);
    expect(channel.requests().map(named)).toEqual(['answer']);
    channel.deliver('peer-run-accepted', { schema: 'reploid.peer.operation-ready/v1', assignmentId: 'assignment-1', providerId,
      ticketHash: 'ticket-for:answer', session: 'ticket' });
    await until(() => rtc.opened === 1, 'connection to the answering provider');
    controller.abort(new Error('done'));
  });

  it('takes the answer naming its request over an advert the room replays', async () => {
    const channel = room(), controller = new AbortController();
    connect(channel, controller.signal);
    await until(() => channel.posted.some(message => message.type === 'provider-advert-request'), 'discovery request');
    const { requestId } = channel.posted.find(message => message.type === 'provider-advert-request').body;
    expect(requestId).toEqual(expect.any(String));
    // The replayed advert arrives first; the answer, signed later, names the request.
    channel.deliver('provider-advert', { advert: advert('stale', -5000) });
    channel.deliver('provider-advert', { advert: advert('fresh', -1000), requestId });
    await until(() => channel.requests().length === 1, 'ticket');
    expect(named(channel.requests()[0])).toBe('fresh');
    await wait(200);
    expect(channel.requests()).toHaveLength(1);
    controller.abort(new Error('done'));
  });

  it('moves its ticket to a newer advert when the provider restarts after the request, a bounded number of times', async () => {
    const channel = room(), controller = new AbortController();
    connect(channel, controller.signal);
    await until(() => channel.posted.some(message => message.type === 'provider-advert-request'), 'discovery request');
    // Only a replayed advert at first (an older provider build, or a provider still restarting): after the grace it is taken.
    channel.deliver('provider-advert', { advert: advert('replayed', -2000) });
    await until(() => channel.requests().length === 1, 'first ticket');
    expect(named(channel.requests()[0])).toBe('replayed');
    // The restarted provider announces itself: the requester asks again for that advert.
    channel.deliver('provider-advert', { advert: advert('restarted', 0) });
    await until(() => channel.requests().length === 2, 'replacement ticket');
    expect(named(channel.requests()[1])).toBe('restarted');
    // An older advert changes nothing; several newer ones at once get one ticket, for the newest.
    channel.deliver('provider-advert', { advert: advert('older', -3000) });
    for (const [index, hash] of ['n1', 'n2'].entries()) channel.deliver('provider-advert', { advert: advert(hash, 1000 * (index + 1)) });
    await until(() => channel.requests().length === 3, 'coalesced replacement');
    expect(named(channel.requests()[2])).toBe('n2');
    // Each later one counts against the bound of three replacements.
    channel.deliver('provider-advert', { advert: advert('n3', 3000) });
    await until(() => channel.requests().length === 4, 'third replacement');
    channel.deliver('provider-advert', { advert: advert('n4', 4000) });
    await wait(300);
    expect(channel.requests().map(named)).toEqual(['replayed', 'restarted', 'n2', 'n3']);
    controller.abort(new Error('done'));
  }, 15000);

  const accept = (channel, ticketHash) => channel.deliver('peer-run-accepted', { schema: 'reploid.peer.operation-ready/v1',
    assignmentId: 'assignment-1', providerId, ticketHash, session: 'ticket' });

  it('takes an acceptance that comes while the next ticket is being signed, and then does not send that ticket', async () => {
    const channel = room(), controller = new AbortController(), rtc = { opened: 0 };
    connect(channel, controller.signal, { signing: index => (index === 1 ? 600 : 0), rtc });
    await until(() => channel.posted.some(message => message.type === 'provider-advert-request'), 'discovery request');
    const { requestId } = channel.posted.find(message => message.type === 'provider-advert-request').body;
    channel.deliver('provider-advert', { advert: advert('first', -1000), requestId });
    await until(() => channel.requests().length === 1, 'first ticket');
    channel.deliver('provider-advert', { advert: advert('second', 0) });
    await wait(100);
    accept(channel, 'ticket-for:first');
    await wait(900);
    expect(channel.requests().map(named)).toEqual(['first']);
    expect(rtc.opened).toBe(1);
    controller.abort(new Error('done'));
  });

  it('ignores a late acceptance of a ticket it replaced, and takes the current one', async () => {
    const channel = room(), controller = new AbortController(), rtc = { opened: 0 };
    connect(channel, controller.signal, { rtc });
    await until(() => channel.posted.some(message => message.type === 'provider-advert-request'), 'discovery request');
    const { requestId } = channel.posted.find(message => message.type === 'provider-advert-request').body;
    channel.deliver('provider-advert', { advert: advert('first', -1000), requestId });
    await until(() => channel.requests().length === 1, 'first ticket');
    channel.deliver('provider-advert', { advert: advert('second', 0) });
    await until(() => channel.requests().length === 2, 'replacement');
    accept(channel, 'ticket-for:first');
    await wait(100);
    expect(rtc.opened).toBe(0);
    accept(channel, 'ticket-for:second');
    await until(() => rtc.opened === 1, 'acceptance of the current ticket');
    controller.abort(new Error('done'));
  });

  it('keeps an advert that arrives while its first ticket is being signed', async () => {
    const channel = room(), controller = new AbortController();
    connect(channel, controller.signal, { signing: index => (index === 0 ? 400 : 0) });
    await until(() => channel.posted.some(message => message.type === 'provider-advert-request'), 'discovery request');
    const { requestId } = channel.posted.find(message => message.type === 'provider-advert-request').body;
    channel.deliver('provider-advert', { advert: advert('first', -1000), requestId });
    await wait(100);
    channel.deliver('provider-advert', { advert: advert('during-signing', 0) });
    await until(() => channel.requests().length === 2, 'replacement after the first send');
    expect(channel.requests().map(named)).toEqual(['first', 'during-signing']);
    controller.abort(new Error('done'));
  });

  it('moves its ticket to the answer when it comes after the grace took a replayed advert', async () => {
    const channel = room(), controller = new AbortController();
    connect(channel, controller.signal);
    await until(() => channel.posted.some(message => message.type === 'provider-advert-request'), 'discovery request');
    const { requestId } = channel.posted.find(message => message.type === 'provider-advert-request').body;
    // Replayed with a later stamp than the answer, so only the answer's place in arrival can rank it ahead.
    channel.deliver('provider-advert', { advert: advert('replayed', -1000) });
    await until(() => channel.requests().length === 1, 'grace ticket');
    channel.deliver('provider-advert', { advert: advert('answer', -5000), requestId });
    await until(() => channel.requests().length === 2, 'ticket for the late answer');
    expect(channel.requests().map(named)).toEqual(['replayed', 'answer']);
    controller.abort(new Error('done'));
  });

  it('keeps a newer advert that arrived after the answer but was verified before it', async () => {
    const channel = room(), controller = new AbortController();
    connect(channel, controller.signal, { verifying: candidate => (candidate.messageHash === 'answer' ? 150 : 0) });
    await until(() => channel.posted.some(message => message.type === 'provider-advert-request'), 'discovery request');
    const { requestId } = channel.posted.find(message => message.type === 'provider-advert-request').body;
    channel.deliver('provider-advert', { advert: advert('answer', -1000), requestId });
    channel.deliver('provider-advert', { advert: advert('announced', 0) });
    await until(() => channel.requests().length >= 1, 'ticket');
    await wait(300);
    expect(channel.requests().map(named)).toEqual(['announced']);
    controller.abort(new Error('done'));
  });

  it('asks again while the relay refuses, as a provider serving its own relay restarts', async () => {
    const channel = room({ refusals: 3 }), controller = new AbortController();
    connect(channel, controller.signal);
    await until(() => channel.posted.some(message => message.type === 'provider-advert-request'), 'discovery request after refusals');
    const { requestId } = channel.posted.find(message => message.type === 'provider-advert-request').body;
    channel.deliver('provider-advert', { advert: advert('back', 0), requestId });
    await until(() => channel.requests().length === 1, 'ticket');
    expect(named(channel.requests()[0])).toBe('back');
    controller.abort(new Error('done'));
  });

  it('opens no channel to read an advert when it is already cancelled', async () => {
    let opened = 0;
    const controller = new AbortController();
    controller.abort(new Error('cancelled first'));
    await expect(requestProviderAdvert({ roomId, roomBusFactory: () => { opened += 1; return room().bus; }, providerId,
      verifyAdvert: async () => true, timeoutMs: 1000, signal: controller.signal })).rejects.toThrow('cancelled first');
    expect(opened).toBe(0);
  });
});
