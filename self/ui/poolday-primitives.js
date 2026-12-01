/**
 * @fileoverview Canonical framework-free DOM adapter for Poolday design-system primitives.
 * Emits the exact CSS primitive classes and ARIA contracts defined by packages/poolday-ui
 * over apps/poolday/styles/poolday/tokens.css and primitives/*.css.
 * Contains no visual literals or parallel design defaults.
 */

import { BUTTON_VARIANT_CLASS, INPUT_GROUP_CLASS, NOTICE_BODY_CLASS, shouldSubmitComposer, toneClass } from './poolday-control-contract.js';

const TONE_CLASSES = Object.freeze([
  'pool-tone-ready',
  'pool-tone-pending',
  'pool-tone-unavailable',
  'pool-tone-error'
]);

const PHASE_CLASSES = Object.freeze([
  'pool-dot-phase-preparing',
  'pool-dot-phase-thinking',
  'pool-dot-phase-writing'
]);

export function cx(...parts) {
  return parts.filter((part) => typeof part === 'string' && part.trim()).join(' ');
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

/** Maps Zero / X / mesh lifecycle states to canonical Poolday tones, dots, and activity. */
export function mapReadinessState(rawState = 'idle', rawPhase = '') {
  const state = String(rawState || 'idle').trim().toLowerCase();
  const phase = String(rawPhase || '').trim().toLowerCase();
  if (state === 'error' || phase === 'error') {
    return Object.freeze({
      tone: 'error',
      availability: 'unavailable',
      phase: null,
      activity: 'idle',
      busy: false
    });
  }
  if (phase === 'opted-out' || phase === 'unavailable' || state === 'disposed' || state === 'parked') {
    return Object.freeze({
      tone: 'unavailable',
      availability: 'unavailable',
      phase: null,
      activity: 'idle',
      busy: false
    });
  }
  if (phase === 'connecting' || phase === 'discovering' || state === 'starting' || state === 'loading') {
    return Object.freeze({
      tone: 'pending',
      availability: 'waiting',
      phase: 'preparing',
      activity: 'executing',
      busy: true
    });
  }
  if (state === 'thinking') {
    return Object.freeze({
      tone: 'pending',
      availability: 'waiting',
      phase: 'thinking',
      activity: 'executing',
      busy: true
    });
  }
  if (state === 'running' || state === 'acting' || state === 'stopping' || phase === 'answering') {
    return Object.freeze({
      tone: 'ready',
      availability: 'waiting',
      phase: 'writing',
      activity: 'executing',
      busy: true
    });
  }
  if (state === 'completed' || phase === 'ready') {
    return Object.freeze({
      tone: 'ready',
      availability: 'ready',
      phase: null,
      activity: 'ready',
      busy: false
    });
  }
  return Object.freeze({
    tone: 'neutral',
    availability: 'ready',
    phase: null,
    activity: 'idle',
    busy: false
  });
}

export function setTone(node, tone = 'neutral') {
  if (!node?.classList) return node;
  for (const name of TONE_CLASSES) node.classList.remove(name);
  const next = toneClass(tone);
  if (next) node.classList.add(next);
  return node;
}

/** Matches packages/poolday-ui Button. */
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
    class: cx('pool-button', BUTTON_VARIANT_CLASS[variant] || '', className),
    ...attributes
  });
  const textNode = el(document, 'span', pending && pendingLabel ? pendingLabel : (label || ''));
  button.append(textNode);
  button.disabled = Boolean(disabled || pending);
  if (pending) {
    button.setAttribute('aria-busy', 'true');
    button.setAttribute('aria-live', 'polite');
  }
  if (typeof onClick === 'function') button.addEventListener('click', onClick);
  return button;
}

export function setButtonLabel(button, label, { pending = false, pendingLabel } = {}) {
  if (!button) return;
  const text = pending && pendingLabel ? pendingLabel : label;
  const span = button.querySelector(':scope > span');
  if (span) span.textContent = text;
  else button.textContent = text;
  if (pending) {
    button.setAttribute('aria-busy', 'true');
    button.setAttribute('aria-live', 'polite');
  } else {
    button.removeAttribute('aria-busy');
    button.removeAttribute('aria-live');
  }
}

/** Matches packages/poolday-ui Badge. */
export function createBadge(document, { text = '', tone = 'neutral', id, className = '', attributes = {} } = {}) {
  return el(document, 'span', text, {
    ...(id ? { id } : {}),
    class: cx('pool-badge', toneClass(tone), className),
    ...attributes
  });
}

