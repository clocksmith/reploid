# CATSCAN: Zero Capsule

Parent: [Browser Runtime](../CATSCAN.md)

## Target

Assemble a small fresh Zero from its saved configuration, UI and agent capsules.

## Authority

Owns explicit browser composition and source-only reproduction. The shared agent
engine owns execution; the existing verification and activation owners gate tools.

## Scope

This subtree. Fresh `/zero` and fresh `/x` at `spark` ("None: Zero core") boot this capsule;
returning legacy instances, upgraded `/x` (`reflection..full`) and Poolday retain their own startup.
[zero-extension.json](../../docs/x/zero-extension.json) records `/x`'s two-file upgrade-selector
adapter and `npm run verify:x-extension` keeps Zero's closure free of X-only imports and branches.

## Contracts

Inputs: a complete hash-bound source descriptor and explicitly selected inference.
Outputs: a preserved VFS, conversation and reproducible source image.

## Invariants

- Never clear, migrate or overwrite an existing instance to install this seed. The one exception is a saved
  capsule whose source is still an issued stock descriptor byte for byte (`managedSeeds` in
  [boot.js](boot.js)): boot moves it to the current stock source, keeps its state, and reports the
  change (`upgradedFrom`, a console line and the boot status). A capsule its instance changed is never upgraded.
- Configuration and exports never contain credentials or private run state.
- Missing verification, changed bytes or rejected activation cannot install tools.
- Model turns ([mesh.js](mesh.js)) reach the network only through the [client API](../../packages/reploid/src/inference/CATSCAN.md).
  [request-inference.js](request-inference.js) joins this browser's network through the library's client for a page that only asks; a Node server can take its place.
- Capsules receive only scoped host ports; source hashes prove integrity, not trust.
- Count host, provider and verification dependencies separately from assembly code.

## Acceptance

Fresh and returning boot, verified tool creation, disposal, source reproduction,
tamper rejection and legacy preservation pass focused capsule tests.

Evidence: [boot preservation](../../tests/unit/zero-capsule-boot.test.js),
[real verification and scoped tools](../../tests/unit/zero-capsule-tools.test.js),
[source-only image](../../tests/unit/zero-capsule-image.test.js),
[RD styling and capsule stylesheets](../../tests/unit/rd-design-system.test.js).

## Non-goals

Upgrading changed, authored or exported capsules, arbitrary JavaScript isolation, L1/L2/L3 qualification, deployment.

## Freedom

Keep the composition compact and readable without hiding required dependencies.
