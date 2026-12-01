import type { RouteAttemptBinding } from '../contracts/partition.js';
import type { AttemptEvidenceSigner, ParticipantPublicJwk, VerifiedRecord } from './records.js';

export const UNFINISHED_ANSWER_TERMS: 'reploid.unfinished-answer/provider-loss-free/v1';
export const UNFINISHED_ANSWER_TERMS_V2: 'reploid.unfinished-answer/acknowledged-prefix-provider-relief/v1';
export const UNFINISHED_ANSWER_TERMS_V3: 'reploid.unfinished-answer/acknowledged-prefix-failed-stage-forfeits/v1';
export const SETTLEMENT_TERMS_SCHEMA: 'reploid.settlement-terms/v1';
export const SETTLEMENT_ACCEPTANCE_SCHEMA: 'reploid.settlement-acceptance/v1';
export const SETTLEMENT_STOP_SCHEMA: 'reploid.settlement-stop/v1';
export const SETTLEMENT_FAULT_SCHEMA: 'reploid.settlement-stage-fault/v1';
export const WHOLE_MODEL_TERMS_MODE: 'whole-model';

type Signed<Body> = Body & { publicJwk: ParticipantPublicJwk; signature: string };
export interface SettlementTermsBody {
  schema: 'reploid.settlement-terms/v1'; reservationId: string; attemptId: string; routeHash: string; requesterId: string;
  policyDigest: string; unit: string; creditsPerOutputToken: number; maxOutputTokens: number; maximum: number;
  shares: Array<{ partitionIndex: number; participantId: string; weight: number }>;
  unfinishedTerms: string | null;
  /** Absent only in terms signed before terms carried K. */
  maxUnacknowledgedOutputs?: number;
  notBefore: string; deadline: string; releaseWindowMs: number; signedAt: string;
  debitAccount?: string; mode?: 'whole-model';
}
export interface SettlementAcceptanceBody {
  schema: 'reploid.settlement-acceptance/v1'; termsDigest: string; reservationId: string; attemptId: string; participantId: string;
  partitionIndex: number; signedAt: string; payoutAccount?: string;
}
export interface SettlementStopBody {
  schema: 'reploid.settlement-stop/v1'; reservationId: string; attemptId: string; requesterId: string; acknowledged: number; signedAt: string;
}
export interface SettlementFaultBody {
  schema: 'reploid.settlement-stage-fault/v1'; reservationId: string; attemptId: string; routeHash: string; partitionIndex: number;
  participantId: string; signedAt: string;
}
export type SettlementTerms = Signed<SettlementTermsBody>;
export type SettlementAcceptance = Signed<SettlementAcceptanceBody>;
export type SettlementStop = Signed<SettlementStopBody>;
export type SettlementFault = Signed<SettlementFaultBody>;
/** The public credit policy the terms price; its digest covers every member. */
export type SettlementPolicy = Record<string, unknown>;

export function policyDigest(policy: SettlementPolicy): Promise<string>;
export function termsDigest(body: SettlementTermsBody): Promise<string>;
export function verifySettlementTerms(record: unknown): Promise<VerifiedRecord<SettlementTermsBody>>;
export function verifySettlementAcceptance(record: unknown): Promise<VerifiedRecord<SettlementAcceptanceBody>>;
export function verifySettlementStop(record: unknown): Promise<VerifiedRecord<SettlementStopBody>>;
export function verifySettlementFault(record: unknown): Promise<VerifiedRecord<SettlementFaultBody>>;
interface TermsOptions {
  signer: AttemptEvidenceSigner; reservationId: string; policy: SettlementPolicy; maxOutputTokens: number; weights: number[];
  /** Milliseconds since the epoch. */
  notBefore: number; deadline: number;
  unfinishedTerms?: string | null; maxUnacknowledgedOutputs?: number; debitAccount?: string; now?: () => number;
}
export function signSettlementTerms(options: TermsOptions & { identity: RouteAttemptBinding }): Promise<SettlementTerms>;
export function signSettlementTermsFor(options: TermsOptions & {
  attemptId: string; routeHash: string; requesterId: string; participants: string[]; mode?: 'whole-model';
}): Promise<SettlementTerms>;
export function acceptSettlementTerms(options: { signer: AttemptEvidenceSigner; terms: unknown; partitionIndex: number;
  maxUnacknowledgedOutputs?: number; unfinishedTerms?: string | null; payoutAccount?: string; now?: () => number }): Promise<SettlementAcceptance>;
export function signSettlementStop(options: { signer: AttemptEvidenceSigner; terms: Pick<SettlementTermsBody, 'reservationId' | 'attemptId' | 'requesterId'>;
  acknowledged: number; now?: () => number }): Promise<SettlementStop>;
export function signStageFault(options: { signer: AttemptEvidenceSigner; terms: unknown; partitionIndex: number; now?: () => number }): Promise<SettlementFault>;
export function signStageFaultRecord(options: { signer: AttemptEvidenceSigner; reservationId: string; attemptId: string; routeHash: string;
  partitionIndex: number; now?: () => number }): Promise<SettlementFault>;
