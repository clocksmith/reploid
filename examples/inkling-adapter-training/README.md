# Training and comparing three Inkling adapters

Each study asks whether training changes one concrete behavior of the served Inkling 2 Mini model. Generate three independent training sets from Reploid commit `a315a4ce2f79eeccab728956700d1294acf8a9da`. A checkout must have the Git objects for this commit and the repository's installed packages.

```sh
mkdir study
for task in dependency-range tensor-byte-range cache-repair; do
  node scripts/inkling-adapter-study.js prepare "$task" --out "study/$task"
done
```

| Task | Input and required answer | Training / validation / held out | Split unit |
| --- | --- | --- | --- |
| dependency-range | Read a real package manifest record and return the exact requested dependency range, including its prefix | 91 / 16 / 24 | Installed package name |
| tensor-byte-range | Turn a real tensor's shard offset and stored length into an inclusive HTTP Range header | 96 / 16 / 24 | Physical Inkling layer |
| cache-repair | Compare a simulated cache observation with a shipped file's real byte length and digest, then classify the discrepancy | 96 / 16 / 24 | Expected file digest |

The answers follow from the inputs. The cache study simulates missing or corrupted files. It measures classification on controlled examples. These data are publicly reproducible and cannot establish absence from pretraining. Each trainer gets only its task's train and validation files. Protect the evaluator's 24 task prompts and eight arithmetic controls from training and checkpoint selection. The arithmetic controls were previously used for Grounded Writer.

## External training handoff

Use the source checkpoint `thinkingmachines/Inkling-2-Mini@c9d028302cd0f035fdf8e7e91f089a4ce94d2195`. Its released Doppler manifest is `sha256:ddc09c8c476cdecd9959c531842907f43f02a7c7db65f2e2fe6f3b522bcead17`. The owned projected trainer below uses the shipped Doppler forward pass on the converted weights. Full gradient training requires a differentiable backend that implements this checkpoint’s fixed-loop schedule, attention, mixed-precision experts and tokenizer. The in-tree native gradient trainer supports Qwen. The dataset exporter runs on a CPU.

| Source attention weight | Exported projection | Served matrix |
| --- | --- | --- |
| attn.wq_du | q_proj | self_attn.q_proj.linear.weight |
| attn.wk_dv | k_proj | self_attn.k_proj.linear.weight |
| attn.wv_dv | v_proj | self_attn.v_proj.linear.weight |
| attn.wo_ud | o_proj | self_attn.o_proj.linear.weight |
| attn.gate_attn | o_gate_proj | self_attn.o_proj.gate_proj.weight |

### Owned projected training

The trainer opens the exact pinned Inkling model once through the native Doppler session. It measures teacher-forced target log probabilities on that session while a specific adapter is active. The product mesh’s scoring operation explicitly clears active adapters, so it cannot supply this training objective.

Each of the five projections in every physical layer receives a rank-one update. A seeded input vector stays fixed. The output vector has a fixed seeded direction and a fitted scale shared across layers of the same parity for that projection. This yields ten independent scalar parameters in the adapter. At each step a positive and a negative perturbation compete with the current weights on a minibatch. The lower training loss must beat the current loss by more than the observed numerical noise. The full 16-case validation set selects the best accepted checkpoint. The objective gives each example equal weight by averaging its per-target-token negative log likelihood.

A twelve-pass startup gate checks two training cases on the bare model, zero-delta adapter, positive and negative adapter perturbations, repeat positive perturbation, and restored bare model. Repeat and zero-delta discrepancies must be within 0.001 nats per token. The signed mean perturbation effect must exceed 0.0001 nats and five times the largest measured discrepancy. Failure stops fitting.

On each leased native GPU host, first prepare the study as above. Pass the output parent through the shell as a directory that already exists. Each run creates a fresh child output directory.

```sh
node scripts/train-inkling-projected-lora.js --preflight --task "$TASK" --data "study/$TASK"
node scripts/train-inkling-projected-lora.js --host "$(hostname)" --task "$TASK" \
  --data "study/$TASK" --model-directory "$MODEL_DIRECTORY" \
  --iterations 6 --batch-size 4 --minutes 35 --out "$OUTPUT_PARENT/$TASK"
```

Choose `--sensitivity-only` to run the startup gate and exit. With the six-step configuration, fitting uses at most 196 scored cases and stops after three consecutive steps without improvement. The program limits adapter size, coefficient magnitude, scoring calls, wall time and memory pressure. Controls use the unrounded objective, active adapter digest and tensor-byte hash. The training process reads only the pinned training and validation JSONL files. A score-only run never creates fitted weights.

The program saves recoverable validation-selected checkpoints and `training.json`. A successful fit also exports `adapter_model.safetensors` and `adapter_config.json`. An exported checkpoint can have a weaker validation score than the base. Inspect its recorded validation gain, then evaluate both arms on held-out data. A sensitivity pass alone says nothing about performance on the task.

### Evaluate an owned export before publication

