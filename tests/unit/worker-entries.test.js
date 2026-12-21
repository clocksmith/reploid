import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

// workerd takes each named export of a Worker's main module as an entrypoint and will not start a Worker whose named
// exports include data ("Incorrect type for map entry ... not of type 'function or ExportedHandler'"). Each Worker's
// main exports its default handler and its Durable Object classes, nothing else.
const configs = fs.readdirSync('deploy/cloudflare').filter((name) => /^wrangler.*\.jsonc$/.test(name));
const mainOf = (name) => {
  const text = fs.readFileSync(path.join('deploy/cloudflare', name), 'utf8').replace(/^\s*\/\/.*$/gm, '');
  return path.normalize(path.join('deploy/cloudflare', JSON.parse(text).main));
};

describe('Cloudflare Worker entries export only handlers', () => {
  it.each(configs)('%s', (name) => {
    const source = fs.readFileSync(mainOf(name), 'utf8');
    const exported = [...source.matchAll(/^export\s+(?!default\b|\{ default \})(.*)$/gm)].map((match) => match[1]);
    for (const line of exported) {
      expect(line, `${mainOf(name)}: export ${line}`).toMatch(/^(class \w+ extends DurableObject\b|\{ \w+ \} from '\.\/(room|admission)\.js';$)/);
    }
    expect(source).toMatch(/^export (default\b|\{ default \} from)/m);
  });
});
