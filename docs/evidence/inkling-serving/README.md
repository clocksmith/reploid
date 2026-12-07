# Inkling 2 Mini serving latency

The Apple M3 Chromium qualification establishes exact token parity for the tested continuation. Its cold load took **170.2 seconds**, first token took **58.3 seconds** on the reported request, and decode ran at **0.83 tokens/s**. The M3 CLI recorded 142.2 seconds, 73.5 seconds and 0.08 tokens/s respectively. Peak GPU memory was 19.35 GB. Treat these as device- and build-specific measurements. [Pinned Doppler onboarding record](https://github.com/clocksmith/doppler/blob/ddb915a34d73ca3273ac5bfaed4598716aa27356/docs/developer-guides/inkling-2-mini-onboarding.md#L73)

Jupiter has the full checkpoint. In a later **native** Doppler experiment, three cold loads took 55.97–56.41 seconds. Ordinary decode took 16.48 seconds per correct answer across the ten-case panel and three rounds, including time spent on incorrect answers. The lookup variant returned identical outputs but missed the registered speed criterion. Stock Jupiter Chrome exposed no WebGPU adapter in the reported test. A flagged launch passed a four-integer GPU check. Full-model Jupiter browser parity remains open. [Independent holdout](https://github.com/clocksmith/doppler/blob/7dffc424bd9f5bf8fdf866667edcee8a3845c8d2/reports/inkling-verification-20261206/README.md) · [Headed browser record](https://github.com/clocksmith/doppler/blob/e0de6955fac64976906623571ab3fd8748e5e164/reports/inkling-verification-20261206/browser/hardware.json)

## Repeat the Reploid native measurement

Use the exact catalog manifest, verified weights and packaged DopplerX. Generate the held-out prompts as described in the [Grounded Writer evidence](../grounded-writer/README.md). This baseline takes the first three briefs in their frozen order and requests the plain model each time. The first request starts as soon as the provider reports ready. The other two use the same resident model.

```sh
head -3 /tmp/grounded-prompts.jsonl > /tmp/inkling-latency-input.jsonl
node scripts/adapter-evaluation.js run --arm base --adapter grounded-writer \
  --spec shared/config/adapter-evaluations/grounded-writer-briefs-v1.json \
  --prompts /tmp/inkling-latency-input.jsonl --model-directory "$MODEL_DIRECTORY" \
  --out /tmp/inkling-answers.jsonl --timings /tmp/inkling-latency.json
```

Load time runs from contribution approval to readiness with weights already on disk. Request time starts immediately before generation. First visible text is the first non-whitespace answer delta. Wall time includes the complete answer. These measurements exclude network transfer, queueing and browser rendering. Compare candidate builds on the same host, inputs, model, sampling settings and owner budget. Retain complete answers and token counts so generating less text cannot masquerade as faster serving.

## Shipped native runtime on Jupiter

DopplerX 0.2.10 took **55.72 s** to make the resident provider ready in a fresh process. With the model resident, the three requests took **1.85, 1.91 and 1.70 s** to first visible text and **4.48, 5.70 and 4.03 s** to completion. They generated 17, 25 and 15 tokens respectively, all ending on a stop token. The answer rows matched the corresponding frozen base outputs byte for byte. Process startup, transfer, queue time and rendering are outside this timing. The three short inputs measure a baseline on this machine. [Raw timings](measurements.json) · [Answers and executed identities](answers.jsonl)

## Chromium first-answer experiment

The browser experiment compares the catalog default with one two-token warm generation at provider open. The candidate uses the packaged engine’s existing `shared.kernelWarmup.warmGeneration` option. Doppler records the warm request inside model load and resets sequence state. A separate browser process and temporary profile are used for each arm. Each opens one resident provider and answers the same three frozen briefs, in order, using the same model, greedy sampling and 96-token limit. There is no mesh transfer, UI rendering or prefix sharing between prompts.

Preflight prints the workload without starting a server or Chromium. On a reserved physical host, set `MODEL_DIRECTORY` to the verified converted checkpoint, `CHROME` to the local Chromium executable and `VENDOR` to the physical adapter vendor (`amd` or `apple`). Use the same working display, driver and launch flags for both arms. The runner binds an ephemeral loopback port, verifies input files against the catalog, and monitors system memory pressure. Every arm has a 20-minute deadline.

```sh
node scripts/inkling-browser-ttft.js --preflight
node scripts/inkling-browser-ttft.js --host "$(hostname)" --vendor "$VENDOR" \
  --chrome "$CHROME" --headed --model-directory "$MODEL_DIRECTORY" \
  --order abba --out "$NEW_OUTPUT_DIRECTORY"
```

For an initial two-load check, choose `--order ab`. Pass a known working Chromium flag as `--chrome-arg=FLAG`, once per flag. The runner checks the physical adapter and the loaded session’s vendor. It saves `report.json` after readiness and each response so a failed run retains its last observation. Local file verification warms the OS file cache before both arms. Driver-level caches can survive browser exits. The reversed pair gives an order check.

Provider readiness includes weight load and warm generation. Each request separately records the product bridge’s real prompt-tokenization check, time through its usage callback, engine prefill and first-token times, first non-whitespace text delivered to the provider caller, and complete response time. These clocks overlap. The first request also records elapsed time starting at provider open, including the readiness observer. A shorter request TTFT alongside a longer open-to-text time means the warm generation moved work earlier. Report both.

Compare corresponding prompts only after the full text, prompt and generated token counts, stopping reason and GPU agree across arms. The report also identifies whether each Chromium answer matches the preserved native reference. One two-load run can identify a candidate for replication. It does not establish a general speedup.

### Full Chromium run on Jupiter

Chromium 146 used Jupiter's physical AMD adapter with Vulkan, the 284 verified model inputs and three frozen requests. Each arm opened a fresh browser. All six answers matched the native reference, including the paired prompt lengths, generated token counts and stopping reasons. The ordinary reader had weights on local storage. The timer for provider readiness starts after file verification and browser launch. [Raw measurements and answers](jupiter-chromium-146.json)

| Measurement | Shipped configuration | Two-token warm-up |
| --- | ---: | ---: |
| Provider ready | 152.81 s | 156.36 s |
| Request 1 to first visible text / complete | 1.93 / 3.75 s | 1.64 / 3.44 s |
| Request 2 to first visible text / complete | 1.85 / 4.64 s | 1.77 / 4.48 s |
| Request 3 to first visible text / complete | 1.67 / 3.30 s | 1.65 / 3.25 s |

The shipped configuration spent 151.08 seconds loading weights. The warm-up shortened the first request by 0.28 seconds from an already-ready provider. Measured from provider open, the first visible answer arrived 3.26 seconds later. This single ordered pair supports keeping warm-up disabled for cold starts. It does not measure a change from the historical M3 Chromium run, which used different hardware and a different continuation.

The 24 GiB M3 verified the same 284 files and launched Chromium 158. macOS reported warning-level memory pressure during provider open. The harness stopped its browser before the provider became ready. There is no first-token measurement from that attempt. [M3 run record](m3-chromium-pressure-stop.json)

### Retained-cache shard prefetch

Run `--intervention shard-prefetch` separately from warm generation. On a leased host use the same Chromium command and flags, with a new output directory. Start with `--order ab`. This experiment prepares the full model in a private temporary browser profile and reopens it through Poolday's real retained-model source. Stage the profile on a volume with room for the checkpoint plus 4 GiB. Each arm uses a fresh browser process and private profile. The runner seeds each profile identically before timing, then removes it after the arm. Chromium launch can be retried once in a fresh profile, before seeding or measurement. The runner preserves any completed measurements if a later phase fails.

Inkling's 282 weight shards use BLAKE3. Its catalog manifest identity uses SHA-256. Each arm goes through the product's retained OPFS validation before provider opening. A shard request to the HTTP origin after that check fails the experiment. Staging time is outside the comparison. The report retains verification time separately and adds it to provider opening when comparing readiness.

Both arms use one whole-shard loading lane and two shard-cache entries. The candidate enables Doppler's range-loader prefetch for one shard of the next physical layer. This can overlap a whole-shard read with work on the current layer. Later reads use the cached verified bytes if that shard is still resident. It can lose if prefetch picks an unhelpful shard. The intervention permits up to 128 MiB of retained shard payload plus one in-flight shard up to 64 MiB. Read counters record actual peak concurrent whole-shard payload; this excludes other transient buffers, GPU allocations and browser memory.

Report the load-weights delta and the verification-plus-ready delta together with full reads, range reads, streamed bytes, complete answer parity and host pressure. The harness rejects a pair if prefetch adds no whole-shard reads. The earlier URL-backed run measures a different source path and cannot be used as this experiment's control.


### Retained-cache BLAKE3 verification

Use `--intervention wasm-verification` to compare Doppler’s retained verifier with the WASM verifier Poolday selects for the exact pinned Inkling model on supported browsers. Each arm verifies the same cached Inkling checkpoint in a newly seeded temporary Chromium profile. The trial checks the pinned input files on disk before launch. It rejects weight requests to the origin once staging has finished.

The candidate checks the manifest and tokenizer against their catalog SHA-256 digests and checks all 282 shard BLAKE3 digests. Up to two workers each hash one shard in 1 MiB chunks. After verification the engine reads the same file snapshots that supplied those digests. The report records verified bytes, worker concurrency, verification time, provider opening and answers. A missing worker or incompatible browser falls back to Doppler in the product. The benchmark requires positive evidence that the WASM worker ran. Corrupt bytes fail verification.

On a leased inference host, use the preceding Chromium command with `--intervention wasm-verification --order ab`. For a machine where only cache verification can be measured, use the following command. It opens Chromium without creating a model session or requesting a GPU adapter.

```sh
node scripts/inkling-browser-ttft.js --verification-only --intervention wasm-verification \
  --host "$(hostname)" --chrome "$CHROME" --model-directory "$MODEL_DIRECTORY" \
  --order ab --out "$NEW_OUTPUT_DIRECTORY"
```

After each timed verification the verification-only run checks SHA-256 over the returned manifest and tokenizer, reads the last byte of every shard through the source, and compares those bytes and cache status across arms. Its report covers retained verification only. Use the full inference comparison to measure when a user can receive an answer.


The runner records actual free space on the profile volume, Chromium’s natural origin quota from the DevTools Protocol, and the site-visible storage estimate before staging. A privacy-capped estimate can be smaller than the true available origin quota. The natural CDP reading is eligible when checkpoint size and disk headroom both pass. A verification-only experiment can explicitly request `--opfs-quota-gib 24` through `26` if neither natural reading suffices. That setting affects the temporary origin alone. Both arms must use the same quota rule.

To measure an already-retained checkpoint when the ordinary downloader refuses first installation on the site-visible quota, use `--verification-only --seed-mode verified-files`. This stages the 284 previously verified local files into the normal Doppler OPFS model directory using its public store in each fresh private profile. It writes one input at a time, checks the stored length and writes the manifest last. Any actual quota or write failure stops the run. The ordinary product loader or the candidate must then independently verify the stored checkpoint. The report records the seed mode, file count and bytes. A completed controlled seed measures the retained-cache path only. Record the ordinary first-install refusal separately.

### Reopening a retained Inkling model on Jupiter

Two fresh Chromium profiles each acquired the same weights on local disk. The first used the pinned Doppler verifier. The second used two workers running BLAKE3 in WebAssembly over immutable file snapshots and served subsequent reads from those snapshots. Both checked all 282 shards, comprising 18,884,907,168 bytes. All three complete answers, token counts and stop reasons agreed across arms, and the answer text matched the native reference. [Full run with answers, allocation bounds and clocks](jupiter-verified-cache.json)

| Elapsed operation | Doppler verifier | Worker verifier |
| --- | ---: | ---: |
| Verify retained cache | 54.95 s | 16.85 s |
| Verify cache and open model | 70.18 s | 31.12 s |
| Verify cache, open model and see first answer text | 71.97 s | 32.88 s |
| First request after provider readiness | 1.79 s | 1.76 s |

This ordered pair measured a 39.09 s reduction to the first visible answer when reopening retained weights. Initial acquisition was outside the timer. A larger workload would be needed to estimate variation, and the run does not establish a decode-throughput improvement. The historical M3 measurement used a different workload and provides no matched M3 time to first token for this change.

On the 24 GiB M3, Chromium reported 10 GiB to the site. The ordinary downloader declined the 17.59 GiB install, although Chromium reported a larger natural origin quota through DevTools. A separate fresh profile successfully staged all 284 verified files. macOS then reported memory pressure before a timed verification completed. In a separate native test, Suby requested an answer from Mars. The pressure guard stopped the Mars provider 14.94 s into the attempt, before it delivered an answer. A second physical Inkling provider remains unqualified. [Install, retained-cache and native run records](m3-install-and-native-attempts.json)

### Matched Chromium vs Node profiling and retained-reopen speedup on Jupiter

Matched same-host measurements compared Node (`dopplerx` 0.2.10 native WebGPU) against fresh persistent Chromium 146 profiles on Jupiter using the pinned `inkling-2-mini-text-bf16-af32` checkpoint, identical greedy decoding, and a 64-token output budget across the three frozen `grounded-writer` reference briefs (`17`, `25`, and `15` generated tokens) plus two full-budget `64`-token completion prompts (`max-tokens`). All four arms produced byte-exact identical outputs and completion metadata across every prompt, and matched the frozen native reference on the three briefs. [Matched Chromium vs Node profile](jupiter-chromium-vs-node.json)

| Runtime and retained-reopen mode | OPFS staging | Cache verification | Model open (`loadWeights`) | Total reopen | Ready TTFT range | 64-token completion (`tok/s`) | Peak process RSS / GTT delta |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Node (`dopplerx` native WebGPU) | 0.00 s | 46.17 s | 55.25 s (54.59 s) | 101.42 s | 1.25–1.97 s | 11.49–11.65 s (6.22–6.25 tok/s) | 843 MiB / 27.95 GB |
| Chromium 146 (`2` BLAKE3 workers, sequential) | 68.55 s | 16.09 s | 15.61 s (15.00 s) | 31.70 s | 0.91–2.15 s | 8.18–8.66 s (8.60–8.80 tok/s) | 1,353 MiB / 27.99 GB |
| Chromium 146 (`12` BLAKE3 workers, sequential) | 70.43 s | 6.76 s | 14.75 s (14.30 s) | 21.51 s | 0.91–1.88 s | 8.18–8.60 s (8.71–8.81 tok/s) | 1,753 MiB / 27.99 GB |
| Chromium 146 (`12` BLAKE3 workers, pipelined) | 70.61 s | 0.67 s (7.27 s overlapped) | 19.48 s (18.89 s) | 20.15 s | 0.96–1.82 s | 8.24–8.60 s (8.67–8.79 tok/s) | 1,795 MiB / 27.99 GB |

Scaling the WASM BLAKE3 verifier from 2 to 12 workers and pipelining per-shard verification with model opening reduced Chromium retained-cache reopen from `31.70 s` to `20.15 s` (`-11.55 s`, `36.4%` faster) and open-to-first-visible-answer from `33.85 s` to `21.94 s`, while preserving strict fail-closed verification of every shard before any weight byte is read and before the provider resolves ready. Against the serving targets, Chromium with 12-worker pipelined verification meets ready TTFT (`1.82 s` max, `< 2.0 s` target) and 64-token answer completion (`8.60 s` max, `< 15.0 s` target, `26%` faster than Node), but does not meet `< 10.0 s` reopen (`20.15 s`). Profiling shows the remaining bottleneck is Doppler 0.2.10 `loadWeights`, which alone takes `14.30–15.00 s` sequentially (`18.89 s` when overlapped with OPFS BLAKE3 reads) to stream `18.88 GB` across 282 shards and allocate WebGPU buffers.
