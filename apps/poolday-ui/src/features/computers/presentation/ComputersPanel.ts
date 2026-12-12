import type { Scope } from '@reploid/poolday-dom';
import { Stack, createNotice, type ControlHandle } from '@reploid/poolday-ui';
import type { ComputersFilter, ComputersServices } from '../domain/services';
import { createFleetAccount } from './FleetAccount';
import { createPublicNetwork } from './PublicNetwork';
import { createThisComputer } from './ThisComputer';
import { createYourComputers } from './YourComputers';

export type { ComputersFilter };
export { PairingLinkDialog, createPairingLinkDialog } from './PairingLinkDialog';

export type ComputersPanelProps = {
  readonly services: ComputersServices;
  readonly filter: ComputersFilter | null;
  readonly selectedModel?: string | null;
  readonly onClearFilter: () => void;
  readonly onStartSharing?: (modelId: string | null) => void;
  /** Opens a new chat answered by the paired desktop. */
  readonly onAskPaired?: () => void;
};

type PanelHandles = ReturnType<typeof createPanelHandles>;

function createPanelHandles(
  scope: Scope,
  props: ComputersPanelProps,
  onError: (msg: string) => void,
) {
  const view = props.services.getView();
  const onStartSharing = props.onStartSharing ?? (() => undefined);
  return {
    thisComputer: createThisComputer(scope, { view, services: props.services, onStartSharing }),
    publicNetwork: createPublicNetwork(scope, {
      view,
      services: props.services,
      onClearFilter: props.onClearFilter,
      onError,
    }),
    yourComputers: createYourComputers(scope, { view, services: props.services, advanced: false, onAskPaired: props.onAskPaired }),
    fleetAccount: createFleetAccount(scope, { view: view.fleet, services: props.services }),
    networkNotice: createNotice({
      data: { 'data-network-message': true },
      children: view.message || null,
    }),
    errorNotice: createNotice({
      tone: 'error',
      data: { 'data-inspector-error': true },
      children: null,
    }),
  };
}

function syncPanelHandles(
  handles: PanelHandles,
  props: ComputersPanelProps,
  error: string,
  onError: (msg: string) => void,
): void {
  const view = props.services.getView();
  const onStartSharing = props.onStartSharing ?? (() => undefined);
  handles.thisComputer.update({ view, services: props.services, onStartSharing });
  handles.publicNetwork.update({
    view,
    services: props.services,
    onClearFilter: props.onClearFilter,
    onError,
  });
  // Owner, 2026-12-11: pairing a computer is visible without Technical details; only the plumbing waits for it.
  const advanced =
    Boolean(props.services.technicalDetails?.getState()) ||
    Boolean(view.ownerPairing?.paired) ||
    Boolean(view.privateComputers.available && view.privateComputers.connected);
  handles.yourComputers.update({ view, services: props.services, advanced, onAskPaired: props.onAskPaired });
  handles.fleetAccount.update({ view: view.fleet, services: props.services });
  handles.networkNotice.update({
    data: { 'data-network-message': true },
    children: view.message || null,
  });
  handles.errorNotice.update({
    tone: 'error',
    data: { 'data-inspector-error': true },
    children: error || null,
  });
}

/**
 * Creates an updatable ComputersPanel handle subscribing to `services` on `scope` and updating
 * This computer, Public network, Your computers, and Your account in place.
 */
export function createComputersPanel(
  scope: Scope,
  initialProps: ComputersPanelProps,
): ControlHandle<HTMLDivElement, ComputersPanelProps> {
  let props = initialProps;
  let error = '';
  let subscribedServices: ComputersServices | null = null;
  let subScope: Scope | null = null;

  const setError = (nextError: string): void => {
    error = nextError;
    syncView();
  };

  const handles = createPanelHandles(scope, initialProps, setError);
  const syncView = (): void => syncPanelHandles(handles, props, error, setError);

  const applyProps = (next: ComputersPanelProps, prev: ComputersPanelProps | null): void => {
    props = next;
    const servicesChanged = !prev || prev.services !== next.services;
    if (servicesChanged || prev.filter !== next.filter) next.services.setFilter(next.filter);
    if (servicesChanged || (prev.selectedModel ?? null) !== (next.selectedModel ?? null)) {
      next.services.setSelectedModel(next.selectedModel ?? null);
    }
    if (subscribedServices !== next.services) {
      subScope?.dispose();
      subscribedServices = next.services;
      subScope = scope.child();
      subScope.subscribe(next.services.subscribe, syncView);
      if (next.services.technicalDetails) subScope.subscribe(next.services.technicalDetails.subscribe, syncView);
      void next.services.device.checkGraphics?.();
    }
    syncView();
  };

  applyProps(initialProps, null);

  const element = Stack({
    gap: 'xl',
    data: { 'data-computers': true },
    children: [
      handles.thisComputer.element,
      handles.publicNetwork.element,
      handles.yourComputers.element,
      handles.fleetAccount.element,
      handles.networkNotice.element,
      handles.errorNotice.element,
    ],
  });

  return {
    element,
    update(next) {
      applyProps(next, props);
    },
  };
}

/**
 * The Computers page: this computer, the public network, your computers and pairing, then your account. `filter` narrows the
 * roster to the computers serving one model (from Answer on); Show all computers clears it. `onStartSharing` opens
 * the reviewed download and sharing dialog for a model, or for no model in particular. `selectedModel` is the
 * selection the composer would send with: each computer on the public network is judged against it.
 */
export function ComputersPanel(props: ComputersPanelProps, scope: Scope): HTMLDivElement {
  return createComputersPanel(scope, props).element;
}
