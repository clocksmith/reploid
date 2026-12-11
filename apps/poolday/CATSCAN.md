# CATSCAN: Poolday Product

Parent: [Reploid](../../CATSCAN.md)

## Target

Serve replo.id: shared models first, independent conversations, and secondary device contribution and production.

## Authority
- Owns the product's HTML entries, interface, runtime, host composition and configuration in this tree.
- Loads shared code and only the documented substrate entry points, never substrate internals.
- Does not own the agent/VFS substrate, shared browser code, Doppler computation or hosted relay truth.

## Scope

- Includes this directory and unchartered descendants.

## Contracts

Inputs:
- Surface selection from [surface intents](../../shared/config/surface-intents.js) and [shared browser code](../../shared/CATSCAN.md).

Outputs:
- replo.id routes through [index.html](index.html) and the Poolday UI bundle ([bundle](ui/react/app.js)), built from [apps/poolday-ui](../poolday-ui/CATSCAN.md).
- `/design` through [design.html](design.html): the design system page, built from `@reploid/poolday-ui` ([contract](../../docs/poolday-ui-architecture.md)).
- `/docs` through [docs.html](docs.html).
- The local Node server serves product routes through [pool-entry.html](pool-entry.html) (`server/proxy-static.js`), a boot page without the public page metadata; Firebase Hosting serves index.html. Purpose of keeping both: not yet stated by owner.

Other served pages (purpose: not yet stated by owner):
- [document-study.html](document-study.html) with [host/document-study.js](host/document-study.js): a document-comparison study questionnaire. Anyone with the URL can open it. It stores a start time in localStorage and builds a feedback JSON file the participant downloads and sends to the organizer; nothing is uploaded.
- [repair-smoke.html](repair-smoke.html): an asset-delivery check, driven by `scripts/verify-swarm-runtime.js`. Anyone with the URL can open it. It loads the pinned Doppler runtime and fetches every bundled shader; it writes nothing.

## Invariants
- Every screen composes `@reploid/poolday-ui` only; no markup is written outside it (the ratchet is at zero). The one named exception is `document-study.html`, listed with its reason in the [legacy UI check](../../scripts/verify-poolday-ui-ratchet.mjs).
- A route resolves to one declared surface and authority profile.
- Recovery state and mutable state remain distinguishable.
- Browser-local claims and UI labels cannot imply stronger evidence than the underlying record.
- Product controls use live data and execution. Keep scripted peers, responses, and network scenarios in tests.
- Errors, pending states, and unavailable evidence remain visible.
- Served URLs do not depend on which source root holds a file.

## Acceptance
- Routes boot, render and keep their boundaries.
- Evidence: [browser boot test](../../tests/e2e/cuj-08-self-improvement.spec.js), [context preview and recovery journey](../../tests/e2e/cuj-03-recovery-and-history.spec.js), [UI tests](../../tests/unit/production-surface.test.ts), [CSS verification](../../scripts/verify-poolday-css-layers.js), [boundary check](../../scripts/verify-browser-boundaries.js) and the [design-system check](../../scripts/check-poolday-ui-boundaries.mjs).

## Non-goals
- Making substrate capabilities visible in the product.

## Freedom
Any mechanism is permitted if it preserves these boundaries and passes the acceptance evidence.
