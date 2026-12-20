# CATSCAN: Fleet Service

Parent: [Hosted Services](../CATSCAN.md)

## Target
Serve exact models within owner preferences and measured capacity; credit acknowledged output.

## Authority
- Owns computer/provider associations, observations, placement, native reconciliation
  and non-cash credit admission/settlement. Membership: operator registry or
  [confirmed pairings](../../docs/self-serve-credits.md).
- Excludes purchased balances, cash conversion, payouts, numerical qualification,
  cryptographic identity design and operating-system access policy.

## Scope
Subtree.

## Contracts
Inputs: explicit enrollment, policies, preferences, measured envelopes and signed
execution evidence.

Outputs: durable balances, statements, work records, placement decisions.

## Invariants
- Identity denotes enrollment (pairing: a confirmed fingerprint), not hardware attestation.
- Permission, exact artifacts and resource limits precede ranking.
- Credit admission precedes disclosure/execution; completed work requires provider
  signatures and requester acknowledgment. A cancelled run may settle its proven
  acknowledged prefix. Replays have one economic effect.
- Credits are non-cash, conserved, per owner account (journal keeps the computer);
  debt limits bound debt; own work is unbilled. Holds end by deadline+window.
- Fence admission before release; retain signed proof across restarts.
- Two sides and what they share. The Node server (native-host.js, join.js, `reploid`) reaches the coordinator
  only through client.js and the pairing records in `shared/pool/fleet-pairing-records.js`. The hosted ledger
  (service.js, credits.js and its credit-* journal, placement.js, self-serve*, invites.js,
  ledger-edge-worker.js) is never in the host's imports. Both use the signed-statement verification
  (settlement-*, coordinator-key.js, credit-shares.js, adapter-fee.js)
  ([closure check](../../tests/unit/fleet-host-closure.test.js)).
- Delegation requires pairing/TLS-or-loopback/origins (browser) or bearer/TLS/enrolled-recipient checks (HTTP); keys stay native.
- Split settlement replays from signed records alone.
- Signed Stop settles, proving no GPU cleanup.
- Busy providers retain work; placement changes at idle boundaries.
- Observations and measured envelopes expire separately; envelopes bind the
  installed delivery. Performance and numerical qualification stay separate.

## Acceptance
Evidence: [credits](../../tests/unit/fleet-credits.test.js),
[statements](../../tests/unit/credit-statement.test.js),
[settlement replay](../../tests/unit/settlement-replay.test.js),
[placement](../../tests/unit/fleet-placement.test.js),
[feed](../../tests/unit/fleet-notifier.test.js),
[integration](../../tests/integration/fleet-service.test.js),[signed-charge](../../tests/integration/whole-model-signed-charge.test.js).
Physical runs qualify exercised devices only.

## Non-goals
Trustless computation, anonymous debt, guaranteed speedups.

## Freedom
Preserve boundaries and obligations.
