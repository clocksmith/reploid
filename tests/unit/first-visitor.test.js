// @vitest-environment happy-dom
import { createExecutionPolicy } from '../../shared/vendor/reploid/chat/execution-policy.js';
import { afterEach, expect, it, vi } from 'vitest';
import { createChatSession, CANONICAL_CHAT_MODELS } from '../../apps/poolday/host/chat-session.js';
import { createChatTestService } from '../fixtures/chat-service.js';
import { openConversation } from '../fixtures/conversation-view.js';
const AUTO_DOWNLOAD_STORAGE_KEY = 'reploid.auto-download.v1';
const cleanups = [];
const observedDiscovery = {
  discoveryPhase: 'observed', peerDiscoveryTimedOut: true,
  network: { consumer: { connectionState: 'connected', peers: [] } }
};
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); vi.useRealTimers(); localStorage.removeItem(AUTO_DOWNLOAD_STORAGE_KEY); });
// The composer handles reviewed manual downloads. The host evaluates automatic preparation independently of Send.
const openPolicy = createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'open', ids: [] } });
// The first-visit decisions of the conversation controller (host/decisions/conversation-controller.js), which the
// React composer and "Answer on" sheet render.
function fixture({ automatic = false, viewState, fresh = false } = {}) {
  localStorage.setItem(AUTO_DOWNLOAD_STORAGE_KEY, automatic ? 'on' : 'off');
  const session = createChatSession({ storage: null, service: createChatTestService(), models: [CANONICAL_CHAT_MODELS[0]] });
  cleanups.push(() => session.close());
  let state = { ...session.getState(), localDownloadIssue: null, peerDiscoveryTimedOut: false, discoveryPhase: 'searching',
    network: { connecting: true, consumer: { connectionState: 'connecting', peers: [] } } };
  const listeners = new Set();
  const api = { ...session, getState: () => state, subscribe: callback => { listeners.add(callback); callback(state); return () => listeners.delete(callback); },
    getModelDownload: vi.fn(async id => ({ id, sizeBytes: 123000000 })), downloadLocalModel: vi.fn(async () => {}),
    cancelModelDownload: vi.fn(), connect: vi.fn(async () => {}) };
  const view = openConversation(api, { viewState: { ...(fresh ? {} : { privacy: openPolicy }), ...viewState } });
  cleanups.push(() => view.dispose());
  return { api, view, c: view.controller,
    publish(update) { state = { ...state, ...update }; listeners.forEach(callback => callback(state)); }, state: () => state };
}
it('names the public computer and model a first visitor would send to, and asks nothing on Send', async () => {
  const f = fixture({ fresh: true });
  const model = { ...f.state().models[0], availability: 'ready', networkAvailability: 'ready',
    providerIds: ['peer'], reachableProviderIds: ['peer'] };
  f.publish({ ...observedDiscovery, models: [model] });
  // Before Send the composer says where the question goes and who can read it.
  expect(f.view.composer().send.disabled).toBe(false);
  expect(f.view.composer().chip.source).toBe('Contributors');
  expect(f.view.composer().chip.selectionId).toBe(model.id);
  expect(f.view.composer().disclosure).toBe('The answering computer can read your prompt.');
  expect(f.view.composer().nextAction).toBeNull();
  // The sheet is the optional change of computer or model: opened from its control, it starts where the composer is.
  f.c.openSheet();
  expect(f.view.sheet().title).toBe('Answer on');
  expect(f.view.checkedComputer()).toBe('network');
  expect(f.view.sheet().outcome.label).toBe('Answer with contributors');
  // This computer stays one tap away, as a download the visitor reviews.
  f.c.pickComputer('local');
  await vi.waitFor(() => expect(f.view.checkedComputer()).toBe('local'));
  expect(f.view.sheet().outcome.label).toBe(`Download ${model.name}`);
  f.c.closeSheet();
  f.view.send('First question');
  expect(f.view.sheet().open).toBe(false);
});
it('waits calmly when a first visitor opens the sheet before discovery settles, then offers the model contributors serve', async () => {
  const f = fixture({ fresh: true });
  const [first, second] = CANONICAL_CHAT_MODELS;
  f.publish({ models: [first, second] });
  const chosen = f.view.composer().chip.selectionId;
  const served = [first, second].find(model => (model.selectionId || model.id) !== chosen);
  f.c.openSheet();
  f.c.pickComputer('network');
  await vi.waitFor(() => expect(f.view.checkedComputer()).toBe('network'));
  // No contributor is known yet, and none is known absent: no download offer and no "No contributor serves" verdict.
  expect(f.view.sheet().outcome.issue).toMatch(/^Finding computers/);
  expect(f.view.sheet().outcome.label).toBe('Answer with contributors');
  expect(f.view.sheet().outcome.disabled).toBe(true);
  // A contributor appears serving a different model: the sheet follows the tapped computer to it.
  f.publish({ models: [first, second].map(model => model === served ? { ...model, availability: 'ready', networkAvailability: 'ready',
    providerIds: ['peer'], reachableProviderIds: ['peer'] } : model) });
  expect(f.view.sheet().selectedKey).toBe(served.selectionId || served.id);
  expect(f.view.sheet().outcome.label).toBe('Answer with contributors');
  expect(f.view.sheet().outcome.disabled).toBe(false);
  expect(f.view.sheet().outcome.issue).toBe('');
});
it('offers Send, not a download, when the first advertisement is also what settles discovery', async () => {
  const f = fixture({ fresh: true });
  const [first, second] = CANONICAL_CHAT_MODELS;
  f.publish({ models: [first, second] });
  const chosen = f.view.composer().chip.selectionId;
  const served = [first, second].find(model => (model.selectionId || model.id) !== chosen);
  f.c.openSheet();
  f.c.pickComputer('network');
  await vi.waitFor(() => expect(f.view.checkedComputer()).toBe('network'));
  expect(f.view.sheet().outcome.issue).toMatch(/^Finding computers/);
  // The session settles discovery on the same update that brings the first served model (chat-session.js).
  f.publish({ ...observedDiscovery, models: [first, second].map(model => model === served ? { ...model, availability: 'ready',
    networkAvailability: 'ready', providerIds: ['peer'], reachableProviderIds: ['peer'] } : model) });
  expect(f.view.sheet().selectedKey).toBe(served.selectionId || served.id);
  expect(f.view.sheet().outcome.label).toBe('Answer with contributors');
  expect(f.view.sheet().outcome.disabled).toBe(false);
});
it('offers the download only once discovery has settled with no contributor for the model', async () => {
  const f = fixture({ fresh: true });
  f.c.openSheet();
  f.c.pickComputer('network');
  await vi.waitFor(() => expect(f.view.checkedComputer()).toBe('network'));
  expect(f.view.sheet().outcome.disabled).toBe(true);
  f.publish(observedDiscovery);
  expect(f.view.sheet().outcome.issue).toMatch(/^No contributor serves this model now/);
  expect(f.view.sheet().outcome.label).toMatch(/^Download /);
  expect(f.view.sheet().outcome.disabled).toBe(false);
});
it('moves a first visitor to a public computer when one appears instead of reporting a dead end', () => {
  const f = fixture({ fresh: true }), status = () => f.view.composer().status.text;
  f.publish(observedDiscovery);
  // Nobody answers yet: no idle banner or implied local capacity.
  expect(status()).toBe('');
  expect(f.view.composer().chip.source).toBe('Contributors');
  expect(f.view.composer().nextAction).toBeNull();
  f.publish({ models: [{ ...f.state().models[0], availability: 'ready', networkAvailability: 'ready',
    providerIds: ['peer'], reachableProviderIds: ['peer'] }] });
  expect(status()).toBe('');
  expect(f.view.composer().chip.source).toBe('Contributors');
  expect(f.view.composer().disclosure).toBe('The answering computer can read your prompt.');
  // The Answer on sheet opened from its own control does not say Send: nothing is waiting to be sent.
  f.c.openSheet();
  expect(f.view.sheet().outcome.label).not.toMatch(/^Send/);
});

