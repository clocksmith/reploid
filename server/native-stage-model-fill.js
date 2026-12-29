/** Fills a model directory with one stage of a split model: the verified pieces that stage loads, at their real
 * offsets in shard files of their full size, plus the model's small non-weight files. Nothing belonging only to another
 * stage is asked for. Every piece is checked against the pinned index before it is written. An interrupted fill resumes
 * from what is on disk, by hash. Where the bytes come from is the caller's port. */
import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { countSupplier } from '../packages/reploid/src/artifacts/custody/runtime.js';
import { assertSameStage, beginStageDirectory, finishStageDirectory, holdStageDirectory, isUnusedDirectory, readStageDirectory, stageDirectoryRecord, syncDirectory } from './native-stage-directory.js';
import { assignStagePieces, stageRequirements } from './native-stage-pieces.js';

const assert = (ok, message, code) => { if (!ok) throw Object.assign(new Error(message), code ? { code } : {}); };
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const plainName = name => typeof name === 'string' && /^[A-Za-z0-9_.-]+$/.test(name) && !/^\.\.?$/.test(name);
const total = (rows, key) => rows.reduce((sum, row) => sum + row[key], 0);
// A piece that starts and ends inside a disk block takes part of one more block at each end.
const BLOCK_ROUNDING = 2 * 4096;

