// Who can read the prompt (CHECK-01, REQ-01 criterion 9): every place states it, names the reader it means,
// and the cases where nothing leaves this computer agree. The wording itself is not pinned.
import { afterEach, expect, it } from 'vitest';
import { createChatSession, CANONICAL_CHAT_MODELS } from '../../apps/poolday/host/chat-session.js';
import { openConversation } from '../fixtures/conversation-view.js';
import { createExecutionPolicy } from '../../shared/vendor/reploid/chat/execution-policy.js';
import { describeCircleHost } from '../../apps/poolday/host/circle-invites.js';
import { formatHostDisclosure } from '../../server/circles/admission.js';
import { presetDisclosure } from '../../apps/poolday/ui/pool-home/privacy-controls.js';
import { ownDevicesChoice, protectionChoices, routeChoices } from '../../apps/poolday/ui/pool-home/choice-availability.js';
import { SPLIT_DISPLAY, splitReadersLine } from '../../shared/vendor/reploid/inference/protections.js';
import { DISCLOSURE_WORDING, promptDisclosure, promptExposure } from '../../apps/poolday/host/decisions/prompt-disclosure.js';
import { routeAlternatives } from '../../apps/poolday/ui/pool-home/route-alternatives.js';
import { describeAnswerChoice } from '../../apps/poolday/ui/pool-home/conversation-model-picker.js';

const cleanups = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

const [SMALL, MEDIUM] = CANONICAL_CHAT_MODELS;
const DESKTOP = 'peer:0123456789abcdef01234567';
const served = model => ({ ...model, availability: 'ready', networkAvailability: 'ready', providerIds: ['peer'], reachableProviderIds: ['peer'] });
const stored = model => ({ ...model, localCached: true, availability: 'cached', networkAvailability: 'unavailable' });
const open = createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'open', ids: [] }, computation: 'plaintext' });
const named = ids => createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'named', ids }, computation: 'plaintext' });

/** The composer line, then the sheet line once "Answer on" is open, for one session state and staged view state. */
function readers(state, viewState = {}, { pick = null } = {}) {
  const host = createChatSession({ storage: null, models: [SMALL, MEDIUM] });
  cleanups.push(() => host.close());
  const current = { ...host.getState(), localDownloadIssue: null, discoveryPhase: 'observed', peerDiscoveryTimedOut: true, ...state };
  current.defaultModel ??= current.models[0];
  const api = { ...host, getState: () => current, subscribe: () => () => undefined,
    getModelDownload: async id => ({ id, sizeBytes: 1000 }), downloadLocalModel: async () => undefined };
  const view = openConversation(api, { viewState });
  cleanups.push(() => view.dispose());
  const composer = view.composer().disclosure;
  view.controller.openSheet();
  if (pick) pick(view.controller);
  return { composer, sheet: view.sheet().disclosure, outcome: view.sheet().outcome.issue };
}

it('states who can read the prompt in the composer and the "Answer on" sheet, case by case', () => {
  const pairing = { ownerPairing: { status: 'online', hostParticipantId: DESKTOP, hostLabel: 'Studio' } };
  const partition = { ...served(MEDIUM), selectionId: `${MEDIUM.id}/distributed`, partition: { planId: 'test', participantA: 'peer:a', participantB: 'peer:b' } };
  const pool = { ...served(MEDIUM), fleet: { requester: { participantId: 'peer:pool' } } };
  const table = {
    local: readers({ models: [stored(SMALL)] }),
    stored: readers({ models: [stored(SMALL), served(MEDIUM)] }, { privacy: createExecutionPolicy() }),
    desktop: readers({ models: [served(SMALL)], ...pairing }),
    invite: readers({ models: [served(SMALL)] }, { guestInvite: { hostPeerId: DESKTOP, hostLabel: 'Ada’s laptop', token: 'x'.repeat(43) } }),
    named: readers({ models: [served(SMALL)] }, { privacy: named(['peer:fedcba9876543210fedcba98']) }),
    split: readers({ models: [{ ...MEDIUM, availability: 'unavailable', networkAvailability: 'unavailable' }, partition] },
      { privacy: open, chosenModel: partition }),
    pool: readers({ models: [pool] }, { privacy: open, chosenModel: pool }),
    blocked: readers({ models: [stored(SMALL), served(MEDIUM)] }, { privacy: createExecutionPolicy(), privacyPreset: 'own-devices' },
      { pick: controller => controller.pickComputer('network') }),
    unusable: readers({ models: [{ ...SMALL, availability: 'unavailable', networkAvailability: 'unavailable' }] }, { privacy: open, privacyTouched: true }),
    finding: readers({ models: [SMALL, MEDIUM], discoveryPhase: 'searching', peerDiscoveryTimedOut: false }),
    'non-plaintext': readers({ models: [served(SMALL)] }, { privacy: { ...open, computation: 'cryptographic' } }),
  };
  for (const [name, sites] of Object.entries(table)) {
    expect(sites.composer, name).toMatch(/\S/);
    expect(sites.sheet, name).toMatch(/\S/);
  }
  expect(new Set([table.local.composer, table.stored.composer, table.blocked.composer]).size).toBe(1);
  expect(table.desktop.composer).not.toBe(table.local.composer);
  expect(table.invite.composer).toContain('Ada’s laptop');
});

