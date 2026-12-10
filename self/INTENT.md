# INTENT: Zero & X Research Runtime (`self`)

Parent: [Reploid INTENT](../INTENT.md) · Charter: [CATSCAN.md](CATSCAN.md)

## Why this exists

House the separate, **currently paused** distributed-intelligence and
self-improvement research surfaces (`Zero` and `X`) in an explicit firewall so
their experimental boot, agent, and self-modification work does not bleed into
or redefine the Poolday inference exchange.

## Intended outcome

Zero stays a minimal, inspectable browser-resident agent substrate that boots
from its own source; X extends Zero strictly by layering upgrade modules above
`spark` without forking Zero's core modules—while keeping all research claims
separate from the public exchange's product commitments ([GOALS.md](../GOALS.md#separate-research-track-zero-and-x)).

## Invariants that must survive redesigns

- **Firewall from the public exchange:** Research work here is not a product
  commitment for `replo.id` and does not authorize concurrent marketplace,
  self-improving placement, or autonomous rollout changes.
- **X extends Zero, never forks it:** At `spark`, X boots Zero's capsule via
  [host/boot-x.js](host/boot-x.js) and loads extra modules only for higher
  upgrades. The narrow adapter in [zero-extension.json](../docs/x/zero-extension.json)
  may only shrink (`npm run verify:x-extension`).
- **Self-directed evolution inside the instance:** X may approve its own
  candidate changes and widen its own grants; recursive self-improvement is the
  point of this research (owner decision, 2026-12-10). Changes stay reversible,
  and candidates cannot modify the evaluators that judge them or erase failures.
  Recursive improvement claims require causal A-to-B-to-C transfer evidence, not
  activity or self-reproduction.
- **The instance is the boundary:** That authority ends at X's own instance.
  `/x` boots from Poolday's entry page on `replo.id` and shares its browser
  storage, so X must not read or change Poolday's data, keys, credits or
  exchange state.
- **Clear surface identity:** Every route resolves to one declared surface and
  authority profile, with recovery state kept distinct from mutable state.

## Verification

- Extension boundary: `npm run verify:x-extension`.
- Boot & runtime checks: [boot.spec.js](../tests/e2e/cuj-08-self-improvement.spec.js) and [self-runtime.test.js](../tests/unit/self-runtime.test.js).
