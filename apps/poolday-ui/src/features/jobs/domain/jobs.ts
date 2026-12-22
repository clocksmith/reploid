/**
 * Jobs as the screen sees them: the work this browser can report, from its own conversations and the requests it
 * answers for others (apps/poolday/host/decisions/jobs.js). A record of what happened, never a stronger claim.
 */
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

export type JobsServices = {
  readonly subscribe: (listener: () => void) => () => void;
  readonly getView: () => JobsView;
  /** Whether anything runs now, for the mark on the Jobs destination. Cheap enough for every notification. */
  readonly active: { readonly getState: () => boolean; readonly subscribe: (listener: () => void) => () => void };
  readonly dispose: () => void;
};
