import { it, expect, vi } from 'vitest';
import { createMeshPeerIdentity, signComputerLink, verifyComputerLink } from '../../packages/reploid/src/mesh/peer-identity.js';
import {
  createPeerIdFromPublicJwk,
  createSigningIdentity,
  getIdentityImportAlgorithm,
  getIdentitySignAlgorithm,
  toBase64Url,
  verifyIdentitySignature
} from '../../packages/reploid/src/artifacts/identity.js';
import { signReceiptDraft, verifyReceipt } from "../../packages/reploid/src/artifacts/receipt.js";

async function fixture() {
  const keys = await Promise.all(['ECDSA', 'Ed25519'].map(algorithm => createSigningIdentity({ algorithm })));
  const handlers = [new Map(), new Map()], messages = [];
  let hold = false;
  const bindings = [{ local: 'certificate-a', remote: 'certificate-b' }, { local: 'certificate-b', remote: 'certificate-a' }];
  const transports = [0, 1].map(i => ({
    getPeerBinding: () => structuredClone(bindings[i]), getPeerId: () => 'connection-' + i,
    onMessage: (type, fn) => handlers[i].set(type, fn),
    sendToPeer(peerId, type, payload) {
      messages.push({ i, peerId, type, payload });
      if (!hold) queueMicrotask(() => handlers[1 - i].get(type)?.('connection-' + i, structuredClone(payload)));
      return true;
    }
  }));
  const owners = transports.map((transport, i) => createMeshPeerIdentity({ transport,
    getIdentity: () => keys[i], roomId: 'room', timeoutMs: 1000, maxPending: 4 }));
  return { owners, keys, handlers, messages, bindings, hold: () => { hold = true; }, close: () => owners.forEach(owner => owner.close()) };
}

it('verifies the signing identity on the bound channel using fresh proof each time', async () => {
  const f = await fixture();
  try {
    expect(await f.owners[0].verify('connection-1')).toBe(f.keys[1].peerId);
    expect(f.owners[0].getVerified('connection-1')).toBe(f.keys[1].peerId);
    expect(await f.owners[1].verify('connection-0')).toBe(f.keys[0].peerId);
    expect(await f.owners[0].verify('connection-1')).toBe(f.keys[1].peerId);
    expect(new Set(f.messages.filter(m => m.type.endsWith('challenge')).map(m => m.payload.nonce)).size).toBe(3);
  } finally { f.close(); }
});

it('expires a verified label when its certificate changes, retires, or closes', async () => {
  const f = await fixture();
  try {
    expect(f.owners[0].getVerified('connection-1')).toBeNull();
    await f.owners[0].verify('connection-1');
    f.bindings[0].remote = 'replacement';
    expect(f.owners[0].getVerified('connection-1')).toBeNull();
    f.bindings[0].remote = 'certificate-b';
    f.owners[0].retirePeer('connection-1');
    expect(f.owners[0].getVerified('connection-1')).toBeNull();
    await f.owners[0].verify('connection-1');
    f.owners[0].close();
    expect(f.owners[0].getVerified('connection-1')).toBeNull();
  } finally { f.close(); }
});

it('does not resurrect a label when verification finishes after the peer retires', async () => {
  const f = await fixture(), started = Promise.withResolvers(), release = Promise.withResolvers();
  const original = crypto.subtle.verify.bind(crypto.subtle);
  const verifier = vi.spyOn(crypto.subtle, 'verify').mockImplementation(async (...args) => {
    const result = await original(...args); started.resolve(); await release.promise; return result;
  });
  try {
    const pending = f.owners[0].verify('connection-1');
    const rejected = expect(pending).rejects.toThrow('peer disconnected');
    await started.promise;
    f.owners[0].retirePeer('connection-1'); await rejected;
    release.resolve(); await new Promise(resolve => setTimeout(resolve, 10));
    expect(f.owners[0].getVerified('connection-1')).toBeNull();
  } finally { release.resolve(); verifier.mockRestore(); f.close(); }
});

