/**
 * @fileoverview RD components: the framework-free DOM layer of the Zero and X design system.
 * Renders the primitive and component classes of styles/rd.css with their ARIA contracts.
 * Holds no visual value: every look comes from rd.css, which reads its tokens.
 * Poolday has its own system (@reploid/poolday-ui); nothing here imports it.
 */

/** Class sets that several components compose. Exported so string-template screens stay in step. */
export const BUTTON_VARIANT_CLASS = Object.freeze({
  primary: 'btn-primary',
  secondary: '',
  quiet: 'btn-ghost'
});
export const INPUT_GROUP_CLASS = 'input-group composer';
export const NOTICE_BODY_CLASS = 'well row row-between gap-sm';
export const FIELD_CLASS = 'stack gap-xs';
export const FIELD_LABEL_CLASS = 'type-small';
export const HINT_CLASS = 'type-caption muted';

const TONES = Object.freeze(['ready', 'pending', 'unavailable', 'error']);
const TONE_CLASSES = Object.freeze(TONES.map((tone) => `tone-${tone}`));
const PHASES = Object.freeze(['preparing', 'thinking', 'writing']);
const PHASE_CLASSES = Object.freeze(PHASES.map((phase) => `dot-phase-${phase}`));

export function cx(...parts) {
  return parts.filter((part) => typeof part === 'string' && part.trim()).join(' ');
}

export function toneClass(tone = 'neutral') {
  return TONES.includes(tone) ? `tone-${tone}` : '';
}

export function buttonClass(variant = 'secondary', className = '') {
  return cx('btn', BUTTON_VARIANT_CLASS[variant] || '', className);
}

/** Dot classes for a readiness state, for screens that render markup strings. */
export function statusDotClass({ state = 'ready', phase = null } = {}) {
  return cx(
    'dot',
    state === 'unavailable' ? 'dot-open' : '',
    state === 'waiting' ? 'dot-pulse' : '',
    state === 'waiting' && PHASES.includes(phase) ? `dot-phase-${phase}` : ''
  );
}

export function shouldSubmitComposer({ key = '', shiftKey = false, isComposing = false }) {
  return key === 'Enter' && !shiftKey && !isComposing;
}

export function applyAttributes(node, attributes = {}) {
  for (const [key, value] of Object.entries(attributes || {})) {
    if (value === undefined || value === null || value === false) continue;
    node.setAttribute(key, value === true ? '' : String(value));
  }
  return node;
}

export function el(document, tag, text, attributes = {}) {
  const node = document.createElement(tag);
  if (text !== undefined && text !== null) node.textContent = String(text);
  return applyAttributes(node, attributes);
}

const readiness = (tone, availability, phase, activity, busy) => Object.freeze({ tone, availability, phase, activity, busy });

/**
 * Zero / X / mesh lifecycle states in priority order: the first rule whose state or phase
 * matches gives the tone, dot availability and phase, and composer activity.
 */
const READINESS_RULES = Object.freeze([
  { states: ['error'], phases: ['error'], readiness: readiness('error', 'unavailable', null, 'idle', false) },
  { states: ['disposed', 'parked'], phases: ['opted-out', 'unavailable'], readiness: readiness('unavailable', 'unavailable', null, 'idle', false) },
  { states: ['starting', 'loading'], phases: ['connecting', 'discovering'], readiness: readiness('pending', 'waiting', 'preparing', 'executing', true) },
  { states: ['thinking'], phases: [], readiness: readiness('pending', 'waiting', 'thinking', 'executing', true) },
  { states: ['running', 'acting', 'stopping'], phases: ['answering'], readiness: readiness('ready', 'waiting', 'writing', 'executing', true) },
  { states: ['completed'], phases: ['ready'], readiness: readiness('ready', 'ready', null, 'ready', false) }
]);
const IDLE_READINESS = readiness('neutral', 'ready', null, 'idle', false);
const normalizeState = (value) => String(value || '').trim().toLowerCase();

/** Maps Zero / X / mesh lifecycle states to RD tones, dots and activity. */
export function mapReadinessState(rawState = 'idle', rawPhase = '') {
  const state = normalizeState(rawState) || 'idle';
  const phase = normalizeState(rawPhase);
  const rule = READINESS_RULES.find(({ states, phases }) => states.includes(state) || phases.includes(phase));
  return rule ? rule.readiness : IDLE_READINESS;
}

export function setTone(node, tone = 'neutral') {
  if (!node?.classList) return node;
  node.classList.remove(...TONE_CLASSES);
  const next = toneClass(tone);
  if (next) node.classList.add(next);
  return node;
}

export function createButton(document, {
  label,
  variant = 'secondary',
  type = 'button',
  id,
  disabled = false,
  pending = false,
  pendingLabel,
  className = '',
  attributes = {},
  onClick
} = {}) {
  const button = el(document, 'button', undefined, {
    type,
    ...(id ? { id } : {}),
    class: buttonClass(variant, className),
    ...attributes
  });
  button.append(el(document, 'span', pending && pendingLabel ? pendingLabel : (label || '')));
  button.disabled = Boolean(disabled || pending);
  setBusy(button, pending);
  if (typeof onClick === 'function') button.addEventListener('click', onClick);
  return button;
}

