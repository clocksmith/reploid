# Reploid Critical User Journeys

What people do with Reploid, by ID, and when each passes. Tests and the public-page runner
([`skills/public-journeys/journeys.json`](../skills/public-journeys/journeys.json)) cite these IDs.

## The public-page bar

These four promises describe the owner's requirements for a first visit to
[replo.id](https://replo.id). Amend them on the owner's direction. Promise *n* has the stable
ID FIRST-0*n*. They are a release checklist, not separate journeys: each names the catalogue
journeys whose criteria define it, and it passes when every one of those passes.

<!-- owner-text:start -->
1. **First visit → join the mesh.** When replo.id opens, the browser automatically joins the
   peer network and discovers available model storage and compute. No Join button or network
   setup. Reploid honors a saved choice to stay off the public network.
2. **Join → ask → get an answer.** The visitor types and sends. Reploid picks defaults
   automatically using what the browser can detect or infer about the device and what's
   available on the mesh. The visitor can change the model or request settings, but neither is
   a prerequisite for sending. Do not infer a privacy preference or budget. The answer appears
   in the conversation, where the visitor can continue chatting.
3. **Use the mesh → contribute.** Serving requests, sharing available model files, automatic
   model downloads and helping peers connect are on by default, and the Computers page says
   so before the switches (owner decision 2026-12-11). People can see what their device actually offers, turn
   each activity off independently, and keep those choices when they return.
4. **Inspect the mesh.** When curious or troubleshooting, a visitor can see which devices are
   ready and what each offers. This is optional; it never gates Ask.

**Acceptance:** A first-time visitor can open replo.id and get an answer without configuring
anything. They can see what their device contributes and change its settings from the same page.
<!-- owner-text:end -->

### FIRST-01 — First visit → join the mesh

- **Owner's journey:** 1.
- **Covers:** REQ-01, GIVE-06, GIVE-05

### FIRST-02 — Join → ask → get an answer

- **Owner's journey:** 2.
- **Covers:** REQ-01, REQ-03, CHECK-01

### FIRST-03 — Use the mesh → contribute

- **Owner's journey:** 3.
- **Covers:** GIVE-01, GIVE-02, GIVE-05, REQ-03

### FIRST-04 — Inspect the mesh

- **Owner's journey:** 4.
- **Covers:** GIVE-06

### Rules that follow from them

- **Type and send.** One press of Send produces the answer; nothing stands in between.
- **The page may choose the model; it names it.** The model shown before Send is the one that answers.
- **A pick is kept.** When nothing serves a picked model, the page says so and sends nowhere else.
- **Chat first, diagnostics on demand.** The chat shows the conversation, where a message goes, who can read it, and the next action. Everything else stays behind Details.

`npm run verify:public-answer` walks these on a deployed site; `npm run deploy` runs it after each deploy.

## Catalogue

## Requester

### REQ-01 — Ask and continue without downloading model weights

- **Shared checks:** CHECK-01
- **Acceptance criteria:**
  1. A fresh requester on desktop and on phone discovers ready capacity, sees who receives the input, asks and follows up with no operator coaching, invitation, manual placement or model download.
  2. When nothing can answer, the page shows one actionable unavailable or preparing state, keeps the draft, and does not force a local download or send later without the requester acting.
  3. Using the mesh is visibly distinct from contributing to it.
  4. Unfamiliar people are observed on physical phones and desktops, including on-screen keyboards and returning sessions; setup actions, time to first useful answer, task and recovery success and help needed are recorded against a pinned baseline, with failures retained, not only screenshots or token completion.
  5. The answer is complete and useful, or says it does not know; an answer that reaches its end with wrong content is a failure.
  6. Opening the page joins the peer network with no Join button, network choice or other press. A saved choice to stay off the public network is applied before anything else and still holds after a reload.
  7. One press of Send produces the answer; no sheet, permission prompt, Join step, charge, budget or authorization step stands in between.
  8. With nothing picked, the page chooses a ready model from what it can detect about the device and what the mesh offers, and names it before Send; the model shown before Send, the model named on the answer and the model that served it (by its signed receipt, when one is sent) are the same.
  9. Before Send, the composer names the destination and shows who can read the prompt (CHECK-01); the icon controls expose both choices with accessible names.
  10. No privacy preference or budget is inferred: nothing asks for one and nothing is charged.
  11. The answer stays in the conversation and the composer stays usable for a follow-up.
  12. A follow-up uses the conversation's saved, authorized context and its answer is saved once.
  13. Two conversations running at once stay isolated: neither reads, changes nor cancels the other's history or state.
  14. Answering again reuses resident weights; no weights are acquired again for the follow-up.
  15. After a reload only published output is shown; a lost attempt is retried as a new attempt, never continued from lost GPU state.
  13. The default composer needs no model, adapter or route selection. Optional overrides open in Answer on; disclosure and any applicable charge stay visible before Send. The free first-visit flow remains unchanged.
- **Evidence status:** not shown.

### REQ-02 — Ask about a saved attachment

- **Shared checks:** CHECK-01
- **Acceptance criteria:**
  1. Before execution the request binds the attachment's input scope, the operation, the model and the recipients; changed input, wrong operation, expired or revoked permission are refused before anything is sent.
  2. Authorized passages arrive in order and nothing is dropped silently to fit a route.
  3. Every material claim in the answer is supported by a cited passage, or the answer says the evidence is insufficient; citations open the supporting source. Citation presence alone does not pass.
  4. After a failure the attachment and draft are kept.
- **Evidence status:** not shown.

### REQ-03 — Start with another supported model

- **Shared checks:** CHECK-01
- **Acceptance criteria:**
  1. Only models that are actually available are offered as ready; the selected model is the one that executes, by the answer's record and receipt.
  2. A pick that nothing serves is never replaced: the page says so and sends to no other model.
  3. A pick stays a pick across a reload; a choice the page made is not remembered as one.
  4. If preparation fails, the draft and the original conversation are kept.
  5. An explicit download for chat shows its confirmation and live progress; the exact downloaded model becomes selected on this device, the draft is kept throughout, and nothing is sent until Send.
  6. A device that cannot run the downloaded model says why (a GPU limit is distinct from missing files) and keeps the files without offering to download them again.
  7. Answer on keeps model, LoRA and computer overrides optional. For a chosen LoRA, an eligible provider reuses the active adapter or verifies and prepares the exact cached or fetchable pack. The answer names the executed adapter; if unavailable, keep the draft and explain why without substituting.
- **Evidence status:** not shown.

### REQ-04 — Inspect and copy an answer

- **Acceptance criteria:**
  1. Streaming and completed answers keep stable message nodes, readable prose and code, working source links, selection and scroll position, and a visible composer with keyboard focus.
  2. Copy yields exactly the visible accepted text.
  3. Assigned contributors and unknown metrics are distinguishable in the details; missing timing stays unknown.
  4. Copy and details stay available after the contributors leave, on both themes and at phone widths.
- **Evidence status:** source integration.

### REQ-05 — Reopen and manage saved history

- **Acceptance criteria:**
  1. After a reload, browser restart or upgrade, the same committed messages and drafts return.
  2. No old request is sent again on reopening.
  3. A storage failure is reported; unreadable history is never overwritten with an empty success state.
  4. A successful request after an interruption still works in the reopened app.
  5. Rename, archive and export affect only the selected thread.
  6. An export contains exactly that thread's retained accepted messages.
  7. Archiving an active thread does not cancel its inference.
  8. A failed storage write is reported and leaves the thread unchanged.
- **Evidence status:** source integration.

### REQ-06 — Stop one response

- **Acceptance criteria:**
  1. After Stop no further output is published for that attempt.
  2. Stopping is visibly distinct from settled; partial text stays.
  3. Unrelated conversations and resident weights survive.
  4. Unknown or failed cleanup stays visible and charged, with Retry stopping where supported.
- **Evidence status:** source integration.

### REQ-07 — Reconnect or retry an interrupted answer

- **Shared checks:** CHECK-01
- **Acceptance criteria:**
  1. Retry is a new attempt with its own identity; the earlier response and its partial text stay separate and inspectable.
  2. The retry uses only authorized context; changed recipients need fresh permission.
  3. Changed bindings are refused; there is no silent continuation from lost model state, and warm weights are not treated as restored conversation state.
  4. A replacement that cannot be prepared is reported as unavailable capacity, and the original published answer is kept.
  5. Losing signaling does not end healthy authorized execution.
  6. Losing an executing contributor is reported as lost, not as an answer; published output stays.
  7. A lost transport never counts as proof that remote GPU work was cleaned up: unknown remote allocations stay owned and charged until settlement.
  8. Recovery is an explicit, newly authorized retry.
  9. Stop, a reload and a lost answering computer each keep the draft, the saved conversation and the answer text already shown.
  10. A retry that would reach a different recipient shows who can read the prompt and is sent only after the requester confirms it.
- **Evidence status:** not shown.

## Contributor

### GIVE-01 — Offer compute

- **Acceptance criteria:**
  1. An eligible browser can serve by default within its limits. A saved compute opt-out prevents it from advertising or starting compute after reload.
  2. The device reports ready only after execution preparation completes, and other peers see it offering exactly what was chosen.
  3. It serves admitted work within its limits and idles when no work needs it.
  4. Failed preparation and missing supply are shown; readiness is never advertised falsely, and a rejected offer is withdrawn.
  5. Stop is responsive and does not cancel the owner's own conversations.
  6. The path to contribute is on the same page, without leaving the experience.
  7. On a fresh profile, on desktop and on mobile, serving, file sharing and automatic downloads are on; turning any one off and reopening the page keeps that choice.
  8. The browser applies saved settings before offering cached resources, and an empty cache alone cannot make the device ready. Each offer becomes ready only when its resources are available; file sharing with compute off serves files alone.
  9. Another peer sees the device offering exactly what it offers.
  10. This computer shows what it actually offers and the output tokens it used and served, including when it does both.
- **Evidence status:** not shown.

### GIVE-02 — Offer verified model files

- **Acceptance criteria:**
  1. Cached-only sharing serves only bytes already cached and verified, never fetches missing metadata or pieces, and leaves a piece without local verification material unavailable.
  2. Bounded acquisition covers metadata, pieces and retries under an explicit allowance whose usage persists across reloads and competing tabs, so concurrent activity cannot overspend it; interrupted transfers, exhausted budgets and retry accounting are tested.
  3. Full-model seeding is a separate grant that shows its resource scope before approval; neither cached-only nor bounded sharing implies it.
  4. After a reload or interruption the inventory is rebuilt from verified metadata and actual cached bytes; stale inventory is not proof of custody.
  5. A restart does not silently renew the allowance, and Stop aborts an in-flight transfer while keeping its charges.
- **Evidence status:** source integration.

### GIVE-03 — Ask while contributing

- **Shared checks:** CHECK-01
- **Acceptance criteria:**
  1. With contribution on, the owner's own conversation is served without exposing unrelated histories or exceeding admitted capacity.
  2. Stopping the personal answer does not withdraw contribution.
  3. Withdrawing compute settles the affected work explicitly and does not cancel the personal conversation.
- **Evidence status:** source integration.

### GIVE-04 — Set contribution limits and see what contributing costs

- **Acceptance criteria:**
  1. Approved schedules, power, temperature and memory bounds, bandwidth rates and cumulative transfer allowances are enforced where the platform supports them; unsupported sensors and controls are declared, and a setting alone is not claimed as enforcement.
  2. Equipment and network authorization is required, including for workplace resources.
  3. Foreground activity or a crossed limit reduces new admission, settles owned work safely and keeps unknown cleanup owned.
  4. Limits survive a restart; lowering a limit never erases outstanding ownership or claims immediate GPU preemption.
  5. Actual resource consumption is measured and reported alongside any reward.
  6. Each measurement names its scope; connected peers, allocated bytes, physical memory, GPU time and token rate are never conflated.
  7. Missing measurements stay unknown, and lost contact is never shown as freed resources.
  8. A contributor can see the actual resource consumption of their contribution, including foreground impact where it can be measured.
- **Evidence status:** not shown.

### GIVE-05 — Pause or withdraw contribution

- **Acceptance criteria:**
  1. Stop contribution shows affected work settling and reports idle only after owned resources settle.
  2. Overlapping stops coalesce, and an older stop cannot close a newer contribution.
  3. Failed cleanup stays owned and retryable; file supply follows its own permission.
  4. Unrelated conversations survive.
  5. Pause stops the device and another peer sees it stop; Pause all persists across a reload, and asking still works after it.
- **Evidence status:** not shown.

### GIVE-06 — See which computers are ready and what each offers

- **Acceptance criteria:**
  1. The view opens from the same page, without leaving the experience.
  2. Each ready computer shows the model it serves, and whether it supplies model files.
  3. This device's own state (sharing or not) is shown.
  4. Send stays usable while the view is open and after it closes.
  5. Without any press, the page finds the computers that are ready, the models they serve and the peers that supply model files.
  6. A computer offering both compute and model files is one entry; turning its compute off leaves its file sharing on that entry.
- **Evidence status:** not shown.

## Operator: delegated work

### JOB-01 — Submit an independent job and inspect its results

- **Acceptance criteria:**
  1. Each unit has exactly one accepted result; retries need not imply exactly-once remote execution.
  2. Committed units survive contributor loss and reload; only unfinished units are retried.
  3. Results are collected in original order; duplicate inclusion and superseded attempts are rejected.
  4. Generation permission does not authorize another operation.
  5. Unit outcomes, failed experiments and unqualified capabilities are distinguishable.
  6. Missing evidence is reported as missing.
  7. A departed worker does not erase committed results, and accepted results can be used or exported.
- **Evidence status:** source integration.

### JOB-02 — Let an agent coordinate bounded subtasks

- **Acceptance criteria:**
  1. The agent acts only within the permitted operations, budgets and completion criteria; delegation never grants it extra authority.
  2. The combined result distinguishes completed, failed and uncertain work, with evidence for each.
  3. Cancel stops remaining subtasks while committed subresults and unresolved ownership are kept.
- **Evidence status:** not shown.

### JOB-03 — Approve a tool action

- **Shared checks:** CHECK-01
- **Acceptance criteria:**
  1. Only the approved action, with the approved arguments and recipients, executes; a model score never substitutes for permission.
  2. Changed arguments or recipients need fresh approval.
  3. If the tool may have run before its response was lost, the outcome is reported unknown and reconciled by operation identity before any retry; non-idempotent effects are never replayed blindly.
- **Evidence status:** not shown.

### JOB-05 — Cancel unfinished delegated work

- **Acceptance criteria:**
  1. Through the application's job controls, Cancel stops admission of new units.
  2. Committed units stay inspectable across reload; unfinished units can be replaced or retried, with original order restored.
  3. Storage failure and revoked read permission are handled without losing committed results.
  4. Unknown remote execution stays charged until observed settlement; unrelated conversations survive.
- **Evidence status:** not shown.

### JOB-06 — Build and check a change with coding tools

- **Shared checks:** CHECK-01
- **Acceptance criteria:**
  1. Reading files, running tools and writing real folders are separately authorized.
  2. A reviewable diff is shown before any change is applied, and the applied files match the approved diff.
  3. Preview isolation, denied and outside-root writes, stale file versions, failed tests, cancellation and unknown tool outcomes are each tested, with reconciliation before retry.
  4. Prior files are preserved and failures are reported as failures, on frozen real tasks on the supported model.
- **Evidence status:** not shown.

## Operator: trust, change and integration

### OPS-01 — Revoke a reusable grant

- **Acceptance criteria:**
  1. The permission and its disclosure scope are visible and revocable in Settings.
  2. Revoking a permission also turns network answers off: new remote disclosures stop and a remote Send is refused with an inline explanation until the person turns network answers on again, after which the next Send records a fresh permission. Revocation never silently changes an active request's route.
  3. Outstanding execution ownership still settles; already disclosed bytes are not claimed to be recalled.
- **Evidence status:** source integration.

### OPS-02 — Evaluate a proposed improvement

- **Acceptance criteria:**
  1. Evaluation is independent of the proposer, against a declared baseline and held-out cases.
  2. Results are attributable, and failed experiments stay recorded.
  3. No result activates a candidate; an interrupted evaluation is never relabeled as acceptance.
- **Evidence status:** source integration.

### OPS-03 — Adopt or restore an accepted version

- **Acceptance criteria:**
  1. Only a configuration that passed its applicable gates is promoted, with explicit deployment authorization.
  2. After deployment, the served application and package identities match the intended bytes.
  3. A fresh browser works, and saved history and drafts stay usable, as do successful requests after an interruption.
  4. A failed rollout keeps the prior accepted configuration, with recovery evidence.
- **Evidence status:** not shown.

### OPS-04 — Earn credits by serving, spend them, and have an outsider verify the charge

- **Acceptance criteria:**
  1. The earner and the spender are two different people on their own machines with their own keys.
  2. The spender spends credits the same account earned by serving, or the result states explicitly which account earned and which spent.
  3. Both run one pinned commit.
  4. The outside verifier is a third person who does not run the ledger and verifies, from signed records only, without ledger or coordinator database access and with the coordinator's key obtained independently, the debit, every payout and the hold release.
  5. The route is the ordinary whole-model route, and the page discloses before Send that the serving computer can read the request; this is not confidential split inference.
  6. Completion, Stop during streaming and silent provider failure each settle correctly, with no hold left.
  7. For the split variant only, show the maximum charge and any adapter charge before Send. The signed records account for the total debit, each contributor’s share and any released hold. This does not replace the whole-model launch trade.
- **Evidence status:** not shown.

### OPS-05 — Use Reploid inside my application

- **Acceptance criteria:**
  1. An application composes the library through its public interfaces only, with its own host, storage and authorization ports.
  2. It receives only accepted results; failed or unknown storage outcomes never publish candidates.
  3. Cancel and shutdown settle owned resources without disrupting other consumers; uncertain remote ownership stays charged.
  4. An installed package outside the repository passes the same checks.
- **Evidence status:** source integration.

### OPS-06 — Connect an existing model client

- **Shared checks:** CHECK-01
- **Acceptance criteria:**
  1. Versioned OpenAI Chat Completions/Responses and Anthropic Messages adapters cover streaming event order, completion reasons, cancellation, tool-call and result boundaries, structured outputs, errors and usage.
  2. A published parameter matrix maps each sampling control faithfully or rejects it before execution; nothing is silently ignored.
  3. Host-owned credentials, grants and durable accepted output are preserved.
  4. Model-backed sessions through installed SDKs and clients pass, including tool results, continuation, cancellation and recovery. Protocol similarity is not conformance.
- **Evidence status:** not shown.

## Shared checks

### CHECK-01 — Control disclosure to contributors

- **Acceptance criteria:**
  1. Before Send, the page states where the request goes and who can read it, on the line above the message field.
  2. Settings explain the network-answers setting (on by default): what is sent and who receives it. With it on, the first Send records the contributor permission that covers the request and later Sends it covers reuse it, with no permission screen; each attempt's record cites the permission and names its recipients.
  3. Execution uses exactly the authorized recipients, model and inputs; a changed placement, disclosure kind, sharing scope or model needs renewed permission before disclosure.
  4. Nothing leaves the device without a stored permission that covers it, and none is recorded while network answers are off.
  5. Choosing this device (Device only) is shown beside Send as "Runs on this device", with a shield; a route another computer can read shows "Computer can read" with an eye. With no local model ready the draft is kept and the next step is shown, and no prompt traffic leaves the device to any peer or relay; with a local model ready the answer is produced on the device.
- **Evidence status:** not shown.

## Network acceptance scenarios

### NET-01 — Receive service while others are active

- **Acceptance criteria:**
  1. Two separate people with distinct, independently checkable tasks, histories and permissions send overlapping requests over shared physical contributors.
  2. Capacity joining, an idle supplier withdrawing, one request cancelled and an assigned executor lost, each as a separate control, leave unaffected work correct and durably saved.
  3. Affected output stays separate, replacement needs a fresh authorized attempt, and reservations settle or stay charged as unknown.
  4. Host failure domains, route and replica choices and per-person results are recorded, with no weights downloaded by either requester. Source runs and two tabs on one machine do not pass.
- **Evidence status:** source integration.

### NET-02 — Access a model my device cannot run

- **Acceptance criteria:**
  1. Each participating executor fails to run the model alone for a measured memory reason at the same pinned model, context and precision, under fixed per-contributor budgets.
  2. The combined route returns a complete, useful answer under the same budgets, without raising budgets or trimming prompts.
  3. Missing stages are reported, and replacement after lost state is a new authorized attempt.
- **Evidence status:** not shown.

### NET-03 — Join a busy network

- **Acceptance criteria:**
  1. Opening the page joins the network without a Join step. The browser applies saved opt-outs before reconnecting or offering resources.
  2. The page shows actual compatible availability: busy, preparing and unavailable are distinguishable, and peer count is not presented as available compute.
  3. Stale advertisements never turn into silent dispatch or replacement.
  4. A request is admitted, waits in a bounded queue, or is refused with a stated reason.
  5. When both are eligible, compare whole-model and split routes on the same [answer objective](poolday/participation-identity-routing.md#answer-priority-across-route-types). Answer priority is optional; lack of an eligible route still queues or refuses the request, and ranking cannot change who receives it without permission.
- **Evidence status:** source integration.

### NET-04 — Help make a missing model available

- **Acceptance criteria:**
  1. Acquisition prioritizes pieces that complete a useful route, then GPU preparation; the model is shown usable only when a full route is executable.
  2. Missing file consent and supplier departure are visible; authorized transfers resume, verified pieces survive restarts, and unverified partial data never becomes executable.
  3. Time and bytes to a runnable route are recorded, including unsuccessful preparation.
  4. Cold complementary stages are assigned automatically, without manual placement.
- **Evidence status:** not shown.

### NET-05 — Wait for capacity without losing my request

- **Acceptance criteria:**
  1. A request that finds its route full waits in a bounded first-in-first-out queue and shows Queued, instead of failing.
  2. Overflow, wait timeout and capacity refusal each fail with a declared reason.
  3. A queued attempt that never runs settles at zero charge with its hold released.
  4. Cancelling a wait means the request is never dispatched later; competing requests do not starve.
- **Evidence status:** source integration.

## Retired IDs

These IDs were merged into another entry or renamed, and are never reused. Recorded runs and older notes
that cite them refer to the entry named here.

| Retired ID | Now | What moved |
| --- | --- | --- |
| CHAT-02 | REQ-01 | Continue my conversation: its criteria are the follow-up criteria of REQ-01. |
| KEEP-02 | REQ-07 | Reconnect during a request: its criteria are the reconnecting criteria of REQ-07. |
| KEEP-05 | REQ-05 | Manage retained conversations: its criteria are the thread-management criteria of REQ-05. |
| JOB-04 | JOB-01 | Inspect a delegated result: its criteria are the result-inspection criteria of JOB-01. |
| TRUST-03 | GIVE-04 | Inspect contribution and execution costs: its criteria are the cost criteria of GIVE-04. |
| CHAT-01 | REQ-01 | Renamed when each section got one prefix: Ask and continue without downloading model weights. |
| CHAT-03 | REQ-02 | Renamed when each section got one prefix: Ask about a saved attachment. |
| CHAT-04 | REQ-03 | Renamed when each section got one prefix: Start with another supported model. |
| CHAT-05 | REQ-04 | Renamed when each section got one prefix: Inspect and copy an answer. |
| KEEP-01 | REQ-05 | Renamed when each section got one prefix: Reopen and manage saved history. |
| KEEP-03 | REQ-06 | Renamed when each section got one prefix: Stop one response. |
| KEEP-04 | REQ-07 | Renamed when each section got one prefix: Reconnect or retry an interrupted answer. |
| CONTRIB-01 | GIVE-01 | Renamed when each section got one prefix: Offer compute. |
| CONTRIB-02 | GIVE-02 | Renamed when each section got one prefix: Offer verified model files. |
| CONTRIB-03 | GIVE-03 | Renamed when each section got one prefix: Ask while contributing. |
| CONTRIB-04 | GIVE-04 | Renamed when each section got one prefix: Set contribution limits and see what contributing costs. |
| CONTRIB-05 | GIVE-05 | Renamed when each section got one prefix: Pause or withdraw contribution. |
| MESH-06 | GIVE-06 | Renamed when each section got one prefix: See which computers are ready and what each offers. |
| TRUST-02 | OPS-01 | Renamed when each section got one prefix: Revoke a reusable grant. |
| TRUST-04 | OPS-02 | Renamed when each section got one prefix: Evaluate a proposed improvement. |
| TRUST-05 | OPS-03 | Renamed when each section got one prefix: Adopt or restore an accepted version. |
| TRUST-06 | OPS-04 | Renamed when each section got one prefix: Earn credits by serving, spend them, and have an outsider verify the charge. |
| DEV-01 | OPS-05 | Renamed when each section got one prefix: Use Reploid inside my application. |
| DEV-02 | OPS-06 | Renamed when each section got one prefix: Connect an existing model client. |
| TRUST-01 | CHECK-01 | Renamed when each section got one prefix: Control disclosure to contributors. |
| MESH-01 | NET-01 | Renamed when each section got one prefix: Receive service while others are active. |
| MESH-02 | NET-02 | Renamed when each section got one prefix: Access a model my device cannot run. |
| MESH-03 | NET-03 | Renamed when each section got one prefix: Join a busy network. |
| MESH-04 | NET-04 | Renamed when each section got one prefix: Help make a missing model available. |
| MESH-05 | NET-05 | Renamed when each section got one prefix: Wait for capacity without losing my request. |

## Scenarios

| Scenario | Journeys exercised | Deployment variant | Acceptance boundary |
| --- | --- | --- | --- |
| Independent users under churn | REQ-01, REQ-06, REQ-07, NET-01, GIVE-05 | Distinct users and tasks over shared physical contributors; join, withdrawal, cancellation and assigned-owner loss | Useful survivor answers, isolated histories/grants, fresh retry and observed settlement; source simulation remains separate. |
| Existing client integration | OPS-06, JOB-03, REQ-06 | Versioned compatibility adapters, streaming, tools and structured outputs | Declared protocol and parameter semantics must pass installed-consumer checks; unsupported settings reject explicitly. |
| Bounded coding task | JOB-06, JOB-03, CHECK-01 | Authorized files, isolated preview, console feedback and reviewed real-folder writes | Complete task behavior and effect reconciliation require evidence; optional after basic chat. |
| Application composition | OPS-05, REQ-06, OPS-01 | Browser/native consumers with host-owned ports and independently installed packages | Public import, accepted delivery, persistence failures and settled shutdown require exact-package evidence. |
| Ordinary conversation | REQ-01, REQ-04, REQ-05, REQ-06, REQ-07 | Launch route: remote solo, one peer runs the whole model ([route table](product-specification.md#5-contribution-and-execution)); a two-stage browser/native split is a separate route that is not qualified | Existing scoped numerical/physical receipts must not be combined into an unrun signed release claim. |
| Acquire once, serve repeatedly | GIVE-01, GIVE-02, NET-04, REQ-01 | Cold route acquisition, interrupted supply, contributor restart, then prepared repeated requests | Verify piece retention and resumed transfer; measure acquisition, GPU preparation, route readiness and generation separately. Prepared requests must avoid repeated weight downloads. This acceptance remains open. |
| Replace with warm or cold capacity | REQ-07, NET-03, NET-04, CHECK-01 | Weights present/state absent versus both absent; long contexts and overlapping conversations | Explicit authorized retry, separate reconstruction cost and honest unavailable capacity; warm weights never imply transferred GPU state. Preserve prior output and unaffected conversations. Physical acceptance remains open. |
| Ordered network | REQ-01, GIVE-03, NET-01, REQ-07 | Two through seven stages; two overlapping requesters; signaling loss | [Actual source integration](https://github.com/clocksmith/reploid/blob/e543183bed54dfdf2b6e6139dd4c31c8686f47bd/artifacts/automatic-ordered-participation-20261013/README.md) uses injected numerical stages. Independent physical hosts and signed delivery remain separate. |
| Replicated larger model | NET-01, NET-02, NET-03, NET-05 | Twelve computers, three stages, four prepared replicas per stage | Intended capacity scenario; full-route admission, useful answers and independent failure domains need evidence. |
| Sustained concurrent demand | NET-01, NET-05, GIVE-04, GIVE-05, REQ-06, REQ-07 | Twenty conversations, sixty stage states, five states per computer on twelve computers | Intended scenario, not a supported setting. Prove memory, fair progress and settlement before increasing admission limits. Active states do not mean simultaneous GPU operations. |
| Mixed large mesh | REQ-03, GIVE-01, GIVE-02, NET-03, NET-04 | One hundred computers, several models, mixed file supply and compute | Intended scenario. Prove bounded discovery, compatible routing, preparation and replication within grants; do not broadcast every request to everyone. |
