import { createSlot, keyedList, nextId, setChildren, type DomChild, type Scope } from '@reploid/poolday-dom';
import {
  EmptyState,
  Icon,
  List,
  Row,
  Section,
  Stack,
  StatusLine,
  Text,
  createButton,
  createDetailSheet,
  createDisclosure,
  createFacts,
  createFilePicker,
  createList,
  createListItem,
  createNotice,
  createProgress,
  createScopedSlot,
  createSheet,
  createSingleChoice,
  createStatusLine,
  createText,
  createToggle,
  errorMessage,
  type ControlHandle,
} from '@reploid/poolday-ui';
import { computers as t } from '../../../l10n/computers';
import type {
  ComputersServices,
  ComputersView,
  DiagnosticView,
  ProductionView,
  ShareableModel,
  WeightSupplyView,
} from '../domain/services';

const IMPORT = '__import__';

function createModelRows(scope: Scope, initialModels: ReadonlyArray<ShareableModel>, onChoose: (id: string) => void) {
  const listEl = List({ data: { 'data-production-model-buttons': true }, children: null });
  const rows = keyedList(
    listEl,
    (model: ShareableModel) => model.id,
    (initialModel) => {
      let current = initialModel;
      const nextIcon = Icon({ name: 'next', size: 'sm' });
      const item = createListItem({
        icon: 'model', title: current.name, status: current.status, label: `${current.name}: ${current.label}`,
        disabled: current.disabled, onPress: () => onChoose(current.id),
        trailing: nextIcon, data: { 'data-production-model': current.id },
      });
      return {
        element: item.element,
        update(next: ShareableModel) {
          current = next;
          item.update({
            icon: 'model', title: next.name, status: next.status, label: `${next.name}: ${next.label}`,
            disabled: next.disabled, onPress: () => onChoose(current.id),
            trailing: nextIcon, data: { 'data-production-model': next.id },
          });
        },
      };
    },
  );
  scope.onCleanup(() => rows.dispose());
  rows.update(initialModels);
  return { element: listEl, update: (models: ReadonlyArray<ShareableModel>) => rows.update(models) };
}

type ProductionProps = {
  readonly view: ProductionView;
  readonly services: ComputersServices;
  readonly onStartSharing: (modelId: string | null) => void;
};

function createProductionPreparingView(onCancel: () => void) {
  const status = createStatusLine({ muted: false, children: '' });
  const progress = createProgress({ label: t.production.preparation });
  const cancelBtn = createButton({ variant: 'quiet', label: t.production.cancel, onPress: onCancel, data: { 'data-production-cancel': true } });
  const element = Stack({ gap: 'xs', data: { 'data-production-preparing': true }, children: [status.element, progress.element, Row({ children: cancelBtn.element })] });
  const update = (info: NonNullable<ProductionView['progress']>, pending: boolean): void => {
    status.update({ muted: false, children: info.message });
    progress.update({ label: t.production.preparation, ...(info.value !== null && info.max !== null ? { value: info.value, max: info.max } : {}) });
    cancelBtn.update({ variant: 'quiet', label: t.production.cancel, onPress: pending ? undefined : onCancel, data: { 'data-production-cancel': true } });
  };
  return { element, update };
}

function createProductionHandles(scope: Scope, initial: ProductionProps, choose: (id: string) => void, onCancel: () => void, onOpenModels: () => void, onCloseModels: () => void) {
  const historyStatus = createStatusLine({ children: '' });
  const historyRecordsContainer = Stack({ gap: 'xs', data: { 'data-production-history-records': true } });
  const historyList = keyedList(
    historyRecordsContainer,
    (row: ProductionView['history']['records'][number]) => row.id,
    (row) => {
      const line = createText(scope, { variant: 'small', children: `${row.model} · ${row.at} · ${row.tokens}` });
      return { element: line.element, update: (next) => line.update({ variant: 'small', children: `${next.model} · ${next.at} · ${next.tokens}` }) };
    },
  );
  scope.onCleanup(() => historyList.dispose());

  const historyBody: DomChild[] = [Text({ variant: 'caption', muted: true, children: t.production.contributionsHelp }), historyStatus.element, historyRecordsContainer];
  const setupEmpty = createSlot();
  const setupModels = createModelRows(scope, initial.view.models, choose);
  const sheetModels = createModelRows(scope, initial.view.models, choose);
  const changeModelBtn = createButton({ variant: 'quiet', label: t.production.changeModel, hasPopup: 'dialog', onPress: onOpenModels, data: { 'data-production-model-options': true } });
  return {
    errorNotice: createNotice({ tone: 'error', data: { 'data-production-error': true }, children: null }),
    localSlot: createSlot(),
    workText: createText(scope, { variant: 'small', muted: true, data: { 'data-production-work': true } }),
    workSlot: createSlot(),
    metricsFacts: createFacts(scope, { items: [] }),
    metricsSlot: createSlot(),
    progressSlot: createSlot(),
    preparing: createProductionPreparingView(onCancel),
    settlementNode: Text({ variant: 'caption', muted: true, data: { 'data-production-settlement': true }, children: t.production.settlement }),
    settlementSlot: createSlot(),
    setupModels,
    setupEmpty,
    setupStack: Stack({ gap: 'xs', data: { 'data-production-setup-actions': true }, children: [Text({ variant: 'label', children: t.production.choose }), setupEmpty] }),
    setupSlot: createSlot(),
    notesSlot: createSlot(),
    changeModelRow: Row({ children: changeModelBtn.element }),
    changeModelSlot: createSlot(),
    historyStatus,
    historyList,
    historyBody,
    historyDisclosure: createDisclosure({ quiet: true, summary: t.production.contributions, statusData: { 'data-production-history-count': true }, data: { 'data-production-history': true }, children: historyBody }),
    sheetModels,
    modelsSheet: createSheet(scope, { title: t.production.changeModel, open: false, onClose: onCloseModels, closeLabel: t.close, data: { 'data-production-model-dialog': true }, children: sheetModels.element }),
  };
}

