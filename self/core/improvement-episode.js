import { ImprovementEpisodeLedger } from '../../packages/reploid/src/improvement/index.js';
import { ensureIdentityBundle } from '../../shared/identity.js';
import { getCurrentReploidInstanceId } from '../../shared/instance.js';

export * from '../../packages/reploid/src/improvement/index.js';
export default {
  ...ImprovementEpisodeLedger,
  factory: deps => ImprovementEpisodeLedger.factory({
    ...deps,
    getIdentity: deps.getIdentity || (({ cryptoApi }) => ensureIdentityBundle({
      instanceId: getCurrentReploidInstanceId() || 'default', cryptoApi
    }))
  })
};
