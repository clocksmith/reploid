# Fault-Replay Qualification Receipt (orin / NVIDIA Jetson AGX Orin (nvgpu))

- **Schema:** `reploid.fault-replay-eval/v1`
- **Mode:** `openai` | **Serving Mode:** `independent`
- **Reploid Commit:** `7610a9b1e49e51b92cb42f03a8578fade03e5533`
- **Budget:** `maxTokens=256`, `timeoutMs=90000`
- **Receipt SHA-256:** `b7fd22f0e222400c392256d271fb5a788849470a708e7268d1cd8507f49bb366`

| Rank | Arm | Model | Verified Completions | Duplicate Side Effects | Budget Breaches | Median Latency (ms) |
|---:|---|---|---:|---:|---:|---:|
| 1 | qwen4 | `qwen-4-35b-a3b-text-q4k-ehf16-af32` | 5/5 | 0 | 0 | 62130 |
