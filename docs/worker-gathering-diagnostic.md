# Worker gathering diagnostic

This is the manual for an offline test worker, not for running a [Node server](native-participant.md). Operators
configure worker gathering under
[Bounded local worker gathering](native-participant.md#bounded-local-worker-gathering-diagnostic).

The offline `tests/fixtures/qwen-partition-worker.js` diagnostic accepts
`workerGather: { maxPartBytes, memoryBudgetBytes, concurrency }` only with a pinned `pieceIndex`
and explicit partition indices. Optional `concurrency` selects independently owned
worker lanes; omission keeps one. The memory bound must cover all lanes, and the
Node server rejects an older reader that silently ignores a requested lane count.
Whole-model mode and an absent piece index fail
before GPU initialization. The installed Doppler must support `nodeGather`, the
owned-range storage port and `getGatherReceipt`; older packages fail explicitly.
This does not update the pinned deployment package automatically.
Delivery activation is a separate versioned dependency update: assign a new
ordinary Doppler package version, then run `scripts/sync-doppler.js` so the npm
archive, lockfile, browser vendor tree and delivery manifests agree. The sync
refuses changed bytes under an existing version; never overwrite the retained
archive of the version pinned in [`shared/config/doppler-package.json`](../shared/config/doppler-package.json)
to activate this path. Source-only contract evidence does not
qualify the currently pinned deployment package.

The native adapter resolves available indexed files inside the approved model
directory, rejecting escapes and non-regular files. Missing unassigned files do
not prevent opening a partition. Requesting a missing file still fails; the worker
does not download it or replace authorized custody/peer acquisition. Local worker
gathering is rejected for custody-backed sources and custom source resolvers.

The diagnostic's `receipts` operation captures generic and worker authentication
evidence separately while idle. `close` collects the same evidence before
teardown and reports a receipt failure separately if collection was unavailable.
Counts describe authentication work, including verified prefixes or work whose
publication was cancelled, not successful request bytes. No throughput or model
correctness claim follows from this wiring or the CPU contract tests.

For an **offline source diagnostic** without repacking a release, keep
`installedPackage` as an absolute path to a frozen Doppler checkout, omit
`packageArchive`, and set `sourceTree: { treeSha256 }`. Capture the expected hash
before starting workers with
`inspectDiagnosticSource(directory)` from
`tests/fixtures/diagnostic-runtime-identity.js`. Keep the diagnostic config and
outputs outside that directory. The hash inventories every file except root
`.git` and `node_modules`. Internal links are recorded and their targets must
remain within the inventoried checkout; escaping links, links to excluded bytes
and special entries are refused.
Dependencies retain their separate locked/provider identity. Source mode never
falls back to archive mode or updates an installed deployment.

Run the existing worker `identity` operation before `open`. Its distinct
`reploid.diagnostic-source-identity/v1` receipt reports source bytes, not a
published npm archive or a Git commit. All stages must report the expected
source receipt. Opening rechecks the same pin before importing Doppler or
acquiring the GPU. Keep the checkout unchanged through teardown: this preflight
is not an immutable snapshot, runtime attestation, or protection against edits
after the check. Archive-only runners must not relabel source evidence as
installed-package qualification. Model/piece authentication and provider
identity remain separate and unchanged. Use the existing worker gather limits
and receipt collection above; this source activation path does not qualify
physical correctness, speed, or production deployment.

## Whole-model diagnostic loads

The separate offline `tests/fixtures/qwen-partition-worker.js` diagnostic supports
whole-model authenticated gathering with `indices: null` and a pinned
`pieceIndex`. This does not enable whole-model source mode in the participant
CLI. Whole diagnostic loads pass the captured manifest text/hash and owned
storage through Doppler's existing inline source API with an isolated loader;
URL loading cannot replace those bytes. All retained sources close after model
owners unload, including failed-load cleanup retries. The preparation signal
bounds admission and loading; after successful loading its deadline no longer
aborts storage reads. Storage keeps its own close lifetime, and leased generation
reads still honor their individual operation signals.

The diagnostic `preflight` operation verifies the selected runtime identity and
model/index metadata bindings without importing that runtime or opening a GPU.
It reports canonical whole-source file availability and explicitly leaves weight
contents unverified. Missing files block whole opening before runtime import or
provider startup. Existing piece-oriented caches are not silently interpreted as
full source files. Qualified preparation must supply an approved compatible
source layout. `openWallMs` includes all opening/preflight work;
`modelPreflightMs` and `packageRecheckMs` identify metadata/identity overhead,
while `elapsedMs` retains its narrower pipeline-opening scope. These are load
metrics, separate from complete generation-request and decode timings.

An offline worker config may explicitly select an existing source layout with
`sourceMap: { schema: "reploid.diagnostic-source-map/v1", manifestIdentity,
indexIdentity, files, tokenizerPiecesDirectory }`. Both identities must match the
captured manifest and piece index. `files` maps every indexed weight filename to
an operator-selected absolute local file; physical paths embedded in the model
never authorize access. An indexed `tokenizer.json` may instead use its existing
`tokenizer.json.<offset>` pieces in the selected absolute cache directory. Omit
`tokenizerPiecesDirectory` when mapping a complete tokenizer file.

Approved weight symlinks resolve once to canonical regular-file targets of the
declared sizes. Device/inode/size snapshots bind generic readers and, with
gathering, the worker's no-follow descriptor admission and reads. Replacing the
original alias does not retarget that snapshot; replacing the canonical file
rejects reads. Complete-piece SHA verification remains mandatory, including
in-place mutations. Cache-piece symlinks are rejected. Failed cleanup remains
owned and retryable, and close settles actual mapped-file I/O and worker reads.
Gathering fails explicitly if the selected Doppler lacks file-identity support.
These options do not modify participant CLI modes, custody, package pins or
provider configuration. Metadata preflight establishes layout availability only.

The offline worker's `request` operation takes `prompt` and exact `promptIds`
after a whole model has opened. It uses the public `inspect.generate` path with
`demo/always-on`, checks the actual prefilled IDs and sampled-token observations,
and exports token timing rather than raw logit vectors. `requestTimeoutMs` is
required in the worker config; the deadline covers reset and generation and
prevents publication after cancellation. The model's next independent request
starts with reset. A deadline does not promise immediate GPU termination.
`generationWallMs`, reset-inclusive `requestWallMs`, first-token time and
first-to-last observed token time have distinct scopes. Neither loader timings
nor these diagnostics establish a performance win without matched full requests.

Two additional whole-model operations provide explicit, nonrepresentative
diagnostics. `profile-request` uses `demo/deep-xray`, requires physical GPU
timestamp queries and exports only complete decode compute-pass timings and
selected scalar clocks alongside exact tokens and text. This inspection policy
collects quality evidence and changes command batching; its wall time is not a
benchmark result. Partial timestamp coverage is an error.

`numerical-request` requires exactly one input token and generates two tokens.
It captures every decode layer output through `demo/activation-grid`, then resets
and captures both full logits vectors through the public generation API. It
requires matching model identity, tokens and text between passes, finite F32
values and complete layer coverage. Encoded vectors have a 32 MiB payload bound;
keep them in private diagnostic artifacts. The caller declares the comparison
tolerance. Activation capture disables command batching, so numerical-only
configs must explicitly set `usePreparedDecodeWorkspace: false` and
`decodeLoop.layerSubmitInterval: null` in `runtimeConfig.inference.session` when
the timed configuration requires recorded execution. Both numerical arms must
use the same declared observation settings. The worker does not silently change
those settings. Neither operation replaces ordinary complete-request correctness,
timing, allocation or lifecycle qualification, and both honor the request deadline.
