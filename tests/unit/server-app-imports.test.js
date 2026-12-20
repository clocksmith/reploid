import { describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { serverAppImports } from '../../scripts/verify-server-app-imports.mjs';

function tree(files) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'server-app-imports-'));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), text);
  }
  return root;
}

describe('server imports of app code', () => {
  it('finds static, JSON and dynamic imports that resolve into apps/ and ignores shared/', () => {
    const root = tree({
      'server/a.js': "import policy from '../apps/poolday/config/x.json' with { type: 'json' };\nimport { y } from '../shared/config/y.js';\n",
      'server/deep/b.js': "export const load = () => import('../../apps/poolday/host/z.js');\n",
      'server/c.js': "import '../shared/pool/config.js';\n"
    });
    try {
      expect(serverAppImports(root)).toEqual([
        'server/a.js -> apps/poolday/config/x.json',
        'server/deep/b.js -> apps/poolday/host/z.js'
      ]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('finds none in this repository', () => {
    expect(serverAppImports()).toEqual([]);
  });
});
