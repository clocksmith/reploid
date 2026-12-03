import { afterEach, describe, expect, it, vi } from 'vitest';
import { createScopedRead } from '../../apps/poolday-react/src/features/computers/infrastructure/scopedRead';

type Deferred<T> = {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (cause: unknown) => void;
};

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('createScopedRead', () => {
  it('loads on open, preserves same-scope data during refresh, and drops stale data across scope changes', async () => {
    const req1 = deferred<string>();
    const req2 = deferred<string>();
    const req3 = deferred<string>();
    const reads = [req1, req2, req3];
    const read = vi.fn(() => {
      const next = reads.shift();
      if (!next) throw new Error('unexpected read');
      return next.promise;
    });
    const onChange = vi.fn();
    const handle = createScopedRead({ read, onChange });

    handle.setOpen(true, 'acct-a', '0:0');
    expect(read).toHaveBeenCalledTimes(1);
    expect(handle.snapshotFor('acct-a')).toEqual({ data: null, error: '', loading: true });

    req1.resolve('alpha-1');
    await Promise.resolve();
    expect(handle.snapshotFor('acct-a')).toEqual({ data: 'alpha-1', error: '', loading: false });

    // Same scope with a new refresh key keeps previous data visible while reloading.
    handle.sync('acct-a', '10:0');
    expect(read).toHaveBeenCalledTimes(2);
    expect(handle.snapshotFor('acct-a')).toEqual({ data: 'alpha-1', error: '', loading: true });

    // Switching scopes before req2 resolves clears old data immediately and drops req2 when it settles.
    handle.sync('acct-b', '0:0');
    expect(read).toHaveBeenCalledTimes(3);
    expect(handle.snapshotFor('acct-a')).toEqual({ data: null, error: '', loading: false });
    expect(handle.snapshotFor('acct-b')).toEqual({ data: null, error: '', loading: true });

    req2.resolve('stale-alpha-2');
    await Promise.resolve();
    expect(handle.snapshotFor('acct-b')).toEqual({ data: null, error: '', loading: true });

    req3.resolve('beta-1');
    await Promise.resolve();
    expect(handle.snapshotFor('acct-b')).toEqual({ data: 'beta-1', error: '', loading: false });

    // Clearing scope (sign out / disconnect) drops data immediately.
    handle.sync('', '');
    expect(handle.snapshotFor('acct-b')).toEqual({ data: null, error: '', loading: false });
    expect(handle.snapshotFor('')).toEqual({ data: null, error: '', loading: false });
  });

  it('schedules 10 s polls after settle and cancels cleanly on close, detach, and dispose', async () => {
    vi.useFakeTimers();
    let count = 0;
    const read = vi.fn(async () => `tick-${++count}`);
    const handle = createScopedRead({ read, onChange: vi.fn(), pollMs: 10000 });

    handle.setOpen(true, 'host-a', 'idle');
    await Promise.resolve();
    expect(read).toHaveBeenCalledTimes(1);
    expect(handle.snapshotFor('host-a').data).toBe('tick-1');

    await vi.advanceTimersByTimeAsync(10000);
    await Promise.resolve();
    expect(read).toHaveBeenCalledTimes(2);
    expect(handle.snapshotFor('host-a').data).toBe('tick-2');

    // Closing cancels polling.
    handle.setOpen(false, 'host-a', 'idle');
    await vi.advanceTimersByTimeAsync(20000);
    expect(read).toHaveBeenCalledTimes(2);

    // Reopening resumes polling; detach stops it without losing open state.
    handle.setOpen(true, 'host-a', 'idle');
    await Promise.resolve();
    expect(read).toHaveBeenCalledTimes(3);
    handle.detach();
    await vi.advanceTimersByTimeAsync(20000);
    expect(read).toHaveBeenCalledTimes(3);

    // Re-syncing after detach restarts when open; dispose stops everything and clears data.
    handle.sync('host-a', 'idle');
    await Promise.resolve();
    expect(read).toHaveBeenCalledTimes(4);
    handle.dispose();
    await vi.advanceTimersByTimeAsync(20000);
    expect(read).toHaveBeenCalledTimes(4);
    expect(handle.snapshotFor('host-a')).toEqual({ data: null, error: '', loading: false });
  });
});
