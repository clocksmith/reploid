// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import chatModels from '../../shared/config/chat-models.json' with { type: 'json' };
import { selectPartitionPlan } from '../../shared/host/work-partition-plan.js';
import { askMesh, DEFAULT_ASK_EXECUTION } from '../../server/native-node-ask.js';
import { meshRoster, peersText } from '../../server/native-node-peers.js';
import { partitionPrivacyBinding } from '../../packages/reploid/src/chat/execution-policy.js';
import { incompletePlans, routeGap, stageGapText } from '../../server/native-node-stages.js';

const model = chatModels.find(row => row.partitionPlans?.three), three = model.partitionPlans.three.partitionPlanId;
const pooled = model.partitionPlans.pooled.partitionPlanId;
// A stage description as a contributor sends it: the plan is named only by a prepared stage.
const stage = (index, { planId = three, phase = 'ready', identity = model.identity, transportId = `c-${index}-${phase}`, digit = String(index + 1) } = {}) => ({
  transportId, participantId: 'peer:' + digit.repeat(24), observedAt: 1000, expiresAt: 9000, available: true, reason: 'observed',
  description: { schema: 'reploid.partition-capability/v2', participantId: 'peer:' + digit.repeat(24), offer: { id: model.id, identity }, index, phase,
    preparation: null, models: planId ? [{ id: model.id, identity, index, planId, availability: phase === 'ready' ? 'ready' : 'unavailable' }] : [],
    capacity: { active: 0, availableSlots: 1, closed: false } } });
const route = (planId, availability = 'ready') => ({ id: model.id, identity: model.identity, availability,
  partition: { planId, route: { stages: [0, 1, 2].map(index => ({ index, participantId: 'peer:' + String(index + 1).repeat(24) })) } } });
const gapText = (observed, routes = [], options) => incompletePlans(observed, routes, chatModels, options).map(gap => `${gap.plan}: ${stageGapText(gap)}`);

describe('the stages a split plan is waiting for', () => {
  it('names a stage no computer describes, and says nothing once every stage is ready', () => {
    expect(incompletePlans([stage(0), stage(1)], [], chatModels)).toEqual([
      { model: model.id, plan: 'three', planId: three, stages: 3, ready: [0, 1], loading: [], notServing: [], missing: [2] }]);
    expect(gapText([stage(0), stage(1)])).toEqual(['three: stage 2 is missing; stages 0 and 1 are ready']);
    expect(gapText([stage(1)])).toEqual(['three: stages 0 and 2 are missing; stage 1 is ready']);
    expect(gapText([stage(0), stage(1), stage(2)])).toEqual([]);
    expect(gapText([])).toEqual([]);
  });

  it('keeps loading and failed stages apart from missing ones, and a ready replica wins', () => {
    const loading = stage(2, { planId: null, phase: 'loading' }), failed = stage(1, { phase: 'failed' });
    expect(gapText([stage(0), stage(1), loading])).toEqual(['three: stage 2 is loading; stages 0 and 1 are ready']);
    expect(gapText([stage(0), failed])).toEqual(['three: stage 2 is missing; stage 1 is not serving; stage 0 is ready']);
    expect(gapText([stage(0), failed, stage(1), stage(2)])).toEqual([]);
    // An unprepared stage does not say which plan it is for, so alone it starts no report.
    expect(gapText([loading])).toEqual([]);
  });

  it('reads each plan by its own stage count, and says nothing about other plans, files or gone computers', () => {
    expect(gapText([stage(0), stage(1), stage(1, { planId: pooled, digit: '7' })])).toEqual([
      'pooled: stage 0 is missing; stage 1 is ready', 'three: stage 2 is missing; stages 0 and 1 are ready']);
    expect(gapText([stage(0), stage(1, { planId: pooled })], [], { planId: three })).toEqual(['three: stages 1 and 2 are missing; stage 0 is ready']);
    expect(gapText([stage(0, { planId: 'sha256:' + 'e'.repeat(64) })])).toEqual([]);
    expect(gapText([stage(0, { identity: 'sha256:' + 'e'.repeat(64) })])).toEqual([]);
    expect(gapText([{ ...stage(0), available: false }])).toEqual([]);
    expect(gapText([stage(7)])).toEqual([]);
  });

  it('takes a ready route as complete before every description has arrived', () => {
    expect(gapText([stage(0)], [route(three)])).toEqual([]);
    expect(gapText([stage(0)], [route(three, 'busy')])).toEqual([]);
    expect(gapText([stage(0)], [route(three, 'unavailable')])).toEqual(['three: stages 1 and 2 are missing; stage 0 is ready']);
    expect(gapText([stage(0)], [route(pooled)])).toEqual(['three: stages 1 and 2 are missing; stage 0 is ready']);
  });
});

