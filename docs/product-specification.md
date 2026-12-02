# Reploid product contract

**Ask, explore and figure things out. Earn access on your computer, or pay as you go.**

**Reploid Product Economics Contract v1.5**, identity `reploid.product-economics/1.5.0`
(2026-11-26). These are the public terms that every quote and receipt binds: the
service record, Community Access, credits and settlement, answer quality, and
contribution and disclosure. Version 1.5 adds the §5 inference routes and their
physical qualification requirements. A quote or receipt made under an earlier version
keeps that version; v1.4 (`2cb043c4`), v1.3 (`42344207`) and earlier versions remain
in Git history.
Prices, deadlines, bonuses and provider choices are operational policy: they live
in versioned policy records that quotes and offers bind, not in this contract. [GOALS.md](../GOALS.md) and [INTENT.md](../INTENT.md)
hold Reploid's direction and invariants, and the [architecture](open-mesh-architecture.md)
describes the mechanisms.

MUST denotes a requirement, not implementation or economic proof. Credit quotes,
rewards, redemption and solvency remain unimplemented or unproven unless separately
evidenced. Resource allowances and signed execution do not establish a credit economy.

Version this contract independently of applications, models and Doppler packages.
Every quote and receipt MUST bind its exact version and immutable document revision.
Material changes to accepted rights/obligations require a major version and newly
accepted terms; additive requirements use a minor version, clarifications a patch.
Preserve prior versions and receipts; never apply new policy retroactively.
Explicitly labeled proposed defaults remain recommendations, not adopted policy.

## 1. Product

Reploid lets people contribute useful computer resources, accumulate nonexpiring
credits, and redeem AI services from any device. Requesting and contributing are
independent activities available to the same person. Users may contribute storage,
computation or both, purchase top-ups, or use Community Access. No subscription is
required. The network is the product; requesters should eventually access models
larger than their devices can store or execute.

Reploid owns discovery, acquisition, placement, permissions, reservations,
accounting and conversations. Doppler owns computation, sampling and inference
state. Compute reservations and resource settlement are not financial accounting.

Every offered service, accepted quote and receipt MUST bind an immutable service
record: exact model, checkpoint/weights, deployed representation, tokenizer and
applicable adapter identities; separately qualified runtime; operation and
input/output contract; input/history/context and output limits with units and
exceedance behavior; quality-policy version; permitted recipient policy and actual
recipient binding within disclosure scope; queue eligibility, fairness and bounded
waiting; absolute expiry and deadline for satisfactory durable output; resource,
concurrency, duration, retry/output limits and stop/unknown-cleanup behavior; and
accounting units, precision/rounding, metering, reservation, reward and settlement
versions. No silent truncation or substituted service. Bind accepted quote/attempt
identity and actual recipients durably before dispatch. Changed service needs a
new eligible record and authorization when outside existing grants.

## 2. Community Access

Community Access is an ongoing free service funded by donors, participating
operators and reserved community resources, not a signup trial or promotional
credit allocation. It MUST have fair queues, usage limits, abuse controls and
visible availability. Registration MUST NOT automatically issue transferable credits.

**Guarantee (adopted 2026-10-15): fair eligibility when funded, not immediate
completion.** While the pool has funding and admitted capacity for the period, every
eligible request MUST be admitted fairly: accounts take turns and each account's
requests keep their order, subject only to the published per-account and per-device
usage, rate and abuse limits. Community Access never
promises immediate completion or a completion time.

- **Queueing:** a request that cannot be admitted at once waits in a bounded
  first-come queue whose maximum length and wait are declared in the policy record in
  force. A waiting request shows that it is queued, sends nothing until admitted and
  may be cancelled. Leaving the queue (cancelled, full, or past its wait) MUST end
  explicitly, at no charge.
- **Exhaustion:** when the pool's remaining funding, including funds held by admitted
  requests, cannot cover a request, or the account's usage allowance is used up, the
  request MUST be refused explicitly rather than queued. Funds only held by admitted
  requests still fund a place in the bounded queue. Admitted requests complete or settle under their accepted terms;
  exhaustion never revokes them.
