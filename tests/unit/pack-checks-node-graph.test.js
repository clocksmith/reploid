// @vitest-environment node
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '../..');
// The requester side of signed Pack jobs, as a Node server composes it.
const ENTRIES = ['peer-pack-job', 'pack-operation-checks', 'operation-acceptance', 'peer-planning', 'peer-assignment',
  'peer-execution-offers', 'adapter-execution'].map(name => `shared/pool/${name}.js`);
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(['"])([^'"\n]+)\1/g;

/** Every module the entries reach through relative imports, and every bare package they name. */
function graph(entries) {
  const seen = new Set(), packages = new Set(), queue = [...entries];
  while (queue.length) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    for (const [, , spec] of fs.readFileSync(path.join(ROOT, file), 'utf8').matchAll(SPECIFIER)) {
      if (!spec.startsWith('.')) { packages.add(spec); continue; }
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), spec));
      if (/\.m?js$/.test(target)) queue.push(target);
    }
  }
  return { files: [...seen].sort(), packages: [...packages].sort() };
}

describe('the Pack job checks a Node server uses', () => {
  it('reach no Poolday code, no browser engine runtime and no vendored engine', () => {
    const { files, packages } = graph(ENTRIES);
    expect(files.filter(file => file.startsWith('apps/'))).toEqual([]);
    expect(files.filter(file => file.startsWith('shared/vendor/') || file === 'shared/infrastructure/doppler-runtime-service.js'
      || /^shared\/engine\//.test(file))).toEqual([]);
    expect(packages.filter(name => !name.startsWith('node:'))).toEqual([]);
    expect(files).toEqual(expect.arrayContaining(ENTRIES));
  });

  it('load under Node and compose the library requester with an engine service the server supplies', async () => {
    const jobs = await import('../../shared/pool/peer-pack-job.js');
    const checks = await import('../../shared/pool/pack-operation-checks.js');
    const acceptance = await import('../../shared/pool/operation-acceptance.js');
    const policy = await import('../../shared/pool/peer-pack-job-policy.js');
    const { PEER_MESSAGE_TYPES } = await import('../../shared/pool/peer-protocol.js');
    const { createPackOperationRegistry } = await import('../../shared/pool/pack-operation-adapters.js');
    const { hashDopplerEvidence } = await import('../../shared/pool/executable-pack.js');
    const { createPackRequesterFactory } = await import('../../packages/reploid/src/mesh/jobs/index.js');
    const engineService = { createStreamAccumulator: () => ({ accept() {}, finish() {} }) };
    const { createPackPeerRequester } = createPackRequesterFactory({ ...acceptance, ...policy, PEER_MESSAGE_TYPES,
      createPackOperationRegistry, snapshot: checks.snapshotPackOperationData, assertPackOperationEvent: checks.assertPackOperationEvent,
      createPackOperationStream: checks.createPackOperationStream, hashEvidence: hashDopplerEvidence, engineService, ...jobs });
    expect(typeof createPackPeerRequester).toBe('function');
    for (const name of ['createPackPeerJob', 'verifyPackPeerJob', 'signPackPeerMessage', 'verifyPackPeerMessage']) {
      expect(typeof jobs[name]).toBe('function');
    }
  });

  it('refuse to rebuild an incremental stream without an engine service', async () => {
    const { createPackOperationStream } = await import('../../shared/pool/pack-operation-checks.js');
    // The incremental request format the configuration names, on the executable format that opens it.
    const configuration = (await import('../../shared/config/doppler-execution-contracts.json', { with: { type: 'json' } })).default;
    const [requestSchema, format] = Object.entries(configuration.incrementalFormats)[0];
    const bindingSchema = Object.entries(configuration.formats).find(([, row]) => configuration.apis[row.api].openMethod === format.openMethod)[0];
    await expect(createPackOperationStream({ schema: bindingSchema }, { schema: requestSchema }, '1', undefined))
      .rejects.toThrow('engine service is required');
    const accumulator = { accept() {}, finish() {} };
    await expect(createPackOperationStream({ schema: bindingSchema }, { schema: requestSchema }, '1',
      { createStreamAccumulator: () => accumulator })).resolves.toBe(accumulator);
  });
});
