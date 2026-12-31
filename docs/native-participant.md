# Run a Reploid Node server

The Node server is one of Reploid's [two forms](glossary.md#the-two-forms); the
other is the browser tab. File and code names call it `native`: this guide is
`native-participant.md`. It uses the same application host and participant protocol as the
browser tab.
The generated delivery copies canonical source and catalog bytes; it does not
maintain another runtime. Linux/Vulkan native computation has physical evidence
under [native files](https://github.com/clocksmith/reploid/blob/e543183bed54dfdf2b6e6139dd4c31c8686f47bd/artifacts/native-files-20261012/README.md) (retained in the [evidence catalog](evidence-catalog/README.md)). Signed opening and
whole-model numerical and document-quality acceptance remain separate gates.

Use Node 22.13 or newer. From the checkout, run `npm ci`, then
`npm run start:native -- --help`. WebRTC and WebGPU dependencies are declared
optional at the application root so browser development can omit them.

## One command

The packaged CLI accepts short model names or full catalog IDs. Start with
`npx reploid models` to see the models included in your installation, their file
sizes, solo RAM estimates, whole/split support and sources for missing whole-model weights. File
sizes describe storage. Runtime memory also depends on context and backend.

```sh
npx reploid --version                # print the installed release
npx reploid ask "Count to five"      # one plaintext request to the smallest model served now, no model download
npx reploid ask inkling "Hello"       # use Inkling 2 Mini when a peer is ready
npx reploid doctor                   # check local prerequisites and signaling
npx reploid serve                    # contribute this GPU to the public room with the 0.8B
npx reploid connect                  # discover peers
npx reploid peers                    # list who is in the room now and who is ready to serve
npx reploid history --served          # inspect served generation metadata and timings from local SQLite
npx reploid share 2b --weights ./weights
npx reploid help split               # see stage and private-room options
npx reploid help options             # full participant reference
```

For Tab completion of commands, models and options in Zsh (after `compinit`),
run `source <(npx reploid completion zsh)`. In Bash, save it first with
`npx reploid completion bash > ~/.reploid-completion.bash`, then run
`source ~/.reploid-completion.bash`. The generated script can be saved and
sourced from the shell startup file. For Fish, run `npx reploid completion fish | source`. Completions use the catalog at generation time.

`ask` searches the selected room for a ready exact model; it prefers whole-model
serving and can use a ready split. Without a model it takes the smallest model a
ready provider serves and names it on standard error. It prints the recipient IDs
to standard error before disclosure and the completed answer to standard output.
Providers in the selected room can read the request. The room defaults to the
public room. For a private room, supply `--room`, `--signaling-url` and a
[room token](#private-room-tokens).
`doctor` enumerates a GPU adapter and checks the installed Doppler package version
and signaling handshake. A successful diagnostic does not establish model fit.

`peers [model] [--json] [--wait-ms MILLISECONDS]` joins discovery as `connect`
does, offers nothing, and prints one summary line and one row per connected
computer, then exits. It waits until the room has been quiet for two partition
polls (4 s), for at most 8 s by default (`--wait-ms`, 1000 to 30000). A model
name, in any form `ask` accepts, keeps only that model's rows. The exit code is
0 when signaling was joined, including when nobody else is there, and 1 with a
message when it was not. It sends no request and downloads no weights.

Each row gives the role, the catalog model with its short name, `whole` or
`stage N`, a state, free slots, the hardware the computer reports, how long ago
its advertisement was stamped (by the sender's clock) and the first eight
digits of its proven identity (`(unproven)` until the proof arrives):

| State | Meaning |
| --- | --- |
| `ready` (ready to serve) | `ask` would use this computer now: the same model id and files as the catalog, an open channel, a free slot. A split stage is ready only as part of a route `ask` could use, which in the public room needs a reviewed release. |
| `busy` | A whole model is loaded and selectable, with no free slot or no slot count. |
| `loading` | Weights or pipelines are being prepared. |
| `stage-ready` | A split stage is prepared, with no route `ask` could use. |
| `not-usable` | The computer reports ready and `ask` would still pass it over. The row says why, for example an earlier release of the model or no open channel. |
| `not-serving` | The computer names a model or a stage and is idle, stopping, failed or unavailable. |
| `files-only` | The computer offers files and no compute. |
| `connected` | A requester or a connect-only node. |

When some stages of a split are here and its route is not complete, `peers` adds a line such as
"27b, plan three with 3 stages: stage 2 is missing; stages 0 and 1 are ready." A stage is missing when no computer
seen in the room describes it. A stage that is still loading, or that failed, is named as such. `ask` adds the same
to its error when it gives up. Stage counts come from the plans in the catalog; for any other plan nothing is said.
In `--json` the model's entry in `summary.models` then has `incompletePlans`, with the plan's name (`null` for the
default plan), `planId`, the number of `stages`, and the stage numbers under `ready`, `loading`, `notServing` and `missing`.

A whole model is named in the computer's advertisement. A split stage is read
from the stage description that partition discovery requests from a bounded
number of connected computers (`maxPeers` in the partition policy); a stage that
has not been described yet is listed as `connected`. The `FILES` column shows
`Yes` for an observed weight offer, `No` for an empty inventory, and `?` while
the requester has received no inventory from that peer. `--json` prints one
`reploid.peers/v1` object and nothing else on standard output: `capturedAt`, the
room, the `summary` (`computers`, `visible`, `ready`, `pending` for connections
that had not advertised yet, and per-model `models`) and the `rows` with the
state names above.

`history --served [--limit N] [--days N] [--model NAME] [--json] [--journal PATH | --state DIR | --identity-file PATH]`
opens local provider SQLite journals (`generation-journal.sqlite` or
`generation.sqlite` under `~/.reploid` by default) read-only and prints recent
served request metadata and timings (`prefillMs`, `decodeMs`, `firstTokenMs`)
without opening or printing prompts or answer bodies. Recovery answer bodies
stored for connection-drop replay expire after 15 minutes (even on an idle host)
or when evicted by the retained count cap, while text-free request metadata is
kept for 30 days and duplicate-execution admission fences remain in SQLite.

The original positional form still works:

```sh
reploid qwen-3-5-2b-q4k-ef16-af32
```

With no model id, `reploid` serves `qwen-3-5-0-8b-text-q4k-af32`, the smallest
catalog model; any options may follow directly (`reploid --connect-only`). It needs a
GPU with a storage binding of at least 143,032,320 bytes, which `reploid doctor`
checks. On a smaller GPU, name another model, for example `reploid serve 0.8b`.

It runs `reploid-participant --contribute --execution-mode whole-model` for that
catalog model with state under `~/.reploid` (`weights/<model id>/` and
`identity.json`) and the supported transport and GPU packages, and prints what
it chose. One machine then holds the whole model and serves requests alone. Any
participant option may follow and replaces the chosen value:
`--execution-mode partition` (or a partition-only option such as
`--partition-index`, `--ordered-config`, `--canonical`, `--readiness-log`,
`--step-timing-log`, `--gpu-keep-awake`, `--gpu-keep-awake-ms` or `--send-follow-ups`) keeps partition execution, which needs another contributor
for the same model; `--connect-only` or `--share-files` choose another mode.

Whole-model contribution with an incomplete model directory first fills it
(`model-fill` status lines: `start`, `waiting-for-supplier`, `source`,
`source-failed`, `piece`, `file`, `complete`; piece lines and the per-source
`sources` totals name where bytes came from). Every line, including the final
`complete` receipt, also carries `suppliers`: verified pieces and bytes per
supplier, keyed by the supplying peer's room participant id or
`origin:<repo>@<revision>`, for example
`{"peer_k3x9":{"pieces":412,"bytes":927449088},"origin:clocksmith/rdrr@3a05b346b1c86abf02c7620f2369a9a7b82cb62f":{"pieces":507,"bytes":1159774368}}`.
Local reuse appears only under `sources`; at most 16 suppliers are named and the
rest are summed under `other`; addresses are never recorded. A partition
source's custody receipt carries the same `suppliers` summary. Sources are tried in order: the
verified piece cache and pieces already written, authorized custody peers, then
the model's pinned public origin when
[`server/native-model-origins.json`](../server/native-model-origins.json) pins
one. A pin binds the exact model identity to a Hugging Face repository, an
immutable 40-hex revision and a path; nothing from peers or requests can name
an origin, requests carry no credentials, and shards are read by HTTP range per
pinned piece. The manifest always comes from the delivery's pinned copy, never
an origin. With a pin, the fill gives peers a 15 s grace to announce and then
uses the origin for pieces no peer offers or that peers fail to deliver, so it
also completes with no peer online. Partition acquisition uses the same pinned
origin as its last source. The native delivery pins six models in `clocksmith/rdrr`.

| CLI name | Repository directory | Immutable revision |
| --- | --- | --- |
| `0.8b-text` | `models/qwen-3-5-0-8b-text-q4k-af32` | `0a53002b31dde8448f5632f3986971c3bfcbffb8` |
| `0.8b` | `models/qwen-3-5-0-8b-q4k-ehaf16` | `ea7b211b72c4d43687fa72802dee7aba74eca293` |
| `2b` | `models/qwen-3-5-2b-q4k-ehaf16` | `3a05b346b1c86abf02c7620f2369a9a7b82cb62f` |
| `27b` | `models/qwen-3-8-27b-text-q4k-ef16-af32` | `03345c4dde66115b9d3e26dca3362ef2fb39220e` |
| `inkling` | `models/inkling-2-mini-text-bf16-af32` | `1e9632fe75256238030251b88ace6a4210ba9841` |
| `qwen4` | `models/qwen-4-35b-a3b-text-q4k-ehf16-af32-q40ple` | `7666230c25599ec4ebf2d0be3219399e98766c27` |

`reploid serve 27b` fills missing pieces for the whole model. A
`reploid split 27b --stage N` contributor fetches its
assigned ranges as needed. Both use the same pinned 27B manifest and verify
each piece. The 0.8B and 2B origins retain their earlier directory names.
35B and Flash use a local directory or authorized peers for weights.

Every model in the catalog on 2026-11-20 was reissued that day under a name that
describes its manifest. A reissue is a new manifest over the same weights, so
it has a new identity; the catalog entry lists what it replaces (`supersedes`).
The earlier name still selects the model. Without a directory of its own the
model uses the weights directory of the earlier name, and a directory that
holds the earlier manifest is adopted: each file is used only after its whole
hash matches, nothing is downloaded for files that match, and the manifest is
replaced last. After that the directory holds the new manifest, and Reploid
0.1.4 and earlier refuse it as another model. Each piece is checked
against the catalog's pinned piece index, each assembled shard against the
manifest's SHA-256 and each other file against the catalog. A file is written as
`<name>.partial` and renamed only after its whole hash matches; the manifest is
written last. A restart reuses verified pieces already written. The fill needs
free space for the missing files, follows the owner policy's admission and rates,
and drops its cached piece copies once a shard is in place. Without a pinned
origin it waits while no supplier is online; once one has delivered, a piece no
connected supplier offers within one channel timeout stops contribution with
that piece named. A directory
holding another model's manifest is refused, never overwritten. A complete
directory is used unchanged, as before.

A whole-model fill may prepare two verified pieces at once. Across all active
peer grants the Node server requester admits two signed chunk requests at a time.
If a peer can serve only one grant, the fill retries one at a time. The
owner's bandwidth controls still apply. The requester fetches pinned-origin ranges one at a time.

`npm run package:native -- --publishable` builds the same delivery with a
manifest npm accepts. It names the pinned Doppler release by version, and it
carries its resolved dependency graph as `npm-shrinkwrap.json`, because npm
leaves `package-lock.json` out of a published package; `native-delivery.json`
lists that file. Published under the name `reploid`, the command above
becomes `npx reploid qwen-3-5-2b-q4k-ef16-af32` with no checkout. The example names
2B because the fleet supplies it; a model with no supplier online starts and
waits. `--omit-model <catalog id>` (repeatable) leaves a model and its bundled
files out of a delivery. Reploid 0.1.3 and 0.1.4 omitted the 27B, whose manifest
named a home directory; it was reissued on 2026-11-20 as
`qwen-3-8-27b-text-q4k-ef16-af32` over the same 254 shards, with the upstream
checkpoint as its source, and no model is omitted now. What a built package
has done from an empty state folder is in the
[dated record](evidence/node-server-runs/README.md#the-built-package-with-an-empty-state-folder-2026-11-11).

When a Node server contributor prepares a catalog model, it also offers the verified
model files it holds to peers. Use `reploid serve MODEL --no-share-files` to opt
out. Connect-only nodes offer no files. Owner-paired hosts and operator-defined
models still require explicit sharing.

To supply the 27B without running inference, run
`reploid share 27b --weights /path/to/27b --supply-limit-gib 16` with a fresh
supplier cache. A complete copy needs about 15.84 GiB. The default lifetime
upload allowance is 4 GiB per cache. Serving accepts the same supply limit and
recipient flags. Large indexes can advertise whole
verified shards within the inventory limit. A requester verifies the requested
pieces against its pinned index. On a machine already serving another model, give the sharing process
its own `--identity-file` and `--cache-directory` so each service can start and stop independently.
Sharing opens no GPU. The room's peers can request the advertised files. To restrict grants,
repeat `--supply-to <computer-id>` for the permitted signing identities. Inventory stays visible to
the room. The supplier verifies the requester's current connection before reserving upload bytes.
Stop the sharing process with SIGTERM; its lifetime budget is kept in the cache directory.

## Signed jobs between paired computers

`reploid jobs` runs signed jobs on another computer you own or trust, with no
coordinator, account or hosted service. Both computers must reach each other on
one LAN or overlay network: connections use their own addresses, with no STUN or
TURN server.

```sh
npx reploid jobs id                                          # asking computer: print its requester ID
npx reploid jobs provide --allow REQUESTER_ID --host ADDRESS # providing computer: answer it, print a link
npx reploid jobs pair LINK                                   # asking computer: save the provider
npx reploid jobs submit --input job.json --public-input      # send one job and wait for its ending
npx reploid jobs read [JOB_ID] [--wait]                      # stored jobs, or reconnect and wait for one
npx reploid jobs cancel JOB_ID
```

`job.json` holds `{"input": {...}, "options": {...}}`. The providing computer
can read the input; `--public-input` says you accept that. Results are JSON
lines on standard output. The exit code is 0 when the job ended as asked, 1 when
it did not, 2 for a wrong command and 130 when interrupted.

- No room, relay or other computer is involved. The provider answers at one saved
  address, such as `http://ADDRESS:PORT/jobs`, and only the requester IDs it was
  given: any other is refused before a connection is opened, `pair` included.
- To connect, the asking computer gets the provider's signed description of itself,
  then sends one signed offer and gets one signed answer. Offer and answer are each
  for the other computer alone, work once and for about 20 seconds, and cover the
  certificate that the connection must then show. Someone else on the network cannot
  take part in the job, send it to another computer or repeat it later.
- The job and its result travel encrypted. The messages before them do not: someone
  on that network can read which computers these are, their local addresses, the
  model offered and how busy the provider is.
- A provider is connected to one requester at a time. Another waits up to 15 seconds
  for its turn, then its job ends as failed. A connection on which nothing runs or was
  said for 5 seconds gives way, so a requester that was killed does not keep others out.
- A job stays on disk, signed. After Ctrl+C or a crash, `read --wait` or
  `cancel` takes it up again, and the provider does not run it twice. One
  command at a time can hold these jobs.
- On the provider, the first Ctrl+C finishes the running job and starts no
  other; a second stops at once. A provider stopped mid-job answers from its
  journal when it returns: that job ends as failed. One provider at a time runs
  from a state folder.
- State is in `~/.reploid/jobs` (`--state` moves it), readable only by you.

**No enabled model can run this way on a Node server yet.** Only models with a
signed binding can, and today one is enabled: the protein-sequence model ESM-2 35M
(`esm2-t12-35m-ur50d-f32-af32`), which is signed for browsers alone. `provide`
refuses it when it starts, without fetching anything. No chat model has a signed
binding. ESM-2's results are accepted only by comparison with a known answer, so
`job.json` also needs `"reference"` and `"comparison"`.

**That model does not load in a browser either, for now.** Its signed capsule pins a
manifest that names the two weight files by hashes that Doppler's BLAKE3 code produced
before that code was corrected in October 2026, so the Doppler release Reploid pins
refuses the files
([why old hashes are refused](https://github.com/clocksmith/doppler/blob/main/docs/rdrr-format.md#shard-hash-algorithms-and-legacy-blake3)).
The files themselves are the ones the catalog pins by SHA-256. The model needs a new
manifest, a newly signed capsule, matching entries in Reploid's catalog, and its own
qualification for browsers and for Node; the check stays as it is.

No real model has answered through this command yet. The
[runs so far](evidence/node-server-runs/README.md#signed-jobs-between-two-computers-2026-12-21) paired two computers,
ran a signed job and returned its signed failure.

## Checks of one commit

`reploid checks` tests one commit on the real hardware of your own computers, such
as one with Windows, one with macOS and one with Linux, and writes one signed
report. It needs no coordinator, account or hosted service.

**It is not a sandbox.** A check runs the repository's code as your user on each
computer, and that code can read what you can. Name only repositories you trust,
allow only your own computers, and serve on a network you own: messages are signed,
not encrypted.

On each computer that runs checks, write what may run there in
`~/.reploid/checks/providing/suites.json`:

```json
{ "schema": "reploid.check-suites/v1", "repositories": { "doppler": {
  "source": "https://github.com/clocksmith/doppler.git", "ref": "refs/heads/main",
  "suites": { "kernels": { "minutes": 15, "gpu": true,
    "steps": [["npm", "ci", "--ignore-scripts"],
              ["node", "tools/run-node-test-file.js", "tests/kernels/kernel-uniform-echo-physical.test.js"]],
    "checked": [{ "script": "tests/kernels/kernel-uniform-echo-physical.test.js",
                  "says": "{\"test\":\"kernel-uniform-echo-physical\",\"passed\":true,", "work": 100 }],
    "skipped": ["skipped (", "# SKIP"] } } } } }
```

```sh
npx reploid checks id                                          # asking computer: print its requester ID
npx reploid checks provide --allow REQUESTER_ID --host ADDRESS # each running computer: answer it, print a link
npx reploid checks pair LINK                                   # asking computer: save each one
npx reploid checks run --repo doppler --commit FULL_HASH --suite kernels \
  --need windows/d3d12 --need macos/metal --need linux/vulkan  # test, wait and write the report
npx reploid checks verify REPORT                               # check a report with no network
npx reploid checks read [RUN_ID] [--wait]                      # stored runs, or reconnect and wait for one
npx reploid checks cancel RUN_ID
```

- **The asking computer sends names, never commands.** It names a repository, a full
  commit hash and a suite. The commands are the ones in the running computer's file,
  and the commit must be in the `ref` that file names.
- **Each check starts clean.** The commit is checked out in a new folder with a new
  home and none of your environment variables, and the folder is removed afterwards.
  Downloaded packages and Git history are kept for the next check.
- **A pass needs evidence from inside the test.** Every process records which GPU
  adapter it opened, how much work the GPU was seen to finish and how the process
  ended. One process of each script in `checked` must finish at least `work`
  submissions on that computer's physical GPU, print a line that starts with `says`
  (as the script prints it, before a test runner adds to it), and exit cleanly. Set
  `work` above what starting the GPU takes. A software or unidentified GPU, another
  adapter, or an output line with a `skipped` text makes the check `unverified`,
  never passed.
- **`checked` is the owner's word** that those scripts compare the GPU's answers with
  known ones. The record shows that they ran and finished; it cannot see what they
  compare, and it trusts the code under test not to forge it.
- **One check at a time** runs on a computer; another is answered as busy.
- **A run outlives its command.** After Ctrl+C, `read --wait` or `cancel` takes it up
  again. The provider stops the process group or Windows tree and checks the
  processes it observed and the removal of the working folder before signing a
  cancellation. This cannot establish that a GPU driver has drained its queue or
  detect every process that untrusted code might detach. Unconfirmed cleanup
  means failure. On a provider restart, an interrupted check also fails. The
  provider retains its journal and blocks new checks when cleanup is uncertain.
- **The report** holds each signed request and each signed ending, with the steps, the
  hash of the full output and its last lines, which can include folder names of the
  running computer. The full output stays there, under `logs`. A signature says which
  computer reported this; it does not prove that the computer told the truth.
- **A test can hang a GPU** until its driver resets it, which can interrupt whatever else
  that computer is showing. Give each computer a suite its GPU can take.

### Run the whole GPU suite from a tab

Use matching Reploid versions on all four ends. In a checkout or an unpacked
native archive, run the following commands from its root after installation.
First run `node server/native-node.js checks id` on the asking computer. Review
[the example policy](examples/doppler-gpu-suites.json) on each provider. It
allows code from Doppler's main branch, including an install with package scripts
disabled. It explicitly opts into the packed embedding GPU case and the
provider's installed `webgpu` 0.6.2 through Doppler's module setting. Each
provider also needs Git, npm, Chrome and a compatible physical adapter.

```sh
node server/native-node.js checks provide --suites docs/examples/doppler-gpu-suites.json --host ADDRESS --allow REQUESTER_ID
```

On the asking computer, pair each provider using its printed link. Replace
`FULL_HASH` with the full commit to test. The example inventory matches Doppler
`883f97d9c241154324f71a51452a3952d8852ff4` and
`f139d0c57da065859debd6ca07275afa760ad817`.

```sh
node server/native-node.js checks pair LINK
node server/native-node.js checks browser --repo doppler --commit FULL_HASH --suite gpu \
  --need windows/d3d12 --need linux/vulkan --need macos/metal
```

Open the private loopback link. Check the commit, provider keys and policy hash.
Keep the printed plan hash separately. **Run checks** authorizes this plan only.
The tab can read status, cancel this run and save its signed report. The Node
server keeps the signing key. For the same workflow from the command line,
replace `browser` with `run`. Each provider's deadline starts when the plan is
prepared. A stale offer needs a fresh plan.

All slots are recorded together before dispatch. An interrupted requester sends
the same signed jobs again. The provider journals each accepted job, consumes
its offer epoch and returns the existing update sequence on replay. It refuses
a changed attempt for an occupied slot and advances the epoch on restart.
Close the requester with Ctrl+C before using another command with the same state.

```sh
node server/native-node.js checks browser --resume RUN_ID
node server/native-node.js checks read RUN_ID --wait
node server/native-node.js checks cancel RUN_ID
node server/native-node.js checks verify REPORT --expect PLAN_HASH --logs DIRECTORY
```

These are separate actions. Use `read --wait` after a CLI cancellation to save the
report. Verification checks the exact ordered plan and the signed progress and
ending for each slot. To replay the output, copy the providers' original
`logs/JOB_HASH.log` files into one private directory without changing the names.
Only slots with a signed output digest require a log. A cancelled slot or
checkout failure without one still counts as a non-pass.
Omit `--logs` when only the signed report is available. The provider attests to
the command boundary within each log, the discovery list and the hardware it
observed. Only a pass exits zero. A verified negative result prints its reasons
and exits one. Invalid evidence raises an error.

Each provider compares `node tools/run-node-tests.js --suite gpu --list` with the
reviewed inventory before running the whole suite. All 79 files must report
success exactly once, with no skipped work. The 56 native GPU files need
observed completed work. The batched Q4 test must compare all 17,544 outputs
across its four kernels. The two browser files need their own adapter and
comparison results. The remaining 21 files check reference or selection
behavior. The browser tests can redact device details, so their results do not
identify a native queue. Timings and submission counts can differ by platform.
Review the inventory and evidence rules again if the project changes its tests.

### Qualify Doe on Linux and Windows

The [Fawn policy](examples/fawn-gpu-suites.json) pins commit
`78c34c5e8fc34f3caaed58726423f40a8e23abaa`. Each provider checks out
`runtime/js` and uses Doe's own Node-API library. Linux x64 and arm64 use
Vulkan. Windows x64 uses D3D12. The provider still needs the physical adapter
probe from the native install. These checks measure correctness. The observer
waits for driver completion after each submission, which can affect timing.

Before starting a provider, build the library from that commit in a separate,
clean checkout with `node runtime/js/build-host-library.js`. Linux needs a C
compiler, Node headers and Vulkan development files. On systems that hide
`MAP_ANONYMOUS` under C11, use a compiler wrapper that adds `-D_DEFAULT_SOURCE`.
On Windows use an x64 Visual Studio developer shell and set `DOE_JS_NODE_SDK`
to the folder containing the matching `node_api.h` and `node.lib`.

Place the printed `.node` file and, on Windows, the approved `dxcompiler.dll`
under `STATE/providing/doe/`. Compare their SHA-256 digests with the policy.
Different toolchains can produce different bytes. Review any changes and
distribute the same policy to all participants before pairing. The provider
checks the files before staging them. The test process records the library
it opens and the digest of the adjacent Windows compiler file.

Use the requester ID and pairing procedure above. Run the first command on
each provider and the second on the requester after pairing all four.

```sh
node server/native-node.js checks provide --state STATE --suites docs/examples/fawn-gpu-suites.json --host ADDRESS --allow REQUESTER_ID
node server/native-node.js checks browser --repo fawn --suite doe \
  --commit 78c34c5e8fc34f3caaed58726423f40a8e23abaa \
  --need linux/vulkan --need linux/vulkan --need windows/d3d12 --need windows/d3d12
```

Review the four distinct keys before starting. Save the plan hash separately
and verify the downloaded report with `checks verify` as above. A pass requires
the physical adapter on all three scripts, nine matching parity digests, four
binding-range hashes over 4,096 bytes and three pipeline tests without skips.
The scripts must observe 9, 4 and 2 completed submissions respectively. The
verifier checks each command's output in the signed log and rejects incomplete
evidence. As with Doppler, this relies on honest providers and trusted code.

### What has run

The 2026-12-28 [packed-experts retest](evidence/node-server-runs/README.md#doppler-packed-experts-retest-2026-12-28)
at Doppler `f139d0c57` passed that test on all three systems. Three signed
reports verified offline showed 233 file results without skips, four with
skipped work and no failures. Only Metal passed the whole suite.

On 2026-12-27 [Doppler's 79-file suite](evidence/node-server-runs/README.md#the-79-file-doppler-suite-2026-12-27)
passed on Metal. Linux Vulkan and Windows D3D12 each skipped work in two files.
The Windows run also found a non-finite output in the packed-experts test.
The completed results came from two signed reports verified offline.

On 2026-12-27 one browser started the pinned Doe checks on two Linux Vulkan
providers and two Windows D3D12 providers. All four passed. After the requester
stopped, a new tab resumed the saved run. The [four-provider record](evidence/node-server-runs/README.md#doe-on-four-gpus-2026-12-27)
describes offline replay and a separate cancellation during a pipeline test.

On 2026-12-26 a browser started Doppler's entire GPU suite on all three systems.
The command line resumed the run after the requester disconnected. Of 234 file
results, 228 passed without skips, four reported skips and two failed. Only
macOS passed the suite. The [run record](evidence/node-server-runs/README.md#the-whole-gpu-suite-2026-12-26)
describes the retries, offline verification and a separate remote cancellation.

On 2026-12-21 one commit passed the same four GPU tests on a Windows computer (Direct3D 12), a Mac (Metal) and a
Linux computer (Vulkan), with one signed report that verifies offline. They are not Doppler's whole GPU suite. The
[dated record](evidence/node-server-runs/README.md#one-commit-on-three-computers-2026-12-21) has the scope, the
faults it found and what a cancellation was seen to stop.

## Managed upgrades

Set `Restart=on-failure` in the unit. A model that fails while it is answering ends the
process with a nonzero status, as one that fails to load does, because the graphics memory
it held is returned only when the process ends. The service manager then starts a clean one.
An answer that is blank or that the engine cannot read fails only its own request, and the log
says so; when that happens to three requesters without a good answer between them, the model
counts as failed. A split stage that stays failed for a minute ends its process the same way.

Starts that do not last are spaced out. The first retry waits only for the unit's own delay;
after that a contributor waits 30 s before loading, then 60 s, doubling up to 15 minutes, with
no graphics memory held while it waits. The count is a small file beside the identity
(`<identity file name>-starts.json`). It is cleared when the model has stayed ready for ten
minutes, when the service is stopped, and when the model or release changes, so
`systemctl --user restart` always tries at once.

A fault in this computer's own files, such as a model directory that holds another model, ends
with status 78. Add `RestartPreventExitStatus=78` to the unit so it stays stopped until someone
looks. Wrong bytes from another computer never cause that status.

For a Linux whole-model service, give the service a private directory (mode
`0700`). Put a `current` symlink in it pointing to the initial release and
configure the user systemd unit to launch through it. Keep the existing identity,
weight, cache and configuration paths outside the release directory. Add
`--upgrade-socket /absolute/managed/control.sock` to the participant arguments
and start a release that supports the socket once to enroll it.

```sh
reploid upgrade 0.2.14 --archive /path/to/reploid-native-0.2.14.tgz \
  --sha256 EXPECTED_SHA256 --root /absolute/managed --unit my-reploid.service
```

Use the checksum from the trusted package build. The command installs the
archive and its locked Doppler before asking the service to drain. It closes new
inference and file-transfer admission, waits for admitted work, then switches
`current` and starts the unit. A drain timeout leaves the current release
available. The replacement must report readiness under the same peer identity
and model, or the command restores the previous release. Use `--stage-only`
to install without restarting. The default drain and readiness deadlines are
120 and 600 seconds.

## Delivery archive

To create an installable native delivery without a source checkout on its host:

```sh
npm run package:native
```

The output reports an archive path and its SHA-256. Copy that archive to the
Node server, verify its reported hash, extract it, and enter the `reploid`
directory. Its `native-delivery.json` binds the source files, catalog, lockfile
and unchanged accepted Doppler archive. No model weights are included.

```sh
npm ci --no-audit --no-fund
npm start -- --help
mkdir -p weights
npm start -- --connect-only \
  --model qwen-3-5-0-8b-q4k-ef16-af32-vf16 \
  --model-directory ./weights \
  --identity-file ./state/identity.json \
  --rtc-module @roamhq/wrtc --ws-module ws
```

`--connect-only` authenticates and discovers participants without starting the
GPU or offering files. The model directory may start empty. Use `--contribute`
and `--gpu-module webgpu` to authorize compute: the existing coordinator chooses
the assigned partition and obtains its missing verified pieces from authorized
suppliers. Use `--share-files` to authorize file supply independently, or combine
it with `--contribute`. Neither mode grants disclosure of requester messages.

The native delivery requires `@roamhq/wrtc` and `ws`; `webgpu` is optional for
connections and file supply. For a host with no compute, installation may use
`npm ci --omit=optional`. Compute must have an installed compatible WebGPU
provider, Vulkan driver and adapter. Optional dependency installation failure
does not qualify compute; selecting an unavailable provider fails explicitly.

### Private room tokens

Public discovery uses the application's existing bootstrap configuration.
Private deployments can supply `--signaling-url`, `--room` and `--origin`
explicitly. Use one token option on each computer.

- On POSIX, `--room-token-file` takes an absolute path to a regular file owned
  by the participant's user with mode `0600`. The participant reads it once at
  startup and removes one trailing newline. An invalid path, owner or mode
  stops startup before the identity, modules or network are touched.
- Windows lacks the POSIX owner and mode checks, so the file option is refused.
  Use `--room-token <token>`. The token is visible in process arguments and
  any logs that record them.

### Your own computers while discovery is down

Nodes find each other through the signaling server. `--introductions /absolute/path/introductions.json` adds a second
way for computers you own: a node that cannot reach the signaling server connects to the computers in `routes`, and
goes on retrying the server. While the server answers, the routes stay unused.

```json
{
  "listen": { "host": "127.0.0.1", "port": 8790, "participants": ["peer:<the other computer>"] },
  "routes": [{ "id": "desk", "url": "wss://desk.example/introductions", "participantId": "peer:<that computer>" }]
}
```

- `routes` (at most 8) says how to reach a computer and which participant must answer there. The address is WSS, or
  loopback WS for a port you forwarded, for example over SSH.
- `listen` lets the named participants enter through this computer. It accepts loopback only, so put a TLS proxy or a
  forwarded port in front of it. Nothing listens without it.
- Each side keeps the last verified contact of every route beside its identity file, as `<identity>-contacts.json`. A
  contact holds public keys and signatures, expires after five minutes and only decides which route is tried first.

An introduction opens the WebRTC connection and nothing more: room admission, compute and files are authorized as
before. `ask` and `peers` take the option too, and use only its `routes`.

### Named catalog plans

A catalog model may pin more than one ordered plan. The row's default plan is used unless `--plan <name>`
names another from its `partitionPlans`; the request, plan digest and per-stage GPU budgets change together,
and an unknown name stops startup. Every stage and the requester must name the same plan, because a route
is matched by plan digest. `--plan` cannot be combined with `--model-config`, whole-model or canonical execution.

The 27B's default plan cuts after layer 1, so its second stage holds 63 of 64 layers and needs a 24 GiB
budget. `pooled` cuts after layer 32: two stages of 32 layers, each under a 12 GiB budget, so two computers
that cannot hold the 17 GB model alone can serve it together.

```bash
npx reploid split 27b --stage 0 --plan pooled   # first computer: embedding and layers 0-31
npx reploid split 27b --stage 1 --plan pooled   # second computer: layers 32-63 and the output head
npx reploid ask 27b --plan pooled "Your question"
```

For three computers, `--plan three` assigns layers 0-13, 14-44 and 45-63 with GPU buffer
budgets of 8, 8 and 7 GiB. In a private room, use the same `--room`, `--signaling-url` and
[room token](#private-room-tokens) on every computer. Each contributor uses its own weights directory.
Public use still requires a reviewed release for that exact plan.

```bash
npx reploid split 27b --plan three --stage 0
npx reploid split 27b --plan three --stage 1
npx reploid split 27b --plan three --stage 2 --prefill-token-chunk-size 4
npx reploid ask 27b --plan three "Your question"
```

Stage numbers start at zero. `--partition-index` accepts the same numbers as `--stage`.
For an unsigned partition contributor, `--prefill-token-chunk-size` caps tokens per prefill chunk
and `--max-gpu-buffer-bytes` caps GPU buffers in bytes. Both take positive integers. Each cap
applies on this computer, including after `--stage auto` moves it. Tighter model, stage and
owner limits still apply. Other computers keep their settings and the plan digest stays the same.

With an empty model directory, a numbered stage downloads only its own part of the model: for `pooled`, 9.4 GB for
stage 0 and 7.6 GB for stage 1, instead of 17 GB each. Pieces come from permitted computers in the room first, then from
the model's pinned public source, and each is checked before it is written. Stop and start again to resume.

- The directory then belongs to that stage. `stage-directory.json` says so (`stage-directory.partial.json` until the
  download finishes), and its shard files show their full size although bytes for other stages are missing. Serving the
  whole model, or another stage or plan, from it is refused: use another directory (`--weights`).
- A directory that already holds a model is read as before and is never changed. So is one used with `--stage auto`,
  because such a computer may move to another stage. It keeps the pieces it fetches in the piece cache, whose limit is
  3 GiB. A stage that needs more is refused before the first transfer, and the message names the value to start with:
  `--cache-limit-gib N`. The computer then tries another stage that is still missing. Pieces of a stage it has left stay in
  the cache and count too.
- `--share-files` offers the pieces of a finished stage and nothing of an unfinished one.

### Model and split JSON

`--model-config /absolute/model.json` adds an operator-local model or replaces a
catalog model's cuts in a private room. It is rejected in public discovery before
identity creation or provider startup. This is configuration authority, not a
public model release or signed partition qualification. It requires the matching
Doppler package with the manifest-driven plan API; the version in use is pinned in
[`shared/config/doppler-package.json`](../shared/config/doppler-package.json).

```json
{
  "schema": "reploid.native-model/v1",
  "model": "qwen-3-5-2b-q4k-ef16-af32",
  "partition": {
    "splitLayers": [12],
    "activationDtype": "f32",
    "activationPrecision": "f32"
  },
  "partitionRuntime": {
    "maxGpuBufferBytes": [4294967296, 4294967296],
    "runtimeConfig": "model"
  }
}
```

`model` can be a catalog ID or a complete model descriptor with `id`, `name`,
`provider: "doppler"`, exact manifest `identity`, explicit `generation`,
`executionModes`, and the ordinary pinned `source.files` metadata. A catalog entry
that already pins a compact ordered cut (such as `qwen-3-8-27b-text-q4k-ef16-af32`)
uses that pinned plan and omits `partition`; supply a complete model descriptor to
test different cuts. Local source files include the manifest and SHA-256-bound
verified piece index; creating a descriptor does not download or copy weights. A
weightless requester referencing a catalog ID may keep an empty `--model-directory`,
which verifies the bundled catalog manifest; any `manifest.json` present in
`--model-directory` (and every non-catalog descriptor) must match `identity` before
the runtime is imported. Geometry comes from that manifest, not an operator-supplied
hidden width or layer count.

`partitionRuntime.runtimeConfig` is a complete runtime overlay object, or the
explicit string `"model"` to reuse `model.loadOptions.runtimeConfig`. One positive
`maxGpuBufferBytes` value is required for each stage. A profile that runs
whole-model warm generation must be copied and set
`shared.kernelWarmup.warmGeneration` to `null` for partition execution. Unsupported
precision, fusion or generator modes fail; selecting a split never changes them
silently.

Use the same model JSON on every contributor and requester. Supply a separate
`--ordered-config /absolute/host.json` for each host's placement and limits:

```json
{
  "stage": {
    "modelId": "qwen-3-8-27b-text-q4k-ef16-af32",
    "index": 0,
    "residentId": "operator-stage-zero",
    "executionId": "operator-program-zero"
  },
  "maxStages": 4,
  "maxStageOffersPerPeer": 4,
  "maxRouteBytes": 32768,
  "maxSelectionSteps": 2000,
  "maxRoutes": 4
}
```

The next host uses index 1 and its own allocation identities; a weightless
requester uses `"stage": null`. For a catalog model, `reploid split <model>
--stage N` and `reploid ask <model>` stand for this configuration with the
application's limits and identities made for the process, so no host file is
needed; pass `--ordered-config` only to choose different limits or automatic
placement. For contributor-chosen placement use
`"stage": { "modelId": "...", "assignment": "auto" }` together with
`"orchestration": { "autoStage": { "dwellMs": 60000 } }`.
[Additional orchestration controls](launch-3-orchestration.md) remain opt-in.
Automatic assignment, replica demand and timing hints match the exact plan
identity, so peers with different cuts of the same model are excluded. Byte
admission cannot exceed the configured stage budget; an automatic contributor
uses the smallest of its authorized stage budgets. Owner limits can reduce it.

Qwen 35B can request `[10, 20, 30]` and Flash-Next `[16, 32]`, with matching
runtime configuration, budgets and source metadata. Doppler's
[retained AMD component checks](https://github.com/clocksmith/doppler/tree/main/reports/ordered-qwen-partitions-20261109)
compare those splits against their unsplit GPU programs. They do not qualify
cross-machine numerics or public availability. Flash-Next boundaries retain all
four residual streams. Cuts cannot change during an active attempt; idle
placement and new-request routing do not migrate conversation state.

```sh
umask 077                              # new files are owner-only (0600)
cat > /srv/reploid/state/room-token    # paste the token, then Ctrl-D
npm start -- --contribute ... --room reploid-swarm-<name> \
  --room-token-file /srv/reploid/state/room-token
```

`--room-token <token>` still works for compatibility, but the token is then
visible in process arguments and in any service journal that records them; the
CLI prints a warning on stderr. The two options cannot be combined. Protect the identity file and its parent directory;
they contain the contributor's signing key. SIGINT or SIGTERM settles work,
closes authenticated channels and releases owned resources before natural exit.

The retained development runs used absolute temporary module paths; ordinary
installation uses the named packages above. Installing or connecting alone
does not establish useful distributed answers, numerical accuracy or release
qualification. No package publication or deployment occurs during packaging.

## GPU shader cache

On Linux, `--contribute` gives the Vulkan driver a private Mesa shader cache and
never reuses one that an unfinished preparation wrote. Mesa ANV 24.2.8 stores a
shader's intermediate form before its compiled binary; a process stopped
mid-compile leaves an entry that can crash every later process needing that
pipeline ([investigation](https://github.com/clocksmith/reploid/blob/e543183bed54dfdf2b6e6139dd4c31c8686f47bd/artifacts/native-crash-20261014/README.md)).

- The cache is keyed by the installed Doppler runtime and its pinned archive, the
  WebGPU provider, the Vulkan driver files and render devices, driver environment
  variables, and the model, Capsule, catalog entry, partition policy and stage.
- Without a sealed cache for its key, a start compiles into its own new staging
  directory. Once the stage reports complete pipeline preparation and Mesa's cache
  writers are idle, a hashed, read-only snapshot becomes the sealed cache.
- With a sealed cache, a start verifies every file and works on a private copy;
  the sealed directory is never given to the driver. A sealed cache that fails
  verification is removed and the start compiles cold.
- Each start removes staging left by a process that has exited.

The root defaults to `shader-cache` beside the identity file; choose another with
`--shader-cache-root <absolute directory>`. Startup fails if
`MESA_SHADER_CACHE_DIR` or `MESA_SHADER_CACHE_DISABLE` is already set.
`shader-cache` status lines report the binding, discarded or rejected caches and
the seal outcome. A driver that does not use `MESA_SHADER_CACHE_DIR` is reported
and never sealed. A cold start always compiles every pipeline the stage needs;
the protocol does not reduce that cost.

## Owner limits

`--owner-policy <absolute JSON path>` applies the owner's approved contribution
limits. Without it, behavior is unchanged and status lines report
`"owner":{"status":"no owner policy"}`. The file is read once at startup, so a
restart with the same file restores the same limits.

```json
{
  "schema": "reploid.native-owner-policy/v1",
  "authorization": {
    "equipment": { "granted": true, "ownership": "workplace", "grantedBy": "A. Owner", "workplaceApproval": "IT ticket 1234" },
    "network": { "granted": true, "ownership": "personal", "grantedBy": "A. Owner" }
  },
  "sampleIntervalMs": 5000,
  "schedule": { "timeZone": "America/New_York",
    "windows": [{ "days": ["mon", "tue", "wed", "thu", "fri"], "start": "22:00", "end": "07:00" }] },
  "memory": { "maxProcessResidentBytes": 8589934592, "maxGpuBufferBytes": 1073741824 },
  "bandwidth": { "uploadBytesPerSecond": 1048576, "downloadBytesPerSecond": 4194304 },
  "temperature": { "sensors": ["amdgpu"], "reduceAboveCelsius": 80, "deferAboveCelsius": 90 },
  "power": { "requireExternalPower": true, "gpuSensors": ["amdgpu"], "deferAboveWatts": 150 },
  "foreground": { "source": "owner-signal", "signalFile": "/run/user/1000/reploid-foreground", "action": "defer" },
  "reduced": { "maxConcurrentAttempts": 1, "maxSupplyTransfers": 1 }
}
```

- Equipment and network grants are required; workplace resources also need
  `workplaceApproval`. Unknown keys fail startup. No limit has a built-in
  default; an omitted section requests no control.
- Schedule windows use local wall time in `timeZone`; a window that ends before
  it starts continues into the next day.
- `defer` admits no new stage attempt, contribution preparation or piece supply;
  `reduce` lowers new admission to the `reduced` limits. Admitted attempts and
  granted transfers finish or settle. Nothing cancels conversations, and the
  process takes no wake lock.
- Rates pace custody piece and file bytes, not execution activations. Each rate
  must be at least the custody deadline floor (74,566 bytes per second with the
  current file policy). Cumulative file allowances are unchanged.
- `maxGpuBufferBytes` lowers Doppler's GPU buffer budget (application
  allocations, not physical VRAM); `maxProcessResidentBytes` defers new work
  while the process exceeds it.
- A requested control without a readable source rejects new work; missing or
  stale readings defer it.
- With `owner-signal`, new work defers or reduces while `signalFile` exists.
- `power.gpuSensors` without watt thresholds only measures GPU energy.

| Control | Linux | macOS | Windows |
| --- | --- | --- | --- |
| Schedule, process memory, GPU buffer budget, rates, owner signal | Supported | Supported | Supported |
| Temperature | Named hwmon sensors (`temp*_input`) | Unsupported (needs root) | Unsupported |
| GPU power | Named hwmon sensors (`power*`, `energy*`); component estimate | Unsupported (needs root) | Unsupported |
| External power | `power_supply` | `pmset -g batt` | Unsupported |
| Input idle | Unsupported; use `owner-signal` | `ioreg` `HIDIdleTime` | Unsupported |
| Wall power | Unsupported (external meter) | Unsupported | Unsupported |

`native-initialized` declares the policy and every control. `network` lines
report the decision, readings and measured CPU, memory, transfer and GPU energy;
`partition-state` lines carry the current decision and `at`, the observation
time in ISO 8601 UTC. These are source controls; installed and physical
qualification are separate.

## Readiness records

`--readiness-log <absolute JSONL path>` (with `--contribute`) appends the
records `scripts/capacity-utilization.js` measures. There is no default path;
without the flag nothing is written. The file is created owner-only (`0600`).

- `reploid.readiness-span/v1`: one stage of this participant (`participantId`,
  `modelIdentity`, `planId`, `stageIndex`) was `ready` with `capacity`
  (`attempt-slots` it holds or admits, after any owner limit) or `unready` from
  `from` to `to` (epoch ms). A span is written when it opens (`to: null`),
  re-written every 60 s while open and closed with `end` (for example `stopped`,
  `failed`, `capacity-changed`, `observation-gap`, `shutdown`). A stage is ready
  only while offered, Doppler reports it ready and it admits at least one slot.
- `reploid.stage-admission/v1`: one admitted attempt's identities, reservation
  and settlement times and slot count, written when reserved, while held and
  when settled.

Records hold no conversation text, thread or requester identities, or error
text. SIGINT/SIGTERM closes every span when shutdown starts. After a crash the
last span stays open: the CLI counts it only through its last observation, lists
it, and treats the time until the next start as unknown. A start writes nothing
for a stage until it is prepared; the stage is then recorded unready back to the
start. More than 60 s without an observation ends a ready span (a suspended
machine serves nothing). Pass the log and the requester's exports to the CLI
with an explicit interval:

```sh
node scripts/capacity-utilization.js readiness.jsonl attempts.json \
  --from 2026-10-15T22:00:00Z --to 2026-10-16T07:00:00Z
```

## Step timings of a split model

`--step-timing-log <absolute JSONL path>` (with `--contribute`, partition mode
only) is a diagnostic for finding out why a split model is slow. There is no
default path; without the flag nothing is measured or written. The file is
created owner-only (`0600`), and each line is a `reploid.step-timing/v1` row:

- `role: "starter"`: the computer that starts a route writes one row per
  completed step, with the whole step's time and, for every stage, its elapsed
  time, Doppler's own durations (`runtime`) and the channel's (`transport`).
  Only routes with an ordered plan produce these rows.
- `role: "stage"`: a computer that serves a later stage writes one row per step
  it answered. `receive` splits its time into admission, authorization,
  serving and preparing the reply.

Durations are in milliseconds on that computer's own clock, so rows from two
computers can be compared without synchronizing clocks. For one step, the
starter's `transport.responseWaitMs` minus the stage's `receive.totalMs` is the
network plus any delay in noticing a message.

`process` covers the time since the previous row: the longest event-loop delay,
which includes its 10 ms sampling interval, and garbage collections. Measuring
wakes the process every 10 ms, so compare speeds only between runs that both have
the log on or both have it off.

`run` counts the answers this process has worked on since it started. Rows hold
no text, token IDs, prompt sizes, permissions, or thread, attempt, peer or
address identities. A write failure is reported once and never stops a step. If
the disk falls far behind, rows are dropped and the next row says how many.

## Keeping the GPU awake between steps (experimental)

`--gpu-keep-awake` (with `--contribute`, partition mode only) is an experiment and
is off by default. Between two steps of a split answer, a computer waits for the
others, and on some GPUs the first work after such a wait is slow. With this flag
the server sends its GPU a 4-byte write and an empty submission about every 50 ms
during those waits. It sends none while the GPU has not finished the one before.
`--gpu-keep-awake-ms N` sets the time between them, from 10 to 1000 ms.

It never runs during a step. It stops when the answer ends, fails or is cancelled,
when the server shuts down, and after 3 seconds without a step. It does not change
results, permissions or routing. If it fails, it turns itself off, says so once and
the answer continues. Status lines (`gpu-keep-awake`) report `ready`, `disabled` or,
when the last stage closes, `stopped` with the number of signals sent.

In a full split across three computers it cut the mean time per token by about 20%
with the flag on the one AMD GPU. The first step of an answer and the slowest steps did not
improve. See the
[test](evidence/node-server-runs/README.md#keeping-the-amd-gpu-awake-made-the-three-server-split-about-20-quicker-per-token-2026-12-30).

On one Intel GPU, `--gpu-keep-awake-ms 16` cut the mean time per token of the same split by about 25% and
prevented most of that GPU's slow steps. See the
[test](evidence/node-server-runs/README.md#a-signal-every-16-ms-on-the-intel-gpu-made-the-three-server-split-about-25-quicker-per-token-2026-12-30).
The usual 50 ms gave no clear change there in a test of one stage alone. Other Intel GPUs have not been tested,
and power use at the wall has not been measured.

## Fewer checks while the GPU works (experimental)

`--gpu-fewer-polls` (with `--contribute`) is an experiment and is off by default.
While the GPU works, Dawn, the usual GPU engine for the Node server, checks for the
result without a break. Every check leaves a little garbage in memory, and collecting
it can stop the server for hundreds of milliseconds. With this flag such a check runs
at most once every 0.1 ms. Results do not change. The `gpu-backend` status line then
contains `"fewerPolls":true`.

On two Windows computers, each running its own part of the 27B alone, it cut the mean step by 16 to 22%
on an Intel GPU and by 17 to 18% on an AMD GPU. See the
[test](evidence/node-server-runs/README.md#fewer-checks-by-dawn-made-single-27b-parts-16-to-22-quicker-on-two-windows-computers-2026-12-31).
In a full split across three computers, with the flag on both Windows servers, a token took
6 to 13% less time. See the
[test](evidence/node-server-runs/README.md#fewer-checks-by-dawn-made-the-27b-split-6-to-13-quicker-per-token-2026-12-31).
Whole models, Linux and macOS have not been tested with it on a real GPU. The processor still
stays busy during GPU waits.

## Noticing lost packets sooner (experimental)

`--send-follow-ups` (with `--contribute`, partition mode only) is an experiment and
is off by default. When one of the last packets of a send is lost, WebRTC waits about
400 ms or more before it sends that packet again. With this flag the server sends three
1-byte messages, about 10 ms apart, after each send to another computer of a split.
They let WebRTC notice the loss earlier.

A new send restarts them and any message from the other computer ends them, so an idle
connection carries none. They use a separate channel of the same connection and do not
change the split's own messages, results, permissions or routing. The flag helps what
this computer sends. The other computer needs neither the flag nor this release, and it
can use the flag for its own sends. If the channel cannot be opened, the split runs
without it. Status lines (`send-follow-ups`) report `ready`, `unavailable` or, at
shutdown, `stopped` with the number of messages sent.

In a full split across three computers on Wi-Fi that loses many packets, it cut the mean
time per token by about 6% with the flag on all three. Long waits for a payload fell from 188
to 52 of 3,048. The first step of an answer did not improve. On a network that loses few packets it has
little to do. See the
[full split test](evidence/node-server-runs/README.md#follow-up-messages-made-the-three-server-split-about-6-quicker-per-token-2026-12-30).
In an earlier [network test](evidence/node-server-runs/README.md#three-tiny-messages-after-each-send-removed-most-lost-packet-waits-between-the-servers-2026-12-30)
the messages added about 4% to the bytes sent.

## Opt-in text HTTP APIs

The installed package exports `createChatCompletions`, `createResponses` and `createMessages`. A host application
mounts them itself and supplies authentication and consent; the CLI and the standalone signaling server mount no
HTTP endpoint by default. Setup, the supported fields of each route and their limits are in the
[Node server HTTP API](node-http-api.md).

## Contributor browser search

Long-running Node servers offer web search by default. With Chrome, Playwright
and a screen they use Google through an owned, visible Chrome session with a
dedicated `browser-search-profile` directory beside `--identity-file`. Without
them, as on a server with no screen, they log why and offer Bing search, which
needs no browser. Pass `--web-search` for Bing always, `--no-browser-search` for
no search, or `--browser-search-profile /absolute/path/to/new-dedicated-profile`
to choose a different dedicated profile directory; that option never falls back
and fails if Chrome or Playwright is unavailable (`npm install --no-save playwright`
in a native delivery; the source checkout already includes it for browser tests).
Search can run with `--connect-only`: neither model preparation nor file sharing
is needed.
Do not point this option at a personal Chrome profile or sign into this profile.
Existing non-Reploid profiles are refused. Keep its local browser state private;
it can retain search queries and Google's verification cookies.

Human verification remains manual in the contributor window. Closing the browser
withdraws its offer; a verification challenge suspends it until resolved. Search
runs one query at a time and refuses overlap; cancellation closes its search tab
and waits for bounded outstanding redirect requests. Only search-engine redirects
use the browser session. Source pages go through the existing DNS-guarded public
fetcher without browser cookies. Individual extraction failures remain recorded.

The browser tab uses a browser-Google contributor when one offers search,
and otherwise a contributor's Bing search. Google usually asks an
automated browser for human verification, which suspends that offer until someone
resolves it in the contributor window; the Bing service needs no browser. Settings
names the service in use, and the answer records it. A Node server sends its offer
to each computer that connects, and every contributor repeats its own every five seconds. A question sent
while a first offer can still arrive waits for it, at most about six seconds, and
then goes out without a search. Each attempt binds its exact contributor, service
and version; there is no silent mid-request switch. A new Send or Retry authorizes the query
under the existing settings without adding a popup. Bing's feed ranks mostly on
a query's first word, so when few of the question's words appear in its first
results the contributor asks Bing up to twice more, with the question's names in
front, and keeps the closest matches. Search quality and continued availability
still depend on the external search engine and source sites.

## Bounded local worker gathering diagnostic

Node servers can read weights through parallel workers that hash every piece. Operators configure it as below. The
offline test worker that exercises the same path, with its receipts, source pins and profiling operations, has
[its own page](worker-gathering-diagnostic.md).

### Whole-model worker gathering

A whole-model contributor normally reads its weights through the plain file loader. An operator model
configuration (`--model-config`, private rooms only) can instead ask for authenticated worker gathering, the
loading path the split stages use:

```json
{
  "schema": "reploid.native-model/v1",
  "model": { "id": "...", "identity": "sha256:...", "executionModes": ["whole-model"],
    "source": { "files": [{ "role": "model-piece-index", "path": "pieces.json", "hashAlgorithm": "sha256", "hash": "..." }] } },
  "wholeRuntime": { "gather": { "maxPartBytes": 3670016, "memoryBudgetBytes": 67108864, "concurrency": 8, "maxRanges": 3,
    "verificationCache": { "directory": "/absolute/state/piece-state" } } }
}
```

Every weight piece is then hashed against the model's pinned piece index by parallel workers before it is used,
the manifest and tokenizer come from the same authenticated storage, and no URL can replace those bytes. With a
`verificationCache`, pieces verified for a file's exact state (device, inode, size and times) are remembered across
restarts, and each file's admitted identity is bound. The model directory holds the manifest and indexed weight files. Operator-defined models also supply their piece index locally. Bounds are explicit; nothing is chosen automatically.
Routed-expert settings that need this storage (`sourceReadMode: "expert-lease-batch"`, `uploadStaging: "mapped"`)
go in the model's `loadOptions.runtimeConfig` as usual. A model with no `wholeRuntime` is loaded as before.

A reviewed catalog entry can carry the same `wholeRuntime.gather` bounds without a `verificationCache`: a
catalog cannot name a machine directory, so the provider remembers verified pieces in `piece-state` beside its
identity file. Flash’s large piece index is loaded when a provider needs it. A custody-enabled host checks
its cache, model directory and authorized peers before using the catalog’s immutable Hugging Face URL. A
standalone host checks its model directory first. The host verifies the byte count and SHA-256 digest and
retains the index beside the weights when writable. Asking a remote provider requires no index download.
The hosted file contains the piece map. Flash weight files still need a separate source.

One host has opened and answered with Flash-Next this way; that
[functional check](evidence/node-server-runs/README.md#flash-next-with-worker-gathering-2026-11-19) does not qualify public
serving.

### Explicit local source runtime

`--runtime-source-config /absolute/runtime.json` activates an operator-selected
Doppler checkout for native partition computation. It leaves the installed
package, browser delivery, archive pin and ordinary startup unchanged. This mode
requires `--contribute` and an explicit private `--room`. It rejects signed
Capsules, canonical execution, adapters, earning, whole-model execution,
`--share-files`, and `--cache-directory`. All required model files must be local;
there is no custody or peer-acquisition fallback in this mode.

```json
{
  "schema": "reploid.native-runtime-source/v1",
  "directory": "/absolute/doppler-checkout",
  "treeSha256": "<64 lowercase SHA-256 hex digits>",
  "gather": {
    "maxPartBytes": 2097152,
    "memoryBudgetBytes": 67108864,
    "concurrency": 4
  }
}
```

Compute the expected tree hash with `inspectNativeRuntimeSource(directory)` from
`server/native-runtime-source.js`, review the selected checkout, then record that
hash in the config outside the checkout. The inventory covers the complete tree
except `.git` and `node_modules`; internal links must target inventoried bytes.
Dependency, provider and model identities remain separate. Changing a source file
requires a new explicit expected hash and a new process; Node's cached modules
cannot be relabeled with a new disk-tree identity. The source is checked before import,
after import and before each partition preparation; this is local byte identity,
not protection against a concurrent privileged writer or release qualification.

Preparation, owner memory inspection and GPU shutdown use the same selected
runtime. Gather bounds are charged by Doppler's existing admission rules; they do
not increase the configured GPU budget. Generic loads retain complete-piece
verification, while exact-piece worker loads hash the complete owned output
before transfer. Startup and partition receipts identify the source tree and
worker policy separately from installed archive identity. Shader caches use that
source identity, so they cannot reuse an installed-archive cache key.

The synchronous partition acquisition receipt covers generic reads only. The
program's optional asynchronous `getGatherReceipt()` reports worker evidence
while no lease is outstanding and before closing. Neither receipt establishes
model correctness or a performance win. Model, transport and physical lifecycle
qualification must exercise this exact selected source separately.

## Paired connection diagnostics

In **Mesh**, open the desktop you paired and choose **Send test message**.
The browser sends a 32-byte random challenge over the authenticated WebRTC
channel. The current Node server logs `connection-echo-received` with the request
ID and challenge. The browser distinguishes local queueing, remote receipt, and
matching reply. Only the ICE-selected path can pass the Direct WebRTC or TURN
relay test. The selector checks the existing connection's path. Configure
relay-only ICE before connecting to require TURN. Echo works independently of the
model, file sharing, and credits.

## Expiring TURN configuration

Node servers default to the configured STUN-only transport. For networks
requiring relay, pass `--rtc-config-file /absolute/private/rtc.json`. This is an
operator-supplied credential **consumer**, not a credential issuer. An authorized
external producer must atomically replace the file before expiry. Use the
`reploid.pool.turn_credentials/v1` response shape with `expiresAt` and `rtcConfig`
(`iceTransportPolicy: "all"` or `"relay"`, and credential-bearing `iceServers`).

The file must be regular, owned by the current POSIX user, mode 0600, no final
symlink, at most 32 KiB, and valid for more than 60 additional seconds. It is
validated before provider startup and reread at negotiation and transport
heartbeat. Invalid/expired explicit configuration blocks new negotiations rather
than silently falling back to STUN. Existing healthy channels are retained when
a refresh fails. Keep the file outside the repository; credentials must never be
placed in command arguments or logs. Programmatic hosts can supply an async
`getRtcConfig` port directly to `createNativeParticipant`.

This option alone does not establish relay reachability or unattended credential
renewal. Qualify a forced-relay connection on the actual requester/provider pair.

### Native credential renewal

Run `node server/native-rtc-renewal-cli.js /absolute/private/rtc-state` as a
single supervised process. It uses the public Firebase anonymous authentication
flow and existing authorized TURN issuer, not administrator credentials. The
directory must be owned by the service user with mode 0700. Its identity refresh
token and `rtc.json` are mode 0600; keep both outside repositories and backups
intended for sharing. Point the participant at `--rtc-config-file
/absolute/private/rtc-state/rtc.json` only after initial renewal succeeds.

Renewal reuses its dedicated identity across restarts and runs every four minutes
or sooner for short expiry. Failed renewal retains the last validated file and
retries after 30 seconds; expired credentials still block new negotiations. A
revoked identity fails closed rather than silently creating another account.
Supervise one renewal process per state directory. Changing these files does not
retrofit a running participant that started without `--rtc-config-file`; restart
that participant in an idle service window. A renewal success is not a relay
connectivity or inference qualification.
