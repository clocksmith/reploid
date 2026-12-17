// Fixed records for the design page's still specimens: parts shown in one state each, worded as the host's
// decisions word them. Live specimens run on the controller instead (designSpecimens.tsx).
import type { ComposerView, DownloadView, PrivacyView } from '../../../apps/poolday-ui/src/features/chat/domain/conversation';
import type { ComputersView, CreditActivity, PairingTarget } from '../../../apps/poolday-ui/src/features/computers/domain/services';

export const composer: ComposerView = {
  draft: '',
  answerOnLabel: 'Answer on',
  readyModelCount: 1,
  files: [],
  attachmentsPending: false,
  attachmentHelp: false,
  attachmentHelpText: 'TXT, Markdown, JSON, JS, TS, HTML and CSS. Up to 8, 64 KB each, 128 KB total.',
  placeholder: 'Message…',
  send: { visible: true, disabled: false, mode: 'dispatch' },
  route: { destination: 'device', computer: 'This computer', restricted: false, status: 'ready', send: 'dispatch' },
  stop: { visible: false },
  chip: { visible: true, caption: false, findingFirst: false, source: 'This computer', name: 'Qwen 3.5 2B', availability: 'ready', label: 'Answer on This computer · Qwen 3.5 2B, Ready', activity: 'ready', executionSource: 'local', selectionId: 'qwen-2b' },
  privacy: { label: 'Who can read it: Only your computers', caption: 'This computer', exposure: 'device', disabled: false },
  status: { text: '' },
  acquisition: { text: '', progress: null },
  nextAction: null,
  optionalAction: null,
  nextLabels: { join: 'Join', reviewShared: '', downloadLocal: 'Download model', retry: 'Retry connection', retryPending: false },
  disclosure: 'Nothing leaves this computer.',
  routeAlternatives: [],
  executionSettingsReset: false,
  startingPrompt: {
    text: 'Pick 3 sci-fi movies.',
    texts: ['Pick 3 sci-fi movies.', 'Write a sitcom scene.', 'How do films fake rain?'],
    inert: false,
  },
  error: '',
  answerLimit: '',
  context: null,
};

export const composerFinding: ComposerView = {
  ...composer,
  readyModelCount: null,
  privacy: { label: 'Who can read it: Standard', caption: 'Shared computer', exposure: 'readers', disabled: false },
  disclosure: 'A computer on the network could read your prompt.',
  placeholder: 'Message…',
  send: { visible: true, disabled: false, mode: 'queue' },
  route: { destination: 'contributors', computer: 'Contributors', restricted: false, status: 'waiting', send: 'queue' },
  chip: { ...composer.chip, findingFirst: true, source: '', name: 'Finding computers…', availability: 'waiting', label: 'Answer on, Finding computers', activity: 'idle' },
  status: { text: 'Finding computers…' },
};

export const composerQueued: ComposerView = {
  ...composerFinding,
  draft: 'Explain ocean tides.',
  placeholder: 'Message…',
  chip: { ...composer.chip, source: 'Contributors', name: 'Gemma 27B', availability: 'waiting', label: 'Answer on Contributors · Gemma 27B, Finding computers', activity: 'idle' },
  status: { text: 'Waiting for a computer running Gemma 27B…' },
  nextAction: 'cancel-queued',
  send: { visible: true, disabled: true, mode: 'none' },
  route: { destination: 'contributors', computer: 'Contributors', restricted: false, status: 'queued', send: 'none' },
  startingPrompt: composer.startingPrompt ? { ...composer.startingPrompt, inert: true } : null,
};

export const composerDownloading: ComposerView = {
  ...composer,
  readyModelCount: null,
  chip: { ...composer.chip, name: 'Qwen 3.5 0.8B', availability: 'unavailable', label: 'Answer on This computer · Qwen 3.5 0.8B, Unavailable', activity: 'idle' },
  status: { text: '' },
  acquisition: { text: 'Downloading Qwen 3.5 0.8B · 35%', progress: { value: 224000000, max: 640000000 } },
  nextAction: 'cancel-download',
  send: { visible: true, disabled: true, mode: 'none' },
  route: { destination: 'device', computer: 'This computer', restricted: false, status: 'unavailable', send: 'none' },
};

