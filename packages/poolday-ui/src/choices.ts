import {
  el,
  nextId,
  setAttr,
  setChildren,
  type DomChild,
} from '@reploid/poolday-dom';
import { Icon, IconGlyph, type IconName } from './icon.js';
import {
  cx,
  syncDataAttrs,
  syncFocusSignal,
  type ControlHandle,
  type DataAttributes,
} from './internal.js';
import { createRowText, SettingHelp } from './rows.js';

/**
 * Choice controls. Pick by the kind of decision, never by the look:
 * - exactly one of a list, or options that need a status line: SingleChoice (rows with a trailing check);
 * - exactly one of two to four short modes: SingleChoice with `layout="segmented"`;
 * - any number of independent options: MultiChoice (rows with a check box);
 * - on or off with immediate effect: Toggle (a switch).
 * Every choice is a native radio or checkbox, so arrow keys, focus and roles come from the platform.
 */
export type ChoiceOption<T extends string> = {
  readonly value: T;
  readonly title: string;
  /** One status line beneath the title; it keeps its height when empty and carries a disabled reason. */
  readonly status?: DomChild;
  readonly icon?: IconName;
  readonly disabled?: boolean;
  /** For a disabled option: the action that makes it available, shown where the check would be. */
  readonly fix?: { readonly label: string; readonly onPress: () => void };
  /** One step deeper from this option (for example, who serves a model): an icon action at the row's end. */
  readonly action?: {
    readonly label: string;
    readonly icon: IconName;
    readonly onPress: () => void;
    readonly data?: DataAttributes;
  };
  readonly data?: DataAttributes;
  /** Stable hooks on the native input and on the status line themselves, for tests and routing. */
  readonly inputData?: DataAttributes;
  readonly statusData?: DataAttributes;
};

/** Options under a heading inside one SingleChoice; a folded group shows its count and opens on demand. */
export type ChoiceGroup<T extends string> = {
  readonly id: string;
  readonly label: string;
  readonly note?: string;
  readonly options: ReadonlyArray<ChoiceOption<T>>;
  readonly folded?: boolean;
  /** For a folded group: open now (it holds the chosen option, or it is the only group). */
  readonly open?: boolean;
  /** The line an empty group shows, so a group never appears or vanishes as data loads. */
  readonly empty?: string;
};

/** How a choice was made: arrow keys browse without committing; a click, tap or Enter commits. */
export type ChoiceInput = { readonly browsing: boolean };

type SingleChoiceCommonProps<T extends string> = {
  readonly label: string;
  readonly value: T | null;
  readonly onChange: (value: T, input: ChoiceInput) => void;
  readonly disabled?: boolean;
  readonly data?: DataAttributes;
};

type SingleChoiceListProps<T extends string> = SingleChoiceCommonProps<T> & {
  readonly layout?: 'list';
  /** For short picker rows that can share a line with their status. */
  readonly density?: 'compact';
  readonly labelHidden?: boolean;
  /** In a dialog: the chosen option takes focus when it opens, as a list picker should. */
  readonly autoFocusChecked?: boolean;
  /** Enter on an option, or a click on the one already chosen: apply it. */
  readonly onCommit?: (value: T) => void;
  readonly options?: ReadonlyArray<ChoiceOption<T>>;
  readonly groups?: ReadonlyArray<ChoiceGroup<T>>;
};

type SingleChoiceSegmentedProps<T extends string> = SingleChoiceCommonProps<T> & {
  readonly layout: 'segmented';
  readonly fullWidth?: boolean;
  readonly density?: never;
  readonly options: ReadonlyArray<ChoiceOption<T>>;
  readonly labelHidden?: never;
  readonly autoFocusChecked?: never;
  readonly onCommit?: never;
  readonly groups?: never;
};

export type SingleChoiceProps<T extends string> =
  | SingleChoiceListProps<T>
  | SingleChoiceSegmentedProps<T>;

export type MultiChoiceProps<T extends string> = {
  readonly label: string;
  readonly labelHidden?: boolean;
  readonly values: ReadonlyArray<T>;
  readonly onChange: (values: T[]) => void;
  readonly options: ReadonlyArray<ChoiceOption<T>>;
  readonly data?: DataAttributes;
};

