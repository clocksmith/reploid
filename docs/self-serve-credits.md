# Self-serve accounts and service credits

**Optional hosted self-serve; not qualified on replo.id.** The hosted mount is
off by default and replo.id does not run it: `https://replo.id/v1/fleet/client`
answered 404 when the two-person trade was prepared on 2026-11-26. Three things are
distinct:

| Surface | State |
| --- | --- |
| Public Ask on replo.id | Live. No account, no charge and no credits; the answering computer can read the prompt ([first visit](critical-user-journeys.md#the-public-page-bar)). |
| Configured charged route | An operator-run ledger with paired Node servers ([fleet service](fleet-service.md)). Exercised in tests and a one-operator rehearsal; no independent two-person trade has run on it yet. A two-person trade on this route does not show direct browser spending. |
| Hosted self-serve (this page) | Implemented and tested in one process; not deployed or qualified on replo.id. |

The flow below describes what the code does when an operator enables the mount.
Until a retained run passes on a deployed service, read it as a design, not a
live feature.

When enabled, a person opens replo.id, creates an account, pairs a computer with it by a code
shown in the browser, earns non-cash service credits when that computer answers
for other people, and spends them from the same account in the browser. This
page describes that flow, its abuse limits, what the hosted operator can and
cannot see, and how statements stay checkable.

It reuses the existing pieces. The non-cash ledger is the
[fleet credits service](fleet-service.md) (`server/fleet/credits.js`), run with
an open enrollment journal. The computer is the existing native fleet host
(`server/fleet/native-host.js`). The browser spends through the existing
paired-host bridge and Poolday's Mesh and Service credits views. Answers
run through [`@reploid/core/inference`](confidential-execution.md). Nothing here adds
a price, a balance rule or a settlement path, and credits have no cash value.

The exchange described here is executor-readable: the computer that answers
can read the request and the answer. The person sees which computers may
receive a request before sending it. It is not confidential pooling. Earning
on one account and spending from another under the same person shows the
mechanism only; [GOALS.md](../GOALS.md) defines what counts as an independent trade.

Source: [`server/fleet/self-serve.js`](../server/fleet/self-serve.js) (accounts
and pairing), [`invites.js`](../server/fleet/invites.js) (invite codes),
[`self-serve-http.js`](../server/fleet/self-serve-http.js)
(routes), [`self-serve-mount.js`](../server/fleet/self-serve-mount.js) (the
off-by-default hosted mount), [`join.js`](../server/fleet/join.js) (the
computer's side), [`fleet-account.js`](../apps/poolday/host/fleet-account.js)
and [`fleet-account-view.js`](../apps/poolday/ui/pool-home/fleet-account-view.js)
(the browser).

## The flow

1. **Local account key and creation.** Mesh › Account automatically
   generates a local ECDSA P-256 account root key in IndexedDB (`Account key
   XXXX-XXXX`) with zero email or third-party login. Each request sends a
   short-lived signed `Authorization: Reploid <proof>` (`30 s` TTL, single-use
   nonce). **Create account** makes one account for that key; asking again
   returns the same account. A new account needs an [invite code](#invite-codes)
   unless the operator has opened account creation. **Backup key** and **Restore
   an account key** export and import portable `reploid.account-key/v1` JSON
   bundles to move the same account across browsers or phones.
2. **Pair a computer.** **Pair a computer** shows a single-use code such as
   `7KQ2-M9XD` and the command for the computer that will serve:

   ```sh
   npx reploid join 7KQ2-M9XD
   ```

   The computer creates (or reuses) its Ed25519 key in `~/.reploid/fleet/`,
   claims the code with a signature from that key and prints the key's
   fingerprint. The browser shows the claiming computer's name and the same
   fingerprint. The person compares the two and chooses **Confirm computer**.
   Only then does the ledger enroll the key under the account. The computer
   then writes an owner-only host configuration (`~/.reploid/fleet/host.json`)
   with the hosted room, its room token and the service URL, downloads the
   model when it is missing, and serves until Ctrl+C. An interrupted download
   resumes. To start the same computer again:

   ```sh
   npx reploid join
   ```

   Models are kept at `~/.reploid/weights/<model id>`, shared with
   `npx reploid serve`. A service manager can run the written configuration with
   `npx reploid-fleet-host ~/.reploid/fleet/host.json`.

3. **Earn by serving.** The host joins the hosted room and serves the models
   the service credits, through the existing admission, signed receipts and
   settlement. Each answer it gives another account credits this account. The
   same computer asks other computers for its owner while it serves.
4. **Spend in the browser.** **Use for answers** connects the tab to the
   paired host's local bridge. The host gives its bridge secret once to the
   replo.id origin for the code it joined with, so nobody types a secret. The
   paired host's models appear under Your private computers. Before Send each
   answer states the most it can cost. The answer is charged to the same
   account, and the account line, recent activity and **Save statement**
   update as it settles.

Further computers pair the same way and share the account's balance. A
computer can be removed from the account; its key's later requests are refused
and its earlier signatures still verify.

### Browser contributors

A browser can earn these service credits itself. On **Mesh**, under
**Your account**, **Earn with this browser** enrolls the browser as a computer
on the account, with its own key made and kept in the browser profile. It uses
the pairing routes above: the browser makes the code, claims it with the
computer key, checks that the fingerprint the service reports is that key's,
and confirms with a signed ownership grant. Nothing is typed and no route is
added.

While the switch is on and the tab serves a model the ledger credits, the tab
opens a second connection in the account service's room under the enrolled
key. The ledger decides each request there from its reservation, output bound
and the requester's proven key, as it does for a native computer, and the tab
reports presence so other accounts are shown it. The public connection keeps
earning public-pool records only. One loaded model serves both connections,
one request at a time, and one tab per browser profile serves as the computer.

The tab must stay open with the model loaded. Turning the switch off keeps the
key, so turning it on again adds no second computer. Removing the browser
under **Paired computers** retires its key. Integration tests cover this path
with the real account service and ledger over in-memory connections
(`tests/integration/fleet-browser-computer.test.js`,
`tests/integration/work-swarm-earning.test.js`); no run between two separate
browsers on the hosted service is recorded. In the browser this account still
spends through a paired Node server.

## Routes

All routes are under one prefix, on the page's own server or on a separate
account service the hosted page names ([behind the ledger edge
Worker](#behind-the-ledger-edge-worker)). Session routes take a per-request
signed account root proof as `Authorization: Reploid <token>`.

| Route | Caller | Purpose |
| --- | --- | --- |
| `GET /v1/fleet/client` | anyone | Published settings: policy terms, starter debt, pairing lifetime, credited models, and whether a new account needs an invite (`accountCreation`) |
| `POST /v1/fleet/account`, `GET /v1/fleet/account` | session | Create or read the account: balance, held, debt limit, what can be spent, computers, open codes. Creating takes `{ "invite": "XXXX-XXXX" }` when invites are required |
| `POST /v1/fleet/pairings` | session | A new single-use code |
| `GET /v1/fleet/pairings/:id`, `POST …/confirm`, `POST …/cancel` | session | State and claimant fingerprint, confirmation, cancellation |
| `POST /v1/fleet/join`, `POST /v1/fleet/join/status` | computer, signed by its key | Claim a code; wait for confirmation and receive the room settings |
| `GET /v1/fleet/statement` | session | The account's statement |
| `POST /v1/fleet/computers/revoke` | session | Remove one computer key |
| `POST /v1/fleet` | enrolled key | The existing signed fleet operations: reserve, dispatch, admit, settle, recover, statement and placement |

## Accounts and the ledger

The ledger runs with `openEnrollment: true`. It starts with no operator
enrollment and appends each change to its `fleet_enrollment_log` table: a new
account with its first key, another key, a removed key or a changed debt limit.
Each record is checked as an operator enrollment file is checked: keys are
public only, a participant ID must derive from its key, and a key belongs to
exactly one account. Changes are applied one at a time, and the journal is
replayed in order on restart. A ledger opened with a fixed enrollment cannot
later switch to open enrollment, or back, without a migration.

An account is one ledger account. Its ID is random (`acct-…`), its public
label is `Reploid account XXXX`, and it is its own owner. Every paired computer
is a key on that account, so earning and spending share one balance and no
transfer between accounts exists. Self-dealing earns nothing: a computer cannot
be credited for serving its own account. The account table stores a SHA-256 of
the sign-in issuer and subject, never the provider's user ID.

One limit remains. Placement keeps one capacity observation per ledger account.
Two serving computers on one account therefore replace each other's
observations. Both can still request, and the most recent one is placed.

## Invite codes

Account creation is invite-only unless the configuration says
`"accountCreation": "open"`. A configuration without the setting is invite-only.

- An invite is a code in the pairing alphabet (40 random bits, `XXXX-XXXX`). It
  creates one account and expires after 14 days, or the `--days` it was made
  with. Only its SHA-256 is stored, so a code is shown once, when it is made.
- The operator makes codes on the ledger's own machine. No route makes or
  lists them:

  ```sh
  node server/fleet/invites.js /absolute/accounts.sqlite create --count 3 --days 7 --note "first testers"
  node server/fleet/invites.js /absolute/accounts.sqlite list
  node server/fleet/invites.js /absolute/accounts.sqlite revoke inv-1a2b3c4d
  ```

  The tool opens only the accounts file, so it runs beside the service. It
  refuses a path the service has not created. `list` shows each invite's ID,
  state and note, never its code; `revoke` withdraws an unused one.
- The code is spent in the same transaction that creates the account. A wrong
  code spends nothing and still counts against `accountsPerClientPerHour`; a
  missing or malformed one is refused without counting. An existing account never needs a code again.
- An invite limits who can open an account. It is not identity: whoever holds
  an unused code can use it, and the debt limits below still bound what any
  account can owe.
- Opening creation later is the one setting. Accounts, balances and the
  ledger's enrollment journal are untouched, and no migration is needed.

## Migrating a legacy account to a local root key

Existing accounts created under a legacy Firebase subject keep their account ID,
balance, enrolled computer keys and settlement history untouched in
`accounts.sqlite` and `credits.sqlite`, and stay inaccessible to root-key auth
until the operator explicitly rebinds each account:

1. The account holder opens **Mesh › Account** in their browser without
   creating a new account yet and reads the public **Account key ID**
   (`key:<24 hex chars>`). They send only that public key ID, never their
   private key backup file, and confirm the eight-character fingerprint out of
   band with the operator.
2. On the ledger machine, the operator lists existing accounts and rebinds the
   chosen account ID to that public key ID (updating only `self_serve_accounts.subject`):

   ```sh
   node server/fleet/migrate-account-key.js /absolute/accounts.sqlite list
   node server/fleet/migrate-account-key.js /absolute/accounts.sqlite rebind acct-xxxxxxxx key:0123456789abcdef01234567
   ```

3. `rebind` refuses unknown account IDs, malformed key IDs and key IDs already
   bound to another account. After rebinding, refreshing **Mesh › Account**
   recovers the original balance, computer keys and offline-verifiable statement
   immediately.

## Trust and abuse limits

Every account, including a fake one, can borrow up to its debt limit. These
limits bound that loss; they do not prevent fake accounts.

- **Starter debt.** A new account's debt limit is set by the operator's
  `starterDebt`. A root-key account that redeems a valid single-use invite code
  gets `starterDebt.verified`. An uninvited account in `open` mode gets
  `starterDebt.unverified`, normally 0, so it must earn before it can spend (and
  can redeem an invite code later to raise its limit once).
  Set neither above the policy's `maxDebt`, which caps every account. Nothing
  lowers a balance. How debt limits work, and what an omitted `maxDebt` means, is in
  [starter allowance](fleet-service.md#first-request-and-starter-allowance).
- **Network-wide debt cap.** `creditPolicy.maxTotalDebt` bounds what all
  accounts may owe together, counting holds as spent. A reservation that would
  exceed it is refused before anything is sent. This caps the loss to fake
  accounts at `maxTotalDebt` credits, whatever the number of accounts.
- **One account per sign-in subject.** Creating accounts is limited per network
  address (`accountsPerClientPerHour`, default 5).
- **Pairing codes.** Codes have 40 random bits in Crockford base32, last ten
  minutes and work once. Only their hash is stored. An account may hold three
  open codes, ten new codes an hour and eight computers. Claims are limited per
  network address (`claimsPerClientPerTenMinutes`, default 20), so guessing an
  open code is impractical. A claim enrolls nothing. The person must confirm
  the claiming key's fingerprint in the browser, so a code read over someone's
  shoulder or guessed pairs no computer unless the person confirms a
  fingerprint they did not see on their own computer.
- **Spending.** The ledger's existing limits apply to every account:
  `maxPendingPerComputer` unfinished answers, `maxOutputTokens` per answer, a
  hold of the full quote before disclosure, and claim-release windows. Signed
  fleet operations are also limited per network address
  (`fleetRequestsPerMinute`, default 600).
- **Not identity.** An account is a cryptographic root key, not a person. A
  computer key is an enrollment paired with a signed `reploid.account-computer-grant/v1`
  ownership grant, not hardware attestation. A copied key acts as its computer
  until it is removed. Invite codes and the global debt cap bound starter-credit
  exposure without requiring Google or any third-party identity provider.

## What the hosted operator can and cannot see

The operator runs the account service, the ledger, signaling and the relay.

The operator **can see**:

- each account's hashed sign-in subject, whether it is verified, its label,
  its computers' public keys, names and fingerprints, and the network address
  of each request;
- every reservation, settlement and balance, with each answer's model, output
  limit, token count, timing, the digest of its input and the signed receipts;
- the room token, and connection metadata on signaling and the relay (timing,
  sizes, participant IDs);
- the pairing codes it issues. Whoever controls replo.id's page can also claim
  a paired host's bridge secret with such a code. The page already acts for the
  person in the browser, so this adds no new reader.

The operator **cannot**:

- read prompts or answers. They travel between the requester's host and the
  provider over WebRTC (DTLS). The ledger receives an input digest and signed
  token counts. The provider that answers reads the content in plaintext, as
  in every [plaintext](confidential-execution.md#threat-model-per-protection-and-route)
  route;
- sign as a computer. Keys stay on the computer, and the service receives only
  public keys;
- move credits without signed evidence. Settlement needs the provider's and
  requester's signatures, so the statement check below fails for an invented
  charge or earning;
- see other people's balances through the API. In the hosted directory
  (`directory: 'own'`), `snapshot` returns only the caller's account, and
  `computers` lists only the caller's account and accounts serving now, under
  their public labels.

The operator can refuse service, withhold settlement, drop a request or enroll
a key it controls into an account. The account view and its statement list
every key and every enrollment change, so a key nobody paired is visible.

## Statements and replay

`GET /v1/fleet/statement`, **Save statement** in Your account, and the host's
existing `statement` command return one statement
(`reploid.fleet-credit-statement/v2`, per owner account; see
[fleet service](fleet-service.md#one-balance-per-owner-account)). It has every journal entry with its
accepted terms, outcome and complete signed evidence, the expired holds, the
policy, the account's debt limit and its enrollment journal. `computers` holds
only the accounts this one dealt with, not the whole enrollment. Another
account appears by its public label and keys, without the names its owner gave
its computers. A statement saved from an older service can still contain those
names. Check it offline, without trusting the operator:

```sh
node server/fleet/credit-statement.js /absolute/reploid-account-statement.json
```

`verifyCreditStatement` recomputes the balance from receipts, acknowledgments
and cleanup proofs against the keys in `computers`, and lists any entry whose
proof is missing or mismatched. Pin your own keys with `participantIds`
(the fingerprints in Your account are the first eight hexadecimal characters of
each participant ID), so a statement that substitutes an account's keys fails.
Split answers additionally replay from the participants' own records alone
([settlement replay](settlement-replay.md)). The ledger can prove what it
settled, not that it settled everything: work it never recorded cannot appear
in a statement, and either side can keep its own receipts to compare.

## Operating the hosted service

Off unless `REPLOID_FLEET_SELF_SERVE=enabled`. Then the application server
mounts `/v1/fleet` before its general body parser and reads:

| Setting | Value |
| --- | --- |
| `REPLOID_FLEET_SELF_SERVE_CONFIG` | absolute path of a `reploid.fleet-self-serve-config/v1` file |
| `REPLOID_FLEET_ROOM_TOKEN` | the hosted room token, at least 32 characters, from a secret |
| `REPLOID_FLEET_TEST_SIGN_IN=enabled` | loopback development and tests only; refused in production |
| `REPLOID_HTTP_HOST` | the one address the application server listens on; `127.0.0.1` [behind the ledger edge Worker](#behind-the-ledger-edge-worker). Outside Cloud Run the service refuses to start without it, and with `NODE_ENV=production` refuses any address but loopback |

```json
{
  "schema": "reploid.fleet-self-serve-config/v1",
  "databaseFile": "/mnt/fleet/credits.sqlite",
  "accountsFile": "/mnt/fleet/accounts.sqlite",
  "creditPolicy": { "schema": "reploid.service-credit-policy/v1", "version": "replo.id/1", "unit": "noncash-service-credit",
    "creditsPerOutputToken": 1, "maxDebt": 256, "maxTotalDebt": 100000, "maxOutputTokens": 256, "maxPendingPerComputer": 2,
    "maxClockSkewMs": 30000, "maxRequestMs": 300000, "allowSameOwner": false, "wholeModelTerminalCharge": 0,
    "wholeModelUnclaimedReleaseMs": 120000, "partitionUnclaimedReleaseMs": 120000 },
  "placementPolicy": { "maxMeasurementAgeMs": 86400000, "maxObservationAgeMs": 30000, "minResidencyMs": 60000,
    "maxRouteCandidates": 100, "queuedRequestsPerReplica": 2 },
  "models": [{ "id": "qwen-3-5-2b-q4k-ef16-af32", "identity": "sha256:eb2a48400c975389a4ed8a166228cdc0feeca8c56bc85f36604e26c18e303541" }],
  "network": { "serviceUrl": "https://replo.id/v1/fleet", "signalingUrl": "wss://<signaling host>/signal", "roomId": "reploid-swarm-fleet" },
  "starterDebt": { "verified": 256, "unverified": 0 },
  "accountCreation": "invite"
}
```

### Behind the ledger edge Worker

The account service can run on the operator's own machine and be reached
through the ledger edge Worker
([`ledger-edge-worker.js`](../server/fleet/ledger-edge-worker.js),
[`wrangler.ledger.jsonc`](../deploy/cloudflare/wrangler.ledger.jsonc)), which
forwards exactly the routes above over a tunnel with no public hostname. The
page then calls another origin, so three settings name each other:

| Where | Setting | Value in this repository |
| --- | --- | --- |
| Worker | `LEDGER_ROUTE` | `"disabled"`: every request is a 404 and nothing reaches the machine. The operator deploys it with `enabled` |
| Worker | `LEDGER_PAGE_ORIGINS` | `https://replo.id`: the only page origin given CORS on the account routes |
| Page | `fleetOrigin` in [`hosted-api.json`](../shared/config/hosted-api.json) | the ledger edge Worker's origin. Empty, the page asks its own server, which answers 404, so Your account stays hidden |
| Service configuration | `network.serviceUrl`, `network.pageOrigin` | the Worker's `/v1/fleet` URL and `https://replo.id` |

With `network.serviceUrl` on another origin than replo.id, the code's command
names it (`npx reploid join 7KQ2-M9XD --service https://…`), so nobody finds or
types an address. `network.pageOrigin` is what the paired computer trusts: it
joins signaling as that page and hands its bridge secret only to it.

The Worker passes the session proof to the service unread, sets
`X-Forwarded-For` from the edge-reported address and drops what the caller
sent. Run the service with `NODE_ENV=production` so it reads that address for
its per-network limits and refuses the test sign-in. Run it with
`REPLOID_HTTP_HOST=127.0.0.1` too: on every address, a caller on the machine's
own network would reach the account routes without the Worker, skip its rate
limits and name any address it likes in `X-Forwarded-For`. The service refuses
to start that way: without the setting, or in production with any address but
loopback. Root-key session proofs verify locally with standard WebCrypto and
require no Firebase Admin credentials.

Going live is the operator's decision at each of the
three places, and a retained run on the deployed revision still has to pass.

### Before the hosted flow can pass

- **Output bound.** A credited provider refuses to start without
  `generation.maxTokens` on its model entry. `join` now writes it on every model
  entry, from the service model's own bound when it names one and never above the
  policy's `maxOutputTokens` ([`join.js`](../server/fleet/join.js)). Before this
  change the entries had no bound and an enrolled host could not start as a
  credited provider.
- **Start serving.** `join` also writes `initialModel: 0` and
  `initialContribution: true`, so the host it prints the command for loads its
  first model and offers it on start. Before this, the host joined no room until
  a `select` command arrived on its standard input. Each model entry also names
  `provider: "doppler"`; without it the host stopped at load asking for hosted
  credentials. A model this release does not know has no pinned download: its
  folder must already hold the files, and starting without them names the folder.
- **Test the enrolled host, not only the pairing.** The integration test checks
  that every entry `join` writes passes the provider's start check. A qualifying
  run must start the enrolled host from the `host.json` that `join` wrote, serve a
  credited answer from it, and spend from the browser on a deployed service.

The numbers are an example, not a pricing decision. Both SQLite files must be
on a private local filesystem that survives restarts, with exactly one writer.
The policy and enrollment mode are frozen into the ledger; changing them needs
an explicit migration.

## Evidence

- Unit: [ledger journal, pairing codes, mount and sign-in checks](../tests/unit/fleet-self-serve.test.js),
  [browser account port and view](../tests/unit/fleet-account-view.test.js).
- Integration: [HTTP, `join`, earn, spend, statements, debt caps, removal,
  restart and rate limits](../tests/integration/fleet-self-serve.test.js), with the real ledger, signatures
  and settlement over loopback HTTP.
- Browser journey: [new account, pair, earn, spend, statement](../tests/e2e/cuj-07-credits-and-settlement.spec.js).
  The account service, ledger, `join` and browser bridge are real. The Node
  server behind the bridge is a fixture that returns fixed text.

- Real-model run, 2026-12-14, from the packaged application at `cbd896ff3`: two
  accounts, each with its own joined host, on one Mac, with the real page,
  ledger, signaling, WebRTC and 0.8B model. The first account was refused with
  nothing earned, earned by answering the second, then spent on an answer from
  it. A stop and a killed host mid-answer charged nothing; the killed host's hold
  stayed until it started again. Both exported statements verified offline.
  In an earlier run one host started without the model and downloaded it.
  Sign-in was the loopback test one. The run's script and logs are not retained.

This does not establish a trade between separate computers or networks, Google
sign-in, or a deployed service.