function syncProductionHandles(
  h: ReturnType<typeof createProductionHandles>,
  view: ProductionView,
  error: string,
  pending: boolean,
  modelsOpen: boolean,
  onCloseModels: () => void,
): void {
  h.errorNotice.update({ tone: 'error', data: { 'data-production-error': true }, children: error || view.error || null });
  setChildren(h.localSlot, view.local.length > 0 ? Row({ data: { 'data-production-local': true }, children: view.local.map((line) => Text({ as: 'span', variant: 'small', children: line })) }) : null);
  if (view.work) { h.workText.update({ variant: 'small', muted: true, data: { 'data-production-work': true }, children: view.work }); setChildren(h.workSlot, h.workText.element); }
  else setChildren(h.workSlot);
  if (view.metrics.length > 0) { h.metricsFacts.update({ items: view.metrics }); setChildren(h.metricsSlot, h.metricsFacts.element); }
  else setChildren(h.metricsSlot);
  if (view.progress) { h.preparing.update(view.progress, pending); setChildren(h.progressSlot, h.preparing.element); }
  else setChildren(h.progressSlot);
  setChildren(h.settlementSlot, view.settlement ? h.settlementNode : null);
  if (view.setup) {
    if (view.models.length > 0) { h.setupModels.update(view.models); setChildren(h.setupEmpty, h.setupModels.element); }
    else setChildren(h.setupEmpty, EmptyState({ title: view.empty, description: view.emptyTitle || undefined, data: { 'data-production-model-empty': true } }));
    setChildren(h.setupSlot, h.setupStack);
  } else setChildren(h.setupSlot);
  setChildren(h.notesSlot, view.selectionNotes.length > 0 ? Stack({ gap: 'xs', data: { 'data-production-selection-notes': true }, children: view.selectionNotes.map((line) => Text({ variant: 'caption', muted: true, children: line })) }) : null);
  setChildren(h.changeModelSlot, view.changeModel ? h.changeModelRow : null);
  h.historyStatus.update({ children: view.history.status });
  h.historyList.update(view.history.records);
  h.historyDisclosure.update({ quiet: true, summary: t.production.contributions, status: view.history.count || undefined, statusData: { 'data-production-history-count': true }, data: { 'data-production-history': true }, children: h.historyBody });
  h.sheetModels.update(view.models);
  h.modelsSheet.update({ title: t.production.changeModel, open: modelsOpen, onClose: onCloseModels, closeLabel: t.close, data: { 'data-production-model-dialog': true }, children: h.sheetModels.element });
}

function createProduction(scope: Scope, initial: ProductionProps): ControlHandle<HTMLDivElement, ProductionProps> {
  let props = initial;
  let modelsOpen = false;
  let error = '';
  let pending = false;

  const choose = (id: string): void => { modelsOpen = false; sync(); props.onStartSharing(id); };
  const onCancel = (): void => {
    pending = true; error = ''; sync();
    props.services.device.cancelPreparation()
      .catch((cause: unknown) => { error = errorMessage(cause); })
      .finally(() => { pending = false; if (!scope.disposed) sync(); });
  };
  const h = createProductionHandles(scope, initial, choose, onCancel, () => { modelsOpen = true; sync(); }, () => { modelsOpen = false; sync(); });
  const sync = (): void => syncProductionHandles(h, props.view, error, pending, modelsOpen, () => { modelsOpen = false; sync(); });
  sync();

  const element = Stack({
    gap: 'md',
    data: { 'data-production-surface': true },
    children: [h.errorNotice.element, h.localSlot, h.workSlot, h.metricsSlot, h.progressSlot, h.settlementSlot, h.setupSlot, h.notesSlot, h.changeModelSlot, h.historyDisclosure.element, h.modelsSheet.element],
  });
  return { element, update(next) { props = next; sync(); } };
}

