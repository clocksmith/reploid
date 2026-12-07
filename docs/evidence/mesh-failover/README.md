# Live Multi-Host Failover Evidence

Recorded 2026-12-07 across four physical tailnet machines with the public ledger off (`openEnrollment: false`), exercising real mid-request contributor loss, explicit disconnect surfacing, explicit requester re-approval of a fallback contributor, single-answer completion with single-payment settlement, zero double charges, zero stranded holds, and independent 3rd-host receipt and statement replay.

## Model and Topology

- **Model**: `qwen-3-5-0-8b-q4k-ef16-af32-vf16` (`sha256:cdda7ddc748f581e3c79b5067fc8647a20d43c7030644e0c48b1560a1ac30d7d`)
- **Requester & Private Operator Ledger (`mars`)**: macOS arm64 host (`zero local weights` — holds only `manifest.json` + `pieces.json`, refuses local GPU via `loadGpu`). Runs TLS private fleet service (`https://100.119.212.38:<port>/v1/fleet`), coordinator statement signer (`coordinatorFor`), and private `PublicSwarmServer`.
- **Provider 1 (`suby`)**: Linux GPU contributor (`15.5 GiB` RAM class), initialized in `6,391.26 ms`.
- **Provider 2 (`miles`)**: Windows 10 GPU fallback contributor, initialized in `7,300.17 ms`.
- **3rd-Host Offline Verifier (`jupiter`)**: Independent Linux host (CPU Node only, not a participant in inference) verifying exported account statements (`server/fleet/credit-statement.js`) and signed coordinator trade records (`scripts/settlement/verify-records.js`).
- **Policy**: `track-b-failover-p2/1`, `creditsPerOutputToken: 1`, `maxOutputTokens: 32`, `maxRequestMs: 8000`, `wholeModelUnclaimedReleaseMs: 3000`, `wholeModelTerminalCharge: 0`, `allowSameOwner: false`.

## Failover Sequence and Observed Outcomes

1. **Both Providers Online & Discovered**: `mars` verified both `suby` (`peer:6a70fac02984fbea67448e9c`) and `miles` (`peer:5ac61db89f32713a43f5ef1a`) ready over Tailscale WebRTC (`hostCandidatesOnly: true`).
2. **Attempt 1 -> Provider 1 (`suby`) Disconnects Mid-Request**:
   - Requester explicitly approved `suby` (`maxCredits: 32`).
   - Mid-flight during generation (`reservationId: service:peer:97a255bf2d161a6a15b62fa1:11868497-b6bf-4598-9bd5-646df6f34501`), `suby` terminated abruptly (`process.exit(99)` + `SIGKILL`).
   - `mars` fenced the reservation and surfaced the disconnect cleanly:
     - Error: `'Execution peer disconnected; retry requires a new attempt'`
     - `disconnect.phase`: `'in-flight'`, `disconnect.dispatched`: `true`
     - `owner-suby` balance: `0` credits.
3. **Explicit Re-Approval -> Attempt 2 on Fallback Provider 2 (`miles`)**:
   - Requester explicitly approved fallback contributor `miles` (`maxCredits: 32`) on a fresh attempt (`c474b498-6326-4b41-b116-e8f41386f403`).
   - `miles` completed **one** answer: `"Tokyo is the capital of Japan."` (`9` output tokens, `stopReason: "stop-token"`, `charge: 9`).
4. **Release of Unclaimed Hold & Conservation**:
   - After `maxRequestMs + wholeModelUnclaimedReleaseMs` (`8s + 3s`), Attempt 1's unclaimed hold on `owner-mars` expired cleanly to `charge: 0` (`reason: "provider-unclaimed-after-window"`), releasing its `held` amount back to `0`.
   - Final ledger accounts:
     - `owner-mars` (`req-mars`): `balance: -9`, `held: 0`
     - `owner-miles` (`prov-miles`): `balance: 9`, `held: 0`
     - `owner-suby` (`prov-suby`): `balance: 0`, `held: 0`

## Sanitized Countersigned Completion Receipt (Attempt 2 on `miles`)

Full sanitized records, statements, enrollment, coordinator key, and trade export are stored in [evidence.json](./evidence.json) (zero `privateJwk`, bearer tokens, or room tokens).

