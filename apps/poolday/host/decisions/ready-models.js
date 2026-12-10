/**
 * The models this page could send a request to right now, as plain data for a caller outside the page
 * (the WebMCP tool in host/webmcp-tools.js). It reads the same session state the model picker reads and
 * applies the picker's own checks, so the list never says more than the page shows.
 *
 * Left out on purpose: private computers and their models, split routes, computer ids and names,
 * conversations, and anything that is busy, loading or only downloadable. Pure: no DOM, no session calls.
 */
import { storedHere } from './model-state.js';

/** Why the list may be empty or incomplete: discovery is still running, was interrupted, or has reported. */
const DISCOVERY = Object.freeze({ searching: 'searching', observed: 'observed', interrupted: 'interrupted', paused: 'paused' });

const wholePublicModel = model => !!model && !model.fleet && !model.partition && !model.adapters?.length;

function readyEntry(model) {
  if (!wholePublicModel(model) || typeof model.id !== 'string') return null;
  const where = [];
  if (model.networkAvailability === 'ready') where.push('public-network');
  if (storedHere(model)) where.push('this-device');
  if (!where.length) return null;
  return { id: model.id, name: typeof model.name === 'string' && model.name ? model.name : model.id, where };
}

/**
 * `where` lists each place the model is ready: `public-network` (a public computer reports it ready to
 * answer) and `this-device` (its files are stored here; it loads on Send). `discovery` is `unknown`
 * when the session has not reported a phase.
 */
export function projectReadyModels(state) {
  const seen = new Set(), models = [];
  for (const model of state?.models || []) {
    const entry = readyEntry(model);
    if (!entry) continue;
    const key = JSON.stringify([model.id, model.identity ?? null]);
    if (seen.has(key)) continue;
    seen.add(key);
    models.push(entry);
  }
  return { discovery: DISCOVERY[state?.discoveryPhase] || 'unknown', models };
}
