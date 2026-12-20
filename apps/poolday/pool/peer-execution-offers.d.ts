import type { OperationCandidateAssessment, OperationProviderCandidate } from '../../../packages/reploid/src/contracts/pool/peer-planning.js';
import type { WorkRequirements } from '../../../packages/reploid/src/contracts/pool/peer-capabilities.js';
export declare function assessExecutionOffers(rows: OperationCandidateAssessment[], providers: Map<string, OperationProviderCandidate>, requirements: WorkRequirements): Promise<OperationCandidateAssessment[]>;