export type ToggleProps = {
  readonly title: string;
  /** Place a short status beside the title when space permits. */
  readonly compact?: boolean;
  readonly status?: DomChild;
  readonly help?: string;
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
  readonly disabled?: boolean;
  readonly icon?: IconName;
  /** Stable hooks on the switch itself. */
  readonly controlData?: DataAttributes;
  readonly focusSignal?: number;
  readonly data?: DataAttributes;
};

type OptionRowParams<T extends string> = {
  readonly name: string;
  readonly type: 'radio' | 'checkbox';
  readonly option: ChoiceOption<T>;
  readonly checked: boolean;
  readonly onToggle: (value: T, checked: boolean) => void;
  readonly baseId: string;
  readonly onReselect?: ((value: T) => void) | undefined;
  readonly autoFocus?: boolean;
};

type KeyedNode<P> = {
  readonly element: Element;
  update(params: P): void;
};

type OptionRowRefs<T extends string> = {
  readonly optionBox: HTMLDivElement;
  readonly input: HTMLInputElement;
  readonly rowText: ControlHandle<HTMLLabelElement | HTMLSpanElement, Parameters<typeof createRowText>[0]>;
  readonly titleId: string;
  readonly statusId: string;
  readonly actionBtn: HTMLButtonElement | null;
  readonly getOption: () => ChoiceOption<T>;
  iconBox: HTMLElement | null;
  fixBtn: HTMLButtonElement | null;
  prevIcon: IconName | undefined;
  prevOptionData: DataAttributes | undefined;
  prevInputData: DataAttributes | undefined;
  prevActionData: DataAttributes | undefined;
  prevActionIcon: IconName | undefined;
};

function reconcileNodes<T, K extends KeyedNode<T>>(
  container: Element,
  afterNode: Element | null,
  items: readonly T[],
  keyOf: (item: T) => string,
  cache: Map<string, K>,
  create: (item: T) => K,
): void {
  const nextKeys = new Set(items.map(keyOf));
  for (const [key, entry] of [...cache.entries()]) {
    if (!nextKeys.has(key)) {
      entry.element.remove();
      cache.delete(key);
    }
  }
  let cursor: Element | null = afterNode;
  for (const item of items) {
    const key = keyOf(item);
    let entry = cache.get(key);
    if (!entry) {
      entry = create(item);
      cache.set(key, entry);
    } else {
      entry.update(item);
    }
    const expectedNext = cursor ? cursor.nextElementSibling : container.firstElementChild;
    if (entry.element !== expectedNext) {
      container.insertBefore(entry.element, expectedNext);
    }
    cursor = entry.element;
  }
}

function syncOptionFix<T extends string>(
  refs: OptionRowRefs<T>,
  option: ChoiceOption<T>,
): void {
  const fix = option.disabled ? option.fix : undefined;
  if (!fix) {
    refs.fixBtn?.remove();
    refs.fixBtn = null;
    return;
  }
  if (!refs.fixBtn) {
    refs.fixBtn = el('button', {
      type: 'button',
      className: 'pool-button btn-ghost pool-option-fix',
      on: { click: () => refs.getOption().fix?.onPress() },
    });
    refs.optionBox.appendChild(refs.fixBtn);
  }
  refs.fixBtn.textContent = fix.label;
}

