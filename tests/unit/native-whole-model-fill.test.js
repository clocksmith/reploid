// @vitest-environment node
import { afterEach, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fillWholeModelDirectory, wholeModelDirectoryComplete } from '../../server/native-whole-model-fill.js';

const roots = [];
afterEach(() => Promise.all(roots.splice(0).map(root => fs.rm(root, { recursive: true, force: true }))));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
async function folder() { const root = await fs.mkdtemp(path.join(os.tmpdir(), 'reploid-whole-fill-')); roots.push(root); return root; }

function fixture({ hashAlgorithm = 'sha256', shardHash } = {}) {
  const pieces = [Buffer.from([1, 2, 3, 4]), Buffer.from([5, 6, 7, 8]), Buffer.from([9, 10])];
  const shard = Buffer.concat(pieces.slice(0, 2)), tokenizer = pieces[2];
  const manifest = { modelId: 'fixture', hashAlgorithm, tokenizer: { file: 'tokenizer.json' },
    shards: [{ index: 0, filename: 'shard_00000.bin', size: 8, hash: shardHash ?? hash(shard), offset: 0 }] };
  const manifestBytes = Buffer.from(JSON.stringify(manifest));
  const piece = (bytes, offset) => ({ offset, size: bytes.length, identity: 'sha256:' + hash(bytes) });
  const index = { schema: 'doppler.verified-pieces/v1', manifestIdentity: 'sha256:' + hash(manifestBytes), maxPieceBytes: 4, files: [
    { path: 'shard_00000.bin', size: 8, pieces: [piece(pieces[0], 0), piece(pieces[1], 4)] },
    { path: 'tokenizer.json', size: 2, pieces: [piece(tokenizer, 0)] }] };
  const indexBytes = Buffer.from(JSON.stringify(index));
  const model = { id: 'fixture', identity: 'sha256:' + hash(manifestBytes), source: { files: [
    { path: 'manifest.json', role: 'model-manifest', sizeBytes: manifestBytes.length, hashAlgorithm: 'sha256', hash: hash(manifestBytes) },
    { path: 'tokenizer.json', role: 'tokenizer', sizeBytes: 2, hashAlgorithm: 'sha256', hash: hash(tokenizer) },
    { path: 'pieces.json', role: 'model-piece-index', sizeBytes: indexBytes.length, hashAlgorithm: 'sha256', hash: hash(indexBytes) }] } };
  const byIdentity = new Map(pieces.map(bytes => ['sha256:' + hash(bytes), bytes]));
  const requested = [], events = [];
  const options = root => ({ root, model, manifest, index, freeBytes: async () => 1 << 20, onProgress: event => events.push(event),
    readMetadata: async file => { if (file.path === 'manifest.json') return new Uint8Array(manifestBytes); throw new Error('unexpected ' + file.path); },
    acquire: async piece => { requested.push(piece.identity); return new Uint8Array(byIdentity.get(piece.identity)); } });
  return { model, manifest, manifestBytes, shard, tokenizer, pieces, index, requested, events, options };
}

it('assembles every file from verified pieces, writes the manifest last and is then complete', async () => {
  const f = fixture(), root = await folder(), released = [];
  expect(await wholeModelDirectoryComplete(root, f.model)).toBe(false);
  const result = await fillWholeModelDirectory({ ...f.options(root), release: async file => released.push(file.path) });
  expect(await fs.readFile(path.join(root, 'shard_00000.bin'))).toEqual(f.shard);
  expect(await fs.readFile(path.join(root, 'tokenizer.json'))).toEqual(f.tokenizer);
  expect(await fs.readFile(path.join(root, 'manifest.json'))).toEqual(f.manifestBytes);
  expect((await fs.readdir(root)).sort()).toEqual(['manifest.json', 'shard_00000.bin', 'tokenizer.json']);
  expect(result).toMatchObject({ files: 3, pieces: 3, fetchedPieces: 3, reusedPieces: 0, completedFiles: 3 });
  expect(released).toEqual(['shard_00000.bin', 'tokenizer.json']);
  expect(f.events.map(event => event.phase)).toEqual(['start', 'piece', 'piece', 'file', 'piece', 'file', 'file', 'complete']);
  expect(f.events.filter(event => event.phase === 'file').map(event => event.path).at(-1)).toBe('manifest.json');
  expect(await wholeModelDirectoryComplete(root, f.model)).toBe(true);
});

