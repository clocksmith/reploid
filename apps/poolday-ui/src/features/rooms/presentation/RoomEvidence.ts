import { createSlot, setChildren, type Child } from '@reploid/poolday-dom';
import {
  Badge,
  Button,
  createBadge,
  createButton,
  createDisclosure,
  Facts,
  List,
  ListItem,
  Notice,
  Row,
  Stack,
  Text,
} from '@reploid/poolday-ui';
import type { RoomServices, RoomSnapshot, RoomView } from '../domain/rooms';
import { rooms as t } from '../../../l10n/rooms';

type Props = { readonly view: RoomSnapshot; readonly services: RoomServices };
type Data = Record<`data-${string}`, string | boolean>;

/** A room section: its kicker, heading and a count or status beside it, as the vanilla room labelled each one. */
function createRoomSection({
  kicker,
  title,
  badge,
  badgeData,
  children,
  data,
}: {
  readonly kicker: string;
  readonly title: string;
  readonly badge?: string;
  readonly badgeData?: Data;
  readonly children: Child;
  readonly data: Data;
}) {
  const badgeHandle = badge !== undefined ? createBadge({ data: badgeData, children: badge }) : null;
  const element = Stack({
    gap: 'sm',
    data,
    children: [
      Row({
        justify: 'between',
        children: [
          Stack({
            gap: 'xs',
            children: [
              Text({ variant: 'label', muted: true, children: kicker }),
              Text({ variant: 'subheading', as: 'h2', children: title }),
            ],
          }),
          badgeHandle ? badgeHandle.element : null,
        ],
      }),
      children,
    ],
  });
  return {
    element,
    updateBadge(nextBadge: string) {
      badgeHandle?.update({ data: badgeData, children: nextBadge });
    },
  };
}

const muted = (text: Child) => Text({ variant: 'small', muted: true, children: text });

function createContractSection(initial: RoomSnapshot, getServices: () => RoomServices) {
  const factsSlot = createSlot();
  const unfrozenSlot = createSlot();
  const triggersSlot = createSlot();
  const checkpointBtn = createButton({
    label: initial.room.contract.button,
    disabled: !initial.room.contract.canCheckpoint,
    pending: initial.pending.checkpoint === true,
    pendingLabel: t.checkpointing,
    onPress: () => void getServices().freezeContract(),
    data: { 'data-pool-room-freeze-contract': true },
  });
  const errorSlot = createSlot();
  const body = createSlot();
  setChildren(body, muted(t.contractBoundary), factsSlot, unfrozenSlot, triggersSlot, Row({ children: checkpointBtn.element }), errorSlot);

  const section = createRoomSection({
    kicker: t.replay,
    title: t.contract,
    badge: initial.room.contract.label,
    data: { 'data-pool-room-contract': true, 'data-contract-status': initial.room.contract.status },
    children: body,
  });

  const update = (view: RoomSnapshot): void => {
    const { contract } = view.room;
    section.element.dataset.contractStatus = contract.status;
    section.updateBadge(contract.label);
    setChildren(factsSlot, contract.facts.length ? Facts({ items: contract.facts }) : muted(t.noCheckpoint));
    setChildren(unfrozenSlot, contract.unfrozen !== '' ? muted(contract.unfrozen) : null);
    setChildren(triggersSlot, contract.triggers !== '' ? muted(contract.triggers) : null);
    checkpointBtn.update({
      label: contract.button,
      disabled: !contract.canCheckpoint,
      pending: view.pending.checkpoint === true,
      pendingLabel: t.checkpointing,
      onPress: () => void getServices().freezeContract(),
      data: { 'data-pool-room-freeze-contract': true },
    });
    setChildren(errorSlot, view.errors.checkpoint ? Notice({ tone: 'error', children: view.errors.checkpoint }) : null);
  };

  update(initial);
  return { element: section.element, update };
}

