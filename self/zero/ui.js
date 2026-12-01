import { createToolActivityView } from './tool-activity-view.js';

/** Conversation first; technical source and restoration detail remain inspectable. */
import {
  bindComposerEnterSubmit,
  createBadge,
  createButton,
  createDisclosure,
  createField,
  createInputGroup,
  createMessageRow,
  createNotice,
  createSelectField,
  createSpinner,
  createStatusDot,
  createStatusLine,
  el,
  mapReadinessState,
  setButtonLabel,
  setTone,
  updateNotice,
  updateStatusDot
} from '../../shared/ui/poolday-primitives.js';

export function mountZero(mount, { agent, config, source, restored, exportSource, provider = null, host = null }) {
  const document = mount.ownerDocument;
  const title = host?.title || 'Zero';
  const element = (tag, text, attributes = {}) => el(document, tag, text, attributes);

  let style = document.getElementById('zero-capsule-style');
  if (!style) {
    style = element('link', undefined, { id: 'zero-capsule-style', rel: 'stylesheet', href: '/zero/style.css' });
    document.head.append(style);
  }

  const readConnection = () => {
    if (typeof provider?.getConnectionInfo === 'function') {
      return provider.getConnectionInfo(config);
    }
    const labels = { external: 'Connected agent', reploid: 'Reploid network' };
    const audiences = {
      external: 'Your local connected agent can read this.',
      reploid: 'The answering computer can read this.'
    };
    return {
      mode: config.provider || 'reploid',
      label: labels[config.provider] || 'Reploid network',
      model: config.provider === 'reploid' ? 'Auto model' : (config.model || config.id || ''),
      audience: audiences[config.provider] || 'The answering computer can read this.',
      phase: 'idle',
      detail: labels[config.provider] || 'Reploid network',
      isOverride: false
    };
  };

  const root = element('section', undefined, { class: 'zero-capsule pool-home' });
  const shell = element('div', undefined, { class: 'zero-capsule-shell pool-conversation' });

  const header = element('header', undefined, { class: 'zero-header-bar pool-row pool-row-between' });
  const heading = element('h1', title, { class: 'pool-title' });
  const headerMeta = element('div', undefined, { class: 'zero-header-meta pool-row pool-gap-sm' });
  const connectionBadge = createBadge(document, {
    text: '',
    tone: 'neutral',
    className: 'zero-connection',
    attributes: { 'data-zero-connection': '' }
  });
  const statusGroup = element('span', undefined, { class: 'zero-status-group pool-row pool-gap-xs' });
  const statusDot = createStatusDot(document, { state: 'ready', attributes: { 'data-zero-status-dot': '' } });
  const status = createBadge(document, {
    text: 'idle',
    tone: 'neutral',
    className: 'zero-state',
    attributes: { role: 'status' }
  });
  statusGroup.append(statusDot, status);
  headerMeta.append(connectionBadge, statusGroup);
  header.append(heading, headerMeta);

  const transcript = element('div', undefined, { class: 'zero-transcript pool-transcript' });
  const messages = element('div', undefined, { class: 'zero-messages pool-transcript-log', role: 'log', 'aria-live': 'polite' });
  const activity = element('div', undefined, { 'aria-label': 'Tool activity' });
  const renderActivity = createToolActivityView(activity);
  transcript.append(messages, activity);

  const errorNotice = createNotice(document, { tone: 'error', className: 'zero-error' });

  const form = createInputGroup(document, {
    tag: 'form',
    activity: 'idle',
    className: 'zero-composer pool-conversation-composer'
  });
  const composerBody = element('div', undefined, { class: 'pool-stack pool-gap-xs' });
  const label = element('label', `What should ${title} build?`, { for: 'zero-prompt', class: 'pool-subheading' });
  const prompt = element('textarea', undefined, {
    id: 'zero-prompt',
    class: 'pool-bare pool-body',
    rows: '3',
    required: '',
    placeholder: `Give ${title} a goal`
  });
  const audience = element('p', '', { class: 'zero-audience pool-caption pool-muted' });
  composerBody.append(label, prompt, audience);

  const spinner = createSpinner(document, { label: `${title} working`, hidden: true, attributes: { 'data-zero-spinner': '' } });
  const connectionHint = createStatusLine(document, {
    text: '',
    className: 'zero-connection-detail',
    attributes: { 'data-zero-status-line': '' }
  });
  const send = createButton(document, { label: 'Awaken', variant: 'primary', type: 'submit' });
  const stop = createButton(document, { label: 'Stop', variant: 'secondary', type: 'button', disabled: true });
  const controls = element('div', undefined, { class: 'zero-controls pool-toolbar' });
  const activityTrack = element('div', undefined, { class: 'zero-activity-track pool-row pool-gap-xs pool-grow' });
  activityTrack.append(spinner, connectionHint);
  controls.append(activityTrack, stop, send);
  form.append(composerBody, controls);

  const inspect = createDisclosure(document, { summary: 'Inspect', className: 'zero-inspect-panel' });
  const inspectBody = element('div', undefined, { class: 'zero-inspect-body pool-stack pool-gap-sm' });
  const inspectMeta = element('p', '', { class: 'pool-caption pool-muted' });
  const inspectNote = element('p', '', { class: 'pool-caption pool-muted' });
  const exportButton = createButton(document, { label: 'Export self-source', variant: 'secondary' });
  const failures = restored.rejected.map(item => `${item.path}: ${item.error}`).join('\n');

  inspectBody.append(
    inspectMeta,
    inspectNote,
    element('p', 'The conversation is saved in full; model context uses bounded recent exchanges.', { class: 'pool-caption pool-muted' }),
    element('p', 'No API key is saved. Verification is static preflight plus fixture replay, not arbitrary-code isolation.', { class: 'pool-caption pool-muted' })
  );

  let overrideProvider = null;
  let overrideModel = null;
  let overrideKey = null;
  let overrideUrl = null;
  let overrideApply = null;
  let overrideReset = null;
  let overrideFeedback = null;

  if (typeof provider?.setOverride === 'function') {
    const advanced = createDisclosure(document, {
      summary: 'Advanced: Custom API key override',
      className: 'zero-advanced',
      attributes: { 'data-zero-advanced': '' }
    });
    const overrideForm = element('div', undefined, { class: 'zero-override-form pool-stack pool-gap-sm' });
    overrideForm.append(element(
      'p',
      'Reploid network is used by default. Enter an API key only if you want this tab to call your own provider directly. API keys stay in memory for this tab only and are never saved to self-source or exports.',
      { class: 'pool-caption pool-muted' }
    ));

    const providerField = createSelectField(document, {
      id: 'zero-override-provider',
      label: 'Provider',
      options: [
        { value: 'openai', label: 'OpenAI' },
        { value: 'gemini', label: 'Gemini' },
        { value: 'anthropic', label: 'Anthropic' },
        { value: 'other', label: 'Custom OpenAI-compatible' }
      ],
      value: 'openai'
    });
    overrideProvider = providerField.select;

    const modelField = createField(document, {
      id: 'zero-override-model',
      label: 'Model',
      placeholder: 'gpt-4o-mini'
    });
    overrideModel = modelField.input;

    const keyField = createField(document, {
      id: 'zero-override-key',
      label: 'API key',
      type: 'password',
      autocomplete: 'off',
      placeholder: 'Enter API key for this tab'
    });
    overrideKey = keyField.input;

    const urlField = createField(document, {
      id: 'zero-override-url',
      label: 'Base URL (optional)',
      type: 'url',
      placeholder: 'Optional base URL (required for Custom)'
    });
    overrideUrl = urlField.input;

    overrideApply = createButton(document, {
      label: 'Use API key',
      variant: 'primary',
      attributes: { 'data-zero-override-apply': '' }
    });
    overrideReset = createButton(document, {
      label: 'Use Reploid network',
      variant: 'secondary',
      attributes: { 'data-zero-override-reset': '' }
    });
    overrideFeedback = createStatusLine(document, { text: '', className: 'zero-override-status' });

    const overrideActions = element('div', undefined, { class: 'pool-row pool-gap-sm' });
    overrideActions.append(overrideApply, overrideReset);
    overrideForm.append(
      providerField.wrapper,
      modelField.wrapper,
      keyField.wrapper,
      urlField.wrapper,
      overrideActions,
      overrideFeedback
    );
    advanced.append(overrideForm);
    inspectBody.append(advanced);
  }

  inspectBody.append(exportButton);
  if (failures) inspectBody.append(element('pre', failures, { class: 'pool-well pool-mono' }));
  inspect.append(inspectBody);

  let dead = false;
  let busy = false;
  let lastGoal = '';
  let lastState = { status: 'idle', error: null, messages: [] };

  const submitGoal = async (goalText) => {
    const trimmed = String(goalText || '').trim();
    if (dead || busy || !trimmed) return;
    lastGoal = goalText;
    busy = true;
    try {
      const state = await agent.run(goalText);
      if (state.status === 'completed' && prompt.value === goalText) {
        prompt.value = '';
        lastGoal = '';
      }
    } catch (reason) {
      busy = false;
      fail(reason);
    } finally {
      busy = false;
    }
  };

  const renderErrorNotice = (message, allowRetry = false) => {
    if (dead) return;
    const text = String(message || '').trim();
    const retryGoal = lastGoal || [...(lastState.messages || [])].reverse().find(item => item.role === 'user')?.content || '';
    const canRetry = Boolean(allowRetry && retryGoal);
    updateNotice(errorNotice, {
      tone: 'error',
      message: text,
      actionLabel: canRetry ? 'Retry' : '',
      onAction: canRetry ? () => { void submitGoal(retryGoal); } : null,
      actionAttributes: { 'data-zero-retry': '' }
    });
  };

  const fail = reason => renderErrorNotice(reason?.message || String(reason), Boolean(lastGoal));
  const extra = host?.createExtension?.({ document, element, fail }) || null;

  const syncConnectionUi = () => {
    if (dead) return;
    const info = readConnection();
    const readiness = mapReadinessState(lastState.status, info.phase);
    connectionBadge.textContent = info.model ? `${info.label} · ${info.model}` : info.label;
    connectionBadge.dataset.mode = info.mode;
    setTone(connectionBadge, readiness.tone);
    setTone(status, readiness.tone);
    updateStatusDot(statusDot, { state: readiness.availability, phase: readiness.phase });
    form.dataset.activity = readiness.activity;
    spinner.hidden = !readiness.busy;

    audience.textContent = info.audience;
    const isActivePhase = ['connecting', 'discovering', 'answering'].includes(info.phase);
    if (isActivePhase) {
      connectionHint.textContent = info.detail;
    } else if (lastState.status === 'thinking') {
      connectionHint.textContent = 'Thinking…';
    } else if (lastState.status === 'running') {
      connectionHint.textContent = 'Running tools…';
    } else if (lastState.status === 'stopping') {
      connectionHint.textContent = 'Stopping…';
    } else if (info.phase === 'opted-out' || info.phase === 'unavailable') {
      connectionHint.textContent = info.detail;
    } else {
      connectionHint.textContent = '';
    }

    inspectMeta.textContent = `${info.label} · ${source.files.length} source files · ${config.maxIterations} turns per run`;
    let noteText = 'Uses the configured managed inference endpoint.';
    if (info.mode === 'direct') {
      noteText = 'Direct browser API override is active in this tab only.';
    } else if (info.mode === 'external') {
      noteText = 'Requires a local connected-agent host.';
    } else if (info.mode === 'reploid') {
      noteText = 'Other computers answer. This one never answers for others.';
    }
    inspectNote.textContent = noteText;
    if (overrideReset) overrideReset.disabled = !info.isOverride;
  };

  if (overrideProvider && overrideModel) {
    const placeholders = {
      openai: 'gpt-4o-mini',
      gemini: 'gemini-3.5-flash',
      anthropic: 'claude-3-5-sonnet-latest',
      other: 'model-id'
    };
    overrideProvider.onchange = () => {
      overrideModel.placeholder = placeholders[overrideProvider.value] || 'model-id';
    };
  }
  if (overrideApply) {
    overrideApply.onclick = () => {
      if (dead) return;
      try {
        const applied = provider.setOverride({
          provider: overrideProvider.value,
          model: overrideModel.value,
          apiKey: overrideKey.value,
          baseUrl: overrideUrl.value
        });
        overrideFeedback.textContent = `Override active: ${applied.provider} (${applied.model})`;
        renderErrorNotice('', false);
        syncConnectionUi();
      } catch (reason) {
        overrideFeedback.textContent = reason?.message || String(reason);
      }
    };
  }
  if (overrideReset) {
    overrideReset.onclick = () => {
      if (dead) return;
      provider.setOverride(null);
      if (overrideKey) overrideKey.value = '';
      overrideFeedback.textContent = 'Using Reploid network default.';
      syncConnectionUi();
    };
  }

  const unsubscribeStatus = typeof provider?.onStatus === 'function'
    ? provider.onStatus(() => syncConnectionUi())
    : () => {};

  const unbindEnter = bindComposerEnterSubmit(prompt, () => {
    void submitGoal(prompt.value);
  });

  shell.append(header, transcript, errorNotice, form, ...(extra ? [extra] : []), inspect);
  root.append(shell);
  mount.replaceChildren(root);
  syncConnectionUi();

  form.onsubmit = async event => {
    event.preventDefault();
    await submitGoal(prompt.value);
  };
  stop.onclick = () => agent.stop().catch(fail);
  exportButton.onclick = async () => {
    if (exportButton.disabled || dead) return;
    exportButton.disabled = true;
    try {
      const image = await exportSource();
      if (dead) return;
      const url = URL.createObjectURL(new Blob([JSON.stringify(image, null, 2)], { type: 'application/json' }));
      const link = element('a', undefined, { href: url, download: 'zero-source.json' });
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 0);
    } catch (reason) { fail(reason); }
    finally { exportButton.disabled = false; }
  };

  let lastMessages = '';
  return {
    render(state) {
      if (dead) return;
      lastState = state;
      status.textContent = state.status;
      status.dataset.state = state.status;
      const active = ['running', 'thinking', 'stopping'].includes(state.status);
      const noticeText = state.error || (failures ? 'Some saved tools could not be restored. See Inspect.' : '');
      renderErrorNotice(noticeText, Boolean(state.error && !active));
      send.disabled = active || state.status === 'disposed';
      stop.disabled = !active || state.status === 'stopping';
      setButtonLabel(send, state.messages.length ? 'Send' : 'Awaken', {
        pending: active,
        pendingLabel: state.status === 'stopping' ? 'Stopping…' : 'Working…'
      });
      syncConnectionUi();
      const rows = state.toolActivity ?? [];
      renderActivity(rows);
      const activityById = new Map(rows.map(row => [row.activityId, row]));
      const serialized = JSON.stringify([state.messages, state.toolActivityLinks, [...activityById.keys()]]);
      if (serialized === lastMessages) return;
      lastMessages = serialized;
      messages.replaceChildren(...state.messages.flatMap((message, index) => {
        if (message.role === 'tool') {
          const linked = activityById.get(state.toolActivityLinks?.[index]);
          if (linked?.name === message.name && linked.callId === message.tool_call_id) return [];
          const detail = createDisclosure(document, { summary: message.name, className: 'zero-tool-result' });
          detail.append(element('pre', message.content, { class: 'pool-well pool-mono' }));
          return detail;
        }
        return createMessageRow(document, {
          role: message.role === 'user' ? 'user' : 'assistant',
          author: message.role === 'user' ? 'You' : title,
          text: message.content,
          className: `zero-message ${message.role}`
        });
      }));
    },
    dispose() {
      dead = true;
      unbindEnter();
      unsubscribeStatus();
      host?.dispose?.();
      form.onsubmit = stop.onclick = exportButton.onclick = null;
      if (overrideApply) overrideApply.onclick = null;
      if (overrideReset) overrideReset.onclick = null;
      if (overrideProvider) overrideProvider.onchange = null;
      root.remove();
    }
  };
}
