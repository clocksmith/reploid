import { createSlot, nextId, setChildren } from '@reploid/poolday-dom';
import {
  Badge,
  Button,
  createBadge,
  createDisclosure,
  createFacts,
  Disclosure,
  Facts,
  List,
  ListItem,
  Notice,
  Row,
  Stack,
  Text,
} from '@reploid/poolday-ui';
import type { RoomServices, RoomSnapshot, RoomView } from '../../domain/rooms';
import { rooms as t } from '../../../../l10n/rooms';
import {
  createAdjudicationCanvas,
  createRoomEvidence,
  createRoomProposals,
  createRoomTimeline,
} from '../RoomEvidence';
import { createSectionHeader } from './ResearchWorkspacePanels';

type Props = { readonly room: RoomView; readonly view: RoomSnapshot; readonly services: RoomServices };

function renderQuestionContent(room: RoomView, view: RoomSnapshot, blockedId: string) {
  if (!room.question) {
    return [
      Text({ variant: 'subheading', as: 'h2', children: t.noQuestion }),
      Row({
        gap: 'sm',
        children: [
          Button({ label: t.askQuestion, href: room.next.href }),
          Button({ label: t.loadSample, disabled: true, describedBy: blockedId, data: { 'data-pool-load-sample-dispute': true } }),
        ],
      }),
      Text({ variant: 'small', muted: true, id: blockedId, data: { 'data-pool-load-sample-dispute-reason': true }, children: view.sampleBlocked }),
    ];
  }
  return [
    Text({ variant: 'subheading', as: 'h2', children: room.question.title }),
    room.question.text !== '' ? Text({ children: room.question.text }) : null,
    Facts({ items: room.question.facts }),
    room.question.gaps.length > 0
      ? Disclosure({ summary: room.question.gapsTitle, quiet: true, children: room.question.gaps.map((gap) => Text({ variant: 'small', children: gap })) })
      : null,
  ];
}

function renderResultContent(room: RoomView) {
  if (!room.result) {
    return [
      Text({ variant: 'subheading', as: 'h2', children: t.noResult }),
      Row({ children: Button({ variant: 'primary', label: t.run, href: room.requestHref }) }),
    ];
  }
  return [
    Row({ justify: 'between', children: [Text({ variant: 'subheading', as: 'h2', children: t.evidence }), Badge({ children: room.result.status })] }),
    Facts({ items: [[t.agreement, room.result.agreement], [t.review, room.result.review], [t.receipt, room.result.receipt]] }),
    Button({ label: t.review, href: room.result.reviewHref }),
    Disclosure({
      summary: t.technical,
      quiet: true,
      children: [
        Facts({ items: room.result.technical }),
        Text({ as: 'strong', children: t.uncertaintyLimits }),
        ...(room.result.uncertainty.length
          ? room.result.uncertainty.map((entry) => Text({ variant: 'small', children: entry }))
          : [Text({ variant: 'caption', muted: true, children: t.noUncertainty })]),
        Text({ variant: 'caption', muted: true, children: t.rawHidden }),
      ],
    }),
  ];
}

function renderNextCardContent(room: RoomView, view: RoomSnapshot, services: RoomServices) {
  const approve = room.next.approve;
  const approveKey = approve ? (approve.kind === 'candidate' ? `candidate:${approve.targetHash}` : `task:${approve.taskId}`) : '';
  return [
    Text({ variant: 'label', muted: true, children: t.next }),
    Text({ variant: 'subheading', as: 'h2', children: room.next.title }),
    Text({ children: room.next.body }),
    room.next.boundary !== '' ? Text({ variant: 'small', muted: true, children: room.next.boundary }) : null,
    room.next.basis !== ''
      ? Disclosure({ summary: t.whyAction, quiet: true, children: [Text({ variant: 'small', children: room.next.reason }), Text({ variant: 'small', children: room.next.basis })] })
      : null,
    room.next.raw.length > 0 ? Disclosure({ summary: t.rawCandidate, quiet: true, children: Facts({ items: room.next.raw }) }) : null,
    Row({
      gap: 'sm',
      children: [
        approve
          ? Button({
              variant: 'primary',
              label: approve.label,
              pending: view.pending[approveKey] === true,
              pendingLabel: t.signing,
              onPress: () =>
                void (approve.kind === 'candidate'
                  ? services.approveCandidate(approve.targetHash, approve.contractHash)
                  : services.approveTask(approve.taskId, approve.targetHash)),
              data:
                approve.kind === 'candidate'
                  ? { 'data-pool-room-approve-candidate': approve.targetHash, 'data-pool-room-candidate-contract': approve.contractHash }
                  : { 'data-pool-room-approve-task': approve.taskId, 'data-pool-room-task-target': approve.targetHash },
            })
          : null,
        Button({ label: t.open, href: room.next.href }),
      ],
    }),
    approveKey !== '' && view.errors[approveKey] ? Notice({ tone: 'error', children: view.errors[approveKey] }) : null,
  ];
}

