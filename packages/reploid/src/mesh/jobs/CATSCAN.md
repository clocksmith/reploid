# CATSCAN: Complete Peer Jobs

Parent: [Reploid Browser Library](../../../CATSCAN.md)

## Target
Delegate complete requests to authorized network participants with explicit host ports and bounded lifecycle. Aggregate independently valid embedding units through these existing signed requests.

## Authority
Owns bounded request, provider, cancellation, replay, independent-unit coordination and episode verification algorithms. The host supplies pinned operation contracts, policy, consent, model admission and execution ports. Transport delivery is bounded at-least-once. Requester aggregate persistence belongs to [`artifacts/independent-unit-journal.js`](../../artifacts/independent-unit-journal.js); provider outcome journals retain their existing meaning. A requester can `detach()` from an attempt without withdrawing it, and `withdraw({ job, updates })` a job it signed: only the signed cancellation is sent, never the job, and the promise settles on the provider's signed ending. A provider answers a matching withdrawal by replaying the responses it kept, in order, before any new ending; the requester also accepts a bare signed cancellation that follows the hashes the host kept. A provider stops a running job only when that job's own requester disconnects; with `reconnectGraceMs` it first waits that long, capped at the job's remaining time, and the requester's repeated job, once verified, keeps it (and replays what was kept). A bus with one requester disconnects with a reason alone and stops the job at once.

## Scope
This directory and unchartered descendants.

## Contracts
Inputs: immutable policy and explicit host ports.
Outputs: bounded operations, state, failures and retained evidence.

## Invariants
- [Library invariants](../../../CATSCAN.md#invariants) apply.
- Whole-request delegation does not prove model partitioning. Doppler owns valid layer/expert partitions; placement cannot change model semantics or expert selection.
- Batch subdivision requires Doppler-defined independent-input semantics and an explicitly approved application/reference. Aggregation commits at most one outcome per unit, rejects superseded attempts, and preserves original input positions; it does not promise exactly-once execution.

## Acceptance
Evidence: [job unit tests](../../../../../tests/unit/pool-peer-pack-job.test.js).
Run tests/unit/pool-peer-pack-job.test.js from the repository root.

## Non-goals
Application catalogs, credentials, product UI, scientific truth and deployment claims.

## Freedom
Preserve these boundaries and executable acceptance.
