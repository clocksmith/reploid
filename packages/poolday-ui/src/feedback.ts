import { el, setAttr, setChildren, type DomChild } from '@reploid/poolday-dom';
import { NOTICE_BODY_CLASS, toneClass } from './poolday-control-contract.js';
import { cx, syncDataAttrs, type ControlHandle, type DataAttributes } from './internal.js';

/** Status tones, used sparingly: a dot or a badge, never a whole surface. */
export type Tone = 'neutral' | 'ready' | 'pending' | 'unavailable' | 'error';

export type BadgeProps = {
  readonly tone?: Tone;
  readonly children: DomChild;
  readonly data?: DataAttributes;
};

export type NoticeProps = {
  readonly tone?: Tone;
  readonly children?: DomChild;
  readonly action?: DomChild;
  readonly data?: DataAttributes;
};

export type StatusLineProps = {
  readonly children?: DomChild;
  readonly muted?: boolean;
  readonly id?: string;
  readonly data?: DataAttributes;
};

export type ProgressProps = {
  readonly label: string;
  readonly value?: number | undefined;
  readonly max?: number | undefined;
  readonly data?: DataAttributes;
};

/** Creates an updatable Badge handle preserving the underlying span element. */
export function createBadge(initialProps: BadgeProps): ControlHandle<HTMLSpanElement, BadgeProps> {
  let current = initialProps;
  let hasMounted = false;
  let prevChildren: DomChild;
  const element = el('span');

  const apply = (next: BadgeProps, prevData: DataAttributes | undefined) => {
    element.className = cx('pool-badge', toneClass(next.tone ?? 'neutral'));
    syncDataAttrs(element, prevData, next.data);
    if (!hasMounted || !Object.is(next.children, prevChildren)) {
      hasMounted = true;
      prevChildren = next.children;
      setChildren(element, next.children);
    }
  };

  apply(initialProps, undefined);

  return {
    element,
    update(next) {
      const prevData = current.data;
      current = next;
      apply(next, prevData);
    },
  };
}

/** A small status label. */
export function Badge(props: BadgeProps): HTMLSpanElement {
  return createBadge(props).element;
}

/** Creates an updatable Notice handle preserving the live region container element. */
export function createNotice(initialProps: NoticeProps): ControlHandle<HTMLDivElement, NoticeProps> {
  let current = initialProps;
  let hasMounted = false;
  let prevMsg: DomChild;
  const element = el('div');
  const messageEl = el('p');
  const body = el('div', { className: NOTICE_BODY_CLASS });

  const apply = (next: NoticeProps, prevData: DataAttributes | undefined) => {
    const tone = next.tone ?? 'neutral';
    setAttr(element, 'role', tone === 'error' ? 'alert' : 'status');
    syncDataAttrs(element, prevData, next.data);

    const hasMessage =
      next.children !== undefined &&
      next.children !== null &&
      next.children !== false &&
      next.children !== '';
    const hasAction = next.action !== undefined && next.action !== null && next.action !== false;

    if (!hasMessage && !hasAction) {
      element.replaceChildren();
      return;
    }

    if (hasMessage) {
      messageEl.className = cx('pool-small', toneClass(tone));
      if (!hasMounted || !Object.is(next.children, prevMsg)) setChildren(messageEl, next.children);
    }
    hasMounted = true;
    prevMsg = next.children;
    setChildren(body, hasMessage ? messageEl : null, hasAction ? next.action : null);
    setChildren(element, body);
  };

  apply(initialProps, undefined);

  return {
    element,
    update(next) {
      const prevData = current.data;
      current = next;
      apply(next, prevData);
    },
  };
}

/**
 * A message about the surface it sits on. Errors are alerts; everything else is a polite status.
 * The region is always rendered, so its first message is announced and the layout never jumps.
 */
export function Notice(props: NoticeProps): HTMLDivElement {
  return createNotice(props).element;
}

/** Creates an updatable StatusLine handle preserving the underlying status paragraph. */
export function createStatusLine(
  initialProps: StatusLineProps,
): ControlHandle<HTMLParagraphElement, StatusLineProps> {
  let current = initialProps;
  let hasMounted = false;
  let prevChildren: DomChild;
  const element = el('p', { role: 'status' });

  const apply = (next: StatusLineProps, prevData: DataAttributes | undefined) => {
    element.className = cx('pool-status-line', (next.muted ?? true) && 'pool-muted');
    setAttr(element, 'id', next.id);
    syncDataAttrs(element, prevData, next.data);
    if (!hasMounted || !Object.is(next.children, prevChildren)) {
      hasMounted = true;
      prevChildren = next.children;
      setChildren(element, next.children);
    }
  };

  apply(initialProps, undefined);

  return {
    element,
    update(next) {
      const prevData = current.data;
      current = next;
      apply(next, prevData);
    },
  };
}

/** One line of status text whose height is reserved, so it never moves its neighbours. */
export function StatusLine(props: StatusLineProps): HTMLParagraphElement {
  return createStatusLine(props).element;
}

/** Work in progress whose length is unknown. `label` names it for assistive technology. */
export function Spinner({ label }: { readonly label: string }): HTMLSpanElement {
  return el(
    'span',
    { className: 'pool-spinner-host', role: 'status' },
    el('span', { className: 'pool-spinner', attrs: { 'aria-hidden': 'true' } }),
    el('span', { className: 'pool-visually-hidden' }, label),
  );
}

/** Creates an updatable Progress handle preserving the underlying progress element. */
export function createProgress(
  initialProps: ProgressProps,
): ControlHandle<HTMLProgressElement, ProgressProps> {
  let current = initialProps;
  const element = el('progress', { className: 'pool-progress pool-progress-line' });

  const apply = (next: ProgressProps, prevData: DataAttributes | undefined) => {
    setAttr(element, 'aria-label', next.label);
    if (next.value === undefined) {
      element.removeAttribute('value');
      element.removeAttribute('max');
    } else {
      const max = next.max ?? 1;
      element.max = max;
      element.value = next.value;
    }
    syncDataAttrs(element, prevData, next.data);
  };

  apply(initialProps, undefined);

  return {
    element,
    update(next) {
      const prevData = current.data;
      current = next;
      apply(next, prevData);
    },
  };
}

/** Measured progress; omit `value` while the total is unknown. */
export function Progress(props: ProgressProps): HTMLProgressElement {
  return createProgress(props).element;
}
