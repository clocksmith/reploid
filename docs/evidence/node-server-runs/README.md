# Node server runs

Dated runs of the [Node server](../../native-participant.md), newest first, as they were written at the time. Each says
what it did and did not show; none qualifies a release. Runs without a cloud are in
[independence runs](../independence-runs/README.md).

## First Chrome launch on Windows, 2026-12-26

The check runner set `LOCALAPPDATA` to a private path that did not yet exist.
On two Windows computers, all four first launches failed with that setup.
Creating the directory before checkout let all four fresh profiles open a
page. On one of those computers, Doppler `255bc4a7e`'s unchanged
`hyper-connection-rounding-browser` then passed in Chrome 159 with zero
mismatches in 771 branch and 3,084 inject comparisons. This isolated check was
unsigned. The signed suite result below still includes the launch failure and
the two skipped files on each AMD computer.

## The whole GPU suite, 2026-12-26

A browser asked three computers with one owner to run Doppler `255bc4a7e`.
Each ran the [same 78 files](../../examples/doppler-gpu-suites.json) with
Reploid `cf2130a5f` and the provider's `webgpu` 0.6.2. Each checked the
project's list before running `node tools/run-node-tests.js --suite gpu`.
The list included 55 native GPU tests, two browser tests and 21 reference or
selection tests. **Only macOS passed the whole suite.**

| System | Passed without skips | Reported skips | Failed |
| --- | ---: | ---: | ---: |
| Windows, Direct3D 12 | 75 | 2 | 1 |
| Linux, Vulkan | 75 | 2 | 1 |
| macOS, Metal | 78 | 0 | 0 |

Both AMD adapters reported subgroup sizes from 32 to 64. Two tests needed a
fixed size of 32 and skipped work on each machine. On Windows, Chrome exited
while launching `hyper-connection-rounding-browser`. On Linux,
`fused-matmul-q4-widetile-parity` reported about -0.25062 where it expected
0.02246 for the first output at M=4, N=257, K=256. All three machines reported
17,544 exact comparisons across the four batched Q4 kernels.

The first acknowledgment from each provider was deliberately dropped after
acceptance. The requester retried, the tab reloaded and the requester process
stopped during GPU work. The command line resumed the original run. Every
send to a given provider carried the same signed bytes, attempt and lease
epoch. Observers saw one workspace and one log per provider. Offline replay
against the original plan and logs confirmed the negative result. Reopening
the run in a browser returned the same report body.

In a separate Windows run at Doppler `26dbef272`, the command line started
the job and a browser resumed and cancelled it during GPU work. An outside
observer saw the tracked processes end before the signed cancellation and
the workspace absent on the next sample. The provider signed what it observed.
The signature identifies the provider. It cannot establish hardware integrity
or when the GPU stopped work already submitted.

## One commit on three computers, 2026-12-21

On 2026-12-21, between three computers with one owner, Reploid `6b50b615f`:

- **One commit passed on all three.** A Windows computer asked for Doppler `d40c43651`
  on itself (Direct3D 12), a Mac (Metal) and a Linux computer (Vulkan). Four GPU
  tests with known answers passed on each one's physical GPU, and the one signed
  report checks out with no network. The four were chosen after trying more on
  Windows: none needs the `shader-f16` feature. They are not Doppler's whole GPU
  suite. They used GPU modules already installed on each computer, not ones
  installed for the check.
- **It found real faults.** The run before that failed on Windows only, because
  Doppler's test launcher could not start a file there; that is fixed. Still open
  with that computer's Node module on Direct3D 12: it offers no `shader-f16`, some
  shaders do not compile, and one large test hung the GPU.
- **A cancel ends the work's processes.** On the Mac and on Linux, the asker left while
  the GPU was busy and the check went on. After `cancel`, readings from outside the
  check showed its processes and their use of the GPU gone before the signed answer.
  Linux was cancelled from another computer. On Windows the processes were seen to
  end; GPU use was not measured there. What became of work already submitted to a GPU
  is unknown.

## Signed jobs between two computers, 2026-12-21

The command is tested between processes with a synthetic model. On 2026-12-21 it also
ran between two computers: pairing, a signed job and its signed failure worked and the
provider opened its real GPU, but the model was refused there and no answer was
computed. A provider in a Chrome tab on the same computer as the asker was then tried:
pairing and the signed job worked, and the tab refused the model's first weight file for
the reason above. The job ended as failed, again with no answer.

The reason it names is in the guide, under
[Signed jobs between paired computers](../../native-participant.md#signed-jobs-between-paired-computers).

## Flash-Next with worker gathering, 2026-11-19

Checked on 2026-11-19 on one AMD host (Vulkan) with Qwen 3.8 Flash-Next in a private room, loopback signaling and
a connect-only requester over WebRTC using the Chat Completions adapter: the model opened in 6.3 to 7.0 s and
answered six requests, one of them with text identical to the earlier benchmark reference. That is a single-host
functional check with one requester, not qualification for public serving.

## The built package with an empty state folder, 2026-11-11

Checked: the built package
installs, and its three commands start through npm's links (help text and
argument expansion). On 2026-11-11 the package built from `65a2a7339`, run as
`reploid qwen-3-5-2b-q4k-ehaf16` (the 2B's name at the time) on one Linux x64 host (Intel integrated GPU,
Vulkan) with an empty state directory, filled the 2B from a public custody
supplier (919 verified pieces, 2,087,223,456 bytes, 504 s; no origin bytes),
became ready and answered one Chat Completions request through a separate
connect-only requester. That is a single-host functional check, not model
quality or throughput qualification.
