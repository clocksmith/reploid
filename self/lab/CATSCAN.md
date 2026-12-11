# CATSCAN: Lab Surface Composition

Parent: [Browser Runtime](../CATSCAN.md)

## Target

Compose minimal Zero and optional X upgrades from explicit profiles; assign experimental authority separately.

## Authority
- Owns lab route profiles, mirrors, runtime surface assembly, and operator-facing lab selection.
- Does not grant Poolday policy authority through a route or merge lab records with research evidence. Self-approval inside an instance is the instance's own ([INTENT](../INTENT.md)); a route adds no approval of its own.

## Scope

- Includes this directory and unchartered descendants.

## Contracts

Inputs:
- Route profiles from [profiles.js](profiles.js).
- Surface boundaries from [surface intents](../../shared/config/surface-intents.js).

Outputs:
- Composed lab surfaces through [surface.js](surface.js).

## Invariants
- X extends Zero only with operator-selected executable features and resources from one resolved surface; [zero-extension.json](../../docs/x/zero-extension.json) records where X's runtime still differs from Zero's.
- A route grants no evaluation authority: evaluator ports, protected suites and host authorization establish separation.
- Feature exclusions and immutable authority ceilings are separate; extensions cannot relax the ceiling.
- Lab availability is not evidence of prospective product improvement.

## Acceptance
- Route profiles resolve to the correct isolated surface intent.
- Evidence: [surface-intent tests](../../tests/unit/surface-intents.test.js) and [browser boot test](../../tests/e2e/cuj-08-self-improvement.spec.js).

## Non-goals
- Presenting Zero or X as ordinary Research Room navigation before prospective proof.

## Freedom
Any mechanism is permitted if it preserves these boundaries and passes the acceptance evidence.
