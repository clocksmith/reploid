# Direct USDC payments

A provider quotes a job in USD and receives native USDC in its own Solana wallet.
A contributor can spend those earnings with another provider. The new provider
can sponsor the network fee and open the receiving token account. Each party
uses its own wallet and a Solana RPC it trusts. B and C can complete the second purchase with A and Reploid offline.

Use `reploid payment --help` or, from a checkout, `npm run payment -- --help`.
`mainnet-beta` selects Circle's native Solana USDC. `devnet` selects Circle's
test mint. Both profiles pin the genesis hash, mint and classic SPL Token
program. `localnet` is a distinct test ledger. The program checks the RPC
genesis before it prepares, signs, submits or verifies a payment.
[Circle's mint directory](https://developers.circle.com/stablecoins/usdc-contract-addresses)

## Pay a new provider

Suppose B earned 5 USDC from A and wants to spend 1 with C. B and C agree on
the job, the USD price and each other's wallet addresses through a channel they
trust. A quote identifies its issuer by wallet. C assigns a unique job ID
(or lets the CLI generate one) and signs the terms. Each USD cent in the signed
quote specifies exactly 10,000 USDC base units. Only the digest of the signed
terms goes into the transaction memo.

These commands run on the named participant's computer. Each RPC URL belongs
to the person using it. Set the network name, public addresses, expiry in Unix
seconds, paths to each participant's own Solana CLI keypair, and C's spending
limit for transaction fees and token-account rent. Transfer only the quote and
transaction files between B and C.

```sh
# C issues the quote and sends quote.json to B.
reploid payment quote --network "$NETWORK" --rpc "$C_RPC" --payer "$B_ADDRESS" \
  --keypair "$C_KEYFILE" --usd 1.00 --expires-at "$EXPIRY" --out quote.json

# B checks the recipient and price and signs only the USDC debit.
reploid payment prepare --quote quote.json --fee-payer "$C_ADDRESS" --rpc "$B_RPC" --out unsigned.tx
reploid payment inspect --quote quote.json --fee-payer "$C_ADDRESS" --rpc "$B_RPC" --transaction unsigned.tx
reploid payment sign --quote quote.json --fee-payer "$C_ADDRESS" --rpc "$B_RPC" \
  --transaction unsigned.tx --role payer --keypair "$B_KEYFILE" --payee "$C_ADDRESS" --usd 1.00 --out payer.tx

# C receives payer.tx, checks the same transfer and signs for fees.
reploid payment sign --quote quote.json --fee-payer "$C_ADDRESS" --rpc "$C_RPC" \
  --transaction payer.tx --role fee-payer --keypair "$C_KEYFILE" --max-fee-lamports "$C_FEE_LIMIT" --out signed.tx
reploid payment submit --quote quote.json --fee-payer "$C_ADDRESS" --rpc "$C_RPC" --transaction signed.tx

# After finality, C checks the signature returned by submit through its own RPC.
reploid payment verify --quote quote.json --fee-payer "$C_ADDRESS" --rpc "$C_RPC" --signature "$SIGNATURE"
```

For a self-funded transfer, use the payer as fee payer, include its fee limit on
the payer signature, and submit that file. Two wallets that sign separate
copies of the same transaction can use `combine`. A fee sponsor signs the
same exact transfer as the payer. Opening a new token account can cost much
more SOL than the network fee. Inspect reports both amounts.

## Receipts and retries

The recipient retains its own signed quote. Verification checks the finalized
transaction, signatures, memo, token program, mint, source and destination
accounts, and the exact debit and credit. `quoteTiming` reports whether the
transfer landed within the quoted window. A late transfer still moves funds.
The recipient decides separately whether the agreed work was delivered.

Keep the signed transaction until it reconciles. After a timeout, check its
signature and resubmit those exact bytes if needed. The payer CLI records its
authorization before releasing a signature. A second process using the same
state directory can sign the same message again. A different quote or blockhash
for that payer, network and job is refused. Keep that directory when restarting
the CLI. Separate wallets, devices or state directories require the operator
to reconcile outstanding payments. A transaction memo alone cannot prevent a
second transfer. This is a direct payment with no escrow or automatic refund.

## Wallet integration and verification

The workspace package `@reploid/payments` exposes `createUsdcQuote` for a
wallet's message-signing callback. Use `verifyUsdcQuote` with the expected
wallets before passing its result to `buildUsdcTransaction`. Each signer can
call `assertUsdcTransaction` with the agreed fee payer before signing the
standard Solana transaction. To verify a historical payment, open the saved
quote with `verifyUsdcQuote(envelope, { now: null, expectedPayee })`, then call
`verifyUsdcPayment` with that quote, the signature and your own connection.

The [retained rehearsal](../scripts/settlement/receipts/solana-usdc-earn-spend.json)
covers two finalized transfers on an isolated Agave validator with three fresh
wallets controlled by one operator. B started with zero tokens and zero SOL,
earned 5 test tokens and spent 1 with C. A's CLI key was removed before the
second payment. C's wallet paid its fees. Both token movements were checked
using the CLI without a signing key. The local mint holds test tokens. Peer
discovery, model execution and an independent commercial purchase need their
own evidence.

```sh
SOLANA_TEST_VALIDATOR=/path/to/solana-test-validator \
  node scripts/settlement/solana-usdc-rehearsal.js --out /tmp/new-usdc-receipt.json
```

## Earn first, spend with a different provider

In the [second rehearsal](../scripts/settlement/receipts/solana-usdc-earned-purchase-v2.json),
C signs the $1 purchase quote first. B signs the $5 earning quote for A with a
job ID derived from both the earning job and C's quote digest. A's finalized
payment binds that commitment. A different purchase, price or provider breaks
the link. These linked IDs are specific to the rehearsal. The ordinary payment
format lets people keep unrelated jobs private.

The two-job balance is sampled before the fee control. A separate $1
transfer then uses the same payer, sponsor and receiving token account after
that account is already open. The receipt reports the actual transaction fee,
the lamports added to the receiving account, and C's total SOL debit for each
transfer. C paid 10,000 lamports in network fees both times. The first transfer
also funded the new token account with 2,039,280 lamports. The control measures
recurring cost and counts as zero jobs. These values are specific to this run.

The receipt includes all three public signed transactions. To recheck the
quote linkage, transaction contents and wallet signatures offline after installing
dependencies, run:

```sh
npx --no-install vitest run --config tests/vitest.config.js tests/unit/settlement-usdc-rail.test.js
```

Confirmation slots and balance observations come from the disposable validator
during the run. Use a fresh rehearsal for an independent observation.

For the field trial, use three independent operators and two real inference
jobs. Before either job runs, B picks work they want from C, agrees to its
price and acceptance check, and records the signed choice. Verify B starts with
zero USDC across accounts for this mint. Keep the accepted output and signed
quote for each job. After A pays B for the first output, take A and Reploid's
settlement service offline. B must buy the chosen job using only those earnings.
C verifies the finalized payment on its own RPC and B checks the second output.
Report the two accepted jobs, balance history and fees separately. A one-operator
validator rehearsal establishes the payment mechanics only.
