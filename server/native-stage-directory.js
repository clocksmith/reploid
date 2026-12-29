/** A model directory that holds one stage of a pinned partition plan, not a whole model. Its shard files keep their
 * full size with the other stages' bytes left out, so a size check cannot tell them from complete files. A record
 * beside them says what they are: `stage-directory.partial.json` from before the first shard is created until every
 * assigned byte is on disk, then, by one rename, `stage-directory.json`. Anything that needs a whole model refuses a
 * directory holding either name. The Stage 1 builder (scripts/stage1/build-stage-directory.js) writes the second name
 * under a schema of its own; such a directory is refused as a whole model too, and never filled or changed here. */
import fs from 'node:fs/promises';
import path from 'node:path';
import { constants } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { assignStagePieces, stageRequirements } from './native-stage-pieces.js';

export const STAGE_DIRECTORY_SCHEMA = 'reploid.stage-directory/v1';
export const STAGE_DIRECTORY_RECORD = 'stage-directory.json';
export const STAGE_DIRECTORY_PARTIAL = 'stage-directory.partial.json';
const BUILDER_SCHEMA = 'reploid.stage1-stage-directory/v1';
const LOCK = '.stage-fill.lock';
const BOUND = ['schema', 'modelId', 'modelIdentity', 'planId', 'stageIndex', 'indexSha256', 'rangeCount', 'assignedBytes', 'rangesDigest'];
const SQLITE_BUSY = 5;
const coded = (code, message, cause) => Object.assign(new Error(message, cause ? { cause } : {}), { code });
const byPosition = (a, b) => {
  if (a.path !== b.path) return a.path < b.path ? -1 : 1;
  return a.offset - b.offset;
};

/** Independent of listing order: the same set of ranges always has the same digest. */
export function rangesDigest(ranges) {
  const rows = [...ranges].sort(byPosition).map(range => [range.path, range.offset, range.size, range.identity]);
  return 'sha256:' + createHash('sha256').update(JSON.stringify(rows)).digest('hex');
}

/** What a stage directory holds, all known before its first byte: the same record is written first and kept last. */
export function stageDirectoryRecord({ model, planId, stageIndex, indexSha256, ranges }) {
  return { schema: STAGE_DIRECTORY_SCHEMA, modelId: model.id, modelIdentity: model.identity, planId, stageIndex, indexSha256,
    rangeCount: ranges.length, assignedBytes: ranges.reduce((sum, range) => sum + range.size, 0), rangesDigest: rangesDigest(ranges),
    ranges: [...ranges].sort(byPosition).map(range => [range.path, range.offset]) };
}

