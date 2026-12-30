// @vitest-environment node
// The native host's opt-in step timing log: off without the flag, fixed numeric fields only, no identities or text,
// both observers stopped on close, and no failure ever reaching a step.
import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openNativeStepTimingLog, STEP_TIMING_SCHEMA } from '../../server/native-step-timing-log.js';
import { fixture, another } from '../fixtures/ordered-partition-ports.js';
import { createLayerPartitionRunner } from '../../packages/reploid/src/mesh/partitions/partition-runner.js';
import { main } from '../../server/native-participant-cli.js';

const roots = [];
afterEach(async () => { for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true }); });
const target = async () => { const root = await fs.mkdtemp(path.join(os.tmpdir(), 'step-timing-')); roots.push(root); return path.join(root, 'steps.jsonl'); };
const rows = async file => (await fs.readFile(file, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
const process = { sinceMs: 1, maxEventLoopDelayMs: 11, gcCount: 0, gcMs: 0, longestGcMs: 0 };
const identity = attemptId => ({ attemptId, threadId: 'secret-thread', requesterId: 'secret-requester' });
const receive = { requestId: 9, admissionMs: 1.23456, payloadArrivalMs: 0, readyToExecuteWaitMs: 0, receiveToExecuteMs: 1, preServeAuthorizationMs: 0,
  serveMs: 40, responseAuthorizationMs: 1, responsePreparationMs: 0, replyQueueAndEnqueueMs: 0, totalMs: 42 };
const metadata = (attemptId, step, operation = 'step') => ({ operation, step, partitionIndex: 1, identity: identity(attemptId),
  inputTokenIds: [4242], executionGrant: { signature: 'secret-signature' }, coordinatorId: 'secret-peer' });

describe('step timing log', () => {
  it('writes one row per step of a real ordered run, without identities, tokens or text', async () => {
    const file = await target(), log = await openNativeStepTimingLog({ file, now: () => 1000 });
    const f = fixture(3), run = f.stages[1].executeStage.getMockImplementation();
    f.stages[1].executeStage.mockImplementation(async args => ({ ...await run(args),
      metrics: { executionMs: 12.5, submitWaitMs: -1, note: 'secret-note', memory: { liveBytes: 5 } },
      transportTiming: { authorizationMs: 1, readyWaitMs: 0, payloadUploadMs: 0, responseWaitMs: 20, acceptanceMs: 1, totalMs: 22, peer: 'secret-peer' } }));
    const runner = createLayerPartitionRunner({ ...f, onStepTiming: log.onStepTiming });
    const plain = await f.runner.execute(f.request), first = await runner.execute(f.request);
    await runner.execute(another(f, 'attempt-two'));
    await runner.close(); await log.close();
    expect(first.content).toBe(plain.content);
    const written = await rows(file);
    expect(written.map(row => [row.schema, row.role, row.run, row.step])).toEqual(
      [1, 2].flatMap(number => [0, 1, 2].map(step => [STEP_TIMING_SCHEMA, 'starter', number, step])));
    const [row] = written;
    expect(Object.keys(row)).toEqual(['schema', 'at', 'role', 'run', 'step', 'totalMs', 'stages', 'process']);
    expect(row.stages.map(stage => stage.stage)).toEqual([0, 1, 2]);
    expect(row.stages[0]).not.toHaveProperty('transport');
    expect(row.stages[1].runtime).toMatchObject({ executionMs: 12.5, submitWaitMs: null });
    expect(row.stages[1].transport).toEqual({ authorizationMs: 1, readyWaitMs: 0, payloadUploadMs: 0, responseWaitMs: 20, acceptanceMs: 1, totalMs: 22 });
    expect(Object.keys(row.process)).toEqual(Object.keys(process));
    const text = await fs.readFile(file, 'utf8');
    for (const hidden of ['secret', 'thread', 'attempt', 'requester', 'node-', 'transport-', 'resident-', 'sha256', 'token', 'memory']) expect(text).not.toContain(hidden);
  });

  it('writes a stage row only for answered steps and keeps identities out of it', async () => {
    const file = await target(), log = await openNativeStepTimingLog({ file, now: () => 1000, watch: () => ({ read: () => process, stop() {} }) });
    log.onReceiveTiming(receive, metadata('secret-a', 0, 'reserve'));
    log.onReceiveTiming(receive, metadata('secret-a', 0));
    log.onReceiveTiming(receive, metadata('secret-b', 0));
    log.onReceiveTiming(receive, metadata('secret-a', 1));
    await log.close();
    const written = await rows(file), { requestId: _id, ...durations } = receive;
    expect(written[0]).toEqual({ schema: STEP_TIMING_SCHEMA, at: 1000, role: 'stage', run: 1, step: 0, stage: 1,
      receive: { ...durations, admissionMs: 1.235 }, process });
    expect(written.map(row => [row.run, row.step])).toEqual([[1, 0], [2, 0], [1, 1]]);
    const text = await fs.readFile(file, 'utf8');
    for (const hidden of ['secret', '4242']) expect(text).not.toContain(hidden);
  });

  it('measures a blocked event loop and stops measuring on close', async () => {
    const file = await target(), log = await openNativeStepTimingLog({ file });
    log.onReceiveTiming(receive, metadata('a', 0));
    await new Promise(resolve => setTimeout(resolve, 30));
    const until = performance.now() + 80; while (performance.now() < until);
    await new Promise(resolve => setTimeout(resolve, 30));
    log.onReceiveTiming(receive, metadata('a', 1));
    await log.close();
    expect((await rows(file))[1].process.maxEventLoopDelayMs).toBeGreaterThan(60);
    log.onReceiveTiming(receive, metadata('a', 2));
    await log.close();
    expect(await rows(file)).toHaveLength(2);
  });

  it('never throws into a step, reports one failure, and drops rows when the disk falls behind', async () => {
    const errors = [], stop = vi.fn(), written = [];
    let settle;
    const log = await openNativeStepTimingLog({ file: '/unused', onError: error => errors.push(error.message), watch: () => ({ read: () => process, stop }),
      openLog: async ({ onSettled }) => { settle = onSettled; return { write: row => written.push(row), close: async () => { throw new Error('disk gone'); } }; } });
    expect(() => log.onStepTiming(null, null)).not.toThrow();
    for (let step = 0; step < 4100; step++) log.onReceiveTiming(receive, metadata('a', step));
    expect(written).toHaveLength(4096);
    settle(); log.onReceiveTiming(receive, metadata('a', 5000));
    expect(written.at(-1).droppedRows).toBe(4);
    await expect(log.close()).resolves.toBeUndefined();
    expect(stop).toHaveBeenCalledTimes(1);
    expect(errors).toHaveLength(1);
  });

  it('does not let a throwing observer change the answer', async () => {
    const f = fixture(3), onStepTiming = vi.fn(() => { throw new Error('observer'); });
    const result = await createLayerPartitionRunner({ ...f, onStepTiming }).execute(f.request);
    expect(result.content).toBe('012');
    expect(onStepTiming).toHaveBeenCalledTimes(3);
  });

  it('needs --contribute, an absolute path and partition mode', async () => {
    await expect(openNativeStepTimingLog({ file: 'relative.jsonl' })).rejects.toThrow('--step-timing-log requires an absolute file path');
    const common = ['--model', 'm', '--gpu-module', 'webgpu'];
    await expect(main({ argv: ['--connect-only', ...common, '--step-timing-log', '/x/t.jsonl'] })).rejects.toThrow('--step-timing-log requires --contribute');
    await expect(main({ argv: ['--contribute', ...common, '--step-timing-log', 't.jsonl'] })).rejects.toThrow('absolute file path');
    await expect(main({ argv: ['--contribute', '--execution-mode', 'whole-model', '--model', 'm', '--model-directory', '/x', '--identity-file', '/x/i.json',
      '--gpu-module', 'webgpu', '--rtc-module', '@roamhq/wrtc', '--ws-module', 'ws', '--step-timing-log', '/x/t.jsonl'] })).rejects.toThrow('Whole-model execution cannot inherit');
  });
});
