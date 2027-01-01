# Inkling Tensor Byte Range

Given a tensor's byte offset and stored length, this adapter returns the inclusive HTTP Range value for that tensor. The experiment used Inkling 2 Mini's pinned text checkpoint and rank-one LoRA weights on all five attention projections across 24 physical layers. The files here can be used for the private or explicit selection of this adapter.

On 24 held-out tensor records from four held-out layers, the base produced 4 exact answers and the fitted adapter produced 15. Eleven answers improved and none regressed. The base and adapter each answered 7 of 8 arithmetic controls correctly, with no losses. The predeclared finite-panel threshold required six net wins and zero retention losses. These results apply to byte-range calculation under the recorded prompts. [Paired results](comparison.json) · [Base answers](base.jsonl) · [Adapter answers](candidate.jsonl)

The PEFT weights are 2,218,848 bytes. Their SHA-256, executed adapter identity, base identity and training record digest are recorded in the [fit binding](fit.json). The training record contains the selected coefficients used to reproduce the [weights](adapter_model.safetensors). [Training record](training.json) · [PEFT configuration](adapter_config.json)

### A new question on two physical computers

Suby downloaded the pinned 2,218,848-byte artifact and supplied it to an empty adapter cache on Jupiter over native WebRTC. Both participants confirmed the transfer. Jupiter answered four requests in the order base, adapter, adapter, base. All four receipts bind the requested runtime identities, prompt and complete output. The adapter loaded in 5.04 and 5.29 ms and unloaded in 0.86 ms after each request. First visible text took 2.27–2.42 s across the four runs.

The new prompt asked for an inclusive HTTP range covering 21 bytes starting at offset 1200, returned as a JSON string. Both arms got the numbers right and gave the same JSON object, `{"range":"bytes=1200-1220"}`. All four responses failed the requested format. The 15/24 held-out result above describes the frozen panel. This separate live case shows the remaining format failure. [Four answers, signed receipts and swap timings](suby-jupiter-swaps.json)

To repeat the experiment, use the [two-computer mesh command](../../grounded-writer/mesh-measurement.doc.jsonl#run-across-two-computers) with `--adapter-id inkling-tensor-byte-range-723d55cd6fd306fc` and pass this directory's `adapter_model.safetensors` as the requester's `--adapter-file`. The published weights are required only on the requester before the run.
