import { createDopplerOperationProvider, type DopplerProvider } from '@reploid/engine-doppler';
import { readDopplerSessionIdentity } from '@reploid/engine-doppler/session';
import type { RouteAttemptBinding } from '../../packages/reploid/src/execution/index.js';
import type { SigningIdentity } from '../../packages/reploid/src/artifacts/index.js';
import { createReploid, type AgentStatus, type GenerationResult, type AgentCheckpoint } from '../../packages/reploid/src/agent/index.js';
import { createMemoryStore, createVfs } from '../../packages/reploid/src/adapters/browser.js';
import { resolveConfig } from '../../packages/reploid/src/config/index.js';
import { createPackProviderFactory, type PackPeerJobResult } from '../../packages/reploid/src/mesh/jobs/index.js';
import { createCustodyContracts } from '../../packages/reploid/src/artifacts/custody/runtime.js';
import { identifyComputer, captureGpuSignature, compareGpuSignatures,
  type GpuSignatureResult } from '../../packages/reploid/src/mesh/index.js';
export async function computerIdentityContract(device: GPUDevice, previous: GpuSignatureResult,
  verifyPeer: (id: string, signal?: AbortSignal) => Promise<string | null>) {
  const computer = await identifyComputer('connection', { verifyPeer, ownerLabel: 'Workstation' });
  const captured = await captureGpuSignature(device, { consent: true });
  const comparison = compareGpuSignatures(previous, captured);
  // @ts-expect-error a reported name is not a channel-bound verifier
  void identifyComputer('connection', { ownerLabel: 'Workstation' });
  return { computer, captured, comparison };
}
const status: AgentStatus = 'PARKED';
// @ts-expect-error arbitrary lifecycle states are not accepted
const invalid: AgentStatus = 'whatever';
const response: GenerationResult = { content: 'answer', requestedModel: 'a', model: 'a' };
// @ts-expect-error responses require content
const empty: GenerationResult = {};
const vfs = createVfs({ store: createMemoryStore(), ownsStore: true });
void vfs.close();
const agent = createReploid({ config: resolveConfig(), ports: { instanceId: 'typed', authorize: () => true,
  providers: { local: { generate: async () => response } } } });
const checkpoint: Promise<AgentCheckpoint> = agent.checkpoint();
void [status, invalid, empty, checkpoint, createDopplerOperationProvider, readDopplerSessionIdentity, createPackProviderFactory, createCustodyContracts];
export function acceptedJob(result: PackPeerJobResult): string { return result.job.messageHash; }

import type { AuthorizationRequest, ExecutionEvent, ToolOutcome } from '../../packages/reploid/src/agent/index.js';
import type { AgentRuntime } from '../../packages/reploid/src/agent/runtime.js';
const native: GenerationResult = { content: '', toolCalls: [{ name: 'ReadFile', args: { path: '/x' } }] };
// @ts-expect-error callbacks cannot invent an authority escalation action
const escalation: AuthorizationRequest = { action: 'permissions.escalate' };
// @ts-expect-error lifecycle events have an explicit vocabulary
const invalidEvent: ExecutionEvent = { sequence: 1, type: 'self.approved' };
// @ts-expect-error completed outcomes must carry their value
const invalidOutcome: ToolOutcome = { status: 'completed' };
export function checkpointGoal(runtime: AgentRuntime): string { return runtime.checkpoint().goal; }
export async function savedCycle() { return (await agent.checkpoint()).state.cycle; }
void [native, escalation, invalidEvent, invalidOutcome];
// @ts-expect-error reusable job factories require explicit host contracts
createPackProviderFactory({});
// @ts-expect-error custody cannot exist without signature and artifact-validation ports
createCustodyContracts({ hashEvidence: async () => 'sha256:fixture' });

import { createBeliefPlanner, createDiagnosticInvestigation, type DiagnosticPolicy } from '../../packages/reploid/src/agent/diagnostic-strategy.js';
const diagnosticPolicy: DiagnosticPolicy = { schema: 'reploid.diagnostic-policy/v1', objective: 'decision-value',
  costBudget: 1, maxActions: 2, informationWeight: 0, minimumScore: 0 };
// @ts-expect-error calibrated status is not granted by choosing a policy
const invalidDiagnosticPolicy: DiagnosticPolicy = { ...diagnosticPolicy, objective: 'calibrated' };
// @ts-expect-error observations require evidence identity
const invalidDiagnosticObservation: import('../../packages/reploid/src/agent/diagnostic-strategy.js').DiagnosticObservation = { outcomeId: 'ok' };
void [createBeliefPlanner, createDiagnosticInvestigation, invalidDiagnosticPolicy, invalidDiagnosticObservation];

