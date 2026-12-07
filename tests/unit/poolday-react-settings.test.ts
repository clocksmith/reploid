// @vitest-environment happy-dom
// Settings and Conversation details on the React shell: the host's own wording through
// apps/poolday/host/decisions, and the screens' effects through their ports. No host runs here.
import { cleanup, render, screen, within } from '@reploid/poolday-dom/testing';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PooldayRoot } from '@reploid/poolday-ui';
import { createWorkspaceNavigation, createDrawerDestinations } from '../../apps/poolday-ui/src/app/WorkspaceNavigation';
import { technicalDetailsPreference } from '../../apps/poolday/host/decisions/display-preferences.js';
import { ModelsPage } from '../../apps/poolday-ui/src/features/models/presentation/ModelsPage';
import { createModelsServices } from '../../apps/poolday-ui/src/features/models/infrastructure/hostModels';
import { SettingsPanel } from '../../apps/poolday-ui/src/features/settings/presentation/SettingsPanel';
import type { AppearancePort, SettingsServices, SettingsSnapshot, Store } from '../../apps/poolday-ui/src/features/settings/domain/services';
import { ConversationDetailsPanel } from '../../apps/poolday-ui/src/features/details/presentation/ConversationDetailsPanel';
import { createDetailsServices } from '../../apps/poolday-ui/src/features/details/infrastructure/hostDetails';
import { createSettingsServices } from '../../apps/poolday-ui/src/features/settings/infrastructure/hostSettings';
import {
  WEB_SETTINGS, changesAwaitingReview, projectCreditAccount, projectFileSharing, projectRoutePreference, projectSignIn, projectWebSearch, remoteAnswersText,
} from '../../apps/poolday/host/decisions/settings.js';
import { projectConversationDetails } from '../../apps/poolday/host/decisions/conversation-details.js';

afterEach(cleanup);

const fixed = <T,>(value: T): Store<T> => ({ getState: () => value, subscribe: () => () => undefined });

function appearanceStore(): AppearancePort & { choice: string } {
  const port = { choices: ['system', 'light', 'dark'] as const, choice: 'system' as 'system' | 'light' | 'dark', getChoice: () => port.choice, setChoice: vi.fn((next: 'system' | 'light' | 'dark') => { port.choice = next; listeners.forEach((listener) => listener()); }),
    subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); } };
  const listeners = new Set<() => void>();
  return port;
}

function services(overrides: Partial<SettingsServices> = {}, snapshot: Partial<SettingsSnapshot> = {}): SettingsServices {
  return {
    choices: WEB_SETTINGS,
    technicalDetails: technicalDetailsPreference,
    snapshot: fixed<SettingsSnapshot>({
      defaultFileMode: 'cached-only',
      routePreference: projectRoutePreference({ remoteAnswersEnabled: false }, { setRoutePreference() {}, getRoutePreference: () => 'balanced' }),
      storageSummary: 'No downloaded models',
      automaticDownloads: true,
      remoteAnswers: { enabled: false, status: remoteAnswersText({ remoteAnswersEnabled: false }) },
      fileSharing: (selection) => projectFileSharing({ models: [{ id: 'a', name: 'Model A', identity: 'id-a' }], network: {files: {enabled: true}} }, selection),
      ...snapshot,
    }),
    setRoutePreference: vi.fn(),
    setRemoteAnswersEnabled: vi.fn(async () => undefined),
    setFileSharing: vi.fn(async () => undefined),
    setAutomaticDownloads: vi.fn(async () => undefined),
    downloadFiles: vi.fn(async () => undefined),
    storage: null,
    localData: null,
    creditAccount: Promise.resolve(null),
    webSearch: null,
    ...overrides,
  };
}

const renderPanel = (svc: SettingsServices, appearance = appearanceStore()) =>
  render((scope) => PooldayRoot({ children: SettingsPanel({ services: svc, appearance }, scope) }));

