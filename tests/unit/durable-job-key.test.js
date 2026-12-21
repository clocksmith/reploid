// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openJobKey } from '../../server/jobs/job-key.js';
import { signPackPeerMessage, verifyPackPeerMessage } from '../../shared/pool/peer-pack-job.js';
import { PACK_JOB_POLICY } from '../../shared/pool/peer-pack-job-policy.js';
import { PEER_MESSAGE_TYPES } from '../../shared/pool/peer-protocol.js';

const dirs = [];
afterEach(async () => { for (const dir of dirs.splice(0)) await fs.rm(dir, { recursive: true, force: true }); });
const tempFile = async () => { const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'reploid-job-key-')); dirs.push(dir); return path.join(dir, 'keys', 'job-key.json'); };

describe('the durable job key', () => {
  it('is made once in a private file and signs as the same requester after a restart', async () => {
    const file = await tempFile();
    const [first, raced] = await Promise.all([openJobKey(file), openJobKey(file)]);
    expect(raced.keyId).toBe(first.keyId);
    expect((await fs.stat(file)).mode & 0o777).toBe(0o600);
    const reopened = await openJobKey(file);
    expect(reopened.keyId).toBe(first.keyId);
    const message = await signPackPeerMessage({ identity: reopened, policy: PACK_JOB_POLICY, type: PEER_MESSAGE_TYPES.HEARTBEAT,
      recipient: 'sha256:' + 'a'.repeat(64), expiresAt: Date.now() + 10000, body: { probe: true } });
    expect(message.fromPeerId).toBe(first.keyId);
    await expect(verifyPackPeerMessage(message, { type: PEER_MESSAGE_TYPES.HEARTBEAT, recipient: 'sha256:' + 'a'.repeat(64),
      sender: first.keyId, policy: PACK_JOB_POLICY })).resolves.toBeTruthy();
  });

  it('refuses a key file others can read, a foreign file and a relative path', async () => {
    const file = await tempFile();
    await openJobKey(file);
    await fs.chmod(file, 0o644);
    await expect(openJobKey(file)).rejects.toThrow('owner only');
    await fs.writeFile(file, JSON.stringify({ schema: 'other' }), { mode: 0o600 });
    await fs.chmod(file, 0o600);
    await expect(openJobKey(file)).rejects.toThrow('not a durable job key');
    await expect(openJobKey('job-key.json')).rejects.toThrow('absolute');
  });

  it('refuses a key file reached through a link, and one whose public half belongs to another key', async () => {
    const file = await tempFile(), other = await tempFile();
    await openJobKey(other);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.symlink(other, file);
    await expect(openJobKey(file)).rejects.toMatchObject({ code: 'ELOOP' });
    await fs.unlink(file);
    await openJobKey(file);
    const mine = JSON.parse(await fs.readFile(file, 'utf8')), theirs = JSON.parse(await fs.readFile(other, 'utf8'));
    await fs.writeFile(file, JSON.stringify({ ...mine, publicKey: theirs.publicKey }));
    await expect(openJobKey(file)).rejects.toThrow('not its private key');
  });
});
