import { hashDopplerEvidence } from './executable-pack.js';
import { snapshotPackOperationData } from './pack-operation-data.js';
import { resolveDopplerExecutionContract } from '../config/doppler-execution-contracts.js';

const requireValue = (value, message) => { if (!value) throw new Error(`Pack release policy: ${message}`); };

/** The application retains anti-rollback state; Doppler retains verification authority. `openCheckpoints` opens the
 * store the host keeps that state in: IndexedDB in a browser tab, files on a Node server. */
export async function prepareLocalPackRelease({ model, now = Date.now, openCheckpoints }) {
  const options = model.packOpenOptions;
  if (!resolveDopplerExecutionContract(model.executablePack.schema).releaseHistory) return { options, assertCurrent() {}, close() {} };
  const authority = options.releaseEvents?.[0]?.signature?.authority;
  const applicationId = model.application?.applicationId;
  requireValue(typeof authority === 'string' && authority.length > 0 && typeof applicationId === 'string'
    && applicationId.length > 0, 'explicit release authority and application required');
  requireValue(Number.isSafeInteger(options.releasePolicy?.minimumSequence)
    && options.releasePolicy.minimumSequence > 0, 'explicit minimum release sequence required');
  const namespace = await hashDopplerEvidence({ authority, applicationId });
  requireValue(typeof openCheckpoints === 'function', 'release checkpoint store required');
  const storage = await openCheckpoints();
  try {
    let checkpoint = await storage.read(namespace);
    const minimumSequence = Math.max(checkpoint.sequence, options.releasePolicy.minimumSequence);
    const checkTime = session => {
      const lifecycle = session.verification?.lifecycle;
      requireValue(lifecycle && lifecycle.event.sequence >= minimumSequence, 'verified lifecycle required');
      requireValue(Date.parse(lifecycle.event.issuedAtUtc) <= now(), 'release issuance is in the future');
      requireValue(Date.parse(lifecycle.event.expiresAtUtc) > now(), 'release eligibility expired');
      return lifecycle;
    };
    return {
      options: { ...options, releasePolicy: { ...options.releasePolicy, minimumSequence,
        now: new Date(now()).toISOString(), checkpoint: snapshotPackOperationData(checkpoint) },
      async persistReleaseCheckpoint(next) { checkpoint = await storage.advance(namespace, checkpoint, next); } },
      checkTime,
      async assertCurrent(session) {
        const lifecycle = checkTime(session);
        const saved = await storage.read(namespace);
        requireValue(lifecycle.checkpoint.sequence === saved.sequence && lifecycle.checkpoint.digest === saved.digest,
          'release checkpoint changed; reopen with current signed history');
      },
      close: () => storage.close()
    };
  } catch (error) { storage.close(); throw error; }
}
