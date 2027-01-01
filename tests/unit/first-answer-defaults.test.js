// Critical user journey FIRST-02 (docs/critical-user-journeys.json, "The public-page bar"): type and send, nothing else. These are
// the decisions behind it in the conversation controller (apps/poolday/host/decisions/conversation-controller.js):
// which computer and model a visitor who chose nothing gets, that the composer names the model the request is
// created with, that the automatic choice follows availability, and that a model the person picked is never
// replaced for them.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createChatSession, CANONICAL_CHAT_MODELS } from '../../apps/poolday/host/chat-session.js';
import { createChatTestService } from '../fixtures/chat-service.js';
import { openConversation } from '../fixtures/conversation-view.js';
import { ANSWER_CHOICE_STORAGE_KEY } from '../../apps/poolday/ui/pool-home/answer-choice.js';
import { selectAvailableChatModel } from '../../apps/poolday/host/chat-view.js';
import profile from '../../shared/config/work-profile.json' with { type: 'json' };
import { LOCAL_DOPPLER_MODELS } from '../../shared/config/doppler-local-models.js';
import { memoryStorage } from '../helpers/memory-storage.js';
import { computerName, participantLabel } from '../../apps/poolday/ui/pool-home/computer-labels.js';
import { createExecutionPolicy } from '../../packages/reploid/src/chat/index.js';

const cleanups = [];
afterEach(async () => { vi.useRealTimers(); for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
const observed = { discoveryPhase: 'observed', peerDiscoveryTimedOut: true, network: { consumer: { connectionState: 'connected', peers: [] } } };
const key = model => model.selectionId || model.id;
const served = model => ({ ...model, availability: 'ready', networkAvailability: 'ready', providerIds: ['peer'], reachableProviderIds: ['peer'] });
const [SMALL, MEDIUM] = CANONICAL_CHAT_MODELS;

/** The host's real chat session with discovery and capacity published by the test. `defaultModels` is derived by the
 * session's own selection (chat-view.js selectAvailableChatModel over the profile's preference order), so the
 * controller reads what the page reads. */
function fixture({ storage = null, session: reuse = null, draft = null } = {}) {
  const session = reuse ?? createChatSession({ storage: null, service: createChatTestService(), models: [SMALL, MEDIUM] });
  if (!reuse) cleanups.push(() => session.close());
  const derive = state => {
    const defaultModels = Object.fromEntries(['auto', 'local', 'network'].map(location =>
      [location, selectAvailableChatModel(state.models, profile.chatModelPreference, location, profile.featuredChatModelFamilies)]));
    const preferred = profile.chatModelPreference.map(id => state.models.find(model => model.id === id)).find(Boolean);
    return { ...state, defaultModels, defaultModel: defaultModels.auto || preferred || state.models[0] || null };
  };
  let state = derive({ ...session.getState(), localDownloadIssue: null, peerDiscoveryTimedOut: false, discoveryPhase: 'searching',
    network: { connecting: true, consumer: { connectionState: 'connecting', peers: [] } } });
  const listeners = new Set(), created = [], sent = [];
  const api = { ...session, getState: () => state,
    subscribe: callback => { listeners.add(callback); callback(state); return () => listeners.delete(callback); },
    getModelDownload: vi.fn(async id => ({ id, sizeBytes: 123000000 })), downloadLocalModel: vi.fn(async () => {}), connect: vi.fn(async () => {}),
    // What Send asks the session for. The session is not asked to run anything: no provider exists here. The new
    // thread is selected as the session selects it.
    createThread(options) {
      created.push(options);
      const thread = { id: 'thread-' + created.length, model: options.model, privacy: options.privacy, messages: [], attempts: [], grants: [],
        permissions: { sharingScope: options.sharingScope, executionLocation: options.executionLocation } };
      publish({ threads: [...(state.threads || []), thread], selectedId: thread.id, activeThread: thread });
      return thread.id;
    },
    select: async id => publish({ selectedId: id, activeThread: (state.threads || []).find(thread => thread.id === id) ?? null }),
    send(threadId, content, attachments, options) { sent.push({ threadId, content, ...(options ? { options } : {}) }); const done = Promise.resolve({ status: 'completed' }); done.admitted = Promise.resolve(); return done; },
    // A draft left in the composer by an earlier visit, as the session keeps it.
    getDraft: id => id == null && draft ? { text: draft, files: [] } : undefined, saveDraft: async () => {} };
  function publish(update) { state = derive({ ...state, ...update }); listeners.forEach(callback => callback(state)); }
  const view = openConversation(api, { storage, viewState: {} });
  cleanups.push(() => view.dispose());
  return { api, view, c: view.controller, created, sent, session, publish, state: () => state };
}
const chip = f => f.view.composer().chip;

describe('Chat from the public network', () => {
  it('prepares the exact ready model, keeping the draft until Send', async () => {
    const storage = memoryStorage(), f = fixture({ storage });
    f.publish({ ...observed, models: [served(SMALL), served(MEDIUM)] });
    f.c.setDraft('Still editing');
    f.c.chatWithModel(key(MEDIUM));
    await vi.waitFor(() => expect(chip(f).selectionId).toBe(key(MEDIUM)));
    expect(f.view.composer().draft).toBe('Still editing');
    expect(f.view.sheet().open).toBe(false);
    expect(f.sent).toEqual([]);
    expect(f.created).toEqual([]);
    expect(JSON.parse(storage.values.get(ANSWER_CHOICE_STORAGE_KEY))).toMatchObject({ selectionId: key(MEDIUM), route: 'contributors', picked: true });
    f.c.send();
    await vi.waitFor(() => expect(f.sent).toHaveLength(1));
    expect(f.created[0]).toMatchObject({ model: { identity: MEDIUM.identity }, executionLocation: 'network' });
  });

  it('rejects a provider that lost its route before the click', () => {
    const f = fixture();
    f.publish({ ...observed, models: [served(SMALL), { ...served(MEDIUM), reachableProviderIds: [] }] });
    f.c.setDraft('Not ready to send');
    f.c.chatWithModel(key(MEDIUM));
    expect(f.view.composer().error).toContain('no longer available');
    expect(chip(f).selectionId).toBe(key(SMALL));
    expect(f.view.composer().draft).toBe('Not ready to send');
    expect(f.sent).toEqual([]);
  });

  it('keeps a device-only draft local until an explicit change of computer', () => {
    const local = { selectionId: key(SMALL), identity: SMALL.identity, route: 'device', picked: true };
    const storage = memoryStorage({ [ANSWER_CHOICE_STORAGE_KEY]: JSON.stringify(local) });
    const f = fixture({ storage });
    f.publish({ ...observed, models: [{ ...SMALL, localReady: true, localCached: true }, served(MEDIUM)] });
    f.c.setDraft('Personal draft');
    f.c.chatWithModel(key(MEDIUM));
    expect(f.view.checkedComputer()).toBe('local');
    expect(f.view.composer().disclosure).toBe('Nothing leaves this computer.');
    expect(f.view.composer().draft).toBe('Personal draft');
    expect(JSON.parse(storage.values.get(ANSWER_CHOICE_STORAGE_KEY))).toEqual(local);
    expect(f.api.downloadLocalModel).not.toHaveBeenCalled();
    expect(f.sent).toEqual([]);
  });

  it('keeps the recipient restriction and existing thread when a shared model is chosen', () => {
    const f = fixture();
    const privacy = createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'named', ids: ['paired-computer'] } });
    const thread = { id: 'personal', model: SMALL, privacy, permissions: { sharingScope: 'mesh', executionLocation: 'network' },
      grants: [], messages: [], attempts: [] };
    f.publish({ ...observed, models: [served(SMALL), served(MEDIUM)], threads: [thread], activeThread: thread, selectedId: thread.id });
    f.c.setDraft('Only for my desktop');
    f.c.chatWithModel(key(MEDIUM));
    expect(f.view.composer().error).toContain('restricted to your chosen computers');
    expect(f.view.sheet().open).toBe(false);
    expect(f.state().activeThread).toMatchObject({ id: thread.id, privacy, model: { identity: SMALL.identity } });
    expect(f.view.composer().draft).toBe('Only for my desktop');
    expect(f.sent).toEqual([]);
    expect(f.created).toEqual([]);
  });
});

it('counts ready models independently of adapters, duplicate placements, pending computers and offline picks', () => {
  const f = fixture();
  const count = () => f.view.composer().readyModelCount;
  expect(count()).toBeNull();
  const busy = { ...served(MEDIUM), networkAvailability: 'busy', availability: 'busy' };
  const variant = { ...served(SMALL), selectionId: 'adapter', adapters: [{ id: 'variant' }] };
  const otherRoute = { ...served(SMALL), selectionId: 'split', partition: { planId: 'test' } };
  f.publish({ ...observed, models: [served(SMALL), variant, otherRoute, busy] });
  expect(count()).toBe(1);
  f.publish({ models: [served(SMALL), served(MEDIUM)] });
  expect(count()).toBe(2);
  f.publish({ models: [SMALL, busy] });
  expect(count()).toBeNull();
  f.publish({ models: [SMALL, MEDIUM] });
  expect(count()).toBe(0);
});

