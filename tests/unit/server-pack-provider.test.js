// @vitest-environment node
// The Node server form on both sides of a durable Pack job: openDurablePackProvider (server/jobs/provider.js) provides
// in an in-memory peer room and openDurablePackJobs (compose.js) requests, over raw native WebRTC (@roamhq/wrtc) passed
// in explicitly, as a server entry does, with no global RTCPeerConnection, so no browser host or Poolday code is involved.
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import wrtc from '@roamhq/wrtc';
import config from '../../shared/pool/pool-config.json' with { type: 'json' };
import { openDurablePackProvider } from '../../server/jobs/provider.js';
import { openDurablePackJobs } from '../../server/jobs/compose.js';
import { createPackOperationRegistry } from '../../shared/pool/pack-operation-adapters.js';
import { createInMemoryPeerRoomBusNetwork } from '../../shared/pool/peer-rendezvous.js';
import { operationFixture, operationCapabilities, operationResources } from '../fixtures/peer-pack-operation.js';

const RTC = wrtc.RTCPeerConnection ?? wrtc.default?.RTCPeerConnection;
const until = async (check, label, ms = 20000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 20)); }
  throw new Error(`${label} did not settle`);
};
const closers = [];
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); });
const tempDir = async (name) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), `reploid-${name}-`));
  closers.push(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
};

describe('a Node server provides durable Pack jobs (server/jobs/provider.js)', () => {
  it('refuses a room it cannot signal in or connect from', async () => {
    const directory = await tempDir('provider-refuse');
    const base = { directory, models: [], executor: {}, observeCapabilities: () => ({}), authorize: () => true };
    await expect(openDurablePackProvider({ ...base, room: { rtcConfig: {} } })).rejects.toThrow('room it signals in');
    await expect(openDurablePackProvider({ ...base, room: { roomId: 'r', rtcConfig: {} } })).rejects.toThrow('sdk or a roomBusFactory');
    expect(typeof globalThis.RTCPeerConnection).not.toBe('function');
    await expect(openDurablePackProvider({ ...base, room: { roomId: 'r', roomBusFactory: () => ({}), rtcConfig: {} } }))
      .rejects.toThrow('native WebRTC');
    await expect(openDurablePackProvider({ ...base, room: { roomId: 'r', roomBusFactory: () => ({}), RTCPeerConnectionImpl: RTC } }))
      .rejects.toThrow('RTC configuration');
    // A provider refused before it opens its state leaves no identity or journal behind.
    expect(await fs.readdir(directory)).toEqual([]);
    // One refused after opening it closes the journal again: the same directory opens a working provider next.
    const room = { roomId: 'r', roomBusFactory: () => ({}), rtcConfig: {}, RTCPeerConnectionImpl: RTC };
    await expect(openDurablePackProvider({ ...base, observeCapabilities: null, room })).rejects.toThrow('explicit observations');
    const reopened = await openDurablePackProvider({ ...base, room });
    await reopened.close();
  });

  it('answers a server requester in its room, and signs as the same peer after a restart', async () => {
    const registry = createPackOperationRegistry();
    const f = await operationFixture('generate', registry);
    const network = createInMemoryPeerRoomBusNetwork(), roomId = 'room-server-provider', rtcConfig = { iceServers: [] };
    const room = { roomId, roomBusFactory: options => network.createBus(options), rtcConfig, RTCPeerConnectionImpl: RTC };
    const providerDir = await tempDir('provider'), requesterDir = await tempDir('requester');
    const errors = [];
    const open = () => openDurablePackProvider({ directory: providerDir, room, models: [f.model], executor: f.executor,
      observeCapabilities: () => operationCapabilities(f.model), authorize: () => true,
      onError: error => errors.push(`provider: ${error.message}`) });
    let provider = await open();
    await provider.start();
    closers.push(() => provider.close());

    const requester = await openDurablePackJobs({ directory: requesterDir, room, models: [f.model], registry,
      onError: error => errors.push(`requester: ${error.message}`) });
    closers.push(() => requester.close());
    const advert = await requester.currentAdvert({ providerId: provider.providerId });
    const limits = { ...config.operationNetwork.requestLimits, deadlineAt: Date.now() + 60000 };
    const submitted = await requester.jobs.submit('caller-1', { requestId: 'r1', request: { advert, model: f.model, input: f.input,
      options: f.options, limits, resources: operationResources, comparisonPolicy: f.policy, reference: f.output,
      consent: { schema: 'reploid.peer.public_operation_consent/v1', publicInput: true, providerIds: [provider.providerId] } } });
    await until(async () => (await requester.jobs.read('caller-1', { jobId: submitted.jobId })).state === 'completed', 'completion');
    expect((await requester.jobs.read('caller-1', { jobId: submitted.jobId })).result.output).toEqual(f.output);
    expect(f.calls()).toBe(1);

    const first = provider.providerId;
    await provider.close();
    provider = await open();
    expect(provider.providerId).toBe(first);
    expect(errors).toEqual([]);
  }, 60000);
});
