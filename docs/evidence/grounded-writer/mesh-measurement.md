# Measure Grounded Writer swaps in a private room

Run these commands from the Reploid root on one approved GPU host. The requester also supplies the adapter. A separate provider process hosts one Inkling 2 Mini resident. The processes use native WebRTC, ephemeral participant identities, and a fresh room token. Signaling listens on loopback. Both processes run on the same computer, so this experiment measures local WebRTC and GPU execution. A cross-machine network timing requires a separate run.

The provider needs its complete catalog-pinned Inkling directory, including the tokenizer, manifest and 282 weight shards. Keep the Grounded Writer safetensors file outside that directory. The run uses the installed DopplerX 0.2.10 package, native `webgpu`, `@roamhq/wrtc`, and `ws`. It needs sufficient GPU memory for the Inkling BF16 model and one adapter. Use an existing directory for reports and an unused output filename.

```sh
node tests/fixtures/inkling-mesh-swaps.mjs \
  --model-directory "$INKLING_BASE" --adapter-file "$GROUNDED_WEIGHTS" --report "$SWAP_REPORT"
node tests/fixtures/inkling-mesh-swaps.mjs \
  --model-directory "$INKLING_BASE" --adapter-file "$GROUNDED_WEIGHTS" --report "$SWAP_REPORT" --run
```

The first command verifies the SHA-256 of the manifest and adapter, checks local file sizes and resolves dependencies. The second opens the private room. The requester offers the 70,030,136 verified adapter bytes. The provider starts with an empty adapter cache. Its preparation time includes base open, peer custody transfer and runtime qualification. A completed peer transfer matching the exact adapter digest is required before measuring the four turns.

The four turns ask the same question with the same output budget in this order.

| Turn | Requested model |
| --- | --- |
| 1 | Base |
| 2 | Base with Grounded Writer |
| 3 | Base with Grounded Writer, repeated |
| 4 | Base |

Inspect `turns[].provider.swaps` for actual load and unload calls on each turn. The repeated adapter may reload if the runtime releases it after the prior answer. Each turn includes the complete visible answer, requester latency to first visible text, requester and provider wall time, token counts, completion metadata, provider identity and the model and adapter identities observed by the runtime. Missing visible streaming time is recorded as null. These are four observations, with a single prompt. The existing held-out assessment and its admission threshold remain the basis for promotion. [Held-out assessment](README.md)

## Run across two computers

Run the command below **on the requester**. Use the same Git revision and runner files on both computers. The requester needs the verified safetensors and native WebRTC. The provider needs the complete Inkling base and the GPU dependencies described above. Both must reach the existing private Reploid signaling endpoint and each other's WebRTC host ICE candidates through the LAN or tailnet. The runner opens no signaling listener in this mode.

```sh
node tests/fixtures/inkling-mesh-swaps.mjs \
  --provider-host "$PROVIDER_SSH_ALIAS" --provider-root "$REMOTE_REPLOID" \
  --signaling-url "$PRIVATE_SWARM_URL" --model-directory "$REMOTE_INKLING_BASE" \
  --adapter-file "$LOCAL_GROUNDED_WEIGHTS" --report "$LOCAL_SWAP_REPORT" --run
```

Use absolute paths for the provider checkout and base directory. The SSH alias must already have a trusted host key and non-interactive login. Set `--provider-node /absolute/path/to/node` if Node is outside the remote login shell's path. The signaling URL must end in `/swarm` and resolve to private LAN or tailnet addresses on both machines. The endpoint must accept private Reploid rooms and the native client's localhost origin. Omitting `--run` checks requester-side files and settings only. On a host without direct ICE reachability, the exchange times out.

SSH starts the remote process, passes the fresh room token and requester public identity through standard input, and returns measurement events. File data, prompts and answer text use WebRTC. The supplier grants bytes only to the verified GPU participant. The GPU recipient checks the supplier's signing identity and certified custody key before accepting a chunk. The run records both hostnames, revisions, harness hashes, participant IDs and verified adapter digest. The hosts measure durations independently with monotonic clocks. This setup requires no persistent Reploid identity and makes no changes to the catalog.
