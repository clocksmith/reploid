import { createSlot, setChildren, type DomChild, type Scope } from '@reploid/poolday-dom';
import {
  Button,
  createApprovalDialog,
  createButton,
  createDisclosure,
  createField,
  createMultiChoice,
  createSingleChoice,
  createSwap,
  createText,
  createTextArea,
  createToggle,
  Row,
  Section,
  Stack,
  Text,
  type ApprovalDialogProps,
  type ControlHandle,
} from '@reploid/poolday-ui';
import type {
  ConversationCommands,
  ConversationSnapshot,
  DownloadView,
  PrivacyPreset,
  PrivacyRoute,
  PrivacyView,
  Protection,
} from '../domain/conversation';
import { conversation as t } from '../../../l10n/conversation';
import { createAdapterChoices } from './AdapterChoices';
import { modelFamilyGroups } from './modelFamilyGroups';

export type PrivacyDialogProps = {
  readonly privacy: PrivacyView;
  readonly commands: ConversationCommands;
  readonly onPairDesktop?: (() => void) | undefined;
  readonly presentation?: 'modal' | 'inline';
};

export type DownloadDialogProps = {
  readonly download: DownloadView | null;
  readonly commands: ConversationCommands;
  readonly presentation?: 'modal' | 'inline';
};

export type RenameDialogProps = {
  readonly rename: ConversationSnapshot['rename'];
  readonly commands: ConversationCommands;
  readonly presentation?: 'modal' | 'inline';
};

export type RemotePermissionDialogProps = {
  readonly permission: ConversationSnapshot['remotePermission'];
  readonly commands: ConversationCommands;
  readonly presentation?: 'modal' | 'inline';
};

export type CarryForwardDialogProps = {
  readonly carry: ConversationSnapshot['carryForward'];
  readonly commands: ConversationCommands;
  readonly presentation?: 'modal' | 'inline';
};

function toPrivacyApprovalProps(
  next: PrivacyDialogProps,
  body: DomChild,
  getCommands: () => ConversationCommands,
): ApprovalDialogProps {
  const { privacy } = next;
  const routes = privacy.routes;
  return {
    title: t.privacy.title,
    open: privacy.open,
    presentation: next.presentation ?? 'modal',
    onCancel: () => getCommands().closePrivacy(),
    closeLabel: t.close,
    cancelLabel: t.cancel,
    confirmLabel: t.privacy.apply,
    confirmPending: privacy.applying,
    onConfirm: privacy.editable && !privacy.applying && routes.length ? () => getCommands().applyPrivacy() : undefined,
    cancelData: { 'data-privacy-cancel': true },
    confirmData: { 'data-privacy-apply': true },
    data: { 'data-privacy-dialog': true },
    status:
      privacy.error || !routes.length
        ? Text({ as: 'span', variant: 'small', data: { 'data-privacy-error': true }, children: privacy.error || t.privacy.noRoute })
        : undefined,
    children: body,
  };
}

