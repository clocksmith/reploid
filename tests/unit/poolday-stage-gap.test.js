// Critical user journey NET-02 (docs/critical-user-journeys.json): a page that lacks a stage of a split model names it.
import { describe, expect, it } from 'vitest';
import { LOCAL_DOPPLER_MODELS } from '../../shared/config/doppler-local-models.js';
import { projectComputers } from '../../apps/poolday/host/decisions/computers.js';
import { projectExecutionRibbon } from '../../apps/poolday/ui/pool-home/execution-ribbon.js';
import { failureLabel } from '../../apps/poolday/ui/pool-home/message-list.js';
import { projectNetworkPeers } from '../../apps/poolday/ui/pool-home/network-controls.js';
import { splitConnectingText, splitGap, stageGapSentence, stagePreparing } from '../../apps/poolday/ui/pool-home/stage-gap.js';
import { createTranscript } from '../../apps/poolday/host/decisions/transcript.js';

const row = LOCAL_DOPPLER_MODELS.find(model => model.partitionPlans?.three && model.partitionPlans?.pooled);
const three = row.partitionPlans.three.partitionPlanId, pooled = row.partitionPlans.pooled.partitionPlanId;
const offer = { id: row.id, identity: row.identity };
const stage = (index, planId = three, phase = 'ready') => ({ transportId: `t${index}-${phase}`, participantId: `p${index}`, available: true,
  description: { index, phase, offer, models: planId && phase === 'ready' ? [{ ...offer, index, planId, availability: 'ready' }] : [] } });
const room = (partitionPeers, network = {}, models = []) => ({ models: [{ ...row, availability: 'unavailable' }, ...models],
  network: { discoveryScope: 'private', models: LOCAL_DOPPLER_MODELS, partitionPeers, ...network } });
const said = (...args) => stageGapSentence(splitGap(room(...args), row));

describe('the stage a split model waits for', () => {
  it('is counted from 1, and one nobody has comes before one on its way', () => {
    expect(said([stage(0), stage(1)])).toBe('No computer found for stage 3 of 3.');
    expect(said([stage(1)])).toBe('No computer found for stages 1 and 3 of 3.');
    expect(said([stage(0), stage(1), stage(2, null, 'loading')])).toBe('Stage 3 of 3 is preparing…');
    expect(said([stage(0), stage(1, null, 'loading'), stage(2, null, 'loading')])).toBe('Stages 2 and 3 of 3 are preparing…');
    expect(said([stage(0), stage(1, null, 'loading')])).toBe('No computer found for stage 3 of 3.');
    expect(said([stage(0), stage(1), stage(2, null, 'failed')])).toBe('Stage 3 of 3 is not ready.');
    expect(said([stage(0), stage(1), stage(2)])).toBe('');
    expect(said([])).toBe('');
  });

  it('is not guessed: not with two plans partly here, for another model, or while a route is offered', () => {
    expect(said([stage(0), stage(1, pooled)])).toBe('');
    expect(stageGapSentence(splitGap(room([stage(0), stage(1, pooled)]), { ...offer, partition: { planId: pooled } }))).toBe('No computer found for stage 1 of 2.');
    expect(splitGap(room([stage(0)]), { ...offer, identity: 'sha256:' + 'e'.repeat(64) })).toBeNull();
    expect(splitGap({ network: null }, row)).toBeNull();
    for (const availability of ['ready', 'busy']) expect(said([stage(0)], {}, [{ ...row, availability, partition: { planId: three } }])).toBe('');
  });

  it('is named in a public room only for a released plan, since no other can be used there', () => {
    expect(said([stage(0, pooled)], { discoveryScope: 'public' })).toBe('No computer found for stage 2 of 2.');
    expect(said([stage(0)], { discoveryScope: 'public' })).toBe('');
  });

  it('counts the stage this browser itself prepares, which discovery does not list', () => {
    const own = { partition: true, phase: 'ready', modelId: row.id, descriptor: { index: 1, planId: three, modelIdentity: row.identity } };
    expect(said([stage(0)], { contribution: own })).toBe('No computer found for stage 3 of 3.');
    expect(said([], { contribution: own })).toBe('No computer found for stages 1 and 3 of 3.');
    // Until its stage is prepared this browser does not know which one it will be, so nothing is called absent.
    expect(said([stage(0)], { contribution: { ...own, phase: 'loading', descriptor: null } })).toBe('');
    expect(said([stage(0)], { contribution: { ...own, modelId: 'other', descriptor: null } })).toBe('No computer found for stages 2 and 3 of 3.');
  });
});

