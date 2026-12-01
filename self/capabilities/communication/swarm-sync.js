/**
 * @fileoverview Swarm State Synchronization
 * Last-Writer-Wins merge with Lamport timestamps for goals, reflections, and artifacts.
 * Supports artifact chunking and pull-based transfer.
 *
 * Room membership grants nothing here. A peer receives a file only if this instance announced that
 * path this session and the file still has the announced SHA-256. A chunk is accepted only for a
 * request this instance made, from the peer it asked, matching that peer's announcement. Everything
 * a peer sends is checked, attributed to that peer, and bounded; the rest is ignored.
 */

import { sha256 } from '../../core/promotion-policy.js';

const MAX_ARTIFACT_SIZE = 256 * 1024; // 256KB
const CHUNK_SIZE = 32 * 1024; // 32KB
const MAX_CONCURRENT_TRANSFERS = 3;
const TRANSFER_TIMEOUT = 30000; // 30s

const MAX_PATH = 512;
const MAX_ID = 256;
const MAX_ANNOUNCEMENTS = 32; // own files on offer, and files remembered per peer; the oldest gives way
const MAX_ANNOUNCING_PEERS = 64;
const MAX_ENTRY_SIZE = 32 * 1024; // JSON text of one entry value or reflection
const MAX_REMOTE_ENTRIES = 512;
const MAX_ENTRIES_PER_PEER = 128;
const MAX_SYNC_RESPONSE = 60 * 1024; // JSON text, below the transport's 64KB message limit
// A remote clock may lead the highest accepted clock by this much, so one message cannot end the order.
const MAX_CLOCK_ADVANCE = 2 ** 20;
const MAX_TAGS = 32;

// Requests and log lines per minute.
const WINDOW_MS = 60000;
const MAX_TRACKED = 1024;
const LOG_LIMIT = 20;
const SYNC_LIMIT = 10;
const SERVE_LIMIT = 30;
const REFLECTION_LIMIT = 20;
const REFLECTION_TOTAL_LIMIT = 60;

const isRecord = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
const isText = (value, max) => typeof value === 'string' && value.length > 0 && value.length <= max;
const isOptionalText = (value, max) => value === undefined || (typeof value === 'string' && value.length <= max);
const isSize = (value) => Number.isSafeInteger(value) && value > 0 && value <= MAX_ARTIFACT_SIZE;

/** A bounded plain JSON copy, or undefined. */
const boundedJson = (value) => {
  try {
    const text = JSON.stringify(value);
    return text !== undefined && text.length <= MAX_ENTRY_SIZE ? JSON.parse(text) : undefined;
  } catch {
    return undefined;
  }
};

/** The VFS spelling of a path, or null for one that cannot be shared. */
const normalizePath = (path) => {
  if (!isText(path, MAX_PATH)) return null;
  const value = '/' + path.trim().replace(/\\/g, '/').replace(/^\/+/, '');
  if (value === '/' || /[\u0000-\u001f\u007f]/.test(value)) return null;
  return value.split('/').some(part => part === '..' || part === '.') ? null : value;
};

/** Counts requests and log lines by key, in one window at a time. */
const createLimiter = () => {
  const counts = new Map();
  let windowStart = 0;
  return (key, limit) => {
    const now = Date.now();
    if (now - windowStart >= WINDOW_MS || now < windowStart) {
      counts.clear();
      windowStart = now;
    }
    const count = counts.get(key) || 0;
    if (count >= limit || (count === 0 && counts.size >= MAX_TRACKED)) return false;
    counts.set(key, count + 1);
    return true;
  };
};

/**
 * Read a reflection a peer sent, attributed to that peer; null if it is malformed.
 */
const readReflection = (peerId, sent) => {
  if (!isRecord(sent) || !isText(sent.content, MAX_ENTRY_SIZE)) return null;
  if (!isOptionalText(sent.type, 64) || !isOptionalText(sent.description, MAX_ENTRY_SIZE)) return null;
  const { tags = [], context = {} } = sent;
  if (!Array.isArray(tags) || tags.length > MAX_TAGS || !tags.every(tag => isText(tag, 128))) return null;
  if (!isRecord(context)) return null;
  return boundedJson({
    type: sent.type,
    content: sent.content,
    description: sent.description,
    tags: [...tags.filter(tag => !tag.startsWith('shared_from_')), `shared_from_${peerId}`],
    context: { ...context, sharedFrom: peerId, sharedAt: Date.now() }
  }) ?? null;
};

