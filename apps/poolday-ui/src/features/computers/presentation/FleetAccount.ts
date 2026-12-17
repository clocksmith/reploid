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
  createToggle,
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

type RestoreState = {
  rawValue: string;
  busy: boolean;
  currentKeyId: string;
  currentFingerprint: string;
  pending: { readonly raw: string; readonly keyId: string; readonly fingerprint: string } | null;
  previewError: string;
};

function restoreConfirmText(state: RestoreState): string {
  if (!state.pending) return '';
  if (!state.currentKeyId) return t.account.restoreConfirmUnknown(state.pending.fingerprint);
  const currentLabel = state.currentFingerprint && state.currentFingerprint !== state.pending.fingerprint
    ? state.currentFingerprint
    : state.currentKeyId;
  const nextLabel = state.currentFingerprint && state.currentFingerprint === state.pending.fingerprint
    ? state.pending.keyId
    : state.pending.fingerprint;
  return t.account.restoreConfirm(currentLabel, nextLabel);
}

function syncKeyRestoreControls(
  state: RestoreState,
  handles: {
    keyArea: ReturnType<typeof createTextArea>;
    fileBtn: ReturnType<typeof createButton>;
    filePicker: ReturnType<typeof createFilePicker>;
    restoreBtn: ReturnType<typeof createButton>;
    confirmSlot: HTMLDivElement;
    confirmText: ReturnType<typeof createText>;
    confirmBtn: ReturnType<typeof createButton>;
    cancelBtn: ReturnType<typeof createButton>;
    confirmBlock: HTMLDivElement;
    errorNotice: ReturnType<typeof createNotice>;
  },
  actions: { onInput: (next: string) => void; onStage: () => void; onConfirm: () => void; onCancel: () => void },
): void {
  const hasText = state.rawValue.trim().length > 0;
  handles.keyArea.update({
    label: t.account.restoreInput, value: state.rawValue, placeholder: t.account.restorePlaceholder,
    rows: 3, disabled: state.busy, data: { 'data-fleet-key-input': true }, onChange: actions.onInput,
  });
  handles.fileBtn.update({
    variant: 'quiet', label: t.account.restoreFile, disabled: state.busy,
    onPress: state.busy ? undefined : () => handles.filePicker.open(), data: { 'data-fleet-key-file-btn': true },
  });
  handles.restoreBtn.update({
    variant: 'secondary', label: t.account.restoreAction, disabled: state.busy || !hasText,
    onPress: state.busy || !hasText ? undefined : actions.onStage, data: { 'data-fleet-restore-key': true },
  });
  handles.errorNotice.update({ tone: 'error', data: { 'data-fleet-restore-error': true }, children: state.previewError || null });
  if (state.pending) {
    handles.confirmText.update({ variant: 'caption', children: restoreConfirmText(state) });
    handles.confirmBtn.update({ variant: 'primary', label: t.account.confirmRestore, disabled: state.busy, onPress: state.busy ? undefined : actions.onConfirm, data: { 'data-fleet-confirm-restore': true } });
    handles.cancelBtn.update({ variant: 'quiet', label: t.cancel, disabled: state.busy, onPress: state.busy ? undefined : actions.onCancel, data: { 'data-fleet-cancel-restore': true } });
    setChildren(handles.confirmSlot, handles.confirmBlock);
  } else {
    setChildren(handles.confirmSlot);
  }
}

function createRestoreActions(
  state: RestoreState,
  getServices: () => ComputersServices,
  reset: () => void,
  sync: () => void,
) {
  const importOptions = () => (state.currentKeyId
    ? { expectedCurrentKeyId: state.currentKeyId, allowOverwriteUnknown: false }
    : { expectedCurrentKeyId: null, allowOverwriteUnknown: true });
  const stageRestore = async (raw: string, previewed?: { readonly keyId: string; readonly fingerprint: string }) => {
    state.previewError = '';
    try {
      const preview = previewed ?? await getServices().fleet.previewKey(raw);
      if (!state.currentKeyId || preview.keyId !== state.currentKeyId) {
        state.pending = { raw, keyId: preview.keyId, fingerprint: preview.fingerprint };
        sync();
        return;
      }
      await getServices().fleet.importKey(raw, importOptions());
      reset();
    } catch (cause) {
      state.previewError = cause instanceof Error ? cause.message : 'Invalid account key backup.';
      sync();
    }
  };
  return {
    stageRestore,
    onInput: (next: string) => { state.rawValue = next; state.pending = null; state.previewError = ''; sync(); },
    onStage: () => void stageRestore(state.rawValue.trim()),
    onConfirm: quiet(async () => {
      if (!state.pending) return;
      try {
        await getServices().fleet.importKey(state.pending.raw, importOptions());
        reset();
      } catch (cause) {
        state.previewError = cause instanceof Error ? cause.message : 'Could not restore account key.';
        state.pending = null;
        sync();
      }
    }),
    onCancel: () => { state.pending = null; sync(); },
  };
}

