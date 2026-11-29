/** A payer using this CLI can resume a partial payment without signing a new transaction on retry. */
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { mkdir, link, mkdtemp, open, readFile, rm } from 'node:fs/promises';

function defaultDirectory() {
  return join(process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'reploid', 'usdc-authorizations');
}

export async function rememberPaymentAuthorization({ quote, messageBytes, directory = defaultDirectory() }) {
  if (!/^sha256:[0-9a-f]{64}$/.test(quote.reference)) throw new Error('Invalid quote reference');
  if (!(messageBytes instanceof Uint8Array) || !messageBytes.length || messageBytes.length > 1232) throw new Error('Invalid transaction message');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const jobKey = JSON.stringify([quote.genesisHash, quote.payer, quote.jobId]);
  const path = join(directory, createHash('sha256').update(jobKey).digest('hex'));
  // Store the original blockhash and complete message. A loss of the signed output file can be
  // recovered by signing these exact bytes again; a new blockhash could debit the payer twice.
  const payload = JSON.stringify({ reference: quote.reference, message: Buffer.from(messageBytes).toString('base64') }) + '\n';
  const tmp = await mkdtemp(join(directory, '.pending-'));
  const pending = join(tmp, 'message');
  try {
    const file = await open(pending, 'wx', 0o600);
    try { await file.writeFile(payload); await file.sync(); } finally { await file.close(); }
    try { await link(pending, path); } catch (err) { if (err.code !== 'EEXIST') throw err; }
    if (await readFile(path, 'utf8') !== payload) {
      throw new Error('This job already authorized a different quote or transaction. Reconcile the original payment before requesting another quote.');
    }
    const dir = await open(directory, 'r');
    try { await dir.sync(); } finally { await dir.close(); }
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}
