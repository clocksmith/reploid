import { createExecutionPolicy, validateExecutionPolicy, executionRequirementsFor, EXECUTION_BACKENDS } from '../../../../packages/reploid/src/execution/index.js';
import { protectionLabel } from '../../../../packages/reploid/src/inference/index.js';
import { computerLabel, isThisComputer } from './computer-labels.js';
import { executionRouteFor } from '../../host/execution-route.js';
import { promptDisclosure } from '../../host/decisions/prompt-disclosure.js';

/**
 * "Who can read it?" Two separate choices, each a set of inference API requirements the thread sends on every request:
 *  - protection (`execution.protection`): how data is processed. This browser runs plaintext only; every other
 *    protection is listed, not ranked, and disabled with its reason. It is never stored as a weaker one.
 *  - where it runs (`execution.route`): this computer, one computer, several computers, several computers with your computers
 *    at both ends, or let it choose. Each route this chat cannot use is disabled with its reason.
 *  - only your computers: a participants choice, not a route (plaintext named to the desktop this computer paired with).
 */
export const EXECUTION_PRESETS = Object.freeze(['standard', 'own-devices']);
const METADATA_WORDS = { 'model-id': 'model identity', timing: 'timing', length: 'message sizes', 'access-patterns': 'access patterns' };
const words = items => items.map(item => METADATA_WORDS[item] || item);

const requirementsOf = policy => { try { return executionRequirementsFor(policy); } catch { return null; } };

/** The placement preset a stored plaintext policy stands for, given this computer's own paired desktop (if any). */
export function presetForPolicy(policy, ownDevices = []) {
  const requirements = requirementsOf(policy);
  if (!requirements || requirements.protection !== 'plaintext') return null;
  if (requirements.route === 'local') return 'own-devices';
  const { participants } = requirements;
  return participants.kind === 'named' && participants.ids.every(id => ownDevices.includes(id)) ? 'own-devices' : 'standard';
}

/** The plaintext policy a placement preset selects, keeping the current choice when it already satisfies the preset. */
export function policyForPreset(preset, current, ownDevices = []) {
  if (!EXECUTION_PRESETS.includes(preset)) throw new Error('Choose where it runs.');
  if (current && presetForPolicy(current, ownDevices) === preset) return validateExecutionPolicy(current);
  if (preset === 'standard') return createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'open', ids: [] } });
  return ownDevices.length ? createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'named', ids: [...ownDevices] } })
    : createExecutionPolicy();
}

/** What else can be seen, stated before Send. `desktop` is this computer's paired desktop label, if one is paired. */
export function presetDisclosure(preset, { desktop = null } = {}) {
  if (preset === 'standard') return promptDisclosure({ site: 'preset' });
  return desktop ? promptDisclosure({ site: 'preset', desktop }) : promptDisclosure({ site: 'preset', local: true });
}

export function allowsOpenPlaintext(policy) {
  const requirements = requirementsOf(policy);
  return !!requirements && requirements.protection === 'plaintext' && requirements.route !== 'local'
    && requirements.participants.kind === 'open'
    && EXECUTION_BACKENDS['doppler-plaintext/v1'].metadata.every(item => requirements.allowMetadata.includes(item));
}

const ownDevicesOf = context => context?.desktop?.id ? [context.desktop.id] : [];

/** The route this conversation sends now: from its policy, its model and its execution location. */
export const conversationRoute = (privacy, context = {}) => executionRouteFor({ privacy, model: context.model ?? null, executionLocation: context.location ?? 'auto' });

/** The composer chip: the thread's protection label, plus "Your computers" when it runs only on them. */
export function namedPrivacyPreset(privacy, context = {}) {
  let preset = null, requirements = null;
  try { requirements = executionRequirementsFor(validateExecutionPolicy(privacy)); preset = presetForPolicy(privacy, ownDevicesOf(context)); }
  catch { /* An unsupported policy is named as such, never as a preset it is not. */ }
  const protection = protectionLabel(requirements?.protection);
  const label = !protection ? 'Fixed requirements' : preset === 'own-devices' ? `${protection} · Your computers` : protection;
  return { preset, protection: requirements?.protection ?? null, label };
}

const CHECKED_WORDS = { 'content-recipients': 'recipients before sending', 'content-stayed-on-requester-device': 'content stayed on this computer',
  'model-identity': 'model identity', 'adapter-identities': 'adapters', 'stream-matches-answer': 'streamed text' };

/** The computers an answer's supported execution receipt names, or null when it has none. */
function receiptReaders(execution, state) {
  const receipt = execution?.receipt;
  const route = receipt?.route;
  if (receipt?.schema !== 'reploid.execution-receipt/v2' || !route || !Array.isArray(route.participants)
    || !route.participants.every(id => typeof id === 'string' && id.length)) return null;
  const local = route.shape === 'local';
  return { receipt, local, names: local ? ['This computer'] : [...new Set(route.participants.map(id => isThisComputer(state, id) ? 'This computer' : computerLabel(state || {}, id)))] };
}

/**
 * The receipt of an answer as lines for its expandable detail: who could read it, its protection, what was exposed,
 * what this browser checked and what it did not. One line when the answer has no supported receipt.
 */
export function answerReceiptLines(execution, state) {
  const readers = receiptReaders(execution, state);
  if (!readers) return ['No receipt for this answer'];
  const { receipt, names } = readers;
  const checked = [...(receipt.evidence?.privacy?.checks || []), ...(receipt.evidence?.integrity?.checks || [])]
    .map(item => CHECKED_WORDS[item.claim] || item.claim);
  const exposed = words(receipt.disclosure?.metadata?.items || []);
  const protection = protectionLabel(receipt.protection);
  return [`Readable by ${names.join(' · ')}`, protection ? `Protection: ${protection}` : null,
    exposed.length ? `Exposed: ${exposed.join(', ')}` : null,
    `Checked here: ${checked.join(', ') || 'nothing'}`,
    'Not checked: recipient conduct, erasure, correct computation'].filter(Boolean);
}

/** The computers that answered, as the receipt names them (null without a supported receipt). */
export function answerReaders(execution, state) {
  const readers = receiptReaders(execution, state);
  return readers ? { local: readers.local, names: readers.names } : null;
}

/** Summary and detail of an answer's execution receipt: its protection, who could read it, and only what this browser checked. */
export function answerPrivacy(execution, state) {
  const readers = receiptReaders(execution, state);
  if (!readers) return ['Disclosure unrecorded', 'This answer has no supported execution receipt.', 'unrecorded'];
  const { local, names } = readers;
  const summary = `Readable by ${names.length > 1 ? `${names.length} computers` : names[0]}`;
  const [, ...rest] = answerReceiptLines(execution, state);
  const protection = rest[0]?.startsWith('Protection: ') ? [rest.shift()] : [];
  return [summary, [...protection, `Readable by ${names.join(' · ')}`, ...rest].join('. ') + '.', local ? 'device' : 'readers'];
}
