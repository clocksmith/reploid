# Direct paid jobs

A provider can quote a buyer for an interruptible whole-model inference job. The
buyer can find the provider through any directory and verify the signed quote
with its own client. Free inference, contribution preferences and the service
credit ledger have separate terms. Enabling downloads or serving a free
request never authorizes a purchase or accepts a paid job.

For direct wallet payments, use the [Solana USDC layer](solana-usdc-payments.md).
The Bitcoin examples below are historical, test-fund escrow rehearsals.

## Agreement and delivery

1. Share the service record and agree on its digest, model build, completion
   criteria, interruption/refund rules and time limits. The portable agreement
   binds that digest, a fresh job ID, both participant identities, the payee,
   the exact amount, the settlement rail, expiry and fee terms. Both parties
   sign the same digest with their own Reploid identity. An old signed offer
   can still be inspected after expiry. Starting work requires a valid offer
   and confirmed, unspent funding.
2. In the Bitcoin Core **regtest** profile the buyer funds a two-of-three
   output for the agreed payout plus a spending fee. The third key belongs to
   an arbiter the parties select. A separate zero-value output commits to the
   job digest. Before funding is published, the buyer obtains a signed refund
   that becomes spendable at the agreed block height. Each party checks the
   destinations and amounts against its copy of the agreement. The provider
   checks the commitment and funding against its node before accepting work.
3. For an accepted answer the provider and buyer sign a measured execution
   receipt. Its request ID binds the agreement digest. The verifier checks the
   exact model, participant identities, completion and both signatures. The
   buyer and provider can then release the payout directly. If the buyer goes
   offline after countersigning delivery, the provider and arbiter can release
   it. If work times out the buyer can publish the pre-signed refund. Once
   confirmed, an escrow output can be spent just once.

The chain enforces the spending keys and locktime. The parties remain
responsible for judging the service and authorizing payment. Two cooperating
keyholders control the output. The selected arbiter therefore matters. A signed
answer records what the parties accepted. It cannot attest which hardware ran
the model. Bitcoin fees are explicit and the pilot pays zero platform fees.

## Reproduce the settlement rehearsal

Use Node and Bitcoin Core 29 with `bitcoind` on PATH, or set `BITCOIN_BIN` to
its bin directory. Each command starts and removes a disposable, disconnected
regtest node. The replay needs neither a wallet nor access to a Reploid server.

```sh
node scripts/settlement/bitcoin-regtest-pilot.js > /tmp/reploid-paid-jobs.json
node scripts/settlement/replay-paid-jobs.js /tmp/reploid-paid-jobs.json
```

To check the retained run directly, pass
[`scripts/settlement/receipts/direct-paid-jobs-regtest.json`](../scripts/settlement/receipts/direct-paid-jobs-regtest.json)
to the replay command. Each job locked 101,000 test satoshis. Two outputs paid
the provider 100,000 each and the third refunded the buyer 100,000. Each spend
consumed 1,000 in fees. The funding wallet paid its transaction fee separately.

The three jobs use synthetic signed inference receipts. The producer exercises
cooperative payment, arbiter-assisted payment and timeout, including refused
premature refunds and conflicting spends. The replayer verifies the blocks,
transaction inclusion, job signatures, exact escrow and confirmed destinations.
The entire rehearsal runs under one operator on valueless test funds.

## Acceptance for a paid service

Use a repeat buyer with an existing interruptible workload and an independently
operated provider. The buyer sets the quality check and price ceiling before
funding. Record completed, rejected and retried jobs, observed latency, amounts
received, actual fees, metered energy and operator time. Compare against the
buyer's usual service. Report a repeat purchase at the buyer's own expense
and provider net proceeds after measured costs. An independent operator must
be able to verify the evidence without a Reploid account.

Live deployment also needs durable admission keyed by both job and funding
outpoint across restarts, confirmation/reorg policy, enough time before refund
for delivery and settlement, and a working dispute procedure. For pooled jobs
each participant must accept its exact share and the consequences of partial
delivery before starting. This implementation accepts one provider per job.

## Silent buyer on a delivered patch

The K=1 patch rehearsal uses one disposable Bitcoin Core 29 regtest per job.
Both sides sign for the same delivery witness and referee. The referee
receives the salted hidden cases privately, checks them against the commitment,
and signs for custody and the quoted escrow terms before the parties sign the
lease. The provider pre-signs payment to its quoted address. The buyer and
provider pre-sign a delayed refund. The referee stores both authorizations on
disk before the buyer broadcasts funding. Once funded, the rehearsal unloads
both trading wallets. Only the referee wallet remains available.

The four records are the buyer's job, the countersigned lease, the witnessed
submission when one exists, and the referee's resolution. The witness retains
the actual patch and signs a closing statement for its agreed inbox. A timely
submission and a missed buyer verdict at that inbox establish buyer default.
The referee retrieves the patch and reruns the deposited tests to decide payment.
A public-passing patch that fails the hidden check receives a reproducible
rejection, including the original cases, salt, and failure log. A successful
review keeps its opening private. The confirmed Bitcoin transaction records
who received the funds.

| Case | Witnessed delivery | Referee decision at block 119 | Confirmed transfer |
| --- | --- | --- | --- |
| Correct patch | Last eligible block, 114 | Accept | Provider, 100,000 test sats at 120 |
| Incorrect upper bound, public tests pass | Last eligible block, 114 | Reject on the 10-gram case | Buyer, 100,000 at 123 |
| No delivery | Witness closed an empty inbox | Expired | Buyer, 100,000 at 123 |

The buyer verdict was due at block 118. The dated refund first entered the
mempool at tip 122. Each settlement request ran twice before confirmation.
The replay imports the retained blocks into new walletless nodes and checks
the signatures, rejection evidence, spent escrow output, confirmed recipient
and competing spend. Run the following command to verify the retained receipt.

```sh
node scripts/settlement/patch-rehearsal.js replay scripts/settlement/receipts/silent-buyer-patches-regtest.json
```

To generate new cases, use `run` in place of `replay` with a new output path.
The retained run restricted network access to loopback and started only local
Bitcoin daemons. One operator supplied the four identities. Opening the test
on rejection lets another reader reproduce the result for this deliberately
bounded data-only patch. In a real job, both sides must accept the witness's
clock and inbox, the referee's judgment and the time allowed for confirmation.
Block intervals vary. A funded trial with independent operators is the next
test of the deadline and demand at an agreed price.
