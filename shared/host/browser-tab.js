/**
 * Reploid as a browser tab, for any app (intent.json, "Browser tab host"): it joins the network, asks, and, as the person
 * chose (network-choices.js), answers for others, shares model files and introduces computers. It loads no app: the
 * ownership inventory counts every file this entry reaches as shared, and shared files load only shared files.
 *
 *   const tab = openBrowserTab({ storage: localStorage });
 *   const plan = await tab.inference.prepare(...);   // the client API, @reploid/core/inference
 *
 * `network` is the connection itself (work-swarm.js), for an app that shows computers, sharing and earning.
 * A page that only asks needs less: @reploid/core/inference/network.
 */
import { LOCAL_DOPPLER_MODELS } from '../config/doppler-local-models.js';
import { engine } from '../engine/browser.js';
import { createHeldModels } from './held-models.js';
import { createTabInference } from './tab-inference.js';
import { createWorkSwarm } from './work-swarm.js';

export { NETWORK_CHOICES, readNetworkChoice } from './network-choices.js';

/**
 * `models()` lists the whole models this tab may name, `held` the ones it already stores; every other option is
 * createWorkSwarm's. `inference` answers on this computer when it holds the model, and otherwise on the network.
 * `localExecution: false` makes it ask other computers only, and then it never looks at stored models; a browser without
 * WebGPU starts that way.
 */
export function openBrowserTab({ models = () => LOCAL_DOPPLER_MODELS, service = engine.wholeModel(), localExecution = Boolean(globalThis.navigator?.gpu),
  held = null, ...options }) {
  const network = createWorkSwarm({ ...options, service });
  const { partitions } = network;
  let tab = null;
  return Object.freeze({ network,
    /** Opened on first use: an app that runs its own conversations on `network` never holds a second, idle one. */
    get inference() {
      tab ??= createTabInference({ swarm: network, partitions, service, localExecution, models: models(),
        held: held ?? (localExecution ? createHeldModels({ models, ...(options.eventTarget ? { eventTarget: options.eventTarget } : {}) }) : null),
        getModels: () => [...models(), ...(partitions?.getModels?.() || [])] });
      return tab.inference;
    },
    async close() { try { await tab?.close(); } finally { await network.close(); } } });
}
