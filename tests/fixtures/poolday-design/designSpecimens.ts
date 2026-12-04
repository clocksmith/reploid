// Composes each shipped screen for the design page: the conversation screens run on the host's conversation
// controller over an in-memory session, and the Computers, Settings and details panels on their own
// infrastructure adapters over the same session, so every specimen is the shipped screen, not a copy.
import type { Child, Scope } from '@reploid/poolday-dom';
import type { ConversationCommands, ConversationPort } from '../../../apps/poolday-ui/src/features/chat/domain/conversation';
import { createConversation } from '../../../apps/poolday-ui/src/features/chat/infrastructure/conversation';
import { createAnswerOnSheet } from '../../../apps/poolday-ui/src/features/chat/presentation/AnswerOnSheet';
import { AdapterChoices } from '../../../apps/poolday-ui/src/features/chat/presentation/AdapterChoices';
import {
  CarryForwardDialog,
  createPrivacyDialog,
  DownloadDialog,
  PrivacyDialog,
  RemotePermissionDialog,
  RenameDialog,
} from '../../../apps/poolday-ui/src/features/chat/presentation/ChatDialogs';
import { ChatWorkspace } from '../../../apps/poolday-ui/src/features/chat/presentation/ChatWorkspace';
import { ComposerBar } from '../../../apps/poolday-ui/src/features/chat/presentation/ComposerBar';
import { openConversation, subscribeConversation } from '../../../apps/poolday-ui/src/features/chat/presentation/conversationContext';
import { ThreadsPanel } from '../../../apps/poolday-ui/src/features/chat/presentation/ThreadsPanel';
import type { ComputersServices, FleetAccountView } from '../../../apps/poolday-ui/src/features/computers/domain/services';
import { createComputersServices } from '../../../apps/poolday-ui/src/features/computers/infrastructure/hostComputers';
import { ComputersPanel } from '../../../apps/poolday-ui/src/features/computers/presentation/ComputersPanel';
import { ActivityList, FleetAccount } from '../../../apps/poolday-ui/src/features/computers/presentation/FleetAccount';
import { PairingLinkDialog } from '../../../apps/poolday-ui/src/features/computers/presentation/PairingLinkDialog';
import { PublicNetwork } from '../../../apps/poolday-ui/src/features/computers/presentation/PublicNetwork';
import { ThisComputer } from '../../../apps/poolday-ui/src/features/computers/presentation/ThisComputer';
import { YourComputers } from '../../../apps/poolday-ui/src/features/computers/presentation/YourComputers';
import type { CompositionSpecimen } from '../../../apps/poolday-ui/src/features/design/presentation/DesignPage';
import { createDetailsServices } from '../../../apps/poolday-ui/src/features/details/infrastructure/hostDetails';
import { ConversationDetailsPanel } from '../../../apps/poolday-ui/src/features/details/presentation/ConversationDetailsPanel';
import { createSettingsServices } from '../../../apps/poolday-ui/src/features/settings/infrastructure/hostSettings';
import { SettingsPanel } from '../../../apps/poolday-ui/src/features/settings/presentation/SettingsPanel';
import { createAppearanceStore } from '../../../apps/poolday-ui/src/features/shell/infrastructure/appearance';
import { askSpecimenServices } from './askSpecimens';
import { AskPage } from '../../../apps/poolday-ui/src/features/ask/presentation/AskPage';
import { computeSpecimenServices } from './computeSpecimens';
import { ComputePage } from '../../../apps/poolday-ui/src/features/compute/presentation/ComputePage';
import { createDemoChat, type DemoChat } from './demoChat';
import * as fixtures from './designFixtures';
import { createExperimentsHost, createImproveHost } from './pageFixtures';
import { createExperimentsServices } from '../../../apps/poolday-ui/src/features/experiments/infrastructure/hostExperiments';
import { ExperimentsPage } from '../../../apps/poolday-ui/src/features/experiments/presentation/ExperimentsPage';
import { examplesSpecimenServices } from './examplesSpecimens';
import { ExamplesPage } from '../../../apps/poolday-ui/src/features/examples/presentation/ExamplesPage';
import { createImproveServices } from '../../../apps/poolday-ui/src/features/improve/infrastructure/hostImprove';
import { ImprovePage } from '../../../apps/poolday-ui/src/features/improve/presentation/ImprovePage';
import { createRecordsServices } from '../../../apps/poolday-ui/src/features/records/infrastructure/hostRecords';
import { RecordsPage } from '../../../apps/poolday-ui/src/features/records/presentation/RecordsPage';
import { createRoomServices } from '../../../apps/poolday-ui/src/features/rooms/infrastructure/hostRooms';
import { RoomPage } from '../../../apps/poolday-ui/src/features/rooms/presentation/RoomPage';
import { ResearchWorkspace } from '../../../apps/poolday-ui/src/features/rooms/presentation/ResearchWorkspace';
import { AdjudicationCanvas, RoomEvidence, RoomProposals, RoomTimeline } from '../../../apps/poolday-ui/src/features/rooms/presentation/RoomEvidence';
import { memoryStorage, RECORDS_ROOM, recordsSeed, ROOM_ROOM } from './recordFixtures';

