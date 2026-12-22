/**
 * Durable signed Pack jobs for a server entry: one private directory holds the job store and the server's signing key.
 * The entry passes the returned `jobs` to createTextApi({ inference: { jobs } }) or createInferenceApi({ jobs }); the
 * Client API then advertises `durableJobs`. Signed Pack messages travel on one of: a `bus`; a connection `connect` opens to
 * each attempt's provider; or a peer `room`, { roomId, sdk | roomBusFactory, rtcConfig, RTCPeerConnectionImpl }, where
 * each attempt connects over native WebRTC with a ticket signed by this server's job key (operation-connect.js); or, with
 * no room at all, the providers this server is `paired` with, { RTCPeerConnectionImpl }, each asked at the address of its
 * saved contact (direct-connect.js). The directory keeps those contacts (contacts.js), returned as `contacts`. With a
 * room or paired, `currentAdvert({ providerId })` reads a provider's signed advert for a new job to name; when paired, it
 * also takes a `contact` that is not saved yet.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { openJobStore } from './job-store.js';
import { openJobKey } from './job-key.js';
import { createDurableJobs } from './durable-jobs.js';
import { createPackJobExecutor } from './pack-executor.js';
import { createPairedConnector } from './direct-connect.js';
import { createProviderConnector } from './operation-connect.js';
import { openPeerContacts } from './contacts.js';

/** What opens each attempt's connection (null when a shared bus carries every job), and what the caller gets with it. */
async function connectorFor({ connect, room, paired, directory, identity }) {
  if (room) {
    const connector = createProviderConnector({ ...room, identity });
    return { connector, shared: { currentAdvert: connector.currentAdvert } };
  }
  if (paired) {
    const contacts = await openPeerContacts(path.join(directory, 'contacts.json'));
    const connector = createPairedConnector({ ...paired, contacts, identity });
    return { connector, shared: { contacts, currentAdvert: connector.currentAdvert } };
  }
  return { connector: connect, shared: {} };
}

export async function openDurablePackJobs({ directory, bus = null, connect = null, room = null, paired = null, models, registry, engineService = null, onError = () => {}, ...limits }) {
  if (typeof directory !== 'string' || !path.isAbsolute(directory)) throw new TypeError('Durable jobs need an absolute state directory');
  if ([bus, connect, room, paired].filter(Boolean).length !== 1) throw new TypeError('Durable jobs need exactly one of a bus, a connector, a room or paired computers');
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const identity = await openJobKey(path.join(directory, 'job-key.json'));
  const store = await openJobStore(path.join(directory, 'jobs.sqlite'));
  try {
    const { connector, shared } = await connectorFor({ connect, room, paired, directory, identity });
    const executor = createPackJobExecutor({ identity, bus, connect: connector, models, ...(registry ? { registry } : {}), engineService, onError });
    const jobs = createDurableJobs({ store, executor, onError, ...limits });
    jobs.start();
    return Object.freeze({ jobs, requesterId: identity.keyId, ...shared, close() { jobs.close(); store.close(); } });
  } catch (error) { store.close(); throw error; }
}
