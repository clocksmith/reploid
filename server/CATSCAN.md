# CATSCAN: Hosted Services

Parent: [Reploid](../CATSCAN.md)

## Target
Bounded authenticated services and native participation, without browser authority.

## Authority
Owns HTTP, discovery, relay, composition and durable services. Ledger owns service credits/settlements; fleet owns non-cash credits; pool owns points; rewards owns issuance; payments owns purchases; Community Access owns funding pools; scheduler owns obligations. Earning composition connects them without changing authority.

## Scope
This directory.

## Contracts
Inputs: [proxy.js](proxy.js), [signaling](reploid-signaling.js), [admission](public-inference-guard.js), library public entries and [declared wire/host contracts](../scripts/server-library-imports.json) from `packages/reploid/src`, shared browser contracts and Poolday host/pool/config adapters. Product presentation/substrate execution are forbidden.
Outputs: bounded responses, accounting and delivery records.

## Invariants
- Auth/transport never prove model/scientific validity. Relay acknowledgement proves receipt, not acceptance.
- Inference requires auth, exact disclosure and accounting; unbilled execution is test-only. Trial reservations survive restarts without issuance.
- [`inference-api.js`](inference-api.js) serves the [inference API](../packages/reploid/src/inference/CATSCAN.md) over HTTP: runs belong to the authenticated caller, other browser origins are refused unless listed, and an unread run is cancelled.
- [`jobs/`](jobs/durable-jobs.js) holds durable signed jobs in a private SQLite file ([store](jobs/job-store.js)): `/v1/reploid/jobs/submit|read|cancel` through the inference API when a composer passes `jobs`, and `capabilities` then says `durableJobs`. A job is written as possibly sent before it is sent; a restart resends the same signed bytes, or only the cancellation; nothing is sent past the deadline. Its [Pack executor](jobs/pack-executor.js) signs as the requester with the shared Pack checks and the library requester, and accepts an ending only after checking it offline: the whole signed stream and the server's own acceptance for a completed job, the provider's signed cancellation after the kept updates, or its signed stop (it failed, was busy, restarted mid-run, or cancelled a job whose requester stayed away) replaying every kept update, which ends the job failed and settled. [`openDurablePackJobs`](jobs/compose.js) reaches providers on a bus, a connector, or a peer `room`: each attempt connects over native WebRTC with a ticket for the provider's current, signature-checked advert ([connector](jobs/operation-connect.js)), and a provider keeps a running job for one connection time while its requester reconnects, as a restarted server does. Each connection signals under its own ticket's hash and reads the relay only from its handshake on; it takes the advert that answers its own discovery request over ones the room replays, and moves its ticket to a newer advert (up to three times) until it is accepted, so a provider that restarts is reached again. [`tests/fixtures/durable-room-relay.js`](../tests/fixtures/durable-room-relay.js) runs a provider and this host on two machines through the hosted relay: a job completes, survives a host restart, and is cancelled. A Node Pack provider ([`openDurablePackProvider`](jobs/provider.js), the providing side, which answers in a peer room over native WebRTC with the same provider code a tab runs, now in `shared/pool/` with no Poolday import) keeps its signing identity and job journal in one owner-only folder ([provider state](jobs/provider-state.js)): the browser's journal code over [a SQLite stand-in for the IndexedDB it uses](jobs/sqlite-indexeddb.js), so a restarted provider is the same peer with the attempts it recorded. Computers that are `paired` use no room at all. The asker keeps [saved contacts](jobs/contacts.js), each a key id and one address, and [asks there](jobs/direct-connect.js) over plain HTTP: once for the provider's signed advert, once with its whole WebRTC offer. The [provider](jobs/direct-provider.js) answers only the requester ids it was given, takes each [signed request](jobs/direct-messages.js) once, and refuses before it keeps or opens anything. The offer and the answer are signed whole for one recipient, the answer names the request it answers, and a request names an advert of the running provider, so a captured one opens nothing later or elsewhere. [`checks/`](checks/check-host.js) answers and asks through the same [address](jobs/signed-http.js) and contacts. The [`reploid jobs`](jobs/jobs-command.js) command runs both sides between [paired computers](jobs/paired-computers.js); `acceptanceMode` in a job is the shared [acceptance policy](../shared/pool/operation-acceptance.js)'s. No HTTP entry passes `jobs` yet, so no deployment offers it.
- [`checks/`](checks/check-host.js) runs one commit's tests for paired computers: a signed question names a repository, commit and suite; the commands come only from the owner's [suites file](checks/suites.js). A question is admitted by signature before it reaches the journal, git or a process. One check runs at a time in [a process group](checks/process-group.js) that ends with the server. A pass needs [records](checks/gpu-receipt.cjs) from inside each named test of finished work on this computer's physical GPU ([verdict](checks/check-verdict.js)); unknown never passes. It is no sandbox, and it proves nothing about signed models.
- Fleet credits need bounded debt, same-owner consent, signed work, requester acknowledgement.
- Recovery binds account/device, input digest and signing identities without replacement inference. Journals omit prompts and preserve uncertainty; signed unmetered cleanup permits fixed terminal formulas only.
- Only `server/engine/` loads Doppler; other server code asks the [engine interface](../packages/reploid/src/engine/CATSCAN.md) for a capability.
- Doppler computes; native adapters own lifetime, files and settlement. Receipts retain opening/runtime/provider identities.
- File supply requires separate consent. Verify every piece/file hash; quarantine corruption and restart partials. Only pinned immutable model origins may supply missing bytes; never origin manifests.
- `/swarm` is bounded discovery, without relay/virtual peers. Origin is not authentication.

