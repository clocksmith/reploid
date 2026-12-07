import { strings } from '../../../l10n/strings';
import { createSlot, keyedList, setChildren, type KeyedRow, type Scope } from '@reploid/poolday-dom';
import {
  createButton,
  createCodeBlock,
  createDataTable,
  createDisclosure,
  createField,
  createSingleChoice,
  createStoreBinding,
  createText,
  Disclosure,
  List,
  Page,
  Row,
  Stack,
  StatusLine,
  Text,
} from '@reploid/poolday-ui';
import type { RecordFacet, RecordRow, RecordsServices, RecordsSnapshot } from '../domain/records';
import { records as t } from '../../../l10n/records';

type Props = { readonly services: RecordsServices };

function createRecordRow(initial: RecordRow, getServices: () => RecordsServices): KeyedRow<RecordRow> {
  let current = initial;
  const code = createCodeBlock({ children: initial.detail });
  const propsFor = (record: RecordRow) => ({
    summary: t.recordSummary(record.time, record.title),
    status: record.meta,
    open: record.open,
    onToggle: (open: boolean) => {
      if (open !== current.open) getServices().setDisclosure(`record:${current.id}`, open);
    },
    data: { 'data-pool-record-disclosure': `record:${record.id}`, 'data-record-type': record.type } as const,
    children: code.element,
  });
  const disc = createDisclosure(propsFor(initial));

  return {
    element: disc.element,
    update(record: RecordRow) {
      current = record;
      code.update({ children: record.detail });
      disc.update(propsFor(record));
    },
  };
}

/** The unified timeline: one choice of record type, then each record as a remembered disclosure with its JSON. */
function createRecordLedger(scope: Scope, initial: RecordsSnapshot, getServices: () => RecordsServices) {
  const facetsSlot = createSlot();
  let facetChoice: ReturnType<typeof createSingleChoice<RecordFacet>> | null = null;
  const bodySlot = createSlot();
  let listHandle: ReturnType<typeof keyedList<RecordRow>> | null = null;
  let bodyMode: 'empty' | 'emptyFacet' | 'list' | null = null;

  const element = Stack({ gap: 'sm', data: { 'data-pool-record-ledger': true, 'data-record-facet': initial.facet }, children: [facetsSlot, bodySlot] });

  const update = (view: RecordsSnapshot): void => {
    element.dataset.recordFacet = view.facet;
    if (view.hasRecords) {
      const fProps = { label: t.facets, layout: 'segmented' as const, value: view.facet, onChange: (f: RecordFacet) => getServices().setFacet(f), options: view.facets.map((f) => ({ value: f.id, title: t.facetLabel(f.label, f.count) })), data: { 'data-pool-record-facets': true } as const };
      if (!facetChoice) {
        facetChoice = createSingleChoice<RecordFacet>(fProps);
        setChildren(facetsSlot, facetChoice.element);
      } else facetChoice.update(fProps);
    } else if (facetChoice) {
      facetChoice = null;
      setChildren(facetsSlot, null);
    }

    if (!view.hasRecords || view.records.length === 0) {
      listHandle?.dispose();
      listHandle = null;
      const nextMode = !view.hasRecords ? 'empty' : 'emptyFacet';
      if (bodyMode !== nextMode) {
        bodyMode = nextMode;
        setChildren(bodySlot, Text({ variant: 'small', muted: true, children: !view.hasRecords ? t.empty : t.emptyFacet }));
      }
      return;
    }
    if (bodyMode !== 'list' || !listHandle) {
      bodyMode = 'list';
      const listEl = List({ children: null });
      listHandle = keyedList<RecordRow>(listEl, (r) => r.id, (r) => createRecordRow(r, getServices));
      setChildren(bodySlot, listEl);
    }
    listHandle.update(view.records);
  };

  scope.onCleanup(() => listHandle?.dispose());
  update(initial);
  return { element, update };
}

function lookupProps(view: RecordsSnapshot, getServices: () => RecordsServices, bodySlot: HTMLElement, currentView: () => RecordsSnapshot) {
  return {
    disc: {
      summary: t.lookup,
      quiet: true,
      open: view.open['receipt-lookup'] === true,
      onToggle: (open: boolean) => {
        if (open !== (currentView().open['receipt-lookup'] === true)) getServices().setDisclosure('receipt-lookup', open);
      },
      data: { 'data-pool-record-disclosure': 'receipt-lookup' } as const,
      children: bodySlot,
    },
    hash: { label: t.receiptHash, labelHidden: true, value: view.lookup.hash, onChange: (h: string) => getServices().setLookupHash(h), placeholder: t.receiptPlaceholder, spellCheck: false, data: { 'data-pool-receipt-hash': true } as const },
    btn: { label: t.lookupButton, pending: view.lookup.pending, pendingLabel: t.lookupPending, onPress: () => void getServices().lookupReceipt(), data: { 'data-pool-receipt-lookup': true } as const },
  };
}

