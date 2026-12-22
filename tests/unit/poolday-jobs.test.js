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
    expect(projectJobs({ threads: [], network: {} }, { now })).toEqual({ read: true, running: [], recent: [] });
    expect(jobsRunning({ threads: [], network: {} })).toBe(false);
  });

  it('says when its own records could not be read, which is not the same as no jobs', () => {
    expect(projectJobs({ threads: [], network: {}, storageError: 'Storage is blocked' }, { now })).toEqual({ read: false, running: [], recent: [] });
    expect(projectJobs({ threads: [], network: {}, history: { mode: 'refused' } }, { now }).read).toBe(false);
    // A save that failed later leaves what this tab did in memory, and that is still listed.
    const kept = projectJobs({ threads: [thread('a', [attempt('one', 'completed', 100)])], network: {}, storageError: 'Quota exceeded' }, { now });
    expect([kept.read, kept.recent.length]).toEqual([true, 1]);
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
    const sharing = { sharing: true, files: {} }, models = [{ id: 'm', name: 'Small model', localReady: true }];
    for (const phase of ['executing', 'loading', 'connecting']) expect(jobsRunning({ models, network: { ...sharing, contribution: { phase } } })).toBe(true);
    expect(jobsRunning({ models, network: { ...sharing, contribution: { phase: 'ready' } } })).toBe(false);
    expect(jobsRunning({ network: {}, acquisition: { phase: 'downloading' } })).toBe(true);
  });

  it('marks the destination exactly when the page lists something running', () => {
    const models = [{ id: 'm', name: 'Small model', localReady: true }], sharing = { sharing: true, files: {} };
    const contributions = [undefined, 'ready', 'executing', 'loading', 'connecting', 'failed'].flatMap(phase => [
      { models: [], network: { contribution: { phase } } }, { models, network: { ...sharing, contribution: { phase } } },
      { models, network: { contribution: { phase } } }]);
    const conversations = [[], [thread('a', [attempt('one', 'running', 1)], { closed: true })],
      // Two answers compared side by side: the later one ended first.
      [thread('a', [attempt('one', 'running', 1), attempt('two', 'completed', 2)])], [thread('a', [attempt('one', 'completed', 1)])]];
    const seen = new Set();
    for (const threads of conversations) for (const contribution of contributions) {
      const state = { threads, ...contribution }, listed = projectJobs(state, { now }).running.length > 0;
      expect([JSON.stringify(state), jobsRunning(state)]).toEqual([JSON.stringify(state), listed]);
      seen.add(listed);
    }
    expect(seen.size).toBe(2);
  });
});
