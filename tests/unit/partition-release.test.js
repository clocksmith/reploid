import { afterEach, expect, it, vi } from 'vitest';
import { qualifiedPartitionRoute, availablePartitionRoute, currentPartitionRoute, releasedPartitionCatalog, renewedPartitionRoute } from '../../shared/host/partition-release.js';
import { samePartitionSplit } from '../../packages/reploid/src/execution/index.js';
import catalog from '../../shared/config/chat-models.json' with { type: 'json' };
import { createExecutionPolicy } from '../../packages/reploid/src/chat/execution-policy.js';
import { createChatExecution } from '../../shared/host/chat-execution.js';
import { projectChatCatalog } from '../../apps/poolday/host/chat-view.js';
import { projectModelRoutes } from '../../apps/poolday/ui/pool-home/model-providers.js';
import { orderedChatModel } from '../fixtures/ordered-chat-model.js';

const approvals = vi.hoisted(() => []);
vi.mock('../../shared/config/partition-releases.json', () => ({ default: { approvals } }));
afterEach(() => { approvals.length = 0; });

const privacy = createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'open', ids: [] } });
const route = { id: 'fixture', identity: 'sha256:model', provider: 'doppler', availability: 'ready',
  partition: { planId: 'sha256:plan', participantA: 'a', participantB: 'b' }, adapters: [] };
const approval = { modelId: route.id, modelIdentity: route.identity, partition: route.partition,
  adapterIdentities: [], evidence: 'test-fixture://route-qualification' };

it('requires host approval, never advertised qualification or readiness alone', () => {
  expect(availablePartitionRoute({ ...route, qualified: true, evidence: approval.evidence })).toBe(false);
  expect(qualifiedPartitionRoute(route, [{ ...approval, evidence: '' }])).toBe(false);
  expect(availablePartitionRoute(route, [approval])).toBe(true);
});
it.each([
  { identity: 'sha256:other' }, { adapters: [{ identity: 'sha256:adapter', baseModelIdentity: route.identity }] },
  { partition: { ...route.partition, participantB: 'c' } },
  { partition: { ...route.partition, planId: 'sha256:other-plan' } },
  { partition: { ...route.partition, participantB: 'a' } },
  { partition: { planId: 'sha256:plan' } }
])('rejects an approval reused for changed or incomplete bindings: %j', change => {
  expect(qualifiedPartitionRoute({ ...route, ...change }, [approval])).toBe(false);
});
it('rechecks availability and the exact route, without silently substituting a stage', () => {
  expect(currentPartitionRoute(route, [route], [approval])).toBe(true);
  expect(currentPartitionRoute({ ...route, availability: 'unavailable' }, [route], [approval])).toBe(true);
  expect(currentPartitionRoute(route, [{ ...route, availability: 'unavailable' }], [approval])).toBe(false);
  expect(currentPartitionRoute(route, [{ ...route, partition: { ...route.partition, participantB: 'new' } }], [approval])).toBe(false);
});
it('keeps whole-model replicas visible without advertising an unapproved split', () => {
  const { partition, ...base } = route;
  const peers = ['a', 'b'].map(peerId => ({ peerId, model: base.id, modelIdentity: base.identity, readiness: 'ready', hasInference: true,
    availableSlots: 1, identityProtocol: 1, admissionProtocol: 2 }));
  const models = projectChatCatalog({ models: [base], peers, partitionModels: [route] });
  expect(models).toHaveLength(1);
  expect(models[0]).toMatchObject({ availability: 'ready', providerIds: ['a', 'b'] });
  expect(projectModelRoutes({ models, network: { consumer: { peers } } }, base).map(row => row.type)).toEqual(['Whole model']);
});
it('rejects a restored unqualified selection before calling the partition executor', async () => {
  const generate = vi.fn();
  const execution = createChatExecution({ service: {}, models: [route], getModels: () => [route], profile: {}, scheduler: {}, partitions: { generate } });
  await expect(execution.execute({ model: route, privacy, permissions: { executionLocation: 'network' } }, {})).rejects.toThrow('not qualified');
  expect(generate).not.toHaveBeenCalled();
  await execution.close();
});

it('allows an approved route but rechecks after asynchronous accounting admission', async () => {
  approvals.push(approval);
  let current = route;
  const generate = vi.fn(async () => 'answer');
  let drop = false;
  const earning = { async run(request, controls, dispatch) {
    await Promise.resolve();
    if (drop) current = { ...route, availability: 'unavailable' };
    return dispatch(request, controls);
  } };
  const execution = createChatExecution({ service: {}, models: [route], getModels: () => [current], profile: {}, scheduler: {}, partitions: { generate }, earning });
  const request = { model: route, privacy, permissions: { executionLocation: 'network' } };
  expect(await execution.execute(request, {})).toBe('answer');
  drop = true;
  await expect(execution.execute(request, {})).rejects.toThrow('unavailable');
  expect(generate).toHaveBeenCalledTimes(1);
  await execution.close();
});
it('rejects a partition smuggled into ordinary model discovery', () => {
  expect(projectChatCatalog({ models: [route], peers: [], partitionModels: [] })).toEqual([]);
});

