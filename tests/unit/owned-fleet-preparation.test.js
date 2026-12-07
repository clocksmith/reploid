// @vitest-environment node
import { afterEach, beforeEach, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { tradeKey } from '../../scripts/settlement/trade.js';
import { checkPublication } from '../../scripts/settlement/verify-records.js';

const node = promisify(execFile);
const names = ['mars', 'jupiter', 'suby', 'miles'];
const read = async file => JSON.parse(await fs.readFile(file, 'utf8'));
let scratch;
beforeEach(async () => {
  scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'owned-ring-test-'));
  for (const name of names) {
    const { entry } = await tradeKey({ state: path.join(scratch, name), name });
    await fs.writeFile(path.join(scratch, name + '.json'), JSON.stringify(entry));
  }
});
afterEach(async () => { await fs.rm(scratch, { recursive: true, force: true }); });

it.each([true, false])('creates an isolated, bounded four-account ring with scripted=%s', async scripted => {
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
