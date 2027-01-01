# REPLOID Documentation Index

A map of the documentation in the REPLOID project, grouped by area. Each area
lists its contracts first, then designs, then evidence.

| Area | Start with |
| --- | --- |
| [Start here](#start-here) | [Glossary and code map](glossary.json), [quick start](QUICK-START.json) |
| [Product](#product) | [Product contract](product-specification.json), [README.md#project-goals](../README.md#project-goals) |
| [Mesh and partitions](#mesh-and-partitions) | [Open mesh architecture](open-mesh-architecture.json), [RD-CANON/1](roadmap/rd-canon-1.json) |
| [Fleet and credits](#fleet-and-credits) | [Fleet service](fleet-service.json), [self-serve accounts](self-serve-credits.json), [Node server](native-participant.json) |
| [Settlement replay](#settlement-replay) | [Settlement replay](settlement-replay.doc.jsonl) |
| [Poolday](#poolday) | [Product code charter](../apps/poolday/catscan.json), [specialist routes](poolday/README.md) |
| [Zero / X](#zero--x) | [X/Zero setup](zero-x-quick-start.json), [agent and VFS architecture](system-architecture.json) |
| [Releases and evidence](#releases-and-evidence) | [Claim index](status/surface-claim-index.json), [evidence status](status-index.doc.jsonl), [0.1.5, the last qualified release](../reports/release-015-qualification/README.md) |
| [Operations](#operations) | [Configuration](CONFIGURATION.json), [testing](TESTING.json) |
| [Code organization](#code-organization) | [Ownership inventory](ownership-inventory.json), [component index](component-index.json) |

---

## Start here

[Execution privacy contracts and current limits](execution-privacy.json) · [Confidential execution and the inference API](confidential-execution.json) · [Wire visibility: who can read what](wire-visibility.json).

Start with [concepts, glossary and code map](glossary.json) to distinguish Reploid,
Doppler, WebRTC, WebGPU and the internal Poolday name.
Its three diagrams cover [the overview](glossary.json#1-overview),
[one request](glossary.json#2-one-request), and
[record keeping](glossary.json#3-record-keeping).

1. **[/README.md](../README.md)** - Project overview, how to try it, and what is verified
2. **[docs/QUICK-START.json](./QUICK-START.json)** - Ordinary network conversations, prepared capacity, disclosure and contribution
3. **[docs/CONFIGURATION.json](./CONFIGURATION.json)** - Boot UI settings and localStorage keys, URL parameters, web search access and substrate config files
4. **[Scoped helpers, private peers, and tool improvement](./work-collaboration.json)** - Compatibility-host tool evaluation and private candidate delivery; separate from public-mesh onboarding
5. **[Concurrent mesh chat MVP](./chat-mvp.json)** - Chat workspace integration requirements (conversation, files, adapters, split) and physical-device acceptance; not the launch route
6. **[P2P development sessions](./p2p-testing.json)** - Tailscale access, persistent terminals, contribution and testing with placeholder connection details

Zero and X setup guides are listed under [Zero / X](#zero--x).

---

## Product

Keep [README.md#project-goals](../README.md#project-goals) and [intent.json](../intent.json) as durable direction.
The public product documents are:

1. [Product contract](product-specification.json): the terms quotes and receipts bind: service records, Community Access, credits and settlement, answer quality, contribution and disclosure.
2. [Architecture](open-mesh-architecture.json): components, network participation, execution and recovery.
3. [Four inference routes](product-specification.json#5-contribution-and-execution), [claim index](status/surface-claim-index.json), and [Poolday claims](poolday/claims-and-nonclaims.json): distinguish route requirements from evidence for specific surfaces.

The business plan, roadmap, acceptance register, economics and planning history
are maintained privately by the owner. The old network-intent path contains
compatibility links only. Retained receipts are supporting evidence, not another
plan, and specialist protocols remain scoped references. Public contract requirements
do not select the active experiment or prove product fit. [README.md#project-goals](../README.md#project-goals)
describes the shared-model service boundary; the private plan owns current user,
comparison and evidence selection.

### Vision and contracts
- **[README.md#project-goals](../README.md#project-goals)** - Repository mission, value, and durable strategic goals
- **[GOVERNANCE.json](../GOVERNANCE.json)** - Current control of the name, `replo.id` domain, and credit ledger; non-cash mutual service credits; offline receipt verification; and the stewardship review threshold
- **[intent.json](../intent.json)** - Collective capability, participant control, semantic preservation, and evaluated evolution
- **[catscan.json](../catscan.json)** - Root component purpose, authority, boundaries, and acceptance contract
- **[docs/component-index.json](./component-index.json)** - Generated recursive index of component charters
- **[Ouroboros documentation authority](https://github.com/clocksmith/ouroboros/blob/main/docs/authority/README.md)** - Cross-project record routing; Reploid remains canonical for product and runtime behavior
- **[Network participation and lifecycle](open-mesh-architecture.json#network-participation-and-lifecycle-contracts)** - Prepared execution, contribution, conversations and independently evaluated improvement under the product contract

### Product surfaces
- **[Anonymous shared inference](./public-inference.json)** - Opt-in public endpoint, declared provider/model pairs and its limits
- **[Reploid Daily](./daily-game.json)** - One target answer per circle per day, prompt rules and scoring
- **[docs/multi-model-evaluation.json](./multi-model-evaluation.json)** - Generic LLM evaluation harness, not Poolday promotion evidence
- **[Research and game plugins](./plugin-architecture.json)** - Versioned activity rules, capability ports, persisted sessions, and the model-imitation pilot.

### Change Passport (inactive alternative)
- **[docs/change-passport/product-intent.json](./change-passport/product-intent.json)** - Inactive commercial alternative, independent proof, authority, and claim boundary
- **[docs/archive/change-passport-pilot-charter.doc.jsonl](./archive/change-passport-pilot-charter.doc.jsonl)** - Archived frozen comparison protocol and external authority boundary (inactive)
- **[docs/change-passport/pilot-manifest.json](./change-passport/pilot-manifest.json)** - Machine-readable pilot readiness and fail-closed freeze gate
- **[docs/change-passport/runtime-contract.json](./change-passport/runtime-contract.json)** - Hosted storage, authentication, GitHub App, endpoint, and deployment boundary
- [Change Passport documentation charter](./change-passport/catscan.json)

---

## Mesh and partitions

- **[Open mesh architecture](./open-mesh-architecture.json)** - Requested chat experience, discovery, authenticated pieces, automatic placement, Doppler execution, recovery, resource bounds and acceptance requirements; design, not release evidence
- **[Distributed conversation diagrams](./open-mesh-architecture.json#technical-diagrams)** - Component ownership, two-partition generation, and attempt recovery, linked to implementation.
- **[Architecture stabilization](./architecture-stabilization.json)** - Integration baseline, execution ownership, persistence and verification boundaries
- **[Browser library extraction](./browser-library-extraction.json)** - `packages/reploid` as the publishable browser package and what stays in the application

Topology requirements and inherited fixtures: [RD-CANON/1](roadmap/rd-canon-1.json).
Launch 3 source design (off by default): [orchestration](launch-3-orchestration.json).

Typed model operations: [Doppler decisions in Reploid](doppler-choice-scoring.json).

Proposed receipt retention, authorized peer replication and verifiable usage views:
[Mesh record keeping](mesh-records.json). Design only; current credit authority remains unchanged.

- **[Public partition admission](./partition-releases.json)** - When the catalog and public text API admit distributed routes
- **[Fill one stage from an enrolled supplier](./private-stage-prefill.json)** - Receiver-side stage fill with separate supply and compute
- **[Installed Doppler incremental streaming](./capsule-streaming.json)** - Capsule operation request v2 and streamed results
- **[Work completion acceptance](./work-acceptance.json)** - Acceptance contract for completed work, not a qualification claim

---

## Fleet and credits

Native computer identity, non-cash credits and placement: [Fleet service](fleet-service.json).

- **[Self-serve accounts and service credits](./self-serve-credits.json)** - Optional hosted self-serve; not qualified on replo.id. Design and tests for accounts, pairing by code, earning by serving and spending in the browser; public Ask needs none of it

- **[Run a Reploid Node server](./native-participant.json)** - The browser's application host and participant protocol as a Node server
- **[Node server HTTP API](./node-http-api.json)** - Opt-in Chat Completions, Responses and Messages adapters
- **[GOVERNANCE.json](../GOVERNANCE.json)** - Who controls the credit ledger and the non-cash mutual service credit terms
- Fleet evidence: [native accounting and execution](../reports/fleet-native/20261110/README.md), [browser journey and replay bundles](../reports/fleet-browser/20261110/README.md), [private fleet HTTPS journey and load](../reports/fleet-browser/20261111/README.md)

---

## Settlement replay

Recomputing split charges and stage credits from signed records: [Settlement replay](settlement-replay.doc.jsonl).

Paying a peer from your own wallet: [Direct Solana USDC payments](solana-usdc-payments.json).

Testing a buyer-funded whole-model job with portable receipts: [Direct paid jobs](direct-paid-jobs.json).
Checking one published trade receipt from outside the project: [Verify a trade](verify-a-trade.json).

---

## Poolday

Poolday is the internal name for the product code in `apps/poolday`; the
[glossary](glossary.json#1-overview) holds the one definition. The files under
`docs/poolday/` describe specialist routes, not the launch product.

### Product (apps/poolday)
- **[Poolday product code charter](../apps/poolday/catscan.json)** - Routes, UI, host and pool ownership for the replo.id product
- **[docs/poolday-ui-architecture.json](./poolday-ui-architecture.json)** - Imperative DOM Poolday UI: the `@reploid/poolday-ui` and `@reploid/poolday-dom` design system, layers, and the boundary checks that enforce them
- **[docs/poolday-panel-audit.doc.jsonl](./poolday-panel-audit.doc.jsonl)** - Audit of Poolday panels, dialogs and choice controls, and the choice primitives that replaced them

### Specialist routes: coordinator and research lane (docs/poolday/)
- **[docs/poolday/README.md](./poolday/README.md)** - What the coordinator and research-lane files cover and which are current
- **[docs/browser-inference-pool.json](./browser-inference-pool.json)** - Legacy coordinator-lane runtime, peer, coordinator and deployment reference; not the launch route
- **[docs/poolday/claims-and-nonclaims.json](./poolday/claims-and-nonclaims.json)** - Poolday claim boundary
- **[docs/poolday/coordinator-protocol.doc.jsonl](./poolday/coordinator-protocol.doc.jsonl)** - The hosted coordinator lane (journeys retired 2026-11-26; code remains on specialist routes): [threat model](./poolday/coordinator-protocol.doc.jsonl#threat-model), [receipt schema](./poolday/coordinator-protocol.doc.jsonl#receipt-schema), [reputation ledger](./poolday/coordinator-protocol.doc.jsonl#reputation-ledger), [canary and challenge policy](./poolday/coordinator-protocol.doc.jsonl#canary-and-challenge-policy), [policy classes](./poolday/coordinator-protocol.doc.jsonl#policy-classes) and [agent API](./poolday/coordinator-protocol.doc.jsonl#agent-api).
- **[docs/poolday/artifact-manifest.json](./poolday/artifact-manifest.json)** - Hugging Face/GCS custody, exact model and adapter identity, and private delivery (journeys retired 2026-11-26; code remains on specialist routes)
- **[docs/poolday/receipt-backed-retrieval.doc.jsonl](./poolday/receipt-backed-retrieval.doc.jsonl)** - Target strategy for receipt-backed embeddings, retrieval, reranking, and vector memory
- **[docs/poolday/document-search.json](./poolday/document-search.json)** - Local document workflow, exact Pack configuration, privacy, and release prerequisites
- **[docs/poolday/complete-pack-jobs.json](./poolday/complete-pack-jobs.json)** - Explicit public operation delegation, bounded recovery, signed streams and archived acceptance
- **[docs/poolday/biological-sequence-lane.json](./poolday/biological-sequence-lane.json)** - Governed protein/DNA sequence execution, receipt, privacy, and AdapterPack boundary (journeys retired 2026-11-26; code remains on specialist routes)
- **[docs/archive/room-1-pilot-charter.doc.jsonl](./archive/room-1-pilot-charter.doc.jsonl)** - Archived prospective protein annotation adjudication pilot charter (inactive)
- **[docs/poolday/p2p-envelope-protocol.doc.jsonl](./poolday/p2p-envelope-protocol.doc.jsonl)** - Signed peer envelope contract
- **[docs/poolday/participation-identity-routing.json](./poolday/participation-identity-routing.json)** - Request/contribute modes, device identity, artifact authority, and deterministic routing
- **[docs/poolday/discovery-contract.json](./poolday/discovery-contract.json)** - Target atomic active-science object, action-value boundary, epistemic updates, replication, and closure
- [Network product intent](./poolday/product-intent.json) - Compatibility links only
- [Poolday product contracts charter](./poolday/catscan.json)

### Models and adapters
- **[docs/adapters.json](./adapters.json)** - Catalog adapters: picker facts, identity through an answer, preparation, serving and held-out evaluation
- **[docs/intent-bundle-lora.json](./intent-bundle-lora.json)** - Intent bundle LoRA workflow
- **[docs/trained-adapter-promotion.json](./trained-adapter-promotion.json)** - Tinker adapter evidence, Shadow staging, and human-only promotion

---

## Zero / X

- [X/Zero setup](zero-x-quick-start.json) starts with the minimal Zero base and explicit X upgrades.
- [Compact Zero capsules](zero-capsules.json) describes fresh boot, source reproduction and fully counted dependencies.
- [Recorded run playback](x/run-replay.doc.jsonl) covers bounded trace export, review, import and side-effect-free accelerated playback.
- [Self-source contract](x/self-source.json) separates the exported source closure from hosting and inference prerequisites.
- [Local X external reasoning](x/external-brain.json) connects a same-machine responder without a model API key.

### Architecture
- **[Agent and VFS architecture](./system-architecture.json)** - The separate Zero/X substrate
- **[Reploid, Doppler, and Doe diagram](./diagrams/reploid-diagram/README.md)** - Editable interactive views of intended relationships, operations, improvement and recovery; not implementation evidence
- **[Blueprint inventory](../self/blueprints/canonical-inventory.json)** - Generated sitemap of maintained architectural decisions; file enumeration belongs to the [source inventory](../self/config/module-inventory.json)
- **[docs/substrate.json](./substrate.json)** - Substrate + Ouroboros contract
- **[docs/API.json](./API.json)** - Module API documentation
- **[self/blueprints/0x0000AF-reploid-rooms-distributed-cognition.json](../self/blueprints/0x0000AF-reploid-rooms-distributed-cognition.json)** - Proposed Rooms runtime specification; not implementation evidence

**Key Blueprints:**
- [0x000002 - Application Orchestration](../self/blueprints/0x000002-application-orchestration.json) - Boot and DI
- [0x000008 - Agent Cognitive Cycle](../self/blueprints/0x000008-agent-cognitive-cycle.json) - Core loop
- [0x000040 - Verification Manager](../self/blueprints/0x000040-verification-manager.json) - Safety checks
- [0x000049 - HITL Controller](../self/blueprints/0x000049-hitl-controller.json) - Human oversight
- [0x00003C - Genesis Snapshot](../self/blueprints/0x00003C-genesis-snapshot-system.json) - Rollback system
- [0x000031 - Swarm Orchestration](../self/blueprints/0x000031-swarm-orchestration.json) - Multi-agent
- [0x00007F - RGR](../self/blueprints/0x00007F-recursive-gepa-ring.json) - Recursive GEPA Ring with validator quarantine, audit anchors, Pareto archive, and gated self-improvement

### Self-improvement and safety
- **[docs/rsi-improvement-episodes.json](./rsi-improvement-episodes.json)** - Signed causal episode ledger, metric semantics, evaluator authority, generations, and X workbench
- **[RSI levels](./RSI-LEVELS.json)** - The `L0` through `L4` ladder used by goal presets
- **[docs/maverick-hunting.json](./maverick-hunting.json)** - Evidence-backed provider/candidate containment and bounded bug hinting
- **[docs/SECURITY.json](./SECURITY.json)** - Security model and containment layers

---

## Releases and evidence

- **[docs/status-index.doc.jsonl](status-index.doc.jsonl)** - What the status files are and which one to read for each surface
- **[docs/status/surface-claim-index.json](./status/surface-claim-index.json)** - Machine-checked surface status, evidence, blockers, and claim permission
- **[docs/critical-user-journeys.json](./critical-user-journeys.json)** - The one Reploid journey catalogue: journeys grouped by actor (requester, contributor, operator), shared privacy checks and network acceptance scenarios, each with acceptance criteria and evidence; the owner's four first-visit promises (FIRST-01 to FIRST-04) as a release checklist over them; and retired IDs. Specs and the public-page runner cite it by ID status, and coverage variants
- **[docs/status/zero-critical-user-journeys.json](./status/zero-critical-user-journeys.json)** - Canonical Zero user outcomes, evidence, limitations, and remaining work
- **[docs/zero/README.md](./zero/README.md)** - Human-readable Zero journey status
- **[docs/status/x-critical-user-journeys.json](./status/x-critical-user-journeys.json)** - Canonical X user outcomes, evidence, limitations, and remaining work
- **[docs/x/README.md](./x/README.md)** - Human-readable X journey status
- [Evidence status charter](./status/catscan.json) and the [retained evidence catalog](./evidence-catalog/index.json) for evidence moved out of the source tree
- Dated runs: [Node server](./evidence/node-server-runs/README.md) and [without a cloud](./evidence/independence-runs/README.md)

### Release and measurement reports
- [Reploid 0.1.5 + DopplerX 0.1.5 qualification](../reports/release-015-qualification/README.md): the last qualified release. The Doppler package in use is pinned in [`shared/config/doppler-package.json`](../shared/config/doppler-package.json)
- [Whole-model conversation reuse](../reports/generation-context/20261109/README.md)
- [Qwen 27B on a workstation and a Windows laptop](../reports/native-throughput/20261109/README.md)
- [JSON-configured native Qwen partition checks](../reports/ordered-qwen-native/20261109/README.md)
- Fleet reports are listed under [Fleet and credits](#fleet-and-credits).

### Reviews and history
- [2026-11-15 review dispositions](review-resolution-2026-11-15.doc.jsonl): all 92 finding IDs, implementation evidence, corrections and retained contracts.
- [Branch integration, September 2026](branch-integration-2026-09-26.doc.jsonl): repository integration record.
- [Historical scoped repair](https://github.com/clocksmith/reploid/blob/e543183bed54dfdf2b6e6139dd4c31c8686f47bd/scripts/repair_reploid.py): commit-specific recovery source, retained in history rather than the current tool set.

---

## Operations

- **[Testing guide](./TESTING.json)** - Test-value rules, focused checks and physical controllers
- **[Cloudflare discovery and TURN migration](./cloudflare-migration.json)** - Signaling rendezvous and temporary TURN credentials
- **[Independence checklist](./deco-only-cutover.json)** - Gates for running with no cloud and before any hosted service is retired, with enrolled-relay setup (`fbfd79bf3`)
- **[Public discovery and pinned runtime repair](./public-swarm-repair.json)** - Discovery alternatives and pinned Doppler runtime recovery
- **[docs/CONFIGURATION.json](./CONFIGURATION.json)** - Boot UI settings and localStorage keys, URL parameters, web search access and substrate config files
- **[docs/style-guide.json](./style-guide.json)** - Code and UI conventions
- **[diagnostic-planning.json](./diagnostic-planning.json)** - Optional belief-based investigation strategy and bounded comparison evidence
- **[Worker gathering diagnostic](./worker-gathering-diagnostic.json)** - Offline test worker for authenticated parallel weight reads

### Repository support files

- [Development environment template](../examples/.env.example) and [configuration example](../examples/.reploidrc.json.example).
- [Test configuration](../tests/vitest.config.js), [browser test configuration](../tests/playwright.config.js), and [browser type-check configuration](../tests/tsconfig.browser.json).
- [Former Cloud Run image](../deploy/Dockerfile): not used by any deploy since a656bb0af (2026-11-30); the hosted API is the `reploid-api` Worker (`npm run deploy:api-cloudflare`).
- [Security audit policy](SECURITY_AUDIT.doc.jsonl): cooperative self-audit scope and sanitized findings.
- [Approved symbols](EMOJI.json): presentation and documentation conventions.
- [Primes example](../examples/primes.html): standalone HTML example.

---

## Code Organization

The [browser ownership inventory](./ownership-inventory.json) assigns every served browser file to
`apps/poolday` (the Poolday product), `self` (the agent/VFS substrate) or `shared`, from its references.

```
reploid/
├── apps/poolday/               # Poolday product, served at the same URLs (index.html, ui/pool-home/, pool/, host/)
├── apps/poolday-ui/            # Imperative Poolday UI source (features, app composition, l10n)
├── packages/poolday-dom/       # Vendored imperative DOM primitives & lifecycle scopes
├── shared/                     # Browser code both surfaces load (vendor/, config/, identity.js, ...)
│   └── infrastructure/event-bus.js # Shared pub/sub event system
├── self/                       # Agent/VFS substrate; with the two roots above, one served tree
│   ├── kernel/index.html       # Substrate boot entry
│   ├── entry/seed-vfs.js       # VFS hydration compatibility shim
│   ├── entry/start-app.js      # Bootstrapper compatibility shim
│   ├── sw-module-loader.js     # Service worker for VFS modules
│   │
│   ├── host/                   # VFS seeding and runtime handoff
│   ├── kernel/                 # Immutable boot shell
│   ├── capsule/                # Capsule UI
│   │
│   ├── core/, infrastructure/  # Runtime modules, listed in API.json
│   ├── capabilities/           # Extended capabilities
│   ├── tools/                  # Agent tools (CamelCase)
│   │
│   ├── config/                 # Configuration
│   │   └── genesis-levels.json # Module/worker/role definitions
│   │
│   ├── blueprints/             # Maintained architectural decisions
│   │   └── canonical-inventory.json # Generated sitemap; counts derive from source
│   │
├── packages/reploid/src/       # Reploid library source; served at /vendor/reploid/
├── packages/poolday-ui/        # @reploid/poolday-ui, the Poolday design system components
├── packages/change-passport/   # @reploid/change-passport, typed Change Passport client
├── packages/poolday-forecast/  # @reploid/poolday-forecast, forecast contracts over Poolday signed records
├── tests/                      # Test suites
│
├── docs/                       # Human-facing documentation
└── server/                     # Node server: proxy and participant
```

---

## Reading Guide

## Documentation hierarchy

Read and maintain documentation by authority rather than by file count:

1. `README.md#project-goals` defines repository mission, value, and durable strategy.
2. `intent.json` protects collective capability, participant control, semantic preservation, and evaluated evolution.
3. The recursive `catscan.json` chain assigns component ownership, interfaces, constraints, and acceptance checks; surface product intents define their user workflows and win conditions.
4. The claim index records what may currently be claimed and its evidence.
5. Runtime contracts define implemented behavior.
6. Protocol documents define exact schemas and wire rules.
7. Subsystem blueprints capture architectural decisions, invariants, and failure modes.
8. Generated module inventory records paths, ownership, dependencies, and hashes.

Former blueprint paths and consolidation provenance remain in the
[deduplication audit](../self/blueprints/deduplication-audit.json). Source enumeration
does not create Markdown blueprints unless a module introduces an architectural decision.

### For New Users
1. [README.md](../README.md) - Understand REPLOID
2. [QUICK-START.json](./QUICK-START.json) - Get running
3. [CONFIGURATION.json](./CONFIGURATION.json) - Configure connections

### For Developers
1. [system-architecture.json](./system-architecture.json) - Understand architecture
2. [blueprints/README.md](../self/blueprints/README.md) - Study specifications
3. [API.json](./API.json) - Learn module APIs
4. [tools/README.md](../self/tools/README.md) - Tool development

### For RSI Research
1. [RSI levels](./RSI-LEVELS.json) - The `L0` through `L4` ladder
2. [rsi-improvement-episodes.json](./rsi-improvement-episodes.json) - Canonical causal improvement record and current proof boundary
3. [blueprints/0x000015-dynamic-tool-creation.json](../self/blueprints/0x000015-dynamic-tool-creation.json) - Tool creation
4. [blueprints/0x00005B-recursive-goal-decomposition.json](../self/blueprints/0x00005B-recursive-goal-decomposition.json) - Recursive goal decomposition
5. [blueprints/0x00007F-recursive-gepa-ring.json](../self/blueprints/0x00007F-recursive-gepa-ring.json) - Recursive GEPA Ring whole-system recursive improvement blueprint
6. [diagnostic-planning.json](./diagnostic-planning.json) - Optional belief-based investigation strategy and bounded comparison evidence

### For Security Researchers
1. [SECURITY.json](./SECURITY.json) - Security model and containment
2. [blueprints/0x000040-verification-manager.json](../self/blueprints/0x000040-verification-manager.json) - Verification and sandbox design
3. [blueprints/0x00005C-circuit-breaker-pattern.json](../self/blueprints/0x00005C-circuit-breaker-pattern.json) - Failure containment

## Reading historical evidence

Dated reports preserve their original citations. When a historical Markdown link is missing,
use the corresponding JSON record in the same directory. Match the original section title
against `sections[].heading`. The following records replace paths cited by retained reports.

| Earlier document | Current record |
| --- | --- |
| Discovery contract | [Poolday discovery](poolday/discovery-contract.json) |
| Poolday architecture | [UI architecture](poolday-ui-architecture.json) |
| Style guide | [Writing and UI rules](style-guide.json) |
| Critical user journeys | [Journey catalogue](critical-user-journeys.json) |
| Product specification | [Product specification](product-specification.json) |
| Adapter promotion | [Adapter promotion](trained-adapter-promotion.json) |
| Claims and nonclaims | [Poolday claims](poolday/claims-and-nonclaims.json) |
| Fleet service | [Fleet service](fleet-service.json) |
| Verify a trade | [Trade verification](verify-a-trade.json) |
| Server participation | [Node server participation](native-participant.json) |
| Wire visibility | [Wire visibility](wire-visibility.json) |

*Last updated December 2026*

## Original evidence and skills

Use `node scripts/documents.mjs decode FILE.doc.jsonl` for original bytes, including final newlines. Frozen SHA-256 manifests keep historical names. Use `node scripts/document-view.mjs restore NEW_DIRECTORY` to recreate the historical input paths outside the checkout. Use `node scripts/document-view.mjs skills NEW_DIRECTORY` to prepare the public journeys skill for its loader. Both commands require a new directory.
