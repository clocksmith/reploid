// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { confirmedAdapterTransfer, instrumentService } from '../fixtures/inkling-mesh-swaps.mjs';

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

it.each(['jupiter-private-swaps.json', 'suby-jupiter-private-swaps.json'])('replays both signatures, text and runtime identities from %s', async file => {
  const { readFile } = await import('node:fs/promises');
  const { verifyReceipt } = await import('../../packages/reploid/src/artifacts/receipt.js');
  const { hashJson, sha256Hex } = await import('../../packages/reploid/src/artifacts/signatures.js');
  const record = JSON.parse(await readFile(new URL('../../docs/evidence/grounded-writer/' + file, import.meta.url)));
  const requestHash = await hashJson(record.messages);
  const expected = [[], [record.catalogAdapterIdentity], [record.catalogAdapterIdentity], []];
  expect(record.turns).toHaveLength(4);
  for (const [i, turn] of record.turns.entries()) {
    expect(await verifyReceipt(turn.receipt)).toEqual({ providerValid: true, consumerValid: true, valid: true });
    expect(turn.receipt).toMatchObject({ modelIdentity: record.baseIdentity, adapterIdentities: expected[i],
      inputDigest: requestHash, outputDigest: await sha256Hex(turn.content), outputTokens: turn.usage.outputTokens });
    expect(turn.provider).toMatchObject({ modelIdentity: record.baseIdentity, adapterIdentities: expected[i] });
  }
});
