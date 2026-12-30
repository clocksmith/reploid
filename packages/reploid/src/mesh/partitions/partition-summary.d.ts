export { partitionActivity, type PartitionActivity } from '../../contracts/partition-activity.js';
export interface PartitionStageTiming {
  partitionIndex: number; elapsedMs: number | null;
  /** Doppler's own durations for the stage; null where the contributor reported none. */
  runtime: Record<string, number | null>;
  /** Coordinator-side channel durations; absent for the coordinator's own stage. */
  transport?: Record<string, number | null>;
}
export function partitionStageTimings(stages: Array<{ partitionIndex: number; elapsedMs: number;
  metrics?: Record<string, unknown> | null; transportTiming?: object | null }>): PartitionStageTiming[];
export function summarizePartitionExecution(execution: Record<string, any>): Record<string, any>;