function createPrivacyControls(scope: Scope | undefined, getCommands: () => ConversationCommands) {
  const answer = createText(scope, { data: { 'data-privacy-answer': true }, children: '' });
  const deviceOnly = createToggle({
    title: '',
    checked: false,
    onChange: (on) => getCommands().setDeviceOnly(on),
    controlData: { 'data-privacy-device-only': true },
    data: { 'data-device-only-choice': true },
  });
  const ownDevices = createToggle({
    title: '',
    checked: false,
    onChange: (on) => getCommands().setOwnDevices(on),
    controlData: { 'data-privacy-own-devices': true },
    data: { 'data-participant-choices': true },
  });
  const participantSlot = createSlot();
  const pairButton = createButton({ label: t.privacy.pairDesktop });
  const pairLabel = createText(scope, { as: 'span', children: '', data: { 'data-privacy-participant-label': true } });
  const pairRow = Row({
    justify: 'between',
    data: { 'data-participant-choices': true },
    children: [pairLabel.element, pairButton.element],
  });
  const routeSlot = createSlot();
  const routeChoice = createSingleChoice<PrivacyRoute>({
    label: t.privacy.route,
    value: null,
    onChange: (value) => getCommands().pickRoute(value),
    options: [],
    data: { 'data-privacy-controls': true, 'data-route-choices': true },
  });
  const pickModelSlot = createSlot();
  const protectionSlot = createSlot();
  const protectionChoice = createSingleChoice<Protection>({
    label: t.privacy.protection,
    value: null,
    onChange: (value) => getCommands().pickProtection(value),
    options: [],
    data: { 'data-privacy-controls': true, 'data-protection-choices': true },
  });
  const splitNoteSlot = createSlot();
  const presetSwap = createSwap<PrivacyPreset>(scope, {
    shown: 'standard',
    options: { standard: null, 'own-devices': null },
  });
  const advanced = createDisclosure({
    quiet: true,
    summary: t.privacy.advanced,
    data: { 'data-privacy-detail': true },
    children: Stack({
      gap: 'md',
      children: [routeSlot, pickModelSlot, protectionSlot, splitNoteSlot, presetSwap.element],
    }),
  });
  const body = Stack({
    gap: 'md',
    children: [answer.element, deviceOnly.element, participantSlot, advanced.element],
  });
  return {
    answer,
    deviceOnly,
    ownDevices,
    participantSlot,
    pairButton,
    pairLabel,
    pairRow,
    routeSlot,
    routeChoice,
    pickModelSlot,
    protectionSlot,
    protectionChoice,
    splitNoteSlot,
    presetSwap,
    body,
  };
}

function updatePrivacyRouteAndModel(
  controls: ReturnType<typeof createPrivacyControls>,
  privacy: PrivacyView,
  getCommands: () => ConversationCommands,
): void {
  const routes = privacy.routes;
  if (routes.length > 0) {
    controls.routeChoice.update({
      label: t.privacy.route,
      value: privacy.route,
      onChange: (value) => getCommands().pickRoute(value),
      options: routes.map((option) => ({
        ...option,
        inputData: { 'data-privacy-route': true },
        statusData: { 'data-route-status': option.value },
      })),
      data: { 'data-privacy-controls': true, 'data-route-choices': true },
    });
    if (controls.routeChoice.element.parentElement !== controls.routeSlot) {
      setChildren(controls.routeSlot, controls.routeChoice.element);
    }
  } else {
    setChildren(controls.routeSlot);
  }
  setChildren(
    controls.pickModelSlot,
    privacy.editable && privacy.splitModelChoice
      ? Button({
          variant: 'quiet',
          label: t.privacy.pickModel,
          onPress: () => {
            getCommands().closePrivacy();
            getCommands().openSheet();
          },
        })
      : null,
  );
}

function updatePrivacyAdvanced(
  controls: ReturnType<typeof createPrivacyControls>,
  privacy: PrivacyView,
  getCommands: () => ConversationCommands,
): void {
  updatePrivacyRouteAndModel(controls, privacy, getCommands);
  const protections = privacy.protections.filter((option) => !option.disabled || option.value === privacy.protection);
  if (protections.length > 1) {
    controls.protectionChoice.update({
      label: t.privacy.protection,
      value: privacy.protection,
      onChange: (value) => getCommands().pickProtection(value),
      options: protections.map((option) => ({
        ...option,
        inputData: { 'data-privacy-protection': true },
        statusData: { 'data-protection-status': option.value },
      })),
      data: { 'data-privacy-controls': true, 'data-protection-choices': true },
    });
    if (controls.protectionChoice.element.parentElement !== controls.protectionSlot) {
      setChildren(controls.protectionSlot, controls.protectionChoice.element);
    }
  } else {
    setChildren(controls.protectionSlot);
  }
  setChildren(
    controls.splitNoteSlot,
    privacy.splitNote !== ''
      ? Text({ variant: 'small', muted: true, data: { 'data-split-note': true }, children: privacy.splitNote })
      : null,
  );
  controls.presetSwap.update({
    shown: privacy.preset,
    options: {
      standard: Text({ variant: 'small', muted: true, data: { 'data-preset-note': 'standard' }, children: privacy.notes.standard }),
      'own-devices': privacy.notes['own-devices']
        ? Text({ variant: 'small', muted: true, data: { 'data-preset-note': 'own-devices' }, children: privacy.notes['own-devices'] })
        : null,
    },
  });
}

