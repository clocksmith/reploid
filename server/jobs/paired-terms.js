/** @fileoverview What an owner must say before this computer answers others: which ones, and at which one address. */
import net from 'node:net';

const KEY_ID = /^sha256:[0-9a-f]{64}$/;
export const isKeyId = value => typeof value === 'string' && KEY_ID.test(value);

// Every spelling of "every address" that a listener takes, as a URL writes it.
const EVERY_ADDRESS = new Set(['', '0.0.0.0', '[::]', '[::ffff:0:0]']);

/** Throws unless a provider may start with these `requesters` and `host` (undefined: the saved address). */
export function checkProviderTerms({ requesters, host }) {
  if (!requesters?.length || !requesters.every(isKeyId)) throw new TypeError('Name each computer to answer by its requester id, as the id command prints it there');
  if (host === undefined) return;
  const address = `http://${net.isIPv6(host) ? `[${host}]` : host}`;
  if (!URL.canParse(address) || EVERY_ADDRESS.has(new URL(address).hostname)) throw new TypeError('Name one address the other computer reaches, not every address');
}
