export interface CustodyBudgetRecord { schema: string; maxBytes: number; reservedBytes: number }
export type CustodyBudgetPurpose = 'supply' | 'acquisition';
export function custodyBudgetError(code: string, message: string, cause?: unknown): Error & { code: string };
export function reserveCustodyBudget(record: CustodyBudgetRecord | null | undefined, bytes: number, maxBytes: number, purpose?: CustodyBudgetPurpose): CustodyBudgetRecord;
export function releaseCustodyBudget(record: CustodyBudgetRecord | null | undefined, bytes: number, maxBytes: number, purpose?: CustodyBudgetPurpose): CustodyBudgetRecord;