describe('Settings decisions keep the vanilla wording', () => {
  it('says why the answer preference is off and offers Network answers', () => {
    const off = projectRoutePreference({ remoteAnswersEnabled: false }, { setRoutePreference() {}, getRoutePreference: () => 'faster' });
    expect(off.reason).toBe('Network answers are off.');
    expect(off.fix?.label).toBe('Network answers');
    expect(off.options.every((option: { disabled: boolean }) => option.disabled)).toBe(true);
    expect(off.options.find((option: { checked: boolean }) => option.checked)?.value).toBe('faster');
    const fixedPage = projectRoutePreference({ remoteAnswersEnabled: true }, {});
    expect(fixedPage.reason).toBe('Answer priority is unavailable on this page.');
  });

  it('projects file sharing, fixes its mode while sharing and builds the request', () => {
    const state = { models: [{ id: 'a', name: 'A', localCached: true }, { id: 'b', name: 'B', identity: 'id-b' }], network: { files: { sharing: true, limits: { storedBytes: 2 ** 31, supplyBytes: 2 ** 32 } } } };
    const view = projectFileSharing(state, { modelId: 'b', mode: 'bounded-acquisition', allowance: '64' });
    expect(view.status).toBe('Sharing');
    expect(view.modelId).toBe('b');
    expect(view.modelDisabled).toBe(true);
    expect(view.modes.every((mode: { disabled: boolean }) => mode.disabled)).toBe(true);
    expect(view.limits).toBe('Store up to 2 GiB · Send up to 4 GiB');
    expect(view.download).toBeNull();
    const selection = {modelId: 'b', mode: 'bounded-acquisition', allowance: '64'} as const;
    const fresh = {...state, network: {files: {enabled: true, sharing: false}}};
    expect(projectFileSharing(fresh, selection).download).toMatchObject({modelId: 'b', downloadBytes: 64 * 1048576});
    for (const changes of [{paused: true}, {files: {enabled: false}}]) {
      expect(projectFileSharing({...fresh, network: {...fresh.network, ...changes}}, selection).download).toBeNull();
    }
    expect(projectFileSharing(fresh, {...selection, modelId: 'missing'}).download).toBeNull();
  });

  it('keeps download estimates separate from the committed allowance and the device storage limit', () => {
    const mib = 1048576;
    const state = { models: [{ id: 'a', name: 'Model A', identity: 'base-id' }], network: { files: {
      enabled: true, seedingBytes: { a: 256 * mib }, limits: { storedBytes: 512 * mib, supplyBytes: 1024 * mib, maxDownloadBytes: 512 * mib }
    } } };
    expect(projectFileSharing(state, { mode: 'full-model' })).toMatchObject({ modelId: null, download: null });
    const selection = { mode: 'full-model', modelId: 'a', allowance: '64' } as const;
    const draft = projectFileSharing(state, selection);
    expect(draft).toMatchObject({ suggestedAllowance: 256, allowance: '64', allowanceMax: 512, download: { downloadBytes: 64 * mib } });
    expect(draft.limits).toContain('Full model: 256 MiB. Cached files are reused.');
    expect(projectFileSharing(state, { ...selection, allowance: '513' }).downloadIssue).toContain('1 to 512 MiB');
    const budget = { maxBytes: 32 * mib, reservedBytes: mib };
    const sharing = { ...state, network: { files: { ...state.network.files, acquisitionBudget: budget, sharing: true, mode: 'full-model', model: state.models[0] } } };
    expect(projectFileSharing(sharing, {})).toMatchObject({ modelId: 'a', mode: 'full-model', allowance: '32', allowanceDisabled: true, suggestedAllowance: null, download: null });
    state.network.files.limits.storedBytes = 128 * mib;
    expect(projectFileSharing(state, selection)).toMatchObject({ suggestedAllowance: null, download: null, downloadIssue: expect.stringContaining('exceeds the storage limit') });
  });

  it('counts only the changes that wait for approval', () => {
    expect(changesAwaitingReview([{ status: 'awaiting-approval' }, { status: 'adopted' }, { status: 'awaiting-approval' }, {}])).toBe(2);
    expect(changesAwaitingReview(null)).toBe(0);
  });

  it('words credits, sign-in and web search as the vanilla panels do', () => {
    const account = projectCreditAccount({ phase: 'ready', balance: { available: 1200, held: 30 }, topUps: [{ topUpId: 't1', price: { amountMinor: 500, currency: 'USD' } }],
      journal: [{ type: 'charge', amount: 12, at: '2026-11-25T10:00:00.000Z' }], spendingLimit: null, lastQuote: { maxCharge: 40, accepted: false } });
    expect(account.balance).toBe('Balance: 1,200 credits · 30 held for answers in progress');
    expect(account.topUps).toEqual([{ id: 't1', label: 'Top up 5.00 USD' }]);
    expect(account.quote).toBe('Last quote: up to 40 credits. Not sent: no spending limit is set.');
    expect(account.journal[0].text).toMatch(/^Charged for an answer −12 credits · /);
    expect(projectSignIn({ phase: 'signed_in', email: 'a@example.test' }).summary).toBe('Signed in as a@example.test.');
    expect(projectSignIn({ phase: 'unavailable' }).formShown).toBe(false);
    const search = projectWebSearch({ enabled: false, url: '', tool: '', hasToken: false, status: {} }, null);
    expect(search).toMatchObject({ disabled: true, reason: 'No search service is available. Add a search server to turn this on.', fix: 'Add server' });
  });
});

