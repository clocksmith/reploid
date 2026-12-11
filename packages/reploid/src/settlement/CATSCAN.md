# CATSCAN: Settlement Records

Parent: [Reploid Browser Library](../../CATSCAN.md)

## Target
One owner for the signed records that decide what an attempt costs and who is paid.

## Authority
Owns the signed formats and their signing and checking: terms, acceptances, stops and stage faults (`terms.js`);
stage receipts, output acknowledgments and the output chain (`records.js`); one whole-model attempt's charge (`charge.js`).
Ledgers own holds, credits and replay; [partitions](../mesh/partitions/CATSCAN.md) and mesh protocols own when records travel.

## Scope
This directory. `index.js` is its entry.

## Contracts
Inputs: persistent participant identities, host clocks, public credit policies.
Outputs: [settlement records](../../../../docs/settlement-replay.md), signed over canonical JSON under their schema.

## Invariants
- Schemas, signing domains, canonical encodings, refusal codes and texts never change in place.
- An attempt is acknowledged or stopped, never both; the acknowledgment is held and sent in one synchronous step.
- A stage signs a close or a fault, never both.
- Depends only on artifacts, contracts and the data-only receiver policy
  ([partition-receiver-policy.json](../mesh/partitions/partition-receiver-policy.json), which publishes K);
  `scripts/verify-layers.js` enforces this list. Framework-free, WebCrypto only.
- Independent verifiers import nothing from here.

## Acceptance
Evidence: [golden bytes](../../../../tests/unit/settlement-golden-bytes.test.js), [boundary](../../../../tests/unit/settlement-package.test.js),
[signed charge](../../../../tests/integration/whole-model-signed-charge.test.js), `npm run verify:fleet-receipts`.

## Non-goals
Ledger policy, pricing, transport, payment.

## Freedom
Preserve boundaries and recorded contracts.
