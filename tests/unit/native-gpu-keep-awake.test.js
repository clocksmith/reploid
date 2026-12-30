// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createGpuKeepAwake } from '../../server/native-gpu-keep-awake.js';
import { main } from '../../server/native-participant-cli.js';
import { createResidentPartition } from '../../packages/reploid/src/mesh/partitions/resident-partition.js';

const sha = 'sha256:' + 'a'.repeat(64);
beforeEach(() => { vi.useFakeTimers(); vi.stubGlobal('GPUBufferUsage', { COPY_DST: 8 }); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

function gpu() {
  const order = [], lost = Promise.withResolvers();
  const buffer = { destroy: vi.fn(() => order.push('buffer')) };
  const device = { lost: lost.promise, createBuffer: vi.fn(() => buffer), createCommandEncoder: () => ({ finish: () => 'empty' }),
    pushErrorScope: vi.fn(), popErrorScope: vi.fn(async () => null), queue: { writeBuffer: vi.fn(), submit: vi.fn(), onSubmittedWorkDone: vi.fn(async () => {}) } };
  return { device, buffer, lost, order, sent: () => device.queue.submit.mock.calls.length };
}

/** A real resident partition over a scripted Doppler session, so each way an answer can end takes its real path. */
async function stage(keepAwake, f, index = 1) {
  const plan = { schema: 'doppler.layer-partition-contract/v3', modelId: 'm', stageCount: 3,
    partitions: [0, 1, 2].map(at => ({ index: at, layerRange: [at * 2, at * 2 + 1] })) };
  const activation = { schema: 'doppler.activation-tensor/v1', dtype: 'f32', precision: 'f32', components: 1, elementStrideBytes: 4, hiddenSize: 8 };
  const stages = [0, 1, 2].map(at => ({ index: at, participantId: 'p' + at, transportId: 't' + at, residentId: 'r' + at, executionId: 'e' + at }));
  const session = { getDescriptor: () => ({ schema: 'doppler.resident-partition/v2', ready: true, modelId: 'm', modelIdentity: sha, planId: sha,
    index, stageCount: 3, layerRange: plan.partitions[index].layerRange, residentWeightBytes: 64, generationDigest: sha }),
  getRecoveryCapabilities: () => ({ schema: 'doppler.resident-recovery/v1', inputReplay: false, checkpointExport: false, checkpointImport: false }),
  tokenize: async () => ({ tokenIds: [1] }),
  executeStage: vi.fn(async request => ({ identity: request.identity, partitionIndex: index, step: request.step, tokenPosition: request.tokenPosition })),
  closeAttempt: vi.fn(async () => {}), close: vi.fn(async () => { f.order.push('session'); }) };
  const factory = { openResidentPartition: async () => session };
  const resident = createResidentPartition({ runtime: keepAwake ? keepAwake.wrapFactory(factory, async () => f.device) : factory,
    model: { id: 'm', identity: sha, generation: { maxTokens: 3 } }, plan, planId: sha, index, participantId: 'p' + index,
    limits: { maxAttempts: 20, maxConcurrentAttempts: 3 }, ordered: { stage: stages[index],
      runtime: { hashLayerPartitionPlan: () => sha, hashPartitionGeneration: () => sha, getPartitionActivationContract: () => activation } } });
  await resident.prepare({ approved: true });
  const identity = attemptId => ({ schema: 'reploid.partition-attempt/v2', threadId: 'thread', attemptId, requesterId: 'requester', placementGeneration: 0,
    route: { schema: 'reploid.partition-route/v1', modelId: 'm', modelIdentity: sha, planId: sha, stages, activation } });
  return { resident, session, close: (attempt = 'a') => resident.closeAttempt({ identity: identity(attempt) }),
    step: (step = 0, attempt = 'a') => resident.executeStage({ identity: identity(attempt), partitionIndex: index, step, tokenPosition: step }) };
}

const open = async options => {
  const f = gpu(), events = [], keepAwake = createGpuKeepAwake({ onEvent: event => events.push(event), ...options });
  return { f, events, keepAwake, ...await stage(keepAwake, f) };
};
/** Signals sent while `ms` pass. */
const during = async (f, ms) => { const before = f.sent(); await vi.advanceTimersByTimeAsync(ms); return f.sent() - before; };

describe('GPU keep-awake between split-model steps', () => {
  it('sends a small write and an empty submission only while an open answer waits for its next step', async () => {
    const { f, step, session, resident, events } = await open();
    expect(events).toEqual([{ event: 'gpu-keep-awake', state: 'ready', intervalMs: 50, quietMs: 3000 }]);
    expect(await during(f, 1000)).toBe(0);
    await step(0);
    expect(await during(f, 450)).toBe(9);
    expect(f.device.queue.writeBuffer.mock.calls.at(-1)[2].byteLength).toBe(4);
    expect(f.device.queue.submit).toHaveBeenLastCalledWith(['empty']);
    // A long step: nothing is sent until it has finished.
    const running = Promise.withResolvers();
    session.executeStage.mockImplementationOnce(async request => { await running.promise;
      return { identity: request.identity, partitionIndex: 1, step: 1, tokenPosition: 1 }; });
    const second = step(1); await vi.advanceTimersByTimeAsync(0);
    expect(await during(f, 1000)).toBe(0);
    running.resolve(); await second;
    expect(await during(f, 100)).toBe(2);
    await resident.close();
    expect(events.at(-1)).toEqual({ event: 'gpu-keep-awake', state: 'stopped', ticks: 11, waits: 2 });
  });

  it('sends nothing more until the GPU has finished the signal before', async () => {
    const { f, step } = await open(), stuck = Promise.withResolvers();
    await step(0); expect(await during(f, 100)).toBe(2);
    f.device.queue.onSubmittedWorkDone.mockImplementationOnce(() => stuck.promise);
    expect(await during(f, 1000)).toBe(1);
    // A step still takes its turn, and the wait after it holds back too.
    expect(await step(1)).toMatchObject({ step: 1 }); expect(await during(f, 500)).toBe(0);
    stuck.resolve(); await vi.advanceTimersByTimeAsync(0);
    expect(await during(f, 100)).toBe(2);
  });

  it('sends at the interval it is given', async () => {
    const { f, step, events } = await open({ intervalMs: 16 });
    expect(events[0]).toMatchObject({ state: 'ready', intervalMs: 16 });
    await step(0); expect(await during(f, 15)).toBe(0); expect(await during(f, 145)).toBe(10);
  });

  it('leaves results unchanged', async () => {
    const plain = await stage(null, gpu()), { step } = await open();
    expect(await step(0)).toEqual(await plain.step(0));
  });

  it.each(['close', 'last-token', 'failure', 'quiet', 'shutdown'])('stops on %s', async ending => {
    const { f, step, close, session, resident } = await open();
    await step(0); expect(await during(f, 100)).toBe(2);
    if (ending === 'close') await close();
    if (ending === 'last-token') {
      session.executeStage.mockImplementationOnce(async request => ({ identity: request.identity, partitionIndex: 1, step: 1, tokenPosition: 1, done: true }));
      await step(1);
    }
    if (ending === 'failure') {
      session.executeStage.mockRejectedValueOnce(new Error('compute failed'));
      await expect(step(1)).rejects.toThrow('compute failed');
      expect(session.closeAttempt).toHaveBeenCalledOnce();
    }
    if (ending === 'quiet') expect(await during(f, 10000)).toBe(57);
    if (ending === 'shutdown') await resident.close();
    expect(await during(f, 10000)).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stays stopped when an answer is cancelled while its last step still runs', async () => {
    const { f, step, close, session } = await open(), running = Promise.withResolvers();
    await step(0);
    session.executeStage.mockImplementationOnce(async request => { await running.promise;
      return { identity: request.identity, partitionIndex: 1, step: 1, tokenPosition: 1 }; });
    const last = step(1).catch(() => {}); await vi.advanceTimersByTimeAsync(0);
    await close(); running.resolve(); await last;
    expect(await during(f, 5000)).toBe(0);
  });

  it('continues for another open answer, and resumes when a quiet one steps again', async () => {
    const { f, step, close } = await open();
    await step(0, 'a'); await step(0, 'b'); await close('a');
    expect(await during(f, 100)).toBe(2);
    await vi.advanceTimersByTimeAsync(5000); expect(await during(f, 1000)).toBe(0);
    await step(1, 'b'); expect(await during(f, 100)).toBe(2);
  });

  it('pauses for a step of any stage in the process and keeps one buffer until the last stage closes', async () => {
    const { f, step, resident, keepAwake } = await open(), other = await stage(keepAwake, f, 2), running = Promise.withResolvers();
    expect(f.device.createBuffer).toHaveBeenCalledOnce();
    await step(0);
    other.session.executeStage.mockImplementationOnce(async request => { await running.promise;
      return { identity: request.identity, partitionIndex: 2, step: 0, tokenPosition: 0, done: true }; });
    const busy = other.step(0, 'c'); await vi.advanceTimersByTimeAsync(0);
    expect(await during(f, 500)).toBe(0);
    running.resolve(); await busy; expect(await during(f, 100)).toBe(2);
    await resident.close(); expect(f.buffer.destroy).not.toHaveBeenCalled();
    await other.resident.close(); expect(f.buffer.destroy).toHaveBeenCalledOnce();
    // The buffer is gone before the session closes, so the GPU host never retires a device that still holds it.
    expect(f.order).toEqual(['session', 'buffer', 'session']);
  });

  it.each(['write', 'finish', 'lost'])('turns itself off once after a %s failure and leaves the answer alone', async failure => {
    const { f, step, events } = await open();
    await step(0);
    if (failure === 'write') f.device.queue.writeBuffer.mockImplementation(() => { throw new Error('write refused'); });
    else if (failure === 'finish') f.device.queue.onSubmittedWorkDone.mockRejectedValue(new Error('queue failed'));
    else f.lost.resolve({ reason: 'unknown' });
    await vi.advanceTimersByTimeAsync(200);
    expect(await step(1)).toMatchObject({ step: 1 });
    expect(await during(f, 1000)).toBe(0);
    expect(events.filter(event => event.state === 'disabled')).toHaveLength(1);
    expect(f.buffer.destroy).toHaveBeenCalledOnce();
  });

  it.each(['no-device', 'invalid'])('does not stop a stage from loading when it cannot start (%s)', async failure => {
    const f = gpu(), events = [], keepAwake = createGpuKeepAwake({ onEvent: event => { events.push(event); throw new Error('observer'); } });
    if (failure === 'no-device') f.device = null; else f.device.popErrorScope.mockResolvedValue({ message: 'bad usage' });
    const { step } = await stage(keepAwake, f);
    expect(await step(0)).toMatchObject({ step: 0 });
    expect(vi.getTimerCount()).toBe(0);
    expect(events.map(event => event.state)).toEqual(['disabled']);
  });

  it.each([[['--gpu-keep-awake-ms', '16'], '--gpu-keep-awake-ms requires --gpu-keep-awake'],
    ...['9', '1001', '16.5', '0x10', '-16', ''].map(value => [['--gpu-keep-awake', '--gpu-keep-awake-ms=' + value], 'must be a whole number from 10 to 1000'])])('refuses %j', async (extra, reason) => {
    await expect(main({ argv: ['--contribute', '--gpu-module', 'webgpu', '--model', 'm', ...extra] })).rejects.toThrow(reason);
  });

  it('needs --contribute and partition mode', async () => {
    await expect(main({ argv: ['--connect-only', '--model', 'm', '--gpu-keep-awake'] })).rejects.toThrow('--gpu-keep-awake requires --contribute');
    await expect(main({ argv: ['--contribute', '--execution-mode', 'whole-model', '--model', 'm', '--model-directory', '/x', '--identity-file', '/x/i.json',
      '--gpu-module', 'webgpu', '--rtc-module', '@roamhq/wrtc', '--ws-module', 'ws', '--gpu-keep-awake'] })).rejects.toThrow('Whole-model execution cannot inherit');
  });
});
