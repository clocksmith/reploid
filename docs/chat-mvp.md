# Concurrent mesh chat MVP

The chat workspace is a conversation workspace backed by participating devices, not a
global task runner. This document records its integration requirements, not a claim
of completed integration. It does not define launch: launch is remote-solo
whole-model service, and the [route table](product-specification.md#5-contribution-and-execution)
is the one place route qualification is stated. The layer split and LoRA application
below are integration targets, not part of launch.

## Integration requirements

- Automatic open mesh discovery, a thread list, the selected conversation and compact network status; no invitation, room setup or manual peer selection is required.
- Thread-scoped messages, purpose, membership, model/adapter choice, permissions,
  approvals, cancellation and durable attempts. Answers stream into their originating thread.
- Verified model-file acquisition from authorized peers, reuse and interrupted-transfer recovery.
- Verified compatible LoRA acquisition and Doppler application to the identified base model (not part of launch).
- Whole-request peer execution without requiring the requester to load model weights.
- Separate storage and execution contributions with enforced limits.
- Shared bounded model residency, fair participant scheduling and isolated generation/adapter state.
- Operational observations retaining provenance, costs and duplicate identities for later Bayesian scheduling.
- Monochrome neumorphism, no main-workspace presets, tool import/export furniture or empty improvement sections.

The implemented bounded two-device layer split is a separate route that is not
qualified; it joins launch only after it qualifies under the route table. Doppler
must define executable portions, tensor interfaces, continuation state and the
comparison contract. File sharing and whole-request execution do not qualify a
split. Reploid's legacy arithmetic layer grouping is not a Doppler partition contract.

## Ownership

- [Conversation workspace](../packages/reploid/src/chat/CATSCAN.md): messages, history, attempts and fair execution scheduling.
- [Host](../self/host/CATSCAN.md): authenticated participant identities, mesh membership, catalog admission, storage and runtime composition.
- [Custody](../packages/reploid/src/artifacts/custody/CATSCAN.md): authorized chunks, integrity and resumable acquisition.
- [Whole requests](../packages/reploid/src/mesh/jobs/CATSCAN.md): signed execution lifecycle and bounded recovery.
- [Transport](../packages/reploid/src/transport/CATSCAN.md): authorized files, requests, supported tensors and result delivery.
- Doppler: model semantics, adapter compatibility/application, generation-state reset and valid partitions.

Conversation retries preserve previous partial output and create new attempt
identities. Reload marks unfinished attempts interrupted; it does not redispatch.
Closing a conversation changes workspace presentation, not its running request.
Stop acts on one identified attempt and waits for borrowed execution settlement.

The scheduler reserves a bounded token allowance per authenticated participant,
not per requester-chosen thread ID. Queues rotate between participants. It keeps
one model resident, resets generation state, applies the exact adapter set for
each request, then clears both states before the next request. Failed cleanup
retires the session. These are application allocation bounds, not physical GPU
memory accounting or immediate GPU termination.

## Resident integration contract

Doppler's public `dopplerx/partitions` declarations (package pinned in
[`shared/config/doppler-package.json`](../shared/config/doppler-package.json)) and
[resident execution contract](https://github.com/clocksmith/doppler/blob/main/docs/distribution/resident-partition-execution.md)
own computation types. Reploid derives its optional-consumer declarations from
those exports and checks them against the installed package. Grants, routing,
transport envelopes and reservations remain Reploid-owned.

Before advertising readiness, admission validates the model, plan, partition
index, layer range, required methods, live readiness and resolved generation
digest. The shared receiver binding includes paired requester and placement
fields when supplied; execution, duplicates, cancellation and settlement preserve
that identity. Contributor replacement creates a new assignment and attempt.

While Doppler creates the stage's GPU pipelines before readiness, browser tabs and
Node servers keep the contribution phase `loading` and report progress
`{ stage: 'preparing', status, prepared, total, key, elapsedMs, startedAt,
maxDurationMs, outstanding }`. The bound is `limits.maxPreparationMs` in the
partition policy. A preparing stage advertises no ready model and no capacity.

Doppler cannot interrupt a compilation that has already started. Cancellation
or the bound is reported at once with `outstanding: true`, and the stage stays
owned until Doppler's opening settles or the process exits. Stopping completes
and resources are released only after that.

`getRecoveryCapabilities()` declares `doppler.resident-recovery/v1` with
`inputReplay`, `checkpointExport` and `checkpointImport` false. A live
continuation cannot restore a lost process or device. Restart preserves previous
partial output under its original attempt. Artifact resume and durable outcome
replay do not restore inference state; replay or restart requires current
authorization. A disconnected transport does not establish GPU cleanup.

Exact package identity, retained evidence and remaining qualification belong in
the implementation checklist (private roadmap). Contract tests, physical execution,
numerical accuracy, answer quality and deployment remain separate claims.

## Explicit application generation policy

The host resolves resident generation through `shared/config/partition-generation.js`.
A host-selected model may supply a complete `generation` object using the pinned
Doppler public contract. The resolver rejects unsupported fields, missing
stochastic seeds and context/output limits above the existing host ceilings.
Models without that field retain the existing application profile unchanged.
The same resolved policy reaches resident admission and its generation digest;
its context limit also sizes the resident cache. This configuration does not
qualify or activate a model.

An application instruction uses the existing explicit
`chatSession.createThread({ model, purpose })` port. The workspace retains that
purpose and places it in the system message before user input; the exact prompt
travels through per-attempt disclosure authorization and Doppler tokenization. A qualification
that requires an instruction must supply and record that purpose. A model's
sampling settings alone cannot establish that the application's required
instruction was used. Ordinary threads keep their current empty purpose unless
the caller explicitly supplies one; no candidate instruction is inserted here.

## Acceptance

The current acceptance runs live in
[`cuj-05-multi-peer-and-split.spec.js`](../tests/e2e/cuj-05-multi-peer-and-split.spec.js):
`chat-cooperative-real` executes one model on discovered physical peers from selectively
acquired pieces through the normal page, real WebRTC, signed custody and installed WebGPU;
`chat-native-split` streams, follows up, cancels, reuses and reloads against a prepared
Node server provider. Retry, reconnect and Stop isolation are in
[`cuj-03-recovery-and-history.spec.js`](../tests/e2e/cuj-03-recovery-and-history.spec.js)
(`context-recovery`, `search-recovery`). A retry starts a new generation unless a supported
continuation contract is explicitly exercised.

Not yet covered by any current test as one journey: two concurrent conversations on one
requester with context isolation, interrupted-transfer resumption, execution-peer loss
mid-answer, adapted execution with an authorized adapter supplied by a third participant,
and signed complete-job integration. The three-tab harness that covered the synthetic form
of the first three (`tests/e2e/chat-three-tab.spec.js`) was removed in 12277fde1 on
2026-11-29. Same-profile tabs are single-machine evidence, not cross-device GPU,
network-failure or independent-operator qualification; shared IndexedDB or cached model
files must not bypass the authorized transfer being tested.

Record artifact/runtime identities, device identities, authorized recipients,
queue/load/execution times, transferred/reused bytes, failures, retries and
resource budgets. Compare the bounded split with an unsplit reference under
Doppler's declared numerical and output comparison contract.

## Implementation and qualification

Ordinary browser Send and Retry authorize one attempt through the host's live
authorization port. The workspace binds this authorization to verified recipients,
model, adapters and scope, retaining evidence without a separate review screen.
Changed recipients fail the attempt; Retry is a new user action, and retrying onto
a different operator requires explicit approval before disclosure even when
standing permissions or prior thread grants exist. With network answers
on (the default), the first Send records the stored contributor permission that covers
the request, and later Sends it covers reuse it ([`chat-session.js`](../apps/poolday/host/chat-session.js),
`prepareRemotePermission`). Viewing or restoring a conversation grants no execution.
Other library hosts retain explicit review and revocable thread-grant support.

| Category | Boundary |
| --- | --- |
| Implemented | Conversation lifecycle, automatic partition discovery/placement, resident admission, selectively acquired pieces and two-partition step execution through public Doppler contracts. See [chat](../packages/reploid/src/chat/), [partitions](../packages/reploid/src/mesh/partitions/) and [host composition](../apps/poolday/host/work-partitions.js). |
| Tested under identified configurations | Retained physical cooperative answers and bounded restart/capacity controls. Their exact package, model, placements and budget matter; two tabs are not two physical machines. |
| Qualification open | Both-direction frozen numerical parity at 0.001, repeatable ordinary application acceptance, lifecycle/capacity evidence and separate answer-quality evaluation. |
| Planned or separately scoped | Additional qualified Node servers, generalized continuations, adapter/catalog expansion and independently evaluated network improvement. Source existence establishes none of these outcomes. |

Current dependency and retained evidence (private roadmap)
separates the installed candidate, scoped controls, remaining acceptance and
public deployment gates.
A failed numerical gate means not qualified, not unimplemented. A model can
faithfully execute and still produce a poor answer; task quality has its own tests.

*Last updated: December 2026*