function createReceiptLookup(initial: RecordsSnapshot, getServices: () => RecordsServices) {
  let currentView = initial;
  const bodySlot = createSlot();
  const p = lookupProps(initial, getServices, bodySlot, () => currentView);
  const hashField = createField(p.hash);
  const lookupBtn = createButton(p.btn);
  const resultSlot = createSlot();
  let resultCode: ReturnType<typeof createCodeBlock> | null = null;
  let resultEmpty: ReturnType<typeof createText> | null = null;
  setChildren(bodySlot, Stack({ gap: 'sm', children: [Row({ gap: 'sm', children: [hashField.element, lookupBtn.element] }), resultSlot] }));
  const disc = createDisclosure(p.disc);

  const update = (view: RecordsSnapshot): void => {
    currentView = view;
    const next = lookupProps(view, getServices, bodySlot, () => currentView);
    disc.update(next.disc);
    hashField.update(next.hash);
    lookupBtn.update(next.btn);
    if (view.lookup.result) {
      resultEmpty = null;
      const text = getServices().resultText(view.lookup.result);
      if (!resultCode) {
        resultCode = createCodeBlock({ label: t.lookupResult, data: { 'data-pool-receipt-result': true }, children: text });
        setChildren(resultSlot, resultCode.element);
      } else resultCode.update({ label: t.lookupResult, data: { 'data-pool-receipt-result': true }, children: text });
    } else {
      resultCode = null;
      if (!resultEmpty) {
        resultEmpty = createText(undefined, { variant: 'small', muted: true, data: { 'data-pool-receipt-result': true }, children: t.noLookup });
        setChildren(resultSlot, resultEmpty.element);
      }
    }
  };

  update(initial);
  return { element: disc.element, update };
}

function syncTableSlot(
  slot: HTMLElement,
  ref: { current: ReturnType<typeof createDataTable> | null },
  label: string,
  columns: ReadonlyArray<string>,
  rows: ReadonlyArray<ReadonlyArray<string>>,
  emptyText: string,
): void {
  if (rows.length > 0) {
    if (!ref.current) {
      ref.current = createDataTable({ label, columns, rows });
      setChildren(slot, ref.current.element);
    } else ref.current.update({ label, columns, rows });
  } else {
    ref.current = null;
    setChildren(slot, Text({ variant: 'small', muted: true, children: emptyText }));
  }
}

function syncActivitySlot(
  slot: HTMLElement,
  ref: { current: ReturnType<typeof createDataTable> | null },
  activity: RecordsSnapshot['roomActivity'],
): void {
  if (activity.state === 'ready') {
    if (!ref.current) ref.current = createDataTable({ label: t.activityLabel, columns: t.activityColumns, rows: [activity.row] });
    else ref.current.update({ label: t.activityLabel, columns: t.activityColumns, rows: [activity.row] });
    setChildren(slot, ref.current.element, Text({ variant: 'caption', muted: true, children: activity.recent }));
  } else {
    ref.current = null;
    setChildren(slot, Text({ variant: 'small', muted: true, children: activity.text }));
  }
}