describe('a split whose stages are all ready while no route is listed yet', () => {
  const waits = (...args) => splitConnectingText(room(...args), row), all = [stage(0), stage(1), stage(2)];
  const text = 'All 3 stages are ready. Waiting for them to connect…', two = 'All 2 stages are ready. Waiting for them to connect…';

  it('is said from the last ready stage until the route is there', () => {
    expect(waits([stage(0), stage(1), stage(2, null, 'loading')])).toBe('');
    expect(waits(all)).toBe(text);
    expect(waits(all, {}, [{ ...row, availability: 'unavailable', partition: { planId: three } }])).toBe(text);
    for (const availability of ['ready', 'busy']) expect(waits(all, {}, [{ ...row, availability, partition: { planId: three } }])).toBe('');
    expect(waits([stage(0), stage(1)])).toBe('');
    expect(waits([])).toBe('');
    expect(splitConnectingText({ network: null }, row)).toBe('');
  });

  it('is not guessed between two plans, and in a public room only said of a released one', () => {
    const both = [stage(0, pooled), stage(1, pooled)];
    expect(waits([...all, ...both])).toBe('');
    expect(splitConnectingText(room([...all, ...both]), { ...offer, partition: { planId: pooled } })).toBe(two);
    expect(waits(all, { discoveryScope: 'public' })).toBe('');
    expect(waits(both, { discoveryScope: 'public' })).toBe(two);
  });

  it('counts the stage this browser itself holds, once it is prepared', () => {
    const own = { partition: true, phase: 'ready', modelId: row.id, descriptor: { index: 2, planId: three, modelIdentity: row.identity } };
    expect(waits([stage(0), stage(1)], { contribution: own })).toBe(text);
    expect(waits([stage(0), stage(1)], { contribution: { ...own, phase: 'loading', descriptor: null } })).toBe('');
  });
});

describe('where the page names it', () => {
  const details = (...args) => projectNetworkPeers(room(...args)).map(peer => peer.detail);

  it('tells it on the computer that holds a stage, in the same numbers as that stage', () => {
    expect(details([stage(0), stage(1)])).toEqual(Array(2).fill('Stage prepared. No computer found for stage 3 of 3.'));
    const waiting = stage(1, null, 'waiting');
    // A stage that is not prepared is not called so, and is not told to wait for itself.
    expect(details([stage(0), waiting])).toEqual(['Stage prepared. No computer found for stage 3 of 3.', 'Waiting for other stages. No computer found for stage 3 of 3.']);
    expect(details([stage(0), waiting, stage(2)])[1]).toBe('Connected. Waiting for the other model stages to form a complete route.');
    expect(details([stage(0), stage(1), stage(2)])[0]).toBe('Model stage prepared; a complete route is required to answer.');
    // A computer of a split that is complete waits for nothing, also while another split of the model is partly here.
    const whole = { ...row, availability: 'ready', partition: { planId: pooled } };
    expect(details([stage(0, pooled), stage(1, pooled), stage(2)], {}, [whole])).toEqual([...Array(2).fill('Model stage prepared; a complete route is required to answer.'),
      'Stage prepared. No computer found for stages 1 and 2 of 3.']);
    const view = projectComputers(room([stage(0), stage(1)]));
    expect(view.peers.find(peer => peer.id === 't1-ready').connection).toContainEqual(['Execution', 'Stage 2']);
  });

  it('does not report a model as preparing while a stage has no computer', () => {
    const label = peers => projectExecutionRibbon(room(peers)).statusLabel;
    expect([label([stage(0), stage(1), stage(2, null, 'loading')]), label([stage(0), stage(1, null, 'loading')])]).toEqual(['Preparing model', 'No model ready']);
    expect(stagePreparing(room([stage(2, null, 'loading')]), [row])).toBe(true);
    expect(stagePreparing(room([stage(2, null, 'loading')]), [{ id: 'other', identity: row.identity }])).toBe(false);
  });
});

