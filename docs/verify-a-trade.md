# Verify a trade

A trade here is one split answer: a requester asked for an answer, several
computers each computed part of it, the requester was debited and each stage was
credited. This page lets someone outside the project check a published trade
receipt without trusting whoever ran the ledger.

Two things to hold on to before reading a result.

- **These trades are executor-readable.** On the ordinary routes checked here,
  each serving computer can read what it is sent; the requester is shown the
  recipients before anything leaves. A verified charge says nothing about
  confidentiality, and this is not confidential pooling.
- **Record who administered each machine.** The owner can qualify the private
  engineering path on four physical computers. A claim of independent human
  participation also requires a separately operated contributor and a verifier
  independent of the traders and ledger operator. The [owned fleet run](#run-the-four-owner-operated-computers)
  covers the first qualification.

## Four separate claims

"Verified" means four different things. Report each one on its own; a pass on
one says nothing about another.

| Claim | What establishes it | What does not |
| --- | --- | --- |
| **Signature valid** | Each record verifies against the key it carries | Anything about who holds the key |
| **Operator identified** | Each key is tied to a known, distinct human operator by evidence outside the records (who ran which machine, confirmed by that person) | A signature, a participant ID, an account name, or the publisher saying so |
| **Arithmetic replayed** | Both replays recompute the debit and every payout from the signed records and agree with the stated amounts | The ledger's own totals; a stated amount nobody recomputed |
| **Hold release signed** | The coordinator's signed statement, checked with `--coordinator-key` against a coordinator public key the verifier pinned independently: fetched, and matched with `--coordinator-fingerprint` against the fingerprint the operator published outside the service ([how](#the-ledger-operator-publish-the-coordinator-key)) | A statement checked only against the key the file carries; an unsigned "0 held"; a publisher-supplied grouping of stages onto the requester's account |

The command prints `Hold release verified in N of M` and counts an attempt only
under a key you supplied. An unsigned "0 held" and a stage placed on the
requester's own account by the publisher's grouping are never counted as
verified; the command names them as the publisher's statement.

To run one yourselves, two people on two machines, start at
[Run a trade between two people](#run-a-trade-between-two-people).

## What you need

- Node 22 or later. No npm packages, no keys, no account and no network.
- A copy of this repository at the commit the trade names, or later.
- The trade's receipt directory. It holds `receipt.json`, either a Stage 1
  receipt or the `{ receipt, verdict }` file that `scripts/stage1/run.js` writes.
  The public credit policy is inside it (`settlementReplay.policy` of each
  attempt); for an older receipt that lacks it, put the published policy beside
  it as `policy.json`.

## Run it

```sh
node scripts/settlement/verify-trade.js /path/to/receipt-directory
```

Each attempt in the receipt that carries signed settlement records (`split`,
`cancel` and `drop` in a Stage 1 receipt) gets one line, `PASS` or `FAIL`, with
its outcome, debit, payouts per stage key, the policy digest and the
unfinished-answer terms the requester signed. The command exits 0 only when every
attempt passes. `--json` prints the full verdict; `--at ISO_TIME` replays as of
another instant (an attempt still inside its release window is not final yet).

### A package for someone without the repository

`scripts/settlement/outsider-package.js` puts one or more receipts, this
verifier and every file it imports (copied from one commit), the result each
receipt gives now, and one command into a single folder:

```sh
node scripts/settlement/outsider-package.js --manifest MANIFEST.json --out NEW_DIRECTORY
```

The person checking needs only Node. They run `node verify.mjs` in the folder.
It checks every file against `SHA256SUMS`, replays each receipt and compares the
result with `expected.json`. Its `README.md` lists the expected output and the
commit the verifier was copied from. `node verify.mjs --verifier REPLOID` runs
the same check with their own clone instead.

### A whole-model answer

An ordinary answer from one computer has the same check. The requester's host
returns one request's signed records with the ledger's own record of it
(`tradeRecords` on the paired host, `POST /trade` on its browser bridge; the
ledger part is the signed `trace` operation). The records are read from the
host's disk ([Where the records are kept](#where-the-records-are-kept)), so a
restart does not lose them. Save that object as
`receipt.json` in an empty directory and run the command above on it. Its
`label` is `signed-records` when the requester holds its terms, the provider's
acceptance and closing receipt, and its own acknowledgment or stop, and
`no-verifiable-receipt` otherwise, with what is missing; the second kind does
not verify. See [settlement-replay.md](settlement-replay.md#whole-model-operations).

## Records only

A receipt carries more than an outsider should be given: the answer text, the
output token IDs, a description of the work, and the coordinator ledger's own
charge, credits and journal. The signed records in it hold none of that, only
counts, times, keys, signatures and digests. A **records-only export** keeps
just them:

- the public credit policy;
- for each attempt, its signed records: the requester's terms (the quote: price,
  ceiling, maximum, each stage's weight), each stage's acceptance and payout
  account, the stage receipts and closes, the acknowledgments, any stop or
  stage fault;
- the published list of which key belongs to which account;
- the publisher's stated amounts: debit, each account's payout, forfeits and
  hold. Either the coordinator's signed statement
  ([settlement-replay.md](settlement-replay.md#the-coordinators-statement)), or,
  for a trade settled before that record existed, a plain unsigned statement
  taken from the receipt's ledger trace.

`scripts/settlement/records-export.js` makes one from a receipt and refuses any
member that is not a field of a signed record. Check one with:

```sh
node scripts/settlement/verify-records.js /path/to/trade.json
node scripts/settlement/verify-trade.js --records /path/to/trade.json   # the same
```

It does not need the ledger trace and does not use it. For each attempt it

1. replays the signed records with the second verifier
   (`scripts/settlement/independent/replay.js`), which gives the debit and
   each stage's payout;
2. recomputes each stage's share from the signed weights with its own
   arithmetic and requires every stage to be paid that share, or to have
   forfeited it, or to be on the requester's own account;
3. requires the debit, recomputed and stated, to be within the maximum the
   requester signed;
4. compares the stated debit, payouts and forfeits with the recomputed ones;
5. reports the hold: `signed by the coordinator` when the coordinator's
   statement is present, verifies and says the whole hold was released, and
   otherwise that the release is not proven. With
   `--coordinator-key KEY.json` the statement must be signed by that key, and
   a statement by any other key fails the check. Without it the line says the
   signing key is only the one the file carries.

`verify-records.js` and `independent/replay.js` import each other and Node
built-ins only. Neither imports the service's replay, signers or ledger. The
split arithmetic and the statement check in `verify-records.js` were written
by a session that had read the service's code, so only the replay itself is
the separately written part.

### The package for an outsider

```sh
node scripts/settlement/outsider-package.js --records-only --manifest MANIFEST.json --out NEW_DIRECTORY
```

`MANIFEST.json` is `{ "title": "...", "receipts": [{ "id", "label", "directory" }] }`;
`receipts` may be empty. The package holds each receipt as a records-only
export, the simulated failure cases under the current rules with the
coordinator's signed statement (cancellation, unattributed disconnect, provider
failure with a signed fault and silent; test keys, one machine, labelled as
simulated; `"simulated": false` leaves them out), those two verifier files,
`docs/settlement-replay.md` as `SPECIFICATION.md`, the expected result, a
README, `node verify.mjs`, and `node inputs.mjs`, which prints the numbers
each amount is worked out from for someone doing the arithmetic by hand. Without `--records-only` the builder still
writes the older package described above, which hands over whole receipts and
the service's own verifier files; use it only with someone who may see the
answer text and the ledger trace.

## Run the four owner-operated computers

The [completed four-host run](evidence/owned-fleet-ring/README.md) includes the eight signed exports, the verifier’s public key pin, and an offline replay command.

Use a new private directory on each host, a pinned checkout, Node 22.13 or newer, and installed `@roamhq/wrtc`, `ws`, and (for actual inference) `webgpu`. Restrict each state directory to its owner with POSIX mode 0700 or a Windows owner-only ACL. The coordinator uses its own empty directory on Mars. Keep the public ledger disabled. Each command below runs from the Reploid checkout. Uppercase arguments stand for absolute paths or leased port numbers.

1. On **each** host, run `node scripts/settlement/trade.js key --state STATE --name NAME`, using `mars`, `jupiter`, `suby` or `miles`. Copy only its public JSON output into `KEYS/NAME.json` on Mars.
2. On Mars, run `node scripts/settlement/owned-fleet.js setup --state CONTROL --keys KEYS --model MODEL_JSON --ledger-port P --signal-port S`. Supply a complete catalog model entry with the same manifest as all four providers' local weights. Save the printed fingerprint on the verifier before trading. For a separately labeled transport exercise, replace `--model MODEL_JSON` with `--scripted`. That path uses a dedicated fixture model and 3 test credits per leg; native mode defaults to a one-token ceiling. Set `--max-tokens 8` at setup to allow space for a short answer and its stop token. Later payers cap each request at their available earnings. Settlement charges the raw count the runtime actually reported, including sampled stop tokens.
3. Start `node server/fleet/service.js CONTROL/service.json` and `node server/reploid-signaling.js --host 127.0.0.1 --port S` on Mars. The service and signaling each listen on loopback. From Mars, forward them to each remote host with `ssh -N -o ExitOnForwardFailure=yes -R 127.0.0.1:P:127.0.0.1:P -R 127.0.0.1:S:127.0.0.1:S HOST`. WebRTC sends peer data over a separate direct route and requires reachable host candidates. Privately install `run.json`, `publication.json` and `room-token` into each participant's STATE. Retain participant and coordinator private keys on their originating hosts.
4. Run each leg in order: **Mars pays Jupiter, Jupiter pays Suby, Suby pays Miles, Miles pays Mars**. On the payee run `node scripts/settlement/owned-fleet.js serve --state STATE --name PAYEE --weights WEIGHT_DIR` (omit weights in scripted mode). On the payer run `node scripts/settlement/owned-fleet.js spend --state STATE --name PAYER --out RECEIPTS/PAYER.json`. Create the receipt directory first. The command waits for the expected signed provider identity, asks only that participant, saves the exact reservation's records and its countersigned generation receipt (`PAYER.json.completion.json`), and checks the debit, payout and released hold. Stop the isolated payee before moving on, by signal or by creating the empty file `STATE/stop-RUN_ID-PAYEE`. Keep a failed export and its reservation ID for diagnosis.
5. On a separate verifier machine place **only** the four exports and their four completion receipts, `run.json`, and the previously pinned `publication.json`. Run `node scripts/settlement/owned-fleet.js verify --state VERIFIER_STATE --receipts RECEIPTS --fingerprint PREPINNED_FP` and save stdout. The verifier fetches the public coordinator key through its private tunnel. Pass `--coordinator-key FILE` to replay offline with that previously fetched public key. Require four distinct settled reservations, the expected signed payer/payee per leg, matching debits and payouts, zero outstanding holds and conservation across all four final balances. A shorter answer can leave a previous earner with unspent credit.

Only Mars can borrow up to the initial ceiling. The other accounts have a zero debt limit and must earn before spending. Record which host ran each process, the checkout or source digest, the chosen runtime, and who controlled the keys. The receipt verifier can check signatures and arithmetic without ledger access. Physical machine placement and human custody require the run record. A scripted provider establishes transport and accounting with test work; a one-token native completion establishes execution, while model quality requires a separate test.

## Run a trade between two people

This is the charged route as it exists: the spender's page talks to the
spender's own native host, which holds the spender's key; that host asks the
earner's host over the mesh; a ledger service holds the credits. Three roles,
three different people. A fourth party runs the ledger and may be one of the
first two, which the result then has to say.

### Private first trade checklist

Use the ordinary whole-model route and non-cash service credits. Before
reserving credits, confirm the revision, people and keys in the private run
record. Keep the public ledger route disabled throughout. Its checked-in
[Worker configuration](../deploy/cloudflare/wrangler.ledger.jsonc) sets
`LEDGER_ROUTE` to `disabled`. Use an operator-run private fleet service and
leave public self-serve enrollment off. Opening either public route requires
a separate decision.

- [ ] **Revision.** In a clean clone, the spender, contributor, ledger
  operator and verifier each run the commands below and record the full SHA.
  The spender also serves the page from this revision with `npm start` and
  gives both host commands `--page-origin http://localhost:8000` when using
  the default port. Use Node 22.13 or newer. Install
  the locked dependencies with `npm ci` for the service, hosts and page.
  The records-only verifier needs only Node.

  ```sh
  trade_commit=787124d69ca5a3ca8db4c47fe174d66ce449fa7d
  git switch --detach "$trade_commit" && test "$(git rev-parse HEAD)" = "$trade_commit"
  git rev-parse HEAD
  ```

- [ ] **Spender and contributor.** Two different people confirm their own
  machines, distinct owner accounts and participant IDs. Each runs the
  `trade.js key` command below on their own machine and gives only its public
  enrollment entry to the operator. The contributor confirms access to the
  pinned weights. The spender confirms that their account can reserve the
  quoted maximum. Record which account earns and which spends. A claim that
  the same account spent earlier earnings also needs the earlier verified
  earning, its account ID and enough earned credit to fund the purchase.
- [ ] **Operator.** Record who operates the ledger and any overlap with the
  two traders. Enroll the two public keys under their confirmed accounts.
  Configure the credited model ID and manifest digest, credit policy and
  `coordinatorKeyFile` on the [private fleet service](fleet-service.md#running).
  Give each host its private service and signaling addresses, room token
  file and exact `model.json`. Pin the private CA with `--ca FILE` when
  applicable. Before the trade, give the verifier access to the signed
  coordinator publication via a dated, operator-controlled channel separate
  from the ledger and the receipt handoff. A private signed tag or controlled
  read-only archive can carry this public key material.
- [ ] **Verifier.** A third person, distinct from both traders and the ledger
  operator, confirms they can obtain the publication independently, fetch
  the coordinator public key over the private route and match its fingerprint.
  The verifier needs neither a participant signing key nor ledger database
  access. Keep participant keys, the coordinator private key, room token and
  pairing secret with their respective custodians.
- [ ] **Run and export.** Follow the [earner](#the-earner) and
  [spender](#the-spender) commands. Confirm the answering computer is ready
  and read its access disclosure and maximum charge before Send. Record the
  reservation ID and export the completed answer by that ID. Run Stop during
  streaming and silent provider loss as separate reservations using the
  [failure drills](#the-failure-drills). Keep each final records-only export.
- [ ] **Independent replay.** On their own machine the verifier runs the
  [outsider check](#the-outsider) for each final export using both coordinator
  flags. Save the verifier's own `--json` output and the SHA-256 of each input
  export. Require `ok: true` and `holdReleaseVerified` equal to the number of
  attempts. For the completed answer, match the positive debit and every
  account payout against the signed terms. For Stop and silent loss require
  zero debit and no payout. In each case require a coordinator-signed release
  with zero remaining. Record the verifier's identity and verdict privately.
  An incomplete export, an unverified release or a missing independent replay
  leaves the trade unqualified.

What each person needs: Node 22 or later, a clone of this repository at the
same commit with `npm ci`, and from whoever runs the ledger: its address, the
signaling address, the room name, the room token as a file only they can read,
and `model.json`, the exact model entry the ledger credits (its `id`, its
`identity`, which is the SHA-256 of the model's `manifest.json`, and
`generation.maxTokens`). The commands are in
[`scripts/settlement/trade.js`](../scripts/settlement/trade.js).

**Before the day, both people:** make a key and send its public part to the
ledger's operator, saying which account it belongs to.

```sh
node scripts/settlement/trade.js key --state "$HOME/.reploid/trade"
```

It prints public JSON only. The private key stays in
`~/.reploid/trade/identity.json`. The two keys must be enrolled under two
different accounts: a ledger refuses to credit a computer for serving its own
account.

### The ledger operator: publish the coordinator key

The outsider must learn the coordinator's key from somewhere that is neither
the ledger nor whoever hands them a trade. Make the key once, then print its
publication:

```sh
node server/fleet/coordinator-key.js create /absolute/coordinator-key.json
node scripts/settlement/trade.js coordinator-fingerprint --key /absolute/coordinator-key.json \
  --ledger https://LEDGER/v1/fleet > coordinator-publication.json
```

The second command writes the publication (JSON, public only) and prints the
coordinator ID, the fingerprint (eight groups of four hex digits, such as
`2396-9e47-ec92-c548-f11d-19b2-c067-079c`) and a DNS TXT value. The
publication holds the public key, its fingerprint, the ledger address, the
time and one sentence, signed by the coordinator key itself. The fingerprint is
the first 128 bits of the SHA-256 whose first 96 bits are the coordinator ID,
so the ID's 24 hex digits begin it. Post it before the trade, in at least one
place you control that the ledger does not serve:

1. **A public gist.** Its revision history dates it and names its owner, and
   any later edit shows as a new revision:

   ```sh
   gh gist create --public --desc "Reploid coordinator key of https://LEDGER" coordinator-publication.json
   ```

   Hand out the gist's address. The outsider downloads the raw file.
2. **A DNS TXT record** on a domain you control, named
   `_reploid-coordinator.DOMAIN`, holding the printed value
   (`reploid-coordinator=v1 id=peer:… fp=… date=YYYY-MM-DD`). The outsider
   reads it with `dig +short TXT _reploid-coordinator.DOMAIN`. DNS keeps no
   history, so the date is only the one in the value; use it alongside the
   gist, or alongside a signed tag (`git tag -s` with the publication as its
   message) in a public repository you own.

Run the command on the public part alone (`coordinator-key.js public`, or
what `GET /v1/fleet/coordinator` returns) and it prints the fingerprint and
signs nothing.

### The earner

Runs the model on their own machine, with their own key, and is paid into
their own account.

```sh
node scripts/settlement/trade.js earner --state "$HOME/.reploid/trade" \
  --service https://LEDGER/v1/fleet --signaling wss://SIGNALING/signaling \
  --room ROOM --room-token-file /absolute/room-token \
  --model /absolute/model.json --weights /absolute/model-directory
```

Before it starts anything it prints the key, the account the ledger will pay
(**check that it is yours**), and the ledger's coordinator key with its
fingerprint (**check that it is the published one**). If the ledger
does not know the key it prints the public entry again, starts nothing and
exits with status 3. Then it loads the model and serves. Leave it running.
Every charged request it serves leaves its own signed copies in
`~/.reploid/trade/trade-records/`.

The `{"ready":true,...}` line means the host process is up, not that it can
serve. It then prints one line per change. The three to wait for are
`Signaling: connected.`, `Other computers in the room: 1.` once the spender is
up, and `The model ... is loaded and offered. This host can now serve.` A line
that starts `NOT CONNECTED` means the signaling server refused the host or
cannot be reached, and nobody can reach it until that is fixed. `--verbose`
prints every state event as JSON instead.

Both roles give the signaling server the page's origin (`https://replo.id`
unless `--page-origin` says otherwise). A signaling server started on a
loopback address for a one-machine run (`node server/reploid-signaling.js`)
accepts only a loopback origin, so both commands then need
`--page-origin http://localhost:PORT`, the address of the local page.

### The spender

Runs a host that holds no weights, pairs the page with it, asks, and exports.

```sh
node scripts/settlement/trade.js spender --state "$HOME/.reploid/trade" \
  --service https://LEDGER/v1/fleet --signaling wss://SIGNALING/signaling \
  --room ROOM --room-token-file /absolute/room-token --model /absolute/model.json
```

It prints the account that will be charged, the coordinator key and its
fingerprint (check it against the published one), and the
address and secret file to pair the page with. It refuses to start against a
ledger that publishes no coordinator key (`--allow-unsigned-hold` overrides,
and every export then says the hold's release is not proven). The host it
starts sends a request only to a contributor that signs the settlement
records, and refuses before any hold otherwise
(`requireVerifiableCharge`). A caller of the bridge can ask the same for one
request with `"verifiableCharge": "required"` in the body of
`POST /generate`.

1. Open the page, go to Computers, and pair your private computers with the
   printed address and secret. A page served over HTTPS reaches the host on
   this computer only with the browser's permission: Chrome asks whether the
   site may reach apps on this device, and the page shows `Failed to fetch`
   until that is allowed. Computers then lists both enrolled computers. While
   the earner's host serves it reports its presence to the ledger every few
   seconds; a self-serve ledger lists another account's computer only while it
   does, and the spender's host sends only to computers its ledger lists. What
   shows the earner can answer is the model listed as `Ready` under "Your
   private computers" when you choose a model.
2. Pick that model. Above the message box the page shows
   `This answer costs at most N service credits.` and, on the line directly
   above the box, who can read the prompt:
   `The answering computer can read your prompt.` The model chooser says the
   same of the choice (`The answering computer in your private pool can read
   your prompt.`), as does the `Standard` control (`Computers that process
   your request can read the data they receive.`). The earner's computer reads
   the whole prompt and the whole answer; read both lines, and send. Every
   request holds its maximum until it settles, so the account's debt limit
   has to cover the maximum of each request you mean to send.
3. Export the records of that request:

   ```sh
   node scripts/settlement/trade.js export --state "$HOME/.reploid/trade" --out trade.json
   ```

   It prints the reservation, a label and the number of signed records.
   `signed-records; coordinator statement included` is a complete trade. A
   label that starts `INCOMPLETE` names what is missing and why. `NOT A TRADE`
   means the host holds no signed records for it; that file verifies as
   nothing. `--id RESERVATION` exports an earlier request.

Without the page, the spender's host takes the same request as an owner
command on its standard input, one JSON line:
`{"id":"1","op":"generate","request":{"threadId":"T","attemptId":"A","model":{"id":"…","identity":"sha256:…"},"messages":[{"role":"user","content":"…"}]}}`.
It sends only to computers the ledger lists for the spender's account. If the
computer serving the model is not one of them (its host predates presence
reports, or the ledger lists other accounts only while they report), it ends at
once with `NO_PERMITTED_PROVIDER`, naming that computer's key, and nothing is
held or sent. `trade.js export` exports such a request like any other.

Give `trade.json` to the outsider. It holds signed records, the ledger's
statement and the public policy: no prompt and no answer.

### The outsider

Someone who is neither of the two and does not run the ledger. They need
Node, `trade.json`, and two files from this repository:
`scripts/settlement/verify-records.js` and
`scripts/settlement/independent/replay.js`, kept in those two relative places.
They fetch the coordinator's key from the ledger themselves, and read its
fingerprint from where the ledger operator published it (the gist or the DNS
record), never from whoever handed over the trade:

```sh
curl -s https://LEDGER/v1/fleet/coordinator > coordinator-key.json
node verify-records.js --publication coordinator-publication.json   # the gist's file: checks its signature, prints FP
node verify-records.js trade.json --coordinator-key coordinator-key.json --coordinator-fingerprint FP
```

(`node scripts/settlement/trade.js outsider …` takes the same arguments in a
clone.) If the fetched key does not have that fingerprint the command prints
`FAIL the coordinator key … has fingerprint …, not the published …`, checks
nothing and exits 1. Otherwise its first line is
`coordinator key peer:…: its fingerprint … is the published one`, and a
passing result prints the debit, the payout per account, and
`hold: placed N, released N, remaining 0; signed by the coordinator …` followed
by `the statement is signed by the coordinator key you supplied`. The
publication's own signature shows only that whoever holds the key wrote it;
what ties it to the operator is the place it is posted.

**What trust the coordinator key leaves.** The statement is the ledger
operator's signed word about its own database, checked against a key the
outsider fetched from the operator. So the release of the hold is shown as far
as: the party that publishes that key signed that it released the whole hold
and posted exactly these amounts, and cannot later deny it. It is not shown
that the database really holds that, and nothing ties the key to a person. The
ledger service serves its own key, which is independent of whoever handed over
the trade but not of the ledger. The published fingerprint
([above](#the-ledger-operator-publish-the-coordinator-key)) is the second,
dated channel: a key the ledger serves to one person only, or swaps in later,
does not match a fingerprint that was posted publicly before the trade. It
still names a key, not a person.
The debit and the payouts do not rest on the coordinator at all: they are
recomputed from the two people's own signatures.

### The failure drills

Run these on purpose, one request each, and export each one. In every case the
outsider's result must show debit 0, no payout, and the whole hold released
under the coordinator's signature. Text the spender already received is never
charged on this route
([why](settlement-replay.md#what-an-unfinished-whole-model-answer-settles)).

| Drill | What to do | What the export and the outsider must show |
| --- | --- | --- |
| Stop mid-answer | The spender presses Stop, beside the answer, while text is arriving (ask for something long: a short answer ends before anyone can press it). Export a few seconds later. | Records: terms, charge binding, acceptance, the spender's stop, the earner's close with status `failed` and 0 steps. Outsider: `settled`, debit 0, hold released. A page that is closed instead of stopped leaves the same records without the spender's stop, and settles the same way once the earner hears of it. |
| The provider signs a fault | The earner's model runtime must fail during an answer while its host process stays up (a lost GPU device, an allocation the device refuses). No command forces this on a real model. If the two of you cannot produce one, record that this drill was not run; the rehearsal's scripted failure is not a substitute. | Records: terms, charge binding, acceptance, the earner's stage fault, no close. Outsider: `expired`, debit 0, hold released at once, the stage listed as forfeited. |
| The provider is killed silently | The earner kills its host process outright (`kill -9`) while text is arriving and leaves it down. | Until the deadline plus the release window has passed: the hold is still placed, the export is labelled `INCOMPLETE, missing close` with `no coordinator statement (not-final)`, and the outsider's check **fails** with `the replay is not final: open`. After it (the policy's `maxRequestMs` plus its release window plus its clock allowance; about seven and a half minutes with a 300 s deadline, a 120 s window and a 30 s allowance): export again. Outsider: `expired`, debit 0, hold released. |

Two things the drills cannot show, and the result must not claim. A killed
provider and a spender whose connection dropped leave the same records, so the
third drill is unattributed: the stage is listed as forfeited with cause
`no-close`, which on this route names nobody. And a spender can take a
finished answer and never acknowledge it; the earner is then paid nothing.

After the drills, restart each host once and export the completed trade again
from the spender, and ask the earner's host for its own copy
(`{"id":"1","op":"trade","reservationId":"RESERVATION","format":"records"}` on
its standard input, or `{"id":"1","op":"trades"}` to list what it holds).
Both must verify exactly as before.

### Where the records are kept

Each host keeps the signed records of the charged whole-model requests it
asked for or served in `trade-records/` beside its key (the host setting
`tradeRecordsDirectory` moves it): one owner-only file per reservation,
written atomically. A file only ever gains records, and holds nothing but
signed-record fields, the public policy and the coordinator's statement.
A record with any other member, or a text longer than a record field, is
refused, which is what keeps prompts and answers out. The store keeps the
2048 reservations saved most recently and removes older files first; copy a
trade's export elsewhere to keep it. The spender's file starts when its terms
are signed; the earner's when it signs its acceptance. Records that never
reached a host (a close the provider never signed) are not there, and the
export says so instead of passing.

### Rehearse it on one machine

```sh
node scripts/settlement/rehearsal.js --out /absolute/new-directory
```

This runs the ledger service, a signaling server, an earner host and a spender
host as four processes with separate key files and data directories, and
drives the spender's bridge over HTTP with the page's own client module. Its
ledger lists other accounts as a self-serve ledger does, only while they report
capacity or presence. It does a completed trade, the same trade through the
spender host's `generate` command on its standard input, the three drills, restarts both hosts, and checks
every export in a directory that holds only the export, the coordinator key
fetched from the ledger service, and the two verifier files. It takes under a
minute because its policy uses a 20 s deadline and an 8 s release window.

It is a **one-operator rehearsal, not a trade**: one person holds both keys and
the coordinator key on one machine, the model is a script that returns fixed
words (no weights, no GPU), and no browser is opened. It shows that the
commands, the records and the checks fit together. It says nothing about two
people, a real model, or two networks.

### Rehearse earning, then spending what was earned

```sh
node scripts/settlement/earn-then-spend.js --out /absolute/new-directory
```

Three keys and three accounts; A is enrolled with `debtLimit` 0, so it can spend only what it has earned. A asks
for an answer first and the ledger refuses it before any hold (`not enough service credits`); A then serves B one
full answer and earns one answer's maximum; A, restarted as a requester on the same key, spends exactly that on an
answer from C; and a second request from A is refused with no debit and no payout. Both trades are checked as an
outsider checks them, against the published fingerprint, and the earning's terms must be signed before the
spending's. Like the rehearsal above it is one operator on one machine with a scripted model: it shows the
mechanism and qualifies nothing between independent people. `tests/integration/earn-then-spend-rehearsal.test.js`
runs it where the optional native WebRTC package is installed.

## What it checks

For each attempt, from the records in the receipt:

1. **Signatures.** Every record is checked against the key it carries; a record
   that fails is reported. Participant IDs derive from those keys.
2. **Policy digest.** The policy hashes, as
   [settlement-replay.md](settlement-replay.md#encoding) defines, to the digest
   the requester signed into its terms and the digest the ledger says it ran.
3. **Replay, twice.** The signed terms, acceptances, stage receipts,
   acknowledgments and any stop are replayed by the service's verifier
   (`server/fleet/settlement-replay.js`) and by a second one written from the
   specification alone (`scripts/settlement/independent/replay.js`). Both must
   reach the same outcome, debit and payouts, and the outcome must be final
   (`settled` or `expired`). The second verifier was written by another session
   under the same operator, so agreement shows the code matches its document,
   not that an independent party checked it.
4. **Debit, payouts and journal.** The ledger's recorded charge equals the
   replay's debit, its payout to each stage's computer equals the replay's
   credit, and its journal for the reservation debits the requester and credits
   the stages by exactly those amounts, summing to zero.
5. **Stored replay.** If the receipt stored a replay result, a fresh replay of
   its records gives the same amounts.

Under the provider-relief rules (terms naming
`reploid.unfinished-answer/acknowledged-prefix-provider-relief/v1`) and the
failed-stage rules that new trades sign
(`reploid.unfinished-answer/acknowledged-prefix-failed-stage-forfeits/v1`) the
ledger and the replay must agree exactly. A receipt from before them, whose terms name
`reploid.unfinished-answer/provider-loss-free/v1`, may carry the one older known
difference that [settlement-replay.md](settlement-replay.md#older-rules)
describes: the ledger charged the acknowledged prefix where the replay charges
nothing. The line then says so, and the check still requires that charge to be
split between the stages by the signed weights.

## What a pass does and does not mean

A pass means: the published records, signed by the keys they name, imply exactly
the debit and payouts the ledger posted, under the policy the requester signed.
That is **signature valid** and **arithmetic replayed** from
[the four claims](#four-separate-claims). **Hold release signed** needs, in
addition, a passing statement under a coordinator key you pinned yourself.
**Operator identified** is never shown by this command.

It does not show:
- that the hold was released, unless the statement verified under a coordinator
  key you pinned (`--coordinator-key`). A statement checked only against the key
  inside the file shows that some key signed it. An unsigned "0 held" is the
  publisher's word;
- who owns a key, or that the stage keys belong to different people;
- that any computation was correct;
- for a receipt without signed accounts, that a stage the receipt places on
  the requester's own account belongs there. Such a stage is neither charged nor
  paid, and that grouping is the publisher's statement: no signed record carries
  it. The command prints the stages it treated this way. A stage wrongly listed
  there would go unpaid and this check would still pass; that stage owner's own
  statement check is what catches it. A receipt whose terms name the requester's
  account and whose acceptances name each stage's (`accounts, each signed by its
  own party` in the output) does not have this gap: the command takes who is
  charged and who is paid from those signatures and compares the ledger's
  journal per account;
- that no party withheld a record. Withholding can only turn an outcome into
  `unknown`, `expired` or a smaller charge;
- when a record was really signed. Every time is written by its own signer. A
  third-party witness that sees the records as they are signed is the real fix
  for that.

## Try it

```sh
node scripts/settlement/verify-trade.js tests/fixtures/stage1-trade
```

`tests/fixtures/stage1-trade` is a receipt from the Stage 1 harness on three
local processes with a fake model runtime (simulated identities on one machine);
it shows the command working, not a real trade.