function syncOptionRow<T extends string>(
  refs: OptionRowRefs<T>,
  next: OptionRowParams<T>,
): void {
  const opt = next.option;
  if (opt.icon !== refs.prevIcon) {
    refs.iconBox?.remove();
    refs.iconBox = opt.icon ? Icon({ name: opt.icon }) : null;
    if (refs.iconBox) refs.optionBox.insertBefore(refs.iconBox, refs.input);
    refs.prevIcon = opt.icon;
  }
  refs.input.name = next.name;
  if (refs.input.checked !== next.checked) refs.input.checked = next.checked;
  refs.input.disabled = Boolean(opt.disabled);
  setAttr(refs.input, 'data-autofocus', next.autoFocus && next.checked ? '' : undefined);
  syncDataAttrs(refs.optionBox, refs.prevOptionData, opt.data);
  syncDataAttrs(refs.input, refs.prevInputData, opt.inputData);
  refs.prevOptionData = opt.data;
  refs.prevInputData = opt.inputData;
  refs.rowText.update({
    title: opt.title,
    titleId: refs.titleId,
    status: opt.status,
    statusId: refs.statusId,
    statusData: opt.statusData,
    alwaysStatus: true,
  });
  syncOptionFix(refs, opt);
  if (refs.actionBtn && opt.action) {
    setAttr(refs.actionBtn, 'aria-label', opt.action.label);
    setAttr(refs.actionBtn, 'title', opt.action.label);
    syncDataAttrs(refs.actionBtn, refs.prevActionData, opt.action.data);
    refs.prevActionData = opt.action.data;
    if (opt.action.icon !== refs.prevActionIcon) {
      refs.prevActionIcon = opt.action.icon;
      setChildren(refs.actionBtn, Icon({ name: opt.action.icon, size: 'sm' }));
    }
  }
}

function createOptionInput<T extends string>(
  initial: OptionRowParams<T>,
  id: string,
  statusId: string,
  getCurrent: () => OptionRowParams<T>,
): HTMLInputElement {
  let sawChange = false;
  const input = el('input', {
    type: initial.type,
    id,
    name: initial.name,
    value: initial.option.value,
    attrs: { 'aria-labelledby': `${id}-title`, 'aria-describedby': statusId },
    on: {
      change: () => {
        sawChange = true;
        queueMicrotask(() => {
          sawChange = false;
        });
        const current = getCurrent();
        current.onToggle(current.option.value, input.checked);
      },
      click: () => {
        const wasChange = sawChange;
        sawChange = false;
        const current = getCurrent();
        if (!wasChange && current.checked && input.checked && !current.option.disabled) {
          current.onReselect?.(current.option.value);
        }
      },
    },
  });
  return input;
}

function createOptionRow<T extends string>(initial: OptionRowParams<T>): KeyedNode<OptionRowParams<T>> {
  let current = initial;
  const id = `${initial.baseId}-${initial.option.value}`;
  const titleId = `${id}-title`;
  const statusId = `${id}-status`;
  const input = createOptionInput(initial, id, statusId, () => current);
  const rowText = createRowText({
    htmlFor: id,
    title: initial.option.title,
    titleId,
    status: initial.option.status,
    statusId,
    statusData: initial.option.statusData,
    alwaysStatus: true,
  });
  const markEl = el(
    'span',
    { className: 'pool-option-mark', attrs: { 'aria-hidden': 'true' } },
    IconGlyph({ name: 'check' }),
  );
  const optionBox = el('div', { className: 'pool-option' }, input, rowText.element, markEl);
  const actionBtn = initial.option.action
    ? el('button', {
        type: 'button',
        className: 'pool-button btn-ghost pool-icon pool-option-action',
        on: { click: () => current.option.action?.onPress() },
      })
    : null;
  const root: HTMLDivElement = actionBtn
    ? el('div', { className: 'pool-choice-row' }, optionBox, actionBtn)
    : optionBox;

  const refs: OptionRowRefs<T> = {
    optionBox,
    input,
    rowText,
    titleId,
    statusId,
    actionBtn,
    getOption: () => current.option,
    iconBox: null,
    fixBtn: null,
    prevIcon: undefined,
    prevOptionData: undefined,
    prevInputData: undefined,
    prevActionData: undefined,
    prevActionIcon: undefined,
  };
  syncOptionRow(refs, initial);
  return {
    element: root,
    update(next) {
      current = next;
      syncOptionRow(refs, next);
    },
  };
}

type SegmentRowParams<T extends string> = {
  readonly name: string;
  readonly option: ChoiceOption<T>;
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly onSelect: (value: T) => void;
};

