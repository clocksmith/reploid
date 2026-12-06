# Browser library extraction

> **Dated record (September 2026), superseded in part.** Complete peer jobs, custody, the
> durable job journal and replay have since been extracted into the package
> ([`packages/reploid/src/mesh/jobs/CATSCAN.md`](../packages/reploid/src/mesh/jobs/CATSCAN.md),
> [`packages/reploid/src/artifacts/custody/CATSCAN.md`](../packages/reploid/src/artifacts/custody/CATSCAN.md)).
> The [package README](../packages/reploid/README.md) and `CATSCAN.md` files are current.

## Ownership

packages/reploid is the publishable browser package. The root package is the
private application and development workspace. self/ remains the static host
surface; server/ and deployment tooling remain outside the library.

JavaScript implementations and declaration files live together in the package.
Schemas, profiles and selectable policies are JSON. Application-only configuration
is shared/config/reploid-library.json. Legacy URL, localStorage, credential and
instance translation is confined to application adapters.

## Extracted owners

- Minimal agent runtime and the dependency-injected Zero/X agent loop.
- Response parsing, cycle artifacts and tool execution with explicit loader ports.
- VFS and explicit memory/IndexedDB persistence.
- Assignment WebRTC/signaling and separate swarm WebRTC/BroadcastChannel protocols.
- Whole-request peer generation requests, streaming, receipt exchange and bounded in-memory duplicate handling.
- Contribution heuristics and explicit local/remote placement.
- Identity signature primitives and the signed improvement episode ledger.

Old modules forward to the generated package copy. Application prompts, catalog
selection, provider policy, credentials, startup and routes stay application-owned.
The application consumes createReploid; its legacy createSelfRuntime signature
adapts existing UI callers. Zero/X retain the exported low-level AgentLoop factory
while their broader dependency graph is migrated.

## Deliberately unfinished boundaries

Complete peer jobs (request, provider, cancellation, replay and episode verification) now
live in `packages/reploid/src/mesh/jobs/`, custody in `packages/reploid/src/artifacts/custody/`,
and the durable job journal in `packages/reploid/src/artifacts/job-journal.js`. The host
still supplies operation contracts, policy, consent, model admission and execution ports. The
legacy generation duplicate cache is not a substitute for the journal. Multi-model experimental
coordination has not been repackaged or qualified.

The improvement ledger moved without making its recorder an independent evaluator.
Protected execution, external evaluator attestation, approval/activation adapters
and Genesis recovery integration still require migration. Existing guards remain
with their current owners. Package extraction does not prove recursive improvement.

Initial extraction boundary; subsequent library verification lives in [`packages/reploid/README.md`](../packages/reploid/README.md) and [`CATSCAN.md`](../CATSCAN.md).
Existing routes and public model admission are not intentionally changed.
Simulatte is untouched.

## Asset and loader contract

npm run sync:library copies package source into shared/vendor/reploid and records
byte hashes. That generated copy preserves relative package paths. It is not a
hand-maintained fork. Importing the package does not register a service worker or
take ownership of an embedding application's root.

VFS module loading is a host port with explicit path authorization. The existing
application keeps its current VFS/service-worker loader. Generated candidate code
must be evaluated under a host-provided isolation contract, not assumed safe merely
because a worker or blob URL is involved.

## Acceptance status

At the initial extraction snapshot, tests and packaging checks had not yet run; CI now runs `npm run verify:library`, `npm run verify:library-types`, and `npm run test:library` / `node tests/library-package-acceptance.js` against [`packages/reploid/README.md`](../packages/reploid/README.md). Source generation alone is not deployment permission.
