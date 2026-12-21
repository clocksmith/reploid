# CATSCAN: Poolday Evidence Runtime

Parent: [Poolday Product](../CATSCAN.md)

## Target

Coordinate authorized storage/compute and evaluated intelligence; adjudicate public-protein evidence.

## Authority
- Owns admission, assignment, recovery/accounting integration.
- Composes transport/jobs/custody with host policy; swarm stays distinct.
- Doppler owns Pack integrity/partitions/math; Reploid places eligible work.
- Cannot grant disclosures/adoption or own relays.

## Scope

- Subtree.

## Contracts

Inputs:
- [Product contract](../../../docs/product-specification.md).
- [Runtime policy](../../../shared/pool/pool-config.json).

Outputs:
- [Custody](../../../shared/pool/peer-pack-custody.js), [retrieval](document-search.js).
- [Receipts](../../../shared/pool/inference-receipt.js), [state](research-cycle.js), [checkpoints](discovery-contract.js), [actions](discovery-candidate-action.js).
- [Records](evidence-network.js), [campaign](protein-uncertainty-campaign.js), [adjudication](adjudication-north-star.js), [promotion](scientific-policy-promotion.js), [value](realized-action-value.js).
- Forecasts reuse [assignments](../../../shared/pool/peer-assignment.js)/signatures/acceptance; applications review, never admit.
- [Jobs](../../../shared/pool/peer-pack-job.js), [acceptance](peer-pack-episode.js): pins, public consent, bounds. The job, acceptance, planning and adapter checks live in [shared/pool](../../../shared/pool/pack-operation-checks.js), where a Node server reads the same files; this directory keeps local execution and the engine wiring.

## Invariants
- Receipts prove signed records only.
- Adapters own comparisons; networking remains generic.
- JSON owns policy; Doppler owns math; Bayesian placement tracks costs/provenance.
- Private inputs require disclosure; custody grants no execution.
- Archive and decision memory remain distinct.
- Agreement/context prove no truth; reuse requires review.
- Duplicates count once; corrections/revocations supersede.
- Hosted v2 signs current agreement/attempt/economics. Member URLs and signing
  timestamps never reprice committed decisions. Deploy matching server before
  browser; never downgrade on verification rejection. Peer/forecast retain v1.
- Candidates authorize nothing; remain outside memory.
- Numeric uncertainty needs versioned methods/vector metrics.
- Imports never establish truth.
- Campaigns order disagreement, never volume/biological priority.
- Scientific-policy: Zero proposes; X evaluates cohorts; Poolday admits.
- Value requires approved actions/outcomes/causality/acceptance.

## Acceptance
- [Operations](../../../tests/unit/pool-pack-operation.test.js) and [jobs](../../../tests/unit/pool-peer-pack-job.test.js) pass.
- Evidence: [custody](../../../tests/unit/pool-peer-pack-custody.test.js), [pool](../../../tests/unit/pool-contract.test.js), [cycle](../../../tests/unit/pool-research-cycle.test.js), [action](../../../tests/unit/pool-discovery-candidate-action.test.js), [replay](../../../tests/unit/pool-discovery-contract.test.js), [adjudication](../../../tests/unit/pool-adjudication-experiment.test.js), [promotion](../../../tests/unit/pool-scientific-policy-promotion.test.js), [value](../../../tests/unit/pool-realized-action-value.test.js) pass.

## Non-goals
Volume-as-improvement, invented partitions, hardware attestation, private-sequence admission.

## Freedom
Preserve boundaries/acceptance.
