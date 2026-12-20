import { createExecutionPolicy } from '../../shared/vendor/reploid/execution/index.js';
import http from 'node:http';
import https from 'node:https';
import { createTextApi } from '../text-api.js';
import { tokensEqual } from '../token-auth.js';
import { createFleetBrowserBridgeHandler } from './browser-bridge.js';
import { assert } from './contract.js';

const isMessagesRoute = req => {
  try { return new URL(req.url || '/', 'http://127.0.0.1').pathname === '/v1/messages'; } catch { return false; }
};

function previewRecipients(preview) {
  return [...new Set([...(preview?.recipients || []), ...(preview?.input?.recipients || []),
    ...(preview?.route?.stages?.map(stage => stage.participantId) || []),
    ...[preview?.participantA, preview?.participantB, preview?.recipientIdentity || preview?.providerId].filter(Boolean)])];
}

/** Authenticated HTTP text API (/v1/models, /v1/chat/completions, /v1/responses, /v1/messages)
 * over an enrolled native fleet requester. The bearer secret is read from `authorization`; a
 * Messages client may send the same secret as `x-api-key`, the header that protocol defines. Non-loopback binding requires TLS;
 * every execution reserves and settles non-cash fleet service credits and checks
 * disclosed provider keys against the coordinator's enrolled computers. */
export async function startFleetTextApi({ host, token, listenHost = '127.0.0.1', port = 0, tls = null, allowedRecipients = null, privatePartitionApprovals, browserBridge = null, inferenceOrigins = [] }) {
  assert(typeof token === 'string' && token.length >= 32, 'Strong API bearer secret required');
  assert(host?.textParticipant && typeof host.runAccountedGeneration === 'function'
    && typeof host.enrolledRecipients === 'function' && host.identity?.peerId,
  'Configured fleet host with service-credit accounting required');
  const loopback = ['127.0.0.1', '::1'].includes(listenHost);
  assert(loopback || Boolean(tls?.key && tls?.cert), 'Non-loopback fleet text API requires TLS');
  let pinned = null;
  if (allowedRecipients !== null && allowedRecipients !== undefined) {
    assert(Array.isArray(allowedRecipients) && allowedRecipients.length > 0 && allowedRecipients.length <= 32
      && new Set(allowedRecipients).size === allowedRecipients.length
      && allowedRecipients.every(id => typeof id === 'string' && /^peer:[a-f0-9]{24,64}$/i.test(id)),
    'Allowed recipients must be distinct enrolled peer identities');
    pinned = new Set(allowedRecipients);
  }
  if (privatePartitionApprovals !== undefined) {
    assert(Array.isArray(privatePartitionApprovals) && privatePartitionApprovals.every(approval =>
      approval?.partition?.route?.schema === 'reploid.partition-route/v1'),
    'Private fleet approvals require ordered partition routes for service-credit settlement');
  }
  const bridge = browserBridge ? createFleetBrowserBridgeHandler({
    host,
    token: browserBridge.token,
    origins: browserBridge.origins,
    basePath: browserBridge.basePath ?? '/bridge',
    ...(browserBridge.maxBodyBytes !== undefined ? { maxBodyBytes: browserBridge.maxBodyBytes } : {}),
    ...(browserBridge.maxConcurrent !== undefined ? { maxConcurrent: browserBridge.maxConcurrent } : {})
  }) : null;
  const expectedHeader = `Bearer ${token}`;
  const api = createTextApi({
    participant: host.textParticipant,
    production: true,
    // Other browser origins that may call /v1/reploid/inference with the bearer secret; none by default.
    inference: { origins: inferenceOrigins },
    async executionPolicyFor() {
      const ids = [...await host.enrolledRecipients()].filter(id => !pinned || pinned.has(id)).sort();
      return createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: ids.length ? 'named' : 'none', ids } });
    },
    privatePartitionApprovals,
    authenticate: async req => tokensEqual(req.headers.authorization, expectedHeader)
      || (isMessagesRoute(req) && tokensEqual(req.headers['x-api-key'], token))
      ? { subject: `fleet-api:${host.identity.peerId}` } : null,
    authorize: async check => {
      if (host.textParticipant.executionClass !== 'private-pool') return false;
      if (check.action === 'models.list') return true;
      if (check.action === 'chat.execute') return host.allowsModel(check.request?.model);
      if (check.action === 'chat.recover') return typeof host.recoverAccountedGeneration === 'function';
      if (check.action === 'chat.disclose') {
        const enrolled = await host.enrolledRecipients();
        let recipients = previewRecipients(check.preview);
        const partition = check.request.model.partition;
        if (partition) {
          const route = partition.route;
          // The ordered protocol returns the output to its own requester. Only count the
          // local identity as a provider when it also owns a stage on the selected route.
          if (route && !route.stages.some(stage => stage.participantId === host.identity.peerId)) {
            recipients = recipients.filter(id => id !== host.identity.peerId);
          }
          if (!route || recipients.some(id => !route.stages.some(stage => stage.participantId === id))) return false;
        }
        return recipients.length > 0 && recipients.every(id => enrolled.has(id) && (!pinned || pinned.has(id)));
      }
      return false;
    },
    accounting: {
      run: (request, controls, execute) => host.runAccountedGeneration(request, controls, execute),
      // The same service-credit quote the accounted requester reserves for this request. A host without the port cannot
      // cap the charge, so its requests are refused before anything is planned.
      ...(typeof host.chargeCeiling === 'function' ? { chargeCeiling: request => host.chargeCeiling(request) } : {}),
      ...(typeof host.recoverAccountedGeneration === 'function'
        ? { recover: (input, controls, recoverExecution) => host.recoverAccountedGeneration(input, controls, recoverExecution) }
        : {})
    }
  });
  const handle = (req, res) => {
    res.setHeader('cache-control', 'no-store');
    res.setHeader('x-content-type-options', 'nosniff');
    if (bridge) {
      let pathname = '';
      try { pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname; }
      catch { pathname = ''; }
      if (pathname === bridge.prefix || pathname.startsWith(bridge.prefix + '/')) {
        return bridge.handle(req, res);
      }
    }
    return api.handle(req, res);
  };
  const server = tls ? https.createServer(tls, handle) : http.createServer(handle);
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, listenHost, resolve); });
  const address = server.address();
  const hostText = listenHost.includes(':') ? `[${listenHost}]` : listenHost;
  const baseUrl = `${tls ? 'https' : 'http'}://${hostText}:${address.port}`;
  return Object.freeze({
    url: `${baseUrl}/v1`,
    ...(bridge ? { bridgeUrl: `${baseUrl}${bridge.prefix}` } : {}),
    async close() {
      await Promise.all([api.close(), bridge?.close()]);
      server.closeIdleConnections();
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
  });
}
