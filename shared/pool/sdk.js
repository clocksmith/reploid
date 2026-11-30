/**
 * @fileoverview Browser SDK for the Reploid fastest-receipt pool.
 */

import {
  SIGNATURE_DOMAINS,
  verifyCanonicalSignature,
  receiptSigningPayload,
  hashJson,
  sha256Hex
} from './inference-receipt.js';
import { getPoolAuthToken } from './identity.js';
import { createPublicRelayProof } from './public-relay-proof.js';
import swarmPolicy from '../config/swarm-bootstrap.json' with { type: 'json' };
import { hostedApiUrl } from '../config/hosted-api.js';

const DEFAULT_BASE_URL = hostedApiUrl('/pool');
const POOL_CLIENT_ID_STORAGE_KEY = 'reploid.pool.clientId.v1';
let fallbackClientId = null;

const retryAfterMsFromResponse = (response, payload = {}) => {
  const fromPayloadMs = Number(payload?.retryAfterMs);
  if (Number.isFinite(fromPayloadMs) && fromPayloadMs >= 0) return fromPayloadMs;
  const fromPayloadSeconds = Number(payload?.retryAfter);
  if (Number.isFinite(fromPayloadSeconds) && fromPayloadSeconds >= 0) return fromPayloadSeconds * 1000;
  const header = response?.headers?.get?.('Retry-After');
  if (!header) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const at = Date.parse(header);
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : null;
};