it('names no model before discovery settles, then the smallest one a contributor serves', () => {
  const f = fixture({ fresh: true });
  const [small, medium] = CANONICAL_CHAT_MODELS;
  const chip = () => [f.view.composer().chip.source, f.view.composer().chip.name];
  // Nothing can answer yet: no "This computer · 2B" that may not run anywhere.
  expect(chip()).toEqual(['', 'Finding computers…']);
  expect(f.view.composer().chip.label).toBe('Answer on, Finding computers');
  const served = model => ({ ...model, availability: 'ready', networkAvailability: 'ready', providerIds: ['peer'], reachableProviderIds: ['peer'] });
  f.publish({ ...observedDiscovery, models: [served(small), served(medium)] });
  expect(f.view.composer().chip.selectionId).toBe(small.id);
  expect(chip()).toEqual(['Contributors', small.name]);
});
it('starts a first visitor on a model contributors serve, on their computers', () => {
  const f = fixture({ fresh: true }), status = () => f.view.composer().status.text;
  const [first, second] = CANONICAL_CHAT_MODELS;
  f.publish({ ...observedDiscovery, models: [first, second] });
  const starting = f.view.composer().chip.selectionId;
  // Discovery settled on the first advertisement, for the model this computer would not start with.
  f.publish({ models: [first, second].map(model => (model.selectionId || model.id) === starting ? model
    : { ...model, availability: 'ready', networkAvailability: 'ready', providerIds: ['peer'], reachableProviderIds: ['peer'] }) });
  // A model contributors serve and this computer could download is where a first visitor starts.
  const served = [first, second].find(model => (model.selectionId || model.id) !== starting);
  expect(f.view.composer().chip.selectionId).toBe(served.selectionId || served.id);
  expect(f.view.composer().chip.source).toBe('Contributors');
  expect(status()).toBe('');
  expect(f.view.composer().nextAction).toBeNull();
});

