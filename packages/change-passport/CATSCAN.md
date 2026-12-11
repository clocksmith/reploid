# CATSCAN: Change Passport Client (`@reploid/change-passport`)

Parent: [Reploid](../../CATSCAN.md)

## Target

Purpose: not yet stated by owner. The product is an inactive alternative
([product intent](../../docs/change-passport/product-intent.md)). What it does:
a typed HTTP client for the Change Control service (`ChangePassportClient`).

## Authority

Owns the client only. The service and its storage belong to
[Change Control](../../server/change-control/CATSCAN.md).

## Scope

`src/index.ts`, committed `dist/`. Publishable despite the inactive status
(MIT, not private): `prepack` runs
[build-change-passport-sdk.js](../../scripts/build-change-passport-sdk.js).
Still served: the server mounts `/change-control` unless
`REPLOID_CHANGE_CONTROL_ENABLED=false`, and Hosting and the local server serve
the `/passports` page (`change-passport-entry.html`).

## Contracts

Inputs: `baseUrl`, optional `fetchImpl` and access token.
Outputs: typed service responses or `ChangePassportHttpError`.
Calls the caller's `baseUrl` with the caller's `fetch` and optional bearer
token. Data: passports, events, exports, principal and triggers; it can also
request effect and rollback execution, which the service carries out. Money: none.

## Invariants

- No default service URL or credential; `baseUrl` is required.
- `dist/` matches the source (`npm run verify:change-passport:sdk`, CI Smoke).

## Acceptance

Evidence: [SDK](../../tests/unit/change-passport-sdk.test.js),
[service](../../tests/unit/change-passport.test.js).

## Non-goals

Deciding whether the product is active or published.

## Freedom

Change internals; keep the client API.