function setBusy(node, busy) {
  if (busy) {
    node.setAttribute('aria-busy', 'true');
    node.setAttribute('aria-live', 'polite');
  } else {
    node.removeAttribute('aria-busy');
    node.removeAttribute('aria-live');
  }
}

export function setButtonLabel(button, label, { pending = false, pendingLabel } = {}) {
  if (!button) return;
  const text = pending && pendingLabel ? pendingLabel : label;
  const span = button.querySelector(':scope > span');
  if (span) span.textContent = text;
  else button.textContent = text;
  setBusy(button, pending);
}

export function createBadge(document, { text = '', tone = 'neutral', id, className = '', attributes = {} } = {}) {
  return el(document, 'span', text, {
    ...(id ? { id } : {}),
    class: cx('badge', toneClass(tone), className),
    ...attributes
  });
}

export function createStatusDot(document, { state = 'ready', phase = null, className = '', attributes = {} } = {}) {
  const node = el(document, 'span', undefined, {
    class: cx('dot', className),
    'aria-hidden': 'true',
    ...attributes
  });
  return updateStatusDot(node, { state, phase });
}

export function updateStatusDot(node, { state = 'ready', phase = null } = {}) {
  if (!node?.classList) return node;
  node.classList.toggle('dot-open', state === 'unavailable');
  node.classList.toggle('dot-pulse', state === 'waiting');
  node.classList.remove(...PHASE_CLASSES);
  if (state === 'waiting' && PHASES.includes(phase)) {
    node.classList.add(`dot-phase-${phase}`);
    node.dataset.phase = phase;
  } else {
    delete node.dataset.phase;
  }
  node.dataset.availability = state;
  return node;
}

/** Markup for a spinner, for screens that render strings; createSpinner builds the same nodes. */
export function spinnerMarkup(label) {
  return `<span class="spinner" role="status"><span class="spinner-ring" aria-hidden="true"></span><span class="sr-only">${label}</span></span>`;
}

export function createSpinner(document, { label = 'Loading', hidden = false, attributes = {} } = {}) {
  const host = el(document, 'span', undefined, { class: 'spinner', role: 'status', ...attributes });
  host.append(
    el(document, 'span', undefined, { class: 'spinner-ring', 'aria-hidden': 'true' }),
    el(document, 'span', label, { class: 'sr-only' })
  );
  host.hidden = Boolean(hidden);
  return host;
}

export function createProgress(document, { label = 'Progress', value, max = 100, id, attributes = {} } = {}) {
  const progress = el(document, 'progress', undefined, {
    ...(id ? { id } : {}),
    'aria-label': label,
    ...attributes
  });
  if (value !== undefined && value !== null) {
    progress.value = Number(value);
    progress.max = Number(max);
  }
  return progress;
}

/** A status region that reserves one line, so text appearing never moves the layout. */
export function createStatusLine(document, { text = '', muted = true, id, className = '', attributes = {} } = {}) {
  return el(document, 'p', text, {
    ...(id ? { id } : {}),
    class: cx('status-line', muted ? 'muted' : '', className),
    role: 'status',
    ...attributes
  });
}

/** An always-mounted notice region; updateNotice fills it with a message and an optional action. */
export function createNotice(document, { tone = 'error', id, className = '', attributes = {} } = {}) {
  return el(document, 'div', undefined, {
    ...(id ? { id } : {}),
    role: tone === 'error' ? 'alert' : 'status',
    class: cx('notice', className),
    ...attributes
  });
}

export function updateNotice(container, { tone = 'error', message = '', actionLabel = '', onAction = null, actionAttributes = {} } = {}) {
  if (!container) return;
  const document = container.ownerDocument;
  container.setAttribute('role', tone === 'error' ? 'alert' : 'status');
  const text = String(message || '').trim();
  const hasAction = Boolean(actionLabel && typeof onAction === 'function');
  if (!text && !hasAction) {
    container.replaceChildren();
    return;
  }
  const body = el(document, 'div', undefined, { class: NOTICE_BODY_CLASS });
  if (text) body.append(el(document, 'p', text, { class: cx('type-small', toneClass(tone)) }));
  if (hasAction) {
    body.append(createButton(document, {
      label: actionLabel,
      variant: 'quiet',
      attributes: actionAttributes,
      onClick: onAction
    }));
  }
  container.replaceChildren(body);
}

/** An inset frame around a bare control and its toolbar; data-activity marks work in progress. */
export function createInputGroup(document, { tag = 'div', activity = 'idle', className = '', attributes = {} } = {}) {
  return el(document, tag, undefined, {
    class: cx(INPUT_GROUP_CLASS, className),
    'data-activity': activity,
    ...attributes
  });
}

/** Enter submits; Shift+Enter and IME composition insert text. */
export function bindComposerEnterSubmit(textarea, onSubmit) {
  if (!textarea || typeof onSubmit !== 'function') return () => {};
  const handler = (event) => {
    if (shouldSubmitComposer(event)) {
      event.preventDefault();
      onSubmit();
    }
  };
  textarea.addEventListener('keydown', handler);
  return () => textarea.removeEventListener('keydown', handler);
}

