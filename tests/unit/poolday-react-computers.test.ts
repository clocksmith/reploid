// @vitest-environment happy-dom
// The Computers pane on a fixture host: what it states comes from the host's decisions, and each
// control calls the host command the vanilla pane called. No real network, pairing or model execution.
import { act, cleanup, render, screen, waitFor, within } from '@reploid/poolday-dom/testing';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PooldayRoot } from '@reploid/poolday-ui';
import { OPERATION_APPROVAL_REQUIRED, operationSelection, preparationCancel, projectComputers } from '../../apps/poolday/host/decisions/computers.js';
import { parseComputer, weightSupplyOfferFromInventory } from '../../packages/reploid/src/contracts/computer-records.js';
import { projectChatCatalog } from '../../apps/poolday/host/chat-view.js';
import { localOffers } from '../fixtures/local-offers.js';
import { createComputersServices } from '../../apps/poolday-ui/src/features/computers/infrastructure/hostComputers';
import {
  ComputersPanel,
  PairingLinkDialog,
  createComputersPanel,
  createPairingLinkDialog,
} from '../../apps/poolday-ui/src/features/computers/presentation/ComputersPanel';
import { OperatorPage } from '../../apps/poolday-ui/src/features/computers/presentation/OperatorPage';

// Connections whose announced file inventory is non-empty, as the custody exchange reports them (getState().offers).
const sharingFiles = (ids: string[]) => ids.map((connectionId) => weightSupplyOfferFromInventory([{ path: 'shard.bin', role: 'weight-shard',
  hash: 'b'.repeat(64), hashAlgorithm: 'sha256', sizeBytes: 5 }], { connectionId }));

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  window.history.replaceState(null, '', '/');
});

const peer = (peerId: string, readiness: string, model = 'qwen-0-8b') => ({ peerId, model, readiness, availableSlots: 1 });

function fixtureHost(initial: Record<string, unknown> = {}) {
  let state: Record<string, unknown> = { models: [], network: { consumer: { connectionState: 'connected', peers: [] } }, ownerPairing: { status: 'idle' }, ...initial };
  const listeners = new Set<(value: unknown) => void>();
  const notify = () => listeners.forEach((listener) => listener(state));
  const chat = {
    getState: () => state,
    subscribe(listener: (value: unknown) => void) {
      listeners.add(listener);
      listener(state);
      return () => listeners.delete(listener);
    },
    connect: vi.fn(async () => undefined),
    disconnect: vi.fn(async () => undefined),
    setComputeContribution: vi.fn(async () => undefined),
    setCachedFileContribution: vi.fn(async () => undefined),
    pauseContribution: vi.fn(async () => undefined),
    setIntroductionAssistance: vi.fn(),
    ownerPairing: { state: () => ({ transportPath: 'relayed' }), pair: vi.fn(), unpair: vi.fn() },
  };
  return { host: { chat }, chat, set(next: Record<string, unknown>) { state = { ...state, ...next }; notify(); } };
}

const mountPanel = (host: object, filter = null as null | { providerIds: string[]; label: string }, selectedModel = null as string | null) => {
  const services = createComputersServices({ host, earning: Promise.resolve(null) });
  render((scope) =>
    PooldayRoot({
      children: ComputersPanel({ services, filter, selectedModel, onClearFilter: () => undefined }, scope),
    }, scope),
  );
  return services;
};

