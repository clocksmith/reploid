# Reploid architecture

Mechanisms and ownership live here. The [product contract](product-specification.md) owns the public product terms and, in its [route table](product-specification.md#5-contribution-and-execution), route qualification; the [journey catalogue](critical-user-journeys.md) owns journey acceptance and evidence status; the owner's private roadmap owns active work and its order. [GOALS.md](../GOALS.md) and [INTENT.md](../INTENT.md) remain governing boundaries. Dated design snapshots below are not current implementation status.

## Technical diagrams

Start with the [three plain-language views](glossary.md#1-overview): overview,
one request, and record keeping. The diagrams below expand the execution details.

The README illustrates a two-contributor example. The component diagram below
shows the intended N-stage mesh: a route selected per attempt, a coordinator on
the first contributor, final-stage sampling, and separate request state on shared
residents. Five computers illustrate the route; they are not a fixed stage count
or a claim of qualified capacity. Route qualification is stated only in the
[route table](product-specification.md#5-contribution-and-execution).

The sequences and source map below trace the ordinary two-partition implementation
at `1c8860f4`. They describe ownership and message flow, not a qualification result.
Recovery diagrams, the generation sequence, source owners, and contracts remain here.
The dated design and its original gap ledger remain below. Solid arrows in the
component view are calls or data flow; dotted arrows supply observations.

### Component ownership

![A coordinator admits an attempt to a route. Each contributor runs its assigned layers, and the final stage samples the next token. File custody has a separate path.](diagrams/technical-architecture.svg)

The host passes `swarm.partitions` into `createChatSession`; it does not import
model mathematics into the chat library. Discovery reports candidates. Placement
selects an eligible path; each resident owns admission and reservation settlement.
File sharing, compute contribution, and input disclosure retain separate grants.
Signaling establishes connections; a relay may carry WebRTC traffic when needed.

| Boundary | Implementation |
| --- | --- |
| View and application lifetime | [product-session.js](../apps/poolday/host/product-session.js), [conversation-controller.js](../apps/poolday/host/decisions/conversation-controller.js) |
| Durable threads and dispatch | [chat-session.js](../apps/poolday/host/chat-session.js), [workspace.js](../packages/reploid/src/chat/workspace.js), [chat-execution.js](../shared/host/chat-execution.js) |
| Discovery and placement | [automatic-partitions.js](../packages/reploid/src/mesh/partitions/automatic-partitions.js), [partition-discovery.js](../packages/reploid/src/mesh/partitions/partition-discovery.js), [partition-placement.js](../packages/reploid/src/mesh/partitions/partition-placement.js) |
| Admission and resource ownership | [partition-entry.js](../packages/reploid/src/mesh/partitions/partition-entry.js), [resident-partition.js](../packages/reploid/src/mesh/partitions/resident-partition.js), [partition-reservations.js](../packages/reploid/src/mesh/partitions/partition-reservations.js) |
| Piece acquisition and runtime opening | [work-model-files.js](../shared/host/work-model-files.js), [work-partitions.js](../shared/host/work-partitions.js) |

### Preparation and the generation loop

This is the implemented two-partition path. Reploid on contributor A coordinates
steps; Doppler on B owns sampling, text decoding, and stopping. A whole-request
peer invocation is a different path through the same chat execution adapter.

```mermaid
sequenceDiagram
    participant U as Requester / chat
    participant A as Contributor A / first layers
    participant B as Contributor B / remaining layers
    participant S as Authorized piece suppliers
    Note over A,S: Preparation requires explicit contribution permission
    A->>S: Acquire assigned dependencies and declared shared pieces
    S-->>A: Piece bytes, verified against pinned identities
    A->>A: Doppler opens resident partition A
    B->>S: Acquire partition B dependencies
    S-->>B: Piece bytes, verified against pinned identities
    B->>B: Doppler opens resident partition B
    A-->>U: Advertise prepared path A + B
    U->>U: Approve messages and recipient disclosure scope
    U->>A: Bound request: thread, attempt, model, plan, participants
    A->>A: Tokenize with Doppler, admit attempt and issue grants
    A->>B: Open remote attempt with authorized token context
    loop Prompt prefill, then one selected token per decode step
        A->>A: Check grants and bounds, execute first layers
        A->>B: Activation frame + token context + step identity
        B->>B: Validate, execute remaining layers, sample and decode
        B-->>A: Selected token, text delta, continuation, stop reason
        A-->>U: Ordered text delta for this attempt
        Note over A,B: Each executor retains its own attention/recurrent state
    end
    A->>B: Close this attempt and await settlement
    A->>A: Close local attempt, retain reusable weights
    A-->>U: Completion or explicit failure
```

The requester receives no weights on this path. Token context as well as
activations can leave A; intermediate tensors are not a privacy guarantee.
Shared endpoint weights can be substantial, so layer count is not a memory
estimate. The current host opens the pinned-manifest partition factory; this
must not be described as signed Capsule qualification merely because another
Doppler API supports Capsules.

Sequence owners: [partition-chat.js](../packages/reploid/src/mesh/partitions/partition-chat.js),
[partition-runner.js](../packages/reploid/src/mesh/partitions/partition-runner.js),
[partition-peer.js](../packages/reploid/src/mesh/partitions/partition-peer.js), and
[partition-step-receiver.js](../packages/reploid/src/mesh/partitions/partition-step-receiver.js).

### Attempt failure and recovery

The diagram shows selected transitions from the chat workspace. A retry
constructs a new attempt; it does not revive missing generation state.

```mermaid
flowchart TB
    ADMIT["Authorize and admit attempt"] --> RUN["Prepare and execute"]
    RUN -->|complete| DONE["Retain answer<br/>and outcome"]
    RUN -->|Stop| CANCEL["Cancel identified work<br/>await owned cleanup"]
    CANCEL --> STOPPED["Keep partial answer<br/>and stop reason"]
    RUN -->|error or peer loss| PARTIAL["Keep partial answer<br/>and error"]
    PARTIAL -->|explicit Retry| NEW["New authorized attempt"]
    STOPPED -->|explicit Retry| NEW
    NEW --> ADMIT
    classDef contract fill:#f3edff,stroke:#7c3aed,color:#111827
    classDef resource fill:#edf3ff,stroke:#2563eb,color:#111827
    classDef compute fill:#fff0f3,stroke:#e11d48,color:#111827
    class ADMIT,NEW contract
    class DONE,STOPPED,PARTIAL resource
    class RUN,CANCEL compute
```

Reload marks unfinished saved attempts interrupted; the user can explicitly retry.
UI navigation detaches a view rather than closing the application session.
Cancellation signals propagate to the owners, and cleanup can itself fail;
losing a connection cannot prove that the remote GPU stopped. See
[workspace.js](../packages/reploid/src/chat/workspace.js) and
[partition-runner.js](../packages/reploid/src/mesh/partitions/partition-runner.js).

## Original open-mesh design

The mechanisms below are retained design, not authority to expand the current
bounded validation cell. Whole-model generation is the default when an eligible
participant fits the exact model and execution envelope. A qualified split runs when
it is explicitly requested or when no single participant fits. A selected partition hypothesis compares whole-model controls where feasible,
same-machine partitions and network partitions with the same model, prompts, quality
requirements, hardware budget and deadlines. These partition controls do not gate
an otherwise qualified whole-model service. Isolate local
partition overhead from network/coordination costs and retain infeasible arms,
timeouts, failures and complete-request costs. This is an acceptance requirement;
the implemented partition path above does not establish that comparison or a
partitioning advantage. Broad model support and self-improving placement remain
paused under [GOALS.md](../GOALS.md).

Design date: 2026-10-01. Inspected baseline: `7f3f91d7`.

This is the implementation design for the requested open mesh experience. It is
not a release claim. The acceptance ledger below separates existing mechanisms,
missing integration, and required proof. The governing boundaries remain
[GOALS](../GOALS.md), [CATSCAN](../CATSCAN.md), and the
[network plan](open-mesh-architecture.md).

## 1. Product contract

See the [canonical product contract](product-specification.md) and the [network participation and lifecycle contracts](#network-participation-and-lifecycle-contracts) below. The partitioned-model proof and whole-model service are separate; their exact acceptance stays in DR-6.

## 2. What exists and what is missing

The dated 2026-10-01 gap table was removed; git history holds it (last at `c3272854f`). Journey status is in the [journey catalogue](critical-user-journeys.md) and route qualification in the [route table](product-specification.md#5-contribution-and-execution).

The older [system architecture](system-architecture.md) primarily describes the
agent/VFS substrate. It does not describe the complete open mesh chat path. That
substrate remains independently owned; this design does not create another agent
loop or merge the Work, Zero and X lifecycles.

## 3. Components and ownership

```mermaid
flowchart TB
    UI[Work: threads, model availability, streamed answers]
    HOST[Application host: identity, consent, persistence, policy]
    CHAT[Chat workspace: thread and attempt lifecycle]
    COORD[Mesh coordinator: eligibility, reservations, placement, recovery]
    DISC[Discovery: bounded membership and capability lookup]
    FILES[Custody: verified pieces, cache, replication]
    NET[Poolday transport: signaling, WebRTC, bounded delivery]
    RUNTIME[Doppler: dependencies, resident partitions, tokenization, execution]
    PEERS[Other participants and dependable seed capacity]
    UI --> HOST
    HOST --> CHAT
    CHAT --> COORD
    COORD --> DISC
    COORD --> FILES
    COORD --> RUNTIME
    DISC --> NET
    FILES --> NET
    COORD --> NET
    NET <--> PEERS
```

| Owner | Responsibility | Must not decide |
| --- | --- | --- |
| UI in `apps/poolday/ui/pool-home/` | Render immutable state; dispatch thread, consent, contribution and stop actions | Routing, protocol retries, model math or implied permission |
| Host in `self/host/` | Compose services, persist identity/history/grants, supply policy and storage ports | Invent partition semantics or silently expand grants |
| `@reploid/core/chat` | Thread and attempt state, approvals, ordered deltas, explicit retry | Select learned experts, verify model math or download models implicitly |
| Mesh library | Eligibility, capacity reservations, automatic placement, repair decisions, observations | Override Doppler dependencies or resource/disclosure limits |
| Custody library | Inventory, source selection, verified retention, replication and transfer recovery | Authorize prompt execution or choose executable code from peer advertisements |
| Poolday transport | Peer connections, authenticated channels, framing, backpressure, reconnection | Interpret tensors or declare an answer correct |
| Doppler public package | Artifact/plan verification, dependencies, memory estimates, tokenization, GPU execution, sampling, stopping and state reconstruction | Discovery, membership, peer placement or product presentation |

Add the coordinator inside the existing mesh owner, not as a UI controller or
second scheduler. Host code supplies browser capabilities. Library imports stay
inert, independently instantiable and free of browser globals or Doppler imports.
New component charters accompany implementation, not this design alone.

The proposed host-facing coordinator accepts `identity`, `catalog`, `grants`,
`policy`, `transport`, `custody`, `runtime` and `store` ports. It exposes model
availability subscriptions, an execution adapter for the existing chat owner,
contribution preparation/drain/stop, and asynchronous close. Chat continues to own
`request`, `signal`, `onState`, `onDelta` and approval callbacks. The coordinator
borrows the existing scheduler; it does not own a second conversation store.
Model readiness, UI progress and dispatch all derive from the same coordinator
snapshot, with a monotonically increasing revision to reject stale updates.

## 4. Identity and wire contracts

Reuse existing signed envelopes and attempt bindings. Version extensions where
old peers cannot honor a required field; unknown versions fail explicitly.
The following are target logical records, not claims of current exported types:

| Record | Bound fields |
| --- | --- |
| Artifact identity | Manifest digest, tokenizer digest, piece-index digest, adapter identities and allowed runtime/plan identities |
| Participant session | Signing key identity, session epoch, authenticated transport binding and bounded expiry |
| Capability advertisement | Participant/session, sequence, expiry, exact artifacts/plans/partitions, supported execution settings, free allocation budget, slots and readiness |
| Piece offer | Verified piece identities or paged inventory commitment, supplier identity, serving allowance and expiry |
| Resource grant | Storage/compute/egress scopes, ceilings, accepted catalog, expiry and revocation generation |
| Disclosure grant | Requester, thread, model/adapters, recipient set or explicitly approved recipient policy, payload scope, expiry and revocation generation |
| Reservation | Provider/session, model/plan/partition, owned allocation bytes, attempt slots, nonce and lease expiry |
| Placement | Requester, thread, attempt, generation, ordered partitions, reservations, exact runtime/settings and disclosure bindings |
| Step envelope | Placement, attempt, partition, sequence, token position, input/output digest, shape/dtype, bounded length and deadline |
| Attempt result | Status, stop reason, contiguous output watermark, model/settings identities, allocations, costs, failures and settlement |

Signatures establish identity and integrity, not honest GPU execution, physical
independence, or numerical correctness. Advertisements are expiring claims;
reservation and resident validation are required before dispatch. Peer-provided
metadata never selects executable JavaScript. The application admits exact model
artifacts from its catalog policy; discovering an unknown model is not admission.

## 5. Automatic discovery that stays bounded

Opening the page joins discovery automatically. It grants no storage, compute or
input disclosure. The existing public namespace becomes a bootstrap entry rather
than the entire network or a room the user must manage.

1. Bootstrap returns a bounded sample of reachable peers and directory contacts.
   Use multiple replaceable bootstrap endpoints; established peers can introduce
   replacements. The requester does not receive the global membership list.
2. Maintain a bounded neighbor sample with periodic replacement and expiring
   liveness. Control channels share the same connection budget as data channels.
3. Exchange signed capability digests and paged records through bounded gossip.
   Do not rebroadcast complete inventories or every participant's full state.
4. Publish short-lived model/plan capability leases to several directory contacts.
   Directory responsibility is distributed and replicated; each contact retains
   only a bounded set of leased records and advertises whether it can accept more.
   Entries are hints, not authoritative ownership or execution permission.
5. Search local records, then directory contacts and bounded overlay queries.
   Deduplicate query IDs; enforce hop, fanout, response-byte and deadline limits.
   Follow returned candidates only while a query budget remains.
6. Expire stale capabilities and verify candidates directly before reservation.
   Loss of bootstrap does not terminate existing peer sessions. A new isolated
   participant still requires a reachable entrypoint; this limitation is explicit.

Poolday reads optional public introduction routes from `introductionRoutes` in
[`swarm-bootstrap.json`](../shared/config/swarm-bootstrap.json). Each entry contains
an `id`, a WebSocket `url`, and the endpoint's pinned signing identity in
`expectedParticipantId`. The endpoint exchanges signed contacts and sealed
WebRTC signaling. Ordinary room-signaling URLs and ICE configuration endpoints
speak different protocols. On startup Poolday tries the configured routes.
If its last peer disconnects, the next health check tries them again. Private
rooms keep their own invitation. The published default has an empty list and
retries the configured public signaling Worker.

For directory lookup, use content-derived keys binding protocol namespace, model
identity, plan and capability kind. Partition hot provider lists into fixed
provider-hash buckets; query buckets incrementally with a cursor instead of
returning an unbounded list. The admitted catalog supplies model identities for
initial browsing. Store each bucket lease at three discovered directory contacts
near its key, using bounded iterative key-distance lookup. Contacts reject records
when full, return bounded alternatives, and expire old leases. Publishers renew
and repair missing copies with jitter. Each participant keeps at most 512 routing
contacts as metadata, while live connections remain capped at 16; lookup does not
keep every visited contact connected. A lookup can return incomplete coverage or
exhaust its budget. No advertisement or placement depends on consensus about a
global membership ring. Bucket counts and protocol limits are versioned so peers
agree on discovery keys; overload triggers bounded pagination or rejection, never
silent enlargement of local storage.

A bounded query can miss an available model. Report the state of reachable
capacity, not global absence. No finite-degree, finite-query design guarantees
instant global knowledge. Larger networks gain aggregate storage and execution
capacity without requiring every device to retain all peers or inventories.

Directory records contain artifact/capability metadata, never prompts, histories,
or activations. TURN or another authorized relay may carry encrypted transport
when direct WebRTC fails; relay usage consumes the same declared traffic budget.
Server admission remains rate-limited and replaceable. Increasing one room's
peer ceiling is not the scaling architecture.

Request-only clients do not need WebGPU or a local Doppler resident. Probe
execution/storage support before offering contribution; an unsupported device
can still use reachable intelligence. Deployment must provide a secure browser
context and working signaling/relay configuration. Browser suspension and quota
eviction are normal lifecycle events, not exceptional promises to keep a tab alive.

### Implemented public discovery

The Node and Cloudflare signaling rooms send each public client up to 32 neighbor IDs. Every client targets 24 neighbors and caps open and pending peer connections at 32 per transport, so a room of up to 25 computers is fully connected and any consumer can reach every served model. Larger rooms need directory lookup (not yet wired into requests). It keeps ring neighbors, rotates longer links, and keeps the nearest direct ones it already has while neighbor slots are left over. Established application channels can occupy slots until their work ends or the connection closes. Private rooms retain their invitation and admission rules. [Neighbor policy](../packages/reploid/src/transport/public-mesh-policy.json)

A provider publishes a signed, expiring capability for an exact model identity; a search contributor publishes one for its search service. Background lookups skip what is already connected and give every other turn to a missing search contributor, the models requested on the page and the featured ones. The directory tries to keep three copies among the contacts it can reach. A surviving neighbor can introduce a requester to a new provider. On the direct connection, that same provider must have a free slot, serve the selected model and adapters, and satisfy any named-recipient restriction. The requester checks adapters and recipients locally. Sending conversation text still requires approval for the selected destination. [Directory limits](../packages/reploid/src/transport/capability-directory-policy.json) · [Host discovery](../shared/host/work-capability-discovery.js)

The failover test closes the first bridge's browser context before the requester has a direct connection to the provider. The surviving bridge introduces the two computers. Denying approval delivers zero prompts. Approving sends the prompt directly to the named provider. A separate control closes the only bridge and checks that the requester reports the provider unavailable. [Browser failover test](../tests/e2e/cuj-05-multi-peer-and-split.spec.js)

The November 29 desktop run used two Linux computers as requester and first bridge. An Apple M3 hosted the surviving bridge and model provider in separate browser contexts. After the first bridge disconnected, the requester reached the M3 over direct WebRTC. Qwen 3.5 0.8B answered `42` to `17 + 25`. Both execution receipt signatures verified. Initial contacts were supplied by the test, and the primary bridge's operating system stayed online. The retained observation for runtime `23c069162` and harness `a99a0ee34` has SHA-256 `adcafa09afca92aba3fb44a4360ed215422d5ee09068eff7292ba91c7d3a9e10`.

To repeat the inference check, export `DOPPLER_CHAT_MODEL_DIR` with the path to the existing Qwen 3.5 0.8B catalog model on a WebGPU computer. Run the test from the repository root.

```sh
REPLOID_PUBLIC_MESH_REAL=1 REPLOID_E2E_SKIP_LOCAL_SERVER=1 \
  npx playwright test --config tests/playwright.config.js --project chromium \
  public-mesh-failover.spec.js --grep 'real Doppler'
```

By default the four roles use isolated browser contexts on that computer. To use separate desktops, supply `REPLOID_MESH_REQUESTER_WS` and `REPLOID_MESH_PRIMARY_BRIDGE_WS` for disposable Playwright Chromium servers. Set `REPLOID_MESH_FIXTURE_PORT` to a free port and forward that loopback port on each remote desktop to the fixture on the provider. The requester and both bridges need only a browser. Initial introductions are supplied by the test. WebRTC carries the discovery messages and the approved request.

## 6. Contribution, custody and replication

Storage permission, compute permission and disclosure are distinct grants.
Compute consent may authorize acquiring the assigned dependency set; it does not
authorize redistribution. Storage consent may authorize receiving and serving
identified pieces; it does not authorize reading conversation inputs.

Doppler supplies or verifies an independently pinned piece index covering exact
artifact ranges. Every piece is authenticated against that index before use.
A peer's transfer-generated chunk hash alone cannot authenticate a model range.
Transport frames are subdivisions of pieces; the two identities remain distinct.

Acquisition order is verified local pieces, authorized peers, then permitted
mirrors/origin. The origin-loss proof disables both final fallbacks. A partition
fetches only its declared dependencies, plus explicitly declared shared endpoint
weights/tokenizer assets. The requester fetches no weights unless it separately
chooses to contribute execution.

Use stable content-addressed pieces for retention, interrupted transfers and
cross-model reuse. Keep a small durable piece index, a bounded hot-memory cache
and bounded disk storage. Acquire one piece once per compatible cancellation
scope; shared transfers use subscriber reference counts so cancelling one reader
does not cancel another thread's required read. Remove abandoned staging after
its lease expires. Corrupt/missing cached bytes invalidate their index entries
and trigger bounded reacquisition; metadata is never proof of content.

Reserve disk space for staging and atomic replacement before admission. Count
current staging once. Account memory independently: in-flight buffers, retained
hot pieces, verification workspace, GPU weights, activations and per-attempt
state all require separate ceilings. Avoid an unbounded promise cache that keeps
every downloaded shard resident in JavaScript.

The replication controller chooses missing replicas from model demand and
verified reachable inventory, under existing storage/egress grants. It issues
expiring reservations before transfer and advertises a replica only after
verification and commit. Begin with deterministic placement favoring distinct
reachable participants and available budgets. Participant identities are not
evidence of different physical failure domains. Dependable seed operators supply
initial availability; ordinary peers can retain complementary pieces.

Replica loss schedules bounded repair with jitter and per-model repair leases.
Duplicate repairs are tolerable within budgets; no global consensus is required.
Avoid repair storms using queue limits, expiry and backoff. Do not evict pinned
dependencies or promised replicas to admit speculative work. At capacity, reject
new reservations or expire optional replicas explicitly. Stopping storage sharing
withdraws offers and settles owned transfers without expanding another grant.

## 7. One Doppler dependency and explicit readiness

Ship one immutable Doppler artifact with matching Node and browser public exports.
Record package integrity and runtime identity in every execution receipt.

Upgrade the pinned archive, lockfile, browser assets and application adapter in
one reviewed change. Test the installed package, not a sibling source override.
Peers negotiate protocol/runtime compatibility before reservations; mismatches
remain unavailable instead of downloading code from a peer. Retain a rollback
package and reject new assignments before retiring an incompatible resident.
Deploy matching application and runtime manifests atomically, then verify the
served bytes separately from local test results.
Reploid must not import private kernels or manually reconstruct model state.

The dependency must expose these capabilities, using existing API names where
available and versioned extensions for missing contracts:

- Verify exact manifest, piece index, runtime settings and valid partition plans.
- Describe each partition's required pieces, shared dependencies, tensor boundary,
  weight allocation, workspace, per-attempt state, context and concurrency limits.
- Open a resident partition through verified storage; report ready only after its
  required resources and executable state exist.
- Tokenize with the exact model template/tokenizer; execute a step; preserve
  sampling, penalties, stopping and numerical settings across the split.
- Close an attempt separately from shared resident weights; expose cancellation
  settlement and release owned resources on close.
- Define whether a continuation is local-only, exportable, reconstructible or
  unavailable. State required model/plan/settings/token/RNG/KV or recurrent data.

The sibling's `createManifestResidentPartitionFactory` and
`createVerifiedPieceStorage` are candidate public integration surfaces. The
manifest path must not be described as signed Capsule qualification. Choose and
record the verification path for each admitted artifact; never silently fall
back from a failed signed Capsule gate to a less restrictive path.

Model availability is a projection of compatible, fresh capabilities and complete
dependency coverage. Distinguish ready, preparing, busy and unavailable. A model
can be ready through a whole resident or a complete supported partition plan.
Dispatch still requires fresh reservations because readiness can race with
another request. A peer count or an artifact inventory never means ready.

## 8. Automatic placement and admission

The requester owns the attempt and placement generation. It coordinates a bounded
number of candidates; there is no permanent central scheduler.

1. Resolve the selected exact model, adapters, context/output limits and disclosure
   policy. Reject unsupported combinations before sending inputs.
2. Enumerate Doppler-supported complete plans from the catalog. Preserve original
   layer positions, shared weights and expert selection. The initial executable
   plan has two contiguous groups; do not claim arbitrary DAG execution from it.
3. Filter candidates by identities, settings, resource grant, disclosure eligibility,
   liveness, memory, context and available slots. These are hard constraints.
4. Rank eligible placements deterministically using residency, missing verified
   bytes, measured link cost, queue depth and failure observations. Freeze this
   baseline before evaluating learned routing.
5. Request provider-owned reservations for all required resources. Each provider
   admits atomically against its local ledger. Partial placement reservations
   expire or are released if any member refuses; never keep them indefinitely.
6. Prepare missing resident dependencies under compute grants, revalidate the
   descriptors, then commit the complete placement under the requester generation.
   Preparation may be proactive for contributed popular models, within budgets.
7. Resolve disclosure approval for the actual recipient scope. A changed recipient
   needs new approval unless the person explicitly granted that replacement policy.
8. Dispatch only after the complete plan is ready. Charge bounded failed preparation
   and reservation costs to their owners; report why admission failed.

Reservations use local expiry/monotonic timers plus conservative wire deadlines;
there is no assumption of perfectly synchronized clocks. Lease nonces, session
epochs and placement generations fence stale messages. The provider is final
authority for its capacity. No scheduler may overcommit because an advertisement
claimed space that another request has since consumed.

## 9. The complete token path

```mermaid
sequenceDiagram
    participant U as Requester chat
    participant C as Mesh coordinator
    participant S as Piece suppliers
    participant A as Doppler partition A
    participant B as Doppler partition B
    U->>C: Model, messages, limits, disclosure policy
    C->>A: Reserve and prepare allowed partition
    C->>B: Reserve and prepare allowed partition
    A->>S: Acquire authenticated A dependencies
    B->>S: Acquire authenticated B dependencies
    A-->>C: Verified resident ready
    B-->>C: Verified resident ready
    C->>U: Approve actual recipients and disclosure
    U->>C: Granted attempt scope
    C->>A: Commit placement and authorized prompt
    A->>A: Doppler tokenization and prefill
    loop Until Doppler stops
        A->>B: Bounded activation plus authorized token context
        B->>B: Remaining layers, logits and token selection
        B-->>A: Selected token and step identity
        A-->>U: Ordered text delta from Doppler
    end
    A-->>U: Terminal result and output watermark
    C->>A: Settle attempt state
    C->>B: Settle attempt state
```

Every generated token traverses both groups. B does not execute an independent
whole-model request. A and B keep separate attempt-owned KV/recurrent state;
threads share immutable weights only. The prompt-owning device can be a third
participant with no weights. The existing partition entry protocol is the basis
for that path; ordinary UI integration and streamed requester deltas still need
explicit acceptance.

Use bounded binary activation frames, with identity/shape/dtype/length validation
before allocation and upload. Reordered or duplicated steps cannot advance
generation twice. Backpressure pauses upstream work; an unconsuming requester
must not cause unbounded GPU work, buffered deltas or relay queues. A terminal
result is accepted only after all deltas through its watermark are present.

Schedule among authenticated participants, then among their threads. Separate
prefill and decode work; bound prefill size or use Doppler-supported chunks so a
large prompt cannot indefinitely starve active decodes. Initial two-partition
execution uses fair token leases. Whole-request scheduling keeps its own explicit
fairness granularity until the runtime supports safe yielding. Neither thread
IDs nor extra unauthenticated identities should manufacture unlimited slots.
Cryptographic identity alone does not solve Sybil resistance.

## 10. Cancellation, failure and recovery

Attempt states are persisted independently of the rendered conversation:

`created -> awaiting-permission -> reserving -> preparing -> queued -> executing
-> completed | failed | interrupted | cancelling -> cancelled`

Completion/failure may enter settlement internally before resources are reusable.
Record the terminal outcome and outstanding settlement separately; a cancelled
label must not claim that submitted GPU work has already stopped.

| Failure | Required behavior |
| --- | --- |
| Supplier disappears | Keep verified pieces; select another authorized supplier within byte/attempt/deadline bounds |
| Corrupt piece | Reject before runtime use; invalidate cache entry; retain failure; try another eligible source |
| Storage or memory pressure | Reclaim unpinned cache; reject or replan within grants; never silently exceed budgets |
| Stale capacity | Release incomplete reservations; refresh candidates; preserve draft/attempt identity rules |
| Executor disappears before output | Replan under the same user-visible request with a recorded new attempt and applicable approval |
| Executor disappears after output | Preserve partial answer as interrupted; offer a distinct retry, or continue only through a qualified Doppler recovery contract |
| Lost or duplicate result | Resume delivery using attempt and sequence identities; do not rerun a completed step merely to redeliver it |
| Requester reloads | Restore transcript and mark unresolved work interrupted; do not redispatch automatically |
| Cancel one thread | Revoke its attempt, signal each owner, await settlement and release its leases; preserve other threads and weights |
| Stop contribution | Withdraw new admission immediately; explicit drain or stop policy governs active work; close only owned resources |
| Bootstrap outage | Existing connections continue; bounded reconnect attempts expose discovery degradation |
| Runtime mismatch | Reject before preparing or disclosing; do not import an advertised remote runtime |

A replacement cannot resume from a token counter alone. A valid continuation
requires all state Doppler declares, including RNG/sampling, KV/recurrent state,
exact token history and execution settings where applicable. If Doppler supports
reconstruction, replay through its API under a new placement generation, validate
the committed output prefix and suppress replayed deltas. Otherwise start a new
attempt. No silent splice and no fabricated missing state.

Recovery is bounded by one deadline, retry count and cumulative byte/compute
budget per attempt lineage. Nested retries do not each receive a fresh unlimited
budget. A runtime cleanup failure retires that resident rather than contaminating
the next conversation.

## 11. Resource policy

Store transcripts, grants, attempts and their output watermarks transactionally
in IndexedDB; keep large verified content in OPFS. Version schemas and retain
migration/rollback tests. Browser tabs sharing an origin must not overwrite a
whole workspace snapshot independently: transactions and revision checks own
updates, while a bounded notification channel refreshes views. Use a per-device
resource ledger and fenced leadership when tabs share one contribution budget.
Distinct requester identities do not create duplicate ownership of the same GPU
reservation. A persistence failure must remain visible and must not falsely
acknowledge that an answer or grant is durable.

Put policy in versioned JSON. The values below distinguish current settings from
initial design ceilings; new ceilings require implementation and stress evidence.

| Resource | Current setting or target policy | Admission rule |
| --- | --- | --- |
| Peer connections | Target 16 total; custody already has a 16-peer limit | Includes discovery, transfer and execution; reuse connections; expire idle peers |
| Capability records | Target 256 retained records; paged responses | Expire oldest/stale records; bounded lookup instead of global inventory |
| Routing contacts | Target 512 metadata records, independent of live connections | Bounded replacement; direct validation before using a contact |
| Discovery queries | Target 4 active, 8 hops, fanout 2, 256 KiB total response budget each | Reject/defer extra queries; cap duplicate cache and request rate |
| File transfers | Current 4 acquisitions, 4 supplier candidates | Count the entire acquisition, not only the request handshake |
| Transfer staging | Current 64 MiB OPFS | Reserve before acquisition; verified commit releases staging |
| Artifact retention | Current ceiling 3 GiB for automatic downloads and 36 GiB for a model the person approves, reduced by actual browser quota | Include staging/atomic replacement once and reserve non-cache usage |
| Serving traffic | Current 4 GiB per explicit sharing session | Retain counters across reconnects; require an explicit renewed grant to reset |
| Piece geometry | Target pinned pieces no larger than 256 KiB | Smaller independent reads; transport frames remain separately bounded |
| Transport buffers | Current custody buffer ceiling 1 MiB per channel | Backpressure and aggregate device ceiling; no hidden unbounded send queue |
| Execution memory | Doppler dependency/workspace/state estimate plus host ceiling | Sum resident, pending reservation and active-attempt allocations before admission |
| Chat queues | Current 32 queued, 8 active attempts, 2 requests per participant | Provider ledger may impose stricter device limits; reject visibly at capacity |
| Conversation history | Current 64 threads, 256 messages/thread, bounded message size | Atomic persistence; explicit retention/export behavior before deleting user history |
| Attempt evidence | Current maximum 4,096 recorded attempts | Bounded summaries; stream detailed experiment traces to explicit artifacts |

Browser storage estimates and WebGPU allocations are not measurements of total
physical disk or VRAM. Report observed quota, controlled allocations and configured
ceilings separately. Account clocks, buffers and cancelled-but-unsettled work in
stress tests. Background/suspended browser tabs are unreliable contributors;
expire their leases rather than treating a saved ready flag as current capacity.

## 12. UX derived from actual lifecycle

Keep the existing Work, Network and Changes navigation. Work centers on threads,
the selected model, messages and the composer. Network provides progressively
disclosed contribution and connection details. Changes retains its independent
evaluation/adoption purpose.

- Entry renders immediately, restores threads and begins discovery. No invitation
  or peer-selection wizard blocks chat. Empty results explain discovery or missing
  reachable capacity; the draft remains editable.
- The model chooser projects serveable models and preparation/busy states. An
  existing thread keeps its selected unavailable model so its identity is visible.
  Queuing requires bounded admission, not an indefinitely enabled Send button.
- Before disclosure, explain the actual scope: local-only, exact recipients, or
  an explicitly approved mesh recipient policy. Tokens and activations are
  input-derived disclosures, not privacy-preserving substitutes for text.
- Progress reflects real events: waiting for capacity, acquiring verified bytes,
  preparing partitions, queueing, generating, reconnecting and settling a stop.
  A percent needs a known denominator. Never use a synthetic progress timer.
- Each thread retains its own busy/approval/error state. Navigating threads neither
  cancels nor redirects output. Stop targets the visible attempt explicitly.
- Retry preserves the failed/partial response and identifies the new attempt.
  New recipients or settings visibly follow the applicable permission policy.
- Contribution controls show allowed and used storage, traffic and computation,
  active work and stopping state. Compute and file sharing have separate toggles.
- Responsive layouts, keyboard focus, accessible status announcements, contrast,
  reduced motion and light/dark behavior are part of acceptance. Do not announce
  every token to assistive technology or hide the composer behind progress panels.

These are interaction requirements, not final marketing copy. The user's promise
“access intelligence beyond your device” requires the combined-capacity proof.

## 13. Work selection

The owner's private roadmap owns implementation selection and dependencies. This
architecture defines mechanics and acceptance, not a second ordered campaign.
A selected change retains its failure reproduction, public contract identities,
regression checks, resource limits, and failed outcomes.

## 14. End-to-end acceptance matrix

Use exact catalog Qwen 0.8B for the initial actual-model baseline. Select the
combined-capacity model/plan from the same admitted catalog only after Doppler
dependency measurements establish feasible partition budgets. Record the exact
selection before that run; do not change it afterward to fit a favorable result.

| Run | Required evidence |
| --- | --- |
| Public dependency conformance | Installed and hosted same-package identities; split/unsplit activations/logits and stopping within predeclared tolerances; fixed-seed behavior under the declared settings |
| Ordinary-page whole request | Automatic discovery; peer model acquisition; real streamed answer; requester has no weights; origin disabled at executor |
| Ordinary-page split | Requester plus actual A/B residents; every token crosses both; dependency/allocated-weight logs show neither secretly loads the complete model |
| Physical split | A and B on different identified machines/GPUs using actual network transport; exact runtime/model receipts; third requester may share neither executor |
| Combined capacity | Full model cannot be admitted on either device under the same budgets; all split allocations including shared weights and attempt state fit; answer meets correctness criteria |
| Loss and corruption | Remove source, remove executor before/after output, corrupt cached/received piece, duplicate/reorder frames, expire grants; explicit expected recovery for each |
| Concurrency | Two independent threads with distinguishable prompts; simultaneous activity; cancel one; other succeeds; bounded fair scheduling and state cleanup |
| Sustained bounds | Repeated joins, departures, transfers, questions and stops; no growing connections, queues, orphan leases, OPFS staging or resident attempt state |
| Privacy/consent | Discovery alone sends no input or weights; contribution and disclosure independent; recipient changes and revocations enforced at execution boundaries |
| UX persistence | Reload preserves completed/partial history, draft and selected model; unresolved attempts become interrupted without automatic resend |

Every retained run includes commit/package/model identities, policy, physical
topology, grant scopes, all attempts, raw timestamps/bytes/allocations, errors and
the result. Same-machine tests and simulated failures are labeled as such.
Benchmarks compare the strongest feasible local and equivalent centralized
alternatives, counting preparation, transfer, verification, queueing, failures,
retries and cleanup. A skipped test is a gap, never a pass.

Launch metrics are first-answer success, time to first token and completion,
waiting/abandonment, repeat use, useful contributed capacity and recovery cost.
Seed a small admitted model set with dependable capacity; expand only after
reliability measurements support it. Learned routing cannot relax verification,
resource or disclosure constraints and is introduced after this baseline works.

## 15. Evidence routing

The [journey catalogue](critical-user-journeys.md) owns journey acceptance and evidence
status, the [route table](product-specification.md#5-contribution-and-execution) route
qualification and the [surface claim index](status/surface-claim-index.json) surface
claims; the owner's private roadmap selects work. The [chat contract](chat-mvp.md) records
integration requirements. The
[storage checkpoint](https://github.com/clocksmith/reploid/blob/e543183bed54dfdf2b6e6139dd4c31c8686f47bd/artifacts/open-mesh/20261001/README.md) retains the original
loading repair and subsequent generation failure; its scope is historical.
Architecture diagrams and specifications do not establish current deployment.

## Network comparison acceptance

N0-N7 below define a separate bounded experiment. Its frozen history comparison
tests a benefit claim; it does not gate authorized runtime belief updates,
participation, partition experiments or adoption under an existing operator grant.

Retain ESM-2 as a bounded systems control while adding the assistant operations. It
does not establish biological truth or the separate Research Room scientific
success gate.

| Gate | Required work | Exit evidence | Does not prove |
| --- | --- | --- | --- |
| N0: freeze | Pin the Doppler Pack, application contract, public inputs, provider policy, baseline routing policy, later-job cohort, corruption cases, source topology, and comparison metrics. | Signed or content-addressed experiment manifest fixed before execution. | Network behavior. |
| N1: artifact source contract | Let Poolday advertise and select authorized Pack sources while Doppler remains authority for Pack and shard verification. | Exact Pack root, shard hashes, source identities, authorization policy, and source-selection receipts. | Multi-peer recovery. |
| N2: origin-loss reconstruction | Three independently operated machines supply complementary model pieces to a clean fourth machine. Disable origin and mirrors, reject corruption, recover from a disappearing supplier, and execute the reconstructed Pack. | Complete Pack verification, source ledger, independent-operation evidence, failure records, unchanged acceptance result, and no origin or mirror access. | Honest hardware or useful inference demand. |
| N3: revision reuse | Publish a second authorized Pack or adapter revision with shared content. | Exact accounting of reused and newly transferred bytes without weakening identity or revocation. | A network effect. |
| N4: complete-job execution | Assign bounded generation, embedding, reranking, and ESM-2 jobs. Exercise streaming, cancellation, deadlines, retry attempts, deduplication, backpressure, resource limits, and participant loss. Compare with a conventional centralized queue on the same computers. | Assignment, transport, provider, result, comparison, full cost, failure, and requester acceptance records. | Model partitioning, honest hardware, or scientific correctness. |
| N5: governed memory | Admit only independently reviewed, active evidence; preserve rejected, disputed, corrected, and revoked records outside reusable decision memory. | Deterministic archive and decision-memory projections with review identities. | Improved later work. |
| N6a: participation test | Run the frozen later-job cohort with the baseline provider set and with an expanded eligible-provider set under the same memory and routing policy. | Paired results showing a predeclared improvement attributable to added eligible providers. | Evidence-driven learning. |
| N6b: memory test | Freeze 1,000 historical jobs, then evaluate unseen jobs with random no-history, competent reliability/load, and admitted-history schedulers at fixed capacity and correctness. | A predeclared meaningful improvement against both controls, with uncertainty and all resource costs. | General network value. |
| N7: external reliance | An unrelated requester and separately operated declared providers repeat the bounded workflow and return for another job. | External identities, authorization, retained outcomes, and repeat demand. | Physical or organizational independence unless separately established. |

### Feedback controls

N6a and N6b must isolate the two claimed network effects.

- For N6a, freeze memory, routing policy, job order, workload identities,
  failure injection, retry limits, and resource budget. Change only the
  eligible provider set.
- For N6b, freeze the available provider set, job order, workload identities,
  failure injection, retry limits, and resource budget. Change only whether
  the routing policy may consume N5 memory.
- The random no-history control uses current compatibility, availability, load,
  locality, and declared costs to establish eligibility. The competent
  reliability/load control additionally uses measured completion, latency,
  failures, and workload/environment conditioning. Both are frozen before the
  unseen cohort. Only the history arm consumes reviewed explanations,
  corrections, and scoped admitted knowledge from N5.
- Candidate routing may use only evidence admitted under the named policy.
- Select the primary outcome before execution: completion, accepted-result
  rate, recovery cost, bytes transferred, time to accepted result, or another
  requester-valued measure.
- Retain regressions and inconclusive outcomes. Do not select a different metric
  after observing results.
- Trace every changed assignment to the exact admitted records that influenced
  it.

If memory changes no assignment, investigation, replication decision, or
outcome, the intelligence-sharing claim fails even when the archive grows.

### Placement evidence

Compatibility, permission, and reservation checks precede ranking. Historical
observations bind workload cohort, exact model/adapter/operation, limits, and
reported environment. The host owns admission, revocation, and persistence;
environment labels are not hardware attestation.

Copies with the same dependency count once. Conflicting dependent reports
require a joint model and are rejected; expired, unrelated, and censored samples
do not become independent counts or automatic failures. Replay reconstructs the
projection from the admissible window so removed evidence leaves no hidden score.
Synthetic posterior tests do not establish calibration or useful physical gains.

### Whole-model request order

Every whole-model request follows one order, whichever API it entered through:

1. **Normalize.** Chat Completions, Responses, and Messages keep their own public
   shapes and supported fields. A limit below the prepared ceiling reaches the
   provider as the same generation setting. Above the ceiling, Chat Completions
   refuses the request; Responses and Messages run to the ceiling unless a fleet
   policy refuses that limit.
2. **Filter.** Privacy policy, named recipients, exact model identity, readiness, a
   reported free slot, and provider capability decide who is eligible. A provider
   that cannot apply a requested limit is not eligible.
3. **Rank.** The person's preference orders eligible computers only. Speed compares
   rates for the requested model. An unreported rate or slot count is unknown, not
   zero. There is no cost ranking until offers carry a price.
4. **Quote.** A priced route states its maximum before any hold. Declining it holds
   and sends nothing.
5. **Admit and stream.** The hold is placed, the provider admits the request, and
   only then does the prompt leave the requester.
6. **Settle once.** A finished answer is charged for its reported output, up to the
   quote. A cancelled or dropped whole-model answer releases the hold without a
   charge and does not move to another computer. When ICE reports a connection
   as disconnected, the requester pings that computer. If nothing arrives within
   1.5 seconds, its requests end and it gets no new work until it answers. The
   connection stays open, so a slow answer or a brief loss does not end it.

`tests/integration/whole-model-order.test.js` exercises this order on one pinned
model with in-memory transport and a fixed generator. It does not establish real
inference, WebRTC, TURN, or physical recovery. Split-layer inference and
cross-host continuation are separate qualifications.

The [original network design and checkpoints](https://github.com/clocksmith/reploid/blob/342f0760f80f66d851ef33ffaa9b83b482dc2572/docs/poolday/executable-intelligence-network-plan.md) preserve prior whole-job,
partition, placement, and improvement sequencing. Their historical order cannot
start another campaign. Transferable improvement and causal recursion retain the
protected evaluation and adoption rules in [improvement episodes](rsi-improvement-episodes.md).

## Network participation and lifecycle contracts

Consolidated from the former network product-intent document. These are scoped execution contracts under the product specification, not a separate business strategy.

### Ordinary network journey

Open Reploid, type, send and receive a complete answer in an independent
conversation. Choosing a model is optional, and Send authorizes the disclosure the
composer states; [FIRST-01 and FIRST-02](critical-user-journeys.md#the-public-page-bar)
hold the acceptance. Public discovery
uses the configured bootstrap without invitations, manual room setup or selecting
computers. Which routes are qualified, and what each loads on the requester, is
stated only in the [route table](product-specification.md#5-contribution-and-execution).
Contribution preparation is separate from consuming prepared capacity.

A requester can keep drafts and completed answers when no eligible path is ready.
Changing availability must not silently substitute a model, recipient or cloud
provider. Contribution and disclosure remain optional, bounded and revocable.
Private invitations remain a private participation option, not the public entrance.
See the [network quick start](QUICK-START.md).

Reploid's two forms, the browser tab and the Node server
([glossary](glossary.md#the-two-forms)), use the same library contracts. Host
support, model compatibility and physical execution are separately qualified.
The browser tab is one host; its particular storage APIs do not define the whole
participant contract.

### Four distinct forms of cooperation

| Capability | Meaning | What it does not establish |
| --- | --- | --- |
| Model custody | Store and supply authorized, verified pieces | Permission to see prompts or run computation |
| Whole-request execution | A provider completes an identified model operation | Computation split across devices |
| Model partitions | Different participants execute complementary Doppler-defined portions of one computation | Numerical parity, physical independence or useful capacity without their own tests |
| Agent subtasks | Agents contribute bounded tools and approaches to a goal | Permission to change objectives, evaluators, grants or adoption policy |

Storage participants may be different from executors. Intermediate tensors are
input-derived material: their recipients and scope require disclosure authority.
WebRTC transports bytes, not shared GPU memory. Count readback, serialization,
transfer, upload and failures in benefit comparisons.

### Ownership

Doppler owns model computation and its runtime state. Reploid owns authorization,
placement and coordination. Hosts supply policy, credentials, storage and runtime
ports; views request actions. WebRTC carries peer messages and WebGPU executes
local GPU commands. See the [glossary and source map](glossary.md) for ownership,
artifact terminology and the internal Poolday name, and the
[technical diagrams](#technical-diagrams) for execution flows.

### Contribution and disclosure

Each participant controls storage, compute, egress, accepted models and limits.
Membership and advertised readiness grant no execution or disclosure. A contributor
is executable only after assigned pieces and runtime resources exist; stale
advertisements cannot replace admission and reservation checks.

Grant custody, computation, input/intermediate disclosure, candidate delivery,
evaluation and adoption separately. Recheck grants and budgets at the relevant
boundary. Changing the authorized recipient scope or model identity requires appropriate approval; record actual recipients within the existing grant.
Discovery observes capacity; it does not prove execution or honest hardware.

<a id="earning-vocabulary"></a>

### Earning vocabulary

The [product contract](product-specification.md) sets the requirements for credits
(section 3) and contribution rewards (section 5). This table is the repository's one
definition of the terms its earning code uses; component charters link here and
state only the part they own. It adds no requirement and sets no amount.

| Term | Meaning | Owner |
| --- | --- | --- |
| Earning | A contributor receiving credit for validated work under an accepted contribution offer. Only categories the reward policy enables earn; online time or presence never does. | [Contribution Rewards](../server/rewards/CATSCAN.md) |
| Reward category | The kind of work an offer pays for: `demanded_inference` (a route stage's share of a settled paid request, or a whole-model execution of one), `verified_delivery` (pieces an acquirer requested, verified and attested), and `contracted_storage` and `prepared_readiness` (obligations proven by challenges and probes the reward store runs over the accepted interval). | Contribution Rewards |
| Contribution offer | Terms the service authors for one category and model, `reploid.contribution-offer/v1`: requested work, reward formula and maximum, validation conditions, resource bounds, duration, payment timing and failure compensation. Offers pay on validation, within a claim window. Clients name a category and model, never terms. | Contribution Rewards, from the templates of [Earning Composition](../server/earning-composition/CATSCAN.md) |
| Claim | A contributor device's request to validate one unit of work under its accepted offer. The validation, `reploid.reward-validation/v1`, is kept whether accepted or rejected, and each unit of work earns once. | Contribution Rewards validate; [Earning Routes](../server/earning-routes/CATSCAN.md) carry; the [Earning Client](../apps/poolday/host/earning/CATSCAN.md) submits |
| Issuance | Turning an accepted validation into a credit lot through the reward issuance authority, within an issuance basis and admitted-capacity evidence. A declined issuance stays pending. | Contribution Rewards decide; the [Service Credit Ledger](../server/ledger/CATSCAN.md) records |
| Earned credit | Credit issued on the `settled_demand` basis, within a policy share of measured net settled spending. Lot provenance `earned`. | Contribution Rewards, Service Credit Ledger |
| Subsidized credit | Credit issued on the `funded_reservation` basis from an approved [funding](../server/ledger/funding/CATSCAN.md) allocation. Lot provenance `subsidized`; it never counts as earned demand. | Contribution Rewards, Service Credit Ledger |
| Quote | Requester-side terms the service authors for one request; section 3 of the product contract lists what a quote discloses. Accepting a quote authorizes spending. It is not a contribution offer. | Service Credit Ledger |
| Settlement | The ledger's one economic decision for a reservation: outcome, metering and charge. A settled charge is the evidence root for demanded inference. | Service Credit Ledger |

### Conversations, cancellation and recovery

Conversations own independent history, drafts, permissions, attempts and output.
Selecting or closing one does not cancel another. Stop identifies one attempt;
resource reuse waits for execution and cleanup settlement, not just a UI label.
Submitted GPU work may finish after cancellation.

An interruption preserves previous output and explicitly fails or interrupts the
attempt. Replacement restores an eligible execution path; retry starts a distinct
attempt. Do not splice replacement text into an old answer or assume cached
continuation survives unless Doppler’s qualified contract explicitly allows it.

### Problem solving, decisions and improvement

Agents pursue bounded objectives through authorized tools, context, model
operations and observed results. Generation, retrieval and decision/scoring
operations support that work. A score or semantic judgment is data, not permission,
scientific authority or an adoption decision. See
[typed decisions and scoring](doppler-choice-scoring.md).

Keep three outcomes separate: executing the same work more efficiently, solving
unfamiliar tasks better, and improving the improvement machinery itself. Preserve
Bayesian uncertainty, provenance and dependent observations; duplicate records
are not independent experience.

Freeze objectives, protected evaluators, budgets and thresholds before candidate
creation. Independently evaluate, adopt within operator grants and retain rollback.
Candidates cannot control evaluators, broaden permissions or self-approve. Weight
changes require separate model execution and evaluation contracts. Runtime actions
within valid grants are independent of CI. Causal recursion additionally requires
A-to-B-to-C evidence and an enabled/disabled machinery comparison; tool repair or
another patch alone does not establish it.

The [scoped tool workflow](work-collaboration.md) preserves helper controls,
private candidate delivery, recipient evaluation, explicit adoption and rollback.
It is not the whole network’s onboarding or acceptance contract.

### Qualification and scoped scientific workflows

Partition code and retained physical execution establish their identified
mechanisms, not full release acceptance. Keep implemented, tested under a named
configuration, qualification open and planned distinct. Route qualification is
stated only in the [route table](product-specification.md#5-contribution-and-execution);
see also [conversation acceptance](chat-mvp.md).

Compare useful outcomes against the strongest feasible local option and comparable
centralized resources, counting communication, verification, failures, evaluation,
resources and human intervention. Numerical fidelity and factual answer quality
are separate. A signed receipt proves identity/integrity, not honest GPU execution,
hardware attestation or correctness.

The Research Room-1 page (`/room-1`) was removed on 2026-12-11. The research record
contracts that remain keep their own [Discovery Contract](poolday/discovery-contract.md), archived [pilot charter](archive/room-1-pilot-charter.md),
[biological sequence restrictions](poolday/biological-sequence-lane.md) and
[claims/nonclaims](poolday/claims-and-nonclaims.md). Public-protein-only and related safety
restrictions apply to those catalogs/protocols; they do not redefine every network
operation or authorize private scientific inputs.

Detailed scientific procedures, experiment counts, old Pack recipes and their
original conditions are preserved in the
research and legacy qualification checkpoint (private planning history).
That checkpoint is history and scoped protocol detail, not the current default
user journey. No scientific admission or permission has been broadened.