describe('reploid peers and ask with a stage missing', () => {
  const observed = stages => ({ peers: [], stages, routes: [] });

  it('adds the plan to the summary of peers, and leaves a complete one unchanged', () => {
    const options = { now: 2000, model: model.id, shortNames: { [model.id]: '27b' }, executionClass: 'private-pool' };
    const lost = meshRoster(observed([stage(0), stage(1)]), options);
    expect(lost.summary.models).toEqual([{ model: model.id, short: '27b', computers: 2, ready: 0,
      incompletePlans: [{ plan: 'three', planId: three, stages: 3, ready: [0, 1], loading: [], notServing: [], missing: [2] }] }]);
    expect(peersText(lost).split('\n')[1]).toBe('27b, plan three with 3 stages: stage 2 is missing; stages 0 and 1 are ready.');
    const whole = meshRoster(observed([stage(0), stage(1), stage(2)]), options);
    expect(whole.summary.models).toEqual([{ model: model.id, short: '27b', computers: 3, ready: 0 }]);
    // With --plan a loading stage has no row, because it names no plan yet; the summary still counts it.
    const starting = meshRoster(observed([stage(0), stage(1), stage(2, { planId: null, phase: 'loading' })]), { ...options, planId: three });
    expect(peersText(starting).split('\n')[1]).toBe('27b, plan three with 3 stages: stage 2 is loading; stages 0 and 1 are ready.');
    // This command's own connection is not a computer that serves.
    expect(meshRoster(observed([stage(0)]), { ...options, self: { peerId: 'c-0-ready' } }).summary.models).toEqual([
      { model: model.id, short: '27b', computers: 0, ready: 0 }]);
  });

  it('says it in the refusal of ask for the asked plan only, and sends nothing', async () => {
    const generate = vi.fn(), asked = selectPartitionPlan([model], model.id, 'three')[0];
    const refusal = (stages, options = {}, selected = asked) => askMesh({ roomId: 'team', executionClass: 'private-pool', generate,
      getState: () => ({ models: [], capabilities: stages }) }, selected, 'hello', { signal: new AbortController().signal, discoveryMs: 10, ...options })
      .then(() => null, error => error.message);
    const plain = `No ready provider for ${model.name} in room team. Check who is ready with reploid peers, or run reploid doctor.`;
    expect(await refusal([stage(0), stage(1)])).toBe(
      `No ready provider for ${model.name} in room team. Stage 2 is missing; stages 0 and 1 are ready. Check who is ready with reploid peers, or run reploid doctor.`);
    expect(await refusal([stage(0), stage(1)], {}, model)).toBe(plain);
    expect(await refusal([])).toBe(plain);
    expect(await refusal([stage(0), stage(1)], { execution: { ...DEFAULT_ASK_EXECUTION, route: 'remote' } })).toBe(plain);
    expect(generate).not.toHaveBeenCalled();
  });
});