describe('Settings drawer', () => {
  it('applies appearance at once and keeps the stable theme hooks', async () => {
    const appearance = appearanceStore();
    const { container } = renderPanel(services(), appearance);
    await userEvent.click(within(container.querySelector('[data-pool-theme-choice=dark]') as HTMLElement).getByRole('radio'));
    expect(appearance.setChoice).toHaveBeenCalledWith('dark');
    expect((container.querySelector('[data-pool-theme-choice=dark] input') as HTMLInputElement).checked).toBe(true);
  });

  it('opens Advanced from the answer preference fix, where Network answers is', async () => {
    const svc = services();
    const { container } = renderPanel(svc);
    const advanced = container.querySelector('[data-settings-advanced]') as HTMLDetailsElement;
    expect(advanced.open).toBe(false);
    await userEvent.click(screen.getByRole('button', { name: 'Network answers' }));
    expect((container.querySelector('[data-settings-advanced]') as HTMLDetailsElement).open).toBe(true);
    await userEvent.click(screen.getByRole('switch', { name: WEB_SETTINGS.networkAnswers.label }));
    expect(svc.setRemoteAnswersEnabled).toHaveBeenCalledWith(true);
  });

  it('changes automatic downloads in Storage independently of sharing or manual transfers', async () => {
    const svc = services();
    const { container } = renderPanel(svc);
    const storage = within(container.querySelector('[data-settings-storage]') as HTMLElement);
    const toggle = storage.getByRole('switch', { name: WEB_SETTINGS.automaticDownloads.label });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    await userEvent.click(toggle);
    expect(svc.setAutomaticDownloads).toHaveBeenCalledWith(false);
    expect(svc.setFileSharing).not.toHaveBeenCalled();
    expect(svc.downloadFiles).not.toHaveBeenCalled();
  });

  it('shares only cached files on toggle and downloads only the reviewed model and allowance', async () => {
    const svc = services();
    renderPanel(svc);
    const sharing = screen.getByRole('switch', {name: 'Share model files'});
    await userEvent.click(screen.getByText('Download options'));
    expect(screen.queryByRole('button', { name: 'Choose model' })).toBeNull();
    for (const [label, mode] of [['Download within a limit', 'bounded-acquisition'], ['Download the full model', 'full-model']]) {
      await userEvent.click(screen.getByRole('radio', {name: label}));
      if (mode === 'bounded-acquisition') {
        expect((screen.getByRole('button', {name: 'Review download'}) as HTMLButtonElement).disabled).toBe(true);
        await userEvent.click(screen.getByRole('button', {name: 'Choose model'}));
        await userEvent.click(within(screen.getByRole('dialog', {name: 'Choose model'})).getByRole('radio', {name: 'Model A'}));
      }
      const allowance = screen.getByRole('spinbutton', {name: WEB_SETTINGS.downloadAllowance.label});
      await userEvent.clear(allowance);
      await userEvent.type(allowance, '64');
      await userEvent.click(sharing);
      expect(svc.setFileSharing).toHaveBeenCalledWith(false);
      expect(svc.downloadFiles).not.toHaveBeenCalled();
      await userEvent.click(screen.getByRole('button', {name: 'Review download'}));
      const dialog = screen.getByRole('dialog', {name: 'Review download'});
      expect(dialog.textContent).toContain('Model A');
      expect(dialog.textContent).toContain('Download limit: 64 MiB total');
      await userEvent.click(within(dialog).getByRole('button', {name: 'Cancel'}));
      expect(svc.downloadFiles).not.toHaveBeenCalled();
      await userEvent.click(screen.getByRole('button', {name: 'Review download'}));
      await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', {name: mode === 'full-model' ? 'Download model' : 'Allow downloads'}));
      expect(svc.downloadFiles).toHaveBeenCalledWith({modelId: 'a', modelIdentity: 'id-a', downloadKey: JSON.stringify(['a', 'id-a']), name: 'Model A', mode, downloadBytes: 64 * 1048576, limitLabel: '64 MiB'});
      vi.mocked(svc.downloadFiles).mockClear();
    }
  });

  it('offers the full model size as an explicit draft edit and charges nothing until confirmation', async () => {
    const state = { models: [{ id: 'a', name: 'Model A', identity: 'id-a' }], network: { files: { enabled: true, seedingBytes: { a: 300 * 1048576 } } } };
    const svc = services({}, { fileSharing: selection => projectFileSharing(state, selection) });
    renderPanel(svc);
    await userEvent.click(screen.getByText('Download options'));
    await userEvent.click(screen.getByRole('radio', { name: 'Download the full model' }));
    await userEvent.click(screen.getByRole('button', { name: 'Choose model' }));
    await userEvent.click(screen.getByRole('radio', { name: 'Model A' }));
    const allowance = screen.getByRole('spinbutton', { name: WEB_SETTINGS.downloadAllowance.label }) as HTMLInputElement;
    expect(allowance.value).toBe(String(WEB_SETTINGS.downloadAllowance.defaultValue));
    await userEvent.click(screen.getByRole('button', { name: 'Use 300 MiB for the full model' }));
    expect(allowance.value).toBe('300');
    expect(svc.downloadFiles).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Review download' }));
    expect(screen.getByRole('dialog', { name: 'Review download' }).textContent).toContain('Download limit: 300 MiB total');
    expect(svc.downloadFiles).not.toHaveBeenCalled();
  });

  it('rejects a download when its model, allowance or sharing preference changed after review', async () => {
    const setFileSharing = vi.fn();
    const state = { models: [{ id: 'model', identity: 'v1' }], network: { files: { enabled: true, acquisitionBudget: {maxBytes: 1048576, reservedBytes: 0} } } };
    const session = { getState: () => state, setFileSharing, subscribe: () => () => {} };
    const services = createSettingsServices({host: {chat: session}});
    const selection = {modelId: 'model', mode: 'bounded-acquisition', allowance: '1'} as const;
    const approval = projectFileSharing(state, selection).download!;
    Object.assign(state.models[0], {adapters: [{identity: 'new-adapter'}]});
    await expect(services.downloadFiles(approval)).rejects.toThrow();
    Object.assign(state.models[0], {adapters: []});
    state.models[0].identity = 'v2';
    await expect(services.downloadFiles(approval)).rejects.toThrow();
    state.models[0].identity = 'v1';
    state.network.files.acquisitionBudget.maxBytes *= 2;
    await expect(services.downloadFiles(approval)).rejects.toThrow();
    state.network.files.acquisitionBudget.maxBytes = 1048576;
    state.network.files.enabled = false;
    await expect(services.downloadFiles(approval)).rejects.toThrow();
    expect(setFileSharing).not.toHaveBeenCalled();
    services.dispose();
  });

  it('measures stored downloads and removes one only after confirmation', async () => {
    const rows = [{ id: 'm1', name: 'Model one', label: 'Model one · 1.5 MiB' }];
    const storage = { list: vi.fn(async () => [...rows]), remove: vi.fn(async (id: string) => { rows.splice(rows.findIndex((row) => row.id === id), 1); }) };
    const { container } = renderPanel(services({ storage }));
    expect(await screen.findByText('Model one · 1.5 MiB')).toBeTruthy();
    expect(container.querySelector('[data-storage-status]')?.textContent).toBe('1 stored model');
    await userEvent.click(screen.getByRole('button', { name: /^Remove .+ download$/ }));
    expect(storage.remove).not.toHaveBeenCalled();
    const dialog = container.querySelector('[data-storage-dialog]') as HTMLDialogElement;
    await userEvent.click(within(dialog).getByRole('button', { name: 'Remove download' }));
    expect(storage.remove).toHaveBeenCalledWith('m1');
    await vi.waitFor(() => expect(container.querySelector('[data-storage-status]')?.textContent).toBe('No downloaded models.'));
  });

  it('imports data only after showing what it adds', async () => {
    const apply = vi.fn(() => 'Imported 2 conversations, 0 computer names and 0 blocked computers.');
    const localData = { exportFile: vi.fn(() => 'Exported 3 conversations.'), plan: vi.fn(async () => ({ summary: 'Adds 2 conversations.', empty: false, apply })) };
    const { container } = renderPanel(services({ localData }));
    await userEvent.click(screen.getByRole('button', { name: /Export my data/ }));
    expect(container.querySelector('[data-data-status]')?.textContent).toBe('Exported 3 conversations.');
    const input = container.querySelector('[data-data-file]') as HTMLInputElement;
    await userEvent.upload(input, new File(['{}'], 'export.json', { type: 'application/json' }));
    await vi.waitFor(() => expect(container.querySelector('[data-data-summary]')?.textContent).toBe('Adds 2 conversations.'));
    expect(apply).not.toHaveBeenCalled();
    await userEvent.click(within(container.querySelector('[data-data-dialog]') as HTMLElement).getByRole('button', { name: 'Import' }));
    expect(container.querySelector('[data-data-status]')?.textContent).toBe('Imported 2 conversations, 0 computer names and 0 blocked computers.');
  });

  it.each(['desktop', 'phone'])('puts apps in %s navigation and reads the change count only when opened', async layout => {
    const { container: settings } = renderPanel(services());
    expect(settings.querySelector('[data-pool-nav-id]')).toBeNull();
    const list = vi.fn(async () => [{ status: 'awaiting-approval' }, { status: 'awaiting-approval' }]);
    const props = { hrefOf: (view: string) => '/?view=' + view, press: vi.fn(), current: 'chat' as const };
    const host = { evolution: { list } };
    const { container } = render(scope => layout === 'desktop'
      ? createWorkspaceNavigation(scope, { ...props, phone: false }, host).element
      : [...createDrawerDestinations(props, scope, host).elements]);
    expect(list).not.toHaveBeenCalled();
    await userEvent.click(within(container).getByRole('button', { name: 'Apps' }));
    await vi.waitFor(() => expect(container.querySelector('[data-pool-changes]')?.getAttribute('aria-label')).toBe('Changes: 2 awaiting review'));
    expect([...container.querySelectorAll('[data-pool-nav-id]')].map(link => link.getAttribute('href')))
      .toEqual(['/models', '/improve', '/examples', '/experiments']);
  });

  it('saves the technical display default without requesting the release record', async () => {
    const key = WEB_SETTINGS.technicalDetails.storageKey;
    localStorage.removeItem(key);
    try {
      const build = vi.fn(async () => null);
      const panel = renderPanel(services({ build }));
      const choice = within(panel.container).getByRole('switch', { name: 'Show technical details' });
      expect(choice.getAttribute('aria-checked')).toBe('false');
      await userEvent.click(choice);
      expect(choice.getAttribute('aria-checked')).toBe('true');
      panel.unmount();
      const reopened = renderPanel(services({ build }));
      const model = { id: 'fixture', name: 'Fixture model', identity: 'sha256:' + 'a'.repeat(64), provider: 'doppler' };
      const models = createModelsServices({ host: { chat: { getState: () => ({ models: [model] }) } } }, { readSlug: () => model.id });
      const page = render(scope => {
        scope.onCleanup(models.dispose);
        return ModelsPage({ services: models }, scope);
      }).container;
      const details = within(page).getByText('Technical details').closest('details')!;
      expect(details.open).toBe(true);
      expect(within(details).getByText(model.identity)).toBeTruthy();
      await userEvent.click(within(reopened.container).getByRole('switch', { name: 'Show technical details' }));
      expect(details.open).toBe(false);
      await userEvent.click(within(details).getByText('Technical details'));
      expect(details.open).toBe(true);
      await userEvent.click(within(page).getByRole('button', { name: 'Vote for supply' }));
      expect(within(page).getByText('Technical details').closest('details')!.open).toBe(true);
      expect(localStorage.getItem(key)).toBe('false');
      expect(build).not.toHaveBeenCalled();
    } finally { localStorage.removeItem(key); }
  });

  it('adapts a host with only a chat session', () => {
    const chat = { getState: () => ({ remoteAnswersEnabled: true, models: [] }), subscribe: () => () => undefined };
    const svc = createSettingsServices({ host: { chat } });
    expect(svc.storage).toBeNull();
    expect(svc.webSearch).toBeNull();
    expect(svc.snapshot.getState().storageSummary).toBe('No downloaded models');
    expect(svc.engine?.integrity).toMatch(/^sha512-/);
  });
});

