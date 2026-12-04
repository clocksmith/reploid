import { test, expect } from "@playwright/test";

export function register() {
  test.describe("@ui transcript-scroll", () => {


test.use({ viewport: { width: 390, height: 760 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2.75 });

test('long transcript keeps the reading anchor while an answer streams on a phone', async ({ page, baseURL }, info) => {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  if (process.env.REPLOID_SCROLL_PROFILE) await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(({ name, value }) => [name, value]));
  const origin = new URL(baseURL).origin;
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.routeWebSocket('**/*', socket => socket.close());
  await page.goto('/');
  await expect(page.locator('[data-chat-workspace]')).toBeVisible();
  const initial = await metrics();
  await page.evaluate(async () => {
    const { createChatSession } = await import('/host/chat-session.js');
    const { mountPoolday } = await import('/ui/react/app.js');
    const session = createChatSession({ storage: null, models: [] });
    const model = { id: 'fixture', name: 'Fixture model', identity: 'sha256:' + 'c'.repeat(64) };
    const history = Array.from({ length: 240 }, (_, i) => ({ id: 'history-' + i, role: i % 2 ? 'assistant' : 'user',
      content: i % 2 ? `### Earlier answer ${i}\n\n` + 'A paragraph about ordinary work, with a list and a snippet. '.repeat(9)
        + '\n\n- A first item\n- A second item\n\n```js\nconst item = 1;\n```'
        : `Earlier question ${i}: explain the result in more detail.` }));
    const attempt = { id: 'live', status: 'executing', responseId: 'answer', createdAt: 1000, execution: { placement: 'local-webgpu' } };
    const answer = { id: 'answer', role: 'assistant', content: 'The live answer begins.', attemptId: attempt.id };
    const thread = { id: 'long-thread', title: 'Long recorded thread', model, createdAt: 1,
      permissions: { executionLocation: 'local', sharingScope: 'local' }, messages: [...history, answer], attempts: [attempt], grants: [] };
    const listeners = new Set();
    let state = { ...session.getState(), threads: [thread], selectedId: thread.id, activeThread: thread, runningIds: [thread.id], models: [model] };
    const chat = { ...session, getState: () => state, subscribe(listener) { listeners.add(listener); listener(state); return () => listeners.delete(listener); } };
    const root = document.createElement('div');
    document.body.replaceChildren(root);
    mountPoolday(root, { host: { chat, close: async () => {} } });
    window.longTranscript = {
      grow(index) {
        const next = { ...thread, messages: [...history, { ...answer, content: answer.content + ('\n\nAdditional streamed text with enough words to start another line.').repeat(index) }] };
        state = { ...state, threads: [next], activeThread: next };
        for (const listener of listeners) listener(state);
      }
    };
  });
  const transcript = page.locator('[data-chat-transcript]');
  await expect(transcript.locator('[data-message-id=history-60]')).toHaveCount(1);
  const mounted = await metrics();
  const positions = await transcript.evaluate(async node => {
    const row = node.querySelector('[data-message-id=history-60]');
    const actualTop = () => row.getBoundingClientRect().top - node.getBoundingClientRect().top;
    const paint = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    row.scrollIntoView({ block: 'start' });
    await paint();
    const before = actualTop();
    let geometryReads = 0;
    for (const name of ['scrollHeight', 'clientHeight']) {
      const { get } = Object.getOwnPropertyDescriptor(Element.prototype, name);
      Object.defineProperty(node, name, { configurable: true, get() { geometryReads++; return get.call(this); } });
    }
    // Idle scroll should not synchronously inspect sizes. ResizeObserver updates geometry when sizes change.
    for (let step = 0; step < 3; step++) { node.scrollTop += 10; await paint(); }
    const idleScrollGeometryReads = geometryReads;
    node.scrollTop -= 30;
    await paint();
    let scans = 0;
    const query = node.querySelectorAll;
    node.querySelectorAll = function (selector) { if (selector === '[data-transcript-watch]') scans++; return query.call(this, selector); };
    const started = performance.now();
    for (let i = 1; i <= 24; i++) {
      window.longTranscript.grow(i);
      await paint();
    }
    const after = actualTop(), wallMs = performance.now() - started;
    node.scrollTop = node.scrollHeight;
    await paint();
    window.longTranscript.grow(25);
    await paint();
    const bottomGap = node.scrollHeight - node.scrollTop - node.clientHeight;
    // A user scrolls back across previously offscreen content while the same answer continues.
    const frames = [];
    let previous = performance.now();
    for (let step = 0; step < 30; step++) {
      node.scrollTop -= 140;
      if (step % 3 === 0) window.longTranscript.grow(26 + step);
      await new Promise(resolve => requestAnimationFrame(resolve));
      const now = performance.now();
      frames.push(now - previous);
      previous = now;
    }
    return { before, after, bottomGap, scans, idleScrollGeometryReads, wallMs, maxScrollFrameMs: Math.max(...frames), longScrollFrames: frames.filter(ms => ms > 24).length };
  });
  const ended = await metrics();
  const duration = (samples, baseline) => Object.fromEntries(['TaskDuration', 'LayoutDuration', 'RecalcStyleDuration', 'ScriptDuration']
    .map(name => [name, Math.round((samples[name] - baseline[name]) * 1000)]));
  const result = { ...positions, mountCpuMs: duration(mounted, initial), streamAndScrollCpuMs: duration(ended, mounted) };
  await info.attach('transcript-metrics', { body: JSON.stringify(result), contentType: 'application/json' });
  if (process.env.REPLOID_SCROLL_PROFILE) console.log(JSON.stringify(result));
  expect(Math.abs(positions.before - positions.after)).toBeLessThanOrEqual(2);
  expect(positions.bottomGap).toBeLessThanOrEqual(2);
  if (!process.env.REPLOID_SCROLL_BASELINE) {
    expect(positions.scans).toBe(0);
    expect(positions.idleScrollGeometryReads).toBe(0);
  }
});

  });
}
