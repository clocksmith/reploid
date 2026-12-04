import { useRef } from '@reploid/poolday-dom';
import { BUTTON_VARIANT_CLASS } from './poolday-control-contract.js';
import { Icon, type IconName } from './icon.js';
import { cx, dataProps, useFocusSignal, type DataAttributes } from './internal.js';

/**
 * Three weights: `primary` for the one commitment on a surface, `secondary` for other actions
 * that change something, `quiet` for Cancel, Refresh, Retry and navigation.
 */
export type ButtonVariant = 'primary' | 'secondary' | 'quiet';

type CommonButtonProps = {
  readonly variant?: ButtonVariant;
  /** Omit to disable the control. */
  readonly onPress?: (() => void) | undefined;
  readonly disabled?: boolean;
  readonly type?: 'button' | 'submit';
  /** A toggle button's state. */
  readonly pressed?: boolean;
  /** The current destination in a set of navigation buttons. */
  readonly current?: boolean;
  readonly expanded?: boolean;
  readonly hasPopup?: 'dialog' | 'menu';
  readonly controls?: string;
  readonly describedBy?: string;
  /** The accessible name, when the visible label alone is not enough. */
  readonly accessibleLabel?: string;
  /** Tooltip and accessible description when needed. */
  readonly title?: string;
  /** Focuses the control each time this number changes. */
  readonly focusSignal?: number;
  readonly data?: DataAttributes;
};

/** A labelled action, or a destination when `href` is given. */
export function Button({
  label,
  icon,
  href,
  external = false,
  size,
  pending = false,
  pendingLabel,
  variant = 'secondary',
  onPress,
  disabled = false,
  type = 'button',
  pressed,
  current,
  expanded,
  hasPopup,
  controls,
  describedBy,
  accessibleLabel,
  title,
  focusSignal,
  data,
}: CommonButtonProps & {
  readonly label: string;
  readonly icon?: IconName;
  readonly href?: string;
  /** A destination on another site: it opens in a new tab and shares nothing with this page. */
  readonly external?: boolean;
  /** `action`: a page's one main action (Run), at the larger action height. */
  readonly size?: 'action';
  readonly pending?: boolean;
  readonly pendingLabel?: string;
}) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  useFocusSignal(buttonRef, focusSignal);
  const className = cx('pool-button', BUTTON_VARIANT_CLASS[variant], size === 'action' && 'pool-button-action');
  const content = (
    <>
      {icon && <Icon name={icon} />}
      <span>{pending && pendingLabel ? pendingLabel : label}</span>
    </>
  );
  if (href !== undefined) {
    return (
      <a className={cx(className, 'pool-plain')} href={href} aria-current={current ? 'page' : undefined} aria-label={accessibleLabel} title={title} target={external ? '_blank' : undefined} rel={external ? 'noopener noreferrer' : undefined} {...dataProps(data)}>
        {content}
      </a>
    );
  }
  return (
    <button
      ref={buttonRef}
      type={type}
      className={className}
      disabled={disabled || pending || (type === 'button' && !onPress)}
      onClick={onPress}
      aria-pressed={pressed}
      aria-current={current ? 'true' : undefined}
      aria-expanded={expanded}
      aria-haspopup={hasPopup}
      aria-controls={controls}
      aria-describedby={describedBy}
      aria-busy={pending || undefined}
      aria-live={pending ? 'polite' : undefined}
      aria-label={accessibleLabel}
      title={title}
      {...dataProps(data)}
    >
      {content}
    </button>
  );
}

/** A square icon control at the touch-target size. `label` is its accessible name. */
export function IconButton({
  label,
  icon,
  variant = 'quiet',
  onPress,
  disabled = false,
  type = 'button',
  pressed,
  current,
  expanded,
  hasPopup,
  controls,
  describedBy,
  focusSignal,
  data,
}: Omit<CommonButtonProps, 'accessibleLabel' | 'title'> & { readonly label: string; readonly icon: IconName; readonly focusSignal?: number }) {
  const button = useRef<HTMLButtonElement>(null);
  useFocusSignal(button, focusSignal);
  return (
    <button
      ref={button}
      type={type}
      className={cx('pool-button', 'pool-icon', BUTTON_VARIANT_CLASS[variant])}
      aria-label={label}
      title={label}
      disabled={disabled || (type === 'button' && !onPress)}
      onClick={onPress}
      aria-pressed={pressed}
      aria-current={current ? 'true' : undefined}
      aria-expanded={expanded}
      aria-haspopup={hasPopup}
      aria-controls={controls}
      aria-describedby={describedBy}
      {...dataProps(data)}
    >
      <Icon name={icon} />
    </button>
  );
}

/** One ordered action in an ActionList: a link when `href` is given, otherwise a button. */
export type ActionItem = {
  readonly id: string;
  readonly label: string;
  readonly href?: string | null | undefined;
  readonly primary?: boolean | undefined;
  readonly data?: DataAttributes;
};

/** An ordered row of host-prioritized actions: renders `primary` consistently for links and buttons alike. */
export function ActionList({
  actions,
  onAction,
  gap = 'sm',
  data,
}: {
  readonly actions: ReadonlyArray<ActionItem>;
  readonly onAction: (id: string) => void;
  readonly gap?: 'xs' | 'sm' | 'md';
  readonly data?: DataAttributes;
}) {
  if (actions.length === 0) return null;
  return (
    <div className={cx('pool-row', `pool-gap-${gap}`)} {...dataProps(data)}>
      {actions.map((action) =>
        action.href ? (
          <Button key={action.id} label={action.label} href={action.href} variant={action.primary ? 'primary' : 'quiet'} data={action.data} />
        ) : (
          <Button key={action.id} label={action.label} variant={action.primary ? 'primary' : 'quiet'} onPress={() => onAction(action.id)} data={action.data} />
        ),
      )}
    </div>
  );
}

/** A suggestion the user can tap to fill the composer; lighter than a button. */
export function Chip({
  label,
  onPress,
  concealed = false,
  data,
}: {
  readonly label: string;
  readonly onPress: () => void;
  /** Keeps its space but is not shown or reachable, so neighbours never move when it returns. */
  readonly concealed?: boolean;
  readonly data?: DataAttributes;
}) {
  return (
    <button
      type="button"
      className={cx('pool-chip', concealed && 'pool-concealed')}
      onClick={concealed ? undefined : onPress}
      aria-hidden={concealed || undefined}
      tabIndex={concealed ? -1 : undefined}
      {...dataProps(data)}
    >
      {label}
    </button>
  );
}