it('sends a first visitor\'s question to the model the composer names, with no sheet and no stored pick', async () => {
  const storage = memoryStorage(), f = fixture({ storage });
  f.publish({ ...observed, models: [SMALL, served(MEDIUM)] });
  // Before Send: the computer, the model and who can read it are stated, and nothing asks the visitor to choose.
  expect([chip(f).source, chip(f).name, chip(f).availability]).toEqual(['Contributors', MEDIUM.name, 'ready']);
  expect(f.view.composer().disclosure).toBe('The answering computer can read your prompt.');
  // Before any answer, no computer is named: placement chooses it.
  expect(chip(f).computer).toBe('');
  expect(f.view.composer().privacy.caption).toBe('Shared computer');
  expect(f.view.composer().status.text).not.toMatch(/credit|cost/i);
  expect(f.view.composer().nextAction).toBeNull();
  f.view.send('First question');
  expect(f.view.sheet().open).toBe(false);
  await vi.waitFor(() => expect(f.sent).toHaveLength(1));
  expect(f.created).toHaveLength(1);
  expect(key(f.created[0].model)).toBe(chip(f).selectionId);
  expect(f.created[0].model.identity).toBe(MEDIUM.identity);
  expect(f.created[0]).toMatchObject({ executionLocation: 'network', sharingScope: 'mesh',
    privacy: { placement: 'network-allowed', recipients: { kind: 'open' }, computation: 'plaintext' } });
  // The page's own choice is not recorded as the visitor's.
  expect(storage.values.has(ANSWER_CHOICE_STORAGE_KEY)).toBe(false);
});

it('holds a Send pressed while computers are being found and sends it to the model that turns up', async () => {
  const f = fixture();
  f.c.setDraft('Typed before discovery settled');
  // No model is named while none is known, and nothing is pinned to the draft.
  expect([chip(f).source, chip(f).name]).toEqual(['', 'Finding computers…']);
  expect(f.view.composer().send.disabled).toBe(false);
  f.c.send();
  expect(f.view.sheet().open).toBe(false);
  expect(f.view.composer().status.text).toBe('Finding computers…');
  expect(f.view.composer().nextAction).toBe('cancel-queued');
  expect(f.created).toHaveLength(0);
  f.publish({ ...observed, models: [served(SMALL), MEDIUM] });
  await vi.waitFor(() => expect(f.sent).toHaveLength(1));
  expect(key(f.created[0].model)).toBe(key(SMALL));
  expect(f.sent[0].content).toBe('Typed before discovery settled');
});

it('keeps a first visitor on contributors when nobody can answer, says nothing was sent, and never sends the held question elsewhere', async () => {
  // The held Send outlives the discovery wait: it ends when its intent expires, 30 s after the press.
  vi.useFakeTimers({ now: 1_000_000 });
  const f = fixture();
  f.view.send('Typed before discovery settled');
  f.publish(observed);
  await vi.advanceTimersByTimeAsync(0);
  expect(f.view.composer().nextAction).toBe('cancel-queued');
  expect(chip(f).source).toBe('Contributors');
  await vi.advanceTimersByTimeAsync(30_000);
  vi.useRealTimers();
  expect(f.created).toHaveLength(0);
  // The route stays the one the composer named; it does not turn into this computer.
  expect(chip(f).source).toBe('Contributors');
  expect(f.view.composer().status.text).toBe('No computer answered in 30 seconds. Nothing was sent.');
  expect(f.view.composer().route).toMatchObject({ destination: 'contributors', status: 'unavailable', send: 'none' });
  expect(f.view.composer().draft).toBe('Typed before discovery settled');
  // A second press sends nothing and opens nothing.
  expect(f.view.composer().send.disabled).toBe(true);
  f.c.send();
  expect(f.view.sheet().open).toBe(false);
  expect(f.created).toHaveLength(0);
  // Editing the kept text clears the notice.
  f.c.setDraft('Typed before discovery settled, again');
  expect(f.view.composer().status.text).toBe('');
});

it('keeps a held public Send separate from local preparation and offers the preserved draft on the ready device', async () => {
  vi.useFakeTimers({ now: 1_000_000 });
  const f = fixture(), question = 'Is it ready?';
  f.view.send(question);
  f.publish({ ...observed, acquisition: { phase: 'downloading', automatic: true, modelId: SMALL.id } });
  expect(f.view.composer().status.text).toContain('Waiting for a network computer');
  expect(f.view.composer().nextAction).toBe('cancel-queued');
  f.publish({ models: [{ ...SMALL, availability: 'cached', networkAvailability: 'unavailable', localCached: true }, MEDIUM],
    acquisition: { phase: 'complete', automatic: true, modelId: SMALL.id } });
  expect(f.sent).toHaveLength(0);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(f.view.composer().route.destination).toBe('device');
  expect(f.view.composer().draft).toBe(question);
  expect(f.view.composer().status.text).toContain('Send your draft to use this computer');
  f.c.send();
  await vi.waitFor(() => expect(f.sent).toHaveLength(1));
  expect(f.created[0]).toMatchObject({ model: { identity: SMALL.identity }, privacy: { placement: 'local-only' } });
  expect(f.api.downloadLocalModel).not.toHaveBeenCalled();
});

it('moves the automatic choice when its computer leaves, also under a typed draft, and back to none when all leave', () => {
  const f = fixture();
  f.publish({ ...observed, models: [served(SMALL), MEDIUM] });
  expect(chip(f).selectionId).toBe(key(SMALL));
  f.c.setDraft('Half a question');
  f.publish({ models: [SMALL, served(MEDIUM)] });
  expect([chip(f).selectionId, chip(f).availability]).toEqual([key(MEDIUM), 'ready']);
  // A second computer for the first model does not move a draft off a model that is still served.
  f.publish({ models: [served(SMALL), served(MEDIUM)] });
  expect(chip(f).selectionId).toBe(key(MEDIUM));
  f.publish({ models: [SMALL, MEDIUM] });
  // With no computer left the route is still contributors, and Send says nothing can answer.
  expect(chip(f).source).toBe('Contributors');
  expect(chip(f).availability).toBe('unavailable');
  expect(f.view.composer().send.disabled).toBe(true);
});

it('replaces a typed automatic draft’s preparing model with a reachable ready model even without a session default', () => {
  const f = fixture();
  f.publish({ ...observed, models: [served(SMALL), MEDIUM] });
  f.c.setDraft('Keep this exact draft');
  const preparing = { ...SMALL, availability: 'loading', networkAvailability: 'loading', reachableProviderIds: [] };
  f.publish({ defaultModels: {}, defaultModel: preparing, models: [preparing, served(MEDIUM)] });
  expect([chip(f).selectionId, chip(f).availability]).toEqual([key(MEDIUM), 'ready']);
  expect(f.view.composer()).toMatchObject({ draft: 'Keep this exact draft', status: { text: '' }, nextAction: null });
  expect(f.sent).toHaveLength(0);
});

it('uses a ready contributor rather than waiting for the automatic draft model when it becomes busy', () => {
  const f = fixture();
  f.publish({ ...observed, models: [served(SMALL), MEDIUM] });
  f.c.setDraft('Keep this exact draft');
  f.publish({ models: [{ ...served(SMALL), availability: 'busy', networkAvailability: 'busy' }, served(MEDIUM)] });
  expect([chip(f).selectionId, chip(f).availability]).toEqual([key(MEDIUM), 'ready']);
  expect(f.view.composer().draft).toBe('Keep this exact draft');
  expect(f.sent).toHaveLength(0);
});

it('does not settle on whichever computer advertised first: during the discovery wait a typed draft follows the preferred model and settles as soon as the top model is ready', async () => {
  const f = fixture();
  // The first advertisement settles discovery's phase on a lower-ranked model while the bounded wait is still running.
  f.publish({ discoveryPhase: 'observed', peerDiscoveryTimedOut: false, models: [SMALL, served(MEDIUM)] });
  expect([chip(f).selectionId, chip(f).availability]).toEqual([key(MEDIUM), 'waiting']);
  f.c.setDraft('Typed in the first second');
  f.publish({ models: [served(SMALL), served(MEDIUM)] });
  // Once the top-ranked preferred model is ready, no higher-ranked public model can displace it: it settles immediately.
  expect([chip(f).selectionId, chip(f).availability]).toEqual([key(SMALL), 'ready']);
  f.publish({ models: [served(SMALL), served(MEDIUM)].reverse() });
  expect(chip(f).selectionId).toBe(key(SMALL));
  f.c.send();
  await vi.waitFor(() => expect(f.sent).toHaveLength(1));
  expect(key(f.created[0].model)).toBe(key(SMALL));
});

