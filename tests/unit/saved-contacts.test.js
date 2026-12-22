// @vitest-environment node
// The addresses of paired computers (server/jobs/contacts.js) and the links that carry them.
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { contactLink, openPeerContacts, parseContactLink } from '../../server/jobs/contacts.js';

const closers = [];
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); });
const temporary = async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'reploid-contacts-'));
  closers.push(() => fs.rm(directory, { recursive: true, force: true }));
  return directory;
};
const keyId = 'sha256:' + 'c'.repeat(64);

describe('saved contacts', () => {
  it('keeps contacts across a reopen in a private file and refuses malformed ones', async () => {
    const file = path.join(await temporary(), 'state', 'contacts.json');
    const contacts = await openPeerContacts(file);
    expect(contacts.get(keyId)).toBeNull();
    await contacts.save({ providerId: keyId, address: 'http://192.0.2.1:8791/jobs' });
    expect((await fs.stat(file)).mode & 0o777).toBe(0o600);
    const reopened = await openPeerContacts(file);
    expect(reopened.get(keyId)).toEqual({ providerId: keyId, address: 'http://192.0.2.1:8791/jobs' });
    for (const bad of [{ providerId: 'peer', address: 'http://192.0.2.1:8791/jobs' },
      { providerId: keyId, address: 'file:///etc/passwd' },
      { providerId: keyId, address: 'http://user:secret@192.0.2.1/jobs' },
      { providerId: keyId, address: 'http://192.0.2.1/jobs#x' }, { providerId: keyId }]) {
      await expect(reopened.save(bad)).rejects.toThrow('Peer contacts');
    }
    // A change that cannot be written leaves the earlier contacts, and the next change still works.
    const other = 'sha256:' + 'd'.repeat(64);
    await fs.chmod(path.dirname(file), 0o500);
    await expect(reopened.save({ providerId: other, address: 'http://192.0.2.2:8791/jobs' })).rejects.toThrow();
    expect(reopened.get(other)).toBeNull();
    expect(reopened.list()).toHaveLength(1);
    await fs.chmod(path.dirname(file), 0o700);
    await reopened.save({ providerId: other, address: 'http://192.0.2.2:8791/jobs' });
    expect((await openPeerContacts(file)).get(other)?.address).toBe('http://192.0.2.2:8791/jobs');
    await reopened.remove(other);
    // A removal made while a save is still pending removes that contact too.
    const third = 'sha256:' + 'e'.repeat(64);
    await Promise.all([reopened.save({ providerId: third, address: 'http://192.0.2.3:8791/jobs' }), reopened.remove(third)]);
    expect(reopened.get(third)).toBeNull();
    expect((await openPeerContacts(file)).get(third)).toBeNull();
    await reopened.remove(keyId);
    expect((await openPeerContacts(file)).list()).toEqual([]);
    await fs.writeFile(file, JSON.stringify({ schema: 'reploid.peer-contacts/v1', contacts: [] }));
    await fs.chmod(file, 0o600);
    await expect(openPeerContacts(file)).rejects.toThrow('was not saved by this version. Remove it and pair again');
  });
});

describe('pairing links', () => {
  const jobs = { path: '/jobs', command: 'reploid jobs provide' };
  it('carry a contact there and back, over IPv4, IPv6 and a name', () => {
    for (const address of ['http://192.0.2.7:8791/jobs', 'http://[2001:db8::7]:8791/jobs', 'https://box.example/jobs']) {
      const contact = { providerId: keyId, address };
      expect(parseContactLink(contactLink(contact), jobs)).toEqual(contact);
    }
  });
  it('are refused when any part is missing or added, or another command printed them', () => {
    const good = contactLink({ providerId: keyId, address: 'http://192.0.2.7:8791/jobs' });
    for (const bad of [undefined, '', 'r', good.split('#')[0], good.replace('#sha256:', '#'), good.replace('http:', 'file:'), good.replace('/jobs#', '/jobs/#'),
      good.replace('/jobs#', '/#'), good.replace('/jobs#', '/jobs?x=1#'), good.replace('//', '//user:secret@'), `${good}#x`, good.replace('/jobs#', '/checks#'),
      good.replace('/jobs#', '/pool/peer/rooms/r#')]) {
      expect(() => parseContactLink(bad, jobs), String(bad)).toThrow('Expected the link that reploid jobs provide printed');
    }
  });
});