it('states who can read it in "Who can read it?": the Standard row, the notes, the split note and the route rows', () => {
  expect({
    standardRow: protectionChoices().find(row => row.value === 'plaintext').status,
    standardNote: presetDisclosure('standard'),
    ownDevicesNote: presetDisclosure('own-devices'),
    ownDevicesWithDesktopNote: presetDisclosure('own-devices', { desktop: 'Studio' }),
    localRoute: routeChoices().find(row => row.value === 'local').status,
    ownDevicesOnLocalRoute: ownDevicesChoice({ route: 'local' }).status,
    splitNote: splitReadersLine(2),
    splitEdgesNote: SPLIT_DISPLAY['requester-edges'].line,
  }).toSatisfy(notes => Object.values(notes).every(note => /\S/.test(note))
    && notes.ownDevicesWithDesktopNote.includes('Studio') && notes.splitNote.includes('2'));
});

it('states who can read it in the sheet outcome sentence', () => {
  const network = { ...served(MEDIUM) };
  const pool = { ...served(MEDIUM), fleet: { requester: { participantId: 'peer:pool' } } };
  expect({
    onContributorsFromThisDevice: describeAnswerChoice(network, 'local').issue,
    onPoolFromThisDevice: describeAnswerChoice(pool, 'local').issue,
    blockedContributors: describeAnswerChoice(network, 'network', { block: 'own-devices' }).issue,
    blockedPool: describeAnswerChoice(pool, 'network', { block: 'own-devices' }).issue,
    guestOtherModel: describeAnswerChoice({ ...MEDIUM, availability: 'unavailable', networkAvailability: 'unavailable' }, 'network',
      { block: 'guest', locked: { label: 'Ada’s laptop' } }).issue,
  }).toSatisfy(issues => Object.values(issues).every(issue => /\S/.test(issue)) && issues.guestOtherModel.includes('Ada’s laptop'));
});

it('states the invite notice the same way on the page and on the host that admits the guest', () => {
  expect(describeCircleHost('Ada’s laptop').notice).toContain('Ada’s laptop');
  expect(formatHostDisclosure({ hostPeerId: DESKTOP, hostLabel: 'Ada’s laptop' }).notice).toBe(describeCircleHost('Ada’s laptop').notice);
});

it('draws every wording from promptDisclosure, one table of cases by site', () => {
  const facts = { operator: 'Studio', desktop: 'Studio', stageCount: 2 };
  const table = Object.fromEntries(Object.entries(DISCLOSURE_WORDING).map(([name, sites]) =>
    [name, Object.fromEntries(Object.keys(sites).map(site => [site, typeof sites[site] === 'function' ? sites[site](facts) : sites[site]]))]));
  // The composer names no private pool: it states that case as the answering computer.
  expect(promptDisclosure({ site: 'composer', pool: true })).toBe(table.answering.composer);
  expect(promptDisclosure({ site: 'sheet', pool: true })).toBe(table.pool.sheet);
  expect(() => promptDisclosure({ site: 'invite', named: true })).toThrow(/states no disclosure/);
});

it('states who can read it in the composer\'s route alternatives', () => {
  const desktop = { label: 'Studio', status: 'online' };
  // Stored here but not served: from Contributors, this computer and the desktop are offered.
  const here = routeAlternatives({ current: 'contributors', model: { ...stored(SMALL) }, desktop });
  // Served but not stored: from this computer, a public computer is offered.
  const there = routeAlternatives({ current: 'device', model: served(MEDIUM), desktop: null });
  const reads = Object.fromEntries([...here, ...there].map(offer => [offer.key, offer.reads]));
  expect(Object.keys(reads).sort()).toEqual(['contributors', 'desktop', 'device']);
  expect(reads.desktop).toContain('Studio');
});

it('labels the composer control by exposure and draws a shield only while the prompt stays on this computer', () => {
  const cases = [[{ local: true }, 'device'], [{}, 'readers'], [{ usable: false }, 'readers'],
    [{ operator: 'Studio' }, 'readers'], [{ named: true }, 'readers'], [{ stages: true }, 'readers']];
  for (const [facts, exposure] of cases) {
    expect(promptDisclosure({ site: 'audience', ...facts })).toMatch(/\S/);
    expect(promptExposure(facts)).toBe(exposure);
  }
  expect(promptDisclosure({ site: 'audience', local: true })).not.toBe(promptDisclosure({ site: 'audience' }));
});
