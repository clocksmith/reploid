/**
 * @fileoverview Durable signed jobs between two computers that were paired, with no coordinator and no hosted service:
 * what `reploid jobs` (jobs-command.js) runs on each side. The providing computer answers at one saved address
 * (direct-provider.js); the asking computer keeps that address as a contact (contacts.js) and reaches the provider only
 * there (direct-connect.js). No room is involved. Connections use the computers' own addresses, with no STUN or TURN
 * server, so both must be on one LAN or owned overlay network.
 *
 * A pairing goes both ways. The asking computer saves the provider's link; the providing computer names the requester
 * ids it answers, and refuses every question of any other before it keeps or opens anything.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import config from '../../shared/pool/pool-config.json' with { type: 'json' };
import { hashDopplerEvidence } from '../../shared/pool/executable-pack.js';
import { createPackOperationRegistry } from '../../shared/pool/pack-operation-adapters.js';
import { packPeerModel } from '../../shared/pool/peer-pack-job.js';
import { readOwnFile } from '../fleet/computer-identity.js';
import { openDurablePackJobs } from './compose.js';
import { contactLink, parseContactLink } from './contacts.js';
import { DIRECT_JOBS_PATH } from './direct-provider.js';
import { checkProviderTerms } from './paired-terms.js';
import { openDurablePackProvider } from './provider.js';
import { holdProviderDirectory } from './provider-hold.js';

const ADDRESS_SCHEMA = 'reploid.paired-address/v1';
// A drained provider waits this long for its last requester to take the ending and hang up.
const HANG_UP_MS = 5000;

/** Where this provider answered before, or anywhere on this computer. It must outlive a restart: paired computers saved it. */
async function savedPlace(file) {
  try {
    const place = JSON.parse(await readOwnFile(file));
    if (place?.schema !== ADDRESS_SCHEMA || !Number.isSafeInteger(place.port) || typeof place.host !== 'string') throw new Error('Invalid paired address file');
    return place;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return { schema: ADDRESS_SCHEMA, host: '127.0.0.1', port: 0 };
  }
}

async function savePlace(file, place) {
  const draft = `${file}.${process.pid}.${crypto.randomUUID()}.draft`;
  try {
    await fs.writeFile(draft, JSON.stringify(place), { flag: 'wx', mode: 0o600 });
    await fs.rename(draft, file);
  } catch (error) { await fs.rm(draft, { force: true }); throw error; }
}

/** What this computer reports of itself in each signed advert: the one model it offers, the configured budgets and its current load. */
async function describeProvider({ model, registry, executor }) {
  const { definition } = registry[model.executablePack.requiredOperation];
  const { providerCapabilitySchema } = config.peerJobs, { inputClasses, resources } = config.operationParticipation;
  const identity = await hashDopplerEvidence(packPeerModel(model));
  return execution => ({ schema: providerCapabilitySchema.observationSchema, observedAt: Date.now(), gpuIdentity: null,
    models: [{ identity, availability: executor.getState().retainedModelId === model.modelId ? 'resident' : 'fetchable' }],
    adapters: [], experts: [], operations: [definition.dopplerOperation],
    inputClasses: definition.inputClasses.remote.filter(value => inputClasses.includes(value)),
    resources: { ...resources, activeJobs: execution?.active ? 1 : 0, queuedJobs: execution?.queued ?? 0 } });
}

/**
 * Offers `model` to the computers in `requesters` and resolves once it answers them, with this provider's id and link. `host` and `port` change the saved address; every contact made with the earlier one must then be paired again.
 * `directory` is this provider's alone from before its address is read until everything here has closed.
 */
