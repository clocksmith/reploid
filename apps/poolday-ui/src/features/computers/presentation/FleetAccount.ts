import { createSlot, setChildren, type DomChild, type Scope } from '@reploid/poolday-dom';
import {
  Button,
  List,
  Row,
  Section,
  Stack,
  Text,
  createButton,
  createDisclosure,
  createFacts,
  createField,
  createFilePicker,
  createList,
  createListItem,
  createNotice,
  createSheet,
  createStats,
  createStatusLine,
  createText,
  createTextArea,
  type ControlHandle,
} from '@reploid/poolday-ui';
import { computers as t } from '../../../l10n/computers';
import type { ComputersServices, CreditActivity, FleetAccountView } from '../domain/services';

const quiet = (work: () => Promise<unknown>) => () =>
  void work().catch(() => {
    /* Host errors are projected into view.error. */
  });

/** Activity rows: what was earned or spent, each with when. */
export function ActivityList({
  rows,
  empty,
}: {
  readonly rows: ReadonlyArray<CreditActivity>;
  readonly empty: string;
}): HTMLElement {
  if (!rows.length) {
    return Text({ variant: 'small', muted: true, children: empty });
  }
  return Stack({
    gap: 'xs',
    children: rows.map((row) =>
      Text({ variant: 'small', children: row.at ? `${row.text} · ${row.at}` : row.text }),
    ),
  });
}

type AvailableFleetAccountView = Extract<FleetAccountView, { available: true }>;
type FleetComputer = AvailableFleetAccountView['computers'][number];

function createComputerRow(
  initial: { readonly computer: FleetComputer; readonly busy: boolean },
  onRevoke: (id: string) => void,
) {
  let current = initial;
  const nameText = createText(undefined, { variant: 'small', children: initial.computer.name });
  const statusText = createText(undefined, {
    variant: 'caption',
    muted: true,
    mono: true,
    children: initial.computer.status,
  });
  const revokeSlot = createSlot();
  const revokeButton = createButton({
    variant: 'quiet',
    label: t.account.remove,
    data: { 'data-fleet-revoke': initial.computer.id },
  });
  const element = Row({
    justify: 'between',
    data: { 'data-fleet-computer': initial.computer.id },
    children: [Stack({ gap: 'xs', children: [nameText.element, statusText.element] }), revokeSlot],
  });

  const sync = (next: { readonly computer: FleetComputer; readonly busy: boolean }): void => {
    current = next;
    nameText.update({ variant: 'small', children: next.computer.name });
    statusText.update({ variant: 'caption', muted: true, mono: true, children: next.computer.status });
    if (next.computer.removable) {
      revokeButton.update({
        variant: 'quiet',
        label: t.account.remove,
        onPress: next.busy ? undefined : () => onRevoke(current.computer.id),
        data: { 'data-fleet-revoke': next.computer.id },
      });
      setChildren(revokeSlot, revokeButton.element);
    } else {
      setChildren(revokeSlot);
    }
  };

  sync(initial);
  return { element, update: sync };
}

function createPairingBody(scope: Scope) {
  const commandText = createText(scope, {
    variant: 'small',
    mono: true,
    data: { 'data-fleet-pair-command': true },
    children: '',
  });
  const facts = createFacts(scope, { items: [] });
  const element = Stack({
    gap: 'md',
    children: [
      Stack({
        gap: 'xs',
        children: [
          Text({ variant: 'small', children: t.account.pairRun }),
          commandText.element,
        ],
      }),
      facts.element,
      Text({ variant: 'caption', muted: true, children: t.account.pairNote }),
    ],
  });
  return { element, commandText, facts };
}

function syncPairingSheetAction(
  pairing: AvailableFleetAccountView['pairing'],
  busy: boolean,
  services: ComputersServices,
  onClose: () => void,
  confirmBtn: ReturnType<typeof createButton>,
  useBtn: ReturnType<typeof createButton>,
  actionSlot: HTMLDivElement,
): void {
  if (!pairing) { setChildren(actionSlot); return; }
  if (!pairing.confirmed) {
    confirmBtn.update({ variant: 'primary', label: t.account.confirm, onPress: pairing.canConfirm ? quiet(() => services.fleet.confirmPairing()) : undefined, data: { 'data-fleet-pair-confirm': true } });
    setChildren(actionSlot, confirmBtn.element);
    return;
  }
  useBtn.update({ variant: 'primary', label: t.account.use, onPress: busy ? undefined : quiet(async () => { await services.fleet.useThisComputer(); onClose(); }), data: { 'data-fleet-use': true } });
  setChildren(actionSlot, useBtn.element);
}