function createPriorSection(initial: RoomSnapshot, getServices: () => RoomServices) {
  const boundarySlot = createSlot();
  const searchingSlot = createSlot();
  const errorSlot = createSlot();
  const listSlot = createSlot();
  const body = createSlot();
  setChildren(body, boundarySlot, searchingSlot, errorSlot, listSlot);

  const section = createRoomSection({
    kicker: t.reuse,
    title: t.prior,
    badge: t.count(initial.room.prior.candidates.length),
    badgeData: { 'data-pool-room-count': true },
    data: { 'data-pool-room-prior-evidence': true },
    children: body,
  });

  const update = (view: RoomSnapshot): void => {
    const { prior } = view.room;
    section.updateBadge(t.count(prior.candidates.length));
    setChildren(boundarySlot, muted(t.priorBoundary(prior.boundary)));
    setChildren(searchingSlot, prior.searching ? muted(t.priorSearching) : null);
    setChildren(errorSlot, prior.error !== '' ? muted(prior.error) : null);
    setChildren(
      listSlot,
      prior.candidates.length
        ? prior.candidates.map((candidate) =>
            Stack({
              gap: 'xs',
              data: { 'data-prior-room-qualification': candidate.qualification },
              children: [
                Text({ as: 'strong', children: candidate.title }),
                Text({ variant: 'small', children: candidate.summary }),
                ...candidate.details.map((detail) => muted(detail)),
                candidate.attached !== ''
                  ? Badge({ children: candidate.attached })
                  : candidate.attachable
                    ? Row({
                        children: Button({
                          label: t.attachPrior,
                          pending: view.pending[`prior:${candidate.hash}`] === true,
                          pendingLabel: t.attaching,
                          onPress: () => void getServices().attachPrior(candidate.hash, candidate.originRoomId),
                          data: { 'data-pool-room-attach-prior': candidate.hash, 'data-pool-room-prior-origin': candidate.originRoomId },
                        }),
                      })
                    : Badge({ children: t.manualQualification }),
                view.errors[`prior:${candidate.hash}`] ? Notice({ tone: 'error', children: view.errors[`prior:${candidate.hash}`] }) : null,
                Text({ variant: 'caption', muted: true, children: candidate.meta }),
              ],
            }),
          )
        : muted(prior.empty),
    );
  };

  update(initial);
  return { element: section.element, update };
}

function renderProofChildren(proof: RoomView['proof']) {
  return [
    muted(t.proofStatus(proof.status)),
    proof.frozen
      ? [
          Facts({ items: proof.facts }),
          muted(t.proofRule),
          proof.evaluated
            ? List({ children: proof.metrics.map((m) => ListItem({ title: m.title, status: m.detail, trailing: Badge({ children: m.meta ?? '' }) })) })
            : muted(t.noEvaluation),
        ]
      : muted(t.notFrozen),
    proof.gaps !== '' ? muted(proof.gaps) : null,
  ];
}

function renderCampaignChildren(campaign: RoomView['campaign']) {
  return [
    Text({ variant: 'small', children: campaign.state }),
    campaign.dimensions.length > 0
      ? List({ children: campaign.dimensions.map((d) => ListItem({ title: d.title, status: d.detail, trailing: Badge({ children: d.meta ?? '' }) })) })
      : null,
    campaign.eligible.length > 0
      ? List({ children: campaign.eligible.map((e) => ListItem({ title: e.title, status: e.detail, href: e.href, label: t.openRoom })) })
      : null,
    muted(campaign.boundary),
    muted(t.campaignNote),
  ];
}

/**
 * The room's governance sections: the replay checkpoint, the predeclared resolution criteria, the adjudication proof,
 * the public-protein campaign and exact-sequence prior-room evidence, each with its stated boundary.
 */