/** Shared-room activity, local contributor scores, saved receipts and the receipt lookup, folded away by default. */
function createRecordTools(initial: RecordsSnapshot, getServices: () => RecordsServices) {
  let currentView = initial;
  const activityBody = createSlot();
  const activityStack = Stack({ gap: 'xs', data: { 'data-pool-room-activity': initial.roomActivity.state }, children: [Text({ variant: 'subheading', as: 'h2', children: t.activity }), activityBody] });
  const scoresBody = createSlot();
  const receiptsBody = createSlot();
  const lookupDisc = createReceiptLookup(initial, getServices);
  const protocolText = createText(undefined, { variant: 'caption', muted: true, children: initial.protocol });
  const bodySlot = createSlot();
  setChildren(
    bodySlot,
    Stack({
      gap: 'md',
      children: [
        activityStack,
        Stack({ gap: 'xs', data: { 'data-pool-peer-ledger': true }, children: [Text({ variant: 'subheading', as: 'h2', children: t.identities }), scoresBody] }),
        Stack({ gap: 'xs', data: { 'data-pool-receipt-ledger': true }, children: [Text({ variant: 'subheading', as: 'h2', children: t.receipts }), receiptsBody] }),
        lookupDisc.element,
        Stack({ gap: 'xs', children: [Text({ variant: 'subheading', as: 'h2', children: t.recovery }), Text({ variant: 'small', muted: true, children: t.recoveryBody })] }),
        protocolText.element,
      ],
    }),
  );

  const detailsOpen = (view: RecordsSnapshot) => view.open['technical-tools'] ?? getServices().technicalDetails?.getState() ?? false;
  const discProps = (view: RecordsSnapshot) => ({
    summary: strings.common.technicalDetails,
    quiet: true,
    open: detailsOpen(view),
    onToggle: (open: boolean) => {
      if (open !== detailsOpen(currentView)) getServices().setDisclosure('technical-tools', open);
    },
    data: { 'data-pool-record-disclosure': 'technical-tools' } as const,
    children: bodySlot,
  });

  const disc = createDisclosure(discProps(initial));
  const activityRef = { current: null as ReturnType<typeof createDataTable> | null };
  const scoresRef = { current: null as ReturnType<typeof createDataTable> | null };
  const receiptsRef = { current: null as ReturnType<typeof createDataTable> | null };

  let initialized = false;
  let wasOpen = false;
  let prevLookup = initial.lookup;
  const update = (view: RecordsSnapshot): void => {
    currentView = view;
    const isOpen = detailsOpen(view);
    disc.update(discProps(view));
    activityStack.dataset.poolRoomActivity = view.roomActivity.state;
    if (!initialized || isOpen || view.lookup !== prevLookup) {
      prevLookup = view.lookup;
      lookupDisc.update(view);
    }
    if (initialized && !isOpen && !wasOpen) return;
    initialized = true;
    wasOpen = isOpen;
    syncActivitySlot(activityBody, activityRef, view.roomActivity);
    syncTableSlot(scoresBody, scoresRef, t.scoresLabel, t.scoreColumns, view.peerScores, t.noScores);
    syncTableSlot(receiptsBody, receiptsRef, t.receiptsLabel, t.receiptColumns, view.receipts, t.noReceipts);
    protocolText.update({ variant: 'caption', muted: true, children: view.protocol });
  };

  update(initial);
  return { element: disc.element, update };
}

/** Recent jobs: the record timeline, this tab's document searches, and the folded technical tools. */
function createRecordsPage(scope: Scope, props: Props): { readonly element: HTMLElement; update(next: Props): void } {
  let currentServices = props.services;
  const initial = currentServices.getSnapshot();
  const ledger = createRecordLedger(scope, initial, () => currentServices);
  const docSlot = createSlot();
  const tools = createRecordTools(initial, () => currentServices);
  if (currentServices.technicalDetails) scope.subscribe(currentServices.technicalDetails.subscribe, () => tools.update(currentServices.getSnapshot()));

  const element = Page({
    title: initial.title,
    description: initial.body,
    headingData: { 'data-pool-page-heading': true },
    data: { 'data-route-page-content': 'records', 'data-pool-record-room': initial.roomId },
    children: [ledger.element, docSlot, tools.element],
  });

  let prevDocs: RecordsSnapshot['documentHistory'] | undefined;
  const sync = (): void => {
    const view = currentServices.getSnapshot();
    element.dataset.poolRecordRoom = view.roomId;
    ledger.update(view);
    if (view.documentHistory !== prevDocs) {
      prevDocs = view.documentHistory;
      setChildren(
        docSlot,
        view.documentHistory.length > 0
          ? Stack({
              gap: 'sm',
              data: { 'data-pool-document-history': true },
              children: [
                Text({ variant: 'subheading', as: 'h2', children: t.documents }),
                StatusLine({ children: t.documentsNote }),
                List({ children: view.documentHistory.map((entry) => Disclosure({ summary: entry.summary, children: createCodeBlock({ children: entry.detail }).element })) }),
              ],
            })
          : null,
      );
    }
    tools.update(view);
  };

  const bindServices = createStoreBinding(scope, sync);
  bindServices(currentServices);

  return {
    element,
    update(next) {
      currentServices = next.services;
      bindServices(currentServices);
    },
  };
}

/** Recent jobs: the record timeline, this tab's document searches, and the folded technical tools. */
export function RecordsPage(props: Props, scope: Scope): HTMLElement {
  return createRecordsPage(scope, props).element;
}
