# CATSCAN: Cloudflare Discovery and TURN

Parent: [Hosted Services](../CATSCAN.md)

## Target
Provide bounded public/private peer discovery and authenticated temporary TURN credentials.

## Authority
Owns the Cloudflare adapter over the [shared signaling core](../swarm-protocol.js) and credential issuance. Does not execute models or grant conversation, custody, compute, or improvement permission.

## Scope
This subtree; browser workspace and Firebase records remain with their existing owners.
[`api/`](api/index.js) is the `reploid-api` Worker (the Cloud Run backend). Its one coordinator object keeps every document in one SQLite table, and Durable Object storage counts each row a query reads against a daily cap (the free tier's cap took the API down on 2026-12-21). Room relay polls therefore read through the `(roomId, relaySequence)` and `(roomId, createdAt)` indexes in [`sqlite-firestore.js`](api/sqlite-firestore.js), so a caught-up poll reads no rows; [the store tests](../../tests/unit/cloudflare-sqlite-firestore.test.js) count the rows read and check the plans. A new hot query needs its own index. Each peer room's relay (`/pool/peer/rooms/<room>/messages|summary`, in every form Express accepts) runs instead in a `PeerRoom` object of its own, with the peer-room routes alone over that room's store, so rooms share no object; without the `PEER_ROOMS` binding they fall back to the coordinator. [`peer-room-routing.js`](api/peer-room-routing.js) picks the object and refuses room ids no store could hold. A room object's alarm runs only while it holds records, so an idle room costs nothing. Rate limits there count per room. The room index (`/pool/peer/rooms`) stays on the coordinator and no longer sees these rooms; no page reads it.

Each room object also serves `/pool/peer/rooms/<room>/socket`, a hibernating WebSocket that only sends a hint (`relay-wake`, with the new message's sequence and sender) for each accepted message; clients read the message list on a hint and otherwise poll every 5 s, or every second for ten seconds after sending something that is answered (not adverts or acknowledgements) ([`shared/pool/peer-room-wake.js`](../../shared/pool/peer-room-wake.js)). A hint is not delivery and may be lost: the list stays the record. A room accepts 64 sockets, 8 from one address; a socket that sends anything is closed. In a local run with no account, the three durable journeys took 1.7 s each with hints against 4.7 to 6.4 s polling, and an idle provider, advertising every ten seconds, read the room 19 times a minute against 59.

Moving rooms between the two keeps clients' cursors: relay sequences in both start at the time in microseconds. `npm run deploy:api-cloudflare` sets `PEER_ROOMS_DRAIN_UNTIL` ten minutes past each deploy, beyond the messages' two-minute lifetime: until then a room's object first merges in the room's unexpired messages from the coordinator, once for each deploy's window, and goes on with what it has if the coordinator cannot answer. Roll back by removing the `PEER_ROOMS` binding and keeping the class and the sequence floor; messages pending in a room object at that moment are not carried back, and messages sent to the coordinator meanwhile are merged in when the binding returns. Reverting to code without the floor would leave open clients behind until they reload.
[`/admin/inventory|export|import`](api/migration.js) (purpose: not yet stated by owner): exists only while the `MIGRATION_TOKEN` secret is set, else 404; requires that token; reads and writes the SQLite-held Firestore document stores.

[`web/`](web/site.js) is `reploid-web` ([config](../../deploy/cloudflare/wrangler.web.jsonc)), not deployed: the public site from Cloudflare alone, with the page and its API on one origin. It serves the same packaged folder Firebase Hosting serves with firebase.json's redirects, folder index pages, rewrites and headers ([`hosting-routes.js`](web/hosting-routes.js)), and passes `/pool`, `/api` and `/change-control`, the room sockets included, to `reploid-api`, and `/v1/fleet` to `reploid-ledger`, through service bindings: a request whose `Origin` is another site is refused with 403 before either (WebSockets and simple POSTs have no preflight). A same-origin one keeps its `Origin` on an origin listed in `shared/config/hosted-api.json`, such as replo.id, whose landing attribution and fleet CORS read it, and goes on without it elsewhere, since a page on an unlisted origin calls its own origin. The Cloudflare API's landing attribution takes replo.id's request both cross-site (the API's own hostname, today) and same-origin (behind this Worker). [`deploy-web.js`](../../scripts/cloudflare/deploy-web.js) packages the site, writes `/build.json`, checks it on the releasing computer and only then publishes. Before it can serve replo.id it still needs a custom-domain route and the page calling its own origin there instead of the API's hostname (`apiOrigin` and `fleetOrigin` in `shared/config/hosted-api.json`). Firebase sign-in is unchanged. With no API bound, the pages still load and their smoke passes with `--without-pool`.

## Contracts
Inputs: [bootstrap policy](../../shared/config/swarm-bootstrap.json), signed Reploid device-root relay proofs, Firebase identity tokens, private namespace capabilities.
Outputs: existing signaling envelopes and expiring RTC configuration.

## Invariants
- Each namespace has an independent hibernating room object; admission leases enforce shared bounded capacity, not message routing.
- Exact hosted origins or explicitly allowed HTTP(S) loopback origins on any port, active membership, scoped capabilities, frame/rate limits and expiry precede signaling.
- Private capability hashes survive object eviction and empty rooms.
- No application relay, virtual peer, model execution or automatic contribution.
- Credentials require either a verified short-lived, single-use, audience-bound signed Reploid device-root proof (enrolled allowlist on `/rtc-config/enrolled`; bounded public admission on `/rtc-config`) or a verified Firebase token with issuer, audience, signature and time claims; secrets never reach clients or logs.
- Failure is explicit. Existing Google endpoints remain available for operator rollback, not silent fallback.

## Acceptance
- Evidence: [runtime tests](../../tests/cloudflare/swarm.spec.js) cover admission, hibernation state, isolation, expiry, credential validation and failures; [API tests](../../tests/cloudflare/api.spec.js) for `api/`.
- Production qualification separately requires automatic app discovery, forced TURN data channels, persistence and disconnect evidence.

## Non-goals
Unlimited overlay, trustless compute, replacing Firebase records, or qualification of inference/layer splitting.

## Freedom
Preserve these boundaries and qualify changes against the prior deployment.
