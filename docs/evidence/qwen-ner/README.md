# Qwen NER adapter custody and private qualification case

A requester received the exact 43,346,432-byte Qwen 3.5 0.8B NER adapter from a supplier over 166 signed chunks. Both endpoints ran in one Node process. The supplier read verified upstream bytes from disk, the requester had no cached bytes, and the transfer made zero origin requests. Both used temporary test identities. The independent server-side verifier accepted the requester attestation and every signed chunk request and response. [Custody record](custody-record.json)

| Checked identity | SHA-256 |
| --- | --- |
| Base manifest for qwen-3-5-0-8b-q4k-ef16-af32-vf16 | cdda7ddc748f581e3c79b5067fc8647a20d43c7030644e0c48b1560a1ac30d7d |
| Transferred safetensors file | dfed3509fdd54c04e80e362b6b14f98d9c326a8e732f539996a137086dc4f636 |
| Adapter execution identity computed from received tensors by Doppler 0.2.10 | 179c0a38e593d1210207932a836b5dfd43b3dcea9a9852341a40b7406f0d453a |
| Saved transfer record | 81a40a7163276a9154fdf59f6539efcad9675961d0c6b9bef441817abc22b0a1 |

These checks exercised CPU parsing, the product's peer adapter file acquisition, bounded binary framing, custody signatures and independent replay. Base weights, physical networking and generation were outside the run. The signers certify this transfer only. The [unsigned private pack draft](pack-draft.json) records the publisher's immutable upstream bytes, chunk commitments, base manifest, tokenizer and conversion identity. Its promotion state is draft. It has no registry publication or operator signatures.

## Replay the transfer

From the repository root, the first command checks the saved record offline. The subsequent commands fetch pinned upstream bytes and produce a fresh signed record. Fresh keys and grant IDs change the record digest. Artifact digests and byte and chunk counts must reproduce.

~~~sh
node tests/fixtures/qwen-ner/verify.mjs
qwen_case_dir=$(mktemp -d)
curl -fL https://huggingface.co/Mike0021/qwen35-0.8b-ner-json-lora/resolve/6d4e4cf3ebe7d8df10897b9f44cbf1e647386bcb/adapter_model.safetensors -o "$qwen_case_dir/adapter.safetensors"
node tests/fixtures/qwen-ner/custody.mjs "$qwen_case_dir/adapter.safetensors" "$qwen_case_dir/transfer.json"
node tests/fixtures/qwen-ner/verify.mjs "$qwen_case_dir/transfer.json"
~~~

## Which prior receipts apply

The 16 October native lifecycle receipt names the earlier qwen-3-5-0-8b-q4k-ehaf16 base (18fe30e2…) and adapter (dc0248f4…). The 5 November browser record also names that older adapter. The separately signed Qwen3-0.6B Capsule experiment exercised a 2,308,432-byte integration adapter. Each remains evidence for its original artifact. None supplies execution parity, held-out selection or human promotion for this 43,346,432-byte NER adapter on the current base. [Native receipt](https://github.com/clocksmith/reploid/blob/e543183bed54dfdf2b6e6139dd4c31c8686f47bd/artifacts/lora-first-class-20261016/mac-native-service.json) · [Browser record](https://github.com/clocksmith/reploid/blob/d77f295967c5cf064cf16c9978fed0be7765ae7f/artifacts/lora-catalog-20261105/live-adapter.json) · [Signed Qwen3-0.6B qualification](https://github.com/clocksmith/reploid/blob/d77f295967c5cf064cf16c9978fed0be7765ae7f/docs/status/qwen-adapter-2026-09-06/README.md)

## Frozen private evaluation pilot

The [panel](qualification-panel.json) contains 24 new NER sentences and eight arithmetic retention questions. It was frozen before any model output. The publisher's training and selection rows are undisclosed. The panel has no dependency on the publisher using the OntoNotes training split. It uses the [existing NER protocol](../../../apps/poolday/config/adapter-evaluations/ner-json-people-places-dates-v1.json) for prompts, decoding, entity scoring and thresholds. The original 1,000-sentence OntoNotes panel and its file provenance are separate.

Run on a qualified device with the exact base weights. Set QWEN_NER_BASE to that model's verified directory. The commands retain both outputs and timing files locally. The scorer requires all 32 outputs in each arm, checks the reported model and adapter identities, and rejects substitutions.

~~~sh
node tests/fixtures/qwen-ner/panel.mjs prompts "$qwen_case_dir/prompts.jsonl"
for arm in base candidate; do
  node scripts/adapter-evaluation.js run \
    --spec apps/poolday/config/adapter-evaluations/ner-json-people-places-dates-v1.json \
    --prompts "$qwen_case_dir/prompts.jsonl" --adapter qwen35-0-8b-ner-json-lora --arm "$arm" \
    --model-directory "$QWEN_NER_BASE" --adapter-file "$qwen_case_dir/adapter.safetensors" \
    --out "$qwen_case_dir/$arm.jsonl" --timings "$qwen_case_dir/$arm-timing.json"
done
node tests/fixtures/qwen-ner/panel.mjs score "$qwen_case_dir/base.jsonl" "$qwen_case_dir/candidate.jsonl"
~~~

The preset criteria require candidate entity micro-F1 of at least 0.85, gain of at least 0.05, a positive paired-bootstrap lower bound, JSON validity of at least 0.99 and arithmetic regression of at most 0.02. With 24 NER and eight retention items these thresholds are coarse. No pilot outputs or qualifying score have been recorded. A catalog promotion needs verified exact-base loading and held-out improvement, independent review of the evaluation and the required publisher evidence.