type AvailableDiagnosticView = Extract<DiagnosticView, { available: true }>;
type DiagnosticProps = { readonly view: AvailableDiagnosticView; readonly services: ComputersServices };

function createDiagnostic(scope: Scope, initial: DiagnosticProps): ControlHandle<HTMLDivElement, DiagnosticProps> {
  let props = initial;
  let error = '';

  const run = (work: () => Promise<unknown>): void => {
    error = ''; sync();
    work().catch((cause: unknown) => { error = errorMessage(cause); if (!scope.disposed) sync(); });
  };
  const runBtn = createButton({ label: t.diagnostic.run, data: { 'data-gpu-check': true } });
  const stopBtn = createButton({ label: t.diagnostic.stop, onPress: () => props.services.preferences.cancel(), data: { 'data-gpu-stop': true } });
  const stopSlot = createSlot();
  const resultStatus = createStatusLine({ muted: false, data: { 'data-gpu-result': true }, children: '' });
  const hardwareText = createText(scope, { variant: 'caption', muted: true });
  const hardwareSlot = createSlot();
  const baselineText = createText(scope, { variant: 'caption', muted: true, data: { 'data-gpu-baseline': true } });
  const saveBtn = createButton({ variant: 'quiet', label: t.diagnostic.save, data: { 'data-gpu-save': true } });
  const clearBtn = createButton({ variant: 'quiet', label: t.diagnostic.clear, data: { 'data-gpu-clear': true } });
  const clearSlot = createSlot();

  const body = Stack({
    gap: 'md',
    children: [Text({ variant: 'small', muted: true, children: t.diagnostic.explain }), Row({ children: [runBtn.element, stopSlot] }), resultStatus.element, hardwareSlot, baselineText.element, Row({ children: [saveBtn.element, clearSlot] })],
  });
  const sheet = createDetailSheet(scope, { title: t.diagnostic.title, status: initial.view.result || initial.view.baseline, closeLabel: t.close, data: { 'data-computer-diagnostic': true }, children: body });

  const sync = (): void => {
    const { view, services } = props;
    runBtn.update({ label: t.diagnostic.run, onPress: view.busy ? undefined : () => run(() => services.preferences.measure()), data: { 'data-gpu-check': true } });
    setChildren(stopSlot, view.measuring ? stopBtn.element : null);
    resultStatus.update({ muted: false, data: { 'data-gpu-result': true }, children: error || view.error || view.result });
    if (view.hardware) { hardwareText.update({ variant: 'caption', muted: true, children: view.hardware }); setChildren(hardwareSlot, hardwareText.element); }
    else setChildren(hardwareSlot);
    baselineText.update({ variant: 'caption', muted: true, data: { 'data-gpu-baseline': true }, children: view.baseline });
    saveBtn.update({ variant: 'quiet', label: t.diagnostic.save, onPress: view.canSave ? () => run(() => services.preferences.saveBaseline()) : undefined, data: { 'data-gpu-save': true } });
    if (view.baselineStored) {
      clearBtn.update({ variant: 'quiet', label: t.diagnostic.clear, onPress: view.busy ? undefined : () => run(() => services.preferences.clearBaseline()), data: { 'data-gpu-clear': true } });
      setChildren(clearSlot, clearBtn.element);
    } else setChildren(clearSlot);
    sheet.update({ title: t.diagnostic.title, status: view.result || view.baseline, closeLabel: t.close, data: { 'data-computer-diagnostic': true }, children: body });
  };

  sync();
  return { element: sheet.element, update(next) { props = next; sync(); } };
}

type WeightSupplyProps = { readonly view: WeightSupplyView; readonly services: ComputersServices; readonly open: boolean };
const formatWhen = (at: number): string => new Date(at).toLocaleString();

