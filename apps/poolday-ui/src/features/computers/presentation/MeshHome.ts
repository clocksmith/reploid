import { createSlot, keyedList, type Scope } from '@reploid/poolday-dom';
import { Icon, Section, Stack, Text, createList, createListItem, type ControlHandle } from '@reploid/poolday-ui';
import { computers as t } from '../../../l10n/computers';
import type { ComputersServices, ComputersView } from '../domain/services';
import { createPublicNetwork } from './PublicNetwork';

export type MeshHomeProps = {
  readonly view: ComputersView;
  readonly services: ComputersServices;
  readonly onClearFilter: () => void;
  readonly onError: (message: string) => void;
  readonly onChatModel?: (selectionId: string) => void;
  /** Opens sharing from this computer; absent where this page has no network to share over. */
  readonly onContribute?: () => void;
  readonly onAccount: () => void;
  readonly onPairDesktop?: () => void;
};

type PrivateComputer = Extract<ComputersView['privateComputers'], { available: true }>['computers'][number];

/** The mark of a row that opens another screen. */
const opens = () => Icon({ name: 'next', size: 'sm' });

/** One computer of the connected native host: its name, what it does now and the model it holds. */
function createPrivateRow(initial: PrivateComputer): ControlHandle<HTMLElement, PrivateComputer> {
  const props = (row: PrivateComputer) => {
    const model = row.tone === 'unavailable' ? undefined : row.facts.find(([term]) => term === t.network.model)?.[1];
    return { icon: 'device' as const, title: row.name, status: [row.status, model].filter(Boolean).join(' · '),
      data: { 'data-mesh-private-computer': row.id, 'data-tone': row.tone } };
  };
  const item = createListItem(props(initial));
  return { element: item.element, update: (next) => item.update(props(next)) };
}

/** This computer: what it does now, how far a download has come, and the way to share from it. */
function createThisRow(getProps: () => MeshHomeProps) {
  const mark = opens();
  const item = createListItem({ icon: 'device', title: t.device.title, onPress: () => getProps().onContribute?.() });
  return {
    element: item.element,
    sync() {
      const { device, production, localPeer } = getProps().view;
      const { message, value, max } = production.progress ?? { message: '', value: null, max: null };
      const share = value !== null && max ? `${Math.round((value / max) * 100)}%` : '';
      item.update({
        icon: 'device',
        title: t.device.title,
        status: message || production.work || localPeer?.status || device.summary,
        trailing: share ? [Text({ variant: 'caption', muted: true, children: share }), mark] : mark,
        onPress: () => getProps().onContribute?.(),
        data: { 'data-computers-tab': 'contribute', 'data-local-roster-computer': true, 'data-peer-phase': localPeer?.phase },
      });
    },
  };
}

/** The desktop paired with this browser. */
function createPairedRow(getProps: () => MeshHomeProps) {
  const mark = opens();
  const item = createListItem({ icon: 'peers', title: '', onPress: () => getProps().onAccount() });
  return {
    element: item.element,
    sync() {
      const desktop = getProps().view.ownerPairing;
      item.update({
        icon: 'peers',
        title: desktop?.hostLabel || t.pairingLink.desktopPaired,
        status: desktop?.online ? t.yours.online : t.yours.offline,
        trailing: mark,
        onPress: () => getProps().onAccount(),
        data: { 'data-mesh-paired-desktop': true },
      });
    },
  };
}

/** Your own computers, this one first. Each row opens where it is managed. */
function createOwnComputers(scope: Scope, initial: MeshHomeProps): ControlHandle<HTMLElement, MeshHomeProps> {
  let props = initial;
  const getProps = () => props;
  const list = createList({ children: null });
  const here = createThisRow(getProps);
  const paired = createPairedRow(getProps);
  const pair = createListItem({ icon: 'plus', title: t.account.pair, trailing: opens(), onPress: () => props.onPairDesktop?.(), data: { 'data-mesh-pair': true } });
  const account = createListItem({ icon: 'account', title: t.account.title, trailing: opens(), onPress: () => props.onAccount(), data: { 'data-computers-tab': 'devices' } });
  const privateBox = createSlot();
  const privateRows = keyedList<PrivateComputer>(privateBox, (row) => row.id, createPrivateRow);
  scope.onCleanup(() => privateRows.dispose());

  const sync = (): void => {
    const { ownerPairing, privateComputers } = props.view;
    const hasDesktop = Boolean(ownerPairing?.paired);
    const rows = privateComputers.available && privateComputers.connected ? privateComputers.computers : [];
    here.sync();
    paired.sync();
    privateRows.update(rows);
    list.update({ children: [
      props.onContribute ? here.element : null,
      hasDesktop ? paired.element : null,
      rows.length ? privateBox : null,
      props.onPairDesktop && !hasDesktop ? pair.element : null,
      account.element,
    ] });
  };
  sync();
  return {
    element: Section({ title: t.yours.title, data: { 'data-mesh-own': true }, children: list.element }),
    update(next) { props = next; sync(); },
  };
}

/** Mesh's first screen: your own computers, then the network's, each with what it is doing. */
export function createMeshHome(scope: Scope, initial: MeshHomeProps): ControlHandle<HTMLElement, MeshHomeProps> {
  // This computer has its own row above, so the network's list leaves it out.
  const networkProps = ({ view, services, onClearFilter, onError, onChatModel }: MeshHomeProps) =>
    ({ view: { ...view, localPeer: undefined }, services, onClearFilter, onError, onChatModel });
  const own = createOwnComputers(scope, initial);
  const network = createPublicNetwork(scope, networkProps(initial));
  return {
    element: Stack({ gap: 'lg', children: [own.element, network.element] }),
    update(next) {
      own.update(next);
      network.update(networkProps(next));
    },
  };
}
