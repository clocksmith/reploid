import { createSlot, keyedList, setChildren, type Scope } from '@reploid/poolday-dom';
import {
  Badge,
  List,
  Row,
  Stack,
  Text,
  createButton,
  createDisclosure,
  createField,
  createListItem,
  createStatusLine,
  createToggle,
  type ControlHandle,
} from '@reploid/poolday-ui';
import { settingsStrings as t } from '../../../../l10n/settings';
import type {
  AppShortcut,
  SettingsChoices,
  SettingsServices,
  WebSearchPort,
  WebSearchView,
} from '../../domain/services';

const message = (cause: unknown): string => (cause instanceof Error ? cause.message : String(cause));

type SearchConfigProps = { readonly view: WebSearchView; readonly port: WebSearchPort; readonly choices: SettingsChoices };
type SearchDraft = { url: string; tool: string; token: string; removeToken: boolean; issue: string };

function createSearchFields(draft: SearchDraft, choices: SettingsChoices, onUrl: (v: string) => void, onToken: (v: string) => void, onRemoveToken: () => void, onTool: (v: string) => void) {
  const urlField = createField({ type: 'url', label: choices.searchServer.label, help: choices.searchServer.help, placeholder: 'https://', value: draft.url, onChange: onUrl, autoComplete: 'off', data: { 'data-web-search-url': true } });
  const tokenField = createField({ type: 'password', label: t.token, placeholder: '', value: draft.token, onChange: onToken, autoComplete: 'off', data: { 'data-web-search-token': true } });
  const withoutTokenBtn = createButton({ variant: 'quiet', label: t.withoutToken, onPress: onRemoveToken });
  const withoutTokenSlot = createSlot();
  const toolField = createField({ label: choices.searchTool.label, help: choices.searchTool.help, placeholder: t.toolPlaceholder, value: draft.tool, onChange: onTool, autoComplete: 'off', data: { 'data-web-search-tool': true } });
  const checkBtn = createButton({ variant: 'quiet', label: t.checkServer, data: { 'data-web-search-check': true } });
  const saveBtn = createButton({ label: t.save, data: { 'data-web-search-save': true } });
  const statusLine = createStatusLine({ data: { 'data-web-search-status': true }, children: '' });
  return { urlField, tokenField, withoutTokenBtn, withoutTokenSlot, toolField, checkBtn, saveBtn, statusLine };
}

function syncSearchFields(
  h: ReturnType<typeof createSearchFields>,
  props: SearchConfigProps,
  draft: SearchDraft,
  handlers: { onUrl: (v: string) => void; onToken: (v: string) => void; onTool: (v: string) => void; onCheck: () => void; onSave: () => void },
): void {
  const { view, choices } = props;
  const changed = draft.url.trim() !== view.url || draft.tool.trim() !== view.tool || draft.token !== '' || draft.removeToken;
  h.urlField.update({ type: 'url', label: choices.searchServer.label, help: choices.searchServer.help, placeholder: 'https://', value: draft.url, onChange: handlers.onUrl, autoComplete: 'off', data: { 'data-web-search-url': true } });
  h.tokenField.update({ type: 'password', label: t.token, placeholder: draft.url === view.url && !draft.removeToken ? view.tokenPlaceholder : '', value: draft.token, onChange: handlers.onToken, autoComplete: 'off', data: { 'data-web-search-token': true } });
  setChildren(h.withoutTokenSlot, Boolean(view.credentialId) && !draft.removeToken && draft.url === view.url ? h.withoutTokenBtn.element : null);
  h.toolField.update({ label: choices.searchTool.label, help: choices.searchTool.help, placeholder: t.toolPlaceholder, value: draft.tool, onChange: handlers.onTool, autoComplete: 'off', data: { 'data-web-search-tool': true } });
  h.checkBtn.update({ variant: 'quiet', label: t.checkServer, disabled: changed || !view.url, onPress: handlers.onCheck, data: { 'data-web-search-check': true } });
  h.saveBtn.update({ label: t.save, disabled: !changed, onPress: handlers.onSave, data: { 'data-web-search-save': true } });
  h.statusLine.update({ data: { 'data-web-search-status': true }, children: draft.issue || view.status });
}