const makePoolClientId = () => {
  const randomId = globalThis.crypto?.randomUUID
    ? globalThis.crypto.randomUUID()
    : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`;
  return `pool_client_${randomId}`;
};

const normalizeClientId = (value) => {
  const normalized = String(value || '').trim().replace(/[^a-z0-9_.:-]/gi, '_').slice(0, 160);
  return normalized || null;
};

export function getDefaultPoolClientId() {
  try {
    const storage = globalThis.sessionStorage;
    if (storage) {
      const existing = normalizeClientId(storage.getItem(POOL_CLIENT_ID_STORAGE_KEY));
      if (existing) return existing;
      const created = normalizeClientId(makePoolClientId());
      storage.setItem(POOL_CLIENT_ID_STORAGE_KEY, created);
      return created;
    }
  } catch {
    // Some embedded contexts block sessionStorage; fall through to process-local identity.
  }
  if (!fallbackClientId) fallbackClientId = normalizeClientId(makePoolClientId());
  return fallbackClientId;
}

async function resolveAuthorizationHeader({ authorizationProvider = null, authTokenProvider = null } = {}) {
  if (typeof authorizationProvider === 'function') {
    const header = await authorizationProvider();
    if (header) return header;
  }
  const token = typeof authTokenProvider === 'function' ? await authTokenProvider() : null;
  return token ? `Bearer ${token}` : null;
}

const resolveRtcAudience = targetUrl => new URL(targetUrl, globalThis.location?.href || 'https://replo.id').origin;

async function requestJson(path, {
  baseUrl = DEFAULT_BASE_URL,
  method = 'GET',
  body = null,
  authTokenProvider = null,
  authorizationProvider = null,
  clientId = null,
  redirect = 'follow',
  requireAuth = false
} = {}) {
  const headers = body ? { 'Content-Type': 'application/json' } : {};
  const effectiveClientId = normalizeClientId(
    typeof clientId === 'function' ? clientId() : clientId
  ) || getDefaultPoolClientId();
  if (effectiveClientId) headers['X-Reploid-Client-Id'] = effectiveClientId;
  const authorization = await resolveAuthorizationHeader({ authorizationProvider, authTokenProvider });
  if (requireAuth && !authorization) {
    const error = new Error('Authentication is unavailable. Retry when authentication is available.');
    error.code = 'auth_required';
    throw error;
  }
  if (authorization) headers.Authorization = authorization;
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    redirect,
    body: body ? JSON.stringify(body) : null
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(payload?.error || `Pool request failed: ${response.status}`);
    error.status = response.status;
    error.payload = payload;
    const retryAfterMs = retryAfterMsFromResponse(response, payload);
    if (retryAfterMs !== null) error.retryAfterMs = retryAfterMs;
    throw error;
  }
  return payload;
}

const defaultRelayProofProvider = options => {
  if (Object.hasOwn(options, 'relayProofProvider')) return options.relayProofProvider;
  if (Object.hasOwn(options, 'authTokenProvider')) return null;
  return ({ audience }) => createPublicRelayProof({ audience });
};

const createRtcAuthorizationProvider = (relayProofProvider, targetUrl) => async () => {
  if (typeof relayProofProvider !== 'function') return null;
  try {
    const proof = await relayProofProvider({ audience: resolveRtcAudience(targetUrl) });
    return typeof proof === 'string' && proof ? `Reploid ${proof}` : null;
  } catch {
    // Fall back to explicit or Firebase Bearer auth when local WebCrypto proof is unavailable.
    return null;
  }
};

export function createPoolSdk(options = {}) {
  const { baseUrl = DEFAULT_BASE_URL, authTokenProvider = getPoolAuthToken, clientId = null,
    rtcConfigUrl = baseUrl === DEFAULT_BASE_URL ? swarmPolicy.rtcConfigUrl : null } = options;
  // Default browser callers sign short-lived device-root relay proofs locally (zero Google dependency).
  const relayProofProvider = defaultRelayProofProvider(options);
  const request = (path, requestOptions = {}) => requestJson(path, { baseUrl, authTokenProvider, clientId, ...requestOptions });
  return {
    policies() {
      return request('/policies');
    },
    config() {
      return request('/config');
    },
    status() {
      return request('/status');
    },
    metrics() {
      return request('/metrics');
    },
    deploymentCheck() {
      return request('/deployment/check');
    },
    rtcConfig() {
      // Only credential issuance moves hosts. All other Poolday APIs stay put.
      // A configured issuer failure must not fall back to another relay provider.
      const authorizationProvider = createRtcAuthorizationProvider(relayProofProvider, rtcConfigUrl || `${baseUrl}/rtc-config`);
      return rtcConfigUrl
        ? request('', { baseUrl: rtcConfigUrl, redirect: 'error', requireAuth: true, authorizationProvider })
        : request('/rtc-config', { redirect: 'error', requireAuth: true, authorizationProvider });
    },
    publishAdapter(publication) {
      return request('/adapters', { method: 'POST', body: { publication } });
    },
    publishAdapterCanary(publication) {
      return request('/adapter-canaries', { method: 'POST', body: { publication } });
    },
    listAdapterCanaries({ canaryId = null, publisherId = null } = {}) {
      const query = new URLSearchParams();
      if (canaryId) query.set('canaryId', canaryId);
      if (publisherId) query.set('publisherId', publisherId);
      const suffix = query.toString() ? `?${query.toString()}` : '';
      return request(`/adapter-canaries${suffix}`);
    },
    getAdapterCanary(publicationHash) {
      return request(`/adapter-canaries/${encodeURIComponent(publicationHash)}`);
    },
    listAdapters({ capability = null, publisherId = null, visibility = null } = {}) {
      const query = new URLSearchParams();
      if (capability) query.set('capability', capability);
      if (publisherId) query.set('publisherId', publisherId);
      if (visibility) query.set('visibility', visibility);
      const suffix = query.toString() ? `?${query.toString()}` : '';
      return request(`/adapters${suffix}`);
    },
    getAdapter(packHash, { assignmentId = null } = {}) {
      const query = assignmentId ? `?assignmentId=${encodeURIComponent(assignmentId)}` : '';
      return request(`/adapters/${encodeURIComponent(packHash)}${query}`);
    },
    createAdapterDownload(packHash, { origin = null, assignmentId = null } = {}) {
      return request(`/adapters/${encodeURIComponent(packHash)}/download`, {
        method: 'POST',
        body: { origin, assignmentId }
      });
    },
    revokeAdapter(packHash, revocation) {
      return request(`/adapters/${encodeURIComponent(packHash)}/revoke`, {
        method: 'POST',
        body: { revocation }
      });
    },
    submitJob(jobRequest) {
      return request('/jobs', { method: 'POST', body: jobRequest });
    },
    pollJob(jobId) {
      return request(`/jobs/${encodeURIComponent(jobId)}`);
    },
    acceptReceipt(receiptHash, acceptance = {}) {
      return request(`/receipts/${encodeURIComponent(receiptHash)}/accept`, {
        method: 'POST',
        body: acceptance
      });
    },
    getReceipt(receiptHash) {
      return request(`/receipts/${encodeURIComponent(receiptHash)}`);
    },
    publishResearchRecord(record) {
      return request('/research/records', { method: 'POST', body: { record } });
    },
    listResearchRecords(roomId, { kind = null, limit = null } = {}) {
      const query = new URLSearchParams();
      if (kind) query.set('kind', kind);
      if (limit) query.set('limit', String(limit));
      const suffix = query.toString() ? `?${query.toString()}` : '';
      return request(`/research/rooms/${encodeURIComponent(roomId)}/records${suffix}`);
    },
    listSequenceResearchEvidence(sequenceHash, { currentRoomId = null, limit = null } = {}) {
      const query = new URLSearchParams();
      if (currentRoomId) query.set('currentRoomId', currentRoomId);
      if (limit) query.set('limit', String(limit));
      const suffix = query.toString() ? `?${query.toString()}` : '';
      return request(`/research/sequences/${encodeURIComponent(sequenceHash)}/evidence${suffix}`);
    },
    listProteinUncertaintyCampaignQueue({ limit = null } = {}) {
      const query = new URLSearchParams();
      if (limit) query.set('limit', String(limit));
      const suffix = query.toString() ? `?${query.toString()}` : '';
      return request(`/research/campaign-queue${suffix}`);
    },
    getResearchRecord(recordHash) {
      return request(`/research/records/${encodeURIComponent(recordHash)}`);
    },
    registerProvider(registration) {
      return request('/providers/register', { method: 'POST', body: registration });
    },
    heartbeatProvider(heartbeat) {
      return request('/providers/heartbeat', { method: 'POST', body: heartbeat });
    },
    nextAssignment(providerId) {
      return request(`/providers/assignments/next?providerId=${encodeURIComponent(providerId)}`);
    },
    submitReceipt(assignmentId, payload) {
      return request(`/assignments/${encodeURIComponent(assignmentId)}/receipt`, {
        method: 'POST',
        body: payload
      });
    },
    reportAssignmentFailure(assignmentId, payload = {}) {
      return request(`/assignments/${encodeURIComponent(assignmentId)}/failure`, {
        method: 'POST',
        body: payload
      });
    },
    submitAssignmentCommitment(assignmentId, payload = {}) {
      return request(`/assignments/${encodeURIComponent(assignmentId)}/commit`, {
        method: 'POST',
        body: payload
      });
    },
    submitAssignmentReveal(assignmentId, payload = {}) {
      return request(`/assignments/${encodeURIComponent(assignmentId)}/reveal`, {
        method: 'POST',
        body: payload
      });
    },
    publishPeerRoomMessage(roomId, message = {}) {
      return request(`/peer/rooms/${encodeURIComponent(roomId)}/messages`, {
        method: 'POST',
        body: message
      });
    },
    listPeerRoomMessages(roomId, { after = 0, afterId = '', afterSequence = null, peerId = null, limit = null } = {}) {
      const query = new URLSearchParams();
      if (after) query.set('after', String(after));
      if (afterId) query.set('afterId', String(afterId));
      if (Number.isSafeInteger(afterSequence) && afterSequence >= 0) query.set('afterSequence', String(afterSequence));
      if (peerId) query.set('peerId', String(peerId));
      if (limit) query.set('limit', String(limit));
      const suffix = query.toString() ? `?${query.toString()}` : '';
      return request(`/peer/rooms/${encodeURIComponent(roomId)}/messages${suffix}`);
    },
    listPeerRooms({ limit = null } = {}) {
      const query = new URLSearchParams();
      if (limit) query.set('limit', String(limit));
      const suffix = query.toString() ? `?${query.toString()}` : '';
      return request(`/peer/rooms${suffix}`);
    },
    peerRoomSummary(roomId, { limit = null } = {}) {
      const query = new URLSearchParams();
      if (limit) query.set('limit', String(limit));
      const suffix = query.toString() ? `?${query.toString()}` : '';
      return request(`/peer/rooms/${encodeURIComponent(roomId)}/summary${suffix}`);
    },
    createCanaryAudit(payload) {
      return request('/audits/canary', { method: 'POST', body: payload });
    },
    createChallengeAudit(payload) {
      return request('/audits/challenge', { method: 'POST', body: payload });
    },
    getAudit(auditId) {
      return request(`/audits/${encodeURIComponent(auditId)}`);
    },
    getCanaryAudit(auditId) {
      return request(`/audits/${encodeURIComponent(auditId)}`);
    },
    points(userId) {
      return request(`/points/${encodeURIComponent(userId)}`);
    },
    reputation(providerId) {
      return request(`/reputation/${encodeURIComponent(providerId)}`);
    }
  };
}

export async function verifyReceipt(receipt, providerPublicKey, artifact = {}) {
  const reasons = [];
  const receiptHash = await hashJson(receipt);
  if (!receipt?.providerSignature) reasons.push('provider signature missing');
  if (receipt?.signatureDomain !== SIGNATURE_DOMAINS.providerReceipt) reasons.push('provider receipt signature domain mismatch');
  if (!providerPublicKey) reasons.push('provider public key missing');
  if (providerPublicKey && receipt?.providerSignature) {
    try {
      const signatureOk = await verifyCanonicalSignature(
        receiptSigningPayload(receipt),
        providerPublicKey,
        receipt.providerSignature,
        { domain: SIGNATURE_DOMAINS.providerReceipt }
      );
      if (!signatureOk) reasons.push('provider signature invalid');
    } catch (error) {
      reasons.push(`provider signature verification failed: ${error.message}`);
    }
  }
  if (artifact.outputText !== undefined && receipt?.outputHash !== await sha256Hex(artifact.outputText || '')) {
    reasons.push('output hash mismatch');
  }
  if (Array.isArray(artifact.tokenIds) && receipt?.tokenIdsHash !== await hashJson(artifact.tokenIds)) {
    reasons.push('token ids hash mismatch');
  }
  if (artifact.transcript && receipt?.transcriptHash !== await hashJson(artifact.transcript)) {
    reasons.push('transcript hash mismatch');
  }
  return {
    ok: reasons.length === 0,
    receiptHash,
    reasons
  };
}

export async function verifyReceiptRecord(record = {}) {
  const decision = await verifyReceipt(record.receipt, record.providerPublicKey, {
    outputText: record.outputText,
    tokenIds: record.tokenIds,
    transcript: record.transcript
  });
  return {
    ...decision,
    serverVerifierDecision: record.verifierDecision || null,
    requesterAcceptance: record.requesterAcceptance || null,
    ledgerEvent: record.ledgerEvent || null
  };
}

export default {
  createPoolSdk,
  getDefaultPoolClientId,
  verifyReceipt,
  verifyReceiptRecord
};
