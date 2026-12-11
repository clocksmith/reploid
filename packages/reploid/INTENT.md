# INTENT: Reploid Portable Protocol Library (`packages/reploid`)

Parent: [Reploid INTENT](../../INTENT.md) · Charter: [CATSCAN.md](CATSCAN.md)

## Why this exists

Keep Reploid's peer protocols, request admission, split execution coordination,
and accounting portable across browsers, native workers, and third-party
applications without locking consumers into Poolday's UI, hosting, or
credentials.

## Intended outcome

Any host (browser tab, native worker, or external app) can import
`packages/reploid` with zero ambient side effects, supply its own transport,
storage, credentials, and Doppler runtime adapter, and participate in verified
file custody, whole-model inference, or qualified split routes under identical
contracts.

## Invariants that must survive redesigns

- **Zero hidden coupling:** Imports are inert and never depend on Poolday UI,
  hosted server routes, global credentials, or ambient Doppler loads.
- **Permission belongs to the attempt, not the GPU:** On remote WebRTC routes,
  send request metadata and a salted fingerprint first; send prompt text and
  tool definitions only after the named worker admits that exact attempt
  ([execution-privacy.md](../../docs/execution-privacy.md#request-admission)).
  If a worker disappears, failover to another worker requires a new attempt and
  fresh approval.
- **Four distinct cooperation contracts:** Weight-shard custody, whole-model
  requests, Doppler-defined computational partitions, and agent subtasks remain
  separate grants. Holding shards never grants execution permission; whole-job
  success never implies split qualification.
- **Model outputs cannot self-authorize:** Scores, rankings, or candidate
  proposals never grant permissions, widen disclosure, or bypass independent
  evaluation.
- **Honest receipt semantics:** Signed receipts bind identities, terms, and
  stream digests; they never claim proof of honest GPU computation or verified
  remote memory erasure.

## Verification

- Package acceptance: [library-package-acceptance.js](../../tests/library-package-acceptance.js).
  CI Smoke requires its pack, Node import and browser import side-effect checks.
- Protocol tests (CI Smoke): [library-export-entries.test.js](../../tests/unit/library-export-entries.test.js),
  [browser-library-config.test.js](../../tests/unit/browser-library-config.test.js),
  [browser-library-cancellation.test.js](../../tests/unit/browser-library-cancellation.test.js),
  [chat-session-failover.test.js](../../tests/unit/chat-session-failover.test.js) and
  [execution-privacy-admission.test.js](../../tests/integration/execution-privacy-admission.test.js).