it('bounds the host discovery window even when signaling never connects, without acquiring anything', async () => {
  vi.useFakeTimers();
  const session = createChatSession({ storage: null, service: createChatTestService(), swarm: { getState: () => ({ connecting: true }) } });
  expect(session.getState().peerDiscoveryTimedOut).toBe(false);
  await vi.advanceTimersByTimeAsync(8000);
  expect(session.getState().peerDiscoveryTimedOut).toBe(true); expect(session.getState().acquisition.phase).toBe('idle');
  await session.close();
});
it('waits for automatic transport recovery without a Retry button and enables Send on a new offer', () => {
  const f = fixture({ fresh: true });
  const composer = () => f.view.composer();
  expect(composer().status.text).toBe('Finding computers…');
  f.publish({ discoveryPhase: 'interrupted', peerDiscoveryTimedOut: true,
    network: { consumer: { connectionState: 'retrying', peers: [] } } });
  expect(composer()).toMatchObject({ status: { text: '' }, nextAction: null, send: { disabled: true } });
  f.publish(observedDiscovery);
  expect(composer()).toMatchObject({ status: { text: '' }, nextAction: null, send: { disabled: true } });
  const model = { ...f.state().models[0], availability: 'ready', networkAvailability: 'ready',
    providerIds: ['peer'], reachableProviderIds: ['peer'] };
  f.publish({ models: [model] });
  expect(composer()).toMatchObject({ status: { text: '' }, nextAction: null, send: { disabled: false } });
  expect(f.api.connect).not.toHaveBeenCalled();
});

it('only offers a switch for a reachable shared provider with capacity', () => {
  const [requested, other] = CANONICAL_CHAT_MODELS;
  const f = fixture({ viewState: { chosenModel: requested } });
  const candidate = { ...other, availability: 'ready', networkAvailability: 'ready',
    providerIds: ['peer'], reachableProviderIds: [] };
  const publish = changes => f.publish({ ...observedDiscovery,
    models: [{ ...requested, availability: 'unavailable' }, { ...candidate, ...changes }] });
  const offered = () => f.view.composer().nextAction === 'review-shared';
  publish({});
  expect(offered()).toBe(false);
  publish({ availability: 'busy', networkAvailability: 'busy', reachableProviderIds: ['peer'] });
  expect(offered()).toBe(false);
  publish({ reachableProviderIds: ['peer'] });
  expect(offered()).toBe(true);
  expect(f.view.composer().nextLabels.reviewShared).toBe(`See ${other.name} options`);
  expect(f.view.composer().chip.selectionId).toBe(requested.id);
  // Reviewing opens Answer on with that model staged on contributors.
  f.c.reviewSharedModel();
  expect(f.view.sheet().selectedKey).toBe(other.id);
  expect(f.view.checkedComputer()).toBe('network');
  f.c.closeSheet();
  publish({});
  expect(offered()).toBe(false);
});

