# CATSCAN: Doppler Engine Package (`@reploid/engine-doppler`)

Parent: [Reploid](../../CATSCAN.md)

## Target
Let a Reploid request run on a Doppler session without the library knowing Doppler.

## Authority
Owns the calls to Doppler's public session surface and the checks on what a
session returns. Doppler owns model computation. The library owns requests,
receipts and permissions.

## Scope
This directory. The served copy is `shared/vendor/engine-doppler`.

## Contracts
Inputs: an open Doppler session or runtime, and a resolved library configuration.

Outputs: library generation and operation providers, choice scoring and verified results.

## Invariants
- It imports only published `@reploid/core` entries and `dopplerx`.
- The library never imports it.
- Importing it loads no engine, GPU or model.

## Acceptance
Evidence: [session tests](../../tests/unit/doppler-session-contract.test.js),
[provider tests](../../tests/unit/doppler-operation-provider.test.js) and
[layer rules](../../scripts/verify-layers.js).

## Non-goals
Model arithmetic, placement, or a choice of engine.

## Freedom
Preserve the one-way dependency.
