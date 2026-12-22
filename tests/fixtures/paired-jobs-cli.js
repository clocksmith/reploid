/**
 * `reploid jobs` as shipped (server/jobs/jobs-command.js), with a synthetic signed model in place of a real one: no
 * download, no engine and no GPU. Everything else is the production composition. Takes the command's own arguments:
 *
 *   node tests/fixtures/paired-jobs-cli.js provide --state DIR --allow REQUESTER_ID
 *
 * With REPLOID_PROVIDER_HOLD=FILE the provider holds each job after its first update until FILE exists or the job is
 * told to stop. REPLOID_OPERATION names the synthetic model's operation (default generate). It reports on stderr each
 * execution that starts and how it ended (completed or stopped).
 *
 * With REPLOID_EGRESS_ONLY=ORIGIN every fetch outside that origin (none: every fetch) is refused, and stderr also reports
 * each refused request, each connection this process creates and each kind of address it gathers. This guards fetch
 * only: a run that claims no public traffic also needs its sockets observed or blocked outside the process.
 */
import { existsSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import wrtc from '@roamhq/wrtc';
import { runJobsCommand } from '../../server/jobs/jobs-command.js';
import { operationFixture } from './peer-pack-operation.js';

const hold = process.env.REPLOID_PROVIDER_HOLD;
const f = await operationFixture(process.env.REPLOID_OPERATION || 'generate');
const log = execution => console.error(JSON.stringify({ execution }));
const only = process.env.REPLOID_EGRESS_ONLY;
let PeerConnection = wrtc.RTCPeerConnection;
if (only !== undefined) {
  const report = entry => console.error(JSON.stringify(entry)), kinds = new Set(), fetchAllowed = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const { origin } = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (origin === only) return fetchAllowed(input, { ...init, redirect: 'error' });
    report({ refusedRequest: origin });
    return Promise.reject(new Error(`egress refused: ${origin}`));
  };
  PeerConnection = class extends wrtc.RTCPeerConnection {
    constructor(...args) {
      super(...args);
      report({ connection: 'created' });
      this.addEventListener('icecandidate', ({ candidate }) => {
        const kind = / typ (\w+)/.exec(candidate?.candidate || '')?.[1];
        if (kind && !kinds.has(kind)) { kinds.add(kind); report({ address: kind }); }
      });
    }
  };
}
let stop = null; // the running job's signal
f.alter(events => (async function* () {
  let ended = 'stopped';
  log('started');
  try {
    yield events[0];
    while (hold && !existsSync(hold)) { stop.throwIfAborted(); await delay(20); }
    yield* events.slice(1);
    ended = 'completed';
  } finally { log(ended); }
})());
process.exitCode = await runJobsCommand(process.argv.slice(2), { host: {
  models: async () => [f.model],
  assertRunsHere() {},
  peerConnection: async () => PeerConnection,
  engineService: async () => null,
  executor: async () => ({ close: async () => {}, executor: { ...f.executor,
    run(options) { if (!f.executor.getState().active) stop = options.signal; return f.executor.run(options); } } })
} });