/** Changing recipients in another tab discards drafts, including unsaved credentials. */
function createSearchConfiguration(initial: SearchConfigProps): ControlHandle<HTMLDivElement, SearchConfigProps> {
  let props = initial;
  const draft: SearchDraft = { url: initial.view.url, tool: initial.view.tool, token: '', removeToken: false, issue: '' };
  const onUrl = (next: string) => { draft.url = next; draft.token = ''; draft.removeToken = false; sync(); };
  const onToken = (next: string) => { draft.token = next; draft.removeToken = false; sync(); };
  const onTool = (next: string) => { draft.tool = next; sync(); };
  const onCheck = () => { try { draft.issue = ''; props.port.check(props.view.recipientKey); } catch (c) { draft.issue = message(c); } sync(); };
  const onSave = () => {
    try { props.port.configure({ url: draft.url, tool: draft.tool, ...(draft.removeToken || draft.token ? { token: draft.token } : {}) }, props.view.recipientKey); draft.token = ''; draft.removeToken = false; draft.issue = ''; }
    catch (c) { draft.issue = message(c); }
    sync();
  };
  const h = createSearchFields(draft, props.choices, onUrl, onToken, () => { draft.token = ''; draft.removeToken = true; sync(); }, onTool);
  const sync = (): void => syncSearchFields(h, props, draft, { onUrl, onToken, onTool, onCheck, onSave });
  sync();
  const element = Stack({ gap: 'sm', children: [h.urlField.element, h.tokenField.element, h.withoutTokenSlot, h.toolField.element, Row({ justify: 'end', children: [h.checkBtn.element, h.saveBtn.element] }), h.statusLine.element] });
  return { element, update(next) { props = next; sync(); } };
}

export type WebSearchSettingsProps = { readonly port: WebSearchPort; readonly choices: SettingsChoices };

function syncWebSearchView(
  props: WebSearchSettingsProps,
  state: { config: boolean; status: string | null; configKey: string; configHandle: ControlHandle<HTMLDivElement, SearchConfigProps> | null },
  h: {
    readonly toggle: ReturnType<typeof createToggle>;
    readonly fixBtn: ReturnType<typeof createButton>;
    readonly fixRow: HTMLDivElement;
    readonly fixSlot: HTMLDivElement;
    readonly configSlot: HTMLDivElement;
    readonly configDisclosure: ReturnType<typeof createDisclosure>;
    readonly statusLine: ReturnType<typeof createStatusLine>;
    readonly statusSlot: HTMLDivElement;
  },
  attempt: (work: () => void) => void,
  sync: () => void,
): void {
  const { port, choices } = props;
  const view = port.getState();
  h.toggle.update({ icon: 'search', title: choices.webSearch.label, help: choices.webSearch.help, status: view.reason || view.disclosure, checked: view.requested, disabled: view.disabled, onChange: (on) => attempt(() => port.setEnabled(on, view.recipientKey)), data: { 'data-web-search-toggle': true } });
  if (view.fix) { h.fixBtn.update({ variant: 'quiet', label: view.fix, onPress: () => { state.config = true; sync(); }, data: { 'data-web-search-fix': true } }); setChildren(h.fixSlot, h.fixRow); }
  else setChildren(h.fixSlot);
  const nextKey = JSON.stringify([view.url, view.tool, view.credentialId]);
  if (!state.configHandle || state.configKey !== nextKey) { state.configKey = nextKey; state.configHandle = createSearchConfiguration({ view, port, choices }); setChildren(h.configSlot, state.configHandle.element); }
  else state.configHandle.update({ view, port, choices });
  h.configDisclosure.update({ quiet: true, open: state.config, onToggle: (next) => { state.config = next; sync(); }, summary: t.searchServer, data: { 'data-web-search-config': true }, children: h.configSlot });
  if (state.status) { h.statusLine.update({ children: state.status }); setChildren(h.statusSlot, h.statusLine.element); }
  else setChildren(h.statusSlot);
}