function updatePrivacyControls(
  controls: ReturnType<typeof createPrivacyControls>,
  privacy: PrivacyView,
  getCommands: () => ConversationCommands,
  onPairDesktop: PrivacyDialogProps['onPairDesktop'],
): void {
  const local = privacy.route === 'local';
  controls.answer.update({ data: { 'data-privacy-answer': true }, children: privacy.answer });
  controls.deviceOnly.update({
    title: privacy.deviceOnlyOption.title,
    status: privacy.deviceOnlyOption.status,
    checked: local,
    disabled: privacy.deviceOnlyOption.disabled,
    onChange: (on) => getCommands().setDeviceOnly(on),
    controlData: { 'data-privacy-device-only': true },
    data: { 'data-device-only-choice': true },
  });
  controls.ownDevices.update({
    title: privacy.ownDevicesOption.title,
    status: privacy.ownDevicesOption.status,
    checked: local || privacy.ownDevices,
    disabled: privacy.ownDevicesOption.disabled,
    onChange: (on) => getCommands().setOwnDevices(on),
    controlData: { 'data-privacy-own-devices': true },
    data: { 'data-participant-choices': true },
  });
  const pair = privacy.canPairDesktop && onPairDesktop;
  if (pair) {
    controls.pairLabel.update({ as: 'span', children: privacy.ownDevicesOption.title, data: { 'data-privacy-participant-label': true } });
    controls.pairButton.update({
      variant: 'secondary',
      label: t.privacy.pairDesktop,
      data: { 'data-privacy-pair-desktop': true },
      onPress: privacy.applying ? undefined : () => {
        getCommands().closePrivacy();
        pair();
      },
    });
  }
  setChildren(controls.participantSlot, pair ? controls.pairRow : controls.ownDevices.element);
  updatePrivacyAdvanced(controls, privacy, getCommands);
}

/** Creates an updatable PrivacyDialog handle preserving the dialog and controls across updates. */
export function createPrivacyDialog(
  scope: Scope | undefined,
  initialProps: PrivacyDialogProps,
): ControlHandle<HTMLElement, PrivacyDialogProps> {
  let current = initialProps;
  const controls = createPrivacyControls(scope, () => current.commands);
  const dialog = createApprovalDialog(
    scope,
    toPrivacyApprovalProps(initialProps, controls.body, () => current.commands),
  );

  let mounted = false;
  let wasOpen = false;
  let prevPrivacy: PrivacyDialogProps['privacy'] | null = null;

  const apply = (next: PrivacyDialogProps) => {
    if (mounted && !next.privacy.open && !wasOpen) return;
    if (mounted && next.privacy === prevPrivacy) return;
    mounted = true;
    prevPrivacy = next.privacy;
    wasOpen = next.privacy.open;
    if (next.privacy.open) updatePrivacyControls(controls, next.privacy, () => current.commands, next.onPairDesktop);
    dialog.update(toPrivacyApprovalProps(next, controls.body, () => current.commands));
  };

  apply(initialProps);
  return {
    element: dialog.element,
    update(next) {
      current = next;
      apply(next);
    },
  };
}

/**
 * "Who can read it?": the answer for the next message, the one audience choice, and everything about where it runs
 * and what else can be seen behind Advanced. A choice with no alternative is not shown. Nothing changes until Apply.
 */
export function PrivacyDialog(props: PrivacyDialogProps, scope?: Scope): HTMLElement {
  return createPrivacyDialog(scope, props).element;
}