function createKeyRestoreControl(getServices: () => ComputersServices) {
  const state: RestoreState = { rawValue: '', busy: false, currentKeyId: '', currentFingerprint: '', pending: null, previewError: '' };
  const restoreBtn = createButton({ variant: 'secondary', label: t.account.restoreAction, disabled: true, data: { 'data-fleet-restore-key': true } });
  const fileBtn = createButton({ variant: 'quiet', label: t.account.restoreFile, data: { 'data-fleet-key-file-btn': true } });
  const confirmText = createText(undefined, { variant: 'caption', children: '' });
  const confirmBtn = createButton({ variant: 'primary', label: t.account.confirmRestore, data: { 'data-fleet-confirm-restore': true } });
  const cancelBtn = createButton({ variant: 'quiet', label: t.cancel, data: { 'data-fleet-cancel-restore': true } });
  const confirmBlock = Stack({ gap: 'xs', data: { 'data-fleet-restore-confirm': true }, children: [confirmText.element, Row({ children: [confirmBtn.element, cancelBtn.element] })] });
  const confirmSlot = createSlot();
  const errorNotice = createNotice({ tone: 'error', data: { 'data-fleet-restore-error': true }, children: null });
  const reset = () => { state.rawValue = ''; state.pending = null; state.previewError = ''; disclosure.element.open = false; sync(); };
  const actions = createRestoreActions(state, getServices, reset, () => sync());
  const keyArea = createTextArea({
    label: t.account.restoreInput, value: '', placeholder: t.account.restorePlaceholder,
    rows: 3, data: { 'data-fleet-key-input': true }, onChange: actions.onInput,
  });
  const filePicker = createFilePicker({
    label: t.account.restoreFile, accept: '.json,application/json', data: { 'data-fleet-key-file': true },
    onFiles: (files) => {
      if (!files[0] || state.busy) return;
      void getServices().fleet.previewKeyFile(files[0]).then((item) => actions.stageRestore(item.raw, item)).catch((cause) => {
        state.previewError = cause instanceof Error ? cause.message : 'Invalid account key backup.';
        sync();
      });
    },
    children: fileBtn.element,
  });
  const disclosure = createDisclosure({
    summary: t.account.restoreTitle, quiet: true, data: { 'data-fleet-restore-disclosure': true },
    children: Stack({
      gap: 'sm',
      children: [Text({ variant: 'caption', muted: true, children: t.account.restoreHelp }), Row({ children: [filePicker.element] }), keyArea.element, Row({ children: [restoreBtn.element] }), confirmSlot, errorNotice.element],
    }),
  });
  const handles = { keyArea, fileBtn, filePicker, restoreBtn, confirmSlot, confirmText, confirmBtn, cancelBtn, confirmBlock, errorNotice };
  const sync = () => syncKeyRestoreControls(state, handles, actions);
  sync();
  return {
    element: disclosure.element,
    update(busy: boolean, currentKeyId = '', currentFingerprint = '') {
      if (state.currentKeyId !== currentKeyId) state.pending = null;
      state.busy = busy;
      state.currentKeyId = currentKeyId;
      state.currentFingerprint = currentFingerprint;
      sync();
    },
  };
}

function createRedeemInviteControl(services: ComputersServices) {
  let value = '';
  let busy = false;
  const btn = createButton({ variant: 'secondary', label: t.account.redeemAction, disabled: true, data: { 'data-fleet-redeem-btn': true } });
  const field = createField({
    label: t.account.invite, value: '', placeholder: t.account.invitePlaceholder, maxLength: 16, spellCheck: false,
    autoComplete: 'off', data: { 'data-fleet-redeem-invite': true }, onChange: (next) => { value = next; sync(); },
  });
  const disclosure = createDisclosure({
    summary: t.account.redeemInvite, quiet: true, data: { 'data-fleet-redeem-disclosure': true },
    children: Stack({ gap: 'sm', children: [Text({ variant: 'caption', muted: true, children: t.account.redeemHelp }), field.element, Row({ children: [btn.element] })] }),
  });
  const sync = () => {
    const ready = value.replace(/[^0-9a-z]/gi, '').length === 8;
    field.update({
      label: t.account.invite, value, placeholder: t.account.invitePlaceholder, maxLength: 16, spellCheck: false,
      autoComplete: 'off', disabled: busy, data: { 'data-fleet-redeem-invite': true }, onChange: (next) => { value = next; sync(); },
    });
    btn.update({
      variant: 'secondary', label: t.account.redeemAction, disabled: busy || !ready,
      onPress: busy || !ready ? undefined : quiet(async () => { await services.fleet.createAccount(value.trim()); value = ''; disclosure.element.open = false; sync(); }),
      data: { 'data-fleet-redeem-btn': true },
    });
  };
  sync();
  return { element: disclosure.element, update(nextBusy: boolean) { busy = nextBusy; sync(); } };
}

