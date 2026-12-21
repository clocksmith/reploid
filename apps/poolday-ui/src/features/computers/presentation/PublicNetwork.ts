import { preferredDisclosure } from '@reploid/poolday-ui';
import { strings } from '../../../l10n/strings';
import { createSlot, keyedList, setChildren, type DomChild, type Scope } from '@reploid/poolday-dom';
import {
  Button,
  Disclosure,
  Grow,
  Icon,
  Row,
  Section,
  Stack,
  Text,
  createBadge,
  createButton,
  createDialog,
  createDisclosure,
  createFacts,
  createField,
  createList,
  createListItem,
  createProgress,
  createRow,
  createScopedSlot,
  createStatusLine,
  createText,
  createToggle,
  errorMessage,
  type ControlHandle,
} from '@reploid/poolday-ui';
import { computers as t } from '../../../l10n/computers';
import type { ComputersServices, ComputersView, PeerView } from '../domain/services';

const PENDING_MODEL = 'Model status pending';
const rosterId = (peer: PeerView): string => peer.rosterId ?? peer.id;

type LocalPrefsProps = {
  readonly peer: PeerView;
  readonly services: ComputersServices;
  readonly onError: (message: string) => void;
};

type LocalPrefsState = { name: string; edited: boolean; busy: boolean; lastIdentity: string };

function syncLocalPrefsControls(
  props: LocalPrefsProps,
  state: LocalPrefsState,
  controls: {
    readonly nameField: ReturnType<typeof createField>;
    readonly saveBtn: ReturnType<typeof createButton>;
    readonly renameSlot: HTMLDivElement;
    readonly renameStack: HTMLDivElement;
    readonly blockToggle: ReturnType<typeof createToggle>;
  },
  run: (work: () => Promise<unknown>) => void,
  sync: () => void,
): void {
  const own = props.peer.members[0] ?? { id: props.peer.id, identity: props.peer.identity };
  if (!state.edited || own.identity !== state.lastIdentity) {
    state.name = props.peer.localName;
    state.lastIdentity = own.identity;
  }
  if (own.identity) {
    controls.nameField.update({
      label: props.services.choices.computerName.label,
      help: props.services.choices.computerName.help,
      maxLength: props.services.choices.computerName.maximumLength,
      autoComplete: 'off',
      value: state.name,
      disabled: state.busy,
      onChange: (value) => { state.name = value; state.edited = true; sync(); },
      data: { 'data-computer-name-input': true },
    });
    controls.saveBtn.update({
      variant: 'quiet',
      label: t.network.saveName,
      onPress: state.busy
        ? undefined
        : () => run(async () => { await props.services.preferences.rename(own.id, state.name, own.identity); state.edited = false; }),
    });
    setChildren(controls.renameSlot, controls.renameStack);
  } else {
    setChildren(controls.renameSlot);
  }
  controls.blockToggle.update({
    title: props.services.choices.blockedComputer.label,
    help: props.services.choices.blockedComputer.help,
    checked: props.peer.blocked,
    status: props.peer.blocked ? props.peer.blockNote : undefined,
    disabled: state.busy,
    onChange: (blocked) =>
      run(async () => {
        const targets = props.peer.members.length ? props.peer.members : [{ id: props.peer.id, identity: props.peer.identity }];
        for (const member of targets) await props.services.preferences.setBlocked(member.id, blocked, member.identity);
      }),
    controlData: { 'data-computer-block-toggle': true },
  });
}