function createDownloadControls(scope: Scope | undefined, getCommands: () => ConversationCommands) {
  const sizeText = createText(scope, { as: 'span', variant: 'small', muted: true, data: { 'data-download-size': true }, children: '' });
  const modelSlot = createSlot();
  const modelChoice = createSingleChoice<string>({
    label: t.download.model,
    labelHidden: true,
    density: 'compact',
    value: null,
    onChange: (value) => getCommands().selectDownloadModel(value),
    groups: [],
    data: { 'data-download-model': true },
  });
  const modelSection = Section({ title: t.download.model, children: modelChoice.element });
  const adapters = createAdapterChoices({
    download: true,
    options: undefined,
    value: null,
    onChange: (value) => getCommands().selectDownloadModel(value),
  });
  const sharing = createMultiChoice<string>({
    label: t.download.sharing,
    values: [],
    onChange: (values) => getCommands().setDownloadSharing(values),
    options: [],
    data: { 'data-download-sharing': true },
  });
  const explanation = createText(scope, { variant: 'small', muted: true, data: { 'data-download-explanation': true }, children: '' });
  const fitSlot = createSlot();
  const body = Stack({
    gap: 'md',
    children: [modelSlot, adapters.element, sharing.element, explanation.element, fitSlot],
  });
  return { sizeText, modelSlot, modelChoice, modelSection, adapters, sharing, explanation, fitSlot, body };
}

function updateDownloadControls(
  controls: ReturnType<typeof createDownloadControls>,
  download: DownloadView,
  getCommands: () => ConversationCommands,
): void {
  const selectedModel = download.models.find(
    (model) => model.value === download.modelId || model.adapterOptions?.some((option) => option.value === download.modelId),
  );
  const selected = selectedModel?.value ?? null;

  if (download.choose) {
    controls.modelChoice.update({
      label: t.download.model,
      labelHidden: true,
      density: 'compact',
      value: selected,
      onChange: (value) => getCommands().selectDownloadModel(value),
      groups: modelFamilyGroups(download.models, selected),
      data: { 'data-download-model': true },
    });
    if (controls.modelSection.parentElement !== controls.modelSlot) {
      setChildren(controls.modelSlot, controls.modelSection);
    }
  } else {
    setChildren(controls.modelSlot);
  }
  controls.adapters.update({
    download: true,
    options: selectedModel?.adapterOptions,
    value: download.modelId,
    onChange: (value) => getCommands().selectDownloadModel(value),
  });
  controls.sharing.update({
    label: t.download.sharing,
    values: download.sharingValues,
    onChange: (values) => getCommands().setDownloadSharing(values),
    options: download.sharing.map((option) => ({ ...option, data: { [`data-download-${option.value}`]: true } })),
    data: { 'data-download-sharing': true },
  });
  controls.explanation.update({
    variant: 'small',
    muted: true,
    data: { 'data-download-explanation': true },
    children: download.explanation,
  });
  setChildren(
    controls.fitSlot,
    download.fit !== '' ? Text({ variant: 'small', muted: true, data: { 'data-download-fit': true }, children: download.fit }) : null,
  );
}

