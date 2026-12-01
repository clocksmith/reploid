// Private R2 adapter delivery. The pool authorizes the assignment before issuing a
// short-lived GET URL. Keep a single atomic read tied to the sealed upload version.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { artifactOriginIdentity } from '../../../shared/pool/artifact-origin.js';

export const ADAPTER_DOWNLOAD_PATH = '/api/adapter-artifacts/download';
const TTL_MS = 5 * 60 * 1000;

function signingKey(env) {
  const encoded = env.ADAPTER_DOWNLOAD_SECRET;
  if (!env.ADAPTER_ARTIFACTS?.get || !env.ADAPTER_ARTIFACT_BUCKET || !encoded) return null;
  const key = Buffer.from(encoded, 'base64url');
  if (key.length < 32 || key.toString('base64url') !== encoded) return null;
  try {
    const url = new URL(env.ADAPTER_DOWNLOAD_ORIGIN);
    if (url.protocol !== 'https:' || url.origin !== env.ADAPTER_DOWNLOAD_ORIGIN) return null;
  } catch { return null; }
  return key;
}

function signature(key, url) {
  return createHmac('sha256', key).update('reploid.adapter.read.v1\nGET\n' + url.href).digest();
}

export function createR2AdapterSigner(env, now = Date.now) {
  const key = signingKey(env);
  if (!key) return null;
  const signer = async ({ origin }) => {
    const identity = artifactOriginIdentity(origin);
    if (identity.provider !== 'r2' || identity.bucket !== env.ADAPTER_ARTIFACT_BUCKET) {
      throw new Error('Adapter origin is outside the configured R2 bucket');
    }
    const expiresAt = now() + TTL_MS;
    const url = new URL(ADAPTER_DOWNLOAD_PATH, env.ADAPTER_DOWNLOAD_ORIGIN);
    url.search = new URLSearchParams({ bucket: identity.bucket, key: identity.object, version: identity.version, expires: String(expiresAt) });
    url.searchParams.set('signature', signature(key, url).toString('base64url'));
    return { origin: identity, url: url.href, expiresAt: new Date(expiresAt).toISOString() };
  };
  signer.providerId = 'r2-version-pinned';
  return signer;
}

export async function downloadR2Adapter(request, env, cors = {}, now = Date.now) {
  const headers = { ...cors, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
  const reject = status => new Response(null, { status, headers });
  if (request.method !== 'GET') return new Response(null, { status: 405, headers: { ...headers, Allow: 'GET' } });
  const key = signingKey(env);
  if (!key) return reject(503);
  const url = new URL(request.url);
  const params = url.searchParams;
  const token = params.get('signature');
  if (url.origin !== env.ADAPTER_DOWNLOAD_ORIGIN || url.pathname !== ADAPTER_DOWNLOAD_PATH
    || params.size !== 5 || params.get('bucket') !== env.ADAPTER_ARTIFACT_BUCKET || !/^[\w-]{43}$/.test(token ?? '')) return reject(403);
  const expires = Number(params.get('expires'));
  const instant = now();
  if (!Number.isSafeInteger(expires) || expires <= instant || expires > instant + TTL_MS) return reject(403);
  params.delete('signature');
  const mac = Buffer.from(token, 'base64url');
  if (mac.toString('base64url') !== token || !timingSafeEqual(mac, signature(key, url))) return reject(403);
  const artifact = await env.ADAPTER_ARTIFACTS.get(params.get('key'));
  if (!artifact) return reject(404);
  if (artifact.version !== params.get('version')) {
    await artifact.body.cancel();
    return reject(412);
  }
  return new Response(artifact.body, { headers: { ...headers, 'Content-Type': 'application/octet-stream', 'Content-Length': String(artifact.size), ETag: artifact.httpEtag } });
}
