// Composes each shipped screen for the design page: the conversation screens run on the host's conversation
// controller over an in-memory session, and the Computers, Settings and details panels on their own
// infrastructure adapters over the same session, so every specimen is the shipped screen, not a copy.
import { useState, useSyncExternalStore, type ReactNode } from '@reploid/poolday-dom';
import type { ConversationCommands, ConversationPort, ConversationSnapshot } from '../../../apps/poolday-react/src/features/chat/domain/conversation';
import { createConversation } from '../../../apps/poolday-react/src/features/chat/infrastructure/conversation';
import { AnswerOnSheet } from '../../../apps/poolday-react/src/features/chat/presentation/AnswerOnSheet';
import { AdapterChoices } from '../../../apps/poolday-react/src/features/chat/presentation/AdapterChoices';
import { CarryForwardDialog, DownloadDialog, PrivacyDialog, RemotePermissionDialog, RenameDialog } from '../../../apps/poolday-react/src/features/chat/presentation/ChatDialogs';
import { ChatWorkspace } from '../../../apps/poolday-react/src/features/chat/presentation/ChatWorkspace';
import { ComposerBar } from '../../../apps/poolday-react/src/features/chat/presentation/ComposerBar';
import { ConversationProvider } from '../../../apps/poolday-react/src/features/chat/presentation/ConversationProvider';
import { useConversation } from '../../../apps/poolday-react/src/features/chat/presentation/conversationContext';
import { ThreadsPanel } from '../../../apps/poolday-react/src/features/chat/presentation/ThreadsPanel';
import type { ComputersServices, FleetAccountView } from '../../../apps/poolday-react/src/features/computers/domain/services';
import { createComputersServices } from '../../../apps/poolday-react/src/features/computers/infrastructure/hostComputers';
import { ComputersPanel } from '../../../apps/poolday-react/src/features/computers/presentation/ComputersPanel';
import { ActivityList, FleetAccount } from '../../../apps/poolday-react/src/features/computers/presentation/FleetAccount';
import { PairingLinkDialog } from '../../../apps/poolday-react/src/features/computers/presentation/PairingLinkDialog';
import { PublicNetwork } from '../../../apps/poolday-react/src/features/computers/presentation/PublicNetwork';
import { ThisComputer } from '../../../apps/poolday-react/src/features/computers/presentation/ThisComputer';
import { YourComputers } from '../../../apps/poolday-react/src/features/computers/presentation/YourComputers';
import type { CompositionSpecimen } from '../../../apps/poolday-react/src/features/design/presentation/DesignPage';
import { createDetailsServices } from '../../../apps/poolday-react/src/features/details/infrastructure/hostDetails';
import { ConversationDetailsPanel } from '../../../apps/poolday-react/src/features/details/presentation/ConversationDetailsPanel';
import { createSettingsServices } from '../../../apps/poolday-react/src/features/settings/infrastructure/hostSettings';
import { SettingsPanel } from '../../../apps/poolday-react/src/features/settings/presentation/SettingsPanel';
import { createAppearanceStore } from '../../../apps/poolday-react/src/features/shell/infrastructure/appearance';
import { askSpecimenServices } from './askSpecimens';
import { AskPage } from '../../../apps/poolday-react/src/features/ask/presentation/AskPage';
import { computeSpecimenServices } from './computeSpecimens';
import { ComputePage } from '../../../apps/poolday-react/src/features/compute/presentation/ComputePage';
import { createDemoChat, type DemoChat } from './demoChat';
import * as fixtures from './designFixtures';
import { createExperimentsHost, createImproveHost } from './pageFixtures';
import { createExperimentsServices } from '../../../apps/poolday-react/src/features/experiments/infrastructure/hostExperiments';
import { ExperimentsPage } from '../../../apps/poolday-react/src/features/experiments/presentation/ExperimentsPage';
import { examplesSpecimenServices } from './examplesSpecimens';
import { ExamplesPage } from '../../../apps/poolday-react/src/features/examples/presentation/ExamplesPage';
import { createImproveServices } from '../../../apps/poolday-react/src/features/improve/infrastructure/hostImprove';
import { ImprovePage } from '../../../apps/poolday-react/src/features/improve/presentation/ImprovePage';
import { createRecordsServices } from '../../../apps/poolday-react/src/features/records/infrastructure/hostRecords';
import { RecordsPage } from '../../../apps/poolday-react/src/features/records/presentation/RecordsPage';
import { createRoomServices } from '../../../apps/poolday-react/src/features/rooms/infrastructure/hostRooms';
import { RoomPage } from '../../../apps/poolday-react/src/features/rooms/presentation/RoomPage';
import { ResearchWorkspace } from '../../../apps/poolday-react/src/features/rooms/presentation/ResearchWorkspace';
import { AdjudicationCanvas, RoomEvidence, RoomProposals, RoomTimeline } from '../../../apps/poolday-react/src/features/rooms/presentation/RoomEvidence';
import { memoryStorage, RECORDS_ROOM, recordsSeed, ROOM_ROOM } from './recordFixtures';

