// @vitest-environment node
// `npx reploid join CODE` pairs, downloads what is missing and serves; without a code it starts the joined computer again.
import { afterEach, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { hostProgress, runJoin } from '../../server/fleet/join.js';

const roots = [];
afterEach(async () => { for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true }); });
const temporary = async () => { const root = await fs.mkdtemp(path.join(os.tmpdir(), 'fleet-join-')); roots.push(root); return root; };

it('starts an already joined computer without a code, and says how to join when it has not', async () => {
  const state = await temporary(), serve = vi.fn(async () => {});
  await expect(runJoin(['--state', state], { serve })).rejects.toThrow('has not joined an account yet');
  expect(serve).not.toHaveBeenCalled();
  await fs.writeFile(path.join(state, 'host.json'), '{}');
  await runJoin(['--state', state], { serve });
  expect(serve).toHaveBeenCalledWith(path.join(state, 'host.json'), expect.anything());
});

it('shows a download in tenths, ready once, and only faults that follow a working start', () => {
  const log = vi.fn(), error = vi.fn(), show = hostProgress({ log, error });
  show({ error: 'failed start, thrown to the caller' });
  show({ modelFill: { phase: 'start', bytes: 1.2e9 } });
  for (let done = 0; done <= 100; done += 5) show({ modelFill: { phase: 'piece', bytes: 100, fetchedBytes: done, reusedBytes: 0 } });
  for (let i = 0; i < 3; i++) show({ execution: { ready: true, offering: true }, error: null });
  for (let i = 0; i < 2; i++) show({ execution: { ready: true, offering: true }, error: 'device lost' });
  expect(log.mock.calls.map(([line]) => line.trim())).toEqual(['Downloading the model: 1.2 GB',
    ...[0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100].map(value => value + '%'), expect.stringMatching(/^Ready\./)]);
  expect(error.mock.calls).toEqual([['device lost']]);
});
