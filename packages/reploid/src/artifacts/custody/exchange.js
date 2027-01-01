import { signDeliveryAttestation, verifyDeliveryAttestation } from '../delivery-attestation.js';
import { untilAborted } from '../../cancellation.js';
import { operationRoles, weightSupplyOfferFromInventory } from '../../contracts/computer-records.js';

// A transfer's roles (contracts/computer-records.js): the requester consumes, the supplier provides. Only this side's
// own certified participant names a computer; the other party's certificate is not verified here, so it names none.
const transferRoles = (operationId, consumer, provider) => {
  try { return operationRoles({ operation: 'weight-transfer', operationId, consumer, provider }); } catch { return null; }
};
const certified = certificate => ({ computerId: certificate?.participantId ?? null, participantId: certificate?.participantId ?? null });
const named = participantId => ({ computerId: participantId ?? null, participantId: participantId ?? null });
// Grants kept to match a requester's delivery confirmation, and demand announcements kept per peer.
const MAX_ISSUED_GRANTS = 256;
const DELIVERY_SUMMARY = 'reploid.custody-delivery-summary/v1';
const plainFile = file => file && typeof file === 'object' && ['sha256', 'blake3'].includes(file.hashAlgorithm)
  && typeof file.hash === 'string' && /^[a-f0-9]{64}$/.test(file.hash) && Number.isSafeInteger(file.sizeBytes) && file.sizeBytes > 0;

