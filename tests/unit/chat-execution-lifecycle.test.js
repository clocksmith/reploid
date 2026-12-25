import { afterEach, expect, it, vi } from 'vitest';

const { createScheduler } = vi.hoisted(() => ({ createScheduler: vi.fn() }));
vi.mock('../../packages/reploid/src/chat/index.js', async importOriginal => ({
  ...await importOriginal(),
  createChatScheduler: createScheduler,
  remoteDisclosureKind: () => null
}));
import { createChatExecution } from '../../shared/host/chat-execution.js';

import { createExecutionPolicy } from '../../packages/reploid/src/chat/execution-policy.js';
import { createChatScheduler } from '../../packages/reploid/src/chat/scheduler.js';
import { captureFailedRun, FAILURE_CASE_SCHEMA, serializeFailureForExport } from '../../apps/poolday/pool/failure-capture.js';

const LOCAL_POLICY = createExecutionPolicy();
const options = () => ({ service: {}, models: [], getModels: () => [], profile: {} });
afterEach(() => { createScheduler.mockReset(); });

it('retries an owned scheduler after failed close and shares in-flight closure', async () => {
  const close = vi.fn().mockRejectedValueOnce(new Error('Cleanup failed')).mockResolvedValue(undefined);
  createScheduler.mockReturnValue({ close });
  const execution = createChatExecution(options());
  const first = execution.close();
  expect(execution.close()).toBe(first);
  await expect(first).rejects.toThrow('Cleanup failed');
  await execution.close();
  await execution.close();
  expect(close).toHaveBeenCalledTimes(2);
});

it('refuses a per-request output limit on a route that would drop it, before anything is sent', async () => {
  const model = { id: 'model', identity: 'sha256:' + 'a'.repeat(64), provider: 'doppler', adapters: [] };
  const answer = { model: model.id, modelIdentity: model.identity, provider: 'doppler', adapterIdentities: [], content: 'x' };
  const swarm = { generate: vi.fn(async () => answer) }, fleet = { execute: vi.fn() };
  createScheduler.mockReturnValue({ close: vi.fn() });
  const execution = createChatExecution({ ...options(), swarm, fleet, getModels: () => [model] });
  const privacy = createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'open', ids: [] } });
  const controls = { signal: new AbortController().signal, requestApproval: vi.fn(), onState: vi.fn(), onDelta: vi.fn() };
  const request = { threadId: 't', attemptId: 'a', messages: [{ role: 'user', content: 'x' }], privacy, maxOutputTokens: 5,
    permissions: { executionLocation: 'network', sharingScope: 'network' } };
  for (const route of [{ ...model, partition: { planId: 'plan' } }, { ...model, fleet: { poolIdentity: 'pool' } }]) {
    await expect(execution.execute({ ...request, model: route }, controls)).rejects.toThrow('cannot apply an output limit');
  }
  expect(swarm.generate).not.toHaveBeenCalled();
  expect(fleet.execute).not.toHaveBeenCalled();
  expect(controls.requestApproval).not.toHaveBeenCalled();
  // A whole-model peer applies the limit, so it is sent with the request.
  await execution.execute({ ...request, model }, controls).catch(() => {});
  expect(swarm.generate.mock.calls[0][1].settings).toMatchObject({ maxOutputTokens: 5 });
});

it('never closes a borrowed scheduler', async () => {
  const close = vi.fn();
  const execution = createChatExecution({ ...options(), scheduler: { close } });
  await execution.close();
  await execution.close();
  expect(createScheduler).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
});

it.each([['stop', 'source selection'], ['close', 'source selection'], ['stop', 'runtime loading']])(
  'cancels cold local preparation on %s during %s and waits for cleanup', async (action, phase) => {
  const model = { id: 'model', identity: 'sha256:' + 'a'.repeat(64), provider: 'doppler', adapters: [] };
  const entered = Promise.withResolvers(), source = Promise.withResolvers(), release = Promise.withResolvers();
  const controller = new AbortController();
  const waitForAbort = signal => {
    entered.resolve(signal);
    if (signal) signal.addEventListener('abort', () => source.reject(signal.reason), { once: true });
    return source.promise;
  };
  const service = { open: ({ options: { signal } }) => waitForAbort(signal), close: vi.fn(() => release.promise) };
  createScheduler.mockImplementation(createChatScheduler);
  const execution = createChatExecution({ ...options(), service, models: [model], getModels: () => [model],
    resolveLocalSource: (_model, { signal }) => phase === 'runtime loading' ? model.id : waitForAbort(signal) });
  const answer = execution.execute({ participantId: 'local', threadId: 'thread', attemptId: 'attempt', model,
    messages: [{ role: 'user', content: 'Hello' }], permissions: { executionLocation: 'local', sharingScope: 'local' }, privacy: LOCAL_POLICY },
  { signal: controller.signal, onState() {}, onDelta() {} });
  const deadline = action === 'stop' ? 'Response stopped' : 'Scheduler closed';
  const settled = vi.fn();
  answer.then(settled, settled);
  try {
    const signal = await Promise.race([entered.promise, answer]);
    if (action === 'stop') controller.abort(new Error(deadline));
    else void execution.close();
    await vi.waitFor(() => expect(signal?.aborted).toBe(true));
    await vi.waitFor(() => expect(service.close).toHaveBeenCalledOnce());
    expect(settled).not.toHaveBeenCalled();
    release.resolve();
    await expect(answer).rejects.toThrow(deadline);
  } finally {
    source.reject(new Error('End preparation fixture'));
    release.resolve();
    await Promise.allSettled([answer, execution.close()]);
  }
});

