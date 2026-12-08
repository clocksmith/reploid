# Adapters

A LoRA adapter changes one exact base model. Reploid lists, routes and records
adapters by identity; Doppler loads and applies them. This page covers what the
model picker shows, how an adapter keeps its identity through an answer, how to
prepare or serve one, and the held-out evaluation an adapter needs before
Reploid calls it evaluated.

Catalog adapters are served directly by identity. The human-approved Shadow
promotion chain in [trained-adapter-promotion.md](trained-adapter-promotion.md)
is a separate path in the Zero/X agent substrate (`NeuralCompiler.stageTrainedAdapter()`);
it does not gate catalog adapters.

## What the picker shows

Each base model in [`shared/config/chat-models.json`](../shared/config/chat-models.json)
lists `availableAdapters`. An adapter is offered only under the base whose exact
artifact identity it declares (`baseModelIdentity`), and its manifest's `baseModel`
must equal that base's catalog ID. Doppler refuses a LoRA whose `baseModel` differs from
the loaded model and includes that name in the adapter's execution identity, so
reissuing a base model under a new ID requires re-preparing its adapters. Open a model family and choose a model, then use its Adapter control
to choose a compatible adapter or keep the default, No adapter. The selected adapter shows:

| Field | Source | Kind |
| --- | --- | --- |
| Purpose | `purpose.statement`, with `purpose.source` and its link | Claim by the named source |
| Version | `manifest.version` | Declared |
| Availability | Providers advertising the adapter identity now, and ready distributed routes | Observed now |
| Evaluation | A held-out receipt verified in the browser, or "No evaluation evidence" | Evidence, or its absence |

A base model with no adapters says so. Both link this page.

