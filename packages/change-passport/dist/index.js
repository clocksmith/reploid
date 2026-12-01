// shared/vendor/reploid/artifacts/binary.js
function base64ToBytes(value) {
  const text = String(value || "");
  if (typeof Buffer !== "undefined") return new Uint8Array(Buffer.from(text, "base64"));
  return Uint8Array.from(atob(text), (character) => character.charCodeAt(0));
}
function fromBase64Url(value) {
  const text = String(value || "").replace(/-/g, "+").replace(/_/g, "/");
  return base64ToBytes(text.padEnd(Math.ceil(text.length / 4) * 4, "="));
}

// shared/vendor/reploid/artifacts/canonical-json.js
function canonicalizeWith(compare, { undefinedValues = "reject" } = {}) {
  if (!["reject", "json"].includes(undefinedValues)) throw new TypeError("Unknown canonical JSON undefined policy");
  const active = /* @__PURE__ */ new Set();
  const serialize = (value) => {
    if (value === void 0 && undefinedValues === "json") return "null";
    if (value === null || typeof value !== "object") {
      const encoded = JSON.stringify(value);
      if (encoded === void 0) throw new TypeError("Canonical JSON requires JSON values");
      return encoded;
    }
    if (active.has(value)) throw new TypeError("Canonical JSON cannot encode cycles");
    active.add(value);
    try {
      if (Array.isArray(value)) {
        const items = [];
        for (let index = 0; index < value.length; index++) {
          items.push(serialize(Object.hasOwn(value, index) ? value[index] : void 0));
        }
        return `[${items.join(",")}]`;
      }
      const entries = [];
      for (const key of Object.keys(value).sort(compare)) {
        const item = value[key];
        if (item === void 0 && undefinedValues === "json") continue;
        entries.push(`${JSON.stringify(key)}:${serialize(item)}`);
      }
      return `{${entries.join(",")}}`;
    } finally {
      active.delete(value);
    }
  };
  return serialize;
}
var canonicalize = canonicalizeWith();

// shared/vendor/reploid/hashing.js
var textEncoder = new TextEncoder();
var bytesToHex = (bytes) => Array.from(bytes).map((byte) => byte.toString(16).padStart(2, "0")).join("");
async function sha256Bytes(value, cryptoApi = globalThis.crypto) {
  const subtle = (cryptoApi || globalThis.crypto)?.subtle;
  if (!subtle) throw new Error("WebCrypto unavailable");
  return subtle.digest("SHA-256", value instanceof Uint8Array ? value : textEncoder.encode(String(value)));
}
async function sha256HexUnprefixed(value, cryptoApi = globalThis.crypto) {
  return bytesToHex(new Uint8Array(await sha256Bytes(value, cryptoApi)));
}

// shared/vendor/reploid/artifacts/signatures.js
var textEncoder2 = new TextEncoder();

// shared/vendor/reploid/contracts/identifiers.js
var PARTICIPANT_ID_PATTERN = /^peer:[a-f0-9]{24}$/;
var DIGEST_PATTERN = /^sha256:[a-f0-9]{64}$/;
var HEX_DIGEST_PATTERN = /^[a-f0-9]{64}$/;
var CONNECTION_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{2,127}$/i;
var MAX_RECORD_ID_LENGTH = 256;
var isParticipantId = (value) => typeof value === "string" && PARTICIPANT_ID_PATTERN.test(value);
var isDigest = (value) => typeof value === "string" && DIGEST_PATTERN.test(value);
var isHexDigest = (value) => typeof value === "string" && HEX_DIGEST_PATTERN.test(value);
var isConnectionId = (value) => typeof value === "string" && CONNECTION_ID_PATTERN.test(value);
var isRecordId = (value) => typeof value === "string" && value.length > 0 && value.length <= MAX_RECORD_ID_LENGTH && !/[\u0000-\u001f\u007f]/.test(value);
var isAccountId = isRecordId;
var isEnrollmentId = isRecordId;
function isComputerId(value, basis = null) {
  if (basis === "signing-key") return isParticipantId(value);
  if (basis === "ledger-enrollment") return isEnrollmentId(value);
  return basis === null && (isParticipantId(value) || isEnrollmentId(value));
}

// shared/vendor/reploid/artifacts/identity.js
var encoder = new TextEncoder();
var getCryptoApi = (cryptoApi) => {
  const api = cryptoApi || globalThis.crypto;
  if (!api?.subtle) {
    throw new Error("WebCrypto unavailable");
  }
  return api;
};
function inferIdentityAlgorithm(bundleOrJwk = {}) {
  const algorithm = String(bundleOrJwk?.algorithm || "").trim();
  const crv = String(bundleOrJwk?.crv || bundleOrJwk?.publicJwk?.crv || "").trim();
  if (algorithm === "Ed25519" || crv === "Ed25519") {
    return "Ed25519";
  }
  return "ECDSA";
}
function getIdentityImportAlgorithm(bundleOrJwk = {}) {
  return inferIdentityAlgorithm(bundleOrJwk) === "Ed25519" ? { name: "Ed25519" } : { name: "ECDSA", namedCurve: "P-256" };
}
function getIdentitySignAlgorithm(bundleOrJwk = {}) {
  return inferIdentityAlgorithm(bundleOrJwk) === "Ed25519" ? { name: "Ed25519" } : { name: "ECDSA", hash: "SHA-256" };
}
async function createPeerIdFromPublicJwk(publicJwk, cryptoApi = globalThis.crypto) {
  const publicShape = publicJwk ? {
    kty: publicJwk.kty || null,
    crv: publicJwk.crv || null,
    x: publicJwk.x || null,
    y: publicJwk.y || null,
    n: publicJwk.n || null,
    e: publicJwk.e || null
  } : {};
  const digest2 = await sha256HexUnprefixed(canonicalize(publicShape), getCryptoApi(cryptoApi));
  return `peer:${digest2.slice(0, 24)}`;
}
async function importVerificationKey(bundleOrJwk, cryptoApi = globalThis.crypto) {
  const publicJwk = bundleOrJwk?.publicJwk || bundleOrJwk;
  if (!publicJwk) {
    throw new Error("Missing public JWK");
  }
  return getCryptoApi(cryptoApi).subtle.importKey(
    "jwk",
    publicJwk,
    getIdentityImportAlgorithm(publicJwk),
    false,
    ["verify"]
  );
}
function encodeBytes(value) {
  return encoder.encode(String(value || ""));
}

// shared/vendor/reploid/artifacts/event-signature.js
async function verifyEventSignature(event, cryptoApi = globalThis.crypto) {
  if (!event?.signature?.publicJwk || !event?.signature?.value) return false;
  try {
    const signerId = await createPeerIdFromPublicJwk(event.signature.publicJwk, cryptoApi);
    if (signerId !== event.signature.signerId) return false;
    const key = await importVerificationKey(event.signature.publicJwk, cryptoApi);
    return cryptoApi.subtle.verify(
      getIdentitySignAlgorithm(event.signature),
      key,
      fromBase64Url(event.signature.value),
      encodeBytes(event.eventHash)
    );
  } catch {
    return false;
  }
}

// shared/vendor/reploid/artifacts/whole-model-receipt.js
var RECEIPT_USAGES = Object.freeze(["raw-model-tokens/v1", "reploid.mesh-operation-units/v1"]);

// shared/vendor/reploid/contracts/partition.js
var partitionIdentityKeys = Object.freeze(["modelId", "modelIdentity", "planId", "threadId", "attemptId", "participantA", "participantB"]);
var partitionActions = Object.freeze([
  "mesh.execute_partition_a",
  "mesh.execute_partition_b",
  "mesh.transfer_intermediate_activation",
  "mesh.transfer_token_context",
  "mesh.transfer_partition_output"
]);
var assertPartition = (value, message) => {
  if (!value) throw new Error(message);
};