/** Creates an updatable DownloadDialog handle preserving the dialog and controls across updates. */
export function createDownloadDialog(
  scope: Scope | undefined,
  initialProps: DownloadDialogProps,
): ControlHandle<HTMLElement, DownloadDialogProps> {
  let current = initialProps;
  const controls = createDownloadControls(scope, () => current.commands);
  const toDialogProps = (next: DownloadDialogProps): ApprovalDialogProps => ({
    title: next.download?.title ?? '',
    open: Boolean(next.download?.open),
    onCancel: () => current.commands.closeDownload(),
    closeLabel: t.close,
    cancelLabel: t.cancel,
    confirmLabel: next.download?.confirm ?? '',
    onConfirm: next.download?.ready ? () => current.commands.confirmDownload() : undefined,
    presentation: next.presentation ?? 'modal',
    headingData: { 'data-download-title': true },
    cancelData: { 'data-download-cancel': true },
    confirmData: { 'data-download-confirm': true },
    data: { 'data-model-dialog': true },
    status: controls.sizeText.element,
    extraAction: next.download?.retry
      ? Button({
          variant: 'quiet',
          label: t.download.retry,
          onPress: () => current.commands.retryDownloadCheck(),
          data: { 'data-retry-download-check': true },
        })
      : undefined,
    children: next.download ? controls.body : null,
  });

  const dialog = createApprovalDialog(scope, toDialogProps(initialProps));
  let mounted = false;
  let wasOpen = false;
  let prevDownload: DownloadDialogProps['download'] | undefined;

  const apply = (next: DownloadDialogProps) => {
    const open = Boolean(next.download?.open);
    if (mounted && !open && !wasOpen) return;
    if (mounted && next.download === prevDownload) return;
    mounted = true;
    wasOpen = open;
    prevDownload = next.download;
    controls.sizeText.update({
      as: 'span',
      variant: 'small',
      muted: true,
      data: { 'data-download-size': true },
      children: next.download?.size ?? '',
    });
    if (next.download) updateDownloadControls(controls, next.download, () => current.commands);
    dialog.update(toDialogProps(next));
  };

  apply(initialProps);
  return {
    element: dialog.element,
    update(next) {
      current = next;
      apply(next);
    },
  };
}

/** The reviewed download: its size is checked and shown before anything downloads, and the sharing choices apply with it. */
export function DownloadDialog(props: DownloadDialogProps, scope?: Scope): HTMLElement {
  return createDownloadDialog(scope, props).element;
}

/** Creates an updatable RenameDialog handle preserving the dialog and text field across updates. */
export function createRenameDialog(
  scope: Scope | undefined,
  initialProps: RenameDialogProps,
): ControlHandle<HTMLElement, RenameDialogProps> {
  let current = initialProps;
  let wasOpen = false;
  let focusSeq = 0;

  const field = createField({
    label: t.rename.name,
    value: initialProps.rename.value,
    onChange: (value) => current.commands.setRenameValue(value),
    required: true,
    maxLength: 256,
    autoFocus: (initialProps.presentation ?? 'modal') !== 'inline',
    data: { 'data-thread-name': true },
  });

  const toDialogProps = (next: RenameDialogProps): ApprovalDialogProps => ({
    title: t.rename.title,
    open: next.rename.open,
    onCancel: () => current.commands.closeRename(),
    closeLabel: t.close,
    cancelLabel: t.cancel,
    confirmLabel: t.rename.save,
    onConfirm: next.rename.value.trim() ? () => current.commands.saveRename() : undefined,
    presentation: next.presentation ?? 'modal',
    cancelData: { 'data-rename-cancel': true },
    confirmData: { 'data-rename-save': true },
    data: { 'data-rename-dialog': true },
    children: field.element,
  });

  const dialog = createApprovalDialog(scope, toDialogProps(initialProps));
  let mounted = false;
  let prevRename: RenameDialogProps['rename'] | null = null;

  const apply = (next: RenameDialogProps) => {
    if (mounted && !next.rename.open && !wasOpen) return;
    if (mounted && next.rename === prevRename) return;
    if (!wasOpen && next.rename.open && (next.presentation ?? 'modal') !== 'inline') {
      focusSeq += 1;
    }
    mounted = true;
    prevRename = next.rename;
    wasOpen = next.rename.open;
    field.update({
      label: t.rename.name,
      value: next.rename.value,
      onChange: (value) => current.commands.setRenameValue(value),
      required: true,
      maxLength: 256,
      focusSignal: focusSeq,
      data: { 'data-thread-name': true },
    });
    dialog.update(toDialogProps(next));
  };

  apply(initialProps);
  return {
    element: dialog.element,
    update(next) {
      current = next;
      apply(next);
    },
  };
}

