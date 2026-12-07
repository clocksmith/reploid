# Owned-LAN Partial-Shard Split vs Single-Machine Baselines (16.99 GB Qwen 3.8 27B)

Recorded 2026-12-07 across owned Tailscale LAN hosts (`jupiter`, `suby`, and weightless `mars`), proving that each split participant loads strictly its assigned subset of a `16,994,352,128`-byte (`64`-layer, `254`-shard) Qwen 3.8 27B model rather than the full model, delivers a complete answer to a weightless `mars` client holding `0` local weight bytes, and compares head-to-head against matched single-machine whole-model runs.

## Model, Prompt, and Topology

- **Scope**: Owned Tailscale LAN 2-stage resident partition benchmark over local files (`jupiter` Stage 0) + LAN HTTP partial-shard transfer (`jupiter` -> `suby` Stage 1), coordinated by a weightless `mars` client. Not open public-ledger discovery.
- **Model**: `qwen-3-8-27b-text-q4k-ef16-af32` (`sha256:74ea5e226e688388f8e4575d8c795c6132a5f2006046763305c6932321141972`, `64` layers, `254` shards, `16,994,352,128` bytes). *(Older un-upgraded local checkouts lacking `dopplerx 0.2.11` schema fields or with corrupted `shard_00030.bin` were rejected fail-closed by Doppler; this benchmark used the unmodified verified supply.)*
- **Prompt (`25` tokens)**: `"What is the capital of France? Answer in one short sentence."` (`maxTokens: 16`, `maxSeqLen: 512`, greedy `temperature: 0`, `topK: 1`).
- **Requester (`mars`, macOS arm64)**: `0` `.bin` weight bytes held; read only `manifest.json` and `tokenizer.json`.

## Partial-Shard Proof (Zero Full-Model Loading)

| Participant | Layers | Shards Transfer / Read | Resident Weight Bytes | Fraction of 16.99 GB Model | Open / Load Time |
| --- | --- | --- | --- | --- | --- |
| `jupiter` (Stage 0) | `0..47` (`48` layers + `embed_tokens`) | `192 / 254` shards (`12,845,575,936 B`) local | `12,850,600,960 B` (`11.97 GiB`) | `75.6%` (`< 100%`) | `10,312.98 ms` |
| `suby` (Stage 1) | `48..63` (`16` layers + `lm_head`) | `63 / 254` shards (`4,149,431,552 B`) over LAN HTTP (`8,325,990,910 B` total wire incl. verify reads; `191` non-assigned shards received only `1 B` Range probes) | `4,151,145,472 B` (`3.87 GiB`) | `24.4%` (`< 100%`) | `318,834.56 ms` |
| `mars` (Requester) | none | `0` shards (`manifest.json` + `tokenizer.json` only) | `0 B` | `0.0%` | -- |

## Head-to-Head vs Matched Single-Machine Baselines

Same model identity, same `25`-token prompt, same greedy decoding (`8` output tokens generated):

| Execution Mode | Answer | Load Time | TTFT | Decode Throughput | Generation Wall Time | End-to-End (Load + Gen) |
| --- | --- | --- | --- | --- | --- | --- |
| **2-Stage Owned-LAN Split (`jupiter` + `suby` -> `mars`)** | `The capital of France is Paris.` | `318,834.56 ms` (Stage 1 LAN HTTP bottleneck) | `8,275.96 ms` | `0.70 tok/s` | `18,248.34 ms` | `337,082.90 ms` |
| **Single-Machine `suby` (`31 GiB` RAM, `16 GiB` cap, whole-model over LAN HTTP)** | Did not complete (`timeout` at `180 s` while attempting full `16.99 GB` transfer/load) | -- | -- | -- | -- | -- |
| **Single-Machine `jupiter` (`122 GiB` RAM / `65.9 GiB` GTT, `24 GiB` cap, local whole-model)** | `The capital of France is Paris.` | `13,978.98 ms` | `950.53 ms` | `5.97 tok/s` | `2,123.24 ms` | `16,102.22 ms` |

Full sanitized shard audits, per-step token timings, HTTP transfer logs, and memory snapshots are stored in [evidence.json](./evidence.json).
