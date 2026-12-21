/**
 * Saved contacts: where each provider this server has paired with can be reached when no coordinator is running. A
 * contact names the provider by its key id and gives the relay base and room where it signals; the address is only
 * a hint, since every advert and acceptance there must still be signed by that key. Kept in one JSON file (0600),
 * replaced whole with a rename so a crash leaves the old file or the new one. A change is visible only once it is on
 * disk: one that fails to write leaves the earlier contacts in place, and the next change can still be made.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { readOwnFile } from '../fleet/computer-identity.js';

const SCHEMA = 'reploid.peer-contacts/v1';
const MAX_CONTACTS = 256;
const UNCHANGED = Symbol('unchanged');
const KEY_ID = /^sha256:[0-9a-f]{64}$/;
const assert = (value, message) => { if (!value) throw new TypeError(`Peer contacts: ${message}`); };

function checked(contact) {
  assert(contact && typeof contact === 'object', 'a contact is an object');
  const { providerId, relayBaseUrl, roomId } = contact;
  assert(KEY_ID.test(providerId), 'providerId is a key id');
  const url = new URL(relayBaseUrl);
  assert(['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash,
    'relayBaseUrl is a plain http(s) URL');
  assert(typeof roomId === 'string' && roomId.length > 0 && roomId.length <= 128, 'roomId is 1-128 characters');
  return { providerId, relayBaseUrl: url.href.replace(/\/$/, ''), roomId };
}

/** Opens the contacts in `file`, creating none until one is saved. */
export async function openPeerContacts(file) {
  assert(path.isAbsolute(file), 'the file path is absolute');
  const loaded = new Map();
  try {
    // Owner-only and not through a link, as the job key beside it.
    const stored = JSON.parse(await readOwnFile(file));
    assert(stored?.schema === SCHEMA && Array.isArray(stored.contacts) && stored.contacts.length <= MAX_CONTACTS, 'unknown file');
    for (const contact of stored.contacts) { const value = checked(contact); loaded.set(value.providerId, value); }
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  let contacts = loaded, queue = Promise.resolve();
  // Applies `change` to a copy, writes the copy and only then makes it current; changes run one at a time.
  const transition = change => {
    const run = queue.then(async () => {
      const next = new Map(contacts);
      const result = change(next);
      if (result === UNCHANGED) return undefined;
      await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      const draft = `${file}.${process.pid}.${crypto.randomUUID()}.draft`;
      try {
        await fs.writeFile(draft, JSON.stringify({ schema: SCHEMA, contacts: [...next.values()] }), { flag: 'wx', mode: 0o600 });
        await fs.rename(draft, file);
      } catch (error) { await fs.rm(draft, { force: true }); throw error; }
      contacts = next;
      return result;
    });
    queue = run.catch(() => {});
    return run;
  };
  return {
    get: providerId => structuredClone(contacts.get(providerId) ?? null),
    list: () => [...contacts.values()].map(contact => structuredClone(contact)),
    async save(contact) {
      const value = checked(contact);
      return transition(next => {
        assert(next.has(value.providerId) || next.size < MAX_CONTACTS, `at most ${MAX_CONTACTS} contacts`);
        next.set(value.providerId, value);
        return structuredClone(value);
      });
    },
    // Checked in its turn, so a removal after a save still pending removes what that save adds.
    async remove(providerId) { await transition(next => (next.delete(providerId) ? undefined : UNCHANGED)); }
  };
}