export function createRoomEvidence(initial: Props) {
  let currentServices = initial.services;
  const contractSec = createContractSection(initial.view, () => currentServices);
  const resolutionBody = createSlot();
  const resolutionSec = createRoomSection({
    kicker: t.decisionBoundary,
    title: t.resolution,
    badge: initial.view.room.resolution.label,
    data: { 'data-pool-room-resolution': true, 'data-resolution-status': initial.view.room.resolution.status },
    children: resolutionBody,
  });
  const proofBody = createSlot();
  const proofSec = createRoomSection({ kicker: t.proofKicker, title: t.proof, data: { 'data-pool-room-adjudication-proof': true }, children: proofBody });
  const campaignBody = createSlot();
  const campaignSec = createRoomSection({
    kicker: t.campaignKicker,
    title: t.campaign,
    badge: t.count(initial.view.room.campaign.count),
    data: { 'data-pool-protein-campaign': true },
    children: campaignBody,
  });
  const priorSec = createPriorSection(initial.view, () => currentServices);

  const element = Stack({
    gap: 'lg',
    data: { 'data-pool-room-evidence': true },
    children: [contractSec.element, resolutionSec.element, proofSec.element, campaignSec.element, priorSec.element],
  });

  const update = (next: Props): void => {
    currentServices = next.services;
    const { resolution, proof, campaign } = next.view.room;
    contractSec.update(next.view);
    resolutionSec.element.dataset.resolutionStatus = resolution.status;
    resolutionSec.updateBadge(resolution.label);
    setChildren(resolutionBody, muted(resolution.boundary), resolution.facts.length ? Facts({ items: resolution.facts }) : muted(t.noCriteria));
    setChildren(proofBody, ...renderProofChildren(proof));
    campaignSec.updateBadge(t.count(campaign.count));
    setChildren(campaignBody, ...renderCampaignChildren(campaign));
    priorSec.update(next.view);
  };

  update(initial);
  return { element, update };
}

/**
 * The room's governance sections: the replay checkpoint, the predeclared resolution criteria, the adjudication proof,
 * the public-protein campaign and exact-sequence prior-room evidence, each with its stated boundary.
 */
export function RoomEvidence(props: Props): HTMLElement {
  return createRoomEvidence(props).element;
}

/** The room's signed proposals, each with what supports it, what is missing and what would distinguish it. */
export function createRoomProposals(initial: { readonly view: RoomSnapshot }) {
  const listSlot = createSlot();
  const body = createSlot();
  setChildren(body, muted(t.proposalsBoundary), listSlot);
  const section = createRoomSection({
    kicker: t.inspiration,
    title: t.proposals,
    badge: t.count(initial.view.room.proposals.length),
    data: { 'data-pool-room-proposals': true },
    children: body,
  });

  const update = (next: { readonly view: RoomSnapshot }): void => {
    const proposals = next.view.room.proposals;
    section.updateBadge(t.count(proposals.length));
    setChildren(
      listSlot,
      proposals.length
        ? proposals.map((proposal) =>
            Stack({
              gap: 'xs',
              data: { 'data-proposal-kind': proposal.kind },
              children: [
                Row({ justify: 'between', children: [Text({ as: 'strong', children: proposal.title }), Badge({ children: proposal.status })] }),
                Text({ variant: 'small', children: proposal.summary }),
                Facts({ items: proposal.facts }),
                Row({ children: Button({ variant: 'quiet', label: t.inspectProposal, href: proposal.href }) }),
              ],
            }),
          )
        : muted(t.noProposals),
    );
  };

  update(initial);
  return { element: section.element, update };
}

/** The room's signed proposals, each with what supports it, what is missing and what would distinguish it. */
export function RoomProposals(props: { readonly view: RoomSnapshot }): HTMLElement {
  return createRoomProposals(props).element;
}

