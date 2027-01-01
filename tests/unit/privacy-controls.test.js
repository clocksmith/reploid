import { it, expect, vi } from 'vitest';
import { answerPrivacy, presetForPolicy, policyForPreset, namedPrivacyPreset } from '../../apps/poolday/ui/pool-home/privacy-controls.js';
import { createConversationController } from '../../apps/poolday/host/decisions/conversation-controller.js';
import { createExecutionPolicy, PROTECTIONS } from '../../packages/reploid/src/chat/execution-policy.js';
import { PROTECTION_DISPLAY, ROUTE_DISPLAY, splitReadersLine } from '../../packages/reploid/src/inference/protections.js';
import releases from '../../shared/config/partition-releases.json' with { type: 'json' };
import { createInference } from '../../packages/reploid/src/inference/index.js';
import { orderedChatModel } from '../fixtures/ordered-chat-model.js';

const desktop = { id: 'peer:' + 'd'.repeat(24), label: 'Studio' };
const open = createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'open', ids: [] } });
// Keep an exact release fixture even when production approvals are added or withdrawn.
vi.mock('../../shared/config/partition-releases.json', () => ({ default: { approvals: [{
  modelId: 'split-model', modelIdentity: 'sha256:' + 'b'.repeat(64), adapterIdentities: [],
  partition: { planId: 'sha256:' + 'a'.repeat(64), participantA: 'peer:' + '1'.repeat(24), participantB: 'peer:' + '2'.repeat(24) },
  evidence: 'exact-route fixture'
}] } }));
const [approved] = releases.approvals;
const staged = { id: approved.modelId, identity: approved.modelIdentity, partition: approved.partition, networkAvailability: 'ready' };
// "Who can read it?" as the conversation controller stages it (host/decisions/conversation-controller.js); the React
// dialog renders exactly these rows.
const dialog = ({ model = null, privacy = open, location, discoveryScope } = {}) => {
  const state = { models: model ? [model] : [], threads: [], runningIds: [], network: { discoveryScope },
    ownerPairing: { paired: true, hostParticipantId: desktop.id, hostLabel: desktop.label } };
  const viewState = { privacy, ...(model ? { chosenModel: model } : {}), ...(location ? { executionLocation: location } : {}) };
  const controller = createConversationController({ getState: () => state, subscribe: () => () => {} }, { viewState, href: () => 'http://localhost/' });
  controller.openPrivacy();
  return { controller, viewState, state, view: () => controller.getSnapshot().privacy };
};

it('lists four protections with their shared lines, the applicable routes, and keeps only-your-devices a participants choice', async () => {
  const { controller, viewState, view } = dialog();
  // Four protections in the shared order, each with its shared label and line; only plaintext runs in this browser.
  expect(view().protections.map(row => row.value)).toEqual(PROTECTIONS);
  for (const row of view().protections) expect(row.title).toBe(PROTECTION_DISPLAY[row.value].label);
  expect(view().protection).toBe('plaintext');
  const plaintext = view().protections[0];
  expect(plaintext.disabled).toBe(false);
  expect(plaintext.status).toBe(PROTECTION_DISPLAY.plaintext.line);
  for (const row of view().protections.slice(1)) {
    expect(row.disabled).toBe(true);
    expect(row.status.startsWith(PROTECTION_DISPLAY[row.value].line)).toBe(true);
    expect(row.status.slice(PROTECTION_DISPLAY[row.value].line.length)).toMatch(/^ Unavailable: \S.+\.$/);
  }
  expect(view().protections.find(row => row.value === 'attested').status).toContain('No attested route is enabled');
  // No bare "Private" or "Confidential" labels, and no "Your computers or the network".
  expect(JSON.stringify(view())).not.toMatch(/\b(Private|Confidential)\b|Your computers or the network/);
  expect(view().routes.map(row => row.value)).toEqual(['local', 'remote', 'auto']);
  expect(view().routes.map(row => row.title)).toEqual(['local', 'remote', 'auto'].map(name => ROUTE_DISPLAY[name].label));
  expect(view().routes.every(row => !row.disabled)).toBe(true);
  expect(view().route).toBe('auto');
  expect(view().splitNote).toBe('');
  // Only your computers: a participants choice beside the route, needing the paired desktop.
  expect(view().ownDevicesOption.disabled).toBe(false);
  expect(view().ownDevicesOption.status).toBe('Include your paired desktop.');
  // Only the checked choice's exposure statement is shown.
  expect(view().preset).toBe('standard');
  expect(view().note).toBe('Relays may see model identity, timing and message sizes.');
  // This computer: a local-only route; the participants choice does not apply.
  controller.pickRoute('local');
  expect(view().ownDevicesOption.disabled).toBe(true);
  expect(view().answer).toBe('Nothing leaves this computer.');
  // Only your computers with one computer: plaintext, the paired desktop the one named participant, route remote.
  controller.pickRoute('remote'); controller.setOwnDevices(true);
  controller.applyPrivacy();
  await vi.waitFor(() => expect(view().open).toBe(false));
  expect(viewState.privacy).toMatchObject({ placement: 'network-allowed', recipients: { kind: 'named', ids: [desktop.id] }, computation: 'plaintext' });
  expect(presetForPolicy(viewState.privacy, [desktop.id])).toBe('own-devices');
  expect(presetForPolicy(createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'named', ids: ['peer:' + 'e'.repeat(24)] } }), [desktop.id])).toBe('standard');
  // Even when chosen, an unavailable protection is refused rather than stored as plaintext.
  controller.openPrivacy(); controller.pickProtection('homomorphic'); controller.applyPrivacy();
  await vi.waitFor(() => expect(view().error).toMatch(/Compute on encrypted data is unavailable here/));
  expect(() => policyForPreset('no-device', open)).toThrow(/Choose where it runs/);
  // A policy outside these choices is shown read-only, not converted.
  const fixed = dialog({ privacy: { ...open, retention: 'ephemeral' } });
  expect(fixed.view().editable).toBe(false);
  expect(fixed.view().error).toContain('read-only');
});

