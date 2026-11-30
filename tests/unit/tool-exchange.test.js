// The shared call → authorize → execute → return result contract (packages/reploid/src/agent/tool-exchange.js) on the
// shared execution engine, and the web_search declaration any host may register. Providers and tools are injected.
import { describe, expect, it, vi } from 'vitest';
import { createExecutionEngine } from '../../packages/reploid/src/agent/engine.js';
import { createToolRegistry, exchangeTool, normalizeToolCall, runToolTurns } from '../../packages/reploid/src/agent/tool-exchange.js';
import { WEB_SEARCH_TOOL, createWebSearchTool, renderSourceContext, webSearchToolSchema } from '../../packages/reploid/src/retrieval/index.js';

const RECORD = { outcome: 'retrieved', query: 'eiffel completed', sources: [{ number: 1, title: 'Eiffel Tower', url: 'https://fixed.example/eiffel',
  passage: 'The Eiffel Tower was completed in 1889.' }] };
const searchTool = ({ authorize = () => true, search = async () => RECORD } = {}) => createWebSearchTool({ authorize, search });
const run = (engine, request) => engine.start(() => runToolTurns(engine, request));
const types = engine => engine.getEvents().map(event => event.type);

describe('tool registry and one exchange', () => {
  it('offers only registered declarations and refuses malformed definitions', () => {
    const registry = createToolRegistry([searchTool()]);
    expect(registry.names()).toEqual([WEB_SEARCH_TOOL]);
    expect(registry.schemas()).toEqual([webSearchToolSchema()]);
    expect(registry.policy).toEqual({ tools: { allowed: [WEB_SEARCH_TOOL], allowDynamic: false } });
    expect(() => createToolRegistry([searchTool(), searchTool()])).toThrow('Duplicate tool');
    expect(() => createToolRegistry([{ name: 'bad name', parameters: {}, authorize() {}, execute() {} }])).toThrow('Invalid tool name');
    expect(() => createToolRegistry([{ name: 'x', parameters: {}, execute() {} }])).toThrow('Invalid tool definition');
    expect(() => createWebSearchTool({ search() {} })).toThrow('host authorization');
    expect(normalizeToolCall({ function: { name: 'web_search', arguments: '{"query":"q"}' } }, 'id-1')).toEqual({ id: 'id-1', name: 'web_search', args: { query: 'q' } });
    expect(() => normalizeToolCall({ name: 'web_search', args: [] }, 'id')).toThrow('Invalid tool call');
  });

  it('authorizes before it executes and returns a refusal or failure as the result, never as a search', async () => {
    const engine = createExecutionEngine(), order = [];
    const search = vi.fn(async query => { order.push(`search:${query}`); return RECORD; });
    const authorize = vi.fn(async query => { order.push(`authorize:${query}`); return query === 'allowed'; });
    const registry = createToolRegistry([searchTool({ authorize, search })]);
    const results = await engine.start(async () => [
      await exchangeTool(engine, registry, { id: 'a', name: WEB_SEARCH_TOOL, args: { query: ' allowed ' } }),
      await exchangeTool(engine, registry, { id: 'b', name: WEB_SEARCH_TOOL, args: { query: 'other' } }),
      await exchangeTool(engine, registry, { id: 'c', name: 'read_file', args: {} }),
      await exchangeTool(engine, registry, { id: 'd', name: WEB_SEARCH_TOOL, args: { query: 'allowed', site: 'x' } })]);
    expect(order).toEqual(['authorize:allowed', 'search:allowed', 'authorize:other']);
    expect(results[0]).toMatchObject({ id: 'a', status: 'completed', content: renderSourceContext(RECORD.sources), value: RECORD });
    expect(results[1]).toMatchObject({ status: 'denied', content: 'Error: Host denied tool: web_search' });
    expect(results[2]).toMatchObject({ status: 'denied', error: 'Tool is not permitted by configuration: read_file' });
    expect(results[3]).toMatchObject({ status: 'failed', error: 'web_search needs one query within the retrieval limit' });
    expect(search).toHaveBeenCalledOnce();
    // "true" is the only allowance: a truthy value authorizes nothing.
    const truthy = createToolRegistry([searchTool({ authorize: () => 'yes', search })]);
    expect((await engine.start(() => exchangeTool(engine, truthy, { id: 'e', name: WEB_SEARCH_TOOL, args: { query: 'allowed' } }))).status).toBe('denied');
    expect(search).toHaveBeenCalledOnce();
    await engine.close();
  });
});

