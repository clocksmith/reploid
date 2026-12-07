# CATSCAN: Artifact Custody

Parent: [Reploid Browser Library](../../../CATSCAN.md)

## Target
Exchange authorized model shards and retain useful pieces across network participants without redundant downloads where verified custody permits reuse.

## Authority
Owns authorized chunk requests, integrity, checkpoints and artifact reconstruction. Custody does not grant execution or redistribution authority; Doppler verifies final Pack bytes.

## Scope
This directory and unchartered descendants.

## Contracts
Inputs: immutable policy and explicit host ports.
Outputs: bounded operations, state, failures and retained evidence.
The exchange composition discovers bounded file inventories and binds per-file
v2 grants to actual requesters and suppliers. Host ports pin expected file
identity and verify final bytes; inventory possession grants no redistribution.
Weight supply offers empty caches under-supplied pieces, held under a signed
storage cap; served bytes only from confirmed transfers.

## Invariants
- [Library invariants](../../../CATSCAN.md#invariants) apply.
- Certificates travel beside grants, never inside; unbound ones are dropped; certified requesters attest exact receipts.
- Storage shards do not establish computational partitions. Retention and redistribution remain bounded by participant grants; placement cannot infer execution permission from possession.
- Pausing supply never stops consumption.
- Advertisements do not acquire bytes. Explicit offers bound supply budgets and
  simultaneous transfers. Dedicated byte channels reuse signed chunk custody and
  checkpoint validation. Stop revokes outstanding supply; close settles owned work.

## Acceptance
Evidence: [contract tests](../../../../../tests/unit/pool-peer-pack-custody.test.js).
Exchange: [tests](../../../../../tests/unit/custody-exchange.test.js).
Weight supply: [acceptance](../../../../../tests/integration/weight-supply-transport.test.js), [fast](../../../../../tests/integration/weight-supply-acceptance.test.js).
Run tests/unit/pool-peer-pack-custody.test.js and tests/e2e/cuj-04-contribute.spec.js from the repository root.

## Non-goals
Application catalogs, credentials, product UI, scientific truth and deployment claims.

## Freedom
Preserve these boundaries and executable acceptance.