function createLocalPreferences(scope: Scope, initial: LocalPrefsProps): ControlHandle<HTMLDetailsElement, LocalPrefsProps> {
  let props = initial;
  const own0 = initial.peer.members[0] ?? { id: initial.peer.id, identity: initial.peer.identity };
  const state: LocalPrefsState = { name: initial.peer.localName, edited: false, busy: false, lastIdentity: own0.identity };

  const nameField = createField({
    label: props.services.choices.computerName.label,
    help: props.services.choices.computerName.help,
    maxLength: props.services.choices.computerName.maximumLength,
    autoComplete: 'off',
    value: state.name,
    onChange: (value) => { state.name = value; state.edited = true; sync(); },
    data: { 'data-computer-name-input': true },
  });
  const saveBtn = createButton({ variant: 'quiet', label: t.network.saveName });
  const renameStack = Stack({ gap: 'xs', data: { 'data-computer-rename': true }, children: [nameField.element, Row({ children: saveBtn.element })] });
  const renameSlot = createSlot();
  const blockToggle = createToggle({
    title: props.services.choices.blockedComputer.label,
    help: props.services.choices.blockedComputer.help,
    checked: props.peer.blocked,
    onChange: () => undefined,
    controlData: { 'data-computer-block-toggle': true },
  });
  const blockStack = Stack({ gap: 'xs', data: { 'data-computer-block': true }, children: blockToggle.element });
  const disclosure = createDisclosure({
    quiet: true,
    summary: t.network.preferences,
    data: { 'data-computer-preferences': true },
    children: [renameSlot, blockStack],
  });

  const run = (work: () => Promise<unknown>): void => {
    state.busy = true;
    sync();
    work()
      .catch((cause: unknown) => props.onError(errorMessage(cause)))
      .finally(() => { state.busy = false; if (!scope.disposed) sync(); });
  };

  const controls = { nameField, saveBtn, renameSlot, renameStack, blockToggle };
  const sync = (): void => syncLocalPrefsControls(props, state, controls, run, sync);
  sync();

  return { element: disclosure.element, update(next) { props = next; sync(); } };
}

type PeerRowItem = {
  readonly peer: PeerView;
  readonly model: string;
  readonly local: boolean;
  readonly onPress: () => void;
  readonly onChatModel?: (selectionId: string) => void;
};

function createPeerRow(initial: PeerRowItem) {
  let current = initial;
  const nameText = createText(undefined, { as: 'span', variant: 'small', data: { 'data-computer-name': true }, children: initial.peer.name });
  const modelText = createText(undefined, { as: 'span', variant: 'small', data: { 'data-computer-model': true }, children: initial.model });
  const statusBadge = createBadge({ tone: initial.peer.tone, data: { 'data-computer-status': true }, children: initial.peer.status.split(':', 1)[0] });
  const chevron = Icon({ name: 'next', size: 'sm' });
  const trailing: DomChild[] = [statusBadge.element, chevron];
  const item = createListItem({ opensDialog: true, title: nameText.element, status: '', label: '', trailing, onPress: () => current.onPress() });
  const details = Grow({ children: item.element });
  const chat = createButton({ label: t.network.chat });
  const row = createRow({ wrap: false, children: details });

  const update = (next: PeerRowItem): void => {
    current = next;
    const { peer, model, local } = next;
    const selection = peer.chatSelectionId;
    const summary = [peer.sharingFiles ? t.network.sharingFiles : '', model].filter(Boolean).join(' · ');
    nameText.update({ as: 'span', variant: selection ? 'caption' : 'small', data: { 'data-computer-name': true }, children: peer.name });
    modelText.update({ as: 'span', variant: selection ? 'small' : 'caption', data: { 'data-computer-model': true }, children: model });
    statusBadge.update({ tone: peer.tone, data: { 'data-computer-status': true }, children: peer.status.split(':', 1)[0] });
    const fileNote = peer.sharingFiles ? ` · ${t.network.sharingFiles}` : '';
    item.update({
      opensDialog: true,
      title: selection ? [modelText.element, '\u2002', statusBadge.element] : nameText.element,
      status: local && !peer.sharingFiles && peer.phase === 'idle' ? null : [selection ? nameText.element : modelText.element, fileNote],
      label: `${peer.name}, ${peer.status} · ${summary} · ${t.network.details}`,
      trailing: selection ? chevron : trailing,
      onPress: () => current.onPress(),
      data: {
        'data-computer-id': peer.id, 'data-computer-details': true, 'data-computer-offers': peer.offers,
        'data-local-roster-computer': local, 'data-computer-connections': peer.members.map((m) => m.id).join(' '),
        'data-peer-phase': peer.phase, 'data-computer-state': peer.state, 'data-blocked': String(peer.blocked),
        'data-quiet': String(peer.quiet), 'data-computer-reachable': String(peer.reachable), 'data-computer-eligibility': peer.eligibility,
      },
    });
    if (selection && next.onChatModel) {
      chat.update({
        label: t.network.chat, accessibleLabel: t.network.chatWith(model),
        data: { 'data-computer-chat': selection }, onPress: () => current.onChatModel?.(selection),
      });
    }
    row.update({ wrap: false, children: [details, selection && next.onChatModel ? chat.element : null] });
  };

  update(initial);
  return { element: row.element, update };
}