// One recovery surface (docs/critical-user-journeys.md, recovery): the failed turn says what happened and carries the
// one way on. The composer repeats neither, and nothing changes the model or its readers until the person chooses.
it('keeps a capacity refusal distinct from interruption and only offers executable recovery', () => {
  const [requested, other] = CANONICAL_CHAT_MODELS;
  const f = fixture({ viewState: { chosenModel: requested } });
  const thread = { id: 't', model: requested, grants: [], privacy: openPolicy, permissions: { sharingScope: 'mesh', executionLocation: 'network' },
    messages: [{ id: 'm1', role: 'user', content: 'Explain this' }, { id: 'm2', role: 'assistant', attemptId: 'a1', content: '' }],
    attempts: [{ id: 'a1', status: 'failed', error: 'Provider is busy' }] };
  const serving = { providerIds: ['peer'], reachableProviderIds: ['peer'] };
  f.publish({ ...observedDiscovery, threads: [thread], selectedId: 't', activeThread: thread,
    models: [{ ...requested, ...serving, availability: 'busy', networkAvailability: 'busy' },
      { ...other, ...serving, availability: 'ready', networkAvailability: 'ready' }] });
  expect(f.view.snapshot().messages.at(-1)).toMatchObject({
    systemText: 'The answering computer was busy. No reply started.',
    retry: { disabled: true },
    recovery: { note: 'The computers running this model are busy.', action: { kind: 'review-shared' } },
  });
  expect(f.view.composer()).toMatchObject({
    chip: { availability: 'busy' }, route: { status: 'waiting' }, status: { text: '' }, nextAction: null,
  });
  f.c.openSheet();
  expect(f.view.sheet().computers.find(row => row.choice === 'network').status).toBe('Busy');
});

it('gives a failed turn Retry while it can run, otherwise the reason and the way on, and never both', () => {
  const [requested, other] = CANONICAL_CHAT_MODELS;
  const f = fixture({ viewState: { chosenModel: requested } });
  const serving = { availability: 'ready', networkAvailability: 'ready', providerIds: ['peer'], reachableProviderIds: ['peer'] };
  const thread = { id: 't', model: requested, grants: [], privacy: openPolicy, permissions: { sharingScope: 'mesh', executionLocation: 'network' },
    messages: [{ id: 'm1', role: 'user', content: 'Explain this' }, { id: 'm2', role: 'assistant', attemptId: 'a1', content: 'Half an answer' }],
    attempts: [{ id: 'a1', status: 'failed', error: 'Contributor disconnected' }] };
  const publish = models => f.publish({ ...observedDiscovery, threads: [thread], selectedId: 't', activeThread: thread, models });
  const row = () => f.view.snapshot().messages.at(-1), composer = () => f.view.composer();
  const stopped = 'Interrupted. The reply stopped before it finished, so any text above is unverified. Nothing was resent.';

  // A computer still serves the model: Retry runs, the note says so, and the composer has nothing to add.
  publish([{ ...requested, ...serving }, other]);
  expect(row()).toMatchObject({ systemText: `${stopped} Retry to ask again.`, retry: { attemptId: 'a1', disabled: false }, recovery: null });
  expect(composer()).toMatchObject({ nextAction: null, status: { text: '' } });

  // No computer serves it and nothing else is ready: the turn states why, and no step is offered that cannot work.
  publish([{ ...requested, availability: 'unavailable' }, other]);
  expect(row().systemText).toBe(stopped);
  expect(row().retry).toMatchObject({ disabled: true });
  expect(row().recovery).toEqual({ note: `No eligible computer found for ${requested.name}.`, action: null });
  expect(composer()).toMatchObject({ nextAction: null, status: { text: '' } });

  // Another model is ready on a shared computer: the turn offers it. Nothing is switched or sent by the offer.
  publish([{ ...requested, availability: 'unavailable' }, { ...other, ...serving }]);
  expect(row().recovery).toEqual({ note: `No eligible computer found for ${requested.name}.`,
    action: { kind: 'review-shared', label: `See ${other.name} options`, pending: false } });
  expect(composer()).toMatchObject({ nextAction: null, status: { text: '' } });
  expect(composer().chip.selectionId).toBe(requested.id);
  f.c.reviewSharedModel();
  expect(f.view.sheet().selectedKey).toBe(other.id);
  expect(composer().chip.selectionId).toBe(requested.id);
  f.c.closeSheet();

  // The model's computer returns: Retry is the way on again and the recovery is gone.
  publish([{ ...requested, ...serving }, other]);
  expect(row()).toMatchObject({ retry: { disabled: false }, recovery: null });
});

