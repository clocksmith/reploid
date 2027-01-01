// @vitest-environment happy-dom
// Critical user journey NET-02 (docs/critical-user-journeys.json): the picked model has no computer that serves it
// whole, while a split of the same model is ready. The page says so and offers it; only the person changes to it.
import { afterEach, expect, it, vi } from 'vitest';
import { createChatSession, CANONICAL_CHAT_MODELS } from '../../apps/poolday/host/chat-session.js';
import { LOCAL_DOPPLER_MODELS } from '../../shared/config/doppler-local-models.js';
import { createExecutionPolicy } from '../../packages/reploid/src/chat/execution-policy.js';
import { createChatTestService } from '../fixtures/chat-service.js';
import { openConversation } from '../fixtures/conversation-view.js';
import { orderedChatModel } from '../fixtures/ordered-chat-model.js';

const open = createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'open', ids: [] } });
const [whole, other] = CANONICAL_CHAT_MODELS, digest = c => 'sha256:' + c.repeat(64);
const split = ({ planId = digest('a'), ids, status = 'ready', model = whole } = {}) => {
  const { partition } = orderedChatModel({ id: model.id, identity: model.identity, planId, ids });
  return { ...model, selectionId: `${model.id}/partition/${planId}`, partition, availability: status, networkAvailability: status };
};
const unserved = { ...whole, availability: 'unavailable', networkAvailability: 'unavailable' };
const served = model => ({ ...model, availability: 'ready', networkAvailability: 'ready', providerIds: ['peer'], reachableProviderIds: ['peer'] });
const cleanups = [];
afterEach(async () => { for (const close of cleanups.splice(0).reverse()) await close(); localStorage.clear(); });

function page({ viewState, discoveryScope = 'private' } = {}) {
  const session = createChatSession({ storage: null, service: createChatTestService(), models: [whole] }), listeners = new Set();
  cleanups.push(() => session.close());
  let state = { ...session.getState(), localDownloadIssue: null, discoveryPhase: 'observed', peerDiscoveryTimedOut: true,
    network: { discoveryScope, consumer: { connectionState: 'connected', peers: [] } } };
  const api = { ...session, getState: () => state, subscribe(callback) { listeners.add(callback); callback(state); return () => listeners.delete(callback); }, send: vi.fn() };
  const view = openConversation(api, { viewState: { privacy: open, chosenModel: whole, ...viewState } });
  cleanups.push(() => view.dispose());
  const composer = () => view.composer();
  return { api, view, composer, c: view.controller, offer: () => composer().nextAction === 'review-shared' ? [composer().status.text, composer().nextLabels.reviewShared] : null,
    publish(models, update = {}) { state = { ...state, models, ...update }; listeners.forEach(callback => callback(state)); } };
}

it('offers the one ready split, and chooses it only when the person does, without sending the draft', async () => {
  const p = page();
  p.publish([unserved, split()]);
  expect(p.offer()).toEqual([`${whole.name} is ready split across 3 computers.`, 'Use split model']);
  expect(p.composer()).toMatchObject({ chip: { selectionId: whole.id }, send: { disabled: true } });
  p.c.setDraft('Explain this');
  p.c.reviewSharedModel();
  await vi.waitFor(() => expect(p.composer().chip.selectionId).toBe(split().selectionId));
  expect(p.view.sheet().open).toBe(false);
  expect(p.composer()).toMatchObject({ draft: 'Explain this', nextAction: null });
  expect(p.api.send).not.toHaveBeenCalled();
});

it('opens the model picker when several splits are ready, and changes nothing by itself', () => {
  const p = page();
  p.publish([unserved, split(), split({ planId: digest('b'), ids: ['a', 'b'] })]);
  expect(p.offer()).toEqual([`${whole.name} is ready split across computers.`, 'More models']);
  p.c.reviewSharedModel();
  expect(p.view.sheet()).toMatchObject({ open: true, selectedKey: whole.id });
  expect(p.composer().chip.selectionId).toBe(whole.id);
  // Two offers of one plan are one choice.
  p.c.closeSheet();
  p.publish([unserved, split(), split({ ids: ['d', 'e', 'f'] })]);
  expect(p.offer()[1]).toBe('Use split model');
});

it('reviews it first in a conversation, since another model starts a new one', () => {
  const p = page();
  const thread = { id: 't', model: whole, grants: [], privacy: open, permissions: { sharingScope: 'mesh', executionLocation: 'network' },
    messages: [{ id: 'm1', role: 'user', content: 'Explain this' }, { id: 'm2', role: 'assistant', attemptId: 'a1', content: 'Half an answer' }],
    attempts: [{ id: 'a1', status: 'failed', error: 'Contributor disconnected' }] };
  p.publish([unserved, split()], { threads: [thread], selectedId: 't', activeThread: thread });
  // The failed answer carries the reason and the button, and the composer repeats neither.
  expect(p.view.snapshot().messages.at(-1).recovery).toMatchObject({ note: `${whole.name} is ready split across 3 computers.`,
    action: { kind: 'review-shared', label: 'Use split model' } });
  expect(p.composer()).toMatchObject({ nextAction: null, status: { text: '' } });
  p.c.reviewSharedModel();
  expect(p.view.sheet()).toMatchObject({ open: true, selectedKey: split().selectionId, threadNote: true, outcome: { action: 'commit', disabled: false } });
  expect(p.composer().chip.selectionId).toBe(whole.id);
});

