# Poolday Browser Inference (legacy coordinator lane)

> **Legacy reference.** This file describes the coordinator lane: receipt-backed
> browser jobs, the protein-sequence embedding lane, canaries, reputation and the
> `/ask`, `/compute` and `/records` routes. It is not the launch. Launch is remote-solo
> whole-model chat ([route table](product-specification.md#5-contribution-and-execution)).
> The coordinator lane's journeys were retired on 2026-11-26 (see
> [critical-user-journeys.md](critical-user-journeys.md)); its code remains on
> specialist routes. Read this file as a runtime and protocol reference for that code.
>
> **Hosting changed on 2026-11-30 (a656bb0af).** The Cloud Run `reploid-pool` service,
> Firestore store and Firebase Hosting API rewrites described below are retired. API paths
> (`/pool/*`, `/api/*`, `/change-control/*`) are served by the `reploid-api` Cloudflare Worker
> at `apiOrigin` in [`shared/config/hosted-api.json`](../shared/config/hosted-api.json), with
> coordinator records in Durable Object SQLite and private adapters in R2. Firebase Hosting
> serves static files only, and `scripts/verify-pool-production.js` rejects any `run` or
> `function` rewrite. See [deploy/README.md](../deploy/README.md).

Poolday is the internal name for the product code in `apps/poolday`, as the
[glossary](glossary.md#1-overview) defines it; this file covers that code's coordinator
lane. The public UI uses the Reploid name.

The [public product contract](product-specification.md) defines requirements and
[four inference routes](product-specification.md#5-contribution-and-execution).
The [claims page](poolday/claims-and-nonclaims.md) and [claim index](status/surface-claim-index.json)
bound evidence by surface. This is a runtime, protocol, and deployment reference;
its examples do not add public qualification or set a separate product plan.

Reploid supplies the governed browser substrate underneath the pool surface.

The product claim is narrow:

```text
receipt-backed, audit-backed, reputation-backed, policy-controlled browser inference
```

Do not describe this as trustless compute, hardware-attested inference, or guaranteed honest GPU execution. A browser provider can sign an assignment-bound artifact, but normal browser execution cannot prove that the tab was not tampered with.

The target retrieval extension is documented in [Poolday Receipt-Backed Retrieval](./poolday/receipt-backed-retrieval.md). That document covers embeddings, vector indexes, query receipts, reranking receipts, and the competitive retrieval strategy. It is not a replacement for this current browser inference claim.

The specialist sequence lane is documented in [Poolday Biological Sequence
Lane](./poolday/biological-sequence-lane.md). The current catalog selects ESM-2
35M for public protein-sequence embeddings. Catalog selection is not public
browser qualification; see the [claim index](status/surface-claim-index.json).
As of 2026-12-21 the pinned Doppler refuses that model's weight files, because its
manifest holds [hashes from before a correction](native-participant.md#signed-jobs-between-paired-computers).
The dated runs below used earlier engines.
Other models need their own artifact, runtime, parity, browser, and peer-room evidence.

Participation modes, device-root and passkey identity, adapter authority, route
selection, and the model-shard boundary are specified in [Poolday Participation,
Identity, and Routing](./poolday/participation-identity-routing.md).

---

## Product routes

| Route | Purpose |
|-------|---------|
| `/` | Public Reploid chat home (launch: remote-solo whole-model chat). Docs/internal surface name: Poolday |
| `/ask` | Legacy coordinator requester flow and local acceptance; it accepts explicitly public protein sequences |
| `/compute` | Browser contributor tab and local receipt generation |
| `/records` | Saved answers, room activity, contributor scores, receipt lookup, and protocol details |
| `/history` | Compatibility alias for `/records` |
| `/network` | Compatibility alias for `/records`; `/` still exposes a live room summary |
| `/zero` | Zero research Reploid surface |
| `/x` | X mature Reploid agent surface |

---

## Configured launch model contract

```json
{
  "modelId": "esm2-t12-35m-ur50d-f32-af32",
  "modelHash": "sha256:1092c098741472429a4c6b4cd6050d5967e0a606d01f713c0b4866fd98921ac8",
  "manifestHash": "sha256:5612aa20ee2d5310da323d5c39986d0ab724ff727ce92e40762da6ea7b189730",
  "tokenizerHash": "sha256:f874eed68372c76988edf4556383c10404dd27b5fee33e7dd96440aba31d9a37",
  "workload": "sequence.embedding.v1",
  "executionMode": "full_model_browser_sequence",
  "runtime": "doppler",
  "backend": "browser-webgpu",
  "dopplerLoadRef": "esm2-35m"
}
```

`shared/pool/pool-config.json` owns this exact selection through
`launchModelId`; this block mirrors config version
`2026-07-28.doppler-0.5.1.v2`. `dopplerLoadRef` is the public Doppler registry
alias used by the browser runtime. It is not the receipt identity. Receipts
bind the full model id, model hash, manifest hash, runtime, backend, workload,
and sequence-result identity.

## Offloaded model artifacts

Model bytes should not be served from Firebase Hosting or the Cloud Run coordinator. The launch path is offloaded, content-addressed artifact hosting. The enabled launch model uses a pinned model artifact root:

| Artifact | Path shape |
|----------|------------|
| Manifest | `<artifactPolicy.baseUrl>/manifest.json` |
| Tokenizer | `<artifactPolicy.baseUrl>/tokenizer.json` |
| Shards | `<artifactPolicy.baseUrl>/*` |

Browser providers derive artifact URLs from the selected model's `artifactPolicy`, with `window.REPLOID_POOL_MODEL_BASE_URL` as an override, through `shared/pool/model-contract.js` and `shared/pool/model-artifacts.js`. The storage backend can be object storage, a model hub, IPFS, or another CDN. The receipt identity does not include the storage URL; it includes the exact model id, model hash, manifest hash, runtime, and backend. Providers cache fetched model artifacts in OPFS after first load.

The ESM-2 launch artifact is an immutable, publicly readable mirror in
`gs://reploid-model-artifacts`, sourced from the exact checkpoint revision
declared by `pool-config.json`. [`deploy/model-artifact-cors.json`](../deploy/model-artifact-cors.json)
defines the required `replo.id`, Firebase Hosting, and default local browser
origins, byte-range methods, and observable artifact headers. Production
verification now probes deployed HEAD and byte-range GET responses for every
governed origin and fails unless each response echoes the origin and exposes the
required headers. This delivery probe is not authentic-browser qualification;
the browser journey must still bind its own fetch evidence to an exact release.
The hosted objects also return immutable cache metadata, so browser cold starts
do not depend on model-hub
redirects or shared CDN throttling. Production verification fetches each
manifest, verifies its configured content hash and model identity, probes shard
range delivery, and rejects manifests missing runtime-significant Doppler
execution fields. Changing artifact bytes still requires changing the declared
hashes and config version together.

The [2026-08-15 ESM-2 browser smoke](status/esm2-35m-poolday-browser-smoke-2026-08-15.json)
preserves the current boundary: immutable GCS delivery, strict hash preflight,
WebGPU execution, OPFS persistence/restoration, and signed receipt acceptance
were observed on a dirty local source state. Release verification now refuses a
dirty Git tree, hashes the raw tracked-tree listing, builds a deterministic
SHA-256 manifest for every Firebase-served `self/` file byte except the
self-referential descriptor, and fetches every declared deployed path before
passing that source and bundle identity into the browser lanes. It also requires
the live coordinator's commit-tagged image, Cloud Run revision, and 705-file
runtime hash to match the same checkout. It preserves
each lane's raw Playwright report and attachments in one hash-bound release
index before the shared reporter output is overwritten. Each required JSON
attachment must repeat the same release identity or aggregation fails. That
index is audit
evidence, not a qualification receipt, and same-operator provider tabs are not
independent reproductions. A complete local HTTP byte match validates the
mechanism, not a deployed clean release. A separate
[after-start requester-interruption smoke](status/esm2-35m-poolday-interruption-recovery-smoke-2026-08-15.json)
reloaded the requester after the provider visibly entered `Computing`. The new
page did not retry or publish a late result and required the user to choose
retry or discard; this observation exercised discard, not automatic resume. A
separate [explicit-retry smoke](status/esm2-35m-poolday-interruption-retry-smoke-2026-08-15.json)
created a distinct assignment after reload for the full 1,024-residue public
input limit. The single-job provider held that retry behind the abandoned
execution under a bounded queue deadline, emitted assignment-bound start
status, then applied a fresh post-start receipt deadline and returned a newly
accepted receipt. Queue/start status is transport evidence rather than a signed
receipt. This is a new request, not exactly-once execution or resumption of the
abandoned assignment. A separate
[after-start cancellation smoke](status/esm2-35m-poolday-cancellation-smoke-2026-08-15.json)
requested a per-execution abort signal, invalidated late output, closed the peer
session, and published no receipt. It did not establish that Doppler stopped
already-submitted GPU work, and it is not bound to the primary output or a clean
release. A separate
[manifest-corruption smoke](status/esm2-35m-poolday-corruption-smoke-2026-08-15.json)
proved that strict preflight rejects mutated manifest bytes even when the
mutated document self-declares the configured hash; no shard was fetched and no
provider was advertised. A separate
[cached-shard recovery smoke](status/esm2-35m-poolday-cached-shard-recovery-smoke-2026-08-15.json)
mutated one same-size manifest-declared OPFS shard through Doppler's public
storage tooling. Poolday detected the BLAKE3 mismatch, invalidated the
exact-model cache, fetched both immutable shards again, and restored the
baseline output under a distinct accepted receipt. Release-bound interruption,
cancellation, stale-result rejection, manifest corruption, and cached-shard recovery on one clean
deployed release, and independently operated browser reproductions still block qualification. A fifth
[stale-result smoke](status/esm2-35m-poolday-stale-result-smoke-2026-08-15.json)
let actual ESM-2 finish behind a qualification-only release barrier, invalidated
the work epoch, and observed `StaleResultError` before receipt construction. It
is an instrumented dirty-browser observation, not an uninstrumented production
run or release-bound qualification check.

## Governed adapter lifecycle

Poolday treats a LoRA adapter as an immutable capability bound to one exact base
model, not as an untyped file attached to a prompt.

```text
trained adapter
  -> Shadow admission and human promotion
  -> immutable AdapterPack
  -> publisher-signed publication
  -> requester-signed use approval
  -> cache, peer, or origin acquisition
  -> Doppler loadLoRA activation
  -> adapter-bound inference receipt
```

The pack binds adapter bytes, PEFT shape, base-model and manifest hashes,
minimum Doppler version, human-promotion receipt, Doppler parity receipt, Gamma
selection receipt, distribution chunks, and Doppler runtime manifest. A signed
publication adds publisher identity, visibility, capability tags, and origin
locations. Revocation is a separate signed event; it does not rewrite the pack
or publication.

A requester approval binds one pack and publication to the requester, input
hash, model id, model hash, and manifest hash. The coordinator rejects adapter
jobs without this signature. The peer-room planner applies the same check.

Providers may advertise a published pack as `cached` or `fetchable` during
discovery. Before inference, the provider must acquire and hash-check the exact
bytes, call Doppler's public `loadLoRA()` surface, and expose the pack as
`active`. Receipts are rejected unless they bind the exact publication,
requester approval hash, and a cache/peer/origin acquisition record containing
the pack and adapter hashes.

This is full-model-plus-adapter execution on one provider. Poolday does not
split adapter matrices, base-model layers, attention, or KV cache across peers.
The promoted publication path still uses synthetic adapter bytes in focused
contract tests. A separate non-routable canary publication binds real hosted
adapter bytes to a Chromium/WebGPU receipt. Canary records cannot become
provider requirements and do not establish task quality or promotion.

The requester-visible route receipt binds every accepted and rejected provider
candidate to the exact model and adapter requirement. Selection prefers an
already active adapter, then verified cache, then a fetchable artifact, before
considering capacity, evidence history, transfer duration, latency, and point
cost. Provider adverts cannot exceed their signed participation limits.

Current hosted implementation order:

1. Cloud control plane for assignment, verification, points, and reputation.
2. Offloaded model artifacts with manifest hash checks.
3. P2P prompt, output, and full receipt payloads.
4. P2P ring traffic for quorum policies.

Target migration order:

1. Signed peer-message envelopes.
2. WebRTC peer discovery and job-intent gossip.
3. Deterministic peer-side assignment and ring formation.
4. WebRTC commit/reveal, receipt, and acceptance exchange.
5. Replicated receipt, points, and reputation event log.

---

## Text generation contract

This contract applies when an admitted text-generation model is enabled. The
coordinator lane's catalog enables only the ESM-2 sequence-embedding lane, whose
request and result rules live in the biological sequence document.

```json
{
  "mode": "greedy",
  "temperature": 0,
  "topK": 1,
  "topP": 1,
  "maxOutputTokens": 128,
  "seed": "0000000000000000"
}
```

The server rejects job requests that do not exactly match this generation config.
The signed receipt binds this exact object. At execution time only, `apps/poolday/pool/doppler-runtime.js` translates `maxOutputTokens` to Doppler's public `maxTokens` option and passes greedy sampling as `temperature: 0`, `topK: 1`, and `topP: 1`. The translated Doppler options are not the receipt hash input.

---

## Policies

| Policy | Trust tier | Routing behavior |
|--------|------------|------------------|
| `fastest_receipt` | `T1_signed_receipt` | One eligible browser provider returns a signed assignment-bound receipt |
| `canary_audited` | `T2_canary_audited` | One eligible browser provider with passing canary history returns a signed receipt |
| `redundant_agreement` | `T3_redundant_agreement` | Multiple independent browser providers must return matching output and token hashes |
| `ring_quorum_receipt` | `adaptive_T1_to_T4_ring_quorum_receipt` | One to twelve exact-model browser providers run the same deterministic assignment in a deterministic ring; majority matching token/output hashes form the accepted result |

Multi-provider policies (`redundant_agreement`, `ring_quorum_receipt` when `minProviders > 1`, and jobs or policies marked `requireDistinctOwners`) enforce pairwise-distinct provider owner keys (`ownerId`, `operatorId`, `authUid`, `identityClusterId`, `participationProfile.devicePublicKey`, `participationProfile.deviceId`, `deviceClusterId`) both when scheduling (`selectDistinctOwnerProviders` / `selectDiverseProviderGroup`, returning `not_enough_distinct_owner_providers` when blocked, with optional `disallowRequesterOwner`) and inside transactional receipt settlement (`settleReceiptAcceptance` rejects agreed receipt sets sharing an owner key with `409`).

## Ring quorum policy

`ring_quorum_receipt` is the scalable trust policy. It uses a Paxos-like quorum rule over a deterministic provider ring, capped at twelve providers.

Ring behavior:

- `N = 1`: `T1_ring_baseline`; one provider returns a normal signed receipt with ring metadata. This is a baseline receipt, not distributed trust.
- `N = 2`: `T2_paired_ring_receipt`; two providers must agree. This improves tamper detection but remains weak against collusion.
- `N = 3`: `T3_majority_ring_receipt`; any two matching receipts form quorum. This is the best default trust/latency balance.
- `N = 4`: `T4_max_ring_quorum_receipt`; any three matching receipts form quorum.
- `N = 12`: `T4_max_ring_quorum_receipt`; any seven matching receipts form quorum. This is the maximum launch browser-room ring size.

In hosted compatibility mode, the coordinator selects up to twelve fresh, available, exact-model providers from a compatible runtime profile bucket, derives a deterministic ring order from the job and provider set, and writes the same ring commitment into each assignment. In the browser-room peer path, the requester collects signed provider adverts, derives the same deterministic assignment plan locally, opens one WebRTC session per selected provider, and accepts only a receipt set that reaches the configured hash quorum. Each provider still runs full-model Doppler inference locally through the public browser runtime. Reploid does not claim distributed KV sharding or ring-reduced attention until Doppler exposes those public execution surfaces.

Ring agreement checks:

- same assignment, prompt hash, model identity, runtime identity, runtime profile bucket, and generation config;
- current assignment attempt only, including `assignmentAttemptId` and `ringAttemptId`, so receipts from failed prior attempts do not count toward a retry;
- provider signature on every receipt;
- ring id, seed, attempt id, layout hash, provider index, predecessor, successor, and provider set;
- commit-reveal evidence before receipt submission, so providers must anchor private output commitments before reveal payloads can be copied;
- quorum over the workload's result identity: `tokenIdsHash` for text,
  `vectorHash` for embedding, or `sequenceResultHash` for biological sequence
  work, plus the common receipt hashes;
- per-provider invalid receipt or execution failure accounting while the remaining current assignments can still reach quorum;
- requester acceptance before points and reputation mutation.
- accepted quorum retires non-quorum sibling assignments so leftover providers are released and later timeouts cannot downgrade the verified job.
- assignment expiration is evaluated as a failed member of the current agreement attempt. The assignment preserves whether the coordinator observed an unclaimed assignment, execution expiry, commit-barrier expiry, reveal miss, or post-reveal receipt miss. The job fails only when the remaining current assignments cannot still satisfy quorum.
- impossible quorum advances the assignment attempt and ring attempt when eligible providers remain. Every replacement assignment binds the prior attempt, assignment IDs, failed assignment IDs, and recorded failure reasons. Late receipts from the previous attempt are stale and cannot count.
- requester polling, provider registration and polling, commit, reveal, receipt, and provider-failure entrypoints all run the same expiration-and-drain service. Its `assignmentRecovery` summary distinguishes expired assignments, attempted drains, successful replacements, and eligibility-blocked jobs.
- a retry that cannot find an eligible provider set remains explicitly queued with `assignmentBlockedReason`; it does not consume an assignment-attempt number because no replacement assignment exists.
- expiration is claimed before timeout reputation and ledger events are emitted, so repeated cleanup calls do not apply the same assignment penalty twice.

The optional hosted diagnostic lane uses the same public-sequence boundary as
the primary room without storing raw sequence bytes in a coordinator job. Its
job record carries `inputKind=sequence`, the sequence hash, normalized request,
exact model contract, and `inputTransport=webrtc_datachannel`. The requester
sends the raw public sequence only in the assignment-bound provider payload.
The coordinator rejects a raw `sequence` field or sequence text placed in
`prompt`.

Commit-reveal separates two phases that were previously conflated. Signaling
and assignment input are allowed from `private_compute`, because a provider
cannot compute before receiving input. Result evidence remains inadmissible
until `reveal_open`, receipts still require a matching reveal, and ledger award
still requires the commitment. Opening the DataChannel is transport evidence;
it does not establish that a browser kept its output private or executed
honestly.

Requester acceptance must bind the economic and agreement object:

- `jobId`
- `policyId`
- primary `receiptHash`
- accepted `receiptHashes`
- compact agreement fields
- `agreementHash`
- provider point split
- total point spend

Honest claim:

> A coordinator-ordered provider ring produced quorum-matching signed receipts for the same deterministic browser-local inference assignment.

Not claimed:

> Collusion is impossible, the browser is hardware-attested, or distributed attention/KV execution happened.

No policy allows fallback models or server providers.

---

## Determinism, admission, and commit-reveal

The ring policy is governed by explicit config lanes:

| Lane | Active id | Purpose |
|------|-----------|---------|
| Determinism | `strict_hash_same_runtime_profile` | Strict token/output hash quorum is valid only inside the same model/runtime/browser/WebGPU/kernel profile bucket. |
| Ring phase | `commit_reveal_v1` | Providers submit `commitmentHash` before reveal. Receipts are rejected until matching reveal evidence exists. |
| Provider admission | `tiered_browser_provider_v1` | New providers are capped, trusted providers earn higher trust, quarantined providers cannot route. |
| State mode | `direct_firestore_projection_v1` | Current production mode stores direct job projections plus isolated receipts, commitments, and reveals. Reputation events are append-only in `pool_events`; `reputation_state` is their derived routing view. |

Provider registration for ring-capable providers must include `runtimeProfile` and `runtimeProfileHash`. The coordinator recomputes the hash and rejects mismatches. Ring scheduling groups compatible runtime profiles and applies diversity rules so one identity/device/network/runtime cluster cannot satisfy quorum alone.

Commitment hash input:

```json
{
  "schema": "reploid.pool.commitment/v1",
  "jobId": "...",
  "assignmentId": "...",
  "ringAttemptId": "...",
  "providerId": "...",
  "outputHash": "sha256:...",
  "tokenIdsHash": "sha256:...",
  "vectorHash": null,
  "sequenceResultHash": null,
  "transcriptHash": "sha256:...",
  "salt": "..."
}
```

The provider submits only `commitmentHash` during the commit phase. After the coordinator opens reveal, the provider submits output/token/transcript hashes plus salt. The server recomputes the commitment and rejects mismatches. A reveal mismatch records a provider penalty and structured assignment-failure record, marks the assignment failed for the current attempt, and re-evaluates quorum. When that mismatch makes quorum impossible, the coordinator immediately attempts a replacement and returns its `assignmentRecovery` summary.

Receipts for ring assignments are accepted only after:

- assignment is current;
- reveal exists;
- reveal matches commitment;
- receipt hashes match reveal hashes;
- `receipt.verification.runtimeProfileHash` matches the assigned provider runtime profile hash.

---

## Coordinator endpoints

| Method | Path | Purpose |
|--------|------|---------|
| `GET` | `/pool/policies` | List policy contracts and launch model |
| `GET` | `/pool/status` | Return safe product status, policy, storage, auth, and trust-language facts |
| `GET` | `/pool/metrics` | Return provider, job, assignment, receipt, audit, and reputation counters for coordinator-authorized callers |
| `GET` | `/pool/deployment/check` | Return deployment readiness facts, trust language, and redacted public metrics |
| `POST` | `/pool/adapters` | Register one publisher-signed adapter publication |
| `GET` | `/pool/adapters` | List non-revoked publications visible to the authenticated caller |
| `GET` | `/pool/adapters/:packHash` | Fetch one non-revoked publication by immutable pack hash |
| `POST` | `/pool/adapters/:packHash/revoke` | Apply the publisher's signed revocation |
| `POST` | `/pool/adapter-canaries` | Register one signed, non-routable adapter runtime canary |
| `GET` | `/pool/adapter-canaries` | List public adapter canary evidence |
| `GET` | `/pool/adapter-canaries/:publicationHash` | Fetch one immutable adapter canary publication |
| `POST` | `/pool/providers/register` | Register provider model, device, availability, and public key |
| `POST` | `/pool/providers/heartbeat` | Refresh provider session state |
| `GET` | `/pool/providers/assignments/next` | Poll next assignment for a provider |
| `POST` | `/pool/jobs` | Submit requester or agent job |
| `GET` | `/pool/jobs/:jobId` | Poll job state |
| `POST` | `/pool/assignments/:assignmentId/commit` | Submit ring assignment commitment hash |
| `POST` | `/pool/assignments/:assignmentId/reveal` | Reveal ring assignment hashes and salt after the commit barrier opens |
| `POST` | `/pool/assignments/:assignmentId/receipt` | Submit provider output plus signed receipt |
| `POST` | `/pool/assignments/:assignmentId/failure` | Report provider execution failure and make the job retryable |
| `POST` | `/pool/receipts/:receiptHash/accept` | Submit requester countersignature and accept or reject result |
| `GET` | `/pool/receipts/:receiptHash` | Fetch receipt artifact for inspection |
| `POST` | `/pool/audits/canary` | Create hidden deterministic canary assignment for a provider |
| `POST` | `/pool/audits/challenge` | Create a delayed deterministic rerun from a prior receipt and its source job |
| `GET` | `/pool/audits/:auditId` | Inspect canary or challenge audit state |
| `GET` | `/pool/points/:userId` | Fetch points ledger events |
| `GET` | `/pool/reputation/:providerId` | Fetch provider reputation state |

---

## Current hosted and peer-room modes

The current hosted mode is `hybrid_p2p_anchor`. In this mode, WebRTC is the primary transit for inference payloads and the browser-ring agreement path. The cloud coordinator is still the bootstrap, policy, receipt, and ledger anchor for hosted diagnostic and API flows. Treat this as a transitional deployment shape, not the final Reploid control plane.

The primary browser-room path used by `/ask` and `/compute` does not create hosted jobs or poll hosted assignments. It uses signed peer intents, signed provider adverts, deterministic local assignment, WebRTC DataChannel input delivery, provider receipts, local receipt agreement, requester countersignature, and signed points/network events. Inputs may be prompts or explicitly public biological sequences. Local rooms use same-origin `BroadcastChannel`. Remote rooms can use the optional `/pool/peer/rooms/:roomId/messages` metadata relay for signed room envelopes and WebRTC signaling. The relay does not create jobs, assign providers, decide quorum, mutate reputation, or carry input/output/full receipt/model payloads.

| Layer | Owner |
|-------|-------|
| Job id, assignment hash, policy, model identity | Browser-room requester locally, cloud coordinator for hosted compatibility |
| SDP/ICE rendezvous metadata | BroadcastChannel locally, optional peer-room metadata relay remotely |
| Prompt or public biological-sequence payload | WebRTC DataChannel |
| Output payload | WebRTC DataChannel |
| Full receipt payload | WebRTC DataChannel or content-addressed off-cloud storage |
| Provider-to-provider ring payloads | WebRTC DataChannel |
| Quorum agreement transcript | Browser ring over WebRTC; hosted flow can anchor hashes in cloud |
| Receipt hash, agreement hash, requester acceptance, ledger mutation | Browser-room signed events; cloud coordinator for hosted compatibility |
| Points and reputation | Deterministic browser-room reducer; cloud coordinator for hosted compatibility |

Peer-room relay messages are metadata only. Prompts, biological sequences, outputs, token streams, full receipts, model shards, and ring payloads should not be sent through discovery or relay endpoints. Direct peer connection uses STUN where possible. TURN is a fallback for restrictive NATs and should be treated as paid bandwidth risk.

Browser modules:

```javascript
import { createSignalingChannel } from './pool/p2p-signaling.js';
import { createP2PRequesterTransport, createP2PProviderTransport } from './pool/p2p-transport.js';
import { createPromptPayload, createExecutionResultPayload, createReceiptPayload } from './pool/p2p-payload.js';
import { createPeerControlPlane, buildPeerAssignmentPlan } from './pool/peer-control-plane.js';
import { createPeerProviderNode, runPeerJob } from './pool/peer-room.js';
import { createPeerRoomBusFactory } from './pool/peer-rendezvous.js';
import { createAdapterRegistry, acquireAdapterForAssignment } from './pool/adapter-registry.js';
```

WebRTC negotiation for room peers travels as `webrtc-signal` envelopes on the peer-room relay (or BroadcastChannel locally); versioned prompt/output/receipt envelopes go only through the DataChannel transport. Public and private discovery uses the single WebSocket signaling core (`server/swarm-protocol.js`). The former assignment-bound `/pool/signaling/sessions` HTTP routes had no browser-tab or Node-server caller and were removed in November 2026.

In the current hosted mode, the cloud remains authoritative for abuse gates, policy admission, receipt anchoring, requester acceptance, points, reputation, and canary policy. It should not carry the main inference payload or decide model-result agreement by itself. WebRTC DataChannel is the main transit. For ring policies, browser providers exchange commit/reveal and receipt payloads over WebRTC, reach agreement on matching output and token hashes, then anchor the resulting receipt and agreement hashes through the coordinator.

## Target decentralized control plane

The target Reploid control plane is also peer-to-peer. The coordinator should disappear from the normal path. Any server should be optional bootstrap, public anchor, or compatibility bridge.

The browser implementation starts in `shared/pool/peer-control-plane.js`, `shared/pool/peer-room.js`, and `apps/poolday/pool/peer-rendezvous.js`. The control-plane module defines signed peer messages, workload-specific input validation, deterministic peer assignment planning, receipt agreement, signed ledger events, DataChannel-compatible peer buses, and deterministic points/network reducers. The peer room module wires the visible `/ask` and `/compute` paths through signed peer intents, provider adverts, WebRTC signaling, DataChannel input delivery, multi-provider receipt return, quorum agreement, requester countersignature, and ledger-event gossip without hosted job creation or hosted assignment polling. The rendezvous module supplies local BroadcastChannel rooms, in-memory test rooms, shareable invite URLs, and optional metadata relay buses.

| Layer | Target owner |
|-------|--------------|
| Peer identity | Local signing keys plus optional external identity attestations |
| Peer discovery | WebRTC peer graph with optional bootstrap rendezvous |
| Provider capability advertisement | Signed peer messages over WebRTC |
| Job intent | Signed requester or agent intent gossiped over WebRTC |
| Assignment selection | Deterministic local protocol from intent hash, provider adverts, policy, model identity, runtime profile, and reputation evidence |
| Prompt or explicitly public sequence payload | WebRTC DataChannel |
| Output payload | WebRTC DataChannel |
| Commit/reveal payloads | WebRTC DataChannel |
| Quorum agreement | Browser ring consensus over WebRTC |
| Receipt acceptance | Requester or agent countersignature over WebRTC |
| Points and reputation | Replicated receipt/event log with deterministic reducers |
| Public anchoring | Optional hash publication, not control-plane authority |

The destination flow is: requester signs an intent, peers route it, eligible providers self-select through the policy protocol, providers exchange commits and reveals, the ring reaches agreement, the requester countersigns the accepted receipt set, and peers gossip the resulting receipt and reputation events. Servers can help peers find each other, but they should not be required to create jobs, assign providers, decide consensus, or mutate reputation.

Requester and provider clients expose the peer lane directly:

```javascript
const intent = await requester.createPeerJobIntent({ prompt, policyId, modelRequirements });
const advert = await provider.createPeerProviderAdvert();
const plan = await buildPeerAssignmentPlan({ jobIntent: intent.intent, providerAdverts: [advert] });
const promptPayload = await requester.createPeerPromptPayload({ assignment: plan.assignment, prompt: intent.prompt });
const result = await provider.executePeerAssignment(plan.assignment, { promptPayload });
```

The visible browser routes use the room wrapper:

```javascript
const providerNode = createPeerProviderNode({ roomId, providerClient });
await providerNode.start({ models });

const result = await runPeerJob({ roomId, requesterClient, prompt, modelRequirements });
```

## SDK calls

```javascript
const sdk = createPoolSdk(); // Sends Firebase bearer tokens automatically when available.

await sdk.policies();
await sdk.status();
await sdk.metrics();
await sdk.deploymentCheck();
await sdk.submitJob(request);
await sdk.pollJob(jobId);
await sdk.getReceipt(receiptHash);
await sdk.acceptReceipt(receiptHash, acceptance);
await sdk.createCanaryAudit(payload);
await sdk.reputation(providerId);

const provider = createProviderClient();
await provider.runWorkerStep();
```

Requester and agent clients sign acceptance payloads with browser-generated ECDSA keys. Provider clients sign pool receipts with browser-generated ECDSA keys.

---


## Browser identity

Pool browser clients use `shared/pool/identity.js`. The browser SDK sends a Firebase bearer token when Firebase Auth is available. The identity module calls `shared/pool/firebase-auth.js`, which can bootstrap Firebase Auth from Firebase Hosting `/__/firebase/init.json` or from an injected config.


Browser Firebase configuration options:

```javascript
window.REPLOID_POOL_FIREBASE_CONFIG = { /* Firebase web app config */ };
window.REPLOID_FIREBASE_APP_MODULE_URL = 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
window.REPLOID_FIREBASE_AUTH_MODULE_URL = 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';
```

On Firebase Hosting, `/__/firebase/init.json` can provide the config without injecting `REPLOID_POOL_FIREBASE_CONFIG`. Deployments may override module URLs to pin a reviewed Firebase Web SDK version.

Identity resolution order:

1. Firebase anonymous auth, when a compatible Firebase Auth object is present on `window.REPLOID_FIREBASE_AUTH`, `window.REPLOID_POOL_FIREBASE_AUTH`, or the Firebase compat `window.firebase.auth()` surface.
2. Local anonymous identity stored in `localStorage`.

Role ids are derived per mode:

- `requester_<uid>`
- `provider_<uid>`
- `agent_<uid>`

Each role also gets a persisted ECDSA signing keypair in local browser storage. Providers use it to sign receipts. Requesters and agents use it to countersign acceptance or rejection. This is browser-local key persistence, not hardware-backed attestation.

Server auth configuration:

```bash
POOL_VERIFY_FIREBASE_AUTH=true
POOL_REQUIRE_FIREBASE_AUTH=true
```

`POOL_VERIFY_FIREBASE_AUTH=true` verifies bearer tokens when supplied. `POOL_REQUIRE_FIREBASE_AUTH=true` rejects unauthenticated pool requests. Firestore mode also forces Firebase-authenticated access for all non-readiness pool routes even if `POOL_REQUIRE_FIREBASE_AUTH` is missing.

When a Firebase token is verified, the coordinator binds the UID to role ids. A user with UID `abc` can act as `requester_abc`, `agent_abc`, or `provider_abc` only. Provider registration, provider heartbeat, assignment polling, job submission, job polling, receipt submission, receipt acceptance, authenticated receipt lookup, points lookup, and audit lookup enforce this binding.

Canary creation is coordinator-controlled by default. Browser-created canaries require an explicit development flag:

```bash
POOL_ALLOW_BROWSER_CANARY_CREATE=true
```

Production canary creation should use a Firebase custom claim such as `poolCoordinator: true`, `coordinator: true`, or `admin: true`.
Delayed challenge reruns use the same authorization boundary and bind the new audit to the source receipt hash, source job, prompt, generation config, model requirement, expected output hash, and expected token hash when token ids are available.



## Provider tab lifecycle

The provider tab does not need Node or Bun. Browser providers use `/compute`.

Primary peer provider flow:

1. Load the Doppler model through the browser WebGPU runtime.
2. Publish or cache any governed adapter metadata and verified bytes the provider will advertise.
3. Build a browser runtime profile from WebGPU adapter data, browser hints, Doppler runtime/backend, model identity, and shader/kernel profile hints.
4. Create a signed provider advert that binds model identity, available adapter packs, runtime profile hash, availability, public key, and accepted policies.
5. Listen in a peer room for signed requester intents.
6. Accept a matching session, verify requester adapter approval, acquire missing adapter bytes, activate the exact pack through Doppler, receive the prompt over DataChannel, verify prompt hash and model identity, execute locally, return a signed receipt over DataChannel, and record local activity.
7. Receive requester acceptance over DataChannel.

The provider client still exposes `runWorkerStep()` for the hosted diagnostic loop. It accepts an assignment-bound WebRTC input payload for sequence work, then performs coordinator commit, reveal, and receipt submission. Manual controls under `/compute` can register, heartbeat, poll, execute, inspect points, and inspect reputation against the coordinator. Those controls are compatibility and operations tools, not the primary user path.

## Provider device evidence

Provider registration includes a `runtimeProfile` and `runtimeProfileHash`. The hash is the scheduler-facing grouping key for deterministic/homogeneous routing; the profile remains browser-provided evidence and is not hardware attestation.

Runtime profile fields include:

- `profileVersion`
- browser user agent, platform, brand hints, language, and configured browser hint
- WebGPU adapter vendor, architecture, device, description, features, and selected limits
- Doppler runtime, backend, public API surface, shader profile, kernel profile, and determinism profile hint
- launch model id, model hash, manifest hash, context length, and quantization

Provider registration also includes WebGPU device evidence when the browser exposes it:

- `hasWebGPU`
- `adapterInfo`
- `features`
- `limits`
- `hasF16`
- `hasSubgroups`
- `maxBufferSize`
- `probeStatus`

This evidence is stored in provider registration and the assigned `runtimeProfileHash` is copied into `receipt.verification.runtimeProfileHash`. It describes the claimed browser runtime environment. It is not hardware attestation.

## Browser commit/reveal consumption

Lane B does not define commit/reveal authority. It consumes coordinator routes:

```text
POST /pool/assignments/:assignmentId/commit
POST /pool/assignments/:assignmentId/reveal
POST /pool/assignments/:assignmentId/receipt
```

Provider execution computes the output privately, signs the receipt payload, builds the server-compatible commitment hash over assignment id, job id, ring attempt id, provider id, output hash, token ids hash, transcript hash, and salt, then submits that commitment. The browser commitment envelope also carries policy id, assignment attempt id, and receipt hash metadata for inspection, but those fields are not part of the canonical commitment hash. If the coordinator opens reveal, the browser submits the reveal payload containing the salt, raw output artifact, token ids, transcript, and signed receipt. Receipt submission follows reveal. If a coordinator has not yet implemented commit/reveal and the assignment does not mark it required, the browser records the unsupported phase and continues through the current receipt route for backwards compatibility.

After a supported commitment, both optional and required modes wait for an open
coordinator gate. `ringPhaseProtocols.protocols.commit_reveal_v1.revealWait` owns
`pollIntervalMs` (250) and `maxWaitMs` (60000). The assignment expiry can shorten
that wait. Polling and pending responses stop on the caller's abort signal or
the deadline; late responses cannot submit a reveal. A wait timeout does not
attribute a computation fault to the provider. The bounded provider history
records each observed phase, poll number and deadline. The deterministic delayed
gate, stalled poll and cancellation regressions live in
`tests/unit/pool-browser-lane-b.test.js`.

## Receipt verification

The server verifier checks:

- Receipt version and trust tier
- Assignment, job, requester, provider, and policy ids
- Active assignment status before receipt submission
- Exact model id, model hash, manifest hash, runtime, and backend
- Separate receipt runtime/backend identity
- Stored prompt hash and submitted input hash
- Stored generation config hash and submitted generation config hash
- Output text hash
- Token id hash when token ids are supplied
- Transcript hash
- Provider signature
- Requester acceptance signature before points are awarded
- One final requester decision per job before ledger or reputation mutation
- Canary id when an assignment is an audit
- Redundancy group size when a policy requires agreement
- Ring attempt id when a policy uses a ring commitment
- Runtime profile hash when a policy requires homogeneous runtime buckets
- Commitment and reveal evidence when a policy uses commit-reveal
- Exact active adapter pack and publication identity when an adapter is requested
- Requester-signed adapter-use approval bound to the prompt and base model
- Verified cache, peer, or origin acquisition evidence for the adapter bytes

The browser SDK can also verify fetched receipt records locally using the provider public key and submitted output/token/transcript artifact.

---

## Points and reputation

Points are awarded only after:

- Provider receipt passes server verification
- Requester countersigns acceptance
- The selected policy has reached its final state
- The accepted result does not exceed the job's optional `maxPointSpend`

Accepted work creates provider `points_awarded` events and a requester or agent `points_spent` event. For redundant agreement and ring quorum, acceptance is blocked until there is a final matching receipt set. In the browser-room path, `buildPeerReceiptAgreement()` forms the accepted set and `createPeerLedgerEvents()` signs provider credit, requester debit, and reputation events that peers can reduce deterministically. In hosted compatibility mode, the coordinator performs the same acceptance gate and ledger projection. Ring quorum uses `ring_quorum_receipt_accepted` and `ring_quorum_receipt_spend` ledger reasons instead of redundant-agreement reasons.

Reputation records:

- Accepted receipts
- Rejected receipts
- Timeouts
- Canary pass/fail counts
- Challenge pass/fail counts
- Routing block state
- Quarantine reason

Hosted reputation is sourced from append-only `pool_events` entries and replayed through the versioned deterministic reducer. `reputation_state` is a rebuildable projection used by the scheduler. Existing direct projections are migrated once through a `reputation_seed` event before the next reputation event is appended. Stable event ids make retry replay idempotent.

Identity violations and unresolved canary or challenge failures block routing.

Penalty ledger events are recorded with `eventType: "points_penalized"` for:

- `receipt_rejected`
- `assignment_timeout`
- `canary_failed`
- `challenge_failed`
- `redundant_agreement_mismatch`
- `ring_quorum_mismatch`

Repeated invalid receipts or attributable assignment timeouts set `routingBlocked` in reputation state. Model, manifest, runtime, or backend identity violations block routing immediately. Canary and challenge quarantine is derived from unresolved failure balance, not event arrival order: a matching class of passing coordinator-issued audit resolves one failure while excess failures remain blocked.

---


## Firebase Hosting routing

Firebase Hosting serves the browser product from `self/`.

Product routes rewrite to `/index.html`:

- `/`
- `/ask`
- `/compute`
- `/records`
- `/history`
- `/network`
- `/zero`
- `/x`

The `/pool` namespace is split:

- Static browser modules such as `/pool/sdk.js` and `/pool/provider-client.js` are served from `shared/pool/` and `apps/poolday/pool/`.
- API paths such as `/pool/jobs`, `/pool/receipts/**`, and `/pool/providers/**` are served by the `reploid-api` Cloudflare Worker at `apiOrigin` (until 2026-11-30 they rewrote to the Cloud Run service `reploid-pool`).

Do not add a broad `/pool/**` backend rewrite. It would capture the browser module files and break the app shell.

Firestore rules are deny-by-default because browser clients use the coordinator API, not direct Firestore reads or writes. The Firestore index file declares the compound `assignments(providerId, status, createdAt, assignmentId)` query used by provider polling. It preserves the same deterministic dispatch order as the memory adapter.

Cloud Run service requirements for `reploid-pool`:

```bash
PORT=8080
POOL_BACKEND_ONLY=true
POOL_STORE=firestore
POOL_VERIFY_FIREBASE_AUTH=true
POOL_REQUIRE_FIREBASE_AUTH=true
```

The container entrypoint is `node server/proxy.js`. The Dockerfile installs production dependencies with optional dependencies so `firebase-admin` is available when Firestore and Firebase Auth are enabled.

## Firebase store

Local development can use the in-memory store. Production deployment checks require both Firestore storage and Firebase Auth verification. Firebase deployments can select Firestore with:

```bash
POOL_STORE=firestore
```

When `POOL_STORE=firestore` is set, the server must initialize Firebase Admin and Firestore successfully. It does not fall back to memory in explicit Firestore mode. The Firestore adapter identifies itself as `firestore` for `/pool/deployment/check`. The check returns `ok: true` only when Firestore and Firebase auth verification are configured. The checked-in Firestore indexes target unprefixed collection names; if `POOL_FIRESTORE_PREFIX` is used, deploy matching prefixed indexes. The adapter uses these collections:

- `providers`
- `provider_sessions`
- `jobs`
- `assignments`
- `receipts`
- `receipt_acceptances`
- `commitment_events`
- `reveal_events`
- `pool_events`
- `adapter_publications`
- `adapter_canary_publications`
- `points_ledger`
- `reputation_state`
- `audit_challenges`

---

## Doppler boundary

Poolday must not deep-import Doppler internals for the pool product. The browser runtime adapter loads through the public Doppler facade and calls the workload's public `generate`, `embed`, or `encodeSequence` method on the loaded handle.

Firebase Hosting serves the app as browser ES modules. A hosted deployment must provide Doppler through a browser-resolvable public module URL or an attached public module/handle, and must provide a browser-resolvable Doppler WGSL kernel base URL for runtime shader fetches. Supported globals are `window.REPLOID_DOPPLER_MODULE_URL`, `window.REPLOID_DOPPLER_MODULE_URLS`, `window.REPLOID_DOPPLER_MODULE`, `window.REPLOID_DOPPLER_KERNEL_BASE_URL`, `window.REPLOID_DOPPLER_LOAD_OPTIONS`, and `window.REPLOID_POOL_ATTACH_DOPPLER_HANDLE(handle, model, runtimeInfo)`. Bare package imports are only a fallback for bundled or import-map deployments.

The adapter supports both public Doppler text call shapes: `generate(prompt, options)` / `generateText(prompt, options)` and object-style provider calls using `{ prompt, samplingOptions }`. Embedding uses `embed` or `embedText`. Biological sequence work uses `encodeSequence(sequence, options)`. Pool policy names stay product-owned; only the adapter maps them to Doppler options.

If the public Doppler handle does not expose token ids, Poolday records the missing evidence as a warning and still binds the available output artifact. Stronger token-level verification needs a narrow public Doppler export.

---

Coordinator claims bypass role-bound record reads for audits, metrics, and operational inspection. Supported claims are `poolCoordinator: true`, `coordinator: true`, or `admin: true`.

---

## Production readiness contract

Cloud Run environment:

```bash
POOL_STORE=firestore
POOL_VERIFY_FIREBASE_AUTH=true
POOL_REQUIRE_FIREBASE_AUTH=true
POOL_BACKEND_ONLY=true
POOL_JSON_LIMIT=512kb
REPLOID_ADAPTER_GCS_SIGNED_URLS=true
REPLOID_ADAPTER_SIGNED_URL_TTL_MS=300000
```

Hosted production requires:

- Cloud Run backend with `POOL_BACKEND_ONLY=true`.
- Firestore store with Firebase Admin credentials.
- Firebase Auth token verification configured.
- Auth required for all non-discovery pool routes.
- Firestore rules denying direct client access to pool collections.
- Firebase Hosting rewrites for every `/pool/*` API route, including `/pool/peer/**`.
- Firebase Hosting rewrites for `/pool/adapters` and `/pool/adapters/**` without capturing browser modules under `/pool/*.js`.
- Commit-reveal store methods for `commitment_events` and `reveal_events`.
- Signaling messages restricted to WebRTC metadata types: `offer`, `answer`, `ice-candidate`, `close`, and `ping`.
- Offloaded model artifact base configured in the browser as `window.REPLOID_POOL_MODEL_BASE_URL`.
- Doppler module and WGSL kernel base configured in the browser as `window.REPLOID_DOPPLER_MODULE_URL` and `window.REPLOID_DOPPLER_KERNEL_BASE_URL`.
- Model artifact URLs content-addressed by model id and manifest hash.
- Private adapter objects pinned by GCS generation, with uniform bucket-level
  access and public access prevention.
- Coordinator service account able to sign short-lived reads for exact adapter
  object generations.

`/pool/deployment/check` must return `ok: true` before public traffic. The readiness check requires Firestore storage, Firebase Auth verification, auth-required pool routes, offloaded model artifact base, Doppler module URL, Doppler WGSL kernel base URL, hybrid P2P signaling, commit-reveal store support, a 40-character source revision, and a commit-tagged coordinator image. It computes a deterministic runtime bundle hash over `server/`, `self/`, the Dockerfile, and locked package inputs. It also reports the Cloud Run platform revision and the append-only `pool_events` source used by the reputation reducer.

Local production verification:

```bash
npm run verify:pool
```

The verifier checks config validity, Firebase rewrites, Firestore indexes, Cloud Run env, required deployment values, forbidden trust language, and optional deployed readiness when `REPLOID_POOL_DEPLOYMENT_URL` or `--url` is supplied. With `--url` or `--verify-artifact`, it also fetches the launch manifest and checks the manifest hash, model identity, package shape, and required Doppler execution fields. Use `--allow-placeholders` only for local dry runs before replacing deployment values.

Browser smoke after deployment:

```bash
REPLOID_POOL_SMOKE_URL=https://<hosting-domain> npm run smoke:pool
```

Local route and peer-flow smoke:

```bash
REPLOID_POOL_SMOKE_ALLOW_LOCAL=1 npm run smoke:pool -- http://127.0.0.1:8000
```

The smoke script opens `/`, `/ask`, `/compute`, `/records`, `/history`, `/network`, and `/zero`, proves a browser-room worker/requester flow, then checks `/pool/deployment/check` from the browser context. Local mode requires the deployment check route to respond with config identity. Deployed mode requires production readiness.

The standard smoke injects a deterministic runtime and proves route and protocol wiring; it is not evidence that Doppler executed the published model. The release gate requires both that synthetic smoke and a real browser inference:

```bash
npm run verify:pool:release -- --url https://<hosting-domain> --channel=chrome
```

The release gate first requires the deployed `/pool/deployment/check` version,
config hash, source revision, commit-tagged image, platform revision, and runtime
bundle hash to match the local clean checkout. It separately verifies every
Firebase browser-bundle byte. It then runs production/deployment
verification, the synthetic browser peer flow, and actual Doppler WebGPU
generation through provider advert, requester intent, signed receipt, agreement,
and requester acceptance. Any missing phase or identity mismatch fails the
release.

---

## Config as code invariant

The pool must not claim behavior that is not declared in config.

Canonical config lives in:

| File | Role |
|------|------|
| `shared/pool/pool-config.json` | Product-owned source of truth for model identity, policies, trust tiers, transport modes, evidence requirements, ledger reasons, forbidden claims, and deployment readiness requirements. |
| `shared/pool/config.js` | Browser helper module that consumes the canonical JSON contract. |
| `server/pool/config.js` | Server helper module that consumes the canonical JSON contract and exposes the config hash. |
| `deploy/env.production.json` | Deployment-owned source of truth for Cloud Run env and browser artifact base requirements. |

Rules:

- If a trust tier is not declared in `pool-config.json`, the UI, verifier, scheduler, and docs must not claim it.
- If a policy is not declared in `pool-config.json`, the coordinator must not route it.
- If a ledger reason is not declared in `pool-config.json`, points and reputation code must not emit it.
- If a transport mode is not declared in `pool-config.json`, the product must not advertise it.
- If a signal type is not declared in the active transport config, the signaling endpoint must reject it.
- If model identity is not declared in `pool-config.json`, providers must not register it as the launch model.
- Receipts and requester acceptances bind `policyConfigVersion` and `policyConfigHash` so disputes can inspect the active policy/evidence contract.

`/pool/config`, `/pool/policies`, `/pool/status`, and `/pool/deployment/check` expose the active config version/hash. Tests assert browser/server config alignment, trust tier declarations, transport limits, ledger reasons, commit-reveal enforcement, runtime profile binding, stale attempt isolation, and launch model identity.

---

## Production retrospective

Lane B now has a browser product shape instead of only protocol notes. The provider tab can load a Doppler runtime through hosted-browser-safe module paths, extract runtime evidence, create signed provider adverts, accept peer-room work, run generation locally, return signed receipts over WebRTC, and consume requester/agent acceptance plus signed ledger events. The hosted diagnostic lane can still register model identity and runtime profile hash, claim coordinator assignments, submit commit/reveal payloads, then submit signed receipts.

The design rule is that browser product code stays subordinate to canonical config, not to coordinator-owned jobs. The browser does not invent trust rules. Peer-first routes consume `pool-config.json`, signed peer messages, deterministic assignment planning, receipt agreement, and deterministic reducers. Hosted compatibility routes consume `/pool/config`, `/pool/policies`, assignment contracts, commit/reveal routes, receipt routes, and signaling routes.

Runtime profile binding is required correctness. The verifier expects `receipt.verification.runtimeProfileHash`, and browser receipts carry it. Without that field, a provider could register one runtime profile but submit receipts that do not bind to it.

Requester and agent acceptance bind the same agreement summary shape as the server: accepted receipt set, policy config version/hash, provider point split, point spend, and agreement hash. That makes requester countersignatures bind the economic effect, not merely one receipt hash.

WebRTC is the intended main transit and browser-ring consensus path. In the current hosted mode, cloud signaling carries only WebRTC metadata. Prompt, output, token, and full receipt envelopes move through DataChannel after the configured gates. For ring jobs, reveal-gated payload sessions protect against copycat peers seeing outputs before they have anchored commitments.

The UI now surfaces product evidence summaries: status, trust tier, agreement state, spend, runtime hash, output hash, token hash, verifier result, local peer ledger projection, and raw JSON for diagnostics.

The current hosted production line is:

1. Keep config as code in `shared/pool/pool-config.json`.
2. Keep cloud authority for hosted diagnostic identity, policy, assignments, receipt anchoring, acceptance, points, and reputation.
3. Keep model artifacts offloaded and content-addressed.
4. Keep WebRTC as the primary prompt/output/receipt transit and ring consensus path.
5. Keep browser providers exact-model, runtime-profile-bound, commit-reveal-gated, and reputation-governed.

The target production line is:

1. Keep signed peer messages as the control-plane primitive.
2. Keep WebRTC as both control-plane gossip and data-plane transit.
3. Keep assignment selection deterministic and locally verifiable.
4. Keep receipt, agreement, points, and reputation reducers deterministic across peers.
5. Keep servers optional: metadata relay, bridge, archive, or public anchor only.

---

*Last updated: August 2026*