/** Built-in search keeps per-answer confirmation; a configured personal MCP server uses the stored on/off permission. */
export function createWebSearchSettings(scope: Scope, initialProps: WebSearchSettingsProps): ControlHandle<HTMLDivElement, WebSearchSettingsProps> {
  let props = initialProps;
  const state = { config: false, status: null as string | null, configKey: '', configHandle: null as ControlHandle<HTMLDivElement, SearchConfigProps> | null };
  const attempt = (work: () => void): void => { try { state.status = null; work(); } catch (cause) { state.status = message(cause); } sync(); };
  const fixBtn = createButton({ variant: 'quiet', label: '', onPress: () => { state.config = true; sync(); }, data: { 'data-web-search-fix': true } });
  const configSlot = createSlot();
  const h = {
    toggle: createToggle({ icon: 'search', title: props.choices.webSearch.label, help: props.choices.webSearch.help, checked: false, onChange: () => undefined, data: { 'data-web-search-toggle': true } }),
    fixBtn, fixRow: Row({ children: fixBtn.element }), fixSlot: createSlot(), configSlot,
    configDisclosure: createDisclosure({ quiet: true, open: state.config, onToggle: (next) => { state.config = next; sync(); }, summary: t.searchServer, data: { 'data-web-search-config': true }, children: configSlot }),
    statusLine: createStatusLine({ children: '' }), statusSlot: createSlot(),
  };
  const sync = (): void => syncWebSearchView(props, state, h, attempt, sync);
  let subScope: Scope | null = null;
  let subPort: WebSearchPort | null = null;
  const subscribe = (): void => { if (subPort !== props.port) { subScope?.dispose(); subPort = props.port; subScope = scope.child(); subScope.subscribe(props.port.subscribe, sync); } };
  subscribe();
  sync();
  return { element: Stack({ gap: 'sm', data: { 'data-web-search-settings': true }, children: [h.toggle.element, h.fixSlot, h.configDisclosure.element, h.statusSlot] }), update(next) { props = next; subscribe(); sync(); } };
}

/** Built-in search and configured MCP search server settings. */
export function WebSearchSettings(props: WebSearchSettingsProps, scope: Scope): HTMLDivElement {
  return createWebSearchSettings(scope, props).element;
}

export type AppShortcutsProps = { readonly services: SettingsServices };
const TITLES = { improve: t.changes, examples: t.examples, experiments: t.experiments } as const;
const ICONS = { improve: 'activity', examples: 'copy', experiments: 'model' } as const;

type ShortcutItem = { readonly app: AppShortcut; readonly awaiting: number };
const shortcutRowProps = ({ app, awaiting }: ShortcutItem) => ({
  icon: ICONS[app.id],
  title: TITLES[app.id],
  href: app.href,
  label: app.id === 'improve' && awaiting > 0 ? t.changesAwaiting(awaiting) : undefined,
  trailing: app.id === 'improve' && awaiting > 0 ? Badge({ tone: 'pending', children: String(awaiting) }) : undefined,
  data: { 'data-pool-route-link': app.href, 'data-pool-nav-id': app.id, 'data-pool-changes': app.id === 'improve' },
});

/** Changes, Examples and Experiments: routes outside the workspace. */
export function createAppShortcuts(scope: Scope, initialProps: AppShortcutsProps): ControlHandle<HTMLDivElement, AppShortcutsProps> {
  let props = initialProps;
  const listEl = List({ children: null });
  const shortcutsList = keyedList(listEl, (item: ShortcutItem) => item.app.id, (initial) => {
    const item = createListItem(shortcutRowProps(initial));
    return { element: item.element, update: (next) => item.update(shortcutRowProps(next)) };
  });
  scope.onCleanup(() => shortcutsList.dispose());

  const sync = (): void => {
    const awaiting = props.services.changesAwaiting.getState();
    shortcutsList.update(props.services.apps.map((app) => ({ app, awaiting })));
  };
  let subScope: Scope | null = null;
  let subStore: SettingsServices['changesAwaiting'] | null = null;
  const subscribe = (): void => { if (subStore !== props.services.changesAwaiting) { subScope?.dispose(); subStore = props.services.changesAwaiting; subScope = scope.child(); subScope.subscribe(props.services.changesAwaiting.subscribe, sync); } };
  subscribe();
  sync();
  return { element: Stack({ gap: 'xs', data: { 'data-settings-apps': true }, children: [Text({ variant: 'label', muted: true, children: t.apps }), listEl] }), update(next) { props = next; subscribe(); sync(); } };
}

/** Changes, Examples and Experiments: routes outside the workspace. */
export function AppShortcuts(props: AppShortcutsProps, scope: Scope): HTMLDivElement {
  return createAppShortcuts(scope, props).element;
}
