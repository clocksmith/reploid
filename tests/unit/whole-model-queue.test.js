// @vitest-environment node
// The provider's request queue on its own (packages/reploid/src/mesh/whole-model/queue.js): order, limits, endings and
// readiness, with no transport and no model. peer-generation-threads.test.js holds the same behaviour through the mesh.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createInboundQueue } from '../../packages/reploid/src/mesh/whole-model/queue.js';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

function open({ maxRunning = 1, maxQueued = 8, timeoutMs = 60000 } = {}) {
  const state = { ready: true }, events = [], started = [];
  const queue = createInboundQueue({ maxRunning, maxQueued, timeoutMs, ready: () => state.ready,
    onChange: () => events.push('change'), onCancelled: (request, reason) => events.push(`cancelled ${request.key}: ${reason.message}`) });
  const ask = (key, consumer = key, lane = key) => {
    const done = queue.enqueue({ key, consumer, lane });
    done.then(controller => started.push(controller ? key : `${key} ended`));
    return done;
  };
  return { queue, state, events, started, ask, settle: () => vi.advanceTimersByTimeAsync(0) };
}

describe('order', () => {
  it.each([
    ['one requester, one conversation', [['1', 'a', 'x'], ['2', 'a', 'x'], ['3', 'a', 'x']], ['1', '2', '3']],
    ['one requester, two conversations', [['1', 'a', 'x'], ['2', 'a', 'x'], ['3', 'a', 'y']], ['1', '3', '2']],
    ['two requesters', [['1', 'a', 'x'], ['2', 'a', 'x'], ['3', 'b', 'z'], ['4', 'b', 'z']], ['1', '3', '2', '4']],
    ['a requester that rejoins goes last', [['1', 'a', 'x'], ['2', 'b', 'y'], ['3', 'c', 'z'], ['4', 'a', 'x']], ['1', '2', '3', '4']],
    ['requesters before conversations', [['1', 'a', 'x'], ['2', 'a', 'y'], ['3', 'a', 'z'], ['4', 'b', 'w']], ['1', '4', '2', '3']]
  ])('%s', async (_name, asked, expected) => {
    const f = open();
    expect(f.queue.start('running')).toBeInstanceOf(AbortController);
    for (const request of asked) f.ask(...request);
    expect(f.queue.counts()).toEqual({ running: 1, queued: asked.length });
    let last = 'running';
    for (const key of expected) {
      f.queue.release(last);
      await f.settle();
      expect(f.started.at(-1)).toBe(key);
      last = key;
    }
    expect(f.started).toEqual(expected);
  });
});

describe('limits', () => {
  it('gives a free slot at once only while nothing waits for it', () => {
    const f = open({ maxRunning: 2, maxQueued: 1 });
    expect(f.queue.freeSlots()).toBe(2);
    f.queue.start('one');
    expect([f.queue.freeSlots(), f.queue.isFull(), f.queue.isQueueFull()]).toEqual([1, false, false]);
    f.queue.start('two');
    expect([f.queue.freeSlots(), f.queue.isFull(), f.queue.start('three')]).toEqual([0, false, null]);
    f.ask('three');
    expect([f.queue.isFull(), f.queue.isQueueFull(), f.queue.has('one'), f.queue.has('three'), f.queue.has('four')]).toEqual([true, true, true, true, false]);
    // A slot that is owed to a waiting request is not offered, even before that request starts.
    f.state.ready = false;
    f.queue.release('one');
    expect([f.queue.freeSlots(), f.queue.start('four'), f.queue.isFull(), f.queue.isQueueFull()]).toEqual([0, null, false, true]);
    expect(f.queue.queuedKeys()).toEqual(['three']);
    expect(f.queue.runningKeys()).toEqual(['two']);
  });
});

describe('endings', () => {
  it('a cancelled waiting request frees its place and tells its requester, unless asked not to', async () => {
    const f = open();
    f.queue.start('running');
    for (const key of ['one', 'two', 'three']) f.ask(key);
    f.events.length = 0;
    expect(f.queue.cancel('one', new Error('stopped'))).toBe(true);
    expect(f.events).toEqual(['cancelled one: stopped', 'change']);
    f.events.length = 0;
    expect(f.queue.cancel('two', new Error('gone'), { notify: false })).toBe(true);
    expect(f.events).toEqual(['change']);
    expect([f.queue.cancel('two', new Error('again')), f.queue.cancel('running', new Error('not waiting'))]).toEqual([false, false]);
    f.queue.release('running');
    await f.settle();
    expect(f.started).toEqual(['one ended', 'two ended', 'three']);
  });
  it('a request that waits out the timeout ends; one that started does not', async () => {
    const f = open({ timeoutMs: 5000 });
    f.queue.start('running');
    f.ask('late'); f.ask('next');
    await vi.advanceTimersByTimeAsync(4999);
    f.queue.release('running');
    await vi.advanceTimersByTimeAsync(10000);
    expect(f.started).toEqual(['late', 'next ended']);
    expect(f.events.filter(event => event !== 'change')).toEqual(['cancelled next: Remote job deadline exceeded']);
  });
  it('aborting a running request keeps its slot until it is released', async () => {
    const f = open(), controller = f.queue.start('running');
    f.ask('next');
    f.queue.abort('running', new Error('stopped'));
    f.queue.abort('unknown', new Error('ignored'));
    await f.settle();
    expect([controller.signal.reason.message, f.queue.counts().running, f.started.length]).toEqual(['stopped', 1, 0]);
    f.queue.release('running');
    await f.settle();
    expect(f.started).toEqual(['next']);
  });
  it('starts nothing once stopped', async () => {
    const f = open();
    f.queue.start('running');
    f.ask('waiting');
    f.queue.stop();
    f.queue.release('running');
    f.queue.resume();
    await vi.advanceTimersByTimeAsync(5000);
    expect(f.started).toEqual([]);
    f.queue.cancel('waiting', new Error('closed'), { notify: false });
    await f.settle();
    expect(f.started).toEqual(['waiting ended']);
  });
});

describe('readiness', () => {
  it('resumes when told, and looks again by itself while a request waits beside a free slot', async () => {
    const f = open();
    f.queue.start('running');
    f.ask('one'); f.ask('two');
    f.state.ready = false;
    f.queue.release('running');
    await vi.advanceTimersByTimeAsync(3000);
    expect(f.started).toEqual([]);
    f.events.length = 0;
    f.state.ready = true;
    await vi.advanceTimersByTimeAsync(1000);
    expect([f.started, f.events]).toEqual([['one'], ['change']]);
    f.state.ready = false;
    f.queue.release('one');
    f.state.ready = true;
    f.queue.resume();
    await f.settle();
    expect(f.started).toEqual(['one', 'two']);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(vi.getTimerCount()).toBe(0);
  });
});
