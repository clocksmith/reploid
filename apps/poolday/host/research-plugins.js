import { openPluginSession } from '../../../packages/reploid/src/plugins/index.js';
import { validateExecutionPolicy, createExecutionPolicy } from '../../../packages/reploid/src/execution/index.js';
import { askNetwork } from '../providers/network-answer.js';
import { offerAvailability, offersOfPeer } from '../../../packages/reploid/src/contracts/computer-records.js';
import { modelImitationPlugin } from '../plugins/model-imitation/plugin.js';
import protocol from '../plugins/model-imitation/protocol.json' with { type: 'json' };

const PREFIX = 'reploid.plugin-session:';
const LAST = 'reploid.plugin-latest:model-imitation';
const assert = (ok, message) => { if (!ok) throw new Error(message); };
const modelBinding = model => ({ id: model.id, name: model.name, identity: model.identity });
const randomBelow = limit => {
  const ceiling = Math.floor(0x100000000 / limit) * limit;
  let value;
  do { value = crypto.getRandomValues(new Uint32Array(1))[0]; } while (value >= ceiling);
  return value % limit;
};

/** Exact-model host port: each study request is Reploid peer inference, through the same client API as conversations.
 * No plugin receives a swarm, credential, arbitrary fetch, or storage handle. */
export function createResearchPlugins({ chat, swarm, storage }) {
  const store = {
    async load(id) { const value = storage.getItem(PREFIX + id); return value ? JSON.parse(value) : null; },
    async save(id, value) { storage.setItem(PREFIX + id, JSON.stringify(value)); storage.setItem(LAST, id); }
  };
  const models = () => chat.getState().models.filter(model => !model.partition && !model.adapters?.length && model.provider === 'doppler');
  // A page asking a Node server (?server=) sees none of the server's computers, so a study there has no recipients.
  const recipients = (model, peers = swarm?.getState?.().consumer?.peers || []) => [...new Set(peers.filter(peer => peer.model === model.id
    // Capacity now comes from the peer's current inference offer, never its advertised role.
    && peer.modelIdentity === model.identity && offerAvailability({ offers: offersOfPeer(peer) }, 'inference', Date.now()).available && peer.readiness === 'ready'
    && peer.availableSlots > 0 && !peer.adapterIdentities?.length && peer.blocked !== true
    && peer.identityVerified === true && peer.admissionProtocol === 2 && peer.participantId)
    .map(peer => peer.participantId))];
  const open = async (sessionId, config) => {
    // The saved consent/configuration, not mutable UI controls, owns each capability invocation.
    const frozen = config || (await store.load(sessionId))?.config;
    assert(frozen, 'Study configuration missing');
    const generate = async (input, { signal, observe }) => {
      assert(frozen.approved === true && frozen.models.some(model => model.id === input.model.id && model.identity === input.model.identity), 'Study model is outside consent');
      assert(input.maxOutputTokens === protocol.maxOutputTokens && input.messages.length <= 4
        && JSON.stringify(input.messages).length <= 48000, 'Study request exceeds its declared bounds');
      const scope = frozen.authorizedModels?.find(entry => entry.id === input.model.id && entry.identity === input.model.identity);
      assert(scope, 'Saved study needs fresh approval for its verified recipients. Start a new study.');
      // Availability is the inference API's decision: a protected (non-plaintext) policy is refused there, with nothing sent.
      const privacy = validateExecutionPolicy(scope.privacy);
      assert(privacy.placement === 'network-allowed' && privacy.recipients.kind === 'named', 'Study requires named recipient approval');
      const permissions = [];
      const started = performance.now();
      // Peer inference through the tab's client API: the plan names only the reviewed recipients, the study's own
      // checks run after the disclosure matched the plan, and the receipt stays with the answer in the record.
      const result = await askNetwork(chat.inference, { model: { ...input.model, provider: 'doppler', adapters: [] }, privacy,
        messages: input.messages, signal, onPartial: () => {},
        approve: async preview => privacy.recipients.ids.includes(preview.recipientIdentity) && preview.modelId === input.model.id
          && preview.modelIdentity === input.model.identity && preview.adapterIdentities.length === 0,
        record: async value => { permissions.push(structuredClone(value)); await observe(value); }
      });
      assert(result.model === input.model.id && result.modelIdentity === input.model.identity
        && result.provider === 'doppler' && !result.adapterIdentities?.length, 'Study response identity mismatch');
      assert(typeof result.content === 'string' && result.content.length <= protocol.maxAnswerCharacters, 'Study response exceeds text budget');
      return { content: result.content, model: modelBinding(input.model), peerId: result.peerId,
        elapsedMs: performance.now() - started, timing: result.timing ?? null, completion: result.completion ?? null,
        usage: result.usage ?? null, permissions, executionReceipt: result.executionReceipt };
    };
    return openPluginSession({ definition: modelImitationPlugin, config, sessionId, store,
      capabilities: { 'model.generate': generate } });
  };
  return {
    models,
    recipients,
    async restore() { const id = storage.getItem(LAST); return id ? open(id) : null; },
    async create({ targetId, imitatorId, approved, reviewed }) {
      assert(approved === true, 'Approve the study disclosure before starting');
      const target = models().find(model => model.id === targetId), imitator = models().find(model => model.id === imitatorId);
      assert(target && imitator && target.identity !== imitator.identity, 'Choose two different catalog models');
      const peers = swarm?.getState?.().consumer?.peers || [];
      const confirmed = (model, selection) => {
        assert(selection?.id === model.id && selection.identity === model.identity && Array.isArray(selection.recipients),
          'Review the current models and recipients before starting');
        const connected = new Set(recipients(model, peers));
        return selection.recipients.filter(id => connected.has(id));
      };
      const targetRecipients = confirmed(target, reviewed?.target), imitatorRecipients = confirmed(imitator, reviewed?.imitator);
      assert(targetRecipients.length && imitatorRecipients.length, 'Reviewed contributors changed. Review the currently connected recipients before starting.');
      const bindModel = (model, ids) => ({ ...modelBinding(model), privacy: createExecutionPolicy({ placement: 'network-allowed',
        recipients: { kind: 'named', ids: [...new Set(ids)] } }) });
      const authorizedModels = [bindModel(target, targetRecipients), bindModel(imitator, imitatorRecipients)];
      const shuffle = () => {
        const result = [0, 1, 2, 3];
        for (let i = result.length - 1; i > 0; i--) { const j = randomBelow(i + 1); [result[i], result[j]] = [result[j], result[i]]; }
        return result;
      };
      const order = shuffle();
      const config = { target: modelBinding(target), imitator: modelBinding(imitator), models: [target, imitator].map(modelBinding),
        protocol: structuredClone(protocol), order, conditionOrder: shuffle(), sides: order.map(() => randomBelow(2)), approved,
        authorizedModels, consentAt: Date.now(),
        consent: 'Send the frozen public study prompts, calibration examples and trial follow-ups to these contributors. Keep results on this browser until exported.' };
      return open(crypto.randomUUID(), config);
    }
  };
}
