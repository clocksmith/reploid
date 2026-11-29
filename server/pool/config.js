/** @fileoverview Server additions to the shared Poolday configuration. */
import browserConfig from '../../shared/pool/config.js';
import { hashJson } from './hash.js';

export {
  POOL_CONFIG,
  POOL_CONFIG_VERSION,
  POLICY_IDS,
  LAUNCH_MODEL,
  MODEL_CATALOG,
  DETERMINISTIC_GENERATION_CONFIG,
  BROWSER_RUNTIME_CONFIG,
  LAUNCH_POLICIES as POLICIES,
  DETERMINISM_PROFILES,
  RING_PHASE_PROTOCOLS,
  PROVIDER_ADMISSION_POLICIES,
  STATE_MODES,
  getPoolConfig,
  getPolicy,
  listPolicies,
  getTrustTier,
  getActiveTransportMode,
  getDeterminismProfile,
  getRingPhaseProtocol,
  getProviderAdmissionPolicy,
  getStateMode,
  getLedgerReasons,
  effectiveTrustTierForRingSize,
  quorumForRingSize,
  validatePoolConfig
} from '../../shared/pool/config.js';

const { FASTEST_RECEIPT_POLICY_ID, LAUNCH_POLICIES: POLICIES, ...sharedConfig } = browserConfig;
export const POOL_CONFIG_HASH = hashJson(sharedConfig.POOL_CONFIG);
export default { ...sharedConfig, POOL_CONFIG_HASH, POLICIES };
