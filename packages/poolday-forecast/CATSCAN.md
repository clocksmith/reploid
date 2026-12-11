# CATSCAN: Poolday Forecast SDK (`@reploid/poolday-forecast`)

Parent: [Reploid](../../CATSCAN.md)

## Target

Purpose: not yet stated by owner. What it does: re-exports the complete-forecast
contracts (provider adverts, intents, assignments, receipts, agreements,
episodes) over Poolday's signed peer records as one bundled ESM package.

## Authority

Owns only the package entry and its declarations. Behavior is owned by the
re-exported sources:
[complete-forecast.js](../../apps/poolday/pool/complete-forecast.js),
[forecast-workload.js](../../shared/pool/forecast-workload.js),
[peer-protocol.js](../../apps/poolday/pool/peer-protocol.js) and
[executable-pack.js](../../shared/pool/executable-pack.js).

## Scope

`index.js`, `index.d.ts`, `package.json`. Publishable (MIT, not private):
`prepack` runs [build-poolday-forecast-sdk.js](../../scripts/build-poolday-forecast-sdk.js),
which writes `dist/` and `provenance.json`; neither is committed.

## Contracts

Inputs: forecast intents, adverts, assignments and receipts.
Outputs: signed or verified forecast records.
Data: signed forecast records, model contracts, costs and Doppler evidence
hashes. Money: none moved; cost fields are validated only. Network: none.

## Invariants

- The package adds no logic of its own; it bundles the sources above.
- Provenance lists every bundled source hash.

## Acceptance

Evidence: [pool-complete-forecast.test.js](../../tests/unit/pool-complete-forecast.test.js).

## Non-goals

Running forecasts, payment, publication decisions.

## Freedom

Change the bundling; keep the exported names.
