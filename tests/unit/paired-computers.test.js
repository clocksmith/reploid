// @vitest-environment node
// What a paired provider and requester refuse before anything is sent (server/jobs/paired-computers.js). The jobs
// themselves run between processes in tests/integration/paired-jobs-cli.test.js.
import { describe, expect, it } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { contactLink, openPairedProvider, parseContactLink } from '../../server/jobs/paired-computers.js';

const providerId = 'sha256:' + 'a'.repeat(64);

describe('pairing links', () => {
  it('carry a contact there and back, over IPv4, IPv6 and a name', () => {
    for (const relayBaseUrl of ['http://192.0.2.7:8791/pool', 'http://[2001:db8::7]:8791/pool', 'https://box.example/pool']) {
      const contact = { providerId, relayBaseUrl, roomId: 'paired-1' };
      expect(parseContactLink(contactLink(contact))).toEqual(contact);
    }
  });
  it('are refused when any part is missing or added', () => {
    const good = contactLink({ providerId, relayBaseUrl: 'http://192.0.2.7:8791/pool', roomId: 'r' });
    for (const bad of [undefined, '', 'r', good.split('#')[0], good.replace('#sha256:', '#'), good.replace('http:', 'file:'), good.replace('/r#', '/r/messages#'),
      good.replace('/r#', '/#'), good.replace('/r#', '/r?x=1#'), good.replace('//', '//user:secret@')]) {
      expect(() => parseContactLink(bad), String(bad)).toThrow('Expected the link');
    }
  });
});

it('a provider names who it answers and one address they can reach, before it creates any state', async () => {
  const directory = path.join(os.tmpdir(), `reploid-paired-none-${crypto.randomUUID()}`);
  const open = options => openPairedProvider({ directory, requesters: [providerId], ...options });
  for (const requesters of [[], ['*'], [providerId, 'peer:1']]) await expect(open({ requesters })).rejects.toThrow('requester id');
  for (const host of ['0.0.0.0', '::']) await expect(open({ host })).rejects.toThrow('not every address');
  await expect(fs.stat(directory)).rejects.toMatchObject({ code: 'ENOENT' });
});