function renderCanvasColumn(
  title: string,
  badge: string,
  items: ReadonlyArray<{ readonly title: string; readonly detail?: string }>,
  empty: string,
  state: string,
): HTMLElement {
  return Stack({
    gap: 'xs',
    data: { 'data-pool-room-canvas-column': state },
    children: [
      Row({ justify: 'between', children: [Text({ as: 'strong', children: title }), Badge({ children: badge })] }),
      items.length
        ? List({ children: items.map((item) => ListItem({ title: item.title, status: item.detail })) })
        : muted(empty),
    ],
  });
}

function renderCanvasElement(canvas: NonNullable<RoomSnapshot['room']['canvas']>): HTMLElement {
  return createRoomSection({
    kicker: t.canvasKicker,
    title: t.canvas,
    data: { 'data-pool-room-adjudication-canvas': true },
    children: [
      renderCanvasColumn(t.canvasAccepted(canvas.accepted.length), t.admitted, canvas.accepted, t.noAccepted, 'accepted'),
      renderCanvasColumn(t.canvasDisputed(canvas.disputed.length), t.unresolvedBadge, canvas.disputed, t.noDisputed, 'disputed'),
      renderCanvasColumn(t.canvasMissing, t.pendingBadge, canvas.missing, t.noMissing, 'missing'),
    ],
  }).element;
}

/** Accepted, disputed and missing evidence side by side, once the room has a question, a result or memory. */
export function createAdjudicationCanvas(initial: { readonly view: RoomSnapshot }) {
  const slot = createSlot();
  const update = (next: { readonly view: RoomSnapshot }): void => {
    const canvas = next.view.room.canvas;
    setChildren(slot, canvas ? renderCanvasElement(canvas) : null);
  };
  update(initial);
  return { element: slot, update };
}

/** Accepted, disputed and missing evidence side by side, once the room has a question, a result or memory. */
export function AdjudicationCanvas({ view }: { readonly view: RoomSnapshot }): HTMLElement | null {
  return view.room.canvas ? renderCanvasElement(view.room.canvas) : null;
}

/** The room timeline: anchors and the latest entries, with intervening events folded behind a disclosure. */
export function createRoomTimeline(initial: { readonly view: RoomSnapshot }) {
  const shownList = List({ children: null });
  const hiddenSlot = createSlot();
  let hiddenDisc: ReturnType<typeof createDisclosure> | null = null;
  const body = createSlot();
  setChildren(body, shownList, hiddenSlot);
  const section = createRoomSection({
    kicker: t.causal,
    title: t.timeline,
    badge: t.count(initial.view.room.timeline.length),
    data: { 'data-pool-room-timeline': true },
    children: body,
  });

  const entryRow = (item: RoomSnapshot['room']['timelineShown'][number]) =>
    ListItem({ title: item.title, status: `${item.summary} ${item.meta}`, trailing: Badge({ children: item.status }) });

  const update = (next: { readonly view: RoomSnapshot }): void => {
    const room = next.view.room;
    section.updateBadge(t.count(room.timeline.length));
    setChildren(shownList, room.timeline.length ? room.timelineShown.map(entryRow) : ListItem({ title: t.roomCreated, status: t.roomCreatedBody }));
    if (room.timelineHidden.length > 0) {
      const items = List({ children: room.timelineHidden.map(entryRow) });
      if (!hiddenDisc) {
        hiddenDisc = createDisclosure({ summary: t.intervening(room.timelineHidden.length), quiet: true, children: items });
        setChildren(hiddenSlot, hiddenDisc.element);
      } else {
        hiddenDisc.update({ summary: t.intervening(room.timelineHidden.length), quiet: true, children: items });
      }
    } else if (hiddenDisc) {
      hiddenDisc = null;
      setChildren(hiddenSlot, null);
    }
  };

  update(initial);
  return { element: section.element, update };
}

/** The room timeline: anchors and the latest entries, with intervening events folded behind a disclosure. */
export function RoomTimeline(props: { readonly view: RoomSnapshot }): HTMLElement {
  return createRoomTimeline(props).element;
}