type PeerDetailsProps = {
  readonly peer: PeerView;
  readonly model: { readonly label: string; readonly value: string };
  readonly preferences: boolean;
  readonly services: ComputersServices;
  readonly onError: (message: string) => void;
};

function syncPeerDetailsSlots(
  _scope: Scope,
  next: PeerDetailsProps,
  handles: {
    readonly statusBadge: ReturnType<typeof createBadge>;
    readonly detailText: ReturnType<typeof createText>;
    readonly detailSlot: HTMLDivElement;
    readonly progressBar: ReturnType<typeof createProgress>;
    readonly progressSlot: HTMLDivElement;
    readonly mainFacts: ReturnType<typeof createFacts>;
    readonly connFacts: ReturnType<typeof createFacts>;
    readonly usageFacts: ReturnType<typeof createFacts>;
    readonly idsFacts: ReturnType<typeof createFacts>;
  },
): void {
  const { peer, model } = next;
  handles.statusBadge.update({ tone: peer.tone, children: peer.status });
  if (peer.detail) {
    handles.detailText.update({ variant: 'caption', muted: true, data: { 'data-computer-detail': true }, children: peer.detail });
    setChildren(handles.detailSlot, handles.detailText.element);
  } else {
    setChildren(handles.detailSlot);
  }
  if (peer.progress) {
    handles.progressBar.update({ label: peer.status, value: peer.progress.value, max: peer.progress.max });
    setChildren(handles.progressSlot, handles.progressBar.element);
  } else {
    setChildren(handles.progressSlot);
  }
  const items: Array<readonly [string, DomChild]> = [
    [t.network.offers, peer.offers],
    [model.label, model.value],
    ...(peer.hardware ? [[t.network.gpu, peer.hardware] as const] : []),
    ...peer.selection,
    ...(peer.outputTokens ? [[t.network.tokensProvided, peer.outputTokens.provided] as const, [t.network.tokensConsumed, peer.outputTokens.consumed] as const] : []),
  ];
  handles.mainFacts.update({ items });
  handles.connFacts.update({ items: peer.connection });
  handles.usageFacts.update({ items: peer.usage });
  handles.idsFacts.update({ items: peer.ids });
}