function createPairingSheet(scope: Scope, services: ComputersServices, onClose: () => void) {
  const body = createPairingBody(scope);
  const cancelBtn = createButton({ variant: 'quiet', label: t.cancel, onPress: quiet(async () => { await services.fleet.cancelPairing(); onClose(); }), data: { 'data-fleet-pair-cancel': true } });
  const confirmBtn = createButton({ variant: 'primary', label: t.account.confirm, data: { 'data-fleet-pair-confirm': true } });
  const useBtn = createButton({ variant: 'primary', label: t.account.use, data: { 'data-fleet-use': true } });
  const actionSlot = createSlot();
  const footerNodes: DomChild[] = [cancelBtn.element, actionSlot];
  const sheet = createSheet(scope, { title: t.account.pairTitle, open: false, onClose, closeLabel: t.close, data: { 'data-fleet-pair-dialog': true }, footer: footerNodes, children: body.element });

  const update = (view: AvailableFleetAccountView, pairOpen: boolean): void => {
    const pairing = view.pairing;
    if (pairing) {
      body.commandText.update({ variant: 'small', mono: true, data: { 'data-fleet-pair-command': true }, children: pairing.command });
      body.facts.update({ items: [[t.account.code, pairing.code], [t.account.computer, pairing.computer], [t.account.fingerprint, pairing.fingerprint]] });
    }
    syncPairingSheetAction(pairing, view.busy, services, onClose, confirmBtn, useBtn, actionSlot);
    sheet.update({ title: t.account.pairTitle, open: pairOpen && pairing !== null, onClose, closeLabel: t.close, data: { 'data-fleet-pair-dialog': true }, footerStatus: pairing?.status, footer: footerNodes, children: body.element });
  };
  return { element: sheet.element, update };
}

function syncKeyRestoreControls(
  state: { rawValue: string; busy: boolean },
  handles: {
    keyArea: ReturnType<typeof createTextArea>;
    fileBtn: ReturnType<typeof createButton>;
    filePicker: ReturnType<typeof createFilePicker>;
    restoreBtn: ReturnType<typeof createButton>;
  },
  onInput: (next: string) => void,
  onRestore: () => void,
): void {
  const hasText = state.rawValue.trim().length > 0;
  handles.keyArea.update({
    label: t.account.restoreInput, value: state.rawValue, placeholder: t.account.restorePlaceholder,
    rows: 3, disabled: state.busy, data: { 'data-fleet-key-input': true }, onChange: onInput,
  });
  handles.fileBtn.update({
    variant: 'quiet', label: t.account.restoreFile, disabled: state.busy,
    onPress: state.busy ? undefined : () => handles.filePicker.open(), data: { 'data-fleet-key-file-btn': true },
  });
  handles.restoreBtn.update({
    variant: 'secondary', label: t.account.restoreAction, disabled: state.busy || !hasText,
    onPress: state.busy || !hasText ? undefined : onRestore, data: { 'data-fleet-restore-key': true },
  });
}

function createKeyRestoreControl(getServices: () => ComputersServices) {
  const state = { rawValue: '', busy: false };
  const restoreBtn = createButton({ variant: 'secondary', label: t.account.restoreAction, disabled: true, data: { 'data-fleet-restore-key': true } });
  const fileBtn = createButton({ variant: 'quiet', label: t.account.restoreFile, data: { 'data-fleet-key-file-btn': true } });
  const resetAfterRestore = () => { state.rawValue = ''; disclosure.element.open = false; sync(); };
  const keyArea = createTextArea({
    label: t.account.restoreInput, value: '', placeholder: t.account.restorePlaceholder,
    rows: 3, data: { 'data-fleet-key-input': true }, onChange: (next) => { state.rawValue = next; sync(); },
  });
  const filePicker = createFilePicker({
    label: t.account.restoreFile, accept: '.json,application/json', data: { 'data-fleet-key-file': true },
    onFiles: (files) => {
      if (!files[0] || state.busy) return;
      void getServices().fleet.importKeyFile(files[0]).then(resetAfterRestore).catch(() => { /* Host errors are projected into view.error. */ });
    },
    children: fileBtn.element,
  });
  const disclosure = createDisclosure({
    summary: t.account.restoreTitle, quiet: true, data: { 'data-fleet-restore-disclosure': true },
    children: Stack({
      gap: 'sm',
      children: [Text({ variant: 'caption', muted: true, children: t.account.restoreHelp }), Row({ children: [filePicker.element] }), keyArea.element, Row({ children: [restoreBtn.element] })],
    }),
  });
  const onRestore = quiet(async () => { await getServices().fleet.importKey(state.rawValue.trim()); resetAfterRestore(); });
  const sync = () => syncKeyRestoreControls(state, { keyArea, fileBtn, filePicker, restoreBtn }, (next) => { state.rawValue = next; sync(); }, onRestore);
  sync();
  return { element: disclosure.element, update(busy: boolean) { state.busy = busy; sync(); } };
}

