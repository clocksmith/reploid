import type { Scope } from '@reploid/poolday-dom';
import { Stack, createNotice, createScopedSlot, createSingleChoice, type ControlHandle } from '@reploid/poolday-ui';
import { computers as t } from '../../../l10n/computers';
import type { ComputersFilter, ComputersServices, ComputersView } from '../domain/services';
import { createFleetAccount } from './FleetAccount';
import { createPublicNetwork } from './PublicNetwork';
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
  readonly onChatModel?: (selectionId: string) => void;
  readonly onStartSharing?: (modelId: string | null) => void;
  /** Opens a new chat answered by the paired desktop. */
  readonly onAskPaired?: () => void;
};

const TABS: ReadonlyArray<ComputersTab> = ['network', 'contribute', 'devices'];

/** The tabs shown. Contribute needs the network, so a page asking a Node server (`?server=`) leaves it out. */
export function computersTabs(peerNetwork = true): ReadonlyArray<ComputersTab> {
  return TABS.filter((tab) => peerNetwork || tab !== 'contribute');
}

/** The tab shown when `tab` is asked for: a tab left out shows Network instead. */
export function shownComputersTab(tab: ComputersTab, peerNetwork = true): ComputersTab {
  return computersTabs(peerNetwork).includes(tab) ? tab : 'network';
}

const tabOptions = (peerNetwork: boolean) => computersTabs(peerNetwork).map((value) => ({
  value, title: t.tabs[value], data: { 'data-computers-tab': value },
}));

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

/** Only the visible section holds dialogs, diagnostics and account reads. A discovery update keeps its controls. */
export function createComputersPanel(
  scope: Scope,
  initialProps: ComputersPanelProps,
): ControlHandle<HTMLDivElement, ComputersPanelProps> {
  let props = initialProps;
  let active = props.tab ?? 'network';
  let error = '';
  let subScope: Scope | null = null;
  const content = createScopedSlot(scope);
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
  const peerNetwork = (): boolean => props.services.peerNetwork !== false;
  const tabProps = () => ({
    label: t.tabs.label, layout: 'segmented' as const, fullWidth: true, options: tabOptions(peerNetwork()), value: active, onChange: choose,
    data: { 'data-computers-tabs': true },
  });
  const selector = createSingleChoice<ComputersTab>(tabProps());

  const syncView = (): void => {
    const { services } = props;
    active = shownComputersTab(active, peerNetwork());
    const view = services.getView();
    selector.update(tabProps());
    if (active === 'network') {
      const next = { view, services, onClearFilter: props.onClearFilter, onError: setError, onChatModel: props.onChatModel };
      content.show(active, (s) => createPublicNetwork(s, next), (handle) => handle.update(next));
    } else if (active === 'contribute') {
      const next = { view, services, onStartSharing: props.onStartSharing ?? (() => undefined), onPairDesktop: props.onPairDesktop };
      content.show(active, (s) => createThisComputer(s, next), (handle) => handle.update(next));
    } else {
      const next = devicesProps(props, view);
      content.show(active, (s) => createDevices(s, next), (handle) => handle.update(next));
    }
    message.update({ data: { 'data-network-message': true }, children: view.message || null });
    problem.update({ tone: 'error', data: { 'data-inspector-error': true }, children: error || null });
  };

  const apply = (next: ComputersPanelProps, prev: ComputersPanelProps | null): void => {
    props = next;
    if (next.tab && next.tab !== active) {
      active = next.tab;
      error = '';
    }
    const servicesChanged = !prev || prev.services !== next.services;
    if (servicesChanged) {
      subScope?.dispose();
      content.clear();
    }
    if (servicesChanged || prev.filter !== next.filter) next.services.setFilter(next.filter);
    if (servicesChanged || prev.selectedModel !== next.selectedModel) {
      next.services.setSelectedModel(next.selectedModel ?? null);
    }
    if (servicesChanged) {
      subScope = scope.child();
      subScope.subscribe(next.services.subscribe, syncView);
      if (next.services.technicalDetails) subScope.subscribe(next.services.technicalDetails.subscribe, syncView);
      void next.services.device.checkGraphics?.();
    }
    syncView();
  };

  apply(initialProps, null);
  const element = Stack({
    gap: 'lg',
    data: { 'data-computers': true },
    children: [selector.element, content.element, message.element, problem.element],
  });
  return { element, update(next) { apply(next, props); } };
}

/** Network shows providers for the current filter. Contribute and Account stay on this page. */
export function ComputersPanel(props: ComputersPanelProps, scope: Scope): HTMLDivElement {
  return createComputersPanel(scope, props).element;
}