## Acceptance
Evidence: [native](../tests/unit/native-participant.test.js), [custody](../tests/unit/native-model-files.test.js), [HTTP](../tests/integration/text-api.test.js), [accounting](../tests/integration/text-accounting.test.js), [recovery](../tests/unit/generation-recovery.test.js), [discovery](../tests/integration/public-swarm-server.test.js), [boundaries](../tests/unit/layer-verification.test.js). Live providers/GPUs qualify separately.

## Uncharted surfaces
Shipped code described by fact only. Purpose: not yet stated by owner.
- [Daily](daily/http.js) (`npm run daily`, [serve-circles](daily/serve-circles.js)): `/api/today|auth/*|attempt|share` plus the `site/` pages, listening on 127.0.0.1 only. Auth: invite header, then email code, device key or host grant, held in a cookie session. Data: SQLite [store](daily/store.js) (guests, attempts, leaderboard).
- [Circles gateway](circles/http-gate.js): `/circle/redeem|owner|challenge|admit|chat|cancel|status|demo`. Auth: an authenticated peer, with paired owner for `/circle/owner`. Data: SQLite [invites](circles/invites.js), in-memory admission leases. No server entry mounts it; only tests use it.
- [Protected route](protected-route/evaluator-peer.js): research-only TCP [frame socket](protected-route/frame-socket.js) (default 127.0.0.1) between requester and evaluator peers. Auth: signed peer identity and advertisement; requesters refuse it unless their host enables it. Data: the key holder keeps the secret key in its own child process.
- [External brain](external-brain.js): `/api/external-brain/*`, only with `REPLOID_EXTERNAL_BRAIN=true`. Auth: loopback socket, same-origin, `X-Reploid-External-Brain: 1`. Data: in-memory request mailbox.
- [VFS storage](proxy-storage.js): `/api/vfs/status|backup|restore`. Auth: `requireServerAccess`. Data: JSON files in `vfs_backups/`, one per hashed access subject.
- [Provider proxies](proxy-providers.js): `/api/gemini|local|openai|anthropic|huggingface/*` use `requireServerAccess`; `/api/chat` uses the anonymous [admission](public-inference-guard.js) (off unless `REPLOID_PUBLIC_INFERENCE_ENABLED`). Data: rate/size quotas only, no ledger records.
- [Agent bridge](agent-bridge.js): `/agent-bridge` WebSocket; loopback only unless `REPLOID_AGENT_BRIDGE_LOCAL_ONLY=false`, which requires an access token. Data: in-memory agent registry.
- [Landing attribution](landing-attribution.js): `POST /api/landing-attribution` from `https://replo.id`, no auth, honours GPC/DNT. Data: a log line with the hashed campaign token.
- [proxy-app](proxy-app.js) `/api/gpu/status|logs` and `/api/ollama/models`. Auth: `requireServerAccess`. Data: GPU monitor logs read from disk; Ollama tags fetched from the local model endpoint.
- `requireServerAccess` admits loopback callers without a token unless `REPLOID_ALLOW_UNAUTHENTICATED_LOOPBACK=false`.

## Non-goals
Trustless compute or centralized browser evidence authority.

## Freedom
Preserve boundaries; pass acceptance.