/** Rename a thread: one field, Save or Cancel. */
export function RenameDialog(props: RenameDialogProps, scope?: Scope): HTMLElement {
  return createRenameDialog(scope, props).element;
}

/** Creates an updatable RemotePermissionDialog handle preserving the dialog across updates. */
export function createRemotePermissionDialog(
  scope: Scope | undefined,
  initialProps: RemotePermissionDialogProps,
): ControlHandle<HTMLElement, RemotePermissionDialogProps> {
  let current = initialProps;
  const bodySlot = createSlot();

  const toDialogProps = (next: RemotePermissionDialogProps): ApprovalDialogProps => ({
    title: next.permission?.title ?? '',
    open: Boolean(next.permission),
    onCancel: () => {
      if (current.permission) current.commands.declineRemote(current.permission.key);
    },
    closeLabel: t.cancel,
    cancelLabel: t.cancel,
    confirmLabel: t.remote.allow,
    onConfirm: () => {
      if (current.permission) current.commands.allowRemote(current.permission.key);
    },
    presentation: next.presentation ?? 'modal',
    cancelData: { 'data-remote-permission-decline': true },
    confirmData: { 'data-remote-permission-allow': true },
    data: { 'data-remote-permission': true },
    children: next.permission ? bodySlot : null,
  });

  const dialog = createApprovalDialog(scope, toDialogProps(initialProps));
  let mounted = false;
  let wasOpen = false;
  let prevPermission: RemotePermissionDialogProps['permission'] | undefined;

  const apply = (next: RemotePermissionDialogProps) => {
    const open = Boolean(next.permission);
    if (mounted && !open && !wasOpen) return;
    if (mounted && next.permission === prevPermission) return;
    mounted = true;
    wasOpen = open;
    prevPermission = next.permission;
    setChildren(
      bodySlot,
      next.permission
        ? Stack({
            gap: 'sm',
            children: [
              next.permission.failoverNote ? Text({ variant: 'small', data: { 'data-remote-permission-failover': true }, children: next.permission.failoverNote }) : null,
              Text({ children: next.permission.what }),
              next.permission.costCap ? Text({ variant: 'small', data: { 'data-remote-permission-cost': true }, children: next.permission.costCap }) : null,
              next.permission.disconnectNote ? Text({ variant: 'small', muted: true, data: { 'data-remote-permission-disconnect': true }, children: next.permission.disconnectNote }) : null,
              Text({
                variant: 'small',
                muted: true,
                children: [
                  `${t.remote.recipient} `,
                  next.permission.executorName && next.permission.executorName !== next.permission.recipient
                    ? `${next.permission.executorName} · `
                    : '',
                  Text({ as: 'code', variant: 'small', mono: true, children: next.permission.recipient }),
                ],
              }),
            ],
          })
        : null,
    );
    dialog.update(toDialogProps(next));
  };

  apply(initialProps);
  return {
    element: dialog.element,
    update(next) {
      current = next;
      apply(next);
    },
  };
}

/** A conversation that needs permission to reach another computer: what is sent, to whom, Allow or Cancel. */
export function RemotePermissionDialog(props: RemotePermissionDialogProps, scope?: Scope): HTMLElement {
  return createRemotePermissionDialog(scope, props).element;
}

function createCarryForwardControls(
  getCommands: () => ConversationCommands,
  onEdit: (value: string) => void,
) {
  const itemsSlot = createSlot();
  const itemsChoice = createMultiChoice<string>({
    label: t.context.choose,
    values: [],
    onChange: (ids) => getCommands().setCarrySelection(ids),
    options: [],
    data: { 'data-carry-items': true },
  });
  const draftField = createTextArea({
    label: t.context.draft,
    rows: 4,
    value: '',
    hint: t.context.draftHint,
    onChange: onEdit,
    data: { 'data-carry-draft': true },
  });
  const reviewDisclosure = createDisclosure({
    quiet: true,
    summary: t.context.review,
    data: { 'data-carry-review': true },
    children: draftField.element,
  });
  const body = Stack({
    gap: 'md',
    children: [Text({ variant: 'small', data: { 'data-carry-note': true }, children: t.context.note }), itemsSlot, reviewDisclosure.element],
  });
  return { itemsSlot, itemsChoice, draftField, body };
}

