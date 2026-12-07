# Inkling Tensor Byte Range

Given a tensor's byte offset and stored length, this adapter returns the inclusive HTTP Range value for that tensor. The experiment used Inkling 2 Mini's pinned text checkpoint and rank-one LoRA weights on all five attention projections across 24 physical layers. The files here can be used for the private or explicit selection of this adapter.

On 24 held-out tensor records from four held-out layers, the base produced 4 exact answers and the fitted adapter produced 15. Eleven answers improved and none regressed. The base and adapter each answered 7 of 8 arithmetic controls correctly, with no losses. The predeclared finite-panel threshold required six net wins and zero retention losses. These results apply to byte-range calculation under the recorded prompts. [Paired results](comparison.json) · [Base answers](base.jsonl) · [Adapter answers](candidate.jsonl)

The PEFT weights are 2,218,848 bytes. Their SHA-256, executed adapter identity, base identity and training record digest are recorded in the [fit binding](fit.json). The training record contains the selected coefficients used to reproduce the [weights](adapter_model.safetensors). [Training record](training.json) · [PEFT configuration](adapter_config.json)