function renderRoomLists(
  room: RoomView,
  slots: { participants: HTMLElement; unresolvedBody: HTMLElement; memoryBody: HTMLElement; archiveBody: HTMLElement; rolesList: HTMLElement },
): void {
  setChildren(
    slots.participants,
    room.participants.length
      ? room.participants.map((entry) => Text({ variant: 'small', children: [entry.role, entry.label, entry.status].filter(Boolean).join(' · ') }))
      : Text({ variant: 'small', muted: true, children: t.noParticipants }),
  );
  setChildren(
    slots.unresolvedBody,
    room.unresolved.length
      ? List({ children: room.unresolved.map((e) => ListItem({ title: e.title, status: e.detail, href: e.href, data: { 'data-kind': e.kind } })) })
      : Text({ variant: 'small', muted: true, children: t.noUnresolved }),
  );
  setChildren(
    slots.memoryBody,
    Text({ variant: 'small', muted: true, children: t.memoryBoundary(room.memoryPolicy) }),
    room.memory.length ? List({ children: room.memory.map((e) => ListItem({ title: e.title, status: `${e.detail} ${e.meta}` })) }) : Text({ variant: 'small', muted: true, children: t.noMemory }),
  );
  setChildren(
    slots.archiveBody,
    Text({ variant: 'small', muted: true, children: t.archiveBoundary(room.archiveBoundary) }),
    room.archive.length
      ? List({ children: room.archive.map((e) => ListItem({ title: e.title, status: [e.detail, e.exclusion, e.meta].filter(Boolean).join(' '), data: { 'data-archive-state': e.state } })) })
      : Text({ variant: 'small', muted: true, children: t.noArchive }),
  );
  setChildren(slots.rolesList, room.roles.map((role) => ListItem({ title: role.title, status: role.body, href: role.href, label: role.link })));
}

function createHistoryDisclosure(initial: Props) {
  const slots = { participants: Stack({ gap: 'xs', data: { 'data-pool-room-participants': true } }), unresolvedBody: createSlot(), memoryBody: createSlot(), archiveBody: createSlot(), rolesList: List({ children: null }) };
  const unresolvedHead = createSectionHeader({ kicker: t.openQuestions, title: t.unresolved, as: 'h2', badge: t.count(initial.room.unresolved.length), badgeData: { 'data-pool-room-count': true } });
  const memoryHead = createSectionHeader({ kicker: t.decisionMemory, title: t.remembered, as: 'h2', badge: t.count(initial.room.memory.length), badgeData: { 'data-pool-room-count': true } });
  const archiveHead = createSectionHeader({ kicker: t.immutable, title: t.archive, as: 'h2', badge: t.count(initial.room.archive.length), badgeData: { 'data-pool-room-count': true } });
  const evidence = createRoomEvidence({ view: initial.view, services: initial.services });
  const timeline = createRoomTimeline({ view: initial.view });
  const proposals = createRoomProposals({ view: initial.view });
  const facts = createFacts(undefined, { items: initial.room.facts });

  const body = Stack({
    gap: 'lg',
    children: [
      slots.participants,
      Stack({ gap: 'sm', data: { 'data-pool-room-unresolved': true }, children: [unresolvedHead.element, slots.unresolvedBody] }),
      Stack({ gap: 'sm', data: { 'data-pool-room-memory': true }, children: [memoryHead.element, slots.memoryBody] }),
      evidence.element,
      Stack({ gap: 'sm', data: { 'data-pool-room-archive': true }, children: [archiveHead.element, slots.archiveBody] }),
      timeline.element,
      proposals.element,
      Stack({ gap: 'sm', data: { 'data-pool-room-roles': true }, children: [createSectionHeader({ kicker: t.participate, title: t.roles, as: 'h2' }).element, slots.rolesList] }),
      facts.element,
    ],
  });
  let open = false;
  let dirty = false;
  let latest = initial;
  const apply = ({ room, view, services }: Props): void => {
    dirty = false;
    unresolvedHead.updateBadge(t.count(room.unresolved.length));
    memoryHead.updateBadge(t.count(room.memory.length));
    archiveHead.updateBadge(t.count(room.archive.length));
    renderRoomLists(room, slots);
    evidence.update({ view, services });
    timeline.update({ view });
    proposals.update({ view });
    facts.update({ items: room.facts });
  };
  const disc = createDisclosure({
    summary: t.history,
    quiet: true,
    onToggle: (nextOpen) => {
      open = nextOpen;
      if (open && dirty) apply(latest);
    },
    data: { 'data-pool-room-technical-disclosure': true },
    children: body,
  });

  const update = (next: Props): void => {
    latest = next;
    if (!open) { dirty = true; return; }
    apply(next);
  };

  apply(initial);
  return { element: disc.element, update };
}

