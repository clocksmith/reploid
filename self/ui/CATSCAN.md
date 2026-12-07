# CATSCAN: Browser Interfaces

Parent: [Browser Runtime](../CATSCAN.md)

## Target

Render each declared surface's authoritative state and actions without inventing new authority or widening claims.

## Authority
- Owns browser presentation, interaction state, accessibility, and progressive disclosure.
- Does not own scientific acceptance, candidate promotion, transport guarantees, or persisted domain truth.

## Scope

- Includes this directory and unchartered descendants.

## Contracts

Inputs:
- Surface boundaries from [surface intents](../../shared/config/surface-intents.js).
- State from the owning runtime component.

Outputs:
- User-visible Zero and X interfaces in their child components; Poolday interfaces belong to [Poolday](../../apps/poolday/CATSCAN.md).

## Invariants
- UI labels and status cannot imply stronger evidence than the underlying record.
- Surface-specific controls remain within the owning component's authority.
- Errors, pending states, and unavailable evidence remain visible.

## Acceptance
- Shared visual contracts and surface boot behavior pass focused tests.
- Zero and X use the RD design system ([bundle](../styles/rd.css), [components](rd-components.js)); never Poolday classes or tokens.
- Evidence: [RD verification](../../scripts/verify-rd-css.js), [RD component tests](../../tests/unit/rd-design-system.test.js) and [browser boot test](../../tests/e2e/cuj-08-self-improvement.spec.js).

## Non-goals
- Creating competing dashboards for infrastructure that belongs in progressive disclosure.

## Freedom
Any mechanism is permitted if it preserves these boundaries and passes the acceptance evidence.