// shared/vendor/reploid/chat/execution-policy.js
var freeze = (value) => {
  if (value && typeof value === "object") {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
};
var EXECUTION_ERROR_CODES = Object.freeze({
  CONFIDENTIAL_EXECUTION_UNAVAILABLE: "CONFIDENTIAL_EXECUTION_UNAVAILABLE",
  LEAKAGE_NOT_ALLOWED: "LEAKAGE_NOT_ALLOWED",
  EXECUTION_PLAN_EXPIRED: "EXECUTION_PLAN_EXPIRED",
  EXECUTION_PLAN_CHANGED: "EXECUTION_PLAN_CHANGED",
  RESULT_UNVERIFIED: "RESULT_UNVERIFIED",
  EXECUTION_REQUEST_INVALID: "EXECUTION_REQUEST_INVALID",
  EXECUTION_ROUTE_UNAVAILABLE: "EXECUTION_ROUTE_UNAVAILABLE"
});
var EXECUTION_METADATA = Object.freeze(["model-id", "timing", "length", "access-patterns"]);
var metadata = [...EXECUTION_METADATA];
var plaintextLeakage = [...metadata, "plaintext"];
var PLAINTEXT_METADATA = ["model-id", "timing", "length", "access-patterns"];
var EDGES_BACKEND = "doppler-partition-edges/v1";
var EXECUTION_BACKENDS = freeze({
  "doppler-plaintext/v1": { computation: "plaintext", protocol: null, executorsReadContent: true, metadata: [...PLAINTEXT_METADATA] },
  "doppler-partition-plaintext/v1": { computation: "plaintext", protocol: null, executorsReadContent: true, metadata: [...PLAINTEXT_METADATA] },
  [EDGES_BACKEND]: {
    computation: "plaintext",
    protocol: null,
    executorsReadContent: false,
    executorsReadActivations: true,
    metadata: [...PLAINTEXT_METADATA]
  }
});
var PROTECTIONS = Object.freeze(["plaintext", "secret-sharing", "homomorphic", "attested"]);
var ROUTE_KINDS = Object.freeze(["local", "remote", "split", "split-local-edges"]);
var EXECUTION_ROUTES = Object.freeze([...ROUTE_KINDS, "auto"]);
var PROTECTION_ROUTES = Object.freeze({
  plaintext: Object.freeze(["local", "remote", "split", "split-local-edges", "auto"]),
  "secret-sharing": Object.freeze(["split", "auto"]),
  homomorphic: Object.freeze(["remote", "auto"]),
  attested: Object.freeze(["remote", "auto"])
});
var AUTO_ROUTES = Object.freeze({
  plaintext: Object.freeze(["local", "remote", "split"]),
  "secret-sharing": Object.freeze(["split"]),
  homomorphic: Object.freeze(["remote"]),
  attested: Object.freeze(["remote"])
});
var plaintextBackends = Object.keys(EXECUTION_BACKENDS);

// shared/vendor/reploid/mesh/request-delivery.js
var DELIVERY_PROTOCOL = 1;
var PATH_DELIVERY_PROTOCOL = 2;
var DELIVERY_PROTOCOLS = Object.freeze([DELIVERY_PROTOCOL, PATH_DELIVERY_PROTOCOL]);
var DELIVERY_STAGES = Object.freeze(["admit", "request"]);
var PATH_EVENTS = Object.freeze(["resent", "path-opened", "path-failed", "ice-restart", "ice-restarted", "ice-restart-failed"]);

// shared/vendor/reploid/rules/contribution.rules.json
var contribution_rules_default = {
  outputPointsPer1k: 1,
  inputPointsPer1k: 0.25,
  diversityBonus: 0.15,
  repeatedPairCap: 3,
  minCountedTokens: 128,
  scoreHalfLifeMs: 2592e6
};

// shared/vendor/reploid/contracts/computer-records.js
var COMPUTER_SCHEMA = "reploid.computer/1";
var OFFER_SCHEMA = "reploid.offer/1";
var CONNECTION_ASSISTANCE_SCHEMA = "reploid.connection-assistance/1";
var OPERATION_ROLES_SCHEMA = "reploid.operation-roles/1";
var OFFER_KINDS = Object.freeze(["weight-supply", "inference"]);
var OFFER_READINESS = Object.freeze(["preparing", "ready", "busy", "stopping", "failed", "unavailable"]);
var INFERENCE_EXECUTIONS = Object.freeze(["whole-model", "model-stage"]);
var IDENTITY_BASES = Object.freeze(["signing-key", "ledger-enrollment"]);
var OPERATION_KINDS = Object.freeze(["inference", "weight-transfer"]);
var FILE_HASH_ALGORITHMS = Object.freeze(["sha256", "blake3"]);
var LIMITS = Object.freeze({ connections: 64, participantIds: 64, identities: 64, files: 4096 });
var isObject = (value) => !!value && typeof value === "object" && !Array.isArray(value);
var isCount = (value) => Number.isSafeInteger(value) && value >= 0;
var isTime = (value) => value === null || isCount(value);
var unique = (values) => new Set(values).size === values.length;
var ContractError = class extends TypeError {
  constructor(schema, problems) {
    super(`Invalid ${schema}: ${problems.join("; ")}`);
    this.code = "CONTRACT_INVALID";
    this.schema = schema;
    this.problems = problems;
  }
};
var digestList = (value, path, problems, max = LIMITS.identities) => {
  if (!Array.isArray(value) || value.length > max || !value.every(isDigest) || !unique(value)) problems.push(`${path} must be distinct sha256 digests`);
};
function inferenceScopeProblems(scope, problems) {
  if (!isObject(scope)) {
    problems.push("scope must be an object");
    return;
  }
  if (!(scope.modelId === null || isRecordId(scope.modelId))) problems.push("scope.modelId must be a model ID or null");
  digestList(scope.modelIdentities, "scope.modelIdentities", problems);
  digestList(scope.adapterIdentities, "scope.adapterIdentities", problems);
  if (!INFERENCE_EXECUTIONS.includes(scope.execution)) problems.push(`scope.execution must be one of ${INFERENCE_EXECUTIONS.join(", ")}`);
  if (!(scope.stageIndex === null || scope.execution === "model-stage" && isCount(scope.stageIndex))) {
    problems.push("scope.stageIndex is a model-stage index or null");
  }
  if (!(scope.availableSlots === null || isCount(scope.availableSlots))) problems.push("scope.availableSlots must be a count or null");
}
function weightScopeProblems(scope, problems) {
  if (!isObject(scope)) {
    problems.push("scope must be an object");
    return;
  }
  digestList(scope.modelIdentities, "scope.modelIdentities", problems);
  digestList(scope.pieceIndexDigests, "scope.pieceIndexDigests", problems, LIMITS.files);
  if (!Array.isArray(scope.files) || scope.files.length > LIMITS.files || !scope.files.every((file) => isObject(file) && FILE_HASH_ALGORITHMS.includes(file.hashAlgorithm) && isHexDigest(file.hash) && Number.isSafeInteger(file.sizeBytes) && file.sizeBytes > 0)) {
    problems.push("scope.files must be { hashAlgorithm, hash, sizeBytes } entries");
  }
  if (!(scope.maxStorageBytes === null || isCount(scope.maxStorageBytes))) problems.push("scope.maxStorageBytes must be a byte count or null");
}
function offerProblems(offer) {
  const problems = [];
  if (!isObject(offer)) return ["offer must be an object"];
  if (offer.schema !== OFFER_SCHEMA) problems.push(`schema must be ${OFFER_SCHEMA}`);
  if (!OFFER_KINDS.includes(offer.kind)) problems.push(`kind must be one of ${OFFER_KINDS.join(", ")}`);
  if (!(offer.connectionId === null || isConnectionId(offer.connectionId))) problems.push("connectionId must be a transport session ID or null");
  if (!OFFER_READINESS.includes(offer.readiness)) problems.push(`readiness must be one of ${OFFER_READINESS.join(", ")}`);
  if (typeof offer.paused !== "boolean") problems.push("paused must be a boolean");
  if (!isTime(offer.expiresAt)) problems.push("expiresAt must be epoch milliseconds or null");
  if (offer.kind === "inference") inferenceScopeProblems(offer.scope, problems);
  else if (offer.kind === "weight-supply") weightScopeProblems(offer.scope, problems);
  return problems;
}
function assistanceProblems(value) {
  if (!isObject(value)) return ["connection assistance must be an object"];
  const problems = [];
  if (value.schema !== CONNECTION_ASSISTANCE_SCHEMA) problems.push(`schema must be ${CONNECTION_ASSISTANCE_SCHEMA}`);
  if (typeof value.enabled !== "boolean") problems.push("enabled must be a boolean");
  return problems;
}
function computerProblems(computer) {
  if (!isObject(computer)) return ["computer must be an object"];
  const problems = [];
  if (computer.schema !== COMPUTER_SCHEMA) problems.push(`schema must be ${COMPUTER_SCHEMA}`);
  if (!IDENTITY_BASES.includes(computer.identityBasis)) problems.push(`identityBasis must be one of ${IDENTITY_BASES.join(", ")}`);
  else if (!isComputerId(computer.computerId, computer.identityBasis)) problems.push(`computerId is not a ${computer.identityBasis} identity`);
  const keys = computer.participantIds;
  if (!Array.isArray(keys) || keys.length > LIMITS.participantIds || !keys.every(isParticipantId) || !unique(keys)) {
    problems.push("participantIds must be distinct participant IDs");
  } else if (computer.identityBasis === "signing-key" && !keys.includes(computer.computerId)) {
    problems.push("participantIds must include a signing-key computerId");
  }
  if (!(computer.accountId === null || isAccountId(computer.accountId))) problems.push("accountId must be an account ID or null");
  if (!Array.isArray(computer.connections) || computer.connections.length > LIMITS.connections) problems.push("connections must be an array");
  else {
    computer.connections.forEach((connection, index) => {
      if (!isObject(connection) || !isConnectionId(connection.connectionId)) problems.push(`connections[${index}].connectionId must be a transport session ID`);
      else if (!(connection.participantId === null || Array.isArray(keys) && keys.includes(connection.participantId))) {
        problems.push(`connections[${index}].participantId must be null or one of participantIds`);
      }
    });
    if (!unique(computer.connections.map((connection) => connection?.connectionId))) problems.push("connections must be distinct");
  }
  if (!Array.isArray(computer.offers)) problems.push("offers must be an array");
  else {
    computer.offers.forEach((offer, index) => problems.push(...offerProblems(offer).map((problem) => `offers[${index}].${problem}`)));
    if (!unique(computer.offers.map((offer) => offer?.kind))) problems.push("offers holds at most one offer of each kind");
  }
  if (computer.connectionAssistance !== null) problems.push(...assistanceProblems(computer.connectionAssistance).map((problem) => `connectionAssistance.${problem}`));
  return problems;
}
function partyProblems(party, path) {
  if (!isObject(party)) return [`${path} must be an object`];
  const problems = [];
  if (!(party.computerId === null || isComputerId(party.computerId))) problems.push(`${path}.computerId must be a computer ID or null`);
  if (!(party.participantId === null || isParticipantId(party.participantId))) problems.push(`${path}.participantId must be a participant ID or null`);
  if (party.accountId !== void 0 && !isAccountId(party.accountId)) problems.push(`${path}.accountId must be an account ID when present`);
  if (party.connectionId !== void 0 && !isConnectionId(party.connectionId)) problems.push(`${path}.connectionId must be a transport session ID when present`);
  if (party.computerId === null && party.participantId === null && party.connectionId === void 0) problems.push(`${path} names no computer, key or connection`);
  return problems;
}
function rolesProblems(roles) {
  if (!isObject(roles)) return ["operation roles must be an object"];
  const problems = [];
  if (roles.schema !== OPERATION_ROLES_SCHEMA) problems.push(`schema must be ${OPERATION_ROLES_SCHEMA}`);
  if (!OPERATION_KINDS.includes(roles.operation)) problems.push(`operation must be one of ${OPERATION_KINDS.join(", ")}`);
  if (!isRecordId(roles.operationId)) problems.push("operationId must be a record ID");
  problems.push(...partyProblems(roles.consumer, "consumer"), ...partyProblems(roles.provider, "provider"));
  return problems;
}
var CHECKS = Object.freeze({
  [COMPUTER_SCHEMA]: computerProblems,
  [OFFER_SCHEMA]: offerProblems,
  [CONNECTION_ASSISTANCE_SCHEMA]: assistanceProblems,
  [OPERATION_ROLES_SCHEMA]: rolesProblems
});
function recordProblems(schema, value) {
  const check = CHECKS[schema];
  if (!check) return [`unknown record schema ${String(schema)}`];
  return check(value);
}
var parser = (schema) => (value) => {
  const problems = recordProblems(schema, value);
  if (problems.length) throw new ContractError(schema, problems);
  return structuredClone(value);
};
var parseComputer = parser(COMPUTER_SCHEMA);
var parseOffer = parser(OFFER_SCHEMA);
var parseConnectionAssistance = parser(CONNECTION_ASSISTANCE_SCHEMA);
var parseOperationRoles = parser(OPERATION_ROLES_SCHEMA);
var ADVERTISED_READINESS = Object.freeze({ loading: "preparing", ready: "ready", executing: "ready", stopping: "stopping", failed: "failed" });

// shared/vendor/reploid/mesh/contribution.js
var DEFAULT_REWARD_POLICY = Object.freeze(contribution_rules_default);

// shared/vendor/reploid/mesh/swarm-coordination.js
var SWARM_ROLES = Object.freeze({
  SOLO: "solo",
  PROVIDER: "provider",
  CONSUMER: "consumer",
  DEAD: "dead"
});

// shared/vendor/reploid/artifacts/participant-proofs.js
var DEVICE_HOSTS = Object.freeze(["browser", "native"]);
var PROOF_KEYS = Object.freeze(["schema", "challengeId", "nonce", "accountId", "audience", "participantId", "publicJwk", "host", "signature"]);
var SESSION_BINDING_KEYS = Object.freeze(["schema", "challengeId", "nonce", "accountId", "sessionId", "participantId", "signature"]);
var P256_ORDER = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
var P256_HALF_ORDER = P256_ORDER >> 1n;

// shared/vendor/reploid/mesh/partitions/partition-receiver-policy.json
var partition_receiver_policy_default = {
  maxControlBytes: 65536,
  maxCompletedSequences: 2,
  maxRetentionMs: 6e4,
  maxRetainedBytes: 1048576,
  maxUnacknowledgedOutputs: 2
};

// shared/vendor/reploid/settlement/records.js
var STAGE_RECEIPT_SCHEMA = "reploid.stage-receipt/v1";
var OUTPUT_ACKNOWLEDGMENT_SCHEMA = "reploid.output-acknowledgment/v1";
var STAGE_RECEIPT_STATUSES = Object.freeze(["executing", "settled", "failed"]);
var MAX_UNACKNOWLEDGED_OUTPUTS = partition_receiver_policy_default.maxUnacknowledgedOutputs;
if (!Number.isSafeInteger(MAX_UNACKNOWLEDGED_OUTPUTS) || MAX_UNACKNOWLEDGED_OUTPUTS < 0) {
  throw new Error("partition-receiver-policy.json must declare maxUnacknowledgedOutputs as a non-negative integer");
}
var RECEIPT_KEYS = Object.freeze([
  "schema",
  "reservationId",
  "attemptId",
  "routeHash",
  "partitionIndex",
  "participantId",
  "sequence",
  "status",
  "steps",
  "tokens",
  "timing",
  "output",
  "signedAt"
]);
var ACKNOWLEDGMENT_KEYS = Object.freeze(["schema", "reservationId", "attemptId", "routeHash", "requesterId", "count", "chain", "signedAt"]);
var TIMING_KEYS = Object.freeze(["reservedAt", "firstStepAt", "lastStepAt", "closedAt"]);
var OUTPUT_KEYS = Object.freeze(["count", "chain", "done", "stopReason"]);
var BUNDLE_KEYS = Object.freeze(["schema", "reservationId", "attemptId", "identity", "receipts", "acknowledged"]);

// shared/vendor/reploid/settlement/terms.js
var SETTLEMENT_TERMS_SCHEMA = "reploid.settlement-terms/v1";
var SETTLEMENT_ACCEPTANCE_SCHEMA = "reploid.settlement-acceptance/v1";
var SETTLEMENT_STOP_SCHEMA = "reploid.settlement-stop/v1";
var SETTLEMENT_FAULT_SCHEMA = "reploid.settlement-stage-fault/v1";
var TERMS_KEYS = Object.freeze([
  "schema",
  "reservationId",
  "attemptId",
  "routeHash",
  "requesterId",
  "policyDigest",
  "unit",
  "creditsPerOutputToken",
  "maxOutputTokens",
  "maximum",
  "shares",
  "unfinishedTerms",
  "maxUnacknowledgedOutputs",
  "notBefore",
  "deadline",
  "releaseWindowMs",
  "signedAt"
]);
var TERMS_KEYS_BEFORE_K = Object.freeze(TERMS_KEYS.filter((key) => key !== "maxUnacknowledgedOutputs"));
var TERMS_KEYS_WITH_ACCOUNT = Object.freeze([...TERMS_KEYS, "debitAccount"]);
var ACCEPTANCE_KEYS = Object.freeze(["schema", "termsDigest", "reservationId", "attemptId", "participantId", "partitionIndex", "signedAt"]);
var ACCEPTANCE_KEYS_WITH_ACCOUNT = Object.freeze([...ACCEPTANCE_KEYS, "payoutAccount"]);
var STOP_KEYS = Object.freeze(["schema", "reservationId", "attemptId", "requesterId", "acknowledged", "signedAt"]);
var FAULT_KEYS = Object.freeze(["schema", "reservationId", "attemptId", "routeHash", "partitionIndex", "participantId", "signedAt"]);

// shared/vendor/reploid/settlement/charge.js
var coded = (code) => (message) => Object.assign(new Error(message), { code });
var settlementRefusal = coded("OPERATION_RESULT_INVALID");
var invalid = coded("OPERATION_REQUEST_INVALID");
var MESH_OPERATION_SETTLEMENT_RECORD_SCHEMAS = Object.freeze([
  SETTLEMENT_TERMS_SCHEMA,
  OUTPUT_ACKNOWLEDGMENT_SCHEMA,
  SETTLEMENT_ACCEPTANCE_SCHEMA,
  STAGE_RECEIPT_SCHEMA,
  SETTLEMENT_FAULT_SCHEMA,
  SETTLEMENT_STOP_SCHEMA
]);

// shared/vendor/reploid/transport/capability-directory-wire.js
var CAPABILITY_DIRECTORY_MESSAGE = "reploid:capability-directory";

// shared/vendor/reploid/transport/introductions.js
var INTRODUCTION_CONTACT = "reploid:introduction-contact";
var INTRODUCTION_SIGNAL = "reploid:introduction-signal";

// shared/vendor/reploid/transport/owner-pairing.js
var OWNER_PAIRING_REQUEST = "reploid:owner-pairing-request";
var OWNER_PAIRING_RESULT = "reploid:owner-pairing-result";

// shared/vendor/reploid/transport/circle-join.js
var CIRCLE_JOIN_REQUEST = "reploid:circle-join-request";
var CIRCLE_JOIN_RESULT = "reploid:circle-join-result";

// shared/vendor/reploid/transport/connection-diagnostic.js
var CONNECTION_ECHO_REQUEST = "reploid:connection-echo-request";
var CONNECTION_ECHO_RECEIVED = "reploid:connection-echo-received";
var CONNECTION_ECHO_REPLY = "reploid:connection-echo-reply";

// shared/vendor/reploid/transport/message-types.js
var MESH_OPERATION_REQUEST = "reploid:mesh-operation-request";
var MESH_OPERATION_RESULT = "reploid:mesh-operation-result";
var MESH_OPERATION_CANCEL = "reploid:mesh-operation-cancel";
var MESH_OPERATION_RECEIPT = "reploid:mesh-operation-receipt";
var APPLICATION_MESSAGE_TYPES = Object.freeze([
  "sync-request",
  "sync-response",
  "goal-update",
  "reflection-share",
  "artifact-announce",
  "artifact-request",
  "artifact-chunk",
  "artifact-ack",
  "reploid:peer-advertisement",
  "reploid:identity-challenge",
  "reploid:identity-proof",
  "reploid:generation-admit",
  "reploid:generation-admitted",
  // Delivery protocol 1: a provider acknowledges a request frame on arrival (see mesh/request-delivery.js).
  "reploid:request-received",
  "reploid:generation-request",
  "reploid:generation-update",
  "reploid:generation-result",
  "reploid:generation-error",
  "reploid:generation-cancel",
  "reploid:generation-recover",
  "reploid:generation-recovery",
  "reploid:receipt",
  "reploid:target-score-request",
  "reploid:target-score-result",
  MESH_OPERATION_REQUEST,
  MESH_OPERATION_RESULT,
  MESH_OPERATION_CANCEL,
  MESH_OPERATION_RECEIPT,
  "reploid:web-offer",
  "reploid:web-request",
  "reploid:web-response",
  "reploid:web-cancel",
  "reploid:tool-offer",
  "reploid:tool-offer-ack",
  "reploid:custody-request",
  "reploid:custody-response",
  "reploid:custody-offer",
  // Weight supply (artifacts/custody/exchange.js): a consumer's demand announcement and its signed delivery confirmation.
  "reploid:custody-demand",
  "reploid:custody-delivered",
  "ping",
  "pong",
  "raft:request-vote",
  "raft:request-vote-response",
  "raft:append-entries",
  "raft:append-entries-response",
  "raft:client-request",
  "raft:client-response",
  "fl:hello",
  "fl:round-start",
  "fl:update",
  "fl:round-commit",
  "fl:round-failed"
]);
var RTC_MESSAGE_TYPES = Object.freeze([
  ...APPLICATION_MESSAGE_TYPES,
  INTRODUCTION_CONTACT,
  INTRODUCTION_SIGNAL,
  CAPABILITY_DIRECTORY_MESSAGE,
  OWNER_PAIRING_REQUEST,
  OWNER_PAIRING_RESULT,
  CIRCLE_JOIN_REQUEST,
  CIRCLE_JOIN_RESULT,
  CONNECTION_ECHO_REQUEST,
  CONNECTION_ECHO_RECEIVED,
  CONNECTION_ECHO_REPLY
]);
var ROOM_MESSAGE_TYPES = Object.freeze([...APPLICATION_MESSAGE_TYPES, "peer-announce", "peer-leave"]);

// shared/vendor/reploid/mesh/operation-envelope.js
var MESH_OPERATIONS = Object.freeze({
  generate: Object.freeze({ costUnit: "output-token", orderedSplit: true }),
  scoreTargetSequence: Object.freeze({ costUnit: "scored-target-sequence", orderedSplit: false }),
  scoreChoices: Object.freeze({ costUnit: "scored-choice-set", orderedSplit: false }),
  embed: Object.freeze({ costUnit: "embedding", orderedSplit: false })
});
var MESH_OPERATION_ERROR_CODES = Object.freeze({
  UNKNOWN_OPERATION: "UNKNOWN_OPERATION",
  UNSUPPORTED_OPERATION: "UNSUPPORTED_OPERATION",
  OPERATION_OFFER_MISMATCH: "OPERATION_OFFER_MISMATCH",
  OPERATION_GRANT_REVOKED: "OPERATION_GRANT_REVOKED",
  OPERATION_REQUEST_INVALID: "OPERATION_REQUEST_INVALID",
  OPERATION_RESULT_INVALID: "OPERATION_RESULT_INVALID",
  /** The provider's host declined the requester or the request (owner pairing, readiness, closing). */
  OPERATION_REFUSED: "OPERATION_REFUSED",
  /** The provider already runs as many operations as it allows. */
  OPERATION_BUSY: "OPERATION_BUSY"
});
var SPLIT_ROUTES = Object.freeze(["split", "split-local-edges"]);
var WHOLE_MODEL_EXECUTION = Object.freeze({ protection: "plaintext", route: "remote" });

// shared/vendor/reploid/artifacts/generation-terminal.js
var GENERATION_TERMINAL_SCHEMAS = Object.freeze(["reploid.generation-terminal/v1", "reploid.generation-terminal/v2"]);

// shared/vendor/reploid/mesh/generation-settings.js
var GENERATION_SETTINGS_SCHEMA = "reploid.generation-settings/v1";
var GENERATION_SETTINGS_CAPABILITY = Object.freeze({
  schema: GENERATION_SETTINGS_SCHEMA,
  maxOutputTokens: false,
  tools: false,
  outputSchema: false,
  thinking: false
});

// shared/vendor/reploid/mesh/peer-generation.js
var GENERATION_PHASES = Object.freeze(["preparing", "thinking", "writing"]);

// shared/vendor/reploid/mesh/gpu-signature.policy.json
var gpu_signature_policy_default = {
  schema: "reploid.gpu-order-signature/v1",
  profile: "atomic-finish-order-v1",
  workgroups: 64,
  lanes: 32,
  iterations: 128,
  trials: 16,
  seeds: [305419896, 2654435769],
  dataWords: 4096,
  timeoutMs: 5e3
};

// shared/vendor/reploid/mesh/gpu-signature-shader.js
var gpuSignatureShader = `
@group(0) @binding(0) var<uniform> params: vec4u;
@group(0) @binding(1) var<storage, read> data: array<u32>;
@group(0) @binding(2) var<storage, read_write> result: array<atomic<u32>>;
var<workgroup> laneValues: array<u32, ${gpu_signature_policy_default.lanes}>;
@compute @workgroup_size(${gpu_signature_policy_default.lanes})
fn main(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) lane: u32) {
  var value = params.x ^ (group.x * 747796405u) ^ lane;
  for (var i = 0u; i < ${gpu_signature_policy_default.iterations}u; i++) {
    value = value * 1664525u + 1013904223u;
    if (params.y == 1u) { value = value ^ data[value & ${gpu_signature_policy_default.dataWords - 1}u]; }
    value = value ^ (value >> 16u);
  }
  laneValues[lane] = value;
  workgroupBarrier();
  if (lane == 0u) {
    var checksum = 0u;
    for (var i = 0u; i < ${gpu_signature_policy_default.lanes}u; i++) { checksum = checksum ^ laneValues[i]; }
    let ticket = atomicAdd(&result[0], 1u);
    atomicStore(&result[1u + group.x], ticket);
    atomicStore(&result[1u + ${gpu_signature_policy_default.workgroups}u + group.x], checksum);
  }
}`;

// shared/vendor/reploid/transport/partition-data-channel.js
var encoder2 = new TextEncoder();
var decoder = new TextDecoder();

// shared/vendor/reploid/mesh/partitions/partition-generation-request.js
var TEXT_GENERATION_CAPABILITY = Object.freeze({ schema: "reploid.text-generation/v1", usage: "raw-model-tokens/v1" });

// shared/vendor/reploid/mesh/partitions/partition-attempt-queue-policy.json
var partition_attempt_queue_policy_default = {
  schema: "reploid.partition-attempt-queue-policy/v1",
  maxQueuedAttempts: 4,
  maxQueuedPerRequester: 2,
  maxQueueWaitMs: 3e5
};

// shared/vendor/reploid/mesh/partitions/partition-attempt-queue.js
var ATTEMPT_QUEUE_POLICY_SCHEMA = "reploid.partition-attempt-queue-policy/v1";
var POLICY_KEYS = Object.freeze(["schema", "maxQueuedAttempts", "maxQueuedPerRequester", "maxQueueWaitMs"]);
var positive = (value) => Number.isSafeInteger(value) && value > 0;
function validateAttemptQueuePolicy(policy) {
  const keys = policy && typeof policy === "object" && !Array.isArray(policy) ? Object.keys(policy) : [];
  assertPartition(
    keys.length === POLICY_KEYS.length && POLICY_KEYS.every((key) => keys.includes(key)) && policy.schema === ATTEMPT_QUEUE_POLICY_SCHEMA && ["maxQueuedAttempts", "maxQueuedPerRequester", "maxQueueWaitMs"].every((key) => positive(policy[key])) && policy.maxQueuedPerRequester <= policy.maxQueuedAttempts && policy.maxQueueWaitMs <= 2147483647,
    `Explicit ${ATTEMPT_QUEUE_POLICY_SCHEMA} required: ${POLICY_KEYS.join(", ")}`
  );
  return Object.freeze({ ...policy });
}
var ATTEMPT_QUEUE_POLICY = validateAttemptQueuePolicy(partition_attempt_queue_policy_default);

// shared/vendor/reploid/mesh/partitions/partition-route-envelope-policy.json
var partition_route_envelope_policy_default = {
  schema: "reploid.route-envelope-policy/v1",
  undeclaredRoutes: "existing-limits",
  routes: [
    {
      modelIdentity: "sha256:548e65597f85e190d6f0edf38c63569b872a61696c28ec95dce031f913e953db",
      planId: "sha256:7a4ce534baee0945e47adf13bb3bad017038eebb83b509e9d68b1fe01c76a1bf",
      evidence: "artifacts/placement-c-envelope-20261015/README.md",
      cells: [
        { maxConcurrency: 1, maxPromptTokens: 512, maxAnswerTokens: 255 },
        { maxConcurrency: 1, maxPromptTokens: 1024, maxAnswerTokens: 63 },
        { maxConcurrency: 2, maxPromptTokens: 512, maxAnswerTokens: 255 }
      ]
    }
  ]
};

// shared/vendor/reploid/mesh/partitions/partition-route-envelope.js
var ROUTE_ENVELOPE_POLICY_SCHEMA = "reploid.route-envelope-policy/v1";
var digest = (value) => typeof value === "string" && /^sha256:[a-f0-9]{64}$/.test(value);
var positive2 = (value) => Number.isSafeInteger(value) && value > 0;
var exact = (value, keys) => !!value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
function validateRouteEnvelopePolicy(policy) {
  assertPartition(
    exact(policy, ["schema", "undeclaredRoutes", "routes"]) && policy.schema === ROUTE_ENVELOPE_POLICY_SCHEMA && ["existing-limits", "refuse"].includes(policy.undeclaredRoutes) && Array.isArray(policy.routes),
    `Explicit ${ROUTE_ENVELOPE_POLICY_SCHEMA} required: schema, undeclaredRoutes, routes`
  );
  const seen = /* @__PURE__ */ new Set();
  for (const entry of policy.routes) {
    assertPartition(
      exact(entry, ["modelIdentity", "planId", "evidence", "cells"]) && digest(entry.modelIdentity) && digest(entry.planId) && typeof entry.evidence === "string" && entry.evidence.length > 0 && Array.isArray(entry.cells) && entry.cells.length > 0 && entry.cells.every((cell) => exact(cell, ["maxConcurrency", "maxPromptTokens", "maxAnswerTokens"]) && positive2(cell.maxConcurrency) && positive2(cell.maxPromptTokens) && positive2(cell.maxAnswerTokens)),
      "Invalid route envelope entry"
    );
    const key = entry.modelIdentity + "/" + entry.planId;
    assertPartition(!seen.has(key), "Duplicate route envelope entry");
    seen.add(key);
  }
  return Object.freeze(structuredClone(policy));
}
var ROUTE_ENVELOPE_POLICY = validateRouteEnvelopePolicy(partition_route_envelope_policy_default);

// shared/vendor/reploid/mesh/partitions/partition-summary.js
var STAGE_RUNTIME_KEYS = Object.freeze([
  "executionMs",
  "inputUploadMs",
  "encodeMs",
  "submitWaitMs",
  "activationReadbackMs",
  "logitsMs",
  "gpuKernelsMs",
  "logitsReadbackMs",
  "samplingMs"
]);
var TRANSPORT_KEYS = Object.freeze(["authorizationMs", "readyWaitMs", "payloadUploadMs", "responseWaitMs", "acceptanceMs", "totalMs"]);

// shared/vendor/reploid/mesh/partitions/partition-entry.js
var ATTEMPT_STATES = Object.freeze(["queued", "executing"]);

// shared/vendor/reploid/config/transport-defaults.json
var transport_defaults_default = {
  DEFAULT_SIGNAL_POLL_TIMEOUT_MS: 5e3,
  DEFAULT_SIGNAL_FAILURE_THRESHOLD: 3,
  DEFAULT_SIGNAL_POLL_BACKOFF_BASE_MS: 1e3,
  DEFAULT_SIGNAL_POLL_BACKOFF_MAX_MS: 3e4,
  pollIntervalMs: 1e3
};

// shared/vendor/reploid/transport/signaling.js
var SIGNAL_TYPES = Object.freeze({
  OFFER: "offer",
  ANSWER: "answer",
  ICE_CANDIDATE: "ice-candidate",
  CLOSE: "close",
  PING: "ping"
});
var DEFAULT_SIGNAL_POLL_TIMEOUT_MS = transport_defaults_default.DEFAULT_SIGNAL_POLL_TIMEOUT_MS;
var DEFAULT_SIGNAL_FAILURE_THRESHOLD = transport_defaults_default.DEFAULT_SIGNAL_FAILURE_THRESHOLD;
var DEFAULT_SIGNAL_POLL_BACKOFF_BASE_MS = transport_defaults_default.DEFAULT_SIGNAL_POLL_BACKOFF_BASE_MS;
var DEFAULT_SIGNAL_POLL_BACKOFF_MAX_MS = transport_defaults_default.DEFAULT_SIGNAL_POLL_BACKOFF_MAX_MS;

// shared/vendor/reploid/transport/assignment.js
var P2P_TRANSPORT_STATES = Object.freeze({
  IDLE: "idle",
  CONNECTING: "connecting",
  CONNECTED: "connected",
  CLOSING: "closing",
  CLOSED: "closed",
  FAILED: "failed"
});

// shared/vendor/reploid/mesh/partitions/partition-route-ranking.js
var POLICY_GROUPS = Object.freeze({
  prices: ["latencyPerMs", "queueingPerMs", "transferPerMs", "preparationPerMs", "refundPerFailure", "retryPerFailure"],
  unknown: ["prefillMsPerToken", "decodeMsPerToken", "transferMsPerToken", "openingMs", "maxObservationAgeMs"],
  readiness: ["priorAttempts", "priorRefusals"],
  failure: ["priorAttempts", "priorFailures"],
  reserve: ["spareSlots", "perMissingSlot"]
});
var COMPONENTS = Object.freeze(["latency", "queueing", "transfer", "preparation", "readiness", "failure", "reserve"]);

// shared/vendor/reploid/mesh/partitions/partition-preparation-progress.js
var STATUSES = Object.freeze(["preparing", "prepared", "cancelling", "cancelled", "timed-out", "failed"]);

// self/shared/change-passport/contract.js
var CHANGE_PASSPORT_SCHEMA = "change.passport/v1";
var CHANGE_PASSPORT_EVENT_SCHEMA = "change.passport-event/v1";
var CHANGE_PASSPORT_EXPORT_SCHEMA = "change.passport-export/v1";
var CHANGE_CLASSES = Object.freeze([
  "model",
  "prompt",
  "agent_tool",
  "agent_policy",
  "agent_configuration",
  "source_patch"
]);
var CHANGE_PASSPORT_EVENT_TYPES = Object.freeze([
  "passport.created",
  "proposal.recorded",
  "evidence.admitted",
  "evidence.excluded",
  "evidence.frozen",
  "evidence.invalidated",
  "objection.recorded",
  "evaluation.recorded",
  "review.recorded",
  "decision.recorded",
  "effect.requested",
  "effect.recorded",
  "outcome.recorded",
  "trigger.declared",
  "trigger.observed",
  "decision.reopened",
  "decision.revoked",
  "rollback.requested",
  "rollback.recorded",
  "passport.superseded"
]);
var EVENT_TYPE_SET = new Set(CHANGE_PASSPORT_EVENT_TYPES);
var HASH_PATTERN = /^sha256:[a-f0-9]{64}$/;
var SAFE_ID_PATTERN = /^[a-zA-Z0-9._:@/+~-]+$/;
var isObject2 = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
var cloneJson = (value) => JSON.parse(JSON.stringify(value));
var canonicalChangePassportJson = (value) => {
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("Change Passport contains a non-finite number");
    return Object.is(value, -0) ? "0" : JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalChangePassportJson).join(",")}]`;
  }
  if (isObject2(value)) {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalChangePassportJson(value[key])}`).join(",")}}`;
  }
  throw new Error(`Change Passport contains unsupported ${typeof value}`);
};
async function hashChangePassportValue(value, cryptoApi = globalThis.crypto) {
  if (!cryptoApi?.subtle) throw new Error("SHA-256 is unavailable");
  const digest2 = await cryptoApi.subtle.digest(
    "SHA-256",
    encodeBytes(canonicalChangePassportJson(value))
  );
  return `sha256:${Array.from(new Uint8Array(digest2)).map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}