```json
{
  "version": 3,
  "receiptId": "receipt:63168b8e2b065295b443c1e8",
  "provider": "peer:5ac61db89f32713a43f5ef1a",
  "consumer": "peer:97a255bf2d161a6a15b62fa1",
  "jobHash": "request:c474b498-6326-4b41-b116-e8f41386f403",
  "model": "qwen-3-5-0-8b-q4k-ef16-af32-vf16",
  "inputTokens": 23,
  "outputTokens": 9,
  "status": "completed",
  "timestamp": 1796673588814,
  "modelIdentity": "sha256:cdda7ddc748f581e3c79b5067fc8647a20d43c7030644e0c48b1560a1ac30d7d",
  "adapterIdentities": [],
  "inputDigest": "sha256:1c5a34f498596642d5ee85ca08a73b72da3e746ab7d8fff50a133d01f45230e8",
  "outputDigest": "sha256:29b8da8fd3fab6ab132aa8c687dfd12d1015157fc3eb30e3b64be092f7ef075a",
  "usage": "raw-model-tokens/v1",
  "stopReason": "stop-token",
  "cleanup": "settled",
  "ownerPolicyDigest": null,
  "settingsDigest": "sha256:51064d94e1ad16b68e699ee3a0e6d1a71a03095cce3f9fd3d68c1f43c51a8755",
  "providerSignature": "5NPGgQqJOHdYlhs4FPLJ4gWwnkM39RFLHuFVhfH6PmsGSmV8fModVDwdty4zp4hedipbmRby3sPierG4eeBZBA",
  "providerKey": {
    "alg": "Ed25519",
    "crv": "Ed25519",
    "ext": true,
    "key_ops": ["verify"],
    "kty": "OKP",
    "x": "6jiSZlz4c82C3Oz5oPX--SK6DTqfq_qAA_dmuNkHAeQ"
  },
  "consumerSignature": "wc3J2y8_cxUVCQqtKhVkEzlpw11IoPtoK6aoDcm9OiQQTK_05CFKFhmsg2YlW9NynuSbeAuoKn2JySYfYqmUCQ",
  "consumerKey": {
    "key_ops": ["verify"],
    "ext": true,
    "alg": "Ed25519",
    "crv": "Ed25519",
    "x": "jFjHYHKJRRG8lre591pRic5c9Vlnr2Ijkz62cbK-pVI",
    "kty": "OKP"
  }
}
```

## Independent 3rd-Host Verification (`jupiter`)

Exported sanitized statements, enrollment, coordinator public key, and records-only trade file were copied to `jupiter` and verified offline:

```text
node server/fleet/credit-statement.js statement-mars.json enrollment.json
node server/fleet/credit-statement.js statement-suby.json enrollment.json
node server/fleet/credit-statement.js statement-miles.json enrollment.json
node scripts/settlement/verify-records.js trade-miles.json --coordinator-key coordinator-key.json --json
```

Observed results on `jupiter`:

- **Statements (`credit-statement.js`)**:
  - `owner-mars` (`req-mars`): `ok: true`, `statedBalance: -9`, `recomputedBalance: -9`, `held: 0`, `entryCount: 1`, `verifiedCount: 1`, `expiredCount: 1` (Attempt 1 `provider-unclaimed-after-window`, `charge: 0`), `uncheckedCount: 0`.
  - `owner-suby` (`prov-suby`): `ok: true`, `statedBalance: 0`, `recomputedBalance: 0`, `held: 0`, `entryCount: 0`, `expiredCount: 1` (`charge: 0`), `uncheckedCount: 0`.
  - `owner-miles` (`prov-miles`): `ok: true`, `statedBalance: 9`, `recomputedBalance: 9`, `held: 0`, `entryCount: 1`, `verifiedCount: 1`, `uncheckedCount: 0`.
- **Records-Only Trade Replay (`verify-records.js`)**:
  - `ok: true`, `debit: 9`, `payouts: { "owner-miles": 9 }`, `hold.placed: 32`, `hold.released: 32`, `hold.remaining: 0`, `holdReleaseVerified: 1`, `coordinatorKey: "peer:a7e2ff8d4f4aeea21173a9e8"`.
