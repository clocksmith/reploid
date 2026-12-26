# Reploid

Reploid is a browser-first, self-organizing peer-to-peer network. Ask a peer to
run an open AI model, contribute compute, or store and share verified pieces of
model files. Reploid runs in exactly two forms: a browser tab and a Node server.
Either can request work or offer resources.

[Open Reploid](https://replo.id/) · [Intent](INTENT.md) · [Goals](GOALS.md) · [Glossary](docs/glossary.md)

## Quickstart: Browser Tab and Node Server

Ask a ready peer in a browser tab or through a Node server's CLI and OpenAI- and Anthropic-compatible HTTP API.
At [replo.id](https://replo.id/), review the model and recipient before sending.
**The executing peer can read your prompt.** You can stream the answer without
downloading weights.

On Node 22.13 or later, list the catalog and request a model.

```sh
npx reploid models
npx reploid ask 2b "How does a solar cell work?"
```

In a checkout, `@reploid/core/inference` separates route selection from sending input.
Supply a pinned model, execution requirements and an approval callback.

```js
import { createInferenceClient } from '@reploid/core/inference';

export async function ask({ baseUrl, token, model, execution, messages, approve }) {
  const client = createInferenceClient({ baseUrl, token });
  const plan = await client.prepare({ model, execution });
  return client.run({
    planId: plan.id,
    requestId: crypto.randomUUID(),
    input: { messages },
  }, { approve });
}
```

[Browser guide](docs/QUICK-START.md) · [Node setup](docs/native-participant.md) · [Inference API](packages/reploid/src/inference/index.js) · [HTTP handlers](server/inference-api.js) · [Client examples](tests/integration/inference-http.test.js) · [Confidentiality limits](docs/confidential-execution.md)

## Architecture: Two Forms, One Contract

Before sharing inputs with a peer, the requester checks the disclosure preview
against explicit grants for the recipients. A new route requires another check.
HTTPS and WebSocket signaling help peers connect. WebRTC data channels carry
peer traffic.

The core coordinates work without loading a model. An executing peer can
use `@reploid/engine-doppler` through `@reploid/core/engine` or dispatch a bounded
job to a handler. For completed fleet answers, the requester countersigns the
provider's signed receipt.

```mermaid
flowchart TB
    accTitle: Two-form peer and engine boundary
    S["Signaling and relay services<br/>HTTPS · WebSocket"]
    subgraph R["Requester · Browser tab or Node server"]
        H["Optional HTTP client"] -->|Request| P["Resolve route"]
        P -.-> A["Check recipient and grant"]
    end
    subgraph E["Executing peer · Browser tab or Node server"]
        C["@reploid/core"] --> D["Engine adapter"]
        C --> J["Job handler"]
    end
    S -.->|Peer discovery| P
    S -.->|Connection setup| C
    A -->|Approved input over WebRTC| C
    C -->|Streamed output and signed receipt| A
    A -->|HTTP event stream| H
```

[Mesh protocol](docs/open-mesh-architecture.md) · [Engine interface](packages/reploid/src/engine/index.js) · [Doppler adapter](packages/engine-doppler/) · [Job handlers](server/jobs/) · [Wire visibility](docs/wire-visibility.md)

## Verified Capabilities vs. Roadmap

<a id="how-a-model-is-stored-and-split"></a>

**Available today.** A whole model can run locally or on one remote peer
with plaintext inputs. Clients can reattach to a live stream of server-sent
events while the server retains the run. Restarting loses that handle.
Zero and X provide isolated agent research workspaces. Poolday searches a
bounded collection of published protein embeddings by exact flat similarity.

**Still open.** The [recorded three-stage run](https://github.com/clocksmith/reploid/blob/e543183bed54dfdf2b6e6139dd4c31c8686f47bd/artifacts/placement-c-envelope-20261015/README.md)
does not qualify general split inference. Confidential routes, audited
cross-operator credit settlement and interchangeable execution environments
for arbitrary workflows remain goals.

[Route table](docs/product-specification.md#5-contribution-and-execution) · [Retrieval scope](docs/poolday/receipt-backed-retrieval.md) · [Claim limits](docs/poolday/claims-and-nonclaims.md) · [Evidence index](docs/status/surface-claim-index.json)

## Documentation

Start with the product contract for network behavior. Check the workspace
rules before changing agent permissions. X extends Zero, so changes to the
shared core affect both workspaces.

[Product contract](docs/product-specification.md) · [Protocol index](docs/poolday/product-intent.md) · [Workspace rules](self/INTENT.md) · [Zero and X setup](docs/zero-x-quick-start.md) · [Contributing](AGENTS.md) · [MIT license](LICENSE)