it('rejects a corrupted piece and leaves no file under its final name', async () => {
  const f = fixture(), root = await folder();
  const options = f.options(root), honest = options.acquire;
  options.acquire = async piece => { const bytes = await honest(piece); if (piece.offset === 4) bytes[0] ^= 0xff; return bytes; };
  await expect(fillWholeModelDirectory(options)).rejects.toMatchObject({ code: 'WHOLE_MODEL_PIECE_REJECTED' });
  const names = await fs.readdir(root);
  expect(names).not.toContain('shard_00000.bin'); expect(names).not.toContain('manifest.json');
  expect(await wholeModelDirectoryComplete(root, f.model)).toBe(false);
});

it('resumes: verified pieces already written are reused, and a damaged final file is repaired', async () => {
  const f = fixture(), root = await folder();
  const first = f.options(root), honest = first.acquire;
  first.acquire = async piece => { if (piece.offset === 4) throw new Error('supplier went away'); return honest(piece); };
  await expect(fillWholeModelDirectory(first)).rejects.toThrow('supplier went away');
  expect(await fs.readdir(root)).toEqual(['shard_00000.bin.partial']);
  f.requested.length = 0;
  const resumed = await fillWholeModelDirectory(f.options(root));
  expect(f.requested).toEqual([f.index.files[0].pieces[1].identity, f.index.files[1].pieces[0].identity]);
  expect(resumed).toMatchObject({ reusedPieces: 1, fetchedPieces: 2 });
  expect(await fs.readFile(path.join(root, 'shard_00000.bin'))).toEqual(f.shard);
  // A same-size file whose bytes differ is not trusted: only its bad piece is fetched again.
  await fs.rm(path.join(root, 'manifest.json'));
  const damaged = Buffer.from(f.shard); damaged[5] ^= 1; await fs.writeFile(path.join(root, 'shard_00000.bin'), damaged);
  f.requested.length = 0;
  const repaired = await fillWholeModelDirectory(f.options(root));
  expect(f.requested).toEqual([f.index.files[0].pieces[1].identity]);
  expect(repaired).toMatchObject({ reusedPieces: 1, fetchedPieces: 1 });
  expect(await fs.readFile(path.join(root, 'shard_00000.bin'))).toEqual(f.shard);
});

it('adopts the directory of the identity a reissued model replaced, after hashing every file', async () => {
  const f = fixture(), root = await folder();
  // The same weights under the earlier manifest: only the name inside the manifest differs.
  const earlier = Buffer.from(JSON.stringify({ ...f.manifest, modelId: 'fixture-earlier-name' }));
  await fs.writeFile(path.join(root, 'shard_00000.bin'), f.shard);
  await fs.writeFile(path.join(root, 'tokenizer.json'), f.tokenizer);
  await fs.writeFile(path.join(root, 'manifest.json'), earlier);
  // Without the catalog saying so, that directory is another model.
  await expect(fillWholeModelDirectory(f.options(root))).rejects.toMatchObject({ code: 'WHOLE_MODEL_DIRECTORY_CONFLICT' });
  const reissued = { ...f.model, supersedes: [{ id: 'fixture-earlier-name', identity: 'sha256:' + hash(earlier) }] };
  expect(await wholeModelDirectoryComplete(root, reissued)).toBe(false);
  const result = await fillWholeModelDirectory({ ...f.options(root), model: reissued });
  expect(f.requested).toEqual([]);
  expect(result).toMatchObject({ fetchedPieces: 0 });
  expect(await fs.readFile(path.join(root, 'manifest.json'))).toEqual(f.manifestBytes);
  expect(await wholeModelDirectoryComplete(root, reissued)).toBe(true);
  // Adoption trusts nothing: a shard that differs is fetched again, piece by piece.
  const other = await folder(), damaged = Buffer.from(f.shard); damaged[5] ^= 1;
  await fs.writeFile(path.join(other, 'shard_00000.bin'), damaged);
  await fs.writeFile(path.join(other, 'manifest.json'), earlier);
  await fillWholeModelDirectory({ ...f.options(other), model: reissued });
  expect(f.requested).toEqual([f.index.files[0].pieces[1].identity, f.index.files[1].pieces[0].identity]);
  expect(await fs.readFile(path.join(other, 'shard_00000.bin'))).toEqual(f.shard);
});

