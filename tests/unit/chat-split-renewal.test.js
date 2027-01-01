// @vitest-environment happy-dom
// A conversation on a split continues after one of its stages restarted or another computer took it over. The chat
// session, workspace, permissions and route checks are the shipped ones; the computers and their answers are made up.
import { afterEach, expect, it, vi } from 'vitest';
import { createChatSession } from '../../apps/poolday/host/chat-session.js';
import { remotePermissionWording } from '../../apps/poolday/ui/pool-home/remote-permission.js';
import { createChatWorkspace } from '../../packages/reploid/src/chat/workspace.js';
import { createExecutionPolicy, partitionPrivacyBinding } from '../../packages/reploid/src/chat/execution-policy.js';
import { orderedPartitionDisclosure } from '../../packages/reploid/src/contracts/partition-disclosure.js';
import { createFixedSearchProvider, createLexicalSupportChecker } from '../../packages/reploid/src/retrieval/index.js';
import { createChatTestService } from '../fixtures/chat-service.js';
import { orderedChatModel } from '../fixtures/ordered-chat-model.js';
import { memoryStorage } from '../helpers/memory-storage.js';

const privacy = createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'open', ids: [] } });
const peer = c => 'peer:' + c.repeat(24), ME = peer('9'), HERE = [peer('1'), peer('2')], MOVED = [peer('1'), peer('3')];
const split = (tag, ids = HERE) => ({ ...orderedChatModel({ tag, ids }), name: 'Split', selectionId: 'model/partition/plan' });
const before = split('run'), { partition: _partition, selectionId: _selectionId, ...whole } = before, cleanups = [];
afterEach(async () => { for (const close of cleanups.splice(0).reverse()) await close(); });

/** Computers that answer on the route they offer now. `reached` records who read which question. */
function room(offered = before) {
  const reached = [], state = { offered, fail: false };
  return { reached, state,
    async generate(request, controls) {
      const { partition } = state.offered, { route } = partition, ids = { threadId: request.threadId, attemptId: request.attemptId };
      const readers = route.stages.map(stage => stage.participantId), privacyBinding = await partitionPrivacyBinding(request, readers, route);
      const disclosure = orderedPartitionDisclosure({ schema: 'reploid.partition-attempt/v2', ...ids, route, requesterId: ME, placementGeneration: 0 }, privacyBinding);
      if (await controls.requestApproval({ ...ids, ...partition, id: crypto.randomUUID(), operation: 'generate-partition', peerId: readers[0], recipientIdentity: readers[0],
        modelId: request.model.id, modelIdentity: request.model.identity, adapterIdentities: [], disclosure, privacyBinding, expiresAt: Date.now() + 60000,
        input: { messages: request.messages, recipients: [...new Set([...disclosure.tokenRecipients, ...disclosure.outputRecipients])] } }) !== true) throw Error('Disclosure declined');
      reached.push([readers, request.messages.at(-1).content]);
      if (state.fail) {
        controls.onState({ ...ids, status: 'executing', execution: { placement: 'ordered-layer-partition', identity: { schema: 'reploid.partition-attempt/v2', ...ids, route, requesterId: ME, placementGeneration: 0 } } });
        controls.onDelta({ ...ids, sequence: 0, text: 'Half an ' });
        throw Error('Contributor disconnected');
      }
      return { ...ids, modelId: request.model.id, modelIdentity: request.model.identity, adapterIdentities: [], content: 'Answer' };
    } };
}
function page(computers, storage = memoryStorage()) {
  const session = createChatSession({ storage, service: createChatTestService(), models: [whole], zeroRequesterWeights: true, requesterIdentity: () => ME,
    swarm: { getNetworkId: () => 'room', getState: () => ({ discoveryScope: 'private' }) },
    partitions: { getModels: () => computers.state.offered ? [computers.state.offered] : [], subscribe: () => () => {}, generate: computers.generate } });
  cleanups.push(() => session.close());
  const thread = id => session.getState().threads.find(row => row.id === id);
  return { session, storage, thread, open: () => session.createThread({ model: computers.state.offered, executionLocation: 'network', privacy }),
    /** Resolves with the attempt that waits for the person; `allow` is their Allow once. */
    async asked(id) {
      const attempt = await vi.waitFor(() => { const last = thread(id).attempts.at(-1); expect(last.status).toBe('approval'); return last; });
      return { attempt, allow: () => session.approveRemoteOnce(id, attempt.id, attempt.approval.id, remotePermissionWording(attempt.approval.permissionNeed)) };
    } };
}

