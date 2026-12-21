# CATSCAN: Shared Browser Code

Parent: [Reploid](../CATSCAN.md)

## Target

Serve, from one owner, browser files shared by Poolday and the agent substrate, and environment-neutral bridges used by browser tabs and Node servers.

## Authority
- Owns files referenced from both the product and the substrate, as the [ownership inventory](../docs/ownership-inventory.md) assigns them from references.
- Each file names one owning node from INTENT.md (Browser tab host, Engine adapter, Library, Hosted services, Zero or Poolday UI); other sides consume it. A file reached from several sides needs a row in `SHARED_NODES` (scripts/build-ownership-inventory.js), or `verify:ownership-inventory` fails.
- Does not own product presentation, substrate behavior, or package implementations; `packages/reploid/src` and Doppler own those and `vendor/` delivers them.

## Scope

- Includes this directory and unchartered descendants.

## Contracts

Inputs:
- References from the [browser runtime](../self/CATSCAN.md) and the Poolday product.

Outputs:
- Files served at their paths in the one browser URL namespace composed by [the browser tree](../server/browser-tree.js).

## Invariants
- Shared files load only shared files.
- `engine/` is the browser tab's [engine](../packages/reploid/src/engine/CATSCAN.md): code that needs Doppler asks it for a capability instead of naming a Doppler file.
- Host bridges accept runtime and policy ports; reusable execution lifecycle and device admission belong to `packages/reploid/src`, while browser storage and native filesystem decisions stay with their hosts.
- A file keeps its served path and bytes when it moves between source roots.
- A file used by only one side belongs to that side.
- Modules under `pool/` keep the [Poolday Evidence Runtime](../apps/poolday/pool/CATSCAN.md) contracts. The signed Pack job, acceptance, planning and adapter checks ([pack-operation-checks.js](pool/pack-operation-checks.js), [peer-pack-job.js](pool/peer-pack-job.js)) load no engine and no Poolday code, so a Node server composes the library requester from them ([the graph test](../tests/unit/pack-checks-node-graph.test.js)).

## Acceptance
- Evidence: [boundary check](../scripts/verify-browser-boundaries.js), its [tests](../tests/unit/browser-boundaries.test.js) and `npm run verify:ownership-inventory`.

## Non-goals
- Collecting general utilities that only one side uses.

## Freedom
Any mechanism is permitted if it preserves these boundaries and passes the acceptance evidence.