async function readRecord(filename) {
  let text;
  try { text = await fs.readFile(filename, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  // An unreadable record still marks the directory: its files may have holes.
  try { const value = JSON.parse(text); return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {}; } catch { return {}; }
}

/** `null` when no stage record is present; otherwise its record and one of three kinds. `complete` tells whether a fill of
 * this code wrote every assigned byte. `foreign` is a finished directory of the Stage 1 builder. `unusable` is any other
 * mark: an unreadable or unknown record, or both names at once. Nothing may be read from such a directory. */
export async function readStageDirectory(root) {
  const [partial, complete] = await Promise.all([STAGE_DIRECTORY_PARTIAL, STAGE_DIRECTORY_RECORD].map(name => readRecord(path.join(root, name))));
  if (!partial && !complete) return null;
  const record = complete ?? partial;
  const both = Boolean(partial && complete), foreign = !both && Boolean(complete) && record.schema === BUILDER_SCHEMA;
  const unusable = !foreign && (both || record.schema !== STAGE_DIRECTORY_SCHEMA || !Array.isArray(record.ranges));
  return { complete: Boolean(complete) && !foreign && !unusable, foreign, unusable, record };
}

/** Whether a fill may start in `root`: nothing is there but this code's own lock or unfinished first record, and the
 * model's pinned piece index, which reading the model's metadata may have kept. */
export async function isUnusedDirectory(root, descriptor) {
  for (const name of await fs.readdir(root)) {
    // The lock leaves a journal of its own beside it.
    if (name.startsWith(LOCK) || name.startsWith(STAGE_DIRECTORY_PARTIAL + '.')) continue;
    if (name !== descriptor?.path) return false;
    const bytes = await fs.readFile(path.join(root, name));
    if (createHash('sha256').update(bytes).digest('hex') !== descriptor.hash) return false;
  }
  return true;
}

/** Throws when `root` holds one stage. Called before anything reads or fills a directory as a whole model. */
export async function assertNotStageDirectory(root) {
  if (await readStageDirectory(root)) {
    throw coded('STAGE_DIRECTORY_NOT_WHOLE_MODEL', 'This directory holds one stage of a split model, not the whole model. Choose another directory for the whole model.');
  }
}

/** Refuses a directory recorded for anything but exactly this stage. */
export function assertSameStage(present, expected) {
  const differs = present.foreign || present.unusable ? 'record' : BOUND.find(key => present.record[key] !== expected[key]);
  if (differs) throw coded('STAGE_DIRECTORY_CONFLICT', `This directory already holds another stage or model (${differs} differs). Choose an empty directory.`);
}

/** The ranges a finished directory holds, joined to the verified piece index. Only these may be read or offered:
 * every other byte of its shard files is a hole that reads as zeros. */
export function heldStageRanges(record, index) {
  const pieces = new Map(index.files.flatMap(file => file.pieces.map(piece => [file.path + '\0' + piece.offset, { ...piece, path: file.path }])));
  const ranges = record.ranges.map(([name, offset]) => pieces.get(name + '\0' + offset));
  if (ranges.some(range => !range) || new Set(ranges).size !== ranges.length || rangesDigest(ranges) !== record.rangesDigest) {
    throw coded('STAGE_DIRECTORY_CONFLICT', 'The stage record does not match the pinned piece index');
  }
  return ranges;
}

/** What opening a partition from `root` needs to know first: `null` for a directory no stage record marks, which is read as
 * it is. A marked one opens only when finished, and only for a `stage` its caller names: `{ index, resolvePlan(manifest) }`. */
export async function readFinishedStage(root, stage) {
  const present = await readStageDirectory(root);
  if (present?.unusable) throw coded('STAGE_DIRECTORY_CONFLICT', 'The stage record of this directory cannot be read, or there are two. Choose an empty directory.');
  if (present && !present.complete && !present.foreign) {
    throw coded('STAGE_DIRECTORY_CONFLICT', 'This directory holds an unfinished stage of a split model. Start that stage by its number to finish it, or choose another directory.');
  }
  if (present && !stage) throw coded('STAGE_DIRECTORY_CONFLICT', 'This directory holds one stage of a split model and opens only for that stage. Choose another directory.');
  return present;
}

/** The pieces a finished stage may be read for, and the check that every read must pass before any cache, file or peer is
 * asked: elsewhere its shard files are holes, and a hole passes the hash check of a piece that is all zeros. */
export function admitStageRanges(present, { model, manifest, index, stage, resolvePartitionTensorOwnership }) {
  const { record } = present, { plan, planId } = stage.resolvePlan(manifest);
  const assigned = assignStagePieces({ manifest, index, plan, resolvePartitionTensorOwnership })[stage.index];
  const ranges = assigned?.ranges ?? [];
  // The builder's record names no plan; its digest still names exactly these ranges.
  if (record.modelIdentity !== model.identity || record.stageIndex !== stage.index || !present.foreign && record.planId !== planId
    || !ranges.length || record.rangesDigest !== rangesDigest(ranges)) {
    throw coded('STAGE_DIRECTORY_CONFLICT', 'This directory holds another stage, plan or model than the one being opened. Choose another directory.');
  }
  const shards = new Set(manifest.shards.map(shard => shard.filename)), place = piece => piece.path + '\0' + piece.offset;
  const pieces = [...ranges, ...index.files.filter(file => !shards.has(file.path)).flatMap(file => file.pieces.map(piece => ({ ...piece, path: file.path })))];
  const held = new Map(pieces.map(piece => [place(piece), piece]));
  return { ...stageRequirements(assigned), pieces, assertHeld(piece) {
    const own = held.get(place(piece));
    if (!own || own.size !== piece.size || own.identity !== piece.identity) {
      throw coded('STAGE_RANGE_NOT_HELD', `${piece.path} at ${piece.offset} is not part of this stage`);
    }
  } };
}

export async function syncDirectory(root) {
  let handle;
  try { handle = await fs.open(root, 'r'); await handle.sync(); }
  catch (error) { if (!['EISDIR', 'EINVAL', 'EPERM', 'EBADF'].includes(error.code)) throw error; }
  finally { await handle?.close(); }
}

/** Marks an empty directory as an unfinished stage, before any shard file exists in it. */
export async function beginStageDirectory(root, record) {
  const temporary = path.join(root, `${STAGE_DIRECTORY_PARTIAL}.${randomUUID()}.tmp`);
  try {
    const handle = await fs.open(temporary, 'wx', 0o600);
    try { await handle.writeFile(JSON.stringify(record) + '\n'); await handle.sync(); } finally { await handle.close(); }
    await fs.rename(temporary, path.join(root, STAGE_DIRECTORY_PARTIAL)); await syncDirectory(root);
  } finally { await fs.rm(temporary, { force: true }); }
}

/** One rename turns the unfinished record into the finished one, so a crash leaves exactly one of the two names. */
export async function finishStageDirectory(root) {
  await fs.rename(path.join(root, STAGE_DIRECTORY_PARTIAL), path.join(root, STAGE_DIRECTORY_RECORD));
  await syncDirectory(root);
}

/** Holds the right to fill `root` until the returned function is called. Call it only for a directory a fill may use:
 * it leaves a lock file there. The operating system drops the lock when the process ends, however it ends. */
export async function holdStageDirectory(root) {
  const file = path.join(root, LOCK);
  // Windows has no flag that refuses a link while opening, so look first. SQLite would follow one to its target.
  if ((await fs.lstat(file).catch(error => { if (error.code !== 'ENOENT') throw error; }))?.isSymbolicLink()) {
    throw coded('ELOOP', 'The stage directory\'s lock file is a link');
  }
  await (await fs.open(file, constants.O_CREAT | constants.O_RDWR | (constants.O_NOFOLLOW ?? 0), 0o600)).close();
  const { DatabaseSync } = await import('node:sqlite');
  const lock = new DatabaseSync(file);
  try { lock.exec('BEGIN EXCLUSIVE'); }
  catch (error) {
    lock.close();
    if (error.errcode !== SQLITE_BUSY) throw error;
    throw coded('STAGE_DIRECTORY_BUSY', 'Another process is already filling this stage directory', error);
  }
  let held = true;
  return () => { if (held) { held = false; lock.close(); } };
}
