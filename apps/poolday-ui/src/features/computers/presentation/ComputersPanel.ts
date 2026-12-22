import { createSlot, setChildren, type Scope } from '@reploid/poolday-dom';
import { Row, Stack, createIconButton, createNotice, createScopedSlot, createText, type ControlHandle } from '@reploid/poolday-ui';
import { computers as t } from '../../../l10n/computers';
import type { ComputersFilter, ComputersServices, ComputersView } from '../domain/services';
import { createFleetAccount } from './FleetAccount';
import { createMeshHome, type MeshHomeProps } from './MeshHome';
import { createThisComputer } from './ThisComputer';
import { createYourComputers } from './YourComputers';

export type { ComputersFilter };
export { PairingLinkDialog, createPairingLinkDialog } from './PairingLinkDialog';

export type ComputersTab = 'network' | 'contribute' | 'devices';
export type ComputersPanelProps = {
  readonly services: ComputersServices;
  readonly filter: ComputersFilter | null;
  readonly selectedModel?: string | null;
  readonly onClearFilter: () => void;
  readonly tab?: ComputersTab;
  readonly onTabChange?: (tab: ComputersTab) => void;
  readonly pairingOpen?: boolean;
  readonly onPairDesktop?: () => void;
  /** Something the page has to say, under the heading. */
  readonly notice?: HTMLElement;
  /** False while another page shows: the panel lets go of the host and of its open part. */
  readonly shown?: boolean;
  readonly onChatModel?: (selectionId: string) => void;
  readonly onStartSharing?: (modelId: string | null) => void;
  /** Opens a new chat answered by the paired desktop. */
  readonly onAskPaired?: () => void;
};

const TABS: ReadonlyArray<ComputersTab> = ['network', 'contribute', 'devices'];

/** The parts of Mesh. Contribute needs the network, so a page asking a Node server (`?server=`) leaves it out. */
export function computersTabs(peerNetwork = true): ReadonlyArray<ComputersTab> {
  return TABS.filter((tab) => peerNetwork || tab !== 'contribute');
}

/** The part shown when `tab` is asked for: one left out shows the first screen instead. */
export function shownComputersTab(tab: ComputersTab, peerNetwork = true): ComputersTab {
  return computersTabs(peerNetwork).includes(tab) ? tab : 'network';
}

function devicesProps(props: ComputersPanelProps, view: ComputersView) {
  // Pairing is always available. Private host setup stays behind Technical details until connected.
  const advanced = Boolean(props.services.technicalDetails?.getState()) || Boolean(view.ownerPairing?.paired)
    || Boolean(view.privateComputers.available && view.privateComputers.connected);
  return { view, services: props.services, advanced, onAskPaired: props.onAskPaired, pairingOpen: props.pairingOpen };
}

function createDevices(scope: Scope, initial: ReturnType<typeof devicesProps>) {
  const devices = createYourComputers(scope, initial);
  const account = createFleetAccount(scope, { view: initial.view.fleet, services: initial.services });
  return {
    element: Stack({ gap: 'lg', children: [devices.element, account.element] }),
    update(next: ReturnType<typeof devicesProps>) {
      devices.update(next);
      account.update({ view: next.view.fleet, services: next.services });
    },
  };
}

/** The heading of each part; a part other than the first leads with the way back to it. */
function createHeading(goHome: () => void) {
  const titleProps = (tab: ComputersTab) =>
    ({ as: 'h1' as const, variant: 'title' as const, data: { 'data-computers-heading': tab }, children: tab === 'network' ? t.home : t.tabs[tab] });
  const title = createText(undefined, titleProps('network'));
  const back = createIconButton({ label: t.home, icon: 'back', onPress: goHome, data: { 'data-computers-tab': 'network' } });
  const element = createSlot();
  const row = Row({ gap: 'sm', wrap: false });
  return {
    element,
    update(tab: ComputersTab) {
      title.update(titleProps(tab));
      setChildren(row, tab === 'network' ? null : back.element, title.element);
      setChildren(element, row);
    },
  };
}

/** The first screen, built once and set aside while a part shows. */
function createHomePart(scope: Scope) {
  const element = createSlot();
  let child: Scope | null = null;
  let home: ControlHandle<HTMLElement, MeshHomeProps> | null = null;
  return {
    element,
    show(props: MeshHomeProps) {
      if (home) home.update(props);
      else {
        child = scope.child();
        home = createMeshHome(child, props);
      }
      setChildren(element, home.element);
    },
    setAside: () => setChildren(element),
    clear() {
      child?.dispose();
      home = null;
      setChildren(element);
    },
  };
}

