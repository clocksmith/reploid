/** Native composition uses the same resident owner with an explicit disk-storage lifetime. */
import { createResidentExecution } from '../shared/vendor/reploid/adapters/resident-execution.js';
import answerBudget from '../shared/config/chat-execution-policy.json' with { type: 'json' };
import { openScopedModelProvider } from '../shared/infrastructure/scoped-model-provider.js';

export function createNativeResidentProvider({ providerPolicy, ...options }) {
  return createResidentExecution({ ...options,
    openProvider: selected => openScopedModelProvider({ ...selected, providerPolicy, answerBudget, retainGovernedAdapter: options.retainGovernedAdapter === true }),
    acquireStorage: async () => () => {} });
}