describe('a split answer that fails', () => {
  const text = 'A contributor has no available prepared capacity for this attempt', code = 'CAPACITY_UNAVAILABLE', chosen = route(three);
  const failure = (before, after) => {
    let capabilities = before;
    return askMesh({ roomId: 'team', executionClass: 'private-pool', getState: () => ({ models: [chosen], capabilities }),
      async generate() { capabilities = after; throw Object.assign(Error(text), { code }); } }, model, 'hello', { signal: new AbortController().signal, report: vi.fn() })
      .then(() => null, error => ({ message: error.message, code: error.code }));
  };
  const all = [stage(0), stage(1), stage(2)];
  const busy = all.map(seen => ({ ...seen, description: { ...seen.description, capacity: { active: 2, availableSlots: 0, closed: false } } }));

  it('names the stage whose computer has gone, and keeps the code and its text', async () => {
    expect(await failure(all, [stage(0), stage(1)])).toEqual({ code, message: `${text} Stage 2 is missing; stages 0 and 1 are ready.` });
    expect(await failure(all, [stage(0), stage(1), stage(2, { phase: 'stopping' })])).toEqual({ code, message: `${text} Stage 2 is not serving; stages 0 and 1 are ready.` });
  });

  it('adds nothing while every chosen computer still serves, however busy, or when none is seen', async () => {
    expect(await failure(all, all)).toEqual({ code, message: text });
    expect(await failure(all, busy)).toEqual({ code, message: text });
    expect(await failure(all, [])).toEqual({ code, message: text });
  });

  it('never calls a stage missing that this computer did not see ready before', async () => {
    // Connected to the first computer only: the other two may be healthy, whatever made the answer fail.
    expect(await failure([stage(0)], [stage(0)])).toEqual({ code, message: text });
    expect(routeGap([stage(0), stage(1)], chosen, [stage(0), stage(1)])).toBeNull();
    expect(routeGap([stage(0), stage(1)], chosen, [stage(0), stage(1), stage(2, { phase: 'loading' })])).toBeNull();
    expect(routeGap([stage(0)], chosen, [stage(0), stage(1)])).toEqual({ ready: [0], loading: [], notServing: [], missing: [1] });
    expect(routeGap([stage(0), stage(1)], chosen)).toBeNull();
  });

  it.each([['at the approval', 0], ['at the first text', 1]])('still names a stage whose computer it only came to see %s', async (_when, at) => {
    let capabilities = [stage(0)];
    const ids = chosen.partition.route.stages.map(row => row.participantId);
    const participant = { roomId: 'team', executionClass: 'private-pool', getState: () => ({ models: [chosen], capabilities }),
      async generate(request, controls) {
        if (at === 0) capabilities = all;
        const privacyBinding = await partitionPrivacyBinding(request, ids, chosen.partition.route);
        expect(await controls.requestApproval({ ...chosen.partition, modelId: model.id, modelIdentity: model.identity, threadId: request.threadId,
          attemptId: request.attemptId, input: { messages: request.messages, recipients: ids }, privacyBinding })).toBe(true);
        capabilities = at === 1 ? all : [stage(0), stage(1)];
        controls.onDelta({ threadId: request.threadId, attemptId: request.attemptId, sequence: 0, text: 'Hel' });
        await new Promise(resolve => { setTimeout(resolve, 20); });
        capabilities = [stage(0), stage(1)];
        throw Object.assign(Error(text), { code });
      } };
    await expect(askMesh(participant, model, 'hello', { signal: new AbortController().signal, report: vi.fn() }))
      .rejects.toThrow(`${text} Stage 2 is missing; stages 0 and 1 are ready.`);
  });

  it('looks at the chosen computers only', () => {
    // Another computer with the same stage did not take part, and a route without stages says nothing.
    expect(stageGapText(routeGap([stage(0), stage(1), stage(2, { digit: '9' })], chosen, all))).toBe('stage 2 is missing; stages 0 and 1 are ready');
    expect(routeGap(all, { id: model.id }, all)).toBeNull();
    expect(routeGap(undefined, chosen, all)).toBeNull();
  });
});