- **No donor capacity:** with no funded pool or no admitted capacity, Community Access
  MUST show as unavailable and refuse requests explicitly. It never falls back to
  hosted supply implicitly. Earned and purchased credits stay usable.

A positive credit balance likewise does not guarantee immediate capacity. Requesting,
earning and purchasing remain independently available.

## 3. Credits and marketplace

Earned and purchased credits MUST NOT expire. Track issuance provenance separately
from donated funding. Credit quantity, acquisition price, contribution reward,
inference price and marketplace exchange value are distinct. Neither fixed
purchasing power nor cash redemption is promised.

Before acceptance, an inference quote MUST disclose pricing basis, maximum charge,
validity window, reservation period, expected queue behavior, execution limits and
cancellation/refund terms. Accepted terms bind the attempt. Reserve the authorized
maximum before execution. Every billable event MUST have exactly one economic
effect across delivery retries, reloads and crashes; release unused reservations.
A separately authorized replacement attempt may incur its own charge, but MUST NOT
silently exceed authorized spending or duplicate an earlier event's charge.
Credits reserve funds, not capacity or permission. Capacity admission stays with
the execution owners; expired or unadmitted requests MUST follow declared release
rules rather than hold funds indefinitely. Unknown physical cleanup remains owned
against resource budgets, but MUST NOT extend monetary holds or charges implicitly.

Before enabling charges, define full/reduced settlement, cancellation, timeout,
partial delivery, provider failure, failed-quality outcomes, refunds, compensation
and disputes. Quality-refund eligibility MUST have an operational review procedure;
experimental grading is not automatic production adjudication. Prevent fabricated
work, replay, duplicate rewards, collusion, double spending and incorrect settlement.

Design transferable balances from the start. Initial account transfers and
marketplace trading are disabled. Direct transfers may precede a marketplace once
their controls qualify and activation is approved. Marketplace activation requires
credible supply, demand, settlement evidence, fraud controls and applicable legal
review; it is not required for the first product.

Nominal credit balances are not guaranteed dollar-redemption liabilities.

### Direct paid jobs

Paid providers opt in and set their own terms. A buyer and each contributor
must agree to the service, price, fees, payout destinations, expiration and
refund terms before work begins. Admission requires confirmed funding on the
chosen rail. For pooled work, freeze each participant's share and failure terms
up front. Each payee receives its share directly. Reploid's protocol requires
neither platform custody nor a platform fee. Participants may agree to a fee
for a particular directory, relay or dispute service. Publishing or redeeming
an earned service credit follows the existing credit agreement.

The [whole-model settlement pilot](direct-paid-jobs.md) exercises the direct
agreement and payout/refund paths on a private test chain.

## 4. Consumer utility

The complete initial consumer product MUST support asking questions, comparing
options, connecting information, developing ideas, explanations, supplied-material
summaries and retrieval-backed investigations with supporting citations,
plus persistent conversations and follow-ups.

Questions, summaries and retrieval-backed answers MUST have distinct frozen
quality policies. Assess factual correctness and completeness, summary fidelity
to supplied material, and search claims supported by valid citations. Independent
whole-answer review MUST include false additions and identify its review method.
The reviewer must be independent of task/check authoring and candidate tuning;
self-review does not satisfy this gate. Assessment authority must also be
independent of provider reward interests, with declared uncertainty handling and
no retrospective rewriting of evaluation criteria.
Only answers that pass the applicable quality policy
and arrive within their declared deadline count as successful. Failed attempts,
retries and duplicate work stay in total costs. Numerical parity alone does not
establish satisfactory answers.

## 5. Contribution and execution

