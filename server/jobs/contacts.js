/**
 * Saved contacts: where each computer this server has paired with answers, with no coordinator and no room. A contact
 * is the computer's key id and its one address, such as http://192.0.2.7:8791/jobs; the address is only a hint, since
 * everything answered there must be signed by that key. The link a computer prints is its contact as one word. Kept in
 * one JSON file (0600), replaced whole with a rename so a crash leaves the old file or the new one. A change is visible
 * only once it is on disk: one that fails to write leaves the earlier contacts in place, and the next change can still
 * be made.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { readOwnFile } from '../fleet/computer-identity.js';

const SCHEMA = 'reploid.peer-contacts/v2';
const MAX_CONTACTS = 256;
const UNCHANGED = Symbol('unchanged');
const KEY_ID = /^sha256:[0-9a-f]{64}$/;
const assert = (value, message) => { if (!value) throw new TypeError(`Peer contacts: ${message}`); };

function checked(contact) {
  assert(contact && typeof contact === 'object', 'a contact is an object');
  const { providerId, address } = contact;
  assert(KEY_ID.test(providerId), 'providerId is a key id');
  const url = URL.canParse(address) ? new URL(address) : null;
  assert(['http:', 'https:'].includes(url?.protocol) && !url.username && !url.password && !url.search && !url.hash,
    'address is a plain http(s) URL');
  return { providerId, address: url.href };
}

export const contactLink = ({ address, providerId }) => `${address}#${providerId}`;

/** The contact `link` names, answering at `path`; throws unless `command` could have printed it. */
export function parseContactLink(link, { path: answers, command }) {
  const [address, providerId] = String(link).split('#');
  try {
    const contact = checked({ providerId, address });
    if (new URL(contact.address).pathname === answers && contactLink(contact) === link) return contact;
  } catch { /* told below */ }
  throw new Error(`Expected the link that ${command} printed`);
}

/** Opens the contacts in `file`, creating none until one is saved. */
export async function openPeerContacts(file) {
  assert(path.isAbsolute(file), 'the file path is absolute');
  const loaded = new Map();
  try {
    // Owner-only and not through a link, as the job key beside it.
    const stored = JSON.parse(await readOwnFile(file));
    assert(stored?.schema === SCHEMA && Array.isArray(stored.contacts) && stored.contacts.length <= MAX_CONTACTS,
      `${file} was not saved by this version. Remove it and pair again`);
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