function createSegmentRow<T extends string>(
  initial: SegmentRowParams<T>,
): KeyedNode<SegmentRowParams<T>> {
  let current = initial;
  let prevData: DataAttributes | undefined;
  const input = el('input', {
    type: 'radio',
    name: initial.name,
    value: initial.option.value,
    on: { change: () => current.onSelect(current.option.value) },
  });
  const textNode = document.createTextNode('');
  const labelEl = el('label', { className: 'pool-segment' }, input, textNode);

  const update = (next: SegmentRowParams<T>) => {
    current = next;
    input.name = next.name;
    if (input.checked !== next.checked) input.checked = next.checked;
    input.disabled = next.disabled || Boolean(next.option.disabled);
    textNode.data = next.option.title;
    syncDataAttrs(labelEl, prevData, next.option.data);
    prevData = next.option.data;
  };

  update(initial);
  return { element: labelEl, update };
}

type GroupRowParams<T extends string> = {
  readonly group: ChoiceGroup<T>;
  readonly compact: boolean;
  readonly open: boolean;
  readonly rememberOpen: (open: boolean) => void;
  readonly makeOptionParams: (option: ChoiceOption<T>) => OptionRowParams<T>;
};

function syncGroupHeading<T extends string>(
  target: HTMLElement,
  labelText: Text,
  noteEl: HTMLSpanElement,
  group: ChoiceGroup<T>,
): void {
  if (labelText.data !== group.label) labelText.data = group.label;
  if (group.note) {
    const nextNote = ` · ${group.note}`;
    if (noteEl.textContent !== nextNote) noteEl.textContent = nextNote;
    setChildren(target, labelText, noteEl);
  } else {
    setChildren(target, labelText);
  }
}

function optionKey<T extends string>(p: OptionRowParams<T>): string {
  return `${p.option.value}:${p.option.action ? 'a' : 'n'}`;
}

function createChoiceGroupRows<T extends string>(
  initial: GroupRowParams<T>,
): KeyedNode<GroupRowParams<T>> {
  let current = initial;
  const rows = new Map<string, KeyedNode<OptionRowParams<T>>>();
  const isFolded = Boolean(initial.group.folded);

  const labelText = document.createTextNode('');
  const noteEl = el('span', { className: 'pool-small pool-muted' });
  const summarySpan = el('span');
  let chevron: SVGSVGElement | null = null;
  const summaryEl = el(
    'summary',
    {
      className: 'pool-options-label',
      on: {
        click: (event) => {
          event.preventDefault();
          current.rememberOpen(!current.open);
        },
      },
    },
    summarySpan,
  );
  const headingP = el('p', { className: 'pool-options-label' });
  let emptyP: HTMLParagraphElement | null = null;
  const root = isFolded
    ? el('details', { className: 'pool-stack pool-gap-xs pool-option-group', role: 'group' }, summaryEl)
    : el('div', { className: 'pool-stack pool-gap-xs pool-option-group', role: 'group' }, headingP);

  const update = (next: GroupRowParams<T>) => {
    current = next;
    const { group } = next;
    setAttr(root, 'aria-label', group.label);
    setAttr(root, 'data-choice-group', group.id);
    const optionParams = group.options.map(next.makeOptionParams);

    if (root instanceof HTMLDetailsElement) {
      root.open = next.open;
      syncGroupHeading(summarySpan, labelText, noteEl, group);
      if (next.compact && !chevron) {
        chevron = IconGlyph({ name: 'next' });
        summaryEl.appendChild(chevron);
      } else if (!next.compact && chevron) {
        chevron.remove();
        chevron = null;
      }
      reconcileNodes(root, summaryEl, optionParams, optionKey, rows, createOptionRow);
      return;
    }

    syncGroupHeading(headingP, labelText, noteEl, group);
    let anchor: Element = headingP;
    if (group.options.length === 0 && group.empty) {
      if (!emptyP) emptyP = el('p', { className: 'pool-small pool-muted pool-option-empty' });
      emptyP.textContent = group.empty;
      if (emptyP.parentNode !== root) root.insertBefore(emptyP, headingP.nextElementSibling);
      anchor = emptyP;
    } else if (emptyP) {
      emptyP.remove();
      emptyP = null;
    }
    reconcileNodes(root, anchor, optionParams, optionKey, rows, createOptionRow);
  };

  update(initial);
  return { element: root, update };
}