type Setup = (port: ConversationPort, demo: DemoChat) => void;
type LiveOptions = { readonly options?: Parameters<typeof createDemoChat>[0]; readonly setup?: Setup };

/** Opens a live conversation owned by `scope` over a fresh in-memory session. */
function liveConversation(scope: Scope, { options, setup }: LiveOptions, build: (port: ConversationPort) => Child): Child {
  const port = openConversation(scope, () => {
    const demo = createDemoChat({ answerDelayMs: 900, ...options });
    const created = createConversation({ host: { chat: demo.chat } });
    setup?.(created, demo);
    return created;
  });
  return build(port);
}

function liveSheet(scope: Scope, liveOptions: LiveOptions): Child {
  return liveConversation(scope, liveOptions, (port) => {
    const handle = createAnswerOnSheet(scope, {
      presentation: 'inline',
      sheet: port.getSnapshot().sheet,
      commands: port,
      onInspectProviders: () => undefined,
    });
    subscribeConversation(scope, port, (snapshot) => {
      handle.update({ presentation: 'inline', sheet: snapshot.sheet, commands: port, onInspectProviders: () => undefined });
    });
    return handle.element;
  });
}

function livePrivacy(scope: Scope, liveOptions: LiveOptions): Child {
  return liveConversation(scope, liveOptions, (port) => {
    const handle = createPrivacyDialog(scope, { presentation: 'inline', privacy: port.getSnapshot().privacy, commands: port });
    subscribeConversation(scope, port, (snapshot) => {
      handle.update({ presentation: 'inline', privacy: snapshot.privacy, commands: port });
    });
    return handle.element;
  });
}

/** Commands that change nothing, for parts shown from a fixed record. */
const still = new Proxy({}, { get: () => () => undefined }) as ConversationCommands;
const selectSeeded: Setup = (port) => port.selectThread('seed-0');

function liveComputers(scope: Scope, build: (services: ComputersServices) => Child): Child {
  const services = createComputersServices({ host: { chat: createDemoChat().chat }, earning: Promise.resolve(null) });
  scope.onCleanup(() => services.dispose());
  return build(services);
}

function liveDetails(scope: Scope, inspect = false): Child {
  const demo = createDemoChat({ threads: 2 });
  demo.chat.select('seed-0');
  const services = createDetailsServices({ host: { chat: demo.chat } });
  scope.onCleanup(() => services.dispose());
  return ConversationDetailsPanel({ services, attemptId: inspect ? 'seed-0-attempt' : null }, scope);
}

function liveSettings(scope: Scope): Child {
  const services = createSettingsServices({ host: { chat: createDemoChat().chat } });
  const appearance = createAppearanceStore(null);
  scope.onCleanup(() => {
    services.dispose();
    appearance.dispose();
  });
  return SettingsPanel({ services, appearance }, scope);
}

/** A pairing link opened on this device, as the Computers adapter reads it from the address. */
function livePairingLink(scope: Scope): Child {
  const base = createComputersServices({ host: { chat: createDemoChat().chat }, earning: Promise.resolve(null) });
  scope.onCleanup(() => base.dispose());
  const services: ComputersServices = {
    ...base,
    owner: { ...base.owner, linkTarget: () => fixtures.pairingTarget, forgetLink: () => undefined },
  };
  return PairingLinkDialog({ services, presentation: 'inline' }, scope);
}

/** The Changes page over an in-memory work session; `select` opens one attempt as a selection would. */
function liveImprove(scope: Scope, { empty = false, select }: { readonly empty?: boolean; readonly select?: string } = {}): Child {
  const services = createImproveServices({ host: createImproveHost({ empty }) });
  if (select) services.select(select);
  scope.onCleanup(() => services.dispose());
  return ImprovePage({ services }, scope);
}