/** Matches packages/poolday-ui StatusDot. */
export function createStatusDot(document, { state = 'ready', phase = null, className = '', attributes = {} } = {}) {
  const node = el(document, 'span', undefined, {
    class: cx('pool-dot', className),
    'aria-hidden': 'true',
    ...attributes
  });
  return updateStatusDot(node, { state, phase });
}

export function updateStatusDot(node, { state = 'ready', phase = null } = {}) {
  if (!node?.classList) return node;
  node.classList.toggle('pool-dot-open', state === 'unavailable');
  node.classList.toggle('pool-dot-pulse', state === 'waiting');
  for (const name of PHASE_CLASSES) node.classList.remove(name);
  if (state === 'waiting' && phase && PHASE_CLASSES.includes(`pool-dot-phase-${phase}`)) {
    node.classList.add(`pool-dot-phase-${phase}`);
    node.dataset.phase = phase;
  } else {
    delete node.dataset.phase;
  }
  node.dataset.availability = state;
  return node;
}

/** Matches packages/poolday-ui Spinner. */
export function createSpinner(document, { label = 'Loading', hidden = false, attributes = {} } = {}) {
  const host = el(document, 'span', undefined, {
    class: 'pool-spinner-host',
    role: 'status',
    ...attributes
  });
  const ring = el(document, 'span', undefined, { class: 'pool-spinner', 'aria-hidden': 'true' });
  const sr = el(document, 'span', label, { class: 'pool-visually-hidden' });
  host.append(ring, sr);
  host.hidden = Boolean(hidden);
  return host;
}

/** Matches packages/poolday-ui Progress. */
export function createProgress(document, { label = 'Progress', value, max = 100, id, attributes = {} } = {}) {
  const progress = el(document, 'progress', undefined, {
    ...(id ? { id } : {}),
    class: 'pool-progress pool-progress-line',
    'aria-label': label,
    ...attributes
  });
  if (value !== undefined && value !== null) {
    progress.value = Number(value);
    progress.max = Number(max);
  }
  return progress;
}

/** Matches packages/poolday-ui StatusLine (reserved single-line height). */
export function createStatusLine(document, { text = '', muted = true, id, className = '', attributes = {} } = {}) {
  return el(document, 'p', text, {
    ...(id ? { id } : {}),
    class: cx('pool-status-line', muted ? 'pool-muted' : '', className),
    role: 'status',
    ...attributes
  });
}

/** Matches packages/poolday-ui Notice (always-mounted region with optional Retry/action button). */
export function createNotice(document, { tone = 'error', id, className = '', attributes = {} } = {}) {
  const container = el(document, 'div', undefined, {
    ...(id ? { id } : {}),
    role: tone === 'error' ? 'alert' : 'status',
    class: cx('pool-notice', className),
    ...attributes
  });
  return container;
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
  const well = el(document, 'div', undefined, { class: NOTICE_BODY_CLASS });
  if (text) {
    well.append(el(document, 'p', text, { class: cx('pool-small', toneClass(tone)) }));
  }
  if (hasAction) {
    well.append(createButton(document, {
      label: actionLabel,
      variant: 'quiet',
      attributes: actionAttributes,
      onClick: onAction
    }));
  }
  container.replaceChildren(well);
}

/** Matches packages/poolday-ui InputGroup with optical edge and focus-within ring. */
export function createInputGroup(document, { tag = 'div', activity = 'idle', className = '', attributes = {} } = {}) {
  return el(document, tag, undefined, {
    class: cx(INPUT_GROUP_CLASS, className),
    'data-activity': activity,
    ...attributes
  });
}

/** Matches packages/poolday-ui TextArea(bare) keyboard behavior: Enter submits, Shift+Enter inserts newline. */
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

/** Matches packages/poolday-ui Field (labelled single-line control). */
export function createField(document, {
  id,
  label,
  type = 'text',
  value = '',
  placeholder = '',
  autocomplete,
  hint = '',
  attributes = {}
} = {}) {
  const wrapper = el(document, 'div', undefined, { class: 'pool-stack pool-gap-xs' });
  const labelEl = el(document, 'label', label, { for: id, class: 'pool-small' });
  const input = el(document, 'input', undefined, {
    id,
    type,
    class: 'pool-input',
    ...(placeholder ? { placeholder } : {}),
    ...(autocomplete ? { autocomplete } : {}),
    ...attributes
  });
  input.value = value;
  wrapper.append(labelEl, input);
  if (hint) wrapper.append(el(document, 'p', hint, { class: 'pool-caption pool-muted' }));
  return { wrapper, input };
}

