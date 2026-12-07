// @vitest-environment node
import { expect, it, onTestFinished } from 'vitest';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { tradeKey } from '../../scripts/settlement/trade.js';
import { checkPublication } from '../../scripts/settlement/verify-records.js';

const node = promisify(execFile);
const names = ['mars', 'jupiter', 'suby', 'miles'];
const read = async file => JSON.parse(await fs.readFile(file, 'utf8'));
async function generateTestAccounts() {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'owned-ring-test-'));
  onTestFinished(() => fs.rm(scratch, { recursive: true, force: true }));
  for (const name of names) {
    const { entry } = await tradeKey({ state: path.join(scratch, name), name });
    await fs.writeFile(path.join(scratch, name + '.json'), JSON.stringify(entry));
  }
  return scratch;
}

it.each([true, false])('creates an isolated, bounded four-account ring with scripted=%s', async scripted => {
  const scratch = await generateTestAccounts();
  const control = path.join(scratch, 'control'), file = path.join(scratch, 'model.json');
  const model = (await read(new URL('../../shared/config/chat-models.json', import.meta.url)))[0];
  await fs.writeFile(file, JSON.stringify(model));
  const args = ['scripts/settlement/owned-fleet.js', 'setup', '--state', control, '--keys', scratch, '--ledger-port', '49383',
    '--signal-port', '49384', ...(scripted ? ['--scripted'] : ['--model', file, '--max-tokens', '8'])];
  await node(process.execPath, args);
  const config = await read(path.join(control, 'service.json'));
  const run = await read(path.join(control, 'run.json'));
  const enrolled = await read(config.enrollmentFile), units = scripted ? 3 : 8;
  expect(config.listenHost).toBe('127.0.0.1');
  expect(config.creditPolicy).toMatchObject({ maxDebt: units, maxTotalDebt: units, maxOutputTokens: units, allowSameOwner: false });
  expect(enrolled.map(row => row.debtLimit)).toEqual([units, 0, 0, 0]);
  expect(enrolled.map(row => row.ownerId)).toEqual(names.map(name => 'test-' + name));
  expect(new Set(Object.values(run.members)).size).toBe(4);
  expect(run).toMatchObject({ scripted, units, model: { id: scripted ? 'owned-fleet-scripted' : model.id } });
  if (!scripted) expect(run.model.identity).toBe(model.identity);
  const published = await read(path.join(control, 'publication.json'));
  expect(checkPublication(published).body.coordinatorId).toBe(published.coordinatorId);
  await expect(node(process.execPath, args)).rejects.toThrow('new empty coordinator directory');
});

it('replays the retained four-host ring offline from eight public exports', async () => {
  const evidence = fileURLToPath(new URL('../../docs/evidence/owned-fleet-ring/', import.meta.url));
  const fingerprint = '111c-919b-476a-c4f1-1700-eff6-5633-28d6';
  // The production verifier uses fetch for a live coordinator key. Deny that fallback and any TCP client or listener.
  const offline = `import net from 'node:net';
    function deny() { process.exitCode = 1; throw new Error('Network access during offline verification'); }
    globalThis.fetch = net.Socket.prototype.connect = net.Server.prototype.listen = deny;`;
  const { stdout } = await node(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(offline),
    'scripts/settlement/owned-fleet.js', 'verify', '--state', evidence, '--receipts', evidence,
    '--coordinator-key', path.join(evidence, 'coordinator-public.json'), '--fingerprint', fingerprint]);
  const result = JSON.parse(stdout);
  const reference = await read(path.join(evidence, 'suby-verification.json'));
  expect(result).toMatchObject({ ok: true, administration: 'one-owner', scripted: false, units: 1, runId: reference.runId,
    modelIdentity: reference.modelIdentity, balances: { mars: 0, jupiter: 0, suby: 0, miles: 0 } });
  expect(result.legs).toEqual(reference.legs); // Includes each trade and completion export's SHA-256.
  expect(result.legs.map(({ payer, payee, debit, payout, remainingHold }) => [payer, payee, debit, payout, remainingHold]))
    .toEqual(names.map((name, i) => [name, names[(i + 1) % names.length], 1, 1, 0]));
  console.info(`Offline settlement replay passed on ${result.verifierHost} for ${result.runId}. `
    + 'Eight exports verified for Mars → Jupiter → Suby → Miles → Mars. Each debit and payout was one private credit. '
    + 'Four holds released, all four final balances zero. Coordinator ' + fingerprint + '.');
});
