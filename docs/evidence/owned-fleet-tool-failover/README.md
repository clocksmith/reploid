# Live Owned-Fleet Failover and Complete-Call Tool Workflow Evidence

Recorded 2026-12-07 across four owned physical Tailscale machines with the public ledger disabled (`openEnrollment: false`), exercising `createPreauthorizedFallbackPlan` and `runToolAssistedTurn` over real WebRTC + TLS fleet settlement: mid-stream peer termination on Peer 1, zero mid-stream approval prompts, zero partial-stream tool execution, valid continuation on pre-authorized Peer 2, idempotent single client-side tool execution after complete JSON validation, single charge per completed turn, zero stranded holds, and independent 3rd-host receipt and statement verification.

## Model, Hosts, and Scope

- **Scope**: Owned 4-host Tailscale fleet (`openEnrollment: false`, private TLS fleet service + private `PublicSwarmServer`). Not open public-ledger discovery.
- **Model**: `qwen-3-5-0-8b-q4k-ef16-af32-vf16` (`sha256:cdda7ddc748f581e3c79b5067fc8647a20d43c7030644e0c48b1560a1ac30d7d`, `maxTokens: 96`, greedy `temperature: 0`).
- **Requester & Coordinator (`mars`)**: macOS arm64 host (`peer:d9d5b6993c4c35cb19feec7b`), zero local model weights (`manifest.json` + `qwen-0-8b-pieces.json` only; `loadGpu` refuses local GPU execution).
- **Pre-authorized Peer 1 (`suby`, killed mid-stream)**: Linux Vulkan WebGPU (`peer:c78533d0ae4fd276c39e20cb`), loaded model in `7,979 ms`.
- **Pre-authorized Peer 2 (`miles`, fallback)**: Windows 10 WebGPU (`peer:c4da3797dd5aae8e36a8362b`), loaded model in `8,125 ms`.
- **3rd-Host Offline Verifier (`jupiter`)**: Independent Linux CPU Node host verifying exported statements (`server/fleet/credit-statement.js`) and records-only trades (`scripts/settlement/verify-records.js`).

## Observed Sequence and Invariants

1. **Round 0 -> Peer 1 (`suby`) Killed Mid-Stream**:
   - `mars` dispatched Round 0 (`lookup_policy_clause` request for `POL-2026-Q4`) to `suby`.
   - After streaming partial output began (`phase: 'in-flight'`, `dispatched: true`), `suby` was terminated via `SIGKILL`.
   - `toolExecutionsAtKill`: `0` (zero partial-stream tool execution).
   - `midStreamApprovalPrompts`: `0` (fallback stayed inside the pre-authorized plan `[suby, miles]` without prompting).
   - `suby` disconnect reservation settled to `charge: 0` (`status: 'expired'`, `reason: 'provider-unclaimed-after-window'`).
2. **Pre-Authorized Fallback -> Peer 2 (`miles`) Completes Tool Call & Final Answer**:
   - Automatic failover dispatched Round 0 to `miles` (`replacementPrefillMs: 3409.39 ms`).
   - `miles` completed a valid JSON call: `{"name":"lookup_policy_clause","arguments":{"policyId":"POL-2026-Q4"}}` (`22` output tokens, `charge: 22`, `chargeCount: 1`).
   - `mars` verified complete JSON framing via `extractCompleteToolCall` and executed `lookup_policy_clause` once (`executionCount: 1`, returning deadline `2026-12-31T23:59Z` and code `CLAUSE-7842`).
   - Round 1 completed on `miles` (`replacementPrefillMs: 4192.46 ms`, `47` output tokens, `charge: 47`, `chargeCount: 1`), answering:
     `The cancellation deadline for policy POL-2026-Q4 is 2026-12-31T23:59Z, and the verification code is CLAUSE-7842.`
3. **Settlement Conservation & 3rd-Host Offline Replay (`jupiter`)**:
   - Final ledger accounts after the unclaimed release window (`8000 ms + 3000 ms`):
     - `owner-mars` (`req-mars`): `balance: -69`, `held: 0`, `entries: 2`, `expired: 1`
     - `owner-suby` (`prov-suby`): `balance: 0`, `held: 0`, `entries: 0`, `expired: 1`
     - `owner-miles` (`prov-miles`): `balance: 69`, `held: 0`, `entries: 2`, `expired: 0`
   - All 5 offline verification commands on `jupiter` (`3` `credit-statement.js` checks + `2` `verify-records.js --coordinator-key` checks) returned `ok: true` with `uncheckedCount: 0` and `hold.remaining: 0` (`holdReleaseVerified: 1` on both trades).

Full sanitized receipts, statements, coordinator public key, and records-only trade exports are recorded in [evidence.json](./evidence.json) with zero `privateJwk`, bearer tokens, or room tokens.