it('answers concurrent fresh challenges from the same connection within the pending bound', async () => {
  const f = await fixture();
  try {
    const responses = await Promise.all(Array.from({ length: 4 }, () => f.owners[0].verify('connection-1')));
    expect(responses).toEqual(Array(4).fill(f.keys[1].peerId));
    const challenges = f.messages.filter(message => message.type.endsWith('challenge'));
    const proofs = f.messages.filter(message => message.type.endsWith('proof'));
    expect(new Set(challenges.map(message => message.payload.nonce)).size).toBe(4);
    expect(proofs.map(message => message.payload.nonce).sort())
      .toEqual(challenges.map(message => message.payload.nonce).sort());
  } finally { f.close(); }
});

it('does not let a pending background label proof take a foreground request slot', async () => {
  const f = await fixture();
  try {
    f.hold();
    const observation = f.owners[0].observe('connection-1');
    const observed = expect(observation).rejects.toThrow('Mesh closed');
    const foreground = Array.from({ length: 4 }, () => f.owners[0].verify('connection-1'));
    const settled = foreground.map(request => expect(request).rejects.toThrow('Mesh closed'));
    expect(f.messages.filter(message => message.type.endsWith('challenge'))).toHaveLength(5);
    f.owners[0].close(); await Promise.all([observed, ...settled]);
  } finally { f.close(); }
});

it('answers the foreground proof allowance while a label proof is also in flight', async () => {
  const f = await fixture();
  try {
    const results = await Promise.all([f.owners[0].observe('connection-1'),
      ...Array.from({ length: 4 }, () => f.owners[0].verify('connection-1'))]);
    expect(results).toEqual(Array(5).fill(f.keys[1].peerId));
  } finally { f.close(); }
});

it('deduplicates a challenge that arrives again while its proof is being signed', async () => {
  const f = await fixture();
  try {
    f.hold();
    const pending = f.owners[0].verify('connection-1');
    const challenge = f.messages.at(-1).payload;
    const answer = f.handlers[1].get('reploid:identity-challenge');
    answer('connection-0', structuredClone(challenge));
    answer('connection-0', structuredClone(challenge));
    await vi.waitFor(() => expect(f.messages.filter(message => message.type.endsWith('proof'))).toHaveLength(1));
    const proof = f.messages.find(message => message.type.endsWith('proof')).payload;
    f.handlers[0].get('reploid:identity-proof')('connection-1', proof);
    await expect(pending).resolves.toBe(f.keys[1].peerId);
  } finally { f.close(); }
});

it('rejects a replayed signature under a fresh challenge and a changed connection', async () => {
  const f = await fixture();
  try {
    await f.owners[0].verify('connection-1');
    const prior = f.messages.find(m => m.type.endsWith('proof')).payload;
    f.hold();
    const pending = f.owners[0].verify('connection-1');
    const rejected = expect(pending).rejects.toMatchObject({ message: 'Invalid recipient identity proof', code: 'invalid-identity-proof' });
    const nonce = f.messages.at(-1).payload.nonce;
    f.handlers[0].get('reploid:identity-proof')('connection-1', { ...prior, nonce });
    await rejected;
    const changed = f.owners[0].verify('connection-1');
    const stopped = expect(changed).rejects.toThrow('peer disconnected');
    f.owners[0].retirePeer('connection-1'); await stopped;
  } finally { f.close(); }
});

it('reports a malformed proof as invalid when the browser itself rejects it', async () => {
  const f = await fixture(), reject = vi.spyOn(crypto.subtle, 'verify');
  try {
    f.hold();
    const pending = f.owners[0].verify('connection-1');
    const challenge = f.messages.at(-1).payload;
    f.handlers[1].get('reploid:identity-challenge')('connection-0', structuredClone(challenge));
    await vi.waitFor(() => expect(f.messages.some(message => message.type.endsWith('proof'))).toBe(true));
    const native = new DOMException('Malformed signature', 'DataError');
    expect(() => { 'use strict'; native.code = 'x'; }).toThrow(TypeError);
    reject.mockRejectedValue(native);
    const rejected = expect(pending).rejects.toMatchObject({ message: 'Malformed signature', code: 'invalid-identity-proof', cause: native });
    f.handlers[0].get('reploid:identity-proof')('connection-1', f.messages.find(message => message.type.endsWith('proof')).payload);
    await rejected;
  } finally { reject.mockRestore(); f.close(); }
});