type Setup = (port: ConversationPort, demo: DemoChat) => void;

/** A live conversation over a fresh in-memory session; `setup` stages the state the specimen shows. */
function Live({ options, setup, children }: { readonly options?: Parameters<typeof createDemoChat>[0]; readonly setup?: Setup; readonly children: ReactNode }) {
  const [create] = useState(() => () => {
    const demo = createDemoChat({ answerDelayMs: 900, ...options });
    const port = createConversation({ host: { chat: demo.chat } });
    setup?.(port, demo);
    return port;
  });
  return <ConversationProvider create={create}>{children}</ConversationProvider>;
}

/** Renders a part of the live snapshot with the controller's commands. */
function Part({ render }: { readonly render: (snapshot: ConversationSnapshot, commands: ConversationCommands) => ReactNode }) {
  const [snapshot, port] = useConversation();
  return <>{render(snapshot, port)}</>;
}

/** Commands that change nothing, for parts shown from a fixed record. */
const still = new Proxy({}, { get: () => () => undefined }) as ConversationCommands;

const selectSeeded: Setup = (port) => port.selectThread('seed-0');

function LiveComputers({ render }: { readonly render: (services: ComputersServices) => ReactNode }) {
  const [services] = useState(() => createComputersServices({ host: { chat: createDemoChat().chat }, earning: Promise.resolve(null) }));
  return <>{render(services)}</>;
}

function LiveDetails({ inspect = false }: { readonly inspect?: boolean }) {
  const [demo] = useState(() => {
    const chat = createDemoChat({ threads: 2 });
    chat.chat.select('seed-0');
    return chat;
  });
  const [services] = useState(() => createDetailsServices({ host: { chat: demo.chat } }));
  return <ConversationDetailsPanel services={services} attemptId={inspect ? 'seed-0-attempt' : null} />;
}

function LiveSettings() {
  const [services] = useState(() => createSettingsServices({ host: { chat: createDemoChat().chat } }));
  const [appearance] = useState(() => createAppearanceStore(null));
  return <SettingsPanel services={services} appearance={appearance} />;
}

/** A pairing link opened on this device, as the Computers adapter reads it from the address. */
function LivePairingLink() {
  const [services] = useState(() => {
    const base = createComputersServices({ host: { chat: createDemoChat().chat }, earning: Promise.resolve(null) });
    return { ...base, owner: { ...base.owner, linkTarget: () => fixtures.pairingTarget, forgetLink: () => undefined } };
  });
  return <PairingLinkDialog services={services} presentation="inline" />;
}

/** The Changes page over an in-memory work session; `select` opens one attempt as a selection would. */
function LiveImprove({ empty = false, select }: { readonly empty?: boolean; readonly select?: string }) {
  const [services] = useState(() => {
    const opened = createImproveServices({ host: createImproveHost({ empty }) });
    if (select) opened.select(select);
    return opened;
  });
  return <ImprovePage services={services} />;
}

function LiveExperiments() {
  const [services] = useState(() => createExperimentsServices({ host: createExperimentsHost() }));
  return <ExperimentsPage services={services} />;
}

