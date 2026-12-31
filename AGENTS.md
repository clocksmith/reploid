# Reploid Code Agent

The shared operating rules are the [Deco operating contract](https://github.com/clocksmith/ouroboros/blob/main/deco/AGENTS.md).
This file covers Reploid-specific commands and boundaries;
a standalone checkout does not require the Deco workspace.

**Prime Directive:** Build what the request needs. [Project goals](README.md#project-goals), [intent.json](intent.json) and `catscan.json` files ([component index](docs/component-index.json)) are references for ownership and contracts: look up the one for the surface you touch when it helps, not as a reading list before editing. See [DOPPLER](https://github.com/clocksmith/doppler) for the WebGPU inference engine.

## Product and component references

Journey acceptance lives in [docs/critical-user-journeys.json](docs/critical-user-journeys.json) (`npm run verify:journeys`). The private roadmap and the detailed validation register are `../ouroboros/docs/projects/reploid/roadmap.md` and `acceptance-register.md` beside it, in the deco workspace; never copy private roadmap, pricing, or business-plan content into this repository. Public product authority lives in [product-specification.json](docs/product-specification.json) and [open-mesh-architecture.json](docs/open-mesh-architecture.json).

Where each surface keeps its owner docs:

| Change | Relevant owner reference |
| --- | --- |
| Conversations, threads, attempts, grants | [`packages/reploid/src/chat/catscan.json`](packages/reploid/src/chat/catscan.json), [`docs/style-guide.json`](docs/style-guide.json#execution-and-lifecycle-code) |
| Discovery, placement, partitions, agent work | [`packages/reploid/catscan.json`](packages/reploid/catscan.json), [`packages/reploid/src/mesh/partitions/catscan.json`](packages/reploid/src/mesh/partitions/catscan.json), [`packages/reploid/src/mesh/jobs/catscan.json`](packages/reploid/src/mesh/jobs/catscan.json), [`docs/open-mesh-architecture.json`](docs/open-mesh-architecture.json) |
| Custody, transport, or peer delivery | [`packages/reploid/src/artifacts/custody/catscan.json`](packages/reploid/src/artifacts/custody/catscan.json), [`packages/reploid/src/transport/catscan.json`](packages/reploid/src/transport/catscan.json) |
| Zero / X design system (RD) | [`self/ui/catscan.json`](self/ui/catscan.json), [`docs/style-guide.json`](docs/style-guide.json#rd-design-system-zero-and-x) |
| Poolday product routes, UI, or CSS layers | [`apps/poolday/catscan.json`](apps/poolday/catscan.json); the imperative UI screens on every route: [`apps/poolday-ui/catscan.json`](apps/poolday-ui/catscan.json); framework-free projections: [`apps/poolday/ui/pool-home/catscan.json`](apps/poolday/ui/pool-home/catscan.json); [`docs/poolday-ui-architecture.json`](docs/poolday-ui-architecture.json), [`docs/style-guide.json`](docs/style-guide.json#poolday-design-system) |
| Poolday host composition, sessions, or earning | [`apps/poolday/host/catscan.json`](apps/poolday/host/catscan.json), [`apps/poolday/host/earning/catscan.json`](apps/poolday/host/earning/catscan.json) |
| Zero / X agent substrate, VFS, tools, or HITL | [`self/catscan.json`](self/catscan.json), [`self/blueprints/`](self/blueprints/), [`docs/rsi-improvement-episodes.json`](docs/rsi-improvement-episodes.json), [`docs/maverick-hunting.json`](docs/maverick-hunting.json) |
| Shared browser code or Doppler package pin | [`shared/catscan.json`](shared/catscan.json), [`shared/config/doppler-package.json`](shared/config/doppler-package.json), [`docs/ownership-inventory.json`](docs/ownership-inventory.json) |
| Node server: proxy, signaling, relay, or participant | [`server/catscan.json`](server/catscan.json), [`server/cloudflare/catscan.json`](server/cloudflare/catscan.json) |
| Contribution rewards | [`server/rewards/catscan.json`](server/rewards/catscan.json) |
| Documentation, symbols, or status claims | [`docs/README.md`](docs/README.md), [`docs/EMOJI.json`](docs/EMOJI.json), [`docs/status/surface-claim-index.json`](docs/status/surface-claim-index.json) |

## Surface and authority guardrails

- **Two forms:** Reploid runs as a browser tab or a Node server, nothing else ([intent.json](intent.json#invariants), owner 2026-12-18). Describe a command line, an HTTP API, a hosted service or an extension as a way into one of the two or a service they use; the [glossary](docs/glossary.json#the-two-forms) maps the names. `tests/unit/two-forms-docs.test.js` (CI) enforces it.
- **Distinct surfaces:** Poolday (`apps/poolday/`) and the Zero/X agent surfaces (`self/`) have separate authority; never merge them. One served URL tree overlays `self/`, `shared/`, and `apps/poolday/` (`npm run verify:ownership-inventory`).
- **X extends Zero:** X is a pure extension of Zero at its base (`spark`, "None: Zero core"): `/x` boots Zero's capsule (`self/zero/boot.js`) through [`self/host/boot-x.js`](self/host/boot-x.js) with Zero's exact tool surface (`CreateTool`), and loads the upgraded DI/kernel runtime only when an operator selects an upgrade above `spark` (`self/config/lab-upgrades.js`, `self/config/genesis-levels.json`) or reopens a pre-capsule legacy instance. [`docs/x/zero-extension.json`](docs/x/zero-extension.json) records only the two-file `/x` upgrade-selector adapter (`host/boot-x.js`, `config/lab-upgrade-levels.js`); `npm run verify:x-extension` (CI Smoke) fails on any new divergence or fixed one still recorded. X's journey registry inherits Zero's journeys by reference (`npm run verify:journeys`).
- **Model vs. orchestration:** Doppler defines partitions, tensors, numerical contracts, and model semantics; Reploid places eligible computation and orchestrates agents; Poolday transfers authorized data. Never duplicate model arithmetic in Reploid or substitute a different learned expert during scheduling.
- **Truthful claims:** Declare numerical tolerances, allocation budgets, and cancellation settlement; never promise universal determinism, immediate GPU termination, trustless compute, hardware attestation, or exactly-once relay delivery. A relay acknowledgement proves only recipient receipt of that relay record.
- **Public copy & routes:** Trace route files, boot profile, VFS seed, and rendered state when changing the UI. Preserve the requested product direction and trust claims; make routine UI implementation choices within that scope.
- **Zero / X operational discipline:** Diagnose Zero behavior from process parentage, provider status, VFS state, tool logs, and resume state. Zero/X runtime candidates pass through the Verification Worker sandbox before adoption and preserve Genesis Kernel rollback; ordinary repository edits follow the standard Git and test rules. Governed self-improvement (L0–L4) follows [intent.json](intent.json) and [rsi-improvement-episodes.json](docs/rsi-improvement-episodes.json); model or Arena scoring never grants activation permission.
- **Symbols:** Enforce [`docs/EMOJI.json`](docs/EMOJI.json); use only approved Unicode symbols, no emojis. `npm run verify:emoji` (CI) enforces it.
- **JavaScript / TypeScript only:** No Python or Go files, and no code that starts a Python or Go process; port to Node instead. WGSL through Doppler is fine. TypeScript and TSX are allowed in the UI and tooling (as required by [`docs/poolday-ui-architecture.json`](docs/poolday-ui-architecture.json)), while the published core retains JavaScript plus `.d.ts`. The only other language allowed is the Flutter app in `apps/mobile/`: its Dart code, pub manifests and Flutter-generated Swift, Kotlin, Gradle and bridging-header runner files, nowhere else. `npm run verify:js-only` (part of `npm run lint` and CI) enforces it.

## Poolday design system

Poolday UI code composes `@reploid/poolday-ui` components only. The layers, import rules and the
steps for adding a primitive are in [docs/poolday-ui-architecture.json](docs/poolday-ui-architecture.json).
Mesh opens first and Chat is one of its applications: see
[pages and navigation](docs/poolday-ui-architecture.json#pages-and-navigation). Inside Chat, the conversation comes
first and diagnostics on demand: see the [conversation UX contract](docs/poolday-ui-architecture.json#conversation-ux-contract).
The required `npm run lint` includes `verify:poolday-ui` (boundary and legacy UI guards,
artifacts and types), `verify:poolday-types` (host declarations) and `verify:pool:css` (the CSS layer
manifest and token references). Poolday UI changes also require the checks below.

- `npm run test:poolday-ui`: component and check tests.
- `npm run test:e2e:ui`: keyboard, focus and 320/390 px checks in headless Chromium with the GPU
  disabled (`tests/e2e/cuj-02-ask-and-models.spec.js`, a scripted executor, no model).

CI runs `npm run lint` (which includes `verify:poolday-ui` and `verify:rd:css`) and no browser.
Run the component tests and the browser checks locally for UI changes.

## Zero / X design system (RD)

Zero and X use RD, a separate design system: the bundle `self/styles/rd.css` (served at
`/styles/rd.css`), the components in `self/ui/rd-components.js` and the specimen at `/x/design`.
Zero and X never use `pool-*` classes or `--pool-*` tokens, and Poolday never imports RD.
Surface stylesheets under `self/` only arrange parts and read RD tokens; `self/styles/rd.json`
ratchets their remaining literals. `npm run verify:rd:css` (part of `npm run lint`, which CI
runs) checks the bundle, the surfaces and the boundary in both directions; the
layers and rules are in [docs/style-guide.json](docs/style-guide.json#rd-design-system-zero-and-x).

## Run and verify

- **Git delivery** follows the [workspace rule](https://github.com/clocksmith/ouroboros/blob/main/deco/AGENTS.md#git-delivery), settlement and ledger
  changes included. The checks below are Reploid's own.

- `npm start` starts the local application; `npm run start:signaling` starts the
  signaling server. See [README.md](README.md) for setup and local routes.
- **Install per checkout.** A new worktree has no `node_modules`: run `npm ci` in it (about
  6 s with a warm cache) and again when `package-lock.json` changes. Do not borrow another
  checkout's install. An install older than the lockfile is what makes `npm run lint` fail
  with React/JSX type errors and `verify:doppler-generation` fail on the wrong Doppler.

Match the check to the risk. Times are from one laptop.

| When | Run | Time |
| --- | --- | --- |
| Editing, once the behavior is ready to verify | The test file for the module you changed: `npx vitest run --config tests/vitest.config.js <test-file>` | 1-3 s a file |
| Before every push | `npm run lint`: ESLint, the new-module rules applied to your work against `origin/main` (uncommitted and untracked files included), JavaScript-only, and the design-system checks | 15 s |
| Before a push that changes served source or build inputs (including `apps/poolday-ui`, `packages/poolday-dom`, and `packages/poolday-ui`) | `npm run build`, and commit what it writes as its own commit. Recheck the bundles and inventories after rebasing onto `main` and regenerate them if a build input changed | 5-13 s |
| Before pushing to `main` | The contract checks for each behavior you changed (next table) and, for a page change, the journey for that surface under `tests/e2e/` | 1-5 s a row |
| Every push to `main` | The [Smoke workflow](.github/workflows/test.yml), one job: `npm run lint`, the Vitest files the next table names, `verify:browser-bundle:local`, `verify:layers` (layer rules and the count of private library imports, on the built tree), `verify:generated` (the other committed files that a script writes) and `verify:fleet-receipts`. No browser, Flutter or heavy suite: Reploid is an experiment (owner, 2026-12-11) | 3 min |
| Release, hardware work, or a change that justifies it | `npm test`, `npm run test:heavy`, `npm run test:e2e`, the physical controllers (`tests/fixtures/*-physical.js`, `tests/contracts/`), and `REPLOID_PRIVACY_NATIVE_RTC=1` for `tests/integration/privacy-native-webrtc.test.js` (native WebRTC processes) | not in CI |

These checks stay when their behavior changes; replace one only with a stronger test at the same boundary.

| Behavior | Checks |
| --- | --- |
| Privacy | `tests/unit/execution-privacy.test.js`, `auxiliary-privacy.test.js`, `privacy-controls.test.js`; `tests/integration/execution-privacy-routes.test.js`, `retrieval-privacy.test.js` |
| Authorization | `tests/unit/self-authorization.test.js`, `chat-thread-grants.test.js`, `conversation-remote-permission.test.js`, `ordered-partition-grants.test.js` |
| Cancellation | `tests/unit/chat-execution-lifecycle.test.js`, `native-complete-lifecycle.test.js`, `operation-participation-lifecycle.test.js`, `browser-library-cancellation.test.js` |
| Settlement | `npm run verify:fleet-receipts`; `tests/unit/settlement-*.test.js`, `credit-ledger.test.js`; `tests/integration/whole-model-signed-charge.test.js` |
| Model parity with Doppler | `npm run verify:doppler-generation`; `tests/unit/doppler-runtime-service.test.js`, `doppler-partition-contract.test.js` |
| Deployment compatibility | `npm run verify:library`, `verify:browser-bundle:local`, `package:hosting`; `tests/unit/pool-hash-compatibility.test.js`, `hosting-file-set.test.js` |
| Client API, the same on both forms and over HTTP | `tests/integration/client-api-contract.test.js`, `inference-http.test.js`, `zero-client-api.test.js` |
| Conversation journey | `tests/e2e/cuj-02-ask-and-models.spec.js` (scripted executor, real page) |
| Two forms: browser tab and Node server | `tests/unit/two-forms-docs.test.js` |

**What opens a GPU device.** Three things, and nothing else:

1. Anything under `tests/e2e/` or any script that launches a browser: `tests/playwright.config.js`
   starts Chromium with WebGPU enabled. The exception is `tests/playwright.ui.config.js`
   (`npm run test:e2e:ui`), which disables the GPU.
2. The physical controllers above: they load a real model on a real device.
3. A Node test that loads the `webgpu` package: `grep -rlE "import\('webgpu'\)|from 'webgpu'" server tests scripts`
   lists Reploid's entry points, and Doppler's Node provider loads the same package.
   `webgpu` is an optional dependency, so a checkout installed with
   `npm ci --omit=optional`, as CI installs, cannot open a device from Node. In a default
   install the whole `npm test` can; do not run it on a machine whose GPU someone is timing.

Other commands:

- `npm run verify:library-types` checks library declarations;
  `npm run verify:poolday-types` checks Poolday declarations.
- For a narrower regeneration than `npm run build`, use the matching `build:*` / `verify:*`
  script in `package.json`.
- `npm run verify:catscan` checks component-map links and inventory after
  component-map or boundary changes. `catscan:chain` is an optional lookup.

Edit [project goals](README.md#project-goals) in `ouroboros/deco/mesh/registry/goals/reploid.json`.
