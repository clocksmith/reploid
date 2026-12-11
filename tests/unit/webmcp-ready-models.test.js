import { describe, expect, it, vi } from 'vitest';
import { projectReadyModels } from '../../apps/poolday/host/decisions/ready-models.js';
import { READY_MODELS_TOOL, registerReadyModelsTool } from '../../apps/poolday/host/webmcp-tools.js';

const catalog = [
  { id: 'net', name: 'Net', identity: 'sha256:net', networkAvailability: 'ready', availability: 'ready', reachableProviderIds: ['peer-secret'] },
  { id: 'here', name: 'Here', identity: 'sha256:here', localCached: true, availability: 'cached' },
  { id: 'both', name: 'Both', identity: 'sha256:both', networkAvailability: 'ready', localReady: true },
  { id: 'busy', name: 'Busy', networkAvailability: 'busy', availability: 'busy' },
  { id: 'loading', name: 'Loading', networkAvailability: 'loading' },
  { id: 'download', name: 'Download', source: { baseUrl: 'https://models.example/base/' }, availability: 'unavailable' },
  { id: 'private', name: 'Private', networkAvailability: 'ready', fleet: { requester: { participantId: 'owner-secret' } } },
  { id: 'split', name: 'Split', selectionId: 'split/route', networkAvailability: 'ready', partition: { participantA: 'a', participantB: 'b' } },
  { id: 'tuned', name: 'Tuned', networkAvailability: 'ready', adapters: [{ id: 'adapter' }] },
];

describe('projectReadyModels', () => {
  it('lists only whole models that are ready on the public network or stored on this computer', () => {
    expect(projectReadyModels({ models: catalog, discoveryPhase: 'observed' })).toEqual({
      discovery: 'observed',
      models: [
        { id: 'net', name: 'Net', where: ['public-network'] },
        { id: 'here', name: 'Here', where: ['this-device'] },
        { id: 'both', name: 'Both', where: ['public-network', 'this-device'] },
      ],
    });
  });

  it('carries no computer, owner or route identifier', () => {
    const text = JSON.stringify(projectReadyModels({ models: catalog, discoveryPhase: 'observed' }));
    for (const secret of ['peer-secret', 'owner-secret', 'sha256:', 'split/route', 'participantA']) expect(text).not.toContain(secret);
  });

  it('reports an empty list and the discovery phase while nothing is ready', () => {
    expect(projectReadyModels({ models: [catalog[3]], discoveryPhase: 'searching' })).toEqual({ discovery: 'searching', models: [] });
    expect(projectReadyModels({ models: [], discoveryPhase: 'something-new' })).toEqual({ discovery: 'unknown', models: [] });
    expect(projectReadyModels(null)).toEqual({ discovery: 'unknown', models: [] });
  });

  it('lists one exact model once', () => {
    const twice = [catalog[0], { ...catalog[0] }];
    expect(projectReadyModels({ models: twice }).models).toHaveLength(1);
  });
});

describe('registerReadyModelsTool', () => {
  const contextWith = (registerTool) => ({ registerTool });

  it('registers one read-only tool that answers from the live session state', async () => {
    let state = { models: [], discoveryPhase: 'searching' };
    const registerTool = vi.fn(async () => {});
    const remove = registerReadyModelsTool({ getState: () => state }, { modelContext: contextWith(registerTool) });
    expect(registerTool).toHaveBeenCalledTimes(1);
    const [tool, options] = registerTool.mock.calls[0];
    expect(tool.name).toBe(READY_MODELS_TOOL);
    expect(tool.annotations).toEqual({ readOnlyHint: true });
    expect(tool.inputSchema).toEqual({ type: 'object', properties: {}, additionalProperties: false });
    expect(tool.description.length).toBeGreaterThan(0);
    expect(JSON.parse(await tool.execute({}, { signal: new AbortController().signal }))).toEqual({ discovery: 'searching', models: [] });
    state = { models: [catalog[0]], discoveryPhase: 'observed' };
    expect(JSON.parse(await tool.execute({}, { signal: new AbortController().signal })).models).toEqual([{ id: 'net', name: 'Net', where: ['public-network'] }]);
    expect(options.signal.aborted).toBe(false);
    remove();
    expect(options.signal.aborted).toBe(true);
  });

  it('finds the browser entry point on the document', () => {
    const registerTool = vi.fn(async () => {});
    registerReadyModelsTool({ getState: () => ({}) }, { scope: { document: { modelContext: contextWith(registerTool) } } });
    expect(registerTool).toHaveBeenCalledTimes(1);
  });

  it('removes the tool by name on a browser that has no registration signal', () => {
    const unregisterTool = vi.fn();
    registerReadyModelsTool({ getState: () => ({}) }, { scope: { navigator: { modelContext: { registerTool: vi.fn(), unregisterTool } } } })();
    expect(unregisterTool).toHaveBeenCalledWith(READY_MODELS_TOOL);
  });

  it('does nothing without WebMCP or without a session', () => {
    expect(() => registerReadyModelsTool({ getState: () => ({}) }, { scope: { document: {}, navigator: {} } })()).not.toThrow();
    const registerTool = vi.fn();
    registerReadyModelsTool(undefined, { modelContext: contextWith(registerTool) })();
    expect(registerTool).not.toHaveBeenCalled();
  });

  it('survives a browser that refuses the registration', async () => {
    const thrown = contextWith(() => { throw new TypeError('refused'); });
    expect(() => registerReadyModelsTool({ getState: () => ({}) }, { modelContext: thrown })()).not.toThrow();
    const rejected = contextWith(() => Promise.reject(new DOMException('duplicate', 'InvalidStateError')));
    expect(() => registerReadyModelsTool({ getState: () => ({}) }, { modelContext: rejected })()).not.toThrow();
    await Promise.resolve();
  });
});