it.each([['the same computers after a restart', split('restarted'), HERE], ['another computer', split('run', MOVED), MOVED]])(
  'Send and Retry of an old conversation continue on %s, once the person allows it', async (_name, now, readers) => {
    const computers = room(), { session, thread, open, asked } = page(computers), id = open();
    expect((await session.send(id, 'first')).status).toBe('completed');
    computers.state.fail = true;
    const lost = await session.send(id, 'second');
    expect(lost.status).toBe('failed');
    expect(computers.reached).toEqual([[HERE, 'first'], [HERE, 'second']]);

    Object.assign(computers.state, { offered: now, fail: false });
    const saved = structuredClone(thread(id).attempts), retry = session.retry(id, lost.id);
    const first = await asked(id);
    expect(computers.reached).toHaveLength(2);
    expect(first.attempt.approval.input.recipients).toEqual(expect.arrayContaining(readers));
    await first.allow();
    expect(await retry).toMatchObject({ status: 'completed', request: { model: { partition: now.partition } } });
    expect(computers.reached[2]).toEqual([readers, 'second']);
    // What was asked before keeps the computers it was asked on.
    expect(thread(id).attempts.slice(0, 2)).toEqual(saved);
    expect(thread(id).model).toEqual({ ...saved[0].request.model, partition: now.partition });

    // Another restart, met by a new question instead of a Retry.
    computers.state.offered = split('later', readers);
    const send = session.send(id, 'third'), second = await asked(id);
    expect(computers.reached).toHaveLength(3);
    const need = second.attempt.approval.permissionNeed;
    await session.grantRemotePermission(need, { wording: remotePermissionWording(need) });
    expect(await send).toMatchObject({ status: 'completed' });
    expect(computers.reached[3]).toEqual([readers, 'third']);
    // A lasting permission for the new route carries the next question, until a stage changes again.
    expect((await session.send(id, 'fourth')).status).toBe('completed');
    computers.state.offered = split('last', readers);
    const fifth = session.send(id, 'fifth');
    await (await asked(id)).allow();
    expect((await fifth).status).toBe('completed');
    expect(computers.reached).toHaveLength(6);
  });

it('compares documents on the split as it is offered now', async () => {
  const computers = room(), { session, thread, open, asked } = page(computers), id = open();
  expect((await session.send(id, 'first')).status).toBe('completed');
  computers.state.offered = split('restarted');
  const comparison = session.compareDocuments(id, 'Which is cheaper?', [{ name: 'a.txt', text: 'A costs 10.' }, { name: 'b.txt', text: 'B costs 20.' }]);
  // One approval is for one answer, so the checking pass asks too.
  for (const pass of [2, 3]) {
    await vi.waitFor(() => expect(thread(id).attempts).toHaveLength(pass));
    await (await asked(id)).allow();
  }
  expect((await comparison).error).toBeFalsy();
  expect(thread(id).attempts.slice(1).map(row => [row.status, row.request.model.partition])).toEqual(Array(2).fill(['completed', computers.state.offered.partition]));
});

it('asks nobody again while the saved route is still offered, and sends nothing when no such split is', async () => {
  const computers = room(), { session, thread, open } = page(computers), id = open();
  expect((await session.send(id, 'first')).status).toBe('completed');
  expect((await session.send(id, 'second')).status).toBe('completed');
  for (const offered of [null, { ...split('restarted'), availability: 'unavailable' },
    { ...orderedChatModel({ tag: 'other', ids: HERE, planId: 'sha256:' + 'd'.repeat(64) }), name: 'Split', selectionId: 'model/partition/other' }]) {
    computers.state.offered = offered;
    expect(await session.send(id, 'lost')).toMatchObject({ status: 'failed', error: expect.stringContaining('unavailable') });
  }
  expect(computers.reached.map(row => row[1])).toEqual(['first', 'second']);
  expect(thread(id).model.partition).toEqual(before.partition);
});

it('continues a conversation that was saved before the restart', async () => {
  const computers = room(), old = page(computers), id = old.open();
  expect((await old.session.send(id, 'first')).status).toBe('completed');
  await old.session.close();
  computers.state.offered = split('restarted');
  const { session, thread, asked } = page(computers, old.storage), send = session.send(id, 'second');
  await (await asked(id)).allow();
  expect((await send).status).toBe('completed');
  expect(thread(id).model.partition).toEqual(computers.state.offered.partition);
  expect(JSON.parse(old.storage.getItem('reploid.chat-workspace:v1')).threads[0].model.partition).toEqual(computers.state.offered.partition);
});

