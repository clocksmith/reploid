/**
 * The signed client a computer uses to reach the fleet coordinator (service.js). The Node host loads this file, not
 * the coordinator: nothing here opens the ledger.
 */
import https from 'node:https';
import { randomUUID } from 'node:crypto';
import { createNativeEarningStorage } from '../native-earning.js';
import { createFleetServiceClient, fleetServiceUrl } from '../../shared/pool/fleet-service-client.js';

function createPinnedTlsFetch(ca) {
  return (url, options = {}) => new Promise((resolve, reject) => {
    const target = new URL(url);
    const bodyBuffer = options.body ? Buffer.from(options.body) : null;
    const req = https.request(target, {
      method: options.method || 'POST',
      headers: { ...options.headers, ...(bodyBuffer ? { 'content-length': String(bodyBuffer.length) } : {}) },
      ca
    }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        const textBody = Buffer.concat(chunks).toString('utf8');
        resolve({
          ok: res.statusCode >= 200 && res.statusCode < 300,
          status: res.statusCode || 500,
          json: async () => JSON.parse(textBody)
        });
      });
    });
    const onAbort = () => req.destroy(options.signal?.reason || Error('Fleet TLS request aborted'));
    options.signal?.addEventListener('abort', onAbort, { once: true });
    if (options.signal?.aborted) { onAbort(); return; }
    req.on('error', reject);
    req.on('close', () => options.signal?.removeEventListener('abort', onAbort));
    if (bodyBuffer) req.write(bodyBuffer);
    req.end();
  });
}

/**
 * The native host's signed client: the shared client (shared/pool/fleet-service-client.js) with a pinned-CA TLS
 * request when the owner named a certificate, and a file outbox so unsent settlements survive a restart.
 */
export function createFleetClient({ url, identity, fetchImpl = null, ca = null, now = Date.now, outboxFile = null }) {
  const target = fleetServiceUrl(url);
  const send = fetchImpl || (ca && target.protocol === 'https:' ? createPinnedTlsFetch(ca) : fetch);
  return createFleetServiceClient({ url, identity, send, now, randomId: randomUUID,
    storage: outboxFile ? createNativeEarningStorage(outboxFile) : null });
}