it('replaces the earlier name\'s piece index with the manifest when it adopts a renamed directory, keeping both', async () => {
  const f = fixture(), root = await folder();
  const earlier = Buffer.from(JSON.stringify({ ...f.manifest, modelId: 'fixture-earlier-name' }));
  const earlierIndex = Buffer.from(JSON.stringify({ ...f.index, manifestIdentity: 'sha256:' + hash(earlier) }));
  const indexBytes = Buffer.from(JSON.stringify(f.index));
  await fs.writeFile(path.join(root, 'shard_00000.bin'), f.shard);
  await fs.writeFile(path.join(root, 'tokenizer.json'), f.tokenizer);
  await fs.writeFile(path.join(root, 'manifest.json'), earlier);
  await fs.writeFile(path.join(root, 'pieces.json'), earlierIndex);
  const reissued = { ...f.model, supersedes: [{ id: 'fixture-earlier-name', identity: 'sha256:' + hash(earlier) }] };
  const options = f.options(root), read = [];
  options.readMetadata = async file => {
    read.push(file.path);
    if (file.path === 'pieces.json') return new Uint8Array(indexBytes);
    return new Uint8Array(f.manifestBytes);
  };
  const result = await fillWholeModelDirectory({ ...options, model: reissued });
  expect(result).toMatchObject({ fetchedPieces: 0 });
  // The index is replaced in the same fill, before the manifest, from the verified source.
  expect(read).toEqual(['pieces.json', 'manifest.json']);
  expect(await fs.readFile(path.join(root, 'pieces.json'))).toEqual(indexBytes);
  expect(await fs.readFile(path.join(root, 'manifest.json'))).toEqual(f.manifestBytes);
  expect(await fs.readFile(path.join(root, `pieces.json.superseded-${hash(earlierIndex).slice(0, 12)}`))).toEqual(earlierIndex);
  expect(await fs.readFile(path.join(root, `manifest.json.superseded-${hash(earlier).slice(0, 12)}`))).toEqual(earlier);
  // Bytes that differ from the catalog's pin never replace the kept index.
  const other = await folder();
  for (const [name, bytes] of [['shard_00000.bin', f.shard], ['tokenizer.json', f.tokenizer], ['manifest.json', earlier], ['pieces.json', earlierIndex]]) {
    await fs.writeFile(path.join(other, name), bytes);
  }
  const forged = { ...f.options(other), model: reissued, readMetadata: async file => new Uint8Array(file.path === 'pieces.json' ? earlierIndex : f.manifestBytes) };
  await expect(fillWholeModelDirectory(forged)).rejects.toMatchObject({ code: 'WHOLE_MODEL_FILE_REJECTED' });
  expect(await fs.readFile(path.join(other, 'pieces.json'))).toEqual(earlierIndex);
  expect(await fs.readFile(path.join(other, 'manifest.json'))).toEqual(earlier);
});

it('never overwrites another model and stops when the directory lacks room', async () => {
  const f = fixture(), root = await folder();
  await fs.writeFile(path.join(root, 'manifest.json'), '{"modelId":"other"}');
  await expect(fillWholeModelDirectory(f.options(root))).rejects.toMatchObject({ code: 'WHOLE_MODEL_DIRECTORY_CONFLICT' });
  const empty = await folder();
  await expect(fillWholeModelDirectory({ ...f.options(empty), freeBytes: async () => 4 })).rejects.toMatchObject({ code: 'WHOLE_MODEL_STORAGE' });
  expect(f.requested).toEqual([]);
});

