// @vitest-environment node
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({ device: null }));
vi.mock('dopplerx/tooling', () => ({ getDevice: () => state.device, destroyBufferPool() {} }));
import { limitGpuPolls } from '../../server/native-gpu-fewer-polls.js';
import { createNativeGpuHost, main } from '../../server/native-participant.js';

// A proxy of an unnamed function prints as `function () { [native code] }` and has no name, like the functions Dawn makes.
const native = run => new Proxy((() => (...args) => run(...args))(), {});
/** A loop turned by hand, with its own clock. */
function loop() {
  const queue = [], target = { setImmediate: (callback, ...args) => { const entry = { callback, args }; queue.push(entry); return entry; },
    clearImmediate: entry => { const at = queue.indexOf(entry); if (at >= 0) queue.splice(at, 1); } };
  const f = { target, queue, original: { ...target }, time: 0, turn: () => { for (const { callback, args } of queue.splice(0)) callback(...args); } };
  f.restore = limitGpuPolls({ target, now: () => f.time });
  return f;
}
const navigatorBefore = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
afterEach(() => { state.device = null; if (navigatorBefore) Object.defineProperty(globalThis, 'navigator', navigatorBefore); else delete globalThis.navigator; });

describe('fewer checks while Dawn waits for the GPU', () => {
  it('runs a check at once and the following ones at most every 0.1 ms, without losing one', () => {
    const f = loop(); let checks = 0;
    const check = () => { checks++; f.target.setImmediate(native(check)); };
    f.target.setImmediate(native(check));
    f.turn(); expect(checks).toBe(1);
    for (let i = 0; i < 50; i++) f.turn();
    expect(checks).toBe(1); expect(f.queue).toHaveLength(1);
    f.time = 0.09; f.turn(); expect(checks).toBe(1);
    f.time = 0.1; f.turn(); expect(checks).toBe(2);
  });

  it('makes no new function while a check is held', () => {
    const f = loop(); f.target.setImmediate(native(() => {})); f.turn();
    f.target.setImmediate(native(() => {}));
    const turned = new Set(); for (let i = 0; i < 20; i++) { turned.add(f.queue[0].callback); f.turn(); }
    expect(turned.size).toBe(1);
  });

  it('passes every other caller straight through while a check is held', () => {
    const f = loop(), seen = []; f.target.setImmediate(native(() => {})); f.turn();
    f.target.setImmediate(native(() => seen.push('held')));
    function named() { seen.push('named'); }
    f.target.setImmediate(named); f.target.setImmediate(() => seen.push('arrow')); f.target.setImmediate(named.bind(null));
    f.target.setImmediate(native(value => seen.push(value)), 'argument'); f.target.setImmediate(native(() => seen.push('second check')));
    f.turn(); expect(seen).toEqual(['named', 'arrow', 'named', 'argument', 'second check']);
    f.time = 1; f.turn(); expect(seen.at(-1)).toBe('held');
  });

  it('goes on after a check that throws', () => {
    const f = loop(), after = vi.fn(); f.target.setImmediate(native(() => { throw new Error('check'); }));
    expect(() => f.turn()).toThrow('check');
    f.time = 1; f.target.setImmediate(native(() => after())); f.turn(); expect(after).toHaveBeenCalledOnce();
  });

  it('cancels a held check by the handle its caller got, and other immediates as before', () => {
    const f = loop(), run = vi.fn(), other = vi.fn(); f.target.setImmediate(native(() => {})); f.turn();
    const handle = f.target.setImmediate(native(() => run())), later = f.target.setImmediate(other);
    f.turn(); f.turn(); expect(other).toHaveBeenCalledOnce();
    f.target.clearImmediate(handle); expect(f.queue).toHaveLength(0);
    f.target.clearImmediate(later); f.target.clearImmediate(f.target.setImmediate(other));
    f.time = 1; f.turn(); expect(run).not.toHaveBeenCalled(); expect(other).toHaveBeenCalledOnce();
    f.target.setImmediate(native(() => run())); f.turn(); expect(run).toHaveBeenCalledOnce();
  });

  it('puts the originals back, still runs a held check and leaves a later replacement alone', () => {
    const f = loop(), run = vi.fn(); f.target.setImmediate(native(() => {})); f.turn();
    f.target.setImmediate(native(() => run())); f.restore(); expect(f.target).toEqual(f.original);
    f.time = 1; f.turn(); expect(run).toHaveBeenCalledOnce();
    const g = loop(), newer = () => {}; g.target.setImmediate = newer; g.restore(); expect(g.target.setImmediate).toBe(newer);
  });

  it('keeps the promisified form of the real setImmediate', async () => {
    const before = globalThis.setImmediate, restore = limitGpuPolls();
    try { expect(globalThis.setImmediate).not.toBe(before); await expect(promisify(globalThis.setImmediate)('value')).resolves.toBe('value'); } finally { restore(); }
    expect(globalThis.setImmediate).toBe(before);
  });

  it.each([[true], [false]])('is on in the GPU host only when asked for, until the provider is closed (%s)', async fewerPolls => {
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {} });
    const before = globalThis.setImmediate, reports = [];
    state.device = { queue: { onSubmittedWorkDone: async () => {} }, lost: Promise.resolve({ reason: 'destroyed' }), destroy() {} };
    const host = createNativeGpuHost(async () => ({ globals: {}, create: () => ({ requestAdapter: async () => ({ features: new Set() }) }) }),
      { backend: 'vulkan', fewerPolls, onBackend: report => reports.push(report) });
    expect(globalThis.setImmediate).toBe(before); await host.open();
    expect(globalThis.setImmediate !== before).toBe(fewerPolls); expect(reports[0].fewerPolls).toBe(fewerPolls || undefined);
    await host.close(); expect(globalThis.setImmediate).toBe(before);
  });

  it('is refused without --contribute', async () => {
    await expect(main({ argv: ['--connect-only', '--model', 'm', '--gpu-fewer-polls'] })).rejects.toThrow('--gpu-fewer-polls requires --contribute');
  });
});
