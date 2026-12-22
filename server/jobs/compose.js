/**
 * Durable signed Pack jobs for a server entry: one private directory holds the job store and the server's signing key.
 * The entry passes the returned `jobs` to createTextApi({ inference: { jobs } }) or createInferenceApi({ jobs }); the
 * Client API then advertises `durableJobs`. Signed Pack messages travel on one of: a `bus`; a connection `connect` opens to
 * each attempt's provider; or a peer `room`, { roomId, sdk | roomBusFactory, rtcConfig, RTCPeerConnectionImpl }, where
 * each attempt connects over native WebRTC with a ticket signed by this server's job key (operation-connect.js).
 * With a room, the directory also keeps the server's saved contacts (contacts.js), returned as `contacts`: a provider
 * with one is reached at its own relay, so the room's `roomId` and relay are optional ({ rtcConfig, RTCPeerConnectionImpl }),
 * and `currentAdvert({ providerId })` reads its signed advert there for a new job to name; with a `contact` not saved yet,
 * it reads the advert at that contact.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { openJobStore } from './job-store.js';
import { openJobKey } from './job-key.js';
import { createDurableJobs } from './durable-jobs.js';
import { createPackJobExecutor } from './pack-executor.js';
import { createProviderConnector } from './operation-connect.js';
import { openPeerContacts } from './contacts.js';

export async function openDurablePackJobs({ directory, bus = null, connect = null, room = null, models, registry, engineService = null, onError = () => {}, ...limits }) {
  if (typeof directory !== 'string' || !path.isAbsolute(directory)) throw new TypeError('Durable jobs need an absolute state directory');
  if ([bus, connect, room].filter(Boolean).length !== 1) throw new TypeError('Durable jobs need exactly one of a bus, a connector or a room');
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const identity = await openJobKey(path.join(directory, 'job-key.json'));
  const contacts = room ? await openPeerContacts(path.join(directory, 'contacts.json')) : null;
  const store = await openJobStore(path.join(directory, 'jobs.sqlite'));
  try {
    if (room) connect = createProviderConnector({ ...room, contacts, identity });
    const executor = createPackJobExecutor({ identity, bus, connect, models, ...(registry ? { registry } : {}), engineService, onError });
    const jobs = createDurableJobs({ store, executor, onError, ...limits });
    jobs.start();
    // With a room, `currentAdvert({ providerId })` reads a provider's signed advert where it signals, for a job to name.
    const room$ = room ? { contacts, currentAdvert: options => connect.currentAdvert(options) } : {};
    return Object.freeze({ jobs, requesterId: identity.keyId, ...room$, close() { jobs.close(); store.close(); } });
  } catch (error) { store.close(); throw error; }
}