function createWeightSupplyHandles(scope: Scope) {
  const w = t.weightSupply;
  const refreshBtn = createButton({ variant: 'quiet', label: w.refresh, data: { 'data-weight-supply-refresh': true } });
  const headerRow = Row({
    justify: 'between',
    gap: 'sm',
    children: [Stack({ gap: 'xs', children: [Text({ variant: 'label', children: w.title }), Text({ variant: 'caption', muted: true, children: w.help })] }), refreshBtn.element],
  });
  const approvalFacts = createFacts(scope, { items: [] });
  const approvalSlot = createSlot();
  const offerFacts = createFacts(scope, { items: [] });
  const capChoice = createSingleChoice<string>({ label: w.cap, value: null, onChange: () => undefined, options: [], data: { 'data-weight-supply-cap': true } });
  const reasonId = nextId('weight-supply-approve-reason');
  const approveBtn = createButton({ variant: 'primary', label: w.approve, describedBy: reasonId, data: { 'data-weight-supply-approve': true } });
  const approveReason = createStatusLine({ id: reasonId, children: w.approveFirst });
  const offerIdSlot = createSlot();

  const transfersListEl = Stack({ gap: 'xs' });
  const transfersKeyed = keyedList(
    transfersListEl,
    (row: WeightSupplyView['transfers'][number]) => row.id,
    (row) => {
      const data = { 'data-weight-supply-transfer': row.id, 'data-piece': row.pieceId, 'data-delivered-bytes': String(row.deliveredBytes), 'data-consumer': row.consumer };
      const line = createText(scope, { variant: 'caption', muted: true, data, children: `${row.pieceId.slice(7, 19)} · ${row.delivered} · ${row.consumer}` });
      return {
        element: line.element,
        update: (next) => line.update({ variant: 'caption', muted: true, data: { 'data-weight-supply-transfer': next.id, 'data-piece': next.pieceId, 'data-delivered-bytes': String(next.deliveredBytes), 'data-consumer': next.consumer }, children: `${next.pieceId.slice(7, 19)} · ${next.delivered} · ${next.consumer}` }),
      };
    },
  );
  scope.onCleanup(() => transfersKeyed.dispose());

  const transfersDisclosure = createDisclosure({ quiet: true, summary: w.transfers, status: '0', data: { 'data-weight-supply-transfers': true }, children: transfersListEl });
  const transfersSlot = createSlot();
  const noOfferSlot = createSlot();
  const askingLine = StatusLine({ children: w.asking });
  const askingSlot = createSlot();
  const pauseBtn = createButton({ variant: 'quiet', label: w.pause, data: { 'data-weight-supply-pause': true } });
  const pausedLabel = StatusLine({ children: w.paused });
  const pausedLabelSlot = createSlot();
  const pauseRow = Row({ children: [pauseBtn.element, pausedLabelSlot] });
  const pauseSlot = createSlot();
  const errorNotice = createNotice({ tone: 'error', data: { 'data-weight-supply-error': true }, children: null });
  const bodyChildren: DomChild[] = [headerRow, approvalSlot, offerIdSlot, transfersSlot, noOfferSlot, askingSlot, pauseSlot, errorNotice.element];

  return { refreshBtn, approvalFacts, approvalSlot, offerFacts, capChoice, approveBtn, reasonId, approveReason, offerIdSlot, transfersListEl, transfersKeyed, transfersDisclosure, transfersSlot, noOfferSlot, askingLine, askingSlot, pauseBtn, pausedLabel, pausedLabelSlot, pauseRow, pauseSlot, errorNotice, bodyChildren };
}

function syncWeightSupplyOffer(
  h: ReturnType<typeof createWeightSupplyHandles>,
  view: WeightSupplyView,
  offer: WeightSupplyView['offer'],
  state: { cap: string | null; activeOfferId: string | null; offerContainer: HTMLDivElement | null },
  onCapChange: (cap: string) => void,
  onApprove: (offerId: string, bytes: number) => void,
): void {
  const w = t.weightSupply;
  if (view.approval || !offer) {
    state.activeOfferId = null;
    state.offerContainer = null;
    setChildren(h.offerIdSlot);
    return;
  }
  const chosen = view.capOptions.find((option) => String(option.bytes) === state.cap && !option.disabled) ?? null;
  h.offerFacts.update({ items: [[w.download, offer.download], [w.pieces, String(offer.pieces)], [w.offerExpires, formatWhen(offer.expiresAt)]] });
  h.capChoice.update({ label: w.cap, value: chosen ? state.cap : null, onChange: onCapChange, options: view.capOptions.map((o) => ({ value: String(o.bytes), title: o.label, disabled: o.disabled, status: o.disabled ? w.capTooSmall : '' })), data: { 'data-weight-supply-cap': true } });
  h.approveBtn.update({ variant: 'primary', label: w.approve, onPress: chosen && !view.busy ? () => onApprove(offer.offerId, chosen.bytes) : undefined, describedBy: h.reasonId, data: { 'data-weight-supply-approve': true } });
  h.approveReason.update({ id: h.reasonId, children: chosen ? '' : w.approveFirst });
  if (!state.offerContainer || state.activeOfferId !== offer.offerId) {
    state.activeOfferId = offer.offerId;
    state.offerContainer = Stack({ gap: 'sm', data: { 'data-weight-supply-offer': offer.offerId }, children: [h.offerFacts.element, h.capChoice.element, Text({ variant: 'caption', muted: true, children: w.capHelp }), Row({ children: [h.approveBtn.element, h.approveReason.element] })] });
    setChildren(h.offerIdSlot, state.offerContainer);
  }
}

