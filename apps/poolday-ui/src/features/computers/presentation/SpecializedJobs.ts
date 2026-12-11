import { nextId, setChildren, createSlot, type Scope } from '@reploid/poolday-dom';
import {
  Row,
  Stack,
  Text,
  createButton,
  createFilePicker,
  createSingleChoice,
  createStatusLine,
  createText,
  createToggle,
  errorMessage,
} from '@reploid/poolday-ui';
import { computers as t } from '../../../l10n/computers';
import type { ComputersServices } from '../domain/services';

const IMPORT = '__import__';

function createSpecializedHandles(
  scope: Scope,
  models: ReadonlyArray<{ readonly id: string; readonly label: string }>,
  initialModel: string,
  onModel: (value: string) => void,
  onFiles: (files: File[]) => void,
  onApprove: (next: boolean) => void,
) {
  const reasonId = nextId('operation-reason');
  const pickerBtn = createButton({ variant: 'quiet', icon: 'upload', label: t.specialized.chooseDescriptor });
  return {
    modelChoice: createSingleChoice<string>({ label: t.specialized.model, value: initialModel, onChange: onModel, options: [], data: { 'data-operation-model': true } }),
    helpText: createText(scope, { variant: 'small', muted: true, children: '' }),
    pickerBtn,
    filePicker: createFilePicker({ label: t.specialized.descriptor, accept: '.json', onFiles, data: { 'data-operation-settings': true }, children: () => pickerBtn.element }),
    pickerSlot: createSlot(),
    approveToggle: createToggle({ title: t.specialized.approve, status: t.specialized.approveStatus, checked: false, onChange: onApprove, data: { 'data-operation-approve': true } }),
    toggleBtn: createButton({ variant: 'primary', label: t.specialized.share, describedBy: reasonId, data: { 'data-operation-toggle': true } }),
    statusLine: createStatusLine({ data: { 'data-operation-status': true }, children: '' }),
    reasonId,
    reasonLine: createStatusLine({ id: reasonId, data: { 'data-operation-reason': true }, children: '' }),
    models,
  };
}

/** Specialized model jobs: an operator shares one approved capability; shown on the operator page only. */
export function createSpecializedJobs(scope: Scope, services: ComputersServices): HTMLDivElement {
  const operations = services.operations;
  const models = operations.models();
  let model = models[0]?.id ?? IMPORT;
  let file: File | null = null;
  let approved = false;
  let error = '';
  let pending = false;
  let revision = 0;

  const change = (next: () => void): void => { revision += 1; next(); approved = false; sync(); };
  const h = createSpecializedHandles(scope, models, model, (v) => change(() => { model = v; }), (files) => change(() => { file = files[0] ?? null; }), (next) => { approved = next; sync(); });

  const toggle = async (): Promise<void> => {
    const active = operations.getState().phase !== 'idle';
    error = ''; sync();
    if (active) { await operations.stop().catch((c: unknown) => { error = errorMessage(c); }); if (!scope.disposed) sync(); return; }
    if (pending) return;
    pending = true;
    const attempt = revision;
    try { if (attempt === revision) await operations.start({ ...(model === IMPORT ? { file: file as File } : { modelId: model }), approved }); }
    catch (cause) { error = errorMessage(cause); }
    finally { pending = false; if (!scope.disposed) sync(); }
  };

  const sync = (): void => {
    const state = operations.getState();
    const active = state.phase !== 'idle';
    h.modelChoice.update({ label: t.specialized.model, value: model, disabled: active, onChange: (v) => change(() => { model = v; }), options: [...models.map((item) => ({ value: item.id, title: item.label })), { value: IMPORT, title: t.specialized.importChoice, status: file?.name ?? '' }], data: { 'data-operation-model': true } });
    h.helpText.update({ variant: 'small', muted: true, children: model === IMPORT ? t.specialized.importHelp : t.specialized.modelHelp });
    if (model === IMPORT) {
      h.filePicker.update({ label: t.specialized.descriptor, accept: '.json', onFiles: (files) => change(() => { file = files[0] ?? null; }), data: { 'data-operation-settings': true }, children: (open) => { h.pickerBtn.update({ variant: 'quiet', icon: 'upload', label: t.specialized.chooseDescriptor, onPress: active ? undefined : open }); return h.pickerBtn.element; } });
      setChildren(h.pickerSlot, h.filePicker.element);
    } else setChildren(h.pickerSlot);
    h.approveToggle.update({ title: t.specialized.approve, status: t.specialized.approveStatus, checked: approved, disabled: active, onChange: (next) => { approved = next; sync(); }, data: { 'data-operation-approve': true } });
    h.toggleBtn.update({ variant: 'primary', label: active ? t.specialized.stop : t.specialized.share, pressed: active, onPress: state.phase === 'stopping' || (!active && !approved) ? undefined : () => void toggle(), describedBy: h.reasonId, data: { 'data-operation-toggle': true } });
    h.statusLine.update({ data: { 'data-operation-status': true }, children: error || state.status });
    h.reasonLine.update({ id: h.reasonId, data: { 'data-operation-reason': true }, children: !active && !approved ? t.specialized.reason : '' });
  };

  scope.subscribe(operations.subscribe, sync);
  sync();
  return Stack({ gap: 'md', data: { 'data-operation-sharing': true }, children: [h.modelChoice.element, h.helpText.element, h.pickerSlot, Text({ variant: 'small', muted: true, children: operations.limits() }), h.approveToggle.element, Row({ children: [h.toggleBtn.element, h.statusLine.element] }), h.reasonLine.element, Text({ variant: 'small', muted: true, children: t.specialized.weights })] });
}
