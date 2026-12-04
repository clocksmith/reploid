import { createSlot, keyedList, setChildren, type Scope } from '@reploid/poolday-dom';
import {
  List,
  Section,
  Stack,
  createApprovalDialog,
  createButton,
  createListItem,
  createStatusLine,
  createText,
  createToggle,
  type ControlHandle,
} from '@reploid/poolday-ui';
import { settingsStrings as t } from '../../../../l10n/settings';
import type { SettingsServices, StoredDownload } from '../../domain/services';
import { createFileSharingOptions } from './SettingsFileSharingOptions';

const message = (cause: unknown): string => (cause instanceof Error ? cause.message : String(cause));

export type StorageSectionProps = { readonly services: SettingsServices };

function createStoredRow(initial: StoredDownload, onRemove: (row: StoredDownload) => void) {
  let current = initial;
  const removeBtn = createButton({ variant: 'quiet', label: t.remove, accessibleLabel: t.removeModel(initial.name), onPress: () => onRemove(current), data: { 'data-storage-remove': initial.id } });
  const item = createListItem({ title: initial.label, trailing: removeBtn.element, data: { 'data-stored-model': initial.id } });
  return {
    element: item.element,
    update(next: StoredDownload) {
      current = next;
      removeBtn.update({ variant: 'quiet', label: t.remove, accessibleLabel: t.removeModel(next.name), onPress: () => onRemove(current), data: { 'data-storage-remove': next.id } });
      item.update({ title: next.label, trailing: removeBtn.element, data: { 'data-stored-model': next.id } });
    },
  };
}

function createStorageHandles(scope: Scope, props: StorageSectionProps, onRefresh: () => void, onPickRemove: (row: StoredDownload) => void, onCancelRemove: () => void) {
  const rowsStack = Stack({ gap: 'sm', data: { 'data-stored-models': true } });
  const rowsList = keyedList(rowsStack, (row: StoredDownload) => row.id, (row) => createStoredRow(row, onPickRemove));
  scope.onCleanup(() => rowsList.dispose());
  const rowsWrapSlot = createSlot();
  const statusLine = createStatusLine({ data: { 'data-storage-status': true }, children: '' });
  const refreshBtn = createButton({ variant: 'quiet', label: t.refresh, onPress: onRefresh, data: { 'data-storage-refresh': true } });
  const removeNameText = createText(scope, { data: { 'data-storage-remove-name': true }, children: '' });
  const removeBody = Stack({ gap: 'sm', children: [removeNameText.element, createText(scope, { variant: 'small', muted: true, children: t.removeNote }).element] });

  return {
    autoToggle: createToggle({ icon: 'download', title: props.services.choices.automaticDownloads.label, help: props.services.choices.automaticDownloads.help, checked: Boolean(props.services.snapshot.getState().automaticDownloads), onChange: () => undefined, controlData: { 'data-automatic-downloads': true } }),
    autoSlot: createSlot(),
    downloadErrorLine: createStatusLine({ muted: false, children: '' }), downloadErrorSlot: createSlot(),
    rowsStack, rowsList, rowsWrapSlot, statusLine,
    storageSummaryText: createText(scope, { variant: 'small', muted: true, data: { 'data-settings-storage-summary': true }, children: '' }),
    storageBlock: Stack({ gap: 'sm', data: { 'data-model-storage': true }, children: [rowsWrapSlot, createListItem({ title: statusLine.element, trailing: refreshBtn.element }).element] }),
    storageSlot: createSlot(),
    fileSharing: createFileSharingOptions(scope, { services: props.services, snapshot: props.services.snapshot.getState() }),
    removeNameText, removeBody,
    removeErrorText: createText(scope, { as: 'span', variant: 'small', data: { 'data-storage-remove-error': true }, children: '' }),
    removeDialog: createApprovalDialog(scope, { title: t.removeTitle, open: false, onCancel: onCancelRemove, closeLabel: t.close, cancelLabel: t.cancel, confirmLabel: t.removeConfirm, cancelData: { 'data-storage-cancel': true }, confirmData: { 'data-storage-confirm': true }, data: { 'data-storage-dialog': true }, children: removeBody }),
  };
}

type StorageState = { rows: ReadonlyArray<StoredDownload>; status: string; downloadError: string; removing: StoredDownload | null; removeError: string | null; busy: boolean };