const changed = change => { const model = split('restarted'); change(model); return model; };
it.each([
  ['model', changed(model => { model.id = model.partition.route.modelId = 'other'; })],
  ['identity', changed(model => { model.identity = model.partition.route.modelIdentity = 'sha256:' + 'e'.repeat(64); })],
  ['adapter', changed(model => { model.adapters = [{ identity: 'sha256:' + 'f'.repeat(64), baseModelIdentity: model.identity }]; })],
  ['plan', changed(model => { model.partition.planId = model.partition.route.planId = 'sha256:' + 'd'.repeat(64); })],
  ['stage count', split('restarted', [...HERE, peer('3')])],
  ['layout', changed(model => { model.partition.route.activation.hiddenSize = 16; })],
  ['coordinator', changed(model => { model.partition.coordinatorId = HERE[1]; })],
  ['selection field', changed(model => { model.partition.added = true; })],
  ['whole model', changed(model => { delete model.partition; })]
])('refuses a route of another split (%s) and changes nothing', async (_name, partitionRoute) => {
  const computers = room(), app = createChatWorkspace({ meshId: 'room', participantId: ME, store: { load: () => null, save() {} }, execute: computers.generate });
  cleanups.push(() => app.close());
  const id = app.createThread({ model: before, privacy, permissions: { sharingScope: 'mesh' } }), thread = () => app.getState().threads[0];
  const asked = async accepted => { await vi.waitFor(() => expect(thread().attempts.at(-1).status).toBe('approval')); const last = thread().attempts.at(-1); app.approve(id, last.id, last.approval.id, accepted); };
  const declined = app.send(id, 'first');
  // A running answer keeps its route, whatever is offered meanwhile.
  expect(() => app.send(id, 'second', { partitionRoute: split('restarted') })).toThrow('idle');
  expect(() => app.retry(id, thread().attempts[0].id, { partitionRoute: split('restarted') })).toThrow('retried');
  await asked(false);
  const { id: attemptId } = await declined, saved = thread();
  expect(() => app.send(id, 'second', { partitionRoute })).toThrow('another split');
  expect(() => app.retry(id, attemptId, { partitionRoute })).toThrow('another split');
  expect(thread()).toEqual(saved);
  expect(computers.reached).toEqual([]);
  // A refusal after the route was taken leaves nothing behind either.
  for (const start of [options => app.send(id, 'second', options), options => app.retry(id, attemptId, options)]) {
    expect(() => start({ partitionRoute: split('restarted'), authorizeDisclosure: 'yes' })).toThrow('Invalid disclosure');
    expect(thread()).toEqual(saved);
  }
  // The same split on the same computers after a restart is accepted here, so each refusal above is about its own change.
  computers.state.offered = split('restarted');
  const retry = app.retry(id, attemptId, { partitionRoute: computers.state.offered });
  await asked(true);
  expect((await retry).status).toBe('completed');
});

it('asks again although a reusable approval of the conversation named the same computers', async () => {
  const computers = room(), app = createChatWorkspace({ meshId: 'room', participantId: ME, store: { load: () => null, save() {} }, execute: computers.generate });
  cleanups.push(() => app.close());
  const id = app.createThread({ model: before, privacy, permissions: { sharingScope: 'mesh' } }), last = () => app.getState().threads[0].attempts.at(-1);
  const first = app.send(id, 'first');
  await vi.waitFor(() => expect(last().status).toBe('approval'));
  app.approve(id, last().id, last().approval.id, true, { remember: true });
  expect((await first).status).toBe('completed');
  expect((await app.send(id, 'second')).status).toBe('completed');
  computers.state.offered = split('run', HERE);
  const renewed = app.send(id, 'third', { partitionRoute: computers.state.offered });
  await vi.waitFor(() => expect(last().status).toBe('approval'));
  expect(computers.reached).toHaveLength(2);
  app.approve(id, last().id, last().approval.id, false);
  expect((await renewed).status).toBe('cancelled');
  // The conversation keeps its own record of the route, whatever the room's list becomes.
  const kept = structuredClone(app.getState().threads[0].model.partition);
  computers.state.offered.partition.route.stages[0].residentId = 'later';
  expect(app.getState().threads[0].model.partition).toEqual(kept);
});

it('searches again after a stage moved, since the saved search was shown to other computers', async () => {
  const fixed = createFixedSearchProvider({ documents: [{ id: 'fixed:eiffel', url: 'https://fixed.example/eiffel', title: 'Eiffel Tower', text: 'The Eiffel Tower was completed in 1889.' }], now: () => 1 }), searched = [];
  const search = (query, ...rest) => { searched.push(query); return fixed.search(query, ...rest); };
  const computers = room(), app = createChatWorkspace({ meshId: 'room', participantId: ME, store: { load: () => null, save() {} }, execute: computers.generate,
    retrieval: { routes: { fixed: { provider: { ...fixed, search }, extractor: fixed, supportChecker: createLexicalSupportChecker() } } } });
  cleanups.push(() => app.close());
  const id = app.createThread({ model: before, privacy, permissions: { sharingScope: 'mesh' } }), last = () => app.getState().threads[0].attempts.at(-1);
  const allowed = async answer => { await vi.waitFor(() => expect(last().status).toBe('approval')); app.approve(id, last().id, last().approval.id, true); return answer; };
  computers.state.fail = true;
  const lost = await allowed(app.send(id, 'When was the Eiffel Tower completed?', { retrieval: { route: 'fixed' } }));
  expect(lost).toMatchObject({ status: 'failed', retrieval: { outcome: 'retrieved' } });
  Object.assign(computers.state, { offered: split('run', MOVED), fail: false });
  expect((await allowed(app.retry(id, lost.id, { partitionRoute: computers.state.offered }))).error).toBeFalsy();
  expect(searched).toHaveLength(2);
  expect(computers.reached.map(row => row[0])).toEqual([HERE, MOVED]);
});
