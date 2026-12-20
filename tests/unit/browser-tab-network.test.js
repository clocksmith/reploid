/** The browser tab's network is the surface shared/host/work-swarm.d.ts names, member for member. */
import { readFileSync } from 'node:fs';
import { parse } from 'acorn';
import { describe, expect, it } from 'vitest';
import * as workSwarm from '../../shared/host/work-swarm.js';

const source = readFileSync(new URL('../../shared/host/work-swarm.js', import.meta.url), 'utf8');
const declared = readFileSync(new URL('../../shared/host/work-swarm.d.ts', import.meta.url), 'utf8');

/** Keys of the object createWorkSwarm freezes as `api`. */
function offered() {
  let keys = null;
  (function walk(node) {
    if (keys || !node || typeof node !== 'object') return;
    if (node.type === 'VariableDeclarator' && node.id.name === 'api') { keys = node.init.arguments[0].properties.map(property => property.key.name); return; }
    for (const value of Object.values(node)) walk(value);
  })(parse(source, { ecmaVersion: 'latest', sourceType: 'module' }));
  return keys;
}

const members = name => {
  const body = declared.slice(declared.indexOf(`export interface ${name} {`)).split('\n}')[0];
  return [...body.matchAll(/^ {2}(?:readonly )?(\w+)[(:]/gm)].map(match => match[1]);
};

describe('the browser tab network', () => {
  it('offers exactly the members BrowserTabNetwork declares', () => {
    expect([...offered()].sort()).toEqual([...members('BrowserTabNetwork')].sort());
  });

  it('declares exactly the module exports', () => {
    const exports = [...declared.matchAll(/^export (?:const|function) (\w+)/gm)].map(match => match[1]);
    expect(Object.keys(workSwarm).sort()).toEqual(exports.sort());
  });
});
