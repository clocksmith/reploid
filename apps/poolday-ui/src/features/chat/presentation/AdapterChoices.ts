import { createSlot, setChildren } from '@reploid/poolday-dom';
import {
  createSingleChoice,
  Section,
  SingleChoice,
  type ControlHandle,
  type SingleChoiceProps,
} from '@reploid/poolday-ui';
import { conversation as t } from '../../../l10n/conversation';

export type AdapterChoiceOption = {
  readonly value: string;
  readonly title: string;
  readonly status?: string;
};

export type AdapterChoicesProps = {
  readonly options: ReadonlyArray<AdapterChoiceOption> | undefined;
  readonly value: string | null;
  readonly disabled?: boolean | undefined;
  readonly onChange: (value: string) => void;
  readonly download?: boolean;
};

function toSingleChoiceProps(
  props: AdapterChoicesProps,
  getCurrent: () => AdapterChoicesProps,
): SingleChoiceProps<string> {
  const prefix = props.download ? 'download' : 'model';
  const attr = props.download ? 'data-download-adapter-choice' : 'data-adapter-choice';
  return {
    label: t.sheet.adapter,
    labelHidden: true,
    density: 'compact',
    value: props.value,
    onChange: (value) => getCurrent().onChange(value),
    options: (props.options ?? []).map((option) => ({
      ...option,
      disabled: Boolean(props.disabled),
      data: { [attr]: option.value },
    })),
    data: { [`data-${prefix}-adapters`]: true },
  };
}

/** Creates an updatable AdapterChoices handle preserving the radio group across option updates. */
export function createAdapterChoices(
  initialProps: AdapterChoicesProps,
): ControlHandle<HTMLDivElement, AdapterChoicesProps> {
  let current = initialProps;
  const slot = createSlot();
  let choice: ControlHandle<HTMLDivElement, SingleChoiceProps<string>> | null = null;
  let section: HTMLElement | null = null;

  const apply = (next: AdapterChoicesProps) => {
    if (!next.options?.length) {
      setChildren(slot);
      return;
    }
    const choiceProps = toSingleChoiceProps(next, () => current);
    if (!choice || !section) {
      choice = createSingleChoice<string>(choiceProps);
      section = Section({ title: t.sheet.adapter, children: choice.element });
    } else {
      choice.update(choiceProps);
    }
    if (section.parentElement !== slot) setChildren(slot, section);
  };

  apply(initialProps);

  return {
    element: slot,
    update(next) {
      current = next;
      apply(next);
    },
  };
}

/** Renders optional adapter choices for the active model or download. */
export function AdapterChoices(props: AdapterChoicesProps): HTMLElement | null {
  if (!props.options?.length) return null;
  return Section({
    title: t.sheet.adapter,
    children: SingleChoice<string>(toSingleChoiceProps(props, () => props)),
  });
}
