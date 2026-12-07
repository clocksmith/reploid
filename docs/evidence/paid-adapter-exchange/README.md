# Live Multi-Machine Paid Adapter Exchange Evidence

Recorded 2026-12-07 on live tailnet hardware with the public ledger off (`openEnrollment: false`), exercising all three adapter acquisition routes (**peer-fetched**, **already-active**, **cached**) plus **cancellation**, **revocation**, and **retry** under explicit requester consent for a fixed author fee plus bounded contributor fee, followed by independent 3rd-machine verification.

## Artifact and Topology

- **Base model**: `inkling-2-mini-text-bf16-af32` (`sha256:ddc09c8c476cdecd9959c531842907f43f02a7c7db65f2e2fe6f3b522bcead17`)
- **Adapter**: `inkling-tensor-byte-range-723d55cd6fd306fc`
  - **Execution identity**: `sha256:4cedc8d5ff09e994dda2e765ff0567bef063a7f575b0b87451b73431a7db2b86`
  - **Safetensors artifact**: `adapter_model.safetensors`, `2,218,848 B`, `sha256:723d55cd6fd306fc7cc7d8e1f90ceab34a809e64bdb4ab2aa82d61e7d82b22ec`
- **Machines**:
  - **Requester & File Supplier (`mars`)**: macOS arm64 host running the private operator ledger (`openFleetCredits`), signaling server, and requester host holding `adapter_model.safetensors` (`2,218,848 B`) and base manifest/piece metadata.
  - **GPU Contributor (`jupiter`)**: AMD Strix Halo Linux host serving real 18 GiB `inkling-2-mini-text-bf16-af32` on WebGPU (`dopplerx`) with `retainGovernedAdapter: true`, `privateCustodyPrefill` verifying supplier certificate & exact byte budget (`2,218,848 B`), and origin adapter HTTP URLs blocked via `globalThis.fetch` guard so weights can arrive only over WebRTC peer custody or local `cacheDirectory`.
  - **Adapter Author & 3rd-Machine Verifier (`miles`)**: Enrolled author payout key (`author-miles` / `owner-miles`, `3 noncash-service-credit` per settled answer) and independent Windows 10 host verifying exported public statements and countersigned receipts offline via `server/fleet/credit-statement.js`.
- **Policy & Pricing**:
  - Private operator ledger (`track-b-paid-adapter-p3/1`), `creditsPerOutputToken: 1`, `maxOutputTokens: 32`, `wholeModelTerminalCharge: 0`, `allowSameOwner: false`.
  - Author fee: `3` credits per completed answer to `owner-miles` (`role: "adapter-author"`).
  - Pre-send quote ceiling: `35` credits (`3` author fee + up to `32` contributor fee).

## Measured Routes and Cases

| Case | Route / Condition | Transfer (B) | Turn `loadLoRA` / `unloadLoRA` | Output Tokens | Charged (Author + Contributor) | `owner-mars` `held` after | Receipt ID |
| --- | --- | ---: | :---: | ---: | :---: | ---: | --- |
| 1. Peer-fetched | Empty cache on `jupiter`; fetched from `mars` over WebRTC | `2,218,848` | `1` (`4.59 ms`) / `0` | `17` | `20` (`3` + `17`) | `0` | `receipt:447503eab281c3a11373197d` |
| 2. Already-active | Same retained session on `jupiter`; adapter kept active | `0` | `0` / `0` (`reusedPrefixTokens: 105`) | `17` | `20` (`3` + `17`) | `0` | `receipt:56dac35d4c243bcf9759f4fe` |
| 3. Cancellation | Mid-flight `host.cancel(..., { stop: true })` | `0` | aborted | `0` | `0` (`status: "cancelled"`) | `0` | n/a |
| 4. Cached | Fresh `jupiter` session with populated cache; `mars` sharing OFF | `0` | `1` (`4.00 ms`) / `0` | `17` | `20` (`3` + `17`) | `0` | `receipt:6668a24f19b0a36e0691d126` |
| 5. Revocation (Key + Fee Consent) | (a) Enrolled revoked key (`marsRevokable`); (b) missing fee consent (`acceptFee: null`) | `0` | blocked pre-dispatch | `0` | `0` | `0` | n/a |
| 6. Retry | Active key retries with explicit author+contributor fee consent | `0` | retained | `17` | `20` (`3` + `17`) | `0` | `receipt:925c901e8ec315de4f53d140` |

### Key Observations