/** Discovery composition for the existing signed custody store and bounded byte channel. */
export function createCustodyExchange({ transport, identity, policy, ports }) {
  policy = structuredClone(policy);
  for (const name of ['maxTransfers', 'maxPeers', 'maxAcquisitionAttempts', 'maxInventoryFiles', 'maxSupplyBytes', 'maxArtifactBytes', 'grantMs']) {
    if (!Number.isSafeInteger(policy[name]) || policy[name] <= 0) throw new Error('Invalid custody policy: ' + name);
  }
  // An inventory travels as pages of at most maxInventoryFiles entries, the per-message bound every peer enforces.
  // The first page is the legacy offer; a peer that predates paging keeps it and ignores the continuation pages.
  const maxPages = policy.maxInventoryPages ?? 1;
  if (!Number.isSafeInteger(maxPages) || maxPages <= 0) throw new Error('Invalid custody policy: maxInventoryPages');
  const pageFiles = policy.maxInventoryFiles, maxOffered = pageFiles * maxPages;
  const adapterLimit = policy.maxAdapterBytes ?? policy.maxArtifactBytes;
  if (!Number.isSafeInteger(adapterLimit) || adapterLimit <= 0) throw new Error('Invalid custody policy: maxAdapterBytes');
  // Legacy peers understand the ordinary grant for small adapters. A larger grant is restricted to an exact adapter offer.
  const fileLimit = file => file.role === 'adapter' && file.sizeBytes > policy.maxArtifactBytes ? adapterLimit : policy.maxArtifactBytes;
  const { createSupplier, createStore, createChannel, readArtifact, verifyArtifact, hash, hashBytes, checkpoints } = ports;
  const now = ports.now || Date.now;
  const budgetState = (state = ports.supplyBudget?.getState()) => {
    if (!state || state.maxBytes !== policy.maxSupplyBytes || !Number.isSafeInteger(state.reservedBytes)
      || state.reservedBytes < 0 || state.reservedBytes > state.maxBytes) throw new Error('Persistent file contribution budget unavailable');
    return state;
  };
  const peers = new Map(), pending = new Map(), suppliers = new Map(), channels = new Map(), channelWaiters = new Map();
  const offerWaiters = new Set(), outstandingBytes = new Map(), issued = new Map(), demand = new Map();
  // Per peer, the paged inventory still arriving: { epoch, pages, received, files }. `files` keeps the pages of a
  // replacement back until the last one is here. It is null for a first inventory, whose pages count as they arrive.
  const paging = new Map();
  // An inventory can list thousands of files, and is replaced, never edited: each is checked once, when first read,
  // and not on every state read. The record is shared between reads, so it is frozen.
  const offerRecords = new WeakMap();
  const offerRecord = (peer, artifacts) => {
    if (!offerRecords.has(artifacts)) {
      let record = null;
      try { record = weightSupplyOfferFromInventory(artifacts, { connectionId: peer }); } catch { /* A malformed inventory offers nothing. */ }
      if (record) for (const part of [...record.scope.files, ...Object.values(record.scope), record.scope, record]) Object.freeze(part);
      offerRecords.set(artifacts, record);
    }
    return offerRecords.get(artifacts);
  };
  let ownDemand = [], servedBytes = 0, servedTransfers = 0, offerEpoch = 0;
  // The other party's computer, only when the host verified the certificate bound to its grant key.
  const verifiedParticipant = async certificate => {
    if (!certificate || !ports.verifyPeerCertificate) return null;
    try { return await ports.verifyPeerCertificate(certificate) ?? null; } catch (error) { ports.onError?.(error); return null; }
  };
  // A supplier that delivered nothing (silent past a deadline or disconnected) may answer a later grant.
  const unavailable = message => Object.assign(new Error(message), { code: 'CUSTODY_SUPPLIER_UNAVAILABLE' });
  const lifetime = new AbortController();
  const operations = new Set(), supplyOperations = new Set();
  const ownSupply = operation => {
    operations.add(operation); supplyOperations.add(operation);
    operation.finally(() => { operations.delete(operation); supplyOperations.delete(operation); }).catch(() => {});
    return operation;
  };
  const offeredGenerations = new Map();
  let offered = [], supply = false, supplyEpoch = 0, offerGeneration = 0, reserved = 0, preparing = 0, acquiring = 0, closed = false;
  const key = artifact => JSON.stringify([artifact.path, artifact.role, artifact.hash, artifact.hashAlgorithm, artifact.sizeBytes]);
  // Relative paths of plain segments: signed catalogs name program files under artifacts/... (full-model
  // seeding offers them); never absolute, empty, '.' or '..' segments. Storage is keyed by hash, not path.
  const safePath = path => typeof path === 'string' && path.length > 0 && path.length <= 256
    && path.split('/').every(segment => /^[\w.-]+$/.test(segment) && segment !== '.' && segment !== '..');
  const valid = artifact => artifact && typeof artifact === 'object' && safePath(artifact.path)
    && typeof artifact.role === 'string' && artifact.role.length <= 64
    && typeof artifact.hash === 'string' && /^[a-f0-9]{64}$/.test(artifact.hash)
    && ['sha256', 'blake3'].includes(artifact.hashAlgorithm)
    && Number.isSafeInteger(artifact.sizeBytes) && artifact.sizeBytes > 0 && artifact.sizeBytes <= fileLimit(artifact);
  const live = () => { lifetime.signal.throwIfAborted(); };
  const endSupply = transferId => {
    const entry = suppliers.get(transferId);
    if (suppliers.delete(transferId)) { clearTimeout(entry.timer); entry.supplier.close(); }
  };
  const connected = () => {
    const ids = new Set(transport.getConnectedPeers().map(peer => peer.id));
    for (const peer of peers.keys()) if (!ids.has(peer)) { peers.delete(peer); paging.delete(peer); }
    // A peer that is gone cannot release its grants, and if it returns it asks under fresh ones. Without this each
    // would hold one of the `maxTransfers` places until it expires. The bytes it reserved stay charged.
    for (const transferId of suppliers.keys()) if (!ids.has(suppliers.get(transferId).peer)) endSupply(transferId);
    return ids;
  };
  const notify = () => ports.onChange?.();
  // Identity certificates travel beside requests and grants, never inside them, so grant hashes
  // and older peers are unchanged. Only one bound to the party's grant key and peer id is kept;
  // verifying who signed it belongs to whoever attributes the transfer.
  const bound = (certificate, party) => certificate !== null && typeof certificate === 'object' && !Array.isArray(certificate)
    && certificate.custodyPeerId === party?.peerId && certificate.custodyPublicKey === party?.publicKey
    && JSON.stringify(certificate).length <= policy.channel.maxControlBytes;
  const ownCertificate = async () => {
    if (!ports.certificate) return null;
    try {
      const certificate = await ports.certificate();
      return bound(certificate, identity) ? structuredClone(certificate) : null;
    } catch (error) { ports.onError?.(error); return null; }
  };
  // A certified requester signs the exact completed receipt with the custody key its grant names,
  // for whoever claims the delivery. An uncertified host's key names no one, so it signs nothing.
  const attest = async (receipt, certificate) => {
    if (!certificate) return null;
    try { return await signDeliveryAttestation({ receipt, attestedAt: new Date(now()).toISOString(), privateKey: identity.privateKey, hash }); }
    catch (error) { ports.onError?.(error); return null; }
  };
  // Optional host admission: it withholds new supply and its advertisement; granted transfers continue.
  const admitted = (active, advertise) => !ports.admitSupply || ports.admitSupply({ active, advertise }) === true;
  const announce = peer => {
    const artifacts = supply && admitted(0, true) ? offered : [];
    const pages = Math.max(1, Math.ceil(artifacts.length / pageFiles)), epoch = ++offerEpoch;
    const send = payload => peer ? transport.sendToPeer(peer, 'reploid:custody-offer', payload) : transport.broadcast('reploid:custody-offer', payload);
    // Continuation pages carry `files`, not `artifacts`: a legacy peer drops them and keeps the first page.
    send({ artifacts: artifacts.slice(0, pageFiles), ...(pages > 1 ? { inventory: { epoch, pages } } : {}) });
    for (let page = 1; page < pages; page++) {
      send({ inventory: { epoch, page, pages }, files: artifacts.slice(page * pageFiles, (page + 1) * pageFiles) });
    }
  };
  const install = (peer, channel) => {
    // The next channel can arrive before the last one's close event.
    if (channels.get(peer)?.over()) channels.delete(peer);
    if (closed || channel.readyState === 'closed' || channels.has(peer) || channels.size >= policy.maxPeers || !connected().has(peer)) { channel.close(); return; }
    let bus;
    const ready = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => { channel.close(); reject(unavailable('Custody channel open timed out')); }, policy.channel.timeoutMs);
      const open = () => {
        clearTimeout(timeout);
        try {
          bus = createChannel({ channel, limits: policy.channel, serve: request => {
            const entry = suppliers.get(request.transferId);
            if (!supply || entry?.peer !== peer) throw new Error('File supply is not authorized');
            return ownSupply(Promise.resolve(entry.supplier.serve(request)));
          } });
          resolve(bus);
        } catch (error) { channel.close(); reject(error); }
      };
      if (channel.readyState === 'open') open(); else channel.addEventListener('open', open, { once: true });
      channel.addEventListener('close', () => { clearTimeout(timeout); reject(unavailable('Custody peer disconnected')); }, { once: true });
    });
    const entry = { ready, close: () => { bus?.close(); channel.close(); }, wanted: false,
      over: () => channel.readyState === 'closing' || channel.readyState === 'closed',
      gone: channel.readyState === 'closed' ? Promise.resolve() : new Promise(resolve => { channel.addEventListener('close', resolve, { once: true }); }) };
    channels.set(peer, entry); ready.catch(() => {});
    channelWaiters.get(peer)?.finish(null, ready);
    channel.addEventListener('close', () => {
      if (channels.get(peer) === entry) channels.delete(peer);
      if (entry.wanted) openFor(peer);
    }, { once: true });
    return entry;
  };
  // The other side asked for a channel, which only this side opens. When it saw the last one close
  // before this side did, the new one opens at that close: the transport holds one per peer until then.
  const openFor = peer => {
    if (closed || identity.peerId > peer || !connected().has(peer)) return;
    const entry = channels.get(peer);
    if (entry) { entry.wanted = true; return; }
    try { install(peer, transport.openDataChannel(peer, 'reploid-custody')); }
    catch (error) { ports.onError?.(error); }
  };
  // A channel that has carried its byte limit is `closing` for a moment. A request made then waits for
  // its close event and goes over the next channel.
  const lastChannelGone = async (peer, signal) => {
    const entry = channels.get(peer);
    if (!entry?.over()) return;
    let timer;
    const late = new Promise((_, reject) => { timer = setTimeout(() => reject(unavailable('Custody channel close timed out')), policy.channel.timeoutMs); });
    try { await untilAborted(Promise.race([entry.gone, late]), signal); } finally { clearTimeout(timer); }
  };
  const channelFor = async (peer, signal) => {
    signal.throwIfAborted();
    await lastChannelGone(peer, signal);
    if (channels.get(peer)?.over()) channels.delete(peer);
    let ready = channels.get(peer)?.ready;
    // Exactly one endpoint opens the auxiliary channel, including simultaneous
    // acquisitions in opposite directions, so two new channels never cross.
    if (!ready && identity.peerId < peer) {
      const entry = install(peer, transport.openDataChannel(peer, 'reploid-custody'));
      if (!entry) throw unavailable('Custody channel unavailable');
      ready = entry.ready;
    }
    if (!ready) {
      ready = channelWaiters.get(peer)?.ready;
      if (!ready) {
        ready = new Promise((resolve, reject) => {
          const timer = setTimeout(() => finish(unavailable('Custody channel open timed out')), policy.channel.timeoutMs);
          const finish = (error, result) => {
            clearTimeout(timer); channelWaiters.delete(peer);
            if (error) reject(error); else resolve(result);
          };
          channelWaiters.set(peer, { finish });
        });
        channelWaiters.get(peer).ready = ready;
        if (!transport.sendToPeer(peer, 'reploid:custody-request', { channel: true })) {
          channelWaiters.get(peer).finish(unavailable('File peer disconnected'));
        }
      }
    }
    return untilAborted(ready, signal);
  };
  const revokeSupply = () => {
    supply = false; supplyEpoch++; offeredGenerations.clear();
    for (const transferId of suppliers.keys()) endSupply(transferId);
  };
  const stopSupply = () => { revokeSupply(); announce(); notify(); return Promise.allSettled([...supplyOperations]); };
  const unsub = transport.onDataChannel('reploid-custody', install);
  const continued = (peer, message) => {
    const page = paging.get(peer), inventory = message?.inventory;
    if (!page || !peers.has(peer) || !Array.isArray(message.files) || message.files.length > pageFiles || !message.files.every(valid)
      || inventory?.epoch !== page.epoch || inventory.pages !== page.pages || inventory.page !== page.received) return false;
    const files = (page.files ?? peers.get(peer)).concat(structuredClone(message.files));
    const complete = ++page.received === page.pages;
    if (complete) paging.delete(peer);
    else if (page.files) { page.files = files; return false; }
    peers.set(peer, files);
    return true;
  };
  transport.onMessage('reploid:custody-offer', (peer, message) => {
    if (closed) return;
    if (!Array.isArray(message?.artifacts)) {
      if (!connected().has(peer) || !continued(peer, message)) return;
      notify();
      for (const wake of offerWaiters) wake();
      return;
    }
    if (message.artifacts.length > pageFiles || !message.artifacts.every(valid)) return;
    if (!connected().has(peer) || !peers.has(peer) && peers.size >= policy.maxPeers) return;
    const first = !peers.has(peer), files = structuredClone(message.artifacts);
    // A first page opens a fresh inventory; pages beyond this side's bound are never assembled. Until the last page
    // is here, the inventory it replaces stays: a file offered before and after is offered all the time.
    const { epoch, pages } = message.inventory ?? {};
    const paged = Number.isSafeInteger(epoch) && Number.isSafeInteger(pages) && pages > 1 && pages <= maxPages;
    const replaces = paged && peers.get(peer)?.length > 0;
    if (paged) paging.set(peer, { epoch, pages, received: 1, files: replaces ? files : null });
    else paging.delete(peer);
    if (replaces) return;
    peers.set(peer, files);
    if (first) { announce(peer); if (ownDemand.length) transport.sendToPeer(peer, 'reploid:custody-demand', { files: ownDemand }); }
    notify();
    for (const wake of offerWaiters) wake();
  });
  // A consumer's announcement of the pieces it is fetching: demand for weight supply. Bounded per peer; empty withdraws.
  transport.onMessage('reploid:custody-demand', (peer, message) => {
    if (closed || !Array.isArray(message?.files) || message.files.length > policy.maxInventoryFiles || !message.files.every(plainFile)) return;
    if (!connected().has(peer) || !demand.has(peer) && demand.size >= policy.maxPeers) return;
    if (message.files.length === 0) demand.delete(peer);
    else demand.set(peer, { files: message.files.map(({ hashAlgorithm, hash, sizeBytes }) => ({ hashAlgorithm, hash, sizeBytes })), observedAt: now() });
    notify();
  });
  // A requester's signed confirmation that a granted transfer completed and verified. Only this confirmation, checked
  // against the grant this supplier issued, counts as served bytes; a grant or an offer never does.
  transport.onMessage('reploid:custody-delivered', (peer, message) => {
    const entry = issued.get(message?.transferId);
    if (closed || !entry || entry.peer !== peer) return;
    (async () => {
      const { receipt, confirmation } = message;
      const completed = receipt?.completed?.find?.(item => item?.artifactId === entry.artifact.path);
      if (receipt?.transferId !== message.transferId || receipt.authorizationHash !== entry.authorizationHash
        || completed?.hash !== entry.artifactHash || completed.sizeBytes !== entry.artifact.sizeBytes
        || !Number.isSafeInteger(receipt.receivedBytes) || receipt.receivedBytes < 0
        || !await verifyDeliveryAttestation({ attestation: confirmation, receipt, publicKey: entry.requesterKey, hash })) return;
      if (issued.get(message.transferId) !== entry) return;
      issued.delete(message.transferId);
      const deliveredBytes = Math.min(receipt.receivedBytes, entry.artifact.sizeBytes);
      servedBytes += deliveredBytes; servedTransfers++;
      ports.observeServed?.({ transferId: message.transferId, peerId: peer, artifact: structuredClone(entry.artifact),
        deliveredBytes, grantedAt: entry.grantedAt, completedAt: now(),
        ...(receipt.schema === DELIVERY_SUMMARY ? { confirmationEvidence: structuredClone({ receipt, confirmation,
          requesterKey: entry.requesterKey, requesterCertificate: entry.requesterCertificate }) } : {}),
        roles: transferRoles(message.transferId, { ...named(entry.requesterParticipant), connectionId: peer },
          { ...certified(entry.supplierCertificate), connectionId: identity.peerId }) });
      notify();
    })().catch(error => ports.onError?.(error));
  });
  transport.onMessage('reploid:custody-response', (peer, message) => {
    const entry = pending.get(message?.id);
    if (!entry || entry.peer !== peer) return;
    entry.finish(message.error ? new Error(message.error) : null, message);
  });
  transport.onMessage('reploid:custody-request', (peer, message) => {
    if (closed) return;
    if (message?.channel === true) { openFor(peer); return; }
    if (message?.release) {
      if (suppliers.get(message.release)?.peer === peer) endSupply(message.release);
      return;
    }
    const operation = (async () => {
      live();
      if (typeof message?.id !== 'string' || message.id.length > 128 || !valid(message.artifact)) throw new Error('Invalid file request');
      if (message.maxExpiresAt !== undefined && !Number.isSafeInteger(message.maxExpiresAt)) throw new Error('Invalid file expiry limit');
      connected(); // Frees the places of peers that are gone.
      if (!supply || preparing + suppliers.size >= policy.maxTransfers
        || !admitted(preparing + suppliers.size, false)) throw new Error('File contribution unavailable');
      const descriptor = offered.find(item => key(item) === key(message.artifact));
      if (!descriptor || message.requester?.peerId !== peer || !message.requester.publicKey) throw new Error('Unapproved artifact request');
      const selected = rangeDescriptor(descriptor, message.range);
      if (!Number.isSafeInteger(descriptor.sizeBytes) || descriptor.sizeBytes > fileLimit(descriptor)
        || reserved + selected.sizeBytes > policy.maxSupplyBytes) throw new Error('File contribution limit reached');
      const epoch = supplyEpoch, artifactKey = key(descriptor), artifactGeneration = offeredGenerations.get(artifactKey);
      const stillOffered = () => supply && epoch === supplyEpoch && artifactGeneration !== undefined
        && offeredGenerations.get(artifactKey) === artifactGeneration;
      preparing++;
      try {
        if (ports.authorizeRequester) {
          if (await ports.authorizeRequester(peer, lifetime.signal) !== true) throw new Error('File requester is not permitted');
          live();
          if (!stillOffered()) throw new Error('File contribution stopped');
        }
        budgetState();
        const reservation = await ports.supplyBudget.reserve(selected.sizeBytes);
        reserved = Math.max(reserved, budgetState(reservation).reservedBytes);
        budgetState(); live();
        if (!stillOffered()) throw new Error('File contribution stopped');
        const controls = { signal: lifetime.signal };
        const range = message.range;
        let bytes = range && ports.readIndexedRange ? await ports.readIndexedRange(descriptor, range, controls) : null;
        if (bytes == null) {
          bytes = await readArtifact(descriptor, controls);
          await verifyArtifact(descriptor, bytes);
          if (range) bytes = bytes.slice(range.offset, range.offset + range.size);
        }
        if (range) await verifyArtifact(selected, bytes);
        live();
        if (!stillOffered()) throw new Error('File contribution stopped');
        const artifact = { artifactId: selected.path, path: selected.path, role: selected.role,
          sizeBytes: bytes.byteLength, hash: await hashBytes(bytes) };
        const artifacts = [artifact], chunks = [];
        for (let offset = 0; offset < bytes.byteLength; offset += policy.channel.maxChunkBytes) {
          const chunk = bytes.subarray(offset, offset + policy.channel.maxChunkBytes);
          chunks.push({ index: chunks.length, offset, sizeBytes: chunk.byteLength, hash: await hashBytes(chunk) });
        }
        const artifactSet = { schema: 'reploid.pool.artifact-set/v1', identity: await hash(artifacts), artifacts };
        const index = { schema: 'reploid.pool.pack-custody-index/v2', artifactSetIdentity: artifactSet.identity,
          artifacts: [{ artifactId: artifact.artifactId, hash: artifact.hash, sizeBytes: artifact.sizeBytes, chunks }] };
        // Both participants bound lifetime. Echoing the requester's absolute
        // ceiling avoids comparing two independently minted full-duration grants.
        const supplierExpiresAt = now() + policy.grantMs;
        const authorization = { schema: 'reploid.pool.pack-custody-authorization/v2', artifactSet,
          transferId: crypto.randomUUID(), attempt: 1,
          expiresAt: Math.min(supplierExpiresAt, message.maxExpiresAt ?? supplierExpiresAt),
          requester: structuredClone(message.requester), suppliers: [{ peerId: identity.peerId, publicKey: identity.publicKey }],
          indexDigest: await hash(index), limits: { maxArtifactBytes: fileLimit(selected),
            maxChunkBytes: policy.channel.maxChunkBytes, maxTransferBytes: selected.sizeBytes,
            maxConcurrentChunks: policy.channel.maxPendingRequests,
            requestTimeoutMs: policy.channel.timeoutMs } };
        const supplier = await createSupplier({ authorization, index, peerId: identity.peerId, privateKey: identity.privateKey,
          inventory: { expiresAt: authorization.expiresAt, maxBytes: selected.sizeBytes,
            artifacts: [{ artifactId: artifact.artifactId, chunkIndexes: chunks.map(chunk => chunk.index) }] },
          readChunk: async (_, chunk) => bytes.slice(chunk.offset, chunk.offset + chunk.sizeBytes), now });
        const certificates = { requester: bound(message.requesterCertificate, message.requester) ? structuredClone(message.requesterCertificate) : null,
          supplier: await ownCertificate() };
        if (closed || !stillOffered()) { supplier.close(); throw new Error('File contribution stopped'); }
        const timer = setTimeout(() => { supplier.close(); suppliers.delete(authorization.transferId); }, Math.max(0, authorization.expiresAt - now()));
        suppliers.set(authorization.transferId, { supplier, peer, timer, key: artifactKey });
        let requesterParticipant;
        try {
          requesterParticipant = await verifiedParticipant(certificates.requester);
          const authorizationHash = await hash(authorization);
          // Stop, withdrawal or expiry can revoke this supplier during verification.
          if (closed || !stillOffered() || suppliers.get(authorization.transferId)?.supplier !== supplier) {
            throw new Error('File contribution stopped');
          }
          issued.set(authorization.transferId, { peer, artifact: selected, artifactHash: artifact.hash, grantedAt: now(),
            authorizationHash, requesterKey: authorization.requester.publicKey,
            requesterParticipant, requesterCertificate: certificates.requester, supplierCertificate: certificates.supplier });
          if (issued.size > MAX_ISSUED_GRANTS) issued.delete(issued.keys().next().value);
          if (!transport.sendToPeer(peer, 'reploid:custody-response', { id: message.id, authorization, index, inventory: supplier.inventory,
            ...(certificates.supplier ? { supplierCertificate: certificates.supplier } : {}) })) {
            throw new Error('File offer response could not be queued');
          }
        } catch (error) {
          // A rejected send owns no live grant. Keep the durable reservation
          // charged, but release supplier bytes and the simultaneous-transfer slot.
          issued.delete(authorization.transferId);
          endSupply(authorization.transferId);
          throw error;
        }
        ports.observeDelivery?.({ role: 'supplier', transferId: authorization.transferId, peerId: peer,
          authorization: structuredClone(authorization), index: structuredClone(index), receipt: null, certificates, attestation: null,
          roles: transferRoles(authorization.transferId, { ...named(requesterParticipant), connectionId: peer }, { ...certified(certificates.supplier), connectionId: identity.peerId }) });
      } finally { preparing--; notify(); }
    })().catch(error => {
      if (!closed) transport.sendToPeer(peer, 'reploid:custody-response', { id: message?.id, error: error.message });
    });
    ownSupply(operation);
  });
  const rangeDescriptor = (artifact, range) => {
    if (range == null) return artifact;
    if (!Number.isSafeInteger(range.offset) || range.offset < 0 || !Number.isSafeInteger(range.size)
      || range.size < 1 || range.offset + range.size > artifact.sizeBytes
      || !/^sha256:[a-f0-9]{64}$/.test(range.identity)) throw new Error('Invalid verified file range');
    return { path: `piece-${range.identity.slice(7)}.bin`, role: artifact.role,
      sizeBytes: range.size, hash: range.identity.slice(7), hashAlgorithm: 'sha256' };
  };
  const request = (peer, artifact, signal, range, maxExpiresAt, requesterCertificate) => new Promise((resolve, reject) => {
    signal.throwIfAborted();
    if (pending.size >= policy.maxTransfers) { reject(new Error('File acquisition limit reached')); return; }
    const id = crypto.randomUUID();
    const finish = (error, result) => {
      if (!pending.delete(id)) return;
      clearTimeout(timer); signal.removeEventListener('abort', abort);
      if (error) reject(error); else resolve(result);
    };
    const abort = () => finish(signal.reason);
    const timer = setTimeout(() => finish(unavailable('File offer timed out')), policy.channel.timeoutMs);
    pending.set(id, { peer, finish }); signal.addEventListener('abort', abort, { once: true });
    if (!transport.sendToPeer(peer, 'reploid:custody-request', { id, artifact, range, maxExpiresAt,
      requester: { peerId: identity.peerId, publicKey: identity.publicKey },
      ...(requesterCertificate ? { requesterCertificate } : {}) })) finish(unavailable('File peer disconnected'));
  });
  // One transfer at a time per supplier: every transfer on a peer's channel shares that channel's pending-request
  // limit, so a second concurrent transfer from the same supplier would have its chunk requests refused. It waits.
  const peerSlots = new Map();
  const acquireFrom = async (peer, source, combined, range, reserveDownload) => {
    const previous = peerSlots.get(peer) ?? Promise.resolve();
    let release;
    const done = new Promise(resolve => { release = resolve; });
    const tail = previous.then(() => done);
    peerSlots.set(peer, tail);
    try {
      await untilAborted(previous, combined);
      return await transferFrom(peer, source, combined, range, reserveDownload);
    } finally {
      release();
      tail.then(() => { if (peerSlots.get(peer) === tail) peerSlots.delete(peer); });
    }
  };
  const transferFrom = async (peer, source, combined, range, reserveDownload) => {
      const artifact = rangeDescriptor(source, range);
      if (ports.authorizePeer && !await ports.authorizePeer(peer, combined)) throw new Error('Custody peer identity is not authorized');
      combined.throwIfAborted();
      const bus = await channelFor(peer, combined);
      const maxExpiresAt = now() + policy.grantMs, requesterCertificate = await ownCertificate();
      const result = await request(peer, source, combined, range, maxExpiresAt, requesterCertificate); combined.throwIfAborted();
      const grant = result.authorization, declared = grant?.artifactSet?.artifacts?.[0];
      if (grant?.artifactSet?.artifacts?.length !== 1 || declared?.path !== artifact.path || declared.role !== artifact.role || declared?.sizeBytes !== artifact.sizeBytes
        || grant.requester?.peerId !== identity.peerId || grant.requester?.publicKey !== identity.publicKey
        || grant.suppliers?.length !== 1 || grant.suppliers[0].peerId !== peer
        || grant.limits.maxArtifactBytes > fileLimit(artifact) || grant.limits.maxChunkBytes > policy.channel.maxChunkBytes
        || grant.limits.maxTransferBytes > artifact.sizeBytes || grant.limits.requestTimeoutMs > policy.channel.timeoutMs
        || grant.expiresAt > maxExpiresAt) throw new Error('File grant exceeds requested acquisition');
      let store, reservationFailure;
      try {
        if (ports.authorizeSupplier) {
          const party = grant.suppliers[0], certificate = result.supplierCertificate;
          if (!bound(certificate, party) || !await ports.authorizeSupplier(certificate)) {
            throw new Error('Custody supplier certificate is not authorized');
          }
          combined.throwIfAborted();
        }
        store = await createStore({ authorization: grant, index: result.index, inventories: [result.inventory],
          requesterPrivateKey: identity.privateKey, requestChunk: async (_, message, controls) => {
            // Checkpoint hits never call this port. Reserve every requested chunk,
            // including failed attempts/retries, before any payload can arrive.
            controls.signal.throwIfAborted();
            if (reservationFailure) throw reservationFailure;
            if (reserveDownload) {
              try { await reserveDownload(message.sizeBytes); }
              catch (cause) { reservationFailure = cause; throw cause; }
            }
            controls.signal.throwIfAborted();
            return bus.requestChunk(message, controls);
          },
          checkpoints, signal: combined, now,
          maxConcurrentChunks: Math.min(grant.limits.maxConcurrentChunks ?? 1, policy.channel.maxPendingRequests) });
        const bytes = await store.readArtifact(declared);
        await verifyArtifact(artifact, bytes); combined.throwIfAborted();
        if (ports.commitArtifact) {
          try { await ports.commitArtifact(artifact, bytes, { signal: combined }); }
          catch (cause) {
            const error = new Error('Verified file could not be retained: ' + cause.message, { cause });
            error.code = 'CUSTODY_LOCAL_COMMIT_FAILED'; throw error;
          }
          // Complete verified files now own durability. Keep checkpoints only
          // for interrupted transfers, not a second copy of every model file.
          for (const chunk of result.index.artifacts[0].chunks) {
            try { await checkpoints?.deleteChunk(chunk, { signal: combined }); }
            catch (error) { ports.onError?.(error); }
          }
          combined.throwIfAborted();
        }
        const receipt = structuredClone(store.getReceipt());
        ports.observe?.(structuredClone(receipt));
        const supplierCertificate = bound(result.supplierCertificate, grant.suppliers[0]) ? structuredClone(result.supplierCertificate) : null;
        // Confirm the verified delivery to the supplier: its only evidence that these bytes were served.
        try {
          // Chunk attempts and inventories can exceed the transport limit. Keep the complete receipt for audit
          // and sign its digest alongside exactly the fields the supplier verifies against its issued grant.
          const summary = { schema: DELIVERY_SUMMARY, transferId: receipt.transferId,
            authorizationHash: receipt.authorizationHash, completed: receipt.completed,
            receivedBytes: receipt.receivedBytes, fullReceiptDigest: await hash(receipt) };
          const confirmation = await signDeliveryAttestation({ receipt: summary, attestedAt: new Date(now()).toISOString(), privateKey: identity.privateKey, hash });
          if (!transport.sendToPeer(peer, 'reploid:custody-delivered', { transferId: grant.transferId, receipt: summary, confirmation })) {
            throw new Error('Verified file delivery confirmation could not be queued');
          }
        } catch (error) { ports.onError?.(error); }
        if (ports.observeDelivery) {
          const supplierParticipant = await verifiedParticipant(supplierCertificate);
          ports.observeDelivery({ role: 'requester', transferId: grant.transferId, peerId: peer,
            authorization: structuredClone(grant), index: structuredClone(result.index), receipt,
            certificates: { requester: requesterCertificate, supplier: supplierCertificate },
            attestation: await attest(receipt, requesterCertificate),
            roles: transferRoles(grant.transferId, { ...certified(requesterCertificate), connectionId: identity.peerId }, { ...named(supplierParticipant), connectionId: peer }) });
        }
        return bytes;
      } catch (error) {
        if (store) ports.observe?.({ ...store.getReceipt(), failure: error.message }); throw reservationFailure || error;
      } finally {
        store?.close(); transport.sendToPeer(peer, 'reploid:custody-request', { release: grant.transferId });
      }
  };
  const candidates = artifact => {
    const ids = connected();
    return [...peers.entries()].filter(([peer, files]) => ids.has(peer) && files.some(item => key(item) === key(artifact)))
      .map(([peer]) => peer).slice(0, policy.maxAcquisitionAttempts);
  };
  // Waits at most one channel timeout for an eligible supplier to offer the file again, for
  // example after its connection is re-established; resolves to the eligible suppliers, possibly none.
  const reoffered = (artifact, excluded, signal) => new Promise((resolve, reject) => {
    const eligible = () => candidates(artifact).filter(peer => !excluded.has(peer));
    const done = (error, value) => {
      clearTimeout(timer); offerWaiters.delete(check); signal.removeEventListener('abort', abort);
      if (error) reject(error); else resolve(value);
    };
    const check = () => { const ids = eligible(); if (ids.length) done(null, ids); };
    const abort = () => done(signal.reason);
    const timer = setTimeout(() => done(null, eligible()), policy.channel.timeoutMs);
    offerWaiters.add(check); signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort(); else check();
  });
  return Object.freeze({
    announce,
    getState: () => { const ids = connected(); return { sharing: supply, activeSupply: preparing + suppliers.size, suppliedBytes: Math.max(reserved, ports.supplyBudget?.getState()?.reservedBytes || 0), pending: acquiring, peers: [...peers.keys()],
      // Bytes this side served in transfers its requesters confirmed as completed and verified.
      servedBytes, servedTransfers,
      // Connected peers' latest demand announcements: the files each is fetching.
      demand: [...demand].filter(([peer]) => ids.has(peer)).map(([peer, row]) => ({ connectionId: peer, files: structuredClone(row.files), observedAt: row.observedAt })),
      // Peers whose latest announced inventory is non-empty: an empty announcement withdraws the offer.
      offering: [...peers].filter(([, artifacts]) => artifacts.length > 0).map(([peer]) => peer),
      // The same announcements as weight-supply offer records, one per offering connection.
      offers: [...peers].map(([peer, artifacts]) => offerRecord(peer, artifacts)).filter(Boolean) }; },
    has: artifact => candidates(artifact).length > 0,
    findAdapter({ hash, sizeBytes }) {
      for (const peer of connected()) {
        const offer = peers.get(peer)?.find(file => file.role === 'adapter' && file.hashAlgorithm === 'sha256'
          && file.hash === hash && file.sizeBytes === sizeBytes);
        if (offer) return { path: offer.path, role: 'adapter', hashAlgorithm: 'sha256', hash, sizeBytes };
      }
      return null;
    },
    offer(artifacts, { revoke = true } = {}) {
      if (!Array.isArray(artifacts) || artifacts.length > maxOffered || !artifacts.every(valid)) throw new Error('Invalid file inventory');
      live();
      reserved = budgetState().reservedBytes;
      const replacement = structuredClone(artifacts);
      // Changing the inventory while sharing keeps grants for files still offered: a piece verified mid-transfer
      // must not interrupt another piece's delivery. Only grants for withdrawn files are closed.
      if (!revoke && supply) {
        const kept = new Set(replacement.map(key));
        for (const k of offeredGenerations.keys()) if (!kept.has(k)) offeredGenerations.delete(k);
        for (const k of kept) if (!offeredGenerations.has(k)) offeredGenerations.set(k, ++offerGeneration);
        for (const [transferId, entry] of suppliers) if (!kept.has(entry.key)) endSupply(transferId);
        offered = replacement; announce(); notify(); return;
      }
      // Revoke old grants, but publish only the complete replacement. A transient
      // empty inventory can make peers reject acquisition of a still-offered file.
      // Inventory changes and stop/restart do not renew this owner's allowance.
      revokeSupply(); offered = replacement;
      for (const item of replacement) offeredGenerations.set(key(item), ++offerGeneration);
      supply = true; announce(); notify();
    },
    stopSupply,
    /** Announce the files this participant is fetching (demand for weight supply); an empty list withdraws it. */
    announceDemand(files) {
      if (!Array.isArray(files) || files.length > policy.maxInventoryFiles || !files.every(plainFile)) throw new Error('Invalid file demand');
      live();
      ownDemand = files.map(({ hashAlgorithm, hash, sizeBytes }) => ({ hashAlgorithm, hash, sizeBytes }));
      transport.broadcast('reploid:custody-demand', { files: ownDemand });
    },
    async acquire(artifact, { signal, range = null, reserveDownload = ports.reserveDownload ?? null, onSupplier = null }) {
      live();
      if (reserveDownload !== null && typeof reserveDownload !== 'function') throw new Error('Invalid acquisition accounting port');
      if (onSupplier !== null && typeof onSupplier !== 'function') throw new Error('Invalid supplier attribution port');
      if (!valid(artifact)) throw new Error('Invalid file acquisition');
      range = range == null ? null : structuredClone(range);
      rangeDescriptor(artifact, range);
      if (acquiring >= policy.maxTransfers) throw new Error('File acquisition limit reached');
      const combined = AbortSignal.any([lifetime.signal, signal]);
      combined.throwIfAborted();
      const descriptor = structuredClone(artifact), eligible = candidates(descriptor);
      if (!eligible.length) throw new Error('No authorized peer offers this file');
      acquiring++;
      const operation = (async () => {
        // At most maxAcquisitionAttempts grants, each fresh. A supplier that delivered nothing may be
        // asked again (least-tried first); one that sent invalid data or refused is not. Verified chunks
        // resume from checkpoints, and every requested chunk is charged, retries included.
        const failures = [], tries = new Map(), excluded = new Set();
        let suppliers = eligible;
        while (suppliers.length) {
          combined.throwIfAborted();
          // Try a fresh authorized supplier before retrying. On a tie, avoid queuing another
          // piece behind bytes already requested from the same supplier.
          const peer = suppliers.reduce((best, id) => {
            const attempts = (tries.get(id) || 0) - (tries.get(best) || 0);
            if (attempts !== 0) return attempts < 0 ? id : best;
            return (outstandingBytes.get(id) || 0) < (outstandingBytes.get(best) || 0) ? id : best;
          });
          tries.set(peer, (tries.get(peer) || 0) + 1);
          const bytesRequested = range?.size ?? descriptor.sizeBytes;
          outstandingBytes.set(peer, (outstandingBytes.get(peer) || 0) + bytesRequested);
          try {
            const bytes = await acquireFrom(peer, descriptor, combined, range, reserveDownload);
            // Only the participant id that delivered verified bytes; never its address.
            onSupplier?.(peer); return bytes;
          }
          catch (error) {
            combined.throwIfAborted();
            if (error.code === 'CUSTODY_LOCAL_COMMIT_FAILED' || error.code?.startsWith('CUSTODY_BUDGET_')) throw error;
            failures.push(error);
            if (error.code !== 'CUSTODY_SUPPLIER_UNAVAILABLE') excluded.add(peer);
          } finally {
            const remaining = outstandingBytes.get(peer) - bytesRequested;
            if (remaining === 0) outstandingBytes.delete(peer);
            else outstandingBytes.set(peer, remaining);
          }
          if (failures.length >= policy.maxAcquisitionAttempts) break;
          suppliers = candidates(descriptor).filter(peer => !excluded.has(peer));
          if (!suppliers.length && failures.at(-1).code === 'CUSTODY_SUPPLIER_UNAVAILABLE') suppliers = await reoffered(descriptor, excluded, combined);
        }
        if (failures.length === 1) throw failures[0];
        throw new AggregateError(failures, 'Available file suppliers failed: ' + failures.map(error => error.message).join('; '));
      })();
      operations.add(operation); notify();
      try { return await operation; }
      finally { acquiring--; operations.delete(operation); notify(); }
    },
    close() {
      if (closed) return Promise.allSettled([...operations]);
      closed = true; stopSupply(); lifetime.abort(new Error('File exchange closed')); unsub();
      for (const entry of pending.values()) entry.finish(lifetime.signal.reason);
      for (const entry of channelWaiters.values()) entry.finish(lifetime.signal.reason);
      offerWaiters.clear();
      for (const channel of channels.values()) channel.close();
      peers.clear(); paging.clear(); channels.clear(); issued.clear(); demand.clear();
      return Promise.allSettled([...operations]);
    }
  });
}