const completedThread = () => {
  const attempt = (id: string, prompt: number, output: number, totalMs: number) => ({ id, status: 'completed', createdAt: 1000, finishedAt: 1000 + totalMs,
    execution: { placement: 'local-webgpu', requesterId: 'me', completion: { promptTokenCount: prompt, generatedTokenCount: output },
      timing: { generatedTokenCount: output, totalMs, firstTokenMs: 250 } } });
  return { id: 't1', model: { id: 'm', name: 'Model', identity: 'sha256:x' }, messages: [{ id: 'u', role: 'user', content: 'Hi' }],
    attempts: [attempt('a1', 256, 768, 21700), attempt('a2', 45, 123, 3000)], grants: [] };
};

describe('Conversation details', () => {
  it('stays bound to a selected answer while later answers arrive', () => {
    const thread = completedThread();
    const state = { selectedId: 't1', activeThread: thread, threads: [thread], models: [{ id: 'm', identity: 'sha256:x', contextLength: 4096 }] };
    const last = projectConversationDetails(state, { inspected: null });
    expect(last.contextDetail).toContain('Last answer used 168 tokens');
    const selected = projectConversationDetails(state, { inspected: { threadId: 't1', attemptId: 'a1' } });
    expect(selected.contextDetail).toContain('Selected answer used 1,024 tokens');
    expect(selected.activity?.facts).toContainEqual(['First token', '0.25 s']);
    expect(selected.activity?.facts).toContainEqual(['Output tokens', '768']);
  });

  it('renders the inspected answer, its context and its download', async () => {
    const thread = { ...completedThread(), grants: [{ id: 'g1', revokedAt: null, recipient: 'peer' }] };
    let state: Record<string, unknown> = { selectedId: 't1', activeThread: thread, threads: [thread], models: [] };
    const listeners = new Set<(next: unknown) => void>();
    const chat = {
      getState: () => state,
      subscribe: (listener: (next: unknown) => void) => { listeners.add(listener); return () => listeners.delete(listener); },
      previewContextPrompt: () => ({ content: 'You are Reploid.', metadata: { enabled: true, maxWords: 16, wordCount: 3 } }),
      setContextPrompt: vi.fn(),
      revokeGrant: vi.fn(),
      exportConversation: vi.fn(() => '# Conversation'),
    };
    const svc = createDetailsServices({ host: { chat } });
    const { container, rerender } = render((scope) =>
      PooldayRoot({ children: ConversationDetailsPanel({ services: svc, attemptId: 'a1' }, scope) }),
    );
    expect(container.querySelector('[data-inspected-activity]')?.textContent).toContain('First token0.25 s');
    expect(container.querySelector('[data-inspector-status]')?.textContent).toBe('Complete');
    expect(container.querySelector('[data-context-count]')?.textContent).toBe('3/16 context words. Replies are not limited by this setting.');
    await userEvent.click(screen.getByRole('button', { name: 'Revoke' }));
    expect(chat.revokeGrant).toHaveBeenCalledWith('t1', 'g1');
    await userEvent.click(screen.getByRole('switch', { name: 'App context' }));
    expect(chat.setContextPrompt).toHaveBeenCalledWith('t1', { enabled: false, maxWords: 16 });
    state = { ...state, activeThread: { ...thread, attempts: [...thread.attempts, { id: 'a3', status: 'executing', createdAt: 5000 }] } };
    listeners.forEach((listener) => listener(state));
    rerender((scope) =>
      PooldayRoot({ children: ConversationDetailsPanel({ services: svc, attemptId: 'a1' }, scope) }),
    );
    expect(container.querySelector('[data-inspected-activity]')?.textContent).toContain('768');
    expect(screen.getByRole('button', { name: 'Download conversation' })).toBeTruthy();
  });
});