async function readPiece(root, piece) {
  let handle;
  try { handle = await fs.open(path.join(root, piece.path), constants.O_RDONLY | constants.O_NOFOLLOW); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  try {
    const bytes = new Uint8Array(piece.size); let received = 0;
    while (received < piece.size) {
      const { bytesRead } = await handle.read(bytes, received, piece.size - received, piece.offset + received);
      if (bytesRead === 0) return null;
      received += bytesRead;
    }
    return bytes;
  } finally { await handle.close(); }
}

/** Returns only after the bytes are durable, so the caller may then drop any other copy. */
async function writePiece(root, piece, bytes) {
  const handle = await fs.open(path.join(root, piece.path), constants.O_RDWR | constants.O_NOFOLLOW);
  try {
    let written = 0;
    while (written < bytes.byteLength) written += (await handle.write(bytes, written, bytes.byteLength - written, piece.offset + written)).bytesWritten;
    await handle.sync();
  } finally { await handle.close(); }
}

/** What the files take when growing one reserves its whole size: the bytes still missing from their full sizes. */
async function missingLength(root, files) {
  let bytes = 0;
  for (const file of files) bytes += file.size - Math.min(file.size, (await fs.lstat(path.join(root, file.path)).catch(() => null))?.size ?? 0);
  return bytes;
}

/** Creates `name` at its full size. The bytes no stage piece covers stay a hole. */
async function sizeFile(root, name, size) {
  const handle = await fs.open(path.join(root, name), constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW, 0o600);
  try {
    const info = await handle.stat(); assert(info.isFile(), 'A stage shard must be a regular file');
    if (info.size !== size) await handle.truncate(size);
  } finally { await handle.close(); }
}

async function writeFile(root, name, bytes) {
  const temporary = path.join(root, name + '.' + randomUUID() + '.tmp');
  try {
    const handle = await fs.open(temporary, 'wx', 0o600);
    try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
    await fs.rename(temporary, path.join(root, name));
  } finally { await fs.rm(temporary, { force: true }); }
}

/** What the directory will hold: the stage's weight ranges, every piece of the indexed non-weight files (the
 * tokenizer), and the pinned files outside the index (the manifest; the piece index unless the release ships it). */
export function stageModelFillPlan({ model, manifest, index, plan, planId, stageIndex, resolvePartitionTensorOwnership }) {
  const assigned = assignStagePieces({ manifest, index, plan, resolvePartitionTensorOwnership })[stageIndex];
  assert(assigned?.ranges.length, 'The plan has no such stage', 'STAGE_ASSIGNMENT_INVALID');
  const shards = new Set(manifest.shards.map(shard => shard.filename)), sizes = new Map(index.files.map(file => [file.path, file.size]));
  const other = index.files.filter(file => !shards.has(file.path));
  const pieces = [...assigned.ranges, ...other.flatMap(file => file.pieces.map(piece => ({ ...piece, path: file.path })))];
  const names = [...new Set(pieces.map(piece => piece.path))];
  const descriptor = model.source.files.find(file => file.role === 'model-piece-index');
  const metadata = model.source.files.filter(file => plainName(file.path) && !sizes.has(file.path)
    && !(file === descriptor && String(file.url || '').startsWith('/config/')));
  assert(names.every(plainName) && metadata.some(file => file.path === 'manifest.json'), 'Stage files must have plain names and a pinned manifest');
  return { ...stageRequirements(assigned), pieces, metadata, files: names.map(name => ({ path: name, size: sizes.get(name) })),
    record: stageDirectoryRecord({ model, planId, stageIndex, indexSha256: descriptor.hash, ranges: assigned.ranges }) };
}

/**
 * Ports: `acquire(piece, {signal})` as in fillWholeModelDirectory; `cached(piece)` returns a verified copy an earlier
 * run left in the transfer cache, or null; `release(piece)` drops that copy; `readMetadata(file, signal)`;
 * `freeBytes(root)`. `scratchBytes` is what transfers in progress may hold beside the directory. `holes` is false where
 * the bytes a file does not hold take disk space too, as on Windows.
 *
 * `release` is called only once the piece is durable in the directory. A crash in between leaves a spare copy, never a
 * lost piece, and the next run drops spares before it asks for anything, so they cannot use up a bounded cache.
 */
export async function fillStageModelDirectory({ root, model, manifest, index, plan, planId, stageIndex, resolvePartitionTensorOwnership, acquire, readMetadata,
  cached = async () => null, release = async () => {}, freeBytes, holes = process.platform !== 'win32', scratchBytes = 0, concurrency = 1, signal = new AbortController().signal, onProgress = () => {} }) {
  assert(Number.isSafeInteger(concurrency) && concurrency > 0, 'Explicit fill concurrency required');
  root = await fs.realpath(root);
  const started = Date.now(), wanted = stageModelFillPlan({ model, manifest, index, plan, planId, stageIndex, resolvePartitionTensorOwnership }), { record } = wanted;
  const descriptor = model.source.files.find(file => file.role === 'model-piece-index');
  const inspect = async () => {
    const present = await readStageDirectory(root);
    if (present) assertSameStage(present, record);
    else assert(await isUnusedDirectory(root, descriptor), 'This directory already holds files that are not a stage of this model. Choose an empty directory.',
      'STAGE_DIRECTORY_CONFLICT');
    return present;
  };
  // Checked before the lock, which leaves a file, and again under it: another process may have filled it meanwhile.
  await inspect();
  const unlock = await holdStageDirectory(root);
  try {
    const present = await inspect();
    if (present?.complete) return { complete: true, filled: false, stageIndex, assignedBytes: record.assignedBytes, ...stageRequirements(wanted) };
    const totals = { ...stageRequirements(wanted), stageIndex, pieces: wanted.pieces.length, bytes: total(wanted.pieces, 'size') + total(wanted.metadata, 'sizeBytes') };
    const progress = { fetchedPieces: 0, fetchedBytes: 0, reusedPieces: 0, reusedBytes: 0, sources: {}, suppliers: {} };
    const emit = (phase, extra = {}) => onProgress(structuredClone({ phase, ...totals, ...progress, elapsedMs: Date.now() - started, ...extra }));
    const count = (source, rows, reused) => {
      const row = progress.sources[source] ||= { pieces: 0, bytes: 0 }, bytes = total(rows, 'size');
      row.pieces += rows.length; row.bytes += bytes;
      progress[reused ? 'reusedPieces' : 'fetchedPieces'] += rows.length; progress[reused ? 'reusedBytes' : 'fetchedBytes'] += bytes;
      emit('piece', { path: rows[0].path, reused, source });
    };
    // Equal content at two places is one transfer.
    const missing = new Map(), onDisk = [];
    for (const piece of wanted.pieces) {
      signal.throwIfAborted();
      const bytes = present && await readPiece(root, piece);
      if (bytes && 'sha256:' + sha256(bytes) === piece.identity) onDisk.push(piece);
      else missing.set(piece.identity, [...missing.get(piece.identity) ?? [], piece]);
    }
    const lacking = [...missing.values()].flat();
    const needed = (holes ? total(lacking, 'size') : await missingLength(root, wanted.files)) + total(wanted.metadata, 'sizeBytes') + scratchBytes
      + (lacking.length + wanted.metadata.length + 1) * BLOCK_ROUNDING;
    const available = await freeBytes(root);
    assert(available >= needed, `This stage needs ${needed} bytes; ${available} are free`, 'STAGE_MODEL_STORAGE');
    if (!present) await beginStageDirectory(root, record);
    for (const file of wanted.files) await sizeFile(root, file.path, file.size);
    await syncDirectory(root);
    emit('start');
    if (onDisk.length) count('stage-directory', onDisk, true);
    for (const piece of onDisk) if (!missing.has(piece.identity)) await release(piece);
    const store = async (pieces, bytes) => {
      for (const piece of pieces) await writePiece(root, piece, bytes);
      await release(pieces[0]);
    };
    const checked = (piece, bytes) => {
      assert(bytes instanceof Uint8Array && bytes.byteLength === piece.size && 'sha256:' + sha256(bytes) === piece.identity,
        `Rejected unverified bytes for piece ${piece.identity} of ${piece.path}`, 'STAGE_MODEL_PIECE_REJECTED');
      return bytes;
    };
    for (const [identity, pieces] of missing) {
      signal.throwIfAborted();
      const bytes = await cached(pieces[0]);
      if (!bytes) continue;
      await store(pieces, checked(pieces[0], bytes)); missing.delete(identity); count('verified-cache', pieces, true);
    }
    const queue = [...missing.values()], failure = new AbortController(), current = AbortSignal.any([signal, failure.signal]);
    const worker = async () => {
      for (let pieces = queue.shift(); pieces; pieces = queue.shift()) {
        current.throwIfAborted();
        const got = await acquire(pieces[0], { signal: current });
        current.throwIfAborted();
        await store(pieces, checked(pieces[0], got.bytes));
        if (got.supplier) countSupplier(progress.suppliers, got.supplier, pieces[0].size);
        count(got.source, pieces, false);
      }
    };
    // Every write and acquisition settles before this returns, also after a failure.
    await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, () => worker().catch(error => failure.abort(error))));
    current.throwIfAborted();
    for (const file of wanted.metadata) {
      const read = await readMetadata(file, signal), bytes = read instanceof Uint8Array ? read : read?.bytes;
      assert(bytes instanceof Uint8Array && bytes.byteLength === file.sizeBytes && file.hashAlgorithm === 'sha256' && sha256(bytes) === file.hash,
        'Rejected unverified bytes for ' + file.path, 'STAGE_MODEL_FILE_REJECTED');
      await writeFile(root, file.path, bytes);
    }
    await syncDirectory(root);
    signal.throwIfAborted();
    await finishStageDirectory(root);
    emit('complete');
    return { complete: true, filled: true, assignedBytes: record.assignedBytes, ...totals, ...progress, elapsedMs: Date.now() - started };
  } finally { unlock(); }
}
