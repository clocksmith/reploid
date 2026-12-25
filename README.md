# Reploid

Reploid lets computers share GPU capacity to run open LLMs, in the same space as Petals and exo for distributed inference: a request can run on another participant's computer, or one model can be split across peers. Reploid runs in exactly two forms: a browser tab and a Node server.

Run an open model on a participating computer, or contribute your own compute and storage, in a browser tab or through a Node server's CLI and OpenAI- and Anthropic-compatible HTTP API, without downloading model weights on the requesting machine. Today, using open models usually means choosing between a centralized cloud API with opaque routing or downloading gigabytes of weights onto one machine large enough to hold the whole model alone.

Reploid turns participating computers into shared inference capacity. The [public route table](docs/product-specification.md#5-contribution-and-execution) distinguishes local solo, remote solo, local + peer split, and remote-only split. A physically checked remote-solo route lets the requester ask without downloading weights. One exact remote-only 2B route has been demonstrated publicly; split routes are not generally qualified. Serving computers can read the input they execute. [Quick start](docs/QUICK-START.md) · [Who can read what](docs/wire-visibility.md)

**[Try Reploid](https://replo.id/)** · [npm package](https://www.npmjs.com/package/reploid) · [CLI and local setup](#try-it) · [Contribute a computer](docs/native-participant.md) · [Verified evidence](#what-is-verified)

[Play Reploid Daily](https://reploid-daily.reploid.workers.dev/) to get the model to say today's target in five tries, then dare a friend to beat your word count.

<picture>
  <source media="(max-width: 640px)" srcset="docs/diagrams/readme-whole-model-mobile.svg">
  <img src="docs/diagrams/readme-whole-model.svg" alt="Reploid checks permission and waits for the peer to accept the request before sending the prompt. The peer can read it, runs the full model with Doppler and streams the answer back.">
</picture>

**Where it is going:** a mesh of your own computers that needs no cloud, and an open marketplace where any computer can offer its CPU, GPU, operating system and environment for inference, training, builds and tests on real hardware. Inference is what works today; the [ideal state](GOALS.md#ideal-state) says where each part stands.

## Try it

### Browser tab (zero weight downloads)

1. Open [replo.id](https://replo.id/), type, and press Send. Reploid joins the mesh and picks an available model automatically. Model, adapter, and computer choices are optional in **Answer on**.
2. The composer shows the computer type and model before you send. If your settings allow the selected peer, pressing Send is enough. A retry on a different computer requires fresh permission. The serving computer can read your prompt.
3. Watch the answer stream. You can stop a response. The [claim index](docs/status/surface-claim-index.json) and [fleet service](docs/fleet-service.md) distinguish cancellation, interruptions, and settlement evidence.

### Node server: command line (`npx reploid`)

The [published Reploid CLI](https://www.npmjs.com/package/reploid) includes an exact
[`dopplerx`](https://www.npmjs.com/package/dopplerx) dependency. A source checkout uses
its own [recorded runtime pin](shared/config/doppler-package.json).

Inspect available models, ask a ready peer directly without downloading weights, or serve a model from your own GPU:

```sh
npx reploid models
npx reploid ask "Explain speculative decoding in two sentences."
npx reploid ask 35b "The same, from a named model."
npx reploid serve
```

Without a model, `ask` uses the smallest model a ready provider serves and says which, and `serve` serves
the 0.8B, the smallest catalog model. Name a model (`npx reploid serve 2b --model-directory /path/to/weights`)
for any other.

### Node server: local workspace and HTTP API

From a repository checkout:

```sh
npm install
npm start
```

Open [http://localhost:8000](http://localhost:8000), or expose `/v1/chat/completions`, `/v1/responses`, and `/v1/messages` over an enrolled fleet requester (`server/fleet/text-api.js`). Running a model locally in your own browser requires WebGPU and local model files; requesting from a prepared peer requires only a connection to that peer. See the [testing guide](docs/TESTING.md) for verification checks.

Open the [web reader](https://replo.id/browse) to read public HTTPS pages directly in a tab. Sites must allow cross-origin browser reads. The [reader guide](examples/local-browser/README.md) covers the optional local inference connection for llama.cpp or a Connected Agent.

## What is verified

- **0.1.5 qualification, the last qualified release (`reploid@0.1.5` + `dopplerx@0.1.5`)**. The Doppler package in use now is pinned in [`shared/config/doppler-package.json`](shared/config/doppler-package.json); this qualification does not cover it. Results: Signed `/v1/chat/completions` and `/v1/responses` execution with `34`-token prefix-cache reuse, mid-stream cancellation (`0` unacknowledged tokens charged, `0` open holds), fresh Chromium conversation with `0` weight bytes downloaded, returning-provider cryptographic reconnect + replacement-machine consent gate, two-supplier verified WebRTC piece transfer (one 8 MiB sample per arm, `8.04x`, `57.07 MB/s`; not a throughput claim), and zero-downtime backend rollback checks (on the former Cloud Run backend; not re-run on the Cloudflare Worker). [0.1.5 qualification receipts](reports/release-015-qualification/README.md)
- **Physical mesh runs, scoped to the routes tested:** [Two-peer 2B split](reports/fleet-split/20261201/bee-orin-public-2b.json) · [Private Inkling 2 Mini adapter transfer and execution](docs/evidence/grounded-writer/README.md#suby-requests-from-jupiter). The adapter tied the base on the writing panel; this run did not test paid access.
- **Surface-by-surface claim ledger**: Use the [public claim index](docs/status/surface-claim-index.json) and [hash-verified historical evidence catalog](docs/evidence-catalog/README.md) as the canonical evidence entry points.

## Components

| I want to… | Start here |
| --- | --- |
| Work on chat, contribution, or the network view | [Product UI](apps/poolday), called Poolday internally |
| Preview or host the daily reverse-prompt game | [Daily game and circle setup](docs/daily-game.md) |
| Embed conversations or coordinate peers | [Reploid library](packages/reploid/src) |
| Load or execute a model | [Doppler](https://github.com/clocksmith/doppler) and [Reploid's runtime pin](shared/config/doppler-package.json) |
| Serve models or supply verified files from a desktop | [Node server guide](docs/native-participant.md) |
| Run hosting, service APIs, or accounting | [Server](server) and [product contract](docs/product-specification.md) |
| Explore the separate Zero and X agent workspaces | [Setup and routes](docs/zero-x-quick-start.md) |

### Component ownership

Reploid handles discovery, permissions, placement, verified piece custody, and accounting. Doppler executes the model on each participating GPU. The [technical architecture diagram](docs/open-mesh-architecture.md#component-ownership) follows a request across several stages.

## Long-term goal

Launch serves each request from one ready peer that holds the whole model. The north star beyond that, a confidential request split across independently operated peers, is defined in [GOALS.md](GOALS.md). Ordinary split routes are separate, and the one public demonstration does not qualify split routing generally; see the [route table](docs/product-specification.md#5-contribution-and-execution).

<picture>
  <source media="(max-width: 640px)" srcset="docs/diagrams/readme-architecture-mobile.svg">
  <img src="docs/diagrams/readme-architecture.svg" alt="Example split route with limited qualification. The requester checks permission for both peers. Peer A runs the first layers and sends activations and token context to B. B samples each token and A returns the text. Each peer reads its inputs.">
</picture>

## How a model is stored and split

A **piece** is a hash-verified portion of a model file. A machine can store and supply pieces without executing requests, and receivers pull verified pieces concurrently across multiple suppliers with bounded slot backpressure. A **stage** runs a contiguous range of model layers. On a split route, each stage keeps its own model state and forwards activations; the final stage samples the token that streams back to the requester.

One recorded three-stage route ran layers 0–7 in a browser and layers 8–23 in two Node server stages on a second machine, averaging about 1.05 seconds per token on a quiet link. [Placement measurements](https://github.com/clocksmith/reploid/blob/e543183bed54dfdf2b6e6139dd4c31c8686f47bd/artifacts/placement-c-envelope-20261015/README.md) · [Precision measurements](https://github.com/clocksmith/reploid/blob/e543183bed54dfdf2b6e6139dd4c31c8686f47bd/artifacts/precision-recovery-20261015/README.md)

## Lifecycle of one request

A contributor advertises a prepared model or stage. Reploid selects an eligible route, reserves capacity, and binds permission to that attempt's cryptographic recipients. A retry gets a new attempt and a new admission check. Completed, cancelled, and interrupted attempts keep their own work records. [Request flow and receipts](docs/glossary.md#2-one-request) · [Security and trust](docs/SECURITY.md)

## Credits and accounting

Configured fleet services can quote a request and reserve non-cash service credits. This ordinary exchange is executor-readable: the serving computer can read the request and its answer, the recipients are shown before anything is sent, and it is not confidential pooling. Settlement is bound to accepted terms and verified evidence, with distinct rules for completed, cancelled, and interrupted work. What counts as an independent trade, and the north star beyond launch, are defined in [GOALS.md](GOALS.md). A tested cancellation does not establish that every interruption route settles. Public token sales, cash payouts, and open marketplace settlement are not established features. [Product contract](docs/product-specification.md) · [Fleet service](docs/fleet-service.md) · [Goals](GOALS.md)

For direct payments between participants, `npm run payment` in a repository checkout (not the published `npx reploid` CLI) can quote jobs in USD, send native USDC and verify the finalized transfer through the recipient’s own Solana RPC. It has been rehearsed only on a local validator by one operator. [Wallet commands and earn-and-spend rehearsal](docs/solana-usdc-payments.md)

## Read next

[Documentation](docs/INDEX.md) · [Governance](GOVERNANCE.md) · [Hash-verified historical evidence](docs/evidence-catalog/README.md) · [Goals](GOALS.md) · [Contributing](AGENTS.md)

## License

[MIT](LICENSE).
