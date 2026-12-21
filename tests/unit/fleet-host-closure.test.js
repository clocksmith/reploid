import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const repoPath = file => path.join(ROOT, file);

/** Every repository file a module reaches through relative static and dynamic imports. */
function closure(entry) {
  const seen = new Set(), pending = [entry];
  while (pending.length) {
    const file = pending.pop();
    if (seen.has(file) || !file.endsWith('.js') || !existsSync(repoPath(file))) continue;
    seen.add(file);
    for (const [, specifier] of readFileSync(repoPath(file), 'utf8').matchAll(/(?:\bfrom|\bimport\()\s*['"](\.[^'"]+)['"]/g)) {
      pending.push(path.posix.normalize(path.posix.join(path.posix.dirname(file), specifier)));
    }
  }
  return seen;
}

// The hosted ledger: the coordinator, its credit journal, placement and self-serve enrollment.
// credit-shares.js and adapter-fee.js are shared verification arithmetic that the host also uses.
const LEDGER = /^server\/fleet\/(service|credits|credit-evidence|credit-migration|credit-recovery|credit-statement|placement|self-serve[a-z-]*|invites|migrate-account-key|ledger-edge-worker|ledger-edge-entry)\.js$/;

describe('the Node host and the hosted ledger', () => {
  it.each(['server/fleet/native-host.js', 'server/fleet/join.js', 'server/native-node.js'])('%s loads no ledger file', entry => {
    expect([...closure(entry)].filter(file => LEDGER.test(file))).toEqual([]);
  });

  it('the fleet host reaches the coordinator through its client', () => {
    expect(closure('server/fleet/native-host.js')).toContain('server/fleet/client.js');
  });
});
