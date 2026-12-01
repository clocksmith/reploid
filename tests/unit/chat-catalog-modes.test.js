import { availablePartitionRoute } from '../../apps/poolday/host/partition-release.js';
import { it, expect } from 'vitest';
import { projectChatCatalog } from '../../apps/poolday/host/chat-view.js';
import { choiceStatus, availabilityLabel } from '../../apps/poolday/ui/components/model-select.js';
import { describeModelChoice } from '../../apps/poolday/ui/pool-home/model-adapters.js';
const model = { id: 'large', name: 'Large model', identity: 'sha256:model', adapters: [],
  executionModes: ['whole-model', 'partition'], partitionPlanId: 'sha256:plan' };
const route = { ...model, selectionId: 'large/partition/sha256:plan', partition: { planId: model.partitionPlanId,
  participantA: 'first', participantB: 'last' }, availability: 'ready' };
const approval = { modelId: route.id, modelIdentity: route.identity, adapterIdentities: [], partition: route.partition,
  evidence: 'test-fixture://qualified-route' };
it('does not report a computer as full when it reported no slot count', () => {
  const peer = availableSlots => ({ peerId: 'p', model: model.id, modelIdentity: model.identity, identityProtocol: 1, admissionProtocol: 2,
    readiness: 'ready', hasInference: true, availableSlots });
  const project = slots => projectChatCatalog({ models: [model], peers: [peer(slots)] })[0];
  expect(project(null)).toMatchObject({ availability: 'busy', capacityUnknown: true, reachableProviderIds: [] });
  for (const [slots, status] of [[null, 'Capacity not reported'], [0, 'Busy · waits for capacity'], [1, 'Ready']]) {
    const catalog = project(slots);
    const row = { ...catalog, networkAvailability: catalog.availability };
    expect(choiceStatus(row, 'shared', false)).toBe(status);
    expect(availabilityLabel(row)).toBe(slots === 0 ? 'Busy' : status);
    expect(describeModelChoice({ models: [] })({ ...row, adapters: [{ id: 'adapter' }] }).status).toBe(status);
  }
  expect(project(0).availability).toBe('busy');
  expect(project(0).capacityUnknown).toBeUndefined();
  expect(project(1).availability).toBe('ready');
  expect(project(1).capacityUnknown).toBeUndefined();
});
it('shows an explicitly approved available route without claiming whole-model readiness', () => {
  const catalog = projectChatCatalog({ models: [model], peers: [], releasedPartitionModels: [route].filter(model => availablePartitionRoute(model, [approval])) });
  expect(catalog).toHaveLength(2); expect(catalog[0].availability).toBe('unavailable');
  expect(catalog[1]).toEqual(route);
});
it('withdraws distributed choices when approved capacity is lost', () => {
  const catalog = projectChatCatalog({ models: [model], peers: [], releasedPartitionModels: [{ ...route, availability: 'unavailable' }].filter(model => availablePartitionRoute(model, [approval])) });
  expect(catalog).toHaveLength(1);
});
it('offers an adapter only under the base artifact it declares, whatever its name says', () => {
  const identity = letter => 'sha256:' + letter.repeat(64);
  const base = { id: 'base', name: 'Base model', identity: identity('a'), adapters: [], availableAdapters: [
    { id: 'declared', name: 'Base model specialist', identity: identity('b'), baseModelIdentity: identity('a') },
    { id: 'other-base', name: 'Base model specialist too', identity: identity('c'), baseModelIdentity: identity('d') },
    { id: 'unidentified', name: 'Base model helper', identity: 'unknown', baseModelIdentity: identity('a') }] };
  const peers = [{ peerId: 'peer', model: 'base', modelIdentity: identity('a'), readiness: 'ready', hasInference: true, availableSlots: 1,
    identityProtocol: 1, admissionProtocol: 2, adapterIdentities: [identity('b'), identity('c')] }];
  const catalog = projectChatCatalog({ models: [base], peers, partitionModels: [] });
  expect(catalog.map(row => row.selectionId || row.id)).toEqual(['base', 'base/declared']);
  expect(catalog[1]).toMatchObject({ availability: 'ready', providerIds: ['peer'], adapters: [{ id: 'declared' }] });
});

it('only recommends free capacity advertised on the currently reachable connection', () => {
  const peer = { peerId: 'p', attemptId: 'current', model: model.id, modelIdentity: model.identity,
    hasInference: true, readiness: 'ready', availableSlots: 1, identityProtocol: 1, admissionProtocol: 2 };
  const link = { id: 'p', attemptId: 'current', phase: 'connected', channelState: 'open', transport: 'webrtc' };
  const project = (connections, advert = peer) => projectChatCatalog({ models: [model], peers: [advert], connections })[0];
  expect(project([link]).reachableProviderIds).toEqual(['p']);
  expect(project([]).availability).toBe('unavailable');
  expect(project([{ ...link, attemptId: 'replacement' }]).availability).toBe('unavailable');
  expect(project([{ ...link, iceState: 'disconnected' }]).reachableProviderIds).toEqual([]);
  expect(project([link], { ...peer, availableSlots: 0 })).toMatchObject({ availability: 'busy', reachableProviderIds: [] });
  const relay = { ...link, transport: 'signaling-relay', channelState: null };
  expect(project([relay]).availability).toBe('unavailable');
  expect(project([link], { ...peer, admissionProtocol: 1 }).availability).toBe('unavailable');
});
