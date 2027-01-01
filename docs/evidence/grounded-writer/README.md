# Grounded Writer on public notices

**The adapter loaded on the exact Inkling 2 Mini base and missed the improvement gate.**
Both arms reached the ceiling on this small panel. The results support leaving the governed pack in draft. They leave performance on more demanding writing tasks open.

| Frozen measure | Base | Grounded Writer | Required for admission |
| --- | ---: | ---: | --- |
| Approved fact markers included | 48/48 | 48/48 | Fact F1 at least 0.80 |
| Internal marker groups mentioned | 0/32 | 0/32 | Counted as false positives |
| Fact F1 | 1.00 | 1.00 | Gain at least 0.05 and paired 95% lower bound above zero |
| Accepted text format | 16/16 | 16/16 | At least 90% |
| Final arithmetic answer correct | 8/8 | 8/8 | No regression |

The measured gain and its paired bootstrap lower bound were both zero. The scorer checks listed fact aliases, marked internal details and a basic text-format rule. Other invented facts, misleading phrasing and prose quality require a different evaluation. The source briefs and arithmetic controls were written after the adapter release. The publisher’s training records are unavailable.

## Reproduce the result

Commit `6f970f85e` fixes the input files. Commit `0222f02b6` fixes the prompts, scoring rules and thresholds before either model ran. The two runs used the shipped DopplerX 0.2.10 package on Jupiter’s AMD Radeon 8060S, with greedy generation capped at 96 output tokens. The base and candidate each started in a fresh process. Every output row records the engine version and the observed model and adapter identities. The source weights passed the catalog integrity check across 282 files. Both processes completed with the public provider ready.

From the repository root, regenerate the prompts and score the preserved outputs:

```sh
d=docs/evidence/grounded-writer
s=shared/config/adapter-evaluations/grounded-writer-briefs-v1.json
r=shared/config/adapter-evaluations/grounded-writer-receipt-v1.json
node scripts/adapter-evaluation.js prompts --spec "$s" --data "$d" --retention-data "$d" --out /tmp/grounded-prompts.jsonl
node scripts/adapter-evaluation.js score --spec "$s" --data "$d" --retention-data "$d" --adapter grounded-writer \
  --base "$d/base.jsonl" --candidate "$d/candidate.jsonl" --run "$d/run.json" --out /tmp/grounded-receipt.json
cmp /tmp/grounded-receipt.json "$r"
node scripts/adapter-evaluation.js verify --spec "$s" --adapter grounded-writer --receipt "$r"
```

The last command reports `verdict: failed` and exits 1 because the valid receipt records a missed threshold. The generated prompts have SHA-256 `41c008b67018a365bc1c8c8965921af37e5d1264ec375edbfeeffaafbba88c11`. To repeat inference, run each arm using the native runner in [the adapter guide](../../adapters.json).

[The publication draft](pack-draft.json) records the pinned origin, observed byte and chunk digests, adapter manifest, tokenizer and converted weight identity. It is outside the served catalog. Sealing a promoted publication requires qualifying evidence and the [promotion approvals](../../trained-adapter-promotion.json).

## Private mesh run on Jupiter

A requester and a provider on the same Jupiter GPU host used native WebRTC to transfer all 70,030,136 adapter bytes. Preparation took 58.46 seconds, including 56.19 seconds to open the base. The same resident answered four requests. Each answer used 20 output tokens and preserved the changed rehearsal date and free admission.

| Turn | Requested model | First visible text | Complete answer | Adapter load |
| --- | --- | ---: | ---: | ---: |
| 1 | Inkling base | 1.60 s | 4.78 s | none |
| 2 | Grounded Writer | 1.62 s | 6.27 s | 81 ms |
| 3 | Grounded Writer again | 1.86 s | 6.46 s | 346 ms |
| 4 | Inkling base | 1.32 s | 4.43 s | none |

The provider unloaded Grounded Writer after each adapted answer and loaded it again on the repeat. The final base answer reproduced the first one byte for byte. This four-turn sequence establishes switching and restoration on one host. The four signed answer receipts bind the model identities and output digests. The timing observations come from the runner. [Original run record](jupiter-private-swaps.json) · [Repeat the measurement](mesh-measurement.doc.jsonl)


## Suby requests from Jupiter

Suby supplied all 70,030,136 adapter bytes directly to Jupiter over native WebRTC in a private room. Jupiter verified the catalog digest and used the same resident base for the four answers. Total preparation took 91.85 seconds, including 56.96 seconds to open Inkling. The complete answers took 4.80, 6.50, 6.63 and 4.48 seconds in base, adapter, repeated-adapter and restored-base order. The two adapter turns loaded in 87.44 and 389.53 ms and unloaded in 0.93 and 1.78 ms. Each answer emitted 20 tokens. The repeated selections reproduced their respective answers byte for byte.

This run establishes physical peer delivery and exact adapter execution on that route. An independent cost estimate would require more than two adapter turns. The held-out improvement gate still failed, so Grounded Writer remains experimental. [Two-host run record](suby-jupiter-private-swaps.json)

A second physical run at `44753fa83` verified the supplier's signed confirmation of all 70,030,136 bytes, including its binding to the full receipt digest. The first run had delivered the bytes but its full confirmation exceeded the transport's 262,144-byte control-frame limit. On replay, the compact confirmation, the participant's custody certificate and all four countersigned answers verified offline. The two adapter requests loaded in 84 and 380 ms. [Supplier confirmation and signed answers](suby-jupiter-supplier-confirmation.json)
