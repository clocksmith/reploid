/** Fills a whole-model directory from verified pieces so one machine can hold the complete
 * model. Every piece is checked against the pinned piece index, every assembled file against
 * its pinned whole-file hash (the manifest's shard hash or the catalog's file hash), and a
 * file appears under its final name only after that check (temporary `.partial` + rename).
 * An interrupted fill resumes: pieces already written and still matching their identity are
 * reused. The manifest is written last, so a directory with a matching manifest was either
 * placed by its owner or completed here. Where the bytes come from is the caller's port. */
import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { countSupplier, supplierLabel, OTHER_SUPPLIERS } from '../packages/reploid/src/artifacts/custody/runtime.js';
import { digestChunks, fileDigest } from './native-file-digest.js';
import { supersededIdentities } from './native-model-names.js';
import { keepSupersededFile } from './native-piece-index.js';
import { assertNotStageDirectory, syncDirectory } from './native-stage-directory.js';

const assert = (ok, message, code) => { if (!ok) throw Object.assign(new Error(message), code ? { code } : {}); };
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const plainName = name => typeof name === 'string' && /^[A-Za-z0-9_.-]+$/.test(name) && !/^\.\.?$/.test(name);
const isMetadataSource = file => plainName(file.path) && file.role !== 'model-piece-index';

async function regularSize(filename) {
  try { const info = await fs.lstat(filename); return info.isFile() ? info.size : -1; }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

/** True when the directory already holds the catalog manifest and every file it needs at its
 * pinned size. Reads only the local manifest, so an owner-provided directory never needs peers. Throws for a
 * directory that holds one stage of a split model: its files have their full size and other stages' bytes missing. */
export async function wholeModelDirectoryComplete(root, model) {
  await assertNotStageDirectory(root);
  let manifestBytes;
  try { manifestBytes = await fs.readFile(path.join(root, 'manifest.json')); }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
  if ('sha256:' + sha256(manifestBytes) !== model.identity) return false;
  const manifest = JSON.parse(manifestBytes.toString('utf8'));
  const required = [...(manifest.shards || []).map(shard => ({ path: shard.filename, size: shard.size })),
    ...(model.source?.files || []).filter(file => isMetadataSource(file) && file.path !== 'manifest.json')
      .map(file => ({ path: file.path, size: file.sizeBytes }))];
  for (const file of required) if (await regularSize(path.join(root, file.path)) !== file.size) return false;
  return true;
}

/** The files a complete directory holds: every file of the piece index with its pinned whole
 * hash, then catalog metadata outside the index, the manifest last. */
export function wholeModelFillPlan({ model, manifest, index }) {
  const pinned = new Map((model.source?.files || []).map(file => [file.path, file]));
  const assembled = index.files.map(file => {
    assert(plainName(file.path), 'Piece index names a file outside the model directory: ' + file.path);
    const shard = manifest.shards.find(row => row.filename === file.path), source = pinned.get(file.path);
    const hash = shard ? shard.hash : source?.hash;
    const hashAlgorithm = shard ? (shard.hashAlgorithm ?? manifest.hashAlgorithm) : source?.hashAlgorithm;
    assert(/^[a-f0-9]{64}$/.test(hash || '') && ['sha256', 'blake3'].includes(hashAlgorithm), 'Piece index names an unpinned file: ' + file.path);
    if (shard && source) assert(source.hashAlgorithm === hashAlgorithm && source.hash === hash && source.sizeBytes === shard.size,
      'Catalog and manifest disagree on shard identity: ' + file.path);
    assert(file.size === (shard ? shard.size : source.sizeBytes), 'Piece index size differs from the pinned file: ' + file.path);
    let offset = 0;
    for (const piece of file.pieces) { assert(piece.offset === offset && piece.size > 0, 'Pieces do not cover ' + file.path); offset += piece.size; }
    assert(offset === file.size, 'Pieces do not cover ' + file.path);
    return { path: file.path, size: file.size, hash, hashAlgorithm, pieces: file.pieces };
  });
  for (const shard of manifest.shards) assert(assembled.some(file => file.path === shard.filename), 'Piece index omits shard ' + shard.filename);
  const metadata = (model.source?.files || []).filter(file => isMetadataSource(file) && !assembled.some(row => row.path === file.path))
    .sort((a, b) => (a.path === 'manifest.json') - (b.path === 'manifest.json'));
  assert(metadata.at(-1)?.path === 'manifest.json', 'Catalog source files must pin manifest.json');
  return { assembled, metadata };
}

async function writeAtomically(root, name, bytes, signal) {
  const temporary = path.join(root, name + '.' + crypto.randomUUID() + '.tmp');
  let handle;
  try {
    handle = await fs.open(temporary, 'wx', 0o600); await handle.writeFile(bytes); await handle.sync(); await handle.close(); handle = null;
    signal?.throwIfAborted(); await fs.rename(temporary, path.join(root, name));
  } finally { await handle?.close(); await fs.unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; }); }
}