it('keeps the recovery in the composer when no failed turn is waiting for it', () => {
  const [requested, other] = CANONICAL_CHAT_MODELS;
  const f = fixture({ viewState: { chosenModel: requested } });
  f.publish({ ...observedDiscovery, models: [{ ...requested, availability: 'unavailable' },
    { ...other, availability: 'ready', networkAvailability: 'ready', providerIds: ['peer'], reachableProviderIds: ['peer'] }] });
  expect(f.view.snapshot().messages).toEqual([]);
  expect(f.view.composer()).toMatchObject({ nextAction: 'review-shared', status: { text: `No eligible computer found for ${requested.name}.` } });
});

it('names the pre-send destination as the selected model moves between local and public execution', () => {
  const f = fixture(), [model] = f.state().models;
  const source = () => f.view.composer().chip.source, note = () => f.view.composer().disclosure;
  expect(note()).toContain('A computer on the network could read your prompt');
  // One selector, named for what it does.
  expect(f.view.composer().chip.label).toMatch(/^Answer on /);
  expect(f.view.composer().chip.label).toContain(model.name);
  f.publish({ ...observedDiscovery, models: [{
    ...model, localCached: true, availability: 'cached', networkAvailability: 'unavailable'
  }] });
  expect(source()).toMatch(/this computer/i);
  expect(note()).toBe('Nothing leaves this computer.');
  f.publish({ models: [{
    ...model, localCached: false, availability: 'ready', networkAvailability: 'ready',
    providerIds: ['public-peer'], reachableProviderIds: ['public-peer']
  }] });
  expect(source()).toBe('Contributors');
  expect(note()).toBe('The answering computer can read your prompt.');
});

it.each([
  ['local execution', { executionLocation: 'local' }],
  ['named recipients', { privacy: createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'named', ids: ['private-device'] } }) }]
])('keeps an unrelated public provider out of recovery for %s', (_name, policy) => {
  const [requested, other] = CANONICAL_CHAT_MODELS;
  const f = fixture({ viewState: { chosenModel: requested, ...policy } });
  f.publish({ ...observedDiscovery, models: [
    { ...requested, availability: 'unavailable' },
    { ...other, availability: 'ready', networkAvailability: 'ready', providerIds: ['public'], reachableProviderIds: ['public'] }
  ] });
  expect(f.view.composer().nextAction).not.toBe('review-shared');
});