function syncStorageHandles(
  scope: Scope,
  h: ReturnType<typeof createStorageHandles>,
  services: SettingsServices,
  state: StorageState,
  actions: { onAutoToggle: (enabled: boolean) => void; onCancelRemove: () => void; onConfirmRemove: () => void },
): void {
  const snapshot = services.snapshot.getState();
  if (snapshot.automaticDownloads !== null) {
    h.autoToggle.update({ icon: 'download', title: services.choices.automaticDownloads.label, help: services.choices.automaticDownloads.help, checked: snapshot.automaticDownloads, onChange: actions.onAutoToggle, controlData: { 'data-automatic-downloads': true } });
    setChildren(h.autoSlot, h.autoToggle.element);
  } else setChildren(h.autoSlot);

  if (state.downloadError) { h.downloadErrorLine.update({ muted: false, children: state.downloadError }); setChildren(h.downloadErrorSlot, h.downloadErrorLine.element); }
  else setChildren(h.downloadErrorSlot);

  if (services.storage) {
    if (state.rows.length > 0) { h.rowsList.update(state.rows); setChildren(h.rowsWrapSlot, h.rowsStack); }
    else { h.rowsList.update([]); setChildren(h.rowsWrapSlot); }
    h.statusLine.update({ data: { 'data-storage-status': true }, children: state.status });
    setChildren(h.storageSlot, h.storageBlock);
  } else {
    h.storageSummaryText.update({ variant: 'small', muted: true, data: { 'data-settings-storage-summary': true }, children: snapshot.storageSummary });
    setChildren(h.storageSlot, h.storageSummaryText.element);
  }

  h.fileSharing.update({ services, snapshot });
  h.removeNameText.update({ data: { 'data-storage-remove-name': true }, children: state.removing?.name ?? '' });
  if (state.removeError) h.removeErrorText.update({ as: 'span', variant: 'small', data: { 'data-storage-remove-error': true }, children: state.removeError });
  h.removeDialog.update({ title: t.removeTitle, open: state.removing !== null, onCancel: actions.onCancelRemove, closeLabel: t.close, cancelLabel: t.cancel, confirmLabel: t.removeConfirm, onConfirm: state.busy ? undefined : actions.onConfirmRemove, cancelData: { 'data-storage-cancel': true }, confirmData: { 'data-storage-confirm': true }, data: { 'data-storage-dialog': true }, status: state.removeError ? h.removeErrorText.element : undefined, children: h.removeBody });
  void scope;
}

/** Creates an updatable StorageSection handle subscribing to `services.snapshot` on `scope`. */
export function createStorageSection(scope: Scope, initialProps: StorageSectionProps): ControlHandle<HTMLElement, StorageSectionProps> {
  let props = initialProps;
  const state: StorageState = { rows: [], status: '', downloadError: '', removing: null, removeError: null, busy: false };
  let listToken = 0;
  scope.onCleanup(() => { listToken += 1; });

  const loadStorage = (): void => {
    const storage = props.services.storage;
    if (!storage) return;
    const token = ++listToken;
    state.status = t.checkingFiles; sync();
    storage.list().then(
      (list) => { if (!scope.disposed && token === listToken) { state.rows = list; state.status = t.storedModels(list.length); sync(); } },
      (cause: unknown) => { if (!scope.disposed && token === listToken) { state.status = message(cause); sync(); } },
    );
  };
  const confirmRemove = (): void => {
    const storage = props.services.storage;
    if (!storage || !state.removing || state.busy) return;
    state.busy = true; sync();
    storage.remove(state.removing.id)
      .then(() => { if (!scope.disposed) { state.removing = null; loadStorage(); } }, (c: unknown) => { if (!scope.disposed) state.removeError = message(c); })
      .finally(() => { state.busy = false; if (!scope.disposed) sync(); });
  };
  const h = createStorageHandles(scope, props, loadStorage, (row) => { state.removeError = null; state.removing = row; sync(); }, () => { state.removing = null; sync(); });
  const actions = {
    onAutoToggle: (enabled: boolean) => { state.downloadError = ''; sync(); void props.services.setAutomaticDownloads(enabled).catch((c: unknown) => { state.downloadError = message(c); if (!scope.disposed) sync(); }); },
    onCancelRemove: () => { state.removing = null; sync(); },
    onConfirmRemove: confirmRemove,
  };
  const sync = (): void => syncStorageHandles(scope, h, props.services, state, actions);

  let subScope: Scope | null = null;
  let subServices: SettingsServices | null = null;
  const subscribe = (): void => {
    if (subServices === props.services) return;
    subScope?.dispose(); subServices = props.services; subScope = scope.child();
    subScope.subscribe(props.services.snapshot.subscribe, sync);
    loadStorage();
  };
  subscribe();
  sync();
  const element = Section({ title: t.storage, help: t.storageHelp, data: { 'data-settings-storage': true }, children: [List({ children: [h.autoSlot, h.downloadErrorSlot, h.storageSlot, h.fileSharing.element] }), h.removeDialog.element] });
  return { element, update(next) { const changed = props.services.storage !== next.services.storage; props = next; subscribe(); if (changed) loadStorage(); sync(); } };
}

/** Storage section: automatic downloads, stored models with guarded removal, and file sharing. */
export function StorageSection(props: StorageSectionProps, scope: Scope): HTMLElement {
  return createStorageSection(scope, props).element;
}