export const compositionSpecimens: ReadonlyArray<CompositionSpecimen> = [
  {
    name: 'ComposerBar',
    states: [
      { id: 'ready', label: 'Ready on this device', render: () => <ComposerBar composer={fixtures.composer} commands={still} focusSignal={0} answerOnFocus={0} /> },
      { id: 'finding', label: 'Finding computers', render: () => <ComposerBar composer={fixtures.composerFinding} commands={still} focusSignal={0} answerOnFocus={0} /> },
      { id: 'queued', label: 'Send waits for a computer', render: () => <ComposerBar composer={fixtures.composerQueued} commands={still} focusSignal={0} answerOnFocus={0} /> },
      { id: 'download', label: 'Downloading', render: () => <ComposerBar composer={fixtures.composerDownloading} commands={still} focusSignal={0} answerOnFocus={0} /> },
      { id: 'running', label: 'Generating', render: () => <ComposerBar composer={fixtures.composerRunning} commands={still} focusSignal={0} answerOnFocus={0} /> },
      { id: 'near-limit', label: 'Near the context limit', render: () => <ComposerBar composer={fixtures.composerNearLimit} commands={still} focusSignal={0} answerOnFocus={0} /> },
    ],
  },
  {
    name: 'AnswerOnSheet',
    states: [
      {
        id: 'device',
        label: 'This device',
        render: () => (
          <Live setup={(port) => port.openSheet()}>
            <Part render={(snapshot, port) => <AnswerOnSheet presentation="inline" sheet={snapshot.sheet} commands={port} onInspectProviders={() => undefined} />} />
          </Live>
        ),
      },
      {
        id: 'contributors',
        label: 'Contributors',
        render: () => (
          <Live setup={(port) => { port.openSheet(); port.pickComputer('network'); }}>
            <Part render={(snapshot, port) => <AnswerOnSheet presentation="inline" sheet={snapshot.sheet} commands={port} onInspectProviders={() => undefined} />} />
          </Live>
        ),
      },
      {
        id: 'searching',
        label: 'Finding computers',
        render: () => (
          <Live options={{ searching: true }} setup={(port) => { port.openSheet(); port.pickComputer('network'); }}>
            <Part render={(snapshot, port) => <AnswerOnSheet presentation="inline" sheet={snapshot.sheet} commands={port} onInspectProviders={() => undefined} />} />
          </Live>
        ),
      },
    ],
  },
  {
    name: 'PrivacyDialog',
    states: [
      {
        id: 'device',
        label: 'Only your devices',
        render: () => (
          <Live setup={(port) => port.openPrivacy()}>
            <Part render={(snapshot, port) => <PrivacyDialog presentation="inline" privacy={snapshot.privacy} commands={port} />} />
          </Live>
        ),
      },
      { id: 'fixed', label: 'Fixed requirements', render: () => <PrivacyDialog presentation="inline" privacy={fixtures.privacyFixed} commands={still} /> },
    ],
  },
  {
    name: 'DownloadDialog',
    states: [
      { id: 'checking', label: 'Checking size', render: () => <DownloadDialog presentation="inline" download={fixtures.downloadChecking} commands={still} /> },
      { id: 'ready', label: 'Size shown', render: () => <DownloadDialog presentation="inline" download={fixtures.downloadReady} commands={still} /> },
      { id: 'failed', label: 'Check failed', render: () => <DownloadDialog presentation="inline" download={fixtures.downloadFailed} commands={still} /> },
      { id: 'share', label: 'Start sharing', render: () => <DownloadDialog presentation="inline" download={fixtures.downloadShare} commands={still} /> },
    ],
  },
  { name: 'RenameDialog', states: [{ id: 'open', label: 'Open', render: () => <RenameDialog presentation="inline" rename={fixtures.rename} commands={still} /> }] },
  { name: 'RemotePermissionDialog', states: [{ id: 'open', label: 'Asking', render: () => <RemotePermissionDialog presentation="inline" permission={fixtures.remotePermission} commands={still} /> }] },
  {
    name: 'ThreadsPanel',
    states: [
      { id: 'threads', label: 'Threads', render: () => <Live options={{ threads: 4 }} setup={selectSeeded}><ThreadsPanel onDone={() => undefined} /></Live> },
      { id: 'empty', label: 'No threads yet', render: () => <Live><ThreadsPanel onDone={() => undefined} /></Live> },
    ],
  },
  {
    name: 'ChatWorkspace',
    states: [
      { id: 'new', label: 'New conversation', render: () => <Live><ChatWorkspace /></Live> },
      { id: 'answered', label: 'Answered', render: () => <Live options={{ threads: 2 }} setup={selectSeeded}><ChatWorkspace /></Live> },
      { id: 'searching', label: 'Finding computers', render: () => <Live options={{ searching: true }}><ChatWorkspace /></Live> },
    ],
  },
  {
    name: 'ActivityList',
    states: [
      { id: 'rows', label: 'Recent activity', render: () => <ActivityList rows={fixtures.activity} empty="No service-credit activity yet." /> },
      { id: 'empty', label: 'Empty', render: () => <ActivityList rows={[]} empty="No service-credit activity yet." /> },
    ],
  },
  {
    name: 'FleetAccount',
    states: [
      { id: 'signed-in', label: 'Signed in', render: () => <LiveComputers render={(services) => <FleetAccount view={fixtures.fleetSignedIn as FleetAccountView} services={services} />} /> },
      { id: 'signed-out', label: 'Signed out', render: () => <LiveComputers render={(services) => <FleetAccount view={fixtures.fleetSignedOut as FleetAccountView} services={services} />} /> },
    ],
  },
  { name: 'YourComputers', states: [{ id: 'none', label: 'Nothing paired', render: () => <LiveComputers render={(services) => <YourComputers view={{ ...services.getView(), ...fixtures.yourComputers }} services={services} />} /> }] },
  {
    name: 'PublicNetwork',
    states: [
      { id: 'empty', label: 'No computers yet', render: () => <LiveComputers render={(services) => <PublicNetwork view={services.getView()} services={services} onClearFilter={() => undefined} onError={() => undefined} />} /> },
      { id: 'peers', label: 'Computers ready', render: () => <LiveComputers render={(services) => <PublicNetwork view={{ ...services.getView(), ...fixtures.networkPeers }} services={services} onClearFilter={() => undefined} onError={() => undefined} />} /> },
    ],
  },
  { name: 'ThisComputer', states: [{ id: 'idle', label: 'Not sharing', render: () => <LiveComputers render={(services) => <ThisComputer view={services.getView()} services={services} onStartSharing={() => undefined} />} /> }] },
  { name: 'PairingLinkDialog', states: [{ id: 'request', label: 'Connect', render: () => <LivePairingLink /> }] },
  { name: 'ComputersPanel', states: [{ id: 'live', label: 'This page', render: () => <LiveComputers render={(services) => <ComputersPanel services={services} filter={null} onClearFilter={() => undefined} />} /> }] },
  {
    name: 'ConversationDetailsPanel',
    states: [
      { id: 'last', label: 'Last answer', render: () => <LiveDetails /> },
      { id: 'inspected', label: 'An inspected answer', render: () => <LiveDetails inspect /> },
    ],
  },
  { name: 'SettingsPanel', states: [{ id: 'default', label: 'This page', render: () => <LiveSettings /> }] },
  {
    name: 'ImprovePage',
    states: [
      { id: 'history', label: 'Past attempts and a tested tool', render: () => <LiveImprove /> },
      { id: 'empty', label: 'Nothing yet', render: () => <LiveImprove empty /> },
      { id: 'selected', label: 'A failed revision selected', render: () => <LiveImprove select="attempt-2" /> },
    ],
  },
  { name: 'ExperimentsPage', states: [{ id: 'setup', label: 'Study set-up', render: () => <LiveExperiments /> }] },
  {
    name: 'ExamplesPage',
    states: [
      { id: 'ready', label: 'Ready', render: () => <ExamplesPage services={examplesSpecimenServices('ready')} /> },
      { id: 'answered', label: 'Embedding verified', render: () => <ExamplesPage services={examplesSpecimenServices('answered')} /> },
      { id: 'no-provider', label: 'No contributor ready', render: () => <ExamplesPage services={examplesSpecimenServices('no-provider')} /> },
      { id: 'documents', label: 'Document search results', render: () => <ExamplesPage services={examplesSpecimenServices('documents')} /> },
    ],
  },
  {
    name: 'RecordsPage',
    states: [
      { id: 'empty', label: 'No records yet', render: () => <LiveRecords /> },
      { id: 'records', label: 'A saved answer', render: () => <LiveRecords seeded /> },
    ],
  },
  { name: 'RoomPage', states: [{ id: 'empty', label: 'No question yet', render: () => <LiveRoom /> }] },
  { name: 'ResearchWorkspace', states: [{ id: 'empty', label: 'No signed evidence yet', render: () => <LiveRoomPart part="workspace" /> }] },
  { name: 'RoomEvidence', states: [{ id: 'empty', label: 'No question yet', render: () => <LiveRoomPart part="evidence" /> }] },
  { name: 'RoomProposals', states: [{ id: 'empty', label: 'No proposals yet', render: () => <LiveRoomPart part="proposals" /> }] },
  { name: 'AdjudicationCanvas', states: [{ id: 'empty', label: 'A disputed question', render: () => <LiveRoomPart part="canvas" /> }] },
  { name: 'RoomTimeline', states: [{ id: 'empty', label: 'Room created', render: () => <LiveRoomPart part="timeline" /> }] },
  {
    name: 'AskPage',
    states: [
      { id: 'ready', label: 'Ready', render: () => <AskPage services={askSpecimenServices('ready')} /> },
      { id: 'answered', label: 'Answer verified', render: () => <AskPage services={askSpecimenServices('answered')} /> },
      { id: 'no-provider', label: 'No contributor ready', render: () => <AskPage services={askSpecimenServices('no-provider')} /> },
    ],
  },
  {
    name: 'ComputePage',
    states: [
      { id: 'idle', label: 'Not sharing', render: () => <ComputePage services={computeSpecimenServices('idle')} /> },
      { id: 'sharing', label: 'Sharing', render: () => <ComputePage services={computeSpecimenServices('sharing')} /> },
      { id: 'failed', label: 'Could not start', render: () => <ComputePage services={computeSpecimenServices('failed')} /> },
    ],
  },
  {
    name: 'AdapterChoices',
    states: [{ id: 'ready', label: 'Adapter options', render: () => <AdapterChoices
      value="base" onChange={() => undefined}
      options={[{ value: 'base', title: 'No adapter' }, { value: 'grounded-writer', title: 'Grounded Writer', status: 'Ready' }]} /> }],
  },
  { name: 'CarryForwardDialog', states: [{ id: 'open', label: 'Choosing messages', render: () => <CarryForwardDialog presentation="inline" carry={fixtures.carryForward} commands={still} /> }] },
];