function clearRowCache<T>(cache: Map<string, KeyedNode<T>>): void {
  for (const row of cache.values()) row.element.remove();
  cache.clear();
}

type SingleChoiceState<T extends string> = {
  readonly baseId: string;
  readonly labelId: string;
  readonly element: HTMLDivElement;
  readonly labelEl: HTMLParagraphElement;
  readonly groupOpen: Map<string, boolean>;
  readonly segments: Map<string, KeyedNode<SegmentRowParams<T>>>;
  readonly optionRows: Map<string, KeyedNode<OptionRowParams<T>>>;
  readonly groupRows: Map<string, KeyedNode<GroupRowParams<T>>>;
  readonly choose: (nextValue: T) => void;
  readonly refresh: () => void;
};

function applySingleSegmented<T extends string>(
  state: SingleChoiceState<T>,
  next: SingleChoiceSegmentedProps<T>,
): void {
  clearRowCache(state.optionRows);
  clearRowCache(state.groupRows);
  state.labelEl.remove();
  state.element.className = cx('pool-segmented', next.fullWidth && 'pool-segmented-full');
  setAttr(state.element, 'aria-label', next.label);
  state.element.removeAttribute('aria-labelledby');
  const items: SegmentRowParams<T>[] = next.options.map((option) => ({
    name: state.baseId,
    option,
    checked: next.value === option.value,
    disabled: next.disabled ?? false,
    onSelect: state.choose,
  }));
  reconcileNodes(
    state.element,
    null,
    items,
    (item) => item.option.value,
    state.segments,
    createSegmentRow,
  );
}

function applySingleList<T extends string>(
  state: SingleChoiceState<T>,
  next: SingleChoiceListProps<T>,
): void {
  clearRowCache(state.segments);
  state.element.className = cx('pool-options', next.density === 'compact' && 'pool-options-compact');
  state.element.removeAttribute('aria-label');
  setAttr(state.element, 'aria-labelledby', state.labelId);
  state.labelEl.className = cx('pool-options-label', next.labelHidden && 'pool-visually-hidden');
  state.labelEl.textContent = next.label;
  if (state.labelEl.parentNode !== state.element) {
    state.element.insertBefore(state.labelEl, state.element.firstChild);
  }

  const disabled = next.disabled ?? false;
  const makeOptionParams = (option: ChoiceOption<T>): OptionRowParams<T> => ({
    name: state.baseId,
    type: 'radio',
    option: disabled ? { ...option, disabled: true } : option,
    checked: next.value === option.value,
    onToggle: (selected) => state.choose(selected),
    onReselect: next.onCommit,
    autoFocus: next.autoFocusChecked ?? false,
    baseId: state.baseId,
  });

  if (next.groups) {
    clearRowCache(state.optionRows);
    const groupItems: GroupRowParams<T>[] = next.groups.map((group) => ({
      group,
      compact: next.density === 'compact',
      open: state.groupOpen.get(group.id) ?? Boolean(group.open),
      rememberOpen: (open) => {
        state.groupOpen.set(group.id, open);
        state.refresh();
      },
      makeOptionParams,
    }));
    reconcileNodes(
      state.element,
      state.labelEl,
      groupItems,
      (item) => `${item.group.folded ? 'f' : 'u'}:${item.group.id}`,
      state.groupRows,
      createChoiceGroupRows,
    );
    return;
  }

  clearRowCache(state.groupRows);
  const items = (next.options ?? []).map(makeOptionParams);
  reconcileNodes(state.element, state.labelEl, items, optionKey, state.optionRows, createOptionRow);
}

