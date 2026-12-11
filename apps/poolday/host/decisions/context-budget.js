/**
 * How much of a model's context the next Send would use, before it is sent. Pure: the session supplies the messages
 * Send would dispatch (chat/workspace.js composeSendMessages), the catalog entry, and an exact local measurement when
 * this computer's loaded session would answer. Everything else is a labelled estimate; the answering computer still
 * makes the final check and nothing here is ever sent anywhere.
 */
import chatBudget from '../../../../shared/config/chat-execution-policy.json' with { type: 'json' };

const positive = value => Number.isSafeInteger(value) && value > 0;
// Rough tokens per character and chat-template tokens per message, used only until this conversation has a measured
// answer to calibrate from. Deliberately on the high side so an estimate warns early rather than late.
const DEFAULT_TOKENS_PER_CHARACTER = 0.3;
const TEMPLATE_TOKENS_PER_MESSAGE = 8;
// Used plus reserved output at or above this share of the limit is shown as near the limit.
const NEAR_SHARE = 0.85;

const characters = messages => messages.reduce((total, message) => total + String(message?.content ?? '').length, 0);

/** The smallest sequence limit the catalog entry declares: generation, KV cache and advertised context. */
export function catalogContextLimit(model) {
  const declared = [model?.generation?.maxSeqLen, model?.loadOptions?.runtimeConfig?.inference?.kvcache?.maxSeqLen, model?.contextLength]
    .filter(positive);
  return declared.length ? Math.min(...declared) : null;
}

/**
 * Tokens per character for this model, from the latest completed answer in this thread with a reported prompt count
 * and its saved request, or null when there is none.
 */
export function calibrationOf(thread, model) {
  for (const attempt of [...(thread?.attempts || [])].reverse()) {
    const prompt = attempt.execution?.completion?.promptTokenCount, messages = attempt.request?.messages;
    if (attempt.status !== 'completed' || !positive(prompt) || !Array.isArray(messages) || !messages.length) continue;
    if (attempt.execution?.modelIdentity && model?.identity && attempt.execution.modelIdentity !== model.identity) continue;
    const chars = characters(messages);
    const content = prompt - TEMPLATE_TOKENS_PER_MESSAGE * messages.length;
    if (chars > 0 && content > 0) return content / chars;
  }
  return null;
}

/** An estimated prompt token count: characters at the calibrated (or default) rate plus template tokens per message. */
export function estimatePromptTokens(messages, tokensPerCharacter = null) {
  const rate = Number.isFinite(tokensPerCharacter) && tokensPerCharacter > 0 ? tokensPerCharacter : DEFAULT_TOKENS_PER_CHARACTER;
  return Math.ceil(characters(messages) * rate) + TEMPLATE_TOKENS_PER_MESSAGE * messages.length;
}

const format = value => value.toLocaleString('en-US');

/**
 * The context preview for one draft.
 * - `measured`: `{ promptTokens, limit, outputTokens, outputShrinks }` from the loaded local session, or null.
 * - `route`: 'local' | 'remote' | 'split' | 'fleet' — where execute() would send it.
 * - `outputPolicy`: this deployment's `{ defaultOutputTokens, maxOutputTokens }`.
 * - `searched`: search results are added at dispatch and cannot be counted here.
 */
export function projectContextBudget({ messages, model, measured = null, route = 'remote', calibration = null, outputPolicy = chatBudget, searched = false }) {
  const name = model?.name || model?.id || 'This model';
  if (measured && positive(measured.promptTokens) && positive(measured.limit)) {
    return budget({ basis: 'exact', name, prompt: measured.promptTokens, limit: measured.limit,
      output: positive(measured.outputTokens) ? measured.outputTokens : 1, shrinks: measured.outputShrinks === true, searched, route });
  }
  const limit = catalogContextLimit(model);
  if (!limit || !Array.isArray(messages)) {
    return { basis: 'unavailable', state: 'unknown', promptTokens: null, outputTokens: null, replyTokens: null, limit: null, percent: null, text: '',
      detail: `${name} does not declare a context limit, so this message cannot be checked here. The computer that answers checks it.`,
      carryForward: false };
  }
  const configured = model?.partition || model?.fleet ? model?.generation?.maxTokens : outputPolicy?.defaultOutputTokens;
  const output = Math.min(positive(configured) ? configured : 1, limit);
  return budget({ basis: 'estimate', name, prompt: estimatePromptTokens(messages, calibration), limit, output,
    shrinks: route === 'remote' || (!model?.partition && !model?.fleet), calibrated: calibration !== null, searched, route });
}

function fitState(prompt, output, limit, shrinks) {
  // Over: the prompt alone fills the limit, or a whole output budget that cannot shrink does not fit.
  if (prompt >= limit || (!shrinks && prompt + output > limit)) return 'over';
  return prompt + output > limit || prompt + output >= NEAR_SHARE * limit ? 'near' : 'ok';
}

function basisSentence({ basis, name, calibrated, route }) {
  if (basis === 'exact') return `Counted on this computer with ${name}'s chat template.`;
  const source = calibrated ? "Estimated from this conversation's last measured answer" : 'Estimated from message length';
  if (route === 'local') return `${source}${calibrated ? '' : ' until the model is loaded'}.`;
  return `${source}; the computer that answers makes the final check.`;
}

function fitSentence({ state, basis, name, prompt, output, limit, shrinks }) {
  const context = `${name}'s ${format(limit)}-token context`;
  if (state === 'ok') return `Fits ${context}.`;
  if (state === 'near') return shrinks && prompt + output > limit ? `Near ${name}'s limit: the answer may be cut short.` : `Near ${context}.`;
  const room = shrinks ? 'room for an answer' : 'the answer it reserves';
  if (basis === 'exact' || prompt >= limit) return `This message does not fit ${context} with ${room}.`;
  return `This message likely does not fit ${context} with ${room}.`;
}

function budget({ basis, name, prompt, limit, output, shrinks, calibrated = false, searched, route }) {
  const state = fitState(prompt, output, limit, shrinks);
  const text = `${basis === 'exact' ? '' : '≈ '}${format(prompt)} of ${format(limit)} tokens`;
  const replyTokens = state === 'over' ? 0 : Math.min(output, limit - prompt);
  const reserve = shrinks && replyTokens < output
    ? `The answer budget shrinks from ${format(output)} tokens to fit the available context.`
    : `The answer budget is ${format(output)} tokens.`;
  const detail = [fitSentence({ state, basis, name, prompt, output, limit, shrinks }), reserve, basisSentence({ basis, name, calibrated, route }),
    ...(searched ? ['Search results are added after Send and are not counted.'] : [])].join(' ');
  return { basis, state, promptTokens: prompt, outputTokens: output, replyTokens, limit, percent: Math.min(100, Math.round(prompt / limit * 100)),
    text, detail, carryForward: state !== 'ok' };
}