describe('a split answer that lost a stage', () => {
  const gap = { stages: 2, ready: [0], loading: [], notServing: [], missing: [1] }, stopped = { ...gap, missing: [], notServing: [1] };
  const error = 'A contributor disconnected. The attempt was interrupted; remote cleanup is not confirmed.';
  const label = (stageGap, hasOutput, fields = {}) => failureLabel({ status: 'failed', error, execution: stageGap && { stageGap }, ...fields }, { hasOutput });

  it('names the stage in the one line of the answer', () => {
    expect([label(gap, true), label(gap, false)]).toEqual(['Connection to stage 2 of 2 lost. Partial answer unverified.', 'Connection to stage 2 of 2 lost.']);
    expect([label(stopped, true), label(stopped, false)]).toEqual(['Stage 2 of 2 stopped serving. Partial answer unverified.', 'Stage 2 of 2 stopped serving.']);
    expect(label({ ...stopped, stages: 3, notServing: [2], loading: [1] }, false)).toBe('Stages 2 and 3 of 3 stopped serving.');
    expect([label(null, true), label(null, false)]).toEqual(['Connection lost. Partial answer unverified.', 'Connection lost.']);
    expect(label(gap, true, { error: 'Partition peer declined or failed request' })).toBe('Connection to stage 2 of 2 lost. Partial answer unverified.');
    expect(label(null, true, { error: 'Partition peer declined or failed request' })).toBe('This answer could not finish.');
  });

  it('leaves a stop, a limit and a refusal as they are', () => {
    for (const fields of [{ status: 'cancelled' }, { error: 'Disclosure declined' }, { error: 'Provider is busy' },
      { error: 'Ordered output allocation exceeded' },
      { execution: { stageGap: gap, stopReason: 'max-tokens' } }]) {
      const { execution, ...rest } = fields, attempt = { status: 'failed', error, ...rest };
      expect(failureLabel({ ...attempt, execution: { ...execution, stageGap: gap } })).toBe(failureLabel({ ...attempt, execution: { ...execution, stageGap: undefined } }));
    }
  });

  it('reaches the conversation when the record changes, with the note that nothing was resent', () => {
    const attempt = { id: 'a', responseId: 'm2', status: 'failed', error: 'Partition peer declined or failed request', createdAt: 1, finishedAt: 2, request: { messages: [] },
      execution: { provider: 'peer', placement: 'ordered-layer-partition' } };
    const threadWith = item => ({ id: 't', model: row, messages: [{ id: 'm1', role: 'user', content: 'Q' }, { id: 'm2', role: 'assistant', content: 'Half', attemptId: 'a' }], attempts: [item] });
    const transcript = createTranscript();
    const last = item => { const thread = threadWith(item); return transcript.update(thread, { usable: true, busy: false, state: { ...room([]), activeThread: thread } }).at(-1); };
    const before = last(attempt), after = last({ ...attempt, execution: { ...attempt.execution, stageGap: gap } });
    expect([before.systemText, after.systemText]).toEqual(['This answer could not finish.', 'Connection to stage 2 of 2 lost. Partial answer unverified.']);
    expect(before.activity.details).not.toContain('Nothing was resent.');
    expect(after.activity.details).toContain('Nothing was resent.');
  });
});
