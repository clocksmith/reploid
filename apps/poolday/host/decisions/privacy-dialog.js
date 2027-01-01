/**
 * "Who can read it?": the protection, where it runs and whether only your computers may run it, staged until Apply,
 * then stored on the thread (or on the draft for a new one). Moved here from the conversation controller
 * (conversation-controller.js), which composes it. The session stores the policy; this only stages the choice.
 */
import { executionRequirementsFor, validateExecutionPolicy } from '../../../../packages/reploid/src/execution/index.js';
import { PROTECTION_DISPLAY } from '../../../../packages/reploid/src/inference/index.js';
import { availablePartitionRoute, currentPartitionRoute, renewedPartitionRoute } from '../../../../shared/host/partition-release.js';
import { locationForRoute } from '../execution-route.js';
import { conversationRoute, presetForPolicy, policyForPreset } from '../../ui/pool-home/privacy-controls.js';
import { ownDevicesChoice, protectionChoices, routeChoices } from '../../ui/pool-home/choice-availability.js';
import { promptDisclosure } from './prompt-disclosure.js';

const ownDevicesOf = context => context?.desktop?.id ? [context.desktop.id] : [];
const requirementsOf = policy => { try { return executionRequirementsFor(policy); } catch { return null; } };
const stageCount = model => new Set(model?.partition?.route?.stages?.map(stage => stage.participantId)
  ?? [model?.partition?.participantA, model?.partition?.participantB].filter(Boolean)).size;
const option = ({ value, title, status, disabled }) => ({ value, title, status, disabled });
const routeDescriptions = {
  local: 'Run the model on this computer.',
  remote: 'Run the whole model on one other computer.',
  split: 'Run the model in stages on different computers.',
  auto: 'Choose a route within your privacy settings.'
};

const roomOptions = state => ({ privateRoom: state.network?.discoveryScope === 'private' });
function availableRoutes(state, model, editable, value) {
  const canRunHere = state.zeroRequesterWeights !== true;
  const hasSplit = [currentPartitionRoute, renewedPartitionRoute].some(offered => offered(model, state.models ?? [], undefined, roomOptions(state)));
  return routeChoices({ model, canRunHere, editable, value })
    .filter(row => model?.partition ? row.value === 'split' && hasSplit
      : row.value === 'remote' || row.value === 'auto' || row.value === 'local' && canRunHere)
    .map(row => ({ ...option(row), status: editable ? routeDescriptions[row.value] : row.status }));
}

const ownDevicesFor = ({ context, route, editable, checked }) => {
  if (route === 'split') return {
    value: 'own-devices', title: 'Only your computers', checked, disabled: !editable || !checked,
    status: 'This route uses other computers.'
  };
  const desktop = context.desktop?.label ?? null;
  const choice = ownDevicesChoice({ desktop, route, editable, checked });
  return editable ? { ...choice, status: route === 'local' ? 'No other computer is involved.'
    : desktop ? 'Include your paired desktop.' : 'No paired desktop.' } : choice;
};
function personalComputerOptions(own, context, state, route, split, editable) {
  return {
    ownDevicesOption: option(own),
    canPairDesktop: editable && !context.desktop && route !== 'local' && !split && !state.guestAccess?.hostParticipantId
  };
}
const deviceOnlyFor = (routes, editable) => {
  const localRoute = routes.find(row => row.value === 'local');
  const available = !!(localRoute && !localRoute.disabled);
  return {
    value: 'device-only',
    title: 'Device only',
    disabled: !editable || !available,
    status: available ? 'Nothing leaves this computer.' : (localRoute?.status || 'Unavailable on this computer.')
  };
};
const noteFor = (preset, { desktop }) => {
  if (preset === 'own-devices') return desktop
    ? 'Only your computers can read it. Relays may see timing and message sizes.'
    : '';
  return 'Relays may see model identity, timing and message sizes.';
};
const CLOSED = Object.freeze({ open: false, protection: null, route: null, ownDevices: false, editable: true, error: '', opened: null });
const stagedKey = ({ protection, route, ownDevices }) => JSON.stringify([protection, route, ownDevices]);

/**
 * `presetContext(state)` names the paired desktop, the conversation's model and its execution location;
 * `explicitPrivacy(state)` is the policy the conversation sends with now. `blocked()` says the controller is
 * sending or the thread cannot change; `beforeOpen()` drops what opening replaces (a held Send, the open sheet);
 * `setDraftLocation(location)` stores a new conversation's execution location.
 */
