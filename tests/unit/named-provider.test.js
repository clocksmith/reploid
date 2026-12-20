import { describe, expect, it, vi } from 'vitest';
import { findNamedProvider } from '../../packages/reploid/src/mesh/named-provider.js';

const wanted = 'peer:' + '1'.repeat(24), other = 'peer:' + '2'.repeat(24);
/** `answers` maps a connection to the key it proves; a connection not in it never answers. */
const boot = (answers, proven = {}) => {
  const waiting = [], dropped = [];
  const find = () => findNamedProvider({ candidates: ['silent', 'other', 'wanted'], recipientIds: [wanted], getVerified: peerId => proven[peerId] ?? null,
    verify: (peerId, signal) => answers[peerId] ? Promise.resolve(answers[peerId])
      : new Promise((_resolve, reject) => { waiting.push(peerId); signal.addEventListener('abort', () => { dropped.push(peerId); reject(signal.reason); }); }) });
  return { waiting, dropped, find };
};

describe('finding a named computer', () => {
  it('needs no proof when it has already proved itself', async () => {
    const verify = vi.fn();
    expect(await findNamedProvider({ candidates: ['a'], recipientIds: [wanted], getVerified: () => wanted, verify })).toBe(true);
    expect(verify).not.toHaveBeenCalled();
  });

  it('is found as soon as that computer proves itself, whoever else stays silent', async () => {
    const tab = boot({ other, wanted });
    expect(await tab.find()).toBe(true);
    expect(tab.dropped).toEqual(['silent']);
  });

  it('is not found after a few seconds when nobody proves to be that computer', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const tab = boot({ other }), found = tab.find();
      while (tab.waiting.length < 2) await new Promise(resolve => { setImmediate(resolve); });
      await vi.advanceTimersByTimeAsync(5000);
      expect(await found).toBe(false);
      expect(tab.dropped.sort()).toEqual(['silent', 'wanted']);
    } finally { vi.useRealTimers(); }
  });

  it('stops when the caller stops', async () => {
    const stop = new AbortController(), tab = boot({});
    const found = findNamedProvider({ candidates: ['silent'], recipientIds: [wanted], getVerified: () => null, signal: stop.signal,
      verify: (_peerId, signal) => new Promise((_resolve, reject) => { signal.addEventListener('abort', () => reject(signal.reason)); }) });
    stop.abort(new Error('stopped'));
    await expect(found).rejects.toThrow('stopped');
    expect(tab.dropped).toEqual([]);
  });
});