- **Startup & Retention**: `openBase` loaded in `61.13 s` on Phase 1 (`openSession`), qualified `loadLoRA` (`9.69 ms`) / `unloadLoRA` (`3.98 ms`), then on Turn 1 loaded LoRA in `4.59 ms` and skipped unload (`unloadLoRADelta: 0`, `activeAfter: true`). Turn 2 (`already-active`) ran with `0` `loadLoRA`, `0` `unloadLoRA`, `reusedPrefixTokens: 105`, and `220.71 ms` time-to-first-token (vs `2,438.07 ms` on Turn 1).
- **Zero Stranded Holds / Zero Double Charges**: Cancellation settled at `0` charge (`status: "cancelled"`, `mars` balance `-40`, `held: 0`); revocation refused pre-dispatch with `'This computer key was removed from its account'` and `'Review and explicitly accept the current adapter author fee before sending'` (`held: 0`).
- **Conservation**: Across all 4 settled paid answers (`20` credits each), `owner-mars` settled at `-80` (`held: 0`), `owner-jupiter` earned `+68` (`17 x 4`, `held: 0`), and `owner-miles` earned `+12` (`3 x 4`, `held: 0`).

## Sanitized Countersigned Receipt Sample (Case 1: `peer-fetched`)

Full sanitized logs, statements, enrollment, and all 4 countersigned receipts are stored in [evidence.json](./evidence.json) (zero `privateJwk`, bearer tokens, or room tokens).

```json
{
  "version": 3,
  "receiptId": "receipt:447503eab281c3a11373197d",
  "provider": "peer:66e26519bf6c6fe7a10dd49b",
  "consumer": "peer:3485ae9019f74b7d85d8c328",
  "jobHash": "request:adapterfee1.3bf99aaebf21c9427f55e90e0746e5c330dde442b9bfb6fa92539ea640704006:ee786e59-deec-4a83-af3e-e47753582a83",
  "model": "inkling-2-mini-text-bf16-af32",
  "inputTokens": 106,
  "outputTokens": 17,
  "status": "completed",
  "timestamp": 1796673144773,
  "modelIdentity": "sha256:ddc09c8c476cdecd9959c531842907f43f02a7c7db65f2e2fe6f3b522bcead17",
  "adapterIdentities": [
    "sha256:4cedc8d5ff09e994dda2e765ff0567bef063a7f575b0b87451b73431a7db2b86"
  ],
  "inputDigest": "sha256:b49dd9184ccad411321fa2980a8dca521a7c3f39429eb22c67d9fa69d4b1d5c3",
  "outputDigest": "sha256:5db5a8c196c8bdbf98942e207c2495aa5d5d1a89ce36ce6aea8782fea3f4ff5c",
  "usage": "raw-model-tokens/v1",
  "stopReason": "stop-token",
  "cleanup": "settled",
  "ownerPolicyDigest": null,
  "settingsDigest": "sha256:dc0a1b560a21bd9ed2c7c49a53031a95600eff91f0d99b0f0f55ea75cf895df8",
  "providerSignature": "YJ3cxg31F9yB7TvzzOX03Cy2ZuNv8I1Ly82hBj_qJemfo8sWLgk2sru21r8f6kFXJnZBc3uhwe0w2dUgi4DYAQ",
  "providerKey": {
    "alg": "Ed25519",
    "crv": "Ed25519",
    "ext": true,
    "key_ops": ["verify"],
    "kty": "OKP",
    "x": "k8Tic-9yVLo9EiX9EcsFvpdjpPb4koxg9gXvBBqX6cE"
  },
  "consumerSignature": "2_8wgaQylYPoNkEh3XcN-g9FZ767PsweRSb_KR3NTtzOpq3Hkq6nbbKhNjd-tnf8gZfhGzIrg_k-HhBwUsYKDg",
  "consumerKey": {
    "key_ops": ["verify"],
    "ext": true,
    "alg": "Ed25519",
    "crv": "Ed25519",
    "x": "QhBrOhoL0-LMXldZNhLnodjPviROJJARky_kDN7s2G4",
    "kty": "OKP"
  }
}
```

## Independent 3rd-Machine Verification (`miles`)

Exported sanitized `enrollment.json`, `statement-mars.json`, `statement-jupiter.json`, `statement-miles.json`, and `paid-receipts.json` were copied to `miles` and verified offline with zero network access:

```text
node server/fleet/credit-statement.js statement-mars.json enrollment.json --expect-paid-receipt paid-receipts.json
node server/fleet/credit-statement.js statement-jupiter.json enrollment.json --expect-paid-receipt paid-receipts.json
node server/fleet/credit-statement.js statement-miles.json enrollment.json --expect-paid-receipt paid-receipts.json
```

Observed verification summaries on `miles`:

| Account | `ok` | `statedBalance` | `recomputedBalance` | `held` | `entryCount` | `verifiedCount` | `expectedPaidReceiptCount` | `missingExpectedPaidReceipts` |
| --- | :---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `owner-mars` (`req-mars`) | `true` | `-80` | `-80` | `0` | `5` (4 paid + 1 cancel) | `5` | `4` | `[]` |
| `owner-jupiter` (`prov-jupiter`) | `true` | `68` | `68` | `0` | `5` (4 paid + 1 cancel) | `5` | `4` | `[]` |
| `owner-miles` (`author-miles`) | `true` | `12` | `12` | `0` | `4` (4 author payouts) | `4` | `4` | `[]` |
