// @vitest-environment happy-dom
// The Computers pane on a fixture host: what it states comes from the host's decisions, and each
// control calls the host command the vanilla pane called. No real network, pairing or model execution.
import { act, cleanup, render, screen, waitFor, within } from '@reploid/poolday-dom/testing';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PooldayRoot } from '@reploid/poolday-ui';
import { OPERATION_APPROVAL_REQUIRED, operationSelection, preparationCancel, projectComputers, projectFleetAccount } from '../../apps/poolday/host/decisions/computers.js';
import { parseComputer, weightSupplyOfferFromInventory } from '../../packages/reploid/src/contracts/computer-records.js';
import { projectChatCatalog } from '../../apps/poolday/host/chat-view.js';
import { localOffers } from '../fixtures/local-offers.js';
import { createComputersServices } from '../../apps/poolday-ui/src/features/computers/infrastructure/hostComputers';
import {
  ComputersPanel,
  computersTabs,
  shownComputersTab,
  type ComputersTab,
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

/** Opens a part of Mesh the way a person does: from its first screen, going back to it first when another part shows. */
const partLink = (tab: ComputersTab) => document.querySelector<HTMLElement>(`[data-computers] [data-computers-tab="${tab}"]`);
const chooseTab = async (tab: ComputersTab) => {
  if (tab !== 'network' && partLink('network')) await userEvent.click(partLink('network')!);
  await userEvent.click(partLink(tab)!);
};

describe('Computers decisions', () => {
  // Four separate facts: the saved choice (a switch), what is downloaded, what is answered with now, and file sharing.
  describe('this computer keeps opted in, downloaded, answering now and file sharing apart', () => {
    const small = { id: 'small', name: 'Small', identity: 'sha256:small', provider: 'doppler', source: { baseUrl: 'https://models.example/small' }, providerIds: ['peer-a'] };
    const large = { id: 'large', name: 'Large', identity: 'sha256:large', provider: 'doppler', source: { baseUrl: 'https://models.example/large' }, providerIds: [] };
    const catalog = [{ id: 'small', name: 'Small', identity: 'sha256:small' }, { id: 'large', name: 'Large', identity: 'sha256:large' }];
    const view = (models: unknown[], network: Record<string, unknown>, state: Record<string, unknown> = {}) =>
      projectComputers({ models, discoveryPhase: 'observed', ...state, network: { consumer: { connectionState: 'connected', peers: [] }, models: catalog, ...network } });

    it('a fresh profile is opted in by default, has nothing downloaded and answers nothing', () => {
      const { device } = view([small, large], { computeEnabled: true, contributionChosen: false, introductionAssistance: true, files: { enabled: true } });
      expect(device).toMatchObject({ computeOn: true, filesOn: true, unavailable: '' });
    });

    it('a switch that is off stays off with a model downloaded', () => {
      const models = [{ ...small, localCached: true }];
      const off = view(models, { computeEnabled: false, contributionChosen: true, files: { enabled: false } }).device;
      expect(off).toMatchObject({ computeOn: false, filesOn: false });
    });

    it('a browser that cannot run models says so instead of waiting for a download', () => {
      const issue = 'This browser cannot run models locally. Use a browser with WebGPU or reconnect to network capacity.';
      const { device, production } = view([small, large], { computeEnabled: true, contributionChosen: false, files: { enabled: true } }, { localDownloadIssue: issue });
      expect(device).toMatchObject({ unavailable: issue });
      expect(production.models.map((row: { disabled: boolean }) => row.disabled)).toEqual([true, true]);
      expect(production.selectionNotes).toEqual([]);
    });
  });

  it('shows opt-out preferences independently of whether this computer has an offer', () => {
    const device = (network: Record<string, unknown>) => projectComputers({ models: [], network: { consumer: { connectionState: 'connected', peers: [] }, ...network } }).device;
    expect(device({ computeEnabled: true, files: { enabled: true }, localOffers: [] }))
      .toMatchObject({ computeOn: true, filesOn: true, pauseAll: true });
    // A paused or unavailable offer never clears a standing switch.
    expect(device({ computeEnabled: true, filesEnabled: true, files: { enabled: true }, introductionAssistance: true,
      localOffers: localOffers({ compute: false, files: false }), connectionAssistance: { schema: 'reploid.connection-assistance/1', enabled: false } }))
      .toMatchObject({ computeOn: true, filesOn: true, introductions: true, pauseAll: true });
    // Pausing one offer leaves the other standing.
    expect(device({ localOffers: localOffers({ compute: false, files: true }), files: { enabled: true, sharing: false } }))
      .toMatchObject({ computeOn: false, filesOn: true, pauseAll: true });
    expect(device({ localOffers: localOffers({ compute: true, files: false }), connectionAssistance: { schema: 'reploid.connection-assistance/1', enabled: true } }))
      .toMatchObject({ computeOn: true, filesOn: false, introductions: true });
  });

  it('a connection that advertised nothing offers no compute; a busy or failed computer offers compute with no capacity', () => {
    const view = projectComputers({ models: [], network: { connections: [{ id: 'joining', phase: 'preparing' }], consumer: { connectionState: 'connected',
      peers: [{ ...peer('busy', 'ready'), availableSlots: 0 }, peer('failed', 'failed'), peer('ready', 'ready')] } } });
    const rows = Object.fromEntries(view.peers.map((row: { id: string }) => [row.id, row]));
    expect(rows.joining).toMatchObject({ inference: { offered: false, available: false } });
    expect(rows.busy.inference).toEqual({ kind: 'inference', offered: true, readiness: 'busy', available: false, freeSlots: 0 });
    expect(rows.failed.inference).toEqual({ kind: 'inference', offered: true, readiness: 'failed', available: false, freeSlots: 0 });
    expect(rows.ready.inference).toEqual({ kind: 'inference', offered: true, readiness: 'ready', available: true, freeSlots: null });
  });

  it('states what every computer offers, with readiness for each, this computer included', () => {
    const view = projectComputers({ models: [], network: { consumer: { connectionState: 'connected',
      peers: [peer('peer-ready', 'ready'), peer('peer-files', 'unknown', ''), peer('peer-idle', 'unknown', '')] },
    files: { enabled: true, sharing: true, offers: sharingFiles(['peer-ready', 'peer-files']) }, localOffers: localOffers({ files: true, filesReadiness: 'ready' }) } });
    expect(view.device).toMatchObject({ filesOn: true, computeOn: false, pauseAll: true });
    // Sharing files is a working computer, one that offers nothing is not, and a failed one stands apart from both.
    const failed = projectComputers({ models: [], network: { consumer: { connectionState: 'connected', peers: [peer('peer-failed', 'failed')] },
      files: { offers: sharingFiles(['peer-failed']) } } });
    expect(Object.fromEntries([...view.peers, ...failed.peers].map((row: { id: string; tone: string }) => [row.id, row.tone])))
      .toEqual({ 'peer-ready': 'ready', 'peer-files': 'ready', 'peer-idle': 'unavailable', 'peer-failed': 'error' });
    const fresh = projectComputers({ models: [], network: { consumer: { connectionState: 'connected', peers: [] }, files: { enabled: false } } }).device;
    expect(fresh).toMatchObject({ filesOn: false, pauseAll: false });
  });

  it('lists serving computers first, counts the ready ones and narrows to one model’s providers', () => {
    const state = { models: [], network: { consumer: { connectionState: 'connected', peers: [peer('peer-idle', 'unknown', ''), peer('peer-ready', 'ready')] } } };
    const view = projectComputers(state);
    expect(view.peers.map((row: { id: string }) => row.id)).toEqual(['peer-ready', 'peer-idle']);
    // The switch states readiness, not the transport; the line under it adds nothing the switch already says.
    expect(view.connection).toMatchObject({ state: 'connected', statesReadiness: true });
    expect(view.readinessDetail).toBe('');
    // Off the plain connected state the switch names the transport, and the count stays on the line below.
    const retrying = projectComputers({ models: [], network: { introductionState: 'retrying', consumer: { connectionState: 'connected', peers: [peer('peer-ready', 'ready')] } } });
    expect(retrying.connection).toMatchObject({ state: 'retrying', statesReadiness: false });
    expect(retrying.readinessDetail).toBeTruthy();
    // An invite error left from before discovery came up is not shown beside a switch that reports ready computers.
    const stale = { error: 'Invite could not be read' };
    expect(projectComputers({ ...state, network: { ...state.network, ...stale } }).networkIssue).toBe('');
    expect(projectComputers({ models: [], network: { ...stale, consumer: { connectionState: 'disconnected', peers: [] } } }).networkIssue).toBeTruthy();
    const narrowed = projectComputers(state, { filter: { providerIds: ['peer-ready'], label: 'Qwen 3.5 0.8B' } });
    expect(narrowed.peers.map((row: { id: string }) => row.id)).toEqual(['peer-ready']);
    expect(projectComputers(state, { filter: { providerIds: [], label: 'X' } }).empty).toBeTruthy();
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
  it('opens desktop pairing without starting a request or changing a sharing choice', async () => {
    const fixture = fixtureHost({ localGraphics: { status: 'unavailable', message: 'No GPU' } });
    const services = createComputersServices({ host: fixture.host, earning: Promise.resolve(null) });
    const onPairDesktop = vi.fn();
    const onTabChange = vi.fn();
    const props = { services, filter: null, onClearFilter: vi.fn(), onPairDesktop, onTabChange };
    let panel!: ReturnType<typeof createComputersPanel>;
    render((scope) => {
      panel = createComputersPanel(scope, { ...props, tab: 'network' });
      return PooldayRoot({ children: panel.element }, scope);
    });
    expect(document.querySelector('[data-this-computer], [data-owner-pairing]')).toBeNull();
    await chooseTab('contribute');
    expect(onTabChange).toHaveBeenCalledWith('contribute');
    panel.update({ ...props, tab: 'contribute' });
    expect(document.querySelector('[data-mesh-connect], [data-download-local-model]')).toBeNull();
    await userEvent.click(document.querySelector('[data-run-on-desktop]') as HTMLElement);
    expect(onPairDesktop).toHaveBeenCalledOnce();
    panel.update({ ...props, tab: 'devices', pairingOpen: true });
    const owner = document.querySelector('[data-owner-pairing]') as HTMLDetailsElement;
    expect(owner.open).toBe(true);
    expect(document.querySelector('[data-this-computer]')).toBeNull();
    expect(fixture.chat.ownerPairing.pair).not.toHaveBeenCalled();
    expect(fixture.chat.setComputeContribution).not.toHaveBeenCalled();
    expect(fixture.chat.setCachedFileContribution).not.toHaveBeenCalled();
    services.dispose();
  });

  it('connects and disconnects discovery through the host and shows its state', async () => {
    const fixture = fixtureHost({ network: { consumer: { connectionState: 'disconnected', peers: [] } } });
    mountPanel(fixture.host);
    const toggle = screen.getByRole('switch', { name: 'Public network' });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    await userEvent.click(toggle);
    expect(fixture.chat.connect).toHaveBeenCalledOnce();
    act(() => fixture.set({ network: { consumer: { connectionState: 'connected', peers: [peer('peer-a', 'ready')] } } }));
    await waitFor(() => expect(screen.getByRole('switch', { name: 'Public network' }).getAttribute('aria-checked')).toBe('true'));
    await userEvent.click(screen.getByRole('switch', { name: 'Public network' }));
    expect(fixture.chat.disconnect).toHaveBeenCalledOnce();
  });

  it('leaves out contributing and the network switch when the page asks a Node server', async () => {
    expect(computersTabs()).toEqual(['network', 'contribute', 'devices']);
    expect(computersTabs(false)).toEqual(['network', 'devices']);
    expect([shownComputersTab('contribute', false), shownComputersTab('devices', false), shownComputersTab('contribute')]).toEqual(['network', 'devices', 'contribute']);
    const fixture = fixtureHost({ network: { consumer: { connectionState: 'disconnected', peers: [] } } });
    const services = createComputersServices({ host: fixture.host, earning: Promise.resolve(null), server: 'http://127.0.0.1:8000' });
    expect(services.peerNetwork).toBe(false);
    render((scope) => PooldayRoot({ children: ComputersPanel({ services, filter: null, tab: 'contribute', onClearFilter: () => undefined }, scope) }, scope));
    expect(partLink('contribute')).toBeNull();
    // The first screen shows: it offers the account, and no way back.
    expect(partLink('devices')).not.toBeNull();
    expect(partLink('network')).toBeNull();
    expect(document.querySelector('[data-this-computer]')).toBeNull();
    expect(screen.queryByRole('switch', { name: 'Public network' })).toBeNull();
    expect(document.querySelector('[data-mesh-invite]')).toBeNull();
    expect(document.querySelector('[data-insp-device-list]')).not.toBeNull();
    expect(fixture.chat.connect).not.toHaveBeenCalled();
    services.dispose();
  });

  it('keeps the same rows and open details as discovery reorders peers', async () => {
    const network = (peers: ReturnType<typeof peer>[]) => ({ consumer: { connectionState: 'connected', peers } });
    const fixture = fixtureHost({ network: network([peer('peer-a', 'ready'), peer('peer-b', 'ready')]) });
    mountPanel(fixture.host);
    const rows = () => [...document.querySelectorAll('[data-insp-device-list] [data-computer-id]')];
    const initial = rows();
    expect(initial.map(row => row.getAttribute('data-computer-id'))).toEqual(['peer-a', 'peer-b']);
    // This computer has one row, among your own computers, and is not repeated in the network's list.
    expect(document.querySelectorAll('[data-local-roster-computer]')).toHaveLength(1);
    expect(document.querySelector('[data-mesh-own] [data-local-roster-computer]')).not.toBeNull();
    await userEvent.click(initial[0] as HTMLElement);
    const details = screen.getByRole('dialog');
    act(() => fixture.set({ network: network([peer('peer-b', 'ready'), peer('peer-a', 'executing')]) }));
    await waitFor(() => expect(initial[0]?.getAttribute('data-peer-phase')).toBe('executing'));
    expect(rows()).toEqual(initial);
    expect(details.hasAttribute('open')).toBe(true);
  });

  it('shows graphics readiness before opt-in and keeps chat and file sharing available', async () => {
    const network = { computeEnabled: false, files: { enabled: false }, consumer: { connectionState: 'connected', peers: [] } };
    const fixture = fixtureHost({ network });
    const checkLocalGraphics = vi.fn(async () => {
      fixture.set({ localGraphics: { status: 'checking', message: 'Checking graphics…' } });
    });
    mountPanel({ chat: { ...fixture.chat, checkLocalGraphics } });
    await chooseTab('contribute');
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
    // A saved "on" does not turn the switch on while this browser cannot answer (c28b91a5e): it stays off and
    // disabled, and the saved choice is left alone.
    act(() => fixture.set({ network: { ...network, computeEnabled: true } }));
    expect(toggle.disabled).toBe(true);
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(fixture.chat.setComputeContribution).not.toHaveBeenCalled();
  });
  it('turns compute contribution and peer introductions on through the host', async () => {
    const fixture = fixtureHost();
    mountPanel(fixture.host);
    await chooseTab('contribute');
    await userEvent.click(screen.getByText('Activity'));
    await userEvent.click(screen.getByRole('switch', { name: 'Answer requests' }));
    expect(fixture.chat.setComputeContribution).toHaveBeenCalledWith(true);
    await userEvent.click(screen.getByRole('switch', { name: 'Help computers connect' }));
    expect(fixture.chat.setIntroductionAssistance).toHaveBeenCalledWith(true);
  });

  it('controls model files and compute for this computer in one place, and pauses both at once', async () => {
    const fixture = fixtureHost({ network: { consumer: { connectionState: 'connected', peers: [] }, files: { enabled: false } } });
    mountPanel(fixture.host);
    await chooseTab('contribute');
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
    await chooseTab('devices');
    await userEvent.click(document.querySelector('[data-owner-pairing] summary') as HTMLElement);
    const link = `https://replo.id/#${new URLSearchParams({ pair: 'B'.repeat(24), host: `peer:${'a'.repeat(24)}`, name: 'Studio' })}`;
    await userEvent.type(screen.getByLabelText('Pairing link'), link);
    await userEvent.click(screen.getByRole('button', { name: 'Connect' }));
    expect(fixture.chat.ownerPairing.pair).toHaveBeenCalledWith(expect.objectContaining({ hostParticipantId: `peer:${'a'.repeat(24)}`, hostLabel: 'Studio' }));
    await act(async () => approve({ hostLabel: 'Studio' }));
  });

  it('narrows the roster to the computers Answer on counted', () => {
    const fixture = fixtureHost({ network: { consumer: { connectionState: 'connected', peers: [peer('peer-a', 'ready'), peer('peer-b', 'ready')] } } });
    mountPanel(fixture.host, { providerIds: ['peer-b'], label: 'Qwen 3.5 0.8B' });
    expect(screen.getByRole('button', { name: 'Show all computers' })).toBeTruthy();
    expect([...document.querySelectorAll('[data-computer-id]')].map(row => row.getAttribute('data-computer-id')))
      .toEqual(['peer-b']);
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
    expect(rows.map((row) => row.members.map((member) => member.id).join('+')).sort())
      .toEqual(['desk-files+desk-compute', 'lab-compute', 'lab-files', 'mimic']);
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
    expect(desk.selection.map(([term]) => term)).toEqual(['Reachable']);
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
    expect(rows.filter((row) => row.eligibility === 'eligible').map((row) => row.id)).toEqual(model.reachableProviderIds);
    expect([...model.providerIds].sort()).toEqual(['free', 'full', 'silent-slots']);
    expect(rows.every((row) => row.selection.length === 1 && row.selection[0]?.[0] === 'Reachable')).toBe(true);
    // A list filtered to the model names its readiness, and "Yes" is the catalog's provider list.
    const everyone = { providerIds: peers.map((row) => row.peerId), label: 'Qwen 0.8B', selectionId: 'qwen-0-8b' };
    const ready = (projectComputers(state, { filter: everyone }).peers as Array<{ id: string; selection: string[][] }>)
      .map((row) => [row.id, row.selection.find(([name]) => name === 'Ready for Qwen 0.8B')?.[1]]);
    expect(ready.every(([, value]) => value)).toBe(true);
    expect(ready.filter(([, value]) => value === 'Yes').map(([id]) => id).sort()).toEqual([...model.providerIds].sort());
  });

  it('never judges a computer that serves one model against the chat selection for another', () => {
    const serving = [provider('inkling-host', { model: 'inkling-2-mini', modelIdentity: OTHER }), provider('free')];
    const models = projectChatCatalog({ models: [{ id: 'qwen-0-8b', name: 'Qwen 0.8B', identity: IDENTITY }, { id: 'inkling-2-mini', name: 'Inkling 2 Mini', identity: OTHER }],
      peers: serving, connections: serving.map((row) => link(row.peerId)) });
    const both = { models, network: { connections: serving.map((row) => link(row.peerId)), consumer: { connectionState: 'connected', peers: serving, connections: serving.map((row) => link(row.peerId)) } } };
    type Row = { id: string; model: string; offers: string; chatSelectionId: string | null; eligibility: string; selection: string[][] };
    const list = (options: object) => projectComputers(both, options).peers as Row[];
    const host = (options: object) => list(options).find((row) => row.id === 'inkling-host');
    expect(host({ selected: 'qwen-0-8b' })).toMatchObject({ model: 'Inkling 2 Mini', offers: 'Compute · Ready', chatSelectionId: 'inkling-2-mini',
      eligibility: 'other-model', selection: [['Reachable', 'Yes']] });
    // A filter names its own model, whatever the composer has selected.
    const filter = { providerIds: ['inkling-host'], label: 'Inkling 2 Mini', selectionId: 'inkling-2-mini' };
    expect(list({ selected: 'qwen-0-8b', filter }).map((row) => row.id)).toEqual(['inkling-host']);
    expect(host({ selected: 'qwen-0-8b', filter })?.selection).toEqual([['Reachable', 'Yes'], ['Ready for Inkling 2 Mini', 'Yes']]);
  });

  it('states only reachability when no whole model is selected', () => {
    const rows = projectComputers(state, {}).peers as Array<{ id: string; eligibility: string; selection: string[][] }>;
    expect(rows.every((row) => row.eligibility === '' && row.selection.length === 1 && row.selection[0]?.[0] === 'Reachable')).toBe(true);
  });

  it('leads with the exact sendable model and removes Chat when the connection loses capacity', async () => {
    const fixture = fixtureHost({ ...state, network: { ...state.network, files: { offers: sharingFiles(['requester-only']) } } });
    const services = createComputersServices({ host: fixture.host, earning: Promise.resolve(null) });
    const onChatModel = vi.fn();
    render((scope) => PooldayRoot({
      children: ComputersPanel({ services, filter: null, onClearFilter: vi.fn(), onChatModel }, scope),
    }, scope));
    const actions = () => [...document.querySelectorAll<HTMLElement>('[data-computer-chat]')];
    expect(document.querySelector('[data-computer-id]')?.getAttribute('data-computer-id')).toBe('free');
    expect(actions().map((button) => button.dataset.computerChat)).toEqual(['qwen-0-8b']);
    expect(document.querySelector('[data-computer-id="requester-only"]')).toBeNull();
    await userEvent.click(actions()[0]!);
    expect(onChatModel).toHaveBeenCalledWith('qwen-0-8b');
    expect(screen.queryByRole('dialog')).toBeNull();
    await userEvent.click(document.querySelector('[data-quiet-computers]') as HTMLElement);
    expect(document.querySelector('[data-computer-id="requester-only"]')).not.toBeNull();
    expect(actions()).toHaveLength(1);
    act(() => fixture.set({ models: catalog.map((model: object) => ({ ...model, reachableProviderIds: [] })) }));
    await waitFor(() => expect(actions()).toHaveLength(0));
    expect(onChatModel).toHaveBeenCalledOnce();
    services.dispose();
  });

  it('keeps a prepared stage out of the list of whole models that can answer a chat', () => {
    const stage = { transportId: 'free', available: true, description: {
      phase: 'ready', index: 0, offer: { id: 'qwen-0-8b', identity: IDENTITY },
    } };
    const view = projectComputers({ ...state, network: { ...state.network, partitionPeers: [stage] } });
    expect(view.peers.find((row) => row.id === 'free')).toMatchObject({ folded: true, chatSelectionId: null });
  });

  it('keeps an exact filtered variant and never substitutes another choice on the same computer', () => {
    const variant = { ...catalog[0], selectionId: 'qwen-0-8b/adapter', adapters: [{ identity: OTHER }] };
    const filter = { providerIds: ['free'], label: 'Variant', selectionId: variant.selectionId };
    const choices = projectComputers({ ...state, models: [...catalog, variant] }, { filter });
    expect(choices.peers.map((row) => row.chatSelectionId)).toEqual([variant.selectionId]);
    expect(projectComputers(state, { filter }).peers[0]?.chatSelectionId).toBeNull();
  });

  it('shows reachability without another model\'s readiness or exclusion reasons', async () => {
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
    expect(within(details).getByText('Reachable')).toBeTruthy();
    expect(within(details).queryByText(/^Ready for/)).toBeNull();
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
    await chooseTab('contribute');
    const section = document.querySelector('[data-this-computer]') as HTMLElement;
    expect((document.querySelector('[data-production-device]') as HTMLDetailsElement).open).toBe(false);
    const summary = section.querySelector('[data-contribution-summary]')?.textContent;
    expect(summary).toContain('120');
    expect(summary).toContain('45');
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
    await userEvent.click(within(dialog).getByRole('button', { name: 'Connect' }));
    expect((within(dialog).getByRole('button', { name: 'Waiting for approval…' }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => approve({ hostLabel: 'Studio' }));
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
    expect(signal?.aborted).toBe(false);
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
    await chooseTab('devices');
    await userEvent.click(document.querySelector('[data-owner-pairing] summary') as HTMLElement);
    const link = `https://replo.id/#${new URLSearchParams({ pair: 'B'.repeat(24), host: `peer:${'a'.repeat(24)}`, name: 'Studio' })}`;
    await userEvent.type(screen.getByLabelText('Pairing link'), link);
    await userEvent.click(screen.getByRole('button', { name: 'Connect' }));
    await act(async () => approve({ hostLabel: 'Studio' }));
    expect(fixture.chat.ownerPairing.pair).toHaveBeenCalledOnce();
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
        ? { available: true, signedIn: false, busy: false, error: '', keyId: '', keyFingerprint: '', account: null, pairing: null }
        : { available: true, signedIn: true, busy: false, error: '', keyId: `key:${current.repeat(24)}`, keyFingerprint: current === 'a' ? 'AAAA-AAAA' : 'BBBB-BBBB', account: accounts[current], pairing: null }),
      createAccount: vi.fn(async () => undefined),
      previewKey: vi.fn(async () => ({ keyId: 'key:bbbbbbbbbbbbbbbbbbbbbbbb', fingerprint: 'BBBB-BBBB' })),
      exportKey: vi.fn(async () => ({ schema: 'reploid.account-key/v1', keyId: 'key:aaaaaaaaaaaaaaaaaaaaaaaa', fingerprint: 'AAAA-AAAA' })),
      importKey: vi.fn(async () => ({ keyId: 'key:bbbbbbbbbbbbbbbbbbbbbbbb', fingerprint: 'BBBB-BBBB' })),
      startPairing: vi.fn(), confirmPairing: vi.fn(),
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

  it('offers local account-key setup with invite validation and key restore, without Google sign-in', async () => {
    const { fleetAccount } = makeFleetHarness();
    const freshKey = {
      ...fleetAccount,
      state: () => ({
        available: true,
        signedIn: true,
        keyId: 'key:111122223333444455556666',
        keyFingerprint: '1111-2222',
        client: { accountCreation: 'invite', authMode: 'reploid-root-key' }
      })
    };
    const fixture = fixtureHost();
    const services = mountPanel({ chat: { ...fixture.chat, fleetAccount: freshKey } });
    await chooseTab('devices');
    expect(document.querySelector('[data-fleet-sign-in-google]')).toBeNull();
    expect(document.querySelector('[data-fleet-verify]')).toBeNull();
    expect(document.querySelector('[data-fleet-account-status]')?.textContent).toContain('1111-2222');
    expect(document.querySelector('[data-fleet-key-id]')?.textContent).toContain('key:111122223333444455556666');

    const disclosure = document.querySelector('[data-fleet-invite-disclosure]') as HTMLDetailsElement;
    expect(disclosure.open).toBe(false);
    await userEvent.click(disclosure.querySelector('summary')!);
    const field = disclosure.querySelector('[data-fleet-invite]') as HTMLInputElement;
    const create = disclosure.querySelector('[data-fleet-create]') as HTMLButtonElement;
    await userEvent.type(field, '1234-');
    expect(create.disabled).toBe(true);
    await userEvent.type(field, '5678');
    expect(create.disabled).toBe(false);
    await userEvent.click(create);
    expect(freshKey.createAccount).toHaveBeenCalledWith('1234-5678');

    const restore = document.querySelector('[data-fleet-restore-disclosure]') as HTMLDetailsElement;
    await userEvent.click(restore.querySelector('summary')!);
    const keyInput = restore.querySelector('[data-fleet-key-input]') as HTMLTextAreaElement;
    const restoreBtn = restore.querySelector('[data-fleet-restore-key]') as HTMLButtonElement;
    expect(restoreBtn.disabled).toBe(true);
    await userEvent.click(keyInput);
    await userEvent.paste('{"schema":"reploid.account-key/v1"}');
    expect(restoreBtn.disabled).toBe(false);
    await userEvent.click(restoreBtn);
    // Replacing a different active keyId requires explicit confirmation after preview.
    expect(freshKey.previewKey).toHaveBeenCalledWith('{"schema":"reploid.account-key/v1"}');
    expect(freshKey.importKey).not.toHaveBeenCalled();
    const confirmRestore = await waitFor(() => {
      const btn = restore.querySelector('[data-fleet-confirm-restore]') as HTMLButtonElement | null;
      expect(btn).not.toBeNull();
      return btn!;
    });
    expect(restore.textContent).toContain('1111-2222');
    expect(restore.textContent).toContain('BBBB-BBBB');
    await userEvent.click(confirmRestore);
    expect(freshKey.importKey).toHaveBeenCalledWith('{"schema":"reploid.account-key/v1"}', {
      expectedCurrentKeyId: 'key:111122223333444455556666',
      allowOverwriteUnknown: false
    });
    services.dispose();
  });

  it('requires explicit restore confirmation when current key is unknown after storage failure or collides on 8-char fingerprint', async () => {
    const { fleetAccount } = makeFleetHarness();
    const brokenStorage = {
      ...fleetAccount,
      state: () => ({
        available: true,
        signedIn: false,
        keyId: '',
        keyFingerprint: '',
        error: 'Stored account key record is unreadable',
        client: { accountCreation: 'invite', authMode: 'reploid-root-key' }
      })
    };
    const fixture = fixtureHost();
    const services = mountPanel({ chat: { ...fixture.chat, fleetAccount: brokenStorage } });
    await chooseTab('devices');
    const restore = document.querySelector('[data-fleet-restore-disclosure]') as HTMLDetailsElement;
    await userEvent.click(restore.querySelector('summary')!);
    await userEvent.click(restore.querySelector('[data-fleet-key-input]') as HTMLTextAreaElement);
    await userEvent.paste('{"schema":"reploid.account-key/v1"}');
    await userEvent.click(restore.querySelector('[data-fleet-restore-key]') as HTMLButtonElement);
    expect(brokenStorage.importKey).not.toHaveBeenCalled();
    const confirmBtn = await waitFor(() => {
      const btn = restore.querySelector('[data-fleet-confirm-restore]') as HTMLButtonElement | null;
      expect(btn).not.toBeNull();
      return btn!;
    });
    await userEvent.click(confirmBtn);
    expect(brokenStorage.importKey).toHaveBeenCalledWith('{"schema":"reploid.account-key/v1"}', {
      expectedCurrentKeyId: null,
      allowOverwriteUnknown: true
    });
    services.dispose();
    document.body.innerHTML = '';

    // Same 8-character fingerprint but different full keyId still requires confirmation and displays full key IDs.
    const sameFp = {
      ...fleetAccount,
      previewKey: vi.fn(async () => ({ keyId: 'key:111122229999999999999999', fingerprint: '1111-2222' })),
      importKey: vi.fn(async () => ({ keyId: 'key:111122229999999999999999', fingerprint: '1111-2222' })),
      state: () => ({
        available: true,
        signedIn: true,
        keyId: 'key:111122223333444455556666',
        keyFingerprint: '1111-2222',
        client: { accountCreation: 'invite', authMode: 'reploid-root-key' }
      })
    };
    const services2 = mountPanel({ chat: { ...fixture.chat, fleetAccount: sameFp } });
    await chooseTab('devices');
    const restore2 = document.querySelector('[data-fleet-restore-disclosure]') as HTMLDetailsElement;
    await userEvent.click(restore2.querySelector('summary')!);
    await userEvent.click(restore2.querySelector('[data-fleet-key-input]') as HTMLTextAreaElement);
    await userEvent.paste('{"schema":"reploid.account-key/v1"}');
    await userEvent.click(restore2.querySelector('[data-fleet-restore-key]') as HTMLButtonElement);
    expect(sameFp.importKey).not.toHaveBeenCalled();
    await waitFor(() => expect(restore2.querySelector('[data-fleet-confirm-restore]')).not.toBeNull());
    expect(restore2.textContent).toContain('key:111122223333444455556666');
    expect(restore2.textContent).toContain('key:111122229999999999999999');
    services2.dispose();
  });

  it('lets an existing unverified account redeem an invite code from Details', async () => {
    const { fleetAccount } = makeFleetHarness();
    const unverified = {
      ...fleetAccount,
      state: () => ({
        available: true,
        signedIn: true,
        keyId: 'key:111122223333444455556666',
        keyFingerprint: '1111-2222',
        account: { account: { id: 'acct-u', verified: false }, credits: { balance: 0, held: 0, available: 0, debtLimit: 0, spendable: 0 }, computers: [] }
      })
    };
    const fixture = fixtureHost();
    const services = mountPanel({ chat: { ...fixture.chat, fleetAccount: unverified } });
    await chooseTab('devices');
    await userEvent.click(within(document.querySelector('[data-fleet-activity-section]') as HTMLElement).getByText('Details'));
    const redeem = document.querySelector('[data-fleet-redeem-disclosure]') as HTMLDetailsElement;
    expect(redeem).not.toBeNull();
    await userEvent.click(redeem.querySelector('summary')!);
    await userEvent.type(redeem.querySelector('[data-fleet-redeem-invite]') as HTMLInputElement, '7KQ2-M9XD');
    await userEvent.click(redeem.querySelector('[data-fleet-redeem-btn]') as HTMLButtonElement);
    expect(unverified.createAccount).toHaveBeenCalledWith('7KQ2-M9XD');
    services.dispose();
  });

  it('offers Earn with this browser on the account, shows its one status line and this browser in the list', async () => {
    const { fleetAccount } = makeFleetHarness();
    const earnWithThisBrowser = vi.fn(async () => undefined);
    let browserComputerId = '';
    const account = {
      ...fleetAccount, earnWithThisBrowser,
      state: () => ({
        available: true, signedIn: true, busy: false, error: '', keyId: 'key:111122223333444455556666', keyFingerprint: '1111-2222', browserComputerId,
        account: { account: { id: 'acct-e' }, credits: { balance: 0, held: 0, available: 0, debtLimit: 0, spendable: 0 },
          computers: browserComputerId ? [{ participantId: browserComputerId, name: 'This browser', fingerprint: '5C0E-CD2F' }] : [] }
      })
    };
    const fixture = fixtureHost({ network: { consumer: { connectionState: 'connected', peers: [] }, earning: { enabled: false, phase: 'off', error: '' } } });
    const services = mountPanel({ chat: { ...fixture.chat, fleetAccount: account } });
    await chooseTab('devices');
    const control = () => document.querySelector('[data-fleet-earn] [role="switch"]') as HTMLButtonElement;
    expect(document.querySelector('[data-fleet-earn]')?.textContent).toBe('Earn with this browser');
    expect(control().getAttribute('aria-checked')).toBe('false');
    await userEvent.click(control());
    expect(earnWithThisBrowser).toHaveBeenCalledExactlyOnceWith(true);

    // The host enrolled this browser and its serving code reports the credited connection.
    browserComputerId = 'peer:5c0ecd2fd5fd8a105a4f8068';
    act(() => fixture.set({ network: { consumer: { connectionState: 'connected', peers: [] }, earning: { enabled: true, phase: 'earning', error: '' } } }));
    await waitFor(() => expect(control().getAttribute('aria-checked')).toBe('true'));
    expect(document.querySelector('[data-fleet-earn]')?.textContent).toContain('Earning when this browser answers');
    expect(document.querySelector('[data-fleet-computers]')?.textContent).toContain('Earning · 5C0E-CD2F');
    await userEvent.click(control());
    expect(earnWithThisBrowser).toHaveBeenLastCalledWith(false);
    services.dispose();
  });

  it('tracks live participant-specific P2P and private-host status without overstating shared rows or unobserved computers', async () => {
    const reqId = 'peer:111111111111111111111111';
    const siblingId = 'peer:444444444444444444444444';
    const meshId = 'peer:222222222222222222222222';
    const soloPrivateId = 'peer:555555555555555555555555';
    const unobservedId = 'peer:333333333333333333333333';
    const port = {
      state: () => ({
        available: true,
        signedIn: true,
        keyId: 'key:aaaaaaaaaaaaaaaaaaaaaaaa',
        keyFingerprint: 'AAAA-AAAA',
        account: {
          account: { id: 'acct-1', verified: true },
          credits: { balance: 10, held: 0, available: 10, debtLimit: 40 },
          computers: [
            { participantId: reqId, fingerprint: '1111-1111', name: 'Studio', grant: { schema: 'reploid.account-computer-grant/v1' } },
            { participantId: siblingId, fingerprint: '4444-4444', name: 'Powered Off Sibling' },
            { participantId: meshId, fingerprint: '2222-2222', name: 'Laptop' },
            { participantId: soloPrivateId, fingerprint: '5555-5555', name: 'Solo Box' },
            { participantId: unobservedId, fingerprint: '3333-3333', name: 'Backup' }
          ]
        }
      })
    };
    const projected = projectFleetAccount(port, {
      models: [{ id: 'qwen-0-8b', name: 'Qwen 3.5 0.8B', identity: 'sha256:model1' }],
      privateComputers: {
        connected: true,
        requester: { id: 'c1', participantId: reqId },
        models: [{ id: 'qwen-0-8b', name: 'Qwen 3.5 0.8B', identity: 'sha256:model1' }],
        computers: [
          { id: 'c1', online: true, requester: true, participantIds: [reqId, siblingId], observedParticipantId: reqId, resident: { modelIdentity: 'sha256:model1' }, activeRequests: 2 },
          { id: 'c2', online: true, requester: false, participantIds: [soloPrivateId], observedParticipantId: soloPrivateId, resident: { modelIdentity: 'sha256:model1' }, activeRequests: 1 },
          { id: 'c3', online: true, requester: false, participantIds: [unobservedId], resident: { modelIdentity: 'sha256:model1' }, activeRequests: 1 }
        ]
      },
      network: {
        connections: [{ id: 'p2', phase: 'connected', channelState: 'open', iceState: 'connected', attemptId: 'try-p2' }],
        consumer: {
          connectionState: 'connected',
          peers: [{ peerId: 'p2', identityVerified: true, participantId: meshId, attemptId: 'try-p2', readiness: 'ready', model: 'qwen-0-8b', modelIdentity: 'sha256:model1' }]
        }
      }
    });
    expect(projected.available).toBe(true);
    if (!projected.available) return;
    expect(projected.computers).toEqual([
      { id: reqId, name: 'Studio', status: 'Connected · requester · 1111-1111', online: true, hasGrant: true, removable: true },
      { id: siblingId, name: 'Powered Off Sibling', status: '4444-4444 · Not observed', online: false, hasGrant: false, removable: true },
      { id: meshId, name: 'Laptop', status: 'Online · Qwen 3.5 0.8B · 2222-2222', online: true, hasGrant: false, removable: true },
      { id: soloPrivateId, name: 'Solo Box', status: 'Online · Qwen 3.5 0.8B · 5555-5555', online: true, hasGrant: false, removable: true },
      { id: unobservedId, name: 'Backup', status: '3333-3333 · Not observed', online: false, hasGrant: false, removable: true }
    ]);

    // Aggregate activeRequests in projectPrivateComputers reports 'Active' rather than claiming 'Serving'.
    const { projectPrivateComputers } = await import('../../apps/poolday/host/decisions/computers.js');
    const priv = projectPrivateComputers({
      connected: true,
      requester: { id: 'c1', name: 'Studio' },
      models: [{ id: 'qwen-0-8b', name: 'Qwen 3.5 0.8B', identity: 'sha256:model1' }],
      computers: [{ id: 'c2', name: 'Solo Box', online: true, resident: { modelIdentity: 'sha256:model1' }, activeRequests: 1 }]
    });
    expect(priv.available && priv.computers[0].status).toBe('Active');
  });

  it('clears stale FleetAccount activity across account switch and ignores late responses', async () => {
    const h = makeFleetHarness();
    const fixture = fixtureHost();
    (fixture.chat as Record<string, unknown>).fleetAccount = h.fleetAccount;
    const services = mountPanel(fixture.host);
    await chooseTab('devices');
    await flushFrame();

    await userEvent.click(within(document.querySelector('[data-fleet-activity-section]') as HTMLElement).getByText('Details'));
    await act(async () => h.resolveA({ entries: [h.entry('req-a-1', 15)] }));
    expect(document.querySelector('[data-fleet-activity-section]')?.textContent).toContain('Earned 15 credits');

    h.setCurrent('b');
    act(() => fixture.set({}));
    await waitFor(() => expect(document.querySelector('[data-fleet-activity-section]')?.textContent).not.toContain('Earned 15 credits'));
    await flushFrame();

    await userEvent.click(within(document.querySelector('[data-fleet-activity-section]') as HTMLElement).getByText('Details'));
    await act(async () => h.resolveB({ entries: [h.entry('req-b-1', -4)] }));
    expect(document.querySelector('[data-fleet-activity-section]')?.textContent).toContain('Spent 4 credits');

    h.setCurrent('a');
    act(() => fixture.set({}));
    await flushFrame();
    await waitFor(() => expect(document.querySelector('[data-fleet-activity-section]')).not.toBeNull());
    await userEvent.click(within(document.querySelector('[data-fleet-activity-section]') as HTMLElement).getByText('Details'));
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
    await chooseTab('devices');
    await flushFrame();

    // The number is read without opening Details.
    expect(within(document.querySelector('[data-private-account]') as HTMLElement).getByText('Details')).toBeTruthy();
    await waitFor(() => expect(h.accounts).toHaveBeenCalledTimes(1));

    vi.useFakeTimers();
    await act(async () => {
      h.pending.shift()?.resolve({ accounts: [{ id: 'host-a', name: 'Host A', balance: 42, held: 0, available: 42 }] });
      await Promise.resolve();
    });
    expect(document.querySelector('[data-private-own-account]')?.textContent).toBe('Available credits42');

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
  it('shows desktop pairing on the devices tab without enabling technical details', async () => {
    localStorage.clear();
    mountPanel(fixtureHost().host);
    await chooseTab('devices');
    expect(document.querySelector('[data-owner-pairing]')).not.toBeNull();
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
