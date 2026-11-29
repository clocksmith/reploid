import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import catalog from '../../shared/config/chat-models.json' with { type: 'json' };

/** Local files only. Pin the manifest first, then verify each artifact served to the physical workstation. */
export async function verifyLocalMeshWeights(directory) {
  const bytes = await readFile(path.join(directory, 'manifest.json'));
  const modelIdentity = 'sha256:' + createHash('sha256').update(bytes).digest('hex');
  const manifest = JSON.parse(bytes);
  const model = catalog.find(row => row.id === manifest.modelId && row.identity === modelIdentity);
  assert(model, 'Local manifest must match a pinned catalog model');
  const tokenizer = model.source.files.find(row => row.role === 'tokenizer');
  const inputs = [{ filename: tokenizer.path, size: tokenizer.sizeBytes, hash: tokenizer.hash }, ...manifest.shards];
  let verifiedBytes = bytes.length;
  for (const { filename, hash, size } of inputs) {
    assert(/^[\w-]+\.(bin|json)$/.test(filename), 'Unexpected catalog artifact name');
    const digest = createHash('sha256');
    let count = 0;
    for await (const chunk of createReadStream(path.join(directory, filename))) { digest.update(chunk); count += chunk.length; }
    assert.equal(count, size, 'Local file size differs: ' + filename);
    assert.equal(digest.digest('hex'), hash, 'Local file digest differs: ' + filename);
    verifiedBytes += count;
  }
  return { modelId: model.id, modelIdentity, verifiedBytes, shards: manifest.shards.length,
    files: ['manifest.json', ...inputs.map(row => row.filename)] };
}
