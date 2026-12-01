// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { createRedactor } from '../../scripts/stage1/physical-config.js';
import { createNorthStarRedactor } from '../../scripts/stage1/north-star.js';
import { createSecretSharedRedactor } from '../../scripts/secret-shared/run.js';

const windows = (...parts) => parts.join('\\');
const target = (label, extra = {}) => ({ label, machineId: 'm-' + 'a'.repeat(16), participantId: 'peer:' + 'a'.repeat(24), ssh: 'operator@alpha',
  node: windows('C:', 'ops', 'node.exe'), releaseRoot: windows('C:', 'ops', 'run'), identityFile: '/srv/state/identity.json',
  stateDirectory: '/srv/state', ...extra });
const coordinator = { listenHost: '192.0.2.7', publicHost: '192.0.2.7', servicePort: 18443, signalingPort: 18444,
  tls: { keyFile: '/srv/tls/key.pem', certFile: '/srv/tls/cert.pem', caFile: '/srv/tls/ca.pem' } };
// The same private values through each runner's own host-file shape.
const RUNNERS = [
  ['physical', () => createRedactor({ schema: 'reploid.stage1-hosts/v1', coordinator, requester: target('requester', { ssh: null }),
    hosts: [target('host-a'), target('host-b', { ssh: 'cafe' })] })],
  ['north-star', () => createNorthStarRedactor({ coordinator, requester: target('requester', { ssh: null }),
    stages: [target('host-a'), target('host-b', { ssh: 'cafe' })] })],
  ['secret-shared', () => createSecretSharedRedactor({ coordinator, requester: target('requester', { ssh: null }),
    operators: [target('host-a', { agent: ['ssh', 'operator@alpha'] }), target('host-b', { ssh: 'cafe' })] })]
];
const DIGEST = 'sha256:' + '00cafe00192002'.padEnd(64, '7');

describe.each(RUNNERS)('%s redaction', (_name, create) => {
  const PRIVATE = ['192.0.2', '198.51.100', '2001:db8', 'fe80::1', 'operator', 'alpha', 'Jane', 'someone', '/srv/state',
    windows('C:', 'ops'), windows('C:', 'Users'), windows('D:', 'data')];
  const FREE_TEXT = [
    'connect ECONNREFUSED 192.0.2.7:8443; ssh: connect to host 198.51.100.9 port 22',
    'connect ECONNREFUSED 2001:db8::7:8443 via [2001:db8:0:1::9]:443, fe80::1%en0.',
    'mapped ::ffff:192.0.2.9 and\nnext line 198.51.100.4',
    'operator@alpha refused; operator and alpha.example.net stayed',
    `open ${windows('C:', 'ops', 'run', 'agent.js')} failed; ${windows('C:', 'Users', 'Jane Doe', 'x.json')}: missing`,
    `open ${windows('D:', 'data', 'other')}.`, 'stat C:/Users/Jane/file and d:/data/x',
    'ENOENT /srv/state/run/a.json and /home/someone/x and file:///Users/someone/y',
    'wss://192.0.2.7:18444/swarm?access_token=abc123secret&x=1'
  ];
  const leaks = value => PRIVATE.filter(secret => value.includes(secret)
    || value.includes(JSON.stringify(secret).slice(1, -1)) || value.includes('abc123secret'));

  it.each(FREE_TEXT)('removes private values from free text: %s', text => {
    const redactor = create();
    expect(leaks(redactor.text(text))).toEqual([]);
    // Text that already is JSON carries doubled backslashes and escaped line ends.
    expect(leaks(redactor.text(JSON.stringify({ error: `first\n${text}` })))).toEqual([]);
  });

  it('removes them from every nested value and key of a receipt', () => {
    const redactor = create();
    const receipt = { verdict: { reasons: [...FREE_TEXT] }, deep: [{ a: { b: [windows('C:', 'ops', 'run', 'logs'), '192.0.2.7'] } }],
      byHost: { '198.51.100.9': { ok: true }, [windows('C:', 'ops', 'run')]: 1 }, phases: { split: { reason: FREE_TEXT[0] } } };
    const before = structuredClone(receipt), clean = redactor.receipt(receipt);
    const strings = []; JSON.stringify(clean, (key, value) => { strings.push(key); if (typeof value === 'string') strings.push(value); return value; });
    expect(strings.flatMap(leaks)).toEqual([]);
    expect(Object.keys(clean.byHost)).toHaveLength(2);
    expect(receipt).toEqual(before);
  });

  it('leaves digests, numbers, labels, opaque IDs and ordinary text exact', () => {
    const redactor = create();
    const receipt = { digest: DIGEST, hex: 'cafe'.repeat(16), signature: 'aZ09-_cafe_192-0-2-7'.padEnd(86, 'Q'), bytes: 19202.7, big: 18443, zero: 0, none: null, ok: false,
      label: 'host-a', hosts: [{ label: 'host-b', participantId: 'peer:' + 'a'.repeat(24), machineId: 'm-' + 'a'.repeat(16) }],
      fingerprint: 'sha-256 ' + Array(32).fill('CA').join(':'), schema: 'reploid.stage-receipt/v1', at: '2026-12-01T12:34:56.789Z', clock: '12:34:56',
      attempt: '1b4e28ba-2fa1-41d2-883f-0016d3cca427:0', version: 'node v22.21.1, build 120.0.6099.109, package 1.2.3', ratio: '0.125 of 3.5',
      url: 'https://docs.example/path', code: 'std::vector a:b s3://bucket/key', text: 'It took 18443 ms over 12 steps.', keys: { 'host-a': 1, splitTokens: 2 } };
    expect(redactor.receipt(receipt)).toEqual(receipt);
    const text = `${DIGEST} host-a 18443 v22.21.1 12:34:56`;
    expect(redactor.text(text)).toBe(text);
  });

  it('removes a value added later, wherever it stands, and is stable when repeated', () => {
    const redactor = create();
    redactor.add('room-token-value-0123456789');
    const once = redactor.receipt({ a: ['Bearer room-token-value-0123456789', 'xroom-token-value-0123456789y', { 'room-token-value-0123456789': 'cafe' }] });
    expect(JSON.stringify(once)).not.toMatch(/room-token|cafe/);
    expect(redactor.receipt(once)).toEqual(once);
  });

  it('keeps two keys that become the same', () => {
    expect(Object.values(create().receipt({ '192.0.2.7': 1, '192.0.2.8': 2 }))).toEqual([1, 2]);
  });
});
