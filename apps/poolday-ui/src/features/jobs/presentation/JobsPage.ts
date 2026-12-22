import { createSlot, keyedList, setChildren, type Scope } from '@reploid/poolday-dom';
import { Button, createListItem, EmptyState, List, ListItem, Page, Section, Stack, Text, type ControlHandle } from '@reploid/poolday-ui';
import { jobs as t } from '../../../l10n/jobs';
import type { JobsServices, JobView } from '../domain/jobs';

export type JobsPageProps = {
  readonly services: JobsServices;
  readonly onOpenThread: (threadId: string) => void;
  readonly onAsk: () => void;
  readonly historyHref: string;
};

/** At the end of a row: how far a running job is, or how long ago it ended. */
const aside = ({ progress, time }: JobView): string => (progress ? `${Math.round((progress.value / progress.max) * 100)}%` : time);

/** One job: what it is over what happened to it, with its age. A question opens its conversation. */
function createJobRow(initial: JobView, onOpenThread: (threadId: string) => void): ControlHandle<HTMLElement, JobView> {
  let job = initial;
  const props = () => ({
    icon: job.kind === 'served' ? ('device' as const) : ('chat' as const),
    title: job.title,
    status: job.status,
    trailing: aside(job) ? Text({ variant: 'caption', muted: true, children: aside(job) }) : null,
    label: job.threadId ? t.open(job.title, job.status, job.time) : undefined,
    onPress: job.threadId ? () => { if (job.threadId) onOpenThread(job.threadId); } : undefined,
    data: { 'data-job': job.id, 'data-job-kind': job.kind, 'data-job-tone': job.tone },
  });
  const row = createListItem(props());
  return {
    element: row.element,
    update(next) {
      const same = next.title === job.title && next.status === job.status && aside(next) === aside(job) && next.tone === job.tone && next.threadId === job.threadId;
      job = next;
      if (!same) row.update(props());
    },
  };
}

/** Jobs: what runs now, then what this browser asked and answered lately. Whose work it lists shows in every state. */
export function createJobsPage(scope: Scope, { services, onOpenThread, onAsk, historyHref }: JobsPageProps) {
  const rows = () => {
    const box = createSlot();
    const list = keyedList<JobView>(box, (job) => job.id, (job) => createJobRow(job, onOpenThread));
    scope.onCleanup(() => list.dispose());
    return { box, list };
  };
  const running = rows();
  const recent = rows();
  const runningSection = Section({ title: t.running, data: { 'data-jobs-running': true }, children: List({ children: running.box }) });
  const recentSection = Section({ title: t.recent, help: t.about, data: { 'data-jobs-recent': true }, children: List({ children: recent.box }) });
  const empty = EmptyState({
    title: t.empty,
    action: Button({ label: t.ask, icon: 'chat', onPress: onAsk, data: { 'data-jobs-ask': true } }),
    data: { 'data-jobs-empty': true },
  });
  const unread = EmptyState({ title: t.unread, data: { 'data-jobs-unread': true } });
  const history = List({ children: ListItem({ icon: 'activity', title: t.history, href: historyHref, data: { 'data-jobs-history': true } }) });
  const content = Stack({ gap: 'lg' });

  const sync = (): void => {
    const view = services.getView();
    running.list.update(view.running);
    recent.list.update(view.recent);
    setChildren(content,
      view.read ? null : unread,
      view.running.length ? runningSection : null,
      view.recent.length ? recentSection : null,
      !view.read || view.running.length || view.recent.length ? null : empty,
      history);
  };
  scope.subscribe(services.subscribe, sync);
  sync();
  return { element: Page({ title: t.title, description: t.scope, data: { 'data-jobs': true }, children: content }) };
}