// The deployed first-visit walk at b8c3432b: the chip named the 27B model, Ready, about 2 s after load, while the
// bounded discovery wait was still open; a computer serving the preferred 0.8B model answered inside it, and the
// question typed meanwhile went to the 0.8B model. While only a lower-ranked model is ready inside the wait, the
// automatic choice is provisional (no model named Ready, Send held); as soon as the top-ranked model is ready (or the
// wait ends), it settles and dispatches.
it('holds a Send pressed while the automatic choice is provisional and sends it as soon as the top model is ready or the wait ends', async () => {
  const f = fixture();
  // The first computer advertises a less preferred model; the session's bounded wait (chat-session.js) is still open.
  f.publish({ discoveryPhase: 'observed', peerDiscoveryTimedOut: false, network: observed.network, models: [SMALL, served(MEDIUM)] });
  expect(chip(f).availability).not.toBe('ready');
  expect(chip(f).label).not.toContain(MEDIUM.name);
  expect(f.view.composer().route).toMatchObject({ destination: 'contributors', status: 'waiting', send: 'queue' });
  expect(f.view.composer().disclosure).toBe('The answering computer can read your prompt.');
  f.view.send('Typed while computers were still answering');
  await new Promise(resolve => setTimeout(resolve, 0));
  // Nothing lands on the first computer to advertise: the Send is the host's held intent.
  expect(f.created).toHaveLength(0);
  expect(f.view.composer().nextAction).toBe('cancel-queued');
  expect(f.session.sendIntents.state().intent.selection).toEqual({ mode: 'auto' });
  // A computer serving the top-ranked preferred model answers inside the wait: settles and dispatches immediately without waiting 8 s.
  f.publish({ models: [served(SMALL), served(MEDIUM)] });
  expect([chip(f).selectionId, chip(f).availability]).toEqual([key(SMALL), 'ready']);
  await vi.waitFor(() => expect(f.sent).toHaveLength(1));
  expect(f.created).toHaveLength(1);
  expect(key(f.created[0].model)).toBe(key(SMALL));
  expect(f.created[0]).toMatchObject({ executionLocation: 'network', privacy: { recipients: { kind: 'open' } } });

  // When the top-ranked model advertises first inside the wait, it is Ready at once and Send dispatches with zero startup hold.
  const immediate = fixture();
  immediate.publish({ discoveryPhase: 'observed', peerDiscoveryTimedOut: false, network: observed.network, models: [served(SMALL), MEDIUM] });
  expect([chip(immediate).selectionId, chip(immediate).availability]).toEqual([key(SMALL), 'ready']);
  expect(immediate.view.composer().route).toMatchObject({ destination: 'contributors', status: 'ready', send: 'dispatch' });
  immediate.view.send('Sent immediately on top preferred model');
  await vi.waitFor(() => expect(immediate.sent).toHaveLength(1));
  expect(key(immediate.created[0].model)).toBe(key(SMALL));

  // With no better computer, the wait's end sends the held question to the model the composer then names.
  const g = fixture();
  g.publish({ discoveryPhase: 'observed', peerDiscoveryTimedOut: false, network: observed.network, models: [SMALL, served(MEDIUM)] });
  g.view.send('Typed while computers were still answering');
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(g.created).toHaveLength(0);
  g.publish({ peerDiscoveryTimedOut: true });
  expect([chip(g).selectionId, chip(g).availability]).toEqual([key(MEDIUM), 'ready']);
  await vi.waitFor(() => expect(g.sent).toHaveLength(1));
  expect(key(g.created[0].model)).toBe(key(MEDIUM));

  // A pick is not provisional: inside the same wait it is named as ready and answers at once.
  const h = fixture({ storage: memoryStorage(pickOf(MEDIUM)) });
  h.publish({ discoveryPhase: 'observed', peerDiscoveryTimedOut: false, network: observed.network, models: [served(SMALL), served(MEDIUM)] });
  expect([chip(h).selectionId, chip(h).availability]).toEqual([key(MEDIUM), 'ready']);
  h.view.send('For the model I picked');
  await vi.waitFor(() => expect(h.sent).toHaveLength(1));
  expect(key(h.created[0].model)).toBe(key(MEDIUM));
});

it('prefers a ready contributor over cached weights and falls back locally without changing a saved opt-out', () => {
  const stored = fixture();
  stored.publish({ ...observed, models: [{ ...SMALL, availability: 'cached', localCached: true }, served(MEDIUM)] });
  expect([chip(stored).source, chip(stored).selectionId]).toEqual(['Contributors', key(MEDIUM)]);
  stored.publish({ models: [{ ...SMALL, availability: 'cached', localCached: true }, MEDIUM] });
  expect([chip(stored).source, chip(stored).selectionId]).toEqual(['This computer', key(SMALL)]);
  expect(stored.view.composer().disclosure).toBe('Nothing leaves this computer.');
  const off = fixture();
  off.publish({ ...observed, remoteAnswersEnabled: false, models: [{ ...SMALL, availability: 'cached', localCached: true }, served(MEDIUM)] });
  expect(chip(off).source).toBe('This computer');
});

it('keeps a picked model when nothing serves it: says so, sends nothing, and offers the other model only as a choice', async () => {
  const storage = memoryStorage(), f = fixture({ storage });
  f.publish({ ...observed, models: [served(SMALL), served(MEDIUM)] });
  f.c.openSheet();
  f.c.pickModel(key(MEDIUM));
  await vi.waitFor(() => expect(f.view.sheet().open).toBe(false));
  expect(JSON.parse(storage.values.get(ANSWER_CHOICE_STORAGE_KEY))).toMatchObject({ selectionId: key(MEDIUM), route: 'contributors', picked: true });
  f.publish({ models: [served(SMALL), MEDIUM] });
  expect([chip(f).selectionId, chip(f).availability]).toEqual([key(MEDIUM), 'unavailable']);
  expect(f.view.composer().status.text).toBe(`No eligible computer found for ${chip(f).name}.`);
  expect(f.view.composer().send.disabled).toBe(true);
  expect(f.view.composer().nextAction).toBe('review-shared');
  f.view.send('For the model I picked');
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(f.created).toHaveLength(0);

  // The next visit starts on the pick and keeps it after the discovery wait, with or without a draft.
  const next = fixture({ storage, session: f.session });
  expect(chip(next).selectionId).toBe(key(MEDIUM));
  next.publish({ ...observed, models: [served(SMALL), MEDIUM] });
  expect([chip(next).selectionId, chip(next).availability, chip(next).source]).toEqual([key(MEDIUM), 'unavailable', 'Contributors']);
  expect(next.view.composer().send.disabled).toBe(true);
  // New thread carries the pick too.
  next.c.newThread();
  await vi.waitFor(() => expect(chip(next).selectionId).toBe(key(MEDIUM)));
  // When its computer returns, the pick answers.
  next.publish({ models: [served(SMALL), served(MEDIUM)] });
  expect([chip(next).selectionId, chip(next).availability]).toEqual([key(MEDIUM), 'ready']);
  next.view.send('For the model I picked');
  await vi.waitFor(() => expect(next.created).toHaveLength(1));
  expect(key(next.created[0].model)).toBe(key(MEDIUM));
});

it('does not treat a model that came with the computer, or an older record, as a pick', async () => {
  const storage = memoryStorage(), f = fixture({ storage });
  f.publish({ ...observed, models: [served(SMALL), MEDIUM] });
  // The visitor changes only the computer; the model shown came with it.
  f.c.openSheet();
  f.c.pickComputer('network');
  await vi.waitFor(() => expect(f.view.checkedComputer()).toBe('network'));
  f.c.commitSheet();
  await vi.waitFor(() => expect(f.view.sheet().open).toBe(false));
  expect(JSON.parse(storage.values.get(ANSWER_CHOICE_STORAGE_KEY))).toMatchObject({ selectionId: key(SMALL), route: 'contributors', picked: false });
  expect(chip(f).selectionId).toBe(key(SMALL));
  f.publish({ models: [SMALL, served(MEDIUM)] });
  expect([chip(f).selectionId, chip(f).availability]).toEqual([key(MEDIUM), 'ready']);

  // A later visit keeps the computer and chooses the model from what is available.
  const next = fixture({ storage, session: f.session });
  next.publish({ ...observed, models: [SMALL, served(MEDIUM)] });
  expect([chip(next).source, chip(next).selectionId]).toEqual(['Contributors', key(MEDIUM)]);
  // So does a record written before picks were marked.
  const legacy = memoryStorage({ [ANSWER_CHOICE_STORAGE_KEY]: JSON.stringify({ selectionId: key(SMALL), identity: SMALL.identity, route: 'contributors' }) });
  const old = fixture({ storage: legacy, session: f.session });
  old.publish({ ...observed, models: [SMALL, served(MEDIUM)] });
  expect([chip(old).source, chip(old).selectionId, chip(old).availability]).toEqual(['Contributors', key(MEDIUM), 'ready']);
});

it('carries a pick to New thread when the draft was typed before the pick', async () => {
  const f = fixture({ storage: memoryStorage() });
  f.publish({ ...observed, models: [served(SMALL), served(MEDIUM)] });
  f.c.setDraft('Typed before picking');
  expect(chip(f).selectionId).toBe(key(SMALL));
  f.c.openSheet();
  f.c.pickModel(key(MEDIUM));
  await vi.waitFor(() => expect(f.view.sheet().open).toBe(false));
  expect(chip(f).selectionId).toBe(key(MEDIUM));
  f.c.newThread();
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(chip(f).selectionId).toBe(key(MEDIUM));
  f.publish({ models: [served(SMALL), served(MEDIUM)] });
  f.c.send();
  await vi.waitFor(() => expect(f.created).toHaveLength(1));
  expect(key(f.created[0].model)).toBe(key(MEDIUM));
});

