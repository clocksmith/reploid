// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { createExecutionEngine } from '../../packages/reploid/src/agent/engine.js';
import { createToolActivityProjection } from '../../packages/reploid/src/agent/tool-activity.js';
import { createToolRegistry, exchangeTool, toolResultMessage } from '../../packages/reploid/src/agent/tool-exchange.js';
import { createToolActivityView } from '../../self/zero/tool-activity-view.js';

const defer = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};
const definition = (authorize, execute) => ({
  name: 'ReadFile', parameters: { type: 'object' }, authorize, execute,
});
const call = (id, path) => ({ id, name: 'ReadFile', args: { path } });

describe('shared tool activity', () => {
  it('keeps two same-name calls distinct when they complete out of order', async () => {
    const rows = createToolActivityProjection();
    const engine = createExecutionEngine({ onToolActivity: rows.accept });
    const first = defer(), second = defer();
    const registry = createToolRegistry([definition(() => true, ({ path }) => path === 'A' ? first.promise : second.promise)]);
    const run = engine.start(() => Promise.all([
      exchangeTool(engine, registry, call('provider-a', 'A')),
      exchangeTool(engine, registry, call('provider-b', 'B'))
    ]));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(rows.snapshot().map(row => [row.callId, row.phase, row.duration])).toEqual([
      ['provider-a', 'running', null], ['provider-b', 'running', null]
    ]);
    second.resolve('second');
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(rows.snapshot().map(row => row.phase)).toEqual(['running', 'returned']);
    first.resolve('first');
    const results = await run;
    expect(rows.snapshot().map(row => [row.callId, row.output])).toEqual([
      ['provider-a', 'first'], ['provider-b', 'second']
    ]);
    expect(results.map(toolResultMessage)).toEqual([
      { role: 'tool', name: 'ReadFile', tool_call_id: 'provider-a', content: 'first' },
      { role: 'tool', name: 'ReadFile', tool_call_id: 'provider-b', content: 'second' }
    ]);
    await engine.close();
  });

  it('distinguishes an authorization denial from an identically worded handler failure', async () => {
    const events = [];
    const engine = createExecutionEngine({ onToolActivity: event => events.push(event) });
    const denied = createToolRegistry([definition(() => false, () => { throw new Error('must not run'); })]);
    const failed = createToolRegistry([definition(() => true, () => { throw new Error('Host denied tool: ReadFile'); })]);
    await engine.start(async () => {
      await exchangeTool(engine, denied, call('same', 'A'));
      await exchangeTool(engine, failed, call('same', 'B'));
    });
    expect(events.map(event => event.phase)).toEqual(['requested', 'denied', 'requested', 'running', 'failed']);
    expect(new Set(events.map(event => event.activityId)).size).toBe(2);
    await engine.close();
  });

  it('keeps retries and a stop during backoff on one logical row', async () => {
    const events = [];
    const retrying = defer();
    const engine = createExecutionEngine({ onToolActivity(event) {
      events.push(event);
      if (event.phase === 'retrying') retrying.resolve();
    } });
    let invocations = 0;
    const run = engine.start(() => engine.tool({
      call: call('provider-retry', 'A'),
      policy: { tools: { allowed: ['ReadFile'] } },
      authorize: () => true,
      execute() { invocations += 1; throw new Error('Transient test error'); },
      retry: { maxRetries: 2, delayMs: 1000 }
    }));
    const stopped = run.catch(error => error);
    await retrying.promise;
    engine.cancel();
    expect(await stopped).toBeInstanceOf(Error);
    expect(invocations).toBe(1);
    expect(events.map(event => [event.phase, event.attempt])).toEqual([
      ['requested', 0], ['running', 1], ['retrying', 1], ['cancelled', 1]
    ]);
    expect(new Set(events.map(event => event.activityId)).size).toBe(1);
    await engine.close();
  });

  it('retains a single logical row on successful retry and applies ordered updates once', async () => {
    const projection = createToolActivityProjection();
    const observed = [];
    const engine = createExecutionEngine({ onToolActivity(event) {
      observed.push(event);
      projection.accept(event);
      projection.accept(event);
    } });
    let invocations = 0;
    const result = await engine.start(() => engine.tool({
      call: call('provider-retry', 'A'),
      policy: { tools: { allowed: ['ReadFile'] } },
      authorize: () => true,
      execute() {
        invocations += 1;
        if (invocations === 1) throw new Error('Transient test error');
        return 'second attempt';
      },
      retry: { maxRetries: 1, delayMs: 0 }
    }));
    projection.accept(observed[0]);
    expect(projection.snapshot()).toMatchObject([
      { activityId: result.activityId, phase: 'returned', attempt: 2, output: 'second attempt' }
    ]);
    await engine.close();
  });

  it('preserves the disclosure and focus as later activity arrives', () => {
    const home = document.createElement('section');
    document.body.append(home);
    const render = createToolActivityView(home);
    const row = { activityId: 'a', callId: 'provider', name: 'ReadFile', phase: 'running', duration: null, args: 'A' };
    render([row]);
    const card = home.querySelector('details');
    card.open = true;
    card.querySelector('summary').focus();
    render([{ ...row, phase: 'returned', output: 'first', duration: 12 }, { ...row, activityId: 'b', args: 'B' }]);
    expect(home.querySelector('details')).toBe(card);
    expect(card.open).toBe(true);
    expect(document.activeElement).toBe(card.querySelector('summary'));
    expect(card.textContent).toContain('12 ms');
    expect(home.querySelector('[data-tool-activity-id="b"]').textContent).not.toContain('0 ms');
    home.remove();
  });
});