it('keeps explicit Send separate from a manual model download, including with a saved automatic preference', async () => {
  const f = fixture({ automatic: true }), model = CANONICAL_CHAT_MODELS[0];
  f.api.send = vi.fn(() => Object.assign(Promise.resolve(), { admitted: Promise.resolve() }));
  f.publish(observedDiscovery);
  expect(f.view.composer().send.disabled).toBe(true);
  f.view.send('Hello');
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(f.api.downloadLocalModel).not.toHaveBeenCalled(); expect(f.api.send).not.toHaveBeenCalled();
  f.publish({ models: f.state().models.map(entry => entry.id === model.id ? { ...entry, availability: 'cached', localCached: true } : entry) });
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(f.api.send).not.toHaveBeenCalled(); expect(f.view.composer().draft).toBe('Hello');
});
it('cancels an explicitly confirmed download while preserving the unsent draft', async () => {
  const f = fixture({ automatic: true }), model = CANONICAL_CHAT_MODELS[0]; f.api.send = vi.fn();
  f.publish(observedDiscovery); f.c.setDraft('Hello');
  expect(f.view.composer().optionalAction).toBe('download-local');
  f.c.downloadLocal(); await vi.waitFor(() => expect(f.view.snapshot().download?.ready).toBe(true));
  expect(f.api.downloadLocalModel).not.toHaveBeenCalled(); f.c.confirmDownload();
  await vi.waitFor(() => expect(f.api.downloadLocalModel).toHaveBeenCalledWith(model.id, true, expect.objectContaining({sizeBytes: expect.any(Number)})));
  f.publish({ acquisition: { phase: 'downloading', modelId: model.id, progress: { message: 'Downloading model files.', receivedBytes: 1, totalBytes: 2 } } });
  expect(f.view.composer().nextAction).toBe('cancel-download');
  f.c.cancelDownload(); expect(f.api.cancelModelDownload).toHaveBeenCalledOnce();
  f.publish({ acquisition: { phase: 'cancelled', modelId: model.id, error: 'Download cancelled.', progress: null } });
  expect(f.view.composer().draft).toBe('Hello'); expect(f.view.composer().send.disabled).toBe(true);
  f.c.send(); await new Promise(resolve => setTimeout(resolve, 0));
  expect(f.api.downloadLocalModel).toHaveBeenCalledOnce(); expect(f.api.send).not.toHaveBeenCalled();
  expect(f.view.composer().nextLabels.downloadLocal).toBe('Retry download');
});
it('offers a reviewed manual download for recovery when no peer or automatic preparation is available', async () => {
  const f = fixture(); expect(f.view.composer().nextAction).not.toBe('download-local');
  expect(f.view.composer().optionalAction).toBeNull();
  f.publish(observedDiscovery);
  // Download remains optional in Answer on rather than occupying the idle composer.
  expect(f.view.composer().nextAction).toBeNull();
  expect(f.view.composer().optionalAction).toBe('download-local');
  expect(f.api.downloadLocalModel).not.toHaveBeenCalled();
  f.c.downloadLocal();
  await vi.waitFor(() => expect(f.view.snapshot().download?.ready).toBe(true));
  expect(f.api.downloadLocalModel).not.toHaveBeenCalled();
  expect(f.view.snapshot().download.title).toBe('Download ' + CANONICAL_CHAT_MODELS[0].name);
  expect(f.view.snapshot().download.size).toBe('≈117.3 MiB download');
  f.c.confirmDownload(); f.c.confirmDownload();
  await vi.waitFor(() => expect(f.api.downloadLocalModel).toHaveBeenCalledOnce());
  expect(f.api.downloadLocalModel).toHaveBeenCalledWith(CANONICAL_CHAT_MODELS[0].id, true, expect.objectContaining({sizeBytes: expect.any(Number)}));
});
it('does not let a perpetually preparing unusable peer hide the local fallback', () => {
  const f = fixture(); f.publish({ ...observedDiscovery, models: [{ ...f.state().models[0], availability: 'loading' }] });
  expect(f.view.composer().optionalAction).toBe('download-local');
  expect(f.view.composer().status.text).toBe('Model preparing…');
  expect(f.view.composer().send.disabled).toBe(true);
  expect(f.view.composer().acquisition.text).toBe('');
});
it('keeps downloads cancellable when a usable peer arrives and never fabricates unknown totals', () => {
  const f = fixture();
  f.publish({ acquisition: { phase: 'downloading', progress: { message: 'Downloading model files.', receivedBytes: 20, totalBytes: null } } });
  expect(f.view.composer().acquisition.progress).toEqual({ value: null, max: null });
  const ready = { ...f.state().models[0], availability: 'ready', networkAvailability: 'ready', providerIds: ['peer'], reachableProviderIds: ['peer'] };
  f.publish({ models: [ready], defaultModels: { auto: ready }, defaultModel: ready });
  expect(f.view.composer().send.disabled).toBe(false); expect(f.view.composer().nextAction).toBe('cancel-download');
  const status = () => f.view.composer().acquisition.text;
  expect(status()).toContain('Network model ready.');
  f.publish({ models: [{ ...ready, availability: 'busy', networkAvailability: 'busy', reachableProviderIds: [] }] });
  expect(status()).toBe('Downloading model files.');
  f.publish({ models: [{ ...ready, availability: 'cached', localCached: true, networkAvailability: 'unavailable', reachableProviderIds: [] }] });
  expect(status()).toBe('Downloading model files.');
  f.c.cancelDownload(); expect(f.api.cancelModelDownload).toHaveBeenCalledOnce();
});
it('keeps capability failures actionable and checks failed metadata again without starting a download', async () => {
  const f = fixture(); f.publish({ ...observedDiscovery, localDownloadIssue: 'This browser needs WebGPU.' });
  expect(f.view.composer().nextAction).not.toBe('download-local');
  expect(f.view.composer().status.text).toContain('WebGPU');
  expect(f.view.composer().acquisition.text).toBe('');
  f.publish({ localDownloadIssue: null }); f.api.getModelDownload.mockRejectedValueOnce(Error('Network unavailable'));
  f.c.downloadLocal();
  await vi.waitFor(() => expect(f.view.snapshot().download?.retry).toBe(true));
  expect(f.view.snapshot().download.ready).toBe(false); f.c.retryDownloadCheck();
  await vi.waitFor(() => expect(f.view.snapshot().download?.ready).toBe(true));
  expect(f.api.downloadLocalModel).not.toHaveBeenCalled();
});