To restore a previously measured candidate from a clean checkout, use its archived training record and execution binding. Set `TASK` to `cache-repair`, `dependency-range` or `tensor-byte-range`, and choose an existing parent for the new output directory. This CPU-only command uses the pinned base manifest and packaged Doppler loader. It verifies the selected safetensors SHA-256, PEFT configuration and the tensor identity recorded during validation before installing any files. The command prints the verified binding. Keep the recovered candidate private while evaluating it.

```sh
FIT="$OUTPUT_PARENT/$TASK"
node scripts/inkling-adapter-study.js restore-fit "$TASK" \
  --fit-directory "docs/evidence/inkling-adapter-studies/$TASK" --out "$FIT"
```

Use the recovered directory or the finished trainer output directory for `FIT`. Verify the selected checkpoint offline, then run the two arms on an approved host. The checker reads `training.json`, `adapter_config.json` and `adapter_model.safetensors`, reconstructs the selected coefficients and checks the recorded validation identity against Doppler’s identity for the tensor bytes. Each output row carries the study, training record, package and artifact digests. The existing private directory is sufficient for all three steps.

```sh
node scripts/inkling-adapter-study.js verify-fit "$TASK" --fit-directory "$FIT" --out "$RESULTS/fit.json"
for arm in base candidate; do
  node scripts/inkling-adapter-study.js run "$TASK" --arm "$arm" \
    --fit-directory "$FIT" --model-directory "$MODEL_DIRECTORY" --bounded-prefill --out "$RESULTS/$arm.jsonl"
done
node scripts/inkling-adapter-study.js score "$TASK" --fit-directory "$FIT" --bounded-prefill \
  --base "$RESULTS/base.jsonl" --candidate "$RESULTS/candidate.jsonl" --out "$RESULTS/comparison.json"
```

With `--bounded-prefill`, each arm opens a 512-token context and processes the complete prompt in chunks of up to 32 tokens. The runtime settles each chunk before starting the next. Before generation, the runner verifies that all 32 prompts fit alongside the full 64-token answer budget. The comparison records the number of answers that reached that budget in each arm. Each output row preserves the stop reason and measured input and output token counts. Use the same option for both arms and scoring. For longer prompts, add the same `--context-tokens 2048` to all three commands. This raises only the resident and request context lengths. The 32-token chunks, 64-token answer allowance and 24 GiB GPU buffer ceiling still apply.

The catalog, publication and promotion decisions stay with their respective admission checks. A study score can be reproduced from both arm outputs and the archived trainer export.

### Full gradient training with an external backend

1. Record backend and tokenizer revisions, checkpoint weight digests, seed, training configuration and the study contract. Before optimization, compare the external model and the served base on the same tokenized validation prefix. Record the precision and tolerance used for parity.
2. Freeze the base. Fit one plain PEFT LoRA per task on the five attention projections in all 24 physical layers. Reuse the same trained weights wherever the execution schedule repeats a layer. Mask prompt tokens and train only the assistant completion after applying the checkpoint's chat template. Use the validation set for selection. Record which weights received gradients and which checkpoint was selected.
3. Export standard PEFT A and B matrices and an adapter config containing base repository, exact revision, one rank and one alpha. Preserve the trained delta and orientation when mapping source parameter names to the served names. Prepare a local entry with the existing script and the actual immutable artifact URL. The script loads the provided bytes locally.

```sh
node scripts/prepare-adapter-entry.js --base inkling-2-mini-text-bf16-af32 \
  --file "$WEIGHTS" --config "$PEFT_CONFIG" --weights-url "$PINNED_WEIGHTS_URL" \
  --layout peft --id "inkling-$TASK" --name "Inkling $TASK" --version 0.1.0 \
  --out "study/$TASK/entry.json"
```

## Paired held-out evaluation

Run the following on the approved GPU host using the packaged Doppler and the verified matching local model directory. Both arms see the same frozen prompts with greedy generation and a 64-token cap. Keep the resulting arm outputs and training record with the study. The local entry can be evaluated before adding it to the chat catalog.

```sh
for arm in base candidate; do
  node scripts/inkling-adapter-study.js run "$TASK" --arm "$arm" \
    --entry "study/$TASK/entry.json" --model-directory "$MODEL_DIRECTORY" \
    --adapter-file "$WEIGHTS" --out "study/$TASK/$arm.jsonl"
done
node scripts/inkling-adapter-study.js score "$TASK" \
  --entry "study/$TASK/entry.json" --base "study/$TASK/base.jsonl" \
  --candidate "study/$TASK/candidate.jsonl" --out "study/$TASK/comparison.json"
```

The runner checks the adapter bytes, layout and both trained matrix shapes for all 120 target projections before generation. The scorer requires every expected item and the exact base, adapter and packaged runtime identity on both arms. Task accuracy requires a JSON string equal to the derived answer. Arithmetic retention requires the requested numerical answer alone.

The prespecified gate for each 24-item panel is at least six net additional correct answers and zero losses on the eight retention controls. Per-group counts show when several answers came from the same source. This threshold describes the finite panel. The small dependent groups do not support a population significance claim. A passing study still needs provenance, independent review and the publication checks in the adapter promotion guide. Preserve ties and failures with the passing results.