function activityFactsFor(view: AvailableFleetAccountView): ReadonlyArray<readonly [string, string]> {
  return [...(view.keyFingerprint ? [[t.account.keyLabel, view.keyFingerprint] as const] : []), ...view.balanceDetails];
}

function renderActivityBody(activityView: AvailableFleetAccountView['activity']): DomChild {
  if (activityView?.error) return Text({ variant: 'small', muted: true, children: activityView.error });
  return activityView?.data ? ActivityList({ rows: activityView.data, empty: t.account.noActivity }) : null;
}

/** Everything past the number and the computers: account key, balance, starter credit, activity, statement and key backup. */
function createActivitySection(
  scope: Scope,
  services: ComputersServices,
  onToggle: (open: boolean) => void,
) {
  const bodySlot = createSlot();
  const balanceFacts = createFacts(scope, { items: [] });
  const balanceSlot = createSlot();
  const backupKeyBtn = createButton({ variant: 'quiet', label: t.account.backupKey, onPress: quiet(() => services.fleet.exportKey()), data: { 'data-fleet-export-key': true } });
  const restoreControl = createKeyRestoreControl(() => services);
  const children: DomChild[] = [
    balanceSlot,
    bodySlot,
    Row({
      children: [
        Button({ variant: 'quiet', label: t.account.saveStatement, onPress: quiet(() => services.fleet.saveStatement()), data: { 'data-fleet-statement': true } }),
        backupKeyBtn.element,
        Button({ variant: 'quiet', label: t.account.statementOperator, href: '/operator', data: { 'data-operator-link': true } }),
      ],
    }),
    restoreControl.element,
  ];
  const disclosure = createDisclosure({ quiet: true, summary: t.account.details, open: false, onToggle, data: { 'data-fleet-activity-section': true }, children });
  let prevOpen = false;
  let lastActivity: AvailableFleetAccountView['activity'] | undefined;

  const update = (view: AvailableFleetAccountView, open: boolean): void => {
    const facts = activityFactsFor(view);
    balanceFacts.update({ items: facts });
    setChildren(balanceSlot, facts.length ? balanceFacts.element : null);
    backupKeyBtn.update({ variant: 'quiet', label: t.account.backupKey, disabled: view.busy, onPress: view.busy ? undefined : quiet(() => services.fleet.exportKey()), data: { 'data-fleet-export-key': true } });
    restoreControl.update(view.busy);
    if (open && (!prevOpen || view.activity !== lastActivity)) {
      lastActivity = view.activity;
      setChildren(bodySlot, renderActivityBody(view.activity));
    }
    prevOpen = open;
    disclosure.update({ quiet: true, summary: t.account.details, open, onToggle, data: { 'data-fleet-activity-section': true }, children });
  };
  return { element: disclosure.element, update };
}

function createFleetDetailsHandles(
  scope: Scope,
  initialView: AvailableFleetAccountView,
  services: ComputersServices,
  onToggleActivity: (next: boolean) => void,
  onClosePair: () => void,
) {
  const computersList = createList({ data: { 'data-fleet-computers': true }, children: null });
  const computerRows = new Map<string, ReturnType<typeof createComputerRow>>();
  return {
    balance: createStats({ label: t.account.balance, items: initialView.balance, data: { 'data-fleet-balance': true } }),
    computersList,
    computerRows,
    pairItem: createListItem({ icon: 'peers', title: t.account.pair, onPress: () => undefined, data: { 'data-fleet-pair': true } }),
    activitySection: createActivitySection(scope, services, onToggleActivity),
    pairSheet: createPairingSheet(scope, services, onClosePair),
  };
}