describe('Settings build line', () => {
  const commit = '1415b677177bbf256042b72256a98bb7b7d0c2df';
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

  const openAdvanced = async (container: HTMLElement) => {
    await userEvent.click(within(container.querySelector('[data-settings-advanced]') as HTMLElement).getByText(/Network answers and search/));
    await flush();
  };

  it('loads the build only when Advanced opens, then shows the commit last inside it, linked to its source', async () => {
    const build = vi.fn(async () => ({ commit, deployedAt: '2026-12-07T01:30:00.000Z' }));
    const { container } = renderPanel(services({ build }));
    await flush();
    expect(build).not.toHaveBeenCalled();
    expect(container.querySelector('[data-settings-build]')).toBeNull();
    await openAdvanced(container);
    expect(build).toHaveBeenCalledTimes(1);
    const line = container.querySelector(`[data-settings-build="${commit}"]`) as HTMLElement;
    expect(line).not.toBeNull();
    const advanced = container.querySelector('[data-settings-advanced]') as HTMLElement;
    expect(advanced.contains(line)).toBe(true);
    const items = [...(advanced.querySelector('[data-settings-advanced-body]')?.children ?? [])];
    expect(items.at(-1)?.contains(line)).toBe(true);
    const link = within(line).getByRole('link', { name: /1415b6771/ });
    expect(link.getAttribute('href')).toBe(`https://github.com/clocksmith/reploid/commit/${commit}`);
    expect(line.textContent).toContain('Build');
    expect(line.textContent).toContain('2026-12-07');
  });

  it('shows no build line where no build record is published', async () => {
    const { container } = renderPanel(services({ build: async () => null }));
    await openAdvanced(container);
    expect(container.querySelector('[data-settings-build]')).toBeNull();
    const none = renderPanel(services());
    await openAdvanced(none.container);
    expect(none.container.querySelector('[data-settings-build]')).toBeNull();
  });
});

describe('build record loading', async () => {
  const { loadBuildRecord, parseBuildRecord } = await import('../../apps/poolday-ui/src/features/settings/infrastructure/buildRecord');
  const commit = '1415b677177bbf256042b72256a98bb7b7d0c2df';
  const record = { schema: 'reploid/build-record/v1', commit, bundleHash: 'sha256:x', deployedAt: '2026-12-07T01:30:00.000Z' };
  const respond = (status: number, body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), { status }));

  it('reads the published record and treats anything else as no record', async () => {
    expect(await loadBuildRecord('/build.json', respond(200, record) as unknown as typeof fetch)).toEqual({ commit, deployedAt: record.deployedAt });
    expect(await loadBuildRecord('/build.json', respond(404, {}) as unknown as typeof fetch)).toBeNull();
    expect(await loadBuildRecord('/build.json', (async () => { throw new Error('offline'); }) as unknown as typeof fetch)).toBeNull();
    expect(parseBuildRecord({ ...record, commit: '1415b6771' })).toBeNull();
    expect(parseBuildRecord({ ...record, schema: 'other' })).toBeNull();
    expect(parseBuildRecord({ ...record, deployedAt: 'yesterday' })).toBeNull();
  });
});