it('returns a failed local cache to acquisition recovery while preserving the conversation', async () => {
  const model = CANONICAL_CHAT_MODELS[0];
  const service = createChatTestService(); service.open = async () => { throw Error('Cached bytes were evicted'); };
  const session = createChatSession({ storage: null, service, models: [model] });
  session.setCachedModels([model]); const id = session.createThread();
  expect((await session.send(id, 'Keep this question')).status).toBe('failed');
  expect(session.getState().models[0].availability).toBe('unavailable');
  expect(session.getState().activeThread.messages[0].content).toBe('Keep this question');
  await session.close();
});

// The owner's contradiction: a fresh visitor must never see a computer and a model that disagree.
for (const [preset, viewState, expected] of [
  ['nothing chosen (a fresh visitor)', null, { computer: 'network', group: 'shared', action: /^Answer with contributors$/, chip: 'Contributors' }],
  ['Standard', { privacy: openPolicy }, { computer: 'network', group: 'shared', action: /^Answer with contributors$/, chip: 'Contributors' }]
]) {
  it(`starts a fresh draft with a runnable computer and model under ${preset}`, () => {
    const f = viewState ? fixture({ viewState }) : fixture({ fresh: true });
    const model = { ...f.state().models[0], availability: 'ready', networkAvailability: 'ready', providerIds: ['peer'], reachableProviderIds: ['peer'] };
    f.publish({ ...observedDiscovery, models: [model], defaultModel: model });
    f.c.openSheet();
    expect(f.view.checkedComputer()).toBe(expected.computer);
    const group = f.view.sheet().sections.find(section => section.rows.some(row => row.checked));
    expect(group.id).toBe(expected.group);
    expect(f.view.sheet().outcome.label).toMatch(expected.action);
    expect(f.view.sheet().outcome.disabled).toBe(false);
    expect(f.view.composer().chip.source).toBe(expected.chip);
  });
}

it('lets a returning draft review an available build without downloading or sending', () => {
  const [ready, unavailable] = CANONICAL_CHAT_MODELS;
  const served = { ...ready, availability: 'ready', networkAvailability: 'ready',
    providerIds: ['peer'], reachableProviderIds: ['peer'] };
  const f = fixture({ viewState: { chosenModel: unavailable, executionLocation: 'network' } });
  f.c.setDraft('Keep my existing draft');
  f.publish({ ...observedDiscovery, models: [served, unavailable] });
  f.c.openSheet();
  expect(f.view.sheet().selectedKey).toBe(unavailable.id);
  expect(f.view.sheet().outcome.action).toBe('use-available');
  f.c.runSheetAction();
  expect(f.view.sheet().open).toBe(true);
  expect(f.view.sheet().selectedKey).toBe(ready.id);
  expect(f.view.sheet().outcome.action).toBe('commit');
  expect(f.view.composer().draft).toBe('Keep my existing draft');
  expect(f.api.downloadLocalModel).not.toHaveBeenCalled();
});
