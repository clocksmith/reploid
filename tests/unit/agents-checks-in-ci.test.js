import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// AGENTS.md lists the checks that "stay" for each behavior. Every Vitest file named there must run in CI,
// or the table promises protection nobody enforces.
export function missingFromCi(agents, workflow) {
  const start = agents.indexOf('| Behavior | Checks |');
  if (start < 0) throw new Error('AGENTS.md checks table not found');
  const table = agents.slice(start, agents.indexOf('\n\n', start));
  const missing = [];
  for (const row of table.split('\n').slice(2)) {
    let directory = 'tests/unit/';
    for (const [, name] of row.matchAll(/`((?:tests\/[a-z-]+\/)?[\w*.-]+\.test\.js)`/g)) {
      if (name.includes('/')) directory = name.slice(0, name.lastIndexOf('/') + 1);
      const path = name.includes('/') ? name : directory + name;
      // Opt-in physical runs say so in the table; they are not CI checks.
      if (path === 'tests/integration/privacy-native-webrtc.test.js') continue;
      const pattern = new RegExp(path.replace(/[.]/g, '\\.').replace('*', '[\\w-]+'));
      if (!pattern.test(workflow)) missing.push(path);
    }
  }
  return missing;
}

describe('AGENTS.md checks table', () => {
  it('names only test files that CI runs', () => {
    expect(missingFromCi(readFileSync('AGENTS.md', 'utf8'), readFileSync('.github/workflows/test.yml', 'utf8'))).toEqual([]);
  });

  it('reports a listed test that CI does not run', () => {
    const agents = '| Behavior | Checks |\n| --- | --- |\n| Cancellation | `tests/unit/a.test.js`, `b.test.js` |\n\n';
    expect(missingFromCi(agents, 'npx vitest run tests/unit/a.test.js')).toEqual(['tests/unit/b.test.js']);
  });
});
