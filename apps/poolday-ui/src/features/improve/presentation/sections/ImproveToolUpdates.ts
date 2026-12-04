import { createSlot, keyedList, setChildren, type KeyedRow, type Scope } from '@reploid/poolday-dom';
import {
  Button,
  createButton,
  createCard,
  createCodeBlock,
  createDisclosure,
  createFilePicker,
  createNotice,
  createSingleChoice,
  createText,
  createToggle,
  Disclosure,
  Row,
  Section,
  Stack,
  Text,
} from '@reploid/poolday-ui';
import type { CandidateView, ImproveServices, ToolsView } from '../../domain/improve';
import { improve as t } from '../../../../l10n/improve';

function createCandidateSendBlock(getServices: () => ImproveServices) {
  const slot = createSlot();
  let peerChoice: ReturnType<typeof createSingleChoice> | null = null;
  let emptyText: ReturnType<typeof createText> | null = null;
  let sendBtn: ReturnType<typeof createButton> | null = null;
  let container: HTMLDivElement | null = null;

  const update = (candidate: CandidateView): void => {
    const send = candidate.send;
    if (!send) {
      if (container) {
        container = null;
        peerChoice = null;
        emptyText = null;
        sendBtn = null;
        setChildren(slot, null);
      }
      return;
    }
    if (!container) {
      const choiceSlot = createSlot();
      sendBtn = createButton({ variant: 'quiet', label: t.tools.sendCandidate, onPress: send.disabled || !send.value ? undefined : () => getServices().sendOffer(candidate.id), data: { 'data-tool-offer-send': candidate.id } });
      container = Stack({ gap: 'sm', children: [choiceSlot, Row({ children: sendBtn.element })] });
      setChildren(slot, container);
    }
    const choiceSlot = container.firstElementChild as HTMLElement;
    if (send.peers.length) {
      emptyText = null;
      const cProps = { label: t.tools.recipient, value: send.value, onChange: (peer: string) => getServices().choosePeer(candidate.id, peer), options: send.peers, disabled: send.disabled, data: { 'data-tool-peer': candidate.id } as const };
      if (!peerChoice) {
        peerChoice = createSingleChoice(cProps);
        setChildren(choiceSlot, peerChoice.element);
      } else peerChoice.update(cProps);
    } else {
      peerChoice = null;
      const text = `${t.tools.recipient}: ${send.empty}`;
      if (!emptyText) {
        emptyText = createText(undefined, { variant: 'small', muted: true, children: text });
        setChildren(choiceSlot, emptyText.element);
      } else emptyText.update({ variant: 'small', muted: true, children: text });
    }
    sendBtn?.update({ variant: 'quiet', label: t.tools.sendCandidate, onPress: send.disabled || !send.value ? undefined : () => getServices().sendOffer(candidate.id), data: { 'data-tool-offer-send': candidate.id } });
  };

  return { slot, update };
}

function renderCandidateExtras(
  slots: { origin: HTMLElement; imported: HTMLElement; checks: HTMLElement; latency: HTMLElement; error: HTMLElement; exportSlot: HTMLElement; decide: HTMLElement; rollback: HTMLElement },
  candidate: CandidateView,
  getServices: () => ImproveServices,
): void {
  setChildren(slots.origin, candidate.origin ? Button({ variant: 'quiet', label: candidate.origin.label, onPress: () => getServices().select(candidate.origin?.id ?? ''), data: { 'data-work-select': candidate.origin.id } }) : null);
  setChildren(slots.imported, candidate.imported ? Text({ variant: 'caption', children: t.tools.imported }) : null);
  setChildren(slots.checks, candidate.checks !== '' ? Text({ variant: 'small', children: candidate.checks }) : null);
  setChildren(slots.latency, candidate.latency ? Disclosure({ summary: t.tools.measured, children: [Text({ variant: 'small', children: candidate.latency.summary }), Text({ variant: 'small', muted: true, children: candidate.latency.detail })] }) : null);
  setChildren(slots.error, candidate.error !== '' ? Text({ variant: 'subheading', data: { 'data-candidate-error': true }, children: candidate.error }) : null);
  setChildren(slots.exportSlot, candidate.canExportOffer ? [Text({ variant: 'small', muted: true, children: t.tools.fileNote }), Row({ children: Button({ variant: 'quiet', label: t.tools.downloadCandidate, onPress: candidate.exportDisabled ? undefined : () => getServices().exportOffer(candidate.id), data: { 'data-tool-offer-export': candidate.id } }) })] : null);
  setChildren(
    slots.decide,
    candidate.decide
      ? Row({
          gap: 'sm',
          children: [
            Button({ variant: 'primary', label: t.tools.adopt, onPress: candidate.decide.disabled ? undefined : () => getServices().decide(candidate.id, true), data: { 'data-candidate-adopt': candidate.id } }),
            Button({ variant: 'quiet', label: t.tools.keep, onPress: candidate.decide.disabled ? undefined : () => getServices().decide(candidate.id, false), data: { 'data-candidate-reject': candidate.id } }),
          ],
        })
      : null,
  );
  setChildren(slots.rollback, candidate.rollback ? Row({ children: Button({ variant: 'quiet', label: t.tools.restore, onPress: candidate.rollback.disabled ? undefined : () => getServices().rollback(candidate.id), data: { 'data-candidate-rollback': candidate.id } }) }) : null);
}