it('does not prove a recipient without a channel binding and cancels pending verification', async () => {
  const f = await fixture();
  try {
    f.bindings[0] = null;
    expect(await f.owners[0].verify('connection-1')).toBeNull();
    f.bindings[0] = { local: 'new-a', remote: 'new-b' }; f.hold();
    const controller = new AbortController();
    const request = f.owners[0].verify('connection-1', controller.signal);
    const stopped = expect(request).rejects.toThrow('Stopped');
    controller.abort(new Error('Stopped')); await stopped;
  } finally { f.close(); }
});

it('rejects a valid signature when the channel changes while proof is in flight', async () => {
  const f = await fixture();
  const handler = f.handlers[0].get('reploid:identity-proof');
  f.handlers[0].set('reploid:identity-proof', (peer, proof) => {
    f.bindings[0].remote = 'replacement-certificate'; handler(peer, proof);
  });
  try { await expect(f.owners[0].verify('connection-1')).rejects.toThrow('Recipient connection changed'); }
  finally { f.close(); }
});

it('links a contributor key to its computer only under the requester key that signed it, in this room', async () => {
  const [requester, contributor, other] = await Promise.all(['ECDSA', 'Ed25519', 'ECDSA'].map(algorithm => createSigningIdentity({ algorithm })));
  const link = await signComputerLink({ identity: requester, participantId: contributor.peerId, roomId: 'room' });
  expect(await verifyComputerLink(link, 'room')).toEqual({ computerId: requester.peerId, participantId: contributor.peerId });
  // Another room, another named key, or a claim to someone else's computer under a different key: no link.
  expect(await verifyComputerLink(link, 'other-room')).toBeNull();
  expect(await verifyComputerLink({ ...link, participantId: other.peerId }, 'room')).toBeNull();
  const forged = await signComputerLink({ identity: other, participantId: contributor.peerId, roomId: 'room' });
  expect(await verifyComputerLink({ ...forged, computerId: requester.peerId }, 'room')).toBeNull();
  expect(await verifyComputerLink({ ...link, publicJwk: other.publicJwk }, 'room')).toBeNull();
  expect(await verifyComputerLink({ ...link, participantId: requester.peerId }, 'room')).toBeNull();
  expect(await verifyComputerLink(null, 'room')).toBeNull();
});

it('verifies an Ed25519 link, channel proof and signed receipt on a P-256-only browser', async () => {
  const f = await fixture();
  const nativeImport = crypto.subtle.importKey.bind(crypto.subtle);
  const importKey = vi.spyOn(crypto.subtle, 'importKey').mockImplementation((type, key, params, extractable, usages) =>
    params?.name === 'Ed25519' && usages.includes('verify')
      ? Promise.reject(new DOMException('Unsupported algorithm', 'NotSupportedError'))
      : nativeImport(type, key, params, extractable, usages));
  try {
    const roomId = 'room';
    const [requester, contributor] = [f.keys[1], f.keys[0]];
    const link = await signComputerLink({ identity: requester, participantId: contributor.peerId, roomId });
    expect(await verifyComputerLink(link, roomId)).toEqual({ computerId: requester.peerId, participantId: contributor.peerId });
    expect(await verifyComputerLink(link, 'other-room')).toBeNull();
    expect(await f.owners[0].verify('connection-1')).toBe(requester.peerId);
    expect(await f.owners[1].verify('connection-0')).toBe(contributor.peerId);
    const receipt = await signReceiptDraft({ timestamp: 1, provider: requester.peerId, model: 'test' }, requester);
    expect((await verifyReceipt(receipt)).providerValid).toBe(true);
    expect((await verifyReceipt({ ...receipt, model: 'altered' })).providerValid).toBe(false);
  } finally { importKey.mockRestore(); f.close(); }
});

