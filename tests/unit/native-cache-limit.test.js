// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { main } from '../../server/native-participant-cli.js';
import { participantHelp, participantOptions } from '../../server/native-participant-options.js';
import { assertCacheRoom, stageCachePieces } from '../../server/native-cache-room.js';

const GIB = 2 ** 30;
const piece = (path, offset, size) => ({ path, offset, size, identity: 'sha256:' + path + offset });
const check = (options = {}) => assertCacheRoom({ root: '/nonexistent-model', cacheDirectory: '/nonexistent-cache', freeBytes: async () => 100 * GIB,
  pieces: [piece('a.bin', 0, 6 * GIB), piece('b.bin', 0, 4 * GIB)], cache: { usage: async () => ({ usedBytes: GIB, maxBytes: 3 * GIB }), holds: async () => false }, ...options });

it('takes the limit of the piece cache as a positive whole number of GiB', async () => {
  expect(participantOptions['cache-limit-gib']).toEqual({ type: 'string' });
  expect(participantHelp).toContain('[--cache-limit-gib <GiB>]');
  for (const value of ['0', '1.5', '-1', '3GB', '']) {
    await expect(main({ argv: ['--contribute', '--gpu-module', 'webgpu', '--model', 'm', `--cache-limit-gib=${value}`] })).rejects.toThrow('--cache-limit-gib requires');
  }
  await expect(main({ argv: ['--contribute', '--gpu-module', 'webgpu', '--model', 'm', '--runtime-source-config', '/x.json', '--cache-limit-gib', '4'] })).rejects.toThrow('--cache-limit-gib requires');
  // An accepted value goes on to the next requirement.
  await expect(main({ argv: ['--contribute', '--gpu-module', 'webgpu', '--model', 'm', '--cache-limit-gib', '4'] })).rejects.toThrow('--model-directory is required');
});

it('names the limit that would be enough, or the disk when that is what is short', async () => {
  await expect(check()).rejects.toMatchObject({ code: 'RESOURCE_EXHAUSTED', message: 'This part of the model needs 10.0 GiB more in the piece cache, whose limit is 3.0 GiB (1.0 GiB in use). Start again with --cache-limit-gib 11 or more.' });
  const cache = { usage: async () => ({ usedBytes: GIB, maxBytes: 11 * GIB }), holds: async () => false };
  await check({ cache });
  await expect(check({ cache, freeBytes: async () => 9 * GIB })).rejects.toThrow('10.0 GiB more in the piece cache; 9.0 GiB is free on its disk.');
});

it('counts neither cached pieces nor files the owner named elsewhere', async () => {
  const usage = vi.fn(async () => ({ usedBytes: 0, maxBytes: 1 }));
  await check({ cache: { usage, holds: async row => row.path === 'a.bin' }, mapped: name => name === 'b.bin' });
  expect(usage).not.toHaveBeenCalled();
});

it('checks nothing where the stage has no exact pieces', () => {
  const manifest = { inference: { output: { tieWordEmbeddings: true } }, tensors: {}, shards: [] }, index = { files: [] };
  expect(stageCachePieces({ manifest, index, stage: null })).toBeNull();
  expect(stageCachePieces({ manifest, index, stage: { index: 0, resolvePlan: () => ({ plan: { partitions: [] } }) } })).toBeNull();
  expect(() => stageCachePieces({ manifest, index, stage: { index: 0, resolvePlan() { throw new Error('wrong plan'); } } })).toThrow('wrong plan');
});