/** Creates an updatable SingleChoice handle preserving option inputs, group fold state, and focus. */
export function createSingleChoice<T extends string>(
  initialProps: SingleChoiceProps<T>,
): ControlHandle<HTMLDivElement, SingleChoiceProps<T>> {
  const baseId = nextId('choice');
  const labelId = `${baseId}-label`;
  let current = initialProps;
  let browsing = false;

  const labelEl = el('p', { id: labelId });
  const element = el('div', {
    role: 'radiogroup',
    on: {
      keydown: (event) => {
        browsing = event.key.startsWith('Arrow');
        const target = event.target as HTMLInputElement | null;
        if (
          event.key === 'Enter' &&
          target?.type === 'radio' &&
          current.layout !== 'segmented' &&
          current.onCommit
        ) {
          event.preventDefault();
          current.onCommit(target.value as T);
        }
      },
      pointerdown: () => {
        browsing = false;
      },
    },
  });

  const state: SingleChoiceState<T> = {
    baseId,
    labelId,
    element,
    labelEl,
    groupOpen: new Map(),
    segments: new Map(),
    optionRows: new Map(),
    groupRows: new Map(),
    choose: (nextValue) => current.onChange(nextValue, { browsing }),
    refresh: () => apply(current, current.data),
  };

  const apply = (next: SingleChoiceProps<T>, prevData: DataAttributes | undefined) => {
    syncDataAttrs(element, prevData, next.data);
    if (next.layout === 'segmented') applySingleSegmented(state, next);
    else applySingleList(state, next);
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

/** Exactly one of a set. With `groups`, the options sit under headings in one group of radios. */
export function SingleChoice<T extends string>(props: SingleChoiceProps<T>): HTMLDivElement {
  return createSingleChoice(props).element;
}

/** Creates an updatable MultiChoice handle preserving checkbox inputs and focus. */
export function createMultiChoice<T extends string>(
  initialProps: MultiChoiceProps<T>,
): ControlHandle<HTMLDivElement, MultiChoiceProps<T>> {
  const baseId = nextId('multi');
  const labelId = `${baseId}-label`;
  let current = initialProps;
  const rows = new Map<string, KeyedNode<OptionRowParams<T>>>();

  const labelEl = el('p', { id: labelId });
  const element = el(
    'div',
    {
      className: 'pool-options pool-options-multi',
      role: 'group',
      attrs: { 'aria-labelledby': labelId },
    },
    labelEl,
  );

  const toggle = (value: T, checked: boolean) => {
    const next = current.options
      .map((option) => option.value)
      .filter((item) => (item === value ? checked : current.values.includes(item)));
    current.onChange(next);
  };

  const apply = (next: MultiChoiceProps<T>, prevData: DataAttributes | undefined) => {
    labelEl.className = cx('pool-options-label', next.labelHidden && 'pool-visually-hidden');
    labelEl.textContent = next.label;
    syncDataAttrs(element, prevData, next.data);
    const items: OptionRowParams<T>[] = next.options.map((option) => ({
      name: `${baseId}-${option.value}`,
      type: 'checkbox',
      option,
      checked: next.values.includes(option.value),
      onToggle: toggle,
      baseId,
    }));
    reconcileNodes(element, labelEl, items, optionKey, rows, createOptionRow);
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

/** Any number of independent options. */
export function MultiChoice<T extends string>(props: MultiChoiceProps<T>): HTMLDivElement {
  return createMultiChoice(props).element;
}

type ToggleRefs = {
  readonly id: string;
  readonly element: HTMLDivElement;
  readonly button: HTMLButtonElement;
  iconEl: HTMLElement | null;
  rowText: ControlHandle<HTMLLabelElement | HTMLSpanElement, Parameters<typeof createRowText>[0]> | null;
  helpWrap: HTMLDivElement | null;
  prevIcon: IconName | undefined;
  prevHelp: string | undefined;
};

function syncToggleLabelArea(refs: ToggleRefs, next: ToggleProps): void {
  refs.element.classList.toggle('pool-toggle-compact', Boolean(next.compact));
  const rowTextProps = {
    title: next.title,
    titleId: `${refs.id}-title`,
    status: next.status,
    statusId: `${refs.id}-status`,
    alwaysStatus: !next.help && !next.compact,
  };
  if (!refs.rowText) {
    refs.rowText = createRowText(rowTextProps);
  } else {
    refs.rowText.update(rowTextProps);
  }
  const hasHelp = Boolean(next.help);
  if (hasHelp && !refs.helpWrap) {
    refs.helpWrap = el(
      'div',
      { className: 'pool-setting-label' },
      refs.rowText.element,
      SettingHelp({ label: next.title, text: next.help!, id: `${refs.id}-help` }),
    );
    refs.prevHelp = next.help;
    refs.element.insertBefore(refs.helpWrap, refs.button);
    return;
  }
  if (!hasHelp && refs.helpWrap) {
    refs.helpWrap.remove();
    refs.helpWrap = null;
    refs.prevHelp = undefined;
    refs.element.insertBefore(refs.rowText.element, refs.button);
    return;
  }
  if (hasHelp && refs.helpWrap) {
    if (next.help !== refs.prevHelp) {
      setChildren(refs.helpWrap, refs.rowText.element, SettingHelp({ label: next.title, text: next.help!, id: `${refs.id}-help` }));
      refs.prevHelp = next.help;
    } else {
      const trigger = refs.helpWrap.querySelector('.pool-help-trigger');
      if (trigger) setAttr(trigger, 'aria-label', `About ${next.title}`);
    }
    return;
  }
  if (refs.rowText.element.parentNode !== refs.element) {
    refs.element.insertBefore(refs.rowText.element, refs.button);
  }
}

/** Creates an updatable Toggle handle preserving the switch button and its accessible state. */
export function createToggle(
  initialProps: ToggleProps,
): ControlHandle<HTMLDivElement, ToggleProps> {
  const id = nextId('toggle');
  let current = initialProps;
  let prevFocusSignal: number | undefined;

  const button = el(
    'button',
    {
      type: 'button',
      className: 'pool-switch',
      role: 'switch',
      attrs: { 'aria-labelledby': `${id}-title` },
      on: {
        click: () => {
          current.onChange(!current.checked);
        },
      },
    },
    el('span', { attrs: { 'aria-hidden': 'true' } }),
  );
  const element = el(
    'div',
    {
      className: 'pool-toggle-row',
      on: {
        click: (event) => {
          if (button.disabled) return;
          const target = event.target;
          if (target instanceof Element && target.closest('button, a, input, [popover], .pool-help-trigger')) return;
          if (typeof window !== 'undefined' && window.getSelection?.()?.toString()) return;
          button.click();
        },
      },
    },
    button,
  );
  const refs: ToggleRefs = {
    id,
    element,
    button,
    iconEl: null,
    rowText: null,
    helpWrap: null,
    prevIcon: undefined,
    prevHelp: undefined,
  };

  const apply = (
    next: ToggleProps,
    prevData: DataAttributes | undefined,
    prevControlData: DataAttributes | undefined,
  ) => {
    if (next.icon !== refs.prevIcon) {
      refs.iconEl?.remove();
      refs.iconEl = next.icon ? Icon({ name: next.icon }) : null;
      if (refs.iconEl) element.insertBefore(refs.iconEl, element.firstChild);
      refs.prevIcon = next.icon;
    }
    syncToggleLabelArea(refs, next);
    setAttr(button, 'aria-checked', next.checked);
    const described = [next.status && `${id}-status`, next.help && `${id}-help`]
      .filter(Boolean)
      .join(' ') || undefined;
    setAttr(button, 'aria-describedby', described);
    button.disabled = next.disabled ?? false;
    syncDataAttrs(element, prevData, next.data);
    syncDataAttrs(button, prevControlData, next.controlData);
    prevFocusSignal = syncFocusSignal(button, prevFocusSignal, next.focusSignal);
  };

  apply(initialProps, undefined, undefined);

  return {
    element,
    update(next) {
      const prevData = current.data;
      const prevControlData = current.controlData;
      current = next;
      apply(next, prevData, prevControlData);
    },
  };
}

/** An on/off setting that takes effect immediately: title, one status line and a switch. */
export function Toggle(props: ToggleProps): HTMLDivElement {
  return createToggle(props).element;
}