/** One tool candidate: its target, state, reason and checks, its code and sharing, and the decision it awaits. */
function createCandidateRow(initial: CandidateView, getServices: () => ImproveServices): KeyedRow<CandidateView> {
  const slots = { origin: createSlot(), imported: createSlot(), checks: createSlot(), latency: createSlot(), error: createSlot(), exportSlot: createSlot(), decide: createSlot(), rollback: createSlot() };
  const reasonText = createText(undefined, { variant: 'small', children: initial.reason });
  const codeBlock = createCodeBlock({ label: t.tools.code, children: initial.code });
  const sendBlock = createCandidateSendBlock(getServices);
  const evalBtn = createButton({ variant: 'quiet', label: t.tools.downloadEvaluation, onPress: () => getServices().exportEvaluation(initial.id), data: { 'data-candidate-export': initial.id } });
  const codeBody = createSlot();
  setChildren(codeBody, codeBlock.element, slots.exportSlot, sendBlock.slot, Row({ children: evalBtn.element }));
  const cardBody = createSlot();
  setChildren(cardBody, slots.origin, slots.imported, reasonText.element, slots.checks, slots.latency, slots.error, Disclosure({ summary: t.tools.codeAndSharing, children: codeBody }), slots.decide, slots.rollback);
  const card = createCard(undefined, { title: initial.targetId, status: initial.state, data: { 'data-work-candidate': initial.id, 'data-change-card': true }, children: cardBody });

  const update = (candidate: CandidateView): void => {
    card.update({ title: candidate.targetId, status: candidate.state, data: { 'data-work-candidate': candidate.id, 'data-change-card': true }, children: cardBody });
    reasonText.update({ variant: 'small', children: candidate.reason });
    codeBlock.update({ label: t.tools.code, children: candidate.code });
    sendBlock.update(candidate);
    evalBtn.update({ variant: 'quiet', label: t.tools.downloadEvaluation, onPress: () => getServices().exportEvaluation(candidate.id), data: { 'data-candidate-export': candidate.id } });
    renderCandidateExtras(slots, candidate, getServices);
  };

  update(initial);
  return { element: card.element, update };
}

function offerControlProps(offers: NonNullable<ToolsView['offers']>, getServices: () => ImproveServices) {
  return {
    receive: { title: t.tools.receive, status: t.tools.receiveStatus, checked: offers.receive.checked, disabled: offers.receive.disabled, onChange: (on: boolean) => getServices().allowOffers(on), controlData: { 'data-tool-offer-receive': true } as const },
    picker: { label: t.tools.candidateFile, accept: '.json,application/json', onFiles: (files: File[]) => getServices().importOfferFile(files[0] ?? null), data: { 'data-tool-offer-file': true } as const, children: (open: () => void) => Button({ label: t.tools.chooseFile, icon: 'upload', onPress: offers.fileDisabled ? undefined : open }) },
  };
}

function renderOfferPreview(preview: NonNullable<ToolsView['offers']>['preview'], getServices: () => ImproveServices): HTMLElement | null {
  if (!preview) return null;
  return Stack({
    gap: 'sm',
    data: { 'data-tool-offer-preview': true },
    children: [
      Text({ variant: 'subheading', data: { 'data-tool-offer-target': true }, children: preview.target }),
      Text({ variant: 'small', data: { 'data-tool-offer-reason': true }, children: preview.reason }),
      Text({ variant: 'small', muted: true, data: { 'data-tool-offer-source': true }, children: preview.source }),
      Disclosure({ summary: t.tools.inspectCode, children: createCodeBlock({ label: t.tools.code, data: { 'data-tool-offer-code': true }, children: preview.code }).element }),
      Text({ variant: 'small', muted: true, children: t.tools.evaluateNote }),
      Row({ children: Button({ variant: 'primary', label: t.tools.evaluate, onPress: preview.evaluateDisabled ? undefined : () => getServices().evaluateOffer(), data: { 'data-tool-offer-evaluate': true } }) }),
    ],
  });
}

