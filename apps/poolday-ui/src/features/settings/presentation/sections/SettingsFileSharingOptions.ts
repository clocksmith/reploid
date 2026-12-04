import { createSlot, setChildren, type Scope } from '@reploid/poolday-dom';
import {
  Stack,
  Text,
  createApprovalDialog,
  createButton,
  createDisclosure,
  createField,
  createSheet,
  createSingleChoice,
  createStatusLine,
  createText,
  createToggle,
  errorMessage,
  type ControlHandle,
} from '@reploid/poolday-ui';
import { settingsStrings as t } from '../../../../l10n/settings';
import type {
  FileDownload,
  FileMode,
  FileSharingSelection,
  FileSharingView,
  SettingsServices,
  SettingsSnapshot,
} from '../../domain/services';

export type FileSharingOptionsProps = { readonly services: SettingsServices; readonly snapshot: SettingsSnapshot };

function createAllowanceControls(services: SettingsServices, onStage: (c: Partial<FileSharingSelection>) => void, onOpenPicker: (id: string | null) => void, onReview: (d: FileDownload | null) => void) {
  const { choices } = services;
  const chooseModelBtn = createButton({ label: t.chooseModel, hasPopup: 'dialog', data: { 'data-choose-download-model': true } });
  const allowanceField = createField({ type: 'number', label: choices.downloadAllowance.label, help: choices.downloadAllowance.help, value: '', min: 1, onChange: (allowance) => onStage({ allowance }), data: { 'data-file-download': true } });
  const suggestedBtn = createButton({ variant: 'quiet', label: '' });
  const suggestedSlot = createSlot();
  const reviewBtn = createButton({ label: t.reviewDownload, hasPopup: 'dialog', data: { 'data-review-file-download': true } });
  const issueLine = createStatusLine({ children: '' });
  const issueSlot = createSlot();
  const container = createSlot();
  setChildren(container, chooseModelBtn.element, allowanceField.element, suggestedSlot, Stack({ gap: 'xs', children: [reviewBtn.element, issueSlot] }));

  const update = (files: FileSharingView): void => {
    const selected = files.models.find((model) => model.id === files.modelId);
    chooseModelBtn.update({ label: selected?.name ?? t.chooseModel, hasPopup: 'dialog', accessibleLabel: selected ? t.changeModel(selected.name) : t.chooseModel, disabled: files.modelDisabled || !files.models.length, onPress: () => onOpenPicker(files.modelId), data: { 'data-choose-download-model': true } });
    allowanceField.update({ type: 'number', label: choices.downloadAllowance.label, help: choices.downloadAllowance.help, value: files.allowance, min: 1, max: files.allowanceMax, disabled: files.allowanceDisabled, onChange: (allowance) => onStage({ allowance }), data: { 'data-file-download': true } });
    if (files.suggestedAllowance !== null) { const s = files.suggestedAllowance; suggestedBtn.update({ variant: 'quiet', label: t.useFullSize(s), onPress: () => onStage({ allowance: String(s) }) }); setChildren(suggestedSlot, suggestedBtn.element); }
    else setChildren(suggestedSlot);
    reviewBtn.update({ label: t.reviewDownload, hasPopup: 'dialog', disabled: !files.download, onPress: () => onReview(files.download), data: { 'data-review-file-download': true } });
    if (files.downloadIssue) { issueLine.update({ children: files.downloadIssue }); setChildren(issueSlot, issueLine.element); }
    else setChildren(issueSlot);
  };
  return { element: container, update };
}