function createLabelledControl(document, { id, label, hint, className, control }) {
  const wrapper = el(document, 'div', undefined, { class: cx(FIELD_CLASS, className) });
  wrapper.append(el(document, 'label', label, { for: id, class: FIELD_LABEL_CLASS }), control);
  if (hint) wrapper.append(el(document, 'p', hint, { class: HINT_CLASS }));
  return wrapper;
}

/** A labelled single-line control. RD styles the input element itself. */
export function createField(document, {
  id,
  label,
  type = 'text',
  value = '',
  placeholder = '',
  autocomplete,
  hint = '',
  className = '',
  attributes = {}
} = {}) {
  const input = el(document, 'input', undefined, {
    id,
    type,
    ...(placeholder ? { placeholder } : {}),
    ...(autocomplete ? { autocomplete } : {}),
    ...attributes
  });
  input.value = value;
  return { wrapper: createLabelledControl(document, { id, label, hint, className, control: input }), input };
}

export function createSelectField(document, {
  id,
  label,
  options = [],
  value,
  hint = '',
  className = '',
  attributes = {}
} = {}) {
  const select = el(document, 'select', undefined, { id, ...attributes });
  for (const optionItem of options) {
    const option = el(document, 'option', optionItem.label, { value: optionItem.value });
    if (value !== undefined && optionItem.value === value) option.selected = true;
    select.append(option);
  }
  return { wrapper: createLabelledControl(document, { id, label, hint, className, control: select }), select };
}

export function createDisclosure(document, { summary, open = false, quiet = false, className = '', attributes = {} } = {}) {
  const details = el(document, 'details', undefined, {
    class: cx('disclosure', quiet ? 'disclosure-quiet' : '', className),
    ...attributes
  });
  details.open = Boolean(open);
  details.append(el(document, 'summary', summary));
  return details;
}

export function createMessageRow(document, { role, author, text, className = '', attributes = {} } = {}) {
  const isUser = role === 'user';
  const article = el(document, 'article', undefined, {
    class: cx('message', isUser ? 'message-user' : 'message-assistant', className),
    ...attributes
  });
  if (author) article.append(el(document, 'strong', author, { class: 'type-caption muted' }));
  if (isUser) {
    const bubble = el(document, 'div', undefined, { class: 'message-text well type-body' });
    bubble.append(el(document, 'p', text));
    article.append(bubble);
  } else {
    article.append(el(document, 'p', text, { class: 'message-text type-body' }));
  }
  return article;
}

function renderBootShell(mount, marker, buildCard, { id, className = '' } = {}) {
  if (!mount) return null;
  const document = mount.ownerDocument;
  const root = el(document, 'section', undefined, { ...(id ? { id } : {}), class: cx('boot-shell', className), [marker]: '' });
  const card = el(document, 'div', undefined, { class: 'panel stack page-main' });
  const parts = buildCard(document, card);
  root.append(card);
  mount.replaceChildren(root);
  return { root, ...parts };
}

/**
 * Boot-loading shell for Zero, X at spark, upgraded X and VFS hydration.
 * progress: { value, max, id, label } adds a bar; detailId adds a caption line under it.
 */
export function renderBootLoadingShell(mount, {
  title = 'Zero',
  status = 'Opening...',
  spinnerLabel = status,
  statusId = 'boot-loading-status',
  progress = null,
  detailId = null,
  id,
  className = ''
} = {}) {
  return renderBootShell(mount, 'data-boot-loading', (document, card) => {
    const header = el(document, 'div', undefined, { class: 'row' });
    header.append(createSpinner(document, { label: spinnerLabel }), el(document, 'h1', title, { class: 'type-h2' }));
    const statusLine = createStatusLine(document, { text: status, id: statusId });
    card.append(header, statusLine);
    let progressEl = null;
    if (progress !== null) {
      progressEl = createProgress(document, {
        id: progress.id,
        label: progress.label || `${title} startup progress`,
        value: progress.value,
        max: progress.max ?? 100
      });
      card.append(progressEl);
    }
    const detail = detailId ? el(document, 'p', undefined, { id: detailId, class: HINT_CLASS }) : null;
    if (detail) card.append(detail);
    return { statusLine, progressEl, detail };
  }, { id, className });
}

/** Boot-error shell with a Retry action. */
export function renderBootErrorShell(mount, { title = 'Zero', message, onRetry = null } = {}) {
  return renderBootShell(mount, 'data-boot-error', (document, card) => {
    card.classList.add('gap-md');
    card.append(el(document, 'h1', title, { class: 'type-h2' }));
    const notice = createNotice(document, { tone: 'error' });
    updateNotice(notice, {
      tone: 'error',
      message,
      actionLabel: typeof onRetry === 'function' ? 'Retry' : '',
      onAction: onRetry,
      actionAttributes: { 'data-boot-retry': '' }
    });
    card.append(notice);
    return { notice };
  });
}