Qwen 3.5 0.8B NER JSON LoRA has publisher-reported
scores and runtime lifecycle observations
([artifacts/lora-first-class-20261016](https://github.com/clocksmith/reploid/blob/e543183bed54dfdf2b6e6139dd4c31c8686f47bd/artifacts/lora-first-class-20261016/README.md)).
Neither is held-out evaluation, so it shows "No evaluation evidence". The current base and adapter have a separate [signed file-transfer replay and private NER qualification panel](evidence/qwen-ner/README.md).

The [Inkling 2 Mini Grounded Writer adapter](https://huggingface.co/ian139/inkling-2-mini-grounded-writer-lora/tree/292526b40b3a532fce6ff8bf7e4eceb8eb73ed68)
targets the text model and weighs 70 MB. Its publisher trained it to write
from supplied reference material. In a [paired GPU evaluation](evidence/grounded-writer/README.md),
the base and adapter both included all 48 scored facts across 16 briefs, omitted every
marked internal detail and answered all eight arithmetic controls correctly. The
adapter missed its required gain. Its governed publication remains a draft.

**Tensor Byte Range** is an explicit Inkling 2 Mini choice for calculating an
inclusive HTTP range from a tensor offset and length. On 24 tensors from four held-out
layers the adapter answered 15 correctly and the base answered 4. Both answered
7 of 8 arithmetic controls correctly. The browser checks the frozen item digests
and scores the recorded answers before showing those counts. A contributor must
serve this exact adapter for a network request. Both narrow Inkling adapters stay opt-in under Advanced in Answer on. [Frozen task, outputs and fit](evidence/inkling-adapter-studies/tensor-byte-range/README.md)

**Strict Range String** targets the bare HTTP `Range` JSON-string contract required by an unchanged downstream consumer. On 24 held-out items the adapter answered 18 correctly and the base answered 2, with both scoring 7 of 8 arithmetic controls correctly. [Frozen task, outputs and fit](evidence/inkling-adapter-studies/strict-range-string/README.md)

## Identity through an answer

- Selection: the model and adapter choices together carry the exact base and
  adapter identities. Automatic defaults choose the base model without an adapter.
- A whole-model request names the exact adapter. A contributor can offer a catalog
  adapter it has qualified locally. It can also offer a signed public pack on
  demand when the pack matches the catalog and base manifest, its held-out
  evaluation passes, and the registry confirms the pinned promotion is current.
  Send stays disabled when no compatible contributor is available.
- For a new route, ready contributors with a free slot are ranked by whether
  the adapter is already active, cached, or needs a download. A request bound to a
  specific computer still uses that computer. One resident runs one request at
  a time. It resets conversation state between requests and can keep the
  verified adapter loaded for another answer using the same identity.
- An on-demand contributor verifies the signed publication again before use.
  It checks its cache, asks opted-in file contributors, then tries the pack's
  pinned origin when origin access is allowed. The peer transfer checks signed
  grants, approved supply budgets, byte length and SHA-256. The file limit is
  80 MiB for an adapter and 64 MiB for an ordinary file. Cached-only contribution
  offers a governed adapter only when its verified bytes are already on the device.
  The private and entitled delivery paths use their own access checks.
- Result: the provider's Doppler generation evidence reports the adapter it ran;
  the network provider and the conversation workspace reject any mismatch.
- Record: the completed attempt's `execution.adapterIdentities` names the checked
  adapter for whole-model and distributed answers. Execution details show it as
  "Recorded adapter".
- Retry: a retry reuses the failed attempt's request, including its adapter.

## Prepare an adapter for a base model

1. Train a PEFT LoRA externally against the exact source checkpoint of a catalog
   base model (its manifest's `artifactIdentity.sourceRepo` and `sourceRevision`).
   Doppler applies LoRA to `q_proj`, `k_proj`, `v_proj`, `o_proj`, `in_proj_a`,
   `in_proj_b`, `in_proj_qkv`, `in_proj_z`, `out_proj`, `gate_proj`, `up_proj` and
   `down_proj` where supported by the base architecture. Fixed-loop Inkling supports
   `q_proj`, `k_proj`, `v_proj`, `o_proj` and `o_gate_proj`. Doppler applies none
   inside mixture-of-experts expert layers.
   The in-product Changes route trains only a bounded fixture-scale adapter
   (Qwen 3.5 0.8B, one `down_proj` layer); see
   [community LoRA](https://github.com/clocksmith/reploid/blob/e543183bed54dfdf2b6e6139dd4c31c8686f47bd/artifacts/community-lora-20261017/README.md).
2. Publish `adapter_model.safetensors` at an immutable URL pinned to a commit.
3. Compute the catalog entry. The tool hashes the bytes and computes the Doppler
   execution identity with the pinned Doppler loader; it needs no GPU:

   ```bash
   node scripts/prepare-adapter-entry.js --base <catalog model id> \
     --file adapter_model.safetensors --config adapter_config.json \
     --weights-url <immutable https URL> --id <adapter-id> --name "<name>" --version 1.0.0 \
     [--base-revision <40-hex>] \
     --purpose "<what it is for>" --purpose-source owner|publisher --purpose-url <source>
   ```

   Pass `--base-revision <40-hex>` when `adapter_config.json` omits `revision`. The script
   rejects mismatched or unpinned base revisions and any projection or layer index the
   base model's runtime architecture never applies. Run against the published NER adapter bytes, it reproduces that catalog
   entry's identity, size and hash.
4. Add the entry to the base model's `availableAdapters` (a pull request for
   outside contributors). `evaluation` stays `null` until a receipt exists.

## Serve an adapter

- Browser: in Start sharing, pick the model and choose its adapter. The dialog
  reviews the download (base model and adapter) before sharing compute; the
  device prepares both, runs the readiness check, then advertises the adapter identity.
- Native participant: add `--adapter <adapter id>` to
  `--contribute --execution-mode whole-model --model <base id>`. A readiness
  probe runs the adapter before it is advertised.

## Held-out evaluation

[`apps/poolday/pool/adapter-evaluation.js`](../apps/poolday/pool/adapter-evaluation.js) defines
`reploid.adapter-evaluation-spec/v1` and `reploid.adapter-evaluation-receipt/v1`.
Each spec fixes the task, prompts, licensed data, item digests, metrics and
thresholds before either arm runs. For in-house training it also fixes the
training and selection splits beforehand. A post-release evaluation of third-party
weights records the exact artifact and discloses when the training data is unavailable. A receipt binds the spec hash, the
adapter and base identities, the identities Doppler reported executing, a trainer
and a different evaluator, and per-item counts for both the base model and the
adapter. The verifier recomputes every metric, the paired bootstrap bound and
the outcome, and rejects a receipt that misreports them.

A catalog entry declares `evaluation: { spec: { url, sha256 }, receipt: { url, sha256 } }`
with paths under `/config/adapter-evaluations/`. The browser fetches both,
checks the hashes and runs the verifier. Failing, rejected or unreadable receipts
show their status. Inkling's finite exact-answer study uses its own paired-answer
format and shares the offline scorer with the browser. It checks the original
six-net-win threshold and zero allowed arithmetic losses. Its label gives the
scores for this task and its controls. Governed publication requires a separate
signed promotion.

The first spec,
[`ner-json-people-places-dates-v1`](../apps/poolday/config/adapter-evaluations/ner-json-people-places-dates-v1.json),
uses the existing adapter's stated task for any base model:

| Item | Value |
| --- | --- |
| Data | `tner/ontonotes5` at `cf9ef57a`; OntoNotes 5.0 (LDC2013T19) terms |
| Training | `train00`–`train03`, 59,924 sentences |
| Selection | `valid`, 8,528 sentences, checkpoint choice only |
| Held-out | 1,000 of the 7,578 `test` sentences absent from training and selection (850 with entities, 150 without), seed 20261105 |
| Retention | 500 of the 1,319 GSM8K test problems (MIT), seed 20261106 |
| Pass | adapter micro F1 ≥ 0.85; gain over base ≥ 0.05 with a 95% paired bootstrap lower bound above 0; valid JSON ≥ 99%; retention regression ≤ 2 points |

Item lists hold sentence digests only. To produce a receipt:

```bash
node scripts/adapter-evaluation.js prompts --spec <spec> --data <ontonotes dir> --retention-data <gsm8k dir> --out prompts.jsonl
node scripts/adapter-evaluation.js run --spec <spec> --prompts prompts.jsonl \
  --adapter <id> --arm base --model-directory <verified weights> --adapter-file <safetensors> --out base.jsonl
# again with --arm candidate --out candidate.jsonl
node scripts/adapter-evaluation.js score --spec <spec> --data <dir> --retention-data <dir> --adapter <id> \
  --base base.jsonl --candidate candidate.jsonl --run run.json --out receipt.json
node scripts/adapter-evaluation.js verify --receipt receipt.json --spec <spec> --adapter <id>
```

`run.json` names the Doppler runtime, the identities it reported executing, the
trainer and the evaluator. External training data for Grounded Writer is undisclosed.
The `run` step uses the packaged engine and requires a GPU that holds the base model.
`freeze` recomputes the frozen item lists from the pinned files.

## 27B and 35B adapters

No adapter or receipt exists for Qwen 3.8 27B or Qwen 3.6 35B A3B, so the
catalog lists none. Requirements to produce them under the spec above:

| | Qwen 3.8 27B | Qwen 3.6 35B A3B |
| --- | --- | --- |
| Training checkpoint | `Qwen/Qwen3.8-27B` at `1d4bf0f2` | Not recorded: the catalog base is a Q4_0 GGUF without an upstream revision |
| Target modules | All twelve Doppler modules | Attention and linear-attention projections only |
| Rank-16 adapter size | 116.7 M parameters, about 233 MB at f16 | 16.3 M parameters, about 33 MB at f16 |
| Training data | 12,000 of the training sentences (15% without entities), about 1.3 M tokens per epoch | Same |
| Training compute, one epoch | About 1.4 × 10¹⁷ FLOP; 4-bit base about 14 GB, about 20 GB peak | About 1.6 × 10¹⁶ FLOP (3 B active); 4-bit base about 18 GB |
| Evaluation | 3,000 Doppler generations; Q4K weights 17.0 GB | 3,000 Doppler generations; weights 19.9 GB |

The 35B adapter additionally needs its source checkpoint recorded and a Doppler
check that PEFT module names apply to the GGUF-sourced tensors with nonzero
effect. Both bases need the OntoNotes licence confirmed before training.

## External Inkling training studies

The [Inkling study guide](../examples/inkling-adapter-training/README.md) provides training, validation and held-out splits for dependency declarations, tensor byte ranges and cache repair. It maps all five attention projections to the pinned checkpoint and describes how to compare a staged adapter with the served base.

One of the three fitted adapters cleared its held-out gate. Tensor Byte Range corrected eleven answers. The dependency-range and cache-repair bases already answered all 24 questions correctly. Each fit and both sets of answers can be replayed from the checked-in records. [Results for all three trained adapters](evidence/inkling-adapter-studies/README.md)
