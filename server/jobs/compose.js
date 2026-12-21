/**
 * Durable signed Pack jobs for a server entry: one private directory holds the job store and the server's signing key.
 * The entry passes the returned `jobs` to createTextApi({ inference: { jobs } }) or createInferenceApi({ jobs }); the
 * Client API then advertises `durableJobs`. The bus, or a connection `connect` opens to each attempt's provider, carries signed Pack messages.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { openJobStore } from './job-store.js';
import { openJobKey } from './job-key.js';
import { createDurableJobs } from './durable-jobs.js';
import { createPackJobExecutor } from './pack-executor.js';

export async function openDurablePackJobs({ directory, bus = null, connect = null, models, registry, engineService = null, onError = () => {}, ...limits }) {
  if (typeof directory !== 'string' || !path.isAbsolute(directory)) throw new TypeError('Durable jobs need an absolute state directory');
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const identity = await openJobKey(path.join(directory, 'job-key.json'));
  const store = await openJobStore(path.join(directory, 'jobs.sqlite'));
  try {
    const executor = createPackJobExecutor({ identity, bus, connect, models, ...(registry ? { registry } : {}), engineService, onError });
    const jobs = createDurableJobs({ store, executor, onError, ...limits });
    jobs.start();
    return Object.freeze({ jobs, requesterId: identity.keyId, close() { jobs.close(); store.close(); } });
  } catch (error) { store.close(); throw error; }
}
