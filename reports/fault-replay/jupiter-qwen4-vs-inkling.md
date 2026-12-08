# Fault-Replay Qualification Receipt (jupiter / AMD Radeon 8060S (Strix Halo))

- **Schema:** `reploid.fault-replay-eval/v1`
- **Mode:** `openai` | **Serving Mode:** `independent`
- **Reploid Commit:** `7610a9b1e49e51b92cb42f03a8578fade03e5533`
- **Budget:** `maxTokens=256`, `timeoutMs=30000`
- **Receipt SHA-256:** `4877e5dd03bbbda7d3f8b4e714ff18eeda7a2d63ba558f396b54c3794546c877`

| Rank | Arm | Model | Verified Completions | Duplicate Side Effects | Budget Breaches | Median Latency (ms) |
|---:|---|---|---:|---:|---:|---:|
| 1 | qwen4 | `qwen-4-35b-a3b-text-q4k-ehf16-af32` | 5/5 | 0 | 0 | 14911 |
| 2 | inkling | `inkling-2-mini-text-bf16-af32` | 0/5 | 0 | 0 | 2 |