/** Listens to the host only while the panel shows. */
function createFollower(scope: Scope, changed: () => void) {
  let child: Scope | null = null;
  return {
    follow(services: ComputersServices) {
      if (child) return;
      child = scope.child();
      child.subscribe(services.subscribe, changed);
      if (services.technicalDetails) child.subscribe(services.technicalDetails.subscribe, changed);
    },
    letGo() {
      child?.dispose();
      child = null;
    },
  };
}

/** Narrows the host's view to the model asked for and the one the composer would send with. */
function syncNarrowing(next: ComputersPanelProps, prev: ComputersPanelProps | null): void {
  const moved = prev?.services !== next.services;
  if (moved || prev?.filter !== next.filter) next.services.setFilter(next.filter);
  if (moved || prev?.selectedModel !== next.selectedModel) next.services.setSelectedModel(next.selectedModel ?? null);
}

/**
 * Mesh: its first screen, and the two parts it opens in place: sharing from this computer, and pairing with the
 * account. The first screen stays built; a part holds its dialogs, diagnostics and account reads only while it shows.
 */
export function createComputersPanel(
  scope: Scope,
  initialProps: ComputersPanelProps,
): ControlHandle<HTMLDivElement, ComputersPanelProps> {
  let props = initialProps;
  let active = props.tab ?? 'network';
  let error = '';
  const home = createHomePart(scope);
  const follower = createFollower(scope, () => syncView());
  const part = createScopedSlot(scope);
  const message = createNotice({ data: { 'data-network-message': true }, children: null });
  const problem = createNotice({ tone: 'error', data: { 'data-inspector-error': true }, children: null });

  const setError = (next: string): void => {
    error = next;
    syncView();
  };
  const choose = (tab: ComputersTab): void => {
    if (tab === active) return;
    if (!props.onTabChange || !props.tab) {
      active = tab;
      error = '';
      syncView();
    }
    props.onTabChange?.(tab);
  };
  const heading = createHeading(() => choose('network'));
  const peerNetwork = (): boolean => props.services.peerNetwork !== false;

  const showHome = (view: ComputersView): void => {
    part.clear();
    home.show({ view, services: props.services, onClearFilter: props.onClearFilter, onError: setError, onChatModel: props.onChatModel,
      onContribute: peerNetwork() ? () => choose('contribute') : undefined, onAccount: () => choose('devices'), onPairDesktop: props.onPairDesktop });
  };
  const showContribute = (view: ComputersView): void => {
    const next = { view, services: props.services, onStartSharing: props.onStartSharing ?? (() => undefined), onPairDesktop: props.onPairDesktop };
    part.show('contribute', (s) => createThisComputer(s, next), (handle) => handle.update(next));
  };
  const showAccount = (view: ComputersView): void => {
    const next = devicesProps(props, view);
    part.show('devices', (s) => createDevices(s, next), (handle) => handle.update(next));
  };
  const show = { network: showHome, contribute: showContribute, devices: showAccount };

  const syncView = (): void => {
    if (props.shown === false) return;
    active = shownComputersTab(active, peerNetwork());
    props.services.fleet.setShown?.(active === 'devices');
    const view = props.services.getView();
    heading.update(active);
    if (active !== 'network') home.setAside();
    show[active](view);
    message.update({ data: { 'data-network-message': true }, children: view.message || null });
    problem.update({ tone: 'error', data: { 'data-inspector-error': true }, children: error || null });
  };

  /** Lets go of one host, or of all but the first screen while another page shows. */
  const letGo = (services: ComputersServices): void => {
    follower.letGo();
    part.clear();
    services.fleet.setShown?.(false);
  };

  const apply = (next: ComputersPanelProps, prev: ComputersPanelProps | null): void => {
    const moved = prev?.services !== next.services;
    if (prev && (moved || next.shown === false)) letGo(prev.services);
    if (moved) home.clear();
    props = next;
    if (next.tab && next.tab !== active) {
      active = next.tab;
      error = '';
    }
    syncNarrowing(next, prev);
    if (next.shown === false) return;
    follower.follow(next.services);
    if (moved) void next.services.device.checkGraphics?.();
    syncView();
  };

  apply(initialProps, null);
  const element = Stack({
    gap: 'lg',
    data: { 'data-computers': true },
    children: [Stack({ gap: 'xs', children: [heading.element, initialProps.notice] }), home.element, part.element, message.element, problem.element],
  });
  return { element, update(next) { apply(next, props); } };
}

/** Mesh as one element (see createComputersPanel). */
export function ComputersPanel(props: ComputersPanelProps, scope: Scope): HTMLDivElement {
  return createComputersPanel(scope, props).element;
}