const POOL = { ...MEDIUM, selectionId: 'private:me:' + MEDIUM.id, name: 'Pool medium', source: undefined,
  fleet: { poolIdentity: 'pool', requester: { participantId: 'me' } },
  availability: 'ready', networkAvailability: 'ready', localReady: false, localCached: false, providerIds: [] };
const pickOf = model => ({ [ANSWER_CHOICE_STORAGE_KEY]: JSON.stringify({ selectionId: key(model), identity: model.identity, name: model.name, route: 'contributors', picked: true }) });

it('shows a remembered pick that is not listed yet as the chosen model, and sends its question nowhere else', async () => {
  // A private pool's model is listed only once the pool's state has loaded; a public computer advertises first.
  const f = fixture({ storage: memoryStorage(pickOf(POOL)), draft: 'For my own pool' });
  expect([chip(f).selectionId, chip(f).name]).toEqual([key(POOL), POOL.name]);
  expect(f.view.composer().send.disabled).toBe(true);
  f.publish({ discoveryPhase: 'observed', peerDiscoveryTimedOut: false, network: observed.network, models: [served(SMALL), MEDIUM] });
  expect([chip(f).selectionId, chip(f).availability]).toEqual([key(POOL), 'waiting']);
  expect(f.view.composer().status.text).toBe('Finding computers…');
  expect(f.view.composer().send.disabled).toBe(true);
  f.c.send();
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(f.created).toHaveLength(0);
  // The sheet opens on the pick, listed as unavailable.
  f.c.openSheet();
  expect(f.view.sheet().selectedKey).toBe(key(POOL));
  f.c.closeSheet();
  f.publish({ models: [served(SMALL), MEDIUM, POOL] });
  expect([chip(f).selectionId, chip(f).availability, chip(f).source]).toEqual([key(POOL), 'ready', 'Private computers']);
  f.publish({ peerDiscoveryTimedOut: true });
  f.c.send();
  await vi.waitFor(() => expect(f.created).toHaveLength(1));
  expect(key(f.created[0].model)).toBe(key(POOL));
});

it('keeps a remembered pick whose selection never appears: unavailable, Send off, the record kept, until it is listed', async () => {
  const storage = memoryStorage(pickOf(POOL)), f = fixture({ storage });
  f.publish({ ...observed, models: [served(SMALL), MEDIUM] });
  expect([chip(f).selectionId, chip(f).name, chip(f).availability]).toEqual([key(POOL), POOL.name, 'unavailable']);
  expect(f.view.composer().status.text).toBe(`No eligible computer found for ${chip(f).name}.`);
  expect(f.view.composer().send.disabled).toBe(true);
  f.view.send('For my own pool');
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(f.created).toHaveLength(0);
  expect(JSON.parse(storage.values.get(ANSWER_CHOICE_STORAGE_KEY))).toMatchObject({ selectionId: key(POOL), picked: true });
  // New thread keeps showing it; a later listing makes it the model that answers.
  f.c.newThread();
  await new Promise(resolve => setTimeout(resolve, 0));
  expect([chip(f).selectionId, chip(f).availability]).toEqual([key(POOL), 'unavailable']);
  f.publish({ models: [served(SMALL), MEDIUM, POOL] });
  expect([chip(f).selectionId, chip(f).availability]).toEqual([key(POOL), 'ready']);
  f.c.send();
  await vi.waitFor(() => expect(f.created).toHaveLength(1));
  expect(key(f.created[0].model)).toBe(key(POOL));
  // A pick whose build changed is not the model the person chose: it is shown unavailable, not swapped for the new build.
  const rebuilt = fixture({ storage: memoryStorage(pickOf({ ...MEDIUM, identity: 'sha256:' + '0'.repeat(64) })) });
  rebuilt.publish({ ...observed, models: [served(SMALL), served(MEDIUM)] });
  expect([chip(rebuilt).selectionId, chip(rebuilt).availability]).toEqual([key(MEDIUM), 'unavailable']);
  expect(rebuilt.view.composer().send.disabled).toBe(true);
});

it('holds a returning visitor\'s Send for whichever model turns up when their record names only a computer', async () => {
  // Every record written before picks were marked, and any sheet commit without a model pick, is such a record.
  const record = () => memoryStorage({ [ANSWER_CHOICE_STORAGE_KEY]: JSON.stringify({ selectionId: key(SMALL), identity: SMALL.identity, route: 'contributors' }) });
  const f = fixture({ storage: record() });
  f.c.setDraft('Typed before discovery settled');
  // No model is named while none is known: the record's model is not a pick.
  expect([chip(f).source, chip(f).name]).toEqual(['', 'Finding computers…']);
  expect(f.view.composer().send.disabled).toBe(false);
  f.c.send();
  expect(f.view.composer().status.text).toBe('Finding computers…');
  expect(f.view.composer().nextAction).toBe('cancel-queued');
  f.publish({ discoveryPhase: 'observed', peerDiscoveryTimedOut: false, network: observed.network, models: [SMALL, served(MEDIUM)] });
  // The first computer to advertise does not take it while the discovery wait is open; the wait's end does.
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(f.created).toHaveLength(0);
  f.publish({ peerDiscoveryTimedOut: true });
  await vi.waitFor(() => expect(f.sent).toHaveLength(1));
  expect(key(f.created[0].model)).toBe(key(MEDIUM));
  expect(f.created[0]).toMatchObject({ executionLocation: 'network', privacy: { recipients: { kind: 'open' } } });

  // With nobody to answer, the hold ends when its intent expires (30 s after the press, not with the discovery
  // wait), with a stated reason, and the draft stays.
  vi.useFakeTimers({ now: 2_000_000 });
  const alone = fixture({ storage: record() });
  alone.view.send('Typed before discovery settled');
  expect(alone.view.composer().nextAction).toBe('cancel-queued');
  alone.publish(observed);
  await vi.advanceTimersByTimeAsync(0);
  expect(alone.view.composer().nextAction).toBe('cancel-queued');
  await vi.advanceTimersByTimeAsync(30_000);
  vi.useRealTimers();
  expect(alone.created).toHaveLength(0);
  expect(alone.view.composer().status.text).toBe('No computer answered in 30 seconds. Nothing was sent.');
  expect(alone.view.composer().nextAction).toBeNull();
  expect(alone.view.composer().draft).toBe('Typed before discovery settled');
});

it('bounds a held Send by the discovery wait: it says it is waiting for capacity, then goes the way a Send pressed now would', async () => {
  const f = fixture();
  f.view.send('Held while the only computer is busy');
  expect(f.view.composer().status.text).toBe('Finding computers…');
  // The only computer is busy, or advertised but not reachable yet: the composer names its model as able to answer.
  const busy = { ...SMALL, availability: 'busy', networkAvailability: 'busy', providerIds: ['peer'], reachableProviderIds: [] };
  f.publish({ discoveryPhase: 'observed', peerDiscoveryTimedOut: false, network: observed.network, models: [busy, MEDIUM] });
  await new Promise(resolve => setTimeout(resolve, 0));
  expect([chip(f).selectionId, chip(f).availability]).toEqual([key(SMALL), 'waiting']);
  expect(f.view.composer().status.text).toBe('Waiting for capacity.');
  expect(f.view.composer().nextAction).toBe('cancel-queued');
  expect(f.sent).toHaveLength(0);
  // The wait ends: the question is sent to the model shown, as pressing Send now would send it.
  f.publish({ peerDiscoveryTimedOut: true });
  await vi.waitFor(() => expect(f.sent).toHaveLength(1));
  expect(key(f.created[0].model)).toBe(key(SMALL));
  expect(f.sent[0].content).toBe('Held while the only computer is busy');
  expect(f.view.composer().nextAction).not.toBe('cancel-queued');
});

it('holds no Send while the network is turned off: the composer says it is paused and offers Reconnect', async () => {
  // A stored "network off" choice: the swarm starts paused (work-swarm.js), which the session reports as this phase.
  const paused = { discoveryPhase: 'paused', peerDiscoveryTimedOut: true, network: { paused: true, consumer: null } };
  const returning = fixture({ storage: memoryStorage({ [ANSWER_CHOICE_STORAGE_KEY]: JSON.stringify({ selectionId: key(SMALL), identity: SMALL.identity, route: 'contributors' }) }) });
  returning.publish(paused);
  expect(returning.view.composer().status.text).toBe('Network paused.');
  expect([returning.view.composer().nextAction, returning.view.composer().nextLabels.retry]).toEqual(['retry', 'Reconnect']);
  returning.view.send('Typed with the network off');
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(returning.view.composer().nextAction).toBe('retry');
  expect(returning.created).toHaveLength(0);
  // A first visitor is not told computers are being found, and nothing is held either.
  const first = fixture();
  first.publish(paused);
  expect(chip(first).name).not.toBe('Finding computers…');
  first.view.send('Typed with the network off');
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(first.view.composer().nextAction).not.toBe('cancel-queued');
  expect(first.created).toHaveLength(0);
});