function createOffersPanel(getServices: () => ImproveServices) {
  const slot = createSlot();
  let receiveToggle: ReturnType<typeof createToggle> | null = null;
  let filePicker: ReturnType<typeof createFilePicker> | null = null;
  let previewSlot: HTMLDivElement | null = null;
  let disc: ReturnType<typeof createDisclosure> | null = null;

  const update = (offers: ToolsView['offers']): void => {
    if (!offers) {
      if (disc) {
        disc = null;
        receiveToggle = null;
        filePicker = null;
        previewSlot = null;
        setChildren(slot, null);
      }
      return;
    }
    const next = offerControlProps(offers, getServices);
    if (!disc) {
      receiveToggle = createToggle(next.receive);
      filePicker = createFilePicker(next.picker);
      previewSlot = createSlot();
      const body = createSlot();
      setChildren(body, receiveToggle.element, filePicker.element, previewSlot);
      disc = createDisclosure({ summary: t.tools.importTitle, data: { 'data-tool-offer-panel': true }, children: body });
      setChildren(slot, disc.element);
    } else {
      receiveToggle?.update(next.receive);
      filePicker?.update(next.picker);
    }
    setChildren(previewSlot!, renderOfferPreview(offers.preview, getServices));
  };

  return { slot, update };
}

function renderTransfers(offers: ToolsView['offers'], getServices: () => ImproveServices): HTMLElement | null {
  if (!offers || (offers.inbox.length === 0 && offers.outbox.length === 0)) return null;
  return Stack({
    gap: 'sm',
    data: { 'data-tool-peer-inbox': true },
    children: [
      ...offers.inbox.map((record) =>
        Row({
          gap: 'sm',
          children: [
            Text({ variant: 'small', muted: true, children: record.text }),
            Button({ variant: 'quiet', label: t.tools.previewPeer, onPress: () => getServices().previewPeerOffer(record.id), data: { 'data-tool-offer-preview-peer': record.id } }),
            Button({ variant: 'quiet', label: t.tools.dismiss, onPress: () => getServices().dismissPeerOffer(record.id), data: { 'data-tool-offer-dismiss': record.id } }),
          ],
        }),
      ),
      ...offers.outbox.map((record) =>
        Row({
          gap: 'sm',
          children: [
            Text({ variant: 'small', muted: true, children: record.text }),
            record.retry ? Button({ variant: 'quiet', label: t.tools.retryDelivery, onPress: () => getServices().retryOffer(record.id), data: { 'data-tool-offer-retry': record.id } }) : null,
          ],
        }),
      ),
    ],
  });
}

/** Tool updates: tested candidates awaiting a decision, and the explicit import and peer handoff of a candidate file. */
export function createToolUpdates(scope: Scope, initial: { readonly tools: ToolsView; readonly services: ImproveServices }) {
  let currentServices = initial.services;
  const emptySlot = createSlot();
  const offersPanel = createOffersPanel(() => currentServices);
  const transfersSlot = createSlot();
  const candidatesStack = Stack({ gap: 'md', data: { 'data-work-candidates': true } });
  const candidatesList = keyedList<CandidateView>(candidatesStack, (c) => c.id, (c) => createCandidateRow(c, () => currentServices));
  scope.onCleanup(() => candidatesList.dispose());
  const statusNotice = createNotice({ data: { 'data-experiment-status': true }, children: initial.tools.status || null });

  const element = Section({
    title: t.tools.title,
    data: { 'data-work-experiments': true },
    children: Stack({ gap: 'md', children: [emptySlot, offersPanel.slot, transfersSlot, candidatesStack, statusNotice.element] }),
  });

  const update = (next: { readonly tools: ToolsView; readonly services: ImproveServices }): void => {
    currentServices = next.services;
    const { tools } = next;
    setChildren(emptySlot, tools.empty ? Text({ variant: 'small', muted: true, data: { 'data-improvement-empty': true }, children: t.tools.empty }) : null);
    offersPanel.update(tools.offers);
    setChildren(transfersSlot, renderTransfers(tools.offers, () => currentServices));
    candidatesList.update(tools.candidates);
    statusNotice.update({ data: { 'data-experiment-status': true }, children: tools.status || null });
  };

  update(initial);
  return { element, update };
}

/** Tool updates: tested candidates awaiting a decision, and the explicit import and peer handoff of a candidate file. */
export function ToolUpdates(props: { readonly tools: ToolsView; readonly services: ImproveServices }, scope: Scope): HTMLElement {
  return createToolUpdates(scope, props).element;
}
