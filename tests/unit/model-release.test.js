import { afterEach, expect, it, vi } from 'vitest';
import { createContributorReleaseCheck, modelReleaseMismatch } from '../../shared/config/model-release.js';

const installed = { id: 'model', identity: 'sha256:' + 'a'.repeat(64) };
const updated = { id: 'new-model', identity: 'sha256:' + 'b'.repeat(64), supersedes: [installed] };
const response = rows => ({ ok: true, json: async () => rows });
afterEach(() => vi.useRealTimers());

it('requires evidence for the exact advertised pair, without inferring version ordering from a hash', () => {
  const compare = (id, identity) => modelReleaseMismatch([updated], id, identity);
  expect(compare(updated.id, updated.identity)).toBeNull();
  expect(compare(installed.id, installed.identity)).toBe('replaced');
  expect(compare(updated.id, installed.identity)).toBe('different');
  expect(compare('private-model', installed.identity)).toBeNull();
  expect(compare(installed.id, undefined)).toBeNull();
  expect(modelReleaseMismatch([installed], 'other', updated.identity, { installed: true })).toBe('removed');
});

it('revalidates a long-lived pin, retries unavailable/invalid catalogs, and cancels without publishing late results', async () => {
  vi.useFakeTimers();
  let finish;
  const load = vi.fn().mockResolvedValueOnce(response([installed])).mockResolvedValueOnce(response([updated]))
    .mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(response([{}]))
    .mockResolvedValueOnce(response([installed])).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const onChange = vi.fn();
  const check = createContributorReleaseCheck({ url: '/config/chat-models.json', load, onChange, intervalMs: 1000 });
  check.sync(null, null);
  expect(load).not.toHaveBeenCalled();
  check.sync(installed.id, installed.identity);
  check.sync(installed.id, installed.identity);
  await vi.advanceTimersByTimeAsync(0);
  expect(check.status).toBe('current');
  expect(load).toHaveBeenCalledExactlyOnceWith('/config/chat-models.json', expect.objectContaining({ credentials: 'omit', cache: 'no-cache', referrerPolicy: 'no-referrer' }));
  for (const expected of ['replaced', 'unknown', 'unknown', 'current']) {
    await vi.advanceTimersByTimeAsync(1000);
    expect(check.status).toBe(expected);
  }
  await vi.advanceTimersByTimeAsync(1000);
  check.stop();
  expect(load.mock.lastCall[1].signal.aborted).toBe(true);
  finish(response([updated]));
  await vi.advanceTimersByTimeAsync(5000);
  expect(check.status).toBeNull();
  expect(load).toHaveBeenCalledTimes(6);
  expect(onChange.mock.calls.flat()).toEqual(['current', 'replaced', 'unknown', 'current']);
});