function liveExperiments(scope: Scope): Child {
  const services = createExperimentsServices({ host: createExperimentsHost() });
  scope.onCleanup(() => services.dispose());
  return ExperimentsPage({ services }, scope);
}

function liveRecords(scope: Scope, seeded = false): Child {
  const services = createRecordsServices({
    storage: memoryStorage(seeded ? recordsSeed : {}),
    getRoomId: () => (seeded ? RECORDS_ROOM : `${RECORDS_ROOM}-empty`),
    poll: false,
  });
  scope.onCleanup(() => services.dispose());
  return RecordsPage({ services }, scope);
}

function liveRoom(scope: Scope): Child {
  const services = createRoomServices({ storage: memoryStorage(), getRoomId: () => ROOM_ROOM, hydrate: false });
  scope.onCleanup(() => services.dispose());
  return RoomPage({ services }, scope);
}

/** One part of Research Room-1 over the same staged, empty room. */
function liveRoomPart(scope: Scope, part: 'workspace' | 'evidence' | 'proposals' | 'canvas' | 'timeline'): Child {
  const services = createRoomServices({ storage: memoryStorage(), getRoomId: () => ROOM_ROOM, hydrate: false });
  scope.onCleanup(() => services.dispose());
  const view = services.getSnapshot();
  if (part === 'workspace') return ResearchWorkspace({ view, services }, scope);
  if (part === 'evidence') return RoomEvidence({ view, services });
  if (part === 'proposals') return RoomProposals({ view });
  // The empty room has no canvas; this stages one disputed question over it.
  if (part === 'canvas') {
    const canvas = {
      accepted: [{ title: 'Signal peptide annotation', detail: 'research prior evidence · sha256:4a1c...' }],
      disputed: [{ title: 'Two results disagree', detail: 'Independent execution or review required.' }],
      missing: [],
    };
    return AdjudicationCanvas({ view: { ...view, room: { ...view.room, canvas } } });
  }
  return RoomTimeline({ view });
}

