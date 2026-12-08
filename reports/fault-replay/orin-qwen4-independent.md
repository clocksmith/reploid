# Fault-Replay Qualification Receipt (orin / NVIDIA Jetson AGX Orin (nvgpu))

- **Schema:** `reploid.fault-replay-eval/v1`
- **Mode:** `openai` | **Serving Mode:** `independent`
- **Reploid Commit:** `7610a9b1e49e51b92cb42f03a8578fade03e5533`
- **Budget:** `maxTokens=256`, `timeoutMs=30000`
- **Receipt SHA-256:** `003bd5d85800d1a6af983012f949b58a93aaf7d62d91817c33d69c11f32c6ec5`

| Rank | Arm | Model | Verified Completions | Duplicate Side Effects | Budget Breaches | Median Latency (ms) |
|---:|---|---|---:|---:|---:|---:|
| 1 | qwen4 | `qwen-4-35b-a3b-text-q4k-ehf16-af32` | 0/5 | 0 | 5 | 30012 |
