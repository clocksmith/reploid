# Deco-only Reploid cutover

The operator-owned fleet supplies the site, enrolled peers, model files and
compute. The Cloudflare Worker is only a rendezvous and TURN issuer. No public
service is retired by enabling this opt-in test profile.

## Enrolled relay slice

On an isolated Worker configure `REPLOID_DECO_BROWSER_ORIGIN` to the exact
trusted HTTPS origin and `REPLOID_ENROLLED_RELAY_PARTICIPANTS` to a JSON array
of enrolled signing-key IDs. Use a separate relay credential and bound the
run's usage budget. The Worker never needs participants' private keys. Do not
log Authorization headers. Unknown or removed participants cannot mint new
credentials; existing TURN credentials expire at their normal TTL.
Public routing and the existing Firebase-based TURN route stay unchanged.

The trusted Deco origin serves an exact pinned app release and sets this
JavaScript data object before application bootstrap, with actual fleet values:

```js
globalThis.REPLOID_DECO_PROFILE = {
  roomId: 'reploid-swarm-deco-test',
  signalingUrl: 'wss://reploid-swarm.reploid.workers.dev/swarm',
  relayEndpoint: 'https://deco-swarm.example/rtc-config/enrolled',
  participants: [/* verified requester and provider participant IDs */],
  forceRelay: false
};
```

The browser must enter that room using the existing private invitation. Use
provisioned, verified participant identities; do not copy private keys or
place room capabilities in the static release. The relay endpoint is set by the trusted operator profile, never by an
invitation. Qualify on an isolated Worker, not by enabling this profile on
the public site.

Changing to public rooms, asking Firebase for TURN credentials, and pulling
weights from an external origin are not fallbacks. Pinned manifest and piece
index metadata may come from the same HTTPS origin; model contents must come
from verified retained bytes or an enrolled peer. Hosted earning is disabled
when opening this profile. This slice does not replace all optional hosted
API features or the existing room-invitation format.

## Gates before cutover

1. Provision the private HTTPS entry, enroll requesters and providers, and
   verify pairing, identity continuity after restart, and denied access after
   revocation. Prove ordinary and forced-relay data channels with Google
   dependencies blocked. A mocked credential response is not a TURN pass.
2. Run the approved private warm inference journeys on real Deco hardware.
   Start with the same small model on two peers, then add heavy lanes.
3. Stop one supplier, start a peer with an empty weight cache, and retain the
   verified file-transfer and inference receipts. Distinguish catalog metadata
   requests from weight requests. Record all external egress and fail the run
   on hidden fallback.
4. Qualify signed completion, cancellation, and retry under bilateral spending
   limits. Do not promise cross-issuer credits without an explicit finality rule.
5. Only propose hosted endpoint retirement after the physical and phone
   journeys pass and hosted-use audit and rollback decisions are complete.
