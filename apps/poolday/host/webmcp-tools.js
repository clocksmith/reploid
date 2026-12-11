/**
 * The one tool replo.id offers a browser's WebMCP agent: `list_ready_models`, read-only.
 * It reports which models the page could send a request to now (decisions/ready-models.js) and nothing
 * else. It sends no prompt, starts no download, changes no choice and reads no conversation.
 * A tool that asks a model is deliberately absent: the answering computer can read a prompt, and
 * what an agent may send on a person's behalf is not decided.
 *
 * WebMCP is a Chrome origin trial (https://webmachinelearning.github.io/webmcp/); where the browser
 * has no `document.modelContext`, registration does nothing.
 */
import { projectReadyModels } from './decisions/ready-models.js';

export const READY_MODELS_TOOL = 'list_ready_models';

const DESCRIPTION = 'Lists the AI models this replo.id page can send a request to right now: models a public '
  + 'computer reports ready, and models stored on this computer. Read-only. Takes no input. Returns JSON '
  + '{ discovery, models: [{ id, name, where }] }; "where" holds "public-network", "this-device" or both. '
  + 'While discovery is "searching" the list can still grow.';

const modelContextOf = scope => scope?.document?.modelContext ?? scope?.navigator?.modelContext ?? null;

/**
 * Registers the tool for `session` (the host's chat session) and returns a function that removes it.
 * Never throws: a browser that refuses the registration leaves the page as it was.
 */
export function registerReadyModelsTool(session, { scope = globalThis, modelContext = modelContextOf(scope) } = {}) {
  if (typeof session?.getState !== 'function' || typeof modelContext?.registerTool !== 'function') return () => {};
  const controller = new AbortController();
  try {
    const registered = modelContext.registerTool({
      name: READY_MODELS_TOOL,
      title: 'List ready models',
      description: DESCRIPTION,
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: true },
      execute: async () => JSON.stringify(projectReadyModels(session.getState())),
    }, { signal: controller.signal });
    // Registration settles later; a refusal (a duplicate name, a policy) is not the page's failure.
    Promise.resolve(registered).catch(() => {});
  } catch {
    return () => {};
  }
  return () => {
    controller.abort();
    // Browsers from before the registration signal removed a tool by name.
    try { modelContext.unregisterTool?.(READY_MODELS_TOOL); } catch { /* already gone */ }
  };
}