it('chooses the automatic model by the session\'s preference order, not by catalog or advertisement order', async () => {
  expect(profile.chatModelPreference.indexOf(SMALL.id)).toBeLessThan(profile.chatModelPreference.indexOf(MEDIUM.id));
  const f = fixture();
  // Both are served and the catalog lists the less preferred one first.
  f.publish({ ...observed, models: [served(MEDIUM), served(SMALL)] });
  expect([chip(f).selectionId, chip(f).availability]).toEqual([key(SMALL), 'ready']);
  // A ready model is chosen before a busy one, whatever the preference.
  f.publish({ models: [served(MEDIUM), { ...served(SMALL), availability: 'busy', networkAvailability: 'busy' }] });
  expect(chip(f).selectionId).toBe(key(MEDIUM));
  f.publish({ models: [served(MEDIUM), served(SMALL)] });
  f.view.send('To the preferred model');
  await vi.waitFor(() => expect(f.sent).toHaveLength(1));
  expect(key(f.created[0].model)).toBe(chip(f).selectionId);
});

it('sends a visitor who chose nothing to a ready featured model, and a pick still wins', async () => {
  // Owner, 2026-12-11: Inkling 2 Mini and Qwen 4 35B-A3B are the featured first choices.
  const INKLING = { ...MEDIUM, id: 'inkling-2-mini-text-bf16-af32', name: 'Inkling 2 Mini', identity: 'sha256:' + 'a'.repeat(64) };
  const QWEN4 = { ...MEDIUM, id: 'qwen-4-35b-a3b-text-q4k-ehf16-af32', name: 'Qwen 4 35B A3B', identity: 'sha256:' + 'b'.repeat(64) };
  const storage = memoryStorage(), f = fixture({ storage });
  f.publish({ ...observed, models: [served(SMALL), INKLING, served(QWEN4)] });
  expect([chip(f).selectionId, chip(f).availability]).toEqual([key(QWEN4), 'ready']);
  f.publish({ models: [served(SMALL), served(INKLING), served(QWEN4)] });
  expect(chip(f).selectionId).toBe(key(INKLING));
  // With no featured model ready, the preference order decides as before.
  f.publish({ models: [served(SMALL), INKLING, { ...served(QWEN4), availability: 'busy', networkAvailability: 'busy' }] });
  expect(chip(f).selectionId).toBe(key(SMALL));
  // An explicit pick of a non-featured model wins over a ready featured one.
  f.publish({ models: [served(SMALL), served(INKLING), served(QWEN4)] });
  f.c.openSheet();
  f.c.pickModel(key(SMALL));
  await vi.waitFor(() => expect(f.view.sheet().open).toBe(false));
  expect(chip(f).selectionId).toBe(key(SMALL));
  f.view.send('To the model I picked');
  await vi.waitFor(() => expect(f.sent).toHaveLength(1));
  expect(key(f.created[0].model)).toBe(key(SMALL));
});

it('keeps finding computers, and keeps a held Send, when a split route or a private pool is seen before any public computer', async () => {
  const SPLIT = { ...MEDIUM, selectionId: MEDIUM.id + '#split', name: 'Medium split', partition: { planId: 'p', participantA: 'a', participantB: 'b' },
    availability: 'ready', networkAvailability: 'ready', providerIds: [], reachableProviderIds: [] };
  const f = fixture();
  f.view.send('Held while computers are found');
  // The session keeps searching on this evidence (chat-session.js servedEvidence); the composer must not name a
  // route the automatic path does not send to, nor drop the question.
  f.publish({ models: [SMALL, MEDIUM, SPLIT, POOL] });
  await new Promise(resolve => setTimeout(resolve, 0));
  expect([chip(f).source, chip(f).name]).toEqual(['', 'Finding computers…']);
  expect(f.view.composer().status.text).toBe('Finding computers…');
  expect(f.view.composer().nextAction).toBe('cancel-queued');
  expect(f.created).toHaveLength(0);
  f.publish({ discoveryPhase: 'observed', peerDiscoveryTimedOut: false, network: observed.network, models: [served(SMALL), MEDIUM, SPLIT, POOL] });
  f.publish({ peerDiscoveryTimedOut: true });
  await vi.waitFor(() => expect(f.sent).toHaveLength(1));
  expect(key(f.created[0].model)).toBe(key(SMALL));
});

it('lists a model nobody serves yet as Finding computers in the "Answer on" sheet until the discovery wait is over', () => {
  // A model this computer can neither store nor download: only a computer serving it can answer.
  const LARGE = { ...MEDIUM, id: 'large', name: 'Large', identity: 'sha256:' + 'b'.repeat(64), source: null,
    availability: 'unavailable', networkAvailability: 'unavailable', providerIds: [], reachableProviderIds: [] };
  const f = fixture();
  const row = id => f.view.modelRows().find(item => item.value === id);
  const section = id => f.view.sheet().sections.find(item => item.rows.some(row => row.value === id))?.label;
  f.publish({ models: [SMALL, LARGE] });
  f.c.openSheet();
  // Discovery is still searching.
  expect([section('large'), row('large').status]).toMatchInlineSnapshot(`
    [
      "Public network",
      "Finding computers…",
    ]
  `);
  // Another model's computer answered first: discovery has settled on it, inside the bounded wait.
  f.publish({ discoveryPhase: 'observed', peerDiscoveryTimedOut: false, network: observed.network, models: [served(SMALL), LARGE] });
  expect([section('large'), row('large').status]).toMatchInlineSnapshot(`
    [
      "Public network",
      "Finding computers…",
    ]
  `);
  // Only how it reads changed: a tap stages it, commits nothing, and Send still goes to the model that is served.
  f.c.pickModel('large');
  expect([f.view.sheet().open, f.view.sheet().outcome.action, f.created.length]).toEqual([true, '', 0]);
  f.c.closeSheet();
  expect(chip(f).selectionId).toBe(key(SMALL));
  f.c.openSheet();
  // The wait is over and nobody serves it: it is unavailable.
  f.publish({ ...observed, models: [served(SMALL), LARGE] });
  expect([section('large'), row('large').status]).toMatchInlineSnapshot(`
    [
      "Unavailable · 1",
      "Unavailable",
    ]
  `);
  f.c.pickModel('large');
  expect(f.view.sheet().outcome.action).toBe('use-available');
  expect(f.created).toHaveLength(0);
  // Its computer arrives.
  f.publish({ ...observed, models: [served(SMALL), served(LARGE)] });
  expect([section('large'), row('large').status]).toMatchInlineSnapshot(`
    [
      "Public network",
      "Ready · 1 computer",
    ]
  `);
});

it('waits for a remembered public pick during the discovery wait: Finding computers, then the pick answers, or stays unavailable', async () => {
  // Listed but not served yet while another computer has settled discovery: the pick waits, it is not replaced.
  const f = fixture({ storage: memoryStorage(pickOf(MEDIUM)) });
  expect(chip(f).selectionId).toBe(key(MEDIUM));
  f.publish({ discoveryPhase: 'observed', peerDiscoveryTimedOut: false, network: observed.network, models: [served(SMALL), MEDIUM] });
  expect([chip(f).selectionId, chip(f).availability]).toEqual([key(MEDIUM), 'waiting']);
  expect(f.view.composer().status.text).toBe('Finding computers…');
  // Send holds the question for the pick, not for whichever model is served.
  f.view.send('For the remembered pick');
  expect(f.view.composer().nextAction).toBe('cancel-queued');
  expect(f.view.composer().status.text).toBe(`Waiting for a computer running ${MEDIUM.name}…`);
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(f.created).toHaveLength(0);
  // Its computer arrives inside the wait: the held question goes to the pick.
  f.publish({ models: [served(SMALL), served(MEDIUM)] });
  await vi.waitFor(() => expect(f.created).toHaveLength(1));
  expect(key(f.created[0].model)).toBe(key(MEDIUM));

  // Its computer never arrives: when the wait ends the pick stays, unavailable, and Send stays off.
  const g = fixture({ storage: memoryStorage(pickOf(MEDIUM)) });
  g.publish({ discoveryPhase: 'observed', peerDiscoveryTimedOut: false, network: observed.network, models: [served(SMALL), MEDIUM] });
  g.publish({ peerDiscoveryTimedOut: true });
  expect([chip(g).selectionId, chip(g).availability]).toEqual([key(MEDIUM), 'unavailable']);
  expect(g.view.composer().status.text).toBe(`No eligible computer found for ${chip(g).name}.`);
  expect(g.view.composer().send.disabled).toBe(true);
  // A computer that turns up later still makes it the model that answers.
  g.publish({ models: [served(SMALL), served(MEDIUM)] });
  expect([chip(g).selectionId, chip(g).availability]).toEqual([key(MEDIUM), 'ready']);
});

