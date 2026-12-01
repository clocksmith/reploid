import type { ToolActivityEvent } from './engine-contracts.js';
export function redactToolActivityText(value: string): string;
export function describeToolActivity(value: unknown): string | null;
export function createToolActivityProjection(initial?: ToolActivityEvent[]): {
  accept(event: ToolActivityEvent): void;
  snapshot(): ToolActivityEvent[];
};
export function toolActivitySummary(row: Partial<ToolActivityEvent> & { name: string }): string;
