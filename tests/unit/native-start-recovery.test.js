// @vitest-environment node
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { nativeExitStatus, openStartRecovery, startDelayMs, REFUSED_EXIT_STATUS } from '../../server/native-start-recovery.js';
import { createServingWatch } from '../../server/native-participant-state.js';

let directory, file;
beforeEach(async () => { directory = await mkdtemp(path.join(os.tmpdir(), 'reploid-starts-')); file = path.join(directory, 'state', 'identity-starts.json'); });
afterEach(async () => { vi.useRealTimers(); await rm(directory, { recursive: true, force: true }); });
const open = (more = {}) => openStartRecovery({ file, subject: 'model release', sleep: async () => {}, ...more });

it('doubles the wait between starts that do not last, up to fifteen minutes', () => {
  expect([0, 1, 2, 3, 4, 5, 6, 7, 50].map(startDelayMs)).toEqual([0, 0, 30_000, 60_000, 120_000, 240_000, 480_000, 900_000, 900_000]);
});

it('counts every start that did not end cleanly, a crash included, and waits before loading', async () => {
  const waits = [], onWait = event => waits.push(event), sleep = vi.fn(async () => {});
  for (let start = 0; start < 4; start++) expect(await (await open({ onWait, sleep })).wait()).toBe(true);
  expect(waits).toEqual([{ failures: 2, delayMs: 30_000 }, { failures: 3, delayMs: 60_000 }]);
  expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([30_000, 60_000]);
  // Another release or model, or an operator's stop, is a fresh start.
  expect((await open({ subject: 'model next-release' })).failures).toBe(0);
  const host = await open({ subject: 'model next-release' });
  expect(host.failures).toBe(1);
  await host.forget();
  expect((await open({ subject: 'model next-release' })).failures).toBe(0);
});

it('forgets failed starts only after the model has stayed ready for ten minutes', async () => {
  await open(); const host = await open();
  vi.useFakeTimers();
  host.observe({ phase: 'loading' }); host.observe({ phase: 'ready' });
  await vi.advanceTimersByTimeAsync(599_000);
  host.observe({ phase: 'failed' });
  await vi.advanceTimersByTimeAsync(600_000);
  expect(JSON.parse(await readFile(file, 'utf8')).starts).toBe(2);
  host.observe({ phase: 'ready' }); host.observe({ phase: 'executing' });
  await vi.advanceTimersByTimeAsync(600_000);
  vi.useRealTimers();
  await vi.waitFor(async () => { await expect(readFile(file, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' }); });
});

it('ends a wait at once when the host is asked to stop, and never lets its own file stop a host', async () => {
  await open(); await open();
  const stop = new AbortController(), host = await openStartRecovery({ file, subject: 'model release' });
  const waiting = host.wait(stop.signal);
  stop.abort();
  expect(await waiting).toBe(false);
  await writeFile(file, 'not json');
  expect((await open()).failures).toBe(0);
  const onError = vi.fn();
  await writeFile(path.join(directory, 'plain'), '');
  const blocked = await openStartRecovery({ file: path.join(directory, 'plain', 'starts.json'), subject: 'x', onError });
  expect(blocked.failures).toBe(0); expect(await blocked.wait()).toBe(true); expect(onError).toHaveBeenCalled();
});

it('gives faults in this computer\'s own files their own exit status, and nothing a peer sent', () => {
  const refused = Object.assign(new Error('manifest differs'), { code: 'NATIVE_MODEL_REFUSED' });
  expect(nativeExitStatus(refused)).toBe(REFUSED_EXIT_STATUS);
  expect(nativeExitStatus(new AggregateError([new Error('cleanup'), new Error('load', { cause: refused })]))).toBe(REFUSED_EXIT_STATUS);
  const loop = new Error('loop'); loop.cause = loop;
  for (const error of [loop, undefined, new Error('other'), ...['GPU_OUT_OF_MEMORY', 'WHOLE_MODEL_FILE_REJECTED', 'RESOURCE_EXHAUSTED'].map(code => Object.assign(new Error(code), { code }))]) {
    expect(nativeExitStatus(error)).toBe(1);
  }
});

it('stops on a misconfigured stage directory and retries a busy one', () => {
  expect(nativeExitStatus({ code: 'STAGE_DIRECTORY_CONFLICT' })).toBe(78);
  expect(nativeExitStatus({ code: 'STAGE_DIRECTORY_NOT_WHOLE_MODEL' })).toBe(78);
  expect(nativeExitStatus({ code: 'STAGE_DIRECTORY_BUSY' })).toBe(1);
});

it('ends a stage host whose stage stays failed, not one that moves to another stage or only asks', async () => {
  vi.useFakeTimers();
  const ended = [], watch = createServingWatch(error => ended.push(error.message), { contributing: true });
  const requester = createServingWatch(() => ended.push('requester'));
  const state = (phase, error = null) => ({ phase, error });
  watch(state('failed', 'GPU memory budget exceeded')); requester(state('failed', 'x'));
  await vi.advanceTimersByTimeAsync(30_000);
  watch(state('loading')); watch(state('ready'));
  await vi.advanceTimersByTimeAsync(120_000);
  expect(ended).toEqual([]);
  watch(state('failed', 'device lost')); watch(state('failed', 'device lost'));
  await vi.advanceTimersByTimeAsync(60_000);
  watch(state('failed', 'again'));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(ended).toEqual(['The stage failed: device lost']);
});
