// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPartitionDataChannel, partitionBinaryResult } from '../../packages/reploid/src/transport/partition-data-channel.js';
import { createSendFollowUps } from '../../packages/reploid/src/transport/send-follow-ups.js';
import { createSendFollowUpOption } from '../../server/native-send-follow-ups.js';
import { main } from '../../server/native-participant-cli.js';
import { channels } from '../helpers/memory-peer-network.js';

beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
afterEach(() => vi.useRealTimers());
const side = (send = vi.fn()) => ({ readyState: 'open', send });
const options = channel => ({ channel, count: 3, gapMs: 10 });

describe('send follow-ups', () => {
  it('sends three 1-byte messages, one gap apart, and then nothing', () => {
    const channel = side(), onSent = vi.fn(), follow = createSendFollowUps({ ...options(channel), onSent });
    expect(vi.getTimerCount()).toBe(0);
    follow.sent();
    const seen = [];
    for (let i = 0; i < 6; i++) { vi.advanceTimersByTime(10); seen.push(channel.send.mock.calls.length); }
    expect(seen).toEqual([1, 2, 3, 3, 3, 3]);
    expect(channel.send.mock.calls.every(([data]) => data.byteLength === 1)).toBe(true);
    expect(onSent).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('arms each message only after the one before, so a late timer cannot send two together', () => {
    const channel = side(), follow = createSendFollowUps(options(channel));
    follow.sent();
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(10);
    expect(vi.getTimerCount()).toBe(1);
  });
  it('restarts after another send, and ends on a message from the peer or on close', () => {
    const channel = side(), follow = createSendFollowUps(options(channel));
    follow.sent(); vi.advanceTimersByTime(25); expect(channel.send).toHaveBeenCalledTimes(2);
    follow.sent(); vi.advanceTimersByTime(100); expect(channel.send).toHaveBeenCalledTimes(5);
    follow.sent(); vi.advanceTimersByTime(10); follow.heard(); vi.advanceTimersByTime(100);
    expect(channel.send).toHaveBeenCalledTimes(6);
    follow.sent(); follow.close(); follow.sent(); vi.advanceTimersByTime(100);
    expect(channel.send).toHaveBeenCalledTimes(6);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('gives up quietly when its channel is not open or refuses a message', () => {
    const closed = { ...side(), readyState: 'closed' }, broken = side(vi.fn(() => { throw new Error('gone'); }));
    for (const channel of [closed, broken]) { createSendFollowUps(options(channel)).sent(); vi.advanceTimersByTime(100); }
    expect(closed.send).not.toHaveBeenCalled();
    expect(broken.send).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });
  it.each([[{ count: 0 }], [{ gapMs: 0 }], [{ gapMs: 1.5 }], [{ channel: null }]])('refuses %j', bad => {
    expect(() => createSendFollowUps({ ...options(side()), ...bad })).toThrow('require a channel');
  });
});

describe('on a partition channel', () => {
  const limits = { maxFrameBytes: 512, maxControlBytes: 1024, maxPayloadBytes: 4096, maxPendingBytes: 8192, maxPendingRequests: 4,
    maxRequestsPerChannel: 32, maxBufferedBytes: 65536, maxTransferBytes: 1048576, timeoutMs: 1000, burstFrameBytes: 64, burstPayloadBytes: 300 };
  // `serveMs` keeps the peer busy after the request, as a stage does.
  function pair({ client, server, serveMs = 50 } = {}) {
    const [a, b] = channels(), wire = [];
    for (const [name, channel] of [['a', a], ['b', b]]) {
      const send = channel.send.bind(channel);
      channel.send = data => { wire.push([name, typeof data === 'string' ? data : [...new Uint8Array(data)]]); return send(data); };
    }
    const base = { limits, authorize: async () => true, serve: async (metadata, bytes) => {
      await new Promise(resolve => setTimeout(resolve, serveMs));
      return partitionBinaryResult({ step: metadata.step }, bytes.slice());
    } };
    return { wire,
      client: createPartitionDataChannel({ ...base, channel: a, localParticipantId: 'a', remoteParticipantId: 'b', ...(client && { followUps: options(client) }) }),
      server: createPartitionDataChannel({ ...base, channel: b, localParticipantId: 'b', remoteParticipantId: 'a', ...(server && { followUps: options(server) }) }) };
  }
  const payload = Uint8Array.from({ length: 300 }, (_, index) => index % 251);
  async function exchange(f) {
    const replies = [];
    for (let step = 0; step < 3; step++) {
      const reply = f.client.request({ step }, payload, { maxResponseBytes: 300 });
      await vi.advanceTimersByTimeAsync(200);
      replies.push([...(await reply).bytes]);
    }
    return replies;
  }

  it('sends none unless asked, and never changes a byte of the split\'s own channel', async () => {
    const plain = pair(), a = side(), b = side(), following = pair({ client: a, server: b });
    expect(await exchange(plain)).toEqual(await exchange(following));
    expect(following.wire).toEqual(plain.wire);
    expect(following.client.getReceipt()).toEqual(plain.client.getReceipt());
    // Both directions: the request's and the reply's sender each follow their own last frame.
    expect(a.send).toHaveBeenCalledTimes(9);
    expect(b.send).toHaveBeenCalledTimes(9);
  });
  it('works when only one side asks for it', async () => {
    const a = side(), f = pair({ client: a });
    expect((await exchange(f))[0]).toEqual([...payload]);
    expect(a.send).toHaveBeenCalledTimes(9);
  });
  it('stops when the reply arrives', async () => {
    const a = side(), f = pair({ client: a, serveMs: 15 });
    const reply = f.client.request({ step: 0 }, payload, { maxResponseBytes: 300 });
    await vi.advanceTimersByTimeAsync(200);
    await reply;
    expect(a.send).toHaveBeenCalledOnce();
  });
  it('leaves no timer behind when a request is aborted or the channel closes', async () => {
    const a = side(), f = pair({ client: a }), controller = new AbortController();
    const reply = f.client.request({ step: 0 }, payload, { signal: controller.signal, maxResponseBytes: 300 });
    reply.catch(() => {});
    await vi.advanceTimersByTimeAsync(5);
    // The cancellation is itself a send, so it may be followed; closing ends everything.
    controller.abort(new Error('stopped'));
    await expect(reply).rejects.toThrow('cancelled or timed out');
    f.client.close();
    const before = a.send.mock.calls.length;
    await vi.advanceTimersByTimeAsync(2000);
    expect(a.send).toHaveBeenCalledTimes(before);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('--send-follow-ups', () => {
  it('reports ready once, counts what it sent and reports it at shutdown', () => {
    const events = [], option = createSendFollowUpOption({ onEvent: event => events.push(event) });
    const channel = side(), transport = { openFollowUpChannel: vi.fn(() => channel) };
    const opened = option.open(transport, 'peer-1');
    expect(opened).toMatchObject({ channel, count: 3, gapMs: 10 });
    option.open(transport, 'peer-2');
    expect(transport.openFollowUpChannel.mock.calls).toEqual([['peer-1'], ['peer-2']]);
    createSendFollowUps(opened).sent(); vi.advanceTimersByTime(100);
    option.close(); option.close();
    expect(events).toEqual([{ event: 'send-follow-ups', state: 'ready', count: 3, gapMs: 10 }, { event: 'send-follow-ups', state: 'stopped', sent: 3 }]);
    expect(option.open(transport, 'peer-1')).toBeNull();
  });
  it('lets the split run without it when no channel can be opened', () => {
    const events = [], option = createSendFollowUpOption({ onEvent: event => { events.push(event); throw new Error('observer'); } });
    expect(option.open({ openFollowUpChannel() { throw new Error('not connected'); } }, 'peer')).toBeNull();
    expect(option.open({}, 'peer')).toBeNull();
    option.close();
    expect(events.map(event => event.state)).toEqual(['unavailable', 'unavailable']);
    expect(events[0].reason).toBe('not connected');
  });
  it('needs --contribute and partition mode', async () => {
    await expect(main({ argv: ['--connect-only', '--model', 'm', '--send-follow-ups'] })).rejects.toThrow('--send-follow-ups requires --contribute');
    await expect(main({ argv: ['--contribute', '--execution-mode', 'whole-model', '--model', 'm', '--model-directory', '/x', '--identity-file', '/x/i.json',
      '--gpu-module', 'webgpu', '--rtc-module', '@roamhq/wrtc', '--ws-module', 'ws', '--send-follow-ups'] })).rejects.toThrow('Whole-model execution cannot inherit');
  });
});
