# Four physical computers earn and spend one private service credit

On December 7, 2026 UTC, one operator ran four native Qwen 3.5 0.8B generations on Mars, Jupiter, Suby and Miles. Mars could reserve one non-cash test credit from an opening balance of zero. The other three accounts had zero borrowing allowance. Each served a request, earned one credit, then spent that credit on the next machine. The fourth payout repaid Mars. The public ledger stayed disabled.

| Payer | Computer that answered | Generated tokens | Debit | Payout | Remaining hold |
| --- | --- | ---: | ---: | ---: | ---: |
| Mars | Jupiter | 1 | 1 | 1 | 0 |
| Jupiter | Suby | 1 | 1 | 1 | 0 |
| Suby | Miles | 1 | 1 | 1 | 0 |
| Miles | Mars | 1 | 1 | 1 | 0 |

All four completions report 18 input tokens, one generated token, and `max-tokens` as the stop reason. The run used the base model `qwen-3-5-0-8b-q4k-ef16-af32-vf16` with manifest SHA-256 `cdda7ddc748f581e3c79b5067fc8647a20d43c7030644e0c48b1560a1ac30d7d`. The adapter list in each signed completion is empty. The configured engine was `dopplerx@0.2.10`.

## Replay the four settlements offline

From the root of this Reploid revision, with the locked dependencies installed, run:

```sh
evidence="$PWD/docs/evidence/owned-fleet-ring"
node scripts/settlement/owned-fleet.js verify \
  --state "$evidence" --receipts "$evidence" \
  --coordinator-key "$evidence/coordinator-public.json" \
  --fingerprint 111c-919b-476a-c4f1-1700-eff6-5633-28d6
```

A passing replay prints `ok: true`, four different reservations in the order above, and four final balances of zero. For each leg it verifies the requester and provider signatures, matches their completion to the settlement and model, recomputes the charge and payout, and verifies the coordinator's signed release of the hold. Each payer's signed ceiling after Mars fits the credit earned on the previous leg. The command uses local public files and requires no room token, secret signing key, GPU, or ledger database.

The verifier also ran on Suby. Its saved result includes a SHA-256 for each of the eight input exports. The public key, signed coordinator publication and fingerprint recorded before the run are included for replay. A verifier auditing operator identity should obtain the fingerprint through a separately trusted channel. [Suby verification](suby-verification.json) · [Key publication](publication.json) · [Run configuration](run.json)

## Source and scope

Mars used Reploid revision `2d9a699a631af68620128b13a3293937197d5ce0`. Jupiter, Suby and Miles used `a315a4ce2f79eeccab728956700d1294acf8a9da` with the ring runner and output-ceiling fixes copied into their isolated checkouts. The source pins record the installed Doppler version and SHA-256 for five files on each host. Four file digests agree across all four machines. For the fifth, `settlement/charge.js`, all versions reject a measured output above the signed ceiling. Mars classified that refusal as `OPERATION_RESULT_INVALID`; the other three used `OPERATION_REQUEST_INVALID`. This branch was not taken on the accepted trades. [Per-machine source pins](source-pins.json)

The operator supplied the machine placement and code provenance. The signed receipts identify participant keys, pinned model, usage, and agreement on charges. All four accounts and hosts were under common administration. This run qualifies the private whole-model trade path on owned hardware. Independently administered traders, answer quality, adapter royalties and public or cash settlement have separate qualification requirements.

An earlier one-token trial produced two measured tokens on Jupiter, including a stop token. The one-token signed ceiling rejected that close. The four rows above are the later, accepted run with explicit sampler limits and a fresh coordinator run ID. During the accepted ring, the Windows requester needed a byte-exact copy of the base manifest because Git had converted its checkout to CRLF. The repository now preserves the original bytes for pinned model manifests and piece indexes. [Operators' runbook](../../verify-a-trade.json#run-the-four-owner-operated-computers)