describe('Computers decisions', () => {
  it('says Paused only after this browser chose to contribute, and counts files alone as sharing', () => {
    const summary = (network: Record<string, unknown>) => projectComputers({ models: [], network: { consumer: { connectionState: 'connected', peers: [] }, ...network } }).device.summary;
    // A device that downloaded a model without opting in offers nothing and was never paused.
    expect(summary({ localOffers: localOffers() })).toBe('· Not sharing');
    expect(summary({ localOffers: localOffers({ compute: false }) })).toBe('· Paused');
    expect(summary({ localOffers: localOffers({ compute: true }) })).toBe('· Not answering: no model is downloaded');
    // A switch that is on is never Paused, even before its files are offered.
    expect(summary({ localOffers: localOffers({ compute: false, files: true }), files: { enabled: true, sharing: false } })).toBe('· Not answering · no files to share yet');
    expect(summary({ localOffers: localOffers({ compute: false, files: true, filesReadiness: 'ready' }),
      files: { enabled: true, sharing: true, model: { name: 'Qwen 3.5 0.8B' } } })).toBe('· Not answering · sharing Qwen 3.5 0.8B files');
  });

  // Four separate facts: the saved choice (a switch), what is downloaded, what is answered with now, and file sharing.
  describe('this computer keeps opted in, downloaded, answering now and file sharing apart', () => {
    const small = { id: 'small', name: 'Small', identity: 'sha256:small', provider: 'doppler', source: { baseUrl: 'https://models.example/small' }, providerIds: ['peer-a'] };
    const large = { id: 'large', name: 'Large', identity: 'sha256:large', provider: 'doppler', source: { baseUrl: 'https://models.example/large' }, providerIds: [] };
    const catalog = [{ id: 'small', name: 'Small', identity: 'sha256:small' }, { id: 'large', name: 'Large', identity: 'sha256:large' }];
    const view = (models: unknown[], network: Record<string, unknown>, state: Record<string, unknown> = {}) =>
      projectComputers({ models, discoveryPhase: 'observed', ...state, network: { consumer: { connectionState: 'connected', peers: [] }, models: catalog, ...network } });

    it('a fresh profile is opted in by default, has nothing downloaded and answers nothing', () => {
      const { device, production } = view([small, large], { computeEnabled: true, contributionChosen: false, introductionAssistance: true, files: { enabled: true } });
      expect(device).toMatchObject({ computeOn: true, filesOn: true, summary: '· Not answering: no model is downloaded', downloaded: 'No model is downloaded here.',
        computeLabel: 'On · waiting for a downloaded model', filesLabel: 'On · waiting for cached files', unavailable: '' });
      expect(device.disclosure).toBe('On by default. Uses only downloaded models while this tab is open. Choices are saved.');
      // Nothing is downloaded, so nothing is chosen automatically; the suggestion is the unserved model and starts nothing.
      expect(production.models.map((row: { status: string }) => row.status)).toEqual(['1 visible computer serves this', 'Suggested: no visible computer serves this']);
      expect(production.selectionNotes).toEqual(['Choosing a model shows its download size before anything starts.',
        'Suggested models have no visible computer serving them yet.']);
    });

    it('names the automatic choice: the first downloaded model in catalog order, not the suggested one', () => {
      const models = [{ ...small, localCached: true, localReady: true }, { ...large, localCached: true }];
      const { device, production } = view(models, { computeEnabled: true, contributionChosen: false, sharing: true, contribution: { modelId: 'small', phase: 'ready', ready: true },
        files: { enabled: true, sharing: true, model: { id: 'small', name: 'Small' } } });
      expect(device).toMatchObject({ summary: '· Ready to answer with Small · sharing its files', downloaded: 'Downloaded here: Small · Large', computeLabel: 'Ready', filesLabel: 'Sharing' });
      expect(production.models.map((row: { status: string }) => row.status)).toEqual(['Automatic choice · 1 visible computer serves this · Answering with this model',
        'Suggested: no visible computer serves this · Downloaded']);
      expect(production.selectionNotes[0]).toBe('Auto-selected: Small. Pick another with Change model.');
      expect(production.work).toBe('Waiting for requests');
      // A pick lasts for this page: the note says what a reload starts with.
      const picked = view(models, { computeEnabled: true, sharing: true, contribution: { modelId: 'large', phase: 'executing', ready: true }, files: { enabled: true } });
      expect(picked.device.summary).toBe('· Answering a request with Large');
      expect(picked.production.selectionNotes[0]).toBe('Using Large until reload; then Small starts automatically.');
    });

    it('a downloaded model with the switch on is not yet an answering computer, and a switch that is off stays off', () => {
      const models = [{ ...small, localCached: true }];
      expect(view(models, { computeEnabled: true, files: { enabled: false } }).device)
        .toMatchObject({ summary: '· Not answering yet', computeLabel: 'On · not answering yet', downloaded: 'Downloaded here: Small' });
      expect(view(models, { computeEnabled: true, paused: true, files: { enabled: true } }).device)
        .toMatchObject({ summary: '· Not answering: Public network is off', computeLabel: 'Waiting for Public network', filesLabel: 'Waiting for Public network' });
      const idle = view(models, { computeEnabled: false, contributionChosen: true, files: { enabled: false } });
      // Nothing is chosen while both switches are off: the note says what turning one on would start.
      expect(idle.production.selectionNotes[0]).toBe('Auto-selected: Small. Pick another with Change model.');
      const off = idle.device;
      expect(off).toMatchObject({ computeOn: false, filesOn: false, summary: '· Not sharing', computeLabel: 'Not sharing', downloaded: 'Downloaded here: Small',
        disclosure: 'Sharing stays off until you turn it on.' });
    });

    it('file sharing alone never reads as answering', () => {
      const { device, production } = view([{ ...small, localCached: true }], { computeEnabled: false, contributionChosen: true,
        files: { enabled: true, sharing: true, model: { id: 'small', name: 'Small' } } });
      expect(device).toMatchObject({ summary: '· Not answering · sharing Small files', computeLabel: 'Not sharing', filesLabel: 'Sharing' });
      expect(device.disclosure).not.toContain('by default');
      expect(production.work).toBe('Sharing model files only. This computer is not answering requests.');
    });

    it('a browser that cannot run models says so instead of waiting for a download', () => {
      const issue = 'This browser cannot run models locally. Use a browser with WebGPU or reconnect to network capacity.';
      const { device, production } = view([small, large], { computeEnabled: true, contributionChosen: false, files: { enabled: true } }, { localDownloadIssue: issue });
      expect(device).toMatchObject({ summary: '· Not answering: unavailable in this browser', computeLabel: 'On · unavailable in this browser', unavailable: issue });
      // Each row is short; the sentence that explains why shows once, above the switches.
      expect(production.models.map((row: { status: string; disabled: boolean }) => [row.status, row.disabled])).toEqual([
        ['1 visible computer serves this · Unavailable in this browser', true], ['No visible computer serves this · Unavailable in this browser', true]]);
      // Only the switches that are on are named as defaults.
      expect(device.disclosure.startsWith('Some switches start on. ')).toBe(true);
      expect(production.selectionNotes).toEqual([]);
    });
  });

  it('shows opt-out preferences independently of whether this computer has an offer', () => {
    const device = (network: Record<string, unknown>) => projectComputers({ models: [], network: { consumer: { connectionState: 'connected', peers: [] }, ...network } }).device;
    expect(device({ computeEnabled: true, files: { enabled: true }, localOffers: [] }))
      .toMatchObject({ computeOn: true, filesOn: true, pauseAll: true, offers: 'Nothing' });
    // A paused or unavailable offer never clears a standing switch.
    expect(device({ computeEnabled: true, filesEnabled: true, files: { enabled: true }, introductionAssistance: true,
      localOffers: localOffers({ compute: false, files: false }), connectionAssistance: { schema: 'reploid.connection-assistance/1', enabled: false } }))
      .toMatchObject({ computeOn: true, filesOn: true, introductions: true, pauseAll: true, summary: '· Not answering: no model is downloaded', offers: 'Nothing' });
    // Pausing one offer leaves the other standing.
    expect(device({ localOffers: localOffers({ compute: false, files: true }), files: { enabled: true, sharing: false } }))
      .toMatchObject({ computeOn: false, filesOn: true, pauseAll: true });
    expect(device({ localOffers: localOffers({ compute: true, files: false }), connectionAssistance: { schema: 'reploid.connection-assistance/1', enabled: true } }))
      .toMatchObject({ computeOn: true, filesOn: false, introductions: true, computeLabel: 'On · waiting for a downloaded model' });
  });

  it('a connection that advertised nothing offers no compute; a busy or failed computer offers compute with no capacity', () => {
    const view = projectComputers({ models: [], network: { connections: [{ id: 'joining', phase: 'preparing' }], consumer: { connectionState: 'connected',
      peers: [{ ...peer('busy', 'ready'), availableSlots: 0 }, peer('failed', 'failed'), peer('ready', 'ready')] } } });
    const rows = Object.fromEntries(view.peers.map((row: { id: string }) => [row.id, row]));
    expect(rows.joining).toMatchObject({ offers: 'Nothing', inference: { offered: false, available: false } });
    expect(rows.busy.inference).toEqual({ kind: 'inference', offered: true, readiness: 'busy', available: false, freeSlots: 0 });
    expect(rows.failed.inference).toEqual({ kind: 'inference', offered: true, readiness: 'failed', available: false, freeSlots: 0 });
    expect(rows.ready.inference).toEqual({ kind: 'inference', offered: true, readiness: 'ready', available: true, freeSlots: null });
  });

  it('states what every computer offers, with readiness for each, this computer included', () => {
    const view = projectComputers({ models: [], network: { consumer: { connectionState: 'connected',
      peers: [peer('peer-ready', 'ready'), peer('peer-files', 'unknown', ''), peer('peer-idle', 'unknown', '')] },
    files: { enabled: true, sharing: true, offers: sharingFiles(['peer-ready', 'peer-files']) }, localOffers: localOffers({ files: true, filesReadiness: 'ready' }) } });
    const offers = Object.fromEntries(view.peers.map((row: { id: string; offers: string }) => [row.id, row.offers]));
    expect(offers).toEqual({ 'peer-ready': 'Compute · Ready / Model files · Sharing', 'peer-files': 'Model files · Sharing', 'peer-idle': 'Nothing' });
    expect(view.device).toMatchObject({ offers: 'Model files · Sharing', filesOn: true, filesLabel: 'Sharing', computeOn: false, pauseAll: true });
    const fresh = projectComputers({ models: [], network: { consumer: { connectionState: 'connected', peers: [] }, files: { enabled: false } } }).device;
    expect(fresh).toMatchObject({ offers: 'Nothing', filesOn: false, filesLabel: 'Not sharing', pauseAll: false });
  });

  it('lists serving computers first, counts the ready ones and narrows to one model’s providers', () => {
    const state = { models: [], network: { consumer: { connectionState: 'connected', peers: [peer('peer-idle', 'unknown', ''), peer('peer-ready', 'ready')] } } };
    const view = projectComputers(state);
    expect(view.peers.map((row: { id: string }) => row.id)).toEqual(['peer-ready', 'peer-idle']);
    expect(view.readiness).toBe('1 computer ready');
    // The switch states readiness, not the transport; the line under it adds nothing the switch already says.
    expect(view.connection).toMatchObject({ label: 'Ready on 1 computer', state: 'connected', statesReadiness: true });
    expect(view.readinessDetail).toBe('');
    const none = projectComputers({ models: [], network: { consumer: { connectionState: 'connected', peers: [peer('peer-idle', 'unknown', '')] } } });
    expect(none.connection.label).toBe('No computers ready');
    expect(projectComputers({ ...state, discoveryPhase: 'searching', network: { consumer: { connectionState: 'connected', peers: [] } } }).connection.label).toBe('Finding computers…');
    // Off the plain connected state the switch names the transport, and the count stays on the line below.
    const retrying = projectComputers({ models: [], network: { introductionState: 'retrying', consumer: { connectionState: 'connected', peers: [peer('peer-ready', 'ready')] } } });
    expect(retrying.connection).toMatchObject({ label: 'Reconnecting…', state: 'retrying', statesReadiness: false });
    expect(retrying.readinessDetail).toBe('1 computer ready');
    // An invite error left from before discovery came up is not shown beside a switch that reports ready computers.
    const stale = { error: 'Invite could not be read' };
    expect(projectComputers({ ...state, network: { ...state.network, ...stale } }).networkIssue).toBe('');
    expect(projectComputers({ models: [], network: { ...stale, consumer: { connectionState: 'disconnected', peers: [] } } }).networkIssue)
      .toBe('Public discovery could not connect. Retry the connection.');
    const narrowed = projectComputers(state, { filter: { providerIds: ['peer-ready'], label: 'Qwen 3.5 0.8B' } });
    expect(narrowed.filterLabel).toBe('Computers for Qwen 3.5 0.8B');
    expect(narrowed.peers.map((row: { id: string }) => row.id)).toEqual(['peer-ready']);
    expect(projectComputers(state, { filter: { providerIds: [], label: 'X' } }).empty).toBe('No computer offers this model right now. Show all computers to choose another.');
    expect(projectComputers(state, { filter: { providerIds: [], label: 'X' } }).connection.label).toBe('No computers ready for this model');
  });
});

