// @vitest-environment happy-dom
// The Jobs page says whose work it lists in every state, and never shows records it could not read as no jobs.
import { createScope, type Scope } from '@reploid/poolday-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { JobsView, JobView } from '../../../apps/poolday-ui/src/features/jobs/domain/jobs';
import { createJobsServices } from '../../../apps/poolday-ui/src/features/jobs/infrastructure/hostJobs';
import { createJobsPage } from '../../../apps/poolday-ui/src/features/jobs/presentation/JobsPage';
import { jobs as t } from '../../../apps/poolday-ui/src/l10n/jobs';

let scope: Scope;
beforeEach(() => { scope = createScope(); });
afterEach(() => { scope.dispose(); document.body.replaceChildren(); });

const job = (id: string): JobView => ({ id, kind: 'answer', threadId: 'a', title: `Question ${id}`, status: 'Small model', tone: 'ready', at: 1, time: '3m', progress: null });

function show(first: JobsView) {
  let view = first;
  const listeners = new Set<() => void>();
  const page = createJobsPage(scope, {
    services: {
      subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
      getView: () => view,
      active: { getState: () => false, subscribe: () => () => undefined },
      dispose: () => undefined,
    },
    onOpenThread: () => undefined,
    onAsk: () => undefined,
    historyHref: '/history',
  });
  document.body.append(page.element);
  const shown = (name: string) => page.element.querySelector(`[data-jobs-${name}]`) !== null;
  return {
    set: (next: JobsView) => { view = next; for (const listener of listeners) listener(); },
    text: () => page.element.textContent ?? '',
    parts: () => ['unread', 'running', 'recent', 'empty', 'history'].filter(shown),
  };
}

describe('Jobs page', () => {
  it('says it lists this browser only, whatever else it shows', () => {
    const page = show({ read: true, running: [], recent: [] });
    expect(page.parts()).toEqual(['empty', 'history']);
    expect(page.text()).toContain(t.scope);
    for (const [view, parts] of [
      [{ read: true, running: [job('one')], recent: [] }, ['running', 'history']],
      [{ read: true, running: [], recent: [job('one')] }, ['recent', 'history']],
      [{ read: false, running: [], recent: [] }, ['unread', 'history']],
      [{ read: false, running: [job('one')], recent: [] }, ['unread', 'running', 'history']],
    ] as const) {
      page.set(view);
      expect(page.parts()).toEqual(parts);
      expect(page.text()).toContain(t.scope);
      expect(page.text().includes(t.empty)).toBe(false);
    }
  });

  it('has no records to read where the page has no conversations of its own', () => {
    const services = createJobsServices({ host: {} });
    expect(services.getView()).toEqual({ read: false, running: [], recent: [] });
    services.dispose();
  });
});