export async function openPairedProvider({ directory, host, port, model, executor, requesters, RTCPeerConnectionImpl,
  registry = createPackOperationRegistry(), onError = () => {} }) {
  checkProviderTerms({ requesters, host });
  const allowed = new Set(requesters);
  const release = await holdProviderDirectory(directory);
  let provider = null, link = null, draining = false;
  const running = () => provider.getState().execution?.active === true;
  const close = async () => { try { await provider?.close(); } finally { release(); } };
  try {
    const file = path.join(directory, 'address.json');
    const saved = await savedPlace(file);
    const place = { ...saved, ...(host === undefined ? {} : { host }), ...(port === undefined ? {} : { port }) };
    provider = await openDurablePackProvider({ directory, models: [model], executor, direct: { host: place.host, port: place.port, RTCPeerConnectionImpl },
      observeCapabilities: await describeProvider({ model, registry, executor }),
      admitRequester: peerId => allowed.has(peerId),
      // While draining, the running job goes on and may be asked for again; no other runs beside it, and none after it.
      authorize: job => allowed.has(job.fromPeerId) && (!draining || running()), onError });
    await provider.start();
    place.port = provider.port;
    if (JSON.stringify(place) !== JSON.stringify(saved)) await savePlace(file, place);
    link = contactLink(provider);
  } catch (error) { await close(); throw error; }
  return Object.freeze({ providerId: provider.providerId, link, getState: provider.getState, running, close,
    /** Starts no new job and resolves once the running one has ended and its requester has had time to take the ending. */
    async drain() {
      draining = true;
      while (running()) await delay(50);
      const until = Date.now() + HANG_UP_MS;
      while (provider.getState().connections > 0 && Date.now() < until) await delay(50);
    } });
}

/**
 * The asking side: the durable jobs of `directory`, reaching providers only through saved contacts. Opening it resumes
 * the jobs an earlier process left unsettled.
 */
export async function openPairedJobs({ directory, models, engineService = null, RTCPeerConnectionImpl,
  registry = createPackOperationRegistry(), onError = () => {} }) {
  const durable = await openDurablePackJobs({ directory, models, registry, engineService, onError,
    paired: { RTCPeerConnectionImpl } });
  const { contacts, currentAdvert, jobs } = durable;
  return Object.freeze({ ...durable,
    /** Saves the provider a link names once it has answered there with an advert it signed; until then nothing is written. */
    async pair(link, { signal } = {}) {
      const contact = parseContactLink(link, { path: DIRECT_JOBS_PATH, command: 'reploid jobs provide' });
      try { await currentAdvert({ providerId: contact.providerId, contact, signal }); }
      catch (error) {
        signal?.throwIfAborted();
        throw new Error(`That computer ${error.status ? 'refused' : 'did not answer at its address'}: ${error.message}`, { cause: error });
      }
      signal?.throwIfAborted();
      return contacts.save(contact);
    },
    /**
     * Signs and sends one job. `input` is readable by the provider: the caller has agreed to that. With a `reference`
     * answer the result is accepted by `comparison` ({ rule, ... }) with it; without one, only as what this provider
     * says it executed, which the acceptance policy allows for some operations and refuses for the others.
     */
    async submit(subject, { requestId, providerId, model, input, options, reference = null, comparison = null, signal }) {
      const { requestLimits, requestResources } = config.operationNetwork;
      const { dopplerOperation: operation } = registry[model.executablePack.requiredOperation].definition;
      if (reference === null && !config.peerJobs.acceptance.modes.execution.operations.includes(operation.name)) {
        throw new TypeError(`${operation.name} jobs are accepted only by comparison: give a reference answer and a comparison rule`);
      }
      const comparisonPolicy = reference === null ? null : { ...comparison, schema: 'poolday.operation-comparison/v1', operation,
        referenceDigest: await hashDopplerEvidence(reference) };
      const advert = await currentAdvert({ providerId, signal });
      signal?.throwIfAborted();
      return jobs.submit(subject, { requestId, request: { advert, model, input, options, resources: requestResources,
        limits: { ...requestLimits, deadlineAt: Date.now() + requestLimits.maxJobMs }, comparisonPolicy, reference,
        acceptanceMode: reference === null ? 'execution' : 'reference',
        consent: { schema: 'reploid.peer.public_operation_consent/v1', publicInput: true, providerIds: [providerId] } } });
    }
  });
}