it('uses a named catalog plan on the page only when an approval pins that plan for the same model', () => {
  const base = catalog.find(model => model.partitionPlans?.pooled), pooled = base.partitionPlans.pooled.partitionPlanId;
  const planOf = models => models.find(model => model.id === base.id).partitionPlanId;
  expect(planOf(releasedPartitionCatalog(catalog, []))).toBe(base.partitionPlanId);
  expect(releasedPartitionCatalog(catalog, [])).toEqual(catalog);
  const approval = { modelId: base.id, modelIdentity: base.identity, adapterIdentities: [], evidence: 'reports/x.json',
    partition: { schema: 'reploid.partition-selection/v2', planId: pooled, coordinatorId: 'peer:a', route: {} } };
  const released = releasedPartitionCatalog(catalog, [approval]), row = released.find(model => model.id === base.id);
  expect(row.partitionPlanId).toBe(pooled);
  expect(row.partitionRequest.splitLayers).toEqual([32]);
  expect(row.partitionRuntime.maxGpuBufferBytes).toEqual([12 * 2 ** 30, 12 * 2 ** 30]);
  expect(released.filter(model => model.id !== base.id)).toEqual(catalog.filter(model => model.id !== base.id));
  // Another model's approval, another identity, or the default plan's digest leaves the default in place.
  for (const other of [{ ...approval, modelId: 'other' }, { ...approval, modelIdentity: 'sha256:' + '0'.repeat(64) },
    { ...approval, partition: { ...approval.partition, planId: base.partitionPlanId } }]) {
    expect(planOf(releasedPartitionCatalog(catalog, [other]))).toBe(base.partitionPlanId);
  }
});

it('approves an ordered route by plan and stage participants, whatever allocation ids its processes made', () => {
  const ordered = (tag, ids = ['peer:a', 'peer:b'], planId = 'sha256:plan') =>
    orderedChatModel({ id: 'fixture', identity: 'sha256:model', tag, ids, planId });
  const approval = { modelId: 'fixture', modelIdentity: 'sha256:model', adapterIdentities: [], evidence: 'reports/x.json',
    partition: { planId: 'sha256:plan', stages: ['peer:a', 'peer:b'] } };
  expect(qualifiedPartitionRoute(ordered('first'), [approval])).toBe(true);
  expect(qualifiedPartitionRoute(ordered('after-restart'), [approval])).toBe(true);
  expect(qualifiedPartitionRoute(ordered('x', ['peer:b', 'peer:a']), [approval])).toBe(false);
  expect(qualifiedPartitionRoute(ordered('x', ['peer:a', 'peer:c']), [approval])).toBe(false);
  expect(qualifiedPartitionRoute(ordered('x', ['peer:a', 'peer:b', 'peer:c']), [approval])).toBe(false);
  expect(qualifiedPartitionRoute(ordered('x', ['peer:a', 'peer:b'], 'sha256:other'), [approval])).toBe(false);
  expect(qualifiedPartitionRoute({ ...ordered('x'), identity: 'sha256:else' }, [approval])).toBe(false);
  expect(qualifiedPartitionRoute(ordered('x'), [{ ...approval, partition: { ...approval.partition, extra: 1 } }])).toBe(false);
  const moved = ordered('x'); moved.partition.coordinatorId = 'peer:b';
  expect(qualifiedPartitionRoute(moved, [approval])).toBe(false);
  // A saved selection is still held to the exact current route: a restart is a different route, never a silent substitute.
  expect(currentPartitionRoute(ordered('first'), [ordered('after-restart')], [approval])).toBe(false);
  expect(currentPartitionRoute(ordered('first'), [ordered('first')], [approval])).toBe(true);
});

const privateRoom = { privateRoom: true };
it('requires explicit private scope to use a live unreleased ordered route', () => {
  const model = orderedChatModel();
  for (const options of [undefined, {}, { privateRoom: false }, { privateRoom: 'true' }]) {
    expect(availablePartitionRoute({ ...model, privateRoom: true }, undefined, options)).toBe(false);
    expect(currentPartitionRoute(model, [model], undefined, options)).toBe(false);
  }
  expect(availablePartitionRoute(route, [approval], privateRoom)).toBe(false);
  expect(availablePartitionRoute(model, [], privateRoom)).toBe(true);
  expect(currentPartitionRoute(model, [{ ...model, networkAvailability: 'busy' }], [], privateRoom)).toBe(true);
  const adapter = { identity: 'sha256:' + 'c'.repeat(64), baseModelIdentity: model.identity };
  for (const current of [orderedChatModel({ tag: 'restarted' }), orderedChatModel({ ids: ['a', 'b', 'c'] }),
    { ...model, adapters: [adapter] }, { ...model, networkAvailability: 'unavailable' }]) {
    expect(currentPartitionRoute(model, [current], [], privateRoom)).toBe(false);
  }
});

