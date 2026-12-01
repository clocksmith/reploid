import { createPeerIdFromPublicJwk, verifyIdentitySignature, fromBase64Url, encodeBytes } from './identity.js';

export async function verifyEventSignature(event, cryptoApi = globalThis.crypto) {
  if (!event?.signature?.publicJwk || !event?.signature?.value) return false;
  try {
    const signerId = await createPeerIdFromPublicJwk(event.signature.publicJwk, cryptoApi);
    if (signerId !== event.signature.signerId) return false;
    return await verifyIdentitySignature(
      event.signature.publicJwk,
      fromBase64Url(event.signature.value),
      encodeBytes(event.eventHash),
      cryptoApi
    );
  } catch {
    return false;
  }
}
