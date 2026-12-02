# INTENT: Hosted Services & Native Participants (`server`)

Parent: [Reploid INTENT](../../INTENT.md) · Charter: [CATSCAN.md](CATSCAN.md)

## Why this exists

Provide bounded discovery, signaling, non-cash credit accounting, and native
GPU worker participation without turning a hosted service into a hidden
custodian of prompts, an unverified billing authority, or a silent model
substituter.

## Intended outcome

Independently operated native workers and browser peers discover one another,
settle non-cash service credits cleanly across normal runs and disconnects, and
serve exact verified models—while keeping directories, relays, and settlement
replaceable under portable keys and receipts.

## Invariants that must survive redesigns

- **Fail-closed readiness on native GPUs:** Never advertise a model as ready
  after an async `GPUOutOfMemoryError` or partial load; verify allocation health
  and weight hashes before admitting requests ([native-gpu-host.js](native-gpu-host.js),
  [native-whole-model.js](native-whole-model.js)).
- **Bounded, reproducible accounting:** Settlement finalizes across retries,
  cancellations, and silent worker drops by a stated deadline with no double
  charge, double reward, or stranded hold. Journals omit prompt text, and any
  host cleanup the ledger could not verify is reported explicitly.
- **Independent trades require independent operators:** Same-operator accounts
  or self-checked trades never count as independent exchange proof, regardless
  of valid signatures ([GOALS.md](../GOALS.md)).
- **Strict authority separation:** Relay acknowledgement proves delivery, not
  worker admission; serving free requests never enrolls a device in paid work;
  auth and transport never establish model correctness.
- **Verified content custody:** Every supplied model piece is hash-verified;
  corrupted partials are quarantined rather than served.

## Verification

- Unit & integration checks: [native-participant.test.js](../tests/unit/native-participant.test.js), [generation-recovery.test.js](../tests/unit/generation-recovery.test.js), [text-accounting.test.js](../tests/integration/text-accounting.test.js), and [layer-verification.test.js](../tests/unit/layer-verification.test.js).
