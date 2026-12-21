/**
 * CUJ-09 (JOB-01, JOB-05). Durable Pack jobs from two browsers: one submits and goes away, another one, phone-sized, finds the job, follows it,
 * cancels it or reads its result. The server is tests/fixtures/durable-jobs-server.js: the real job routes, store, key
 * and executor, and one scripted provider. GPU-free:
 *
 *   REPLOID_UI_E2E_SPECS=cuj-09-durable-jobs-handoff.spec.js npm run test:e2e:ui
 */
import { test, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const FIXTURE = fileURLToPath(new URL('../fixtures/durable-jobs-server.js', import.meta.url));
let server, base;

test.beforeAll(async () => {
  server = spawn(process.execPath, [FIXTURE], { stdio: ['ignore', 'pipe', 'pipe'] });
  base = await new Promise((resolve, reject) => {
    let text = '';
    server.stdout.on('data', chunk => {
      text += chunk;
      const line = text.split('\n').find(row => row.startsWith('{'));
      if (line) resolve(`http://127.0.0.1:${JSON.parse(line).port}`);
    });
    server.once('exit', code => reject(new Error(`fixture server exited ${code}`)));
  });
});
test.afterAll(async () => { server?.kill('SIGTERM'); });

/** The Client API from inside a page, as a page of this origin calls it. */
const call = (page, operation, body) => page.evaluate(async ([operation, body]) => {
  const response = await fetch(`/v1/reploid/jobs/${operation}`, { method: 'POST', body: JSON.stringify(body),
    headers: { 'content-type': 'application/json', authorization: 'Bearer ann' } });
  return { status: response.status, body: await response.json() };
}, [operation, body]);
const capabilities = page => page.evaluate(async () => (await fetch('/v1/reploid/inference/capabilities', { method: 'POST', body: '{}',
  headers: { 'content-type': 'application/json', authorization: 'Bearer ann' } })).json());

async function submitAndLeave(browser, requestId) {
  const desktop = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await desktop.newPage();
  await page.goto(base);
  expect(await capabilities(page)).toMatchObject({ durableJobs: true });
  const request = await (await fetch(`${base}/fixture/request`)).json();
  const submitted = await call(page, 'submit', { requestId, request });
  expect(submitted.status).toBe(200);
  await expect.poll(async () => (await call(page, 'read', { jobId: submitted.body.jobId })).body.progress?.status).toBe('partial');
  await desktop.close();
  return submitted.body;
}
async function phone(browser) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  await page.goto(base);
  return { context, page };
}

test('@ui a job submitted in one browser is found, followed and cancelled from a phone-sized browser', async ({ browser }) => {
  const job = await submitAndLeave(browser, 'cancel-1');
  const { context, page } = await phone(browser);
  const listed = await call(page, 'read', {});
  expect(listed.body.jobs.map(row => row.jobId)).toContain(job.jobId);
  expect((await call(page, 'read', { jobId: job.jobId })).body).toMatchObject({ state: 'running', progress: { status: 'partial' } });
  expect((await call(page, 'cancel', { jobId: job.jobId, attemptId: job.attemptId })).body.state).toBe('cancelling');
  // The scripted provider holds its step until told; an engine stops at the abort instead.
  await page.waitForTimeout(200);
  await fetch(`${base}/fixture/release`, { method: 'POST' });
  await expect.poll(async () => (await call(page, 'read', { jobId: job.jobId })).body.state).toBe('cancelled');
  const ended = (await call(page, 'read', { jobId: job.jobId })).body;
  expect(ended.receipt.update.body).toMatchObject({ status: 'cancelled', event: null });
  expect(ended).not.toHaveProperty('result');
  await context.close();
});

test('@ui a job submitted in one browser finishes while it is gone, and a phone-sized browser reads the verified result', async ({ browser }) => {
  const job = await submitAndLeave(browser, 'complete-1');
  await fetch(`${base}/fixture/release`, { method: 'POST' });
  const { context, page } = await phone(browser);
  await expect.poll(async () => (await call(page, 'read', { jobId: job.jobId })).body.state).toBe('completed');
  const done = (await call(page, 'read', { jobId: job.jobId })).body;
  expect(done.result.output).toEqual({ text: 'answer', tokenIds: [1, 2] });
  expect(done.result.assessment.accepted).toBe(true);
  expect((await call(page, 'read', { jobId: job.jobId, extra: 1 })).status).toBe(400);
  await context.close();
});
