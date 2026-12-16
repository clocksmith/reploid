import { createSlot, keyedList, nextId, setChildren, type DomChild, type Scope } from '@reploid/poolday-dom';
import {
  Button,
  EmptyState,
  Grow,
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

export type ThisComputerProps = {
  readonly view: ComputersView;
  readonly services: ComputersServices;
  readonly onStartSharing: (modelId: string | null) => void;
  readonly onPairDesktop?: () => void;
};

function deviceSetup({ device, production }: ComputersView) {
  if (device.active || production.progress) return null;
  if (device.localUnavailable) return 'desktop';
  if (device.hasDownload) return null;
  return production.models.some((model) => !model.disabled) ? 'download' : 'empty';
}

function deviceSummaryText(device: ComputersView['device'], setup: ReturnType<typeof deviceSetup>) {
  const unavailable = device.unavailable || (device.localUnavailable ? device.graphics || t.device.unavailable : '');
  const summary = (!device.active && unavailable) || device.summary.replace(/^·\s*/, '');
  const description = device.active && unavailable ? unavailable : device.hasDownload ? device.downloaded
    : setup === 'download' ? t.device.review : setup === 'empty' ? t.device.noDownloads : '';
  return { summary, description, unavailable };
}

/** A download opens the existing review. No switch, model or permission changes on this screen's behalf. */
function createDeviceSummary(scope: Scope) {
  const summary = createText(scope, { variant: 'small' });
  const detail = createText(scope, { variant: 'caption', muted: true });
  const detailSlot = createSlot();
  const usage = createText(scope, { variant: 'caption', muted: true, data: { 'data-contribution-usage': true } });
  const usageSlot = createSlot();
  const progress = createText(scope, { variant: 'small', data: { 'data-contribution-progress': true } });
  const progressSlot = createSlot();
  const action = createSlot();
  const download = createButton({ label: t.device.download });
  const pair = createButton({ label: t.device.desktop });
  const install = Button({ variant: 'primary', label: t.device.desktop, href: t.owner.getReploidUrl,
    external: true, data: { 'data-run-on-desktop': true } });
  const retry = createButton({ label: t.device.retryStop });
  const pause = createButton({ label: t.device.pauseAll });
  const element = Row({
    gap: 'md', justify: 'between', data: { 'data-contribution-summary': true },
    children: [Grow({ children: Stack({ gap: 'xs', children: [summary.element, detailSlot, usageSlot, progressSlot] }) }), action],
  });

  const update = ({ view, services, onStartSharing, onPairDesktop }: ThisComputerProps): void => {
    const { device, ownerPairing } = view;
    const setup = deviceSetup(view);
    const text = deviceSummaryText(device, setup);
    summary.update({ variant: 'small', data: { 'data-device-unavailable': Boolean(text.unavailable) }, children: text.summary });
    detail.update({ variant: 'caption', muted: true, data: { 'data-device-downloaded': device.hasDownload }, children: text.description });
    setChildren(detailSlot, text.description ? detail.element : null);
    if (device.hasUsage) usage.update({ variant: 'caption', muted: true, data: { 'data-contribution-usage': true },
      children: t.device.usageSummary(device.supplied, device.consumed) });
    setChildren(usageSlot, device.hasUsage ? usage.element : null);
    progress.update({ variant: 'small', data: { 'data-contribution-progress': true }, children: device.progress });
    setChildren(progressSlot, device.progress ? progress.element : null);

    if (device.retryStop) {
      retry.update({ label: t.device.retryStop, onPress: device.retryStopDisabled ? undefined : () => void services.device.retryStop(),
        data: { 'data-retry-contribution-stop': true } });
      setChildren(action, retry.element);
    } else if (device.active && device.pauseAll) {
      pause.update({ label: t.device.pauseAll, onPress: () => void services.device.pauseAll(), data: { 'data-device-pause-all': true } });
      setChildren(action, pause.element);
    } else if (setup === 'desktop') {
      pair.update({ variant: 'primary', label: t.device.desktop, onPress: onPairDesktop, data: { 'data-run-on-desktop': true } });
      setChildren(action, ownerPairing && !ownerPairing.paired && onPairDesktop ? pair.element : install);
    } else if (setup === 'download') {
      download.update({ variant: 'primary', label: t.device.download, hasPopup: 'dialog',
        onPress: () => onStartSharing(null), data: { 'data-download-local-model': true } });
      setChildren(action, download.element);
    } else setChildren(action);
  };
  return { element, update };
}

function createThisComputerHandles(scope: Scope, props: ThisComputerProps, onToggle: (next: boolean) => void) {
  const usageScopeText = createText(scope, { variant: 'caption', muted: true, data: { 'data-device-usage-scope': true } });
  const usageErrorNotice = createNotice({ tone: 'error', data: { 'data-device-usage-error': true }, children: null });
  const weightSupplySlot = createScopedSlot(scope);
  const production = createProduction(scope, { view: props.view.production, services: props.services, onStartSharing: props.onStartSharing });
  const limitsText = createText(scope, { variant: 'caption', muted: true, data: { 'data-contribution-limits': true } });
  const limitsSlot = createSlot();
  const toolsList = createList({ children: null });
  const toolsSlot = createSlot();
  const localText = createText(scope, { variant: 'caption', muted: true, data: { 'data-local-computer': true } });
  const sharingSummaryText = createText(scope, { variant: 'small', data: { 'data-tab-sharing-summary': true } });
  const sharingSummarySlot = createSlot();
  const usageFacts = createFacts(scope, { items: [] });
  const disclosureBody = Stack({ gap: 'md', children: [localText.element, sharingSummarySlot, usageFacts.element,
    usageScopeText.element, usageErrorNotice.element, weightSupplySlot.element, production.element, limitsSlot, toolsSlot] });
  const help = createFacts(scope, { items: [] });
  const toggle = (title: string) => createToggle({ title, compact: true, checked: false, onChange: () => undefined });
  const { choices } = props.services;
  return {
    deviceList: createList({ children: null }),
    summary: createDeviceSummary(scope),
    answerToggle: toggle(choices.answerRequests.label),
    filesToggle: toggle(choices.shareModelFiles.label),
    autoToggle: toggle(choices.automaticDownloads.label),
    introToggle: toggle(choices.helpPeersConnect.label),
    disclosureText: createText(scope, { variant: 'caption', muted: true, data: { 'data-contribution-disclosure': true } }),
    help,
    about: createDisclosure({ quiet: true, summary: t.device.controlsHelp, children: help.element }),
    localText, sharingSummaryText, sharingSummarySlot, usageFacts,
    usageScopeText, usageErrorNotice, weightSupplySlot, production, limitsText, limitsSlot,
    toolsList, toolsSlot, disclosureBody,
    contributeDisclosure: createDisclosure({ quiet: true, summary: t.device.contribute, open: false, onToggle, data: { 'data-production-device': true }, children: disclosureBody }),
  };
}

function syncDeviceSwitchesAndSummary(h: ReturnType<typeof createThisComputerHandles>, props: ThisComputerProps): void {
  const { view: { device }, services } = props;
  const { choices } = services;
  h.summary.update(props);
  h.disclosureText.update({ variant: 'caption', muted: true, data: { 'data-contribution-disclosure': true }, children: device.disclosure });
  // An unsupported browser's saved preference stays intact. The summary gives the reason once.
  const disabled = device.computeDisabled || device.localUnavailable;
  h.answerToggle.update({
    compact: true, title: choices.answerRequests.label, status: device.localUnavailable ? undefined : device.computeLabel,
    checked: !disabled && device.computeOn, disabled, onChange: (on) => void services.device.setCompute(on),
    controlData: { 'data-toggle-contribution': true }, data: { 'data-compute-sharing-row': true },
  });
  h.filesToggle.update({
    compact: true, title: choices.shareModelFiles.label, status: device.filesLabel, checked: device.filesOn, disabled: device.filesDisabled,
    onChange: (on) => void services.device.setFiles(on), controlData: { 'data-toggle-device-files': true }, data: { 'data-device-files-row': true },
  });
  if (device.automaticDownloads !== null) {
    h.autoToggle.update({
      compact: true, title: choices.automaticDownloads.label, checked: device.automaticDownloads,
      onChange: (on) => void services.device.setAutomaticDownloads(on), controlData: { 'data-automatic-downloads': true },
      data: { 'data-automatic-downloads-row': true },
    });
  }
  h.introToggle.update({
    compact: true, title: choices.helpPeersConnect.label, checked: device.introductions,
    onChange: (on) => void services.network.setIntroductions(on), data: { 'data-toggle-introductions': true },
  });
  const settings = [choices.answerRequests, choices.shareModelFiles,
    ...(device.automaticDownloads !== null ? [choices.automaticDownloads] : []), choices.helpPeersConnect];
  h.help.update({ items: settings.map(({ label, help }) => [label, help] as const) });
  h.deviceList.update({ children: [h.disclosureText.element, h.answerToggle.element, h.filesToggle.element,
    device.automaticDownloads !== null ? h.autoToggle.element : null, h.introToggle.element, h.about.element] });

  h.localText.update({ variant: 'caption', muted: true, data: { 'data-local-computer': true }, children: device.localComputer });
  h.sharingSummaryText.update({ variant: 'small', data: { 'data-tab-sharing-summary': true }, children: device.sharingSummary });
  setChildren(h.sharingSummarySlot, device.sharingSummary ? h.sharingSummaryText.element : null);
  h.usageFacts.update({ items: [
    ...(device.active ? [[t.device.offers, device.offers] as const] : []),
    [t.device.supplied, device.supplied], [t.device.consumed, device.consumed],
  ] });
}

function syncThisComputerBody(
  scope: Scope,
  h: ReturnType<typeof createThisComputerHandles>,
  props: ThisComputerProps,
  open: boolean,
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

  h.toolsList.update({ children: [nextDiag?.handle.element ?? null] });
  setChildren(h.toolsSlot, view.diagnostic.available ? h.toolsList.element : null);
  return nextDiag;
}

/** Status and reviewed setup, followed by the saved choices. Usage and technical data live under Activity. */
export function createThisComputer(scope: Scope, initialProps: ThisComputerProps): ControlHandle<HTMLElement, ThisComputerProps> {
  let props = initialProps;
  let open = false;
  let attention = false;
  let diagnosticEntry: { scope: Scope; handle: ControlHandle<HTMLDivElement, DiagnosticProps> } | null = null;

  const h = createThisComputerHandles(scope, initialProps, (next) => { open = next; sync(); });
  const disposeDiag = (): void => { diagnosticEntry?.scope.dispose(); diagnosticEntry = null; };
  scope.onCleanup(disposeDiag);

  const sync = (): void => {
    if (props.view.production.attention && !attention) open = true;
    attention = props.view.production.attention;
    syncDeviceSwitchesAndSummary(h, props);
    if (open) {
      diagnosticEntry = syncThisComputerBody(scope, h, props, open, diagnosticEntry, disposeDiag);
    }
    h.contributeDisclosure.update({ quiet: true, summary: t.device.contribute, open, onToggle: (next) => { open = next; sync(); }, data: { 'data-production-device': true }, children: h.disclosureBody });
  };

  sync();

  const element = Section({
    title: t.device.title,
    children: Stack({
      gap: 'md',
      data: { 'data-this-computer': true },
      children: [List({ children: h.summary.element }), h.deviceList.element, List({ children: h.contributeDisclosure.element })],
    }),
  });
  return { element, update(next) { props = next; sync(); } };
}

/** This computer: contribution switches, downloaded models, activity and the GPU check. */
export function ThisComputer(props: ThisComputerProps, scope: Scope): HTMLElement {
  return createThisComputer(scope, props).element;
}