export function createPrivacyDialog({ session, getState, viewState, notify, requestFocus, presetContext, explicitPrivacy,
  blocked, beforeOpen, setDraftLocation }) {
  let dialog = CLOSED, applying = false, editingThread;
  const apply = () => {
    const state = getState();
    if (!dialog.open || applying || editingThread !== state.selectedId || blocked() || !dialog.editable) return;
    applying = true; notify();
    void (async () => {
      try {
        // privacy-controls.js readPrivacyControls, from the staged choices.
        const { protection, route } = dialog;
        if (!protection) throw new Error('Choose who can read your content.');
        if (protection !== 'plaintext') throw new Error(`${PROTECTION_DISPLAY[protection]?.label ?? protection} is unavailable here. Nothing was changed.`);
        if (!route) throw new Error('Choose where it runs.');
        const context = presetContext(state);
        if (!availableRoutes(state, context.model, true, route).some(row => row.value === route && !row.disabled)) {
          throw new Error(context.model?.partition ? 'No split route is ready. Choose another model in Answer on.'
            : 'This route is unavailable. Nothing was changed.');
        }
        const own = ownDevicesFor({ context, route, editable: true, checked: dialog.ownDevices });
        if (route === 'split' && own.checked) throw new Error('Turn off Only your computers to use this split. Nothing was changed.');
        const preset = route === 'local' || own.checked ? 'own-devices' : 'standard';
        const devices = route === 'local' ? [] : ownDevicesOf(context);
        const stored = explicitPrivacy(state);
        const current = stored && (requirementsOf(stored)?.route === 'local') === (route === 'local') ? stored : null;
        const privacy = policyForPreset(preset, current, devices);
        viewState.privacyTouched = true;
        // The route is stored as the thread's execution location; the request derives `execution.route` from it.
        const location = locationForRoute(route), model = context.model;
        if (!state.activeThread) viewState.privacyPreset = privacy.placement === 'local-only' || privacy.recipients.kind === 'named' ? 'own-devices' : 'standard';
        if (state.activeThread) {
          await session.setExecutionPrivacy(state.activeThread.id, privacy);
          if (!(location === 'local' && model?.partition) && state.activeThread.permissions?.executionLocation !== location) {
            await session.setExecutionLocation(state.activeThread.id, location);
          }
        } else {
          viewState.privacy = privacy;
          setDraftLocation(location);
        }
        dialog = { ...dialog, open: false }; requestFocus('privacy');
      } catch (cause) {
        dialog = { ...dialog, error: cause.message };
      } finally { applying = false; notify(); }
    })();
  };
  return {
    /**
     * The dialog's rows, lines and notes for what is staged (privacy-controls.js showPrivacyChoices, without markup).
     * `current` is the composer's own sentence for the next message: the answer until a choice is staged.
     */
    project(state, current = '') {
      const context = presetContext(state), { editable } = dialog;
      const protection = dialog.protection ?? 'plaintext', route = dialog.route ?? 'auto';
      const own = ownDevicesFor({ context, route, editable, checked: dialog.ownDevices });
      const split = protection === 'plaintext' && (route === 'split' || route === 'split-local-edges');
      const preset = route === 'local' || own.checked ? 'own-devices' : 'standard';
      const desktop = route === 'local' ? null : context.desktop?.label ?? null;
      const routes = availableRoutes(state, context.model, editable, route);
      const changed = dialog.opened !== null && stagedKey(dialog) !== dialog.opened;
      const answer = !changed && current ? current : own.checked ? own.status
        : promptDisclosure({ site: 'composer', local: route === 'local', stages: route !== 'local' && !!context.model?.partition, pool: !!context.model?.fleet });
      return {
        open: dialog.open, editable, error: dialog.error, applying, answer,
        protection: dialog.protection, route: dialog.route, ownDevices: own.checked,
        protections: protectionChoices({ editable, value: protection }).map(option),
        routes,
        deviceOnlyOption: deviceOnlyFor(routes, editable),
        splitModelChoice: !routes.length || !context.model?.partition && (state.models ?? [])
          .some(model => availablePartitionRoute(model, undefined, roomOptions(state))),
        ...personalComputerOptions(own, context, state, route, split, editable),
        splitNote: !split || !routes.length ? '' : promptDisclosure({ site: 'split-note', stages: true, edges: route === 'split-local-edges', stageCount: stageCount(context.model) }),
        preset, note: noteFor(preset, { desktop }),
        notes: Object.fromEntries(['standard', 'own-devices'].map(name => [name, noteFor(name, { desktop })]))
      };
    },
    /** Closes the dialog when its thread can no longer change or another thread is selected. */
    follow(state, disabled) {
      if (dialog.open && (disabled || editingThread !== state.selectedId)) dialog = { ...dialog, open: false };
    },
    applying: () => applying,
    open() {
      if (applying || blocked()) return;
      beforeOpen();
      const state = getState(), context = presetContext(state), policy = explicitPrivacy(state);
      editingThread = state.selectedId;
      let preset = null, requirements = null;
      try { requirements = executionRequirementsFor(validateExecutionPolicy(policy)); preset = presetForPolicy(policy, ownDevicesOf(context)); } catch { /* read-only below */ }
      const route = requirements ? conversationRoute(policy, context) : null;
      const editable = preset === 'standard' || preset === 'own-devices';
      const staged = { protection: requirements?.protection ?? null, route, ownDevices: route !== 'local' && preset === 'own-devices' };
      dialog = { open: true, ...staged, opened: stagedKey(staged), editable,
        error: editable ? '' : 'This conversation has requirements these choices cannot express. It is read-only here.' };
      notify();
    },
    pickProtection(value) { if (PROTECTION_DISPLAY[value]) { dialog = { ...dialog, protection: value, error: '' }; notify(); } },
    pickRoute(value) {
      if (!dialog.open || applying || !dialog.editable) return;
      const state = getState();
      const routes = availableRoutes(state, presetContext(state).model, true, dialog.route);
      if (!routes.some(row => row.value === value && !row.disabled)) return;
      dialog = { ...dialog, route: value, error: '' };
      notify();
    },
    setOwnDevices(on) {
      if (!dialog.open || applying || !dialog.editable || on && dialog.route === 'split') return;
      dialog = { ...dialog, ownDevices: !!on, error: '' };
      notify();
    },
    setDeviceOnly(on) {
      if (!dialog.open || applying || !dialog.editable) return;
      dialog = { ...dialog, protection: 'plaintext', route: on ? 'local' : 'auto', ownDevices: false, error: '' };
      apply();
    },
    close() { dialog = { ...dialog, open: false }; requestFocus('privacy'); notify(); },
    apply
  };
}