export const composerRunning: ComposerView = {
  ...composer,
  status: { text: '' },
  send: { visible: false, disabled: true, mode: 'none' },
  stop: { visible: true },
  privacy: { ...composer.privacy, disabled: true },
  startingPrompt: null,
};

const fixed = 'This conversation’s requirements are fixed.';
export const privacyFixed: PrivacyView = {
  open: true,
  editable: false,
  error: 'This conversation has requirements these choices cannot express. It is read-only here.',
  applying: false,
  answer: 'The answering computer can read your prompt.',
  protection: 'plaintext',
  route: 'auto',
  ownDevices: false,
  protections: [
    { value: 'plaintext', title: 'Standard', status: fixed, disabled: true },
    { value: 'secret-sharing', title: 'Secret sharing', status: 'Each peer gets one share. Two peers on the same stage can combine their shares to read intermediate data. Your computer recombines the intermediate results. Unavailable: Secret-shared execution is unreviewed and off by default.', disabled: true },
    { value: 'homomorphic', title: 'Compute on encrypted data', status: 'Your computer keeps the key. Remote computers compute on encrypted values. Unavailable: Awaiting independent security review.', disabled: true },
    { value: 'attested', title: 'Verified hardware', status: 'Approved software can read your data inside protected hardware. You\'re trusting that hardware and software. Unavailable: No attested route is enabled in this build, so no hardware or its software is verified.', disabled: true },
  ],
  routes: [
    { value: 'local', title: 'This computer', status: fixed, disabled: true },
    { value: 'remote', title: 'One computer', status: fixed, disabled: true },
    { value: 'split', title: 'Several computers', status: 'Unavailable: Only a model that runs in stages uses several computers.', disabled: true },
    { value: 'split-local-edges', title: 'Several computers, your computers at both ends', status: 'Unavailable: This browser cannot bind both edge devices to you.', disabled: true },
    { value: 'auto', title: 'Let it choose', status: fixed, disabled: true },
  ],
  deviceOnlyOption: { value: 'device-only', title: 'Device only', status: 'Nothing leaves this computer.', disabled: true },
  ownDevicesOption: { value: 'own-devices', title: 'Only your computers', status: 'Unavailable: Pair a desktop in Computers to add it.', disabled: true },
  splitNote: '',
  preset: 'standard',
  note: '',
  notes: { standard: '', 'own-devices': '' },
};

const sharing = [
  { value: 'compute', title: 'Answer other people’s requests', status: 'With downloaded models, while this page is open.', disabled: false },
  { value: 'files', title: 'Share cached model files', status: 'Other computers can download files stored here.', disabled: false },
];

export const downloadChecking: DownloadView = {
  open: true,
  modelId: 'qwen-0-8b',
  choose: false,
  title: 'Download Qwen 3.5 0.8B',
  models: [],
  explanation: 'Store this model on this computer to answer when network capacity is unavailable. Sharing choices apply to cached models on this computer when you confirm.',
  sharing,
  sharingValues: [],
  size: 'Checking download size…',
  ready: false,
  retry: false,
  fit: '',
  confirm: 'Download model',
};
export const downloadReady: DownloadView = {
  ...downloadChecking,
  size: '≈610.35 MiB download',
  ready: true,
  fit: 'Download: ≈610.35 MiB · ≈11.64 GiB browser storage available. Working memory estimate unavailable for this model. Fit unknown. Available GPU memory is not reported. Usable context depends on the workload and available memory.',
};
export const downloadFailed: DownloadView = { ...downloadChecking, size: 'Could not check the model download', retry: true };
export const downloadShare: DownloadView = {
  ...downloadReady,
  title: 'Gemma 27B',
  explanation: 'Download a model to answer public requests while this page is open. Pause anytime.',
  sharingValues: ['compute'],
  confirm: 'Download & share',
  fit: '',
};

export const composerNearLimit: ComposerView = {
  ...composer,
  draft: 'Summarize everything above in one table.',
  context: { text: '≈ 7,240 of 8,192 tokens', detail: "Near Inkling 2 Mini's limit: the answer may be cut short. 256 tokens are reserved for the answer and shrink to the room left. Estimated from this conversation's last measured answer; the computer that answers makes the final check.",
    state: 'near', basis: 'estimate', replyTokens: 984, percent: 88, pending: false, carryForward: true },
};

