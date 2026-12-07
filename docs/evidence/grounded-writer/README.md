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
s=apps/poolday/config/adapter-evaluations/grounded-writer-briefs-v1.json
r=apps/poolday/config/adapter-evaluations/grounded-writer-receipt-v1.json
node scripts/adapter-evaluation.js prompts --spec "$s" --data "$d" --retention-data "$d" --out /tmp/grounded-prompts.jsonl
node scripts/adapter-evaluation.js score --spec "$s" --data "$d" --retention-data "$d" --adapter grounded-writer \
  --base "$d/base.jsonl" --candidate "$d/candidate.jsonl" --run "$d/run.json" --out /tmp/grounded-receipt.json
cmp /tmp/grounded-receipt.json "$r"
node scripts/adapter-evaluation.js verify --spec "$s" --adapter grounded-writer --receipt "$r"
```

The last command reports `verdict: failed` and exits 1 because the valid receipt records a missed threshold. The generated prompts have SHA-256 `41c008b67018a365bc1c8c8965921af37e5d1264ec375edbfeeffaafbba88c11`. To repeat inference, run each arm using the native runner in [the adapter guide](../../adapters.md).

[The publication draft](pack-draft.json) records the pinned origin, observed byte and chunk digests, adapter manifest, tokenizer and converted weight identity. It is outside the served catalog. Sealing a promoted publication requires qualifying evidence and the [promotion approvals](../../trained-adapter-promotion.md).