function createPeerDetails(
  scope: Scope,
  initial: PeerDetailsProps,
): ControlHandle<HTMLDivElement, PeerDetailsProps> {
  const handles = {
    statusBadge: createBadge({ tone: initial.peer.tone, children: initial.peer.status }),
    detailText: createText(scope, { variant: 'caption', muted: true, data: { 'data-computer-detail': true }, children: initial.peer.detail }),
    detailSlot: createSlot(),
    progressBar: createProgress({ label: initial.peer.status }),
    progressSlot: createSlot(),
    mainFacts: createFacts(scope, { items: [] }),
    connFacts: createFacts(scope, { items: initial.peer.connection }),
    usageFacts: createFacts(scope, { items: initial.peer.usage }),
    idsFacts: createFacts(scope, { items: initial.peer.ids }),
  };
  const idsDisclosure = preferredDisclosure(scope, initial.services.technicalDetails, { quiet: true, summary: strings.common.technicalDetails,
    data: { 'data-computer-identifiers': true },
    children: handles.idsFacts.element,
  });
  const prefsSlot = createSlot();
  let prefsHandle: ControlHandle<HTMLDetailsElement, LocalPrefsProps> | null = null;

  const update = (next: PeerDetailsProps): void => {
    syncPeerDetailsSlots(scope, next, handles);
    if (next.preferences) {
      if (!prefsHandle) {
        prefsHandle = createLocalPreferences(scope, { peer: next.peer, services: next.services, onError: next.onError });
        setChildren(prefsSlot, prefsHandle.element);
      } else {
        prefsHandle.update({ peer: next.peer, services: next.services, onError: next.onError });
      }
    } else if (prefsHandle) {
      prefsHandle = null;
      setChildren(prefsSlot);
    }
  };

  update(initial);
  const element = Stack({
    gap: 'sm',
    children: [
      Row({ children: handles.statusBadge.element }),
      handles.detailSlot,
      handles.progressSlot,
      handles.mainFacts.element,
      handles.connFacts.element,
      Text({ variant: 'small', children: t.network.contribution }),
      handles.usageFacts.element,
      Disclosure({
        quiet: true,
        summary: t.network.usageHelp,
        data: { 'data-computer-usage-help': true },
        children: Text({ variant: 'small', muted: true, children: t.network.usageScope }),
      }),
      idsDisclosure,
      prefsSlot,
    ],
  });
  return { element, update };
}

type RosterProps = {
  readonly view: ComputersView;
  readonly services: ComputersServices;
  readonly onError: (message: string) => void;
  readonly showQuiet: boolean;
  readonly onChatModel?: (selectionId: string) => void;
};

function findSelectedPeer(
  view: ComputersView,
  selection: { readonly roster: string; readonly connection: string } | null,
): PeerView | null {
  if (!selection) return null;
  const local = view.localPeer;
  if (local && rosterId(local) === selection.roster) return local;
  return (
    view.peers.find((peer) => rosterId(peer) === selection.roster) ??
    view.peers.find((peer) => peer.id === selection.connection || peer.members.some((m) => m.id === selection.connection)) ??
    null
  );
}

function createOrderTracker() {
  const order = new Map<string, number>();
  let position = 0;
  return (peers: ComputersView['peers']): PeerView[] => {
    const present = new Set(peers.map(rosterId));
    for (const id of order.keys()) if (!present.has(id)) order.delete(id);
    for (const id of present) if (!order.has(id)) order.set(id, position++);
    // Preserve focus and order within each group when discovery publishes another snapshot.
    return [...peers].sort((a, b) => Number(!!b.chatSelectionId) - Number(!!a.chatSelectionId)
      || Number(!!a.folded) - Number(!!b.folded) || (order.get(rosterId(a)) ?? 0) - (order.get(rosterId(b)) ?? 0));
  };
}

function createModelLookup() {
  const lastModels = new Map<string, string>();
  return (peer: PeerView) => {
    const id = rosterId(peer);
    if (peer.model !== PENDING_MODEL) {
      lastModels.set(id, peer.model);
      return { label: t.network.model, value: peer.model };
    }
    const last = lastModels.get(id);
    return last ? { label: t.network.lastModel, value: last } : { label: t.network.model, value: peer.model };
  };
}

