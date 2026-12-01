// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createZeroProvider } from '../../self/zero/provider.js';

const messages = [{ role: 'user', content: 'Read the note' }];
const tools = [{ type: 'function', function: { name: 'Read', description: 'Read a VFS file',
  parameters: { type: 'object', required: ['path'], properties: { path: { type: 'string' } } } } }];
const json = value => new Response(JSON.stringify(value));
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
let generate;
beforeEach(() => {
  vi.stubGlobal('location', { hostname: 'replo.id', protocol: 'https:', origin: 'https://replo.id' });
  generate = vi.fn();
  vi.stubGlobal('fetch', generate);
});
afterEach(() => vi.unstubAllGlobals());

const chat = (provider = createZeroProvider(), config, input = messages, control) => provider.chat(input, config, 'req_one', control);

it('refuses an old hosted Gemini selection before any network request', async () => {
  await expect(chat(undefined, { provider: 'gemini' })).rejects.toThrow('Reploid network');
  expect(generate).not.toHaveBeenCalled();
});

describe('compact Zero external provider preservation', () => {
  const externalConfig = { provider: 'external', id: 'connected-agent', tools };
  const externalReply = () => json({ requestId: 'req_one', sessionId: 'zero:test',
    provider: 'external', model: 'connected-agent', content: 'Ready', toolCalls: [] });
  const local = () => createZeroProvider({ getLocation: () => ({ hostname: '127.0.0.1', protocol: 'http:' }), getSessionId: () => 'zero:test' });

  it('remains loopback-only and cannot fall back to managed inference', async () => {
    await expect(chat(undefined, externalConfig)).rejects.toThrow('loopback');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('keeps native history conversion and existing request/session binding without credential serialization', async () => {
    generate.mockResolvedValue(externalReply());
    const input = [{ role: 'assistant', content: '', toolCalls: [{ id: 'call1', name: 'Read', args: { path: '/note' } }] }];
    await chat(local(), { ...externalConfig, apiKey: 'never-send' }, input);
    const [url, options] = generate.mock.calls[0], body = JSON.parse(options.body);
    expect(url).toBe('/api/external-brain/generate');
    expect(body).toMatchObject({ requestId: 'req_one', sessionId: 'zero:test', modelId: 'connected-agent', tools });
    expect(body.messages[0].tool_calls).toEqual([{ id: 'call1', type: 'function', function: { name: 'Read', arguments: '{"path":"/note"}' } }]);
    expect(options.body).not.toContain('never-send');
  });

  it('retains cancellation DELETE and never delivers late reasoning', async () => {
    const response = deferred();
    generate.mockImplementation(url => url.endsWith('/generate') ? response.promise : Promise.resolve(externalReply()));
    const controller = new AbortController();
    const pending = chat(local(), externalConfig, messages, { signal: controller.signal });
    controller.abort(); response.resolve(externalReply());
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(generate.mock.calls[1]).toEqual(['/api/external-brain/requests/req_one', expect.objectContaining({ method: 'DELETE' })]);
  });
});

describe('compact Zero Reploid network provider', () => {
  const model = { id: 'ready-model', identity: 'sha256:' + 'a'.repeat(64), maxBytes: 4096 };

  it('sends the bounded transcript to the mesh and disposes it without invoking the managed endpoint', async () => {
    const generate = vi.fn(async () => ({ model: model.id, content: 'Ready' }));
    const close = vi.fn(async () => {});
    const fetch = vi.fn();
    const provider = createZeroProvider({ fetch, createMesh: () => ({ generate, close }) });
    const result = await provider.chat([
      { role: 'system', content: 'Keep the result brief.' },
      { role: 'user', content: 'Use a tool.' },
      { role: 'assistant', content: '', toolCalls: [{ id: 'call_1', name: 'Probe', args: {} }] },
      { role: 'tool', name: 'Probe', tool_call_id: 'call_1', content: 'Test result' }
    ], { provider: 'reploid', models: [model] }, 'request');
    expect(result).toMatchObject({ provider: 'reploid', model: model.id, content: 'Ready', toolCalls: [] });
    const [work] = generate.mock.calls[0];
    expect(work.models[0]).toMatchObject(model);
    expect(work.models[0].messages[0].content).toContain('Keep the result brief.');
    const reply = work.models[0].messages.at(-1);
    expect(reply.role).toBe('user');
    expect(JSON.parse(reply.content)).toMatchObject({ role: 'tool', tool_call_id: 'call_1', content: 'Test result' });
    expect(fetch).not.toHaveBeenCalled();
    await provider.dispose();
    expect(close).toHaveBeenCalledOnce();
  });

  it('does not connect when no configured model fits the newest exchange', async () => {
    const createMesh = vi.fn();
    const provider = createZeroProvider({ createMesh });
    await expect(provider.chat([{ role: 'user', content: 'x'.repeat(5000) }],
      { provider: 'reploid', models: [model] }, 'request')).rejects.toThrow('No configured Reploid model fits');
    expect(createMesh).not.toHaveBeenCalled();
  });
});

describe('mesh conversation history', () => {
  const config = { provider: 'reploid', models: [{ id: 'fixture', maxBytes: 1024 * 1024 }] };
  let provider;
  beforeEach(() => {
    generate.mockResolvedValue({ model: 'fixture', content: 'Done' });
    provider = createZeroProvider({ createMesh: () => ({ generate, close: async () => {} }) });
  });

  it('keeps all system instructions and the most recent whole exchanges without mutating full history', async () => {
    const history = [{ role: 'system', content: 'Preserve work' }, ...Array.from({ length: 40 }, (_, i) => [
      { role: 'user', content: `Question ${i}` }, { role: 'assistant', content: `Answer ${i}` }
    ]).flat(), { role: 'system', content: 'Keep attribution' }, { role: 'user', content: 'Current question' }];
    const original = structuredClone(history);
    await chat(provider, config, history);
    const wire = generate.mock.calls[0][0].models[0].messages;
    expect(wire).toHaveLength(64);
    expect(wire[0].content).toContain('Preserve work');
    expect(wire[0].content).toContain('Keep attribution');
    expect(wire.slice(1)).toEqual([...history.slice(19, -2), history.at(-1)]);
    expect(history).toEqual(original);
  });

  it('drops oldest whole exchanges for the character budget, never a tool call without all replies', async () => {
    const calls = [{ id: 'read1', name: 'Read', args: { path: '/first' } }, { id: 'read2', name: 'Read', args: { path: '/second' } }];
    const exchange = [
      { role: 'user', content: 'Read both notes' }, { role: 'assistant', content: '', toolCalls: calls },
      { role: 'tool', name: 'Read', tool_call_id: 'read1', content: 'x'.repeat(25000) },
      { role: 'tool', name: 'Read', tool_call_id: 'read2', content: 'y'.repeat(25000) },
      { role: 'assistant', content: 'Both notes read' }
    ];
    const history = [{ role: 'user', content: 'Old question' }, { role: 'assistant', content: 'old'.repeat(25000) },
      ...exchange, { role: 'user', content: 'Continue' }];
    await chat(provider, config, history);
    const wire = generate.mock.calls[0][0].models[0].messages;
    expect(wire.slice(1).map(message => message.role)).toEqual(['user', 'assistant', 'user', 'user', 'assistant', 'user']);
    expect(JSON.parse(wire[2].content).toolCalls).toEqual(calls);
    expect(wire.slice(3, 5).map(message => JSON.parse(message.content))).toEqual(exchange.slice(2, 4));
    expect(wire.reduce((sum, message) => sum + message.content.length, 0)).toBeLessThanOrEqual(120000);
    expect(new TextEncoder().encode(JSON.stringify(wire)).length).toBeLessThanOrEqual(1024 * 1024);
  });

  it('drops a whole old tool-heavy exchange rather than retaining orphaned results to fill the budget', async () => {
    const calls = Array.from({ length: 30 }, (_, i) => ({ id: `call${i}`, name: 'Read', args: {} }));
    const batch = [{ role: 'user', content: 'Old batch' }, { role: 'assistant', content: '', toolCalls: calls },
      ...calls.map(call => ({ role: 'tool', name: call.name, tool_call_id: call.id, content: 'result' }))];
    const history = [...batch, ...Array.from({ length: 16 }, (_, i) => [
      { role: 'user', content: `Question ${i}` }, { role: 'assistant', content: `Answer ${i}` }
    ]).flat(), { role: 'user', content: 'Current question' }];
    await chat(provider, config, history);
    expect(generate.mock.calls[0][0].models[0].messages.slice(1)).toEqual(history.slice(batch.length));
  });

  it('never slices the latest tool-heavy exchange when it alone exceeds the message budget', async () => {
    const calls = Array.from({ length: 62 }, (_, i) => ({ id: `call${i}`, name: 'Read', args: {} }));
    const input = [{ role: 'user', content: 'Current batch' }, { role: 'assistant', content: '', toolCalls: calls },
      ...calls.map(call => ({ role: 'tool', name: call.name, tool_call_id: call.id, content: 'result' }))];
    await expect(chat(provider, config, input)).rejects.toThrow('No configured Reploid model fits');
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    [{ role: 'user', content: 4 }],
    [{ role: 'user', content: 'old', toolCalls: [] }],
    [{ role: 'user', content: 'old' }, { role: 'tool', content: 'orphan', name: 'Read', tool_call_id: 'none' }],
    [{ role: 'user', content: 'old' }, { role: 'assistant', content: '', toolCalls: [{ id: 'missing', name: 'Read', args: {} }] }],
    [{ role: 'user', content: 'old' }, { role: 'assistant', content: '', toolCalls: [{ id: 'bad', name: 'Read', args: null }] }]
  ].map(old => [old]))('rejects malformed older history before it can be omitted: %j', async old => {
    const history = [...old, ...Array.from({ length: 40 }, () => messages[0]), { role: 'user', content: 'latest' }];
    await expect(chat(provider, config, history)).rejects.toThrow(/Zero/i);
    expect(generate).not.toHaveBeenCalled();
  });

  it.each([31, 40])('continues the actual agent after %i saved exchanges while retaining its complete stored history', async count => {
    const { createZeroAgent } = await import('../../self/zero/agent.js');
    const history = Array.from({ length: count }, (_, i) => [
      { role: 'user', content: `Question ${i}` }, { role: 'assistant', content: `Answer ${i}` }
    ]).flat();
    let saved = JSON.stringify({ schema: 'reploid.zero/v1', messages: history });
    const agent = await createZeroAgent({ config: { ...config, systemPrompt: 'Preserve work' }, provider,
      tools: { schemas: () => [], execute: vi.fn(), dispose: vi.fn() },
      store: { read: async () => saved, write: async (_path, value) => { saved = value; } } });
    try {
      const result = await agent.run('Continue this conversation');
      expect(result.status).toBe('completed');
      expect(result.messages).toEqual([...history, { role: 'user', content: 'Continue this conversation' }, { role: 'assistant', content: 'Done' }]);
      expect(JSON.parse(saved).messages).toEqual(result.messages);
      const wire = generate.mock.calls[0][0].models[0].messages;
      expect(wire).toHaveLength(64);
      expect(wire.at(-1)).toEqual({ role: 'user', content: 'Continue this conversation' });
      expect(wire.slice(1, -1)).toEqual(history.slice(-62));
    } finally { await agent.dispose(); }
  });

});
