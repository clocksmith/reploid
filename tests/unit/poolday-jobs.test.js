import { describe, expect, it } from 'vitest';
import { jobsRunning, projectJobs, RECENT_JOBS } from '../../apps/poolday/host/decisions/jobs.js';

const model = { id: 'm', name: 'Small model' };
const thread = (id, attempts, extra = {}) => ({ id, title: `Thread ${id}`, model, permissions: { executionLocation: 'local' },
  messages: attempts.map(attempt => ({ id: attempt.userMessageId, role: 'user', content: attempt.question })), attempts, grants: [], ...extra });
const attempt = (id, status, at, extra = {}) => ({ id, status, createdAt: at, ...(status === 'running' || status === 'approval' ? {} : { finishedAt: at + 10 }),
  userMessageId: `u-${id}`, question: `Question ${id}\nmore`, request: { model }, execution: { placement: 'local-webgpu' }, ...extra });
const now = 1_000_000;

describe('jobs this browser can report', () => {
  it('has nothing to list, and nothing invented, before any work', () => {
    expect(projectJobs({ threads: [], network: {} }, { now })).toEqual({ running: [], recent: [] });
    expect(jobsRunning({ threads: [], network: {} })).toBe(false);
  });

  it('lists what is running first and what finished newest first, each with its own question and status', () => {
    const state = { network: {}, threads: [
      thread('a', [attempt('one', 'completed', 100), attempt('two', 'running', 900)]),
      thread('b', [attempt('three', 'failed', 500)]),
    ] };
    const jobs = projectJobs(state, { now });
    expect(jobs.running.map(job => [job.id, job.kind, job.threadId, job.title, job.tone])).toEqual([['two', 'answer', 'a', 'Question two', 'pending']]);
    expect(jobs.recent.map(job => [job.id, job.title, job.tone])).toEqual([['three', 'Question three', 'error'], ['one', 'Question one', 'ready']]);
    expect(jobs.running[0].status).toContain('Small model');
    expect(jobs.running[0].progress).toBeNull();
    expect(jobsRunning(state)).toBe(true);
  });

  it('leaves out closed conversations and keeps the newest finished jobs', () => {
    const many = Array.from({ length: RECENT_JOBS + 5 }, (_, index) => attempt(`n${index}`, 'completed', index * 100));
    const jobs = projectJobs({ network: {}, threads: [thread('a', many), thread('gone', [attempt('hidden', 'completed', 999_000)], { closed: true })] }, { now });
    expect(jobs.recent).toHaveLength(RECENT_JOBS);
    expect(jobs.recent[0].id).toBe(`n${RECENT_JOBS + 4}`);
    expect(jobs.recent.some(job => job.id === 'hidden')).toBe(false);
  });

  it('counts a request answered here, a model loading and a download as running', () => {
    for (const phase of ['executing', 'loading', 'connecting']) expect(jobsRunning({ network: { contribution: { phase } } })).toBe(true);
    expect(jobsRunning({ network: { contribution: { phase: 'ready' } } })).toBe(false);
    expect(jobsRunning({ network: {}, acquisition: { phase: 'downloading' } })).toBe(true);
  });
});