it('joins a cancelled sibling before returning and resumes a partial file written out of order', async () => {
  const f = fixture(), root = await folder(), opts = f.options(root);
  const laterPieceWritten = Promise.withResolvers();
  const siblingCleanup = Promise.withResolvers();
  const controller = new AbortController();
  let cancelled = false;
  const run = fillWholeModelDirectory({ ...opts, concurrency: 2, signal: controller.signal,
    async acquire(piece, { signal }) {
      if (piece.path === 'shard_00000.bin' && piece.offset === 0) {
        await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
        await siblingCleanup.promise; cancelled = true; signal.throwIfAborted();
      }
      return opts.acquire(piece);
    }, onProgress(event) { if (event.phase === 'piece') laterPieceWritten.resolve(); }
  });
  await laterPieceWritten.promise; controller.abort(new Error('user cancelled'));
  let settled = false; const outcome = run.catch(error => { settled = true; return error; });
  await new Promise(resolve => setImmediate(resolve));
  expect(settled).toBe(false); siblingCleanup.resolve();
  expect((await outcome).message).toBe('user cancelled'); expect(cancelled).toBe(true);
  expect(await fs.readdir(root)).toEqual(['shard_00000.bin.partial']);
  f.requested.length = 0;
  const resumed = await fillWholeModelDirectory({ ...f.options(root), concurrency: 2 });
  expect(resumed.reusedPieces).toBe(1);
  expect(f.requested).not.toContain(f.index.files[0].pieces[1].identity);
  expect(await fs.readFile(path.join(root, 'shard_00000.bin'))).toEqual(f.shard);
});

it('rejects a corrupt out-of-order piece and cancels a sibling still waiting for bytes', async () => {
  const f = fixture(), root = await folder(), opts = f.options(root);
  const pending = Promise.withResolvers();
  let siblingStopped = false;
  const run = fillWholeModelDirectory({ ...opts, concurrency: 2, async acquire(piece, { signal }) {
    if (piece.offset === 0) {
      pending.resolve();
      await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
      siblingStopped = true; signal.throwIfAborted();
    }
    await pending.promise;
    const bytes = await opts.acquire(piece); bytes[0] ^= 1; return bytes;
  } });
  await expect(run).rejects.toMatchObject({ code: 'WHOLE_MODEL_PIECE_REJECTED' });
  expect(siblingStopped).toBe(true);
  expect(await fs.readdir(root)).toEqual(['shard_00000.bin.partial']);
});

it('reconstructs a BLAKE3 shard from independently SHA-256-pinned pieces and refuses a conflicting catalog descriptor', async () => {
  const shardHash = 'e576e94c11c598aad6ac7815010f1c1525c21dec54cf177a8be6a6142c7a39a4';
  const f = fixture({ hashAlgorithm: 'blake3', shardHash });
  const descriptor = { role: 'model-shard', path: 'shard_00000.bin', sizeBytes: f.shard.length, hash: shardHash, hashAlgorithm: 'sha256' };
  f.model.source.files.push(descriptor);
  const root = await folder();
  await expect(fillWholeModelDirectory(f.options(root))).rejects.toThrow('Catalog and manifest disagree');
  expect(f.requested).toHaveLength(0);
  descriptor.hashAlgorithm = 'blake3';
  await fillWholeModelDirectory(f.options(root));
  expect(await fs.readFile(path.join(root, descriptor.path))).toEqual(f.shard);
  expect(await wholeModelDirectoryComplete(root, f.model)).toBe(true);
  f.requested.length = 0;
  await fillWholeModelDirectory(f.options(root));
  expect(f.requested).toHaveLength(0);
});

it('refuses an assembled shard when its SHA-256 digest is mislabelled as BLAKE3 even if every piece passed', async () => {
  const f = fixture({ hashAlgorithm: 'blake3' }), root = await folder();
  await expect(fillWholeModelDirectory(f.options(root))).rejects.toMatchObject({ code: 'WHOLE_MODEL_FILE_REJECTED' });
  await expect(fs.stat(path.join(root, 'manifest.json'))).rejects.toMatchObject({ code: 'ENOENT' });
});
