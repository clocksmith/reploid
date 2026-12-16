# Model Qualification Policy: Qwen 4 vs. Inkling

**Status:** Active decision record  
**Scope:** Doppler runtime leadership, Reploid model neutrality, Jupiter head-to-head fault-replay qualification, cross-GPU promotion, and serving gates.

## Decision

1. **Lead Doppler with Qwen; keep Reploid model-neutral.**
   - Qwen 4 (`qwen-4-35b-a3b-text-q4k-ehf16-af32`) earned the first qualification slot by serving live mesh requests on Orin without native shader FP16, driven by reusable Doppler work (split F32 `lm_head` and routed-expert cache).
   - That earns the **first qualification slot, not a permanent fleet default**. Reploid remains model-neutral; no fleet default is set until the qualification gates below pass.
   - Generic Qwen support does not prove that either trainer can export an adapter compatible with the exact converted Doppler checkpoint.
2. **Keep Inkling eligible on its real evidence boundary.**
   - Inkling (`inkling-2-mini-text-bf16-af32`, upstream Apache-2.0 checkpoint at `thinkingmachines/Inkling-2-Mini`) already served on Jupiter, including concurrent requests for different adapters. Failed Orin qualification is not zero eligible hosts.
   - Narrow adapter wins make Inkling a shorter path to exercising promotion mechanics, but strict-range gains did not clear the live wrapper product gate (both base and adapter failed the live wrapper check).
   - Verified delivery, reproducible weights, and two short correct answers do not establish workflow improvement or fault-recovery competence.
3. **Fix side-effect persistence in the harness before training any adapter.**
   - Neither model should be asked to remember whether an external action already happened.
   - Persist every external action and its outcome in an append-only ledger (`ExternalActionLedger` in [`scripts/lib/recovery-harness.js`](../scripts/lib/recovery-harness.js)) so restarting cannot repeat committed side effects.
   - If persistence fixes the failure, ship the harness fix without training.
   - Train an adapter **only** for a separate failure mode where the model's post-recovery *decision* determines the outcome.
4. **Rank models on Jupiter under identical budgets and replayable faults.**
   - Compare pinned builds of Qwen 4 and Inkling on Jupiter under identical token, step, and wall-clock budgets with deterministic replayable faults using [`scripts/fault-replay-eval.js`](../scripts/fault-replay-eval.js).
   - Test whether each model chooses the **correct next action after recovery** and completes within budget — not merely whether state survives.
   - Rank strictly by:
     1. **Verified completions** (descending)
     2. **Median latency** (ascending)
   - An adapter that improves isolated decisions while making end-to-end completion slower beyond budget or less reliable has **not** earned promotion.
5. **Qualify the winner on a second GPU under matched budgets and separate serving claims.**
   - After a winner clears Jupiter, qualify the exact same pinned build on a second GPU class (e.g., Orin or Apple Silicon) under the **same or tighter budget** with its own live receipt (`mode: "openai"` or `"live"`, `qualificationEligible: true`).
   - Continuing to serve Qwen 4 on Orin does not establish a matched two-GPU pass: a Jupiter 30-second pass paired with an Orin 90-second diagnostic pass fails the second-GPU qualification gate (`secondGpuQualified === false`, `fleetDefaultEligible === false`).
   - Synthetic `--mode=dry-run` receipts prove harness mechanics only and never count toward qualification gates.
   - Prove **independent whole-model serving** and **useful split inference** as separate gates; neither receipt substitutes for the other.
   - Do not promote a fleet default until Jupiter head-to-head, matched-budget second-GPU qualification, and the relevant serving gate all have verified receipts.
6. **Keep failure cohorts leakage-free and adapter publication plumbing separate from E2E proof.**
   - Before freezing any failure cohort via [`freezeFailureCohort`](../apps/poolday/pool/failure-capture.js), reject duplicate `runId`s and `caseSha256` hashes, verify integrity hashes, and keep all variants of the same workflow strictly on one side of the dev/holdout split. Freeze the real cohort only after cohort-splitting and dry-run qualification bugs are fixed and verified.
   - [`buildPromotedAdapterPack`](../shared/pool/adapter-pack.js) is publication plumbing only; proving that an adapter is actually approved, published, served, and revoked requires a separate end-to-end check.

## Qualification Gates

| Gate | Required Evidence | Pass Criteria |
|---|---|---|
| 1. Harness idempotency | `ExternalActionLedger` replay test (`tests/unit/recovery-harness.test.js`) | `duplicateSideEffects === 0` across crash/restart after committed external actions; uncommitted failures retry cleanly. |
| 2. Jupiter head-to-head | `reploid.fault-replay-eval/v1` receipt on Jupiter (`servingMode: "independent"`) | Identical pinned budgets across Qwen 4 and Inkling; winner chosen by verified completions first, then median latency. |
| 3. Adapter promotion (optional) | Base vs. adapter arms on identical pinned build + fault suite | `adapter.verifiedCompletions > base.verifiedCompletions`, `adapter.budgetBreaches <= base.budgetBreaches`, and `adapter.medianLatencyMs <= base.medianLatencyMs * maxLatencyRatio`. |
| 4. Second-GPU qualification | Live `reploid.fault-replay-eval/v1` receipt on a distinct GPU class | Winner clears the same pinned suite under the **same or tighter budget** as Jupiter (`90s` Orin diagnostic does not pass a `30s` Jupiter gate); dry-run receipts excluded. |
| 5. Serving gates (separate) | Distinct receipts for `servingMode: "independent"` and `servingMode: "split"` | Independent serving and useful split inference each proven on their own terms; no fleet default before completion. |
| 6. Adapter lifecycle (E2E) | End-to-end check: approved -> published -> served -> revoked | Separate from `buildPromotedAdapterPack` publication plumbing; verifies live serving and revocation enforcement. |

## Running the Harness

### Local harness & policy verification (no GPU required)
```bash
npx vitest run tests/unit/recovery-harness.test.js
node scripts/fault-replay-eval.js --mode=dry-run
```

### Live Jupiter head-to-head (pinned OpenAI-compatible or native-node endpoints)
```bash
node scripts/fault-replay-eval.js \
  --mode=openai \
  --host=jupiter \
  --gpu="RTX 5090" \
  --serving-mode=independent \
  --max-tokens=256 \
  --timeout-ms=30000 \
  --arm="qwen4|qwen-4-35b-a3b-text-q4k-ehf16-af32|http://127.0.0.1:8081/v1|552c62a1a518d0bf359abecd7d0fd6e0bc07c284623162c2b5fd4ba00cec2051" \
  --arm="inkling|inkling-2-mini-text-bf16-af32|http://127.0.0.1:8082/v1|<inkling-manifest-sha>" \
  --out=reports/fault-replay/jupiter-qwen4-vs-inkling.json
```

*Last updated: December 2026*
