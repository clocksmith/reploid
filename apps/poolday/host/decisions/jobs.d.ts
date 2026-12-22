/** The Jobs decisions' contract. The screens keep their own copy in apps/poolday-ui/src/features/jobs/domain/jobs.ts. */
export type JobView = {
  readonly id: string;
  /** 'answer': a question asked in this browser. 'served': work this browser does for another computer. */
  readonly kind: 'answer' | 'served';
  /** The conversation it belongs to, or null. */
  readonly threadId: string | null;
  readonly title: string;
  readonly status: string;
  readonly tone: 'ready' | 'pending' | 'unavailable' | 'error';
  readonly at: number | null;
  readonly time: string;
  readonly progress: { readonly value: number; readonly max: number } | null;
};
export type JobsView = {
  /** False when this browser's own records could not be read: an empty list then says nothing about its work. */
  readonly read: boolean;
  readonly running: ReadonlyArray<JobView>;
  readonly recent: ReadonlyArray<JobView>;
};
export const RECENT_JOBS: number;
export function jobsRunning(state: object): boolean;
export function projectJobs(state: object, options?: { readonly session?: object; readonly now?: number; readonly recent?: number }): JobsView;
