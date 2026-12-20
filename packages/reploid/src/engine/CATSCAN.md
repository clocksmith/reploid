# CATSCAN: Engine Interface

Parent: [Reploid Browser Library](../../CATSCAN.md)

## Target
Let Reploid use a model engine without knowing which one it is.

## Authority
Owns the capability names and the functions each may carry. An adapter owns the
translation to one engine. Doppler owns model computation.

## Scope
This directory.

## Contracts
Inputs: an adapter's lazy capability loaders.

Outputs: frozen capability views, or a refusal with code `ENGINE_CAPABILITY_MISSING`.

## Invariants
- Importing this module loads no engine, GPU or model.
- A missing capability is refused, never replaced by another engine.
- Names already sent to peers or signed keep their meaning; this interface renames none.

## Acceptance
Evidence: [engine tests](../../../../tests/unit/engine-interface.test.js) and
[boundary check](../../../../scripts/verify-engine-boundary.mjs).

## Non-goals
Model arithmetic, engine selection by peers, or claims that engines give equal results.

## Freedom
Preserve the capability boundary.