it('checks RFC 8032 signatures on both implementations and rejects a small-order forgery', async () => {
  const hex = value => new Uint8Array(Buffer.from(value, 'hex'));
  const jwk = { kty: 'OKP', crv: 'Ed25519', x: toBase64Url(hex('d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a')) };
  const signature = hex('e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e06522490155'
    + '5fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b');
  const empty = new Uint8Array();
  const legacy = { subtle: { importKey: async () => { throw new DOMException('', 'NotSupportedError'); } } };
  const denied = { subtle: { importKey: async () => { throw new DOMException('', 'DataError'); } } };
  for (const api of [crypto, legacy]) {
    expect(await verifyIdentitySignature(jwk, signature, empty, api)).toBe(true);
    expect(await verifyIdentitySignature(jwk, signature, new Uint8Array([1]), api)).toBe(false);
  }
  const fakeKey = new Uint8Array(32); fakeKey[0] = 1;
  const fakeSignature = new Uint8Array(64); fakeSignature[0] = 1;
  expect(await verifyIdentitySignature({ ...jwk, x: toBase64Url(fakeKey) }, fakeSignature, empty, legacy)).toBe(false);
  expect(await verifyIdentitySignature({ ...jwk, key_ops: ['sign'] }, signature, empty, legacy)).toBe(false);
  await expect(verifyIdentitySignature(jwk, signature, empty, denied)).rejects.toMatchObject({ name: 'DataError' });
});

it('fails closed on unknown signing algorithms and derives collision-free peer IDs for PQC/hybrid keys', async () => {
  expect(getIdentityImportAlgorithm({ algorithm: 'Ed25519' })).toEqual({ name: 'Ed25519' });
  expect(getIdentitySignAlgorithm({ kty: 'EC', crv: 'P-256' })).toEqual({ name: 'ECDSA', hash: 'SHA-256' });
  expect(() => getIdentityImportAlgorithm({ algorithm: 'ML-DSA-65' })).toThrow(TypeError);
  expect(() => getIdentitySignAlgorithm({ algorithm: 'Ed25519+ML-DSA-65' })).toThrow(TypeError);
  expect(() => getIdentityImportAlgorithm({})).toThrow(TypeError);
  await expect(verifyIdentitySignature({ kty: 'AKP', alg: 'ML-DSA-65', pub: 'AAAA' }, new Uint8Array(64), new Uint8Array())).rejects.toThrow(TypeError);

  await expect(createPeerIdFromPublicJwk(null)).rejects.toThrow(TypeError);
  await expect(createPeerIdFromPublicJwk({ kty: 'AKP', alg: 'ML-DSA-65' })).rejects.toThrow(TypeError);
  const pqcA = await createPeerIdFromPublicJwk({ kty: 'AKP', alg: 'ML-DSA-65', pub: 'AAAA' });
  const pqcB = await createPeerIdFromPublicJwk({ kty: 'AKP', alg: 'ML-DSA-65', pub: 'BBBB' });
  expect(pqcA).toMatch(/^peer:[0-9a-f]{24}$/);
  expect(pqcB).toMatch(/^peer:[0-9a-f]{24}$/);
  expect(pqcA).not.toBe(pqcB);

  const signer = await createSigningIdentity({ algorithm: 'Ed25519' });
  const receipt = await signReceiptDraft({ timestamp: 1, provider: signer.peerId, model: 'test' }, signer);
  expect((await verifyReceipt({ ...receipt, version: 4 })).valid).toBe(false);
  expect((await verifyReceipt({ ...receipt, providerKey: { kty: 'AKP', alg: 'ML-DSA-65', pub: 'AAAA' } })).valid).toBe(false);
});