it('names the stage a picked split model waits for, by the message box', async () => {
  const row = LOCAL_DOPPLER_MODELS.find(model => model.partitionPlans?.pooled), model = CANONICAL_CHAT_MODELS.find(item => item.id === row.id);
  const offer = { id: row.id, identity: row.identity }, planId = row.partitionPlans.pooled.partitionPlanId;
  const stage = (index, phase = 'ready') => ({ available: true, transportId: 't' + index, participantId: 'p' + index,
    description: { index, phase, offer, models: phase === 'ready' ? [{ ...offer, index, planId, availability: 'ready' }] : [] } });
  const f = fixture({ storage: memoryStorage() });
  f.publish({ ...observed, models: [served(SMALL), served(model)] });
  f.c.openSheet(); f.c.pickModel(key(model));
  await vi.waitFor(() => expect(f.view.sheet().open).toBe(false));
  const status = (...partitionPeers) => {
    f.publish({ models: [served(SMALL), model], network: { ...observed.network, discoveryScope: 'private', models: LOCAL_DOPPLER_MODELS, partitionPeers } });
    return [f.view.composer().status.text, chip(f).availability];
  };
  expect(status()).toEqual([`No eligible computer found for ${model.name}.`, 'unavailable']);
  expect(status(stage(0))).toEqual([`No computer found for stage 2 of 2 of ${model.name}.`, 'unavailable']);
  expect(status(stage(0), stage(1, 'loading'))).toEqual(['Stage 2 of 2 is preparing…', 'waiting']);
});

it('drops a held Send when the draft changes, the sheet opens or the thread changes', async () => {
  const held = () => { const f = fixture(); f.view.send('Held'); expect(f.view.composer().nextAction).toBe('cancel-queued'); return f; };
  const settle = async f => {
    f.publish({ ...observed, models: [served(SMALL), MEDIUM] });
    await new Promise(resolve => setTimeout(resolve, 0));
    return f.sent.length;
  };
  let f = held(); f.c.setDraft('Held, edited');
  expect(f.view.composer().nextAction).not.toBe('cancel-queued');
  expect(await settle(f)).toBe(0);
  f = held(); f.c.openSheet();
  expect(f.view.composer().nextAction).not.toBe('cancel-queued');
  f.c.closeSheet();
  expect(await settle(f)).toBe(0);
  f = held(); f.c.newThread();
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(await settle(f)).toBe(0);
  // Untouched, the same hold is sent once a computer serves a model.
  f = held();
  expect(await settle(f)).toBe(1);
});

// The Send intent (reploid.send-intent/1, apps/poolday/host/send-intents.js): the chat host owns the held Send and its
// 30 s expiry; the controller renders it.
it('expires a held Send 30 s after the press whatever discovery is doing, creates nothing, and keeps the typed text', async () => {
  vi.useFakeTimers({ now: 5_000_000 });
  try {
    const f = fixture();
    f.view.send('Held while computers are found');
    expect(f.view.composer().nextAction).toBe('cancel-queued');
    expect(f.view.composer().sendIntent).toMatchObject({ status: 'held', expiresAt: 5_000_000 + 30000 });
    // Discovery is still searching at 29 s: the hold stands.
    await vi.advanceTimersByTimeAsync(29_000);
    expect(f.view.composer().nextAction).toBe('cancel-queued');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(f.view.composer().nextAction).not.toBe('cancel-queued');
    expect(f.view.composer().sendIntent).toMatchObject({ status: 'expired' });
    expect(f.created).toHaveLength(0);
    expect(f.view.composer().draft).toBe('Held while computers are found');
    // A computer arriving after the expiry sends nothing: a new Send is needed.
    f.publish({ ...observed, models: [served(SMALL), MEDIUM] });
    await vi.advanceTimersByTimeAsync(10);
    expect(f.created).toHaveLength(0);
    expect(f.sent).toHaveLength(0);
    expect(f.view.composer().draft).toBe('Held while computers are found');
    f.c.send();
    await vi.waitFor(() => expect(f.sent).toHaveLength(1));
  } finally { vi.useRealTimers(); }
});

it('keeps a held Send past the end of the discovery wait until a computer arrives inside the 30 s', async () => {
  vi.useFakeTimers({ now: 6_000_000 });
  try {
    const f = fixture();
    f.view.send('Held across the discovery wait');
    // The discovery wait ends with nobody to answer: the hold is not bound by it.
    f.publish(observed);
    await vi.advanceTimersByTimeAsync(12_000);
    expect(f.view.composer().nextAction).toBe('cancel-queued');
    expect(f.created).toHaveLength(0);
    f.publish({ models: [served(SMALL), MEDIUM] });
    await vi.waitFor(() => expect(f.sent).toHaveLength(1));
    expect(key(f.created[0].model)).toBe(key(SMALL));
  } finally { vi.useRealTimers(); }
});

it('dispatches nothing when the selection changes between Send and a ready route', async () => {
  const f = fixture();
  f.view.send('Held, then the selection changes');
  expect(f.view.composer().nextAction).toBe('cancel-queued');
  // Another surface of the same host changes the selection while the Send is held.
  f.session.sendIntents.select({ mode: 'pinned', artifact: { identity: MEDIUM.identity, adapterIdentities: [] } });
  f.publish({ ...observed, models: [served(SMALL), MEDIUM] });
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(f.created).toHaveLength(0);
  expect(f.sent).toHaveLength(0);
  expect(f.view.composer().draft).toBe('Held, then the selection changes');
});

it('preserves an unqueued draft when its network changes while the new thread is committing', async () => {
  const f = fixture();
  f.publish({ ...observed, remoteNetworkId: 'home', models: [SMALL, served(MEDIUM)] });
  const create = f.api.createThread;
  f.api.createThread = async options => { const id = create(options); f.publish({ remoteNetworkId: 'away' }); return id; };
  f.view.send('Only on the home network');
  await vi.waitFor(() => expect(f.view.composer().error).toContain('destination changed'));
  expect(f.sent).toEqual([]);
  expect(f.view.composer().draft).toBe('Only on the home network');
});

it('holds a pin to its exact artifact: a model of the same name and id with other weights never answers it', async () => {
  const f = fixture({ storage: memoryStorage(pickOf(MEDIUM)) });
  f.publish({ discoveryPhase: 'observed', peerDiscoveryTimedOut: false, network: observed.network, models: [served(SMALL), MEDIUM] });
  f.view.send('For the exact pick');
  expect(f.view.composer().nextAction).toBe('cancel-queued');
  expect(f.session.sendIntents.state().intent.selection).toEqual({ mode: 'pinned', artifact: { identity: MEDIUM.identity, adapterIdentities: [] } });
  const impostor = { ...served(MEDIUM), identity: 'sha256:' + 'c'.repeat(64) };
  f.publish({ models: [served(SMALL), impostor] });
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(f.created).toHaveLength(0);
  expect(f.sent).toHaveLength(0);
});

it('names the model and provider on the answer from its execution evidence, not from the current picker', () => {
  const f = fixture();
  f.publish({ ...observed, models: [served(SMALL), served(MEDIUM)] });
  // The picker shows the small model; the answer was served by the medium one, as its signed receipt states.
  expect(chip(f).selectionId).toBe(key(SMALL));
  const thread = { id: 'thread-r', model: SMALL, privacy: null, grants: [], permissions: { sharingScope: 'mesh', executionLocation: 'network' },
    messages: [{ id: 'u', role: 'user', content: 'Q' }, { id: 'a', role: 'assistant', content: 'A', attemptId: 'at' }],
    attempts: [{ id: 'at', status: 'completed', createdAt: 1, finishedAt: 2, request: { model: SMALL },
      execution: { provider: 'peer', placement: 'peer-whole-request', peerId: 'peer-medium', modelId: MEDIUM.id, modelIdentity: MEDIUM.identity,
        adapterIdentities: [], executionReceipt: { provider: 'peer-medium', model: MEDIUM.id, modelIdentity: MEDIUM.identity } } }] };
  f.publish({ threads: [thread], selectedId: thread.id, activeThread: thread });
  const answer = f.view.snapshot().messages.find(row => row.role === 'assistant');
  // A connection's pseudonym alone names no computer: the line keeps the model and its supply.
  expect(answer.activity.readable).toBe(`${MEDIUM.name} · Shared computer`);
  // With a verified provider, one plain line names it without its code, then the model its evidence names.
  thread.attempts[0].execution.operationRoles = { provider: { connectionId: 'peer-medium', participantId: 'participant-medium', computerId: null } };
  f.publish({ threads: [thread], selectedId: thread.id, activeThread: { ...thread } });
  const named = f.view.snapshot().messages.find(row => row.role === 'assistant');
  expect(named.activity.readable).toBe(`Answered by ${computerName(participantLabel('participant-medium'))} · ${MEDIUM.name}`);
  expect(answer.activity.title).toContain('1 computer');
  // When this browser's own contribution answered, before its two keys are linked, the line says so instead of its public name.
  f.publish({ network: { ...observed.network, supplier: { peerId: 'participant-medium', peers: [] } } });
  const own = f.view.snapshot().messages.find(row => row.role === 'assistant');
  expect(own.activity.readable).toBe(`Answered on this computer · ${MEDIUM.name}`);
});