Reward demanded, validated computation, useful verified delivery, or explicitly
contracted storage or prepared availability. Each reward category needs its own
qualification. A contribution offer MUST state requested work, reward basis,
validation conditions, resource bounds, duration, maximum reward or calculation,
payment timing and failure compensation.
Contracted readiness requires evidence that promised capacity was maintained;
contracted storage requires evidence of agreed custody and service obligations.
Verified storage/delivery and contracted readiness can earn without inference
completing during the interval. Bind demanded model/pieces, capacity, interval,
limits, formula and validation before admission; retain failed challenges, missed
intervals and duplicate claims. Value storage, transfer, readiness and computation
separately so incompatible claims cannot reward the same contribution twice.
Storage is not execution readiness. Mere online presence earns nothing. Small
useful contributions remain welcome; unnecessary machines should sleep.

Native contribution targets macOS, Windows and Linux; releases MUST list only
qualified combinations. Enforce schedules, memory, bandwidth, supported power and
temperature controls, and foreground responsiveness, including host/GPU memory,
retained storage and energy limits where enforceable. Reduce admission when the
owner needs the machine and settle active work safely. Disclose unsupported
controls and reject work that requires a limit the host cannot enforce. Require equipment and network authorization, including workplace use.

Reuse prepared weights, batch compatible requests and minimize unnecessary
transfers. Support both whole-model execution on a participant and qualified
partitioned execution. Whole-model remote inference is a useful service and
control, but does not prove the distributed-model objective. That demonstration
requires complementary model partitions across physical execution participants,
none retaining the complete weight set, and a requester without weights. Verify
per-executor inventories and selective acquisition. Separately authorized storage
suppliers may retain a complete model; preserve full-model seeding under REP-5.

**Launch and north star.** Launch is whole-model service: the remote-solo route,
one ready peer running the whole model for a requester with zero weights.
Ordinary split has per-route public admission. The owner-approved Qwen 3.5 2B
demonstration binds one exact remote-only route. Confidential pooled split
inference remains the north star ([GOALS.md](../GOALS.md)). Other documents link
to this table for the scope of qualification.

