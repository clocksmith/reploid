import { createSlot, setChildren } from '@reploid/poolday-dom';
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

type Props = { readonly room: RoomView; readonly view: RoomSnapshot; readonly services: RoomServices };

/** A room section: its kicker, heading and an optional count, as the vanilla room labelled each one. */
function createHeading(kicker: string, title: string, count?: number) {
  const badge = count !== undefined ? createBadge({ data: { 'data-pool-room-count': true }, children: t.count(count) }) : null;
  const element = Row({
    justify: 'between',
    children: [
      Stack({ gap: 'xs', children: [Text({ variant: 'label', muted: true, children: kicker }), Text({ variant: 'subheading', as: 'h2', children: title })] }),
      badge ? badge.element : null,
    ],
  });
  return {
    element,
    updateCount(nextCount: number) {
      badge?.update({ data: { 'data-pool-room-count': true }, children: t.count(nextCount) });
    },
  };
}

function renderQuestionContent(room: RoomView, view: RoomSnapshot) {
  if (!room.question) {
    return [
      Text({ variant: 'subheading', as: 'h2', children: t.noQuestion }),
      Row({
        gap: 'sm',
        children: [
          Button({ label: t.askQuestion, href: room.next.href }),
          Button({ label: t.loadSample, disabled: true, describedBy: 'pool-room-sample-blocked', data: { 'data-pool-load-sample-dispute': true } }),
        ],
      }),
      Text({ variant: 'small', muted: true, id: 'pool-room-sample-blocked', data: { 'data-pool-load-sample-dispute-reason': true }, children: view.sampleBlocked }),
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
  const unresolvedHead = createHeading(t.openQuestions, t.unresolved, initial.room.unresolved.length);
  const memoryHead = createHeading(t.decisionMemory, t.remembered, initial.room.memory.length);
  const archiveHead = createHeading(t.immutable, t.archive, initial.room.archive.length);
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
      Stack({ gap: 'sm', data: { 'data-pool-room-roles': true }, children: [createHeading(t.participate, t.roles).element, slots.rolesList] }),
      facts.element,
    ],
  });
  const disc = createDisclosure({ summary: t.history, quiet: true, data: { 'data-pool-room-technical-disclosure': true }, children: body });

  const update = ({ room, view, services }: Props): void => {
    unresolvedHead.updateCount(room.unresolved.length);
    memoryHead.updateCount(room.memory.length);
    archiveHead.updateCount(room.archive.length);
    renderRoomLists(room, slots);
    evidence.update({ view, services });
    timeline.update({ view });
    proposals.update({ view });
    facts.update({ items: room.facts });
  };

  update(initial);
  return { element: disc.element, update };
}

/** The research room projected from signed records: question, result, next action, then its history and details. */
export function createResearchRoom(initial: Props) {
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

  const update = (next: Props): void => {
    const { room, view, services } = next;
    element.dataset.roomId = room.roomId;
    element.dataset.roomPanel = view.panel;
    statusBadge.update({ data: { 'data-pool-room-status': room.status }, children: room.statusLabel });
    setChildren(
      recoverySlot,
      room.recovery
        ? Notice({ tone: 'pending', data: { 'data-pool-room-recovery': true }, children: [room.recovery.states.join(' · '), ...room.recovery.details].filter(Boolean).join(' ') })
        : null,
    );
    setChildren(questionBody, renderQuestionContent(room, view));
    setChildren(resultBody, renderResultContent(room));
    canvas.update({ view });
    setChildren(actionCard, renderNextCardContent(room, view, services));
    history.update(next);
  };

  update(initial);
  return { element, update };
}

/** The research room projected from signed records: question, result, next action, then its history and details. */
export function ResearchRoom(props: Props): HTMLElement {
  return createResearchRoom(props).element;
}