function syncWeightSupplyTransfersAndPause(
  h: ReturnType<typeof createWeightSupplyHandles>,
  view: WeightSupplyView,
  services: ComputersServices,
  kind: string,
): void {
  const w = t.weightSupply;
  if (view.transfers.length > 0) {
    h.transfersKeyed.update(view.transfers);
    h.transfersDisclosure.update({ quiet: true, summary: w.transfers, status: String(view.transfers.length), data: { 'data-weight-supply-transfers': true }, children: h.transfersListEl });
    setChildren(h.transfersSlot, h.transfersDisclosure.element);
  } else setChildren(h.transfersSlot);

  setChildren(h.noOfferSlot, kind === 'no-offer' ? Text({ variant: 'small', muted: true, data: { 'data-weight-supply-no-offer': view.noOffer ?? '' }, children: w.noOffer[view.noOffer ?? ''] ?? view.noOffer }) : null);
  setChildren(h.askingSlot, kind === 'asking' ? h.askingLine : null);
  if (view.approval || view.paused) {
    h.pauseBtn.update({ variant: 'quiet', label: view.paused ? w.resume : w.pause, pressed: view.paused, onPress: view.busy ? undefined : () => void (view.paused ? services.weightSupply.resume() : services.weightSupply.pause()), data: { 'data-weight-supply-pause': true } });
    setChildren(h.pausedLabelSlot, view.paused ? h.pausedLabel : null);
    setChildren(h.pauseSlot, h.pauseRow);
  } else setChildren(h.pauseSlot);
  h.errorNotice.update({ tone: 'error', data: { 'data-weight-supply-error': true }, children: view.error || null });
}

function syncWeightSupplyView(
  h: ReturnType<typeof createWeightSupplyHandles>,
  props: WeightSupplyProps,
  state: { cap: string | null; activeOfferId: string | null; offerContainer: HTMLDivElement | null },
  onCapChange: (cap: string) => void,
  onApprove: (offerId: string, bytes: number) => void,
): string {
  const w = t.weightSupply;
  const { view, services } = props;
  const offer = view.offer && view.offer.expiresAt > Date.now() ? view.offer : null;
  const kind = view.approval ? 'approved' : offer ? 'offer' : view.noOffer ? 'no-offer' : 'asking';

  h.refreshBtn.update({ variant: 'quiet', label: w.refresh, onPress: view.busy ? undefined : () => void services.weightSupply.refresh(), data: { 'data-weight-supply-refresh': true } });
  if (view.approval) {
    h.approvalFacts.update({ items: [[w.approvedCap, view.approval.cap], [w.approvalExpires, formatWhen(view.approval.expiresAt)], [w.verified, view.verified], [w.served, view.served], [w.transfers, String(view.servedTransfers)], [w.queued, String(view.acquisition.queuedPieces)], [w.acquiring, String(view.acquisition.acquiringPieces)], [w.failed, String(view.acquisition.failedPieces)], [w.pending, view.acquisition.pending]] });
    setChildren(h.approvalSlot, h.approvalFacts.element);
  } else setChildren(h.approvalSlot);

  syncWeightSupplyOffer(h, view, offer, state, onCapChange, onApprove);
  syncWeightSupplyTransfersAndPause(h, view, services, kind);
  return kind;
}

function createWeightSupply(scope: Scope, initial: WeightSupplyProps): ControlHandle<HTMLDivElement, WeightSupplyProps> {
  let props = initial;
  let asked: string | null = null;
  let expiryTimer: ReturnType<typeof setTimeout> | null = null;
  const offerState = { cap: null as string | null, activeOfferId: null as string | null, offerContainer: null as HTMLDivElement | null };
  const h = createWeightSupplyHandles(scope);
  const root = Stack({ gap: 'sm', data: { 'data-weight-supply': true }, children: h.bodyChildren });
  scope.onCleanup(() => { if (expiryTimer !== null) { clearTimeout(expiryTimer); expiryTimer = null; } });

  const sync = (): void => {
    const { view, services, open } = props;
    if (expiryTimer !== null) { clearTimeout(expiryTimer); expiryTimer = null; }
    const expiresAt = view.offer?.expiresAt ?? null;
    const offer = view.offer && view.offer.expiresAt > Date.now() ? view.offer : null;
    if (open && offer !== null) expiryTimer = setTimeout(() => { if (!scope.disposed) sync(); }, Math.max(0, offer.expiresAt - Date.now()) + 50);
    if (!open) asked = null;
    else if (!view.approval && !offer) {
      const key = String(expiresAt ?? 'none');
      if (asked !== key) { asked = key; void services.weightSupply.recommend(); }
    }
    const kind = syncWeightSupplyView(h, props, offerState, (c) => { offerState.cap = c; sync(); }, (id, bytes) => { offerState.cap = null; sync(); void services.weightSupply.approve(id, bytes); });
    root.dataset.weightSupplyState = kind;
    root.dataset.weightSupplyPaused = view.paused ? 'true' : 'false';
    root.dataset.weightSupplyVerifiedBytes = String(view.verifiedBytes);
  };

  sync();
  return { element: root, update(next) { props = next; sync(); } };
}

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

