# Reploid

Reploid is a browser-first, self-organizing peer-to-peer network. Ask a peer to
run an open AI model, contribute compute, or store and share verified pieces of
model files. Reploid runs in exactly two forms: a browser tab and a Node server.
Either can request work or offer resources.

[Open Reploid](https://replo.id/) · [Intent](intent.json) · [Goals](#project-goals) · [Glossary](docs/glossary.json)

## Quickstart: Browser Tab and Node Server

Ask a ready peer in a browser tab or through a Node server's CLI and OpenAI- and Anthropic-compatible HTTP API.
At [replo.id](https://replo.id/), review the model and recipient before sending.
**The executing peer can read your prompt.** You can stream the answer without
downloading weights.

On Node 22.13 or later, list the catalog and request a model.

```sh
npx reploid models
npx reploid ask 2b "How does a solar cell work?"
```

In a checkout, `@reploid/core/inference` separates route selection from sending input.
Supply a pinned model, execution requirements and an approval callback.

```js
import { createInferenceClient } from '@reploid/core/inference';

export async function ask({ baseUrl, token, model, execution, messages, approve }) {
  const client = createInferenceClient({ baseUrl, token });
  const plan = await client.prepare({ model, execution });
  return client.run({
    planId: plan.id,
    requestId: crypto.randomUUID(),
    input: { messages },
  }, { approve });
}
```

[Browser guide](docs/QUICK-START.json) · [Node setup](docs/native-participant.json) · [Inference API](packages/reploid/src/inference/index.js) · [HTTP handlers](server/inference-api.js) · [Client examples](tests/integration/inference-http.test.js) · [Confidentiality limits](docs/confidential-execution.json)

## Architecture: Two Forms, One Contract

Before sharing inputs with a peer, the requester checks the disclosure preview
against explicit grants for the recipients. A new route requires another check.
HTTPS and WebSocket signaling help peers connect. WebRTC data channels carry
peer traffic.

The core coordinates work without loading a model. An executing peer can
use `@reploid/engine-doppler` through `@reploid/core/engine` or dispatch a bounded
job to a handler. For completed fleet answers, the requester countersigns the
provider's signed receipt.

```mermaid
flowchart TB
    accTitle: Two-form peer and engine boundary
    S["Signaling and relay services<br/>HTTPS · WebSocket"]
    subgraph R["Requester · Browser tab or Node server"]
        H["Optional HTTP client"] -->|Request| P["Resolve route"]
        P -.-> A["Check recipient and grant"]
    end
    subgraph E["Executing peer · Browser tab or Node server"]
        C["@reploid/core"] --> D["Engine adapter"]
        C --> J["Job handler"]
    end
    S -.->|Peer discovery| P
    S -.->|Connection setup| C
    A -->|Approved input over WebRTC| C
    C -->|Streamed output and signed receipt| A
    A -->|HTTP event stream| H
```

[Mesh protocol](docs/open-mesh-architecture.json) · [Engine interface](packages/reploid/src/engine/index.js) · [Doppler adapter](packages/engine-doppler/) · [Job handlers](server/jobs/) · [Wire visibility](docs/wire-visibility.json)

## Verified Capabilities vs. Roadmap

<a id="how-a-model-is-stored-and-split"></a>

**Available today.** A whole model can run locally or on one remote peer
with plaintext inputs. Clients can reattach to a live stream of server-sent
events while the server retains the run. Restarting loses that handle.
Zero and X provide isolated agent research workspaces. Poolday searches a
bounded collection of published protein embeddings by exact flat similarity.

**Still open.** The [recorded three-stage run](https://github.com/clocksmith/reploid/blob/e543183bed54dfdf2b6e6139dd4c31c8686f47bd/artifacts/placement-c-envelope-20261015/README.md)
does not qualify general split inference. Confidential routes, audited
cross-operator credit settlement and interchangeable execution environments
for arbitrary workflows remain goals.

[Route table](docs/product-specification.json#5-contribution-and-execution) · [Retrieval scope](docs/poolday/receipt-backed-retrieval.doc.jsonl) · [Claim limits](docs/poolday/claims-and-nonclaims.json) · [Evidence index](docs/status/surface-claim-index.json)

## Documentation

Start with the product contract for network behavior. Check the workspace
rules before changing agent permissions. X extends Zero, so changes to the
shared core affect both workspaces.

[Product contract](docs/product-specification.json) · [Protocol index](docs/poolday/product-intent.json) · [Workspace rules](self/intent.json) · [Zero and X setup](docs/zero-x-quick-start.json) · [Contributing](AGENTS.md) · [MIT license](LICENSE)

## Project goals

<details>
<summary>Reploid Goals</summary>

<!-- project-goals:start -->

<!-- goals: generated from the private Mesh registry -->
## Ideal state

Reploid is **a compute mesh and an open marketplace**. Every participating computer offers what it really has:
its CPU, GPU, operating system and environment. It does the kinds of work its owner allows: inference,
training, builds, and tests on real hardware.

- **A mesh of your own computers.** They find each other, share work and recover with no cloud service,
  account or coordinator.
- **A marketplace with everyone else's.** Owners may offer their computers to people they do not know, and use
  computers those people offer, for credits or quoted terms. Public discovery and relays help when they are
  there. Nothing requires them, and no single service can stop the network.
- **Inference is one kind of work among several.** It is what Reploid does today.
- **What a computer offers is observed, never assumed.** The operating system, architecture and GPU backend
  come from a check on that computer. Anything not checked is reported as unknown.
- **The owner of each computer stays in control.** Every kind of work is its own permission, and work from
  strangers needs isolation from the owner's files and credentials.
- **Operating another computer, by consent.** A person may let someone they choose, or an agent, see and
  operate one of their computers for a stated task. Joining a mesh never shares a screen, files or input.
  Each session needs that owner's informed consent and the operating system's own permissions, covers named
  apps or windows for a limited time, shows and records no more than the task needs, keeps its log on the
  owner's computer, asks a person before sensitive or irreversible steps, and stops the moment the owner says
  so. What it finds is reported with its source, and anything missing is reported as missing. Goal added
  2026-12-22.
- **Every result is signed.** It says which computer ran what, on which hardware. A signature identifies who
  said so; it does not prove the work was done correctly.
- **One interface**, mesh first, for people, command lines and agents.

Owner decision, 2026-12-21.

**This is a target.** Where each part stands:

| Kind of work | Between your own computers | With people you do not know |
| --- | --- | --- |
| Inference | Whole models run; split routes are in the [route table](docs/product-specification.json#5-contribution-and-execution). Signed [jobs with no coordinator](docs/native-participant.json#signed-jobs-between-paired-computers) pair, send and stop, and have not yet returned a real model's answer | The first launch: whole-model service, readable by the computer that serves it |
| Tests on real hardware | **The current step.** A browser started [Doe on four Linux and Windows GPUs and Doppler on three operating systems](docs/native-participant.json#what-has-run). All four Doe checks passed. Only Metal passed the full Doppler suite. The signed reports verified offline. Own computers and trusted code only | Later: needs isolation that does not exist yet |
| Builds | After hardware tests | Later, with the same isolation |
| Training | Not started as shared work | Not started |
| Operating another computer | Not started | Not started; someone outside the mesh would need the same consent, each time |

## The hard bar for inference

<a id="operating-mission"></a>

Reploid's **long-term goal for inference (north star)** is **confidential split inference paid for with earned
compute credits**. The unique value is **pooled capacity without pooled trust**: run a model no participating
GPU can fit alone, across independently operated machines, without giving their operators the prompt,
intermediate state, or answer; pay for it with compute you contributed; and let an outsider independently
reproduce the debit and payouts.

**It is missing today.** A rented enclave demo, a slow encrypted toy, plaintext split earn/spend runs that fit
solo on one machine, and separate non-colluding secret-sharing prototypes are stepping stones; none proves the
combined capability. Before freezing the test, **pin the signed terms for the acceptance run**. One end-to-end
run must establish all four conditions together, in the same request:

1. **Earn by serving someone else.** A participant first earns spendable credits by serving another user's
   request.
2. **Spend on one confidential pooled split that proves usefulness, not just fit.** From a browser that
   downloads zero weights, that same account spends its earned credits on one confidential request split
   across independently operated GPUs. The **same pinned workload fails solo on every participating GPU for a
   measured memory reason**, and the split **beats the best single-host CPU offload baseline** within **frozen
   latency and answer-quality limits**, which disqualifies a slow encrypted toy.
3. **Named privacy guarantee and independent security review (no silent weakening).** Name the mode and its
   trust assumption: **attested execution** trusts approved hardware and code; **secret sharing** trusts peers
   not to collude. Both are useful milestones, but **neither may silently pass as `homomorphic` (computing on
   encrypted data with a requester-held key)**. The independent review is required; a visibility trace alone
   does not establish secrecy. Disclosure comes before dispatch, and a policy or privacy failure is refused.
4. **Correct answer and outsider-reproducible settlement, from that same run.** The answer matches a larger
   single-host reference at the pinned model, context and precision, within the frozen quality limits. An
   outsider reproduces the requester's earned-balance debit within cap and each operator's payout from signed
   records, without exposing the prompt. **Signatures verify what was signed (terms, acknowledgments, identity
   and accounting), not that the underlying computation was honest.**

**Across failures,** including retries, cancellations, late receipts or a split host that silently disappears,
the ledger finalizes by a stated deadline with no double charge, double reward or stranded hold, and reports
any host cleanup it could not verify.

This is not the minimum for every route, for the first launch or for other kinds of work. Solo failure for a
measured memory reason is required only for the larger-than-either-host claim. Before it:

- **Whole-model service is the first launch**: one ready peer runs the whole model for a requester that holds
  no weights. **Ordinary (non-confidential) split is a separate route**, not yet qualified, and joins only
  when it passes the [route table](docs/product-specification.json#5-contribution-and-execution), the one place
  that defines the four routes and their status.
- **Every route that exists today is readable by the computers that execute it.** On these plaintext routes
  "private" means only that the requester approved a disclosed route and Reploid enforced it; never call that
  confidential. Confidentiality from GPU operators needs an independently security-reviewed split backend,
  qualified on that exact route, that states its protection: `attested`, non-colluding `secret-sharing`, or
  `homomorphic`.
- **A private fleet trade can run on the owner's machines**, each with its own key and account. The [four-host
  run and offline replay](docs/evidence/owned-fleet-ring/README.md) records one under shared administration.
  It uses non-cash credits, converts no purchased balance and activates no cash payout.
- **Independent participation is a separate qualification.** It needs a second human operator on their own
  machine with their own signing key, and a verifier independent of the traders and the ledger operator.
  Signatures identify keys, so document who controlled the machines and keys.

## The service

- **For the first-time asker.** Mesh is the first page. First-load screens and defaults are written for
  someone with no setup who wants an answer; everything else stays out of that path ([who it is
  for](apps/poolday-ui/intent.json#who-it-is-for)). Available shared models come first, the same on desktop and
  mobile, and can answer before anything is downloaded. Sending authorizes disclosure to the named audience.
- **Accounts and contribution.** Computers keep their identities, earn credit for serving and spend it for
  requesting; negative balances are permitted for now. While the site is open, eligible devices offer cached
  files and compute by default within resource limits, and model downloads are automatic. A saved opt-out
  takes precedence on every visit. Earnings appear only when accounting records support them.
- **Exact models at a stable identity**, while providers, pieces and routes change. Preserved history is
  distinct from recovered inference state. Routing and control follow the [invariants](intent.json#invariants):
  hosted fallback requires authorization, missing capacity means explicit waiting or failure, and a provider
  change cannot silently widen disclosure or substitute a different model.
- **Production before payment, and the whole service qualified.** Machines combine when that unlocks capacity,
  improves measured economics, or the requester asks for a qualified split. Measure output quality, prompt
  processing, delivered tokens per second, memory, loading cost, cancellation and recovery after a contributor
  leaves, at complete cost including failed work and owner intervention, against credible whole-machine and
  distributed alternatives. Keep peak capacity, sustained throughput and customer demand separate; activity
  and numerical parity alone establish none of them. Payment on a split route follows that proof; a
  whole-model trade does not wait for it.
- **One interface catalog**, the [Poolday design system](docs/style-guide.json#poolday-design-system), with
  brief copy, detail disclosed progressively, and simulations clearly separate from real production.

The [product specification](docs/product-specification.json) keeps the public service and financial
requirements. Accepted obligations remain binding; those requirements do not establish their implementation.
Browser tabs and Node servers, Reploid's only two forms, use the same library contracts, with host support
qualified separately. Doppler defines and executes model computations. Reploid coordinates discovery,
permissions, placement, custody and accounting. Poolday is the internal name for its product code
([glossary](docs/glossary.json)).

## Outcomes and beneficiaries

People and agents gain complementary models, resources and expertise without surrendering control of their
data, devices or evolving software. Contributors understand what they offer, what it costs and how to stop.
Developers can compose the browser library without inheriting an interface or credential system. Success is
capacity, results, reliability or cost that one device could not supply, each advance qualified with
identified artifacts, declared tolerances and measured correctness, latency, allocation budgets and
availability; verified content reused, not acquired again; and a visible, controllable network of concurrent,
independently owned conversations. A score or model judgment cannot grant permission, qualify execution or
authorize adoption.

## Current sequence

The current step is in the [ideal state](#ideal-state) table: tests on real hardware between the owner's own
computers. The open marketplace is a target, not current work: marketplaces, cash payouts, speculative blocks,
broad model support and self-improving placement are paused. The owner's private roadmap owns the order and
exposure limits; this document grants no campaign, spending or marketplace activation. User obligations and
necessary correctness and security repairs are governed separately.
<!-- end goals -->

## Separate research track: Zero and X

Zero and X are separate research workspaces: not part of the exchange's goal, not a product commitment, and
paused under the current validation boundary. The question is whether participating agents accomplish more, or
better, after accounting for communication, failures, evaluation and resource limits. The work covers
distributed intelligence across devices, one execution lifecycle, Bayesian coordination that applies
permissions before ranking, and improvement against an identified baseline ([levels](docs/RSI-LEVELS.json),
[evidence](intent.json#evidence)). Inside its own instance, Zero or X may change its evaluators and approve its
own changes; only the rollback point and audit log stay protected, so its pass marks are not evidence (owner
decision 2026-12-10, 28cfd0a31).

## Exclusions

Peer count, signatures, reproduction, adoption and polished interfaces alone establish neither correct
computation nor intelligence. Whole-job execution does not establish partitioning. These goals are targets:
the [claim index](docs/status/surface-claim-index.json) bounds what is qualified, and the [open mesh
architecture](docs/open-mesh-architecture.json) holds the execution contracts.

*Last updated: December 2026. Folds in the owner's clarifications of 30 October, 4, 6, 10 and 22 November and
11, 21 and 22 December 2026; the longer wording is in git history at `0da230a68`.*

<!-- project-goals:end -->

</details>