export const carryForward = { open: true as const, canApply: true,
  draft: 'Context carried from “Ocean tides”:\n\nAnswer: Mostly the Moon’s gravity, with a smaller pull from the Sun.', items: [
  { id: 'm1', role: 'Me', text: 'What drives ocean tides?', checked: false },
  { id: 'm2', role: 'Answer', text: 'Mostly the Moon\u2019s gravity, with a smaller pull from the Sun…', checked: true },
] };

export const rename = { open: true, id: 'thread-1', value: 'Ocean tides' };

export const remotePermission = {
  key: 'attempt-1:approval-1',
  title: 'Send to another computer?',
  what: "To answer, this conversation is sent to contributors' computers on this network: your message, earlier messages in the thread, and the context prompt when it is on.",
  recipient: 'peer-b7f3c2',
};

export const pairingTarget: PairingTarget = { hostParticipantId: 'desktop-1', code: '482913', hostLabel: 'Studio desktop' };

export const activity: ReadonlyArray<CreditActivity> = [
  { key: 'a1', text: 'Answered 3 requests · +42 credits', at: '2026-11-25T14:02:00.000Z' },
  { key: 'a2', text: 'Asked Gemma 27B · −12 credits', at: '2026-11-25T13:40:00.000Z' },
];

export const fleetSignedIn = {
  available: true,
  busy: false,
  signedIn: true,
  hasAccount: true,
  keyId: 'key:a1b2c3d4e5f60718293a4b5c',
  keyFingerprint: 'A1B2-C3D4',
  status: '',
  balance: [['Available credits', '1,484'], ['Held', '12']] as ReadonlyArray<readonly [string, string]>,
  inviteRequired: false,
  balanceDetails: [['Balance', '1,240'], ['Starter credit', '256']] as ReadonlyArray<readonly [string, string]>,
  computers: [{ id: 'studio', name: 'Studio desktop', status: 'Online · Gemma 27B · 5C0E-CD2F', online: true, hasGrant: true, removable: true }],
  earning: { available: true, enabled: true, status: 'Earning when this browser answers' },
  activityKey: 'fleet-1',
  error: '',
  pairing: null,
};
export const fleetSignedOut = { ...fleetSignedIn, hasAccount: false, status: 'Account key A1B2-C3D4', balance: [], balanceDetails: [], computers: [] };

export const networkPeers: Partial<ComputersView> = {
  readiness: '2 computers ready',
  peers: [
    { id: 'peer-b', name: 'Contributor B', status: 'Ready · Gemma 27B', tone: 'ready', phase: 'ready', state: 'ready', model: 'Gemma 27B', hardware: 'Apple · M3 Max', detail: '', progress: null, quiet: false, blocked: false, reachable: true, eligibility: 'eligible', selection: [['Reachable', 'Yes'], ['Ready for Gemma 27B', 'Yes']], offers: 'Compute · Ready / Model files · Sharing', identity: '', members: [{ id: 'peer-b', identity: '' }], localName: '', blockNote: '', connection: [['Connection', 'Direct']], usage: [['Answers', '12']], ids: [['Computer', 'peer-b']] },
    { id: 'peer-c', name: 'Contributor C', status: 'Preparing · Gemma 27B', tone: 'pending', phase: 'loading', state: 'loading', model: 'Gemma 27B', hardware: null, detail: 'Loading weights', progress: { value: 40, max: 100 }, quiet: false, blocked: false, reachable: true, eligibility: 'loading', selection: [['Reachable', 'Yes'], ['Ready for Gemma 27B', 'No'], ['Why not used', 'Still loading the model']], offers: 'Compute · Preparing', identity: '', members: [{ id: 'peer-c', identity: '' }], localName: '', blockNote: '', connection: [], usage: [], ids: [['Computer', 'peer-c']] },
  ],
  empty: '',
};

export const yourComputers: Partial<ComputersView> = {
  ownerPairing: { status: 'Not paired', paired: false, busy: false, error: '' },
  privateComputers: { available: true, connected: false, hasRequester: false, status: 'Not connected', error: '', activityKey: '', computers: [] },
  circleInvites: true,
};