it('prefers a split of the picked model to another model, and is not held back by a further stage that loads', () => {
  const p = page(), loading = { transportId: 't', participantId: 'z', available: true, description: { index: 1, phase: 'loading', offer: { id: whole.id, identity: whole.identity }, models: [] } };
  p.publish([unserved, served(other)]);
  expect(p.offer()[1]).toBe(`See ${other.name} options`);
  p.publish([unserved, served(other), split()], { network: { discoveryScope: 'private', partitionPeers: [loading], consumer: { connectionState: 'connected', peers: [] } } });
  expect(p.offer()).toEqual([`${whole.name} is ready split across 3 computers.`, 'Use split model']);
  // Why this browser cannot download the model is of no use beside a way to go on.
  p.publish([unserved, split()], { localDownloadIssue: 'Downloads need more storage.' });
  expect(p.offer()[0]).toBe(`${whole.name} is ready split across 3 computers.`);
});

// From the last stage getting ready to the first route it takes a few seconds: the page must not say that nobody is there.
const row = CANONICAL_CHAT_MODELS.find(model => model.identity === LOCAL_DOPPLER_MODELS.find(item => item.partitionPlans?.pooled).identity);
const { partitionPlanId: planId } = LOCAL_DOPPLER_MODELS.find(model => model.id === row.id), ids = ['a', 'b'];
const steps = () => {
  const stage = (index, phase) => ({ transportId: 't' + index, participantId: ids[index], available: true,
    description: { index, phase, offer: { id: row.id, identity: row.identity }, models: phase === 'ready' ? [{ id: row.id, identity: row.identity, index, planId, availability: 'ready' }] : [] } });
  const none = { ...row, availability: 'unavailable', networkAvailability: 'unavailable' };
  const room = partitionPeers => ({ network: { discoveryScope: 'private', models: LOCAL_DOPPLER_MODELS, partitionPeers, consumer: { connectionState: 'connected', peers: [] } } });
  return [[[none], room([stage(0, 'ready')])], [[none], room([stage(0, 'ready'), stage(1, 'loading')])], [[none], room([stage(0, 'ready'), stage(1, 'ready')])],
    [[none, split({ model: row, planId, ids })], room([stage(0, 'ready'), stage(1, 'ready')])]];
};
const connecting = 'All 2 stages are ready. Waiting for them to connect…';

it('says that the stages wait for each other until the route is listed, then offers the split', () => {
  const p = page({ viewState: { chosenModel: row } });
  const said = steps().map(([models, update]) => { p.publish(models, update); return [p.composer().status.text, p.composer().nextAction]; });
  expect(said).toEqual([[`No computer found for stage 2 of 2 of ${row.name}.`, null], ['Stage 2 of 2 is preparing…', null], [connecting, null],
    [`${row.name} is ready split across 2 computers.`, 'review-shared']]);
});

it('says so on a lost answer of the split too, when a later stage comes back last', () => {
  const model = split({ model: row, planId, ids }), p = page({ viewState: { chosenModel: model } });
  const thread = { id: 't', model, grants: [], privacy: open, permissions: { sharingScope: 'mesh', executionLocation: 'network' },
    messages: [{ id: 'm1', role: 'user', content: 'Explain this' }, { id: 'm2', role: 'assistant', attemptId: 'a1', content: 'Half an answer' }],
    attempts: [{ id: 'a1', status: 'failed', error: 'Contributor disconnected' }] };
  const notes = steps().slice(0, 3).map(([models, update]) => {
    p.publish(models, { ...update, threads: [thread], selectedId: 't', activeThread: thread });
    return p.view.snapshot().messages.at(-1).recovery.note;
  });
  expect(notes).toEqual([`No computer found for stage 2 of 2 of ${row.name}.`, 'Stage 2 of 2 is preparing…', connecting]);
});

const offers = (rows, options) => { const p = page(options); p.publish(rows); return p.offer(); };
it.each([
  ['a computer serves the model whole', [served(whole), split()]],
  ['a computer serves it whole but is busy', [{ ...served(whole), networkAvailability: 'busy' }, split()]],
  ['the split is busy', [unserved, split({ status: 'busy' })]],
  ['the split is unavailable', [unserved, split({ status: 'unavailable' })]],
  ['the split is of another model', [unserved, split({ model: other })]],
  ['the split is of other files of the model', [unserved, split({ model: { ...whole, identity: digest('e') } })]],
  ['the split carries an adapter', [unserved, { ...split(), adapters: [{ id: 'x', identity: digest('f'), baseModelIdentity: whole.identity }] }]],
  ['the room is public and no split is released', [unserved, split()], { discoveryScope: 'public' }],
  ['another split was picked', [unserved, split(), split({ planId: digest('b'), status: 'unavailable' })], { viewState: { chosenModel: split({ planId: digest('b') }) } }],
  ['nobody picked a model', [unserved, split()], { viewState: { chosenModel: null, privacy: undefined } }],
  ['the answer stays on this computer', [unserved, split()], { viewState: { executionLocation: 'local' } }],
  ['only a named computer may read', [unserved, split()], { viewState: { privacy: createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'named', ids: ['peer:' + 'a'.repeat(24)] } }) } }]
])('offers no split when %s', (_name, rows, options) => {
  expect(offers(rows, options)).toBeNull();
});
