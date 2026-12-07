// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { confirmedAdapterTransfer, instrumentService, scoreSwapAnswer, swapScenario, verifySwapAnswer } from '../fixtures/inkling-mesh-swaps.mjs';

describe('private mesh probes', () => {
  it('preserves the default and selects the precise qualified bytes and a new synthetic input', async () => {
    const { prepareStudy } = await import('../../scripts/inkling-adapter-study.js');
    expect(swapScenario().adapter.id).toBe('grounded-writer');
    expect(() => swapScenario('other')).toThrow('Unknown');
    const { model, adapter, selection, messages } = swapScenario('inkling-tensor-byte-range-723d55cd6fd306fc');
    expect(model.adapters).toEqual([adapter]);
    expect(selection).toMatchObject({ adapterId: adapter.id, expected: 'bytes=1200-1220',
      adapterIdentity: 'sha256:4cedc8d5ff09e994dda2e765ff0567bef063a7f575b0b87451b73431a7db2b86',
      artifactHash: 'sha256:723d55cd6fd306fc7cc7d8e1f90ceab34a809e64bdb4ab2aa82d61e7d82b22ec' });
    const study = prepareStudy('tensor-byte-range');
    for (const rows of Object.values(study.splits)) {
      for (const row of rows) expect(row.messages).not.toEqual(messages);
    }
  });

  it('requires the complete JSON string and records truncated or wrong answers as misses', () => {
    const { selection } = swapScenario('inkling-tensor-byte-range-723d55cd6fd306fc');
    expect(scoreSwapAnswer(selection, '"bytes=1200-1220"', 'eos-token').correct).toBe(true);
    for (const answer of ['bytes=1200-1220', '{"range":"bytes=1200-1220"}', '"bytes=1200-1221"', '"bytes=1200-1220" extra']) {
      expect(scoreSwapAnswer(selection, answer, 'stop-token')).toMatchObject({ complete: true, correct: false });
    }
    expect(scoreSwapAnswer(selection, '"bytes=1200-1220"', 'max-tokens')).toEqual({ complete: false, matchesExpected: true, correct: false });
  });
});

describe('private swap timing', () => {
  it('times the runtime operations that actually ran and preserves session method receivers', async () => {
    const operations = [], session = { activeLoRA: false,
      async loadLoRA() { this.activeLoRA = true; return 'loaded'; }, async unloadLoRA() { this.activeLoRA = false; },
      generate() { return this.activeLoRA; } };
    const open = vi.fn(async () => session);
    const measured = await instrumentService(operations, { open }).open({ scope: 'test' });
    expect(await measured.loadLoRA()).toBe('loaded');
    expect(measured.generate()).toBe(true);
    expect(measured.generate()).toBe(true);
    await measured.unloadLoRA();
    expect(measured.generate()).toBe(false);
    expect(operations.map(row => row.operation)).toEqual(['openBase', 'loadLoRA', 'unloadLoRA']);
    expect(operations.slice(1).map(row => row.activeAfter)).toEqual([true, false]);
    expect(operations.every(row => row.durationMs >= 0)).toBe(true);
  });
});

it('requires the supplier to verify exactly the adapter receipt witnessed at the other end before issuing a new report', async () => {
  const { createRoom, sha256Hex } = await import('../fixtures/weight-supply-room.js');
  const { hashDopplerEvidence } = await import('../../shared/pool/executable-pack.js');
  const bytes = new Uint8Array([6, 1, 4]), hash = await sha256Hex(bytes);
  const file = { role: 'adapter', path: 'adapter.bin', sizeBytes: bytes.length, hash, hashAlgorithm: 'sha256' };
  const room = createRoom(), served = new Map();
  const supplier = await room.join('peer-a', { pieces: new Map([[hash, bytes]]), observeServed: event => served.set(event.transferId, event) });
  const provider = await room.join('peer-b');
  try {
    const descriptor = { ...file, hash: hash.slice(7) };
    supplier.exchange.offer([descriptor]);
    await vi.waitFor(() => expect(provider.exchange.has(descriptor)).toBe(true));
    const signal = AbortSignal.timeout(1000);
    await provider.exchange.acquire(descriptor, { signal });
    const [receipt] = provider.receipts;
    const opts = { getServed: id => served.get(id), transferId: receipt.transferId, fullReceiptDigest: await hashDopplerEvidence(receipt),
      file, providerId: provider.computerId, providerKey: provider.identity.publicJwk, signal };
    const observed = await confirmedAdapterTransfer(opts);
    expect(observed).toMatchObject({ deliveredBytes: 3, receipt: { receivedBytes: 3, fullReceiptDigest: opts.fullReceiptDigest } });
    await expect(confirmedAdapterTransfer({ ...opts, fullReceiptDigest: 'different' })).rejects.toThrow();
    await expect(confirmedAdapterTransfer({ ...opts, file: { ...file, sizeBytes: 4 } })).rejects.toThrow('exact byte count');
    await expect(confirmedAdapterTransfer({ ...opts, providerKey: supplier.identity.publicJwk })).rejects.toThrow();
    await expect(confirmedAdapterTransfer({ ...opts, transferId: 'missing', signal: AbortSignal.timeout(15) })).rejects.toThrow(/aborted/i);
  } finally { await provider.leave(); await supplier.leave(); }
});