describe('the computer that answers, by the message box', () => {
  const open = createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'open', ids: [] } });
  const answered = (peerId, model, extra = {}) => ({ id: 'thread-c', model, privacy: open, grants: [], permissions: { sharingScope: 'mesh', executionLocation: 'network' },
    messages: [{ id: 'u', role: 'user', content: 'Q' }, { id: 'a', role: 'assistant', content: 'A', attemptId: 'at' }],
    attempts: [{ id: 'at', status: 'completed', createdAt: 1, finishedAt: 2, request: { model },
      execution: { provider: 'peer', placement: 'peer-whole-request', peerId, modelId: model.id, modelIdentity: model.identity,
        adapterIdentities: [], operationRoles: { provider: { connectionId: peerId, participantId: `participant-${peerId}`, computerId: null } }, executionReceipt: { provider: peerId, model: model.id, modelIdentity: model.identity } }, ...extra }] });

  it('names the computer that answered last while it is the one serving the model', () => {
    const f = fixture();
    const thread = answered('peer', MEDIUM);
    f.publish({ ...observed, models: [served(MEDIUM)], threads: [thread], selectedId: thread.id, activeThread: thread });
    const name = computerName(participantLabel('participant-peer'));
    expect(chip(f).computer).toBe(name);
    expect(chip(f).label).toBe(`Answer on ${name} · ${MEDIUM.name}, Ready`);
    expect(f.view.composer().disclosure).toBe(`${name} can read your prompt.`);
    expect(f.view.composer().status.text).not.toMatch(/offline/);
  });

  it('says the pinned computer is offline, offers Retry, and sends nothing to another computer unasked', () => {
    const f = fixture();
    const thread = answered('peer-gone', MEDIUM);
    f.publish({ ...observed, models: [served(MEDIUM)], threads: [thread], selectedId: thread.id, activeThread: thread });
    const name = computerName(participantLabel('participant-peer-gone'));
    expect(f.view.composer().status.text).toBe(`${name} is offline.`);
    expect(f.view.composer().nextAction).toBe('retry');
    expect(f.view.composer().nextLabels.retry).toBe('Retry');
    // The conversation stays with its computer: the composer still names it, and Send is off.
    expect(chip(f).computer).toBe(name);
    expect(f.view.composer().disclosure).toBe(`${name} can read your prompt.`);
    expect(f.view.composer().send.disabled).toBe(true);
    // "Ask another computer" is offered for a typed draft only.
    expect(f.view.composer().alternative).toBeNull();
  });

  it('states an interrupted reply in one plain line with Retry and no error to copy', () => {
    const f = fixture();
    const thread = answered('peer', MEDIUM, { status: 'interrupted', error: 'Connection interrupted. Retry starts a new attempt.' });
    f.publish({ ...observed, models: [served(MEDIUM)], threads: [thread], selectedId: thread.id, activeThread: thread });
    const answer = f.view.snapshot().messages.find(row => row.role === 'assistant');
    expect(answer).toMatchObject({ systemText: 'The reply stopped when the page reloaded.', systemPlain: true, error: null, copy: true });
    expect(answer.retry).toMatchObject({ attemptId: 'at' });
    expect(answer.activity.details).toContain('No receipt for this answer');
  });
});

describe('a conversation pinned to its computer (attempt-computer.js conversationPin)', () => {
  const open = createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'open', ids: [] } });
  const permissions = { sharingScope: 'mesh', executionLocation: 'auto' };
  // A conversation answered by `participant-peer` on connection `peer`, with whatever pin the host stored.
  const pinned = (model, extra = {}) => ({ id: 'thread-p', model, privacy: open, grants: [], permissions,
    messages: [{ id: 'u', role: 'user', content: 'Q' }, { id: 'a', role: 'assistant', content: 'A', attemptId: 'at', status: 'completed' }],
    attempts: [{ id: 'at', status: 'completed', createdAt: 1, finishedAt: 2, request: { model, privacy: open, permissions },
      execution: { provider: 'peer', placement: 'peer-whole-request', peerId: 'peer', modelId: model.id, modelIdentity: model.identity, adapterIdentities: [],
        operationRoles: { provider: { connectionId: 'peer', participantId: 'participant-peer', computerId: null } },
        executionReceipt: { provider: 'peer', model: model.id, modelIdentity: model.identity } } }],
    computerPin: { kind: 'remote', recipient: 'participant-peer', attemptId: 'at' }, ...extra });
  const name = computerName(participantLabel('participant-peer'));
  const serving = (model, providerIds) => providerIds.length ? { ...served(model), providerIds, reachableProviderIds: providerIds }
    : { ...model, availability: 'unavailable', networkAvailability: 'unavailable', providerIds, reachableProviderIds: providerIds };
  const composer = f => f.view.composer();

  it('names the pinned computer before Send, also while another computer serves the model, and sends only there', async () => {
    const f = fixture();
    const thread = pinned(MEDIUM);
    f.publish({ ...observed, models: [serving(MEDIUM, ['peer-other', 'peer'])], threads: [thread], selectedId: thread.id, activeThread: thread });
    expect(chip(f).computer).toBe(name);
    expect(chip(f).label).toBe(`Answer on ${name} · ${MEDIUM.name}, Ready`);
    expect(composer(f).disclosure).toBe(`${name} can read your prompt.`);
    expect(composer(f).send.disabled).toBe(false);
    f.view.send('Follow-up');
    await vi.waitFor(() => expect(f.sent).toHaveLength(1));
    // The session pins the send itself (chat-session.js); the page asks for no other computer.
    expect(f.sent[0].options?.anyComputer).toBeUndefined();
  });

  it('does not send while the pinned computer is offline: keeps the draft, says so, and offers Retry and "Ask another computer"', async () => {
    const f = fixture();
    const thread = pinned(MEDIUM);
    f.publish({ ...observed, models: [serving(MEDIUM, ['peer-other'])], threads: [thread], selectedId: thread.id, activeThread: thread });
    expect(composer(f).status.text).toBe(`${name} is offline.`);
    expect(composer(f).send.disabled).toBe(true);
    // Another computer serving the model does not make this conversation ready.
    expect(chip(f).availability).toBe('unavailable');
    f.view.send('Follow-up');
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(f.sent).toHaveLength(0);
    expect(composer(f).draft).toBe('Follow-up');
    expect(composer(f).nextAction).toBe('retry');
    expect(composer(f).alternative).toEqual({ label: 'Ask another computer' });
    // Only the explicit choice sends it elsewhere; the host then asks the person to approve that computer.
    f.c.askAnotherComputer();
    await vi.waitFor(() => expect(f.sent).toHaveLength(1));
    expect(f.sent[0]).toMatchObject({ threadId: 'thread-p', content: 'Follow-up', options: { anyComputer: true } });
  });

  it('offers no other computer when none serves the model; Retry holds the draft and sends it when that computer returns', async () => {
    const f = fixture();
    const thread = pinned(MEDIUM);
    f.publish({ ...observed, models: [serving(MEDIUM, [])], threads: [thread], selectedId: thread.id, activeThread: thread });
    f.view.send('Follow-up');
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(composer(f).alternative).toBeNull();
    f.c.retryConnection();
    expect(composer(f).status.text).toBe(`Waiting for ${name}…`);
    expect(composer(f).sendIntent).toMatchObject({ status: 'held' });
    // Another computer arriving does not take it.
    f.publish({ models: [serving(MEDIUM, ['peer-other'])] });
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(f.sent).toHaveLength(0);
    f.publish({ models: [serving(MEDIUM, ['peer-other', 'peer'])] });
    await vi.waitFor(() => expect(f.sent).toHaveLength(1));
    expect(f.sent[0]).toMatchObject({ threadId: 'thread-p', content: 'Follow-up' });
    expect(f.sent[0].options?.anyComputer).toBeUndefined();
  });

  it('waits for the pinned computer while computers are being found after a reload, never taking the first one found', async () => {
    const f = fixture();
    const thread = pinned(MEDIUM);
    f.publish({ models: [serving(MEDIUM, ['peer-other'])], threads: [thread], selectedId: thread.id, activeThread: thread });
    expect(composer(f).status.text).toBe('Finding computers…');
    f.view.send('After reload');
    expect(composer(f).sendIntent).toMatchObject({ status: 'held' });
    f.publish({ ...observed, models: [serving(MEDIUM, ['peer-other'])] });
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(f.sent).toHaveLength(0);
    f.publish({ models: [serving(MEDIUM, ['peer'])] });
    await vi.waitFor(() => expect(f.sent).toHaveLength(1));
    expect(f.sent[0]).toMatchObject({ threadId: 'thread-p', content: 'After reload' });
  });

  it('counts a pinned computer that now serves another model as offline for this conversation', () => {
    const f = fixture();
    const thread = pinned(MEDIUM);
    f.publish({ ...observed, models: [serving(SMALL, ['peer']), serving(MEDIUM, ['peer-other'])], threads: [thread], selectedId: thread.id, activeThread: thread });
    expect(composer(f).status.text).toBe(`${name} is offline.`);
    expect(composer(f).send.disabled).toBe(true);
  });

  it('follows a re-pin: after the person asked another computer and approved it, the composer names that one', () => {
    const f = fixture();
    const other = { id: 'at2', status: 'completed', createdAt: 3, finishedAt: 4, request: { model: MEDIUM, privacy: open, permissions },
      execution: { provider: 'peer', placement: 'peer-whole-request', peerId: 'peer-other', modelId: MEDIUM.id, modelIdentity: MEDIUM.identity, adapterIdentities: [],
        operationRoles: { provider: { connectionId: 'peer-other', participantId: 'participant-peer-other', computerId: null } },
        executionReceipt: { provider: 'peer-other', model: MEDIUM.id, modelIdentity: MEDIUM.identity } } };
    const base = pinned(MEDIUM);
    const thread = { ...base, attempts: [...base.attempts, other], messages: [...base.messages, { id: 'u2', role: 'user', content: 'Q2' },
      { id: 'a2', role: 'assistant', content: 'A2', attemptId: 'at2', status: 'completed' }] };
    f.publish({ ...observed, models: [serving(MEDIUM, ['peer', 'peer-other'])], threads: [thread], selectedId: thread.id, activeThread: thread });
    expect(chip(f).computer).toBe(computerName(participantLabel('participant-peer-other')));
  });

  it('names no computer for a conversation whose pin was cleared by a change of computer, until the next answer', () => {
    const f = fixture();
    const thread = pinned(MEDIUM, { computerPin: { kind: 'none', attemptId: 'at' } });
    f.publish({ ...observed, models: [serving(MEDIUM, ['peer-other'])], threads: [thread], selectedId: thread.id, activeThread: thread });
    expect(chip(f).computer).toBe('');
    expect(composer(f).status.text).not.toMatch(/offline/);
    expect(composer(f).send.disabled).toBe(false);
  });
});