var requiredText = (value, label, max = 4e3) => {
  const normalized = String(value ?? "").trim();
  if (!normalized) throw new Error(`${label} is required`);
  if (normalized.length > max) throw new Error(`${label} exceeds ${max} characters`);
  return normalized;
};
var optionalText = (value, max = 4e3) => {
  const normalized = String(value ?? "").trim();
  if (!normalized) return null;
  if (normalized.length > max) throw new Error(`text exceeds ${max} characters`);
  return normalized;
};
var requiredId = (value, label) => {
  const normalized = requiredText(value, label, 500);
  if (!SAFE_ID_PATTERN.test(normalized)) {
    throw new Error(`${label} contains unsupported characters`);
  }
  return normalized;
};
var requiredHash = (value, label) => {
  const normalized = requiredText(value, label, 80).toLowerCase();
  if (!HASH_PATTERN.test(normalized)) throw new Error(`${label} must be a SHA-256 identity`);
  return normalized;
};
var optionalHash = (value, label) => value === void 0 || value === null || value === "" ? null : requiredHash(value, label);
var requiredTimestamp = (value, label) => {
  const normalized = requiredText(value, label, 64);
  if (!Number.isFinite(Date.parse(normalized))) throw new Error(`${label} must be an ISO timestamp`);
  return normalized;
};
var stringArray = (value, label, { allowEmpty = true } = {}) => {
  if (!Array.isArray(value) || !allowEmpty && value.length === 0) {
    throw new Error(`${label} must be ${allowEmpty ? "an" : "a non-empty"} array`);
  }
  return [...new Set(value.map((entry, index) => requiredText(entry, `${label}[${index}]`, 1e3)))];
};
var normalizeActor = (actor = {}) => ({
  authorityId: requiredId(actor.authorityId, "actor.authorityId"),
  organizationId: requiredId(actor.organizationId, "actor.organizationId"),
  role: requiredId(actor.role, "actor.role"),
  authentication: {
    kind: requiredId(actor.authentication?.kind || "identity_signature", "actor.authentication.kind"),
    subject: optionalText(actor.authentication?.subject, 1e3),
    contextHash: optionalHash(actor.authentication?.contextHash, "actor.authentication.contextHash")
  }
});
var normalizeRepository = (repository = {}) => ({
  provider: requiredId(repository.provider || "github", "proposal.repository.provider"),
  owner: requiredId(repository.owner, "proposal.repository.owner"),
  name: requiredId(repository.name, "proposal.repository.name"),
  repositoryId: requiredId(repository.repositoryId, "proposal.repository.repositoryId"),
  installationId: Number.isInteger(Number(repository.installationId)) ? Number(repository.installationId) : null,
  defaultBranch: requiredId(repository.defaultBranch || "main", "proposal.repository.defaultBranch"),
  visibility: ["public", "private", "internal"].includes(repository.visibility) ? repository.visibility : "private"
});
var normalizeProposal = (proposal = {}) => ({
  proposalId: requiredId(proposal.proposalId, "proposal.proposalId"),
  title: requiredText(proposal.title, "proposal.title", 500),
  summary: requiredText(proposal.summary, "proposal.summary", 4e3),
  repository: normalizeRepository(proposal.repository),
  pullRequestNumber: Number.isInteger(Number(proposal.pullRequestNumber)) ? Number(proposal.pullRequestNumber) : null,
  baseRevision: requiredText(proposal.baseRevision, "proposal.baseRevision", 160),
  candidateRevision: requiredText(proposal.candidateRevision, "proposal.candidateRevision", 160),
  baselineHash: requiredHash(proposal.baselineHash, "proposal.baselineHash"),
  candidateHash: requiredHash(proposal.candidateHash, "proposal.candidateHash"),
  manifestHash: requiredHash(proposal.manifestHash, "proposal.manifestHash"),
  target: {
    kind: requiredId(proposal.target?.kind, "proposal.target.kind"),
    targetId: requiredId(proposal.target?.targetId, "proposal.target.targetId"),
    environment: requiredId(proposal.target?.environment, "proposal.target.environment")
  },
  proposerAuthorityId: requiredId(proposal.proposerAuthorityId, "proposal.proposerAuthorityId")
});
var normalizeEvaluator = (evaluator = {}) => ({
  evaluatorId: requiredId(evaluator.evaluatorId, "evaluator.evaluatorId"),
  authorityId: requiredId(evaluator.authorityId, "evaluator.authorityId"),
  version: requiredText(evaluator.version, "evaluator.version", 160),
  evaluatorHash: requiredHash(evaluator.evaluatorHash, "evaluator.evaluatorHash"),
  suiteHash: requiredHash(evaluator.suiteHash, "evaluator.suiteHash"),
  contractHash: requiredHash(evaluator.contractHash, "evaluator.contractHash"),
  frozenBeforeCandidate: evaluator.frozenBeforeCandidate === true
});
var normalizeRollback = (rollback = {}) => ({
  kind: requiredId(rollback.kind, "rollback.kind"),
  targetId: requiredId(rollback.targetId, "rollback.targetId"),
  revision: requiredText(rollback.revision, "rollback.revision", 160),
  artifactHash: requiredHash(rollback.artifactHash, "rollback.artifactHash"),
  authorityId: requiredId(rollback.authorityId, "rollback.authorityId")
});
var normalizeBudget = (budget = {}) => {
  const normalized = {
    calls: Number(budget.calls),
    elapsedMilliseconds: Number(budget.elapsedMilliseconds),
    costAmount: Number(budget.costAmount),
    costUnit: requiredText(budget.costUnit, "budget.costUnit", 80)
  };
  for (const [key, value] of Object.entries(normalized)) {
    if (key === "costUnit") continue;
    if (!Number.isFinite(value) || value < 0) throw new Error(`budget.${key} must be non-negative`);
  }
  return normalized;
};
function normalizeChangePassportStart(input = {}) {
  const changeClass = requiredId(input.changeClass, "changeClass");
  if (!CHANGE_CLASSES.includes(changeClass)) throw new Error("changeClass is unsupported");
  const evidenceCutoff = requiredTimestamp(input.evidenceCutoff, "evidenceCutoff");
  const createdAt = requiredTimestamp(input.createdAt, "createdAt");
  if (Date.parse(evidenceCutoff) > Date.parse(createdAt)) {
    throw new Error("evidenceCutoff cannot be after createdAt");
  }
  const policy = cloneJson(input.policy || {});
  policy.schema = requiredText(policy.schema, "policy.schema", 120);
  policy.policyId = requiredId(policy.policyId, "policy.policyId");
  policy.version = requiredText(policy.version, "policy.version", 120);
  policy.policyHash = requiredHash(policy.policyHash, "policy.policyHash");
  const proposal = normalizeProposal(input.proposal);
  const evaluator = normalizeEvaluator(input.evaluator);
  if (proposal.proposerAuthorityId === evaluator.authorityId) {
    throw new Error("proposer and evaluator authority must be distinct");
  }
  return {
    passportId: requiredId(input.passportId, "passportId"),
    organizationId: requiredId(input.organizationId, "organizationId"),
    changeClass,
    proposal,
    policy,
    evaluator,
    budget: normalizeBudget(input.budget),
    rollback: normalizeRollback(input.rollback),
    evidenceCutoff,
    createdAt,
    sourceEpisode: input.sourceEpisode ? {
      schema: requiredText(input.sourceEpisode.schema, "sourceEpisode.schema", 120),
      episodeId: requiredId(input.sourceEpisode.episodeId, "sourceEpisode.episodeId"),
      projectionHash: requiredHash(input.sourceEpisode.projectionHash, "sourceEpisode.projectionHash")
    } : null
  };
}
var normalizeEvidencePayload = (payload = {}, excluded = false) => ({
  evidenceId: requiredId(payload.evidenceId, "evidence.evidenceId"),
  kind: requiredId(payload.kind, "evidence.kind"),
  digest: requiredHash(payload.digest, "evidence.digest"),
  source: requiredText(payload.source, "evidence.source", 1e3),
  uri: optionalText(payload.uri, 2e3),
  summary: requiredText(payload.summary, "evidence.summary", 4e3),
  observedAt: requiredTimestamp(payload.observedAt, "evidence.observedAt"),
  custody: {
    mode: requiredId(payload.custody?.mode || "reference_only", "evidence.custody.mode"),
    accessRequired: payload.custody?.accessRequired !== false,
    retention: requiredText(payload.custody?.retention || "source_owned", "evidence.custody.retention", 500)
  },
  reason: excluded ? requiredText(payload.reason, "evidence.reason", 2e3) : null
});
var normalizeTrigger = (payload = {}, observed = false) => ({
  ruleId: requiredId(payload.ruleId, "trigger.ruleId"),
  sourceKind: requiredId(payload.sourceKind, "trigger.sourceKind"),
  observationKind: requiredId(payload.observationKind, "trigger.observationKind"),
  targetId: requiredId(payload.targetId, "trigger.targetId"),
  action: requiredId(payload.action, "trigger.action"),
  condition: isObject2(payload.condition) ? cloneJson(payload.condition) : !observed && isObject2(payload.match) ? cloneJson(payload.match) : {},
  sensorAuthorityId: requiredId(payload.sensorAuthorityId, "trigger.sensorAuthorityId"),
  observationHash: observed ? requiredHash(payload.observationHash, "trigger.observationHash") : optionalHash(payload.observationHash, "trigger.observationHash"),
  observedAt: observed ? requiredTimestamp(payload.observedAt, "trigger.observedAt") : null,
  freshnessMilliseconds: Number.isFinite(Number(payload.freshnessMilliseconds)) ? Number(payload.freshnessMilliseconds) : null,
  deduplicationKey: observed ? requiredId(payload.deduplicationKey, "trigger.deduplicationKey") : null
});
function normalizeChangePassportEventPayload(type, payload = {}) {
  switch (type) {
    case "passport.created":
      return normalizeChangePassportStart(payload);
    case "proposal.recorded":
      return normalizeProposal(payload);
    case "evidence.admitted":
      return normalizeEvidencePayload(payload, false);
    case "evidence.excluded":
      return normalizeEvidencePayload(payload, true);
    case "evidence.frozen":
      return {
        manifestHash: requiredHash(payload.manifestHash, "evidence.manifestHash"),
        evidenceIds: stringArray(payload.evidenceIds, "evidence.evidenceIds", { allowEmpty: false }).sort(),
        cutoff: requiredTimestamp(payload.cutoff, "evidence.cutoff")
      };
    case "evidence.invalidated":
      return {
        evidenceId: requiredId(payload.evidenceId, "evidence.evidenceId"),
        reason: requiredText(payload.reason, "evidence.reason", 2e3),
        invalidationHash: requiredHash(payload.invalidationHash, "evidence.invalidationHash")
      };
    case "objection.recorded":
      return {
        objectionId: requiredId(payload.objectionId, "objection.objectionId"),
        statement: requiredText(payload.statement, "objection.statement", 4e3),
        evidenceIds: stringArray(payload.evidenceIds || [], "objection.evidenceIds"),
        severity: ["blocking", "non_blocking"].includes(payload.severity) ? payload.severity : "blocking",
        resolution: null
      };
    case "evaluation.recorded":
      return {
        evaluationId: requiredId(payload.evaluationId, "evaluation.evaluationId"),
        evaluatorId: requiredId(payload.evaluatorId, "evaluation.evaluatorId"),
        evaluatorAuthorityId: requiredId(payload.evaluatorAuthorityId, "evaluation.evaluatorAuthorityId"),
        evaluatorHash: requiredHash(payload.evaluatorHash, "evaluation.evaluatorHash"),
        suiteHash: requiredHash(payload.suiteHash, "evaluation.suiteHash"),
        contractHash: requiredHash(payload.contractHash, "evaluation.contractHash"),
        baselineHash: requiredHash(payload.baselineHash, "evaluation.baselineHash"),
        candidateHash: requiredHash(payload.candidateHash, "evaluation.candidateHash"),
        evidenceManifestHash: requiredHash(payload.evidenceManifestHash, "evaluation.evidenceManifestHash"),
        conclusion: ["pass", "fail", "inconclusive"].includes(payload.conclusion) ? payload.conclusion : (() => {
          throw new Error("evaluation.conclusion is invalid");
        })(),
        metrics: Array.isArray(payload.metrics) ? cloneJson(payload.metrics) : [],
        limitations: stringArray(payload.limitations || [], "evaluation.limitations"),
        observedAt: requiredTimestamp(payload.observedAt, "evaluation.observedAt")
      };
    case "review.recorded":
      return {
        reviewId: requiredId(payload.reviewId, "review.reviewId"),
        verdict: ["approve", "reject", "contest", "unresolved", "request_evidence"].includes(payload.verdict) ? payload.verdict : (() => {
          throw new Error("review.verdict is invalid");
        })(),
        rationale: requiredText(payload.rationale, "review.rationale", 4e3),
        resolvesObjectionIds: stringArray(payload.resolvesObjectionIds || [], "review.resolvesObjectionIds"),
        evidenceIds: stringArray(payload.evidenceIds || [], "review.evidenceIds")
      };
    case "decision.recorded":
      return {
        decisionId: requiredId(payload.decisionId, "decision.decisionId"),
        state: ["approved", "rejected", "unresolved"].includes(payload.state) ? payload.state : (() => {
          throw new Error("decision.state is invalid");
        })(),
        policyHash: requiredHash(payload.policyHash, "decision.policyHash"),
        evaluationIds: stringArray(payload.evaluationIds, "decision.evaluationIds", { allowEmpty: false }).sort(),
        reviewIds: stringArray(payload.reviewIds, "decision.reviewIds", { allowEmpty: false }).sort(),
        rationale: requiredText(payload.rationale, "decision.rationale", 4e3)
      };
    case "effect.requested":
      return {
        effectId: requiredId(payload.effectId, "effect.effectId"),
        kind: requiredId(payload.kind, "effect.kind"),
        targetId: requiredId(payload.targetId, "effect.targetId"),
        candidateHash: requiredHash(payload.candidateHash, "effect.candidateHash"),
        decisionEventHash: requiredHash(payload.decisionEventHash, "effect.decisionEventHash"),
        idempotencyKey: requiredId(payload.idempotencyKey, "effect.idempotencyKey")
      };
    case "effect.recorded":
      return {
        effectId: requiredId(payload.effectId, "effect.effectId"),
        status: ["applied", "failed"].includes(payload.status) ? payload.status : (() => {
          throw new Error("effect.status is invalid");
        })(),
        targetId: requiredId(payload.targetId, "effect.targetId"),
        candidateHash: requiredHash(payload.candidateHash, "effect.candidateHash"),
        externalReference: requiredText(payload.externalReference, "effect.externalReference", 2e3),
        observedAt: requiredTimestamp(payload.observedAt, "effect.observedAt"),
        failureReason: payload.status === "failed" ? requiredText(payload.failureReason, "effect.failureReason", 2e3) : null
      };
    case "outcome.recorded":
      return {
        outcomeId: requiredId(payload.outcomeId, "outcome.outcomeId"),
        effectId: requiredId(payload.effectId, "outcome.effectId"),
        observationHash: requiredHash(payload.observationHash, "outcome.observationHash"),
        source: requiredText(payload.source, "outcome.source", 1e3),
        status: requiredId(payload.status, "outcome.status"),
        summary: requiredText(payload.summary, "outcome.summary", 4e3),
        observedAt: requiredTimestamp(payload.observedAt, "outcome.observedAt")
      };
    case "trigger.declared":
      return normalizeTrigger(payload, false);
    case "trigger.observed":
      return normalizeTrigger(payload, true);
    case "decision.reopened":
      return {
        reopeningId: requiredId(payload.reopeningId, "reopening.reopeningId"),
        ruleId: requiredId(payload.ruleId, "reopening.ruleId"),
        triggerEventHash: requiredHash(payload.triggerEventHash, "reopening.triggerEventHash"),
        requestedAction: requiredId(payload.requestedAction, "reopening.requestedAction"),
        reason: requiredText(payload.reason, "reopening.reason", 4e3)
      };
    case "decision.revoked":
      return {
        revocationId: requiredId(payload.revocationId, "revocation.revocationId"),
        reason: requiredText(payload.reason, "revocation.reason", 4e3),
        basisEventHashes: stringArray(payload.basisEventHashes, "revocation.basisEventHashes", { allowEmpty: false }).map((hash, index) => requiredHash(hash, `revocation.basisEventHashes[${index}]`)).sort()
      };
    case "rollback.requested":
      return {
        rollbackId: requiredId(payload.rollbackId, "rollback.rollbackId"),
        effectId: requiredId(payload.effectId, "rollback.effectId"),
        rollbackArtifactHash: requiredHash(payload.rollbackArtifactHash, "rollback.rollbackArtifactHash"),
        targetId: requiredId(payload.targetId, "rollback.targetId"),
        idempotencyKey: requiredId(payload.idempotencyKey, "rollback.idempotencyKey"),
        authorityId: requiredId(payload.authorityId, "rollback.authorityId"),
        reason: requiredText(payload.reason, "rollback.reason", 4e3)
      };
    case "rollback.recorded":
      return {
        rollbackId: requiredId(payload.rollbackId, "rollback.rollbackId"),
        status: ["started", "succeeded", "failed"].includes(payload.status) ? payload.status : (() => {
          throw new Error("rollback.status is invalid");
        })(),
        externalReference: requiredText(payload.externalReference, "rollback.externalReference", 2e3),
        observedAt: requiredTimestamp(payload.observedAt, "rollback.observedAt"),
        failureReason: payload.status === "failed" ? requiredText(payload.failureReason, "rollback.failureReason", 2e3) : null
      };
    case "passport.superseded":
      return {
        successorPassportId: requiredId(payload.successorPassportId, "passport.successorPassportId"),
        reason: requiredText(payload.reason, "passport.reason", 4e3)
      };
    default:
      throw new Error(`Unsupported Change Passport event type: ${type}`);
  }
}
var eventHashInput = (event) => {
  const unsigned = cloneJson(event);
  delete unsigned.eventHash;
  delete unsigned.signature;
  return unsigned;
};
var eventByHash = (events, hash) => events.find((event) => event.eventHash === hash) || null;
function validateChangePassportTransition(events = [], type, payload, actor = {}) {
  if (!EVENT_TYPE_SET.has(type)) throw new Error(`Unsupported Change Passport event type: ${type}`);
  const normalizedActor = normalizeActor(actor);
  const normalizedPayload = normalizeChangePassportEventPayload(type, payload);
  if (events.length === 0) {
    if (type !== "passport.created") throw new Error("The first event must be passport.created");
    if (normalizedActor.organizationId !== normalizedPayload.organizationId) {
      throw new Error("creator organization does not match the passport organization");
    }
    return { actor: normalizedActor, payload: normalizedPayload };
  }
  if (type === "passport.created") throw new Error("passport.created can occur only once");
  const projection = projectChangePassportEvents(events, {
    valid: true,
    reasons: [],
    eventCount: events.length,
    headHash: events.at(-1)?.eventHash || null,
    validSignatures: events.length
  });
  if (!projection) throw new Error("Passport event history cannot be projected");
  if (projection.supersededBy) throw new Error("A superseded passport is terminal");
  if (normalizedActor.organizationId !== projection.organizationId) {
    throw new Error("actor organization does not match the passport organization");
  }
  if (type === "proposal.recorded") {
    if (projection.decision.state !== "proposed" || projection.evidence.state !== "collecting") {
      throw new Error("proposal can be replaced only before evidence freezes");
    }
    if (normalizedPayload.proposalId !== projection.proposal.proposalId) {
      throw new Error("proposal.recorded cannot replace the frozen proposal identity");
    }
  }
  if (["evidence.admitted", "evidence.excluded"].includes(type) && projection.evidence.state !== "collecting") {
    throw new Error("evidence cannot change after the evidence manifest freezes");
  }
  if (type === "evidence.frozen") {
    if (projection.evidence.state !== "collecting") throw new Error("evidence can freeze only once");
    if (projection.evidence.admitted.length === 0) throw new Error("evidence cannot freeze empty");
    const admittedIds = projection.evidence.admitted.map((item) => item.evidenceId).sort();
    if (canonicalChangePassportJson(admittedIds) !== canonicalChangePassportJson(normalizedPayload.evidenceIds)) {
      throw new Error("evidence freeze IDs do not match admitted evidence");
    }
  }
  if (type === "evaluation.recorded") {
    if (projection.evidence.state !== "frozen") throw new Error("evaluation requires frozen evidence");
    if (normalizedActor.authorityId !== projection.evaluator.authorityId) {
      throw new Error("evaluation actor does not match the frozen evaluator authority");
    }
    for (const [field, expected] of [
      ["evaluatorId", projection.evaluator.evaluatorId],
      ["evaluatorAuthorityId", projection.evaluator.authorityId],
      ["evaluatorHash", projection.evaluator.evaluatorHash],
      ["suiteHash", projection.evaluator.suiteHash],
      ["contractHash", projection.evaluator.contractHash],
      ["baselineHash", projection.proposal.baselineHash],
      ["candidateHash", projection.proposal.candidateHash],
      ["evidenceManifestHash", projection.evidence.manifestHash]
    ]) {
      if (normalizedPayload[field] !== expected) throw new Error(`evaluation ${field} mismatch`);
    }
    if (projection.evaluations.some((entry) => entry.evaluationId === normalizedPayload.evaluationId)) {
      throw new Error("evaluation identity is already recorded");
    }
  }
  if (type === "trigger.declared") {
    const rule = (projection.policy.reopeningRules || []).find((entry) => entry.ruleId === normalizedPayload.ruleId);
    if (!rule) throw new Error("declared trigger is not present in the frozen policy");
    for (const field of [
      "sourceKind",
      "observationKind",
      "targetId",
      "action",
      "sensorAuthorityId",
      "freshnessMilliseconds"
    ]) {
      if (normalizedPayload[field] !== rule[field]) throw new Error(`declared trigger ${field} mismatch`);
    }
    if (canonicalChangePassportJson(normalizedPayload.condition) !== canonicalChangePassportJson(rule.match)) {
      throw new Error("declared trigger condition mismatch");
    }
    if (projection.triggers.declared.some((entry) => entry.ruleId === normalizedPayload.ruleId)) {
      throw new Error("trigger rule is already declared");
    }
  }
  if (type === "decision.recorded") {
    if (projection.evidence.state !== "frozen") throw new Error("decision requires frozen evidence");
    if (normalizedPayload.policyHash !== projection.policy.policyHash) {
      throw new Error("decision policyHash mismatch");
    }
    const evaluationIds = new Set(projection.evaluations.map((entry) => entry.evaluationId));
    if (normalizedPayload.evaluationIds.some((id) => !evaluationIds.has(id))) {
      throw new Error("decision references an unknown evaluation");
    }
    const reviewIds = new Set(projection.reviews.map((entry) => entry.reviewId));
    if (normalizedPayload.reviewIds.some((id) => !reviewIds.has(id))) {
      throw new Error("decision references an unknown review");
    }
  }
  if (type === "effect.requested") {
    if (projection.decision.state !== "approved") throw new Error("effect requires an approved decision");
    if (normalizedPayload.candidateHash !== projection.proposal.candidateHash) {
      throw new Error("effect candidateHash mismatch");
    }
    const decisionEvent = eventByHash(events, normalizedPayload.decisionEventHash);
    if (decisionEvent?.type !== "decision.recorded" || decisionEvent.payload?.state !== "approved") {
      throw new Error("effect must bind the active approved decision event");
    }
    if (projection.effect.requests.some((entry) => entry.effectId === normalizedPayload.effectId)) {
      throw new Error("effect identity is already requested");
    }
  }
  if (type === "effect.recorded") {
    const request = projection.effect.requests.find((entry) => entry.effectId === normalizedPayload.effectId);
    if (!request) throw new Error("effect result requires a matching request");
    if (request.targetId !== normalizedPayload.targetId || request.candidateHash !== normalizedPayload.candidateHash) {
      throw new Error("effect result does not match its request");
    }
  }
  if (type === "trigger.observed") {
    if (!projection.triggers.declared.some((entry) => entry.ruleId === normalizedPayload.ruleId)) {
      throw new Error("observed trigger rule is not declared");
    }
    if (projection.triggers.observed.some((entry) => entry.deduplicationKey === normalizedPayload.deduplicationKey)) {
      throw new Error("trigger observation is a duplicate");
    }
  }
  if (type === "decision.reopened") {
    const trigger = eventByHash(events, normalizedPayload.triggerEventHash);
    if (trigger?.type !== "trigger.observed" || trigger.payload?.ruleId !== normalizedPayload.ruleId) {
      throw new Error("reopening requires the matching observed trigger event");
    }
    if (!["approved", "reopened"].includes(projection.decision.state)) {
      throw new Error("only an approved or reopened decision can reopen");
    }
  }
  if (type === "rollback.requested") {
    if (!["applied", "degraded", "rollback_failed"].includes(projection.effect.state)) {
      throw new Error("rollback requires an applied, degraded, or previously failed rollback effect");
    }
    if (!["reopened", "revoked"].includes(projection.decision.state)) {
      throw new Error("rollback requires a reopened or revoked decision");
    }
    if (normalizedPayload.authorityId !== projection.rollback.authorityId) {
      throw new Error("rollback authority does not match the frozen contract");
    }
    if (normalizedPayload.rollbackArtifactHash !== projection.rollback.artifactHash) {
      throw new Error("rollback artifact does not match the frozen contract");
    }
    if (projection.effect.rollbackRequests.some((entry) => entry.rollbackId === normalizedPayload.rollbackId)) {
      throw new Error("rollback identity is already requested");
    }
  }
  if (type === "rollback.recorded") {
    if (!projection.effect.rollbackRequests.some((entry) => entry.rollbackId === normalizedPayload.rollbackId)) {
      throw new Error("rollback result requires a matching request");
    }
  }
  return { actor: normalizedActor, payload: normalizedPayload };
}
async function verifyChangePassportEvents(events = [], cryptoApi = globalThis.crypto) {
  const reasons = [];
  let previousHash = null;
  let passportId = null;
  let validSignatures = 0;
  for (let index = 0; index < events.length; index += 1) {
    const event = events[index];
    if (event?.schema !== CHANGE_PASSPORT_EVENT_SCHEMA) reasons.push(`event ${index} schema mismatch`);
    if (event?.sequence !== index + 1) reasons.push(`event ${index} sequence mismatch`);
    if (event?.previousEventHash !== previousHash) reasons.push(`event ${index} previous hash mismatch`);
    if (index === 0) passportId = event?.passportId || null;
    else if (event?.passportId !== passportId) reasons.push(`event ${index} passportId mismatch`);
    if (!EVENT_TYPE_SET.has(event?.type)) reasons.push(`event ${index} type unsupported`);
    try {
      const expectedHash = await hashChangePassportValue(eventHashInput(event), cryptoApi);
      if (event?.eventHash !== expectedHash) reasons.push(`event ${index} hash mismatch`);
    } catch (error) {
      reasons.push(`event ${index} hash failed: ${error.message}`);
    }
    if (await verifyEventSignature(event, cryptoApi)) validSignatures += 1;
    else reasons.push(`event ${index} signature invalid`);
    try {
      validateChangePassportTransition(events.slice(0, index), event.type, event.payload, event.actor);
    } catch (error) {
      reasons.push(`event ${index} transition invalid: ${error.message}`);
    }
    previousHash = event?.eventHash || null;
  }
  return {
    valid: events.length > 0 && reasons.length === 0,
    eventCount: events.length,
    validSignatures,
    headHash: previousHash,
    passportId,
    reasons
  };
}
function projectChangePassportEvents(events = [], integrity = null) {
  if (events.length === 0 || events[0]?.type !== "passport.created") return null;
  const started = events[0].payload;
  const projection = {
    schema: CHANGE_PASSPORT_SCHEMA,
    passportId: started.passportId,
    organizationId: started.organizationId,
    changeClass: started.changeClass,
    proposal: cloneJson(started.proposal),
    policy: cloneJson(started.policy),
    evaluator: cloneJson(started.evaluator),
    budget: cloneJson(started.budget),
    rollback: cloneJson(started.rollback),
    evidenceCutoff: started.evidenceCutoff,
    createdAt: started.createdAt,
    updatedAt: events[0].timestamp,
    sourceEpisode: cloneJson(started.sourceEpisode),
    evidence: {
      state: "collecting",
      manifestHash: null,
      admitted: [],
      excluded: [],
      invalidations: []
    },
    decision: {
      state: "proposed",
      current: null,
      history: [],
      reopenings: [],
      revocations: []
    },
    effect: {
      state: "not_applied",
      current: null,
      requests: [],
      history: [],
      rollbackRequests: [],
      rollbackHistory: []
    },
    objections: [],
    evaluations: [],
    reviews: [],
    outcomes: [],
    triggers: { declared: [], observed: [] },
    supersededBy: null,
    integrity: integrity || {
      valid: false,
      eventCount: events.length,
      validSignatures: 0,
      headHash: events.at(-1)?.eventHash || null,
      reasons: ["integrity not verified"]
    }
  };
  for (const event of events.slice(1)) {
    const payload = cloneJson(event.payload);
    const withEvent = { ...payload, eventHash: event.eventHash, actor: cloneJson(event.actor) };
    projection.updatedAt = event.timestamp;
    switch (event.type) {
      case "proposal.recorded":
        projection.proposal = payload;
        break;
      case "evidence.admitted":
        projection.evidence.admitted = [
          ...projection.evidence.admitted.filter((entry) => entry.evidenceId !== payload.evidenceId),
          withEvent
        ];
        projection.evidence.state = "collecting";
        projection.evidence.manifestHash = null;
        break;
      case "evidence.excluded":
        projection.evidence.excluded = [
          ...projection.evidence.excluded.filter((entry) => entry.evidenceId !== payload.evidenceId),
          withEvent
        ];
        break;
      case "evidence.frozen":
        projection.evidence.state = "frozen";
        projection.evidence.manifestHash = payload.manifestHash;
        break;
      case "evidence.invalidated":
        projection.evidence.state = "invalidated";
        projection.evidence.invalidations.push(withEvent);
        break;
      case "objection.recorded":
        projection.objections.push(withEvent);
        if (projection.decision.state === "proposed") projection.decision.state = "contested";
        break;
      case "evaluation.recorded":
        projection.evaluations.push(withEvent);
        break;
      case "review.recorded":
        projection.reviews.push(withEvent);
        for (const objectionId of payload.resolvesObjectionIds) {
          const objection = projection.objections.find((entry) => entry.objectionId === objectionId);
          if (objection) objection.resolution = payload.reviewId;
        }
        if (payload.verdict === "contest") projection.decision.state = "contested";
        break;
      case "decision.recorded":
        projection.decision.state = payload.state;
        projection.decision.current = withEvent;
        projection.decision.history.push(withEvent);
        break;
      case "effect.requested":
        projection.effect.requests.push(withEvent);
        break;
      case "effect.recorded":
        projection.effect.history.push(withEvent);
        projection.effect.current = withEvent;
        projection.effect.state = payload.status === "applied" ? "applied" : "not_applied";
        break;
      case "outcome.recorded":
        projection.outcomes.push(withEvent);
        if (payload.status === "degraded" && projection.effect.state === "applied") {
          projection.effect.state = "degraded";
        }
        break;
      case "trigger.declared":
        projection.triggers.declared.push(withEvent);
        break;
      case "trigger.observed":
        projection.triggers.observed.push(withEvent);
        break;
      case "decision.reopened":
        projection.decision.state = "reopened";
        projection.decision.reopenings.push(withEvent);
        break;
      case "decision.revoked":
        projection.decision.state = "revoked";
        projection.decision.revocations.push(withEvent);
        break;
      case "rollback.requested":
        projection.effect.state = "rollback_requested";
        projection.effect.rollbackRequests.push(withEvent);
        break;
      case "rollback.recorded":
        projection.effect.rollbackHistory.push(withEvent);
        if (payload.status === "succeeded") projection.effect.state = "rolled_back";
        if (payload.status === "failed") projection.effect.state = "rollback_failed";
        break;
      case "passport.superseded":
        projection.evidence.state = "superseded";
        projection.supersededBy = payload.successorPassportId;
        break;
      default:
        break;
    }
  }
  projection.evidence.admitted.sort((left, right) => left.evidenceId.localeCompare(right.evidenceId));
  projection.evidence.excluded.sort((left, right) => left.evidenceId.localeCompare(right.evidenceId));
  return projection;
}
async function verifyChangePassportExport(exported = {}, options = {}) {
  const reasons = [];
  if (exported.schema !== CHANGE_PASSPORT_EXPORT_SCHEMA) reasons.push("export schema mismatch");
  const unsigned = cloneJson(exported);
  delete unsigned.exportHash;
  try {
    const expectedHash = await hashChangePassportValue(unsigned, options.cryptoApi || globalThis.crypto);
    if (exported.exportHash !== expectedHash) reasons.push("export hash mismatch");
  } catch (error) {
    reasons.push(`export hash failed: ${error.message}`);
  }
  const integrity = await verifyChangePassportEvents(
    Array.isArray(exported.events) ? exported.events : [],
    options.cryptoApi || globalThis.crypto
  );
  reasons.push(...integrity.reasons.map((reason) => `events: ${reason}`));
  const projection = projectChangePassportEvents(exported.events || [], integrity);
  if (!projection) reasons.push("projection cannot be reconstructed");
  else if (canonicalChangePassportJson(projection) !== canonicalChangePassportJson(exported.projection)) {
    reasons.push("exported projection does not match event replay");
  }
  if (projection && canonicalChangePassportJson(projection.policy) !== canonicalChangePassportJson(exported.policy)) {
    reasons.push("exported policy does not match event replay");
  }
  const expectedEvidence = projection?.evidence?.admitted?.map((entry) => ({
    evidenceId: entry.evidenceId,
    kind: entry.kind,
    digest: entry.digest,
    source: entry.source,
    uri: entry.uri,
    custody: cloneJson(entry.custody)
  })) || [];
  if (canonicalChangePassportJson(expectedEvidence) !== canonicalChangePassportJson(exported.evidenceManifest || [])) {
    reasons.push("evidence manifest does not match event replay");
  }
  return {
    valid: reasons.length === 0,
    reasons,
    integrity,
    projection,
    exportHash: exported.exportHash || null
  };
}

