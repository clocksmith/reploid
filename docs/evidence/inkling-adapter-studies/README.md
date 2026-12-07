# Fitted Inkling attention adapters

Four independent rank-one LoRAs were fitted on Jupiter using the released Inkling 2 Mini text checkpoint and Doppler 0.2.10. Each covered all five supported attention projections across 24 physical layers. The external trainer fitted ten coefficients per adapter using the GPU’s target-token log probabilities. Each trainer read only its task’s frozen training and validation splits. [Training harness and frozen splits](../../../examples/inkling-adapter-training/README.md)

| Held-out task | Base correct | Adapter correct | Wins / losses | Arithmetic correct (base / adapter) | Gate |
| --- | ---: | ---: | ---: | --- | --- |
| [Inclusive tensor byte ranges](tensor-byte-range/comparison.json) | 4/24 | 15/24 | 11 / 0 | 7/8 / 7/8 | Passed |
| [Strict byte-range string (downstream consumer)](strict-range-string/comparison.json) | 2/24 | 18/24 | 16 / 0 | 7/8 / 7/8 | Passed |
| [Cache repair](cache-repair/comparison.json) | 24/24 | 24/24 | 0 / 0 | 7/8 / 7/8 | Missed |
| [Package dependency ranges](dependency-range/comparison.json) | 24/24 | 24/24 | 0 / 0 | 7/8 / 7/8 | Missed |

Each gate required six net new correct answers on 24 held-out questions and zero losses on eight arithmetic controls. The controls were shared across studies. The comparisons used identical decoding parameters within each pair. Both dependency-range arms used a 2,048-token context to fit the longest prompt and allow the full 64-token answer budget. All other studies used 512. These counts describe the recorded questions. [Qualified tensor adapter and downloadable weights](tensor-byte-range/README.md) · [Strict downstream consumer study](strict-range-string/README.md)

Each task directory preserves both sets of raw answers, the comparison, the trainer’s selection record, PEFT config and runtime identity. The selected weight files were independently reconstructed on Mars (CPU-only) from those records and matched Jupiter’s trained bytes exactly, and the saved comparisons were recomputed on Mars. Follow the guide’s `restore-fit` and `score` commands for a CPU-only replay. [Restore the trained bytes and rescore answers](../../../examples/inkling-adapter-training/README.md#evaluate-an-owned-export-before-publication)