function updateCarryForwardControls(
  controls: ReturnType<typeof createCarryForwardControls>,
  carry: Extract<ConversationSnapshot['carryForward'], { readonly open: true }>,
  edited: string | null,
  draft: string,
  getCommands: () => ConversationCommands,
  onEdit: (value: string) => void,
): void {
  if (edited === null) {
    controls.itemsChoice.update({
      label: t.context.choose,
      values: carry.items.filter((item) => item.checked).map((item) => item.id),
      onChange: (ids) => getCommands().setCarrySelection(ids),
      options: carry.items.map((item) => ({
        value: item.id,
        title: item.role,
        status: item.text,
        inputData: { 'data-carry-item': item.id },
      })),
      data: { 'data-carry-items': true },
    });
    if (controls.itemsChoice.element.parentElement !== controls.itemsSlot) {
      setChildren(controls.itemsSlot, controls.itemsChoice.element);
    }
  } else {
    setChildren(controls.itemsSlot);
  }
  controls.draftField.update({
    label: t.context.draft,
    rows: 4,
    value: draft,
    hint: t.context.draftHint,
    onChange: onEdit,
    data: { 'data-carry-draft': true },
  });
}

/** Creates an updatable CarryForwardDialog handle keeping the dialog, choices, and draft field alive. */
export function createCarryForwardDialog(
  scope: Scope | undefined,
  initialProps: CarryForwardDialogProps,
): ControlHandle<HTMLElement, CarryForwardDialogProps> {
  let current = initialProps;
  let edited: string | null = null;
  let draft = '';
  const onEdit = (value: string) => {
    edited = value;
    apply(current);
  };
  const controls = createCarryForwardControls(() => current.commands, onEdit);
  const toDialogProps = (next: CarryForwardDialogProps, canApply: boolean): ApprovalDialogProps => ({
    title: t.context.title,
    open: next.carry.open,
    onCancel: () => current.commands.closeCarryForward(),
    closeLabel: t.close,
    cancelLabel: t.cancel,
    confirmLabel: t.context.apply,
    onConfirm: canApply ? () => current.commands.applyCarryForward(draft) : undefined,
    presentation: next.presentation ?? 'modal',
    cancelData: { 'data-carry-cancel': true },
    confirmData: { 'data-carry-apply': true },
    data: { 'data-carry-dialog': true },
    children: next.carry.open ? controls.body : null,
  });
  const dialog = createApprovalDialog(scope, toDialogProps(initialProps, false));
  let mounted = false;
  let wasOpen = false;

  const apply = (next: CarryForwardDialogProps) => {
    if (mounted && !next.carry.open && !wasOpen) return;
    mounted = true;
    wasOpen = next.carry.open;
    if (!next.carry.open) {
      edited = null;
      draft = '';
      dialog.update(toDialogProps(next, false));
      return;
    }
    draft = edited ?? next.carry.draft;
    const canApply = edited === null ? next.carry.canApply : Boolean(draft.trim());
    updateCarryForwardControls(controls, next.carry, edited, draft, () => current.commands, onEdit);
    dialog.update(toDialogProps(next, canApply));
  };

  apply(initialProps);
  return {
    element: dialog.element,
    update(next) {
      current = next;
      apply(next);
    },
  };
}

/** Reviewed carry-forward: choose earlier messages to copy into a new thread's draft. Nothing is sent from here. */
export function CarryForwardDialog(props: CarryForwardDialogProps, scope?: Scope): HTMLElement {
  return createCarryForwardDialog(scope, props).element;
}