function createApprovalReviewDialog(scope: Scope, onCancel: () => void, onConfirm: (d: FileDownload) => void) {
  const approvalName = createText(scope, { children: '' });
  const approvalMode = createText(scope, { variant: 'small', children: '' });
  const approvalLimit = createText(scope, { variant: 'small', children: '' });
  const approvalBody = Stack({ gap: 'sm', children: [approvalName.element, approvalMode.element, approvalLimit.element, Text({ variant: 'small', muted: true, children: t.allowancePolicy })] });
  const approvalSlot = createSlot();
  const dialog = createApprovalDialog(scope, { title: t.reviewDownload, open: false, onCancel, closeLabel: t.close, cancelLabel: t.cancel, confirmLabel: t.allowDownloads, confirmData: { 'data-confirm-file-download': true }, children: approvalSlot });

  let wasOpen = false;
  const update = (download: FileDownload | null, files: FileSharingView): void => {
    if (!download) {
      if (!wasOpen) return;
      wasOpen = false;
      setChildren(approvalSlot);
      dialog.update({ title: t.reviewDownload, open: false, onCancel, closeLabel: t.close, cancelLabel: t.cancel, confirmLabel: t.allowDownloads, confirmData: { 'data-confirm-file-download': true }, children: approvalSlot });
      return;
    }
    wasOpen = true;
    approvalName.update({ children: download.name });
    approvalMode.update({ variant: 'small', children: files.modes.find(({ value }) => value === download.mode)?.title });
    approvalLimit.update({ variant: 'small', children: t.maximumTotal(download.limitLabel) });
    setChildren(approvalSlot, approvalBody);
    dialog.update({ title: t.reviewDownload, open: true, onCancel, closeLabel: t.close, cancelLabel: t.cancel, confirmLabel: download.mode === 'full-model' ? t.confirmDownload : t.allowDownloads, onConfirm: () => onConfirm(download), confirmData: { 'data-confirm-file-download': true }, children: approvalSlot });
  };
  return { element: dialog.element, update };
}

function createFileSharingHandles(scope: Scope, props: FileSharingOptionsProps, state: { selection: FileSharingSelection }, handlers: { onToggle: (on: boolean) => void; onStage: (c: Partial<FileSharingSelection>) => void; onOpenPicker: (id: string | null) => void; onClosePicker: () => void; onBrowseModel: (id: string) => void; onChooseModel: (id: string) => void; onReview: (d: FileDownload | null) => void; onConfirm: (d: FileDownload) => void }) {
  const { choices } = props.services;
  const modeChoice = createSingleChoice<FileMode>({ label: choices.filesToShare.label, value: state.selection.mode, onChange: (mode) => handlers.onStage({ mode }), options: [] });
  const allowanceSlot = createSlot();
  const limitsSlot = createSlot();
  const pickerChoice = createSingleChoice<string>({ label: choices.downloadModel.label, labelHidden: true, value: null, onChange: (id, input) => (input.browsing ? handlers.onBrowseModel(id) : handlers.onChooseModel(id)), onCommit: handlers.onChooseModel, autoFocusChecked: true, options: [], data: { 'data-contribution-models': true } });
  return {
    toggle: createToggle({ icon: 'copy', title: choices.shareModelFiles.label, help: choices.shareModelFiles.help, checked: false, onChange: handlers.onToggle, controlData: { 'data-toggle-file-contribution': true }, data: { 'data-file-sharing-row': true } }),
    errorLine: createStatusLine({ muted: false, children: '' }), errorSlot: createSlot(),
    progressLine: createStatusLine({ muted: false, data: { 'data-file-progress': true }, children: '' }), progressSlot: createSlot(),
    modeChoice, allowanceControls: createAllowanceControls(props.services, handlers.onStage, handlers.onOpenPicker, handlers.onReview), allowanceSlot,
    limitsText: createText(scope, { variant: 'small', muted: true, data: { 'data-file-limits': true }, children: '' }), limitsSlot,
    optionsDisclosure: createDisclosure({ quiet: true, summary: t.downloadOptions, data: { 'data-model-sharing-limits': true }, children: Stack({ gap: 'md', children: [modeChoice.element, allowanceSlot, limitsSlot] }) }),
    pickerChoice, pickerSheet: createSheet(scope, { title: t.chooseModel, closeLabel: t.close, open: false, onClose: handlers.onClosePicker, children: pickerChoice.element }),
    approvalReview: createApprovalReviewDialog(scope, () => handlers.onReview(null), handlers.onConfirm),
  };
}