// Exercise the local scheduler boundary; no numerical inference is simulated here.
function localFixture({ policy, profile = {} } = {}) {
  const model = { id: 'test-model', identity: 'sha256:' + 'a'.repeat(64), provider: 'doppler', adapters: [] };
  const schedule = vi.fn(async request => ({ model: model.id, modelIdentity: model.identity,
    adapterIdentities: [], content: String(request.maxOutputTokens) }));
  const execution = createChatExecution({ ...options(), policy, profile, models: [model],
    getModels: () => [model], scheduler: { schedule } });
  const run = maxOutputTokens => execution.execute({ threadId: 'thread', attemptId: 'attempt', model,
    messages: [{ role: 'user', content: 'Hello' }], permissions: { executionLocation: 'local' }, privacy: LOCAL_POLICY,
    ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }) },
  { signal: new AbortController().signal, onState() {}, onDelta() {} });
  return { schedule, run };
}

it('uses the owned fallback and ceiling without confusing the profile default with admission', async () => {
  const policy = { defaultOutputTokens: 16, maxOutputTokens: 32 };
  const f = localFixture({ policy });
  policy.defaultOutputTokens = 500;
  policy.maxOutputTokens = 500;
  await f.run();
  await f.run(64);
  expect(f.schedule.mock.calls.map(([request]) => request.maxOutputTokens)).toEqual([16, 32]);
  const withProfile = localFixture({ policy: { defaultOutputTokens: 16, maxOutputTokens: 32 },
    profile: { generation: { maxTokens: 20 } } });
  await withProfile.run();
  await withProfile.run(30);
  expect(withProfile.schedule.mock.calls.map(([request]) => request.maxOutputTokens)).toEqual([16, 30]);
});

it('uses the shared default and maximum for local chat', async () => {
  const f = localFixture();
  await f.run();
  await f.run(8192);
  expect(f.schedule.mock.calls.map(([request]) => request.maxOutputTokens)).toEqual([2048, 4096]);
});

it.each([0, -1, 1.5, NaN, Infinity, '32'])('rejects invalid local token count %s before scheduling', async count => {
  const f = localFixture();
  await expect(f.run(count)).rejects.toThrow('Invalid chat output token count');
  expect(f.schedule).not.toHaveBeenCalled();
});

it.each([null, {}, { defaultOutputTokens: 0, maxOutputTokens: 32 },
  { defaultOutputTokens: 32, maxOutputTokens: 16 }, { defaultOutputTokens: 16, maxOutputTokens: 32, extra: true }])(
  'rejects an invalid token policy before constructing a scheduler', policy => {
    expect(() => createChatExecution({ ...options(), policy })).toThrow('Invalid chat execution token policy');
    expect(createScheduler).not.toHaveBeenCalled();
  });

it('does not cap the device owner\'s own local chat with the contributor token budget', async () => {
  createScheduler.mockImplementation(createChatScheduler);
  const model = { id: 'test-model', identity: 'sha256:' + 'b'.repeat(64), provider: 'doppler', adapters: [] };
  const service = { open: async () => ({}), close: async () => {} };
  createChatExecution({ ...options(), service, models: [model], getModels: () => [model] });
  const [{ policy }] = createScheduler.mock.calls.at(-1);
  expect(policy.participantTokenBudget).toBe(Number.MAX_SAFE_INTEGER);
  expect(policy.maxRequestsPerParticipant).toBe(policy.maxConcurrentAttempts);
  // 20 default 2048-token answers, more than one contributor window (32768) allows.
  const scheduler = createChatScheduler({ policy, observe() {},
    open: async () => ({ reset() {}, setAdapters() {}, close() {}, run: async () => 'ok' }) });
  for (let i = 0; i < 20; i++) {
    await scheduler.schedule({ participantId: 'local', threadId: 't', attemptId: `a${i}`, model, maxOutputTokens: 2048, messages: [] },
      { signal: new AbortController().signal });
  }
  await scheduler.close();
});

it('captures failed executions locally without approving export and preserves the original error', async () => {
  const model = { id: 'qwen-4-35b-a3b-text-q4k-ehf16-af32', identity: 'sha256:' + 'c'.repeat(64), provider: 'doppler', adapters: [] };
  const captured = [];
  createScheduler.mockReturnValue({
    schedule: vi.fn().mockRejectedValue(new Error('peer connection dropped mid-decode')),
    close: vi.fn(),
  });
  const execution = createChatExecution({
    ...options(),
    models: [model],
    getModels: () => [model],
    captureFailure: captureFailedRun,
    onFailureCapture: (fc) => { captured.push(fc); },
  });
  const request = {
    participantId: 'local',
    threadId: 'thread-fail-1',
    attemptId: 'attempt-fail-1',
    model,
    messages: [{ role: 'user', content: 'Resume deploy without duplicating release' }],
    permissions: { executionLocation: 'local', sharingScope: 'local' },
    privacy: LOCAL_POLICY,
  };
  await expect(execution.execute(request, { signal: new AbortController().signal, onState() {}, onDelta() {} }))
    .rejects.toThrow('peer connection dropped mid-decode');
  expect(captured).toHaveLength(1);
  expect(execution.getCapturedFailures()).toHaveLength(1);
  expect(captured[0].schema).toBe(FAILURE_CASE_SCHEMA);
  expect(captured[0].runId).toBe('attempt-fail-1');
  expect(captured[0].modelIdentity.modelId).toBe(model.id);
  expect(captured[0].failureCause).toBe('peer connection dropped mid-decode');
  expect(captured[0].exportPolicy.localOnly).toBe(true);
  expect(captured[0].exportPolicy.approved).toBe(false);
  await expect(serializeFailureForExport(captured[0])).rejects.toThrow('Export blocked');
});
