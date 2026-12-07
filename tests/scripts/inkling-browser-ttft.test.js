import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareArms, compareVerificationArms, chooseQuotaMode } from '../../scripts/inkling-browser-ttft.js';

const run = (arm, readyMs, firstVisibleMs, openToVisibleMs) => ({
  arm, readyMs, hardware: { vendor: 'amd' },
  requests: [{ id: 'case', text: 'answer', completion: { generatedTokenCount: 2, promptTokenCount: 7, stopReason: 'stop-token' },
    firstVisibleMs, openToVisibleMs, wallMs: firstVisibleMs + 1 }]
});
const answers = [{ id: 'case', text: 'native-reference' }];

test('distinguishes a request win from a slower first answer starting at provider open', () => {
  const base = run('base', 3, 14, 18), candidate = run('candidate', 18, 7, 27);
  const [pair, reversed] = compareArms([base, candidate, candidate, base], answers);
  assert.deepEqual(pair, reversed);
  assert.equal(pair.requests[0].firstVisibleSavedMs, 7);
  assert.equal(pair.firstOpenToVisibleSavedMs, -9);
  assert.equal(pair.requests[0].matchesNativeText, false);
});

test('comparison rejects altered answers, prompt/completion geometry and GPU', () => {
  const base = run('base', 3, 14, 18);
  const candidate = () => run('candidate', 18, 7, 27);
  for (const mutate of [
    r => { r.requests[0].text += '!'; }, r => { r.requests[0].completion.promptTokenCount++; },
    r => { r.requests[0].completion.stopReason = 'max-tokens'; }, r => { r.hardware.vendor = 'other'; }
  ]) {
    const other = candidate();
    mutate(other);
    assert.throws(() => compareArms([base, other], answers));
  }
});

test('the catalog preserves each pinned manifest shard digest, size and algorithm', async () => {
  const { readFile } = await import('node:fs/promises');
  const catalog = JSON.parse(await readFile(new URL('../../shared/config/chat-models.json', import.meta.url)));
  for (const model of catalog) {
    const metadata = model.source.files.find(file => file.role === 'model-manifest');
    const manifest = JSON.parse(await readFile(new URL('../../shared' + metadata.url, import.meta.url)));
    const shards = new Map(manifest.shards.map(shard => [shard.filename, shard]));
    const declared = model.source.files.filter(file => file.role === 'model-shard');
    for (const row of declared) {
      const shard = shards.get(row.path);
      assert(shard, model.id + '/' + row.path);
      assert.deepEqual([row.hashAlgorithm, row.hash, row.sizeBytes], [shard.hashAlgorithm ?? manifest.hashAlgorithm, shard.hash, shard.size]);
    }
    if (model.id === 'inkling-2-mini-text-bf16-af32') assert.deepEqual(declared.map(row => row.path).sort(), [...shards.keys()].sort());
  }
});

test('preflight checks mixed SHA-256 and BLAKE3 file identities and rejects changed bytes and unknown algorithms', async () => {
  const { mkdtemp, rm, writeFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { verifyWeights } = await import('../../scripts/inkling-browser-ttft.js');
  const directory = await mkdtemp(join(tmpdir(), 'inkling-digest-'));
  const descriptor = (path, role, hashAlgorithm, hash) => ({ path, role, hashAlgorithm, hash, sizeBytes: 3 });
  const model = { source: { files: [
    descriptor('manifest.json', 'model-manifest', 'sha256', 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'),
    descriptor('shard.bin', 'model-shard', 'blake3', '6437b3ac38465133ffb63b75273a8db548c558465d79db03fd359c6cd5bd9d85')
  ] } };
  try {
    await Promise.all(model.source.files.map(file => writeFile(join(directory, file.path), 'abc')));
    assert.equal(await verifyWeights(directory, model), 2);
    await writeFile(join(directory, 'shard.bin'), 'xyz');
    await assert.rejects(verifyWeights(directory, model), /blake3/);
    model.source.files[1].hashAlgorithm = 'unknown';
    await assert.rejects(verifyWeights(directory, model), /Unsupported file digest algorithm/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('launch retries once in a fresh private profile and leaves observation outside retry', async () => {
  const { launchFreshChromium } = await import('../../scripts/inkling-browser-ttft.js');
  const opened = [], removed = [], errors = [];
  let count = 0;
  const options = { allocate: () => 'profile-' + ++count, remove: p => removed.push(p),
    onFailure: i => errors.push(i), launch: p => { opened.push(p); if (opened.length === 1) throw Error('crash'); return 'live'; } };
  assert.deepEqual(await launchFreshChromium(options), { browser: 'live', profile: 'profile-2' });
  assert.deepEqual(opened, ['profile-1', 'profile-2']);
  assert.deepEqual(removed, ['profile-1']);
  assert.deepEqual(errors, [1]);
  await assert.rejects(launchFreshChromium({ ...options, launch: () => { throw Error('again'); } }), /again/);
  assert.deepEqual(removed, ['profile-1', 'profile-3', 'profile-4']);
  assert.deepEqual(errors, [1, 1, 2]);
});


test('verification-only pairs require identical retained metadata, accessible shard bytes, counts and cache semantics', () => {
  const evidence = { manifestHash: 'manifest', tokenizerHash: 'tokenizer', shardCount: 282, shardBytes: 123, tailDigest: 'tails',
    backend: 'opfs', hashesTrusted: true };
  const base = { arm: 'base', evidence, verifyCachedMs: 40 };
  const candidate = { arm: 'candidate', evidence, verifyCachedMs: 30, verification: { method: 'blake3-wasm-workers', shards: 282, bytes: 123 } };
  assert.deepEqual(compareVerificationArms([candidate, base]), [{ verificationSavedMs: 10 }]);
  for (const field of Object.keys(evidence)) {
    assert.throws(() => compareVerificationArms([base, { ...candidate, evidence: { ...evidence, [field]: 'different' } }]));
  }
  assert.throws(() => compareVerificationArms([base, { ...candidate, verification: null }]));
});


test('retained trial may use natural CDP headroom on ample disk and applies matching quota rules to both private profiles', () => {
  const GiB = 2 ** 30;
  const input = { navigator: { quota: 10 * GiB, usage: 0 }, cdp: { quota: 296630877388, usage: 0, overrideActive: false },
    diskAvailable: 129 * GiB, modelBytes: 19 * GiB, overrideGiB: 24 };
  assert.equal(chooseQuotaMode(input), 'cdp-natural');
  assert.equal(chooseQuotaMode({ ...input, previousMode: 'cdp-natural' }), 'cdp-natural');
  const constrained = { ...input, cdp: input.navigator };
  assert.throws(() => chooseQuotaMode({ ...constrained, overrideGiB: null }), /Insufficient browser quota/);
  assert.equal(chooseQuotaMode(constrained), 'override');
  assert.equal(chooseQuotaMode({ ...input, previousMode: 'override' }), 'override');
  assert.throws(() => chooseQuotaMode({ ...constrained, previousMode: 'cdp-natural' }), /Paired origin/);
  assert.throws(() => chooseQuotaMode({ ...input, diskAvailable: 20 * GiB }), /Profile volume/);
  assert.throws(() => chooseQuotaMode({ ...constrained, diskAvailable: 25 * GiB }), /Unsafe/);
});