function syncFileSharingHandles(
  h: ReturnType<typeof createFileSharingHandles>,
  props: FileSharingOptionsProps,
  files: FileSharingView,
  state: { error: string; picker: { modelId: string | null } | null; download: FileDownload | null },
  pickerWasOpen: boolean,
  handlers: { onToggle: (on: boolean) => void; onStage: (c: Partial<FileSharingSelection>) => void; onClosePicker: () => void; onBrowseModel: (id: string) => void; onChooseModel: (id: string) => void },
): boolean {
  const { choices } = props.services;
  h.toggle.update({ icon: 'copy', title: choices.shareModelFiles.label, help: choices.shareModelFiles.help, status: files.status, checked: files.enabled, disabled: files.toggleDisabled, onChange: handlers.onToggle, controlData: { 'data-toggle-file-contribution': true }, data: { 'data-file-sharing-row': true } });
  if (state.error) { h.errorLine.update({ muted: false, children: state.error }); setChildren(h.errorSlot, h.errorLine.element); } else setChildren(h.errorSlot);
  if (files.progress) { h.progressLine.update({ muted: false, data: { 'data-file-progress': true }, children: files.progress }); setChildren(h.progressSlot, h.progressLine.element); } else setChildren(h.progressSlot);
  h.modeChoice.update({ label: choices.filesToShare.label, value: files.mode, onChange: (mode) => handlers.onStage({ mode }), options: files.modes.map(({ value, title, status, disabled }) => ({ value, title, status, disabled, inputData: { 'data-file-mode': value } })) });
  if (files.allowanceShown) { h.allowanceControls.update(files); setChildren(h.allowanceSlot, h.allowanceControls.element); } else setChildren(h.allowanceSlot);
  if (files.limits) { h.limitsText.update({ variant: 'small', muted: true, data: { 'data-file-limits': true }, children: files.limits }); setChildren(h.limitsSlot, h.limitsText.element); } else setChildren(h.limitsSlot);
  const pickerOpen = state.picker !== null;
  if (pickerOpen || pickerWasOpen) {
    h.pickerChoice.update({ label: choices.downloadModel.label, labelHidden: true, value: state.picker?.modelId ?? null, onChange: (id, input) => (input.browsing ? handlers.onBrowseModel(id) : handlers.onChooseModel(id)), onCommit: handlers.onChooseModel, autoFocusChecked: true, disabled: files.modelDisabled, options: files.models.map(({ id, name }) => ({ value: id, title: name, data: { 'data-contribution-model': id } })), data: { 'data-contribution-models': true } });
    h.pickerSheet.update({ title: t.chooseModel, closeLabel: t.close, open: pickerOpen, onClose: handlers.onClosePicker, children: h.pickerChoice.element });
  }
  h.approvalReview.update(state.download, files);
  return pickerOpen;
}

/** Creates an updatable FileSharingOptions handle preserving toggles, disclosures, number fields, and dialogs. */
export function createFileSharingOptions(scope: Scope, initialProps: FileSharingOptionsProps): ControlHandle<HTMLDivElement, FileSharingOptionsProps> {
  let props = initialProps;
  const state = { selection: { modelId: null, mode: props.snapshot.defaultFileMode, allowance: null } as FileSharingSelection, picker: null as { modelId: string | null } | null, download: null as FileDownload | null, error: '' };
  let pickerWasOpen = false;
  const rootSlot = createSlot();
  const run = (action: () => Promise<unknown>): void => { state.error = ''; sync(); void action().catch((c: unknown) => { state.error = errorMessage(c); if (!scope.disposed) sync(); }); };
  const handlers = {
    onToggle: (on: boolean) => run(() => props.services.setFileSharing(on)),
    onStage: (c: Partial<FileSharingSelection>) => { state.selection = { ...state.selection, ...c }; sync(); },
    onOpenPicker: (modelId: string | null) => { state.picker = { modelId }; sync(); },
    onClosePicker: () => { state.picker = null; sync(); },
    onBrowseModel: (modelId: string) => { state.picker = { modelId }; sync(); },
    onChooseModel: (modelId: string) => { state.selection = { ...state.selection, modelId }; state.picker = null; sync(); },
    onReview: (download: FileDownload | null) => { state.download = download; sync(); },
    onConfirm: (d: FileDownload) => { state.download = null; sync(); run(() => props.services.downloadFiles(d)); },
  };
  const h = createFileSharingHandles(scope, props, state, handlers);
  const body = Stack({ gap: 'sm', children: [h.toggle.element, h.errorSlot, h.progressSlot, h.optionsDisclosure.element, h.pickerSheet.element, h.approvalReview.element] });
  let mounted = false;

  const sync = (): void => {
    const files = props.snapshot.fileSharing(state.selection);
    if (!files) { if (mounted) { mounted = false; setChildren(rootSlot); } return; }
    if (!mounted) { mounted = true; setChildren(rootSlot, body); }
    pickerWasOpen = syncFileSharingHandles(h, props, files, state, pickerWasOpen, handlers);
  };
  sync();
  return { element: rootSlot, update(next) { props = next; sync(); } };
}
