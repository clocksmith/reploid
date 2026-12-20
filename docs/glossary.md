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

**Zero** and **X** are research workspace surfaces in `self/`. Zero is the base
agent; X adds optional upgrades. See [architecture vocabulary](#architecture-vocabulary).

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

## Architecture vocabulary

A single thing can have several descriptions, but the descriptions answer
different questions. Poolday is a product surface, browser tab is a form,
`@reploid/core` is a package, and split inference is a capability. None of
those names tells you what a particular caller is allowed to do.

| Term | Use it for | Reploid example |
| --- | --- | --- |
| **Node** | A boundary of ownership with a contract and explicit dependencies. A node can share a process or repository with others; it is not necessarily deployed alone. | Doppler owns model computation. Reploid owns placement and execution lifecycle. Neither reaches into the other's private state. |
| **Module** | A code unit with a defined interface and dependencies. A module can be internal, exported, or registered in a runtime. Its existence grants no permission. | `AgentLoop` is a module in the [runtime registry](../self/config/module-registry.json); it is not an app or a plugin. |
| **Package** | A versioned distribution of modules with declared public entry points. A path that happens to resolve is not public API. | `@reploid/core` and `dopplerx` have package exports. The generated copy under `shared/vendor/` is not another owner. |
| **Surface** | A way a person or client interacts with the system. A route or UI may be replaceable without changing the underlying behavior. | Poolday chat, `/zero`, `/x`, and `/browse` are surfaces. CLI and HTTP are entry points, not more forms of Reploid. |
| **Feature** | Something a person can do or see. It may compose multiple capabilities and modules. A flag can control rollout but cannot authorize the work. | Show the reader a page, its sources, and its status. That can use fetch, extract, or an eligible search provider. |
| **Capability** | Named behavior a host or engine can actually offer through a contract. A declared capability is not proof that a specific machine can deliver it now, and it is not permission to call it. | Whole-model generation, split execution, model storage, browsing, and local adapter training have different providers and prerequisites. |
| **Grant** | Permission for a caller to perform an action within a defined scope. The owner of the resource checks it at the call. | Permission to read one tab or contact named peers is not permission to submit forms, use another tab, or disclose to any peer. |
| **API / contract** | The callable operations, data, errors, lifecycle and guarantees that consumers may depend on. A protocol specifies the versioned messages and behavior across peers. | The [inference API](API.md#inference-api-reploidcoreinference) specifies the requester contract; WebRTC carries peer messages but does not define their meaning. |
| **Port / adapter** | A port is the interface a consumer needs. An adapter translates that interface to one implementation. Only the adapter should know a provider's private conventions. | A host's engine adapter translates model operations to Doppler. Supplying an alternative implementation does not imply that implementation supports split execution. |
| **Plugin** | A registered extension that contributes behavior through a host's extension points with a declared version, capabilities and lifecycle. It gets host-supplied ports, not implicit access to internals. | The [existing activity plugin](plugin-architecture.md) for model imitation supplies rules and a projection. Its engine currently accepts trusted bundled definitions; registration is not a sandbox. |
| **Extension point** | An explicit place to add or substitute something under an owning contract. | A hook that registers a tool using a granted port. A new module reaching directly into the runtime to replace a private method is not an extension point. |
| **Profile** | A named selection of modules, extensions and defaults. It is configuration, not a fork, a deployment or an entitlement. | The Zero base and the X selection at `spark` boot the same base. |
| **Upgrade** | An opt-in addition or migration from one profile level to another, with a version, dependencies and a rollback story. It can install plugins, but is not itself a plugin or a grant. | X's `reflection`, `cognition`, `substrate`, and `full` levels select modules and exposed tools on top of `spark`. |
| **Override** | An explicit replacement of a default value or existing implementation at a declared point, with known scope and precedence. It cannot change its own authority. | A per-request output limit capped by host policy or a Doppler pipeline override. X upgrades should not shadow or fork Zero modules. |
| **Instance** | One running or saved workspace with its own state and authority. | A Zero or X instance has its own editable source and recovery history. A profile change cannot make it inherit Poolday's data, credentials or credits. |

### Zero, X, and browsing

**What exists.** [Zero](../self/zero/boot.js) boots the minimal agent capsule.
[X at `spark`](../self/host/boot-x.js) boots that same capsule with an upgrade
selector. Higher levels load the upgraded substrate and select modules through
[Genesis levels](../self/config/genesis-levels.json) and tools through
[upgrade tool surfaces](../self/config/lab-upgrades.js). The
[extension contract](x/zero-extension.json) checks that X adds rather than
forks or shadows Zero. This does not mean higher modes use an identical boot
path today. The [node map](../INTENT.md#nodes) lists ownership surfaces; it
doesn't require two unrelated agent engines. The map's separate-origin target
and the [research firewall](../self/INTENT.md#invariants-that-must-survive-redesigns)
still apply. A shared codebase is not a shared trust boundary.

**Recommended architecture.** Keep Zero as the base agent runtime/profile
and X as an opt-in profile assembled from upgrades. Make individual extensions
plug in when they have a scoped lifecycle and ports. Zero could be embedded by
a shell at a workspace extension point, but it hosts its own agent loop and
editable state; it is not a plugin of today's deterministic research activity
engine. Don't force either workspace through that engine to make the labels
match. Enforce the instance boundary independently of the profile. Upgrading
an instance should not grant external access, copy another workspace's private
state, or waive Genesis rollback and audit protections.

**Browsing is a capability; `/browse` is a surface.** The
[`/browse` entry page](../self/browse.html) is a reading UI. The target is for
authorized callers to use browsing through host ports whether that page is
open or not. Keep fetching/reading, search, remote browser control, and
mutating actions distinct in the API: one grant should not imply another.
The [browser search implementation](../apps/poolday/host/browser-search.js)
is one existing input to that design, not proof that every host offers the
same browsing tools.

### What is already connected, and what to make interchangeable next

- **Keep the working inference seam.** Browser chat, the Node CLI, SDK
  consumers and the optional HTTP text routes already share
  [`@reploid/core/inference`](API.md#inference-api-reploidcoreinference).
  Consumers are not starting from four cloned inference APIs. This does not
  give them a shared API for all workspace state, browsing, or agent work.
- **Finish the engine seam.** The browser tab and Node server already use
  [browser](../shared/engine/doppler-browser.js) and
  [Node](../server/engine/doppler.js) adapters for the
  [engine contract](../packages/reploid/src/engine/index.d.ts). Doppler owns
  numerical execution, artifacts, and model semantics. Reploid owns grants,
  placement, lifecycle, and receipts. Replace private Doppler paths or frozen
  URL exceptions with public entries or host-owned ports; avoid an adapter
  that simply re-exports the engine's internal tree. A host reports missing
  capabilities explicitly instead of falling back to a different route,
  model, or reader set.
- **Prove one Client API operation end to end before widening it.** Take a
  conversation action such as start, stream, cancel and reconnect. Run the
  same consumer behavior against both backends using small, explicit ports;
  check the same events, error shapes, ownership and permissions. A
  [Poolday session object](../apps/poolday/host/product-session.js) or an
  OpenAI-shaped HTTP route is not the complete Client API.
- **Compose surfaces over the same contracts.** Poolday owns the exchange UI;
  Zero and X own research workspaces; `/browse` owns a reading view. Move
  one consumer at a time without borrowing another surface's state. Prove
  profile switching, missing grants, and rollback independently of route
  URLs and origins. Keep the real cross-machine handoff gates separate from
  the architecture and avoid requiring a physical phone.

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
