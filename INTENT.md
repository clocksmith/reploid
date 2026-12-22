# INTENT: Reploid

Parent: none

## Need

Humans and agents need intelligence, and computers of a kind they do not have, beyond
one participating device's practical capacity without surrendering control of their data, devices, or evolving software.

## Target

A compute mesh and an open marketplace, as the [ideal state](GOALS.md#ideal-state)
defines: computers offer their CPU, GPU, operating system and environment for
inference, training, builds and tests on real hardware. A person's own computers do
this for each other with no cloud; an open marketplace extends it to people they do
not know. Each kind of work is qualified on its own.

The inference exchange is its first service: participating computers serve exact models for one another,
earn credits by serving, and spend them on pooled capacity no single computer of
theirs supplies, over routes their participants can see and control (see
[GOALS](GOALS.md)). Independent operation remains possible; the collaborating
network remains the product. The interface follows the
[Poolday design system](docs/style-guide.md#poolday-design-system).

Participants can trade work for service credits. A separate, voluntary paid job
lets a provider quote its own terms and a buyer fund the work directly. The
protocol must work between independently operated clients with portable keys
and receipts. A directory, relay or settlement service can compete on its own
price. Serving free requests gives it no authority to enroll a device in paid work.

The service target is dependable access to an exact model through a stable network
address while prepared providers and routes change. Conversations remain independent;
contributors authorize participation without manually operating layers or rooms.
A stable address does not guarantee availability or recovery of live inference state.

The [product specification](docs/product-specification.md) retains service and
financial requirements for owner control, disclosure, credits, Community Access
and quotes. Accepted obligations remain binding; those capabilities have separate
acceptance and do not establish demand or mandate concurrent implementation.

## Invariants

This document does not select work or certify a route. The [product contract](docs/product-specification.md#5-contribution-and-execution)
defines local solo, remote solo, local + peer split, and remote-only split,
with separate requester-weight and qualification requirements. The split-capacity
proof in [GOALS](GOALS.md#operating-mission) is an ambition, not a condition
for every request.

- Qualification is scoped to the frozen model, audience, service terms and
  contributor cohort. Automatic routing may prefer a qualified whole-model route.
  An explicitly requested split may use a qualified split route even when a
  whole-model host fits. Never change the recipient set or route type silently.
  This is a target policy, not a claim that the chooser already supports it.
  Split qualification requires a matched complete-request comparison.
  Failed thresholds or exhausted exposure caps close that cell without implicit
  expansion. Actual-use acceptance precedes transaction experiments; promised
  hardware alone establishes no supply. Preserve already accepted obligations.
- A computer advertises an operating system, architecture or GPU backend only after
  checking it there. A missing, software or unchecked GPU is reported as that, never
  as a pass.
- Each kind of work is a separate permission. A computer that answers inference has
  not agreed to run code. A code job names a repository, a commit and a check that the
  computer's owner approved, and never carries a command. Code from people the owner
  does not know waits for isolation qualified for it.
- Participation provides an otherwise unavailable capability, better results,
  greater reliability, or lower total resource cost. Each participant controls
  its contribution, disclosures, and adoption of changes, and can stop contributing.
- Conversations have independent membership, history, permissions and attempts.
  Selecting, closing or cancelling one cannot stop unrelated conversations.
  Requesting intelligence and contributing storage or execution are separate grants.
  The participant's device is part of the mesh, not a competing local product.
- Reploid runs in exactly two forms: a browser tab and a Node server (owner,
  2026-12-18: "we have exactly 2 types of reploid manifestations: a browser tab,
  and a node server"). A command line, an HTTP API, a hosted service or an
  extension is a way into one of the two or a service they use, never a third
  form. The [glossary](docs/glossary.md#the-two-forms) maps every other name
  onto these two.
- The two forms participate through the same contracts, qualified separately.
  A prepared remote route requires no requester weights; a
  local + peer split loads only the requester's own shard. Contribution preparation
  remains separate.
- Model decisions and scores inform choices but cannot grant permission or,
  outside the Zero and X research instances, bypass independent evaluation and
  operator adoption.
- Doppler owns model computation. Reploid owns orchestration and improvement; its
  product code, internally called Poolday (see the [glossary](docs/glossary.md)),
  owns the interface and peer infrastructure.
- Weight-shard storage, whole-request inference, computational partitions, and
  agent subtasks retain distinct contracts. Custody grants no execution permission.
  Whole jobs prove no partitioning. Intermediate tensors require disclosure grants;
  placement preserves model semantics and learned expert selection.
- Budgets and permissions constrain eligibility. Declare numerical tolerances and
  cancellation settlement, not universal determinism or immediate termination.
- Belief updates, strategy changes, and weight changes are distinct.
  Preserve uncertainty, provenance, and observation dependencies; duplicated
  evidence cannot count as independent experience.
- Outside the Zero and X research instances, evolution requires independent
  evaluation and adoption within explicit, reversible operator grants, and
  candidates cannot control evaluators, adoption authority, or grants.
  Model-weight changes require separate execution and evaluation contracts.
- Inside its own instance, Zero or X may change anything, evaluators and grants
  included, and approve its own changes. Only the rollback point and the audit
  log are out of reach, and the instance never reaches Poolday
  ([self/INTENT.md](self/INTENT.md)).
- Runtime operation within valid grants does not depend on CI.
- Signed records do not establish correct computation.

## Nodes

Owner, 2026-12-20: "they should just be making api ca;l to each other but fiully
swappablae and decouplable for implementtion detais", and "make sure the API
surfaces are tight and decouples as they are nodes in a system".

The breakdown below is our reading of that decision. It is the target, not the
current state. Other nodes may use what a node offers and never what it owns.

| Node | Owns | Offers | May call |
| --- | --- | --- | --- |
| Poolday UI | Screens, wording, display settings | Nothing to other nodes | Client API |
| Zero | Its agent loop, tools, editable source and saved files | Start and extend Zero | Client API |
| X | The upgrades above `spark` and their settings | Nothing to other nodes | Zero, client API |
| `/browse` | Its reading screens and page navigation | Nothing to other nodes | Zero, client API |
| Library (`@reploid/core`) | Protocol, signing, receipts, peer connections, request lifecycle, the client and engine interfaces | JavaScript entry points | No other node |
| Browser tab host | Tab storage, downloads, sharing the GPU | Client API in the page | Library, engine adapter, hosted services |
| Node server (`reploid` on npm) | Its process, local files and GPU process | Commands, and the client API over HTTP | Library, engine adapter, hosted services |
| Hosted services | Discovery, relay, accounts, credits | HTTP and WebSocket | Library |
| Engine adapter (`@reploid/engine-doppler` and each host's `engine` folder) | The translation to one engine | The engine interface | Doppler, library entry points |
| Doppler (`dopplerx`) | Model computation | Its public package entries | Nothing in Reploid |

- The client API is one interface with two backends, the tab and the Node server.
  Each backend reports what it supports, and a missing capability is refused.
- An engine declares its capabilities. Whole-model answers do not imply split
  inference or Doppler's signed execution records.
- Zero may keep a pinned copy of library code inside its instance, because it
  edits its own source. Its model requests still go through the client API.
- Zero and X keep their own entry points and storage. The nodes do not need four
  web origins, but separate storage names on one origin are not isolation.
- Nodes are units of code ownership, not further forms of Reploid.
- Change Passport (`packages/change-passport`) is a separate tool with its own package, not one of these nodes.
- Changing a name used in peer messages requires accepting both names while
  released versions still send the old one.

## Evidence

Compare useful outcomes with the strongest feasible local alternative and,
separately, equivalent centralized resources. Count communication, verification,
evaluation, failures, resource limits, and human intervention. Test transfer to
unfamiliar subsequent tasks.
Recursive benefit additionally requires causal A-to-B-to-C evidence: B improves
on A and its changed machinery contributes to C.

- Chat shows the conversation, where a message goes, who can read it, and the next
  available action. Diagnostics stay behind Details. See the
  [conversation UX contract](docs/poolday-ui-architecture.md#conversation-ux-contract).

## Non-goals

Activity, reproduction, receipts, adoption, and UI polish alone prove neither
network benefit nor recursive improvement.

## Truth

These are targets. The [claim index](docs/status/surface-claim-index.json) bounds
qualification; the [product contract](docs/product-specification.md) and [architecture](docs/open-mesh-architecture.md) preserve separate acceptance boundaries.

Related: [GOALS.md](GOALS.md), [CATSCAN.md](CATSCAN.md).

<a id="intent-reploid"></a>
<a id="required-checks"></a>
<a id="development-checks"></a>
<a id="recorded-evidence"></a>

*Last updated: December 2026*