/** Labelled select field using Poolday Field layout and pool-input control material. */
export function createSelectField(document, {
  id,
  label,
  options = [],
  value,
  hint = '',
  className = '',
  attributes = {}
} = {}) {
  const wrapper = el(document, 'div', undefined, { class: cx('pool-stack pool-gap-xs', className) });
  const labelEl = el(document, 'label', label, { for: id, class: 'pool-small' });
  const select = el(document, 'select', undefined, {
    id,
    class: 'pool-input',
    ...attributes
  });
  for (const optionItem of options) {
    const option = el(document, 'option', optionItem.label, { value: optionItem.value });
    if (value !== undefined && optionItem.value === value) option.selected = true;
    select.append(option);
  }
  wrapper.append(labelEl, select);
  if (hint) wrapper.append(el(document, 'p', hint, { class: 'pool-caption pool-muted' }));
  return { wrapper, select };
}

/** Matches packages/poolday-ui Disclosure. */
export function createDisclosure(document, { summary, open = false, quiet = false, className = '', attributes = {} } = {}) {
  const details = el(document, 'details', undefined, {
    class: cx('pool-disclosure', quiet ? 'pool-disclosure-quiet' : '', className),
    ...attributes
  });
  details.open = Boolean(open);
  details.append(el(document, 'summary', summary));
  return details;
}

/** Matches packages/poolday-ui MessageRow + MessageText. */
export function createMessageRow(document, { role, author, text, className = '', attributes = {} } = {}) {
  const isUser = role === 'user';
  const article = el(document, 'article', undefined, {
    class: cx('pool-message', isUser ? 'pool-message-user' : 'pool-message-assistant', className),
    ...attributes
  });
  if (author) article.append(el(document, 'strong', author, { class: 'pool-small pool-muted' }));
  if (isUser) {
    const bubble = el(document, 'div', undefined, { class: 'pool-message-text pool-well pool-body' });
    bubble.append(el(document, 'p', text));
    article.append(bubble);
  } else {
    article.append(el(document, 'p', text, { class: 'pool-body' }));
  }
  return article;
}

/** Renders a shared Poolday boot-loading shell inside a mount node (for Zero, X Spark, and higher X). */
export function renderBootLoadingShell(mount, { title = 'Zero', status = 'Opening...', progress = null } = {}) {
  if (!mount) return null;
  const document = mount.ownerDocument;
  const root = el(document, 'section', undefined, {
    class: 'pool-home pool-boot-shell',
    'data-boot-loading': ''
  });
  const card = el(document, 'div', undefined, { class: 'pool-card pool-stack pool-gap-sm pool-page-main' });
  const header = el(document, 'div', undefined, { class: 'pool-row pool-gap-sm' });
  header.append(
    createSpinner(document, { label: status }),
    el(document, 'h1', title, { class: 'pool-heading' })
  );
  const statusLine = createStatusLine(document, { text: status, id: 'boot-loading-status' });
  card.append(header, statusLine);
  let progressEl = null;
  if (progress !== null) {
    progressEl = createProgress(document, {
      label: `${title} startup progress`,
      value: progress.value,
      max: progress.max ?? 100
    });
    card.append(progressEl);
  }
  root.append(card);
  mount.replaceChildren(root);
  return { root, statusLine, progressEl };
}

/** Renders a shared Poolday boot-error shell with a Retry button. */
export function renderBootErrorShell(mount, { title = 'Zero', message, onRetry = null } = {}) {
  if (!mount) return null;
  const document = mount.ownerDocument;
  const root = el(document, 'section', undefined, {
    class: 'pool-home pool-boot-shell',
    'data-boot-error': ''
  });
  const card = el(document, 'div', undefined, { class: 'pool-card pool-stack pool-gap-md pool-page-main' });
  card.append(el(document, 'h1', title, { class: 'pool-heading' }));
  const notice = createNotice(document, { tone: 'error' });
  updateNotice(notice, {
    tone: 'error',
    message,
    actionLabel: typeof onRetry === 'function' ? 'Retry' : '',
    onAction: onRetry,
    actionAttributes: { 'data-boot-retry': '' }
  });
  card.append(notice);
  root.append(card);
  mount.replaceChildren(root);
  return { root, notice };
}