/** Account-scoped ledger details, enrolled computers and pairing sheet; remounted per account session. */
function createFleetAccountDetails(
  scope: Scope,
  initialView: AvailableFleetAccountView,
  services: ComputersServices,
): ControlHandle<HTMLDivElement, AvailableFleetAccountView> {
  let currentView = initialView;
  let activityOpen = false;
  let pairOpen = false;
  services.fleet.setActivityOpen(false);
  scope.onCleanup(() => services.fleet.setActivityOpen(false));

  const h = createFleetDetailsHandles(
    scope,
    initialView,
    services,
    (next) => { activityOpen = next; services.fleet.setActivityOpen(next); sync(); },
    () => { pairOpen = false; services.fleet.closePairing(); sync(); },
  );

  const sync = (): void => {
    const view = currentView;
    h.balance.update({ label: t.account.balance, items: view.balance, data: { 'data-fleet-balance': true } });
    const nextIds = new Set(view.computers.map((c) => c.id));
    for (const key of h.computerRows.keys()) if (!nextIds.has(key)) h.computerRows.delete(key);
    const computerEls = view.computers.map((computer) => {
      let entry = h.computerRows.get(computer.id);
      if (!entry) {
        entry = createComputerRow({ computer, busy: view.busy }, (id) => quiet(() => services.fleet.revoke(id))());
        h.computerRows.set(computer.id, entry);
      } else entry.update({ computer, busy: view.busy });
      return entry.element;
    });
    h.computersList.update({
      data: { 'data-fleet-computers': true },
      children: [...computerEls, h.pairItem.element],
    });
    h.pairItem.update({
      icon: 'peers', title: t.account.pair, disabled: view.busy,
      onPress: quiet(async () => { await services.fleet.startPairing(); pairOpen = true; sync(); }),
      data: { 'data-fleet-pair': true },
    });
    h.activitySection.update(view, activityOpen);
    h.pairSheet.update(view, pairOpen);
  };

  sync();
  const root = Stack({
    gap: 'sm',
    children: [
      Stack({
        gap: 'sm',
        data: { 'data-fleet-details': true },
        children: [h.balance.element, h.computersList.element, h.activitySection.element],
      }),
      h.pairSheet.element,
    ],
  });
  return { element: root, update(next) { currentView = next; sync(); } };
}

export type FleetAccountProps = {
  readonly view: FleetAccountView;
  readonly services: ComputersServices;
};

function createAccountSetupControls(getServices: () => ComputersServices) {
  const statusLine = createStatusLine({ muted: false, data: { 'data-fleet-account-status': true }, children: '' });
  const statusSlot = createSlot();
  const explainText = Text({ variant: 'caption', muted: true, children: t.account.explain });
  const createBtn = createButton({ variant: 'primary', label: t.account.create, data: { 'data-fleet-create': true } });
  // The code a new account needs while the service is invite-only; typed here, checked by the service.
  const invite = { value: '', onChange: (): void => undefined };
  const inviteProps = () => ({
    label: t.account.invite, value: invite.value, placeholder: t.account.invitePlaceholder, maxLength: 16, spellCheck: false,
    autoComplete: 'off', data: { 'data-fleet-invite': true },
    onChange: (value: string) => { setInvite(value); invite.onChange(); },
  });
  const inviteField = createField(inviteProps());
  const setInvite = (value: string): void => { invite.value = value; inviteField.update(inviteProps()); };
  const createRow = Row({ children: createBtn.element });
  const inviteBody = Stack({ gap: 'sm', children: [Text({ variant: 'caption', muted: true, children: t.account.inviteHelp }), inviteField.element] });
  const inviteDisclosure = createDisclosure({
    summary: t.account.haveInvite, quiet: true, data: { 'data-fleet-invite-disclosure': true }, children: inviteBody,
  });
  const inviteGroup = List({ children: inviteDisclosure.element });
  const restoreControl = createKeyRestoreControl(getServices);
  const restoreGroup = List({ children: restoreControl.element });
  const createSlotEl = createSlot();
  const detailsSlot = createSlot();
  const errorNotice = createNotice({ tone: 'error', data: { 'data-fleet-error': true }, children: null });
  return {
    statusLine, statusSlot, explainText, createBtn, invite, setInvite,
    inviteBody, inviteDisclosure, inviteGroup, createRow, restoreControl, restoreGroup,
    createSlotEl, detailsSlot, errorNotice,
  };
}