function createSpecializedJobs(scope: Scope, services: ComputersServices): HTMLDivElement {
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

function createDeviceFacts(scope: Scope, initial: ComputersView['device']) {
  const summaryText = createText(scope, { variant: 'small', children: initial.summary.replace(/^·\s*/, '') });
  const localText = createText(scope, { variant: 'caption', muted: true, data: { 'data-local-computer': true }, children: initial.localComputer });
  const unavailableText = createText(scope, { variant: 'caption', data: { 'data-device-unavailable': true }, children: initial.unavailable });
  const unavailableSlot = createSlot();
  const element = Stack({ gap: 'xs', children: [summaryText.element, localText.element, unavailableSlot] });

  const update = (device: ComputersView['device']): void => {
    summaryText.update({ variant: 'small', children: device.summary.replace(/^·\s*/, '') });
    localText.update({ variant: 'caption', muted: true, data: { 'data-local-computer': true }, children: device.localComputer });
    if (device.unavailable) { unavailableText.update({ variant: 'caption', data: { 'data-device-unavailable': true }, children: device.unavailable }); setChildren(unavailableSlot, unavailableText.element); }
    else setChildren(unavailableSlot);
  };
  update(initial);
  return { element, update };
}

export type ThisComputerProps = {
  readonly view: ComputersView;
  readonly services: ComputersServices;
  readonly onStartSharing: (modelId: string | null) => void;
};

function createThisComputerHandles(scope: Scope, props: ThisComputerProps, onToggle: (next: boolean) => void, onSpecOpen: (next: boolean) => void) {
  const specializedBodySlot = createScopedSlot(scope);
  const usageScopeText = createText(scope, { variant: 'caption', muted: true, data: { 'data-device-usage-scope': true } });
  const usageErrorNotice = createNotice({ tone: 'error', data: { 'data-device-usage-error': true }, children: null });
  const weightSupplySlot = createScopedSlot(scope);
  const production = createProduction(scope, { view: props.view.production, services: props.services, onStartSharing: props.onStartSharing });
  const limitsText = createText(scope, { variant: 'caption', muted: true, data: { 'data-contribution-limits': true } });
  const limitsSlot = createSlot();
  const toolsList = createList({ children: null });
  const toolsSlot = createSlot();
  const disclosureBody = Stack({ gap: 'md', children: [usageScopeText.element, usageErrorNotice.element, weightSupplySlot.element, production.element, limitsSlot, toolsSlot] });

  return {
    deviceList: createList({ children: null }),
    sharingSummaryText: createText(scope, { variant: 'small', data: { 'data-tab-sharing-summary': true } }),
    sharingSummarySlot: createSlot(),
    deviceFacts: createDeviceFacts(scope, props.view.device),
    answerToggle: createToggle({ title: props.services.choices.answerRequests.label, help: props.services.choices.answerRequests.help, checked: props.view.device.computeOn, onChange: () => undefined, controlData: { 'data-toggle-contribution': true }, data: { 'data-compute-sharing-row': true } }),
    filesToggle: createToggle({ title: props.services.choices.shareModelFiles.label, help: props.services.choices.shareModelFiles.help, checked: props.view.device.filesOn, onChange: () => undefined, controlData: { 'data-toggle-device-files': true }, data: { 'data-device-files-row': true } }),
    autoToggle: createToggle({ title: props.services.choices.automaticDownloads.label, help: props.services.choices.automaticDownloads.help, checked: Boolean(props.view.device.automaticDownloads), onChange: () => undefined, controlData: { 'data-automatic-downloads': true }, data: { 'data-automatic-downloads-row': true } }),
    introToggle: createToggle({ title: props.services.choices.helpPeersConnect.label, help: props.services.choices.helpPeersConnect.help, checked: props.view.device.introductions, onChange: () => undefined, data: { 'data-toggle-introductions': true } }),
    summaryFacts: createFacts(scope, { items: [] }),
    downloadedText: createText(scope, { variant: 'caption', muted: true, data: { 'data-device-downloaded': true } }),
    disclosureText: createText(scope, { variant: 'caption', muted: true, data: { 'data-contribution-disclosure': true } }),
    progressText: createText(scope, { variant: 'small', data: { 'data-contribution-progress': true } }),
    progressSlot: createSlot(),
    retryStopBtn: createButton({ label: t.device.retryStop, data: { 'data-retry-contribution-stop': true } }),
    pauseAllBtn: createButton({ variant: 'quiet', label: t.device.pauseAll, data: { 'data-device-pause-all': true } }),
    actionsSlot: createSlot(),
    usageScopeText, usageErrorNotice, weightSupplySlot, production, limitsText, limitsSlot,
    specializedBodySlot, toolsList, toolsSlot, disclosureBody,
    specializedSheet: createDetailSheet(scope, { title: t.specialized.title, closeLabel: t.close, open: false, onOpenChange: onSpecOpen, data: { 'data-specialized-jobs': true }, children: specializedBodySlot.element }),
    contributeDisclosure: createDisclosure({ quiet: true, summary: t.device.contribute, open: false, onToggle, data: { 'data-production-device': true }, children: disclosureBody }),
  };
}

function syncDeviceSwitchesAndSummary(
  h: ReturnType<typeof createThisComputerHandles>,
  view: ComputersView,
  services: ComputersServices,
): void {
  const device = view.device;
  if (device.sharingSummary) { h.sharingSummaryText.update({ variant: 'small', data: { 'data-tab-sharing-summary': true }, children: device.sharingSummary }); setChildren(h.sharingSummarySlot, h.sharingSummaryText.element); }
  else setChildren(h.sharingSummarySlot);
  h.deviceFacts.update(device);
  const computeUnavailable = device.computeDisabled || Boolean(device.unavailable) || /unavailable in this browser/i.test(device.computeLabel || '');
  // The switch is drawn off while this browser cannot answer, and the line above already says "Not answering:
  // unavailable…". Its own line gives the reason once, not "On · unavailable…" beside a switch that is off.
  const unavailableLabel = computeUnavailable ? /^On · (unavailable .+)$/i.exec(device.computeLabel || '')?.[1] : undefined;
  const computeStatus = unavailableLabel
    ? device.graphics || unavailableLabel.charAt(0).toUpperCase() + unavailableLabel.slice(1)
    : [device.computeLabel, device.graphics].filter(Boolean).join(' · ');
  h.answerToggle.update({ title: services.choices.answerRequests.label, help: services.choices.answerRequests.help, status: computeStatus, checked: computeUnavailable ? false : device.computeOn, disabled: computeUnavailable, onChange: (on) => void services.device.setCompute(on), controlData: { 'data-toggle-contribution': true }, data: { 'data-compute-sharing-row': true } });
  h.filesToggle.update({ title: services.choices.shareModelFiles.label, help: services.choices.shareModelFiles.help, status: device.filesLabel, checked: device.filesOn, disabled: device.filesDisabled, onChange: (on) => void services.device.setFiles(on), controlData: { 'data-toggle-device-files': true }, data: { 'data-device-files-row': true } });
  if (device.automaticDownloads !== null) {
    h.autoToggle.update({ title: services.choices.automaticDownloads.label, help: services.choices.automaticDownloads.help, checked: device.automaticDownloads, onChange: (on) => void services.device.setAutomaticDownloads(on), controlData: { 'data-automatic-downloads': true }, data: { 'data-automatic-downloads-row': true } });
  }
  h.introToggle.update({ title: services.choices.helpPeersConnect.label, help: services.choices.helpPeersConnect.help, checked: device.introductions, onChange: (on) => void services.network.setIntroductions(on), data: { 'data-toggle-introductions': true } });
  h.deviceList.update({ children: [h.deviceFacts.element, h.answerToggle.element, h.filesToggle.element, device.automaticDownloads !== null ? h.autoToggle.element : null, h.introToggle.element] });
  h.summaryFacts.update({ items: [[t.device.offers, device.offers], [t.device.supplied, device.supplied], [t.device.consumed, device.consumed]] });
  h.downloadedText.update({ variant: 'caption', muted: true, data: { 'data-device-downloaded': true }, children: device.downloaded });
  h.disclosureText.update({ variant: 'caption', muted: true, data: { 'data-contribution-disclosure': true }, children: device.disclosure });
  if (device.progress) { h.progressText.update({ variant: 'small', data: { 'data-contribution-progress': true }, children: device.progress }); setChildren(h.progressSlot, h.progressText.element); }
  else setChildren(h.progressSlot);
  if (device.retryStop || device.pauseAll) {
    h.retryStopBtn.update({ label: t.device.retryStop, onPress: device.retryStopDisabled ? undefined : () => void services.device.retryStop(), data: { 'data-retry-contribution-stop': true } });
    h.pauseAllBtn.update({ variant: 'quiet', label: t.device.pauseAll, onPress: () => void services.device.pauseAll(), data: { 'data-device-pause-all': true } });
    setChildren(h.actionsSlot, Row({ children: [device.retryStop ? h.retryStopBtn.element : null, device.pauseAll ? h.pauseAllBtn.element : null] }));
  } else setChildren(h.actionsSlot);
}

function syncThisComputerBody(
  scope: Scope,
  h: ReturnType<typeof createThisComputerHandles>,
  props: ThisComputerProps,
  open: boolean,
  specializedOpen: boolean,
  onSpecOpen: (next: boolean) => void,
  diagnosticEntry: { scope: Scope; handle: ControlHandle<HTMLDivElement, DiagnosticProps> } | null,
  disposeDiag: () => void,
): { scope: Scope; handle: ControlHandle<HTMLDivElement, DiagnosticProps> } | null {
  const { view, services, onStartSharing } = props;
  h.usageScopeText.update({ variant: 'caption', muted: true, data: { 'data-device-usage-scope': true }, children: view.device.usageScope });
  h.usageErrorNotice.update({ tone: 'error', data: { 'data-device-usage-error': true }, children: view.device.usageError || null });
  if (view.weightSupply) h.weightSupplySlot.show('ws', (s) => createWeightSupply(s, { view: view.weightSupply!, services, open }), (handle) => handle.update({ view: view.weightSupply!, services, open }));
  else h.weightSupplySlot.clear();
  h.production.update({ view: view.production, services, onStartSharing });
  if (view.device.limits) { h.limitsText.update({ variant: 'caption', muted: true, data: { 'data-contribution-limits': true }, children: view.device.limits }); setChildren(h.limitsSlot, h.limitsText.element); }
  else setChildren(h.limitsSlot);

  let nextDiag = diagnosticEntry;
  if (view.diagnostic.available) {
    const diagProps = { view: view.diagnostic as AvailableDiagnosticView, services };
    if (!nextDiag) { const s = scope.child(); nextDiag = { scope: s, handle: createDiagnostic(s, diagProps) }; }
    else nextDiag.handle.update(diagProps);
  } else { disposeDiag(); nextDiag = null; }

  if (view.specialized) {
    if (specializedOpen) h.specializedBodySlot.show('jobs', (s) => createSpecializedJobs(s, services));
    else h.specializedBodySlot.clear();
    h.specializedSheet.update({ title: t.specialized.title, closeLabel: t.close, open: specializedOpen, onOpenChange: onSpecOpen, data: { 'data-specialized-jobs': true }, children: h.specializedBodySlot.element });
  }
  h.toolsList.update({ children: [nextDiag?.handle.element ?? null, view.specialized ? h.specializedSheet.element : null] });
  setChildren(h.toolsSlot, view.diagnostic.available || view.specialized ? h.toolsList.element : null);
  return nextDiag;
}

/**
 * This computer: what it answers with now and its contribution switches, always in view, with what is downloaded here,
 * the defaults and the way to opt out under them; then what it recorded, the models it can share and how one is chosen, its
 * limits, the GPU check and specialized jobs.
 */
export function createThisComputer(scope: Scope, initialProps: ThisComputerProps): ControlHandle<HTMLElement, ThisComputerProps> {
  let props = initialProps;
  let open = false;
  let specializedOpen = false;
  let attention = false;
  let diagnosticEntry: { scope: Scope; handle: ControlHandle<HTMLDivElement, DiagnosticProps> } | null = null;

  const h = createThisComputerHandles(scope, initialProps, (next) => { open = next; sync(); }, (next) => { specializedOpen = next; sync(); });
  const disposeDiag = (): void => { diagnosticEntry?.scope.dispose(); diagnosticEntry = null; };
  scope.onCleanup(disposeDiag);

  const sync = (): void => {
    if (props.view.production.attention && !attention) open = true;
    attention = props.view.production.attention;
    syncDeviceSwitchesAndSummary(h, props.view, props.services);
    if (open) {
      diagnosticEntry = syncThisComputerBody(scope, h, props, open, specializedOpen, (next) => { specializedOpen = next; sync(); }, diagnosticEntry, disposeDiag);
    }
    h.contributeDisclosure.update({ quiet: true, summary: t.device.contribute, open, onToggle: (next) => { open = next; sync(); }, data: { 'data-production-device': true }, children: h.disclosureBody });
  };

  sync();

  const element = Section({
    title: t.device.title,
    children: Stack({
      gap: 'md',
      data: { 'data-this-computer': true },
      children: [
        Stack({
          gap: 'sm',
          children: [
            h.sharingSummarySlot,
            h.deviceList.element,
            List({
              children: Stack({
                gap: 'sm',
                children: [
                  h.summaryFacts.element,
                  Stack({ gap: 'xs', children: [h.downloadedText.element, h.disclosureText.element] }),
                  h.progressSlot,
                  h.actionsSlot,
                ],
              }),
            }),
          ],
        }),
        List({ children: h.contributeDisclosure.element }),
      ],
    }),
  });
  return { element, update(next) { props = next; sync(); } };
}

/** This computer: contribution switches, downloaded models, activity, GPU check, and specialized jobs. */
export function ThisComputer(props: ThisComputerProps, scope: Scope): HTMLElement {
  return createThisComputer(scope, props).element;
}
