# Reploid Goals

## Ideal state

Reploid is **a compute mesh and an open marketplace**. Every participating computer
offers what it really has: its CPU, GPU, operating system and environment. It does
the kinds of work its owner allows: inference, training, builds, and tests on real
hardware.

- **A mesh of your own computers.** They find each other, share work and recover
  with no cloud service, account or coordinator.
- **A marketplace with everyone else's.** Owners may offer their computers to people
  they do not know, and use computers those people offer, for credits or quoted
  terms. Public discovery and relays help when they are there. Nothing requires
  them, and no single service can stop the network.
- **Inference is one kind of work among several.** It is what Reploid does today.
- **What a computer offers is observed, never assumed.** The operating system,
  architecture and GPU backend come from a check on that computer. Anything not
  checked is reported as unknown.
- **The owner of each computer stays in control.** Every kind of work is its own
  permission, and work from strangers needs isolation from the owner's files and
  credentials.
- **Every result is signed.** It says which computer ran what, on which hardware. A
  signature identifies who said so; it does not prove the work was done correctly.
- **One interface**, mesh first, for people, command lines and agents.

Owner decision, 2026-12-21.

**This is a target.** Where each part stands:

| Kind of work | Between your own computers | With people you do not know |
| --- | --- | --- |
| Inference | Whole models run; split routes are in the [route table](docs/product-specification.md#5-contribution-and-execution). Signed [jobs with no coordinator](docs/native-participant.md#signed-jobs-between-paired-computers) pair, send and stop, and have not yet returned a real model's answer from a Node server | The first launch: whole-model service, readable by the computer that serves it |
| Tests on real hardware | **The current step.** One commit has passed the same four GPU tests on Windows, macOS and Linux, [with one signed report](docs/native-participant.md#what-has-run). A project's whole GPU suite has not passed on all three. Own computers and trusted code only | Later: needs isolation that does not exist yet |
| Builds | After hardware tests | Later, with the same isolation |
| Training | Not started as shared work | Not started |

## The hard bar for inference

Within the ideal state, Reploid's **long-term goal for inference (north star)** is
**confidential split inference paid for with earned compute credits**. The unique value is **pooled
capacity without pooled trust**: run a model no participating GPU can fit
alone, across independently operated machines, without giving their operators
the prompt, intermediate state, or answer; pay for it with compute you
contributed; and let an outsider independently reproduce the debit and payouts.
**Whole-model service is the first launch**: one ready peer runs the whole
model for a requester that holds no weights, so the pilot moves forward rather
than blocking on confidential-compute breakthroughs. **Ordinary (non-confidential)
split is a separate route** and is not qualified; it joins the launch only when it
passes the [route table](docs/product-specification.md#5-contribution-and-execution).

**The ordinary exchange is executor-readable.** The computer that serves a
request can read it and its answer. The recipients are disclosed before anything
is sent, and that disclosure is the whole of its privacy: it is never
confidential pooling and must not be described as such.

**A private fleet trade can run on the owner's machines.** The four-computer
engineering milestone uses Mars, Jupiter, Suby and Miles. Each uses its own
host-local signing key and separately enrolled test account. Each earns by
serving and spends by requesting. A verifier on another machine replays the
signed debit, each payout and the released hold against a separately pinned
coordinator key. Record the shared administration, the actual inference runtime
and which spending was funded by prior earnings. The [four-host run and
offline replay](docs/evidence/owned-fleet-ring/README.md) record this milestone.

**Independent participation is a separate qualification.** It requires a
second human operator serving on their own machine with their own signing
key and a verifier independent of the traders and ledger operator. Signatures
identify keys. Document who controlled the machines and keys to support a
claim about independence.

## Operating mission

**One hard bar for the long-term inference goal (missing today).** A rented
enclave demo, a slow encrypted toy, and a plaintext split are stepping
stones—none proves the combined capability. Before freezing the test, **pin the
signed terms for the acceptance run**. One end-to-end run must establish all four
conditions together in the same request:
1. **Earn by serving someone else.** A participant first earns spendable
   credits by serving another user's request.
2. **Spend on one confidential pooled split that proves usefulness, not just
   fit.** From a browser that downloads zero weights, that same account spends
   its earned credits on one confidential inference request split across
   independently operated GPUs where the **same pinned workload fails solo on
   every participating GPU for a measured memory reason**, and the confidential
   split **beats the best single-host CPU offload baseline** while meeting
   **frozen latency and answer-quality limits** (disqualifying a slow encrypted
   toy).
3. **Named privacy guarantee + independent security review (no silent
   weakening).** Name the privacy mode and its trust assumption explicitly:
   **attested execution** trusts approved hardware and code; **secret sharing**
   trusts peers not to collude. Both are useful milestones, but **neither may
   silently pass as `homomorphic` (computing on encrypted data with a
   requester-held key)**. Require an
   **independent security review** (a visibility trace alone does not establish
   secrecy), with pre-dispatch disclosure and fail-closed refusal on policy or
   privacy failure.
4. **Correct answer + outsider-reproducible settlement (from that same run):**
   - **Correct answer** matching a larger single-host reference at the pinned
     model, context, and precision, within the frozen quality limits.
   - **Outsider-reproducible debit and payouts:** an outsider independently
     reproduces the requester's earned-balance debit within cap and each
     operator's payout from signed records without exposing the prompt.
     **Signatures verify what was signed (terms, acknowledgments, identity,
     and accounting), not that the underlying computation was honest.**
- **Across failures,** including retries, cancellations, late receipts, or a
  split host that silently disappears, the ledger finalizes by a stated
  deadline with no double charge, double reward, or stranded hold, and reports
  any host cleanup it could not verify.

This is the unified bar for the long-term inference goal, not the minimum bar for
every route, for the first launch or for other kinds of work. The
[product contract](docs/product-specification.md#5-contribution-and-execution)
defines the four routes and their qualification: local solo, remote solo, local +
peer split, and remote-only split. Solo failure for a measured memory reason is
required for the larger-than-either-host capacity claim, not for qualifying
every ordinary split route.

**Where it stands.** This is an unmet long-term target, not a qualified
capability.
- Route status lives in one place, the
  [route table](docs/product-specification.md#5-contribution-and-execution);
  no confidential split route exists yet.
- Prior stepping stones (plaintext split earn/spend runs that fit solo on one
  machine, and separate non-colluding secret-sharing prototypes) do not prove
  the combined capability.
- The first fleet exchange uses explicit non-cash service credits. It does not
  convert purchased balances, activate cash payouts, or qualify model
  arithmetic. Existing financial obligations remain intact.

On **plaintext routes**, "private" means only that the requester approved a
disclosed route and Reploid enforced it: executing hosts still read what their
stage needs, so never describe a plaintext request as confidential from them.
Confidentiality from individual GPU operators requires an independently
security-reviewed confidential split backend qualified on that exact route,
with its protection and trust assumption (`attested` hardware/code,
non-colluding `secret-sharing`, or `homomorphic` with a requester-held key)
stated explicitly. Evidence is in the
[claim index](docs/status/surface-claim-index.json).

## The service

- **Accounts.** Participating computers keep their identities, earn credit for
  serving and spend credit for requesting. Negative balances are permitted for now.
  Contribution is pooled within hardware limits, owner-selected models and observed
  demand.
- **Models first.** Visitors see the available shared models first and can use them
  before downloading anything. Model selection prioritizes mesh capacity, with the
  same presentation on desktop and mobile. Cached contribution is enabled by
  default within browser resource limits. Automatic model downloads are on by
  default and can be turned off in Settings. A ready remote model can answer
  without a local download. Sending authorizes disclosure to the named audience.
- **Contribution.** A computer's page shows what it can run and what it has
  produced.
  - Setup and history live under Computers, separate from chat, and preferences
    live in Settings.
  - While the site is open, eligible devices offer cached files and compute by
    default. A saved opt-out for either takes precedence on every visit.
  - Resource limits and technical detail stay in disclosures.
  - Earnings appear only when accounting records support them.
- **Interface.** It follows the [Poolday design system](docs/style-guide.md#poolday-design-system):
  - Use the shared UI catalog for every element.
  - Keep copy brief.
  - Separate local UI simulations clearly from real production.
- **Exact models at a stable identity.** A model keeps its service identity while
  prepared providers, model pieces and execution routes change.
  - Users keep independent conversations.
  - Contributors need not operate layers or rooms.
  - Preserved conversation history is distinct from recovered inference state.
  - This describes the intended service, not a claim that interruption-free
    execution or product fit is established.
- **Routing and control.**
  - Routing follows the policy in [INTENT](INTENT.md#invariants).
  - Participants control contribution, disclosure, resource limits and stopping.
  - Model identity, accepted permissions, deadlines and spending bounds constrain
    routing.
  - Hosted fallback requires authorization; otherwise unavailable capacity means
    explicit waiting or failure.
  - A provider change cannot silently widen disclosure or substitute a different
    model.
- **Production before payment.** Machines combine when that unlocks capacity,
  improves measured economics, or the requester asks for a split route.
  - On a few models and representative machines, measure output quality, prompt
    processing, delivered tokens per second, memory, loading cost and recovery after
    a contributor leaves.
  - Compare whole-machine and distributed execution against credible alternatives.
  - Keep peak capacity, sustained throughput and customer demand separate.
  - Exchange and payment on a split route follow that proof; a trade on the
    whole-model route does not wait for it.
- **Qualify the whole service.** That covers acquisition, preparation, streaming,
  follow-ups, cancellation, bounded queues, departure, retry and recovery.
  - Count preparation, idle residency, communication, failed work, owner
    intervention and complete costs.
  - Infrastructure activity and numerical parity alone do not establish useful
    answers, service advantage or customer demand.

The [product specification](docs/product-specification.md) keeps the public service
and financial requirements, including nonexpiring balances, owner limits and quoted
terms. Accepted obligations remain binding. Those requirements do not establish
their implementation or require every experimental service to activate them. The
owner's private roadmap selects current work. This document grants no campaign,
spending or marketplace activation.

**Who owns what.** Doppler defines and executes model computations. Reploid
coordinates discovery, permissions, placement, custody and accounting. Poolday is
the internal name for Reploid's product code; see the
[glossary](docs/glossary.md). Zero and X are separate research workspaces.

## Intended beneficiaries

People and agents gain access to complementary models, resources and expertise
without surrendering control of their data, devices or evolving software.
Contributors understand what they offer, what it costs and how to stop. Application
developers can compose the browser library without inheriting a particular
interface or credential system.

**Whose screen it is.** Every first-load screen and every default is written for
the first-time asker: someone with no setup who wants an answer. Contributors,
operators and developers come after, and their features stay out of the asker's
path. Operator and developer surfaces live in a separate operator area; the one
exception is the Docs link in the phone menu, which stays (owner decision
2026-12-11).

## Desired outcomes

1. **Capacity beyond one device.** Participation provides an otherwise unavailable
   capability, better results, greater reliability, or lower total resource cost.
2. **Combined machines.** Compatible machines combine to provide otherwise
   unavailable execution capacity, or when a requester explicitly chooses a qualified
   split route. Each advance is qualified with identified artifacts, declared
   numerical tolerances, and measured correctness, latency, allocation budgets and
   availability.
3. **Reused content.** Verified content is reused rather than acquired again.
   Complementary shards and deliberate replicas are kept according to capacity,
   demand, permissions, availability and observed costs.
4. **A visible, controllable network.** Objectives, participants, execution and
   results stay connected.
   - Default screens stay uncluttered, and detail is progressively disclosed.
   - Conversations are concurrent and independently owned, each with its own purpose,
     history, permissions and execution state.
   - A prepared remote route requires no requester weights. A local + peer split
     loads only the requester's own shard. Local solo loads the full model.
     Contribution preparation happens separately.

Model capabilities include generation, retrieval and scoring through Doppler. A
score or model judgment cannot grant permission, qualify execution or authorize
adoption; those remain application and operator controls.

## Current sequence

The owner's private roadmap owns the capped validation sequence and exposure
limits. The current step is in the [ideal state](#ideal-state) table: tests on real
hardware between the owner's own computers. The open marketplace is a target, not
current work: marketplaces, cash payouts, speculative blocks, broad model support and
self-improving placement are paused. Nothing in the research track below
authorizes concurrent work. User obligations and necessary correctness and security
repairs are governed separately.

## Strategic constraints

Evaluate network outcomes under the [invariants](INTENT.md#invariants) and
[evidence requirements](INTENT.md#evidence). Report inconclusive results.

## Separate research track: Zero and X

This research is not part of the exchange's goal, not a product commitment, and
paused under the current validation boundary.
- **Distributed intelligence.** Agents across participating devices combine model
  storage, GPU memory, WebGPU computation and problem solving, and improve how
  individual agents and the swarm work. Independent operation remains possible.
  Browser tabs and Node servers, Reploid's only two forms, use the same library
  contracts, with host support qualified separately.
- **One execution lifecycle.** Problem solving sets success criteria and grants,
  plans subtasks, selects models and collaborators, executes, inspects outcomes and
  revises. Weight-shard storage, whole-request inference, computational partitions
  and agent subtasks stay distinct mechanisms; their interfaces belong in component
  CATSCANs.
- **Coordination.** Bayesian estimates of completion, latency, transfer cost and
  approach effectiveness. Permissions and resource constraints apply before ranking.
  Uncertainty and provenance are kept, and duplicated evidence does not count as
  independent experience.
- **Self-improvement.** Improve prompts, tools, planning, placement, caching and the
  algorithms behind them. Compare candidates with an identified baseline. Inside
  its own instance, Zero or X may change its evaluators and approve its own
  changes; only the rollback point and audit log stay protected, so its pass
  marks are not evidence (owner decision 2026-12-10, 28cfd0a31). Follow the [adoption invariants](INTENT.md#invariants) and
  [transfer and causal evidence requirements](INTENT.md#evidence).

The research question is whether participating agents accomplish more, or better,
after accounting for communication, failures, evaluation and resource limits.

## Exclusions

Peer count, signatures, reproduction, adoption and polished interfaces alone
establish neither correct computation nor intelligence. Whole-job execution does
not establish partitioning. These goals are targets, not claims that the integrated
system works today.

Execution contracts: [open mesh architecture](docs/open-mesh-architecture.md).
Authority and qualification: [INTENT.md](INTENT.md), [CATSCAN.md](CATSCAN.md), the
[product contract](docs/product-specification.md) and the
[claim index](docs/status/surface-claim-index.json).

*Last updated: December 2026. Folds in the owner's clarifications of 30 October,
4, 6, 10 and 22 November and 21 December 2026; earlier wording is in git history.*
