// @vitest-environment node
import { expect, it } from 'vitest';
import { recordedAdapterText } from '../../apps/poolday/ui/pool-home/execution-ribbon.js';

it('names the adapter a completed answer recorded, never one it only requested', () => {
  const model = { adapters: [{ name: 'Named adapter', identity: 'sha256:' + 'b'.repeat(64), manifest: { version: '1.0.0' } }] };
  expect(recordedAdapterText({ status: 'completed', execution: { adapterIdentities: [model.adapters[0].identity] } }, model))
    .toBe(`Named adapter · v1.0.0 · ${model.adapters[0].identity}`);
  expect(recordedAdapterText({ status: 'completed', execution: {} }, model)).toBe('Adapter not recorded');
  expect(recordedAdapterText({ status: 'completed', execution: { adapterIdentities: [] } }, model)).toBe('No adapter recorded');
  expect(recordedAdapterText({ status: 'executing', execution: { adapterIdentities: [model.adapters[0].identity] } }, model)).toBeNull();
  expect(recordedAdapterText({ status: 'completed', execution: { adapterIdentities: [] } }, { adapters: [] })).toBeNull();
});
