# Reploid: concepts and code

Reploid coordinates work across computers. Doppler runs models on each executing
computer. WebRTC carries peer messages; WebGPU submits local GPU work.

Read these three views in order: [overview](#1-overview),
[one request](#2-one-request), [record keeping](#3-record-keeping).

## 1. Overview

| Name | Plain job | Where it lives |
| --- | --- | --- |
| Reploid product | The interface for asking, contributing and inspecting computers | [`apps/poolday/`](../apps/poolday) |
| Reploid library | Conversations, discovery, placement, permissions and work records | [`packages/reploid/src/`](../packages/reploid/src) |
| Doppler | Load the exact model and execute its computations | [Doppler repository](https://github.com/clocksmith/doppler) |
| WebRTC | Peer connections and data channels | Platform API, used by Reploid's [`transport/`](../packages/reploid/src/transport) |
| WebGPU | GPU commands, buffers and compute execution | Platform API, used by Doppler |

```mermaid
flowchart LR
  subgraph A[Computer A]
    RA[Reploid] --> DA[Doppler] --> GA[WebGPU: local GPU]
  end
  subgraph B[Computer B]
    RB[Reploid] --> DB[Doppler] --> GB[WebGPU: local GPU]
  end
  RA <-->|WebRTC: peer messages| RB
```

Only executing computers need a model runtime. A requester can use a prepared
remote model without downloading its weights. WebRTC does not join the GPUs into
shared memory. Signaling and service APIs also use HTTP/WebSocket paths, so
Reploid's responsibility extends beyond WebRTC calls.

### The two forms

Reploid runs in exactly two forms. The rule, with the owner's words and date, is
in [INTENT](../INTENT.md#invariants).

| Form | What it is | Other names in code and older text | Source |
| --- | --- | --- | --- |
| Browser tab | A Reploid page open in a browser: replo.id, or the same pages served from a checkout. | browser host, browser application, browser participant | [`apps/poolday/`](../apps/poolday), [`self/`](../self) |
| Node server | A Node 22.13+ process started from the npm package or a checkout. | native host, native participant, native contributor, native process | [`server/`](../server) |

Nothing else is a form. Each of these belongs to one of the two, or serves both:

| Thing | Where it belongs |
| --- | --- |
| Command line (`npx reploid models`, `ask`, `serve`) | Commands of the Node server ([guide](native-participant.md)). |
| HTTP API (`/v1/chat/completions`, `/v1/responses`, `/v1/messages`) | Served by a Node server. |
| Hosted services: Firebase Hosting (the static site) and the Cloudflare Workers `reploid-swarm` (signaling, TURN credentials), `reploid-api` (the hosted API), `reploid-ledger` and `reploid-fleet-api` (public HTTPS fronts for a ledger and for a Node server's HTTP API) | Services the two forms use ([deploy guide](../deploy/README.md), [Cloudflare map](../server/cloudflare/CATSCAN.md)). None is a form. Inference runs on the selected peers. |
| Search extension ([`extensions/web-search/`](../extensions/web-search)) | A helper for the browser tab. |
| A page that a Node server opens, such as [contributor search](native-participant.md#contributor-browser-search) | A browser tab. The process that opened it is a Node server. |
| Zero and X | Agent workspaces served to a browser tab. |
| [Reploid Daily](daily-game.md) | A game run by a Node server (`npm run daily`) and played in a browser tab. |

In code and file names, `native` means the Node server, as in
`server/native-participant.js`. Dated reports and evidence keep the names they
were written with.

**Poolday** is the internal name for Reploid's product code in `apps/poolday`. That
code includes:
- the replo.id interface (`ui/`)
- the browser tab's host, which serves and contributes (`host/`)
- the peer pool that moves authorized data (`pool/`)

It is not a separate product. The site and public docs call the product Reploid.
This is the one definition. Other documents that use the name mean this.

**Zero** and **X** name the separate agent workspaces in `self/`.

## 2. One request

This shows a completed whole-model request with a signed receipt. Each retry is
a new attempt. Split-model execution has its own
[technical sequence](open-mesh-architecture.md#preparation-and-the-generation-loop).

```mermaid
sequenceDiagram
  participant R as Requester: Reploid
  participant S as Supplier: Reploid
  participant D as Supplier: Doppler
  R->>S: Discover available model and capacity
  S-->>R: Offer exact model and readiness
  R->>R: Choose supplier and authorize recipients
  R->>S: Send request under those permissions
  S->>S: Check bindings and admit capacity
  S->>D: Execute model
  D-->>S: Stream output
  S-->>R: Stream answer
  D-->>S: Completion measurements
  S-->>R: Signed receipt
  R->>R: Verify result and receipt
  R-->>S: Countersigned receipt
  R->>R: Save answer and receipt
```

Owners: [chat execution](../apps/poolday/host/chat-execution.js),
[peer execution and receipt exchange](../packages/reploid/src/mesh/peer-generation.js),
[saved conversations](../apps/poolday/host/chat-session.js),
[Doppler runtime bridge](../shared/infrastructure/doppler-runtime-service.js).
This is the successful path; interruption retains partial output and unresolved
cleanup or settlement stays visible. It does not promise persistence before
acknowledgment; that ordering is part of the record-keeping proposal below.

## 3. Record keeping

Solid arrows show existing code paths, not deployment qualification. Dashed
arrows and nodes marked proposed describe the [mesh record-keeping design](mesh-records.md).
Archive transfers would carry authorized, encrypted evidence.
The credit path applies to an enrolled private fleet; exchanging public usage
receipts does not automatically create credits or debt.

```mermaid
flowchart LR
  R[Requester: answer and receipt] <-->|Signed receipt and acknowledgment| S[Supplier: execution evidence]
  R --> C[Private-fleet credit ledger]
  S --> C
  R -.-> M[Authorized archive peers: proposed]
  S -.-> M
  C -.->|Signed journal export: proposed| M
  M -.-> V[Independent replay and device/model summaries: proposed]
```

Owners: [signed receipt primitives](../packages/reploid/src/artifacts/receipt.js),
[native recovery journal](../server/native-generation-journal.js),
[credit evidence verification](../server/fleet/credit-evidence.js),
[credit admission and settlement](../server/fleet/credits.js).
Peer replication and independently replayed summaries remain proposed. The
current [browser counters](../apps/poolday/host/contribution-history.js) summarize
retained local records; they are not a mesh-wide audited total.

## Terms used in code

| Term | Meaning |
| --- | --- |
| Computer | A physical device, and the only word the product's visible copy uses for the machine that answers (owner decision 2026-12-11). A name or signing key alone does not prove unique hardware. |
| Participant | A software instance using an identity on the network. One computer can run several. |
| Host | The browser tab or Node server (the [two forms](#the-two-forms)) supplying policy, credentials, storage and runtime access to the library. Code names the two hosts `browser` and `native`. |
| Requester / supplier | Roles: request work / offer capacity or files. A computer can do both. |
| Mesh | The participating network, with each peer's observed connections and offers. |
| Model / artifact | A model name identifies a model; an artifact identity pins the deployed weights and associated configuration. Different quantizations are different artifacts. |
| Resident | A prepared model or model partition held by a runtime for reuse. |
| Replica | Another complete copy serving independent requests. |
| Partition | A complementary portion of one model computation, executed as part of a complete route. |
| Piece | A verified chunk of stored model data. Owning pieces does not establish executable capacity. |
| Attempt | One identified execution of a request. A retry creates a new attempt. |
| Receipt | Signed evidence bound to identified work. What it establishes depends on its schema, signatures and acknowledgments. |
| Supplied / consumed tokens | Recorded output produced / used, with the stated model, period and evidence coverage. |
| Service credits | Accounted exchange balances, including policy-bounded debt in the private fleet. Token counters alone do not issue credits. |

Use **pieces** for stored bytes, **partitions** for split computation, and
**replicas** for complete copies. The word "sharding" needs one of those meanings
specified. Serialized `Pack`, `AdapterPack` and `Capsule` names retain their own
versioned contracts; a loaded model is not automatically a qualified signed Capsule.
Detailed [earning vocabulary](open-mesh-architecture.md#earning-vocabulary) remains
defined with its owning contracts.

## Where to make a change

| Job | Start here |
| --- | --- |
| Product interface | [`apps/poolday/ui/pool-home/`](../apps/poolday/ui/pool-home) |
| Compose the browser tab's application | [`product-session.js`](../apps/poolday/host/product-session.js) |
| Conversation lifecycle and execution routing | [`chat-session.js`](../apps/poolday/host/chat-session.js), [`chat-execution.js`](../apps/poolday/host/chat-execution.js), reusable [`chat/`](../packages/reploid/src/chat) |
| Peer discovery and execution coordination | [`mesh/`](../packages/reploid/src/mesh), the browser tab's [`work-swarm.js`](../apps/poolday/host/work-swarm.js) |
| Peer connections and delivery | [`transport/`](../packages/reploid/src/transport) |
| Connect Reploid to Doppler | [`doppler-runtime-service.js`](../shared/infrastructure/doppler-runtime-service.js), product [`providers/`](../apps/poolday/providers) |
| Node server participation and private-fleet accounting | [`native-participant.js`](../server/native-participant.js), [`server/fleet/`](../server/fleet) |
| Model arithmetic and GPU kernels | [Doppler source](https://github.com/clocksmith/doppler/tree/main/src) |
| Zero/X agent substrate | [`self/`](../self), [agent architecture](system-architecture.md) |

The product lives in `apps/poolday/`; the reusable library lives in
`packages/reploid/`. `shared/vendor/` contains generated dependency copies, not an
additional implementation to edit. Hosted paths such as `/host/` and `/pool/`
can map to product files through the [served-tree ownership map](ownership-inventory.md).
Use the source owner's nearest `AGENTS.md` for local instructions. CATSCAN maps
are optional references for ownership and known traps; update them when the
architecture changes.

For complete execution flows, use the [architecture diagrams](open-mesh-architecture.md#technical-diagrams).
For proposed receipt replication, use [mesh record keeping](mesh-records.md);
that design is not a statement that replication is deployed.