export const compositionSpecimens: ReadonlyArray<CompositionSpecimen> = [
  {
    name: 'ComposerBar',
    states: [
      { id: 'ready', label: 'Ready on this device', render: (scope) => ComposerBar({ composer: fixtures.composer, commands: still, focusSignal: 0, answerOnFocus: 0 }, scope) },
      { id: 'finding', label: 'Finding computers', render: (scope) => ComposerBar({ composer: fixtures.composerFinding, commands: still, focusSignal: 0, answerOnFocus: 0 }, scope) },
      { id: 'queued', label: 'Send waits for a computer', render: (scope) => ComposerBar({ composer: fixtures.composerQueued, commands: still, focusSignal: 0, answerOnFocus: 0 }, scope) },
      { id: 'download', label: 'Downloading', render: (scope) => ComposerBar({ composer: fixtures.composerDownloading, commands: still, focusSignal: 0, answerOnFocus: 0 }, scope) },
      { id: 'running', label: 'Generating', render: (scope) => ComposerBar({ composer: fixtures.composerRunning, commands: still, focusSignal: 0, answerOnFocus: 0 }, scope) },
      { id: 'near-limit', label: 'Near the context limit', render: (scope) => ComposerBar({ composer: fixtures.composerNearLimit, commands: still, focusSignal: 0, answerOnFocus: 0 }, scope) },
    ],
  },
  {
    name: 'AnswerOnSheet',
    states: [
      { id: 'device', label: 'This device', render: (scope) => liveSheet(scope, { setup: (port) => port.openSheet() }) },
      { id: 'contributors', label: 'Contributors', render: (scope) => liveSheet(scope, { setup: (port) => { port.openSheet(); port.pickComputer('network'); } }) },
      { id: 'searching', label: 'Finding computers', render: (scope) => liveSheet(scope, { options: { searching: true }, setup: (port) => { port.openSheet(); port.pickComputer('network'); } }) },
    ],
  },
  {
    name: 'PrivacyDialog',
    states: [
      { id: 'device', label: 'Only your devices', render: (scope) => livePrivacy(scope, { setup: (port) => port.openPrivacy() }) },
      { id: 'fixed', label: 'Fixed requirements', render: (scope) => PrivacyDialog({ presentation: 'inline', privacy: fixtures.privacyFixed, commands: still }, scope) },
    ],
  },
  {
    name: 'DownloadDialog',
    states: [
      { id: 'checking', label: 'Checking size', render: (scope) => DownloadDialog({ presentation: 'inline', download: fixtures.downloadChecking, commands: still }, scope) },
      { id: 'ready', label: 'Size shown', render: (scope) => DownloadDialog({ presentation: 'inline', download: fixtures.downloadReady, commands: still }, scope) },
      { id: 'failed', label: 'Check failed', render: (scope) => DownloadDialog({ presentation: 'inline', download: fixtures.downloadFailed, commands: still }, scope) },
      { id: 'share', label: 'Start sharing', render: (scope) => DownloadDialog({ presentation: 'inline', download: fixtures.downloadShare, commands: still }, scope) },
    ],
  },
  { name: 'RenameDialog', states: [{ id: 'open', label: 'Open', render: (scope) => RenameDialog({ presentation: 'inline', rename: fixtures.rename, commands: still }, scope) }] },
  { name: 'RemotePermissionDialog', states: [{ id: 'open', label: 'Asking', render: (scope) => RemotePermissionDialog({ presentation: 'inline', permission: fixtures.remotePermission, commands: still }, scope) }] },
  {
    name: 'ThreadsPanel',
    states: [
      { id: 'threads', label: 'Threads', render: (scope) => liveConversation(scope, { options: { threads: 4 }, setup: selectSeeded }, (port) => ThreadsPanel({ port, onDone: () => undefined }, scope)) },
      { id: 'empty', label: 'No threads yet', render: (scope) => liveConversation(scope, {}, (port) => ThreadsPanel({ port, onDone: () => undefined }, scope)) },
    ],
  },
  {
    name: 'ChatWorkspace',
    states: [
      { id: 'new', label: 'New conversation', render: (scope) => liveConversation(scope, {}, (port) => ChatWorkspace({ port }, scope)) },
      { id: 'answered', label: 'Answered', render: (scope) => liveConversation(scope, { options: { threads: 2 }, setup: selectSeeded }, (port) => ChatWorkspace({ port }, scope)) },
      { id: 'searching', label: 'Finding computers', render: (scope) => liveConversation(scope, { options: { searching: true } }, (port) => ChatWorkspace({ port }, scope)) },
    ],
  },
  {
    name: 'ActivityList',
    states: [
      { id: 'rows', label: 'Recent activity', render: () => ActivityList({ rows: fixtures.activity, empty: 'No service-credit activity yet.' }) },
      { id: 'empty', label: 'Empty', render: () => ActivityList({ rows: [], empty: 'No service-credit activity yet.' }) },
    ],
  },
  {
    name: 'FleetAccount',
    states: [
      { id: 'signed-in', label: 'Signed in', render: (scope) => liveComputers(scope, (services) => FleetAccount({ view: fixtures.fleetSignedIn as FleetAccountView, services }, scope)) },
      { id: 'signed-out', label: 'Signed out', render: (scope) => liveComputers(scope, (services) => FleetAccount({ view: fixtures.fleetSignedOut as FleetAccountView, services }, scope)) },
    ],
  },
  { name: 'YourComputers', states: [{ id: 'none', label: 'Nothing paired', render: (scope) => liveComputers(scope, (services) => YourComputers({ view: { ...services.getView(), ...fixtures.yourComputers }, services }, scope)) }] },
  {
    name: 'PublicNetwork',
    states: [
      { id: 'empty', label: 'No computers yet', render: (scope) => liveComputers(scope, (services) => PublicNetwork({ view: services.getView(), services, onClearFilter: () => undefined, onError: () => undefined }, scope)) },
      { id: 'peers', label: 'Computers ready', render: (scope) => liveComputers(scope, (services) => PublicNetwork({ view: { ...services.getView(), ...fixtures.networkPeers }, services, onClearFilter: () => undefined, onError: () => undefined }, scope)) },
    ],
  },
  { name: 'ThisComputer', states: [{ id: 'idle', label: 'Not sharing', render: (scope) => liveComputers(scope, (services) => ThisComputer({ view: services.getView(), services, onStartSharing: () => undefined }, scope)) }] },
  { name: 'PairingLinkDialog', states: [{ id: 'request', label: 'Connect', render: (scope) => livePairingLink(scope) }] },
  { name: 'ComputersPanel', states: [{ id: 'live', label: 'This page', render: (scope) => liveComputers(scope, (services) => ComputersPanel({ services, filter: null, onClearFilter: () => undefined }, scope)) }] },
  {
    name: 'ConversationDetailsPanel',
    states: [
      { id: 'last', label: 'Last answer', render: (scope) => liveDetails(scope) },
      { id: 'inspected', label: 'An inspected answer', render: (scope) => liveDetails(scope, true) },
    ],
  },
  { name: 'SettingsPanel', states: [{ id: 'default', label: 'This page', render: (scope) => liveSettings(scope) }] },
  {
    name: 'ImprovePage',
    states: [
      { id: 'history', label: 'Past attempts and a tested tool', render: (scope) => liveImprove(scope) },
      { id: 'empty', label: 'Nothing yet', render: (scope) => liveImprove(scope, { empty: true }) },
      { id: 'selected', label: 'A failed revision selected', render: (scope) => liveImprove(scope, { select: 'attempt-2' }) },
    ],
  },
  { name: 'ExperimentsPage', states: [{ id: 'setup', label: 'Study set-up', render: (scope) => liveExperiments(scope) }] },
  {
    name: 'ExamplesPage',
    states: [
      { id: 'ready', label: 'Ready', render: (scope) => ExamplesPage({ services: examplesSpecimenServices('ready') }, scope) },
      { id: 'answered', label: 'Embedding verified', render: (scope) => ExamplesPage({ services: examplesSpecimenServices('answered') }, scope) },
      { id: 'no-provider', label: 'No contributor ready', render: (scope) => ExamplesPage({ services: examplesSpecimenServices('no-provider') }, scope) },
      { id: 'documents', label: 'Document search results', render: (scope) => ExamplesPage({ services: examplesSpecimenServices('documents') }, scope) },
    ],
  },
  {
    name: 'RecordsPage',
    states: [
      { id: 'empty', label: 'No records yet', render: (scope) => liveRecords(scope) },
      { id: 'records', label: 'A saved answer', render: (scope) => liveRecords(scope, true) },
    ],
  },
  { name: 'RoomPage', states: [{ id: 'empty', label: 'No question yet', render: (scope) => liveRoom(scope) }] },
  { name: 'ResearchWorkspace', states: [{ id: 'empty', label: 'No signed evidence yet', render: (scope) => liveRoomPart(scope, 'workspace') }] },
  { name: 'RoomEvidence', states: [{ id: 'empty', label: 'No question yet', render: (scope) => liveRoomPart(scope, 'evidence') }] },
  { name: 'RoomProposals', states: [{ id: 'empty', label: 'No proposals yet', render: (scope) => liveRoomPart(scope, 'proposals') }] },
  { name: 'AdjudicationCanvas', states: [{ id: 'empty', label: 'A disputed question', render: (scope) => liveRoomPart(scope, 'canvas') }] },
  { name: 'RoomTimeline', states: [{ id: 'empty', label: 'Room created', render: (scope) => liveRoomPart(scope, 'timeline') }] },
  {
    name: 'AskPage',
    states: [
      { id: 'ready', label: 'Ready', render: (scope) => AskPage({ services: askSpecimenServices('ready') }, scope) },
      { id: 'answered', label: 'Answer verified', render: (scope) => AskPage({ services: askSpecimenServices('answered') }, scope) },
      { id: 'no-provider', label: 'No contributor ready', render: (scope) => AskPage({ services: askSpecimenServices('no-provider') }, scope) },
    ],
  },
  {
    name: 'ComputePage',
    states: [
      { id: 'idle', label: 'Not sharing', render: (scope) => ComputePage({ services: computeSpecimenServices('idle') }, scope) },
      { id: 'sharing', label: 'Sharing', render: (scope) => ComputePage({ services: computeSpecimenServices('sharing') }, scope) },
      { id: 'failed', label: 'Could not start', render: (scope) => ComputePage({ services: computeSpecimenServices('failed') }, scope) },
    ],
  },
  {
    name: 'AdapterChoices',
    states: [
      {
        id: 'ready',
        label: 'Adapter options',
        render: () => AdapterChoices({
          value: 'base',
          onChange: () => undefined,
          options: [{ value: 'base', title: 'No adapter' }, { value: 'grounded-writer', title: 'Grounded Writer', status: 'Ready' }],
        }),
      },
    ],
  },
  { name: 'CarryForwardDialog', states: [{ id: 'open', label: 'Choosing messages', render: (scope) => CarryForwardDialog({ presentation: 'inline', carry: fixtures.carryForward, commands: still }, scope) }] },
];