| Inference route | Execution | Requester weights | Current qualification |
| --- | --- | --- | --- |
| Local solo | Requester runs all layers | Loads full weights | Supported under the `local-execution` entry in the [claim index](status/surface-claim-index.json). A [27B run on a 24 GiB Metal requester](../reports/fleet-browser/20261111/README.md#4-qwen3-8-27b-text-q4k-ehaf16-placement-comparison) matched the reference answer while paging memory. |
| Remote solo | One peer runs all layers | Loads zero weights | Physically checked on Qwen 0.8B through the [signed API, with mid-stream cancellation and no open hold](../reports/release-015-qualification/signed-api-and-cancellation.json), and through a [fresh browser](../reports/release-015-qualification/fresh-browser-conversation.json). Both recorded zero requester weight downloads (Reploid 0.1.5 with dopplerx 0.1.5, 2026-11-21; not rerun on the current pin in [`shared/config/doppler-package.json`](../shared/config/doppler-package.json)). |
| Local + peer split | Requester executes a stage; a peer executes the rest | Loads only its own shard | Not qualified. A [2B run](../reports/fleet-native/20261110/README.md#retained-physical-checks) covered cancellation and released holds but not full numerical qualification. A [27B run](../reports/fleet-browser/20261111/README.md#4-qwen3-8-27b-text-q4k-ehaf16-placement-comparison) matched the reference answer, but its 17.00 GB requester acquisition is the full model size, so shard-only loading is not shown. |
| Remote-only split | Two or more peers execute the stages | Loads zero weights | The exact Qwen 3.5 2B demonstration has a [public CLI receipt](../reports/fleet-split/20261201/bee-orin-public-2b.json) with two expected answers and a cancellation after output began, followed by successful reuse of the route. It establishes public functionality on those two hosts. Broader token parity, capacity, and browser qualification remain separate. The receipt does not record the Doppler version or per-stage weight inventories. |

A weight supplier can serve a full model or shards without executing inference.
Split executors exchange activations during inference, not weights at each token.

Qualify both split routes on physical hosts with a pinned model and plan, per-host
weight inventories, exact reference tokens, and cancellation without a stranded
hold. The larger-than-either-host claim additionally needs both solo controls to
fail for a measured memory reason at the same settings and to beat the strongest
single-host CPU offload baseline.

Remote executors receive disclosed text, tokens and intermediate representations;
tokens, transport encryption and signatures do not keep content from executors.
Each request states its `protection` (`plaintext`, `secret-sharing`,
`homomorphic` or `attested`) and its `route` (`local`, `remote`, `split`,
`split-local-edges` or `auto`, as that protection allows). Only `plaintext` runs on
shipped surfaces; the others are refused before anything is sent. The chat's
"Who can read it?" dialog lists the four protections, unranked, as Standard,
Secret sharing, Compute on encrypted data and Verified hardware, with the
unavailable ones disabled and their reasons, and a separate "Where it runs"
route choice (This device, One computer, Several computers, "Several computers,
your devices at both ends", Let it choose). "Only your devices" is a
participants choice: the devices paired with this one, which read the content in
plaintext. Any plaintext split shows how many computers can read the message. See [confidential-execution.md](confidential-execution.md).
Qualifying plaintext split routes and researching `homomorphic` fixtures are steps
toward the north star; [GOALS.md](../GOALS.md#operating-mission) states it and what
proving it requires.
Describe prior turns and attached/retrieved context before relying on a grant.
Model selection does not establish trust in arbitrary computers. Sending a message
or explicitly retrying authorizes eligible contributors under the app's network-answer
setting, model and disclosure scope. Network answers default on; no contributor
permission popup interrupts sending. The host records that setting authorization
separately from legacy dialog consent, binds actual recipients, and never silently
switches an active attempt's route. Turning network answers off stops new remote
disclosures and gives an inline explanation; local execution remains available.
Revocation cannot erase information already delivered.

**Input disclosure (updated 2026-10-17).** Send/Retry authorize the conversation
input needed for the selected request, including applicable prior turns and attached
context. Settings explain this disclosure. Recipient eligibility and exact model
identity remain enforced; participation, payment and signatures confer no trusted
status. This request authorization grants no contributor capacity, downloads,
spending beyond existing limits, or self-modification authority.
Stopping contribution MUST preserve history and MUST NOT directly cancel
unrelated requests. Loss of indispensable capacity may require waiting or explicit
retry. Saved history MUST NOT be represented as recovered inference state.

**Browser resource defaults (updated 2026-11-28).** Network discovery, network answers,
serving eligible cached models, sharing verified files, and bounded automatic model
downloads default on. Saved opt-outs take precedence on every visit. Requesters can
use a ready peer without waiting for or downloading its weights. The browser honors
the selected model and audience when supply changes. After the cache inventory and public
discovery window settle without an eligible ready peer or a cached model, a capable
browser may fetch one pinned local model within its automatic download allowance.
The browser records the attempt across reloads and model eviction. Turning off
automatic downloads cancels an automatic transfer. Downloads expose progress and
cancellation and carry no conversation input. A manual download remains available under reviewed limits. Automatic download
and sharing choices confer no authority to spend credits, search, or widen a recipient
set. The [web settings contract](poolday-web-settings.md) defines these browser choices.

**Search tools (updated 2026-10-17).** Sending with search enabled, or explicitly
retrying a search answer, starts the selected search tool without a permission popup.
The thinking loader shows observed search, page-reading and result-preparation activity.
Each attempt records its query, selected search service or configured server, search
contributor where applicable, and verified execution recipients. The host records
Send/Retry authorization distinctly from legacy dialog consent; a fresh retry gets a
fresh record. Provider policy remains versioned and bound to the selected service;
it is not represented as text the person approved in a dialog. Retrieved context
sent for synthesis is limited to the current question and retrieved passages; files
and unrelated conversation history stay excluded from search. An active attempt
cannot silently switch its search provider or execution recipients.

*Last updated: November 2026*
