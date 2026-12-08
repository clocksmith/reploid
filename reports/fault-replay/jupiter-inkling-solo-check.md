# Fault-Replay Qualification Receipt (jupiter / AMD Radeon 8060S (Strix Halo))

- **Schema:** `reploid.fault-replay-eval/v1`
- **Mode:** `openai` | **Serving Mode:** `independent`
- **Reploid Commit:** `7610a9b1e49e51b92cb42f03a8578fade03e5533`
- **Budget:** `maxTokens=256`, `timeoutMs=30000`
- **Receipt SHA-256:** `45ba8d50e5dca91ba758329200b901e9c7d6a8ab8dee60f1eae5e3a9532f197f`

| Rank | Arm | Model | Verified Completions | Duplicate Side Effects | Budget Breaches | Median Latency (ms) |
|---:|---|---|---:|---:|---:|---:|
| 1 | inkling | `inkling-2-mini-text-bf16-af32` | 0/5 | 0 | 0 | 55 |
