// @vitest-environment node
import { it, expect } from 'vitest';
import { withDevice, getDeviceQueue } from '../../packages/reploid/src/adapters/resident.js';
it('reports only actual serial device occupancy and cancelled waiters, without exposing mutable state', async () => {
  const service = {}, signal = new AbortController().signal;
  expect(getDeviceQueue(service)).toEqual({ capacity: 1, active: 0, queued: 0 });
  let finish;
  const running = withDevice(service, signal, () => new Promise(resolve => { finish = resolve; }));
  await Promise.resolve();
  const cancel = new AbortController();
  const waiting = withDevice(service, cancel.signal, () => { throw Error('must not enter'); });
  const rejected = expect(waiting).rejects.toThrow('cancel waiter');
  expect(getDeviceQueue(service)).toEqual({ capacity: 1, active: 1, queued: 1 });
  getDeviceQueue(service).queued = 999;
  expect(getDeviceQueue(service).queued).toBe(1);
  expect(getDeviceQueue({}).active).toBe(0);
  cancel.abort(new Error('cancel waiter')); await rejected;
  expect(getDeviceQueue(service)).toEqual({ capacity: 1, active: 1, queued: 0 });
  finish(); await running;
  expect(getDeviceQueue(service)).toEqual({ capacity: 1, active: 0, queued: 0 });
});