// packages/change-passport/src/index.ts
var ChangePassportHttpError = class extends Error {
  status;
  code;
  body;
  constructor(message, status, body) {
    super(message);
    this.name = "ChangePassportHttpError";
    this.status = status;
    this.code = typeof body === "object" && body && "code" in body ? String(body.code || "") : null;
    this.body = body;
  }
};
var ChangePassportClient = class {
  baseUrl;
  accessToken;
  clientId;
  fetchImpl;
  constructor(options) {
    this.baseUrl = String(options.baseUrl || "").replace(/\/+$/, "");
    if (!this.baseUrl) throw new Error("Change Passport baseUrl is required");
    this.accessToken = options.accessToken ? String(options.accessToken) : null;
    this.clientId = String(options.clientId || "reploid-change-passport-sdk");
    const selectedFetch = options.fetchImpl || globalThis.fetch;
    if (typeof selectedFetch !== "function") throw new Error("fetch is unavailable");
    this.fetchImpl = selectedFetch.bind(globalThis);
  }
  async request(path, init = {}) {
    const headers = new Headers(init.headers || {});
    headers.set("Accept", "application/json");
    headers.set("X-Reploid-Client-Id", this.clientId);
    if (this.accessToken) headers.set("Authorization", `Bearer ${this.accessToken}`);
    if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
    const response = await this.fetchImpl(`${this.baseUrl}${path}`, { ...init, headers });
    const raw = await response.text();
    let body = null;
    try {
      body = raw ? JSON.parse(raw) : null;
    } catch {
      body = { raw };
    }
    if (!response.ok) {
      const message = typeof body === "object" && body && "error" in body ? String(body.error) : `Change Passport request failed with ${response.status}`;
      throw new ChangePassportHttpError(message, response.status, body);
    }
    return body;
  }
  writeHeaders(idempotencyKey) {
    if (!idempotencyKey) throw new Error("idempotencyKey is required");
    return { "Content-Type": "application/json", "Idempotency-Key": idempotencyKey };
  }
  async createPassport(payload, options) {
    return this.request("/passports", {
      method: "POST",
      headers: this.writeHeaders(options.idempotencyKey),
      body: JSON.stringify({ payload, role: options.role })
    });
  }
  async listPassports() {
    const result = await this.request("/passports");
    return result.passports;
  }
  async getPrincipal() {
    return this.request("/principal");
  }
  async getPassport(passportId) {
    return this.request(`/passports/${encodeURIComponent(passportId)}`);
  }
  async getEvents(passportId) {
    const result = await this.request(
      `/passports/${encodeURIComponent(passportId)}/events`
    );
    return result.events;
  }
  async appendEvent(passportId, type, payload, options) {
    return this.request(`/passports/${encodeURIComponent(passportId)}/events`, {
      method: "POST",
      headers: this.writeHeaders(options.idempotencyKey),
      body: JSON.stringify({ type, payload, role: options.role })
    });
  }
  async submitEvidence(passportId, payload, options) {
    return this.appendEvent(passportId, "evidence.admitted", payload, options);
  }
  async excludeEvidence(passportId, payload, options) {
    return this.appendEvent(passportId, "evidence.excluded", payload, options);
  }
  async recordObjection(passportId, payload, options) {
    return this.appendEvent(passportId, "objection.recorded", payload, options);
  }
  async submitEvaluation(passportId, payload, options) {
    return this.appendEvent(passportId, "evaluation.recorded", payload, options);
  }
  async recordReview(passportId, payload, options) {
    return this.appendEvent(passportId, "review.recorded", payload, options);
  }
  async requestDecision(passportId, payload, options) {
    return this.appendEvent(passportId, "decision.recorded", payload, options);
  }
  async recordEffect(passportId, payload, options) {
    return this.appendEvent(passportId, "effect.recorded", payload, options);
  }
  async recordOutcome(passportId, payload, options) {
    return this.appendEvent(passportId, "outcome.recorded", payload, options);
  }
  async observeTrigger(passportId, payload, options) {
    return this.request(`/passports/${encodeURIComponent(passportId)}/triggers`, {
      method: "POST",
      headers: this.writeHeaders(options.idempotencyKey),
      body: JSON.stringify({ payload, role: options.role })
    });
  }
  async observeStandardTrigger(passportId, input, options) {
    return this.request(`/passports/${encodeURIComponent(passportId)}/triggers/standard`, {
      method: "POST",
      headers: this.writeHeaders(options.idempotencyKey),
      body: JSON.stringify({ ...input, role: options.role })
    });
  }
  async requestRollback(passportId, payload, options) {
    return this.appendEvent(passportId, "rollback.requested", payload, options);
  }
  async executeEffect(passportId, payload, options) {
    return this.request(`/passports/${encodeURIComponent(passportId)}/effects/execute`, {
      method: "POST",
      headers: this.writeHeaders(options.idempotencyKey),
      body: JSON.stringify({ payload, role: options.role })
    });
  }
  async executeRollback(passportId, payload, options) {
    return this.request(`/passports/${encodeURIComponent(passportId)}/rollbacks/execute`, {
      method: "POST",
      headers: this.writeHeaders(options.idempotencyKey),
      body: JSON.stringify({ payload, role: options.role })
    });
  }
  async exportPassport(passportId) {
    return this.request(`/passports/${encodeURIComponent(passportId)}/export`);
  }
  async verifyPassport(exported) {
    return verifyChangePassportExport(exported);
  }
};
var index_default = ChangePassportClient;
export {
  ChangePassportClient,
  ChangePassportHttpError,
  index_default as default
};
