/**
 * Jobs, for any shell: the work this browser itself can report, running first. A job is a question asked here (each
 * attempt, with the status and computer its own record names) or a request this browser answered for another computer.
 * Checks and jobs started from a command line are recorded on the computer that ran them and are not listed.
 * `read` is false when this browser's own records could not be read, so that nothing listed is not taken for no work.
 * Framework-free and pure: nothing here starts, stops or estimates anything.
 */
import { attemptRecovery } from '../../ui/pool-home/execution-ribbon.js';
import { withComputerLabels } from '../../ui/pool-home/computer-labels.js';
import { projectServedWork } from './computers.js';
import { attemptStatusText, relativeTime } from './threads.js';
import { attemptLine } from './transcript.js';

const FINISHED = new Set(['completed', 'failed', 'cancelled', 'interrupted']);
const SERVING = new Set(['executing', 'loading', 'connecting']);
const FAILED = new Set(['failed', 'interrupted']);
/** How many finished jobs the page lists; the History page keeps the rest. */
export const RECENT_JOBS = 20;

const running = attempt => !!attempt && !FINISHED.has(attempt.status);
const joined = parts => parts.filter(Boolean).join(' · ');
const contentOf = (thread, id) => thread.messages?.find(message => message.id === id)?.content || '';

/**
 * Whether the page would list anything as running, cheap enough to ask on every notification: the served work is only
 * projected while there is a sign of some. Answers compared side by side run at once, so every attempt counts.
 */
export function jobsRunning(state) {
  return (state.threads || []).some(thread => !thread.closed && thread.attempts?.some(running))
    || (SERVING.has(state.network?.contribution?.phase) || state.acquisition?.phase === 'downloading') && !!projectServedWork(state).running;
}

const toneOf = attempt => {
  if (running(attempt)) return 'pending';
  if (FAILED.has(attempt.status)) return 'error';
  return attempt.status === 'completed' ? 'ready' : 'unavailable';
};

/** What the attempt is doing and with which model, or how it ended and who answered. */
function answerStatus(state, thread, attempt) {
  const label = attemptStatusText(attemptRecovery(attempt, contentOf(thread, attempt.responseId)) ?? attempt.status);
  const line = attemptLine(state, thread, attempt), model = attempt.request?.model?.name ?? thread.model?.name ?? '';
  if (running(attempt)) return joined([attempt.status === 'approval' ? label : line.active || label, model]);
  return joined([attempt.status === 'completed' ? '' : label, line.answered || model]);
}

/** The question asked, without the documents attached to it. */
function questionOf(thread, attempt, session) {
  const text = contentOf(thread, attempt.userMessageId), sources = text ? session.getDocumentSources?.(text) : null;
  return ((sources ? sources.question : text).split('\n')[0] || thread.title || 'New thread').trim();
}

function answerJob(state, thread, attempt, session, now) {
  const at = running(attempt) ? attempt.createdAt : attempt.finishedAt ?? attempt.createdAt;
  return { id: attempt.id, kind: 'answer', threadId: thread.id, title: questionOf(thread, attempt, session),
    status: answerStatus(state, thread, attempt), tone: toneOf(attempt), at: Number.isFinite(at) ? at : null, time: relativeTime(at, now), progress: null };
}

/** A request this browser finished for another computer. */
const servedJob = (row, now) => ({ id: `served:${row.id}`, kind: 'served', threadId: null, title: row.model,
  status: joined(['Answered for another computer', row.tokens === null ? '' : `${row.tokens.toLocaleString()} tokens`]),
  tone: 'ready', at: Number.isFinite(row.at) ? row.at : null, time: relativeTime(row.at, now), progress: null });

/**
 * Whether this browser's conversations could be read: not while another tab owns them, nor when storage failed to open.
 * A later failed save leaves the attempts in memory, so those still count as read.
 */
const recordsRead = state => state.history?.mode !== 'refused'
  && !(state.storageError && !(state.threads || []).some(thread => thread.attempts?.length));

export function projectJobs(raw, { session = {}, now = Date.now(), recent = RECENT_JOBS } = {}) {
  const state = withComputerLabels(raw, session), served = projectServedWork(state);
  const attempts = (state.threads || []).filter(thread => !thread.closed)
    .flatMap(thread => (thread.attempts || []).map(attempt => ({ thread, attempt })));
  const timeOf = ({ attempt }) => attempt.finishedAt ?? attempt.createdAt ?? 0;
  const newest = (a, b) => timeOf(b) - timeOf(a);
  const toJob = ({ thread, attempt }) => answerJob(state, thread, attempt, session, now);
  const here = served.running;
  return {
    read: recordsRead(state),
    running: [
      ...(here ? [{ id: 'this-computer', kind: 'served', threadId: null, title: here.model || 'This computer', status: here.status, tone: 'pending', at: null, time: '', progress: here.progress }] : []),
      ...attempts.filter(({ attempt }) => running(attempt)).sort(newest).map(toJob)
    ],
    recent: [
      ...attempts.filter(({ attempt }) => !running(attempt)).sort(newest).slice(0, recent).map(toJob),
      ...served.served.map(row => servedJob(row, now))
    ].sort((a, b) => (b.at ?? 0) - (a.at ?? 0)).slice(0, recent)
  };
}
