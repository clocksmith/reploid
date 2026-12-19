# Reploid local browser

A Reploid Zero tab can follow public HTTPS links and redirects across websites without approval prompts. This is the default for manual navigation, a local model and a connected responder.

This is a checkout-only example. It runs at a separate address on your computer. The hosted app, your browser profile and other Reploid sessions have no automatic connection to it.

## Try it without a model

Use Node 22 or later. From the repository root, install the checkout dependencies and the Playwright Chromium build once.

```sh
npm ci
npx --no-install playwright install chromium
```

Start a session with a public HTTPS URL you are comfortable disclosing. Avoid private paths, signed links and credentials.

```sh
npm run browse -- https://www.iana.org/domains
```

Open the private address printed in the terminal **on this computer**. Choose **Open page**, then **Reserved Domains**, then **RFC 2606**. IANA redirects the last link to the RFC Editor. The tab shows the host beside each link and updates the address after redirects. Opening the tab alone makes no request to the site. **Back** uses the in-memory page history. **Stop** cancels the current action. Ctrl+C in the terminal ends the host session and discards its history.

To stay on the exact starting origin, add `--single-site` to any launch command. This hides links to other sites and blocks redirects that leave the starting origin.

```sh
npm run browse -- https://www.iana.org/domains --single-site
```

Keep the printed link private. It grants access to this session until the host exits. The tab removes the key from its address bar on load. Reopen the terminal link after a reload. Keep the server on loopback and avoid tunnels or port forwarding.

## Ask a local model

With a trusted [llama.cpp server](https://github.com/ggml-org/llama.cpp/tree/master/tools/server) already running on this computer, supply its port. Set `REPLOID_LLAMA_KEY` in the host environment if the model requires a bearer key. The tab never receives that key.

```sh
npm run browse -- https://www.iana.org/domains --llama-port 18757
```

For a self-contained CPU run with an installed `llama-server` and a local GGUF, set `MODEL` to the file and run the following in a shell. Use a free port. Wait for the model to finish loading before asking.

```sh
(
  test -f "${MODEL:?set MODEL to the GGUF path}" || exit 1
  export REPLOID_LLAMA_KEY="$(node -p "require('node:crypto').randomBytes(32).toString('base64url')")"
  LLAMA_API_KEY="$REPLOID_LLAMA_KEY" llama-server -m "$MODEL" \
    --offline --host 127.0.0.1 --port 18757 --cors-origins localhost --no-webui \
    --device none --gpu-layers 0 --no-op-offload -t 4 -tb 4 -c 8192 -np 1 &
  model_pid=$!
  trap 'kill "$model_pid" 2>/dev/null || true' EXIT
  npm run browse -- https://www.iana.org/domains --llama-port 18757
)
```

In **Ask Reploid to read or follow links**, try this two-step question from the domain index.

> Follow the Reserved Domains link. Which two RFCs are listed under Example domains?

The live development run with Qwen2.5-1.5B-Instruct Q4_K_M reached [IANA's reserved domains page](https://www.iana.org/domains/reserved) in two page loads and selected the passage containing RFC 2606 and RFC 6761. **Show in source** highlights the exact excerpt. Treat the selection as a suggestion. In another run the same model reached the DNS root zone page but selected a DNSSEC passage for a question about the contents of the root zone.

On the Reserved Domains page, try a cross-site question.

> Open RFC 2606. What is the title of RFC 2606?

The local model followed the redirect and selected the [RFC Editor passage](https://www.rfc-editor.org/info/rfc2606/) containing *Reserved Top Level DNS Names*. No site approval was requested.

Each question starts at the currently displayed page with a fresh transcript. The host recognizes leading sentences beginning with `Open`, `Visit`, `Go to` or `Follow` as navigation instructions. It ranks candidates by phrase and word overlap, then gives the model up to six links with destination hostnames and six passage previews. The model can select an offered action or decline. The host constructs the tool call or copies the passage directly from the page. The model endpoint must support the llama.cpp JSON schema response format.

## Connect an operator-selected responder

```sh
npm run browse -- https://www.iana.org/domains --connected
```

This starts the [Connected Agent mailbox](../../docs/x/external-brain.md#controller-contract) with a separate controller key. A responder must be explicitly connected. This example ships no connector to a signed-in ChatGPT or Gemini account or to Deco. A responder can forward everything it receives, so use only one you trust.

- Use the printed loopback origin without the fragment. Send `Authorization: Bearer <controller key>` and `X-Reploid-External-Brain: 1` on controller requests.
- Poll `GET /api/external-brain/requests`. The pending request includes a question, page URLs, page excerpts and the available tool schema.
- Return the matching request and session IDs to `POST /api/external-brain/requests/<requestId>/respond` as JSON. Return text or propose one `Browse` call using a link ID from the latest tool result. The ID below is illustrative.

```json
{
  "schema": "reploid.external-brain.response/v1",
  "sessionId": "<sessionId>",
  "requestId": "<requestId>",
  "content": "",
  "toolCalls": [{ "name": "Browse", "args": { "link": "1.2" } }]
}
```

The browser checks each proposal, and the host resolves the current ID independently. Connected Agent answers are labeled separately because the responder can supply free text. The [test responder](../../tests/e2e/local-browser.js) exercises a full exchange and cancellation without an external account.

## Boundaries

- The operator chooses a starting page. In **Public web** mode any reachable public HTTPS site can receive requests via links and redirects. Each site sees the host's request, including the requested path and query. Only start a session with URLs you are comfortable sharing.
- Reploid's [page fetcher](../../server/search/page-fetch.js) checks every hop before making a request. The reader requires a public DNS name on the default HTTPS port, rejects credentials in URLs and blocks private network addresses. It sends GET without the user's cookies or the local model key and caps bytes, time and redirects.
- Chromium renders only the fetched bytes in a fresh offline context. Page scripts, downloads, subresources and service workers are disabled. Dynamic sites can appear incomplete. There is no login, form submission, arbitrary URL tool or execution of model-written JavaScript.
- The reader shows up to 6,000 characters and 40 distinct labeled links per page. Agent context uses the first 4,000 characters. Failed loads count toward 12 attempts per host session. Each question allows at most four further link choices and five decisions. The llama.cpp mode allows 30 decision requests per session.
- The tab uses the [Zero engine](../../self/zero/agent.js) and a single [Browse extension](site/reader.js). The local server owns navigation history. The browser and controller grants are separate. Stopping cannot retract text already sent to a site or responder.

## Repeat the offline checks

```sh
npx --no-install vitest run --config tests/vitest.config.js tests/integration/local-browser.test.js
REPLOID_UI_E2E_SPECS=cuj-06-tools-and-approvals.spec.js npm run test:e2e:ui -- --grep "local browser" --workers=1
```

The four browser tests cover cross-site navigation, optional single-site mode, a scripted Connected Agent and a loopback model stub. They require no model, paid account or live website.