function activityFactsFor(view: AvailableFleetAccountView): ReadonlyArray<readonly [string, string]> {
  return [
    ...(view.keyFingerprint ? [[t.account.keyLabel, view.keyFingerprint] as const] : []),
    ...(view.keyId ? [[t.account.keyIdLabel, view.keyId] as const] : []),
    ...view.balanceDetails,
  ];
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
  const redeemSlot = createSlot();
  const redeemControl = createRedeemInviteControl(services);
  const backupKeyBtn = createButton({ variant: 'quiet', label: t.account.backupKey, onPress: quiet(() => services.fleet.exportKey()), data: { 'data-fleet-export-key': true } });
  const restoreControl = createKeyRestoreControl(() => services);
  const children: DomChild[] = [
    balanceSlot,
    bodySlot,
    Text({ variant: 'caption', muted: true, children: t.account.backupWarning }),
    Row({
      children: [
        Button({ variant: 'quiet', label: t.account.saveStatement, onPress: quiet(() => services.fleet.saveStatement()), data: { 'data-fleet-statement': true } }),
        backupKeyBtn.element,
        Button({ variant: 'quiet', label: t.account.statementOperator, href: '/operator', data: { 'data-operator-link': true } }),
      ],
    }),
    redeemSlot,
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
    redeemControl.update(view.busy);
    setChildren(redeemSlot, view.hasAccount && view.verified === false ? redeemControl.element : null);
    restoreControl.update(view.busy, view.keyId || '', view.keyFingerprint || '');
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
    earnToggle: createToggle({ title: t.account.earn, compact: true, checked: initialView.earning.enabled, onChange: () => undefined, data: { 'data-fleet-earn': true } }),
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
    h.earnToggle.update({
      title: t.account.earn, compact: true, status: view.earning.status, checked: view.earning.enabled,
      disabled: view.busy || !view.earning.available,
      onChange: (enabled) => quiet(() => services.fleet.earnWithThisBrowser(enabled))(),
      data: { 'data-fleet-earn': true },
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
        children: [h.balance.element, h.earnToggle.element, h.computersList.element, h.activitySection.element],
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
  const keyIdLine = createText(undefined, { variant: 'caption', muted: true, mono: true, data: { 'data-fleet-key-id': true }, children: '' });
  const keyIdSlot = createSlot();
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
    statusLine, statusSlot, keyIdLine, keyIdSlot, explainText, createBtn, invite, setInvite,
    inviteBody, inviteDisclosure, inviteGroup, createRow, restoreControl, restoreGroup,
    createSlotEl, detailsSlot, errorNotice,
  };
}

function syncSignedInAccountSetup(
  controls: ReturnType<typeof createAccountSetupControls>,
  view: AvailableFleetAccountView,
  services: ComputersServices,
): void {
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
    setChildren(controls.createSlotEl, controls.keyIdSlot, controls.explainText, controls.inviteGroup, controls.restoreGroup);
  } else {
    setChildren(controls.createSlotEl, controls.keyIdSlot, controls.explainText, controls.createRow, controls.restoreGroup);
  }
}

function syncAccountSetup(
  controls: ReturnType<typeof createAccountSetupControls>,
  view: AvailableFleetAccountView,
  services: ComputersServices,
): void {
  controls.statusLine.update({ muted: false, data: { 'data-fleet-account-status': true }, children: view.status });
  setChildren(controls.statusSlot, view.status ? controls.statusLine.element : null);
  controls.keyIdLine.update({ variant: 'caption', muted: true, mono: true, data: { 'data-fleet-key-id': true }, children: view.keyId ? `${t.account.keyIdLabel}: ${view.keyId}` : '' });
  setChildren(controls.keyIdSlot, !view.hasAccount && view.keyId ? controls.keyIdLine.element : null);
  controls.errorNotice.update({ tone: 'error', data: { 'data-fleet-error': true }, children: view.error || null });
  controls.restoreControl.update(view.busy, view.keyId || '', view.keyFingerprint || '');

  if (view.signedIn && !view.hasAccount) {
    syncSignedInAccountSetup(controls, view, services);
    return;
  }

  controls.invite.onChange = () => undefined;
  if (controls.invite.value) controls.setInvite('');
  controls.inviteDisclosure.element.open = false;
  if (!view.hasAccount) {
    setChildren(controls.createSlotEl, controls.keyIdSlot, controls.explainText, controls.restoreGroup);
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