describe('model turns with tools', () => {
  it('asks the model first, runs its call, and returns the result to the same provider before it answers', async () => {
    const engine = createExecutionEngine(), seen = [];
    const generate = vi.fn(async input => {
      seen.push(structuredClone(input));
      return input.turn === 0 ? { content: '', toolCalls: [{ id: 'call-1', name: WEB_SEARCH_TOOL, args: { query: 'eiffel completed' } }] }
        : { content: 'It was completed in 1889 [1].' };
    });
    const search = vi.fn(async () => RECORD);
    const outcome = await run(engine, { registry: createToolRegistry([searchTool({ search })]), generate,
      messages: [{ role: 'user', content: 'When was the Eiffel Tower completed?' }] });
    expect(outcome.content).toBe('It was completed in 1889 [1].');
    expect(outcome.turns).toBe(2);
    expect(seen[0]).toMatchObject({ turn: 0, choice: 'auto', tools: [webSearchToolSchema()], messages: [{ role: 'user' }] });
    expect(seen[1]).toMatchObject({ turn: 1, choice: 'none', tools: [] });
    expect(seen[1].messages).toEqual([{ role: 'user', content: 'When was the Eiffel Tower completed?' },
      { role: 'assistant', content: '', toolCalls: [{ id: 'call-1', name: WEB_SEARCH_TOOL, args: { query: 'eiffel completed' } }] },
      { role: 'tool', name: WEB_SEARCH_TOOL, tool_call_id: 'call-1', content: renderSourceContext(RECORD.sources) }]);
    expect(outcome.exchanges).toEqual([expect.objectContaining({ id: 'call-1', status: 'completed' })]);
    // The model is asked before anything is searched, and again only after the result exists.
    expect(types(engine).filter(type => /^(provider|tool)\./.test(type)))
      .toEqual(['provider.started', 'provider.completed', 'tool.started', 'tool.completed', 'provider.started', 'provider.completed']);
    await engine.close();
  });

  it('leaves an answer without a call untouched, reads text calls through the host parser, and honors a forced choice', async () => {
    const engine = createExecutionEngine(), search = vi.fn(async () => RECORD);
    const registry = createToolRegistry([searchTool({ search })]), messages = [{ role: 'user', content: 'Hello' }];
    const plain = await run(engine, { registry, messages, generate: async () => ({ content: 'Hi.' }) });
    expect(plain).toMatchObject({ content: 'Hi.', turns: 1, exchanges: [] });
    expect(search).not.toHaveBeenCalled();
    const parsed = await run(engine, { registry, messages, parse: text => text.startsWith('CALL ') ? [{ name: WEB_SEARCH_TOOL, args: { query: text.slice(5) } }] : [],
      generate: async ({ turn }) => ({ content: turn === 0 ? 'CALL paris' : 'Paris [1].' }) });
    expect(parsed.exchanges[0]).toMatchObject({ id: 'call_0_0', args: { query: 'paris' }, status: 'completed' });
    await expect(run(engine, { registry, messages, choice: { name: WEB_SEARCH_TOOL }, generate: async () => ({ content: 'No.' }) }))
      .rejects.toThrow('did not call the requested tool');
    await expect(run(engine, { registry, messages, choice: { name: 'other' }, generate: async () => ({ content: '' }) })).rejects.toThrow('Tool choice');
    // Host policy may constrain what the model asked for before anything is authorized.
    const constrained = await run(engine, { registry, messages, choice: { name: WEB_SEARCH_TOOL },
      resolveCalls: () => [{ id: 'host', name: WEB_SEARCH_TOOL, args: { query: 'approved query' } }],
      generate: async ({ turn }) => ({ content: turn === 0 ? 'I will answer directly.' : 'Done [1].' }) });
    expect(constrained.exchanges[0]).toMatchObject({ id: 'host', args: { query: 'approved query' } });
    expect(search).toHaveBeenLastCalledWith('approved query', expect.objectContaining({ signal: expect.any(AbortSignal) }));
    await engine.close();
  });

  it('returns a refusal to the model unless the host ends the turns, and stops without searching when cancelled', async () => {
    const engine = createExecutionEngine(), search = vi.fn(async () => RECORD);
    const registry = createToolRegistry([searchTool({ authorize: () => false, search })]), messages = [{ role: 'user', content: 'Q' }];
    const call = { content: '', toolCalls: [{ name: WEB_SEARCH_TOOL, args: { query: 'q' } }] };
    const told = await run(engine, { registry, messages, generate: async ({ turn, messages: sent }) => turn === 0 ? call : { content: sent.at(-1).content } });
    expect(told.content).toBe('Error: Host denied tool: web_search');
    await expect(run(engine, { registry, messages, generate: async () => call,
      onExchange: exchange => { if (exchange.status !== 'completed') throw new Error('Search was not authorized'); } })).rejects.toThrow('Search was not authorized');
    expect(search).not.toHaveBeenCalled();

    let release;
    const held = createToolRegistry([searchTool({ authorize: () => new Promise(resolve => { release = resolve; }), search })]);
    const generate = vi.fn(async () => call);
    const stopped = run(engine, { registry: held, messages, generate });
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    engine.cancel(new Error('Response stopped'));
    await expect(stopped).rejects.toThrow('Response stopped');
    release(true); await engine.settle();
    expect(search).not.toHaveBeenCalled();
    expect(generate).toHaveBeenCalledOnce();
    expect(types(engine)).toContain('tool.cancelled');
    await engine.close();
  });
});
