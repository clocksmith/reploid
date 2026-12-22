# Reploid pool deployment config

This directory keeps production deployment settings in source control.

The static site at replo.id is published with Firebase Hosting. The hosted API
runs on `reploid-api` with coordinator records in Durable Object SQLite.
`reploid-swarm` handles signaling and TURN credentials. Inference runs on the
selected peers.

## Deploy sequence

For a browser-only patch, use the frontend SHA from the last verified live
Hosting release:

```bash
npm run deploy -- --hosting-from <full-live-frontend-sha>
```

This still packages exactly the fetched tip of `origin/main`. It checks the
live frontend manifest against the supplied Git revision and checks the diff
from the live frontend against a narrow list of browser-owned paths. Changes
outside those paths require checking compatibility with the active API before
using the standard Hosting release.
It calls only `firebase deploy --only hosting:reploid`, and verifies the exact
frontend manifest, changed and critical files, key browser routes, and the
original coordinator identity. The expected coordinator identity comes from the
already-deployed service, not from hashing the new frontend checkout.

When the pool is unavailable, a browser-only patch can still ship:

```bash
npm run deploy -- --hosting-from <full-live-frontend-sha> --without-pool
```

The path and manifest checks are the same; the coordinator's identity is not
read and the browser smoke skips its pool check, so the release record says
the pool's features are unverified. Run the pool smoke again once the pool is
back. On 2026-12-21, with the hosted coordinator down, the packaged Hosting
folder served locally with no pool or API passed `npm run smoke:pool -- <url> --quick
--without-pool`: the pages loaded and the pool requests failed without
breaking them.

The release log records elapsed seconds for preparation, publication, and live
verification separately. Keep the two release identities in the release log.
Use one release owner: the live checks detect drift but do not lock Firebase
against a second publisher. If live verification fails after publication, the
script reports that distinction and leaves rollback to the release owner.

Run a full static byte audit separately when needed (omit `--baseline`):

```bash
npm run verify:browser-bundle -- https://replo.id
```

The standard `npm run deploy` publishes only Firebase Hosting and verifies
the full browser manifest. Both release modes generate a Firebase config with
only the Reploid Hosting target. Cloudflare Workers have separate releases via
`npm run deploy:api-cloudflare` and `npm run deploy:swarm-cloudflare`.

### The site from Cloudflare alone

`reploid-web` serves the same packaged site without Firebase. It is not
deployed; its first release creates a new public address. Rehearse it on this
computer, which publishes nothing:

```bash
npm run rehearse:web-cloudflare
```

It packages the site from a clean checkout whose packages are installed, serves
it with wrangler on 127.0.0.1, compares every file and runs the browser smoke
without the pool. `npm run deploy:web-cloudflare` does the same for the fetched
tip of `origin/main`, publishes only if that passed, and repeats the checks,
the pool's included, at the published address; `--without-pool` leaves those
out and says so. It installs nothing and does not touch replo.id.

Keep API endpoints in `shared/config/hosted-api.json`. Publish and check the
Worker before publishing a browser build that needs a new API capability.

The static release manifest contains model metadata, not model weights. Keep
the Doppler diagnostic closure while `/repair-smoke.html` and the Zero/X browser
tools use the pinned browser tooling entry. `/design` uses a separate entry
and documents the component and token dependencies. Do not delete
these paths or add a third-party CDN dependency as part of a static deploy.

To check the coordinated release from the same revision used to publish both
surfaces, run `npm run verify:pool:release -- --url https://replo.id --channel=chrome`.
The monitor should request `/pool/config` and `/pool/deployment/check` on the
Worker origin and verify the returned configuration and release identity.

## Historical Doppler packages

The current browser pin remains in `package-lock.json` and
`shared/config/doppler-package.json`; its integrity-pinned archive
(`artifacts/dopplerx-0.2.0.tgz`, the registry package bytes) is in the current tree,
as is the previous pin `artifacts/dopplerx-0.1.7.tgz`, which `retention.json` lists
among the archived versions. `dopplerx-0.1.5.tgz`, which the
[0.1.5 qualification receipts](../reports/release-015-qualification/README.md) name,
and other historical packages and run output are indexed in the
[evidence catalog](../docs/evidence-catalog/README.md), backed by immutable
published Git revisions. Local bytes are preserved when they are untracked.

[retention.json](artifacts/retention.json) preserves each historical package's
SHA-512 integrity and qualification identity. Restore on demand without changing
the active pin:

```sh
node scripts/restore-evidence.js deploy/artifacts/doppler-gpu-0.6.3-dev.split.10.tgz
node scripts/restore-doppler-evidence.js --restore 0.6.3-dev.split.10 /tmp/reploid-split-10
npm run verify:retained-artifacts
```

A shallow clone needs the catalog's explicit `--fetch` option before recovering
old objects. Historical evidence always uses its recorded runtime. New package
upgrades retire the previous archive through the catalog instead of accumulating
binary files in the current tree. CI enforces the current archive's integrity and
the deployment archive byte budget.

## Firebase configuration ownership

Edit shared cache headers and common route destinations in
`firebase-common.json`. Target-specific configuration and route order belong to
`firebase-reploid.template.json` and `firebase-simulatte.template.json`. Run
`npm run build:hosting-config` to regenerate the two root Firebase files;
`npm run verify:hosting-config` checks them in CI. Template references preserve
each target's static route order.

## Process logs

Hosted services and Node servers write operational events to stdout and errors to stderr.
Cloudflare collects Worker logs; local operators can redirect them
to a chosen file outside the source tree. Log files are ignored and are not durable
execution or accounting receipts. Do not put credentials or private request payloads
in operational events.

### Optional landing-link counts

Codes have four base64url characters (`A-Z a-z 0-9 - _`, in that order);
the last is the sum of the first three character indices modulo 64. Generate
the first three randomly, ensure the code is unused in the operator's private
list, and reserve a leading `z` for tests. For example, `https://replo.id/?v=K7pu`.
Do not encode names, addresses, or sequence numbers. The checksum detects some
typos, not unissued codes, scanners, or forged hits. Treat only operator-issued
codes as meaningful. Only the homepage sends the optional event. Deploy the
existing `reploid-pool` backend route before publishing its Hosting rewrite and
entry page. Confirm one fresh test token produces one count, that an ordinary
or malformed URL produces none, and no inference/provider settings changed.

The route logs only `event=reploid_landing_attribution_v1` and a SHA-256 hex
digest of the tag. Leading-`z` codes use the separate event type
`reploid_landing_attribution_test_v1`. The digest does not protect the short
code against enumeration; the private operator mapping must stay private.
There is no public read endpoint or new analytics store.
Use existing project IAM. Query only the short observation window needed for
the link (seven days or less), and discard copied results after use. Actual
retention follows the Worker log policy; this feature
does not set a bucket TTL or change logging, IAM, quota, or billing settings.

In Cloudflare Workers Logs for `reploid-api`, filter by the attribution event
and the SHA-256 digest of the issued code. Count matching entries in the chosen
observation window.

The 30 accepted events per process per minute cap guards application log
volume; it is not a global edge throttle or a guarantee that hosting metering
does not apply. Treat counts as approximate, including repeats, scanners and
forwards; never treat a count as individual identification.
