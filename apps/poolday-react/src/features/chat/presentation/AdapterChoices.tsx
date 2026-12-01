import { Section, SingleChoice } from '@reploid/poolday-ui';
import { conversation as t } from '../../../l10n/conversation';

export function AdapterChoices({ options, value, disabled, onChange, download = false }: {
  readonly options: ReadonlyArray<{ readonly value: string; readonly title: string; readonly status?: string }> | undefined;
  readonly value: string | null;
  readonly disabled?: boolean | undefined;
  readonly onChange: (value: string) => void;
  readonly download?: boolean;
}) {
  if (!options?.length) return null;
  const prefix = download ? 'download' : 'model';
  return (
    <Section title={t.sheet.adapter}>
      <SingleChoice<string>
        label={t.sheet.adapter}
        labelHidden
        density="compact"
        value={value}
        onChange={onChange}
        options={options.map(option => ({
          ...option, disabled: !!disabled, data: { [download ? 'data-download-adapter-choice' : 'data-adapter-choice']: option.value },
        }))}
        data={{ [`data-${prefix}-adapters`]: true }}
      />
    </Section>
  );
}
