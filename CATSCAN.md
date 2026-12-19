# CATSCAN: Reploid

Parent: none

## Target

Qualify bounded AI service; retain distributed-intelligence research.

## Authority

Owns boundaries, precedence, proof. `packages/reploid/` implements; applications compose; UI requests.

## Scope

Work not narrowed by child charters.

## Contracts

Inputs: [GOALS.md](GOALS.md) mission, [INTENT.md](INTENT.md) protections,
[product contract](docs/product-specification.md) terms, [claim index](docs/status/surface-claim-index.json) qualification.

Outputs: [README](README.md) navigation, [component index](docs/component-index.md) ownership.

## Invariants

- Doppler defines/executes model computations; Reploid coordinates/evolves; Poolday connects/transfers/recovers.
- Exactly two forms, browser tab and Node server ([INTENT](INTENT.md#invariants)), share participant contracts; support qualifies separately.
- Prepared peer paths require no requester weights; contribution preparation is separate.
- Model judgments/scores never replace permission authority, nor evaluation/adoption authority outside the Zero and X instances.
- Storage, whole requests, partitions and agent subtasks retain distinct contracts.
- Placement preserves semantics, expert selection and disclosure grants.
- Problem-solving and improvement keep separate authority/lifecycles.
- Outside the Zero and X instances, candidates cannot alter evaluators or grants, erase failures, escalate permissions or self-approve. Inside its own instance, Zero or X may change anything except the rollback point and audit log ([self/INTENT.md](self/INTENT.md)).
- Outside the Zero and X instances, independent evaluation gates reversible adoption; weight changes require separate execution/evaluation contracts.
- Bayesian adaptation preserves uncertainty, provenance and observation dependencies.
- Permissions/budgets precede ranking; granted runtime operation remains CI-independent.
- Require artifact identities, numerical tolerances, allocation budgets, cancellation
  settlement; never promise universal determinism or immediate GPU termination.
- Claims require evidence.

## Acceptance

- Prefer feasible whole-model service; require scoped demand, supply and complete-request economics.
- Compare strongest feasible local and equivalent centralized resources, counting
  communication, evaluation, verification, failures, human intervention.
- Evidence: [validator tests](tests/unit/catscan.test.js).
- Live network: [scripts/network-check.js](scripts/network-check.js) asks the public room's agreed routes every 15 min from Suby and alerts on failure; it observes, never restarts.

## Non-goals

Activity/extraction/adoption as capability proof; infrastructure/model output
as biological truth; runtime/resource-settlement acceptance as financial-accounting,
useful-answer or commercial proof.

## Freedom
Preserve boundaries and acceptance.

*Last updated: October 2026*