async function readRange(handle, offset, size) {
  const bytes = new Uint8Array(size); let received = 0;
  while (received < size) {
    const part = await handle.read(bytes, received, size - received, offset + received);
    if (part.bytesRead === 0) return null;
    received += part.bytesRead;
  }
  return bytes;
}

/**
 * `acquire(piece, {signal})` returns a piece's bytes, or `{bytes, source, supplier}` naming the
 * source class and the supplier (a room participant id or `origin:<repo>@<revision>`; never an address),
 * from an authorized source; they are verified here regardless. `readMetadata(file, signal)` returns a pinned catalog file.
 * `release(file)` lets the caller drop duplicate piece copies once `file` is in place.
 * `freeBytes(root)` reports writable space. `onProgress` receives `start`, `piece`, `file`
 * and `complete` events with cumulative counts: `sources` per source class and `suppliers`
 * per named supplier (bounded; a whole metadata file counts as one piece).
 */
export async function fillWholeModelDirectory({ root, model, manifest, index, acquire, readMetadata,
  release = async () => {}, freeBytes, concurrency = 1, signal = AbortSignal.timeout(2 ** 31 - 1), onProgress = () => {} }) {
  assert(Number.isSafeInteger(concurrency) && concurrency > 0, 'Explicit fill concurrency required');
  await assertNotStageDirectory(root);
  const started = Date.now(), plan = wholeModelFillPlan({ model, manifest, index });
  // Never overwrite a directory that holds another model. A directory that holds the manifest this model
  // replaced (a reissue under a new name) is the same weights: it is adopted, each file is still used only
  // after its whole hash matches, and the manifest is replaced last.
  let replacesManifest = false;
  try {
    const present = 'sha256:' + sha256(await fs.readFile(path.join(root, 'manifest.json')));
    assert(present === model.identity || supersededIdentities(model).includes(present),
      'Model directory holds a different manifest', 'WHOLE_MODEL_DIRECTORY_CONFLICT');
    replacesManifest = present !== model.identity;
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  // A file already under its final name is used only after its whole hash matches; one that
  // does not becomes the partial file, so its matching pieces are still reused.
  const missing = [];
  for (const file of plan.assembled) {
    const filename = path.join(root, file.path);
    if (await regularSize(filename) === file.size && await fileDigest(filename, file.hashAlgorithm, signal) === file.hash) continue;
    if (await regularSize(filename) !== null) await fs.rename(filename, filename + '.partial');
    missing.push(file);
  }
  const metadata = [];
  for (const file of plan.metadata) {
    const filename = path.join(root, file.path);
    if (file.path !== 'manifest.json' && await regularSize(filename) === file.sizeBytes && await fileDigest(filename, file.hashAlgorithm, signal) === file.hash) continue;
    metadata.push(file);
  }
  // The piece index kept in the directory (an external index, not one bundled under /config) belongs to the
  // manifest beside it. A rename replaces the manifest, so an index left from the earlier name is replaced
  // in the same fill, before the manifest, from the verified catalog source; otherwise every later load
  // refuses the directory ('Native piece index differs from the approved catalog').
  const indexFile = (model.source?.files || []).find(file => file.role === 'model-piece-index' && plainName(file.path)
    && !String(file.url || '').startsWith('/config/'));
  const keptIndex = indexFile && path.join(root, indexFile.path), keptIndexSize = keptIndex && await regularSize(keptIndex);
  if (keptIndexSize != null && !(keptIndexSize === indexFile.sizeBytes && await fileDigest(keptIndex, indexFile.hashAlgorithm, signal) === indexFile.hash)) {
    metadata.splice(metadata.length - 1, 0, indexFile);
  }
  const totals = { files: missing.length + metadata.length, pieces: missing.reduce((sum, file) => sum + file.pieces.length, 0),
    bytes: missing.reduce((sum, file) => sum + file.size, 0) + metadata.reduce((sum, file) => sum + file.sizeBytes, 0) };
  const progress = { fetchedPieces: 0, fetchedBytes: 0, reusedPieces: 0, reusedBytes: 0, duplicateReads: 0, completedFiles: 0, sources: {}, suppliers: {} };
  const requestedPieceIdentities = new Set();
  const count = (source, bytes) => { const row = progress.sources[source] ||= { pieces: 0, bytes: 0 }; row.pieces++; row.bytes += bytes; };
  const emit = (phase, extra = {}) => onProgress(structuredClone({ phase, ...totals, ...progress, elapsedMs: Date.now() - started, ...extra }));
  const available = await freeBytes(root);
  assert(available >= totals.bytes, `Model directory needs ${totals.bytes} bytes; ${available} are free`, 'WHOLE_MODEL_STORAGE');
  emit('start');
  for (const file of missing) {
    signal.throwIfAborted();
    const partial = path.join(root, file.path + '.partial');
    const handle = await fs.open(partial, constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW, 0o600);
    try {
      const info = await handle.stat(); assert(info.isFile(), 'Partial model file must be a regular file');
      if (info.size > file.size) await handle.truncate(file.size);
      const queue = file.pieces.slice();
      const failure = new AbortController();
      const current = AbortSignal.any([signal, failure.signal]);
      const worker = async () => {
        for (let piece = queue.shift(); piece; piece = queue.shift()) {
          current.throwIfAborted();
          const present = await readRange(handle, piece.offset, piece.size);
          if (present && 'sha256:' + sha256(present) === piece.identity) {
            progress.reusedPieces++; progress.reusedBytes += piece.size; count('partial-file', piece.size);
            emit('piece', { path: file.path, reused: true, source: 'partial-file' }); continue;
          }
          if (requestedPieceIdentities.has(piece.identity)) progress.duplicateReads++;
          else requestedPieceIdentities.add(piece.identity);
          const acquired = await acquire({ ...piece, path: file.path }, { signal: current });
          const bytes = acquired instanceof Uint8Array ? acquired : acquired?.bytes;
          const source = acquired instanceof Uint8Array ? 'acquired' : String(acquired?.source || 'acquired');
          const supplier = acquired instanceof Uint8Array ? null : acquired?.supplier ?? null;
          current.throwIfAborted();
          assert(bytes instanceof Uint8Array && bytes.byteLength === piece.size && 'sha256:' + sha256(bytes) === piece.identity,
            `Rejected unverified bytes for piece ${piece.identity} of ${file.path}`, 'WHOLE_MODEL_PIECE_REJECTED');
          let written = 0;
          while (written < bytes.byteLength) written += (await handle.write(bytes, written, bytes.byteLength - written, piece.offset + written)).bytesWritten;
          progress.fetchedPieces++; progress.fetchedBytes += piece.size; count(source, piece.size);
          if (supplier) countSupplier(progress.suppliers, supplier, piece.size);
          emit('piece', { path: file.path, reused: false, source, ...(supplier ? { supplier: Object.hasOwn(progress.suppliers, supplierLabel(supplier)) ? supplierLabel(supplier) : OTHER_SUPPLIERS } : {}) });
        }
      };
      // Join out-of-order writes and acquisition cleanup before closing the shared
      // partial file. A failed worker also wakes siblings waiting for a peer.
      await Promise.all(Array.from({ length: Math.min(concurrency, file.pieces.length) },
        () => worker().catch(error => failure.abort(error))));
      current.throwIfAborted();
      await handle.sync();
    } finally { await handle.close(); }
    const actual = await fileDigest(partial, file.hashAlgorithm, signal);
    if (actual !== file.hash) {
      await fs.unlink(partial);
      assert(false, `Assembled ${file.path} differs from its pinned hash`, 'WHOLE_MODEL_FILE_REJECTED');
    }
    await fs.rename(partial, path.join(root, file.path)); await syncDirectory(root);
    progress.completedFiles++; emit('file', { path: file.path });
    await release(file);
  }
  for (const file of metadata) {
    const read = await readMetadata(file, signal);
    const bytes = read instanceof Uint8Array ? read : read?.bytes;
    assert(bytes instanceof Uint8Array && bytes.byteLength === file.sizeBytes && await digestChunks([bytes], file.hashAlgorithm) === file.hash,
      'Rejected unverified bytes for ' + file.path, 'WHOLE_MODEL_FILE_REJECTED');
    // The replaced manifest and index stay beside the new ones as `<name>.superseded-<hash>`.
    if (file === indexFile || (file.path === 'manifest.json' && replacesManifest)) await keepSupersededFile(root, file.path);
    await writeAtomically(root, file.path, bytes, signal); await syncDirectory(root);
    if (!(read instanceof Uint8Array) && read?.supplier) countSupplier(progress.suppliers, read.supplier, bytes.byteLength);
    progress.completedFiles++; emit('file', { path: file.path, ...(read instanceof Uint8Array ? {} : { source: read?.source }) });
  }
  emit('complete');
  const elapsedMs = Date.now() - started;
  const bytesPerSecond = elapsedMs > 0 ? Math.round((progress.fetchedBytes * 1000) / elapsedMs) : 0;
  return { ...totals, ...progress, elapsedMs, totalAcquisitionMs: elapsedMs, bytesPerSecond };
}
