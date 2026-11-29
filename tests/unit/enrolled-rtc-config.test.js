import { expect, it, vi } from 'vitest';
import { createEnrolledRtcConfigProvider } from '../../apps/poolday/pool/enrolled-rtc-config.js';
import { verifyEnrolledRelayProof } from '../../shared/pool/enrolled-relay-proof.js';
import { createSigningIdentity } from '../../shared/vendor/reploid/artifacts/identity.js';

it('uses the existing device key, coalesces credential reads, and renews without Firebase', async () => {
  const identity = await createSigningIdentity({ algorithm: 'ECDSA' });
  const audience = 'https://worker.test';
  let now = Date.now();
  const nonces = new Set();
  const fetcher = vi.fn(async (url, options) => {
    expect(url).toBe(audience + '/rtc-config/enrolled');
    expect(options).toMatchObject({ credentials: 'omit', redirect: 'error', cache: 'no-store' });
    const proof = await verifyEnrolledRelayProof(options.headers.Authorization.slice(8),
      { audience, participants: new Set([identity.peerId]), now });
    expect(nonces.has(proof.nonce)).toBe(false);
    nonces.add(proof.nonce);
    return Response.json({ schema: 'reploid.pool.turn_credentials/v1', expiresAt: new Date(now + 600000).toISOString(),
      rtcConfig: { iceServers: [{ urls: 'turns:turn.cloudflare.com:5349', username: 'test', credential: 'test' }] } });
  });
  const getConfig = createEnrolledRtcConfigProvider({ endpoint: audience + '/rtc-config/enrolled',
    getIdentity: () => identity, now: () => now, fetcher, forceRelay: true });
  const [a, b] = await Promise.all([getConfig(), getConfig()]);
  expect(a).toBe(b);
  expect(a.iceTransportPolicy).toBe('relay');
  now += 550000;
  await getConfig();
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it('fails a refused enrolled relay request instead of downgrading to public or direct ICE', async () => {
  const identity = await createSigningIdentity({ algorithm: 'Ed25519' });
  const fetcher = vi.fn(async () => new Response(null, { status: 401 }));
  const getConfig = createEnrolledRtcConfigProvider({ endpoint: 'https://worker.test/rtc-config/enrolled', getIdentity: () => identity, fetcher });
  await expect(getConfig()).rejects.toThrow(/401/);
  expect(fetcher).toHaveBeenCalledOnce();
});
