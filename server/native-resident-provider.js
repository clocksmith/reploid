/** Native composition uses the same resident owner with an explicit disk-storage lifetime. */
import { createResidentExecution } from '../shared/vendor/reploid/adapters/resident-execution.js';
import answerBudget from '../apps/poolday/config/chat-execution-policy.json' with { type: 'json' };
import { openScopedModelProvider } from '../shared/infrastructure/scoped-model-provider.js';

export function createNativeResidentProvider({ providerPolicy, ...options }) {
  return createResidentExecution({ ...options,
    openProvider: selected => openScopedModelProvider({ ...selected, providerPolicy, answerBudget }),
    acquireStorage: async () => () => {} });
}