describe('private two-host orchestration', () => {
  it('accepts private signaling and refuses public, mixed, loopback and credential-bearing endpoints', async () => {
    const { privateSignaling } = await import('../fixtures/inkling-mesh-hosts.mjs');
    await expect(privateSignaling('ws://100.100.0.4:8123/swarm')).resolves.toBe('ws://100.100.0.4:8123/swarm');
    await expect(privateSignaling('wss://[fd00::22]/swarm')).resolves.toBe('wss://[fd00::22]/swarm');
    for (const host of ['127.0.0.1', '1.1.1.1', '100.128.0.1', 'user:secret@10.0.0.8']) {
      await expect(privateSignaling('ws://' + host + '/swarm')).rejects.toThrow();
    }
    await expect(privateSignaling('ws://test.local/swarm', async () => [{ address: '10.1.2.3' }, { address: '8.8.8.8' }])).rejects.toThrow();
  });

  it('pins the SSH host key, quotes the remote command, and keeps room credentials outside argv', async () => {
    const { sshArguments } = await import('../fixtures/inkling-mesh-hosts.mjs');
    const args = sshArguments({ providerHost: 'ops@jupiter', providerRoot: "/opt/author's tree", providerNode: '/opt/node v22/node', roomToken: 'secret-example' });
    expect(args).toContain('StrictHostKeyChecking=yes');
    expect(args).toContain('BatchMode=yes');
    expect(args.at(-1)).toContain("cd '/opt/author'\\''s tree' && exec '/opt/node v22/node'");
    expect(args.join(' ')).not.toContain('secret-example');
    expect(() => sshArguments({ providerHost: '-F', providerRoot: '/repo' })).toThrow();
    expect(() => sshArguments({ providerHost: 'test', providerRoot: './repo' })).toThrow();
  });

  it('starts and shuts down the remote stdio role with no sockets or model, and rejects a mismatched revision', async () => {
    const { spawn } = await import('node:child_process');
    const { once } = await import('node:events');
    const { createInterface } = await import('node:readline');
    const { hostRecord } = await import('../fixtures/inkling-mesh-hosts.mjs');
    const moduleUrl = new URL('../fixtures/inkling-mesh-hosts.mjs', import.meta.url).href;
    const command = `import { remoteMain, writeFailure } from ${JSON.stringify(moduleUrl)};
      try { await remoteMain(async (_, { send, signal }) => {
        send({ op: 'connected' }); await new Promise(resolve => signal.addEventListener('abort', resolve, {once: true}));
      }, async () => {}); } catch (error) { writeFailure(error); }`;
    const machine = await hostRecord();
    for (const valid of [true, false]) {
      const child = spawn(process.execPath, ['--input-type=module', '-e', command], { stdio: ['pipe', 'pipe', 'pipe'] });
      const exited = once(child, 'exit');
      const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
      const first = once(lines, 'line');
      try {
        child.stdin.write(JSON.stringify({ op: 'start', config: { network: { signalingUrl: 'ws://10.1.2.3/swarm' },
          requesterHost: { ...machine, host: 'fixture-' + machine.host, revision: valid ? machine.revision : 'wrong' } } }) + '\n');
        const [row] = await first;
        expect(row).toContain(valid ? '"op":"connected"' : 'different revisions');
        child.stdin.end('{"op":"stop"}\n');
        expect((await exited)[0]).toBe(valid ? 0 : 1);
      } finally { child.kill(); lines.close(); }
    }
  });
});

it.each([
  ['grounded-writer/jupiter-private-swaps.json', true],
  ['grounded-writer/suby-jupiter-private-swaps.json', true],
  ['inkling-adapter-studies/tensor-byte-range/suby-jupiter-swaps.json', false]
])('replays both signatures, text and runtime identities from %s', async (file, expectedCorrect) => {
  const { readFile } = await import('node:fs/promises');
  const { verifyReceipt } = await import('../../packages/reploid/src/artifacts/receipt.js');
  const { hashJson, sha256Hex } = await import('../../packages/reploid/src/artifacts/signatures.js');
  const record = JSON.parse(await readFile(new URL('../../docs/evidence/' + file, import.meta.url)));
  const requestHash = await hashJson(record.messages);
  const expected = [[], [record.catalogAdapterIdentity], [record.catalogAdapterIdentity], []];
  expect(record.turns).toHaveLength(4);
  for (const [i, turn] of record.turns.entries()) {
    expect(await verifyReceipt(turn.receipt)).toEqual({ providerValid: true, consumerValid: true, valid: true });
    expect(turn.receipt).toMatchObject({ modelIdentity: record.baseIdentity, adapterIdentities: expected[i],
      inputDigest: requestHash, outputDigest: await sha256Hex(turn.content), outputTokens: turn.usage.outputTokens });
    const signedAnswer = { content: turn.content, usage: turn.usage, execution: { receipt: turn.receipt, completion: turn.completion } };
    expect(await verifySwapAnswer(signedAnswer, swapScenario(record.catalogAdapterId).selection, expected[i], record.providerId ?? turn.providerId, record.requesterId ?? record.turns[0].receipt.consumer))
      .toMatchObject({ correct: expectedCorrect, complete: true });
    expect(turn.provider).toMatchObject({ modelIdentity: record.baseIdentity, adapterIdentities: expected[i] });
  }
});