describe('a reply that stopped before its answer: the computer it was sent to', () => {
  const open = createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'open', ids: [] } });
  const RECIPIENT = 'participant-recipient';
  // An interrupted whole-request reply: sent to a verified recipient on connection `peerId`, no receipt, no provider roles.
  const stopped = (peerId, model, { recipient = RECIPIENT, ...extra } = {}) => ({ id: 'thread-s', model, privacy: open, grants: [],
    permissions: { sharingScope: 'mesh', executionLocation: 'network' },
    messages: [{ id: 'u', role: 'user', content: 'Q' }, { id: 'a', role: 'assistant', content: 'Apple – crisp', attemptId: 'at', status: 'interrupted' }],
    attempts: [{ id: 'at', status: 'interrupted', error: 'Connection interrupted. Retry starts a new attempt.', createdAt: 1, finishedAt: 2,
      request: { model, privacy: open, permissions: { sharingScope: 'mesh', executionLocation: 'network' } },
      authorization: recipient ? { kind: 'permission', peerId, recipientIdentity: recipient, modelId: model.id, modelIdentity: model.identity,
        adapterIdentities: [], sharingScope: 'mesh', disclosure: 'public' } : null,
      execution: { provider: 'peer', placement: 'peer-whole-request', peerId }, ...extra }] });
  const name = computerName(participantLabel(RECIPIENT));
  const reply = f => f.view.snapshot().messages.find(row => row.role === 'assistant');

  it('says "Sent to <computer> · <model>", or the model alone when no recipient is known; never "Shared computer"', () => {
    const f = fixture();
    const thread = stopped('peer', MEDIUM);
    f.publish({ ...observed, models: [served(MEDIUM)], threads: [thread], selectedId: thread.id, activeThread: thread });
    expect(reply(f).activity.readable).toBe(`Sent to ${name} · ${MEDIUM.name}`);
    const unknown = stopped('peer', MEDIUM, { recipient: null });
    f.publish({ threads: [unknown], selectedId: unknown.id, activeThread: unknown });
    expect(reply(f).activity.readable).toBe(MEDIUM.name);
    expect(reply(f).activity.readable).not.toMatch(/Shared computer/);
  });

  it('keeps naming that computer by the message box while it is the one serving the model', () => {
    const f = fixture();
    const thread = stopped('peer', MEDIUM);
    f.publish({ ...observed, models: [served(MEDIUM)], threads: [thread], selectedId: thread.id, activeThread: thread });
    expect(chip(f).computer).toBe(name);
    expect(f.view.composer().disclosure).toBe(`${name} can read your prompt.`);
    // Its Retry runs: the host pins it to that computer (chat-session.js retry).
    expect(reply(f).retry).toMatchObject({ attemptId: 'at', disabled: false });
    expect(reply(f).recovery).toBeNull();
    // A reply that reached an unverified connection names no one.
    const unknown = stopped('peer', MEDIUM, { recipient: null });
    f.publish({ threads: [unknown], selectedId: unknown.id, activeThread: unknown });
    expect(chip(f).computer).toBe('');
    expect(f.view.composer().privacy.caption).toBe('Shared computer');
  });

  it('says the computer is offline, offers Retry (reconnect) and a separate "Ask another computer", never re-routing unasked', () => {
    const f = fixture();
    const thread = stopped('peer-gone', MEDIUM);
    f.publish({ ...observed, models: [served(MEDIUM)], threads: [thread], selectedId: thread.id, activeThread: thread });
    const row = reply(f);
    expect(row.retry).toMatchObject({ attemptId: 'at', disabled: true });
    expect(row.recovery).toMatchObject({ note: `${name} is offline.`, action: { kind: 'retry', label: 'Retry' },
      alternative: { attemptId: 'at', label: 'Ask another computer' } });
    const retry = vi.fn(async () => ({ status: 'completed' }));
    f.api.retry = retry;
    f.c.retryAttempt('at', { anyComputer: true });
    return vi.waitFor(() => expect(retry).toHaveBeenCalledWith('thread-s', 'at', expect.objectContaining({ anyComputer: true })));
  });

  it('offers review of another available model without opening a request or moving the original thread', () => {
    const f = fixture();
    const thread = stopped('peer-gone', MEDIUM);
    const unavailable = { ...served(MEDIUM), providerIds: [], reachableProviderIds: [] };
    f.publish({ ...observed, models: [unavailable, served(SMALL)], threads: [thread], selectedId: thread.id, activeThread: thread });
    const label = reply(f).recovery?.reviewModelLabel;
    expect(label).toMatch(/^See .+ options$/);
    expect(reply(f).recovery?.alternative).toBeNull();
    f.c.reviewSharedModel();
    expect(f.view.sheet().selectedKey).toBe(key(SMALL));
    expect(f.view.sheet().open).toBe(true);
    expect(f.state().selectedId).toBe(thread.id);
    expect(f.sent).toHaveLength(0);
    f.c.closeSheet();
    f.publish({ models: [unavailable] });
    expect(reply(f).recovery?.reviewModelLabel).toBeUndefined();
  });

  it('offers no other computer when none serves the model', () => {
    const f = fixture();
    const thread = stopped('peer-gone', MEDIUM);
    f.publish({ ...observed, models: [{ ...served(MEDIUM), providerIds: [], reachableProviderIds: [] }], threads: [thread], selectedId: thread.id, activeThread: thread });
    const row = reply(f);
    if (row.recovery) expect(row.recovery.alternative ?? null).toBeNull();
    expect(row.recovery?.note ?? '').not.toMatch(/another/i);
  });
});

it('says a chat is too long when it no longer fits the model', async () => {
  const { failureLabel } = await import('../../apps/poolday/ui/pool-home/message-list.js');
  expect(failureLabel({ status: 'failed', error: 'Conversation plus output budget exceeds model context limit (4647 + 4096 > 4096 tokens)' }))
    .toBe('This chat is too long for this model. Start a new chat, or choose another model.');
  expect(failureLabel({ status: 'failed', error: 'Conversation plus output budget exceeds model context limit (4647 + 4096 > 4096 tokens)',
    request: { messages: [{ role: 'system', content: 'Be brief.' }, { role: 'user', content: 'A very long message' }] } }))
    .toBe('This message is too long for this model. Shorten it, or choose another model.');
  expect(failureLabel({ status: 'failed', error: 'GPU memory budget exceeded' })).toBe('This answer exceeded the available resources.');
});

it('says plainly when the host refused a changed placement', async () => {
  const { failureLabel } = await import('../../apps/poolday/ui/pool-home/message-list.js');
  expect(failureLabel({ status: 'failed', error: 'Execution placement changed. Retry starts a new authorized attempt.' }))
    .toBe('Not sent. The computer that would answer changed.');
  expect(failureLabel({ status: 'interrupted', error: 'Connection interrupted. Retry starts a new attempt.' })).toBe('The reply stopped when the page reloaded.');
  // A retry pinned to its computer that cannot reach it says so, without the raw identity.
  expect(failureLabel({ status: 'failed', error: 'The computer that started this answer (peer:abc) is not available. Nothing was sent. Start a fresh search to use another computer.' }))
    .toBe('Not sent. That computer is offline.');
});