describe('Computers host decisions the pane only calls', () => {
  const descriptor = () => new File([JSON.stringify({ schema: 'reploid.document-models/v1', models: [] })], 'models.json', { type: 'application/json' });

  it("offers specialized jobs only with the person's own approval, and carries it as given", async () => {
    await expect(operationSelection({ file: descriptor() })).rejects.toThrow(OPERATION_APPROVAL_REQUIRED);
    await expect(operationSelection({ file: descriptor(), approved: 'yes' as unknown as boolean })).rejects.toThrow(OPERATION_APPROVAL_REQUIRED);
    expect(await operationSelection({ file: descriptor(), approved: true })).toMatchObject({ configuration: { schema: 'reploid.document-models/v1' }, approved: true });
  });

  it('passes an unapproved start to the host refusal instead of approving it on the way', async () => {
    const start = vi.fn(async () => undefined);
    const fixture = fixtureHost();
    const services = createComputersServices({ host: { ...fixture.host, operationSharing: { start, stop: vi.fn(), getState: () => ({ phase: 'idle' }) } }, earning: Promise.resolve(null) });
    await expect(services.operations.start({ file: descriptor(), approved: false })).rejects.toThrow(OPERATION_APPROVAL_REQUIRED);
    expect(start).not.toHaveBeenCalled();
    await services.operations.start({ file: descriptor(), approved: true });
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ approved: true }));
    services.dispose();
  });

  it('cancels a running download, and otherwise stops sharing', () => {
    expect(preparationCancel({ acquisition: { phase: 'downloading' } })).toBe('cancel-download');
    expect(preparationCancel({ acquisition: { phase: 'verifying' } })).toBe('stop-sharing');
    expect(preparationCancel({})).toBe('stop-sharing');
  });
});