const recoveryNotice = (room: RoomView) =>
  room.recovery
    ? Notice({ tone: 'pending', data: { 'data-pool-room-recovery': true }, children: [room.recovery.states.join(' · '), ...room.recovery.details].filter(Boolean).join(' ') })
    : null;

function syncRoomCards(
  prev: Props | null,
  next: Props,
  slots: { readonly recoverySlot: HTMLElement; readonly questionBody: HTMLElement; readonly resultBody: HTMLElement; readonly actionCard: HTMLElement },
  blockedId: string,
): void {
  const { room, view, services } = next;
  if (!prev || room.recovery !== prev.room.recovery) setChildren(slots.recoverySlot, recoveryNotice(room));
  if (!prev || room.question !== prev.room.question || view.sampleBlocked !== prev.view.sampleBlocked) {
    setChildren(slots.questionBody, renderQuestionContent(room, view, blockedId));
  }
  if (!prev || room.result !== prev.room.result || room.requestHref !== prev.room.requestHref) {
    setChildren(slots.resultBody, renderResultContent(room));
  }
  if (!prev || room.next !== prev.room.next || view.pending !== prev.view.pending || view.errors !== prev.view.errors || services !== prev.services) {
    setChildren(slots.actionCard, renderNextCardContent(room, view, services));
  }
}

/** The research room projected from signed records: question, result, next action, then its history and details. */
export function createResearchRoom(initial: Props) {
  const blockedId = nextId('pool-room-sample-blocked');
  const statusBadge = createBadge({ data: { 'data-pool-room-status': initial.room.status }, children: initial.room.statusLabel });
  const recoverySlot = createSlot();
  const questionBody = createSlot();
  const resultBody = createSlot();
  const canvas = createAdjudicationCanvas({ view: initial.view });
  const actionCard = Stack({ gap: 'sm', data: { 'data-pool-room-action-card': true } });
  const history = createHistoryDisclosure(initial);

  const element = Stack({
    gap: 'lg',
    data: {
      'data-pool-research-room': true,
      'data-room-id': initial.room.roomId,
      'data-room-route': 'room-1',
      'data-room-panel': initial.view.panel,
    },
    children: [
      Row({
        justify: 'between',
        children: [
          Stack({
            gap: 'xs',
            children: [Text({ variant: 'label', muted: true, children: t.kicker }), Text({ variant: 'heading', as: 'h2', children: t.room })],
          }),
          statusBadge.element,
        ],
      }),
      recoverySlot,
      Stack({ gap: 'sm', data: { 'data-pool-room-question': true }, children: [Text({ variant: 'label', muted: true, children: t.question }), questionBody] }),
      Stack({ gap: 'sm', data: { 'data-pool-room-result': true, 'data-room-result-card': true }, children: [Text({ variant: 'label', muted: true, children: t.result }), resultBody] }),
      canvas.element,
      actionCard,
      history.element,
    ],
  });

  let prev: Props | null = null;
  const slots = { recoverySlot, questionBody, resultBody, actionCard };
  const update = (next: Props): void => {
    const { room, view } = next;
    element.dataset.roomId = room.roomId;
    element.dataset.roomPanel = view.panel;
    statusBadge.update({ data: { 'data-pool-room-status': room.status }, children: room.statusLabel });
    syncRoomCards(prev, next, slots, blockedId);
    canvas.update({ view });
    history.update(next);
    prev = next;
  };

  update(initial);
  return { element, update };
}

/** The research room projected from signed records: question, result, next action, then its history and details. */
export function ResearchRoom(props: Props): HTMLElement {
  return createResearchRoom(props).element;
}