function createComputerRoster(
  scope: Scope,
  initial: RosterProps,
): ControlHandle<HTMLDivElement, RosterProps> {
  let props = initial;
  let selection: { readonly roster: string; readonly connection: string } | null = null;
  const orderedPeers = createOrderTracker();
  const modelOf = createModelLookup();

  const toRowItem = (peer: PeerView, isLocal: boolean): PeerRowItem => {
    const id = rosterId(peer);
    const model = modelOf(peer);
    const summary = model.label === t.network.lastModel ? `${model.label}: ${model.value}` : model.value;
    return { peer, local: isLocal, model: summary, onChatModel: props.onChatModel,
      onPress: () => { selection = { roster: id, connection: peer.id }; sync(); } };
  };

  const localSlot = createSlot();
  let localRow: ReturnType<typeof createPeerRow> | null = null;
  const emptyText = createText(scope, { variant: 'small', muted: true, children: '' });
  const emptySlot = createSlot();
  const peersContainer = createSlot();
  const peersList = keyedList(peersContainer, (item: PeerRowItem) => rosterId(item.peer), createPeerRow);
  scope.onCleanup(() => peersList.dispose());

  const detailsSlot = createScopedSlot(scope);
  const dialog = createDialog(scope, {
    title: t.network.details,
    open: false,
    closeLabel: t.close,
    onClose: () => { selection = null; sync(); },
    data: { 'data-computer-details-dialog': true },
    children: detailsSlot.element,
  });

  const sync = (): void => {
    const { view, services, onError, showQuiet } = props;
    const local = view.localPeer;
    if (local) {
      const item = toRowItem(local, true);
      if (!localRow) { localRow = createPeerRow(item); setChildren(localSlot, localRow.element); }
      else localRow.update(item);
    } else if (localRow) { localRow = null; setChildren(localSlot); }

    const visible = orderedPeers(view.peers).filter((peer) => showQuiet || !(peer.folded ?? peer.quiet));
    const empty = view.empty || (visible.length === 0 && view.connection.on ? t.network.noProviders : '');
    emptyText.update({ variant: 'small', muted: true, children: empty });
    setChildren(emptySlot, empty ? emptyText.element : null);
    peersList.update(visible.map((peer) => toRowItem(peer, false)));

    const selected = findSelectedPeer(view, selection);
    if (!selected && selection !== null) selection = null;
    if (selected) {
      const detailProps: PeerDetailsProps = { peer: selected, model: modelOf(selected), preferences: selected !== local && view.diagnostic.available, services, onError };
      detailsSlot.show(rosterId(selected), (s) => createPeerDetails(s, detailProps), (h) => h.update(detailProps));
    } else detailsSlot.clear();

    dialog.update({ title: selected?.name ?? t.network.details, open: Boolean(selected), closeLabel: t.close, onClose: () => { selection = null; sync(); }, data: { 'data-computer-details-dialog': true }, children: detailsSlot.element });
  };

  sync();
  const element = Stack({ gap: 'xs', children: [Stack({ gap: 'xs', data: { 'data-insp-device-list': true }, children: [emptySlot, peersContainer, localSlot] }), dialog.element] });
  return { element, update(next) { props = next; sync(); } };
}

export type PublicNetworkProps = {
  readonly view: ComputersView;
  readonly services: ComputersServices;
  readonly onClearFilter: () => void;
  readonly onError: (message: string) => void;
  readonly onChatModel?: (selectionId: string) => void;
};

function createPublicNetworkHandles(
  scope: Scope,
  props: PublicNetworkProps,
  getServices: () => ComputersServices,
  onToggleQuiet: () => void,
) {
  const connectionToggle = createToggle({
    icon: 'peers',
    title: props.services.choices.publicNetwork.label,
    help: props.services.choices.publicNetwork.help,
    status: props.view.connection.label,
    checked: props.view.connection.on,
    onChange: () => void getServices().network.toggleConnection(),
    data: { 'data-mesh-connect': true, 'data-connection-label': props.view.connection.label, 'data-connection-state': props.view.connection.state },
  });
  const detailLine = createStatusLine({ data: { 'data-connection-detail': true }, children: '' });
  const filterText = createText(scope, { variant: 'small', children: '' });
  const showAllBtn = createButton({ variant: 'quiet', label: t.network.showAll, data: { 'data-clear-roster-filter': true } });
  const filterRow = Row({ justify: 'between', data: { 'data-roster-filter': true }, children: [filterText.element, showAllBtn.element] });
  const readinessText = createText(scope, { variant: 'small', muted: true, data: { 'data-peer-readiness': true }, children: '' });
  const roster = createComputerRoster(scope, { ...props, showQuiet: false });
  const quietBtn = createButton({ variant: 'quiet', label: '', onPress: onToggleQuiet, data: { 'data-quiet-computers': true } });
  const quietRow = Row({ children: quietBtn.element });
  const inviteRow = Row({ children: Button({ variant: 'quiet', label: t.network.invite, onPress: () => void getServices().network.copyInvite(), data: { 'data-mesh-invite': true } }) });
  const list = createList({ children: null });
  return { connectionToggle, detailLine, filterText, showAllBtn, filterRow, readinessText, roster, quietBtn, quietRow, inviteRow, list };
}

