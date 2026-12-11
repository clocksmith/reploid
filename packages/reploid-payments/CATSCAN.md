# CATSCAN: Solana USDC Payments (`@reploid/payments`)

Parent: [Reploid](../../CATSCAN.md)

## Target

Purpose: not yet stated by owner. What it does: signs USD job quotes and
builds, checks and verifies peer-to-peer native USDC transfers on Solana
([guide](../../docs/solana-usdc-payments.md)). Open conflict, not decided here:
[GOALS.md](../../GOALS.md) pauses cash payouts, yet this code supports
`mainnet-beta` USDC.

## Authority

Owns quote format `reploid.usdc-quote/v1`, the pinned network profiles and
transaction checks. Wallet keys, RPC choice and fee limits stay with each
participant; Reploid holds no funds.

## Scope

`index.js`, `quote.js`, `solana.js`. Private (`"private": true`), never
published; the `reploid payment` CLI
([solana-usdc.js](../../scripts/settlement/solana-usdc.js)) uses it.

## Contracts

Inputs: job terms, wallet addresses and the caller's Solana RPC.
Outputs: signed quotes, unsigned transactions and payment verifications.
Money: real USDC on `mainnet-beta` (Circle mint), test USDC on `devnet` and a
distinct `localnet`. Data: wallet addresses, job ID, USD price, expiry and a
memo holding only the signed-terms digest. Network: the caller's Solana RPC.

## Invariants

- Genesis hash and mint are pinned per network; the RPC genesis is checked
  before preparing, signing, submitting or verifying.
- One USD cent equals 10,000 USDC base units; one quote binds one job.

## Acceptance

Evidence: [quote](../../tests/unit/settlement-usdc-quote.test.js),
[rail](../../tests/unit/settlement-usdc-rail.test.js),
[CLI](../../tests/unit/settlement-solana-usdc-cli.test.js).

## Non-goals

Custody, exchange, pricing policy, cash payout activation.

## Freedom

Change internals; keep the pins, quote format and checks.