function syncAccountSetup(
  controls: ReturnType<typeof createAccountSetupControls>,
  view: AvailableFleetAccountView,
  services: ComputersServices,
): void {
  controls.statusLine.update({ muted: false, data: { 'data-fleet-account-status': true }, children: view.status });
  setChildren(controls.statusSlot, view.status ? controls.statusLine.element : null);
  controls.errorNotice.update({ tone: 'error', data: { 'data-fleet-error': true }, children: view.error || null });
  controls.restoreControl.update(view.busy);

  if (view.signedIn && !view.hasAccount) {
    // Offered only for a whole code, so an empty or half-typed one is never sent as an attempt.
    const ready = !view.inviteRequired || controls.invite.value.replace(/[^0-9a-z]/gi, '').length === 8;
    controls.invite.onChange = () => syncAccountSetup(controls, view, services);
    controls.createBtn.update({
      variant: 'primary',
      label: t.account.create,
      disabled: !ready,
      onPress: view.busy || !ready ? undefined : quiet(() => services.fleet.createAccount(controls.invite.value.trim() || undefined)),
      data: { 'data-fleet-create': true },
    });
    if (view.inviteRequired) {
      setChildren(controls.inviteDisclosure.body, controls.inviteBody, controls.createRow);
      setChildren(controls.createSlotEl, controls.explainText, controls.inviteGroup, controls.restoreGroup);
    } else {
      setChildren(controls.createSlotEl, controls.explainText, controls.createRow, controls.restoreGroup);
    }
    return;
  }

  controls.invite.onChange = () => undefined;
  if (controls.invite.value) controls.setInvite('');
  controls.inviteDisclosure.element.open = false;
  if (!view.hasAccount) {
    setChildren(controls.createSlotEl, controls.explainText, controls.restoreGroup);
  } else {
    setChildren(controls.createSlotEl);
  }
}

/**
 * Creates an updatable FleetAccount handle preserving account-scoped details across updates
 * and remounting details cleanly on account or key switch.
 */
export function createFleetAccount(
  scope: Scope,
  initialProps: FleetAccountProps,
): ControlHandle<HTMLDivElement, FleetAccountProps> {
  const rootSlot = createSlot();
  let props = initialProps;
  let detailsScope: Scope | null = null;
  let detailsHandle: ControlHandle<HTMLDivElement, AvailableFleetAccountView> | null = null;
  let currentAccountKey: string | null = null;
  let sectionMounted = false;

  const controls = createAccountSetupControls(() => props.services);
  const unavailable = Section({
    title: t.account.title,
    children: Text({ variant: 'small', muted: true, children: t.account.unavailable }),
  });
  const section = Section({
    title: t.account.title,
    data: { 'data-fleet-account': true },
    children: Stack({
      gap: 'sm',
      children: [controls.statusSlot, controls.createSlotEl, controls.detailsSlot, controls.errorNotice.element],
    }),
  });

  const disposeDetails = (): void => {
    detailsScope?.dispose();
    detailsScope = null;
    detailsHandle = null;
    currentAccountKey = null;
    setChildren(controls.detailsSlot);
  };
  scope.onCleanup(disposeDetails);

  const sync = (): void => {
    const { view, services } = props;
    if (!view.available) {
      disposeDetails();
      sectionMounted = false;
      setChildren(rootSlot, view.loading ? null : unavailable);
      return;
    }
    if (!sectionMounted) { sectionMounted = true; setChildren(rootSlot, section); }
    syncAccountSetup(controls, view, services);
    if (view.hasAccount) {
      const accountKey = `${view.signedIn ? 'in' : 'out'}:${view.keyId || ''}:${view.accountId || 'account'}`;
      if (accountKey !== currentAccountKey || !detailsHandle) {
        disposeDetails();
        currentAccountKey = accountKey;
        detailsScope = scope.child();
        detailsHandle = createFleetAccountDetails(detailsScope, view, services);
        setChildren(controls.detailsSlot, detailsHandle.element);
      } else {
        detailsHandle.update(view);
      }
    } else {
      disposeDetails();
    }
  };

  sync();
  return { element: rootSlot, update(next) { props = next; sync(); } };
}

/**
 * Computers > Account: local cryptographic account key (no email or third-party login), create the
 * service-credit account, see available credits and live P2P status of paired computers, pair a computer
 * by code, back up or restore your account key, and open Details for balance, activity and statement.
 */
export function FleetAccount(props: FleetAccountProps, scope: Scope): HTMLDivElement {
  return createFleetAccount(scope, props).element;
}
