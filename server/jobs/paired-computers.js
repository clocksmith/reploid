/**
 * @fileoverview Durable signed jobs between two computers that were paired, with no coordinator and no hosted service:
 * what `reploid jobs` (jobs-command.js) runs on each side. The providing computer serves its own peer room
 * (server/pool/direct-room.js) at a saved address and answers there; the asking computer keeps that address as a contact
 * (contacts.js) and reaches the provider only through it. Connections use the computers' own addresses, with no STUN or
 * TURN server, so both must be on one LAN or owned overlay network.
 *
 * A pairing goes both ways. The asking computer saves the provider's link; the providing computer names the requester
 * ids it answers, and opens no connection for any other. The room itself takes messages from anyone who can reach its
 * address, as every room relay does: what is checked is the signature on each message.
 */
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import config from '../../shared/pool/pool-config.json' with { type: 'json' };
import { hashDopplerEvidence } from '../../shared/pool/executable-pack.js';
import { createPackOperationRegistry } from '../../shared/pool/pack-operation-adapters.js';
import { packPeerModel } from '../../shared/pool/peer-pack-job.js';
import { createPeerRoomBusFactory } from '../../shared/pool/peer-rendezvous.js';
import { createPoolSdk } from '../../shared/pool/sdk.js';
import { readOwnFile } from '../fleet/computer-identity.js';
import { DIRECT_RTC_CONFIG } from '../native-rtc-auto.js';
import { openDirectRoom } from '../pool/direct-room.js';
import { openDurablePackJobs } from './compose.js';
import { openDurablePackProvider } from './provider.js';
import { holdProviderDirectory } from './provider-hold.js';

const ROOM_SCHEMA = 'reploid.paired-room/v1';
const KEY_ID = /^sha256:[0-9a-f]{64}$/;
const ROOM_LINK = /^\/pool\/peer\/rooms\/([A-Za-z0-9][A-Za-z0-9_.:-]{0,127})$/;
// A drained provider waits this long for its last requester to take the ending and hang up.
const HANG_UP_MS = 5000;
const pairedRtcConfig = () => ({ ...structuredClone(DIRECT_RTC_CONFIG), iceServers: [] });

export const isKeyId = value => typeof value === 'string' && KEY_ID.test(value);

/** One provider's contact as a single word: its room's address, then its key id. */
export const contactLink = ({ relayBaseUrl, roomId, providerId }) => `${relayBaseUrl}/peer/rooms/${roomId}#${providerId}`;

/** The contact a link names; throws on anything else. */
export function parseContactLink(link) {
  const url = URL.canParse(link) ? new URL(link) : null;
  const room = ROOM_LINK.exec(url?.pathname ?? '')?.[1];
  const providerId = url?.hash.slice(1);
  if (!room || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || !isKeyId(providerId)) {
    throw new Error('Expected the link that reploid jobs provide printed');
  }
  return { providerId, relayBaseUrl: `${url.origin}/pool`, roomId: room };
}

/** The room this provider served before, or a new one. Its address must outlive a restart: paired computers saved it. */
async function savedRoom(file) {
  try {
    const room = JSON.parse(await readOwnFile(file));
    if (room?.schema !== ROOM_SCHEMA || !Number.isSafeInteger(room.port) || typeof room.host !== 'string' || typeof room.roomId !== 'string') throw new Error('Invalid paired room file');
    return room;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return { schema: ROOM_SCHEMA, host: '127.0.0.1', port: 0, roomId: `paired-${crypto.randomUUID()}` };
  }
}

async function saveRoom(file, room) {
  const draft = `${file}.${process.pid}.${crypto.randomUUID()}.draft`;
  try {
    await fs.writeFile(draft, JSON.stringify(room), { flag: 'wx', mode: 0o600 });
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

// Every spelling of "every address" that a listener takes, as a URL writes it.
const EVERY_ADDRESS = new Set(['', '0.0.0.0', '[::]', '[::ffff:0:0]']);

/** Throws unless a provider may start with these `requesters` and `host` (undefined: the saved address). */
export function checkProviderTerms({ requesters, host }) {
  if (!requesters?.length || !requesters.every(isKeyId)) throw new TypeError('Name each computer to answer by its requester id, as reploid jobs id prints it there');
  if (host === undefined) return;
  const address = `http://${net.isIPv6(host) ? `[${host}]` : host}`;
  if (!URL.canParse(address) || EVERY_ADDRESS.has(new URL(address).hostname)) throw new TypeError('Name one address the other computer reaches, not every address');
}

/**
 * Offers `model` to the computers in `requesters` and resolves once the first advert is out, with this provider's id and
 * link. `host` and `port` change the saved address; every contact made with the earlier one must then be paired again.
 * `directory` is this provider's alone from before its address is read until everything here has closed.
 */
export async function openPairedProvider({ directory, host, port, model, executor, requesters, RTCPeerConnectionImpl,
  registry = createPackOperationRegistry(), onError = () => {} }) {
  checkProviderTerms({ requesters, host });
  const allowed = new Set(requesters);
  const release = await holdProviderDirectory(directory);
  let relay = null, provider = null, link = null, draining = false;
  const running = () => provider.getState().execution?.active === true;
  const close = async () => { try { await provider?.close(); } finally { try { await relay?.close(); } finally { release(); } } };
  try {
    const file = path.join(directory, 'room.json');
    const saved = await savedRoom(file);
    const room = { ...saved, ...(host === undefined ? {} : { host }), ...(port === undefined ? {} : { port }) };
    relay = await openDirectRoom({ host: room.host, port: room.port });
    room.port = relay.port;
    if (JSON.stringify(room) !== JSON.stringify(saved)) await saveRoom(file, room);
    const sdk = createPoolSdk({ baseUrl: relay.baseUrl, authTokenProvider: async () => null });
    provider = await openDurablePackProvider({ directory, models: [model], executor,
      room: { roomId: room.roomId, roomBusFactory: createPeerRoomBusFactory({ sdk, relay: 'server' }), rtcConfig: pairedRtcConfig(), RTCPeerConnectionImpl },
      observeCapabilities: await describeProvider({ model, registry, executor }),
      admitRequester: peerId => allowed.has(peerId),
      // While draining, the running job goes on and may be asked for again; no other runs beside it, and none after it.
      authorize: job => allowed.has(job.fromPeerId) && (!draining || running()), onError });
    await provider.start();
    link = contactLink({ relayBaseUrl: relay.baseUrl, roomId: room.roomId, providerId: provider.providerId });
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
    room: { rtcConfig: pairedRtcConfig(), RTCPeerConnectionImpl } });
  const { contacts, currentAdvert, jobs } = durable;
  return Object.freeze({ ...durable,
    /** Saves the provider a link names once it has answered there with an advert it signed; until then nothing is written. */
    async pair(link, { signal } = {}) {
      const contact = parseContactLink(link);
      try { await currentAdvert({ providerId: contact.providerId, contact, signal }); }
      catch (error) {
        signal?.throwIfAborted();
        throw new Error(`That computer did not answer at its address: ${error.message}`, { cause: error });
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