import { createPartitionDataChannel, type PartitionChannelLimits } from '../../packages/reploid/src/transport/index.js';
export function partitionTransportContract(channel: RTCDataChannel, limits: PartitionChannelLimits) {
  const endpoint = createPartitionDataChannel({ channel, limits, localParticipantId: 'a', remoteParticipantId: 'b',
    authorize: async ({ action }) => action === 'send', serve: async () => ({ tokenId: 1 }) });
  const result: Promise<Record<string, unknown>> = endpoint.request({ threadId: 'one' }, new Uint8Array([1]));
  // @ts-expect-error binary activation data must not be encoded as an untyped array
  endpoint.request({}, [1, 2, 3]);
  return result;
}

import { createResidentPartition, createPartitionPeer, createPartitionChat,
  type DopplerPartitionSessionFactory, type PartitionRuntime, type PartitionPlan,
  type PartitionLimits, type PartitionGrantAuthority } from '../../packages/reploid/src/mesh/index.js';
import type { ChatModel } from '../../packages/reploid/src/chat/index.js';
export function composePartitionChat(factory: DopplerPartitionSessionFactory, runtime: PartitionRuntime,
  model: ChatModel & { generation: import('dopplerx/generation-contract').ResolvedGenerationOptions }, plan: PartitionPlan, planId: string, limits: PartitionLimits,
  authority: PartitionGrantAuthority, channel: RTCDataChannel, channelLimits: PartitionChannelLimits) {
  const local = createResidentPartition({ runtime: factory, model, plan, planId, limits,
    index: 0, participantId: authority.participantId });
  const remote = createPartitionPeer({ runtime, modelIdentity: model.identity, plan, planId,
    authority, channel, localParticipantId: local.id, remoteParticipantId: 'peer:b',
    limits: channelLimits, receiverLimits: { maxAttempts: 32, maxSteps: 256 } });
  // @ts-expect-error contribution requires explicit approval
  void local.prepare({});
  return createPartitionChat({ runtime, model, plan, planId, limits, authority, local, remote, grantTtlMs: 60000 });
}

// Installed Doppler declarations own computation; Reploid adds coordination only.
import type { ResidentPartitionSession, ResidentPartitionDescriptor, ResidentPartitionFactory } from 'dopplerx/partitions';
import type { ResidentPartitionSession as ProjectedResidentPartitionSession } from '../../packages/reploid/src/contracts/doppler-partitions.js';
import type { DopplerResidentPartitionSession } from '../../packages/reploid/src/mesh/partitions/resident-partition.js';

type InstalledExpertLoadingStats = ReturnType<NonNullable<ResidentPartitionSession['getExpertLoadingStats']>>;
type ProjectedExpertLoadingStats = ReturnType<NonNullable<ProjectedResidentPartitionSession['getExpertLoadingStats']>>;

export function expertLoadingStatsContract(
  installed: InstalledExpertLoadingStats,
  projected: ProjectedExpertLoadingStats,
): [ProjectedExpertLoadingStats, InstalledExpertLoadingStats] {
  // @ts-expect-error projected readback counters must preserve the public numeric type
  const calls: string = projected.routedReadback.phases.prefill.calls;
  void calls;
  return [installed, projected];
}

export function publicResidentContract(session: ResidentPartitionSession, factory: ResidentPartitionFactory) {
  const adapted: DopplerResidentPartitionSession = session;
  const opening: DopplerPartitionSessionFactory = factory;
  const descriptor: ResidentPartitionDescriptor = adapted.getDescriptor();
  const digest: string = descriptor.generationDigest;
  // @ts-expect-error readiness requires runtime admission
  const ready: true = descriptor.ready;
  return { opening, digest, ready, recovery: adapted.getRecoveryCapabilities() };
}

import type { SwarmDataChannelLabel, SwarmTransport } from '../../packages/reploid/src/transport/index.js';
const auxiliaryLabels: SwarmDataChannelLabel[] = ['reploid-custody', 'reploid-partitions',
  'reploid-partitions-input', 'reploid-partitions-control', 'reploid-jobs', 'reploid-partitions-ordered'];
export function introducedJobChannel(transport: SwarmTransport, peerId: string): RTCDataChannel {
  // @ts-expect-error unknown work cannot acquire an auxiliary channel
  transport.onDataChannel('arbitrary-work', () => {});
  return transport.openDataChannel(peerId, auxiliaryLabels[4]);
}

// The public request type describes only runtime policy's per-request tuning paths.
resolveConfig({ request: { agent: { maxCycles: 2, maxBatchTools: 1, timeoutMs: 1000, maxContextChars: 4096 } } });
// @ts-expect-error model selection belongs to host configuration, even for empty metadata
resolveConfig({ request: { models: { contract: {} } } });
// @ts-expect-error retry policy is not a per-request grant
resolveConfig({ request: { agent: { retryDelayMs: 1 } } });

resolveConfig({ request: { agent: {} } });

export type PublishedSigningIdentity = SigningIdentity;
export type PublishedRouteAttempt = RouteAttemptBinding;

/** The engine package's provider is a library provider, with no cast. */
export const engineProvider = (provider: DopplerProvider): import('@reploid/core').GenerationProvider => provider;
