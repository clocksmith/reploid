import type { ChatAttempt, ChatThread } from './index.js';

export type RetryableAttemptStatus = 'cancelled' | 'failed' | 'interrupted';
export type OutputLimitStopReason = 'max-tokens' | 'length';
export type IncompleteLimitStopReason = 'max-tokens' | 'length' | 'context-limit';

export declare const RETRYABLE_ATTEMPT_STATUSES: readonly RetryableAttemptStatus[];
export declare const OUTPUT_LIMIT_STOP_REASONS: readonly OutputLimitStopReason[];
export declare const INCOMPLETE_LIMIT_STOP_REASONS: readonly IncompleteLimitStopReason[];

export declare function isRetryableAttemptStatus(status: unknown): status is RetryableAttemptStatus;
export declare function isOutputLimitStopReason(stopReason: unknown): stopReason is OutputLimitStopReason;
export declare function isIncompleteLimitStopReason(stopReason: unknown): stopReason is IncompleteLimitStopReason;
export declare function canRetryAttempt(thread: Pick<ChatThread, 'closed' | 'attempts'> | null | undefined, attemptId: string | null | undefined, options?: { readonly busy?: boolean }): boolean;
export declare function attemptDisclosedRecipients(attempt: Pick<ChatAttempt, 'authorization' | 'privacyBinding'> | null | undefined): string[];
export declare function priorRetryDisclosureRecipients(thread: Pick<ChatThread, 'attempts'> | null | undefined, retryOf: string | null | undefined): string[];
export declare function retryChangesOperator(priorRecipientKeys: readonly string[], candidateRecipients: readonly string[]): boolean;