/** Whether a chunk is one the transfer still needs, of the size its announcement implies. */
const isExpectedChunk = (transfer, { transferId, seq, total, data }) => {
  if (!Number.isSafeInteger(seq) || seq < 0 || seq >= transfer.total || total !== transfer.total) return false;
  if (!isText(transferId, MAX_ID) || (transfer.transferId !== null && transfer.transferId !== transferId)) return false;
  const length = seq === transfer.total - 1 ? transfer.size - seq * CHUNK_SIZE : CHUNK_SIZE;
  return typeof data === 'string' && data.length === length && !transfer.chunks.has(seq);
};

const SwarmSync = {
  metadata: {
    id: 'SwarmSync',
    version: '1.0.0',
    genesis: { introduced: 'full' },
    dependencies: ['Utils', 'EventBus', 'SwarmTransport', 'VFS', 'ReflectionStore'],
    async: true,
    type: 'capability'
  },

  factory: (deps) => {
    const { Utils, EventBus, SwarmTransport, VFS, ReflectionStore } = deps;
    const { logger, generateId } = Utils;

    // LWW State Store: id -> { id, value, clock, peerId, origin?, updatedAt, sharedFrom }
    // peerId is this instance or the peer that sent the entry. origin, when that peer relayed it, is the
    // author it named: unverified, and used only so that every instance breaks a tie the same way.
    const _syncedState = new Map();
    let _highestClock = 0;

    // Files this instance announced this session: path -> { id, name, type, size, hash, sha256 }
    const _announced = new Map();
    const _serving = new Set(); // transferKey

    // Verifiable files peers announced: peerId -> Map(path -> { id, size, sha256 })
    const _offers = new Map();

    // Transfers this instance requested: transferKey -> { peerId, id, size, sha256, total, chunks, transferId, timer }
    const _transfers = new Map();

    const transferKeyOf = (peerId, id) => JSON.stringify([peerId, id]);

    const allow = createLimiter();

    /** Log something a peer caused; peers cannot cause an unbounded log. */
    const note = (level, message) => {
      if (allow('log', LOG_LIMIT)) logger[level](`[SwarmSync] ${message}`);
    };
    const refuse = (peerId, reason) => note('warn', `Ignored from ${peerId}: ${reason}`);

    const isClock = (clock) => Number.isSafeInteger(clock) && clock > 0 && clock <= _highestClock + MAX_CLOCK_ADVANCE;
    const authorOf = (entry) => entry.origin ?? entry.peerId;

    /**
     * LWW Merge - returns winner
     */
    const merge = (local, remote) => {
      // Remote has higher clock - remote wins
      if (remote.clock > local.clock) {
        return { winner: 'remote', value: remote };
      }
      // Local has higher clock - local wins
      if (remote.clock < local.clock) {
        return { winner: 'local', value: local };
      }
      // Same clock - lexicographic tiebreak on author
      if (authorOf(remote) > authorOf(local)) {
        return { winner: 'remote', value: remote };
      }
      return { winner: 'local', value: local };
    };

    /**
     * Create LWW entry with incremented clock, newer than any entry it replaces
     */
    const createEntry = (id, value) => {
      const tick = SwarmTransport.tick(); // Increment clock on local write
      const clock = Math.max(isClock(tick) ? tick : _highestClock + 1, (_syncedState.get(id)?.clock ?? 0) + 1);
      _highestClock = Math.max(_highestClock, clock);
      return {
        id,
        value,
        clock,
        peerId: SwarmTransport.getPeerId(),
        updatedAt: Date.now(),
        sharedFrom: null
      };
    };

    /**
     * Set local state (increments clock)
     */
    const setLocal = (id, value) => {
      const entry = createEntry(id, value);
      _syncedState.set(id, entry);

      // Broadcast update
      SwarmTransport.broadcast('goal-update', {
        id,
        value,
        clock: entry.clock,
        peerId: entry.peerId,
        updatedAt: entry.updatedAt
      });

      EventBus.emit('swarm:state-updated', { id, entry, source: 'local' });
      return entry;
    };

    /**
     * Make room for a new entry from a peer: its own oldest entry gives way, never another's.
     */
    const makeRoomFor = (peerId) => {
      let total = 0;
      const own = [];
      for (const [id, entry] of _syncedState) {
        if (!entry.sharedFrom) continue;
        total += 1;
        if (entry.sharedFrom === peerId) own.push(id);
      }
      if (total < MAX_REMOTE_ENTRIES && own.length < MAX_ENTRIES_PER_PEER) return true;
      if (!own.length) return false;
      _syncedState.delete(own[0]);
      return true;
    };

    /**
     * Apply remote state with LWW merge
     */
    const applyRemote = (id, remoteEntry) => {
      const local = _syncedState.get(id);
      const isNewer = isClock(remoteEntry.clock) && (!local || merge(local, remoteEntry).winner === 'remote');
      if (!isNewer || (!local?.sharedFrom && !makeRoomFor(remoteEntry.peerId))) {
        return { accepted: false, entry: local };
      }

      const entry = {
        ...remoteEntry,
        id,
        sharedFrom: remoteEntry.peerId
      };
      _highestClock = Math.max(_highestClock, entry.clock);
      _syncedState.set(id, entry);
      EventBus.emit('swarm:state-updated', { id, entry, source: 'remote' });
      return { accepted: true, entry };
    };

    /**
     * Read an entry a peer sent, attributed to that peer; null if it is malformed.
     */
    const readEntry = (peerId, id, sent, author = peerId) => {
      if (!isText(id, MAX_ID) || !isRecord(sent)) return null;
      const value = boundedJson(sent.value);
      if (value === undefined || !isClock(sent.clock)) return null;
      const isRelayed = author !== peerId && author !== SwarmTransport.getPeerId() && isText(author, MAX_ID);
      return {
        id,
        value,
        clock: sent.clock,
        peerId,
        ...(isRelayed ? { origin: author } : {}),
        updatedAt: Number.isSafeInteger(sent.updatedAt) ? sent.updatedAt : Date.now()
      };
    };

    /**
     * Get synced state
     */
    const get = (id) => {
      return _syncedState.get(id);
    };

    /**
     * Get all synced state
     */
    const getAll = () => {
      return Array.from(_syncedState.values());
    };

    /**
     * Initialize sync handlers
     */
    const init = async () => {
      // Register WebRTC message handlers
      SwarmTransport.onMessage('sync-request', handleSyncRequest);
      SwarmTransport.onMessage('sync-response', handleSyncResponse);
      SwarmTransport.onMessage('goal-update', handleGoalUpdate);
      SwarmTransport.onMessage('reflection-share', handleReflectionShare);
      SwarmTransport.onMessage('artifact-announce', handleArtifactAnnounce);
      SwarmTransport.onMessage('artifact-request', handleArtifactRequest);
      SwarmTransport.onMessage('artifact-chunk', handleArtifactChunk);
      SwarmTransport.onMessage('artifact-ack', handleArtifactAck);

      // Subscribe to local state changes to auto-sync
      EventBus.on('goal:set', (data) => {
        logger.debug('[SwarmSync] Goal set, syncing to swarm');
        setLocal(data.id, { type: 'goal', goal: data.goal, timestamp: data.timestamp });
      }, 'SwarmSync');

      EventBus.on('reflection:added', (reflection) => {
        // Avoid re-broadcasting reflections that were already shared from a peer
        const fromPeer = reflection?.context?.sharedFrom ||
          (reflection?.tags || []).find(tag => tag.startsWith('shared_from_'));
        if (fromPeer) {
          logger.debug(`[SwarmSync] Skipping shared reflection from ${fromPeer}`);
          return;
        }
        logger.debug('[SwarmSync] Reflection added, sharing with swarm');
        shareReflection(reflection);
      }, 'SwarmSync');

      // Announcements and transfers belong to one connection
      for (const event of ['swarm:peer-disconnected', 'swarm:peer-left']) {
        EventBus.on(event, ({ peerId }) => forgetPeer(peerId), 'SwarmSync');
      }

      logger.info('[SwarmSync] Initialized with auto-sync for goals, reflections, and files');
      return true;
    };

    const forgetPeer = (peerId) => {
      _offers.delete(peerId);
      for (const [key, transfer] of _transfers) {
        if (transfer.peerId === peerId) release(key, transfer);
      }
    };

    /**
     * Handle sync request - send a state snapshot, own entries first, and the files on offer
     */
    const handleSyncRequest = (peerId) => {
      if (!allow(`sync:${peerId}`, SYNC_LIMIT)) return refuse(peerId, 'too many sync requests');
      note('info', `Sync request from ${peerId}`);

      const state = [];
      let length = 0;
      const entries = getAll();
      for (const entry of [...entries.filter(e => !e.sharedFrom), ...entries.filter(e => e.sharedFrom)]) {
        // On the wire peerId is the author; the receiver attributes the entry to the peer that sent it.
        const { id, value, clock, updatedAt } = entry;
        const item = [id, { id, value, clock, peerId: authorOf(entry), updatedAt }];
        const size = (JSON.stringify(item)?.length ?? 0) + 1;
        if (length + size > MAX_SYNC_RESPONSE) continue;
        length += size;
        state.push(item);
      }

      SwarmTransport.sendToPeer(peerId, 'sync-response', { state, timestamp: Date.now() });
      for (const announcement of _announced.values()) {
        SwarmTransport.sendToPeer(peerId, 'artifact-announce', announcement);
      }
    };

    /**
     * Handle sync response - merge incoming state
     */
    const handleSyncResponse = (peerId, payload) => {
      if (!Array.isArray(payload?.state)) return refuse(peerId, 'malformed sync response');
      note('info', `Sync response from ${peerId}: ${payload.state.length} entries`);

      let count = 0;
      for (const item of payload.state.slice(0, MAX_REMOTE_ENTRIES)) {
        const [id, sent] = Array.isArray(item) ? item : [];
        const entry = readEntry(peerId, id, sent, sent?.peerId);
        if (!entry) {
          refuse(peerId, 'malformed synced entry');
          continue;
        }
        applyRemote(id, entry);
        count += 1;
      }

      EventBus.emit('swarm:sync-complete', { peerId, count });
    };

    /**
     * Handle goal update
     */
    const handleGoalUpdate = (peerId, payload) => {
      const entry = readEntry(peerId, payload?.id, payload);
      if (!entry) return refuse(peerId, 'malformed goal update');

      logger.debug(`[SwarmSync] Goal update from ${peerId}: ${entry.id}`);
      applyRemote(entry.id, entry);
    };

    /**
     * Handle reflection share
     */
    const handleReflectionShare = async (peerId, payload) => {
      const reflection = readReflection(peerId, payload?.reflection);
      if (!reflection) return refuse(peerId, 'malformed reflection');
      if (!allow(`reflection:${peerId}`, REFLECTION_LIMIT) || !allow('reflections', REFLECTION_TOTAL_LIMIT)) {
        return refuse(peerId, 'too many reflections');
      }

      note('info', `Reflection from ${peerId}`);

      // Add to local reflection store with provenance
      try {
        await ReflectionStore.add(reflection);
        EventBus.emit('swarm:reflection-received', { peerId, reflection });
      } catch (e) {
        logger.error(`[SwarmSync] Failed to store shared reflection:`, e);
      }
    };

    /**
     * Share a reflection with the swarm
     */
    const shareReflection = (reflection) => {
      const count = SwarmTransport.broadcast('reflection-share', { reflection });
      logger.info(`[SwarmSync] Shared reflection with ${count} peers`);
      return count;
    };

    /**
     * Announce artifact availability (pull model). Peers can then request the announced bytes;
     * announce again after changing the file.
     * @param {string} path - VFS path to share (e.g. /data/report.json)
     */
    const announceArtifact = async (path) => {
      try {
        const id = normalizePath(path);
        if (!id) {
          logger.warn('[SwarmSync] Path cannot be shared');
          return 0;
        }

        // A file that cannot be announced as it now is stops being on offer.
        _announced.delete(id);

        // Check if file exists in VFS
        if (!await VFS.exists(id)) {
          logger.warn(`[SwarmSync] File not found in VFS: ${id}`);
          return 0;
        }

        // Read content from VFS
        const content = await VFS.read(id);
        const size = content?.length || 0;

        if (!isSize(size)) {
          logger.warn(`[SwarmSync] File cannot be shared: ${size} characters, limit ${MAX_ARTIFACT_SIZE}`);
          return 0;
        }

        const announcement = {
          id,  // Use VFS path as artifact ID
          name: id.split('/').pop(),
          type: 'file',
          size,
          hash: simpleHash(content), // older peers; verifies nothing
          sha256: await sha256(content)
        };
        _announced.delete(id);
        if (_announced.size >= MAX_ANNOUNCEMENTS) _announced.delete(_announced.keys().next().value);
        _announced.set(id, announcement);

        const count = SwarmTransport.broadcast('artifact-announce', announcement);

        logger.info(`[SwarmSync] Announced file ${id} to ${count} peers`);
        return count;
      } catch (e) {
        logger.error(`[SwarmSync] Failed to announce artifact:`, e);
        return 0;
      }
    };

    /** Whether peers can request this path now. */
    const isAnnounced = (path) => _announced.has(normalizePath(path));

    /**
     * Handle artifact announcement. One without SHA-256 (an older peer) is reported, but cannot be
     * requested: nothing would show that the content is the file that was announced.
     */
    const handleArtifactAnnounce = (peerId, payload) => {
      const id = payload?.id;
      if (normalizePath(id) !== id || !id || !isSize(payload.size)) return refuse(peerId, 'malformed announcement');
      const { size } = payload;
      const name = id.split('/').pop();
      const digest = typeof payload.sha256 === 'string' && /^[0-9a-f]{64}$/.test(payload.sha256) ? payload.sha256 : null;
      if (payload.sha256 !== undefined && !digest) return refuse(peerId, 'malformed announcement');

      note('info', `Artifact announced from ${peerId}: ${name} (${size} characters)`);

      if (digest) {
        const offers = _offers.get(peerId) || new Map();
        _offers.delete(peerId);
        if (_offers.size >= MAX_ANNOUNCING_PEERS) _offers.delete(_offers.keys().next().value);
        _offers.set(peerId, offers);
        offers.delete(id);
        if (offers.size >= MAX_ANNOUNCEMENTS) offers.delete(offers.keys().next().value);
        offers.set(id, { id, size, sha256: digest });
      }

      EventBus.emit('swarm:artifact-available', {
        peerId,
        id,
        name,
        type: 'file',
        size,
        hash: isText(payload.hash, 16) ? payload.hash : null,
        sha256: digest
      });
    };

    /** What a connected peer announced for a path and this instance can verify, or null. */
    const getAnnouncement = (peerId, path) => _offers.get(peerId)?.get(normalizePath(path)) || null;

    /** End a transfer and free its slot and timer. */
    const release = (key, transfer) => {
      clearTimeout(transfer.timer);
      if (_transfers.get(key) === transfer) _transfers.delete(key);
    };

    /**
     * Request an artifact a peer announced
     */
    const requestArtifact = (peerId, artifactId) => {
      const offer = getAnnouncement(peerId, artifactId);
      if (!offer) {
        logger.warn('[SwarmSync] Not requested: the peer has not announced this path with a SHA-256');
        return false;
      }

      const { id, size, sha256: digest } = offer;
      const key = transferKeyOf(peerId, id);

      if (_transfers.size >= MAX_CONCURRENT_TRANSFERS) {
        logger.warn(`[SwarmSync] Too many concurrent transfers: ${id}`);
        return false;
      }

      if (_transfers.has(key)) {
        logger.warn(`[SwarmSync] Transfer already in progress: ${key}`);
        return false;
      }

      const transfer = {
        peerId, id, size, sha256: digest,
        total: Math.ceil(size / CHUNK_SIZE),
        chunks: new Map(),
        transferId: null
      };
      // Set request-side timeout to clean up if peer never responds
      transfer.timer = setTimeout(() => {
        logger.warn(`[SwarmSync] Artifact request timeout: ${key}`);
        release(key, transfer);
        EventBus.emit('swarm:artifact-timeout', { peerId, artifactId: id });
      }, TRANSFER_TIMEOUT);
      _transfers.set(key, transfer);

      let sent = false;
      try {
        sent = SwarmTransport.sendToPeer(peerId, 'artifact-request', { id });
      } catch (e) {
        logger.error('[SwarmSync] Failed to request artifact:', e);
      }
      if (!sent) {
        release(key, transfer);
        return false;
      }
      logger.info(`[SwarmSync] Requested artifact ${id} from ${peerId}`);

      return true;
    };

    /**
     * Handle artifact request - send an announced file that still has its announced bytes
     */
    const handleArtifactRequest = async (peerId, payload) => {
      const announcement = _announced.get(payload?.id);
      if (!announcement) return refuse(peerId, 'request for a file not announced');
      const { id } = announcement;
      const key = transferKeyOf(peerId, id);
      if (_serving.has(key) || !allow(`serve:${peerId}`, SERVE_LIMIT)) return refuse(peerId, 'too many file requests');

      _serving.add(key);
      try {
        const content = await VFS.exists(id) ? await VFS.read(id) : null;
        const unchanged = typeof content === 'string' && content.length === announcement.size
          && await sha256(content) === announcement.sha256;
        if (!unchanged || _announced.get(id) !== announcement) {
          note('warn', `Not sent: ${id} changed after it was announced`);
          return;
        }

        // Chunk and send
        const chunks = chunkData(content);
        const transferId = generateId('xfer');

        for (let i = 0; i < chunks.length; i++) {
          const sent = SwarmTransport.sendToPeer(peerId, 'artifact-chunk', {
            transferId,
            artifactId: id,
            seq: i,
            total: chunks.length,
            data: chunks[i]
          });
          if (!sent) {
            note('warn', `Stopped sending ${id} to ${peerId}`);
            return;
          }
        }

        note('info', `Sent file ${id} in ${chunks.length} chunks`);
      } catch (e) {
        note('error', `Failed to send ${id}: ${e.message}`);
      } finally {
        _serving.delete(key);
      }
    };

    /**
     * Handle artifact chunk
     */
    const handleArtifactChunk = (peerId, payload) => {
      const { transferId, artifactId, seq, data } = isRecord(payload) ? payload : {};
      const key = typeof artifactId === 'string' ? transferKeyOf(peerId, artifactId) : null;
      const transfer = _transfers.get(key);
      if (!transfer) return refuse(peerId, 'chunk of a file not requested');

      if (!isExpectedChunk(transfer, payload)) {
        return refuse(peerId, 'chunk that does not match the request');
      }

      if (transfer.transferId === null) {
        // The peer answered: the rest must follow within the transfer timeout
        transfer.transferId = transferId;
        clearTimeout(transfer.timer);
        transfer.timer = setTimeout(() => {
          logger.warn(`[SwarmSync] Transfer timeout: ${key}`);
          release(key, transfer);
        }, TRANSFER_TIMEOUT);
      }

      transfer.chunks.set(seq, data);

      // Send ack
      SwarmTransport.sendToPeer(peerId, 'artifact-ack', {
        transferId,
        seq
      });

      if (transfer.chunks.size === transfer.total) void completeTransfer(key, transfer);
    };

    /**
     * Check a complete transfer against its announcement and save it under /shared/.
     * The slot stays taken until the file is saved or refused.
     */
    const completeTransfer = async (key, transfer) => {
      const { peerId, id } = transfer;
      clearTimeout(transfer.timer);
      try {
        // Reassemble
        const content = Array.from({ length: transfer.total }, (_, seq) => transfer.chunks.get(seq)).join('');
        const verified = content.length === transfer.size && await sha256(content) === transfer.sha256;
        if (_transfers.get(key) !== transfer) return;
        if (!verified) {
          logger.warn(`[SwarmSync] Refused ${id} from ${peerId}: content does not match its announcement`);
          EventBus.emit('swarm:artifact-rejected', { peerId, artifactId: id });
          return;
        }

        // Save to /shared/ directory, preserving path structure
        const targetPath = `/shared${id}`;
        await VFS.write(targetPath, content);
        logger.info(`[SwarmSync] Saved shared file from ${peerId} to ${targetPath}`);

        EventBus.emit('swarm:artifact-received', {
          peerId,
          artifactId: id,
          content,
          sharedFrom: peerId
        });
      } catch (e) {
        logger.error(`[SwarmSync] Failed to save shared file:`, e);
      } finally {
        release(key, transfer);
      }
    };

    /**
     * Handle artifact ack
     */
    const handleArtifactAck = (peerId) => {
      // Could track delivery confirmation if needed
      logger.debug(`[SwarmSync] Chunk ack from ${peerId}`);
    };

    /**
     * Chunk data into pieces
     */
    const chunkData = (data) => {
      const chunks = [];
      for (let i = 0; i < data.length; i += CHUNK_SIZE) {
        chunks.push(data.slice(i, i + CHUNK_SIZE));
      }
      return chunks;
    };

    /**
     * Weak hash older peers expect in an announcement; content is verified with SHA-256
     */
    const simpleHash = (str) => {
      let hash = 0;
      for (let i = 0; i < str.length; i++) {
        const char = str.charCodeAt(i);
        hash = ((hash << 5) - hash) + char;
        hash = hash & hash;
      }
      return hash.toString(16);
    };

    /**
     * Get sync stats
     */
    const getStats = () => ({
      syncedEntries: _syncedState.size,
      pendingTransfers: Array.from(_transfers.values()).filter(transfer => transfer.transferId !== null).length,
      activeTransfers: _transfers.size
    });

    return {
      init,
      setLocal,
      applyRemote,
      get,
      getAll,
      merge,
      shareReflection,
      announceArtifact,
      isAnnounced,
      getAnnouncement,
      requestArtifact,
      getStats
    };
  }
};

export default SwarmSync;