it('names all private split readers and refuses to apply the stale selection in a public room', async () => {
  const model = orderedChatModel();
  const { controller, state, view } = dialog({ model, location: 'network', discoveryScope: 'private' });
  expect(view().routes).toMatchObject([{ value: 'split', disabled: false }]);
  expect(view().splitNote).toBe(splitReadersLine(3));
  // A stage that restarted keeps the choice: the next question continues on the split as it is offered now.
  state.models = [orderedChatModel({ tag: 'restarted' })];
  controller.openPrivacy();
  expect(view().routes).toMatchObject([{ value: 'split', disabled: false }]);
  state.models = [model];
  state.network.discoveryScope = 'public';
  controller.applyPrivacy();
  await vi.waitFor(() => expect(view().error).toMatch(/No split route is ready/));
  const picker = dialog({ discoveryScope: 'private' });
  picker.state.models = [model];
  picker.controller.pickRoute('remote');
  expect(picker.view().splitModelChoice).toBe(true);
  picker.state.network.discoveryScope = 'public';
  picker.controller.pickRoute('auto');
  expect(picker.view().splitModelChoice).toBe(false);
});

it('only offers a released public split for the exact ready model and names its readers', async () => {
  const { controller, view, state, viewState } = dialog({ model: staged, location: 'network' });
  expect(view().route).toBe('split');
  expect(view().routes).toMatchObject([{ value: 'split', disabled: false }]);
  expect(view().splitNote).toBe(splitReadersLine(2));
  controller.pickRoute('split-local-edges');
  controller.setOwnDevices(true);
  expect(view().route).toBe('split');
  expect(view().ownDevices).toBe(false);
  controller.applyPrivacy();
  await vi.waitFor(() => expect(view().open).toBe(false));
  expect(viewState.executionLocation).toBe('network');
  controller.openPrivacy();
  const before = viewState.privacy;
  state.models = [];
  controller.applyPrivacy();
  await vi.waitFor(() => expect(view().error).toMatch(/No split route is ready/));
  expect(viewState.privacy).toBe(before);
});

it('offers the model picker instead of a dead split row when a released split is present', () => {
  const { controller, state, view } = dialog();
  state.models = [staged];
  controller.pickRoute('remote');
  expect(view().routes.map(row => row.value)).toEqual(['local', 'remote', 'auto']);
  expect(view().splitModelChoice).toBe(true);
});

it('names the thread protection on the composer chip', () => {
  expect(namedPrivacyPreset(open, {})).toMatchObject({ preset: 'standard', protection: 'plaintext', label: 'Standard' });
  expect(namedPrivacyPreset(createExecutionPolicy(), {}).label).toBe('Standard · Your computers');
  expect(namedPrivacyPreset({ ...open, retention: 'ephemeral' }, {}).label).toBe('Fixed requirements');
});

it('shows who could read an answer and only what this browser checked, from the execution receipt', async () => {
  const identity = 'sha256:' + 'a'.repeat(64);
  const inference = createInference({
    resolveRoute: () => ({ shape: 'local', backend: 'doppler-plaintext/v1' }),
    execute: async () => ({ modelId: 'm', modelIdentity: identity, adapterIdentities: [], content: 'answer', execution: { stopReason: 'eos-token' } })
  });
  const plan = await inference.prepare({ model: { id: 'm', identity }, execution: { protection: 'plaintext', route: 'local', allowMetadata: [] } });
  const local = await (await inference.run({ planId: plan.id, requestId: 'local-1', input: { messages: [{ role: 'user', content: 'q' }] } })).result;
  const [summary, detail] = answerPrivacy({ receipt: local.executionReceipt }, {});
  expect(summary).toBe('Readable by This computer');
  expect(detail).toMatch(/^Protection: Standard\. Readable by This computer\./);
  expect(detail).toContain('Checked here: content stayed on this computer, model identity, adapters, streamed text');
  expect(detail).toContain('Not checked: recipient conduct, erasure, correct computation');
  expect(detail).not.toContain('Exposed');
  const remote = structuredClone(local.executionReceipt);
  remote.route = { ...remote.route, shape: 'remote', participants: ['a', 'b'] };
  remote.disclosure = { ...remote.disclosure, metadata: { ...remote.disclosure.metadata, items: ['model-id', 'timing', 'length'] } };
  const state = { computerLabels: new Map([['a', 'Studio'], ['b', 'Workstation']]) };
  expect(answerPrivacy({ receipt: remote }, state)[0]).toBe('Readable by 2 computers');
  expect(answerPrivacy({ receipt: remote }, state)[1]).toMatch(/^Protection: Standard\. Readable by Studio · Workstation\. Exposed: model identity, timing, message sizes\./);
  expect(answerPrivacy({ receipt: { ...remote, schema: 'reploid.execution-receipt/v1' } }, state)[0]).toBe('Disclosure unrecorded');
  expect(answerPrivacy({ receipt: { ...remote, route: null } }, state)[0]).toBe('Disclosure unrecorded');
  // Who read it, for the icon beside the line: a shield only where the content stayed on this computer.
  expect(answerPrivacy({ receipt: local.executionReceipt }, {})[2]).toBe('device');
  expect(answerPrivacy({ receipt: remote }, state)[2]).toBe('readers');
  expect(answerPrivacy({ receipt: { ...remote, route: null } }, state)[2]).toBe('unrecorded');
  expect(local.executionReceipt).toMatchObject({ routeKind: 'local', issuedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/) });
});
