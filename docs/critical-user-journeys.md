# Reploid Critical User Journeys

This is Reploid's one catalogue of critical user journeys: what people intend to
accomplish, the pass/fail criteria for each, and how far each has been shown. It is the only
place journeys and their acceptance criteria are written. Playwright specs
([`docs/status/playwright-cuj-map.json`](status/playwright-cuj-map.json)) and the public-page
runner ([`skills/public-journeys/journeys.json`](../skills/public-journeys/journeys.json)) cite
journeys by ID and own only fixtures, devices and run settings; the
[scoreboard](../reports/public-journeys/scoreboard.md) is generated from recorded runs. It is not
a list of supported configurations or another engineering queue. Implementation ordering,
milestones and plans stay private. The [chat contract](chat-mvp.md) and
[mesh architecture](open-mesh-architecture.md) explain the product and its mechanisms;
neither advances acceptance by itself.

It opens with [the public-page bar](#the-public-page-bar): the owner's four first-visit promises,
kept as a release checklist over catalogue journeys. The [catalogue](#catalogue) below groups
every journey by who is trying to do what.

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

These are the owner's rulings on how the page applies the journeys. The code that implements
them is the conversation controller
([`apps/poolday/host/decisions/conversation-controller.js`](../apps/poolday/host/decisions/conversation-controller.js)).

- **The bar is type and send.** Between opening the page and the first answer the visitor
  presses Send once. No sheet, permission prompt, Join step, charge, budget or authorization
  step stands in between.
- **The page may choose the model; it must say which.** With no model picked by the visitor,
  any ready model may answer. The model shown before Send, the model named on the answer and
  the model that served it are the same model, and the shown default follows availability as
  computers come and go, without the visitor acting.
- **A pick is kept.** A model the visitor picked is never replaced for them. When nothing
  serves it, the page says so and sends to no other model. A pick stays a pick across a reload;
  a choice the page made is not remembered as one.
- **Before Send the composer states where the question goes and who can read it.** A visitor
  who chose nothing, on a device that stores no model, asks a public computer; the composer
  names that computer kind, the model and "The answering computer can read your prompt."
  That sentence is shown on the line above the message field, not kept for a screen reader.
  With nobody to answer, the draft stays on the device.

### Checking them

- `npm run verify:public-answer -- --url <site> [--viewport mobile|desktop] [--follow-up]`
  ([`scripts/verify-public-answer.js`](../scripts/verify-public-answer.js)) walks the journeys in
  a fresh browser profile and prints what held and what did not. It sends one fixed public
  prompt to a public computer (two with `--follow-up`). It checks that who can read the prompt
  is visible beside the message field before Send, that one press produced the answer, that the composer, the answer row, the conversation and the stored execution record
  name one model, that a provider-signed receipt verifies when one was sent, and that the
  Computers view lists ready computers, shows where to contribute, and distinguishes enabled cached contribution from an active offer. The checker makes no changes to contribution settings. `npm run deploy` runs it after each deploy. For
  journey 3 (FIRST-03) it checks **discoverability only**: that the path to contribute is
  visible, not that a visitor can start contributing and become ready.
- **Contribution acceptance (separate check, desktop and mobile).** Journey 3 (FIRST-03) passes
  when a fresh visitor can contribute under the defaults, narrow or pause the offer, and retain those choices after reload. A second peer must observe readiness and withdrawal. Historical coverage of the explicit controls is available as a separate browser check,
  [`tests/e2e/cuj-04-contribute.spec.js`](../tests/e2e/cuj-04-contribute.spec.js)
  (`REPLOID_E2E_CONTRIBUTION=1`): real page, private room on the local signaling server, the
  smallest catalog model (Qwen 3.5 0.8B) and real WebGPU inference, desktop and mobile, storage,
  compute and both. It downloads about 1.2 GB and uses the GPU, so it is not in CI. Each journey
  sentence is recorded as pass, fail or not shown; the `2026-11-26` rerun on `61b0829fb`
  passed 28 of 28 sentences in both desktop and mobile combinations, rendering a dual-offer
  contributing device as one row.
- The public-page runner ([`skills/public-journeys/journeys.json`](../skills/public-journeys/journeys.json))
  holds procedures, devices, scenarios and budgets for runs that cite these journeys by ID; its
  results go to [`reports/public-journeys/runs.jsonl`](../reports/public-journeys/runs.jsonl), and
  [`scripts/record-public-journey-run.mjs`](../scripts/record-public-journey-run.mjs) generates the
  [scoreboard](../reports/public-journeys/scoreboard.md) from them. Only a `pass` tied to a tested
  build SHA counts; a journey with no such result is unverified.
- [Desktop and mobile account and credit check](../tests/e2e/cuj-07-credits-and-settlement.spec.js) runs in
  `npm run test:e2e:ui`. Two fresh Chromium profiles test saved contribution preferences, pair a native
  host by code, and check the displayed charge against a signed account statement. The answer is scripted;
  the loopback ledger signs the actual settlements. Mobile uses a 390 × 844 viewport.
- [`tests/unit/first-answer-defaults.test.js`](../tests/unit/first-answer-defaults.test.js) holds
  the decisions behind the first answer (REQ-01 criteria 7–11): the automatic computer and model, following
  availability, a held Send while computers are being found or while the automatic choice is still provisional
  (inside the session's bounded discovery wait, 8 s from connecting, when no model is named as ready and a Send goes
  to the choice the wait settles on), and kept picks.

A run of the check on one day shows that the journeys held for that browser, on that network,
with the computers then online. It is not a statement about capacity or reliability.

## How journeys are described

The catalogue has three kinds of entry. Each section uses one ID prefix, so an ID says where
its entry lives: REQ (requester), GIVE (contributor), JOB (delegated work), OPS (trust, change and
integration), CHECK (shared checks), NET (network scenarios) and FIRST (the public-page bar).

- **User journeys** are grouped by who is trying to do what: the [requester](#requester), the
  [contributor](#contributor), and the operator, for [delegated work](#operator-delegated-work)
  and for [trust, change and integration](#operator-trust-change-and-integration). Groups stay
  between four and eight journeys, so no actor's work hides in a long list.
- **Shared checks** ([CHECK-01](#shared-checks)) are privacy and authorization rules that many
  journeys must meet. A journey names the ones that apply in its **Shared checks** field instead
  of restating them. Revoking a grant (OPS-01) and verifying a charge (OPS-04) remain journeys.
- **Network acceptance scenarios** ([NET-01 to NET-05](#network-acceptance-scenarios)) are
  system behavior with no separate user goal: concurrency, split execution, busy networks, missing
  coverage and queues. Journeys and deployment scenarios exercise them.

Each entry has an actor and trigger, starting conditions, a main flow, observable success,
interruption and recovery, variants, acceptance evidence, numbered pass/fail acceptance criteria
and an evidence status. Variants reuse an entry rather than creating another goal for every
topology; adding a route stage does not add a user goal. An ID is never reused: a merged or renamed entry
is listed under [retired IDs](#retired-ids) with the entry that now holds its criteria, so the
numbering within a prefix may have gaps.

## Evidence and acceptance

- **Source integration:** linked tests and receipts identify exercised owners,
  injected numerical work and failure controls. They do not establish hardware
  capacity or deployed operation.
- **Physical acceptance:** a retained receipt must bind runtime/archive, model,
  application, providers, placements, resource limits and observed outputs. An
  older or different package's pass does not qualify changed bytes.
- **Release qualification:** the applicable journey must pass on one frozen
  browser/native/runtime/model combination, including fresh and returning users.
  None of the links below grants general N-stage release acceptance.
- **Publication:** the target is output visible only after durable acceptance.
  Physical streaming or preserved text alone does not establish transactional
  publication. Unpublished output must remain hidden; saved text is not a GPU
  checkpoint. Canonical component proof and ordinary physical chat remain
  distinct until integrated for the declared configuration.

Evidence entries point to relevant starting evidence, not blanket journey passes.
Where no physical result is identified, that acceptance remains open. Attachments,
independent jobs and speculative execution have their own gates; they do not
become prerequisites for otherwise qualified ordinary chat.

**Evidence status.** Every journey's **Evidence status** field starts with one of
`not shown`, `source integration`, `physical acceptance` or `release qualified`: the
highest rung of the ladder above that **every** one of its acceptance criteria has reached
on the current code. Physical acceptance and release qualification name the retained
receipt or the commit they ran on. Narrower evidence (some criteria, or an older package)
is named after the status with its scope; it does not raise the status. No journey is
release qualified today.

## Acquisition, residency and recovery paths

Avoiding repeated acquisition and retaining useful verified pieces are explicit
objectives. These four paths are variants of the existing journeys, not new
queues or claims of working recovery:

| Path | Starting point and intended outcome | Existing journeys |
| --- | --- | --- |
| Cold acquisition | Required verified pieces are missing. Authorized transfers complete useful stage coverage, followed by GPU preparation and a runnable route. | GIVE-01, GIVE-02, NET-04, REQ-01 |
| Prepared service | Weights are resident and executable. Requests reuse them and move authorized inputs, activations and outputs without downloading weights again; conversation state remains separately admitted. | REQ-01, NET-01 |
| Warm replacement | A replacement already has the required weights, but lacks this conversation's inference state. Check execution readiness separately, then reconstruct from authorized history for an explicit fresh attempt. | REQ-07, NET-03 |
| Cold replacement | The replacement lacks both weights and inference state. Show acquisition and reconstruction requirements; offer an explicit restart or unavailable capacity rather than promising transparent continuation. | REQ-07, NET-04 |

For each applicable run, record missing verified bytes, actual supplier throughput,
retries and verification cost, GPU preparation, time to complete a runnable route,
state reconstruction, prefill and decode separately. Also retain end-to-end time
and overlap, so parallel phases are not double counted. Measure how often requests
encounter missing weights, bytes avoided through retention, and whether preparation
finishes before the contributing computer leaves. Peer supply does not remove
bandwidth cost; no bottleneck is presumed dominant in both cold and resident use.

Ordinary layer execution retains each stage's inference state locally. Warm
weights do not provide a conversation checkpoint. If a future, separately qualified
recovery contract transfers state, measure bytes and latency by model, context and
active-conversation count, including attention caches, recurrent/convolution state
and required replay history. Sparse attention alone does not establish retained
state size, and KV transfer is not assumed cheap. Current recovery uses explicit
authorized retry; portable checkpoints and transparent failover remain excluded
by [RD-CANON/1](roadmap/rd-canon-1.md).

## Catalogue

| Group | Who | Outcomes | Journeys |
| --- | --- | --- | --- |
| [Requester](#requester) | A visitor or returning requester | Ask, continue, attach, choose or download a model, inspect and copy, reopen and manage history, stop, reconnect and retry. | REQ-01, REQ-02, REQ-03, REQ-04, REQ-05, REQ-06, REQ-07 |
| [Contributor](#contributor) | A device owner | Offer compute or model files, ask while contributing, set limits and see the cost, pause, and see what the mesh offers. | GIVE-01, GIVE-02, GIVE-03, GIVE-04, GIVE-05, GIVE-06 |
| [Operator: delegated work](#operator-delegated-work) | An operator or application developer | Submit and inspect jobs, coordinate subtasks, approve tool actions, cancel, and build a checked change. | JOB-01, JOB-02, JOB-03, JOB-05, JOB-06 |
| [Operator: trust, change and integration](#operator-trust-change-and-integration) | An operator or application developer | Revoke a grant, evaluate and adopt a change, settle credits, embed Reploid and connect an existing client. | OPS-01, OPS-02, OPS-03, OPS-04, OPS-05, OPS-06 |
| [Shared checks](#shared-checks) | Every journey that discloses input | Disclosure and authorization | CHECK-01 |
| [Network acceptance scenarios](#network-acceptance-scenarios) | The mesh | Concurrency, split execution, busy networks, missing coverage, queues | NET-01, NET-02, NET-03, NET-04, NET-05 |

## Requester

### REQ-01 — Ask and continue without downloading model weights

- **Actor and trigger:** A requester opens Reploid to ask a question. Follow-up (formerly CHAT-02): A returning requester asks a follow-up.
- **Starting conditions:** A supported model has eligible prepared capacity. No model pick, approval screen, charge or budget step is required. Follow-up (formerly CHAT-02): Saved messages exist; eligible contributors may differ from the previous request.
- **Main flow:** 1. Open replo.id; the page joins the mesh and names the automatically chosen model, the computer kind and that the answering computer can read the prompt → 2. Type and press Send once; Send authorizes the disclosed attempt → 3. Read the streamed, durably accepted answer. Picking a model is optional; a pick stays pinned and is never replaced ([first-visit rules](#rules-that-follow-from-them)). Follow-up (formerly CHAT-02): 1. Open the conversation and see saved history → 2. Submit a follow-up and authorize additional recipients if needed → 3. Read the durably accepted response.
- **Successful outcome:** A useful, complete answer addresses the question accurately, or explicitly identifies insufficient knowledge instead of inventing facts. It remains in history; the requester acquires no weights. Prepared contributors reuse resident weights without downloading them again per request. Basic-chat acceptance does not depend on attachment qualification. Follow-up (formerly CHAT-02): The answer uses the authorized context, is saved once, and leaves concurrent conversations isolated. Reused weights avoid reacquisition; retained conversation state and reconstruction from saved history are measured separately.
- **Interruption and recovery:** Unavailable capacity is explicit. Interrupted published output remains; retry is a new authorized attempt. Follow-up (formerly CHAT-02): Only published output survives. Explicit retry creates a new attempt; history does not restore lost GPU state.
- **Variants:** Phone/desktop requester; browser/native contributors; 1/2/N stages; prepared service or waiting for cold acquisition through NET-04; unfamiliar first use without coaching. Record the separate readiness and service phases above. An eligible local model can also be prepared under the browser download policy. The zero-weight check uses a ready remote model. Follow-up (formerly CHAT-02): Phone/browser requester; browser/native hosts; 1/2/N stages; reused/new residents; overlapping routes.
- **Acceptance evidence:** [ordered chat/entry source tests](../tests/unit/ordered-partition-chat-entry.test.js); [retained short physical conversation/recovery](https://github.com/clocksmith/reploid/blob/e543183bed54dfdf2b6e6139dd4c31c8686f47bd/artifacts/live-conversation-20261012/README.md). These cover different scopes/packages; signed N-stage release and transactional publication milestones (DR-5) remain open. Follow-up (formerly CHAT-02): [ordered chat/entry source tests](../tests/unit/ordered-partition-chat-entry.test.js); [conversation isolation/history tests](../tests/unit/chat-workspace.test.js); [retained short physical conversation/recovery](https://github.com/clocksmith/reploid/blob/e543183bed54dfdf2b6e6139dd4c31c8686f47bd/artifacts/live-conversation-20261012/README.md); exact-package durable release: transactional publication milestones (DR-5).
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
- **Evidence status:** not shown. Criteria 1–5: not shown. Criterion 2 has source tests ([first-answer defaults](../tests/unit/first-answer-defaults.test.js)); no observation of unfamiliar people (criterion 4) and no frozen answer-quality review (criterion 5) is retained. Criterion 6 (first visit, from FIRST-01): not shown. The retained deployed runs demonstrate automatic entry and discovery of compute: the public-answer walk at 9aa668035 and the scored fresh-profile batches on the deployed build at bbc49a7ec (every session found its model listed Ready within 60 s, on the tested network, sequentially). Nothing on the page shows that it found peers supplying model files, so GIVE-06 criterion 5 is not shown for storage. The revised opt-out policy requires a fresh and a returning-profile check. Criteria 7–11 (first answer, from FIRST-02): source integration. Current build verification on `main` covers `c58c26d79` and `a182f056e` (`tests/unit/first-answer-defaults.test.js`, `tests/e2e/cuj-02-ask-and-models.spec.js`), and the `2026-12-02` mobile `verify:public-answer` check passed on deployed `5ff455d5e` (`2.7s`, one press, visible disclosure, signed receipt). **Failed live run:** on `2026-12-01`, a desktop run on `replo.id` (release SHA not recorded; [runs.jsonl](../reports/public-journeys/runs.jsonl), ask scenario) lost the first two prompts with `"Workspace history outcome is unknown"`. **Historical passes (older builds):** on deployed `bbc49a7ec` (tested network, sequential sessions only), 20/20 explicit picks in a scored fresh-profile batch were answered by the picked model with a verifying receipt and first visit reached 8/8 usable answers (7/8 with verified provider identity); on deployed `9aa668035`, desktop and mobile public-answer walks passed with one press, visible disclosure above the message field, and an explicit pick; and on an older deployed bundle (`a87fb1b17`, without `c58c26d79` and `a182f056e`), 3/3 fresh-browser first sends passed. **Missing evidence:** a retest of the deployed fix (`c58c26d79` and `a182f056e`) on `replo.id` to re-establish `physical acceptance`, plus remote networks, concurrent visitors, and follow-ups in a scored batch (criteria 12–15). Criteria 12–15 (follow-up, formerly CHAT-02): source integration. Physical acceptance on an older ordered-route package: the [installed journeys on the faster candidate](https://github.com/clocksmith/reploid/blob/d77f295967c5cf064cf16c9978fed0be7765ae7f/artifacts/faster-candidate-20261015/journeys/README.md) pass 13/13 (follow-up, reload, two concurrent requesters, isolated cancellation). Not re-run on the current page's whole-model route in a scored batch.

### REQ-02 — Ask about a saved attachment

- **Actor and trigger:** A requester asks about material in an existing draft or thread.
- **Starting conditions:** The saved attachment fits the supported format and size, and permission includes its text.
- **Main flow:** 1. Open the saved draft or thread → 2. Submit a question with scoped consent → 3. Open source references in the answer.
- **Successful outcome:** The answer addresses the question accurately, with factual claims supported by the cited passages, or explicitly identifies insufficient evidence. Authorized passages arrive in order, and usable citations navigate to the supporting source. Citation presence alone is insufficient.
- **Interruption and recovery:** Keep the attachment and draft after failure; never silently drop input to fit a route.
- **Variants:** One/multiple attachments; follow-up reuse; changed recipients; long context.
- **Acceptance evidence:** [attachment passages/history/export controls](../tests/unit/document-comparison.test.js); application acceptance (REP-7). Factual/citation qualification remains separate and incomplete; it does not gate basic chat.
- **Shared checks:** CHECK-01
- **Acceptance criteria:**
  1. Before execution the request binds the attachment's input scope, the operation, the model and the recipients; changed input, wrong operation, expired or revoked permission are refused before anything is sent.
  2. Authorized passages arrive in order and nothing is dropped silently to fit a route.
  3. Every material claim in the answer is supported by a cited passage, or the answer says the evidence is insufficient; citations open the supporting source. Citation presence alone does not pass.
  4. After a failure the attachment and draft are kept.
- **Evidence status:** not shown. Permission and passage handling have source tests; factual and citation qualification is incomplete.

### REQ-03 — Start with another supported model

- **Actor and trigger:** A requester wants a different model for a new conversation.
- **Starting conditions:** The model and any adapter have an eligible declared configuration.
- **Main flow:** 1. Open model choices → 2. Start a new thread with the chosen model → 3. Submit and see that exact model execute.
- **Successful outcome:** The selected model identity is preserved; an unavailable choice is not silently substituted.
- **Interruption and recovery:** Keep the draft and original conversation if preparation fails.
- **Variants:** Ready/busy/preparing models; compatible adapters; local or distributed route.
- **Acceptance evidence:** [model/adapter substitution tests](../tests/unit/chat-workspace.test.js); application acceptance (REP-7). Model-specific physical/release evidence must be attached before support is claimed.
- **Shared checks:** CHECK-01
- **Acceptance criteria:**
  1. Only models that are actually available are offered as ready; the selected model is the one that executes, by the answer's record and receipt.
  2. A pick that nothing serves is never replaced: the page says so and sends to no other model.
  3. A pick stays a pick across a reload; a choice the page made is not remembered as one.
  4. If preparation fails, the draft and the original conversation are kept.
  5. An explicit download for chat shows its confirmation and live progress; the exact downloaded model becomes selected on this device, the draft is kept throughout, and nothing is sent until Send.
  6. A device that cannot run the downloaded model says why (a GPU limit is distinct from missing files) and keeps the files without offering to download them again.
  7. Answer on keeps model, LoRA and computer overrides optional. For a chosen LoRA, an eligible provider reuses the active adapter or verifies and prepares the exact cached or fetchable pack. The answer names the executed adapter; if unavailable, keep the draft and explain why without substituting.
- **Evidence status:** not shown. Criteria 1–4: source integration ([first-answer defaults](../tests/unit/first-answer-defaults.test.js), model substitution tests). Criterion 1 has historical physical evidence on an older deployed build: 20/20 explicit picks answered by the picked model on `bbc49a7ec`, tested network, sequential (deployed retest on current `main` remains open). Criteria 5–6 (download for chat, from FIRST-03 and the public runner): not shown. FIRST-03 recorded the explicit download only in [phone-width download check](../tests/e2e/cuj-01-first-visit-and-mesh.spec.js); the public runner has no passing run.

### REQ-04 — Inspect and copy an answer

- **Actor and trigger:** A requester wants to use or understand a response.
- **Starting conditions:** An answer or retained published partial answer is visible.
- **Main flow:** 1. Read the response → 2. Optionally expand its contributing-stage details or sources → 3. Copy text or code.
- **Successful outcome:** Copied content matches the visible accepted response; assigned contributors and unknown metrics are distinguishable.
- **Interruption and recovery:** Copy and history inspection remain available after contributors depart.
- **Variants:** Themes, phone widths, code, citations, 1/2/N stages, absent timing. An answer from a public computer carries a provider-signed receipt that the page verifies; a verified signature shows what was signed, not that the answer is correct or that the computation was honest (carried over from the archived Poolday receipt journey).
- **Acceptance evidence:** [activity/browser evidence](https://github.com/clocksmith/reploid/blob/e543183bed54dfdf2b6e6139dd4c31c8686f47bd/artifacts/ordered-chat-activity-20261013/README.md); [presentation tests](../tests/e2e/cuj-02-ask-and-models.spec.js). No fresh physical-phone acceptance is implied.
- **Acceptance criteria:**
  1. Streaming and completed answers keep stable message nodes, readable prose and code, working source links, selection and scroll position, and a visible composer with keyboard focus.
  2. Copy yields exactly the visible accepted text.
  3. Assigned contributors and unknown metrics are distinguishable in the details; missing timing stays unknown.
  4. Copy and details stay available after the contributors leave, on both themes and at phone widths.
- **Evidence status:** source integration ([presentation tests](../tests/e2e/cuj-02-ask-and-models.spec.js)). No fresh physical-phone run is retained.

### REQ-05 — Reopen and manage saved history

- **Actor and trigger:** A returning requester reloads or upgrades the app. Managing threads (formerly KEEP-05): A requester organizes or exports their work.
- **Starting conditions:** There are committed conversations and saved drafts. Managing threads (formerly KEEP-05): Saved threads exist, possibly with active attempts.
- **Main flow:** 1. Open the app → 2. Select a saved thread → 3. Inspect history and edit its restored draft. Managing threads (formerly KEEP-05): 1. Open thread actions → 2. Rename, archive or export the selected conversation → 3. Return to the desired thread.
- **Successful outcome:** The same committed messages and drafts return without redispatching old requests. Managing threads (formerly KEEP-05): Organization affects the selected thread; export reflects its retained accepted messages.
- **Interruption and recovery:** Storage failure is explicit; unreadable history is not overwritten with an empty success state. Managing threads (formerly KEEP-05): Archiving does not implicitly cancel inference; cancellation stays a separate explicit action.
- **Variants:** Fresh/returning installation; upgrade; browser restart; interrupted prior attempt. Saved conversations live in this browser's storage; no account-synchronized, cross-device history is claimed (carried over from the archived Poolday records journey). Managing threads (formerly KEEP-05): Long history; archived active thread; phone drawer; failed storage write.
- **Acceptance evidence:** [draft transaction tests](../tests/unit/chat-draft-transactions.test.js); [retained short physical conversation/recovery](https://github.com/clocksmith/reploid/blob/e543183bed54dfdf2b6e6139dd4c31c8686f47bd/artifacts/live-conversation-20261012/README.md); frozen upgrade acceptance: transactional publication milestones (DR-5). Managing threads (formerly KEEP-05): [workspace tests](../tests/unit/chat-workspace.test.js); [conversation UI tests](../tests/e2e/cuj-02-ask-and-models.spec.js). Exact upgrade and publication acceptance remains separate.
- **Acceptance criteria:**
  1. After a reload, browser restart or upgrade, the same committed messages and drafts return.
  2. No old request is sent again on reopening.
  3. A storage failure is reported; unreadable history is never overwritten with an empty success state.
  4. A successful request after an interruption still works in the reopened app.
  5. Rename, archive and export affect only the selected thread.
  6. An export contains exactly that thread's retained accepted messages.
  7. Archiving an active thread does not cancel its inference.
  8. A failed storage write is reported and leaves the thread unchanged.
- **Evidence status:** source integration. Criteria 1–4: source integration. Physical acceptance on an older package: transactional history restored after reload in the [signed completion journey](https://github.com/clocksmith/reploid/blob/d77f295967c5cf064cf16c9978fed0be7765ae7f/artifacts/signed-completion-journey-20261013/README.md). Upgrade acceptance on a frozen release is not shown. Criteria 5–8 (managing threads, formerly KEEP-05): source integration ([workspace tests](../tests/unit/chat-workspace.test.js)).

### REQ-06 — Stop one response

- **Actor and trigger:** A requester no longer needs a running answer.
- **Starting conditions:** One or more conversations are active.
- **Main flow:** 1. Select the response and press Stop → 2. Observe Stopping while cleanup is pending → 3. See the attempt settle.
- **Successful outcome:** No further output is published for the stopped attempt; unrelated conversations and weights survive.
- **Interruption and recovery:** Unknown or failed cleanup remains visible and charged; offer Retry stopping when supported.
- **Variants:** Queued/acquiring/prefilling/decoding attempts; overlapping stops; shared contributors.
- **Acceptance evidence:** [ordered runner controls](https://github.com/clocksmith/reploid/blob/e543183bed54dfdf2b6e6139dd4c31c8686f47bd/artifacts/ordered-route-runner-20261013/README.md); [scoped physical cleanup/retry](https://github.com/clocksmith/reploid/blob/e543183bed54dfdf2b6e6139dd4c31c8686f47bd/artifacts/cleanup-failure-20261012/README.md); concurrent long exact-package acceptance: transactional publication milestones (DR-5).
- **Acceptance criteria:**
  1. After Stop no further output is published for that attempt.
  2. Stopping is visibly distinct from settled; partial text stays.
  3. Unrelated conversations and resident weights survive.
  4. Unknown or failed cleanup stays visible and charged, with Retry stopping where supported.
- **Evidence status:** source integration. A one-operator dry run on a real model on the charged whole-model route (Reploid bbc49a7ec with 0f4da29bb and 88c253471) stopped during streaming and settled at zero charge with the hold released; it is one operator on one machine and does not qualify concurrent stops.

### REQ-07 — Reconnect or retry an interrupted answer

- **Actor and trigger:** A requester wants another attempt after failure. Reconnecting (formerly KEEP-02): A requester loses signaling or an execution connection.
- **Starting conditions:** A prior attempt and its published partial output remain visible. Reconnecting (formerly KEEP-02): An authorized attempt is running.
- **Main flow:** 1. Inspect the failure and whether replacement needs model acquisition or conversation reconstruction → 2. Choose Retry and approve any changed recipients → 3. Read a separate new response after eligible capacity is ready. Reconnecting (formerly KEEP-02): 1. Observe the connection state → 2. Reconnect when possible → 3. Continue receiving accepted output or choose an explicit retry.
- **Successful outcome:** The old response remains distinct; retry uses a fresh attempt and only authorized context. Reconnecting (formerly KEEP-02): Healthy authorized execution survives signaling loss; lost execution state is reported honestly.
- **Interruption and recovery:** Repeated failure leaves both attempts inspectable; no silent continuation from lost model state. Warm weights do not establish state readiness. Cold replacement can remain unavailable; acquisition or reconstruction failure preserves the original published answer. Reconnecting (formerly KEEP-02): Preserve published output and keep unknown remote allocations charged until settlement.
- **Variants:** Any failed stage; warm replacement with weights but missing conversation state; cold replacement missing both; native/browser replacement; revoked prior grant. Measure acquisition, preparation and authorized reconstruction separately. Reconnecting (formerly KEEP-02): Bootstrap loss; healthy data channel; contributor departure at any stage; independent networks.
- **Acceptance evidence:** [ordered chat/entry source tests](../tests/unit/ordered-partition-chat-entry.test.js); [retained short physical conversation/recovery](https://github.com/clocksmith/reploid/blob/e543183bed54dfdf2b6e6139dd4c31c8686f47bd/artifacts/live-conversation-20261012/README.md); signed N-stage replacement and durable publication remain open in transactional publication milestones (DR-5). Reconnecting (formerly KEEP-02): [automatic network source integration](https://github.com/clocksmith/reploid/blob/e543183bed54dfdf2b6e6139dd4c31c8686f47bd/artifacts/automatic-ordered-participation-20261013/README.md); [retained short physical conversation/recovery](https://github.com/clocksmith/reploid/blob/e543183bed54dfdf2b6e6139dd4c31c8686f47bd/artifacts/live-conversation-20261012/README.md); independent-network and signed N-stage acceptance remain open in combined-capacity acceptance (DR-6).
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
- **Evidence status:** not shown. Criteria 1–4: source integration. Physical acceptance on an older package: explicit retry after contributor loss in the [installed journeys on the faster candidate](https://github.com/clocksmith/reploid/blob/d77f295967c5cf064cf16c9978fed0be7765ae7f/artifacts/faster-candidate-20261015/journeys/README.md). Criteria 5–8 (reconnecting, formerly KEEP-02): source integration. Physical acceptance on an older ordered-route package: contributor loss 7/7 in the [installed journeys on the faster candidate](https://github.com/clocksmith/reploid/blob/d77f295967c5cf064cf16c9978fed0be7765ae7f/artifacts/faster-candidate-20261015/journeys/README.md). Independent networks are not shown. Criteria 9–10 (interruptions, from the public runner): not shown the public runner has no passing run.

## Contributor

### GIVE-01 — Offer compute

- **Actor and trigger:** A device owner chooses to help answer questions.
- **Starting conditions:** An eligible browser/native executor has explicit limits and a compatible model plan.
- **Main flow:** 1. Open a supported browser with compute enabled (the default) or enable a native host → 2. Observe preparation within its limits → 3. Check readiness when preparation completes.
- **Successful outcome:** The device serves admitted work within its permissions and limits.
- **Interruption and recovery:** Show missing supply and failed preparation; retain cleanup ownership rather than advertising false readiness.
- **Variants:** Browser/native; assigned entry/middle/final stage; resident/cold model. Whole-model browser contributor: one tab loads one complete model, advertises it, answers compatible requests, signs receipts and stops; keeping a tab open is voluntary and promises no uptime (carried over from the archived Poolday browser-compute journey).
- **Acceptance evidence:** [host preparation](https://github.com/clocksmith/reploid/blob/e543183bed54dfdf2b6e6139dd4c31c8686f47bd/artifacts/ordered-host-preparation-20261013/README.md); [host lifecycle tests](../tests/unit/work-swarm-lifecycle.test.js). Physical N-stage host qualification remains open.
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
- **Evidence status:** not shown. Criteria 1–5: source integration ([host lifecycle tests](../tests/unit/work-swarm-lifecycle.test.js)). Physical acceptance on an older package: bounded contribution 7/7 in the [installed journeys on the faster candidate](https://github.com/clocksmith/reploid/blob/d77f295967c5cf064cf16c9978fed0be7765ae7f/artifacts/faster-candidate-20261015/journeys/README.md). Under the previous explicit-choice policy, the local contribution journey check ([tests/e2e/cuj-04-contribute.spec.js](../tests/e2e/cuj-04-contribute.spec.js), 2026-11-26, on 14bbff6f7 with the piece-index change of 555f3a20f; one Mac, a local server and a private room, headless Chromium profiles, the real Qwen 3.5 0.8B model and WebGPU; mobile is an emulated 390 px viewport) showed readiness and Stop for a browser whole-model contributor on desktop and mobile, and it served one admitted answer; idling, failed preparation and stopping during work are not exercised. Not shown: the deployed page, a physical phone, and peers on separate machines or networks. Criteria 6–10 (contributing by default, from FIRST-03 and the public runner): not shown end to end for the revised defaults. Desktop download and opt-out checks passed. On one M3 and an isolated public room with no answering peer, pre-release Chrome fetched all 18 shards once, verified 1,155,350,214 persisted model bytes, and fetched zero shards on reload. On the exact release bundle at 06c6d7560, both a saved profile opt-out and private-room discovery produced zero shard requests. The release-bundle positive control reached the first requests with transfers intercepted. [Complete pre-release transfer](../reports/fleet-browser/20261128/automatic-model-download-pre-release.json) · [Release controls](../reports/fleet-browser/20261128/automatic-model-download-release.json). The previous explicit-choice flow passed the local contribution journey check ([tests/e2e/cuj-04-contribute.spec.js](../tests/e2e/cuj-04-contribute.spec.js), 2026-11-26, on 14bbff6f7 with the piece-index change of 555f3a20f; one Mac, a local server and a private room, headless Chromium profiles, the real Qwen 3.5 0.8B model and WebGPU; mobile is an emulated 390 px viewport): all six combinations of desktop or mobile with storage, compute or both pass (mobile with both on its second attempt; the first stopped on "Insufficient browser storage" in the headless profile). A fresh device reports Not sharing and the download dialog ticks no sharing choice; the device reports ready for exactly the chosen offer and storage alone never starts compute; another peer lists the offer and, for compute, gets an answer from it, and for storage, fetches verified pieces from it with no catalog weight request; Pause all in Computers stops both and the other peer then lists the device offering nothing. Criterion 6 also holds in the public-answer walk on the deployed page. Not shown: the deployed page, a physical phone, and peers on separate machines or networks. The output-token counts come from the public runner and have no passing run.

### GIVE-02 — Offer verified model files

- **Actor and trigger:** A device owner permits supplying cached model pieces.
- **Starting conditions:** Verified pieces exist; a separate bounded file-sharing grant is available.
- **Main flow:** 1. Open a browser with verified files and sharing enabled (the default) or enable a native host → 2. See the available files → 3. Inspect supplied bytes and remaining allowance.
- **Successful outcome:** Only permitted verified pieces are supplied and transfers consume the persistent allowance.
- **Interruption and recovery:** Restart does not silently renew the allowance. Resume interrupted acquisition within renewed or still-valid grants; retain and verify committed pieces across restarts rather than reacquiring them. Supply withdrawal preserves already verified recipient pieces within retention policy.
- **Variants:** Storage-only or compute+storage; replacement supplier; interrupted/resumed transfer; process restart; contended or slow supply. Record actual throughput, transferred/verified bytes and avoided reacquisition.
- **Acceptance evidence:** custody acceptance (REP-5). Weight supply (the empty-cache variant: demand, one bounded offer, approval, verified pieces, served bytes): the acceptance test is the [production-transport weight-supply check](../tests/integration/weight-supply-transport.test.js), two peers on the real room transport's envelope codec and frame registry, where served bytes count only after the consumer's signed delivery confirmation and removing either frame type from the registry stops the flow; the [in-memory weight-supply scenarios](../tests/integration/weight-supply-acceptance.test.js) are a fast check on a loopback that skips frame validation. [Persistent transfer-budget tests](../tests/unit/native-supply-budget.test.js) and [source verification tests](../tests/unit/work-partition-blake3-source.test.js). Receipts must identify the model and ledger; compute consent alone is insufficient.
- **Acceptance criteria:**
  1. Cached-only sharing serves only bytes already cached and verified, never fetches missing metadata or pieces, and leaves a piece without local verification material unavailable.
  2. Bounded acquisition covers metadata, pieces and retries under an explicit allowance whose usage persists across reloads and competing tabs, so concurrent activity cannot overspend it; interrupted transfers, exhausted budgets and retry accounting are tested.
  3. Full-model seeding is a separate grant that shows its resource scope before approval; neither cached-only nor bounded sharing implies it.
  4. After a reload or interruption the inventory is rebuilt from verified metadata and actual cached bytes; stale inventory is not proof of custody.
  5. A restart does not silently renew the allowance, and Stop aborts an in-flight transfer while keeping its charges.
- **Evidence status:** source integration ([transfer-budget tests](../tests/unit/native-supply-budget.test.js)). Physical acceptance on an older package: bounded contribution 7/7 and full-model seeding 7/7 in the [installed journeys on the faster candidate](https://github.com/clocksmith/reploid/blob/d77f295967c5cf064cf16c9978fed0be7765ae7f/artifacts/faster-candidate-20261015/journeys/README.md). On the current page, the local contribution journey check ([tests/e2e/cuj-04-contribute.spec.js](../tests/e2e/cuj-04-contribute.spec.js), 2026-11-26, on 14bbff6f7 with the piece-index change of 555f3a20f; one Mac, a local server and a private room, headless Chromium profiles, the real Qwen 3.5 0.8B model and WebGPU; mobile is an emulated 390 px viewport) shows cached-only sharing of a model downloaded for answering supplying verified pieces to a fresh peer with no catalog weight request, and Pause withdrawing the offer; the downloaded model stores its piece index with the approved download, so cached-only sharing fetches nothing. Allowance persistence, interrupted transfers, full-model seeding and restarts are not exercised by it. Not shown: the deployed page, a physical phone, and peers on separate machines or networks.

### GIVE-03 — Ask while contributing

- **Actor and trigger:** A contributor also starts their own conversation.
- **Starting conditions:** Their contribution and requester permissions are separate.
- **Main flow:** 1. Leave contribution enabled → 2. Submit a personal question → 3. Follow both activities independently.
- **Successful outcome:** The personal conversation receives service without sharing unrelated histories or exceeding admitted capacity.
- **Interruption and recovery:** Stopping the personal answer does not withdraw all contribution; withdrawing compute settles affected work explicitly.
- **Variants:** Requester on entry/middle/final host; shared resident weights; concurrent remote requests.
- **Acceptance evidence:** [automatic network source integration](https://github.com/clocksmith/reploid/blob/e543183bed54dfdf2b6e6139dd4c31c8686f47bd/artifacts/automatic-ordered-participation-20261013/README.md); [ordered runner controls](https://github.com/clocksmith/reploid/blob/e543183bed54dfdf2b6e6139dd4c31c8686f47bd/artifacts/ordered-route-runner-20261013/README.md). Injected numerical source controls are not physical combined-capacity acceptance.
- **Shared checks:** CHECK-01
- **Acceptance criteria:**
  1. With contribution on, the owner's own conversation is served without exposing unrelated histories or exceeding admitted capacity.
  2. Stopping the personal answer does not withdraw contribution.
  3. Withdrawing compute settles the affected work explicitly and does not cancel the personal conversation.
- **Evidence status:** source integration. Physical acceptance on an older package: sharing while chatting in the [signed completion journey](https://github.com/clocksmith/reploid/blob/d77f295967c5cf064cf16c9978fed0be7765ae7f/artifacts/signed-completion-journey-20261013/README.md).

### GIVE-04 — Set contribution limits and see what contributing costs

- **Actor and trigger:** A device owner wants bounded resource use. Seeing the cost (formerly TRUST-03): A requester or contributor checks what the mesh is doing.
- **Starting conditions:** Contribution has explicit memory, compute and transfer policies. Seeing the cost (formerly TRUST-03): Observed attempt and resource receipts exist.
- **Main flow:** 1. Review current usage and limits → 2. Set supported allowances → 3. Observe admission respecting the resulting budget. Seeing the cost (formerly TRUST-03): 1. Open secondary network details → 2. Inspect assigned stages, timings and resource observations → 3. Adjust supported limits or stop.
- **Successful outcome:** New work is rejected or queued predictably when it cannot be admitted; unknown allocations remain charged. Seeing the cost (formerly TRUST-03): Measurements identify their scope; connected peers, allocated bytes, physical RAM, GPU time and token rate are not conflated.
- **Interruption and recovery:** Lowering limits cannot erase outstanding ownership or silently claim immediate GPU preemption. Seeing the cost (formerly TRUST-03): Missing measurements stay unknown; lost remote contact does not prove freed resources.
- **Variants:** Browser/native co-hosting; per-attempt state; shared physical GPU; retained cleanup debt. Seeing the cost (formerly TRUST-03): N-stage timing; native/browser hosts; stored history; co-hosted processes. The contribution records list recent executions on this device; they do not establish delivery or earnings (carried over from the archived Poolday records journey).
- **Acceptance evidence:** [memory settlement tests](../tests/unit/partition-memory-settlement.test.js); combined-capacity acceptance (DR-6). Shared physical-device enforcement remains open; per-executor accounting is not equivalent. Seeing the cost (formerly TRUST-03): [activity evidence](https://github.com/clocksmith/reploid/blob/e543183bed54dfdf2b6e6139dd4c31c8686f47bd/artifacts/ordered-chat-activity-20261013/README.md); [memory observation tests](../tests/unit/partition-memory-observation.test.js). Live requester timing, energy and device-wide accounting require their own evidence.
- **Acceptance criteria:**
  1. Approved schedules, power, temperature and memory bounds, bandwidth rates and cumulative transfer allowances are enforced where the platform supports them; unsupported sensors and controls are declared, and a setting alone is not claimed as enforcement.
  2. Equipment and network authorization is required, including for workplace resources.
  3. Foreground activity or a crossed limit reduces new admission, settles owned work safely and keeps unknown cleanup owned.
  4. Limits survive a restart; lowering a limit never erases outstanding ownership or claims immediate GPU preemption.
  5. Actual resource consumption is measured and reported alongside any reward.
  6. Each measurement names its scope; connected peers, allocated bytes, physical memory, GPU time and token rate are never conflated.
  7. Missing measurements stay unknown, and lost contact is never shown as freed resources.
  8. A contributor can see the actual resource consumption of their contribution, including foreground impact where it can be measured.
- **Evidence status:** not shown. Criteria 1–5: not shown. Persisted byte and storage budgets have source tests; rate and host-impact controls are missing. Criteria 6–8 (seeing the cost, formerly TRUST-03): not shown. Live requester timing, energy and device-wide accounting have no retained evidence; activity and memory observation have source tests.

### GIVE-05 — Pause or withdraw contribution

- **Actor and trigger:** A contributor needs their device back.
- **Starting conditions:** Preparation or inference may be outstanding.
- **Main flow:** 1. Choose Stop contribution → 2. Observe affected work settling → 3. See idle only after owned resources settle.
- **Successful outcome:** Unrelated conversations survive and a new contribution cannot be closed by an older stop.
- **Interruption and recovery:** Failed cleanup remains retryable; file supply remains governed by its separate permission.
- **Variants:** Acquisition/execution/idle; overlapping stops; replacement sessions; native shutdown.
- **Acceptance evidence:** [host lifecycle tests](../tests/unit/work-swarm-lifecycle.test.js); [scoped physical cleanup/retry](https://github.com/clocksmith/reploid/blob/e543183bed54dfdf2b6e6139dd4c31c8686f47bd/artifacts/cleanup-failure-20261012/README.md). Demanding signed N-stage and native-provider teardown acceptance remains configuration-specific.
- **Acceptance criteria:**
  1. Stop contribution shows affected work settling and reports idle only after owned resources settle.
  2. Overlapping stops coalesce, and an older stop cannot close a newer contribution.
  3. Failed cleanup stays owned and retryable; file supply follows its own permission.
  4. Unrelated conversations survive.
  5. Pause stops the device and another peer sees it stop; Pause all persists across a reload, and asking still works after it.
- **Evidence status:** not shown. Criteria 1–4: source integration ([host lifecycle tests](../tests/unit/work-swarm-lifecycle.test.js)). Physical acceptance on an older package: [scoped physical cleanup/retry](https://github.com/clocksmith/reploid/blob/e543183bed54dfdf2b6e6139dd4c31c8686f47bd/artifacts/cleanup-failure-20261012/README.md). On the current page, the local contribution journey check ([tests/e2e/cuj-04-contribute.spec.js](../tests/e2e/cuj-04-contribute.spec.js), 2026-11-26, on 14bbff6f7 with the piece-index change of 555f3a20f; one Mac, a local server and a private room, headless Chromium profiles, the real Qwen 3.5 0.8B model and WebGPU; mobile is an emulated 390 px viewport) shows Pause all in Computers stopping compute and file sharing together, the Settings file switch reading the same state, and another peer listing the device offering nothing within 90 s; overlapping stops and failed cleanup are not exercised by it. Not shown: the deployed page, a physical phone, and peers on separate machines or networks. Criterion 5 (pause, from FIRST-03 and the public runner): not shown the local contribution journey check showed Pause all and the peer seeing it stop (see criteria 1–4); persistence across reload and asking afterwards have no passing public run.

### GIVE-06 — See which computers are ready and what each offers

- **Actor and trigger:** A visitor is curious about the mesh or is troubleshooting.
- **Starting conditions:** The page has joined the network; this view is never required before asking.
- **Main flow:** 1. Open the Computers view from the same page → 2. Read which computers are ready and what each offers → 3. Close it and continue.
- **Successful outcome:** Ready computers are listed with what each offers (the model it serves, file supply where present) and why a computer is not used, while the visitor's own conversation and Send are unaffected.
- **Interruption and recovery:** Computers that leave drop out of the list; a stale entry is never used for dispatch because it is listed.
- **Variants:** Desktop/phone; no computers ready; this device contributing or not.
- **Acceptance evidence:** [public-answer walk](../scripts/verify-public-answer.js), run after each deploy.
- **Acceptance criteria:**
  1. The view opens from the same page, without leaving the experience.
  2. Each ready computer shows the model it serves, and whether it supplies model files.
  3. This device's own state (sharing or not) is shown.
  4. Send stays usable while the view is open and after it closes.
  5. Without any press, the page finds the computers that are ready, the models they serve and the peers that supply model files.
  6. A computer offering both compute and model files is one entry; turning its compute off leaves its file sharing on that entry.
- **Evidence status:** not shown. Criteria 1–4: source integration. Criteria 1, 3 and 4, and criterion 2 for served models, hold in the public-answer walk on the deployed 9aa668035. Whether a computer supplies model files (criterion 2) and this device's own offers (criterion 3) are shown by the Offers fact in the local contribution journey check ([tests/e2e/cuj-04-contribute.spec.js](../tests/e2e/cuj-04-contribute.spec.js), 2026-11-26, on 14bbff6f7 with the piece-index change of 555f3a20f; one Mac, a local server and a private room, headless Chromium profiles, the real Qwen 3.5 0.8B model and WebGPU; mobile is an emulated 390 px viewport). A device offering both is one row: in a rerun of the desktop and mobile both-combinations (2026-11-26, on 61b0829fb with its rebuilt bundles, same setup, 28 of 28 sentences pass in each) the other peer lists it once, Offers "Compute · Ready / Model files · Sharing", under the name its This computer shows. Its requester and contributor connections are grouped only on a link its requester key signs for the contributor key that connection proves. Not shown on the deployed page. Criteria 5–6 (discovery and single entry, from FIRST-01 and the public runner): not shown. FIRST-01 records that nothing on the deployed page shows peers supplying model files; the single entry is shown only in the local contribution journey check.

## Operator: delegated work

### JOB-01 — Submit an independent job and inspect its results

- **Actor and trigger:** A requester submits bounded work whose units can finish independently. Inspecting results (formerly JOB-04): A requester wants to understand completed delegated work.
- **Starting conditions:** The operation, input scope, model and limits are supported and separately authorized. Inspecting results (formerly JOB-04): A job has retained results and provenance.
- **Main flow:** 1. Submit the job → 2. Observe completed and pending units → 3. Collect committed results in original order. Inspecting results (formerly JOB-04): 1. Open the job → 2. Inspect unit outcomes and evidence → 3. Use or export the accepted results.
- **Successful outcome:** One accepted result exists per unit; retries need not imply exactly-once execution. Inspecting results (formerly JOB-04): Completed work, failed experiments and unqualified capabilities remain distinguishable.
- **Interruption and recovery:** Keep committed units and retry unfinished ones after contributor loss. Inspecting results (formerly JOB-04): Missing evidence is reported; a departed worker does not erase committed results.
- **Variants:** Embedding/indexing or other qualified operations; many workers; reordered delivery. Inspecting results (formerly JOB-04): Independent job, agent subtask, evaluated change; partial completion.
- **Acceptance evidence:** [durable job tests](../tests/unit/pool-peer-pack-job.test.js) and [independent-unit acceptance fixture](../tests/e2e/cuj-08-self-improvement.spec.js); durable job foundation (REP-1). Indexing remains deferred; generation permission does not authorize another operation. Inspecting results (formerly JOB-04): [durable job tests](../tests/unit/pool-peer-pack-job.test.js) and [independent-unit acceptance fixture](../tests/e2e/cuj-08-self-improvement.spec.js). Those supporting surfaces do not establish ordinary chat release qualification.
- **Acceptance criteria:**
  1. Each unit has exactly one accepted result; retries need not imply exactly-once remote execution.
  2. Committed units survive contributor loss and reload; only unfinished units are retried.
  3. Results are collected in original order; duplicate inclusion and superseded attempts are rejected.
  4. Generation permission does not authorize another operation.
  5. Unit outcomes, failed experiments and unqualified capabilities are distinguishable.
  6. Missing evidence is reported as missing.
  7. A departed worker does not erase committed results, and accepted results can be used or exported.
- **Evidence status:** source integration. Criteria 1–4: source integration ([durable job tests](../tests/unit/pool-peer-pack-job.test.js)), with older installed interrupted-job controls on one machine. Criteria 5–7 (inspecting results, formerly JOB-04): source integration ([durable job tests](../tests/unit/pool-peer-pack-job.test.js)).

### JOB-02 — Let an agent coordinate bounded subtasks

- **Actor and trigger:** A requester delegates a goal with a bounded scope.
- **Starting conditions:** Permitted operations, budgets and completion criteria are explicit.
- **Main flow:** 1. Submit the goal → 2. Observe authorized subtask progress → 3. Inspect the combined result and its evidence.
- **Successful outcome:** The result distinguishes completed, failed and uncertain work without granting the agent extra authority.
- **Interruption and recovery:** Cancel remaining work while retaining committed subresults and unresolved ownership.
- **Variants:** Independent tasks versus dependent stages; local/remote workers; repeated subtasks.
- **Acceptance evidence:** [X journey registry](x/critical-user-journeys.md); [job policy tests](../tests/unit/pool-peer-pack-job-policy.test.js). Agent coordination is not established by split-model token execution.
- **Acceptance criteria:**
  1. The agent acts only within the permitted operations, budgets and completion criteria; delegation never grants it extra authority.
  2. The combined result distinguishes completed, failed and uncertain work, with evidence for each.
  3. Cancel stops remaining subtasks while committed subresults and unresolved ownership are kept.
- **Evidence status:** not shown. Agent coordination of subtasks is not integrated; split-model token execution does not establish it.

### JOB-03 — Approve a tool action

- **Actor and trigger:** A requester reviews an agent’s proposed action.
- **Starting conditions:** The proposed action, arguments, recipients and effects are available for review.
- **Main flow:** 1. Inspect the proposal → 2. Approve or decline its exact scope → 3. See the observed outcome.
- **Successful outcome:** Only the approved action executes; a model score never substitutes for permission.
- **Interruption and recovery:** If the tool may have executed before its response was lost, report outcome unknown and reconcile using its operation identity and authoritative outcome record. Retry only under the tool’s declared idempotency contract or after establishing that no effect occurred; otherwise require explicit resolution without blind replay. Fresh approval alone cannot prevent duplicate external effects. Changed arguments or recipients additionally require the applicable fresh authorization.
- **Variants:** Local/remote tools; disclosure versus mutation; delayed/expired approval; response lost after execution; idempotent versus non-idempotent effects.
- **Acceptance evidence:** [Zero authority boundaries](zero/critical-user-journeys.md); [X approval journeys](x/critical-user-journeys.md). Tool permission is separate from compute and file supply.
- **Shared checks:** CHECK-01
- **Acceptance criteria:**
  1. Only the approved action, with the approved arguments and recipients, executes; a model score never substitutes for permission.
  2. Changed arguments or recipients need fresh approval.
  3. If the tool may have run before its response was lost, the outcome is reported unknown and reconciled by operation identity before any retry; non-idempotent effects are never replayed blindly.
- **Evidence status:** not shown. Approve and decline have source evidence in the Zero and X workspaces; outcome-unknown reconciliation is not shown.

### JOB-05 — Cancel unfinished delegated work

- **Actor and trigger:** A requester withdraws a running job.
- **Starting conditions:** Some units may be committed while others are running or queued.
- **Main flow:** 1. Cancel the remaining job → 2. Observe stop/settlement → 3. Retain already accepted results.
- **Successful outcome:** No newly unauthorized units are admitted and previously committed results remain inspectable.
- **Interruption and recovery:** Unknown remote execution stays charged until observed settlement; retry only unfinished authorized units.
- **Variants:** Worker loss; overlapping stops; partial job; storage failure.
- **Acceptance evidence:** [durable job tests](../tests/unit/pool-peer-pack-job.test.js) and [independent-unit acceptance fixture](../tests/e2e/cuj-08-self-improvement.spec.js); durable jobs and contribution acceptance (REP-3). Job cancellation is separate from generation-state recovery.
- **Acceptance criteria:**
  1. Through the application's job controls, Cancel stops admission of new units.
  2. Committed units stay inspectable across reload; unfinished units can be replaced or retried, with original order restored.
  3. Storage failure and revoked read permission are handled without losing committed results.
  4. Unknown remote execution stays charged until observed settlement; unrelated conversations survive.
- **Evidence status:** not shown in the application. Library interruption controls exist (source integration); the ordinary host and UI path is not shown.

### JOB-06 — Build and check a change with coding tools

- **Actor and trigger:** A requester wants an agent to make a bounded code change and demonstrate its behavior.
- **Starting conditions:** A supported model and authorized workspace are selected; reading files, running tools and modifying real folders have separate scopes.
- **Main flow:** 1. Describe the change and authorize required reads → 2. Review a proposed edit and run permitted checks in an isolated preview → 3. Inspect console/test feedback and a concrete diff → 4. Approve the exact real-folder changes and verify the result.
- **Successful outcome:** The requested behavior passes declared checks, the applied files match the approved diff, and unrelated files remain intact. An unsuccessful proposal is reported as unsuccessful.
- **Interruption and recovery:** Denied writes, changed file versions and unavailable tools stop the affected action. Reconcile unknown external effects under JOB-03 before retry; preserve existing files and accepted results when cancellation occurs.
- **Variants:** Browser preview; host file ports; native workspace adapters; read-only review; failed checks; concurrent file edits.
- **Acceptance evidence:** [tool authority journey](zero/critical-user-journeys.md); application implementation and acceptance queue (REP-7). Existing tool components do not qualify this complete coding workflow; its integration follows basic chat.
- **Shared checks:** CHECK-01
- **Acceptance criteria:**
  1. Reading files, running tools and writing real folders are separately authorized.
  2. A reviewable diff is shown before any change is applied, and the applied files match the approved diff.
  3. Preview isolation, denied and outside-root writes, stale file versions, failed tests, cancellation and unknown tool outcomes are each tested, with reconciliation before retry.
  4. Prior files are preserved and failures are reported as failures, on frozen real tasks on the supported model.
- **Evidence status:** not shown. Existing tool components do not qualify the complete workflow.

## Operator: trust, change and integration

### OPS-01 — Revoke a reusable grant

- **Actor and trigger:** A requester removes permission for future work.
- **Starting conditions:** A reusable grant exists and its scope is inspectable.
- **Main flow:** 1. Open the grant → 2. Revoke it → 3. See network answers turned off and remote requests refused until they are turned on again.
- **Successful outcome:** Revocation blocks further authorized steps as defined by the contract and cannot be silently renewed.
- **Interruption and recovery:** Already disclosed bytes cannot be recalled; outstanding execution ownership still requires settlement.
- **Variants:** Queued/running requests; changed recipients; disconnected contributor.
- **Acceptance evidence:** [thread grant tests](../tests/unit/chat-thread-grants.test.js); [ordered grant tests](../tests/unit/ordered-partition-grants.test.js); exact-package revocation acceptance: transactional publication milestones (DR-5).
- **Acceptance criteria:**
  1. The permission and its disclosure scope are visible and revocable in Settings.
  2. Revoking a permission also turns network answers off: new remote disclosures stop and a remote Send is refused with an inline explanation until the person turns network answers on again, after which the next Send records a fresh permission. Revocation never silently changes an active request's route.
  3. Outstanding execution ownership still settles; already disclosed bytes are not claimed to be recalled.
- **Evidence status:** source integration ([thread grant tests](../tests/unit/chat-thread-grants.test.js)).

### OPS-02 — Evaluate a proposed improvement

- **Actor and trigger:** An operator reviews a change intended to improve behavior.
- **Starting conditions:** A proposal, baseline, evaluator and bounded permissions are declared.
- **Main flow:** 1. Inspect the proposal → 2. Run independent evaluation → 3. Compare retained benefits, regressions and failures.
- **Successful outcome:** Evaluation results are attributable and do not automatically activate a candidate.
- **Interruption and recovery:** Failed experiments stay recorded; interrupted evaluation cannot be relabeled as acceptance.
- **Variants:** Policy/tool/runtime proposal; held-out cases; reversible changes.
- **Acceptance evidence:** [evaluated improvement tests](../tests/unit/improvement-episode.test.js); [X evaluation journeys](x/critical-user-journeys.md). Ordinary retries and multiple agents are not demonstrated self-improvement.
- **Acceptance criteria:**
  1. Evaluation is independent of the proposer, against a declared baseline and held-out cases.
  2. Results are attributable, and failed experiments stay recorded.
  3. No result activates a candidate; an interrupted evaluation is never relabeled as acceptance.
- **Evidence status:** source integration ([evaluated improvement tests](../tests/unit/improvement-episode.test.js)).

### OPS-03 — Adopt or restore an accepted version

- **Actor and trigger:** An authorized operator chooses a qualified change or rollback.
- **Starting conditions:** Exact candidate and accepted identities, evaluation and rollback data are available.
- **Main flow:** 1. Review applicable gates → 2. Authorize adoption or restoration → 3. Verify the served/loaded identities and returning-user journey.
- **Successful outcome:** The intended bytes run and retained histories/drafts remain usable; unrelated experiments stay inactive.
- **Interruption and recovery:** Failed rollout preserves the prior accepted configuration and explicit recovery evidence.
- **Variants:** Browser/native/runtime releases; reversible policy; fresh/existing installations.
- **Acceptance evidence:** [evaluated improvement tests](../tests/unit/improvement-episode.test.js); release gates (ALL-6). Approval alone does not qualify numerical, lifecycle or application behavior.
- **Acceptance criteria:**
  1. Only a configuration that passed its applicable gates is promoted, with explicit deployment authorization.
  2. After deployment, the served application and package identities match the intended bytes.
  3. A fresh browser works, and saved history and drafts stay usable, as do successful requests after an interruption.
  4. A failed rollout keeps the prior accepted configuration, with recovery evidence.
- **Evidence status:** not shown. Deployment checks served identities on every deploy (9aa668035 most recently); returning-user and rollback acceptance on a frozen release are not shown.

### OPS-04 — Earn credits by serving, spend them, and have an outsider verify the charge

- **Actor and trigger:** One person serves another person's request on their own machine to earn credits; another person spends credits on a request; a third person checks the charge.
- **Starting conditions:** The earner and the spender are different people on their own machines, each with their own key, and both run one pinned Reploid commit. A ledger is running and signs settlement statements with a coordinator key.
- **Main flow:** 1. The earner serves on the ordinary whole-model route → 2. The spender pays for a request with credits → 3. Each exports their signed records → 4. The outsider verifies the debit, every payout and every hold release from those records.
- **Successful outcome:** The outsider confirms, from signed records alone, that the debit, payouts and releases are what the signed terms say.
- **Interruption and recovery:** Stop during streaming and a silent provider each settle with no hold left; an incomplete record set exports as incomplete with its reason.
- **Variants:** Completion; Stop during streaming; silent provider failure; the same account earning and spending, or two named accounts. Separately qualified variant: spend credits on a split route, with any adapter charge in the quote and signed shares for each contributor.
- **Acceptance evidence:** [Verify a trade](verify-a-trade.md#run-a-trade-between-two-people).
- **Acceptance criteria:**
  1. The earner and the spender are two different people on their own machines with their own keys.
  2. The spender spends credits the same account earned by serving, or the result states explicitly which account earned and which spent.
  3. Both run one pinned commit.
  4. The outside verifier is a third person who does not run the ledger and verifies, from signed records only, without ledger or coordinator database access and with the coordinator's key obtained independently, the debit, every payout and the hold release.
  5. The route is the ordinary whole-model route, and the page discloses before Send that the serving computer can read the request; this is not confidential split inference.
  6. Completion, Stop during streaming and silent provider failure each settle correctly, with no hold left.
  7. For the split variant only, show the maximum charge and any adapter charge before Send. The signed records account for the total debit, each contributor’s share and any released hold. This does not replace the whole-model launch trade.
- **Evidence status:** not shown. Two rehearsals exist and do not qualify it: a one-operator rehearsal across four processes on one machine with test keys (Reploid 3cdffd76a..4e5995ce5), and a one-operator dry run with a real model on one machine, in which one person held all three keys and ran the outsider check (Reploid bbc49a7ec with 0f4da29bb and 88c253471). Neither has two people, two machines or an independent verifier.

### OPS-05 — Use Reploid inside my application

- **Actor and trigger:** An application developer wants distributed execution without adopting Reploid’s UI or credential system.
- **Starting conditions:** The developer selects a supported package and supplies host, storage and authorization ports under their application’s policies.
- **Main flow:** 1. Compose the library through its public interfaces → 2. Submit authorized work → 3. Receive accepted results through application-owned delivery and persistence → 4. Cancel outstanding work and shut down cleanly.
- **Successful outcome:** The application receives only accepted results and preserves its own interface, credentials and storage authority. Shutdown settles owned resources without disrupting other consumers.
- **Interruption and recovery:** Failed or unknown storage outcomes cannot publish candidate results. Revocation stops further admission; uncertain remote ownership remains charged until observed settlement. Restart uses explicit authorized recovery rather than assuming retained GPU state.
- **Variants:** Browser/native composition; injected ports; independent consumers sharing prepared capacity; installed package outside the repository; cancellation and shutdown failures.
- **Acceptance evidence:** [public library consumer harness](../tests/library-package-acceptance.js); [typed public contracts](../tests/types/library-contracts.ts); [browser cancellation controls](../tests/unit/browser-library-cancellation.test.js). These identify component and consumer checks, not full signed N-stage acceptance; exact-package release gates (ALL-6) remain applicable.
- **Acceptance criteria:**
  1. An application composes the library through its public interfaces only, with its own host, storage and authorization ports.
  2. It receives only accepted results; failed or unknown storage outcomes never publish candidates.
  3. Cancel and shutdown settle owned resources without disrupting other consumers; uncertain remote ownership stays charged.
  4. An installed package outside the repository passes the same checks.
- **Evidence status:** source integration ([public library consumer harness](../tests/library-package-acceptance.js)).

### OPS-06 — Connect an existing model client

- **Actor and trigger:** An application developer wants a supported model client to use authorized Reploid capacity.
- **Starting conditions:** An explicitly versioned compatibility adapter and its supported parameters, host credentials and model capabilities are available.
- **Main flow:** 1. Configure the client through the documented public adapter → 2. Submit supported messages and generation settings → 3. Consume accepted streaming events and completion metadata → 4. Cancel or close the client and observe settlement.
- **Successful outcome:** Supported parameters preserve declared semantics, unsupported parameters fail explicitly before execution, and accepted output reaches the application without exposing unpublished candidates.
- **Interruption and recovery:** Protocol errors, capacity loss, revoked grants and unknown persistence outcomes remain distinguishable. Tool outcomes require JOB-03 reconciliation; reconnecting does not silently replay external effects.
- **Variants:** OpenAI Chat Completions/Responses; Anthropic Messages; tool calls/results; structured outputs; seed/top_p; browser/native consumers; streaming and nonstreaming calls.
- **Acceptance evidence:** [existing library consumer harness](../tests/library-package-acceptance.js); compatibility implementation queue (REP-7). This is a compatibility target, not a claim that all listed protocols or settings are currently supported.
- **Shared checks:** CHECK-01
- **Acceptance criteria:**
  1. Versioned OpenAI Chat Completions/Responses and Anthropic Messages adapters cover streaming event order, completion reasons, cancellation, tool-call and result boundaries, structured outputs, errors and usage.
  2. A published parameter matrix maps each sampling control faithfully or rejects it before execution; nothing is silently ignored.
  3. Host-owned credentials, grants and durable accepted output are preserved.
  4. Model-backed sessions through installed SDKs and clients pass, including tool results, continuation, cancellation and recovery. Protocol similarity is not conformance.
- **Evidence status:** not shown. An installed Chat Completions adapter passes with injected computation (source integration); model-backed compatibility is not shown. A raw-HTTP model-backed run passed on 0.1.5 ([receipt](../reports/release-015-qualification/signed-api-and-cancellation.json)); no installed SDK client was run.

## Shared checks

A journey that sends input anywhere names CHECK-01 in its **Shared checks** field and must meet
it on every path, including retries, reconnects and changed placements.

### CHECK-01 — Control disclosure to contributors

- **Actor and trigger:** A requester decides which computers may receive their input and derived data.
- **Starting conditions:** The selected model, actual recipients and input scope are known.
- **Main flow:** 1. Read where the request goes and who can read it, above the message field → 2. Send, which records the covering permission under the network-answers setting, or choose this device → 3. Inspect the bound attempt.
- **Successful outcome:** Execution uses exactly the authorized recipients, model and inputs; changed placement cannot inherit broader consent.
- **Interruption and recovery:** A changed placement, disclosure kind, sharing scope or model is not covered by an earlier permission; a new one is recorded on the next Send before anything is disclosed, and an active attempt never switches to it.
- **Variants:** All stage recipients and coordinator relays; reuse; an optional speculative drafter adds a recipient.
- **Acceptance evidence:** [ordered grant tests](../tests/unit/ordered-partition-grants.test.js); [deadline controls](https://github.com/clocksmith/reploid/blob/e543183bed54dfdf2b6e6139dd4c31c8686f47bd/artifacts/ordered-disclosure-deadline-20261013/README.md). Exact physical signed journey remains separately gated.
- **Acceptance criteria:**
  1. Before Send, the page states where the request goes and who can read it, on the line above the message field.
  2. Settings explain the network-answers setting (on by default): what is sent and who receives it. With it on, the first Send records the contributor permission that covers the request and later Sends it covers reuse it, with no permission screen; each attempt's record cites the permission and names its recipients.
  3. Execution uses exactly the authorized recipients, model and inputs; a changed placement, disclosure kind, sharing scope or model needs renewed permission before disclosure.
  4. Nothing leaves the device without a stored permission that covers it, and none is recorded while network answers are off.
  5. Choosing this device (Device only) is shown beside Send as "Runs on this device", with a shield; a route another computer can read shows "Computer can read" with an eye. With no local model ready the draft is kept and the next step is shown, and no prompt traffic leaves the device to any peer or relay; with a local model ready the answer is produced on the device.
- **Evidence status:** not shown. Criteria 1–4: source integration ([ordered grant tests](../tests/unit/ordered-partition-grants.test.js)). Criterion 1 has historical deployed evidence: visible above the message field on `9aa668035` in the public-answer walk (deployed retest on current `main` remains open). Criterion 5 (device only, from the public runner): not shown the public runner has no passing run.

## Network acceptance scenarios

System behavior the journeys rely on. They have no separate user goal; journeys and the
deployment scenarios below exercise them.

### NET-01 — Receive service while others are active

- **Actor and trigger:** A requester asks while other conversations are using the mesh.
- **Starting conditions:** A compatible route can admit another private conversation state.
- **Main flow:** 1. Submit the question → 2. Observe admitted execution or an honest queue → 3. Receive a streamed answer independently.
- **Successful outcome:** Conversations make bounded progress and cannot read or cancel each other’s state.
- **Interruption and recovery:** Cancel or fail one attempt while survivors continue; unknown ownership remains reserved.
- **Variants:** Shared/disjoint routes; replicas; multiple requester roles; uneven stage speeds.
- **Acceptance evidence:** [automatic network source integration](https://github.com/clocksmith/reploid/blob/e543183bed54dfdf2b6e6139dd4c31c8686f47bd/artifacts/automatic-ordered-participation-20261013/README.md); [ordered runner controls](https://github.com/clocksmith/reploid/blob/e543183bed54dfdf2b6e6139dd4c31c8686f47bd/artifacts/ordered-route-runner-20261013/README.md); physical fairness and long concurrency acceptance: combined-capacity acceptance (DR-6).
- **Acceptance criteria:**
  1. Two separate people with distinct, independently checkable tasks, histories and permissions send overlapping requests over shared physical contributors.
  2. Capacity joining, an idle supplier withdrawing, one request cancelled and an assigned executor lost, each as a separate control, leave unaffected work correct and durably saved.
  3. Affected output stays separate, replacement needs a fresh authorized attempt, and reservations settle or stay charged as unknown.
  4. Host failure domains, route and replica choices and per-person results are recorded, with no weights downloaded by either requester. Source runs and two tabs on one machine do not pass.
- **Evidence status:** source integration (injected numerical stages). The physical two-person demonstration is not shown.

### NET-02 — Access a model my device cannot run

- **Actor and trigger:** A requester selects a model requiring combined capacity.
- **Starting conditions:** An eligible complete route exists with the necessary authorized pieces and budgets.
- **Main flow:** 1. Choose the supported model → 2. Authorize the actual route → 3. Receive a complete answer without local weights.
- **Successful outcome:** The workload succeeds collaboratively under limits that prevent each executor running it alone.
- **Interruption and recovery:** Missing stages are explicit; replacement requires a new authorized attempt when state was lost.
- **Variants:** 2/N stages; uneven layer ranges; three stages with four replicas each on twelve computers.
- **Acceptance evidence:** [runtime/source composition](https://github.com/clocksmith/reploid/blob/e543183bed54dfdf2b6e6139dd4c31c8686f47bd/artifacts/ordered-route-integration-20261013/README.md); combined-capacity acceptance (DR-6). The twelve-computer deployment and capacity advantage remain acceptance targets.
- **Acceptance criteria:**
  1. Each participating executor fails to run the model alone for a measured memory reason at the same pinned model, context and precision, under fixed per-contributor budgets.
  2. The combined route returns a complete, useful answer under the same budgets, without raising budgets or trimming prompts.
  3. Missing stages are reported, and replacement after lost state is a new authorized attempt.
- **Evidence status:** not shown. Configured multistage composition has source evidence; no run shows a model that no participant could run alone.

### NET-03 — Join a busy network

- **Actor and trigger:** A new requester opens the app while prepared capacity is occupied.
- **Starting conditions:** Discovery is available; connected peers may be busy or incompatible.
- **Main flow:** 1. Open the app → 2. See actual compatible availability → 3. Submit when admitted or remain in a bounded queue.
- **Successful outcome:** Peer count does not promise available compute; the user can distinguish busy, preparing and unavailable.
- **Interruption and recovery:** Stale advertisements cannot turn into silent dispatch or replacement without approval.
- **Variants:** Fresh requester; expired offers; all replicas busy; bootstrap alternative.
- **Acceptance evidence:** [discovery controls](https://github.com/clocksmith/reploid/blob/e543183bed54dfdf2b6e6139dd4c31c8686f47bd/artifacts/ordered-discovery-20261013/README.md); [automatic network source integration](https://github.com/clocksmith/reploid/blob/e543183bed54dfdf2b6e6139dd4c31c8686f47bd/artifacts/automatic-ordered-participation-20261013/README.md). Sustained independent-network acceptance remains open.
- **Acceptance criteria:**
  1. Opening the page joins the network without a Join step. The browser applies saved opt-outs before reconnecting or offering resources.
  2. The page shows actual compatible availability: busy, preparing and unavailable are distinguishable, and peer count is not presented as available compute.
  3. Stale advertisements never turn into silent dispatch or replacement.
  4. A request is admitted, waits in a bounded queue, or is refused with a stated reason.
  5. When both are eligible, compare whole-model and split routes on the same [answer objective](poolday/participation-identity-routing.md#answer-priority-across-route-types). Answer priority is optional; lack of an eligible route still queues or refuses the request, and ranking cannot change who receives it without permission.
- **Evidence status:** source integration ([discovery controls](https://github.com/clocksmith/reploid/blob/e543183bed54dfdf2b6e6139dd4c31c8686f47bd/artifacts/ordered-discovery-20261013/README.md)). The automatic join in criterion 1 was observed on the deployed page (REQ-01 criterion 6). Sustained independent-network acceptance is not shown.

### NET-04 — Help make a missing model available

- **Actor and trigger:** A contributor offers capacity for incomplete model coverage.
- **Starting conditions:** The model is authorized but a required stage or verified supply is absent.
- **Main flow:** 1. Choose to contribute → 2. Observe authorized acquisition prioritizing pieces that complete a useful route, then GPU preparation → 3. See the model become usable only when a full route is executable.
- **Successful outcome:** Readiness reflects complete eligible coverage, not merely connected nodes or downloaded pieces. Useful retained pieces reduce future missing bytes and repeated acquisition; measured route readiness includes supplier throughput and preparation.
- **Interruption and recovery:** Missing file consent or supplier departure is visible. Resume authorized transfers and preserve verified pieces across restarts; unverified partial data never becomes executable merely because a transfer resumed.
- **Variants:** Cold acquisition; complementary stages; replacement supplier; cold replacement; demand-driven replicas; contributor departure before preparation completes. Record time and bytes to a runnable route, and unsuccessful preparation as well as completed service.
- **Acceptance evidence:** [stage preparation](https://github.com/clocksmith/reploid/blob/e543183bed54dfdf2b6e6139dd4c31c8686f47bd/artifacts/ordered-host-preparation-20261013/README.md); [automatic network source integration](https://github.com/clocksmith/reploid/blob/e543183bed54dfdf2b6e6139dd4c31c8686f47bd/artifacts/automatic-ordered-participation-20261013/README.md). Automatic cold complementary-stage assignment and demand-driven replication remain open in combined-capacity acceptance (DR-6).
- **Acceptance criteria:**
  1. Acquisition prioritizes pieces that complete a useful route, then GPU preparation; the model is shown usable only when a full route is executable.
  2. Missing file consent and supplier departure are visible; authorized transfers resume, verified pieces survive restarts, and unverified partial data never becomes executable.
  3. Time and bytes to a runnable route are recorded, including unsuccessful preparation.
  4. Cold complementary stages are assigned automatically, without manual placement.
- **Evidence status:** not shown. Stage preparation and resumed acquisition have source and older physical evidence; automatic cold complementary assignment and demand-driven replication are open.

### NET-05 — Wait for capacity without losing my request

- **Actor and trigger:** A requester submits more demand than the network can admit immediately.
- **Starting conditions:** Queue limits and cancellation behavior are declared.
- **Main flow:** 1. Submit a request → 2. See queued or explicit rejection → 3. Receive service when admitted or cancel waiting.
- **Successful outcome:** Waiting is bounded and visible; admitted state stays within limits and competing requests do not starve.
- **Interruption and recovery:** Expired authorization is renewed explicitly before disclosure; cancellation cannot later dispatch the queued request.
- **Variants:** Queue saturation; slow stage; many requesters; freed/replaced capacity.
- **Acceptance evidence:** [ordered runner controls](https://github.com/clocksmith/reploid/blob/e543183bed54dfdf2b6e6139dd4c31c8686f47bd/artifacts/ordered-route-runner-20261013/README.md); [request scheduling tests](../tests/unit/chat-scheduler.test.js). Per-stage FIFO controls do not qualify cross-route fairness or the twenty-conversation deployment.
- **Acceptance criteria:**
  1. A request that finds its route full waits in a bounded first-in-first-out queue and shows Queued, instead of failing.
  2. Overflow, wait timeout and capacity refusal each fail with a declared reason.
  3. A queued attempt that never runs settles at zero charge with its hold released.
  4. Cancelling a wait means the request is never dispatched later; competing requests do not starve.
- **Evidence status:** source integration ([request scheduling tests](../tests/unit/chat-scheduler.test.js)). The installed queue is not re-run.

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

## Coverage matrix

Select combinations for a declared claim; do not multiply journeys or claim
exhaustive coverage of an unbounded mesh. Each retained run records the journey
IDs, frozen identities, matrix values, injections and observed outcome.

| Dimension | Meaningful values and failure boundaries |
| --- | --- |
| Route/model | Whole model; 2/3/4/5/6/7 ordered stages; larger generated routes; uneven contiguous layer ranges; incompatible middle stage |
| Hosts | Browser/browser; browser/native; native/native; independent physical hosts versus several logical nodes on one GPU |
| Replicas | One owner per stage; multiple compatible replicas; stale offer; missing stage; selected replica departure |
| Readiness path | Cold acquisition; prepared service; warm replacement with weights but no conversation state; cold replacement missing both; verified local pieces still needing GPU preparation |
| Acquisition and retention | Missing bytes; useful complementary pieces; supplier throughput/contention; interrupted/resumed transfer; verification failure; retained pieces after restart; contributor leaves before route readiness |
| Inference state | Stage-local attention/recurrent/convolution state; model/context/conversation-count geometry; authorized history reconstruction; measured future state transfer only under a separately qualified contract |
| Demand | One requester; overlapping conversations; requester also contributes; saturated admission/queue; slow or starved stage |
| Permission | Fresh/reused/expired/revoked grants; changed model, input or recipients; compute and file supply separately authorized |
| Durability | Successful commit; failed write; unknown write outcome; duplicate delivery; refresh/upgrade; no publication before commit |
| Cancellation ordering | Publication wins before cancellation versus cancellation wins before publication; delayed acknowledgments; no later candidate output leaks (REQ-06, REQ-01) |
| Generation endings | Zero-output requests; context exhaustion; natural completion; output limits; stop strings spanning chunks; tool-call boundaries before and after accepted publication (REQ-01, JOB-03) |
| Tool outcomes | Known success/failure versus outcome unknown after external execution; reconciliation; idempotency-key reuse; non-idempotent replay blocked (JOB-03) |
| Failure position | Before admission; acquisition; each stage; in-flight activation/output; storage commit; cleanup; reconnect/retry |
| Execution mode | Ordinary execution first; optional qualified draft/fork/replay separately; added recipients require applicable consent |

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

Numerical agreement qualifies identified computation, not scheduling, durability,
recovery or additional capacity. Speculative decoding is an execution variant
behind an answer-speed objective; it does not block ordinary multistage capacity.
If it changes recipients, CHECK-01 applies before any additional disclosure.

## Mapping the earlier seven examples

| Earlier example | Stable outcome IDs | Detail moved to variants |
| --- | --- | --- |
| Ask without preparation | REQ-01 | Requester/host type and resident readiness |
| Follow-up plus concurrency | REQ-01 and NET-01 | Overlapping routes and demand |
| Larger model across replicas | NET-02 | Twelve-computer/three-stage/four-replica arrangement |
| Ask while contributing | GIVE-03; withdrawal is GIVE-05 | Shared device and independent permissions |
| Contributor loss | REQ-07 | Failed stage and replacement placement; only durable output retained |
| Add capacity | GIVE-01 and NET-04 | Joining versus complementary preparation and placement |
| Speculative decoding | Execution variant; CHECK-01 if disclosure changes | Qualified draft/fork/replay implementation and performance |

## Other products in this repository

The `/zero` and `/x` agent workspaces are different products in this repository. They keep
their own journey catalogues, which do not qualify the journeys above:

| Product | Route | Readable summary | Registry |
| --- | --- | --- | --- |
| Zero | `/zero` | [Zero journeys](./zero/critical-user-journeys.md) | [`zero-critical-user-journeys.json`](./status/zero-critical-user-journeys.json) |
| X | `/x` | [X journeys](./x/critical-user-journeys.md) | [`x-critical-user-journeys.json`](./status/x-critical-user-journeys.json) |

## Archived: Poolday coordinator lanes

The Poolday journey registry described the retired coordinator lanes. It was archived on
2026-11-26 and removed on 2026-12-10; git history holds the Markdown summary (last at `882fc4e32`)
and the JSON registry (last at `4e528ef33`), including its nine coordinator-lane `openWork` items.
What was still true and user-facing moved here:

| Archived Poolday journey | Where it went |
| --- | --- |
| Recover with local inference | REQ-01 variants: local answering uses a ready model and respects the chosen route |
| Contribute browser compute | GIVE-01 variants: whole-model browser contributor, no uptime promise |
| Verify receipt agreement | REQ-04 variants: the signed receipt and what a signature does not show |
| Inspect records | REQ-05 variants (history stays in this browser); GIVE-04 variants (contribution records are not earnings) |

Dropped, because they are not on the current page or were superseded: requesting a
coordinator text answer (the coordinator's text models are disabled; REQ-01 replaces it),
the coordinator's ring, canary and redundant receipt-agreement policies, public protein
embeddings, published adapter packs, local protocol reputation points (OPS-04 replaces
them with credits earned by serving), paid monetary compensation (none exists; credits are
not money), and the `/records` and `/history` route aliases.

## Checking the catalogue

Run `npm run verify:journeys` to check this catalogue alongside the Zero and X registries.
For this file it checks that every entry has a unique, well-formed ID and its required fields,
numbered pass/fail acceptance criteria and an evidence status from the allowed set; that every
entry uses its section's prefix and every group holds four to eight journeys; that **Covers** and **Shared checks** name entries of the
right kind; that a retired ID is never a heading, maps to a current entry and is cited only as
"formerly"; that no ID present at the base revision disappears without being retired; that the
owner's four promises are present; and that local links, anchors and scenario references
resolve. `npm run verify:cuj-map` checks that every Playwright spec and public-runner journey
cites existing IDs and that every journey, shared check and network scenario is covered by a
spec or listed as uncovered with a reason. Catalogue integrity is not runtime qualification.
Architecture documents and blueprints may explain mechanisms, but they do not advance an
evidence status; a passing test mentioned only in prose does not either.