describe('Computers pane', () => {
  it('connects and disconnects discovery through the host and shows its state', async () => {
    const fixture = fixtureHost({ network: { consumer: { connectionState: 'disconnected', peers: [] } } });
    mountPanel(fixture.host);
    const toggle = screen.getByRole('switch', { name: 'Public network' });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(screen.getByText('Disconnected')).toBeTruthy();
    await userEvent.click(toggle);
    expect(fixture.chat.connect).toHaveBeenCalledOnce();
    act(() => fixture.set({ network: { consumer: { connectionState: 'connected', peers: [peer('peer-a', 'ready')] } } }));
    expect(await screen.findByText('Ready on 1 computer')).toBeTruthy();
    expect(screen.getByRole('switch', { name: 'Public network' }).getAttribute('aria-checked')).toBe('true');
    await userEvent.click(screen.getByRole('switch', { name: 'Public network' }));
    expect(fixture.chat.disconnect).toHaveBeenCalledOnce();
  });

  it('keeps the same rows and open details as discovery reorders peers', async () => {
    const network = (peers: ReturnType<typeof peer>[]) => ({ consumer: { connectionState: 'connected', peers } });
    const fixture = fixtureHost({ network: network([peer('peer-a', 'ready'), peer('peer-b', 'ready')]) });
    mountPanel(fixture.host);
    const rows = () => [...document.querySelectorAll('[data-insp-device-list] [data-computer-id]')];
    const initial = rows();
    expect(initial.map(row => row.getAttribute('data-computer-id'))).toEqual(['this-computer', 'peer-a', 'peer-b']);
    await userEvent.click(initial[1] as HTMLElement);
    const details = screen.getByRole('dialog');
    act(() => fixture.set({ network: network([peer('peer-b', 'ready'), peer('peer-a', 'executing')]) }));
    await waitFor(() => expect(initial[1]?.getAttribute('data-peer-phase')).toBe('executing'));
    expect(rows()).toEqual(initial);
    expect(details.hasAttribute('open')).toBe(true);
    expect(within(details).getByText('Working')).toBeTruthy();
  });

  it('shows graphics readiness before opt-in and keeps chat and file sharing available', async () => {
    const network = { computeEnabled: false, files: { enabled: false }, consumer: { connectionState: 'connected', peers: [] } };
    const fixture = fixtureHost({ network });
    const checkLocalGraphics = vi.fn(async () => {
      fixture.set({ localGraphics: { status: 'checking', message: 'Checking graphics…' } });
    });
    mountPanel({ chat: { ...fixture.chat, checkLocalGraphics } });
    const toggle = screen.getByRole('switch', { name: 'Answer requests' }) as HTMLButtonElement;
    expect(toggle.disabled).toBe(true);
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    act(() => fixture.set({ localGraphics: { status: 'unavailable', message: 'This browser cannot run models here. You can still ask the network.' } }));
    expect(toggle.disabled).toBe(true);
    expect(await screen.findByText(/This browser cannot run models here/)).toBeTruthy();
    // The Open chat button left Computers on 2026-12-08 (c28b91a5e); the bar's Chat link is the way back.
    expect(screen.queryByRole('link', { name: 'Open chat' })).toBeNull();
    expect((screen.getByRole('switch', { name: 'Share model files' }) as HTMLButtonElement).disabled).toBe(false);
    expect(checkLocalGraphics).toHaveBeenCalledOnce();
    expect(fixture.chat.setComputeContribution).not.toHaveBeenCalled();
    expect(fixture.chat.setCachedFileContribution).not.toHaveBeenCalled();
    expect(fixture.chat.connect).not.toHaveBeenCalled();
    act(() => fixture.set({ network: { ...network, computeEnabled: true } }));
    await waitFor(() => expect(toggle.disabled).toBe(false));
    await userEvent.click(toggle);
    expect(fixture.chat.setComputeContribution).toHaveBeenCalledWith(false);
  });
  it('turns compute contribution and peer introductions on through the host', async () => {
    const fixture = fixtureHost();
    mountPanel(fixture.host);
    await userEvent.click(screen.getByText('Activity'));
    await userEvent.click(screen.getByRole('switch', { name: 'Answer requests' }));
    expect(fixture.chat.setComputeContribution).toHaveBeenCalledWith(true);
    await userEvent.click(screen.getByRole('switch', { name: 'Help computers connect' }));
    expect(fixture.chat.setIntroductionAssistance).toHaveBeenCalledWith(true);
  });

  it('controls model files and compute for this computer in one place, and pauses both at once', async () => {
    const fixture = fixtureHost({ network: { consumer: { connectionState: 'connected', peers: [] }, files: { enabled: false } } });
    mountPanel(fixture.host);
    await userEvent.click(screen.getByText('Activity'));
    expect(screen.queryByRole('button', { name: 'Pause all' })).toBeNull();
    await userEvent.click(screen.getByRole('switch', { name: 'Share model files' }));
    expect(fixture.chat.setCachedFileContribution).toHaveBeenCalledWith(true);
    // Settings writes the same swarm state; this switch reads it back, so the two never disagree.
    act(() => fixture.set({ network: { consumer: { connectionState: 'connected', peers: [] }, localOffers: localOffers({ compute: true, files: true, filesReadiness: 'ready' }),
      files: { enabled: true, sharing: true } } }));
    await waitFor(() => expect(screen.getByRole('switch', { name: 'Share model files' }).getAttribute('aria-checked')).toBe('true'));
    // Wiring only: the swarm owns what Pause all saves and stops (work-swarm-lifecycle.test.js covers the outcome).
    await userEvent.click(screen.getByRole('button', { name: 'Pause all' }));
    expect(fixture.chat.pauseContribution).toHaveBeenCalledTimes(1);
  });

  it('pairs a desktop from a pasted link and says to approve it there', async () => {
    const fixture = fixtureHost();
    let approve: (value: { hostLabel: string }) => void = () => undefined;
    fixture.chat.ownerPairing.pair.mockImplementation(() => new Promise((resolve) => (approve = resolve)));
    mountPanel(fixture.host);
    await userEvent.click(screen.getByText('Pair a computer'));
    const link = `https://replo.id/#${new URLSearchParams({ pair: 'B'.repeat(24), host: `peer:${'a'.repeat(24)}`, name: 'Studio' })}`;
    await userEvent.type(screen.getByLabelText('Pairing link'), link);
    await userEvent.click(screen.getByRole('button', { name: 'Connect' }));
    expect(fixture.chat.ownerPairing.pair).toHaveBeenCalledWith(expect.objectContaining({ hostParticipantId: `peer:${'a'.repeat(24)}`, hostLabel: 'Studio' }));
    expect(screen.getByText('Approve on your desktop.')).toBeTruthy();
    await act(async () => approve({ hostLabel: 'Studio' }));
    expect(screen.getByText('Paired with Studio.')).toBeTruthy();
  });

  it('narrows the roster to the computers Answer on counted', () => {
    const fixture = fixtureHost({ network: { consumer: { connectionState: 'connected', peers: [peer('peer-a', 'ready'), peer('peer-b', 'ready')] } } });
    mountPanel(fixture.host, { providerIds: ['peer-b'], label: 'Qwen 3.5 0.8B' });
    expect(screen.getByText('Computers for Qwen 3.5 0.8B')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Show all computers' })).toBeTruthy();
    expect([...document.querySelectorAll('[data-computer-id]')].map(row => row.getAttribute('data-computer-id')))
      .toEqual(['this-computer', 'peer-b']);
  });
});

describe('one computer that joins on two connections', () => {
  // A browser offering files and compute joins as its requester connection (files) and a contributor connection
  // (compute). The mesh reports `computerId` on the contributor only for a link its requester key signed for the key
  // that connection proved (peer-identity.js); the roster groups on that and on verified keys, nothing else.
  const key = (c: string) => `peer:${c.repeat(24)}`;
  const IDENTITY = `sha256:${'a'.repeat(64)}`;
  const verified = (peerId: string, participantId: string, change: Record<string, unknown> = {}) => ({ peerId, model: '', readiness: 'idle', availableSlots: 0,
    identityProtocol: 1, admissionProtocol: 2, attemptId: `try-${peerId}`, identityVerified: true, participantId, computerId: null, ...change });
  const compute = (peerId: string, participantId: string, computerId: string | null, change: Record<string, unknown> = {}) => verified(peerId, participantId,
    { model: 'qwen-0-8b', modelIdentity: IDENTITY, readiness: 'ready', hasInference: true, availableSlots: 1, computerId, ...change });
  const peers = [
    verified('desk-files', key('a')),
    compute('desk-compute', key('b'), key('a')),
    // Another computer: its compute links to its own requester key, never to the desk's.
    verified('lab-files', key('c')),
    compute('lab-compute', key('d'), key('e')),
    // An unverified connection that claims the desk's computer stays on its own.
    { ...compute('mimic', key('f'), key('a')), identityVerified: false, participantId: null },
  ];
  const link = (id: string) => ({ id, phase: 'connected', channelState: 'open', iceState: 'connected', attemptId: `try-${id}` });
  const connections = peers.map((row) => link(row.peerId));
  const network = (rows = peers) => ({ connections, consumer: { connectionState: 'connected', peers: rows, connections },
    files: { enabled: false, offers: sharingFiles(['desk-files', 'lab-files']) } });
  type Row = { id: string; name: string; offers: string; eligibility: string; selection: string[][]; members: Array<{ id: string }> };

  it('shows one row that offers compute and model files, with readiness for each; other computers keep their rows', () => {
    const rows = projectComputers({ models: [], network: network() }).peers as Row[];
    const offers = Object.fromEntries(rows.map((row) => [row.members.map((member) => member.id).join('+'), row.offers]));
    expect(offers).toEqual({
      'desk-files+desk-compute': 'Compute · Ready / Model files · Sharing',
      'lab-files': 'Model files · Sharing',
      'lab-compute': 'Compute · Ready',
      mimic: 'Compute · Ready',
    });
    // The merged row is the connection routing uses, named by the computer's own (requester) connection.
    const desk = rows.find((row) => row.members.length === 2) as Row;
    expect(desk.id).toBe('desk-compute');
    const alone = projectComputers({ models: [], network: network([peers[0] as never]) }).peers as Row[];
    expect(desk.name).toBe(alone[0]?.name);
    // Each row is derived from a reploid.computer/1 record: the verified identity, its connections and both offers.
    const record = (rows.find((row) => row.members.length === 2) as unknown as { computer: Record<string, unknown> }).computer;
    expect(parseComputer(record)).toMatchObject({ computerId: key('a'), identityBasis: 'signing-key', participantIds: [key('a'), key('b')],
      connections: [{ connectionId: 'desk-files', participantId: key('a') }, { connectionId: 'desk-compute', participantId: key('b') }] });
    expect((record.offers as Array<{ kind: string; readiness: string }>).map((offer) => [offer.kind, offer.readiness])).toEqual([['inference', 'ready'], ['weight-supply', 'ready']]);
    // An unverified connection is no computer record, whatever it claims.
    expect((rows.find((row) => row.id === 'mimic') as unknown as { computer: unknown }).computer).toBeNull();
  });

  it('keeps the routing connection\'s reason on the merged row', () => {
    const busy = peers.map((row) => (row.peerId === 'desk-compute' ? { ...row, availableSlots: 0 } : row));
    const catalog = projectChatCatalog({ models: [{ id: 'qwen-0-8b', name: 'Qwen 0.8B', identity: IDENTITY }], peers: busy, connections });
    const rows = projectComputers({ models: catalog, network: network(busy) }, { selected: 'qwen-0-8b' }).peers as Row[];
    const desk = rows.find((row) => row.members.length === 2) as Row;
    // Routing considered desk-compute (busy), not the requester connection that offers no model.
    expect(desk.eligibility).toBe('busy');
    expect(desk.selection.map(([term]) => term)).toEqual(['Reachable', 'Ready for Qwen 0.8B']);
    expect(rows.find((row) => row.id === 'lab-files')?.eligibility).toBe('no-model');
  });

  it('keeps local transports and verified self aliases off the remote roster', () => {
    const ownComputer = key('a');
    const state = network([
      verified('own-files-wire', ownComputer),
      compute('own-compute-wire', key('b'), ownComputer),
      compute('confirmed-self-alias', key('d'), ownComputer),
      { ...compute('mimic', key('f'), ownComputer), identityVerified: false },
      verified('remote-wire', key('c')),
    ]);
    const view = projectComputers({ models: [], network: {
      ...state, localConnectionIds: ['own-files-wire', 'own-compute-wire'],
      consumer: { ...state.consumer, peerId: ownComputer },
      connectionFailure: { peerId: 'own-compute-wire' },
      connections: [...connections, ...['own-files-wire', 'own-compute-wire', 'confirmed-self-alias', 'remote-wire'].map(link)],
    } });
    expect((view.peers as Row[]).map(row => row.id).sort()).toEqual(
      ['desk-compute', 'desk-files', 'lab-compute', 'lab-files', 'mimic', 'remote-wire']);
  });

  it('names this computer by its requester connection while it also contributes', () => {
    const device = (supplier: object | null) => projectComputers({ models: [], network: { consumer: { connectionState: 'connected', peerId: 'own-requests', peers: [] }, supplier } }).device.localComputer;
    expect(device({ peerId: 'own-compute', peers: [] })).toBe(device(null));
  });
});

describe('the roster against the selected model', () => {
  // One computer per reason the catalog's admission can refuse it, plus two it admits.
  const IDENTITY = `sha256:${'a'.repeat(64)}`;
  const OTHER = `sha256:${'b'.repeat(64)}`;
  const provider = (peerId: string, change: Record<string, unknown> = {}) => ({ peerId, model: 'qwen-0-8b', modelIdentity: IDENTITY, readiness: 'ready', hasInference: true,
    availableSlots: 1, identityProtocol: 1, admissionProtocol: 2, attemptId: `try-${peerId}`, ...change });
  const peers = [
    provider('free'),
    provider('full', { availableSlots: 0 }),
    provider('silent-slots', { availableSlots: null }),
    provider('loading', { readiness: 'loading' }),
    provider('idle', { readiness: 'idle' }),
    provider('other-model', { model: 'gemma-27b' }),
    provider('requester-only', { model: undefined, modelIdentity: undefined, readiness: 'idle', hasInference: false }),
    provider('other-build', { modelIdentity: OTHER }),
    provider('old-version', { admissionProtocol: null }),
    provider('blocked', { blocked: true }),
    provider('silent', { unresponsive: true }),
    provider('no-channel'),
    provider('stale-attempt'),
  ];
  const link = (id: string, change: Record<string, unknown> = {}) => ({ id, phase: 'connected', channelState: 'open', iceState: 'connected', attemptId: `try-${id}`, ...change });
  const connections = [
    ...peers.filter((row) => !['no-channel', 'stale-attempt'].includes(row.peerId)).map((row) => link(row.peerId)),
    link('no-channel', { channelState: 'connecting' }),
    link('stale-attempt', { attemptId: 'try-earlier' }),
    link('mute'),
  ];
  const catalog = projectChatCatalog({ models: [{ id: 'qwen-0-8b', name: 'Qwen 0.8B', identity: IDENTITY }], peers, connections });
  const state = { models: catalog, network: { connections, consumer: { connectionState: 'connected', peers, connections } } };
  const EXPECTED: Record<string, [reachable: boolean, eligibility: string]> = {
    free: [true, 'eligible'],
    full: [true, 'busy'],
    'silent-slots': [true, 'capacity-unknown'],
    loading: [true, 'loading'],
    idle: [true, 'not-loaded'],
    'other-model': [true, 'other-model'],
    'requester-only': [true, 'no-model'],
    'other-build': [true, 'other-build'],
    'old-version': [true, 'protocol'],
    blocked: [true, 'blocked'],
    silent: [true, 'unresponsive'],
    'no-channel': [false, 'unreachable'],
    'stale-attempt': [false, 'unreachable'],
    mute: [true, 'no-advertisement'],
  };

  it('gives each computer the reason the catalog used, and agrees with the catalog on who is a provider', () => {
    const rows = projectComputers(state, { selected: 'qwen-0-8b' }).peers as Array<{ id: string; reachable: boolean; eligibility: string; selection: string[][] }>;
    expect(Object.fromEntries(rows.map((row) => [row.id, [row.reachable, row.eligibility]]))).toEqual(EXPECTED);
    const model = catalog[0] as { providerIds: string[]; reachableProviderIds: string[] };
    const fact = (row: { selection: string[][] }, term: string) => row.selection.find(([name]) => name === term)?.[1];
    // "Ready for" is the catalog's provider list; eligible rows are the list Send picks from.
    expect(rows.filter((row) => fact(row, 'Ready for Qwen 0.8B') === 'Yes').map((row) => row.id).sort()).toEqual([...model.providerIds].sort());
    expect(rows.filter((row) => row.eligibility === 'eligible').map((row) => row.id)).toEqual(model.reachableProviderIds);
    expect(model.providerIds.sort()).toEqual(['free', 'full', 'silent-slots']);
    expect(rows.every((row) => row.selection.length === 2)).toBe(true);
  });

  it('states only reachability when no whole model is selected', () => {
    const rows = projectComputers(state, {}).peers as Array<{ id: string; eligibility: string; selection: string[][] }>;
    expect(rows.every((row) => row.eligibility === '' && row.selection.length === 1 && row.selection[0]?.[0] === 'Reachable')).toBe(true);
  });

  it('shows reachability and readiness without listing exclusion reasons', async () => {
    const fixture = fixtureHost(state);
    const services = createComputersServices({ host: fixture.host, earning: Promise.resolve(null) });
    let panelHandle!: ReturnType<typeof createComputersPanel>;
    render((scope) => {
      panelHandle = createComputersPanel(scope, {
        services,
        filter: null,
        selectedModel: 'qwen-0-8b',
        onClearFilter: () => undefined,
      });
      return PooldayRoot({ children: panelHandle.element }, scope);
    });
    const row = (id: string) => document.querySelector(`[data-computer-id="${id}"]`) as HTMLElement;
    expect(row('free').dataset.computerEligibility).toBe('eligible');
    expect(within(row('free')).queryByText('Ready for Qwen 0.8B')).toBeNull();
    await userEvent.click(row('free'));
    const details = screen.getByRole('dialog');
    expect(within(details).getByText('Ready for Qwen 0.8B')).toBeTruthy();
    expect(within(details).queryByText('Why not used')).toBeNull();
    await userEvent.click(within(details).getByRole('button', { name: 'Close' }));
    // Computers that are not serving stay folded under "Show others", as before.
    await userEvent.click(document.querySelector('[data-quiet-computers]') as HTMLElement);
    expect(row('full').dataset.computerReachable).toBe('true');
    expect(within(row('full')).queryByText('Busy: every request slot is in use')).toBeNull();
    expect(within(row('old-version')).queryByText('Runs a version this page cannot send requests to')).toBeNull();
    expect(row('no-channel').dataset.computerReachable).toBe('false');
    expect(within(row('no-channel')).queryByText('No open connection from this page')).toBeNull();
    panelHandle.update({ services, filter: null, selectedModel: null, onClearFilter: () => undefined });
    expect(row('full').dataset.computerEligibility).toBe('');
    expect(within(row('full')).queryByText('Why not used')).toBeNull();
  });

  it('shows Automatic model downloads and output token counters on This computer without opening Activity', async () => {
    const fixture = fixtureHost({ automaticDownloads: true, computerUsage: { supplied: { available: true, outputTokens: 120 }, consumed: { available: true, outputTokens: 45 } } });
    (fixture.chat as Record<string, unknown>).setAutomaticDownloads = vi.fn(async () => undefined);
    mountPanel(fixture.host);
    const section = document.querySelector('[data-this-computer]') as HTMLElement;
    expect((document.querySelector('[data-production-device]') as HTMLDetailsElement).open).toBe(false);
    expect(within(section).getByText('Offers')).toBeTruthy();
    expect(within(section).getByText('Tokens supplied')).toBeTruthy();
    expect(within(section).getByText('Tokens consumed')).toBeTruthy();
    const autoToggle = within(section).getByRole('switch', { name: /Automatic model downloads/ });
    expect(autoToggle.getAttribute('aria-checked')).toBe('true');
    await userEvent.click(autoToggle);
    expect((fixture.chat as Record<string, unknown>).setAutomaticDownloads).toHaveBeenCalledWith(false);
  });
});

describe('pairing link', () => {
  const open = async (pair: (target: { signal?: AbortSignal }) => Promise<{ hostLabel: string }>) => {
    window.history.replaceState(null, '', `/#${new URLSearchParams({ pair: 'B'.repeat(24), host: `peer:${'a'.repeat(24)}`, name: 'Studio' })}`);
    const fixture = fixtureHost();
    fixture.chat.ownerPairing.pair.mockImplementation(pair);
    const services = createComputersServices({ host: fixture.host, earning: Promise.resolve(null) });
    render((scope) => PooldayRoot({ children: PairingLinkDialog({ services }, scope) }, scope));
    await act(async () => undefined);
  };

  it('offers one action, waits for approval, then reports the result and forgets the link', async () => {
    let approve: (value: { hostLabel: string }) => void = () => undefined;
    await open(() => new Promise((resolve) => (approve = resolve)));
    const dialog = document.querySelector('[data-owner-pairing-link]') as HTMLElement;
    expect(within(dialog).getByRole('heading').textContent).toBe('Connect to Studio');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Connect' }));
    expect(within(dialog).getByRole('heading').textContent).toBe('Approve on your desktop');
    expect((within(dialog).getByRole('button', { name: 'Waiting for approval…' }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => approve({ hostLabel: 'Studio' }));
    expect(within(dialog).getByRole('heading').textContent).toBe('Paired with Studio');
    expect(within(dialog).getByText('Connection: relayed')).toBeTruthy();
    expect(window.location.hash).toBe('');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Done' }));
    expect(document.querySelector('[data-owner-pairing-link]')).toBeNull();
  });

  it('says what to do when the link fails, and cancelling aborts the request', async () => {
    let fail: (cause: Error) => void = () => undefined;
    let signal: AbortSignal | undefined;
    await open((target) => {
      signal = target.signal;
      return new Promise((_, reject) => (fail = reject));
    });
    const dialog = document.querySelector('[data-owner-pairing-link]') as HTMLElement;
    await userEvent.click(within(dialog).getByRole('button', { name: 'Connect' }));
    await act(async () => fail(new Error('Pairing code expired.')));
    expect(within(dialog).getByRole('heading').textContent).toBe('Couldn’t connect');
    expect(within(dialog).getByText('Open a new pairing link from your desktop.')).toBeTruthy();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Done' }));
    expect(document.querySelector('[data-owner-pairing-link]')).toBeNull();

    cleanup();
    await open((target) => {
      signal = target.signal;
      return new Promise(() => undefined);
    });
    const next = document.querySelector('[data-owner-pairing-link]') as HTMLElement;
    await userEvent.click(within(next).getByRole('button', { name: 'Connect' }));
    await userEvent.click(within(next).getByRole('button', { name: 'Close' }));
    expect(document.querySelector('[data-owner-pairing-link]')).toBeNull();
    expect(signal?.aborted).toBe(true);
  });

  it('completes pairing via PairingLinkDialog without aborting on update', async () => {
    window.history.replaceState(null, '', `/#${new URLSearchParams({ pair: 'B'.repeat(24), host: `peer:${'a'.repeat(24)}`, name: 'Studio' })}`);
    let approve: (value: { hostLabel: string }) => void = () => undefined;
    let signal: AbortSignal | undefined;
    const fixture = fixtureHost();
    fixture.chat.ownerPairing.pair.mockImplementation((target: { signal?: AbortSignal }) => {
      signal = target.signal;
      return new Promise((resolve) => (approve = resolve));
    });
    const services = createComputersServices({ host: fixture.host, earning: Promise.resolve(null) });
    let handle!: ReturnType<typeof createPairingLinkDialog>;
    render((scope) => {
      handle = createPairingLinkDialog(scope, { services });
      return PooldayRoot({ children: handle.element }, scope);
    });
    handle.update({ services });
    const dialog = document.querySelector('[data-owner-pairing-link]') as HTMLElement;
    await userEvent.click(within(dialog).getByRole('button', { name: 'Connect' }));
    expect(signal?.aborted).toBe(false);
    await act(async () => approve({ hostLabel: 'Studio' }));
    expect(within(dialog).getByRole('heading').textContent).toBe('Paired with Studio');
    services.dispose();
  });

  it('pairs from YourComputers OwnerPairing across scope remount', async () => {
    const fixture = fixtureHost();
    let approve: (value: { hostLabel: string }) => void = () => undefined;
    fixture.chat.ownerPairing.pair.mockImplementation(() => new Promise((resolve) => (approve = resolve)));
    const services = createComputersServices({ host: fixture.host, earning: Promise.resolve(null) });
    const build = (scope: Parameters<typeof ComputersPanel>[1]) =>
      PooldayRoot({ children: ComputersPanel({ services, filter: null, onClearFilter: () => undefined }, scope) }, scope);
    const view = render(build);
    view.rerender(build);
    await userEvent.click(screen.getByText('Pair a computer'));
    const link = `https://replo.id/#${new URLSearchParams({ pair: 'B'.repeat(24), host: `peer:${'a'.repeat(24)}`, name: 'Studio' })}`;
    await userEvent.type(screen.getByLabelText('Pairing link'), link);
    await userEvent.click(screen.getByRole('button', { name: 'Connect' }));
    await act(async () => approve({ hostLabel: 'Studio' }));
    expect(screen.getByText('Paired with Studio.')).toBeTruthy();
    services.dispose();
  });
});

describe('scoped fleet and private account isolation', () => {
  type Statement = { entries: Array<{ sequence: number; requestId: string; delta: number; at: number; request: { model: { id: string } }; outcome: { outputTokens: number } }> };

  function makeFleetHarness() {
    let resolveA!: (value: Statement) => void;
    let resolveB!: (value: Statement) => void;
    const entry = (requestId: string, delta: number): Statement['entries'][number] => ({
      sequence: 1, requestId, delta, at: 1000, request: { model: { id: 'qwen' } }, outcome: { outputTokens: Math.abs(delta) },
    });
    const accounts: Record<string, { account: { id: string }; credits: { balance: number; held: number; available: number; debtLimit: number; spendable: number }; computers: never[] }> = {
      a: { account: { id: 'acct-a' }, credits: { balance: 0, held: 0, available: 0, debtLimit: 10, spendable: 10 }, computers: [] },
      b: { account: { id: 'acct-b' }, credits: { balance: 0, held: 0, available: 0, debtLimit: 10, spendable: 10 }, computers: [] },
    };
    let current: 'a' | 'b' | 'signed-out' = 'a';
    const statement = vi.fn(() => new Promise<Statement>((resolve) => {
      if (current === 'a') resolveA = resolve;
      else resolveB = resolve;
    }));
    const fleetAccount = {
      state: () => (current === 'signed-out'
        ? { available: true, signedIn: false, busy: false, error: '', account: null, pairing: null }
        : { available: true, signedIn: true, busy: false, error: '', account: accounts[current], pairing: null }),
      signIn: vi.fn(), createAccount: vi.fn(), startPairing: vi.fn(), confirmPairing: vi.fn(),
      useThisComputer: vi.fn(), cancelPairing: vi.fn(), closePairing: vi.fn(), revoke: vi.fn(),
      reread: vi.fn(async () => undefined), statement,
    };
    return {
      fleetAccount, statement, entry,
      setCurrent: (next: 'a' | 'b' | 'signed-out') => { current = next; },
      resolveA: (value: Statement) => resolveA(value),
      resolveB: (value: Statement) => resolveB(value),
    };
  }

  const flushFrame = () => act(() => new Promise<void>((resolve) => {
    window.requestAnimationFrame(() => resolve());
  }));

  it('clears stale FleetAccount activity across account switch and ignores late responses', async () => {
    const h = makeFleetHarness();
    const fixture = fixtureHost();
    (fixture.chat as Record<string, unknown>).fleetAccount = h.fleetAccount;
    const services = mountPanel(fixture.host);
    await flushFrame();

    await userEvent.click(within(document.querySelector('[data-fleet-activity-section]') as HTMLElement).getByText('Recent activity'));
    await act(async () => h.resolveA({ entries: [h.entry('req-a-1', 15)] }));
    expect(document.querySelector('[data-fleet-activity-section]')?.textContent).toContain('Earned 15 credits');

    h.setCurrent('b');
    act(() => fixture.set({}));
    await waitFor(() => expect(document.querySelector('[data-fleet-activity-section]')?.textContent).not.toContain('Earned 15 credits'));
    await flushFrame();

    await userEvent.click(within(document.querySelector('[data-fleet-activity-section]') as HTMLElement).getByText('Recent activity'));
    await act(async () => h.resolveB({ entries: [h.entry('req-b-1', -4)] }));
    expect(document.querySelector('[data-fleet-activity-section]')?.textContent).toContain('Spent 4 credits');

    h.setCurrent('a');
    act(() => fixture.set({}));
    await flushFrame();
    await waitFor(() => expect(document.querySelector('[data-fleet-activity-section]')).not.toBeNull());
    await userEvent.click(within(document.querySelector('[data-fleet-activity-section]') as HTMLElement).getByText('Recent activity'));
    const callsBeforeSignOut = h.statement.mock.calls.length;
    h.setCurrent('signed-out');
    act(() => fixture.set({}));
    await act(async () => h.resolveA({ entries: [h.entry('req-a-stale', 99)] }));
    expect(document.querySelector('[data-fleet-activity-section]')).toBeNull();
    expect(callsBeforeSignOut).toBeGreaterThanOrEqual(3);

    h.setCurrent('b');
    act(() => fixture.set({}));
    expect(document.querySelector('[data-fleet-details]')?.textContent ?? '').not.toContain('Earned 99 credits');
    services.dispose();
  });

  function makePrivateHostHarness() {
    type AccountPayload = { accounts: Array<{ id: string; name: string; balance: number; held: number; available: number }> };
    const pending: Array<{ resolve: (value: AccountPayload) => void }> = [];
    const makeState = (id: string, name: string) => ({
      connected: true, requester: { id, name },
      computers: [{ id, name, online: true, activeRequests: 0, freeGpuBytes: 0, freeHostBytes: 0 }], models: [],
    });
    let fleetState: Record<string, unknown> = makeState('host-a', 'Host A');
    const accounts = vi.fn(() => new Promise<AccountPayload>((resolve) => pending.push({ resolve })));
    const fixture = fixtureHost({ privateComputers: fleetState });
    (fixture.chat as Record<string, unknown>).privateComputers = {
      state: () => fleetState, connect: vi.fn(async () => undefined), disconnect: vi.fn(async () => undefined), accounts,
    };
    return {
      fixture, accounts, pending, makeState,
      setFleet: (next: Record<string, unknown>) => { fleetState = next; fixture.set({ privateComputers: fleetState }); },
    };
  }

  it('polls PrivateComputers credits every 10 s, clears on disconnect, and ignores late host responses', async () => {
    const h = makePrivateHostHarness();
    const services = mountPanel(h.fixture.host);
    await flushFrame();

    const creditsSummary = within(document.querySelector('[data-private-account]') as HTMLElement).getByText('Service credits');
    await userEvent.click(creditsSummary);
    await waitFor(() => expect(h.accounts).toHaveBeenCalledTimes(1));

    vi.useFakeTimers();
    await act(async () => {
      h.pending.shift()?.resolve({ accounts: [{ id: 'host-a', name: 'Host A', balance: 42, held: 0, available: 42 }] });
      await Promise.resolve();
    });
    expect(document.querySelector('[data-private-own-account]')?.textContent).toContain('Your account (Host A): 42 credits');

    await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
    expect(h.accounts).toHaveBeenCalledTimes(2);

    await act(async () => {
      h.setFleet({ connected: false, requester: null, computers: [], models: [] });
      await vi.advanceTimersByTimeAsync(20);
      h.pending.shift()?.resolve({ accounts: [{ id: 'host-a', name: 'Stale Host A', balance: 99, held: 0, available: 99 }] });
      await Promise.resolve();
    });
    expect(document.querySelector('[data-private-own-account]')).toBeNull();

    await act(async () => { await vi.advanceTimersByTimeAsync(20000); });
    expect(h.accounts).toHaveBeenCalledTimes(2);

    await act(async () => {
      h.setFleet(h.makeState('host-b', 'Host B'));
      await vi.advanceTimersByTimeAsync(20);
    });
    expect(document.querySelector('[data-private-own-account]')?.textContent ?? '').not.toContain('Host A');
    services.dispose();
  });
});

describe('pairing is offered without Technical details', () => {
  it('shows Pair a computer on a fresh Computers pane (owner, 2026-12-11)', () => {
    localStorage.clear();
    mountPanel(fixtureHost().host);
    expect(screen.getByText('Pair a computer')).toBeTruthy();
  });
});

describe('operator tools stay out of the Computers pane', () => {
  const operationSharing = () => ({ start: vi.fn(), stop: vi.fn(), getState: () => ({ phase: 'idle' }), subscribe: () => () => undefined });

  it('keeps specialized jobs and the offline statement command off Computers', () => {
    const fixture = fixtureHost();
    mountPanel({ ...fixture.host, operationSharing: operationSharing() });
    expect(document.querySelector('[data-specialized-jobs]')).toBeNull();
    expect(document.querySelector('[data-operation-sharing]')).toBeNull();
    expect(document.body.textContent).not.toContain('credit-statement.js');
  });

  it('shows them on the operator page', () => {
    const fixture = fixtureHost();
    const services = createComputersServices({ host: { ...fixture.host, operationSharing: operationSharing() }, earning: Promise.resolve(null) });
    render((scope) => PooldayRoot({ children: OperatorPage({ services }, scope) }, scope));
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Operator tools');
    expect(document.querySelector('[data-operation-sharing]')).not.toBeNull();
    expect(document.querySelector('[data-operator-statement]')?.textContent).toContain('node server/fleet/credit-statement.js statement.json');
    services.dispose();
  });

  it('says so when this computer cannot share specialized jobs', () => {
    const services = createComputersServices({ host: fixtureHost().host, earning: Promise.resolve(null) });
    render((scope) => PooldayRoot({ children: OperatorPage({ services }, scope) }, scope));
    expect(document.querySelector('[data-operation-sharing]')).toBeNull();
    expect((document.querySelector('[data-operator-jobs-unavailable]') as HTMLElement).hidden).toBe(false);
    services.dispose();
  });
});