/** The connection switch, its detail and the invite. A page asking a Node server (?server=) has no network connection. */
function connectionParts(h: ReturnType<typeof createPublicNetworkHandles>, { view, services }: PublicNetworkProps): ReadonlyArray<HTMLElement | null> {
  if (services.peerNetwork === false) return [null, null, null];
  return [h.connectionToggle.element, view.connection.detail ? h.detailLine.element : null, view.connection.privateScope ? h.inviteRow : null];
}

function syncPublicNetworkHandles(
  h: ReturnType<typeof createPublicNetworkHandles>,
  props: PublicNetworkProps,
  showQuiet: boolean,
  onToggleQuiet: () => void,
): void {
  const { view, services, onClearFilter } = props;
  h.connectionToggle.update({
    icon: 'peers', title: services.choices.publicNetwork.label, help: services.choices.publicNetwork.help,
    status: view.connection.label, checked: view.connection.on,
    onChange: () => void services.network.toggleConnection(),
    data: { 'data-mesh-connect': true, 'data-connection-label': view.connection.label, 'data-connection-state': view.connection.state },
  });
  if (view.connection.detail) h.detailLine.update({ data: { 'data-connection-detail': true }, children: view.connection.detail });
  if (view.filterLabel) {
    h.filterText.update({ variant: 'small', children: view.filterLabel });
    h.showAllBtn.update({ variant: 'quiet', label: t.network.showAll, onPress: onClearFilter, data: { 'data-clear-roster-filter': true } });
  }
  if (view.peers.length > 0 && view.readinessDetail) h.readinessText.update({ variant: 'small', muted: true, data: { 'data-peer-readiness': true }, children: view.readinessDetail });
  h.roster.update({ ...props, showQuiet });
  if (view.quiet) h.quietBtn.update({ variant: 'quiet', label: showQuiet ? view.quiet.hide : view.quiet.show, expanded: showQuiet, onPress: onToggleQuiet, data: { 'data-quiet-computers': true } });
  const [toggle, detail, invite] = connectionParts(h, props);
  h.list.update({
    children: [
      toggle,
      detail,
      view.filterLabel ? h.filterRow : null,
      view.peers.length > 0 && view.readinessDetail ? h.readinessText.element : null,
      h.roster.element,
      view.quiet ? h.quietRow : null,
      invite,
    ],
  });
}

/** Public network: the discovery connection, the computers it found and how many can answer now. */
export function createPublicNetwork(
  scope: Scope,
  initialProps: PublicNetworkProps,
): ControlHandle<HTMLElement, PublicNetworkProps> {
  let props = initialProps;
  let showQuiet = false;

  const onToggleQuiet = (): void => { showQuiet = !showQuiet; sync(); };
  const h = createPublicNetworkHandles(scope, initialProps, () => props.services, onToggleQuiet);
  const sync = (): void => syncPublicNetworkHandles(h, props, showQuiet, onToggleQuiet);

  sync();

  const element = Section({
    title: t.network.title,
    children: h.list.element,
  });
  return { element, update(next) { props = next; sync(); } };
}

/** Public network: the discovery connection, the computers it found and how many can answer now. */
export function PublicNetwork(props: PublicNetworkProps, scope: Scope): HTMLElement {
  return createPublicNetwork(scope, props).element;
}
