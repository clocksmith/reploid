/** A stage that is not on this computer's disk is read piece by piece into the piece cache, which has a limit. This says
 * before the first transfer when the missing pieces cannot fit, instead of failing after gigabytes. Sizes only: every
 * piece is still checked by hash when it is read. */
import fs from 'node:fs/promises';
import path from 'node:path';
import { assignStagePieces } from './native-stage-pieces.js';

const GIB = 2 ** 30;
const gib = bytes => (Math.ceil(bytes / GIB * 10) / 10).toFixed(1);

const sizeOnDisk = filename => fs.lstat(filename).then(stat => stat.isFile() ? stat.size : 0, () => 0);

/** The distinct pieces one stage reads, those of the indexed non-weight files (the tokenizer) included, or null where the
 * layout has no exact assignment. */
export function stageCachePieces({ manifest, index, stage, resolvePartitionTensorOwnership }) {
  if (typeof stage?.resolvePlan !== 'function') return null;
  try {
    const { plan } = stage.resolvePlan(manifest);
    const ranges = assignStagePieces({ manifest, index, plan, resolvePartitionTensorOwnership })[stage.index]?.ranges ?? [];
    const shards = new Set(manifest.shards.map(shard => shard.filename));
    const other = index.files.filter(file => !shards.has(file.path)).flatMap(file => file.pieces.map(piece => ({ ...piece, path: file.path })));
    return [...new Map([...ranges, ...other].map(piece => [piece.identity, piece])).values()];
  } catch (error) {
    if (error.code === 'STAGE_ASSIGNMENT_UNSUPPORTED') return null;
    throw error;
  }
}

/** Ports: `cache.usage()` returns `{ usedBytes, maxBytes }`, `cache.holds(piece)` whether a piece is stored; `mapped(name)`
 * whether the owner named another file for a shard; `freeBytes(directory)`. The refusal is a shortage of this computer and
 * carries the code that lets `--stage auto` try another part. */
export async function assertCacheRoom({ root, cacheDirectory, cache, pieces, mapped = () => false, freeBytes }) {
  const sizes = new Map();
  let needed = 0;
  for (const piece of pieces) {
    if (mapped(piece.path)) continue;
    if (!sizes.has(piece.path)) sizes.set(piece.path, await sizeOnDisk(path.join(root, piece.path)));
    if (sizes.get(piece.path) >= piece.offset + piece.size || await cache.holds(piece)) continue;
    needed += piece.size;
  }
  if (needed === 0) return;
  const { usedBytes, maxBytes } = await cache.usage();
  const refuse = message => { throw Object.assign(new Error(message), { code: 'RESOURCE_EXHAUSTED' }); };
  if (usedBytes + needed > maxBytes) {
    refuse(`This part of the model needs ${gib(needed)} GiB more in the piece cache, whose limit is ${gib(maxBytes)} GiB (${gib(usedBytes)} GiB in use). `
      + `Start again with --cache-limit-gib ${Math.ceil((usedBytes + needed) / GIB)} or more.`);
  }
  const available = await freeBytes(cacheDirectory);
  if (available < needed) refuse(`This part of the model needs ${gib(needed)} GiB more in the piece cache; ${gib(available)} GiB is free on its disk.`);
}
