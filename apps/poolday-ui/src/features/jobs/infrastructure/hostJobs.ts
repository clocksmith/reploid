// Adapts the host's chat session to Jobs. apps/poolday/host/decisions/jobs.js reads the session's own records.
import { jobsRunning, projectJobs } from '../../../../../poolday/host/decisions/jobs.js';
import { createProjectedStore } from '../../../../../poolday/host/decisions/projected-store.js';
import type { JobsServices, JobsView } from '../domain/jobs';

type Session = { readonly getState: () => object; readonly subscribe: (listener: (state: object) => void) => () => void };

/** No conversation session on this page: there are no records to read, which is not the same as no jobs. */
const UNREAD: JobsView = { read: false, running: [], recent: [] };
/** The ages beside finished jobs ("3m") move on while the page shows. */
const CLOCK_MS = 60_000;

export function createJobsServices(product: { readonly host: object }): JobsServices {
  const session = (product.host as { readonly chat?: Session }).chat;
  // The answers stream many notifications a second; the list is redrawn at most once a frame.
  const store = createProjectedStore<JobsView>({
    attach: (changed) => {
      let frame: number | null = null;
      const off = session?.subscribe(() => {
        frame ??= window.requestAnimationFrame(() => {
          frame = null;
          changed();
        });
      });
      const clock = window.setInterval(changed, CLOCK_MS);
      return () => {
        if (frame !== null) window.cancelAnimationFrame(frame);
        window.clearInterval(clock);
        off?.();
      };
    },
    project: () => (session ? projectJobs(session.getState(), { session }) : UNREAD),
  });
  let running = session ? jobsRunning(session.getState()) : false;
  const active = createProjectedStore<boolean>({
    attach: (changed) => {
      const follow = (state: object) => {
        const next = jobsRunning(state);
        if (next === running) return;
        running = next;
        changed();
      };
      const off = session?.subscribe(follow);
      if (session) follow(session.getState());
      return () => off?.();
    },
    project: () => running,
  });
  return {
    subscribe: store.subscribe,
    // Read afresh when shown: nothing marks the list stale while no one listens.
    getView: store.getSnapshot,
    active: { getState: () => running, subscribe: active.subscribe },
    dispose() {
      store.dispose();
      active.dispose();
    },
  };
}