function LiveRecords({ seeded = false }: { readonly seeded?: boolean }) {
  const [services] = useState(() => createRecordsServices({ storage: memoryStorage(seeded ? recordsSeed : {}), getRoomId: () => (seeded ? RECORDS_ROOM : `${RECORDS_ROOM}-empty`), poll: false }));
  return <RecordsPage services={services} />;
}

function LiveRoom() {
  const [services] = useState(() => createRoomServices({ storage: memoryStorage(), getRoomId: () => ROOM_ROOM, hydrate: false }));
  return <RoomPage services={services} />;
}

/** One part of Research Room-1 over the same staged, empty room. */
function LiveRoomPart({ part }: { readonly part: 'workspace' | 'evidence' | 'proposals' | 'canvas' | 'timeline' }) {
  const [services] = useState(() => createRoomServices({ storage: memoryStorage(), getRoomId: () => ROOM_ROOM, hydrate: false }));
  const view = useSyncExternalStore(services.subscribe, services.getSnapshot);
  if (part === 'workspace') return <ResearchWorkspace view={view} services={services} />;
  if (part === 'evidence') return <RoomEvidence view={view} services={services} />;
  if (part === 'proposals') return <RoomProposals view={view} />;
  // The empty room has no canvas; this stages one disputed question over it.
  if (part === 'canvas') {
    const canvas = {
      accepted: [{ title: 'Signal peptide annotation', detail: 'research prior evidence · sha256:4a1c...' }],
      disputed: [{ title: 'Two results disagree', detail: 'Independent execution or review required.' }],
      missing: [],
    };
    return <AdjudicationCanvas view={{ ...view, room: { ...view.room, canvas } }} />;
  }
  return <RoomTimeline view={view} />;
}
