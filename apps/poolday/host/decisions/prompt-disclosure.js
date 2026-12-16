/**
 * Who can read the prompt: the one source of that sentence for every place the page states it. A place passes what
 * it knows (where the request runs, who it is named to, the model's kind) and its `site`; the case is decided here in
 * one order, and the wording is the one that site shows for that case.
 *
 * Several sites state the same case in different words today. Each keeps its own wording in WORDING below, so this
 * module changes no visible text; picking one wording per case is the owner's decision
 * (tests/unit/prompt-disclosure.test.js pins every wording, site by site).
 */
import { EXECUTION_BACKENDS } from '../../../../shared/vendor/reploid/chat/execution-policy.js';
import { PROTECTION_DISPLAY, SPLIT_DISPLAY, splitReadersLine } from '../../../../shared/vendor/reploid/inference/protections.js';

/**
 * Where each wording is shown:
 * - `composer` and `audience`: the full explanation and short label of the composer's privacy control;
 * - `sheet`: the line of the "Answer on" sheet;
 * - `outcome`: the sheet's sentence beside the chosen model;
 * - `invite`: the notice of a host invite link;
 * - `protection`: the Standard row of "Who can read it?";
 * - `preset`: the note under "Who can read it?";
 * - `route`: the This computer row of "Where it runs";
 * - `own-devices`: why "Only your computers" is off on This computer;
 * - `split-note`: the note of a route in stages in "Who can read it?";
 * - `alternative`: an offer of another route beside the composer, when the chosen one cannot answer.
 */
export const DISCLOSURE_SITES = Object.freeze(['composer', 'audience', 'sheet', 'outcome', 'invite', 'protection', 'preset', 'route', 'own-devices', 'split-note', 'alternative']);

const METADATA_WORDS = { 'model-id': 'model identity', timing: 'timing', length: 'message sizes', 'access-patterns': 'access patterns' };
const sentence = items => items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
// A plaintext executor reads the content, so it also sees access patterns; the rest can reach the carriers too.
const NETWORK_METADATA = EXECUTION_BACKENDS['doppler-plaintext/v1'].metadata.filter(item => item !== 'access-patterns')
  .map(item => METADATA_WORDS[item] || item);

const NOTHING_LEAVES = 'Nothing leaves this computer.';
const ANSWERING = 'The answering computer can read your prompt.';
const pinnedOr = fallback => ({ reader }) => reader ? `${reader} can read your prompt.` : fallback;
const STAGES = 'Computers on this route can read the input for their own stages.';
const sendingTo = ({ operator }) => `Sending to ${operator}. Its operator can read your prompt.`;
const BLOCKED_SHEET = 'Nothing leaves this computer unless you choose Use contributors.';

/** Each case's wording, by site. A function receives the facts the site passed. */
const WORDING = Object.freeze({
  'unavailable-mode': { composer: 'The required computation mode is unavailable.', audience: 'Unavailable' },
  local: {
    composer: NOTHING_LEAVES, audience: 'This computer', sheet: NOTHING_LEAVES,
    route: 'This computer runs the whole model. Nothing leaves it.',
    'own-devices': 'This computer runs it; nothing leaves it.',
    alternative: 'Stays on this computer.',
    preset: 'Only this computer runs the model. Nothing leaves it.'
  },
  'own-devices': {
    preset: ({ desktop }) => `Only this computer and ${desktop} can read your prompt. Relays can see timing and message sizes.`
  },
  operator: {
    composer: sendingTo, audience: ({ invited }) => invited ? 'Invited computer' : 'Your desktop', sheet: sendingTo,
    invite: ({ operator }) => `This runs on ${operator}. Its operator can read your prompt.`,
    outcome: ({ operator }) => `Only ${operator} may read your messages. Choose a model it runs.`,
    alternative: ({ operator }) => `The operator of ${operator} can read this conversation.`
  },
  blocked: {
    sheet: BLOCKED_SHEET,
    outcome: 'Only your computers can read this chat. Switch to Contributors to let another computer answer.'
  },
  'blocked-pool': {
    sheet: BLOCKED_SHEET,
    outcome: 'Only your computers can read this chat. Switch to your private pool to let it answer.'
  },
  named: { audience: 'Named computers', composer: 'Named computers can read your prompt.' },
  stages: { audience: 'Several computers', composer: STAGES, sheet: STAGES, 'split-note': ({ stageCount }) => splitReadersLine(stageCount) },
  'stages-edges': { 'split-note': SPLIT_DISPLAY['requester-edges'].line },
  'could-read': { audience: 'Shared computer', composer: pinnedOr('A computer on the network could read your prompt.') },
  pool: { audience: 'Private pool', sheet: 'The answering computer in your private pool can read your prompt.' },
  answering: {
    composer: pinnedOr(ANSWERING), audience: 'Shared computer', sheet: ANSWERING,
    outcome: 'The answering computer reads your messages.',
    alternative: 'The operator of the computer that answers can read this conversation.',
    protection: PROTECTION_DISPLAY.plaintext.line,
    preset: `The answering computer can read your prompt. Relays can see ${sentence(NETWORK_METADATA)}.`
  }
});
// A case a site has no wording of its own for is stated as the broader case (the composer names no private pool).
const BROADER = Object.freeze({ pool: 'answering' });

/** The case, decided in the order every site decides it: the first fact that holds names who can read the prompt. */
export function disclosureCase({ computation = 'plaintext', local = false, desktop = null, operator = null, blocked = false,
  named = false, stages = false, edges = false, usable = true, pool = false } = {}) {
  if (computation !== 'plaintext') return 'unavailable-mode';
  if (local) return 'local';
  if (desktop) return 'own-devices';
  if (operator) return 'operator';
  if (blocked) return pool ? 'blocked-pool' : 'blocked';
  if (named) return 'named';
  if (stages) return edges ? 'stages-edges' : 'stages';
  if (!usable) return 'could-read';
  return pool ? 'pool' : 'answering';
}

/**
 * Whether the prompt stays on this computer ('device') or another computer can read it ('readers'), for the icon a
 * control shows beside the wording. A shield is drawn only for 'device': nothing else here establishes protection.
 */
export function promptExposure(facts) {
  const name = disclosureCase(facts);
  return name === 'local' || name === 'unavailable-mode' ? 'device' : 'readers';
}

/**
 * The sentence `site` shows for these facts.
 * @param {{ site: string, computation?: string, local?: boolean, desktop?: string|null, operator?: string|null,
 *   reader?: string, invited?: boolean, blocked?: boolean, named?: boolean, stages?: boolean, edges?: boolean, stageCount?: number, usable?: boolean, pool?: boolean }} facts
 */
export function promptDisclosure({ site, ...facts }) {
  if (!DISCLOSURE_SITES.includes(site)) throw new Error(`Unknown disclosure site: ${site}`);
  let name = disclosureCase(facts);
  while (WORDING[name][site] === undefined && BROADER[name]) name = BROADER[name];
  const wording = WORDING[name][site];
  if (wording === undefined) throw new Error(`The ${site} states no disclosure for ${name}`);
  return typeof wording === 'function' ? wording(facts) : wording;
}

/** Every case and the wording each site gives it: the table the owner picks one wording per case from. */
export const DISCLOSURE_WORDING = WORDING;
