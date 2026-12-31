# Reploid web reader

[Open the reader at replo.id/browse](https://replo.id/browse). The tab reads public HTTPS pages, extracts text and links, and keeps its own history. Localhost is optional and handles inference only.

## Try it in a tab

1. Keep the [WHATWG standards index](https://spec.whatwg.org/) in the address bar and select **Open page**.
2. Choose **Fetch** to read the [Fetch Standard](https://fetch.spec.whatwg.org/) on another host. On a phone, **Show links** jumps to the list.
3. Select **Back** to return without another network request. **Stop** interrupts a pending load or inference request. Opening a new address starts a new history.

No checkout, extension, model or site approval is required for manual reading. Each site receives a direct browser GET with its path and query. Use public addresses without sensitive parameters. The request omits cookies and the referrer. The reader never signs in, runs fetched scripts, submits a form, or sends a URL to a fetch service.

A page has to allow [cross-origin reads](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CORS). Use the final URL because the browser cannot check each intermediate redirect. If a read fails, **Open original in a new tab** is an ordinary browser link. That separate tab uses your normal browser settings and the reader has no control over it. IANA's domain index is an example of a site that failed the direct read in testing.

## Ask a local model

From a Reploid checkout with Node 22 or newer, install dependencies with `npm ci`. With a trusted [llama.cpp server](https://github.com/ggml-org/llama.cpp/tree/master/tools/server) already running on this computer, use its port. If the model needs a bearer key, set `REPLOID_LLAMA_KEY` in the bridge environment. The model key stays on the computer.

```sh
npm run browse -- --llama-port 18757
```

Open the **private replo.id link** printed in the terminal on the same computer. Only use a link from your own bridge. The tab removes the connection fragment from its address bar. Reopen the terminal link after a reload. Keep the key private until you end the bridge with Ctrl+C.

On the default standards index, ask this question.

> Open the Fetch standard. What is the goal of Fetch?

The browser may ask for [local network access](https://developer.chrome.com/blog/local-network-access) when you select **Ask**. The tab makes the page requests directly. The model chooses a link, then a passage from the resulting page. Compare the displayed addresses and use **Show in source** to check the quote. A real local Qwen2.5-1.5B-Instruct Q4_K_M chose Fetch from six links and selected the passage about unifying fetching across the web platform. A model can still pick the wrong link or an irrelevant passage.

<details>
<summary>Start llama.cpp on the CPU with a local GGUF</summary>

Set `MODEL` to the file and choose a free port. Wait until the server has loaded the model before asking.

```sh
(
  test -f "${MODEL:?set MODEL to the GGUF path}" || exit 1
  export REPLOID_LLAMA_KEY="$(node -p "require('node:crypto').randomBytes(32).toString('base64url')")"
  LLAMA_API_KEY="$REPLOID_LLAMA_KEY" llama-server -m "$MODEL" \
    --offline --host 127.0.0.1 --port 18757 --cors-origins localhost --no-webui \
    --device none --gpu-layers 0 --no-op-offload -t 4 -tb 4 -c 8192 -np 1 &
  model_pid=$!
  trap 'kill "$model_pid" 2>/dev/null || true' EXIT
  npm run browse -- --llama-port 18757
)
```

</details>

## Use a Connected Agent

```sh
npm run browse -- --connected
```

This starts the [Connected Agent mailbox](../../docs/x/external-brain.json#controller-contract) with a separate controller key. Connect your own responder. There is no automatic connection to a signed-in account or a mesh. A responder can forward anything it receives, so use only one you trust.

- Poll `GET /api/external-brain/requests` on the printed loopback origin. Use `Authorization: Bearer <controller key>` and `X-Reploid-External-Brain: 1` on controller requests.
- Inspect the question, title, link labels, destination hostnames and excerpts. The link tool appears only when links are available.
- Return matching IDs as JSON to `POST /api/external-brain/requests/<requestId>/respond`. Send a plain answer or propose one offered link. This example uses an illustrative ID.

```json
{
  "schema": "reploid.external-brain.response/v1",
  "sessionId": "<sessionId>",
  "requestId": "<requestId>",
  "content": "",
  "toolCalls": [{ "name": "Browse", "args": { "link": "1.2" } }]
}
```

A connected answer is labeled separately from a literal page quote. An unavailable responder produces a visible error. No other inference provider is called.

## Boundaries and limits

- The [tab](../../self/web-reader/app.js) starts with no page request. `npm run browse -- https://spec.whatwg.org/` simply prints the hosted link. Append `--single-site` to lock the reader to the starting origin. Cross-site links are enabled by default.
- The [reader](../../self/web-reader/pages.js) accepts direct HTTPS hostnames on the default port and rejects literal IPs, common local names and URL credentials. Browser networking controls DNS and network permissions. The reader asks for public address space where supported. There is no server-side DNS check.
- Each history allows 12 load attempts, including failures. Each page has a 12-second and 2 MB limit. HTML is parsed in an inert template. The tab displays up to 6,000 characters and 40 distinct links. Script-dependent pages may be incomplete.
- **Ask** creates a fresh [Zero agent](../../self/web-reader/reader.js) with one Browse tool. The tab ranks up to six link labels and six excerpts of at most 280 characters from the first 4,000 characters. It sends the relevant question, title, those choices, hostnames and opaque session and snapshot IDs. Page text itself can contain URLs or private information.
- The [inference bridge](server.js) binds to `127.0.0.1` on a random port. It accepts authenticated `POST /v1/decision` from `https://replo.id` for the configured provider. It has no navigation, page rendering or file serving endpoint. Keep it on loopback.
- The [tab validates the response](../../self/web-reader/decision.js) against the current snapshot. A local model may choose an offered link or passage, or decline. Only the tab resolves a choice to an address. There are at most five decisions and four link transitions per question, 30 decisions per bridge and 45 seconds per inference request. Stopping cannot retract data already sent.

## Verify locally

```sh
npx --no-install vitest run --config tests/vitest.config.js tests/integration/local-browser.test.js
npx --no-install playwright install chromium
REPLOID_UI_E2E_SPECS=cuj-06-tools-and-approvals.spec.js npm run test:e2e:ui -- --grep "local browser" --workers=1
```

The [browser tests](../../tests/e2e/local-browser.js) serve local checkout files at the hosted origin in an isolated Chromium context. They use controlled page fixtures, real loopback sockets, a scripted model and a test controller. Only the inference tests pre-grant browser local network permission in that context. The public example above is a separate live check.