it('finds the current offer of a saved split only when its own route is gone, and only in a room that may use it', () => {
  const saved = orderedChatModel(), restarted = orderedChatModel({ tag: 'restarted' }), moved = orderedChatModel({ ids: ['peer:' + '1'.repeat(24), 'b', 'c'] });
  const renewed = (...models) => renewedPartitionRoute(saved, models, [], privateRoom);
  expect(renewed(restarted)).toBe(restarted);
  expect(renewed(moved)).toBe(moved);
  expect(renewed({ ...restarted, networkAvailability: 'busy' }, moved)).toBe(moved);
  expect(renewed({ ...restarted, networkAvailability: 'busy' })).toMatchObject({ partition: restarted.partition });
  for (const models of [[], [saved, restarted], [{ ...restarted, networkAvailability: 'unavailable' }], [orderedChatModel({ planId: 'sha256:' + 'd'.repeat(64) })],
    [orderedChatModel({ ids: ['a', 'b'] })]]) expect(renewed(...models)).toBeNull();
  expect(renewedPartitionRoute(saved, [restarted], [])).toBeNull();
  expect(renewedPartitionRoute({ ...saved, partition: undefined }, [restarted], [], privateRoom)).toBeNull();
  // In a public room the reviewed computers may come back with new allocation ids, and no other computer may take a stage.
  const reviewed = [{ modelId: saved.id, modelIdentity: saved.identity, adapterIdentities: [], evidence: approval.evidence,
    partition: { planId: saved.partition.planId, stages: saved.partition.route.stages.map(stage => stage.participantId) } }];
  expect(renewedPartitionRoute(saved, [moved, restarted], reviewed)).toBe(restarted);
  expect(renewedPartitionRoute(saved, [moved], reviewed)).toBeNull();
});

it('takes two splits for the same only when each is whole in itself', () => {
  const same = change => samePartitionSplit(...['run', 'restarted'].map(tag => { const model = orderedChatModel({ tag }); change(model); return model; }));
  expect(same(() => {})).toBe(true);
  for (const change of [model => { model.partition.schema = 'reploid.partition-selection/v1'; }, model => { model.partition.planId = 'sha256:' + 'd'.repeat(64); },
    model => { model.id = 'other'; }, model => { model.identity = 'sha256:' + 'e'.repeat(64); }, model => { model.partition.coordinatorId = 'b'; },
    model => { model.adapters = [{}]; }, model => { delete model.partition.route; }]) expect(same(change)).toBe(false);
});

it.each([
  ['missing identity', model => { model.identity = ''; }],
  ['wrong model', model => { model.partition.route.modelId = 'another'; }],
  ['invalid adapter', model => { model.adapters = [{}]; }],
  ['old selection', model => { model.partition.schema = 'reploid.partition-selection/v1'; }],
  ['unknown route', model => { model.partition.route.schema = 'invalid'; }],
  ['empty plan', model => { model.partition.planId = model.partition.route.planId = ''; }],
  ['changed plan', model => { model.partition.route.planId = 'changed'; }],
  ['wrong coordinator', model => { model.partition.coordinatorId = 'other'; }],
  ['single stage', model => { model.partition.route.stages.length = 1; }],
  ['missing stage', model => { delete model.partition.route.stages[1]; }],
  ['out of order', model => { model.partition.route.stages.reverse(); }],
  ['duplicate index', model => { model.partition.route.stages[2].index = 1; }],
  ['empty participant', model => { model.partition.route.stages[1].participantId = ''; }],
  ['duplicate participant', model => { model.partition.route.stages[2].participantId = model.partition.coordinatorId; }]
])('refuses a private split with %s', (_, change) => {
  const model = orderedChatModel();
  change(model);
  expect(availablePartitionRoute(model, [], privateRoom)).toBe(false);
});

it('refuses a stale private selection when the room changes during accounting or before restoring a plan', async () => {
  const model = orderedChatModel(), generate = vi.fn(async () => 'answer');
  let discoveryScope = 'private', leave = false;
  const swarm = { getState: () => ({ discoveryScope }) };
  const earning = { async run(request, controls, dispatch) {
    await Promise.resolve();
    if (leave) discoveryScope = 'public';
    return dispatch(request, controls);
  } };
  const execution = createChatExecution({ service: {}, models: [model], getModels: () => [model], profile: {},
    scheduler: {}, swarm, partitions: { generate }, earning });
  const request = { model, privacy, permissions: { executionLocation: 'network' } };
  expect(await execution.execute(request, {})).toBe('answer');
  leave = true;
  await expect(execution.execute(request, {})).rejects.toThrow('unavailable');
  await expect(execution.resolveRoute(request, { model: { ...model, adapterIdentities: [] }, policy: privacy }))
    .rejects.toMatchObject({ code: 'EXECUTION_ROUTE_UNAVAILABLE' });
  expect(generate).toHaveBeenCalledOnce();
  await execution.close();
});
